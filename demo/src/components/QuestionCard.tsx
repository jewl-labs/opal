import { isAddress } from '@solana/kit'
import {
	countSelectedSlots,
	getMajorityThreshold,
} from '../../../workflow/answer-question/opal'
import type { Specification } from '../../../workflow/answer-question/specification'
import type { HealthResponse } from '../lib/api'
import {
	type CreationPhase,
	type CustomSpecificationDraft,
	type SigningMode,
	type StepConfigurationDraft,
	truncateAddress,
} from '../lib/types'
import { formatConfidenceBps } from '../shared/opal'
import {
	draftToSpecification,
	PRESETS,
	type PresetId,
	ROUTE_PRESETS,
	type RouteKind,
	validateAndSerializeSpecification,
} from '../shared/presets'
import { StrokeIcon } from './StrokeIcon'

type QuestionCardProps = {
	routeKind: RouteKind
	health: HealthResponse | null
	selectedPreset: PresetId | 'custom'
	onSelectPreset: (preset: PresetId | 'custom') => void
	customDraft: CustomSpecificationDraft
	stepConfig: StepConfigurationDraft
	signingMode: SigningMode
	connectedWalletAddress: string | null
	onSwitchToWalletMode: () => void
	onOpenCustomize: () => void
	onSubmit: () => void
	isBusy: boolean
	creationPhase: CreationPhase
	submitError: string | null
}

const formatDurationShort = (seconds: number): string => {
	if (seconds < 60) return `${seconds}s`
	if (seconds < 3600) return `${Math.round(seconds / 60)}m`
	if (seconds < 86400) return `${Math.round(seconds / 3600)}h`
	return `${Math.round(seconds / 86400)}d`
}

export function QuestionCard({
	routeKind,
	health,
	selectedPreset,
	onSelectPreset,
	customDraft,
	stepConfig,
	signingMode,
	connectedWalletAddress,
	onSwitchToWalletMode,
	onOpenCustomize,
	onSubmit,
	isBusy,
	creationPhase,
	submitError,
}: QuestionCardProps) {
	const routePresetConfig = ROUTE_PRESETS[routeKind]
	const isPanelRoute = routeKind !== 'TrustedAttester'

	const activeSpec: Specification =
		selectedPreset === 'custom'
			? draftToSpecification(customDraft)
			: PRESETS[selectedPreset].specification

	let specValidationError: string | null = null
	if (selectedPreset === 'custom') {
		const check = validateAndSerializeSpecification(activeSpec)
		if (!check.success) {
			specValidationError = check.error
		}
	}

	const selectedMask = stepConfig.panelMembersMask ?? health?.defaultPanelMembers ?? 0
	const selectedMemberCount = countSelectedSlots(selectedMask)
	const activeThreshold = stepConfig.threshold ?? getMajorityThreshold(Math.max(1, selectedMemberCount))

	const defaultActorAddress =
		signingMode === 'sponsored'
			? health?.sponsor.address ?? null
			: connectedWalletAddress

	const effectiveReviewer = stepConfig.reviewerAddress.trim() || defaultActorAddress
	const effectiveAttester = stepConfig.attesterAddress.trim() || defaultActorAddress
	const reviewerInvalid =
		routeKind === 'ReviewedPanel' && (!effectiveReviewer || !isAddress(effectiveReviewer))
	const attesterInvalid =
		routeKind === 'TrustedAttester' && (!effectiveAttester || !isAddress(effectiveAttester))
	const customReviewerInvalid =
		routeKind === 'ReviewedPanel' && stepConfig.reviewerAddress.trim() !== '' && reviewerInvalid
	const customAttesterInvalid =
		routeKind === 'TrustedAttester' && stepConfig.attesterAddress.trim() !== '' && attesterInvalid

	const sponsorUnavailable = signingMode === 'sponsored' && health !== null && !health.sponsor.available
	const walletNotConnected = signingMode === 'wallet' && !connectedWalletAddress

	const cardTint =
		routeKind === 'IndependentPanel'
			? 'var(--light-sky)'
			: routeKind === 'ReviewedPanel'
				? 'var(--light-lilac)'
				: 'var(--light-pink)'

	const primaryLabel = (() => {
		if (isBusy) {
			switch (creationPhase) {
				case 'uploading':
					return 'Saving Question…'
				case 'waiting-gateway':
					return 'Confirming readability…'
				case 'creating':
					return 'Creating on Solana…'
				case 'waiting-ask-time':
					return 'Waiting for Ask time…'
				case 'requesting-attempt':
					return 'Requesting first Attempt…'
				default:
					return 'Working…'
			}
		}
		return isPanelRoute ? 'Ask Question' : 'Create Question'
	})()

	const disableSubmit =
		isBusy ||
		sponsorUnavailable ||
		walletNotConnected ||
		specValidationError !== null ||
		reviewerInvalid ||
		attesterInvalid

	return (
		<section
			className="glass-card"
			style={{ '--card-tint': cardTint } as React.CSSProperties}
			aria-label="Question builder"
		>
			<div className="preset-strip" role="group" aria-label="Question presets">
				<button
					type="button"
					className="chip-btn"
					aria-pressed={selectedPreset === routePresetConfig.defaultPresetId}
					onClick={() => onSelectPreset(routePresetConfig.defaultPresetId)}
				>
					Default · {PRESETS[routePresetConfig.defaultPresetId].label}
				</button>
				{routePresetConfig.optionalPresetIds.map((presetId) => (
					<button
						key={presetId}
						type="button"
						className="chip-btn"
						aria-pressed={selectedPreset === presetId}
						onClick={() => onSelectPreset(presetId)}
					>
						{PRESETS[presetId].label}
					</button>
				))}
				<button
					type="button"
					className="chip-btn"
					aria-pressed={selectedPreset === 'custom'}
					onClick={() => onSelectPreset('custom')}
				>
					Custom
				</button>
			</div>

			<div className="question-preview">
				<h2 className="question-title">
					{activeSpec.title.trim() || 'Untitled Question'}
				</h2>

				<div className="outcome-chips" aria-label="Outcomes">
					{activeSpec.outcomes.map((outcome, index) => (
						<span key={`${index}-${outcome.name}`} className="outcome-chip" title={outcome.description}>
							<span className="outcome-chip-index">{index}</span>
							<span>{outcome.name || '—'}</span>
						</span>
					))}
				</div>

				<p className="rules-preview">
					{activeSpec.rules.trim() || 'No rules entered yet.'}
				</p>

				<div className="step-summary-row" aria-label="Step configuration summary">
					{isPanelRoute && (
						<>
							<span className="step-summary-tag">
								{selectedMemberCount === 0
									? 'Default Panel'
									: `${selectedMemberCount} Panel ${selectedMemberCount === 1 ? 'member' : 'members'}`}
							</span>
							<span className="step-summary-tag">Threshold {activeThreshold}</span>
							<span className="step-summary-tag">
								Minimum confidence {formatConfidenceBps(stepConfig.minimumConfidence)}
							</span>
							{stepConfig.attemptIntervalSeconds > 0 && (
								<span className="step-summary-tag">
									Interval {formatDurationShort(stepConfig.attemptIntervalSeconds)}
								</span>
							)}
						</>
					)}
					{routeKind === 'ReviewedPanel' && (
						<>
							<span className="step-summary-tag">
								Review window {formatDurationShort(stepConfig.reviewWindowSeconds)}
							</span>
							<span className="step-summary-tag">
								{stepConfig.reviewerCanOverrule ? 'Overrule allowed' : 'Veto only'}
							</span>
							{effectiveReviewer && (
								<span className="step-summary-tag">
									Reviewer {truncateAddress(effectiveReviewer)}
								</span>
							)}
						</>
					)}
					{routeKind === 'TrustedAttester' && effectiveAttester && (
						<span className="step-summary-tag">
							Attester {truncateAddress(effectiveAttester)}
						</span>
					)}
					<span className="step-summary-tag">
						Deadline {formatDurationShort(stepConfig.deadlineOffsetSeconds)}
					</span>
				</div>
			</div>

			{selectedPreset === 'custom' && (
				<div className="notice-box" role="note">
					<StrokeIcon name="clock" size={18} />
					<span>
						Custom Questions are saved permanently before they can be read — this usually takes about a minute.
					</span>
				</div>
			)}

			{sponsorUnavailable && (
				<div className="notice-box warn" role="status">
					<StrokeIcon name="alert" size={18} />
					<div style={{ display: 'grid', gap: '0.5rem' }}>
						<span>
							Sponsored mode is currently unavailable on this deployment. Connect a Solana devnet wallet to create Questions directly.
						</span>
						<div>
							<button
								type="button"
								className="pill-btn compact"
								onClick={onSwitchToWalletMode}
							>
								Switch to Use my wallet
							</button>
						</div>
					</div>
				</div>
			)}

			{walletNotConnected && (
				<div className="notice-box warn" role="status">
					<StrokeIcon name="wallet" size={18} />
					<span>Connect a Solana devnet wallet in the top bar to sign and pay the Route Fee.</span>
				</div>
			)}

			{specValidationError && (
				<div className="notice-box error" role="alert">
					<StrokeIcon name="alert" size={18} />
					<span>{specValidationError}</span>
				</div>
			)}

			{customReviewerInvalid && (
				<div className="notice-box error" role="alert">
					<StrokeIcon name="alert" size={18} />
					<span>Reviewer must be a valid Solana address.</span>
				</div>
			)}

			{customAttesterInvalid && (
				<div className="notice-box error" role="alert">
					<StrokeIcon name="alert" size={18} />
					<span>Attester must be a valid Solana address.</span>
				</div>
			)}

			{submitError && (
				<div className="notice-box error" role="alert">
					<StrokeIcon name="alert" size={18} />
					<span>{submitError}</span>
				</div>
			)}

			<div className="card-actions">
				<button
					type="button"
					className="pill-btn secondary"
					onClick={onOpenCustomize}
					disabled={isBusy}
				>
					<StrokeIcon name="sliders" size={17} />
					<span>Customize</span>
				</button>

				<button
					type="button"
					className="pill-btn primary"
					onClick={onSubmit}
					disabled={disableSubmit}
				>
					<span>{primaryLabel}</span>
					<StrokeIcon name="right-arrow" size={17} />
				</button>
			</div>
		</section>
	)
}
