// Acts as Opal's Admin, as an Integrator and as an Attester on devnet, through
// the Solana Kit client generated from Opal's IDL.
import { CryptoHasher } from 'bun'
import {
	fetchMaybeToken,
	getCreateAssociatedTokenIdempotentInstructionAsync,
	TOKEN_PROGRAM_ADDRESS,
} from '@solana-program/token'
import {
	type Address,
	airdropFactory,
	appendTransactionMessageInstructions,
	assertIsTransactionWithBlockhashLifetime,
	createSolanaRpc,
	createSolanaRpcSubscriptions,
	createTransactionMessage,
	generateKeyPairSigner,
	getSignatureFromTransaction,
	type Instruction,
	type KeyPairSigner,
	lamports,
	pipe,
	sendAndConfirmTransactionFactory,
	setTransactionMessageFeePayerSigner,
	setTransactionMessageLifetimeUsingBlockhash,
	isSome,
	type Signature,
	signTransactionMessageWithSigners,
	unwrapOption,
} from '@solana/kit'
import { fetchSysvarClock } from '@solana/sysvars'
import {
	fetchRouteSettings,
	findQuestionPda,
	getAddPanelMemberInstructionAsync,
	getCreateQuestionInstructionAsync,
	getInitializeConfigInstructionAsync,
	getInitializeRouteSettingsInstructionAsync,
	getRequestAttemptInstruction,
	getSetDefaultPanelMembersInstructionAsync,
	isOpalError,
	type Question,
	QuestionState,
	MAX_DEADLINE_AFTER_ASK_TIME,
	MIN_DEADLINE_AFTER_ASK_TIME,
	OPAL_ERROR__ASK_TIME_IN_PAST,
	Route,
	type RouteConfigArgs,
	type SpecificationArgs,
} from '../opal-client'
import { PARALLEL_DECISIONS_MEMBER } from '../decisions'
import { ensureError } from '../errors'
import { EXA_DECISIONS_MEMBER } from '../exa'
import { encodePanelMemberName, type QuestionView } from '../opal'
import { findProgramDataPda, MOCK_FORWARDER_PROGRAM } from './addresses'
import { findRouteAccount, ROUTE_KINDS, type RouteKind } from './routes'
import { DEVNET_USDC, findUsdcAccount } from './usdc'

// CRE's simulator always reports this workflow owner.
const SIMULATOR_WORKFLOW_OWNER = new Uint8Array(20).fill(0xaa)

// Enough for every transaction the tests send, and for the simulator's report.
const AIRDROP_AMOUNT = lamports(10_000_000_000n)

export type Solana = ReturnType<typeof connectToSolana>

export const connectToSolana = (rpcUrl: string, rpcSubscriptionsUrl: string) => {
	const rpc = createSolanaRpc(rpcUrl)
	const rpcSubscriptions = createSolanaRpcSubscriptions(rpcSubscriptionsUrl)
	const sendAndConfirmTransaction = sendAndConfirmTransactionFactory({ rpc, rpcSubscriptions })
	const airdrop = airdropFactory({ rpc, rpcSubscriptions })

	const sendTransaction = async (
		feePayer: KeyPairSigner,
		instructions: Array<Instruction>,
	): Promise<Signature> => {
		const { value: latestBlockhash } = await rpc.getLatestBlockhash().send()
		const transaction = await signTransactionMessageWithSigners(
			pipe(
				createTransactionMessage({ version: 'legacy' }),
				(message) => setTransactionMessageFeePayerSigner(feePayer, message),
				(message) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, message),
				(message) => appendTransactionMessageInstructions(instructions, message),
			),
		)
		assertIsTransactionWithBlockhashLifetime(transaction)
		await sendAndConfirmTransaction(transaction, { commitment: 'confirmed' })
		return getSignatureFromTransaction(transaction)
	}

	const fund = (recipientAddress: Address) =>
		airdrop({ recipientAddress, lamports: AIRDROP_AMOUNT, commitment: 'confirmed' })

	const createFundedSigner = async () => {
		const signer = await generateKeyPairSigner()
		await fund(signer.address)
		return signer
	}

	return { rpc, sendTransaction, fund, createFundedSigner }
}

/** Fills the ignore-check view of a Question, which the runner reads, from the Kit client's. */
export const getQuestionView = (
	question: Question,
): Pick<QuestionView, 'pending' | 'openRequestNumber' | 'deadline'> => {
	const attempts = unwrapOption(question.attempts)
	return {
		pending: question.state === QuestionState.Pending,
		openRequestNumber: attempts !== null && isSome(attempts.requestedAt) ? attempts.requestNumber : null,
		deadline: question.deadline,
	}
}

/** The bytes Opal's Config stores for a workflow name: the first 10 hex characters of its SHA-256. */
const encodeWorkflowName = (workflowName: string) =>
	new TextEncoder().encode(new CryptoHasher('sha256').update(workflowName).digest('hex').slice(0, 10))

const createUsdcAccount = async (solana: Solana, payer: KeyPairSigner, owner: Address) => {
	await solana.sendTransaction(payer, [
		await getCreateAssociatedTokenIdempotentInstructionAsync({ payer, owner, mint: DEVNET_USDC }),
	])
	return findUsdcAccount(owner)
}

/** The Fee a Route's account holds, in the Fee mint's base units. */
export const getRouteFee = async (solana: Solana, kind: RouteKind) =>
	(await fetchRouteSettings(solana.rpc, await findRouteAccount(kind), { commitment: 'confirmed' })).data.params.fee

/** The USDC a token account holds, in base units, or zero if it doesn't exist yet. */
export const getUsdcBalance = async (solana: Solana, tokenAccount: Address) => {
	const account = await fetchMaybeToken(solana.rpc, tokenAccount, { commitment: 'confirmed' })
	return account.exists ? account.data.amount : 0n
}

/**
 * Initializes Opal's Config, registers `parallel-decisions` (slot 0) and
 * `exa-decisions` (slot 1) as open Panel members, sets `parallel-decisions` as
 * the default Panel member, and initializes every Route's account with a Fee of
 * zero in one transaction.
 */
// Default Panel member bitmask: slot 0 (`parallel-decisions`).
const DEFAULT_PANEL_MEMBERS_MASK = 1 << 0

export const initializeConfig = async (
	solana: Solana,
	upgradeAuthority: KeyPairSigner,
	workflowName: string,
	forwarderState: Address,
) => {
	const programData = await findProgramDataPda()
	const treasury = await createUsdcAccount(solana, upgradeAuthority, upgradeAuthority.address)
	const initializeRouteSettingsInstructions = await Promise.all(
		ROUTE_KINDS.map(async (kind) =>
			getInitializeRouteSettingsInstructionAsync({
				admin: upgradeAuthority,
				routeSettings: await findRouteAccount(kind),
				route: Route[kind],
				params: { fee: 0n },
			}),
		),
	)
	await solana.sendTransaction(upgradeAuthority, [
		await getInitializeConfigInstructionAsync({
			upgradeAuthority,
			programData,
			treasury,
			params: {
				admin: upgradeAuthority.address,
				feeMint: DEVNET_USDC,
				treasury,
				forwarderProgram: MOCK_FORWARDER_PROGRAM,
				forwarderState,
				workflowOwner: SIMULATOR_WORKFLOW_OWNER,
				workflowName: encodeWorkflowName(workflowName),
			},
		}),
		await getAddPanelMemberInstructionAsync({
			admin: upgradeAuthority,
			name: encodePanelMemberName(PARALLEL_DECISIONS_MEMBER),
		}),
		await getAddPanelMemberInstructionAsync({
			admin: upgradeAuthority,
			name: encodePanelMemberName(EXA_DECISIONS_MEMBER),
		}),
		await getSetDefaultPanelMembersInstructionAsync({
			admin: upgradeAuthority,
			defaultPanelMembers: DEFAULT_PANEL_MEMBERS_MASK,
		}),
		...initializeRouteSettingsInstructions,
	])
	return treasury
}

export type QuestionInput = {
	specification: SpecificationArgs
	outcomeCount: number
	// Asked now when it is left out.
	askTime?: bigint
	// Opal's default applies when it is left out.
	deadline?: bigint
	route: RouteConfigArgs
}

// Opal refuses an Ask time in the past, and the cluster's clock moves on while
// a creation is sent, so a Question asked now takes an Ask time this many
// seconds after the clock reads just before sending: a few slots.
const ASK_NOW_MARGIN_SECONDS = 2n

// A slow send can still execute after that Ask time. Each try reads the clock
// again, so a second try only fails if the cluster is that slow twice more.
const ASK_NOW_TRIES = 3

const CLOCK_POLL_MILLISECONDS = 200

// Waiting for the Ask time reads the clock many times, and once the Question
// exists a failed read is retried this many times in a row before giving up.
const CLOCK_READ_TRIES = 3

const getClusterTime = async (solana: Solana) =>
	(await fetchSysvarClock(solana.rpc, { commitment: 'processed' })).unixTimestamp

const waitForClusterTime = async (solana: Solana, time: bigint) => {
	for (let failedReads = 0; ; ) {
		try {
			if ((await getClusterTime(solana)) >= time) {
				return
			}
			failedReads = 0
		} catch (thrownObject) {
			failedReads++
			if (failedReads === CLOCK_READ_TRIES) {
				throw thrownObject
			}
		}
		await Bun.sleep(CLOCK_POLL_MILLISECONDS)
	}
}

/** Returns why Opal would refuse `deadline` for a Question asked at `askTime`, or `undefined` if it wouldn't. */
export const getDeadlineRefusal = (askTime: bigint, deadline: bigint | undefined) => {
	if (deadline === undefined) {
		return undefined
	}
	const deadlineAfterAskTime = deadline - askTime
	if (deadlineAfterAskTime < MIN_DEADLINE_AFTER_ASK_TIME || deadlineAfterAskTime > MAX_DEADLINE_AFTER_ASK_TIME) {
		return `The Deadline must be from ${MIN_DEADLINE_AFTER_ASK_TIME} to ${MAX_DEADLINE_AFTER_ASK_TIME} seconds after the Ask time`
	}
	return undefined
}

// A preflight refusal wraps the program's error, and a refusal on execution is the program's error.
const isAskTimeInPast = (thrownObject: unknown, instruction: Instruction) =>
	[thrownObject, thrownObject instanceof Error ? thrownObject.cause : undefined].some((error) =>
		isOpalError(error, { instructions: [instruction] }, OPAL_ERROR__ASK_TIME_IN_PAST),
	)

/**
 * Creates a Question on the Route in `input`, as an Integrator paying the Fee
 * its Route's account holds from its own USDC account. A Question asked now is
 * returned once its Ask time has come, so Attempts can be requested at once.
 * Its Deadline is checked against the Ask time it is sent with.
 */
export const createQuestion = async (
	solana: Solana,
	integrator: KeyPairSigner,
	treasury: Address,
	input: QuestionInput,
) => {
	const id = BigInt(Date.now())
	const [question] = await findQuestionPda({ creator: integrator.address, id })
	const payerTokenAccount = await createUsdcAccount(solana, integrator, integrator.address)
	const routeSettings = await findRouteAccount(input.route.__kind)
	const getInstruction = (askTime: bigint) =>
		getCreateQuestionInstructionAsync({
			creator: integrator,
			payer: integrator,
			routeSettings,
			feeMint: DEVNET_USDC,
			payerTokenAccount,
			treasury,
			tokenProgram: TOKEN_PROGRAM_ADDRESS,
			id,
			specification: input.specification,
			outcomeCount: input.outcomeCount,
			askTime,
			deadline: input.deadline ?? null,
			route: input.route,
		})
	if (input.askTime !== undefined) {
		await solana.sendTransaction(integrator, [await getInstruction(input.askTime)])
		return question
	}
	for (let tries = 1; ; tries++) {
		const askTime = (await getClusterTime(solana)) + ASK_NOW_MARGIN_SECONDS
		const deadlineRefusal = getDeadlineRefusal(askTime, input.deadline)
		if (deadlineRefusal !== undefined) {
			throw new Error(deadlineRefusal)
		}
		const instruction = await getInstruction(askTime)
		try {
			await solana.sendTransaction(integrator, [instruction])
		} catch (thrownObject) {
			if (tries < ASK_NOW_TRIES && isAskTimeInPast(thrownObject, instruction)) {
				continue
			}
			throw thrownObject
		}
		try {
			await waitForClusterTime(solana, askTime)
		} catch (thrownObject) {
			throw new Error(
				`Created Question ${question}, but couldn't wait for its Ask time: ${ensureError(thrownObject).message}`,
			)
		}
		return question
	}
}

/** Requests an Attempt for each Question, in one transaction. */
export const requestAttempts = (solana: Solana, requester: KeyPairSigner, questions: Array<Address>) =>
	solana.sendTransaction(
		requester,
		questions.map((question) => getRequestAttemptInstruction({ question })),
	)
