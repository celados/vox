import type { ClonedVoice } from '../types.ts'

import { DASHSCOPE_HTTP_ENDPOINT } from './dashscope-filetrans.ts'

const DASHSCOPE_WS_ENDPOINT = 'wss://dashscope.aliyuncs.com/api-ws/v1/inference'
export const DEFAULT_ENROLLMENT_MODEL = 'voice-enrollment'

const ENROLLMENT_PATH = '/services/audio/tts/customization'
const STREAM_TIMEOUT_MS = 2 * 60 * 1000

type DashScopeTtsOptions = {
	model: string
	voice: string
	text: string
	lang?: string
	instruct?: string
	speechRate?: number
	wsEndpoint?: string
}

export async function streamDashScopeTts(
	apiKey: string,
	opts: DashScopeTtsOptions,
	onAudio: (pcm: Uint8Array) => void,
): Promise<void> {
	const wsEndpoint = opts.wsEndpoint ?? DASHSCOPE_WS_ENDPOINT
	// Bun accepts protocol headers; the DOM lib types do not.
	const ws = new WebSocket(wsEndpoint, {
		headers: { Authorization: `Bearer ${apiKey}` },
	} as never)
	const taskId = crypto.randomUUID()

	const parameters: Record<string, unknown> = {
		text_type: 'PlainText',
		voice: opts.voice,
		format: 'pcm',
		sample_rate: 24_000,
		volume: 50,
		rate: opts.speechRate && opts.speechRate > 0 ? opts.speechRate : 1.0,
		pitch: 1.0,
	}
	if (opts.lang && opts.lang !== 'auto') parameters.language_hints = [opts.lang]
	if (opts.instruct) parameters.instruction = opts.instruct

	let timedOut = false
	const timer = setTimeout(() => {
		timedOut = true
		ws.close()
	}, STREAM_TIMEOUT_MS)

	try {
		await waitOpen(ws)
		const events = eventReader(ws)
		sendJson(ws, {
			header: { action: 'run-task', task_id: taskId, streaming: 'duplex' },
			payload: {
				task_group: 'audio',
				task: 'tts',
				function: 'SpeechSynthesizer',
				model: opts.model,
				input: {},
				parameters,
			},
		})

		let started = false
		for (;;) {
			const frame = await events.next()
			if (frame instanceof Uint8Array) {
				onAudio(frame)
				continue
			}
			const event = frame.header?.event
			if (event === 'task-started' && !started) {
				started = true
				sendJson(ws, {
					header: {
						action: 'continue-task',
						task_id: taskId,
						streaming: 'duplex',
					},
					payload: { input: { text: opts.text } },
				})
				sendJson(ws, {
					header: {
						action: 'finish-task',
						task_id: taskId,
						streaming: 'duplex',
					},
					payload: { input: {} },
				})
			} else if (event === 'task-finished') {
				return
			} else if (event === 'task-failed') {
				const h = frame.header
				throw new Error(
					`${h?.error_code ?? 'task-failed'}: ${h?.error_message ?? JSON.stringify(frame)}`,
				)
			}
		}
	} catch (error) {
		if (timedOut)
			throw new Error(`TTS stream timed out after ${STREAM_TIMEOUT_MS / 1000}s`)
		throw error
	} finally {
		clearTimeout(timer)
		ws.close()
	}
}

export class DashScopeVoiceClient {
	readonly apiKey: string
	readonly endpoint: string
	readonly enrollmentModel: string

	constructor(
		apiKey: string,
		endpoint = DASHSCOPE_HTTP_ENDPOINT,
		enrollmentModel = DEFAULT_ENROLLMENT_MODEL,
	) {
		this.apiKey = apiKey
		this.endpoint = endpoint.replace(/\/+$/, '')
		this.enrollmentModel = enrollmentModel
	}

	async enrollVoice(
		targetModel: string,
		prefix: string,
		audioBase64: string,
		lang?: string,
	): Promise<{ voiceId: string; status?: string }> {
		const input: Record<string, unknown> = {
			action: 'create_voice',
			target_model: targetModel,
			prefix,
			audio: `data:audio/wav;base64,${audioBase64}`,
		}
		if (lang) input.language_hints = [lang]
		const resp = await this.post({
			model: this.enrollmentModel,
			input,
		})
		const output = asRecord(resp.output)
		const voiceId = asString(output?.voice_id)
		if (!voiceId)
			throw new Error(`no voice_id in response: ${JSON.stringify(resp.output)}`)
		return { voiceId, status: asString(output?.status) }
	}

	async queryVoice(voiceId: string): Promise<{ status?: string }> {
		const resp = await this.post({
			model: this.enrollmentModel,
			input: { action: 'query_voice', voice_id: voiceId },
		})
		return { status: asString(asRecord(resp.output)?.status) }
	}

	async listVoices(page: number, pageSize: number): Promise<ClonedVoice[]> {
		const resp = await this.post({
			model: this.enrollmentModel,
			input: { action: 'list_voice', page_size: pageSize, page_index: page },
		})
		const output = asRecord(resp.output)
		const raw = output?.voice_list
		if (!Array.isArray(raw)) return []
		const voices: ClonedVoice[] = []
		for (const item of raw) {
			const row = asRecord(item)
			if (!row) continue
			const voice = asString(row.voice_id)
			if (!voice) continue
			voices.push({
				voice,
				status: asString(row.status),
				target_model: asString(row.target_model),
				created: asString(row.gmt_create),
			})
		}
		return voices
	}

	async deleteVoice(voiceId: string): Promise<void> {
		await this.post({
			model: this.enrollmentModel,
			input: { action: 'delete_voice', voice_id: voiceId },
		})
	}

	private async post(body: unknown): Promise<Record<string, unknown>> {
		const resp = await fetch(this.endpoint + ENROLLMENT_PATH, {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${this.apiKey}`,
				'Content-Type': 'application/json',
			},
			body: JSON.stringify(body),
		})
		const raw = await resp.text()
		if (!resp.ok) throw new Error(`HTTP ${resp.status}: ${raw}`)
		return JSON.parse(raw) as Record<string, unknown>
	}
}

type EventFrame = {
	header?: {
		event?: string
		error_code?: string
		error_message?: string
	}
}

function sendJson(ws: WebSocket, value: unknown): void {
	ws.send(JSON.stringify(value))
}

function waitOpen(ws: WebSocket): Promise<void> {
	if (ws.readyState === WebSocket.OPEN) return Promise.resolve()
	return new Promise((resolve, reject) => {
		ws.addEventListener('open', () => resolve(), { once: true })
		ws.addEventListener(
			'error',
			() => reject(new Error('websocket dial failed')),
			{ once: true },
		)
	})
}

/** Queue incoming frames so none are lost between awaits. */
function eventReader(ws: WebSocket): {
	next: () => Promise<Uint8Array | EventFrame>
} {
	const queue: Array<Uint8Array | EventFrame> = []
	let failure: Error | undefined
	let wake: (() => void) | undefined
	const signal = () => {
		wake?.()
		wake = undefined
	}
	ws.binaryType = 'arraybuffer'
	ws.addEventListener('message', (event: MessageEvent) => {
		try {
			if (typeof event.data === 'string') {
				queue.push(JSON.parse(event.data) as EventFrame)
			} else {
				queue.push(new Uint8Array(event.data as ArrayBuffer))
			}
		} catch (error) {
			failure = error instanceof Error ? error : new Error(String(error))
		}
		signal()
	})
	ws.addEventListener('error', () => {
		failure ??= new Error('websocket read failed')
		signal()
	})
	ws.addEventListener('close', () => {
		failure ??= new Error('websocket closed')
		signal()
	})
	return {
		async next() {
			for (;;) {
				const item = queue.shift()
				if (item) return item
				if (failure) throw failure
				await new Promise<void>((resolve) => {
					wake = resolve
				})
			}
		},
	}
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
		return value as Record<string, unknown>
	}
	return undefined
}

function asString(value: unknown): string | undefined {
	return typeof value === 'string' && value ? value : undefined
}
