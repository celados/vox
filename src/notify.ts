import type { RuntimeIO } from '@celados/argc'

import { detectEnvironment } from '@celados/ctx-harness/detect'
import { t3ThreadDeepLink } from '@celados/ctx-harness/host'
import { randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { AppConfig } from './config.ts'
import type {
	NotifyActionHandler,
	NotifyColor,
	NotifyHookContext,
} from './docs/config.d.ts'
import type { ResolvedNotifyAction, ResolvedNotifyScene } from './models.ts'

import { playPcm, playSoundEffect } from './audio.ts'
import { voxError } from './cli-error.ts'
import { resolveScene } from './models.ts'
import { preflightSpeech, synthesizeSpeech } from './tts.ts'

type NotifyTriggerInput = {
	text: string
	scene?: string
	title?: string
	repeat?: number
	interval?: number
	linger?: number
	voice?: string
	lang?: string
	instruct?: string
	speed?: number
	noCache?: boolean
	detach?: boolean
	onPress?: Record<string, string>
}

type NotifyHookResult = {
	command?: string
	exitCode: number
	error?: string
}

type NotifyTriggerResult = {
	action: string
	summary: string
	scene: string
	plays?: number
	pid?: number
	hook?: NotifyHookResult
}

export type NotifyUiSession = {
	wait: Promise<{ action: string } | null>
	updateStatus: (status: string) => Promise<void>
	close: () => Promise<void>
}

type NotifyDeps = {
	platform?: NodeJS.Platform
	hasOsascript?: () => boolean
	playPcm?: (
		pcm: Uint8Array,
		signal: AbortSignal,
		hooks?: { onMuteWait?: () => void; onMuteResume?: () => void },
	) => Promise<boolean>
	playSound?: (sound: string | false) => Promise<void>
	openUi?: (payload: PanelPayload) => Promise<NotifyUiSession>
	runHook?: (
		handler: NotifyActionHandler,
		ctx: NotifyHookContext,
	) => Promise<NotifyHookResult>
	sleep?: (ms: number, signal: AbortSignal) => Promise<boolean>
	/** Deep link back to the agent thread that raised the notification, if any. */
	threadLink?: () => string | null
}

type PanelPayload = {
	title: string
	body: string
	color: NotifyColor
	icon: string
	initialStatus: string
	actions: Array<{
		id: string
		label: string
		primary: boolean
	}>
}

type LockRecord = {
	pid: number
	token: string
	startedAt: number
}

export function listNotifyScenes(app: AppConfig): {
	default_scene: string
	scenes: Array<{
		name: string
		title: string
		description: string
		actions: string[]
	}>
} {
	const scenes = Object.values(app.catalog.scenes).map((scene) => ({
		name: scene.id,
		title: scene.title,
		description: scene.description,
		actions: scene.actions.map((a) => a.id),
	}))
	return {
		default_scene: app.catalog.defaults.scene,
		scenes,
	}
}

export async function notifyTrigger(
	app: AppConfig,
	input: NotifyTriggerInput,
	io: RuntimeIO,
	deps?: NotifyDeps,
): Promise<NotifyTriggerResult> {
	const text = input.text.trim()
	if (!text) throw voxError('INVALID_USAGE', 'notify.trigger requires text')

	const baseScene = resolveScene(app.catalog, input.scene)
	const scene = applyOverrides(baseScene, input)
	const speechInput = {
		text,
		voice: input.voice ?? scene.voice,
		lang: input.lang,
		instruct: input.instruct ?? scene.instruct,
		speed: input.speed ?? scene.speed,
		noCache: input.noCache,
	}

	if (input.detach) {
		await preflightSpeech(app, speechInput, io)
		return dispatchDetached(input, scene)
	}
	// Detected in the process that shows the card: a detached child inherits the env.
	const shown = withThreadAction(scene, (deps?.threadLink ?? hostThreadLink)())

	const { pcm } = await synthesizeSpeech(app, speechInput, io)

	return await runNotification(app.dir, shown, text, pcm, io, deps)
}

export const THREAD_ACTION_ID = 'open-thread'

/** Deep link to the hosting T3 Code thread, or null outside T3 (fail-open). */
function hostThreadLink(): string | null {
	try {
		return t3ThreadDeepLink(detectEnvironment().host)
	} catch {
		return null
	}
}

/**
 * Appends a secondary "back to thread" action when the agent runs inside a host
 * that can be deep-linked, so the user lands on the conversation that asked.
 * A scene that already defines the id keeps its own action.
 */
export function withThreadAction(
	scene: ResolvedNotifyScene,
	link: string | null,
): ResolvedNotifyScene {
	if (!link || scene.actions.some((a) => a.id === THREAD_ACTION_ID)) {
		return scene
	}
	return {
		...scene,
		actions: [
			...scene.actions,
			{
				id: THREAD_ACTION_ID,
				label: '回到会话',
				primary: false,
				sound: false,
				onPress: async () => {
					await Bun.spawn(['open', link], {
						stdin: 'ignore',
						stdout: 'ignore',
						stderr: 'ignore',
					}).exited
				},
			},
		],
	}
}

function applyOverrides(
	base: ResolvedNotifyScene,
	input: NotifyTriggerInput,
): ResolvedNotifyScene {
	const actions: ResolvedNotifyAction[] = base.actions.map((action) => {
		const override = input.onPress?.[action.id]
		return override !== undefined
			? { ...action, onPress: override }
			: { ...action }
	})

	if (input.onPress) {
		const known = new Set(actions.map((a) => a.id))
		for (const key of Object.keys(input.onPress)) {
			if (!known.has(key)) {
				throw voxError(
					'INVALID_USAGE',
					`onPress references unknown action "${key}" in scene "${base.id}"`,
					`available actions: ${actions.map((a) => a.id).join(', ')}`,
				)
			}
		}
	}

	return {
		...base,
		title: input.title ?? base.title,
		repeat: input.repeat ?? base.repeat,
		interval: input.interval ?? base.interval,
		linger: input.linger ?? base.linger,
		actions,
	}
}

function dispatchDetached(
	input: NotifyTriggerInput,
	scene: ResolvedNotifyScene,
): NotifyTriggerResult {
	const payload = {
		...input,
		detach: false,
	}
	const runner = process.argv.slice(0, 2)
	const proc = Bun.spawn(
		[...runner, 'notify.trigger', JSON.stringify(payload)],
		{
			stdin: 'ignore',
			stdout: 'ignore',
			stderr: 'ignore',
			detached: true,
		},
	)
	proc.unref()
	return {
		action: 'dispatched',
		summary: `Dispatched notification in background (scene '${scene.id}')`,
		scene: scene.id,
		pid: proc.pid,
	}
}

export async function runNotification(
	voxDir: string,
	scene: ResolvedNotifyScene,
	text: string,
	pcm: Uint8Array,
	io: RuntimeIO,
	deps: NotifyDeps = {},
): Promise<NotifyTriggerResult> {
	const platform = deps.platform ?? process.platform
	const hasOsascript =
		deps.hasOsascript ?? (() => Boolean(Bun.which('osascript')))
	const doPlayPcm =
		deps.playPcm ??
		((buf, signal, hooks) =>
			playPcm(buf, {
				signal,
				onMuteWait: hooks?.onMuteWait,
				onMuteResume: hooks?.onMuteResume,
			}))
	const doPlaySound = deps.playSound ?? playSoundEffect
	const doOpenUi = deps.openUi ?? openMacNotificationPanel
	const doRunHook = deps.runHook ?? executeActionHandler
	const doSleep = deps.sleep ?? abortableSleep

	// Non-macOS fallback: play once without interactive panel
	if (platform !== 'darwin' || !hasOsascript()) {
		io.warn(
			'interactive notification panel requires macOS (osascript); falling back to single audio playback',
		)
		const controller = new AbortController()
		await doPlayPcm(pcm, controller.signal)
		return {
			action: 'unsupported',
			summary:
				'Played audio once (interactive panel unavailable on this platform)',
			scene: scene.id,
			plays: 1,
		}
	}

	const lockPath = join(voxDir, 'notify.lock.json')
	const token = randomBytes(8).toString('hex')
	await acquireReplaceLock(lockPath, token)

	const controller = new AbortController()
	let replaced = false
	let settledAction: string | undefined
	let plays = 0
	let ui: NotifyUiSession | undefined

	let resolveReplaced!: () => void
	const replacedPromise = new Promise<void>((resolve) => {
		resolveReplaced = resolve
	})

	const onReplaceSignal = () => {
		replaced = true
		controller.abort()
		resolveReplaced()
	}
	const onTerminateSignal = () => {
		controller.abort()
		resolveReplaced()
	}

	process.once('SIGUSR1', onReplaceSignal)
	process.once('SIGTERM', onTerminateSignal)
	process.once('SIGINT', onTerminateSignal)

	try {
		const initialStatus =
			scene.repeat > 1 ? `播报 1 / ${scene.repeat}` : '正在播报'
		ui = await doOpenUi({
			title: scene.title,
			body: text,
			color: scene.color,
			icon: scene.icon,
			initialStatus,
			actions: scene.actions.map((a) => ({
				id: a.id,
				label: a.label,
				primary: a.primary,
			})),
		})

		const playbackPromise = (async (): Promise<'timeout' | 'aborted'> => {
			for (let i = 1; i <= scene.repeat; i++) {
				if (controller.signal.aborted) return 'aborted'
				plays = i
				const playStatus =
					scene.repeat > 1 ? `播报 ${i} / ${scene.repeat}` : '正在播报'
				if (i > 1) {
					await ui!.updateStatus(playStatus)
				}
				const finished = await doPlayPcm(pcm, controller.signal, {
					onMuteWait: () => {
						void ui!.updateStatus('静音等待中')
					},
					onMuteResume: () => {
						void ui!.updateStatus(playStatus)
					},
				})
				if (!finished || controller.signal.aborted) return 'aborted'
				if (i < scene.repeat && scene.interval > 0) {
					const waited = await doSleep(scene.interval * 1000, controller.signal)
					if (!waited) return 'aborted'
				}
			}
			await ui!.updateStatus('已完成')
			if (scene.linger > 0) {
				const lingered = await doSleep(scene.linger * 1000, controller.signal)
				if (!lingered) return 'aborted'
			}
			return 'timeout'
		})()

		const winner = await Promise.race([
			ui.wait.then((res) => ({ kind: 'ui' as const, res })),
			playbackPromise.then((res) => ({ kind: 'playback' as const, res })),
			replacedPromise.then(() => ({ kind: 'signal' as const })),
		])

		controller.abort()
		await ui.close()
		await playbackPromise.catch(() => undefined)

		if (replaced) {
			settledAction = 'replaced'
		} else if (winner.kind === 'ui' && winner.res?.action) {
			settledAction = winner.res.action
		} else {
			settledAction = 'timeout'
		}
	} finally {
		process.off('SIGUSR1', onReplaceSignal)
		process.off('SIGTERM', onTerminateSignal)
		process.off('SIGINT', onTerminateSignal)
		await ui?.close().catch(() => undefined)
		await releaseReplaceLock(lockPath, token)
	}

	if (settledAction === 'replaced') {
		return {
			action: 'replaced',
			summary: 'Notification replaced by a newer notification',
			scene: scene.id,
			plays,
		}
	}

	if (settledAction === 'timeout') {
		return {
			action: 'timeout',
			summary: `Notification timed out after ${plays} ${plays === 1 ? 'play' : 'plays'}`,
			scene: scene.id,
			plays,
		}
	}

	const matchedAction = scene.actions.find((a) => a.id === settledAction)
	if (matchedAction?.sound) {
		await doPlaySound(matchedAction.sound)
	}

	let hook: NotifyHookResult | undefined
	if (matchedAction?.onPress) {
		hook = await doRunHook(matchedAction.onPress, {
			action: matchedAction.id,
			label: matchedAction.label,
			scene: scene.id,
			title: scene.title,
			text,
			plays,
		})
	}

	const labelSuffix = matchedAction ? ` (${matchedAction.label})` : ''
	const result: NotifyTriggerResult = {
		action: settledAction,
		summary: `User pressed action '${settledAction}'${labelSuffix}`,
		scene: scene.id,
		plays,
	}
	if (hook) result.hook = hook
	return result
}

async function acquireReplaceLock(
	lockPath: string,
	token: string,
): Promise<void> {
	const existing = await readLock(lockPath)
	if (existing && existing.pid !== process.pid && isPidAlive(existing.pid)) {
		try {
			process.kill(existing.pid, 'SIGUSR1')
		} catch {
			// already gone
		}
		const deadline = Date.now() + 350
		while (Date.now() < deadline) {
			if (!isPidAlive(existing.pid)) break
			const current = await readLock(lockPath)
			if (!current || current.token !== existing.token) break
			await new Promise((r) => setTimeout(r, 25))
		}
	}
	const record: LockRecord = {
		pid: process.pid,
		token,
		startedAt: Date.now(),
	}
	await writeFile(lockPath, JSON.stringify(record) + '\n')
}

async function releaseReplaceLock(
	lockPath: string,
	token: string,
): Promise<void> {
	const current = await readLock(lockPath)
	if (current?.token === token) {
		await rm(lockPath, { force: true }).catch(() => undefined)
	}
}

async function readLock(lockPath: string): Promise<LockRecord | undefined> {
	try {
		const raw = await readFile(lockPath, 'utf8')
		const parsed = JSON.parse(raw) as Partial<LockRecord>
		if (typeof parsed.pid === 'number' && typeof parsed.token === 'string') {
			return parsed as LockRecord
		}
	} catch {
		// missing or corrupt lock
	}
	return undefined
}

function isPidAlive(pid: number): boolean {
	try {
		process.kill(pid, 0)
		return true
	} catch {
		return false
	}
}

async function executeActionHandler(
	handler: NotifyActionHandler,
	ctx: NotifyHookContext,
): Promise<NotifyHookResult> {
	if (typeof handler === 'function') {
		try {
			await handler(ctx)
			return { exitCode: 0 }
		} catch (error) {
			return {
				exitCode: 1,
				error: error instanceof Error ? error.message : String(error),
			}
		}
	}
	const proc = Bun.spawn(['sh', '-c', handler], {
		stdin: 'ignore',
		stdout: 'ignore',
		stderr: 'pipe',
		env: {
			...process.env,
			VOX_NOTIFY_ACTION: ctx.action,
			VOX_NOTIFY_LABEL: ctx.label,
			VOX_NOTIFY_SCENE: ctx.scene,
			VOX_NOTIFY_PLAYS: String(ctx.plays),
		},
	})
	const [stderr, exitCode] = await Promise.all([
		new Response(proc.stderr).text(),
		proc.exited,
	])
	const out: NotifyHookResult = { command: handler, exitCode }
	if (exitCode !== 0 && stderr.trim()) {
		out.error = stderr.trim()
	}
	return out
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<boolean> {
	if (signal.aborted) return Promise.resolve(false)
	return new Promise((resolve) => {
		const onAbort = () => {
			clearTimeout(timer)
			resolve(false)
		}
		const timer = setTimeout(() => {
			signal.removeEventListener('abort', onAbort)
			resolve(true)
		}, ms)
		signal.addEventListener('abort', onAbort, { once: true })
	})
}

async function openMacNotificationPanel(
	payload: PanelPayload,
): Promise<NotifyUiSession> {
	const dir = await mkdtemp(join(tmpdir(), 'vox-notify-'))
	const payloadPath = join(dir, 'payload.json')
	const statusPath = join(dir, 'status.txt')
	const scriptPath = join(dir, 'panel.js')

	await Promise.all([
		writeFile(payloadPath, JSON.stringify(payload)),
		writeFile(statusPath, payload.initialStatus),
		writeFile(scriptPath, JXA_PANEL_SCRIPT),
	])

	const proc = Bun.spawn(
		['osascript', '-l', 'JavaScript', scriptPath, payloadPath, statusPath],
		{
			stdin: 'ignore',
			stdout: 'pipe',
			stderr: 'pipe',
		},
	)

	let closed = false
	const cleanup = async () => {
		if (closed) return
		closed = true
		try {
			await writeFile(statusPath, '__CLOSE__')
		} catch {
			// dir may already be removed
		}
		try {
			proc.kill()
		} catch {
			// already exited
		}
		await proc.exited.catch(() => undefined)
		await rm(dir, { recursive: true, force: true }).catch(() => undefined)
	}

	const wait = (async () => {
		const [stdout] = await Promise.all([
			new Response(proc.stdout).text(),
			proc.exited,
		])
		await rm(dir, { recursive: true, force: true }).catch(() => undefined)
		closed = true
		const line = stdout
			.trim()
			.split('\n')
			.find((l) => l.startsWith('{'))
		if (!line) return null
		try {
			const parsed = JSON.parse(line) as { action?: string }
			return parsed.action ? { action: parsed.action } : null
		} catch {
			return null
		}
	})()

	return {
		wait,
		updateStatus: async (status: string) => {
			if (closed) return
			await writeFile(statusPath, status).catch(() => undefined)
		},
		close: cleanup,
	}
}

const JXA_PANEL_SCRIPT = String.raw`ObjC.import('Cocoa')

// macOS 10.11+ NSTextAlignment: Left=0, Center=1, Right=2
// JXA BridgeSupport exposes legacy inverted values (Center=2, Right=1), so use numeric constants directly.
const ALIGN_CENTER = 1
const ALIGN_RIGHT = 2

function writeStdout(str) {
	const data = $(str + '\n').dataUsingEncoding($.NSUTF8StringEncoding)
	$.NSFileHandle.fileHandleWithStandardOutput.writeData(data)
}

function readUtf8(path) {
	const str = $.NSString.stringWithContentsOfFileEncodingError($(path), $.NSUTF8StringEncoding, null)
	return str ? ObjC.unwrap(str) : ''
}

function accentColor(name) {
	switch (name) {
		case 'green':
			return $.NSColor.systemGreenColor
		case 'orange':
			return $.NSColor.systemOrangeColor
		case 'red':
			return $.NSColor.systemRedColor
		case 'purple':
			return $.NSColor.systemPurpleColor
		case 'gray':
			return $.NSColor.systemGrayColor
		default:
			return $.NSColor.systemBlueColor
	}
}

function makeRoundedMask(width, height, radius) {
	const img = $.NSImage.alloc.initWithSize($.NSMakeSize(width, height))
	img.lockFocus
	$.NSColor.blackColor.setFill
	$.NSBezierPath.bezierPathWithRoundedRectXRadiusYRadius(
		$.NSMakeRect(0, 0, width, height),
		radius,
		radius,
	).fill
	img.unlockFocus
	return img
}

function measureButtonWidth(labelText, font) {
	const probe = $.NSTextField.labelWithString($(labelText))
	probe.font = font
	probe.sizeToFit
	const w = Math.ceil(probe.frame.size.width) + 24
	return Math.max(54, Math.min(124, w))
}

function makePillButton(
	title,
	frame,
	normalColor,
	hoverColor,
	activeColor,
	textColor,
	fontWeight,
	tag,
	isOverflow,
	buttonStates,
	onPress,
) {
	const box = $.VoxPillButton.alloc.initWithFrame(frame)
	box.boxType = $.NSBoxCustom
	box.contentViewMargins = $.NSMakeSize(0, 0)
	box.borderWidth = 0
	box.cornerRadius = 7
	box.fillColor = normalColor

	const idx = buttonStates.length
	box.identifier = $(String(idx))
	buttonStates.push({
		box,
		normalColor,
		hoverColor,
		activeColor,
		hovered: false,
		pressed: false,
		isOverflow,
		actionTag: tag,
		onPress,
	})

	const tracking = $.NSTrackingArea.alloc.initWithRectOptionsOwnerUserInfo(
		$.NSMakeRect(0, 0, frame.size.width, frame.size.height),
		$.NSTrackingMouseEnteredAndExited |
			$.NSTrackingActiveAlways |
			$.NSTrackingInVisibleRect,
		box,
		$.NSDictionary.dictionary,
	)
	box.addTrackingArea(tracking)

	if (isOverflow) {
		const dotsImg = $.NSImage.imageWithSystemSymbolNameAccessibilityDescription(
			$('ellipsis'),
			$(''),
		)
		const dotsCfg = $.NSImageSymbolConfiguration.configurationWithPointSizeWeight(
			13,
			$.NSFontWeightSemibold,
		)
		const styledDots = dotsImg.imageWithSymbolConfiguration(dotsCfg)
		styledDots.template = true

		const dotsView = $.NSImageView.alloc.initWithFrame(
			$.NSMakeRect(0, 0, frame.size.width, frame.size.height),
		)
		dotsView.image = styledDots
		dotsView.imageAlignment = $.NSImageAlignCenter
		dotsView.imageScaling = $.NSImageScaleNone
		dotsView.contentTintColor = textColor
		box.addSubview(dotsView)
	} else {
		const font = $.NSFont.systemFontOfSizeWeight(12, fontWeight)
		const label = $.NSTextField.labelWithString($(title))
		label.font = font
		label.textColor = textColor
		label.alignment = ALIGN_CENTER
		label.sizeToFit
		const textH = label.frame.size.height
		label.frame = $.NSMakeRect(
			0,
			Math.round((frame.size.height - textH) / 2),
			frame.size.width,
			textH,
		)
		box.addSubview(label)
	}

	return box
}

function run(argv) {
	const payloadPath = argv[0]
	const statusPath = argv[1]
	const payload = JSON.parse(readUtf8(payloadPath))
	const actions = payload.actions || []

	const app = $.NSApplication.sharedApplication
	app.setActivationPolicy($.NSApplicationActivationPolicyAccessory)

	const width = 380
	const margin = 16
	const padX = 14
	const padTop = 14
	const iconSize = 40
	const btnH = 26
	const btnY = 12
	const bodyGap = 12
	const titleGap = 6
	const titleH = 18
	const textX = padX + iconSize + 12
	const textW = width - textX - padX
	const accent = accentColor(payload.color)

	// Pre-build body label and measure exact wrapped height so long text never overlaps the action bar
	const bodyLabel = $.NSTextField.wrappingLabelWithString($(payload.body || ''))
	bodyLabel.font = $.NSFont.systemFontOfSizeWeight(12.5, $.NSFontWeightRegular)
	bodyLabel.textColor = $.NSColor.secondaryLabelColor
	bodyLabel.maximumNumberOfLines = 6
	bodyLabel.cell.truncatesLastVisibleLine = true
	bodyLabel.preferredMaxLayoutWidth = textW
	const measuredBodyH = Math.ceil(
		bodyLabel.cell.cellSizeForBounds($.NSMakeRect(0, 0, textW, 1000)).height,
	)
	const bodyH = Math.max(20, Math.min(120, measuredBodyH))
	const bodyY = btnY + btnH + bodyGap
	const height = Math.max(114, bodyY + bodyH + titleGap + titleH + padTop)
	const titleY = height - padTop - titleH

	const screen = $.NSScreen.mainScreen
	const visible = screen.visibleFrame
	const x = visible.origin.x + visible.size.width - width - margin
	const y = visible.origin.y + visible.size.height - height - margin

	const styleMask = $.NSWindowStyleMaskBorderless | $.NSWindowStyleMaskNonactivatingPanel
	const panel = $.NSPanel.alloc.initWithContentRectStyleMaskBackingDefer(
		$.NSMakeRect(x, y, width, height),
		styleMask,
		$.NSBackingStoreBuffered,
		false,
	)

	panel.opaque = false
	panel.backgroundColor = $.NSColor.clearColor
	panel.hasShadow = true
	panel.level = $.NSFloatingWindowLevel
	panel.hidesOnDeactivate = false
	panel.collectionBehavior =
		$.NSWindowCollectionBehaviorCanJoinAllSpaces |
		$.NSWindowCollectionBehaviorFullScreenAuxiliary

	const effectView = $.NSVisualEffectView.alloc.initWithFrame($.NSMakeRect(0, 0, width, height))
	effectView.material = $.NSVisualEffectMaterialHUDWindow
	effectView.blendingMode = $.NSVisualEffectBlendingModeBehindWindow
	effectView.state = $.NSVisualEffectStateActive
	effectView.maskImage = makeRoundedMask(width, height, 18)
	effectView.wantsLayer = true
	effectView.layer.cornerRadius = 18
	effectView.layer.masksToBounds = true

	const borderBox = $.NSBox.alloc.initWithFrame($.NSMakeRect(0, 0, width, height))
	borderBox.boxType = $.NSBoxCustom
	borderBox.contentViewMargins = $.NSMakeSize(0, 0)
	borderBox.fillColor = $.NSColor.clearColor
	borderBox.borderColor = $.NSColor.separatorColor.colorWithAlphaComponent(0.22)
	borderBox.borderWidth = 0.5
	borderBox.cornerRadius = 18
	effectView.addSubview(borderBox)

	const badge = $.NSBox.alloc.initWithFrame(
		$.NSMakeRect(padX, height - padTop - iconSize - 2, iconSize, iconSize),
	)
	badge.boxType = $.NSBoxCustom
	badge.contentViewMargins = $.NSMakeSize(0, 0)
	badge.borderWidth = 0
	badge.cornerRadius = 10
	badge.fillColor = accent

	let symImg = $.NSImage.imageWithSystemSymbolNameAccessibilityDescription($(payload.icon || 'speaker.wave.2.fill'), $(''))
	if (!symImg || !symImg.isKindOfClass($.NSImage)) {
		symImg = $.NSImage.imageWithSystemSymbolNameAccessibilityDescription($('speaker.wave.2.fill'), $(''))
	}
	const symCfg = $.NSImageSymbolConfiguration.configurationWithPointSizeWeight(18, $.NSFontWeightSemibold)
	const styledSym = symImg.imageWithSymbolConfiguration(symCfg)
	styledSym.template = true

	const iconView = $.NSImageView.alloc.initWithFrame($.NSMakeRect(0, 0, iconSize, iconSize))
	iconView.image = styledSym
	iconView.imageAlignment = $.NSImageAlignCenter
	iconView.imageScaling = $.NSImageScaleNone
	iconView.contentTintColor = $.NSColor.whiteColor
	badge.addSubview(iconView)
	effectView.addSubview(badge)

	const titleLabel = $.NSTextField.labelWithString($(payload.title || 'vox 语音提醒'))
	titleLabel.frame = $.NSMakeRect(textX, titleY, textW - 86, titleH)
	titleLabel.font = $.NSFont.systemFontOfSizeWeight(13.5, $.NSFontWeightSemibold)
	titleLabel.textColor = $.NSColor.labelColor
	titleLabel.lineBreakMode = $.NSLineBreakByTruncatingTail
	effectView.addSubview(titleLabel)

	const statusLabel = $.NSTextField.labelWithString($(payload.initialStatus || ''))
	statusLabel.frame = $.NSMakeRect(width - padX - 84, titleY + 1, 84, 16)
	statusLabel.font = $.NSFont.monospacedDigitSystemFontOfSizeWeight(11, $.NSFontWeightMedium)
	statusLabel.textColor = $.NSColor.tertiaryLabelColor
	statusLabel.alignment = ALIGN_RIGHT
	effectView.addSubview(statusLabel)

	bodyLabel.frame = $.NSMakeRect(textX, bodyY, textW, bodyH)
	bodyLabel.wantsLayer = true
	bodyLabel.layer.masksToBounds = true
	effectView.addSubview(bodyLabel)

	// Partition actions: <= 3 render directly; > 3 keep first 2 as buttons and fold 3rd..last into menu
	const directRaw = actions.length > 3 ? actions.slice(0, 2) : actions.slice()
	const overflowRaw = actions.length > 3 ? actions.slice(2) : []

	// Place primary action on the far right (macOS convention)
	const directOrdered = [
		...directRaw.filter((a) => !a.primary),
		...directRaw.filter((a) => a.primary),
	]
	const actionByTag = []
	const buttonStates = []
	let overflowMenu = null
	let lastStatus = payload.initialStatus || ''

	function findButtonState(view) {
		const raw = view.identifier
		if (!raw) return null
		const idx = Number(ObjC.unwrap(raw))
		return buttonStates[idx] || null
	}

	function syncButtonColor(state) {
		if (state.pressed) {
			state.box.fillColor = state.activeColor
		} else if (state.hovered) {
			state.box.fillColor = state.hoverColor
		} else {
			state.box.fillColor = state.normalColor
		}
	}

	function triggerAction(idx) {
		const act = actionByTag[idx]
		if (act) {
			writeStdout(JSON.stringify({ action: act.id }))
		}
		app.terminate(null)
	}

	ObjC.registerSubclass({
		name: 'VoxPillButton',
		superclass: 'NSBox',
		methods: {
			'mouseEntered:': {
				types: ['void', ['id']],
				implementation: function () {
					const state = findButtonState(this)
					if (!state) return
					state.hovered = true
					syncButtonColor(state)
					$.NSCursor.pointingHandCursor.set
				},
			},
			'mouseExited:': {
				types: ['void', ['id']],
				implementation: function () {
					const state = findButtonState(this)
					if (!state) return
					state.hovered = false
					state.pressed = false
					syncButtonColor(state)
					$.NSCursor.arrowCursor.set
				},
			},
			'mouseDown:': {
				types: ['void', ['id']],
				implementation: function () {
					const state = findButtonState(this)
					if (!state) return
					state.pressed = true
					syncButtonColor(state)
					if (state.isOverflow && overflowMenu && overflowMenu.numberOfItems > 0) {
						overflowMenu.popUpMenuPositioningItemAtLocationInView(
							overflowMenu.itemAtIndex(0),
							$.NSMakePoint(0, -4),
							this,
						)
						state.pressed = false
						state.hovered = false
						syncButtonColor(state)
					}
				},
			},
			'mouseUp:': {
				types: ['void', ['id']],
				implementation: function () {
					const state = findButtonState(this)
					if (!state || state.isOverflow) return
					const shouldFire = state.pressed && state.hovered
					state.pressed = false
					syncButtonColor(state)
					if (shouldFire) {
						state.onPress()
					}
				},
			},
		},
	})

	ObjC.registerSubclass({
		name: 'VoxNotifyHandler',
		superclass: 'NSObject',
		methods: {
			'onAction:': {
				types: ['void', ['id']],
				implementation: function (sender) {
					triggerAction(Number(sender.tag))
				},
			},
			'onPoll:': {
				types: ['void', ['id']],
				implementation: function () {
					const next = readUtf8(statusPath).trim()
					if (next === '__CLOSE__') {
						app.terminate(null)
						return
					}
					if (next && next !== lastStatus) {
						lastStatus = next
						statusLabel.stringValue = $(next)
					}
				},
			},
		},
	})

	const handler = $.VoxNotifyHandler.alloc.init

	const btnGap = 8
	let cursorX = width - padX

	const primaryHover = accent.blendedColorWithFractionOfColor(0.14, $.NSColor.blackColor) || accent
	const primaryActive = accent.blendedColorWithFractionOfColor(0.28, $.NSColor.blackColor) || accent
	const secondaryNormal = $.NSColor.labelColor.colorWithAlphaComponent(0.08)
	const secondaryHover = $.NSColor.labelColor.colorWithAlphaComponent(0.16)
	const secondaryActive = $.NSColor.labelColor.colorWithAlphaComponent(0.24)

	// Overflow menu button sits on the far right (macOS convention for "More")
	if (overflowRaw.length > 0) {
		overflowMenu = $.NSMenu.alloc.initWithTitle($('More'))
		for (let i = 0; i < overflowRaw.length; i++) {
			const act = overflowRaw[i]
			const tag = actionByTag.length
			actionByTag.push(act)
			const item = $.NSMenuItem.alloc.initWithTitleActionKeyEquivalent($(act.label), 'onAction:', $(''))
			item.target = handler
			item.tag = tag
			overflowMenu.addItem(item)
		}
		const moreW = 30
		cursorX -= moreW
		const moreBox = makePillButton(
			'',
			$.NSMakeRect(cursorX, btnY, moreW, btnH),
			secondaryNormal,
			secondaryHover,
			secondaryActive,
			$.NSColor.labelColor,
			$.NSFontWeightSemibold,
			-1,
			true,
			buttonStates,
			function () {},
		)
		effectView.addSubview(moreBox)
		cursorX -= btnGap
	}

	// Render direct buttons from right to left (primary sits closest to the right edge / overflow button)
	for (let i = directOrdered.length - 1; i >= 0; i--) {
		const act = directOrdered[i]
		const tag = actionByTag.length
		actionByTag.push(act)
		const weight = act.primary ? $.NSFontWeightMedium : $.NSFontWeightRegular
		const font = $.NSFont.systemFontOfSizeWeight(12, weight)
		const w = measureButtonWidth(act.label, font)
		cursorX -= w
		const pill = makePillButton(
			act.label,
			$.NSMakeRect(cursorX, btnY, w, btnH),
			act.primary ? accent : secondaryNormal,
			act.primary ? primaryHover : secondaryHover,
			act.primary ? primaryActive : secondaryActive,
			act.primary ? $.NSColor.whiteColor : $.NSColor.labelColor,
			weight,
			tag,
			false,
			buttonStates,
			function () {
				triggerAction(tag)
			},
		)
		effectView.addSubview(pill)
		cursorX -= btnGap
	}

	panel.contentView = effectView
	panel.invalidateShadow

	$.NSTimer.scheduledTimerWithTimeIntervalTargetSelectorUserInfoRepeats(
		0.2,
		handler,
		'onPoll:',
		null,
		true,
	)

	panel.orderFrontRegardless
	app.run
}
`
