import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import * as THREE from "../../vendor/three/0.180.0/build/three.module.js";
import { resolveGameAssetUrl, resolveItemAsset } from "../src/game-assets.js";
import {
  buildWorldTimeline, normalizeWorldRecord, worldObjectsAtTime, worldObjectVisible,
  worldObjectInBounds, worldWarning, worldEffectsAtTime,
} from "../src/world-timeline.js";
import { getSourceEffectMaterial } from "../src/source-materials.js";
import { normalizeMapFog, mapFogStateAtTime } from "../src/map-fog.js";
import { MAP_LOOT_ZOMBIE_ICON_URL, MAP_LOOT_FROG_ICON_URL } from "../src/map-loot-style.js";
import { frogRangeSegments } from "../src/frog-range.js";
import { tr } from "../src/i18n.js";

// Exercise the real renderer and bundled Three CPU scene graph, replacing only browser
// DOM/network ports. No WebGL context, remote textures or proprietary assets are needed.
const worldSource = (await readFile(new URL("../src/world-renderer.js", import.meta.url), "utf8"))
  .replace(/^import .*;\r?\n/gm, "").replace(/^export class /gm, "class ");
const fogSource = (await readFile(new URL("../src/fog-material.js", import.meta.url), "utf8"))
  .replace(/^import .*;\r?\n/gm, "").replace(/^export function /gm, "function ");
const createReplayFogMaterial = new Function("THREE", `${fogSource}\nreturn createReplayFogMaterial;`)(THREE);

class Element {
  constructor(tag) {
    this.tagName = tag; this.children = []; this.parentElement = null; this.hidden = false;
    this.style = {}; this.dataset = {}; this.attributes = {}; this.className = "";
    const classes = new Set();
    this.classList = { toggle(name, value) { if (value) classes.add(name); else classes.delete(name); }, contains: (name) => classes.has(name) };
  }
  append(...children) { for (const child of children) { child.remove(); child.parentElement = this; this.children.push(child); } }
  setAttribute(name, value) { this.attributes[name] = value; }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter((child) => child !== this); this.parentElement = null; }
}

function createHarness(fetchImpl = async () => ({ ok: true, json: async () => modelFixture() })) {
  const WorldRenderer = new Function(
    "THREE", "resolveGameAssetUrl", "resolveItemAsset", "worldObjectsAtTime", "worldObjectVisible", "worldObjectInBounds", "worldWarning", "worldEffectsAtTime", "createReplayFogMaterial", "getSourceEffectMaterial", "normalizeMapFog", "mapFogStateAtTime", "document", "fetch", "MAP_LOOT_ZOMBIE_ICON_URL", "tr",
    "MAP_LOOT_FROG_ICON_URL", "frogRangeSegments", `${worldSource}\nreturn WorldRenderer;`,
  )(THREE, resolveGameAssetUrl, resolveItemAsset, worldObjectsAtTime, worldObjectVisible, worldObjectInBounds, worldWarning, worldEffectsAtTime,
    createReplayFogMaterial, getSourceEffectMaterial, normalizeMapFog, mapFogStateAtTime, { createElement: (tag) => new Element(tag) }, fetchImpl, MAP_LOOT_ZOMBIE_ICON_URL, tr,
    MAP_LOOT_FROG_ICON_URL, frogRangeSegments);
  const parent = new Element("section"), canvas = new Element("canvas");
  parent.append(canvas); canvas.clientWidth = 800; canvas.clientHeight = 600;
  return { renderer: new WorldRenderer(canvas), parent, canvas };
}

function modelFixture() {
  return {
    coordinateSpace: "unity-prefab-local-meters",
    // Deliberately off-center and below local Y=0: recentering a model would lose
    // the game's deployable anchor and make it float when composed with log poses.
    parts: [{ name: "Shelf", positions: [4, -2, 6, 6, -2, 6, 4, 1, 6], uv: [0, 0, 1, 0, 0, 1],
      groups: [{ indices: [0, 1, 2], material: { color: [0.2, 0.4, 0.6, 1], colorSpace: "linear" } }] }],
  };
}

function assetPack(build = "test-build") {
  return {
    gameBuildId: build, catalogUrl: new URL(`https://example.test/data/game-assets/${build}/catalog.json`), itemIndex: new Map(),
    catalog: { worldObjects: [{ prefabName: "ShelfShroomSpawn", kind: "placed_object", name: "Shelf mushroom", worldModel: "models/shelf.json" }] },
  };
}

function objectFixture(overrides = {}) {
  return { objectId: "placed:1", kind: "placed_object", prefabName: "ShelfShroomSpawn", pos: [11, 22, 33],
    rot: [0, 0, 0, 1], scale: [1, 1, 1], active: true, activity: "placed", source: "recorded-instance", ...overrides };
}

function traceFixture(objects, after = [], events = []) {
  return { events, worldTimeline: buildWorldTimeline([
    normalizeWorldRecord({ type: "world_snapshot", complete: true, objects }, 0),
    ...after.map((record) => normalizeWorldRecord(record, record.t)),
  ]) };
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("native zombie portrait appears on activation, persists without new poses and disappears immediately on death", () => {
  const { renderer } = createHarness();
  const base = objectFixture({ objectId: "z10125", kind: "zombie", prefabName: "MushroomZombie", spawnTime: 0,
    source: "photon-observed-zombie", warningRadius: 20, pos: [0, 0, 0] });
  const snap = (t, state, fields = {}) => ({ type: "world_snapshot", t, scope: "zombie", complete: true,
    objects: [{ ...base, state, activity: state === "active" ? "chasing" : state, ...fields }] });
  renderer.setData(traceFixture([], [snap(1, "sleeping"), snap(2, "unknown"), snap(3, "active"),
    snap(4, "sleeping", { pos: [1, 2, 3] }), snap(5, "unknown", { pos: null }), snap(6, "dead", { pos: null }),
    { type: "world_snapshot", t: 6.25, scope: "zombie", complete: true, objects: [] },
    { type: "world_delta", t: 6.5, scope: "zombie", upserts: [], removed: [base.objectId] },
    snap(7, "active", { pos: [9, 8, 7] }), snap(8, "sleeping", { spawnTime: 8000 }), snap(8.5, "active"),
    snap(9, "active", { spawnTime: 8000 }),
    { type: "world_snapshot", t: 10, scope: "zombie", complete: true, objects: [] }]), null, new THREE.Vector3());
  for (const t of [1, 2, 6, 6.4, 6.8, 7, 8, 8.5, 10]) {
    renderer.update(t, { players: [{ pos: [0, 0, 0] }] });
    assert.equal(renderer.entries.size, 0); assert.equal(renderer.alerts.length, 0);
    assert.equal(renderer.objects.length, 0);
  }
  for (const t of [3, 4, 5, 9, 4]) {
    renderer.update(t, { players: [{ pos: [1000, 0, 0] }] });
    const entry = renderer.entries.get(base.objectId);
    assert.equal(entry.group.visible, true); assert.equal(entry.warning, null);
    assert.equal(entry.asset.iconUrl, MAP_LOOT_ZOMBIE_ICON_URL);
    assert.deepEqual(entry.group.position.toArray(), t === 3 || t === 9 ? [0, 0, 0] : [1, 2, 3]);
  }
  renderer.update(6, { players: [{ pos: [1, 2, 3] }] });
  assert.equal(renderer.alerts.length, 0);
  for (const t of [2, 8, 10]) { renderer.update(t); assert.equal(renderer.entries.size, 0); }
  renderer.dispose();
});
test("the zombie names its observed target, including after a switch or rewind", () => {
  const { renderer } = createHarness();
  const base = objectFixture({ objectId: "z1", kind: "zombie", prefabName: "MushroomZombie", spawnTime: 0,
    source: "photon-observed-zombie", state: "active", activity: "chasing", warningRadius: 20, pos: [0, 0, 0] });
  const snap = (t, target) => ({ type: "world_snapshot", t, scope: "zombie", complete: true,
    objects: [{ ...base, ...target }] });
  const trace = traceFixture([base], [snap(1, { targetPlayerId: "p2", targetObservedAtMs: 1000 }),
    snap(2, { targetPlayerId: "p1", targetObservedAtMs: 2000 }), snap(3, {})]);
  trace.participants = [{ id: "p1", nickname: "Near" }, { id: "p2", nickname: "Far" }];
  renderer.setData(trace, null, new THREE.Vector3());
  const players = [{ playerId: "p1", pos: [1, 0, 0] }, { playerId: "p2", pos: [30, 0, 0] }];
  for (const [time, name] of [[0, null], [1.2, "Far"], [2.2, "Near"], [3.2, null], [1.5, "Far"]]) {
    renderer.update(time, { players });
    const label = renderer.entries.get(base.objectId).text.textContent;
    assert.equal(label.includes("Far"), name === "Far");
    assert.equal(label.includes("Near"), name === "Near");
    assert.deepEqual(renderer.attackTargets.map(a => [a.kind, a.phase, a.targetName]), name ? [["zombie", "targeted", name]] : []);
  }
  renderer.dispose();
});

test("zombie vulnerability uses one birth clock through retarget, rewind, late join and death", () => {
  const { renderer } = createHarness();
  const zombie = { kind: "zombie", objectId: "z17", source: "photon-observed-zombie", pos: null,
    spawnTime: 8000, stateTime: 8000, state: "sleeping", activity: "sleeping", stateEvidence: "native-initial-state" };
  const locks = { state: "active", activity: "chasing", stateEvidence: "photon-rpc", targetPlayerId: "p1", targetObservedAtMs: 20000 };
  const snap = (t, fields) => ({ type: "world_snapshot", scope: "zombie", complete: true, t, objects: [{...zombie, ...fields}] });
  const trace = traceFixture([], [snap(8, {}), snap(20, locks),
    snap(25, {...locks, targetPlayerId: "p2", targetObservedAtMs: 25000}), snap(139, {state: "dead", activity: "dead"}),
    snap(145, {...locks, spawnTime: 142000, targetObservedAtMs: 145000}),
    snap(150, {...locks, spawnTime: 142000, targetObservedAtMs: 145000, fallEligibleAtMs: 231000}),
    snap(152, {...locks, spawnTime: 142000, targetObservedAtMs: 145000, fallEligibleAtMs: null})]);
  trace.participants = [{id: "p1"}, {id: "p2"}];
  renderer.setData(trace, null, new THREE.Vector3());
  const read = t => { renderer.update(t); return renderer.attackTargets.map(a => [a.targetId, a.remainingSeconds]); };
  assert.deepEqual(read(9), []);
  assert.deepEqual(read(20), [["p1", 108]]);
  assert.deepEqual(read(25), [["p2", 103]]);
  assert.deepEqual(read(127.1), [["p2", 1]]);
  assert.deepEqual(read(129), [["p2", 0]], "expiry alone cannot remove the attack");
  assert.deepEqual(read(139), []);
  assert.deepEqual(read(145), [["p1", undefined]], "reused or cached births cannot adopt the previous countdown");
  assert.deepEqual(read(151), [["p1", 80]], "a late viewer can use the collector's persistent deadline");
  assert.deepEqual(read(152), [["p1", undefined]], "an explicit clock revocation retains the lock only");
  assert.deepEqual(read(24), [["p1", 104]]);
  renderer.dispose();
});

test("side alerts use recorded victims even outside the viewport and remove each attacker independently", () => {
  const { renderer } = createHarness();
  const frog = { kind: "frog_target", objectId: "tongue:frog:18", targetPlayerId: "p2",
    source: "photon-observed-frog", activity: "tongue" };
  const bird = { kind: "condor_target", objectId: "condor:755", targetPlayerId: "p1",
    source: "photon-observed-condor", activity: "swooping" };
  const delta = (t, scope, upserts, removed = []) => ({ t, scope, type: "world_delta", upserts, removed });
  const trace = traceFixture([], [delta(1, frog.kind, [frog]), delta(2, bird.kind, [bird]),
    delta(3, bird.kind, [{ ...bird, activity: "carrying" }]), delta(3.1, frog.kind, [], [frog.objectId]),
    delta(4, bird.kind, [], [bird.objectId]), delta(5, frog.kind, [{ ...frog, targetPlayerId: "p9" }])]);
  trace.participants = [{ id: "p1", nickname: "A" }, { id: "p2", nickname: "B" }, { id: "p9", isCollector: true }];
  renderer.setData(trace, null, new THREE.Vector3());
  function read(t) {
    renderer.update(t, { bounds: { min: [100, 100, 100], max: [101, 101, 101] }, players: [] });
    assert.equal(renderer.entries.size, 0);
    return renderer.attackTargets.map(a => [a.kind, a.phase, a.targetName]);
  }
  assert.deepEqual(read(0.9), []);
  assert.deepEqual(read(2), [["frog", "pulling", "B"], ["condor", "swooping", "A"]]);
  assert.deepEqual(read(3), [["frog", "pulling", "B"], ["condor", "carrying", "A"]]);
  assert.deepEqual(read(3.1), [["condor", "carrying", "A"]]);
  assert.deepEqual(read(5), []);
  assert.deepEqual(read(1), [["frog", "pulling", "B"]]);
  renderer.dispose();
  assert.deepEqual(renderer.attackTargets, []);
});

test("observed condors mark only their recorded live target, disappear on release, and follow a rewound playhead", () => {
  const { renderer } = createHarness();
  const condor = { objectId: "condor:755", kind: "condor_target", targetPlayerId: "p2", source: "photon-observed-condor",
    activity: "swooping" };
  const trace = traceFixture([condor], [
    { type: "world_delta", t: 2, upserts: [{ ...condor, targetPlayerId: "p1", activity: "carrying" }] },
    { type: "world_delta", t: 4, upserts: [], removed: [condor.objectId] },
  ]);
  renderer.setData(trace, null, new THREE.Vector3());
  const players = [{ playerId: "p1", pos: [0, 0, 0] }, { playerId: "p2", pos: [1, 0, 0] }];
  renderer.update(1, { players, segment: 3 });
  assert.deepEqual([...renderer.condorTargets], [["p2", "swooping"]]);
  assert.equal(renderer.entries.size, 0, "never place a second bird at the scout's coordinates");
  renderer.update(2, { players, segment: 3 });
  assert.deepEqual([...renderer.condorTargets], [["p1", "carrying"]]);
  renderer.update(3, { players: [players[1]], segment: 3 });
  assert.equal(renderer.condorTargets.size, 0, "no portrait for an absent scout");
  renderer.update(3, { players, segment: 4 });
  assert.equal(renderer.condorTargets.size, 0);
  renderer.update(4, { players, segment: 3 });
  assert.equal(renderer.condorTargets.size, 0);
  renderer.update(1, { players, segment: 3 });
  assert.deepEqual([...renderer.condorTargets], [["p2", "swooping"]]);
  renderer.dispose();
  assert.equal(renderer.condorTargets.size, 0);
});

function nearly(actual, expected, tolerance = 1e-6) {
  assert.equal(actual.length, expected.length);
  actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) <= tolerance, `${value} != ${expected[i]} at ${i}`));
}

test("grounded frog keeps its actual yaw, flat attack band and native badge until its observation expires", () => {
  const { renderer } = createHarness();
  const rotation = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 3);
  const tilted = new THREE.Quaternion().setFromEuler(new THREE.Euler(.14, Math.PI / 3, .49, "YXZ"));
  const upright = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);
  const frog = { objectId: "frog:10125", kind: "frog", source: "photon-observed-frog", activity: "grounded",
    positionTime: 1000, pos: [17, 22, 35], rot: rotation.toArray() };
  renderer.setData(traceFixture([], [
    { t: 1.1, type: "world_snapshot", scope: "frog", complete: true, objects: [frog] },
    { t: 2.9, type: "world_snapshot", scope: "frog", complete: true, objects: [frog] },
    { t: 4, type: "world_snapshot", scope: "frog", complete: true, objects: [{...frog, rot: tilted.toArray(), positionTime: 4000}] },
    { t: 4.2, type: "world_snapshot", scope: "frog", complete: true, objects: [{...frog, rot: upright.toArray(), positionTime: 4200}] },
  ]), null, new THREE.Vector3(10, 20, 30));
  const worldRoot = new THREE.Group();
  worldRoot.scale.z = -1;
  worldRoot.add(renderer.root);
  renderer.update(2, { segment: 3 });
  const entry = renderer.entries.get(frog.objectId);
  assert.equal(entry.asset.iconUrl, MAP_LOOT_FROG_ICON_URL);
  assert.equal(entry.text.textContent, "青蛙");
  const cone = entry.group.children[0];
  assert.equal(cone.isLineSegments, true);
  assert.equal(cone.material.depthTest, false, "reeds cannot hide the entire targeting outline");
  assert.equal(entry.group.children[1].material.depthTest, true);
  assert.deepEqual(cone.geometry.getAttribute("position").array, frogRangeSegments(true));
  const expected = new THREE.Vector3(0, 0, 18).applyQuaternion(rotation).add(new THREE.Vector3(7, 2, 5));
  expected.z *= -1;
  nearly(cone.localToWorld(new THREE.Vector3(0, 0, 18)).toArray(), expected.toArray());
  renderer.update(2.999);
  assert.equal(renderer.entries.size, 1);
  renderer.update(3);
  assert.equal(renderer.entries.size, 0);
  renderer.update(4);
  const guide = renderer.entries.get(frog.objectId).group.children[0];
  const points = guide.geometry.getAttribute("position");
  for (let i = 0; i < points.count; i++)
    assert.ok(Math.abs(guide.localToWorld(new THREE.Vector3().fromBufferAttribute(points, i)).y - 2) < 1e-5);
  nearly(guide.localToWorld(new THREE.Vector3(0, 0, 18)).toArray(), expected.toArray());
  renderer.update(4.2);
  assert.equal(guide.geometry.drawRange.count, 0, "a frog pointing straight up has no attack band at its height");
  assert.equal(guide.parent.visible, true, "its observed location and portrait still exist");
  renderer.update(1.15);
  assert.equal(renderer.entries.size, 1);
  renderer.dispose();
});

test("world models preserve prefab-local XYZ and compose recorded world position, rotation and scale", async () => {
  const { renderer } = createHarness(), pack = assetPack();
  const rotation = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
  const object = objectFixture({ rot: rotation.toArray(), scale: [2, 3, -4] });
  const origin = new THREE.Vector3(10, 20, 30);
  renderer.setData(traceFixture([object]), pack, origin); renderer.update(0, { heightScale: 1.5 });
  const template = await renderer.template(renderer.resolveAsset(object).modelUrl); await settle();
  assert.ok(template);
  const entry = renderer.entries.get(object.objectId), clone = entry.group.children[0], mesh = clone.children[0];
  assert.equal(entry.owned, false, "template owns shared geometry/materials");
  assert.deepEqual(Array.from(mesh.geometry.attributes.position.array), modelFixture().parts[0].positions);
  assert.deepEqual(clone.position.toArray(), [0, 0, 0], "must not translate local geometry to its bounding-box center");
  nearly(entry.group.position.toArray(), [1, 2, 3]); nearly(entry.group.quaternion.toArray(), rotation.toArray());
  nearly(entry.group.scale.toArray(), [2, 3, -4]);
  renderer.root.updateMatrixWorld(true);
  const actual = new THREE.Vector3(4, -2, 6).applyMatrix4(mesh.matrixWorld);
  const expected = new THREE.Vector3(4, -2, 6).multiply(new THREE.Vector3(2, 3, -4)).applyQuaternion(rotation).add(new THREE.Vector3(1, 2, 3));
  expected.y *= 1.5; nearly(actual.toArray(), expected.toArray());
  renderer.dispose(); await settle();
});

test("late model completion cannot resurrect an object removed from the replay", async () => {
  const request = deferred(), { renderer } = createHarness(() => request.promise), object = objectFixture(), pack = assetPack();
  renderer.setData(traceFixture([object], [{ type: "world_delta", t: 1, upserts: [], removed: [object.objectId] }]), pack, new THREE.Vector3());
  renderer.update(0); const old = renderer.entries.get(object.objectId);
  const pending = renderer.template(renderer.resolveAsset(object).modelUrl);
  renderer.update(1); assert.equal(renderer.entries.size, 0); assert.equal(old.group.parent, null);
  request.resolve({ ok: true, json: async () => modelFixture() });
  await pending; await settle();
  assert.equal(renderer.entries.size, 0); assert.equal(old.group.children.length, 0); assert.equal(old.label.parentElement, null);
  assert.deepEqual(renderer.root.children, [renderer.effectRoot]);
  renderer.dispose(); await settle();
});

test("late model completion after dispose is discarded and does not restore DOM or scene nodes", async () => {
  const request = deferred(), { renderer, parent } = createHarness(() => request.promise), object = objectFixture(), pack = assetPack();
  renderer.setData(traceFixture([object]), pack, new THREE.Vector3()); renderer.update(0);
  const pending = renderer.template(renderer.resolveAsset(object).modelUrl);
  const revision = renderer.revision;
  renderer.dispose(); assert.ok(renderer.revision > revision);
  request.resolve({ ok: true, json: async () => modelFixture() });
  assert.equal(await pending, null); await settle();
  assert.equal(renderer.entries.size, 0); assert.equal(renderer.templates.size, 0); assert.equal(renderer.root.children.length, 0);
  assert.equal(parent.children.length, 1, "only original canvas remains");
});

test("changing asset pack disposes each shared template resource once and abandons old clones", async () => {
  const { renderer } = createHarness(), firstPack = assetPack(), object = objectFixture();
  const trace = traceFixture([object, objectFixture({ objectId: "placed:2", pos: [15, 22, 33] })]);
  renderer.setData(trace, firstPack, new THREE.Vector3()); renderer.update(0);
  const template = await renderer.template(renderer.resolveAsset(object).modelUrl); await settle();
  const geometry = template.children[0].geometry, material = template.children[0].material;
  let disposedGeometry = 0, disposedMaterial = 0;
  geometry.addEventListener("dispose", () => disposedGeometry++); material.addEventListener("dispose", () => disposedMaterial++);
  const clones = [...renderer.entries.values()].map((entry) => entry.group);
  renderer.setData(trace, assetPack("other-build"), new THREE.Vector3()); await settle();
  assert.equal(disposedGeometry, 1); assert.equal(disposedMaterial, 1);
  assert.equal(renderer.templates.size, 0); assert.equal(renderer.entries.size, 0);
  assert.ok(clones.every((clone) => clone.parent === null));
  renderer.dispose(); await settle();
  assert.equal(disposedGeometry, 1); assert.equal(disposedMaterial, 1, "dispose after reset must not double-release old resources");
});

test("legacy player throws, damage and death never fabricate world objects or explosion effects", () => {
  const { renderer } = createHarness();
  renderer.setData({ events: [
    { type: "item_thrown", t: 0, pos: [1, 2, 3], itemId: 79 },
    { type: "died", t: 0, pos: [1, 2, 3] },
    { type: "damage", t: 0, pos: [1, 2, 3] },
  ] }, assetPack(), new THREE.Vector3());
  renderer.update(1);
  assert.equal(renderer.entries.size, 0); assert.equal(renderer.templates.size, 0); assert.equal(renderer.effectRoot.children.length, 0);
  assert.deepEqual(renderer.alerts, []); renderer.dispose();
});

test("fog boxes retain recorded extent and feed only lit protection spheres in Unity coordinates", () => {
  const { renderer } = createHarness(), origin = new THREE.Vector3(100, 200, 300);
  const fog = objectFixture({ objectId: "fog:1", kind: "sleep_fog", prefabName: "SleepyFog", pos: [110, 220, 330],
    shape: "box", size: [80, 40, 60], activity: "emitting", source: "StatusFieldGloom.Drowsy", statusEnabled: false });
  const safe = objectFixture({ objectId: "lamp:1", kind: "fog_safe_zone", pos: [112, 215, 325], radius: 7, activity: "lit" });
  const dark = objectFixture({ objectId: "lamp:2", kind: "fog_safe_zone", pos: [110, 220, 330], radius: 20, active: false, activity: "unlit" });
  const trace = { ...traceFixture([fog, safe, dark]), manifest: { gameBuildId: '26542162' } };
  renderer.setData(trace, assetPack(), origin); renderer.update(3, { heightScale: 2 });
  const entry = renderer.entries.get(fog.objectId), uniforms = entry.fogMaterial.uniforms, volume = entry.group.children[0];
  nearly(entry.group.position.toArray(), [10, 20, 30]); nearly(entry.group.scale.toArray(), [40, 20, 30]);
  assert.equal(uniforms.sphere.value, false); assert.equal(uniforms.safeCount.value, 1);
  const source = getSourceEffectMaterial('26542162', 'FogSurface', 'GD/FogSurface');
  assert.equal(uniforms.surfaceDepth.value, 4);
  assert.equal(uniforms.surfaceOpacity.value, source.opacity);
  nearly(uniforms.fogColor.value.toArray(), source.baseColor);
  assert.ok(volume.renderOrder > 0, 'fog blends over the swamp water');
  nearly(uniforms.safeZones.value[0].toArray(), [112, 215, 325, 7]); nearly(uniforms.worldOrigin.value.toArray(), origin.toArray());
  assert.equal(uniforms.heightScale.value, 2); assert.equal(uniforms.replayTime.value, 3);
  assert.match(entry.text.textContent, /昏睡关闭/); assert.equal(renderer.entries.has(dark.objectId), false);
  renderer.root.updateMatrixWorld(true); volume.onBeforeRender();
  const product = new THREE.Matrix4().multiplyMatrices(uniforms.inverseWorld.value, volume.matrixWorld);
  nearly(product.elements, new THREE.Matrix4().elements);
  const bounds = new THREE.Box3().setFromObject(volume);
  nearly(bounds.getSize(new THREE.Vector3()).toArray(), [80, 80, 60], 1e-5);
  assert.equal(entry.fogMaterial.depthWrite, false); assert.equal(entry.fogMaterial.side, THREE.DoubleSide);
  assert.equal(entry.fogMaterial.forceSinglePass, true);
  volume.onBeforeRender(null, null, { position: new THREE.Vector3(10, 40, 30) });
  assert.equal(entry.fogMaterial.depthTest, false, 'inside fog must not vanish behind an underground exit face');
  volume.onBeforeRender(null, null, { position: new THREE.Vector3(1000, 40, 30) });
  assert.equal(entry.fogMaterial.depthTest, true, 'outside view tests the entry surface against foreground geometry');
  const crossing = new THREE.PerspectiveCamera(60, 1.5, 0.1, 2000);
  uniforms.hasSceneDepth.value = true;
  for (const offset of [-0.01, 0, 0.01, 0.3]) {
    crossing.position.set(10, bounds.max.y + offset, 30);
    volume.onBeforeRender(null, null, crossing);
    assert.equal(uniforms.useExitFace.value, offset < 0.3, 'the fog stays visible as its top crosses the near plane');
    assert.equal(entry.fogMaterial.depthTest, !uniforms.useExitFace.value);
  }
  assert.match(entry.fogMaterial.fragmentShader, /gl_FrontFacing/);
  assert.match(entry.fogMaterial.fragmentShader, /wp\.y\/heightScale,-wp\.z/);
  assert.match(entry.fogMaterial.fragmentShader, /if\(inSafeZone\(unity\)\) continue/);
  renderer.dispose();
});

test("confirmed mine effects animate at recorded location and rewind out cleanly", () => {
  const { renderer } = createHarness(), event = { type: "mine_explosion", t: 5, objectId: "mine:1", pos: [14, 26, 38], radius: 6 };
  renderer.setData(traceFixture([], [], [event]), assetPack(), new THREE.Vector3(10, 20, 30));
  renderer.update(4); assert.equal(renderer.effectRoot.children.length, 0);
  renderer.update(5.5); const burst = renderer.effectRoot.children[0];
  nearly(burst.position.toArray(), [4, 6.15, 8]); const firstScale = burst.scale.x;
  renderer.update(6); assert.ok(burst.scale.x > firstScale); assert.ok(burst.children[0].material.opacity < 0.8);
  let disposed = 0; burst.children[0].geometry.addEventListener("dispose", () => disposed++);
  renderer.update(4); assert.equal(renderer.effectRoot.children.length, 0); assert.equal(disposed, 1);
  renderer.update(8); assert.equal(renderer.effectRoot.children.length, 0);
  renderer.dispose();
});

test("old logs display exact source baseline fog without recording fake world state or lamps", async () => {
  const evidence = JSON.parse(await readFile(new URL('../../data/maps/fog.25306743.json', import.meta.url), 'utf8'));
  const metadata = evidence.maps.find((entry) => entry.sceneName === 'Level_17');
  const mapPack = { ...metadata, gameBuildId: evidence.gameBuildId,
    source: { sceneSha256: metadata.sourceSceneSha256 }, layers: [{ segment: 3, biome: 'Swamp' }, { segment: 4, biome: 'Swamp' }],
    mapFog: { ...metadata, schemaVersion: 1, gameBuildId: evidence.gameBuildId, authority: evidence.authority } };
  const { renderer } = createHarness();
  const trace = { events: [] };
  renderer.setData(trace, assetPack('other-build'), new THREE.Vector3(0, 700, 1400));
  assert.equal(renderer.setMapFog(mapPack), true);
  renderer.update(50, { segment: 3 });
  assert.equal(renderer.fogState.mode, 'map-baseline'); assert.equal(renderer.fogState.count, 1);
  assert.equal(renderer.entries.size, 1); assert.equal(trace.worldTimeline, undefined);
  const entry = [...renderer.entries.values()][0];
  assert.equal(entry.object.topY, 784);
  assert.equal(entry.text.textContent, ''); assert.equal(entry.label.title, '');
  const camera = new THREE.PerspectiveCamera(60, 800 / 600, .1, 2000);
  camera.position.copy(entry.group.position).add(new THREE.Vector3(0, 20, 60));
  camera.lookAt(entry.group.position); camera.updateMatrixWorld(true);
  renderer.projectLabels(camera, 800, 600);
  assert.equal(entry.label.hidden, true, 'camera projection must not bring the hidden baseline label back');
  assert.equal(entry.group.visible, true, 'hiding the description must preserve the rendered fog');
  nearly(entry.group.scale.toArray(), entry.object.size.map((n) => n / 2));
  assert.equal(entry.fogMaterial.uniforms.replayTime.value, 0);
  assert.equal(entry.fogMaterial.uniforms.safeCount.value, 0);
  nearly(entry.fogMaterial.uniforms.fogColor.value.toArray(), getSourceEffectMaterial('25306743', 'FogSurface', 'GD/FogSurface').baseColor);
  renderer.enabled = false; renderer.update(50, { segment: 3 });
  assert.equal(renderer.fogState.count, 0); assert.equal(renderer.root.visible, false);
  renderer.enabled = true;
  renderer.setData(traceFixture([]), null, new THREE.Vector3()); renderer.update(50, { segment: 3 });
  assert.equal(renderer.fogState.mode, 'recorded'); assert.equal(renderer.fogState.count, 0);
  assert.equal(renderer.entries.size, 0, 'recorded empty world must remove the map baseline');
  renderer.dispose();
});
