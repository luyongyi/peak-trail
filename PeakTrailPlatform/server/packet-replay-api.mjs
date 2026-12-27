import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { isIP } from "node:net";
import { GAME_ITEM_KEYS } from "../web/src/game-text.js";
import { readReplayRetention } from "../web/src/replay-retention.js";

const PREFIX = "/api/packet-replay";
const NAVIGATION = "/api/navigation";
const COOKIE = "peak_packet_session";
const CURRENT_ROOM = /^[A-P][A-Z][A-Z2-9]{6}$/;
const ROOM = /^(?:[A-P][A-Z0-9]{5}|[A-P][A-Z][A-Z2-9]{6})$/;
const FEATURE = /^[A-F0-9]{20}$/;
const SUPPLY_ORDER = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SUPPLY_STATES = new Set(["queued", "sent", "rejected", "unconfirmed"]);
const SUPPLY_CATEGORIES = new Set(["climb", "food", "medical", "gear", "mystical", "other"]);
const SUPPLY_REASONS = new Set(["supply_unavailable", "unsupported_supply_build", "target_unavailable", "scene_changed", "request_expired", "disconnected", "capture_not_active", "send_failed", "send_unconfirmed"]);
const STATES = new Set(["connecting", "recording", "stopping", "completed", "cancelled", "failed", "interrupted", "expired"]);
const CODES = new Set([
  "invalid_room_code", "invalid_identity", "idempotency_key_required", "idempotency_conflict",
  "capture_worker_busy", "capture_busy", "capture_capacity", "capture_disk_capacity", "capture_configuration_invalid", "capture_failed", "capture_storage_unavailable",
  "capture_not_active", "capture_in_progress", "invalid_feature_code", "service_stopping", "archive_unreadable",
  "capture_not_found", "not_found", "capture_not_completed", "archive_not_ready", "archive_unavailable", "archive_missing",
  "capture_unavailable", "capture_interrupted", "archive_finalization_failed", "unexpected_end", "local_error",
  "room_full", "room_not_found", "room_closed", "join_failed", "connection_failed", "authentication_failed",
  "disconnected", "left_room", "room_empty", "host_kicked", "master_role_unsupported", "size_limit",
  "service_shutdown", "requested", "interrupted", "error", "steam_broker_configuration", "steam_broker_unavailable",
  "steam_refresh_token_missing", "steam_refresh_token_invalid", "steam_refresh_token_permissions", "steam_login_failed",
  "steam_login_timeout", "steam_playing_blocked", "steam_ticket_failed", "steam_ticket_timeout", "steam_ticket_invalid",
  "steam_identity_invalid", "steam_session_disconnected", "steam_protocol_invalid", "steam_shutdown_timeout", "steam_broker_failed",
  "steam_session_busy", "steam_login_required", "steam_broker_timeout", "steam_broker_ended", "steam_broker_protocol",
  "steam_ticket_reused", "steam_ticket_capacity",
  "archive_expired", "capture_expired", "game_ended", "live_unavailable", "metadata_write_failed", "process_interrupted", "idempotency_capacity",
  "invalid_download_receipt", "download_receipt_too_large", "download_receipt_busy", "disk_pressure",
  "invalid_order", "order_conflict", "order_not_found", "supply_unavailable", "supply_busy", "supply_capacity",
  "unsupported_supply_build", "target_unavailable", "scene_changed", "request_expired", "send_failed", "send_unconfirmed",
]);
const digest = value => createHash("sha256").update(value).digest();
const localAddress = address => address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);

function supplyDto(value, orderId) {
  if (!object(value)) throw new Error("upstream_invalid_response");
  const reason = SUPPLY_REASONS.has(value.reason) ? value.reason : undefined;
  if (orderId) {
    if (value.orderId !== orderId || !SUPPLY_STATES.has(value.status)) throw new Error("upstream_invalid_response");
    return { orderId, status: value.status, ...(reason ? { reason } : {}) };
  }
  if (typeof value.enabled !== "boolean" || !Number.isInteger(value.sceneEpoch) || value.sceneEpoch < 0 || value.sceneEpoch > 2147483647
      || !Array.isArray(value.players) || value.players.length > 128 || !Array.isArray(value.items) || value.items.length > 250)
    throw new Error("upstream_invalid_response");
  const players = new Map(), items = new Map();
  const name = text => typeof text === "string" && text.trim().length > 0 && text.length <= 100 && !/[\u0000-\u001f\u007f]/.test(text);
  for (const player of value.players) {
    if (!playerId(player?.playerId) || !name(player.name) || players.has(player.playerId)) throw new Error("upstream_invalid_response");
    players.set(player.playerId, { playerId: player.playerId, name: player.name });
  }
  for (const item of value.items) {
    if (!Number.isInteger(item?.itemId) || item.itemId < 0 || item.itemId > 65535 || !name(item.name)
        || !SUPPLY_CATEGORIES.has(item.category) || items.has(item.itemId)) throw new Error("upstream_invalid_response");
    items.set(item.itemId, { itemId: item.itemId, name: item.name, category: item.category });
  }
  return { enabled: value.enabled, sceneEpoch: value.sceneEpoch, players: [...players.values()], items: [...items.values()], ...(reason ? { reason } : {}) };
}

function collectorOrigin(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" || !["127.0.0.1", "[::1]"].includes(url.hostname) || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash) return null;
    return url.origin;
  } catch { return null; }
}

function responseJson(res, status, body, headers = {}) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
    "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", ...headers });
  res.end(JSON.stringify(body));
}
function fail(res, status, code) { responseJson(res, status, { code, error: code, message: "采集请求未完成，请检查状态后重试。" }); }

async function requestJson(req, maximum = 4096) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] ?? "")) throw new Error("invalid_request");
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maximum) throw new Error("invalid_request");
    chunks.push(chunk);
  }
  const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!object(value)) throw new Error("invalid_request");
  return value;
}

async function upstreamJson(response, maxBytes = 32768) {
  if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "")) {
    await response.body?.cancel(); throw new Error("upstream_invalid_response");
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("upstream_invalid_response");
  let size = 0;
  const chunks = [];
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new Error("upstream_invalid_response");
      chunks.push(value);
    }
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!object(value)) throw new Error("upstream_invalid_response");
    return value;
  } catch { await reader.cancel().catch(() => {}); throw new Error("upstream_invalid_response"); }
  finally { reader.releaseLock(); }
}

function captureDto(value, expectedRoom = null, expectedFeature = null) {
  if (!object(value) || !ROOM.test(value.roomCode) || !FEATURE.test(value.featureCode) || !STATES.has(value.status) ||
    value.coverage !== "from-join" || !Number.isSafeInteger(value.bytes) || value.bytes < 0 ||
    !Number.isSafeInteger(value.events) || value.events < 0 ||
    (expectedRoom && value.roomCode !== expectedRoom) || (expectedFeature && value.featureCode !== expectedFeature))
    throw new Error("upstream_invalid_response");
  const date = raw => typeof raw === "string" && raw.length <= 40 && Number.isFinite(Date.parse(raw)) ? new Date(raw).toISOString() : null;
  const startedUtc = date(value.startedUtc), completedUtc = value.completedUtc === null ? null : date(value.completedUtc);
  if (!startedUtc || value.completedUtc !== null && !completedUtc) throw new Error("upstream_invalid_response");
  const errorCode = value.errorCode === null || value.errorCode === undefined ? null : CODES.has(value.errorCode) ? value.errorCode : "capture_failed";
  const endReason = value.endReason == null || value.endReason === "" ? "" : CODES.has(value.endReason) ? value.endReason : "unexpected_end";
  return { roomCode: value.roomCode, featureCode: value.featureCode, status: value.status,
    bytes: value.bytes, events: value.events, startedUtc, completedUtc, coverage: "from-join", endReason, errorCode,
    hostKey: typeof value.hostKey === "string" && /^[A-Za-z0-9:_-]{1,160}$/.test(value.hostKey) ? value.hostKey : null,
    hostName: typeof value.hostName === "string" ? value.hostName.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").slice(0, 100) : null,
    archiveAvailable: value.archiveAvailable === true,
    zipBytes: Number.isSafeInteger(value.zipBytes) && value.zipBytes >= 0 ? value.zipBytes : 0,
    expiresUtc: date(value.expiresUtc),
    photonReturnCode: Number.isInteger(value.photonReturnCode) && Math.abs(value.photonReturnCode) <= 2147483647 ? value.photonReturnCode : null,
    errors: errorCode ? ["采集未正常完成，请根据错误代码检查认证、房间或服务状态。"] : [],
    warnings: Array.isArray(value.warnings) && value.warnings.length ? ["本次只保存了已收到的录像片段，请查看结束原因。"] : [],
  };
}

function retentionDto(value) {
  const retention = readReplayRetention(value);
  if (!retention) throw new Error("upstream_invalid_response");
  return retention;
}

function captureListDto(value) {
  if (!object(value) || !Array.isArray(value.history) || value.history.length > 100 || typeof value.hasMore !== "boolean")
    throw new Error("upstream_invalid_response");
  const active = value.active === null ? null : captureDto(value.active);
  const supplied = value.activeCaptures === undefined ? (active ? [active] : []) : value.activeCaptures;
  if (!Array.isArray(supplied) || supplied.length > 16) throw new Error("upstream_invalid_response");
  const activeCaptures = supplied.map(item => captureDto(item));
  const rooms = new Set();
  for (const capture of activeCaptures) {
    if (!["connecting", "recording", "stopping"].includes(capture.status) || rooms.has(capture.roomCode))
      throw new Error("upstream_invalid_response");
    rooms.add(capture.roomCode);
  }
  const first = activeCaptures[0] ?? null;
  if (Boolean(active) !== Boolean(first) || active && (active.roomCode !== first.roomCode ||
    active.featureCode !== first.featureCode || active.status !== first.status)) throw new Error("upstream_invalid_response");
  return { active, activeCaptures, history: value.history.map(item => captureDto(item)),
    hasMore: value.hasMore, retention: retentionDto(value.retention) };
}

// A caller must explicitly supply the one room code being queried. Never use
// the administrator's global capture list to implement this public lookup.
function roomCapturesDto(value, room) {
  if (!object(value) || value.roomCode !== room || !Array.isArray(value.history) ||
      value.history.length > 20 || typeof value.hasMore !== "boolean") throw new Error("upstream_invalid_response");
  const active = value.active === null ? null : captureDto(value.active, room);
  if (active && !["connecting", "recording", "stopping"].includes(active.status)) throw new Error("upstream_invalid_response");
  const features = new Set(active ? [active.featureCode] : []);
  const history = value.history.map(item => {
    const capture = captureDto(item, room);
    if (capture.status !== "completed" || !capture.archiveAvailable || !capture.completedUtc || features.has(capture.featureCode))
      throw new Error("upstream_invalid_response");
    features.add(capture.featureCode);
    return capture;
  });
  return { roomCode: room, active, history, hasMore: value.hasMore, retention: retentionDto(value.retention) };
}

function searchName(value) {
  if (typeof value !== "string" || value.length > 400 || !value.isWellFormed() || /[\u0000-\u001f\u007f-\u009f]/u.test(value)) return null;
  const name = value.normalize("NFC").replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "");
  return name.length && Array.from(name).length <= 100 ? name : null;
}

const replayNameKey = name => Array.from(name, character => {
  const upper = character.toUpperCase();
  return Array.from(upper).length === 1 ? upper : character;
}).join("");

function replaySearchDto(value, requestedName) {
  if (!object(value) || searchName(value.hostName) !== requestedName || !Array.isArray(value.history) ||
      value.history.length > 100 || typeof value.hasMore !== "boolean") throw new Error("upstream_invalid_response");
  const seen = new Set();
  const history = value.history.map(item => {
    const name = searchName(item?.hostName), capture = captureDto(item);
    const key = `${capture.roomCode}.${capture.featureCode}`;
    if (!name || replayNameKey(name) !== replayNameKey(requestedName) || capture.status !== "completed" ||
        !capture.archiveAvailable || !capture.completedUtc || !capture.zipBytes || seen.has(key))
      throw new Error("upstream_invalid_response");
    seen.add(key);
    // Search results expose only the fields needed to identify and download a
    // completed recording. Never return the global roster or Steam identity.
    return { roomCode: capture.roomCode, featureCode: capture.featureCode, hostName: name,
      startedUtc: capture.startedUtc, completedUtc: capture.completedUtc, status: "completed",
      archiveAvailable: true, zipBytes: capture.zipBytes, expiresUtc: capture.expiresUtc };
  });
  return { hostName: requestedName, history, hasMore: value.hasMore, retention: retentionDto(value.retention) };
}

const displayName = value => typeof value === "string"
  ? Array.from(value.toWellFormed().replace(/[\u0000-\u001f\u007f-\u009f]/g, "")).slice(0, 100).join("") : "";
const count = (value, maximum = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(value) && value >= 0 && value <= maximum;
const playerId = value => typeof value === "string" && /^p[1-9][0-9]{0,9}$/.test(value) && Number(value.slice(1)) <= 2147483647;
const finite = (value, maximum) => typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= maximum;
const LIVE_WARNINGS = new Set(["unsupported_game_fingerprint", "unverified_resource_fingerprint", "room_host_identity_unavailable",
  "non_monotonic_packet_time", "invalid_packet_payload", "unsupported_record_kind", "invalid_room_snapshot",
  "character_delta_without_baseline", "character_payload_invalid", "actor_limit", "view_limit"]);
const APPEARANCE_BUILDS = new Set(["26155610", "26542162"]);
// This only accepts explicit, already projected data. It cannot turn a
// 3.1 recording into a 3.2 session or enable an unsupported collector.
const isCurrentProjection = raw => (raw.gameBuildId === "26542162" && raw.gameVersion === "3.1.0")
  || (raw.gameBuildId === "27441198" && raw.gameVersion === "3.2.0");
const APPEARANCE_FIELDS = ["skinIndex", "eyesIndex", "mouthIndex", "accessoryIndex", "outfitIndex", "hatIndex"];

const HUD_CONDITIONS = ["Injury", "Hunger", "Cold", "Poison", "Crab", "Curse", "Drowsy", "Weight", "Hot",
  "Thorns", "Spores", "Web", "Arrow", "Petrify", "FlyTrap"];
function poseMovement(flags) {
  return flags & 2 ? "rope" : flags & 64 ? "climbing" : flags & 1 ? "sprinting" : flags & 128 ? "grounded" : "off-ground";
}

function addSampleHud(record, hud) {
  if (!object(hud)) return;
  record.navigationPose = true;
  for (const key of ["stamina01", "extraStamina01"]) {
    if (finite(hud[key], 1) && hud[key] >= 0) record[key] = hud[key];
  }
  if (count(hud.motionFlags, 255)) record.movement = poseMovement(hud.motionFlags);
  if (hud.heldItemPrefab === "") record.heldItemName = "";
  else if (typeof hud.heldItemPrefab === "string" && Object.hasOwn(GAME_ITEM_KEYS, hud.heldItemPrefab))
    record.item = { prefabName: hud.heldItemPrefab };
  if (Array.isArray(hud.statusLevels) && hud.statusLevels.length === HUD_CONDITIONS.length
      && hud.statusLevels.every(n => finite(n, 2) && n >= 0)) {
    record.statusLevels = hud.statusLevels;
    record.conditions = HUD_CONDITIONS.filter((_, i) => hud.statusLevels[i] > 0);
  }
  if (count(hud.petrifyAmount, 100)) record.petrifyAmount = hud.petrifyAmount;
  if (Array.isArray(hud.afflictionTypeIds) && hud.afflictionTypeIds.length <= 26
      && hud.afflictionTypeIds.every(id => count(id, 25))) {
    record.afflictionTypeIds = [...new Set(hud.afflictionTypeIds)];
  }
}

function liveAppearance(value) {
  if (!object(value) || !APPEARANCE_FIELDS.every(key => count(value[key], 255))) return null;
  return { ...Object.fromEntries(APPEARANCE_FIELDS.map(key => [key, value[key]])), ready: true, source: "photon-persistent-cosmetics" };
}

function publicAppearanceRecord(playerId, t, value) {
  const appearance = liveAppearance(value);
  if (appearance) return { type: "appearance", playerId, t, appearance };
  return value === null ? { type: "appearance", playerId, t, appearance: null, appearanceReady: false } : null;
}

function motionRequest(req, rawPath) {
  if (!req.url.includes("?")) return null;
  if (req.method !== "GET" || !/\/captures\/[^/]+\/[^/]+\/live$/.test(rawPath)) throw new Error("invalid_request");
  const query = req.url.slice(rawPath.length + 1);
  if (!query || query.length > 120) throw new Error("invalid_request");
  const params = new URLSearchParams(query);
  if (params.get("motion") !== "1") throw new Error("invalid_request");
  if (params.size === 1) return { query: "?motion=1" };
  if (params.size !== 4) throw new Error("invalid_request");
  const cursor = {};
  for (const key of ["epoch", "after", "afterMotion"]) {
    const text = params.get(key);
    if (!/^(?:0|[1-9][0-9]{0,15})$/.test(text ?? "") || !count(Number(text), key === "epoch" ? 2147483647 : Number.MAX_SAFE_INTEGER))
      throw new Error("invalid_request");
    cursor[key] = Number(text);
  }
  return { ...cursor, query: `?motion=1&epoch=${cursor.epoch}&after=${cursor.after}&afterMotion=${cursor.afterMotion}` };
}

function motionDto(raw, request, players) {
  if (!request || raw.delivery === undefined) {
    if (raw.delivery === "delta") throw new Error("upstream_invalid_response");
    return {};
  }
  const { delivery, baseSequence, baseMotionSequence, lastMotionSequence } = raw;
  if (!count(lastMotionSequence) || !Array.isArray(raw.motion) || raw.motion.length > 4096)
    throw new Error("upstream_invalid_response");
  if (delivery === "delta") {
    if (request.epoch !== raw.sceneEpoch || request.after !== baseSequence || request.afterMotion !== baseMotionSequence ||
        !count(baseSequence, raw.lastSequence) || !count(baseMotionSequence, lastMotionSequence))
      throw new Error("upstream_invalid_response");
  } else if (delivery !== "snapshot" || baseSequence != null || baseMotionSequence != null) throw new Error("upstream_invalid_response");

  const motion = [], sequences = new Set(), rowCounts = new Map();
  const allowed = new Set(players.filter(p => p.isCollector === false).map(p => p.playerId));
  for (const group of raw.motion) {
    if (!Array.isArray(group) || group.length !== 3) throw new Error("upstream_invalid_response");
    const [id, segment, poses] = group;
    if (!playerId(id) || (segment !== null && (!Number.isInteger(segment) || segment < -1 || segment > 1000)) ||
        !Array.isArray(poses) || poses.length === 0 || sequences.size + poses.length > 4096) throw new Error("upstream_invalid_response");
    const playerRows = (rowCounts.get(id) ?? 0) + poses.length;
    if (playerRows > 128) throw new Error("upstream_invalid_response");
    rowCounts.set(id, playerRows);
    let previous = baseMotionSequence ?? 0;
    for (const row of poses) {
      if (!Array.isArray(row) || row.length !== 6) throw new Error("upstream_invalid_response");
      const [seq, t, x, y, z, yaw] = row;
      if (!count(seq, lastMotionSequence) || seq <= previous || sequences.has(seq) || !finite(t, 1e12) || t < 0 ||
          !finite(x, 1e7) || !finite(y, 1e7) || !finite(z, 1e7) || !finite(yaw, 1e6))
        throw new Error("upstream_invalid_response");
      previous = seq;
      sequences.add(seq);
    }
    if (raw.positionProjectionSupported === true && raw.positionAuthority === "photon-character-hip" && allowed.has(id))
      motion.push(group);
  }
  if (delivery === "delta" && sequences.size !== lastMotionSequence - baseMotionSequence) throw new Error("upstream_invalid_response");
  return { delivery, ...(delivery === "delta" ? { baseSequence, baseMotionSequence } : {}), lastMotionSequence, motion };
}

// The 3.1 collector snapshots the latest bound character pose separately from
// its 10 Hz position history. Keep the pose's own timestamp, even when newer
// than the last emitted sample. Never copy these flags back onto past samples.
function movementObservation(raw, player, sample) {
  if (!sample || player.isCollector !== false || player.connected !== true || player.isInactive !== false
      || player.playerId !== `p${player.actorNumber}` || !Number.isInteger(player.viewId) || player.viewId <= 0
      || !count(player.flags, 255) || !count(raw.activeSegment, 1000) || sample.activeSegment !== raw.activeSegment
      || !finite(player.updatedSeconds, 1e9) || player.updatedSeconds < 0 || !finite(raw.lastPacketSeconds, 1e9)
      || raw.lastPacketSeconds < player.updatedSeconds || raw.lastPacketSeconds - player.updatedSeconds > 1.5) return null;
  const t = player.updatedSeconds * 1000;
  if (t < sample.t - 0.001 || t > sample.t + 100.001) return null;
  return { playerId: player.playerId, t, activeSegment: sample.activeSegment, movement: poseMovement(player.flags) };
}

// Only the audited pose and appearance projections cross this boundary. Raw Photon objects,
// Steam IDs, authentication fields and arbitrary upstream metadata never do.
function observedZombies(raw) {
  if (raw.zombieProjectionVersion !== 1 || !isCurrentProjection(raw)
      || !Array.isArray(raw.zombies) || raw.zombies.length > 256) return {};
  const activities = new Set(["unknown", "sleeping", "wakingup", "idle", "chasing", "lunging", "lungerecovery", "dead"]);
  const states = new Set(["unknown", "sleeping", "active", "dead"]), ids = new Set(), zombies = [];
  const targets = new Set(raw.players.filter(p => object(p) && p.connected === true && !p.isInactive && p.isCollector === false
    && playerId(p.playerId) && p.playerId === `p${p.actorNumber}` && count(p.actorNumber)).map(p => p.playerId));
  for (const item of raw.zombies) {
    if (!object(item) || !/^z[1-9][0-9]{0,9}$/.test(item.objectId) || ids.has(item.objectId)
      || item.kind !== "zombie" || item.prefabName !== "MushroomZombie" || item.source !== "photon-observed-zombie"
      || !activities.has(item.activity) || !states.has(item.state) || item.warningRadius !== 20
      || !finite(item.spawnTime, 1e12) || item.spawnTime < 0
      || item.stateTime !== null && (!finite(item.stateTime, 1e12) || item.stateTime < 0)
      || item.positionTime !== null && (!finite(item.positionTime, 1e12) || item.positionTime < 0)
      || ![null, "photon-instantiation", "photon-character-hip"].includes(item.positionSource)
      || item.pos !== null && (!Array.isArray(item.pos) || item.pos.length !== 3 || !item.pos.every(n => finite(n, 1e7))
        || !["photon-instantiation", "photon-character-hip"].includes(item.positionSource))) return {};
    ids.add(item.objectId);
    const zombie = { objectId: item.objectId, kind: "zombie", prefabName: "MushroomZombie", source: item.source,
      pos: item.pos, positionTime: item.positionTime, positionSource: item.positionSource,
      activity: item.activity, state: item.state, stateTime: item.stateTime,
      stateEvidence: ["native-initial-state", "photon-rpc"].includes(item.stateEvidence) ? item.stateEvidence : "unknown",
      ...(item.state === "active" && targets.has(item.targetPlayerId) && finite(item.targetObservedAtMs, 1e12)
        && item.targetObservedAtMs >= item.spawnTime && finite(raw.lastPacketSeconds, 1e9)
        && item.targetObservedAtMs <= raw.lastPacketSeconds * 1000 + 0.01
        ? { targetPlayerId: item.targetPlayerId, targetObservedAtMs: item.targetObservedAtMs } : {}),
      spawnTime: item.spawnTime, warningRadius: 20 };
    // New collectors explicitly revoke this clock when control changes hands.
    // Legacy projections omit the field entirely.
    if (Object.hasOwn(item, "fallEligibleAtMs")) {
      const deadline = item.fallEligibleAtMs;
      zombie.fallEligibleAtMs = finite(deadline, 1e12) && deadline >= 0 && deadline <= item.spawnTime + 120000.01 ? deadline : null;
    }
    zombies.push(zombie);
  }
  return { zombieProjectionVersion: 1, zombies };
}

function observedAttackActions(rows, lastPacketSeconds, players, pattern, phases, includePosition) {
  if (!Array.isArray(rows) || rows.length > 256 || !finite(lastPacketSeconds, 1e9)) return undefined;
  const roster = new Set(players.map(p => p.playerId));
  const actions = [];
  let previous = 0;
  for (const action of rows) {
    if (!object(action) || !count(action.id) || action.id <= previous || !finite(action.t, 1e12)
        || action.t < 0 || action.t > lastPacketSeconds * 1000 + 0.01
        || !pattern.test(action.objectId) || !roster.has(action.playerId) || !phases.includes(action.activity)
        || includePosition && action.pos !== null && (!Array.isArray(action.pos) || action.pos.length !== 3
          || !action.pos.every(n => finite(n, 1e7)))) return undefined;
    actions.push({ id: action.id, t: action.t, objectId: action.objectId, playerId: action.playerId,
      activity: action.activity, ...(includePosition ? { pos: action.pos } : {}) });
    previous = action.id;
  }
  return actions;
}

function observedCondorActions(raw, players) {
  return { condorActions: observedAttackActions(raw.condorActions, raw.lastPacketSeconds, players,
    /^condor:[1-9][0-9]{0,3}$/, ["swooping", "carrying", "ended"], true) };
}

function observedFrogs(raw) {
  if (!Array.isArray(raw.frogs) || raw.frogs.length > 128 || !finite(raw.lastPacketSeconds, 1e9)) return {};
  const now = raw.lastPacketSeconds * 1000, frogs = [], seen = new Set();
  for (const frog of raw.frogs) {
    if (!object(frog) || !/^frog:[1-9][0-9]{0,9}$/.test(frog.objectId) || seen.has(frog.objectId)
        || !finite(frog.positionTime, 1e12) || frog.positionTime < 0 || frog.positionTime > now + 0.01
        || !Array.isArray(frog.pos) || frog.pos.length !== 3 || !frog.pos.every(n => finite(n, 1e7))
        || !Array.isArray(frog.rotation) || frog.rotation.length !== 4 || !frog.rotation.every(n => finite(n, 1.001))
        || Math.abs(Math.hypot(...frog.rotation) - 1) > 0.005) return {};
    seen.add(frog.objectId);
    if (now - frog.positionTime <= 2000) frogs.push({ objectId: frog.objectId, positionTime: frog.positionTime,
      pos: frog.pos, rotation: frog.rotation });
  }
  return { frogs };
}

function liveDto(value, room, feature, request) {
  const capture = captureDto(value?.capture, room, feature), raw = value?.live;
  if (raw === null) return { capture, live: null };
  if (!object(raw) || raw.roomCode !== room || !count(raw.sceneEpoch, 2147483647) || !count(raw.lastSequence) ||
      !Array.isArray(raw.records) || raw.records.length > 10000 || !Array.isArray(raw.players) || raw.players.length > 1024 ||
      raw.coordinateSpace !== "unity-world-meters" || raw.timeUnit !== "milliseconds") throw new Error("upstream_invalid_response");
  const players = raw.players.filter(player => object(player) && !player.isCollector && playerId(player.playerId));
  const motion = motionDto(raw, request, players);
  const auditedPose = isCurrentProjection(raw) && raw.projectionVersion === 1
    && raw.positionProjectionSupported === true && raw.positionAuthority === "photon-character-hip"
    && /^(?:Level|Map)_[0-9]{1,6}$/.test(raw.sceneName);
  const hudActors = new Set(auditedPose && raw.navigationProjectionVersion === 4
    ? players.filter(p => p.isCollector === false && count(p.actorNumber) && p.playerId === `p${p.actorNumber}`).map(p => p.playerId) : []);
  const appearanceActors = new Set(APPEARANCE_BUILDS.has(raw.gameBuildId) || auditedPose ? players.map(player => player.playerId) : []);
  const retainedAppearances = new Set();
  const lastSamples = new Map();
  let previous = motion.baseSequence ?? 0;
  const records = [];
  for (const entry of raw.records) {
    if (!object(entry) || !count(entry.sequence) || entry.sequence <= previous || entry.sequence > raw.lastSequence ||
        entry.sceneEpoch !== raw.sceneEpoch || !["participant", "sample", "appearance"].includes(entry.type) ||
        !playerId(entry.playerId) || !finite(entry.t, 1e12) || entry.t < 0) throw new Error("upstream_invalid_response");
    previous = entry.sequence;
    let record = { type: entry.type, t: entry.t, playerId: entry.playerId };
    if (entry.type === "participant") record.nickname = displayName(entry.nickname) || entry.playerId;
    else if (entry.type === "appearance") {
      if (!appearanceActors.has(entry.playerId)) continue;
      record = publicAppearanceRecord(entry.playerId, entry.t, entry.appearance);
      if (!record) continue;
      retainedAppearances.add(entry.playerId);
    }
    else {
      if (!Array.isArray(entry.pos) || entry.pos.length !== 3 || !entry.pos.every(number => finite(number, 1e7)))
        throw new Error("upstream_invalid_response");
      record.pos = entry.pos;
      if (finite(entry.yaw, 1e6)) record.yaw = entry.yaw;
      if (Number.isInteger(entry.activeSegment) && entry.activeSegment >= -1 && entry.activeSegment <= 1000)
        record.activeSegment = entry.activeSegment;
      if (hudActors.has(entry.playerId)) addSampleHud(record, entry.playerHud);
      lastSamples.set(entry.playerId, record);
    }
    records.push({ sequence: entry.sequence, record });
  }
  const participants = players.map(player => ({ playerId: player.playerId, nickname: displayName(player.name) || player.playerId }));
  const baselines = new Map();
  if (Array.isArray(raw.appearanceBaselines) && raw.appearanceBaselines.length <= 1024) {
    for (const entry of raw.appearanceBaselines) {
      if (entry?.type !== "appearance" || entry.sceneEpoch !== raw.sceneEpoch || !appearanceActors.has(entry.playerId) ||
          !count(entry.sequence, raw.lastSequence) || !finite(entry.t, 1e12) || entry.t < 0 ||
          (baselines.get(entry.playerId)?.t ?? -1) >= entry.t) continue;
      const record = publicAppearanceRecord(entry.playerId, entry.t, entry.appearance);
      if (record) baselines.set(entry.playerId, record);
    }
  }
  for (const player of players) {
    if (!appearanceActors.has(player.playerId) || retainedAppearances.has(player.playerId) || baselines.has(player.playerId) ||
        !finite(player.appearanceTime, 1e12) || player.appearanceTime < 0 || !object(player.appearance)) continue;
    const record = publicAppearanceRecord(player.playerId, player.appearanceTime, player.appearance);
    if (record) baselines.set(player.playerId, record);
  }
  const sceneName = typeof raw.sceneName === "string" && /^(?:Airport|MainMenu|(?:Level|Map)_[0-9]{1,6})$/.test(raw.sceneName) ? raw.sceneName : null;
  const gameBuildId = typeof raw.gameBuildId === "string" && /^[0-9]{1,20}$/.test(raw.gameBuildId) ? raw.gameBuildId : null;
  const gameVersion = typeof raw.gameVersion === "string" && /^[0-9][A-Za-z0-9.+_-]{0,39}$/.test(raw.gameVersion) ? raw.gameVersion : null;
  const projectionVersion = count(raw.projectionVersion, 1000) && raw.projectionVersion > 0 ? raw.projectionVersion : null;
  const slot = /^(?:Level|Map)_([0-9]{1,6})$/.exec(sceneName ?? "");
  const manifest = slot && gameBuildId && projectionVersion && raw.positionProjectionSupported === true ? {
    schemaVersion: 1, sessionId: `${room}.${feature}`, sceneName, gameVersion, gameBuildId, projectionVersion,
    mapSlot: Number(slot[1]), coordinateSpace: "unity-world-meters", timeUnit: "milliseconds",
    positionAuthority: "photon-character-hip", identityMode: "session-player-id", segmentResolution: "unassigned",
    startedAtUtc: capture.startedUtc, participants,
  } : null;
  const movements = manifest && auditedPose && raw.navigationProjectionVersion === 3
    ? players.map(player => movementObservation(raw, player, lastSamples.get(player.playerId))).filter(Boolean) : [];
  const airport = sceneName === "Airport" && raw.gameBuildId === "26542162" && raw.gameVersion === "3.1.0"
    && raw.projectionVersion === 1 && raw.positionProjectionSupported === true && raw.positionAuthority === "photon-character-hip";
  return { capture, live: { sceneEpoch: raw.sceneEpoch, lastSequence: raw.lastSequence, records, manifest, ...motion,
    ...observedZombies(raw),
    ...(auditedPose ? { ...observedCondorActions(raw, players), ...observedFrogs(raw),
      frogActions: observedAttackActions(raw.frogActions, raw.lastPacketSeconds, players,
        /^frog:[1-9][0-9]{0,9}$/, ["tongue", "ended"], false) } : {}),
    ...(movements.length ? { movements } : {}),
    ...(airport ? { airportParticipants: participants } : {}),
    ...((manifest || airport) && baselines.size && motion.delivery !== "delta" ? { appearanceBaselines: [...baselines.values()] } : {}),
    sceneName, gameBuildId, hostName: capture.hostName, positionProjectionSupported: raw.positionProjectionSupported === true,
    positionSamples: count(raw.positionSamples) ? raw.positionSamples : 0,
    lastPacketSeconds: finite(raw.lastPacketSeconds, 1e9) && raw.lastPacketSeconds >= 0 ? raw.lastPacketSeconds : null,
    warnings: Array.isArray(raw.warnings) ? [...new Set(raw.warnings.filter(item => LIVE_WARNINGS.has(item)))].slice(0, 32) : [],
  } };
}

function zipDisposition(capture, room, feature) {
  const host = displayName(capture.hostName || "PEAK").normalize("NFC").replace(/[<>:"/\\|?*\u0000-\u001f\u007f-\u009f]/g, "_")
    .replace(/^[. ]+|[. ]+$/g, "").slice(0, 64) || "PEAK";
  const name = `${host}-${room}-${feature}.zip`;
  const encoded = encodeURIComponent(name).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${room}-${feature}.zip"; filename*=UTF-8''${encoded}`;
}

function storageDto(raw) {
  const { availableBytes, floorBytes, recordingBytes, bytesPerCaptureEstimate, sampleCount,
    estimatedCapturesRemaining, canStart } = raw;
  if (![availableBytes, floorBytes, recordingBytes, bytesPerCaptureEstimate, sampleCount, estimatedCapturesRemaining]
    .every(value => Number.isSafeInteger(value) && value >= 0) || bytesPerCaptureEstimate < 1 || typeof canStart !== "boolean") {
    throw new Error("upstream_invalid_response");
  }
  return { availableBytes, reserveBytes: floorBytes, recordingBytes, averageCaptureBytes: bytesPerCaptureEstimate,
    sampleSize: sampleCount, estimatedRemainingCaptures: estimatedCapturesRemaining, canStart, retention: retentionDto(raw.retention) };
}

/** Operator sessions stay in memory; Steam credentials and the collector key never reach the browser. */
export function createPacketReplayApi(options = {}) {
  const env = options.env ?? process.env;
  const operatorKey = options.operatorKey ?? env.PEAK_CAPTURE_OPERATOR_KEY ?? "";
  const apiKey = options.apiKey ?? env.PEAK_CAPTURE_API_KEY ?? "";
  const origin = collectorOrigin(options.collectorUrl ?? env.PEAK_CAPTURE_URL ?? "http://127.0.0.1:17863");
  const configured = typeof operatorKey === "string" && operatorKey.length >= 16 && operatorKey.length <= 512 &&
    typeof apiKey === "string" && apiKey.length >= 32 && apiKey.length <= 4096 && !/[\r\n]/.test(apiKey) && operatorKey !== apiKey && Boolean(origin);
  const expectedKey = digest(String(operatorKey));
  const now = options.now ?? Date.now;
  const ttl = options.sessionTtlMs ?? 8 * 60 * 60 * 1000;
  const requestTimeoutMs = options.requestTimeoutMs ?? 15000;
  const downloadTimeoutMs = options.downloadTimeoutMs ?? 180000;
  const sessions = new Map(), attempts = new Map(), navigationAttempts = new Map(), activeRequests = new Set();
  let navigationGlobal = [];
  let globalAttempts = [], closed = false;
  let storageCache = null, pendingStorage = null;

  function secure(req) {
    return Boolean(req.socket.encrypted || options.trustedProxy && localAddress(req.socket.remoteAddress) && req.headers["x-forwarded-proto"] === "https");
  }
  function sameOrigin(req) {
    if (req.headers["sec-fetch-site"] === "cross-site") return false;
    const supplied = req.headers.origin;
    if (typeof supplied !== "string" || supplied.length > 512 || typeof req.headers.host !== "string") return false;
    try { return new URL(supplied).origin === supplied && supplied === `${secure(req) ? "https" : "http"}://${req.headers.host}`; }
    catch { return false; }
  }
  function session(req) {
    for (const [key, expires] of sessions) if (expires <= now()) sessions.delete(key);
    const cookies = (req.headers.cookie ?? "").split(";").map(item => item.trim()).filter(item => item.startsWith(`${COOKIE}=`));
    if (cookies.length !== 1) return null;
    const token = cookies[0].slice(COOKIE.length + 1);
    if (!/^[a-f0-9]{64}$/.test(token)) return null;
    const key = digest(token).toString("hex");
    return sessions.has(key) ? key : null;
  }
  function cookie(req, token, age) {
    return `${COOKIE}=${token}; Path=${PREFIX}; HttpOnly; SameSite=Strict; Max-Age=${age}${secure(req) ? "; Secure" : ""}`;
  }
  function loginLimited(req) {
    const time = now(), cutoff = time - 60000;
    for (const [key, values] of attempts) { const recent = values.filter(value => value > cutoff); if (recent.length) attempts.set(key, recent); else attempts.delete(key); }
    globalAttempts = globalAttempts.filter(value => value > cutoff);
    const address = req.socket.remoteAddress ?? "unknown";
    const values = attempts.get(address) ?? [];
    if (values.length >= 6 || globalAttempts.length >= 30 || attempts.size >= 1000 && !attempts.has(address)) return true;
    values.push(time); attempts.set(address, values); globalAttempts.push(time); return false;
  }

  function navigationLimited(req) {
    const time = now(), cutoff = time - 60000;
    for (const [key, values] of navigationAttempts) {
      const recent = values.filter(value => value > cutoff);
      if (recent.length) navigationAttempts.set(key, recent); else navigationAttempts.delete(key);
    }
    navigationGlobal = navigationGlobal.filter(value => value > cutoff);
    const forwarded = req.headers["x-real-ip"];
    const address = options.trustedProxy && localAddress(req.socket.remoteAddress) && typeof forwarded === "string" && isIP(forwarded)
      ? forwarded : req.socket.remoteAddress ?? "unknown";
    const recent = navigationAttempts.get(address) ?? [];
    if (recent.length >= (options.navigationStartsPerMinute ?? 60) || navigationGlobal.length >= 300 ||
        navigationAttempts.size >= 1000 && !navigationAttempts.has(address)) return true;
    recent.push(time); navigationAttempts.set(address, recent); navigationGlobal.push(time);
    return false;
  }

  async function fetchStorage() {
    const controller = new AbortController();
    activeRequests.add(controller);
    const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
    timer.unref?.();
    try {
      const response = await fetch(`${origin}/api/v1/storage`, {
        headers: { authorization: `Bearer ${apiKey}` }, redirect: "error", signal: controller.signal,
      });
      if (response.status !== 200) { await response.body?.cancel(); return null; }
      return storageDto(await upstreamJson(response, 8192));
    } catch { return null; }
    finally { clearTimeout(timer); activeRequests.delete(controller); }
  }

  function storageSnapshot() {
    if (storageCache && now() < storageCache.expires) return Promise.resolve(storageCache.value);
    if (!pendingStorage) {
      pendingStorage = fetchStorage().then(value => {
        if (!closed) storageCache = { value, expires: now() + (value ? 15000 : 5000) };
        return value;
      }).finally(() => { pendingStorage = null; });
    }
    return pendingStorage;
  }

  async function proxy(req, res, path, { body, room, feature, file = false, zip = false, list = false, live = false, motion = null, navigationStart = false, roomLookup = false, replaySearch = null, downloadReceipt = false, supply = false, supplyOrderId = null } = {}) {
    const controller = new AbortController();
    activeRequests.add(controller);
    const timer = setTimeout(() => controller.abort(), file ? downloadTimeoutMs : requestTimeoutMs);
    timer.unref?.();
    const cancel = () => controller.abort();
    req.once("aborted", cancel);
    res.once("close", cancel);
    try {
      const headers = { authorization: `Bearer ${apiKey}` };
      let archiveCapture;
      if (zip) {
        const metadata = await fetch(`${origin}/api/v1/captures/${room}/${feature}`, {
          headers, redirect: "error", signal: controller.signal });
        if (!metadata.ok) { await metadata.body?.cancel(); return fail(res, [404, 410].includes(metadata.status) ? metadata.status : 502, "archive_unavailable"); }
        archiveCapture = captureDto(await upstreamJson(metadata), room, feature);
        if (!archiveCapture.archiveAvailable) return fail(res, 410, "archive_unavailable");
      }
      if (body !== undefined) headers["content-type"] = "application/json";
      if (body !== undefined && req.headers["idempotency-key"] && !downloadReceipt) headers["idempotency-key"] = req.headers["idempotency-key"];
      if (file && req.headers.range) headers.range = req.headers.range;
      const response = await fetch(`${origin}/api/v1${path}${motion?.query ?? ""}`, { method: roomLookup || replaySearch ? "GET" : req.method, headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}), redirect: "error", signal: controller.signal });
      if (response.status === 401 || response.status === 403) { await response.body?.cancel(); return fail(res, 502, "collector_auth_failed"); }
      if (downloadReceipt && response.status === 204) {
        if (!res.destroyed && !res.writableEnded) res.writeHead(204, { "cache-control": "no-store" }).end();
        return;
      }
      if (file && (response.status === 200 || response.status === 206)) {
        const length = response.headers.get("content-length"), range = response.headers.get("content-range");
        const contentType = zip ? "application/zip" : "application/octet-stream";
        const knownSize = archiveCapture?.zipBytes || null;
        const rangeParts = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range ?? "")?.slice(1).map(Number);
        const [first, last, size] = rangeParts ?? [];
        const validRange = rangeParts?.every(Number.isSafeInteger) && first <= last && last < size &&
          (knownSize === null || size === knownSize);
        const expected = response.status === 206 ? (validRange ? last - first + 1 : null) : knownSize;
        const declared = length !== null && /^\d+$/.test(length) ? Number(length) : null;
        if (response.headers.get("content-type")?.split(";")[0] !== contentType ||
          length !== null && (!Number.isSafeInteger(declared) || declared <= 0 || expected !== null && declared !== expected) ||
          response.status === 206 && !validRange) {
          await response.body?.cancel(); throw new Error("upstream_invalid_response");
        }
        const transferSize = declared ?? expected;
        const outputHeaders = { "content-type": contentType, "cache-control": "no-store", "x-content-type-options": "nosniff",
          "content-disposition": zip ? zipDisposition(archiveCapture, room, feature) : `attachment; filename="${room}-${feature}.peaknet"`, "accept-ranges": "bytes" };
        if (transferSize !== null) outputHeaders["content-length"] = String(transferSize);
        if (response.status === 206) outputHeaders["content-range"] = range;
        let total = 0;
        const lengthCheck = new Transform({
          transform(chunk, encoding, done) {
            total += chunk.length;
            timer.refresh();
            done(transferSize !== null && total > transferSize ? new Error("unexpected_file_length") : null, chunk);
          },
          flush(done) {
            done(transferSize !== null && total !== transferSize ? new Error("unexpected_file_length") : null);
          },
        });
        if (!response.body) throw new Error("upstream_invalid_response");
        timer.refresh();
        res.writeHead(response.status, outputHeaders);
        await pipeline(Readable.fromWeb(response.body), lengthCheck, res, { signal: controller.signal });
        return;
      }
      if (file && response.status === 416) {
        const range = response.headers.get("content-range");
        await response.body?.cancel();
        return responseJson(res, 416, { code: "range_not_satisfiable" }, /^bytes \*\/\d+$/.test(range ?? "") ? { "content-range": range } : {});
      }
      // The collector bounds a live projection to 16 MiB, independently of
      // the capture metadata that accompanies it in this response.
      const value = await upstreamJson(response, live ? 17 * 1024 * 1024 : list || roomLookup || replaySearch ? 256 * 1024 : 32768);
      if (!response.ok) {
        const status = [400, 404, 409, 410, 413, 429, 503].includes(response.status) ? response.status : 502;
        return fail(res, status, CODES.has(value.code) ? value.code : "collector_unavailable");
      }
      if (downloadReceipt) throw new Error("upstream_invalid_response");
      if (![200, 202].includes(response.status) || file) throw new Error("upstream_invalid_response");
      if (supply) return responseJson(res, response.status, supplyDto(value, supplyOrderId));
      if (replaySearch) {
        if (response.status !== 200) throw new Error("upstream_invalid_response");
        return responseJson(res, 200, replaySearchDto(value, replaySearch));
      }
      if (roomLookup) {
        if (response.status !== 200) throw new Error("upstream_invalid_response");
        return responseJson(res, 200, roomCapturesDto(value, room));
      }
      if (navigationStart) {
        const created = captureDto(value, room);
        // Idempotency can return the original creation snapshot after completion.
        // Resolve its current status; never fabricate a fresh run for an old key.
        const current = await fetch(`${origin}/api/v1/captures/${room}/${created.featureCode}`, {
          headers: { authorization: `Bearer ${apiKey}` }, redirect: "error", signal: controller.signal });
        if (!current.ok) { await current.body?.cancel(); throw new Error("upstream_invalid_response"); }
        const capture = captureDto(await upstreamJson(current), room, created.featureCode);
        return responseJson(res, response.status, { capture, reused: response.status === 200 });
      }
      responseJson(res, response.status, list ? captureListDto(value) : live ? liveDto(value, room, feature, motion) : captureDto(value, room, feature));
    } catch (error) {
      if (res.headersSent) { if (!res.destroyed) res.destroy(); }
      else fail(res, controller.signal.aborted ? 504 : 502, controller.signal.aborted ? "upstream_timeout" : error.message === "upstream_invalid_response" ? "upstream_invalid_response" : "collector_unavailable");
    } finally {
      clearTimeout(timer); activeRequests.delete(controller);
      req.removeListener("aborted", cancel); res.removeListener("close", cancel);
    }
  }

  async function handle(req, res) {
    const rawPath = (req.url ?? "").split("?")[0];
    const navigation = rawPath === NAVIGATION || rawPath.startsWith(`${NAVIGATION}/`);
    if (!navigation && rawPath !== PREFIX && !rawPath.startsWith(`${PREFIX}/`)) return false;
    try {
      const motion = motionRequest(req, rawPath);
      if (rawPath.includes("%")) { fail(res, 400, "invalid_request"); return true; }
      if (navigation) {
        // A fresh page receives no rooms or recordings. An explicit room-code
        // lookup can recover retained recordings for that code on another
        // device; feature codes still distinguish the individual recordings.
        if (rawPath === `${NAVIGATION}/session` && req.method === "GET") {
          responseJson(res, 200, { configured: configured && !closed, captures: [] }); return true;
        }
        if (closed || !configured) { fail(res, 503, "collector_unavailable"); return true; }
        const supplyMatch = rawPath.slice(NAVIGATION.length).match(/^\/captures\/([^/]+)\/([^/]+)\/supply(?:\/([^/]+))?$/);
        if (supplyMatch) {
          const [, room, feature, orderId] = supplyMatch;
          if (!CURRENT_ROOM.test(room) || !FEATURE.test(feature) || orderId !== undefined && !SUPPLY_ORDER.test(orderId)) {
            fail(res, 400, "invalid_identity"); return true;
          }
          if (req.url !== rawPath) { fail(res, 400, "invalid_request"); return true; }
          if (req.method === "POST" && orderId === undefined) {
            if (!sameOrigin(req)) { fail(res, 403, "forbidden_origin"); return true; }
            const body = await requestJson(req, 512);
            if (Object.keys(body).length !== 4 || !SUPPLY_ORDER.test(body.orderId) || !playerId(body.playerId)
                || !Number.isInteger(body.sceneEpoch) || body.sceneEpoch < 0 || body.sceneEpoch > 2147483647
                || !Number.isInteger(body.itemId) || body.itemId < 0 || body.itemId > 65535) {
              fail(res, 400, "invalid_order"); return true;
            }
            if (navigationLimited(req)) { fail(res, 429, "rate_limited"); return true; }
            await proxy(req, res, `/captures/${room}/${feature}/supply`, { body, supply: true, supplyOrderId: body.orderId });
            return true;
          }
          if (req.method !== "GET") { fail(res, 405, "method_not_allowed"); return true; }
          await proxy(req, res, `/captures/${room}/${feature}/supply${orderId ? `/${orderId}` : ""}`, { supply: true, supplyOrderId: orderId });
          return true;
        }
        if (rawPath === `${NAVIGATION}/storage`) {
          if (req.method !== "GET") { fail(res, 405, "method_not_allowed"); return true; }
          const capacity = await storageSnapshot();
          if (capacity) responseJson(res, 200, capacity);
          else fail(res, 503, "capture_storage_unavailable");
          return true;
        }
        if (rawPath === `${NAVIGATION}/replays/search` && req.method === "POST") {
          if (!sameOrigin(req)) { fail(res, 403, "forbidden_origin"); return true; }
          const body = await requestJson(req), name = searchName(body.hostName);
          if (Object.keys(body).length !== 1 || !name) { fail(res, 400, "invalid_host_name"); return true; }
          if (navigationLimited(req)) { fail(res, 429, "rate_limited"); return true; }
          await proxy(req, res, `/replays/search?hostName=${encodeURIComponent(name)}`, { replaySearch: name }); return true;
        }
        if (rawPath === `${NAVIGATION}/rooms/lookup` && req.method === "POST") {
          if (!sameOrigin(req)) { fail(res, 403, "forbidden_origin"); return true; }
          const body = await requestJson(req);
          const room = typeof body.roomCode === "string" ? body.roomCode.trim().toUpperCase() : "";
          if (Object.keys(body).length !== 1 || !ROOM.test(room)) { fail(res, 400, "invalid_room_code"); return true; }
          if (navigationLimited(req)) { fail(res, 429, "rate_limited"); return true; }
          await proxy(req, res, `/rooms/${room}/captures`, { room, roomLookup: true }); return true;
        }
        if (rawPath === `${NAVIGATION}/rooms` && req.method === "POST") {
          if (!sameOrigin(req)) { fail(res, 403, "forbidden_origin"); return true; }
          const body = await requestJson(req);
          const room = typeof body.roomCode === "string" ? body.roomCode.trim().toUpperCase() : "";
          if (Object.keys(body).length !== 1 || !CURRENT_ROOM.test(room)) { fail(res, 400, "invalid_room_code"); return true; }
          if (typeof req.headers["idempotency-key"] !== "string" || !/^[A-Za-z0-9_-]{16,128}$/.test(req.headers["idempotency-key"])) {
            fail(res, 400, "idempotency_key_required"); return true;
          }
          if (navigationLimited(req)) { fail(res, 429, "rate_limited"); return true; }
          await proxy(req, res, "/captures", { body: { roomCode: room }, room, navigationStart: true }); return true;
        }
        const receipt = rawPath.slice(NAVIGATION.length).match(/^\/replays\/([^/]+)\/([^/]+)\/downloaded$/);
        if (receipt) {
          const [, room, feature] = receipt;
          if (req.method !== "POST") { fail(res, 405, "method_not_allowed"); return true; }
          if (!sameOrigin(req)) { fail(res, 403, "forbidden_origin"); return true; }
          if (!ROOM.test(room) || !FEATURE.test(feature)) { fail(res, 400, "invalid_identity"); return true; }
          let body;
          try { body = await requestJson(req, 128); }
          catch { fail(res, 400, "invalid_download_receipt"); return true; }
          if (Object.keys(body).length !== 1 || typeof body.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(body.sha256)) {
            fail(res, 400, "invalid_download_receipt"); return true;
          }
          if (navigationLimited(req)) { fail(res, 429, "rate_limited"); return true; }
          await proxy(req, res, `/replays/${room}/${feature}/downloaded`, { body: { sha256: body.sha256 }, downloadReceipt: true }); return true;
        }
        const match = rawPath.slice(NAVIGATION.length).match(/^\/(captures|replays)\/([A-P][A-Z0-9]{5}|[A-P][A-Z][A-Z2-9]{6})\/([A-F0-9]{20})(\/live|\/archive\.zip|\/leave)?$/);
        if (match) {
          const [, kind, room, feature, tail = ""] = match;
          if (kind === "captures" && tail === "/leave") {
            if (req.method !== "POST") { fail(res, 405, "method_not_allowed"); return true; }
            if (!sameOrigin(req)) { fail(res, 403, "forbidden_origin"); return true; }
            if (!CURRENT_ROOM.test(room) || Number(req.headers["content-length"] ?? 0) > 0 || req.headers["transfer-encoding"]) {
              fail(res, 400, "invalid_request"); return true;
            }
            if (navigationLimited(req)) { fail(res, 429, "rate_limited"); return true; }
            // The collector atomically stops this exact session, even if the room code has since been reused.
            await proxy(req, res, `/captures/${room}/${feature}/stop`, { room, feature }); return true;
          }
          const live = kind === "captures" && tail === "/live", status = kind === "captures" && tail === "";
          const zip = kind === "replays" && tail === "/archive.zip";
          if (req.method !== "GET" || !live && !status && !zip) { fail(res, 405, "method_not_allowed"); return true; }
          if (zip && req.headers.range && !/^bytes=(?:\d+-\d*|-\d+)$/.test(req.headers.range)) { fail(res, 400, "invalid_request"); return true; }
          await proxy(req, res, `/${kind}/${room}/${feature}${tail}`, { room, feature, live, motion, file: zip, zip }); return true;
        }
        fail(res, 404, "not_found"); return true;
      }
      if (closed || !configured) {
        if (rawPath === `${PREFIX}/session` && req.method === "GET") responseJson(res, 200, { configured: false, authenticated: false });
        else fail(res, 503, "collector_unavailable");
        return true;
      }
      const authenticated = session(req);
      if (["POST", "DELETE"].includes(req.method) && !sameOrigin(req)) { fail(res, 403, "forbidden_origin"); return true; }
      if (rawPath === `${PREFIX}/session`) {
        if (req.method === "GET") responseJson(res, 200, { configured: true, authenticated: Boolean(authenticated) });
        else if (req.method === "DELETE") { if (authenticated) sessions.delete(authenticated); responseJson(res, 200, { configured: true, authenticated: false }, { "set-cookie": cookie(req, "", 0) }); }
        else if (req.method === "POST") {
          if (loginLimited(req)) { fail(res, 429, "rate_limited"); return true; }
          const body = await requestJson(req);
          if (Object.keys(body).length !== 1 || typeof body.accessCode !== "string" || body.accessCode.length > 512 ||
            !timingSafeEqual(digest(body.accessCode), expectedKey)) { fail(res, 401, "invalid_access_code"); return true; }
          if (sessions.size >= 64) { fail(res, 429, "rate_limited"); return true; }
          if (authenticated) sessions.delete(authenticated);
          const token = randomBytes(32).toString("hex"); sessions.set(digest(token).toString("hex"), now() + ttl);
          responseJson(res, 200, { configured: true, authenticated: true }, { "set-cookie": cookie(req, token, Math.floor(ttl / 1000)) });
        } else fail(res, 405, "method_not_allowed");
        return true;
      }
      if (!authenticated) { fail(res, 401, "not_authenticated"); return true; }
      if (rawPath === `${PREFIX}/captures` && req.method === "GET") {
        await proxy(req, res, "/captures", { list: true }); return true;
      }
      if (rawPath === `${PREFIX}/captures` && req.method === "POST") {
        const body = await requestJson(req);
        const room = typeof body.roomCode === "string" ? body.roomCode.trim().toUpperCase() : "";
        if (Object.keys(body).length !== 1 || !CURRENT_ROOM.test(room)) { fail(res, 400, "invalid_room_code"); return true; }
        if (typeof req.headers["idempotency-key"] !== "string" || !/^[A-Za-z0-9_-]{16,128}$/.test(req.headers["idempotency-key"])) { fail(res, 400, "idempotency_key_required"); return true; }
        await proxy(req, res, "/captures", { body: { roomCode: room }, room }); return true;
      }
      const match = rawPath.slice(PREFIX.length).match(/^\/(captures|replays)\/([A-P][A-Z0-9]{5}|[A-P][A-Z][A-Z2-9]{6})\/([A-F0-9]{20})(\/stop|\/file|\/archive\.zip|\/live)?$/);
      if (match) {
        const [, kind, room, feature, tail = ""] = match;
        const zip = kind === "replays" && tail === "/archive.zip" && req.method === "GET";
        const file = kind === "replays" && (tail === "/file" || zip) && req.method === "GET";
        const live = kind === "captures" && tail === "/live" && req.method === "GET";
        const status = kind === "captures" && tail === "" && req.method === "GET";
        const stop = kind === "captures" && tail === "/stop" && req.method === "POST";
        if (!file && !status && !stop && !live) { fail(res, 405, "method_not_allowed"); return true; }
        if (stop && (Number(req.headers["content-length"] ?? 0) > 0 || req.headers["transfer-encoding"])) { fail(res, 400, "invalid_request"); return true; }
        if (file && req.headers.range && !/^bytes=(?:\d+-\d*|-\d+)$/.test(req.headers.range)) { fail(res, 400, "invalid_request"); return true; }
        await proxy(req, res, `/${kind}/${room}/${feature}${tail}`, { room, feature, file, zip, live, motion }); return true;
      }
      fail(res, 404, "not_found");
    } catch { fail(res, 400, "invalid_request"); }
    return true;
  }
  return { handle, get configured() { return configured && !closed; }, close() { closed = true; storageCache = null; sessions.clear(); attempts.clear(); navigationAttempts.clear(); navigationGlobal = [];
    for (const request of activeRequests) request.abort(); activeRequests.clear(); } };
}
