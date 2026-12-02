import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, resolve } from "node:path";
import test from "node:test";
import { publicMapLootChunk, readMapLootSource } from "../lib/map-loot-source.mjs";
import { computeMapPackId } from "../lib/map-pack-identity.mjs";

const sha = value => createHash("sha256").update(value).digest("hex");
const build = "26542162";
const zombieType = { id: "animal-mushroom-zombie", category: "animal", name: "小僵尸预设点", nameEn: "Mushroom zombie spawn", color: "#ed665b" };
const identity = layer => ({ id: layer.id, segment: layer.segment, geometrySha256: layer.geometrySha256 });
const pack = (slot = 0) => ({ mapPackId: `sha256-${sha(`pack-${slot}`)}`, gameBuildId: build,
  sceneName: `Level_${slot}`, mapSlot: slot, source: { sceneSha256: sha(`scene-${slot}`) },
  layers: [{ id: "roots", biome: "Roots", segment: 1, geometrySha256: sha(`geometry-${slot}`) }] });
const mapEntry = map => ({ mapPackId: map.mapPackId, sceneName: map.sceneName, mapSlot: map.mapSlot,
  sourceSceneSha256: map.source.sceneSha256, layers: map.layers.map(identity) });
const zombie = map => ({ id: "roots:zombie:123", type: zombieType.id, category: "animal",
  placement: "randomized-candidate", warningRadius: 20, pos: [10, 15, 22], segment: 1, layerId: "roots",
  source: { sourceKind: "serialized-scene-component", component: "MushroomZombieSpawner", componentPathId: "123",
    anchor: "component-world-position", sceneSha256: map.source.sceneSha256, geometrySha256: map.layers[0].geometrySha256,
    conditions: { distanceBeforeWakeup: 20, distanceMetric: "three-dimensional", requiresLineOfSight: true, lookAngleBeforeWakeup: 60,
      cullRandomly: true, retentionProbability: 0.333, minAscent: 0 } } });
const native = maps => ({ schemaVersion: 1, gameBuildId: maps[0].gameBuildId,
  source: { kind: "canonical-map-geometry-survey", componentCoverage: "Existing source survey" },
  types: [{ id: "animal-capybara", category: "animal", name: "水豚", nameEn: "Capybara" }],
  maps: maps.map(map => ({ ...mapEntry(map), markers: [{ id: "capybara:1", type: "animal-capybara", category: "animal",
    placement: "fixed", pos: [1, 2, 3], segment: 1, layerId: "roots",
    source: { geometrySha256: map.layers[0].geometrySha256, anchor: "geometry-bounds-center" } }] })) });
const hazards = maps => ({ schemaVersion: 1, gameBuildId: maps[0].gameBuildId,
  source: { kind: "serialized-scene-hazard-survey", hazardCoverage: "Native spawn candidates; actual spawning remains game-controlled." },
  types: [structuredClone(zombieType)], maps: maps.map((map, index) => ({ ...mapEntry(map), markers: index === 0 ? [zombie(map)] : [] })) });

async function directory(t) {
  const root = await mkdtemp(resolve(tmpdir(), "peak-map-hazard-source-"));
  t.after(async () => {
    assert.equal(dirname(root), resolve(tmpdir()));
    assert.ok(basename(root).startsWith("peak-map-hazard-source-"));
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

async function fixture(t, { indexed = false, count = 2 } = {}) {
  const root = await directory(t), maps = Array.from({ length: count }, (_, slot) => pack(slot));
  const loot = native(maps), extra = hazards(maps), hazardPath = resolve(root, `hazards.${build}.json`);
  if (indexed) {
    const index = { schemaVersion: 1, kind: "map-loot-index", gameBuildId: build, source: loot.source, maps: [] };
    for (const row of loot.maps) {
      const path = `loot/${build}/${row.mapPackId}.json`, body = JSON.stringify({ ...loot, maps: [row] });
      await mkdir(dirname(resolve(root, path)), { recursive: true }); await writeFile(resolve(root, path), body);
      index.maps.push({ ...mapEntry(maps[row.mapSlot]), path, sha256: sha(body), size: Buffer.byteLength(body) });
    }
    await writeFile(resolve(root, `loot.${build}.json`), JSON.stringify(index));
  } else await writeFile(resolve(root, `loot.${build}.json`), JSON.stringify(loot));
  const save = () => writeFile(hazardPath, JSON.stringify(extra));
  await save();
  return { root, maps, loot, extra, hazardPath, save };
}

test("native hazard points merge into per-map chunks without changing existing animal markers", async t => {
  for (const indexed of [false, true]) {
    const f = await fixture(t, { indexed }), source = await readMapLootSource(f.root, build);
    const output = await publicMapLootChunk(source, f.maps[0]), published = JSON.parse(output.body);
    assert.equal(output.sha256, sha(output.body));
    assert.equal(published.maps.length, 1);
    assert.equal(published.maps[0].markers.length, 2);
    assert.deepEqual(published.maps[0].markers[0], { ...f.loot.maps[0].markers[0], name: "水豚" });
    assert.deepEqual(published.maps[0].markers[1], { ...f.extra.maps[0].markers[0], name: zombieType.name });
    assert.equal(published.source.hazardCoverage, f.extra.source.hazardCoverage);
    assert.equal(published.maps[0].markers[1].warningRadius, 20);
    const empty = JSON.parse((await publicMapLootChunk(source, f.maps[1])).body);
    assert.equal(empty.maps[0].markers.length, 1, "an audited scene with no zombies remains empty");
    assert.equal(await source.readMap(`sha256-${"f".repeat(64)}`), null);
    assert.deepEqual(JSON.parse(await readFile(f.hazardPath, "utf8")), f.extra, "publication does not rewrite source evidence");
  }
});

test("a missing optional hazard survey preserves loot, while a partial declared survey fails closed", async t => {
  const f = await fixture(t);
  await rm(f.hazardPath);
  const source = await readMapLootSource(f.root, build);
  assert.equal(JSON.parse((await publicMapLootChunk(source, f.maps[0])).body).maps[0].markers.length, 1);
  f.extra.maps.pop(); await f.save();
  await assert.rejects(readMapLootSource(f.root, build), /hazard survey identity/);
});

test("hazard inventory rejects duplicate, cross-map, cross-build and source-scene substitution", async t => {
  const f = await fixture(t), original = structuredClone(f.extra);
  for (const mutate of [
    value => value.gameBuildId = "26134529",
    value => value.schemaVersion = 2,
    value => value.source.kind = "unverified-guessed-hazards",
    value => value.maps[1] = structuredClone(value.maps[0]),
    value => value.maps[0].mapPackId = f.maps[1].mapPackId,
    value => value.maps[0].sceneName = "Level_207",
    value => value.maps[0].mapSlot = 207,
    value => value.maps[0].sourceSceneSha256 = "a".repeat(64),
    value => value.types[0].id = "animal-capybara",
    value => value.types[0].category = "item",
    value => value.maps[0].markers[0].type = "animal-capybara",
  ]) {
    const changed = structuredClone(original); mutate(changed);
    await writeFile(f.hazardPath, JSON.stringify(changed));
    await assert.rejects(readMapLootSource(f.root, build), /hazard survey.*(?:identity|mismatch)/, mutate.toString());
  }
});

test("hazard map layers must exactly match the existing independently bound survey", async t => {
  const f = await fixture(t), original = structuredClone(f.extra);
  for (const mutate of [
    value => value.maps[0].layers[0].geometrySha256 = "f".repeat(64),
    value => value.maps[0].layers[0].segment = 2,
    value => value.maps[0].layers[0].id = "jungle",
    value => value.maps[0].layers = [],
    value => value.maps[0].layers.push(value.maps[0].layers[0]),
  ]) {
    const changed = structuredClone(original); mutate(changed); await writeFile(f.hazardPath, JSON.stringify(changed));
    const source = await readMapLootSource(f.root, build);
    await assert.rejects(publicMapLootChunk(source, f.maps[0]), /layer\/type mismatch/, mutate.toString());
  }
});

test("unverified geometry, radius and spawn semantics cannot reach the public marker payload", async t => {
  const f = await fixture(t), original = structuredClone(f.extra);
  for (const mutate of [
    value => value.warningRadius = 40,
    value => value.warningRadius = 0,
    value => value.placement = "fixed",
    value => value.category = "item",
    value => value.source.component = "Spawner",
    value => value.source.sceneSha256 = "a".repeat(64),
    value => value.source.geometrySha256 = "b".repeat(64),
    value => delete value.source.conditions,
    value => value.source.conditions.distanceMetric = "horizontal-only",
    value => value.source.conditions.requiresLineOfSight = false,
    value => value.source.conditions.lookAngleBeforeWakeup = 181,
    value => value.pos = [0, null, 1],
    value => value.id = "capybara:1",
  ]) {
    const changed = structuredClone(original); mutate(changed.maps[0].markers[0]); await writeFile(f.hazardPath, JSON.stringify(changed));
    const source = await readMapLootSource(f.root, build);
    await assert.rejects(publicMapLootChunk(source, f.maps[0]), /does not match/, mutate.toString());
  }
  await f.save();
  const source = await readMapLootSource(f.root, build), wrongBiome = structuredClone(f.maps[0]);
  wrongBiome.layers[0].biome = "Jungle";
  await assert.rejects(publicMapLootChunk(source, wrongBiome), /does not match/);
});

test("changing or deleting hazard bytes between publication passes aborts staging", async t => {
  const f = await fixture(t, { indexed: true }), source = await readMapLootSource(f.root, build);
  await publicMapLootChunk(source, f.maps[0]);
  f.extra.maps[0].markers[0].pos[0] += 1; await f.save();
  await assert.rejects(publicMapLootChunk(source, f.maps[0]), /changed during publication/);
  await rm(f.hazardPath);
  await assert.rejects(publicMapLootChunk(source, f.maps[0]), { code: "ENOENT" });
});

test("duplicate zombie types in a legacy source cannot silently overwrite the added hazard definition", async t => {
  const f = await fixture(t);
  f.loot.types.push(zombieType); await writeFile(resolve(f.root, `loot.${build}.json`), JSON.stringify(f.loot));
  const source = await readMapLootSource(f.root, build);
  await assert.rejects(publicMapLootChunk(source, f.maps[0]), /layer\/type mismatch/);
});

test("a 208-map survey is complete yet each public chunk contains only the requested scene", async t => {
  const f = await fixture(t, { indexed: true, count: 208 }), source = await readMapLootSource(f.root, build);
  assert.equal(source.raw.maps.length, 208);
  const published = JSON.parse((await publicMapLootChunk(source, f.maps[207])).body);
  assert.equal(published.maps.length, 1);
  assert.equal(published.maps[0].sceneName, "Level_207");
  assert.ok(!published.maps[0].markers.some(marker => marker.type === zombieType.id));
});

// A fully pinned single-hop fixture exercises the same hand-off used after
// the production two-hop map equivalence chain, without local game assets.
async function verifiedFixture(t) {
  const root = await directory(t), sourceBuild = "26134529", targetBuild = "26155610";
  const old = { ...pack(), gameBuildId: sourceBuild, gameVersion: "3.0.0", identityVersion: 3,
    schemaVersion: 1, projectionVersion: 1, coordinateSpace: "unity-world-meters",
    textureUv: "u=(x-minX)/(maxX-minX);v=(z-minZ)/(maxZ-minZ)", imageOrigin: "bottom-left-in-uv;viewer-flips-for-top-left-images" };
  Object.assign(old.layers[0], { texture: "roots.png", textureSha256: sha("texture"), height: "roots.height.f32", heightSha256: sha("height"),
    geometry: "roots.glb.gz", geometryFormat: "glb-instanced-v1+gzip", columns: 2, rows: 2,
    minX: 0, maxX: 30, minY: 0, maxY: 30, minZ: 0, maxZ: 30,
    heightEncoding: "float32-le-row-major-minz-minx", noData: "NaN", sampleLocation: "cell-centers" });
  old.mapPackId = computeMapPackId(old);
  const proof = { schemaVersion: 1, authority: "verified-map-build-equivalence", verified: true,
    sourceBuildId: sourceBuild, targetBuildId: targetBuild, targetGameVersion: "3.0.1", bundles: [{ bundleContentsVerified: true }],
    maps: [{ sourceMapPackId: old.mapPackId, sceneName: old.sceneName, mapSlot: old.mapSlot,
      sourceSceneSha256: old.source.sceneSha256, sourceManifestSha256: sha(JSON.stringify(old)) }] };
  const receipt = JSON.stringify(proof), manifest = { ...structuredClone(old), gameBuildId: targetBuild, gameVersion: "3.0.1",
    source: { ...old.source, equivalence: { authority: proof.authority, sourceGameBuildId: sourceBuild,
      sourceMapPackId: old.mapPackId, receiptSha256: sha(receipt) } } };
  manifest.mapPackId = computeMapPackId(manifest);
  const body = JSON.stringify(manifest), plan = { schemaVersion: 1, sourceGameBuildId: sourceBuild, gameBuildId: targetBuild,
    gameVersion: manifest.gameVersion, equivalenceReceiptSha256: sha(receipt), packs: [{ sourceMapPackId: old.mapPackId,
      mapPackId: manifest.mapPackId, manifestSha256: sha(body), manifestBytes: Buffer.byteLength(body), assets: [
        { name: "roots.png", bytes: 7, sha256: sha("texture") }, { name: "roots.height.f32", bytes: 6, sha256: sha("height") },
        { name: "roots.glb.gz", bytes: 8, sha256: old.layers[0].geometrySha256 }] }] };
  const planBody = JSON.stringify(plan), buildDirectory = resolve(root, "verified-builds", targetBuild);
  const manifestPath = resolve(buildDirectory, "manifests", manifest.mapPackId, "map-pack.json");
  await mkdir(dirname(manifestPath), { recursive: true });
  await writeFile(manifestPath, body); await writeFile(resolve(buildDirectory, "equivalence.json"), receipt);
  await writeFile(resolve(buildDirectory, "plan.json"), planBody);
  await writeFile(resolve(root, "verified-builds/index.json"), JSON.stringify({ schemaVersion: 1,
    builds: [{ gameBuildId: targetBuild, planSha256: sha(planBody), receiptSha256: sha(receipt) }] }));
  await writeFile(resolve(root, `loot.${sourceBuild}.json`), JSON.stringify(native([old])));
  return { root, old, manifest, sourceBuild, targetBuild };
}

test("current-build hazards merge after verified map rebinding and never inherit older hazard rules", async t => {
  const f = await verifiedFixture(t);
  await writeFile(resolve(f.root, `hazards.${f.sourceBuild}.json`), JSON.stringify(hazards([f.old])));
  let source = await readMapLootSource(f.root, f.targetBuild);
  let output = JSON.parse((await publicMapLootChunk(source, f.manifest)).body);
  assert.equal(output.maps[0].markers.length, 1, "proof of map bytes alone cannot authorize old NPC rules");
  const current = hazards([f.manifest]);
  await writeFile(resolve(f.root, `hazards.${f.targetBuild}.json`), JSON.stringify(current));
  source = await readMapLootSource(f.root, f.targetBuild);
  output = JSON.parse((await publicMapLootChunk(source, f.manifest)).body);
  assert.equal(output.gameBuildId, f.targetBuild);
  assert.equal(output.maps[0].mapPackId, f.manifest.mapPackId);
  assert.equal(output.maps[0].markers.length, 2);
  current.maps[0].mapPackId = f.old.mapPackId;
  await writeFile(resolve(f.root, `hazards.${f.targetBuild}.json`), JSON.stringify(current));
  await assert.rejects(readMapLootSource(f.root, f.targetBuild), /map identity mismatch/);
});
