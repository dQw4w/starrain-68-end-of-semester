import type { GameFrontend } from '../types'
import { SingGuessAdmin } from './AdminPanel'
import { SingGuessDisplay } from './DisplayView'
import { SingGuessPlayer } from './PlayerView'

export const singGuess: GameFrontend = {
  key: 'sing_guess',
  title: '你唱我猜',
  emoji: '🎤',
  DisplayView: SingGuessDisplay,
  PlayerView: SingGuessPlayer,
  AdminPanel: SingGuessAdmin,
}
