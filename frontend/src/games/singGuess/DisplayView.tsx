import { useEffect, useRef, useState } from 'react'
import { Stars } from '../../components/Stars'
import { TeamChip, teamById } from '../../components/TeamChip'
import { YouTubePlayer, type YouTubeHandle } from '../../components/YouTubePlayer'
import { useTicker, type Live } from '../../lib/live'
import { sfx } from '../../lib/sfx'
import type { Team } from '../../types'
import type { DisplayViewProps } from '../types'
import { cooldownLeft, hasCooldowns } from './cooldown'
import type { RevealSong, SGPublic, SGRound } from './types'
import { SingerRules } from './SingerRules'

function useSoundCues(round: SGRound | null | undefined) {
  const prev = useRef<{ id: number; status: string; attempts: number } | null>(null)
  useEffect(() => {
    if (!round) return
    const p = prev.current
    prev.current = { id: round.id, status: round.status, attempts: round.attempts.length }
    if (!p || p.id !== round.id) return
    if (round.attempts.length > p.attempts) {
      const last = round.attempts[round.attempts.length - 1]
      last.correct ? sfx.correct() : sfx.wrong()
    } else if (round.status === 'judging' && p.status !== 'judging') sfx.buzz()
  }, [round])
}

function RoundTitle({ round, teams }: { round: SGRound; teams: Team[] }) {
  const singer = teamById(teams, round.singer_team_id)
  return (
    <div className="flex flex-col items-center gap-[1vw]">
      <div className="text-[3vw] font-bold text-slate-300">第 {round.number} 題</div>
      <div className="flex items-center gap-[2vw]">
        <Stars value={round.difficulty} className="text-[5vw] leading-none" />
        {round.language && (
          <span className="rounded-full bg-slate-700/80 px-[1.6vw] py-[0.4vw] text-[3vw] font-black leading-tight text-white">{round.language}</span>
        )}
      </div>
      {singer && (
        <div className="text-[2vw] text-slate-300">
          演唱：<TeamChip team={singer} className="text-[2vw]" />
          {round.singer_player_name && <span className="ml-3 font-bold text-white">{round.singer_player_name}</span>}
        </div>
      )}
    </div>
  )
}

function TeamStatus({ round, teams, live }: { round: SGRound; teams: Team[]; live: Live }) {
  useTicker(250, hasCooldowns(round))
  return (
    <div className="flex flex-wrap justify-center gap-[1.2vw]">
      {teams.map((t) => {
        const wrong = round.wrong_counts[String(t.id)] ?? 0
        const out = round.locked_team_ids.includes(t.id)
        const cool = cooldownLeft(round, t.id, live)
        return (
          <div
            key={t.id}
            className={`rounded-xl px-[1.4vw] py-[0.6vw] text-[1.8vw] font-bold text-white transition ${out ? 'opacity-30 grayscale' : cool ? 'opacity-60' : ''}`}
            style={{ backgroundColor: t.color }}
          >
            {t.name}
            {wrong > 0 && <span className="ml-2 text-rose-200">{'✘'.repeat(wrong)}</span>}
            {out && <span className="ml-2 text-[1.3vw]">出局</span>}
            {!out && cool > 0 && <span className="ml-2 font-mono text-[1.4vw] tabular-nums">⏳{cool}</span>}
          </div>
        )
      })}
    </div>
  )
}

function OpenBanner({ round, live }: { round: SGRound; live: Live }) {
  const remaining = (round.opens_at_ms ?? 0) - live.clock.serverNow()
  useTicker(100, remaining > -500)
  const wasWaiting = useRef(remaining > 0)
  useEffect(() => {
    if (remaining <= 0 && wasWaiting.current) {
      wasWaiting.current = false
      sfx.open()
    }
  }, [remaining])
  if (remaining > 0)
    return <div className="text-[5vw] font-black text-slate-300 tabular-nums">準備… {(remaining / 1000).toFixed(1)}</div>
  return <div className="animate-pulse text-[6vw] font-black text-amber-300">搶答開放中！</div>
}

function Judging({ round, teams }: { round: SGRound; teams: Team[] }) {
  const team = teamById(teams, round.buzz?.team_id)
  const others = round.buzz_list.slice(1, 6)
  return (
    <div className="flex w-full flex-col items-center gap-[1.2vw]">
      <div
        className="animate-pop flex w-[80%] flex-col items-center rounded-[3vw] px-[4vw] py-[1.5vw] text-white shadow-2xl"
        style={{ backgroundColor: team?.color ?? '#475569' }}
      >
        <div className="text-[2.4vw] font-bold opacity-90">{team?.name ?? '—'} 搶答！</div>
        <div className="text-[7.5vw] font-black leading-tight">{round.buzz?.player_name}</div>
      </div>
      {others.length > 0 && (
        <div className="flex flex-wrap justify-center gap-[1.5vw] text-[1.6vw] text-slate-300">
          {others.map((b) => (
            <span key={b.player_id}>
              <span className="mr-1 inline-block h-[1vw] w-[1vw] rounded-full align-middle" style={{ backgroundColor: teamById(teams, b.team_id)?.color }} />
              {b.player_name} <span className="tabular-nums text-slate-500">+{(b.delta_ms / 1000).toFixed(3)}s</span>
            </span>
          ))}
        </div>
      )}
    </div>
  )
}

function RevealMedia({ song, live }: { song: RevealSong; live: Live }) {
  const yt = useRef<YouTubeHandle>(null)
  const audio = useRef<HTMLAudioElement>(null)
  const useYoutube = song.media === 'youtube' && !!song.youtube_id
  const [autoMuted, setAutoMuted] = useState(false)
  // Reveal can jump straight to the chorus; otherwise reuse the guessing start.
  const start = song.reveal_start_sec ?? song.video_start_sec

  // A click anywhere on the projector counts as a gesture: use it to unmute.
  useEffect(() => {
    if (!autoMuted) return
    const onClick = () => yt.current?.setMuted(false)
    window.addEventListener('pointerdown', onClick)
    return () => window.removeEventListener('pointerdown', onClick)
  }, [autoMuted])

  useEffect(
    () =>
      live.subscribe((msg) => {
        if (msg.type !== 'display_cmd') return
        const a = audio.current
        switch (msg.action) {
          case 'play':
            yt.current?.play()
            void a?.play()
            break
          case 'pause':
            yt.current?.pause()
            a?.pause()
            break
          case 'restart':
            yt.current?.seek(start)
            yt.current?.play()
            if (a) {
              a.currentTime = start
              void a.play()
            }
            break
          case 'mute':
          case 'unmute':
            yt.current?.setMuted(msg.action === 'mute')
            if (a) a.muted = msg.action === 'mute'
            break
        }
      }),
    [live, start],
  )

  if (useYoutube)
    return (
      <div className="relative aspect-video w-full overflow-hidden rounded-2xl bg-black shadow-2xl">
        <YouTubePlayer
          ref={yt}
          videoId={song.youtube_id!}
          start={start}
          autoplay
          controls={false}
          onAutoMuted={setAutoMuted}
          className="h-full w-full"
        />
        {autoMuted && (
          <div className="absolute bottom-[1vw] left-[1vw] rounded-full bg-black/70 px-[1vw] py-[0.4vw] text-[1.1vw] text-amber-300">
            🔇 瀏覽器擋住了聲音 — 點一下投影幕，或由主持人按「取消靜音」
          </div>
        )}
      </div>
    )
  return (
    <div className="flex aspect-video w-full items-center justify-center overflow-hidden rounded-2xl bg-slate-800 shadow-2xl">
      {song.cover_url ? (
        <img src={song.cover_url} alt="" className="h-full w-full object-contain" />
      ) : (
        <div className="text-[8vw]">🎵</div>
      )}
      {song.audio_url && (
        <audio
          ref={audio}
          src={song.audio_url}
          autoPlay
          onLoadedMetadata={(e) => {
            const a = e.currentTarget
            a.currentTime = start
            // autoPlay can lose the race with the seek; ask again explicitly.
            void a.play().catch(() => {})
          }}
        />
      )}
    </div>
  )
}

function Reveal({ round, teams, live }: { round: SGRound; teams: Team[]; live: Live }) {
  const song = round.song
  const res = round.result
  const winner = teamById(teams, res?.winner_team_id)
  const singer = teamById(teams, round.singer_team_id)
  return (
    <div className="grid w-full grid-cols-[3fr_2fr] items-center gap-[3vw]">
      {song ? <RevealMedia song={song} live={live} /> : <div />}
      <div className="flex flex-col gap-[1.5vw]">
        <div className="text-[1.8vw] text-slate-400">第 {round.number} 題 答案</div>
        <div className="animate-pop text-[4.5vw] font-black leading-tight">{song?.title ?? '（歌曲已刪除）'}</div>
        {song?.artist && <div className="text-[2.6vw] text-slate-300">{song.artist}</div>}
        <div className="flex items-center gap-3 text-[1.6vw] text-slate-400">
          <Stars value={song?.difficulty} />
          {song?.language && <span>{song.language}</span>}
        </div>
        <div className="mt-[1vw] rounded-2xl bg-slate-800/80 p-[1.5vw] text-[2.2vw]">
          {res?.reason === 'correct' && winner ? (
            <div>
              <TeamChip team={winner} className="text-[2.2vw]" /> <b>{res.winner_player_name}</b> 答對！
              <div className="mt-2 font-black text-emerald-300">+{res.points}</div>
              {res.bonus > 0 && singer && (
                <div className="mt-2 text-[1.8vw] text-amber-300">
                  演唱加分 <TeamChip team={singer} className="text-[1.6vw]" /> +{res.bonus}
                </div>
              )}
            </div>
          ) : res?.reason === 'cheat' ? (
            <div className="text-rose-300">🚫 演唱者違規，本題跳過、不計分</div>
          ) : res?.reason === 'exhausted' ? (
            <div className="text-rose-300">所有隊伍都答錯了 😵</div>
          ) : (
            <div className="text-slate-300">本題無人答對</div>
          )}
        </div>
      </div>
    </div>
  )
}

export function SingGuessDisplay({ state, game, live }: DisplayViewProps<SGPublic>) {
  const round = game?.round
  useSoundCues(round)
  if (!round)
    return (
      <div className="flex flex-col items-center gap-6">
        <div className="text-[8vw]">🎤</div>
        <div className="text-[5vw] font-black">你唱我猜</div>
        <div className="text-[2vw] text-slate-400">戴耳機的人唱，大家來猜歌名！</div>
      </div>
    )

  const teams = state.teams
  return (
    <div className={`flex w-full flex-col items-center ${round.status === 'judging' ? 'gap-[1.5vw]' : 'gap-[2.5vw]'}`}>
      {round.status !== 'revealed' && <RoundTitle round={round} teams={teams} />}
      {round.status === 'ready' && <div className="text-[4vw] font-bold text-slate-400">準備中…</div>}
      {round.status === 'ready' && round.singer_team_id && (
        <SingerRules className="max-w-[60vw] rounded-2xl bg-slate-800/80 px-[2vw] py-[1.2vw] text-[1.6vw] text-slate-300" />
      )}
      {round.status === 'open' && <OpenBanner round={round} live={live} />}
      {round.status === 'judging' && <Judging round={round} teams={teams} />}
      {round.status === 'revealed' && <Reveal round={round} teams={teams} live={live} />}
      {(round.status === 'open' || round.status === 'judging') && <TeamStatus round={round} teams={teams} live={live} />}
    </div>
  )
}
