import { hkdf } from '@noble/hashes/hkdf.js'
import { hmac } from '@noble/hashes/hmac.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { decodeBase64Url, encodeBase64Url } from '../src/shared/opal'

const textEncoder = new TextEncoder()
// A 32-byte token in unpadded base64url.
const BASE64URL_32_REGEX = /^[A-Za-z0-9_-]{43}$/

// Tokens are signed with a key derived from the sponsor's private key, so the private key itself
// is only ever used to sign transactions.
const deriveCreatorTokenKey = (keypairBytes: Uint8Array): Uint8Array =>
	hkdf(sha256, keypairBytes.subarray(0, 32), undefined, textEncoder.encode('opal-demo-creator-token-key-v1'), 32)

const computeCreatorMac = (questionAddress: string, keypairBytes: Uint8Array): Uint8Array =>
	hmac(sha256, deriveCreatorTokenKey(keypairBytes), textEncoder.encode(`opal-demo-creator-token-v1:${questionAddress}`))

/** Signs a per-Question capability token authorizing Demo Reviewer and Attester actions. */
export const signCreatorToken = (questionAddress: string, keypairBytes: Uint8Array): string =>
	encodeBase64Url(computeCreatorMac(questionAddress, keypairBytes))

/** Verifies a per-Question creator token in constant time against the sponsor keypair. */
export const verifyCreatorToken = (questionAddress: string, token: string, keypairBytes: Uint8Array): boolean => {
	if (!BASE64URL_32_REGEX.test(token)) {
		return false
	}
	const provided = decodeBase64Url(token)
	const expected = computeCreatorMac(questionAddress, keypairBytes)
	let diff = 0
	for (let i = 0; i < expected.length; i++) {
		diff |= provided[i] ^ expected[i]
	}
	return diff === 0
}
