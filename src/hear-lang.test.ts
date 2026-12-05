import type * as v from 'valibot'

import { createCli, defineBase, defineRouter } from '@celados/argc'
import { toJsonSchema } from '@valibot/to-json-schema'
import { expect, test } from 'bun:test'

import { router } from './router.ts'

function createHearSpy(onLang: (lang: unknown) => void) {
	const spec = router.hear['~argc']
	const base = defineBase({
		jsonSchema: (schema) =>
			toJsonSchema(schema as v.GenericSchema, { errorMode: 'ignore' }),
	})
	return createCli(
		defineRouter({
			hear: base.command(
				{
					input: spec.input as v.GenericSchema,
				},
				({ input }) => {
					onLang((input as { lang?: unknown }).lang)
				},
			),
		}),
		{ name: 'vox', version: 'test' },
	)
}

test('repeated --lang accumulates instead of keeping the last value', async () => {
	let lang: unknown
	const app = createHearSpy((value) => {
		lang = value
	})
	const exitCode = await app.run([
		'hear',
		'--file',
		'x.wav',
		'--lang',
		'zh',
		'--lang',
		'en',
	])
	expect(exitCode).toBe(0)
	expect(lang).toEqual(['zh', 'en'])
})

test('a single --lang becomes a one-element array', async () => {
	let lang: unknown
	const app = createHearSpy((value) => {
		lang = value
	})
	const exitCode = await app.run(['hear', '--file', 'x.wav', '--lang', 'zh'])
	expect(exitCode).toBe(0)
	expect(lang).toEqual(['zh'])
})
