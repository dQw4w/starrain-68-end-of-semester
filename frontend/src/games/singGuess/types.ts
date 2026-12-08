export type RoundStatus = 'ready' | 'open' | 'judging' | 'revealed'

export interface BuzzEntry {
  player_id: number
  player_name: string
  team_id: number
  delta_ms: number
}

export interface RevealSong {
  id: number
  title: string
  artist: string
  language: string
  difficulty: number
  youtube_id: string | null
  video_start_sec: number
  audio_url: string | null
  has_audio: boolean
  /** 公布答案時開始播放的秒數; null = same as the guessing start. */
  reveal_start_sec: number | null
  cover_url: string | null
  notes: string
  media?: 'youtube' | 'cover'
}

export interface SGRound {
  id: number
  number: number
  status: RoundStatus
  difficulty: number | null
  /** The song's language: a public hint once the song plays (null while 'ready'). */
  language: string | null
  singer_team_id: number | null
  /** The singer hears the song, so their phone can't buzz. */
  singer_player_id: number | null
  singer_player_name: string | null
  /** 'team': the singing team picks its singer (我來唱); 'rotate': assigned automatically. */
  singer_mode: 'team' | 'rotate'
  opens_at_ms: number | null
  wrong_counts: Record<string, number>
  /** Teams out of attempts for this question. */
  locked_team_ids: number[]
  /** Team id -> song-clock ms when that team may buzz again (after a wrong answer). */
  cooldown_until_song: Record<string, number>
  /** Song clock: base_ms + time since started_ms; started_ms null = frozen (a buzz is being judged). */
  song_clock: { base_ms: number; started_ms: number | null }
  max_attempts: number
  cooldown_sec: number
  attempts: { team_id: number; player_name: string; correct: boolean }[]
  buzz: { player_id: number; player_name: string; team_id: number } | null
  buzz_list: BuzzEntry[]
  result: {
    reason: 'correct' | 'exhausted' | 'skipped' | 'cheat'
    winner_team_id: number | null
    winner_player_name: string | null
    points: number
    bonus: number
  } | null
  song: RevealSong | null
}

export interface SGPublic {
  round: SGRound | null
  round_count: number
}

export interface SGConfig {
  scoring_mode: 'flat' | 'difficulty'
  flat_points: number
  difficulty_points: Record<string, number>
  singer_bonus: number
  max_attempts: number
  wrong_cooldown_sec: number
  reveal_media: 'youtube' | 'cover'
  auto_pause_on_buzz: boolean
  singer_mode: 'team' | 'rotate'
  language_hint: boolean
}

export interface SGHistoryRow {
  id: number
  number: number
  status: RoundStatus
  reveal_reason: string | null
  winner_team_id: number | null
  winner_player_name: string | null
  points_awarded: number
  bonus_awarded: number
  singer_team_id: number | null
  title: string | null
  artist: string | null
  difficulty: number | null
}

export interface SGAdmin {
  public: SGPublic
  config: SGConfig
  current_song: RevealSong | null
  next_singer_team_id: number | null
  /** Per team id: who sings next in rotation if the host doesn't choose. */
  next_singers: Record<string, { id: number; name: string }>
  can_undo: boolean
  song_count: number
  history: SGHistoryRow[]
  buzz_window_ms: number
  open_delay_ms: number
}

export interface SongRow {
  id: number
  title: string
  artist: string
  language: string
  difficulty: number
  youtube_id: string | null
  video_start_sec: number
  has_audio: boolean
  /** 公布答案時開始播放的秒數; null = same as the guessing start. */
  reveal_start_sec: number | null
  cover_url: string | null
  notes: string
  times_played: number
}

export const SG = '/api/admin/games/sing_guess'

export const LANGUAGE_SUGGESTIONS = ['華語', '台語', '粵語', '英文', '日文', '韓文', '其他']
