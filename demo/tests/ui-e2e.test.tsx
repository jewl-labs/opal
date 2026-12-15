// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { type Address, address, getBase58Decoder } from '@solana/kit'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { getWallets } from '@wallet-standard/app'
import { Effect } from 'effect'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getQuestionDecoder, MAX_DEADLINE_AFTER_ASK_TIME } from '../../workflow/answer-question/opal-client'
import { App } from '../src/App'
import { CREATOR_TOKEN_KEY_PREFIX } from '../src/lib/history'
import { DEFAULT_DEADLINE_SECONDS, truncateAddress } from '../src/lib/types'
import { RateLimitedError } from '../worker/errors'
import { encodeSignedWireTx, installFetchShim, LiteSvmWorld } from './helpers/litesvm-world'

const realSetTimeout = globalThis.setTimeout
const realPerformanceNow = () => performance.now()

const yieldRealTurn = (): Promise<void> =>
	new Promise((resolve) => {
		realSetTimeout(resolve, 1)
	})

const waitUntil = async (fn: () => void, timeoutMs = 2000): Promise<void> => {
	const deadline = realPerformanceNow() + timeoutMs
	let lastError: unknown
	for (;;) {
		await act(async () => {
			await yieldRealTurn()
		})
		try {
			fn()
			return
		} catch (err) {
			lastError = err
			if (realPerformanceNow() >= deadline) {
				throw lastError
			}
		}
	}
}

const advanceAndFlush = async (ms: number): Promise<void> => {
	await act(async () => {
		await vi.advanceTimersByTimeAsync(ms)
	})
	await act(async () => {
		await yieldRealTurn()
	})
}

const renderApp = async () => {
	const view = render(<App />)
	await waitUntil(() => {
		const settled = screen.queryByText(/Fee .* USDC/) !== null || screen.queryByText('Devnet offline') !== null
		expect(settled).toBe(true)
	})
	return view
}

const getActiveQuestionAddress = (): Address => {
	const match = /^\/q\/([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(window.location.pathname)
	if (!match) {
		throw new Error(`Expected /q/<address> pathname, got "${window.location.pathname}"`)
	}
	return address(match[1])
}

const nodeRequire = createRequire(import.meta.url)
const nodeEvents = nodeRequire('events') as {
	setMaxListeners: (n: number, ...eventTargets: unknown[]) => void
}

const registerMockWallet = (world: LiteSvmWorld, unregisterWallets: Array<() => void>): Address => {
	const walletAddress = world.userWalletSigner.address
	const mockAccount = {
		address: walletAddress,
		publicKey: world.userWalletKeypairBytes.slice(32, 64),
		chains: ['solana:devnet'] as const,
		features: ['solana:signAndSendTransaction'] as const,
	}
	const mockWallet = {
		version: '1.0.0' as const,
		name: 'Mock Wallet',
		icon: 'data:image/svg+xml;base64,PHN2Zy8+' as const,
		chains: ['solana:devnet'] as const,
		accounts: [mockAccount],
		features: {
			'standard:connect': {
				version: '1.0.0' as const,
				connect: async () => ({ accounts: [mockAccount] }),
			},
			'standard:disconnect': {
				version: '1.0.0' as const,
				disconnect: async () => {},
			},
			'standard:events': {
				version: '1.0.0' as const,
				on: () => () => {},
			},
			'solana:signAndSendTransaction': {
				version: '1.0.0' as const,
				supportedTransactionVersions: ['legacy'] as const,
				signAndSendTransaction: async (input: { transaction: Uint8Array }) => {
					const { signatureBytes } = await encodeSignedWireTx(input.transaction, world.userWalletSigner)
					return [{ signature: signatureBytes }]
				},
			},
		},
	}
	unregisterWallets.push(getWallets().register(mockWallet as never))
	return walletAddress
}

const openQuestionViaRecent = (addr: string) => {
	fireEvent.click(screen.getByRole('button', { name: /Recent/i }))
	const recentDialog = screen.getByRole('dialog', { name: /Recent Questions/i })
	fireEvent.change(within(recentDialog).getByLabelText(/Open Question by address/i), {
		target: { value: addr },
	})
	fireEvent.click(within(recentDialog).getByRole('button', { name: 'Open' }))
}

describe('Opal Demo UI E2E (in-process Effect Worker + LiteSVM)', () => {
	let world: LiteSvmWorld
	let restoreFetch: () => void
	const originalAbortSignalAny = AbortSignal.any
	const originalSetMaxListeners = nodeEvents.setMaxListeners
	const unregisterWallets: Array<() => void> = []

	beforeEach(async () => {
		nodeEvents.setMaxListeners = (n: number, ...eventTargets: unknown[]) => {
			try {
				originalSetMaxListeners(n, ...eventTargets)
			} catch {
				// happy-dom EventTarget/AbortSignal is not a Node EventTarget.
			}
		}
		syncBuiltinESMExports()
		AbortSignal.any = (signals: Iterable<AbortSignal>): AbortSignal => {
			const controller = new AbortController()
			for (const sig of signals) {
				if (sig.aborted) {
					controller.abort(sig.reason)
					return controller.signal
				}
				sig.addEventListener('abort', () => controller.abort(sig.reason), { once: true })
			}
			return controller.signal
		}
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
		window.history.replaceState(null, '', '/')
		window.localStorage.clear()
		world = await LiteSvmWorld.create()
		restoreFetch = installFetchShim(world)
	})

	afterEach(() => {
		for (const unregister of unregisterWallets.splice(0)) {
			unregister()
		}
		cleanup()
		restoreFetch()
		AbortSignal.any = originalAbortSignalAny
		nodeEvents.setMaxListeners = originalSetMaxListeners
		syncBuiltinESMExports()
		vi.useRealTimers()
		window.history.replaceState(null, '', '/')
		window.localStorage.clear()
	})

	it('switching Route updates the preset and the preview Steps', async () => {
		await renderApp()

		expect(screen.getByText('Devnet live')).toBeInTheDocument()
		expect(screen.getByText('Fee 0.00 USDC')).toBeInTheDocument()
		expect(screen.getByText('Who won the 2026 FIFA World Cup?')).toBeInTheDocument()

		const previewSteps = screen.getByLabelText('Route Steps')
		expect(within(previewSteps).getByText('Panel')).toBeInTheDocument()
		expect(within(previewSteps).getByText('Final')).toBeInTheDocument()

		fireEvent.click(screen.getByRole('button', { name: /Reviewed panel/i }))
		expect(screen.getByText('What was the highest temperature at Paris CDG on April 15, 2026?')).toBeInTheDocument()
		expect(screen.getByText(`Reviewer ${truncateAddress(world.sponsorSigner.address)}`)).toBeInTheDocument()
		expect(within(screen.getByLabelText('Route Steps')).getByText('1m Review')).toBeInTheDocument()

		fireEvent.click(screen.getByRole('button', { name: /Trusted attester/i }))
		expect(screen.getByText('Did our team ship the Friday demo on time?')).toBeInTheDocument()
		expect(screen.getByText(`Attester ${truncateAddress(world.sponsorSigner.address)}`)).toBeInTheDocument()
		const attesterSteps = screen.getByLabelText('Route Steps')
		expect(within(attesterSteps).getByText('Attest')).toBeInTheDocument()
		expect(within(attesterSteps).getByText('Final')).toBeInTheDocument()
	})

	it('a failed health check shows Devnet offline and the default Panel', async () => {
		world.setHealthFailure('RPC unreachable')
		await renderApp()

		expect(screen.getByText('Devnet offline')).toBeInTheDocument()
		expect(screen.getByText('Default Panel')).toBeInTheDocument()
	})

	it('the Customize drawer edits Outcomes and Rules, enforces the 3,200-byte limit, and resets', async () => {
		await renderApp()

		const appShell = document.querySelector('.app-shell') as HTMLElement
		expect(appShell).not.toHaveAttribute('inert')

		fireEvent.click(screen.getByRole('button', { name: /Customize/i }))
		const dialog = screen.getByRole('dialog', { name: /Customize Question/i })
		expect(dialog).toBeInTheDocument()
		expect(appShell).toHaveAttribute('inert')

		fireEvent.click(within(dialog).getByRole('button', { name: /Edit as custom/i }))
		expect(within(dialog).getByText(/\/ 3200 bytes/i)).toBeInTheDocument()

		const titleInput = within(dialog).getByLabelText(/Title/i)
		fireEvent.change(titleInput, { target: { value: 'Custom test Question title?' } })

		fireEvent.click(within(dialog).getByRole('button', { name: /Add Outcome/i }))
		const outcome6Input = within(dialog).getByLabelText('Outcome 6 name')
		fireEvent.change(outcome6Input, { target: { value: 'Draw' } })
		fireEvent.click(within(dialog).getByRole('button', { name: 'Remove Outcome 6' }))
		expect(within(dialog).queryByLabelText('Outcome 6 name')).not.toBeInTheDocument()

		const rulesInput = within(dialog).getByLabelText(/Rules/i)
		fireEvent.change(rulesInput, { target: { value: 'x'.repeat(3201) } })
		expect(within(dialog).getByRole('alert')).toHaveTextContent(/over Opal's 3200-byte limit/i)
		expect(screen.getByRole('button', { name: /Ask Question/i })).toBeDisabled()

		fireEvent.change(rulesInput, { target: { value: 'Valid concise custom resolution rules.' } })
		expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument()

		const minConfSlider = within(dialog).getByLabelText(/Minimum confidence/i)
		fireEvent.change(minConfSlider, { target: { value: '8000' } })
		expect(within(dialog).getByText('80% (8000 bps)')).toBeInTheDocument()

		const attemptInput = within(dialog).getByLabelText(/Attempt interval \(seconds\)/i)
		fireEvent.change(attemptInput, { target: { value: '125.9' } })
		fireEvent.blur(attemptInput)
		expect(attemptInput).toHaveValue(125)

		const deadlineInput = within(dialog).getByLabelText(/Deadline after Ask time/i)
		fireEvent.change(deadlineInput, { target: { value: '125.9' } })
		fireEvent.blur(deadlineInput)
		expect(deadlineInput).toHaveValue(125)

		fireEvent.change(deadlineInput, { target: { value: String(MAX_DEADLINE_AFTER_ASK_TIME + 100n) } })
		fireEvent.blur(deadlineInput)
		expect(deadlineInput).toHaveValue(Number(MAX_DEADLINE_AFTER_ASK_TIME))

		fireEvent.change(deadlineInput, { target: { value: '' } })
		expect((deadlineInput as HTMLInputElement).value).toBe('')
		fireEvent.blur(deadlineInput)
		expect(deadlineInput).toHaveValue(DEFAULT_DEADLINE_SECONDS)

		fireEvent.click(within(dialog).getByRole('button', { name: '2 min' }))
		expect(deadlineInput).toHaveValue(120)

		fireEvent.click(within(dialog).getByRole('button', { name: /Reset defaults/i }))
		expect(within(dialog).getByLabelText(/Deadline after Ask time/i)).toHaveValue(604800)

		fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }))
		expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
		expect(appShell).not.toHaveAttribute('inert')

		expect(screen.getByRole('note')).toHaveTextContent(
			'Custom Questions are saved permanently before they can be read — this usually takes about a minute.',
		)

		fireEvent.click(screen.getByRole('button', { name: /Reviewed panel/i }))
		fireEvent.click(screen.getByRole('button', { name: /Customize/i }))
		const revDialog = screen.getByRole('dialog', { name: /Customize Question/i })
		fireEvent.click(within(revDialog).getByRole('button', { name: '30s' }))
		expect(within(revDialog).getByRole('checkbox', { name: /Allow Reviewer to Overrule/i })).toBeChecked()
		fireEvent.change(within(revDialog).getByLabelText(/Custom Reviewer address/i), {
			target: { value: 'not-a-solana-address' },
		})
		expect(within(revDialog).getByRole('alert')).toHaveTextContent('Must be a valid Solana address.')
		fireEvent.click(within(revDialog).getByRole('button', { name: 'Done' }))

		expect(screen.getByRole('alert')).toHaveTextContent('Reviewer must be a valid Solana address.')
		expect(screen.getByRole('button', { name: /Ask Question/i })).toBeDisabled()

		fireEvent.click(screen.getByRole('button', { name: /Customize/i }))
		const revDialogClear = screen.getByRole('dialog', { name: /Customize Question/i })
		fireEvent.change(within(revDialogClear).getByLabelText(/Custom Reviewer address/i), { target: { value: '' } })
		fireEvent.click(within(revDialogClear).getByRole('button', { name: 'Done' }))
		expect(screen.getByRole('button', { name: /Ask Question/i })).toBeEnabled()

		fireEvent.click(screen.getByRole('button', { name: /Trusted attester/i }))
		expect(screen.getByRole('note')).toHaveTextContent(
			'Custom Questions are saved permanently before they can be read — this usually takes about a minute.',
		)
		fireEvent.click(screen.getByRole('button', { name: /Customize/i }))
		const attDialog = screen.getByRole('dialog', { name: /Customize Question/i })
		expect(within(attDialog).getByLabelText(/Custom Attester address/i)).toBeInTheDocument()
		fireEvent.click(within(attDialog).getByRole('button', { name: 'Done' }))
	})

	it('a custom Specification uploads, waits for a gateway, creates, requests an Attempt, and renders from /api/spec', async () => {
		world.setCustomGatewayDelay(2)
		await renderApp()

		const baseFetch = globalThis.fetch
		let resolveUpload!: () => void
		const uploadHold = new Promise<void>((resolve) => {
			resolveUpload = resolve
		})
		globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
			if (url.includes('/api/upload-spec')) {
				await uploadHold
			}
			return baseFetch(input, init)
		}

		try {
			fireEvent.click(screen.getByRole('button', { name: 'Custom' }))
			fireEvent.click(screen.getByRole('button', { name: /Customize/i }))
			const dialog = screen.getByRole('dialog', { name: /Customize Question/i })
			fireEvent.change(within(dialog).getByLabelText(/Title/i), {
				target: { value: 'Did BTC close above $120k?' },
			})
			fireEvent.change(within(dialog).getByLabelText('Outcome 1 name'), { target: { value: 'Above 120k' } })
			fireEvent.change(within(dialog).getByLabelText('Outcome 2 name'), { target: { value: 'At or below 120k' } })
			fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }))

			fireEvent.click(screen.getByRole('button', { name: /Ask Question/i }))

			await waitUntil(() => {
				expect(screen.getByRole('button', { name: /Saving Question…/i })).toBeDisabled()
				const stage = screen.getByLabelText('Live stage')
				expect(within(stage).getByText('Saving Question permanently')).toBeInTheDocument()
			})

			resolveUpload()

			await waitUntil(() => {
				const stage = screen.getByLabelText('Live stage')
				expect(within(stage).getByText('Saving Question permanently')).toBeInTheDocument()
				expect(within(stage).getByText('Confirming readability')).toBeInTheDocument()
				expect(within(stage).getByText('Done')).toBeInTheDocument()
				expect(within(stage).getByText('Running')).toBeInTheDocument()
			})

			await advanceAndFlush(3000)
			await waitUntil(() => {
				const liveStage = screen.getByLabelText('Live Question stage')
				expect(within(liveStage).getByRole('heading', { name: 'Did BTC close above $120k?' })).toBeInTheDocument()
			})

			const liveStage = screen.getByLabelText('Live Question stage')
			expect(within(liveStage).getByText('Above 120k')).toBeInTheDocument()
			expect(within(liveStage).getByText('At or below 120k')).toBeInTheDocument()
			expect(within(liveStage).getByText('Pending')).toBeInTheDocument()
		} finally {
			resolveUpload()
			globalThis.fetch = baseFetch
		}
	})

	it('a sponsored creation still unconfirmed when the Worker stops waiting opens the Question without requesting an Attempt', async () => {
		restoreFetch()
		restoreFetch = installFetchShim(world, {
			sponsor: { getSignatureStatus: () => Effect.succeed('pending' as const) },
		})
		await renderApp()

		fireEvent.click(screen.getByRole('button', { name: /Ask Question/i }))
		for (let second = 0; second < 40; second += 5) {
			await advanceAndFlush(5_000)
		}
		await waitUntil(() => {
			expect(screen.getByText(/The creation transaction was sent but has not confirmed yet/)).toBeInTheDocument()
		})
		const stage = screen.getByLabelText('Live Question stage')
		expect(within(stage).queryByText('#1')).not.toBeInTheDocument()
	})

	it('an Independent Panel Question resolves with pick cards and onchain proof details', async () => {
		await renderApp()

		fireEvent.click(screen.getByRole('button', { name: /Ask Question/i }))
		await waitUntil(() => {
			const stage = screen.getByLabelText('Live Question stage')
			expect(within(stage).getByText('#1')).toBeInTheDocument()
		})

		const questionAddr = getActiveQuestionAddress()
		const stage = screen.getByLabelText('Live Question stage')
		expect(within(stage).getByText('Pending')).toBeInTheDocument()

		world.simulateReport(questionAddr, {
			__kind: 'AttemptResult',
			requestNumber: 1,
			picks: [
				{ __kind: 'Outcome', index: 0, confidence: 8500 },
				{ __kind: 'Outcome', index: 0, confidence: 5500 },
			],
		})
		await advanceAndFlush(2500)
		await waitUntil(() => {
			expect(within(stage).getByText('Counted 1/3 Attempts without an Answer.')).toBeInTheDocument()
		})

		expect(within(stage).getByText('Pending')).toBeInTheDocument()
		expect(within(stage).getByText('parallel-decisions')).toBeInTheDocument()
		expect(within(stage).getByText('exa-decisions')).toBeInTheDocument()
		expect(within(stage).getByText('Met min')).toBeInTheDocument()
		expect(within(stage).getByText('Below min')).toBeInTheDocument()

		fireEvent.click(within(stage).getByRole('button', { name: /Request Attempt/i }))
		await waitUntil(() => {
			expect(within(stage).getByText('#2')).toBeInTheDocument()
		})

		world.simulateReport(questionAddr, {
			__kind: 'AttemptResult',
			requestNumber: 2,
			picks: [
				{ __kind: 'Outcome', index: 0, confidence: 9200 },
				{ __kind: 'Outcome', index: 0, confidence: 8100 },
			],
		})
		await advanceAndFlush(2500)
		await waitUntil(() => {
			expect(within(stage).getByText('Resolved · Final')).toBeInTheDocument()
		})

		const winnerRow = within(within(stage).getByLabelText('Outcomes'))
			.getByText('Spain')
			.closest('.outcome-row') as HTMLElement
		expect(winnerRow).toHaveClass('winner')
		expect(within(winnerRow).getByText('Panel')).toBeInTheDocument()
		expect(within(winnerRow).getByText('92%')).toBeInTheDocument()

		const proofDrawer = within(stage).getByText('Onchain proof').closest('details') as HTMLElement
		fireEvent.click(within(stage).getByText('Onchain proof'))
		expect(within(proofDrawer).getByText(questionAddr)).toBeInTheDocument()
		expect(within(proofDrawer).getByText('HXJPvlLX1IJEHz4l2oMcf6_-cb9iH9ozqyuQ9UmWqhA')).toBeInTheDocument()
		expect(within(proofDrawer).getByText('Question created')).toBeInTheDocument()
		expect(within(proofDrawer).getAllByText('Attempt requested').length).toBeGreaterThanOrEqual(2)
		expect(within(proofDrawer).getAllByText('Attempt result posted').length).toBeGreaterThanOrEqual(2)
		expect(within(proofDrawer).getByText('Specification JSON')).toBeInTheDocument()
		expect(within(proofDrawer).getByText('Decoded Question account')).toBeInTheDocument()
	})

	it('a Panel shows Attempt renewal, an uncounted run, a rejected Specification, and exhausted Attempts', async () => {
		await renderApp()

		fireEvent.click(screen.getByRole('button', { name: /Ask Question/i }))
		await waitUntil(() => {
			expect(within(screen.getByLabelText('Live Question stage')).getByText('#1')).toBeInTheDocument()
		})

		const questionAddr = getActiveQuestionAddress()
		const stage = screen.getByLabelText('Live Question stage')

		world.advanceTime(61n)
		await advanceAndFlush(2500)
		await waitUntil(() => {
			expect(within(stage).getByRole('button', { name: /Renew Attempt request/i })).toBeInTheDocument()
		})

		fireEvent.click(within(stage).getByRole('button', { name: /Renew Attempt request/i }))
		await waitUntil(() => {
			expect(within(stage).getByText('#2')).toBeInTheDocument()
		})

		world.simulateReport(questionAddr, { __kind: 'UncountedRun', requestNumber: 2 })
		await advanceAndFlush(2500)
		await waitUntil(() => {
			expect(within(stage).getByText('Uncounted run')).toBeInTheDocument()
		})
		expect(within(stage).getByText('No Attempt request is open right now.')).toBeInTheDocument()

		for (let i = 1; i <= 3; i++) {
			fireEvent.click(within(stage).getByRole('button', { name: /Request Attempt/i }))
			const reqNum = 2 + i
			await waitUntil(() => {
				expect(within(stage).getByText(`#${reqNum}`)).toBeInTheDocument()
			})
			world.simulateReport(questionAddr, { __kind: 'SpecificationRejected', requestNumber: reqNum })
			await advanceAndFlush(2500)
			if (i < 3) {
				await waitUntil(() => {
					expect(within(stage).getByText(`Counted ${i}/3 Attempts without an Answer.`)).toBeInTheDocument()
				})
				expect(within(stage).getByText(/Attempt request #\d+ reported/i)).toBeInTheDocument()
			}
		}

		await waitUntil(() => {
			expect(within(stage).getByText('Resolved · Final')).toBeInTheDocument()
		})
		expect(within(stage).getByText(/Answer: Void/)).toBeInTheDocument()
		expect(within(stage).getByText(/decided by 3 Attempts without Answer/)).toBeInTheDocument()
	})

	it.each([
		{
			name: 'a Pending Reviewed panel Question keeps polling at full pace',
			route: /Reviewed panel/i,
			// The next poll comes 2.5 seconds after the Panel's report, well inside the Review window.
			showAnswer: () => advanceAndFlush(2_500),
		},
		{
			name: 'a tab shown again polls at once instead of waiting out its backoff',
			route: /Independent panel/i,
			showAnswer: async () => {
				await act(async () => {
					document.dispatchEvent(new Event('visibilitychange'))
				})
			},
		},
	])('$name', async ({ route, showAnswer }) => {
		await renderApp()
		fireEvent.click(screen.getByRole('button', { name: route }))
		fireEvent.click(screen.getByRole('button', { name: /Ask Question/i }))
		await waitUntil(() => {
			expect(within(screen.getByLabelText('Live Question stage')).getByText('#1')).toBeInTheDocument()
		})
		// Two and a half minutes without a change backs polling off to its 30-second maximum.
		for (let second = 0; second < 150; second += 5) {
			await advanceAndFlush(5_000)
		}

		world.simulateReport(getActiveQuestionAddress(), {
			__kind: 'AttemptResult',
			requestNumber: 1,
			picks: [
				{ __kind: 'Outcome', index: 0, confidence: 9000 },
				{ __kind: 'Outcome', index: 0, confidence: 8500 },
			],
		})
		await showAnswer()
		await waitUntil(() => {
			expect(within(screen.getByLabelText('Live Question stage')).getAllByText(/^(Answered|Resolved)/).length).toBeGreaterThan(0)
		})
	})

	it('a Reviewed Panel Question can be Finalized, Vetoed, or Overruled, and refuses the wrong Reviewer', async () => {
		await renderApp()

		// 7a. Finalize flow
		fireEvent.click(screen.getByRole('button', { name: /Reviewed panel/i }))
		fireEvent.click(screen.getByRole('button', { name: /Ask Question/i }))
		await waitUntil(() => {
			expect(within(screen.getByLabelText('Live Question stage')).getByText('#1')).toBeInTheDocument()
		})

		const q1 = getActiveQuestionAddress()
		let stage = screen.getByLabelText('Live Question stage')
		world.simulateReport(q1, {
			__kind: 'AttemptResult',
			requestNumber: 1,
			picks: [
				{ __kind: 'Outcome', index: 1, confidence: 8800 },
				{ __kind: 'Outcome', index: 1, confidence: 7900 },
			],
		})
		await advanceAndFlush(2500)
		await waitUntil(() => {
			expect(within(stage).getByText('Answered')).toBeInTheDocument()
		})
		expect(within(stage).getByText('1m remaining')).toBeInTheDocument()

		world.advanceTime(30n)
		await advanceAndFlush(2500)
		await waitUntil(() => {
			expect(within(stage).getByText('30s remaining')).toBeInTheDocument()
		})

		world.advanceTime(30n)
		await advanceAndFlush(2500)
		await waitUntil(() => {
			expect(within(within(stage).getByLabelText('Review controls')).getByText('Window ended')).toBeInTheDocument()
		})
		expect(within(stage).getByText('Answered · Final')).toBeInTheDocument()

		fireEvent.click(within(stage).getByRole('button', { name: 'Finalize' }))
		await waitUntil(() => {
			expect(within(stage).getByText('Resolved · Final')).toBeInTheDocument()
		})

		// 7b. Veto flow
		fireEvent.click(within(stage).getByRole('button', { name: /Ask another/i }))
		fireEvent.click(screen.getByRole('button', { name: /Ask Question/i }))
		await waitUntil(() => {
			expect(within(screen.getByLabelText('Live Question stage')).getByText('#1')).toBeInTheDocument()
		})

		const q2 = getActiveQuestionAddress()
		stage = screen.getByLabelText('Live Question stage')
		world.simulateReport(q2, {
			__kind: 'AttemptResult',
			requestNumber: 1,
			picks: [
				{ __kind: 'Outcome', index: 0, confidence: 9000 },
				{ __kind: 'Outcome', index: 0, confidence: 8500 },
			],
		})
		await advanceAndFlush(2500)
		await waitUntil(() => {
			expect(within(stage).getByText('Answered')).toBeInTheDocument()
		})

		fireEvent.click(within(stage).getByRole('button', { name: /Veto \(set Void\)/i }))
		await waitUntil(() => {
			expect(within(stage).getByText('Resolved · Final')).toBeInTheDocument()
		})
		expect(within(stage).getByText(/Answer: Void/)).toBeInTheDocument()
		expect(within(stage).getByText(/decided by Reviewer/)).toBeInTheDocument()

		// 7c. Overrule flow
		fireEvent.click(within(stage).getByRole('button', { name: /Ask another/i }))
		fireEvent.click(screen.getByRole('button', { name: /Ask Question/i }))
		await waitUntil(() => {
			expect(within(screen.getByLabelText('Live Question stage')).getByText('#1')).toBeInTheDocument()
		})

		const q3 = getActiveQuestionAddress()
		stage = screen.getByLabelText('Live Question stage')
		world.simulateReport(q3, {
			__kind: 'AttemptResult',
			requestNumber: 1,
			picks: [
				{ __kind: 'Outcome', index: 0, confidence: 9000 },
				{ __kind: 'Outcome', index: 0, confidence: 8500 },
			],
		})
		await advanceAndFlush(2500)
		await waitUntil(() => {
			expect(within(stage).getByText('Answered')).toBeInTheDocument()
		})

		fireEvent.click(within(stage).getByRole('button', { name: '2: 21°C' }))
		await waitUntil(() => {
			expect(within(stage).getByText('Resolved · Final')).toBeInTheDocument()
		})
		const overruledRow = within(stage).getByText('21°C').closest('.outcome-row') as HTMLElement
		expect(overruledRow).toHaveClass('winner')
		expect(within(overruledRow).getByText('Reviewer')).toBeInTheDocument()

		// 7d. Wrong Reviewer disables Veto and Overrule
		fireEvent.click(within(stage).getByRole('button', { name: /Ask another/i }))
		fireEvent.click(screen.getByRole('button', { name: /Customize/i }))
		const dialog = screen.getByRole('dialog', { name: /Customize Question/i })
		fireEvent.change(within(dialog).getByLabelText(/Custom Reviewer address/i), {
			target: { value: world.userWalletSigner.address },
		})
		fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }))

		fireEvent.click(screen.getByRole('button', { name: /Ask Question/i }))
		await waitUntil(() => {
			expect(within(screen.getByLabelText('Live Question stage')).getByText('#1')).toBeInTheDocument()
		})

		const q4 = getActiveQuestionAddress()
		stage = screen.getByLabelText('Live Question stage')
		world.simulateReport(q4, {
			__kind: 'AttemptResult',
			requestNumber: 1,
			picks: [
				{ __kind: 'Outcome', index: 0, confidence: 9000 },
				{ __kind: 'Outcome', index: 0, confidence: 8500 },
			],
		})
		await advanceAndFlush(2500)
		await waitUntil(() => {
			expect(within(stage).getByText('Answered')).toBeInTheDocument()
		})

		expect(within(stage).getByText(/is not the named Reviewer/i)).toBeInTheDocument()
		expect(within(stage).getByRole('button', { name: /Veto \(set Void\)/i })).toBeDisabled()
		expect(within(stage).getByRole('button', { name: '0: 18°C or below' })).toBeDisabled()
	})

	it('a Trusted Attester Question takes an Outcome or Void, refuses the wrong Attester, and voids after its Deadline', async () => {
		await renderApp()

		fireEvent.click(screen.getByRole('button', { name: /Trusted attester/i }))

		// 8a. Outcome attest
		fireEvent.click(screen.getByRole('button', { name: /Create Question/i }))
		await waitUntil(() => {
			expect(within(screen.getByLabelText('Live Question stage')).getByText('Pending')).toBeInTheDocument()
		})

		let stage = screen.getByLabelText('Live Question stage')
		fireEvent.click(within(stage).getByRole('button', { name: '1: No' }))
		await waitUntil(() => {
			expect(within(stage).getByText('Resolved · Final')).toBeInTheDocument()
		})
		const winnerRow = within(stage).getByText('No').closest('.outcome-row') as HTMLElement
		expect(winnerRow).toHaveClass('winner')
		expect(within(winnerRow).getByText('Attester')).toBeInTheDocument()

		// 8b. Void attest
		fireEvent.click(within(stage).getByRole('button', { name: /Ask another/i }))
		fireEvent.click(screen.getByRole('button', { name: /Create Question/i }))
		await waitUntil(() => {
			expect(within(screen.getByLabelText('Live Question stage')).getByRole('button', { name: 'Void' })).toBeEnabled()
		})

		stage = screen.getByLabelText('Live Question stage')
		fireEvent.click(within(stage).getByRole('button', { name: 'Void' }))
		await waitUntil(() => {
			expect(within(stage).getByText('Resolved · Final')).toBeInTheDocument()
		})
		expect(within(stage).getByText(/Answer: Void/)).toBeInTheDocument()
		expect(within(stage).getByText(/decided by Attester/)).toBeInTheDocument()

		// 8c. Wrong Attester disables Attest buttons
		fireEvent.click(within(stage).getByRole('button', { name: /Ask another/i }))
		fireEvent.click(screen.getByRole('button', { name: /Customize/i }))
		let dialog = screen.getByRole('dialog', { name: /Customize Question/i })
		fireEvent.change(within(dialog).getByLabelText(/Custom Attester address/i), {
			target: { value: world.userWalletSigner.address },
		})
		fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }))

		fireEvent.click(screen.getByRole('button', { name: /Create Question/i }))
		await waitUntil(() => {
			expect(within(screen.getByLabelText('Live Question stage')).getByText(/is not the named Attester/i)).toBeInTheDocument()
		})

		stage = screen.getByLabelText('Live Question stage')
		expect(within(stage).getByRole('button', { name: '0: Yes' })).toBeDisabled()
		expect(within(stage).getByRole('button', { name: 'Void' })).toBeDisabled()

		// 8d. DeadlineExceeded while Pending -> Void after deadline
		fireEvent.click(within(stage).getByRole('button', { name: /Ask another/i }))
		fireEvent.click(screen.getByRole('button', { name: /Customize/i }))
		dialog = screen.getByRole('dialog', { name: /Customize Question/i })
		fireEvent.change(within(dialog).getByLabelText(/Custom Attester address/i), { target: { value: '' } })
		fireEvent.click(within(dialog).getByRole('button', { name: '2 min' }))
		fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }))

		fireEvent.click(screen.getByRole('button', { name: /Create Question/i }))
		await waitUntil(() => {
			expect(within(screen.getByLabelText('Live Question stage')).getByText('Pending')).toBeInTheDocument()
		})

		stage = screen.getByLabelText('Live Question stage')
		world.advanceTime(121n)
		await advanceAndFlush(2500)
		await waitUntil(() => {
			expect(within(stage).getByRole('button', { name: /Void after deadline/i })).toBeInTheDocument()
		})

		fireEvent.click(within(stage).getByRole('button', { name: /Void after deadline/i }))
		await waitUntil(() => {
			expect(within(stage).getByText('Resolved · Final')).toBeInTheDocument()
		})
		expect(within(stage).getByText(/Answer: Void/)).toBeInTheDocument()
		expect(within(stage).getByText(/decided by Deadline passed/)).toBeInTheDocument()
	})

	it('wallet mode, the Recent drawer, a missing Question, and a Worker error alert', async () => {
		const walletAddress = registerMockWallet(world, unregisterWallets)

		await renderApp()

		fireEvent.click(screen.getByRole('button', { name: 'Use my wallet' }))
		fireEvent.click(screen.getByRole('button', { name: /Connect Mock Wallet/i }))
		await waitUntil(() => {
			expect(screen.getByText('2 SOL')).toBeInTheDocument()
		})

		expect(screen.getByText('50.00 USDC')).toBeInTheDocument()
		expect(screen.getByRole('button', { name: truncateAddress(walletAddress) })).toBeInTheDocument()

		fireEvent.click(screen.getByRole('button', { name: /Trusted attester/i }))
		fireEvent.click(screen.getByRole('button', { name: /Create Question/i }))
		await waitUntil(() => {
			expect(within(screen.getByLabelText('Live Question stage')).getByRole('button', { name: '0: Yes' })).toBeEnabled()
		})

		const createdAddr = getActiveQuestionAddress()
		const stage = screen.getByLabelText('Live Question stage')
		fireEvent.click(within(stage).getByRole('button', { name: '0: Yes' }))
		await waitUntil(() => {
			expect(within(stage).getByText('Resolved · Final')).toBeInTheDocument()
		})

		fireEvent.click(screen.getByRole('button', { name: truncateAddress(walletAddress) }))
		await waitUntil(() => {
			expect(screen.getByRole('button', { name: /Connect Mock Wallet/i })).toBeInTheDocument()
		})

		fireEvent.click(screen.getByRole('button', { name: 'Sponsored' }))

		fireEvent.click(screen.getByRole('button', { name: /Recent \(1\)/i }))
		const recentDialog = screen.getByRole('dialog', { name: /Recent Questions/i })
		expect(document.querySelector('.app-shell')).toHaveAttribute('inert')
		expect(within(recentDialog).getByText('Did our team ship the Friday demo on time?')).toBeInTheDocument()
		expect(within(recentDialog).getByText(truncateAddress(createdAddr, 6, 6))).toBeInTheDocument()

		const missingAddr = address('11111111111111111111111111111119')
		fireEvent.change(within(recentDialog).getByLabelText(/Open Question by address/i), {
			target: { value: missingAddr },
		})
		fireEvent.click(within(recentDialog).getByRole('button', { name: 'Open' }))
		await waitUntil(() => {
			expect(screen.getByRole('heading', { name: 'Unable to load Question' })).toBeInTheDocument()
		})
		expect(screen.getByRole('alert')).toHaveTextContent(`No Opal Question account exists at ${missingAddr}`)

		fireEvent.click(screen.getByRole('button', { name: /Recent \(1\)/i }))
		const recentDialog2 = screen.getByRole('dialog', { name: /Recent Questions/i })
		fireEvent.click(within(recentDialog2).getByRole('button', { name: 'Clear' }))
		expect(within(recentDialog2).getByText('Questions you ask or open on this device will appear here.')).toBeInTheDocument()
		fireEvent.click(within(recentDialog2).getByRole('button', { name: 'Close' }))
		expect(document.querySelector('.app-shell')).not.toHaveAttribute('inert')

		fireEvent.click(screen.getByRole('button', { name: /Ask another/i }))
		world.setNextSponsorError(
			new RateLimitedError({
				message: 'Too many Questions created from this IP',
				retryAfterSeconds: 60,
				scope: 'ip',
			}),
		)
		fireEvent.click(screen.getByRole('button', { name: /Create Question/i }))
		await waitUntil(() => {
			expect(screen.getByRole('alert')).toHaveTextContent('Too many Questions created from this IP')
		})
	})

	it('without a creatorToken, Veto, Overrule and Attest are disabled while Finalize and Void after the Deadline stay enabled', async () => {
		const reviewedAddr = await world.createQuestionOnChain({
			id: 101n,
			presetId: 'paris-cdg-april-2026',
			route: {
				__kind: 'ReviewedPanel',
				panel: null,
				review: {
					reviewer: world.sponsorSigner.address,
					reviewerCanOverrule: true,
					reviewWindow: 60n,
				},
			},
		})
		world.requestAttemptOnChain(reviewedAddr)
		world.simulateReport(reviewedAddr, {
			__kind: 'AttemptResult',
			requestNumber: 1,
			picks: [
				{ __kind: 'Outcome', index: 0, confidence: 9000 },
				{ __kind: 'Outcome', index: 0, confidence: 8500 },
			],
		})

		const attesterAddr = await world.createQuestionOnChain({
			id: 102n,
			presetId: 'friday-demo-ship',
			deadlineOffsetSeconds: 120n,
			route: {
				__kind: 'TrustedAttester',
				attest: { attester: world.sponsorSigner.address },
			},
		})

		await renderApp()

		// Open ReviewedPanel Question without creatorToken
		openQuestionViaRecent(reviewedAddr)
		await waitUntil(() => {
			const stage = screen.getByLabelText('Live Question stage')
			expect(within(stage).getByText('Answered')).toBeInTheDocument()
		})
		let stage = screen.getByLabelText('Live Question stage')
		expect(
			within(stage).getByText(
				'Creator session token for this sponsored Question is not on this device. Switch to Use my wallet with the named Reviewer wallet to act.',
			),
		).toBeInTheDocument()
		expect(within(stage).getByRole('button', { name: /Veto \(set Void\)/i })).toBeDisabled()
		expect(within(stage).getByRole('button', { name: '0: 18°C or below' })).toBeDisabled()

		world.advanceTime(61n)
		await advanceAndFlush(2500)
		await waitUntil(() => {
			expect(within(stage).getByRole('button', { name: 'Finalize' })).toBeEnabled()
		})
		expect(
			within(stage).queryByText(/Creator session token for this sponsored Question is not on this device/i),
		).not.toBeInTheDocument()
		expect(within(stage).queryByText(/is not the named Reviewer/i)).not.toBeInTheDocument()
		fireEvent.click(within(stage).getByRole('button', { name: 'Finalize' }))
		await waitUntil(() => {
			expect(within(stage).getByText('Resolved · Final')).toBeInTheDocument()
		})

		// Open TrustedAttester Question without creatorToken
		openQuestionViaRecent(attesterAddr)
		await waitUntil(() => {
			stage = screen.getByLabelText('Live Question stage')
			expect(
				within(stage).getByText(
					'Creator session token for this sponsored Question is not on this device. Switch to Use my wallet with the named Attester wallet to act.',
				),
			).toBeInTheDocument()
		})
		expect(within(stage).getByRole('button', { name: '0: Yes' })).toBeDisabled()
		expect(within(stage).getByRole('button', { name: 'Void' })).toBeDisabled()

		world.advanceTime(121n)
		await advanceAndFlush(2500)
		await waitUntil(() => {
			expect(within(stage).getByRole('button', { name: /Void after deadline/i })).toBeEnabled()
		})
		fireEvent.click(within(stage).getByRole('button', { name: /Void after deadline/i }))
		await waitUntil(() => {
			expect(within(stage).getByText('Resolved · Final')).toBeInTheDocument()
		})
	})

	it("switching Questions drops the previous Question's poll responses", async () => {
		const questionA = await world.createQuestionOnChain({
			id: 201n,
			presetId: 'world-cup-2026',
			route: { __kind: 'IndependentPanel', panel: null },
		})
		const questionB = await world.createQuestionOnChain({
			id: 202n,
			presetId: 'friday-demo-ship',
			route: {
				__kind: 'TrustedAttester',
				attest: { attester: world.sponsorSigner.address },
			},
		})

		await renderApp()

		const baseFetch = globalThis.fetch
		let resolvePollA!: () => void
		const pollAHold = new Promise<void>((resolve) => {
			resolvePollA = resolve
		})
		let heldA = false
		globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
			const bodyText = typeof init?.body === 'string' ? init.body : ''
			if (!heldA && bodyText.includes(questionA)) {
				heldA = true
				const resPromise = baseFetch(input, init)
				await pollAHold
				return resPromise
			}
			return baseFetch(input, init)
		}

		try {
			openQuestionViaRecent(questionA)
			await waitUntil(() => {
				expect(window.location.pathname).toBe(`/q/${questionA}`)
			})

			openQuestionViaRecent(questionB)
			await waitUntil(() => {
				const stage = screen.getByLabelText('Live Question stage')
				expect(
					within(stage).getByRole('heading', { name: 'Did our team ship the Friday demo on time?' }),
				).toBeInTheDocument()
			})

			resolvePollA()
			await act(async () => {
				await yieldRealTurn()
			})

			expect(window.location.pathname).toBe(`/q/${questionB}`)
			const stage = screen.getByLabelText('Live Question stage')
			expect(
				within(stage).getByRole('heading', { name: 'Did our team ship the Friday demo on time?' }),
			).toBeInTheDocument()
			expect(
				within(stage).queryByRole('heading', { name: 'Who won the 2026 FIFA World Cup?' }),
			).not.toBeInTheDocument()
		} finally {
			resolvePollA()
			globalThis.fetch = baseFetch
		}
	})

	it('Use my wallet keeps the custom Step configuration when /api/health is offline', async () => {
		world.setHealthFailure('RPC unreachable')
		registerMockWallet(world, unregisterWallets)

		await renderApp()
		expect(screen.getByText('Devnet offline')).toBeInTheDocument()

		fireEvent.click(screen.getByRole('button', { name: 'Use my wallet' }))
		fireEvent.click(screen.getByRole('button', { name: /Connect Mock Wallet/i }))
		await waitUntil(() => {
			expect(screen.getByText('2 SOL')).toBeInTheDocument()
		})

		fireEvent.click(screen.getByRole('button', { name: /Customize/i }))
		const dialog = screen.getByRole('dialog', { name: /Customize Question/i })
		expect(within(dialog).getByLabelText(/Attempt interval \(seconds\)/i)).toHaveValue(0)
		fireEvent.change(within(dialog).getByLabelText(/Minimum confidence/i), { target: { value: '8000' } })
		fireEvent.click(within(dialog).getByRole('button', { name: '60s' }))
		fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }))

		fireEvent.click(screen.getByRole('button', { name: /Ask Question/i }))
		await waitUntil(() => {
			const stage = screen.getByLabelText('Live Question stage')
			expect(within(stage).getByText('#1')).toBeInTheDocument()
		})

		const createdAddr = getActiveQuestionAddress()
		const acc = world.svm.getAccount(createdAddr)
		expect(acc.exists).toBe(true)
		if (acc.exists) {
			const decoded = getQuestionDecoder().decode(acc.data)
			expect(decoded.route.__kind).toBe('IndependentPanel')
			if (decoded.route.__kind === 'IndependentPanel' && decoded.route.panel.__option === 'Some') {
				expect(decoded.route.panel.value.minimumConfidence).toBe(8000)
				expect(decoded.route.panel.value.attemptInterval).toBe(60n)
			}
		}
	})

	it('a wallet creation saves history and opens the Question even when the Ask-time wait fails', async () => {
		world.setAutoAdvanceAskTime(false)
		registerMockWallet(world, unregisterWallets)

		await renderApp()

		fireEvent.click(screen.getByRole('button', { name: 'Use my wallet' }))
		fireEvent.click(screen.getByRole('button', { name: /Connect Mock Wallet/i }))
		await waitUntil(() => {
			expect(screen.getByText('2 SOL')).toBeInTheDocument()
		})

		const baseFetch = globalThis.fetch
		let resolveClockGate!: () => void
		const clockGate = new Promise<void>((resolve) => {
			resolveClockGate = resolve
		})
		let gatedFirstClockRead = false
		let failRemaining = 0

		globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
			const bodyText = typeof init?.body === 'string' ? init.body : ''
			if (
				url.includes('/api/rpc') &&
				window.location.pathname.startsWith('/q/') &&
				bodyText.includes('SysvarC1ock11111111111111111111111111111111')
			) {
				if (!gatedFirstClockRead) {
					gatedFirstClockRead = true
					await clockGate
					return new Response(
						JSON.stringify({
							jsonrpc: '2.0',
							id: 1,
							error: { code: -32000, message: 'Cluster clock read failed' },
						}),
						{ status: 200, headers: { 'content-type': 'application/json' } },
					)
				}
				if (failRemaining > 0) {
					failRemaining -= 1
					return new Response(
						JSON.stringify({
							jsonrpc: '2.0',
							id: 1,
							error: { code: -32000, message: 'Cluster clock read failed' },
						}),
						{ status: 200, headers: { 'content-type': 'application/json' } },
					)
				}
			}
			return baseFetch(input, init)
		}

		try {
			fireEvent.click(screen.getByRole('button', { name: /Ask Question/i }))

			await waitUntil(() => {
				expect(window.location.pathname).toMatch(/^\/q\/[1-9A-HJ-NP-Za-km-z]{32,44}$/)
				expect(screen.getByRole('button', { name: /Waiting for Ask time…/i })).toBeDisabled()
				const stage = screen.getByLabelText('Live stage')
				expect(within(stage).getByText('Waiting for Ask time')).toBeInTheDocument()
				expect(screen.getByRole('button', { name: /Recent \(1\)/i })).toBeInTheDocument()
			})

			const createdAddr = getActiveQuestionAddress()
			failRemaining = 2
			resolveClockGate()

			for (let i = 0; i < 3; i++) {
				await advanceAndFlush(250)
			}

			await waitUntil(() => {
				const stage = screen.getByLabelText('Live Question stage')
				expect(within(stage).getByText('Pending')).toBeInTheDocument()
				expect(within(stage).getByRole('alert')).toHaveTextContent(
					'Question was created, but waiting for cluster clock to reach Ask time failed. Request the Attempt once Ask time arrives.',
				)
			})

			expect(window.location.pathname).toBe(`/q/${createdAddr}`)
			expect(screen.getByRole('button', { name: /Recent \(1\)/i })).toBeInTheDocument()

			const acc = world.svm.getAccount(createdAddr)
			expect(acc.exists).toBe(true)
			if (acc.exists) {
				const decoded = getQuestionDecoder().decode(acc.data)
				expect(decoded.attempts.__option).toBe('Some')
				if (decoded.attempts.__option === 'Some') {
					expect(decoded.attempts.value.requestNumber).toBe(0)
					expect(decoded.attempts.value.requestedAt.__option).toBe('None')
				}
			}
		} finally {
			resolveClockGate()
			globalThis.fetch = baseFetch
		}
	})

	it("clearing Recent Questions keeps each Question's creatorToken", async () => {
		await renderApp()

		fireEvent.click(screen.getByRole('button', { name: /Trusted attester/i }))
		fireEvent.click(screen.getByRole('button', { name: /Create Question/i }))
		await waitUntil(() => {
			expect(within(screen.getByLabelText('Live Question stage')).getByRole('button', { name: '0: Yes' })).toBeEnabled()
		})
		const q1 = getActiveQuestionAddress()

		fireEvent.click(within(screen.getByLabelText('Live Question stage')).getByRole('button', { name: /Ask another/i }))
		fireEvent.click(screen.getByRole('button', { name: /Create Question/i }))
		await waitUntil(() => {
			expect(within(screen.getByLabelText('Live Question stage')).getByRole('button', { name: '0: Yes' })).toBeEnabled()
		})
		const q2 = getActiveQuestionAddress()
		expect(q2).not.toBe(q1)
		expect(window.localStorage.getItem(`${CREATOR_TOKEN_KEY_PREFIX}${q1}`)).toBeTruthy()
		expect(window.localStorage.getItem(`${CREATOR_TOKEN_KEY_PREFIX}${q2}`)).toBeTruthy()

		fireEvent.click(screen.getByRole('button', { name: /Recent \(2\)/i }))
		const recentDialog = screen.getByRole('dialog', { name: /Recent Questions/i })
		fireEvent.click(within(recentDialog).getByRole('button', { name: 'Clear' }))
		expect(within(recentDialog).getByText('Questions you ask or open on this device will appear here.')).toBeInTheDocument()
		fireEvent.click(within(recentDialog).getByRole('button', { name: 'Close' }))
		expect(screen.getByRole('button', { name: 'Recent' })).toBeInTheDocument()

		expect(window.localStorage.getItem(`${CREATOR_TOKEN_KEY_PREFIX}${q1}`)).toBeTruthy()
		expect(window.localStorage.getItem(`${CREATOR_TOKEN_KEY_PREFIX}${q2}`)).toBeTruthy()

		window.history.pushState(null, '', `/q/${q1}`)
		window.dispatchEvent(new PopStateEvent('popstate'))

		await waitUntil(() => {
			const stage = screen.getByLabelText('Live Question stage')
			expect(within(stage).getByText(`Trusted attester · ${truncateAddress(q1)}`)).toBeInTheDocument()
			expect(within(stage).getByRole('button', { name: '0: Yes' })).toBeEnabled()
		})

		const stage = screen.getByLabelText('Live Question stage')
		fireEvent.click(within(stage).getByRole('button', { name: '0: Yes' }))
		await waitUntil(() => {
			expect(within(stage).getByText('Resolved · Final')).toBeInTheDocument()
		})
	})

	it('a Resolved Question retries incomplete transaction details, then stops polling', async () => {
		const qAddr = await world.createQuestionOnChain({
			id: 301n,
			presetId: 'world-cup-2026',
			route: { __kind: 'IndependentPanel', panel: null },
		})
		world.requestAttemptOnChain(qAddr)
		const reportMeta = world.simulateReport(qAddr, {
			__kind: 'AttemptResult',
			requestNumber: 1,
			picks: [
				{ __kind: 'Outcome', index: 0, confidence: 9100 },
				{ __kind: 'Outcome', index: 0, confidence: 8400 },
			],
		})
		const reportSig = getBase58Decoder().decode(reportMeta.signature())

		const baseFetch = globalThis.fetch
		let reportTxCalls = 0
		let totalRpcCalls = 0

		globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
			if (url.includes('/api/rpc') && typeof init?.body === 'string') {
				totalRpcCalls += 1
				const parsed = JSON.parse(init.body) as
					| { id?: unknown; method?: string; params?: unknown[] }
					| Array<{ id?: unknown; method?: string; params?: unknown[] }>
				const requests = Array.isArray(parsed) ? parsed : [parsed]
				const target = requests.find((item) => item.method === 'getTransaction' && item.params?.[0] === reportSig)
				if (target) {
					reportTxCalls += 1
					if (reportTxCalls === 1) {
						if (Array.isArray(parsed)) {
							const res = await baseFetch(input, init)
							const payload = (await res.json()) as Array<{ id?: unknown; result?: unknown }>
							return new Response(
								JSON.stringify(payload.map((entry) => (entry.id === target.id ? { jsonrpc: '2.0', id: entry.id, result: null } : entry))),
								{ status: 200, headers: { 'content-type': 'application/json' } },
							)
						}
						return new Response(JSON.stringify({ jsonrpc: '2.0', id: target.id, result: null }), {
							status: 200,
							headers: { 'content-type': 'application/json' },
						})
					}
				}
			}
			return baseFetch(input, init)
		}

		try {
			await renderApp()
			openQuestionViaRecent(qAddr)

			await waitUntil(() => {
				const stage = screen.getByLabelText('Live Question stage')
				expect(within(stage).getByText('Resolved · Final')).toBeInTheDocument()
			})

			const stage = screen.getByLabelText('Live Question stage')
			expect(reportTxCalls).toBe(1)
			expect(within(stage).queryByText('Attempt result posted')).not.toBeInTheDocument()

			await advanceAndFlush(2500)
			await waitUntil(() => {
				expect(reportTxCalls).toBe(2)
				expect(within(stage).getByText('91%')).toBeInTheDocument()
				expect(within(stage).getByText('Attempt result posted')).toBeInTheDocument()
			})

			const callsAfterComplete = totalRpcCalls
			await advanceAndFlush(5000)
			expect(totalRpcCalls).toBe(callsAfterComplete)
		} finally {
			globalThis.fetch = baseFetch
		}
	})

	it('Request Attempt stays enabled at the last Attempt request and the Question resolves as Void', async () => {
		const qAddr = await world.createQuestionOnChain({
			id: 401n,
			presetId: 'world-cup-2026',
			route: {
				__kind: 'IndependentPanel',
				panel: {
					members: 0b11,
					threshold: 2,
					minimumConfidence: 7000,
					attemptInterval: 60n,
				},
			},
		})
		for (let i = 1; i <= 9; i++) {
			world.requestAttemptOnChain(qAddr)
			world.simulateReport(qAddr, { __kind: 'UncountedRun', requestNumber: i })
		}
		world.requestAttemptOnChain(qAddr)
		world.simulateReport(qAddr, { __kind: 'SpecificationRejected', requestNumber: 10 })

		await renderApp()
		openQuestionViaRecent(qAddr)

		await waitUntil(() => {
			const stage = screen.getByLabelText('Live Question stage')
			expect(within(stage).getByText('Pending')).toBeInTheDocument()
			expect(within(stage).getByRole('button', { name: /Request Attempt/i })).toBeEnabled()
		})

		const stage = screen.getByLabelText('Live Question stage')
		expect(within(stage).queryByText(/Next Attempt can be requested in/i)).not.toBeInTheDocument()

		fireEvent.click(within(stage).getByRole('button', { name: /Request Attempt/i }))
		await waitUntil(() => {
			expect(within(stage).getByText('Resolved · Final')).toBeInTheDocument()
		})
		expect(within(stage).getByText(/Answer: Void/)).toBeInTheDocument()
		expect(within(stage).getByText(/decided by 10 Attempt requests used/)).toBeInTheDocument()
	})
})
