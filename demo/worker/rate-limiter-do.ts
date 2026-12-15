type ConsumeRequest = {
	key: string
	limit: number
	windowMs: number
	now: number
	cost?: number
}

// A bucket holds the requests of one period and the time of the latest, so it expires only when every request in it has.
export type RateLimitBucket = [latestRequestTs: number, count: number]

export type ConsumeResult =
	| { readonly allowed: true }
	| { readonly allowed: false; readonly retryAfterSeconds: number }

const normalizeCost = (cost: number | undefined): number =>
	typeof cost === 'number' && Number.isFinite(cost) ? Math.max(1, Math.trunc(cost)) : 1

export const consumeCoalescedWindow = (
	stored: unknown,
	limit: number,
	windowMs: number,
	now: number,
	cost?: number,
): { readonly result: ConsumeResult; readonly buckets: Array<RateLimitBucket> } => {
	const normalizedCost = normalizeCost(cost)
	const bucketMs = limit > 1000 ? Math.max(1000, Math.floor(windowMs / 1000)) : 1
	const cutoff = now - windowMs
	const buckets: Array<RateLimitBucket> = []

	if (Array.isArray(stored)) {
		for (const entry of stored) {
			if (typeof entry === 'number' && Number.isFinite(entry)) {
				if (entry > cutoff) {
					buckets.push([entry, 1])
				}
			} else if (
				Array.isArray(entry) &&
				entry.length >= 2 &&
				typeof entry[0] === 'number' &&
				Number.isFinite(entry[0]) &&
				typeof entry[1] === 'number' &&
				Number.isFinite(entry[1]) &&
				entry[1] > 0 &&
				entry[0] > cutoff
			) {
				buckets.push([entry[0], entry[1]])
			}
		}
	}

	buckets.sort((a, b) => a[0] - b[0])

	let used = 0
	for (const [, count] of buckets) {
		used += count
	}

	if (used + normalizedCost > limit) {
		let freed = 0
		let releaseTs = now
		for (const [ts, count] of buckets) {
			freed += count
			if (used - freed + normalizedCost <= limit) {
				releaseTs = ts
				break
			}
		}
		const retryAfterSeconds = Math.max(1, Math.ceil((releaseTs + windowMs - now) / 1000))
		return {
			result: { allowed: false, retryAfterSeconds },
			buckets,
		}
	}

	const last = buckets[buckets.length - 1]
	if (last && Math.floor(last[0] / bucketMs) === Math.floor(now / bucketMs)) {
		buckets[buckets.length - 1] = [Math.max(last[0], now), last[1] + normalizedCost]
	} else {
		buckets.push([now, normalizedCost])
		if (last && last[0] > now) {
			buckets.sort((a, b) => a[0] - b[0])
		}
	}

	return {
		result: { allowed: true },
		buckets,
	}
}

export interface RateLimiterTransaction {
	get<T = unknown>(key: string): Promise<T | undefined>
	put<T>(key: string, value: T): Promise<void>
}

export interface RateLimiterState {
	blockConcurrencyWhile<T>(callback: () => Promise<T>): Promise<T>
	readonly storage: {
		transaction<T>(closure: (txn: RateLimiterTransaction) => Promise<T>): Promise<T>
	}
}

/**
 * Single-writer Durable Object enforcing atomic sliding-window rate limits per key.
 */
export class RateLimiterDurableObject {
	constructor(private readonly state: RateLimiterState) {}

	async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url)
		if (request.method !== 'POST' || url.pathname !== '/consume') {
			return new Response('Not Found', { status: 404 })
		}

		const { key, limit, windowMs, now, cost } = (await request.json()) as ConsumeRequest
		const result = await this.state.blockConcurrencyWhile(() =>
			this.state.storage.transaction(async (txn) => {
				const stored = await txn.get<unknown>(key)
				const { result, buckets } = consumeCoalescedWindow(stored, limit, windowMs, now, cost)
				await txn.put(key, buckets)
				return result
			}),
		)

		return new Response(JSON.stringify(result), {
			status: 200,
			headers: { 'content-type': 'application/json; charset=utf-8' },
		})
	}
}
