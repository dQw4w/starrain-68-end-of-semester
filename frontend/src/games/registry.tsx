import type { GameFrontend } from './types'
import { drawGuess } from './drawGuess'
import { singGuess } from './singGuess'

/** Add new games here (key must match the backend GameModule.key). */
export const GAME_FRONTENDS: Record<string, GameFrontend> = {
  [drawGuess.key]: drawGuess,
  [singGuess.key]: singGuess,
}
