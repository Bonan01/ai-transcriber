interface Props {
  label: string;
  percent: number | null;
  className?: string;
}

export function StageProgressBar({ label, percent, className = "" }: Props) {
  return (
    <div role="progressbar" aria-label={`${label} progress`} aria-valuemin={0} aria-valuemax={100}
      aria-valuenow={percent ?? undefined} aria-valuetext={percent === null ? "In progress" : `${percent}% of current stage`}
      className={`h-[3px] rounded-full overflow-hidden ${className}`} style={{ background: 'var(--bg-3)' }}>
      {percent !== null ? (
        <div className="h-full rounded-full transition-[width] duration-300"
          style={{ width: `${percent}%`, background: 'var(--accent)' }} />
      ) : (
        <div className="h-full relative stripes" style={{ background: 'var(--accent)' }}>
          <div className="absolute inset-0 shimmer" />
        </div>
      )}
    </div>
  );
}
