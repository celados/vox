import { ArgcError, type RefAttempt, type RuntimeIO } from '@celados/argc'
import { bwScheme } from '@celados/argc-latch/scheme'
import { envScheme, secret } from '@celados/argc/ref'
import * as v from 'valibot'

import { voxError } from './cli-error.ts'

/**
 * Provider keys are synchronous `secret()` input fields (argc 13).
 * Callers pass a literal (stdin/@file) or `{ ref: 'env:…' | 'bw://…' }`;
 * omitted, the default chain runs: env var first (CI, one-off overrides),
 * then the celados-agent vault item. Runtime resolvers are registered once
 * at `createCli` / `createClient`.
 */
const schemes = [envScheme, bwScheme] as const
const key = v.pipe(v.string(), v.trim(), v.minLength(1))

export const providers = {
	dashscope: {
		label: 'DashScope API key',
		description:
			'Alibaba Model Studio (DashScope) API key — ASR fun/qwen, TTS, voices, vocab',
		default: [
			'env:DASHSCOPE_API_KEY',
			'bw://7c38804e-df94-444c-8897-efcde8a77339/凭据',
		],
	},
	mimo: {
		label: 'MiMo API key',
		description: 'Xiaomi MiMo API key — ASR model mimo',
		default: [
			'env:MIMO_API_KEY',
			'bw://52f369e9-e50d-4e49-89e7-a8901c944f41/api key',
		],
	},
} as const
type Provider = keyof typeof providers

const chains = (keys: readonly Provider[]) =>
	keys
		.map((name) => `${name} ${providers[name].default.join(' → ')}`)
		.join('; ')

/**
 * Both key fields are named once via `toJsonSchema(..., { definitions })`:
 * `@schema` declares `type DashScopeKey` / `type ProviderKey` with grammar
 * and default chain one time, and each command shows `apiKey?: DashScopeKey | ProviderKey`.
 */
const DashScopeKey = secret(key, schemes, {
	description: providers.dashscope.description,
	default: providers.dashscope.default,
})
const ProviderKey = secret(key, schemes, {
	description: `Key for the provider the command calls (DashScope; MiMo for hear model mimo). Omitted → read only when a provider is actually called — stored runs and cached audio need none: ${chains(['dashscope', 'mimo'])}`,
})

export const authDefinitions = { DashScopeKey, ProviderKey }

/** Commands that always call DashScope: the key resolves during validation. */
export const dashscopeAuth = { apiKey: DashScopeKey }

/**
 * Commands that may not need a key (stored run, cached audio, keyless listing)
 * take an optional override and resolve the default chain only when a provider
 * is actually called — a stored replay stays offline and never waits on the vault.
 */
export const lazyAuth = { apiKey: v.optional(ProviderKey) }

type KeyProbe =
	| { available: true; value: string }
	| { available: false; tried: string }

function formatTried(tried: readonly RefAttempt[]): string {
	return tried
		.map((attempt) => {
			const reason =
				attempt.code && !attempt.reason.includes(attempt.code)
					? `${attempt.code}: ${attempt.reason}`
					: attempt.reason
			return `${attempt.ref} (${reason})${attempt.hint ? ` — ${attempt.hint}` : ''}`
		})
		.join('; ')
}

/** Redact a resolved secret (raw or trimmed) from diagnostic/error strings. */
export function redactSecret(text: string, value: string): string {
	let out = text
	const trimmed = value.trim()
	if (value.length > 0) out = out.replaceAll(value, '[REDACTED]')
	if (trimmed.length > 0 && trimmed !== value)
		out = out.replaceAll(trimmed, '[REDACTED]')
	return out
}

/** Try one provider's default chain via the active argc session. Never returns key material on failure. */
export async function probeKey(
	io: RuntimeIO,
	provider: Provider,
): Promise<KeyProbe> {
	try {
		const raw = await io.resolve(providers[provider].default, { secret: true })
		const trimmed = raw.trim()
		if (!trimmed) {
			return {
				available: false,
				tried: `${providers[provider].label} resolved to an empty value`,
			}
		}
		return { available: true, value: trimmed }
	} catch (error) {
		if (
			error instanceof ArgcError &&
			error.envelope.error === 'REF_UNAVAILABLE'
		) {
			const tried = (error.envelope.tried as RefAttempt[] | undefined) ?? []
			return { available: false, tried: formatTried(tried) }
		}
		throw error
	}
}

/** The caller's key, else the provider's default chain; a miss is `key_unavailable`. */
export async function requireKey(
	io: RuntimeIO,
	provider: Provider,
	given: string | undefined,
): Promise<string> {
	if (given !== undefined) return given
	const probe = await probeKey(io, provider)
	if (probe.available) return probe.value
	throw voxError(
		'key_unavailable',
		`${providers[provider].label}: ${probe.tried}`,
		"vox status shows every provider; or pass apiKey: { ref: 'env:NAME' }",
	)
}
