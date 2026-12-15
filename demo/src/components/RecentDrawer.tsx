import { isAddress } from '@solana/kit'
import { useState } from 'react'
import type { RecentQuestionEntry } from '../lib/history'
import { ROUTE_LABELS, truncateAddress } from '../lib/types'
import { useDialogFocus } from '../lib/useDialogFocus'
import { StrokeIcon } from './StrokeIcon'

type RecentDrawerProps = {
	open: boolean
	onClose: () => void
	entries: Array<RecentQuestionEntry>
	onOpenQuestion: (address: string) => void
	onClearHistory: () => void
}

export function RecentDrawer({
	open,
	onClose,
	entries,
	onOpenQuestion,
	onClearHistory,
}: RecentDrawerProps) {
	const [addressInput, setAddressInput] = useState('')
	const [inputError, setInputError] = useState<string | null>(null)
	const panelRef = useDialogFocus(open, onClose)

	if (!open) return null

	const handleLookup = (event: React.FormEvent) => {
		event.preventDefault()
		const trimmed = addressInput.trim()
		if (!isAddress(trimmed)) {
			setInputError('Enter a valid Solana devnet Question address.')
			return
		}
		setInputError(null)
		setAddressInput('')
		onOpenQuestion(trimmed)
		onClose()
	}

	return (
		<div
			className="drawer-backdrop"
			role="presentation"
			onClick={(event) => {
				if (event.target === event.currentTarget) onClose()
			}}
		>
			<div
				ref={panelRef}
				className="drawer-panel"
				role="dialog"
				aria-modal="true"
				aria-labelledby="recent-title"
				tabIndex={-1}
			>
				<div className="drawer-header">
					<div>
						<h2 id="recent-title" style={{ fontSize: 'var(--text-xl)' }}>
							Recent Questions
						</h2>
						<p className="field-hint">Saved locally in this browser, or open any devnet Question.</p>
					</div>
					<button
						type="button"
						className="pill-btn compact"
						onClick={onClose}
						aria-label="Close recent drawer"
					>
						<StrokeIcon name="close" size={16} />
					</button>
				</div>

				<div className="drawer-body">
					<form className="field-group" onSubmit={handleLookup}>
						<label className="field-label" htmlFor="lookup-address-input">
							<span>Open Question by address</span>
						</label>
						<div style={{ display: 'flex', gap: '0.5rem' }}>
							<input
								id="lookup-address-input"
								type="text"
								className="text-input mono"
								placeholder="Paste Question address"
								value={addressInput}
								onChange={(event) => {
									setAddressInput(event.target.value)
									if (inputError) setInputError(null)
								}}
							/>
							<button type="submit" className="pill-btn primary compact">
								<StrokeIcon name="magnifier" size={15} />
								<span>Open</span>
							</button>
						</div>
						{inputError && (
							<div className="notice-box error" role="alert">
								<StrokeIcon name="alert" size={16} />
								<span>{inputError}</span>
							</div>
						)}
					</form>

					<div className="field-group">
						<div className="field-label">
							<span>Your recent Questions ({entries.length})</span>
							{entries.length > 0 && (
								<button type="button" className="chip-btn" onClick={onClearHistory}>
									Clear
								</button>
							)}
						</div>

						{entries.length === 0 ? (
							<div className="notice-box">
								<span>Questions you ask or open on this device will appear here.</span>
							</div>
						) : (
							<div className="recent-list">
								{entries.map((entry) => (
									<button
										key={entry.address}
										type="button"
										className="recent-item"
										onClick={() => {
											onOpenQuestion(entry.address)
											onClose()
										}}
									>
										<div style={{ fontWeight: 700, fontSize: 'var(--text-base)' }}>
											{entry.title}
										</div>
										<div
											style={{
												display: 'flex',
												alignItems: 'center',
												justifyContent: 'space-between',
												gap: '0.5rem',
												fontSize: '0.78rem',
												color: 'var(--gray-6)',
											}}
										>
											<span>{ROUTE_LABELS[entry.routeKind]}</span>
											<span className="mono">{truncateAddress(entry.address, 6, 6)}</span>
										</div>
									</button>
								))}
							</div>
						)}
					</div>
				</div>

				<div className="drawer-footer">
					<span className="field-hint">Up to 20 recent Questions stored locally.</span>
					<button type="button" className="pill-btn compact" onClick={onClose}>
						Close
					</button>
				</div>
			</div>
		</div>
	)
}
