/**
 * @file Typed contract of vox.config.ts: STT/TTS profiles, custom protocols, voices, defaults and notification scenes.
 *
 * `~/.vox/vox.config.ts` (`$VOX_HOME/vox.config.ts`, or the file named by
 * `$VOX_CONFIG`) and a project `.agents/vox.config.ts` / `vox.config.ts`
 * default-export a {@link VoxConfigExport}. Edits take effect on the next
 * call, without upgrading the binary.
 *
 * Protocols are built in by ID (`dashscope-filetrans`, `mimo-audio-chat`,
 * `dashscope-tts-ws`, `fish-tts`), while model IDs, capabilities, voices, and defaults live
 * in config — or you can plug in custom `transcribe` / `synthesize` functions
 * directly in TypeScript.
 *
 * ```ts
 * export default {
 *   defaults: { stt: 'qwen', voice: 'longanhuan_v3.1' },
 *   stt: {
 *     qwen: {
 *       protocol: 'dashscope-filetrans',
 *       model: 'qwen-audio-3.2-asr-flash-filetrans',
 *       capabilities: { diarization: true, vocab: true, superHotwords: true },
 *     },
 *   },
 * }
 * ```
 */

/** Built-in STT wire protocol identifiers. */
export type SttProtocolId = 'dashscope-filetrans' | 'mimo-audio-chat'

/** Built-in TTS wire protocol identifiers. */
export type TtsProtocolId = 'dashscope-tts-ws' | 'fish-tts'

/**
 * Built-in credential providers resolved via `env` then `latch`: `dashscope`
 * (Qwen/Fun ASR and TTS), `mimo` (MiMo ASR), `fish` (`fish-tts`, key `FISH_API_KEY`).
 */
export type BuiltinProvider = 'dashscope' | 'mimo' | 'fish'

export type AsrWord = {
	text: string
	begin_time: number
	end_time: number
	punctuation: string
	confidence?: number
}

export type Sentence = {
	begin_time: number
	end_time: number
	text: string
	speaker?: string
	speaker_name?: string
	speaker_identity?: string
	words?: AsrWord[]
}

export type SttResult = {
	identification?: unknown
	text: string
	sentences?: Sentence[]
	duration_sec?: number
}

/** Runtime context passed to custom protocol handlers. */
export type VoxContext = {
	/**
	 * Resolve a secret from argc's resolver chain (e.g. `['env:MY_KEY', 'latch://<id>#key']`).
	 * Resolved values are automatically registered for stderr redaction.
	 */
	resolveKey: (refs: readonly string[]) => Promise<string>
	/** Resolve a built-in provider key (`dashscope` or `mimo`). */
	providerKey: (provider: BuiltinProvider) => Promise<string>
	/** Write diagnostic or progress messages to stderr (stdout is reserved for YAML output). */
	log: (...values: unknown[]) => void
	/** Active vox home directory (`VOX_HOME` or `~/.vox`). */
	home: string
}

export type SttCapabilities = {
	/** Supports speaker diarization (`--speakers` / `--identify`). */
	diarization: boolean
	/** Supports hotword vocabularies (`--vocab`). */
	vocab: boolean
	/** Supports super hotwords (weight 50). */
	superHotwords: boolean
	/** Optional allowlist of vocabulary language codes; omitted allows any language. */
	vocabLangs?: string[]
	/** Optional allowlist of audio file extensions (lowercase, without dot). */
	formats?: string[]
	/** Maximum audio duration in seconds. */
	maxSeconds?: number
	/** Maximum raw file size in bytes. */
	maxBytes?: number
	/** Maximum base64-encoded payload size in bytes. */
	maxBase64Bytes?: number
	/** Optional allowlist of single language hint values. */
	languages?: string[]
	/** Optional diarization duration threshold in seconds for a slow-task warning. */
	diarizationWarnSeconds?: number
}

export type SttRequest = {
	/** Resolved model identifier from the profile config. */
	model: string
	/** Original audio file basename (e.g. `meeting.m4a`). */
	filename: string
	/** Lowercase file extension without leading dot (e.g. `wav`, `mp3`, `m4a`). */
	format: string
	/** Raw audio bytes. */
	data: Uint8Array
	/** Normalized language hints, if provided. */
	lang?: string[]
	/** Whether speaker diarization was requested. */
	diarization: boolean
	/** Remote vocabulary id when synced by the protocol. */
	vocabularyId?: string
	/** Optional progress callback for long-running async tasks. */
	onProgress?: (status: string, elapsedMs: number) => void
}

type BuiltinSttProfileConfig = {
	protocol: SttProtocolId
	/** Upstream model identifier sent on the wire and hashed into the run id. */
	model: string
	/** Optional HTTP API base URL override. */
	endpoint?: string
	capabilities?: Partial<SttCapabilities>
}

type CustomSttProfileConfig = {
	/** Model identifier hashed into the run id and passed to `transcribe`. */
	model: string
	capabilities?: Partial<SttCapabilities>
	/** Custom STT handler executed in-process with the vox runtime context. */
	transcribe: (req: SttRequest, ctx: VoxContext) => Promise<SttResult>
}

export type SttProfileConfig = BuiltinSttProfileConfig | CustomSttProfileConfig

export type TtsVoiceInfo = {
	id: string
	gender: string
	language: string
}

export type TtsRequest = {
	/** Resolved model identifier from the profile config. */
	model: string
	/** Target voice id. */
	voice: string
	/** Text to speak. */
	text: string
	/** Single language hint (`zh`, `en`, ...) or `'auto'`. */
	lang?: string
	/** Optional free-text delivery style instruction. */
	instruct?: string
	/** Speech rate multiplier (default 1.0). */
	speechRate: number
	/** Emit raw 24 kHz 16-bit mono PCM audio chunks. */
	onAudio: (pcm: Uint8Array) => void
}

type BuiltinTtsProfileConfig = {
	protocol: TtsProtocolId
	/** Upstream model identifier sent on the wire and hashed into the TTS cache key. */
	model: string
	/** Optional HTTP API base URL override (voice enrollment / listing). */
	endpoint?: string
	/** Optional WebSocket inference endpoint override. */
	wsEndpoint?: string
	/** Enrollment service model name (when this profile accepts cloned voices). */
	enrollmentModel?: string
	/** Named system voices routed to this profile. */
	voices?: TtsVoiceInfo[]
	/** Optional regex (string or RegExp) matching additional voice ids routed to this profile. */
	voicePattern?: string | RegExp
}

type CustomTtsProfileConfig = {
	/** Model identifier hashed into the TTS cache key and passed to `synthesize`. */
	model: string
	/** Named system voices routed to this profile. */
	voices?: TtsVoiceInfo[]
	/** Optional regex (string or RegExp) matching additional voice ids routed to this profile. */
	voicePattern?: string | RegExp
	/**
	 * Custom TTS handler. Call `req.onAudio(chunk)` for streaming 24 kHz 16-bit
	 * mono PCM chunks, or return the complete PCM `Uint8Array`.
	 */
	synthesize: (
		req: TtsRequest,
		ctx: VoxContext,
	) => Promise<Uint8Array | undefined | void> | Uint8Array | undefined | void
}

export type TtsProfileConfig = BuiltinTtsProfileConfig | CustomTtsProfileConfig

export type NotifyColor =
	| 'blue'
	| 'green'
	| 'orange'
	| 'red'
	| 'purple'
	| 'gray'

export type NotifyHookContext = {
	action: string
	label: string
	scene: string
	title: string
	text: string
	plays: number
}

export type NotifyActionHandler =
	| string
	| ((ctx: NotifyHookContext) => void | Promise<void>)

export type NotifyActionConfig = {
	/** Button label shown on the notification card. */
	label: string
	/** Highlight as the primary action button. Defaults to true for the first action if none marked. */
	primary?: boolean
	/** System sound name (e.g. 'Glass', 'Pop', 'Hero'), audio file path, or false to mute. */
	sound?: string | false
	/** Shell command string or async TS callback executed when this action is pressed. */
	onPress?: NotifyActionHandler
}

export type NotifySceneConfig = {
	/** Base scene to inherit from (e.g. 'info', 'success', 'warn', 'urgent', or another custom scene). */
	extends?: string
	/** Short description shown in `vox notify.list` so agents know when to pick this scene. */
	description?: string
	/** Default notification card title. */
	title?: string
	/** Accent color for the icon badge and primary button. */
	color?: NotifyColor
	/** macOS SF Symbol name for the left icon badge (e.g. 'speaker.wave.2.fill'). */
	icon?: string
	/** Maximum number of voice playbacks (integer >= 1). */
	repeat?: number
	/** Seconds to wait between consecutive playbacks (>= 0). */
	interval?: number
	/** Seconds the card stays visible after the final playback before auto-dismissing (>= 0). */
	linger?: number
	/** Default confirmation sound when a primary action is pressed (name, path, or false). */
	sound?: string | false
	/** Optional default TTS voice id for this scene. */
	voice?: string
	/** Optional default TTS delivery style instruction for this scene. */
	instruct?: string
	/** Optional default TTS speech rate for this scene (finite number > 0). */
	speed?: number
	/**
	 * Interactive actions rendered on the card. Replaces inherited actions when specified.
	 * 1–3 actions render directly as buttons; more than 3 fold actions from the 3rd onward into a native menu.
	 */
	actions?: Record<string, NotifyActionConfig>
}

export type VoxDefaults = {
	/** Default STT profile id used when `hear --model` is omitted. */
	stt?: string
	/** Default TTS profile id (used for voice enrollment when not overridden). */
	tts?: string
	/** Default TTS voice id when `say --voice` is omitted and no voice is remembered. */
	voice?: string
	/** Default notification scene id when `notify.trigger --scene` is omitted. */
	scene?: string
}

export type VoxConfig = {
	defaults?: VoxDefaults
	/**
	 * Merge STT profiles by key. A key you set replaces that whole profile (it does not
	 * merge field by field); to tweak a built-in, use the function form of
	 * {@link VoxConfigExport} and spread `builtin.stt.<id>`. `null` disables a built-in profile.
	 */
	stt?: Record<string, SttProfileConfig | null>
	/**
	 * Merge TTS profiles by key (built-ins include the Fish Audio `fish-tts` profile).
	 * A key you set replaces that whole profile; to tweak a built-in, use the function
	 * form of {@link VoxConfigExport} and spread `builtin.tts.<id>`. `null` disables a built-in profile.
	 */
	tts?: Record<string, TtsProfileConfig | null>
	/**
	 * Define or override notification scenes; set a key to `null` to disable a built-in scene.
	 * Overriding an existing scene key inherits fields from the lower layer by default
	 * (`extends: '<same-id>'` is equivalent); set `extends: '<other>'` to inherit from another scene.
	 */
	scenes?: Record<string, NotifySceneConfig | null>
}

/**
 * Default export of `vox.config.ts`: either a partial config object merged over
 * built-in defaults, or a function receiving the built-in config to derive one.
 */
export type VoxConfigExport =
	| VoxConfig
	| ((builtin: {
			defaults: Required<VoxDefaults>
			stt: Record<string, SttProfileConfig>
			tts: Record<string, TtsProfileConfig>
			scenes: Record<string, NotifySceneConfig>
	  }) => VoxConfig | Promise<VoxConfig>)
