// PWL3 pairs a precomputed camp path with the base graph and its local
// contacts. PWL1/2 remain readable for previews and older data stores.
// Positions are Unity hip coordinates in metres. Project to viewer space once.
export const LITE_BUILD = 27441198;
export const LITE_KINDS = ["shore","tropics","roots","mesa","alpine","caldera","swamp","kiln","temple"];
const G = 19, V0 = 5.72;
const requireData = ok => { if (!ok) throw new Error("Invalid lightweight stage"); };
const distance = (a,b) => Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
const unit = x => Math.max(0,Math.min(1,x));
const lerp = (a,b,t) => [a[0]+t*(b[0]-a[0]),a[1]+t*(b[1]-a[1]),a[2]+t*(b[2]-a[2])];

export function selectLiteRoute(pack, stage) {
  const slot = pack?.mapSlot;
  const source = pack?.source?.sceneSha256;
  if (String(pack?.gameBuildId)!==String(LITE_BUILD) || !Number.isInteger(slot) || slot<0 || slot>=208
      || pack.sceneName!=="Level_"+slot || !Number.isInteger(stage) || stage<0 || stage>4
      || !/^[a-f0-9]{64}$/.test(source || "")) return null;
  const segment = pack.route?.segments?.find(s => s.index === stage);
  const biome = String(segment?.biome || "").toLowerCase();
  const expected = stage === 4 ? ({ volcano: "kiln", swamp: "temple" })[biome]
    : stage === 3 && biome === "volcano" ? "caldera" : biome;
  const kind = LITE_KINDS.indexOf(expected);
  if (kind<0 || Math.floor((kind+1)/2)!==stage) return null;
  const filename = String(slot).padStart(3,"0")+"-"+stage+".pwl";
  return { build: LITE_BUILD, slot, stage, kind, source, filename, key: source+"/"+filename };
}

export async function inflateStage(bytes, compressedLimit, expandedLimit) {
  requireData(bytes.byteLength>0 && bytes.byteLength<=compressedLimit);
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if ((length+=value.length)>expandedLimit) {
        await reader.cancel();
        throw new Error("Stage exceeds route budget");
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const raw = new Uint8Array(length);
  let n = 0;
  for (const block of chunks) { raw.set(block,n); n+=block.length; }
  return raw;
}

export async function inflateLiteRoute(bytes,spec) {
  return readLiteRoute(await inflateStage(bytes,65536,262144),spec);
}

export async function loadLiteRoute(base, spec, signal) {
  const response = await fetch(new URL(spec.filename,base),{ signal, credentials: "same-origin" });
  requireData(response.ok && Number(response.headers.get("Content-Length") || 0)<=65536);
  return inflateLiteRoute(await response.arrayBuffer(), spec);
}

export function readLiteRoute(bytes,spec) {
  if (bytes instanceof ArrayBuffer) bytes=new Uint8Array(bytes);
  requireData(bytes instanceof Uint8Array && bytes.length>=48 && bytes.length<=262144);
  const header = new DataView(bytes.buffer,bytes.byteOffset,48);
  const build = header.getUint32(4,true), slot = header.getUint16(8,true);
  const stage = bytes[10], kind = bytes[11];
  const n = header.getUint16(12,true), count = header.getUint16(14,true);
  const source = Array.from(bytes.subarray(16,48),b => b.toString(16).padStart(2,"0")).join("");
  const camp=header.getUint32(0,true)===0x334c5750;
  const paired=camp || header.getUint32(0,true)===0x324c5750;
  requireData((paired || header.getUint32(0,true)===0x314c5750) && build===LITE_BUILD && slot<208
    && kind<9 && (kind+1>>1)===stage && n>0 && n<=8192 && count<=8192
    && spec.build===build && spec.slot===slot && spec.stage===stage && spec.kind===kind
    && spec.source===source);
  const graphSha=paired ? Array.from(bytes.subarray(48,80),b=>b.toString(16).padStart(2,"0")).join("") : null;
  const footingSha=camp ? Array.from(bytes.subarray(80,112),b=>b.toString(16).padStart(2,"0")).join("") : null;
  let cursor=camp ? 112 : paired ? 80 : 48;
  const byte = () => { requireData(cursor<bytes.length); return bytes[cursor++]; };
  function nat() {
    let value=0;
    for (let s=0;s<=21;s+=7) {
      const v=byte();
      value|=(v&127)<<s;
      if (!(v&128)) return value;
    }
    throw new Error("Invalid stage integer");
  }
  function signed() { const v=nat(); return (v>>>1)^-(v&1); }
  function vec(origin, mul=1000) {
    const p=[origin[0]+signed()/mul,origin[1]+signed()/mul,origin[2]+signed()/mul];
    requireData(Math.abs(p[0])<=501 && p[1]>=-51 && p[1]<=1501 && p[2]>=-1001 && p[2]<=3001);
    return p;
  }
  const points = [vec([0,0,0])], steps=[], feeders=[], jumps=[];
  for (let k=0;k<n;k++) {
    const code=byte(), mask=camp ? code&31 : code, from=points[k], to=vec(from);
    const cost=mask&1 ? nat() : 0, flags=mask&1 || camp && (code&32) ? byte() : 0;
    requireData(!camp || !(code&32) || (!cost && flags>0 && flags<4));
    requireData(!(mask & ~31) && cost<=65535 && Boolean(cost)===Boolean(mask&1)
      && !(flags&20) && (!(mask&24) || mask===8 || mask===16) && (!(mask&6) || cost>0));
    const path=[from];
    let grip=0, ms=0, aim=null, credit=0, ladder=false;
    if (mask&2) {
      const code=byte(), bends=nat();
      requireData(bends<=2047 && !(code & (kind===8 ? ~31 : ~34)));
      ladder=Boolean(code&1);
      if (code&2) {
        grip=nat(); ms=nat();
        requireData(grip>0 && grip<=bends && ms>=100 && ms<=300 && cost>500 && !(flags&8));
      }
      if (code&32) {
        aim=vec(from,100); credit=nat();
        requireData(credit>=100 && credit<=675 && distance(aim,from)<=5.01);
      }
      for (let i=0;i<bends;i++) path.push(vec(path[path.length-1],camp ? 1000 : 100));
    }
    path.push(to);
    const jump=Boolean((flags&8) || grip);
    requireData((!(flags&8) || cost===500 || cost===1800)
      && (mask&4 ? kind===3 && jump : camp || kind!==3 || !jump));
    let proof=null;
    if (mask&4) {
      const f=byte(), margin=byte();
      requireData(f<128 && margin<=30);
      proof={ ok:Boolean(f&1), align:Boolean(f&2), nearLimit:Boolean(f&4), handoff:!(f&8),
        supported:!(f&16), extra:Boolean(f&32), adjusted:Boolean(f&64), margin };
      if (grip) {
        const hip=vec(path[grip],100000);
        requireData(distance(hip,path[grip])<.009);
        proof.hand=vec(hip);
        requireData(distance(proof.hand,hip)<1.4);
        path[grip]=hip;
        proof.lip=flags&32 ? [90,70,50,35][flags>>6] : 0;
      }
    }
    const type = grip ? "grab" : jump ? cost===1800 ? "sprint" : "hop"
      : mask&8 ? "inspect" : mask&16 ? "down" : cost ? to[1]-from[1]>1 ? "climb" : "move" : "walk";
    const step={ k,from,to,path,cost,flags,type,grip,ms,aim,credit,ladder,proof,jump };
    if (camp) {
      step.narrow=Boolean(code&64);
      step.braced=Boolean(code&128);
      step.unconfirmed=kind===3 && jump && !proof;
    }
    if (jump) {
      if (!grip) {
        const discriminant=V0*V0-2*G*(to[1]-from[1]);
        requireData(discriminant>=0);
        step.ms=Math.round(1000*(V0+Math.sqrt(discriminant))/G);
      }
      step.landing=path[grip || path.length-1];
      step.drop=!grip && from[1]-to[1]>3.5;
      if (type==="sprint") {
        const u=to[0]-from[0], v=to[2]-from[2], run=Math.hypot(u,v);
        requireData(run>.05);
        step.runway=[from[0]-.78*u/run,from[1],from[2]-.78*v/run];
      }
      jumps.push(step);
    }
    steps.push(step);
    points.push(to);
  }
  let into=0;
  for (let m=0;m<count;m++) {
    into+=nat();
    requireData(into<=n);
    const to=points[into], from=vec(to);
    requireData(distance(from,to)<10.4);
    feeders.push({ k:into, from, to });
  }
  requireData(cursor===bytes.length);
  return {build,slot,stage,kind,source,points,steps,feeders,jumps,graphSha,...(camp?{footingSha}:{})};
}

// The first hold in a jumping grab is an airborne position. The resting
// ledge may be many metres above it. Never draw a jump straight to that ledge.
const arcs = new WeakMap();
export function flightArc(step) {
  if (!step.jump) return step.path;
  if (arcs.has(step)) return arcs.get(step);
  const t=step.ms/1000;
  const arc=step.grip ? step.path.slice(0,step.grip+1) : Array.from({length:17},(_,i)=>{
    const f=i/16, p=lerp(step.from,step.to,f);
    p[1]+=.5*G*t*t*f*(1-f);
    return p;
  });
  arcs.set(step,arc);
  return arc;
}

export function priceLite(step, state={}) {
  const { stamina=1, capacity=1, extra=0, airborne=false, climbing=false }=state;
  const paid=step.jump && (airborne || (climbing && step.grip));
  const launch=step.jump ? (step.type==="sprint" ? 1800 : 500) : 0;
  // The approach budget is 3 points for a complete runway and 15 for
  // takeoff. Discount run-up only for a sprint actually following that line.
  const running=state.movement==="sprinting" && step.runway && state.position;
  const remaining=running && closest(state.position,step.runway,step.from)<.25**2
    ? unit(distance(state.position,step.from)/.78) : 1;
  const debit=paid ? 0 : launch===1800 ? 1500+Math.ceil(300*remaining) : launch;
  // Meter a held wall from the current projection, without declaring a
  // rest between bends. Keep the ordinary estimate and optional grip separate.
  const wall=Math.ceil(Math.max(0,step.cost-launch)*unit(state.remaining ?? 1));
  const cost=wall+debit;
  const green=Math.round(10000*unit(stamina)), cap=Math.round(10000*unit(capacity));
  const bank=Math.round(10000*unit(extra));
  const shortage=Math.max(debit-green,cost-green-bank,0);
  const afterRest=Math.max(debit-cap,cost-cap-bank,0);
  const caution=Boolean(step.drop || step.unconfirmed || step.type==="inspect" || (step.flags&3)
    || step.proof && (!step.proof.ok || !step.proof.handoff || !step.proof.supported
        || step.proof.nearLimit || step.proof.margin<6));
  const risk=cost>0 && cost>=1.5*Math.max(1,cap+bank) ? 2 : shortage || caution ? 1 : 0;
  const highCost=step.grip && step.proof?.handoff && step.aim && step.credit && !climbing
    ? Math.max(debit,cost-step.credit) : null;
  // These are optional departure thresholds, not discounts on the ordinary
  // bill. The last tap needs at least 1 ordinary point and a proven paid lip.
  const valid=step.proof?.ok && step.proof.handoff && step.proof.supported && !(step.flags&3);
  const lip=valid && step.grip ? step.proof.lip || 0 : 0;
  const gain=Math.floor(lip*8.75)-100;
  const directHigh=state.techniques!==false && highCost!==null && valid && cost>green+bank && highCost<=green+bank && debit<=green;
  const allowLip=lip && state.techniques!==false && !bank && green>=debit+100;
  const pushAlone=allowLip && !climbing && !directHigh && shortage && cost-gain>=debit+100 && cost-gain<=green;
  // Only combine disjoint, verified beginning and end movements on a tall wall.
  const combo=Boolean(allowLip && !climbing && highCost!==null && highCost>green && cost-gain>green
    && step.to[1]-step.landing[1]>2.2 && highCost-gain<=green);
  const useHigh=Boolean(directHigh || combo);
  const usePush=Boolean(pushAlone || combo);
  const required=usePush ? (combo ? highCost : cost)-gain : useHigh ? highCost : cost;
  let nearLip=false;
  if (allowLip && climbing && state.position && shortage && green<=850) {
    const p=state.position, dy=step.to[1]-p[1], reach=Math.min(.72,lip/100+.12);
    nearLip=dy>.16 && dy<=lip/100+1e-6 && Math.hypot(step.to[0]-p[0],step.to[2]-p[2])<=reach
      && green<=Math.max(220,dy*875+60);
  }
  const release=step.jump && !step.runway && state.movement==="sprinting" && !paid;
  return { cost,launch:debit,wall,shortage,afterRest,risk,caution,highCost,useHigh,release,required,usePush,nearLip };
}

// Score only verified walk segments and supported endpoints. Including a
// straight segment between a takeoff and a landing would create a fake floor.
export function closest(p,a,b) {
  const dx=p[0]-a[0], dy=p[1]-a[1], dz=p[2]-a[2];
  const u=b[0]-a[0], v=b[1]-a[1], w=b[2]-a[2];
  const len=u*u+2*v*v+w*w;
  const t=len>1e-8 ? unit((dx*u+2*dy*v+dz*w)/len) : 0;
  return (dx-t*u)**2+2*(dy-t*v)**2+(dz-t*w)**2;
}

function nearestFloor(route,p,previous) {
  let best=2.45**2, node=-1, feeder=false;
  for (let k=0;k<route.points.length;k++) {
    const from=route.points[k];
    if (Math.abs(from[1]-p[1])>2 || Math.abs(from[0]-p[0])>2.6) continue;
    const d=closest(p,from,from);
    if (d<1e-7) return {node:k,feeder:false};
    if (d<best) { best=d; node=k; }
  }
  // A validated runway belongs to the launch, even when a nearby return
  // path intersects it in projection. Exact resting points above win.
  let runway=-1, apron=.22**2;
  for(const step of route.jumps){
    if(!step.runway || Math.abs(step.from[1]-p[1])>.2)continue;
    const d=closest(p,step.runway,step.from);
    if(d<apron){apron=d;runway=step.k}
  }
  if(runway>=0 && apron<=best)return {node:runway,feeder:false};
  function consider(segment, via) {
    const {from:a,to:b,k}=segment;
    if ((a[1]-p[1]>2 && b[1]-p[1]>2) || (p[1]-a[1]>2 && p[1]-b[1]>2)) return;
    const d=closest(p,a,b);
    if (d>=2.45**2) return;
    const value=d*(previous?.node===k ? .88 : 1)+(via ? .11 : 0);
    if (value+.0001>=best) return;
    best=value;
    node=via ? k : k+1;
    feeder=via;
  }
  for (const segment of route.steps) if (segment.type==="walk") consider(segment,false);
  for (const segment of route.feeders) consider(segment,true);
  return node<0 ? null : { node,feeder };
}

export function wallFraction(step,part,p,aboveGrip=false) {
  if(!step.grip && step.jump || step.grip && !aboveGrip && !step.proof?.handoff)return 1;
  let total=0,remaining=0;
  for(let i=step.grip;i<step.path.length-1;i++){
    const a=step.path[i],b=step.path[i+1],span=distance(a,b);
    total+=span;
    if(i>part)remaining+=span;
    else if(i===part && span>0){
      let forward=0;
      for(let j=0;j<3;j++)forward+=(p[j]-a[j])*(b[j]-a[j]);
      remaining+=span*(1-unit(forward/(span*span)));
    }
  }
  return total ? unit(remaining/total) : 1;
}

export function followMotion(step,p,movement) {
  const flight=movement==="off-ground";
  if (flight && !step.jump || !flight && step.jump && !step.grip) return null;
  const coords=flight ? flightArc(step) : step.path;
  let gap=flight ? 1.15**2 : 1.55**2;
  let part=-1;
  for (let i=flight ? 0 : step.grip;i+1<coords.length;i++) {
    const score=closest(p,coords[i],coords[i+1]);
    if (score<gap) { part=i; gap=score; }
  }
  return part<0 ? null : { gap,part };
}

// The caller resets previous when the target, stage or time range changes.
export function liteGuide(route,p,options={}) {
  if (!p || p.length!==3 || !p.every(Number.isFinite) || options.movement==="rope") return null;
  const { previous, movement }=options;
  const airborne=movement==="off-ground", climbing=movement==="climbing";
  const make=(step,phase,part=0) => ({
    type:step.type, node:step.k, step, from:step.from, to:step.to, phase, part,
    ...priceLite(step,{...options,airborne,climbing,position:p,
      remaining:climbing ? wallFraction(step,part,p) : 1})
  });
  if (climbing || airborne) {
    let hit=null;
    // Match the last takeoff before considering another nearby jump.
    const active=previous?.step;
    if (active && route.steps[active.k]===active && active.cost) {
      const sample=followMotion(active,p,movement);
      if (sample) hit={...sample,step:active};
    }
    if (!hit) {
      for (const step of (airborne ? route.jumps : route.steps)) {
        if (!step.cost || p[1]<Math.min(step.from[1],step.to[1])-2 || p[1]>Math.max(step.from[1],step.to[1])+2.5) continue;
        const sample=followMotion(step,p,movement);
        if (sample && (!hit || sample.gap<hit.gap)) hit={...sample,step};
      }
    }
    // Mid-flight, do not flip back to the last takeoff or debit it again.
    if (hit) return make(hit.step,airborne ? "flight" : "wall",hit.part);
    return null;
  }
  const floor=nearestFloor(route,p,previous);
  if (!floor) return null;
  const walk=to=>({type:"walk",node:floor.node,from:p,to,risk:0});
  let k=floor.node, here=p, walked=0;
  if (floor.feeder && distance(p,route.points[k])>1) return walk(route.points[k]);
  if (k===route.steps.length) return distance(p,route.points[k])>1 ? walk(route.points[k]) : null;
  for (;k<route.steps.length;k++) {
    const step=route.steps[k];
    if (step.type!=="walk") {
      // A bend just before the jump is not part of the runway.
      if (walked>3.3 || distance(p,step.from)>4.7) return walk(step.from);
      return make(step,"approach");
    }
    const span=distance(here,step.to);
    if (span>0 && walked+span>=6) return walk(lerp(here,step.to,(6-walked)/span));
    walked+=span;
    here=step.to;
  }
  return distance(p,here)>.8 ? walk(here) : null;
}
