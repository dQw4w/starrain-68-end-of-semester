import type { Live } from '../lib/live'

/**
 * Connection status. After a couple of failed reconnect attempts it offers
 * 重新連線: reconnect right now instead of waiting out the back-off (the
 * login is kept).
 */
export function ConnDot({ live, showRtt = false }: { live: Live; showRtt?: boolean }) {
  const { connected, rtt, failures } = live
  return (
    <span className="inline-flex items-center gap-2 text-xs text-slate-400">
      <span className="inline-flex items-center gap-1">
        <span className={`h-2 w-2 rounded-full ${connected ? 'bg-emerald-400' : 'animate-pulse bg-rose-500'}`} />
        {connected ? (showRtt && isFinite(rtt) ? `${Math.round(rtt)}ms` : '已連線') : '斷線'}
      </span>
      {!connected && failures >= 2 && (
        <button type="button" className="rounded-md bg-slate-700 px-2 py-0.5 font-bold text-white hover:bg-slate-600" onClick={live.reconnect}>
          重新連線
        </button>
      )}
    </span>
  )
}
