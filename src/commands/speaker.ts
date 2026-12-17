import { group } from '@celados/argc'
import * as v from 'valibot'

import {
	configureSpeakers,
	enrollSpeaker,
	identifyRun,
	listSpeakers,
	removeSpeaker,
} from '../speakers.ts'
import { appCmd, speakerId } from './shared.ts'

const nonBlank = v.pipe(v.string(), v.regex(/\S/, 'must not be blank'))
const seconds = v.pipe(v.number(), v.minValue(0))
const ratio = v.pipe(v.number(), v.minValue(0), v.maxValue(1))

export default group(
	{
		description:
			'Enroll and identify speakers locally on Apple Silicon with MLX',
		visibility: 'fold',
	},
	{
		enroll: appCmd.command(
			{
				description:
					'Enroll a named speaker from 3–30 seconds of clean solo audio',
				input: v.object({
					id: speakerId,
					name: nonBlank,
					file: v.pipe(v.string(), v.minLength(1)),
					start: v.optional(seconds, 0),
					end: v.optional(seconds),
					replace: v.optional(v.boolean(), false),
				}),
			},
			async ({ input, ctx }) => await enrollSpeaker(ctx.app.dir, input),
		),
		list: appCmd.command(
			{
				description: 'List enrolled speaker IDs, names and matching settings',
				input: v.object({}),
			},
			async ({ ctx }) => await listSpeakers(ctx.app.dir),
		),
		remove: appCmd.command(
			{
				description: 'Remove an enrolled speaker by ID',
				positional: ['id'],
				input: v.object({ id: speakerId }),
			},
			async ({ input, ctx }) => await removeSpeaker(ctx.app.dir, input.id),
		),
		config: appCmd.command(
			{
				description:
					'Read or update cosine threshold and minimum candidate margin',
				input: v.object({
					threshold: v.optional(ratio),
					margin: v.optional(ratio),
				}),
			},
			async ({ input, ctx }) => await configureSpeakers(ctx.app.dir, input),
		),
		identify: appCmd.command(
			{
				description:
					'Identify speakers in a stored run without uploading or repeating ASR',
				positional: ['sid'],
				input: v.object({
					sid: v.pipe(v.string(), v.minLength(1)),
					speakerIds: v.optional(v.pipe(v.array(speakerId), v.minLength(1))),
					output: v.optional(v.string()),
				}),
			},
			async ({ input, ctx }) => await identifyRun(ctx.app.dir, input),
		),
	},
)
