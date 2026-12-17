import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// The release artifact: `vp build` compiles src/docs and commands.md into
// dist/vox, so `--help` and `@doc.*` exist only there. A second, traced build
// (VOX_TRACE_BUILD, vite.config.ts) reports which modules each run evaluates.
const ROOT = join(import.meta.dir, '..')
const BIN = join(ROOT, 'dist', 'vox')

let traceDir = ''
let home = ''

beforeAll(async () => {
	const build = Bun.spawnSync(['bun', 'run', 'build'], { cwd: ROOT })
	if (build.exitCode !== 0)
		throw new Error(`bun run build failed:\n${build.stderr.toString()}`)
	traceDir = await mkdtemp(join(tmpdir(), 'vox-trace-'))
	const traced = Bun.spawnSync(['bunx', 'vp', 'build'], {
		cwd: ROOT,
		env: { ...process.env, VOX_TRACE_BUILD: traceDir },
	})
	if (traced.exitCode !== 0)
		throw new Error(`traced build failed:\n${traced.stderr.toString()}`)
	home = await mkdtemp(join(tmpdir(), 'vox-dist-home-'))
}, 120_000)

afterAll(async () => {
	await rm(traceDir, { recursive: true, force: true })
	await rm(home, { recursive: true, force: true })
})

async function run(args: string[], cmd: string[] = [BIN]) {
	// Keys come only from the test; the latch resolver is off under NODE_ENV=test.
	const {
		DASHSCOPE_API_KEY: _d,
		MIMO_API_KEY: _m,
		FISH_API_KEY: _f,
		VOX_CONFIG: _c,
		...inherited
	} = process.env
	const proc = Bun.spawn([...cmd, ...args], {
		stdin: 'ignore',
		stdout: 'pipe',
		stderr: 'pipe',
		env: {
			...inherited,
			NODE_ENV: 'test',
			HOME: home,
			VOX_HOME: join(home, '.vox'),
		},
	})
	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	])
	return { stdout, stderr, exitCode }
}

/** Modules a traced run evaluated, in order. */
async function loads(args: string[]): Promise<string[]> {
	const { stderr } = await run(args, ['bun', join(traceDir, 'vox')])
	return stderr
		.split('\n')
		.filter((line) => line.startsWith('load:'))
		.map((line) => line.slice('load:'.length))
}

test('--help prints the summary, the doc tools and every root command', async () => {
	const { stdout, stderr, exitCode } = await run(['--help'])
	expect(exitCode, stderr).toBe(0)
	expect(stdout).toContain('vox notify.trigger')
	expect(stdout).toContain('`guide.md`')
	expect(stdout).toContain('vox @doc.list')
	for (const line of [
		'- `status` — ',
		'- `hear` — ',
		'- `session.list` — ',
		'- `export` — ',
		'- `notify.trigger` — ',
		'- `say` — ',
		'- `voice.*` (+2 folded) — ',
		'- `speaker.*` (5) — ',
		'- `vocab.*` (3) — ',
		'- `cache.*` (2) — ',
	]) {
		expect(stdout).toContain(line)
	}
	expect(Buffer.byteLength(stdout)).toBeLessThan(4096)
})

test('@doc.list names every guide, commands.md and the config contract', async () => {
	const { stdout, stderr, exitCode } = await run(['@doc.list'])
	expect(exitCode, stderr).toBe(0)
	for (const doc of [
		'guide.md',
		'notify.md',
		'speaker.md',
		'vocab.md',
		'commands.md',
		'config.d.ts',
	]) {
		expect(stdout).toContain(`\`${doc}\``)
	}
})

test('commands.md projects inputs without key fields', async () => {
	const { stdout, stderr, exitCode } = await run([
		'@doc.peek',
		'commands.md::{hear,say,notify.trigger,vocab.prune,speaker.enroll,speaker.config}',
	])
	expect(exitCode, stderr).toBe(0)
	expect(stdout).toContain(
		'`model?: string` — Configured STT profile id (built-ins: fun, qwen, mimo; see vox status)',
	)
	expect(stdout).toContain('`` text: string | { ref: `file:${string}` } ``')
	expect(stdout).toContain('(stdin: `--text -`)')
	expect(stdout).toContain('## `vox notify.trigger <text>`')
	expect(stdout).toContain('`dryRun?: boolean = false`')
	expect(stdout).toContain('`id: string` · `name: string` · `file: string`')
	expect(stdout).toContain('threshold?: number')
	for (const leak of ['apiKey', 'ProviderKey', 'DashScopeKey'])
		expect(stdout).not.toContain(leak)
})

test('config.d.ts serves the vox.config.ts contract', async () => {
	const { stdout, stderr, exitCode } = await run([
		'@doc.peek',
		'config.d.ts::{VoxConfig,VoxContext,SttProtocolId}',
	])
	expect(exitCode, stderr).toBe(0)
	expect(stdout).toContain('type VoxConfig')
	expect(stdout).toContain('type VoxContext')
	expect(stdout).toContain("'dashscope-filetrans'")
})

test('guide links resolve to doc addresses', async () => {
	const { stdout, stderr, exitCode } = await run(['@doc.peek', 'guide.md::2'])
	expect(exitCode, stderr).toBe(0)
	expect(stdout).toContain('Notifying')
	expect(stdout).toContain('`notify.md`')
	expect(stdout).not.toContain('](./')
})

test('a usage error is one $vox.error document on stdout with exit 64', async () => {
	for (const args of [
		['notify.trigger'],
		['notify.trigerr'],
		['hear', '{ fil: 1 }'],
	]) {
		const { stdout, stderr, exitCode } = await run(args)
		expect(exitCode, stdout).toBe(64)
		expect(stderr).toBe('')
		const error = (Bun.YAML.parse(stdout) as { $vox: { error: unknown } }).$vox
			.error
		expect(error).toMatchObject({ retryable: false })
	}
	const typo = await run(['notify.trigerr'])
	expect(Bun.YAML.parse(typo.stdout)).toMatchObject({
		$vox: {
			error: { code: 'UNKNOWN_COMMAND', did_you_mean: 'notify.trigger' },
		},
	})
})

test('--help and @doc.* evaluate no command module', async () => {
	expect(await loads(['--help'])).toEqual([])
	expect(await loads(['@doc.list'])).toEqual([])
	expect(await loads(['notify.trigger', '--help'])).toEqual([])
	expect(await loads(['@doc.peek', 'commands.md::hear'])).toEqual([])
})

test('notify.trigger loads only its own group', async () => {
	const loaded = await loads(['notify.trigger'])
	expect(loaded).toContain('commands/notify')
	for (const other of [
		'commands/hear',
		'commands/vocab',
		'commands/speaker',
		'commands/say',
		'hear',
		'vocab',
		'speakers',
		'speaker-runtime',
	]) {
		expect(loaded).not.toContain(other)
	}
})

test('status runs from the bundle without key material', async () => {
	const { stdout, stderr, exitCode } = await run(['status'])
	expect(exitCode, stderr).toBe(0)
	expect(stdout).toMatch(/dashscope:\s*\n\s*available: false/)
	expect(stdout).toContain('config:')
	const commands = (await loads(['status'])).filter((m) =>
		m.startsWith('commands/'),
	)
	expect(commands.sort()).toEqual(['commands/shared', 'commands/status'])
})
