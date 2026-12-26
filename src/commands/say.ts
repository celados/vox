import { fileScheme, ref } from '@celados/argc/ref'
import * as v from 'valibot'

import { say } from '../tts.ts'
import { appCmd } from './shared.ts'

const nonBlank = v.pipe(v.string(), v.regex(/\S/, 'must not be blank'))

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
			text: ref(nonBlank, [fileScheme], {
				description: 'Text to speak, or a text file read verbatim',
			}),
			voice: v.optional(
				v.pipe(
					v.string(),
					v.description(
						'Voice id: Qwen system or flash (*_v3.1), cloned, or Fish 32-char hex; see voice.list and guide.md::7. Omitted: the last used voice, else longanhuan_v3.1',
					),
				),
			),
			lang: v.optional(v.string(), 'auto'),
			instruct: v.optional(
				v.pipe(
					v.string(),
					v.description('Free-text delivery style (Qwen voices only)'),
				),
			),
			speed: v.optional(v.pipe(v.number(), v.gtValue(0)), 1),
			output: v.optional(v.string()),
			noCache: v.optional(v.boolean(), false),
		}),
	},
	async ({ input, ctx, io }) => await say(ctx.app, input, io),
)
