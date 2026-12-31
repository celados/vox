import type { RuntimeIO } from '@celados/argc'

import { extname, resolve } from 'node:path'

import type { AppConfig } from './config.ts'

import {
	durationSeconds,
	isSupportedFormat,
	supportedFormats,
} from './audio.ts'
import { requireKey } from './auth.ts'
import { VoxError, voxError } from './cli-error.ts'
import { resolveSttProfile, type ResolvedSttProfile } from './models.ts'
import { expandHome, tilde } from './paths.ts'
import { DashScopeFiletransClient } from './protocols/dashscope-filetrans.ts'
import { runSttProfile } from './protocols/index.ts'
import {
	digestOf,
	loadRun,
	measure,
	newStore,
	preview,
	runDir,
	saveRun,
	sidOf,
	type Args,
	type RunRecord,
} from './run-store.ts'
import {
	identificationSettings,
	identifyResult,
	writeTranscript,
} from './speakers.ts'
import {
	contentHash,
	loadVocabulary,
	resolveWords,
	syncVocabulary,
} from './vocab.ts'

const FOLD_TOKENS = 2000
const PREVIEW_RUNES = 60

type HearInput = {
	file: string
	model?: string
	vocab?: string
	lang?: string[]
	speakers?: boolean
	refresh?: boolean
	identify?: boolean
	speakerIds?: string[]
	output?: string
}

export async function hear(
	app: AppConfig,
	input: HearInput,
	io: RuntimeIO,
): Promise<unknown> {
	const profile = resolveSttProfile(app.catalog, input.model)
	const identify = input.identify ?? false
	if (input.speakerIds && !identify)
		throw voxError('INVALID_USAGE', 'speakerIds requires identify: true')
	if (identify && !profile.capabilities.diarization) {
		throw voxError(
			'INVALID_USAGE',
			`${profile.id} (${profile.model}) has no speaker labels; pick a diarization-capable STT profile`,
			'vox status',
		)
	}
	const settings = identify
		? await identificationSettings(app.dir, input.speakerIds)
		: undefined
	const rec = await transcribeRun(
		app,
		profile,
		{
			...input,
			speakers: identify || input.speakers,
		},
		io,
	)
	const audio = resolve(
		runDir(newStore(app.dir), rec.meta.sid),
		`audio.${rec.args.format}`,
	)
	let annotated = rec
	try {
		if (settings)
			annotated = {
				...rec,
				result: await identifyResult(app.dir, audio, rec.result, settings),
			}
	} catch (error) {
		if (error instanceof VoxError)
			throw error.withHint(
				`ASR run ${rec.meta.sid} is saved. Retry with vox speaker.identify --sid ${rec.meta.sid}`,
			)
		throw error
	}
	const files = await writeTranscript(
		app.dir,
		annotated,
		input.output,
		identify,
	)
	if (annotated.meta.size.tokens > FOLD_TOKENS) {
		io.notice(
			`Transcript folded at ${FOLD_TOKENS} tokens. Read it with \`vox export ${annotated.meta.sid} --format md\`.`,
			{ once: `transcript-folded:${annotated.meta.sid}` },
		)
	}
	return { ...runRecord(annotated), ...files }
}

async function transcribeRun(
	app: AppConfig,
	profile: ResolvedSttProfile,
	input: HearInput,
	io: RuntimeIO,
): Promise<RunRecord> {
	const model = profile.model
	const caps = profile.capabilities
	const { data, format, source } = await readAudio(input.file)
	const durationSec = await durationSeconds(source, data)
	const langs = normalizeLangs(input.lang)

	validateCapabilities(profile, data, format, durationSec, langs, input)

	if (
		input.speakers &&
		caps.diarizationWarnSeconds &&
		durationSec > caps.diarizationWarnSeconds
	) {
		console.error(
			`diarization past ${caps.diarizationWarnSeconds / 3600}h may time out rather than degrade`,
		)
	}

	const args: Args = {
		model,
		format,
		lang: langs.length > 0 ? langs : undefined,
	}
	if (input.speakers) args.speakers = true

	const vocabRules = {
		superHotwords: caps.superHotwords,
		allowedLangs: caps.vocabLangs,
		profileHint: profile.id,
	}

	let vocabularyName = ''
	let loadedVocab: Awaited<ReturnType<typeof loadVocabulary>> | undefined
	if (input.vocab) {
		loadedVocab = await loadVocabulary(app.dir, input.vocab)
		const resolved = resolveWords(loadedVocab, model, vocabRules)
		for (const warning of resolved.warnings) console.error(warning)
		args.vocab = contentHash(resolved.words)
		vocabularyName = input.vocab
	}

	const store = newStore(app.dir)
	const digest = digestOf(data, args)
	const sid = sidOf(digest)

	if (!input.refresh) {
		try {
			const rec = await loadRun(store, sid, digest)
			console.error('stored')
			return rec
		} catch {
			// miss, digest collision, or corrupt — fall through to recognize
		}
	}
	if (durationSec === 0) {
		console.error('duration unknown; the service will report it')
	}

	// Stored runs replay offline; only a real recognition needs the provider key.
	let vocabularyId = ''
	if (
		loadedVocab &&
		args.vocab &&
		profile.kind === 'builtin' &&
		profile.protocol === 'dashscope-filetrans'
	) {
		const apiKey = await requireKey(io, 'dashscope')
		const client = new DashScopeFiletransClient(apiKey, profile.endpoint)
		const result = await syncVocabulary(
			client,
			app.dir,
			loadedVocab,
			model,
			false,
			vocabRules,
		)
		for (const warning of result.warnings)
			console.error(`${loadedVocab.name}: ${warning}`)
		if (result.action !== 'reused')
			console.error(`vocab ${input.vocab} ${result.action}`)
		vocabularyId = result.vocabularyId
	}

	const t0 = Date.now()
	console.error(
		`model ${model}${durationSec ? ` ${formatSeconds(durationSec)}` : ''}`,
	)
	let result
	try {
		result = await runSttProfile(
			profile,
			{
				model,
				filename: source.split('/').pop() ?? 'audio',
				format,
				data,
				lang: args.lang,
				diarization: Boolean(args.speakers),
				vocabularyId: vocabularyId || undefined,
				onProgress: taskProgress(),
			},
			io,
			app.dir,
		)
	} catch (error) {
		if (error instanceof VoxError) throw error
		throw voxError(
			'API_ERROR',
			error instanceof Error ? error.message : String(error),
		)
	}
	console.error(`latency ${formatMs(Date.now() - t0)}`)

	const measuredDuration = durationSec || result.duration_sec || 0
	const rec: RunRecord = {
		digest,
		meta: {
			sid,
			source: tilde(source),
			model,
			vocab:
				vocabularyName && args.vocab
					? `${vocabularyName}@${args.vocab}`
					: undefined,
			lang: args.lang,
			created: new Date().toISOString(),
			path: tilde(runDir(store, sid)),
			size: measure(result, measuredDuration),
		},
		args,
		result,
	}
	try {
		await saveRun(store, rec, data, format)
	} catch (error) {
		throw voxError(
			'IO_ERROR',
			`cannot save run: ${error instanceof Error ? error.message : String(error)}`,
		)
	}
	return rec
}

function validateCapabilities(
	profile: ResolvedSttProfile,
	data: Uint8Array,
	format: string,
	durationSec: number,
	langs: string[],
	input: HearInput,
): void {
	const caps = profile.capabilities
	if (input.speakers && !caps.diarization) {
		throw voxError(
			'INVALID_USAGE',
			`${profile.id} (${profile.model}) does not return speaker labels`,
			'remove --speakers or pick a diarization-capable profile',
		)
	}
	if (input.vocab && !caps.vocab) {
		throw voxError(
			'INVALID_USAGE',
			`${profile.id} (${profile.model}) does not support Vox vocabularies`,
			'remove --vocab or pick a vocabulary-capable profile',
		)
	}
	if (caps.formats && !caps.formats.includes(format)) {
		throw voxError(
			'AUDIO_UNSUPPORTED',
			`${profile.id} accepts only ${caps.formats.map((f) => f.toUpperCase()).join(' or ')} audio`,
		)
	}
	if (caps.maxBytes && data.byteLength > caps.maxBytes) {
		const gb = caps.maxBytes / (1024 * 1024 * 1024)
		throw voxError(
			'AUDIO_TOO_LARGE',
			`audio is ${(data.byteLength / (1024 * 1024 * 1024)).toFixed(1)}GB, over the ${gb}GB limit`,
			're-encode it, or split it',
		)
	}
	if (caps.maxSeconds && durationSec > caps.maxSeconds) {
		const hours = caps.maxSeconds / 3600
		throw voxError(
			'AUDIO_TOO_LARGE',
			`audio is ${formatSeconds(durationSec)}, over the ${hours}h limit`,
			`split the file into parts under ${hours} hours`,
		)
	}
	if (caps.maxBase64Bytes) {
		const encodedLen = Math.ceil(data.byteLength / 3) * 4
		if (encodedLen > caps.maxBase64Bytes) {
			const mb = Math.round(caps.maxBase64Bytes / 1_000_000)
			throw voxError(
				'AUDIO_TOO_LARGE',
				`${profile.id} audio exceeds the ${mb} MB Base64 limit (${encodedLen} bytes after encoding)`,
			)
		}
	}
	if (caps.languages && langs.length > 0) {
		if (langs.length !== 1 || !caps.languages.includes(langs[0]!)) {
			const quoted = caps.languages.map((code) => `"${code}"`).join(' or ')
			throw voxError(
				'AUDIO_UNSUPPORTED',
				`${profile.id} accepts one language: ${quoted}`,
			)
		}
	}
}

/** The run as `hear` returns it: full text, or a preview past FOLD_TOKENS. */
function runRecord(rec: RunRecord): Record<string, unknown> {
	if (rec.meta.size.tokens <= FOLD_TOKENS) {
		return { ...rec.meta, text: rec.result.text }
	}
	return { ...rec.meta, preview: preview(rec.result.text, PREVIEW_RUNES) }
}

async function readAudio(
	file: string,
): Promise<{ data: Uint8Array; format: string; source: string }> {
	const source = resolve(expandHome(file))
	let data: Uint8Array
	try {
		data = new Uint8Array(await Bun.file(source).arrayBuffer())
	} catch (error) {
		throw voxError(
			'AUDIO_UNSUPPORTED',
			`cannot read ${file}: ${error instanceof Error ? error.message : String(error)}`,
		)
	}
	const format = extname(source).slice(1).toLowerCase()
	if (!isSupportedFormat(format)) {
		const label = format
			? `.${format}`
			: `${source.split('/').pop()} (no extension)`
		throw voxError(
			'AUDIO_UNSUPPORTED',
			`${label} is not a supported audio format`,
			`supported: ${supportedFormats().join(', ')}`,
		)
	}
	return { data, format, source }
}

function normalizeLangs(value: string[] | undefined): string[] {
	return (value ?? []).map((item) => item.trim()).filter(Boolean)
}

function taskProgress(): (status: string, elapsedMs: number) => void {
	let last = ''
	return (status, elapsedMs) => {
		if (status === last) return
		last = status
		console.error(`task ${status.toLowerCase()} ${formatMs(elapsedMs)}`)
	}
}

function formatSeconds(sec: number): string {
	if (sec === 0) return ''
	if (sec >= 3600)
		return `${Math.floor(sec / 3600)}h${pad2(Math.floor((sec % 3600) / 60))}m`
	if (sec >= 60) return `${Math.floor(sec / 60)}m${pad2(sec % 60)}s`
	return `${sec}s`
}

function formatMs(ms: number): string {
	const sec = Math.round(ms / 1000)
	if (sec < 1) return `${ms}ms`
	return formatSeconds(sec) || '0s'
}

function pad2(n: number): string {
	return String(n).padStart(2, '0')
}
