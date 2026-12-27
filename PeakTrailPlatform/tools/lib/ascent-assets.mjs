import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { LITE_BUILD, readLiteRoute, selectLiteRoute } from "../../web/src/platform-lite.js";

function check(ok, key) {
  if (!ok) throw new Error("Invalid ascent asset " + key);
}

export async function readAscentAssets(mapPacks, maps, assets) {
  const packs = mapPacks.filter(p => Number(p.manifest.gameBuildId) === LITE_BUILD);
  if (!packs.length) return [];
  const build = String(LITE_BUILD);
  const manifest = JSON.parse(await readFile(resolve(maps, "ascent." + build + ".json"), "utf8"));
  check(manifest.schemaVersion === 1 && manifest.gameBuildId === build && manifest.overviewFormat === "PWL2"
    && manifest.graphFormat === "PTN3" && manifest.stages?.length === 1040, "catalog");
  const base = resolve(assets, "maps", "ascent", build);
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
      for (const [key, ext, limit] of [["overview", "pwl", 65536], ["graph", "ptn", 524288]]) {
        const name = spec.filename.replace(/pwl$/, ext);
        const path = resolve(base, name);
        const entry = await lstat(path);
        check(entry.isFile() && entry.size > 0 && entry.size <= limit && entry.size === row[key + "Bytes"], name);
        const bytes = await readFile(path);
        check(createHash("sha256").update(bytes).digest("hex") === row[key], name);
        const data = gunzipSync(bytes, { maxOutputLength: ext === "pwl" ? 262144 : 5 * 1024 * 1024 });
        if (ext === "pwl") check(readLiteRoute(data, spec).graphSha === row.graph, name);
        else check(data.length >= 36 && data.toString("ascii", 0, 4) === "PTN3"
          && [LITE_BUILD, spec.slot, stage, spec.kind].every((n, i) => data.readUInt32LE(4 + i * 4) === n), name);
        files.push({ path, name, digest: row[key] });
      }
    }
  }
  return files;
}

export async function stageAscentAssets(files, output) {
  if (!files.length) return;
  const folder = resolve(output, "data", "maps", "ascent", String(LITE_BUILD));
  await mkdir(folder, { recursive: true });
  for (const { path, name, digest } of files) {
    const body = await readFile(path);
    check(createHash("sha256").update(body).digest("hex") === digest, name);
    // Keep route files single-link. The receiver pools only legacy asset paths.
    await writeFile(resolve(folder, name), body, { flag: "wx" });
  }
}
