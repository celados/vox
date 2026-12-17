import { group, type RuntimeIO } from '@celados/argc'
import * as v from 'valibot'

import type { AppConfig } from '../config.ts'

import { probeKey, redactSecret, requireKey } from '../auth.ts'
import { voxError } from '../cli-error.ts'
import { resolveSttProfile } from '../models.ts'
import {
	DashScopeFiletransClient,
	VOCABULARY_QUOTA,
} from '../protocols/dashscope-filetrans.ts'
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
} from '../vocab.ts'
import { appCmd, sttProfileField } from './shared.ts'

export default group(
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
			'INVALID_USAGE',
			`${profile.id} (${profile.model}) does not support DashScope hotword vocabularies`,
			'vox status',
		)
	}
	if (input.all && input.name) {
		throw voxError(
			'INVALID_USAGE',
			'--all cannot be combined with a vocabulary name',
		)
	}
	if (!input.all && !input.name) {
		throw voxError(
			'INVALID_USAGE',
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
