// Validate actual published file pairs without opening the game or a browser.
// node tools/check-ascent-graphs.mjs <asset root> [output.ndjson] [limit]
import { readFile,writeFile,appendFile } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { inflateLiteRoute, liteGuide } from "../web/src/platform-lite.js";
import { inflatePlatformGraph, graphGuide, graphStep, selectExit } from "../web/src/platform-graph.js";

const [root,output,limit]=process.argv.slice(2);
const manifest=JSON.parse(await readFile(new URL("../data/maps/ascent.27441198.json",import.meta.url)));
assert.equal(manifest.stages.length,1040);
const dir=join(root,"maps","ascent",manifest.gameBuildId);
let count=0;
if (output) await writeFile(output,"");
for (const row of manifest.stages.slice(0,Number(limit)||1040)) {
  const {slot,stage,kind,sceneSha256:source}=row;
  const id=String(slot).padStart(3,"0")+"-"+stage;
  const spec={slot,stage,kind,build:Number(manifest.gameBuildId),source};
  try {
    assert.equal(slot*5+stage,count);
    const overview=await readFile(join(dir,id+".pwl"));
    assert.equal(overview.length,row.overviewBytes);
    assert.equal(createHash("sha256").update(overview).digest("hex"),row.overview);
    const light=await inflateLiteRoute(overview,spec);
    assert.equal(light.graphSha,row.graph);
    const bytes=await readFile(join(dir,id+".ptn"));
    assert.equal(bytes.length,row.graphBytes);
    const begun=performance.now();
    const graph=await inflatePlatformGraph(bytes,spec,light.graphSha);
    const {n,start,platforms,ports,links,cycles}=graph;
    const dist=(a,b)=>Math.hypot(...a.map((v,i)=>v-b[i]));
    assert(dist(light.points[0],graph.point(start))<.01);
    assert(dist(light.points.at(-1),graph.point(0))<.01);
    assert.equal(cycles,0);
    assert(Number.isFinite(graph.remaining[graph.port[start]]));
    let probes=0, main=0, recovered=0, ambiguous=0, decisions=0, changed=0, jumps=0;
    const normal={capacity:1,stamina:1,extra:0};
    const tired={capacity:.38,stamina:.13,extra:0};
    for (let i=1;i<n;i++) {
      const p=graph.port[i];
      assert(p<=i && graph.port[p]===p && graph.walk[i]>=0 && graph.platform[i]===graph.platform[p]);
      if (graph.alternative[i]) {
        decisions++;
        if (selectExit(graph,i,normal)!==selectExit(graph,i,tired)) changed++;
      }
      if (graph.fee[i*2] && (graph.bits[i*2]&8 || graph.tracks[i*2])) {
        const step=graphStep(graph,i*2);
        if (step.jump) {
          jumps++;
          assert(step.ms>=0 && step.landing.every(Number.isFinite));
        }
      }
    }
    const built=performance.now();
    for (let i=1;i<n;i+=Math.ceil(n/96)) {
      const p=graph.point(i);
      if (dist(p,graph.point(0))<=1 || !Number.isFinite(graph.remaining[graph.port[i]])) continue;
      probes++;
      const first=liteGuide(light,p,normal);
      const route=graphGuide(graph,p,normal);
      if (first) main++;
      if (route) {
        assert(route.to.every(Number.isFinite) && route.risk>=0 && route.risk<=2);
        if (!first) recovered++;
      } else ambiguous++;
    }
    const line={id,n,platforms,ports,links,cycles,probes,main,recovered,ambiguous,decisions,changed,jumps,
      buildMs:Math.round(built-begun),queryMs:Math.round(performance.now()-built)};
    count++;
    if (output) await appendFile(output,JSON.stringify(line)+"\n");
    if (count%25===0 || count===1) console.log(id,JSON.stringify(line));
  } catch(error) { console.error(id); throw error; }
}
console.log("Verified stage pairs",count);
