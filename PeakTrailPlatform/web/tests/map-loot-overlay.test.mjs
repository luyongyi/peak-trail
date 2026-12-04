import * as i18n from "../src/i18n.js";
import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { inflateSync } from "node:zlib";
import * as THREE from "../../vendor/three/0.180.0/build/three.module.js";
import { lootTypeStyle, MAP_LOOT_MAX_BEAM_HEIGHT, MAP_LOOT_ZOMBIE_ICON_URL, MAP_LOOT_FROG_ICON_URL } from "../src/map-loot-style.js";
import { buildWarningContours } from "../src/map-warning-contours.js";
import { frogRangeSegments, FROG_LOCK } from "../src/frog-range.js";

const source = (await readFile(new URL("../src/map-loot-overlay.js", import.meta.url), "utf8"))
  .replace(/^import .*;\r?\n/gm, "")
  .replace(/^export \{.*;\r?\n/gm, "")
  .replace("export class MapLootOverlay", "class MapLootOverlay");
const MapLootOverlay = new Function("THREE", "lootTypeStyle", "MAP_LOOT_MAX_BEAM_HEIGHT", "MAP_LOOT_ZOMBIE_ICON_URL",
  "MAP_LOOT_FROG_ICON_URL", "buildWarningContours", "frogRangeSegments", `${source}\nreturn MapLootOverlay;`)(THREE,
  lootTypeStyle, MAP_LOOT_MAX_BEAM_HEIGHT, MAP_LOOT_ZOMBIE_ICON_URL, MAP_LOOT_FROG_ICON_URL, buildWarningContours, frogRangeSegments);
const sceneSource = (await readFile(new URL("../src/scene.js", import.meta.url), "utf8"))
  .replace(/^import .*;\r?\n/gm, "").replace("export class TrailScene", "class TrailScene");
const TrailScene = new Function("THREE", "tr", "formatNumber", `${sceneSource}\nreturn TrailScene;`)(THREE, i18n.tr, i18n.formatNumber);

const marker = (overrides = {}) => ({ id: "crate-1", type: "luggage", category: "chest", pos: [101, 202, 303], segment: 1, layerId: "shore", ...overrides });
const matrixAt = (mesh, index = 0) => { const matrix = new THREE.Matrix4(); mesh.getMatrixAt(index, matrix); return matrix; };
const positionAt = (attribute, index = 0) => [attribute.getX(index), attribute.getY(index), attribute.getZ(index)];
const close = (actual, expected) => actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) < 0.0001, `${actual} != ${expected}`));

test("frog sites anchor the native portrait on the ground without a beacon and keep the dashed reach guide", async () => {
  const requests = [];
  const overlay = new MapLootOverlay({ iconLoader(url, ready) {
    requests.push(url);
    const image = new THREE.Texture(); ready(image); return image;
  } });
  const site = marker({ id: "frog-spawn", category: "animal", type: "animal-gloom-frog", segment: 3 });
  overlay.setData([site]).setContext({ origin: site.pos, activeSegment: 3 });
  assert.deepEqual(requests, [MAP_LOOT_FROG_ICON_URL]);
  assert.equal(overlay.resources.capKinds.getX(0), 4);
  assert.equal(overlay.resources.cap.material.uniforms.hasFrogIcon.value, true);
  assert.equal(overlay.resources.cap.material.uniforms.hasZombieIcon.value, false);
  assert.equal(overlay.resources.beam.count, 0);
  assert.equal(overlay.resources.beamXray.count, 0);
  close(positionAt(overlay.resources.capPositions), [0, .12, 0]);
  overlay.setSelected(site.id);
  assert.equal(overlay.selectionResources.points.geometry.drawRange.count, 1);
  const source = JSON.parse(await readFile(new URL("../src/map-markers/gloom-frog-source.json", import.meta.url)));
  const bytes = await readFile(new URL(MAP_LOOT_FROG_ICON_URL));
  assert.equal(createHash("sha256").update(bytes).digest("hex"), source.previewSha256);
  assert.equal(source.fields.maxDistance, FROG_LOCK.reach);
  assert.equal(source.fields.maxAngle, FROG_LOCK.halfAngle);
  assert.equal(source.fields.leapAwayDistance, FROG_LOCK.fleeDistance);
  const points = overlay.frogRings.geometry.getAttribute("position");
  for (let i = 0; i < points.count; i++) close([Math.hypot(points.getX(i), points.getZ(i)), points.getY(i)], [18, .16]);
  overlay.setContext({ activeSegment: 4 });
  assert.equal(overlay.frogRings.geometry.drawRange.count, 0);
  overlay.setContext({ activeSegment: 3 });
  assert.equal(overlay.frogRings.geometry.drawRange.count, points.count);
  const crate = marker({segment: 3, pos: [111, 202, 303]});
  overlay.setData([site, crate]).setSelected(crate.id);
  assert.equal(overlay.resources.beam.count, 1);
  assert.equal(overlay.selectionResources.points.geometry.drawRange.count, 2);
  close(new THREE.Vector3().setFromMatrixPosition(matrixAt(overlay.resources.beam)).toArray(), [10, .12, 0]);
  close(positionAt(overlay.resources.capColors, 1), positionAt(overlay.resources.tint, 0));
  overlay.dispose();
});

test("live frog guides are horizontal sectors between native flee and reach distances, narrowed by pitch", () => {
  for (const pitch of [0, 10]) {
    const forward = Math.cos(THREE.MathUtils.degToRad(pitch));
    const points = frogRangeSegments(true, forward);
    const angles = [], radii = [];
    for (let i = 0; i < points.length; i += 3) {
      const [x, y, z] = points.subarray(i, i + 3);
      assert.equal(y, 0);
      const r = Math.hypot(x, z);
      if (r < 10 - .0001) { assert.equal(x, 0, "near field is just a facing guide"); continue; }
      radii.push(r);
      angles.push(Math.abs(Math.atan2(x, z)));
      assert.ok(Math.min(Math.abs(r - 10), Math.abs(r - 18)) < .0001);
    }
    close([Math.min(...radii), Math.max(...radii), Math.max(...angles)],
      [10, 18, Math.acos(Math.cos(THREE.MathUtils.degToRad(14)) / forward)]);
  }
  assert.equal(frogRangeSegments(true, Math.cos(THREE.MathUtils.degToRad(15))).length, 0);
});

test("anchors follow real Unity coordinates, one Z mirror and height scaling; beams stay finite", () => {
  const overlay = new MapLootOverlay();
  const input = [marker()], before = structuredClone(input);
  const world = new THREE.Group(); world.scale.z = -1; world.add(overlay.root);
  overlay.setData(input).setContext({ origin: new THREE.Vector3(100, 200, 300), heightScale: 5, activeSegment: 1 });
  const { beam, capPositions } = overlay.resources;
  world.updateMatrixWorld(true);
  const matrix = new THREE.Matrix4().multiplyMatrices(beam.matrixWorld, matrixAt(beam));
  const base = new THREE.Vector3(0, 0, 0).applyMatrix4(matrix);
  const top = new THREE.Vector3(0, 1, 0).applyMatrix4(matrix);
  close(base.toArray(), [1, 10.12, -3]);
  close(top.toArray(), [1, 22.12, -3]);
  assert.ok(top.y - base.y <= MAP_LOOT_MAX_BEAM_HEIGHT);
  close(positionAt(capPositions), [1, 22.12, 3]);
  overlay.setContext({ heightScale: 0.2 });
  close(new THREE.Vector3().setFromMatrixPosition(matrixAt(beam)).toArray(), [1, 0.52, 3]);
  assert.equal(new THREE.Vector3().setFromMatrixScale(matrixAt(beam)).y, 12);
  assert.equal(overlay.root.scale.y, 1);
  assert.deepEqual(input, before);
  overlay.dispose();
});

test("type, chapter and layer filters compact all shared batches without reallocating geometry", () => {
  const overlay = new MapLootOverlay();
  overlay.setData([marker(), marker({ id: "rare", type: "ancient_chest", layerId: "roots" }), marker({ id: "fixed", type: "campfire", category: "item", layerId: "roots" }), marker({ id: "other-chapter", segment: 2 })]);
  const resources = overlay.resources;
  overlay.setContext({ activeSegment: 1, selectedLayerId: "roots" });
  assert.deepEqual(overlay.visibleMarkers.map(item => item.id), ["rare", "fixed"]);
  overlay.setFilters({ types: new Set(["ancient_chest"]) });
  assert.deepEqual(overlay.visibleMarkers.map(item => item.id), ["rare"]);
  assert.equal(overlay.resources, resources);
  assert.equal(resources.beam.count, 1);
  assert.equal(resources.beamXray.count, 1);
  assert.equal(resources.ring.count, 1);
  assert.equal(resources.cap.geometry.drawRange.count, 1);
  overlay.setFilters({ types: [] });
  assert.equal(overlay.root.visible, false);
  assert.equal(resources.beam.count, 0);
  assert.equal(resources.cap.geometry.drawRange.count, 0);
  overlay.setContext({ activeSegment: null, selectedLayerId: null }).setFilters({ types: null, enabled: true });
  assert.equal(overlay.visibleMarkers.length, 4);
  overlay.setFilters({ enabled: false });
  assert.equal(overlay.visibleMarkers.length, 0);
  overlay.clear().setFilters({ enabled: true });
  assert.equal(overlay.root.visible, false);
  overlay.dispose();
});

test("malformed coordinates never enter GPU buffers and supplied type colors match the legend", () => {
  const overlay = new MapLootOverlay();
  overlay.setData({ types: [{ id: "special", category: "chest", color: "#abcdef" }], markers: [
    marker({ type: "special", category: undefined }), marker({ id: "object-position", pos: undefined, position: { x: 1, y: 2, z: 3 }, type: "plant", category: "item" }),
    marker({ pos: [NaN, 2, 3] }), marker({ pos: [1, Infinity, 3] }), marker({ pos: [1, 2] }), marker({ pos: [1e20, 2, 3] }), null,
  ] });
  assert.equal(overlay.visibleMarkers.length, 2);
  const expected = new THREE.Color("#abcdef");
  close(positionAt(overlay.resources.capColors), [expected.r, expected.g, expected.b]);
  assert.equal(overlay.resources.capKinds.getX(0), 1);
  assert.equal(overlay.resources.capKinds.getX(1), 0);
  for (const object of overlay.root.children) {
    if (object.isInstancedMesh) assert.ok([...object.instanceMatrix.array].every(Number.isFinite));
    else assert.ok([...object.geometry.attributes.position.array].every(Number.isFinite));
  }
  assert.deepEqual(lootTypeStyle("special", "chest", "#abcdef").color, "#abcdef");
  assert.equal(lootTypeStyle("special", "chest", "url(bad)").color.startsWith("#"), true);
  overlay.dispose();
});

test("global resource points already selected by the panel survive chapter rendering filters", () => {
  const overlay = new MapLootOverlay();
  const input = marker({ id: "global", category: "item", type: "item-spawn-magic-bean",
    scope: "global", segment: -1, layerId: "global" });
  overlay.setData([input]).setContext({ activeSegment: 2, selectedLayerId: "alpine" });
  assert.deepEqual(overlay.visibleMarkers.map(marker => marker.id), ["global"]);
  assert.equal(overlay.resources.beam.count, 1);
  overlay.dispose();
});

test("large marker collections use six draws, shared geometry and restrained depth-aware xray", () => {
  const overlay = new MapLootOverlay();
  overlay.setData(Array.from({ length: 1000 }, (_, index) => marker({ id: `${index}`, pos: [index, 2, 3] })));
  const { beam, beamXray, ring, ringXray, cap, capXray } = overlay.resources;
  assert.equal(overlay.root.children.length, 6);
  assert.equal(beam.count, 1000);
  assert.equal(beam.geometry, beamXray.geometry);
  assert.equal(beam.instanceMatrix, beamXray.instanceMatrix);
  assert.equal(ring.geometry, ringXray.geometry);
  assert.equal(ring.instanceColor, ringXray.instanceColor);
  assert.equal(cap.geometry, capXray.geometry);
  for (const object of [beamXray, ringXray, capXray]) {
    assert.equal(object.material.depthTest, true);
    assert.equal(object.material.depthFunc, THREE.GreaterDepth);
    assert.equal(object.material.depthWrite, false);
  }
  assert.ok(beamXray.material.uniforms.opacity.value < beam.material.uniforms.opacity.value / 4);
  overlay.setPixelRatio(2);
  assert.equal(cap.material.uniforms.pixelRatio.value, 2);
  overlay.dispose();
});

test("capybara markers retain their animal category, warm finite beacons and a distinct paw badge", () => {
  const overlay = new MapLootOverlay();
  const animal = marker({ id: "capybara-1", type: "animal-capybara", category: undefined, name: "水豚", pos: [103, 204, 305] });
  overlay.setData({ types: [{ id: "animal-capybara", category: "animal", name: "水豚" }], markers: [
    marker(), animal, marker({ id: "plant", type: "item-napberry", category: "item" }),
  ] });
  assert.equal(overlay.visibleMarkers[1].category, "animal");
  assert.equal(overlay.resources.capKinds.getX(0), 1);
  assert.equal(overlay.resources.capKinds.getX(1), 2);
  assert.equal(overlay.resources.capKinds.getX(2), 0);
  const style = lootTypeStyle({ id: "animal-capybara", category: "animal" });
  assert.equal(style.kind, "animal");
  assert.equal(style.color, "#f2ba91");
  assert.equal(style.beamHeight, 12);
  assert.equal(lootTypeStyle("future-animal", "animal").kind, "animal");
  assert.equal(lootTypeStyle("animal-capybara", "animal", "#abcdef").color, "#abcdef");
  const color = new THREE.Color(style.color);
  close(positionAt(overlay.resources.capColors, 1), [color.r, color.g, color.b]);
  close(positionAt(overlay.resources.capPositions, 1), [103, 216.12, 305]);
  close(new THREE.Vector3().setFromMatrixScale(matrixAt(overlay.resources.beam, 1)).toArray(), [0.8, 12, 1]);
  close(new THREE.Vector3().setFromMatrixScale(matrixAt(overlay.resources.ring, 1)).toArray(), [1.1, 1.1, 1.1]);
  assert.match(overlay.resources.cap.material.fragmentShader, /float pawPad/);
  assert.match(overlay.resources.cap.material.fragmentShader, /mix\(mix\(item, chest, isChest\), paw, isAnimal\)/);
  assert.doesNotMatch(overlay.resources.cap.material.fragmentShader, /mix\([^;]*, vKind\)/);
  assert.doesNotMatch(overlay.resources.cap.material.vertexShader, /mix\([^;]*, markerKind\)/);
  const resources = overlay.resources;
  const version = resources.capKinds.version;
  overlay.setData({ types: [{ id: "animal-capybara", category: "animal" }], markers: [marker(), { ...animal, name: "Latest capybara" }, marker({ id: "plant", type: "item-napberry", category: "item" })] });
  assert.equal(resources.capKinds.version, version);
  overlay.setFilters({ types: ["animal-capybara"] });
  assert.deepEqual(overlay.visibleMarkers.map(entry => entry.id), ["capybara-1"]);
  assert.equal(resources.capKinds.getX(0), 2);
  assert.equal(resources.beam.count, 1);
  assert.equal(overlay.root.children.length, 6);
  assert.equal(overlay.resources, resources);
  overlay.dispose();
});

test("unchanged context, filter sets and fresh equal placement arrays do not upload GPU buffers", () => {
  const overlay = new MapLootOverlay();
  overlay.setData([marker()]).setFilters({ types: new Set(["luggage"]) });
  const resources = overlay.resources;
  const attributes = [resources.beam.instanceMatrix, resources.ring.instanceMatrix, resources.tint, resources.capPositions, resources.capColors, resources.capKinds];
  const versions = attributes.map(attribute => attribute.version);
  overlay.setContext({ origin: new THREE.Vector3(), heightScale: 1, activeSegment: null, selectedLayerId: null });
  overlay.setData([marker({ name: "Latest metadata" })]);
  overlay.setFilters({ enabled: true, types: new Set(["luggage"]) });
  assert.deepEqual(attributes.map(attribute => attribute.version), versions);
  assert.equal(overlay.visibleMarkers[0].name, "Latest metadata");
  overlay.setData([marker({ pos: [101, 203, 303] })]);
  assert.ok(resources.capPositions.version > versions[3]);
  overlay.dispose();
});

test("zombie warning ribbons retain native radius, one Z mirror and height scaling without repeated uploads", () => {
  const overlay = new MapLootOverlay(), world = new THREE.Group();
  world.scale.z = -1; world.add(overlay.root);
  const zombie = marker({ id: "zombie", type: "animal-mushroom-zombie", category: "animal", warningRadius: 20,
    placement: "randomized-candidate", pos: [103, 204, 305] });
  overlay.setData([zombie, marker({ id: "capybara", type: "animal-capybara", category: "animal" })]);
  overlay.setContext({ origin: [100, 200, 300], heightScale: 5 });
  const { ring, xray } = overlay.warningResources;
  assert.equal(ring.isMesh, true); assert.equal(xray.isMesh, true);
  assert.notEqual(ring.isInstancedMesh, true); assert.notEqual(xray.isInstancedMesh, true);
  assert.equal(ring.geometry, xray.geometry);
  assert.equal(overlay.warningResources.groups.length, 1);
  assert.equal(overlay.warningResources.groups[0].loops.length, 1);
  assert.equal(overlay.resources.capKinds.getX(0), 3);
  assert.equal(overlay.resources.capKinds.getX(1), 2);
  assert.equal(lootTypeStyle(zombie.type, "animal").kind, "zombie");
  assert.match(overlay.resources.cap.material.fragmentShader, /float mushroomFace/);
  world.updateMatrixWorld(true);
  const checkCircle = radius => {
    const positions = ring.geometry.getAttribute("position"), count = ring.geometry.drawRange.count;
    assert.ok(count > 0 && count % 6 === 0);
    const bounds = new THREE.Box3(), point = new THREE.Vector3();
    for (let offset = 0; offset < count; offset += 6) {
      for (let vertex = 0; vertex < 6; vertex++) {
        point.fromBufferAttribute(positions, offset + vertex).applyMatrix4(ring.matrixWorld);
        assert.ok(point.toArray().every(Number.isFinite));
        assert.ok(Math.abs(point.y - 20.16) < .0001, "height changes only the real anchor, never the horizontal radius");
        const distance = Math.hypot(point.x - 3, point.z + 5);
        assert.ok(distance <= radius + .0001 && distance >= radius - .8, "ribbon stays within the native warning radius");
        if (vertex === 0 || vertex === 1) {
          assert.ok(Math.abs(distance - radius) < .0001, "outside vertices lie on the source circle");
          bounds.expandByPoint(point);
        }
      }
    }
    close(bounds.getCenter(new THREE.Vector3()).toArray(), [3, 20.16, -5]);
    assert.ok(bounds.max.x - bounds.min.x > radius * 1.99);
    assert.ok(bounds.max.z - bounds.min.z > radius * 1.99);
  };
  checkCircle(20);
  assert.equal(ring.material.depthWrite, false);
  assert.equal(xray.material.depthFunc, THREE.GreaterDepth);
  assert.ok(xray.material.opacity < ring.material.opacity);
  assert.ok(xray.material.opacity >= ring.material.opacity / 3, 'terrain-hidden reference must remain readable');
  assert.equal(ring.frustumCulled, false);
  assert.equal(xray.frustumCulled, false);
  const geometry = ring.geometry, version = geometry.getAttribute("position").version;
  overlay.setData([{ ...zombie }, marker({ id: "capybara", type: "animal-capybara", category: "animal" })]);
  assert.equal(ring.geometry, geometry);
  assert.equal(geometry.getAttribute("position").version, version, "same placement does not upload warning vertices again");
  overlay.setData([{ ...zombie, warningRadius: 12 }]);
  assert.equal(ring.geometry, geometry);
  assert.ok(geometry.getAttribute("position").version > version);
  checkCircle(12);
  overlay.setContext({ activeSegment: 2 });
  assert.equal(ring.geometry.drawRange.count, 0); assert.equal(xray.geometry.drawRange.count, 0);
  overlay.setContext({ activeSegment: 1 }).setFilters({ types: [] });
  assert.equal(ring.geometry.drawRange.count, 0);
  overlay.setFilters({ types: [zombie.type] });
  assert.ok(ring.geometry.drawRange.count > 0);
  let geometryDisposed = 0, materialDisposed = 0;
  ring.geometry.addEventListener("dispose", () => geometryDisposed++);
  ring.material.addEventListener("dispose", () => materialDisposed++);
  overlay.dispose();
  assert.equal(geometryDisposed, 1); assert.equal(materialDisposed, 1);
  assert.equal(overlay.warningResources, null);
});

test("warning contours ignore invalid ranges and merge 65 overlapping candidates after a capacity rebuild", () => {
  const overlay = new MapLootOverlay();
  const zombie = marker({ type: "animal-mushroom-zombie", category: "animal", warningRadius: 20 });
  overlay.setData([marker({ warningRadius: 20 }), ...[undefined, 0, -1, NaN, Infinity, 101, "20"].map((warningRadius, index) =>
    ({ ...zombie, id: `invalid-${index}`, warningRadius }))]);
  assert.equal(overlay.warningResources, null);
  overlay.setData([zombie]);
  const first = overlay.warningResources;
  let disposed = 0; first.ring.geometry.addEventListener("dispose", () => disposed++);
  overlay.setData(Array.from({ length: 65 }, (_, index) => ({ ...zombie, id: `zombie-${index}`, pos: [index, 2, 3] })));
  assert.equal(disposed, 1);
  assert.notEqual(overlay.warningResources, first);
  const resources = overlay.warningResources;
  assert.equal(resources.groups.length, 1);
  assert.equal(resources.groups[0].loops.length, 1);
  assert.ok(resources.ring.geometry.drawRange.count > 0);
  assert.equal(resources.ring.geometry, resources.xray.geometry);
  assert.equal(overlay.root.children.filter(child => child.name.startsWith("loot-warning-ranges")).length, 2);
  overlay.clear();
  assert.equal(resources.ring.geometry.drawRange.count, 0);
  assert.equal(resources.xray.geometry.drawRange.count, 0);
  overlay.dispose();
});

test("more contour vertices retire shared geometry once without rebuilding marker capacity or materials", () => {
  const overlay = new MapLootOverlay();
  const zombie = marker({ type: "animal-mushroom-zombie", category: "animal", warningRadius: 20 });
  const input = Array.from({ length: 16 }, (_, index) => ({ ...zombie, id: `zombie-${index}`, pos: [0, 2, 3] }));
  overlay.setData(input);
  const warning = overlay.warningResources, beacons = overlay.resources, capacity = overlay.capacity;
  const oldGeometry = warning.ring.geometry, materials = [warning.ring.material, warning.xray.material];
  let oldDisposals = 0, materialDisposals = 0;
  oldGeometry.addEventListener("dispose", () => oldDisposals++);
  for (const material of materials) material.addEventListener("dispose", () => materialDisposals++);
  overlay.setData(input.map((entry, index) => ({ ...entry, pos: [index * 100, 2, 3] })));
  assert.equal(overlay.capacity, capacity);
  assert.equal(overlay.resources, beacons);
  assert.equal(overlay.warningResources, warning);
  assert.equal(warning.groups.length, 16);
  assert.equal(oldDisposals, 1);
  assert.notEqual(warning.ring.geometry, oldGeometry);
  assert.equal(warning.ring.geometry, warning.xray.geometry);
  assert.deepEqual([warning.ring.material, warning.xray.material], materials);
  assert.equal(materialDisposals, 0);
  let finalDisposals = 0;
  warning.ring.geometry.addEventListener("dispose", () => finalDisposals++);
  overlay.dispose(); overlay.dispose();
  assert.equal(oldDisposals, 1); assert.equal(finalDisposals, 1);
  assert.equal(materialDisposals, 2);
});

test("native zombie portrait matches its current-build source receipt", async () => {
  const portrait = await readFile(new URL(MAP_LOOT_ZOMBIE_ICON_URL));
  const evidence = JSON.parse(await readFile(new URL("../src/map-markers/mushroom-zombie-source.json", import.meta.url), "utf8"));
  assert.equal(evidence.gameBuildId, "26542162");
  assert.equal(evidence.source.file, "resources.assets");
  assert.equal(evidence.source.pathId, 3830);
  assert.equal(evidence.portraitKind, "original-npc-head-mature-reference");
  assert.equal(evidence.bytes, portrait.length);
  assert.equal(createHash("sha256").update(portrait).digest("hex"), evidence.previewSha256);
  assert.equal(portrait.readUInt32BE(16), 256); assert.equal(portrait.readUInt32BE(20), 256);
  assert.match(evidence.assemblySha256, /^[a-f0-9]{64}$/);
  assert.match(evidence.resourcesSha256, /^[a-f0-9]{64}$/);
  assert.equal(evidence.colorCorrection.albedoBake, "ground-transition-zombie-static-uv1-v1");
  assert.deepEqual(evidence.colorCorrection.layerColorProperties, ["_Color1", "_Color21", "_Color3"]);
  assert.equal(evidence.colorCorrection.vertexColorEncoding, "UNorm8 linear multiplier");
  assert.equal(evidence.colorCorrection.staticControls._UseUV2, 1);
  assert.equal(evidence.colorCorrection.staticControls._VertexColorAmount, 1);
  assert.equal(evidence.colorCorrection.staticControls._ViewDirBlend, 0);
  assert.equal(evidence.comparison.alphaUnchanged, true);
  assert.ok(evidence.scenePrefabMaterialComparison.length > 0);
  assert.ok(evidence.scenePrefabMaterialComparison.every(source => source.d3dProgramsIdentical === true));
});

test("native mushroom caps retain their source color instead of regressing to the white base material", async () => {
  const png = await readFile(new URL(MAP_LOOT_ZOMBIE_ICON_URL));
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
  assert.equal(png[24], 8); assert.equal(png[25], 6); assert.equal(png[28], 0);
  const chunks = [];
  for (let offset = 8; offset < png.length;) {
    const size = png.readUInt32BE(offset);
    if (png.toString("ascii", offset + 4, offset + 8) === "IDAT") chunks.push(png.subarray(offset + 8, offset + 8 + size));
    offset += size + 12;
  }
  const encoded = inflateSync(Buffer.concat(chunks)), stride = width * 4, rgba = Buffer.alloc(stride * height);
  assert.equal(encoded.length, (stride + 1) * height);
  // Decode the five PNG scanline filters so the regression inspects pixels,
  // independently of the exporter and its self-reported asset checksum.
  for (let y = 0; y < height; y++) {
    const filter = encoded[y * (stride + 1)];
    assert.ok(filter >= 0 && filter <= 4);
    for (let x = 0; x < stride; x++) {
      const left = x >= 4 ? rgba[y * stride + x - 4] : 0;
      const above = y ? rgba[(y - 1) * stride + x] : 0;
      const diagonal = y && x >= 4 ? rgba[(y - 1) * stride + x - 4] : 0;
      const p = left + above - diagonal, a = Math.abs(p - left), b = Math.abs(p - above), c = Math.abs(p - diagonal);
      const predictor = [0, left, above, Math.floor((left + above) / 2), a <= b && a <= c ? left : b <= c ? above : diagonal][filter];
      rgba[y * stride + x] = (encoded[y * (stride + 1) + 1 + x] + predictor) & 255;
    }
  }
  let coloredCapPixels = 0;
  for (let y = 28; y < 62; y++) for (let x = 113; x < 162; x++) {
    const offset = (y * width + x) * 4, rgb = rgba.subarray(offset, offset + 3);
    if (rgba[offset + 3] > 240 && Math.max(...rgb) - Math.min(...rgb) > 25) coloredCapPixels++;
  }
  assert.ok(coloredCapPixels > 700, "the original white export had zero colored pixels in this isolated cap");
  assert.deepEqual([...rgba.subarray((126 * width + 91) * 4, (126 * width + 91) * 4 + 4)], [224, 128, 56, 255],
    "fixing the mushroom material must retain the native face color");
});

test("all zombie badges share one lazy native texture across filtering and GPU capacity changes", () => {
  const texture = new THREE.Texture(), requests = [];
  let finish, disposed = 0;
  texture.addEventListener("dispose", () => disposed++);
  const overlay = new MapLootOverlay({ zombieIconLoader(url, ready) { requests.push(url); finish = ready; return texture; } });
  overlay.setData([marker()]);
  assert.equal(requests.length, 0);
  const zombie = marker({ type: "animal-mushroom-zombie", category: "animal", warningRadius: 20 });
  overlay.setData([zombie]);
  assert.deepEqual(requests, [MAP_LOOT_ZOMBIE_ICON_URL]);
  assert.equal(overlay.resources.cap.material.uniforms.hasZombieIcon.value, false);
  finish(texture);
  assert.equal(texture.colorSpace, THREE.SRGBColorSpace);
  for (const material of overlay.resources.capMaterials) {
    assert.equal(material.uniforms.zombieIcon.value, texture);
    assert.equal(material.uniforms.hasZombieIcon.value, true);
  }
  assert.match(overlay.resources.cap.material.fragmentShader, /vec4\(portrait\.rgb, portrait\.a \* opacity\)/,
    "preserve the source portrait's colors instead of applying the marker's red tint");
  overlay.setData(Array.from({ length: 40 }, (_, index) => ({ ...zombie, id: `native-${index}` })));
  assert.equal(disposed, 0);
  assert.equal(overlay.resources.cap.material.uniforms.zombieIcon.value, texture);
  assert.equal(overlay.resources.cap.material.uniforms.hasZombieIcon.value, true);
  overlay.setFilters({ types: [] }); overlay.setFilters({ types: null });
  assert.equal(requests.length, 1);
  overlay.dispose(); overlay.dispose();
  assert.equal(disposed, 1);
  finish(texture);
  assert.equal(overlay.icons.size, 0, "late completion cannot restore disposed texture resources");
});

test("a portrait loading error keeps the symbolic zombie glyph without retries or exceptions", () => {
  let requests = 0;
  const overlay = new MapLootOverlay({ zombieIconLoader() { requests++; throw new Error("Unavailable"); } });
  const zombie = marker({ type: "animal-mushroom-zombie", category: "animal", warningRadius: 20 });
  assert.doesNotThrow(() => overlay.setData([zombie]));
  overlay.setFilters({ types: [] }); overlay.setFilters({ types: null });
  assert.equal(requests, 1);
  assert.equal(overlay.resources.cap.material.uniforms.hasZombieIcon.value, false);
  overlay.dispose();
});

test("caps can identify a marker through the parent world reflection", () => {
  const overlay = new MapLootOverlay(), world = new THREE.Group();
  world.scale.z = -1; world.add(overlay.root);
  overlay.setData([marker({ pos: [0, 0, 3] })]);
  const raycaster = new THREE.Raycaster(new THREE.Vector3(0, 12.12, 10), new THREE.Vector3(0, 0, -1));
  assert.equal(overlay.pick(raycaster).id, "crate-1");
  overlay.setFilters({ enabled: false });
  assert.equal(overlay.pick(raycaster), null);
  overlay.dispose();
});

const screenPoint = (overlay, point, camera, width = 800, height = 600) => {
  overlay.root.updateWorldMatrix(true, false);
  camera.updateWorldMatrix(true, false);
  const projected = new THREE.Vector3(...point).applyMatrix4(overlay.root.matrixWorld).project(camera);
  return { x: (projected.x + 1) * width / 2, y: (1 - projected.y) * height / 2, width, height, camera };
};
const frontCamera = () => {
  const camera = new THREE.PerspectiveCamera(50, 800 / 600, 0.1, 200);
  camera.position.set(0, 6, 60);
  camera.lookAt(0, 6, 0);
  return camera;
};

test("CSS-pixel picking reaches badges, finite beams and ground anchors through world transforms", () => {
  const overlay = new MapLootOverlay(), world = new THREE.Group(), camera = frontCamera();
  world.scale.z = -1; world.add(overlay.root);
  overlay.setData([marker({ pos: [100, 202, 310] })])
    .setContext({ origin: [100, 200, 300], heightScale: 2 }).setPixelRatio(3);
  for (const local of [[0, 16.12, 10], [0, 10.12, 10], [0, 4.12, 10]]) {
    const hit = screenPoint(overlay, local, camera);
    assert.equal(overlay.pickScreen(hit)?.id, "crate-1");
    assert.equal(overlay.pickScreen({ ...hit, x: hit.x + 40 }), null);
  }
  const orthographic = new THREE.OrthographicCamera(-20, 20, 30, -30, 0.1, 200);
  orthographic.position.set(0, 6, 60); orthographic.lookAt(0, 6, 0);
  const hit = screenPoint(overlay, [0, 16.12, 10], orthographic, 390, 844);
  assert.equal(overlay.pickScreen({ ...hit, x: hit.x + 6 })?.id, "crate-1");
  overlay.setFilters({ enabled: false });
  assert.equal(overlay.pickScreen(hit), null);
  overlay.dispose();
});

test("screen picking ranks exact badges before crossing beams, then pixel distance and depth", () => {
  const overlay = new MapLootOverlay(), camera = frontCamera();
  // The foreground beam crosses the more distant chest badge exactly.
  overlay.setData([marker({ id: "foreground-beam", pos: [0, 6, 20] }), marker({ id: "badge", pos: [0, 0, 0] })]);
  const badge = screenPoint(overlay, [0, 12.12, 0], camera);
  assert.equal(overlay.pickScreen(badge)?.id, "badge");
  overlay.setData([marker({ id: "right", pos: [1, 0, 0] }), marker({ id: "left", pos: [-1, 0, 0] })]);
  assert.equal(overlay.pickScreen(screenPoint(overlay, [-0.8, 12.12, 0], camera))?.id, "left");
  // Ground targets overlap in screen space; the nearer depth wins regardless of order.
  overlay.setData([marker({ id: "far", pos: [0, 6 - 0.12, 0] }), marker({ id: "near", pos: [0, 6 - 0.12, 20] })]);
  assert.equal(overlay.pickScreen({ x: 400, y: 300, width: 800, height: 600, camera })?.id, "near");
  overlay.setData([marker({ id: "first", pos: [0, 0, 0] }), marker({ id: "selected", pos: [0, 0, 0] })]).setSelected("selected");
  assert.equal(overlay.pickScreen(badge)?.id, "selected");
  overlay.dispose();
});

test("selected halo edges return their marker while another exact badge retains priority", () => {
  const overlay = new MapLootOverlay(), camera = frontCamera();
  overlay.setData([marker({ pos: [0, 0, 0] })]);
  const cap = screenPoint(overlay, [0, 12.12, 0], camera);
  const anchor = screenPoint(overlay, [0, 0.12, 0], camera);
  for (const point of [cap, anchor]) assert.equal(overlay.pickScreen({ ...point, x: point.x + 16 }), null);
  overlay.setSelected("crate-1");
  for (const point of [cap, anchor]) assert.equal(overlay.pickScreen({ ...point, x: point.x + 16 })?.id, "crate-1");
  overlay.setData([marker({ pos: [0, 0, 0] }), marker({ id: "nearby", pos: [1.5, 0, 0], type: "campfire" })]);
  assert.equal(overlay.pickScreen(screenPoint(overlay, [1.5, 12.12, 0], camera))?.id, "nearby");
  overlay.setFilters({ types: [] });
  assert.equal(overlay.selectedId, null);
  for (const point of [cap, anchor]) assert.equal(overlay.pickScreen({ ...point, x: point.x + 16 }), null);
  overlay.dispose();
});

test("screen picking excludes hidden filters, behind-camera and clipped depth markers", () => {
  const overlay = new MapLootOverlay(), camera = frontCamera();
  camera.far = 80; camera.updateProjectionMatrix();
  overlay.setData([marker({ id: "behind", pos: [0, 0, 100] }), marker({ id: "past-far", pos: [0, 0, -100] })]);
  assert.equal(overlay.pickScreen({ x: 400, y: 300, width: 800, height: 600, camera }), null);
  overlay.setData([marker({ pos: [0, 0, 0] }), marker({ id: "filtered", type: "campfire", pos: [0, 0, 0] })])
    .setFilters({ types: ["campfire"] });
  const cap = screenPoint(overlay, [0, 12.12, 0], camera);
  assert.equal(overlay.pickScreen(cap)?.id, "filtered");
  for (const invalid of [{ ...cap, x: -1 }, { ...cap, y: 601 }, { ...cap, width: 0 }, { ...cap, x: NaN }, { ...cap, camera: {} }]) {
    assert.equal(overlay.pickScreen(invalid), null);
  }
  overlay.setFilters({ types: [] });
  assert.equal(overlay.pickScreen(cap), null);
  overlay.dispose();
  assert.equal(overlay.pickScreen(cap), null);
});

test("a beam crossing the near plane cannot create a target behind its visible anchor", () => {
  const overlay = new MapLootOverlay(), camera = new THREE.PerspectiveCamera(50, 800 / 600, 1, 200);
  camera.position.set(0, 5, 5); camera.lookAt(0, 0, 0);
  overlay.setData([marker({ pos: [0, 0, 0] })]);
  assert.equal(overlay.pickScreen(screenPoint(overlay, [0, 0.12, 0], camera))?.id, "crate-1");
  // The top is behind the camera and projects below the viewport. Connecting
  // its raw screen position to the anchor would incorrectly hit this point.
  assert.equal(overlay.pickScreen({ x: 400, y: 400, width: 800, height: 600, camera }), null);
  overlay.dispose();
});

test("selection adds an isolated halo, survives growth and clears when no longer visible", () => {
  const overlay = new MapLootOverlay();
  overlay.setData([marker({ pos: [0, 0, 0] })]);
  const resources = overlay.resources;
  const attributes = [resources.beam.instanceMatrix, resources.ring.instanceMatrix, resources.tint, resources.capPositions, resources.capColors, resources.capKinds];
  const versions = attributes.map(attribute => attribute.version);
  overlay.setSelected("crate-1");
  assert.equal(overlay.selectedId, "crate-1");
  assert.equal(overlay.root.children.length, 7);
  close(positionAt(overlay.selectionResources.positions, 0), [0, 0.12, 0]);
  close(positionAt(overlay.selectionResources.positions, 1), [0, 12.12, 0]);
  assert.deepEqual(attributes.map(attribute => attribute.version), versions);
  overlay.setPixelRatio(2);
  assert.equal(overlay.selectionResources.points.material.uniforms.pixelRatio.value, 2);
  const first = overlay.selectionResources;
  let geometryReleased = 0, materialReleased = 0;
  first.points.geometry.addEventListener("dispose", () => geometryReleased++);
  first.points.material.addEventListener("dispose", () => materialReleased++);
  overlay.setData([marker({ pos: [0, 0, 0] }), ...Array.from({ length: 16 }, (_, index) => marker({ id: `extra-${index}`, pos: [index, 0, 0] }))]);
  assert.equal(geometryReleased, 1); assert.equal(materialReleased, 1);
  assert.notEqual(overlay.selectionResources, first);
  assert.equal(overlay.selectedId, "crate-1");
  assert.equal(overlay.selectionResources.points.visible, true);
  overlay.setFilters({ enabled: false });
  assert.equal(overlay.selectedId, null);
  assert.equal(overlay.selectionResources.points.visible, false);
  overlay.setFilters({ enabled: true }).setSelected("crate-1").setContext({ activeSegment: 2 });
  assert.equal(overlay.selectedId, null);
  overlay.setContext({ activeSegment: 1 }).setSelected("missing");
  assert.equal(overlay.selectedId, null);
  overlay.setSelected("crate-1").clear();
  assert.equal(overlay.selectedId, null);
  const last = overlay.selectionResources;
  let finalRelease = 0;
  last.points.geometry.addEventListener("dispose", () => finalRelease++);
  overlay.dispose(); overlay.dispose();
  assert.equal(finalRelease, 1);
  assert.equal(overlay.selectionResources, null);
});

test("growth and disposal release each shared GPU resource exactly once and detach the root", () => {
  const overlay = new MapLootOverlay(), world = new THREE.Group(); world.add(overlay.root);
  overlay.setData([marker()]);
  const resources = new Set();
  overlay.root.traverse(object => { if (object.geometry) resources.add(object.geometry); if (object.material) resources.add(object.material); });
  const counts = new Map([...resources].map(resource => [resource, 0]));
  for (const resource of resources) resource.addEventListener("dispose", () => counts.set(resource, counts.get(resource) + 1));
  overlay.setData(Array.from({ length: 17 }, (_, index) => marker({ id: `${index}` })));
  assert.ok([...counts.values()].every(count => count === 1));
  assert.equal(overlay.capacity, 32);
  const current = overlay.resources;
  let released = 0;
  current.beam.geometry.addEventListener("dispose", () => released++);
  overlay.dispose(); overlay.dispose();
  assert.equal(released, 1);
  assert.equal(overlay.root.parent, null);
  assert.equal(overlay.root.children.length, 0);
  assert.equal(overlay.resources, null);
  overlay.setData([marker()]).setContext({ heightScale: 2 }).setFilters({ enabled: true });
  assert.equal(overlay.root.visible, false);
});

test("scene integration clears wrong-map markers and synchronizes chapter and exaggerated height", () => {
  const scene = Object.create(TrailScene.prototype);
  const mapPackId = `sha256-${"a".repeat(64)}`;
  const layers = [{ id: "shore", segment: 1, biome: "shore" }, { id: "roots", segment: 2, biome: "roots" }];
  Object.assign(scene, { useMap: true, mapPack: { mapPackId, layers }, activeSegment: 1, origin: new THREE.Vector3(100, 200, 300), heightScale: 1,
    mapLootOverlay: new MapLootOverlay(), terrainRoot: new THREE.Group(), trailRoot: new THREE.Group(), worldRenderer: { root: new THREE.Group() } });
  for (const layer of layers) { const group = new THREE.Group(); group.userData = { segment: layer.segment, mapLayer: layer }; scene.terrainRoot.add(group); }
  const markers = [marker(), marker({ id: "second", segment: 2, layerId: "roots" })];
  assert.equal(scene.setMapLoot({ mapPackId, markers, enabled: true }), true);
  assert.deepEqual(scene.mapLootOverlay.visibleMarkers.map(entry => entry.id), ["crate-1"]);
  scene.activeSegment = 2; scene.applyLayerVisibility();
  assert.deepEqual(scene.mapLootOverlay.visibleMarkers.map(entry => entry.id), ["second"]);
  scene.heightScale = 3; scene.applyHeightScale();
  close(new THREE.Vector3().setFromMatrixPosition(matrixAt(scene.mapLootOverlay.resources.beam)).toArray(), [1, 6.12, 3]);
  assert.equal(scene.mapLootOverlay.root.scale.y, 1);
  assert.equal(scene.setMapLoot({ mapPackId: "another-map", markers, enabled: true }), false);
  assert.equal(scene.mapLootOverlay.root.visible, false);
  assert.equal(scene.mapLootOverlay.markers.length, 0);
  scene.useMap = false;
  assert.equal(scene.setMapLoot({ mapPackId, markers, enabled: true }), false);
  scene.mapLootOverlay.dispose();
});
