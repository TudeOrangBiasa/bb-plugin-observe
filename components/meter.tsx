import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import {
  barPercent,
  levelIcon,
  levelLabel,
  levelTone,
  toneBorder,
  toneFill,
  toneText,
  type Tone,
} from "@/lib/ui";
import type { Pressure } from "@/lib/contract";

/** A thin magnitude bar for a table row. One hue: it encodes size, not identity. */
export function SizeBar({
  bytes,
  max,
  tone = "info",
  className,
}: {
  bytes: number;
  max: number;
  tone?: Tone;
  className?: string;
}) {
  return (
    <div className={cn("h-1 w-full overflow-hidden rounded-full bg-muted-foreground/10", className)}>
      <div
        className={cn("h-full rounded-full", toneFill[tone])}
        style={{ width: `${barPercent(bytes, max)}%` }}
      />
    </div>
  );
}

export function StatTile({
  label,
  value,
  hint,
  tone = "neutral",
  title,
  tooltip,
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: Tone;
  /** Native title tooltip; `tooltip` is accepted as an alias from spec nodes. */
  title?: string;
  tooltip?: string;
}) {
  return (
    <div className="min-w-0" title={tooltip ?? title}>
      <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
        {label}
      </div>
      <div className={cn("mt-0.5 truncate text-lg font-semibold tabular-nums sm:text-xl", toneText[tone])}>
        {value}
      </div>
      {hint === undefined ? null : (
        <div className="truncate text-xs text-muted-foreground">{hint}</div>
      )}
    </div>
  );
}

export function LevelPill({ pressure }: { pressure: Pressure }) {
  const tone = levelTone(pressure.level);
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium",
        toneBorder[tone],
        toneText[tone],
      )}
    >
      <Icon name={levelIcon(pressure.level)} className="size-3.5" />
      {levelLabel(pressure.level)}
    </span>
  );
}
