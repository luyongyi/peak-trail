// PTN3 uses the same surveyed contacts as the local navigator. Read it
// off the render thread. PWL2 keeps its legacy off-course-only fallback.
import { LITE_BUILD, inflateStage, closest, followMotion, priceLite, wallFraction } from "./platform-lite.js";

function check(ok) { if (!ok) throw new Error("Invalid stage graph"); }
const metres=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
const band=(g,i)=>g.bits[2*i]&3;
const speed=2.2, recovery=2000;
const runSpeed=5, runDrain=500; // metres/s and 1/100 of a point per second
const gate=(value,def)=>Number.isFinite(value) ? Math.round(Math.max(0,Math.min(1,value))*10000) : def;

export async function loadPlatformGraph(base,spec,sha,options) {
  check(/^[a-f\d]{64}$/.test(sha) && /^\d{3}-[0-4]\.pwl$/.test(spec.filename));
  const url=new URL(spec.filename.replace(/pwl$/,"ptn"),base);
  check(url.origin===self.location.origin);
  const response=await fetch(url,{credentials:"same-origin"});
  check(response.ok && Number(response.headers.get("Content-Length") || 0)<=524288);
  return inflatePlatformGraph(await response.arrayBuffer(),spec,sha,options);
}

export async function inflatePlatformGraph(bytes,spec,sha,options) {
  check(bytes.byteLength>0 && bytes.byteLength<=524288);
  const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",bytes));
  check(Array.from(digest,x=>x.toString(16).padStart(2,"0")).join("")===sha);
  return readPlatformGraph(await inflateStage(bytes,524288,5242880),spec,options);
}

// Unity resolves the Citadel walls and summit in single precision. At
// exactly 1165.70 m or at the rim, a double comparison can split one walk.
const f32=Math.fround, centimetre=f32(.01);
const crown=f32(1165.7), innerRadius2=f32(f32(18.45)**2);
export function ring(p) {
  const y=f32(p[1]);
  if (y<=806.5 || y>=crown) return 0;
  const x=f32(f32(p[0])-7), z=f32(f32(p[2])-2092.5);
  const r=f32(f32(x*x)+f32(z*z));
  return r>=41**2 ? 0 : r<innerRadius2 ? 1 : 2;
}

export function readPlatformGraph(bytes,spec,{raw=false}={}) {
  if (bytes instanceof ArrayBuffer) bytes=new Uint8Array(bytes);
  check(bytes instanceof Uint8Array && bytes.byteLength>=53 && bytes.byteLength<=5242880);
  const data=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const u32=at=>data.getUint32(at,true), u16=at=>data.getUint16(at,true);
  const kind=u32(16), n=u32(20), start=u32(24), alts=u32(32);
  check(u32(0)===0x334e5450 && u32(4)===spec.build && spec.build===LITE_BUILD &&
    u32(8)===spec.slot && spec.slot<208 && u32(12)===spec.stage && spec.stage===((kind+1)>>1) &&
    kind===spec.kind && kind<9 && n>0 && n<=250000 && start<n && u32(28)===0 && alts<n);
  const ext=36+13*n;
  let at=ext+7*alts;
  check(at+4<=bytes.length);
  const pos=new Float32Array(3*n), next=new Uint32Array(2*n), alternative=new Uint8Array(n);
  const fee=new Uint16Array(2*n), bits=new Uint8Array(2*n), tracks=new Uint32Array(2*n);
  const word=i=>bytes[36+i]|(bytes[36+i+n]<<8);
  const point=i=>[pos[3*i],pos[3*i+1],pos[3*i+2]];
  let end=1, a=0;
  // Decode all parent-relative offsets in integer coordinates before scaling.
  for (let i=0;i<n;i++) {
    const e=2*i, parent=next[e], stop=end+word(i);
    check(i<end && stop<=n);
    for (;end<stop;end++) next[end*2]=i;
    pos[3*i]=pos[3*parent]+(word(i+2*n)<<16>>16);
    pos[3*i+2]=pos[3*parent+2]+(word(i+4*n)<<16>>16);
    pos[3*i+1]=pos[3*parent+1]+(word(i+6*n)|(word(i+8*n)<<16));
    fee[e]=word(i+10*n);
    const f=bytes[36+12*n+i];
    bits[e]=f&~16;
    check(!(f&4) && (i || (!f && !fee[e])));
    if (f&16) {
      check(i && a<alts);
      const j=u32(ext+4*a);
      next[e+1]=j;
      fee[e+1]=u16(ext+4*alts+2*a);
      bits[e+1]=bytes[ext+6*alts+a++];
      check(j<n && j!==i && j!==parent && !(bits[e+1]&20));
      alternative[i]=1;
    }
  }
  check(a===alts && end===n);
  const scale=kind===8 ? centimetre : .125;
  for (let i=0;i<pos.length;i+=3) {
    check(Math.abs(pos[i])<=32768 && Math.abs(pos[i+2])<=32768);
    pos[i]=f32(pos[i]*scale)+(kind===8 ? 7 : 0);
    pos[i+1]*=centimetre;
    pos[i+2]=f32(pos[i+2]*scale)+(kind===8 ? 2092.5 : 0);
    check(Math.abs(pos[i])<=500 && pos[i+1]>=-50 && pos[i+1]<=1500 && pos[i+2]>=-1000 && pos[i+2]<=3000);
  }
  const count=u32(at);
  at+=4;
  check(count<=n*2);
  for (let t=0;t<count;t++) {
    check(at+11<=bytes.length);
    const e=u32(at), code=bytes[at+4], catchAt=u16(at+5), ms=u16(at+7), turns=u16(at+9);
    check(e>=2 && e<n*2 && (!(e&1) || alternative[e>>1]) && !tracks[e] && fee[e] &&
      !(code & (kind===8 ? ~31 : ~34)) && turns<=2047 && (code&2 ?
        catchAt && catchAt<=turns && ms>=100 && ms<=300 && fee[e]>500 && !(bits[e]&8) : !catchAt && !ms));
    tracks[e]=at;
    at+=11+(code&32 ? 8 : 0)+turns*6;
  }
  check(at===bytes.length);
  const g={kind,n,start,pos,point,fee,bits,next,alternative,tracks,data};
  // The complete graph uses both exits, including alternate exits which
  // could cycle in a greedy tree. The reverse policy resolves these safely.
  if (!raw) buildPlatforms(g);
  return g;
}

// Samples represent positions, not decisions. Merge only proven walk edges.
// At a decision the exact approach length matters, even on one large plateau.
function buildPlatforms(g) {
  const {n,point,fee,bits,next,alternative,kind}=g;
  const platform=new Uint32Array(n), port=new Uint32Array(n), walk=new Float32Array(n);
  for (let i=0;i<n;i++) platform[i]=i;
  function root(i) {
    while (i!==platform[i]) { platform[i]=platform[platform[i]]; i=platform[i]; }
    return i;
  }
  let platforms=n, ports=1, links=0;
  for (let i=1;i<n;i++) {
    port[i]=i;
    for (let k=0;k<=alternative[i];k++) {
      const e=2*i+k, j=next[e];
      if (fee[e] || (bits[e]&~3) || (bits[e]&3)!==band(g,j) || kind===8 && ring(point(i))!==ring(point(j))) continue;
      const u=root(i), v=root(j);
      if (u!==v) { platform[Math.max(u,v)]=Math.min(u,v); platforms--; }
      if (!k && !alternative[i]) {
        port[i]=port[j];
        walk[i]=walk[j]+metres(point(i),point(j));
      }
    }
    if (i===port[i]) { ports++; links+=1+alternative[i]; }
  }
  const remaining=new Float64Array(n);
  Object.assign(g,{platform,port,walk,remaining,platforms,ports,links,cycles:0});
  // Label the graph once from the goal. Only decisions need predecessors.
  const heads=new Uint32Array(n), pending=new Uint8Array(n), sibling=new Uint32Array(2*n);
  const queue=new Uint32Array(ports);
  for (let i=1;i<n;i++) {
    platform[i]=root(i);
    if (i!==port[i]) continue;
    for (let k=0;k<=alternative[i];k++) {
      const e=2*i+k, j=port[next[e]];
      sibling[e]=heads[j]; heads[j]=e; pending[i]++;
    }
  }
  let read=0, write=1, cursor=1;
  function estimate(e) {
    const j=next[e], time=walk[j]/speed, dry=band(g,j)===0 ? time : 0;
    const payment=fee[e];
    if (payment>=30000) return Infinity;
    return remaining[port[j]]+movingTime(g,e)+time+Math.max(0,payment/recovery-Math.max(0,dry-1))+
      (bits[e]&3)*6+band(g,j)*time+Math.max(0,payment-10000)*.009;
  }
  while (read<ports) {
    if (read===write) {
      // Parents always precede children. Disable only a cyclic alternative.
      while (cursor<n && !pending[cursor]) cursor++;
      check(cursor<n && alternative[cursor] && pending[cursor]===1);
      alternative[cursor]=pending[cursor]=0;
      queue[write++]=cursor;
      g.cycles++;
    }
    const i=queue[read++];
    if (i) remaining[i]=Math.min(estimate(i*2),alternative[i] ? estimate(i*2+1) : Infinity);
    for (let e=heads[i];e;e=sibling[e]) {
      const u=e>>1;
      if (pending[u] && !--pending[u]) queue[write++]=u;
    }
  }
}

function movingTime(g,e) {
  const d=metres(g.point(e>>1),g.point(g.next[e])), fee=g.fee[e];
  if (!fee) return d/speed;
  if (g.bits[e]&8) return fee===1800 ? .42+d/5 : .25+d/4;
  return .2+Math.max(d/(4*.4/1.4),fee/1000);
}

// One contact can have a walking exit, a paid exit, or two approaches
// with different requirements. Price the next few transfers with the
// observed pools, then attach the label all the way to the same camp.
export function selectExit(g,i,options={},approach=0) {
  if (!g.alternative[i]) return 0;
  const {next,bits,fee,walk,port,remaining}=g;
  const cap=gate(options.capacity,10000), amount=Math.min(cap,gate(options.stamina,cap));
  const extra=gate(options.extra,0);
  function score(first) {
    let u=i, k=first, regular=amount, bonus=extra, delay=regular>0 ? 1 : 2, time=0, risk=0;
    // Carry a single second of observed sprint through every compressed
    // walk in this prefix. Re-evaluate from actual telemetry next sample.
    let runway=options.movement==="sprinting" && options.techniques!==false ? 1 : 0;
    function onFoot(length,clear) {
      const run=clear && regular>=50 ? Math.min(length/runSpeed,runway,regular/runDrain) : 0;
      if (run>0) {
        runway-=run;
        regular=Math.max(0,regular-run*runDrain);
        delay=regular>0 ? 1 : 2;
      }
      const duration=Math.max(0,length-run*runSpeed)/speed;
      time+=duration+run;
      if (!clear) { runway=0; return; }
      regular=Math.min(cap,regular+Math.max(0,duration-delay)*recovery);
      delay=Math.max(0,delay-duration);
    }
    onFoot(approach,!band(g,u));
    for (let depth=0;depth<4 && u;depth++) {
      const e=u*2+k, hazard=bits[e]&3, dest=next[e], cost=fee[e];
      if (cost>=30000) return {risk:Infinity,time:Infinity};
      risk+=hazard*6;
      if (cost) {
        runway=0;
        // Jump launch must come from ordinary stamina, even with bonus.
        const grab=g.tracks[e] && (g.data.getUint8(g.tracks[e]+4)&2);
        const launch=bits[e]&8 ? cost : grab ? 500 : 0;
        const need=Math.max(launch,cost-bonus);
        const restore=hazard ? 0 : Math.max(0,Math.min(cap,need)-regular);
        if (restore>0) { time+=delay+restore/recovery; regular+=restore; }
        const deficit=Math.max(0,need-regular);
        if (deficit>0) risk+=150+deficit*.06;
        if (launch && g.pos[3*u+1]-g.pos[3*dest+1]>3.5) risk+=8;
        const spend=Math.min(bonus,Math.max(0,cost-regular));
        regular=Math.max(0,regular-cost);
        bonus-=spend;
        time+=movingTime(g,e)+spend*.00025;
        delay=regular>0 ? 1 : 2;
      } else onFoot(metres(g.point(u),g.point(dest)),!hazard);
      onFoot(walk[dest],!hazard && !band(g,dest));
      risk+=band(g,dest)*walk[dest]/speed;
      u=port[dest]; k=0;
      if (g.alternative[u]) break;
    }
    return {risk,time:time+risk+remaining[u]};
  }
  const a=score(0),b=score(1);
  if (!Number.isFinite(b.time)) return 0;
  if (!Number.isFinite(a.time) || b.risk+120<a.risk) return 1;
  return b.risk<=a.risk+.01 && b.time+1.15<a.time ? 1 : 0;
}

export function graphStep(g,e) {
  const {data}=g, i=e>>1;
  const from=g.point(i), to=g.point(g.next[e]), path=[from], cost=g.fee[e], flags=g.bits[e];
  let at=g.tracks[e], ladder=false, grip=0, ms=0, aim=null, credit=0;
  if (at) {
    const code=data.getUint8(at+4), turns=data.getUint16(at+9,true);
    ladder=Boolean(code&1);
    grip=data.getUint16(at+5,true);
    ms=data.getUint16(at+7,true);
    at+=11;
    function point() {
      const p=from.map((v,d)=>v+data.getInt16(at+2*d,true)*.01);
      at+=6;
      return p;
    }
    if (code&32) { aim=point(); credit=data.getUint16(at,true); at+=2; }
    for (let b=0;b<turns;b++) path.push(point());
  }
  const detail=g.detail?.get(e);
  if (detail) {
    path.push(...detail.bends);
    ({grip,ms,aim,credit}=detail);
  }
  path.push(to);
  const jump=Boolean(grip || (flags&8));
  const type=grip ? "grab" : jump ? cost===1800 ? "sprint" : "hop"
    : cost ? to[1]-from[1]>1 ? "climb" : "move" : "walk";
  // Only the paired overview carries the extra Mesa jump evidence.
  // A graph edge alone cannot award a technique credit.
  const step={k:i,edge:e,path,from,to,cost,flags,type,ladder,grip,ms,aim,credit,jump,proof:null,branch:true};
  if (detail?.entry) { step.entry=detail.entry; step.hold=detail.hold; }
  if (g.support) {
    step.narrow=Boolean(g.support[g.next[e]]);
    step.braced=Boolean(g.support[i]);
  }
  if (jump) {
    if (!grip) step.ms=Math.round(1000*(5.72+Math.sqrt(Math.max(0,5.72**2-38*(to[1]-from[1]))))/19);
    step.landing=path[grip || path.length-1];
    step.drop=!grip && from[1]-to[1]>3.5;
    if (type==="sprint") {
      const dx=to[0]-from[0], dz=to[2]-from[2], d=Math.hypot(dx,dz);
      if (d>.05) step.runway=[from[0]-.78*dx/d,from[1],from[2]-.78*dz/d];
    }
  }
  return step;
}

// Index only real standing coordinates and traversable walking segments.
// Paid edges are deliberately excluded from this floor index.
const tile=x=>Math.floor(x/5);
const key=(x,y,z)=>((x+128)*512+y+32)*1024+z+256;

function floorIndex(g) {
  const groups=new Map();
  for (let i=0;i<g.n;i++) for (let k=0;k<=g.alternative[i];k++) {
    const e=i*2+k;
    if (k && g.fee[e]) continue; // Primary already indexes the standing point.
    const j=g.fee[e] ? i : g.next[e];
    const a=g.point(i).map(tile), b=g.point(j).map(tile);
    const volume=(1+Math.abs(a[0]-b[0]))*(1+Math.abs(a[1]-b[1]))*(1+Math.abs(a[2]-b[2]));
    check(volume<=256);
    for (let x=Math.min(a[0],b[0]);x<=Math.max(a[0],b[0]);x++)
    for (let y=Math.min(a[1],b[1]);y<=Math.max(a[1],b[1]);y++)
    for (let z=Math.min(a[2],b[2]);z<=Math.max(a[2],b[2]);z++) {
      const tag=key(x,y,z);
      if (!groups.has(tag)) groups.set(tag,[]);
      groups.get(tag).push(e);
    }
  }
  return groups;
}

export function nearestPlatform(g,p,previous) {
  const grid=g.grid??=floorIndex(g);
  let best=2.45**2, node=-1;
  const side=g.kind===8 && ring(p);
  for (let x=tile(p[0]-2.45);x<=tile(p[0]+2.45);x++)
  for (let y=tile(p[1]-1.75);y<=tile(p[1]+1.75);y++)
  for (let z=tile(p[2]-2.45);z<=tile(p[2]+2.45);z++) {
    const list=grid.get(key(x,y,z));
    if (!list) continue;
    for (const e of list) {
      const i=e>>1, a=g.point(i);
      if (side && ring(a) && ring(a)!==side) continue;
      const d=closest(p,a,a);
      if (d<1e-7) return i;
      if (d<best) { node=i; best=d; }
      if (!i || g.fee[e]) continue;
      const j=g.next[e], b=g.point(j);
      if (side && ring(b) && ring(b)!==side) continue;
      // A player between two taps has already committed to the walk, even
      // if the departure tap also offered a more direct climb.
      const score=closest(p,a,b)*(previous?.node===j ? .90 : 1);
      if (score+.0001<best) { best=score; node=j; }
    }
  }
  return node;
}

// Outside a proved transfer the graph can locate a surveyed ledge but
// cannot certify the approach. Never turn this into a walk, a paid edge,
// a stamina discount or a mid-air stop. The renderer shows one open ring.
export function nearbyLedge(g,p,{movement,yaw,previous}={}) {
  const wall=movement==="climbing";
  if (!wall && movement!=="grounded" && movement!=="sprinting") return null;
  if (g.kind===7 || !p?.every(Number.isFinite) || p.length!==3) return null;
  const low=g.kind===5 ? 796.07 : g.kind===6 ? 777 : -Infinity;
  if (p[1]<=low) return null;
  const side=g.kind===8 && ring(p);
  const grid=g.grid??=floorIndex(g);
  const hasYaw=Number.isFinite(yaw), angle=hasYaw ? yaw*Math.PI/180 : 0;
  const ux=Math.sin(angle),uz=Math.cos(angle);
  const span=wall ? 2.2 : 5.4;
  let node=-1,best=Infinity;
  for(let x=tile(p[0]-span);x<=tile(p[0]+span);x++)
  for(let y=tile(p[1]-.7);y<=tile(p[1]+(wall ? 6.5 : .7));y++)
  for(let z=tile(p[2]-span);z<=tile(p[2]+span);z++) {
    const list=grid.get(key(x,y,z));
    if (!list) continue;
    for (const e of list) {
      const i=e>>1;
      if ((e&1) || band(g,i) || !Number.isFinite(g.remaining[g.port[i]])) continue;
      const dx=g.pos[3*i]-p[0], rise=g.pos[3*i+1]-p[1], dz=g.pos[3*i+2]-p[2];
      if (wall ? rise<.24 || rise>6.5 : Math.abs(rise)>.64) continue;
      const d=Math.hypot(dx,dz);
      if (d>(wall ? Math.min(span,1.4+.15*rise) : span) || d<.08) continue;
      const dot=hasYaw ? (dx*ux+dz*uz)/d : 0;
      if (hasYaw && (wall ? d>.4 && dot<-.15 : dot<.45)) continue;
      if (g.kind===8 && side!==ring(g.point(i))) continue;
      const keep=previous?.type==="ledge" && previous.node===i;
      const score=d+(wall ? .48 : 2)*Math.abs(rise)-(wall ? .64 : 1.3)*dot-(keep ? .7 : 0);
      if (score<best) { best=score; node=i; }
    }
  }
  if (node<0) return null;
  return {type:"ledge",phase:wall ? "wall" : "nearby",node,from:p,to:g.point(node),risk:1};
}

function activeTransfer(g,p,movement,previous) {
  const match=previous?.step;
  if (match?.branch) {
    const hit=followMotion(match,p,movement);
    if (hit) return {step:match,...hit};
  }
  let best=null;
  const {pos,next,fee}=g, jumps=movement==="off-ground";
  for (let i=1;i<g.n;i++) {
    for (let k=0;k<=g.alternative[i];k++) {
      const e=2*i+k;
      if (!fee[e] || fee[e]>=30000 || jumps && !(g.bits[e]&8) && !g.tracks[e]) continue;
      const a=i*3, b=next[e]*3;
      if (p[1]<Math.min(pos[a+1],pos[b+1])-2 || p[1]>Math.max(pos[a+1],pos[b+1])+2.5) continue;
      // Curved walls can turn around the tower, so only cull straight
      // segments by their horizontal bounding boxes.
      if (!g.tracks[e] && (p[0]<Math.min(pos[a],pos[b])-2 || p[0]>Math.max(pos[a],pos[b])+2 ||
          p[2]<Math.min(pos[a+2],pos[b+2])-2 || p[2]>Math.max(pos[a+2],pos[b+2])+2)) continue;
      const step=graphStep(g,e), hit=followMotion(step,p,movement);
      if (hit && (!best || hit.gap<best.gap)) best={step,...hit};
    }
  }
  return best;
}

export function graphGuide(g,p,options={}) {
  if (p?.length!==3 || !p.every(Number.isFinite) || options.movement==="rope") return null;
  const {previous,movement}=options;
  const climbing=movement==="climbing", airborne=movement==="off-ground";
  function paid(step,phase,part=0) {
    const price=priceLite(step,{...options,airborne,climbing,position:p,techniques:false,
      remaining:climbing ? wallFraction(step,part,p) : 1});
    const caution=step.jump && g.kind===3;
    return {type:step.type,node:step.k,from:step.from,to:step.to,step,phase,part,...price,
      risk:Math.max(price.risk,caution ? 1 : 0),caution:caution || price.caution};
  }
  if (climbing || airborne) {
    const hit=activeTransfer(g,p,movement,previous);
    return hit ? paid(hit.step,climbing ? "wall" : "flight",hit.part) : nearbyLedge(g,p,options);
  }
  const node=nearestPlatform(g,p,previous);
  if (node<0) return nearbyLedge(g,p,options);
  const walk=(to,risk=0)=>({type:"walk",node,from:p,to,risk});
  let i=node, a=g.point(i), length=metres(p,a), risk=band(g,i) ? 1 : 0;
  if (length>1.3 && g.fee[2*i]) return walk(a,risk);
  for (let depth=0;i && depth<128;depth++) {
    const k=selectExit(g,i,options,length);
    const e=i*2+k, j=g.next[e], b=g.point(j);
    if (g.fee[e]>=30000) return null;
    if (g.fee[e]) return length>3.3 || metres(p,a)>4.7 ? walk(a,risk) : paid(graphStep(g,e),"approach");
    risk=Math.max(risk,(g.bits[e]&3) ? 1 : 0);
    const d=metres(a,b);
    if (length+d>6 && d>0) return walk(a.map((v,k)=>v+(b[k]-v)*Math.max(0,6-length)/d),risk);
    length+=d;
    i=j;
    a=b;
  }
  return metres(p,a)>.8 ? walk(a,risk) : null;
}
