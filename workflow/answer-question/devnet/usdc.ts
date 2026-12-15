import { findAssociatedTokenPda, TOKEN_PROGRAM_ADDRESS } from '@solana-program/token'
import { type Address, address } from '@solana/kit'

export const DEVNET_USDC = address('4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU')

const USDC_DECIMALS = 6

const BASE_UNITS_PER_USDC = 10n ** BigInt(USDC_DECIMALS)

const USDC_AMOUNT = new RegExp(`^(\\d+)(?:\\.(\\d{1,${USDC_DECIMALS}}))?$`)

/** Returns an amount of USDC in its base units, or throws unless it is a number of USDC with at most 6 decimals. */
export const parseUsdc = (amount: string) => {
	const match = USDC_AMOUNT.exec(amount)
	if (match === null) {
		throw new Error(`${amount} isn't an amount of USDC, such as 0.25`)
	}
	return BigInt(match[1] + (match[2] ?? '').padEnd(USDC_DECIMALS, '0'))
}

/** Writes an amount of USDC in base units as USDC, such as 0.25 or, for a balance that fell, -0.25. */
export const formatUsdc = (baseUnits: bigint): string => {
	if (baseUnits < 0n) {
		return `-${formatUsdc(-baseUnits)}`
	}
	const fraction = (baseUnits % BASE_UNITS_PER_USDC).toString().padStart(USDC_DECIMALS, '0')
	// Trims trailing zeros down to cents, so 0.1 USDC reads 0.10 and 1 USDC 1.00.
	return `${baseUnits / BASE_UNITS_PER_USDC}.${fraction.replace(new RegExp(`0{1,${USDC_DECIMALS - 2}}$`), '')}`
}

export const findUsdcAccount = async (owner: Address, mint: Address = DEVNET_USDC) => {
	const [tokenAccount] = await findAssociatedTokenPda({
		owner,
		mint,
		tokenProgram: TOKEN_PROGRAM_ADDRESS,
	})
	return tokenAccount
}
