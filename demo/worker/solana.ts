import { type Address, address, type Instruction, type KeyPairSigner, type Signature } from '@solana/kit'
import { Effect, Result } from 'effect'
import { decodePanelMemberName } from '../../workflow/answer-question/opal'
import {
	type AnswerArgs,
	findConfigPda,
	findQuestionPda,
	getAttestInstruction,
	getFinalizeInstruction,
	getOverruleInstruction,
	getRequestAttemptInstruction,
	getVetoInstruction,
	getVoidAfterDeadlineInstruction,
	OPAL_ERROR__ASK_TIME_IN_PAST,
	OPAL_PROGRAM_ADDRESS,
	Route,
} from '../../workflow/answer-question/opal-client'
import {
	buildCreateQuestionInstructions,
	generateQuestionId,
	toRouteConfigArgs,
	validateDeadlineOffset,
} from '../src/shared/create-question'
import { findRouteSettingsPda } from '../../workflow/answer-question/devnet/addresses'
import { findUsdcAccount, formatUsdc } from '../../workflow/answer-question/devnet/usdc'
import {
	decodeArweaveTxId,
	decodeOpalEventsFromLogs,
	type DecodedOpalEvent,
	hexToBytes,
	type RouteInput,
} from '../src/shared/opal'
import { parseArweaveGateways } from './arweave'
import { signCreatorToken } from './creator-token'
import {
	AskTimeInPastError,
	BadRequestError,
	ConfirmationTimeoutError,
	InsufficientSponsorBalanceError,
	InternalWorkerError,
	NotAttesterError,
	NotReviewerError,
	OpalProgramError,
	type WorkerError,
} from './errors'
import { SolanaSponsorService, toInternalError, WorkerEnv } from './services'

const MIN_SPONSOR_SOL_LAMPORTS = 20_000_000n // 0.02 SOL
const ASK_NOW_MARGIN_SECONDS = 3n
const ASK_NOW_TRIES = 3
const CLOCK_POLL_MS = 1_000
const CLOCK_MAX_POLLS = 5
const CLOCK_READ_TRIES = 3
const CLUSTER_TIME_TIMEOUT_MS = 5_000
const CONFIRM_POLL_MS = 1_500
const CONFIRM_MAX_POLLS = 20
const CONFIRM_TIMEOUT_MS = 35_000

const requireFundedSponsor = (feeMint?: Address) =>
	Effect.gen(function* () {
		const sponsor = yield* SolanaSponsorService
		const { signer, keypairBytes } = yield* sponsor.getSponsorSigner()
		const balances = yield* sponsor.getSponsorBalances(signer.address, feeMint)
		if (balances.solLamports < MIN_SPONSOR_SOL_LAMPORTS) {
			return yield* Effect.fail(
				new InsufficientSponsorBalanceError({
					message: `Sponsor wallet SOL balance is too low (${Number(balances.solLamports) / 1e9} SOL)`,
				}),
			)
		}
		return { sponsor, payer: signer, keypairBytes, balances }
	})

export const confirmSignatureEffect = (
	signature: Signature,
	instructions: ReadonlyArray<Instruction> = [],
): Effect.Effect<void, WorkerError, SolanaSponsorService> =>
	Effect.gen(function* () {
		const sponsor = yield* SolanaSponsorService
		const poll = Effect.gen(function* () {
			for (let i = 0; i < CONFIRM_MAX_POLLS; i++) {
				const status = yield* sponsor.getSignatureStatus(signature)
				if (status === 'confirmed' || status === 'finalized') {
					return
				}
				if (typeof status === 'object' && 'failed' in status) {
					const isOpalInstruction =
						status.instructionIndex === undefined ||
						instructions[status.instructionIndex]?.programAddress === OPAL_PROGRAM_ADDRESS
					if (isOpalInstruction && status.customErrorCode === OPAL_ERROR__ASK_TIME_IN_PAST) {
						return yield* Effect.fail(
							new AskTimeInPastError({
								message: `Transaction ${signature} failed: Ask time fell in the past (${status.failed})`,
							}),
						)
					}
					return yield* Effect.fail(
						new OpalProgramError({
							message: `Transaction ${signature} failed: ${status.failed}`,
						}),
					)
				}
				if (i + 1 < CONFIRM_MAX_POLLS) {
					yield* Effect.sleep(CONFIRM_POLL_MS)
				}
			}
			return yield* Effect.fail(
				new ConfirmationTimeoutError({ message: `Timed out waiting for transaction ${signature} confirmation` }),
			)
		})
		return yield* Effect.timeoutOrElse(poll, {
			duration: CONFIRM_TIMEOUT_MS,
			orElse: () =>
				Effect.fail(
					new ConfirmationTimeoutError({ message: `Timed out waiting for transaction ${signature} confirmation` }),
				),
		})
	})

const sendAndConfirmEffect = (
	payer: KeyPairSigner,
	instructions: ReadonlyArray<Instruction>,
): Effect.Effect<Signature, WorkerError | AskTimeInPastError, SolanaSponsorService> =>
	Effect.gen(function* () {
		const sponsor = yield* SolanaSponsorService
		const signature = yield* sponsor.sendTransaction(payer, instructions)
		yield* confirmSignatureEffect(signature, instructions)
		return signature
	})

// A creation that is still unconfirmed when the wait ends may yet land, and its Fee may be paid,
// so the client still needs the Question's address and creator token.
const sendAndConfirmUnlessSlowEffect = (
	payer: KeyPairSigner,
	instructions: ReadonlyArray<Instruction>,
): Effect.Effect<
	{ readonly signature: Signature; readonly confirmed: boolean },
	WorkerError | AskTimeInPastError,
	SolanaSponsorService
> =>
	Effect.gen(function* () {
		const sponsor = yield* SolanaSponsorService
		const signature = yield* sponsor.sendTransaction(payer, instructions)
		const confirmed = yield* confirmSignatureEffect(signature, instructions).pipe(
			Effect.as(true),
			Effect.catchTag('ConfirmationTimeoutError', () => Effect.succeed(false)),
		)
		return { signature, confirmed }
	})

export const waitForClusterTimeEffect = (
	targetTime: bigint,
	timeoutMs = CLUSTER_TIME_TIMEOUT_MS,
): Effect.Effect<void, WorkerError, SolanaSponsorService> =>
	Effect.gen(function* () {
		const sponsor = yield* SolanaSponsorService
		const poll = Effect.gen(function* () {
			let failedReads = 0
			for (let i = 0; i < CLOCK_MAX_POLLS; i++) {
				const res = yield* Effect.result(sponsor.getClusterTime())
				if (Result.isSuccess(res)) {
					if (res.success >= targetTime) {
						return
					}
					failedReads = 0
				} else {
					failedReads++
					if (failedReads >= CLOCK_READ_TRIES) {
						return yield* Effect.fail(res.failure)
					}
				}
				if (i + 1 < CLOCK_MAX_POLLS) {
					yield* Effect.sleep(CLOCK_POLL_MS)
				}
			}
			return yield* Effect.fail(
				new InternalWorkerError({
					status: 504,
					message: `Timed out waiting for cluster time ${targetTime}`,
				}),
			)
		})
		return yield* Effect.timeoutOrElse(poll, {
			duration: timeoutMs,
			orElse: () =>
				Effect.fail(
					new InternalWorkerError({
						status: 504,
						message: `Timed out waiting for cluster time ${targetTime}`,
					}),
				),
		})
	})

const validateDeadlineOffsetEffect = (
	askTime: bigint,
	deadlineOffsetSeconds: bigint | undefined,
): Effect.Effect<bigint | null, BadRequestError> =>
	Effect.try({
		try: () => validateDeadlineOffset(askTime, deadlineOffsetSeconds),
		catch: (thrown) =>
			new BadRequestError({ message: thrown instanceof Error ? thrown.message : String(thrown) }),
	})

export type CreateQuestionParams = {
	specification: {
		arweaveTxId: string
		length: number
		sha256Hex: string
	}
	outcomeCount: number
	askTime?: string | number
	deadlineOffsetSeconds?: string | number
	route: RouteInput
}

export const createQuestionEffect = (
	params: CreateQuestionParams,
): Effect.Effect<
	{
		readonly question: Address
		readonly signature: Signature
		readonly id: string
		readonly askTime: string
		readonly deadline: string | null
		readonly confirmed: boolean
		readonly ready: boolean
		readonly creatorToken: string
	},
	WorkerError,
	SolanaSponsorService
> =>
	Effect.gen(function* () {
		const sponsor = yield* SolanaSponsorService
		const { config, routeFees, clusterTime: initialClusterTime } = yield* sponsor.fetchHealthAccounts()
		const { payer, keypairBytes, balances } = yield* requireFundedSponsor(config.params.feeMint)
		const routeFee = routeFees[params.route.kind]

		if (balances.usdcMinorUnits < routeFee) {
			return yield* Effect.fail(
				new InsufficientSponsorBalanceError({
					message: `Sponsor USDC balance (${formatUsdc(balances.usdcMinorUnits)}) is below the Route Fee (${formatUsdc(routeFee)} USDC)`,
				}),
			)
		}

		const arweaveTransactionId = yield* Effect.try({
			try: () => decodeArweaveTxId(params.specification.arweaveTxId),
			catch: (thrown) =>
				new BadRequestError({ message: thrown instanceof Error ? thrown.message : String(thrown) }),
		})
		const sha256Bytes = yield* Effect.try({
			try: () => hexToBytes(params.specification.sha256Hex),
			catch: (thrown) =>
				new BadRequestError({ message: thrown instanceof Error ? thrown.message : String(thrown) }),
		})
		if (sha256Bytes.length !== 32) {
			return yield* Effect.fail(new BadRequestError({ message: 'Specification SHA-256 must be 32 bytes' }))
		}

		const id = generateQuestionId()
		const [[configAddress], routeSettingsAddress, payerTokenAccount, [question]] = yield* Effect.tryPromise({
			try: () =>
				Promise.all([
					findConfigPda(),
					findRouteSettingsPda(Route[params.route.kind]),
					findUsdcAccount(payer.address, config.params.feeMint),
					findQuestionPda({ creator: payer.address, id }),
				]),
			catch: toInternalError,
		})

		const routeConfig = toRouteConfigArgs(params.route, config.defaultPanelMembers)
		const deadlineOffset =
			params.deadlineOffsetSeconds !== undefined ? BigInt(params.deadlineOffsetSeconds) : undefined

		const buildInstructions = (askTime: bigint, deadline: bigint | null) =>
			Effect.tryPromise({
				try: () =>
					buildCreateQuestionInstructions({
						payer,
						usdcAtaExists: balances.usdcAtaExists,
						question,
						configAddress,
						routeSettingsAddress,
						feeMint: config.params.feeMint,
						payerTokenAccount,
						treasury: config.params.treasury,
						id,
						specification: {
							arweaveTransactionId,
							length: params.specification.length,
							sha256: sha256Bytes,
						},
						outcomeCount: params.outcomeCount,
						askTime,
						deadline,
						route: routeConfig,
					}),
				catch: toInternalError,
			})

		if (params.askTime !== undefined) {
			const askTime = BigInt(params.askTime)
			const deadline = yield* validateDeadlineOffsetEffect(askTime, deadlineOffset)
			const instructions = yield* buildInstructions(askTime, deadline)
			const { signature, confirmed } = yield* sendAndConfirmUnlessSlowEffect(payer, instructions)
			// The Question already exists, so a stalled clock read must not hold back its address and creator token.
			const clusterTimeResult = confirmed
				? yield* Effect.result(sponsor.getClusterTime().pipe(Effect.timeout(CLUSTER_TIME_TIMEOUT_MS)))
				: null
			const ready = clusterTimeResult !== null && Result.isSuccess(clusterTimeResult) && clusterTimeResult.success >= askTime
			return {
				question,
				signature,
				id: id.toString(),
				askTime: askTime.toString(),
				deadline: deadline?.toString() ?? null,
				confirmed,
				ready,
				creatorToken: signCreatorToken(question, keypairBytes),
			}
		}

		let attemptIndex = 0
		const attempt = Effect.gen(function* () {
			const baseTime = attemptIndex++ === 0 ? initialClusterTime : yield* sponsor.getClusterTime()
			const askTime = baseTime + ASK_NOW_MARGIN_SECONDS
			const deadline = yield* validateDeadlineOffsetEffect(askTime, deadlineOffset)
			const instructions = yield* buildInstructions(askTime, deadline)
			const { signature, confirmed } = yield* sendAndConfirmUnlessSlowEffect(payer, instructions)
			return { signature, confirmed, askTime, deadline }
		})

		const { signature, confirmed, askTime, deadline } = yield* Effect.retry(attempt, {
			times: ASK_NOW_TRIES,
			while: (error) => error._tag === 'AskTimeInPastError',
		})

		const ready = confirmed && Result.isSuccess(yield* Effect.result(waitForClusterTimeEffect(askTime)))

		return {
			question,
			signature,
			id: id.toString(),
			askTime: askTime.toString(),
			deadline: deadline?.toString() ?? null,
			confirmed,
			ready,
			creatorToken: signCreatorToken(question, keypairBytes),
		}
	})

export const requestAttemptEffect = (
	questionAddress: string,
): Effect.Effect<{ readonly signature: Signature; readonly events: DecodedOpalEvent[] }, WorkerError, SolanaSponsorService> =>
	Effect.gen(function* () {
		const { sponsor, payer } = yield* requireFundedSponsor()
		const ix = getRequestAttemptInstruction({ question: address(questionAddress) })
		const signature = yield* sendAndConfirmEffect(payer, [ix])
		const logs = yield* sponsor.getTransactionLogs(signature).pipe(Effect.catch(() => Effect.succeed([] as const)))
		return { signature, events: decodeOpalEventsFromLogs(logs) }
	})

const requireReviewerQuestion = (questionAddr: Address, payerAddress: Address) =>
	Effect.gen(function* () {
		const sponsor = yield* SolanaSponsorService
		const question = yield* sponsor.fetchQuestion(questionAddr)
		if (question.route.__kind !== 'ReviewedPanel') {
			return yield* Effect.fail(new BadRequestError({ message: 'This Question has no Review Step' }))
		}
		if (question.route.review.reviewer !== payerAddress) {
			return yield* Effect.fail(
				new NotReviewerError({
					message: `Sponsor wallet is not the Question Reviewer (${question.route.review.reviewer}); sign with the Reviewer wallet instead`,
				}),
			)
		}
		return question
	})

export const vetoEffect = (
	questionAddress: string,
): Effect.Effect<{ readonly signature: Signature }, WorkerError, SolanaSponsorService> =>
	Effect.gen(function* () {
		const { payer } = yield* requireFundedSponsor()
		const questionAddr = address(questionAddress)
		yield* requireReviewerQuestion(questionAddr, payer.address)
		const ix = getVetoInstruction({ reviewer: payer, question: questionAddr })
		const signature = yield* sendAndConfirmEffect(payer, [ix])
		return { signature }
	})

export const overruleEffect = (
	questionAddress: string,
	outcome: number,
): Effect.Effect<{ readonly signature: Signature }, WorkerError, SolanaSponsorService> =>
	Effect.gen(function* () {
		const { payer } = yield* requireFundedSponsor()
		const questionAddr = address(questionAddress)
		yield* requireReviewerQuestion(questionAddr, payer.address)
		const ix = getOverruleInstruction({ reviewer: payer, question: questionAddr, outcome })
		const signature = yield* sendAndConfirmEffect(payer, [ix])
		return { signature }
	})

export const attestEffect = (
	questionAddress: string,
	answerInput: { kind: 'Outcome'; index: number } | { kind: 'Void' },
): Effect.Effect<{ readonly signature: Signature }, WorkerError, SolanaSponsorService> =>
	Effect.gen(function* () {
		const { sponsor, payer } = yield* requireFundedSponsor()
		const questionAddr = address(questionAddress)
		const question = yield* sponsor.fetchQuestion(questionAddr)
		if (question.route.__kind !== 'TrustedAttester') {
			return yield* Effect.fail(new BadRequestError({ message: 'This Question has no Attest Step' }))
		}
		if (question.route.attest.attester !== payer.address) {
			return yield* Effect.fail(
				new NotAttesterError({
					message: `Sponsor wallet is not the Question Attester (${question.route.attest.attester}); sign with the Attester wallet instead`,
				}),
			)
		}
		const answer: AnswerArgs =
			answerInput.kind === 'Void' ? { __kind: 'Void' } : { __kind: 'Outcome', fields: [answerInput.index] }
		const ix = getAttestInstruction({ attester: payer, question: questionAddr, answer })
		const signature = yield* sendAndConfirmEffect(payer, [ix])
		return { signature }
	})

export const finalizeEffect = (
	questionAddress: string,
): Effect.Effect<{ readonly signature: Signature }, WorkerError, SolanaSponsorService> =>
	Effect.gen(function* () {
		const { payer } = yield* requireFundedSponsor()
		const ix = getFinalizeInstruction({ question: address(questionAddress) })
		const signature = yield* sendAndConfirmEffect(payer, [ix])
		return { signature }
	})

export const voidAfterDeadlineEffect = (
	questionAddress: string,
): Effect.Effect<{ readonly signature: Signature }, WorkerError, SolanaSponsorService> =>
	Effect.gen(function* () {
		const { payer } = yield* requireFundedSponsor()
		const ix = getVoidAfterDeadlineInstruction({ question: address(questionAddress) })
		const signature = yield* sendAndConfirmEffect(payer, [ix])
		return { signature }
	})

export const readHealthEffect = () =>
	Effect.gen(function* () {
		const env = yield* WorkerEnv
		const sponsorService = yield* SolanaSponsorService
		const [configAddress] = yield* Effect.tryPromise({
			try: () => findConfigPda(),
			catch: toInternalError,
		})
		const { config, routeFees, clusterTime } = yield* sponsorService.fetchHealthAccounts()

		const panelMembers = config.panelMembers
			.map((member, slot) => ({
				slot,
				name: decodePanelMemberName(member.name),
				open: member.open,
			}))
			.filter((member) => member.name.length > 0)

		const sponsorResult = yield* Effect.result(
			Effect.gen(function* () {
				const { signer } = yield* sponsorService.getSponsorSigner()
				const balances = yield* sponsorService.getSponsorBalances(signer.address, config.params.feeMint)
				return {
					available: balances.solLamports >= MIN_SPONSOR_SOL_LAMPORTS,
					address: signer.address as string,
					solLamports: balances.solLamports.toString(),
					usdcMinorUnits: balances.usdcMinorUnits.toString(),
					usdcFormatted: formatUsdc(balances.usdcMinorUnits),
				}
			}),
		)

		const sponsor = Result.isSuccess(sponsorResult)
			? sponsorResult.success
			: {
					available: false,
					address: null,
					solLamports: '0',
					usdcMinorUnits: '0',
					usdcFormatted: '0.00',
				}

		return {
			ok: true,
			programAddress: OPAL_PROGRAM_ADDRESS,
			configAddress,
			feeMint: config.params.feeMint,
			treasury: config.params.treasury,
			defaultPanelMembers: config.defaultPanelMembers,
			panelMembers,
			routeFees: {
				IndependentPanel: {
					minorUnits: routeFees.IndependentPanel.toString(),
					usdc: formatUsdc(routeFees.IndependentPanel),
				},
				ReviewedPanel: {
					minorUnits: routeFees.ReviewedPanel.toString(),
					usdc: formatUsdc(routeFees.ReviewedPanel),
				},
				TrustedAttester: {
					minorUnits: routeFees.TrustedAttester.toString(),
					usdc: formatUsdc(routeFees.TrustedAttester),
				},
			},
			clusterTime: clusterTime.toString(),
			sponsor,
			turnstileSiteKey: env.TURNSTILE_SITE_KEY?.trim() || null,
			arweaveGateways: parseArweaveGateways(env.ARWEAVE_GATEWAYS),
		}
	})
