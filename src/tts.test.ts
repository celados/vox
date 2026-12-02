import { expect, test } from 'bun:test'

import {
	DEFAULT_VOICE,
	MODEL_TTS_FLASH,
	MODEL_TTS_PLUS,
	modelForVoice,
	SYSTEM_VOICES,
} from './dashscope.ts'
import { extractNameFromVoiceId } from './tts.ts'

test('system voices route to plus, flash and cloned ids by prefix', () => {
	expect(SYSTEM_VOICES).toHaveLength(4)
	expect(modelForVoice(DEFAULT_VOICE)).toBe(MODEL_TTS_PLUS)
	expect(modelForVoice('loongbella_v3.1')).toBe(MODEL_TTS_FLASH)
	expect(modelForVoice('qwen-audio-3.1-tts-flash-de-anna')).toBe(
		MODEL_TTS_FLASH,
	)
	expect(modelForVoice('qwen-audio-3.1-tts-plus-Ethan-abc123')).toBe(
		MODEL_TTS_PLUS,
	)
})

test('legacy Qwen3-TTS voices do not resolve', () => {
	expect(modelForVoice('Cherry')).toBeUndefined()
	expect(modelForVoice('qwen-tts-vc-ethan-voice-123')).toBeUndefined()
})

test('cloned voice names are parsed from the id', () => {
	expect(extractNameFromVoiceId('qwen-audio-3.1-tts-plus-Ethan-abc123')).toBe(
		'Ethan',
	)
	expect(extractNameFromVoiceId('other')).toBe('other')
})
