import { address, getAddressDecoder, type Signature } from '@solana/kit'
import { Clock, Effect, Layer } from 'effect'
import { TestClock } from 'effect/testing'
import { describe, expect, it, vi } from 'vitest'
import {
	MAX_DEADLINE_AFTER_ASK_TIME,
	MAX_SPECIFICATION_LENGTH,
	OPAL_ERROR__ASK_TIME_IN_PAST,
	OPAL_PROGRAM_ADDRESS,
} from '../../workflow/answer-question/opal-client'
import { DEVNET_USDC } from '../../workflow/answer-question/devnet/usdc'
import type { CreateQuestionResponse } from '../src/lib/api'
import type { ApiErrorCode, ApiErrorResponse } from '../src/shared/opal'
import { hashSpecificationBytes, PRESETS, serializeSpecification } from '../src/shared/presets'
import manifest from '../src/shared/presets-manifest.json'
import { ArweaveUploadFailedError, TurnstileFailedError } from '../worker/errors'
import { handleRequestWithLayer, RateLimiterDurableObject } from '../worker/index'
import type { RateLimiterState, RateLimiterTransaction } from '../worker/rate-limiter-do'
import {
	makeDurableObjectRateLimitStoreLayer,
	makeInMemoryRateLimitStoreLayer,
	makeLiveArweaveLayer,
	makeLiveSolanaSponsorLayer,
	makeLiveTurnstileLayer,
	SolanaSponsorService,
	type WorkerServices,
} from '../worker/services'
import type { DurableObjectNamespaceBinding, Env } from '../worker/types'
import {
	LiteSvmWorld,
	PRIMARY_ARWEAVE_GATEWAY,
	SECONDARY_ARWEAVE_GATEWAY,
	type WorkerLayerOverrides,
} from './helpers/litesvm-world'

const BASE_URL = 'https://demo.opalhq.xyz'
const TEST_TX_ID = 'a'.repeat(43)
const otherAddress = () => getAddressDecoder().decode(crypto.getRandomValues(new Uint8Array(32)))

const postJson = (
	path: string,
	body: unknown,
	layer: Layer.Layer<WorkerServices>,
	ip = '198.51.100.1',
	extraHeaders?: Record<string, string | undefined>,
) => {
	const headers = new Headers({
		'content-type': 'application/json',
		origin: BASE_URL,
		'CF-Connecting-IP': ip,
	})
	if (extraHeaders) {
		for (const [key, value] of Object.entries(extraHeaders)) {
			if (value === undefined) {
				headers.delete(key)
			} else {
				headers.set(key, value)
			}
		}
	}
	return handleRequestWithLayer(
		new Request(`${BASE_URL}${path}`, {
			method: 'POST',
			headers,
			body: typeof body === 'string' ? body : JSON.stringify(body),
		}),
		layer,
	)
}

const getReq = (path: string, layer: Layer.Layer<WorkerServices>) =>
	handleRequestWithLayer(new Request(`${BASE_URL}${path}`), layer)

const validCreateBody = (overrides: Record<string, unknown> = {}) => ({
	specification: {
		arweaveTxId: manifest['world-cup-2026'].arweaveTxId!,
		length: manifest['world-cup-2026'].length,
		sha256Hex: manifest['world-cup-2026'].sha256Hex,
	},
	outcomeCount: 5,
	route: { kind: 'IndependentPanel' as const, panel: null },
	...overrides,
})

const UNUSED_ENV: Env = {
	DEVNET_RPC_URL: 'https://litesvm.local',
	DEMO_PAYER_PRIVATE_KEY: 'unused',
	ARWEAVE_GATEWAYS: PRIMARY_ARWEAVE_GATEWAY,
	MAX_QUESTIONS_PER_HOUR: '100',
	MAX_ATTEMPTS_PER_HOUR: '100',
	MAX_QUESTIONS_PER_DAY: '500',
}

// The Worker waits on the Effect clock, so the TestClock moves on until the response arrives.
const postAdvancingTestClock = (path: string, body: unknown, clockLayer: Layer.Layer<WorkerServices>) =>
	Effect.gen(function* () {
		let done = false
		const pending = postJson(path, body, clockLayer).finally(() => {
			done = true
		})
		while (!done) {
			yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 1)))
			yield* TestClock.adjust('5 seconds')
		}
		return yield* Effect.promise(() => pending)
	})

const runWithTestClock = <A, E>(
	fn: (layerWithClock: Layer.Layer<WorkerServices>, testClock: TestClock.TestClock) => Effect.Effect<A, E>,
	baseLayer: Layer.Layer<WorkerServices>,
): Promise<A> =>
	Effect.runPromise(
		Effect.gen(function* () {
			const testClock = yield* TestClock.testClockWith(Effect.succeed)
			yield* TestClock.setTime(1_700_000_000_000)
			const layerWithClock = Layer.mergeAll(baseLayer, Layer.succeed(Clock.Clock, testClock))
			return yield* fn(layerWithClock, testClock)
		}).pipe(Effect.provide(TestClock.layer())),
	)

/**
 * In-memory `RateLimiterState` adapter exercising `RateLimiterDurableObject`'s
 * `blockConcurrencyWhile` + `storage.transaction` serialization across concurrent requests.
 */
function makeDoRateLimitLayer(): Layer.Layer<ReturnType<typeof makeDurableObjectRateLimitStoreLayer> extends Layer.Layer<infer R> ? R : never> {
	const instances = new Map<string, RateLimiterDurableObject>()

	const createState = (): RateLimiterState => {
		const data = new Map<string, unknown>()
		let queue: Promise<void> = Promise.resolve()

		return {
			blockConcurrencyWhile: <T>(callback: () => Promise<T>): Promise<T> => {
				const run = queue.then(callback)
				queue = run.then(
					() => undefined,
					() => undefined,
				)
				return run
			},
			storage: {
				transaction: async <T>(closure: (txn: RateLimiterTransaction) => Promise<T>): Promise<T> => {
					// Yield a microtask so concurrent callers race before the DO mutex serializes them.
					await Promise.resolve()
					const txn: RateLimiterTransaction = {
						get: async <V = unknown>(key: string) => data.get(key) as V | undefined,
						put: async <V>(key: string, value: V) => {
							data.set(key, value)
						},
					}
					return closure(txn)
				},
			},
		}
	}

	const namespace: DurableObjectNamespaceBinding = {
		idFromName: (name) => name,
		get: (id) => {
			const key = String(id)
			let instance = instances.get(key)
			if (!instance) {
				instance = new RateLimiterDurableObject(createState())
				instances.set(key, instance)
			}
			return {
				fetch: (input, init) =>
					instance!.fetch(input instanceof Request ? input : new Request(String(input), init)),
			}
		},
	}

	return makeDurableObjectRateLimitStoreLayer(namespace)
}

describe('Opal Demo Worker HTTP integration on LiteSVM', () => {
	it('/api/health returns live LiteSVM Config, Panel members, Route fees, and sponsor balances, and 503 on RPC failure', async () => {
		const world = await LiteSvmWorld.create({
			routeFees: {
				IndependentPanel: 1_250_000n,
				ReviewedPanel: 2_000_000n,
				TrustedAttester: 500_000n,
			},
		})
		const layer = world.makeWorkerLayer()

		const okRes = await getReq('/api/health', layer)
		expect(okRes.status).toBe(200)
		const health = (await okRes.json()) as {
			ok: boolean
			programAddress: string
			configAddress: string
			feeMint: string
			treasury: string
			defaultPanelMembers: number
			panelMembers: Array<{ slot: number; name: string; open: boolean }>
			routeFees: Record<string, { minorUnits: string; usdc: string }>
			sponsor: { available: boolean; address: string; solLamports: string; usdcMinorUnits: string }
		}
		expect(health.ok).toBe(true)
		expect(health.programAddress).toBe(OPAL_PROGRAM_ADDRESS)
		expect(health.configAddress).toBe(world.configPda)
		expect(health.feeMint).toBe(DEVNET_USDC)
		expect(health.treasury).toBe(world.treasury)
		expect(health.defaultPanelMembers).toBe(0b11)
		expect(health.panelMembers).toEqual([
			{ slot: 0, name: 'parallel-decisions', open: true },
			{ slot: 1, name: 'exa-decisions', open: true },
		])
		expect(health.routeFees).toEqual({
			IndependentPanel: { minorUnits: '1250000', usdc: '1.25' },
			ReviewedPanel: { minorUnits: '2000000', usdc: '2.00' },
			TrustedAttester: { minorUnits: '500000', usdc: '0.50' },
		})
		expect(health.sponsor.available).toBe(true)
		expect(health.sponsor.address).toBe(world.sponsorSigner.address)
		expect(health.sponsor.solLamports).toBe('5000000000')
		expect(health.sponsor.usdcMinorUnits).toBe('100000000')

		world.setHealthFailure('RPC unreachable')
		const failRes = await getReq('/api/health', layer)
		expect(failRes.status).toBe(503)
		expect(((await failRes.json()) as ApiErrorResponse).error.code).toBe('SPONSOR_UNAVAILABLE')
	})

	it('/api/rpc forwards getSlot and rejects getProgramAccounts with 403 FORBIDDEN_RPC_METHOD', async () => {
		const world = await LiteSvmWorld.create()
		const layer = world.makeWorkerLayer()

		const allowedRes = await postJson('/api/rpc', { jsonrpc: '2.0', id: 1, method: 'getSlot', params: [] }, layer)
		expect(allowedRes.status).toBe(200)
		expect(await allowedRes.json()).toEqual({ jsonrpc: '2.0', id: 1, result: 100 })

		const forbiddenRes = await postJson(
			'/api/rpc',
			{ jsonrpc: '2.0', id: 2, method: 'getProgramAccounts', params: [] },
			layer,
		)
		expect(forbiddenRes.status).toBe(403)
		expect(((await forbiddenRes.json()) as ApiErrorResponse).error.code).toBe('FORBIDDEN_RPC_METHOD')
	})

	it('/api/upload-spec, /api/gateway-check/:txId, and /api/spec/:txId upload, fail over between gateways, and check length and SHA-256', async () => {
		const world = await LiteSvmWorld.create()
		const spec = PRESETS['world-cup-2026'].specification
		const validBytes = serializeSpecification(spec)
		const validHash = hashSpecificationBytes(validBytes)

		let storedUploadedBytes: Uint8Array | null = null
		const failoverLayer = world.makeWorkerLayer({
			env: { MAX_QUESTIONS_PER_HOUR: '1' },
			arweave: {
				uploadDataItem: (_raw, fallbackId) => {
					storedUploadedBytes = validBytes
					return Effect.succeed(fallbackId)
				},
				fetchRaw: (gateway) =>
					Effect.succeed(gateway === SECONDARY_ARWEAVE_GATEWAY ? storedUploadedBytes : null),
			},
		})

		const uploadRes = await postJson('/api/upload-spec', { specification: spec }, failoverLayer, '198.51.100.2')
		expect(uploadRes.status).toBe(200)
		const uploaded = (await uploadRes.json()) as { arweaveTxId: string; length: number; sha256Hex: string }
		expect(uploaded.length).toBe(validBytes.length)
		expect(uploaded.sha256Hex).toBe(validHash)

		// Reordered-key Specification JSON produces identical canonical bytes and SHA-256
		const reorderedSpec = {
			rules: spec.rules,
			outcomes: spec.outcomes.map((outcome) =>
				outcome.description !== undefined
					? { description: outcome.description, name: outcome.name }
					: { name: outcome.name },
			),
			title: spec.title,
			version: spec.version,
		}
		const reorderedRes = await postJson('/api/upload-spec', { specification: reorderedSpec }, world.makeWorkerLayer())
		expect(reorderedRes.status).toBe(200)
		const reorderedUploaded = (await reorderedRes.json()) as {
			arweaveTxId: string
			length: number
			sha256Hex: string
		}
		expect(reorderedUploaded.length).toBe(validBytes.length)
		expect(reorderedUploaded.sha256Hex).toBe(validHash)
		expect(world.arweaveStore.get(reorderedUploaded.arweaveTxId)?.bytes).toEqual(validBytes)

		const checkOk = await getReq(
			`/api/gateway-check/${uploaded.arweaveTxId}?length=${uploaded.length}&sha256=${uploaded.sha256Hex}`,
			failoverLayer,
		)
		expect(checkOk.status).toBe(200)
		expect(await checkOk.json()).toEqual({
			available: true,
			gateway: SECONDARY_ARWEAVE_GATEWAY,
			length: validBytes.length,
			sha256Hex: validHash,
		})

		const checkBadLen = await getReq(
			`/api/gateway-check/${uploaded.arweaveTxId}?length=${uploaded.length + 1}&sha256=${uploaded.sha256Hex}`,
			failoverLayer,
		)
		expect(checkBadLen.status).toBe(200)
		expect(await checkBadLen.json()).toEqual({ available: false })

		const checkBadSha = await getReq(
			`/api/gateway-check/${uploaded.arweaveTxId}?length=${uploaded.length}&sha256=${'0'.repeat(64)}`,
			failoverLayer,
		)
		expect(checkBadSha.status).toBe(200)
		expect(await checkBadSha.json()).toEqual({ available: false })

		const fetchedOk = await getReq(`/api/spec/${uploaded.arweaveTxId}`, failoverLayer)
		expect(fetchedOk.status).toBe(200)
		expect(await fetchedOk.json()).toEqual({
			ok: true,
			arweaveTxId: uploaded.arweaveTxId,
			specification: spec,
			length: validBytes.length,
			sha256Hex: validHash,
			gateway: SECONDARY_ARWEAVE_GATEWAY,
		})
	})

	it.each<{
		name: string
		path: string
		upload?: unknown
		overrides?: WorkerLayerOverrides
		status: number
		code: ApiErrorCode
	}>([
		{
			name: '/api/spec with corrupt bytes',
			path: `/api/spec/${TEST_TX_ID}`,
			overrides: { arweave: { fetchRaw: () => Effect.succeed(new TextEncoder().encode('{not json')) } },
			status: 422,
			code: 'SPECIFICATION_INVALID',
		},
		{
			name: '/api/spec with every gateway unreachable',
			path: `/api/spec/${TEST_TX_ID}`,
			overrides: { arweave: { fetchRaw: () => Effect.succeed(null) } },
			status: 502,
			code: 'GATEWAY_UNAVAILABLE',
		},
		{
			name: '/api/upload-spec with raw JSON over 4x the limit',
			path: '/api/upload-spec',
			upload: {
				version: 1,
				title: 'Huge?',
				outcomes: Array.from({ length: 5000 }, (_, index) => ({ name: `Outcome-${index}` })),
				rules: 'Rules.',
			},
			status: 400,
			code: 'SPECIFICATION_INVALID',
		},
		{
			name: '/api/upload-spec with canonical bytes over the limit',
			path: '/api/upload-spec',
			upload: {
				version: 1,
				title: 'Too long?',
				outcomes: [{ name: 'Yes' }, { name: 'No' }],
				rules: 'x'.repeat(MAX_SPECIFICATION_LENGTH),
			},
			status: 400,
			code: 'SPECIFICATION_INVALID',
		},
		{
			name: '/api/upload-spec when Turbo fails',
			path: '/api/upload-spec',
			upload: PRESETS['world-cup-2026'].specification,
			overrides: { arweave: { uploadDataItem: () => Effect.fail(new ArweaveUploadFailedError({ message: 'Turbo 503' })) } },
			status: 502,
			code: 'ARWEAVE_UPLOAD_FAILED',
		},
	])('$name returns $status', async ({ path, upload, overrides, status, code }) => {
		const world = await LiteSvmWorld.create()
		const layer = world.makeWorkerLayer(overrides)
		const res = upload === undefined ? await getReq(path, layer) : await postJson(path, { specification: upload }, layer)
		expect(res.status).toBe(status)
		expect(((await res.json()) as ApiErrorResponse).error.code).toBe(code)
	})

	it('/api/upload-spec allows 20 uploads an hour per client', async () => {
		const world = await LiteSvmWorld.create()
		const spec = PRESETS['world-cup-2026'].specification
		const rlBase = world.makeWorkerLayer({ env: { MAX_QUESTIONS_PER_HOUR: '1' } })
		await runWithTestClock(
			(clockLayer) =>
				Effect.gen(function* () {
					const ip = '198.51.100.99'
					for (let i = 0; i < 20; i++) {
						const ok = yield* Effect.promise(() =>
							postJson('/api/upload-spec', { specification: spec }, clockLayer, ip),
						)
						expect(ok.status).toBe(200)
					}
					const blocked = yield* Effect.promise(() =>
						postJson('/api/upload-spec', { specification: spec }, clockLayer, ip),
					)
					expect(blocked.status).toBe(429)
					expect(((yield* Effect.promise(() => blocked.json())) as ApiErrorResponse).error.code).toBe(
						'RATE_LIMITED',
					)

					yield* TestClock.adjust('1 hour')
					const afterReset = yield* Effect.promise(() =>
						postJson('/api/upload-spec', { specification: spec }, clockLayer, ip),
					)
					expect(afterReset.status).toBe(200)
				}),
			rlBase,
		)
	})

	it('/api/sponsor/create-question creates a ready Question with a creatorToken on LiteSVM', async () => {
		const world = await LiteSvmWorld.create()
		const layer = world.makeWorkerLayer()
		const createdRes = await postJson('/api/sponsor/create-question', validCreateBody(), layer)
		expect(createdRes.status).toBe(200)
		const createdBody = (await createdRes.json()) as {
			question: string
			ready: boolean
			creatorToken: string
		}
		expect(createdBody.ready).toBe(true)
		expect(createdBody.question.length).toBeGreaterThan(30)
		expect(createdBody.creatorToken.length).toBe(43)

	})

	it.each([
		['too little SOL', { sponsorSolLamports: 10_000_000n }, {}, 503, 'INSUFFICIENT_SPONSOR_BALANCE'],
		['too little USDC', { sponsorUsdcMinorUnits: 50_000n, routeFees: { IndependentPanel: 1_000_000n } }, {}, 503, 'INSUFFICIENT_SPONSOR_BALANCE'],
		['a zero Deadline', {}, { deadlineOffsetSeconds: '0' }, 400, 'BAD_REQUEST'],
		['a Deadline past the maximum', {}, { deadlineOffsetSeconds: (MAX_DEADLINE_AFTER_ASK_TIME + 1n).toString() }, 400, 'BAD_REQUEST'],
		['an Ask time past i64', {}, { askTime: '9223372036854775808' }, 400, 'BAD_REQUEST'],
		['an Ask time that is not a number', {}, { askTime: 'nope' }, 400, 'BAD_REQUEST'],
		['a fractional Deadline', {}, { deadlineOffsetSeconds: 1.5 }, 400, 'BAD_REQUEST'],
		['a Review window that is not a number', {}, { route: { kind: 'ReviewedPanel', panel: null, reviewer: OPAL_PROGRAM_ADDRESS, reviewerCanOverrule: true, reviewWindow: 'one day' } }, 400, 'BAD_REQUEST'],
		['a Deadline past i64', {}, { askTime: '9223372036854775800', deadlineOffsetSeconds: 120 }, 400, 'BAD_REQUEST'],
		['Panel members past u32', {}, { route: { kind: 'IndependentPanel', panel: { attemptInterval: 0, minimumConfidence: 6700, members: 0x1_0000_0000, threshold: 1 } } }, 400, 'BAD_REQUEST'],
		// Slot 31 fits the schema's u32, so Opal itself refuses the unused slot.
		['an unused Panel member slot', {}, { route: { kind: 'IndependentPanel', panel: { attemptInterval: 0, minimumConfidence: 6700, members: 2 ** 31, threshold: 1 } } }, 400, 'OPAL_ERROR'],
	] as const)('/api/sponsor/create-question refuses %s', async (_name, worldOptions, body, status, code) => {
		const world = await LiteSvmWorld.create(worldOptions)
		const res = await postJson('/api/sponsor/create-question', validCreateBody(body), world.makeWorkerLayer())
		expect(res.status).toBe(status)
		expect(((await res.json()) as ApiErrorResponse).error.code).toBe(code)
	})

	it('/api/sponsor/create-question retries AskTimeInPast and reports readiness', async () => {
		const world = await LiteSvmWorld.create()
		// Retries real Opal AskTimeInPastError up to 3 times -> 200
		const baseLayer = world.makeWorkerLayer()
		let healthReads = 0
		let clockReads = 0
		const nextMockClusterTime = () => {
			clockReads += 1
			const realTime = world.getClusterTime()
			return clockReads <= 2 ? realTime - 10n : realTime
		}
		const retryLayer = world.makeWorkerLayer({
			sponsor: {
				fetchHealthAccounts: () => {
					healthReads += 1
					return Effect.gen(function* () {
						const baseSponsor = yield* SolanaSponsorService
						const health = yield* baseSponsor.fetchHealthAccounts()
						return { ...health, clusterTime: nextMockClusterTime() }
					}).pipe(Effect.provide(baseLayer))
				},
				getClusterTime: () => Effect.sync(nextMockClusterTime),
			},
		})
		const retryRes = await postJson('/api/sponsor/create-question', validCreateBody(), retryLayer)
		expect(retryRes.status).toBe(200)
		expect(healthReads).toBe(1)
		expect(clockReads).toBeGreaterThanOrEqual(3)

		// A Question whose Ask time the cluster clock hasn't reached when the wait ends is returned unready.
		const timeoutWorld = await LiteSvmWorld.create({ autoAdvanceAskTime: false })
		const unready = await runWithTestClock(
			(clockLayer) => postAdvancingTestClock('/api/sponsor/create-question', validCreateBody(), clockLayer),
			timeoutWorld.makeWorkerLayer(),
		)
		expect(unready.status).toBe(200)
		const unreadyBody = (await unready.json()) as CreateQuestionResponse
		expect(unreadyBody.confirmed).toBe(true)
		expect(unreadyBody.ready).toBe(false)
		expect(unreadyBody.creatorToken.length).toBe(43)

		// Explicit askTime: future returns ready: false immediately; current cluster time returns ready: true
		const futureAskRes = await postJson(
			'/api/sponsor/create-question',
			validCreateBody({ askTime: (timeoutWorld.getClusterTime() + 60n).toString() }),
			timeoutWorld.makeWorkerLayer(),
			'198.51.100.4',
		)
		expect(futureAskRes.status).toBe(200)
		const futureAskBody = (await futureAskRes.json()) as { ready: boolean; askTime: string }
		expect(futureAskBody.ready).toBe(false)

		const nowAskRes = await postJson(
			'/api/sponsor/create-question',
			validCreateBody({ askTime: timeoutWorld.getClusterTime().toString() }),
			timeoutWorld.makeWorkerLayer(),
			'198.51.100.5',
		)
		expect(nowAskRes.status).toBe(200)
		const nowAskBody = (await nowAskRes.json()) as { ready: boolean }
		expect(nowAskBody.ready).toBe(true)

	})

	it('/api/sponsor/create-question limits each client per hour and everyone per day, atomically', async () => {
		const rlWorld = await LiteSvmWorld.create()
		const ipLimitLayer = rlWorld.makeWorkerLayer({
			env: { MAX_QUESTIONS_PER_HOUR: '2', MAX_QUESTIONS_PER_DAY: '3' },
		})
		await runWithTestClock(
			(clockLayer) =>
				Effect.gen(function* () {
					const ip1 = '198.51.100.10'
					const ip2 = '198.51.100.11'
					expect((yield* Effect.promise(() => postJson('/api/sponsor/create-question', validCreateBody(), clockLayer, ip1))).status).toBe(200)
					expect((yield* Effect.promise(() => postJson('/api/sponsor/create-question', validCreateBody(), clockLayer, ip1))).status).toBe(200)
					const ipBlocked = yield* Effect.promise(() =>
						postJson('/api/sponsor/create-question', validCreateBody(), clockLayer, ip1),
					)
					expect(ipBlocked.status).toBe(429)
					expect(ipBlocked.headers.get('Retry-After')).toBeTruthy()

					// Advance 1 hour -> IP limit resets, 3rd global request succeeds, 4th hits global daily limit (3)
					yield* TestClock.adjust('1 hour')
					expect((yield* Effect.promise(() => postJson('/api/sponsor/create-question', validCreateBody(), clockLayer, ip1))).status).toBe(200)
					const globalBlocked = yield* Effect.promise(() =>
						postJson('/api/sponsor/create-question', validCreateBody(), clockLayer, ip2),
					)
					expect(globalBlocked.status).toBe(429)

					yield* TestClock.adjust('24 hours')
					expect((yield* Effect.promise(() => postJson('/api/sponsor/create-question', validCreateBody(), clockLayer, ip2))).status).toBe(200)
				}),
			ipLimitLayer,
		)

		// Two concurrent requests for the last slot through RateLimiterDurableObject: only one gets it.
		const concurrentWorld = await LiteSvmWorld.create()
		const concurrentLayer = concurrentWorld.makeWorkerLayer({
			env: { MAX_QUESTIONS_PER_HOUR: '2', MAX_QUESTIONS_PER_DAY: '100' },
			rateLimitLayer: makeDoRateLimitLayer(),
		})
		const first = await postJson('/api/sponsor/create-question', validCreateBody(), concurrentLayer, '198.51.100.50')
		expect(first.status).toBe(200)
		const [c1, c2] = await Promise.all([
			postJson('/api/sponsor/create-question', validCreateBody(), concurrentLayer, '198.51.100.50'),
			postJson('/api/sponsor/create-question', validCreateBody(), concurrentLayer, '198.51.100.50'),
		])
		expect([c1.status, c2.status].sort((a, b) => a - b)).toEqual([200, 429])
	})

	it('/api/sponsor/request-attempt requests an Attempt on LiteSVM and limits each client per hour', async () => {
		const world = await LiteSvmWorld.create()
		const layer = world.makeWorkerLayer({ env: { MAX_ATTEMPTS_PER_HOUR: '1' } })

		const createdRes = await postJson('/api/sponsor/create-question', validCreateBody(), layer)
		const { question } = (await createdRes.json()) as { question: string }

		await runWithTestClock(
			(clockLayer) =>
				Effect.gen(function* () {
					const ip = '198.51.100.60'
					const ok = yield* Effect.promise(() =>
						postJson('/api/sponsor/request-attempt', { question }, clockLayer, ip),
					)
					expect(ok.status).toBe(200)
					const body = (yield* Effect.promise(() => ok.json())) as {
						signature: string
						events: Array<{ kind: string }>
					}
					expect(body.events.some((e) => e.kind === 'AttemptRequested')).toBe(true)

					const blocked = yield* Effect.promise(() =>
						postJson('/api/sponsor/request-attempt', { question }, clockLayer, ip),
					)
					expect(blocked.status).toBe(429)

					// Advance clock & renew after 60s + 1h TestClock reset
					world.advanceTime(61n)
					yield* TestClock.adjust('1 hour')
					const afterReset = yield* Effect.promise(() =>
						postJson('/api/sponsor/request-attempt', { question }, clockLayer, ip),
					)
					expect(afterReset.status).toBe(200)
				}),
			layer,
		)
	})

	it('/api/sponsor/{veto,overrule,attest,finalize,void-after-deadline} check the creatorToken, signer roles, and rate limits on LiteSVM', async () => {
		const world = await LiteSvmWorld.create()
		const layer = world.makeWorkerLayer()

		// Create Questions on LiteSVM for Veto, Overrule, Finalize, Attest, and VoidAfterDeadline
		const createReviewed = async (reviewer = world.sponsorSigner.address) => {
			const res = await postJson(
				'/api/sponsor/create-question',
				validCreateBody({
					route: {
						kind: 'ReviewedPanel',
						panel: null,
						reviewer,
						reviewerCanOverrule: true,
						reviewWindow: 60,
					},
				}),
				layer,
			)
			expect(res.status).toBe(200)
			return (await res.json()) as { question: string; creatorToken: string }
		}

		const createTrusted = async (attester = world.sponsorSigner.address, deadlineOffsetSeconds = 120) => {
			const res = await postJson(
				'/api/sponsor/create-question',
				validCreateBody({
					outcomeCount: 3,
					deadlineOffsetSeconds,
					route: { kind: 'TrustedAttester', attester },
				}),
				layer,
			)
			expect(res.status).toBe(200)
			return (await res.json()) as { question: string; creatorToken: string }
		}

		const qVeto = await createReviewed()
		const qOverrule = await createReviewed()
		const qFinalize = await createReviewed()
		const qWrongRev = await createReviewed(otherAddress())
		const qAttest = await createTrusted()
		const qVoidDeadline = await createTrusted()
		const qWrongAtt = await createTrusted(otherAddress())

		// Make qOverrule, qFinalize, qWrongRev Answered on LiteSVM via real mock-forwarder report
		for (const q of [qOverrule, qFinalize, qWrongRev]) {
			const qAddr = address(q.question)
			world.requestAttemptOnChain(qAddr)
			world.simulateReport(qAddr, {
				__kind: 'AttemptResult',
				requestNumber: 1,
				picks: [
					{ __kind: 'Outcome', index: 0, confidence: 9000 },
					{ __kind: 'Outcome', index: 0, confidence: 8500 },
				],
			})
		}

		// Missing or forged creatorToken -> 403 CREATOR_TOKEN_INVALID on veto, overrule, attest
		for (const [path, body] of [
			['/api/sponsor/veto', { question: qVeto.question }],
			['/api/sponsor/veto', { question: qVeto.question, creatorToken: 'forged-token' }],
			['/api/sponsor/overrule', { question: qOverrule.question, outcome: 1 }],
			['/api/sponsor/overrule', { question: qOverrule.question, outcome: 1, creatorToken: qVeto.creatorToken }],
			['/api/sponsor/attest', { question: qAttest.question, answer: { kind: 'Outcome', index: 0 } }],
			['/api/sponsor/attest', { question: qAttest.question, answer: { kind: 'Outcome', index: 0 }, creatorToken: 'forged-token' }],
		] as const) {
			const res = await postJson(path, body, layer)
			expect(res.status).toBe(403)
			expect(((await res.json()) as ApiErrorResponse).error.code).toBe('CREATOR_TOKEN_INVALID')
		}

		// Non-reviewer -> 403 NOT_REVIEWER; Non-attester -> 403 NOT_ATTESTER
		const nonRevVeto = await postJson(
			'/api/sponsor/veto',
			{ question: qWrongRev.question, creatorToken: qWrongRev.creatorToken },
			layer,
		)
		expect(nonRevVeto.status).toBe(403)
		expect(((await nonRevVeto.json()) as ApiErrorResponse).error.code).toBe('NOT_REVIEWER')

		const nonRevOverrule = await postJson(
			'/api/sponsor/overrule',
			{ question: qWrongRev.question, outcome: 1, creatorToken: qWrongRev.creatorToken },
			layer,
		)
		expect(nonRevOverrule.status).toBe(403)
		expect(((await nonRevOverrule.json()) as ApiErrorResponse).error.code).toBe('NOT_REVIEWER')

		const nonAtt = await postJson(
			'/api/sponsor/attest',
			{ question: qWrongAtt.question, answer: { kind: 'Outcome', index: 0 }, creatorToken: qWrongAtt.creatorToken },
			layer,
		)
		expect(nonAtt.status).toBe(403)
		expect(((await nonAtt.json()) as ApiErrorResponse).error.code).toBe('NOT_ATTESTER')

		// Valid creatorToken succeeds on LiteSVM for veto, overrule, and attest;
		// finalize and void-after-deadline succeed WITHOUT creatorToken
		const vetoOk = await postJson(
			'/api/sponsor/veto',
			{ question: qVeto.question, creatorToken: qVeto.creatorToken },
			layer,
		)
		expect(vetoOk.status).toBe(200)

		const overruleOk = await postJson(
			'/api/sponsor/overrule',
			{ question: qOverrule.question, outcome: 1, creatorToken: qOverrule.creatorToken },
			layer,
		)
		expect(overruleOk.status).toBe(200)

		const attestOk = await postJson(
			'/api/sponsor/attest',
			{ question: qAttest.question, answer: { kind: 'Outcome', index: 0 }, creatorToken: qAttest.creatorToken },
			layer,
		)
		expect(attestOk.status).toBe(200)

		world.advanceTime(61n)
		const finalizeOk = await postJson('/api/sponsor/finalize', { question: qFinalize.question }, layer)
		expect(finalizeOk.status).toBe(200)

		world.advanceTime(65n) // past 120s deadline
		const voidOk = await postJson('/api/sponsor/void-after-deadline', { question: qVoidDeadline.question }, layer)
		expect(voidOk.status).toBe(200)

		// Rate limit (MAX_ACTIONS_PER_HOUR / MAX_ACTIONS_PER_DAY) enforced on ALL 5 action endpoints + TestClock reset
		const actionRlLayer = world.makeWorkerLayer({
			env: { MAX_ACTIONS_PER_HOUR: '1', MAX_ACTIONS_PER_DAY: '7' },
			rateLimitLayer: makeInMemoryRateLimitStoreLayer(),
		})
		const actionSpecs = [
			['/api/sponsor/veto', { question: qVeto.question, creatorToken: qVeto.creatorToken }, '198.51.100.71'],
			['/api/sponsor/overrule', { question: qOverrule.question, outcome: 1, creatorToken: qOverrule.creatorToken }, '198.51.100.72'],
			['/api/sponsor/attest', { question: qAttest.question, answer: { kind: 'Outcome', index: 0 }, creatorToken: qAttest.creatorToken }, '198.51.100.73'],
			['/api/sponsor/finalize', { question: qFinalize.question }, '198.51.100.74'],
			['/api/sponsor/void-after-deadline', { question: qVoidDeadline.question }, '198.51.100.75'],
		] as const

		await runWithTestClock(
			(clockLayer) =>
				Effect.gen(function* () {
					// Unauthorized creatorToken fails 403 BEFORE consuming the IP's rate-limit slot
					const unauthIp = '198.51.100.70'
					const unauthRes = yield* Effect.promise(() =>
						postJson('/api/sponsor/veto', { question: qVeto.question, creatorToken: 'forged-token' }, clockLayer, unauthIp),
					)
					expect(unauthRes.status).toBe(403)
					expect(((yield* Effect.promise(() => unauthRes.json())) as ApiErrorResponse).error.code).toBe(
						'CREATOR_TOKEN_INVALID',
					)
					const afterUnauth = yield* Effect.promise(() =>
						postJson('/api/sponsor/veto', { question: qVeto.question, creatorToken: qVeto.creatorToken }, clockLayer, unauthIp),
					)
					expect(afterUnauth.status).not.toBe(429)

					for (const [path, body, ip] of actionSpecs) {
						// Consume the 1 allowed action slot (returns 400 from Opal since already Resolved, which is past rate limit)
						const first = yield* Effect.promise(() => postJson(path, body, clockLayer, ip))
						expect(first.status).not.toBe(429)

						const blocked = yield* Effect.promise(() => postJson(path, body, clockLayer, ip))
						expect(blocked.status).toBe(429)
						expect(((yield* Effect.promise(() => blocked.json())) as ApiErrorResponse).error.code).toBe(
							'RATE_LIMITED',
						)
					}

					// Advance 1 hour -> hourly IP limits reset; 7th global action succeeds, 8th hits MAX_ACTIONS_PER_DAY (7)
					yield* TestClock.adjust('1 hour')
					const seventhGlobal = yield* Effect.promise(() =>
						postJson(actionSpecs[0][0], actionSpecs[0][1], clockLayer, actionSpecs[0][2]),
					)
					expect(seventhGlobal.status).not.toBe(429)

					const dailyBlocked = yield* Effect.promise(() =>
						postJson(actionSpecs[1][0], actionSpecs[1][1], clockLayer, '198.51.100.79'),
					)
					expect(dailyBlocked.status).toBe(429)
					expect(((yield* Effect.promise(() => dailyBlocked.json())) as ApiErrorResponse).error.code).toBe(
						'RATE_LIMITED',
					)

					// Advance 24 hours -> global daily limit resets for all 5 endpoints
					yield* TestClock.adjust('24 hours')

					for (const [path, body, ip] of actionSpecs) {
						const afterReset = yield* Effect.promise(() => postJson(path, body, clockLayer, ip))
						expect(afterReset.status).not.toBe(429)
					}
				}),
			actionRlLayer,
		)
	})

	it('/api/sponsor/create-question only retries AskTimeInPast when the failed instruction belongs to Opal', async () => {
		const world = await LiteSvmWorld.create()
		const balancesWithMissingAta = () =>
			Effect.succeed({
				solLamports: 10_000_000_000n,
				usdcMinorUnits: 100_000_000n,
				usdcAtaExists: false,
			})

		// Case A: instructionIndex 0 is the non-Opal ATA create -> must NOT retry as AskTimeInPast
		let nonOpalSendCalls = 0
		const nonOpalLayer = world.makeWorkerLayer({
			sponsor: {
				getSponsorBalances: balancesWithMissingAta,
				sendTransaction: (_payer, instructions) => {
					expect(instructions).toHaveLength(2)
					expect(instructions[0]?.programAddress).not.toBe(OPAL_PROGRAM_ADDRESS)
					expect(instructions[1]?.programAddress).toBe(OPAL_PROGRAM_ADDRESS)
					nonOpalSendCalls += 1
					return Effect.succeed('1'.repeat(64) as Signature)
				},
				getSignatureStatus: () =>
					Effect.succeed({
						failed: 'InstructionError',
						customErrorCode: OPAL_ERROR__ASK_TIME_IN_PAST,
						instructionIndex: 0,
					}),
			},
		})
		const nonOpalRes = await postJson('/api/sponsor/create-question', validCreateBody(), nonOpalLayer)
		expect(nonOpalRes.status).toBe(400)
		expect(((await nonOpalRes.json()) as ApiErrorResponse).error.code).toBe('OPAL_ERROR')
		expect(nonOpalSendCalls).toBe(1)

		// Case B: instructionIndex 1 is Opal create_question -> must retry and succeed
		let opalSendCalls = 0
		const opalLayer = world.makeWorkerLayer({
			sponsor: {
				getSponsorBalances: balancesWithMissingAta,
				sendTransaction: (payer, instructions) => {
					expect(instructions).toHaveLength(2)
					expect(instructions[0]?.programAddress).not.toBe(OPAL_PROGRAM_ADDRESS)
					expect(instructions[1]?.programAddress).toBe(OPAL_PROGRAM_ADDRESS)
					opalSendCalls += 1
					if (opalSendCalls === 2) {
						world.executeInstructions(instructions, payer.address)
					}
					return Effect.succeed((opalSendCalls === 1 ? '1' : '2').repeat(64) as Signature)
				},
				getSignatureStatus: () =>
					Effect.succeed(
						opalSendCalls === 1
							? {
									failed: 'InstructionError',
									customErrorCode: OPAL_ERROR__ASK_TIME_IN_PAST,
									instructionIndex: 1,
								}
							: ('confirmed' as const),
					),
			},
		})
		const opalRes = await postJson('/api/sponsor/create-question', validCreateBody(), opalLayer)
		expect(opalRes.status).toBe(200)
		expect(opalSendCalls).toBe(2)
	})

	it('/api/rpc enforces Origin, Content-Type, body size, batch size, and weighted per-IP/global rate limits', async () => {
		const world = await LiteSvmWorld.create()
		const layer = world.makeWorkerLayer()
		const rpcReq = { jsonrpc: '2.0', id: 1, method: 'getSlot', params: [] }

		const missingOrigin = await postJson('/api/rpc', rpcReq, layer, '198.51.100.1', { origin: undefined })
		expect(missingOrigin.status).toBe(403)
		expect(((await missingOrigin.json()) as ApiErrorResponse).error.code).toBe('BAD_REQUEST')

		const crossOrigin = await postJson('/api/rpc', rpcReq, layer, '198.51.100.1', {
			origin: 'https://evil.example',
		})
		expect(crossOrigin.status).toBe(403)
		expect(((await crossOrigin.json()) as ApiErrorResponse).error.code).toBe('BAD_REQUEST')

		const badContentType = await postJson('/api/rpc', rpcReq, layer, '198.51.100.1', {
			'content-type': 'text/plain',
		})
		expect(badContentType.status).toBe(415)
		expect(((await badContentType.json()) as ApiErrorResponse).error.code).toBe('BAD_REQUEST')

		const hugeRpcBody = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getSlot', params: ['x'.repeat(256 * 1024)] })
		const tooLarge = await postJson('/api/rpc', hugeRpcBody, layer)
		expect(tooLarge.status).toBe(413)
		expect(((await tooLarge.json()) as ApiErrorResponse).error.code).toBe('BAD_REQUEST')

		const batch11 = Array.from({ length: 11 }, (_, i) => ({ jsonrpc: '2.0', id: i + 1, method: 'getSlot', params: [] }))
		const batchTooBig = await postJson('/api/rpc', batch11, layer)
		expect(batchTooBig.status).toBe(400)
		expect(((await batchTooBig.json()) as ApiErrorResponse).error.code).toBe('BAD_REQUEST')

		const rlLayer = world.makeWorkerLayer({
			env: { MAX_RPC_PER_MINUTE: '5', MAX_RPC_PER_DAY: '7' },
			rateLimitLayer: makeInMemoryRateLimitStoreLayer(),
		})
		const makeBatch = (n: number) =>
			Array.from({ length: n }, (_, i) => ({ jsonrpc: '2.0', id: i + 1, method: 'getSlot', params: [] }))

		await runWithTestClock(
			(clockLayer) =>
				Effect.gen(function* () {
					const ip1 = '198.51.100.120'
					const ip2 = '198.51.100.121'

					const r1 = yield* Effect.promise(() => postJson('/api/rpc', makeBatch(3), clockLayer, ip1))
					expect(r1.status).toBe(200)

					const blockedMin = yield* Effect.promise(() => postJson('/api/rpc', makeBatch(3), clockLayer, ip1))
					expect(blockedMin.status).toBe(429)
					expect(((yield* Effect.promise(() => blockedMin.json())) as ApiErrorResponse).error.code).toBe('RATE_LIMITED')

					const r2 = yield* Effect.promise(() => postJson('/api/rpc', makeBatch(2), clockLayer, ip1))
					expect(r2.status).toBe(200)

					yield* TestClock.adjust('1 minute')
					const r3 = yield* Effect.promise(() => postJson('/api/rpc', makeBatch(2), clockLayer, ip1))
					expect(r3.status).toBe(200)

					const blockedDay = yield* Effect.promise(() => postJson('/api/rpc', rpcReq, clockLayer, ip2))
					expect(blockedDay.status).toBe(429)
					expect(((yield* Effect.promise(() => blockedDay.json())) as ApiErrorResponse).error.code).toBe('RATE_LIMITED')

					yield* TestClock.adjust('24 hours')
					const afterDay = yield* Effect.promise(() => postJson('/api/rpc', makeBatch(2), clockLayer, ip2))
					expect(afterDay.status).toBe(200)
				}),
			rlLayer,
		)
	})

	it('/api/sponsor/* and /api/upload-spec refuse a failed or unconfigured Turnstile check, non-JSON Content-Type, cross-origin Origin, and oversized bodies', async () => {
		const world = await LiteSvmWorld.create()
		const layer = world.makeWorkerLayer()
		const turnstileFailLayer = world.makeWorkerLayer({
			turnstile: { verify: () => Effect.fail(new TurnstileFailedError({ message: 'Forbidden' })) },
		})
		const turnstileUnconfiguredLayer = Layer.mergeAll(layer, makeLiveTurnstileLayer(UNUSED_ENV))
		const spec = PRESETS['world-cup-2026'].specification
		const txAddr = otherAddress()

		const endpoints: ReadonlyArray<[string, unknown]> = [
			['/api/upload-spec', { specification: spec }],
			['/api/sponsor/create-question', validCreateBody()],
			['/api/sponsor/request-attempt', { question: txAddr }],
			['/api/sponsor/veto', { question: txAddr, creatorToken: 'tok' }],
			['/api/sponsor/overrule', { question: txAddr, outcome: 0, creatorToken: 'tok' }],
			['/api/sponsor/attest', { question: txAddr, answer: { kind: 'Void' }, creatorToken: 'tok' }],
			['/api/sponsor/finalize', { question: txAddr }],
			['/api/sponsor/void-after-deadline', { question: txAddr }],
		]

		for (const [path, body] of endpoints) {
			const failedTurnstile = await postJson(path, body, turnstileFailLayer)
			expect(failedTurnstile.status).toBe(403)
			expect(((await failedTurnstile.json()) as ApiErrorResponse).error.code).toBe('TURNSTILE_FAILED')

			const unconfiguredTurnstile = await postJson(path, body, turnstileUnconfiguredLayer)
			expect(unconfiguredTurnstile.status).toBe(503)
			expect(((await unconfiguredTurnstile.json()) as ApiErrorResponse).error.code).toBe('TURNSTILE_FAILED')

			const badType = await postJson(path, body, layer, '198.51.100.1', { 'content-type': 'text/plain' })
			expect(badType.status).toBe(415)
			expect(((await badType.json()) as ApiErrorResponse).error.code).toBe('BAD_REQUEST')

			const badOrigin = await postJson(path, body, layer, '198.51.100.1', { origin: 'https://evil.example' })
			expect(badOrigin.status).toBe(403)
			expect(((await badOrigin.json()) as ApiErrorResponse).error.code).toBe('BAD_REQUEST')
		}

		const over32KiB = await postJson(
			'/api/sponsor/create-question',
			JSON.stringify({ pad: 'x'.repeat(32 * 1024) }),
			layer,
		)
		expect(over32KiB.status).toBe(413)
		expect(((await over32KiB.json()) as ApiErrorResponse).error.code).toBe('BAD_REQUEST')

		const over256KiB = await postJson(
			'/api/upload-spec',
			JSON.stringify({ pad: 'x'.repeat(256 * 1024) }),
			layer,
		)
		expect(over256KiB.status).toBe(413)
		expect(((await over256KiB.json()) as ApiErrorResponse).error.code).toBe('BAD_REQUEST')
	})

	it('enforces global daily caps MAX_ATTEMPTS_PER_DAY and MAX_UPLOADS_PER_DAY with TestClock', async () => {
		const world = await LiteSvmWorld.create()
		const createRes = await postJson('/api/sponsor/create-question', validCreateBody(), world.makeWorkerLayer())
		expect(createRes.status).toBe(200)
		const { question } = (await createRes.json()) as { question: string }

		const attemptLayer = world.makeWorkerLayer({
			env: { MAX_ATTEMPTS_PER_HOUR: '1', MAX_ATTEMPTS_PER_DAY: '2' },
			rateLimitLayer: makeInMemoryRateLimitStoreLayer(),
		})
		await runWithTestClock(
			(clockLayer) =>
				Effect.gen(function* () {
					const ip1 = '198.51.100.130'
					const ip2 = '198.51.100.131'

					expect((yield* Effect.promise(() => postJson('/api/sponsor/request-attempt', { question }, clockLayer, ip1))).status).toBe(200)
					expect((yield* Effect.promise(() => postJson('/api/sponsor/request-attempt', { question }, clockLayer, ip1))).status).toBe(429)

					world.advanceTime(61n)
					yield* TestClock.adjust('1 hour')
					expect((yield* Effect.promise(() => postJson('/api/sponsor/request-attempt', { question }, clockLayer, ip1))).status).toBe(200)

					const dailyBlocked = yield* Effect.promise(() =>
						postJson('/api/sponsor/request-attempt', { question }, clockLayer, ip2),
					)
					expect(dailyBlocked.status).toBe(429)
					expect(((yield* Effect.promise(() => dailyBlocked.json())) as ApiErrorResponse).error.code).toBe('RATE_LIMITED')

					world.advanceTime(61n)
					yield* TestClock.adjust('24 hours')
					expect((yield* Effect.promise(() => postJson('/api/sponsor/request-attempt', { question }, clockLayer, ip2))).status).toBe(200)
				}),
			attemptLayer,
		)

		const spec = PRESETS['world-cup-2026'].specification
		const uploadLayer = world.makeWorkerLayer({
			env: { MAX_QUESTIONS_PER_HOUR: '1', MAX_UPLOADS_PER_DAY: '21' },
			rateLimitLayer: makeInMemoryRateLimitStoreLayer(),
		})
		await runWithTestClock(
			(clockLayer) =>
				Effect.gen(function* () {
					const ip1 = '198.51.100.140'
					const ip2 = '198.51.100.141'

					for (let i = 0; i < 20; i++) {
						expect((yield* Effect.promise(() => postJson('/api/upload-spec', { specification: spec }, clockLayer, ip1))).status).toBe(200)
					}
					expect((yield* Effect.promise(() => postJson('/api/upload-spec', { specification: spec }, clockLayer, ip1))).status).toBe(429)

					yield* TestClock.adjust('1 hour')
					expect((yield* Effect.promise(() => postJson('/api/upload-spec', { specification: spec }, clockLayer, ip1))).status).toBe(200)

					const dailyBlocked = yield* Effect.promise(() =>
						postJson('/api/upload-spec', { specification: spec }, clockLayer, ip2),
					)
					expect(dailyBlocked.status).toBe(429)
					expect(((yield* Effect.promise(() => dailyBlocked.json())) as ApiErrorResponse).error.code).toBe('RATE_LIMITED')

					yield* TestClock.adjust('24 hours')
					expect((yield* Effect.promise(() => postJson('/api/upload-spec', { specification: spec }, clockLayer, ip2))).status).toBe(200)
				}),
			uploadLayer,
		)
	})

	it('GET /api/spec/:txId cancels unbounded streams exceeding MAX_SPECIFICATION_LENGTH early and returns 502', async () => {
		const world = await LiteSvmWorld.create()
		const liveArweaveWorkerLayer = Layer.mergeAll(
			world.makeWorkerLayer({ env: { ARWEAVE_GATEWAYS: PRIMARY_ARWEAVE_GATEWAY } }),
			makeLiveArweaveLayer(),
		)

		const originalFetch = globalThis.fetch
		let pullCount = 0
		let cancelled = false
		globalThis.fetch = async () => {
			const stream = new ReadableStream<Uint8Array>({
				pull(controller) {
					pullCount += 1
					controller.enqueue(new Uint8Array(1024).fill(0x61))
				},
				cancel() {
					cancelled = true
				},
			})
			return new Response(stream, { status: 200 })
		}

		try {
			const res = await getReq(`/api/spec/${TEST_TX_ID}`, liveArweaveWorkerLayer)
			expect(res.status).toBe(502)
			expect(((await res.json()) as ApiErrorResponse).error.code).toBe('GATEWAY_UNAVAILABLE')
			expect(cancelled).toBe(true)
			expect(pullCount).toBeLessThanOrEqual(6)
		} finally {
			globalThis.fetch = originalFetch
		}
	})

	it('sanitizes internal 500 errors and unhandled defects without leaking upstream URLs or API keys', async () => {
		const world = await LiteSvmWorld.create()
		const secretRpcUrl = 'https://devnet.helius-rpc.com/?api-key=TOP_SECRET_KEY'
		const liveSponsorLayer = Layer.mergeAll(
			world.makeWorkerLayer({ env: { DEVNET_RPC_URL: secretRpcUrl } }),
			makeLiveSolanaSponsorLayer({ ...UNUSED_ENV, DEVNET_RPC_URL: secretRpcUrl }),
		)
		const defectLayer = world.makeWorkerLayer({
			sponsor: {
				fetchHealthAccounts: () => Effect.die(new Error(`boom ${secretRpcUrl}`)),
			},
		})

		const originalFetch = globalThis.fetch
		const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
		globalThis.fetch = async () => {
			throw new Error(`fetch failed calling ${secretRpcUrl}`)
		}

		try {
			const res = await getReq('/api/health', liveSponsorLayer)
			expect(res.status).toBe(500)
			const rawText = await res.text()
			expect(rawText).not.toContain('TOP_SECRET_KEY')
			expect(JSON.parse(rawText) as ApiErrorResponse).toEqual({
				error: { code: 'INTERNAL_ERROR', message: 'Internal server error' },
			})

			const defectRes = await getReq('/api/health', defectLayer)
			expect(defectRes.status).toBe(500)
			const defectText = await defectRes.text()
			expect(defectText).not.toContain('TOP_SECRET_KEY')
			expect(JSON.parse(defectText) as ApiErrorResponse).toEqual({
				error: { code: 'INTERNAL_ERROR', message: 'Internal server error' },
			})
		} finally {
			consoleErrorSpy.mockRestore()
			globalThis.fetch = originalFetch
		}
	})

	it('/api/sponsor/create-question accepts a Panel with the default members', async () => {
		const world = await LiteSvmWorld.create()
		const res = await postJson(
			'/api/sponsor/create-question',
			validCreateBody({
				route: {
					kind: 'IndependentPanel',
					panel: { attemptInterval: 0, minimumConfidence: 6700, members: null, threshold: null },
				},
			}),
			world.makeWorkerLayer(),
		)
		expect(res.status).toBe(200)
	})

	it('a creation unconfirmed when the wait ends still returns a creatorToken that can Veto', async () => {
		const world = await LiteSvmWorld.create()
		const unconfirmedLayer = world.makeWorkerLayer({
			sponsor: { getSignatureStatus: () => Effect.succeed('pending' as const) },
		})
		const body = validCreateBody({
			route: { kind: 'ReviewedPanel', panel: null, reviewer: world.sponsorSigner.address, reviewerCanOverrule: true, reviewWindow: 60 },
		})
		const res = await runWithTestClock(
			(clockLayer) => postAdvancingTestClock('/api/sponsor/create-question', body, clockLayer),
			unconfirmedLayer,
		)
		expect(res.status).toBe(200)
		const created = (await res.json()) as CreateQuestionResponse
		expect(created.confirmed).toBe(false)
		expect(created.ready).toBe(false)

		const veto = await postJson(
			'/api/sponsor/veto',
			{ question: created.question, creatorToken: created.creatorToken },
			world.makeWorkerLayer(),
		)
		expect(veto.status).toBe(200)
	})

	it.each([
		{ name: 'an unconfirmed creation returns without reading the cluster clock', confirmed: false },
		{ name: 'a confirmed creation returns when the cluster clock read stalls', confirmed: true },
	] satisfies Array<{ name: string; confirmed: boolean }>)('with an explicit Ask time, $name', async ({ confirmed }) => {
		const world = await LiteSvmWorld.create()
		const layer = world.makeWorkerLayer({
			sponsor: {
				...(confirmed ? {} : { getSignatureStatus: () => Effect.succeed('pending' as const) }),
				getClusterTime: () => Effect.never,
			},
		})
		const body = validCreateBody({ askTime: (world.getClusterTime() + 60n).toString() })
		const res = await runWithTestClock(
			(clockLayer) => postAdvancingTestClock('/api/sponsor/create-question', body, clockLayer),
			layer,
		)
		expect(res.status).toBe(200)
		const created = (await res.json()) as CreateQuestionResponse
		expect(created.confirmed).toBe(confirmed)
		expect(created.ready).toBe(false)
		expect(created.creatorToken).toBeTruthy()
	}, 10_000)

	it('/api/health and the Arweave reads share the RPC and gateway rate limits', async () => {
		const world = await LiteSvmWorld.create()
		const layer = world.makeWorkerLayer({
			env: { MAX_RPC_PER_MINUTE: '3', MAX_GATEWAY_READS_PER_MINUTE: '1' },
			rateLimitLayer: makeInMemoryRateLimitStoreLayer(),
		})
		// /api/health costs two RPC reads.
		expect((await getReq('/api/health', layer)).status).toBe(200)
		expect((await getReq('/api/health', layer)).status).toBe(429)
		expect((await postJson('/api/rpc', { jsonrpc: '2.0', id: 1, method: 'getSlot', params: [] }, layer)).status).toBe(200)

		expect((await getReq(`/api/gateway-check/${TEST_TX_ID}?length=1&sha256=${'0'.repeat(64)}`, layer)).status).toBe(200)
		expect((await getReq(`/api/spec/${TEST_TX_ID}`, layer)).status).toBe(429)
	})

	it("a day's limit counts a request for the full day when the limiter stores requests together", async () => {
		const world = await LiteSvmWorld.create()
		const layer = world.makeWorkerLayer({
			env: { MAX_RPC_PER_MINUTE: '100000', MAX_RPC_PER_DAY: '1001' },
			rateLimitLayer: makeInMemoryRateLimitStoreLayer(),
		})
		// Above 1,000 a day, the limiter stores requests together per 86.4 seconds. These land in the last millisecond of such a period.
		const periodMs = 86_400
		const dayMs = 86_400_000
		const lastMillisecondOfPeriod = (Math.floor(1_700_000_000_000 / periodMs) + 2) * periodMs - 1
		const getSlots = (count: number) =>
			Array.from({ length: count }, (_, index) => ({ jsonrpc: '2.0', id: index + 1, method: 'getSlot', params: [] }))
		await runWithTestClock(
			(clockLayer) =>
				Effect.gen(function* () {
					yield* TestClock.setTime(lastMillisecondOfPeriod)
					for (let batch = 0; batch < 100; batch++) {
						expect((yield* Effect.promise(() => postJson('/api/rpc', getSlots(10), clockLayer))).status).toBe(200)
					}
					expect((yield* Effect.promise(() => postJson('/api/rpc', getSlots(1), clockLayer))).status).toBe(200)

					yield* TestClock.adjust(dayMs - periodMs + 2)
					expect((yield* Effect.promise(() => postJson('/api/rpc', getSlots(1), clockLayer))).status).toBe(429)

					yield* TestClock.adjust(periodMs)
					expect((yield* Effect.promise(() => postJson('/api/rpc', getSlots(1), clockLayer))).status).toBe(200)
				}),
			layer,
		)
	})

	it.each([
		['the same IPv6 /64', '2001:db8:1:2::1', '2001:db8:1:2:ffff::9', 429],
		['another IPv6 /64', '2001:db8:1:2::1', '2001:db8:1:3::1', 200],
		['an IPv4-mapped address and its IPv4 address', '::ffff:198.51.100.7', '198.51.100.7', 429],
	] as const)('rate limits key %s together or apart', async (_name, firstIp, secondIp, secondStatus) => {
		const world = await LiteSvmWorld.create()
		const layer = world.makeWorkerLayer({
			env: { MAX_RPC_PER_MINUTE: '1' },
			rateLimitLayer: makeInMemoryRateLimitStoreLayer(),
		})
		const rpcRequest = { jsonrpc: '2.0', id: 1, method: 'getSlot', params: [] }
		expect((await postJson('/api/rpc', rpcRequest, layer, firstIp)).status).toBe(200)
		expect((await postJson('/api/rpc', rpcRequest, layer, secondIp)).status).toBe(secondStatus)
	})
})
