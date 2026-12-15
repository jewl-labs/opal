import { isSome } from '@solana/kit'
import { useEffect, useState } from 'react'
import { isSlotSelected } from '../../../workflow/answer-question/opal'
import {
	Decider,
	MAX_ATTEMPT_REQUESTS,
	MAX_COUNTED_ATTEMPTS,
	type Question,
	QuestionState,
	RENEWAL_DELAY,
} from '../../../workflow/answer-question/opal-client'
import type { HealthResponse } from '../lib/api'
import {
	formatQuestionForDisplay,
	type PolledQuestionSnapshot,
} from '../lib/question-poller'
import {
	type CreationPhase,
	ROUTE_LABELS,
	type SigningMode,
	truncateAddress,
} from '../lib/types'
import {
	arweaveRawUrl,
	type DecodedOpalEvent,
	encodeArweaveTxId,
	explorerAddressUrl,
	explorerTxUrl,
	formatConfidenceBps,
} from '../shared/opal'
import type { RouteKind } from '../shared/presets'
import { StrokeIcon } from './StrokeIcon'

type LiveStageProps = {
	routeKind: RouteKind
	reviewWindowSeconds: number
	creationPhase: CreationPhase
	creationIsCustom: boolean
	activeAddress: string | null
	snapshot: PolledQuestionSnapshot | null
	snapshotFetchedAt: number
	loadError: string | null
	health: HealthResponse | null
	signingMode: SigningMode
	connectedWalletAddress: string | null
	hasCreatorToken: boolean
	actionBusy: string | null
	actionError: string | null
	onAskAnother: () => void
	onRequestAttempt: () => void
	onVeto: () => void
	onOverrule: (outcomeIndex: number) => void
	onAttest: (answer: { kind: 'Outcome'; index: number } | { kind: 'Void' }) => void
	onFinalize: () => void
	onVoidAfterDeadline: () => void
}

const DECIDER_LABELS: Record<Decider, string> = {
	[Decider.Panel]: 'Panel',
	[Decider.Reviewer]: 'Reviewer',
	[Decider.AttemptsExceeded]: `${MAX_COUNTED_ATTEMPTS} Attempts without Answer`,
	[Decider.DeadlineExceeded]: 'Deadline passed',
	[Decider.Attester]: 'Attester',
	[Decider.RequestsExceeded]: `${MAX_ATTEMPT_REQUESTS} Attempt requests used`,
}

const formatSeconds = (totalSeconds: number): string => {
	const s = Math.max(0, Math.ceil(totalSeconds))
	if (s < 60) return `${s}s`
	const mins = Math.floor(s / 60)
	const rem = s % 60
	return rem === 0 ? `${mins}m` : `${mins}m ${rem}s`
}

const getSelectedSlots = (mask: number): Array<number> => {
	const slots: Array<number> = []
	for (let slot = 0; slot < 32; slot++) {
		if (isSlotSelected(mask, slot)) slots.push(slot)
	}
	return slots
}

export function LiveStage({
	routeKind,
	reviewWindowSeconds,
	creationPhase,
	creationIsCustom,
	activeAddress,
	snapshot,
	snapshotFetchedAt,
	loadError,
	health,
	signingMode,
	connectedWalletAddress,
	hasCreatorToken,
	actionBusy,
	actionError,
	onAskAnother,
	onRequestAttempt,
	onVeto,
	onOverrule,
	onAttest,
	onFinalize,
	onVoidAfterDeadline,
}: LiveStageProps) {
	const [copiedShare, setCopiedShare] = useState(false)
	const [nowTickMs, setNowTickMs] = useState(() => Date.now())

	const question: Question | null = snapshot?.question ?? null

	const needsSmoothClock =
		question !== null &&
		(question.state === QuestionState.Pending || question.state === QuestionState.Answered)

	useEffect(() => {
		if (!needsSmoothClock) return
		const interval = window.setInterval(() => setNowTickMs(Date.now()), 250)
		return () => window.clearInterval(interval)
	}, [needsSmoothClock])

	const liveClusterTime =
		snapshot !== null
			? snapshot.clusterTime + Math.max(0, (nowTickMs - snapshotFetchedAt) / 1000)
			: 0

	const panelRunning = (() => {
		if (creationPhase === 'requesting-attempt') return true
		if (!question) return false
		if (question.state !== QuestionState.Pending) return false
		if (!isSome(question.attempts)) return false
		return isSome(question.attempts.value.requestedAt)
	})()

	const copyShareLink = async () => {
		if (!activeAddress) return
		const url = `${window.location.origin}/q/${activeAddress}`
		try {
			await navigator.clipboard.writeText(url)
			setCopiedShare(true)
			window.setTimeout(() => setCopiedShare(false), 1800)
		} catch {
			// Ignore clipboard failures in restricted browsers.
		}
	}

	// ── 1. Creating progress view ──────────────────────────────────────────
	if (creationPhase !== 'idle') {
		const showWaitingAskTime =
			creationPhase === 'waiting-ask-time' ||
			(routeKind !== 'TrustedAttester' && signingMode === 'wallet')

		const steps: Array<{ id: CreationPhase; label: string }> = [
			...(creationIsCustom
				? [
						{ id: 'uploading' as const, label: 'Saving Question permanently' },
						{ id: 'waiting-gateway' as const, label: 'Confirming readability' },
					]
				: []),
			{ id: 'creating' as const, label: 'Creating on Solana' },
			...(showWaitingAskTime
				? [{ id: 'waiting-ask-time' as const, label: 'Waiting for Ask time' }]
				: []),
			...(routeKind !== 'TrustedAttester'
				? [{ id: 'requesting-attempt' as const, label: 'Requesting first Attempt' }]
				: []),
		]

		const currentIndex = steps.findIndex((step) => step.id === creationPhase)

		return (
			<section className="ink-surface" data-running={panelRunning ? 'true' : 'false'} aria-label="Live stage">
				<div className="stage-header">
					<div>
						<div className="stage-eyebrow">Creating Question</div>
						<h2 className="stage-title">{ROUTE_LABELS[routeKind]}</h2>
					</div>
					<span className="status-badge pending">In progress</span>
				</div>

				<div className="timeline">
					{steps.map((step, index) => {
						const status =
							index < currentIndex ? 'done' : index === currentIndex ? 'active' : 'upcoming'
						return (
							<div key={step.id} className="timeline-step" data-status={status}>
								<span className="step-marker">
									{status === 'done' ? (
										<StrokeIcon name="tick" size={13} />
									) : status === 'active' ? (
										<span className="spinner" aria-hidden="true" />
									) : null}
								</span>
								<span>{step.label}</span>
								<span className="step-meta">
									{status === 'done' ? 'Done' : status === 'active' ? 'Running' : ''}
								</span>
							</div>
						)
					})}
				</div>
			</section>
		)
	}

	// ── 2. Idle preview when no active Question ────────────────────────────
	if (!activeAddress) {
		const stepsForIdle =
			routeKind === 'IndependentPanel'
				? ['Panel', 'Final']
				: routeKind === 'ReviewedPanel'
					? ['Panel', `${formatSeconds(reviewWindowSeconds)} Review`, 'Final']
					: ['Attest', 'Final']

		return (
			<section className="ink-surface" data-running="false" aria-label="Live stage preview">
				<div className="stage-header">
					<div>
						<div className="stage-eyebrow">Live Stage · {ROUTE_LABELS[routeKind]}</div>
						<h2 className="stage-title">Ready to run on Solana devnet</h2>
					</div>
					<span className="status-badge">Preview</span>
				</div>

				<div className="idle-flow">
					<div className="flow-steps" aria-label="Route Steps">
						{stepsForIdle.map((stepLabel, idx) => (
							<span key={stepLabel} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem' }}>
								{idx > 0 && (
									<span className="flow-arrow" aria-hidden="true">
										<StrokeIcon name="right-arrow" size={16} />
									</span>
								)}
								<span className="flow-step-pill">{stepLabel}</span>
							</span>
						))}
					</div>

					<div className="idle-notes">
						{routeKind === 'IndependentPanel' && (
							<p>
								Clicking <strong>Ask Question</strong> creates the Question onchain and opens the first Attempt request. Each selected Panel member answers independently, and the Answer becomes Final as soon as Threshold is met.
							</p>
						)}
						{routeKind === 'ReviewedPanel' && (
							<p>
								After the Panel posts an Answer, a <strong>{formatSeconds(reviewWindowSeconds)} Review window</strong> opens so the Reviewer can Veto or Overrule before anyone finalizes the Question.
							</p>
						)}
						{routeKind === 'TrustedAttester' && (
							<p>
								Clicking <strong>Create Question</strong> creates the Question onchain with no Panel Step and unlocks clickable Outcome and Void buttons for the named Attester.
							</p>
						)}
					</div>
				</div>
			</section>
		)
	}

	// ── 3. Loading or missing active Question ──────────────────────────────
	if (!question) {
		return (
			<section className="ink-surface" data-running="false" aria-label="Question stage">
				<div className="stage-header">
					<div>
						<div className="stage-eyebrow">Question {truncateAddress(activeAddress)}</div>
						<h2 className="stage-title">
							{loadError ? 'Unable to load Question' : 'Loading onchain Question…'}
						</h2>
					</div>
					<button type="button" className="ink-btn compact" onClick={onAskAnother}>
						<StrokeIcon name="left-arrow" size={15} />
						<span>Ask another</span>
					</button>
				</div>
				{loadError && (
					<div className="ink-notice error" role="alert">
						{loadError}
					</div>
				)}
			</section>
		)
	}

	// ── 4. Active / Inspecting Question view ───────────────────────────────
	const activeSignerAddress =
		signingMode === 'sponsored' ? health?.sponsor.address ?? null : connectedWalletAddress

	const attempts = isSome(question.attempts) ? question.attempts.value : null
	const answer = isSome(question.answer) ? question.answer.value : null
	const decidedBy = isSome(question.decidedBy) ? question.decidedBy.value : null
	const postedAt = isSome(question.postedAt) ? Number(question.postedAt.value) : null
	const finalAt = isSome(question.finalAt) ? Number(question.finalAt.value) : null

	const isFinal = finalAt !== null && liveClusterTime >= finalAt
	const stateLabel =
		question.state === QuestionState.Resolved
			? 'Resolved · Final'
			: question.state === QuestionState.Answered
				? isFinal
					? 'Answered · Final'
					: 'Answered'
				: 'Pending'

	const stateBadgeClass =
		question.state === QuestionState.Resolved
			? 'resolved'
			: question.state === QuestionState.Answered
				? 'answered'
				: 'pending'

	const specReady = snapshot?.spec?.status === 'ready' ? snapshot.spec.specification : null
	const arweaveTxId = encodeArweaveTxId(question.specification.arweaveTransactionId)
	const gatewayBase = health?.arweaveGateways[0] ?? 'https://arweave.net'

	// Find latest ReportAccepted event from chronological transaction list
	const reportEvents: Array<Extract<DecodedOpalEvent, { kind: 'ReportAccepted' }>> = []
	for (const tx of snapshot?.transactions ?? []) {
		for (const evt of tx.events) {
			if (evt.kind === 'ReportAccepted') {
				reportEvents.push(evt)
			}
		}
	}
	const latestReport = reportEvents.at(-1)?.data.report ?? null

	const panelConfig =
		question.route.__kind === 'IndependentPanel' || question.route.__kind === 'ReviewedPanel'
			? isSome(question.route.panel)
				? question.route.panel.value
				: null
			: null

	const selectedSlots = panelConfig ? getSelectedSlots(panelConfig.members) : []

	// Highest reported confidence per Outcome index from the latest AttemptResult
	const outcomeMaxConfidence = new Map<number, number>()
	if (latestReport && latestReport.__kind === 'AttemptResult') {
		for (const pick of latestReport.picks) {
			if (pick.__kind === 'Outcome') {
				const prev = outcomeMaxConfidence.get(pick.index) ?? 0
				if (pick.confidence > prev) {
					outcomeMaxConfidence.set(pick.index, pick.confidence)
				}
			}
		}
	}

	const openRequestAt = attempts && isSome(attempts.requestedAt) ? Number(attempts.requestedAt.value) : null
	const openRequestAge = openRequestAt !== null ? Math.max(0, liveClusterTime - openRequestAt) : 0
	const canRenewAttempt =
		question.state === QuestionState.Pending &&
		openRequestAt !== null &&
		openRequestAge >= Number(RENEWAL_DELAY) &&
		liveClusterTime < Number(question.deadline)

	const lastCountedAt =
		attempts && isSome(attempts.lastCountedAt) ? Number(attempts.lastCountedAt.value) : null
	const nextAttemptAt =
		lastCountedAt !== null && panelConfig ? lastCountedAt + Number(panelConfig.attemptInterval) : null
	const requestLimitReached = attempts !== null && attempts.requestNumber >= MAX_ATTEMPT_REQUESTS
	const attemptIntervalReady =
		requestLimitReached || nextAttemptAt === null || liveClusterTime >= nextAttemptAt

	const canRequestNextAttempt =
		question.state === QuestionState.Pending &&
		question.route.__kind !== 'TrustedAttester' &&
		openRequestAt === null &&
		liveClusterTime >= Number(question.askTime) &&
		liveClusterTime < Number(question.deadline) &&
		attemptIntervalReady

	const showAttemptIntervalNotice =
		question.state === QuestionState.Pending &&
		question.route.__kind !== 'TrustedAttester' &&
		openRequestAt === null &&
		liveClusterTime >= Number(question.askTime) &&
		liveClusterTime < Number(question.deadline) &&
		!attemptIntervalReady

	const isPastDeadlinePending =
		question.state === QuestionState.Pending && liveClusterTime >= Number(question.deadline)

	const missingSponsorCreatorToken = signingMode === 'sponsored' && !hasCreatorToken

	// Review Step state
	const reviewConfig = question.route.__kind === 'ReviewedPanel' ? question.route.review : null
	const reviewTotalWindow = reviewConfig ? Number(reviewConfig.reviewWindow) : 0
	const reviewRemainingSeconds =
		finalAt !== null ? Math.max(0, finalAt - liveClusterTime) : 0
	const reviewProgressRatio =
		reviewTotalWindow > 0 ? Math.min(1, Math.max(0, reviewRemainingSeconds / reviewTotalWindow)) : 0
	const isReviewerSigner =
		reviewConfig !== null &&
		activeSignerAddress !== null &&
		reviewConfig.reviewer === activeSignerAddress
	const canActAsReviewer = isReviewerSigner && !missingSponsorCreatorToken

	// Attest Step state
	const attestConfig = question.route.__kind === 'TrustedAttester' ? question.route.attest : null
	const isAttesterSigner =
		attestConfig !== null &&
		activeSignerAddress !== null &&
		attestConfig.attester === activeSignerAddress
	const canActAsAttester =
		isAttesterSigner &&
		!missingSponsorCreatorToken &&
		question.state === QuestionState.Pending &&
		liveClusterTime >= Number(question.askTime) &&
		liveClusterTime < Number(question.deadline)

	// Timeline steps for active Question
	const timelineSteps: Array<{ label: string; status: 'done' | 'active' | 'upcoming'; meta?: string }> =
		question.route.__kind === 'TrustedAttester'
			? [
					{ label: 'Question created', status: 'done' },
					{
						label: 'Attest',
						status: question.state === QuestionState.Pending ? 'active' : 'done',
						meta:
							question.state === QuestionState.Pending
								? 'Waiting for Attester'
								: decidedBy !== null
									? DECIDER_LABELS[decidedBy]
									: 'Posted',
					},
					{
						label: 'Final',
						status: question.state === QuestionState.Resolved ? 'done' : 'upcoming',
						meta: question.state === QuestionState.Resolved ? 'Final' : undefined,
					},
				]
			: [
					{ label: 'Question created', status: 'done' },
					{
						label: 'Attempt requested',
						status:
							attempts && attempts.requestNumber > 0
								? 'done'
								: question.state === QuestionState.Pending
									? 'active'
									: 'done',
						meta: attempts && attempts.requestNumber > 0 ? `#${attempts.requestNumber}` : undefined,
					},
					{
						label: 'Panel running',
						status:
							answer !== null
								? 'done'
								: openRequestAt !== null
									? 'active'
									: 'upcoming',
						meta:
							answer !== null
								? `${attempts?.counted ?? 0} counted`
								: openRequestAt !== null
									? `${Math.floor(openRequestAge)}s elapsed`
									: undefined,
					},
					...(question.route.__kind === 'ReviewedPanel'
						? [
								{
									label: 'Review',
									status: (question.state === QuestionState.Resolved
										? 'done'
										: question.state === QuestionState.Answered
											? isFinal
												? 'done'
												: 'active'
											: 'upcoming') as 'done' | 'active' | 'upcoming',
									meta:
										question.state === QuestionState.Answered
											? isFinal
												? 'Window ended'
												: `${formatSeconds(reviewRemainingSeconds)} left`
											: undefined,
								},
							]
						: []),
					{
						label: 'Final',
						status:
							question.state === QuestionState.Resolved || (question.state === QuestionState.Answered && isFinal)
								? 'done'
								: 'upcoming',
						meta:
							question.state === QuestionState.Resolved
								? 'Resolved'
								: isFinal
									? 'Ready to finalize'
									: undefined,
					},
				]

	const ringRadius = 16
	const ringCircumference = 2 * Math.PI * ringRadius
	const ringOffset = ringCircumference * (1 - reviewProgressRatio)

	return (
		<section
			className="ink-surface"
			data-running={panelRunning ? 'true' : 'false'}
			aria-label="Live Question stage"
		>
			<div className="stage-header">
				<div style={{ minWidth: 0 }}>
					<div className="stage-eyebrow">
						{ROUTE_LABELS[question.route.__kind]} · {truncateAddress(activeAddress)}
					</div>
					<h2 className="stage-title">
						{specReady ? specReady.title : 'Loading Specification…'}
					</h2>
				</div>

				<div className="stage-header-actions">
					<span className={`status-badge ${stateBadgeClass}`}>{stateLabel}</span>
					<button type="button" className="ink-btn compact" onClick={copyShareLink}>
						<StrokeIcon name={copiedShare ? 'tick' : 'link'} size={14} />
						<span>{copiedShare ? 'Copied' : 'Share'}</span>
					</button>
					<button type="button" className="ink-btn compact" onClick={onAskAnother}>
						<StrokeIcon name="add" size={14} />
						<span>Ask another</span>
					</button>
				</div>
			</div>

			{loadError && (
				<div className="ink-notice warn" role="status">
					Unable to refresh Question ({loadError}). Showing last confirmed state.
				</div>
			)}

			{snapshot?.spec?.status === 'error' && (
				<div className="ink-notice warn" role="status">
					Specification could not be loaded from Arweave yet ({snapshot.spec.message}). Showing onchain Outcome indices.
				</div>
			)}

			{/* Step timeline */}
			<div className="timeline">
				{timelineSteps.map((step) => (
					<div key={step.label} className="timeline-step" data-status={step.status}>
						<span className="step-marker">
							{step.status === 'done' ? (
								<StrokeIcon name="tick" size={13} />
							) : step.status === 'active' ? (
								<span className="spinner" aria-hidden="true" />
							) : null}
						</span>
						<span>{step.label}</span>
						<span className="step-meta">{step.meta ?? ''}</span>
					</div>
				))}
			</div>

			{/* Void banner if Answer is Void */}
			{answer?.__kind === 'Void' && (
				<div className="ink-notice warn" role="status">
					<strong>Answer: Void</strong>
					{decidedBy !== null ? ` — decided by ${DECIDER_LABELS[decidedBy]}` : ''}.
				</div>
			)}

			{/* Renewal / Next Attempt banners */}
			{canRenewAttempt && (
				<div className="ink-notice warn">
					<div style={{ display: 'grid', gap: '0.6rem' }}>
						<span>
							Attempt request #{attempts?.requestNumber} has been open for {Math.floor(openRequestAge)}s without a report. You can renew it now.
						</span>
						<div>
							<button
								type="button"
								className="ink-btn primary compact"
								disabled={actionBusy !== null}
								onClick={onRequestAttempt}
							>
								<StrokeIcon name="refresh" size={14} />
								<span>{actionBusy === 'attempt' ? 'Renewing…' : 'Renew Attempt request'}</span>
							</button>
						</div>
					</div>
				</div>
			)}

			{canRequestNextAttempt && (
				<div className="ink-notice">
					<div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', flexWrap: 'wrap' }}>
						<span>
							{attempts && attempts.counted > 0
								? `Counted ${attempts.counted}/${MAX_COUNTED_ATTEMPTS} Attempts without an Answer.`
								: 'No Attempt request is open right now.'}
						</span>
						<button
							type="button"
							className="ink-btn primary compact"
							disabled={actionBusy !== null}
							onClick={onRequestAttempt}
						>
							<StrokeIcon name="refresh" size={14} />
							<span>{actionBusy === 'attempt' ? 'Requesting…' : 'Request Attempt'}</span>
						</button>
					</div>
				</div>
			)}

			{showAttemptIntervalNotice && nextAttemptAt !== null && (
				<div className="ink-notice">
					Next Attempt can be requested in {formatSeconds(nextAttemptAt - liveClusterTime)}.
				</div>
			)}

			{latestReport && latestReport.__kind === 'SpecificationRejected' && (
				<div className="ink-notice error" role="status">
					Attempt request #{latestReport.requestNumber} reported <strong>Specification rejected</strong>.
				</div>
			)}

			{latestReport && latestReport.__kind === 'UncountedRun' && (
				<div className="ink-notice warn" role="status">
					Attempt request #{latestReport.requestNumber} closed as an <strong>Uncounted run</strong> (provider or gateway error).
				</div>
			)}

			{/* Outcomes with confidence fill bars */}
			<div className="outcomes-list" aria-label="Outcomes">
				{Array.from({ length: question.outcomeCount }, (_, index) => {
					const specOutcome = specReady?.outcomes[index]
					const isWinner = answer?.__kind === 'Outcome' && answer.fields[0] === index
					const maxConf = outcomeMaxConfidence.get(index)
					const fillPercent = isWinner
						? maxConf !== undefined
							? Math.round(maxConf / 100)
							: 100
						: maxConf !== undefined
							? Math.round(maxConf / 100)
							: 0

					return (
						<div key={index} className={`outcome-row${isWinner ? ' winner' : ''}`}>
							<div className="outcome-fill" style={{ width: `${fillPercent}%` }} aria-hidden="true" />
							<div className="outcome-main">
								<span className="outcome-chip-index" style={{ color: 'var(--on-ink-muted)' }}>
									{index}
								</span>
								<div>
									<div className="outcome-name">
										{specOutcome ? specOutcome.name : `Outcome ${index}`}
									</div>
									{specOutcome?.description && (
										<div className="outcome-desc">{specOutcome.description}</div>
									)}
								</div>
							</div>

							<div className="outcome-metrics">
								{maxConf !== undefined && <span>{formatConfidenceBps(maxConf)}</span>}
								{isWinner && (
									<span className="winner-pill">
										<StrokeIcon name="tick" size={12} />
										<span>
											{decidedBy !== null ? DECIDER_LABELS[decidedBy] : 'Answer'}
										</span>
									</span>
								)}
							</div>
						</div>
					)
				})}
			</div>

			{/* Per-Panel member picks from latest AttemptResult */}
			{latestReport && latestReport.__kind === 'AttemptResult' && panelConfig && (
				<div className="picks-section">
					<div className="section-label">
						Panel member picks · Attempt request #{latestReport.requestNumber}
					</div>
					<div className="picks-grid">
						{latestReport.picks.map((pick, idx) => {
							const slot = selectedSlots[idx] ?? idx
							const memberName =
								health?.panelMembers.find((m) => m.slot === slot)?.name ?? `slot-${slot}`

							if (pick.__kind === 'Outcome') {
								const metMin = pick.confidence >= panelConfig.minimumConfidence
								const outcomeName =
									specReady?.outcomes[pick.index]?.name ?? `Outcome ${pick.index}`
								return (
									<div key={slot} className="pick-card">
										<div className="pick-top">
											<span className="pick-member">{memberName}</span>
											<span className={`pick-badge ${metMin ? 'met' : 'missed'}`}>
												{metMin ? 'Met min' : 'Below min'}
											</span>
										</div>
										<div className="pick-detail">
											<strong>{outcomeName}</strong> · {formatConfidenceBps(pick.confidence)}
										</div>
									</div>
								)
							}

							return (
								<div key={slot} className="pick-card">
									<div className="pick-top">
										<span className="pick-member">{memberName}</span>
										<span className="pick-badge">{pick.__kind}</span>
									</div>
									<div className="pick-detail">
										{pick.__kind === 'Unknown'
											? 'Returned Unknown'
											: 'Member failed to answer'}
									</div>
								</div>
							)
						})}
					</div>
				</div>
			)}

			{/* Reviewed panel controls */}
			{reviewConfig && question.state !== QuestionState.Resolved && (
				<div className="review-panel" aria-label="Review controls">
					<div className="review-top">
						<div>
							<div className="section-label">Review Step</div>
							<div style={{ fontSize: 'var(--text-sm)', color: 'var(--on-ink-soft)', marginTop: '0.2rem' }}>
								Reviewer <span className="mono">{truncateAddress(reviewConfig.reviewer)}</span>
							</div>
						</div>

						{question.state === QuestionState.Answered && postedAt !== null && finalAt !== null && (
							<div className="countdown-cluster">
								<svg className="countdown-ring" viewBox="0 0 40 40" aria-hidden="true">
									<circle className="countdown-ring-track" cx="20" cy="20" r={ringRadius} />
									<circle
										className="countdown-ring-bar"
										cx="20"
										cy="20"
										r={ringRadius}
										strokeDasharray={ringCircumference}
										strokeDashoffset={ringOffset}
									/>
								</svg>
								<div>
									<div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.85rem' }}>
										{isFinal ? 'Window ended' : `${formatSeconds(reviewRemainingSeconds)} remaining`}
									</div>
									<div style={{ fontSize: '0.75rem', color: 'var(--on-ink-muted)' }}>
										Review window ({formatSeconds(reviewTotalWindow)})
									</div>
								</div>
							</div>
						)}
					</div>

					{question.state === QuestionState.Answered && reviewTotalWindow > 0 && (
						<div className="countdown-track" aria-hidden="true">
							<div
								className="countdown-fill"
								style={{ width: `${Math.round(reviewProgressRatio * 100)}%` }}
							/>
						</div>
					)}

					{!canActAsReviewer && !isFinal && (
						<div className="ink-notice">
							{signingMode === 'wallet' && !connectedWalletAddress
								? `Connect Reviewer wallet ${truncateAddress(reviewConfig.reviewer)} to Veto or Overrule.`
								: isReviewerSigner && missingSponsorCreatorToken
									? 'Creator session token for this sponsored Question is not on this device. Switch to Use my wallet with the named Reviewer wallet to act.'
									: `Active signer (${activeSignerAddress ? truncateAddress(activeSignerAddress) : 'none'}) is not the named Reviewer (${truncateAddress(reviewConfig.reviewer)}). Switch to Use my wallet and connect that Reviewer wallet to act.`}
						</div>
					)}

					<div className="action-row">
						{(question.state === QuestionState.Pending ||
							(question.state === QuestionState.Answered && !isFinal)) && (
							<button
								type="button"
								className="ink-btn danger"
								disabled={!canActAsReviewer || actionBusy !== null}
								onClick={onVeto}
							>
								<span>{actionBusy === 'veto' ? 'Vetoing…' : 'Veto (set Void)'}</span>
							</button>
						)}

						{question.state === QuestionState.Answered && isFinal && (
							<button
								type="button"
								className="ink-btn primary"
								disabled={actionBusy !== null}
								onClick={onFinalize}
							>
								<StrokeIcon name="tick" size={16} />
								<span>{actionBusy === 'finalize' ? 'Finalizing…' : 'Finalize'}</span>
							</button>
						)}
					</div>

					{question.state === QuestionState.Answered && !isFinal && reviewConfig.reviewerCanOverrule && (
						<div className="overrule-row">
							<div className="section-label">Overrule with Outcome</div>
							<div className="action-row">
								{Array.from({ length: question.outcomeCount }, (_, index) => {
									const label = specReady?.outcomes[index]?.name ?? `Outcome ${index}`
									return (
										<button
											key={index}
											type="button"
											className="ink-btn compact"
											disabled={!canActAsReviewer || actionBusy !== null}
											onClick={() => onOverrule(index)}
										>
											<span>
												{actionBusy === `overrule-${index}` ? 'Overruling…' : `${index}: ${label}`}
											</span>
										</button>
									)
								})}
							</div>
						</div>
					)}
				</div>
			)}

			{/* Trusted attester controls */}
			{attestConfig && question.state === QuestionState.Pending && (
				<div className="review-panel" aria-label="Attest controls">
					<div className="review-top">
						<div>
							<div className="section-label">Attest Step</div>
							<div style={{ fontSize: 'var(--text-sm)', color: 'var(--on-ink-soft)', marginTop: '0.2rem' }}>
								Attester <span className="mono">{truncateAddress(attestConfig.attester)}</span>
							</div>
						</div>
					</div>

					{!canActAsAttester && !isPastDeadlinePending && (
						<div className="ink-notice">
							{signingMode === 'wallet' && !connectedWalletAddress
								? `Connect Attester wallet ${truncateAddress(attestConfig.attester)} to post an Answer.`
								: liveClusterTime < Number(question.askTime)
									? 'Waiting for Ask time to arrive before Attesting…'
									: isAttesterSigner && missingSponsorCreatorToken
										? 'Creator session token for this sponsored Question is not on this device. Switch to Use my wallet with the named Attester wallet to act.'
										: `Active signer (${activeSignerAddress ? truncateAddress(activeSignerAddress) : 'none'}) is not the named Attester (${truncateAddress(attestConfig.attester)}). Switch to Use my wallet and connect that Attester wallet to post an Answer.`}
						</div>
					)}

					{!isPastDeadlinePending && (
						<div className="action-row">
							{Array.from({ length: question.outcomeCount }, (_, index) => {
								const label = specReady?.outcomes[index]?.name ?? `Outcome ${index}`
								return (
									<button
										key={index}
										type="button"
										className="ink-btn primary compact"
										disabled={!canActAsAttester || actionBusy !== null}
										onClick={() => onAttest({ kind: 'Outcome', index })}
									>
										<span>
											{actionBusy === `attest-${index}` ? 'Attesting…' : `${index}: ${label}`}
										</span>
									</button>
								)
							})}
							<button
								type="button"
								className="ink-btn danger compact"
								disabled={!canActAsAttester || actionBusy !== null}
								onClick={() => onAttest({ kind: 'Void' })}
							>
								<span>{actionBusy === 'attest-void' ? 'Attesting…' : 'Void'}</span>
							</button>
						</div>
					)}
				</div>
			)}

			{/* Void after deadline */}
			{isPastDeadlinePending && (
				<div className="ink-notice warn">
					<div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', flexWrap: 'wrap' }}>
						<span>This Question is still Pending past its Deadline. Anyone can void it now.</span>
						<button
							type="button"
							className="ink-btn danger compact"
							disabled={actionBusy !== null}
							onClick={onVoidAfterDeadline}
						>
							<span>{actionBusy === 'void-deadline' ? 'Voiding…' : 'Void after Deadline'}</span>
						</button>
					</div>
				</div>
			)}

			{actionError && (
				<div className="ink-notice error" role="alert">
					{actionError}
				</div>
			)}

			{/* Collapsible Onchain proof drawer */}
			<details className="proof-drawer">
				<summary className="proof-summary">
					<span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem' }}>
						<StrokeIcon name="terminal" size={16} />
						<span>Onchain proof</span>
					</span>
					<span className="step-meta">
						{snapshot?.transactions.length ?? 0} tx · {truncateAddress(activeAddress)}
					</span>
				</summary>

				<div className="proof-body">
					<div className="proof-meta">
						<div className="proof-kv">
							<span className="proof-key">Question address</span>
							<a
								className="proof-val"
								href={explorerAddressUrl(activeAddress)}
								target="_blank"
								rel="noreferrer"
							>
								<span>{activeAddress}</span>
								<StrokeIcon name="external" size={13} />
							</a>
						</div>

						<div className="proof-kv">
							<span className="proof-key">Arweave Specification</span>
							<a
								className="proof-val"
								href={arweaveRawUrl(arweaveTxId, gatewayBase)}
								target="_blank"
								rel="noreferrer"
							>
								<span>{arweaveTxId}</span>
								<StrokeIcon name="external" size={13} />
							</a>
						</div>
					</div>

					<div>
						<div className="section-label" style={{ marginBottom: '0.5rem' }}>
							Transactions
						</div>
						<div className="tx-list">
							{(snapshot?.transactions ?? []).map((tx) => (
								<div key={tx.signature} className="tx-row">
									<div>
										<div style={{ fontWeight: 600 }}>{tx.actionLabel}</div>
										{tx.events.length > 0 && (
											<div style={{ color: 'var(--on-ink-muted)' }}>
												{tx.events.map((e) => e.kind).join(' · ')}
											</div>
										)}
									</div>
									<div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
										{tx.blockTime && (
											<span style={{ color: 'var(--on-ink-muted)' }}>
												{new Date(tx.blockTime * 1000).toLocaleTimeString()}
											</span>
										)}
										<a
											href={explorerTxUrl(tx.signature)}
											target="_blank"
											rel="noreferrer"
											className="mono"
											style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}
										>
											<span>{truncateAddress(tx.signature, 6, 4)}</span>
											<StrokeIcon name="external" size={13} />
										</a>
									</div>
								</div>
							))}
						</div>
					</div>

					{specReady && (
						<div>
							<div className="section-label" style={{ marginBottom: '0.4rem' }}>
								Specification JSON
							</div>
							<pre className="code-block">{JSON.stringify(specReady, null, 2)}</pre>
						</div>
					)}

					<div>
						<div className="section-label" style={{ marginBottom: '0.4rem' }}>
							Decoded Question account
						</div>
						<pre className="code-block">{formatQuestionForDisplay(question)}</pre>
					</div>
				</div>
			</details>
		</section>
	)
}
