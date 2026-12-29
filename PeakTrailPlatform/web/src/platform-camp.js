// A single stage lives in a worker. Contract reversible dry walks for the
// bottleneck pass but retain their actual geometry for the fastest policy.
import { graphStep, ring } from "./platform-graph.js";

export const distance=(p,q)=>Math.hypot(p[0]-q[0],p[1]-q[1],p[2]-q[2]);
const f=Math.fround;
const lift=[.90,.70,.50,.35];
export function finishNeed(kind,flags,need) {
  if (kind===5 || kind===6 || kind===8 || need<=1000 || !(flags&32) || (flags&11)) return need;
  return Math.max(500,need-875*lift[flags>>6]+100);
}
function length(path) {
  let total=0;
  for (let j=1;j<path.length;j++) total+=distance(path[j-1],path[j]);
  return total;
}

// Increase-key is never needed. A second relaxation at the same node
// updates a heap slot rather than allocating duplicate queue records.
function heap(n) {
  const nodes=new Int32Array(n), slots=new Int32Array(n);
  let score,count;
  function relax(i,value) {
    if (value>=score[i]) return false;
    score[i]=value;
    let k=slots[i];
    if (k<0) k=count++;
    while (k) {
      const j=(k-1)>>1,v=nodes[j];
      if (score[v]<=value) break;
      nodes[k]=v;slots[v]=k;k=j;
    }
    nodes[k]=i;slots[i]=k;
    return true;
  }
  return {
    relax,
    init(values,source) {
      slots.fill(-1);
      count=0;
      score=values;
      values.fill(Infinity);
      relax(source,0);
    },
    take() {
      if (!count) return -1;
      const top=nodes[0],last=nodes[--count];
      slots[top]=-1;
      if (!count) return top;
      let k=0;
      while (k*2+1<count) {
        let child=k*2+1;
        if (child+1<count && score[nodes[child+1]]<score[nodes[child]]) child++;
        const v=nodes[child];
        if (score[v]>=score[last]) break;
        nodes[k]=v; slots[v]=k;k=child;
      }
      nodes[k]=last;slots[last]=k;
      return top;
    }
  };
}

export function buildCamp(g) {
  const {n,pos,portals}=g;
  const area=new Uint32Array(n);
  function root(i) {
    while (i!==area[i]) {area[i]=area[area[i]];i=area[i];}
    return i;
  }
  const reversible=e=>!g.fee[e] && !g.bits[e] && !g.oneWay[e>>1] && !(g.bits[g.next[e]*2]&3)
    && (g.kind!==8 || ring(g.point(e>>1))===ring(g.point(g.next[e])));
  let size=portals.length*2;
  for (let u=0;u<n;u++) {
    area[u]=u;
    if (u) for (let e=u*2;e<=u*2+g.alternative[u];e++) {
      if (g.fee[e]<30000) size+=reversible(e)?2:1;
    }
  }
  const src=new Uint32Array(size),to=new Uint32Array(size),code=new Int32Array(size);
  const time=new Float32Array(size),need=new Uint16Array(size),free=new Uint8Array(size);
  const incoming=new Int32Array(n).fill(-1),prior=new Int32Array(size);
  const outgoing=new Int32Array(n).fill(-1),next=new Int32Array(size);
  const curves=new Map();
  let arcs=0,walks=0;
  function insert(u,v,e,seconds,cost,dry) {
    const k=arcs++;
    src[k]=u;to[k]=v;code[k]=e;
    time[k]=Math.max(.03,seconds);need[k]=cost;
    prior[k]=incoming[v]; incoming[v]=k;
    next[k]=outgoing[u]; outgoing[u]=k;
    if (!dry) return;
    free[k]=1;walks++;
    const a=root(u),b=root(v);
    if (a!==b) area[Math.max(a,b)]=Math.min(a,b);
  }
  for (let u=1;u<n;u++) {
    for (let e=u*2;e<=u*2+g.alternative[u];e++) {
      const cost=g.fee[e];
      if (cost>=30000) continue;
      const v=g.next[e],flags=g.bits[e],dry=reversible(e);
      const d=g.tracks[e] || g.detail.has(e) ? length(graphStep(g,e).path)
        : Math.hypot(pos[u*3]-pos[v*3],pos[u*3+1]-pos[v*3+1],pos[u*3+2]-pos[v*3+2]);
      const seconds=flags&8 ? cost===1800 ? .42+d/5 : .25+d/4
        : cost ? .2+Math.max(d/(4*.4/1.4),cost/1000) : d/2.2;
      // A braced stance may be slower to align. Its stamina charge stays
      // exactly the surveyed bill. Never veto a seat for being small.
      const weight=seconds+cost/2000+(flags&3)*(5+seconds)+(!dry && g.support[v] ? .30 : 0)
        +((flags&8) && pos[u*3+1]-pos[v*3+1]>3.5 ? 8 : 0);
      insert(u,v,e,weight,cost,dry);
      if (dry) insert(v,u,-1,weight,0,true);
    }
  }
  for (const {u,v,bends} of portals) {
    let d;
    if (bends?.length) {
      const path=[g.point(u),...bends,g.point(v)];
      d=length(path);
      curves.set(arcs,path); curves.set(arcs+1,path.slice().reverse());
    } else d=distance(g.point(u),g.point(v));
    insert(u,v,-1,d/2.2,0,true);
    insert(v,u,-1,d/2.2,0,true);
  }
  if (size!==arcs) throw new Error("Corrupt camp graph");
  let areas=0;
  for (let i=0;i<n;i++) {area[i]=root(i); if (area[i]===i) areas++;}
  const network={g,area,areas,arcs,walks,src,to,code,curves,time,need,free,incoming,prior,outgoing,next,
    queue:heap(n)};
  minimumBars(network);
  network.normal=fastest(network,10000);
  return network;
}

function minimumBars(net) {
  const {g,area,arcs,src,to,need,code,queue}=net;
  const head=new Int32Array(g.n).fill(-1),prior=new Int32Array(arcs);
  let useful=false;
  for (let k=0;k<arcs;k++) {
    const a=area[src[k]],b=area[to[k]];
    if (a===b) continue;
    prior[k]=head[b];head[b]=k;
    if (need[k]>1000 && g.bits[code[k]]&32) useful=true;
  }
  function solve(conditional) {
    const limit=new Float32Array(g.n);
    queue.init(limit,area[0]);
    for (let i=queue.take();i>=0;i=queue.take()) {
      for (let k=head[i];k>=0;k=prior[k]) {
        const charge=conditional ? finishNeed(g.kind,g.bits[code[k]],need[k]) : need[k];
        queue.relax(area[src[k]],Math.max(charge,limit[i]));
      }
    }
    for (let i=0;i<g.n;i++) limit[i]=limit[area[i]];
    return limit;
  }
  net.minimum=solve(false);
  net.finish=useful && ![5,6,8].includes(g.kind) ? solve(true) : net.minimum;
}

// Reverse shortest paths with a cap at each origin. Above-budget origins
// still get their least demanding continuation, never a fabricated shortcut.
export function fastest(net,capacity,conditional=false) {
  const {g,queue,src,code,time,need,incoming,prior}=net;
  const limit=conditional?net.finish:net.minimum;
  const via=new Int32Array(g.n).fill(-1),seconds=new Float32Array(g.n);
  queue.init(seconds,0);
  for (let v=queue.take();v>=0;v=queue.take()) {
    for (let k=incoming[v];k>=0;k=prior[k]) {
      const u=src[k];
      const bill=conditional ? finishNeed(g.kind,g.bits[code[k]],need[k]) : need[k];
      const cap=conditional?limit[u]:Math.max(limit[u],capacity);
      if (Math.max(limit[v],bill)>cap+.1) continue;
      const penalty=conditional && need[k]>limit[u] ? 3 : 0;
      if (queue.relax(u,f(seconds[v]+time[k]+penalty))) via[u]=k;
    }
  }
  return {capacity,conditional,via,seconds};
}

export function campStep(net,k) {
  const {g,src,to,code,curves}=net;
  if (code[k]>=0) return graphStep(g,code[k]);
  const from=g.point(src[k]),end=g.point(to[k]);
  return {k:src[k],edge:-1,from,to:end,path:curves.get(k) || [from,end],cost:0,
    flags:0,type:"walk",jump:false,grip:0,ms:0,credit:0,proof:null,branch:true};
}
