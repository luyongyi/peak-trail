import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { PerspectiveCamera, Vector3 } from "../../vendor/three/0.180.0/build/three.module.js";
import { parseGlb } from "../../tools/offline-maps/export-loot-from-geometry.mjs";
import { mergeAirportPlayers, airportPositionAt, projectAirportPosition, projectAirportPlan, createAirportPlayers } from "../src/airport-players.js";

const roster = [{ playerId: "p1", nickname: "Mylu" }];
const update = fields => ({ reset: true, participants: roster, records: [], samples: [], ...fields });
const observation = (t, pos) => ({ playerId: "p1", t, pos });

test("airport uses both sample milliseconds and motion seconds, replaces scenes, and drops departed actors", () => {
  let players = mergeAirportPlayers(new Map(), update({ records: [{ ...observation(1000, [1, 2, 3]), type: "sample" }],
    samples: [observation(2, [3, 2, 3]), { playerId: "p2", t: 3, pos: [1, 2, 3] }] }));
  assert.equal(players.size, 1);
  assert.deepEqual(airportPositionAt(players.get("p1"), 1.5), [2, 2, 3]);
  players = mergeAirportPlayers(players, update({ reset: false, samples: [observation(2, [4, 2, 3])] }));
  assert.deepEqual(players.get("p1").samples.map(s => s.t), [1, 2]);
  assert.deepEqual(airportPositionAt(players.get("p1"), 5), [4, 2, 3]);
  players = mergeAirportPlayers(players, update({ samples: [observation(7, [-5.586, 1.237, 72.293])] }));
  assert.equal(players.get("p1").samples.length, 1);
  assert.equal(mergeAirportPlayers(players, update({ reset: false, participants: [] })).size, 0);
});

test("airport keeps bounded interpolation history and never interpolates a teleport", () => {
  const players = mergeAirportPlayers(new Map(), update({ samples: Array.from({ length: 500 }, (_, i) => observation(i, [i, 1, 72])) }));
  assert.equal(players.get("p1").samples.length, 160);
  const teleported = mergeAirportPlayers(new Map(), update({ samples: [observation(1, [0, 1, 72]), observation(2, [30, 1, 72])] })).get("p1");
  assert.deepEqual(airportPositionAt(teleported, 1.5), [0, 1, 72]);
  assert.deepEqual(airportPositionAt(teleported, 2), [30, 1, 72]);
  const gap = mergeAirportPlayers(new Map(), update({ samples: [observation(1, [0, 1, 72]), observation(6, [3, 1, 72])] })).get("p1");
  assert.deepEqual(airportPositionAt(gap, 5.9), [0, 1, 72]);
  assert.deepEqual(airportPositionAt(gap, 6), [3, 1, 72]);
});

test("native floor fallback is copied byte-for-byte and coordinates match its exported native bounds", () => {
  const glbBytes = readFileSync(new URL("../src/airport/26542162.glb", import.meta.url));
  const { json, binary } = parseGlb(glbBytes), material = json.materials.find(m => m.name === "Airport native floor");
  assert.deepEqual(material.extras.viewportWorldX, [-40, 48]);
  assert.deepEqual(material.extras.viewportWorldZ, [44, 152]);
  const texture = json.textures[material.pbrMetallicRoughness.baseColorTexture.index], image = json.images[texture.source];
  const view = json.bufferViews[image.bufferView];
  const bytes = readFileSync(new URL("../src/airport/26542162-floor.jpg", import.meta.url));
  assert.deepEqual(bytes, binary.subarray(view.byteOffset, view.byteOffset + view.byteLength));
  const source = JSON.parse(readFileSync(new URL("../src/airport/26542162-floor-source.json", import.meta.url)));
  const sha = b => createHash("sha256").update(b).digest("hex");
  assert.equal(sha(bytes), source.imageSha256); assert.equal(sha(glbBytes), source.sourceSha256);
  assert.deepEqual(projectAirportPlan([-40, 1, 152], 928, 1160), { x: 904, y: 40 });
  assert.deepEqual(projectAirportPlan([48, 1, 44], 928, 1160), { x: 24, y: 1120 });
  const actual = projectAirportPlan([-5.5863814, 1.2377052, 72.29304], 928, 1160);
  assert.ok(Math.abs(actual.x - 559.863814) < 1e-6);
  assert.ok(Math.abs(actual.y - 837.0696) < 1e-6);
});

test("the 2D fallback mirrors native art and positions to the default 3D airport direction", () => {
  const camera = new PerspectiveCamera(60, 1, .1, 1000);
  camera.position.set(4, 100, 50); camera.lookAt(4, 0, 98); camera.updateMatrixWorld();
  const center = [4, 1, 98], positiveX = [14, 1, 98], positiveZ = [4, 1, 108];
  for (const project of [p => projectAirportPlan(p, 600, 600), p => projectAirportPosition(p, camera, 600, 600)]) {
    assert.ok(project(positiveX).x < project(center).x, "+X must point left in both modes");
    assert.ok(project(positiveZ).y < project(center).y, "+Z must point up in both modes");
  }
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  assert.match(css, /\.airport-plan\s*\{[^}]*transform:\s*scaleX\(-1\)/);
});

test("3D airport player projection uses raw native XYZ without climbing origin/height/Z transforms", () => {
  const pose = [-5.5863814, 1.2377052, 72.29304], camera = new PerspectiveCamera(60, 1, .1, 1000);
  camera.position.set(pose[0], pose[1] + 50, pose[2] - 20); camera.lookAt(new Vector3(...pose)); camera.updateMatrixWorld();
  const point = projectAirportPosition(pose, camera, 600, 600);
  assert.ok(Math.abs(point.x - 300) < 1e-6 && Math.abs(point.y - 300) < 1e-6);
  assert.equal(projectAirportPosition([0, NaN, 0], camera, 600, 600), null);
});

function dom() {
  const make = () => ({ children: [], hidden: false, dataset: {},
    style: { setProperty(key, value) { this[key] = value; }, removeProperty(key) { delete this[key]; } },
    setAttribute(key, value) { this[key] = value; }, classList: { toggle() {} }, ownerDocument: { createElement: () => make() },
    append(...nodes) { this.children.push(...nodes); }, replaceChildren() { this.children = []; },
    remove() { this.removed = true; }, removeAttribute(name) { delete this[name]; }, clientWidth: 928, clientHeight: 1160 });
  return make();
}

test("no-WebGL fallback displays an observed player and stale portrait requests cannot restore a departed actor", async () => {
  const root = dom(), pending = [];
  const overlay = createAirportPlayers(root, { now: () => 0, renderPortrait: () => new Promise(resolve => pending.push(resolve)) });
  overlay.update(update({ records: [{ type: "appearance", playerId: "p1", t: 0, appearance: { ready: true, skinIndex: 2 } }],
    samples: [observation(1, [-5.5863814, 1.2377052, 72.29304])] }));
  overlay.setAssetPack({ gameBuildId: "26542162", schemaVersion: 1, catalogUrl: new URL("https://example.test/assets.json") });
  overlay.render(null, true, true, true);
  assert.equal(root.hidden, false); assert.equal(root.children[0].hidden, false);
  assert.match(root.children[0].style.transform, /559\.863814/);
  const old = root.children[0]; overlay.clear();
  for (const resolve of pending) resolve({ dataUrl: "data:image/png;base64,stale" });
  await Promise.resolve();
  assert.equal(root.hidden, true); assert.equal(root.children.length, 0);
  assert.equal(old.children[0].src, undefined);
});

test("airport floor points to teammates beyond the panned plan and restores their original portraits on return", () => {
  const root = dom(), overlay = createAirportPlayers(root, { now: () => 0 });
  root.clientWidth = 390; root.clientHeight = 700;
  const participants = [...roster, { playerId: "p2", nickname: "B" }, { playerId: "p3", nickname: "C" }];
  const positions = (t, a, b, c) => [observation(t, a), { playerId: "p2", t, pos: b }, { playerId: "p3", t, pos: c }];
  overlay.update(update({ participants, samples: positions(1, [46, 1, 100], [-36, 1, 100], [-39, 1, 100]) }));
  overlay.focus("p1");
  overlay.render(null, true, true, true);
  const [a, b, c] = root.children;
  assert.equal(a.dataset.edge, undefined);
  assert.equal(b.dataset.edge, "right"); assert.equal(c.dataset.edge, "right");
  assert.notEqual(b.style.transform, c.style.transform);
  assert.equal(b.hidden, false); assert.equal(c.hidden, false);
  assert.equal(b.children.length, 3);
  overlay.update(update({ reset: false, participants, samples: positions(2, [46, 1, 100], [44, 1, 102], [35, 1, 98]) }));
  overlay.render(null, true, true, true);
  assert.equal(root.children.length, 3);
  assert.equal(root.children[1], b); assert.equal(b.dataset.edge, undefined);
  assert.equal(root.children[2], c); assert.equal(c.dataset.edge, undefined);
});

test("3D airport reports an offscreen or behind-camera teammate on the correct side and keeps in-view heads in place", () => {
  const camera = new PerspectiveCamera(60, 1, .1, 200);
  camera.position.set(0, 0, 0); camera.lookAt(0, 0, -1); camera.updateMatrixWorld();
  assert.equal(projectAirportPosition([-10, 0, -1], camera, 600, 600).edge, "left");
  assert.equal(projectAirportPosition([10, 0, 1], camera, 600, 600).edge, "right");
  assert.equal(projectAirportPosition([0, 0, -300], camera, 600, 600).edge, "top");
  const center = projectAirportPosition([0, 0, -10], camera, 600, 600);
  assert.equal(center.edge, null); assert.equal(center.x, 300); assert.equal(center.y, 300);
});

test("empty polls and a new packet cannot rewind the displayed airport position", () => {
  const root = dom(); let clock = 0;
  const overlay = createAirportPlayers(root, { now: () => clock });
  overlay.update(update({ samples: [observation(1, [0, 1, 72]), observation(2, [5, 1, 72])] }));
  clock = 500; overlay.render(null, true, false, true);
  const before = root.children[0].style.transform;
  overlay.update(update({ reset: false })); overlay.render(null, true, false, true);
  assert.equal(root.children[0].style.transform, before);
  overlay.update(update({ reset: false, samples: [observation(2.1, [6, 1, 72])] }));
  overlay.render(null, true, false, true);
  assert.equal(root.children[0].style.transform, before);
});

test("31 Hz airport motion delivered in one-second batches advances both the native camera and floor marker each frame", () => {
  let clock = 0;
  const root = dom(), floor = createAirportPlayers(root, { now: () => clock });
  const native = createAirportPlayers(dom(), { now: () => clock });
  const camera = new PerspectiveCamera(55, root.clientWidth / root.clientHeight, .1, 2000);
  const target = new Vector3(0, 1, 72), viewer = { camera, controls: { target } };
  camera.position.set(0, 81, 32); camera.lookAt(target);
  const pollIntervals = [60, 66, 70, 59, 72, 67];
  let nextPoll = 0, batch = 0, tick = 248, previous;
  const lastFrame = 660;
  for (let frame = 0; frame <= lastFrame; frame++) {
    clock = frame * 1000 / 60;
    if (frame === nextPoll) {
      const samples = [];
      for (; tick <= 310 + Math.floor(frame * 31 / 60); tick++) samples.push(observation(tick / 31, [tick / 31 - 9, 1, 72]));
      // The second snapshot begins after the buffered display time, as can
      // happen when a retry replaces a delta response with a short snapshot.
      const data = update({ epoch: 1, reset: batch === 0 || batch === 3, samples });
      floor.update(data); native.update(data);
      native.focus("p1");
      nextPoll += pollIntervals[batch++ % pollIntervals.length];
    }
    native.render(viewer, true);
    floor.render(null, true, false, true);
    const screen = projectAirportPlan(target.toArray(), root.clientWidth, root.clientHeight);
    const [x, y] = root.children[0].style.transform.match(/-?[\d.]+/g).map(Number);
    assert.ok(Math.abs(screen.x - x) < .0001 && Math.abs(screen.y - y) < .0001, "2D marker follows the same pose as the 3D camera");
    if (previous !== undefined) assert.ok(target.x > previous && target.x - previous <= 1.13 / 60, `freeze or jump on frame ${frame}`);
    previous = target.x;
  }
  // No more observations: run down the buffer, then hold the last known pose.
  for (let frame = lastFrame + 1; frame < lastFrame + 300; frame++) {
    clock = frame * 1000 / 60;
    native.render(viewer, true);
  }
  assert.equal(target.x, (tick - 1) / 31 - 9);
});

test("a scene change or an explicitly rewound clock replaces earlier airport positions", () => {
  let clock = 1000;
  const overlay = createAirportPlayers(dom(), { now: () => clock });
  const camera = new PerspectiveCamera(55, 1, .1, 2000), target = new Vector3();
  for (const [epoch, rewind, t] of [[1, false, 100], [1, true, 50], [2, false, 20]]) {
    const samples = Array.from({ length: 94 }, (_, tick) => {
      const time = t - 3 + tick / 31;
      return observation(time, [time, 1, 72]);
    });
    overlay.update(update({ epoch, rewind, samples }));
    overlay.focus("p1");
    overlay.render({ camera, controls: { target } }, true);
    assert.ok(Math.abs(target.x - (t - 1.5)) < 1e-6);
    clock += 100;
  }
});

test("switching airport players centres the native camera and the fallback plan on the same observed player", () => {
  const root = dom(), overlay = createAirportPlayers(root, { now: () => 0 }), plan = { style: {} };
  const p1 = [-5, 1, 72], p2 = [8, 2, 100];
  const participants = [...roster, { playerId: "p2", nickname: "Scout" }, { playerId: "p3", nickname: "Waiting" }];
  overlay.update(update({ participants, samples: [observation(1, p1), { playerId: "p2", t: 1, pos: p2 }] }));
  assert.deepEqual(overlay.followablePlayers().map(player => player.id), ["p1", "p2"]);
  overlay.focus("p2");
  const camera = new PerspectiveCamera(55, root.clientWidth / root.clientHeight, .1, 2000);
  const target = new Vector3(4, 0, 80);
  camera.position.set(4, 80, 40); camera.lookAt(target);
  overlay.render({ camera, controls: { target } }, true);
  assert.deepEqual(target.toArray(), p2);
  assert.deepEqual(camera.position.clone().sub(target).toArray(), [0, 80, -40]);
  const position = projectAirportPosition(p2, camera, root.clientWidth, root.clientHeight);
  assert.ok(Math.abs(position.x - root.clientWidth / 2) < .001 && Math.abs(position.y - root.clientHeight / 2) < .001);
  overlay.render(null, true, false, true, plan);
  assert.equal(root.children[1].style.transform, "translate(464px, 580px)");
  assert.ok(plan.style.translate, "the native floor and the participants pan together");
  overlay.update(update({ reset: false, participants: roster }));
  assert.equal(overlay.followTargetId, null);
  overlay.render(null, true, false, true, plan);
  assert.equal(plan.style.translate, "");
});

test("an ended airport capture exposes large home and room actions instead of a blank waiting notice", () => {
  const source = readFileSync(new URL("../src/app.js", import.meta.url), "utf8").match(/^function updateWatchStatus\([^]*?^\}/m)[0];
  const nodes = new Map(), node = id => {
    if (!nodes.has(id)) nodes.set(id, { hidden: true, dataset: {}, classList: { toggle() {} }, setAttribute() {}, getAttribute() { return null; } });
    return nodes.get(id);
  };
  const state = { watch: { active: true, kind: "packet", status: "ended", connection: "ended", captureStatus: "completed",
    id: "PDPM62M9.7C2EAE886FDF3D73AFD5", airport: true, airportModelAvailable: true, trace: null } };
  const ports = { state, viewer: { setAirportVisible: () => "ready" }, elements: { appShell: node("shell"), playButton: node("play") },
    $: node, tr: zh => zh, watchText: text => text, watchProgressLabel: () => "", updateWatchShareUI() {},
    syncNavigationSupply() {}, syncRoomPlayerNavigator() {}, packetStop: { update() {} } };
  new Function(...Object.keys(ports), `${source}; updateWatchStatus();`)(...Object.values(ports));
  assert.equal(node("watchEnded").hidden, false); assert.equal(node("watchNotice").hidden, true);
  assert.equal(node("watchEndedHome").textContent, "返回首页"); assert.equal(node("watchEndedJoin").textContent, "重新进房");
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /id="watchEndedHome" href="\.\/index\.html"/);
  assert.match(html, /id="watchEndedJoin" href="\.\/record\.html"/);
});
