import { Clock, Effect } from 'effect'
import { type InternalWorkerError, RateLimitedError, type TurnstileFailedError } from './errors'
import { RateLimitStore, TurnstileService, WorkerEnv } from './services'
import type { Env } from './types'

const MINUTE_MS = 60_000
const HOUR_MS = 3_600_000
const DAY_MS = 86_400_000

export const getClientIp = (request: Request): string => {
	const cfIp = request.headers.get('CF-Connecting-IP')?.trim()
	if (cfIp) return cfIp
	const forwarded = request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim()
	if (forwarded) return forwarded
	return '127.0.0.1'
}

// One host usually holds a whole IPv6 /64, so per-address limits key IPv6 by its /64 prefix.
const getRateLimitClientKey = (ip: string): string => {
	if (!ip.includes(':')) return ip
	// An IPv4-mapped IPv6 address such as ::ffff:203.0.113.7 is keyed by its IPv4 address.
	if (ip.includes('.')) return ip.slice(ip.lastIndexOf(':') + 1)
	const [head, tail = ''] = ip.split('::')
	const headGroups = head ? head.split(':') : []
	const tailGroups = tail ? tail.split(':') : []
	const groups = ip.includes('::')
		? [...headGroups, ...Array<string>(Math.max(0, 8 - headGroups.length - tailGroups.length)).fill('0'), ...tailGroups]
		: headGroups
	return `${groups
		.slice(0, 4)
		.map((group) => Number.parseInt(group || '0', 16).toString(16))
		.join(':')}::/64`
}

const parsePositiveInt = (raw: string | undefined, fallback: number): number => {
	const parsed = Number.parseInt(raw ?? '', 10)
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

type RateLimit = {
	readonly perClient: (env: Env) => number
	readonly perClientWindowMs: number
	readonly perDay: (env: Env) => number
}

// Each kind is limited per client address over its window and across all clients per day.
const RATE_LIMITS = {
	create: {
		perClient: (env) => parsePositiveInt(env.MAX_QUESTIONS_PER_HOUR, 10),
		perClientWindowMs: HOUR_MS,
		perDay: (env) => parsePositiveInt(env.MAX_QUESTIONS_PER_DAY, 120),
	},
	attempt: {
		perClient: (env) => parsePositiveInt(env.MAX_ATTEMPTS_PER_HOUR, 15),
		perClientWindowMs: HOUR_MS,
		perDay: (env) => parsePositiveInt(env.MAX_ATTEMPTS_PER_DAY, 250),
	},
	// A custom Question can take a few uploads to get its Specification right.
	upload: {
		perClient: (env) => Math.max(20, parsePositiveInt(env.MAX_QUESTIONS_PER_HOUR, 10) * 2),
		perClientWindowMs: HOUR_MS,
		perDay: (env) => parsePositiveInt(env.MAX_UPLOADS_PER_DAY, 240),
	},
	action: {
		perClient: (env) => parsePositiveInt(env.MAX_ACTIONS_PER_HOUR, 30),
		perClientWindowMs: HOUR_MS,
		perDay: (env) => parsePositiveInt(env.MAX_ACTIONS_PER_DAY, 300),
	},
	rpc: {
		perClient: (env) => parsePositiveInt(env.MAX_RPC_PER_MINUTE, 180),
		perClientWindowMs: MINUTE_MS,
		perDay: (env) => parsePositiveInt(env.MAX_RPC_PER_DAY, 50_000),
	},
	// Arweave gateway reads, which a custom Question's upload polls every few seconds.
	gateway: {
		perClient: (env) => parsePositiveInt(env.MAX_GATEWAY_READS_PER_MINUTE, 60),
		perClientWindowMs: MINUTE_MS,
		perDay: (env) => parsePositiveInt(env.MAX_GATEWAY_READS_PER_DAY, 20_000),
	},
} satisfies Record<string, RateLimit>

export type RateLimitKind = keyof typeof RATE_LIMITS

const consumeEffect = (
	key: string,
	limit: number,
	windowMs: number,
	scope: 'ip' | 'global',
	cost: number,
): Effect.Effect<void, RateLimitedError | InternalWorkerError, RateLimitStore> =>
	Effect.gen(function* () {
		const now = yield* Clock.currentTimeMillis
		const store = yield* RateLimitStore
		const result = yield* store.consumeSlot(key, limit, windowMs, now, cost)
		if (!result.allowed) {
			return yield* Effect.fail(
				new RateLimitedError({
					message: `Demo rate limit reached; try again in ${result.retryAfterSeconds} seconds`,
					retryAfterSeconds: result.retryAfterSeconds,
					scope,
				}),
			)
		}
	})

export const enforceRateLimit = (
	request: Request,
	kind: RateLimitKind,
	cost = 1,
): Effect.Effect<void, RateLimitedError | InternalWorkerError, WorkerEnv | RateLimitStore> =>
	Effect.gen(function* () {
		const env = yield* WorkerEnv
		const limit = RATE_LIMITS[kind]
		const clientKey = getRateLimitClientKey(getClientIp(request))
		yield* consumeEffect(`rl:${kind}:ip:${clientKey}`, limit.perClient(env), limit.perClientWindowMs, 'ip', cost)
		yield* consumeEffect(`rl:${kind}:global`, limit.perDay(env), DAY_MS, 'global', cost)
	})

export const enforceTurnstile = (
	token: string | undefined,
	request: Request,
): Effect.Effect<void, TurnstileFailedError, TurnstileService> =>
	Effect.gen(function* () {
		const turnstile = yield* TurnstileService
		yield* turnstile.verify(token, getClientIp(request))
	})
