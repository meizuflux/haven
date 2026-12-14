// Primary navigation for the operations dashboard. Planning covers the decisions that happen
// before an order; response covers the live activity afterwards. Keeping the structure here, apart
// from the icons, lets the ordering and grouping be tested without a DOM.

export type NavIcon = 'command' | 'alerts' | 'map' | 'families' | 'compare' | 'broadcasts' | 'reports'
export type NavBadge = 'alerts' | 'help'

export type NavItemSpec = {
  to: string
  label: string
  icon: NavIcon
  end?: boolean
  badge?: NavBadge
}

export type NavGroupSpec = {
  label: 'Planning' | 'Response'
  items: NavItemSpec[]
}

export const NAV_GROUPS: NavGroupSpec[] = [
  {
    label: 'Planning',
    items: [
      { to: '/', label: 'Command center', icon: 'command', end: true },
      { to: '/evacuation-preview', label: 'Compare plans', icon: 'compare' },
      { to: '/map', label: 'Operations map', icon: 'map' },
      { to: '/families', label: 'Families', icon: 'families' },
    ],
  },
  {
    label: 'Response',
    items: [
      { to: '/alerts', label: 'Alerts', icon: 'alerts', badge: 'alerts' },
      { to: '/comms/broadcasts', label: 'Broadcasts', icon: 'broadcasts' },
      { to: '/comms/reports', label: 'Family reports', icon: 'reports', badge: 'help' },
    ],
  },
]
