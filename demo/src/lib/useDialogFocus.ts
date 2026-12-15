import { type RefObject, useEffect, useRef } from 'react'

const FOCUSABLE_SELECTOR = [
	'a[href]',
	'button:not([disabled])',
	'input:not([disabled]):not([type="hidden"])',
	'select:not([disabled])',
	'textarea:not([disabled])',
	'[tabindex]:not([tabindex="-1"])',
].join(', ')

const isFocusableVisible = (el: HTMLElement): boolean =>
	!el.hasAttribute('hidden') && !el.closest('[hidden]') && el.getAttribute('aria-hidden') !== 'true'

/** Manages dialog focus entry, Tab/Shift+Tab trapping, Escape dismissal, and trigger focus restoration. */
export const useDialogFocus = (open: boolean, onClose: () => void): RefObject<HTMLDivElement | null> => {
	const panelRef = useRef<HTMLDivElement | null>(null)
	const onCloseRef = useRef(onClose)
	onCloseRef.current = onClose

	useEffect(() => {
		if (!open) return

		const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
		const panel = panelRef.current
		panel?.focus()

		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === 'Escape') {
				event.preventDefault()
				onCloseRef.current()
				return
			}
			if (event.key !== 'Tab' || !panel) return

			const focusables = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
				isFocusableVisible,
			)
			if (focusables.length === 0) {
				event.preventDefault()
				panel.focus()
				return
			}

			const first = focusables[0]
			const last = focusables[focusables.length - 1]
			const active = document.activeElement

			if (event.shiftKey) {
				if (active === panel || active === first || !panel.contains(active)) {
					event.preventDefault()
					last.focus()
				}
				return
			}

			if (active === panel || active === last || !panel.contains(active)) {
				event.preventDefault()
				first.focus()
			}
		}

		window.addEventListener('keydown', onKeyDown)
		return () => {
			window.removeEventListener('keydown', onKeyDown)
			if (previousFocus && document.contains(previousFocus)) {
				previousFocus.focus()
			}
		}
	}, [open])

	return panelRef
}
