export function Stars({ value, max = 5, className = '' }: { value: number | null | undefined; max?: number; className?: string }) {
  const v = value ?? 0
  return (
    <span className={`tracking-wider ${className}`} aria-label={`難度 ${v}/${max}`}>
      {Array.from({ length: max }, (_, i) => (
        <span key={i} className={i < v ? 'text-amber-400' : 'text-slate-600'}>
          ★
        </span>
      ))}
    </span>
  )
}
