import { Matrix4, Vector3 } from "three";
import { tr } from "./i18n.js";
import { staminaLayout } from "./player-conditions.js";
import { selectLiteRoute } from "./platform-lite.js";

const ink = "#10221f", ivory = "#fff5d2", mint = "#60faca";
const colors = [mint, "#ffce56", "#ff705a"];

function dot(ctx, p, radius, color, fill = ink) {
  ctx.beginPath();
  ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1.5, radius * .36);
  ctx.stroke();
}

function needle(ctx, pos, direction, radius, color) {
  ctx.save();
  ctx.translate(pos.x, pos.y);
  ctx.rotate(direction);
  ctx.beginPath();
  ctx.moveTo(0, -radius);
  ctx.lineTo(radius * .72, radius * .74);
  ctx.lineTo(0, radius * .37);
  ctx.lineTo(-radius * .72, radius * .74);
  ctx.closePath();
  ctx.strokeStyle = ink;
  ctx.lineWidth = 2.8;
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();
}

function dial(ctx, pos, direction, radius, risk) {
  dot(ctx, pos, radius, ink);
  dot(ctx, pos, radius * .95, "#edbf78");
  dot(ctx, pos, radius * .89, ink);
  for (let i = 0; i < 12; ++i) {
    const a = Math.PI * i / 6;
    const p = { x: pos.x + radius * .79 * Math.cos(a), y: pos.y + radius * .79 * Math.sin(a) };
    dot(ctx, p, i % 3 ? .45 : 1.1, i % 3 ? "#aa9568" : ivory, ivory);
  }
  needle(ctx, pos, direction, radius * .67, colors[risk] || mint);
}

function walkHeading(from,to,rightX,rightZ) {
  const x=to[0]-from[0], z=to[2]-from[2];
  if (x*x+z*z<.0001) return null;
  return Math.atan2(rightX*x-rightZ*z,rightX*z+rightZ*x);
}

export function createPlatformOverlay(scene) {
  const doc = scene.canvas.ownerDocument;
  const tag = doc?.querySelector?.('meta[name="peak-platform-routes"]');
  const path = tag?.content;
  const compact = ["PWL2","PWL3"].includes(tag?.dataset?.format);
  const button = doc?.getElementById?.("platformRouteToggle");
  if (!path || !button || typeof DecompressionStream !== "function" || !compact) return null;
  const base = new URL(path, doc.baseURI);
  if (base.origin !== doc.location.origin) return null;
  const canvas = doc.createElement("canvas");
  canvas.className = "platform-route-overlay";
  canvas.setAttribute("aria-hidden", "true");
  canvas.hidden = true;
  scene.labelOverlay.before(canvas);
  const ctx = canvas.getContext("2d");
  if (!ctx) { canvas.remove(); return null; }
  const lifecycle = new AbortController();
  const matrix = new Matrix4(), lastMatrix = new Matrix4(), v = new Vector3();
  const options = { overview: false, follow: true };
  let painter, spec, request, route, guide, target, previousTime, mode;
  let checkedPack, checkedSegment, selected;
  function currentStage() {
    if (!scene.useMap || scene.airportPoints || scene.summitCameraBounds()) return null;
    if (checkedPack!==scene.mapPack || checkedSegment!==scene.activeSegment) {
      checkedPack=scene.mapPack;
      checkedSegment=scene.activeSegment;
      selected=selectLiteRoute(checkedPack,checkedSegment);
    }
    return selected;
  }
  function releaseCanvas() {
    if (canvas.width || canvas.height) canvas.width=canvas.height=0;
  }
  function syncTitle() {
    button.title=tr("预计路线，落脚以实际地形为准","Estimated route. Check footholds in game.");
  }
  let lastPlayer, lastScale, lastOrigin, lastPose=-Infinity;
  let worker, ready=false, unavailable=false, busy=false, epoch=0, reply, offCourse=false;

  function reset() {
    guide=reply=null;
    epoch++;
    offCourse=false;
    lastPose=-Infinity;
    canvas.hidden=true;
  }
  function stopWorker() {
    worker?.terminate();
    worker=null;
    ready=busy=false;
    reply=null;
  }
  function toggle() {
    if (!mode) return;
    options[mode]=!options[mode];
    button.setAttribute("aria-pressed",String(options[mode]));
    if (!options[mode]) { stopWorker(); releaseCanvas(); }
    reset();
  }
  button.addEventListener("click",toggle);

  function select(stage) {
    if (spec?.key===stage?.key) return;
    request?.abort();
    stopWorker();
    unavailable=false;
    route=null;
    spec=stage;
    reset();
    button.disabled=Boolean(stage);
    if (!stage) { releaseCanvas(); return; }
    syncTitle();
    const controller=request=new AbortController();
    import("./platform-lite-paint.js").then(async module=>{
      if (controller.signal.aborted) return;
      const data=await module.loadLiteRoute(base,stage,controller.signal);
      if (controller.signal.aborted) return;
      painter=module;
      route=data;
      button.disabled=false;
    }).catch(()=>{
      if (!controller.signal.aborted) {
        button.title=tr("本关路线不可用","Route unavailable for this stage");
        button.disabled=true;
      }
    });
  }

  function branch(pos,state) {
    if (unavailable || !route.graphSha || !globalThis.crypto?.subtle || typeof Worker!=="function") return null;
    if (!worker) {
      const fail=()=>{ stopWorker(); unavailable=true; };
      try {
        const current=worker=new Worker(new URL("./platform-graph-worker.js",import.meta.url),{type:"module"});
        current.onerror=()=>{ if (worker===current) fail(); };
        current.onmessage=({data})=>{
          if (worker!==current) return;
          if (data.unavailable) { fail(); return; }
          if (data.ready) { ready=true; return; }
          busy=false;
          if (data.epoch===epoch) reply=data;
        };
        current.postMessage({base:base.href,spec,sha:route.graphSha,footingSha:route.footingSha,
          jumps:route.footingSha && route.kind===3 ? route.jumps : undefined});
      } catch { fail(); }
    }
    if (ready && !busy) {
      busy=true;
      worker.postMessage({epoch,pos,state});
    }
    if (!reply || reply.epoch!==epoch || reply.movement!==state.movement || Math.abs(reply.t-state.t)>.5
        || Math.hypot(...pos.map((v,i)=>v-reply.pos[i]))>1.6) return undefined;
    return reply.guide;
  }

  function updatePlayer(sample) {
    const {capacity,ratio}=staminaLayout(sample.telemetry,sample.navigationStatus);
    const extra=staminaLayout(sample.telemetry,sample.navigationStatus,true);
    const state={capacity:capacity??1,stamina:ratio??1,extra:extra.ratio??0,t:sample.t,
      heating:Array.isArray(sample.navigationStatus?.values) && sample.navigationStatus.values.some(x=>x?.type==="Hot" && x.staminaBlock>0),
      techniques:ratio!=null && capacity!=null,movement:sample.movement,yaw:sample.yaw};
    const withMeter=result=>{
      if (result?.step && !state.techniques) {
        // A delayed telemetry update is not a full stamina bar.
        return {...result,unknownMeter:true,risk:Math.max(1,result.risk)};
      }
      return result;
    };
    if (route.footingSha && sample.pos?.length===3 && sample.pos.every(Number.isFinite)) {
      // Follow the player's current platform even next to the overview line.
      // A valid null (rope, arrival) takes precedence over stale directions.
      const result=branch(sample.pos,state);
      if (result!==undefined && ready) return withMeter(result);
    }
    const onCourse=painter.liteGuide(route,sample.pos,{...state,previous:offCourse ? null : guide});
    if (route.footingSha || onCourse || !sample.pos || sample.movement==="rope" || !sample.pos.every(Number.isFinite) ||
        Math.hypot(...sample.pos.map((v,i)=>v-route.points.at(-1)[i]))<1.15) {
      if (offCourse) { offCourse=false; epoch++; reply=null; }
      return withMeter(onCourse);
    }
    offCourse=true;
    return withMeter(branch(sample.pos,state));
  }

  function render(timestamp) {
    const stage=currentStage();
    const next=stage && (scene.isPacketNavigation ? "follow" : !scene.trace ? "overview" : null);
    if (next!==mode) {
      if (mode==="follow") stopWorker();
      mode=next;
      reset();
      button.hidden=!mode;
      if (mode) {
        button.textContent=tr("攀登路线","Ascent");
        syncTitle();
        button.setAttribute("aria-pressed",String(options[mode]));
      }
    }
    if (!mode || !options[mode]) {
      if (!mode || spec?.key!==stage.key) select(null);
      return;
    }
    select(stage);
    if (!route) return;
    const width=scene.viewportWidth,height=scene.viewportHeight;
    if (!width || !height) { canvas.hidden=true; return; }
    const scale=Math.min(2,window.devicePixelRatio||1,3072/Math.max(width,height));
    const w=Math.round(width*scale),h=Math.round(height*scale);
    const {camera,heightScale,origin}=scene;
    matrix.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
    if (mode==="follow") {
      const player=scene.playerObjects.get(scene.followTargetId);
      const state=player?.marker.userData;
      const sample=state?.navigationSample;
      if (!player?.group.visible || !sample || !state.followable || state.ghost || state.directionOnly ||
          (Number.isInteger(sample.segment) && sample.segment!==scene.activeSegment)) {
        if (!canvas.hidden || guide || offCourse || reply || busy) reset();
        return;
      }
      if (lastPlayer!==player || target!==scene.followTargetId || sample.t<previousTime || sample.t-previousTime>1) reset();
      lastPlayer=player; target=scene.followTargetId; previousTime=sample.t;
      if (timestamp-lastPose>=90) {
        lastPose=timestamp;
        const vitals=scene.routeVitals?.(scene.trace,target,scene.currentTime);
        guide=scene.routeVitals ? (vitals ? updatePlayer({...sample,...vitals}) : null) : updatePlayer(sample);
      }
      if (!guide) { canvas.hidden=true; return; }
    } else if (!canvas.hidden && w===canvas.width && h===canvas.height && heightScale===lastScale &&
               lastOrigin?.equals(origin) && lastMatrix.equals(matrix)) return;
    if (w !== canvas.width || h !== canvas.height) { canvas.width = w; canvas.height = h; }
    canvas.hidden = false;
    lastMatrix.copy(matrix);
    lastScale = heightScale;
    (lastOrigin ??= new Vector3()).copy(origin);
    const project = p => {
      v.set(p[0] - origin.x, (p[1] - origin.y) * heightScale, origin.z - p[2]).applyMatrix4(matrix);
      return v.z >= -1 && v.z <= 1 ? { x: (.5 + v.x / 2) * width, y: (.5 - v.y / 2) * height } : null;
    };
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, width + 1, height + 1);
    ctx.lineCap = ctx.lineJoin = "round";
    if (mode === "follow") {
      if (guide.type !== "walk") painter.paintLiteStep(ctx,guide,project,width,height,{tr});
      else {
        const r=camera.matrixWorld.elements;
        const heading=walkHeading(guide.from,guide.to,r[0],r[2]);
        if (heading!==null) dial(ctx,{x:width*.5,y:height*.765},heading,Math.min(31,height*.06,width*.067),guide.risk);
      }
    } else painter.paintLiteOverview(ctx,route,project);
  }
  return {
    render(timestamp) {
      if (lifecycle.signal.aborted) return;
      try { render(timestamp); }
      catch (error) {
        // A missing optional guide must never stop map rendering or tracking.
        reset(); button.hidden = true;
        lifecycle.abort(); request?.abort(); stopWorker(); releaseCanvas();
        console.warn("Platform guide disabled", error);
      }
    },
    dispose() {
      lifecycle.abort();
      request?.abort(); stopWorker();
      releaseCanvas();
      route=checkedPack=selected=guide=null;
      button.removeEventListener("click", toggle);
      button.hidden = true;
      button.disabled = false;
      canvas.remove();
    },
  };
}
