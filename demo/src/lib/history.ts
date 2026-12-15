import type { RouteKind } from '../shared/presets'

export const RECENT_QUESTIONS_STORAGE_KEY = 'opal_demo_recent_questions_v1'
export const CREATOR_TOKEN_KEY_PREFIX = 'opal_demo_creator_token_v1:'
const MAX_RECENT_QUESTIONS = 20
const MAX_CREATOR_TOKENS = 50

export type RecentQuestionEntry = {
	address: string
	title: string
	routeKind: RouteKind
	createdAt: number
}

const isValidEntry = (value: unknown): value is RecentQuestionEntry => {
	if (typeof value !== 'object' || value === null) return false
	const entry = value as Record<string, unknown>
	return (
		typeof entry.address === 'string' &&
		entry.address.length > 0 &&
		typeof entry.title === 'string' &&
		(entry.routeKind === 'IndependentPanel' ||
			entry.routeKind === 'ReviewedPanel' ||
			entry.routeKind === 'TrustedAttester') &&
		typeof entry.createdAt === 'number' &&
		Number.isFinite(entry.createdAt)
	)
}

export const loadRecentQuestions = (): Array<RecentQuestionEntry> => {
	if (typeof window === 'undefined') return []
	try {
		const raw = window.localStorage.getItem(RECENT_QUESTIONS_STORAGE_KEY)
		if (!raw) return []
		const parsed = JSON.parse(raw)
		if (!Array.isArray(parsed)) return []
		return parsed.filter(isValidEntry).slice(0, MAX_RECENT_QUESTIONS)
	} catch {
		return []
	}
}

export const saveRecentQuestion = (entry: RecentQuestionEntry): Array<RecentQuestionEntry> => {
	const existing = loadRecentQuestions().filter((item) => item.address !== entry.address)
	const updated = [entry, ...existing].slice(0, MAX_RECENT_QUESTIONS)
	if (typeof window !== 'undefined') {
		try {
			window.localStorage.setItem(RECENT_QUESTIONS_STORAGE_KEY, JSON.stringify(updated))
		} catch {
			// Ignore storage quota or private mode failures.
		}
	}
	return updated
}

const readCreatorTokenSavedAt = (raw: string | null): number => {
	if (!raw) return Number.NEGATIVE_INFINITY
	try {
		const parsed = JSON.parse(raw) as unknown
		if (
			typeof parsed === 'object' &&
			parsed !== null &&
			!Array.isArray(parsed) &&
			typeof (parsed as { savedAt?: unknown }).savedAt === 'number' &&
			Number.isFinite((parsed as { savedAt: number }).savedAt)
		) {
			return (parsed as { savedAt: number }).savedAt
		}
	} catch {
		// Treat non-JSON entries as oldest so they are pruned first.
	}
	return Number.NEGATIVE_INFINITY
}

export const saveCreatorToken = (address: string, token: string): void => {
	if (typeof window === 'undefined' || !address || !token) return
	const targetKey = `${CREATOR_TOKEN_KEY_PREFIX}${address}`
	try {
		window.localStorage.setItem(targetKey, JSON.stringify({ token, savedAt: Date.now() }))
		const allKeys: Array<string> = []
		for (let i = 0; i < window.localStorage.length; i++) {
			const key = window.localStorage.key(i)
			if (key && key.startsWith(CREATOR_TOKEN_KEY_PREFIX)) {
				allKeys.push(key)
			}
		}
		if (allKeys.length <= MAX_CREATOR_TOKENS) return
		const others = allKeys
			.filter((key) => key !== targetKey)
			.map((key) => ({
				key,
				savedAt: readCreatorTokenSavedAt(window.localStorage.getItem(key)),
			}))
			.sort((a, b) => a.savedAt - b.savedAt)
		const excess = allKeys.length - MAX_CREATOR_TOKENS
		for (let i = 0; i < Math.min(excess, others.length); i++) {
			window.localStorage.removeItem(others[i].key)
		}
	} catch {
		// Ignore storage quota or private mode failures.
	}
}

export const loadCreatorToken = (address: string): string | null => {
	if (typeof window === 'undefined' || !address) return null
	try {
		const raw = window.localStorage.getItem(`${CREATOR_TOKEN_KEY_PREFIX}${address}`)
		if (!raw) return null
		try {
			const parsed = JSON.parse(raw) as unknown
			if (
				typeof parsed === 'object' &&
				parsed !== null &&
				!Array.isArray(parsed) &&
				typeof (parsed as { token?: unknown }).token === 'string'
			) {
				const token = (parsed as { token: string }).token
				return token.length > 0 ? token : null
			}
			return typeof parsed === 'string' && parsed.length > 0 ? parsed : null
		} catch {
			return raw.length > 0 ? raw : null
		}
	} catch {
		return null
	}
}

export const clearRecentQuestions = (): void => {
	if (typeof window !== 'undefined') {
		try {
			window.localStorage.removeItem(RECENT_QUESTIONS_STORAGE_KEY)
		} catch {
			// Ignore storage failures.
		}
	}
}
