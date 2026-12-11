import type { AsrResult } from '../types.ts'

const MIMO_ENDPOINT = 'https://api.xiaomimimo.com/v1'
export const MIMO_MAX_BASE64_BYTES = 10_000_000

type Fetcher = typeof fetch

export function mimoLanguage(
	langs: string[] | undefined,
	allowed: readonly string[] = ['zh', 'en'],
): string {
	if (!langs || langs.length === 0) return 'auto'
	if (langs.length === 1 && allowed.includes(langs[0]!)) return langs[0]!
	const quoted = allowed.map((code) => `"${code}"`).join(' or ')
	throw new Error(`MiMo accepts one language: ${quoted}`)
}

export function mimoAudioData(
	data: Uint8Array,
	format: string,
	maxBase64Bytes = MIMO_MAX_BASE64_BYTES,
): string {
	const mime =
		format === 'mp3' ? 'audio/mpeg' : format === 'wav' ? 'audio/wav' : ''
	if (!mime) throw new Error('MiMo accepts only MP3 or WAV audio')
	const encoded = Buffer.from(data).toString('base64')
	if (encoded.length > maxBase64Bytes) {
		const mb = Math.round(maxBase64Bytes / 1_000_000)
		throw new Error(
			`MiMo audio exceeds the ${mb} MB Base64 limit (${encoded.length} bytes after encoding)`,
		)
	}
	return `data:${mime};base64,${encoded}`
}

export class MimoAudioClient {
	readonly apiKey: string
	readonly endpoint: string
	readonly fetcher: Fetcher

	constructor(
		apiKey: string,
		endpoint = MIMO_ENDPOINT,
		fetcher: Fetcher = fetch,
	) {
		this.apiKey = apiKey
		this.endpoint = endpoint.replace(/\/+$/, '')
		this.fetcher = fetcher
	}

	async transcribe(
		model: string,
		data: Uint8Array,
		format: string,
		langs?: string[],
		opts?: { maxBase64Bytes?: number; languages?: readonly string[] },
	): Promise<AsrResult> {
		const response = await this.fetcher(`${this.endpoint}/chat/completions`, {
			method: 'POST',
			headers: {
				'api-key': this.apiKey,
				'Content-Type': 'application/json',
			},
			body: JSON.stringify({
				model,
				messages: [
					{
						role: 'user',
						content: [
							{
								type: 'input_audio',
								input_audio: {
									data: mimoAudioData(data, format, opts?.maxBase64Bytes),
								},
							},
						],
					},
				],
				asr_options: { language: mimoLanguage(langs, opts?.languages) },
			}),
		})
		if (!response.ok) throw new Error(await responseDetail(response))
		const payload = (await response.json()) as Record<string, unknown>
		const text = completionText(payload)
		if (!text) throw new Error('MiMo response has no transcript text')
		const usage = asRecord(payload.usage)
		const duration = Number(usage?.seconds ?? 0)
		return {
			text,
			duration_sec:
				Number.isFinite(duration) && duration > 0 ? duration : undefined,
		}
	}
}

export function completionText(payload: Record<string, unknown>): string {
	const choices = payload.choices
	if (!Array.isArray(choices)) return ''
	const first = asRecord(choices[0])
	const message = asRecord(first?.message)
	return typeof message?.content === 'string' ? message.content.trim() : ''
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return typeof value === 'object' && value !== null
		? (value as Record<string, unknown>)
		: undefined
}

async function responseDetail(response: Response): Promise<string> {
	const text = (await response.text()).trim()
	return `MiMo API ${response.status}: ${text.slice(0, 500) || response.statusText}`
}
