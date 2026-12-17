import type { RuntimeIO } from '@celados/argc'

import type {
	BuiltinProvider,
	SttProtocolId,
	SttRequest,
	TtsProtocolId,
	TtsRequest,
	VoxContext,
} from '../docs/config.d.ts'
import type { ResolvedSttProfile, ResolvedTtsProfile } from '../models.ts'
import type { AsrResult } from '../types.ts'

import { requireKey, resolveSecretRefs } from '../auth.ts'
import { DashScopeFiletransClient } from './dashscope-filetrans.ts'
import { streamDashScopeTts } from './dashscope-tts.ts'
import { streamFishTts } from './fish-tts.ts'
import { MimoAudioClient } from './mimo-audio.ts'

export const BUILTIN_STT_PROTOCOLS: readonly SttProtocolId[] = [
	'dashscope-filetrans',
	'mimo-audio-chat',
]

export const BUILTIN_TTS_PROTOCOLS: readonly TtsProtocolId[] = [
	'dashscope-tts-ws',
	'fish-tts',
]

function createVoxContext(io: RuntimeIO, home: string): VoxContext {
	return {
		resolveKey: (refs) => resolveSecretRefs(io, refs),
		providerKey: (provider: BuiltinProvider) => requireKey(io, provider),
		log: (...values) => console.error(...values),
		home,
	}
}

export async function runSttProfile(
	profile: ResolvedSttProfile,
	req: SttRequest,
	io: RuntimeIO,
	home: string,
): Promise<AsrResult> {
	if (profile.kind === 'custom') {
		const ctx = createVoxContext(io, home)
		return (await profile.transcribe(req, ctx)) as AsrResult
	}
	if (profile.protocol === 'dashscope-filetrans') {
		const apiKey = await requireKey(io, 'dashscope')
		const client = new DashScopeFiletransClient(apiKey, profile.endpoint)
		return await client.transcribeFile(
			req.filename,
			req.data,
			{
				model: req.model,
				vocabularyId: req.vocabularyId,
				languageHints: req.lang,
				diarization: req.diarization,
			},
			req.onProgress,
		)
	}
	const apiKey = await requireKey(io, 'mimo')
	const client = new MimoAudioClient(apiKey, profile.endpoint)
	return await client.transcribe(req.model, req.data, req.format, req.lang, {
		maxBase64Bytes: profile.capabilities.maxBase64Bytes,
		languages: profile.capabilities.languages,
	})
}

export async function runTtsProfile(
	profile: ResolvedTtsProfile,
	req: TtsRequest,
	io: RuntimeIO,
	home: string,
): Promise<void> {
	if (profile.kind === 'custom') {
		const ctx = createVoxContext(io, home)
		const returned = await profile.synthesize(req, ctx)
		if (returned instanceof Uint8Array && returned.byteLength > 0) {
			req.onAudio(returned)
		}
		return
	}
	if (profile.protocol === 'fish-tts') {
		const apiKey = await requireKey(io, 'fish')
		await streamFishTts(
			apiKey,
			{
				model: req.model,
				voice: req.voice,
				text: req.text,
				lang: req.lang,
				speechRate: req.speechRate,
				endpoint: profile.endpoint,
			},
			req.onAudio,
		)
		return
	}
	const apiKey = await requireKey(io, 'dashscope')
	await streamDashScopeTts(
		apiKey,
		{
			model: req.model,
			voice: req.voice,
			text: req.text,
			lang: req.lang,
			instruct: req.instruct,
			speechRate: req.speechRate,
			wsEndpoint: profile.wsEndpoint,
		},
		req.onAudio,
	)
}
