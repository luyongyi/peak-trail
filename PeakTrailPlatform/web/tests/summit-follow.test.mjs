import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PerspectiveCamera, Vector3 } from "../../vendor/three/0.180.0/build/three.module.js";
import { atSummit, firstMotionArrival, firstSummitArrival, summitLandmarks } from "../src/summit-follow.js";

const data = name => readFile(new URL(`../../data/maps/${name}.26542162.json`, import.meta.url), "utf8").then(JSON.parse);
const [peaks, points] = await Promise.all([data("peaks"), data("landmarks")]);
const forMap = peak => summitLandmarks({ gameBuildId: peaks.gameBuildId, mapPeak: { authority: peaks.authority, ...peak } });
const kiln = forMap(peaks.maps.find(p => p.rootName === "Peak_Kiln Variant"));
const point = (t, z, extras = {}) => ({ t, pos: [7, 1190, z], activeSegment: 4, ...extras });
const makeTrace = (players, events = []) => ({
  participants: Object.keys(players).map(id => ({ id })), tracks: new Map(Object.entries(players)), events,
});

test("a raw live crossing between snapshots advances the team's timestamp; a delayed batch cannot postpone it", () => {
  const trace = makeTrace({ a: [point(10, 2134), point(11, 2140)], b: [point(12, 2141)] });
  const samples = [point(10.1, 2134.4, { playerId: "a" }), point(10.13, 2134.8, { playerId: "a" })];
  const first = firstMotionArrival(trace, kiln, samples, firstSummitArrival(trace, kiln));
  assert.equal(first, 10.13);
  assert.equal(firstMotionArrival(trace, kiln, [point(12, 2141, { playerId: "b" })], first), first);
  trace.packetMotion = new Map([["a", { extra: samples }]]);
  assert.equal(firstSummitArrival(trace, kiln), first);
  trace.milestones = [{ type: "summit", t: 8, playerId: "b", activeSegment: 4 }];
  assert.equal(firstSummitArrival(trace, kiln, first), 8);
});

test("all published 3.1 peak arrival planes agree with the scene's native progress point", () => {
  const byId = new Map(points.maps.map(map => [map.mapPackId, map]));
  assert.equal(peaks.maps.length, 208);
  for (const peak of peaks.maps) {
    const bound = byId.get(peak.mapPackId);
    assert.equal(bound.sourceSceneSha256, peak.sourceSceneSha256);
    const original = bound.alignment.landmarks.find(p => p.key === "progress-point:peak");
    assert.equal(forMap(peak).arrivalZ, original.positionCm[2] / 100);
  }
  assert.equal(summitLandmarks({ gameBuildId: "unknown", mapPeak: peaks.maps[0] }), null);
  assert.equal(summitLandmarks({ gameBuildId: peaks.gameBuildId }), null);
});

test("summit flag clears the chapter selector while the bridge and arriving scout stay on screen", () => {
  for (const root of ["Peak", "Peak_Kiln Variant"]) {
    const peak = peaks.maps.find(p => p.rootName === root);
    const { eye, target, arrivalZ } = forMap(peak);
    const temple = peak.rootName === "Peak";
    assert.ok(Math.abs(eye[0] - (temple ? -6.56 : 6.74)) < 0.01);
    assert.equal(eye[2], 2120.86);
    for (const [width, height] of [[1258, 570], [390, 694]]) {
      const camera = new PerspectiveCamera(38, width / height, 0.1, 20000);
      camera.position.set(eye[0], eye[1], -eye[2]);
      camera.lookAt(target[0], target[1], -target[2]);
      camera.updateMatrixWorld();
      for (const [x, y, z] of [[eye[0], 1189.82, eye[2]], [eye[0], 1187.7, arrivalZ],
        [temple ? 6.04 : 19.34, 1233.19, 2242.54]]) {
        const screen = new Vector3(x, y, -z).project(camera);
        const top = (1 - screen.y) * height / 2;
        assert.ok(Math.abs(screen.x) < 1 && top > 66 && top < height - 20);
      }
    }
  }
});

test("an observed living teammate enters after the strict native plane, independent of focus", () => {
  const trace = makeTrace({ focus: [point(2, 2000)], scout: [point(3, 2134.5), point(4, 2134.51)] });
  assert.equal(firstSummitArrival(trace, kiln), 4);
  assert.equal(firstSummitArrival(trace, kiln, 3.5), 3.5);
  assert.equal(atSummit(kiln, [7, 1100, 2180]), false);
  assert.equal(atSummit(kiln, [300, 1230, 2180]), false);
  assert.equal(atSummit(kiln, [7, 5000, 2180]), false);
  assert.equal(atSummit(kiln, [7, 1190, 5000]), false);
});

test("death, leave, observed ghost and collector cannot trigger the team's arrival", () => {
  const trace = makeTrace({ a: [point(2, 2160), point(6, 2161)], b: [point(3, 2160)], c: [point(4, 2160)],
    collector: [point(1, 2160)], ghost: [point(4, 2160)] }, [
    { type: "death", playerId: "a", t: 1 }, { type: "leave", playerId: "b", t: 2 }, { type: "revive", playerId: "a", t: 5 },
  ]);
  trace.participants.find(p => p.id === "collector").isCollector = true;
  trace.statusTracks = new Map([["c", [{ t: 2, status: { dead: true } }]]]);
  trace.appearanceTracks = new Map([["ghost", [{ t: 2, appearance: { ghostActive: true } }]]]);
  assert.equal(firstSummitArrival(trace, kiln), 6);
  const returned = makeTrace({ a: [point(4, 2160), point(6, 2160)] }, [{ type: "revive", playerId: "a", t: 5 }]);
  returned.appearanceTracks = new Map([["a", [{ t: 2, appearance: { form: "ghost" } }]]]);
  assert.equal(firstSummitArrival(returned, kiln), 6);
});

test("unknown sample stages can use the observed summit location, while contrary chapter evidence vetoes them", () => {
  const trace = makeTrace({ a: [point(1, 2240, { activeSegment: null }), point(3, 2140, { activeSegment: null })] },
    [{ type: "segment_change", activeSegment: 5, t: 0 }, { type: "segment_change", activeSegment: 4, t: 2 }]);
  assert.equal(firstSummitArrival(trace, kiln), 3);
  assert.equal(firstSummitArrival(makeTrace({ a: [point(1, 2150, { activeSegment: 3 })] }), kiln), Infinity);
  assert.equal(firstSummitArrival(makeTrace({ a: [point(1, 2150, { activeSegment: null })] }), kiln), 1);
  assert.equal(firstSummitArrival(makeTrace({ a: [] }, [{ type: "summit", t: 7, playerId: "a", activeSegment: 4 }]), kiln), 7);
  assert.equal(firstSummitArrival(makeTrace({ a: [] }, [{ type: "summit", t: 7, playerId: "stale" }]), kiln), Infinity);
});
