// Watches Opal's program logs and hands each event to the handler for its
// kind, one run at a time. It subscribes, then catches up on the transactions
// it may have missed, retries each RPC call, and retries a run that fails
// until one succeeds or it has retried three times.
import {
	createSolanaRpc,
	createSolanaRpcSubscriptions,
	type ReadonlyUint8Array,
	type Signature,
} from '@solana/kit'
import { OPAL_PROGRAM_ADDRESS } from '../opal-client'
import { ensureError } from '../errors'
import { hideApiKey } from './cli'
import { findOpalEventsInLogs } from './logs'

/** Where an event sits: its transaction, and the index the simulator gives it. */
export type EventLocation = { signature: Signature; eventIndex: number }

/**
 * One kind of run, started by one kind of Opal event. Its methods use method
 * syntax so that handlers of different events fit in one list.
 */
export type EventHandler<Event> = {
	// The event's Anchor discriminator.
	discriminator: ReadonlyUint8Array
	decode(data: ReadonlyUint8Array): Event
	describe(event: Event): string
	/** Why the run is no longer worth doing, or `undefined` if it is. */
	getReasonToSkip(event: Event): Promise<string | undefined>
	/** Runs it, throwing if the run fails. */
	run(event: Event, location: EventLocation): Promise<void>
}

export type WatcherStatus = { connected: boolean }

export type WatcherOptions = {
	rpcUrl: string
	rpcSubscriptionsUrl: string
	handlers: Array<EventHandler<unknown>>
	onStatusChange?: (status: WatcherStatus) => void
}

// An event older than this can still be worth running.
const CATCH_UP_SECONDS = 24 * 60 * 60

// A reconnect catches up from a little before what it last saw, since the
// machine's clock and the chain's block times differ.
const CATCH_UP_MARGIN_SECONDS = 60

const RECONNECT_DELAY_MILLISECONDS = 5000

// The waits before each retry of an RPC call.
const RPC_RETRY_DELAYS_MILLISECONDS = [1000, 2000, 4000, 8000, 16_000]

// The waits before each retry of a failed run.
const RUN_RETRY_DELAYS_MILLISECONDS = [5000, 15_000, 45_000]

const sleep = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds))

const getUnixTime = () => Math.floor(Date.now() / 1000)

const describeError = (thrownObject: unknown) => hideApiKey(ensureError(thrownObject))

/** Calls `send`, retrying with backoff while it throws. */
const retryRpc = async <T>(description: string, send: () => Promise<T>): Promise<T> => {
	for (const delay of RPC_RETRY_DELAYS_MILLISECONDS) {
		try {
			return await send()
		} catch (thrownObject) {
			console.error(`${description} failed; retrying in ${delay / 1000} seconds:`, describeError(thrownObject))
			await sleep(delay)
		}
	}
	return send()
}

type FoundEvent = { handler: EventHandler<unknown>; event: unknown; eventIndex: number }

/** Watches Opal until the process ends, reconnecting whenever the subscription ends. */
export const watchOpal = async ({
	rpcUrl,
	rpcSubscriptionsUrl,
	handlers,
	onStatusChange,
}: WatcherOptions): Promise<never> => {
	const rpc = createSolanaRpc(rpcUrl)
	const rpcSubscriptions = createSolanaRpcSubscriptions(rpcSubscriptionsUrl)

	// Each event, as `<transaction signature>:<event index>`, that this process
	// has queued and not given up on: waiting to run or be retried, or handled.
	// Catch-up overlaps the subscription, so the same event can arrive twice,
	// and its second copy is dropped. An event given up on leaves the set, so a
	// later catch-up can run it again.
	const takenEvents = new Set<string>()

	// A Unix time before which every transaction is known to have been queued.
	// A reconnect catches up from there rather than from a day back.
	let caughtUpTo = getUnixTime() - CATCH_UP_SECONDS

	// Runs one task at a time, in the order they were queued. A task that
	// throws is logged, and the next one still runs.
	let queue = Promise.resolve()

	const enqueue = (task: () => Promise<void>) => {
		queue = queue.then(task).catch((thrownObject) => console.error('A queued task failed:', describeError(thrownObject)))
	}

	/**
	 * Runs the event's handler unless the run is no longer worth doing. A run
	 * that fails goes back to the end of the queue after its retry's delay, so it
	 * holds up no other event meanwhile.
	 */
	const handle = async ({ handler, event, eventIndex }: FoundEvent, signature: Signature, retry = 0) => {
		const eventKey = `${signature}:${eventIndex}`
		const description = `${handler.describe(event)} (transaction ${signature}, event ${eventIndex})`
		try {
			const reason = await retryRpc(`Checking ${description}`, () => handler.getReasonToSkip(event))
			if (reason !== undefined) {
				console.log(`Skipping ${description}: ${reason}`)
				return
			}
			console.log(`Running ${description}`)
			await handler.run(event, { signature, eventIndex })
			return
		} catch (thrownObject) {
			console.error(`Running ${description} failed:`, describeError(thrownObject))
		}
		const delay = RUN_RETRY_DELAYS_MILLISECONDS[retry]
		if (delay === undefined) {
			console.error(`Giving up on ${description} after ${retry} retries`)
			takenEvents.delete(eventKey)
			return
		}
		console.log(`Retrying ${description} in ${delay / 1000} seconds`)
		setTimeout(() => enqueue(() => handle({ handler, event, eventIndex }, signature, retry + 1)), delay)
	}

	const queueTransaction = (signature: Signature, logs: ReadonlyArray<string>) => {
		enqueue(async () => {
			for (const found of findOpalEventsInLogs(logs, handlers)) {
				const eventKey = `${signature}:${found.eventIndex}`
				if (!takenEvents.has(eventKey)) {
					takenEvents.add(eventKey)
					await handle(found, signature)
				}
			}
		})
	}

	/** Opal's successful transactions since `since`, a Unix time, oldest first. */
	const getRecentTransactions = async (since: number) => {
		const transactions: Array<{ signature: Signature; blockTime: number }> = []
		let before: Signature | undefined
		while (true) {
			// Newest first, up to 1,000 at a time.
			const page = await retryRpc("Listing Opal's transactions", () =>
				rpc.getSignaturesForAddress(OPAL_PROGRAM_ADDRESS, { before, commitment: 'confirmed' }).send(),
			)
			for (const { signature, blockTime, err } of page) {
				// The RPC may not know when a transaction landed; such a transaction is skipped.
				if (blockTime !== null && blockTime >= since && err === null) {
					transactions.push({ signature, blockTime: Number(blockTime) })
				}
			}
			if (page.length === 0 || page.some(({ blockTime }) => blockTime !== null && blockTime < since)) {
				return transactions.reverse()
			}
			before = page[page.length - 1].signature
		}
	}

	const catchUp = async () => {
		// Every transaction before this was listed, and is queued once catch-up ends.
		const listedAt = getUnixTime()
		for (const { signature, blockTime } of await getRecentTransactions(caughtUpTo - CATCH_UP_MARGIN_SECONDS)) {
			const transaction = await retryRpc(`Fetching transaction ${signature}`, async () => {
				const fetched = await rpc
					.getTransaction(signature, { commitment: 'confirmed', encoding: 'json', maxSupportedTransactionVersion: 0 })
					.send()
				// An RPC can list a transaction before it serves it.
				if (fetched === null) {
					throw new Error(`The RPC doesn't have transaction ${signature} yet`)
				}
				return fetched
			})
			queueTransaction(signature, transaction.meta?.logMessages ?? [])
			caughtUpTo = Math.max(caughtUpTo, blockTime)
		}
		caughtUpTo = Math.max(caughtUpTo, listedAt)
	}

	/**
	 * Subscribes to Opal's logs and queues each new transaction until the
	 * subscription ends, catching up meanwhile. Subscribing before catching up
	 * means no transaction falls between the two.
	 */
	const watch = async () => {
		const abortController = new AbortController()
		let caughtUp = false
		try {
			const notifications = await rpcSubscriptions
				.logsNotifications({ mentions: [OPAL_PROGRAM_ADDRESS] }, { commitment: 'confirmed' })
				.subscribe({ abortSignal: abortController.signal })
			// Kit drops notifications that arrive before anything reads them, so the
			// watcher reads them while it catches up, not after.
			const queueNotifications = async () => {
				for await (const { value } of notifications) {
					if (value.err === null) {
						queueTransaction(value.signature, value.logs)
					}
					// Once caught up, a notification shows the subscription delivered
					// every transaction until now. A subscription can stop delivering
					// long before it is seen to end, so nothing else moves the position.
					if (caughtUp) {
						caughtUpTo = Math.max(caughtUpTo, getUnixTime())
					}
				}
			}
			const catchUpAndAnnounce = async () => {
				await catchUp()
				// A catch-up can finish after its subscription failed and the reconnect loop reported it.
				if (abortController.signal.aborted) return
				caughtUp = true
				onStatusChange?.({ connected: true })
				// The host only: the rest of the URL may hold an API key.
				console.log(`Watching Opal's logs at ${new URL(rpcSubscriptionsUrl).host}`)
			}
			await Promise.all([queueNotifications(), catchUpAndAnnounce()])
		} finally {
			abortController.abort()
		}
	}

	while (true) {
		try {
			await watch()
			console.error("The subscription to Opal's logs ended; reconnecting")
			onStatusChange?.({ connected: false })
		} catch (thrownObject) {
			console.error("Watching Opal's logs failed; reconnecting:", describeError(thrownObject))
			onStatusChange?.({ connected: false })
		}
		await sleep(RECONNECT_DELAY_MILLISECONDS)
	}
}
