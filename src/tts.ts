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
import { voxError } from './cli-error.ts'
import { saveState, type AppConfig } from './config.ts'
import {
	DashScopeClient,
	DEFAULT_VOICE,
	FLASH_VOICES_DOC,
	isSystemVoice,
	MODEL_TTS_FLASH,
	MODEL_TTS_PLUS,
	modelForVoice,
	SYSTEM_VOICES,
} from './dashscope.ts'
import { streamTts } from './tts-stream.ts'

type SayInput = {
	apiKey?: string
	text: string
	voice?: string
	lang?: string
	instruct?: string
	speed?: number
	output?: string
	noCache?: boolean
}

export async function say(
	app: AppConfig,
	input: SayInput,
	io: RuntimeIO,
): Promise<unknown> {
	const text = input.text
	if (!text.trim()) throw voxError('invalid_usage', 'say requires text')

	// A remembered voice from an older vox (Qwen3-TTS) no longer resolves:
	// fall back to the default. An explicit --voice must resolve.
	let voice = input.voice
	let model = voice ? modelForVoice(voice) : undefined
	if (voice && !model) {
		throw voxError('invalid_usage', `unknown voice: ${voice}`, 'vox voice.list')
	}
	if (!voice) {
		const last = app.state.last_voice
		const lastModel = last ? modelForVoice(last) : undefined
		if (last && lastModel) {
			voice = last
			model = lastModel
		} else {
			voice = DEFAULT_VOICE
			model = MODEL_TTS_PLUS
		}
	}
	if (!model) throw voxError('invalid_usage', `unknown voice: ${voice}`)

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
		const apiKey = await requireKey(io, 'dashscope', input.apiKey)
		try {
			await streamTts(
				apiKey,
				{
					model,
					voice,
					text,
					lang,
					instruct: instruct || undefined,
					speechRate: speed,
				},
				(chunk) => {
					if (!first) {
						first = true
						console.error(`first audio ${Date.now() - t0}ms`)
					}
					chunks.push(chunk)
				},
			)
		} catch (error) {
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

	if (!input.output) await playPcm(pcm)
	if (input.output) await writeWav(input.output, pcm)

	app.state.last_voice = voice
	if (lang !== 'auto') app.state.last_lang = lang
	await saveState(app)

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
	given: string | undefined,
	io: RuntimeIO,
): Promise<unknown> {
	const system = SYSTEM_VOICES.map((voice) => ({
		id: voice.id,
		model: voice.model,
		gender: voice.gender,
		language: voice.language,
	}))
	let apiKey = given
	if (apiKey === undefined) {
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
		apiKey = probe.value
	}
	let cloned: Array<{
		name: string
		id: string
		status?: string
		model?: string
	}> = []
	try {
		const voices = await new DashScopeClient(apiKey).listVoices(0, 50)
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
	apiKey: string
	name?: string
	file?: string
	lang?: string
	duration?: number
}

export async function recordVoice(
	app: AppConfig,
	input: VoiceRecordInput,
): Promise<unknown> {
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
	let voiceId: string
	try {
		const client = new DashScopeClient(input.apiKey)
		const created = await client.enrollVoice(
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
	apiKey: string,
	voiceId: string,
): Promise<unknown> {
	if (isSystemVoice(voiceId)) {
		throw voxError('invalid_usage', `cannot delete system voice: ${voiceId}`)
	}
	try {
		await new DashScopeClient(apiKey).deleteVoice(voiceId)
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
		return { cleared: 0 }
	}
	let count = 0
	for (const name of entries) {
		try {
			await rm(join(dir, name))
			count += 1
		} catch {
			continue
		}
	}
	return { cleared: count }
}

/** Cloned ids look like `{target_model}-{prefix}-{hash}`. */
export function extractNameFromVoiceId(id: string): string {
	for (const model of [MODEL_TTS_PLUS, MODEL_TTS_FLASH]) {
		const head = `${model}-`
		if (!id.startsWith(head)) continue
		const rest = id.slice(head.length)
		const idx = rest.indexOf('-')
		return idx < 0 ? rest : rest.slice(0, idx)
	}
	return id
}

async function waitVoiceReady(
	client: DashScopeClient,
	voiceId: string,
	initial: string | undefined,
): Promise<void> {
	let status = initial
	const deadline = Date.now() + 60_000
	while (status && status !== 'OK') {
		if (Date.now() > deadline)
			throw new Error(`voice ${voiceId} still ${status} after 60s`)
		if (/FAIL|ERROR/i.test(status))
			throw new Error(`voice ${voiceId} enrollment ${status}`)
		await Bun.sleep(1000)
		status = (await client.queryVoice(voiceId)).status
	}
}

async function readCachedPcm(
	opusPath: string,
	pcmPath: string,
): Promise<Uint8Array | undefined> {
	try {
		const opus = await readFile(opusPath)
		return await decodeOpusToPcm(opus)
	} catch {
		try {
			return await readFile(pcmPath)
		} catch {
			return undefined
		}
	}
}

async function detectSystemLang(): Promise<string> {
	const localeToLang: Record<string, string> = {
		zh: 'zh',
		en: 'en',
		ja: 'ja',
		ko: 'ko',
		de: 'de',
		fr: 'fr',
		es: 'es',
		pt: 'pt',
		it: 'it',
		ru: 'ru',
		pl: 'pl',
		sv: 'sv',
		da: 'da',
		fi: 'fi',
		nb: 'no',
		nn: 'no',
		cs: 'cs',
		is: 'is',
	}
	if (process.platform !== 'darwin') return 'en'
	const proc = Bun.spawn(['defaults', 'read', '-g', 'AppleLocale'], {
		stdout: 'pipe',
		stderr: 'ignore',
	})
	const [out, code] = await Promise.all([
		new Response(proc.stdout).text(),
		proc.exited,
	])
	if (code !== 0) return 'en'
	const prefix = out.trim().split('_')[0] ?? 'en'
	return localeToLang[prefix] ?? 'en'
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
