import type { HealthResponse } from '../lib/api'
import { ROUTE_DESCRIPTIONS, ROUTE_LABELS } from '../lib/types'
import type { RouteKind } from '../shared/presets'

type RouteSelectorProps = {
	routeKind: RouteKind
	health: HealthResponse | null
	onSelectRoute: (route: RouteKind) => void
}

const ROUTES_ORDER: Array<RouteKind> = ['IndependentPanel', 'ReviewedPanel', 'TrustedAttester']

export function RouteSelector({ routeKind, health, onSelectRoute }: RouteSelectorProps) {
	return (
		<div className="route-grid" role="group" aria-label="Select a Route">
			{ROUTES_ORDER.map((kind) => {
				const fee = health?.routeFees[kind]
				return (
					<button
						key={kind}
						type="button"
						className="route-pill"
						aria-pressed={routeKind === kind}
						onClick={() => onSelectRoute(kind)}
					>
						<div className="route-pill-top">
							<span className="route-pill-name">{ROUTE_LABELS[kind]}</span>
							{fee && <span className="route-pill-fee">{fee.usdc} USDC</span>}
						</div>
						<p className="route-pill-desc">{ROUTE_DESCRIPTIONS[kind]}</p>
					</button>
				)
			})}
		</div>
	)
}
