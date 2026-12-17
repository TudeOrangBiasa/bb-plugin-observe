/**
 * Service monitors (Phase 2): migration idempotence, upsert validation and
 * clamps, probe-result transitions, uptime/strip buckets, cascade deletes,
 * the 90-day probe sweep, and a live probe against a local HTTP server.
 * No external network: the live test binds 127.0.0.1 on an ephemeral port.
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import Database from "better-sqlite3";
import { MIGRATIONS, Store, monitorStateOf } from "../lib/store.ts";
import { monitorUpsertInputSchema } from "../lib/contract.ts";
import { probeOne, validateMonitorUrl } from "../lib/probes.ts";

function freshStore() {
  const db = new Database(":memory:");
  for (const sql of MIGRATIONS) db.exec(sql);
  return { db, store: new Store(db) };
}

const baseMonitor = {
  name: "Homelab health",
  url: "http://127.0.0.1:8080/health",
};

function probe(store, monitorId, atMs, overrides = {}) {
  return store.recordProbeResult(monitorId, {
    atMs,
    ok: overrides.ok ?? true,
    statusCode: overrides.statusCode ?? 200,
    latencyMs: overrides.latencyMs ?? 12,
    error: overrides.error ?? null,
  });
}

test("monitor migrations are idempotent and leave existing monitors intact", () => {
  const { db, store } = freshStore();
  const monitor = store.upsertMonitor(baseMonitor);
  probe(store, monitor.id, Date.now() - 1000);
  for (const sql of MIGRATIONS) db.exec(sql);
  assert.equal(store.listMonitors().length, 1);
  assert.equal(store.recentProbeResults(monitor.id, 10).length, 1);
  const tables = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`)
    .all()
    .map((row) => row.name);
  assert.ok(tables.includes("monitors"));
  assert.ok(tables.includes("probe_results"));
  const index = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'probe_results_monitor_at'`)
    .get();
  assert.ok(index !== undefined && index.sql.includes("monitor_id"));
});

test("upsert rejects bad schemes and embedded credentials at the boundary and in the store", () => {
  const { store } = freshStore();
  // URL validator shared by boundary, store, and prober.
  assert.equal(validateMonitorUrl("ftp://example.com/health"), "Monitor URL must use http or https.");
  assert.match(validateMonitorUrl("http://user:pass@example.com/"), /credentials/);
  assert.match(validateMonitorUrl("not a url"), /valid URL/);
  assert.equal(validateMonitorUrl("http://192.168.1.10:3000/health"), null);
  assert.equal(validateMonitorUrl("https://nas.local/status"), null);

  // Zod boundary schema: interval below the 30s floor is rejected (not
  // clamped), as are 81-char names and reversed expected ranges.
  assert.equal(monitorUpsertInputSchema.safeParse({ ...baseMonitor, intervalSec: 10 }).success, false);
  assert.equal(monitorUpsertInputSchema.safeParse({ ...baseMonitor, intervalSec: 30 }).success, true);
  assert.equal(monitorUpsertInputSchema.safeParse({ name: "x".repeat(81), url: baseMonitor.url }).success, false);
  assert.equal(
    monitorUpsertInputSchema.safeParse({ ...baseMonitor, expectedMin: 500, expectedMax: 200 }).success,
    false,
  );
  assert.equal(monitorUpsertInputSchema.safeParse({ ...baseMonitor, url: "ftp://x/" }).success, false);
  assert.equal(monitorUpsertInputSchema.safeParse({ ...baseMonitor, url: "http://u:p@x/" }).success, false);

  // Store defensive layer: same rejections when called directly.
  assert.throws(() => store.upsertMonitor({ name: "Bad", url: "ftp://example.com/" }), /http or https/);
  assert.throws(() => store.upsertMonitor({ name: "Bad", url: "http://u:p@example.com/" }), /credentials/);
  assert.throws(() => store.upsertMonitor({ name: "  ", url: baseMonitor.url }), /name is required/);
  assert.equal(store.listMonitors().length, 0);
});

test("upsert clamps interval, timeout, and expected range defensively in the store", () => {
  const { store } = freshStore();
  // Deliberately bypass the zod boundary (plain JS object) to prove the
  // store clamps on its own: interval 10s -> 30s floor, timeout 999 -> 60s,
  // expected range clamped into 100..599 and swapped when reversed.
  const clamped = store.upsertMonitor({
    name: "  Clamped  ",
    url: "http://127.0.0.1:9000/",
    intervalSec: 10,
    timeoutSec: 999,
    expectedMin: 500,
    expectedMax: 200,
  });
  assert.equal(clamped.name, "Clamped");
  assert.equal(clamped.intervalSec, 30);
  assert.equal(clamped.timeoutSec, 60);
  assert.equal(clamped.expectedMin, 200);
  assert.equal(clamped.expectedMax, 500);
  assert.equal(clamped.enabled, true);

  const defaults = store.upsertMonitor({ name: "Defaults", url: "https://example.com/" });
  assert.equal(defaults.intervalSec, 60);
  assert.equal(defaults.timeoutSec, 10);
  assert.deepEqual([defaults.expectedMin, defaults.expectedMax], [200, 399]);

  const updated = store.upsertMonitor({ id: defaults.id, name: "Renamed", url: "https://example.com/x", intervalSec: 3601 });
  assert.equal(updated.id, defaults.id);
  assert.equal(updated.name, "Renamed");
  assert.equal(updated.intervalSec, 3600);
  assert.equal(store.listMonitors().length, 2);
  assert.throws(() => store.upsertMonitor({ id: 9999, name: "Ghost", url: "https://example.com/" }), /not found/);
});

test("upsert enforces the 50-monitor cap with a clear error", () => {
  const { store } = freshStore();
  for (let i = 0; i < 50; i += 1) {
    store.upsertMonitor({ name: `m${i}`, url: `http://127.0.0.1:${8000 + i}/` });
  }
  assert.equal(store.listMonitors().length, 50);
  assert.throws(
    () => store.upsertMonitor({ name: "one too many", url: "http://127.0.0.1:9999/" }),
    /Maximum of 50 monitors/,
  );
  // Updates to an existing monitor are still allowed at the cap.
  const first = store.listMonitors()[0];
  assert.equal(store.upsertMonitor({ id: first.id, name: "still fine", url: first.url }).name, "still fine");
});

test("recordProbeResult transitions down only at 2 consecutive failures, up on first success after", () => {
  const { store } = freshStore();
  const monitor = store.upsertMonitor(baseMonitor);
  const t0 = 1_700_000_000_000;

  const okFirst = probe(store, monitor.id, t0, { ok: true });
  assert.deepEqual([okFirst.transitionedDown, okFirst.transitionedUp, okFirst.consecutiveFailures], [false, false, 0]);
  assert.equal(monitorStateOf(store.listMonitors()[0]), "up");

  const fail1 = probe(store, monitor.id, t0 + 60_000, { ok: false, statusCode: 500 });
  assert.deepEqual([fail1.transitionedDown, fail1.transitionedUp, fail1.consecutiveFailures], [false, false, 1]);
  const afterOne = store.listMonitors()[0];
  assert.equal(afterOne.lastOk, false);
  assert.equal(afterOne.downSinceMs, t0 + 60_000);
  // One failure reddens the strip but does not yet declare the service down.
  assert.equal(monitorStateOf(afterOne), "pending");

  const fail2 = probe(store, monitor.id, t0 + 120_000, { ok: false, statusCode: null, error: "timeout" });
  assert.deepEqual([fail2.transitionedDown, fail2.transitionedUp, fail2.consecutiveFailures], [true, false, 2]);
  const down = store.listMonitors()[0];
  assert.equal(down.downSinceMs, t0 + 60_000);
  assert.equal(monitorStateOf(down), "down");

  const fail3 = probe(store, monitor.id, t0 + 180_000, { ok: false, statusCode: 503 });
  assert.equal(fail3.transitionedDown, false);
  assert.equal(store.listMonitors()[0].downSinceMs, t0 + 60_000);

  const back = probe(store, monitor.id, t0 + 240_000, { ok: true });
  assert.deepEqual([back.transitionedDown, back.transitionedUp, back.consecutiveFailures], [false, true, 0]);
  const recovered = store.listMonitors()[0];
  assert.equal(recovered.downSinceMs, null);
  assert.equal(recovered.lastOk, true);
  assert.equal(monitorStateOf(recovered), "up");

  assert.throws(() => probe(store, 4242, t0), /not found/);
});

test("monitorUptime buckets mixed results into exactly 60 strip points", () => {
  const { store } = freshStore();
  const monitor = store.upsertMonitor(baseMonitor);
  const now = 1_700_000_000_000;
  const windowMs = 3_600_000; // 1h window -> 60s buckets
  const start = now - windowMs;
  probe(store, monitor.id, start + 1_000, { ok: true }); // bucket 0: ok only
  probe(store, monitor.id, start + 61_000, { ok: false, statusCode: 500 }); // bucket 1: fail only
  probe(store, monitor.id, start + 121_000, { ok: true }); // bucket 2: ok and fail
  probe(store, monitor.id, start + 122_000, { ok: false, statusCode: 500 });
  // bucket 3: nothing probed

  const result = store.monitorUptime(monitor.id, windowMs, now);
  assert.equal(result.points.length, 60);
  assert.equal(result.points[0].atMs, start);
  assert.equal(result.points[0].ok, true);
  assert.equal(result.points[1].ok, false);
  assert.equal(result.points[2].ok, false);
  assert.equal(result.points[3].ok, null);
  assert.equal(result.points[59].atMs, start + 59 * 60_000);
  // 2 ok of 4 probes in the window.
  assert.equal(result.uptimePercent, 50);

  const empty = store.monitorUptime(9999, windowMs, now);
  assert.equal(empty.uptimePercent, null);
  assert.ok(empty.points.every((point) => point.ok === null));
});

test("monitorsWithUptime composes state, uptimes, strip, latency, and last-checked", () => {
  const { store } = freshStore();
  const monitor = store.upsertMonitor(baseMonitor);
  const now = Date.now();
  probe(store, monitor.id, now - 120_000, { ok: true, latencyMs: 40 });
  probe(store, monitor.id, now - 60_000, { ok: false, statusCode: 500, latencyMs: 55 });
  probe(store, monitor.id, now - 5_000, { ok: false, statusCode: 500, latencyMs: 61 });

  const [view] = store.monitorsWithUptime(now);
  assert.equal(view.monitor.id, monitor.id);
  assert.equal(view.state, "down");
  assert.equal(view.uptime24h, 33.3);
  assert.equal(view.uptime7d, 33.3);
  assert.equal(view.strip60.length, 60);
  assert.equal(view.lastLatencyMs, 61);
  assert.equal(view.lastCheckedAtMs, now - 5_000);
  assert.ok(view.strip60.some((point) => point.ok === false));

  const toggled = store.setMonitorEnabled(monitor.id, false);
  assert.equal(toggled.enabled, false);
  assert.equal(store.monitorsWithUptime(now)[0].state, "paused");
  assert.throws(() => store.setMonitorEnabled(9999, true), /not found/);
});

test("deleteMonitor cascades probe results and reports whether a row went away", () => {
  const { db, store } = freshStore();
  const monitor = store.upsertMonitor(baseMonitor);
  probe(store, monitor.id, Date.now() - 1000);
  probe(store, monitor.id, Date.now() - 500);
  assert.equal(store.recentProbeResults(monitor.id, 10).length, 2);
  assert.equal(store.deleteMonitor(monitor.id), true);
  assert.equal(store.listMonitors().length, 0);
  assert.equal(
    db.prepare(`SELECT COUNT(*) AS n FROM probe_results WHERE monitor_id = ?`).get(monitor.id).n,
    0,
  );
  assert.equal(store.deleteMonitor(monitor.id), false);
});

test("recentProbeResults is newest-first with a clamped limit", () => {
  const { store } = freshStore();
  const monitor = store.upsertMonitor(baseMonitor);
  probe(store, monitor.id, 3000);
  probe(store, monitor.id, 1000);
  probe(store, monitor.id, 2000);
  assert.deepEqual(
    store.recentProbeResults(monitor.id, 10).map((row) => row.atMs),
    [3000, 2000, 1000],
  );
  assert.equal(store.recentProbeResults(monitor.id, 2).length, 2);
  assert.equal(store.recentProbeResults(monitor.id, 10_000).length, 3);
});

test("the sweep deletes probe results older than 90 days and keeps recent ones", () => {
  const { store } = freshStore();
  const monitor = store.upsertMonitor(baseMonitor);
  const now = 1_700_000_000_000;
  probe(store, monitor.id, now - 91 * 24 * 3_600_000, { ok: false, statusCode: 500 });
  probe(store, monitor.id, now - 24 * 3_600_000, { ok: true });
  store.sweepMetrics(now);
  const left = store.recentProbeResults(monitor.id, 10);
  assert.deepEqual(left.map((row) => row.atMs), [now - 24 * 3_600_000]);
});

test("probeOne records a live 200, a 500, a redirect, and a timeout against a local server", async () => {
  const server = createServer((req, res) => {
    if (req.url === "/ok") {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("fine");
    } else if (req.url === "/bad") {
      res.writeHead(500, { "content-type": "text/plain" });
      res.end("broken");
    } else if (req.url === "/redir") {
      res.writeHead(302, { location: "/ok" });
      res.end();
    } else if (req.url === "/slow") {
      const timer = setTimeout(() => {
        if (!res.destroyed) {
          res.writeHead(200);
          res.end("late");
        }
      }, 400);
      timer.unref();
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;
    const target = (path, extra = {}) => ({
      url: `${base}${path}`,
      timeoutSec: 5,
      expectedMin: 200,
      expectedMax: 399,
      ...extra,
    });

    const ok = await probeOne(target("/ok"));
    assert.equal(ok.ok, true);
    assert.equal(ok.statusCode, 200);
    assert.equal(ok.error, null);
    assert.ok(ok.latencyMs >= 0);

    const bad = await probeOne(target("/bad"));
    assert.equal(bad.ok, false);
    assert.equal(bad.statusCode, 500);
    assert.equal(bad.error, null);

    const redirected = await probeOne(target("/redir"));
    assert.equal(redirected.ok, true);
    assert.equal(redirected.statusCode, 200);

    const slow = await probeOne(target("/slow", { timeoutSec: 0.05 }));
    assert.equal(slow.ok, false);
    assert.equal(slow.statusCode, null);
    assert.match(slow.error, /timeout/);

    // The full loop of the feature: probe outcomes recorded through the
    // store land on the monitor as last-* fields.
    const { store } = freshStore();
    const monitor = store.upsertMonitor({ name: "Live", url: `${base}/ok`, intervalSec: 60 });
    const recorded = store.recordProbeResult(monitor.id, {
      atMs: Date.now(),
      ok: ok.ok,
      statusCode: ok.statusCode,
      latencyMs: ok.latencyMs,
      error: ok.error,
    });
    assert.equal(recorded.ok, true);
    const after = store.listMonitors()[0];
    assert.equal(after.lastStatusCode, 200);
    assert.equal(after.lastOk, true);
    assert.ok(after.lastLatencyMs !== null && after.lastLatencyMs >= 0);
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});
