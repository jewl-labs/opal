/**
 * Validates every preset Specification in `demo/src/shared/presets.ts`, uploads
 * each one to Arweave via Turbo, polls Arweave gateways until exact bytes are
 * served, and writes `demo/src/shared/presets-manifest.json`.
 *
 * Run from `demo/` with Bun:
 *   bun run scripts/upload-presets.ts [--keypair <path>]
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { generateKeyPair } from '@solana/kit'
import {
	hashSpecificationBytes,
	PRESET_IDS,
	PRESETS,
	type PresetsManifest,
	serializeSpecification,
} from '../src/shared/presets'
import { uploadSpecToArweave } from '../worker/arweave'

const GATEWAYS = ['https://arweave.net', 'https://ar-io.dev']
const GATEWAY_POLL_MS = 5000
const GATEWAY_TIMEOUT_MS = 10 * 60 * 1000
const GATEWAY_REQUEST_MS = 30 * 1000

const { values: options } = parseArgs({
	options: {
		keypair: { type: 'string' },
	},
})

const loadKeypairBytes = async (): Promise<Uint8Array> => {
	if (options.keypair) {
		const bytes = new Uint8Array(JSON.parse(readFileSync(options.keypair, 'utf8')))
		if (bytes.length !== 64) {
			throw new Error(`Expected 64-byte Solana keypair, got ${bytes.length} bytes`)
		}
		return bytes
	}
	// Generate an ephemeral 64-byte Solana keypair (Turbo uploads <= 100 KiB are free).
	const keypair = await generateKeyPair(true)
	const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', keypair.privateKey))
	const spki = new Uint8Array(await crypto.subtle.exportKey('spki', keypair.publicKey))
	const full = new Uint8Array(64)
	full.set(pkcs8.slice(-32), 0)
	full.set(spki.slice(-32), 32)
	return full
}

const isServedBy = async (gateway: string, txId: string, expected: Uint8Array): Promise<boolean> => {
	try {
		const response = await fetch(`${gateway}/raw/${txId}`, {
			redirect: 'error',
			signal: AbortSignal.timeout(GATEWAY_REQUEST_MS),
		})
		if (!response.ok) return false
		const actual = new Uint8Array(await response.arrayBuffer())
		return actual.length === expected.length && actual.every((b, i) => b === expected[i])
	} catch {
		return false
	}
}

const waitUntilServed = async (txId: string, expected: Uint8Array): Promise<string> => {
	const deadline = Date.now() + GATEWAY_TIMEOUT_MS
	while (Date.now() < deadline) {
		for (const gateway of GATEWAYS) {
			if (await isServedBy(gateway, txId, expected)) {
				return gateway
			}
		}
		await new Promise((resolve) => setTimeout(resolve, GATEWAY_POLL_MS))
	}
	throw new Error(`No gateway served ${txId} within ${GATEWAY_TIMEOUT_MS / 60_000} minutes`)
}

const manifestPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'shared', 'presets-manifest.json')
const keypairBytes = await loadKeypairBytes()

const manifest = {} as PresetsManifest

for (const id of PRESET_IDS) {
	const preset = PRESETS[id]
	const bytes = serializeSpecification(preset.specification)
	const sha256Hex = hashSpecificationBytes(bytes)
	console.log(`Uploading preset "${id}" (${bytes.length} bytes, sha256 ${sha256Hex})...`)

	const { arweaveTxId } = await uploadSpecToArweave(bytes, keypairBytes)
	console.log(`  Uploaded as ${arweaveTxId}; waiting for gateway...`)
	const gateway = await waitUntilServed(arweaveTxId, bytes)
	console.log(`  Served by ${gateway}`)

	manifest[id] = {
		id,
		length: bytes.length,
		sha256Hex,
		arweaveTxId,
	}
}

writeFileSync(manifestPath, `${JSON.stringify(manifest, null, '\t')}\n`)
console.log(`Updated ${manifestPath}`)
