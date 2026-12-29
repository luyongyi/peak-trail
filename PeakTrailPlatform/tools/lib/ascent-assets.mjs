import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { LITE_BUILD, readLiteRoute, selectLiteRoute } from "../../web/src/platform-lite.js";

function check(ok, key) {
  if (!ok) throw new Error("Invalid ascent asset " + key);
}

const sha = bytes => createHash("sha256").update(bytes).digest("hex");
async function bounded(path, limit) {
  const entry = await lstat(path);
  check(entry.isFile() && entry.size > 0 && entry.size <= limit, path);
  const bytes = await readFile(path);
  check(bytes.length === entry.size, path);
  return bytes;
}

// The offline build packs all tiny overviews into one file in Git. Split
// only the selected stages into individual, independently usable responses.
async function campAssets(maps, build, manifest) {
  const prefix = resolve(maps, "footing." + build);
  const index = JSON.parse(await bounded(prefix + ".json", 1024 * 1024));
  check(index.schemaVersion === 1 && index.gameBuildId === build && index.format === "PWC1"
    && index.stages?.length === manifest.stages.length, "footing index");
  const archive = await bounded(prefix + ".pwo", 16 * 1024 * 1024);
  const base = resolve(maps, "footing", build);
  for (const path of [resolve(maps, "footing"), base]) check((await lstat(path)).isDirectory(), path);
  let offset = 0;
  const stages = index.stages.map((row, i) => {
    check(row.graph === manifest.stages[i].graph && Number.isSafeInteger(row.bytes) && row.bytes > 0
      && row.bytes <= 524288 && Number.isSafeInteger(row.overviewBytes) && row.overviewBytes > 0
      && row.overviewBytes <= 65536, "footing pair " + i);
    const preview = archive.subarray(offset, offset + row.overviewBytes);
    offset += row.overviewBytes;
    check(sha(preview) === row.overview, "footing overview " + i);
    return { ...row, preview };
  });
  check(offset === archive.length, "footing archive size");
  return { base, stages };
}

export async function readAscentAssets(mapPacks, maps, assets) {
  const packs = mapPacks.filter(p => Number(p.manifest.gameBuildId) === LITE_BUILD);
  if (!packs.length) return [];
  const build = String(LITE_BUILD);
  const manifest = JSON.parse(await readFile(resolve(maps, "ascent." + build + ".json"), "utf8"));
  check(manifest.schemaVersion === 1 && manifest.gameBuildId === build && manifest.overviewFormat === "PWL2"
    && manifest.graphFormat === "PTN3" && manifest.stages?.length === 1040, "catalog");
  const base = resolve(assets, "maps", "ascent", build);
  const camp = await campAssets(maps, build, manifest);
  for (const path of [resolve(assets, "maps", "ascent"), base]) check((await lstat(path)).isDirectory(), "root");
  const files = [], seen = new Set();
  for (const { manifest: pack, route } of packs) {
    const source = { ...pack, route: route || pack.route };
    for (let stage = 0; stage < 5; stage++) {
      const spec = selectLiteRoute(source, stage);
      const index = pack.mapSlot * 5 + stage;
      const row = manifest.stages[index];
      check(spec && row?.slot === spec.slot && row.stage === stage && row.kind === spec.kind
        && row.sceneSha256 === spec.source && !seen.has(index), pack.sceneName + "/" + stage);
      seen.add(index);
      const extra = camp.stages[index];
      const name = spec.filename.replace(/pwl$/, "pwc"), path = resolve(camp.base, name);
      const bytes = await bounded(path, 524288);
      check(bytes.length === extra.bytes && sha(bytes) === extra.sha256, name);
      const raw = gunzipSync(bytes, { maxOutputLength: 2097152 });
      const second = 8 + raw.readUInt32LE(4);
      check(raw.toString("ascii", 0, 4) === "PWC1" && second >= 68 && second + 64 <= raw.length
        && raw.toString("ascii", 8, 12) === "PTG1" && /^PTX[23]$/.test(raw.toString("ascii", second, second + 4))
        && raw.subarray(12, 32).equals(raw.subarray(second + 4, second + 24))
        && raw.toString("hex", 36, 68) === row.graph && raw.toString("hex", second + 32, second + 64) === row.graph, name);
      const guide = readLiteRoute(gunzipSync(extra.preview, { maxOutputLength: 262144 }), spec);
      check(guide.graphSha === row.graph && guide.footingSha === extra.sha256, name);
      files.push({ path, name, digest: extra.sha256 });
      for (const [key, ext, limit] of [["overview", "pwl", 65536], ["graph", "ptn", 524288]]) {
        const name = spec.filename.replace(/pwl$/, ext);
        const path = resolve(base, name);
        const entry = await lstat(path);
        check(entry.isFile() && entry.size > 0 && entry.size <= limit && entry.size === row[key + "Bytes"], name);
        const bytes = await readFile(path);
        check(createHash("sha256").update(bytes).digest("hex") === row[key], name);
        const data = gunzipSync(bytes, { maxOutputLength: ext === "pwl" ? 262144 : 5 * 1024 * 1024 });
        if (ext === "pwl") check(readLiteRoute(data, spec).graphSha === row.graph, name);
        else check(data.length >= 36 && data.toString("ascii", 0, 4) === "PTN3" && data.subarray(4, 24).equals(raw.subarray(12, 32))
          && [LITE_BUILD, spec.slot, stage, spec.kind].every((n, i) => data.readUInt32LE(4 + i * 4) === n), name);
        files.push(ext === "pwl" ? { preview: extra.preview, name, digest: extra.overview } : { path, name, digest: row[key] });
      }
    }
  }
  return files;
}

export async function stageAscentAssets(files, output) {
  if (!files.length) return;
  const folder = resolve(output, "data", "maps", "ascent", String(LITE_BUILD));
  await mkdir(folder, { recursive: true });
  for (const { path, name, digest, preview } of files) {
    const body = preview || await bounded(path, 524288);
    check(createHash("sha256").update(body).digest("hex") === digest, name);
    // Keep route files single-link. The receiver pools only legacy asset paths.
    await writeFile(resolve(folder, name), body, { flag: "wx" });
  }
}
