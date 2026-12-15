export interface AssetsBinding {
	fetch(request: Request): Promise<Response>
}

export interface DurableObjectStubBinding {
	fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>
}

export interface DurableObjectNamespaceBinding {
	idFromName(name: string): unknown
	get(id: unknown): DurableObjectStubBinding
}

export interface Env {
	ASSETS?: AssetsBinding
	RATE_LIMITER?: DurableObjectNamespaceBinding
	DEVNET_RPC_URL: string
	DEMO_PAYER_PRIVATE_KEY: string
	TURNSTILE_SECRET_KEY?: string
	TURNSTILE_SITE_KEY?: string
	// "true" skips Turnstile, for previews and local development only.
	TURNSTILE_DISABLED?: string
	ARWEAVE_GATEWAYS: string
	MAX_QUESTIONS_PER_HOUR: string
	MAX_ATTEMPTS_PER_HOUR: string
	MAX_ATTEMPTS_PER_DAY?: string
	MAX_QUESTIONS_PER_DAY: string
	MAX_UPLOADS_PER_DAY?: string
	MAX_ACTIONS_PER_HOUR?: string
	MAX_ACTIONS_PER_DAY?: string
	MAX_RPC_PER_MINUTE?: string
	MAX_RPC_PER_DAY?: string
	MAX_GATEWAY_READS_PER_MINUTE?: string
	MAX_GATEWAY_READS_PER_DAY?: string
}
