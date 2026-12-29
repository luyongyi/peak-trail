import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { access, chmod, copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { promisify } from "node:util";
import { HOME_ART_FILES } from "../../web/src/home-art.js";
import { computeMapPackId } from "../lib/map-pack-identity.mjs";

const execFileAsync = promisify(execFile);
const testDirectory = dirname(fileURLToPath(import.meta.url));
const platformSource = resolve(testDirectory, "..", "..");

test("stage enriches exact-pack sidecars, deduplicates enclosures, allowlists assets and preserves output on failed preflight", async (t) => {
  const repository = await mkdtemp(resolve(tmpdir(), "peaktrail-stage-"));
  t.after(() => rm(repository, { recursive: true, force: true }));
  const platform = resolve(repository, "PeakTrailPlatform");
  const tools = resolve(platform, "tools");
  const assets = resolve(repository, "separate-assets");
  const packId = `sha256-${"a".repeat(64)}`;
  const pack = resolve(assets, "maps", "packs", packId);
  const secondPackId = `sha256-${"d".repeat(64)}`;
  const secondPack = resolve(assets, "maps", "packs", secondPackId);
  const enclosures = resolve(assets, "maps", "enclosures");
  const gameAssets = resolve(assets, "game-assets");
  const itemEventAssets = resolve(platform, "data", "item-event-assets");
  const avatarAssets = resolve(platform, "data", "avatar-assets");
  const schemas = [
    "daily-map.schema.json", "map-catalog.schema.json", "map-pack.schema.json",
    "peaktrace-manifest.schema.json", "peaktrace-stream.schema.json", "peaktrace-history.schema.json",
    "peaktrace-route.schema.json",
    "peaktrace-world.schema.json",
    "peaktrace-status.schema.json",
  ];

  await Promise.all([
    mkdir(resolve(tools, "lib"), { recursive: true }),
    mkdir(resolve(platform, "web", "src"), { recursive: true }),
    mkdir(resolve(platform, "vendor"), { recursive: true }),
    mkdir(resolve(platform, "data", "daily"), { recursive: true }),
    mkdir(resolve(platform, "data", "home-art"), { recursive: true }),
    mkdir(resolve(platform, "data", "maps"), { recursive: true }),
    mkdir(resolve(platform, "data", "recorder"), { recursive: true }),
    mkdir(resolve(platform, "data", "memories"), { recursive: true }),
    mkdir(resolve(platform, "schema"), { recursive: true }),
    mkdir(resolve(platform, "server"), { recursive: true }),
    mkdir(pack, { recursive: true }),
    mkdir(secondPack, { recursive: true }),
    mkdir(resolve(enclosures, "private"), { recursive: true }),
    mkdir(resolve(gameAssets, "123", "icons"), { recursive: true }),
    mkdir(resolve(itemEventAssets, "123"), { recursive: true }),
    mkdir(resolve(avatarAssets, "456"), { recursive: true }),
    mkdir(resolve(assets, "home-art"), { recursive: true }),
    mkdir(resolve(repository, "local", "recordings"), { recursive: true }),
  ]);
  await Promise.all([
    copyFile(resolve(platformSource, "tools", "stage-site.mjs"), resolve(tools, "stage-site.mjs")),
    copyFile(resolve(platformSource, "server", "map-alignment.mjs"), resolve(platform, "server", "map-alignment.mjs")),
    copyFile(resolve(platformSource, "tools", "lib", "ascent-assets.mjs"), resolve(tools, "lib", "ascent-assets.mjs")),
    copyFile(resolve(platformSource, "web", "src", "platform-lite.js"), resolve(platform, "web", "src", "platform-lite.js")),
    copyFile(resolve(platformSource, "tools", "lib", "game-assets.mjs"), resolve(tools, "lib", "game-assets.mjs")),
    copyFile(resolve(platformSource, "tools", "lib", "player-visualization.mjs"), resolve(tools, "lib", "player-visualization.mjs")),
    copyFile(resolve(platformSource, "tools", "lib", "local-paths.mjs"), resolve(tools, "lib", "local-paths.mjs")),
    copyFile(resolve(platformSource, "tools", "lib", "recorder-release.mjs"), resolve(tools, "lib", "recorder-release.mjs")),
    copyFile(resolve(platformSource, "tools", "lib", "memories-release.mjs"), resolve(tools, "lib", "memories-release.mjs")),
    copyFile(resolve(platformSource, "tools", "lib", "site-release.mjs"), resolve(tools, "lib", "site-release.mjs")),
    copyFile(resolve(platformSource, "tools", "lib", "packet-replay-release.mjs"), resolve(tools, "lib", "packet-replay-release.mjs")),
    copyFile(resolve(platformSource, "tools", "lib", "public-asset-pool.mjs"), resolve(tools, "lib", "public-asset-pool.mjs")),
    copyFile(resolve(platformSource, "tools", "lib", "map-loot-source.mjs"), resolve(tools, "lib", "map-loot-source.mjs")),
    copyFile(resolve(platformSource, "tools", "lib", "verified-map-input.mjs"), resolve(tools, "lib", "verified-map-input.mjs")),
    copyFile(resolve(platformSource, "tools", "lib", "map-pack-identity.mjs"), resolve(tools, "lib", "map-pack-identity.mjs")),
    copyFile(resolve(platformSource, "web", "src", "map-fog.js"), resolve(platform, "web", "src", "map-fog.js")),
    copyFile(resolve(platformSource, "web", "src", "map-water.js"), resolve(platform, "web", "src", "map-water.js")),
    copyFile(resolve(platformSource, "web", "src", "map-enclosures.js"), resolve(platform, "web", "src", "map-enclosures.js")),
    copyFile(resolve(platformSource, "web", "src", "map-peak.js"), resolve(platform, "web", "src", "map-peak.js")),
    copyFile(resolve(platformSource, "web", "src", "map-loot.js"), resolve(platform, "web", "src", "map-loot.js")),
    copyFile(resolve(platformSource, "web", "src", "home-art.js"), resolve(platform, "web", "src", "home-art.js")),
    ...["i18n.js", "game-text.js", "i18n-dom.js", "ui-text.js"].map(name => copyFile(resolve(platformSource, "web", "src", name), resolve(platform, "web", "src", name))),
    writeFile(resolve(platform, "web", "index.html"), '<!doctype html><a href="./downloads/recorder/0.7.1/PeakTrailRecorder.dll" download>Download</a>'),
    writeFile(resolve(platform, "web", "mods.html"), '<!doctype html><a href="./downloads/recorder/0.7.1/PeakTrailRecorder.dll" download="PeakTrailRecorder.dll">Live MOD</a>'),
    writeFile(resolve(platform, "web", "mods.css"), ".mods-page{}"),
    writeFile(resolve(platform, "web", "guide.html"), '<!doctype html><title>Legacy install guide</title><a href="downloads/recorder/old/PeakTrailRecorder.dll">Old recorder</a>'),
    writeFile(resolve(platform, "web", "routes.html"), '<!doctype html><title>Legacy routes</title><script>oldCollector()</script>'),
    writeFile(resolve(platform, "web", "styles.css"), "body{}"),
    writeFile(resolve(platform, "web", "home.css"), ".home-page{}"),
    writeFile(resolve(platform, "web", "src", "app.js"), "export {};"),
    writeFile(resolve(platform, "vendor", "notice.txt"), "fixture"),
    writeFile(resolve(platform, "data", "daily", "current.json"), "{}"),
    writeFile(resolve(repository, "local", "recordings", "private-session.ndjson"), "private trail"),
  ]);
  const bundledHomeArt = new Set(['peak-v1.png', 'nadir-v1.png']);
  await Promise.all(HOME_ART_FILES.map(file => writeFile(resolve(
    bundledHomeArt.has(file) ? resolve(platform, 'data', 'home-art') : resolve(assets, 'home-art'), file,
  ), 'illustration fixture')));
  const retiredHomeArt = ['shore', 'roots', 'tropics', 'alpine', 'mesa', 'volcano', 'swamp', 'kiln', 'temple']
    .flatMap(name => [1, 2].map(version => `${name}-v${version}.png`));
  await Promise.all(retiredHomeArt.map(file => writeFile(resolve(assets, 'home-art', file), 'retired illustration')));
  await writeFile(resolve(assets, 'home-art', 'private-session.ndjson'), 'not public');
  await Promise.all(schemas.map((name) => writeFile(resolve(platform, "schema", name), "{}")));

  const texture = Buffer.from("texture");
  const height = Buffer.alloc(16);
  const geometry = Buffer.from("geometry");
  const geometryJson = Buffer.from('{"vertices":[1,2,3],"kind":"immutable map geometry"}');
  const item = Buffer.from("item icon");
  const modelJson = Buffer.from('{"vertices":[4,5,6],"kind":"immutable game model"}');
  const manifest = {
    identityVersion: 3,
    mapPackId: packId,
    gameBuildId: "123",
    sceneName: "Level_0",
    mapSlot: 0,
    source: { sceneSha256: "b".repeat(64) },
    layers: [[0, "Shore"], [3, "Volcano"], [4, "Volcano"]].map(([segment, biome]) => ({
      id: `layer-${segment}`,
      segment,
      biome,
      texture: "shore.png",
      height: "shore.height.f32",
      geometry: segment === 0 ? "shore.geometry.json" : "shore.glb.gz",
    })),
  };
  const manifestBytes = JSON.stringify(manifest);
  const lootEvidence = { schemaVersion: 1, gameBuildId: "123", source: { kind: "canonical-map-geometry-survey", itemCoverage: "Audited reference points", privatePath: "must not publish" },
    types: [{ id: "chest-small", category: "chest", name: "小型行李箱" }],
    maps: [{ mapPackId: packId, sceneName: manifest.sceneName, mapSlot: manifest.mapSlot, sourceSceneSha256: manifest.source.sceneSha256,
      markers: [{ id: "crate-1", type: "chest-small", category: "chest", name: "小型行李箱", pos: [1, 2, 3], segment: 0,
        layerId: "layer-0", placement: "randomized-candidate" }] }] };
  const lootPath = resolve(platform, "data", "maps", "loot.123.json");
  const secondManifest = { ...manifest, mapPackId: secondPackId, sceneName: 'Level_1', mapSlot: 1,
    source: { sceneSha256: 'c'.repeat(64) } };
  const secondManifestBytes = JSON.stringify(secondManifest);
  lootEvidence.maps.push({ ...lootEvidence.maps[0], mapPackId: secondPackId, sceneName: secondManifest.sceneName,
    mapSlot: secondManifest.mapSlot, sourceSceneSha256: secondManifest.source.sceneSha256,
    markers: [{ ...lootEvidence.maps[0].markers[0], id: "crate-2", pos: [4, 5, 6] }] });
  await writeFile(lootPath, JSON.stringify(lootEvidence));
  const route = {
    authority: "serialized-map-handler",
    branch: "volcano-kiln",
    segments: [
      { index: 0, biome: "Shore", biomeId: 0, name: "Beach_Segment" },
      { index: 3, biome: "Volcano", biomeId: 3, name: "Caldera_Segment", displayName: "火山" },
      { index: 4, biome: "Volcano", biomeId: 3, name: "Volcano_Segment", displayName: "熔炉" },
    ],
  };
  const evidence = {
    schemaVersion: 1,
    gameBuildId: "123",
    maps: [manifest, secondManifest].map(value => ({ mapPackId: value.mapPackId,
      sceneName: value.sceneName, mapSlot: value.mapSlot, sourceSceneSha256: value.source.sceneSha256, route })),
  };
  evidence.privatePath = "must not publish";
  evidence.maps.push({ mapPackId: `sha256-${'e'.repeat(64)}`, sceneName: 'Unserved', privateRecordings: ['must not publish'] });
  const evidencePath = resolve(platform, "data", "maps", "routes.123.json");
  const alignment = { version: 1, coordinateSpace: 'unity-world-cm', landmarks: [
    { key: 'segment-root:0', kind: 'segment-root', stageIndex: 0, name: 'Beach_Segment', positionCm: [0,0,0], rotation: [0,0,0,1], scale: [1,1,1] },
    { key: 'progress-point:3', kind: 'progress-point', stageIndex: 3, name: 'Caldera Gate', positionCm: [1000,1000,1000] },
    { key: 'progress-point:peak', kind: 'progress-point', name: 'Peak Gate', positionCm: [0,1000,2000] },
  ] };
  const landmarkEvidence = { schemaVersion: 1, gameBuildId: '123', authority: 'serialized-map-landmarks',
    sourceGameAssemblyMvid: 'a'.repeat(32), sourceGameAssemblySha256: 'f'.repeat(64), privatePath: 'must not publish',
    maps: [manifest,secondManifest].map(value => ({ sceneName: value.sceneName, mapPackId: value.mapPackId,
      sourceSceneSha256: value.source.sceneSha256, alignment, expectedLegacyLayoutKey: '9'.repeat(64), legacyRootTransformPolicy: 'static-no-runtime-trs-writes',
      privateRecordings: ['must not publish'] })) };
  landmarkEvidence.maps.push({ mapPackId: `sha256-${'e'.repeat(64)}`, sceneName: 'Unserved', privateRecordings: ['must not publish'] });
  const landmarkPath = resolve(platform,'data','maps','landmarks.123.json');
  const fogEvidence = { schemaVersion: 1, gameBuildId: '123', authority: 'serialized-map-baseline', maps: [{
    mapPackId: packId, sceneName: manifest.sceneName, mapSlot: manifest.mapSlot,
    sourceSceneSha256: manifest.source.sceneSha256, volumes: [],
  }] };
  const fogPath = resolve(platform, 'data', 'maps', 'fog.123.json');
  const waterSurface = {
    objectId: 'map-water:fixture:1', kind: 'ocean', segment: 0,
    source: 'serialized-global-water-renderer', sourceRendererPathId: 1,
    corners: [[-2500, -1, -2500], [2500, -1, -2500], [2500, -1, 2500], [-2500, -1, 2500]],
    material: { name: 'FixtureWater', shader: 'GD/Water-GD', asset: 'fixture.assets', pathId: 1,
      colorProperty: '_WaterColorPrimary', storedColor: [0.2, 0.5, 0.6, 0], linearColor: [0.03, 0.21, 0.32] },
  };
  const waterEvidence = { schemaVersion: 1, gameBuildId: '123', authority: 'serialized-map-baseline', maps: [{
    mapPackId: packId, sceneName: manifest.sceneName, mapSlot: manifest.mapSlot,
    sourceSceneSha256: manifest.source.sceneSha256, surfaces: [waterSurface],
  }] };
  const waterPath = resolve(platform, 'data', 'maps', 'water.123.json');
  const enclosureBytes = Buffer.from('content-addressed enclosure staging fixture');
  const enclosureHash = sha256(enclosureBytes);
  const enclosureFilename = `${enclosureHash}.glb.gz`;
  const enclosureFile = resolve(enclosures, enclosureFilename);
  const enclosure = {
    objectId: 'map-enclosure:fixture:1', segment: 4, sourceRootPathId: 1, sourceRootName: 'Fixture enclosure',
    geometry: enclosureFilename, geometrySha256: enclosureHash, geometryFormat: 'glb-instanced-v1+gzip',
    meshBounds: { min: [-10, 20, -10], max: [10, 50, 10] },
    interiorReference: [0, 30, 0], interiorReferenceSource: 'source-model-axis',
  };
  const enclosureEvidence = { schemaVersion: 1, gameBuildId: '123', authority: 'serialized-map-enclosure',
    maps: [manifest, secondManifest].map(value => ({ mapPackId: value.mapPackId, sceneName: value.sceneName,
      mapSlot: value.mapSlot, sourceSceneSha256: value.source.sceneSha256, enclosures: [enclosure] })) };
  const enclosureEvidencePath = resolve(platform, 'data', 'maps', 'enclosures.123.json');
  const buildCatalog = {
    schemaVersion: 1,
    gameBuildId: "123",
    items: [{ itemId: 1, icon: "icons/item.png", model: "item-model.json" }],
    assets: [{ path: "icons/item.png", bytes: item.length, sha256: sha256(item) },
      { path: "item-model.json", bytes: modelJson.length, sha256: sha256(modelJson) }],
  };
  const avatarIndex = { schemaVersion: 1, builds: [{ gameBuildId: "456", catalog: "456/catalog.json" }] };
  const avatarModel = Buffer.from(JSON.stringify({ parts: [{ groups: [{ material: { texture: "face.png" } }] }] }));
  const avatarCatalog = { schemaVersion: 1, gameBuildId: "456", items: [], customization: { avatar: { model: "avatar.json" } },
    assets: [{ path: "avatar.json", bytes: avatarModel.length, sha256: sha256(avatarModel) },
      { path: "face.png", bytes: item.length, sha256: sha256(item) }] };
  await Promise.all([
    writeFile(resolve(platform, "data", "maps", "catalog.json"), JSON.stringify({
      schemaVersion: 1,
      mapPacks: [packId, secondPackId].map(value => ({ mapPackId: value, path: `./packs/${value}/map-pack.json` })),
    })),
    writeFile(resolve(pack, "map-pack.json"), manifestBytes),
    writeFile(resolve(secondPack, "map-pack.json"), secondManifestBytes),
    writeFile(evidencePath, JSON.stringify(evidence)),
    writeFile(landmarkPath, JSON.stringify(landmarkEvidence)),
    writeFile(fogPath, JSON.stringify(fogEvidence)),
    writeFile(waterPath, JSON.stringify(waterEvidence)),
    writeFile(enclosureEvidencePath, JSON.stringify(enclosureEvidence)),
    writeFile(enclosureFile, enclosureBytes),
    writeFile(resolve(enclosures, 'unused.glb.gz'), 'unreferenced geometry must not publish'),
    writeFile(resolve(enclosures, 'private-session.ndjson'), 'private trail must not publish'),
    writeFile(resolve(enclosures, 'private', 'secret.txt'), 'private nested file must not publish'),
    writeFile(resolve(pack, "shore.png"), texture),
    writeFile(resolve(pack, "shore.height.f32"), height),
    writeFile(resolve(pack, "shore.glb.gz"), geometry),
    writeFile(resolve(pack, "shore.geometry.json"), geometryJson),
    writeFile(resolve(secondPack, "shore.png"), texture),
    writeFile(resolve(secondPack, "shore.height.f32"), height),
    writeFile(resolve(secondPack, "shore.glb.gz"), geometry),
    writeFile(resolve(secondPack, "shore.geometry.json"), geometryJson),
    writeFile(resolve(pack, "private-session.ndjson"), "must not publish"),
    writeFile(resolve(gameAssets, "catalog.json"), JSON.stringify({
      schemaVersion: 1,
      builds: [{ gameBuildId: "123", catalog: "123/catalog.json" }],
    })),
    writeFile(resolve(gameAssets, "123", "catalog.json"), JSON.stringify(buildCatalog)),
    writeFile(resolve(gameAssets, "123", "icons", "item.png"), item),
    writeFile(resolve(gameAssets, "123", "item-model.json"), modelJson),
    writeFile(resolve(itemEventAssets, "catalog.json"), JSON.stringify({ schemaVersion: 1,
      builds: [{ gameBuildId: "123", catalog: "123/catalog.json" }] })),
    writeFile(resolve(itemEventAssets, "123", "catalog.json"), JSON.stringify({ schemaVersion: 1, gameBuildId: "123",
      items: [], worldObjects: [{ prefabName: "ClimbingSpikeHammered", model: "spawn.json" }],
      assets: [{ path: "spawn.json", bytes: modelJson.length, sha256: sha256(modelJson) }] })),
    writeFile(resolve(itemEventAssets, "123", "spawn.json"), modelJson),
    writeFile(resolve(itemEventAssets, "123", "private-session.ndjson"), "must not publish"),
    writeFile(resolve(avatarAssets, "catalog.json"), JSON.stringify(avatarIndex)),
    writeFile(resolve(avatarAssets, "456", "catalog.json"), JSON.stringify(avatarCatalog)),
    writeFile(resolve(avatarAssets, "456", "avatar.json"), avatarModel),
    writeFile(resolve(avatarAssets, "456", "face.png"), item),
    writeFile(resolve(avatarAssets, "456", "private-save.json"), "must not publish"),
  ]);

  const recorderBytes = Buffer.from("MZ pinned recorder fixture");
  const recorderPath = resolve(repository, "local", "PeakTrailRecorder.dll");
  const recorderRelease = { schemaVersion: 1, version: "0.7.1", filename: "PeakTrailRecorder.dll",
    sourceRevision: "e".repeat(40), size: recorderBytes.length, sha256: sha256(recorderBytes),
    artifactUrl: "https://github.com/luyongyi/peak-trail/releases/download/recorder-v0.7.1/PeakTrailRecorder.dll",
    downloadPath: "downloads/recorder/0.7.1/PeakTrailRecorder.dll" };
  await writeFile(recorderPath, recorderBytes);
  await writeFile(resolve(repository, "local", "Assembly-CSharp.dll"), "game assembly must not publish");
  await writeFile(resolve(repository, "local", "PeakTrailRecorder.cfg"), "private configuration must not publish");
  await writeFile(resolve(platform, "data", "recorder", "release.json"), JSON.stringify(recorderRelease));
  const options = { env: { ...process.env, PEAK_TRAIL_ASSET_ROOT: assets, PEAK_TRAIL_DOWNLOAD_PRODUCT: "recorder", PEAK_TRAIL_RECORDER_DLL: recorderPath } };
  await execFileAsync(process.execPath, [resolve(tools, "stage-site.mjs")], options);
  const staged = resolve(platform, "site-dist");
  assert.deepEqual(await readFile(resolve(staged, "data/game-assets/item-events/123/spawn.json")), modelJson);
  assert.deepEqual((await readdir(resolve(staged, "data/game-assets/item-events/123"))).sort(), ["catalog.json", "spawn.json"]);
  const mergedAssetIndex = JSON.parse(await readFile(resolve(staged, "data/game-assets/catalog.json"), "utf8"));
  assert.deepEqual(mergedAssetIndex.builds.map(build => build.gameBuildId), ["123", "456"]);
  assert.deepEqual(await readFile(resolve(staged, "data/game-assets/123/icons/item.png")), item);
  assert.deepEqual(await readFile(resolve(staged, "data/game-assets/456/avatar.json")), avatarModel);
  assert.deepEqual((await readdir(resolve(staged, "data/game-assets/456"))).sort(), ["avatar.json", "catalog.json", "face.png"]);
  const publicLootSource = { kind: "canonical-map-geometry-survey", itemCoverage: "Audited reference points" };
  const stagedLootIndex = JSON.parse(await readFile(resolve(staged, "data", "maps", "loot.123.json"), "utf8"));
  assert.deepEqual(stagedLootIndex, { schemaVersion: 1, kind: "map-loot-index", gameBuildId: "123", source: publicLootSource,
    maps: lootEvidence.maps.map(({ mapPackId, sceneName, mapSlot, sourceSceneSha256 }) => ({ mapPackId, sceneName, mapSlot, sourceSceneSha256,
      path: `loot/123/${mapPackId}.json` })) });
  assert.ok(Buffer.byteLength(JSON.stringify(stagedLootIndex)) < 4096, "the build index never contains all map markers");
  assert.deepEqual((await readdir(resolve(staged, "data", "maps", "loot", "123"))).sort(), [packId, secondPackId].map(id => `${id}.json`).sort());
  for (const entry of lootEvidence.maps) {
    const survey = JSON.parse(await readFile(resolve(staged, "data", "maps", "loot", "123", `${entry.mapPackId}.json`), "utf8"));
    assert.deepEqual(survey, { schemaVersion: 1, gameBuildId: "123", types: lootEvidence.types, source: publicLootSource, maps: [entry] });
  }
  await writeFile(resolve(staged, "preflight-marker.txt"), "keep on failure");
  const mapCatalogPath = resolve(platform, "data/maps/catalog.json");
  const mapCatalog = JSON.parse(await readFile(mapCatalogPath, "utf8"));
  await writeFile(mapCatalogPath, JSON.stringify({ ...mapCatalog, activeGameBuildId: "999" }));
  await assert.rejects(execFileAsync(process.execPath, [resolve(tools, "stage-site.mjs")], options), /Missing character assets for active game build: 999/);
  assert.equal(await readFile(resolve(staged, "preflight-marker.txt"), "utf8"), "keep on failure");
  await writeFile(mapCatalogPath, JSON.stringify({ ...mapCatalog, activeGameBuildId: "456" }));
  await execFileAsync(process.execPath, [resolve(tools, "stage-site.mjs")], options);
  await writeFile(resolve(staged, "preflight-marker.txt"), "keep on failure");
  await writeFile(mapCatalogPath, JSON.stringify(mapCatalog));
  await mkdir(resolve(avatarAssets, "123"));
  await writeFile(resolve(avatarAssets, "123", "catalog.json"), JSON.stringify({ ...avatarCatalog, gameBuildId: "123" }));
  await writeFile(resolve(avatarAssets, "123", "avatar.json"), avatarModel);
  await writeFile(resolve(avatarAssets, "123", "face.png"), item);
  await writeFile(resolve(avatarAssets, "catalog.json"), JSON.stringify({ schemaVersion: 1,
    builds: [...avatarIndex.builds, { gameBuildId: "123", catalog: "123/catalog.json" }] }));
  await assert.rejects(execFileAsync(process.execPath, [resolve(tools, "stage-site.mjs")], options), /Conflicting game-assets build: 123/);
  assert.equal(await readFile(resolve(staged, "preflight-marker.txt"), "utf8"), "keep on failure");
  await writeFile(resolve(avatarAssets, "catalog.json"), JSON.stringify(avatarIndex));
  await writeFile(resolve(itemEventAssets, "123", "spawn.json"), Buffer.alloc(modelJson.length));
  await assert.rejects(execFileAsync(process.execPath, [resolve(tools, "stage-site.mjs")], options), /Game asset hash mismatch: spawn.json/);
  assert.equal(await readFile(resolve(staged, "preflight-marker.txt"), "utf8"), "keep on failure");
  await writeFile(resolve(itemEventAssets, "123", "spawn.json"), modelJson);
  const invalidLoot = structuredClone(lootEvidence); invalidLoot.maps[0].sourceSceneSha256 = "0".repeat(64);
  await writeFile(lootPath, JSON.stringify(invalidLoot));
  await assert.rejects(execFileAsync(process.execPath, [resolve(tools, "stage-site.mjs")], options), /Map supply survey does not match/);
  assert.equal(await readFile(resolve(staged, "preflight-marker.txt"), "utf8"), "keep on failure");
  await writeFile(lootPath, JSON.stringify(lootEvidence));
  // The canonical build file can exceed the browser's per-response budget.
  // Unknown top-level evidence is omitted from both the tiny index and chunks.
  await writeFile(lootPath, JSON.stringify({ ...lootEvidence, privatePadding: "x".repeat(24 * 1024 * 1024) }));
  await execFileAsync(process.execPath, [resolve(tools, "stage-site.mjs")], options);
  assert.deepEqual(JSON.parse(await readFile(resolve(staged, "data", "maps", "loot.123.json"), "utf8")), stagedLootIndex);
  assert.ok((await stat(resolve(staged, "data", "maps", "loot", "123", `${packId}.json`))).size < 4096);
  await writeFile(resolve(staged, "preflight-marker.txt"), "keep on failure");
  const oversizedMap = structuredClone(lootEvidence);
  oversizedMap.maps[0].markers[0].source = { evidence: "x".repeat(24 * 1024 * 1024) };
  await writeFile(lootPath, JSON.stringify(oversizedMap));
  await assert.rejects(execFileAsync(process.execPath, [resolve(tools, "stage-site.mjs")], options), /Map supply map payload exceeds size limit/);
  assert.equal(await readFile(resolve(staged, "preflight-marker.txt"), "utf8"), "keep on failure");
  await truncate(lootPath, 96 * 1024 * 1024 + 1);
  await assert.rejects(execFileAsync(process.execPath, [resolve(tools, "stage-site.mjs")], options), /Map supply survey exceeds size limit/);
  assert.equal(await readFile(resolve(staged, "preflight-marker.txt"), "utf8"), "keep on failure");
  await writeFile(lootPath, JSON.stringify(lootEvidence));
  for (const name of ["guide.html", "routes.html"]) {
    const page = await readFile(resolve(staged, name), "utf8");
    assert.match(page, /旧足迹入口暂时下线/);
    assert.match(page, /<a href="\.\/">返回首页<\/a>/);
    assert.match(page, /回忆录 Mod/);
    assert.doesNotMatch(page, /<form|PeakTrailRecorder|oldCollector|Legacy install guide|Legacy routes/);
    assert.equal((page.match(/<script/g) || []).length, 1);
    assert.match(page, /import \{ initLanguageControls \} from '\.\/src\/i18n-dom\.js'/);
    assert.match(page, /data-language-toggle/);
  }
  assert.deepEqual(await readFile(resolve(staged, recorderRelease.downloadPath)), recorderBytes);
  assert.deepEqual(JSON.parse(await readFile(resolve(staged, "data", "recorder", "release.json"), "utf8")), recorderRelease);
  assert.deepEqual(await readdir(resolve(staged, "downloads", "recorder", "0.7.1")), ["PeakTrailRecorder.dll"]);
  assert.deepEqual((await readdir(resolve(staged, 'data', 'home-art'))).sort(), [...HOME_ART_FILES].sort(), 'publish every illustration, and no neighboring private files');
  for (const file of retiredHomeArt) await assert.rejects(access(resolve(staged, 'data', 'home-art', file)), { code: 'ENOENT' }, 'do not publish retired illustration versions');
  const stagedManifestPath = resolve(staged, "data", "maps", "packs", packId, "map-pack.json");
  const stagedManifestBytes = await readFile(stagedManifestPath, "utf8");
  const stagedManifest = JSON.parse(stagedManifestBytes);
  assert.deepEqual(stagedManifest.route, route);
  const stagedRoutes = JSON.parse(await readFile(resolve(staged,'data','maps','routes.123.json'),'utf8'));
  const stagedLandmarks = JSON.parse(await readFile(resolve(staged,'data','maps','landmarks.123.json'),'utf8'));
  assert.equal(stagedRoutes.maps.length,2); assert.equal(stagedLandmarks.maps.length,2);
  assert.equal(stagedRoutes.privatePath,undefined); assert.equal(stagedLandmarks.privatePath,undefined);
  assert.ok(stagedLandmarks.maps.every(value=>value.privateRecordings===undefined));
  assert.deepEqual(stagedLandmarks.maps[0].alignment.landmarks.map(value=>value.key),['progress-point:3','progress-point:peak','segment-root:0']);
  assert.equal(stagedLandmarks.maps[0].sourceSceneSha256,manifest.source.sceneSha256);
  assert.equal(stagedLandmarks.maps[0].expectedLegacyLayoutKey,'9'.repeat(64));
  assert.equal(stagedLandmarks.sourceGameAssemblyMvid,'a'.repeat(32));
  assert.deepEqual(stagedManifest.mapFog.volumes, []);
  assert.equal(stagedManifest.mapFog.authority, 'serialized-map-baseline');
  assert.deepEqual(stagedManifest.mapWater.surfaces, [waterSurface]);
  assert.equal(stagedManifest.mapWater.authority, 'serialized-map-baseline');
  assert.equal(stagedManifest.mapWater.sourceSceneSha256, manifest.source.sceneSha256);
  assert.equal(stagedManifest.mapWater.mapPackId, packId);
  assert.deepEqual(stagedManifest.mapEnclosures.enclosures, [enclosure]);
  assert.equal(stagedManifest.mapEnclosures.authority, 'serialized-map-enclosure');
  assert.equal(stagedManifest.mapEnclosures.mapPackId, packId);
  assert.equal(stagedManifest.mapEnclosures.sourceSceneSha256, manifest.source.sceneSha256);
  assert.equal(stagedManifest.mapPackId, packId);
  assert.deepEqual(stagedManifest.layers, manifest.layers);
  assert.equal(await readFile(resolve(pack, "map-pack.json"), "utf8"), manifestBytes);
  assert.deepEqual(await readFile(resolve(staged, "data", "maps", "packs", packId, "shore.glb.gz")), geometry);
  assert.deepEqual(await readFile(resolve(staged, "data", "game-assets", "123", "icons", "item.png")), item);
  await assert.rejects(access(resolve(staged, "data", "maps", "packs", packId, "private-session.ndjson")));
  await assert.rejects(access(resolve(staged, "local", "recordings", "private-session.ndjson")));
  const stagedEnclosures = resolve(staged, 'data', 'maps', 'enclosures');
  assert.deepEqual(await readdir(stagedEnclosures), [enclosureFilename], 'only the referenced shared geometry is published, not neighboring private data');
  assert.deepEqual(await readFile(resolve(stagedEnclosures, enclosureFilename)), enclosureBytes);
  const stagedSecond = JSON.parse(await readFile(resolve(staged, 'data', 'maps', 'packs', secondPackId, 'map-pack.json'), 'utf8'));
  assert.deepEqual(stagedSecond.mapEnclosures.enclosures, [enclosure]);
  assert.equal(stagedSecond.mapEnclosures.mapPackId, secondPackId);
  assert.equal(stagedSecond.mapEnclosures.sourceSceneSha256, secondManifest.source.sceneSha256);
  assert.equal(stagedSecond.mapPackId, secondPackId);
  assert.deepEqual(stagedSecond.layers, secondManifest.layers);
  for (const id of [packId, secondPackId]) {
    await assert.rejects(access(resolve(staged, 'data', 'maps', 'packs', id, enclosureFilename)), 'shared geometry must not be duplicated inside each pack');
  }
  assert.equal(await readFile(resolve(secondPack, 'map-pack.json'), 'utf8'), secondManifestBytes);

  // Receiver-only server mode reuses bytes across map packs and releases,
  // while enriched JSON always gets its own independently writable inode.
  assert.notEqual((await stat(resolve(pack, 'shore.png'))).ino,
    (await stat(resolve(staged, 'data', 'maps', 'packs', packId, 'shore.png'))).ino, 'default local staging copies');
  const pool = resolve(repository, 'receiver-state', 'public-assets');
  const pooledOptions = { env: { ...options.env, PEAK_TRAIL_PUBLIC_ASSET_POOL: pool } };
  await assert.rejects(execFileAsync(process.execPath, [resolve(tools, 'stage-site.mjs')], pooledOptions), /only available for receiver server staging/);
  const serverArgs = [resolve(tools, 'stage-site.mjs'), '--profile', 'server'];
  // Production 3.2 packs are installed read-only. Copying their mode before
  // enriching the manifest used to break staging under the deployment user.
  const sourceManifest = resolve(pack, 'map-pack.json');
  await chmod(sourceManifest, 0o444);
  const firstPoolStage = await execFileAsync(process.execPath, serverArgs, pooledOptions);
  const firstManifest = resolve(staged, 'data', 'maps', 'packs', packId, 'map-pack.json');
  assert.equal((await stat(sourceManifest)).mode & 0o222, 0);
  assert.equal(await readFile(sourceManifest, 'utf8'), manifestBytes);
  assert.ok((await stat(firstManifest)).mode & 0o200);
  assert.notEqual((await stat(firstManifest)).ino, (await stat(sourceManifest)).ino);
  const firstPoolStats = JSON.parse(firstPoolStage.stdout.match(/Public asset pool: (.+)/)[1]);
  assert.ok(firstPoolStats.newBytes > 0); assert.ok(firstPoolStats.reusedBytes > 0);
  const priorRelease = resolve(platform, 'prior-release');
  await rename(staged, priorRelease);
  const updatedEvidence = structuredClone(evidence);
  updatedEvidence.maps[0].route.segments[0].displayName = 'New route metadata';
  await writeFile(evidencePath, JSON.stringify(updatedEvidence));
  const secondPoolStage = await execFileAsync(process.execPath, serverArgs, pooledOptions);
  const secondPoolStats = JSON.parse(secondPoolStage.stdout.match(/Public asset pool: (.+)/)[1]);
  assert.equal(secondPoolStats.newBytes, 0); assert.equal(secondPoolStats.uniqueCreatedBlobs, 0);
  assert.equal(secondPoolStats.linkedFiles, firstPoolStats.linkedFiles);
  for (const reference of ['shore.png', 'shore.height.f32', 'shore.glb.gz', 'shore.geometry.json']) {
    const old = await stat(resolve(priorRelease, 'data', 'maps', 'packs', packId, reference));
    for (const id of [packId, secondPackId]) assert.equal((await stat(resolve(staged, 'data', 'maps', 'packs', id, reference))).ino, old.ino);
  }
  for (const reference of [`data/home-art/${HOME_ART_FILES[0]}`, `data/maps/enclosures/${enclosureFilename}`, 'data/game-assets/123/icons/item.png',
    'data/game-assets/123/item-model.json', 'data/game-assets/item-events/123/spawn.json', recorderRelease.downloadPath])
    assert.equal((await stat(resolve(priorRelease, reference))).ino, (await stat(resolve(staged, reference))).ino);
  assert.deepEqual(await readFile(resolve(staged, recorderRelease.downloadPath)), recorderBytes);
  assert.deepEqual(await readFile(resolve(staged, 'data/game-assets/123/item-model.json')), modelJson);
  assert.deepEqual(await readFile(resolve(staged, `data/maps/packs/${packId}/shore.geometry.json`)), geometryJson);
  for (const reference of [`data/maps/packs/${packId}/map-pack.json`, 'data/game-assets/catalog.json', 'data/game-assets/123/catalog.json',
    'data/game-assets/item-events/catalog.json', 'data/game-assets/item-events/123/catalog.json', 'data/recorder/release.json'])
    assert.notEqual((await stat(resolve(priorRelease, reference))).ino, (await stat(resolve(staged, reference))).ino);
  const oldMetadataPath = resolve(priorRelease, 'data', 'maps', 'packs', packId, 'map-pack.json');
  assert.equal(JSON.parse(await readFile(oldMetadataPath, 'utf8')).route.segments[0].displayName, undefined);
  assert.equal(JSON.parse(await readFile(stagedManifestPath, 'utf8')).route.segments[0].displayName, 'New route metadata');
  await writeFile(stagedManifestPath, 'changed generated metadata');
  assert.deepEqual(JSON.parse(await readFile(oldMetadataPath, 'utf8')).route, route);
  assert.equal(await readFile(sourceManifest, 'utf8'), manifestBytes);
  assert.equal((await stat(sourceManifest)).mode & 0o222, 0);
  await chmod(sourceManifest, 0o644);
  await writeFile(evidencePath, JSON.stringify(evidence));
  await execFileAsync(process.execPath, [resolve(tools, 'stage-site.mjs')], options);

  const memoriesBytes = Buffer.from("MZ pinned memories staging fixture");
  const memoriesPath = resolve(repository, "local", "PeakReplayLab.dll");
  const memoriesRelease = { schemaVersion: 1, product: "peak-memories", version: "0.8.0", filename: "PeakReplayLab.dll",
    fileVersion: "0.8.0.0", informationalVersion: `0.8.0+${"f".repeat(40)}`, channel: "development", releaseStatus: "unreleased",
    sourceDirty: true, repositoryUrl: "https://github.com/luyongyi/peak-memories", size: memoriesBytes.length, sha256: sha256(memoriesBytes),
    downloadPath: "downloads/memories/0.8.0/PeakReplayLab.dll" };
  await writeFile(memoriesPath, memoriesBytes);
  await writeFile(resolve(repository, "local", "private.peakrun"), "private memoir");
  await writeFile(resolve(platform, "data", "memories", "release.json"), JSON.stringify({ ...memoriesRelease, privatePath: memoriesPath }));
  const memoriesOptions = { env: { ...options.env, PEAK_TRAIL_DOWNLOAD_PRODUCT: "memories", PEAK_TRAIL_MEMORIES_DLL: memoriesPath } };
  await writeFile(resolve(staged, "preflight-marker.txt"), "keep on failure");
  await assert.rejects(execFileAsync(process.execPath, [resolve(tools, "stage-site.mjs")], memoriesOptions), /unpublished development build/);
  assert.equal(await readFile(resolve(staged, "preflight-marker.txt"), "utf8"), "keep on failure");
  const previewArgs = [resolve(tools, "stage-site.mjs"), "--preview", "--memories-dll", memoriesPath];
  await assert.rejects(execFileAsync(process.execPath, [...previewArgs, "--profile", "server"], memoriesOptions), /Server staging cannot use --preview/);
  assert.equal(await readFile(resolve(staged, "preflight-marker.txt"), "utf8"), "keep on failure");
  await assert.rejects(execFileAsync(process.execPath, previewArgs, memoriesOptions), /no download link/);
  assert.equal(await readFile(resolve(staged, "preflight-marker.txt"), "utf8"), "keep on failure");
  await writeFile(resolve(platform, "web", "index.html"), `<!doctype html><a href="./${memoriesRelease.downloadPath}" download>Download</a>`);
  await assert.rejects(execFileAsync(process.execPath, [resolve(tools, "stage-site.mjs")], options), /does not match selected/);
  assert.equal(await readFile(resolve(staged, "preflight-marker.txt"), "utf8"), "keep on failure");
  assert.match((await execFileAsync(process.execPath, previewArgs, memoriesOptions)).stdout, /local preview.*not a public release/);
  assert.deepEqual(await readFile(resolve(staged, memoriesRelease.downloadPath)), memoriesBytes);
  assert.deepEqual(JSON.parse(await readFile(resolve(staged, "data", "memories", "release.json"), "utf8")), memoriesRelease);
  assert.deepEqual(await readdir(resolve(staged, "downloads", "memories", "0.8.0")), ["PeakReplayLab.dll"]);
  assert.deepEqual(await readFile(resolve(staged, recorderRelease.downloadPath)), recorderBytes);
  assert.deepEqual(JSON.parse(await readFile(resolve(staged, "data", "recorder", "release.json"), "utf8")), recorderRelease);
  assert.equal(await readFile(resolve(staged, "mods.html"), "utf8"), await readFile(resolve(platform, "web", "mods.html"), "utf8"));
  assert.equal(await readFile(resolve(staged, "mods.css"), "utf8"), ".mods-page{}");
  await assert.rejects(access(resolve(staged, "private.peakrun")), { code: "ENOENT" });
  await assert.rejects(access(resolve(staged, "Assembly-CSharp.dll")), { code: "ENOENT" });
  await writeFile(resolve(staged, "preflight-marker.txt"), "keep on failure");
  const wrongMemories = Buffer.from(memoriesBytes); wrongMemories[3] ^= 1;
  await writeFile(memoriesPath, wrongMemories);
  await assert.rejects(execFileAsync(process.execPath, previewArgs, memoriesOptions), /Memories DLL SHA-256 mismatch/);
  assert.equal(await readFile(resolve(staged, "preflight-marker.txt"), "utf8"), "keep on failure");
  assert.deepEqual(await readFile(resolve(staged, memoriesRelease.downloadPath)), memoriesBytes);
  await writeFile(memoriesPath, memoriesBytes);
  const invalidExtraRecorder = Buffer.from(recorderBytes); invalidExtraRecorder[3] ^= 1;
  await writeFile(recorderPath, invalidExtraRecorder);
  await assert.rejects(execFileAsync(process.execPath, previewArgs, memoriesOptions), /Recorder DLL SHA-256 mismatch/);
  assert.equal(await readFile(resolve(staged, "preflight-marker.txt"), "utf8"), "keep on failure");
  assert.deepEqual(await readFile(resolve(staged, recorderRelease.downloadPath)), recorderBytes);
  await writeFile(recorderPath, recorderBytes);
  await writeFile(resolve(platform, "web", "index.html"), `<!doctype html><a href="./${recorderRelease.downloadPath}" download>Download</a>`);
  await execFileAsync(process.execPath, [resolve(tools, "stage-site.mjs")], options);

  await writeFile(resolve(staged, "preflight-marker.txt"), "keep on failure");
  const wrongRecorder = Buffer.from(recorderBytes); wrongRecorder[3] ^= 1;
  await writeFile(recorderPath, wrongRecorder);
  await assert.rejects(execFileAsync(process.execPath, [resolve(tools, "stage-site.mjs")], options), /Recorder DLL SHA-256 mismatch/);
  assert.equal(await readFile(resolve(staged, "preflight-marker.txt"), "utf8"), "keep on failure");
  assert.deepEqual(await readFile(resolve(staged, recorderRelease.downloadPath)), recorderBytes);
  await writeFile(recorderPath, recorderBytes);
  for (const invalidate of [
    value => { value.maps.splice(0,1); },
    value => { value.maps.push(value.maps[0]); },
    value => { value.maps[0].sourceSceneSha256 = '0'.repeat(64); },
    value => { value.maps[0].sceneName = 'Level_2'; },
    value => { value.maps[0].alignment.landmarks[0].positionCm[0] = .5; },
    value => { value.maps[0].alignment.landmarks[0].scale = [0,1,1]; },
    value => { value.maps[0].alignment.landmarks[1].stageIndex = 2; value.maps[0].alignment.landmarks[1].key = 'progress-point:2'; },
    value => { value.maps[0].alignment.landmarks.forEach((landmark,index)=>{landmark.positionCm=[0,0,index*2000];}); },
    value => { delete value.sourceGameAssemblyMvid; },
  ]) {
    const invalid = structuredClone(landmarkEvidence); invalidate(invalid); await writeFile(landmarkPath,JSON.stringify(invalid));
    await assert.rejects(execFileAsync(process.execPath,[resolve(tools,'stage-site.mjs')],options), /landmark|layout|scale|coordinates/i);
    assert.equal(await readFile(resolve(staged,'preflight-marker.txt'),'utf8'),'keep on failure');
    assert.equal(await readFile(stagedManifestPath,'utf8'),stagedManifestBytes);
  }
  await writeFile(landmarkPath,JSON.stringify(landmarkEvidence));
  const missingRoute = structuredClone(evidence); missingRoute.maps.splice(0,1);
  await writeFile(evidencePath,JSON.stringify(missingRoute));
  await assert.rejects(execFileAsync(process.execPath,[resolve(tools,'stage-site.mjs')],options), /requires native route evidence/);
  assert.equal(await readFile(resolve(staged,'preflight-marker.txt'),'utf8'),'keep on failure');
  await writeFile(evidencePath,JSON.stringify(evidence));
  const invalidFog = structuredClone(fogEvidence);
  invalidFog.maps[0].sourceSceneSha256 = '0'.repeat(64);
  await writeFile(fogPath, JSON.stringify(invalidFog));
  await assert.rejects(execFileAsync(process.execPath, [resolve(tools, 'stage-site.mjs')], options), /Map fog evidence identity or field mismatch/);
  assert.equal(await readFile(resolve(staged, 'preflight-marker.txt'), 'utf8'), 'keep on failure');
  await writeFile(fogPath, JSON.stringify(fogEvidence));
  for (const invalidate of [
    value => { value.maps[0].sourceSceneSha256 = '0'.repeat(64); },
    value => { value.maps[0].surfaces[0].corners[0][1] = 2; },
    value => { value.maps[0].surfaces[0].segment = 4; },
  ]) {
    const invalidWater = structuredClone(waterEvidence);
    invalidate(invalidWater);
    await writeFile(waterPath, JSON.stringify(invalidWater));
    await assert.rejects(execFileAsync(process.execPath, [resolve(tools, 'stage-site.mjs')], options), /Map water evidence identity or plane mismatch/);
    assert.equal(await readFile(resolve(staged, 'preflight-marker.txt'), 'utf8'), 'keep on failure');
    assert.equal(await readFile(stagedManifestPath, 'utf8'), stagedManifestBytes);
    assert.equal(await readFile(resolve(pack, 'map-pack.json'), 'utf8'), manifestBytes);
  }
  await writeFile(waterPath, JSON.stringify(waterEvidence));
  async function assertEnclosureFailurePreservesSite(pattern) {
    await assert.rejects(execFileAsync(process.execPath, [resolve(tools, 'stage-site.mjs')], options), pattern);
    assert.equal(await readFile(resolve(staged, 'preflight-marker.txt'), 'utf8'), 'keep on failure');
    assert.equal(await readFile(stagedManifestPath, 'utf8'), stagedManifestBytes);
    assert.deepEqual(await readFile(resolve(stagedEnclosures, enclosureFilename)), enclosureBytes);
    assert.equal(await readFile(resolve(pack, 'map-pack.json'), 'utf8'), manifestBytes);
    assert.equal(await readFile(resolve(secondPack, 'map-pack.json'), 'utf8'), secondManifestBytes);
  }
  for (const invalidate of [
    value => { value.maps[0].sourceSceneSha256 = '0'.repeat(64); },
    value => { value.maps[0].sceneName = 'Level_2'; },
    value => { value.maps[0].mapSlot = 2; },
    value => { value.maps[0].enclosures[0].geometry = `../${enclosureFilename}`; },
    value => { value.maps[0].enclosures[0].geometry = `..\\${enclosureFilename}`; },
    value => { value.maps[0].enclosures[0].geometry = '../private-session.ndjson'; },
    value => { value.maps[0].enclosures[0].geometry = `https://example.invalid/${enclosureFilename}`; },
  ]) {
    const invalid = structuredClone(enclosureEvidence);
    invalidate(invalid);
    await writeFile(enclosureEvidencePath, JSON.stringify(invalid));
    await assertEnclosureFailurePreservesSite(/Map enclosure evidence identity or geometry mismatch/);
  }
  await writeFile(enclosureEvidencePath, JSON.stringify(enclosureEvidence));
  await writeFile(enclosureFile, 'corrupted source bytes');
  await assertEnclosureFailurePreservesSite(/Map enclosure geometry SHA-256 mismatch/);
  await rm(enclosureFile);
  await assertEnclosureFailurePreservesSite(/ENOENT/);
  await writeFile(enclosureFile, enclosureBytes);
  for (const [field, invalidValue] of [
    ["sceneName", "Level_1"],
    ["mapSlot", 1],
    ["sourceSceneSha256", "c".repeat(64)],
  ]) {
    const invalid = structuredClone(evidence);
    invalid.maps[0][field] = invalidValue;
    await writeFile(evidencePath, JSON.stringify(invalid));
    await assert.rejects(
      execFileAsync(process.execPath, [resolve(tools, "stage-site.mjs")], options),
      (error) => /Route evidence identity mismatch/.test(`${error.stderr}\n${error.stdout}`),
      `wrong ${field} must fail before replacing the previous site`,
    );
    assert.equal(await readFile(resolve(staged, "preflight-marker.txt"), "utf8"), "keep on failure");
    assert.equal(await readFile(stagedManifestPath, "utf8"), stagedManifestBytes);
    assert.equal(await readFile(resolve(pack, "map-pack.json"), "utf8"), manifestBytes);
  }

  const wrongBiome = structuredClone(evidence);
  wrongBiome.maps[0].route.segments[2].biome = "Swamp";
  await writeFile(evidencePath, JSON.stringify(wrongBiome));
  await assert.rejects(
    execFileAsync(process.execPath, [resolve(tools, "stage-site.mjs")], options),
    (error) => /Route evidence disagrees with geometry/.test(`${error.stderr}\n${error.stdout}`),
  );
  assert.equal(await readFile(resolve(staged, "preflight-marker.txt"), "utf8"), "keep on failure");
  assert.equal(await readFile(stagedManifestPath, "utf8"), stagedManifestBytes);

  await writeFile(evidencePath, JSON.stringify(evidence));
  await rm(resolve(pack, "shore.glb.gz"));
  await assert.rejects(
    execFileAsync(process.execPath, [resolve(tools, "stage-site.mjs")], options),
    (error) => /Local map asset is missing:.*PEAK_TRAIL_ASSET_ROOT/s.test(`${error.stderr}\n${error.stdout}`),
  );
  assert.equal(await readFile(resolve(staged, "preflight-marker.txt"), "utf8"), "keep on failure");

  // A new build can be staged from independently signed manifests and proven
  // identical immutable source bytes without writing into the shared asset root.
  await writeFile(resolve(pack, "shore.glb.gz"), geometry);
  const originalCatalog = JSON.parse(await readFile(resolve(platform, "data/maps/catalog.json"), "utf8"));
  const old = { schemaVersion: 1, identityVersion: 3, gameBuildId: "123", gameVersion: "source-version",
    sceneName: "Level_81", mapSlot: 81, projectionVersion: 1, coordinateSpace: "unity-world-meters",
    textureUv: "u=(x-minX)/(maxX-minX);v=(z-minZ)/(maxZ-minZ)", imageOrigin: "bottom-left-in-uv;viewer-flips-for-top-left-images",
    source: { sceneSha256: "7".repeat(64) }, layers: [{ id: "shore", segment: 0, biome: "Shore",
      texture: "shore.png", textureSha256: sha256(texture), height: "shore.f32", heightSha256: sha256(height),
      geometry: "shore.glb.gz", geometrySha256: sha256(geometry), geometryFormat: "glb-instanced-v1+gzip",
      minX: 0, maxX: 10, minY: 0, maxY: 10, minZ: 0, maxZ: 10, columns: 2, rows: 2,
      heightEncoding: "float32-le-row-major-minz-minx", noData: "NaN", sampleLocation: "cell-centers" }] };
  old.mapPackId = computeMapPackId(old);
  const oldBody = JSON.stringify(old), source = resolve(assets, "maps/packs", old.mapPackId);
  await mkdir(source);
  await Promise.all([writeFile(resolve(source, "map-pack.json"), oldBody), writeFile(resolve(source, "shore.png"), texture),
    writeFile(resolve(source, "shore.f32"), height), writeFile(resolve(source, "shore.glb.gz"), geometry)]);
  const proof = { schemaVersion: 1, authority: "verified-map-build-equivalence", verified: true, sourceBuildId: "123",
    targetBuildId: "124", targetGameVersion: "target-version", bundles: [{ bundleContentsVerified: true }],
    maps: [{ sourceMapPackId: old.mapPackId, sceneName: old.sceneName, mapSlot: old.mapSlot,
      sourceSceneSha256: old.source.sceneSha256, sourceManifestSha256: sha256(oldBody) }] };
  const proofBody = JSON.stringify(proof), proofHash = sha256(proofBody);
  const next = { ...structuredClone(old), gameBuildId: "124", gameVersion: "target-version" };
  next.source.equivalence = { authority: proof.authority, sourceGameBuildId: "123", sourceMapPackId: old.mapPackId, receiptSha256: proofHash };
  next.mapPackId = computeMapPackId(next);
  const nextBody = JSON.stringify(next);
  const plan = { schemaVersion: 1, sourceGameBuildId: "123", gameBuildId: "124", gameVersion: next.gameVersion,
    equivalenceReceiptSha256: proofHash, packs: [{ sourceMapPackId: old.mapPackId, mapPackId: next.mapPackId,
      manifestSha256: sha256(nextBody), manifestBytes: Buffer.byteLength(nextBody),
      assets: [["shore.png", texture], ["shore.f32", height], ["shore.glb.gz", geometry]]
        .map(([name, bytes]) => ({ name, bytes: bytes.length, sha256: sha256(bytes) })) }] };
  const proofDirectory = resolve(platform, "data/maps/verified-builds/124");
  await mkdir(resolve(proofDirectory, "manifests", next.mapPackId), { recursive: true });
  const planBody = JSON.stringify(plan);
  await Promise.all([writeFile(resolve(proofDirectory, "equivalence.json"), proofBody), writeFile(resolve(proofDirectory, "plan.json"), planBody),
    writeFile(resolve(proofDirectory, "manifests", next.mapPackId, "map-pack.json"), nextBody),
    writeFile(resolve(platform, "data/maps/verified-builds/index.json"), JSON.stringify({ schemaVersion: 1,
      builds: [{ gameBuildId: "124", planSha256: sha256(planBody), receiptSha256: proofHash }] }))]);
  lootEvidence.maps.push({ mapPackId: old.mapPackId, sceneName: old.sceneName, mapSlot: old.mapSlot,
    sourceSceneSha256: old.source.sceneSha256,
    layers: old.layers.map(layer => ({ id: layer.id, segment: layer.segment, geometrySha256: layer.geometrySha256 })), markers: [] });
  await writeFile(lootPath, JSON.stringify(lootEvidence));
  await writeFile(resolve(platform, "data/maps/catalog.json"), JSON.stringify({ ...originalCatalog,
    mapPacks: [...originalCatalog.mapPacks, { mapPackId: next.mapPackId, path: `./packs/${next.mapPackId}/map-pack.json` }] }));
  await execFileAsync(process.execPath, [resolve(tools, "stage-site.mjs")], options);
  const nextOutput = resolve(staged, "data/maps/packs", next.mapPackId);
  assert.deepEqual(JSON.parse(await readFile(resolve(nextOutput, "map-pack.json"), "utf8")), next);
  assert.deepEqual(await readFile(resolve(nextOutput, "shore.glb.gz")), geometry);
  assert.equal(await readFile(resolve(source, "map-pack.json"), "utf8"), oldBody);
  await assert.rejects(access(resolve(assets, "maps/packs", next.mapPackId)), /ENOENT/);
  await writeFile(resolve(staged, "preflight-marker.txt"), "keep on failed verified input");
  await writeFile(resolve(proofDirectory, "equivalence.json"), "{}");
  await assert.rejects(execFileAsync(process.execPath, [resolve(tools, "stage-site.mjs")], options), /SHA-256\/size mismatch/);
  assert.equal(await readFile(resolve(staged, "preflight-marker.txt"), "utf8"), "keep on failed verified input");

  await t.test("packet replay stages one Git-owned navigation surface and preserves it when the ZIP fails verification", async () => {
    await writeFile(resolve(proofDirectory, "equivalence.json"), proofBody);
    const zipBytes = packetZipFixture();
    const zipPath = resolve(repository, "local", "packet-replay.zip");
    const packetRelease = { schemaVersion: 1, version: "2026.11.08.1", gameVersion: "3.0.1", gameBuildId: "26155610", platform: "windows-x64",
      filename: "peak-packet-replay-windows.zip", downloadPath: "downloads/peak-packet-replay-windows.zip",
      bytes: zipBytes.length, sha256: sha256(zipBytes),
      artifactUrl: "https://github.com/luyongyi/peak-trail/releases/download/packet-replay-windows-2026.11.08.1/peak-packet-replay-windows.zip" };
    const navigationFiles = { "record.html": '<!doctype html><title>Peak导航</title><a href="./downloads/peak-packet-replay-windows.zip">Windows replay</a>',
      "record.css": ".navigation-card{display:flex}", "src/packet-recorder.js": "export const navigation = true;",
      "src/packet-watch-client.js": "export const packetWatch = true;", "src/app.js": "export const app = 'unified';" };
    await mkdir(resolve(platform, "data", "packet-replay"));
    await Promise.all([
      writeFile(zipPath, zipBytes),
      writeFile(resolve(platform, "data", "packet-replay", "release.json"), JSON.stringify(packetRelease)),
      ...Object.entries(navigationFiles).map(([name, content]) => writeFile(resolve(platform, "web", name), content)),
      ...["index.html", "mods.html", "guide.html"].map(name => writeFile(resolve(platform, "web", name),
        '<!doctype html><a href="./record.html">Navigation</a><a href="./downloads/peak-packet-replay-windows.zip">Windows replay</a>')),
      // The current product must never need either retired DLL, even on a clean build.
      rm(resolve(platform, "data", "recorder", "release.json")), rm(recorderPath),
    ]);
    const packetArgs = [resolve(tools, "stage-site.mjs"), "--download-product", "packet-replay", "--windows-replay-zip", zipPath];
    await execFileAsync(process.execPath, packetArgs, options);
    assert.deepEqual(await readdir(resolve(staged, "downloads")), [packetRelease.filename]);
    assert.deepEqual(await readFile(resolve(staged, packetRelease.downloadPath)), zipBytes);
    assert.deepEqual(JSON.parse(await readFile(resolve(staged, "data", "packet-replay", "release.json"), "utf8")), packetRelease);
    for (const [name, content] of Object.entries(navigationFiles)) assert.equal(await readFile(resolve(staged, name), "utf8"), content);
    assert.equal(await readFile(resolve(staged, "guide.html"), "utf8"), await readFile(resolve(platform, "web", "guide.html"), "utf8"));
    for (const oldProduct of ["recorder", "memories"]) await assert.rejects(access(resolve(staged, "data", oldProduct)), { code: "ENOENT" });
    const expectedHashes = Object.fromEntries(Object.entries(navigationFiles).map(([name, content]) => [name, sha256(content)]));
    expectedHashes[packetRelease.downloadPath] = packetRelease.sha256;
    const markerPath = resolve(staged, "deployment", "unified-web.json");
    const marker = await readFile(markerPath, "utf8");
    assert.deepEqual(JSON.parse(marker), { schemaVersion: 1, navigationApiVersion: 1, releaseFiles: expectedHashes });
    const before = await readFile(resolve(staged, "record.html"));
    const corrupt = Buffer.from(zipBytes); corrupt[31] ^= 1;
    await writeFile(zipPath, corrupt);
    await assert.rejects(execFileAsync(process.execPath, packetArgs, options), /Replay ZIP SHA-256 mismatch/);
    assert.deepEqual(await readFile(resolve(staged, "record.html")), before);
    assert.deepEqual(await readFile(resolve(staged, packetRelease.downloadPath)), zipBytes);
    assert.equal(await readFile(markerPath, "utf8"), marker);
  });
});

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function packetZipFixture() {
  const names = ["README.zh-CN.txt", "release.json", "BepInEx/patchers/PeakPacketReplay.Loader.dll",
    "BepInEx/plugins/PeakPacketReplay/PeakPacketReplay.dll"];
  const local = [], central = []; let localSize = 0;
  for (const path of names) {
    const name = Buffer.from(`peak-packet-replay-windows/${path}`);
    const header = Buffer.alloc(30); header.writeUInt32LE(0x04034b50); header.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46); entry.writeUInt32LE(0x02014b50); entry.writeUInt16LE(name.length, 28); entry.writeUInt32LE(localSize, 42);
    const content = path === "release.json" ? Buffer.from(JSON.stringify({
      schema: 2, installation: "bepinex5-in-game", toolsetVersion: "2026.11.08.1",
      platform: "windows-x64", gameVersion: "3.0.1", gameBuildId: "26155610",
    })) : Buffer.alloc(0);
    header.writeUInt32LE(content.length, 18); header.writeUInt32LE(content.length, 22);
    entry.writeUInt32LE(content.length, 20); entry.writeUInt32LE(content.length, 24);
    local.push(header, name, content); central.push(entry, name); localSize += header.length + name.length + content.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(names.length, 8); end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(localSize, 16);
  return Buffer.concat([...local, directory, end]);
}
