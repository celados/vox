import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import type {
	NotifyActionConfig,
	NotifyActionHandler,
	NotifyColor,
	NotifySceneConfig,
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
} from './docs/config.d.ts'
import type { AsrResult } from './types.ts'

import { voxError } from './cli-error.ts'
import { expandHome } from './paths.ts'
import { DEFAULT_ENROLLMENT_MODEL } from './protocols/dashscope-tts.ts'
import { DEFAULT_FISH_ENDPOINT } from './protocols/fish-tts.ts'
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
export const MODEL_TTS_FISH = 's2.1-pro-free'
export const DEFAULT_VOICE = 'longanhuan_v3.1'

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

export type ResolvedNotifyAction = {
	id: string
	label: string
	primary: boolean
	sound: string | false
	onPress?: NotifyActionHandler
}

export type ResolvedNotifyScene = {
	id: string
	description: string
	title: string
	color: NotifyColor
	icon: string
	repeat: number
	interval: number
	linger: number
	sound: string | false
	voice?: string
	instruct?: string
	speed?: number
	actions: ResolvedNotifyAction[]
}

export type ResolvedCatalog = {
	source: string
	defaults: Required<VoxDefaults>
	stt: Record<string, ResolvedSttProfile>
	tts: Record<string, ResolvedTtsProfile>
	scenes: Record<string, ResolvedNotifyScene>
}

type SystemVoice = TtsVoiceInfo & {
	model: string
	profile: string
}

const VALID_NOTIFY_COLORS = new Set<NotifyColor>([
	'blue',
	'green',
	'orange',
	'red',
	'purple',
	'gray',
])

const DEFAULT_DEFAULTS: Required<VoxDefaults> = {
	stt: 'fun',
	tts: 'qwen-plus',
	voice: DEFAULT_VOICE,
	scene: 'info',
}

const DEFAULT_SCENES: Record<string, NotifySceneConfig> = {
	info: {
		description: 'General voice notification with confirmation',
		title: 'vox 语音提醒',
		color: 'blue',
		icon: 'speaker.wave.2.fill',
		repeat: 3,
		interval: 15,
		linger: 10,
		sound: 'Glass',
		actions: {
			complete: { label: '已收到', primary: true },
			ignore: { label: '忽略', sound: false },
		},
	},
	success: {
		description: 'Completion notice that plays once and auto-dismisses',
		title: '已完成',
		color: 'green',
		icon: 'checkmark.circle.fill',
		repeat: 1,
		interval: 0,
		linger: 8,
		sound: 'Glass',
		actions: {
			complete: { label: '知道了', primary: true },
		},
	},
	warn: {
		description: 'Warning notification that repeats until acknowledged',
		title: '需要注意',
		color: 'orange',
		icon: 'exclamationmark.triangle.fill',
		repeat: 3,
		interval: 15,
		linger: 15,
		sound: 'Pop',
		actions: {
			complete: { label: '已收到', primary: true },
			ignore: { label: '忽略', sound: false },
		},
	},
	urgent: {
		description: 'High-priority alert with faster repeats and prominent sound',
		title: '紧急提醒',
		color: 'red',
		icon: 'bell.badge.fill',
		repeat: 5,
		interval: 10,
		linger: 20,
		sound: 'Hero',
		actions: {
			complete: { label: '立即处理', primary: true },
			ignore: { label: '忽略', sound: false },
		},
	},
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
	fish: {
		protocol: 'fish-tts',
		model: MODEL_TTS_FISH,
		endpoint: DEFAULT_FISH_ENDPOINT,
		voicePattern: /^[0-9a-f]{32}$/i,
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
	scenes: Record<string, NotifySceneConfig>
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
		scenes: Object.fromEntries(
			Object.entries(DEFAULT_SCENES).map(([id, cfg]) => [
				id,
				{
					...cfg,
					actions: cfg.actions
						? Object.fromEntries(
								Object.entries(cfg.actions).map(([actionId, action]) => [
									actionId,
									{ ...action },
								]),
							)
						: undefined,
				},
			]),
		),
	}
}

export function builtinCatalog(): ResolvedCatalog {
	return compileCatalog([], 'builtin')
}

function findProjectConfig(cwd = process.cwd()): string | undefined {
	let current = resolve(cwd)
	for (;;) {
		const agentCfg = join(current, '.agents', 'vox.config.ts')
		if (existsSync(agentCfg)) return agentCfg
		const rootCfg = join(current, 'vox.config.ts')
		if (existsSync(rootCfg)) return rootCfg
		if (existsSync(join(current, '.git'))) return undefined
		const parent = dirname(current)
		if (parent === current) return undefined
		current = parent
	}
}

async function loadConfigFile(configPath: string): Promise<VoxConfig> {
	let mod: Record<string, unknown>
	try {
		// Cache-bust per import so tests writing different configs in the same process always see fresh code.
		const url = `${pathToFileURL(configPath).href}?t=${Date.now()}-${Math.random().toString(36).slice(2)}`
		mod = (await import(url)) as Record<string, unknown>
	} catch (error) {
		throw voxError(
			'CONFIG_ERROR',
			`cannot load ${configPath}: ${error instanceof Error ? error.message : String(error)}`,
			'check syntax and types against `vox @doc.toc config.d.ts`',
		)
	}

	const rawExport = (mod.default ?? mod) as VoxConfigExport | undefined
	try {
		if (typeof rawExport === 'function') {
			return await rawExport(cloneBuiltinDefaults())
		}
		if (
			rawExport !== null &&
			typeof rawExport === 'object' &&
			!Array.isArray(rawExport)
		) {
			return rawExport
		}
		throw new Error('default export must be a VoxConfig object or function')
	} catch (error) {
		throw voxError(
			'CONFIG_ERROR',
			`invalid config in ${configPath}: ${error instanceof Error ? error.message : String(error)}`,
			'run `vox @doc.toc config.d.ts` for the config contract',
		)
	}
}

export async function loadCatalog(
	voxHomeDir: string,
	explicitConfigPath?: string,
	cwd = process.cwd(),
): Promise<ResolvedCatalog> {
	const envPath =
		explicitConfigPath !== undefined
			? explicitConfigPath
			: process.env.VOX_CONFIG?.trim()
	const configPaths: string[] = []
	if (envPath) {
		const resolved = resolve(expandHome(envPath))
		if (!existsSync(resolved)) {
			throw voxError(
				'CONFIG_ERROR',
				`VOX_CONFIG file not found: ${resolved}`,
				'check VOX_CONFIG or remove it to use built-in defaults',
			)
		}
		configPaths.push(resolved)
	} else {
		const candidate = join(voxHomeDir, 'vox.config.ts')
		if (existsSync(candidate)) configPaths.push(resolve(candidate))
	}

	const projectCfg = findProjectConfig(cwd)
	if (projectCfg && !configPaths.includes(projectCfg)) {
		configPaths.push(projectCfg)
	}

	if (configPaths.length === 0) return builtinCatalog()

	const layers: Array<{ config: VoxConfig; source: string }> = []
	for (const path of configPaths) {
		layers.push({ config: await loadConfigFile(path), source: path })
	}
	return compileCatalog(layers, configPaths.join(' + '))
}

function compileCatalog(
	layers: Array<{ config: VoxConfig; source: string }>,
	source: string,
): ResolvedCatalog {
	const defaults: Required<VoxDefaults> = { ...DEFAULT_DEFAULTS }
	const rawStt: Record<string, SttProfileConfig> = { ...DEFAULT_STT_CONFIGS }
	const rawTts: Record<string, TtsProfileConfig> = { ...DEFAULT_TTS_CONFIGS }
	let scenes = resolveSceneLayer({}, DEFAULT_SCENES, 'builtin')

	for (const layer of layers) {
		const cfg = layer.config
		Object.assign(defaults, stripUndefined(cfg.defaults))
		if (cfg.stt) {
			for (const [id, entry] of Object.entries(cfg.stt)) {
				if (entry === null) {
					delete rawStt[id]
					continue
				}
				rawStt[id] = entry
			}
		}
		if (cfg.tts) {
			for (const [id, entry] of Object.entries(cfg.tts)) {
				if (entry === null) {
					delete rawTts[id]
					continue
				}
				rawTts[id] = entry
			}
		}
		if (cfg.scenes) {
			scenes = resolveSceneLayer(scenes, cfg.scenes, layer.source)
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
			'CONFIG_ERROR',
			`defaults.stt "${defaults.stt}" is not defined in stt profiles (${source})`,
			`available stt profiles: ${Object.keys(stt).join(', ')}`,
		)
	}
	if (Object.keys(tts).length > 0 && !tts[defaults.tts]) {
		throw voxError(
			'CONFIG_ERROR',
			`defaults.tts "${defaults.tts}" is not defined in tts profiles (${source})`,
			`available tts profiles: ${Object.keys(tts).join(', ')}`,
		)
	}
	if (Object.keys(scenes).length > 0 && !scenes[defaults.scene]) {
		throw voxError(
			'CONFIG_ERROR',
			`defaults.scene "${defaults.scene}" is not defined in scenes (${source})`,
			`available scenes: ${Object.keys(scenes).join(', ')}`,
		)
	}

	return { source, defaults, stt, tts, scenes }
}

function resolveSceneLayer(
	baseScenes: Record<string, ResolvedNotifyScene>,
	entries: Record<string, NotifySceneConfig | null>,
	source: string,
): Record<string, ResolvedNotifyScene> {
	const next: Record<string, ResolvedNotifyScene> = { ...baseScenes }
	const defs: Record<string, NotifySceneConfig> = {}
	for (const [id, entry] of Object.entries(entries)) {
		if (entry === null) {
			delete next[id]
			continue
		}
		if (!entry || typeof entry !== 'object') {
			throw voxError(
				'CONFIG_ERROR',
				`scenes.${id} must be an object (${source})`,
			)
		}
		defs[id] = entry
	}

	const resolved = new Map<string, ResolvedNotifyScene>()
	const resolving = new Set<string>()
	const resolveOne = (id: string): ResolvedNotifyScene => {
		const cached = resolved.get(id)
		if (cached) return cached
		if (resolving.has(id)) {
			throw voxError(
				'CONFIG_ERROR',
				`circular scene inheritance detected at "${id}" (${source})`,
			)
		}
		const cfg = defs[id]!
		resolving.add(id)
		let parent: ResolvedNotifyScene | undefined
		if (cfg.extends === undefined) {
			// Later layers inherit fields from an existing lower-layer scene of the same name.
			parent = baseScenes[id]
		} else if (cfg.extends === id) {
			if (!(id in baseScenes)) {
				throw voxError(
					'CONFIG_ERROR',
					`circular scene inheritance detected at "${id}" (${source})`,
				)
			}
			parent = baseScenes[id]
		} else if (cfg.extends in defs) {
			parent = resolveOne(cfg.extends)
		} else if (cfg.extends in next) {
			parent = next[cfg.extends]
		} else {
			const available = [
				...new Set([...Object.keys(next), ...Object.keys(defs)]),
			]
			throw voxError(
				'CONFIG_ERROR',
				`scenes.${id} extends unknown scene "${cfg.extends}" (${source})`,
				`available scenes: ${available.join(', ')}`,
			)
		}
		resolving.delete(id)
		const normalized = normalizeScene(id, cfg, parent, source)
		resolved.set(id, normalized)
		next[id] = normalized
		return normalized
	}

	for (const id of Object.keys(defs)) {
		resolveOne(id)
	}
	return next
}

function normalizeScene(
	id: string,
	cfg: NotifySceneConfig,
	parent: ResolvedNotifyScene | undefined,
	source: string,
): ResolvedNotifyScene {
	const color = cfg.color ?? parent?.color ?? 'blue'
	if (!VALID_NOTIFY_COLORS.has(color)) {
		throw voxError(
			'CONFIG_ERROR',
			`scenes.${id}.color "${String(color)}" must be one of ${[...VALID_NOTIFY_COLORS].join(', ')} (${source})`,
		)
	}
	const repeat = cfg.repeat ?? parent?.repeat ?? 3
	if (!Number.isInteger(repeat) || repeat < 1) {
		throw voxError(
			'CONFIG_ERROR',
			`scenes.${id}.repeat must be an integer >= 1 (${source})`,
		)
	}
	const interval = cfg.interval ?? parent?.interval ?? 15
	if (
		typeof interval !== 'number' ||
		!Number.isFinite(interval) ||
		interval < 0
	) {
		throw voxError(
			'CONFIG_ERROR',
			`scenes.${id}.interval must be a number >= 0 (${source})`,
		)
	}
	const linger = cfg.linger ?? parent?.linger ?? 10
	if (typeof linger !== 'number' || !Number.isFinite(linger) || linger < 0) {
		throw voxError(
			'CONFIG_ERROR',
			`scenes.${id}.linger must be a number >= 0 (${source})`,
		)
	}
	const sound = cfg.sound !== undefined ? cfg.sound : (parent?.sound ?? 'Glass')
	const title = cfg.title ?? parent?.title ?? 'vox 语音提醒'
	const description = cfg.description ?? parent?.description ?? ''
	const icon = cfg.icon ?? parent?.icon ?? 'speaker.wave.2.fill'
	const voice = cfg.voice ?? parent?.voice
	const instruct = cfg.instruct ?? parent?.instruct
	const speed = cfg.speed ?? parent?.speed
	if (
		speed !== undefined &&
		(typeof speed !== 'number' || !Number.isFinite(speed) || speed <= 0)
	) {
		throw voxError(
			'CONFIG_ERROR',
			`scenes.${id}.speed must be a finite number > 0 (${source})`,
		)
	}

	const actions = cfg.actions
		? normalizeSceneActions(id, cfg.actions, sound, source)
		: parent
			? parent.actions.map((a) => ({ ...a }))
			: normalizeSceneActions(
					id,
					{
						complete: { label: '已收到', primary: true },
						ignore: { label: '忽略', sound: false },
					},
					sound,
					source,
				)

	return {
		id,
		description,
		title,
		color,
		icon,
		repeat,
		interval,
		linger,
		sound,
		voice,
		instruct,
		speed,
		actions,
	}
}

function normalizeSceneActions(
	sceneId: string,
	raw: Record<string, NotifyActionConfig>,
	sceneSound: string | false,
	source: string,
): ResolvedNotifyAction[] {
	const entries = Object.entries(raw)
	if (entries.length === 0) {
		throw voxError(
			'CONFIG_ERROR',
			`scenes.${sceneId}.actions must define at least one action (${source})`,
		)
	}
	const hasExplicitPrimary = entries.some(([, cfg]) => cfg?.primary === true)
	return entries.map(([actionId, cfg], idx) => {
		if (
			!cfg ||
			typeof cfg !== 'object' ||
			typeof cfg.label !== 'string' ||
			!cfg.label.trim()
		) {
			throw voxError(
				'CONFIG_ERROR',
				`scenes.${sceneId}.actions.${actionId}.label must be a non-empty string (${source})`,
			)
		}
		const primary = cfg.primary ?? (!hasExplicitPrimary && idx === 0)
		const sound =
			cfg.sound !== undefined ? cfg.sound : primary ? sceneSound : false
		return {
			id: actionId,
			label: cfg.label.trim(),
			primary,
			sound,
			onPress: cfg.onPress,
		}
	})
}

export function resolveScene(
	catalog: ResolvedCatalog,
	id?: string,
): ResolvedNotifyScene {
	const key = id || catalog.defaults.scene
	const scene = catalog.scenes[key]
	if (!scene) {
		const known = Object.keys(catalog.scenes).join(', ')
		throw voxError(
			'INVALID_USAGE',
			`unknown notification scene "${key}"`,
			known
				? `available scenes: ${known}  ·  vox notify.list`
				: 'vox notify.list',
		)
	}
	return scene
}

function normalizeSttProfile(
	id: string,
	cfg: SttProfileConfig,
	source: string,
): ResolvedSttProfile {
	if (!cfg || typeof cfg !== 'object') {
		throw voxError('CONFIG_ERROR', `stt.${id} must be an object (${source})`)
	}
	if (typeof cfg.model !== 'string' || !cfg.model.trim()) {
		throw voxError(
			'CONFIG_ERROR',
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
			'CONFIG_ERROR',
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
		throw voxError('CONFIG_ERROR', `tts.${id} must be an object (${source})`)
	}
	if (typeof cfg.model !== 'string' || !cfg.model.trim()) {
		throw voxError(
			'CONFIG_ERROR',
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
			'CONFIG_ERROR',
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
			'CONFIG_ERROR',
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
			'INVALID_USAGE',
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
