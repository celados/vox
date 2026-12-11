import { expect, test } from 'bun:test'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { wrapPcmAsWav } from './audio.ts'
import {
	builtinCatalog,
	loadCatalog,
	resolveSttProfile,
	resolveTtsForVoice,
} from './models.ts'

const ENTRY = join(import.meta.dir, 'main.ts')

async function runCli(
	args: string[],
	home: string,
	envOverrides: Record<string, string> = {},
) {
	const {
		DASHSCOPE_API_KEY: _d,
		MIMO_API_KEY: _m,
		VOX_CONFIG: _c,
		...inherited
	} = process.env
	const proc = Bun.spawn(['bun', 'run', ENTRY, ...args], {
		stdin: 'ignore',
		stdout: 'pipe',
		stderr: 'pipe',
		env: {
			...inherited,
			NODE_ENV: 'test',
			HOME: home,
			VOX_HOME: join(home, '.vox'),
			...envOverrides,
		},
	})
	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	])
	return { stdout, stderr, exitCode }
}

test('builtin catalog registers built-in STT and TTS profiles', () => {
	const catalog = builtinCatalog()
	expect(catalog.source).toBe('builtin')
	expect(catalog.defaults.stt).toBe('fun')
	expect(resolveSttProfile(catalog, 'qwen').model).toBe(
		'qwen-audio-3.1-asr-flash-filetrans',
	)
	expect(resolveSttProfile(catalog, 'mimo').capabilities.vocab).toBe(false)
})

test('vox.config.ts overrides model version, defaults, voices, and disables built-ins', async () => {
	const home = await mkdtemp(join(tmpdir(), 'vox-cfg-'))
	const voxDir = join(home, '.vox')
	await Bun.write(
		join(voxDir, 'vox.config.ts'),
		`export default (builtin: any) => ({
			defaults: { stt: 'qwen', voice: 'nova_v4' },
			stt: {
				qwen: {
					...builtin.stt.qwen,
					model: 'qwen-audio-4.0-asr-flash-filetrans',
				},
				mimo: null,
			},
			tts: {
				'qwen-plus': {
					...builtin.tts['qwen-plus'],
					model: 'qwen-audio-4.0-tts-plus',
					voices: [{ id: 'nova_v4', gender: 'Female', language: 'zh/en' }],
				},
			},
		})\n`,
	)

	const catalog = await loadCatalog(voxDir)
	expect(catalog.defaults.stt).toBe('qwen')
	expect(resolveSttProfile(catalog).model).toBe(
		'qwen-audio-4.0-asr-flash-filetrans',
	)
	expect(catalog.stt.mimo).toBeUndefined()
	expect(resolveTtsForVoice(catalog, 'nova_v4')?.model).toBe(
		'qwen-audio-4.0-tts-plus',
	)

	const status = await runCli(['status'], home)
	expect(status.exitCode, status.stderr).toBe(0)
	expect(status.stdout).toContain('qwen-audio-4.0-asr-flash-filetrans')
	expect(status.stdout).toContain('qwen-audio-4.0-tts-plus')
	expect(status.stdout).not.toContain('mimo-v2.5-asr')
})

test('programmable custom STT and TTS plugins execute end-to-end with VoxContext', async () => {
	const home = await mkdtemp(join(tmpdir(), 'vox-plugin-'))
	const configPath = join(home, 'custom.config.ts')
	await Bun.write(
		configPath,
		`export default {
			defaults: { stt: 'mock-stt', tts: 'mock-tts', voice: 'mock-voice' },
			stt: {
				'mock-stt': {
					model: 'custom-stt-v1',
					capabilities: { diarization: false, vocab: false },
					async transcribe(req: any, ctx: any) {
						const token = await ctx.resolveKey(['env:CUSTOM_STT_TOKEN'])
						ctx.log('custom stt ran for', req.filename)
						return {
							text: \`heard:\${req.format}:\${token.length}:\${req.data.byteLength}\`,
							duration_sec: 1,
						}
					},
				},
			},
			tts: {
				'mock-tts': {
					model: 'custom-tts-v1',
					voices: [{ id: 'mock-voice', gender: 'Neutral', language: 'en' }],
					async synthesize(req: any, ctx: any) {
						const token = await ctx.resolveKey(['env:CUSTOM_TTS_TOKEN'])
						ctx.log('custom tts token len', token.length)
						return new Uint8Array(480)
					},
				},
			},
		}\n`,
	)

	// 1. Custom TTS -> writes WAV and caches by model id
	const wavOut = join(home, 'out.wav')
	const sayRes = await runCli(
		['say', '--text', 'Hello plugin', '--output', wavOut],
		home,
		{ VOX_CONFIG: configPath, CUSTOM_TTS_TOKEN: 'secret-tts-token-value' },
	)
	expect(sayRes.exitCode, sayRes.stderr).toBe(0)
	expect(sayRes.stdout).toContain('model: custom-tts-v1')
	expect(sayRes.stdout).toContain('voice: mock-voice')
	expect(sayRes.stdout).toContain('bytes: 480')
	expect(sayRes.stdout + sayRes.stderr).not.toContain('secret-tts-token-value')
	expect(await Bun.file(wavOut).exists()).toBe(true)

	// 2. Custom STT -> transcribes WAV and stores a cached run
	const sampleWav = join(home, 'sample.wav')
	await Bun.write(sampleWav, wrapPcmAsWav(new Uint8Array(4800)))
	const hearRes = await runCli(['hear', '--file', sampleWav], home, {
		VOX_CONFIG: configPath,
		CUSTOM_STT_TOKEN: 'secret-stt-token-value',
	})
	expect(hearRes.exitCode, hearRes.stderr).toBe(0)
	expect(hearRes.stdout).toContain('model: custom-stt-v1')
	expect(hearRes.stdout).toContain('text: heard:wav:22:')
	expect(hearRes.stdout + hearRes.stderr).not.toContain(
		'secret-stt-token-value',
	)
})

test('invalid VOX_CONFIG or broken profile fails with config_error', async () => {
	const home = await mkdtemp(join(tmpdir(), 'vox-badcfg-'))
	const missing = await runCli(['status'], home, {
		VOX_CONFIG: join(home, 'missing.ts'),
	})
	expect(missing.exitCode).toBe(1)
	expect(missing.stderr).toContain('code: config_error')

	const badPath = join(home, 'bad.config.ts')
	await Bun.write(
		badPath,
		`export default {
			stt: { broken: { protocol: 'no-such-protocol', model: 'x' } },
		}\n`,
	)
	const bad = await runCli(['status'], home, { VOX_CONFIG: badPath })
	expect(bad.exitCode).toBe(1)
	expect(bad.stderr).toContain('code: config_error')
})
