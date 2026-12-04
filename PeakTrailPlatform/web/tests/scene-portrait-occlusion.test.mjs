import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import * as THREE from "../../vendor/three/0.180.0/build/three.module.js";
import { FollowTerrainQuery } from "../src/follow-terrain.js";
import { createSectionPlane } from "../src/section-plane.js";
import { layoutPortraitLabels, clusterPlayerEntries, portraitScreenSize, layoutNavigationPortraits, projectNavigationPortrait, setPortraitEdge, navigationPortraitObstacles } from "../src/portrait-layout.js";

const source = (await readFile(new URL("../src/scene.js", import.meta.url), "utf8"))
  .replace(/^import .*;\r?\n/gm, "").replace("export class TrailScene", "class TrailScene");
const TrailScene = new Function("THREE", "layoutPortraitLabels", "clusterPlayerEntries", "portraitScreenSize", "layoutNavigationPortraits", "projectNavigationPortrait", "setPortraitEdge", "navigationPortraitObstacles", "tr", "formatNumber",
  `${source}\nreturn TrailScene;`)(THREE, layoutPortraitLabels, clusterPlayerEntries, portraitScreenSize, layoutNavigationPortraits, projectNavigationPortrait, setPortraitEdge, navigationPortraitObstacles, text => text, String);

function element() {
  return { hidden: false, dataset: {}, style: { setProperty(key, value) { this[key] = value; } }, children: [],
    append(...children) { this.children.push(...children); }, removeAttribute(name) { delete this[name]; } };
}
function wall(z = 5, width = 2) {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, 10), new THREE.MeshBasicMaterial());
  mesh.position.z = z;
  return mesh;
}
function fixture({ roots = [wall()], packet = true, near = .1 } = {}) {
  const scene = Object.create(TrailScene.prototype);
  const camera = new THREE.PerspectiveCamera(90, 1, near, 100);
  camera.position.z = 10; camera.updateMatrixWorld(true);
  const query = new FollowTerrainQuery(THREE).setRoots(roots);
  Object.assign(scene, { camera, labelPosition: new THREE.Vector3(), viewportWidth: 800, viewportHeight: 800,
    trace: { manifest: { positionAuthority: packet ? "photon-character-hip" : "imported" }, participants: [] },
    playerLabels: new Map(), playerGroups: new Map(), playerPortraits: new Map(), playerObjects: new Map(),
    labelOverlay: element(), sectionPlane: createSectionPlane(THREE), currentTerrainQuery: () => query,
    getPlayerColor: () => "#abc" });
  return { scene, query, roots, add(id, pos) {
    const label = { element: element(), leader: packet ? null : element() };
    const marker = new THREE.Object3D(); marker.position.fromArray(pos); marker.userData.replayVisible = true;
    const group = new THREE.Group(); group.add(marker); group.updateMatrixWorld(true);
    scene.playerLabels.set(id, label); scene.playerObjects.set(id, { marker, group });
    scene.trace.participants.push({ id, nickname: id });
    return label;
  }, sample(label, point = new THREE.Vector3(), now = 0) {
    const depth = -point.clone().applyMatrix4(camera.matrixWorldInverse).z;
    scene.updatePlayerPortraitOcclusion(label, point, depth, now);
    return label.occluded;
  } };
}

test("every navigation head remains mounted, and only the player behind real terrain is dimmed", () => {
  const f = fixture(), blocked = f.add("blocked", [0, 0, 0]), clear = f.add("clear", [5, 0, 0]);
  // Nearby 3D marker visibility is independent from the navigation portrait.
  for (const object of f.scene.playerObjects.values()) object.marker.visible = false;
  f.scene.updatePlayerLabelPositions();
  assert.equal(blocked.element.hidden, false); assert.equal(clear.element.hidden, false);
  assert.equal(blocked.element.dataset.occluded, "true"); assert.equal(clear.element.dataset.occluded, "false");
});

test("condor alert follows the attacked portrait when two players overlap and clears on release", () => {
  const f = fixture(), a = f.add("a", [0, 0, 0]), b = f.add("b", [0, 0, 0]);
  f.scene.worldRenderer = { condorTargets: new Map([["b", "swooping"]]) };
  f.scene.updatePlayerLabelPositions();
  assert.equal(a.element.dataset.condorAlert, undefined);
  assert.equal(b.element.dataset.condorAlert, "秃鹰俯冲");
  assert.notEqual(a.element.style.transform, b.element.style.transform);
  f.scene.worldRenderer.condorTargets.clear();
  f.scene.updatePlayerLabelPositions();
  assert.equal(b.element.dataset.condorAlert, undefined);
});

test("oblique rays use the rendered near plane, not its radius or the restored camera near", () => {
  const surface = wall(5, 100), f = fixture({ roots: [surface] }), label = f.add("p", [6, 0, 0]);
  const point = new THREE.Vector3(6, 0, 0);
  f.scene.lastRenderedNear = 6;
  assert.equal(f.sample(label, point), false, "depth-5 wall is clipped even though its oblique distance exceeds 6 m");
  surface.position.z = 3; f.query.setRoots([surface]);
  assert.equal(f.sample(label, point, 100), true, "depth-7 wall remains visible and blocks the same head");
  surface.position.z = 5; f.query.setRoots([surface]); f.scene.lastRenderedNear = .1;
  assert.equal(f.sample(label, point, 200), true, "exiting foreground clipping restores normal occlusion");
  assert.equal(f.scene.camera.near, .1, "portrait checks never mutate the camera projection");
});

test("navigation uses the same head on the edge behind camera, across the far plane and outside the frustum", () => {
  const f = fixture({ roots: [], near: 6 });
  const near = f.add("near", [0, 0, 9]), behind = f.add("behind", [0, 0, 11]);
  const far = f.add("far", [0, 0, -100]), outside = f.add("outside", [20, 0, 0]);
  f.scene.updatePlayerLabelPositions();
  assert.equal(near.element.hidden, false); assert.equal(near.occluded, false);
  for (const label of [behind, far, outside]) assert.equal(label.element.hidden, false);
  assert.equal(behind.element.dataset.edge, "bottom");
  assert.equal(far.element.dataset.edge, "top");
  assert.equal(outside.element.dataset.edge, "right");
  assert.equal(near.element.dataset.edge, undefined);
  f.scene.playerObjects.get("outside").marker.position.set(2, 0, 0);
  f.scene.updatePlayerLabelPositions();
  assert.equal(outside.element.hidden, false);
  assert.equal(outside.element.dataset.edge, undefined);
  assert.equal(f.scene.playerLabels.size, 4);
  const historical = fixture({ roots: [], packet: false, near: 6 }), old = historical.add("old", [0, 0, 9]);
  historical.scene.updatePlayerLabelPositions(); assert.equal(old.element.hidden, true, "historical layout keeps its previous depth rule");
});

test("a known player outside the current layer yields a bearing only while their position is available", () => {
  const f = fixture({ roots: [] }), label = f.add("other", [-1, 0, 0]);
  const object = f.scene.playerObjects.get("other");
  Object.assign(object.marker.userData, { replayVisible: false, directionOnly: true });
  f.scene.updatePlayerLabelPositions();
  assert.equal(label.element.dataset.edge, "left"); assert.equal(label.element.hidden, false);
  object.group.visible = false;
  f.scene.updatePlayerLabelPositions(); assert.equal(label.element.hidden, true);
  object.group.visible = true; object.marker.userData.directionOnly = false;
  f.scene.updatePlayerLabelPositions(); assert.equal(label.element.hidden, true);
});

test("portrait checks reuse one terrain query and sample at most once per player per 100 ms", () => {
  const surface = wall(), f = fixture({ roots: [surface] }), label = f.add("p", [0, 0, 0]);
  const cast = f.query.cast.bind(f.query); let casts = 0;
  f.query.cast = (...args) => { casts++; return cast(...args); };
  assert.equal(f.sample(label), true); surface.visible = false;
  for (let now = 1; now < 100; now++) assert.equal(f.sample(label, undefined, now), true);
  assert.equal(casts, 1);
  assert.equal(f.sample(label, undefined, 100), false); assert.equal(casts, 2);
  surface.visible = true;
  assert.equal(f.sample(label, undefined, 200), true); assert.equal(casts, 3);
});

test("section cuts, hidden ancestry, undrawn faces and transparent foliage cannot falsely dim a head", () => {
  const surface = wall(), root = new THREE.Group(); root.add(surface);
  const f = fixture({ roots: [root] }), label = f.add("p", [0, 0, 0]);
  assert.equal(f.sample(label), true);
  root.visible = false; assert.equal(f.sample(label, undefined, 100), false); root.visible = true;
  surface.geometry.setDrawRange(0, 0); assert.equal(f.sample(label, undefined, 200), false);
  surface.geometry.setDrawRange(0, Infinity);
  surface.material.userData.peakSectionPlane = true; f.scene.sectionPlane.value.set(0, 1, 0, 1);
  assert.equal(f.sample(label, undefined, 300), false);
  f.scene.sectionPlane.value.w = 0; assert.equal(f.sample(label, undefined, 400), true);
  surface.material.alphaTest = .5; assert.equal(f.sample(label, undefined, 500), false);
  surface.material.alphaTest = 0; surface.material.transparent = true;
  assert.equal(f.sample(label, undefined, 600), false);
  surface.material.transparent = false; surface.material.userData.peakTerrain = { sourceColors: { shader: "GD/FoliageGD" } };
  assert.equal(f.sample(label, undefined, 700), false);
  delete surface.material.userData.peakTerrain; surface.rotation.y = Math.PI; f.query.setRoots([root]);
  assert.equal(f.sample(label, undefined, 800), false, "culled backfaces are not visible occluders");
});

test("visible protected passages still dim portraits, while player contact surfaces do not", () => {
  const surface = wall(), f = fixture({ roots: [surface] }), label = f.add("p", [0, 0, 0]);
  surface.userData.followOcclusionProtected = true;
  assert.equal(f.sample(label), true, "camera module-hide protection is not a transparency flag");
  surface.position.z = .2; f.query.setRoots([surface]);
  assert.equal(f.sample(label, undefined, 100), false, "surface within .35 m of the player is ignored");
  surface.position.z = .5; f.query.setRoots([surface]);
  assert.equal(f.sample(label, undefined, 200), true);
});

test("historical grouped heads preserve their layout and each member's occlusion state as it changes", t => {
  const previous = globalThis.document; globalThis.document = { createElement: element };
  t.after(() => { globalThis.document = previous; });
  const surface = wall(5, .2), f = fixture({ roots: [surface], packet: false });
  const a = f.add("a", [0, 0, 0]), b = f.add("b", [.5, 0, 0]);
  f.scene.updatePlayerLabelPositions();
  const group = [...f.scene.playerGroups.values()][0];
  assert.ok(group); assert.equal(group.element.hidden, false);
  assert.equal(a.element.hidden, true); assert.equal(b.element.hidden, true);
  assert.equal(group.members.get("a").element.dataset.occluded, "true");
  assert.equal(group.members.get("b").element.dataset.occluded, "false");
  surface.position.x = .25; f.query.setRoots([surface]);
  a.nextOcclusionCheck = b.nextOcclusionCheck = 0;
  f.scene.updatePlayerLabelPositions();
  assert.equal([...f.scene.playerGroups.values()][0], group, "same member group and cached portraits are retained");
  assert.equal(group.members.get("a").element.dataset.occluded, "false");
  assert.equal(group.members.get("b").element.dataset.occluded, "true");
});
