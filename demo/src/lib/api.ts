import type { Specification } from '../../../workflow/answer-question/specification'
import type { ApiErrorCode, ApiErrorResponse, DecodedOpalEvent, RouteInput } from '../shared/opal'
import type { RouteKind } from '../shared/presets'

export type PanelMemberInfo = {
	slot: number
	name: string
	open: boolean
}

export type RouteFeeInfo = {
	minorUnits: string
	usdc: string
}

export type HealthResponse = {
	ok: true
	programAddress: string
	configAddress: string
	feeMint: string
	treasury: string
	defaultPanelMembers: number
	panelMembers: Array<PanelMemberInfo>
	routeFees: Record<RouteKind, RouteFeeInfo>
	clusterTime: string
	sponsor: {
		available: boolean
		address: string | null
		solLamports: string
		usdcMinorUnits: string
		usdcFormatted: string
	}
	turnstileSiteKey: string | null
	arweaveGateways: Array<string>
}

export type UploadSpecResponse = {
	arweaveTxId: string
	length: number
	sha256Hex: string
}

export type GatewayCheckResponse = {
	available: boolean
	gateway?: string
	length?: number
	sha256Hex?: string
}

export type FetchSpecResponse = {
	ok: true
	arweaveTxId: string
	specification: Specification
	length: number
	sha256Hex: string
	gateway: string
}

export type CreateQuestionResponse = {
	question: string
	signature: string
	id: string
	askTime: string
	deadline: string | null
	// False when the creation transaction was sent but not yet confirmed: the Question may still land.
	confirmed: boolean
	ready: boolean
	creatorToken: string
}

export type RequestAttemptResponse = {
	signature: string
	events: Array<DecodedOpalEvent>
}

export type SignatureResponse = {
	signature: string
}

export class DemoApiClientError extends Error {
	constructor(
		public readonly code: ApiErrorCode | 'NETWORK_ERROR',
		public readonly status: number,
		message: string,
		public readonly retryAfterSeconds?: number,
	) {
		super(message)
		this.name = 'DemoApiClientError'
	}
}

async function requestJson<T>(input: string, init?: RequestInit): Promise<T> {
	let response: Response
	try {
		response = await fetch(input, init)
	} catch (thrown) {
		const message = thrown instanceof Error ? thrown.message : 'Network request failed'
		throw new DemoApiClientError('NETWORK_ERROR', 0, message)
	}

	const text = await response.text()
	let parsed: unknown = null
	if (text.length > 0) {
		try {
			parsed = JSON.parse(text)
		} catch {
			if (!response.ok) {
				throw new DemoApiClientError('INTERNAL_ERROR', response.status, text)
			}
			throw new DemoApiClientError('INTERNAL_ERROR', response.status, 'Server returned malformed JSON')
		}
	}

	if (!response.ok) {
		const errBody = parsed as Partial<ApiErrorResponse> | null
		if (errBody?.error?.code && errBody.error.message) {
			throw new DemoApiClientError(
				errBody.error.code,
				response.status,
				errBody.error.message,
				errBody.error.retryAfterSeconds,
			)
		}
		throw new DemoApiClientError('INTERNAL_ERROR', response.status, `Request failed with status ${response.status}`)
	}

	return parsed as T
}

const postJson = <T>(path: string, body: unknown): Promise<T> =>
	requestJson<T>(path, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body),
	})

export const fetchHealth = (): Promise<HealthResponse> => requestJson<HealthResponse>('/api/health')

export const uploadSpec = (specification: Specification, turnstileToken?: string): Promise<UploadSpecResponse> =>
	postJson<UploadSpecResponse>('/api/upload-spec', {
		specification,
		...(turnstileToken ? { turnstileToken } : {}),
	})

export const checkGateway = (
	txId: string,
	expected?: { length: number; sha256Hex: string },
): Promise<GatewayCheckResponse> => {
	const params = expected ? `?length=${expected.length}&sha256=${encodeURIComponent(expected.sha256Hex)}` : ''
	return requestJson<GatewayCheckResponse>(`/api/gateway-check/${encodeURIComponent(txId)}${params}`)
}

export const fetchSpec = (txId: string): Promise<FetchSpecResponse> =>
	requestJson<FetchSpecResponse>(`/api/spec/${encodeURIComponent(txId)}`)

export const sponsorCreateQuestion = (payload: {
	specification: { arweaveTxId: string; length: number; sha256Hex: string }
	outcomeCount: number
	askTime?: string | number
	deadlineOffsetSeconds?: string | number
	route: RouteInput
	turnstileToken?: string
}): Promise<CreateQuestionResponse> => postJson<CreateQuestionResponse>('/api/sponsor/create-question', payload)

export const sponsorRequestAttempt = (question: string, turnstileToken?: string): Promise<RequestAttemptResponse> =>
	postJson<RequestAttemptResponse>('/api/sponsor/request-attempt', {
		question,
		...(turnstileToken ? { turnstileToken } : {}),
	})

export const sponsorVeto = (
	question: string,
	options: { creatorToken: string; turnstileToken?: string },
): Promise<SignatureResponse> =>
	postJson<SignatureResponse>('/api/sponsor/veto', {
		question,
		creatorToken: options.creatorToken,
		...(options.turnstileToken ? { turnstileToken: options.turnstileToken } : {}),
	})

export const sponsorOverrule = (
	question: string,
	outcome: number,
	options: { creatorToken: string; turnstileToken?: string },
): Promise<SignatureResponse> =>
	postJson<SignatureResponse>('/api/sponsor/overrule', {
		question,
		outcome,
		creatorToken: options.creatorToken,
		...(options.turnstileToken ? { turnstileToken: options.turnstileToken } : {}),
	})

export const sponsorAttest = (
	question: string,
	answer: { kind: 'Outcome'; index: number } | { kind: 'Void' },
	options: { creatorToken: string; turnstileToken?: string },
): Promise<SignatureResponse> =>
	postJson<SignatureResponse>('/api/sponsor/attest', {
		question,
		answer,
		creatorToken: options.creatorToken,
		...(options.turnstileToken ? { turnstileToken: options.turnstileToken } : {}),
	})

export const sponsorFinalize = (question: string, turnstileToken?: string): Promise<SignatureResponse> =>
	postJson<SignatureResponse>('/api/sponsor/finalize', {
		question,
		...(turnstileToken ? { turnstileToken } : {}),
	})

export const sponsorVoidAfterDeadline = (question: string, turnstileToken?: string): Promise<SignatureResponse> =>
	postJson<SignatureResponse>('/api/sponsor/void-after-deadline', {
		question,
		...(turnstileToken ? { turnstileToken } : {}),
	})
