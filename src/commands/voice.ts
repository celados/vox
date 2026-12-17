import { group } from '@celados/argc'
import * as v from 'valibot'

import { listVoices, recordVoice, removeVoice } from '../tts.ts'
import { appCmd } from './shared.ts'

export default group(
	{
		description:
			'List system (*_v3.1 flash, Fish 32-char hex) and cloned voices; voice ids: guide.md §Speaking',
	},
	{
		list: appCmd.command(
			{
				description: 'List system and cloned voices',
				input: v.object({}),
			},
			async ({ ctx, io }) => await listVoices(ctx.app, io),
		),
		record: appCmd.command(
			{
				visibility: 'fold',
				description:
					'Enroll a cloned voice from a file, or record from the mic on a TTY',
				input: v.object({
					name: v.optional(
						v.pipe(
							v.string(),
							v.regex(/^[A-Za-z0-9]{1,10}$/, 'must be 1-10 letters or digits'),
							v.description(
								'Voice name, 1-10 letters or digits. Omitted: a generated one',
							),
						),
					),
					file: v.optional(v.string()),
					lang: v.optional(v.string()),
					duration: v.optional(
						v.pipe(v.number(), v.integer(), v.minValue(1)),
						15,
					),
				}),
			},
			async ({ input, ctx, io }) => await recordVoice(ctx.app, input, io),
		),
		remove: appCmd.command(
			{
				visibility: 'fold',
				description: 'Delete a cloned voice by id',
				positional: ['voiceId'],
				input: v.object({
					voiceId: v.pipe(v.string(), v.minLength(1)),
				}),
			},
			async ({ input, ctx, io }) =>
				await removeVoice(ctx.app, input.voiceId, io),
		),
	},
)
