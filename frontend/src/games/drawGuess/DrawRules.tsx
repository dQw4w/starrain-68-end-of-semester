/** 畫畫規則 (incl. the guesser's no-peeking rule). Breaking one → the host presses DQ for that team (0 for the question). */
export const DRAW_RULES = ['禁止一人超過一筆畫', '禁止寫字，只能畫畫', '猜題者只能看自己隊的畫，不能偷看別隊的', '違反被抓到就 DQ（本題 0 分）']

export function DrawRules({ className = '' }: { className?: string }) {
  return (
    <div className={`text-left ${className}`}>
      <div className="font-bold">⚠️ 畫畫規則</div>
      <ol className="mt-1 list-decimal space-y-0.5 pl-5">
        {DRAW_RULES.map((r) => (
          <li key={r}>{r}</li>
        ))}
      </ol>
    </div>
  )
}
