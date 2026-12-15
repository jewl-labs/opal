import { address, isSome } from '@solana/kit'
import { fetchSysvarClock } from '@solana/sysvars'
import {
	fetchMaybeQuestion,
	OPAL_PROGRAM_ADDRESS,
	type Question,
	QuestionState,
} from '../../../workflow/answer-question/opal-client'
import {
	checkSpecification,
	findFileMismatch,
	type Specification,
} from '../../../workflow/answer-question/specification'
import { bytesToHex, decodeOpalEventsFromLogs, type DecodedOpalEvent, encodeArweaveTxId } from '../shared/opal'
import { PRESET_IDS, PRESETS, type PresetsManifest, serializeSpecification } from '../shared/presets'
import presetsManifestJson from '../shared/presets-manifest.json'
import { fetchSpec } from './api'
import { getDemoRpc } from './wallet'

const manifest = presetsManifestJson as PresetsManifest

export type QuestionTxEntry = {
	signature: string
	slot: bigint
	blockTime: number | null
	actionLabel: string
	failed: boolean
	events: Array<DecodedOpalEvent>
}

export type ResolvedSpecificationState =
	| {
			status: 'ready'
			arweaveTxId: string
			specification: Specification
			source: 'preset' | 'arweave'
			gateway?: string
	  }
	| {
			status: 'error'
			arweaveTxId: string
			message: string
	  }

export type PolledQuestionSnapshot = {
	address: string
	question: Question | null
	clusterTime: number
	clusterTimeObservedAt: number
	spec: ResolvedSpecificationState | null
	transactions: Array<QuestionTxEntry>
	hasIncompleteTransactions: boolean
}

const deriveActionLabel = (logs: readonly string[], events: readonly DecodedOpalEvent[], failed: boolean): string => {
	const instructionLine = logs.find(
		(line, index) =>
			line.startsWith('Program log: Instruction: ') &&
			logs.slice(0, index).some((prev) => prev.includes(`Program ${OPAL_PROGRAM_ADDRESS} invoke`)),
	)
	const ixName = instructionLine?.slice('Program log: Instruction: '.length).trim()

	let label: string
	switch (ixName) {
		case 'CreateQuestion':
			label = 'Question created'
			break
		case 'RequestAttempt':
			label = 'Attempt requested'
			break
		case 'OnReport': {
			const reportEvt = events.find((e) => e.kind === 'ReportAccepted')
			if (reportEvt && reportEvt.kind === 'ReportAccepted') {
				if (reportEvt.data.report.__kind === 'AttemptResult') label = 'Attempt result posted'
				else if (reportEvt.data.report.__kind === 'SpecificationRejected') label = 'Specification rejected'
				else label = 'Uncounted run reported'
			} else {
				label = 'Report accepted'
			}
			break
		}
		case 'Veto':
			label = 'Vetoed by Reviewer'
			break
		case 'Overrule':
			label = 'Overruled by Reviewer'
			break
		case 'Attest':
			label = 'Attested by Attester'
			break
		case 'Finalize':
			label = 'Finalized'
			break
		case 'VoidAfterDeadline':
			label = 'Voided after Deadline'
			break
		default: {
			if (events.some((e) => e.kind === 'Vetoed')) label = 'Vetoed by Reviewer'
			else if (events.some((e) => e.kind === 'Overruled')) label = 'Overruled by Reviewer'
			else if (events.some((e) => e.kind === 'Finalized')) label = 'Finalized'
			else if (events.some((e) => e.kind === 'AnswerPosted')) label = 'Answer posted'
			else if (events.some((e) => e.kind === 'ReportAccepted')) label = 'Report accepted'
			else if (events.some((e) => e.kind === 'AttemptRequested')) label = 'Attempt requested'
			else label = ixName ?? 'Transaction'
		}
	}

	return failed ? `${label} (failed)` : label
}

export const resolveSpecificationForQuestion = async (question: Question): Promise<ResolvedSpecificationState> => {
	const arweaveTxId = encodeArweaveTxId(question.specification.arweaveTransactionId)
	const recordedSha256Hex = bytesToHex(question.specification.sha256)

	for (const id of PRESET_IDS) {
		const entry = manifest[id]
		if (
			entry &&
			entry.length === question.specification.length &&
			entry.sha256Hex.toLowerCase() === recordedSha256Hex.toLowerCase() &&
			(entry.arweaveTxId === null || entry.arweaveTxId === arweaveTxId)
		) {
			const preset = PRESETS[id]
			const bytes = serializeSpecification(preset.specification)
			const mismatch = findFileMismatch(bytes, question.specification)
			if (!mismatch) {
				const check = checkSpecification(bytes, question)
				if (check.success) {
					return {
						status: 'ready',
						arweaveTxId,
						specification: check.specification,
						source: 'preset',
					}
				}
			}
		}
	}

	try {
		const fetched = await fetchSpec(arweaveTxId)
		const canonicalBytes = serializeSpecification(fetched.specification)
		const mismatch = findFileMismatch(canonicalBytes, question.specification)
		if (!mismatch) {
			const check = checkSpecification(canonicalBytes, question)
			if (!check.success) {
				return { status: 'error', arweaveTxId, message: check.error }
			}
		} else {
			// Verify raw Arweave byte length and SHA-256 reported by the worker when formatting differs from canonical JSON.
			if (fetched.length !== question.specification.length) {
				return {
					status: 'error',
					arweaveTxId,
					message: `byte length check: file is ${fetched.length} bytes, Question records ${question.specification.length}`,
				}
			}
			if (fetched.sha256Hex.toLowerCase() !== recordedSha256Hex.toLowerCase()) {
				return {
					status: 'error',
					arweaveTxId,
					message: "SHA-256 check: file's hash doesn't match the Question",
				}
			}
			if (fetched.specification.outcomes.length !== question.outcomeCount) {
				return {
					status: 'error',
					arweaveTxId,
					message: `Outcome count check: file lists ${fetched.specification.outcomes.length} Outcomes, Question records ${question.outcomeCount}`,
				}
			}
		}

		return {
			status: 'ready',
			arweaveTxId,
			specification: fetched.specification,
			source: 'arweave',
			gateway: fetched.gateway,
		}
	} catch (thrown) {
		return {
			status: 'error',
			arweaveTxId,
			message: thrown instanceof Error ? thrown.message : 'Unable to load Specification from Arweave',
		}
	}
}

export const fetchQuestionSnapshot = async (
	questionAddress: string,
	txCache: Map<string, QuestionTxEntry>,
	cachedSpec?: ResolvedSpecificationState | null,
): Promise<PolledQuestionSnapshot> => {
	const rpc = getDemoRpc()
	const addr = address(questionAddress)

	const [maybeQuestion, { clusterTime, clusterTimeObservedAt }, sigInfos] = await Promise.all([
		fetchMaybeQuestion(rpc, addr, { commitment: 'confirmed' }),
		fetchSysvarClock(rpc, { commitment: 'confirmed' }).then((clock) => ({
			clusterTime: Number(clock.unixTimestamp),
			clusterTimeObservedAt: Date.now(),
		})),
		rpc.getSignaturesForAddress(addr, { commitment: 'confirmed', limit: 30 }).send(),
	])

	if (!maybeQuestion.exists) {
		return {
			address: questionAddress,
			question: null,
			clusterTime,
			clusterTimeObservedAt,
			spec: null,
			transactions: [],
			hasIncompleteTransactions: false,
		}
	}

	const question = maybeQuestion.data
	const arweaveTxId = encodeArweaveTxId(question.specification.arweaveTransactionId)

	const specPromise =
		cachedSpec && cachedSpec.status === 'ready' && cachedSpec.arweaveTxId === arweaveTxId
			? Promise.resolve(cachedSpec)
			: resolveSpecificationForQuestion(question)

	const uncachedSigs = sigInfos.filter((info) => !txCache.has(info.signature))
	await Promise.all(
		uncachedSigs.map(async (info) => {
			try {
				const tx = await rpc
					.getTransaction(info.signature, {
						commitment: 'confirmed',
						encoding: 'json',
						maxSupportedTransactionVersion: 0,
					})
					.send()
				if (tx === null || tx.meta === null) {
					return
				}
				const logs = tx.meta.logMessages ?? []
				const failed = info.err !== null || tx.meta.err !== null
				const events = failed ? [] : decodeOpalEventsFromLogs(logs)
				txCache.set(info.signature, {
					signature: info.signature,
					slot: info.slot,
					blockTime: info.blockTime !== null ? Number(info.blockTime) : null,
					actionLabel: deriveActionLabel(logs, events, failed),
					failed,
					events,
				})
			} catch {
				// Leave uncached so the next poll retries fetching this transaction.
			}
		}),
	)

	const hasIncompleteTransactions = sigInfos.some((info) => !txCache.has(info.signature))

	const transactions: Array<QuestionTxEntry> = []
	for (let i = sigInfos.length - 1; i >= 0; i--) {
		const info = sigInfos[i]
		const entry = txCache.get(info.signature)
		if (entry) {
			transactions.push(entry)
		} else {
			transactions.push({
				signature: info.signature,
				slot: info.slot,
				blockTime: info.blockTime !== null ? Number(info.blockTime) : null,
				actionLabel: info.err ? 'Transaction (failed)' : 'Transaction',
				failed: info.err !== null,
				events: [],
			})
		}
	}

	const spec = await specPromise
	return {
		address: questionAddress,
		question,
		clusterTime,
		clusterTimeObservedAt,
		spec,
		transactions,
		hasIncompleteTransactions,
	}
}

export const isQuestionPollingActive = (question: Question | null): boolean =>
	question === null || question.state !== QuestionState.Resolved

export const formatQuestionForDisplay = (question: Question): string => {
	const serialize = (value: unknown): unknown => {
		if (typeof value === 'bigint') return value.toString()
		if (value instanceof Uint8Array || ArrayBuffer.isView(value)) {
			const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
			return bytesToHex(bytes)
		}
		if (Array.isArray(value)) return value.map(serialize)
		if (value !== null && typeof value === 'object') {
			const record = value as Record<string, unknown>
			if ('__option' in record) {
				return isSome(value as never) ? serialize((value as { value: unknown }).value) : null
			}
			const out: Record<string, unknown> = {}
			for (const [key, val] of Object.entries(record)) {
				if (key === 'discriminator') continue
				out[key] = serialize(val)
			}
			return out
		}
		return value
	}
	return JSON.stringify(serialize(question), null, 2)
}
