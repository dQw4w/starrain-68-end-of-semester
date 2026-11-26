import { useEffect, useRef } from 'react'
import { useTicker } from '../lib/live'
import type { ClockSync } from '../lib/clock'

interface Props {
  /** Server time at which buzzing opens (null => closed). */
  opensAtMs: number | null
  disabled?: boolean
  disabledLabel?: string
  color: string
  clock: ClockSync
  /** Called with the tap time already converted to server time. */
  onBuzz: (serverTs: number) => void
}

/**
 * The big 搶答 button. It captures the tap on pointerdown (not click — that
 * waits for finger-up) using the event's own timestamp, converted to the
 * server clock, so neither render lag nor network delay changes the time
 * that gets compared.
 */
export function BuzzButton({ opensAtMs, disabled, disabledLabel, color, clock, onBuzz }: Props) {
  const waiting = opensAtMs != null && !disabled
  useTicker(50, waiting)
  const remaining = opensAtMs != null ? opensAtMs - clock.serverNow() : Infinity
  const open = !disabled && opensAtMs != null && remaining <= 0
  const firedRef = useRef(false)
  useEffect(() => {
    if (!disabled) firedRef.current = false
  }, [opensAtMs, disabled])

  const handle = (e: React.PointerEvent) => {
    e.preventDefault()
    if (!open || firedRef.current) return
    firedRef.current = true
    onBuzz(Math.round(clock.eventToServer(e.timeStamp)))
    try {
      navigator.vibrate?.(60)
    } catch {
      /* ignore */
    }
  }

  let label: React.ReactNode = '搶答！'
  if (disabled) label = disabledLabel ?? '等待中'
  else if (opensAtMs == null) label = '尚未開放'
  else if (!open) label = <span className="tabular-nums">準備… {Math.max(0, remaining / 1000).toFixed(1)}</span>

  return (
    <button
      type="button"
      onPointerDown={handle}
      onContextMenu={(e) => e.preventDefault()}
      className={`relative aspect-square w-[min(78vw,52vh)] select-none rounded-full text-white shadow-2xl transition-transform active:scale-95 ${
        open ? 'animate-pulseRing' : 'opacity-40 grayscale'
      }`}
      style={{ backgroundColor: color, touchAction: 'manipulation', WebkitTapHighlightColor: 'transparent' }}
    >
      <span className={`block whitespace-pre-line px-6 font-black leading-tight ${open ? 'text-6xl' : 'text-3xl'}`}>{label}</span>
    </button>
  )
}
