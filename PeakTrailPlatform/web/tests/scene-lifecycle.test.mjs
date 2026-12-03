import * as i18n from "../src/i18n.js";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { layoutPortraitLabels, clusterPlayerEntries, portraitScreenSize, layoutNavigationPortraits } from "../src/portrait-layout.js";
import { latestLifeEventBefore, MARKER_LIFE_EVENT_TYPES } from "../src/protocol.js";
import { chooseRecordedInteriorPose, isInteriorLayer } from "../src/camera-placement.js";
import { ReplayCamera } from "../src/replay-camera.js";
import { nadirCameraBounds, nadirCameraParts, supportsNadirCameraBuild } from "../src/nadir-camera-bounds.js";
import { collectCameraParts, selectCameraSubjectParts } from "../src/camera-subject.js";
import { retainNativeCampfire } from "../src/native-campfire.js";
import * as THREE from "../../vendor/three/0.180.0/build/three.module.js";

// Exercise the actual scene methods without a browser/WebGL context. Only the
// imported renderer ports are replaced; no lifecycle method is reimplemented.
const source = (await readFile(new URL("../src/scene.js", import.meta.url), "utf8"))
  .replace(/^import .*;\r?\n/gm, "")
  .replace("export class TrailScene", "class TrailScene");

function group(layer = null) {
  return {
    children: [],
    userData: layer ? { mapLayer: layer, segment: layer.segment, loaded: false } : {},
    position: { copy() { return this; }, multiplyScalar() { return this; } },
    add(child) { this.children.push(child); },
    clear() { this.children = []; },
    traverse(visitor) { visitor(this); this.children.forEach((child) => child.traverse(visitor)); },
  };
}

function model() {
  const result = group();
  result.disposed = 0;
  result.geometry = { dispose() { result.disposed++; } };
  return result;
}

function fixture(selected = 0) {
  const requests = [];
  const load = (layer, signal, gameBuildId, context) => new Promise((resolve, reject) => requests.push({ layer: layer.id, signal, gameBuildId, context, resolve, reject }));
  const TrailScene = new Function("THREE", "loadGameGeometry", "cancelAnimationFrame", "layoutPortraitLabels", "clusterPlayerEntries", "portraitScreenSize", "layoutNavigationPortraits", "latestLifeEventBefore", "MARKER_LIFE_EVENT_TYPES", "isInteriorLayer", "chooseRecordedInteriorPose", "nadirCameraBounds", "nadirCameraParts", "supportsNadirCameraBuild", "collectCameraParts", "selectCameraSubjectParts", "tr", "formatNumber", "retainNativeCampfire", `${source}\nreturn TrailScene;`)(
    THREE, load, () => {}, layoutPortraitLabels, clusterPlayerEntries, portraitScreenSize, layoutNavigationPortraits, latestLifeEventBefore, MARKER_LIFE_EVENT_TYPES, isInteriorLayer, chooseRecordedInteriorPose, nadirCameraBounds, nadirCameraParts, supportsNadirCameraBuild, collectCameraParts, selectCameraSubjectParts, i18n.tr, i18n.formatNumber, retainNativeCampfire,
  );
  const layers = [
    { id: "A", segment: 0, biome: "shore" },
    { id: "B", segment: 1, biome: "roots" },
    { id: "C", segment: 2, biome: "mesa" },
  ];
  const scene = Object.create(TrailScene.prototype);
  Object.assign(scene, {
    mapPack: { identityVersion: 3, gameBuildId: "25306743", layers }, useMap: true, activeSegment: selected,
    buildToken: 1, geometrySelectionToken: 1, geometryAbort: new AbortController(), geometryLoads: new Map(),
    origin: { clone() { return this; } }, terrainRoot: group(), trailRoot: group(), gridRoot: group(),
    playerGroups: new Map(), playerPortraits: new Map(), playerLabels: new Map(), playerObjects: new Map(),
    playerColors: new Map(),
    statuses: [], resizeObserver: { disconnect() {} }, controls: { dispose() {} }, renderer: { dispose() {} },
    cameraSelectionRevision: 0,
    freeCamera: { mode: "orbit", setMode(value) { this.mode = value; }, focus() {}, dispose() {} }, worldRenderer: { dispose() {} }, fogDepthPass: { dispose() {} },
    emitMapStatus(...args) { this.statuses.push(args); }, setTime() {}, fitView() { ++this.cameraSelectionRevision; },
    nadirGeometryBounds() { return null; },
    cameraSubjectParts() { return null; },
  });
  scene.terrainRoot.children = layers.map(group);
  return { scene, requests };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

test("chapter selection keeps the original campfire batch on advance and replaces it when rewinding", async () => {
  const { scene, requests } = fixture(0);
  scene.origin = new THREE.Vector3();
  const prev = new THREE.Group();
  prev.userData = { ...scene.terrainRoot.children[0].userData, loaded: true, campfire: {} };
  scene.terrainRoot.children[0] = prev;
  const complete = new THREE.Group();
  const retained = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
  retained.userData.nativeCampfire = true;
  const removed = retained.clone(); removed.userData.nativeCampfire = false;
  complete.add(retained, removed); prev.add(complete);
  scene.setActiveSegment(1);
  assert.equal(prev.userData.campOnly, true);
  assert.deepEqual(complete.children, [retained]);
  requests[0].resolve(model()); await flush();
  assert.deepEqual(requests.map(r => r.layer), ["B"]);
  assert.equal(prev.visible, true);
  scene.setActiveSegment(0);
  assert.deepEqual(complete.children, [retained], "visible until its replacement arrives");
  const full = new THREE.Group(); full.add(new THREE.Mesh());
  requests[1].resolve(full); await flush();
  assert.deepEqual(prev.children, [full]);
  assert.equal(prev.userData.campOnly, false);
  assert.equal(prev.userData.loaded, true);
});

test("only an actually visible, identical adjacent shell suppresses the native campfire", () => {
  const { scene } = fixture(0);
  const [source, dest] = scene.terrainRoot.children;
  source.userData.campfire = { includedInNextEnclosure: true, enclosureSha256: "matching-glb" };
  source.userData.loaded = true;
  const fire = group(); fire.userData.nativeCampfire = true;
  source.add(fire);
  scene.enclosureContext = { root: { visible: true }, entries: [{ geometrySha256: "different-glb" }] };
  scene.applyLayerVisibility(); assert.equal(fire.visible, true);
  scene.enclosureContext.entries[0].geometrySha256 = "matching-glb";
  scene.applyLayerVisibility(); assert.equal(fire.visible, false);
  scene.enclosureContext.root.visible = false;
  scene.applyLayerVisibility(); assert.equal(fire.visible, true);
  scene.activeSegment = null;
  const destModel = group(), shell = group(); shell.userData.sourceEnclosureDigest = "matching-glb";
  destModel.add(shell); dest.add(destModel); dest.userData.loaded = true;
  scene.applyLayerVisibility(); assert.equal(fire.visible, false);
});

test("a stale chapter completing after the selected chapter is disposed, not cached or attached", async () => {
  const { scene, requests } = fixture();
  const pendingA = scene.ensureGeometryLayers();
  assert.equal(requests[0].gameBuildId, "25306743");
  scene.setActiveSegment(1);
  const a = model(); const b = model();
  requests[1].resolve(b); await flush();
  requests[0].resolve(a); await pendingA;
  assert.equal(a.disposed, 1);
  assert.equal(b.disposed, 0);
  assert.equal(scene.terrainRoot.children[0].children.length, 0);
  assert.equal(scene.terrainRoot.children[1].children.length, 1);
  assert.deepEqual([...scene.geometryLoads.keys()], ["B"]);
  assert.deepEqual(scene.statuses.filter(([status]) => status === "ready").map(([, , segment]) => segment), [1]);
});

test("A to B to A reuses the pending A request and mounts it exactly once", async () => {
  const { scene, requests } = fixture();
  const originalA = scene.ensureGeometryLayers();
  scene.setActiveSegment(1);
  scene.setActiveSegment(0);
  assert.deepEqual(requests.map((request) => request.layer), ["A", "B"]);
  const a = model(); const b = model();
  requests[0].resolve(a); await originalA; await flush();
  requests[1].resolve(b); await flush();
  assert.equal(a.disposed, 0);
  assert.equal(b.disposed, 1);
  assert.equal(scene.terrainRoot.children[0].children.length, 1);
  assert.deepEqual([...scene.geometryLoads.keys()], ["A"]);
  assert.deepEqual(scene.statuses.filter(([status]) => status === "ready").map(([, , segment]) => segment), [0]);
});

test("leaving overview cancels its remaining queue even when the first parse is already running", async () => {
  const { scene, requests } = fixture(null);
  const overview = scene.ensureGeometryLayers();
  scene.setActiveSegment(1);
  requests[1].resolve(model()); await flush();
  requests[0].resolve(model()); await overview;
  assert.deepEqual(requests.map((request) => request.layer), ["A", "B"]);
  assert.deepEqual([...scene.geometryLoads.keys()], ["B"]);
});

test("dispose invalidates an already parsing model and emits no late ready status", async () => {
  const { scene, requests } = fixture();
  const pending = scene.ensureGeometryLayers();
  const detached = scene.terrainRoot.children[0];
  scene.dispose();
  assert.equal(requests[0].signal.aborted, true);
  const late = model(); requests[0].resolve(late); await pending;
  assert.equal(late.disposed, 1);
  assert.equal(detached.children.length, 0);
  assert.equal(scene.geometryLoads.size, 0);
  assert.equal(scene.statuses.some(([status]) => status === "ready"), false);
});

test("stale request errors cannot overwrite current status or evict a newer cache entry", async () => {
  const { scene, requests } = fixture();
  const pendingA = scene.ensureGeometryLayers();
  scene.setActiveSegment(1);
  requests[1].resolve(model()); await flush();
  const newerRequest = Promise.resolve();
  scene.geometryLoads.set("A", newerRequest);
  requests[0].reject(new Error("old A failed")); await pendingA;
  assert.equal(scene.geometryLoads.get("A"), newerRequest);
  assert.equal(scene.statuses.some(([status]) => status === "error"), false);
  assert.equal(scene.statuses.at(-1)[0], "ready");
});

test("an explicit Void chapter loads normally but overview neither loads nor reveals it", async () => {
  const { scene, requests } = fixture(null);
  const voidLayer = { id: "Void", segment: 5, biome: "Void" };
  scene.mapPack.layers.push(voidLayer);
  const voidGroup = group(voidLayer); scene.terrainRoot.children.push(voidGroup);
  scene.applyLayerVisibility();
  assert.equal(voidGroup.visible, false);
  assert.equal(scene.isGeometryLayerRequested(voidLayer), false);
  scene.setActiveSegment(5);
  assert.deepEqual(requests.map((request) => request.layer), ["Void"]);
  requests[0].resolve(model()); await flush();
  assert.equal(voidGroup.visible, true);
  assert.equal(voidGroup.userData.loaded, true);
});

test("Nadir camera fitting uses real transformed instances without shrinking player or trail bounds", () => {
  const { scene } = fixture(5);
  delete scene.nadirGeometryBounds;
  const layer = { id: "Void", segment: 5, biome: "Void", minX: -2505, maxX: 2505, minY: -272, maxY: 1016, minZ: -2294, maxZ: 2716 };
  scene.mapPack.layers.push(layer);
  scene.origin = new THREE.Vector3(13, 400, 90);
  scene.terrainRoot = new THREE.Group(); scene.terrainRoot.scale.set(1, 2, -1);
  const chapter = new THREE.Group(); chapter.userData = { mapLayer: layer, loaded: true, segment: 5 };
  const model = new THREE.Group(); model.position.copy(scene.origin).multiplyScalar(-1);
  const waterMaterial = new THREE.MeshBasicMaterial();
  waterMaterial.userData.peakTerrain = { sourceMaterial: "M_Void Water", sourceColors: { shader: "GD/Water-GD" } };
  const water = new THREE.InstancedMesh(new THREE.PlaneGeometry(10, 10).rotateX(-Math.PI / 2), waterMaterial, 1);
  water.setMatrixAt(0, new THREE.Matrix4().compose(new THREE.Vector3(0, 702.6, 210), new THREE.Quaternion(), new THREE.Vector3(500, 1, 500)));
  const rock = new THREE.Mesh(new THREE.BoxGeometry(20, 30, 40), new THREE.MeshBasicMaterial());
  rock.position.set(100, 800, 300);
  model.add(water, rock); chapter.add(model); scene.terrainRoot.add(chapter);
  const clippingBounds = scene.viewBounds();
  assert.deepEqual(scene.cameraFitBounds(), { min: [90, 785, 280], max: [110, 815, 320] });
  assert.deepEqual(scene.viewBounds(), clippingBounds);
  assert.equal(water.visible, true);
  assert.equal(water.count, 1);
  assert.equal(model.children.length, 2);
  scene.mapPack.gameBuildId = "unknown";
  assert.deepEqual(scene.cameraFitBounds(), clippingBounds);
});

test("Nadir lazy-load refit respects current selection and later user camera choices", async () => {
  for (const action of ["stay", "leave", "camera"]) {
    const { scene, requests } = fixture();
    const layer = { id: "Void", segment: 5, biome: "Void" };
    scene.mapPack.layers.push(layer); scene.terrainRoot.children.push(group(layer));
    scene.nadirGeometryBounds = () => scene.activeSegment === 5 ? { min: [0, 0, 0], max: [1, 1, 1] } : null;
    let fits = 0; scene.fitView = () => { fits++; scene.cameraSelectionRevision++; };
    scene.setActiveSegment(5);
    if (action === "leave") scene.setActiveSegment(1);
    if (action === "camera") scene.cameraSelectionRevision++;
    requests[0].resolve(model()); await flush();
    assert.equal(fits, action === "camera" ? 1 : 2);
    if (action === "leave") { requests[1].resolve(model()); await flush(); assert.equal(fits, 2); }
  }
});

test("outdoor subject refit after loading preserves later user camera choices", async () => {
  for (const action of ["stay", "leave", "camera"]) {
    const { scene, requests } = fixture();
    scene.cameraSubjectParts = () => scene.terrainRoot.children.find((entry) => entry.userData.segment === scene.activeSegment)?.userData.loaded
      ? [{ bounds: { min: [0, 0, 0], max: [10, 10, 10] } }] : null;
    let fits = 0; scene.fitView = () => { fits++; scene.cameraSelectionRevision++; };
    scene.setActiveSegment(1);
    if (action === "leave") scene.setActiveSegment(2);
    if (action === "camera") scene.cameraSelectionRevision++;
    requests[0].resolve(model()); await flush();
    assert.equal(fits, action === "stay" ? 2 : action === "leave" ? 2 : 1);
    if (action === "leave") {
      requests[1].resolve(model()); await flush();
      assert.equal(fits, 3, "only the final selected chapter gets its geometry refit");
    }
  }
});

test("a failed current chapter clears its pending cache and can be retried", async () => {
  const { scene, requests } = fixture();
  const failed = scene.ensureGeometryLayers();
  requests[0].reject(new Error("network failed")); await failed;
  assert.equal(scene.geometryLoads.size, 0);
  assert.equal(scene.statuses.at(-1)[0], "error");
  const retry = scene.ensureGeometryLayers();
  requests[1].resolve(model()); await retry;
  assert.equal(scene.terrainRoot.children[0].userData.loaded, true);
  assert.equal(scene.statuses.at(-1)[0], "ready");
});

test("map overview fits the entire mountain instead of a short imported route", () => {
  const { scene } = fixture(null);
  scene.currentBounds = { min: [-200, 0, -400], max: [200, 1000, 1400] };
  scene.trace = { bounds: { min: [0, 0, 0], max: [2, 3, 4] } };
  assert.equal(scene.viewBounds(), scene.currentBounds);
  scene.useMap = false;
  assert.equal(scene.viewBounds(), scene.trace.bounds);
  Object.assign(scene.mapPack.layers[1], { minX: 10, minY: 20, minZ: 30, maxX: 40, maxY: 50, maxZ: 60 });
  scene.useMap = true; scene.activeSegment = 1;
  assert.deepEqual(scene.viewBounds(), { min: [10, 20, 30], max: [40, 50, 60] });
});

test("portrait overlays follow visible players and are clipped outside the camera", () => {
  const { scene } = fixture();
  const label = { element: { hidden: true, dataset: {}, style: { setProperty() {} } } };
  const marker = new THREE.Object3D();
  scene.camera = new THREE.PerspectiveCamera(38, 1000 / 600, .1, 2000);
  scene.camera.position.set(0, 0, 50); scene.camera.lookAt(0, 0, 0); scene.camera.updateMatrixWorld(true);
  scene.labelPosition = new THREE.Vector3();
  scene.canvas = { clientWidth: 1000, clientHeight: 600 };
  scene.playerLabels = new Map([["qa", label]]);
  scene.playerObjects = new Map([["qa", { group: { visible: true }, marker }]]);
  scene.updatePlayerLabelPositions();
  assert.equal(label.element.hidden, false);
  assert.equal(label.element.dataset.detail, "near");
  assert.equal(label.element.style.transform, "translate(455px, 247px)");
  marker.visible = false;
  scene.updatePlayerLabelPositions();
  assert.equal(label.element.hidden, true);
  marker.visible = true; marker.position.set(0, 0, 60);
  scene.updatePlayerLabelPositions();
  assert.equal(label.element.hidden, true);
  marker.position.set(0, 0, 0); scene.playerObjects.get("qa").group.visible = false;
  scene.updatePlayerLabelPositions();
  assert.equal(label.element.hidden, true);
});

test("players within 4 recorded metres and overlapping in the real camera share a compact count badge", () => {
  const { scene } = fixture();
  const fakeElement = (tag) => ({
    tag, className: "", hidden: false, title: "", textContent: "", alt: "",
    children: [], dataset: {}, style: { setProperty(key, value) { this[key] = value; } },
    append(...nodes) { this.children.push(...nodes); },
    removeAttribute() {},
  });
  const previousDocument = globalThis.document;
  globalThis.document = { createElement: (tag) => fakeElement(tag) };
  try {
    const overlay = { children: [], append(...nodes) { this.children.push(...nodes); } };
    scene.labelOverlay = overlay;
    scene.canvas = { clientWidth: 1000, clientHeight: 600 };
    scene.camera = new THREE.PerspectiveCamera(38, 1000 / 600, .1, 2000);
    scene.camera.position.set(0, 0, 100); scene.camera.lookAt(0, 0, 0); scene.camera.updateMatrixWorld(true);
    scene.labelPosition = new THREE.Vector3();
    const positions = { a: [0, 0, 0], b: [.5, 0, 0], c: [1, 0, 0], d: [1.5, 0, 0], e: [2, 0, 0] };
    for (const id of Object.keys(positions)) {
      scene.playerLabels.set(id, { element: fakeElement("div"), leader: fakeElement("div") });
      const marker = new THREE.Object3D(); marker.position.fromArray(positions[id]);
      scene.playerObjects.set(id, { group: { visible: true }, marker });
    }

    scene.updatePlayerLabelPositions();
    assert.equal(scene.playerGroups.size, 1, "all pairs are inside 4 m and their projected portraits overlap");
    for (const id of Object.keys(positions)) assert.equal(scene.playerLabels.get(id).element.hidden, true,
      "the individual label yields to the shared badge");
    const group = scene.playerGroups.values().next().value;
    assert.equal(group.element.hidden, false);
    assert.equal(group.members.size, 5);
    assert.deepEqual([...group.members.keys()].sort(), ["a", "b", "c", "d", "e"]);
    assert.equal(group.ring.children.length, 5, "every member keeps a portrait slot");
    assert.equal(group.count.textContent, "5人");
    assert.equal(group.names.textContent, "5人 · a · b · c · d · e", "the hidden metadata retains every name");
    assert.equal(group.element.title, "a · b · c · d · e");
    assert.deepEqual(group.element.children, [group.ring, group.count, group.names]);
    const size = portraitScreenSize(100, 600, scene.camera);
    assert.equal(group.element.style["--group-size"], `${size}px`);
    assert.ok(parseFloat(group.element.style.width) < 100, "only four overlapping heads and a compact count reserve layout space");
    const [left, top] = group.element.style.transform.match(/-?[\d.]+/g).map(Number);
    const center = new THREE.Vector3(1, 0, 0).project(scene.camera);
    assert.ok(Math.abs(left + parseFloat(group.element.style.width) / 2 - (center.x + 1) * 500) < 1e-8);
    assert.ok(Math.abs(top + size + 4 - 300) < 1e-8, "the compact row stays just above the members' actual anchor");
    assert.ok(overlay.children.includes(group.element));
    assert.ok(overlay.children.includes(group.leader));

    // Walking apart restores the original label for everyone who left the badge.
    for (const [id, x] of [["c", 18], ["d", 30], ["e", 42]]) scene.playerObjects.get(id).marker.position.x = x;
    scene.updatePlayerLabelPositions();
    assert.equal(group.element.hidden, true, "the old badge is hidden once the party splits");
    for (const id of ["c", "d", "e"]) {
      assert.equal(scene.playerLabels.get(id).element.hidden, false, `${id} returns to its own label`);
    }
    const pair = [...scene.playerGroups.values()].find((entry) => entry.element.hidden === false);
    assert.deepEqual([...pair.members.keys()].sort(), ["a", "b"], "only the two still together stay grouped");
    assert.equal(pair.count.textContent, "2人");
    assert.equal(scene.playerLabels.get("a").element.hidden, true);
  } finally {
    globalThis.document = previousDocument;
  }
});

test("rewinding to unknown appearance removes the image instead of retaining the future face", () => {
  const { scene } = fixture();
  const classes = new Set();
  const label = { url: null, element: { classList: { toggle(name, enabled) { if (enabled) classes.add(name); else classes.delete(name); } } },
    image: { hidden: true, removeAttribute() { delete this.src; } }, fallback: { hidden: false } };
  scene.playerPortraits = new Map();
  scene.playerLabels = new Map([["qa", label]]);
  scene.setPlayerPortrait("qa", "data:image/png;base64,fixture");
  assert.equal(label.image.hidden, false);
  assert.equal(label.fallback.hidden, true);
  assert.ok(classes.has("has-player-portrait"));
  scene.setPlayerPortrait("qa", null);
  assert.equal(label.image.hidden, true);
  assert.equal(label.fallback.hidden, false);
  assert.equal(label.image.src, undefined);
  assert.equal(classes.size, 0);
  assert.equal(scene.playerPortraits.size, 0);
});

test("delayed interior geometry cannot override a camera mode the user chose while loading", async () => {
  const { scene, requests } = fixture();
  scene.mapPack.layers[1].name = "Temple_Segment";
  const placements = [];
  scene.enterInteriorView = (focus) => placements.push(focus);
  scene.setActiveSegment(1);
  scene.toggleFreeCamera();
  requests[0].resolve(model());
  await flush();
  assert.equal(scene.freeCamera.mode, "free");
  assert.deepEqual(placements, []);
});

test("uninterrupted interior chapter load requests automatic placement without stealing focus", async () => {
  const { scene, requests } = fixture();
  scene.trace = { manifest: { sampleHz: 5 }, participants: [], tracks: new Map(), events: [] };
  scene.buildTracks = () => {};
  scene.mapPack.layers[1].name = "Temple_Segment";
  const placements = [];
  scene.enterInteriorView = (focus) => placements.push(focus);
  scene.setActiveSegment(1);
  requests[0].resolve(model());
  await flush();
  assert.deepEqual(placements, [false]);
});

test("disposing an interior chapter during load cannot run a late camera placement", async () => {
  const { scene, requests } = fixture();
  scene.mapPack.layers[1].name = "Temple_Segment";
  const placements = [];
  scene.enterInteriorView = (focus) => placements.push(focus);
  scene.setActiveSegment(1);
  scene.dispose();
  requests[0].resolve(model());
  await flush();
  assert.deepEqual(placements, []);
});

test("actual scene interior camera uses the recorded torso center without adding a fictitious eye height", () => {
  const { scene } = fixture();
  const document = new EventTarget();
  document.defaultView = new EventTarget();
  document.activeElement = { tagName: "INPUT" };
  const initialFocus = document.activeElement;
  const canvas = new EventTarget();
  canvas.ownerDocument = document;
  const attributes = new Map();
  canvas.getAttribute = (name) => attributes.get(name) ?? null;
  canvas.setAttribute = (name, value) => attributes.set(name, String(value));
  canvas.removeAttribute = (name) => attributes.delete(name);
  Object.defineProperty(canvas, "tabIndex", { get: () => Number(attributes.get("tabindex") ?? -1),
    set: (value) => attributes.set("tabindex", String(value)) });
  canvas.focus = () => { document.activeElement = canvas; };
  const camera = new THREE.PerspectiveCamera(38, 1.5, 0.5, 3200);
  camera.position.set(50, 60, 70);
  const controls = { enabled: true, enableDamping: true, autoRotate: false,
    target: new THREE.Vector3(), update() {} };
  const freeCamera = new ReplayCamera({ THREE, camera, controls, canvas });
  const center = [11, 1232, 2238];
  Object.assign(scene.mapPack.layers[0], { name: "Temple_Segment", minX: 0, maxX: 20,
    minY: 1200, maxY: 1233, minZ: 2200, maxZ: 2250 });
  Object.assign(scene, { canvas, camera, controls, freeCamera, currentTime: 5, heightScale: 1.7,
    origin: new THREE.Vector3(7, 1200, 2200), playerVisibility: new Map(),
    trace: { manifest: { sampleHz: 5 }, events: [], tracks: new Map([["qa:camera-center", [
      { t: 0, pos: [10, 1231, 2237], yaw: 0, segment: null },
      { t: 5, pos: center, yaw: 90, segment: null },
      { t: 10, pos: [12, 1231, 2239], yaw: 180, segment: null },
    ]]]) } });
  const placements = [];
  canvas.addEventListener("cameraplacement", (event) => placements.push(event.detail.note));
  scene.enterInteriorView(false);
  assert.deepEqual(camera.position.toArray(), [4, 32 * 1.7, -38], "rendered space is Z-mirrored (Unity LH → three RH)");
  assert.ok(camera.position.y < (1233 - 1200) * 1.7, "unrecorded standing height would place the camera above the layer ceiling");
  assert.ok(camera.getWorldDirection(new THREE.Vector3()).distanceTo(new THREE.Vector3(1, 0, 0)) < 1e-8);
  assert.equal(document.activeElement, initialFocus);
  assert.equal(camera.near, 0.05);
  assert.equal(camera.far, 3200);
  assert.equal(controls.enabled, false);
  assert.match(placements.at(-1), /玩家中心.*非眼位/);
  assert.deepEqual(center, [11, 1232, 2238], "camera placement must not modify the recorded sample");
  scene.enterInteriorView(true);
  assert.equal(document.activeElement, canvas);
  assert.deepEqual(camera.position.toArray(), [4, 32 * 1.7, -38], "rendered space is Z-mirrored (Unity LH → three RH)");
  freeCamera.setMode("orbit");
  assert.equal(camera.near, 0.5);
  assert.equal(controls.enabled, true);
  assert.deepEqual(camera.position.toArray(), [50, 60, 70]);
  freeCamera.dispose();
});

test("manual interior exploration still finds a real floor and ceiling without a recorded interior visit", () => {
  const { scene } = fixture();
  Object.assign(scene.mapPack.layers[0], { name: "Temple_Segment", minX: 0, maxX: 20,
    minY: 0, maxY: 10, minZ: 0, maxZ: 20 });
  const root = new THREE.Group();
  const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(20, 20), material);
  floor.rotation.x = -Math.PI / 2; floor.position.set(10, 0, -10);
  const ceiling = floor.clone(); ceiling.position.y = 10;
  const hiddenFacade = floor.clone(); hiddenFacade.position.y = 1.5; hiddenFacade.visible = false;
  root.add(floor, ceiling, hiddenFacade);
  const placements = []; let focuses = 0;
  Object.assign(scene, { terrainRoot: root, origin: new THREE.Vector3(), heightScale: 1,
    currentTime: 5, trace: { manifest: { sampleHz: 5 }, events: [], tracks: new Map() },
    setCameraPlacementNote(chinese, english) { this.cameraPlacementLabels = [chinese, english]; },
    freeCamera: { mode: "orbit", enterAt(position, direction, options) {
      this.mode = "free"; placements.push({ position: position.toArray(), direction, options });
    }, focus() { focuses++; } },
  });
  scene.enterInteriorView(true);
  assert.equal(scene.freeCamera.mode, "free");
  assert.deepEqual(placements, [{ position: [10, 1.6, -10], direction: [0, 0, 1], options: { focus: true } }]);
  assert.equal(focuses, 1);
  assert.match(scene.cameraPlacementLabels[0], /内部几何参考点/);
  floor.geometry.dispose(); material.dispose();
});

test("a stale settled task is retried with a fresh request instead of leaving the chapter unloaded", async () => {
  const { scene, requests } = fixture();
  // A task left over from an aborted round settles without mounting and removes
  // itself from the map, exactly like the real stale-dispose path does.
  scene.geometryLoads.set("A", Promise.resolve().then(() => scene.geometryLoads.delete("A")));
  const pending = scene.ensureGeometryLayers();
  await flush();
  assert.deepEqual(requests.map((request) => request.layer), ["A"], "the round retries with a fresh request");
  requests[0].resolve(model());
  await pending;
  assert.equal(scene.terrainRoot.children[0].children.length, 1);
  assert.deepEqual(scene.statuses.filter(([status]) => status === "ready").map(([, , segment]) => segment), [0]);
});

test("a chapter is ready only after its exact-source enclosure is loaded into the same model", async () => {
  const { scene, requests } = fixture();
  scene.mapPack.mapEnclosures = { enclosures: [{ segment: 0, objectId: 'source-shell-A' }, { segment: 1, objectId: 'source-shell-B' }] };
  const pending = scene.ensureGeometryLayers();
  const terrain = model(), shell = model(); requests[0].resolve(terrain); await flush();
  assert.equal(requests[1].layer, 'source-shell-A');
  assert.equal(scene.terrainRoot.children[0].userData.loaded, false);
  requests[1].resolve(shell); await pending;
  assert.equal(scene.terrainRoot.children[0].children[0], terrain);
  assert.equal(terrain.children[0], shell);
  assert.equal(shell.userData.sourceEnclosure, 'source-shell-A');
  assert.equal(scene.terrainRoot.children[0].userData.loaded, true);
  scene.setActiveSegment(1); requests[2].resolve(model()); await flush();
  requests[3].resolve(model()); await flush();
  assert.equal(terrain.disposed, 1); assert.equal(shell.disposed, 1);
});

test("terminal chapters open the classified exterior once mounted, preserve props and restore the shell in other views", async () => {
  const { scene, requests } = fixture(4);
  const layer = { id: "D", name: "Temple_Segment", segment: 4, biome: "Swamp" };
  scene.mapPack.layers.push(layer);
  const terminal = group(layer);
  scene.terrainRoot.children.push(terminal);
  scene.mapPack.mapEnclosures = { enclosures: [{ segment: 4, objectId: "verified-shell", interiorReference: [2, 300, 6] }] };
  const notifications = [];
  scene.canvas = new EventTarget();
  scene.canvas.addEventListener("peaktrail-facade-change", event => notifications.push(event.detail));
  const pending = scene.ensureGeometryLayers(), base = model(), shell = new THREE.Group();
  const wall = new THREE.Mesh(), stair = new THREE.Mesh(wall.geometry, wall.material);
  wall.userData.exteriorFacade = true;
  shell.add(wall, stair);
  requests[0].resolve(base); await flush();
  assert.deepEqual(notifications, []);
  requests[1].resolve(shell); await pending;
  assert.equal(wall.visible, true, "both sides of the original shell stay mounted for the rotating section"); assert.equal(stair.visible, true);
  assert.deepEqual(notifications, [{ available: true, visible: false }]);

  let refits = 0;
  scene.surveyPreset = "overview"; scene.applySurveyPreset = () => refits++;
  const acceptedSubject = terminal.userData.cameraSubjectParts = [];
  scene.setExteriorVisible(true); scene.setExteriorVisible(true);
  assert.equal(wall.visible, true); assert.equal(stair.visible, true);
  assert.equal(terminal.userData.cameraSubjectParts, acceptedSubject); assert.equal(refits, 0);
  scene.freeCamera.mode = "free"; scene.setExteriorVisible(false);
  assert.equal(refits, 0, "a manual camera keeps its position");

  scene.activeSegment = null; scene.applyLayerVisibility();
  assert.equal(wall.visible, true);
  assert.deepEqual(notifications.at(-1), { available: false, visible: false });
  scene.activeSegment = 4; scene.applyLayerVisibility(); assert.deepEqual(notifications.at(-1), { available: true, visible: false });
  scene.setViewIntent("summit"); assert.equal(notifications.at(-1).available, false);
  scene.setViewIntent(null); assert.equal(notifications.at(-1).available, true);
  const before = scene.cameraSelectionRevision;
  scene.enterInteriorView(false, { reason: "data" });
  assert.equal(scene.cameraSelectionRevision, before + 1, "arrival in an open chapter uses the external survey");
  scene.trace = { manifest: { positionAuthority: "photon-character-hip" } };
  scene.mapPack.route = { ...scene.mapPack.route, branch: "swamp-temple" };
  scene.syncExteriorVisibility();
  assert.deepEqual(notifications.at(-1), { available: false, visible: false }, "an uncut navigation view has no section switch");
  assert.equal(wall.visible, true);
  scene.trace = null;
  scene.syncExteriorVisibility();
  assert.equal(notifications.at(-1).available, true, "map exploration can still open a section");
  wall.geometry.dispose(); wall.material.dispose();
});

test("entering the Kiln drops the adjacent mountain immediately; full interior and free view never bring its skin back", async () => {
  const { scene, requests } = fixture(3);
  const caldera = { id: "caldera", name: "Caldera_Segment", segment: 3, biome: "Volcano" };
  const kiln = { id: "kiln", name: "Volcano_Segment", segment: 4, biome: "Volcano" };
  const source = { segment: 4, objectId: "verified-volcano", sourceRootName: "VolcanoModel", interiorReference: [0, 884, 2047] };
  scene.mapPack.layers.push(caldera, kiln); scene.mapPack.mapEnclosures = { enclosures: [source] };
  scene.terrainRoot.children.push(group(caldera), group(kiln));
  const context = scene.enclosureContext = { root: { visible: true, userData: { sourceSegments: [4] } }, entries: [source],
    clear() { this.root.visible = false; this.root.userData.sourceSegments = []; this.entries = []; },
    async setSelection() {} };
  scene.canvas = new EventTarget();
  scene.setActiveSegment(4);
  assert.equal(context.root.visible, false, "the full neighboring exterior is already gone while the Kiln is loading");
  assert.deepEqual(requests.map(request => request.layer), ["kiln"]);
  requests[0].resolve(model()); await flush();
  const shell = new THREE.Group(), skin = new THREE.Mesh(), walls = skin.clone(), ramp = skin.clone();
  skin.userData = { kilnOuterSkin: true, exteriorFacade: true };
  shell.add(skin, walls, ramp); requests[1].resolve(shell); await flush();
  assert.deepEqual([skin.visible, walls.visible, ramp.visible], [false, true, true]);
  scene.freeCamera.mode = "free";
  scene.setExteriorVisible(true); assert.equal(skin.visible, false);
  scene.setViewIntent("summit"); assert.equal(skin.visible, true);
  scene.setViewIntent(null); assert.equal(skin.visible, false);
  scene.activeSegment = null; scene.applyLayerVisibility(); assert.equal(skin.visible, true);
  scene.activeSegment = 4; scene.applyLayerVisibility(); assert.equal(skin.visible, false);
  skin.geometry.dispose(); skin.material.dispose();
});

test("failed enclosure loads dispose their base model and do not show a deceptively wall-less ready chapter", async () => {
  const { scene, requests } = fixture();
  scene.mapPack.mapEnclosures = { enclosures: [{ segment: 0, objectId: 'source-shell-A' }] };
  const pending = scene.ensureGeometryLayers(), terrain = model();
  requests[0].resolve(terrain); await flush(); requests[1].reject(new Error('shell hash mismatch')); await pending;
  assert.equal(terrain.disposed, 1);
  assert.equal(scene.terrainRoot.children[0].userData.loaded, false);
  assert.equal(scene.terrainRoot.children[0].children.length, 0);
  assert.equal(scene.statuses.at(-1)[0], 'error');
  assert.equal(scene.geometryLoads.size, 0);
});

test("chapter ready waits for its background landmark and context stays outside terrain", async () => {
  const { scene, requests } = fixture();
  let completeContext;
  const contextPromise = new Promise(resolve => { completeContext = resolve; });
  let selection;
  scene.enclosureContext = { setSelection(pack, layer, options) { selection = { pack, layer, options }; return contextPromise; } };
  const pending = scene.ensureGeometryLayers();
  const terrain = model(); requests[0].resolve(terrain); await flush();
  assert.equal(selection.layer.segment, 0);
  assert.equal(selection.options.includeContext, true);
  assert.equal(selection.options.isCurrent(), true);
  assert.equal(scene.statuses.some(([status]) => status === "ready"), false);
  assert.deepEqual(scene.terrainRoot.children[0].children, [terrain]);
  completeContext(true); await pending;
  assert.equal(scene.statuses.at(-1)[0], "ready");
});

test("adjacent Citadel frames its entrance in Gloom while keeping the full exterior in the scene", () => {
  const { scene } = fixture();
  scene.mapPack.layers[0] = { ...scene.mapPack.layers[0], minX: -50, minY: 600, minZ: 1600, maxX: 50, maxY: 908, maxZ: 1900 };
  scene.enclosureContext = { bounds: { min: [-100, 805, 1800], max: [100, 1226, 2300] } };
  const original = JSON.stringify(scene.mapPack.layers);
  assert.deepEqual(scene.cameraContextBounds(), { min: [-50, 805, 1800], max: [50, 908, 1900] });
  assert.deepEqual(scene.cameraFitBounds(), scene.viewBounds());
  assert.deepEqual(scene.enclosureContext.bounds.max, [100, 1226, 2300]);
  assert.deepEqual(scene.viewBounds(), { min: [-50, 600, 1600], max: [50, 908, 1900] });
  assert.equal(JSON.stringify(scene.mapPack.layers), original);
  scene.enclosureContext.entries = [{ sourceRootName: "VolcanoModel" }];
  assert.equal(scene.cameraContextBounds(), null, "Caldera's backdrop does not expand the framing of its playable route");
});

test("an old map load cannot borrow a new map's enclosure metadata", async () => {
  const { scene, requests } = fixture();
  scene.mapPack.mapEnclosures = { enclosures: [{ segment: 0, objectId: 'old-shell' }] };
  const pending = scene.ensureGeometryLayers(), terrain = model(), shell = model();
  scene.mapPack = { ...scene.mapPack, mapEnclosures: { enclosures: [{ segment: 0, objectId: 'new-shell' }] } };
  scene.buildToken++;
  requests[0].resolve(terrain); await flush();
  assert.equal(requests[1].layer, 'old-shell');
  requests[1].resolve(shell); await pending;
  assert.equal(terrain.disposed, 1); assert.equal(shell.disposed, 1);
  assert.equal(scene.terrainRoot.children[0].children.length, 0);
});

test("a task that repeatedly settles without mounting surfaces an error instead of spinning forever", async () => {
  const { scene, requests } = fixture();
  // Pathological entry: never mounts and never removes itself.
  scene.geometryLoads.set("A", Promise.resolve());
  await scene.ensureGeometryLayers();
  assert.deepEqual(requests, []);
  const error = scene.statuses.find(([status]) => status === "error");
  assert.ok(error, "the wedged chapter reports an error status");
  assert.match(error[1], /未能就绪/);
});
