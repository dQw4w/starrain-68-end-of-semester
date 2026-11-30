import { useCallback, useEffect, useRef, useState } from 'react'
import type { AdminState, PublicState } from '../types'
import { ClockSync } from './clock'

export type Role = 'display' | 'player' | 'admin'
export type LiveMessage = { type: string; [k: string]: any }
type Listener = (msg: LiveMessage) => void

export interface Live {
  connected: boolean
  state: PublicState | null
  adminState: AdminState | null
  /** Latest per-player private state per game ({"type": "private"} messages). */
  privateState: Record<string, any>
  clock: ClockSync
  send: (msg: object) => boolean
  /** Subscribe to raw messages (buzz acks, display commands...). */
  subscribe: (fn: Listener) => () => void
  /** Bumps every second-ish ping so UIs can show latency. */
  rtt: number
}

/**
 * One WebSocket per page, auto-reconnecting. Receives full state snapshots
 * (no diffs), and keeps a ClockSync fed with ping/pong samples: a burst on
 * connect, then one every few seconds (doubles as keepalive for proxies).
 */
export function useLive(role: Role, token: string | null, onAuthFail?: () => void): Live {
  const [connected, setConnected] = useState(false)
  const [state, setState] = useState<PublicState | null>(null)
  const [adminState, setAdminState] = useState<AdminState | null>(null)
  const [privateState, setPrivateState] = useState<Record<string, any>>({})
  const [rtt, setRtt] = useState(NaN)
  const clockRef = useRef(new ClockSync())
  const wsRef = useRef<WebSocket | null>(null)
  const listeners = useRef(new Set<Listener>())
  const authFailRef = useRef(onAuthFail)
  authFailRef.current = onAuthFail

  useEffect(() => {
    if (role !== 'display' && !token) return
    let stopped = false
    let retry = 0
    let pingTimer: number | undefined
    let reconnectTimer: number | undefined
    const burstTimers: number[] = []

    const ping = () => {
      const ws = wsRef.current
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'ping', t0: ClockSync.localNow() }))
    }

    const connect = () => {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws'
      const qs = new URLSearchParams({ role, token: token ?? '' })
      const ws = new WebSocket(`${proto}://${location.host}/ws?${qs}`)
      wsRef.current = ws

      ws.onopen = () => {
        retry = 0
        window.clearInterval(pingTimer)
        setConnected(true)
        for (let i = 0; i < 8; i++) burstTimers.push(window.setTimeout(ping, i * 120))
        pingTimer = window.setInterval(ping, 4000)
      }
      ws.onmessage = (ev) => {
        const t1 = ClockSync.localNow()
        let msg: LiveMessage
        try {
          msg = JSON.parse(ev.data)
        } catch {
          return
        }
        if (msg.type === 'pong') {
          clockRef.current.addSample(msg.t0, msg.server_ms, t1)
          setRtt(clockRef.current.rtt)
          return
        }
        if (msg.type === 'state') setState(msg.state)
        else if (msg.type === 'private') setPrivateState((p) => ({ ...p, [msg.game]: msg.state }))
        else if (msg.type === 'admin_state') {
          setAdminState(msg.state)
          setState(msg.state)
        }
        listeners.current.forEach((fn) => fn(msg))
      }
      ws.onclose = (ev) => {
        if (wsRef.current !== ws) return // superseded by a newer socket
        setConnected(false)
        window.clearInterval(pingTimer)
        if (stopped) return
        if (ev.code === 4401) {
          authFailRef.current?.()
          return
        }
        const delay = Math.min(8000, 500 * 2 ** retry++)
        reconnectTimer = window.setTimeout(connect, delay)
      }
    }
    connect()

    // Phones suspend sockets in the background; reconnect immediately on return.
    const onVisible = () => {
      const rs = wsRef.current?.readyState
      if (document.visibilityState === 'visible' && rs !== WebSocket.OPEN && rs !== WebSocket.CONNECTING) {
        window.clearTimeout(reconnectTimer)
        retry = 0
        connect()
      }
    }
    document.addEventListener('visibilitychange', onVisible)

    return () => {
      stopped = true
      document.removeEventListener('visibilitychange', onVisible)
      window.clearInterval(pingTimer)
      window.clearTimeout(reconnectTimer)
      burstTimers.forEach((t) => window.clearTimeout(t))
      wsRef.current?.close()
    }
  }, [role, token])

  const send = useCallback((msg: object) => {
    const ws = wsRef.current
    if (ws?.readyState !== WebSocket.OPEN) return false
    ws.send(JSON.stringify(msg))
    return true
  }, [])

  const subscribe = useCallback((fn: Listener) => {
    listeners.current.add(fn)
    return () => {
      listeners.current.delete(fn)
    }
  }, [])

  return { connected, state, adminState, privateState, clock: clockRef.current, send, subscribe, rtt }
}

/** Re-render on an interval (for countdowns). */
export function useTicker(ms: number, enabled = true) {
  const [, setN] = useState(0)
  useEffect(() => {
    if (!enabled) return
    const id = window.setInterval(() => setN((n) => n + 1), ms)
    return () => window.clearInterval(id)
  }, [ms, enabled])
}
