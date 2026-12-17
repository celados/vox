import { defineBase } from '@celados/argc'
import { toStandardJsonSchema } from '@valibot/to-json-schema'
import * as v from 'valibot'

import { mapVoxError } from '../cli-error.ts'
import { loadConfig } from '../config.ts'

// Builders every command group shares. Each group module loads on first use
// (src/index.ts), so this file stays free of provider and audio code.

const base = defineBase({
	jsonSchema: toStandardJsonSchema,
	mapError: mapVoxError,
})

/** Commands that read `~/.vox` config (catalog, state, scenes). */
export const appCmd = base.provide(async () => ({
	app: await loadConfig(),
}))

export const sttProfileField = v.optional(
	v.pipe(
		v.string(),
		v.description(
			'Configured STT profile id (built-ins: fun, qwen, mimo; see vox status)',
		),
	),
)

export const speakerId = v.pipe(
	v.string(),
	v.regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/),
)
