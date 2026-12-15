import { type Address, isAddress, type ReadonlyUint8Array } from '@solana/kit'
import { z } from 'zod'
import { findOpalEventsInLogs, type LogEventHandler } from '../../../workflow/answer-question/devnet/logs'
import {
	ANSWER_POSTED_EVENT_DISCRIMINATOR,
	type AnswerPostedEvent,
	ATTEMPT_REQUESTED_EVENT_DISCRIMINATOR,
	type AttemptRequestedEvent,
	DEFAULT_MINIMUM_CONFIDENCE,
	FINALIZED_EVENT_DISCRIMINATOR,
	type FinalizedEvent,
	getAnswerPostedEventDecoder,
	getAttemptRequestedEventDecoder,
	getFinalizedEventDecoder,
	getOverruledEventDecoder,
	getReportAcceptedEventDecoder,
	getVetoedEventDecoder,
	MAX_ATTEMPT_INTERVAL,
	MAX_DEADLINE_AFTER_ASK_TIME,
	MAX_MINIMUM_CONFIDENCE,
	MAX_OUTCOME_COUNT,
	MAX_PANEL_MEMBERS,
	MAX_REVIEW_WINDOW,
	MAX_SPECIFICATION_LENGTH,
	MIN_ATTEMPT_INTERVAL,
	MIN_DEADLINE_AFTER_ASK_TIME,
	MIN_MINIMUM_CONFIDENCE,
	MIN_OUTCOME_COUNT,
	MIN_REVIEW_WINDOW,
	MIN_SPECIFICATION_LENGTH,
	OVERRULED_EVENT_DISCRIMINATOR,
	type OverruledEvent,
	REPORT_ACCEPTED_EVENT_DISCRIMINATOR,
	type ReportAcceptedEvent,
	VETOED_EVENT_DISCRIMINATOR,
	type VetoedEvent,
} from '../../../workflow/answer-question/opal-client'

export const DEMO_DEFAULTS = {
	attemptInterval: 0n,
	reviewWindow: 60n,
	reviewerCanOverrule: true,
	minimumConfidence: DEFAULT_MINIMUM_CONFIDENCE,
} as const

/** Formats basis points (e.g. 6700 -> "67%", 6750 -> "67.5%"). */
export const formatConfidenceBps = (bps: number): string => {
	const percent = (bps / 100).toFixed(2).replace(/\.?0+$/, '')
	return `${percent}%`
}

export const explorerTxUrl = (signature: string): string =>
	`https://explorer.solana.com/tx/${signature}?cluster=devnet`

export const explorerAddressUrl = (addr: string): string =>
	`https://explorer.solana.com/address/${addr}?cluster=devnet`

export const arweaveRawUrl = (txId: string, gateway = 'https://arweave.net'): string =>
	`${gateway.replace(/\/+$/, '')}/raw/${txId}`

export const ARWEAVE_TX_ID_REGEX = /^[A-Za-z0-9_-]{43}$/

export const bytesToHex = (bytes: ReadonlyUint8Array | ArrayLike<number>): string =>
	Array.from(Uint8Array.from(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('')

export const hexToBytes = (hex: string): Uint8Array => {
	if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) {
		throw new Error('Invalid hex string')
	}
	const bytes = new Uint8Array(hex.length / 2)
	for (let i = 0; i < bytes.length; i++) {
		bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
	}
	return bytes
}

export const encodeBase64Url = (bytes: Uint8Array): string => {
	let binary = ''
	for (const byte of bytes) {
		binary += String.fromCharCode(byte)
	}
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export const decodeBase64Url = (text: string): Uint8Array => {
	const base64 = text.replace(/-/g, '+').replace(/_/g, '/')
	return Uint8Array.from(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')), (character) =>
		character.charCodeAt(0),
	)
}

// An Arweave transaction ID is its 32 bytes in unpadded base64url.
export const encodeArweaveTxId = (bytes: ReadonlyUint8Array | ArrayLike<number>): string => {
	const raw = Uint8Array.from(bytes)
	if (raw.length !== 32) {
		throw new Error(`Expected 32-byte Arweave transaction ID, got ${raw.length} bytes`)
	}
	return encodeBase64Url(raw)
}

export const decodeArweaveTxId = (txId: string): Uint8Array => {
	if (!ARWEAVE_TX_ID_REGEX.test(txId)) {
		throw new Error(`Invalid Arweave transaction ID: ${txId}`)
	}
	return decodeBase64Url(txId)
}

export type DecodedOpalEvent =
	| { kind: 'AttemptRequested'; eventIndex: number; data: AttemptRequestedEvent }
	| { kind: 'ReportAccepted'; eventIndex: number; data: ReportAcceptedEvent }
	| { kind: 'AnswerPosted'; eventIndex: number; data: AnswerPostedEvent }
	| { kind: 'Vetoed'; eventIndex: number; data: VetoedEvent }
	| { kind: 'Overruled'; eventIndex: number; data: OverruledEvent }
	| { kind: 'Finalized'; eventIndex: number; data: FinalizedEvent }

type DecodedOpalEventPayload =
	| { kind: 'AttemptRequested'; data: AttemptRequestedEvent }
	| { kind: 'ReportAccepted'; data: ReportAcceptedEvent }
	| { kind: 'AnswerPosted'; data: AnswerPostedEvent }
	| { kind: 'Vetoed'; data: VetoedEvent }
	| { kind: 'Overruled'; data: OverruledEvent }
	| { kind: 'Finalized'; data: FinalizedEvent }

const attemptRequestedDecoder = getAttemptRequestedEventDecoder()
const reportAcceptedDecoder = getReportAcceptedEventDecoder()
const answerPostedDecoder = getAnswerPostedEventDecoder()
const vetoedDecoder = getVetoedEventDecoder()
const overruledDecoder = getOverruledEventDecoder()
const finalizedDecoder = getFinalizedEventDecoder()

const opalLogHandlers: ReadonlyArray<LogEventHandler<DecodedOpalEventPayload>> = [
	{
		discriminator: ATTEMPT_REQUESTED_EVENT_DISCRIMINATOR,
		decode: (data) => ({ kind: 'AttemptRequested', data: attemptRequestedDecoder.decode(data) }),
	},
	{
		discriminator: REPORT_ACCEPTED_EVENT_DISCRIMINATOR,
		decode: (data) => ({ kind: 'ReportAccepted', data: reportAcceptedDecoder.decode(data) }),
	},
	{
		discriminator: ANSWER_POSTED_EVENT_DISCRIMINATOR,
		decode: (data) => ({ kind: 'AnswerPosted', data: answerPostedDecoder.decode(data) }),
	},
	{
		discriminator: VETOED_EVENT_DISCRIMINATOR,
		decode: (data) => ({ kind: 'Vetoed', data: vetoedDecoder.decode(data) }),
	},
	{
		discriminator: OVERRULED_EVENT_DISCRIMINATOR,
		decode: (data) => ({ kind: 'Overruled', data: overruledDecoder.decode(data) }),
	},
	{
		discriminator: FINALIZED_EVENT_DISCRIMINATOR,
		decode: (data) => ({ kind: 'Finalized', data: finalizedDecoder.decode(data) }),
	},
]

/** Decodes every Opal Anchor event emitted inside a transaction's logs. */
export const decodeOpalEventsFromLogs = (logs: readonly string[]): Array<DecodedOpalEvent> =>
	findOpalEventsInLogs<DecodedOpalEventPayload, LogEventHandler<DecodedOpalEventPayload>>(logs, opalLogHandlers).map(
		({ event, eventIndex }) => ({
			...event,
			eventIndex,
		}),
	)

export const solanaAddressSchema = z
	.string()
	.refine((value) => isAddress(value), 'Must be a valid Solana address')

export const arweaveTxIdSchema = z
	.string()
	.regex(ARWEAVE_TX_ID_REGEX, 'Must be a 43-character Arweave transaction ID')

export const sha256HexSchema = z
	.string()
	.regex(/^[0-9a-f]{64}$/i, 'Must be a 64-character hex SHA-256 digest')

export const MAX_I64 = (1n << 63n) - 1n

// zod runs refinements on input that already failed the union, so the refinements convert
// through toBigInt rather than BigInt, which throws on "1.5" or "nope".
const toBigInt = (value: unknown): bigint | null => {
	if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : null
	return typeof value === 'string' && /^\d+$/.test(value) ? BigInt(value) : null
}

const integerInRange = (min: bigint, max: bigint, message: string) =>
	z.union([z.number().int().nonnegative(), z.string().regex(/^\d+$/)]).refine((value) => {
		const integer = toBigInt(value)
		return integer !== null && integer >= min && integer <= max
	}, message)

export const panelConfigInputSchema = z.object({
	attemptInterval: integerInRange(
		MIN_ATTEMPT_INTERVAL,
		MAX_ATTEMPT_INTERVAL,
		`attemptInterval must be from ${MIN_ATTEMPT_INTERVAL} to ${MAX_ATTEMPT_INTERVAL}`,
	),
	minimumConfidence: z.number().int().min(MIN_MINIMUM_CONFIDENCE).max(MAX_MINIMUM_CONFIDENCE),
	members: z
		.number()
		.int()
		.positive()
		.max(0xffff_ffff)
		.refine((mask) => {
			let count = 0
			for (let i = 0; i < 32; i++) {
				if (((mask >>> i) & 1) !== 0) count++
			}
			return count >= 1 && count <= MAX_PANEL_MEMBERS
		}, `members must select 1 to ${MAX_PANEL_MEMBERS} slots`)
		.nullable()
		.optional(),
	threshold: z.number().int().min(1).max(MAX_PANEL_MEMBERS).nullable().optional(),
})

export const routeInputSchema = z.discriminatedUnion('kind', [
	z.object({
		kind: z.literal('IndependentPanel'),
		panel: panelConfigInputSchema.nullable().optional(),
	}),
	z.object({
		kind: z.literal('ReviewedPanel'),
		panel: panelConfigInputSchema.nullable().optional(),
		reviewer: solanaAddressSchema,
		reviewerCanOverrule: z.boolean(),
		reviewWindow: integerInRange(
			MIN_REVIEW_WINDOW,
			MAX_REVIEW_WINDOW,
			`reviewWindow must be from ${MIN_REVIEW_WINDOW} to ${MAX_REVIEW_WINDOW}`,
		),
	}),
	z.object({
		kind: z.literal('TrustedAttester'),
		attester: solanaAddressSchema,
	}),
])

export type RouteInput = z.infer<typeof routeInputSchema>

export const uploadSpecRequestSchema = z.object({
	specification: z.unknown(),
	turnstileToken: z.string().optional(),
})

export const createQuestionRequestSchema = z
	.object({
		specification: z.object({
			arweaveTxId: arweaveTxIdSchema,
			length: z.number().int().min(MIN_SPECIFICATION_LENGTH).max(MAX_SPECIFICATION_LENGTH),
			sha256Hex: sha256HexSchema,
		}),
		outcomeCount: z.number().int().min(MIN_OUTCOME_COUNT).max(MAX_OUTCOME_COUNT),
		askTime: integerInRange(0n, MAX_I64, 'askTime exceeds i64 maximum').optional(),
		deadlineOffsetSeconds: integerInRange(
			MIN_DEADLINE_AFTER_ASK_TIME,
			MAX_DEADLINE_AFTER_ASK_TIME,
			`deadlineOffsetSeconds must be from ${MIN_DEADLINE_AFTER_ASK_TIME} to ${MAX_DEADLINE_AFTER_ASK_TIME}`,
		).optional(),
		route: routeInputSchema,
		turnstileToken: z.string().optional(),
	})
	.superRefine((data, ctx) => {
		const askTime = toBigInt(data.askTime)
		const deadlineOffsetSeconds = toBigInt(data.deadlineOffsetSeconds)
		if (askTime !== null && deadlineOffsetSeconds !== null && askTime + deadlineOffsetSeconds > MAX_I64) {
			ctx.addIssue({
				code: 'custom',
				path: ['deadlineOffsetSeconds'],
				message: 'askTime + deadlineOffsetSeconds exceeds i64 maximum',
			})
		}
	})

export const requestAttemptRequestSchema = z.object({
	question: solanaAddressSchema,
	turnstileToken: z.string().optional(),
})

export const vetoRequestSchema = z.object({
	question: solanaAddressSchema,
	creatorToken: z.string().optional(),
	turnstileToken: z.string().optional(),
})

export const questionActionRequestSchema = z.object({
	question: solanaAddressSchema,
	turnstileToken: z.string().optional(),
})

export const overruleRequestSchema = z.object({
	question: solanaAddressSchema,
	outcome: z.number().int().min(0).max(MAX_OUTCOME_COUNT - 1),
	creatorToken: z.string().optional(),
	turnstileToken: z.string().optional(),
})

export const attestAnswerSchema = z.discriminatedUnion('kind', [
	z.object({
		kind: z.literal('Outcome'),
		index: z.number().int().min(0).max(MAX_OUTCOME_COUNT - 1),
	}),
	z.object({
		kind: z.literal('Void'),
	}),
])

export const attestRequestSchema = z.object({
	question: solanaAddressSchema,
	answer: attestAnswerSchema,
	creatorToken: z.string().optional(),
	turnstileToken: z.string().optional(),
})

export type ApiErrorCode =
	| 'BAD_REQUEST'
	| 'FORBIDDEN_RPC_METHOD'
	| 'RATE_LIMITED'
	| 'TURNSTILE_FAILED'
	| 'CREATOR_TOKEN_INVALID'
	| 'INSUFFICIENT_SPONSOR_BALANCE'
	| 'SPONSOR_UNAVAILABLE'
	| 'NOT_REVIEWER'
	| 'NOT_ATTESTER'
	| 'ARWEAVE_UPLOAD_FAILED'
	| 'GATEWAY_UNAVAILABLE'
	| 'SPECIFICATION_INVALID'
	| 'OPAL_ERROR'
	| 'INTERNAL_ERROR'

export type ApiErrorResponse = {
	error: {
		code: ApiErrorCode
		message: string
		retryAfterSeconds?: number
	}
}
