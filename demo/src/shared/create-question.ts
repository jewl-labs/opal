import { getCreateAssociatedTokenIdempotentInstructionAsync, TOKEN_PROGRAM_ADDRESS } from '@solana-program/token'
import { type Address, address, type Instruction, type ReadonlyUint8Array, type TransactionSigner } from '@solana/kit'
import { countSelectedSlots, getMajorityThreshold } from '../../../workflow/answer-question/opal'
import {
	getCreateQuestionInstructionAsync,
	isOpalError,
	MAX_DEADLINE_AFTER_ASK_TIME,
	MIN_DEADLINE_AFTER_ASK_TIME,
	type OpalError,
	type PanelConfigArgs,
	type RouteConfigArgs,
} from '../../../workflow/answer-question/opal-client'
import { DEMO_DEFAULTS, MAX_I64, type RouteInput } from './opal'

type PanelInput = {
	attemptInterval: string | number
	minimumConfidence: number
	members?: number | null
	threshold?: number | null
} | null | undefined

const resolvePanelConfig = (panel: PanelInput, defaultPanelMembers: number): PanelConfigArgs => {
	const members = panel?.members != null && panel.members !== 0 ? panel.members : defaultPanelMembers
	const memberCount = Math.max(1, countSelectedSlots(members))
	const threshold = panel?.threshold != null ? panel.threshold : getMajorityThreshold(memberCount)
	return {
		attemptInterval: panel ? BigInt(panel.attemptInterval) : DEMO_DEFAULTS.attemptInterval,
		minimumConfidence: panel ? panel.minimumConfidence : DEMO_DEFAULTS.minimumConfidence,
		members,
		threshold,
	}
}

// A Panel left out of the Route input takes the Demo's defaults, the Config's default Panel members, and a majority Threshold.
export const toRouteConfigArgs = (route: RouteInput, defaultPanelMembers: number): RouteConfigArgs => {
	switch (route.kind) {
		case 'IndependentPanel':
			return {
				__kind: 'IndependentPanel',
				panel: resolvePanelConfig(route.panel, defaultPanelMembers),
			}
		case 'ReviewedPanel':
			return {
				__kind: 'ReviewedPanel',
				panel: resolvePanelConfig(route.panel, defaultPanelMembers),
				review: {
					reviewer: address(route.reviewer),
					reviewerCanOverrule: route.reviewerCanOverrule,
					reviewWindow: BigInt(route.reviewWindow),
				},
			}
		case 'TrustedAttester':
			return {
				__kind: 'TrustedAttester',
				attest: {
					attester: address(route.attester),
				},
			}
	}
}

export const validateDeadlineOffset = (
	askTime: bigint,
	deadlineOffsetSeconds: bigint | undefined,
): bigint | null => {
	if (deadlineOffsetSeconds === undefined) {
		return null
	}
	if (deadlineOffsetSeconds < MIN_DEADLINE_AFTER_ASK_TIME || deadlineOffsetSeconds > MAX_DEADLINE_AFTER_ASK_TIME) {
		throw new Error(
			`Deadline must be from ${MIN_DEADLINE_AFTER_ASK_TIME} to ${MAX_DEADLINE_AFTER_ASK_TIME} seconds after Ask time`,
		)
	}
	if (askTime + deadlineOffsetSeconds > MAX_I64) {
		throw new Error('Deadline exceeds maximum supported timestamp')
	}
	return askTime + deadlineOffsetSeconds
}

// The sponsor creates every sponsored Question, so IDs are 64 random bits rather than a timestamp
// two creations in the same millisecond would share.
export const generateQuestionId = (): bigint => crypto.getRandomValues(new BigUint64Array(1))[0]

export type BuildCreateQuestionInstructionsParams = {
	payer: TransactionSigner
	usdcAtaExists: boolean
	question: Address
	configAddress: Address
	routeSettingsAddress: Address
	feeMint: Address
	payerTokenAccount: Address
	treasury: Address
	id: bigint
	specification: {
		arweaveTransactionId: ReadonlyUint8Array
		length: number
		sha256: ReadonlyUint8Array
	}
	outcomeCount: number
	askTime: bigint
	deadline: bigint | null
	route: RouteConfigArgs
}

// create_question takes the Fee from the payer's USDC token account, so that account is created first when it doesn't exist.
export const buildCreateQuestionInstructions = async (
	params: BuildCreateQuestionInstructionsParams,
): Promise<Array<Instruction>> => {
	const instructions: Array<Instruction> = []
	if (!params.usdcAtaExists) {
		instructions.push(
			await getCreateAssociatedTokenIdempotentInstructionAsync({
				payer: params.payer,
				owner: params.payer.address,
				mint: params.feeMint,
			}),
		)
	}
	instructions.push(
		await getCreateQuestionInstructionAsync({
			creator: params.payer,
			payer: params.payer,
			question: params.question,
			config: params.configAddress,
			routeSettings: params.routeSettingsAddress,
			feeMint: params.feeMint,
			payerTokenAccount: params.payerTokenAccount,
			treasury: params.treasury,
			tokenProgram: TOKEN_PROGRAM_ADDRESS,
			id: params.id,
			specification: params.specification,
			outcomeCount: params.outcomeCount,
			askTime: params.askTime,
			deadline: params.deadline,
			route: params.route,
		}),
	)
	return instructions
}

// A failed send carries the program error itself or wraps it as its cause.
export const isOpalInstructionError = (
	thrown: unknown,
	instructions: ReadonlyArray<Instruction>,
	code?: OpalError,
): boolean => {
	const transactionMessage = { instructions: [...instructions] }
	return [thrown, thrown instanceof Error ? thrown.cause : undefined].some((err) =>
		isOpalError(err, transactionMessage, code),
	)
}
