import type { RuntimeIO } from '@celados/argc'

import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import {
	decodeOpusToPcm,
	encodePcmToOpus,
	playPcm,
	recordMicrophone,
	wrapPcmAsWav,
	writeWav,
} from './audio.ts'
import { probeKey, redactSecret, requireKey } from './auth.ts'
import { VoxError, voxError } from './cli-error.ts'
import { saveState, type AppConfig } from './config.ts'
import {
	enrollmentTtsProfile,
	FLASH_VOICES_DOC,
	isSystemVoice,
	listSystemVoices,
	resolveTtsForVoice,
	type ResolvedTtsProfile,
} from './models.ts'
import { DashScopeVoiceClient } from './protocols/dashscope-tts.ts'
import { runTtsProfile } from './protocols/index.ts'

type SynthesizeInput = {
	text: string
	voice?: string
	lang?: string
	instruct?: string
	speed?: number
	noCache?: boolean
}

type SynthesizedSpeech = {
	pcm: Uint8Array
	voice: string
	model: string
	cached: boolean
}

type SayInput = SynthesizeInput & {
	output?: string
}

export async function synthesizeSpeech(
	app: AppConfig,
	input: SynthesizeInput,
	io: RuntimeIO,
): Promise<SynthesizedSpeech> {
	const text = input.text
	if (!text.trim()) throw voxError('invalid_usage', 'say requires text')

	let voice = input.voice
	let profile: ResolvedTtsProfile | undefined = voice
		? resolveTtsForVoice(app.catalog, voice)
		: undefined
	if (voice && !profile) {
		throw voxError('invalid_usage', `unknown voice: ${voice}`, 'vox voice.list')
	}
	if (!voice) {
		const last = app.state.last_voice
		const lastProfile = last ? resolveTtsForVoice(app.catalog, last) : undefined
		if (last && lastProfile) {
			voice = last
			profile = lastProfile
		} else {
			voice = app.catalog.defaults.voice
			profile =
				resolveTtsForVoice(app.catalog, voice) ??
				app.catalog.tts[app.catalog.defaults.tts]
		}
	}
	if (!profile) {
		throw voxError('invalid_usage', `unknown voice: ${voice}`, 'vox voice.list')
	}
	const model = profile.model

	const lang = input.lang ?? 'auto'
	const speed = input.speed ?? 1.0
	const instruct = input.instruct ?? ''
	const cacheKey = `${model}:${voice}:${lang}:${instruct}:${text}:${speed.toFixed(1)}`
	const hash = createHash('sha256').update(cacheKey).digest('hex')
	const cacheDir = app.cacheDir
	await mkdir(cacheDir, { recursive: true })
	const opusPath = join(cacheDir, `${hash}.opus`)
	const pcmPath = join(cacheDir, `${hash}.pcm`)

	let pcm: Uint8Array | undefined
	let cached = false
	if (!input.noCache) {
		pcm = await readCachedPcm(opusPath, pcmPath)
		cached = pcm !== undefined
		if (cached) console.error(`cached ${voice}`)
	}

	if (!pcm) {
		console.error(`voice ${voice} (${model})`)
		const chunks: Uint8Array[] = []
		const t0 = Date.now()
		let first = false
		try {
			await runTtsProfile(
				profile,
				{
					model,
					voice,
					text,
					lang,
					instruct: instruct || undefined,
					speechRate: speed,
					onAudio: (chunk) => {
						if (!first) {
							first = true
							console.error(`first audio ${Date.now() - t0}ms`)
						}
						chunks.push(chunk)
					},
				},
				io,
				app.dir,
			)
		} catch (error) {
			if (error instanceof VoxError) throw error
			throw voxError(
				'api_error',
				error instanceof Error ? error.message : String(error),
			)
		}
		pcm = concat(chunks)
		if (!input.noCache && pcm.byteLength > 0) {
			try {
				await writeFile(opusPath, await encodePcmToOpus(pcm))
			} catch {
				await writeFile(pcmPath, pcm)
			}
		}
	}

	app.state.last_voice = voice
	if (lang !== 'auto') app.state.last_lang = lang
	await saveState(app)

	return { pcm, voice, model, cached }
}

export async function say(
	app: AppConfig,
	input: SayInput,
	io: RuntimeIO,
): Promise<unknown> {
	const { pcm, voice, model, cached } = await synthesizeSpeech(app, input, io)

	if (!input.output) await playPcm(pcm)
	if (input.output) await writeWav(input.output, pcm)

	const out: Record<string, unknown> = {
		voice,
		model,
		cached,
		bytes: pcm.byteLength,
	}
	if (input.output) out.output = input.output
	return out
}

const flashHint = `More voices on qwen-audio-3.1-tts-flash (any *_v3.1 id, e.g. loongbella_v3.1): ${FLASH_VOICES_DOC}`

export async function listVoices(
	app: AppConfig,
	io: RuntimeIO,
): Promise<unknown> {
	const system = listSystemVoices(app.catalog).map((voice) => ({
		id: voice.id,
		model: voice.model,
		gender: voice.gender,
		language: voice.language,
	}))
	const enrollProfile = enrollmentTtsProfile(app.catalog)
	if (!enrollProfile) {
		return { system, cloned: [] }
	}
	const probe = await probeKey(io, 'dashscope')
	if (!probe.available) {
		return {
			system,
			cloned: [],
			$hints: [
				'DashScope API key unavailable — vox status shows why',
				flashHint,
			],
		}
	}
	const apiKey = probe.value
	let cloned: Array<{
		name: string
		id: string
		status?: string
		model?: string
	}> = []
	try {
		const client = new DashScopeVoiceClient(
			apiKey,
			enrollProfile.endpoint,
			enrollProfile.enrollmentModel,
		)
		const voices = await client.listVoices(0, 50)
		cloned = voices.map((voice) => ({
			name: extractNameFromVoiceId(voice.voice),
			id: voice.voice,
			status: voice.status,
			model: voice.target_model,
		}))
	} catch (error) {
		const msg = error instanceof Error ? error.message : String(error)
		io.warn(`failed to fetch cloned voices: ${redactSecret(msg, apiKey)}`)
	}
	return { system, cloned, $hints: [flashHint] }
}

const SAMPLE_TEXTS: Record<string, string> = {
	zh: '今天天气真不错，适合出去走走。技术正在以前所未有的速度发展，改变着我们的生活方式。',
	en: 'The quick brown fox jumps over the lazy dog. Technology is evolving faster than ever before, reshaping how we live and work.',
	ja: '今日はとても良い天気ですね。テクノロジーはかつてないスピードで進化しています。私たちの生活を大きく変えています。',
}

type VoiceRecordInput = {
	name?: string
	file?: string
	lang?: string
	duration?: number
}

export async function recordVoice(
	app: AppConfig,
	input: VoiceRecordInput,
	io: RuntimeIO,
): Promise<unknown> {
	const enrollProfile = enrollmentTtsProfile(app.catalog)
	if (!enrollProfile) {
		throw voxError(
			'invalid_usage',
			'no configured TTS profile supports DashScope voice enrollment',
			'check your vox.config.ts or run `vox status`',
		)
	}
	const lang = input.lang || (await detectSystemLang())
	const duration = input.duration ?? 15

	let wavData: Uint8Array
	if (input.file) {
		wavData = new Uint8Array(await Bun.file(input.file).arrayBuffer())
		console.error(`using ${input.file}`)
	} else {
		if (!process.stdin.isTTY) {
			throw voxError(
				'invalid_usage',
				'microphone capture needs a TTY, or pass --file',
				'vox voice.record --file sample.wav --name myvoice',
			)
		}
		const sample = SAMPLE_TEXTS[lang] ?? SAMPLE_TEXTS.en!
		console.error(
			`Read this aloud:\n  ${sample}\nRecording for ${duration}s...`,
		)
		const pcm = await recordMicrophone(duration)
		console.error(`recorded ${pcm.byteLength} bytes`)
		wavData = wrapPcmAsWav(pcm)
		const local = join(
			app.dir,
			'voices',
			`recording-${Math.floor(Date.now() / 1000)}.wav`,
		)
		await mkdir(join(app.dir, 'voices'), { recursive: true })
		await writeFile(local, wavData)
	}

	const name = input.name || `vox${Date.now() % 10_000_000_000}`
	if (!/^[A-Za-z0-9]{1,10}$/.test(name)) {
		throw voxError(
			'invalid_usage',
			`voice name must be 1-10 letters or digits: ${name}`,
		)
	}
	console.error(`enrolling ${name}...`)
	const apiKey = await requireKey(io, 'dashscope')
	let voiceId: string
	try {
		const client = new DashScopeVoiceClient(
			apiKey,
			enrollProfile.endpoint,
			enrollProfile.enrollmentModel,
		)
		const created = await client.enrollVoice(
			enrollProfile.model,
			name,
			Buffer.from(wavData).toString('base64'),
			lang,
		)
		voiceId = created.voiceId
		await waitVoiceReady(client, voiceId, created.status)
	} catch (error) {
		throw voxError(
			'api_error',
			error instanceof Error ? error.message : String(error),
		)
	}

	app.state.last_voice = voiceId
	await saveState(app)
	return {
		voiceId,
		name,
		$hints: [`vox say --voice ${voiceId} --text 'Hello!'`],
	}
}

export async function removeVoice(
	app: AppConfig,
	voiceId: string,
	io: RuntimeIO,
): Promise<unknown> {
	if (isSystemVoice(app.catalog, voiceId)) {
		throw voxError('invalid_usage', `cannot delete system voice: ${voiceId}`)
	}
	const enrollProfile = enrollmentTtsProfile(app.catalog)
	if (!enrollProfile) {
		throw voxError(
			'invalid_usage',
			'no configured TTS profile supports DashScope voice deletion',
		)
	}
	const apiKey = await requireKey(io, 'dashscope')
	try {
		const client = new DashScopeVoiceClient(
			apiKey,
			enrollProfile.endpoint,
			enrollProfile.enrollmentModel,
		)
		await client.deleteVoice(voiceId)
	} catch (error) {
		throw voxError(
			'api_error',
			error instanceof Error ? error.message : String(error),
		)
	}
	if (app.state.last_voice === voiceId) {
		app.state.last_voice = undefined
		await saveState(app)
	}
	return { removed: voiceId }
}

export async function cacheStatus(app: AppConfig): Promise<unknown> {
	const dir = app.cacheDir
	let entries: string[]
	try {
		entries = await readdir(dir)
	} catch {
		return { path: dir, files: 0, bytes: 0 }
	}
	let bytes = 0
	for (const name of entries) {
		try {
			bytes += (await stat(join(dir, name))).size
		} catch {
			continue
		}
	}
	return { path: dir, files: entries.length, bytes }
}

export async function cacheClear(app: AppConfig): Promise<unknown> {
	const dir = app.cacheDir
	let entries: string[]
	try {
		entries = await readdir(dir)
	} catch {
		return { removed: 0, bytes: 0 }
	}
	let removed = 0
	let bytes = 0
	for (const name of entries) {
		const path = join(dir, name)
		try {
			bytes += (await stat(path)).size
			await rm(path)
			removed += 1
		} catch {
			continue
		}
	}
	return { removed, bytes }
}

export function extractNameFromVoiceId(voiceId: string): string {
	// Qwen-Audio-3.1-TTS cloned voice ids look like qwen-audio-3.1-tts-plus-<name>-<hash>.
	const match = /^qwen-audio-[^-]+-tts-(?:plus|flash)-([^-]+)-/.exec(voiceId)
	return match?.[1] ?? voiceId
}

async function waitVoiceReady(
	client: DashScopeVoiceClient,
	voiceId: string,
	initialStatus?: string,
): Promise<void> {
	if (initialStatus === 'OK') return
	const deadline = Date.now() + 60_000
	for (;;) {
		const { status } = await client.queryVoice(voiceId)
		if (status === 'OK') return
		if (status === 'UNDEPLOYED' || status === 'FAILED') {
			throw new Error(`voice ${voiceId} enrollment ${status}`)
		}
		if (Date.now() > deadline) {
			throw new Error(`voice ${voiceId} still ${status ?? 'pending'} after 60s`)
		}
		await new Promise((resolve) => setTimeout(resolve, 1000))
	}
}

async function readCachedPcm(
	opusPath: string,
	pcmPath: string,
): Promise<Uint8Array | undefined> {
	try {
		const opus = new Uint8Array(await readFile(opusPath))
		if (opus.byteLength > 0) return await decodeOpusToPcm(opus)
	} catch {
		// miss or ffmpeg missing — try raw PCM fallback
	}
	try {
		const pcm = new Uint8Array(await readFile(pcmPath))
		if (pcm.byteLength > 0) return pcm
	} catch {
		return undefined
	}
	return undefined
}

async function detectSystemLang(): Promise<string> {
	const raw =
		process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || ''
	if (raw.toLowerCase().startsWith('zh')) return 'zh'
	if (raw.toLowerCase().startsWith('ja')) return 'ja'
	return 'en'
}

function concat(chunks: Uint8Array[]): Uint8Array {
	const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0)
	const out = new Uint8Array(total)
	let offset = 0
	for (const chunk of chunks) {
		out.set(chunk, offset)
		offset += chunk.byteLength
	}
	return out
}
