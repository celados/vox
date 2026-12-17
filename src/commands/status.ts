import type { RuntimeIO } from '@celados/argc'

import * as v from 'valibot'

import type { AppConfig } from '../config.ts'

import { probeKey, providers } from '../auth.ts'
import { summarizeCatalog } from '../models.ts'
import { appCmd } from './shared.ts'

export default appCmd.command(
	{
		description:
			'Preflight: provider key availability (env, then vault) and active model catalog. Never prints key material',
		input: v.object({}),
	},
	async ({ ctx, io }) => await providerStatus(ctx.app, io),
)

async function providerStatus(
	app: AppConfig,
	io: RuntimeIO,
): Promise<Record<string, unknown>> {
	const entries = await Promise.all(
		(Object.keys(providers) as Array<keyof typeof providers>).map(
			async (provider) => {
				const probe = await probeKey(io, provider)
				return [
					provider,
					probe.available
						? { available: true }
						: { available: false, tried: probe.tried },
				] as const
			},
		),
	)
	return {
		...Object.fromEntries(entries),
		config: summarizeCatalog(app.catalog),
	}
}
