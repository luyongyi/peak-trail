import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { gunzipSync } from "node:zlib";
import { normalizeMapLoot } from "../../web/src/map-loot.js";
import { readVerifiedMapBuild, readVerifiedMapManifest } from "./verified-map-input.mjs";

const hashPattern = /^[a-f0-9]{64}$/;
const packPattern = /^sha256-[a-f0-9]{64}$/;

async function readSurvey(path, limit, parse = true) {
  const file = await lstat(path);
  if (!file.isFile() || file.isSymbolicLink()) throw new Error("Map supply survey must be a regular file");
  if (file.size > limit) throw new Error("Map supply survey exceeds size limit");
  const body = await readFile(path);
  if (body.length > limit) throw new Error("Map supply survey exceeds size limit");
  return { raw: parse ? JSON.parse(body.toString("utf8")) : null, body };
}

/** Legacy surveys and independently verified per-map chunks share one reader. */
export async function readMapLootSource(directory, build) {
  if (!/^[1-9]\d{0,19}$/.test(String(build))) throw new Error("Invalid supply survey build");
  const original = await readNativeMapLootSource(directory, build) || await readVerifiedMapLootSource(directory, String(build));
  return original ? withNativeHazards(directory, String(build), original) : null;
}

/** Additional current-build NPC surveys never borrow another build's rules. */
async function withNativeHazards(directory, build, original) {
  const path = resolve(directory, `hazards.${build}.json`);
  let input;
  try { input = await readSurvey(path, 32 * 1024 * 1024); }
  catch (error) { if (error.code === "ENOENT") return original; throw error; }
  const { raw, body } = input;
  const digest = createHash("sha256").update(body).digest("hex");
  if (raw.schemaVersion !== 1 || String(raw.gameBuildId) !== build
    || raw.source?.kind !== "serialized-scene-hazard-survey"
    || !Array.isArray(raw.maps) || raw.maps.length !== original.raw.maps.length
    || !Array.isArray(raw.types) || raw.types.length !== 1
    || raw.types[0]?.id !== "animal-mushroom-zombie" || raw.types[0].category !== "animal")
    throw new Error("Invalid native hazard survey identity");
  const entries = new Map();
  for (const entry of raw.maps) {
    const base = original.raw.maps.filter(item => item.mapPackId === entry?.mapPackId);
    if (!packPattern.test(entry?.mapPackId || "") || entries.has(entry.mapPackId) || base.length !== 1
      || entry.sceneName !== base[0].sceneName || entry.mapSlot !== base[0].mapSlot
      || entry.sourceSceneSha256 !== base[0].sourceSceneSha256
      || !Array.isArray(entry.layers) || !Array.isArray(entry.markers)
      || entry.markers.length > 5000 || entry.markers.some(marker => marker.type !== "animal-mushroom-zombie"))
      throw new Error("Native hazard survey map identity mismatch");
    entries.set(entry.mapPackId, entry);
  }
  const hazardCoverage = typeof raw.source.hazardCoverage === "string" ? raw.source.hazardCoverage : "Authenticated mushroom zombie spawn candidates; not live enemy state.";
  return { raw: { ...original.raw, source: { ...original.raw.source, hazardCoverage } }, async readMap(mapPackId) {
    const extra = entries.get(mapPackId);
    if (!extra) return null;
    // Preserve the publisher's second-pass source check: changes during
    // staging must abort instead of silently mixing two hazard revisions.
    const current = await readSurvey(path, 32 * 1024 * 1024, false);
    if (createHash("sha256").update(current.body).digest("hex") !== digest)
      throw new Error("Native hazard survey changed during publication");
    const base = await original.readMap(mapPackId);
    const map = base?.maps?.find(item => item.mapPackId === mapPackId);
    const identity = layer => ({ id: layer.id, segment: layer.segment, geometrySha256: layer.geometrySha256 });
    if (!map || !Array.isArray(map.layers) || !isDeepStrictEqual(map.layers.map(identity), extra.layers.map(identity))
      || base.types.some(type => type.id === "animal-mushroom-zombie"))
      throw new Error("Native hazard survey layer/type mismatch");
    return { ...base, source: { ...base.source, hazardCoverage }, types: [...base.types, ...raw.types],
      maps: [{ ...map, markers: [...map.markers, ...extra.markers] }] };
  } };
}

async function readNativeMapLootSource(directory, build) {
  let root;
  try { root = await readSurvey(resolve(directory, `loot.${build}.json`), 96 * 1024 * 1024); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
  const { raw } = root;
  if (raw.schemaVersion !== 1 || String(raw.gameBuildId) !== String(build)
      || !Array.isArray(raw.maps) || raw.maps.length > 512) throw new Error("Invalid supply survey identity");
  if (raw.kind !== "map-loot-index") return { raw, async readMap() { return raw; } };
  const entries = new Map();
  for (const entry of raw.maps) {
    const path = `loot/${build}/${entry?.mapPackId}.json` + (entry?.encoding === "gzip" ? ".gz" : "");
    if (!packPattern.test(entry?.mapPackId || "") || entries.has(entry.mapPackId) || entry.path !== path
        || (entry.encoding !== undefined && entry.encoding !== "gzip")
        || !hashPattern.test(entry.sha256 || "") || !Number.isSafeInteger(entry.size)
        || entry.size < 1 || entry.size > 24 * 1024 * 1024) throw new Error("Invalid supply survey chunk reference");
    entries.set(entry.mapPackId, entry);
  }
  return { raw, async readMap(mapPackId) {
    const entry = entries.get(mapPackId);
    if (!entry) return null;
    // Only validated, generated paths are read; raw index paths are never resolved.
    const packed = entry.encoding === "gzip";
    const file = mapPackId + (packed ? ".json.gz" : ".json");
    const { body } = await readSurvey(resolve(directory, "loot", String(build), file), 24 * 1024 * 1024, false);
    // Preserve the checksum of the original survey across storage changes.
    const bytes = packed ? gunzipSync(body, { maxOutputLength: entry.size }) : body;
    if (bytes.length !== entry.size || createHash("sha256").update(bytes).digest("hex") !== entry.sha256)
      throw new Error(`Supply survey chunk checksum mismatch: ${mapPackId}`);
    const raw = JSON.parse(bytes.toString("utf8"));
    const map = raw.maps?.[0];
    if (raw.schemaVersion !== 1 || String(raw.gameBuildId) !== String(build)
        || raw.maps?.length !== 1 || map?.mapPackId !== mapPackId
        || map.sceneName !== entry.sceneName || map.mapSlot !== entry.mapSlot
        || map.sourceSceneSha256 !== entry.sourceSceneSha256) throw new Error(`Supply survey chunk identity mismatch: ${mapPackId}`);
    return raw;
  } };
}

/** Ordinary receipts authorize one hop. The audited 3.1 receipt can name one exact pinned parent. */
async function readVerifiedMapLootSource(directory, build) {
  const verified = await readVerifiedMapBuild(build, { mapsDirectory: directory });
  if (!verified) return null;
  const { plan, proof } = verified;
  const sourceBuild = plan.sourceGameBuildId;
  let original = await readNativeMapLootSource(directory, sourceBuild), parent = null;
  if (!original) {
    // This fixed two-hop path is the only non-native source authorization.
    // Never recurse through arbitrary catalog edges or accept a caller depth.
    const transitive = proof.transitiveVerification;
    if (build !== "26542162" || sourceBuild !== "26155610" || transitive?.parentTargetBuildId !== "26155610"
      || transitive.originalSourceBuildId !== "26134529")
      throw new Error("Verified supply reuse requires a native source survey; chains are unsupported");
    parent = await readVerifiedMapBuild("26155610", { mapsDirectory: directory });
    if (!parent || parent.plan.sourceGameBuildId !== "26134529"
      || transitive.parentReceiptSha256 !== parent.receiptSha256 || transitive.parentPlanSha256 !== parent.planSha256)
      throw new Error("Verified supply transitive parent proof binding mismatch");
    const native = await readNativeMapLootSource(directory, "26134529");
    if (!native) throw new Error("Verified supply reuse requires a native source survey; chains are unsupported");
    original = bindVerifiedMapLootSource(parent, native, "26155610");
  }
  return bindVerifiedMapLootSource(verified, original, build, parent);
}

function bindVerifiedMapLootSource(verified, original, build, parent = null) {
  const { plan, proof } = verified;
  const mappings = new Map(), identities = [];
  if (plan.packs.length > 512) throw new Error("Verified supply survey exceeds map limit");
  for (const entry of plan.packs) {
    const sourceRows = original.raw.maps.filter(row => row.mapPackId === entry.sourceMapPackId);
    const receipts = proof.maps.filter(row => row.sourceMapPackId === entry.sourceMapPackId);
    const source = sourceRows[0], receipt = receipts[0];
    if (sourceRows.length !== 1 || receipts.length !== 1 || source.sceneName !== receipt.sceneName
        || source.mapSlot !== receipt.mapSlot || source.sourceSceneSha256 !== receipt.sourceSceneSha256)
      throw new Error("Verified supply survey source scene identity mismatch");
    if (parent) {
      const parentEntries = parent.plan.packs.filter(item => item.mapPackId === entry.sourceMapPackId);
      if (parentEntries.length !== 1 || parentEntries[0].manifestSha256 !== receipt.sourceManifestSha256)
        throw new Error("Verified supply source manifest does not match the pinned parent");
    }
    mappings.set(entry.mapPackId, { entry, receipt });
    identities.push({ mapPackId: entry.mapPackId, sceneName: source.sceneName, mapSlot: source.mapSlot,
      sourceSceneSha256: source.sourceSceneSha256 });
  }
  return { raw: { ...original.raw, gameBuildId: build, maps: identities }, async readMap(mapPackId) {
    const mapping = mappings.get(mapPackId);
    if (!mapping) return null;
    const manifest = await readVerifiedMapManifest(verified, mapPackId);
    if (parent) {
      const previous = await readVerifiedMapManifest(parent, mapping.entry.sourceMapPackId);
      if (!isDeepStrictEqual(manifest.layers, previous.layers))
        throw new Error("Verified supply transitive layer bytes differ from the pinned parent");
    }
    const sourceRaw = await original.readMap(mapping.entry.sourceMapPackId);
    const matches = sourceRaw?.maps?.filter(row => row.mapPackId === mapping.entry.sourceMapPackId) || [];
    const source = matches[0], receipt = mapping.receipt;
    const layers = manifest.layers.map(layer => ({ id: layer.id, segment: layer.segment, geometrySha256: layer.geometrySha256 }));
    if (matches.length !== 1 || source.sceneName !== receipt.sceneName || source.mapSlot !== receipt.mapSlot
        || source.sourceSceneSha256 !== receipt.sourceSceneSha256 || !Array.isArray(source.layers)
        || !isDeepStrictEqual(source.layers.map(layer => ({ id: layer.id, segment: layer.segment, geometrySha256: layer.geometrySha256 })), layers)
        || !Array.isArray(source.markers)) throw new Error("Verified supply survey scene/layer identity mismatch");
    const layerHashes = new Map(layers.map(layer => [layer.id, layer.geometrySha256]));
    for (const marker of source.markers) {
      const observed = marker.source;
      if (!observed || (observed.sourceKind === "serialized-scene-component"
        ? observed.sceneSha256 !== receipt.sourceSceneSha256
        : !hashPattern.test(observed.geometrySha256 || "") || observed.geometrySha256 !== layerHashes.get(marker.layerId)))
        throw new Error("Verified supply marker lacks matching source identity");
    }
    const { maps: _maps, ...header } = sourceRaw;
    const rebound = { ...structuredClone(header), gameBuildId: build,
      maps: [{ ...structuredClone(source), mapPackId }] };
    if (!normalizeMapLoot(rebound, manifest)) throw new Error("Verified supply marker identity does not match the new map");
    return rebound;
  } };
}

export async function publicMapLootChunk(surveySource, manifest) {
  const raw = await surveySource.readMap(manifest.mapPackId);
  const normalized = normalizeMapLoot(raw, manifest);
  if (!normalized) throw new Error(`Map supply survey does not match ${manifest.mapPackId}`);
  const original = raw.maps.find(entry => entry.mapPackId === manifest.mapPackId);
  const source = {};
  for (const key of ["kind", "anchor", "positions", "chestCoverage", "itemCoverage", "animalCoverage", "componentCoverage", "hazardCoverage", "excluded"]) {
    const value = surveySource.raw.source?.[key];
    if (typeof value === "string" && value.length <= 4096) source[key] = value;
  }
  const entry = { mapPackId: normalized.mapPackId, sceneName: normalized.sceneName, mapSlot: manifest.mapSlot,
    sourceSceneSha256: normalized.sourceSceneSha256,
    ...(original.layers ? { layers: original.layers.map(layer => ({ id: layer.id, segment: layer.segment, geometrySha256: layer.geometrySha256 })) } : {}),
    markers: normalized.markers };
  const build = String(manifest.gameBuildId), path = `loot/${build}/${manifest.mapPackId}.json`;
  const body = JSON.stringify({ schemaVersion: 1, gameBuildId: build, types: normalized.types,
    ...(Object.keys(source).length ? { source } : {}), maps: [entry] }) + "\n";
  if (Buffer.byteLength(body, "utf8") > 24 * 1024 * 1024) throw new Error(`Map supply map payload exceeds size limit: ${manifest.mapPackId}`);
  return { path, body, sha256: createHash("sha256").update(body).digest("hex"), entry: {
    mapPackId: entry.mapPackId, sceneName: entry.sceneName, mapSlot: entry.mapSlot,
    sourceSceneSha256: entry.sourceSceneSha256, path,
  } };
}
