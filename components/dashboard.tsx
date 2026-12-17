// Ballast dashboard sparklines: CPU, memory and temperature history from
// the server's in-memory ring buffer (the `history` RPC). Polls on the
// same 30 s cadence as the overview poll in app.tsx, refetches on a machine
// switch, and breaks the line at null values instead of inventing data.
import { useCallback, useEffect, useState } from "react";
import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { toneText, type Tone } from "@/lib/ui";
import type { DashboardPoint, Pressure } from "@/lib/contract";
import { dashboardPointFromMetricPoint } from "@/lib/dashboard-history";
import type { rpcContract } from "../server";

const HISTORY_POLL_MS = 30_000;
const DASHBOARD_RANGES: Array<{ label: string; ms: number }> = [
  { label: "1h", ms: 3_600_000 },
  { label: "6h", ms: 21_600_000 },
  { label: "24h", ms: 86_400_000 },
  { label: "7d", ms: 604_800_000 },
];
const DASHBOARD_DEFAULT_RANGE_MS = 21_600_000;
const WIDTH = 600;
const HEIGHT = 64;

type ValueOf = (point: DashboardPoint) => number | null;

function segmentsOf(values: readonly (number | null)[]): Array<Array<[number, number]>> {
  const segments: Array<Array<[number, number]>> = [];
  let current: Array<[number, number]> = [];
  values.forEach((value, index) => {
    if (value === null) {
      if (current.length > 0) segments.push(current);
      current = [];
      return;
    }
    current.push([index, value]);
  });
  if (current.length > 0) segments.push(current);
  return segments;
}

function Sparkline({
  label,
  points,
  valueOf,
  latest,
  min,
  max,
  tone = "info",
  scaleNote,
}: {
  label: string;
  points: readonly DashboardPoint[];
  valueOf: ValueOf;
  latest: string;
  min?: number;
  max?: number;
  tone?: Tone;
  scaleNote?: string;
}) {
  const values = points.map(valueOf);
  const numeric = values.filter((value): value is number => value !== null);
  const lo = min ?? (numeric.length > 0 ? Math.min(...numeric) : 0);
  const hi = max ?? (numeric.length > 0 ? Math.max(...numeric) : 1);
  const span = Math.max(1e-9, hi - lo);
  const xOf = (index: number): number =>
    points.length < 2 ? 0 : (index / (points.length - 1)) * WIDTH;
  const yOf = (value: number): number => HEIGHT - ((value - lo) / span) * (HEIGHT - 4) - 2;
  const segments = segmentsOf(values).map((segment) =>
    segment.map(([index, value]): [number, number] => [xOf(index), yOf(value)]),
  );

  return (
    <div className="min-w-0">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
          {label}
        </span>
        <span className={cn("text-xs font-semibold tabular-nums", toneText[tone])}>{latest}</span>
      </div>
      {points.length < 2 ? (
        <div className="mt-1 flex h-16 items-center justify-center text-xs text-muted-foreground">
          collecting
        </div>
      ) : (
        <svg
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          preserveAspectRatio="none"
          className="mt-1 h-16 w-full"
          role="img"
          aria-label={`${label}: ${latest}`}
        >
          {segments.map((segment, segmentIndex) =>
            segment.length > 1 ? (
              <g key={segmentIndex}>
                <polygon
                  points={`${segment[0][0]},${HEIGHT} ${segment
                    .map(([x, y]) => `${x},${y}`)
                    .join(" ")} ${segment[segment.length - 1][0]},${HEIGHT}`}
                  fill="currentColor"
                  className={cn(tone === "neutral" ? "text-muted-foreground" : toneText[tone], "opacity-15")}
                />
                <polyline
                  points={segment.map(([x, y]) => `${x},${y}`).join(" ")}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={1.5}
                  vectorEffect="non-scaling-stroke"
                  className={tone === "neutral" ? "text-muted-foreground" : toneText[tone]}
                />
              </g>
            ) : (
              <circle
                key={segmentIndex}
                cx={segment[0][0]}
                cy={segment[0][1]}
                r={2}
                fill="currentColor"
                className={toneText[tone]}
              />
            ),
          )}
        </svg>
      )}
      {scaleNote === undefined ? null : (
        <div className="truncate text-[11px] text-muted-foreground">{scaleNote}</div>
      )}
    </div>
  );
}

function latestValue(points: readonly DashboardPoint[], valueOf: ValueOf): number | null {
  for (let index = points.length - 1; index >= 0; index -= 1) {
    const value = valueOf(points[index]);
    if (value !== null) return value;
  }
  return null;
}

/** CPU / memory / temperature sparklines for one machine. */
export function Dashboard({ machineId, pressure }: { machineId: string; pressure: Pressure }) {
  const rpc = useRpc<typeof rpcContract>();
  const [points, setPoints] = useState<DashboardPoint[]>([]);
  const [rangeMs, setRangeMs] = useState(DASHBOARD_DEFAULT_RANGE_MS);
  const [rangeNote, setRangeNote] = useState<string | null>(null);

  const load = useCallback(() => {
    if (rangeMs === DASHBOARD_DEFAULT_RANGE_MS) {
      rpc.call("history", machineId === "local" ? {} : { machine: machineId }).then(
        (next) => {
          setPoints(next.points);
          setRangeNote(null);
        },
        () => {
          // Keep the last good points; the next poll retries.
        },
      );
      return;
    }
    rpc
      .call(
        "metricsHistory",
        machineId === "local"
          ? { rangeMs, targetPoints: 400 }
          : { machine: machineId, rangeMs, targetPoints: 400 },
      )
      .then(
        (next) => {
          setPoints(next.points.map(dashboardPointFromMetricPoint));
          setRangeNote(
            next.source === "merged"
              ? `${Math.max(1, Math.round(next.resolutionMs / 60_000))}m rollups + raw tail`
              : next.source === "rollup"
                ? `${Math.max(1, Math.round(next.resolutionMs / 60_000))}m rollups`
                : `${Math.max(1, Math.round(next.resolutionMs / 1000))}s buckets`,
          );
        },
        () => {
          // Keep the last good points; the next poll retries.
        },
      );
  }, [rpc, machineId, rangeMs]);

  // A machine switch must not keep showing the previous machine's curves.
  useEffect(() => {
    setPoints([]);
  }, [machineId]);

  useEffect(() => {
    load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") load();
    }, HISTORY_POLL_MS);
    return () => window.clearInterval(timer);
  }, [load]);

  useRealtime("pressure", load);

  const cpuLatest = latestValue(points, (point) => point.cpuUsedPercent);
  const memLatest = latestValue(points, (point) => point.memUsedPercent);
  const tempLatest = latestValue(points, (point) => point.tempCelsius);
  const tempValues = points
    .map((point) => point.tempCelsius)
    .filter((value): value is number => value !== null);
  const tempMin =
    tempValues.length > 0
      ? Math.min(...tempValues) - Math.max(2, (Math.max(...tempValues) - Math.min(...tempValues)) * 0.15)
      : undefined;
  const tempMax =
    tempValues.length > 0
      ? Math.max(...tempValues) + Math.max(2, (Math.max(...tempValues) - Math.min(...tempValues)) * 0.15)
      : undefined;

  const gpuTempLatest = latestValue(points, (point) => point.gpuTempCelsius ?? null);
  const gpuTempValues = points
    .map((point) => point.gpuTempCelsius ?? null)
    .filter((value): value is number => value !== null);
  const gpuTempMin =
    gpuTempValues.length > 0
      ? Math.min(...gpuTempValues) -
        Math.max(2, (Math.max(...gpuTempValues) - Math.min(...gpuTempValues)) * 0.15)
      : undefined;
  const gpuTempMax =
    gpuTempValues.length > 0
      ? Math.max(...gpuTempValues) +
        Math.max(2, (Math.max(...gpuTempValues) - Math.min(...gpuTempValues)) * 0.15)
      : undefined;
  const hasVcn = points.some((point) => point.vcnBusyPercent !== null && point.vcnBusyPercent !== undefined);
  const hasGpuBusy = points.some(
    (point) => point.gpuBusyPercent !== null && point.gpuBusyPercent !== undefined,
  );
  const hasGpuRow = gpuTempValues.length > 0 || hasVcn || hasGpuBusy;
  const busyLatest = latestValue(points, (point) =>
    hasVcn ? (point.vcnBusyPercent ?? null) : (point.gpuBusyPercent ?? null),
  );

  const lastPoint = points[points.length - 1];
  const thermal = pressure.sample.temp;
  const thermalText =
    tempLatest !== null
      ? `${tempLatest.toFixed(1)}°C`
      : thermal?.thermalPressure !== null && thermal?.thermalPressure !== undefined
        ? thermal.thermalPressure
        : (lastPoint?.thermalPressure ?? null);
  const thermalNote =
    tempLatest === null &&
    (thermal?.thermalPressure !== null && thermal?.thermalPressure !== undefined) &&
    thermal?.cpuSpeedLimitPercent !== null &&
    thermal?.cpuSpeedLimitPercent !== undefined
      ? `speed ${thermal.cpuSpeedLimitPercent}%`
      : undefined;

  return (
    <div className="px-4 pt-3 md:px-5">
    <Card className="p-4">
    <section aria-label="Dashboard history">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-medium">History</h2>
        <span className="inline-flex flex-wrap items-center gap-1">
          <span className="inline-flex items-center gap-1" role="group" aria-label="Dashboard range">
            {DASHBOARD_RANGES.map((range) => (
              <Button
                key={range.label}
                type="button"
                size="sm"
                variant={rangeMs === range.ms ? "secondary" : "ghost"}
                aria-pressed={rangeMs === range.ms}
                onClick={() => {
                  setRangeMs(range.ms);
                  setPoints([]);
                  setRangeNote(null);
                }}
              >
                {range.label}
              </Button>
            ))}
          </span>
          {rangeNote !== null ? <span className="text-xs text-muted-foreground">{rangeNote}</span> : null}
        </span>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <Sparkline
          label="CPU"
          points={points}
          valueOf={(point) => point.cpuUsedPercent}
          latest={cpuLatest === null ? "--" : `${cpuLatest.toFixed(1)}%`}
          min={0}
          max={100}
          tone="info"
        />
        <Sparkline
          label="Memory"
          points={points}
          valueOf={(point) => point.memUsedPercent}
          latest={memLatest === null ? "--" : `${memLatest.toFixed(1)}%`}
          min={0}
          max={100}
          tone="neutral"
        />
        <Sparkline
          label="Temperature"
          points={points}
          valueOf={(point) => point.tempCelsius}
          latest={thermalText === null ? "--" : thermalText}
          min={tempMin}
          max={tempMax}
          tone={tempLatest !== null && tempLatest >= 80 ? "critical" : tempLatest !== null && tempLatest >= 65 ? "warn" : "info"}
          scaleNote={thermalNote}
        />
      </div>
      {hasGpuRow ? (
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <Sparkline
            label="GPU temperature"
            points={points}
            valueOf={(point) => point.gpuTempCelsius ?? null}
            latest={gpuTempLatest === null ? "--" : `${gpuTempLatest.toFixed(1)}°C`}
            min={gpuTempMin}
            max={gpuTempMax}
            tone={
              gpuTempLatest !== null && gpuTempLatest >= 80
                ? "critical"
                : gpuTempLatest !== null && gpuTempLatest >= 65
                  ? "warn"
                  : "info"
            }
          />
          <Sparkline
            label={hasVcn ? "iGPU video (VCN)" : "iGPU busy"}
            points={points}
            valueOf={(point) => (hasVcn ? (point.vcnBusyPercent ?? null) : (point.gpuBusyPercent ?? null))}
            latest={busyLatest === null ? "--" : `${busyLatest.toFixed(1)}%`}
            min={0}
            max={100}
            tone="info"
          />
        </div>
      ) : null}
      {tempLatest === null && thermalText !== null ? (
        <p className="mt-2 text-xs text-muted-foreground">
          Thermal {thermalText}
          {thermalNote === undefined ? "" : ` · ${thermalNote}`}
        </p>
      ) : null}
    </section>
    </Card>
    </div>
  );
}
