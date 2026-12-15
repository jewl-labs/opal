import {
	Add01Icon,
	AlertCircleIcon,
	ArrowDown01Icon,
	ArrowLeft02Icon,
	ArrowReloadHorizontalIcon,
	ArrowRight01Icon,
	ArrowRight02Icon,
	ArrowUpRight01Icon,
	BookOpen01Icon,
	Cancel01Icon,
	Clock01Icon,
	CommandLineIcon,
	Copy01Icon,
	Delete02Icon,
	Edit02Icon,
	File01Icon,
	Link01Icon,
	Menu01Icon,
	Search01Icon,
	SlidersHorizontalIcon,
	Tick02Icon,
	Wallet01Icon,
} from '@hugeicons/core-free-icons'

const icons = {
	add: Add01Icon,
	alert: AlertCircleIcon,
	bars: Menu01Icon,
	book: BookOpen01Icon,
	clock: Clock01Icon,
	close: Cancel01Icon,
	copy: Copy01Icon,
	delete: Delete02Icon,
	'down-caret': ArrowDown01Icon,
	edit: Edit02Icon,
	external: ArrowUpRight01Icon,
	file: File01Icon,
	'left-arrow': ArrowLeft02Icon,
	link: Link01Icon,
	magnifier: Search01Icon,
	refresh: ArrowReloadHorizontalIcon,
	'right-arrow': ArrowRight02Icon,
	'right-caret': ArrowRight01Icon,
	sliders: SlidersHorizontalIcon,
	terminal: CommandLineIcon,
	tick: Tick02Icon,
	wallet: Wallet01Icon,
} as const

export type IconName = keyof typeof icons

export type IconElement = readonly [string, Record<string, string | number | undefined>]

export const getIconElements = (name: IconName): ReadonlyArray<IconElement> =>
	icons[name] as unknown as ReadonlyArray<IconElement>
