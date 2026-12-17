import { fileScheme, ref } from '@celados/argc/ref'
import * as v from 'valibot'

import { say } from '../tts.ts'
import { appCmd } from './shared.ts'

export default appCmd.command(
	{
		description:
			'Speak text once or export WAV audio. For alerting or prompting the user, use notify.trigger instead',
		stdin: 'text',
		examples: [
			"vox say --voice longanhuan_v3.1 --text - <<'EOF'\nFirst line.\nSlow and clear.\nEOF",
			"vox say \"{ text: { ref: 'file:script.txt' }, voice: 'longanhuan_v3.1' }\"",
		],
		input: v.object({
			text: ref(v.pipe(v.string(), v.minLength(1)), [fileScheme], {
				description: 'Text to speak, or a text file read verbatim',
			}),
			voice: v.optional(
				v.pipe(
					v.string(),
					v.description(
						'System, flash (*_v3.1) or cloned voice id; see voice.list. Omitted: the last used voice, else longanhuan_v3.1',
					),
				),
			),
			lang: v.optional(v.string(), 'auto'),
			instruct: v.optional(
				v.pipe(
					v.string(),
					v.description('Free-text delivery style, honored by every voice'),
				),
			),
			speed: v.optional(v.number(), 1),
			output: v.optional(v.string()),
			noCache: v.optional(v.boolean(), false),
		}),
	},
	async ({ input, ctx, io }) => await say(ctx.app, input, io),
)
