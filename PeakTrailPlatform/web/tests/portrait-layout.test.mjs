import assert from "node:assert/strict";
import test from "node:test";
import { layoutPortraitLabels, clusterPlayerEntries, GROUP_RADIUS_METERS, portraitScreenSize, layoutNavigationPortraits, projectNavigationPortrait } from "../src/portrait-layout.js";

const viewport = { width: 640, height: 480 };

test("edge bearings keep left/right across the eye plane and meet the viewport at the target's pixel angle", () => {
  const project = (x, y, w) => projectNavigationPortrait(x, y, w, 800, 400);
  assert.deepEqual(project(.5, .5, 2), { x: 500, y: 150, edge: null, angle: 0 });
  for (const w of [-2, 0, 2]) {
    const nearRight = project(3, .3, w);
    assert.equal(nearRight.edge, "right");
    assert.ok(nearRight.x < 800 && nearRight.y < 200);
    assert.ok(Math.abs((nearRight.y - 200) / (nearRight.x - 400) + .05) < 1e-12);
    assert.equal(project(-3, 0, w).edge, "left");
    assert.equal(project(1, -3, w).edge, "bottom");
  }
  assert.equal(project(0, 0, -2).edge, "bottom");
  assert.equal(project(0, 0, 0), null);
  assert.equal(project(NaN, 0, -2), null);
  assert.equal(projectNavigationPortrait(0, 0, 1, 0, 400), null);
});

test("edge stacks fit along their own side on a phone, preserve each bearing and avoid the teammate controls", () => {
  const width = 390, height = 340, obstacle = { left: 100, top: 6, right: 290, bottom: 60 };
  const entries = ["d", "a", "c", "b"].map(id => ({ id, size: 28, ...projectNavigationPortrait(0, 4, 1, width, height) }));
  entries.push({ id: "left", size: 28, ...projectNavigationPortrait(-4, 4, 1, width, height) });
  const options = { width, height, obstacles: [obstacle] };
  const placed = layoutNavigationPortraits(entries, options);
  assert.deepEqual(layoutNavigationPortraits([...entries].reverse(), options), placed);
  const top = placed.filter(entry => entry.id !== "left");
  assert.equal(top.length, 4);
  assert.ok(top.every(entry => entry.edge === "top" && entry.angle === -90 && entry.top > 60));
  assertSeparated(top.map(entry => ({ ...entry, width: entry.size, height: entry.size })));
  assertInside(placed.map(entry => ({ ...entry, width: entry.size, height: entry.size })), { width, height });
  const side = ["b", "a"].map(id => ({ id, size: 28, ...projectNavigationPortrait(-4, 0, 1, width, height) }));
  assertSeparated(layoutNavigationPortraits(side, options).map(entry => ({ ...entry, width: 28, height: 28 })));
});

test("a phone notch and a home-indicator strip keep corner cues on the correct side", () => {
  const width = 844, height = 390;
  const obstacles = [{ left: 0, right: 60, top: 0, bottom: height },
    { left: 0, right: width, top: height - 34, bottom: height }, { left: 0, right: width, top: 0, bottom: 14 }];
  const top = { id: "top", size: 28, x: 28, y: 26, edge: "top", angle: -150 };
  const bottom = { id: "side", size: 28, x: 26, y: height - 26, edge: "left", angle: 132 };
  const [a, b] = layoutNavigationPortraits([top, bottom], { width, height, obstacles });
  assert.equal(a.edge, "top"); assert.equal(b.edge, "left");
  assert.ok(a.left > 60 && a.left < width / 2 && a.top >= 14 && a.top < height / 2);
  assert.ok(b.left > 60 && b.left < width / 2 && b.top > height / 2 && b.top + 28 < height - 34);
});

test("navigation leaves naturally overlapping heads at their individual map positions", () => {
  const entries = [{ id: "p1", x: 60, y: 110, size: 24 }, { id: "p2", x: 70, y: 110, size: 24 }];
  const output = layoutNavigationPortraits(entries, viewport);
  assert.deepEqual(output.map(item => item.left), [48, 58]);
  assert.deepEqual(output.map(item => item.top), [98, 98]);
  assert.equal(output[1].left < output[0].left + output[0].size, true);
});

test("navigation fans out every head at the same pixel without a group or member cap", () => {
  const entries = Array.from({ length: 8 }, (_, index) => ({ id: `p${index}`, x: 0, y: 0, size: 24 }));
  const output = layoutNavigationPortraits(entries, viewport);
  assert.equal(output.length, entries.length);
  assert.equal(new Set(output.map(item => item.left)).size, entries.length);
  assert.ok(output.every(item => item.top === 0 && item.left >= 0 && item.left <= 24));
  assert.deepEqual(layoutNavigationPortraits([...entries].reverse(), viewport), output);
});
function assertInside(placements, bounds = viewport) {
  for (const item of placements) {
    assert.ok(item.left >= 0 && item.top >= 0);
    assert.ok(item.left + item.width <= bounds.width);
    assert.ok(item.top + item.height <= bounds.height);
  }
}
function assertSeparated(placements) {
  for (let i = 0; i < placements.length; i++) for (let j = i + 1; j < placements.length; j++) {
    const a = placements[i];
    const b = placements[j];
    assert.ok(a.left + a.width <= b.left || b.left + b.width <= a.left
      || a.top + a.height <= b.top || b.top + b.height <= a.top, `${a.id} overlaps ${b.id}`);
  }
}

test("four coincident player heads separate gently while keeping their real anchors", () => {
  const anchors = ["d", "b", "a", "c"].map((id) => ({ id, x: 320, y: 240, width: 72, height: 64 }));
  const result = layoutPortraitLabels(anchors, viewport);
  assert.deepEqual(result.map((entry) => entry.id), ["a", "b", "c", "d"]);
  assertSeparated(result);
  assertInside(result);
  for (const item of result) {
    assert.equal(item.anchorX, 320);
    assert.equal(item.anchorY, 240);
    assert.ok(Math.abs(item.left + item.width / 2 - 320) <= 160);
    assert.ok(Math.abs(item.top + item.height + 8 - 240) <= 80);
  }
  assert.deepEqual(layoutPortraitLabels([...anchors].reverse(), viewport), result);
});

test("labels near every viewport corner remain visible and non-overlapping", () => {
  for (const [x, y] of [[0, 0], [640, 0], [0, 480], [640, 480]]) {
    const anchors = ["1", "2", "3", "4"].map((id) => ({ id, x, y, width: 120, height: 60 }));
    const result = layoutPortraitLabels(anchors, viewport);
    assertSeparated(result);
    assertInside(result);
    assert.ok(result.every((item) => item.anchorX === x && item.anchorY === y));
  }
});

test("separated labels retain their natural above-player position", () => {
  const result = layoutPortraitLabels([
    { id: "left", x: 100, y: 200, width: 50, height: 60 },
    { id: "right", x: 500, y: 200, width: 50, height: 60 },
  ], viewport);
  assert.deepEqual(result.map(({ left, top }) => ({ left, top })), [{ left: 75, top: 132 }, { left: 475, top: 132 }]);
});

test("mixed label sizes and small viewports never produce offscreen or nonfinite boxes", () => {
  const narrow = { width: 240, height: 180 };
  const anchors = [
    { id: "a", x: 110, y: 120, width: 110, height: 60 },
    { id: "b", x: 111, y: 121, width: 60, height: 68 },
    { id: "c", x: 112, y: 122, width: 80, height: 50 },
    { id: "d", x: 113, y: 123, width: 54, height: 64 },
  ];
  const result = layoutPortraitLabels(anchors, narrow);
  assertInside(result, narrow);
  assertSeparated(result);
  const tiny = layoutPortraitLabels(anchors, { width: 20, height: 20 });
  assertInside(tiny, { width: 20, height: 20 });
  assert.deepEqual(layoutPortraitLabels([], viewport), []);
});

test("players within the group radius merge into one cluster, farther ones stay apart", () => {
  assert.equal(GROUP_RADIUS_METERS, 4);
  const clusters = clusterPlayerEntries([
    { id: "near-a", pos: [0, 10, 0] },
    { id: "near-b", pos: [3, 10, 1] },
    { id: "far", pos: [0, 10, 40] },
  ]);
  assert.equal(clusters.length, 2);
  const near = clusters.find((cluster) => cluster.length === 2);
  assert.deepEqual(near.map((entry) => entry.id).sort(), ["near-a", "near-b"]);
  assert.deepEqual(clusters.find((cluster) => cluster.length === 1).map((entry) => entry.id), ["far"]);
});

test("a chain cannot merge players beyond the group's real diameter, regardless of input order", () => {
  const entries = [
    { id: "a", pos: [0, 0, 0] },
    { id: "b", pos: [3, 0, 0] },
    { id: "c", pos: [6, 0, 0] },
  ];
  const clusters = clusterPlayerEntries(entries);
  assert.deepEqual(clusters.map(group => group.map(entry => entry.id)), [["a", "b"], ["c"]]);
  assert.deepEqual(clusterPlayerEntries([...entries].reverse()), clusters);
});

test("players just beyond the radius and boundary coordinates stay ungrouped", () => {
  const clusters = clusterPlayerEntries([
    { id: "a", pos: [0, 0, 0] },
    { id: "b", pos: [10.1, 0, 0] },
    { id: "c", pos: [25.5, 0, 0] },
    { id: "d", pos: [40, 0, 0] },
  ], 10);
  assert.ok(clusters.every((cluster) => cluster.length === 1));
  const exact = clusterPlayerEntries([
    { id: "a", pos: [0, 0, 0] },
    { id: "b", pos: [0, 0, 10] },
  ], 10);
  assert.equal(exact.length, 1);
  assert.equal(exact[0].length, 2);
});

test("entries without a finite world position keep their own cluster", () => {
  const clusters = clusterPlayerEntries([
    { id: "ok", pos: [0, 0, 0] },
    { id: "broken", pos: [0, 0, 2] },
    { id: "nan", pos: [Number.NaN, 0, 0] },
    { id: "short", pos: [1, 2] },
    { id: "none" },
  ]);
  const sizes = clusters.map((cluster) => cluster.length).sort((a, b) => b - a);
  assert.deepEqual(sizes, [2, 1, 1, 1]);
  assert.equal(clusters.flat().length, 5);
  assert.deepEqual(clusterPlayerEntries([]), []);
});

test("zoom separates close players when their portraits no longer overlap", () => {
  const entries = [
    { id: "a", pos: [0, 0, 0], x: 200, y: 200, size: 14 },
    { id: "b", pos: [3, 0, 0], x: 210, y: 200, size: 14 },
  ];
  assert.equal(clusterPlayerEntries(entries).length, 1);
  assert.equal(clusterPlayerEntries([entries[0], { ...entries[1], x: 250, size: 32 }]).length, 2);
  assert.equal(clusterPlayerEntries([entries[0], { ...entries[1], pos: [0, 0, 30], x: 200 }]).length, 2,
    "aligned screen positions must never merge physically distant players");
});

test("portrait size follows projected distance and zoom within compact limits", () => {
  assert.equal(portraitScreenSize(10, 720), 32);
  assert.equal(portraitScreenSize(10000, 720), 14);
  const mid = portraitScreenSize(120, 720);
  assert.ok(mid > 14 && mid < 32);
  assert.ok(portraitScreenSize(100, 720) > mid);
  assert.ok(portraitScreenSize(120, 720, { zoom: 1.2 }) > mid);
  assert.ok(portraitScreenSize(120, 900) > mid);
  for (const depth of [null, NaN, Infinity, -1, 0]) assert.ok(Number.isFinite(portraitScreenSize(depth, NaN)));
});

test("bounded collision avoidance never pulls distant overlapping players away from their positions", () => {
  const anchors = ["a", "b", "c", "d"].map(id => ({ id, x: 320, y: 240, width: 14, height: 14 }));
  const result = layoutPortraitLabels(anchors, viewport, { gap: 4, anchorGap: 4, maxDisplacement: 20 });
  for (const item of result) assert.ok(Math.hypot(item.left - 313, item.top - 222) <= 20.000001);
  assertInside(result);
  const edge = layoutPortraitLabels(anchors.map(a => ({ ...a, x: 0, y: 0 })), viewport, { maxDisplacement: 20 });
  assertInside(edge);
});
