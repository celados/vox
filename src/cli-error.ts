import { type ArgcError, domainError } from '@celados/argc'

type VoxErrorCode =
	| 'speaker_not_found'
	| 'speaker_runtime_unavailable'
	| 'speaker_labels_missing'
	| 'audio_too_large'
	| 'audio_unsupported'
	| 'vocab_not_found'
	| 'vocab_quota_exceeded'
	| 'vocab_model_mismatch'
	| 'vocab_index_corrupt'
	| 'session_not_found'
	| 'session_ambiguous'
	| 'api_error'
	| 'config_error'
	| 'key_unavailable'
	| 'invalid_usage'
	| 'io_error'

export class VoxError extends Error {
	readonly code: VoxErrorCode
	readonly hint?: string

	constructor(code: VoxErrorCode, message: string, hint?: string) {
		super(message)
		this.name = code
		this.code = code
		this.hint = hint
	}

	withHint(hint: string): VoxError {
		return new VoxError(this.code, this.message, hint)
	}
}

export function voxError(
	code: VoxErrorCode,
	message: string,
	hint?: string,
): VoxError {
	return new VoxError(code, message, hint)
}

/**
 * argc renders unrecognized throws as RUNTIME_ERROR and buries the domain code
 * in prose. Map VoxError at the router boundary so agents can match `code`.
 */
export function mapVoxError(error: unknown): ArgcError | undefined {
	if (!(error instanceof VoxError)) return undefined
	return domainError(
		error.code,
		error.message,
		error.hint === undefined ? {} : { hint: error.hint },
	)
}
