import type { Live } from '../lib/live'
import type { AdminState, Me, PublicState } from '../types'

export interface DisplayViewProps<G = any> {
  state: PublicState
  game: G | null
  live: Live
}

export interface PlayerViewProps<G = any> extends DisplayViewProps<G> {
  me: Me
}

export interface AdminPanelProps<A = any> {
  admin: AdminState
  gameAdmin: A | null
  live: Live
}

/**
 * Frontend half of a game module. Register it in games/registry.tsx with the
 * same key as the backend GameModule.
 */
export interface GameFrontend {
  key: string
  title: string
  emoji: string
  DisplayView: React.ComponentType<DisplayViewProps>
  PlayerView: React.ComponentType<PlayerViewProps>
  AdminPanel: React.ComponentType<AdminPanelProps>
  /** Keep the admin panel mounted (hidden) while other admin tabs are open,
   * e.g. so its audio keeps playing. */
  keepAdminMounted?: boolean
}
