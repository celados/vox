import { expect, test } from 'bun:test'

import {
	ceilDiv,
	parseMacVolumeMuted,
	waitUntilUnmuted,
	wavDuration,
	wrapPcmAsWav,
} from './audio.ts'

test('ceilDiv rounds up', () => {
	expect(ceilDiv(10, 3)).toBe(4)
	expect(ceilDiv(0, 3)).toBe(0)
	expect(ceilDiv(3, 0)).toBe(0)
})

test('wrapPcmAsWav then wavDuration round-trips seconds', () => {
	const pcm = new Uint8Array(24_000 * 2 * 2) // 2 seconds of 16-bit mono 24kHz
	const wav = wrapPcmAsWav(pcm, 24_000)
	expect(wavDuration(wav)).toBe(2)
	expect(String.fromCharCode(...wav.subarray(0, 4))).toBe('RIFF')
	expect(String.fromCharCode(...wav.subarray(8, 12))).toBe('WAVE')
})

test('parseMacVolumeMuted detects muted flag and zero output volume', () => {
	expect(
		parseMacVolumeMuted(
			'output volume:48, input volume:27, alert volume:83, output muted:false',
		),
	).toBe(false)
	expect(
		parseMacVolumeMuted(
			'output volume:48, input volume:27, alert volume:83, output muted:true',
		),
	).toBe(true)
	expect(
		parseMacVolumeMuted(
			'output volume:0, input volume:27, alert volume:83, output muted:false',
		),
	).toBe(true)
})

test('waitUntilUnmuted blocks while muted and resumes once unmuted', async () => {
	let checks = 0
	const events: string[] = []
	const state = await waitUntilUnmuted({
		pollMs: 10,
		timeoutMs: 500,
		isMuted: async () => {
			checks += 1
			return checks < 3
		},
		onWaiting: () => events.push('wait'),
		onResumed: () => events.push('resume'),
	})
	expect(state).toBe('ready')
	expect(checks).toBe(3)
	expect(events).toEqual(['wait', 'resume'])
})

test('waitUntilUnmuted aborts immediately on AbortSignal and times out cleanly', async () => {
	const ac = new AbortController()
	setTimeout(() => ac.abort(), 15)
	const aborted = await waitUntilUnmuted({
		signal: ac.signal,
		pollMs: 50,
		timeoutMs: 1000,
		isMuted: async () => true,
	})
	expect(aborted).toBe('aborted')

	const timedOut = await waitUntilUnmuted({
		pollMs: 10,
		timeoutMs: 30,
		isMuted: async () => true,
	})
	expect(timedOut).toBe('timed_out')
})
