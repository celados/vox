import { expect, test } from 'bun:test'

import {
	builtinCatalog,
	DEFAULT_VOICE,
	listSystemVoices,
	MODEL_TTS_FISH,
	MODEL_TTS_FLASH,
	MODEL_TTS_PLUS,
	resolveTtsForVoice,
} from './models.ts'
import { buildFishTtsRequest } from './protocols/fish-tts.ts'
import { extractNameFromVoiceId } from './tts.ts'

test('system voices route to plus, flash, fish, and cloned ids by prefix/pattern', () => {
	const catalog = builtinCatalog()
	expect(listSystemVoices(catalog)).toHaveLength(4)
	expect(resolveTtsForVoice(catalog, DEFAULT_VOICE)?.model).toBe(MODEL_TTS_PLUS)
	expect(resolveTtsForVoice(catalog, 'loongbella_v3.1')?.model).toBe(
		MODEL_TTS_FLASH,
	)
	expect(
		resolveTtsForVoice(catalog, 'qwen-audio-3.1-tts-flash-de-anna')?.model,
	).toBe(MODEL_TTS_FLASH)
	expect(
		resolveTtsForVoice(catalog, 'qwen-audio-3.1-tts-plus-Ethan-abc123')?.model,
	).toBe(MODEL_TTS_PLUS)
	expect(
		resolveTtsForVoice(catalog, 'b85cea56ae294ec19dfbc46ceb2199dd')?.model,
	).toBe(MODEL_TTS_FISH)
})

test('buildFishTtsRequest encodes the s2.1-pro-free model header, 24kHz PCM, and optional prosody', () => {
	const req = buildFishTtsRequest('sk-fish-test', {
		model: MODEL_TTS_FISH,
		voice: 'b85cea56ae294ec19dfbc46ceb2199dd',
		text: '测试语音',
		speechRate: 1.15,
		lang: 'zh',
	})
	expect(req.url).toBe('https://api.fish.audio/v1/tts')
	expect(req.headers).toEqual({
		Authorization: 'Bearer sk-fish-test',
		'Content-Type': 'application/json',
		model: MODEL_TTS_FISH,
	})
	expect(req.body).toEqual({
		text: '测试语音',
		reference_id: 'b85cea56ae294ec19dfbc46ceb2199dd',
		format: 'pcm',
		sample_rate: 24000,
		prosody: { speed: 1.15, volume: 0 },
		language: 'zh',
	})
})

test('legacy Qwen3-TTS voices do not resolve', () => {
	const catalog = builtinCatalog()
	expect(resolveTtsForVoice(catalog, 'Cherry')).toBeUndefined()
	expect(
		resolveTtsForVoice(catalog, 'qwen-tts-vc-ethan-voice-123'),
	).toBeUndefined()
})

test('cloned voice names are parsed from the id', () => {
	expect(extractNameFromVoiceId('qwen-audio-3.1-tts-plus-Ethan-abc123')).toBe(
		'Ethan',
	)
	expect(extractNameFromVoiceId('other')).toBe('other')
})
