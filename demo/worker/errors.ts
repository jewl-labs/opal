import { Data } from 'effect'
import type { ApiErrorCode, ApiErrorResponse } from '../src/shared/opal'

export class BadRequestError extends Data.TaggedError('BadRequestError')<{
	readonly message: string
	readonly status?: number
}> {}

export class ForbiddenRpcMethodError extends Data.TaggedError('ForbiddenRpcMethodError')<{
	readonly message: string
}> {}

export class RateLimitedError extends Data.TaggedError('RateLimitedError')<{
	readonly message: string
	readonly retryAfterSeconds: number
	readonly scope: 'ip' | 'global'
}> {}

export class TurnstileFailedError extends Data.TaggedError('TurnstileFailedError')<{
	readonly message: string
	readonly status?: number
}> {}

export class CreatorTokenInvalidError extends Data.TaggedError('CreatorTokenInvalidError')<{
	readonly message: string
}> {}

export class InsufficientSponsorBalanceError extends Data.TaggedError('InsufficientSponsorBalanceError')<{
	readonly message: string
}> {}

export class SponsorUnavailableError extends Data.TaggedError('SponsorUnavailableError')<{
	readonly message: string
}> {}

export class NotReviewerError extends Data.TaggedError('NotReviewerError')<{
	readonly message: string
}> {}

export class NotAttesterError extends Data.TaggedError('NotAttesterError')<{
	readonly message: string
}> {}

export class ArweaveUploadFailedError extends Data.TaggedError('ArweaveUploadFailedError')<{
	readonly message: string
}> {}

export class GatewayUnavailableError extends Data.TaggedError('GatewayUnavailableError')<{
	readonly message: string
}> {}

export class SpecificationInvalidError extends Data.TaggedError('SpecificationInvalidError')<{
	readonly message: string
	readonly status?: number
}> {}

export class OpalProgramError extends Data.TaggedError('OpalProgramError')<{
	readonly message: string
}> {}

export class InternalWorkerError extends Data.TaggedError('InternalWorkerError')<{
	readonly message: string
	readonly status?: number
}> {}

export class AskTimeInPastError extends Data.TaggedError('AskTimeInPastError')<{
	readonly message: string
}> {}

export class ConfirmationTimeoutError extends Data.TaggedError('ConfirmationTimeoutError')<{
	readonly message: string
}> {}

export type WorkerError =
	| BadRequestError
	| ForbiddenRpcMethodError
	| RateLimitedError
	| TurnstileFailedError
	| CreatorTokenInvalidError
	| InsufficientSponsorBalanceError
	| SponsorUnavailableError
	| NotReviewerError
	| NotAttesterError
	| ArweaveUploadFailedError
	| GatewayUnavailableError
	| SpecificationInvalidError
	| OpalProgramError
	| InternalWorkerError
	| AskTimeInPastError
	| ConfirmationTimeoutError

export const jsonResponse = (data: unknown, status = 200, headers?: HeadersInit): Response =>
	new Response(JSON.stringify(data), {
		status,
		headers: {
			'content-type': 'application/json; charset=utf-8',
			'cache-control': 'no-store',
			...headers,
		},
	})

const buildErrorResponse = (
	code: ApiErrorCode,
	status: number,
	message: string,
	retryAfterSeconds?: number,
): Response => {
	const body: ApiErrorResponse = {
		error: retryAfterSeconds !== undefined ? { code, message, retryAfterSeconds } : { code, message },
	}
	const headers = retryAfterSeconds !== undefined ? { 'Retry-After': String(retryAfterSeconds) } : undefined
	return jsonResponse(body, status, headers)
}

export const workerErrorToResponse = (error: WorkerError): Response => {
	switch (error._tag) {
		case 'BadRequestError':
			return buildErrorResponse('BAD_REQUEST', error.status ?? 400, error.message)
		case 'ForbiddenRpcMethodError':
			return buildErrorResponse('FORBIDDEN_RPC_METHOD', 403, error.message)
		case 'RateLimitedError':
			return buildErrorResponse('RATE_LIMITED', 429, error.message, error.retryAfterSeconds)
		case 'TurnstileFailedError':
			return buildErrorResponse('TURNSTILE_FAILED', error.status ?? 403, error.message)
		case 'CreatorTokenInvalidError':
			return buildErrorResponse('CREATOR_TOKEN_INVALID', 403, error.message)
		case 'InsufficientSponsorBalanceError':
			return buildErrorResponse('INSUFFICIENT_SPONSOR_BALANCE', 503, error.message)
		case 'SponsorUnavailableError':
			return buildErrorResponse('SPONSOR_UNAVAILABLE', 503, error.message)
		case 'NotReviewerError':
			return buildErrorResponse('NOT_REVIEWER', 403, error.message)
		case 'NotAttesterError':
			return buildErrorResponse('NOT_ATTESTER', 403, error.message)
		case 'ArweaveUploadFailedError':
			return buildErrorResponse('ARWEAVE_UPLOAD_FAILED', 502, error.message)
		case 'GatewayUnavailableError':
			return buildErrorResponse('GATEWAY_UNAVAILABLE', 502, error.message)
		case 'SpecificationInvalidError':
			return buildErrorResponse('SPECIFICATION_INVALID', error.status ?? 400, error.message)
		case 'OpalProgramError':
		case 'AskTimeInPastError':
			return buildErrorResponse('OPAL_ERROR', 400, error.message)
		case 'InternalWorkerError':
			return buildErrorResponse('INTERNAL_ERROR', error.status ?? 500, error.message)
		case 'ConfirmationTimeoutError':
			return buildErrorResponse('INTERNAL_ERROR', 504, error.message)
		default: {
			const exhaustive: never = error
			return exhaustive
		}
	}
}
