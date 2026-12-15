import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { sha256 } from '@noble/hashes/sha2.js'
import {
	AccountState,
	getTokenDecoder,
	getTokenEncoder,
	getTokenSize,
	TOKEN_PROGRAM_ADDRESS,
} from '@solana-program/token'
import {
	AccountRole,
	type Address,
	address,
	appendTransactionMessageInstructions,
	compileTransaction,
	containsBytes,
	createKeyPairSignerFromBytes,
	createNoopSigner,
	createTransactionMessage,
	decompileTransactionMessage,
	generateKeyPair,
	getAddressDecoder,
	getAddressEncoder,
	getBase58Decoder,
	getBase58Encoder,
	getBase64Decoder,
	getBase64Encoder,
	getCompiledTransactionMessageDecoder,
	getSolanaErrorFromTransactionError,
	getTransactionDecoder,
	getU32Encoder,
	type Instruction,
	type KeyPairSigner,
	lamports,
	pipe,
	type ReadonlyUint8Array,
	setTransactionMessageFeePayer,
	type Signature,
	type Transaction,
	type TransactionSigner,
	unixTimestamp,
} from '@solana/kit'
import { getSysvarClockEncoder, SYSVAR_CLOCK_ADDRESS } from '@solana/sysvars'
import { Effect, Layer } from 'effect'
import { FailedTransactionMetadata, LiteSVM, type TransactionMetadata } from 'litesvm'
import {
	deriveWorkflowAddresses,
	findProgramDataPda,
	findRouteSettingsPda,
	MOCK_FORWARDER_PROGRAM,
} from '../../../workflow/answer-question/devnet/addresses'
import { encodePanelMemberName } from '../../../workflow/answer-question/opal'
import {
	CREATE_QUESTION_DISCRIMINATOR,
	findConfigPda,
	findQuestionPda,
	getAddPanelMemberInstructionAsync,
	getConfigDecoder,
	getInitializeConfigInstructionAsync,
	getInitializeRouteSettingsInstructionAsync,
	getQuestionDecoder,
	getReportEncoder,
	getRequestAttemptInstruction,
	getRouteSettingsDecoder,
	getSetDefaultPanelMembersInstructionAsync,
	OPAL_PROGRAM_ADDRESS,
	parseCreateQuestionInstruction,
	type ReportArgs,
	Route,
	type RouteConfigArgs,
} from '../../../workflow/answer-question/opal-client'
import { buildCreateQuestionInstructions } from '../../src/shared/create-question'
import forwarderStateFixture from '../../../workflow/answer-question/tests/fixtures/devnet-mock-forwarder-state.json'
import usdcMintFixture from '../../../workflow/answer-question/tests/fixtures/devnet-usdc-mint.json'
import { DEVNET_USDC, findUsdcAccount, formatUsdc } from '../../../workflow/answer-question/devnet/usdc'
import {
	ARWEAVE_TX_ID_REGEX,
	bytesToHex,
	decodeArweaveTxId,
	hexToBytes,
} from '../../src/shared/opal'
import { PRESET_IDS, PRESETS, type RouteKind, serializeSpecification } from '../../src/shared/presets'
import manifest from '../../src/shared/presets-manifest.json'
import {
	InternalWorkerError,
	SponsorUnavailableError,
	TurnstileFailedError,
	type WorkerError,
} from '../../worker/errors'
import { handleRequestWithLayer } from '../../worker/index'
import type { RateLimitBucket } from '../../worker/rate-limiter-do'
import {
	ArweaveService,
	type ArweaveServiceShape,
	makeInMemoryRateLimitStoreLayer,
	mapTransactionError,
	RateLimitStore,
	type RateLimitStoreShape,
	SolanaSponsorService,
	type SolanaSponsorServiceShape,
	TurnstileService,
	type TurnstileServiceShape,
	WorkerEnv,
	type WorkerServices,
} from '../../worker/services'
import type { Env } from '../../worker/types'

const resolveRepoPath = (fromHelperRelative: string, fromDemoRelative: string): string => {
	if (import.meta.url.startsWith('file:')) {
		return fileURLToPath(new URL(fromHelperRelative, import.meta.url))
	}
	const fromCwd = resolve(process.cwd(), fromDemoRelative)
	return existsSync(fromCwd) ? fromCwd : resolve(process.cwd(), 'demo', fromDemoRelative)
}

const OPAL_SO_PATH = resolveRepoPath('../../../anchor/target/deploy/opal.so', '../anchor/target/deploy/opal.so')
const MOCK_FORWARDER_SO_PATH = resolveRepoPath(
	'../../../workflow/answer-question/tests/fixtures/mock-forwarder.so',
	'../workflow/answer-question/tests/fixtures/mock-forwarder.so',
)

export const DEFAULT_CLUSTER_TIME = 1_800_000_000n
const DEFAULT_SLOT = 100n
const DEFAULT_SPONSOR_SOL_LAMPORTS = 5_000_000_000n
const DEFAULT_SPONSOR_USDC_MINOR_UNITS = 100_000_000n
const DEFAULT_WALLET_SOL_LAMPORTS = 2_000_000_000n
const DEFAULT_WALLET_USDC_MINOR_UNITS = 50_000_000n

export const PRIMARY_ARWEAVE_GATEWAY = 'https://arweave.net'
export const SECONDARY_ARWEAVE_GATEWAY = 'https://ar-io.dev'
const SYSTEM_PROGRAM = address('11111111111111111111111111111111')
export const FORWARDER_STATE = address(forwarderStateFixture.pubkey)

const FORWARDER_METADATA_LENGTH = 45
const REPORT_ID = new Uint8Array([0, 1])
const REPORT_CONTEXT_LENGTH = 96

const textEncoder = new TextEncoder()
const addressEncoder = getAddressEncoder()
const addressDecoder = getAddressDecoder()
const base58Decoder = getBase58Decoder()
const base58Encoder = getBase58Encoder()
const base64Decoder = getBase64Decoder()
const base64Encoder = getBase64Encoder()
const transactionDecoder = getTransactionDecoder()
const compiledMsgDecoder = getCompiledTransactionMessageDecoder()
const sysvarClockEncoder = getSysvarClockEncoder()
const tokenEncoder = getTokenEncoder()
const tokenDecoder = getTokenDecoder()
const configDecoder = getConfigDecoder()
const routeSettingsDecoder = getRouteSettingsDecoder()
const questionDecoder = getQuestionDecoder()
const reportEncoder = getReportEncoder()

const randomBytes = (length: number): Uint8Array => crypto.getRandomValues(new Uint8Array(length))
const randomAddress = (): Address => addressDecoder.decode(randomBytes(32))
const concatBytes = (...parts: ReadonlyArray<ReadonlyUint8Array>): Uint8Array =>
	new Uint8Array(parts.flatMap((part) => [...part]))
const encodeVector = (bytes: ReadonlyUint8Array): Uint8Array => concatBytes(getU32Encoder().encode(bytes.length), bytes)
const sha256OfString = (value: string): Uint8Array => sha256(textEncoder.encode(value))

const WORKFLOW = {
	owner: new Uint8Array(20).fill(0xaa),
	name: textEncoder.encode(bytesToHex(sha256OfString('answer-question')).slice(0, 10)),
}

const REPORT_DISCRIMINATOR = sha256OfString('global:report').subarray(0, 8)

type GeneratedSigner = {
	readonly signer: KeyPairSigner
	readonly keypairBytes: Uint8Array
}

async function generateSignerWithBytes(): Promise<GeneratedSigner> {
	const keypair = await generateKeyPair(true)
	const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', keypair.privateKey))
	const spki = new Uint8Array(await crypto.subtle.exportKey('spki', keypair.publicKey))
	const keypairBytes = new Uint8Array(64)
	keypairBytes.set(pkcs8.slice(-32), 0)
	keypairBytes.set(spki.slice(-32), 32)
	const signer = await createKeyPairSignerFromBytes(keypairBytes)
	return { signer, keypairBytes }
}

/** Extracts raw payload bytes from an ANS-104 DataItem built by `buildSignedSolanaDataItem`. */
const extractAns104Data = (raw: Uint8Array): Uint8Array => {
	let offset = 2 + 64 + 32
	if (raw[offset++] === 1) offset += 32
	if (raw[offset++] === 1) offset += 32
	offset += 8 // skip tag count
	const tagBytesLen = Number(new DataView(raw.buffer, raw.byteOffset + offset, 8).getBigUint64(0, true))
	offset += 8 + tagBytesLen
	return raw.slice(offset)
}

export type RecordedTx = {
	readonly signature: Signature
	readonly slot: bigint
	readonly blockTime: bigint
	readonly err: Record<string, unknown> | null
	readonly logs: ReadonlyArray<string>
}

export type ArweaveEntry = {
	readonly bytes: Uint8Array
	readonly readyAfterChecks: number
	checks: number
}

export type LiteSvmWorldOptions = {
	readonly clusterTime?: bigint
	readonly slot?: bigint
	readonly routeFees?: Partial<Record<RouteKind, bigint>>
	readonly sponsorSolLamports?: bigint
	readonly sponsorUsdcMinorUnits?: bigint
	readonly walletSolLamports?: bigint
	readonly walletUsdcMinorUnits?: bigint
	readonly autoAdvanceAskTime?: boolean
}

export type WorkerLayerOverrides = {
	readonly env?: Partial<Env>
	readonly rateLimitStore?: RateLimitStoreShape
	readonly rateLimitLayer?: Layer.Layer<RateLimitStore>
	readonly turnstile?: Partial<TurnstileServiceShape>
	readonly arweave?: Partial<ArweaveServiceShape>
	readonly sponsor?: Partial<SolanaSponsorServiceShape>
}

const buildFailedSvmError = (result: FailedTransactionMetadata): Error => {
	const err = result.err()
	const logs = result.meta().logs()
	const logText = logs.join('\n') || result.toString()
	if (typeof err === 'object' && err !== null && 'err' in err && typeof err.err === 'function') {
		const ixErr = err as { index: number; err: () => unknown }
		const inner = ixErr.err()
		if (
			typeof inner === 'object' &&
			inner !== null &&
			'code' in inner &&
			typeof (inner as { code: unknown }).code === 'number'
		) {
			const code = (inner as { code: number }).code
			const solanaErr = getSolanaErrorFromTransactionError({
				InstructionError: [ixErr.index, { Custom: code }],
			})
			return new Error(logText, { cause: solanaErr })
		}
	}
	return new Error(logText)
}

const extractRpcInstructionError = (
	result: FailedTransactionMetadata,
): { index: number; code: number } | null => {
	const err = result.err()
	if (typeof err === 'object' && err !== null && 'err' in err && typeof err.err === 'function') {
		const ixErr = err as { index: number; err: () => unknown }
		const inner = ixErr.err()
		if (
			typeof inner === 'object' &&
			inner !== null &&
			'code' in inner &&
			typeof (inner as { code: unknown }).code === 'number'
		) {
			return { index: ixErr.index, code: (inner as { code: number }).code }
		}
	}
	return null
}

/**
 * In-process test world backed by real `LiteSVM` running `opal.so` and
 * Chainlink's `mock-forwarder.so`, exposing an Effect `WorkerServices` layer
 * and JSON-RPC handler for Worker and UI integration tests.
 */
export class LiteSvmWorld {
	readonly svm: LiteSVM
	readonly adminSigner: TransactionSigner
	readonly sponsorSigner: KeyPairSigner
	readonly sponsorKeypairBytes: Uint8Array
	readonly userWalletSigner: KeyPairSigner
	readonly userWalletKeypairBytes: Uint8Array
	readonly transmitter: TransactionSigner
	readonly treasury: Address
	readonly sponsorUsdcAta: Address
	readonly userWalletUsdcAta: Address
	readonly configPda: Address
	readonly forwarderAuthority: Address
	readonly routeSettingsPdas: Record<RouteKind, Address>
	readonly txHistory = new Map<Address, Array<RecordedTx>>()
	readonly txBySig = new Map<Signature, RecordedTx>()
	readonly arweaveStore = new Map<string, ArweaveEntry>()

	private readonly rateLimitStore = new Map<string, Array<RateLimitBucket>>()
	private healthFailureMessage: string | null = null
	private nextSponsorError: WorkerError | null = null
	private turnstileFailureMessage: string | null = null
	private customGatewayDelayChecks = 0
	private autoAdvanceAskTime: boolean

	private constructor(params: {
		svm: LiteSVM
		adminSigner: TransactionSigner
		sponsor: GeneratedSigner
		userWallet: GeneratedSigner
		transmitter: TransactionSigner
		treasury: Address
		sponsorUsdcAta: Address
		userWalletUsdcAta: Address
		configPda: Address
		forwarderAuthority: Address
		routeSettingsPdas: Record<RouteKind, Address>
		autoAdvanceAskTime: boolean
	}) {
		this.svm = params.svm
		this.adminSigner = params.adminSigner
		this.sponsorSigner = params.sponsor.signer
		this.sponsorKeypairBytes = params.sponsor.keypairBytes
		this.userWalletSigner = params.userWallet.signer
		this.userWalletKeypairBytes = params.userWallet.keypairBytes
		this.transmitter = params.transmitter
		this.treasury = params.treasury
		this.sponsorUsdcAta = params.sponsorUsdcAta
		this.userWalletUsdcAta = params.userWalletUsdcAta
		this.configPda = params.configPda
		this.forwarderAuthority = params.forwarderAuthority
		this.routeSettingsPdas = params.routeSettingsPdas
		this.autoAdvanceAskTime = params.autoAdvanceAskTime

		for (const id of PRESET_IDS) {
			const entry = manifest[id]
			if (entry.arweaveTxId) {
				this.arweaveStore.set(entry.arweaveTxId, {
					bytes: serializeSpecification(PRESETS[id].specification),
					readyAfterChecks: 0,
					checks: 0,
				})
			}
		}
	}

	static async create(options: LiteSvmWorldOptions = {}): Promise<LiteSvmWorld> {
		if (!existsSync(OPAL_SO_PATH)) {
			throw new Error(
				`Missing compiled Opal program at ${OPAL_SO_PATH}. Build it once from anchor/ with \`anchor build\` before running demo tests.`,
			)
		}
		if (!existsSync(MOCK_FORWARDER_SO_PATH)) {
			throw new Error(`Missing mock forwarder fixture at ${MOCK_FORWARDER_SO_PATH}.`)
		}
		const svm = new LiteSVM().withSigverify(false)
		svm.addProgramFromFile(OPAL_PROGRAM_ADDRESS, OPAL_SO_PATH)
		svm.addProgramFromFile(MOCK_FORWARDER_PROGRAM, MOCK_FORWARDER_SO_PATH)

		for (const fixture of [forwarderStateFixture, usdcMintFixture]) {
			const data = getBase64Encoder().encode(fixture.account.data[0])
			svm.setAccount({
				address: address(fixture.pubkey),
				data,
				executable: fixture.account.executable,
				lamports: lamports(BigInt(fixture.account.lamports)),
				programAddress: address(fixture.account.owner),
				space: BigInt(data.length),
			})
		}

		const clock = svm.getClock()
		clock.unixTimestamp = options.clusterTime ?? DEFAULT_CLUSTER_TIME
		clock.slot = options.slot ?? DEFAULT_SLOT
		svm.setClock(clock)

		const adminSigner = createNoopSigner(randomAddress())
		const sponsor = await generateSignerWithBytes()
		const userWallet = await generateSignerWithBytes()
		const transmitter = createNoopSigner(randomAddress())

		svm.airdrop(adminSigner.address, lamports(10_000_000_000n))
		svm.airdrop(transmitter.address, lamports(10_000_000_000n))
		svm.airdrop(sponsor.signer.address, lamports(options.sponsorSolLamports ?? DEFAULT_SPONSOR_SOL_LAMPORTS))
		svm.airdrop(userWallet.signer.address, lamports(options.walletSolLamports ?? DEFAULT_WALLET_SOL_LAMPORTS))

		const [programData, [configPda], workflowAddrs, treasury, sponsorUsdcAta, userWalletUsdcAta, indPda, revPda, attPda] =
			await Promise.all([
				findProgramDataPda(),
				findConfigPda(),
				deriveWorkflowAddresses(FORWARDER_STATE),
				findUsdcAccount(adminSigner.address),
				findUsdcAccount(sponsor.signer.address),
				findUsdcAccount(userWallet.signer.address),
				findRouteSettingsPda(Route.IndependentPanel),
				findRouteSettingsPda(Route.ReviewedPanel),
				findRouteSettingsPda(Route.TrustedAttester),
			])

		const programDataAcc = svm.getAccount(programData)
		if (!programDataAcc.exists) {
			throw new Error('LiteSVM made no ProgramData account for Opal')
		}
		const patchedProgramData = new Uint8Array(programDataAcc.data)
		patchedProgramData[12] = 1
		patchedProgramData.set(addressEncoder.encode(adminSigner.address), 13)
		svm.setAccount({ ...programDataAcc, data: patchedProgramData })

		const tokenSpace = BigInt(getTokenSize())
		const tokenRent = lamports(svm.minimumBalanceForRentExemption(tokenSpace))
		const initUsdcAta = (ataAddress: Address, owner: Address, amount: bigint) => {
			svm.setAccount({
				address: ataAddress,
				data: tokenEncoder.encode({
					mint: DEVNET_USDC,
					owner,
					amount,
					delegate: null,
					state: AccountState.Initialized,
					isNative: null,
					delegatedAmount: 0,
					closeAuthority: null,
				}),
				executable: false,
				lamports: tokenRent,
				programAddress: TOKEN_PROGRAM_ADDRESS,
				space: tokenSpace,
			})
		}

		initUsdcAta(treasury, adminSigner.address, 0n)
		initUsdcAta(sponsorUsdcAta, sponsor.signer.address, options.sponsorUsdcMinorUnits ?? DEFAULT_SPONSOR_USDC_MINOR_UNITS)
		initUsdcAta(userWalletUsdcAta, userWallet.signer.address, options.walletUsdcMinorUnits ?? DEFAULT_WALLET_USDC_MINOR_UNITS)

		const world = new LiteSvmWorld({
			svm,
			adminSigner,
			sponsor,
			userWallet,
			transmitter,
			treasury,
			sponsorUsdcAta,
			userWalletUsdcAta,
			configPda,
			forwarderAuthority: workflowAddrs.forwarderAuthority,
			routeSettingsPdas: {
				IndependentPanel: indPda,
				ReviewedPanel: revPda,
				TrustedAttester: attPda,
			},
			autoAdvanceAskTime: options.autoAdvanceAskTime ?? true,
		})

		const fees: Record<RouteKind, bigint> = {
			IndependentPanel: options.routeFees?.IndependentPanel ?? 0n,
			ReviewedPanel: options.routeFees?.ReviewedPanel ?? 0n,
			TrustedAttester: options.routeFees?.TrustedAttester ?? 0n,
		}

		const initInstructions = await Promise.all([
			getInitializeConfigInstructionAsync({
				upgradeAuthority: adminSigner,
				programData,
				treasury,
				params: {
					admin: adminSigner.address,
					feeMint: DEVNET_USDC,
					treasury,
					forwarderProgram: MOCK_FORWARDER_PROGRAM,
					forwarderState: FORWARDER_STATE,
					workflowOwner: WORKFLOW.owner,
					workflowName: WORKFLOW.name,
				},
			}),
			getAddPanelMemberInstructionAsync({ admin: adminSigner, name: encodePanelMemberName('parallel-decisions') }),
			getAddPanelMemberInstructionAsync({ admin: adminSigner, name: encodePanelMemberName('exa-decisions') }),
			getSetDefaultPanelMembersInstructionAsync({ admin: adminSigner, defaultPanelMembers: 0b11 }),
			getInitializeRouteSettingsInstructionAsync({
				admin: adminSigner,
				routeSettings: indPda,
				route: Route.IndependentPanel,
				params: { fee: fees.IndependentPanel },
			}),
			getInitializeRouteSettingsInstructionAsync({
				admin: adminSigner,
				routeSettings: revPda,
				route: Route.ReviewedPanel,
				params: { fee: fees.ReviewedPanel },
			}),
			getInitializeRouteSettingsInstructionAsync({
				admin: adminSigner,
				routeSettings: attPda,
				route: Route.TrustedAttester,
				params: { fee: fees.TrustedAttester },
			}),
		])

		for (const ix of initInstructions) {
			world.executeInstructions([ix], adminSigner.address)
		}

		return world
	}

	getClusterTime(): bigint {
		return this.svm.getClock().unixTimestamp
	}

	advanceTime(seconds: bigint): void {
		const clock = this.svm.getClock()
		clock.unixTimestamp += seconds
		clock.slot += seconds > 0n ? seconds : 1n
		this.svm.setClock(clock)
	}

	setHealthFailure(message: string | null): void {
		this.healthFailureMessage = message
	}

	setNextSponsorError(error: WorkerError | null): void {
		this.nextSponsorError = error
	}

	setTurnstileFailure(message: string | null): void {
		this.turnstileFailureMessage = message
	}

	setCustomGatewayDelay(checks: number): void {
		this.customGatewayDelayChecks = checks
	}

	setAutoAdvanceAskTime(enabled: boolean): void {
		this.autoAdvanceAskTime = enabled
	}

	private buildLegacyTransaction(instructions: ReadonlyArray<Instruction>, feePayer: Address): Transaction {
		const compiled = compileTransaction(
			pipe(
				createTransactionMessage({ version: 'legacy' }),
				(message) => setTransactionMessageFeePayer(feePayer, message),
				(message) => this.svm.setTransactionMessageLifetimeUsingLatestBlockhash(message),
				(message) => appendTransactionMessageInstructions([...instructions], message),
			),
		)
		const signatures = Object.fromEntries(Object.keys(compiled.signatures).map((signer) => [signer, randomBytes(64)]))
		return { ...compiled, signatures: signatures as Transaction['signatures'] }
	}

	private recordSucceededTransaction(
		tx: Transaction,
		result: TransactionMetadata,
		instructions?: ReadonlyArray<Instruction>,
	): Signature {
		const signature = base58Decoder.decode(result.signature()) as Signature
		const clock = this.svm.getClock()
		const entry: RecordedTx = {
			signature,
			slot: clock.slot,
			blockTime: clock.unixTimestamp,
			err: null,
			logs: result.logs(),
		}
		this.txBySig.set(signature, entry)

		const compiledMsg = compiledMsgDecoder.decode(tx.messageBytes)
		for (const key of compiledMsg.staticAccounts) {
			const list = this.txHistory.get(key) ?? []
			list.push(entry)
			this.txHistory.set(key, list)
		}

		if (this.autoAdvanceAskTime) {
			const ixList = instructions ?? decompileTransactionMessage(compiledMsg).instructions
			for (const ix of ixList) {
				if (
					ix.programAddress === OPAL_PROGRAM_ADDRESS &&
					ix.data &&
					containsBytes(ix.data, CREATE_QUESTION_DISCRIMINATOR, 0)
				) {
					const parsed = parseCreateQuestionInstruction(ix as Parameters<typeof parseCreateQuestionInstruction>[0])
					if (this.svm.getClock().unixTimestamp < parsed.data.askTime) {
						const nextClock = this.svm.getClock()
						nextClock.unixTimestamp = parsed.data.askTime
						this.svm.setClock(nextClock)
					}
				}
			}
		}

		return signature
	}

	private sendCompiledTransaction(tx: Transaction, instructions?: ReadonlyArray<Instruction>): TransactionMetadata {
		const result = this.svm.sendTransaction(tx)
		if (result instanceof FailedTransactionMetadata) {
			throw buildFailedSvmError(result)
		}
		this.recordSucceededTransaction(tx, result, instructions)
		return result
	}

	executeInstructions(instructions: ReadonlyArray<Instruction>, feePayer = this.sponsorSigner.address): TransactionMetadata {
		const tx = this.buildLegacyTransaction(instructions, feePayer)
		return this.sendCompiledTransaction(tx, instructions)
	}

	/**
	 * Executes a real Chainlink mock-forwarder `report` instruction on `LiteSVM`
	 * against `questionAddress` and records its real `OnReport` logs.
	 */
	simulateReport(questionAddress: Address, report: ReportArgs): TransactionMetadata {
		const opalAccounts = [
			{ address: questionAddress, role: AccountRole.WRITABLE },
			{ address: this.configPda, role: AccountRole.READONLY },
		]
		const receiverAddresses = [
			FORWARDER_STATE,
			this.forwarderAuthority,
			...opalAccounts.map(({ address: addr }) => addr),
		]
		const payload = reportEncoder.encode(report)
		const accountHash = sha256(concatBytes(...receiverAddresses.map((addr) => addressEncoder.encode(addr))))
		const receiverReport = concatBytes(accountHash, encodeVector(payload))

		const forwarderMetadata = new Uint8Array(FORWARDER_METADATA_LENGTH)
		forwarderMetadata.set(randomBytes(32), 1)
		const workflowCid = randomBytes(32)
		const signatureCount = new Uint8Array([0])
		const data = concatBytes(
			signatureCount,
			forwarderMetadata,
			workflowCid,
			WORKFLOW.name,
			WORKFLOW.owner,
			REPORT_ID,
			receiverReport,
			new Uint8Array(REPORT_CONTEXT_LENGTH),
		)

		const instruction: Instruction = {
			programAddress: MOCK_FORWARDER_PROGRAM,
			accounts: [
				{ address: FORWARDER_STATE, role: AccountRole.READONLY },
				{ address: this.transmitter.address, role: AccountRole.WRITABLE_SIGNER },
				{ address: this.forwarderAuthority, role: AccountRole.READONLY },
				{ address: OPAL_PROGRAM_ADDRESS, role: AccountRole.READONLY },
				{ address: SYSTEM_PROGRAM, role: AccountRole.READONLY },
				...opalAccounts,
			],
			data: concatBytes(REPORT_DISCRIMINATOR, encodeVector(data)),
		}

		return this.executeInstructions([instruction], this.transmitter.address)
	}

	requestAttemptOnChain(questionAddress: Address): TransactionMetadata {
		return this.executeInstructions([getRequestAttemptInstruction({ question: questionAddress })])
	}

	private getAccountInfoValue(pubkey: Address): Record<string, unknown> | null {
		if (pubkey === SYSVAR_CLOCK_ADDRESS) {
			const clock = this.svm.getClock()
			const encodedClock = sysvarClockEncoder.encode({
				slot: clock.slot,
				epochStartTimestamp: unixTimestamp(clock.epochStartTimestamp),
				epoch: clock.epoch,
				leaderScheduleEpoch: clock.leaderScheduleEpoch,
				unixTimestamp: unixTimestamp(clock.unixTimestamp),
			})
			return {
				data: [base64Decoder.decode(encodedClock), 'base64'],
				executable: false,
				lamports: 1_000_000,
				owner: 'Sysvar1111111111111111111111111111111111111',
				rentEpoch: 0,
				space: encodedClock.length,
			}
		}
		const account = this.svm.getAccount(pubkey)
		if (!account.exists) return null
		return {
			data: [base64Decoder.decode(account.data), 'base64'],
			executable: account.executable,
			lamports: Number(account.lamports),
			owner: account.programAddress,
			rentEpoch: 0,
			space: account.data.length,
		}
	}

	private decodeWireTransaction(wireBase64: string): Transaction {
		const wireBytes = base64Encoder.encode(wireBase64)
		const decoded = transactionDecoder.decode(wireBytes)
		const filledSignatures = Object.fromEntries(
			Object.entries(decoded.signatures).map(([signer, sig]) => [signer, sig ?? randomBytes(64)]),
		)
		return { ...decoded, signatures: filledSignatures as Transaction['signatures'] }
	}

	private handleSingleRpc(req: { id?: unknown; method: string; params?: unknown[] }): Record<string, unknown> {
		const id = req.id ?? null
		const params = Array.isArray(req.params) ? req.params : []
		const slot = Number(this.svm.getClock().slot)

		switch (req.method) {
			case 'getAccountInfo': {
				const pubkey = address(String(params[0]))
				return { jsonrpc: '2.0', id, result: { context: { slot }, value: this.getAccountInfoValue(pubkey) } }
			}
			case 'getMultipleAccounts': {
				const pubkeys = (Array.isArray(params[0]) ? params[0] : []).map((k) => address(String(k)))
				return {
					jsonrpc: '2.0',
					id,
					result: { context: { slot }, value: pubkeys.map((pk) => this.getAccountInfoValue(pk)) },
				}
			}
			case 'getBalance': {
				const pubkey = address(String(params[0]))
				return {
					jsonrpc: '2.0',
					id,
					result: { context: { slot }, value: Number(this.svm.getBalance(pubkey) ?? 0n) },
				}
			}
			case 'getTokenAccountBalance': {
				const ata = address(String(params[0]))
				const account = this.svm.getAccount(ata)
				if (!account.exists) {
					return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid param: could not find account' } }
				}
				const amount = tokenDecoder.decode(account.data).amount
				return {
					jsonrpc: '2.0',
					id,
					result: {
						context: { slot },
						value: {
							amount: amount.toString(),
							decimals: 6,
							uiAmount: Number(amount) / 1e6,
							uiAmountString: formatUsdc(amount),
						},
					},
				}
			}
			case 'getLatestBlockhash':
				return {
					jsonrpc: '2.0',
					id,
					result: {
						context: { slot },
						value: { blockhash: this.svm.latestBlockhash(), lastValidBlockHeight: slot + 150 },
					},
				}
			case 'getSignatureStatuses': {
				const sigs = (Array.isArray(params[0]) ? params[0] : []) as Signature[]
				const value = sigs.map((sig) => {
					const tx = this.txBySig.get(sig)
					if (!tx) return null
					return {
						slot: Number(tx.slot),
						confirmations: 1,
						err: tx.err,
						confirmationStatus: 'confirmed',
					}
				})
				return { jsonrpc: '2.0', id, result: { context: { slot }, value } }
			}
			case 'getSignaturesForAddress': {
				const addr = address(String(params[0]))
				const opts = (params[1] ?? {}) as { limit?: number }
				const entries = [...(this.txHistory.get(addr) ?? [])].reverse()
				const limited = typeof opts.limit === 'number' ? entries.slice(0, opts.limit) : entries
				const result = limited.map((tx) => ({
					signature: tx.signature,
					slot: Number(tx.slot),
					err: tx.err,
					memo: null,
					blockTime: Number(tx.blockTime),
					confirmationStatus: 'confirmed',
				}))
				return { jsonrpc: '2.0', id, result }
			}
			case 'getTransaction': {
				const sig = params[0] as Signature
				const tx = this.txBySig.get(sig)
				if (!tx) return { jsonrpc: '2.0', id, result: null }
				return {
					jsonrpc: '2.0',
					id,
					result: {
						slot: Number(tx.slot),
						blockTime: Number(tx.blockTime),
						meta: { err: tx.err, logMessages: [...tx.logs] },
						transaction: {
							message: {
								accountKeys: [],
								header: {
									numReadonlySignedAccounts: 0,
									numReadonlyUnsignedAccounts: 0,
									numRequiredSignatures: 1,
								},
								instructions: [],
								recentBlockhash: this.svm.latestBlockhash(),
							},
							signatures: [tx.signature],
						},
					},
				}
			}
			case 'getSlot':
				return { jsonrpc: '2.0', id, result: slot }
			case 'getBlockTime':
				return { jsonrpc: '2.0', id, result: Number(this.svm.getClock().unixTimestamp) }
			case 'isBlockhashValid':
				return { jsonrpc: '2.0', id, result: { context: { slot }, value: true } }
			case 'getFeeForMessage':
				return { jsonrpc: '2.0', id, result: { context: { slot }, value: 5000 } }
			case 'getMinimumBalanceForRentExemption': {
				const len = BigInt(typeof params[0] === 'number' || typeof params[0] === 'string' ? params[0] : 0)
				return { jsonrpc: '2.0', id, result: Number(this.svm.minimumBalanceForRentExemption(len)) }
			}
			case 'simulateTransaction': {
				const tx = this.decodeWireTransaction(String(params[0]))
				const sim = this.svm.simulateTransaction(tx)
				if (sim instanceof FailedTransactionMetadata) {
					const ixErr = extractRpcInstructionError(sim)
					return {
						jsonrpc: '2.0',
						id,
						result: {
							context: { slot },
							value: {
								err: ixErr ? { InstructionError: [ixErr.index, { Custom: ixErr.code }] } : sim.err(),
								logs: sim.meta().logs(),
								unitsConsumed: Number(sim.meta().computeUnitsConsumed()),
							},
						},
					}
				}
				return {
					jsonrpc: '2.0',
					id,
					result: {
						context: { slot },
						value: {
							err: null,
							logs: sim.meta().logs(),
							unitsConsumed: Number(sim.meta().computeUnitsConsumed()),
						},
					},
				}
			}
			case 'sendTransaction': {
				const tx = this.decodeWireTransaction(String(params[0]))
				const result = this.svm.sendTransaction(tx)
				if (result instanceof FailedTransactionMetadata) {
					const ixErr = extractRpcInstructionError(result)
					if (ixErr) {
						return {
							jsonrpc: '2.0',
							id,
							error: {
								code: -32002,
								message: `Transaction simulation failed: Error processing Instruction ${ixErr.index}: custom program error: 0x${ixErr.code.toString(16)}`,
								data: {
									err: { InstructionError: [ixErr.index, { Custom: ixErr.code }] },
									logs: result.meta().logs(),
								},
							},
						}
					}
					return {
						jsonrpc: '2.0',
						id,
						error: {
							code: -32002,
							message: result.toString(),
							data: { logs: result.meta().logs() },
						},
					}
				}
				const signature = this.recordSucceededTransaction(tx, result)
				return { jsonrpc: '2.0', id, result: signature }
			}
			default:
				return {
					jsonrpc: '2.0',
					id,
					error: { code: -32601, message: `Unsupported RPC method: ${req.method}` },
				}
		}
	}

	async createQuestionOnChain(params: {
		id: bigint
		presetId?: (typeof PRESET_IDS)[number]
		route: RouteConfigArgs
		deadlineOffsetSeconds?: bigint
	}): Promise<Address> {
		const presetId = params.presetId ?? 'friday-demo-ship'
		const entry = manifest[presetId]
		const askTime = this.getClusterTime()
		const deadline = params.deadlineOffsetSeconds !== undefined ? askTime + params.deadlineOffsetSeconds : null
		const [question] = await findQuestionPda({ creator: this.sponsorSigner.address, id: params.id })
		const instructions = await buildCreateQuestionInstructions({
			payer: this.sponsorSigner,
			usdcAtaExists: true,
			question,
			configAddress: this.configPda,
			routeSettingsAddress: this.routeSettingsPdas[params.route.__kind],
			feeMint: DEVNET_USDC,
			payerTokenAccount: this.sponsorUsdcAta,
			treasury: this.treasury,
			id: params.id,
			specification: {
				arweaveTransactionId: entry.arweaveTxId ? decodeArweaveTxId(entry.arweaveTxId) : randomBytes(32),
				length: entry.length,
				sha256: hexToBytes(entry.sha256Hex),
			},
			outcomeCount: PRESETS[presetId].specification.outcomes.length,
			askTime,
			deadline,
			route: params.route,
		})
		this.executeInstructions(instructions, this.sponsorSigner.address)
		return question
	}

	makeWorkerLayer(overrides: WorkerLayerOverrides = {}): Layer.Layer<WorkerServices> {
		const env: Env = {
			DEVNET_RPC_URL: 'https://litesvm.local',
			DEMO_PAYER_PRIVATE_KEY: base58Decoder.decode(this.sponsorKeypairBytes),
			ARWEAVE_GATEWAYS: `${PRIMARY_ARWEAVE_GATEWAY},${SECONDARY_ARWEAVE_GATEWAY}`,
			MAX_QUESTIONS_PER_HOUR: '100',
			MAX_ATTEMPTS_PER_HOUR: '100',
			MAX_ATTEMPTS_PER_DAY: '500',
			MAX_QUESTIONS_PER_DAY: '500',
			MAX_UPLOADS_PER_DAY: '500',
			MAX_ACTIONS_PER_HOUR: '100',
			MAX_ACTIONS_PER_DAY: '500',
			MAX_RPC_PER_MINUTE: '1000',
			MAX_RPC_PER_DAY: '50000',
			...overrides.env,
		}

		const rateLimitLayer: Layer.Layer<RateLimitStore> = overrides.rateLimitLayer
			? overrides.rateLimitLayer
			: overrides.rateLimitStore
				? Layer.succeed(RateLimitStore, overrides.rateLimitStore)
				: makeInMemoryRateLimitStoreLayer(this.rateLimitStore)

		const defaultArweave: ArweaveServiceShape = {
			uploadDataItem: (raw, fallbackId) =>
				Effect.sync(() => {
					const payloadBytes = extractAns104Data(raw)
					const txId = ARWEAVE_TX_ID_REGEX.test(fallbackId)
						? fallbackId
						: `${fallbackId}${'A'.repeat(43)}`.slice(0, 43)
					this.arweaveStore.set(txId, {
						bytes: payloadBytes,
						readyAfterChecks: this.customGatewayDelayChecks,
						checks: 0,
					})
					return txId
				}),
			fetchRaw: (gateway, txId) =>
				Effect.sync(() => {
					const entry = this.arweaveStore.get(txId)
					if (!entry) return null
					if (gateway === PRIMARY_ARWEAVE_GATEWAY) {
						entry.checks += 1
					}
					if (entry.checks < entry.readyAfterChecks) {
						return null
					}
					return entry.bytes
				}),
		}

		const defaultSponsor: SolanaSponsorServiceShape = {
			getSponsorSigner: () =>
				Effect.succeed({
					signer: this.sponsorSigner,
					keypairBytes: this.sponsorKeypairBytes,
				}),
			getClusterTime: () => Effect.sync(() => this.svm.getClock().unixTimestamp),
			getSponsorBalances: (owner, feeMint) =>
				Effect.tryPromise({
					try: async () => {
						const solLamports = this.svm.getBalance(owner) ?? 0n
						if (!feeMint) {
							return {
								solLamports,
								usdcMinorUnits: 0n,
								usdcAtaExists: false,
							}
						}
						const ata = await findUsdcAccount(owner, feeMint)
						const ataAccount = this.svm.getAccount(ata)
						const usdcMinorUnits = ataAccount.exists ? tokenDecoder.decode(ataAccount.data).amount : 0n
						return {
							solLamports,
							usdcMinorUnits,
							usdcAtaExists: ataAccount.exists,
						}
					},
					catch: (thrown) =>
						new InternalWorkerError({
							message: thrown instanceof Error ? thrown.message : String(thrown),
						}),
				}),
			fetchHealthAccounts: () => {
				if (this.healthFailureMessage !== null) {
					return Effect.fail(new SponsorUnavailableError({ message: this.healthFailureMessage }))
				}
				return Effect.try({
					try: () => {
						const configAcc = this.svm.getAccount(this.configPda)
						const indAcc = this.svm.getAccount(this.routeSettingsPdas.IndependentPanel)
						const revAcc = this.svm.getAccount(this.routeSettingsPdas.ReviewedPanel)
						const attAcc = this.svm.getAccount(this.routeSettingsPdas.TrustedAttester)
						if (!configAcc.exists || !indAcc.exists || !revAcc.exists || !attAcc.exists) {
							throw new Error('Opal accounts are not initialized on LiteSVM')
						}
						return {
							config: configDecoder.decode(configAcc.data),
							routeFees: {
								IndependentPanel: routeSettingsDecoder.decode(indAcc.data).params.fee,
								ReviewedPanel: routeSettingsDecoder.decode(revAcc.data).params.fee,
								TrustedAttester: routeSettingsDecoder.decode(attAcc.data).params.fee,
							},
							clusterTime: this.svm.getClock().unixTimestamp,
						}
					},
					catch: (thrown) =>
						new InternalWorkerError({
							message: thrown instanceof Error ? thrown.message : String(thrown),
						}),
				})
			},
			fetchQuestion: (questionAddress) => {
				const account = this.svm.getAccount(questionAddress)
				if (!account.exists) {
					return Effect.fail(
						new InternalWorkerError({ message: `Question account not found: ${questionAddress}` }),
					)
				}
				return Effect.succeed(questionDecoder.decode(account.data))
			},
			sendTransaction: (payer, instructions) => {
				if (this.nextSponsorError !== null) {
					const err = this.nextSponsorError
					this.nextSponsorError = null
					return Effect.fail(err)
				}
				return Effect.try({
					try: () => {
						const meta = this.executeInstructions(instructions, payer.address)
						return base58Decoder.decode(meta.signature()) as Signature
					},
					catch: (thrown) => mapTransactionError(thrown, instructions),
				}) as Effect.Effect<Signature, WorkerError>
			},
			getSignatureStatus: (signature) =>
				Effect.sync(() => {
					const tx = this.txBySig.get(signature)
					if (!tx) {
						return 'pending' as const
					}
					return tx.err !== null ? { failed: JSON.stringify(tx.err) } : ('confirmed' as const)
				}),
			getTransactionLogs: (signature) => Effect.sync(() => this.txBySig.get(signature)?.logs ?? []),
			proxyRpc: (payload) =>
				Effect.sync(() => {
					const result = Array.isArray(payload)
						? payload.map((item) =>
								this.handleSingleRpc(item as { id?: unknown; method: string; params?: unknown[] }),
							)
						: this.handleSingleRpc(payload as { id?: unknown; method: string; params?: unknown[] })
					return {
						status: 200,
						body: JSON.stringify(result),
					}
				}),
		}

		return Layer.mergeAll(
			Layer.succeed(WorkerEnv, env),
			rateLimitLayer,
			Layer.succeed(TurnstileService, {
				verify: () => {
					if (this.turnstileFailureMessage) {
						return Effect.fail(new TurnstileFailedError({ message: this.turnstileFailureMessage }))
					}
					return Effect.void
				},
				...overrides.turnstile,
			}),
			Layer.succeed(ArweaveService, {
				...defaultArweave,
				...overrides.arweave,
			}),
			Layer.succeed(SolanaSponsorService, {
				...defaultSponsor,
				...overrides.sponsor,
			}),
		)
	}
}

export const installFetchShim = (world: LiteSvmWorld, overrides: WorkerLayerOverrides = {}): (() => void) => {
	const originalFetch = globalThis.fetch
	const layer = world.makeWorkerLayer(overrides)

	globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
		const rawUrl =
			typeof input === 'string'
				? input
				: input instanceof URL
					? input.toString()
					: input.url
		const url = new URL(rawUrl, 'http://localhost:3000')
		if (url.pathname.startsWith('/api/')) {
			const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
			const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
			if (method !== 'GET' && method !== 'HEAD' && !headers.has('origin')) {
				headers.set('origin', url.origin)
			}
			const request =
				input instanceof Request
					? new Request(url.toString(), {
							method,
							headers,
							body:
								method === 'GET' || method === 'HEAD'
									? undefined
									: await input.clone().arrayBuffer(),
						})
					: new Request(url.toString(), {
							method: init?.method,
							headers,
							body: init?.body,
						})
			if (!request.headers.has('origin') && headers.has('origin')) {
				// happy-dom strips `Origin` as a Fetch forbidden header when constructing `Request`.
				Object.defineProperty(request, 'headers', { value: headers, configurable: true })
			}
			return handleRequestWithLayer(request, layer)
		}
		return originalFetch(input, init)
	}

	return () => {
		globalThis.fetch = originalFetch
	}
}

export const encodeSignedWireTx = async (
	unsignedWireBytes: Uint8Array,
	signer: KeyPairSigner,
): Promise<{ signatureBytes: Uint8Array }> => {
	void signer
	const wireBase64 = base64Decoder.decode(unsignedWireBytes)
	const res = await fetch('/api/rpc', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({
			jsonrpc: '2.0',
			id: 1,
			method: 'sendTransaction',
			params: [wireBase64, { encoding: 'base64', preflightCommitment: 'confirmed' }],
		}),
	})
	const json = (await res.json()) as {
		result?: string
		error?: { message: string; data?: { err?: string | Record<string, unknown> } }
	}
	if (json.error || !json.result) {
		const cause = json.error?.data?.err ? getSolanaErrorFromTransactionError(json.error.data.err) : undefined
		throw new Error(json.error?.message ?? 'Mock wallet sendTransaction failed', cause ? { cause } : undefined)
	}
	return { signatureBytes: Uint8Array.from(base58Encoder.encode(json.result)) }
}
