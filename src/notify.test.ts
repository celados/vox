import type { RuntimeIO } from '@celados/argc'

import { expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { ResolvedNotifyScene } from './models.ts'

import { loadCatalog, resolveScene } from './models.ts'
import {
	listNotifyScenes,
	runNotification,
	THREAD_ACTION_ID,
	withThreadAction,
	type NotifyUiSession,
} from './notify.ts'

function fakeIo(): RuntimeIO & { warnings: string[] } {
	const warnings: string[] = []
	return {
		warnings,
		warn(msg: string) {
			warnings.push(msg)
		},
		resolve: async () => [],
	} as unknown as RuntimeIO & { warnings: string[] }
}

function makeFakeUi(): {
	session: NotifyUiSession
	statuses: string[]
	closed: () => boolean
	press: (action: string) => void
} {
	const statuses: string[] = []
	let isClosed = false
	let resolveWait!: (value: { action: string } | null) => void
	const wait = new Promise<{ action: string } | null>((resolve) => {
		resolveWait = resolve
	})
	return {
		statuses,
		closed: () => isClosed,
		press(action: string) {
			resolveWait({ action })
		},
		session: {
			wait,
			async updateStatus(status: string) {
				statuses.push(status)
			},
			async close() {
				isClosed = true
				resolveWait(null)
			},
		},
	}
}

test('loadCatalog merges built-in, global, and project .agents/vox.config.ts scenes with extends', async () => {
	const root = await mkdtemp(join(tmpdir(), 'vox-scene-'))
	try {
		const homeVox = join(root, 'home', '.vox')
		const repo = join(root, 'repo')
		const nested = join(repo, 'packages', 'app')
		await mkdir(homeVox, { recursive: true })
		await mkdir(join(repo, '.git'), { recursive: true })
		await mkdir(join(repo, '.agents'), { recursive: true })
		await mkdir(nested, { recursive: true })

		await Bun.write(
			join(homeVox, 'vox.config.ts'),
			`export default {
				scenes: {
					'global-ping': {
						extends: 'warn',
						title: 'Global Ping',
						description: 'From global config',
					},
				},
			}\n`,
		)
		await Bun.write(
			join(repo, '.agents', 'vox.config.ts'),
			`export default {
				scenes: {
					'pr-completed': {
						extends: 'success',
						title: 'PR 已提交',
						description: 'PR 创建完成后的轻提醒',
						repeat: 1,
						linger: 5,
					},
					'preview-feedback': {
						extends: 'info',
						title: '本地预览已就绪',
						description: '邀请查看本地预览',
						actions: {
							open: { label: '去看看', primary: true, onPress: 'echo open' },
							ok: { label: '已收到' },
							later: { label: '稍后', sound: false },
							mute: { label: '不再提醒' },
						},
					},
				},
			}\n`,
		)

		const catalog = await loadCatalog(homeVox, undefined, nested)
		expect(catalog.scenes['global-ping']?.color).toBe('orange')
		expect(catalog.scenes['pr-completed']?.color).toBe('green')
		expect(catalog.scenes['pr-completed']?.linger).toBe(5)

		const preview = resolveScene(catalog, 'preview-feedback')
		expect(preview.actions.map((a) => a.id)).toEqual([
			'open',
			'ok',
			'later',
			'mute',
		])
		expect(preview.actions[0]?.primary).toBe(true)
		expect(preview.actions[0]?.sound).toBe('Glass')
		expect(preview.actions[2]?.sound).toBe(false)

		const listed = listNotifyScenes({
			dir: homeVox,
			cacheDir: join(homeVox, 'cache'),
			state: {},
			catalog,
		})
		expect(listed.default_scene).toBe('info')
		expect('default' in listed).toBe(false)
		expect(() => resolveScene(catalog, 'default')).toThrow(
			/unknown notification scene "default"/,
		)
		const prItem = listed.scenes.find((s) => s.name === 'pr-completed')
		expect(prItem).toEqual({
			name: 'pr-completed',
			title: 'PR 已提交',
			description: 'PR 创建完成后的轻提醒',
			actions: ['complete'],
		})
	} finally {
		await rm(root, { recursive: true, force: true })
	}
})

test('layered scene overrides inherit lower-layer fields by default and accept same-name extends', async () => {
	const root = await mkdtemp(join(tmpdir(), 'vox-scene-layer-'))
	try {
		const homeVox = join(root, 'home', '.vox')
		const repo = join(root, 'repo')
		await mkdir(homeVox, { recursive: true })
		await mkdir(join(repo, '.git'), { recursive: true })
		await mkdir(join(repo, '.agents'), { recursive: true })

		await Bun.write(
			join(homeVox, 'vox.config.ts'),
			`export default {
				scenes: {
					urgent: { voice: 'longanhuan_v3.1' },
					warn: { extends: 'warn', title: '自定义警告' },
				},
			}\n`,
		)
		await Bun.write(
			join(repo, '.agents', 'vox.config.ts'),
			`export default {
				scenes: {
					urgent: { linger: 30 },
				},
			}\n`,
		)

		const catalog = await loadCatalog(homeVox, undefined, repo)
		const urgent = resolveScene(catalog, 'urgent')
		expect(urgent.title).toBe('紧急提醒')
		expect(urgent.color).toBe('red')
		expect(urgent.repeat).toBe(5)
		expect(urgent.sound).toBe('Hero')
		expect(urgent.voice).toBe('longanhuan_v3.1')
		expect(urgent.linger).toBe(30)
		expect(urgent.actions[0]?.label).toBe('立即处理')

		const warn = resolveScene(catalog, 'warn')
		expect(warn.title).toBe('自定义警告')
		expect(warn.color).toBe('orange')
		expect(warn.sound).toBe('Pop')
	} finally {
		await rm(root, { recursive: true, force: true })
	}
})

test('notify.trigger does not overwrite state.json last_voice', async () => {
	const root = await mkdtemp(join(tmpdir(), 'vox-notify-state-'))
	try {
		const { loadConfig, saveState } = await import('./config.ts')
		const { notifyTrigger } = await import('./notify.ts')
		await mkdir(root, { recursive: true })
		await Bun.write(
			join(root, 'vox.config.ts'),
			`export default {
				tts: {
					mock: {
						model: 'mock-tts',
						voices: [
							{ id: 'say_voice', gender: 'Female', language: 'en' },
							{ id: 'notify_voice', gender: 'Male', language: 'en' },
						],
						synthesize: () => new Uint8Array(64),
					},
				},
				scenes: {
					info: { voice: 'notify_voice' },
				},
			}\n`,
		)
		const app = await loadConfig(root)
		app.state.last_voice = 'say_voice'
		await saveState(app)

		await notifyTrigger(app, { text: 'hello', scene: 'info' }, fakeIo(), {
			platform: 'linux',
			playPcm: async () => true,
		})
		const reloaded = await loadConfig(root)
		expect(reloaded.state.last_voice).toBe('say_voice')
	} finally {
		await rm(root, { recursive: true, force: true })
	}
})

test('pressing a primary action aborts audio, plays sound, runs TS hook, and returns summary', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'vox-notify-press-'))
	try {
		const fakeUi = makeFakeUi()
		const playedSounds: Array<string | false> = []
		let hookPayload: unknown
		let audioAborted = false

		const scene: ResolvedNotifyScene = {
			id: 'preview-feedback',
			description: 'Preview ready',
			title: '本地预览已就绪',
			color: 'blue',
			icon: 'speaker.wave.2.fill',
			repeat: 3,
			interval: 10,
			linger: 5,
			sound: 'Glass',
			actions: [
				{
					id: 'open',
					label: '去看看',
					primary: true,
					sound: 'Glass',
					onPress: async (ctx) => {
						hookPayload = ctx
					},
				},
				{
					id: 'ignore',
					label: '忽略',
					primary: false,
					sound: false,
				},
			],
		}

		const result = await runNotification(
			dir,
			scene,
			'localhost:3000 已启动',
			new Uint8Array(64),
			fakeIo(),
			{
				platform: 'darwin',
				hasOsascript: () => true,
				openUi: async () => fakeUi.session,
				playSound: async (s) => {
					playedSounds.push(s)
				},
				playPcm: async (_pcm, signal) =>
					await new Promise<boolean>((resolve) => {
						signal.addEventListener('abort', () => {
							audioAborted = true
							resolve(false)
						})
						setTimeout(() => fakeUi.press('open'), 15)
					}),
			},
		)

		expect(audioAborted).toBe(true)
		expect(fakeUi.closed()).toBe(true)
		expect(playedSounds).toEqual(['Glass'])
		expect(result).toEqual({
			action: 'open',
			summary: "User pressed action 'open' (去看看)",
			scene: 'preview-feedback',
			plays: 1,
			hook: { exitCode: 0 },
		})
		expect(hookPayload).toEqual({
			action: 'open',
			label: '去看看',
			scene: 'preview-feedback',
			title: '本地预览已就绪',
			text: 'localhost:3000 已启动',
			plays: 1,
		})
	} finally {
		await rm(dir, { recursive: true, force: true })
	}
})

test('completing all repeats and linger auto-dismisses with timeout and updates status', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'vox-notify-timeout-'))
	try {
		const fakeUi = makeFakeUi()
		const sleeps: number[] = []
		let playCount = 0

		const scene: ResolvedNotifyScene = {
			id: 'info',
			description: 'Info',
			title: '提醒',
			color: 'blue',
			icon: 'speaker.wave.2.fill',
			repeat: 2,
			interval: 15,
			linger: 8,
			sound: 'Glass',
			actions: [
				{ id: 'complete', label: '已收到', primary: true, sound: 'Glass' },
			],
		}

		const result = await runNotification(
			dir,
			scene,
			'构建完成',
			new Uint8Array(64),
			fakeIo(),
			{
				platform: 'darwin',
				hasOsascript: () => true,
				openUi: async () => fakeUi.session,
				playPcm: async () => {
					playCount += 1
					return true
				},
				sleep: async (ms) => {
					sleeps.push(ms)
					return true
				},
			},
		)

		expect(playCount).toBe(2)
		expect(sleeps).toEqual([15_000, 8_000])
		expect(fakeUi.statuses).toEqual(['播报 2 / 2', '已完成'])
		expect(fakeUi.closed()).toBe(true)
		expect(result).toEqual({
			action: 'timeout',
			summary: 'Notification timed out after 2 plays',
			scene: 'info',
			plays: 2,
		})
	} finally {
		await rm(dir, { recursive: true, force: true })
	}
})

test('SIGUSR1 replacement aborts playback, skips sound/hooks, and returns replaced', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'vox-notify-replace-'))
	try {
		const fakeUi = makeFakeUi()
		let hookRan = false
		let soundRan = false

		const scene: ResolvedNotifyScene = {
			id: 'urgent',
			description: 'Urgent',
			title: '紧急提醒',
			color: 'red',
			icon: 'bell.badge.fill',
			repeat: 3,
			interval: 10,
			linger: 10,
			sound: 'Hero',
			actions: [
				{
					id: 'complete',
					label: '立即处理',
					primary: true,
					sound: 'Hero',
					onPress: async () => {
						hookRan = true
					},
				},
			],
		}

		const result = await runNotification(
			dir,
			scene,
			'旧提醒',
			new Uint8Array(64),
			fakeIo(),
			{
				platform: 'darwin',
				hasOsascript: () => true,
				openUi: async () => fakeUi.session,
				playSound: async () => {
					soundRan = true
				},
				playPcm: async (_pcm, signal) =>
					await new Promise<boolean>((resolve) => {
						signal.addEventListener('abort', () => resolve(false))
						setTimeout(() => process.kill(process.pid, 'SIGUSR1'), 15)
					}),
			},
		)

		expect(hookRan).toBe(false)
		expect(soundRan).toBe(false)
		expect(fakeUi.closed()).toBe(true)
		expect(result).toEqual({
			action: 'replaced',
			summary: 'Notification replaced by a newer notification',
			scene: 'urgent',
			plays: 1,
		})
	} finally {
		await rm(dir, { recursive: true, force: true })
	}
})

test('non-macOS platform falls back to single audio playback', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'vox-notify-linux-'))
	try {
		const io = fakeIo()
		let playCount = 0
		const scene: ResolvedNotifyScene = {
			id: 'info',
			description: 'Info',
			title: '提醒',
			color: 'blue',
			icon: 'speaker.wave.2.fill',
			repeat: 3,
			interval: 10,
			linger: 10,
			sound: 'Glass',
			actions: [
				{ id: 'complete', label: '已收到', primary: true, sound: 'Glass' },
			],
		}

		const result = await runNotification(
			dir,
			scene,
			'Linux test',
			new Uint8Array(64),
			io,
			{
				platform: 'linux',
				playPcm: async () => {
					playCount += 1
					return true
				},
			},
		)

		expect(playCount).toBe(1)
		expect(io.warnings.length).toBe(1)
		expect(result.action).toBe('unsupported')
	} finally {
		await rm(dir, { recursive: true, force: true })
	}
})

test('withThreadAction appends a secondary back-to-thread action only when a host link exists', () => {
	const scene = resolveScene(
		{
			source: 'test',
			defaults: { scene: 'info' },
			scenes: {
				info: {
					id: 'info',
					description: '',
					title: 'Info',
					color: 'blue',
					icon: 'bell',
					repeat: 1,
					interval: 0,
					linger: 0,
					sound: false,
					actions: [
						{ id: 'complete', label: '已收到', primary: true, sound: false },
					],
				},
			},
		} as never,
		'info',
	)
	expect(withThreadAction(scene, null)).toBe(scene)

	const linked = withThreadAction(scene, 't3code://threads/env/th')
	expect(linked.actions.map((a) => [a.id, a.primary])).toEqual([
		['complete', true],
		[THREAD_ACTION_ID, false],
	])
	expect(typeof linked.actions[1]!.onPress).toBe('function')
	expect(scene.actions).toHaveLength(1)

	expect(withThreadAction(linked, 't3code://threads/env/other')).toBe(linked)
})
