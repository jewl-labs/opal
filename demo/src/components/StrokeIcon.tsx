import { getIconElements, type IconName } from '../lib/icons'

type StrokeIconProps = {
	name: IconName
	size?: number
	className?: string
}

export function StrokeIcon({ name, size = 18, className }: StrokeIconProps) {
	const elements = getIconElements(name)
	return (
		<svg
			width={size}
			height={size}
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.65"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
			className={className}
		>
			{elements.map(([tag, attrs], index) => {
				if (tag === 'circle') {
					return (
						<circle
							key={index}
							cx={attrs.cx}
							cy={attrs.cy}
							r={attrs.r}
						/>
					)
				}
				return <path key={index} d={String(attrs.d ?? '')} />
			})}
		</svg>
	)
}
