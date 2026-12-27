import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { normalizeMapLoot } from "../../web/src/map-loot.js";
import { publicMapLootChunk, readMapLootSource } from "../lib/map-loot-source.mjs";
import { readVerifiedMapBuild, readVerifiedMapManifest } from "../lib/verified-map-input.mjs";

const build = "26542162";
const directory = fileURLToPath(new URL("../../data/maps/", import.meta.url));
const readJson = async path => JSON.parse(await readFile(new URL(path, import.meta.url), "utf8"));
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const hash = /^[a-f0-9]{64}$/;
const component = /^-?[1-9]\d{0,19}$/;
const zombieType = "animal-mushroom-zombie";

test("the 3.1 zombie survey authenticates all 208 scenes and all 104 Roots maps", async () => {
  const survey = await readJson(`../../data/maps/hazards.${build}.json`);
  const catalog = await readJson("../../data/maps/catalog.json");
  const verified = await readVerifiedMapBuild(build, { mapsDirectory: directory });
  const enabled = catalog.mapPacks.filter(entry => entry.enabled !== false && String(entry.gameBuildId) === build);
  assert.equal(survey.schemaVersion, 1);
  assert.equal(survey.gameBuildId, build);
  assert.equal(survey.source.kind, "serialized-scene-hazard-survey");
  assert.equal(survey.source.assemblySha256, verified.proof.assembly.sha256);
  assert.equal(survey.source.resourcesSha256, verified.proof.sceneOrder.assetSha256);
  assert.equal(survey.source.mapEquivalenceReceiptSha256, verified.receiptSha256);
  // The 3.1 survey was signed with the pre-3.2 exporter (Git blob 474b405).
  assert.equal(survey.source.exporterSha256, "de2ba6588c44167665415a13b98a735bcb850cc789b23ec179ed62006df6dfc0");
  assert.equal(survey.source.rules.prefabFields.distanceBeforeWakeup, 20);
  assert.equal(survey.source.rules.prefabFields.lookAngleBeforeWakeup, 60);
  assert.equal(survey.source.rules.prefabFields.distanceToEnable, 40);
  assert.equal(survey.types.length, 1);
  assert.equal(survey.types[0].id, zombieType);
  assert.equal(survey.types[0].category, "animal");
  assert.equal(enabled.length, 208);
  assert.equal(survey.maps.length, 208);
  assert.deepEqual(survey.maps.map(map => map.mapPackId).sort(), enabled.map(map => map.mapPackId).sort());
  assert.deepEqual(survey.maps.map(map => map.mapSlot).sort((a, b) => a - b), Array.from({ length: 208 }, (_, i) => i));
  let roots = 0, total = 0;
  const counts = [];
  for (const map of survey.maps) {
    const manifest = await readVerifiedMapManifest(verified, map.mapPackId);
    const normalized = normalizeMapLoot({ ...survey, maps: [map] }, manifest);
    assert.ok(normalized, `${map.sceneName}: source, chapter and geometry must be independently bound`);
    const hasRoots = manifest.layers.some(layer => layer.biome === "Roots");
    assert.equal(map.audit.selectedRoots, hasRoots);
    assert.equal(map.audit.serializedSpawners, map.markers.length + map.audit.ignoredInactiveOrUnselected,
      `${map.sceneName}: every serialized candidate is accounted for`);
    assert.ok(Number.isSafeInteger(map.audit.ignoredInactiveOrUnselected) && map.audit.ignoredInactiveOrUnselected >= 0);
    if (hasRoots) { roots++; counts.push(map.markers.length); assert.ok(map.markers.length > 0, `${map.sceneName}: missing native Roots candidates`); }
    else assert.equal(map.markers.length, 0, `${map.sceneName}: other biomes must not inherit zombie coordinates`);
    const ids = new Set();
    for (const marker of map.markers) {
      assert.equal(marker.type, zombieType);
      assert.equal(marker.placement, "randomized-candidate");
      assert.ok(!ids.has(marker.id)); ids.add(marker.id);
      const layer = manifest.layers.find(layer => layer.id === marker.layerId);
      assert.equal(layer.biome, "Roots");
      assert.equal(marker.segment, layer.segment);
      assert.equal(marker.source.sceneSha256, manifest.source.sceneSha256);
      assert.equal(marker.source.geometrySha256, layer.geometrySha256);
      assert.equal(marker.source.component, "MushroomZombieSpawner");
      assert.match(marker.source.componentPathId, component);
      assert.match(marker.source.transformPathId, component);
      assert.match(marker.source.prefab.pathId, component);
      assert.match(marker.source.prefab.gameObjectPathId, component);
      assert.match(marker.source.prefab.objectSha256, hash);
      const conditions = marker.source.conditions;
      assert.equal(marker.warningRadius, 20);
      assert.equal(conditions.distanceBeforeWakeup, 20);
      assert.equal(conditions.distanceToEnable, 40);
      assert.equal(conditions.lookAngleBeforeWakeup, 60);
      assert.equal(conditions.distanceMetric, "three-dimensional");
      assert.equal(conditions.gazeOwner, "player-head");
      assert.equal(conditions.requiresLineOfSight, true);
      assert.equal(typeof conditions.cullRandomly, "boolean");
      assert.equal(conditions.retentionProbability, conditions.cullRandomly ? 0.333 : 1);
      assert.equal(conditions.hazardSetting, "Hazard_Zombies");
      assert.equal(conditions.hazardSettingEnabled, true);
      assert.equal(conditions.minAscent, 0);
      assert.equal(conditions.masterClientSpawnOnly, true);
      assert.equal(conditions.serializedEnabled, true);
      total++;
    }
    assert.equal(map.audit.duplicatePositions, map.markers.length - new Set(map.markers.map(marker => marker.pos.join(","))).size);
  }
  assert.equal(roots, 104);
  assert.equal(total, 5062, "complete source survey, including every selected native spawner");
  assert.equal(Math.min(...counts), 39);
  assert.equal(Math.max(...counts), 96);
});

test("representative current public chunks retain exact hazard candidates after both pinned map rebindings", async () => {
  const survey = await readJson(`../../data/maps/hazards.${build}.json`);
  const verified = await readVerifiedMapBuild(build, { mapsDirectory: directory });
  const source = await readMapLootSource(directory, build);
  const withZombies = survey.maps.filter(map => map.markers.length > 0);
  const withoutZombies = survey.maps.find(map => map.markers.length === 0);
  const selected = new Map([withZombies[0], withZombies.at(-1), withoutZombies].map(map => [map.mapPackId, map]));
  for (const map of selected.values()) {
    const manifest = await readVerifiedMapManifest(verified, map.mapPackId);
    const output = await publicMapLootChunk(source, manifest), published = JSON.parse(output.body);
    assert.equal(output.path, `loot/${build}/${map.mapPackId}.json`);
    assert.equal(output.sha256, sha(output.body));
    assert.equal(published.maps.length, 1);
    assert.equal(published.maps[0].mapPackId, map.mapPackId);
    assert.deepEqual(published.maps[0].markers.filter(marker => marker.type === zombieType), map.markers);
    assert.ok(published.maps[0].markers.some(marker => marker.type === "animal-capybara"), "existing default capybaras remain present");
    assert.ok(published.source.hazardCoverage);
    assert.equal(published.maps[0].audit, undefined, "offline audit summaries are not repeated in public payloads");
  }
});

test("the 3.2 survey is bound to its own exporters, scenes, and 107 native Roots layers", async () => {
  const survey = await readJson("../../data/maps/hazards.27441198.json");
  const receipt = await readJson("../../data/maps/game-build.27441198.json");
  const routes = await readJson("../../data/maps/ascent.27441198.json");
  const source = survey.source;
  assert.equal(survey.gameBuildId, "27441198");
  assert.equal(source.exporterSha256, sha(await readFile(new URL("../offline-maps/export_zombie_hazards.py", import.meta.url))));
  assert.equal(source.nativeSurveySha256, sha(await readFile(new URL("../offline-maps/export_native_hazards.py", import.meta.url))));
  assert.equal(source.assemblySha256, receipt.sourceGameAssemblySha256);
  assert.equal(source.resourcesSha256, receipt.sceneOrder.assetSha256);
  assert.equal(survey.maps.length, 208);
  const entries = new Map(receipt.maps.map(row => [row.mapSlot, row]));
  let roots = 0, total = 0;
  for (const map of survey.maps) {
    const current = entries.get(map.mapSlot);
    assert.equal(current.sceneName, map.sceneName);
    assert.equal(current.mapPackId, map.mapPackId);
    assert.equal(current.sceneSha256, map.sourceSceneSha256);
    entries.delete(map.mapSlot);
    const second = routes.stages.find(row => row.slot===map.mapSlot && row.stage===1);
    assert.equal(second.sceneSha256, current.sceneSha256);
    const layer = map.layers.find(layer => layer.segment===1);
    const selected = second.kind===2;
    assert.equal(selected, layer.id==="segment-01-roots");
    assert.equal(selected, map.audit.selectedRoots);
    assert.equal(selected, map.markers.length > 0);
    assert.equal(map.audit.serializedSpawners, map.markers.length + map.audit.ignoredInactiveOrUnselected);
    if (selected) roots++;
    for (const marker of map.markers) {
      assert.equal(marker.type,zombieType);
      assert.equal(marker.layerId,layer.id);
      assert.equal(marker.source.geometrySha256,layer.geometrySha256);
      assert.equal(marker.source.sceneSha256,current.sceneSha256);
      assert.equal(marker.warningRadius,20);
      assert.equal(marker.source.conditions.requiresLineOfSight,true);
      assert.equal(marker.placement,"randomized-candidate");
      total++;
    }
  }
  assert.equal(entries.size,0);
  assert.equal(roots,107);
  assert.equal(total,5127);
});
