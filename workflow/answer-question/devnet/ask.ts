// Asks a Question on devnet, acting as an Integrator: checks a Specification
// file as the workflow will, uploads it to Arweave through Turbo, waits until a
// gateway serves it, and creates a Question that references it. Run it from
// workflow/answer-question:
//
//   bun run ask <specification.json> --route <Route>
//     [--ask-time <ISO 8601>] [--deadline <ISO 8601>] [<Step flags>]
//
// The Question is asked now unless --ask-time says otherwise. `--route` takes
// the name of a Route in `ROUTES` in devnet/routes.ts, and each Step of that
// Route takes its flags from `STEPS` there, with defaults for those left out.
// `ask` refuses a flag of a Step the Route doesn't have, and a Route without a
// flag one of its Steps needs. Before uploading anything, `ask`
// refuses what Opal would refuse: it checks each range against the limits Opal
// publishes in its IDL, and refuses an Ask time in the past.
//
// Turbo stores the file for free: a Specification, at most
// `MAX_SPECIFICATION_LENGTH` bytes, is within
// the per-file free limit Turbo publishes as `freeUploadLimitBytes` at
// https://upload.ardrive.io/info. The upload is signed with the same private
// key that creates the Question.
import { parseArgs } from 'node:util'
import { TurboFactory } from '@ardrive/turbo-sdk'
import { CryptoHasher } from 'bun'
import { TOKEN_ERROR__INSUFFICIENT_FUNDS } from '@solana-program/token'
import { createKeyPairSignerFromBytes, isSolanaError, SOLANA_ERROR__INSTRUCTION_ERROR__CUSTOM } from '@solana/kit'
import { getBase58Decoder } from '@solana/codecs'
import { type Config, fetchConfig, findConfigPda, MAX_SPECIFICATION_LENGTH } from '../opal-client'
import { ensureError } from '../errors'
import { parseSpecification, type Specification } from '../specification'
import { exitWithError, getRpcSubscriptionsUrl, readCheckedWorkflowConfig, readKeypair, SIGNER_OPTIONS } from './cli'
import {
	connectToSolana,
	createQuestion,
	getDeadlineRefusal,
	getRouteFee,
	getUsdcBalance,
} from './opal'
import { addStepFlagOptions, parseRouteConfig, ROUTES } from './routes'
import { findUsdcAccount, formatUsdc } from './usdc'

const { values: options, positionals } = parseArgs({
	allowPositionals: true,
	options: addStepFlagOptions({
		...SIGNER_OPTIONS,
		route: { type: 'string' },
		'ask-time': { type: 'string' },
		deadline: { type: 'string' },
	} as const),
})

const workflowConfig = await readCheckedWorkflowConfig()

const ARWEAVE_TRANSACTION_ID_LENGTH = 32

const GATEWAY_POLL_MILLISECONDS = 5000

const GATEWAY_TIMEOUT_MILLISECONDS = 10 * 60 * 1000

// A gateway that sends a 3,200-byte file slower than this has stalled.
const GATEWAY_REQUEST_MILLISECONDS = 30 * 1000

/**
 * Returns the Specification in a file, or exits if the workflow would fail
 * every Attempt for it. The Specification check is the workflow's own.
 */
const checkFile = (file: Uint8Array): Specification => {
	const check = parseSpecification(file)
	if (!check.success) {
		return exitWithError(check.error)
	}
	if (file.length > MAX_SPECIFICATION_LENGTH) {
		return exitWithError(`byte length check: the file is ${file.length} bytes, over Opal's ${MAX_SPECIFICATION_LENGTH}`)
	}
	return check.specification
}

const MILLISECONDS_PER_SECOND = 1000

/** Returns a time option in Unix seconds, or exits unless it is an ISO 8601 time. */
const parseOptionalTime = (flag: string, isoTime: string | undefined) => {
	if (isoTime === undefined) {
		return undefined
	}
	const milliseconds = new Date(isoTime).getTime()
	if (Number.isNaN(milliseconds)) {
		return exitWithError(`--${flag} must be an ISO 8601 time`)
	}
	return BigInt(Math.floor(milliseconds / MILLISECONDS_PER_SECOND))
}

/**
 * Returns the Ask time and the Deadline, or exits unless Opal would accept
 * them. A Question asked now is checked against the current time here, and
 * `createQuestion` checks it again against the Ask time it is sent with.
 */
const getTimes = () => {
	const now = BigInt(Math.floor(Date.now() / MILLISECONDS_PER_SECOND))
	const askTime = parseOptionalTime('ask-time', options['ask-time'])
	const deadline = parseOptionalTime('deadline', options.deadline)
	if (askTime !== undefined && askTime < now) {
		return exitWithError('--ask-time is in the past')
	}
	const deadlineRefusal = getDeadlineRefusal(askTime ?? now, deadline)
	if (deadlineRefusal !== undefined) {
		return exitWithError(`--deadline is out of range: ${deadlineRefusal}`)
	}
	return { askTime, deadline }
}

/** Returns the Route with its Step configurations, or exits unless the flags name a Route and fit it. */
const getRouteConfig = (config: Config) => {
	try {
		return parseRouteConfig(options.route, options, config)
	} catch (thrownObject) {
		return exitWithError(ensureError(thrownObject).message)
	}
}

/**
 * Whether a creation failed with the Token Program's `InsufficientFunds`,
 * which Opal's Fee transfer raises as the creation instruction's custom
 * error. A preflight refusal wraps it, and a refusal on execution is it.
 */
const isInsufficientFunds = (thrownObject: unknown) =>
	[thrownObject, thrownObject instanceof Error ? thrownObject.cause : undefined].some(
		(error) =>
			isSolanaError(error, SOLANA_ERROR__INSTRUCTION_ERROR__CUSTOM) &&
			error.context.code === TOKEN_ERROR__INSUFFICIENT_FUNDS,
	)

/** Uploads the file through Turbo, signed with the private key in `keypair`, and returns its Arweave transaction ID. */
const uploadToArweave = async (keypair: Uint8Array, file: Uint8Array) => {
	const turbo = TurboFactory.authenticated({ privateKey: getBase58Decoder().decode(keypair), token: 'solana' })
	const { id } = await turbo.upload({
		data: file,
		// Gateways serve the bytes as uploaded only for some content types.
		dataItemOpts: { tags: [{ name: 'Content-Type', value: 'application/json' }] },
	})
	console.log(`Uploaded the Specification to Arweave as ${id}`)
	return id
}

const isServedBy = async (gateway: string, transactionId: string, file: Uint8Array, timeoutMilliseconds: number) => {
	try {
		// The signal also ends a body that is still arriving when it fires.
		const response = await fetch(`${gateway}/raw/${transactionId}`, {
			signal: AbortSignal.timeout(timeoutMilliseconds),
		})
		return response.ok && Buffer.from(await response.arrayBuffer()).equals(file)
	} catch (thrownObject) {
		console.error(`${gateway} didn't answer: ${ensureError(thrownObject).message}`)
		return false
	}
}

/** Waits until one of the workflow's gateways serves the file's exact bytes. */
const waitUntilServed = async (transactionId: string, file: Uint8Array) => {
	const deadline = Date.now() + GATEWAY_TIMEOUT_MILLISECONDS
	while (Date.now() < deadline) {
		for (const gateway of workflowConfig.arweaveGateways) {
			const timeoutMilliseconds = Math.min(GATEWAY_REQUEST_MILLISECONDS, deadline - Date.now())
			if (timeoutMilliseconds > 0 && (await isServedBy(gateway, transactionId, file, timeoutMilliseconds))) {
				console.log(`${gateway} serves the Specification`)
				return
			}
		}
		await Bun.sleep(GATEWAY_POLL_MILLISECONDS)
	}
	exitWithError(`No gateway served ${transactionId} within ${GATEWAY_TIMEOUT_MILLISECONDS / 60_000} minutes`)
}

const ask = async (path: string) => {
	const file = new Uint8Array(await Bun.file(path).arrayBuffer())
	const specification = checkFile(file)
	const times = getTimes()
	const solana = connectToSolana(options.rpc, getRpcSubscriptionsUrl(options))
	const [configAddress] = await findConfigPda()
	const { data: config } = await fetchConfig(solana.rpc, configAddress)
	const route = getRouteConfig(config)

	const keypair = await readKeypair(options.keypair)
	const integrator = await createKeyPairSignerFromBytes(keypair)
	const transactionId = await uploadToArweave(keypair, file)
	await waitUntilServed(transactionId, file)

	const arweaveTransactionId = Buffer.from(transactionId, 'base64url')
	if (arweaveTransactionId.length !== ARWEAVE_TRANSACTION_ID_LENGTH) {
		exitWithError(`Turbo returned ${transactionId}, which isn't an Arweave transaction ID`)
	}
	// Refresh Config after gateway polling in case the Admin updated the treasury meanwhile.
	const { data: currentConfig } = await fetchConfig(solana.rpc, configAddress)
	const { treasury } = currentConfig.params
	const payerTokenAccount = await findUsdcAccount(integrator.address)
	const getBalances = () =>
		Promise.all([getUsdcBalance(solana, payerTokenAccount), getUsdcBalance(solana, treasury)])
	const [payerBefore, treasuryBefore] = await getBalances()
	const getFee = () => getRouteFee(solana, route.__kind)
	const routeLabel = ROUTES[route.__kind].label
	let question: Awaited<ReturnType<typeof createQuestion>>
	try {
		question = await createQuestion(solana, integrator, treasury, {
			specification: {
				arweaveTransactionId,
				length: file.length,
				sha256: new CryptoHasher('sha256').update(file).digest(),
			},
			outcomeCount: specification.outcomes.length,
			...times,
			route,
		})
	} catch (thrownObject) {
		// Opal refuses a payer short of the Fee through the Token Program's
		// error, which names neither. The System Program's error 1 shares its
		// code, so the balance must be short too. If these reads fail, the
		// creation's own error wins.
		if (!isInsufficientFunds(thrownObject)) {
			throw thrownObject
		}
		const reads = await Promise.all([getFee(), getBalances()]).catch(() => undefined)
		if (reads === undefined) {
			throw thrownObject
		}
		const [fee, [payerBalance]] = reads
		if (payerBalance < fee) {
			return exitWithError(
				`Opal refused the creation: the payer's USDC account ${payerTokenAccount} holds ${formatUsdc(payerBalance)} USDC, less than the ${routeLabel}'s Fee of ${formatUsdc(fee)} USDC`,
			)
		}
		throw thrownObject
	}
	console.log(`Created Question ${question}`)
	// Reports what moved rather than the Fee alone, so a run shows the Fee
	// reached the treasury. Another payer's Question created meanwhile also
	// moves the treasury's balance.
	const [[payerAfter, treasuryAfter], fee] = await Promise.all([getBalances(), getFee()])
	console.log(
		`The ${routeLabel}'s Fee is ${formatUsdc(fee)} USDC: ${formatUsdc(payerBefore - payerAfter)} USDC left the payer's account ${payerTokenAccount}, and the treasury ${treasury} gained ${formatUsdc(treasuryAfter - treasuryBefore)} USDC`,
	)
}

if (positionals.length !== 1) {
	exitWithError('Usage: bun run ask <specification.json> [options]; see devnet/ask.ts')
}
await ask(positionals[0])
