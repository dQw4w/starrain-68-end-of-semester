import type { GameFrontend } from './types'
import { singGuess } from './singGuess'

/** Add new games here (key must match the backend GameModule.key). */
export const GAME_FRONTENDS: Record<string, GameFrontend> = {
  [singGuess.key]: singGuess,
}
