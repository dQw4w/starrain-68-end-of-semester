import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { YouTubePlayer, type YouTubeHandle } from '../../components/YouTubePlayer'
import { getPref, setPref } from '../../lib/sessions'
import { formatTime } from '../../lib/time'
import type { RevealSong } from './types'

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
  const [volume, setVolume] = useState(() => Number(getPref('eos.sg.volume') ?? '1'))
  const mode: 'file' | 'youtube' | 'none' = song?.audio_url ? 'file' : song?.youtube_id ? 'youtube' : 'none'
  const start = mode === 'file' ? song!.audio_start_sec : song?.video_start_sec ?? 0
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
          {mode === 'file' ? (
            '🎧 音檔'
          ) : (
            <>
              🎧 YouTube 音訊（備援，可能有廣告）
              <span className="ml-2 text-amber-300">⚠️ 無法指定輸出裝置，會從系統預設輸出播放 — 雙螢幕時請先到題庫下載音檔</span>
            </>
          )}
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
        <span className="ml-auto tabular-nums text-sm text-slate-300">
          {formatTime(time)}
          {mode === 'file' && duration > 0 && ` / ${formatTime(duration)}`}
        </span>
      </div>
      {mode === 'file' && (
        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400">
          <label className="flex items-center gap-2">
            音量
            <input type="range" min={0} max={1} step={0.05} value={volume} onChange={(e) => setVolume(Number(e.target.value))} />
          </label>
          <OutputPicker audio={audio} srcKey={song.audio_url ?? ''} />
        </div>
      )}
    </div>
  )
})

/** Chrome/Edge: route the headphone audio to a specific output device. */
function OutputPicker({ audio, srcKey }: { audio: React.RefObject<HTMLAudioElement>; srcKey: string }) {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [sink, setSink] = useState(() => getPref('eos.sg.sink') ?? '')
  const supported = typeof (HTMLMediaElement.prototype as any).setSinkId === 'function'

  useEffect(() => {
    if (!supported || !audio.current || !sink) return
    ;(audio.current as any).setSinkId(sink).catch(() => setSink(''))
  }, [sink, supported, audio, srcKey])

  if (!supported) return null
  const load = async () => {
    let list = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audiooutput')
    if (list.every((d) => !d.label)) {
      // Labels are hidden until the page has a media permission.
      try {
        const s = await navigator.mediaDevices.getUserMedia({ audio: true })
        s.getTracks().forEach((t) => t.stop())
        list = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audiooutput')
      } catch {
        /* keep unlabeled list */
      }
    }
    setDevices(list)
  }
  return devices.length ? (
    <select
      className="input py-0.5 text-xs"
      value={sink}
      onChange={(e) => {
        setSink(e.target.value)
        setPref('eos.sg.sink', e.target.value)
      }}
    >
      <option value="">系統預設輸出</option>
      {devices.map((d, i) => (
        <option key={d.deviceId} value={d.deviceId}>
          {d.label || `輸出裝置 ${i + 1}`}
        </option>
      ))}
    </select>
  ) : (
    <button className="underline" onClick={() => void load()}>
      選擇輸出裝置（耳機）
    </button>
  )
}
