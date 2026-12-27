import { latestLifeEventBefore, tracePlayerStateAtTime } from "./protocol.js";

// PEAK 3.1 and 3.2. All 208 source scenes have ReachedPeak at [0,1187.7,2134.5].
// The two audited PeakHandler variants share their Final Bridge and flare box
// transforms, translated by -13.3 m on X for the Citadel.
export function summitLandmarks(mapPack) {
  const peak = mapPack?.mapPeak;
  if (!["26542162", "27441198"].includes(String(mapPack?.gameBuildId)) || peak?.authority !== "serialized-peak-handler"
      || peak.segment !== 4 || !peak.collisionBounds) return null;
  const xOffset = peak.rootName === "Peak_Kiln Variant" ? 0 : peak.rootName === "Peak" ? -13.3 : null;
  if (xOffset === null) return null;
  const bridge = [6.74 + xOffset, 1189.82, 2120.86];
  const flareBox = [19.08 + xOffset, 1228.15, 2239.93];
  const arrivalZ = 2134.5;
  const span = flareBox[2] - bridge[2];
  // Keep the flag below the chapter selector and leave the near end of the
  // bridge in frame when the first player crosses the arrival line.
  const eye = [bridge[0], flareBox[1] + 1.75 * span, bridge[2]];
  const target = [(bridge[0] + flareBox[0]) / 2, (bridge[1] + flareBox[1]) / 2, (arrivalZ + flareBox[2]) / 2 + 3];
  return { arrivalZ, eye, target, bounds: peak.collisionBounds };
}

export function atSummit(landmarks, position) {
  if (!landmarks || !Array.isArray(position) || position.length !== 3 || !position.every(Number.isFinite)) return false;
  const [x, y, z] = position;
  const { min, max } = landmarks.bounds;
  // MountainProgressHandler.CheckReached uses a strict Z crossing for living
  // scouts. Apply it to the summit's own footprint, excluding off-map warps,
  // support pillars far below the path, and overlapping alternate realms.
  return z > landmarks.arrivalZ && z <= max[2] + 4 && x >= min[0] - 4 && x <= max[0] + 4
    && y >= 1170 && y <= max[1] + 16;
}

function eligibleAt(trace, playerId, time) {
  const state = tracePlayerStateAtTime(trace, playerId, time);
  if (state.life === "dead" || state.life === "absent") return false;
  if (!state.appearance?.ghostActive && state.appearance?.form !== "ghost") return true;
  // A retained ghost appearance from the previous life must not veto a
  // subsequently observed revive or rejoin before the next appearance packet.
  const life = latestLifeEventBefore(trace, playerId, time);
  return (life?.type === "revive" || life?.type === "join") && life.t > state.appearanceTime;
}

// Motion batches contain observed hip positions. The marker's interpolated
// display pose must not trigger arrival ahead of the recorded crossing.
export function firstMotionArrival(trace, landmarks, samples, knownTime = Infinity) {
  if (!landmarks) return knownTime;
  let first = knownTime;
  for (const sample of samples) {
    if (sample.activeSegment !== 4 || !Number.isFinite(sample.t) || sample.t >= first || !atSummit(landmarks, sample.pos)) continue;
    if (trace.participants?.some(p => p.id === sample.playerId && !p.isCollector && !p.isSpectator)
        && eligibleAt(trace, sample.playerId, sample.t)) first = sample.t;
  }
  return first;
}

/** Earliest observed arrival in this run. The caller compares it with the playhead
 * and may retain it across rolling snapshots of the same run/scene epoch. */
export function firstSummitArrival(trace, landmarks, knownTime = Infinity) {
  if (!landmarks || !trace) return Infinity;
  let first = knownTime;
  const people = new Set((trace.participants || []).filter(p => p.isCollector !== true && p.isSpectator !== true).map(p => p.id));
  const stages = [];
  for (const event of [...(trace.milestones || []), ...(trace.events || [])]) {
    if (!Number.isFinite(event.t)) continue;
    const stage = event.activeSegment ?? event.segment;
    if (event.type === "segment_change" && Number.isInteger(stage)) stages.push({ t: event.t, stage });
    if (event.type === "summit" && people.has(event.playerId) && event.t < first
        && (stage == null || stage === 4) && eligibleAt(trace, event.playerId, event.t)) first = event.t;
  }
  stages.sort((a, b) => a.t - b.t);
  for (const id of people) {
    let stageIndex = 0, stage = null;
    for (const sample of trace.tracks?.get(id) || []) {
      if (!Number.isFinite(sample.t)) continue;
      if (sample.t >= first) break;
      while (stageIndex < stages.length && stages[stageIndex].t <= sample.t) stage = stages[stageIndex++].stage;
      if (Number.isInteger(sample.activeSegment)) stage = sample.activeSegment;
      if ((stage != null && stage !== 4) || (sample.segment != null && sample.segment !== 4)) continue;
      if (atSummit(landmarks, sample.pos) && eligibleAt(trace, id, sample.t)) { first = sample.t; break; }
    }
  }
  for (const player of trace.packetMotion?.values() || []) {
    first = firstMotionArrival(trace, landmarks, player.extra || [], first);
  }
  return first;
}
