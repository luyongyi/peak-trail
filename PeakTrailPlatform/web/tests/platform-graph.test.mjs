import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { LITE_BUILD, flightArc } from "../src/platform-lite.js";
import { readPlatformGraph, inflatePlatformGraph, nearestPlatform, graphGuide,
  graphStep, selectExit } from "../src/platform-graph.js";
import { stepHint } from "../src/platform-lite-paint.js";

const spec={build:LITE_BUILD,slot:144,stage:2,kind:3};

// Encode absolute metre coordinates into the same breadth-first, byte-planar
// parent deltas used by the desktop pack. No game files are needed in CI.
function encode(nodes, meta=spec) {
  const n=nodes.length, forks=nodes.filter(row=>row.alt);
  const size=36+13*n;
  const buf=Buffer.alloc(size+7*forks.length+4);
  const header=[0x334e5450,meta.build,meta.slot,meta.stage,meta.kind,n,n-1,0,forks.length];
  header.forEach((v,k)=>buf.writeUInt32LE(v,k*4));
  const word=(i,v)=>{buf[36+i]=v; buf[36+n+i]=v>>8;};
  const scale=meta.kind===8 ? 100 : 8;
  let at=0;
  nodes.forEach(({p,parent,fee=0,flags=0,alt},i)=>{
    const base=i ? nodes[parent].p : meta.kind===8 ? [7,0,2092.5] : [0,0,0];
    word(i,nodes.filter(row=>row.parent===i).length);
    word(i+2*n,Math.round((p[0]-base[0])*scale));
    word(i+4*n,Math.round((p[2]-base[2])*scale));
    const y=Math.round((p[1]-base[1])*100);
    word(i+6*n,y);
    word(i+8*n,y>>16);
    word(i+10*n,fee);
    buf[36+12*n+i]=flags|(alt ? 16 : 0);
    if (!alt) return;
    buf.writeUInt32LE(alt.dest,size+4*at);
    buf.writeUInt16LE(alt.fee??0,size+4*forks.length+2*at);
    buf[size+6*forks.length+at++]=alt.flags??0;
  });
  return buf;
}

test("merge connected walks while retaining the arclength around a bend and distinct hazard states",()=>{
  const g=readPlatformGraph(encode([
    {p:[0,1100,0]},
    {p:[0,1092,0],parent:0,fee:7000},
    {p:[-3,1092,0],parent:1},
    {p:[-3,1092,-4],parent:2},
    {p:[-3,1092,-5],parent:3,flags:1},
  ]),spec);
  assert.equal(g.platforms,3);
  assert.equal(g.ports,3);
  assert.equal(g.port[3],1);
  assert.equal(g.walk[3],7);
  assert.notEqual(g.platform[4],g.platform[3]);
  assert.equal(nearestPlatform(g,[0,1096,0]),-1,"vertical gap is not a floor");
  assert.equal(graphGuide(g,[0,1096,0],{movement:"climbing"}).cost,3500);
  assert.equal(graphGuide(g,g.point(3)).type,"walk");
});

test("the same large platform offers two exits according to current capacity",()=>{
  const g=readPlatformGraph(encode([
    {p:[0,10,0]},
    {p:[0,0,0],parent:0,fee:8500,alt:{dest:2}},
    {p:[10,0,0],parent:0,fee:6000},
  ]),spec);
  assert.equal(g.platform[1],g.platform[2]);
  assert.notEqual(g.port[1],g.port[2]);
  assert.equal(nearestPlatform(g,[5,0,0]),2,"standing on a secondary walk");
  assert.equal(selectExit(g,1,{capacity:1,stamina:1}),0);
  assert.equal(selectExit(g,1,{capacity:.6,stamina:.5}),1);
  assert.equal(graphGuide(g,g.point(1),{capacity:.6,stamina:.5}).type,"walk");
  assert.equal(graphGuide(g,g.point(1),{capacity:.6,stamina:.6,extra:.4}).type,"climb");
});

test("observed sprint is spent once and only on the initial dry walk",()=>{
  function choice(distance,cost=8500) {
    return readPlatformGraph(encode([
      {p:[0,3,0]},
      {p:[0,0,0],parent:0,fee:cost,alt:{dest:2}},
      {p:[distance,0,0],parent:0,fee:6000},
    ]),spec);
  }
  const g=choice(5);
  const state={movement:"sprinting",capacity:1,stamina:1};
  assert.equal(selectExit(g,1,{...state,movement:"grounded"}),0);
  assert.equal(selectExit(g,1,state),1,"use the fast approach to the easier climb");
  assert.equal(selectExit(g,1,{...state,techniques:false}),0,"unknown meter");
  assert.equal(selectExit(g,1,state,5),0,"the first five metres used the sprint window");
  const low=choice(5,7150);
  assert.equal(selectExit(low,1,{...state,stamina:.60}),0,"allow time to regain the five spent on approach");
  assert.equal(selectExit(low,1,{...state,stamina:.65}),1,"enough to run and climb without waiting");
});

test("Mesa pays once for the runway, no jump credit from the fallback graph",()=>{
  const g=readPlatformGraph(encode([{p:[3,0,0]},{p:[0,0,0],parent:0,fee:1800,flags:8}]),spec);
  const launch=graphGuide(g,g.point(1),{stamina:0,extra:1});
  assert.equal(launch.launch,1800);
  assert.equal(launch.shortage,1800);
  assert.equal(launch.risk,1);
  assert.equal(launch.step.proof,null);
  assert.equal(stepHint({...launch,unknownMeter:true},(cn,en)=>en),"Check stamina");
  const arc=flightArc(graphStep(g,2));
  const mid=graphGuide(g,arc[8],{previous:launch,movement:"off-ground"});
  assert.equal(mid.cost,0);
  assert.equal(mid.phase,"flight");
  assert.equal(graphGuide(g,arc[8],{movement:"rope"}),null);
  assert.equal(graphGuide(g,[0,NaN,1]),null);
});

test("never snap to the other ring of the citadel or a different floor on a tower",()=>{
  const temple={...spec,stage:4,kind:8};
  const g=readPlatformGraph(encode([{p:[25.1,900,2092.5]},
    {p:[25.1,896,2092.5],parent:0,fee:3500}],temple),temple);
  assert.equal(nearestPlatform(g,[25.1,896,2092.5]),1);
  assert.equal(nearestPlatform(g,[25.5,896,2092.5]),-1);
  assert.equal(nearestPlatform(g,[25.1,898,2092.5]),-1);
});

test("Citadel summit and curved rim use the desktop centimetre boundaries",()=>{
  const temple={...spec,stage:4,kind:8};
  const summit=readPlatformGraph(encode([
    {p:[25.8,1165.8,2092.5]},
    {p:[25,1165.7,2092.5],parent:0},
    {p:[25,1165.69,2092.5],parent:1}
  ],temple),temple);
  assert.equal(summit.platform[0],summit.platform[1]);
  assert.notEqual(summit.platform[1],summit.platform[2]);
  const rim=readPlatformGraph(encode([
    {p:[11,900,2110.5]},
    {p:[11.05,900,2110.5],parent:0},
    {p:[11.06,900,2110.5],parent:1}
  ],temple),temple);
  assert.equal(rim.platform[0],rim.platform[1]);
  assert.notEqual(rim.platform[1],rim.platform[2]);
});

test("unconnected ledges are optional hints only, with no walk or stamina estimate",()=>{
  const g=readPlatformGraph(encode([
    {p:[0,7,1]},
    {p:[0,4,1],parent:0,fee:2700},
    {p:[0,3,-1],parent:0,fee:4150},
  ]),spec);
  const options={movement:"climbing",yaw:0};
  const guide=graphGuide(g,[0,0,0],options);
  assert.equal(guide.type,"ledge");
  assert.equal(guide.risk,1);
  assert.equal(guide.to[1],4);
  assert.equal(guide.cost,undefined);
  assert.equal(guide.step,undefined);
  assert.equal(graphGuide(g,[0,0,0],{movement:"off-ground"}),null);
  assert.equal(graphGuide(g,[0,0,0],{movement:"rope"}),null);
  assert.equal(graphGuide(g,[0,0,0],{movement:"grounded",yaw:180}),null);
  assert.equal(graphGuide(g,[0,4,-4],{movement:"grounded",yaw:0})?.phase,"nearby");
  const pit={...spec,kind:7,stage:4};
  assert.equal(graphGuide(readPlatformGraph(encode([{p:[0,820,1]}],pit),pit),[0,816,0],options),null);
});

test("cyclic optional transfers cannot hang the goal labeling pass",()=>{
  const g=readPlatformGraph(encode([{p:[0,4,0]},
    {p:[0,0,0],parent:0,fee:3500,alt:{dest:2}},
    {p:[1,0,0],parent:0,fee:4500,alt:{dest:1}},
  ]),spec);
  assert.equal(g.cycles,1);
  assert.ok([...g.remaining].every(Number.isFinite));
  assert.equal(graphGuide(g,g.point(1)).type,"climb");
});

test("reject edited or cross-stage graphs before following them",async()=>{
  const data=encode([{p:[0,0,0]},{p:[2,0,0],parent:0}]);
  const file=gzipSync(data);
  const hash=createHash("sha256").update(file).digest("hex");
  assert.equal((await inflatePlatformGraph(file,spec,hash)).platforms,1);
  await assert.rejects(inflatePlatformGraph(file,spec,"0".repeat(64)));
  assert.throws(()=>readPlatformGraph(data,{...spec,slot:145}));
  assert.throws(()=>readPlatformGraph(data.subarray(0,-1),spec));
  const corrupt=Buffer.from(data);
  corrupt[36]=255;
  assert.throws(()=>readPlatformGraph(corrupt,spec));
});
