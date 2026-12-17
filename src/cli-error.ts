import { type ArgcError, domainError, inputError } from '@celados/argc'

type VoxErrorCode =
	| 'SPEAKER_NOT_FOUND'
	| 'SPEAKER_RUNTIME_UNAVAILABLE'
	| 'SPEAKER_LABELS_MISSING'
	| 'AUDIO_TOO_LARGE'
	| 'AUDIO_UNSUPPORTED'
	| 'VOCAB_NOT_FOUND'
	| 'VOCAB_QUOTA_EXCEEDED'
	| 'VOCAB_MODEL_MISMATCH'
	| 'VOCAB_INDEX_CORRUPT'
	| 'SESSION_NOT_FOUND'
	| 'SESSION_AMBIGUOUS'
	| 'API_ERROR'
	| 'CONFIG_ERROR'
	| 'KEY_UNAVAILABLE'
	| 'INVALID_USAGE'
	| 'ENV_UNAVAILABLE'
	| 'SPEAKER_EXISTS'
	| 'IO_ERROR'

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
 * `INVALID_USAGE` is the caller's input (exit 64, stdout, raised before any
 * side effect); everything else is environment or stored state (exit 1, stderr).
 */
export function mapVoxError(error: unknown): ArgcError | undefined {
	if (!(error instanceof VoxError)) return undefined
	const fields = error.hint === undefined ? {} : { hint: error.hint }
	return error.code === 'INVALID_USAGE'
		? inputError(error.code, error.message, fields)
		: domainError(error.code, error.message, fields)
}
