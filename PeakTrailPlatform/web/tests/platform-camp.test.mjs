import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { readLiteRoute } from "../src/platform-lite.js";
import { attachContacts } from "../src/platform-contacts.js";
import { buildCamp, fastest, campStep } from "../src/platform-camp.js";
import { createCampFollower, updateRest } from "../src/platform-live-camp.js";
import { stepHint } from "../src/platform-lite-paint.js";

function graph(rows,kind=7) {
  const pos=Float32Array.from(rows.flatMap(r=>r[0]));
  const n=rows.length;
  const g={kind,n,pos,point:i=>Array.from(pos.subarray(3*i,3*i+3)),portals:[],detail:new Map(),
    next:new Uint32Array(n*2),fee:new Uint16Array(n*2),bits:new Uint8Array(n*2),alternative:new Uint8Array(n),
    tracks:new Uint32Array(n*2),oneWay:new Uint8Array(n),support:new Uint8Array(n)};
  rows.forEach(([,to=0,fee=0,flags=0],i)=>{g.next[2*i]=to;g.fee[2*i]=fee;g.bits[2*i]=flags;});
  return g;
}

test("narrow rest is a 0.30 second preference, not a stamina debit or a veto",()=>{
  const g=graph([[[0,910,0]],[[0,905,0],0,6500],[[0,900,0],1,6100]]);
  const a=buildCamp(g);
  g.support[1]=2;
  const b=buildCamp(g);
  assert.equal(b.minimum[2],6500);
  assert(Math.abs(b.normal.seconds[2]-a.normal.seconds[2]-.3)<.0001);
  assert.equal(b.need[b.normal.via[2]],6100);
  assert(campStep(b,b.normal.via[2]).narrow);
  const f=createCampFollower(g,{kind:7});
  const at=(t,stamina,movement="grounded")=>f.follow(g.point(1),{t,stamina,capacity:1,techniques:true,movement});
  assert(!at(0,.1).brace);
  assert(!at(.1,.11).brace);
  const cue=at(.2,.14);
  assert.equal(stepHint(cue),"贴墙回体");
  assert.equal(stepHint(cue,(_,en)=>en),"Brace & rest");
  assert(cue.shortage>0);
  assert(!at(.3,.80).brace);
  assert.equal(at(.4,.80,"rope"),null);
  assert(!at(.5,.1).brace);
});

test("a measured slope or resting point cannot be manufactured on an airborne or stale sample",()=>{
  const p=[2,943,4],s={t:0,movement:"grounded",stamina:.1};
  const first=updateRest(null,p,s,2,true);
  const braced=updateRest(first,p,{...s,t:.19,stamina:.13},2,true);
  assert(braced.braced);
  for (const movement of ["sprinting","climbing","off-ground","rope"]) {
    assert.equal(updateRest(braced,p,{...s,t:.21,movement,stamina:.14},2,true),null);
  }
  assert.equal(updateRest(braced,p,{...s,t:.21,heating:true},2,true),null);
  assert.equal(updateRest(braced,p,{...s,t:.21,techniques:false},2,true),null);
  assert(!updateRest(braced,p,{...s,t:.2,stamina:.14},1,true).braced);
  assert(!updateRest(braced,p,{...s,t:.45,stamina:.14},2,true).braced);
  assert(!updateRest(braced,[2,942.6,4],{...s,t:.25,stamina:.14},2,true).braced);
});

test("a reversible plateau can be crossed backwards to take an easier exit from a different station",()=>{
  const g=graph([[[0,904,0]],[[0,900,0],0,11900],[[1,900,0],1],[[2,900,0],0,5700]]);
  g.portals.push({u:2,v:3,bends:[[1.5,900,1]]});
  const net=buildCamp(g);
  assert.equal(net.areas,2);
  assert.equal(net.minimum[1],5700);
  assert.equal(net.to[net.normal.via[1]],2);
  assert.deepEqual(campStep(net,net.normal.via[2]).path[1],[1.5,900,1]);
  g.oneWay[2]=1;
  assert.equal(buildCamp(g).minimum[1],11900);
  g.oneWay[2]=0;
  g.bits[4]=1;
  assert.equal(buildCamp(g).minimum[1],11900);
  g.bits[4]=0;
  g.pos[3]=24;g.pos[5]=2092.5;
  g.pos[6]=26;g.pos[8]=2092.5;g.kind=8;
  assert.equal(buildCamp(g).minimum[1],11900);
});

test("normal speed, reduced bar and optional last push retain separate prices",()=>{
  const g=graph([[[0,906,0]],[[0,900,0],0,9500],[[9,900,0],0,8000]]);
  g.portals.push({u:1,v:2});
  const net=buildCamp(g);
  assert.equal(net.to[net.normal.via[1]],0);
  assert.equal(net.to[fastest(net,8500).via[1]],2);
  g.portals.length=0;g.bits[2]=32;g.fee[2]=10400;
  const push=buildCamp(g);
  assert.equal(push.minimum[1],10400);
  assert(push.finish[1]<10000);
  assert.equal(push.need[fastest(push,10000,true).via[1]],10400);
  for(const kind of [5,6,8]) {g.kind=kind;assert.equal(buildCamp(g).finish[1],10400);}
});

test("contact curves charge through hand bends and reject different trees or stage IDs",()=>{
  const g=graph([[[0,904,0]],[[0,902,0],0,2000]]);
  // attachContacts consumes the raw PTN3 before any graph has been built.
  delete g.detail;
  const spec={build:27441198,slot:139,stage:4,kind:7};
  const body=Buffer.alloc(68+64+4+5*2);
  body.write("PWC1");body.writeUInt32LE(60,4);
  for(const [at,name] of [[8,"PTG1"],[68,"PTX2"]]) {
    body.write(name,at);
    [spec.build,139,4,7,2].forEach((v,i)=>body.writeUInt32LE(v,at+4+i*4));
  }
  body.writeUInt32LE(2,68+24);
  body.set([0,1,1,0,1,0,0,0,0,0,156,156,255,255],132);
  const joined=attachContacts(g,body,spec,"0".repeat(64));
  assert.equal(joined.n,3);
  assert.equal(joined.fee[4],1750);
  assert.throws(()=>attachContacts(joined,body,spec,"0".repeat(64)));
  const net=buildCamp(joined);
  assert.equal(net.minimum[2],2000);
  assert.equal(campStep(net,net.normal.via[2]).path.length,3);
  assert.throws(()=>attachContacts(g,body,{...spec,slot:205},"0".repeat(64)));
  assert.throws(()=>attachContacts(g,body,spec,"1".repeat(64)));
  assert.throws(()=>attachContacts(g,body.subarray(0,-1),spec,"0".repeat(64)));
});

test("every published overview binds exactly one stage, source graph, and contact patch",()=>{
  const read=path=>readFileSync(new URL("../../data/maps/"+path,import.meta.url));
  const original=JSON.parse(read("ascent.27441198.json"));
  const index=JSON.parse(read("footing.27441198.json"));
  const archive=read("footing.27441198.pwo");
  const sha=body=>createHash("sha256").update(body).digest("hex");
  assert.equal(index.stages.length,208*5);
  let offset=0,feet=0;
  for (const [i,entry] of index.stages.entries()) {
    const row=original.stages[i];
    assert.equal(row.slot*5+row.stage,i);
    assert.equal(entry.graph,row.graph);
    const patch=read("footing/27441198/"+String(row.slot).padStart(3,"0")+"-"+row.stage+".pwc");
    assert.equal(entry.bytes,patch.length);
    assert.equal(entry.sha256,sha(patch));
    assert(entry.bytes<=524288 && entry.overviewBytes<=65536);
    const item=archive.subarray(offset,offset+entry.overviewBytes);
    assert.equal(entry.overview,sha(item));
    const route=readLiteRoute(gunzipSync(item,{maxOutputLength:262144}),{...row,build:27441198,source:row.sceneSha256});
    assert.equal(route.graphSha,row.graph);
    assert.equal(route.footingSha,entry.sha256);
    offset+=item.length;
    feet+=entry.feet;
  }
  assert.equal(offset,archive.length);
  assert(feet>22000000);
});
