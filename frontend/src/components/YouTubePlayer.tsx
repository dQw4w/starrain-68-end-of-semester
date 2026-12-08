import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import { loadYouTubeApi, type YTPlayer } from '../lib/youtube'

export interface YouTubeHandle {
  play(): void
  pause(): void
  seek(sec: number): void
  time(): number
  duration(): number
  playing(): boolean
  setMuted(m: boolean): void
}

interface Props {
  videoId: string
  start?: number
  autoplay?: boolean
  controls?: boolean
  className?: string
  onStateChange?: (state: number) => void
  /** Autoplay with sound was refused, so the video is playing muted. */
  onAutoMuted?: (muted: boolean) => void
}

// YT.PlayerState
const ENDED = 0
const PLAYING = 1
const BUFFERING = 3

/**
 * YouTube IFrame API wrapper. Uses youtube-nocookie.com, which cuts tracking
 * but — like every embed — cannot guarantee zero ads; that's what the
 * "封面＋音檔" reveal mode is for.
 *
 * With `autoplay`, a watchdog makes sure the video really starts: the first
 * playVideo() is sometimes dropped while the player is still initialising
 * (it then sits at "unstarted"), so it keeps re-sending play until the video
 * runs. If the browser refuses sound (no click on the page, Safari, …) it
 * falls back to muted playback — always allowed — and tries to unmute once.
 */
export const YouTubePlayer = forwardRef<YouTubeHandle, Props>(function YouTubePlayer(
  { videoId, start = 0, autoplay = false, controls = true, className, onStateChange, onAutoMuted },
  ref,
) {
  const hostRef = useRef<HTMLDivElement>(null)
  const playerRef = useRef<YTPlayer | null>(null)
  const readyRef = useRef(false)
  const pending = useRef<(() => void)[]>([])
  const cbRef = useRef(onStateChange)
  cbRef.current = onStateChange
  const mutedCbRef = useRef(onAutoMuted)
  mutedCbRef.current = onAutoMuted
  // Whether the video *should* be playing (watchdog target).
  const wantPlay = useRef(autoplay)
  // Explicit mute from the host overrides the auto-mute logic.
  const userMuted = useRef<boolean | null>(null)

  const whenReady = (fn: () => void) => {
    if (readyRef.current && playerRef.current) fn()
    else pending.current.push(fn)
  }

  useImperativeHandle(ref, () => ({
    play: () => {
      wantPlay.current = true
      whenReady(() => playerRef.current!.playVideo())
    },
    pause: () => {
      wantPlay.current = false
      whenReady(() => playerRef.current!.pauseVideo())
    },
    seek: (sec) => whenReady(() => playerRef.current!.seekTo(sec, true)),
    time: () => (readyRef.current ? playerRef.current!.getCurrentTime() : 0),
    duration: () => (readyRef.current ? playerRef.current!.getDuration() : 0),
    playing: () => (readyRef.current ? playerRef.current!.getPlayerState() === PLAYING : false),
    setMuted: (m) => {
      userMuted.current = m
      whenReady(() => {
        if (m) playerRef.current!.mute()
        else {
          playerRef.current!.unMute()
          mutedCbRef.current?.(false) // clears the "sound blocked" notice
        }
      })
    },
  }))

  useEffect(() => {
    let cancelled = false
    let watchdog: ReturnType<typeof setInterval> | undefined
    const host = hostRef.current
    if (!host) return
    const mount = document.createElement('div')
    host.appendChild(mount)
    readyRef.current = false
    wantPlay.current = autoplay

    const startWatchdog = () => {
      let attempts = 0
      let autoMuted = false
      let unmuteTried = false
      let ticks = 0
      watchdog = setInterval(() => {
        const p = playerRef.current
        if (cancelled || !p || !readyRef.current) return
        if (++ticks > 40) return clearInterval(watchdog) // ~30s: give up
        if (!wantPlay.current) return
        const s = p.getPlayerState()
        if (s === ENDED) return clearInterval(watchdog)
        if (s === BUFFERING) return
        if (s === PLAYING) {
          if (!autoMuted || userMuted.current !== null) return clearInterval(watchdog)
          if (!unmuteTried) {
            // Running muted: try sound once. If the browser objects it pauses
            // the video, which the next tick sees and re-mutes for good.
            unmuteTried = true
            p.unMute()
            return
          }
          if (!p.isMuted()) {
            autoMuted = false
            mutedCbRef.current?.(false)
          }
          return clearInterval(watchdog)
        }
        // Not playing although it should be.
        attempts++
        if ((attempts >= 4 || unmuteTried) && !p.isMuted()) {
          p.mute()
          autoMuted = true
          mutedCbRef.current?.(true)
        }
        p.playVideo()
      }, 750)
    }

    loadYouTubeApi().then((YT) => {
      if (cancelled) return
      playerRef.current = new YT.Player(mount, {
        host: 'https://www.youtube-nocookie.com',
        videoId,
        width: '100%',
        height: '100%',
        playerVars: {
          start: Math.floor(start),
          autoplay: autoplay ? 1 : 0,
          controls: controls ? 1 : 0,
          rel: 0,
          modestbranding: 1,
          playsinline: 1,
          iv_load_policy: 3,
        },
        events: {
          onReady: () => {
            readyRef.current = true
            if (autoplay) {
              playerRef.current?.playVideo()
              startWatchdog()
            }
            pending.current.splice(0).forEach((fn) => fn())
          },
          onStateChange: (e: { data: number }) => {
            if (e.data === ENDED) wantPlay.current = false
            cbRef.current?.(e.data)
          },
        },
      })
    })
    return () => {
      cancelled = true
      clearInterval(watchdog)
      readyRef.current = false
      try {
        playerRef.current?.destroy()
      } catch {
        /* ignore */
      }
      playerRef.current = null
      host.innerHTML = ''
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoId, start])

  return <div ref={hostRef} className={`yt-host ${className ?? ''}`} />
})
