import { containsBytes, getBase64Encoder, type ReadonlyUint8Array } from '@solana/kit'
import { OPAL_PROGRAM_ADDRESS } from '../opal-client'

const PROGRAM_DATA_PREFIX = 'Program data: '

// The log lines that open and close a program's invocation, as Agave writes
// them. Base58 addresses are 32 to 44 characters long.
const invokePattern = /^Program ([1-9A-HJ-NP-Za-km-z]{32,44}) invoke \[\d+\]$/
const exitPattern = /^Program [1-9A-HJ-NP-Za-km-z]{32,44} (success|failed: .*)$/

// Agave stops logging once a transaction's logs reach its limit.
const TRUNCATED_LOG = 'Log truncated'

const base64 = getBase64Encoder()

export type LogEventHandler<Event = unknown> = {
	discriminator: ReadonlyUint8Array
	decode(data: ReadonlyUint8Array): Event
}

/**
 * The events Opal emitted in a transaction's logs that a handler takes, each
 * with the index the simulator gives it: its position among the `Program
 * data:` lines of every program in the transaction.
 */
export const findOpalEventsInLogs = <Event, Handler extends LogEventHandler<Event>>(
	logs: ReadonlyArray<string>,
	handlers: ReadonlyArray<Handler>,
): Array<{ handler: Handler; event: Event; eventIndex: number }> => {
	const invokedPrograms: Array<string> = []
	const events: Array<{ handler: Handler; event: Event; eventIndex: number }> = []
	let eventIndex = 0
	for (const log of logs) {
		if (log.startsWith(TRUNCATED_LOG)) {
			break
		}
		const invoked = invokePattern.exec(log)
		if (invoked) {
			invokedPrograms.push(invoked[1])
		} else if (exitPattern.test(log)) {
			invokedPrograms.pop()
		} else if (log.startsWith(PROGRAM_DATA_PREFIX)) {
			if (invokedPrograms.at(-1) === OPAL_PROGRAM_ADDRESS) {
				const data = base64.encode(log.slice(PROGRAM_DATA_PREFIX.length))
				const handler = handlers.find(({ discriminator }) => containsBytes(data, discriminator, 0))
				if (handler) {
					events.push({ handler, event: handler.decode(data), eventIndex })
				}
			}
			eventIndex += 1
		}
	}
	return events
}
