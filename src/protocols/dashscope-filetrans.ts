import { basename } from 'node:path'

import type {
	AsrResult,
	AsrWord,
	Hotword,
	TaskProgress,
	VocabularyInfo,
} from '../types.ts'

export const DASHSCOPE_HTTP_ENDPOINT = 'https://dashscope.aliyuncs.com/api/v1'
export const VOCABULARY_QUOTA = 10

const BIASING_MODEL = 'speech-biasing'
const TRANSCRIPTION_PATH = '/services/audio/asr/transcription'
const TASKS_PATH = '/tasks/'
const CUSTOMIZATION_PATH = '/services/audio/asr/customization'
const UPLOADS_PATH = '/uploads'
const POLL_INTERVAL_MS = 5_000
const DEFAULT_TASK_TIMEOUT_MS = 2 * 60 * 60 * 1000
const DEFAULT_MAX_POLL_RETRIES = 5

type FiletransClientOptions = {
	pollIntervalMs?: number
	taskTimeoutMs?: number
	maxPollRetries?: number
	fetcher?: typeof fetch
}

type FiletransOptions = {
	model: string
	vocabularyId?: string
	languageHints?: string[]
	diarization?: boolean
}

export class DashScopeFiletransClient {
	readonly apiKey: string
	readonly endpoint: string
	private readonly pollIntervalMs: number
	private readonly taskTimeoutMs: number
	private readonly maxPollRetries: number
	private readonly fetcher: typeof fetch

	constructor(
		apiKey: string,
		endpoint = DASHSCOPE_HTTP_ENDPOINT,
		options: FiletransClientOptions = {},
	) {
		this.apiKey = apiKey
		this.endpoint = endpoint.replace(/\/+$/, '')
		this.pollIntervalMs = options.pollIntervalMs ?? POLL_INTERVAL_MS
		this.taskTimeoutMs = options.taskTimeoutMs ?? DEFAULT_TASK_TIMEOUT_MS
		this.maxPollRetries = options.maxPollRetries ?? DEFAULT_MAX_POLL_RETRIES
		this.fetcher = options.fetcher ?? fetch
	}

	async transcribeFile(
		filename: string,
		data: Uint8Array,
		opt: FiletransOptions,
		progress?: TaskProgress,
	): Promise<AsrResult> {
		const fileUrl = await this.uploadTemporary(opt.model, filename, data)
		const params: Record<string, unknown> = {}
		if (opt.vocabularyId) params.vocabulary_id = opt.vocabularyId
		if (opt.languageHints && opt.languageHints.length > 0)
			params.language_hints = opt.languageHints
		if (opt.diarization) params.diarization_enabled = true

		const resp = await this.post(
			TRANSCRIPTION_PATH,
			{
				model: opt.model,
				input: { file_urls: [fileUrl] },
				parameters: params,
			},
			{
				'X-DashScope-Async': 'enable',
				'X-DashScope-OssResourceResolve': 'enable',
			},
		)
		const output = asRecord(resp.output)
		const taskId = asString(output?.task_id)
		if (!taskId) throw new Error('no task_id in response')
		const transcriptUrl = await this.awaitTask(taskId, progress)
		return await this.fetchTranscript(transcriptUrl)
	}

	async uploadTemporary(
		model: string,
		filename: string,
		data: Uint8Array,
	): Promise<string> {
		const policy = await this.uploadPolicy(model)
		const key = `${policy.upload_dir}/${basename(filename)}`
		const form = new FormData()
		// OSS ignores fields written after the file part.
		form.append('key', key)
		form.append('policy', policy.policy)
		form.append('OSSAccessKeyId', policy.oss_access_key_id)
		form.append('signature', policy.signature)
		form.append('x-oss-object-acl', policy.x_oss_object_acl)
		form.append('x-oss-forbid-overwrite', policy.x_oss_forbid_overwrite)
		form.append('success_action_status', '200')
		const copy = new Uint8Array(data.byteLength)
		copy.set(data)
		form.append('file', new Blob([copy]), basename(filename))

		const resp = await this.fetcher(policy.upload_host, {
			method: 'POST',
			body: form,
		})
		if (!resp.ok && resp.status !== 204) {
			const detail = await resp.text()
			throw new Error(`upload failed: HTTP ${resp.status}: ${detail}`)
		}
		return `oss://${key}`
	}

	async createVocabulary(
		targetModel: string,
		prefix: string,
		words: Hotword[],
	): Promise<string> {
		const resp = await this.post(CUSTOMIZATION_PATH, {
			model: BIASING_MODEL,
			input: {
				action: 'create_vocabulary',
				target_model: targetModel,
				prefix,
				vocabulary: words,
			},
		})
		const id = asString(asRecord(resp.output)?.vocabulary_id)
		if (!id) throw new Error('no vocabulary_id in response')
		return id
	}

	async updateVocabulary(
		vocabularyId: string,
		words: Hotword[],
	): Promise<void> {
		await this.post(CUSTOMIZATION_PATH, {
			model: BIASING_MODEL,
			input: {
				action: 'update_vocabulary',
				vocabulary_id: vocabularyId,
				vocabulary: words,
			},
		})
	}

	async queryVocabulary(
		vocabularyId: string,
	): Promise<{ info: VocabularyInfo; words: Hotword[] }> {
		const resp = await this.post(CUSTOMIZATION_PATH, {
			model: BIASING_MODEL,
			input: { action: 'query_vocabulary', vocabulary_id: vocabularyId },
		})
		const output = asRecord(resp.output)
		if (!output) throw new Error('unexpected response: missing output')
		const info: VocabularyInfo = {
			id: vocabularyId,
			status: asString(output.status) ?? '',
			target_model: asString(output.target_model),
			created: asString(output.gmt_create),
			modified: asString(output.gmt_modified),
		}
		const words: Hotword[] = []
		if (Array.isArray(output.vocabulary)) {
			for (const item of output.vocabulary) {
				const row = asRecord(item)
				if (!row) continue
				const text = asString(row.text) ?? ''
				words.push({
					text,
					weight: jsonInt(row.weight),
					lang: asString(row.lang),
				})
			}
		}
		return { info, words }
	}

	async listVocabularies(): Promise<VocabularyInfo[]> {
		const resp = await this.post(CUSTOMIZATION_PATH, {
			model: BIASING_MODEL,
			input: {
				action: 'list_vocabulary',
				page_index: 0,
				page_size: VOCABULARY_QUOTA,
			},
		})
		const output = asRecord(resp.output)
		const raw = output?.vocabulary_list
		const list: VocabularyInfo[] = []
		if (!Array.isArray(raw)) return list
		for (const item of raw) {
			const row = asRecord(item)
			if (!row) continue
			list.push({
				id: asString(row.vocabulary_id) ?? '',
				status: asString(row.status) ?? '',
				created: asString(row.gmt_create),
				modified: asString(row.gmt_modified),
			})
		}
		return list
	}

	async deleteVocabulary(vocabularyId: string): Promise<void> {
		await this.post(CUSTOMIZATION_PATH, {
			model: BIASING_MODEL,
			input: { action: 'delete_vocabulary', vocabulary_id: vocabularyId },
		})
	}

	async awaitVocabulary(
		vocabularyId: string,
		timeoutMs: number,
	): Promise<void> {
		const deadline = Date.now() + timeoutMs
		for (;;) {
			const { info } = await this.queryVocabulary(vocabularyId)
			if (info.status === 'OK') return
			if (Date.now() > deadline) {
				throw new Error(
					`vocabulary ${vocabularyId} still ${info.status} after ${timeoutMs}ms`,
				)
			}
			await sleep(500)
		}
	}

	private async uploadPolicy(model: string): Promise<{
		upload_host: string
		upload_dir: string
		oss_access_key_id: string
		signature: string
		policy: string
		x_oss_object_acl: string
		x_oss_forbid_overwrite: string
	}> {
		const url = new URL(this.endpoint + UPLOADS_PATH)
		url.searchParams.set('action', 'getPolicy')
		url.searchParams.set('model', model)
		const resp = await this.fetcher(url, {
			headers: { Authorization: `Bearer ${this.apiKey}` },
		})
		const raw = await resp.text()
		if (!resp.ok) throw new Error(`HTTP ${resp.status}: ${raw}`)
		const envelope = JSON.parse(raw) as { data?: Record<string, unknown> }
		const data = envelope.data ?? {}
		const host = asString(data.upload_host)
		if (!host) throw new Error(`upload policy has no host: ${raw}`)
		return {
			upload_host: host,
			upload_dir: asString(data.upload_dir) ?? '',
			oss_access_key_id: asString(data.oss_access_key_id) ?? '',
			signature: asString(data.signature) ?? '',
			policy: asString(data.policy) ?? '',
			x_oss_object_acl: asString(data.x_oss_object_acl) ?? '',
			x_oss_forbid_overwrite: asString(data.x_oss_forbid_overwrite) ?? '',
		}
	}

	private async awaitTask(
		taskId: string,
		progress?: TaskProgress,
	): Promise<string> {
		const start = Date.now()
		let transientErrors = 0
		const retryOrThrow = async (reason: string): Promise<void> => {
			transientErrors += 1
			if (transientErrors > this.maxPollRetries) {
				throw new Error(
					`task ${taskId} poll failed after ${transientErrors} attempts: ${reason}`,
				)
			}
			const elapsed = Date.now() - start
			if (elapsed >= this.taskTimeoutMs) {
				throw new Error(
					`task ${taskId} timed out after ${Math.round(elapsed / 1000)}s`,
				)
			}
			const delay = Math.min(
				this.pollIntervalMs * 2 ** (transientErrors - 1),
				30_000,
			)
			await sleep(Math.min(delay, Math.max(1, this.taskTimeoutMs - elapsed)))
		}

		for (;;) {
			const elapsed = Date.now() - start
			if (elapsed >= this.taskTimeoutMs) {
				throw new Error(
					`task ${taskId} timed out after ${Math.round(elapsed / 1000)}s`,
				)
			}

			let resp: Response
			try {
				resp = await this.fetcher(this.endpoint + TASKS_PATH + taskId, {
					headers: { Authorization: `Bearer ${this.apiKey}` },
				})
			} catch (error) {
				await retryOrThrow(
					error instanceof Error ? error.message : String(error),
				)
				continue
			}

			const raw = await resp.text()
			if (resp.status === 429 || resp.status >= 500) {
				await retryOrThrow(
					`HTTP ${resp.status}: ${raw.trim().slice(0, 300) || resp.statusText}`,
				)
				continue
			}
			if (!resp.ok) {
				throw new Error(
					`task ${taskId} failed: HTTP ${resp.status}: ${raw.trim().slice(0, 300) || resp.statusText}`,
				)
			}

			let task: {
				code?: string
				message?: string
				output?: {
					task_status?: string
					message?: string
					results?: Array<{
						transcription_url?: string
						subtask_status?: string
						message?: string
					}>
				}
			}
			try {
				task = JSON.parse(raw)
			} catch (error) {
				await retryOrThrow(
					`invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
				)
				continue
			}

			const status = task.output?.task_status ?? ''
			if (!status) {
				if (task.code) {
					throw new Error(
						`task ${taskId} failed: ${task.code}: ${task.message ?? raw.trim().slice(0, 300)}`,
					)
				}
				await retryOrThrow('missing task_status in response')
				continue
			}

			transientErrors = 0
			progress?.(status, Date.now() - start)
			if (status === 'SUCCEEDED') {
				const result = task.output?.results?.[0]
				if (!result) throw new Error(`task ${taskId} succeeded with no results`)
				if (!result.transcription_url) {
					throw new Error(
						`task ${taskId} succeeded without a transcript: ${result.message ?? ''}`,
					)
				}
				return result.transcription_url
			}
			if (status === 'FAILED' || status === 'CANCELED') {
				const detail =
					task.output?.message || task.output?.results?.[0]?.message || ''
				throw new Error(`task ${taskId} ${status}: ${detail}`)
			}

			const remaining = this.taskTimeoutMs - (Date.now() - start)
			if (remaining <= 0) {
				throw new Error(
					`task ${taskId} timed out after ${Math.round((Date.now() - start) / 1000)}s`,
				)
			}
			await sleep(Math.min(this.pollIntervalMs, remaining))
		}
	}

	private async fetchTranscript(url: string): Promise<AsrResult> {
		const resp = await this.fetcher(url)
		const raw = await resp.text()
		if (!resp.ok) throw new Error(`transcript download: HTTP ${resp.status}`)
		const doc = JSON.parse(raw) as {
			properties?: { original_duration_in_milliseconds?: number }
			transcripts?: Array<{
				text?: string
				sentences?: Array<{
					begin_time?: number
					end_time?: number
					text?: string
					speaker_id?: unknown
					words?: Array<{
						begin_time?: number
						end_time?: number
						text?: string
						punctuation?: string
						confidence?: number
					}>
				}>
			}>
		}
		const channel = doc.transcripts?.[0]
		if (!channel) throw new Error('transcript document has no channels')
		const result: AsrResult = {
			text: channel.text ?? '',
			duration_sec: Math.floor(
				(doc.properties?.original_duration_in_milliseconds ?? 0) / 1000,
			),
			sentences: [],
		}
		for (const sentence of channel.sentences ?? []) {
			const words: AsrWord[] = []
			for (const word of sentence.words ?? []) {
				words.push({
					text: word.text ?? '',
					begin_time: word.begin_time ?? 0,
					end_time: word.end_time ?? 0,
					punctuation: word.punctuation ?? '',
					confidence: word.confidence,
				})
			}
			result.sentences!.push({
				begin_time: sentence.begin_time ?? 0,
				end_time: sentence.end_time ?? 0,
				text: sentence.text ?? '',
				speaker: speakerLabel(sentence.speaker_id),
				words,
			})
		}
		return result
	}

	private async post(
		path: string,
		body: unknown,
		headers: Record<string, string> = {},
	): Promise<Record<string, unknown>> {
		const resp = await this.fetcher(this.endpoint + path, {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${this.apiKey}`,
				'Content-Type': 'application/json',
				...headers,
			},
			body: JSON.stringify(body),
		})
		const raw = await resp.text()
		if (!resp.ok) throw new Error(`HTTP ${resp.status}: ${raw}`)
		return JSON.parse(raw) as Record<string, unknown>
	}
}

function speakerLabel(value: unknown): string | undefined {
	if (typeof value === 'string' && value) return value
	if (typeof value === 'number') return String(Math.trunc(value))
	return undefined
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

function jsonInt(value: unknown): number {
	return typeof value === 'number' ? Math.trunc(value) : 0
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms))
}
