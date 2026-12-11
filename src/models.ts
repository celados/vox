import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import type {
	SttCapabilities,
	SttProfileConfig,
	SttProtocolId,
	SttRequest,
	TtsProfileConfig,
	TtsProtocolId,
	TtsRequest,
	TtsVoiceInfo,
	VoxConfig,
	VoxConfigExport,
	VoxContext,
	VoxDefaults,
} from './config-api.ts'
import type { AsrResult } from './types.ts'

import { voxError } from './cli-error.ts'
import { expandHome } from './paths.ts'
import { DEFAULT_ENROLLMENT_MODEL } from './protocols/dashscope-tts.ts'
import {
	BUILTIN_STT_PROTOCOLS,
	BUILTIN_TTS_PROTOCOLS,
} from './protocols/index.ts'
import { MIMO_MAX_BASE64_BYTES } from './protocols/mimo-audio.ts'

export const MODEL_FUN_ASR = 'fun-asr'
export const MODEL_QWEN_AUDIO_FILE = 'qwen-audio-3.1-asr-flash-filetrans'
const MODEL_MIMO_ASR = 'mimo-v2.5-asr'
export const MODEL_TTS_PLUS = 'qwen-audio-3.1-tts-plus'
export const MODEL_TTS_FLASH = 'qwen-audio-3.1-tts-flash'
export const DEFAULT_VOICE = 'longanhuan_v3.1'
export const FLASH_VOICES_DOC =
	'https://help.aliyun.com/zh/model-studio/qwen-audio-tts-voice-list'

const MAX_FILE_SECONDS = 12 * 60 * 60
const MAX_FILE_BYTES = 2 * 1024 * 1024 * 1024
const DIARIZATION_WARN_SECONDS = 2 * 60 * 60

const VALID_STT_PROTOCOLS = new Set<SttProtocolId>(BUILTIN_STT_PROTOCOLS)
const VALID_TTS_PROTOCOLS = new Set<TtsProtocolId>(BUILTIN_TTS_PROTOCOLS)

export type ResolvedSttProfile =
	| {
			id: string
			kind: 'builtin'
			protocol: SttProtocolId
			model: string
			endpoint?: string
			capabilities: SttCapabilities
	  }
	| {
			id: string
			kind: 'custom'
			model: string
			capabilities: SttCapabilities
			transcribe: (req: SttRequest, ctx: VoxContext) => Promise<AsrResult>
	  }

export type ResolvedTtsProfile =
	| {
			id: string
			kind: 'builtin'
			protocol: TtsProtocolId
			model: string
			endpoint?: string
			wsEndpoint?: string
			enrollmentModel?: string
			voices: TtsVoiceInfo[]
			voicePattern?: RegExp
	  }
	| {
			id: string
			kind: 'custom'
			model: string
			voices: TtsVoiceInfo[]
			voicePattern?: RegExp
			synthesize: (
				req: TtsRequest,
				ctx: VoxContext,
			) =>
				| Promise<Uint8Array | undefined | void>
				| Uint8Array
				| undefined
				| void
	  }

export type ResolvedCatalog = {
	source: string
	defaults: Required<VoxDefaults>
	stt: Record<string, ResolvedSttProfile>
	tts: Record<string, ResolvedTtsProfile>
}

type SystemVoice = TtsVoiceInfo & {
	model: string
	profile: string
}

const DEFAULT_DEFAULTS: Required<VoxDefaults> = {
	stt: 'fun',
	tts: 'qwen-plus',
	voice: DEFAULT_VOICE,
}

const DEFAULT_STT_CONFIGS: Record<string, SttProfileConfig> = {
	fun: {
		protocol: 'dashscope-filetrans',
		model: MODEL_FUN_ASR,
		capabilities: {
			diarization: true,
			vocab: true,
			superHotwords: false,
			vocabLangs: ['zh', 'en', 'ja'],
			maxSeconds: MAX_FILE_SECONDS,
			maxBytes: MAX_FILE_BYTES,
			diarizationWarnSeconds: DIARIZATION_WARN_SECONDS,
		},
	},
	qwen: {
		protocol: 'dashscope-filetrans',
		model: MODEL_QWEN_AUDIO_FILE,
		capabilities: {
			diarization: true,
			vocab: true,
			superHotwords: true,
			maxSeconds: MAX_FILE_SECONDS,
			maxBytes: MAX_FILE_BYTES,
			diarizationWarnSeconds: DIARIZATION_WARN_SECONDS,
		},
	},
	mimo: {
		protocol: 'mimo-audio-chat',
		model: MODEL_MIMO_ASR,
		capabilities: {
			diarization: false,
			vocab: false,
			superHotwords: false,
			formats: ['mp3', 'wav'],
			maxBase64Bytes: MIMO_MAX_BASE64_BYTES,
			languages: ['zh', 'en'],
		},
	},
}

const DEFAULT_TTS_CONFIGS: Record<string, TtsProfileConfig> = {
	'qwen-plus': {
		protocol: 'dashscope-tts-ws',
		model: MODEL_TTS_PLUS,
		enrollmentModel: DEFAULT_ENROLLMENT_MODEL,
		voices: [
			{ id: 'longanlingxin_v3.1', language: 'zh/en', gender: 'Female' },
			{ id: 'xunanchuan_v3.1', language: 'zh/en', gender: 'Male' },
			{ id: 'longanhuan_v3.1', language: 'zh/en', gender: 'Female' },
			{ id: 'longanfengyue_v3.1', language: 'zh/en', gender: 'Female' },
		],
	},
	'qwen-flash': {
		protocol: 'dashscope-tts-ws',
		model: MODEL_TTS_FLASH,
		voicePattern: /_v3\.1$/,
	},
}

function protocolDefaultCapabilities(
	protocol?: SttProtocolId,
): SttCapabilities {
	if (protocol === 'dashscope-filetrans') {
		return {
			diarization: true,
			vocab: true,
			superHotwords: false,
			maxSeconds: MAX_FILE_SECONDS,
			maxBytes: MAX_FILE_BYTES,
			diarizationWarnSeconds: DIARIZATION_WARN_SECONDS,
		}
	}
	if (protocol === 'mimo-audio-chat') {
		return {
			diarization: false,
			vocab: false,
			superHotwords: false,
			formats: ['mp3', 'wav'],
			maxBase64Bytes: MIMO_MAX_BASE64_BYTES,
			languages: ['zh', 'en'],
		}
	}
	return {
		diarization: false,
		vocab: false,
		superHotwords: false,
	}
}

function cloneBuiltinDefaults(): {
	defaults: Required<VoxDefaults>
	stt: Record<string, SttProfileConfig>
	tts: Record<string, TtsProfileConfig>
} {
	return {
		defaults: { ...DEFAULT_DEFAULTS },
		stt: Object.fromEntries(
			Object.entries(DEFAULT_STT_CONFIGS).map(([id, cfg]) => [
				id,
				{
					...cfg,
					capabilities: cfg.capabilities ? { ...cfg.capabilities } : undefined,
				},
			]),
		),
		tts: Object.fromEntries(
			Object.entries(DEFAULT_TTS_CONFIGS).map(([id, cfg]) => [
				id,
				{
					...cfg,
					voices: cfg.voices?.map((voice) => ({ ...voice })),
				},
			]),
		),
	}
}

export function builtinCatalog(): ResolvedCatalog {
	return compileCatalog(undefined, 'builtin')
}

export async function loadCatalog(
	voxHomeDir: string,
	explicitConfigPath?: string,
): Promise<ResolvedCatalog> {
	const envPath =
		explicitConfigPath !== undefined
			? explicitConfigPath
			: process.env.VOX_CONFIG?.trim()
	let configPath: string | undefined
	if (envPath) {
		configPath = resolve(expandHome(envPath))
		if (!existsSync(configPath)) {
			throw voxError(
				'config_error',
				`VOX_CONFIG file not found: ${configPath}`,
				'check VOX_CONFIG or remove it to use built-in defaults',
			)
		}
	} else {
		const candidate = join(voxHomeDir, 'vox.config.ts')
		if (existsSync(candidate)) configPath = candidate
	}
	if (!configPath) return builtinCatalog()

	let mod: Record<string, unknown>
	try {
		// Cache-bust per path+mtime so tests writing different configs in the same process always see fresh code.
		const url = `${pathToFileURL(configPath).href}?t=${Date.now()}`
		mod = (await import(url)) as Record<string, unknown>
	} catch (error) {
		throw voxError(
			'config_error',
			`cannot load ${configPath}: ${error instanceof Error ? error.message : String(error)}`,
			'check syntax and types against `vox @skill references/config.d.ts`',
		)
	}

	const rawExport = (mod.default ?? mod) as VoxConfigExport | undefined
	let userConfig: VoxConfig
	try {
		if (typeof rawExport === 'function') {
			userConfig = await rawExport(cloneBuiltinDefaults())
		} else if (
			rawExport !== null &&
			typeof rawExport === 'object' &&
			!Array.isArray(rawExport)
		) {
			userConfig = rawExport
		} else {
			throw new Error('default export must be a VoxConfig object or function')
		}
	} catch (error) {
		throw voxError(
			'config_error',
			`invalid config in ${configPath}: ${error instanceof Error ? error.message : String(error)}`,
			'run `vox @skill references/config.d.ts` for the config contract',
		)
	}
	return compileCatalog(userConfig, configPath)
}

function compileCatalog(
	userConfig: VoxConfig | undefined,
	source: string,
): ResolvedCatalog {
	const defaults: Required<VoxDefaults> = {
		...DEFAULT_DEFAULTS,
		...stripUndefined(userConfig?.defaults),
	}

	const rawStt: Record<string, SttProfileConfig> = { ...DEFAULT_STT_CONFIGS }
	if (userConfig?.stt) {
		for (const [id, entry] of Object.entries(userConfig.stt)) {
			if (entry === null) {
				delete rawStt[id]
				continue
			}
			rawStt[id] = entry
		}
	}

	const rawTts: Record<string, TtsProfileConfig> = { ...DEFAULT_TTS_CONFIGS }
	if (userConfig?.tts) {
		for (const [id, entry] of Object.entries(userConfig.tts)) {
			if (entry === null) {
				delete rawTts[id]
				continue
			}
			rawTts[id] = entry
		}
	}

	const stt: Record<string, ResolvedSttProfile> = {}
	for (const [id, cfg] of Object.entries(rawStt)) {
		stt[id] = normalizeSttProfile(id, cfg, source)
	}

	const tts: Record<string, ResolvedTtsProfile> = {}
	for (const [id, cfg] of Object.entries(rawTts)) {
		tts[id] = normalizeTtsProfile(id, cfg, source)
	}

	if (Object.keys(stt).length > 0 && !stt[defaults.stt]) {
		throw voxError(
			'config_error',
			`defaults.stt "${defaults.stt}" is not defined in stt profiles (${source})`,
			`available stt profiles: ${Object.keys(stt).join(', ')}`,
		)
	}
	if (Object.keys(tts).length > 0 && !tts[defaults.tts]) {
		throw voxError(
			'config_error',
			`defaults.tts "${defaults.tts}" is not defined in tts profiles (${source})`,
			`available tts profiles: ${Object.keys(tts).join(', ')}`,
		)
	}

	return { source, defaults, stt, tts }
}

function normalizeSttProfile(
	id: string,
	cfg: SttProfileConfig,
	source: string,
): ResolvedSttProfile {
	if (!cfg || typeof cfg !== 'object') {
		throw voxError('config_error', `stt.${id} must be an object (${source})`)
	}
	if (typeof cfg.model !== 'string' || !cfg.model.trim()) {
		throw voxError(
			'config_error',
			`stt.${id}.model must be a non-empty string (${source})`,
		)
	}
	if ('transcribe' in cfg && typeof cfg.transcribe === 'function') {
		return {
			id,
			kind: 'custom',
			model: cfg.model.trim(),
			capabilities: {
				...protocolDefaultCapabilities(undefined),
				...cfg.capabilities,
			},
			transcribe: cfg.transcribe as (
				req: SttRequest,
				ctx: VoxContext,
			) => Promise<AsrResult>,
		}
	}
	const protocol = 'protocol' in cfg ? cfg.protocol : undefined
	if (!protocol || !VALID_STT_PROTOCOLS.has(protocol)) {
		throw voxError(
			'config_error',
			`stt.${id} needs a built-in protocol (${[...VALID_STT_PROTOCOLS].join(', ')}) or a transcribe() function (${source})`,
		)
	}
	return {
		id,
		kind: 'builtin',
		protocol,
		model: cfg.model.trim(),
		endpoint: 'endpoint' in cfg ? cfg.endpoint : undefined,
		capabilities: {
			...protocolDefaultCapabilities(protocol),
			...cfg.capabilities,
		},
	}
}

function normalizeTtsProfile(
	id: string,
	cfg: TtsProfileConfig,
	source: string,
): ResolvedTtsProfile {
	if (!cfg || typeof cfg !== 'object') {
		throw voxError('config_error', `tts.${id} must be an object (${source})`)
	}
	if (typeof cfg.model !== 'string' || !cfg.model.trim()) {
		throw voxError(
			'config_error',
			`tts.${id}.model must be a non-empty string (${source})`,
		)
	}
	const voices = (cfg.voices ?? []).map((voice) => ({ ...voice }))
	const voicePattern = compilePattern(cfg.voicePattern, `tts.${id}`, source)
	if ('synthesize' in cfg && typeof cfg.synthesize === 'function') {
		return {
			id,
			kind: 'custom',
			model: cfg.model.trim(),
			voices,
			voicePattern,
			synthesize: cfg.synthesize,
		}
	}
	const protocol = 'protocol' in cfg ? cfg.protocol : undefined
	if (!protocol || !VALID_TTS_PROTOCOLS.has(protocol)) {
		throw voxError(
			'config_error',
			`tts.${id} needs a built-in protocol (${[...VALID_TTS_PROTOCOLS].join(', ')}) or a synthesize() function (${source})`,
		)
	}
	return {
		id,
		kind: 'builtin',
		protocol,
		model: cfg.model.trim(),
		endpoint: 'endpoint' in cfg ? cfg.endpoint : undefined,
		wsEndpoint: 'wsEndpoint' in cfg ? cfg.wsEndpoint : undefined,
		enrollmentModel: 'enrollmentModel' in cfg ? cfg.enrollmentModel : undefined,
		voices,
		voicePattern,
	}
}

function compilePattern(
	raw: string | RegExp | undefined,
	label: string,
	source: string,
): RegExp | undefined {
	if (raw === undefined) return undefined
	if (raw instanceof RegExp) return raw
	try {
		return new RegExp(raw)
	} catch (error) {
		throw voxError(
			'config_error',
			`${label}.voicePattern is not a valid RegExp (${source}): ${error instanceof Error ? error.message : String(error)}`,
		)
	}
}

function stripUndefined<T extends Record<string, unknown>>(
	obj: T | undefined,
): Partial<T> {
	if (!obj) return {}
	const out: Record<string, unknown> = {}
	for (const [key, value] of Object.entries(obj)) {
		if (value !== undefined) out[key] = value
	}
	return out as Partial<T>
}

export function resolveSttProfile(
	catalog: ResolvedCatalog,
	id?: string,
): ResolvedSttProfile {
	const key = id || catalog.defaults.stt
	const profile = catalog.stt[key]
	if (!profile) {
		const known = Object.keys(catalog.stt).join(', ')
		throw voxError(
			'invalid_usage',
			`unknown STT model profile "${key}"`,
			known ? `configured profiles: ${known}` : 'vox status',
		)
	}
	return profile
}

export function listSystemVoices(catalog: ResolvedCatalog): SystemVoice[] {
	const out: SystemVoice[] = []
	for (const profile of Object.values(catalog.tts)) {
		for (const voice of profile.voices) {
			out.push({ ...voice, model: profile.model, profile: profile.id })
		}
	}
	return out
}

export function isSystemVoice(
	catalog: ResolvedCatalog,
	voiceId: string,
): boolean {
	return Object.values(catalog.tts).some((profile) =>
		profile.voices.some((voice) => voice.id === voiceId),
	)
}

export function resolveTtsForVoice(
	catalog: ResolvedCatalog,
	voiceId: string,
): ResolvedTtsProfile | undefined {
	const profiles = Object.values(catalog.tts)
	// 1. Exact named system voice match
	for (const profile of profiles) {
		if (profile.voices.some((voice) => voice.id === voiceId)) return profile
	}
	// 2. Cloned voice prefix match (`<model>-<name>-<hash>`)
	for (const profile of profiles) {
		if (voiceId.startsWith(`${profile.model}-`)) return profile
	}
	// 3. Pattern match (e.g. flash voices matching /_v3\.1$/)
	for (const profile of profiles) {
		if (profile.voicePattern?.test(voiceId)) return profile
	}
	return undefined
}

export function enrollmentTtsProfile(
	catalog: ResolvedCatalog,
): Extract<ResolvedTtsProfile, { kind: 'builtin' }> | undefined {
	const preferred = catalog.tts[catalog.defaults.tts]
	if (preferred?.kind === 'builtin' && preferred.enrollmentModel) {
		return preferred
	}
	for (const profile of Object.values(catalog.tts)) {
		if (profile.kind === 'builtin' && profile.enrollmentModel) return profile
	}
	return undefined
}

export function summarizeCatalog(catalog: ResolvedCatalog): {
	source: string
	defaults: Required<VoxDefaults>
	stt: Record<string, { protocol: string; model: string }>
	tts: Record<string, { protocol: string; model: string }>
} {
	const stt: Record<string, { protocol: string; model: string }> = {}
	for (const [id, profile] of Object.entries(catalog.stt)) {
		stt[id] = {
			protocol: profile.kind === 'builtin' ? profile.protocol : 'custom',
			model: profile.model,
		}
	}
	const tts: Record<string, { protocol: string; model: string }> = {}
	for (const [id, profile] of Object.entries(catalog.tts)) {
		tts[id] = {
			protocol: profile.kind === 'builtin' ? profile.protocol : 'custom',
			model: profile.model,
		}
	}
	return {
		source: catalog.source,
		defaults: catalog.defaults,
		stt,
		tts,
	}
}
