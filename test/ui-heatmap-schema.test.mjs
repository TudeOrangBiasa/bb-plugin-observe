/**
 * Generative-UI spec: heatmap node schema bounds and tree accounting.
 * Node shape: { kind: "heatmap", label, weeks: Array<Array<0|1|2|null>>, ariaLabel? }
 * Weeks are columns of exactly 7 cells (Monday..Sunday); 0/null is no data,
 * 1 is ok, 2 is failed; at most 53 weeks.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  SPEC_MAX_HEATMAP_WEEKS,
  countNodes,
  uiNodeSchema,
  validateSpecDepth,
} from "../lib/ui-spec.ts";

function heatmapFixture(overrides = {}) {
  return {
    kind: "heatmap",
    label: "Uptime 90d",
    weeks: [
      [1, 1, 2, null, 0, 1, 1],
      [1, null, 1, 1, 2, 0, null],
    ],
    ...overrides,
  };
}

test("heatmap: a valid node with null and 0 cells parses and round-trips", () => {
  const node = heatmapFixture();
  const parsed = uiNodeSchema.safeParse(node);
  assert.equal(parsed.success, true);
  assert.deepEqual(parsed.data, node);

  const withAria = heatmapFixture({ ariaLabel: "Uptime: 5 ok, 2 failed" });
  assert.equal(uiNodeSchema.safeParse(withAria).success, true);
});

test("heatmap: weeks longer or shorter than 7 cells are rejected", () => {
  assert.equal(
    uiNodeSchema.safeParse(heatmapFixture({ weeks: [[1, 1, 1, 1, 1, 1]] })).success,
    false,
  );
  assert.equal(
    uiNodeSchema.safeParse(heatmapFixture({ weeks: [[1, 1, 1, 1, 1, 1, 1, 1]] })).success,
    false,
  );
});

test("heatmap: more than 53 weeks are rejected, exactly 53 are accepted", () => {
  const week = [1, 1, 1, 1, 1, 1, 1];
  assert.equal(SPEC_MAX_HEATMAP_WEEKS, 53);
  assert.equal(
    uiNodeSchema.safeParse(heatmapFixture({ weeks: Array.from({ length: 53 }, () => week) })).success,
    true,
  );
  assert.equal(
    uiNodeSchema.safeParse(heatmapFixture({ weeks: Array.from({ length: 54 }, () => week) })).success,
    false,
  );
});

test("heatmap: cell values outside 0|1|2|null are rejected", () => {
  assert.equal(
    uiNodeSchema.safeParse(heatmapFixture({ weeks: [[1, 1, 3, 1, 1, 1, 1]] })).success,
    false,
  );
  assert.equal(
    uiNodeSchema.safeParse(heatmapFixture({ weeks: [[1, 1, "ok", 1, 1, 1, 1]] })).success,
    false,
  );
});

test("heatmap: unknown fields are rejected (strict node)", () => {
  assert.equal(uiNodeSchema.safeParse(heatmapFixture({ tone: "good" })).success, false);
});

test("heatmap: countNodes counts a heatmap leaf as one node", () => {
  assert.equal(countNodes(heatmapFixture()), 1);
  assert.equal(countNodes({ kind: "card", children: [heatmapFixture()] }), 2);
});

test("heatmap: validateSpecDepth accepts a card>heatmap tree", () => {
  const spec = { kind: "card", title: "Uptime", children: [heatmapFixture()] };
  assert.equal(uiNodeSchema.safeParse(spec).success, true);
  assert.equal(validateSpecDepth(spec), true);
});
