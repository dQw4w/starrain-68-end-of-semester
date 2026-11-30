import type { GameFrontend } from '../types'
import { DrawGuessAdmin } from './AdminPanel'
import { DrawGuessDisplay } from './DisplayView'
import { DrawGuessPlayer } from './PlayerView'

export const drawGuess: GameFrontend = {
  key: 'draw_guess',
  title: '你畫我猜',
  emoji: '✏️',
  DisplayView: DrawGuessDisplay,
  PlayerView: DrawGuessPlayer,
  AdminPanel: DrawGuessAdmin,
}
