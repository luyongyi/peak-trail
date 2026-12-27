import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { loadGameGeometry, updateRecordedMineVisibility, updateMapFogSurfaceVisibility } from "./geometry-loader.js";
import { layoutPortraitLabels, clusterPlayerEntries, portraitScreenSize, layoutNavigationPortraits, projectNavigationPortrait, setPortraitEdge, navigationPortraitObstacles } from "./portrait-layout.js";
import { createNavigationAttackFeed } from "./navigation-attack-feed.js";
import { ReplayCamera, REPLAY_CAMERA_HELP } from "./replay-camera.js";
import { chooseRecordedInteriorPose, isInteriorLayer } from "./camera-placement.js";
import { WorldRenderer } from "./world-renderer.js";
import { ItemEventOverlay } from "./item-event-overlay.js";
import { markerInDisplayBounds, clipTrailSegment } from "./trail-spatial.js";
import { FogDepthPass } from "./fog-depth-pass.js";
import { latestLifeEventBefore, MARKER_LIFE_EVENT_TYPES } from "./protocol.js";
import { SpectatorCamera, FOLLOW_DISTANCE, FOLLOW_MIN_DISTANCE, FOLLOW_MAX_DISTANCE, FOLLOW_INTERIOR_DISTANCE, FOLLOW_INTERIOR_MIN_DISTANCE, FOLLOW_INTERIOR_MAX_DISTANCE } from "./spectator-camera.js";
import { followLayerAtPosition } from "./map-enclosures.js";
import { FollowTerrainQuery } from "./follow-terrain.js";
import { createSectionPlane, orientSectionPlane } from "./section-plane.js";
import { SourceWaterRenderer } from "./source-water-renderer.js";
import { nadirCameraBounds, nadirCameraParts, supportsNadirCameraBuild } from "./nadir-camera-bounds.js";
import { CommunityRouteOverlay } from "./community-route-overlay.js";
import { MapLootOverlay } from "./map-loot-overlay.js";
import { MapLootFocus } from "./map-loot-focus.js";
import { EnclosureContextRenderer } from "./enclosure-context-renderer.js";
import { nativeCampfireSpec, createNativeCampfireMatcher, retainNativeCampfire } from "./native-campfire.js";
import { loadCampfireSourceData } from "./campfire-source-data.js";
import { chooseOverviewDirection, fitPerspectivePoints } from "./camera-framing.js";
import { collectCameraParts, selectCameraSubjectParts } from "./camera-subject.js";
import { chooseRenderPolicy, renderErrorName } from "./render-policy.js";
import { mountMapDiagnostics } from "./map-diagnostics.js";
import { tr, formatNumber } from "./i18n.js";
import { createPlatformOverlay } from "./platform-overlay.js";
import { packetPoseAt } from "./packet-motion.js";
import { summitLandmarks, firstSummitArrival, firstMotionArrival } from "./summit-follow.js";

function collectWaterDepthEntries(root, heightScale) {
  const entries = [];
  for (const group of root.children.filter(child => child.visible !== false)) group.traverse(mesh => {
    if (!mesh.isMesh) return;
    for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      if (!material?.userData?.peakWaterDepth) continue;
      material.uniforms.heightScale.value = heightScale;
      entries.push({ group: mesh, depthMaterial: material });
    }
  });
  return entries;
}

const PLAYER_COLORS = [
  "#efb74e",
  "#70d4c4",
  "#ee7f74",
  "#9e8bf0",
  "#77aef2",
  "#b5d86b",
  "#f08ac1",
  "#e69b62",
];

const OPEN_FINALE_FOLLOW_DISTANCE = 36;
function finaleModelKind(enclosure) {
  if (enclosure?.sourceRootName === "VolcanoModel" && enclosure.sourceModelName === "Pipe") return "kiln";
  if (enclosure?.sourceRootName === "Gloom Temple" && enclosure.sourceModelName === "Temple Structure Outer") return "citadel";
  return null;
}
// The serialized progress points in these builds all advance along Unity +Z.
// Web map Z is reflected, so a camera behind the climber has azimuth zero.
const uphillLandmarkBuilds = new Set(["25739797", "26134529", "26155610", "26542162", "27441198"]);

const DISCONTINUITY_EVENTS = new Set([
  "warp",
  "death",
  "revive",
  "join",
  "leave",
  "segment_change",
]);

function binaryUpperBound(values, target) {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (values[middle] <= target) low = middle + 1;
    else high = middle;
  }
  return low;
}

function crossesDiscontinuity(events, startTime, endTime) {
  return events.some((event) => event.t > startTime && event.t <= endTime);
}

function isImplausibleJump(before, after, gap) {
  const distance = Math.hypot(
    after.pos[0] - before.pos[0],
    after.pos[1] - before.pos[1],
    after.pos[2] - before.pos[2],
  );
  return distance > Math.max(20, gap * 30);
}

function sampleAtTime(samples, target, maxGap, blockingEvents = []) {
  if (!samples.length || target < samples[0].t) return null;
  let low = 0;
  let high = samples.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (samples[middle].t <= target) low = middle + 1;
    else high = middle;
  }
  const beforeIndex = Math.max(0, low - 1);
  const before = samples[beforeIndex] || null;
  const after = samples[beforeIndex + 1] || null;
  if (!before || !after || target >= after.t) return before;
  const gap = after.t - before.t;
  if (gap <= 0
      || gap > maxGap
      || before.segment !== after.segment
      || before.activeSegment !== after.activeSegment
      || crossesDiscontinuity(blockingEvents, before.t, after.t)
      || isImplausibleJump(before, after, gap)) return before;

  const alpha = THREE.MathUtils.clamp((target - before.t) / gap, 0, 1);
  const yawDelta = ((((after.yaw || 0) - (before.yaw || 0)) % 360) + 540) % 360 - 180;
  return {
    ...before,
    t: target,
    pos: [
      THREE.MathUtils.lerp(before.pos[0], after.pos[0], alpha),
      THREE.MathUtils.lerp(before.pos[1], after.pos[1], alpha),
      THREE.MathUtils.lerp(before.pos[2], after.pos[2], alpha),
    ],
    yaw: (before.yaw || 0) + yawDelta * alpha,
  };
}

function hashString(value) {
  let hash = 2166136261;
  for (const character of String(value)) {
    hash ^= character.codePointAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function heightColor(value, min, max) {
  const range = Math.max(0.001, max - min);
  const t = THREE.MathUtils.clamp((value - min) / range, 0, 1);
  const low = new THREE.Color("#172c2c");
  const middle = new THREE.Color("#466c5c");
  const high = new THREE.Color("#c7b56c");
  return t < 0.58 ? low.lerp(middle, t / 0.58) : middle.lerp(high, (t - 0.58) / 0.42);
}

function disposeObject(root, closeImages = false) {
  const geometries = new Set();
  const materials = new Set();
  const textures = new Set();
  root.traverse((object) => {
    if (object.geometry) geometries.add(object.geometry);
    for (const material of Array.isArray(object.material) ? object.material : object.material ? [object.material] : []) materials.add(material);
    if (object.isInstancedMesh) object.dispose();
  });
  for (const material of materials) {
    for (const value of Object.values(material)) if (value?.isTexture) textures.add(value);
    material.dispose();
  }
  for (const texture of textures) {
    texture.dispose();
    if (closeImages) texture.source?.data?.close?.();
  }
  for (const geometry of geometries) geometry.dispose();
  root.clear();
}

export class TrailScene {
  constructor(canvas) {
    this.canvas = canvas;
    this.disposed = false;
    this.contextLost = false;
    this.contextLossCount = 0;
    this.contextRestoreCount = 0;
    this.renderStatus = "initializing";
    this.renderFailure = null;
    this.renderingStarted = false;
    this.mapDiagnostics = mountMapDiagnostics(canvas, { getRenderDiagnostics: () => this.getRenderDiagnostics() });
    this.mapPack = null;
    this.trace = null;
    this.useMap = false;
    this.activeSegment = null;
    this.exteriorVisible = false;
    this.facadeState = { available: false, visible: false };
    this.currentTime = 0;
    this.heightScale = 1;
    this.showTracks = true;
    this.showMarkers = true;
    this.playerVisibility = new Map();
    this.playerColors = new Map();
    this.playerObjects = new Map();
    this.playerPortraits = new Map();
    this.playerLabels = new Map();
    this.playerGroups = new Map();
    this.labelPosition = new THREE.Vector3();
    this.labelOverlay = document.createElement("div");
    this.labelOverlay.className = "trail-player-labels";
    this.labelOverlay.setAttribute("aria-hidden", "true");
    canvas.parentElement.append(this.labelOverlay);
    this.origin = new THREE.Vector3();
    this.currentBounds = null;
    this.buildToken = 0;
    this.geometrySelectionToken = 0;
    this.geometryLoads = new Map();
    this.geometryAbort = null;

    // ===== 跟随相机 =====
    // 真实网格外侧观测 + 平滑跟随 + 手动环绕；网络播放头独立运行。
    // 锚点 = 播放头插值后的玩家标记世界坐标（setTime 每帧刷新）。
    this.followTargetId = null;
    this.followChangeReason = null;
    this.followChangeRevision = null;
    this.followAnchor = new THREE.Vector3();
    this.followTmp = new THREE.Vector3();
    this.sectionPlane = createSectionPlane(THREE);
    this.followForegroundNear = 0.08;
    this.followAzimuth = 0.6;
    this.followPitch = 0.22;
    this.followDistance = FOLLOW_DISTANCE;
    this.followDefaultDistance = FOLLOW_DISTANCE;
    this.followUserOrbit = false;
    this.followAutoRotate = false;
    this.followAutoSwitchAt = 0;
    this.followPointer = null;
    this.followTouches = new Map();
    this.followDownAt = null;
    this.raycaster = new THREE.Raycaster();
    this.followTerrain = new FollowTerrainQuery(THREE);
    this.followRig = new SpectatorCamera({ THREE, query: this.followTerrain });
    this.followTerrainDirty = true;
    this.followListeners = [
      [canvas, "pointerdown", (event) => this.onFollowPointerDown(event)],
      [canvas, "pointermove", (event) => this.onFollowPointerMove(event)],
      [canvas.ownerDocument, "pointerup", (event) => this.onFollowPointerUp(event)],
      [canvas.ownerDocument, "pointercancel", (event) => this.onFollowPointerCancel(event)],
      [canvas, "wheel", (event) => this.onFollowWheel(event)],
    ];
    for (const [target, name, handler] of this.followListeners) target.addEventListener(name, handler);

    try {
      this.renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: true,
        alpha: true,
        powerPreference: "high-performance",
      });
    } catch (error) {
      this.renderFailure = renderErrorName(error);
      this.emitRenderStatus("render-error", "浏览器未能创建图形连接，请复制加载诊断后重试。");
      for (const [target, name, handler] of this.followListeners) target.removeEventListener(name, handler);
      this.followListeners = [];
      this.followTerrain.dispose();
      this.labelOverlay.remove();
      throw error;
    }
    this.renderer.debug.onShaderError = () => {
      this.renderFailure = "ShaderError";
      cancelAnimationFrame(this.animationFrame);
      this.animationFrame = null;
      this.emitRenderStatus("render-error", "浏览器未能完成地图着色，请复制加载诊断后重试。");
    };
    const gl = this.renderer.getContext();
    this.renderLimits = { maxTextureSize: this.renderer.capabilities.maxTextureSize,
      maxRenderbufferSize: gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) };
    this.contextListeners = [
      ["webglcontextlost", event => this.onRenderContextLost(event)],
      ["webglcontextrestored", () => this.onRenderContextRestored()],
    ];
    for (const [name, handler] of this.contextListeners) canvas.addEventListener(name, handler);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.93;
    this.renderer.localClippingEnabled = true;

    this.scene = new THREE.Scene();
    // Survey cameras are hundreds of metres away; decorative exponential fog
    // was darkening real surfaces according to camera distance, not geometry.
    this.scene.fog = null;
    this.camera = new THREE.PerspectiveCamera(38, 1, 0.1, 20000);
    this.camera.position.set(65, 85, 75);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.075;
    this.controls.screenSpacePanning = false;
    this.controls.minDistance = 2;
    this.controls.maxDistance = 12000;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.controls.target.set(0, 0, 0);
    this.freeCamera = new ReplayCamera({ THREE, camera: this.camera, controls: this.controls, canvas,
      onModeChange: (mode) => {
        this.surveyPreset = null;
        this.syncKilnOrbitControls();
        this.cameraPlacementLabels = null;
        this.cameraPlacementNote = "";
        this.canvas.dispatchEvent(new CustomEvent("cameramodechange", { detail: { mode, help: REPLAY_CAMERA_HELP } }));
      } });
    this.worldRenderer = new WorldRenderer(canvas);
    this.attackFeed = createNavigationAttackFeed(canvas.parentElement);
    this.sourceWater = new SourceWaterRenderer();
    this.enclosureContext = new EnclosureContextRenderer({ THREE, disposeObject,
      loadGeometry: (layer, signal, build) => loadGameGeometry(layer, signal, build) });
    this.waterDepthEntries = [];
    this.fogDepthPass = new FogDepthPass(THREE);
    this.gameAssetPack = null;
    this.lastFrameTime = null;
    this.cameraSelectionRevision = 0;
    this.surveyPreset = null;
    this.controls.addEventListener("start", () => {
      this.syncKilnOrbitControls();
      this.surveyPreset = null;
      ++this.cameraSelectionRevision;
    });

    this.worldRoot = new THREE.Group();
    this.terrainRoot = new THREE.Group();
    this.trailRoot = new THREE.Group();
    this.gridRoot = new THREE.Group();
    this.communityOverlay = new CommunityRouteOverlay();
    this.mapLootOverlay = new MapLootOverlay();
    this.mapLootFocus = new MapLootFocus(this, THREE);
    this.worldRoot.add(this.gridRoot, this.sourceWater.root, this.terrainRoot, this.trailRoot, this.worldRenderer.root);
    this.worldRoot.add(this.communityOverlay.root);
    this.worldRoot.add(this.enclosureContext.root);
    this.worldRoot.add(this.mapLootOverlay.root);
    this.mapLootOverlay.setPixelRatio(this.renderer.getPixelRatio());
    // PEAK's world is Unity left-handed; three is right-handed. Rendering the raw
    // coordinates unchanged mirrors every horizontal view (a game-right landmark
    // appears game-left). Negating Z of the whole rendered world is the standard
    // LH→RH conversion and keeps terrain, props, trails and markers consistent.
    this.worldRoot.scale.z = -1;
    this.scene.add(this.worldRoot);

    const hemisphere = new THREE.HemisphereLight(0xbad9d2, 0x17201e, 1.7);
    const key = new THREE.DirectionalLight(0xffe3ad, 2.4);
    key.position.set(-120, 190, 80);
    const rim = new THREE.DirectionalLight(0x6fd4c5, 1.1);
    rim.position.set(140, 80, -130);
    this.scene.add(hemisphere, key, rim);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(canvas.parentElement);
    this.resize();
    this.buildGrid({ min: [-50, -2, -50], max: [50, 15, 50] });

    this.platformOverlay = createPlatformOverlay(this);
    this.animate = this.animate.bind(this);
    this.animationFrame = requestAnimationFrame(this.animate);
  }

  resize() {
    if (this.disposed) return;
    const container = this.canvas.parentElement;
    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    // Cached for the per-frame label pass: reading clientWidth there forced a
    // synchronous layout of the whole viewer DOM on every single frame.
    this.viewportWidth = width;
    this.viewportHeight = height;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    const view = this.canvas.ownerDocument?.defaultView ?? window;
    this.renderPolicy = chooseRenderPolicy({ width, height, devicePixelRatio: view.devicePixelRatio || 1,
      coarsePointer: view.matchMedia?.("(pointer: coarse)").matches === true, ...this.renderLimits });
    // Set size and scale together: changing either separately can temporarily
    // allocate the old large viewport at the new (larger) pixel ratio.
    this.renderer.setDrawingBufferSize(width, height, this.renderPolicy.pixelRatio);
    this.mapLootOverlay?.setPixelRatio(this.renderPolicy.pixelRatio);
    this.communityOverlay?.setViewport(width, height);
    // Reframe only an untouched preset. A resized sidebar or phone rotation
    // must not replace a view the user has already moved or a replay camera.
    if (this.surveyPreset && this.freeCamera.mode === "orbit" && this.followTargetId == null) {
      this.applySurveyPreset(this.surveyPreset);
    }
  }

  animate(timestamp) {
    this.animationFrame = null;
    if (this.disposed || this.contextLost || this.renderFailure) return;
    try {
      const delta = this.lastFrameTime === null ? 0 : (timestamp - this.lastFrameTime) / 1000;
      this.lastFrameTime = timestamp;
      // Only a followed player's live pose may protect a local contact surface.
      if (this.sectionPlane) this.sectionPlane.footing.value.w = 0;
      if (this.mapLootFocus?.update(timestamp)) { /* The close-up flight owns the camera this frame. */ }
      else if (this.freeCamera.mode === "free") this.freeCamera.update(delta);
      else if (this.followTargetId !== null) this.updateFollowCamera(delta);
      else this.controls.update();
      this.updateSectionPlane();
      this.updateCameraMarkerVisibility();
      this.renderMapFrame();
      if (this.renderFailure || this.contextLost) return;
      this.updatePlayerLabelPositions();
      this.platformOverlay?.render(timestamp);
      this.worldRenderer.projectLabels(this.camera, this.viewportWidth, this.viewportHeight, true);
      if (!this.renderingStarted) {
        this.renderingStarted = true;
        this.emitRenderStatus("ready", "地图渲染已就绪。");
      }
    } catch (error) {
      this.renderFailure = renderErrorName(error);
      this.emitRenderStatus("render-error", "地图渲染遇到异常，请复制加载诊断后重试。");
      return;
    }
    if (!this.disposed && !this.contextLost) this.animationFrame = requestAnimationFrame(this.animate);
  }

  onRenderContextLost(event) {
    event.preventDefault();
    if (this.disposed) return;
    this.contextLost = true;
    this.contextLossCount += 1;
    cancelAnimationFrame(this.animationFrame);
    this.animationFrame = null;
    this.lastFrameTime = null;
    this.fogDepthPass?.disableMaterials();
    this.emitRenderStatus("context-lost", "图形连接已中断，正在等待浏览器恢复。若一直未恢复，请复制加载诊断。");
  }

  onRenderContextRestored() {
    if (this.disposed) return;
    this.contextLost = false;
    this.contextRestoreCount += 1;
    this.renderFailure = null;
    this.renderingStarted = false;
    this.lastFrameTime = null;
    this.renderContextDiagnostics = null;
    try {
      this.fogDepthPass?.dispose();
      this.fogDepthPass = new FogDepthPass(THREE);
      this.resize();
      this.emitRenderStatus("context-restored", "图形连接已恢复，正在重新绘制原地图。");
      if (this.animationFrame == null) this.animationFrame = requestAnimationFrame(this.animate);
    } catch (error) {
      this.renderFailure = renderErrorName(error);
      this.emitRenderStatus("render-error", "图形连接恢复后未能完成绘制，请复制加载诊断后重试。");
    }
  }

  getRenderDiagnostics() {
    const renderer = this.renderer;
    // These settings change only on context restoration. Avoid synchronous GL
    // queries for each download chunk or diagnostic refresh.
    if (!this.renderContextDiagnostics && renderer && !this.contextLost) {
      let antialias = null, samples = null;
      try {
        const gl = renderer.getContext();
        antialias = gl?.getContextAttributes?.()?.antialias ?? null;
        samples = gl?.getParameter(gl.SAMPLES) ?? null;
      } catch { /* A lost context can reject queries. */ }
      this.renderContextDiagnostics = { antialias, samples };
    }
    return { status: this.renderStatus, errorName: this.renderFailure,
      drawingWidth: this.canvas.width, drawingHeight: this.canvas.height,
      viewportWidth: this.viewportWidth, viewportHeight: this.viewportHeight,
      pixelRatio: renderer?.getPixelRatio?.() ?? null, pixelBudget: this.renderPolicy?.pixelBudget ?? null,
      coarsePointer: this.renderPolicy?.coarsePointer ?? null, antialias: this.renderContextDiagnostics?.antialias ?? null,
      samples: this.renderContextDiagnostics?.samples ?? null,
      maxTextureSize: this.renderLimits?.maxTextureSize ?? null,
      maxRenderbufferSize: this.renderLimits?.maxRenderbufferSize ?? null,
      contextLost: this.contextLost, contextLossCount: this.contextLossCount, contextRestoreCount: this.contextRestoreCount,
      campfireIndexError: this.campfireIndexError ?? null,
      geometryCount: renderer?.info?.memory?.geometries ?? null, textureCount: renderer?.info?.memory?.textures ?? null,
      programCount: renderer?.info?.programs?.length ?? null,
      fogDepthWidth: this.fogDepthPass?.target?.width ?? 0, fogDepthHeight: this.fogDepthPass?.target?.height ?? 0 };
  }

  emitRenderStatus(status, message) {
    this.renderStatus = status;
    this.canvas.dispatchEvent(new CustomEvent("peaktrail-render-status", { detail: { status, message, diagnostics: this.getRenderDiagnostics() } }));
  }


  async setData({ mapPack, trace, useMap, activeSegment, viewIntent = null, packetEpoch = null }) {
    if (mapPack || trace) this.setAirportVisible?.(false);
    this.clearMapLootFocus();
    this.lootFocusTerrain?.dispose();
    this.lootFocusTerrain = null;
    this.lootFocusTerrainKey = null;
    this.communityOverlay?.clear();
    this.mapLootOverlay?.clear();
    this.itemEventOverlay?.setData({ enabled: false }, this.origin, this.heightScale);
    const retainReplayCamera = Boolean(trace && this.trace === trace);
    const retainedPreset = retainReplayCamera ? this.surveyPreset : null;
    const autoFrame = !retainReplayCamera || Boolean(retainedPreset);
    if (this.trace !== trace) this.setFollowTarget(null, { reason: "data" });
    if (this.trace !== trace) this.playerPortraits.clear();
    const samePacketRun = packetEpoch != null && this.packetEpoch === packetEpoch && trace?.manifest?.sessionId
      && this.trace?.manifest?.sessionId === trace.manifest.sessionId;
    if (!samePacketRun && (this.trace !== trace || this.packetEpoch !== packetEpoch)) this.attackFeed?.update([]);
    if ((!samePacketRun && this.trace !== trace) || this.mapPack?.mapPackId !== mapPack?.mapPackId
        || this.packetEpoch !== packetEpoch) this.summitArrival = Infinity;
    this.packetEpoch = packetEpoch;
    this.mapPack = mapPack || null;
    this.trace = trace || null;
    this.useMap = Boolean(useMap && mapPack);
    this.summitShot = this.isPacketNavigation && this.useMap ? summitLandmarks(mapPack) : null;
    this.viewIntent = viewIntent === "summit" ? "summit" : null;
    const firstMountain = mapPack?.layers?.find((layer) => String(layer.biome).toLowerCase() !== "void");
    this.activeSegment = activeSegment === null ? null
      : Number.isInteger(activeSegment) ? activeSegment : firstMountain?.segment ?? null;
    // The Void's 5 km collision floor is real, but is not the daily mountain's
    // overview extent. It is available only through explicit layer selection.
    const mountainLayers = mapPack?.layers?.filter((layer) => String(layer.biome).toLowerCase() !== "void") || [];
    const mountainBounds = mountainLayers.length ? {
      min: [Math.min(...mountainLayers.map((l) => l.minX)), Math.min(...mountainLayers.map((l) => l.minY)), Math.min(...mountainLayers.map((l) => l.minZ))],
      max: [Math.max(...mountainLayers.map((l) => l.maxX)), Math.max(...mountainLayers.map((l) => l.maxY)), Math.max(...mountainLayers.map((l) => l.maxZ))],
    } : mapPack?.bounds;
    const bounds = this.useMap ? mountainBounds : trace?.bounds || mapPack?.bounds || null;
    if (bounds) {
      this.currentBounds = bounds;
      // Keeping an in-place replay's display origin also keeps its free/follow
      // camera in the same world position when a compatible map arrives.
      if (!retainReplayCamera) this.origin.fromArray([
        (bounds.min[0] + bounds.max[0]) / 2,
        (bounds.min[1] + bounds.max[1]) / 2,
        (bounds.min[2] + bounds.max[2]) / 2,
      ]);
    } else {
      this.currentBounds = { min: [-50, -2, -50], max: [50, 15, 50] };
      if (!retainReplayCamera) this.origin.set(0, 0, 0);
    }

    const token = ++this.buildToken;
    ++this.geometrySelectionToken;
    this.geometryAbort?.abort();
    this.geometryAbort = new AbortController();
    this.geometryLoads.clear();
    this.campfireIndexError = null;
    this.followTerrain?.setRoots([]);
    this.followTerrainDirty = true;
    this.enclosureContext?.clear();
    this.waterDepthEntries = [];
    disposeObject(this.terrainRoot);
    this.syncExteriorVisibility();
    disposeObject(this.trailRoot);
    this.playerObjects.clear();
    this.labelOverlay.replaceChildren();
    this.playerLabels.clear();
    this.playerGroups.clear();
    this.buildGrid(this.currentBounds);
    this.worldRenderer.setData(this.trace, this.gameAssetPack, this.origin);
    this.worldRenderer.setMapFog(this.useMap ? this.mapPack : null);
    this.sourceWater?.setMap(this.useMap ? this.mapPack : null, this.origin);

    // Source bounds are available before the GLB. Put the camera at the selected
    // chapter immediately, rather than leaving it at the previous world's origin
    // while parsing. Later user gestures still own the camera after this point.
    this.applyHeightScale();
    this.resize();
    if (autoFrame && this.followTargetId == null) {
      if (retainedPreset) this.applySurveyPreset(retainedPreset);
      else this.fitView({ reason: "data" });
      this.followChangeReason = "data";
      this.followChangeRevision = this.cameraSelectionRevision;
    }
    const cameraRevision = this.cameraSelectionRevision;
    // A retained follow target needs its marker before awaiting terrain; the
    // animation loop must not interpret this loading gap as a departed player.
    if (this.trace) this.buildTracks();
    this.setTime(this.currentTime);

    // The overview legitimately loads every chapter: without it the empty daily
    // viewer would show a bare grid forever (its "loading" status never
    // resolves). First paint stays fast because terrain streams in per chapter.
    if (this.useMap) await this.buildTerrain(token);
    if (token !== this.buildToken) return;
    this.applyHeightScale();
    this.applyLayerVisibility();
    this.setTime(this.currentTime);
    if (autoFrame && cameraRevision === this.cameraSelectionRevision && this.followTargetId === null) {
      if (retainedPreset) this.applySurveyPreset(retainedPreset);
      else this.fitView({ reason: "data" });
      if (this.trace && !retainReplayCamera && !this.summitCameraBounds() && isInteriorLayer(this.selectedLayer(), this.mapPack?.route)) this.enterInteriorView(false, { reason: "data" });
      // Only the guarded data-owned refit is stamped. A gesture made while
      // geometry was loading keeps its own revision and camera ownership.
      this.followChangeReason = "data";
      this.followChangeRevision = this.cameraSelectionRevision;
    }
  }

  buildGrid(bounds) {
    disposeObject(this.gridRoot);
    const spanX = bounds.max[0] - bounds.min[0];
    const spanZ = bounds.max[2] - bounds.min[2];
    const size = Math.max(20, spanX, spanZ) * 1.35;
    const divisions = THREE.MathUtils.clamp(Math.round(size / 12), 12, 64);
    const grid = new THREE.GridHelper(size, divisions, 0x39534f, 0x20302f);
    grid.material.transparent = true;
    grid.material.opacity = 0.14;
    grid.position.y = bounds.min[1] - this.origin.y - 0.7;
    grid.renderOrder = -2;
    this.gridRoot.add(grid);

    const ringGeometry = new THREE.RingGeometry(size * 0.44, size * 0.4415, 128);
    const ringMaterial = new THREE.MeshBasicMaterial({
      color: 0x385b55,
      transparent: true,
      opacity: 0.10,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const ring = new THREE.Mesh(ringGeometry, ringMaterial);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = grid.position.y + 0.02;
    this.gridRoot.add(ring);
  }

  async buildTerrain(token) {
    if (this.mapPack.identityVersion === 3) {
      const pack = this.mapPack;
      let source;
      try { source = await loadCampfireSourceData(pack); }
      catch (error) {
        // Keep the primary map usable if this optional metadata is offline.
        if (token === this.buildToken) this.campfireIndexError = error.name || "Error";
      }
      if (token !== this.buildToken) return;
      for (const layer of pack.layers) {
        const group = new THREE.Group();
        const spec = nativeCampfireSpec(source, pack, layer);
        group.userData = { layerId: layer.id, segment: layer.segment, mapLayer: layer, loaded: false,
          campOnly: false, campfire: spec ? createNativeCampfireMatcher(spec) : null };
        this.terrainRoot.add(group);
      }
      await this.ensureGeometryLayers(token);
      return;
    }
    const textureLoader = new THREE.TextureLoader();
    const layerTasks = this.mapPack.layers.map(async (layer) => {
      const maxRenderedSide = 420;
      const columnStep = Math.max(1, Math.ceil(layer.columns / maxRenderedSide));
      const rowStep = Math.max(1, Math.ceil(layer.rows / maxRenderedSide));
      const columns = [];
      const rows = [];
      for (let column = 0; column < layer.columns; column += columnStep) columns.push(column);
      for (let row = 0; row < layer.rows; row += rowStep) rows.push(row);
      if (columns.at(-1) !== layer.columns - 1) columns.push(layer.columns - 1);
      if (rows.at(-1) !== layer.rows - 1) rows.push(layer.rows - 1);

      const positions = [];
      const colors = [];
      const uvs = [];
      const validity = [];
      const spanX = layer.maxX - layer.minX;
      const spanZ = layer.maxZ - layer.minZ;

      for (const row of rows) {
        for (const column of columns) {
          const sourceIndex = row * layer.columns + column;
          const rawHeight = layer.heightData[sourceIndex];
          const valid = Number.isFinite(rawHeight);
          const x = layer.minX + ((column + 0.5) / layer.columns) * spanX;
          const z = layer.minZ + ((row + 0.5) / layer.rows) * spanZ;
          const y = valid ? rawHeight : layer.minY;
          positions.push(x - this.origin.x, y - this.origin.y, z - this.origin.z);
          const color = heightColor(y, layer.minY, layer.maxY);
          colors.push(color.r, color.g, color.b);
          uvs.push((column + 0.5) / layer.columns, (row + 0.5) / layer.rows);
          validity.push(valid);
        }
      }

      const indices = [];
      const renderedColumns = columns.length;
      const renderedRows = rows.length;
      for (let row = 0; row < renderedRows - 1; row += 1) {
        for (let column = 0; column < renderedColumns - 1; column += 1) {
          const a = row * renderedColumns + column;
          const b = a + 1;
          const c = a + renderedColumns;
          const d = c + 1;
          if (validity[a] && validity[c] && validity[b]) indices.push(a, c, b);
          if (validity[b] && validity[c] && validity[d]) indices.push(b, c, d);
        }
      }

      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
      geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
      geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
      geometry.setIndex(indices);
      geometry.computeVertexNormals();
      geometry.computeBoundingSphere();

      let texture = null;
      if (layer.textureUrl) {
        try {
          texture = await textureLoader.loadAsync(layer.textureUrl);
          texture.colorSpace = THREE.SRGBColorSpace;
          // Exported PNGs are top-left image data while map UVs use bottom-left semantics.
          // Three's default upload flip keeps row 0 aligned with the declared imageOrigin.
          // identity v2 binds imageOrigin, not an optional textureFlipY field.
          // Never let unsigned metadata override the canonical orientation.
          texture.flipY = true;
          texture.minFilter = THREE.LinearMipmapLinearFilter;
          texture.magFilter = THREE.LinearFilter;
          texture.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
          texture.needsUpdate = true;
        } catch {
          texture = null;
        }
      }

      const material = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: texture,
        vertexColors: !texture,
        roughness: 0.91,
        metalness: 0.015,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.userData.layerId = layer.id;
      mesh.userData.segment = layer.segment;
      mesh.userData.mapLayer = layer;
      mesh.receiveShadow = false;
      return mesh;
    });

    const meshes = await Promise.all(layerTasks);
    if (token !== this.buildToken) {
      meshes.forEach((mesh) => disposeObject(mesh));
      return;
    }
    for (const mesh of meshes) this.terrainRoot.add(mesh);
  }

  emitMapStatus(status, message, segment = this.activeSegment) {
    this.lastMapStatus = { status, message, segment };
    this.canvas.dispatchEvent(new CustomEvent("peaktrail-map-status", { detail: {
      status, message: Array.isArray(message) ? tr(...message) : message, segment,
    } }));
  }

  setCameraPlacementNote(chinese, english) {
    this.cameraPlacementLabels = [chinese, english];
    this.cameraPlacementNote = tr(chinese, english);
    this.canvas.dispatchEvent(new CustomEvent("cameraplacement", { detail: { note: this.cameraPlacementNote } }));
  }

  refreshLocaleUi() {
    if (this.lastMapStatus) {
      const { status, message, segment } = this.lastMapStatus;
      this.emitMapStatus(status, message, segment);
    }
    if (this.cameraPlacementLabels) this.setCameraPlacementNote(...this.cameraPlacementLabels);
    this.canvas.dispatchEvent(new CustomEvent("cameramodechange", { detail: { mode: this.freeCamera.mode, help: REPLAY_CAMERA_HELP } }));
    for (const group of this.playerGroups.values()) {
      this.updatePlayerGroupCount(group);
    }
  }

  isGeometryLayerRequested(layer) {
    return this.useMap && this.mapPack?.identityVersion === 3 && (this.activeSegment === null
      ? String(layer.biome).toLowerCase() !== "void"
      : layer.segment === this.activeSegment);
  }

  geometryRole(group) {
    if (this.isGeometryLayerRequested(group.userData.mapLayer)) return "chapter";
    if (this.useMap && group.userData.campfire && this.activeSegment === group.userData.segment + 1
        && !this.campfireCoveredByShell(group)) return "campfire";
    return null;
  }

  campfireCoveredByShell(group) {
    const camp = group.userData.campfire;
    if (!camp?.includedInNextEnclosure) return false;
    if (this.enclosureContext?.root?.visible &&
        this.enclosureContext.entries.some(entry => entry.geometrySha256 === camp.enclosureSha256)) return true;
    const next = this.terrainRoot.children.find(g => g.userData.segment === group.userData.segment + 1);
    if (!next?.userData.loaded || !this.isGeometryLayerRequested(next.userData.mapLayer)) return false;
    return next.children.some(model => model.children.some(part => part.userData.sourceEnclosureDigest === camp.enclosureSha256));
  }

  async loadChapterGeometry(layer, signal, gameBuildId, campfire, campOnly = false) {
    const enclosures = campOnly ? [] : (this.mapPack.mapEnclosures?.enclosures || []).filter(entry => entry.segment === layer.segment);
    const token = this.buildToken;
    const context = { chapterLayer: layer, route: this.mapPack.route,
      onProgress: progress => this.emitGeometryProgress(layer, progress, token) };
    if (!campOnly && layer.segment === 4 && isInteriorLayer(layer, this.mapPack.route))
      context.sectionPlane = this.sectionPlane;
    const model = await loadGameGeometry(layer, signal, gameBuildId, { ...context, campfire, campOnly });
    try {
      // The exact-source siblings were missed by the original root traversal.
      // Load them into the same chapter, including its terrain collision query.
      for (const enclosure of enclosures) {
        signal?.throwIfAborted?.();
        const shell = await loadGameGeometry({ ...enclosure, id: enclosure.objectId }, signal, gameBuildId, context);
        shell.userData.sourceEnclosure = enclosure.objectId;
        shell.userData.sourceEnclosureDigest = enclosure.geometrySha256;
        model.add(shell);
      }
      return model;
    } catch (error) { disposeObject(model); throw error; }
  }

  emitGeometryProgress(layer, progress, token) {
    if (this.disposed || token !== this.buildToken || !this.isGeometryLayerRequested(layer)) return;
    if (!["download", "hash", "decompress", "parse", "batch", "ready"].includes(progress?.stage)) return;
    const detail = { stage: progress.stage, segment: Number.isInteger(layer.segment) ? layer.segment : null };
    for (const field of ["loadedBytes", "totalBytes"])
      if (Number.isSafeInteger(progress[field]) && progress[field] >= 0) detail[field] = progress[field];
    this.canvas.dispatchEvent(new CustomEvent("peaktrail-geometry-progress", { detail }));
  }

  async ensureGeometryLayers(token = this.buildToken, selectionToken = this.geometrySelectionToken) {
    if (!this.useMap || this.mapPack?.identityVersion !== 3) return;
    const selected = this.activeSegment;
    const isCurrent = () => token === this.buildToken && selectionToken === this.geometrySelectionToken;
    const groups = this.terrainRoot.children.filter((group) => this.isGeometryLayerRequested(group.userData.mapLayer));
    if (!groups.length) return;
    // Render the selected chapter first. Cold entry loads only the original
    // campfire draws from its predecessor; the overview already owns them.
    const camp = this.terrainRoot.children.find(group => this.geometryRole(group) === "campfire");
    if (camp) groups.push(camp);
    this.emitMapStatus("loading", ["正在加载本关真实网格…", "Loading this stage's geometry…"], selected);
    try {
      // Sequential parsing limits memory spikes in the explicitly requested overview.
      for (const group of groups) {
        if (!isCurrent()) return;
        const layer = group.userData.mapLayer;
        const role = this.geometryRole(group);
        if (!role) continue; // The selected chapter's own shell now supplies this campfire.
        const ready = () => role === "campfire" ? group.userData.campOnly : group.userData.loaded;
        // A round can await a task that settles without mounting anything (a
        // stale task from an aborted round disposes its model and removes
        // itself). Retry with a fresh request instead of leaving the chapter
        // silently unloaded; genuine failures still surface as errors.
        let attempts = 0;
        while (!ready() && attempts < 3) {
          attempts += 1;
          if (!isCurrent()) return;
          if (!this.geometryLoads.has(layer.id)) {
            const origin = this.origin.clone();
            const task = this.loadChapterGeometry(layer, this.geometryAbort.signal, this.mapPack.gameBuildId,
              group.userData.campfire, role === "campfire").then((model) => {
              // A shared request can still serve A -> B -> A. Its ownership is
              // the current build/layer, not the selection that first started it.
              const wanted = this.geometryRole(group);
              if (token !== this.buildToken || !wanted || role === "campfire" && wanted === "chapter") {
                disposeObject(model);
                if (this.geometryLoads.get(layer.id) === task) this.geometryLoads.delete(layer.id);
                return;
              }
              if (wanted === "campfire" && role === "chapter") retainNativeCampfire(model);
              if (wanted === "campfire" && !model.children.length) {
                disposeObject(model);
                throw new Error(tr("营火共享地形与底图不匹配", "Shared campfire geometry does not match this chapter"));
              }
              model.position.copy(origin).multiplyScalar(-1);
              // A backward seek or overview upgrades the camp to its complete
              // chapter atomically. The two reads own independent resources.
              if (group.userData.campOnly) disposeObject(group);
              group.add(model);
              delete group.userData.cameraSubjectParts;
              delete group.userData.campfireHiddenByShell;
              group.userData.loaded = wanted === "chapter";
              group.userData.campOnly = wanted === "campfire";
              if (wanted === "chapter" && layer.segment === 4) this.syncExteriorVisibility();
              if (group.userData.campOnly && this.geometryLoads.get(layer.id) === task) this.geometryLoads.delete(layer.id);
              this.followTerrainDirty = true;
            }).catch((error) => {
              if (this.geometryLoads.get(layer.id) === task) this.geometryLoads.delete(layer.id);
              throw error;
            });
            this.geometryLoads.set(layer.id, task);
          }
          await this.geometryLoads.get(layer.id);
          if (!isCurrent()) return;
        }
        if (!ready()) throw new Error(tr(`第 ${layer.segment} 关真实网格未能就绪`, `Geometry for stage ${formatNumber(layer.segment)} did not load`));
      }
      if (!isCurrent()) return;
      await this.enclosureContext?.setSelection(this.mapPack, this.selectedLayer(), {
        includeContext: selected !== null, origin: this.origin,
        signal: this.geometryAbort.signal, isCurrent,
      });
      if (!isCurrent()) return;
      this.applyLayerVisibility();
      this.setTime(this.currentTime);
      if (selected !== null) {
        for (const group of this.terrainRoot.children) {
          if (this.geometryRole(group) || !group.userData.loaded && !group.userData.campOnly) continue;
          disposeObject(group);
          group.userData.loaded = false;
          group.userData.campOnly = false;
          delete group.userData.cameraSubjectParts;
          delete group.userData.nadirCameraBounds;
          delete group.userData.nadirCameraParts;
          this.geometryLoads.delete(group.userData.mapLayer.id);
        }
      }
      this.emitMapStatus("ready", selected === null ? ["真实网格概览", "Map geometry overview"] : ["本关真实网格已就绪", "Stage geometry ready"], selected);
    } catch (error) {
      if (!isCurrent() || error.name === "AbortError") return;
      this.emitMapStatus("error", error.message, selected);
    }
  }

  buildTracks() {
    if (this.summitShot) this.summitArrival = firstSummitArrival(this.trace, this.summitShot, this.summitArrival);
    disposeObject(this.trailRoot);
    this.playerObjects.clear();
    const sampleHz = Number(this.trace.manifest.sampleHz) || 5;
    // At 5 Hz this allows the recorder's 1 s stationary heartbeat plus jitter,
    // without drawing through multi-second dropouts. Lower configured rates get
    // a proportional allowance, shared by both trails and marker interpolation.
    const maxGap = Math.max(1.5, 2.5 / sampleHz);
    const displayBounds = this.useMap && this.activeSegment !== null ? this.viewBounds() : null;

    for (const participant of this.trace.participants) {
      const samples = this.trace.tracks.get(participant.id) || [];
      if (!samples.length && !this.trace.appearanceTracks?.get(participant.id)?.length) continue;
      const blockingEvents = this.trace.events.filter(
        (event) =>
          DISCONTINUITY_EVENTS.has(event.type) && (!event.playerId || event.playerId === participant.id),
      );
      const lifecycleEvents = this.trace.events.filter(
        (event) => ["join", "leave"].includes(event.type) && event.playerId === participant.id,
      );
      const color = this.getPlayerColor(participant.id);
      const material = new LineMaterial({
        color,
        linewidth: 3,
        worldUnits: false,
        transparent: true,
        opacity: 0.92,
        // The opaque map populates depth first. Visible and occluded strokes
        // use complementary tests so a wall never looks like the route floor.
        depthTest: true,
        depthFunc: THREE.LessEqualDepth,
        depthWrite: false,
      });
      const segmentPositions = [];
      const segmentEndTimes = [];
      for (let index = 1; index < samples.length; index += 1) {
        const start = samples[index - 1];
        const end = samples[index];
        if (end.t - start.t > maxGap) continue;
        if (end.segment !== start.segment) continue;
        if (end.activeSegment !== start.activeSegment) continue;
        if (crossesDiscontinuity(blockingEvents, start.t, end.t)) continue;
        if (isImplausibleJump(start, end, end.t - start.t)) continue;
        // Keep recorded layer assignments, but do not infer one from shared
        // progression. Spatial clipping is a view filter, not a data rewrite.
        if (this.activeSegment !== null && Number.isInteger(end.segment) && end.segment !== this.activeSegment) continue;
        const clipped = clipTrailSegment(start, end, displayBounds);
        if (!clipped) continue;
        segmentPositions.push(
          clipped.startPos[0] - this.origin.x,
          clipped.startPos[1] - this.origin.y,
          clipped.startPos[2] - this.origin.z,
          clipped.endPos[0] - this.origin.x,
          clipped.endPos[1] - this.origin.y,
          clipped.endPos[2] - this.origin.z,
        );
        segmentEndTimes.push(clipped.visibleAt);
      }
      const lineGeometry = new LineSegmentsGeometry();
      lineGeometry.setPositions(segmentPositions.length ? segmentPositions : [0, 0, 0, 0, 0, 0]);
      lineGeometry.instanceCount = 0;
      const line = new LineSegments2(lineGeometry, material);
      line.userData.endTimes = segmentEndTimes;
      line.renderOrder = 10;
      const outline = new LineSegments2(lineGeometry, new LineMaterial({
        color: 0x081011, linewidth: 5, worldUnits: false,
        transparent: true, opacity: 0.8, depthTest: true, depthWrite: false,
        depthFunc: THREE.LessEqualDepth,
      }));
      outline.renderOrder = 9;
      const occludedLine = new LineSegments2(lineGeometry, new LineMaterial({
        color, linewidth: 2.5, worldUnits: false,
        transparent: true, opacity: 0.18, depthTest: true, depthWrite: false,
        depthFunc: THREE.GreaterDepth,
      }));
      occludedLine.renderOrder = 8;

      const marker = this.isPacketNavigation ? new THREE.Object3D() : this.createPlayerMarker(color);
      const group = new THREE.Group();
      group.add(occludedLine, outline, line, marker);
      group.userData.playerId = participant.id;
      group.visible = this.playerVisibility.get(participant.id) ?? true;
      this.trailRoot.add(group);
      this.playerObjects.set(participant.id, {
        group,
        line,
        outline,
        occludedLine,
        marker,
        samples,
        blockingEvents,
        lifecycleEvents,
        maxGap,
      });
    }
    this.rebuildPlayerLabels();
  }

  createPlayerMarker(color) {
    const root = new THREE.Group();
    const halo = new THREE.Mesh(
      new THREE.RingGeometry(0.78, 1.02, 30),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false }),
    );
    halo.rotation.x = -Math.PI / 2;
    const body = new THREE.Mesh(
      new THREE.SphereGeometry(0.52, 18, 12),
      new THREE.MeshBasicMaterial({ color }),
    );
    const direction = new THREE.Mesh(
      new THREE.ConeGeometry(0.36, 1.25, 3),
      new THREE.MeshBasicMaterial({ color }),
    );
    direction.rotation.x = Math.PI / 2;
    direction.position.set(0, 0, 0.9);
    root.add(halo, body, direction);
    for (const object of [...root.children]) {
      if (!object.material) return;
      object.material.transparent = true;
      object.material.depthTest = true;
      object.material.depthWrite = false;
      object.material.depthFunc = THREE.LessEqualDepth;
      object.renderOrder = 11;
      const ghost = object.clone();
      ghost.material = object.material.clone();
      ghost.material.depthFunc = THREE.GreaterDepth;
      ghost.material.opacity = 0.18;
      ghost.renderOrder = 8;
      root.add(ghost);
    }
    return root;
  }

  get isPacketNavigation() {
    return this.trace?.manifest?.positionAuthority === "photon-character-hip";
  }

  observeSummitMotion(trace, samples) {
    if (this.summitShot && trace === this.trace)
      this.summitArrival = firstMotionArrival(trace, this.summitShot, samples, this.summitArrival);
  }

  setPlayerPortrait(playerId, url) {
    if (url) this.playerPortraits.set(playerId, url);
    else this.playerPortraits.delete(playerId);
    if (this.worldRenderer?.attackTargets?.some(attack => attack.targetId === playerId)) this.updateAttackFeed();
    const label = this.playerLabels.get(playerId);
    if (!label || label.url === (url || null)) return;
    label.url = url || null;
    label.element.classList.toggle("has-player-portrait", Boolean(url));
    label.image.hidden = !url;
    label.fallback.hidden = Boolean(url);
    if (url) label.image.src = url;
    else label.image.removeAttribute("src");
  }

  updateAttackFeed() {
    if (!this.attackFeed) return;
    const targets = this.isPacketNavigation ? this.worldRenderer.attackTargets : [];
    this.attackFeed.update(targets.map(attack => ({ ...attack, portraitUrl: this.playerPortraits.get(attack.targetId) || null })));
  }

  rebuildPlayerLabels() {
    // A packet batch replaces the 3D trail objects, but screen portraits look
    // them up by player ID. Keep the existing images mounted between polls.
    if (this.isPacketNavigation && this.labelOverlay.classList.contains("is-navigation")
        && this.playerLabels.size === this.playerObjects.size && this.trace.participants.every(player =>
          !this.playerObjects.has(player.id) || this.playerLabels.get(player.id)?.element.title === (player.nickname || player.id))) return;
    this.labelOverlay.replaceChildren();
    this.labelOverlay.classList.toggle("is-navigation", this.isPacketNavigation);
    this.playerLabels.clear();
    this.playerGroups.clear();
    for (const participant of this.trace?.participants || []) {
      if (!this.playerObjects.has(participant.id)) continue;
      const label = document.createElement("div");
      const leader = this.isPacketNavigation ? null : document.createElement("div");
      if (leader) {
        leader.className = "trail-player-leader";
        leader.style.setProperty("--player-color", this.getPlayerColor(participant.id));
        leader.hidden = true;
        this.labelOverlay.append(leader);
      }
      label.className = "trail-player-label";
      label.style.setProperty("--player-color", this.getPlayerColor(participant.id));
      label.hidden = true;
      const portrait = document.createElement("span");
      portrait.className = "trail-player-portrait";
      const image = document.createElement("img");
      image.alt = "";
      image.hidden = true;
      const fallback = document.createElement("span");
      fallback.textContent = Array.from(participant.nickname || participant.id)[0] || "?";
      portrait.append(image, fallback);
      const name = document.createElement("span");
      name.className = "trail-player-name";
      name.textContent = participant.nickname || participant.id;
      label.title = name.textContent;
      label.append(portrait, name);
      this.labelOverlay.append(label);
      this.playerLabels.set(participant.id, { element: label, leader, image, fallback, url: null });
      this.setPlayerPortrait(participant.id, this.playerPortraits.get(participant.id));
    }
  }

  updatePlayerPortraitOcclusion(label, worldPosition, viewDepth, now) {
    // Labels remain in the DOM above the canvas. Query the same visible solid
    // triangles at 10 Hz, without a GPU readback or a second geometry index.
    if (now < (label.nextOcclusionCheck ?? 0)) return;
    label.nextOcclusionCheck = now + 100;
    this.portraitRayOrigin ||= new THREE.Vector3();
    this.portraitRayDirection ||= new THREE.Vector3();
    this.portraitRayOrigin.setFromMatrixPosition(this.camera.matrixWorld);
    this.portraitRayDirection.subVectors(worldPosition, this.portraitRayOrigin);
    const distance = this.portraitRayDirection.length();
    // A camera near plane is a view-space depth, not a sphere around the eye.
    // Ignore contact surfaces at the player's own anchor and clipped foreground.
    const minimumDistance = (this.lastRenderedNear ?? this.camera.near) * distance / viewDepth;
    const maximumDistance = distance - .35;
    let occluded = false;
    if (viewDepth > 0 && distance > 0 && minimumDistance < maximumDistance) {
      this.portraitRayDirection.divideScalar(distance);
      occluded = Boolean(this.currentTerrainQuery()?.cast(this.portraitRayOrigin,
        this.portraitRayDirection, maximumDistance, this.sectionPlane,
        { renderedFacesOnly: true, includeProtected: true, minimumDistance }));
    }
    if (label.occluded !== occluded) {
      label.occluded = occluded;
      label.element.dataset.occluded = String(occluded);
    }
  }

  updatePlayerLabelPositions() {
    const width = this.viewportWidth || this.canvas.clientWidth;
    const height = this.viewportHeight || this.canvas.clientHeight;
    const now = performance.now();
    this.labelWorldPosition ||= new THREE.Vector3();
    const entries = [];
    for (const [id, label] of this.playerLabels) {
      const object = this.playerObjects.get(id);
      const directionOnly = this.isPacketNavigation && object?.marker.userData.directionOnly;
      if (object?.group.visible && (this.isPacketNavigation ? object.marker.userData.replayVisible || directionOnly : object.marker.visible)) {
        object.marker.getWorldPosition(this.labelWorldPosition);
        // Marker-local metres preserve the real separation, including ghost poses;
        // its parents may exaggerate height or mirror the rendered map.
        this.labelPosition.copy(this.labelWorldPosition).applyMatrix4(this.camera.matrixWorldInverse);
        const viewDepth = -this.labelPosition.z;
        const projectedSize = portraitScreenSize(viewDepth, height, this.camera);
        if (this.isPacketNavigation) {
          this.labelClipPosition ||= new THREE.Vector4();
          const clip = this.labelClipPosition.copy(this.labelPosition).applyMatrix4(this.camera.projectionMatrix);
          const edgeSize = 28;
          const anchor = projectNavigationPortrait(clip.x, clip.y, clip.w, width, height, edgeSize,
            directionOnly || viewDepth > this.camera.far);
          if (anchor) {
            if (anchor.edge) {
              label.nextOcclusionCheck = 0;
              if (label.occluded) { label.occluded = false; label.element.dataset.occluded = "false"; }
            } else this.updatePlayerPortraitOcclusion(label, this.labelWorldPosition, viewDepth, now);
            entries.push({ id, ...anchor, size: anchor.edge ? edgeSize : Math.max(22, projectedSize), label });
            continue;
          }
        } else {
          this.labelPosition.applyMatrix4(this.camera.projectionMatrix);
          const { x, y, z } = this.labelPosition;
          if (Number.isFinite(x + y + z) && z >= -1 && z <= 1 && Math.abs(x) < 1 && Math.abs(y) < 1) {
            this.updatePlayerPortraitOcclusion(label, this.labelWorldPosition, viewDepth, now);
            entries.push({ id, x: (x + 1) * width / 2, y: (1 - y) * height / 2,
              pos: object.marker.position.toArray(), size: projectedSize, label });
            continue;
          }
        }
      }
      label.nextOcclusionCheck = 0;
      label.element.hidden = true;
      if (label.leader) label.leader.hidden = true;
    }

    if (this.isPacketNavigation) {
      const obstacles = entries.some(entry => entry.edge) ? navigationPortraitObstacles(this.labelOverlay) : [];
      for (const placement of layoutNavigationPortraits(entries, { width, height, obstacles })) {
        const { id, label, size, left, top } = placement;
        label.element.hidden = false;
        setPortraitEdge(label.element, placement);
        const condor = this.worldRenderer?.condorTargets?.get(id);
        const alert = condor === "swooping" ? tr("秃鹰俯冲", "Condor diving")
          : condor === "carrying" ? tr("秃鹰抓起", "Carried by condor") : null;
        if (alert && label.element.dataset.condorAlert !== alert) label.element.dataset.condorAlert = alert;
        if (!alert && label.element.dataset.condorAlert !== undefined) delete label.element.dataset.condorAlert;
        label.element.style.setProperty("--portrait-size", `${size}px`);
        label.element.style.transform = `translate(${left}px, ${top}px)`;
      }
      return;
    }

    // Merge only genuinely nearby players whose projected portraits crowd each other.
    const anchors = [];
    const activeGroups = new Set();
    for (const cluster of clusterPlayerEntries(entries)) {
      if (cluster.length === 1) {
        const entry = cluster[0];
        entry.label.element.hidden = false;
        const near = entry.size >= 27;
        entry.label.element.dataset.detail = near ? "near" : "far";
        entry.label.element.style.setProperty("--portrait-size", `${entry.size}px`);
        const labelWidth = near ? 90 : entry.size;
        entry.label.element.style.width = `${labelWidth}px`;
        anchors.push({ id: entry.id, x: entry.x, y: entry.y, width: labelWidth, height: entry.size + (near ? 17 : 0) });
        continue;
      }
      for (const entry of cluster) {
        entry.label.element.hidden = true;
        if (entry.label.leader) entry.label.leader.hidden = true;
      }
      const group = this.ensurePlayerGroup(cluster);
      activeGroups.add(group.key);
      group.element.hidden = false;
      const size = Math.min(22, ...cluster.map(entry => entry.size));
      group.element.style.setProperty("--group-size", `${size}px`);
      const groupWidth = size * (1 + (Math.min(4, cluster.length) - 1) * .5) + 4 + group.countWidth;
      group.element.style.width = `${groupWidth}px`;
      const anchorX = cluster.reduce((sum, entry) => sum + entry.x, 0) / cluster.length;
      const anchorY = cluster.reduce((sum, entry) => sum + entry.y, 0) / cluster.length;
      anchors.push({ id: group.key, x: anchorX, y: anchorY, width: groupWidth, height: Math.max(size, 18) });
    }
    for (const [key, group] of this.playerGroups) {
      if (!activeGroups.has(key)) {
        group.element.hidden = true;
        group.leader.hidden = true;
      }
    }

    for (const position of layoutPortraitLabels(anchors, { width, height }, { gap: 4, anchorGap: 4, maxDisplacement: 20 })) {
      const label = this.playerLabels.get(position.id) || this.playerGroups.get(position.id);
      if (!label) continue;
      label.element.style.transform = `translate(${position.left}px, ${position.top}px)`;
      if (label.leader) {
        const endX = Math.max(position.left, Math.min(position.left + position.width, position.anchorX));
        const endY = position.top + position.height;
        const dx = endX - position.anchorX, dy = endY - position.anchorY;
        const length = Math.hypot(dx, dy);
        label.leader.hidden = length < 12;
        label.leader.style.width = `${length}px`;
        label.leader.style.transform = `translate(${position.anchorX}px, ${position.anchorY}px) rotate(${Math.atan2(dy, dx)}rad)`;
      }
    }
  }

  updatePlayerGroupCount(group) {
    const text = tr(`${group.members.size}人`, `${formatNumber(group.members.size)} players`);
    group.count.textContent = text;
    // Explicit boxes keep collision layout in sync with scaling and locale changes,
    // without forcing a DOM layout read in the render loop.
    group.countWidth = 12 + Array.from(text).reduce((sum, char) => sum + (/[^\x00-\x7f]/.test(char) ? 10 : 6), 0);
    group.count.style.width = `${group.countWidth}px`;
    group.names.textContent = `${text} · ${group.nicknames.join(" · ")}`;
  }

  /** One badge per exact member set; the key rebuilds it whenever the party
   * walking together changes. Portrait URLs refresh per frame behind a dataset
   * fingerprint so rendered heads pop in as soon as they are available. */
  ensurePlayerGroup(cluster) {
    const key = cluster.map((entry) => entry.id).sort().join("+");
    let group = this.playerGroups.get(key);
    if (!group) {
      const element = document.createElement("div");
      element.className = "trail-player-group";
      element.hidden = true;
      const ring = document.createElement("div");
      ring.className = "trail-player-group-ring";
      const names = document.createElement("span");
      names.className = "trail-player-group-names";
      const count = document.createElement("span");
      count.className = "trail-player-group-count";
      element.append(ring, count, names);
      const leader = document.createElement("div");
      leader.className = "trail-player-leader trail-player-group-leader";
      leader.hidden = true;
      this.labelOverlay.append(leader, element);

      const members = new Map();
      const nicknames = [];
      for (const entry of cluster) {
        const participant = this.trace?.participants?.find((item) => item.id === entry.id);
        const nickname = participant?.nickname || entry.id;
        nicknames.push(nickname);
        const portrait = document.createElement("span");
        portrait.className = "trail-player-group-portrait";
        portrait.style.setProperty("--player-color", this.getPlayerColor(entry.id));
        portrait.title = nickname;
        const image = document.createElement("img");
        image.alt = "";
        image.hidden = true;
        const fallback = document.createElement("span");
        fallback.textContent = Array.from(nickname)[0] || "?";
        portrait.append(image, fallback);
        ring.append(portrait);
        members.set(entry.id, { element: portrait, image, fallback });
      }
      element.title = nicknames.join(" · ");
      group = { key, element, ring, count, names, leader, members, nicknames };
      this.updatePlayerGroupCount(group);
      this.playerGroups.set(key, group);
    }
    for (const [id, member] of group.members) {
      member.element.dataset.occluded = String(this.playerLabels.get(id)?.occluded === true);
      const url = this.playerPortraits.get(id) || null;
      const token = url || "";
      if (member.image.dataset.assetUrl === token) continue;
      member.image.dataset.assetUrl = token;
      if (url) {
        member.image.src = url;
        member.image.hidden = false;
        member.fallback.hidden = true;
      } else {
        member.image.removeAttribute("src");
        member.image.hidden = true;
        member.fallback.hidden = false;
      }
    }
    return group;
  }

  /** 自动巡游跟随：沿路径跟随玩家，每 60 秒自动轮换；◎ 锁定后停止轮换。 */
  startAutoFollow() {
    const id = [...this.playerObjects.keys()].find((key) => this.canFollowPlayer(key));
    if (id == null) return false;
    this.followAutoRotate = true;
    this.followUserOrbit = false;
    this.followAutoSwitchAt = performance.now() + 60_000;
    const sameTarget = this.followTargetId === id;
    this.setFollowTarget(id, { reason: "manual" });
    if (sameTarget) {
      // Choosing a follow mode is an explicit camera choice even when the
      // player stays the same. Record intent without snapping the current rig.
      ++this.cameraSelectionRevision;
      this.followChangeReason = "manual";
      this.followChangeRevision = this.cameraSelectionRevision;
    }
    this.emitFollowStatus();
    return true;
  }

  setFollowTarget(playerId, { reason = "manual" } = {}) {
    if (playerId !== null && playerId !== undefined && !this.playerObjects.has(playerId)) return;
    const next = playerId ?? null;
    // `== null` covers scenes whose constructor never ran (fixtures) where the
    // field is undefined rather than null: already-not-following is a no-op.
    if (next === null ? this.followTargetId == null : next === this.followTargetId) return;
    this.clearMapLootFocus();
    this.followTargetId = next;
    if (next === null) this.setFollowFov(null);
    if (this.sectionPlane) this.sectionPlane.footing.value.w = 0;
    this.surveyPreset = null;
    ++this.cameraSelectionRevision;
    this.followChangeReason = reason;
    this.followChangeRevision = this.cameraSelectionRevision;
    if (next !== null) {
      this.freeCamera.setMode("orbit", { focus: false });
      // Clear accumulated OrbitControls damping before taking ownership.
      const damping = this.controls.enableDamping;
      this.controls.enableDamping = false;
      this.controls.update();
      this.controls.enableDamping = damping;
      this.controls.enabled = false;
      this.updateFollowAnchor();
      const offset = this.followTmp.copy(this.camera.position).sub(this.followAnchor);
      const context = this.followViewContext();
      this.followViewMode = context.mode;
      this.followDistance = this.followDefaultDistance = context.defaultDistance;
      this.followAzimuth = Math.atan2(offset.x, offset.z);
      this.followPitch = 0.22;
      this.camera.up.set(0, 1, 0);
      this.camera.near = 0.08;
      this.camera.updateProjectionMatrix();
      this.followRig?.reset();
      this.followUserOrbit = false;
    } else {
      // 退出：以当前注视点为轨道中心，无缝交还用户。
      this.camera.getWorldDirection(this.followTmp);
      this.controls.target.copy(this.camera.position).addScaledVector(this.followTmp, 8);
      this.controls.enabled = true;
      this.followAutoRotate = false;
      this.followRig?.reset();
      for (const id of this.followTouches?.keys() || []) {
        try { this.canvas.releasePointerCapture?.(id); } catch { /* optional */ }
      }
      this.followTouches?.clear();
      if (this.followPointer) {
        try { this.canvas.releasePointerCapture?.(this.followPointer.id); } catch { /* optional */ }
        this.followPointer = null;
      }
    }
    this.syncKilnOrbitControls({ preserveView: next === null });
    this.applyFollowMarkerOverlay();
    this.emitFollowStatus();
  }

  cycleFollowTarget({ reason = "manual" } = {}) {
    const ids = [...this.playerObjects.keys()]
      .filter((id) => this.canFollowPlayer(id));
    if (!ids.length) return;
    const index = ids.indexOf(this.followTargetId);
    this.setFollowTarget(ids[(index + 1) % ids.length], { reason });
  }

  /** 用户通过 ◎ / 标记点击锁定某位玩家：关闭自动轮换。 */
  lockFollowTarget(playerId) {
    this.followAutoRotate = false;
    const sameTarget = this.followTargetId === playerId;
    this.setFollowTarget(playerId, { reason: "manual" });
    if (sameTarget) {
      ++this.cameraSelectionRevision;
      this.followChangeReason = "manual";
      this.followChangeRevision = this.cameraSelectionRevision;
    }
    this.emitFollowStatus();
  }

  emitFollowStatus() {
    const playerId = this.followTargetId;
    const participant = playerId !== null ? this.trace?.participants?.find((entry) => entry.id === playerId) : null;
    this.canvas.dispatchEvent(new CustomEvent("peaktrail-follow-status", {
      detail: {
        active: playerId !== null, playerId,
        name: participant?.nickname ?? playerId ?? null,
        autoRotate: playerId !== null && this.followAutoRotate,
        viewMode: this.followViewMode || "exterior",
        reason: this.followChangeReason,
      },
    }));
  }

  updateFollowAnchor() {
    const marker = this.playerObjects.get(this.followTargetId)?.marker;
    if (!marker) return false;
    marker.updateWorldMatrix(true, false);
    marker.getWorldPosition(this.followAnchor);
    return true;
  }

  ghostMarkerAtTime(playerId, time, maxGap = 1.5, blockingEvents = []) {
    const entries = this.trace?.appearanceTracks?.get(playerId) || [];
    let low = 0, high = entries.length;
    while (low < high) { const middle = (low + high) >>> 1; if (entries[middle].t <= time) low = middle + 1; else high = middle; }
    const entry = entries[low - 1], appearance = entry?.appearance;
    const pos = appearance?.ghostPosition;
    if (appearance?.ghostReady !== true || appearance.ghostActive !== true
      || !Array.isArray(pos) || pos.length !== 3 || !pos.every(Number.isFinite)) return null;
    const rotation = appearance.ghostRotation;
    const pose = { pos: [...pos], t: entry.t, activeSegment: entry.activeSegment, nativeVisible: appearance.ghostVisible,
      rotation: Array.isArray(rotation) && rotation.length === 4 && rotation.every(Number.isFinite) ? [...rotation] : null };
    const next = entries[low], nextAppearance = next?.appearance, nextPos = nextAppearance?.ghostPosition;
    const gap = next ? next.t - entry.t : Infinity;
    if (Number.isInteger(entry.activeSegment) && next?.activeSegment === entry.activeSegment
      && gap > 0 && gap <= maxGap && time > entry.t
      && nextAppearance?.ghostReady === true && nextAppearance.ghostActive === true
      && Array.isArray(nextPos) && nextPos.length === 3 && nextPos.every(Number.isFinite)
      && !blockingEvents.some(event => event.t > entry.t && event.t <= next.t)) {
      const alpha = Math.min(1, (time - entry.t) / gap);
      pose.pos = pos.map((value, index) => value + (nextPos[index] - value) * alpha);
      const nextRotation = nextAppearance.ghostRotation;
      if (pose.rotation && Array.isArray(nextRotation) && nextRotation.length === 4 && nextRotation.every(Number.isFinite)) {
        pose.rotation = new THREE.Quaternion().fromArray(pose.rotation).normalize()
          .slerp(new THREE.Quaternion().fromArray(nextRotation).normalize(), alpha).toArray();
      }
    }
    // activeSegment is team progress, not this flying entity's physical layer.
    // Its own position is clipped to the displayed layer's real bounds below.
    return pose;
  }

  canFollowPlayer(id) {
    const object = this.playerObjects.get(id);
    return Boolean(object?.marker && object.group?.visible !== false
      && (this.playerVisibility.get(id) ?? true)
      && (object.marker.userData.followable ?? object.marker.userData.replayVisible));
  }

  followViewContext() {
    const point = [this.followAnchor.x + this.origin.x,
      this.followAnchor.y / this.heightScale + this.origin.y, -this.followAnchor.z + this.origin.z];
    const layer = followLayerAtPosition(this.mapPack, this.activeSegment, point);
    const openFacade = this.facadeState?.available && !this.facadeState.visible && layer?.segment === this.activeSegment;
    const interiorLayer = isInteriorLayer(layer, this.mapPack?.route);
    const enclosure = interiorLayer ? this.mapPack?.mapEnclosures?.enclosures?.find(entry => entry.segment === layer.segment) : null;
    const center = enclosure?.interiorReference;
    const interiorReference = Array.isArray(center) && center.length === 3 && center.every(Number.isFinite)
      ? { center: [center[0] - this.origin.x, (center[1] - this.origin.y) * this.heightScale, this.origin.z - center[2]] } : null;
    const finaleKind = layer?.segment === 4 && this.activeSegment === 4 && interiorReference &&
      enclosure.interiorReferenceSource === "source-model-axis" ? finaleModelKind(enclosure) : null;
    const axisFollow = finaleKind === "kiln" ? interiorReference : null;
    let platformKind = null;
    if (this.isPacketNavigation && this.useMap && !this.airportPoints) {
      platformKind = finaleKind;
      if (this.activeSegment === 3 && layer?.segment === 3) {
        const branch = this.mapPack?.route?.branch;
        if (branch === "volcano-kiln") platformKind = "caldera";
        if (branch === "swamp-temple") platformKind = "gloom";
      }
    }
    const platformView = platformKind ? { kind: platformKind, center: finaleKind ? interiorReference.center : undefined,
      heightScale: this.heightScale, aspect: this.camera.aspect, fov: this.followOriginalFov ?? this.camera.fov } : null;
    const interior = !platformView && !axisFollow && !openFacade && interiorLayer;
    const mode = platformKind || (axisFollow ? "axis" : interior ? "interior" : "exterior");
    const defaultDistance = axisFollow || openFacade || platformKind === "citadel"
      ? OPEN_FINALE_FOLLOW_DISTANCE : interior ? FOLLOW_INTERIOR_DISTANCE : FOLLOW_DISTANCE;
    return { layer, interior, openFacade, defaultDistance, interiorReference, axisFollow, platformView, mode };
  }

  setFollowFov(value) {
    if (value == null && this.followOriginalFov == null) return;
    if (value != null) this.followOriginalFov ??= this.camera.fov;
    const next = value ?? this.followOriginalFov;
    if (value == null) this.followOriginalFov = null;
    if (this.camera.fov === next) return;
    this.camera.fov = next;
    this.camera.updateProjectionMatrix();
  }

  updateSummitFollow() {
    if (!this.summitShot || this.activeSegment !== 4 || !(this.currentTime >= this.summitArrival)) return false;
    if (this.followViewMode !== "summit") {
      this.followViewMode = "summit";
      this.followDistance = this.followDefaultDistance = FOLLOW_DISTANCE;
      this.followRig.reset();
      this.emitFollowStatus();
    }
    this.setFollowFov(null);
    this.followForegroundNear = 0.08;
    const { eye, target } = this.summitShot;
    const focus = this.controls.target.set(target[0] - this.origin.x,
      (target[1] - this.origin.y) * this.heightScale, this.origin.z - target[2]);
    this.camera.position.set(eye[0] - this.origin.x, (eye[1] - this.origin.y) * this.heightScale,
      this.origin.z - eye[2]).sub(focus).multiplyScalar(this.followDistance / this.followDefaultDistance).add(focus);
    this.camera.lookAt(focus);
    this.camera.updateWorldMatrix(true, false);
    return true;
  }

  updateFollowCamera(deltaSeconds) {
    if (this.updateSummitFollow()) return;
    const object = this.playerObjects.get(this.followTargetId);
    if (!object?.marker || !this.canFollowPlayer(this.followTargetId) || !this.updateFollowAnchor()) {
      if (this.followAutoRotate) {
        const next = [...this.playerObjects.keys()].find((id) => this.canFollowPlayer(id));
        if (next) { this.setFollowTarget(next, { reason: "automatic" }); return; }
      }
      this.setFollowTarget(null, { reason: "unavailable" });
      return;
    }

    // 自动巡游：每 60 秒轮换到下一位玩家（◎ 锁定后关闭）。
    if (this.followAutoRotate && performance.now() >= this.followAutoSwitchAt) {
      this.followAutoSwitchAt = performance.now() + 60_000;
      this.cycleFollowTarget({ reason: "automatic" });
      return;
    }

    const fixedFollow = this.isPacketNavigation;
    this.currentTerrainQuery();
    const context = this.followViewContext();
    const viewMode = context.mode;
    if (viewMode !== this.followViewMode || context.defaultDistance !== this.followDefaultDistance) {
      const keepZoom = this.facadeState?.available && this.followDistance !== this.followDefaultDistance;
      this.followViewMode = viewMode;
      this.followDefaultDistance = context.defaultDistance;
      this.followDistance = keepZoom ? THREE.MathUtils.clamp(this.followDistance,
        context.interior ? FOLLOW_INTERIOR_MIN_DISTANCE : FOLLOW_MIN_DISTANCE,
        context.interior ? FOLLOW_INTERIOR_MAX_DISTANCE : FOLLOW_MAX_DISTANCE)
        : context.defaultDistance;
      if (!this.facadeState?.available) this.followUserOrbit = false;
      this.followRig.reset();
      this.emitFollowStatus();
    }
    const manual = !fixedFollow && !context.axisFollow && this.followUserOrbit;
    const climbAzimuth = !fixedFollow && !context.interior && context.layer?.segment >= 0 && context.layer.segment < 4
      && uphillLandmarkBuilds.has(String(this.mapPack?.gameBuildId)) ? 0 : null;
    const section = context.openFacade && !context.platformView ? this.sectionPlane : null;
    if (section) {
      section.footing.value.set(this.followAnchor.x, this.followAnchor.y + 0.15, this.followAnchor.z, 3);
      // Pipe's native faces point into the shaft. An outside axis orbit must
      // remove the near half and retain the visible far wall; reflecting this
      // cut toward the contact wall would retain only back-facing surfaces.
      // The small footing patch still preserves the player's contact below.
      section.keepContactWall = !manual && !context.axisFollow;
    }
    const result = this.followRig.update(this.followAnchor, deltaSeconds, {
      cameraPosition: this.camera.position, distance: this.followDistance,
      azimuth: this.followAzimuth, pitch: this.followPitch, manual, fixedFollow,
      climbAzimuth, interior: context.interior, interiorReference: context.interiorReference,
      axisFollow: context.axisFollow, platformView: context.platformView,
      sectionPlane: section,
      discontinuity: this.followDiscontinuity,
    });
    this.followDiscontinuity = false;
    if (!result) return;
    this.setFollowFov(result.fov);
    if (!manual) { this.followAzimuth = result.azimuth; this.followPitch = result.pitch; }
    this.camera.position.copy(result.position);
    this.camera.lookAt(result.target);
    this.camera.updateWorldMatrix(true, false);
    // Clear only the immediate camera foreground, never the full path to a
    // player. GPU near clipping covers every surface without ray-sampling gaps
    // or deleting a whole merged terrain renderer. Close indoor views keep
    // the player comfortably beyond the plane; no camera push or edge fade.
    const depth = -this.followTmp.copy(this.followAnchor).applyMatrix4(this.camera.matrixWorldInverse).z;
    // Citadel's native tower axis passes through close masonry and ornaments.
    // Its stairs remain visible with the normal near-eye clearance.
    const clearForeground = fixedFollow && (!context.platformView || context.platformView.kind === "citadel");
    this.followForegroundNear = clearForeground ? Math.max(0.08, Math.min(6, depth * 0.2)) : 0.08;
    if ((fixedFollow || context.axisFollow) && section) {
      const back = result.position, target = result.target;
      orientSectionPlane(section, back.x - target.x, back.z - target.z, back);
    }
    // OrbitControls 目标同步：退出跟随时无缝交还。
    this.controls.target.copy(result.target);
  }

  usesUncutFinale() {
    if (!this.isPacketNavigation || this.activeSegment !== 4) return false;
    const branch = this.mapPack?.route?.branch;
    return branch === "volcano-kiln" || branch === "swamp-temple"
      || Boolean(this.mapPack?.mapEnclosures?.enclosures?.some(entry => entry.segment === 4 && finaleModelKind(entry)));
  }

  updateSectionPlane() {
    const section = this.sectionPlane;
    if (!section) return;
    if (!this.facadeState?.available || this.facadeState.visible || this.usesUncutFinale()) {
      section.value.w = 0;
      section.footing.value.w = 0;
      return;
    }
    const direction = this.camera.getWorldDirection(this.followTmp);
    orientSectionPlane(section, -direction.x, -direction.z, this.camera.position);
  }

  renderMapFrame() {
    // Use the same near plane for opaque depth, fog/water and the main pass.
    // Restore it even on a WebGL error: orbit, item-focus snapshots, picking
    // and DOM portraits must never inherit this render-only foreground cut.
    const originalNear = this.camera.near;
    const near = this.isPacketNavigation && this.followTargetId != null
      && Number.isFinite(this.followForegroundNear) ? this.followForegroundNear : originalNear;
    this.lastRenderedNear = near;
    const changed = near !== originalNear;
    try {
      if (changed) { this.camera.near = near; this.camera.updateProjectionMatrix(); }
      this.fogDepthPass.render({ renderer: this.renderer, scene: this.scene, camera: this.camera,
        fogEntries: this.worldRenderer.entries.values(), depthEntries: this.waterDepthEntries,
        hiddenRoots: [this.trailRoot, this.gridRoot, this.communityOverlay?.root, this.mapLootOverlay?.root, this.itemEventOverlay?.root].filter(Boolean) });
      if (this.renderFailure || this.contextLost) return;
      this.renderer.render(this.scene, this.camera);
    } finally {
      if (changed) { this.camera.near = originalNear; this.camera.updateProjectionMatrix(); }
    }
  }

  /** Geometry markers retain real depth; DOM portraits remain visible above it. */
  applyFollowMarkerOverlay() {
    for (const entry of this.playerObjects.values()) {
      entry.marker.traverse((node) => {
        if (!node.isMesh) return;
        const materials = Array.isArray(node.material) ? node.material : [node.material];
        for (const material of materials) {
          material.depthTest = true;
        }
        node.renderOrder = 0;
      });
    }
  }

  onFollowPointerDown(event) {
    this.mapLootFocus?.interrupt();
    this.lootPointerIds ||= new Set();
    this.lootPointerIds.add(event.pointerId);
    if (event.pointerType === "touch" && this.followTargetId !== null && this.freeCamera.mode !== "free") {
      this.followTouches ||= new Map();
      this.followTouches.set(event.pointerId, { id: event.pointerId, x: event.clientX, y: event.clientY });
      event.preventDefault();
      try { this.canvas.setPointerCapture?.(event.pointerId); } catch { /* optional */ }
      if (this.followTouches.size > 1) { this.followDownAt = null; return; }
    }
    if (event.isPrimary === false || event.button !== 0 || this.lootPointerIds.size > 1) {
      this.followDownAt = null;
      return;
    }
    this.followDownAt = { id: event.pointerId, x: event.clientX, y: event.clientY, time: performance.now(), moved: false,
      cameraSnapshot: this.mapLootFocus?.capture() };
    if (this.followTargetId === null || this.freeCamera.mode === "free") return;
    event.preventDefault();
    this.followPointer = { id: event.pointerId, x: event.clientX, y: event.clientY };
    try { this.canvas.setPointerCapture?.(event.pointerId); } catch { /* optional */ }
  }

  onFollowPointerMove(event) {
    if (this.followTouches?.has(event.pointerId)) {
      const previous = [...this.followTouches.values()];
      this.followTouches.set(event.pointerId, { id: event.pointerId, x: event.clientX, y: event.clientY });
      if (this.followTouches.size > 1) {
        const next = [...this.followTouches.values()];
        const before = Math.hypot(previous[0].x - previous[1].x, previous[0].y - previous[1].y);
        const after = Math.hypot(next[0].x - next[1].x, next[0].y - next[1].y);
        if (before > 0 && after > 0) this.onFollowWheel({ deltaY: Math.log(before / after) / 0.001, preventDefault() {} });
        event.preventDefault();
        return;
      }
    }
    if (this.followDownAt && (this.followDownAt.id === undefined || this.followDownAt.id === event.pointerId)
        && Math.hypot(event.clientX - this.followDownAt.x, event.clientY - this.followDownAt.y) > 6) this.followDownAt.moved = true;
    if (this.followTargetId === null || this.freeCamera.mode === "free" || this.followPointer?.id !== event.pointerId) return;
    const dx = event.clientX - this.followPointer.x;
    const dy = event.clientY - this.followPointer.y;
    this.followPointer.x = event.clientX;
    this.followPointer.y = event.clientY;
    if (!Number.isFinite(dx + dy)) return;
    event.preventDefault();
    if (this.isPacketNavigation || this.followViewMode === "axis") return;
    this.followUserOrbit = true;
    this.followAzimuth -= dx * 0.006;
    this.followPitch = THREE.MathUtils.clamp(this.followPitch + dy * 0.005, -0.45, 1.3);
  }

  onFollowPointerUp(event) {
    this.lootPointerIds?.delete(event.pointerId);
    if (this.followTouches?.has(event.pointerId)) {
      this.followTouches.delete(event.pointerId);
      try { this.canvas.releasePointerCapture?.(event.pointerId); } catch { /* optional */ }
      this.followPointer = this.followTouches.values().next().value || null;
      this.followDownAt = null;
      return;
    }
    if (this.followPointer?.id === event.pointerId) {
      this.followPointer = null;
      try { this.canvas.releasePointerCapture?.(event.pointerId); } catch { /* optional */ }
    }
    // A real tap selects a player first, then a map item; drags never select.
    if (!this.followDownAt || event.button !== 0 || this.followDownAt.id !== undefined && this.followDownAt.id !== event.pointerId) return;
    const down = this.followDownAt;
    const moved = Math.hypot(event.clientX - down.x, event.clientY - down.y);
    const elapsed = performance.now() - down.time;
    this.followDownAt = null;
    if (down.moved || moved > 6 || elapsed > 500 || this.lootPointerIds?.size) return;
    const hit = this.pickPlayerMarker(event);
    if (hit) { this.lockFollowTarget(hit); return; }
    const item = this.pickItemEvent?.(event);
    if (item) { this.canvas.dispatchEvent(new CustomEvent("peaktrail-item-event", { detail: { id: item.id } })); return; }
    const marker = this.pickMapLootMarker(event);
    if (marker) this.mapLootFocus?.focus(marker, down.cameraSnapshot);
  }

  onFollowPointerCancel(event) {
    this.lootPointerIds?.delete(event.pointerId);
    if (this.followTouches?.has(event.pointerId)) {
      this.followTouches.delete(event.pointerId);
      try { this.canvas.releasePointerCapture?.(event.pointerId); } catch { /* optional */ }
      this.followPointer = this.followTouches.values().next().value || null;
      this.followDownAt = null;
      return;
    }
    this.followDownAt = null;
    if (this.followPointer?.id === event.pointerId) {
      this.followPointer = null;
      try { this.canvas.releasePointerCapture?.(event.pointerId); } catch { /* optional */ }
    }
  }

  pickMapLootMarker(event) {
    const rect = this.canvas.getBoundingClientRect?.();
    if (!(rect?.width > 0 && rect.height > 0)) return null;
    return this.mapLootOverlay?.pickScreen?.({ x: event.clientX - rect.left, y: event.clientY - rect.top,
      width: rect.width, height: rect.height, camera: this.camera }) ?? null;
  }

  mapLootFocusTerrainQuery(marker) {
    if (!this.terrainRoot?.children?.length) return null;
    const segment = Number.isInteger(marker?.segment) && marker.segment >= 0 ? marker.segment : this.activeSegment;
    const layerId = marker?.scope === "global" || marker?.layerId === "global" ? null : marker?.layerId;
    const visible = this.terrainRoot.children.filter(group => group.visible !== false);
    let roots = visible.filter(group => layerId ? group.userData.layerId === layerId
      : segment != null && group.userData.segment === segment);
    if (!roots.length && !layerId && segment == null && Array.isArray(marker?.pos)) {
      // A global-parent prop has no chapter assignment. In overview, bound the
      // query to its nearest already loaded source layer; these bounds select
      // a query index only and never act as a camera collision surface.
      const nearest = visible.map(group => {
        const layer = group.userData.mapLayer;
        const distance = layer ? Math.hypot(...["X", "Y", "Z"].map((axis, index) => Math.max(
          layer[`min${axis}`] - marker.pos[index], 0, marker.pos[index] - layer[`max${axis}`]))) : Infinity;
        return { group, distance };
      }).sort((a, b) => a.distance - b.distance)[0];
      if (Number.isFinite(nearest?.distance)) roots = [nearest.group];
    }
    if (this.enclosureContext?.root?.visible) roots.push(this.enclosureContext.root);
    if (!roots.length) return null;
    // Only this loaded chapter and its visible context are indexed. Geometry
    // trees are shared with follow queries; no other map or hidden layer loads.
    const key = JSON.stringify([this.buildToken, this.geometrySelectionToken, this.heightScale, this.origin.toArray(),
      roots.map(root => [root.uuid, root.children.length, root.userData.loaded])]);
    if (this.lootFocusTerrainKey !== key) {
      this.lootFocusTerrain?.dispose();
      this.lootFocusTerrain = new FollowTerrainQuery(THREE).setRoots(roots);
      this.lootFocusTerrainKey = key;
    }
    const querySegment = roots[0]?.userData.segment ?? segment;
    const enclosure = this.mapPack?.mapEnclosures?.enclosures?.find(entry => entry.segment === querySegment);
    const center = enclosure?.interiorReference;
    return { query: this.lootFocusTerrain, interiorReference: center ? new THREE.Vector3(center[0] - this.origin.x,
      (center[1] - this.origin.y) * this.heightScale, -(center[2] - this.origin.z)) : null };
  }

  restoreMapLootView() { return this.mapLootFocus?.restore() ?? false; }

  clearMapLootFocus(options) { return this.mapLootFocus?.clear(options) ?? false; }

  pickPlayerMarker(event) {
    const rect = this.canvas.getBoundingClientRect();
    const pointer = new THREE.Vector2(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(pointer, this.camera);
    const markers = [...this.playerObjects.values()].map((entry) => entry.marker);
    if (!markers.length) return null;
    const hits = this.raycaster.intersectObjects(markers, true);
    for (const hit of hits) {
      let owner = hit.object;
      while (owner && !owner.userData?.playerId) owner = owner.parent;
      if (owner?.userData?.playerId && (this.playerVisibility.get(owner.userData.playerId) ?? true)) {
        return owner.userData.playerId;
      }
    }
    return null;
  }

  onFollowWheel(event) {
    this.mapLootFocus?.interrupt();
    if (this.followTargetId === null || this.freeCamera.mode === "free") return;
    event.preventDefault();
    const interior = this.followViewMode === "interior";
    this.followDistance = THREE.MathUtils.clamp(this.followDistance * Math.exp(event.deltaY * 0.001),
      interior ? FOLLOW_INTERIOR_MIN_DISTANCE : FOLLOW_MIN_DISTANCE,
      interior ? FOLLOW_INTERIOR_MAX_DISTANCE : FOLLOW_MAX_DISTANCE);
  }

  updateCameraMarkerVisibility() {
    // A torso-anchored interior camera can sit inside its own sphere/cone.
    // Hide only nearby presentation markers, not data or recorded trails;
    // restore them automatically when the free camera moves away.
    this.markerWorldPosition ||= new THREE.Vector3();
    const clearance = 1.8 * Math.max(1, this.heightScale);
    for (const { marker } of this.playerObjects.values()) {
      marker.updateWorldMatrix(true, false);
      marker.getWorldPosition(this.markerWorldPosition);
      marker.visible = Boolean(marker.userData.replayVisible)
        && this.camera.position.distanceToSquared(this.markerWorldPosition) > clearance * clearance;
    }
  }

  currentTerrainQuery() {
    if (this.followTerrainDirty) {
      const visible = this.terrainRoot.children.filter(group => group.visible);
      if (this.enclosureContext?.root?.visible && this.enclosureContext.root.userData.loaded) visible.push(this.enclosureContext.root);
      this.followTerrain.setRoots(visible);
      this.followTerrainDirty = false;
      this.followRig.invalidate();
    }
    return this.followTerrain;
  }

  setTime(seconds) {
    const nextTime = Math.max(0, Number(seconds) || 0);
    const discontinuity = nextTime < this.currentTime - 0.01 || nextTime > this.currentTime + 1;
    if (discontinuity) this.followDiscontinuity = true;
    this.currentTime = nextTime;
    const worldPlayers = [];
    for (const {
      group,
      line,
      outline,
      occludedLine,
      marker,
      samples,
      blockingEvents,
      lifecycleEvents,
      maxGap,
    } of this.playerObjects.values()) {
      line.geometry.instanceCount = binaryUpperBound(line.userData.endTimes, this.currentTime);
      line.visible = this.showTracks;
      outline.visible = this.showTracks;
      occludedLine.visible = this.showTracks;
      const regular = sampleAtTime(samples, this.currentTime, maxGap, blockingEvents);
      const poses = this.trace?.packetMotion?.get(group.userData.playerId)?.poses;
      const sample = poses?.length ? packetPoseAt(poses, this.currentTime, regular, blockingEvents) : regular;
      const ghost = this.ghostMarkerAtTime(group.userData.playerId, this.currentTime, maxGap, blockingEvents);
      const markerState = ghost || sample;
      const latestLifecycle = lifecycleEvents.findLast((event) => event.t <= this.currentTime);
      const isPresent = latestLifecycle?.type !== "leave"
        && (!this.isPacketNavigation || latestLifecycle?.type !== "join" || markerState?.t >= latestLifecycle.t);
      const life = latestLifeEventBefore(this.trace, group.userData.playerId, this.currentTime, MARKER_LIFE_EVENT_TYPES);
      if (!ghost && sample && this.currentTime - sample.t <= maxGap && isPresent && life?.type !== "death" && (this.playerVisibility.get(group.userData.playerId) ?? true)) worldPlayers.push(sample);
      const segmentMatches =
        markerState && (this.activeSegment === null || !Number.isInteger(markerState.segment) || markerState.segment === this.activeSegment);
      const displayBounds = this.useMap && this.activeSegment !== null ? this.viewBounds() : null;
      const spatiallyVisible = markerInDisplayBounds(markerState, displayBounds, this.activeSegment);
      marker.visible = Boolean(this.showMarkers && markerState && segmentMatches && isPresent && spatiallyVisible);
      marker.userData.replayVisible = marker.visible;
      // Chapter selection filters geometry. A known teammate in another part
      // of this same loaded scene can still provide a bearing on the map.
      marker.userData.directionOnly = this.isPacketNavigation && this.showMarkers && !marker.visible && isPresent
        && Boolean(markerState?.pos?.length === 3 && markerState.pos.every(Number.isFinite));
      marker.userData.ghost = Boolean(ghost);
      if (this.platformOverlay) marker.userData.navigationSample = ghost ? null : sample;
      marker.userData.nativeGhostVisible = ghost?.nativeVisible ?? null;
      marker.userData.followable = Boolean(markerState && segmentMatches && isPresent
        && (ghost || life?.type !== "death" && this.currentTime - sample.t <= maxGap) && spatiallyVisible);
      if (markerState) {
        marker.position.set(
          markerState.pos[0] - this.origin.x,
          markerState.pos[1] - this.origin.y,
          markerState.pos[2] - this.origin.z,
        );
        if (ghost?.rotation) marker.quaternion.fromArray(ghost.rotation).normalize();
        else marker.rotation.set(0, THREE.MathUtils.degToRad(markerState.yaw || 0), 0);
      }
      group.visible = this.playerVisibility.get(group.userData.playerId) ?? true;
    }
    this.worldRenderer.update(this.currentTime, { players: worldPlayers, heightScale: this.heightScale,
      segment: this.activeSegment,
      bounds: this.useMap && this.activeSegment !== null ? this.viewBounds() : null });
    this.updateAttackFeed();
    this.itemEventOverlay?.setTime(this.currentTime, this.playerVisibility);
    updateRecordedMineVisibility(this.terrainRoot, this.worldRenderer.objects, this.trace?.events, this.currentTime);
    // The verified map sidecar identifies original fog surfaces even when a
    // captured world is empty or its live fog has moved. Never leave a fixed
    // initial surface behind the real replay, or guess association by proximity.
    const fogReplacements = (this.trace?.worldTimeline?.fogCaptured ?? this.trace?.worldTimeline?.captured)
      ? this.worldRenderer.mapFog?.volumes || [] : this.worldRenderer.objects;
    updateMapFogSurfaceVisibility(this.terrainRoot, this.worldRenderer.enabled ? fogReplacements : []);
  }

  setGameAssetPack(pack) {
    this.gameAssetPack = pack;
    this.worldRenderer.setData(this.trace, pack, this.origin);
    this.setTime(this.currentTime);
  }

  /** Live sources grow their tracks in place; rebuild only the trail geometry,
   * labels and time-driven state (terrain, camera and bounds stay untouched). */
  refreshTracks() {
    if (!this.trace) return;
    this.buildTracks();
    this.setTime(this.currentTime);
  }

  setWorldVisibility(visible) {
    this.worldRenderer.enabled = Boolean(visible);
    this.setTime(this.currentTime);
  }

  setCommunityOverlay(input = { mode: "off" }) {
    if (!input || input.mode === "off" || input.stageIndex === null || input.stageIndex === undefined) {
      this.communityOverlay?.clear();
      return true;
    }
    if (!this.useMap || !this.mapPack?.mapPackId || input.mapPackId !== this.mapPack.mapPackId
        || !Number.isInteger(input.stageIndex) || input.stageIndex < 0
        || !this.mapPack.layers?.some(layer => layer.segment === input.stageIndex)
        || this.activeSegment !== null && input.stageIndex !== this.activeSegment) {
      this.communityOverlay?.clear();
      return false;
    }
    try {
      if (!this.communityOverlay) {
        this.communityOverlay = new CommunityRouteOverlay();
        this.worldRoot.add(this.communityOverlay.root);
      }
      this.communityOverlay.setViewport(this.viewportWidth, this.viewportHeight);
      this.communityOverlay.setData(input, this.origin, this.heightScale);
      return true;
    } catch {
      this.communityOverlay?.clear();
      return false;
    }
  }

  setItemEvents(input = { enabled: false }) {
    if (!this.itemEventOverlay && !input.enabled) return;
    if (!this.itemEventOverlay) { this.itemEventOverlay = new ItemEventOverlay(this.canvas); this.worldRoot.add(this.itemEventOverlay.root); }
    const valid = input.live ? Boolean(this.trace) : this.useMap && input.mapPackId === this.mapPack?.mapPackId;
    this.itemEventOverlay.setData({ ...input, enabled: input.enabled && valid, playerVisibility: this.playerVisibility }, this.origin, this.heightScale);
  }

  selectItemEvent(id) { this.itemEventOverlay?.select(id); }

  pickItemEvent(event) {
    const rect = this.canvas.getBoundingClientRect();
    return this.itemEventOverlay?.pickScreen({ x: event.clientX - rect.left, y: event.clientY - rect.top, width: rect.width, height: rect.height, camera: this.camera });
  }

  focusItemEvent(event) {
    if (!event?.pos) return;
    this.focusWorldEvent({ ...event, objectId: event.id });
    this.setCameraPlacementNote("道具事件 · 记录位置", "Item event · recorded location");
  }

  setMapLoot({ mapPackId, markers = [], types = null, enabled = false } = {}) {
    if (!this.mapLootOverlay) return false;
    if (!this.useMap || !enabled || mapPackId !== this.mapPack?.mapPackId) {
      this.mapLootOverlay.clear();
      this.mapLootFocus?.reconcile([]);
      return false;
    }
    this.syncMapLootContext();
    this.mapLootOverlay.setData(markers);
    this.mapLootOverlay.setFilters({ enabled: true, types });
    this.mapLootFocus?.reconcile(this.mapLootOverlay.visibleMarkers);
    return true;
  }

  syncMapLootContext() {
    this.mapLootOverlay?.setContext({ origin: this.origin, heightScale: this.heightScale,
      activeSegment: this.activeSegment, selectedLayerId: this.selectedLayer()?.id ?? null });
  }

  setHeightScale(value) {
    const next = THREE.MathUtils.clamp(Number(value) || 1, 0.2, 5);
    const changed = next !== this.heightScale;
    if (changed) this.clearMapLootFocus();
    this.heightScale = next;
    this.applyHeightScale();
    if (changed && this.surveyPreset && this.freeCamera.mode === "orbit" && this.followTargetId == null) {
      this.applySurveyPreset(this.surveyPreset);
    }
    this.setTime(this.currentTime);
  }

  applyHeightScale() {
    this.followTerrainDirty = true;
    this.followRig?.reset();
    this.terrainRoot.scale.y = this.heightScale;
    this.trailRoot.scale.y = this.heightScale;
    if (this.communityOverlay) this.communityOverlay.root.scale.y = this.heightScale;
    if (this.itemEventOverlay) this.itemEventOverlay.root.scale.y = this.heightScale;
    this.worldRenderer.root.scale.y = this.heightScale;
    if (this.sourceWater) this.sourceWater.root.scale.y = this.heightScale;
    if (this.enclosureContext) this.enclosureContext.root.scale.y = this.heightScale;
    for (const entry of this.waterDepthEntries || []) entry.depthMaterial.uniforms.heightScale.value = this.heightScale;
    this.syncMapLootContext();
  }

  setTrackVisibility(visible) {
    this.showTracks = Boolean(visible);
    this.setTime(this.currentTime);
  }

  setMarkerVisibility(visible) {
    this.showMarkers = Boolean(visible);
    this.setTime(this.currentTime);
  }

  setPlayerVisibility(playerId, visible) {
    this.playerVisibility.set(playerId, Boolean(visible));
    const object = this.playerObjects.get(playerId);
    if (object) object.group.visible = Boolean(visible);
    this.setTime(this.currentTime);
  }

  setActiveSegment(segment, { reason = "manual" } = {}) {
    const next = segment === null || segment === "all" ? null : Number(segment);
    if (next === this.activeSegment) return;
    this.clearMapLootFocus();
    this.lootFocusTerrain?.dispose();
    this.lootFocusTerrain = null;
    this.lootFocusTerrainKey = null;
    this.communityOverlay?.clear();
    this.activeSegment = next;
    ++this.geometrySelectionToken;
    // At the Citadel entrance the visible exterior is the next chapter's
    // native shell. Keep it on screen until that chapter mounts its own copy.
    const adjacent = this.enclosureContext;
    if (!adjacent?.root.userData.sourceSegments?.includes(next)
        || adjacent.entries?.some(entry => entry.segment === next && entry.sourceRootName === "VolcanoModel"))
      adjacent?.clear();
    this.applyLayerVisibility();
    if (this.trace) this.buildTracks();
    this.setTime(this.currentTime);
    if (this.followTargetId == null) this.fitView({ reason });
    const selected = this.activeSegment;
    const cameraRevision = this.cameraSelectionRevision;
    const buildRevision = this.buildToken;
    const selectionRevision = this.geometrySelectionToken;
    void this.ensureGeometryLayers().then(() => {
      if (this.followTargetId != null || selected !== this.activeSegment || buildRevision !== this.buildToken
          || selectionRevision !== this.geometrySelectionToken || cameraRevision !== this.cameraSelectionRevision) return;
      if (this.summitCameraBounds() || this.nadirGeometryBounds() || this.enclosureContext?.bounds) this.fitView({ reason });
      else if (this.trace && isInteriorLayer(this.selectedLayer(), this.mapPack?.route)) this.enterInteriorView(false, { reason });
      else if (this.cameraSubjectParts()?.length) this.fitView({ reason });
    });
  }

  setViewIntent(intent, { reason = "manual" } = {}) {
    this.clearMapLootFocus();
    this.viewIntent = intent === "summit" ? "summit" : null;
    this.syncExteriorVisibility();
    if (this.followTargetId == null) {
      this.fitView({ reason });
      if (this.trace && !this.viewIntent && isInteriorLayer(this.selectedLayer(), this.mapPack?.route)) this.enterInteriorView(false, { reason });
    }
  }

  applyLayerVisibility() {
    this.syncMapLootContext();
    this.followTerrain?.dispose?.();
    this.followTerrainDirty = true;
    this.sourceWater?.setSegment(this.activeSegment);
    for (const group of this.terrainRoot.children) {
      if (group.userData.campfire && this.geometryRole(group) === "campfire" && group.userData.loaded) {
        const retained = retainNativeCampfire(group);
        group.userData.campOnly = retained.batches > 0;
        group.userData.loaded = false;
        delete group.userData.cameraSubjectParts;
        this.geometryLoads.delete(group.userData.mapLayer.id);
      }
      const isVoid = String(group.userData.mapLayer?.biome).toLowerCase() === "void";
      group.visible = this.activeSegment === null ? !isVoid : group.userData.segment === this.activeSegment
        || Boolean(group.userData.campOnly && this.geometryRole(group) === "campfire");
      if (group.visible && group.userData.campfire?.includedInNextEnclosure) {
        const covered = this.campfireCoveredByShell(group);
        if (group.userData.campfireHiddenByShell !== covered) {
          group.traverse(mesh => { if (mesh.userData.nativeCampfire) mesh.visible = !covered; });
          group.userData.campfireHiddenByShell = covered;
          delete group.userData.cameraSubjectParts;
        }
      }
    }
    this.syncExteriorVisibility();
    // Rebuild only on geometry/selection changes; no per-frame scene traversal.
    this.waterDepthEntries = collectWaterDepthEntries(this.terrainRoot, this.heightScale);
  }

  syncExteriorVisibility() {
    let available = false;
    const sectionEnabled = !this.usesUncutFinale();
    const center = this.mapPack?.mapEnclosures?.enclosures?.find(entry => entry.segment === this.activeSegment)?.interiorReference;
    for (const group of this.terrainRoot.children) {
      const layer = group.userData.mapLayer;
      if (!group.userData.loaded || layer?.segment !== 4 || !isInteriorLayer(layer, this.mapPack?.route)) continue;
      const current = Boolean(this.useMap && this.activeSegment === layer.segment && center);
      const selected = current && this.viewIntent !== "summit";
      if (!current && !group.userData.kilnSkinHidden) continue;
      group.userData.kilnSkinHidden = false;
      group.traverse(mesh => {
        if (sectionEnabled && selected && mesh.userData.exteriorFacade === true) available = true;
        if (mesh.userData.kilnOuterSkin !== true) return;
        // Retain the complete landmark when viewed from Caldera. The summit's
        // long external supports stay peeled in every active Kiln view; its
        // source platform and short collar are separate retained geometry.
        const hidden = mesh.userData.kilnPeakSupport === true ? current : selected;
        mesh.visible = !hidden;
        if (hidden) group.userData.kilnSkinHidden = true;
      });
    }
    if (available && this.sectionPlane) {
      this.sectionPlane.axisX = center[0] - this.origin.x;
      this.sectionPlane.axisZ = this.origin.z - center[2];
    }
    const visible = available && this.exteriorVisible === true;
    if (Boolean(this.facadeState?.available) === available && Boolean(this.facadeState?.visible) === visible) return;
    this.facadeState = { available, visible };
    this.updateSectionPlane();
    this.followRig?.invalidate();
    this.canvas.dispatchEvent(new CustomEvent("peaktrail-facade-change", { detail: { available, visible } }));
  }

  setExteriorVisible(visible) {
    if (!this.facadeState?.available || this.exteriorVisible === visible) return;
    this.exteriorVisible = Boolean(visible);
    this.syncExteriorVisibility();
  }

  getPlayerColor(playerId) {
    if (!this.playerColors.has(playerId)) {
      const index = hashString(playerId) % PLAYER_COLORS.length;
      this.playerColors.set(playerId, PLAYER_COLORS[index]);
    }
    return this.playerColors.get(playerId);
  }

  viewBounds() {
    const layer = this.activeSegment === null ? null : this.mapPack?.layers.find((entry) => entry.segment === this.activeSegment);
    if (layer) return { min: [layer.minX, layer.minY, layer.minZ], max: [layer.maxX, layer.maxY, layer.maxZ] };
    return this.useMap ? this.currentBounds : this.trace?.bounds || this.currentBounds;
  }

  selectedLayer() { return this.mapPack?.layers.find((entry) => entry.segment === this.activeSegment) || null; }

  kilnOrbitAxis() {
    if (!this.useMap || this.activeSegment !== 4 || this.viewIntent === "summit" || this.airportPoints
        || !isInteriorLayer(this.selectedLayer(), this.mapPack?.route)) return null;
    const enclosure = this.mapPack?.mapEnclosures?.enclosures?.find(entry => entry.segment === 4);
    const center = enclosure?.interiorReference;
    if (enclosure?.sourceRootName !== "VolcanoModel" || enclosure.sourceModelName !== "Pipe"
        || enclosure.interiorReferenceSource !== "source-model-axis" || !Array.isArray(center)
        || center.length !== 3 || !center.every(Number.isFinite)) return null;
    return [center[0] - this.origin.x, (center[1] - this.origin.y) * this.heightScale, this.origin.z - center[2]];
  }

  syncKilnOrbitControls({ preserveView = false } = {}) {
    // Item inspection owns its close-up target, including interrupted flights.
    // Keep the original pan preference so returning to the chapter can lock
    // the axis again without forgetting what to restore outside the Kiln.
    if (this.mapLootFocus?.marker || this.mapLootFocus?.animation) {
      if (this.kilnOrbitPan !== undefined) this.controls.enablePan = this.kilnOrbitPan;
      return;
    }
    const axis = this.freeCamera?.mode === "orbit" && this.followTargetId == null ? this.kilnOrbitAxis() : null;
    if (!axis) {
      if (this.kilnOrbitPan !== undefined) {
        this.controls.enablePan = this.kilnOrbitPan;
        delete this.kilnOrbitPan;
      }
      return;
    }
    this.kilnOrbitPan ??= this.controls.enablePan;
    this.controls.enablePan = false;
    let y = this.controls.target.y;
    if (preserveView) {
      const direction = this.camera.getWorldDirection(new THREE.Vector3());
      const horizontal = direction.x ** 2 + direction.z ** 2;
      const t = horizontal > 1e-10 ? ((axis[0] - this.camera.position.x) * direction.x
        + (axis[2] - this.camera.position.z) * direction.z) / horizontal : 0;
      if (t > 0) y = this.camera.position.y + direction.y * t;
    }
    this.controls.target.set(axis[0], y, axis[2]);
    this.camera.lookAt(this.controls.target);
  }

  summitCameraBounds() {
    const peak = this.mapPack?.mapPeak;
    return this.useMap && this.viewIntent === "summit" && peak?.segment === this.activeSegment
      ? peak.collisionBounds : null;
  }

  nadirGeometryBounds() {
    const layer = this.selectedLayer();
    if (!this.useMap || String(layer?.biome).toLowerCase() !== "void" || !supportsNadirCameraBuild(this.mapPack?.gameBuildId)) return null;
    const group = this.terrainRoot.children.find((entry) => entry.userData.mapLayer === layer && entry.userData.loaded);
    if (!group) return null;
    if (Object.hasOwn(group.userData, "nadirCameraBounds")) return group.userData.nadirCameraBounds;
    // Undo display origin, height scaling and Z reflection before collecting
    // source-world extents. Camera fitting must not alter viewBounds, which
    // also governs player visibility and trail clipping.
    const parts = collectCameraParts(THREE, group, this.origin);
    group.userData.nadirCameraParts = nadirCameraParts(layer, this.mapPack.gameBuildId, parts);
    group.userData.nadirCameraBounds = nadirCameraBounds(layer, this.mapPack.gameBuildId, parts);
    return group.userData.nadirCameraBounds;
  }

  nadirGeometryParts() {
    if (!this.nadirGeometryBounds()) return null;
    return this.terrainRoot.children.find((entry) => entry.userData.mapLayer === this.selectedLayer())?.userData.nadirCameraParts || null;
  }

  cameraContextBounds() {
    const context = this.useMap && this.enclosureContext?.bounds;
    if (!context) return null;
    // The Kiln mountain is Caldera's backdrop. Fit the playable terrain as
    // before; an extra bounding box around this bulk would pull the camera out.
    if (this.enclosureContext.entries?.some(entry => entry.sourceRootName === "VolcanoModel")) return null;
    // The neighboring Citadel remains fully rendered. Only its overlap with the
    // current chapter belongs to this preset; its upper floors have their own view.
    const chapter = this.viewBounds();
    if (!chapter) return null;
    const min = context.min.map((v, axis) => Math.max(v, chapter.min[axis]));
    const max = context.max.map((v, axis) => Math.min(v, chapter.max[axis]));
    return min.every((v, axis) => v <= max[axis]) ? { min, max } : null;
  }

  cameraFitBounds() {
    return this.summitCameraBounds() || this.nadirGeometryBounds() || this.viewBounds();
  }

  cameraSubjectParts() {
    if (!this.useMap || this.mapPack?.identityVersion !== 3) return null;
    const groups = this.terrainRoot.children.filter((group) => this.isGeometryLayerRequested(group.userData.mapLayer)
      || group.visible && group.userData.campOnly);
    if (!groups.length || groups.some((group) => !group.userData.loaded && !group.userData.campOnly)) return null;
    return groups.flatMap((group) => {
      if (!group.userData.cameraSubjectParts) {
        const layer = group.userData.mapLayer;
        const interior = isInteriorLayer(layer, this.mapPack.route);
        const parts = collectCameraParts(THREE, group, this.origin, { includeExteriorFacade: interior });
        // Each chapter keeps its own subject, even in the mountain overview.
        // Keep the shell in the clustering input: removing it first can make
        // the old 1.8 km distant rock fragments dominate the interior's frame.
        group.userData.cameraSubjectParts = group.userData.campOnly || String(layer.biome).toLowerCase() === "void" ? parts
          : selectCameraSubjectParts(parts, { interior });
      }
      if (group.userData.kilnSkinHidden) return group.userData.cameraSubjectParts.filter(part => !part.kilnOuterSkin);
      // The Citadel's retained wall spans the full height in both modes.
      return group.userData.cameraSubjectParts;
    });
  }

  cameraFitPoints() {
    const summit = this.summitCameraBounds();
    const special = summit || this.nadirGeometryBounds();
    const parts = !summit && (special ? this.nadirGeometryParts() : this.cameraSubjectParts());
    const bounds = special || this.viewBounds();
    const boxes = parts?.length ? parts.slice() : bounds ? [{ bounds }] : [];
    // Adjacent exit landmarks are display context outside the chapter group.
    // Include them separately without restoring the outliers omitted above.
    const context = this.cameraContextBounds();
    if (context) boxes.push({ bounds: context });
    const points = [];
    for (const part of boxes) {
      if (part.points?.length) {
        for (const point of part.points) points.push([
          point[0] - this.origin.x, (point[1] - this.origin.y) * this.heightScale, -(point[2] - this.origin.z),
        ]);
        continue;
      }
      const box = part.bounds;
      for (const x of [box.min[0], box.max[0]]) for (const y of [box.min[1], box.max[1]]) for (const z of [box.min[2], box.max[2]]) {
        points.push([x - this.origin.x, (y - this.origin.y) * this.heightScale, -(z - this.origin.z)]);
      }
    }
    return points;
  }

  enterInteriorView(focus = true, { reason = "manual" } = {}) {
    if (!focus && this.facadeState?.available && !this.facadeState.visible) {
      this.fitView({ reason });
      return;
    }
    const pose = chooseRecordedInteriorPose(this.trace, this.currentTime, this.viewBounds(), { playerVisibility: this.playerVisibility });
    // Lighting a campfire advances the shared chapter before players enter it.
    // Keep an overview until an actual interior visit has been recorded. The
    // geometry reference below is an explicit exploration action only.
    if (!focus && !pose) {
      this.fitView({ reason });
      return;
    }
    this.clearMapLootFocus();
    this.setFollowTarget(null, { reason });
    this.surveyPreset = null;
    ++this.cameraSelectionRevision;
    if (pose) {
      const yaw = THREE.MathUtils.degToRad(pose.yaw || 0);
      // Recorder pos is Character.Center (torso), NOT feet. No head pose was
      // recorded, so adding a standing eye height could put us above a ceiling.
      // The camera lives OUTSIDE the Z-mirrored world root, so every coordinate
      // and direction handed to it must be in rendered space (Z negated).
      this.freeCamera.enterAt([pose.pos[0] - this.origin.x, (pose.pos[1] - this.origin.y) * this.heightScale, -(pose.pos[2] - this.origin.z)], [Math.sin(yaw), 0, -Math.cos(yaw)], { focus });
      this.cameraPlacementLabels = ["已记录的玩家中心 · 关内参考视点，非眼位", "Recorded player center · interior reference view, not eye position"];
    } else {
      // A bounding box centre can be air or solid rock. Require a floor AND a
      // ceiling from real loaded geometry, not a fabricated 'interior' point.
      const bounds = this.viewBounds();
      let point = null;
      this.terrainRoot.updateMatrixWorld(true);
      const meshes = [];
      this.terrainRoot.traverseVisible(mesh => { if (mesh.isMesh) meshes.push(mesh); });
      const ray = new THREE.Raycaster(), probe = new THREE.Vector3();
      for (const h of [0.25, 0.4, 0.55, 0.7]) {
        for (const [x, z] of [[0.5, 0.5], [0.35, 0.5], [0.65, 0.5], [0.5, 0.3], [0.5, 0.7]]) {
          const worldZ = THREE.MathUtils.lerp(bounds.min[2], bounds.max[2], z);
          probe.set(THREE.MathUtils.lerp(bounds.min[0], bounds.max[0], x) - this.origin.x,
            (THREE.MathUtils.lerp(bounds.min[1], bounds.max[1], h) - this.origin.y) * this.heightScale,
            -(worldZ - this.origin.z));
          ray.set(probe, new THREE.Vector3(0, -1, 0));
          const floor = ray.intersectObjects(meshes, false)[0];
          ray.set(probe, new THREE.Vector3(0, 1, 0));
          const ceiling = ray.intersectObjects(meshes, false)[0];
          if (floor && ceiling && ceiling.point.y - floor.point.y > 2.4 * this.heightScale) {
            point = floor.point.clone(); point.y += 1.6 * this.heightScale; break;
          }
        }
        if (point) break;
      }
      if (point) { this.freeCamera.enterAt(point, [0, 0, 1], { focus }); this.cameraPlacementLabels = ["内部几何参考点（非玩家位置）", "Interior geometry reference point (not a player position)"]; }
      else { this.freeCamera.setMode("free", { focus }); this.cameraPlacementLabels = ["未找到可靠内部落点，可用 WASD 自行移入", "No reliable interior landing point found. Use WASD to move inside."]; }
    }
    this.setCameraPlacementNote(...this.cameraPlacementLabels);
    if (focus) this.freeCamera.focus();
    this.followChangeReason = reason;
    this.followChangeRevision = this.cameraSelectionRevision;
  }

  toggleFreeCamera() { this.clearMapLootFocus(); this.setFollowTarget(null); this.surveyPreset = null; ++this.cameraSelectionRevision; this.freeCamera.setMode(this.freeCamera.mode === "free" ? "orbit" : "free"); this.freeCamera.focus(); }

  focusWorldEvent(event) {
    if (!event.objectId || !event.pos) return;
    this.clearMapLootFocus();
    this.setFollowTarget(null);
    this.surveyPreset = null;
    ++this.cameraSelectionRevision;
    // Rendered space: the world root is Z-mirrored (Unity LH → three RH).
    const target = new THREE.Vector3(event.pos[0] - this.origin.x, (event.pos[1] - this.origin.y) * this.heightScale, -(event.pos[2] - this.origin.z));
    const position = target.clone().add(new THREE.Vector3(9, 10, -12));
    this.freeCamera.enterAt(position, target.clone().sub(position), { focus: false });
    this.setCameraPlacementNote("事件近景 · 特效为回放示意", "Event close-up · effects illustrate the replay");
  }

  setAirportVisible(visible) {
    if (!visible) {
      if (!this.airportRequest) return;
      this.airportRequest.abort();
      this.airportRequest = null;
      if (this.airportModel) {
        this.scene.remove(this.airportModel);
        disposeObject(this.airportModel, true);
      }
      this.airportModel = null;
      this.airportPoints = null;
      this.airportStatus = null;
      this.worldRoot.visible = true;
      return;
    }
    if (!this.airportRequest && !this.disposed) {
      this.airportRequest = new AbortController();
      this.airportStatus = "loading";
      this.worldRoot.visible = false;
      void this.loadAirport(this.airportRequest.signal);
    }
    return this.airportStatus;
  }

  async loadAirport(signal) {
    try {
      const response = await fetch("./src/airport/26542162.glb", { signal });
      if (!response.ok) throw new Error("Airport geometry unavailable");
      const bytes = await response.arrayBuffer();
      if (signal.aborted) return;
      const { scene: model } = await new GLTFLoader().parseAsync(bytes, "");
      if (signal.aborted) { disposeObject(model, true); return; }
      // Unity's orthographic render already includes the terminal floor shading.
      // Applying the survey camera's film curve again would change its colours.
      model.traverse(object => {
        for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
          if (material?.isMeshBasicMaterial && material.userData.source === "Unity W/Peak_Standard") material.toneMapped = false;
        }
      });
      // The native interior has baked indirect lighting; a neutral fill keeps
      // seat backs, counters and the inside of the passage readable from orbit.
      model.add(new THREE.AmbientLight(0xffffff, 0.65));
      this.airportModel = model;
      this.scene.add(model);
      const box = new THREE.Box3().setFromObject(model);
      this.airportPoints = [];
      for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y])
        for (const z of [box.min.z, box.max.z]) this.airportPoints.push([x, y, z]);
      this.fitView({ reason: "data" });
      this.airportStatus = "ready";
    } catch {
      if (signal.aborted) return;
      this.airportStatus = "error";
    }
    this.canvas.dispatchEvent(new Event("peaktrail-airport-status"));
  }

  fitView({ reason = "manual" } = {}) {
    this.clearMapLootFocus();
    this.setFollowTarget(null, { reason });
    ++this.cameraSelectionRevision;
    this.freeCamera.setMode("orbit");
    this.surveyPreset = "overview";
    this.applySurveyPreset(this.surveyPreset);
    this.followChangeReason = reason;
    this.followChangeRevision = this.cameraSelectionRevision;
  }

  topView() {
    this.clearMapLootFocus();
    this.setFollowTarget(null);
    ++this.cameraSelectionRevision;
    this.freeCamera.setMode("orbit");
    this.surveyPreset = "top";
    this.applySurveyPreset(this.surveyPreset);
  }

  surveyCameraFrame() {
    const viewport = this.canvas.getBoundingClientRect?.();
    if (!(viewport?.height > 0)) return undefined;
    // Fit below the visible toolbar and chapter controls, including their touch layout.
    const controls = this.canvas.parentElement?.querySelectorAll?.(".viewport-toolbar, .segment-navigator") || [];
    let topInset = 0;
    for (const control of controls) {
      const rect = control.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 && rect.right > viewport.left && rect.left < viewport.right
          && rect.bottom > viewport.top && rect.top < viewport.bottom) {
        topInset = Math.max(topInset, rect.bottom - viewport.top + 4);
      }
    }
    return { left: -1, right: 1, bottom: -1, top: 1 - 2 * Math.min(topInset, viewport.height * 0.35) / viewport.height };
  }

  applySurveyPreset(preset) {
    const top = preset === "top";
    // OrbitControls caches the Y-up orbit axis. A tiny Z offset gives the top
    // view a stable north direction without changing that axis after creation.
    const up = [0, 1, 0];
    const points = this.airportPoints || this.cameraFitPoints();
    const framing = {
      aspect: this.camera.aspect, fov: this.camera.fov,
      up, padding: 1.02, frame: this.surveyCameraFrame(),
    };
    // Keep the full chapter, but use its shape and the available screen area
    // to avoid the empty corners of a fixed diagonal view on narrow screens.
    // In the terminal's exported Unity frame +Z runs up the screen and +X
    // left. The boarding passage points left and the long hall stands upright.
    const direction = this.airportPoints ? [0, 1, -0.48] : top ? [0, 1, 0.000001] : chooseOverviewDirection(points, framing);
    if (this.airportPoints) framing.frame = { left: -0.97, right: 0.97, bottom: -0.85, top: 0.93 };
    let fit = fitPerspectivePoints(points, { ...framing, direction });
    if (!fit) return;
    const axis = this.kilnOrbitAxis();
    if (axis) {
      fit = fitPerspectivePoints(points, { ...framing, direction, fixedTarget: [axis[0], fit.target[1], axis[2]] });
      if (!fit) return;
    }
    // A preset must not inherit the last drag's residual rotation or pan.
    const damping = this.controls.enableDamping;
    const autoRotate = this.controls.autoRotate;
    this.controls.enableDamping = false;
    this.controls.autoRotate = false;
    this.controls.update();
    this.camera.up.fromArray(up);
    this.camera.position.fromArray(fit.position);
    this.controls.target.fromArray(fit.target);
    this.camera.lookAt(this.controls.target);
    this.syncKilnOrbitControls();
    // Leave room to zoom in and freely explore the retained outlying geometry.
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const point of points) for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], point[axis]); max[axis] = Math.max(max[axis], point[axis]);
    }
    const diagonal = Math.hypot(...max.map((value, axis) => value - min[axis]));
    this.camera.near = Math.min(fit.near, Math.max(0.01, fit.distance / 10000));
    this.controls.minDistance = Math.max(0.05, Math.min(2, fit.distance / 100, diagonal / 100));
    this.controls.maxDistance = Math.max(20, fit.distance * 4, diagonal * 4);
    this.camera.far = Math.max(2000, this.controls.maxDistance + diagonal, fit.far);
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this.controls.enableDamping = damping;
    this.controls.autoRotate = autoRotate;
    this.surveyPreset = preset;
  }

  dispose() {
    this.platformOverlay?.dispose();
    this.setAirportVisible(false);
    this.disposed = true;
    this.mapDiagnostics?.dispose();
    this.clearMapLootFocus();
    this.lootFocusTerrain?.dispose();
    ++this.cameraSelectionRevision;
    ++this.buildToken;
    ++this.geometrySelectionToken;
    cancelAnimationFrame(this.animationFrame);
    this.animationFrame = null;
    for (const [name, handler] of this.contextListeners || []) this.canvas.removeEventListener(name, handler);
    this.contextListeners = [];
    this.resizeObserver.disconnect();
    this.setFollowTarget(null);
    this.followTerrain?.dispose();
    for (const [target, name, handler] of this.followListeners || []) target.removeEventListener(name, handler);
    this.followListeners = [];
    this.freeCamera.dispose();
    this.worldRenderer.dispose();
    this.attackFeed?.dispose();
    this.itemEventOverlay?.dispose();
    this.communityOverlay?.dispose();
    this.mapLootOverlay?.dispose();
    this.sourceWater?.dispose();
    this.enclosureContext?.dispose();
    this.waterDepthEntries = [];
    this.fogDepthPass.dispose();
    this.controls.dispose();
    this.geometryAbort?.abort();
    this.geometryLoads.clear();
    disposeObject(this.terrainRoot);
    disposeObject(this.trailRoot);
    disposeObject(this.gridRoot);
    this.labelOverlay?.remove();
    this.playerLabels?.clear();
    this.playerGroups?.clear();
    this.playerPortraits?.clear();
    this.renderer.dispose();
  }
}
