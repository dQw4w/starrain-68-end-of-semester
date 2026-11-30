import { QRCodeSVG } from 'qrcode.react'

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '0.0.0.0', '[::1]']

/** Where phones should go to join: the configured address, else this page's own. */
export function joinUrl(configured?: string) {
  const base = (configured || location.origin).replace(/\/+$/, '')
  return `${base}/play`
}

/** Join link that puts the player straight into one team (one QR per team). */
export function teamJoinUrl(configured: string | undefined, teamId: number) {
  return `${joinUrl(configured)}?team=${teamId}`
}

/** True if phones can't reach the join address (this machine only). */
export function joinUrlIsLocal(url: string) {
  try {
    return LOCAL_HOSTS.includes(new URL(url).hostname)
  } catch {
    return false
  }
}

export function JoinQR({ url, size = 220 }: { url: string; size?: number }) {
  return (
    <div className="flex flex-col items-center gap-3">
      <div className="rounded-2xl bg-white p-4">
        <QRCodeSVG value={url} size={size} />
      </div>
      <div className="font-mono text-[1.6vw] text-slate-300">{url.replace(/^https?:\/\//, '')}</div>
      {joinUrlIsLocal(url) && (
        <div className="max-w-[24vw] text-center text-[1.1vw] text-amber-300">
          ⚠️ 手機無法開啟 localhost，請到主持人「總覽」設定加入網址
        </div>
      )}
    </div>
  )
}

/** A team's own QR code: scanning it joins that team without choosing. */
export function TeamQR({ url, name, color, size, sub }: { url: string; name: string; color: string; size: number; sub?: string }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-3xl p-3" style={{ backgroundColor: color }}>
      <div className="max-w-full truncate px-2 font-black text-white" style={{ fontSize: Math.max(18, size * 0.16) }}>
        {name}
      </div>
      <div className="rounded-2xl bg-white p-3">
        <QRCodeSVG value={url} size={size} />
      </div>
      {sub && <div className="text-white/90" style={{ fontSize: Math.max(12, size * 0.08) }}>{sub}</div>}
    </div>
  )
}
