/** What the singer must not do. Breaking a rule → the host marks the question
 *  as 演唱者作弊: it's skipped and nobody scores, the singer's team included. */
export const SINGER_RULES = [
  '盡力模仿原唱，語言不通也要模仿發音，不能只哼旋律',
  '除了歌詞本身唱到歌名，不能說出歌名',
  '跟著耳機裡正在播的片段唱，不能唱別段（例如播主歌時唱副歌）',
]

export function SingerRules({ className = '', compact = false }: { className?: string; compact?: boolean }) {
  return (
    <div className={`text-left ${className}`}>
      <div className="font-bold">⚠️ 演唱規則{compact ? '' : '（違規會跳過本題，演唱隊伍不得分）'}</div>
      <ol className="mt-1 list-decimal space-y-0.5 pl-5">
        {SINGER_RULES.map((r) => (
          <li key={r}>{r}</li>
        ))}
      </ol>
      {compact && <div className="mt-1 opacity-80">違規會跳過本題，演唱隊伍不得分</div>}
    </div>
  )
}
