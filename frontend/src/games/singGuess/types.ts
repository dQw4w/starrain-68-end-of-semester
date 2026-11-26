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
  audio_start_sec: number
  cover_url: string | null
  notes: string
  media?: 'youtube' | 'cover'
}

export interface SGRound {
  id: number
  number: number
  status: RoundStatus
  difficulty: number | null
  singer_team_id: number | null
  singer_player_name: string | null
  opens_at_ms: number | null
  wrong_counts: Record<string, number>
  locked_team_ids: number[]
  max_wrong_cycles: number
  attempts: { team_id: number; player_name: string; correct: boolean }[]
  buzz: { player_id: number; player_name: string; team_id: number } | null
  buzz_list: BuzzEntry[]
  result: {
    reason: 'correct' | 'exhausted' | 'skipped'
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
  max_wrong_cycles: number
  reveal_media: 'youtube' | 'cover'
  auto_pause_on_buzz: boolean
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
  audio_start_sec: number
  cover_url: string | null
  notes: string
  times_played: number
}

export const SG = '/api/admin/games/sing_guess'

export const LANGUAGE_SUGGESTIONS = ['華語', '台語', '粵語', '英文', '日文', '韓文', '其他']
