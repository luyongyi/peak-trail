import assert from "node:assert/strict";
import test from "node:test";
import { buildWarningContours } from "../src/map-warning-contours.js";

const circle = (id, x = 0, y = 0, z = 0, radius = 20, layerId = "roots", segment = 1) =>
  ({ id, pos: [x, y, z], warningRadius: radius, layerId, segment });
const area = loop => loop.slice(1).reduce((sum, p, i) => sum + loop[i][0] * p[2] - p[0] * loop[i][2], 0) / 2;
function validate(result, input) {
  for (const group of result.groups) {
    assert.ok(group.maxY - group.minY <= 6 + 1e-7);
    const members = input.filter(marker => group.memberIds.includes(marker.id));
    for (const loop of group.loops) {
      assert.deepEqual(loop[0], loop.at(-1)); assert.ok(area(loop) > 0);
      for (const p of loop) {
        assert.equal(p[1], group.y);
        assert.ok(members.some(c => Math.abs(Math.hypot(p[0] - c.pos[0], p[2] - c.pos[2]) - c.warningRadius) < 1e-5));
        assert.ok(members.every(c => Math.hypot(p[0] - c.pos[0], p[2] - c.pos[2]) >= c.warningRadius - 1e-5),
          "exposed boundary cannot run through another circle's interior");
      }
    }
  }
}

test("isolated circle retains its exact radius and 96 segments", () => {
  const input = [circle("a", 100, 4, -30)]; const result = buildWarningContours(input);
  assert.equal(result.groups.length, 1); assert.equal(result.groups[0].loops[0].length, 97);
  validate(result, input);
});

test("overlapping pair and three circles expose only true union arcs, never a larger circle or convex hull", () => {
  for (const input of [[circle("a"), circle("b", 25, 2)], [circle("a"), circle("b", 25, 2), circle("c", 12, 4, 22)]]) {
    const result = buildWarningContours(input);
    assert.equal(result.groups.length, 1); assert.equal(result.groups[0].loops.length, 1);
    validate(result, input);
    assert.deepEqual(buildWarningContours([...input].reverse()), result);
  }
});

test("duplicates, contained circles and exact touching circles retain stable closed outer loops", () => {
  const contained = [circle("a"), circle("b", 0, 1), circle("small", 4, 2, 0, 5)];
  const result = buildWarningContours(contained);
  assert.equal(result.groups[0].loops.length, 1); assert.equal(result.groups[0].loops[0].length, 97);
  assert.deepEqual(result.groups[0].memberIds, ["a", "b", "small"]); validate(result, contained);
  const touching = [circle("a"), circle("b", 40)];
  const touched = buildWarningContours(touching);
  assert.equal(touched.groups.length, 1); assert.equal(touched.groups[0].loops.length, 2); validate(touched, touching);
});

test("height grouping bounds the entire connected group instead of chaining between floors", () => {
  const input = [circle("low", 0, 0), circle("middle", 5, 5), circle("high", 10, 10)];
  const result = buildWarningContours(input);
  assert.deepEqual(result.groups.map(group => group.memberIds), [["low", "middle"], ["high"]]);
  assert.equal(result.groups[0].y, 2.5); validate(result, input);
  assert.equal(buildWarningContours([circle("a"), circle("b", 5, 6)]).groups.length, 1);
  assert.equal(buildWarningContours([circle("a"), circle("b", 5, 6.001)]).groups.length, 2);
});

test("layer, segment and disjoint circles never merge even at equal height", () => {
  const input = [circle("a"), circle("layer", 0, 0, 0, 20, "other"), circle("segment", 0, 0, 0, 20, "roots", 2), circle("far", 41)];
  const result = buildWarningContours(input); assert.equal(result.groups.length, 4); validate(result, input);
});

test("a higher bridge joins compatible low groups without making order-dependent results", () => {
  const input = [circle("left", -30), circle("right", 30), circle("bridge", 0, 5)];
  const result = buildWarningContours(input); assert.equal(result.groups.length, 1); validate(result, input);
  for (const reordered of [[input[2], input[0], input[1]], [input[1], input[2], input[0]]])
    assert.deepEqual(buildWarningContours(reordered), result);
});

test("a circle ring with an enclosed hole renders only the outside boundary", () => {
  const input = Array.from({ length: 8 }, (_, i) => circle(String(i), 30 * Math.cos(i * Math.PI / 4), 0, 30 * Math.sin(i * Math.PI / 4), 15));
  const result = buildWarningContours(input);
  assert.equal(result.groups.length, 1); assert.equal(result.groups[0].loops.length, 1); validate(result, input);
  assert.ok(area(result.groups[0].loops[0]) > Math.PI * 30 ** 2);
});

test("invalid input is ignored and large world coordinates remain finite", () => {
  assert.deepEqual(buildWarningContours([null, {}, circle("bad", NaN), { ...circle("bad"), warningRadius: Infinity }]), { groups: [] });
  const input = [circle("a", 100000, 100, -100000), circle("b", 100025, 102, -100000)];
  const result = buildWarningContours(input); validate(result, input);
  assert.equal(result.groups[0].loops.length, 1);
});
