/**
 * Optional manual live Solana devnet end-to-end verification script for the
 * Demo Worker's sponsored API endpoints and the deployed Opal program.
 *
 * Never run by `npm test` or CI. Run manually from `demo/`:
 *   npm run test:devnet
 *   bun run scripts/devnet-e2e.ts [--live-runner]
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { sha256 } from '@noble/hashes/sha2.js'
import {
	AccountRole,
	type Address,
	address,
	appendTransactionMessageInstructions,
	assertIsTransactionWithBlockhashLifetime,
	createKeyPairSignerFromBytes,
	createSolanaRpc,
	createTransactionMessage,
	getAddressEncoder,
	getBase58Encoder,
	getProgramDerivedAddress,
	getSignatureFromTransaction,
	getU32Encoder,
	type Instruction,
	isSome,
	type KeyPairSigner,
	pipe,
	type ReadonlyUint8Array,
	sendTransactionWithoutConfirmingFactory,
	setTransactionMessageFeePayerSigner,
	setTransactionMessageLifetimeUsingBlockhash,
	type Signature,
	signTransactionMessageWithSigners,
} from '@solana/kit'
import { fetchSysvarClock } from '@solana/sysvars'
import { MOCK_FORWARDER_PROGRAM } from '../../workflow/answer-question/devnet/addresses'
import {
	Decider,
	fetchConfig,
	fetchQuestion,
	FORWARDER_AUTHORITY_SEED,
	getReportEncoder,
	type MemberPickArgs,
	OPAL_PROGRAM_ADDRESS,
	QuestionState,
	type ReportArgs,
} from '../../workflow/answer-question/opal-client'
import { formatUsdc } from '../../workflow/answer-question/devnet/usdc'
import { PRESETS, type PresetId } from '../src/shared/presets'
import presetsManifest from '../src/shared/presets-manifest.json'
import { handleRequestWithLayer } from '../worker/index'
import { makeLiveWorkerLayer } from '../worker/services'
import type { Env } from '../worker/types'

const SYSTEM_PROGRAM = address('11111111111111111111111111111111')
const MIN_E2E_SOL_LAMPORTS = 80_000_000n // 0.08 SOL
const FORWARDER_METADATA_LENGTH = 45
const REPORT_ID = new Uint8Array([0, 1])
const REPORT_CONTEXT_LENGTH = 96
const CONFIRM_TIMEOUT_MS = 45_000
const CONFIRM_POLL_MS = 500
const LIVE_RUNNER_TIMEOUT_MS = 180_000
const LIVE_RUNNER_POLL_MS = 2_000
const CLOCK_POLL_MS = 500

const REQUIRED_PRESETS: ReadonlyArray<PresetId> = [
	'world-cup-2026',
	'paris-cdg-april-2026',
	'friday-demo-ship',
]

type HealthResponse = {
	ok: boolean
	programAddress: string
	configAddress: string
	routeFees: {
		IndependentPanel: { minorUnits: string; usdc: string }
		ReviewedPanel: { minorUnits: string; usdc: string }
		TrustedAttester: { minorUnits: string; usdc: string }
	}
	clusterTime: string
	sponsor: {
		available: boolean
		address: string | null
		solLamports: string
		usdcMinorUnits: string
		usdcFormatted: string
	}
}

type CreateQuestionResponse = {
	question: string
	signature: string
	id: string
	askTime: string
	deadline: string | null
	creatorToken: string
	ready: boolean
}

type SignatureResponse = {
	signature: string
}

const addressEncoder = getAddressEncoder()
const textEncoder = new TextEncoder()

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function fail(message: string): never {
	console.error(`\n[devnet-e2e] ERROR: ${message}`)
	process.exit(1)
	throw new Error(message)
}

function assertCondition(condition: unknown, message: string): asserts condition {
	if (!condition) {
		throw new Error(message)
	}
}

const formatSol = (lamports: bigint): string => {
	const whole = lamports / 1_000_000_000n
	const frac = (lamports % 1_000_000_000n).toString().padStart(9, '0').replace(/0+$/, '')
	return frac.length > 0 ? `${whole}.${frac}` : `${whole}.0`
}

const parseDotEnvFile = (filePath: string): Record<string, string> => {
	if (!existsSync(filePath)) {
		return {}
	}
	const result: Record<string, string> = {}
	const raw = readFileSync(filePath, 'utf8')
	for (const rawLine of raw.split(/\r?\n/)) {
		const line = rawLine.trim()
		if (!line || line.startsWith('#')) {
			continue
		}
		const eqIndex = line.indexOf('=')
		if (eqIndex <= 0) {
			continue
		}
		const key = line.slice(0, eqIndex).trim()
		let value = line.slice(eqIndex + 1).trim()
		if (
			(value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
			(value.startsWith("'") && value.endsWith("'") && value.length >= 2)
		) {
			value = value.slice(1, -1)
		}
		result[key] = value
	}
	return result
}

const parsePrivateKeyBytes = (raw: string): Uint8Array => {
	const trimmed = raw.trim()
	if (!trimmed) {
		throw new Error('DEMO_PAYER_PRIVATE_KEY is empty')
	}
	if (trimmed.startsWith('[')) {
		let parsed: unknown
		try {
			parsed = JSON.parse(trimmed)
		} catch {
			throw new Error('DEMO_PAYER_PRIVATE_KEY JSON is malformed')
		}
		if (
			!Array.isArray(parsed) ||
			parsed.length !== 64 ||
			parsed.some((n) => typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > 255)
		) {
			throw new Error('DEMO_PAYER_PRIVATE_KEY JSON must be a 64-byte integer array')
		}
		return new Uint8Array(parsed)
	}
	try {
		const decoded = getBase58Encoder().encode(trimmed)
		if (decoded.length !== 64) {
			throw new Error(`Expected 64 bytes, decoded ${decoded.length}`)
		}
		return Uint8Array.from(decoded)
	} catch (err) {
		const detail = err instanceof Error ? err.message : String(err)
		throw new Error(`DEMO_PAYER_PRIVATE_KEY must be a 64-byte JSON array or base58 keypair (${detail})`)
	}
}

const concatBytes = (...parts: ReadonlyArray<ReadonlyUint8Array>): Uint8Array => {
	const total = parts.reduce((sum, part) => sum + part.length, 0)
	const out = new Uint8Array(total)
	let offset = 0
	for (const part of parts) {
		out.set(part, offset)
		offset += part.length
	}
	return out
}

const encodeVector = (bytes: ReadonlyUint8Array): Uint8Array =>
	concatBytes(getU32Encoder().encode(bytes.length), bytes)

const getAnchorDiscriminator = (instruction: string): Uint8Array =>
	sha256(textEncoder.encode(`global:${instruction}`)).subarray(0, 8)

const popcount32 = (mask: number): number => {
	let count = 0
	for (let i = 0; i < 32; i++) {
		if (((mask >>> i) & 1) !== 0) {
			count++
		}
	}
	return count
}

const formatAnswer = (answer: { __kind: 'Outcome'; fields: readonly [number] } | { __kind: 'Void' }): string =>
	answer.__kind === 'Void' ? 'Void' : `Outcome(${answer.fields[0]})`

const { values: cliFlags } = parseArgs({
	options: {
		'live-runner': { type: 'boolean', default: false },
	},
	strict: true,
})
const liveRunner = cliFlags['live-runner']

const scriptDir = dirname(fileURLToPath(import.meta.url))
const demoDir = join(scriptDir, '..')
const devVarsPath = join(demoDir, '.dev.vars')
const devVars = parseDotEnvFile(devVarsPath)

const readConfigVar = (key: string): string =>
	devVars[key]?.trim() || process.env[key]?.trim() || ''

const devnetRpcUrl = readConfigVar('DEVNET_RPC_URL')
if (!devnetRpcUrl) {
	fail('DEVNET_RPC_URL is missing. Set it in demo/.dev.vars or process.env.')
}
try {
	const parsed = new URL(devnetRpcUrl)
	if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
		throw new Error(`Unsupported protocol "${parsed.protocol}"`)
	}
} catch (err) {
	const detail = err instanceof Error ? err.message : String(err)
	fail(`DEVNET_RPC_URL is invalid (${detail}).`)
}

const demoPayerPrivateKey = readConfigVar('DEMO_PAYER_PRIVATE_KEY')
if (!demoPayerPrivateKey) {
	fail('DEMO_PAYER_PRIVATE_KEY is missing. Set it in demo/.dev.vars or process.env.')
}

const loadSponsorSigner = async (rawKey: string): Promise<KeyPairSigner> => {
	try {
		const keypairBytes = parsePrivateKeyBytes(rawKey)
		return await createKeyPairSignerFromBytes(keypairBytes)
	} catch (err) {
		return fail(err instanceof Error ? err.message : String(err))
	}
}

const sponsorSigner = await loadSponsorSigner(demoPayerPrivateKey)

// Validate pinned presets before making any network calls.
for (const presetId of REQUIRED_PRESETS) {
	const entry = presetsManifest[presetId]
	if (!entry || !entry.arweaveTxId) {
		fail(`Preset "${presetId}" in demo/src/shared/presets-manifest.json is missing arweaveTxId.`)
	}
	if (!Number.isInteger(entry.length) || entry.length < 1 || !/^[0-9a-f]{64}$/i.test(entry.sha256Hex)) {
		fail(`Preset "${presetId}" in demo/src/shared/presets-manifest.json has invalid length or sha256Hex.`)
	}
}

const presetCreateInput = (presetId: PresetId) => {
	const entry = presetsManifest[presetId]
	return {
		specification: {
			arweaveTxId: entry.arweaveTxId!,
			length: entry.length,
			sha256Hex: entry.sha256Hex,
		},
		outcomeCount: PRESETS[presetId].specification.outcomes.length,
	}
}

// Skip Turnstile and raise the rate limits for this local run.
const workerEnv: Env = {
	TURNSTILE_DISABLED: 'true',
	DEVNET_RPC_URL: devnetRpcUrl,
	DEMO_PAYER_PRIVATE_KEY: demoPayerPrivateKey,
	ARWEAVE_GATEWAYS: readConfigVar('ARWEAVE_GATEWAYS') || 'https://arweave.net,https://ar-io.dev',
	MAX_QUESTIONS_PER_HOUR: '100',
	MAX_ATTEMPTS_PER_HOUR: '100',
	MAX_QUESTIONS_PER_DAY: '500',
}

const workerLayer = makeLiveWorkerLayer(workerEnv)
const rpc = createSolanaRpc(devnetRpcUrl)
const sendWithoutConfirming = sendTransactionWithoutConfirmingFactory({ rpc })

const callWorker = async <T>(path: string, body?: unknown): Promise<T> => {
	const req = new Request(`https://demo.opalhq.xyz${path}`, {
		method: body === undefined ? 'GET' : 'POST',
		headers:
			body === undefined
				? undefined
				: { 'content-type': 'application/json', origin: 'https://demo.opalhq.xyz' },
		body: body === undefined ? undefined : JSON.stringify(body),
	})
	const res = await handleRequestWithLayer(req, workerLayer)
	const text = await res.text()
	let json: unknown
	try {
		json = JSON.parse(text)
	} catch {
		throw new Error(`${body === undefined ? 'GET' : 'POST'} ${path} returned non-JSON (${res.status}): ${text}`)
	}
	if (!res.ok) {
		throw new Error(`${body === undefined ? 'GET' : 'POST'} ${path} failed (${res.status}): ${JSON.stringify(json)}`)
	}
	return json as T
}

const confirmSignature = async (signature: Signature): Promise<void> => {
	const deadline = Date.now() + CONFIRM_TIMEOUT_MS
	while (Date.now() < deadline) {
		const {
			value: [status],
		} = await rpc.getSignatureStatuses([signature], { searchTransactionHistory: true }).send()
		if (status) {
			if (status.err !== null) {
				throw new Error(`Transaction ${signature} failed: ${JSON.stringify(status.err)}`)
			}
			if (status.confirmationStatus === 'confirmed' || status.confirmationStatus === 'finalized') {
				return
			}
		}
		await sleep(CONFIRM_POLL_MS)
	}
	throw new Error(`Timed out waiting for transaction ${signature} confirmation`)
}

const sendAndConfirm = async (instructions: ReadonlyArray<Instruction>): Promise<Signature> => {
	const { value: latestBlockhash } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send()
	const signedTx = await signTransactionMessageWithSigners(
		pipe(
			createTransactionMessage({ version: 'legacy' }),
			(message) => setTransactionMessageFeePayerSigner(sponsorSigner, message),
			(message) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, message),
			(message) => appendTransactionMessageInstructions([...instructions], message),
		),
	)
	assertIsTransactionWithBlockhashLifetime(signedTx)
	const signature = getSignatureFromTransaction(signedTx)
	await sendWithoutConfirming(signedTx, { commitment: 'confirmed' })
	await confirmSignature(signature)
	return signature
}

const waitForConfirmedClusterTime = async (
	targetTime: bigint,
	label: string,
	timeoutMs = 120_000,
): Promise<void> => {
	const deadline = Date.now() + timeoutMs
	let printed = false
	while (Date.now() < deadline) {
		const remainingBeforeRead = deadline - Date.now()
		if (remainingBeforeRead <= 0) break

		const controller = new AbortController()
		let timeoutId: ReturnType<typeof setTimeout> | undefined
		const clock = await Promise.race([
			fetchSysvarClock(rpc, { commitment: 'confirmed', abortSignal: controller.signal }),
			new Promise<never>((_, reject) => {
				timeoutId = setTimeout(() => {
					controller.abort()
					reject(
						new Error(
							`Timed out after ${timeoutMs}ms waiting for ${label} (target cluster time ${targetTime})`,
						),
					)
				}, remainingBeforeRead)
			}),
		]).finally(() => {
			if (timeoutId !== undefined) {
				clearTimeout(timeoutId)
			}
		})

		if (clock.unixTimestamp >= targetTime) {
			return
		}
		if (!printed) {
			const remaining = targetTime - clock.unixTimestamp
			console.log(`  Waiting ~${remaining}s for ${label} (cluster ${clock.unixTimestamp} -> ${targetTime})...`)
			printed = true
		}
		const remainingMs = deadline - Date.now()
		if (remainingMs <= 0) break
		await sleep(Math.min(CLOCK_POLL_MS, remainingMs))
	}
	throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label} (target cluster time ${targetTime})`)
}

const waitForAskTimeIfNotReady = async (created: CreateQuestionResponse): Promise<void> => {
	if (!created.ready) {
		await waitForConfirmedClusterTime(BigInt(created.askTime), 'Question Ask time', 60_000)
	}
}

console.log('=== Opal Live Devnet E2E ===')
console.log(
	liveRunner
		? 'Mode: --live-runner (Scenario 1 waits up to 180s for live CRE runner; skips mock-forwarder Scenarios 2 & 4)'
		: 'Mode: mock forwarder (synthetic mock forwarder reports; $0 AI spend)',
)
console.log(`Sponsor wallet: ${sponsorSigner.address}`)

// Step 1: Upfront /api/health and balance check.
const health = await callWorker<HealthResponse>('/api/health')
if (!health.ok || !health.sponsor.available || !health.sponsor.address) {
	fail(`Sponsor is unavailable on /api/health: ${JSON.stringify(health.sponsor)}`)
}
if (health.sponsor.address !== sponsorSigner.address) {
	fail(`Sponsor address mismatch: health returned ${health.sponsor.address}, expected ${sponsorSigner.address}`)
}

const solLamports = BigInt(health.sponsor.solLamports)
if (solLamports < MIN_E2E_SOL_LAMPORTS) {
	const shortfall = MIN_E2E_SOL_LAMPORTS - solLamports
	fail(
		`Insufficient sponsor SOL: have ${formatSol(solLamports)} SOL (${solLamports} lamports), need ${formatSol(MIN_E2E_SOL_LAMPORTS)} SOL (${MIN_E2E_SOL_LAMPORTS} lamports); shortfall ${formatSol(shortfall)} SOL (${shortfall} lamports).`,
	)
}

const independentFee = BigInt(health.routeFees.IndependentPanel.minorUnits)
const reviewedFee = BigInt(health.routeFees.ReviewedPanel.minorUnits)
const trustedFee = BigInt(health.routeFees.TrustedAttester.minorUnits)
const reviewedRuns = liveRunner ? 1n : 3n
const requiredUsdc = independentFee + reviewedRuns * reviewedFee + 3n * trustedFee
const usdcMinorUnits = BigInt(health.sponsor.usdcMinorUnits)

if (usdcMinorUnits < requiredUsdc) {
	const shortfall = requiredUsdc - usdcMinorUnits
	fail(
		`Insufficient sponsor USDC: have ${formatUsdc(usdcMinorUnits)} USDC (${usdcMinorUnits} minor units), need ${formatUsdc(requiredUsdc)} USDC (${requiredUsdc} minor units) for 1x IndependentPanel + ${reviewedRuns}x ReviewedPanel + 3x TrustedAttester; shortfall ${formatUsdc(shortfall)} USDC (${shortfall} minor units).`,
	)
}

console.log(
	`Balances OK: ${formatSol(solLamports)} SOL, ${formatUsdc(usdcMinorUnits)} USDC (required >= ${formatSol(MIN_E2E_SOL_LAMPORTS)} SOL, ${formatUsdc(requiredUsdc)} USDC)`,
)

// Step 2: Fetch live devnet Config and validate mock forwarder configuration.
const configAddress = address(health.configAddress)
const configAccount = await fetchConfig(rpc, configAddress, { commitment: 'confirmed' })
const { forwarderProgram, forwarderState, workflowOwner, workflowName } = configAccount.data.params

if (forwarderProgram !== MOCK_FORWARDER_PROGRAM) {
	const detail = `Devnet Config forwarderProgram is ${forwarderProgram}, not Chainlink mock forwarder ${MOCK_FORWARDER_PROGRAM}.`
	if (!liveRunner) {
		fail(`${detail} Re-run with --live-runner once CRE DON forwarder is active.`)
	}
	console.log(`Config forwarderProgram: ${forwarderProgram} (skipping mock-forwarder Scenarios 2 & 4)`)
}

const [forwarderAuthority] = await getProgramDerivedAddress({
	programAddress: forwarderProgram,
	seeds: [
		FORWARDER_AUTHORITY_SEED,
		addressEncoder.encode(forwarderState),
		addressEncoder.encode(OPAL_PROGRAM_ADDRESS),
	],
})

const sendMockForwarderReport = async (questionAddress: Address, report: ReportArgs): Promise<Signature> => {
	assertCondition(
		forwarderProgram === MOCK_FORWARDER_PROGRAM,
		`Cannot send synthetic mock report: Config forwarderProgram is ${forwarderProgram}, expected mock forwarder ${MOCK_FORWARDER_PROGRAM}`,
	)
	const receiverAccounts = [
		{ address: forwarderState, role: AccountRole.READONLY },
		{ address: forwarderAuthority, role: AccountRole.READONLY },
		{ address: questionAddress, role: AccountRole.WRITABLE },
		{ address: configAddress, role: AccountRole.READONLY },
	]
	const payload = getReportEncoder().encode(report)
	const accountHash = sha256(concatBytes(...receiverAccounts.map((acc) => addressEncoder.encode(acc.address))))
	const receiverReport = concatBytes(accountHash, encodeVector(payload))

	const forwarderMetadata = new Uint8Array(FORWARDER_METADATA_LENGTH)
	forwarderMetadata.set(crypto.getRandomValues(new Uint8Array(32)), 1)
	const workflowCid = crypto.getRandomValues(new Uint8Array(32))
	const signatureCount = new Uint8Array([0])

	const data = concatBytes(
		signatureCount,
		forwarderMetadata,
		workflowCid,
		workflowName,
		workflowOwner,
		REPORT_ID,
		receiverReport,
		new Uint8Array(REPORT_CONTEXT_LENGTH),
	)

	const ix: Instruction = {
		programAddress: forwarderProgram,
		accounts: [
			{ address: forwarderState, role: AccountRole.READONLY },
			{ address: sponsorSigner.address, role: AccountRole.WRITABLE_SIGNER },
			{ address: forwarderAuthority, role: AccountRole.READONLY },
			{ address: OPAL_PROGRAM_ADDRESS, role: AccountRole.READONLY },
			{ address: SYSTEM_PROGRAM, role: AccountRole.READONLY },
			{ address: questionAddress, role: AccountRole.WRITABLE },
			{ address: configAddress, role: AccountRole.READONLY },
		],
		data: concatBytes(getAnchorDiscriminator('report'), encodeVector(data)),
	}
	return sendAndConfirm([ix])
}

const buildWinningPicks = (
	question: Awaited<ReturnType<typeof fetchQuestion>>['data'],
	outcomeIndex: number,
): Array<MemberPickArgs> => {
	if (question.route.__kind !== 'IndependentPanel' && question.route.__kind !== 'ReviewedPanel') {
		throw new Error(`Question route ${question.route.__kind} has no Panel Step`)
	}
	assertCondition(isSome(question.route.panel), 'Stored Question is missing resolved PanelConfig')
	const { members, minimumConfidence } = question.route.panel.value
	const memberCount = popcount32(members)
	assertCondition(memberCount >= 1, `Invalid Panel member bitmask ${members}`)
	const confidence = Math.max(minimumConfidence, 9_000)
	return Array.from({ length: memberCount }, () => ({
		__kind: 'Outcome' as const,
		index: outcomeIndex,
		confidence,
	}))
}

const assertQuestion = async (
	questionAddress: Address,
	expected: {
		state: QuestionState
		decidedBy: Decider
		answer: { kind: 'Void' } | { kind: 'Outcome'; index: number }
	},
) => {
	const account = await fetchQuestion(rpc, questionAddress, { commitment: 'confirmed' })
	const q = account.data
	assertCondition(
		q.state === expected.state,
		`Expected state ${QuestionState[expected.state]}, got ${QuestionState[q.state]}`,
	)
	assertCondition(isSome(q.decidedBy), 'Expected Question.decidedBy to be Some')
	assertCondition(
		q.decidedBy.value === expected.decidedBy,
		`Expected decidedBy ${Decider[expected.decidedBy]}, got ${Decider[q.decidedBy.value]}`,
	)
	assertCondition(isSome(q.answer), 'Expected Question.answer to be Some')
	if (expected.answer.kind === 'Void') {
		assertCondition(
			q.answer.value.__kind === 'Void',
			`Expected Answer Void, got ${formatAnswer(q.answer.value)}`,
		)
	} else {
		assertCondition(
			q.answer.value.__kind === 'Outcome' && q.answer.value.fields[0] === expected.answer.index,
			`Expected Answer Outcome(${expected.answer.index}), got ${formatAnswer(q.answer.value)}`,
		)
	}
	return q
}

const pollLiveRunner = async (questionAddress: Address) => {
	const startedAt = Date.now()
	let lastPrintedSecond = -10
	while (Date.now() - startedAt < LIVE_RUNNER_TIMEOUT_MS) {
		const q = (await fetchQuestion(rpc, questionAddress, { commitment: 'confirmed' })).data
		if (q.state === QuestionState.Resolved || q.state === QuestionState.Answered) {
			return q
		}
		const elapsedSec = Math.floor((Date.now() - startedAt) / 1000)
		if (elapsedSec - lastPrintedSecond >= 10) {
			console.log(`  [${elapsedSec}s / 180s] Question ${questionAddress} state: ${QuestionState[q.state]}`)
			lastPrintedSecond = elapsedSec
		}
		await sleep(LIVE_RUNNER_POLL_MS)
	}
	throw new Error(`Timed out after 180s waiting for live CRE runner to answer ${questionAddress}`)
}

const completedScenarios: string[] = []
const skippedScenarios: string[] = []

const runScenario = async (name: string, fn: () => Promise<void>): Promise<void> => {
	console.log(`\n-> ${name}`)
	await fn()
	completedScenarios.push(name)
	console.log(`   PASS: ${name}`)
}

const skipScenario = (name: string, reason: string): void => {
	skippedScenarios.push(name)
	console.log(`\n-> ${name}`)
	console.log(`   SKIP: ${reason}`)
}

// Scenario 1: IndependentPanel (world-cup-2026)
await runScenario('Scenario 1: IndependentPanel (world-cup-2026)', async () => {
	const created = await callWorker<CreateQuestionResponse>('/api/sponsor/create-question', {
		...presetCreateInput('world-cup-2026'),
		route: { kind: 'IndependentPanel', panel: null },
	})
	const questionAddr = address(created.question)
	console.log(`  Question: ${questionAddr} (create tx ${created.signature})`)

	await waitForAskTimeIfNotReady(created)
	const attempted = await callWorker<SignatureResponse>('/api/sponsor/request-attempt', {
		question: created.question,
	})
	console.log(`  Attempt requested (tx ${attempted.signature})`)

	if (liveRunner) {
		const q = await pollLiveRunner(questionAddr)
		assertCondition(
			q.state === QuestionState.Resolved,
			`Expected Resolved for IndependentPanel, got ${QuestionState[q.state]}`,
		)
		assertCondition(isSome(q.decidedBy) && q.decidedBy.value === Decider.Panel, 'Expected Decider.Panel')
		assertCondition(isSome(q.answer), 'Expected Answer to be Some')
		console.log(`  Live runner resolved with ${formatAnswer(q.answer.value)} (Decider.Panel)`)
		return
	}

	const pending = (await fetchQuestion(rpc, questionAddr, { commitment: 'confirmed' })).data
	assertCondition(isSome(pending.attempts), 'Expected Attempts to be Some')
	const reportSig = await sendMockForwarderReport(questionAddr, {
		__kind: 'AttemptResult',
		requestNumber: pending.attempts.value.requestNumber,
		picks: buildWinningPicks(pending, 0),
	})
	console.log(`  Mock forwarder report confirmed (tx ${reportSig})`)

	await assertQuestion(questionAddr, {
		state: QuestionState.Resolved,
		decidedBy: Decider.Panel,
		answer: { kind: 'Outcome', index: 0 },
	})
})

// Scenario 2: ReviewedPanel Finalize (paris-cdg-april-2026, reviewWindow: 5)
if (liveRunner) {
	skipScenario(
		'Scenario 2: ReviewedPanel Finalize (reviewWindow: 5)',
		'--live-runner skips synthetic mock-forwarder scenarios to avoid racing with an active CRE runner',
	)
} else {
	await runScenario('Scenario 2: ReviewedPanel Finalize (reviewWindow: 5)', async () => {
		const created = await callWorker<CreateQuestionResponse>('/api/sponsor/create-question', {
			...presetCreateInput('paris-cdg-april-2026'),
			route: {
				kind: 'ReviewedPanel',
				panel: null,
				reviewer: sponsorSigner.address,
				reviewerCanOverrule: true,
				reviewWindow: 5,
			},
		})
		const questionAddr = address(created.question)
		console.log(`  Question: ${questionAddr}`)

		await waitForAskTimeIfNotReady(created)
		await callWorker<SignatureResponse>('/api/sponsor/request-attempt', { question: created.question })
		const pending = (await fetchQuestion(rpc, questionAddr, { commitment: 'confirmed' })).data
		assertCondition(isSome(pending.attempts), 'Expected Attempts to be Some')

		await sendMockForwarderReport(questionAddr, {
			__kind: 'AttemptResult',
			requestNumber: pending.attempts.value.requestNumber,
			picks: buildWinningPicks(pending, 0),
		})

		const answered = await assertQuestion(questionAddr, {
			state: QuestionState.Answered,
			decidedBy: Decider.Panel,
			answer: { kind: 'Outcome', index: 0 },
		})
		assertCondition(isSome(answered.finalAt), 'Expected finalAt to be Some on Answered Question')

		await waitForConfirmedClusterTime(answered.finalAt.value + 1n, 'Review window end')
		const finalized = await callWorker<SignatureResponse>('/api/sponsor/finalize', {
			question: created.question,
		})
		console.log(`  Finalized (tx ${finalized.signature})`)

		await assertQuestion(questionAddr, {
			state: QuestionState.Resolved,
			decidedBy: Decider.Panel,
			answer: { kind: 'Outcome', index: 0 },
		})
	})
}

// Scenario 3: ReviewedPanel Veto (paris-cdg-april-2026, reviewWindow: 60)
await runScenario('Scenario 3: ReviewedPanel Veto while Pending', async () => {
	const created = await callWorker<CreateQuestionResponse>('/api/sponsor/create-question', {
		...presetCreateInput('paris-cdg-april-2026'),
		route: {
			kind: 'ReviewedPanel',
			panel: null,
			reviewer: sponsorSigner.address,
			reviewerCanOverrule: true,
			reviewWindow: 60,
		},
	})
	const questionAddr = address(created.question)
	console.log(`  Question: ${questionAddr}`)

	if (!liveRunner) {
		await waitForAskTimeIfNotReady(created)
		await callWorker<SignatureResponse>('/api/sponsor/request-attempt', { question: created.question })
	}
	const vetoed = await callWorker<SignatureResponse>('/api/sponsor/veto', {
		question: created.question,
		creatorToken: created.creatorToken,
	})
	console.log(`  Vetoed (tx ${vetoed.signature})`)

	await assertQuestion(questionAddr, {
		state: QuestionState.Resolved,
		decidedBy: Decider.Reviewer,
		answer: { kind: 'Void' },
	})
})

// Scenario 4: ReviewedPanel Overrule (paris-cdg-april-2026, reviewWindow: 60)
if (liveRunner) {
	skipScenario(
		'Scenario 4: ReviewedPanel Overrule (Outcome 0 -> Outcome 1)',
		'--live-runner skips synthetic mock-forwarder scenarios to avoid racing with an active CRE runner',
	)
} else {
	await runScenario('Scenario 4: ReviewedPanel Overrule (Outcome 0 -> Outcome 1)', async () => {
		const created = await callWorker<CreateQuestionResponse>('/api/sponsor/create-question', {
			...presetCreateInput('paris-cdg-april-2026'),
			route: {
				kind: 'ReviewedPanel',
				panel: null,
				reviewer: sponsorSigner.address,
				reviewerCanOverrule: true,
				reviewWindow: 60,
			},
		})
		const questionAddr = address(created.question)
		console.log(`  Question: ${questionAddr}`)

		await waitForAskTimeIfNotReady(created)
		await callWorker<SignatureResponse>('/api/sponsor/request-attempt', { question: created.question })
		const pending = (await fetchQuestion(rpc, questionAddr, { commitment: 'confirmed' })).data
		assertCondition(isSome(pending.attempts), 'Expected Attempts to be Some')

		await sendMockForwarderReport(questionAddr, {
			__kind: 'AttemptResult',
			requestNumber: pending.attempts.value.requestNumber,
			picks: buildWinningPicks(pending, 0),
		})
		await assertQuestion(questionAddr, {
			state: QuestionState.Answered,
			decidedBy: Decider.Panel,
			answer: { kind: 'Outcome', index: 0 },
		})

		const overruled = await callWorker<SignatureResponse>('/api/sponsor/overrule', {
			question: created.question,
			outcome: 1,
			creatorToken: created.creatorToken,
		})
		console.log(`  Overruled to Outcome(1) (tx ${overruled.signature})`)

		await assertQuestion(questionAddr, {
			state: QuestionState.Resolved,
			decidedBy: Decider.Reviewer,
			answer: { kind: 'Outcome', index: 1 },
		})
	})
}

// Scenario 5: TrustedAttester Outcome & Void (friday-demo-ship)
await runScenario('Scenario 5: TrustedAttester Outcome & Void (friday-demo-ship)', async () => {
	const createdA = await callWorker<CreateQuestionResponse>('/api/sponsor/create-question', {
		...presetCreateInput('friday-demo-ship'),
		route: { kind: 'TrustedAttester', attester: sponsorSigner.address },
	})
	const questionA = address(createdA.question)
	await waitForAskTimeIfNotReady(createdA)
	const attestedA = await callWorker<SignatureResponse>('/api/sponsor/attest', {
		question: createdA.question,
		answer: { kind: 'Outcome', index: 0 },
		creatorToken: createdA.creatorToken,
	})
	console.log(`  Question A ${questionA} attested Outcome(0) (tx ${attestedA.signature})`)
	await assertQuestion(questionA, {
		state: QuestionState.Resolved,
		decidedBy: Decider.Attester,
		answer: { kind: 'Outcome', index: 0 },
	})

	const createdB = await callWorker<CreateQuestionResponse>('/api/sponsor/create-question', {
		...presetCreateInput('friday-demo-ship'),
		route: { kind: 'TrustedAttester', attester: sponsorSigner.address },
	})
	const questionB = address(createdB.question)
	await waitForAskTimeIfNotReady(createdB)
	const attestedB = await callWorker<SignatureResponse>('/api/sponsor/attest', {
		question: createdB.question,
		answer: { kind: 'Void' },
		creatorToken: createdB.creatorToken,
	})
	console.log(`  Question B ${questionB} attested Void (tx ${attestedB.signature})`)
	await assertQuestion(questionB, {
		state: QuestionState.Resolved,
		decidedBy: Decider.Attester,
		answer: { kind: 'Void' },
	})
})

// Scenario 6: DeadlineExceeded (TrustedAttester, deadlineOffsetSeconds: 10)
await runScenario('Scenario 6: DeadlineExceeded (deadlineOffsetSeconds: 10)', async () => {
	const created = await callWorker<CreateQuestionResponse>('/api/sponsor/create-question', {
		...presetCreateInput('friday-demo-ship'),
		deadlineOffsetSeconds: 10,
		route: { kind: 'TrustedAttester', attester: sponsorSigner.address },
	})
	const questionAddr = address(created.question)
	assertCondition(created.deadline !== null, 'Expected created Question to include deadline')
	console.log(`  Question: ${questionAddr} (deadline ${created.deadline})`)

	await waitForConfirmedClusterTime(BigInt(created.deadline) + 1n, 'Question Deadline')
	const voided = await callWorker<SignatureResponse>('/api/sponsor/void-after-deadline', {
		question: created.question,
	})
	console.log(`  Voided after Deadline (tx ${voided.signature})`)

	await assertQuestion(questionAddr, {
		state: QuestionState.Resolved,
		decidedBy: Decider.DeadlineExceeded,
		answer: { kind: 'Void' },
	})
})

console.log(`\nPassed ${completedScenarios.length} live devnet E2E scenario(s):`)
for (const name of completedScenarios) {
	console.log(`  - ${name}`)
}
if (skippedScenarios.length > 0) {
	console.log(`Skipped ${skippedScenarios.length} mock-forwarder scenario(s) under --live-runner:`)
	for (const name of skippedScenarios) {
		console.log(`  - ${name}`)
	}
}
