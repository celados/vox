import { expect, test } from 'bun:test'

import {
	builtinCatalog,
	DEFAULT_VOICE,
	listSystemVoices,
	MODEL_TTS_FLASH,
	MODEL_TTS_PLUS,
	resolveTtsForVoice,
} from './models.ts'
import { extractNameFromVoiceId } from './tts.ts'

test('system voices route to plus, flash and cloned ids by prefix', () => {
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
