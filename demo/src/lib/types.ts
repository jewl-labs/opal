import type { RouteKind } from '../shared/presets'

export type SigningMode = 'sponsored' | 'wallet'

export type OutcomeDraft = {
	name: string
	description?: string
}

export type CustomSpecificationDraft = {
	title: string
	outcomes: Array<OutcomeDraft>
	rules: string
}

export type StepConfigurationDraft = {
	panelMembersMask: number | null // null = use health.defaultPanelMembers
	threshold: number | null // null = majority of selected members
	minimumConfidence: number // 5100..10000
	attemptIntervalSeconds: number // 0 default for Demo
	reviewWindowSeconds: number // 60 default for Demo
	reviewerCanOverrule: boolean // true default
	reviewerAddress: string // empty => current signer (sponsor or connected wallet)
	attesterAddress: string // empty => current signer (sponsor or connected wallet)
	deadlineOffsetSeconds: number // 604800 (7 days) default
}

export type CreationPhase =
	| 'idle'
	| 'uploading'
	| 'waiting-gateway'
	| 'creating'
	| 'waiting-ask-time'
	| 'requesting-attempt'

export const ROUTE_LABELS: Record<RouteKind, string> = {
	IndependentPanel: 'Independent panel',
	ReviewedPanel: 'Reviewed panel',
	TrustedAttester: 'Trusted attester',
}

export const ROUTE_DESCRIPTIONS: Record<RouteKind, string> = {
	IndependentPanel: 'Panel posts a Final Answer at once, with no Review Step.',
	ReviewedPanel: 'Panel posts an Answer, then a Reviewer can Veto or Overrule.',
	TrustedAttester: 'A named Attester posts the Answer directly with no Panel.',
}

export const DEFAULT_DEADLINE_SECONDS = 7 * 24 * 60 * 60 // 7 days

export const truncateAddress = (addr: string, head = 4, tail = 4): string => {
	if (addr.length <= head + tail + 3) return addr
	return `${addr.slice(0, head)}…${addr.slice(-tail)}`
}
