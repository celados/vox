import { group } from '@celados/argc'
import * as v from 'valibot'

import { cacheClear, cacheStatus } from '../tts.ts'
import { appCmd } from './shared.ts'

export default group(
	{
		description: 'TTS audio cache (legacy; not content-addressed runs)',
		visibility: 'fold',
	},
	{
		status: appCmd.command(
			{
				description: 'Show cache path, file count, and bytes',
				input: v.object({}),
			},
			async ({ ctx }) => await cacheStatus(ctx.app),
		),
		clear: appCmd.command(
			{
				description: 'Delete cached TTS audio',
				input: v.object({}),
			},
			async ({ ctx }) => await cacheClear(ctx.app),
		),
	},
)
