import type { Live } from '../../lib/live'
import type { SGRound } from './types'

/**
 * How much of the song has played with buzzing open (ms). It runs while the
 * round is open and stands still while a buzz is being judged.
 */
export function songNow(round: SGRound, live: Live): number {
  const { base_ms, started_ms } = round.song_clock
  return round.status === 'open' && started_ms ? base_ms + Math.max(0, live.clock.serverNow() - started_ms) : base_ms
}

/** Seconds of song (rounded up) until the team may buzz again, or 0. */
export function cooldownLeft(round: SGRound, teamId: number, live: Live): number {
  const until = round.cooldown_until_song?.[String(teamId)]
  if (until == null) return 0
  return Math.max(0, Math.ceil((until - songNow(round, live)) / 1000))
}

export const hasCooldowns = (round: SGRound) => Object.keys(round.cooldown_until_song ?? {}).length > 0
