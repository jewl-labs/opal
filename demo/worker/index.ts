import { Cause, Effect, type Layer } from 'effect'
import type { z } from 'zod'
import {
	ARWEAVE_TX_ID_REGEX,
	attestRequestSchema,
	createQuestionRequestSchema,
	overruleRequestSchema,
	questionActionRequestSchema,
	requestAttemptRequestSchema,
	uploadSpecRequestSchema,
	vetoRequestSchema,
} from '../src/shared/opal'
import { validateAndSerializeSpecification } from '../src/shared/presets'
import { checkArweaveGatewayEffect, fetchArweaveSpecEffect, parseArweaveGateways, uploadSpecEffect } from './arweave'
import { verifyCreatorToken } from './creator-token'
import {
	BadRequestError,
	CreatorTokenInvalidError,
	ForbiddenRpcMethodError,
	InternalWorkerError,
	jsonResponse,
	SpecificationInvalidError,
	type SponsorUnavailableError,
	type WorkerError,
	workerErrorToResponse,
} from './errors'
import { enforceRateLimit, enforceTurnstile } from './rate-limit'
import { RateLimiterDurableObject } from './rate-limiter-do'
import {
	makeLiveWorkerLayer,
	RateLimitStore,
	readStreamBounded,
	SolanaSponsorService,
	WorkerEnv,
	type WorkerServices,
} from './services'
import {
	attestEffect,
	createQuestionEffect,
	finalizeEffect,
	overruleEffect,
	readHealthEffect,
	requestAttemptEffect,
	vetoEffect,
	voidAfterDeadlineEffect,
} from './solana'
import type { Env } from './types'

const ALLOWED_RPC_METHODS = new Set([
	'getAccountInfo',
	'getMultipleAccounts',
	'getBalance',
	'getTokenAccountBalance',
	'getLatestBlockhash',
	'getSignatureStatuses',
	'getTransaction',
	'getSignaturesForAddress',
	'getSlot',
	'getBlockTime',
	'simulateTransaction',
	'sendTransaction',
	'isBlockhashValid',
	'getFeeForMessage',
	'getMinimumBalanceForRentExemption',
])

const MAX_RPC_BATCH_SIZE = 10
const MAX_RPC_BODY_BYTES = 256 * 1024
const MAX_UPLOAD_BODY_BYTES = 256 * 1024
const MAX_API_BODY_BYTES = 32 * 1024

const textDecoder = new TextDecoder()

const readVerifiedJsonBodyEffect = (
	request: Request,
	url: URL,
	options: { maxBytes: number; requireOrigin: boolean },
): Effect.Effect<unknown, BadRequestError> =>
	Effect.gen(function* () {
		const mediaType = (request.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase()
		if (mediaType !== 'application/json') {
			return yield* Effect.fail(
				new BadRequestError({ status: 415, message: 'Content-Type must be application/json' }),
			)
		}

		const origin = request.headers.get('origin')
		if (options.requireOrigin && !origin) {
			return yield* Effect.fail(
				new BadRequestError({ status: 403, message: 'Same-origin Origin header is required' }),
			)
		}
		if (origin !== null && origin !== url.origin) {
			return yield* Effect.fail(
				new BadRequestError({ status: 403, message: 'Cross-origin requests are not allowed' }),
			)
		}

		const contentLengthHeader = request.headers.get('content-length')
		if (contentLengthHeader !== null) {
			const len = Number(contentLengthHeader)
			if (Number.isFinite(len) && len > options.maxBytes) {
				return yield* Effect.fail(
					new BadRequestError({ status: 413, message: `Request body exceeds ${options.maxBytes} bytes` }),
				)
			}
		}

		const bytes = yield* Effect.tryPromise({
			try: () => readStreamBounded(request.body, options.maxBytes),
			catch: () => new BadRequestError({ message: 'Request body must be valid JSON' }),
		})
		if (bytes === null) {
			return yield* Effect.fail(
				new BadRequestError({ status: 413, message: `Request body exceeds ${options.maxBytes} bytes` }),
			)
		}

		return yield* Effect.try({
			try: () => JSON.parse(textDecoder.decode(bytes)) as unknown,
			catch: () => new BadRequestError({ message: 'Request body must be valid JSON' }),
		})
	})

const parseJsonBodyEffect = <T>(
	request: Request,
	url: URL,
	schema: z.ZodType<T>,
	maxBytes: number,
): Effect.Effect<T, BadRequestError> =>
	Effect.gen(function* () {
		const raw = yield* readVerifiedJsonBodyEffect(request, url, { maxBytes, requireOrigin: false })
		const result = schema.safeParse(raw)
		if (!result.success) {
			const message = result.error.issues
				.map((issue) => `${issue.path.map(String).join('.') || 'body'}: ${issue.message}`)
				.join('; ')
			return yield* Effect.fail(new BadRequestError({ message }))
		}
		return result.data
	})

const handleRpcProxyEffect = (
	request: Request,
	url: URL,
): Effect.Effect<Response, WorkerError, WorkerEnv | RateLimitStore | SolanaSponsorService> =>
	Effect.gen(function* () {
		const payload = yield* readVerifiedJsonBodyEffect(request, url, {
			maxBytes: MAX_RPC_BODY_BYTES,
			requireOrigin: true,
		})
		const items = Array.isArray(payload) ? payload : [payload]
		if (items.length === 0) {
			return yield* Effect.fail(new BadRequestError({ message: 'Empty JSON-RPC batch' }))
		}
		if (items.length > MAX_RPC_BATCH_SIZE) {
			return yield* Effect.fail(
				new BadRequestError({ message: `JSON-RPC batch size cannot exceed ${MAX_RPC_BATCH_SIZE}` }),
			)
		}
		for (const item of items) {
			if (
				typeof item !== 'object' ||
				item === null ||
				typeof (item as { method?: unknown }).method !== 'string'
			) {
				return yield* Effect.fail(
					new BadRequestError({ message: 'JSON-RPC request must include a method string' }),
				)
			}
			const method = (item as { method: string }).method
			if (!ALLOWED_RPC_METHODS.has(method)) {
				return yield* Effect.fail(
					new ForbiddenRpcMethodError({ message: `RPC method "${method}" is not allowlisted` }),
				)
			}
		}

		yield* enforceRateLimit(request, 'rpc', items.length)

		const sponsor = yield* SolanaSponsorService
		const { status, body } = yield* sponsor.proxyRpc(payload)
		return new Response(body, {
			status,
			headers: {
				'content-type': 'application/json; charset=utf-8',
				'cache-control': 'no-store',
			},
		})
	})

const requireValidCreatorToken = (
	questionAddress: string,
	creatorToken: string | undefined,
): Effect.Effect<void, CreatorTokenInvalidError | SponsorUnavailableError, SolanaSponsorService> =>
	Effect.gen(function* () {
		const sponsor = yield* SolanaSponsorService
		const { keypairBytes } = yield* sponsor.getSponsorSigner()
		if (!creatorToken || !verifyCreatorToken(questionAddress, creatorToken, keypairBytes)) {
			return yield* Effect.fail(
				new CreatorTokenInvalidError({
					message: 'Missing or invalid creator token for this Demo Question',
				}),
			)
		}
	})

export const handleApiRequestEffect = (
	request: Request,
	url: URL,
): Effect.Effect<Response, WorkerError, WorkerServices> =>
	Effect.gen(function* () {
		const { pathname } = url

		if (request.method === 'GET' && pathname === '/api/health') {
			// Health reads the Config, Route and sponsor accounts in two RPC calls.
			yield* enforceRateLimit(request, 'rpc', 2)
			return jsonResponse(yield* readHealthEffect())
		}

		if (request.method === 'POST' && pathname === '/api/rpc') {
			return yield* handleRpcProxyEffect(request, url)
		}

		if (request.method === 'POST' && pathname === '/api/upload-spec') {
			const body = yield* parseJsonBodyEffect(request, url, uploadSpecRequestSchema, MAX_UPLOAD_BODY_BYTES)
			yield* enforceTurnstile(body.turnstileToken, request)
			yield* enforceRateLimit(request, 'upload')

			const result = validateAndSerializeSpecification(body.specification)
			if (!result.success) {
				return yield* Effect.fail(new SpecificationInvalidError({ message: result.error }))
			}
			const sponsor = yield* SolanaSponsorService
			const { keypairBytes } = yield* sponsor.getSponsorSigner()
			return jsonResponse(yield* uploadSpecEffect(result.bytes, keypairBytes))
		}

		if (request.method === 'GET' && pathname.startsWith('/api/gateway-check/')) {
			const txId = pathname.slice('/api/gateway-check/'.length)
			if (!ARWEAVE_TX_ID_REGEX.test(txId)) {
				return yield* Effect.fail(new BadRequestError({ message: 'Invalid Arweave transaction ID' }))
			}
			const lengthParam = url.searchParams.get('length')
			const sha256Param = url.searchParams.get('sha256')
			const expected =
				lengthParam !== null && sha256Param !== null
					? { length: Number.parseInt(lengthParam, 10), sha256Hex: sha256Param }
					: undefined
			if (
				expected &&
				(!Number.isInteger(expected.length) ||
					expected.length < 1 ||
					!/^[0-9a-f]{64}$/i.test(expected.sha256Hex))
			) {
				return yield* Effect.fail(
					new BadRequestError({ message: 'Invalid length or sha256 query parameter' }),
				)
			}
			yield* enforceRateLimit(request, 'gateway')
			const env = yield* WorkerEnv
			const gateways = parseArweaveGateways(env.ARWEAVE_GATEWAYS)
			return jsonResponse(yield* checkArweaveGatewayEffect(txId, gateways, expected))
		}

		if (request.method === 'GET' && pathname.startsWith('/api/spec/')) {
			const txId = pathname.slice('/api/spec/'.length)
			yield* enforceRateLimit(request, 'gateway')
			const env = yield* WorkerEnv
			const gateways = parseArweaveGateways(env.ARWEAVE_GATEWAYS)
			return jsonResponse(yield* fetchArweaveSpecEffect(txId, gateways))
		}

		if (request.method === 'POST' && pathname === '/api/sponsor/create-question') {
			const body = yield* parseJsonBodyEffect(request, url, createQuestionRequestSchema, MAX_API_BODY_BYTES)
			yield* enforceTurnstile(body.turnstileToken, request)
			yield* enforceRateLimit(request, 'create')
			return jsonResponse(yield* createQuestionEffect(body))
		}

		if (request.method === 'POST' && pathname === '/api/sponsor/request-attempt') {
			const body = yield* parseJsonBodyEffect(request, url, requestAttemptRequestSchema, MAX_API_BODY_BYTES)
			yield* enforceTurnstile(body.turnstileToken, request)
			yield* enforceRateLimit(request, 'attempt')
			return jsonResponse(yield* requestAttemptEffect(body.question))
		}

		if (request.method === 'POST' && pathname === '/api/sponsor/veto') {
			const body = yield* parseJsonBodyEffect(request, url, vetoRequestSchema, MAX_API_BODY_BYTES)
			yield* enforceTurnstile(body.turnstileToken, request)
			yield* requireValidCreatorToken(body.question, body.creatorToken)
			yield* enforceRateLimit(request, 'action')
			return jsonResponse(yield* vetoEffect(body.question))
		}

		if (request.method === 'POST' && pathname === '/api/sponsor/overrule') {
			const body = yield* parseJsonBodyEffect(request, url, overruleRequestSchema, MAX_API_BODY_BYTES)
			yield* enforceTurnstile(body.turnstileToken, request)
			yield* requireValidCreatorToken(body.question, body.creatorToken)
			yield* enforceRateLimit(request, 'action')
			return jsonResponse(yield* overruleEffect(body.question, body.outcome))
		}

		if (request.method === 'POST' && pathname === '/api/sponsor/attest') {
			const body = yield* parseJsonBodyEffect(request, url, attestRequestSchema, MAX_API_BODY_BYTES)
			yield* enforceTurnstile(body.turnstileToken, request)
			yield* requireValidCreatorToken(body.question, body.creatorToken)
			yield* enforceRateLimit(request, 'action')
			return jsonResponse(yield* attestEffect(body.question, body.answer))
		}

		if (request.method === 'POST' && pathname === '/api/sponsor/finalize') {
			const body = yield* parseJsonBodyEffect(request, url, questionActionRequestSchema, MAX_API_BODY_BYTES)
			yield* enforceTurnstile(body.turnstileToken, request)
			yield* enforceRateLimit(request, 'action')
			return jsonResponse(yield* finalizeEffect(body.question))
		}

		if (request.method === 'POST' && pathname === '/api/sponsor/void-after-deadline') {
			const body = yield* parseJsonBodyEffect(request, url, questionActionRequestSchema, MAX_API_BODY_BYTES)
			yield* enforceTurnstile(body.turnstileToken, request)
			yield* enforceRateLimit(request, 'action')
			return jsonResponse(yield* voidAfterDeadlineEffect(body.question))
		}

		return yield* Effect.fail(
			new BadRequestError({
				status: 404,
				message: `Unknown API route: ${request.method} ${pathname}`,
			}),
		)
	})

export const handleRequestWithLayer = (
	request: Request,
	layer: Layer.Layer<WorkerServices>,
): Promise<Response> => {
	const program = Effect.gen(function* () {
		const url = new URL(request.url)
		if (url.pathname.startsWith('/api/')) {
			return yield* handleApiRequestEffect(request, url)
		}

		const env = yield* WorkerEnv
		if (env.ASSETS) {
			return yield* Effect.tryPromise({
				try: () => env.ASSETS!.fetch(request),
				catch: (thrown) => {
					console.error('[opal-demo] assets fetch error:', thrown)
					return new InternalWorkerError({ message: 'Internal server error' })
				},
			})
		}
		return new Response('Not Found', { status: 404 })
	}).pipe(
		Effect.provide(layer),
		Effect.catch((error) => Effect.succeed(workerErrorToResponse(error))),
		Effect.catchCause((cause) => {
			const squashed = Cause.squash(cause)
			console.error('[opal-demo] unhandled worker cause:', squashed)
			return Effect.succeed(
				workerErrorToResponse(new InternalWorkerError({ message: 'Internal server error' })),
			)
		}),
	)

	return Effect.runPromise(program)
}

export { RateLimiterDurableObject }

export default {
	fetch(request: Request, env: Env): Promise<Response> {
		return handleRequestWithLayer(request, makeLiveWorkerLayer(env))
	},
}
