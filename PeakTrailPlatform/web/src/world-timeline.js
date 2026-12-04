import { tr } from './i18n.js';

// World state is observation data, never inferred from player inventory events.
const KINDS = new Set(['item', 'placed_object', 'mine', 'zombie', 'zombie_spawn', 'sleep_fog', 'spore_cloud', 'fog_safe_zone', 'condor_target', 'frog', 'frog_target']);
const vector = (value, n) => Array.isArray(value) && value.length === n && value.every(Number.isFinite) ? [...value] : null;
const finite = (value) => typeof value === 'number' && Number.isFinite(value) ? value : null;
const range = (value) => finite(value) !== null && value >= 0 ? value : null;
const dimensions = (value) => { const result = vector(value, 3); return result?.every((n) => n >= 0) ? result : null; };
const isObservedZombie = object => object.kind === 'zombie' && object.source === 'photon-observed-zombie';
const ZOMBIE_LIFETIME_MS = 120000; // Native 3.1 MushroomZombie prefab, measured from Awake().

function zombieFallEligibleAt(object, prior) {
  const born = range(object.spawnTime);
  if (born === null) return null;
  const latest = born + ZOMBIE_LIFETIME_MS;
  const reported = range(object.fallEligibleAtMs);
  if (Object.hasOwn(object, 'fallEligibleAtMs')) return reported !== null && reported <= latest + 0.01 ? reported : null;
  if (prior?.fallEligibleAtMs != null) return prior.fallEligibleAtMs;
  // Older collectors distinguish a fresh live birth only in the initial sleeping snapshot.
  if (object.state === 'sleeping' && object.activity === 'sleeping' && object.stateEvidence === 'native-initial-state'
    && object.stateTime === born) return latest;
  return null;
}

export function normalizeWorldObject(value) {
  if (!value || typeof value.objectId !== 'string' || !value.objectId || !KINDS.has(value.kind)) return null;
  const pos = vector(value.pos, 3);
  const rot = vector(value.rot, 4);
  if (value.kind === 'frog' && (!/^frog:[1-9]\d*$/.test(value.objectId)
    || value.source !== 'photon-observed-frog' || value.activity !== 'grounded'
    || range(value.positionTime) === null || !rot || Math.hypot(...rot) < 0.001)) return null;
  if (value.kind === 'condor_target') {
    if (value.source !== 'photon-observed-condor' || !/^condor:[1-9]\d*$/.test(value.objectId)
      || typeof value.targetPlayerId !== 'string' || !value.targetPlayerId || value.targetPlayerId.length > 240
      || !['swooping', 'carrying'].includes(value.activity)) return null;
  } else if (value.kind === 'frog_target') {
    if (value.source !== 'photon-observed-frog' || !/^tongue:frog:[1-9]\d{0,9}$/.test(value.objectId)
      || !/^p[1-9]\d{0,9}$/.test(value.targetPlayerId) || value.activity !== 'tongue') return null;
  } else if (!pos && !(isObservedZombie(value) && value.pos === null)) return null;
  return {
    ...value, objectId: value.objectId.slice(0, 240), kind: value.kind, pos,
    rot: rot || [0, 0, 0, 1], scale: vector(value.scale, 3) || [1, 1, 1],
    size: dimensions(value.size), radius: range(value.radius),
    activationRadius: range(value.activationRadius), warningRadius: range(value.warningRadius),
    prefabName: String(value.prefabName || ''), activity: String(value.activity || 'unknown'),
    source: String(value.source || 'recorded-world-observation'),
    ...(isObservedZombie(value) ? { revealed: false } : {}),
  };
}

export function normalizeWorldRecord(record, t) {
  if (!record || typeof record !== 'object' || !Number.isFinite(t) || t < 0) return null;
  if (record.type !== 'world_snapshot' && record.type !== 'world_delta') return null;
  const raw = record.type === 'world_snapshot' ? record.objects : record.upserts;
  if (!Array.isArray(raw)) return null;
  const scope = record.scope ?? null;
  if (scope !== null && !['zombie', 'condor_target', 'frog', 'frog_target'].includes(scope)) return null;
  const objects = raw.map(normalizeWorldObject).filter(Boolean);
  for (const object of objects) {
    if (object.kind === 'condor_target' || object.kind === 'frog_target')
      object.actionTime = range(object.actionTime) ?? t * 1000;
  }
  if (scope && objects.some(object => object.kind !== scope)) return null;
  // A malformed full snapshot must not falsely remove all previously seen objects.
  return { t, scope, complete: record.type === 'world_snapshot' && record.complete === true && raw.length === objects.length,
    objects, removed: Array.isArray(record.removed) ? record.removed.filter((id) => typeof id === 'string') : [] };
}

export function buildWorldTimeline(records = []) {
  const tracks = new Map(), alive = new Map();
  const append = (id, t, value) => {
    if (!tracks.has(id)) tracks.set(id, []);
    tracks.get(id).push({ t, value });
  };
  const sorted = [...records].sort((a, b) => a.t - b.t);
  for (const record of sorted) {
    const present = new Set(record.objects.map((object) => object.objectId));
    const removed = new Set(record.removed);
    if (record.complete) for (const [id, previous] of alive) {
      if ((!record.scope || previous.kind === record.scope) && !present.has(id)) removed.add(id);
    }
    for (const id of removed) {
      if (record.scope && alive.get(id)?.kind !== record.scope) continue;
      // Keep a hidden lifetime boundary through native cleanup, so delayed
      // updates cannot revive the same view before a genuinely new birth.
      if (alive.get(id)?.zombie?.state === 'dead') continue;
      if (alive.delete(id)) append(id, record.t, null);
    }
    for (let object of record.objects) {
      if (isObservedZombie(object)) {
        // View IDs can be reused in a scene. Only inherit observations from this birth.
        const prior = alive.get(object.objectId)?.zombie;
        if (prior && Number.isFinite(object.spawnTime) && Number.isFinite(prior.spawnTime) && object.spawnTime < prior.spawnTime) continue;
        const sameBirth = prior && prior.spawnTime === object.spawnTime ? prior : null;
        object = { ...object, revealed: object.revealed === true || object.state === 'active' || sameBirth?.revealed === true,
          fallEligibleAtMs: zombieFallEligibleAt(object, sameBirth),
          pos: object.pos ?? sameBirth?.pos ?? null,
          positionTime: object.pos ? object.positionTime : sameBirth?.positionTime,
          positionSource: object.pos ? object.positionSource : sameBirth?.positionSource };
        if (sameBirth?.state === 'dead') object.state = 'dead';
      }
      const fingerprint = JSON.stringify(object);
      if (alive.get(object.objectId)?.fingerprint !== fingerprint) {
        alive.set(object.objectId, { kind: object.kind, fingerprint, zombie: isObservedZombie(object) ? object : null });
        append(object.objectId, record.t, object);
      }
    }
  }
  return { captured: sorted.length > 0, firstTime: sorted[0]?.t ?? null,
    fogCaptured: sorted.some(record => !record.scope && record.fogCaptured !== false),
    lastTime: sorted.at(-1)?.t ?? null, recordCount: sorted.length, tracks };
}

export function worldObjectsAtTime(timeline, time) {
  const result = [];
  for (const samples of timeline?.tracks?.values?.() || []) {
    let low = 0, high = samples.length;
    while (low < high) { const mid = (low + high) >>> 1; if (samples[mid].t <= time) low = mid + 1; else high = mid; }
    const value = samples[low - 1]?.value;
    if (value?.kind === 'frog' && (time < value.positionTime / 1000 || time >= (value.positionTime + 2000) / 1000)) continue;
    if (value?.kind === 'condor_target' || value?.kind === 'frog_target') {
      // Caldera's serialized timers are 5 s for the dive and 20 s for the carry.
      // The frog prefab allows 1 s of pull after windup (~2.45 s total when thrown).
      // These upper bounds apply only if the native release was missed.
      const elapsed = time - value.actionTime / 1000;
      const limit = value.kind === 'frog_target' ? 4 : value.activity === 'carrying' ? 21 : 6;
      if (elapsed < 0 || elapsed >= limit) continue;
    }
    if (value) result.push(value);
  }
  return result;
}

export function worldObjectVisible(object) {
  if (isObservedZombie(object) && (!object.revealed || !object.pos || object.state === 'dead')) return false;
  return object.active !== false && !['held', 'inventory', 'stored', 'destroyed', 'inactive', 'exploded', 'spent', 'consumed'].includes(object.activity);
}

export function worldObjectInBounds(object, bounds) {
  if (!object.pos) return false;
  if (!bounds) return true;
  const volume = ['sleep_fog', 'spore_cloud', 'fog_safe_zone'].includes(object.kind);
  const half = volume ? object.size?.map((n) => n / 2) || [object.radius || 0, object.radius || 0, object.radius || 0] : [0, 0, 0];
  return object.pos.every((axis, i) => axis + half[i] >= bounds.min[i] - 3 && axis - half[i] <= bounds.max[i] + 3);
}

export function worldWarning(object, players) {
  if (!worldObjectVisible(object) || object.statusEnabled === false || !['zombie', 'zombie_spawn', 'mine', 'sleep_fog', 'spore_cloud'].includes(object.kind)) return null;
  const distances = players.map((player) => Math.hypot(...player.pos.map((v, i) => v - object.pos[i])));
  const distance = distances.length ? Math.min(...distances) : Infinity;
  // This is a viewer warning margin, not a claim about line-of-sight or AI targeting.
  const range = object.warningRadius ?? (object.activationRadius !== null ? object.activationRadius + 20 : null);
  if (range === null || range < 0 || distance > range) return null;
  return { object, distance, range, active: ['wakingup', 'idle', 'chasing', 'lunging', 'lungerecovery', 'awake', 'active', 'triggered', 'exploding'].includes(object.activity) };
}

export function worldEffectsAtTime(events, time) {
  return (events || []).filter((event) => event.pos && ['mine_explosion', 'mine_exploded', 'spore_explosion'].includes(event.type)
    && time >= event.t && time < event.t + 3).map((event) => ({ ...event, progress: (time - event.t) / 3 }));
}

export function worldTelemetryNote(timeline, time) {
  if (!timeline?.captured) return tr('此日志未采集世界动态（需 0.6+）：放置物、僵尸、爆炸与雾区状态未知。', 'This recording has no world snapshots (requires 0.6+). Placed objects, zombies, explosions and fog state are unknown.');
  if (time < timeline.firstTime) return tr('此时尚无世界采样；不提前展示后续物体。', 'No world snapshot is available at this time. Later objects are not shown early.');
  return tr('世界状态按记录采样回放；预警圈为辅助提示，爆炸与雾体为示意效果。', 'World state follows recorded snapshots. Warning ranges, explosions and fog effects are visual guides.');
}
