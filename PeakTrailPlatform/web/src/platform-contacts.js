// Extra real foot contacts for one PTN3. The compact forest contains hand
// bends too. A bend is never a place to stop, refill or switch branches.
import { inflateStage } from "./platform-lite.js";
import { loadPlatformGraph } from "./platform-graph.js";

function check(ok) { if (!ok) throw new Error("Invalid footing graph"); }
const hex=bytes=>Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");
const f=Math.fround, cm=f(.01);
const leg=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
const valid=p=>Math.abs(p[0])<=501 && p[1]>=-51 && p[1]<=1501 && p[2]>=-1001 && p[2]<=3001;
const sq=v=>f(f(v)*f(v));
function unityMetres(a,b) {
  return f(Math.sqrt(f(f(sq(a[0]-b[0])+sq(a[1]-b[1]))+sq(a[2]-b[2]))));
}
function roundEven(value) {
  const lo=Math.floor(value);
  return value-lo===.5 ? lo+(lo&1) : Math.round(value);
}

export async function loadContacts(base,spec,sha,digest) {
  check(/^[a-f0-9]{64}$/.test(digest) && /^\d{3}-[0-4]\.pwl$/.test(spec.filename));
  const url=new URL(spec.filename.replace(/pwl$/,"pwc"),base);
  check(url.origin===self.location.origin);
  const [g,bytes]=await Promise.all([
    loadPlatformGraph(base,spec,sha,{raw:true}),
    (async()=>{
      const response=await fetch(url,{credentials:"same-origin"});
      check(response.ok && Number(response.headers.get("Content-Length") || 0)<=524288);
      const body=await response.arrayBuffer();
      check(body.byteLength<=524288 && hex(new Uint8Array(await crypto.subtle.digest("SHA-256",body)))===digest);
      return inflateStage(body,524288,2097152);
    })()
  ]);
  return attachContacts(g,bytes,spec,sha);
}

// Expand the typed PTN table once. Keep only exceptional curves as objects.
function extend(g,size) {
  check(size>=g.n && size<=250000);
  const out={...g,original:g.n,n:size,detail:new Map(),portals:[],
    oneWay:new Uint8Array(size),support:new Uint8Array(size)};
  for (const key of ["pos","next","bits","alternative","fee","tracks"]) {
    const a=g[key], b=out[key]=new a.constructor(size*(a.length/g.n));
    b.set(a);
  }
  const p=out.pos;
  out.point=i=>[p[3*i],p[3*i+1],p[3*i+2]];
  return out;
}

function readRelay(g,reader,original,version) {
  const {u32,i32,u16,byte,vec}=reader;
  const groups=u32(), count=u32(), mixed=version===4, independent=version>=3;
  check((g.kind<=4 || g.kind===7) && groups>0 && groups<=(independent?4096:128)
    && count>=groups && count<=(independent?8192:2048) && original+count===g.n);
  const legacy=mixed?u32():independent?0:count;
  check(!mixed || legacy<count);
  let slot=0,total=0;
  // The stream runs in climbing order. IDs within one chain descend toward
  // its destination. A departure-only chain must not create a return arc.
  for (let q=0;q<groups;q++) {
    const u=i32(),v=u32(),n=u32(), first=original+slot+n-1;
    check(((u>0 && u<original) || (independent && (u===-1 || u===-2))) &&
      v<original && u!==v && n>=1 && n<=64 && slot+n<=count &&
      (slot>=legacy || (slot+n<=legacy && u>0)));
    if (u>=0) g.portals.push({u,v:first});
    if (u===-2) g.support[first]=1;
    let p=vec();
    if (u>=0) check(!(g.bits[u*2]&3) && leg(g.point(u),p)<=.0081);
    for (let j=0;j<n;j++) {
      const i=first-j,e=2*i,to=j+1<n?i-1:v;
      const cost=u16(), flags=byte(), seat=byte(), points=u16(), grip=u16(), ms=u16(), credit=u16();
      const hop=flags&8;
      total+=points;
      check(cost<30000 && (seat&3)<=2 && seat>>2<=44 && (seat<4 || cost>=2000 && !hop)
        && !(flags&23) && points>=2 && points<=512 && total<=(independent?131072:32768)
        && (cost || !flags) && (!hop || flags===8 && (cost===500 || cost===1800))
        && ((flags&32) || !(flags&192) || grip && flags===64)
        && (grip ? grip<points-1 && ms>=100 && ms<=300 && !hop && (flags&96) && cost>500 : !ms));
      const aim=credit?vec():null, lined=version>=2?byte():0;
      check(!aim || credit>=100 && credit<=675 && cost>=1000 && !hop && leg(aim,p)<=5.002 && aim[1]-p[1]>.698);
      check(lined===0 || lined===1 && !credit && !hop && cost>0);
      const entry=lined?vec():null,hold=lined?vec():null;
      check(!entry || leg(entry,p)<1.052 && leg(entry,hold)>.198 && leg(entry,hold)<3.002);
      g.pos.set(p,3*i);
      if (i-original<legacy || entry) g.pos[3*i+1]=roundEven(f(p[1]*100))*cm;
      if (to>=original) g.support[to]=seat&3;
      g.next[e]=to;
      g.bits[e]=flags;
      g.fee[e]=cost;
      if (!cost) g.oneWay[i]=1;
      const bends=[];
      const start=p;
      let length=0;
      for (let b=1;b<points;b++) {
        const next=vec();
        length+=leg(p,next);
        if (b<points-1) bends.push(next);
        p=next;
      }
      check(length<65.002 && leg(start,p)>.0139 && (cost && !hop || points===2 && length<(hop?5.952:2.512))
        && (to>=original || !(g.bits[to*2]&3) && leg(p,g.point(to))<=.0081));
      if (cost && !hop) g.detail.set(e,{bends,grip,ms,credit,aim,entry,hold,finish:seat>>2});
    }
    slot+=n;
  }
  check(slot===count);
}

export function attachContacts(tree,bytes,spec,sha) {
  check(bytes instanceof Uint8Array && bytes.length>=132 && bytes.length<=2097152 && !tree.port && !tree.detail);
  const data=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
  let at=0;
  const byte=()=>data.getUint8(at++);
  const i16=()=>data.getInt16((at+=2)-2,true),u16=()=>data.getUint16((at+=2)-2,true);
  const i32=()=>data.getInt32((at+=4)-4,true),u32=()=>data.getUint32((at+=4)-4,true);
  const float=()=>data.getFloat32((at+=4)-4,true);
  const vec=()=>{const p=[float(),float(),float()];check(valid(p));return p;};
  const paired=()=>{
    check(at+32<=bytes.length && hex(bytes.subarray(at,at+32))===sha);
    at+=32;
  };
  const n=tree.n, citadel=tree.kind===8;
  const identity=()=>check(u32()===spec.build && u32()===spec.slot && u32()===spec.stage
    && u32()===tree.kind && u32()===n);
  check(u32()===0x31435750);
  const second=8+u32();
  check(second>=68 && second+64<=bytes.length && u32()===0x31475450);
  identity();
  const walks=u32();
  check(walks<=4*n && walks*9<=second-68 && (!citadel || !walks));
  paired();
  const portals=[];
  let prior=-1,last=-1;
  for (let i=0;i<walks;i++) {
    const u=u32(),v=u32(),turns=byte();
    check(u<v && v<n && turns<=6 && (u>prior || u===prior && v>last) && !((tree.bits[u*2]|tree.bits[v*2])&3));
    prior=u;last=v;
    const bends=[];
    for (let b=0;b<turns;b++) {
      const p=[i16()*.125,f(i32()*cm),i16()*.125];
      check(valid(p));
      bends.push(p);
    }
    portals.push({u,v,bends});
  }
  check(at===second);
  const version=u32();
  check(version===0x32585450 || version===0x33585450);
  identity();
  const count=u32(),links=u32(),raw=n+count;
  check(count<=250000 && links<=2400 && (!citadel || !links));
  paired();
  const children=at,plane=at+raw,end=plane+(citadel?7:5)*count;
  const relay=end+8*links;
  check(relay<=bytes.length && (version===0x32585450 ? relay===bytes.length : relay+16<=bytes.length));
  const mode=i=>bytes[plane+i-n];
  const ids=new Int32Array(raw),parent=new Uint32Array(count);
  let feet=n;
  for (let i=0;i<n;i++) ids[i]=i;
  for (let i=n;i<raw;i++) {
    check(mode(i)<=4);
    ids[i]=mode(i)===1?-1:feet++;
  }
  const legs=version===0x33585450?data.getUint32(relay+12,true):0;
  check(legs<=8192);
  const g=extend(tree,feet+legs);
  g.portals=portals;
  // Integer offsets, then single precision metres. Re-adding rounded metres
  // on long chains changes the last 0.01 point of a climb.
  const points=new Float32Array(3*count);
  const rawPoint=i=>i<n?g.point(i):[points[3*(i-n)],points[3*(i-n)+1],points[3*(i-n)+2]];
  const delta=(i,lo,hi)=>hi===0 ? data.getInt8(plane+lo*count+i) :
    (bytes[plane+lo*count+i]|bytes[plane+hi*count+i]<<8)<<16>>16;
  let stop=n;
  for (let j=0;j<raw;j++) {
    const start=stop;
    stop+=bytes[children+j];
    check(j<start && stop<=raw);
    if (stop===start) continue;
    check(j>=n || !(g.bits[j*2]&3));
    const q=rawPoint(j),unit=citadel?cm:.125,ox=citadel?7:0,oz=citadel?2092.5:0;
    const x=Math.round((q[0]-ox)/unit),y=Math.round(q[1]/cm),z=Math.round((q[2]-oz)/unit);
    for (let i=start;i<stop;i++) {
      const k=i-n,id=ids[i],e=id*2;
      parent[k]=j;
      const p=[f(ox+f((x+delta(k,1,citadel?5:0))*unit)),f((y+delta(k,3,4))*cm),
        f(oz+f((z+delta(k,2,citadel?6:0))*unit))];
      check(valid(p));
      points.set(p,k*3);
      if (id<0) continue;
      g.pos.set(p,3*id);
      let to=j;
      if (ids[to]<0) {
        const bends=[];
        while (ids[to]<0) {
          check(bends.length<64);
          bends.push(rawPoint(to));
          to=parent[to-n];
        }
        let bill=0,prev=rawPoint(to);
        for (let b=bends.length-1;b>=-1;b--) {
          const next=b<0?p:bends[b];
          bill=f(bill+f(f(.0875)*unityMetres(next,prev)));
          prev=next;
        }
        check(bill>0 && bill<=1.6001);
        g.fee[e]=Math.min(16000,Math.ceil(f(bill*10000)));
        g.detail.set(e,{bends,grip:0,ms:0,credit:0,aim:null});
      } else if (mode(i)===2 || mode(i)===3) {
        g.fee[e]=mode(i)===2?500:1800;
        g.bits[e]=8;
      } else if (mode(i)===4) g.oneWay[id]=1;
      g.next[e]=ids[to];
    }
  }
  check(stop===raw);
  at=end;
  for (let k=0;k<links;k++) {
    const a=u32(),b=u32(),u=ids[a],v=ids[b];
    check(u>=0 && v>=0 && u!==v && (a>=n || b>=n) && !((g.bits[u*2]|g.bits[v*2])&3));
    portals.push({u,v});
  }
  if (version===0x33585450) {
    const magic=u32(),format=(magic>>>24)-48;
    check((magic&0xffffff)===0x594c52 && format>=1 && format<=4 && u32()===feet);
    readRelay(g,{u32,i32,u16,byte,vec},feet,format);
  }
  check(at===bytes.length);
  return g;
}
