import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import * as v from 'valibot'

import type { AppConfig } from '../config.ts'

import { voxError } from '../cli-error.ts'
import { render } from '../export.ts'
import { expandHome } from '../paths.ts'
import { loadRun, newStore, resolveSid } from '../run-store.ts'
import { loadIdentifiedRun } from '../speakers.ts'
import { appCmd } from './shared.ts'

export default appCmd.command(
	{
		description:
			'Render a stored run as srt, vtt, md, txt, or json. stdout is the document unless output is set',
		positional: ['sid'],
		input: v.object({
			sid: v.pipe(v.string(), v.minLength(1)),
			format: v.picklist(['srt', 'vtt', 'md', 'txt', 'json']),
			output: v.optional(v.string()),
		}),
	},
	async ({ input, ctx }) => await exportRun(ctx.app, input),
)

async function exportRun(
	app: AppConfig,
	input: {
		sid: string
		format: 'srt' | 'vtt' | 'md' | 'txt' | 'json'
		output?: string
	},
): Promise<unknown> {
	const store = newStore(app.dir)
	const sid = await resolveSid(store, input.sid)
	let rec
	try {
		rec = await loadRun(store, sid)
	} catch (error) {
		throw voxError(
			'SESSION_NOT_FOUND',
			`run ${sid} has no stored result: ${error instanceof Error ? error.message : String(error)}`,
		)
	}
	const rendered = render(await loadIdentifiedRun(app.dir, rec), input.format)
	if (input.output) {
		const dest = resolve(expandHome(input.output))
		try {
			await writeFile(dest, rendered)
		} catch (error) {
			throw voxError(
				'IO_ERROR',
				`cannot write ${dest}: ${error instanceof Error ? error.message : String(error)}`,
			)
		}
		return { written: input.output, format: input.format, sid }
	}
	return rendered
}
