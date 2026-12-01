import type { PublicState, Team } from '../types'

export const PODIUM = '__podium'
export const isPodium = (key: string | null | undefined) => key === PODIUM || !!key?.startsWith(`${PODIUM}:`)
/** "__podium:draw_guess" -> "draw_guess" (one game's podium, separate scoring). */
export const podiumGame = (key: string | null | undefined) => (key?.startsWith(`${PODIUM}:`) ? key.slice(PODIUM.length + 1) : null)

export interface ScoreView {
  /** Teams whose `score` is what this screen shows and ranks by. */
  teams: Team[]
  /** Separate scoring: the game whose scoreboard this is. */
  gameKey: string | null
  /** Separate scoring with no game on screen (lobby): show every game's score. */
  perGame: boolean
}

/**
 * Which scores a screen shows. "combined": everyone's total. "separate": the
 * game on screen (or whose podium is on screen); in the lobby, each game's
 * score side by side.
 */
export function scoreView(state: PublicState): ScoreView {
  const active = state.active_game
  const byGame = (key: string): ScoreView => ({
    teams: state.teams.map((t) => ({ ...t, score: t.scores_by_game[key] ?? 0 })),
    gameKey: key,
    perGame: false,
  })
  const podiumKey = podiumGame(active)
  if (podiumKey) return byGame(podiumKey) // a game's own podium always shows that game
  if (state.score_mode !== 'separate') return { teams: state.teams, gameKey: null, perGame: false }
  if (active && state.games.some((g) => g.key === active)) return byGame(active)
  return { teams: state.teams, gameKey: null, perGame: true }
}
