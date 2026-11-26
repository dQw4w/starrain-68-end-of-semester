import { QRCodeSVG } from 'qrcode.react'

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '0.0.0.0', '[::1]']

/** Where phones should go to join: the configured address, else this page's own. */
export function joinUrl(configured?: string) {
  const base = (configured || location.origin).replace(/\/+$/, '')
  return `${base}/play`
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
