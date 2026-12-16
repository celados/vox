import { ArgcError, type RefAttempt, type RuntimeIO } from '@celados/argc'

import { voxError } from './cli-error.ts'

/**
 * Provider keys are resolved on demand through argc's runtime resolver session
 * (`io.resolve(..., { secret: true })`): environment variable first (CI,
 * one-off overrides), then the celados-agent vault item via latch. Keys are
 * never command arguments; runtime resolvers are registered once at
 * `createCli` / `createClient`.
 */
export const providers = {
	dashscope: {
		label: 'DashScope API key',
		description:
			'Alibaba Model Studio (DashScope) API key — ASR fun/qwen, TTS, voices, vocab',
		default: [
			'env:DASHSCOPE_API_KEY',
			'latch://7c38804e-df94-444c-8897-efcde8a77339#凭据',
		],
	},
	mimo: {
		label: 'MiMo API key',
		description: 'Xiaomi MiMo API key — ASR model mimo',
		default: [
			'env:MIMO_API_KEY',
			'latch://52f369e9-e50d-4e49-89e7-a8901c944f41#api key',
		],
	},
	fish: {
		label: 'Fish Audio API key',
		description:
			'Fish Audio API key — TTS model s3-pro (community & cloned voices)',
		default: [
			'env:FISH_API_KEY',
			'latch://f64cf2c2-647b-4aa7-a567-be13764d97a3#api_key',
		],
	},
} as const
type Provider = keyof typeof providers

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

/** Resolve an arbitrary secret ref chain (env:/latch://) via argc's session; misses throw `key_unavailable`. */
export async function resolveSecretRefs(
	io: RuntimeIO,
	refs: readonly string[],
): Promise<string> {
	try {
		const raw = await io.resolve([...refs], { secret: true })
		const trimmed = raw.trim()
		if (!trimmed) {
			throw voxError(
				'key_unavailable',
				`secret reference resolved to an empty value (${refs.join(' → ')})`,
			)
		}
		return trimmed
	} catch (error) {
		if (
			error instanceof ArgcError &&
			error.envelope.error === 'REF_UNAVAILABLE'
		) {
			const tried = (error.envelope.tried as RefAttempt[] | undefined) ?? []
			throw voxError('key_unavailable', formatTried(tried))
		}
		throw error
	}
}

/** Resolve the provider's default chain; a miss is `key_unavailable`. */
export async function requireKey(
	io: RuntimeIO,
	provider: Provider,
): Promise<string> {
	const probe = await probeKey(io, provider)
	if (probe.available) return probe.value
	throw voxError(
		'key_unavailable',
		`${providers[provider].label}: ${probe.tried}`,
		'vox status shows every provider',
	)
}
