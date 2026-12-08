import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { YouTubePlayer, type YouTubeHandle } from '../../components/YouTubePlayer'
import { getPref, setPref } from '../../lib/sessions'
import { formatTime } from '../../lib/time'
import type { RevealSong } from './types'

// iPhone/iPad ignore a page's audio volume (only the device's own volume
// buttons count), so the 音量 slider is hidden there.
const VOLUME_SETTABLE = (() => {
  try {
    const a = document.createElement('audio')
    a.volume = 0.5
    return a.volume === 0.5
  } catch {
    return false
  }
})()

export interface SongAudioHandle {
  playFromStart(): void
  pause(): void
  resume(): void
}

/**
 * What goes into the stage headphones. Uploaded audio file if the song has
 * one (ad-free), otherwise the YouTube video's audio as a fallback.
 */
export const SongAudioPlayer = forwardRef<SongAudioHandle, { song: RevealSong | null }>(function SongAudioPlayer({ song }, ref) {
  const audio = useRef<HTMLAudioElement>(null)
  const yt = useRef<YouTubeHandle>(null)
  const [time, setTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [playing, setPlaying] = useState(false)
  // Seek-bar position while the host is dragging it (null = follow playback).
  const [drag, setDrag] = useState<number | null>(null)
  const [volume, setVolume] = useState(() => Number(getPref('eos.sg.volume') ?? '1'))
  const mode: 'file' | 'youtube' | 'none' = song?.audio_url ? 'file' : song?.youtube_id ? 'youtube' : 'none'
  const start = song?.video_start_sec ?? 0 // one 起始時間 for the file and YouTube
  // 公布答案的開始秒數 (usually the chorus): a hint the host can jump to when
  // nobody gets it from the verse.
  const chorus = song?.reveal_start_sec ?? null

  useImperativeHandle(ref, () => ({
    playFromStart() {
      if (mode === 'file' && audio.current) {
        audio.current.currentTime = start
        void audio.current.play()
      } else if (mode === 'youtube') {
        yt.current?.seek(start)
        yt.current?.play()
      }
    },
    pause() {
      audio.current?.pause()
      yt.current?.pause()
    },
    resume() {
      if (mode === 'file') void audio.current?.play()
      else if (mode === 'youtube') yt.current?.play()
    },
  }))

  // YouTube has no timeupdate event — poll it.
  useEffect(() => {
    if (mode !== 'youtube') return
    const id = window.setInterval(() => {
      setTime(yt.current?.time() ?? 0)
      setDuration(yt.current?.duration() ?? 0)
      setPlaying(yt.current?.playing() ?? false)
    }, 400)
    return () => window.clearInterval(id)
  }, [mode, song?.id])

  useEffect(() => {
    if (audio.current) audio.current.volume = volume
    setPref('eos.sg.volume', String(volume))
  }, [volume, song?.audio_url])

  if (!song) return null
  if (mode === 'none') return <div className="rounded-lg bg-rose-900/40 p-3 text-rose-200">⚠️ 這首歌沒有音檔也沒有 YouTube 連結，無法播放</div>

  const seekBy = (d: number) => {
    if (mode === 'file' && audio.current) audio.current.currentTime = Math.max(0, audio.current.currentTime + d)
    else yt.current?.seek(Math.max(0, (yt.current?.time() ?? 0) + d))
  }
  const seekTo = (t: number) => {
    if (mode === 'file' && audio.current) audio.current.currentTime = t
    else yt.current?.seek(t)
  }
  function commitDrag() {
    if (drag == null) return
    seekTo(drag)
    setTime(drag)
    setDrag(null)
  }
  const toggle = () => {
    if (playing) {
      audio.current?.pause()
      yt.current?.pause()
    } else if (mode === 'file') void audio.current?.play()
    else yt.current?.play()
  }

  return (
    <div className="space-y-2 rounded-xl bg-slate-900/60 p-3">
      <div className="flex items-center justify-between text-xs text-slate-400">
        <span>
          {mode === 'file' ? '🎧 音檔' : '🎧 YouTube 音訊（備援，可能有廣告；建議到題庫下載音檔）'}
        </span>
        <span>
          起點 {formatTime(start)}
          {chorus != null && <> · 公布答案起點（副歌）{formatTime(chorus)}</>}
        </span>
      </div>
      {mode === 'file' ? (
        <audio
          key={song.audio_url}
          ref={audio}
          src={song.audio_url!}
          preload="auto"
          onLoadedMetadata={(e) => {
            setDuration(e.currentTarget.duration)
            if (e.currentTarget.currentTime < start) e.currentTarget.currentTime = start
          }}
          onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => setPlaying(false)}
        />
      ) : (
        <div className="aspect-video w-48 overflow-hidden rounded bg-black">
          <YouTubePlayer key={song.youtube_id} ref={yt} videoId={song.youtube_id!} start={start} controls className="h-full w-full" />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button className="btn btn-primary w-24" onClick={toggle}>
          {playing ? '⏸ 暫停' : '▶ 播放'}
        </button>
        <button className="btn" onClick={() => seekBy(-5)}>
          −5s
        </button>
        <button className="btn" onClick={() => seekBy(5)}>
          +5s
        </button>
        <button className="btn" onClick={() => seekTo(start)}>
          ⟲ 回起點
        </button>
        {chorus != null && (
          <button className="btn" title="跳到公布答案的開始位置（通常是副歌）" onClick={() => seekTo(chorus)}>
            ⏭ 跳到副歌 {formatTime(chorus)}
          </button>
        )}
      </div>
      <div className="flex items-center gap-3">
        <input
          type="range"
          aria-label="播放位置"
          className="min-w-0 flex-1 accent-indigo-400"
          min={0}
          max={duration > 0 ? duration : 1}
          step={0.1}
          value={Math.min(drag ?? time, duration || 1)}
          disabled={!(duration > 0)}
          onChange={(e) => {
            const t = Number(e.target.value)
            setDrag(t)
            // The file seeks live so the host hears where they are; YouTube
            // seeks on release (each seek there re-buffers).
            if (mode === 'file' && audio.current) audio.current.currentTime = t
          }}
          onPointerUp={commitDrag}
          onKeyUp={commitDrag}
          onBlur={commitDrag}
        />
        <span className="shrink-0 tabular-nums text-sm text-slate-300">
          {formatTime(drag ?? time)}
          {duration > 0 && ` / ${formatTime(duration)}`}
        </span>
      </div>
      {mode === 'file' && VOLUME_SETTABLE && (
        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400">
          <label className="flex items-center gap-2">
            音量
            <input type="range" min={0} max={1} step={0.05} value={volume} onChange={(e) => setVolume(Number(e.target.value))} />
          </label>
        </div>
      )}
    </div>
  )
})
