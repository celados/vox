import { redactSecret } from '../auth.ts'

export const DEFAULT_FISH_ENDPOINT = 'https://api.fish.audio'
const FISH_TTS_PATH = '/v1/tts'
const FISH_SAMPLE_RATE = 24_000
const FISH_TIMEOUT_MS = 2 * 60 * 1000

type FishTtsOptions = {
	model: string
	voice: string
	text: string
	lang?: string
	speechRate?: number
	endpoint?: string
}

export function buildFishTtsRequest(
	apiKey: string,
	opts: FishTtsOptions,
): {
	url: string
	headers: Record<string, string>
	body: Record<string, unknown>
} {
	const base = (opts.endpoint ?? DEFAULT_FISH_ENDPOINT).replace(/\/+$/, '')
	const body: Record<string, unknown> = {
		text: opts.text,
		reference_id: opts.voice,
		format: 'pcm',
		sample_rate: FISH_SAMPLE_RATE,
	}
	if (opts.speechRate && opts.speechRate > 0 && opts.speechRate !== 1.0) {
		body.prosody = { speed: opts.speechRate, volume: 0 }
	}
	if (opts.lang && opts.lang !== 'auto') {
		body.language = opts.lang
	}
	return {
		url: `${base}${FISH_TTS_PATH}`,
		headers: {
			Authorization: `Bearer ${apiKey}`,
			'Content-Type': 'application/json',
			model: opts.model,
		},
		body,
	}
}

export async function streamFishTts(
	apiKey: string,
	opts: FishTtsOptions,
	onAudio: (pcm: Uint8Array) => void,
): Promise<void> {
	const req = buildFishTtsRequest(apiKey, opts)
	const controller = new AbortController()
	const timer = setTimeout(() => controller.abort(), FISH_TIMEOUT_MS)

	try {
		const resp = await fetch(req.url, {
			method: 'POST',
			headers: req.headers,
			body: JSON.stringify(req.body),
			signal: controller.signal,
		})
		if (!resp.ok) {
			const detail = redactSecret((await resp.text()).trim(), apiKey)
			throw new Error(
				`Fish Audio HTTP ${resp.status}: ${detail || resp.statusText}`,
			)
		}
		if (!resp.body) {
			const bytes = new Uint8Array(await resp.arrayBuffer())
			if (bytes.byteLength > 0) onAudio(bytes)
			return
		}
		const reader = resp.body.getReader()
		try {
			for (;;) {
				const { done, value } = await reader.read()
				if (done) break
				if (value && value.byteLength > 0) onAudio(value)
			}
		} finally {
			reader.releaseLock()
		}
	} catch (error) {
		if (controller.signal.aborted) {
			throw new Error(
				`Fish Audio TTS timed out after ${FISH_TIMEOUT_MS / 1000}s`,
			)
		}
		throw error
	} finally {
		clearTimeout(timer)
	}
}
