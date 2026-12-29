// Offline only. Generate the compact, immediately drawable overview from
// the same solver as the live worker. No graph search in the receiver.
// node tools/build-camp-overviews.mjs <directory with original .ptn/.pwl pairs> [--write]
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync,writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync,gzipSync } from "node:zlib";
import { readLiteRoute } from "../web/src/platform-lite.js";
import { readPlatformGraph } from "../web/src/platform-graph.js";
import { attachContacts } from "../web/src/platform-contacts.js";
import { buildCamp,fastest,campStep,distance } from "../web/src/platform-camp.js";

const [folder,action]=process.argv.slice(2);
assert(folder && (!action || action==="--write"),"Expected original ascent directory [--write]");
const maps=fileURLToPath(new URL("../data/maps/",import.meta.url));
const index=resolve(maps,"footing.27441198.json"), archive=resolve(maps,"footing.27441198.pwo");
const survey=JSON.parse(readFileSync(resolve(maps,"ascent.27441198.json")));
const contacts=JSON.parse(readFileSync(index));
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
const input=(file,digest,limit)=>{
  const bytes=readFileSync(file);
  assert.equal(sha(bytes),digest,file);
  return gunzipSync(bytes,{maxOutputLength:limit});
};

function overview(net,route,sha256) {
  const {g}=net;
  const normal=net.minimum[g.start];
  const optional=normal>10000 && net.finish[g.start]<=10000;
  const policy=optional ? fastest(net,10000,true) : net.normal;
  const header=Buffer.alloc(112), body=[];
  header.write("PWL3");
  header.writeUInt32LE(route.build,4);
  header.writeUInt16LE(route.slot,8);
  header[10]=route.stage;
  header[11]=g.kind;
  header.write(route.source,16,"hex");
  header.write(route.graphSha,48,"hex");
  header.write(sha256,80,"hex");
  function nat(v) {
    assert(Number.isSafeInteger(v) && v>=0 && v<2**28);
    while (v>127) { body.push(128|(v&127)); v>>>=7; }
    body.push(v);
  }
  function vec(p,base,scale=1000) {
    return p.map((v,i)=>{
      const x=Math.round((v-base[i])*scale);
      nat((x<<1)^(x>>31));
      return base[i]+x/scale;
    });
  }
  let count=0,prev=vec(g.point(g.start),[0,0,0]);
  function encode(step,to) {
    assert(++count<=8192);
    const {cost,flags,grip,ms,aim,credit,path}=step;
    const track=cost && (step.ladder || path.length>2 || aim);
    // Only carry evidence for the same takeoff, grip and landing.
    const match=g.kind===3 && step.jump && route.jumps.find(s=>s.proof && s.cost===cost
      && s.flags===flags && s.grip===grip && distance(s.from,step.from)<.002 && distance(s.to,to)<.002
      && (!grip || distance(s.path[grip],path[grip])<.008));
    const proof=match?.proof;
    const down=!cost && step.from[1]-to[1]>1.85;
    body.push((cost?1:0)|(track?2:0)|(proof?4:0)|(down?16:0)|(!cost && flags?32:0)
      |(step.narrow?64:0)|(step.braced?128:0));
    const end=vec(to,prev);
    if (cost) nat(cost);
    if (cost || flags) body.push(flags);
    let hip;
    if (track) {
      body.push((step.ladder?1:0)|(grip?2:0)|(aim?32:0));
      nat(path.length-2);
      if (grip) {nat(grip);nat(ms);}
      if (aim) {vec(aim,prev,100);nat(credit);}
      let point=prev;
      for (let i=1;i<path.length-1;i++) {
        point=vec(path[i],point);
        if (i===grip) hip=point;
      }
    }
    if (proof) {
      body.push((proof.ok?1:0)|(proof.align?2:0)|(proof.nearLimit?4:0)|(proof.handoff?0:8)
        |(proof.supported?0:16)|(proof.extra?32:0)|(proof.adjusted?64:0),proof.margin);
      if (grip) vec(proof.hand,vec(match.path[grip],hip,100000));
    }
    prev=end;
  }
  let hops=0;
  for (let u=g.start;u;) {
    const k=policy.via[u];
    assert(k>=0 && net.src[k]===u && ++hops<=g.n);
    const step=campStep(net,k);
    if (!step.cost) {
      for (let i=1;i<step.path.length;i++) {
        const to=step.path[i];
        if (distance(prev,to)>.001 || step.flags) encode({...step,from:step.path[i-1]},to);
      }
    } else encode(step,step.to);
    u=net.to[k];
  }
  header.writeUInt16LE(count,12);
  const raw=Buffer.concat([header,Buffer.from(body)]);
  const decoded=readLiteRoute(raw,route);
  assert(decoded.footingSha===sha256 && decoded.graphSha===route.graphSha);
  assert(distance(decoded.points.at(-1),g.point(0))<.002);
  const bytes=gzipSync(raw,{level:9});
  assert(bytes.length<=65536);
  return bytes;
}

assert.equal(survey.stages.length,1040);
assert.equal(contacts.stages.length,survey.stages.length);
const originals=action?null:readFileSync(archive);
const chunks=[];
let size=0;
const totals={nodes:0,areas:0,arcs:0,reachable:0,braced:0,full:0,conditional:0,above:0};
for (const [i,row] of survey.stages.entries()) {
  const {slot,stage,kind,sceneSha256:source}=row;
  const spec={slot,stage,kind,build:Number(survey.gameBuildId),source};
  const id=String(slot).padStart(3,"0")+"-"+stage;
  try {
    const entry=contacts.stages[i];
    assert.equal(i,slot*5+stage);
    assert.equal(entry.graph,row.graph);
    const original=readLiteRoute(input(resolve(folder,id+".pwl"),row.overview,262144),spec);
    const tree=readPlatformGraph(input(resolve(folder,id+".ptn"),row.graph,5242880),spec,{raw:true});
    const extra=input(resolve(maps,"footing",String(spec.build),id+".pwc"),entry.sha256,2097152);
    const g=attachContacts(tree,extra,spec,row.graph);
    const net=buildCamp(g);
    const {minimum,finish,normal}=net;
    let linked=0;
    for (let j=0;j<g.n;j++) {
      const k=normal.via[j];
      if (g.support[j]) totals.braced++;
      if (!Number.isFinite(minimum[j])) {assert(k<0);continue;}
      linked++;
      if (!j) continue;
      // A strict decrease at every reachable node proves the policy cannot
      // loop, even after taking a reversed plateau walk.
      assert(k>=0 && net.src[k]===j && normal.seconds[j]>normal.seconds[net.to[k]]);
      assert(Math.max(net.need[k],minimum[net.to[k]])<=Math.max(10000,minimum[j])+.1);
    }
    const peak=minimum[g.start], boost=finish[g.start];
    totals.nodes+=g.n;totals.areas+=net.areas;totals.arcs+=net.arcs;totals.reachable+=linked;
    totals[peak<=10000?"full":boost<=10000?"conditional":"above"]++;
    const bytes=overview(net,original,entry.sha256);
    if (action) {
      chunks.push(bytes);
      entry.overview=sha(bytes);entry.overviewBytes=bytes.length;
      size+=bytes.length;
    } else {
      const stored=originals.subarray(size,size+entry.overviewBytes);
      assert.equal(sha(stored),entry.overview);
      assert.deepEqual(gunzipSync(stored,{maxOutputLength:262144}),gunzipSync(bytes));
      size+=stored.length;
    }
  } catch (err) {console.error("Stage",id);throw err;}
}
if (action) {
  writeFileSync(archive,Buffer.concat(chunks));
  writeFileSync(index,JSON.stringify(contacts)+"\n");
} else assert.equal(size,originals.length);
console.log({stages:survey.stages.length,overviewBytes:size,...totals});
