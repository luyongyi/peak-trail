// Live view of one camp graph. The main thread never owns the forest,
// search heap or spatial index, and requests contain no room identifiers.
import { buildCamp, campStep, distance, fastest, finishNeed } from "./platform-camp.js";
import { ring } from "./platform-graph.js";
import { closest, followMotion, priceLite, wallFraction } from "./platform-lite.js";

const finite=Number.isFinite;
const mix=(a,b,t)=>a.map((v,i)=>v+(b[i]-v)*t);
const cell=x=>Math.floor(x/4);
const key=(x,y,z)=>((x+130)*512+y+32)*1024+z+256;
const block=p=>key(cell(p[0]),cell(p[1]),cell(p[2]));

function add(map,tag,i) {
  let a=map.get(tag);
  if (!a) map.set(tag,a=[]);
  a.push(i);
}
function nearby(grid,p,h,left,right,visit) {
  for (let x=cell(p[0]-h);x<=cell(p[0]+h);x++)
  for (let y=cell(p[1]-left);y<=cell(p[1]+right);y++)
  for (let z=cell(p[2]-h);z<=cell(p[2]+h);z++) {
    const list=grid.get(key(x,y,z));
    if (list) for (const i of list) visit(i);
  }
}
function survey(net) {
  const {g,minimum,normal,src,need}=net;
  const floor=new Map(),wall=new Map();
  for (let i=0;i<g.n;i++) {
    if (!finite(minimum[i])) continue;
    add(floor,block(g.point(i)),i);
  }
  // A curved bridge can be further from both endpoints than a grid cell.
  // Index its bends in walking order. Never index a flight as a floor.
  for (const [k,path] of net.curves) {
    if (!finite(normal.seconds[src[k]])) continue;
    for (let j=1;j<path.length-1;j++) add(floor,block(path[j]),~k);
  }
  for (let k=0;k<net.arcs;k++) {
    if (!need[k] || !finite(normal.seconds[src[k]])) continue;
    const path=campStep(net,k).path;
    let last;
    for (let j=1;j<path.length;j++) {
      const a=path[j-1],b=path[j],n=Math.max(1,Math.ceil(distance(a,b)/1.8));
      for (let t=0;t<=n;t++) {
        const tag=block(t===0?a:t===n?b:mix(a,b,t/n));
        if (tag!==last) add(wall,tag,k);
        last=tag;
      }
    }
  }
  return {floor,wall};
}

function motion(net,grid,p,state,previous) {
  const flight=state.movement==="off-ground";
  const last=previous?.step;
  if (last?.cost) {
    const hit=followMotion(last,p,state.movement);
    if (hit) return {step:last,part:hit.part};
  }
  let best;
  const visited=new Set();
  nearby(grid,p,2.8,2.8,2.8,k=>{
    if (visited.has(k)) return;
    visited.add(k);
    const step=campStep(net,k);
    if (flight && !step.jump) return;
    const hit=followMotion(step,p,state.movement);
    if (!hit) return;
    const score=hit.gap+(net.normal.via[step.k]===k ? 0 : .025);
    if (!best || best.score>score) best={step,score,part:hit.part};
  });
  return best;
}

// Within a dry area prefer the closer surveyed walk in the correct direction.
// A shelf directly overhead, an opposite Citadel wall, and an unreachable
// component are not valid substitutes for the player's current stance.
function locate(net,grid,policy,p,previous) {
  const {g,to,need,src,free,curves,area}=net;
  const side=g.kind===8 && ring(p);
  const compatible=q=>!side || !ring(q) || ring(q)===side;
  let best;
  function consider(node,d,approach,anchor) {
    if (d>2.35**2 || !finite(policy.seconds[node])) return;
    const same=previous?.node===node;
    const score=d*(same ? .87 : 1)+(d>.0001 && previous && area[previous.node]!==area[node] ? .025 : 0);
    const travel=policy.seconds[node]+approach/2.2;
    if (!best || score<best.score-.0001 || (Math.abs(score-best.score)<=.0001 && travel<best.travel))
      best={node,score,travel,approach,anchor};
  }
  function walk(k) {
    const u=src[k],v=to[k];
    const path=curves.get(k) || [g.point(u),g.point(v)];
    if (!compatible(path[0]) || !compatible(path.at(-1))) return;
    let after=0;
    for (let j=path.length-2;j>=0;j--) {
      const a=path[j],b=path[j+1];
      const d=closest(p,a,b);
      if (d<1.5**2 && Math.min(a[1],b[1])-p[1]<1 && p[1]-Math.max(a[1],b[1])<1) {
        // A directed walk commits the player to its destination once entered.
        if (free[k] || distance(a,p)>.15) consider(v,d+.001,after+distance(p,b),b);
      }
      after+=distance(a,b);
    }
  }
  nearby(grid,p,2.6,1.8,1.35,i=>{
    if (i<0) {walk(~i);return;}
    const a=g.point(i),dy=p[1]-a[1];
    if (!compatible(a)) return;
    const d=closest(p,a,a);
    if (Math.abs(dy)<=(g.support[i] ? 1.18 : .98))
      consider(i,d+.55*dy*dy,Math.sqrt(d),a);
    // A braced stance also has a surveyed hip position at the actual
    // takeoff. Use that cue for a low lean, never raise the floor globally.
    const entry=g.support[i] && g.detail.get(2*i)?.entry;
    if (entry && Math.abs(entry[1]-p[1])<1.1) {
      const sq=distance(p,entry)**2;
      if (sq<1.4**2) consider(i,sq+.55*(entry[1]-p[1])**2,Math.sqrt(sq),entry);
    }
    for (let k=net.outgoing[i];k>=0;k=net.next[k]) {
      if (!need[k]) walk(k);
    }
  });
  return best;
}

function candidate(net,grid,p,{yaw,movement}) {
  const {g}=net;
  const wall=movement==="climbing";
  if (!wall && movement!=="grounded" && movement!=="sprinting") return null;
  if ((g.kind===5 && p[1]<796.07) || (g.kind===6 && p[1]<777)) return null;
  const span=wall?2.2:5.4,heading=finite(yaw)?yaw*Math.PI/180:null;
  let best;
  nearby(grid,p,span,.7,wall?6.5:.7,i=>{
    if (i<0 || g.bits[i*2]&3) return;
    const q=g.point(i),dx=q[0]-p[0],dy=q[1]-p[1],dz=q[2]-p[2],r=Math.hypot(dx,dz);
    if (g.kind===8 && ring(p)!==ring(q)) return;
    if (wall ? dy<.24 || dy>6.5 : Math.abs(dy)>.64) return;
    if (r<.08 || r>span) return;
    const dot=heading===null?0:(dx*Math.sin(heading)+dz*Math.cos(heading))/r;
    if (heading!==null && (wall ? r>.4 && dot<-.15 : dot<.45)) return;
    const score=r+(wall ? .48 : 2)*Math.abs(dy)-(wall ? .64 : 1.3)*dot;
    if (!best || score<best.score) best={score,i,q};
  });
  return best ? {type:"ledge",phase:wall?"wall":"nearby",node:best.i,from:p,to:best.q,risk:1}:null;
}

// Web samples describe motion and meter changes, not physical key presses.
// A real stance can be used immediately. Only the "brace" cue needs a
// sustained contact or observed refill. Never increase the reported bar.
export function updateRest(last,p,state,node,narrow) {
  const {t,stamina,movement}=state;
  if (!narrow || !finite(t) || state.heating || state.techniques===false || !finite(stamina)) return null;
  const near=last && last.node===node && t>=last.t && t-last.t<=.20 && distance(p,last.anchor)<=.8
    && distance(p,last.p)<=.55 && p[1]>=last.p[1]-.32 && stamina>=last.stamina-.001;
  if (movement!=="grounded") {
    // Missing movement is common between two packets. A real takeoff,
    // rope or wall immediately cancels the cue even if position is stale.
    return movement==null && near && t-last.t<=.2 ? last : null;
  }
  const still=near && distance(p,last.stillAt)<=.26;
  const since=still?last.since:t;
  const gain=near && stamina>last.stamina+.0002 ? t : near?last.gain:-Infinity;
  return {t,node,p,stamina,anchor:near?last.anchor:p,stillAt:still?last.stillAt:p,since,gain,
    braced:t-since>=.18 && t-gain<=.20};
}

function evidence(route,step) {
  if (!step.jump || route?.kind!==3) return;
  const found=route.jumps.find(s=>s.cost===step.cost && s.flags===step.flags && s.grip===step.grip
    && distance(s.from,step.from)<.002 && distance(s.to,step.to)<.002
    && (!s.grip || distance(s.landing,step.landing)<.01));
  step.proof=found?.proof || null;
  step.unconfirmed=!step.proof;
}

function price(step,p,state,phase,part,rest,route) {
  evidence(route,step);
  const climbing=phase==="wall",airborne=phase==="flight";
  const bill=priceLite(step,{...state,climbing,airborne,position:p,
    remaining:climbing ? wallFraction(step,part,p) : 1});
  const brace=Boolean(rest?.braced && bill.shortage>0 && !bill.afterRest && !bill.useHigh && !bill.usePush);
  // Keep the full cost and amber warning. A last push is just an option
  // for a measured upright lip, not a free correction to every climb.
  const finish=Boolean(phase==="approach" && bill.afterRest>0 && !state.heating && !state.extra
    && state.techniques && !step.unconfirmed && finishNeed(route.kind,step.flags,step.cost)<=state.capacity*10000);
  return {type:step.type,node:step.k,step,from:step.from,to:step.to,phase,part,...bill,brace,finish};
}

// A newly grounded player can be above a narrow takeoff, partway along
// its paid path. Keep the higher destination, omit the spent launch, and
// charge only the measured remaining wall. No new nodes or reverse walks.
function resume(step,p,hit,state,rest,route) {
  const part=Math.max(step.grip,hit.part);
  const tail=[p,...step.path.slice(part+1)];
  while (tail.length>2 && tail[1][1]<p[1]-.1) tail.splice(1,1);
  const ratio=wallFraction(step,part,p,true);
  // Keep the lateral approach to the measured wall in the estimate.
  const wall=step.cost-(step.grip?500:0);
  const cost=Math.max(1,Math.min(wall,Math.ceil(wall*ratio+Math.sqrt(hit.gap)*875)));
  const resumed={...step,path:tail,from:p,type:step.to[1]-p[1]>1?"climb":"move",cost,grip:0,ms:0,
    credit:0,aim:null,entry:null,hold:null,jump:false,landing:null,proof:null,resumed:true};
  const guide=price(resumed,p,state,"approach",0,rest,route);
  guide.risk=Math.max(1,guide.risk);
  return guide;
}

function walkTo(net,policy,hit,p,state,rest,route) {
  let {node,approach,anchor}=hit;
  const {g}=net;
  const walk=(to,risk=0)=>({type:"walk",node:hit.node,from:p,to,risk});
  let risk=g.bits[node*2]&3 ? 1 : 0;
  if (approach>1.55 && distance(p,anchor)>1) return walk(anchor,risk);
  for (let depth=0;node && depth<160;depth++) {
    const k=policy.via[node];
    if (k<0) return null;
    const step=campStep(net,k);
    if (step.cost || step.type==="down") {
      if (hit.resume && step.k===hit.node) return resume(step,p,hit.resume,state,rest,route);
      if (approach>3.3 || distance(p,step.from)>4.7) return walk(step.from,risk);
      const guide=price(step,p,state,"approach",0,rest,route);
      guide.risk=Math.max(risk,guide.risk);
      return guide;
    }
    if (step.flags&3) risk=1;
    for (let i=1;i<step.path.length;i++) {
      const a=step.path[i-1],b=step.path[i],d=distance(a,b);
      if (d && approach+d>=6) return walk(mix(a,b,Math.max(0,(6-approach)/d)),risk);
      approach+=d;
    }
    node=net.to[k];
  }
  const end=g.point(node);
  return distance(p,end)>.8 ? walk(end,risk) : null;
}

// Only the renewable capacity determines the reusable camp policy. The
// current bar and bonus are priced at the next transfer, never every step.
export function createCampFollower(g,route) {
  const net=buildCamp(g),grid=survey(net);
  let previous,rest,adjusted,lastSolve=-Infinity,lastTime=-Infinity;
  function clear() { previous=rest=null;lastSolve=lastTime=-Infinity; }
  function follow(p,state) {
    if (!p || p.length!==3 || !p.every(finite) || state.movement==="rope" || distance(p,g.point(0))<.8) {
      clear();return null;
    }
    const t=state.t;
    if (t<lastTime || t-lastTime>1) clear();
    lastTime=t;
    if (state.movement==="off-ground" || state.movement==="climbing") {
      rest=null;
      const hit=motion(net,grid.wall,p,state,previous);
      return previous=hit ? price(hit.step,p,state,state.movement==="climbing"?"wall":"flight",hit.part,null,route)
        : candidate(net,grid.floor,p,state);
    }
    const cap=state.techniques && finite(state.capacity) ? Math.round(10000*Math.min(1,Math.max(0,state.capacity))) : 10000;
    if (cap<10000 && adjusted?.capacity!==cap && (!adjusted || !finite(t) || t-lastSolve>=.4)) {
      adjusted=fastest(net,cap);
      lastSolve=t;
    }
    const policy=cap===10000?net.normal:adjusted;
    let hit=locate(net,grid.floor,policy,p,previous);
    if (state.movement==="grounded" && (!hit || g.support[hit.node])) {
      const k=hit?policy.via[hit.node]:-1;
      const step=k>=0?campStep(net,k):motion(net,grid.wall,p,{movement:"climbing"},null)?.step;
      if (step?.braced && step.cost && (!step.jump || step.grip) && p[1]>(step.landing||step.from)[1]+.34
          && p[1]<step.to[1]-.3 && policy.via[step.k]>=0 && net.code[policy.via[step.k]]===step.edge) {
        const sample=followMotion(step,p,"climbing");
        if (sample && sample.gap<1.35**2) hit={node:step.k,approach:0,anchor:p,resume:sample};
      }
    }
    rest=hit?updateRest(rest,p,state,hit.node,g.support[hit.node]):null;
    return previous=hit?walkTo(net,policy,hit,p,state,rest,route):candidate(net,grid.floor,p,state);
  }
  return {follow,clear};
}
