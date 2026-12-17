import { group } from '@celados/argc'
import * as v from 'valibot'

import type { AppConfig } from '../config.ts'

import { voxError } from '../cli-error.ts'
import {
	listRuns,
	newStore,
	removeAllRuns,
	removeRun,
	resolveSid,
} from '../run-store.ts'
import { appCmd } from './shared.ts'

export default group(
	{ description: 'Inspect and delete stored transcription runs' },
	{
		list: appCmd.command(
			{
				description:
					'List run records, newest first. No transcript — use export for content',
				input: v.object({
					file: v.optional(v.string()),
					limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0)), 20),
				}),
			},
			async ({ input, ctx }) =>
				await listRuns(
					newStore(ctx.app.dir),
					input.file ?? '',
					input.limit ?? 20,
				),
		),
		remove: appCmd.command(
			{
				description:
					'Delete one run by unique sid prefix, or every run with all',
				positional: ['sid'],
				input: v.object({
					sid: v.optional(v.string()),
					all: v.optional(v.boolean(), false),
				}),
			},
			async ({ input, ctx }) =>
				await sessionRemove(ctx.app, input.sid, input.all ?? false),
		),
	},
)

async function sessionRemove(
	app: AppConfig,
	sid: string | undefined,
	all: boolean,
): Promise<Record<string, unknown>> {
	const store = newStore(app.dir)
	if (all && sid) {
		throw voxError(
			'INVALID_USAGE',
			'--all cannot be combined with a run id',
			`vox session.remove --sid ${sid}  ·  vox session.remove --all`,
		)
	}
	if (all) {
		await removeAllRuns(store)
		return { removed: 'all' }
	}
	if (!sid) {
		throw voxError(
			'INVALID_USAGE',
			'no run id given',
			'vox session.remove --sid <sid>  ·  vox session.remove --all',
		)
	}
	const resolved = await resolveSid(store, sid)
	await removeRun(store, resolved)
	return { removed: resolved }
}
