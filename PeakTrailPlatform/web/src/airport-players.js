import { normalizeAppearance } from "./protocol.js";
import { createPacketPlayout } from "./live-follow.js";
import { headAppearanceFingerprint, renderHeadPreview } from "./avatar-renderer.js";
import { layoutNavigationPortraits, navigationPortraitObstacles, projectNavigationPortrait, setPortraitEdge } from "./portrait-layout.js";

const validPosition = pos => Array.isArray(pos) && pos.length === 3 && pos.every(Number.isFinite);
const PORTRAIT_SIZE = 40;

/** Airport observations are independent of climbing manifests and map origins. */
export function mergeAirportPlayers(previous, update, keepEarlierSamples = false) {
  const next = new Map();
  for (const participant of update.participants || []) {
    const old = !update.reset && previous.get(participant.playerId);
    next.set(participant.playerId, { ...old, id: participant.playerId, nickname: participant.nickname,
      samples: old ? [...old.samples] : [], appearance: old?.appearance || null, appearanceTime: old?.appearanceTime ?? -Infinity });
  }
  const observe = (record, seconds) => {
    const player = next.get(record.playerId);
    if (!player || !Number.isFinite(seconds)) return;
    if (validPosition(record.pos)) player.samples.push({ t: seconds, pos: [...record.pos] });
    if (record.type === "appearance" && seconds >= player.appearanceTime) {
      player.appearance = normalizeAppearance(record);
      player.appearanceTime = seconds;
    }
  };
  for (const record of update.records || []) observe(record, record.t / 1000);
  for (const sample of update.samples || []) observe(sample, sample.t);
  for (const player of next.values()) {
    player.samples.sort((a, b) => a.t - b.t);
    // A resync may start after the point currently on screen. Keep the
    // previously observed lead-in, then use the authoritative snapshot.
    if (keepEarlierSamples && player.samples.length && previous.has(player.id)) {
      const start = player.samples[0].t;
      player.samples = previous.get(player.id).samples.filter(sample => sample.t < start).concat(player.samples);
    }
    player.samples = player.samples.filter((sample, i, all) => i === all.length - 1 || sample.t !== all[i + 1].t).slice(-160);
  }
  return next;
}

export function airportPositionAt(player, seconds) {
  const samples = player.samples;
  if (!samples.length) return null;
  let right = samples.findIndex(sample => sample.t >= seconds);
  if (right < 0) return samples.at(-1).pos;
  if (!right) return samples[0].pos;
  const a = samples[right - 1], b = samples[right];
  if (seconds === b.t) return b.pos;
  const ratio = (seconds - a.t) / (b.t - a.t);
  // Hold the old pose across a tracking gap or a teleport.
  if (b.t - a.t > 1 || Math.hypot(...b.pos.map((value, axis) => value - a.pos[axis])) > 12) return a.pos;
  return a.pos.map((value, axis) => value + (b.pos[axis] - value) * ratio);
}

export function projectAirportPosition(pos, camera, width, height) {
  if (!validPosition(pos) || !(width > 0 && height > 0)) return null;
  const transform = (v, m) => [0, 1, 2, 3].map(row => v.reduce((sum, value, column) => sum + value * m[column * 4 + row], 0));
  // Airport GLB already uses source Unity world coordinates. Applying the
  // climbing terrain's origin subtraction / Z reflection here would misplace players.
  const view = transform([...pos, 1], camera.matrixWorldInverse.elements);
  const clip = transform(view, camera.projectionMatrix.elements);
  const clippedDepth = clip[2] < -clip[3] || clip[2] > clip[3];
  return projectNavigationPortrait(clip[0], clip[1], clip[3], width, height, PORTRAIT_SIZE, clippedDepth);
}

// The native bake has +X right; the airport's default 3D view has +X left.
// Mirror the plan image and its player coordinates together, keeping +Z up.
export function projectAirportPlan(pos, width, height) {
  if (!validPosition(pos) || !(width > 48 && height > 80)) return null;
  const scale = Math.min((width - 48) / 88, (height - 80) / 108);
  return { x: (width - 88 * scale) / 2 + (48 - pos[0]) * scale,
    y: (height - 108 * scale) / 2 + (152 - pos[2]) * scale };
}

export function createAirportPlayers(root, { now = () => performance.now(), renderPortrait = renderHeadPreview } = {}) {
  let players = new Map(), labels = new Map(), pack = null, focusId = null;
  let epoch = null, latest = 0, playhead = null, lastFrameMs = null;
  const playout = createPacketPlayout();
  const document = root.ownerDocument;
  function resetClock() {
    playout.reset();
    latest = 0;
    playhead = null;
    lastFrameMs = null;
  }
  function syncLabels() {
    for (const [id, label] of labels) if (!players.has(id)) { label.element.remove(); labels.delete(id); }
    for (const player of players.values()) {
      let label = labels.get(player.id);
      if (!label) {
        const element = document.createElement("div"), image = document.createElement("img"), fallback = document.createElement("span"), name = document.createElement("span");
        element.className = "airport-player"; image.alt = ""; image.hidden = true;
        fallback.className = "airport-player-fallback"; name.className = "airport-player-name";
        element.append(image, fallback, name); root.append(element);
        labels.set(player.id, label = { element, image, fallback, name, fingerprint: null });
      }
      label.element.title = player.nickname || player.id;
      label.name.textContent = player.nickname || player.id;
      label.fallback.textContent = Array.from(player.nickname || player.id)[0];
      const fingerprint = headAppearanceFingerprint(pack, player.appearance);
      if (fingerprint === label.fingerprint) continue;
      label.fingerprint = fingerprint;
      label.image.hidden = true; label.fallback.hidden = false;
      label.image.removeAttribute("src");
      if (fingerprint === "none") continue;
      void renderPortrait(pack, player.appearance).then(rendered => {
        const url = rendered?.dataUrl;
        if (!url || labels.get(player.id) !== label || label.fingerprint !== fingerprint) return;
        label.image.src = url; label.image.hidden = false; label.fallback.hidden = true;
      }).catch(() => { /* A named fallback still shows the observed position. */ });
    }
  }
  return {
    get followTargetId() { return focusId; },
    followablePlayers() { return [...players.values()].filter(player => player.samples.length > 0); },
    focus(id) { focusId = players.get(id)?.samples.length ? id : null; },
    update(update) {
      const newTimeline = update.rewind || update.epoch !== epoch;
      if (newTimeline) resetClock();
      epoch = update.epoch;
      players = mergeAirportPlayers(players, update, update.reset && !newTimeline);
      if (!players.get(focusId)?.samples.length) focusId = null;
      const edge = Math.max(0, ...[...players.values()].map(player => player.samples.at(-1)?.t || 0));
      if (edge > latest) {
        latest = edge;
        playout.observe(edge, now());
      }
      syncLabels();
    },
    setAssetPack(value) { if (pack !== value) { pack = value; syncLabels(); } },
    render(viewer, visible, ended = false, fallback = false, plan = null) {
      root.hidden = !visible;
      if (!visible) {
        focusId = null;
        if (plan?.style.translate) plan.style.translate = "";
        return;
      }
      const nowMs = now();
      const delta = lastFrameMs === null ? 0 : Math.min(.25, Math.max(0, (nowMs - lastFrameMs) / 1000));
      lastFrameMs = nowMs;
      if (ended) playhead = latest;
      else if (playhead === null) playhead = playout.target(latest, nowMs);
      else playhead = playout.next(playhead, latest, delta, nowMs) ?? playhead;
      const width = root.clientWidth, height = root.clientHeight;
      const focusPlayer = players.get(focusId);
      const focus = focusPlayer && airportPositionAt(focusPlayer, playhead);
      const planFocus = focus && fallback && projectAirportPlan(focus, width, height);
      const panX = planFocus ? width / 2 - planFocus.x : 0, panY = planFocus ? height / 2 - planFocus.y : 0;
      const translation = planFocus ? `${panX}px ${panY}px` : "";
      if (plan && plan.style.translate !== translation) plan.style.translate = translation;
      if (focus && !fallback && viewer?.camera && viewer.controls?.target) {
        const { camera, controls } = viewer;
        camera.position.x += focus[0] - controls.target.x;
        camera.position.y += focus[1] - controls.target.y;
        camera.position.z += focus[2] - controls.target.z;
        controls.target.fromArray(focus);
        camera.updateMatrixWorld();
      }
      const edgeEntries = [];
      for (const [id, label] of labels) {
        const pos = id === focusId ? focus : airportPositionAt(players.get(id), playhead);
        const floor = pos && fallback && projectAirportPlan(pos, width, height);
        const point = floor
          ? projectNavigationPortrait(2 * (floor.x + panX) / width - 1, 1 - 2 * (floor.y + panY) / height, 1, width, height, PORTRAIT_SIZE)
          : pos && !fallback && viewer?.camera && projectAirportPosition(pos, viewer.camera, width, height);
        label.element.hidden = !point;
        if (!point) continue;
        setPortraitEdge(label.element, point);
        if (point.edge) edgeEntries.push({ ...point, id, size: PORTRAIT_SIZE });
        else label.element.style.transform = `translate(${point.x}px, ${point.y}px)`;
      }
      if (edgeEntries.length) {
        const viewport = { width, height, obstacles: navigationPortraitObstacles(root) };
        for (const point of layoutNavigationPortraits(edgeEntries, viewport)) {
          labels.get(point.id).element.style.transform = `translate(${point.left + PORTRAIT_SIZE / 2}px, ${point.top + PORTRAIT_SIZE / 2}px)`;
        }
      }
    },
    clear() {
      players.clear(); labels.clear(); root.replaceChildren(); root.hidden = true;
      pack = null; epoch = null; focusId = null; resetClock();
    },
  };
}
