import * as v from 'valibot'

import { hear } from '../hear.ts'
import { appCmd, sttProfileField } from './shared.ts'

export default appCmd.command(
	{
		description:
			'Transcribe audio into a cached run and Markdown file, optionally identify enrolled speakers',
		positional: ['file'],
		input: v.object({
			file: v.pipe(v.string(), v.minLength(1)),
			model: sttProfileField,
			vocab: v.optional(v.string()),
			lang: v.optional(
				v.pipe(
					v.array(v.string()),
					v.description(
						'Language hints, e.g. --lang zh --lang en or lang: ["zh"] (known-language audio)',
					),
				),
			),
			speakers: v.optional(v.boolean(), false),
			identify: v.optional(v.boolean(), false),
			speakerIds: v.optional(v.pipe(v.array(v.string()), v.minLength(1))),
			output: v.optional(v.string()),
			refresh: v.optional(v.boolean(), false),
		}),
	},
	async ({ input, ctx, io }) => await hear(ctx.app, input, io),
)
