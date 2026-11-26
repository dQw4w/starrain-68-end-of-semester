export function ConnDot({ connected, rtt }: { connected: boolean; rtt?: number }) {
  return (
    <span className="inline-flex items-center gap-1 text-xs text-slate-400">
      <span className={`h-2 w-2 rounded-full ${connected ? 'bg-emerald-400' : 'animate-pulse bg-rose-500'}`} />
      {connected ? (rtt != null && isFinite(rtt) ? `${Math.round(rtt)}ms` : '已連線') : '重新連線中…'}
    </span>
  )
}
