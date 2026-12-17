/**
 * Phase 5: chart tuning (ui-spec fields, builder defaults, threshold
 * derivation from pressure thresholds) and bandwidth telemetry (store
 * rate derivation from successive IO counters, persistence, history
 * join, formatBps, conditional tiles/sparklines).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import Database from "better-sqlite3";
import { memorySampleSchema, metricPointSchema } from "../lib/contract.ts";
import { formatBps } from "../lib/format.ts";
import { MIGRATIONS, Store } from "../lib/store.ts";
import { uiNodeSchema } from "../lib/ui-spec.ts";
import { buildOverviewSpec } from "../lib/ui-builder.ts";

const NOW = 1_700_000_100_000;

/* ---------------- fixtures ---------------- */

function pressureFixture(sampleOverrides = {}, thresholdOverrides = {}) {
  return {
    level: "warn",
    reason: "fixture",
    signals: [],
    thresholds: { watchPercent: 70, warnPercent: 85, criticalPercent: 95, minHeadroomGb: 1, swapRateMbPerMin: 10, ...thresholdOverrides },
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
      compressionRatio: 1,
      kernelPressure: null,
      ...sampleOverrides,
    },
  };
}

function historyFixture() {
  return [
    { atMs: NOW - 120_000, usedBytes: 700, headroomBytes: 300, swapUsedBytes: 0, compressedBytes: 0 },
    { atMs: NOW - 60_000, usedBytes: 600, headroomBytes: 400, swapUsedBytes: 0, compressedBytes: 0 },
    { atMs: NOW, usedBytes: 500, headroomBytes: 500, swapUsedBytes: 0, compressedBytes: 0 },
  ];
}

function collect(spec, kind) {
  const found = [];
  const walk = (node) => {
    if (node.kind === kind) found.push(node);
    for (const child of node.children ?? []) walk(child);
  };
  walk(spec);
  return found;
}

function ioSample(atMs, io, overrides = {}) {
  return {
    atMs,
    totalBytes: 16384000,
    freeBytes: 1000000,
    appBytes: 8000000,
    wiredBytes: 2000000,
    compressedBytes: 100,
    cachedFileBytes: 3000000,
    purgeableBytes: 0,
    headroomBytes: 5000000,
    usedBytes: 10000000,
    swapTotalBytes: 4000000,
    swapUsedBytes: 1000000,
    swapInRate: 0,
    swapOutRate: 0,
    compressionRatio: 1,
    kernelPressure: null,
    io,
    ...overrides,
  };
}

function freshStore() {
  const db = new Database(":memory:");
  for (const sql of MIGRATIONS) db.exec(sql);
  return { db, store: new Store(db) };
}

/* ---------------- ui-spec schema ---------------- */

test("ui-spec accepts Phase 5 chart/sparkline tuning fields within bounds", () => {
  const chart = {
    kind: "chart",
    chartKind: "area",
    labels: ["a", "b"],
    series: [{ name: "H", values: [1, 2] }],
    smooth: true,
    gradient: true,
    axisLabels: true,
    thresholds: [
      { value: 150, label: "warn", tone: "warn" },
      { value: 50, label: "critical", tone: "critical" },
    ],
  };
  assert.equal(uiNodeSchema.safeParse(chart).success, true);
  assert.equal(uiNodeSchema.safeParse({ ...chart, thresholds: [...chart.thresholds, { value: 1 }, { value: 2 }] }).success, false, "more than 3 thresholds rejected");
  assert.equal(uiNodeSchema.safeParse({ ...chart, thresholds: [{ value: Number.POSITIVE_INFINITY }] }).success, false, "non-finite threshold rejected");
  assert.equal(uiNodeSchema.safeParse({ ...chart, thresholds: [{ value: Number.NaN }] }).success, false, "NaN threshold rejected");
  assert.equal(uiNodeSchema.safeParse({ ...chart, thresholds: [{ value: 1, label: "x".repeat(25) }] }).success, false, "threshold label over 24 chars rejected");

  const sparkline = { kind: "sparkline", label: "CPU", values: [1, 2], smooth: true, gradient: true };
  assert.equal(uiNodeSchema.safeParse(sparkline).success, true);
  // Old shapes without the new fields still validate (additive contract).
  assert.equal(uiNodeSchema.safeParse({ kind: "chart", chartKind: "area", labels: ["a"], series: [{ name: "H", values: [1] }] }).success, true);
  assert.equal(uiNodeSchema.safeParse({ kind: "sparkline", label: "CPU", values: [1] }).success, true);
});

test("contract: io counters and rate fields are additive and nullable", () => {
  const sample = ioSample(NOW, { diskReadBytesTotal: 1, diskWriteBytesTotal: null, netRxBytesTotal: 3, netTxBytesTotal: 4 });
  assert.equal(memorySampleSchema.safeParse(sample).success, true);
  const withoutIo = ioSample(NOW, undefined);
  delete withoutIo.io;
  assert.equal(memorySampleSchema.safeParse(withoutIo).success, true);
  assert.equal(
    metricPointSchema.safeParse({
      atMs: 1, cpuUsedPercent: 1, memUsedPercent: 1, load1: null, headroomBytes: 1,
      swapUsedBytes: null, compressedBytes: null, cpuCelsius: null, gpuCelsius: null,
      gpuBusyPercent: null, vcnBusyPercent: null,
      diskReadBps: 10, diskWriteBps: null, netRxBps: 30, netTxBps: 40,
    }).success,
    true,
  );
});

/* ---------------- formatBps ---------------- */

test("formatBps thresholds: B/s whole below 1 KiB, one decimal above", () => {
  assert.equal(formatBps(0), "0 B/s");
  assert.equal(formatBps(999), "999 B/s");
  assert.equal(formatBps(1024), "1.0 KB/s");
  assert.equal(formatBps(1500), "1.5 KB/s");
  assert.equal(formatBps(2048), "2.0 KB/s");
  assert.equal(formatBps(1024 * 1024), "1.0 MB/s");
  assert.equal(formatBps(1.5 * 1024 * 1024), "1.5 MB/s");
  assert.equal(formatBps(Number.NaN), "0 B/s");
  assert.equal(formatBps(-5), "0 B/s");
});

/* ---------------- builder chart tuning ---------------- */

test("builder headroom chart carries smooth/gradient/axisLabels and derived threshold lines", () => {
  const spec = buildOverviewSpec({
    pressure: pressureFixture(),
    historyPoints: historyFixture(),
    consumers: [],
    byKind: [],
    dashboardPoints: [],
  });
  const charts = collect(spec, "chart");
  assert.equal(charts.length, 1);
  assert.equal(charts[0].smooth, true);
  assert.equal(charts[0].gradient, true);
  assert.equal(charts[0].axisLabels, true);
  // totalBytes 1000: warn 85% -> 150 headroom bytes, critical 95% -> 50.
  assert.deepEqual(charts[0].thresholds, [
    { value: 150, label: "warn", tone: "warn" },
    { value: 50, label: "critical", tone: "critical" },
  ]);
  assert.equal(uiNodeSchema.safeParse(charts[0]).success, true);

  // Equal warn/critical percents: boundaries coincide, so no lines.
  const equalSpec = buildOverviewSpec({
    pressure: pressureFixture({}, { warnPercent: 95, criticalPercent: 95 }),
    historyPoints: historyFixture(),
    consumers: [],
    byKind: [],
    dashboardPoints: [],
  });
  assert.equal(collect(equalSpec, "chart")[0].thresholds, undefined);

  // Boundary outside the plotted domain (chart max 500): warn 10% of
  // 1000 = 900 headroom bytes is above the chart, critical 100% = 0 is
  // inside at the floor.
  const outsideSpec = buildOverviewSpec({
    pressure: pressureFixture({}, { warnPercent: 10, criticalPercent: 100 }),
    historyPoints: historyFixture(),
    consumers: [],
    byKind: [],
    dashboardPoints: [],
  });
  assert.deepEqual(collect(outsideSpec, "chart")[0].thresholds, [
    { value: 0, label: "critical", tone: "critical" },
  ]);
});

test("builder sparklines carry smooth/gradient flags on every existing sparkline", () => {
  const points = [
    { atMs: NOW - 60_000, cpuUsedPercent: 10, memUsedPercent: 50, load1: 1, tempCelsius: 70, thermalPressure: null, gpuTempCelsius: 60, gpuBusyPercent: 30, vcnBusyPercent: null },
    { atMs: NOW, cpuUsedPercent: 20, memUsedPercent: 50, load1: 1, tempCelsius: 70, thermalPressure: null, gpuTempCelsius: 62, gpuBusyPercent: 40, vcnBusyPercent: null },
  ];
  const spec = buildOverviewSpec({
    pressure: pressureFixture(),
    historyPoints: historyFixture(),
    consumers: [],
    byKind: [],
    dashboardPoints: points,
  });
  const sparks = collect(spec, "sparkline");
  assert.ok(sparks.length >= 3);
  for (const spark of sparks) {
    assert.equal(spark.smooth, true, spark.label);
    assert.equal(spark.gradient, true, spark.label);
  }
});

/* ---------------- builder IO tiles and sparklines ---------------- */

test("builder IO tiles and sparklines appear only with rate data", () => {
  const base = {
    pressure: pressureFixture(),
    historyPoints: historyFixture(),
    consumers: [],
    byKind: [],
    dashboardPoints: [
      { atMs: NOW - 60_000, cpuUsedPercent: 10, memUsedPercent: 50, load1: 1, tempCelsius: 70, thermalPressure: null, gpuTempCelsius: null, gpuBusyPercent: null, vcnBusyPercent: null, diskReadBps: null, diskWriteBps: 1024, netRxBps: null, netTxBps: null },
      { atMs: NOW, cpuUsedPercent: 20, memUsedPercent: 50, load1: 1, tempCelsius: 70, thermalPressure: null, gpuTempCelsius: null, gpuBusyPercent: null, vcnBusyPercent: null, diskReadBps: 2048, diskWriteBps: 1024, netRxBps: 3072, netTxBps: null },
    ],
  };
  const noRates = buildOverviewSpec({ ...base, latestRates: null });
  const noRateLabels = collect(noRates, "metric").map((node) => node.label);
  assert.ok(!noRateLabels.includes("Disk read"));
  assert.ok(!noRateLabels.includes("Net down"));
  // Dashboard points here do carry rates, so sparklines show per channel
  // with data; Net up has none and stays absent.
  const sparkLabels = collect(noRates, "sparkline").map((node) => node.label);
  assert.ok(sparkLabels.includes("Disk read"));
  assert.ok(sparkLabels.includes("Disk write"));
  assert.ok(sparkLabels.includes("Net down"));
  assert.ok(!sparkLabels.includes("Net up"));

  const withRates = buildOverviewSpec({
    ...base,
    latestRates: { diskReadBps: 1536, diskWriteBps: null, netRxBps: 1048576, netTxBps: 512 },
  });
  const metrics = Object.fromEntries(collect(withRates, "metric").map((node) => [node.label, node.value]));
  assert.equal(metrics["Disk read"], "1.5 KB/s");
  assert.equal(metrics["Net down"], "1.0 MB/s");
  assert.equal(metrics["Net up"], "512 B/s");
  assert.equal(metrics["Disk write"], undefined, "null channel renders no tile");
  const diskReadSpark = collect(withRates, "sparkline").find((node) => node.label === "Disk read");
  assert.equal(diskReadSpark.latest, "2.0 KB/s");
  assert.equal(diskReadSpark.min, 0);
  assert.equal(diskReadSpark.smooth, true);
  assert.equal(diskReadSpark.gradient, true);
  assert.deepEqual(diskReadSpark.values, [null, 2048]);

  // No rate data anywhere: no IO sparklines at all (old behavior).
  const plain = buildOverviewSpec({
    ...base,
    dashboardPoints: base.dashboardPoints.map((point) => ({ ...point, diskReadBps: null, diskWriteBps: null, netRxBps: null, netTxBps: null })),
  });
  const plainSparkLabels = collect(plain, "sparkline").map((node) => node.label);
  assert.ok(!plainSparkLabels.includes("Disk read"));
  assert.ok(!plainSparkLabels.includes("Net down"));
});

/* ---------------- store rates ---------------- */

test("store derives exact B/s rates from successive IO counters; first sample writes no rate row", () => {
  const { db, store } = freshStore();
  const base = Math.floor(1_700_000_000_000 / 60_000) * 60_000;
  const io0 = { diskReadBytesTotal: 10000, diskWriteBytesTotal: 20000, netRxBytesTotal: 3000, netTxBytesTotal: 4000 };
  store.recordMetricSample("local", ioSample(base, io0));
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM metric_rates`).get().n, 0, "first sample only seeds counters");

  store.recordMetricSample("local", ioSample(base + 20_000, {
    diskReadBytesTotal: 210000, // +200000 over 20s = 10000 B/s
    diskWriteBytesTotal: 420000, // +400000 = 20000 B/s
    netRxBytesTotal: 63000, // +60000 = 3000 B/s
    netTxBytesTotal: 24000, // +20000 = 1000 B/s
  }));
  const rows = db.prepare(`SELECT * FROM metric_rates ORDER BY at_ms`).all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].at_ms, base + 20_000);
  assert.equal(rows[0].disk_read_bps, 10000);
  assert.equal(rows[0].disk_write_bps, 20000);
  assert.equal(rows[0].net_rx_bps, 3000);
  assert.equal(rows[0].net_tx_bps, 1000);

  const latest = store.latestRates("local", base + 30_000);
  assert.equal(latest.atMs, base + 20_000);
  assert.equal(latest.ageMs, 10000);
  assert.equal(latest.diskReadBps, 10000);
  assert.equal(store.latestRates("nope"), null);
});

test("store: throttled sample writes no rate row and does not move the counter base", () => {
  const { db, store } = freshStore();
  const base = Math.floor(1_700_000_000_000 / 60_000) * 60_000;
  const io0 = { diskReadBytesTotal: 0, diskWriteBytesTotal: 0, netRxBytesTotal: 0, netTxBytesTotal: 0 };
  store.recordMetricSample("local", ioSample(base, io0));
  // Within the 10s throttle: skipped entirely, counters ignored.
  store.recordMetricSample("local", ioSample(base + 5_000, {
    diskReadBytesTotal: 999999999, diskWriteBytesTotal: 0, netRxBytesTotal: 0, netTxBytesTotal: 0,
  }));
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM metric_rates`).get().n, 0);
  // Next accepted sample deltas against the first, not the throttled one:
  // +100000 disk read bytes over 20s = 5000 B/s.
  store.recordMetricSample("local", ioSample(base + 20_000, {
    diskReadBytesTotal: 100000, diskWriteBytesTotal: 20000, netRxBytesTotal: 6000, netTxBytesTotal: 0,
  }));
  const rows = db.prepare(`SELECT * FROM metric_rates ORDER BY at_ms`).all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].disk_read_bps, 5000);
});

test("store: counter reset yields null for that channel and reseeds the base", () => {
  const { db, store } = freshStore();
  const base = Math.floor(1_700_000_000_000 / 60_000) * 60_000;
  store.recordMetricSample("local", ioSample(base, {
    diskReadBytesTotal: 100000, diskWriteBytesTotal: 100000, netRxBytesTotal: 100000, netTxBytesTotal: 100000,
  }));
  store.recordMetricSample("local", ioSample(base + 20_000, {
    diskReadBytesTotal: 5000, // reset: backwards
    diskWriteBytesTotal: 300000, // +200000 -> 10000 B/s
    netRxBytesTotal: null,
    netTxBytesTotal: 100000, // unchanged -> 0 B/s
  }));
  let rows = db.prepare(`SELECT * FROM metric_rates ORDER BY at_ms`).all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].disk_read_bps, null);
  assert.equal(rows[0].disk_write_bps, 10000);
  assert.equal(rows[0].net_rx_bps, null);
  assert.equal(rows[0].net_tx_bps, 0);
  // Next sample deltas from the reset base: +15000 over 20s = 750 B/s.
  store.recordMetricSample("local", ioSample(base + 40_000, {
    diskReadBytesTotal: 20000, diskWriteBytesTotal: 300000, netRxBytesTotal: 50000, netTxBytesTotal: 120000,
  }));
  rows = db.prepare(`SELECT * FROM metric_rates ORDER BY at_ms`).all();
  assert.equal(rows.length, 2);
  assert.equal(rows[1].disk_read_bps, 750);
  assert.equal(rows[1].net_rx_bps, null, "previous reading was null, so still no rate");
});

test("store: sample without usable IO counters writes no rate row (TS fallback nulls)", () => {
  const { db, store } = freshStore();
  const base = Math.floor(1_700_000_000_000 / 60_000) * 60_000;
  const nullIo = { diskReadBytesTotal: null, diskWriteBytesTotal: null, netRxBytesTotal: null, netTxBytesTotal: null };
  store.recordMetricSample("local", ioSample(base, nullIo));
  store.recordMetricSample("local", ioSample(base + 20_000, nullIo));
  const absent = ioSample(base + 40_000, nullIo);
  delete absent.io;
  store.recordMetricSample("local", absent);
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM metric_rates`).get().n, 0);
  assert.equal(store.latestRates("local", base + 40_000), null);
});

test("store: metricsHistory raw averages joined rates; rollup points and sweep read null", () => {
  const { db, store } = freshStore();
  const base = Math.floor(1_700_000_000_000 / 60_000) * 60_000;
  store.recordMetricSample("local", ioSample(base, {
    diskReadBytesTotal: 0, diskWriteBytesTotal: 0, netRxBytesTotal: 0, netTxBytesTotal: 0,
  }));
  store.recordMetricSample("local", ioSample(base + 20_000, {
    diskReadBytesTotal: 200000, diskWriteBytesTotal: 400000, netRxBytesTotal: 60000, netTxBytesTotal: 20000,
  }));
  const raw = store.metricsHistory("local", 3_600_000, 50, base + 20_000);
  assert.equal(raw.source, "raw");
  const withRate = raw.points.find((point) => point.diskReadBps !== null);
  assert.ok(withRate, `expected a raw point carrying rates: ${JSON.stringify(raw.points)}`);
  assert.equal(withRate.diskReadBps, 10000);
  assert.equal(withRate.diskWriteBps, 20000);
  assert.equal(withRate.netRxBps, 3000);
  assert.equal(withRate.netTxBps, 1000);

  // Sweep past 48h: rate rows retire with the raw horizon, samples roll
  // up, and rollup points read null rates.
  const sweepNow = base + 49 * 3_600_000;
  store.sweepMetrics(sweepNow);
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM metric_rates`).get().n, 0);
  const merged = store.metricsHistory("local", 7 * 24 * 3_600_000, 400, sweepNow);
  assert.ok(merged.points.length > 0);
  for (const point of merged.points) {
    assert.equal(point.diskReadBps, null);
    assert.equal(point.diskWriteBps, null);
    assert.equal(point.netRxBps, null);
    assert.equal(point.netTxBps, null);
  }
});
