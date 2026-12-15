// Answers Attempt requests on devnet by running the workflow in CRE's
// simulator for each one. Run it from workflow/answer-question with
// `bun run runner`.
//
// It watches Opal through the watcher, with one handler: each AttemptRequested
// event runs `cre workflow simulate --broadcast`, unless Opal would ignore the
// run's report.
//
// TODO(https://github.com/jewl-labs/opal/issues/33): delete the runner once
// Chainlink grants Early Access and the workflow runs on a CRE DON, which
// watches for the events itself.
import { parseArgs } from 'node:util'
import { createSolanaRpc } from '@solana/kit'
import {
	ATTEMPT_REQUESTED_EVENT_DISCRIMINATOR,
	type AttemptRequestedEvent,
	fetchMaybeQuestion,
	getAttemptRequestedEventDecoder,
} from '../opal-client'
import { getReasonToIgnore } from '../opal'
import {
	CONNECTION_OPTIONS,
	exitWithError,
	getRpcSubscriptionsUrl,
	hideApiKey,
	readCheckedWorkflowConfig,
	WORKFLOW_CONFIG_OPTIONS,
} from './cli'
import { getQuestionView } from './opal'
import { DEVNET_TARGET, simulate } from './simulator'
import { type EventHandler, watchOpal } from './watcher'

const parsePort = (value: string | undefined): number | undefined => {
	const raw = value?.trim()
	if (!raw) {
		return undefined
	}
	const port = /^\d+$/.test(raw) ? Number(raw) : NaN
	if (port >= 1 && port <= 65535) {
		return port
	}
	return exitWithError(`--health-port / HEALTH_PORT must be a port from 1 to 65535, got "${raw}"`)
}

const { values: options } = parseArgs({
	options: {
		...CONNECTION_OPTIONS,
		// A target in workflow.yaml and project.yaml, whose RPC must be the one above.
		target: { type: 'string', default: DEVNET_TARGET },
		...WORKFLOW_CONFIG_OPTIONS,
		'health-port': { type: 'string', default: process.env.HEALTH_PORT },
	},
})

await readCheckedWorkflowConfig(options.target, options.config)

const startedAtMs = Date.now()
const startedAt = new Date(startedAtMs).toISOString()
let watcherConnected = false
let lastEventAt: string | null = null
let lastRunFailed = false

const healthPort = parsePort(options['health-port'])
if (healthPort !== undefined) {
	Bun.serve({
		hostname: '0.0.0.0',
		port: healthPort,
		fetch(request) {
			const { pathname } = new URL(request.url)
			if (request.method === 'GET' && pathname === '/health') {
				const healthy = watcherConnected
				return Response.json(
					{
						status: healthy ? 'ok' : 'error',
						connected: watcherConnected,
						target: options.target,
						startedAt,
						uptimeSeconds: Math.floor((Date.now() - startedAtMs) / 1000),
						lastEventAt,
						lastRunFailed,
					},
					{ status: healthy ? 200 : 503 },
				)
			}
			return new Response('Not Found', { status: 404 })
		},
	})
}

const rpc = createSolanaRpc(options.rpc)

const attemptRequestedDecoder = getAttemptRequestedEventDecoder()

/**
 * Runs the workflow for each Attempt request. Catch-up finds every request
 * from the last day, and the workflow would stop at once for those Opal would
 * ignore, but only after the simulator spends about 10 seconds compiling it,
 * so the handler skips them first.
 */
const attemptRequests: EventHandler<AttemptRequestedEvent> = {
	discriminator: ATTEMPT_REQUESTED_EVENT_DISCRIMINATOR,
	decode: (data) => attemptRequestedDecoder.decode(data),
	describe: ({ requestNumber, question }) => `request ${requestNumber} for Question ${question}`,
	getReasonToSkip: async ({ question, requestNumber }) => {
		const account = await fetchMaybeQuestion(rpc, question, { commitment: 'confirmed' })
		return account.exists
			? getReasonToIgnore(getQuestionView(account.data), requestNumber, new Date())
			: "the Question doesn't exist"
	},
	run: async (_event, { signature, eventIndex }) => {
		lastEventAt = new Date().toISOString()
		try {
			const { exitCode, output } = await simulate({
				target: options.target,
				transactionSignature: signature,
				eventIndex,
				configPath: options.config,
			})
			console.log(hideApiKey(output))
			if (exitCode !== 0) {
				throw new Error(`The simulator exited with code ${exitCode}`)
			}
			lastRunFailed = false
		} catch (thrownObject) {
			lastRunFailed = true
			throw thrownObject
		}
	},
}

await watchOpal({
	rpcUrl: options.rpc,
	rpcSubscriptionsUrl: getRpcSubscriptionsUrl(options),
	handlers: [attemptRequests],
	onStatusChange: (status) => {
		watcherConnected = status.connected
	},
})
