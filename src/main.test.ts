import { createClient, defineRouter, verify } from '@celados/argc'
import { latch, latchScheme } from '@celados/argc-latch'
import { env, file as fileResolver } from '@celados/argc/ref'
import { expect, test } from 'bun:test'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import packageJson from '../package.json' with { type: 'json' }
import { redactSecret } from './auth.ts'
import { digestOf, newStore, saveRun, sidOf } from './run-store.ts'

// Command runs from source: every command works without the build; only
// `--help` and `@doc.*` need the compiled bundle (src/dist.test.ts).
const ENTRY = join(import.meta.dir, 'main.ts')

// The eager tree behind src/index.ts's lazy `commands`. The argc build needs that
// table as an object literal inside `defineArgc`, so the test reads the very same
// source text: a command added or renamed there is picked up here, never mirrored.
const indexSource = await Bun.file(join(import.meta.dir, 'index.ts')).text()
const entries = [
	...indexSource.matchAll(
		/^\t\t(\w+): \(\) => import\('\.\/commands\/([\w-]+)\.ts'\),$/gm,
	),
]
expect(entries.length).toBeGreaterThan(0)
const router = defineRouter(
	Object.fromEntries(
		await Promise.all(
			entries.map(
				async ([, key, mod]) =>
					[key!, (await import(`./commands/${mod}.ts`)).default] as const,
			),
		),
	),
)
const resolvers = [env(), fileResolver(), latch()]

async function run(
	args: string[],
	home?: string,
	envOverrides: Record<string, string> = {},
	stdin?: string,
) {
	// Provider keys come only from what a test passes; the latch resolver is off under bun test.
	const {
		DASHSCOPE_API_KEY: _d,
		MIMO_API_KEY: _m,
		FISH_API_KEY: _f,
		...inherited
	} = process.env
	const proc = Bun.spawn(['bun', 'run', ENTRY, ...args], {
		stdin: stdin === undefined ? 'ignore' : new TextEncoder().encode(stdin),
		stdout: 'pipe',
		stderr: 'pipe',
		env: {
			...inherited,
			NODE_ENV: 'test',
			HOME: home ?? process.env.HOME,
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

test('router schema, resolvers, positionals, and examples pass verify()', async () => {
	const result = await verify(router, {
		name: 'vox',
		resolvers,
	})
	expect(result.commands).toBeGreaterThan(0)
})

test('createClient resolves status in-process with fake resolvers', async () => {
	const client = createClient(router, {
		resolvers: [
			{
				scheme: 'env',
				syntax: 'env:<NAME>',
				async read(refs) {
					return refs.map((ref) =>
						ref === 'env:MIMO_API_KEY'
							? { found: true, value: 'sk-mimo-in-process' }
							: { found: false, reason: 'not set' },
					)
				},
			},
			{
				...latchScheme,
				async read(refs) {
					return refs.map(() => ({
						found: false,
						code: 'disabled_in_test',
						reason: 'disabled_in_test',
					}))
				},
			},
		],
	})
	// The router is assembled at runtime from `commands`, so its keys are not typed.
	const status = (client as unknown as { status: (input: object) => unknown })
		.status
	const res = (await status({})) as Record<
		string,
		{ available: boolean; tried?: string }
	>
	expect(res.mimo?.available).toBe(true)
	expect(res.dashscope?.available).toBe(false)
	expect(res.dashscope?.tried).toContain('disabled_in_test')
	expect(JSON.stringify(res)).not.toContain('sk-mimo-in-process')
})

test('redactSecret strips raw and trimmed secret literals from error text', () => {
	expect(
		redactSecret(
			'HTTP 400 echoing Bearer sk-secret-1234',
			'  sk-secret-1234  ',
		),
	).toBe('HTTP 400 echoing Bearer [REDACTED]')
	expect(redactSecret('echo sk-raw-5678', 'sk-raw-5678')).toBe(
		'echo [REDACTED]',
	)
})

test('--version matches package.json', async () => {
	const { stdout, stderr, exitCode } = await run(['--version'])
	expect(exitCode, stderr).toBe(0)
	expect(stdout.trim()).toBe(packageJson.version)
})

test('status reports each provider key without key material', async () => {
	const home = await mkdtemp(join(tmpdir(), 'vox-home-'))
	const { stdout, stderr, exitCode } = await run(['status'], home, {
		MIMO_API_KEY: 'mimo-test-key',
	})
	expect(exitCode, stderr).toBe(0)
	expect(stdout).toMatch(/mimo:\s*\n\s*available: true/)
	expect(stdout).toMatch(/dashscope:\s*\n\s*available: false/)
	expect(stdout).toContain('disabled_in_test')
	expect(stdout).not.toContain('mimo-test-key')
})

test('a command needing a missing key fails with KEY_UNAVAILABLE naming each reference', async () => {
	const home = await mkdtemp(join(tmpdir(), 'vox-home-'))
	const { stderr, exitCode } = await run(['vocab.prune', '--dryRun'], home)
	expect(exitCode).toBe(1)
	expect(stderr).toContain('code: KEY_UNAVAILABLE')
	expect(stderr).toContain('env:DASHSCOPE_API_KEY')
	expect(stderr).toContain('disabled_in_test')
})

test('commands do not accept an apiKey argument and validate inputs before resolving keys', async () => {
	const home = await mkdtemp(join(tmpdir(), 'vox-home-'))
	const unknown = await run(
		['vocab.prune', '--apiKey', 'sk-argv-literal'],
		home,
	)
	// A usage error: one `$vox.error` document on stdout, exit 64, nothing on stderr.
	expect(unknown.exitCode).toBe(64)
	expect(unknown.stderr).toBe('')
	expect(Bun.YAML.parse(unknown.stdout)).toMatchObject({
		$vox: { error: { code: 'INVALID_INPUT' } },
	})
	expect(unknown.stdout).toContain('unknown flag')
	expect(unknown.stdout).not.toContain('sk-argv-literal')

	// Input validation runs before any key lookup, so missing required flags fail locally.
	// Handler-level input errors (INVALID_USAGE) behave like schema errors: stdout, exit 64.
	const usage = await run(['vocab.sync'], home)
	expect(usage.exitCode).toBe(64)
	expect(usage.stderr).toBe('')
	expect(Bun.YAML.parse(usage.stdout)).toMatchObject({
		$vox: { error: { code: 'INVALID_USAGE', retryable: false } },
	})
	expect(usage.stdout).toContain('no vocabulary name given')
})

test('say reads --text - from stdin before validation', async () => {
	const home = await mkdtemp(join(tmpdir(), 'vox-home-'))
	const ok = await run(
		['say', '--voice', 'longanhuan_v3.1', '--text', '-'],
		home,
		{},
		'First line.\nSecond line.\n',
	)
	// stdin populates text and passes validation; with no key the provider call fails next.
	expect(ok.exitCode).toBe(1)
	expect(ok.stderr).toContain('KEY_UNAVAILABLE')

	const empty = await run(['say', '--text', '-'], home, {}, '')
	expect(empty.exitCode).toBe(64)
	expect(empty.stdout).toContain('INVALID_INPUT')
	expect(empty.stdout).not.toContain('KEY_UNAVAILABLE')
})

test('say reads text from a file reference', async () => {
	const home = await mkdtemp(join(tmpdir(), 'vox-home-'))
	const script = join(home, 'script.txt')
	await Bun.write(script, '第一行。\nSecond line.\n')
	// The file resolves during validation; with no key the provider call fails next.
	const ok = await run(['say', `{ text: { ref: 'file:${script}' } }`], home)
	expect(ok.exitCode).toBe(1)
	expect(ok.stderr).toContain('KEY_UNAVAILABLE')

	const missing = await run(
		['say', `{ text: { ref: 'file:${join(home, 'nope.txt')}' } }`],
		home,
	)
	expect(missing.exitCode).toBe(1)
	expect(Bun.YAML.parse(missing.stderr)).toMatchObject({
		$vox: { error: { code: 'REF_UNAVAILABLE' } },
	})
	expect(missing.stderr).not.toContain('KEY_UNAVAILABLE')
})

test('session.remove rejects path traversal before touching the filesystem', async () => {
	const home = await mkdtemp(join(tmpdir(), 'vox-home-'))
	const { stderr, exitCode } = await run(
		['session.remove', '--sid', '..'],
		home,
	)
	expect(exitCode).toBe(1)
	expect(stderr).toContain('code: SESSION_NOT_FOUND')
	expect(stderr).not.toContain('RUNTIME_ERROR')
})

test('session.remove without --sid or --all is an input error before any removal', async () => {
	const home = await mkdtemp(join(tmpdir(), 'vox-home-'))
	const { stdout, stderr, exitCode } = await run(['session.remove'], home)
	expect(exitCode).toBe(64)
	expect(stderr).toBe('')
	expect(Bun.YAML.parse(stdout)).toMatchObject({
		$vox: { error: { code: 'INVALID_USAGE' } },
	})
})

test('voice.record validates --name before reading the file or recording', async () => {
	const home = await mkdtemp(join(tmpdir(), 'vox-home-'))
	const { stdout, stderr, exitCode } = await run(
		['voice.record', '--name', 'bad_name!', '--file', '/dev/null'],
		home,
	)
	expect(exitCode).toBe(64)
	expect(Bun.YAML.parse(stdout)).toMatchObject({
		$vox: { error: { code: 'INVALID_INPUT' } },
	})
	// The old order read the file ("using /dev/null") before rejecting the name.
	expect(stderr).not.toContain('using')
})

test('blank text and empty speakerIds are rejected by the schema', async () => {
	const home = await mkdtemp(join(tmpdir(), 'vox-home-'))
	for (const args of [
		['say', '{ text: "   " }'],
		['notify.trigger', '{ text: "  " }'],
		['speaker.identify', "{ sid: 'abc', speakerIds: [] }"],
	]) {
		const { stdout, exitCode } = await run(args, home)
		expect(exitCode, args.join(' ')).toBe(64)
		expect(Bun.YAML.parse(stdout)).toMatchObject({
			$vox: { error: { code: 'INVALID_INPUT' } },
		})
	}
})

test('voice.list without a key discloses under $vox.warnings with the result in output', async () => {
	const home = await mkdtemp(join(tmpdir(), 'vox-home-'))
	const { stdout, stderr, exitCode } = await run(['voice.list'], home)
	expect(exitCode, stderr).toBe(0)
	const doc = Bun.YAML.parse(stdout) as {
		$vox: { warnings: string[] }
		output: { system: { id: string }[]; cloned: unknown[] }
	}
	expect(doc.$vox.warnings.join('\n')).toContain('cloned voices not listed')
	expect(doc.output.system.map((voice) => voice.id)).toContain(
		'longanhuan_v3.1',
	)
	expect(doc.output.cloned).toEqual([])
})

test('a folded hear moves the record under output with a $vox.notices export hint', async () => {
	const home = await mkdtemp(join(tmpdir(), 'vox-home-'))
	const audio = new Uint8Array(44 + 32_000)
	const view = new DataView(audio.buffer)
	audio.set(new TextEncoder().encode('RIFF'), 0)
	view.setUint32(4, audio.length - 8, true)
	audio.set(new TextEncoder().encode('WAVEfmt '), 8)
	view.setUint32(16, 16, true)
	view.setUint16(20, 1, true)
	view.setUint16(22, 1, true)
	view.setUint32(24, 16_000, true)
	view.setUint32(28, 32_000, true)
	view.setUint16(32, 2, true)
	view.setUint16(34, 16, true)
	audio.set(new TextEncoder().encode('data'), 36)
	view.setUint32(40, 32_000, true)
	const file = join(home, 'long.wav')
	await Bun.write(file, audio)

	const args = { model: 'fun-asr', format: 'wav' }
	const digest = digestOf(audio, args)
	const sid = sidOf(digest)
	const text = '长文本。'.repeat(2500)
	await saveRun(
		newStore(join(home, '.vox')),
		{
			digest,
			args,
			meta: {
				sid,
				source: file,
				model: 'fun-asr',
				created: '2026-10-16T00:00:00Z',
				path: `runs/${sid}`,
				size: { tokens: 10_000, words: 0, chars: text.length, duration: 1 },
			},
			result: { text },
		},
		audio,
		'wav',
	)

	const { stdout, stderr, exitCode } = await run(['hear', file], home)
	expect(exitCode, stderr).toBe(0)
	const doc = Bun.YAML.parse(stdout) as {
		$vox: { notices: string[] }
		output: { sid: string; preview?: string; text?: string }
	}
	expect(JSON.stringify(doc.$vox.notices)).toContain(`vox export ${sid}`)
	expect(doc.output.sid).toBe(sid)
	expect(doc.output.preview).toBeTruthy()
	expect(doc.output.text).toBeUndefined()
})

test('speaker config persists matching settings and enroll rejects a missing file', async () => {
	const home = await mkdtemp(join(tmpdir(), 'vox-speaker-cli-'))
	const config = await run(
		['speaker.config', '{ threshold: 0.72, margin: 0.12 }'],
		home,
	)
	expect(config.exitCode, config.stderr).toBe(0)
	expect(config.stdout).toContain('threshold: 0.72')
	const list = await run(['speaker.list'], home)
	expect(list.stdout).toContain('margin: 0.12')
	const invalid = await run(
		[
			'speaker.enroll',
			"{ id: 'alice', name: 'Alice', file: 'missing.wav', start: 0, end: 1 }",
		],
		home,
	)
	// The 1-second window is an input error: stdout, exit 64, before any audio is read.
	expect(invalid.exitCode).toBe(64)
	expect(invalid.stdout).toContain('code: INVALID_USAGE')
})
