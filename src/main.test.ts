import { createClient, defineRouter, verify } from '@celados/argc'
import { latch, latchScheme } from '@celados/argc-latch'
import { env, file } from '@celados/argc/ref'
import { expect, test } from 'bun:test'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import packageJson from '../package.json' with { type: 'json' }
import { redactSecret } from './auth.ts'
import cache from './commands/cache.ts'
import exportCmd from './commands/export.ts'
import hear from './commands/hear.ts'
import notify from './commands/notify.ts'
import say from './commands/say.ts'
import session from './commands/session.ts'
import speaker from './commands/speaker.ts'
import status from './commands/status.ts'
import vocab from './commands/vocab.ts'
import voice from './commands/voice.ts'

// Command runs from source: every command works without the build; only
// `--help` and `@doc.*` need the compiled bundle (src/dist.test.ts).
const ENTRY = join(import.meta.dir, 'main.ts')

// The eager tree behind src/index.ts's lazy `commands` (same keys).
const router = defineRouter({
	status,
	hear,
	session,
	export: exportCmd,
	notify,
	say,
	voice,
	speaker,
	vocab,
	cache,
})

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
		resolvers: [env(), file(), latch()],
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
	const res = (await client.status({})) as Record<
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
	const usage = await run(['vocab.sync'], home)
	expect(usage.exitCode).toBe(1)
	expect(usage.stderr).toContain('code: INVALID_USAGE')
	expect(usage.stderr).toContain('no vocabulary name given')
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
	expect(invalid.stderr).toContain('code: INVALID_USAGE')
})
