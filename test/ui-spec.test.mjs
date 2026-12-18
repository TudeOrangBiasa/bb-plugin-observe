/**
 * Generative-UI spec: schema bounds, pure builder mapping onto the same
 * values/tones the handwritten panel displayed, and the action whitelist.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  SPEC_MAX_DEPTH,
  countNodes,
  specDepth,
  uiActionSchema,
  uiNodeSchema,
  validateSpecDepth,
} from "../lib/ui-spec.ts";
import {
  HEADROOM_HISTOGRAM_BINS,
  HERO_TOOLTIPS,
  HISTORY_DEFAULT_RANGE_MS,
  buildActivitySpec,
  buildErrorCalloutSpec,
  buildHeroSpec,
  buildMachineChoiceSpec,
  buildOverviewSpec,
  buildReliefResultSpec,
  buildReliefSummarySpec,
  buildServicesSpec,
  buildThreadsSpec,
  calendarizeStrip90,
} from "../lib/ui-builder.ts";
import { formatBytes, formatPercent, formatRate } from "../lib/format.ts";

const NOW = 1_700_000_000_000;

function pressureFixture(overrides = {}) {
  return {
    level: "warn",
    reason: "fixture",
    signals: [],
    thresholds: { watchPercent: 70, warnPercent: 85, criticalPercent: 95, minHeadroomGb: 1, swapRateMbPerMin: 10 },
    sample: {
      atMs: NOW,
      totalBytes: 1000,
      freeBytes: 0,
      appBytes: 500,
      wiredBytes: 0,
      compressedBytes: 100,
      cachedFileBytes: 0,
      purgeableBytes: 0,
      headroomBytes: 400,
      usedBytes: 600,
      swapTotalBytes: 0,
      swapUsedBytes: 50,
      swapInRate: 0,
      swapOutRate: 0,
      compressionRatio: 2,
      kernelPressure: null,
      temp: { cpuCelsius: null, gpuCelsius: null, source: null },
      ...overrides.sample,
    },
    ...Object.fromEntries(Object.entries(overrides).filter(([key]) => key !== "sample")),
  };
}

function consumerFixture(overrides = {}) {
  return {
    id: "c1",
    label: "fleet worker",
    detail: "node · python",
    kind: "agent",
    bytes: 800,
    processCount: 3,
    rootPid: 42,
    parentPid: 1,
    pids: [42, 43, 44],
    ageSeconds: 120,
    cpuPercent: 5,
    threadId: "thr_1",
    threadTitle: "Fleet8 w1",
    port: null,
    ...overrides,
  };
}

function dashboardFixture(overrides = {}) {
  return [
    { atMs: NOW - 60_000, cpuUsedPercent: 10, memUsedPercent: 50, load1: 1, tempCelsius: 70, thermalPressure: null, gpuTempCelsius: null, gpuBusyPercent: null, vcnBusyPercent: null },
    { atMs: NOW, cpuUsedPercent: 20, memUsedPercent: 50, load1: 1, tempCelsius: 70, thermalPressure: null, gpuTempCelsius: null, gpuBusyPercent: null, vcnBusyPercent: null },
    ...(overrides.extra ?? []),
  ];
}

function overviewInput(overrides = {}) {
  return {
    pressure: pressureFixture(),
    historyPoints: [
      { atMs: NOW - 120_000, usedBytes: 700, headroomBytes: 300, swapUsedBytes: 0, compressedBytes: 0 },
      { atMs: NOW - 60_000, usedBytes: 600, headroomBytes: 400, swapUsedBytes: 0, compressedBytes: 0 },
      { atMs: NOW, usedBytes: 500, headroomBytes: 500, swapUsedBytes: 0, compressedBytes: 0 },
    ],
    dashboardPoints: dashboardFixture(),
    byKind: [
      { kind: "agent", bytes: 600, count: 2 },
      { kind: "system", bytes: 400, count: 1 },
    ],
    consumers: [consumerFixture()],
    ...overrides,
  };
}

function walk(node, visit) {
  visit(node);
  if (node.kind === "card" || node.kind === "row" || node.kind === "stack") {
    for (const child of node.children) walk(child, visit);
  }
}

function collect(spec, kind) {
  const found = [];
  walk(spec, (node) => {
    if (node.kind === kind) found.push(node);
  });
  return found;
}

function monitorFixture(overrides = {}) {
  const strip60 = Array.from({ length: 60 }, (_, i) => ({ atMs: NOW - i * 1000, ok: i % 10 === 0 ? null : i % 7 === 0 ? false : true }));
  const strip90 = Array.from({ length: 90 }, (_, i) => ({ atMs: NOW - i * 86_400_000, ok: i === 0 ? false : null }));
  return {
    monitor: {
      id: 7,
      name: "Homelab health",
      url: "https://nas.local/health",
      intervalSec: 60,
      expectedMin: 200,
      expectedMax: 399,
      timeoutSec: 10,
      enabled: true,
      createdAtMs: NOW - 86_400_000,
      lastStatusCode: 500,
      lastLatencyMs: 123,
      lastOk: false,
      consecutiveFailures: 3,
      downSinceMs: NOW - 180_000,
    },
    state: "down",
    uptime24h: 90,
    uptime7d: null,
    strip60,
    strip90,
    lastLatencyMs: 123,
    lastCheckedAtMs: NOW - 60_000,
    ...overrides,
  };
}

/* ---------------- schema ---------------- */

test("ui-spec: a valid spec parses and round-trips", () => {
  const spec = {
    kind: "stack",
    children: [
      {
        kind: "card",
        title: "Headroom",
        children: [
          { kind: "metric", label: "Used", value: "60.0%", tone: "warn" },
          { kind: "button", label: "6h", action: { type: "range", rangeMs: 21_600_000 }, variant: "secondary" },
        ],
      },
    ],
  };
  const parsed = uiNodeSchema.safeParse(spec);
  assert.equal(parsed.success, true);
  assert.deepEqual(parsed.data, spec);
});

test("builder overview: spec survives JSON round-trip with no undefined fields", () => {
  // compressionRatio <= 1 exercises the omitted-note path; the RPC
  // serializer rejects undefined values anywhere in the result.
  const spec = buildOverviewSpec(
    overviewInput({ pressure: pressureFixture({ sample: { compressionRatio: 1 } }) }),
  );
  assert.deepEqual(JSON.parse(JSON.stringify(spec)), spec);
});

test("ui-spec: unknown node kinds are rejected at any depth", () => {
  assert.equal(uiNodeSchema.safeParse({ kind: "script", body: "alert(1)" }).success, false);
  assert.equal(
    uiNodeSchema.safeParse({ kind: "card", children: [{ kind: "html", body: "<b>x</b>" }] }).success, false,
  );
});

test("ui-spec: depth budget rejects over-deep trees and accepts in-budget ones", () => {
  const nest = (depth) =>
    depth === 1 ? { kind: "text", body: "leaf" } : { kind: "stack", children: [nest(depth - 1)] };
  assert.equal(validateSpecDepth(nest(SPEC_MAX_DEPTH), SPEC_MAX_DEPTH), true);
  assert.equal(validateSpecDepth(nest(SPEC_MAX_DEPTH + 1)), false);
  assert.equal(specDepth(nest(3)), 3);
});

test("ui-spec: countNodes is exact on a fixture tree", () => {
  const spec = {
    kind: "stack",
    children: [
      { kind: "card", children: [{ kind: "metric", label: "a", value: "1" }, { kind: "pill", text: "Up" }] },
      { kind: "text", body: "note" },
    ],
  };
  assert.equal(countNodes(spec), 5);
  assert.equal(countNodes({ kind: "divider" }), 1);
});

test("ui-spec: action union rejects unknown types and malformed monitor actions", () => {
  assert.equal(uiActionSchema.safeParse({ type: "relieve", ids: ["x"] }).success, false);
  assert.equal(uiActionSchema.safeParse({ type: "monitor-toggle", enabled: false }).success, false);
  assert.equal(uiActionSchema.safeParse({ type: "monitor-toggle", monitorId: 3 }).success, false);
  assert.equal(uiActionSchema.safeParse({ type: "monitor-edit" }).success, false);
  assert.equal(uiActionSchema.safeParse({ type: "monitor-toggle", monitorId: 3, enabled: false }).success, true);
  assert.equal(uiActionSchema.safeParse({ type: "plan-refresh" }).success, true);
});

test("ui-spec: chart alignment and strip caps are enforced", () => {
  const base = { kind: "chart", chartKind: "area", labels: ["a", "b"], series: [{ name: "H", values: [1, 2] }] };
  assert.equal(uiNodeSchema.safeParse(base).success, true);
  assert.equal(
    uiNodeSchema.safeParse({ ...base, series: [{ name: "H", values: [1, 2, 3] }] }).success,
    false,
  );
  assert.equal(
    uiNodeSchema.safeParse({ kind: "strip", label: "90d", values: Array(91).fill(true), ariaLabel: "x" }).success,
    false,
  );
  assert.equal(
    uiNodeSchema.safeParse({ kind: "strip", label: "90d", values: Array(90).fill(null), ariaLabel: "x" }).success,
    true,
  );
});

/* ---------------- overview builder ---------------- */

test("builder overview: metric nodes carry the pressure values in panel formatting", () => {
  const spec = buildOverviewSpec(overviewInput());
  const metrics = Object.fromEntries(collect(spec, "metric").map((node) => [node.label, node]));
  assert.equal(metrics.Used.value, formatPercent(600 / 1000, 1));
  assert.equal(metrics.Headroom.value, formatBytes(400));
  assert.equal(metrics.Used.tone, "warn"); // levelTone("warn")
  assert.equal(metrics.Compressed.note, "2.0x squeeze");
});

test("builder overview: chart series aligns with labels and carries the level tone", () => {
  const spec = buildOverviewSpec(overviewInput());
  const charts = collect(spec, "chart");
  const area = charts.find((chart) => chart.chartKind === "area");
  assert.ok(area !== undefined, `expected an area chart among ${charts.map((c) => c.chartKind)}`);
  assert.equal(area.tone, "warn");
  assert.deepEqual(area.series[0].values, [300, 400, 500]);
  assert.equal(area.labels.length, area.series[0].values.length);
});

test("builder overview: exactly one active range button across the four ranges", () => {
  const spec = buildOverviewSpec(overviewInput());
  const buttons = collect(spec, "button").filter((node) => node.action.type === "range");
  assert.deepEqual(
    buttons.map((node) => node.action.rangeMs),
    [3_600_000, 21_600_000, 86_400_000, 604_800_000],
  );
  const active = buttons.filter((node) => node.variant === "secondary");
  assert.equal(active.length, 1);
  assert.equal(active[0].action.rangeMs, HISTORY_DEFAULT_RANGE_MS);
});

test("builder overview: non-default range uses filtered metric points and marks that range active", () => {
  const spec = buildOverviewSpec(
    overviewInput({
      rangeMs: 86_400_000,
      metricPoints: [
        { atMs: NOW - 60_000, cpuUsedPercent: 1, memUsedPercent: 40, load1: null, headroomBytes: 100, swapUsedBytes: null, compressedBytes: null, cpuCelsius: null, gpuCelsius: null, gpuBusyPercent: null, vcnBusyPercent: null },
        { atMs: NOW - 30_000, cpuUsedPercent: 2, memUsedPercent: 41, load1: null, headroomBytes: null, swapUsedBytes: null, compressedBytes: null, cpuCelsius: null, gpuCelsius: null, gpuBusyPercent: null, vcnBusyPercent: null },
        { atMs: NOW, cpuUsedPercent: 3, memUsedPercent: 42, load1: null, headroomBytes: 300, swapUsedBytes: null, compressedBytes: null, cpuCelsius: null, gpuCelsius: null, gpuBusyPercent: null, vcnBusyPercent: null },
      ],
      historyMeta: { resolutionMs: 1_500_000, source: "rollup" },
      dashboardPoints: [],
    }),
  );
  const charts = collect(spec, "chart");
  assert.deepEqual(charts[0].series[0].values, [100, 300]);
  const active = collect(spec, "button").filter((node) => node.action.type === "range" && node.variant === "secondary");
  assert.equal(active.length, 1);
  assert.equal(active[0].action.rangeMs, 86_400_000);
  const texts = collect(spec, "text").map((node) => node.body);
  assert.ok(texts.some((body) => body.includes("25m rollups")), `expected resolution note in ${texts}`);
});

test("builder overview: sparklines carry latest values and padded temp range", () => {
  const spec = buildOverviewSpec(overviewInput());
  const sparks = Object.fromEntries(collect(spec, "sparkline").map((node) => [node.label, node]));
  assert.equal(sparks.CPU.latest, "20.0%");
  assert.deepEqual(sparks.CPU.values, [10, 20]);
  assert.equal(sparks.CPU.min, 0);
  assert.equal(sparks.Memory.latest, "50.0%");
  assert.equal(sparks.Temperature.latest, "70.0°C");
  assert.equal(sparks.Temperature.min, 68);
  assert.equal(sparks.Temperature.max, 72);
});

test("builder overview: byKind and consumers rows preserve bytes, percents and bars", () => {
  const spec = buildOverviewSpec(overviewInput());
  const rowsNodes = collect(spec, "rows");
  const kinds = rowsNodes.find((node) => node.rows.some((row) => row.label === "Agents"));
  assert.deepEqual(
    kinds.rows.map((row) => [row.label, row.valueText]),
    [
      ["Agents", "600 B · 60%"],
      ["System", "400 B · 40%"],
    ],
  );
  const consumers = rowsNodes.find((node) => node.title === "Largest consumers");
  assert.equal(consumers.rows[0].valueText, formatBytes(800));
  assert.equal(consumers.rows[0].barPercent, 100);
  assert.ok(consumers.rows[0].sub.includes("3 procs"), consumers.rows[0].sub);
});

test("builder overview: fewer than two history points yields no area chart", () => {
  const spec = buildOverviewSpec(overviewInput({ historyPoints: [] }));
  assert.equal(collect(spec, "chart").filter((chart) => chart.chartKind === "area").length, 0);
  const texts = collect(spec, "text").map((node) => node.body);
  assert.ok(texts.includes("Collecting history…"));
});

/* ---------------- threads / activity builders ---------------- */

test("builder threads: composition caption and empty state", () => {
  const spec = buildThreadsSpec([consumerFixture()]);
  const rows = collect(spec, "rows")[0];
  assert.equal(rows.title, "Memory by BB thread");
  assert.ok(rows.rows[0].sub.startsWith("node · python"), rows.rows[0].sub);

  const empty = buildThreadsSpec([]);
  assert.equal(empty.kind, "card");
  assert.equal(empty.title, "No BB thread is holding memory");
});

test("builder activity: rows carry action, age, tone and the stats line", () => {
  const spec = buildActivitySpec(
    [
      {
        id: 1,
        atMs: NOW - 120_000,
        level: "warn",
        headroomBytes: 400,
        usedFraction: 0.6,
        action: "relieved",
        detail: "Released fleet workers",
        bytesFreed: 100,
        threadId: null,
      },
    ],
    { nowMs: NOW },
  );
  assert.equal(spec.kind, "rows");
  assert.equal(spec.hint, "1 events");
  const [row] = spec.rows;
  assert.equal(row.label, "Relieved");
  assert.equal(row.valueText, "2m ago");
  assert.equal(row.tone, "warn");
  assert.ok(row.sub.startsWith("Released fleet workers "));
  assert.ok(row.sub.includes("400 B headroom · 60.0% used · 100 B released"), row.sub);

  const empty = buildActivitySpec([], { nowMs: NOW });
  assert.equal(empty.title, "The guard has not had to do anything");
});

/* ---------------- services builder ---------------- */

test("builder services: pill, metrics, strips and whitelisted buttons per monitor", () => {
  const view = monitorFixture();
  const spec = buildServicesSpec({ monitors: [view], nowMs: NOW });
  assert.equal(spec.kind, "stack");
  const card = spec.children.find((node) => node.title === "Homelab health");
  assert.equal(card.kind, "card");

  const pills = collect(card, "pill");
  assert.equal(pills[0].text, "Down · 3 failures");
  assert.equal(pills[0].tone, "critical");

  const metrics = Object.fromEntries(collect(card, "metric").map((node) => [node.label, node]));
  assert.equal(metrics.Latency.value, "123 ms");
  assert.equal(metrics.Latency.note, "1m ago");
  assert.equal(metrics["Uptime 24h"].value, "90.0%");
  assert.equal(metrics["Uptime 7d"].value, "--");
  assert.equal(metrics.Interval.value, "60s");
  assert.equal(metrics.Status.value, "200-399");

  const strips = collect(card, "strip");
  assert.equal(strips.length, 2);
  assert.deepEqual(strips[0].values, view.strip60.map((point) => point.ok));
  assert.equal(strips[0].values.length, 60);
  assert.deepEqual(strips[1].values, view.strip90.map((point) => point.ok));
  assert.equal(strips[1].values.length, 90);
  assert.ok(strips[0].values.includes(null));

  const buttons = collect(card, "button");
  assert.deepEqual(
    buttons.map((node) => node.action),
    [
      { type: "monitor-edit", monitorId: 7 },
      { type: "monitor-toggle", monitorId: 7, enabled: false },
    ],
  );
  assert.equal(buttons[1].label, "Pause");
});

test("builder services: empty monitor list renders the empty card", () => {
  const spec = buildServicesSpec({ monitors: [], nowMs: NOW });
  assert.equal(spec.kind, "card");
  assert.equal(spec.title, "No service monitors yet");
});

/* ---------------- cross-builder guarantees ---------------- */

test("every builder output parses, fits depth, and only emits whitelisted button actions", () => {
  const outputs = [
    buildOverviewSpec(overviewInput()),
    buildOverviewSpec(overviewInput({ historyPoints: [], consumers: [] })),
    buildThreadsSpec([consumerFixture()]),
    buildThreadsSpec([]),
    buildActivitySpec(
      [{ id: 1, atMs: NOW, level: "ok", headroomBytes: 1, usedFraction: 0.5, action: "observed", detail: "d", bytesFreed: 0, threadId: null }],
      { nowMs: NOW },
    ),
    buildServicesSpec({ monitors: [monitorFixture()], nowMs: NOW }),
    buildServicesSpec({ monitors: [], nowMs: NOW }),
    buildMachineChoiceSpec({
      machines: [
        { id: "local", name: "This machine", local: true, reachable: true },
        { id: "mac", name: "Mac", local: false, reachable: false },
      ],
      selectedId: "local",
    }),
    buildErrorCalloutSpec("boom", "overview"),
    buildErrorCalloutSpec("boom spec", "spec"),
  ];
  const whitelist = new Set(["range", "tab", "refresh", "monitor-toggle", "monitor-edit", "plan-refresh", "diagnose", "choice", "dismiss"]);
  for (const spec of outputs) {
    assert.equal(uiNodeSchema.safeParse(spec).success, true, JSON.stringify(spec).slice(0, 200));
    assert.equal(validateSpecDepth(spec), true);
    for (const button of collect(spec, "button")) {
      assert.ok(whitelist.has(button.action.type), `unexpected action ${button.action.type}`);
      assert.notEqual(button.label, "Delete");
    }
  }
});

test("builder overview: each sparkline gets its own card and quiet consumers skip the bar chart", () => {
  const spec = buildOverviewSpec(overviewInput({ consumers: [consumerFixture({ bytes: 10 })] }));
  const cards = collect(spec, "card");
  const sparkCards = cards.filter((card) => collect(card, "sparkline").length > 0);
  assert.ok(sparkCards.length >= 3, `expected per-sparkline cards, got ${sparkCards.length}`);
  for (const card of sparkCards) {
    assert.equal(collect(card, "sparkline").length, 1);
  }
  const barCard = cards.find((card) => card.title === "Largest consumers (RAM)");
  assert.ok(barCard !== undefined);
  assert.equal(collect(barCard, "chart").length, 0);
  const texts = collect(barCard, "text").map((node) => node.body).join(" ");
  assert.match(texts, /No large consumers right now/);
});

test("builder overview: temp tones use cold/warm/critical scale, CPU sparkline is line-only, sparkline cards pair into rows", () => {
  const pointsAt = (temp) => [
    { atMs: NOW - 60_000, cpuUsedPercent: 10, memUsedPercent: 50, load1: 1, tempCelsius: temp, thermalPressure: null, gpuTempCelsius: temp, gpuBusyPercent: null, vcnBusyPercent: null },
    { atMs: NOW, cpuUsedPercent: 10, memUsedPercent: 50, load1: 1, tempCelsius: temp, thermalPressure: null, gpuTempCelsius: temp, gpuBusyPercent: null, vcnBusyPercent: null },
  ];
  const tempToneOf = (temp) => {
    const spec = buildOverviewSpec(overviewInput({ dashboardPoints: pointsAt(temp) }));
    return collect(spec, "sparkline").find((node) => node.label === "Temperature")?.tone;
  };
  assert.equal(tempToneOf(30), "cold");
  assert.equal(tempToneOf(55), "warm");
  assert.equal(tempToneOf(90), "critical");
  const spec = buildOverviewSpec(overviewInput());
  const cpuSpark = collect(spec, "sparkline").find((node) => node.label === "CPU");
  assert.equal(cpuSpark.filled, false);
  const pairedRows = collect(spec, "row").filter((row) => row.children.length === 2 && row.children.every((child) => child.kind === "card"));
  assert.ok(pairedRows.length >= 1, "expected at least one two-card row for desktop pairing");
});

test("builder services: Last status metric carries code, down duration and probe error", () => {
  const view = monitorFixture({ lastError: "connect ECONNREFUSED 127.0.0.1:9" });
  const spec = buildServicesSpec({ monitors: [view], nowMs: NOW });
  const metric = collect(spec, "metric").find((node) => node.label === "Last status");
  assert.ok(metric !== undefined);
  assert.equal(metric.value, "500");
  assert.match(metric.note ?? "", /down /);
  assert.equal(metric.tone, "critical");
});

test("builder relief: summary and result specs carry totals and per-item rows without actions", () => {
  const plan = { builtAtMs: NOW, candidates: [], safeBytes: 900, disruptiveBytes: 100 };
  const summary = buildReliefSummarySpec(plan);
  assert.equal(summary.kind, "card");
  assert.equal(summary.title, "Plan summary");
  const summaryMetrics = collect(summary, "metric");
  assert.deepEqual(summaryMetrics.map((m) => m.label), ["Safe to free", "Disruptive"]);
  const result = buildReliefResultSpec(
    {
      dryRun: true,
      succeeded: 1,
      failed: 1,
      bytesFreed: 500,
      items: [
        { id: "a", label: "old browser", ok: true, bytes: 500, detail: "stopped" },
        { id: "b", label: "busy worker", ok: false, bytes: 0, detail: "refused" },
      ],
    },
    true,
  );
  assert.equal(result.title, "Dry run result");
  const texts = collect(result, "text").map((n) => n.body).join(" ");
  assert.match(texts, /previous plan/);
  const rows = collect(result, "rows").flatMap((n) => n.rows);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].label, "old browser");
  assert.equal(collect(result, "button").length, 0);
});

test("builder consumers: deleted exe reason appears in the sub line", () => {
  const spec = buildOverviewSpec(
    overviewInput({ consumers: [consumerFixture({ deletedExe: true, threadTitle: null })] }),
  );
  const rows = collect(spec, "rows").flatMap((node) => node.rows);
  assert.ok(rows.some((row) => (row.sub ?? "").includes("deleted exe")), JSON.stringify(rows.map((r) => r.sub)));
});

test("builder overview: over-long consumer labels are trimmed to the spec cap", () => {
  const longLabel = "java " + "x".repeat(300);
  const spec = buildOverviewSpec(overviewInput({ consumers: [consumerFixture({ label: longLabel, bytes: 900 })] }));
  const rows = collect(spec, "rows").flatMap((node) => node.rows);
  const row = rows.find((entry) => entry.label.startsWith("java"));
  assert.ok(row !== undefined);
  assert.ok(row.label.length <= 200, `label length ${row.label.length}`);
  assert.equal(uiNodeSchema.safeParse(spec).success, true);
});

test("builder overview: donut, bar chart and High now card render, axis labels are short times", () => {
  const spec = buildOverviewSpec(
    overviewInput({
      consumers: [
        consumerFixture({ instantCpuPercent: 30, bytes: 900 }),
        consumerFixture({ id: "c2", label: "hot worker", instantCpuPercent: 80, bytes: 100 }),
      ],
    }),
  );
  const chartKinds = collect(spec, "chart").map((chart) => chart.chartKind);
  assert.ok(chartKinds.includes("donut"), `expected donut chart in ${chartKinds}`);
  assert.ok(chartKinds.includes("bar"), `expected bar chart in ${chartKinds}`);
  const area = collect(spec, "chart").find((chart) => chart.chartKind === "area");
  assert.ok(area.labels.every((label) => /^\d{2}:\d{2}$/.test(label)), `labels: ${area.labels}`);
  const rowsTitles = collect(spec, "rows").map((row) => row.title);
  assert.ok(rowsTitles.includes("High now"), `rows: ${rowsTitles}`);
  assert.ok(rowsTitles.includes("Needs attention"), `rows: ${rowsTitles}`);
});

/* ---------------- Phase 6: calendar heatmap ---------------- */

// Local-noon constructors keep the weekday identical in builder and test in
// any timezone (a midnight bucket could shift a date across DST edges).
const DAY = 86_400_000;
const mondayMs = new Date(2026, 11, 14, 12).getTime(); // Mon 14 Dec 2026
const stripFrom = (startMs, oks) => oks.map((ok, i) => ({ atMs: startMs + i * DAY, ok }));

test("calendarizeStrip90: empty input yields no weeks", () => {
  assert.deepEqual(calendarizeStrip90([]), []);
});

test("calendarizeStrip90: Monday start needs no leading pad, ok/fail/null map to 1/2/0", () => {
  assert.equal((new Date(mondayMs).getDay() + 6) % 7, 0, "fixture anchor must be a Monday");
  assert.deepEqual(calendarizeStrip90(stripFrom(mondayMs, [true, false, null])), [[1, 2, 0, 0, 0, 0, 0]]);
});

test("calendarizeStrip90: Wednesday start pads two leading no-data cells", () => {
  const wednesdayMs = mondayMs + 2 * DAY;
  assert.equal((new Date(wednesdayMs).getDay() + 6) % 7, 2, "fixture anchor must be a Wednesday");
  assert.deepEqual(calendarizeStrip90(stripFrom(wednesdayMs, [true])), [[0, 0, 1, 0, 0, 0, 0]]);
});

test("calendarizeStrip90: exact week stays one week, partial final week pads to 7", () => {
  const full = calendarizeStrip90(stripFrom(mondayMs, [true, true, false, null, true, false, true]));
  assert.deepEqual(full, [[1, 1, 2, 0, 1, 2, 1]]);
  const partial = calendarizeStrip90(stripFrom(mondayMs, [true, false, null, true, true, false, null, true, false]));
  assert.deepEqual(partial, [
    [1, 2, 0, 1, 1, 2, 0],
    [1, 2, 0, 0, 0, 0, 0],
  ]);
  for (const week of partial) assert.equal(week.length, 7);
});

test("builder services: heatmap node after the 90d strip encodes the calendarized strip", () => {
  const oks = [true, false, null, true, true, false, null, true, false];
  const view = monitorFixture({ strip90: stripFrom(mondayMs, oks) });
  const spec = buildServicesSpec({ monitors: [view], nowMs: NOW });
  const heatmaps = collect(spec, "heatmap");
  assert.equal(heatmaps.length, 1);
  assert.equal(heatmaps[0].label, "90 days");
  assert.deepEqual(heatmaps[0].weeks, [
    [1, 2, 0, 1, 1, 2, 0],
    [1, 2, 0, 0, 0, 0, 0],
  ]);
  assert.equal(
    heatmaps[0].ariaLabel,
    "Homelab health: last 90 days, 4 ok days, 3 failed days, 2 days without a probe",
  );
  const card = spec.children.find((node) => node.title === "Homelab health");
  const kinds = card.children.map((node) => node.kind);
  assert.deepEqual(kinds.slice(0, 4), ["row", "strip", "strip", "heatmap"]);
  assert.equal(uiNodeSchema.safeParse(spec).success, true);
});

test("builder services: no heatmap node when strip90 is empty", () => {
  const spec = buildServicesSpec({ monitors: [monitorFixture({ strip90: [] })], nowMs: NOW });
  assert.equal(collect(spec, "heatmap").length, 0);
});

/* ---------------- Phase 6: headroom distribution histogram ---------------- */

function metricPointFixture(atMs, headroomBytes, overrides = {}) {
  return {
    atMs,
    cpuUsedPercent: 10,
    memUsedPercent: 40,
    load1: null,
    headroomBytes,
    swapUsedBytes: null,
    compressedBytes: null,
    cpuCelsius: 60,
    gpuCelsius: null,
    gpuBusyPercent: null,
    vcnBusyPercent: null,
    ...overrides,
  };
}

test("builder overview: headroom distribution bins 12 points into 12 bins summing to the point count", () => {
  const headrooms = [0, 0, 100, 200, 200, 200, 300, 400, 500, 600, 700, 1100];
  const metricPoints = headrooms.map((value, i) => metricPointFixture(NOW - (11 - i) * 60_000, value));
  const spec = buildOverviewSpec(overviewInput({ rangeMs: 3_600_000, metricPoints }));
  const card = collect(spec, "card").find((node) => node.title === "Headroom distribution");
  assert.ok(card !== undefined, "expected a Headroom distribution card");
  const [chart] = collect(card, "chart");
  assert.equal(chart.chartKind, "bar");
  assert.equal(chart.unit, "samples");
  assert.equal(chart.source, "range distribution");
  assert.equal(chart.labels.length, HEADROOM_HISTOGRAM_BINS);
  assert.equal(chart.labels[0], formatBytes(0));
  assert.deepEqual(chart.series[0].values, [2, 1, 3, 1, 1, 1, 1, 1, 0, 0, 0, 1]);
  assert.equal(
    chart.series[0].values.reduce((sum, count) => sum + count, 0),
    metricPoints.length,
  );
  // Placed after the history/dashboard area and before Memory by kind (donut card).
  const titles = spec.children.map((node) => node.title);
  const histogramAt = titles.indexOf("Headroom distribution");
  assert.ok(histogramAt > 0, `histogram position in ${titles}`);
  assert.ok(titles.indexOf("Memory by kind") > histogramAt, `order in ${titles}`);
  assert.equal(uiNodeSchema.safeParse(spec).success, true);
});

test("builder overview: histogram absent below 12 points and when all headrooms are equal", () => {
  const few = buildOverviewSpec(overviewInput());
  assert.equal(collect(few, "card").some((node) => node.title === "Headroom distribution"), false);
  const flatPoints = Array.from({ length: 12 }, (_, i) => metricPointFixture(NOW - (11 - i) * 60_000, 500));
  const flat = buildOverviewSpec(overviewInput({ rangeMs: 3_600_000, metricPoints: flatPoints }));
  assert.equal(collect(flat, "card").some((node) => node.title === "Headroom distribution"), false);
});

/* ---------------- Phase 6: 1h range sparkline alignment ---------------- */

test("builder overview 1h: sparse nulls keep 1:1 sparkline lengths and an aligned area chart", () => {
  const metricPoints = [
    metricPointFixture(NOW - 240_000, 300, { cpuUsedPercent: 10, cpuCelsius: 60 }),
    metricPointFixture(NOW - 180_000, null, { cpuUsedPercent: null, cpuCelsius: null }),
    metricPointFixture(NOW - 120_000, 400, { cpuUsedPercent: 20, cpuCelsius: 62 }),
    metricPointFixture(NOW - 60_000, 500, { cpuUsedPercent: null, cpuCelsius: null }),
    metricPointFixture(NOW, 600, { cpuUsedPercent: 30, cpuCelsius: 64 }),
  ];
  const spec = buildOverviewSpec(
    overviewInput({ rangeMs: 3_600_000, metricPoints, dashboardPoints: undefined }),
  );
  assert.equal(uiNodeSchema.safeParse(spec).success, true);
  const sparks = Object.fromEntries(collect(spec, "sparkline").map((node) => [node.label, node]));
  for (const label of ["CPU", "Memory", "Temperature"]) {
    assert.equal(sparks[label].values.length, metricPoints.length, `${label} length`);
  }
  assert.deepEqual(sparks.CPU.values, [10, null, 20, null, 30]);
  assert.deepEqual(sparks.Temperature.values, [60, null, 62, null, 64]);
  const area = collect(spec, "chart").find((chart) => chart.chartKind === "area");
  assert.deepEqual(area.series[0].values, [300, 400, 500, 600]);
  assert.equal(area.labels.length, area.series[0].values.length);
});

/* ---------------- hero spec (spec-driven PressureBand) ---------------- */

function heroMetrics(pressure) {
  const spec = buildHeroSpec(pressure);
  assert.equal(spec.kind, "stack");
  const [tilesRow] = spec.children;
  assert.equal(tilesRow.kind, "row");
  return { spec, metrics: Object.fromEntries(tilesRow.children.map((node) => [node.label, node])) };
}

test("builder hero: tiles carry pressure values, notes, tones and one-sentence tooltips", () => {
  const pressure = pressureFixture({
    signals: [{ level: "warn", detail: "Swap is growing" }],
    sample: {
      swapInRate: 5,
      wiredBytes: 100,
      cachedFileBytes: 200,
      temp: { cpuCelsius: 30, gpuCelsius: 90, source: "k10temp Tctl", vcnBusyPercent: 12, gpuBusyPercent: null },
    },
  });
  const { spec, metrics } = heroMetrics(pressure);
  assert.equal(uiNodeSchema.safeParse(spec).success, true);
  assert.equal(metrics.Headroom.value, formatBytes(400));
  assert.equal(metrics.Headroom.note, "before it pages");
  assert.equal(metrics.Headroom.tone, "warn"); // levelTone("warn")
  assert.equal(metrics.Compressed.value, formatBytes(100));
  assert.equal(metrics.Compressed.note, "2.0x squeeze");
  assert.equal(metrics.Swap.value, formatBytes(50));
  assert.equal(metrics.Swap.note, `of ${formatBytes(0)}`);
  assert.equal(metrics["Paging in"].value, formatRate(5));
  assert.equal(metrics["Paging in"].tone, "warn");
  assert.equal(metrics["Paging in"].note, "reading memory off disk");
  assert.equal(metrics["CPU temp"].value, "30.0°C");
  assert.equal(metrics["CPU temp"].tone, "cold");
  assert.equal(metrics["CPU temp"].note, "k10temp Tctl");
  assert.equal(metrics["GPU temp"].value, "90.0°C");
  assert.equal(metrics["GPU temp"].tone, "critical");
  assert.equal(metrics["GPU temp"].note, "VCN 12%");
  for (const [label, key] of [
    ["Headroom", "headroom"],
    ["Compressed", "compressed"],
    ["Swap", "swap"],
    ["Paging in", "pagingIn"],
    ["CPU temp", "cpuTemp"],
    ["GPU temp", "gpuTemp"],
  ]) {
    assert.equal(metrics[label].tooltip, HERO_TOOLTIPS[key], label);
    assert.ok(metrics[label].tooltip.length <= 200, label);
    // One plain sentence happens to carry no sentence-internal period here.
    assert.equal(metrics[label].tooltip.endsWith("."), true, label);
  }
});

test("builder hero: thermal tones follow cold/warm/critical, idle paging is neutral, no sensors means no temp tiles", () => {
  const warm = heroMetrics(
    pressureFixture({ sample: { temp: { cpuCelsius: 55, gpuCelsius: 55, source: null } } }),
  ).metrics;
  assert.equal(warm["CPU temp"].tone, "warm");
  assert.equal(warm["GPU temp"].tone, "warm");
  assert.equal(warm["Paging in"].value, "—");
  assert.equal(warm["Paging in"].tone, "neutral");
  assert.equal(warm["Paging in"].note, "not paging");

  const noTemp = heroMetrics(pressureFixture()).metrics; // fixture temp is all-null
  assert.equal(noTemp["CPU temp"], undefined);
  assert.equal(noTemp["GPU temp"], undefined);
  assert.deepEqual(Object.keys(noTemp), ["Headroom", "Compressed", "Swap", "Paging in"]);
});

test("builder hero: segmented composition mirrors the sample split and signal texts fall back to the reason", () => {
  const withSignals = buildHeroSpec(
    pressureFixture({
      signals: [
        { level: "critical", detail: "Headroom nearly gone" },
        { level: "warn", detail: "Swap is growing" },
      ],
      sample: { wiredBytes: 100, cachedFileBytes: 200 },
    }),
  );
  const [segmented] = collect(withSignals, "segmented");
  assert.deepEqual(
    segmented.segments.map((segment) => segment.label),
    ["App memory", "Wired", "Compressed", "Cached files"],
  );
  assert.deepEqual(
    segmented.segments.map((segment) => segment.percent),
    [50, 10, 10, 20],
  );
  const texts = collect(withSignals, "text").map((node) => [node.body, node.tone]);
  assert.deepEqual(texts, [
    ["Headroom nearly gone", "critical"],
    ["Swap is growing", "warn"],
  ]);

  const quiet = buildHeroSpec(pressureFixture());
  assert.deepEqual(collect(quiet, "text").map((node) => [node.body, node.tone]), [["fixture", "neutral"]]);
});

/* ---------------- tooltip schema bounds ---------------- */

test("ui-spec: tooltip is accepted on metric, sparkline and chart nodes and bounded at 200 chars", () => {
  const tip = "x".repeat(200);
  assert.equal(uiNodeSchema.safeParse({ kind: "metric", label: "A", value: "1", tooltip: tip }).success, true);
  assert.equal(
    uiNodeSchema.safeParse({ kind: "metric", label: "A", value: "1", tooltip: "x".repeat(201) }).success,
    false,
  );
  assert.equal(
    uiNodeSchema.safeParse({ kind: "sparkline", label: "CPU", values: [1, 2], tooltip: "warm CPU" }).success,
    true,
  );
  assert.equal(
    uiNodeSchema.safeParse({
      kind: "chart",
      chartKind: "area",
      labels: ["a"],
      series: [{ name: "H", values: [1] }],
      tooltip: "headroom over time",
    }).success,
    true,
  );
  assert.equal(
    uiNodeSchema.safeParse({
      kind: "chart",
      chartKind: "area",
      labels: ["a"],
      series: [{ name: "H", values: [1] }],
      tooltip: "x".repeat(201),
    }).success,
    false,
  );
});

/* ---------------- diagnose action ---------------- */

test("ui-spec: diagnose action validates with a bounded topic and unknown actions stay rejected", () => {
  assert.equal(uiActionSchema.safeParse({ type: "diagnose", topic: "swap growing" }).success, true);
  assert.equal(uiActionSchema.safeParse({ type: "diagnose", topic: "x".repeat(80) }).success, true);
  assert.equal(uiActionSchema.safeParse({ type: "diagnose", topic: "x".repeat(81) }).success, false);
  assert.equal(uiActionSchema.safeParse({ type: "diagnose", topic: "" }).success, false);
  assert.equal(uiActionSchema.safeParse({ type: "diagnose" }).success, false);
  assert.equal(uiActionSchema.safeParse({ type: "nuke", topic: "x" }).success, false);
  assert.equal(
    uiNodeSchema.safeParse({
      kind: "button",
      label: "Diagnose",
      action: { type: "diagnose", topic: "Homelab health" },
    }).success,
    true,
  );
});

/* ---------------- overview Diagnostics card ---------------- */

const quietConsumer = () => consumerFixture({ id: "q1", label: "quiet worker", bytes: 10, ageSeconds: 60 });

test("builder overview: healthy fixture has no Diagnostics card", () => {
  const spec = buildOverviewSpec(overviewInput({ consumers: [quietConsumer()] }));
  assert.equal(collect(spec, "card").some((node) => node.title === "Diagnostics"), false);
  assert.equal(collect(spec, "button").filter((node) => node.action.type === "diagnose").length, 0);
});

test("builder overview: signals produce a Diagnostics card before Needs attention with a diagnose button", () => {
  const spec = buildOverviewSpec(
    overviewInput({
      pressure: pressureFixture({ signals: [{ level: "critical", detail: "Headroom is nearly gone" }] }),
      consumers: [consumerFixture({ id: "h1", label: "hot worker", instantCpuPercent: 80, bytes: 100 })],
    }),
  );
  assert.equal(uiNodeSchema.safeParse(spec).success, true);
  const titles = spec.children.map((node) => node.title);
  const diagnosticsAt = titles.indexOf("Diagnostics");
  assert.ok(diagnosticsAt >= 0, `expected Diagnostics in ${titles}`);
  assert.ok(diagnosticsAt < titles.indexOf("Needs attention"), `order in ${titles}`);
  const card = collect(spec, "card").find((node) => node.title === "Diagnostics");
  const texts = collect(card, "text").map((node) => node.body);
  assert.ok(texts.includes("Headroom is nearly gone"), texts.join(" | "));
  assert.ok(texts.some((body) => body.includes("Recommended next step")), texts.join(" | "));
  const buttons = collect(card, "button").filter((node) => node.action.type === "diagnose");
  assert.equal(buttons.length, 1);
  assert.equal(buttons[0].action.topic, "Headroom is nearly gone");
});

test("builder overview: attention-only fixture topics the first attention consumer, bounded at 80 chars", () => {
  const longLabel = "hot " + "x".repeat(120);
  const spec = buildOverviewSpec(
    overviewInput({ consumers: [consumerFixture({ id: "a1", label: longLabel, instantCpuPercent: 80, bytes: 100 })] }),
  );
  assert.equal(uiNodeSchema.safeParse(spec).success, true);
  const card = collect(spec, "card").find((node) => node.title === "Diagnostics");
  assert.ok(card !== undefined, "expected a Diagnostics card for an attention consumer");
  const [button] = collect(card, "button").filter((node) => node.action.type === "diagnose");
  assert.ok(button.action.topic.startsWith("Needs attention: hot "));
  assert.ok(button.action.topic.length <= 80, `topic length ${button.action.topic.length}`);
});

/* ---------------- services diagnostics affordance ---------------- */

test("builder services: a down monitor prepends a Needs attention card with a diagnose button", () => {
  const spec = buildServicesSpec({ monitors: [monitorFixture()], nowMs: NOW });
  assert.equal(uiNodeSchema.safeParse(spec).success, true);
  const [first] = spec.children;
  assert.equal(first.kind, "card");
  assert.equal(first.title, "Needs attention");
  const texts = collect(first, "text").map((node) => node.body);
  assert.ok(
    texts.some((body) => body.includes("Homelab health") && body.includes("Down") && body.includes("3 failures")),
    texts.join(" | "),
  );
  assert.ok(texts.some((body) => body.includes("down for")), texts.join(" | "));
  const buttons = collect(first, "button").filter((node) => node.action.type === "diagnose");
  assert.equal(buttons.length, 1);
  assert.equal(buttons[0].action.topic, "Homelab health");
});

test("builder services: up monitors get no Needs attention card and no diagnose button; mixed lists only diagnose the down ones", () => {
  const down = monitorFixture();
  const upView = monitorFixture({
    state: "up",
    monitor: { ...monitorFixture().monitor, id: 9, name: "Quiet service", consecutiveFailures: 0, downSinceMs: null, lastOk: true },
  });

  const onlyUp = buildServicesSpec({ monitors: [upView], nowMs: NOW });
  assert.equal(collect(onlyUp, "card").some((node) => node.title === "Needs attention"), false);
  assert.equal(collect(onlyUp, "button").filter((node) => node.action.type === "diagnose").length, 0);

  const mixed = buildServicesSpec({ monitors: [upView, down], nowMs: NOW });
  const [first] = mixed.children;
  assert.equal(first.title, "Needs attention");
  const diagnoseButtons = collect(mixed, "button").filter((node) => node.action.type === "diagnose");
  assert.deepEqual(
    diagnoseButtons.map((node) => node.action.topic),
    ["Homelab health"],
  );
  const texts = collect(first, "text").map((node) => node.body);
  assert.ok(texts.every((body) => !body.includes("Quiet service")), texts.join(" | "));
});

/* ---------------- choice and callout nodes ---------------- */

test("ui-spec: choice node parses, options are bounded 1..50 and unique, unknown fields and actions are rejected", () => {
  const choice = {
    kind: "choice",
    label: "Machine",
    options: [
      { value: "local", label: "This machine" },
      { value: "mac", label: "Mac (unreachable)" },
    ],
    value: "local",
    actionId: "machine",
  };
  const parsed = uiNodeSchema.safeParse(choice);
  assert.equal(parsed.success, true);
  assert.deepEqual(parsed.data, choice);
  // Leaf node: the generic countNodes/specDepth recursion needs no case.
  assert.equal(countNodes(choice), 1);
  assert.equal(specDepth(choice), 1);

  assert.equal(uiNodeSchema.safeParse({ ...choice, options: [] }).success, false);
  const fifty = Array.from({ length: 50 }, (_, i) => ({ value: `m${i}`, label: `M${i}` }));
  assert.equal(uiNodeSchema.safeParse({ ...choice, options: fifty, value: "m49" }).success, true);
  assert.equal(
    uiNodeSchema.safeParse({ ...choice, options: [...fifty, { value: "m50", label: "M50" }], value: "m50" }).success,
    false,
  );
  assert.equal(
    uiNodeSchema.safeParse({
      ...choice,
      options: [
        { value: "local", label: "A" },
        { value: "local", label: "B" },
      ],
    }).success,
    false,
  );
  assert.equal(uiNodeSchema.safeParse({ ...choice, extra: true }).success, false);
  assert.equal(uiNodeSchema.safeParse({ ...choice, options: [{ value: "x".repeat(129), label: "A" }] }).success, false);

  assert.equal(uiActionSchema.safeParse({ type: "choice", id: "machine", value: "mac" }).success, true);
  assert.equal(uiActionSchema.safeParse({ type: "choice", id: "machine" }).success, false);
  assert.equal(uiActionSchema.safeParse({ type: "choice", id: "machine", value: "" }).success, false);
  assert.equal(uiActionSchema.safeParse({ type: "dismiss", id: "dismiss-error" }).success, true);
  assert.equal(uiActionSchema.safeParse({ type: "dismiss" }).success, false);
  assert.equal(uiActionSchema.safeParse({ type: "teleport", id: "machine", value: "mac" }).success, false);
});

test("ui-spec: callout node parses minimally and fully, and rejects unknown fields and over-long bodies", () => {
  const minimal = { kind: "callout", body: "Something stale" };
  assert.equal(uiNodeSchema.safeParse(minimal).success, true);
  assert.equal(countNodes(minimal), 1);
  assert.equal(specDepth(minimal), 1);

  const full = {
    kind: "callout",
    tone: "critical",
    title: "Could not refresh",
    body: "network down",
    dismissActionId: "dismiss-error",
  };
  const parsed = uiNodeSchema.safeParse(full);
  assert.equal(parsed.success, true);
  assert.deepEqual(parsed.data, full);
  assert.equal(uiNodeSchema.safeParse({ ...full, extra: true }).success, false);
  assert.equal(uiNodeSchema.safeParse({ ...full, body: "x".repeat(1001) }).success, false);
  assert.equal(uiNodeSchema.safeParse({ ...full, dismissActionId: "" }).success, false);
});

test("builder machine choice: maps machines with the unreachable suffix, selected value and machine actionId", () => {
  const spec = buildMachineChoiceSpec({
    machines: [
      { id: "local", name: "This machine", local: true, reachable: true },
      { id: "mac", name: "Mac", local: false, reachable: false },
      { id: "linux-box", name: "Linux box", local: false },
    ],
    selectedId: "mac",
  });
  assert.deepEqual(spec, {
    kind: "choice",
    label: "Machine",
    options: [
      { value: "local", label: "This machine" },
      { value: "mac", label: "Mac (unreachable)" },
      { value: "linux-box", label: "Linux box" },
    ],
    value: "mac",
    actionId: "machine",
  });
  assert.equal(uiNodeSchema.safeParse(spec).success, true);

  const many = Array.from({ length: 55 }, (_, i) => ({
    id: `m${i}`,
    name: `Machine ${i}`,
    local: i === 0,
  }));
  const capped = buildMachineChoiceSpec({ machines: many, selectedId: "m54" });
  assert.equal(capped.options.length, 50);
  assert.equal(capped.value, "m54");
  assert.ok(capped.options.some((option) => option.value === "m54"));
  assert.equal(uiNodeSchema.safeParse(capped).success, true);
});

test("builder error callout: critical tone, refresh title, body truncated at 300 and dismiss id, for both contexts", () => {
  assert.deepEqual(buildErrorCalloutSpec("boom", "overview"), {
    kind: "callout",
    tone: "critical",
    title: "Could not refresh",
    body: "boom",
    dismissActionId: "dismiss-error",
  });

  const long = buildErrorCalloutSpec("x".repeat(400), "spec");
  assert.equal(long.kind, "callout");
  assert.equal(long.tone, "critical");
  assert.equal(long.title, "Could not refresh");
  assert.equal(long.dismissActionId, "dismiss-error");
  assert.equal(long.body.length, 300);
  assert.ok(long.body.startsWith("x".repeat(299)));
  assert.ok(long.body.endsWith("…"));
  assert.equal(uiNodeSchema.safeParse(long).success, true);
  assert.equal(uiNodeSchema.safeParse(buildErrorCalloutSpec("boom", "overview")).success, true);
});
