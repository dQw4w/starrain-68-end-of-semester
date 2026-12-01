export interface Team {
  id: number
  name: string
  color: string
  sort_order: number
  player_count: number
  score: number
  scores_by_game: Record<string, number>
}

export interface GameInfo {
  key: string
  title: string
}

/** Sent to displays + player phones. `game` is the active game's own state. */
export interface PublicState {
  event_title: string
  score_mode: 'combined' | 'separate'
  join_url: string
  join_url_custom: string
  active_game: string | null
  games: GameInfo[]
  teams: Team[]
  game: unknown
  server_ms: number
}

export interface AdminPlayer {
  id: number
  name: string
  team_id: number
  online: boolean
  created_at: string
}

export interface AdminState extends PublicState {
  players: AdminPlayer[]
  games_admin: Record<string, unknown>
}

export interface Me {
  id: number
  name: string
  team_id: number
  team_name: string
  team_color: string
}

export interface ScoreEvent {
  id: number
  team_id: number
  game_key: string
  points: number
  reason: string
  note: string
  created_at: string
}
