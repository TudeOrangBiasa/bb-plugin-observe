import { useState } from "react";
import { Card } from "@/components/ui/card";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { formatBytes, formatPercent, formatRate } from "@/lib/format";
import {
  barPercent,
  levelIcon,
  levelLabel,
  levelTone,
  toneBorder,
  toneFill,
  toneText,
  toneTrack,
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
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: Tone;
}) {
  return (
    <div className="min-w-0">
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

/**
 * The composition bar: where memory actually is, in one row.
 *
 * Four segments in the order they cost you something — app memory you asked
 * for, wired memory you cannot get back, compressed memory that used to be
 * app memory, and cached files the kernel will drop for free. The last
 * segment is drawn as track rather than fill on purpose: it looks like space,
 * because functionally it is.
 */
function CompositionBar({ pressure }: { pressure: Pressure }) {
  const { sample } = pressure;
  const tone = levelTone(pressure.level);
  const total = Math.max(1, sample.totalBytes);
  const pct = (bytes: number): number => (bytes / total) * 100;
  const segments = [
    { key: "app", bytes: sample.appBytes, className: toneFill[tone], label: "App memory" },
    { key: "wired", bytes: sample.wiredBytes, className: cn(toneFill[tone], "opacity-70"), label: "Wired" },
    {
      key: "compressed",
      bytes: sample.compressedBytes,
      className: cn(toneFill[tone], "opacity-40"),
      label: "Compressed",
    },
    {
      key: "cached",
      bytes: sample.cachedFileBytes,
      className: "bg-muted-foreground/25",
      label: "Cached files",
    },
  ].filter((segment) => segment.bytes > 0);

  const accounted = segments.reduce((sum, segment) => sum + segment.bytes, 0);
  const free = Math.max(0, total - accounted);

  return (
    <div>
      <div
        className="mt-3 flex h-2.5 w-full gap-0.5"
        role="img"
        aria-label={`${formatBytes(sample.usedBytes)} used of ${formatBytes(sample.totalBytes)}`}
      >
        {segments.map((segment) => (
          <div
            key={segment.key}
            className={cn("rounded-[3px]", segment.className)}
            style={{ width: `${pct(segment.bytes)}%` }}
          />
        ))}
        {free > 0 ? (
          <div className={cn("rounded-[3px]", toneTrack[tone])} style={{ width: `${pct(free)}%` }} />
        ) : null}
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {segments.map((segment) => (
          <span key={segment.key} className="inline-flex items-center gap-1.5">
            <span className={cn("size-2 rounded-[2px]", segment.className)} aria-hidden />
            {segment.label} {formatBytes(segment.bytes)}
          </span>
        ))}
      </div>
    </div>
  );
}

/**
 * The header band, as a card hero: one giant used figure on the left, the
 * metric tiles (headroom, compressed, swap, paging, temps) on the right,
 * then the composition bar and the signals line inside the same card.
 */
export function PressureBand({ pressure }: { pressure: Pressure }) {
  const { sample } = pressure;
  const tone = levelTone(pressure.level);
  const used = sample.totalBytes > 0 ? sample.usedBytes / sample.totalBytes : 0;
  const cpu = sample.cpu;
  const cpuText =
    cpu?.usedPercent !== null && cpu?.usedPercent !== undefined
      ? `CPU ${cpu.usedPercent.toFixed(1)}%${cpu.load1 !== null && cpu.load1 !== undefined ? ` · load ${cpu.load1.toFixed(2)}` : ""}`
      : "CPU --";
  const temp = sample.temp;
  // Thermal scale: blue cold, warm yellow normal, red hot (see ui-builder).
  const tempTone = (celsius: number): Tone => (celsius >= 75 ? "critical" : celsius >= 40 ? "warm" : "cold");
  const gpuHint =
    temp?.vcnBusyPercent !== null && temp?.vcnBusyPercent !== undefined
      ? `VCN ${temp.vcnBusyPercent}%`
      : temp?.gpuBusyPercent !== null && temp?.gpuBusyPercent !== undefined
        ? `GPU busy ${temp.gpuBusyPercent}%`
        : undefined;
  // Mobile collapse: on small screens the pinned hero otherwise eats over
  // half the viewport and the scrollable content below the tabs is a sliver.
  // Details start closed below sm and always visible from sm up (CSS);
  // the compact strip under the header keeps headroom visible while closed.
  const [detailsOpen, setDetailsOpen] = useState(false);

  return (
    <div className="shrink-0 px-4 pt-3 md:px-5">
      <Card className="p-4">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className={cn("text-4xl font-semibold tabular-nums leading-none", toneText[tone])}>
            {formatPercent(used, 1)}
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium">in use</span>
              <LevelPill pressure={pressure} />
            </div>
            <div className="text-xs leading-snug text-muted-foreground">
              {formatBytes(sample.totalBytes)} physical memory · {cpuText}
            </div>
          </div>
        </div>

        <div
          className={cn(
            "mt-3 grid w-full grid-cols-2 gap-x-6 gap-y-3 sm:mt-0 sm:w-auto sm:flex-none sm:grid-cols-3 lg:grid-cols-6",
            !detailsOpen && "hidden sm:grid",
          )}
        >
          <StatTile
            label="Headroom"
            value={formatBytes(sample.headroomBytes)}
            tone={tone}
            hint="before it pages"
          />
          <StatTile
            label="Compressed"
            value={formatBytes(sample.compressedBytes)}
            hint={sample.compressionRatio > 1 ? `${sample.compressionRatio.toFixed(1)}x squeeze` : undefined}
          />
          <StatTile
            label="Swap"
            value={formatBytes(sample.swapUsedBytes)}
            hint={`of ${formatBytes(sample.swapTotalBytes)}`}
          />
          <StatTile
            label="Paging in"
            value={sample.swapInRate > 0 ? formatRate(sample.swapInRate) : "—"}
            tone={sample.swapInRate > 0 ? "warn" : "neutral"}
            hint={sample.swapInRate > 0 ? "reading memory off disk" : "not paging"}
          />
          {temp?.cpuCelsius !== null && temp?.cpuCelsius !== undefined ? (
            <StatTile
              label="CPU temp"
              value={`${temp.cpuCelsius.toFixed(1)}°C`}
              tone={tempTone(temp.cpuCelsius)}
              hint={temp.source ?? undefined}
            />
          ) : null}
          {temp?.gpuCelsius !== null && temp?.gpuCelsius !== undefined ? (
            <StatTile
              label="GPU temp"
              value={`${temp.gpuCelsius.toFixed(1)}°C`}
              tone={tempTone(temp.gpuCelsius)}
              hint={gpuHint}
            />
          ) : null}
        </div>
      </div>

      <div className="mt-3 flex items-center justify-between gap-3 sm:hidden">
        <div className="min-w-0 text-xs leading-snug text-muted-foreground">
          <span className={cn("font-semibold tabular-nums", toneText[tone])}>{formatBytes(sample.headroomBytes)}</span>{" "}
          headroom
          {sample.swapInRate > 0 ? (
            <span className="font-medium text-red-500"> · paging in {formatRate(sample.swapInRate)}</span>
          ) : null}
        </div>
        <button
          type="button"
          onClick={() => setDetailsOpen((open) => !open)}
          aria-expanded={detailsOpen}
          aria-controls="ballast-hero-details"
          className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <Icon name={detailsOpen ? "Minus" : "Plus"} className="size-3.5" />
          {detailsOpen ? "Hide details" : "Details"}
        </button>
      </div>

      <div id="ballast-hero-details" className={detailsOpen ? undefined : "hidden sm:block"}>
      <CompositionBar pressure={pressure} />

      {pressure.signals.length > 0 ? (
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
          {pressure.signals.map((signal) => (
            <span
              key={signal.detail}
              className={cn("inline-flex items-center gap-1.5", toneText[levelTone(signal.level)])}
            >
              <Icon name={levelIcon(signal.level)} className="size-3.5" />
              {signal.detail}
            </span>
          ))}
        </div>
      ) : (
        <p className="mt-2 text-xs text-muted-foreground">{pressure.reason}</p>
      )}
      </div>
      </Card>
    </div>
  );
}
