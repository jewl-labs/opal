// Lists each Route's Fee on devnet, or sets one, signed by the Admin. Run it
// from workflow/answer-question:
//   bun run route-fees [list]
//   bun run route-fees set <route> <amount in USDC> [--keypair <path>]
// A Route is named as `ask --route` names it, and its Fee in USDC, such as 0.25.
import { parseArgs } from 'node:util'
import { createKeyPairSignerFromBytes } from '@solana/kit'
import { getUpdateRouteSettingsInstructionAsync } from '../opal-client'
import { ensureError } from '../errors'
import { exitWithError, getRpcSubscriptionsUrl, readKeypair, SIGNER_OPTIONS } from './cli'
import { connectToSolana, getRouteFee } from './opal'
import { findRouteAccount, findRouteKind, ROUTE_KINDS, ROUTES } from './routes'
import { formatUsdc, parseUsdc } from './usdc'

const { values: options, positionals } = parseArgs({ allowPositionals: true, options: SIGNER_OPTIONS })

const USAGE = 'Usage: bun run route-fees [list | set <route> <amount in USDC>]'

/** Returns the Route and the Fee `set` names, or exits unless they are a Route and an amount of USDC. */
const parseSetArguments = (routeName: string, amount: string) => {
	try {
		return { kind: findRouteKind(routeName, 'The Route'), fee: parseUsdc(amount) }
	} catch (thrownObject) {
		return exitWithError(ensureError(thrownObject).message)
	}
}

const solana = connectToSolana(options.rpc, getRpcSubscriptionsUrl(options))
const [command = 'list', ...args] = positionals

if (command === 'list' && args.length === 0) {
	for (const kind of ROUTE_KINDS) {
		console.log(`${ROUTES[kind].name}: ${formatUsdc(await getRouteFee(solana, kind))} USDC`)
	}
} else if (command === 'set' && args.length === 2) {
	const { kind, fee } = parseSetArguments(args[0], args[1])
	const admin = await createKeyPairSignerFromBytes(await readKeypair(options.keypair))
	const signature = await solana.sendTransaction(admin, [
		await getUpdateRouteSettingsInstructionAsync({
			admin,
			routeSettings: await findRouteAccount(kind),
			params: { fee },
		}),
	])
	console.log(`Set the ${ROUTES[kind].label}'s Fee to ${formatUsdc(fee)} USDC in ${signature}`)
} else {
	exitWithError(USAGE)
}
