import { test } from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { LITE_BUILD, selectLiteRoute, readLiteRoute, inflateLiteRoute,
  flightArc, priceLite, liteGuide } from "../src/platform-lite.js";
import { moveLabel, stepHint } from "../src/platform-lite-paint.js";

const pack = {
  sceneName:"Level_7", mapSlot:7, gameBuildId:"27441198", source:{sceneSha256:"c7".repeat(32)},
  route:{segments:["Shore","Roots","Mesa","Volcano","Volcano"].map((biome,index)=>({biome,index}))}
};
const spec = selectLiteRoute(pack,2);
function fixture(){
  const bytes = [];
  const nat = n => {
    while(n>=128){bytes.push(128|(n&127));n>>>=7}
    bytes.push(n);
  };
  const vec = (...v) => v.forEach(x=>nat(x<0 ? -2*x-1 : 2*x));
  // Walk, 3 m running jump, a short jump, a grab then a climb, an
  // uncertain gap and a step down. The approach feeder enters point 0.
  vec(0,0,0);
  bytes.push(0); vec(9000,0,0);
  bytes.push(5); vec(3000,0,0); nat(1800); bytes.push(8,3,15);
  bytes.push(5); vec(1100,0,0); nat(500); bytes.push(8,33,10);
  bytes.push(7); vec(2200,3400,0); nat(3800); bytes.push(0,2); nat(2); nat(1); nat(290);
  vec(70,86,0); vec(65,130,0);
  bytes.push(9,6); vec(0,0,0); vec(410,660,0);
  bytes.push(8); vec(900,500,0);
  bytes.push(16); vec(650,-1150,0);
  nat(0);vec(-4600,0,0);
  const header=Buffer.alloc(48,0xc7);
  header.write("PWL1");header.writeUInt32LE(LITE_BUILD,4);header.writeUInt16LE(7,8);
  header[10]=2;header[11]=3;header.writeUInt16LE(6,12);header.writeUInt16LE(1,14);
  return Buffer.concat([header,Buffer.from(bytes)]);
}
const route=readLiteRoute(fixture(),spec);

test("lightweight route identity binds the actual branch, build, scene, stage and source",()=>{
  assert.equal(spec.filename,"007-2.pwl");
  assert.equal(selectLiteRoute(pack,3).kind,5);
  assert.equal(selectLiteRoute(pack,4).kind,7);
  for(const override of [{gameBuildId:26542162},{sceneName:"Level_6"},{source:null},
                        {mapSlot:208},{route:{segments:[{index:2,biome:"Swamp"}]}}]){
    assert.equal(selectLiteRoute({...pack,...override},2),null);
  }
  const alternate={...pack,route:{segments:[{index:3,biome:"Swamp"},{index:4,biome:"Swamp"}]}};
  assert.equal(selectLiteRoute(alternate,3).kind,6);
  assert.equal(selectLiteRoute(alternate,4).kind,8);
  for(const override of [{build:26542162},{slot:8},{stage:3},{kind:4},{source:"c8".repeat(32)}]){
    assert.throws(()=>readLiteRoute(fixture(),{...spec,...override}));
  }
});

test("truncated, trailing, oversized and illegal segments are not guides", async()=>{
  const f=fixture();
  for(let i=0;i<f.length;i++)assert.throws(()=>readLiteRoute(f.subarray(0,i),spec));
  assert.throws(()=>readLiteRoute(Buffer.concat([f,Buffer.from([0])]),spec));
  for(const [at,b] of [[0,0],[4,0],[10,1],[12,255],[51,255],[57,1]]){
    const bad=Buffer.from(f);bad[at]=b;
    assert.throws(()=>readLiteRoute(bad,spec));
  }
  assert.deepEqual(await inflateLiteRoute(gzipSync(f),spec),route);
  await assert.rejects(inflateLiteRoute(gzipSync(Buffer.alloc(262145)),spec),/budget/);
  await assert.rejects(inflateLiteRoute(Buffer.alloc(65537),spec));
});

test("a sprint costs 18, normal takeoff costs 5 and the launch is paid once",()=>{
  const [s,h,g]=route.jumps;
  assert.deepEqual(route.steps.map(s=>s.type),["walk","sprint","hop","grab","inspect","down"]);
  assert.equal(priceLite(s).cost,1800);
  assert.equal(priceLite(h).cost,500);
  assert.equal(liteGuide(route,s.from,{movement:"sprinting"}).launch,1500);
  assert.equal(liteGuide(route,s.runway,{movement:"sprinting"}).launch,1800);
  assert.equal(liteGuide(route,[9,0,1],{movement:"sprinting"}).launch,1800);
  assert.equal(priceLite(s,{stamina:.17,extra:1}).shortage,100);
  assert.equal(priceLite(g,{stamina:.08,extra:.30}).shortage,0);
  const takeoff=liteGuide(route,s.from,{movement:"grounded",stamina:.08});
  const flying=liteGuide(route,flightArc(s)[8],{movement:"off-ground",previous:takeoff});
  assert.equal(takeoff.phase,"approach");
  assert.equal(flying.phase,"flight");
  assert.equal(flying.cost,0);
  assert.equal(flying.node,s.k);
  assert.ok(Math.abs(s.runway[0]-8.22)<1e-5);
  assert.equal(liteGuide(route,s.to,{movement:"grounded",previous:flying}).node,h.k);
  assert.equal(moveLabel(h),"可短跳");
});

test("a jump grab shows the first hold, not a flight to the resting ledge",()=>{
  const s=route.jumps[2];
  const air=flightArc(s);
  assert.equal(air.at(-1),s.path[s.grip]);
  assert.notDeepEqual(air.at(-1),s.to);
  assert.ok(s.proof.hand[1]>s.landing[1]);
  const g=liteGuide(route,s.from);
  const f=liteGuide(route,s.landing,{movement:"off-ground",previous:g});
  const w=liteGuide(route,s.path[2],{movement:"climbing",previous:f});
  assert.equal(g.cost,3800);
  assert.equal(f.cost,3300);
  assert.equal(w.phase,"wall");
  assert.equal(w.launch,0);
  assert.equal(w.cost,3300); // unresolved wall cannot claim partial savings
  assert.ok(w.risk>0);
  assert.match(moveLabel(s),/接墙/);
  assert.equal(stepHint(f),"抓住岩壁");
  assert.equal(liteGuide(route,s.to,{previous:w}).type,"inspect");
});

test("feeders point toward the main path, distant positions and rope motion hide it",()=>{
  assert.deepEqual(liteGuide(route,[-4,0,0]).to,[0,0,0]);
  assert.deepEqual(liteGuide(route,[0,0,0]).to,[6,0,0]);
  assert.equal(liteGuide(route,[50,0,0]),null);
  assert.equal(liteGuide(route,[0,0,0],{movement:"rope"}),null);
  assert.equal(liteGuide(route,[0,0,0],{movement:"off-ground"}),null);
  assert.equal(liteGuide(route,[NaN,0,0]),null);
  assert.equal(liteGuide(route,route.points.at(-1)),null);
  assert.ok(priceLite(route.steps[4]).risk);
  assert.equal(priceLite(route.steps[5]).cost,0);
});

test("only a proven high grip can make a particular jump affordable",()=>{
  const original=route.jumps[2];
  const s={...original,proof:{...original.proof,handoff:true},credit:420,aim:[13.5,2.2,0],cost:10300};
  const open=priceLite(s);
  assert.equal(open.cost,10300);
  assert.equal(open.highCost,9880);
  assert.ok(open.useHigh);
  assert.equal(priceLite(s,{stamina:.5}).useHigh,false);
  assert.equal(priceLite(s,{extra:.2}).useHigh,false);
  assert.equal(priceLite(s,{climbing:true}).highCost,null);
  const g=liteGuide({steps:[s],jumps:[s]},s.path[2],{movement:"climbing"});
  assert.ok(g.cost>0 && g.cost<9800);
  assert.equal(g.launch,0);
  const run=liteGuide(route,route.jumps[1].from,{movement:"sprinting"});
  assert.equal(stepHint(run),"松开冲刺");
});

test("one verified final boost may follow a high grab, without changing the ordinary price",()=>{
  const base=route.jumps[2];
  const step={...base,cost:10560,aim:[13.5,2.2,0],credit:281,flags:160,
    proof:{...base.proof,handoff:true,lip:50}};
  const plan=priceLite(step);
  assert.ok(plan.usePush && plan.useHigh);
  assert.equal(plan.required,9942);
  assert.equal(plan.cost,10560);
  assert.equal(plan.shortage,560);
  assert.ok(plan.risk>0);
  assert.match(stepHint({...plan,step,phase:"approach"}),/高抓＋末段攀跳/);
  for(const state of [{stamina:.9941},{techniques:false},{extra:.2},{climbing:true},{stamina:0}])
    assert.equal(priceLite(step,state).usePush,false);
  assert.equal(priceLite({...step,credit:0}).usePush,false);
  assert.equal(priceLite({...step,proof:{...step.proof,lip:0}}).usePush,false);
  const up={climbing:true,stamina:.01,remaining:.04,
    position:[step.to[0],step.to[1]-.4,step.to[2]]};
  assert.ok(priceLite(step,up).nearLip);
  for(const change of [{stamina:0},{extra:.2},{techniques:false},{position:step.landing},
      {position:[step.to[0]+.85,step.to[1]-.4,step.to[2]]}])
    assert.equal(priceLite(step,{...up,...change}).nearLip,false);
  assert.equal(priceLite({...step,cost:10200,credit:0}).usePush,true);
  assert.equal(priceLite({...step,proof:{...step.proof,ok:false}}).usePush,false);
});
