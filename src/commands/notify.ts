import { group } from '@celados/argc'
import * as v from 'valibot'

import { listNotifyScenes, notifyTrigger } from '../notify.ts'
import { appCmd } from './shared.ts'

export default group(
	{
		description:
			'Alert or prompt the user with voice playback and an interactive macOS card (preferred over say for notifications)',
	},
	{
		list: appCmd.command(
			{
				description:
					'List available notification scenes (built-in, global, and project vox.config.ts)',
				input: v.object({}),
			},
			({ ctx }) => listNotifyScenes(ctx.app),
		),
		trigger: appCmd.command(
			{
				description:
					'Preferred way to notify or prompt the user: speaks aloud, shows a macOS card for a scene, and returns the pressed action',
				positional: ['text'],
				examples: [
					'vox notify.trigger "PR 已经提交了" --scene success',
					"vox notify.trigger \"{ text: 'localhost:3000 已启动', scene: 'info', onPress: { complete: 'open http://localhost:3000' } }\"",
				],
				input: v.object({
					text: v.pipe(
						v.string(),
						v.regex(/\S/, 'must not be blank'),
						v.description(
							'Notification message spoken aloud and shown on the card',
						),
					),
					scene: v.optional(
						v.pipe(
							v.string(),
							v.description(
								'Scene id from vox notify.list (built-ins: info, success, warn, urgent)',
							),
						),
					),
					title: v.optional(
						v.pipe(v.string(), v.description('Override card title')),
					),
					repeat: v.optional(
						v.pipe(
							v.number(),
							v.integer(),
							v.minValue(1),
							v.description('Override maximum voice playbacks'),
						),
					),
					interval: v.optional(
						v.pipe(
							v.number(),
							v.minValue(0),
							v.description('Override seconds between repeated playbacks'),
						),
					),
					linger: v.optional(
						v.pipe(
							v.number(),
							v.minValue(0),
							v.description(
								'Override seconds the card remains visible after the final playback',
							),
						),
					),
					voice: v.optional(v.string()),
					lang: v.optional(v.string()),
					instruct: v.optional(v.string()),
					speed: v.optional(v.pipe(v.number(), v.gtValue(0))),
					noCache: v.optional(v.boolean(), false),
					detach: v.optional(
						v.pipe(
							v.boolean(),
							v.description(
								'Return immediately and run playback, UI, and hooks in the background',
							),
						),
						false,
					),
					onPress: v.optional(
						v.pipe(
							v.record(v.string(), v.string()),
							v.description(
								'Map of action id to shell command hook overriding the scene action onPress',
							),
						),
					),
				}),
			},
			async ({ input, ctx, io }) => await notifyTrigger(ctx.app, input, io),
		),
	},
)
