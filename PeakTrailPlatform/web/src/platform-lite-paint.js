import { flightArc, liteGuide, priceLite, loadLiteRoute, selectLiteRoute } from "./platform-lite.js";
export { liteGuide, loadLiteRoute, selectLiteRoute };

const ink="#10201f", chalk="#fff4d6", gold="#ffc865", mint="#61fac5", sky="#8fd8ff";
const palette=[mint,gold,"#ff8267"];
const gap=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
const zh=(cn,en)=>cn;

export function moveLabel(step,tr=zh) {
  if (step.type==="inspect") return tr("确认落脚","Check footing");
  if (step.type==="down") return tr("下台阶","Step down");
  if (step.unconfirmed || step.proof && !step.proof.ok) return tr("确认落点","Check landing");
  if (step.type==="grab") return step.proof && !step.proof.handoff ? tr("跳抓 · 留意接墙","Check grip") : tr("跳起抓墙","Jump + grab");
  if (step.type==="sprint") return step.proof?.extra ? tr("可冲刺跳","Run option") : tr("冲刺跳","Sprint jump");
  if (step.type==="hop") return step.proof?.extra ? tr("可短跳","Hop option") : tr("普通跳","Jump");
  if (step.ladder) return tr("爬梯","Ladder");
  if (step.type==="climb") return tr("上攀","Climb");
  if (step.type==="move") return tr("移动","Traverse");
  return tr("沿路前进","Walk");
}

export function stepHint(guide,tr=zh) {
  const s=guide.step;
  if (guide.unknownMeter && guide.phase!=="flight") return tr("确认体力","Check stamina");
  if (guide.brace) return tr("贴墙回体","Brace & rest");
  if (guide.finish) return tr("末段可试攀跳","Try a final boost");
  if (guide.phase==="wall" && guide.nearLip) return tr("上沿可试攀跳","Try a final boost");
  if (guide.phase==="approach" && guide.usePush && !guide.release) return guide.useHigh
    ? tr("高抓＋末段攀跳","High grip + boost") : tr("末段可攀跳","Finish with a boost");
  if (guide.useHigh && !guide.release) return tr("瞄准高抓点","Aim higher");
  if (guide.phase==="flight") return s.grip ? tr("抓住岩壁","Grab the wall")
    : s.drop ? tr("注意落差","Long drop") : tr("看落点","Land here");
  if (guide.phase==="wall" && guide.shortage>0) return tr("体力吃紧","Low stamina");
  if (guide.phase==="wall") return s.proof?.handoff===false ? tr("确认后续抓点","Check next hold") : tr("继续上攀","Keep climbing");
  if (!guide.useHigh && !guide.usePush && guide.shortage>0) return guide.afterRest>0 ? tr("体力不足 · 换路线","Need another route") : tr("先回体","Rest first");
  if (s.narrow && guide.phase==="approach") return tr("小平台","Narrow ledge");
  if (guide.release) return tr("松开冲刺","Release sprint");
  if (s.drop) return tr("注意落差","Long drop");
  if (s.type==="sprint" && s.proof?.align && guide.launch>1500) return tr("对正助跑","Line up first");
  if (s.grip && s.proof?.handoff===false) return tr("确认后续抓点","Check next hold");
  if (s.proof && s.proof.margin<6) return tr("对准起跳点","Aim carefully");
  return "";
}

function drawLine(ctx,pts,width,color,dash=[]) {
  ctx.beginPath();
  let active=false;
  for (const p of pts) {
    if (!p) {active=false;continue;}
    if (active) ctx.lineTo(p.x,p.y); else ctx.moveTo(p.x,p.y);
    active=true;
  }
  ctx.setLineDash(dash);
  ctx.lineWidth=width+2.4;
  ctx.strokeStyle="#0a1819c9";
  ctx.stroke();
  ctx.lineWidth=width;
  ctx.strokeStyle=color;
  ctx.stroke();
  ctx.setLineDash([]);
}

function marker(ctx,p,color,style,r=5) {
  if (!p) return;
  ctx.save();
  ctx.translate(p.x,p.y);
  ctx.fillStyle=ink;
  ctx.lineWidth=2.4;
  ctx.strokeStyle=color;
  ctx.beginPath();
  if (style==="hold") {
    ctx.rotate(Math.PI/4);
    ctx.rect(-r*.8,-r*.8,1.6*r,1.6*r);
  } else ctx.arc(0,0,r,0,Math.PI*2);
  ctx.fill();ctx.stroke();
  if (style!=="launch") {
    ctx.beginPath();ctx.arc(0,0,r*.42,0,Math.PI*2);
    ctx.fillStyle=color;ctx.fill();
  }
  ctx.restore();
}

function chip(ctx,x,y,text,color,size) {
  ctx.font="700 "+size+"px system-ui, sans-serif";
  const w=Math.ceil(ctx.measureText(text).width)+22, h=size+14;
  ctx.fillStyle="#0d211ff2";
  ctx.strokeStyle=color;
  ctx.lineWidth=1.4;
  ctx.beginPath();
  const r=Math.min(8,h*.35);
  ctx.moveTo(x-w/2+r,y-h/2);
  ctx.arcTo(x+w/2,y-h/2,x+w/2,y+h/2,r);
  ctx.arcTo(x+w/2,y+h/2,x-w/2,y+h/2,r);
  ctx.arcTo(x-w/2,y+h/2,x-w/2,y-h/2,r);
  ctx.arcTo(x-w/2,y-h/2,x+w/2,y-h/2,r);
  ctx.closePath();ctx.fill();ctx.stroke();
  ctx.fillStyle=chalk;ctx.textBaseline="middle";ctx.textAlign="center";
  ctx.fillText(text,x,y-.3);
}

// Highlight just the measured lip. The airborne part of the jump is
// separate and no new stamina bar is granted at the start of the boost.
function lipPath(step) {
  const y=step.to[1]-step.proof.lip*.01;
  for (let i=step.path.length-2;i>=step.grip;i--) {
    const a=step.path[i],b=step.path[i+1];
    if (a[1]>y || b[1]<=a[1]) continue;
    const t=(y-a[1])/(b[1]-a[1]);
    return [[a[0]+t*(b[0]-a[0]),y,a[2]+t*(b[2]-a[2])],...step.path.slice(i+1)];
  }
  return [];
}

// The final surface shown by a held jump is a rest, never the first grip.
// A short, faint stem connects the hip probe to the reachable hand target.
export function paintLiteStep(ctx,guide,project,width,height,{tr=zh,labels=true,scale=1}={}) {
  if (guide.type==="ledge") {
    const at=project(guide.to);
    if (!at || at.x<10 || at.x>width-10 || at.y<10 || at.y>height-10) return;
    const wall=guide.phase==="wall";
    const metres=wall ? guide.to[1]-guide.from[1] : Math.hypot(guide.to[0]-guide.from[0],guide.to[2]-guide.from[2]);
    const caption=wall ? tr("候选落脚面","Possible ledge") : tr("附近路线","Nearby route");
    ctx.save();
    ctx.setLineDash([4,3]);
    marker(ctx,at,gold,"launch",7*scale);
    ctx.setLineDash([]);
    if (labels) chip(ctx,width*.5,height*.75,caption+(wall ? "  ↑ " : "  ")+metres.toFixed(1)+" m",gold,width<490||height<500 ? 12 : 14);
    ctx.restore();
    return;
  }
  const step=guide.step;
  const color=palette[guide.risk];
  const showEntry=guide.phase==="approach", showWall=guide.phase==="wall";
  const a=project(step.entry || step.from), b=project(step.to);
  const landing=step.jump ? project(step.landing) : b;
  const hand=guide.useHigh ? step.aim : step.proof?.hand || step.hold;
  const held=hand ? project(hand) : null;
  const size=scale;
  ctx.save();
  ctx.lineJoin="round";ctx.lineCap="round";
  if (step.hold && showEntry && a && held) {
    drawLine(ctx,[a,held],1.6*size,gold,[3,4]);
    if (!step.grip) marker(ctx,held,gold,"hold",4*size);
  }
  if (step.runway && showEntry) {
    const start=project(step.runway);
    drawLine(ctx,[start,a],3*size,chalk);
    if (start && a && gap(start,a)>12*size) {
      const dx=a.x-start.x, dy=a.y-start.y;
      ctx.save();ctx.translate(start.x+dx*.48,start.y+dy*.48);
      ctx.rotate(Math.atan2(dy,dx));ctx.scale(size,size);
      drawLine(ctx,[{x:-4,y:-4},{x:0,y:0},{x:-4,y:4}],2,chalk);
      ctx.restore();
    }
  }
  if (step.jump && !showWall) {
    const path=flightArc(step).map(project);
    // If the line of flight folds back on itself in a head-on view, a
    // single dotted chord makes the two endpoints more distinguishable.
    const folded=a&&landing&&gap(a,landing)<12*size;
    drawLine(ctx,folded?[a,landing]:path,3.2*size,color,[3,5]);
    if (step.grip && held) drawLine(ctx,[landing,held],1.6*size,gold);
  }
  if (!step.jump || step.grip) {
    const tail=step.path.slice(Math.max(step.grip,guide.part||0));
    const warning=step.type==="inspect" || step.proof?.handoff===false;
    drawLine(ctx,tail.map(project),warning ? 2*size : 3.2*size,warning ? gold : step.grip && !guide.shortage ? sky : color,warning ? [4,5]:[]);
  }
  if (guide.usePush || guide.nearLip) {
    drawLine(ctx,lipPath(step).map(project),5.5*size,gold);
  }
  if (showEntry && a && (!landing || gap(a,landing)>8*size)) marker(ctx,a,chalk,"launch",4.8*size);
  if (step.grip && !showWall) marker(ctx,held||landing,gold,"hold",6*size);
  marker(ctx,b,step.grip && !guide.shortage ? sky:color,"rest",6*size);
  if (labels) {
    const title=moveLabel(step,tr), hint=stepHint(guide,tr);
    const suffix=guide.phase==="approach" && step.cost>0 && !hint ? "  ·  "+Math.ceil(guide.cost/100)+tr(" 点"," pts") : "";
    const words=hint && guide.phase==="approach" && hint!==title ? title+"   "+hint : hint || title+suffix;
    chip(ctx,width*.5,height*.75,words,color,width<490 || height<500 ? 12:14);
  }
  ctx.restore();
}

export function paintLiteOverview(ctx,route,project) {
  ctx.save();
  ctx.lineJoin="round";ctx.lineCap="round";
  const pins=[];
  let walk=[];
  function flush() {
    if (walk.length>1) drawLine(ctx,walk,1.8,"#f1f3d3");
    walk=[];
  }
  for (const step of route.steps) {
    if (step.type==="walk") {
      if (!walk.length) walk.push(project(step.from));
      walk.push(project(step.to));
      continue;
    }
    flush();
    const {risk,useHigh}=priceLite(step);
    if (step.jump) {
      drawLine(ctx,flightArc(step).map(project),2.2,palette[risk],[3,4]);
      if (step.grip) {
        const unknown=step.proof?.handoff===false;
        drawLine(ctx,step.path.slice(step.grip).map(project),2.1,unknown ? gold : risk===2 ? palette[2] : sky,unknown ? [4,5] : []);
      }
    } else drawLine(ctx,step.path.map(project),2.2,palette[risk],step.type==="inspect"?[3,4]:[]);
    const mark=project(useHigh ? step.aim : step.proof?.hand || step.to);
    if (mark && (step.jump || risk===2) && !pins.some(q=>gap(q,mark)<22)) {
      marker(ctx,mark,step.grip ? gold:palette[risk],step.grip ? "hold":"rest",3.4);
      pins.push(mark);
    }
  }
  flush();
  marker(ctx,project(route.points[0]),mint,"launch",5);
  marker(ctx,project(route.points[route.points.length-1]),gold,"rest",6);
  ctx.restore();
}
