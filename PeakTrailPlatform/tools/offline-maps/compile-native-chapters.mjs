// Input is produced by export_native_chapters.py. Bind each selection to
// its new build, original scene, and exact compressed geometry bytes.
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compileMap, decoderFromSite } from "./compile-campfire-nodes.mjs";

import { kilnPeakSupportData } from "../../web/src/kiln-peak-support-data.js";

const platform = resolve(fileURLToPath(import.meta.url), "../../..");
const read = async name => JSON.parse(await readFile(name, "utf8"));

// A change to the upper supports or bridge must not silently reuse an old
// cut just because another map contains the same rock asset.
export function verifySummit(row) {
  const { rootName, landmarks, supports, finale }=row;
  assert.ok(rootName==="Peak" || rootName==="Peak_Kiln Variant");
  const dx=rootName==="Peak" ? -13.3 : 0;
  const near=(a,b,tolerance)=>a?.length===b.length && b.every((x,i)=>Math.abs(a[i]-x)<tolerance);
  assert.ok(near(landmarks[rootName+"/Final Bridge"],[6.74+dx,1189.82,2120.86],.001));
  const flares=Object.entries(landmarks).filter(([name])=>name.startsWith(rootName+"/Box/Flare") && name.endsWith("_Spawner"));
  assert.equal(flares.length,8);
  for (const [,point] of flares) assert.ok(near(point,[19.08+dx,1228.15,2239.93],.55));
  if (rootName==="Peak") return null;
  assert.match(finale,/^[a-f0-9]{64}$/);
  const prefix="Map/Biome_4/Caldera/Volcano/Volcano_Segment/";
  for (const ref of kilnPeakSupportData.templates) {
    const matches=supports.filter(t=>ref.path===prefix+t.path && t.meshName===ref.meshName &&
      t.matrix.length===16 && ref.matrix.every((x,i)=>Math.abs(t.matrix[i]-x)<(i>=12&&i<15 ? .0003 : .00001)));
    assert.equal(matches.length,1,row.mapSlot+" "+ref.path);
  }
  return finale;
}

export async function writeSummitIndex(rows, output) {
  assert.equal(new Set(rows.map(r=>r.mapSlot)).size,208);
  const hashes=rows.map(verifySummit).filter(Boolean).sort();
  assert.equal(hashes.length,104);
  await writeFile(output,"// Audited in compile-native-chapters.mjs against the eleven support transforms.\n"+
    "export const kilnGeometry32 = [\n"+hashes.map(hash=>"  "+JSON.stringify(hash)).join(",\n")+"\n];\n");
}

export async function compileChapter(row, root, decoder) {
  assert.match(row.mapPackId, /^sha256-[a-f0-9]{64}$/);
  const pack = await read(join(root,"packs",row.mapPackId,"map-pack.json"));
  assert.equal(String(pack.gameBuildId), "27441198");
  assert.equal(row.sceneSha256, pack.source.sceneSha256);
  assert.equal(row.finale, pack.layers[4].geometrySha256);
  assert.equal(row.mapSlot, pack.mapSlot);
  assert.equal(row.chapters.length, 4);
  const compiled = await compileMap(row, platform, decoder, root);
  assert.ok(compiled.chapters.every(([, mask]) => mask?.instanceCount > 0));
  return compiled;
}

export async function writeNativeShards(rows, output) {
  const bySlot = new Map(rows.map(row => [row.mapSlot,row]));
  assert.equal(bySlot.size, 208);
  await mkdir(output, { recursive:true });
  for (let start=0;start<208;start+=8) {
    const members = [];
    for (let k=0;k<8;k++) {
      const row=bySlot.get(start+k);
      assert.ok(row && row.chapters.length===4);
      members.push("  "+JSON.stringify([row.mapPackId,row.chapters]));
    }
    await writeFile(join(output,String(start/8).padStart(2,"0")+".js"),
      "// Native PEAK 3.2 campfires, bound to the published mesh identities.\nexport default [\n"+members.join(",\n")+"\n];\n");
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [evidence,root,output]=process.argv.slice(2);
  if (!evidence || !root || !output) throw new Error("Expected native chapter directory, maps directory and shard destination");
  const decoder=await decoderFromSite(platform), rows=[], sources=[];
  for (let slot=0;slot<208;slot++) {
    const row=await read(join(evidence,slot+".json"));
    sources.push(row);
    rows.push(await compileChapter(row,root,decoder));
  }
  await writeNativeShards(rows,output);
  await writeSummitIndex(sources,resolve(output,"../kiln-peak-support-data-32.js"));
}
