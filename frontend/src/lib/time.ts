/** "83.5" | "1:23.5" | "1:02:03" -> seconds. Returns null if unparsable. */
export function parseTime(input: string): number | null {
  const s = input.trim()
  if (!s) return 0
  const parts = s.split(':')
  if (parts.some((p) => p === '' || isNaN(Number(p)))) return null
  return parts.reduce((acc, p) => acc * 60 + Number(p), 0)
}

export function formatTime(sec: number | null | undefined): string {
  if (sec == null || !isFinite(sec)) return '0:00'
  const neg = sec < 0
  sec = Math.abs(sec)
  const m = Math.floor(sec / 60)
  const s = sec - m * 60
  const ss = s.toFixed(s % 1 ? 1 : 0).padStart(s % 1 ? 4 : 2, '0')
  return `${neg ? '-' : ''}${m}:${ss}`
}
