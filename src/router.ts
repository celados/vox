import { defineBase, defineRouter, group, type RuntimeIO } from '@celados/argc'
import { fileScheme, ref } from '@celados/argc/ref'
import { toStandardJsonSchema } from '@valibot/to-json-schema'
import { writeFile } from 'node:fs/promises'
import * as v from 'valibot'

import { probeKey, providers, redactSecret, requireKey } from './auth.ts'
import { mapVoxError, voxError } from './cli-error.ts'
import { type AppConfig, loadConfig } from './config.ts'
import { render } from './export.ts'
import { hear } from './hear.ts'
import { resolveSttProfile, summarizeCatalog } from './models.ts'
import { listNotifyScenes, notifyTrigger } from './notify.ts'
import {
	DashScopeFiletransClient,
	VOCABULARY_QUOTA,
} from './protocols/dashscope-filetrans.ts'
import {
	listRuns,
	loadRun,
	newStore,
	removeAllRuns,
	removeRun,
	resolveSid,
} from './run-store.ts'
import {
	configureSpeakers,
	enrollSpeaker,
	identifyRun,
	listSpeakers,
	loadIdentifiedRun,
	removeSpeaker,
} from './speakers.ts'
import {
	cacheClear,
	cacheStatus,
	listVoices,
	recordVoice,
	removeVoice,
	say,
} from './tts.ts'
import {
	describeIndex,
	listVocabularies,
	loadIndex,
	loadVocabulary,
	pruneVocabularies,
	syncVocabulary,
	tilde,
	vocabNames,
	vocabPath,
} from './vocab.ts'

const sttProfileField = v.optional(
	v.pipe(
		v.string(),
		v.description(
			'Configured STT profile id (built-ins: fun, qwen, mimo; see vox status)',
		),
	),
)
const speakerId = v.pipe(
	v.string(),
	v.regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/),
)
const seconds = v.pipe(v.number(), v.minValue(0))
const ratio = v.pipe(v.number(), v.minValue(0), v.maxValue(1))

const base = defineBase({
	jsonSchema: toStandardJsonSchema,
	mapError: mapVoxError,
})

const appCmd = base.provide(async () => ({
	app: await loadConfig(),
}))

const status = appCmd.command(
	{
		description:
			'Preflight: provider key availability (env, then vault) and active model catalog. Never prints key material',
		input: v.object({}),
	},
	async ({ ctx, io }) => await providerStatus(ctx.app, io),
)

const hearCmd = appCmd.command(
	{
		description:
			'Transcribe audio into a cached run and Markdown file, optionally identify enrolled speakers',
		positional: ['file'],
		input: v.object({
			file: v.pipe(v.string(), v.minLength(1)),
			model: sttProfileField,
			vocab: v.optional(v.string()),
			lang: v.optional(v.array(v.string())),
			speakers: v.optional(v.boolean(), false),
			identify: v.optional(v.boolean(), false),
			speakerIds: v.optional(v.array(v.string())),
			output: v.optional(v.string()),
			refresh: v.optional(v.boolean(), false),
		}),
	},
	async ({ input, ctx, io }) => await hear(ctx.app, input, io),
)

const speaker = group(
	{
		description:
			'Enroll and identify speakers locally on Apple Silicon with MLX',
		visibility: 'fold',
	},
	{
		enroll: appCmd.command(
			{
				description:
					'Enroll a named speaker from 3–30 seconds of clean solo audio',
				input: v.object({
					id: speakerId,
					name: v.pipe(v.string(), v.minLength(1)),
					file: v.pipe(v.string(), v.minLength(1)),
					start: v.optional(seconds, 0),
					end: v.optional(seconds),
					replace: v.optional(v.boolean(), false),
				}),
			},
			async ({ input, ctx }) => await enrollSpeaker(ctx.app.dir, input),
		),
		list: appCmd.command(
			{
				description: 'List enrolled speaker IDs, names and matching settings',
				input: v.object({}),
			},
			async ({ ctx }) => await listSpeakers(ctx.app.dir),
		),
		remove: appCmd.command(
			{
				description: 'Remove an enrolled speaker by ID',
				positional: ['id'],
				input: v.object({ id: speakerId }),
			},
			async ({ input, ctx }) => await removeSpeaker(ctx.app.dir, input.id),
		),
		config: appCmd.command(
			{
				description:
					'Read or update cosine threshold and minimum candidate margin',
				input: v.object({
					threshold: v.optional(ratio),
					margin: v.optional(ratio),
				}),
			},
			async ({ input, ctx }) => await configureSpeakers(ctx.app.dir, input),
		),
		identify: appCmd.command(
			{
				description:
					'Identify speakers in a stored run without uploading or repeating ASR',
				positional: ['sid'],
				input: v.object({
					sid: v.pipe(v.string(), v.minLength(1)),
					speakerIds: v.optional(v.array(speakerId)),
					output: v.optional(v.string()),
				}),
			},
			async ({ input, ctx }) => await identifyRun(ctx.app.dir, input),
		),
	},
)

const session = group(
	{ description: 'Inspect and delete stored transcription runs' },
	{
		list: appCmd.command(
			{
				description:
					'List run envelopes, newest first. No transcript — use export for content',
				input: v.object({
					file: v.optional(v.string()),
					limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0)), 20),
				}),
			},
			async ({ input, ctx }) =>
				await listRuns(
					newStore(ctx.app.dir),
					input.file ?? '',
					input.limit ?? 20,
				),
		),
		remove: appCmd.command(
			{
				description:
					'Delete one run by unique sid prefix, or every run with all',
				positional: ['sid'],
				input: v.object({
					sid: v.optional(v.string()),
					all: v.optional(v.boolean(), false),
				}),
			},
			async ({ input, ctx }) =>
				await sessionRemove(ctx.app, input.sid, input.all ?? false),
		),
	},
)

const exportCmd = appCmd.command(
	{
		description:
			'Render a stored run as srt, vtt, md, txt, or json. stdout is the document unless output is set',
		positional: ['sid'],
		input: v.object({
			sid: v.pipe(v.string(), v.minLength(1)),
			format: v.picklist(['srt', 'vtt', 'md', 'txt', 'json']),
			output: v.optional(v.string()),
		}),
	},
	async ({ input, ctx }) => await exportRun(ctx.app, input),
)

const vocab = group(
	{
		description: 'Reconcile local hotword YAML with the server-side lists',
		visibility: 'fold',
	},
	{
		list: appCmd.command(
			{
				description: 'List local vocabularies, sync state, and remote quota',
				input: v.object({}),
			},
			async ({ ctx, io }) => await vocabList(ctx.app, io),
		),
		sync: appCmd.command(
			{
				description:
					'Push local YAML to the server for a target model. hear --vocab syncs on demand',
				positional: ['name'],
				input: v.object({
					name: v.optional(v.string()),
					all: v.optional(v.boolean(), false),
					model: sttProfileField,
					force: v.optional(v.boolean(), false),
				}),
			},
			async ({ input, ctx, io }) => await vocabSync(ctx.app, input, io),
		),
		prune: appCmd.command(
			{
				description: 'Delete server-side lists no local YAML claims',
				input: v.object({
					dryRun: v.optional(v.boolean(), false),
				}),
			},
			async ({ input, ctx, io }) =>
				await vocabPrune(ctx.app, input.dryRun ?? false, io),
		),
	},
)

const sayCmd = appCmd.command(
	{
		description:
			'Speak text once or export WAV audio. For alerting or prompting the user, use notify.trigger instead',
		stdin: 'text',
		examples: [
			"vox say --voice longanhuan_v3.1 --text - <<'EOF'\nFirst line.\nSlow and clear.\nEOF",
			"vox say \"{ text: { ref: 'file:script.txt' }, voice: 'longanhuan_v3.1' }\"",
		],
		input: v.object({
			text: ref(v.pipe(v.string(), v.minLength(1)), [fileScheme], {
				description: 'Text to speak, or a text file read verbatim',
			}),
			voice: v.optional(
				v.pipe(
					v.string(),
					v.description(
						'System, flash (*_v3.1) or cloned voice id; see voice.list. Omitted: the last used voice, else longanhuan_v3.1',
					),
				),
			),
			lang: v.optional(v.string(), 'auto'),
			instruct: v.optional(
				v.pipe(
					v.string(),
					v.description('Free-text delivery style, honored by every voice'),
				),
			),
			speed: v.optional(v.number(), 1),
			output: v.optional(v.string()),
			noCache: v.optional(v.boolean(), false),
		}),
	},
	async ({ input, ctx, io }) => await say(ctx.app, input, io),
)

const voice = group(
	{ description: 'List system voices and manage cloned voices' },
	{
		list: appCmd.command(
			{
				description: 'List system and cloned voices',
				input: v.object({}),
			},
			async ({ ctx, io }) => await listVoices(ctx.app, io),
		),
		record: appCmd.command(
			{
				visibility: 'fold',
				description:
					'Enroll a cloned voice from a file, or record from the mic on a TTY',
				input: v.object({
					name: v.optional(v.string()),
					file: v.optional(v.string()),
					lang: v.optional(v.string()),
					duration: v.optional(
						v.pipe(v.number(), v.integer(), v.minValue(1)),
						15,
					),
				}),
			},
			async ({ input, ctx, io }) => await recordVoice(ctx.app, input, io),
		),
		remove: appCmd.command(
			{
				visibility: 'fold',
				description: 'Delete a cloned voice by id',
				positional: ['voiceId'],
				input: v.object({
					voiceId: v.pipe(v.string(), v.minLength(1)),
				}),
			},
			async ({ input, ctx, io }) =>
				await removeVoice(ctx.app, input.voiceId, io),
		),
	},
)

const cache = group(
	{
		description: 'TTS audio cache (legacy; not content-addressed runs)',
		visibility: 'fold',
	},
	{
		status: appCmd.command(
			{
				description: 'Show cache path, file count, and bytes',
				input: v.object({}),
			},
			async ({ ctx }) => await cacheStatus(ctx.app),
		),
		clear: appCmd.command(
			{
				description: 'Delete cached TTS audio',
				input: v.object({}),
			},
			async ({ ctx }) => await cacheClear(ctx.app),
		),
	},
)

const notify = group(
	{
		description:
			'Alert or prompt the user with voice playback and an interactive macOS card (preferred over say for notifications)',
	},
	{
		list: appCmd.command(
			{
				description:
					'List available notification scenes (built-in, global, and project vox.config.ts)',
				input: v.object({}),
			},
			({ ctx }) => listNotifyScenes(ctx.app),
		),
		trigger: appCmd.command(
			{
				description:
					'Preferred way to notify or prompt the user: speaks aloud, shows a macOS card for a scene, and returns the pressed action',
				positional: ['text'],
				examples: [
					'vox notify.trigger "PR 已经提交了" --scene success',
					"vox notify.trigger \"{ text: 'localhost:3000 已启动', scene: 'info', onPress: { complete: 'open http://localhost:3000' } }\"",
				],
				input: v.object({
					text: v.pipe(
						v.string(),
						v.minLength(1),
						v.description(
							'Notification message spoken aloud and shown on the card',
						),
					),
					scene: v.optional(
						v.pipe(
							v.string(),
							v.description(
								'Scene id from vox notify.list (built-ins: info, success, warn, urgent)',
							),
						),
					),
					title: v.optional(
						v.pipe(v.string(), v.description('Override card title')),
					),
					repeat: v.optional(
						v.pipe(
							v.number(),
							v.integer(),
							v.minValue(1),
							v.description('Override maximum voice playbacks'),
						),
					),
					interval: v.optional(
						v.pipe(
							v.number(),
							v.minValue(0),
							v.description('Override seconds between repeated playbacks'),
						),
					),
					linger: v.optional(
						v.pipe(
							v.number(),
							v.minValue(0),
							v.description(
								'Override seconds the card remains visible after the final playback',
							),
						),
					),
					voice: v.optional(v.string()),
					lang: v.optional(v.string()),
					instruct: v.optional(v.string()),
					speed: v.optional(v.number()),
					noCache: v.optional(v.boolean(), false),
					detach: v.optional(
						v.pipe(
							v.boolean(),
							v.description(
								'Return immediately and run playback, UI, and hooks in the background',
							),
						),
						false,
					),
					onPress: v.optional(
						v.pipe(
							v.record(v.string(), v.string()),
							v.description(
								'Map of action id to shell command hook overriding the scene action onPress',
							),
						),
					),
				}),
			},
			async ({ input, ctx, io }) => await notifyTrigger(ctx.app, input, io),
		),
	},
)

export const router = defineRouter({
	status,
	hear: hearCmd,
	speaker,
	session,
	export: exportCmd,
	vocab,
	say: sayCmd,
	notify,
	voice,
	cache,
})

async function providerStatus(
	app: AppConfig,
	io: RuntimeIO,
): Promise<Record<string, unknown>> {
	const entries = await Promise.all(
		(Object.keys(providers) as Array<keyof typeof providers>).map(
			async (provider) => {
				const probe = await probeKey(io, provider)
				return [
					provider,
					probe.available
						? { available: true }
						: { available: false, tried: probe.tried },
				] as const
			},
		),
	)
	return {
		...Object.fromEntries(entries),
		config: summarizeCatalog(app.catalog),
	}
}

async function sessionRemove(
	app: AppConfig,
	sid: string | undefined,
	all: boolean,
): Promise<Record<string, unknown>> {
	const store = newStore(app.dir)
	if (all && sid) {
		throw voxError(
			'invalid_usage',
			'--all cannot be combined with a run id',
			`vox session.remove --sid ${sid}  ·  vox session.remove --all`,
		)
	}
	if (all) {
		await removeAllRuns(store)
		return { removed: 'all' }
	}
	if (!sid) {
		throw voxError(
			'invalid_usage',
			'no run id given',
			'vox session.remove --sid <sid>  ·  vox session.remove --all',
		)
	}
	const resolved = await resolveSid(store, sid)
	await removeRun(store, resolved)
	return { removed: resolved }
}

async function exportRun(
	app: AppConfig,
	input: {
		sid: string
		format: 'srt' | 'vtt' | 'md' | 'txt' | 'json'
		output?: string
	},
): Promise<unknown> {
	const store = newStore(app.dir)
	const sid = await resolveSid(store, input.sid)
	let rec
	try {
		rec = await loadRun(store, sid)
	} catch (error) {
		throw voxError(
			'session_not_found',
			`run ${sid} has no stored result: ${error instanceof Error ? error.message : String(error)}`,
		)
	}
	const rendered = render(await loadIdentifiedRun(app.dir, rec), input.format)
	if (input.output) {
		try {
			await writeFile(input.output, rendered)
		} catch (error) {
			throw voxError(
				'io_error',
				`cannot write ${input.output}: ${error instanceof Error ? error.message : String(error)}`,
			)
		}
		return { written: input.output, format: input.format, sid }
	}
	return rendered
}

async function vocabList(app: AppConfig, io: RuntimeIO): Promise<unknown> {
	const names = await vocabNames(app.dir)
	const index = await loadIndex(app.dir)
	const vocabularies = []
	for (const name of names) {
		const entry: Record<string, unknown> = {
			name,
			path: tilde(vocabPath(app.dir, name)),
		}
		try {
			const vocab = await loadVocabulary(app.dir, name)
			entry.words = Object.keys(vocab.file.words).length
			if (vocab.file.lang) entry.lang = vocab.file.lang
			const synced = describeIndex(index, name)
			if (Object.keys(synced).length > 0) entry.synced = synced
		} catch (error) {
			entry.error = error instanceof Error ? error.message : String(error)
		}
		vocabularies.push(entry)
	}
	return { quota: await quotaUsage(io), vocabularies }
}

async function quotaUsage(io: RuntimeIO): Promise<string> {
	const probe = await probeKey(io, 'dashscope')
	if (!probe.available)
		return 'unknown (DashScope API key unavailable — vox status shows why)'
	const apiKey = probe.value
	try {
		const remote = await new DashScopeFiletransClient(apiKey).listVocabularies()
		return `${remote.length}/${VOCABULARY_QUOTA}`
	} catch (error) {
		const msg = error instanceof Error ? error.message : String(error)
		return `unknown (${redactSecret(msg, apiKey)})`
	}
}

async function vocabSync(
	app: AppConfig,
	input: {
		name?: string
		all?: boolean
		model?: string
		force?: boolean
	},
	io: RuntimeIO,
): Promise<unknown> {
	const profile = resolveSttProfile(app.catalog, input.model)
	if (
		!profile.capabilities.vocab ||
		profile.kind !== 'builtin' ||
		profile.protocol !== 'dashscope-filetrans'
	) {
		throw voxError(
			'invalid_usage',
			`${profile.id} (${profile.model}) does not support DashScope hotword vocabularies`,
			'vox status',
		)
	}
	if (input.all && input.name) {
		throw voxError(
			'invalid_usage',
			'--all cannot be combined with a vocabulary name',
		)
	}
	if (!input.all && !input.name) {
		throw voxError(
			'invalid_usage',
			'no vocabulary name given',
			'vox vocab.sync --name meeting  ·  vox vocab.sync --all',
		)
	}

	const targets = input.all
		? await listVocabularies(app.dir)
		: [await loadVocabulary(app.dir, input.name!)]
	const client = new DashScopeFiletransClient(
		await requireKey(io, 'dashscope'),
		profile.endpoint,
	)
	const vocabRules = {
		superHotwords: profile.capabilities.superHotwords,
		allowedLangs: profile.capabilities.vocabLangs,
		profileHint: profile.id,
	}
	const items = []
	for (const vocab of targets) {
		const result = await syncVocabulary(
			client,
			app.dir,
			vocab,
			profile.model,
			input.force ?? false,
			vocabRules,
		)
		for (const warning of result.warnings)
			console.error(`${vocab.name}: ${warning}`)
		items.push({
			name: vocab.name,
			action: result.action,
			vocabularyId: result.vocabularyId,
			warnings: result.warnings,
		})
	}
	return { items }
}

async function vocabPrune(
	app: AppConfig,
	dryRun: boolean,
	io: RuntimeIO,
): Promise<unknown> {
	const orphans = await pruneVocabularies(
		new DashScopeFiletransClient(await requireKey(io, 'dashscope')),
		app.dir,
		dryRun,
	)
	return { orphans, dryRun }
}
