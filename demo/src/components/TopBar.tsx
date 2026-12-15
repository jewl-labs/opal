import type { HealthResponse } from '../lib/api'
import { ROUTE_LABELS, type SigningMode, truncateAddress } from '../lib/types'
import type { StandardWallet, StandardWalletAccount, WalletBalances } from '../lib/wallet'
import type { RouteKind } from '../shared/presets'
import { StrokeIcon } from './StrokeIcon'

type TopBarProps = {
	health: HealthResponse | null
	healthError: string | null
	routeKind: RouteKind
	signingMode: SigningMode
	onChangeSigningMode: (mode: SigningMode) => void
	wallets: Array<StandardWallet>
	selectedWalletName: string | null
	onSelectWalletName: (name: string) => void
	connectedAccount: StandardWalletAccount | null
	walletBalances: WalletBalances | null
	walletBusy: boolean
	walletError: string | null
	onConnectWallet: (wallet?: StandardWallet) => void
	onDisconnectWallet: () => void
	recentCount: number
	onOpenRecent: () => void
	onNavigateHome: () => void
}

const MIN_RECOMMENDED_SOL_LAMPORTS = 10_000_000n // 0.01 SOL

export function TopBar({
	health,
	healthError,
	routeKind,
	signingMode,
	onChangeSigningMode,
	wallets,
	selectedWalletName,
	onSelectWalletName,
	connectedAccount,
	walletBalances,
	walletBusy,
	walletError,
	onConnectWallet,
	onDisconnectWallet,
	recentCount,
	onOpenRecent,
	onNavigateHome,
}: TopBarProps) {
	const currentFee = health?.routeFees[routeKind]
	const requiredFeeMinor = currentFee ? BigInt(currentFee.minorUnits) : 0n
	const lowSol = walletBalances !== null && walletBalances.solLamports < MIN_RECOMMENDED_SOL_LAMPORTS
	const lowUsdc = walletBalances !== null && walletBalances.usdcMinorUnits < requiredFeeMinor

	const solDisplay =
		walletBalances !== null
			? `${(Number(walletBalances.solLamports) / 1e9).toFixed(3).replace(/\.?0+$/, '')} SOL`
			: null

	return (
		<header className="topbar-wrap">
			<nav className="topbar-pill" aria-label="Primary">
				<div className="topbar-brand">
					<a
						href="/"
						className="brand-link"
						aria-label="Opal Demo home"
						onClick={(event) => {
							event.preventDefault()
							onNavigateHome()
						}}
					>
						<img src="/opal.svg" width="201" height="50" alt="Opal" />
					</a>
					<span className="demo-pill">Demo</span>
				</div>

				<div className="topbar-meta">
					<span className="live-chip" title={healthError ?? 'Solana devnet'}>
						<span className={`live-dot${healthError ? ' warn' : ''}`} aria-hidden="true" />
						{healthError ? 'Devnet offline' : 'Devnet live'}
					</span>
					{currentFee && (
						<span className="live-chip" title={`${ROUTE_LABELS[routeKind]} Route Fee`}>
							Fee {currentFee.usdc} USDC
						</span>
					)}
				</div>

				<div className="topbar-actions">
					<button type="button" className="pill-btn compact" onClick={onOpenRecent}>
						<StrokeIcon name="clock" size={16} />
						<span>Recent{recentCount > 0 ? ` (${recentCount})` : ''}</span>
					</button>

					<div className="mode-switch" role="group" aria-label="Signing mode">
						<button
							type="button"
							aria-pressed={signingMode === 'sponsored'}
							onClick={() => onChangeSigningMode('sponsored')}
						>
							Sponsored
						</button>
						<button
							type="button"
							aria-pressed={signingMode === 'wallet'}
							onClick={() => onChangeSigningMode('wallet')}
						>
							Use my wallet
						</button>
					</div>

					{signingMode === 'wallet' && (
						<div className="wallet-cluster">
							{connectedAccount ? (
								<>
									{solDisplay && <span className="balance-chip">{solDisplay}</span>}
									{walletBalances && (
										<span className="balance-chip">{walletBalances.usdcFormatted} USDC</span>
									)}
									<button
										type="button"
										className="pill-btn handle compact"
										onClick={onDisconnectWallet}
										title="Disconnect wallet"
									>
										<StrokeIcon name="wallet" size={15} />
										<span>{truncateAddress(connectedAccount.address)}</span>
									</button>
								</>
							) : wallets.length === 0 ? (
								<span className="balance-chip">No Solana devnet wallet found</span>
							) : (
								<>
									{wallets.length > 1 && (
										<select
											aria-label="Choose wallet"
											className="chip-btn"
											value={selectedWalletName ?? wallets[0].name}
											onChange={(event) => onSelectWalletName(event.target.value)}
										>
											{wallets.map((wallet) => (
												<option key={wallet.name} value={wallet.name}>
													{wallet.name}
												</option>
											))}
										</select>
									)}
									<button
										type="button"
										className="pill-btn secondary compact"
										disabled={walletBusy}
										onClick={() => {
											const chosen =
												wallets.find((w) => w.name === selectedWalletName) ?? wallets[0]
											onConnectWallet(chosen)
										}}
									>
										<StrokeIcon name="wallet" size={16} />
										<span>{walletBusy ? 'Connecting…' : `Connect ${wallets.length === 1 ? wallets[0].name : 'wallet'}`}</span>
									</button>
								</>
							)}
						</div>
					)}
				</div>
			</nav>

			{signingMode === 'wallet' && (walletError || (connectedAccount && (lowSol || lowUsdc))) && (
				<div className="faucet-hint" role="status">
					<span>
						{walletError
							? walletError
							: lowSol && lowUsdc
								? 'Your devnet wallet needs SOL for rent and devnet USDC for the Route Fee.'
								: lowSol
									? 'Your devnet wallet needs SOL for transaction fees and Question account rent.'
									: `Your devnet wallet needs at least ${currentFee?.usdc ?? ''} USDC for this Route Fee.`}
					</span>
					<span className="faucet-links">
						<a href="https://faucet.solana.com" target="_blank" rel="noreferrer">
							Solana devnet faucet <StrokeIcon name="external" size={14} />
						</a>
						<a href="https://faucet.circle.com" target="_blank" rel="noreferrer">
							faucet.circle.com <StrokeIcon name="external" size={14} />
						</a>
					</span>
				</div>
			)}
		</header>
	)
}
