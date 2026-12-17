// Generic renderer for Ballast UI specs (lib/ui-spec.ts).
//
// Interprets a server-built node tree with shadcn primitives (Card, Button)
// plus the chart/sparkline rendering extracted from the old HistoryChart and
// Dashboard components. The renderer never calls RPC itself: buttons only
// invoke `onAction` with the whitelisted action from the spec, and the host
// panel (app.tsx / services-panel.tsx) decides what that means. Every spec
// string renders as React text, never as HTML.
//
// Guards: the tree is walked with the depth/node budgets from lib/ui-spec
// (`validateSpecDepth`, `countNodes`, `SPEC_MAX_NODES`). An over-budget or
// unknown node renders a muted placeholder instead of crashing the panel.
import { useId, useMemo, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { formatPercent } from "@/lib/format";
import { toneBorder, toneFill, toneText, type Tone } from "@/lib/ui";
import { StatTile } from "@/components/meter";
import {
  SPEC_MAX_DEPTH,
  SPEC_MAX_NODES,
  countNodes,
  validateSpecDepth,
  type UiAction,
  type UiNode,
} from "@/lib/ui-spec";

export interface GenuiRendererProps {
  spec: UiNode;
  onAction: (action: UiAction) => void;
  /** Render cards/rows sections without their own page padding (host provides it). */
  bare?: boolean;
  /** Optional per-action disable predicate (e.g. a monitor write is in flight). */
  disabledForAction?: (action: UiAction) => boolean;
}

function toneOf(tone: Tone | undefined): Tone {
  return tone ?? "neutral";
}

const SERIES_TONES: Tone[] = ["info", "good", "warn", "critical", "neutral"];
const CHART_WIDTH = 600;
const CHART_HEIGHT = 96;
const SPARK_WIDTH = 600;
const SPARK_HEIGHT = 64;

interface RenderCounter {
  count: number;
}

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

function Placeholder() {
  return <p className="text-xs text-muted-foreground">Unsupported or oversized block.</p>;
}

/* ---------------- chart / sparkline painting ---------------- */

/**
 * Catmull-Rom to cubic Bezier conversion for one polyline segment.
 * Endpoints are duplicated (prev of the first point is itself, next of
 * the last point is itself), so the curve passes through every point.
 */
function smoothPathD(points: ReadonlyArray<readonly [number, number]>): string {
  if (points.length < 2) return "";
  let d = `M ${points[0][0]},${points[0][1]}`;
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[i];
    const p1 = points[i + 1];
    const prev = i > 0 ? points[i - 1] : p0;
    const next = i + 2 < points.length ? points[i + 2] : p1;
    const c1x = p0[0] + (p1[0] - prev[0]) / 6;
    const c1y = p0[1] + (p1[1] - prev[1]) / 6;
    const c2x = p1[0] - (next[0] - p0[0]) / 6;
    const c2y = p1[1] - (next[1] - p0[1]) / 6;
    d += ` C ${c1x},${c1y} ${c2x},${c2y} ${p1[0]},${p1[1]}`;
  }
  return d;
}

function toneStrokeClass(tone: Tone): string {
  return tone === "neutral" ? "text-muted-foreground" : toneText[tone];
}

function AreaLines({
  values,
  tone,
  width,
  height,
  min,
  max,
  filled,
  smooth = false,
  gradient = false,
}: {
  values: readonly (number | null)[];
  tone: Tone;
  width: number;
  height: number;
  min: number;
  max: number;
  filled: boolean;
  smooth?: boolean;
  gradient?: boolean;
}) {
  const all = values.filter((value): value is number => value !== null);
  const lo = Math.min(min, all.length > 0 ? Math.min(...all) : min);
  const top = Math.max(max, all.length > 0 ? Math.max(...all) : max);
  const span = Math.max(1e-9, top - lo);
  const xOf = (index: number): number => (values.length < 2 ? 0 : (index / (values.length - 1)) * width);
  const yOf = (value: number): number => height - ((value - lo) / span) * (height - 4) - 2;
  const segments = segmentsOf(values).map((segment) =>
    segment.map(([index, value]): [number, number] => [xOf(index), yOf(value)]),
  );
  const strokeClass = toneStrokeClass(tone);
  // Phase 5 gradient fill: one linearGradient per AreaLines instance,
  // id from useId with colons stripped (React emits colons in the id,
  // which are legal HTML but awkward in url(#...) references).
  const useGradient = gradient && filled;
  const rawGradientId = useId();
  const gradientId = useGradient ? `ballast-grad-${rawGradientId.replace(/[^a-zA-Z0-9_-]/g, "")}` : null;
  const fillProps = useGradient
    ? { fill: `url(#${gradientId})`, className: strokeClass }
    : { fill: "currentColor", className: cn(strokeClass, "opacity-15") };
  return (
    <>
      {useGradient ? (
        <defs>
          <linearGradient id={gradientId ?? undefined} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="currentColor" stopOpacity={0.35} className={strokeClass} />
            <stop offset="100%" stopColor="currentColor" stopOpacity={0.02} className={strokeClass} />
          </linearGradient>
        </defs>
      ) : null}
      {segments.map((segment, segmentIndex) =>
        segment.length > 1 ? (
          <g key={segmentIndex}>
            {filled ? (
              smooth ? (
                <path
                  d={`${smoothPathD(segment)} L ${segment[segment.length - 1][0]},${height} L ${segment[0][0]},${height} Z`}
                  {...fillProps}
                />
              ) : (
                <polygon
                  points={`${segment[0][0]},${height} ${segment.map(([x, y]) => `${x},${y}`).join(" ")} ${segment[segment.length - 1][0]},${height}`}
                  {...fillProps}
                />
              )
            ) : null}
            {smooth ? (
              <path
                d={smoothPathD(segment)}
                fill="none"
                stroke="currentColor"
                strokeWidth={1.5}
                vectorEffect="non-scaling-stroke"
                className={strokeClass}
              />
            ) : (
              <polyline
                points={segment.map(([x, y]) => `${x},${y}`).join(" ")}
                fill="none"
                stroke="currentColor"
                strokeWidth={1.5}
                vectorEffect="non-scaling-stroke"
                className={strokeClass}
              />
            )}
          </g>
        ) : (
          <circle key={segmentIndex} cx={segment[0][0]} cy={segment[0][1]} r={2} fill="currentColor" className={strokeClass} />
        ),
      )}
    </>
  );
}

type ChartNode = Extract<UiNode, { kind: "chart" }>;

function ChartView({ node }: { node: ChartNode }) {
  const first = node.series[0];
  const ariaLabel = `${first?.name ?? "Chart"}${node.unit !== undefined ? ` (${node.unit})` : ""}: ${node.labels[0] ?? ""} to ${node.labels[node.labels.length - 1] ?? ""}`;
  if (node.chartKind === "bar") {
    // Phase 5: gradient fills and threshold lines intentionally do not
    // apply to bars; per-bar tone fills (existing opacity classes) stay.
    const all = node.series.flatMap((entry) => entry.values).filter((value): value is number => value !== null);
    const max = Math.max(...all, 1);
    return (
      <div className="flex h-24 items-end gap-[3px]" role="img" aria-label={ariaLabel}>
        {(node.labels).map((label, index) => (
          <div key={`${label}-${index}`} className="flex min-w-0 flex-1 items-end gap-[1px]" title={label}>
            {node.series.map((entry, seriesIndex) => {
              const value = entry.values[index];
              return (
                <div
                  key={entry.name}
                  className={cn("min-w-0 flex-1 rounded-t-[2px]", toneFill[node.tone ?? SERIES_TONES[seriesIndex % SERIES_TONES.length]])}
                  style={{ height: value === null ? "0%" : `${Math.max(2, (value / max) * 100)}%` }}
                />
              );
            })}
          </div>
        ))}
      </div>
    );
  }
  // Phase 5 axis labels: up to 5 evenly spaced node.labels under the
  // plot. The viewBox grows by a 16-unit label strip; the plot keeps its
  // CHART_HEIGHT so scaling of the series is unchanged. First label is
  // start-anchored and last is end-anchored so text cannot overflow.
  const showAxisLabels = node.axisLabels === true && node.labels.length > 0;
  const viewHeight = showAxisLabels ? CHART_HEIGHT + 16 : CHART_HEIGHT;
  const axisIndices: number[] = [];
  if (showAxisLabels) {
    const count = node.labels.length;
    const wanted = count <= 5 ? node.labels.map((_, index) => index) : Array.from({ length: 5 }, (_, i) => Math.round((i * (count - 1)) / 4));
    for (const index of wanted) {
      if (!axisIndices.includes(index)) axisIndices.push(index);
    }
  }
  // Phase 5 thresholds: dashed lines at the scaled y of each threshold
  // value, skipped when outside the plot domain. Area/line only: this
  // branch never runs for bars (gradient/thresholds intentionally do
  // not apply to bar charts, whose per-bar opacity fills stay as-is).
  const allValues = node.series.flatMap((entry) => entry.values).filter((value): value is number => value !== null);
  const domainLo = allValues.length > 0 ? Math.min(0, ...allValues) : 0;
  const domainHi = allValues.length > 0 ? Math.max(...allValues, 1) : 1;
  const domainSpan = Math.max(1e-9, domainHi - domainLo);
  const thresholdY = (value: number): number =>
    Math.min(CHART_HEIGHT, Math.max(0, CHART_HEIGHT - ((value - domainLo) / domainSpan) * (CHART_HEIGHT - 4) - 2));
  return (
    <svg
      viewBox={`0 0 ${CHART_WIDTH} ${viewHeight}`}
      preserveAspectRatio="none"
      className={showAxisLabels ? "h-[7rem] w-full" : "h-24 w-full"}
      role="img"
      aria-label={ariaLabel}
    >
      {node.series.map((entry, seriesIndex) => (
        <AreaLines
          key={entry.name}
          values={entry.values}
          tone={node.tone ?? SERIES_TONES[seriesIndex % SERIES_TONES.length]}
          width={CHART_WIDTH}
          height={CHART_HEIGHT}
          min={0}
          max={Math.max(...entry.values.filter((value): value is number => value !== null), 1)}
          filled={node.chartKind === "area"}
          smooth={node.smooth === true}
          gradient={node.gradient === true}
        />
      ))}
      {(node.thresholds ?? []).map((threshold, thresholdIndex) => {
        if (!Number.isFinite(threshold.value) || threshold.value < domainLo || threshold.value > domainHi) return null;
        const y = thresholdY(threshold.value);
        const strokeClass = toneStrokeClass(threshold.tone ?? "warn");
        return (
          <g key={`threshold-${thresholdIndex}`}>
            <line x1={0} x2={CHART_WIDTH} y1={y} y2={y} stroke="currentColor" strokeWidth={1} strokeDasharray="4 4" vectorEffect="non-scaling-stroke" className={strokeClass} />
            {threshold.label !== undefined && threshold.label !== "" ? (
              <text x={CHART_WIDTH - 2} y={y >= 12 ? y - 3 : y + 11} fontSize={10} textAnchor="end" fill="currentColor" className={strokeClass}>
                {threshold.label}
              </text>
            ) : null}
          </g>
        );
      })}
      {axisIndices.map((index) => {
        const label = node.labels[index];
        const x = node.labels.length < 2 ? 0 : (index / (node.labels.length - 1)) * CHART_WIDTH;
        const anchor = index === 0 ? "start" : index === node.labels.length - 1 ? "end" : "middle";
        return (
          <text key={`axis-${index}`} x={x} y={CHART_HEIGHT + 12} fontSize={10} textAnchor={anchor} fill="currentColor" className="text-muted-foreground">
            {label}
          </text>
        );
      })}
    </svg>
  );
}

type SparklineNode = Extract<UiNode, { kind: "sparkline" }>;

function SparklineView({ node }: { node: SparklineNode }) {
  const tone = toneOf(node.tone);
  const numeric = node.values.filter((value): value is number => value !== null);
  const lo = node.min ?? (numeric.length > 0 ? Math.min(...numeric) : 0);
  const hi = node.max ?? (numeric.length > 0 ? Math.max(...numeric) : 1);
  const latest = node.latest ?? "--";
  return (
    <div className="min-w-0">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{node.label}</span>
        <span className={cn("text-xs font-semibold tabular-nums", toneText[tone])}>{latest}</span>
      </div>
      {node.values.length < 2 ? (
        <div className="mt-1 flex h-16 items-center justify-center text-xs text-muted-foreground">collecting</div>
      ) : (
        <svg
          viewBox={`0 0 ${SPARK_WIDTH} ${SPARK_HEIGHT}`}
          preserveAspectRatio="none"
          className="mt-1 h-16 w-full"
          role="img"
          aria-label={`${node.label}: ${latest}`}
        >
          <AreaLines
            values={node.values}
            tone={tone}
            width={SPARK_WIDTH}
            height={SPARK_HEIGHT}
            min={lo}
            max={hi}
            filled
            smooth={node.smooth === true}
            gradient={node.gradient === true}
          />
        </svg>
      )}
    </div>
  );
}

/* ---------------- node rendering ---------------- */

const GROW_KINDS = new Set(["sparkline", "metric", "stack", "text", "gauge", "segmented", "chart", "rows", "strip", "card"]);

interface RenderContext {
  onAction: (action: UiAction) => void;
  bare: boolean;
  disabledForAction?: (action: UiAction) => boolean;
  counter: RenderCounter;
}

function renderNode(node: UiNode, depth: number, ctx: RenderContext, parentKind?: UiNode["kind"]): ReactNode {
  ctx.counter.count += 1;
  if (ctx.counter.count > SPEC_MAX_NODES || depth > SPEC_MAX_DEPTH) return <Placeholder key="budget" />;

  switch (node.kind) {
    case "card": {
      const inner = (
        <Card className="p-4">
          {node.title !== undefined ? <h2 className="mb-3 text-sm font-medium">{node.title}</h2> : null}
          <div className="flex flex-col gap-3">
            {node.children.map((child, index) => (
              <div key={index}>{renderNode(child, depth + 1, ctx, "card")}</div>
            ))}
          </div>
        </Card>
      );
      return ctx.bare ? (
        inner
      ) : (
        <div className="px-4 pt-3 md:px-5">{inner}</div>
      );
    }
    case "row":
      return (
        <div className="flex flex-wrap items-center gap-2" role={node.children.some((c) => c.kind === "button") ? "group" : undefined}>
          {node.children.map((child, index) => (
            <div
              key={index}
              className={GROW_KINDS.has(child.kind) ? "min-w-0 flex-1 basis-40" : "shrink-0"}
            >
              {renderNode(child, depth + 1, ctx, "row")}
            </div>
          ))}
        </div>
      );
    case "stack":
      return (
        <div className={parentKind === undefined ? "flex flex-col" : "flex flex-col gap-1.5"}>
          {node.children.map((child, index) => (
            <div key={index}>{renderNode(child, depth + 1, ctx, "stack")}</div>
          ))}
        </div>
      );
    case "metric":
      return <StatTile label={node.label} value={node.value} hint={node.note} tone={toneOf(node.tone)} />;
    case "pill": {
      const tone = toneOf(node.tone);
      return (
        <span
          className={cn(
            "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium",
            toneBorder[tone],
            toneText[tone],
          )}
        >
          {node.text}
        </span>
      );
    }
    case "text": {
      const tone = toneOf(node.tone);
      return (
        <p
          className={cn(
            parentKind === undefined || parentKind === "stack" ? "px-4 md:px-5" : undefined,
            node.size === "base" ? "text-sm" : "text-xs",
            toneText[tone],
          )}
        >
          {node.body}
        </p>
      );
    }
    case "divider":
      return <hr className="border-border" />;
    case "chart":
      return <ChartView node={node} />;
    case "sparkline":
      return <SparklineView node={node} />;
    case "gauge": {
      const percent = Math.min(100, Math.max(0, node.valuePercent));
      return (
        <div className="min-w-0">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{node.label}</span>
            <span className="text-xs font-semibold tabular-nums">{formatPercent(percent / 100, 1)}</span>
          </div>
          <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-muted-foreground/10">
            <div className={cn("h-full rounded-full", toneFill.info)} style={{ width: `${percent}%` }} />
          </div>
          {node.note !== undefined ? <div className="mt-1 truncate text-[11px] text-muted-foreground">{node.note}</div> : null}
        </div>
      );
    }
    case "segmented":
      return (
        <div>
          <div className="flex h-2.5 w-full gap-0.5" role="img" aria-label={node.segments.map((s) => `${s.label} ${formatPercent(s.percent / 100, 1)}`).join(", ")}>
            {node.segments.map((segment) => (
              <div
                key={segment.label}
                className={cn("rounded-[3px]", toneFill[toneOf(segment.tone)])}
                style={{ width: `${segment.percent}%` }}
              />
            ))}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
            {node.segments.map((segment) => (
              <span key={segment.label} className="inline-flex items-center gap-1.5">
                <span className={cn("size-2 rounded-[2px]", toneFill[toneOf(segment.tone)])} aria-hidden />
                {segment.label} {formatPercent(segment.percent / 100, 1)}
              </span>
            ))}
          </div>
        </div>
      );
    case "strip": {
      const cellHeight = node.values.length > 60 ? "h-2" : "h-4";
      return (
        <div className="flex items-center gap-2">
          <span className="w-6 shrink-0 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
            {node.label}
          </span>
          <div className="flex min-w-0 flex-1 gap-[2px]" role="img" aria-label={node.ariaLabel}>
            {node.values.map((value, index) => (
              <div
                key={index}
                className={cn(
                  cellHeight,
                  "min-w-0 flex-1 rounded-[2px]",
                  value === null ? "bg-muted-foreground/15" : toneFill[value ? "good" : "critical"],
                )}
              />
            ))}
          </div>
        </div>
      );
    }
    case "rows": {
      const inner = (
        <Card className="p-4">
          {node.title !== undefined || node.hint !== undefined ? (
            <div className="flex items-baseline justify-between gap-3">
              {node.title !== undefined ? <h2 className="text-sm font-medium">{node.title}</h2> : <span />}
              {node.hint !== undefined ? <span className="text-xs text-muted-foreground">{node.hint}</span> : null}
            </div>
          ) : null}
          {node.rows.length === 0 ? (
            <p className="mt-2 text-xs text-muted-foreground">No rows.</p>
          ) : (
            <ul className="mt-1.5 space-y-0.5">
              {node.rows.map((row, index) => (
                <li key={index} className="flex items-center gap-3 px-2 py-1.5">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm">{row.label}</div>
                    {row.sub !== undefined && row.sub !== "" ? (
                      <div className="text-xs text-muted-foreground">{row.sub}</div>
                    ) : null}
                    {row.barPercent !== undefined ? (
                      <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-muted-foreground/10">
                        <div
                          className={cn("h-full rounded-full", toneFill[toneOf(row.tone)])}
                          style={{ width: `${row.barPercent}%` }}
                        />
                      </div>
                    ) : null}
                  </div>
                  {row.valueText !== undefined ? (
                    <div className="shrink-0 text-right text-sm font-medium tabular-nums">{row.valueText}</div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </Card>
      );
      return ctx.bare ? inner : <div className="px-4 pt-3 md:px-5">{inner}</div>;
    }
    case "button": {
      const variant = node.variant ?? "default";
      return (
        <Button
          type="button"
          size="sm"
          variant={variant}
          aria-label={node.ariaLabel ?? node.label}
          aria-pressed={node.action.type === "range" ? variant === "secondary" : undefined}
          disabled={ctx.disabledForAction?.(node.action) ?? false}
          onClick={() => ctx.onAction(node.action)}
        >
          {node.label}
        </Button>
      );
    }
    default:
      return <Placeholder />;
  }
}

export function GenuiRenderer({ spec, onAction, bare = false, disabledForAction }: GenuiRendererProps) {
  const withinBudget = useMemo(
    () => validateSpecDepth(spec) && countNodes(spec) <= SPEC_MAX_NODES,
    [spec],
  );
  const rendered = useMemo(() => {
    if (!withinBudget) return <Placeholder />;
    const ctx: RenderContext = { onAction, bare, disabledForAction, counter: { count: 0 } };
    return renderNode(spec, 1, ctx);
    // onAction/disabledForAction are host callbacks; specs are the memo key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spec, withinBudget, bare]);
  return <>{rendered}</>;
}
