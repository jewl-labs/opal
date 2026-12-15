import { address as toSolanaAddress, isAddress, isSome } from '@solana/kit'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
	countSelectedSlots,
	getMajorityThreshold,
} from '../../workflow/answer-question/opal'
import { DEFAULT_MINIMUM_CONFIDENCE, QuestionState } from '../../workflow/answer-question/opal-client'
import type { Specification } from '../../workflow/answer-question/specification'
import { CustomizeDrawer } from './components/CustomizeDrawer'
import { LiveStage } from './components/LiveStage'
import { QuestionCard } from './components/QuestionCard'
import { RecentDrawer } from './components/RecentDrawer'
import { RouteSelector } from './components/RouteSelector'
import { TopBar } from './components/TopBar'
import {
	checkGateway,
	fetchHealth,
	type HealthResponse,
	sponsorAttest,
	sponsorCreateQuestion,
	sponsorFinalize,
	sponsorOverrule,
	sponsorRequestAttempt,
	sponsorVeto,
	sponsorVoidAfterDeadline,
	uploadSpec,
} from './lib/api'
import {
	clearRecentQuestions,
	loadCreatorToken,
	loadRecentQuestions,
	type RecentQuestionEntry,
	saveCreatorToken,
	saveRecentQuestion,
} from './lib/history'
import {
	fetchQuestionSnapshot,
	isQuestionPollingActive,
	type PolledQuestionSnapshot,
	type QuestionTxEntry,
	type ResolvedSpecificationState,
} from './lib/question-poller'
import { getTurnstileToken } from './lib/turnstile'
import {
	type CreationPhase,
	type CustomSpecificationDraft,
	DEFAULT_DEADLINE_SECONDS,
	type SigningMode,
	type StepConfigurationDraft,
} from './lib/types'
import {
	attestWithWallet,
	connectSolanaWallet,
	createQuestionWithWallet,
	disconnectSolanaWallet,
	finalizeWithWallet,
	overruleWithWallet,
	readWalletBalances,
	requestAttemptWithWallet,
	type StandardWallet,
	type StandardWalletAccount,
	subscribeAvailableSolanaWallets,
	subscribeWalletChanges,
	vetoWithWallet,
	voidAfterDeadlineWithWallet,
	waitForClusterTime,
	type WalletBalances,
} from './lib/wallet'
import { DEMO_DEFAULTS, type RouteInput } from './shared/opal'
import {
	draftToSpecification,
	PRESETS,
	type PresetId,
	type PresetsManifest,
	ROUTE_PRESETS,
	type RouteKind,
	validateAndSerializeSpecification,
} from './shared/presets'
import presetsManifestJson from './shared/presets-manifest.json'

const manifest = presetsManifestJson as PresetsManifest
const POLL_INTERVAL_MS = 2500
// Each poll that finds nothing changed waits 1.5 times longer, up to this.
const POLL_MAX_INTERVAL_MS = 30_000
const GATEWAY_POLL_MS = 3000
const GATEWAY_POLL_TIMEOUT_MS = 180_000

const parseAddressFromPathname = (pathname: string): string | null => {
	const match = /^\/q\/([1-9A-HJ-NP-Za-km-z]{32,44})\/?$/.exec(pathname)
	if (!match) return null
	return isAddress(match[1]) ? match[1] : null
}

const createDefaultStepConfig = (): StepConfigurationDraft => ({
	panelMembersMask: null,
	threshold: null,
	minimumConfidence: DEFAULT_MINIMUM_CONFIDENCE,
	attemptIntervalSeconds: Number(DEMO_DEFAULTS.attemptInterval),
	reviewWindowSeconds: Number(DEMO_DEFAULTS.reviewWindow),
	reviewerCanOverrule: DEMO_DEFAULTS.reviewerCanOverrule,
	reviewerAddress: '',
	attesterAddress: '',
	deadlineOffsetSeconds: DEFAULT_DEADLINE_SECONDS,
})

const createDefaultCustomDraft = (): CustomSpecificationDraft => ({
	title: 'Did BTC close above $100,000 USD on Coinbase on 1 January 2026?',
	outcomes: [{ name: 'Yes' }, { name: 'No' }],
	rules:
		'Resolves Yes if the BTC-USD daily candle close on Coinbase Exchange for 2026-01-01 UTC was strictly greater than 100,000.00 USD. Resolves No otherwise.',
})

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export function App() {
	const [health, setHealth] = useState<HealthResponse | null>(null)
	const [healthError, setHealthError] = useState<string | null>(null)

	const [routeKind, setRouteKind] = useState<RouteKind>('IndependentPanel')
	const [selectedPreset, setSelectedPreset] = useState<PresetId | 'custom'>(
		ROUTE_PRESETS.IndependentPanel.defaultPresetId,
	)
	const [customDraft, setCustomDraft] = useState<CustomSpecificationDraft>(createDefaultCustomDraft)
	const [stepConfig, setStepConfig] = useState<StepConfigurationDraft>(createDefaultStepConfig)

	const [signingMode, setSigningMode] = useState<SigningMode>('sponsored')
	const [wallets, setWallets] = useState<Array<StandardWallet>>([])
	const [selectedWalletName, setSelectedWalletName] = useState<string | null>(null)
	const [connectedWallet, setConnectedWallet] = useState<StandardWallet | null>(null)
	const [connectedAccount, setConnectedAccount] = useState<StandardWalletAccount | null>(null)
	const [walletBalances, setWalletBalances] = useState<WalletBalances | null>(null)
	const [walletBusy, setWalletBusy] = useState(false)
	const [walletError, setWalletError] = useState<string | null>(null)

	const [customizeOpen, setCustomizeOpen] = useState(false)
	const [recentOpen, setRecentOpen] = useState(false)
	const [recentQuestions, setRecentQuestions] = useState<Array<RecentQuestionEntry>>(() =>
		loadRecentQuestions(),
	)
	const [creatorTokens, setCreatorTokens] = useState<Record<string, string>>({})

	const [activeAddress, setActiveAddress] = useState<string | null>(() =>
		parseAddressFromPathname(window.location.pathname),
	)
	const [creationPhase, setCreationPhase] = useState<CreationPhase>('idle')
	const [creationIsCustom, setCreationIsCustom] = useState(false)
	const [submitError, setSubmitError] = useState<string | null>(null)

	const [snapshot, setSnapshot] = useState<PolledQuestionSnapshot | null>(null)
	const [snapshotFetchedAt, setSnapshotFetchedAt] = useState<number>(() => Date.now())
	const [loadError, setLoadError] = useState<string | null>(null)
	const [actionBusy, setActionBusy] = useState<string | null>(null)
	const [actionError, setActionError] = useState<string | null>(null)

	const txCacheRef = useRef<Map<string, QuestionTxEntry>>(new Map())
	const specCacheRef = useRef<ResolvedSpecificationState | null>(null)
	const pollGenerationRef = useRef(0)
	const pollRequestSeqRef = useRef(0)
	const latestSnapshotRef = useRef<PolledQuestionSnapshot | null>(null)
	const resetPollBackoffRef = useRef<() => void>(() => {})
	const balanceGenerationRef = useRef(0)
	const activeAccountAddressRef = useRef<string | null>(null)
	const savedRecentForAddressRef = useRef<string | null>(null)
	const actionSeqRef = useRef(0)
	const healthFeeMintRef = useRef<ReturnType<typeof toSolanaAddress> | undefined>(undefined)
	healthFeeMintRef.current = health?.feeMint ? toSolanaAddress(health.feeMint) : undefined

	const navigateTo = useCallback((path: string) => {
		if (window.location.pathname !== path) {
			window.history.pushState(null, '', path)
		}
		setActiveAddress(parseAddressFromPathname(path))
		setSubmitError(null)
		setActionError(null)
	}, [])

	useEffect(() => {
		const onPopState = () => {
			setActiveAddress(parseAddressFromPathname(window.location.pathname))
			setSubmitError(null)
			setActionError(null)
		}
		window.addEventListener('popstate', onPopState)
		return () => window.removeEventListener('popstate', onPopState)
	}, [])

	useEffect(() => {
		let cancelled = false
		fetchHealth()
			.then((data) => {
				if (cancelled) return
				setHealth(data)
				setHealthError(null)
			})
			.catch((thrown) => {
				if (cancelled) return
				setHealthError(thrown instanceof Error ? thrown.message : 'Unable to reach Demo API')
			})
		return () => {
			cancelled = true
		}
	}, [])

	useEffect(() => {
		return subscribeAvailableSolanaWallets((list) => {
			setWallets(list)
			setSelectedWalletName((prev) => (prev && list.some((w) => w.name === prev) ? prev : list[0]?.name ?? null))
		})
	}, [])

	const setActiveWalletAccount = useCallback((next: StandardWalletAccount | null) => {
		const nextAddress = next?.address ?? null
		const prevAddress = activeAccountAddressRef.current
		activeAccountAddressRef.current = nextAddress
		balanceGenerationRef.current++
		if (next === null || prevAddress !== nextAddress) {
			setWalletBalances(null)
		}
		setConnectedAccount(next)
	}, [])

	const refreshBalances = useCallback(async (addr: string) => {
		if (!addr || activeAccountAddressRef.current !== addr) return
		const generation = ++balanceGenerationRef.current
		try {
			const balances = await readWalletBalances(toSolanaAddress(addr), healthFeeMintRef.current)
			if (generation !== balanceGenerationRef.current) return
			if (activeAccountAddressRef.current !== addr) return
			setWalletBalances(balances)
		} catch {
			// Ignore transient balance read error.
		}
	}, [])

	useEffect(() => {
		if (!connectedWallet) return
		return subscribeWalletChanges(connectedWallet, (accounts) => {
			if (accounts.length === 0) {
				setActiveWalletAccount(null)
				setConnectedWallet(null)
				return
			}
			setActiveWalletAccount(accounts[0])
			void refreshBalances(accounts[0].address)
		})
	}, [connectedWallet, refreshBalances, setActiveWalletAccount])

	const handleConnectWallet = async (wallet?: StandardWallet) => {
		if (!wallet) return
		setWalletBusy(true)
		setWalletError(null)
		try {
			const accounts = await connectSolanaWallet(wallet)
			if (accounts.length === 0) {
				throw new Error(`No devnet account authorized in ${wallet.name}`)
			}
			setConnectedWallet(wallet)
			setActiveWalletAccount(accounts[0])
			await refreshBalances(accounts[0].address)
		} catch (thrown) {
			setWalletError(thrown instanceof Error ? thrown.message : 'Failed to connect wallet')
		} finally {
			setWalletBusy(false)
		}
	}

	const handleDisconnectWallet = async () => {
		if (connectedWallet) {
			try {
				await disconnectSolanaWallet(connectedWallet)
			} catch {
				// Ignore disconnect cleanup error.
			}
		}
		setConnectedWallet(null)
		setActiveWalletAccount(null)
		setWalletError(null)
	}

	const pollOnce = useCallback(
		async (questionAddr: string, generation: number): Promise<PolledQuestionSnapshot | 'superseded' | null> => {
			const requestSeq = ++pollRequestSeqRef.current
			try {
				const next = await fetchQuestionSnapshot(
					questionAddr,
					txCacheRef.current,
					specCacheRef.current,
				)
				if (generation !== pollGenerationRef.current) return null
				if (requestSeq !== pollRequestSeqRef.current) return 'superseded'
				if (next.spec && next.spec.status === 'ready') {
					specCacheRef.current = next.spec
				}
				latestSnapshotRef.current = next
				setSnapshot(next)
				setSnapshotFetchedAt(next.clusterTimeObservedAt)
				if (!next.question) {
					setLoadError(`No Opal Question account exists at ${questionAddr} on Solana devnet.`)
				} else {
					setLoadError(null)
					if (next.spec?.status === 'ready' && savedRecentForAddressRef.current !== questionAddr) {
						savedRecentForAddressRef.current = questionAddr
						setRecentQuestions(
							saveRecentQuestion({
								address: questionAddr,
								title: next.spec.specification.title,
								routeKind: next.question.route.__kind,
								createdAt: Date.now(),
							}),
						)
					}
				}
				return next
			} catch (thrown) {
				if (generation !== pollGenerationRef.current) return null
				if (requestSeq !== pollRequestSeqRef.current) return 'superseded'
				setLoadError(thrown instanceof Error ? thrown.message : 'Failed to read Question from devnet')
				return null
			}
		},
		[],
	)

	useEffect(() => {
		const generation = ++pollGenerationRef.current
		latestSnapshotRef.current = null
		pollRequestSeqRef.current++
		savedRecentForAddressRef.current = null
		actionSeqRef.current++
		setActionBusy(null)
		txCacheRef.current = new Map()
		specCacheRef.current = null
		setSnapshot(null)
		setLoadError(null)
		if (!activeAddress) return

		let cancelled = false
		let timerId: number | undefined
		let resolvedDetailRetries = 0
		const MAX_RESOLVED_DETAIL_RETRIES = 4
		let lastChangeKey: string | null = null
		let unchangedPolls = 0
		// A hidden tab stops polling, and polls again as soon as it is shown.
		let pausedWhileHidden = false

		const schedule = () => {
			if (timerId !== undefined) window.clearTimeout(timerId)
			const delay = Math.min(POLL_MAX_INTERVAL_MS, POLL_INTERVAL_MS * 1.5 ** unchangedPolls)
			timerId = window.setTimeout(() => {
				timerId = undefined
				if (document.hidden) {
					pausedWhileHidden = true
					return
				}
				void run()
			}, delay)
		}

		const run = async () => {
			if (cancelled || generation !== pollGenerationRef.current) return
			const result = await pollOnce(activeAddress, generation)
			if (cancelled || generation !== pollGenerationRef.current) return
			const effective = result === 'superseded' ? latestSnapshotRef.current : result
			const question = effective?.question ?? null
			// A Review window can be seconds long and closes by the clock alone, so a Reviewed panel
			// Question keeps the full pace until its Answer is final, or the Reviewer could miss it.
			const reviewWindowAhead =
				question?.route.__kind === 'ReviewedPanel' &&
				(question.state === QuestionState.Pending ||
					(question.state === QuestionState.Answered &&
						isSome(question.finalAt) &&
						Number(question.finalAt.value) > (effective?.clusterTime ?? 0)))
			const changeKey = [
				question?.state ?? 'missing',
				...(effective?.transactions ?? []).map((transaction) => transaction.signature),
			].join(':')
			unchangedPolls = reviewWindowAhead || changeKey !== lastChangeKey ? 0 : unchangedPolls + 1
			lastChangeKey = changeKey
			if (isQuestionPollingActive(question)) {
				resolvedDetailRetries = 0
				schedule()
			} else if (
				effective?.hasIncompleteTransactions &&
				resolvedDetailRetries < MAX_RESOLVED_DETAIL_RETRIES
			) {
				resolvedDetailRetries += 1
				schedule()
			}
		}

		// A shown tab polls at once, whether its poll was paused or only waiting on a timer.
		const onVisibilityChange = () => {
			if (document.hidden || (!pausedWhileHidden && timerId === undefined)) return
			pausedWhileHidden = false
			if (timerId !== undefined) window.clearTimeout(timerId)
			timerId = undefined
			unchangedPolls = 0
			void run()
		}
		document.addEventListener('visibilitychange', onVisibilityChange)

		resetPollBackoffRef.current = () => {
			unchangedPolls = 0
			if (timerId !== undefined) schedule()
		}

		void run()

		return () => {
			cancelled = true
			pollGenerationRef.current++
			pollRequestSeqRef.current++
			resetPollBackoffRef.current = () => {}
			document.removeEventListener('visibilitychange', onVisibilityChange)
			if (timerId !== undefined) window.clearTimeout(timerId)
		}
	}, [activeAddress, pollOnce])

	const handleSelectRoute = (nextRoute: RouteKind) => {
		setRouteKind(nextRoute)
		setSubmitError(null)
		if (selectedPreset !== 'custom') {
			setSelectedPreset(ROUTE_PRESETS[nextRoute].defaultPresetId)
		}
	}

	const handleClonePresetToCustom = () => {
		if (selectedPreset === 'custom') return
		const spec = PRESETS[selectedPreset].specification
		setCustomDraft({
			title: spec.title,
			outcomes: spec.outcomes.map((o) => ({ name: o.name, description: o.description })),
			rules: spec.rules,
		})
		setSelectedPreset('custom')
	}

	const buildRouteInput = (): RouteInput => {
		const rawMask = stepConfig.panelMembersMask ?? health?.defaultPanelMembers ?? null
		const panelConfig = (() => {
			if (rawMask !== null && (rawMask >>> 0) > 0) {
				const membersMask = rawMask >>> 0
				const memberCount = Math.max(1, countSelectedSlots(membersMask))
				const minThreshold = getMajorityThreshold(memberCount)
				const threshold = Math.min(memberCount, Math.max(minThreshold, stepConfig.threshold ?? minThreshold))
				return {
					attemptInterval: Math.trunc(stepConfig.attemptIntervalSeconds),
					minimumConfidence: Math.trunc(stepConfig.minimumConfidence),
					members: membersMask,
					threshold,
				}
			}
			return {
				attemptInterval: Math.trunc(stepConfig.attemptIntervalSeconds),
				minimumConfidence: Math.trunc(stepConfig.minimumConfidence),
				members: null,
				threshold: null,
			}
		})()

		const defaultActor =
			signingMode === 'sponsored'
				? health?.sponsor.address ?? ''
				: connectedAccount?.address ?? ''

		if (routeKind === 'IndependentPanel') {
			return { kind: 'IndependentPanel', panel: panelConfig }
		}
		if (routeKind === 'ReviewedPanel') {
			const reviewerRaw = stepConfig.reviewerAddress.trim() || defaultActor
			if (!isAddress(reviewerRaw)) {
				throw new Error('Reviewer must be a valid Solana address')
			}
			return {
				kind: 'ReviewedPanel',
				panel: panelConfig,
				reviewer: toSolanaAddress(reviewerRaw),
				reviewerCanOverrule: stepConfig.reviewerCanOverrule,
				reviewWindow: Math.trunc(stepConfig.reviewWindowSeconds),
			}
		}
		const attesterRaw = stepConfig.attesterAddress.trim() || defaultActor
		if (!isAddress(attesterRaw)) {
			throw new Error('Attester must be a valid Solana address')
		}
		return {
			kind: 'TrustedAttester',
			attester: toSolanaAddress(attesterRaw),
		}
	}

	const uploadAndAwaitGateway = async (spec: Specification) => {
		setCreationPhase('uploading')
		const uploadTurnstile = await getTurnstileToken(health?.turnstileSiteKey)
		const uploaded = await uploadSpec(spec, uploadTurnstile)

		setCreationPhase('waiting-gateway')
		const deadline = Date.now() + GATEWAY_POLL_TIMEOUT_MS
		while (Date.now() < deadline) {
			const status = await checkGateway(uploaded.arweaveTxId, {
				length: uploaded.length,
				sha256Hex: uploaded.sha256Hex,
			})
			if (status.available) {
				return uploaded
			}
			await sleep(GATEWAY_POLL_MS)
		}
		throw new Error(
			`Specification uploaded (${uploaded.arweaveTxId}), but Arweave gateways have not started serving it yet. Try again shortly.`,
		)
	}

	const handleCreateQuestion = async () => {
		setSubmitError(null)
		setActionError(null)

		const spec: Specification =
			selectedPreset === 'custom'
				? draftToSpecification(customDraft)
				: PRESETS[selectedPreset].specification

		const manifestEntry = selectedPreset !== 'custom' ? manifest[selectedPreset] : null
		const needsUpload = !manifestEntry || !manifestEntry.arweaveTxId
		setCreationIsCustom(needsUpload)

		try {
			if (signingMode === 'wallet' && (!connectedWallet || !connectedAccount)) {
				throw new Error('Connect a Solana devnet wallet first')
			}
			const route = buildRouteInput()

			let specRef: { arweaveTxId: string; length: number; sha256Hex: string }
			if (!needsUpload && manifestEntry?.arweaveTxId) {
				specRef = {
					arweaveTxId: manifestEntry.arweaveTxId,
					length: manifestEntry.length,
					sha256Hex: manifestEntry.sha256Hex,
				}
			} else {
				const validation = validateAndSerializeSpecification(spec)
				if (!validation.success) {
					throw new Error(validation.error)
				}
				specRef = await uploadAndAwaitGateway(validation.specification)
			}

			setCreationPhase('creating')
			const deadlineOffsetSeconds = Math.trunc(stepConfig.deadlineOffsetSeconds)
			let createdQuestionAddress: string
			let createdReady = true
			let createdConfirmed = true
			let createdAskTime: bigint

			if (signingMode === 'sponsored') {
				const turnstileToken = await getTurnstileToken(health?.turnstileSiteKey)
				const created = await sponsorCreateQuestion({
					specification: specRef,
					outcomeCount: spec.outcomes.length,
					deadlineOffsetSeconds,
					route,
					turnstileToken,
				})
				createdQuestionAddress = created.question
				createdConfirmed = created.confirmed
				createdReady = created.ready
				createdAskTime = BigInt(created.askTime)
				saveCreatorToken(created.question, created.creatorToken)
				setCreatorTokens((prev) => ({ ...prev, [created.question]: created.creatorToken }))
			} else {
				if (!connectedWallet || !connectedAccount) {
					throw new Error('Connect a Solana devnet wallet first')
				}
				const created = await createQuestionWithWallet(connectedWallet, connectedAccount, {
					specification: specRef,
					outcomeCount: spec.outcomes.length,
					deadlineOffsetSeconds: BigInt(deadlineOffsetSeconds),
					route,
				})
				createdQuestionAddress = created.question
				createdReady = false
				createdAskTime = BigInt(created.askTime)
			}

			setRecentQuestions(
				saveRecentQuestion({
					address: createdQuestionAddress,
					title: spec.title,
					routeKind,
					createdAt: Date.now(),
				}),
			)
			navigateTo(`/q/${createdQuestionAddress}`)

			if (!createdConfirmed) {
				setActionError(
					'The creation transaction was sent but has not confirmed yet. This page shows the Question once it lands; then request its first Attempt.',
				)
			} else if (routeKind !== 'TrustedAttester') {
				let askTimeReady = createdReady
				if (!askTimeReady) {
					setCreationPhase('waiting-ask-time')
					try {
						await waitForClusterTime(createdAskTime)
						askTimeReady = true
					} catch {
						if (window.location.pathname === `/q/${createdQuestionAddress}`) {
							setActionError(
								'Question was created, but waiting for cluster clock to reach Ask time failed. Request the Attempt once Ask time arrives.',
							)
						}
					}
				}
				if (askTimeReady) {
					setCreationPhase('requesting-attempt')
					try {
						if (signingMode === 'sponsored') {
							const attemptTurnstile = await getTurnstileToken(health?.turnstileSiteKey)
							await sponsorRequestAttempt(createdQuestionAddress, attemptTurnstile)
						} else if (connectedWallet && connectedAccount) {
							await requestAttemptWithWallet(connectedWallet, connectedAccount, createdQuestionAddress)
						}
					} catch (attemptErr) {
						if (window.location.pathname === `/q/${createdQuestionAddress}`) {
							setActionError(
								attemptErr instanceof Error
									? attemptErr.message
									: 'Question was created, but requesting the first Attempt failed.',
							)
						}
					}
				}
			}

			if (window.location.pathname === `/q/${createdQuestionAddress}`) {
				await pollOnce(createdQuestionAddress, pollGenerationRef.current)
				resetPollBackoffRef.current()
			}
			if (signingMode === 'wallet' && connectedAccount) {
				await refreshBalances(connectedAccount.address)
			}
		} catch (thrown) {
			setSubmitError(thrown instanceof Error ? thrown.message : 'Failed to create Question')
		} finally {
			setCreationPhase('idle')
		}
	}

	const runStageAction = async (key: string, fn: () => Promise<unknown>) => {
		if (!activeAddress) return
		const targetAddress = activeAddress
		const generation = pollGenerationRef.current
		const actionSeq = ++actionSeqRef.current
		setActionBusy(key)
		setActionError(null)
		try {
			await fn()
			await pollOnce(targetAddress, generation)
			resetPollBackoffRef.current()
			if (signingMode === 'wallet' && connectedAccount) {
				await refreshBalances(connectedAccount.address)
			}
		} catch (thrown) {
			if (generation === pollGenerationRef.current) {
				setActionError(thrown instanceof Error ? thrown.message : 'Action failed')
			}
		} finally {
			if (actionSeq === actionSeqRef.current) {
				setActionBusy(null)
			}
		}
	}

	const requireWalletSigner = () => {
		if (!connectedWallet || !connectedAccount) {
			throw new Error('Connect a Solana devnet wallet to sign this action')
		}
		return { wallet: connectedWallet, account: connectedAccount }
	}

	const requireCreatorToken = (questionAddr: string): string => {
		const token = creatorTokens[questionAddr] ?? loadCreatorToken(questionAddr)
		if (!token) {
			throw new Error(
				'Creator session token for this sponsored Question is not on this device. Switch to Use my wallet with the named wallet to act.',
			)
		}
		return token
	}

	const activeCreatorToken = activeAddress
		? (creatorTokens[activeAddress] ?? loadCreatorToken(activeAddress))
		: null

	const defaultSignerAddress =
		signingMode === 'sponsored' ? health?.sponsor.address ?? null : connectedAccount?.address ?? null

	return (
		<>
			<div className="app-shell" inert={customizeOpen || recentOpen || undefined}>
				<TopBar
				health={health}
				healthError={healthError}
				routeKind={routeKind}
				signingMode={signingMode}
				onChangeSigningMode={setSigningMode}
				wallets={wallets}
				selectedWalletName={selectedWalletName}
				onSelectWalletName={setSelectedWalletName}
				connectedAccount={connectedAccount}
				walletBalances={walletBalances}
				walletBusy={walletBusy}
				walletError={walletError}
				onConnectWallet={handleConnectWallet}
				onDisconnectWallet={handleDisconnectWallet}
				recentCount={recentQuestions.length}
				onOpenRecent={() => setRecentOpen(true)}
				onNavigateHome={() => navigateTo('/')}
			/>

			<main className="workbench">
				<div className="left-pane">
					<div className="workbench-header">
						<h1>Programmable resolution on Solana</h1>
						<p>
							Pick a Route, ask a preset or custom Question on devnet, and watch the Panel, Review, and Attest Steps resolve onchain.
						</p>
					</div>

					<RouteSelector
						routeKind={routeKind}
						health={health}
						onSelectRoute={handleSelectRoute}
					/>

					<QuestionCard
						routeKind={routeKind}
						health={health}
						selectedPreset={selectedPreset}
						onSelectPreset={(preset) => {
							setSelectedPreset(preset)
							setSubmitError(null)
						}}
						customDraft={customDraft}
						stepConfig={stepConfig}
						signingMode={signingMode}
						connectedWalletAddress={connectedAccount?.address ?? null}
						onSwitchToWalletMode={() => setSigningMode('wallet')}
						onOpenCustomize={() => setCustomizeOpen(true)}
						onSubmit={handleCreateQuestion}
						isBusy={creationPhase !== 'idle'}
						creationPhase={creationPhase}
						submitError={submitError}
					/>
				</div>

				<LiveStage
					routeKind={routeKind}
					reviewWindowSeconds={stepConfig.reviewWindowSeconds}
					creationPhase={creationPhase}
					creationIsCustom={creationIsCustom}
					activeAddress={activeAddress}
					snapshot={snapshot}
					snapshotFetchedAt={snapshot?.clusterTimeObservedAt ?? snapshotFetchedAt}
					loadError={loadError}
					health={health}
					signingMode={signingMode}
					connectedWalletAddress={connectedAccount?.address ?? null}
					hasCreatorToken={Boolean(activeCreatorToken)}
					actionBusy={actionBusy}
					actionError={actionError}
					onAskAnother={() => navigateTo('/')}
					onRequestAttempt={() =>
						runStageAction('attempt', async () => {
							if (!activeAddress) return
							if (signingMode === 'sponsored') {
								const token = await getTurnstileToken(health?.turnstileSiteKey)
								await sponsorRequestAttempt(activeAddress, token)
							} else {
								const { wallet, account } = requireWalletSigner()
								await requestAttemptWithWallet(wallet, account, activeAddress)
							}
						})
					}
					onVeto={() =>
						runStageAction('veto', async () => {
							if (!activeAddress) return
							if (signingMode === 'sponsored') {
								const creatorToken = requireCreatorToken(activeAddress)
								const turnstileToken = await getTurnstileToken(health?.turnstileSiteKey)
								await sponsorVeto(activeAddress, { creatorToken, turnstileToken })
							} else {
								const { wallet, account } = requireWalletSigner()
								await vetoWithWallet(wallet, account, activeAddress)
							}
						})
					}
					onOverrule={(outcomeIndex) =>
						runStageAction(`overrule-${outcomeIndex}`, async () => {
							if (!activeAddress) return
							if (signingMode === 'sponsored') {
								const creatorToken = requireCreatorToken(activeAddress)
								const turnstileToken = await getTurnstileToken(health?.turnstileSiteKey)
								await sponsorOverrule(activeAddress, outcomeIndex, { creatorToken, turnstileToken })
							} else {
								const { wallet, account } = requireWalletSigner()
								await overruleWithWallet(wallet, account, activeAddress, outcomeIndex)
							}
						})
					}
					onAttest={(answer) =>
						runStageAction(
							answer.kind === 'Void' ? 'attest-void' : `attest-${answer.index}`,
							async () => {
								if (!activeAddress) return
								if (signingMode === 'sponsored') {
									const creatorToken = requireCreatorToken(activeAddress)
									const turnstileToken = await getTurnstileToken(health?.turnstileSiteKey)
									await sponsorAttest(activeAddress, answer, { creatorToken, turnstileToken })
								} else {
									const { wallet, account } = requireWalletSigner()
									await attestWithWallet(wallet, account, activeAddress, answer)
								}
							},
						)
					}
					onFinalize={() =>
						runStageAction('finalize', async () => {
							if (!activeAddress) return
							if (signingMode === 'sponsored') {
								const turnstileToken = await getTurnstileToken(health?.turnstileSiteKey)
								await sponsorFinalize(activeAddress, turnstileToken)
							} else {
								const { wallet, account } = requireWalletSigner()
								await finalizeWithWallet(wallet, account, activeAddress)
							}
						})
					}
					onVoidAfterDeadline={() =>
						runStageAction('void-deadline', async () => {
							if (!activeAddress) return
							if (signingMode === 'sponsored') {
								const turnstileToken = await getTurnstileToken(health?.turnstileSiteKey)
								await sponsorVoidAfterDeadline(activeAddress, turnstileToken)
							} else {
								const { wallet, account } = requireWalletSigner()
								await voidAfterDeadlineWithWallet(wallet, account, activeAddress)
							}
						})
					}
				/>
			</main>
			</div>

			<CustomizeDrawer
				open={customizeOpen}
				onClose={() => setCustomizeOpen(false)}
				routeKind={routeKind}
				health={health}
				selectedPreset={selectedPreset}
				onClonePresetToCustom={handleClonePresetToCustom}
				customDraft={customDraft}
				onChangeCustomDraft={setCustomDraft}
				stepConfig={stepConfig}
				onChangeStepConfig={setStepConfig}
				defaultSignerAddress={defaultSignerAddress}
				onResetDefaults={() => setStepConfig(createDefaultStepConfig())}
			/>

			<RecentDrawer
				open={recentOpen}
				onClose={() => setRecentOpen(false)}
				entries={recentQuestions}
				onOpenQuestion={(addr) => navigateTo(`/q/${addr}`)}
				onClearHistory={() => {
					clearRecentQuestions()
					setRecentQuestions([])
				}}
			/>
		</>
	)
}
