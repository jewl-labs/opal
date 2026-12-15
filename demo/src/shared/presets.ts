import { sha256 } from '@noble/hashes/sha2.js'
import { MAX_SPECIFICATION_LENGTH } from '../../../workflow/answer-question/opal-client/constants/opal'
import type { RouteConfig } from '../../../workflow/answer-question/opal-client/types/routeConfig'
import { parseSpecification, type Specification } from '../../../workflow/answer-question/specification'

export type RouteKind = RouteConfig['__kind']

export type PresetId =
	| 'world-cup-2026'
	| 'paris-cdg-april-2026'
	| 'nba-finals-2026'
	| 'rain-paris-2030'
	| 'friday-demo-ship'
	| 'office-chess-match'

export type Preset = {
	id: PresetId
	label: string
	summary: string
	specification: Specification
}

export type PresetManifestEntry = {
	id: PresetId
	length: number
	sha256Hex: string
	arweaveTxId: string | null
}

export type PresetsManifest = Record<PresetId, PresetManifestEntry>

export const PRESETS: Record<PresetId, Preset> = {
	'world-cup-2026': {
		id: 'world-cup-2026',
		label: '2026 FIFA World Cup',
		summary: 'Settled multi-Outcome sports Question',
		specification: {
			version: 1,
			title: 'Who won the 2026 FIFA World Cup?',
			outcomes: [
				{ name: 'Spain' },
				{ name: 'Argentina' },
				{ name: 'France' },
				{ name: 'Brazil' },
				{ name: 'Other', description: 'Any other national team, or no champion crowned' },
			],
			rules:
				"Resolves to the men's national team that won the 2026 FIFA World Cup final, played in July 2026, as recorded by FIFA, including on penalties.",
		},
	},
	'paris-cdg-april-2026': {
		id: 'paris-cdg-april-2026',
		label: 'Paris CDG temperature',
		summary: 'Daily maximum temperature at Paris CDG on April 15, 2026',
		specification: {
			version: 1,
			title: 'What was the highest temperature at Paris CDG on April 15, 2026?',
			outcomes: [
				{ name: '18°C or below' },
				{ name: '19°C to 20°C' },
				{ name: '21°C' },
				{ name: '22°C or above' },
			],
			rules:
				'Resolves to the daily maximum temperature recorded at the Paris-Charles de Gaulle Airport (CDG) weather station on April 15, 2026, rounded to the nearest whole degree Celsius.',
		},
	},
	'nba-finals-2026': {
		id: 'nba-finals-2026',
		label: '2026 NBA Finals',
		summary: 'Settled multi-Outcome basketball Question',
		specification: {
			version: 1,
			title: 'Who won the 2026 NBA Finals?',
			outcomes: [
				{ name: 'New York Knicks' },
				{ name: 'San Antonio Spurs' },
				{ name: 'Oklahoma City Thunder' },
				{ name: 'Other', description: 'Any other team, or no champion crowned' },
			],
			rules:
				'Resolves to the team that won the 2026 NBA Finals series concluding the 2025-26 NBA season, as recorded by the NBA.',
		},
	},
	'rain-paris-2030': {
		id: 'rain-paris-2030',
		label: 'Rain in Paris (2030)',
		summary: 'Future unsettled Question to test Unknown picks and Deadline',
		specification: {
			version: 1,
			title: 'Will it rain in Paris on 1 January 2030?',
			outcomes: [{ name: 'Yes' }, { name: 'No' }],
			rules:
				'Resolves Yes if Météo-France records measurable precipitation at Paris-Montsouris on 1 January 2030. Resolves No otherwise.',
		},
	},
	'friday-demo-ship': {
		id: 'friday-demo-ship',
		label: 'Friday demo ship',
		summary: 'Internal release check decided by the named Attester',
		specification: {
			version: 1,
			title: 'Did our team ship the Friday demo on time?',
			outcomes: [{ name: 'Yes' }, { name: 'No' }, { name: 'Moved to Monday' }],
			rules: "The named Attester declares the outcome based on the team's internal release log.",
		},
	},
	'office-chess-match': {
		id: 'office-chess-match',
		label: 'Office chess match',
		summary: 'Private match decided by the named Attester',
		specification: {
			version: 1,
			title: "Who won Friday's office chess match?",
			outcomes: [{ name: 'Alice' }, { name: 'Bob' }, { name: 'Draw' }],
			rules: 'The named Attester declares the winner of the Friday office chess match.',
		},
	},
}

export const PRESET_IDS = Object.keys(PRESETS) as Array<PresetId>

export const ROUTE_PRESETS: Record<
	RouteKind,
	{ defaultPresetId: PresetId; optionalPresetIds: ReadonlyArray<PresetId> }
> = {
	IndependentPanel: {
		defaultPresetId: 'world-cup-2026',
		optionalPresetIds: ['paris-cdg-april-2026', 'nba-finals-2026', 'rain-paris-2030'],
	},
	ReviewedPanel: {
		defaultPresetId: 'paris-cdg-april-2026',
		optionalPresetIds: ['world-cup-2026', 'nba-finals-2026', 'rain-paris-2030'],
	},
	TrustedAttester: {
		defaultPresetId: 'friday-demo-ship',
		optionalPresetIds: ['office-chess-match'],
	},
}

const textEncoder = new TextEncoder()

export type SpecificationValidationResult =
	| { success: true; specification: Specification; bytes: Uint8Array }
	| { success: false; error: string; byteLength: number }

/** Converts a UI draft into a canonical Specification object, omitting empty Outcome descriptions. */
export const draftToSpecification = (draft: {
	title: string
	outcomes: ReadonlyArray<{ name: string; description?: string }>
	rules: string
}): Specification => ({
	version: 1,
	title: draft.title,
	outcomes: draft.outcomes.map((outcome) =>
		outcome.description !== undefined && outcome.description !== ''
			? { name: outcome.name, description: outcome.description }
			: { name: outcome.name },
	),
	rules: draft.rules,
})

/** Validates and canonicalizes an untrusted Specification payload, checking size bounds before parsing. */
export const validateAndSerializeSpecification = (input: unknown): SpecificationValidationResult => {
	let rawJson: string | undefined
	try {
		rawJson = JSON.stringify(input)
	} catch (thrown) {
		return {
			success: false,
			error: thrown instanceof Error ? thrown.message : 'Specification must be valid JSON',
			byteLength: 0,
		}
	}
	if (rawJson === undefined) {
		return {
			success: false,
			error: 'Specification must be a JSON object',
			byteLength: 0,
		}
	}

	const rawBytes = textEncoder.encode(rawJson)
	if (rawBytes.length > MAX_SPECIFICATION_LENGTH * 4) {
		return {
			success: false,
			error: `Specification is ${rawBytes.length} bytes, over Opal's ${MAX_SPECIFICATION_LENGTH}-byte limit`,
			byteLength: rawBytes.length,
		}
	}

	const parsed = JSON.parse(rawJson) as unknown
	let candidate: unknown = parsed
	if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
		const record = parsed as Record<string, unknown>
		if (Array.isArray(record.outcomes) && record.outcomes.length <= 64) {
			candidate = {
				...record,
				outcomes: record.outcomes.map((outcome) => {
					if (typeof outcome === 'object' && outcome !== null && !Array.isArray(outcome)) {
						const { description, ...rest } = outcome as Record<string, unknown>
						if (description === '') {
							return rest
						}
					}
					return outcome
				}),
			}
		}
	}

	const bytes = textEncoder.encode(JSON.stringify(candidate))
	if (bytes.length > MAX_SPECIFICATION_LENGTH) {
		return {
			success: false,
			error: `Specification is ${bytes.length} bytes, over Opal's ${MAX_SPECIFICATION_LENGTH}-byte limit`,
			byteLength: bytes.length,
		}
	}

	const check = parseSpecification(bytes)
	if (!check.success) {
		return {
			success: false,
			error: check.error,
			byteLength: bytes.length,
		}
	}

	const canonicalBytes = textEncoder.encode(JSON.stringify(draftToSpecification(check.specification)))
	if (canonicalBytes.length > MAX_SPECIFICATION_LENGTH) {
		return {
			success: false,
			error: `Specification is ${canonicalBytes.length} bytes, over Opal's ${MAX_SPECIFICATION_LENGTH}-byte limit`,
			byteLength: canonicalBytes.length,
		}
	}

	return {
		success: true,
		specification: check.specification,
		bytes: canonicalBytes,
	}
}

/** Serializes a Specification to deterministic canonical UTF-8 JSON bytes and checks Opal's rules. */
export const serializeSpecification = (spec: Specification): Uint8Array => {
	const result = validateAndSerializeSpecification(spec)
	if (!result.success) {
		throw new Error(result.error)
	}
	return result.bytes
}

export const hashSpecificationBytes = (bytes: Uint8Array): string =>
	Array.from(sha256(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('')
