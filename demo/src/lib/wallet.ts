import { fetchMaybeToken } from '@solana-program/token'
import {
	type Address,
	address,
	appendTransactionMessageInstructions,
	type Base64EncodedWireTransaction,
	compileTransaction,
	createNoopSigner,
	createSolanaRpc,
	createTransactionMessage,
	getBase58Decoder,
	getBase64Decoder,
	getSolanaErrorFromTransactionError,
	getTransactionEncoder,
	type Instruction,
	isSolanaError,
	pipe,
	setTransactionMessageFeePayerSigner,
	setTransactionMessageLifetimeUsingBlockhash,
	type Signature,
	SOLANA_ERROR__INSTRUCTION_ERROR__CUSTOM,
	SOLANA_ERROR__JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE,
	unwrapSimulationError,
} from '@solana/kit'
import { fetchSysvarClock } from '@solana/sysvars'
import {
	SolanaSignAndSendTransaction,
	type SolanaSignAndSendTransactionFeature,
	SolanaSignTransaction,
	type SolanaSignTransactionFeature,
} from '@solana/wallet-standard-features'
import { getWallets, type Wallets } from '@wallet-standard/app'
import {
	type AnswerArgs,
	fetchConfig,
	fetchQuestion,
	fetchRouteSettings,
	findConfigPda,
	findQuestionPda,
	getAttestInstruction,
	getFinalizeInstruction,
	getOverruleInstruction,
	getRequestAttemptInstruction,
	getVetoInstruction,
	getVoidAfterDeadlineInstruction,
	OPAL_ERROR__ANSWER_FINAL,
	OPAL_ERROR__ASK_TIME_IN_PAST,
	OPAL_ERROR__AT_OR_AFTER_DEADLINE,
	OPAL_ERROR__ATTEMPT_INTERVAL_NOT_PASSED,
	OPAL_ERROR__BEFORE_ASK_TIME,
	OPAL_ERROR__BEFORE_DEADLINE,
	OPAL_ERROR__INVALID_ATTEMPT_INTERVAL,
	OPAL_ERROR__INVALID_DEADLINE,
	OPAL_ERROR__INVALID_MINIMUM_CONFIDENCE,
	OPAL_ERROR__INVALID_OUTCOME,
	OPAL_ERROR__INVALID_OUTCOME_COUNT,
	OPAL_ERROR__INVALID_PANEL_MEMBERS,
	OPAL_ERROR__INVALID_REVIEW_WINDOW,
	OPAL_ERROR__INVALID_SPECIFICATION_LENGTH,
	OPAL_ERROR__INVALID_THRESHOLD,
	OPAL_ERROR__NO_ATTEST_STEP,
	OPAL_ERROR__NO_PANEL_STEP,
	OPAL_ERROR__NO_REVIEW_STEP,
	OPAL_ERROR__NOT_ATTESTER,
	OPAL_ERROR__NOT_REVIEWER,
	OPAL_ERROR__OVERRULE_NOT_ALLOWED,
	OPAL_ERROR__QUESTION_NOT_ANSWERED,
	OPAL_ERROR__QUESTION_NOT_PENDING,
	OPAL_ERROR__REQUEST_STILL_OPEN,
	OPAL_ERROR__REVIEW_WINDOW_OPEN,
	type OpalError,
	Route,
} from '../../../workflow/answer-question/opal-client'
import {
	buildCreateQuestionInstructions,
	generateQuestionId,
	isOpalInstructionError,
	toRouteConfigArgs,
	validateDeadlineOffset,
} from '../shared/create-question'
import { findRouteSettingsPda } from '../../../workflow/answer-question/devnet/addresses'
import { findUsdcAccount, formatUsdc } from '../../../workflow/answer-question/devnet/usdc'
import {
	decodeArweaveTxId,
	decodeOpalEventsFromLogs,
	type DecodedOpalEvent,
	hexToBytes,
	type RouteInput,
} from '../shared/opal'

export const SOLANA_DEVNET_CHAIN = 'solana:devnet' as const

const WALLET_ASK_NOW_MARGIN_SECONDS = 20n
const ASK_NOW_TRIES = 3
const CLOCK_POLL_MS = 250
const CLOCK_READ_TRIES = 3
const CLUSTER_TIME_TIMEOUT_MS = 30_000
const CONFIRM_POLL_MS = 500
const CONFIRM_TIMEOUT_MS = 60_000

export type StandardWallet = ReturnType<Wallets['get']>[number]
export type StandardWalletAccount = StandardWallet['accounts'][number]

type StandardConnectFeature = {
	'standard:connect': {
		version: '1.0.0'
		connect: (input?: { silent?: boolean }) => Promise<{ accounts: readonly StandardWalletAccount[] }>
	}
}

type StandardDisconnectFeature = {
	'standard:disconnect': {
		version: '1.0.0'
		disconnect: () => Promise<void>
	}
}

type StandardEventsFeature = {
	'standard:events': {
		version: '1.0.0'
		on: (
			event: 'change',
			listener: (properties: {
				chains?: StandardWallet['chains']
				features?: StandardWallet['features']
				accounts?: StandardWallet['accounts']
			}) => void,
		) => () => void
	}
}

export type WalletBalances = {
	solLamports: bigint
	usdcMinorUnits: bigint
	usdcFormatted: string
	usdcAtaExists: boolean
}

export const getDemoRpcUrl = (): string =>
	typeof window !== 'undefined' ? `${window.location.origin}/api/rpc` : 'https://demo.opalhq.xyz/api/rpc'

export const getDemoRpc = () => createSolanaRpc(getDemoRpcUrl())

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export const isSolanaDevnetWallet = (wallet: StandardWallet): boolean => {
	const supportsDevnet = wallet.chains.includes(SOLANA_DEVNET_CHAIN)
	const supportsSigning =
		SolanaSignAndSendTransaction in wallet.features || SolanaSignTransaction in wallet.features
	return supportsDevnet && supportsSigning
}

export const subscribeAvailableSolanaWallets = (
	onChange: (wallets: Array<StandardWallet>) => void,
): (() => void) => {
	if (typeof window === 'undefined') return () => {}
	const registry = getWallets()
	const emit = () => onChange(registry.get().filter(isSolanaDevnetWallet))
	emit()
	const offRegister = registry.on('register', emit)
	const offUnregister = registry.on('unregister', emit)
	return () => {
		offRegister()
		offUnregister()
	}
}

export const subscribeWalletChanges = (
	wallet: StandardWallet,
	onChange: (accounts: readonly StandardWalletAccount[]) => void,
): (() => void) => {
	if (!('standard:events' in wallet.features)) return () => {}
	const feature = (wallet.features as StandardEventsFeature)['standard:events']
	return feature.on('change', (props) => {
		if (props.accounts) {
			onChange(props.accounts)
		}
	})
}

export const connectSolanaWallet = async (
	wallet: StandardWallet,
	silent = false,
): Promise<readonly StandardWalletAccount[]> => {
	if (!('standard:connect' in wallet.features)) {
		throw new Error(`${wallet.name} does not support Wallet Standard connect`)
	}
	const feature = (wallet.features as StandardConnectFeature)['standard:connect']
	const result = await feature.connect(silent ? { silent: true } : undefined)
	const devnetAccounts = result.accounts.filter(
		(account) => account.chains.length === 0 || account.chains.includes(SOLANA_DEVNET_CHAIN),
	)
	return devnetAccounts.length > 0 ? devnetAccounts : result.accounts
}

export const disconnectSolanaWallet = async (wallet: StandardWallet): Promise<void> => {
	if (!('standard:disconnect' in wallet.features)) return
	const feature = (wallet.features as StandardDisconnectFeature)['standard:disconnect']
	await feature.disconnect()
}

export const readWalletBalances = async (ownerAddress: Address, feeMint?: Address): Promise<WalletBalances> => {
	const rpc = getDemoRpc()
	const resolvedFeeMint =
		feeMint ?? (await fetchConfig(rpc, (await findConfigPda())[0], { commitment: 'confirmed' })).data.params.feeMint
	const ata = await findUsdcAccount(ownerAddress, resolvedFeeMint)
	const [{ value: solLamports }, maybeToken] = await Promise.all([
		rpc.getBalance(ownerAddress, { commitment: 'confirmed' }).send(),
		fetchMaybeToken(rpc, ata, { commitment: 'confirmed' }),
	])
	const usdcMinorUnits = maybeToken.exists ? maybeToken.data.amount : 0n
	return {
		solLamports,
		usdcMinorUnits,
		usdcFormatted: formatUsdc(usdcMinorUnits),
		usdcAtaExists: maybeToken.exists,
	}
}

// Codama's generated error messages are stripped in production bundles (NODE_ENV === 'production'),
// so the Demo wallet client keeps readable copy here.
const OPAL_ERROR_COPY: Partial<Record<OpalError, string>> = {
	[OPAL_ERROR__BEFORE_ASK_TIME]: "The Question's Ask time hasn't arrived yet",
	[OPAL_ERROR__AT_OR_AFTER_DEADLINE]: "The Question's Deadline has passed",
	[OPAL_ERROR__QUESTION_NOT_PENDING]: "This Question isn't Pending",
	[OPAL_ERROR__ATTEMPT_INTERVAL_NOT_PASSED]: "The Question's Attempt interval hasn't passed since the last counted Attempt",
	[OPAL_ERROR__REQUEST_STILL_OPEN]: 'Another Attempt request is already open',
	[OPAL_ERROR__BEFORE_DEADLINE]: "A Question can't be voided before its Deadline",
	[OPAL_ERROR__INVALID_OUTCOME_COUNT]: 'Outcome count must be from 2 to 32',
	[OPAL_ERROR__INVALID_SPECIFICATION_LENGTH]: 'Specification byte length is out of range',
	[OPAL_ERROR__INVALID_DEADLINE]: 'Deadline is outside the allowed range',
	[OPAL_ERROR__INVALID_ATTEMPT_INTERVAL]: 'Attempt interval is outside the allowed range',
	[OPAL_ERROR__INVALID_MINIMUM_CONFIDENCE]: 'Minimum confidence must be between 51% and 100%',
	[OPAL_ERROR__INVALID_PANEL_MEMBERS]: 'Selected Panel members must be 1 to 5 open slots',
	[OPAL_ERROR__INVALID_THRESHOLD]: 'Threshold must be from a majority up to the number of selected Panel members',
	[OPAL_ERROR__INVALID_REVIEW_WINDOW]: 'Review window is outside the allowed range',
	[OPAL_ERROR__NO_REVIEW_STEP]: "This Question's Route has no Review Step",
	[OPAL_ERROR__NO_PANEL_STEP]: "This Question's Route has no Panel Step",
	[OPAL_ERROR__NO_ATTEST_STEP]: "This Question's Route has no Attest Step",
	[OPAL_ERROR__NOT_REVIEWER]: 'Only the named Reviewer wallet can Veto or Overrule this Question',
	[OPAL_ERROR__ANSWER_FINAL]: "This Question's Answer is already Final",
	[OPAL_ERROR__QUESTION_NOT_ANSWERED]: "This Question isn't Answered",
	[OPAL_ERROR__OVERRULE_NOT_ALLOWED]: 'This Question does not allow the Reviewer to Overrule',
	[OPAL_ERROR__INVALID_OUTCOME]: 'That Outcome index does not exist on this Question',
	[OPAL_ERROR__REVIEW_WINDOW_OPEN]: "The Review window hasn't ended yet",
	[OPAL_ERROR__NOT_ATTESTER]: 'Only the named Attester wallet can Attest this Question',
	[OPAL_ERROR__ASK_TIME_IN_PAST]: 'Ask time fell in the past; retrying with fresh cluster time',
}

const KNOWN_OPAL_CODES = Object.keys(OPAL_ERROR_COPY).map(Number) as Array<OpalError>

const translateWalletError = (thrown: unknown, instructions: ReadonlyArray<Instruction>): Error => {
	const cause = unwrapSimulationError(thrown)
	for (const code of KNOWN_OPAL_CODES) {
		if (isOpalInstructionError(thrown, instructions, code)) {
			return new Error(OPAL_ERROR_COPY[code] ?? `Opal error ${code}`, { cause })
		}
	}
	if (isOpalInstructionError(thrown, instructions)) {
		// The generated getOpalErrorMessage is stripped from production builds, so the message
		// comes from the AnchorError line in the simulation's logs.
		if (thrown instanceof Error && thrown.message.includes('Error Message:')) {
			const match = /Error Message:\s*([^\n]+)/.exec(thrown.message)
			if (match) return new Error(match[1].trim(), { cause })
		}
		return new Error(thrown instanceof Error ? thrown.message : 'Opal rejected this instruction', { cause })
	}

	const candidates = [thrown, thrown instanceof Error ? thrown.cause : undefined]
	for (const candidate of candidates) {
		if (isSolanaError(candidate, SOLANA_ERROR__JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE)) {
			const msg = candidate instanceof Error ? candidate.message : String(candidate)
			const customMatch = /custom program error:\s*0x([0-9a-f]+)/i.exec(msg)
			if (customMatch) {
				const code = Number.parseInt(customMatch[1], 16) as OpalError
				if (OPAL_ERROR_COPY[code]) {
					return new Error(OPAL_ERROR_COPY[code], { cause })
				}
			}
		}
		if (isSolanaError(candidate, SOLANA_ERROR__INSTRUCTION_ERROR__CUSTOM)) {
			const code = (candidate as { context?: { code?: number } }).context?.code as OpalError | undefined
			if (code !== undefined && OPAL_ERROR_COPY[code]) {
				return new Error(OPAL_ERROR_COPY[code], { cause: candidate })
			}
		}
	}

	return thrown instanceof Error ? thrown : new Error(String(thrown))
}

const transactionEncoder = getTransactionEncoder()
const base58Decoder = getBase58Decoder()
const base64Decoder = getBase64Decoder()

const sendAndConfirmWithWallet = async (
	wallet: StandardWallet,
	account: StandardWalletAccount,
	instructions: ReadonlyArray<Instruction>,
): Promise<{ signature: Signature; logs: ReadonlyArray<string> }> => {
	const rpc = getDemoRpc()
	const feePayer = createNoopSigner(address(account.address))
	const { value: latestBlockhash } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send()

	const txMessage = pipe(
		createTransactionMessage({ version: 'legacy' }),
		(msg) => setTransactionMessageFeePayerSigner(feePayer, msg),
		(msg) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, msg),
		(msg) => appendTransactionMessageInstructions([...instructions], msg),
	)
	const compiledTx = compileTransaction(txMessage)
	const serializedTx = Uint8Array.from(transactionEncoder.encode(compiledTx))

	let signature: Signature
	try {
		if (SolanaSignAndSendTransaction in wallet.features) {
			const feature = (wallet.features as SolanaSignAndSendTransactionFeature)[SolanaSignAndSendTransaction]
			const [output] = await feature.signAndSendTransaction({
				account,
				chain: SOLANA_DEVNET_CHAIN,
				transaction: serializedTx,
				options: { commitment: 'confirmed' },
			})
			signature = base58Decoder.decode(output.signature) as Signature
		} else if (SolanaSignTransaction in wallet.features) {
			const feature = (wallet.features as SolanaSignTransactionFeature)[SolanaSignTransaction]
			const [output] = await feature.signTransaction({
				account,
				chain: SOLANA_DEVNET_CHAIN,
				transaction: serializedTx,
			})
			const wireTx = base64Decoder.decode(output.signedTransaction) as Base64EncodedWireTransaction
			signature = await rpc
				.sendTransaction(wireTx, { encoding: 'base64', preflightCommitment: 'confirmed' })
				.send()
		} else {
			throw new Error(`${wallet.name} cannot sign Solana transactions`)
		}
	} catch (thrown) {
		throw translateWalletError(thrown, instructions)
	}

	const deadline = Date.now() + CONFIRM_TIMEOUT_MS
	while (Date.now() < deadline) {
		const {
			value: [status],
		} = await rpc.getSignatureStatuses([signature], { searchTransactionHistory: true }).send()
		if (status) {
			if (status.err !== null) {
				let logs: ReadonlyArray<string> = []
				try {
					const tx = await rpc
						.getTransaction(signature, {
							commitment: 'confirmed',
							encoding: 'json',
							maxSupportedTransactionVersion: 0,
						})
						.send()
					logs = tx?.meta?.logMessages ?? []
				} catch {
					// Fall back to the status error if log retrieval fails.
				}
				const txError = getSolanaErrorFromTransactionError(status.err as string | Record<string, unknown>)
				const translated = translateWalletError(txError, instructions)
				if (translated.message !== txError.message) {
					throw translated
				}
				const errorLog = logs.find((line) => line.includes('Error Code:') || line.includes('Error Message:'))
				throw new Error(errorLog ?? `Transaction ${signature} failed: ${JSON.stringify(status.err)}`, {
					cause: txError,
				})
			}
			if (status.confirmationStatus === 'confirmed' || status.confirmationStatus === 'finalized') {
				try {
					const tx = await rpc
						.getTransaction(signature, {
							commitment: 'confirmed',
							encoding: 'json',
							maxSupportedTransactionVersion: 0,
						})
						.send()
					return { signature, logs: tx?.meta?.logMessages ?? [] }
				} catch {
					return { signature, logs: [] }
				}
			}
		}
		await sleep(CONFIRM_POLL_MS)
	}

	throw new Error(`Timed out waiting for transaction ${signature} confirmation`)
}

const getClusterTime = async (abortSignal?: AbortSignal): Promise<bigint> => {
	const rpc = getDemoRpc()
	return (await fetchSysvarClock(rpc, { commitment: 'confirmed', abortSignal })).unixTimestamp
}

export const waitForClusterTime = async (targetTime: bigint, timeoutMs = CLUSTER_TIME_TIMEOUT_MS): Promise<void> => {
	const deadline = Date.now() + timeoutMs
	const timeoutError = () => new Error(`Timed out waiting for cluster time ${targetTime}`)
	for (let failedReads = 0; Date.now() < deadline; ) {
		const remainingBeforeRead = deadline - Date.now()
		if (remainingBeforeRead <= 0) {
			throw timeoutError()
		}
		const controller = new AbortController()
		let timeoutId: ReturnType<typeof setTimeout> | undefined
		let timedOut = false
		try {
			const time = await Promise.race([
				getClusterTime(controller.signal),
				new Promise<never>((_, reject) => {
					timeoutId = setTimeout(() => {
						timedOut = true
						controller.abort()
						reject(timeoutError())
					}, remainingBeforeRead)
				}),
			])
			if (time >= targetTime) {
				return
			}
			if (Date.now() >= deadline) {
				throw timeoutError()
			}
			failedReads = 0
		} catch (thrown) {
			if (timedOut || Date.now() >= deadline) {
				throw timeoutError()
			}
			failedReads++
			if (failedReads >= CLOCK_READ_TRIES) {
				throw thrown
			}
		} finally {
			if (timeoutId !== undefined) {
				clearTimeout(timeoutId)
			}
		}
		const remaining = deadline - Date.now()
		if (remaining <= 0) {
			throw timeoutError()
		}
		await sleep(Math.min(CLOCK_POLL_MS, remaining))
		if (Date.now() >= deadline) {
			throw timeoutError()
		}
	}
	throw timeoutError()
}

export const createQuestionWithWallet = async (
	wallet: StandardWallet,
	account: StandardWalletAccount,
	params: {
		specification: { arweaveTxId: string; length: number; sha256Hex: string }
		outcomeCount: number
		deadlineOffsetSeconds?: bigint
		route: RouteInput
	},
): Promise<{
	question: Address
	signature: Signature
	id: string
	askTime: string
	deadline: string | null
}> => {
	const rpc = getDemoRpc()
	const owner = address(account.address)
	const walletSigner = createNoopSigner(owner)

	const [configAddress] = await findConfigPda()
	const routeSettingsAddress = await findRouteSettingsPda(Route[params.route.kind])
	const [{ data: config }, { data: routeSettings }] = await Promise.all([
		fetchConfig(rpc, configAddress, { commitment: 'confirmed' }),
		fetchRouteSettings(rpc, routeSettingsAddress, { commitment: 'confirmed' }),
	])
	const balances = await readWalletBalances(owner, config.params.feeMint)

	if (balances.solLamports < 5_000_000n) {
		throw new Error('Wallet needs devnet SOL for transaction fees and Question account rent')
	}
	const routeFee = routeSettings.params.fee
	if (balances.usdcMinorUnits < routeFee) {
		throw new Error(
			`Wallet USDC balance (${balances.usdcFormatted} USDC) is below the Route Fee (${formatUsdc(routeFee)} USDC)`,
		)
	}

	const payerTokenAccount = await findUsdcAccount(owner, config.params.feeMint)
	const arweaveTransactionId = decodeArweaveTxId(params.specification.arweaveTxId)
	const sha256Bytes = hexToBytes(params.specification.sha256Hex)
	const id = generateQuestionId()
	const [question] = await findQuestionPda({ creator: owner, id })
	const routeConfig = toRouteConfigArgs(params.route, config.defaultPanelMembers)

	// Validate Deadline bounds upfront before prompting the wallet to sign.
	validateDeadlineOffset(0n, params.deadlineOffsetSeconds)

	for (let tries = 1; ; tries++) {
		const askTime = (await getClusterTime()) + WALLET_ASK_NOW_MARGIN_SECONDS
		const deadline = validateDeadlineOffset(askTime, params.deadlineOffsetSeconds)
		const instructions = await buildCreateQuestionInstructions({
			payer: walletSigner,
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
		})
		try {
			const { signature } = await sendAndConfirmWithWallet(wallet, account, instructions)
			return {
				question,
				signature,
				id: id.toString(),
				askTime: askTime.toString(),
				deadline: deadline?.toString() ?? null,
			}
		} catch (thrown) {
			if (
				tries < ASK_NOW_TRIES &&
				isOpalInstructionError(thrown, instructions, OPAL_ERROR__ASK_TIME_IN_PAST)
			) {
				continue
			}
			throw thrown
		}
	}
}

export const requestAttemptWithWallet = async (
	wallet: StandardWallet,
	account: StandardWalletAccount,
	questionAddress: string,
): Promise<{ signature: Signature; events: Array<DecodedOpalEvent> }> => {
	const ix = getRequestAttemptInstruction({ question: address(questionAddress) })
	const { signature, logs } = await sendAndConfirmWithWallet(wallet, account, [ix])
	return { signature, events: decodeOpalEventsFromLogs(logs) }
}

const requireReviewerQuestion = async (
	rpc: ReturnType<typeof getDemoRpc>,
	questionAddr: Address,
	accountAddress: string,
): Promise<void> => {
	const { data: question } = await fetchQuestion(rpc, questionAddr, { commitment: 'confirmed' })
	if (question.route.__kind !== 'ReviewedPanel') {
		throw new Error('This Question has no Review Step')
	}
	if (question.route.review.reviewer !== accountAddress) {
		throw new Error(`Connected wallet is not the Reviewer (${question.route.review.reviewer})`)
	}
}

export const vetoWithWallet = async (
	wallet: StandardWallet,
	account: StandardWalletAccount,
	questionAddress: string,
): Promise<{ signature: Signature }> => {
	const rpc = getDemoRpc()
	const questionAddr = address(questionAddress)
	await requireReviewerQuestion(rpc, questionAddr, account.address)
	const reviewer = createNoopSigner(address(account.address))
	const ix = getVetoInstruction({ reviewer, question: questionAddr })
	const { signature } = await sendAndConfirmWithWallet(wallet, account, [ix])
	return { signature }
}

export const overruleWithWallet = async (
	wallet: StandardWallet,
	account: StandardWalletAccount,
	questionAddress: string,
	outcome: number,
): Promise<{ signature: Signature }> => {
	const rpc = getDemoRpc()
	const questionAddr = address(questionAddress)
	await requireReviewerQuestion(rpc, questionAddr, account.address)
	const reviewer = createNoopSigner(address(account.address))
	const ix = getOverruleInstruction({ reviewer, question: questionAddr, outcome })
	const { signature } = await sendAndConfirmWithWallet(wallet, account, [ix])
	return { signature }
}

export const attestWithWallet = async (
	wallet: StandardWallet,
	account: StandardWalletAccount,
	questionAddress: string,
	answerInput: { kind: 'Outcome'; index: number } | { kind: 'Void' },
): Promise<{ signature: Signature }> => {
	const rpc = getDemoRpc()
	const questionAddr = address(questionAddress)
	const { data: question } = await fetchQuestion(rpc, questionAddr, { commitment: 'confirmed' })
	if (question.route.__kind !== 'TrustedAttester') {
		throw new Error('This Question has no Attest Step')
	}
	if (question.route.attest.attester !== account.address) {
		throw new Error(`Connected wallet is not the Attester (${question.route.attest.attester})`)
	}
	const attester = createNoopSigner(address(account.address))
	const answer: AnswerArgs =
		answerInput.kind === 'Void' ? { __kind: 'Void' } : { __kind: 'Outcome', fields: [answerInput.index] }
	const ix = getAttestInstruction({ attester, question: questionAddr, answer })
	const { signature } = await sendAndConfirmWithWallet(wallet, account, [ix])
	return { signature }
}

export const finalizeWithWallet = async (
	wallet: StandardWallet,
	account: StandardWalletAccount,
	questionAddress: string,
): Promise<{ signature: Signature }> => {
	const ix = getFinalizeInstruction({ question: address(questionAddress) })
	const { signature } = await sendAndConfirmWithWallet(wallet, account, [ix])
	return { signature }
}

export const voidAfterDeadlineWithWallet = async (
	wallet: StandardWallet,
	account: StandardWalletAccount,
	questionAddress: string,
): Promise<{ signature: Signature }> => {
	const ix = getVoidAfterDeadlineInstruction({ question: address(questionAddress) })
	const { signature } = await sendAndConfirmWithWallet(wallet, account, [ix])
	return { signature }
}
