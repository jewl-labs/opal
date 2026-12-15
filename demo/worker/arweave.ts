import { sha256, sha384 } from '@noble/hashes/sha2.js'
import { createKeyPairFromBytes, signBytes } from '@solana/kit'
import { Effect } from 'effect'
import { parseSpecification, type Specification } from '../../workflow/answer-question/specification'
import { ARWEAVE_TX_ID_REGEX, bytesToHex, encodeArweaveTxId } from '../src/shared/opal'
import {
	ArweaveUploadFailedError,
	BadRequestError,
	GatewayUnavailableError,
	SpecificationInvalidError,
} from './errors'
import { ArweaveService, makeLiveArweaveLayer } from './services'

const SOLANA_HEX_SIGNATURE_TYPE = 4
const SIGNATURE_LENGTH = 64
const OWNER_LENGTH = 32

const textEncoder = new TextEncoder()

export type Ans104Tag = { name: string; value: string }

const concatBytes = (parts: ReadonlyArray<Uint8Array>): Uint8Array => {
	let total = 0
	for (const part of parts) total += part.length
	const out = new Uint8Array(total)
	let offset = 0
	for (const part of parts) {
		out.set(part, offset)
		offset += part.length
	}
	return out
}

const uintToLeBytes = (value: number, byteLength: number): Uint8Array => {
	const out = new Uint8Array(byteLength)
	let remaining = value
	for (let i = 0; i < byteLength; i++) {
		out[i] = remaining & 0xff
		remaining = Math.floor(remaining / 256)
	}
	return out
}

/** Encodes a signed integer in Avro ZigZag + varint format as used by ANS-104 tag sections. */
const writeAvroLong = (n: number, out: number[]): void => {
	let zigzag = n >= 0 ? n * 2 : -n * 2 - 1
	while (zigzag >= 0x80) {
		out.push((zigzag & 0x7f) | 0x80)
		zigzag = Math.floor(zigzag / 128)
	}
	out.push(zigzag & 0x7f)
}

export const serializeAns104Tags = (tags: ReadonlyArray<Ans104Tag>): Uint8Array => {
	if (tags.length === 0) return new Uint8Array(0)
	const out: number[] = []
	writeAvroLong(tags.length, out)
	for (const tag of tags) {
		const nameBytes = textEncoder.encode(tag.name)
		const valueBytes = textEncoder.encode(tag.value)
		writeAvroLong(nameBytes.length, out)
		for (const b of nameBytes) out.push(b)
		writeAvroLong(valueBytes.length, out)
		for (const b of valueBytes) out.push(b)
	}
	writeAvroLong(0, out)
	return new Uint8Array(out)
}

type DeepHashChunk = Uint8Array | ReadonlyArray<DeepHashChunk>

const deepHash = (chunk: DeepHashChunk): Uint8Array => {
	if (Array.isArray(chunk)) {
		const listTag = textEncoder.encode(`list${chunk.length}`)
		let acc: Uint8Array = sha384(listTag)
		for (const item of chunk) {
			acc = sha384(concatBytes([acc, deepHash(item)]))
		}
		return acc
	}
	const blob = chunk as Uint8Array
	const blobTag = textEncoder.encode(`blob${blob.byteLength}`)
	return sha384(concatBytes([sha384(blobTag), sha384(blob)]))
}

/**
 * Builds and signs an ANS-104 DataItem using Turbo's Solana scheme (`HexSolanaSigner`,
 * signatureType = 4, signing lowercase UTF-8 hex of the SHA-384 deepHash).
 */
export const buildSignedSolanaDataItem = async (
	data: Uint8Array,
	keypairBytes: Uint8Array,
	tags: ReadonlyArray<Ans104Tag> = [{ name: 'Content-Type', value: 'application/json' }],
): Promise<{ raw: Uint8Array; id: string }> => {
	if (keypairBytes.length !== 64) {
		throw new Error(`Expected 64-byte Solana keypair, got ${keypairBytes.length} bytes`)
	}
	const owner = keypairBytes.subarray(32, 64)
	const serializedTags = serializeAns104Tags(tags)

	const sigDataDigest = deepHash([
		textEncoder.encode('dataitem'),
		textEncoder.encode('1'),
		textEncoder.encode(SOLANA_HEX_SIGNATURE_TYPE.toString()),
		owner,
		new Uint8Array(0),
		new Uint8Array(0),
		serializedTags,
		data,
	])

	// Turbo's HexSolanaSigner signs the lowercase hex string of the deepHash digest.
	const messageToSign = textEncoder.encode(bytesToHex(sigDataDigest))
	const { privateKey } = await createKeyPairFromBytes(keypairBytes)
	const signature = await signBytes(privateKey, messageToSign)
	if (signature.length !== SIGNATURE_LENGTH) {
		throw new Error(`Unexpected Ed25519 signature length: ${signature.length}`)
	}

	const headerSize = 2 + SIGNATURE_LENGTH + OWNER_LENGTH + 1 + 1 + 16 + serializedTags.length
	const raw = new Uint8Array(headerSize + data.length)
	let offset = 0

	raw.set(uintToLeBytes(SOLANA_HEX_SIGNATURE_TYPE, 2), offset)
	offset += 2

	raw.set(signature, offset)
	offset += SIGNATURE_LENGTH

	raw.set(owner, offset)
	offset += OWNER_LENGTH

	// Target not present, anchor not present.
	raw[offset++] = 0
	raw[offset++] = 0

	raw.set(uintToLeBytes(tags.length, 8), offset)
	offset += 8
	raw.set(uintToLeBytes(serializedTags.length, 8), offset)
	offset += 8
	if (serializedTags.length > 0) {
		raw.set(serializedTags, offset)
		offset += serializedTags.length
	}

	raw.set(data, offset)

	const id = encodeArweaveTxId(sha256(signature))
	return { raw, id }
}

export const parseArweaveGateways = (raw: string | undefined): string[] =>
	(raw ?? 'https://arweave.net,https://ar-io.dev')
		.split(',')
		.map((entry) => entry.trim().replace(/\/+$/, ''))
		.filter((entry) => entry.length > 0)

export type UploadedSpecResult = {
	readonly arweaveTxId: string
	readonly length: number
	readonly sha256Hex: string
}

export const uploadSpecEffect = (
	bytes: Uint8Array,
	keypairBytes: Uint8Array,
): Effect.Effect<UploadedSpecResult, ArweaveUploadFailedError, ArweaveService> =>
	Effect.gen(function* () {
		const arweave = yield* ArweaveService
		const { raw, id } = yield* Effect.tryPromise({
			try: () =>
				buildSignedSolanaDataItem(bytes, keypairBytes, [{ name: 'Content-Type', value: 'application/json' }]),
			catch: (thrown) =>
				new ArweaveUploadFailedError({
					message: thrown instanceof Error ? thrown.message : String(thrown),
				}),
		})
		const returnedId = yield* arweave.uploadDataItem(raw, id)
		if (!ARWEAVE_TX_ID_REGEX.test(returnedId)) {
			return yield* Effect.fail(
				new ArweaveUploadFailedError({
					message: `Turbo returned an invalid Arweave transaction ID: ${String(returnedId)}`,
				}),
			)
		}
		return {
			arweaveTxId: returnedId,
			length: bytes.length,
			sha256Hex: bytesToHex(sha256(bytes)),
		}
	})

export const uploadSpecToArweave = (
	bytes: Uint8Array,
	keypairBytes: Uint8Array,
): Promise<UploadedSpecResult> =>
	Effect.runPromise(uploadSpecEffect(bytes, keypairBytes).pipe(Effect.provide(makeLiveArweaveLayer())))

export type GatewayCheckResult = {
	available: boolean
	gateway?: string
	length?: number
	sha256Hex?: string
}

export const checkArweaveGatewayEffect = (
	txId: string,
	gateways: ReadonlyArray<string>,
	expected?: { length: number; sha256Hex: string },
): Effect.Effect<GatewayCheckResult, BadRequestError, ArweaveService> =>
	Effect.gen(function* () {
		if (!ARWEAVE_TX_ID_REGEX.test(txId)) {
			return yield* Effect.fail(new BadRequestError({ message: 'Invalid Arweave transaction ID' }))
		}
		const arweave = yield* ArweaveService
		for (const gateway of gateways) {
			const bytes = yield* arweave.fetchRaw(gateway, txId)
			if (!bytes) continue
			const actualHash = bytesToHex(sha256(bytes))
			if (expected) {
				if (bytes.length === expected.length && actualHash === expected.sha256Hex.toLowerCase()) {
					return { available: true, gateway, length: bytes.length, sha256Hex: actualHash }
				}
				continue
			}
			const parsed = yield* Effect.sync(() => parseSpecification(bytes))
			if (parsed.success) {
				return { available: true, gateway, length: bytes.length, sha256Hex: actualHash }
			}
		}
		return { available: false }
	})

export type FetchedSpec = {
	readonly ok: true
	readonly arweaveTxId: string
	readonly specification: Specification
	readonly length: number
	readonly sha256Hex: string
	readonly gateway: string
}

export const fetchArweaveSpecEffect = (
	txId: string,
	gateways: ReadonlyArray<string>,
): Effect.Effect<FetchedSpec, BadRequestError | SpecificationInvalidError | GatewayUnavailableError, ArweaveService> =>
	Effect.gen(function* () {
		if (!ARWEAVE_TX_ID_REGEX.test(txId)) {
			return yield* Effect.fail(new BadRequestError({ message: 'Invalid Arweave transaction ID' }))
		}
		const arweave = yield* ArweaveService
		let lastInvalidMessage: string | undefined
		for (const gateway of gateways) {
			const bytes = yield* arweave.fetchRaw(gateway, txId)
			if (!bytes) continue
			const check = yield* Effect.sync(() => parseSpecification(bytes))
			if (!check.success) {
				lastInvalidMessage = check.error
				continue
			}
			return {
				ok: true as const,
				arweaveTxId: txId,
				specification: check.specification,
				length: bytes.length,
				sha256Hex: bytesToHex(sha256(bytes)),
				gateway,
			}
		}
		if (lastInvalidMessage) {
			return yield* Effect.fail(
				new SpecificationInvalidError({ status: 422, message: lastInvalidMessage }),
			)
		}
		return yield* Effect.fail(new GatewayUnavailableError({ message: `No gateway served ${txId}` }))
	})
