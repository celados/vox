---
type: Reference
title: vox notification scenes
description: Project and global scene configuration, actions, overflow menus, and hooks for vox notify.
---

# Notification Scenes (`notify.*`)

`vox notify.trigger` combines TTS playback with a non-activating macOS floating card. Styling, repeat cadence, confirmation sound, and interactive actions are packaged into named **scenes**.

## Layered configuration

Config files merge in order (later layers override earlier ones):

1. Built-in scenes: `info` (default), `success`, `warn`, `urgent`
2. Global config: `~/.vox/vox.config.ts` (or `$VOX_CONFIG`)
3. Project config: nearest `.agents/vox.config.ts` or `vox.config.ts` walking upward from `cwd` to the git root
4. Single-call overrides: `--title`, `--repeat`, `--interval`, `--linger`, `--voice`, `--lang`, `--instruct`, `--speed`, `--noCache`, `--detach`, and `onPress` in the input object

## Defining scenes in `vox.config.ts`

```ts
export default {
	scenes: {
		'pr-completed': {
			extends: 'success',
			title: 'PR 已提交',
			description: 'PR 创建或推送完成后的轻提醒',
			repeat: 1,
			linger: 8,
		},
		'preview-feedback': {
			extends: 'info',
			title: '本地预览已就绪',
			description: '本地服务启动后邀请用户查看',
			repeat: 2,
			interval: 20,
			linger: 15,
			actions: {
				open: {
					label: '去看看',
					primary: true,
					sound: 'Glass',
					onPress: 'open http://localhost:3000',
				},
				ok: { label: '已收到' },
				later: { label: '稍后', sound: false },
				mute: {
					label: '不再提醒',
					onPress: async (ctx) => {
						// TypeScript callback receives { action, label, scene, title, text, plays }
						console.error(`muted ${ctx.scene}`)
					},
				},
			},
		},
	},
}
```

## Runtime behavior

- **Actions & overflow**: 1–3 actions render as direct buttons (primary on the right). More than 3 actions render the first 2 as buttons and fold the 3rd through last into a native `··· ▾` menu.
- **Confirmation sound**: Pressing an action with `sound` (primary actions inherit the scene's `sound`, e.g. `Glass`, `Pop`, `Hero`; set `false` to mute) cuts off speech playback immediately and plays the sound effect.
- **Auto-dismiss (`linger`)**: After the final playback completes, the card stays visible for `linger` seconds before closing with `action: timeout`.
- **Back to thread (`open-thread`)**: When the agent runs inside T3 Code, every card gets an extra secondary action `回到会话` that opens the calling thread (`t3code://threads/<environmentId>/<threadId>`). A press returns `action: open-thread`; treat it like an acknowledgement. Outside T3, or when a scene defines its own `open-thread`, nothing is added.
- **Replacement**: Triggering a new notification sends `SIGUSR1` to any active notification; the previous one stops audio, closes its card without running hooks, and returns `action: replaced`.
- **Shell hook env**: String `onPress` hooks run with stdout ignored and receive `VOX_NOTIFY_ACTION`, `VOX_NOTIFY_LABEL`, `VOX_NOTIFY_SCENE`, and `VOX_NOTIFY_PLAYS`.
