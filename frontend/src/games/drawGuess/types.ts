export const DG = '/api/admin/games/draw_guess'

export type DGTeamStatus = 'guessing' | 'pending' | 'correct' | 'out' | 'dq' | 'absent'

export interface DGAttempt {
  verdict: 'pending' | 'correct' | 'wrong'
  auto: boolean
  by_host: boolean
  after_ms: number | null
  // Only for the host, or once the answer is revealed:
  id?: number
  text?: string
  player_name?: string
}

export interface DGTeam {
  team_id: number
  guesser_player_id: number | null
  guesser_name: string | null
  dq: boolean
  status: DGTeamStatus
  attempts: DGAttempt[]
  attempt_no: number | null
  correct_after_ms: number | null
  rank: number | null
  points: number
  bonus: number
  /** Got it right, but a guess submitted earlier is still waiting for the
   *  host: rank and points aren't released yet (hidden from public views). */
  held: boolean
}

export interface DGQuestion {
  id: number
  number: number
  status: 'ready' | 'active' | 'revealed'
  started_at_ms: number | null
  ends_at_ms: number | null
  max_attempts: number
  word: string | null // public: only after the reveal
  /** 分類提示: the word bank category, public once started if enabled (host: always). */
  category: string | null
  aliases: string[] | null // host only
  teams: DGTeam[]
}

export interface DGPublic {
  question: DGQuestion | null
  question_count: number
}

export interface DGConfig {
  max_attempts: number
  attempt_points: number[]
  rank_bonus: number[]
  time_limit_sec: number
  auto_exact: boolean
  auto_reveal: boolean
  category_hint: boolean
}

export interface DGAdmin {
  question: DGQuestion | null
  config: DGConfig
  word_count: number
  history: { id: number; number: number; word: string; status: string; points: Record<string, number> }[]
}

/** Sent to each phone privately: drawers get the word, the guesser doesn't. */
export interface DGPrivate {
  question_id: number | null
  role?: 'guesser' | 'drawer'
  word?: string | null
  team_guesses?: { text: string; verdict: DGAttempt['verdict']; by_host: boolean }[]
}

export interface WordRow {
  id: number
  word: string
  aliases: string[]
  category: string
  times_used: number
}

export function fmtElapsed(ms: number | null | undefined) {
  if (ms == null) return ''
  const s = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

export function fmtSeconds(ms: number | null | undefined) {
  return ms == null ? '' : `${(ms / 1000).toFixed(1)} 秒`
}

export const STATUS_TEXT: Record<DGTeamStatus, string> = {
  guessing: '作畫中',
  pending: '等待判定…',
  correct: '答對！',
  out: '機會用完',
  dq: '違規 DQ',
  absent: '沒有隊員',
}
