import assert from "node:assert/strict";
import test from "node:test";
import { createServer, request } from "node:http";
import { once } from "node:events";
import { createPacketReplayApi } from "../../server/packet-replay-api.mjs";
import { createLiveServer } from "../../server/live-server.mjs";
import { createLiveTrace, appendLiveRecord, tracePlayerStateAtTime } from "../../web/src/protocol.js";
import { PacketWatchClient } from "../../web/src/packet-watch-client.js";
import { mergeAirportPlayers } from "../../web/src/airport-players.js";

const OPERATOR = "operator-only-test-key-not-the-collector-key";
const API_KEY = "collector-private-test-key-0123456789012345";
const PREFIX = "/api/packet-replay";
const FEATURE = "0123456789ABCDEF0123";
const SNAPSHOT = { roomCode: "DRXPTJAB", featureCode: FEATURE, status: "recording", bytes: 120,
  events: 5, startedUtc: "2026-10-28T12:00:00Z", completedUtc: null, coverage: "from-join",
  errors: [], warnings: [], endReason: "", errorCode: null, photonReturnCode: null };
const write = (res, code, value) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };
const LIVE = { roomCode: "DRXPTJAB", gameVersion: "3.0.1", gameBuildId: "26155610", projectionVersion: 1,
  sceneName: "Level_84", coordinateSpace: "unity-world-meters", timeUnit: "milliseconds", sceneEpoch: 2,
  lastSequence: 10, positionProjectionSupported: true, positionSamples: 100, lastPacketSeconds: 12,
  players: [{ playerId: "p1", name: "房主", userKey: "private-user-id", isCollector: false },
    { playerId: "p2", name: "Collector", isCollector: true }],
  records: [{ sequence: 9, sceneEpoch: 2, type: "participant", t: 100, playerId: "p1", nickname: "房主" },
    { sequence: 10, sceneEpoch: 2, type: "sample", t: 200, playerId: "p1", pos: [1, 2, 3], yaw: 60, activeSegment: -1 }], warnings: [] };

async function listen(server) { server.listen(0, "127.0.0.1"); await once(server, "listening"); return `http://127.0.0.1:${server.address().port}`; }
async function close(server) { server.closeAllConnections?.(); await new Promise(resolve => server.close(resolve)); }
async function fixture(handler = (req, res) => write(res, 200, SNAPSHOT), options = {}) {
  const calls = [];
  const upstream = createServer((req, res) => {
    const call = { path: req.url, method: req.method, headers: req.headers }; calls.push(call);
    const chunks = []; req.on("data", chunk => chunks.push(chunk)); req.on("end", () => { call.body = Buffer.concat(chunks).toString(); handler(req, res, call); });
  });
  const collectorUrl = await listen(upstream);
  const api = createPacketReplayApi({ env: {}, operatorKey: OPERATOR, apiKey: API_KEY, collectorUrl, ...options });
  const server = createServer((req, res) => api.handle(req, res).then(handled => { if (!handled) write(res, 404, {}); }));
  const base = await listen(server);
  let cookie;
  const send = (path, init = {}) => fetch(base + PREFIX + path, { ...init,
    headers: { ...(cookie ? { cookie } : {}), ...(init.method && init.method !== "GET" ? { origin: base } : {}), ...init.headers } });
  async function login() {
    const response = await send("/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ accessCode: OPERATOR }) });
    assert.equal(response.status, 200); cookie = response.headers.get("set-cookie").split(";")[0]; await response.arrayBuffer(); return response;
  }
  return { base, send, login, calls, upstream, server, api, cookie: () => cookie,
    close: async () => { api.close(); await close(server); await close(upstream); } };
}

test("collector supply uses the exact capture and scene, strips private fields, and preserves idempotent results", async t => {
  const path = `/api/navigation/captures/DRXPTJAB/${FEATURE}/supply`;
  const order = { orderId: "6e661ce7-3321-47b7-bf69-b250692c5e70", sceneEpoch: 2, playerId: "p3", itemId: 65 };
  const orders = new Map();
  let queued = 0;
  const f = await fixture((req, res, call) => {
    assert.equal(call.headers.authorization, `Bearer ${API_KEY}`);
    assert.ok(call.path.startsWith(`/api/v1/captures/DRXPTJAB/${FEATURE}/supply`));
    if (call.method === "GET" && !call.path.endsWith(order.orderId)) return write(res, 200, {
      enabled: true, sceneEpoch: 2, players: [{ playerId: "p3", name: "队友", steamId: "private" }],
      items: [{ itemId: 65, name: "Rope", category: "climb", prefabPath: "private" }], apiKey: API_KEY,
    });
    if (call.method === "POST") {
      const body = JSON.parse(call.body);
      assert.deepEqual(body, order);
      if (!orders.has(body.orderId)) { queued++; orders.set(body.orderId, { orderId: body.orderId, status: "sent" }); }
    }
    write(res, 200, { ...orders.get(order.orderId), token: API_KEY });
  });
  t.after(() => f.close());
  const catalog = await (await fetch(f.base + path)).json();
  assert.deepEqual(catalog, { enabled: true, sceneEpoch: 2, players: [{ playerId: "p3", name: "队友" }], items: [{ itemId: 65, name: "Rope", category: "climb" }] });
  const init = { method: "POST", headers: { origin: f.base, "content-type": "application/json" }, body: JSON.stringify(order) };
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await fetch(f.base + path, init);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { orderId: order.orderId, status: "sent" });
  }
  assert.equal(queued, 1);
  assert.deepEqual(await (await fetch(f.base + path + "/" + order.orderId)).json(), { orderId: order.orderId, status: "sent" });
  const previousCalls = f.calls.length;
  for (const body of [{ ...order, sceneEpoch: -1 }, { ...order, playerId: "p0" }, { ...order, count: 3 }, { ...order, itemId: "65" }]) {
    assert.equal((await fetch(f.base + path, { ...init, body: JSON.stringify(body) })).status, 400);
  }
  assert.equal((await fetch(f.base + path, { ...init, headers: { ...init.headers, origin: "https://example.invalid" } })).status, 403);
  assert.equal(f.calls.length, previousCalls);
});

test("collector supply rejects mismatched result identity and never invents delivery", async t => {
  const id = "6e661ce7-3321-47b7-bf69-b250692c5e70";
  let value = { orderId: id, status: "delivered" };
  const f = await fixture((req, res) => write(res, 200, value));
  t.after(() => f.close());
  const url = `${f.base}/api/navigation/captures/DRXPTJAB/${FEATURE}/supply/${id}`;
  assert.equal((await fetch(url)).status, 502);
  value = { orderId: "7e661ce7-3321-47b7-bf69-b250692c5e70", status: "sent" };
  assert.equal((await fetch(url)).status, 502);
  value = { orderId: id, status: "rejected", reason: "scene_changed", private: "discard" };
  assert.deepEqual(await (await fetch(url)).json(), { orderId: id, status: "rejected", reason: "scene_changed" });
});

test("disabled configuration never contacts a collector and integration keeps health working", async () => {
  for (const options of [{ operatorKey: "" }, { apiKey: "short" }, { collectorUrl: "https://example.com" },
    { collectorUrl: "http://127.0.0.1:123/a" }, { collectorUrl: "http://user:pass@127.0.0.1:123" }, { operatorKey: API_KEY }]) {
    const f = await fixture(undefined, options);
    try {
      assert.deepEqual(await (await f.send("/session")).json(), { configured: false, authenticated: false });
      assert.equal((await f.send("/captures", { method: "POST" })).status, 503);
      assert.equal(f.calls.length, 0);
    } finally { await f.close(); }
  }
  const live = createLiveServer({ packetReplay: { env: {} } });
  const base = await listen(live.server);
  try {
    assert.equal((await fetch(base + "/api/health")).status, 200);
    const response = await fetch(base + PREFIX + "/session");
    assert.equal(response.headers.get("access-control-allow-origin"), null);
    assert.deepEqual(await response.json(), { configured: false, authenticated: false });
  } finally { await close(live.server); }
});

test("login uses private cookie, checks origin, expires and revokes without leaking either key", async () => {
  let time = 100000;
  const f = await fixture(undefined, { now: () => time, sessionTtlMs: 10000 });
  try {
    assert.deepEqual(await (await f.send("/session")).json(), { configured: true, authenticated: false });
    const badOrigin = await f.send("/session", { method: "POST", headers: { origin: "https://attacker.invalid", "content-type": "application/json" }, body: JSON.stringify({ accessCode: OPERATOR }) });
    assert.equal(badOrigin.status, 403);
    const invalid = await f.send("/session", { method: "POST", headers: { "content-type": "application/json" }, body: '{"accessCode":"wrong"}' });
    assert.equal(invalid.status, 401);
    const login = await f.login();
    assert.match(login.headers.get("set-cookie"), /HttpOnly; SameSite=Strict/);
    assert.match(login.headers.get("set-cookie"), /Path=\/api\/packet-replay/);
    assert.ok(!login.headers.get("set-cookie").includes(OPERATOR));
    assert.deepEqual(await (await f.send("/session")).json(), { configured: true, authenticated: true });
    await f.send("/session", { method: "DELETE" });
    assert.equal((await (await f.send("/session")).json()).authenticated, false);
    await f.login(); time += 11000;
    assert.equal((await (await f.send("/session")).json()).authenticated, false);
    assert.equal(f.calls.length, 0);
  } finally { await f.close(); }
});

test("HTTPS behind an explicitly trusted loopback proxy marks the cookie Secure", async () => {
  const f = await fixture(undefined, { trustedProxy: true });
  try {
    const response = await f.send("/session", { method: "POST", headers: {
      origin: f.base.replace("http:", "https:"), "x-forwarded-proto": "https", "content-type": "application/json",
    }, body: JSON.stringify({ accessCode: OPERATOR }) });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("set-cookie"), /; Secure$/);
  } finally { await f.close(); }
});

test("bounded login rate limit and missing-Origin CSRF reject before upstream", async () => {
  const f = await fixture();
  try {
    let result;
    for (let i = 0; i < 7; i++) result = await f.send("/session", { method: "POST", headers: { "content-type": "application/json" }, body: '{"accessCode":"bad"}' });
    assert.equal(result.status, 429);
    assert.equal((await result.json()).code, "rate_limited");
    const missing = await fetch(f.base + PREFIX + "/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ accessCode: OPERATOR }) });
    assert.equal(missing.status, 403);
    assert.equal(f.calls.length, 0);
  } finally { await f.close(); }
});

test("public download receipt forwards a bounded ZIP checksum for the exact archive", async t => {
  const path = `/api/navigation/replays/${SNAPSHOT.roomCode}/${FEATURE}/downloaded`;
  const sha256 = "a".repeat(64);
  const f = await fixture((req, res) => {
    if (req.url.endsWith('/downloaded')) return res.writeHead(204).end();
    write(res, 500, { code: "unexpected_end" });
  }, { navigationStartsPerMinute: 1 });
  t.after(() => f.close());
  const send = (body, origin = f.base, url = path) => fetch(f.base + url, {
    method: "POST", headers: { origin, "content-type": "application/json", "idempotency-key": "client-value", authorization: "Bearer client-value" },
    body: JSON.stringify(body),
  });

  assert.equal((await send({ sha256 }, "https://unrelated.invalid")).status, 403);
  assert.equal((await fetch(f.base + path)).status, 405);
  assert.equal((await send({ sha256: "A".repeat(64) })).status, 400);
  assert.equal((await send({ sha256, unrelated: "z".repeat(256) })).status, 400);
  assert.equal((await send({ sha256 }, f.base, path.replace(FEATURE, "invalid"))).status, 400);
  assert.equal(f.calls.length, 0);

  const accepted = await send({ sha256 });
  assert.equal(accepted.status, 204);
  assert.equal(await accepted.text(), "");
  assert.equal(accepted.headers.get("cache-control"), "no-store");
  assert.equal((await send({ sha256 })).status, 429);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].method, "POST");
  assert.equal(f.calls[0].path, `/api/v1/replays/${SNAPSHOT.roomCode}/${FEATURE}/downloaded`);
  assert.deepEqual(JSON.parse(f.calls[0].body), { sha256 });
  assert.equal(f.calls[0].headers.authorization, `Bearer ${API_KEY}`);
  assert.equal(f.calls[0].headers["idempotency-key"], undefined);
});

test("navigation storage shares bounded read-only estimates and drops collector-private fields", async t => {
  let time = 10000;
  const raw = { availableBytes: 25000000000, floorBytes: 16106127360, reservedBytes: 0,
    recordingBytes: 220000000, bytesPerCaptureEstimate: 80000000, sampleCount: 4,
    estimatedCapturesRemaining: 111, canStart: true, privateDataDirectory: "/private/recordings" };
  const f = await fixture((req, res) => write(res, 200, raw), { now: () => time });
  t.after(() => f.close());
  const get = () => fetch(f.base + "/api/navigation/storage");
  const responses = await Promise.all([get(), get(), get()]);
  for (const response of responses) {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), { availableBytes: 25000000000, reserveBytes: 16106127360,
      recordingBytes: 220000000, averageCaptureBytes: 80000000, sampleSize: 4,
      estimatedRemainingCaptures: 111, canStart: true, retention: { maxPerHost: 2, maxAgeDays: 7 } });
  }
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].method, "GET");
  assert.equal(f.calls[0].path, "/api/v1/storage");
  assert.equal(f.calls[0].headers.authorization, `Bearer ${API_KEY}`);
  assert.equal((await fetch(f.base + "/api/navigation/storage", { method: "POST" })).status, 405);
  raw.retention = { maxPerHost: 10, maxAgeDays: 7, privatePath: "/private" };
  time += 15000;
  assert.deepEqual((await (await get()).json()).retention, { maxPerHost: 10, maxAgeDays: 7 });
  raw.sampleCount = -1;
  time += 15000;
  const invalid = await get();
  assert.equal(invalid.status, 503);
  assert.equal((await invalid.json()).code, "capture_storage_unavailable");
  assert.equal(f.calls.length, 3);
  assert.equal((await get()).status, 503);
  assert.equal(f.calls.length, 3);
});

test("authenticated start preserves idempotency and uses only server-side authorization", async () => {
  const seen = new Map();
  const f = await fixture((req, res, call) => {
    seen.set(req.headers["idempotency-key"], call.body);
    write(res, 202, { ...SNAPSHOT, status: "connecting", privateTicket: "do-not-forward", errors: [API_KEY], warnings: [OPERATOR] });
  });
  try {
    assert.equal((await f.send("/captures", { method: "POST" })).status, 401);
    await f.login();
    const post = () => f.send("/captures", { method: "POST", headers: { "content-type": "application/json", "idempotency-key": "test-job-id-00000001", authorization: "Bearer browser-key" }, body: '{"roomCode":" drxptjab "}' });
    const a = await post(), b = await post();
    assert.equal(a.status, 202); assert.equal(b.status, 202);
    const text = await a.text();
    assert.ok(!text.includes(API_KEY) && !text.includes(OPERATOR) && !text.includes("do-not-forward"));
    assert.equal(JSON.parse(text).featureCode, FEATURE);
    assert.equal(JSON.parse(text).endReason, "");
    assert.equal(seen.size, 1);
    assert.equal(f.calls[0].headers.authorization, `Bearer ${API_KEY}`);
    assert.equal(f.calls[0].headers.cookie, undefined);
    assert.equal(f.calls[0].path, "/api/v1/captures");
    assert.equal(f.calls[0].body, '{"roomCode":"DRXPTJAB"}');
  } finally { await f.close(); }
});

test("status/stop use strict paths and mutations reject cross-origin requests", async () => {
  const f = await fixture();
  try {
    await f.login();
    assert.equal((await f.send(`/captures/DRXPTJAB/${FEATURE}`)).status, 200);
    assert.equal((await f.send(`/captures/DRXPTJAB/${FEATURE}/stop`, { method: "POST" })).status, 200);
    assert.equal(f.calls[1].method, "POST");
    assert.equal(f.calls[1].body, "");
    const before = f.calls.length;
    for (const [path, init, status] of [
      [`/captures/DRXPTJAB/${FEATURE}/stop`, { method: "POST", headers: { origin: "https://attacker.invalid" } }, 403],
      ["/captures", { method: "POST", headers: { "content-type": "application/json", "idempotency-key": "test-job-id-00000001" }, body: '{"roomCode":"DRXPTJAB","target":"https://evil"}' }, 400],
      ["/captures", { method: "POST", headers: { "content-type": "application/json" }, body: '{"roomCode":"DRXPTJAB"}' }, 400],
      [`/captures/DRXPTJAB/${FEATURE}?ticket=secret`, {}, 400],
      ["/captures/%44RXPTJ/0123456789ABCDEF0123", {}, 400],
      [`/captures/DRXPTJAB/${FEATURE}/stop`, { method: "POST", body: "ignored-not-allowed" }, 400],
      [`/replays/DRXPTJAB/${FEATURE}/file`, { headers: { range: "bytes=0-1,2-3" } }, 400],
    ]) assert.equal((await f.send(path, init)).status, status, path);
    assert.equal(f.calls.length, before);
  } finally { await f.close(); }
});

test("binary download streams ranges and never forwards upstream cookies or disposition", async () => {
  const bytes = Buffer.from([0, 1, 128, 255, 60, 13]);
  const f = await fixture((req, res) => {
    const partial = Boolean(req.headers.range);
    const data = partial ? bytes.subarray(1, 4) : bytes;
    res.writeHead(partial ? 206 : 200, { "content-type": "application/octet-stream", "content-length": data.length,
      ...(partial ? { "content-range": "bytes 1-3/6" } : {}), "set-cookie": `secret=${API_KEY}`,
      "content-disposition": `inline; filename="${API_KEY}"` }); res.end(data);
  });
  try {
    await f.login();
    const full = await f.send(`/replays/DRXPTJAB/${FEATURE}/file`);
    assert.deepEqual(Buffer.from(await full.arrayBuffer()), bytes);
    assert.equal(full.headers.get("set-cookie"), null);
    assert.equal(full.headers.get("content-disposition"), `attachment; filename="DRXPTJAB-${FEATURE}.peaknet"`);
    const partial = await f.send(`/replays/DRXPTJAB/${FEATURE}/file`, { headers: { range: "bytes=1-3" } });
    assert.equal(partial.status, 206); assert.equal(partial.headers.get("content-range"), "bytes 1-3/6");
    assert.deepEqual(Buffer.from(await partial.arrayBuffer()), bytes.subarray(1, 4));
    assert.equal(f.calls[1].headers.range, "bytes=1-3");
  } finally { await f.close(); }
});

test("upstream failures, unknown fields and redirects cannot reveal credentials", async () => {
  let mode = "error";
  const f = await fixture((req, res) => {
    if (mode === "redirect") { res.writeHead(302, { location: "https://example.com/" }); res.end(); }
    else if (mode === "auth") write(res, 401, { message: API_KEY });
    else if (mode === "oversize") write(res, 200, { ...SNAPSHOT, secret: API_KEY.repeat(2000) });
    else if (mode === "mismatch") write(res, 200, { ...SNAPSHOT, roomCode: "DSVEHQAB" });
    else write(res, 409, { code: "capture_worker_busy", message: API_KEY, secret: OPERATOR });
  });
  try {
    await f.login();
    for (const [current, status, code] of [["error", 409, "capture_worker_busy"], ["auth", 502, "collector_auth_failed"],
      ["redirect", 502, "collector_unavailable"], ["oversize", 502, "upstream_invalid_response"], ["mismatch", 502, "upstream_invalid_response"]]) {
      mode = current;
      const response = await f.send(`/captures/DRXPTJAB/${FEATURE}`);
      assert.equal(response.status, status, current);
      const text = await response.text(); assert.equal(JSON.parse(text).code, code);
      assert.ok(!text.includes(API_KEY) && !text.includes(OPERATOR));
    }
  } finally { await f.close(); }
});

test("upstream timeout closes request and responds with a fixed safe code", async () => {
  let closed = false;
  const f = await fixture((req, res) => res.once("close", () => { closed = true; }), { requestTimeoutMs: 40 });
  try {
    await f.login();
    const response = await f.send(`/captures/DRXPTJAB/${FEATURE}`);
    assert.equal(response.status, 504); assert.equal((await response.json()).code, "upstream_timeout");
    await new Promise(resolve => setTimeout(resolve, 30)); assert.equal(closed, true);
  } finally { await f.close(); }
});

test("disconnecting a download client cancels the upstream stream", async () => {
  let upstreamClosed;
  const ended = new Promise(resolve => { upstreamClosed = resolve; });
  const f = await fixture((req, res) => {
    res.writeHead(200, { "content-type": "application/octet-stream" });
    res.write(Buffer.alloc(1024));
    const interval = setInterval(() => res.write(Buffer.alloc(1024)), 10);
    res.once("close", () => { clearInterval(interval); upstreamClosed(); });
  });
  try {
    await f.login();
    await new Promise((resolve, reject) => {
      const client = request(f.base + PREFIX + `/replays/DRXPTJAB/${FEATURE}/file`, { headers: { cookie: f.cookie() } }, response => {
        response.once("data", () => { response.destroy(); client.destroy(); resolve(); });
      }); client.on("error", error => { if (error.code !== "ECONNRESET") reject(error); }); client.end();
    });
    await Promise.race([ended, new Promise((_, reject) => setTimeout(() => reject(new Error("upstream not cancelled")), 1000))]);
  } finally { await f.close(); }
});

test("capture list separates active and archived history and only exposes public fields", async () => {
  const f = await fixture((req, res) => write(res, 200, { active: SNAPSHOT, history: [{ ...SNAPSHOT,
    status: "completed", completedUtc: "2026-10-29T00:00:00Z", hostKey: "steam:sha256-123", hostName: "房主",
    archiveAvailable: true, zipBytes: 1024, expiresUtc: "2026-11-05T00:00:00Z", privateTicket: API_KEY }],
    hasMore: false, privateToken: OPERATOR }));
  try {
    assert.equal((await f.send("/captures")).status, 401); assert.equal(f.calls.length, 0);
    await f.login(); const response = await f.send("/captures"); assert.equal(response.status, 200);
    const value = await response.json(); assert.equal(value.active.status, "recording");
    assert.deepEqual(value.retention, { maxPerHost: 2, maxAgeDays: 7 });
    assert.equal(value.history[0].hostName, "房主"); assert.equal(value.history[0].archiveAvailable, true);
    assert.equal(value.history[0].zipBytes, 1024); assert.equal(value.history[0].privateTicket, undefined);
    assert.equal(value.privateToken, undefined); assert.equal(f.calls[0].path, "/api/v1/captures");
  } finally { await f.close(); }
});

test("live DTO strips raw identities and packets and feeds existing map trace callbacks", async () => {
  const f = await fixture((req, res) => write(res, 200, { capture: SNAPSHOT, live: { ...LIVE,
    rawPacket: API_KEY, auth: OPERATOR, records: LIVE.records.map(row => ({ ...row, ticket: API_KEY })) } }));
  try {
    assert.equal((await f.send(`/captures/DRXPTJAB/${FEATURE}/live`)).status, 401);
    await f.login(); const response = await f.send(`/captures/DRXPTJAB/${FEATURE}/live`); assert.equal(response.status, 200);
    const value = await response.json(), serialized = JSON.stringify(value);
    for (const privateValue of [API_KEY, OPERATOR, "private-user-id", "Collector"]) assert.ok(!serialized.includes(privateValue));
    assert.equal(value.live.manifest.mapSlot, 84); assert.equal(value.live.manifest.gameBuildId, "26155610");
    assert.equal(value.live.manifest.projectionVersion, 1); assert.equal(value.live.manifest.segmentResolution, "unassigned");
    assert.deepEqual(value.live.manifest.participants, [{ playerId: "p1", nickname: "房主" }]);
    let trace;
    const client = new PacketWatchClient({ captureId: `DRXPTJAB.${FEATURE}`, onSnapshot: snapshot => {
      trace = createLiveTrace(snapshot.manifest);
      for (const entry of snapshot.snapshot.records) appendLiveRecord(trace, entry.record);
    } });
    client.consume(value); client.stop();
    assert.equal(trace.sampleCount, 1); assert.deepEqual(trace.bounds, { min: [1, 2, 3], max: [1, 2, 3] });
    assert.equal(trace.participants[0].nickname, "房主");
  } finally { await f.close(); }
});

test("unknown build and Airport never invent a level map manifest", async () => {
  let live = LIVE;
  const f = await fixture((req, res) => write(res, 200, { capture: SNAPSHOT, live }));
  try {
    await f.login();
    for (const patch of [{ sceneName: "Airport" }, { gameBuildId: null, projectionVersion: null }, { positionProjectionSupported: false }]) {
      live = { ...LIVE, ...patch };
      const response = await f.send(`/captures/DRXPTJAB/${FEATURE}/live`);
      assert.equal(response.status, 200); assert.equal((await response.json()).live.manifest, null);
    }
    live = null; assert.equal((await (await f.send(`/captures/DRXPTJAB/${FEATURE}/live`)).json()).live, null);
  } finally { await f.close(); }
});

for (const [gameBuildId, gameVersion] of [["26542162", "3.1.0"], ["27441198", "3.2.0"]])
test("audited Airport poses reach the player channel without a climbing map " + gameVersion, async () => {
  let live = { ...LIVE, sceneName: "Airport", gameBuildId, gameVersion,
    positionAuthority: "photon-character-hip", delivery: "snapshot", lastMotionSequence: 1,
    motion: [["p1", null, [[1, 233, 1.1, 2, 3, 60]]]] };
  const f = await fixture((req, res) => write(res, 200, { capture: SNAPSHOT, live }));
  try {
    const updates = [], snapshots = [];
    const client = new PacketWatchClient({ captureId: `DRXPTJAB.${FEATURE}`,
      onAirport: value => updates.push(value), onSnapshot: value => snapshots.push(value) });
    const poll = async () => (await fetch(f.base + client.endpoint())).json();
    const value = await poll();
    assert.equal(value.live.manifest, null);
    assert.equal(value.live.gameVersion, gameVersion);
    assert.deepEqual(value.live.airportParticipants, [{ playerId: "p1", nickname: "房主" }]);
    client.consume(value);
    assert.equal(snapshots[0].manifest, null);
    assert.equal(snapshots[0].airportModelAvailable, true);
    assert.deepEqual(updates[0].records.find(row => row.type === "sample").pos, [1, 2, 3]);
    assert.deepEqual(updates[0].samples.map(s => s.t), [.233]);
    assert.equal(updates[0].participants.length, 1);
    assert.ok(!JSON.stringify(updates).includes("private-user-id"));
    live = { ...live, delivery: "delta", baseSequence: 10, baseMotionSequence: 1, lastMotionSequence: 3,
      records: [], motion: [["p1", null, [[2, 266, 1.2, 2, 3, 60], [3, 299, 1.3, 2, 3, 60]]]] };
    client.consume(await poll());
    assert.equal(updates.at(-1).reset, false);
    assert.deepEqual(updates.at(-1).records, []);
    assert.deepEqual(updates.at(-1).samples.map(s => [s.t, s.pos[0]]), [[.266, 1.2], [.299, 1.3]]);
    live = { ...live, baseMotionSequence: 3, motion: [], positionAuthority: "unknown" };
    const unknown = await poll();
    assert.equal(unknown.live.airportParticipants, undefined);
    live = { ...live, positionAuthority: "photon-character-hip", gameVersion: gameVersion === "3.1.0" ? "3.2.0" : "3.1.0" };
    assert.equal((await poll()).live.airportParticipants, undefined);
    client.consume(unknown);
    assert.deepEqual(updates.at(-1).participants, []);
    assert.equal(updates.at(-1).reset, true);
    client.stop();
  } finally { await f.close(); }
});

test("3.2 Airport preserves observed portraits on entry and change, excluding private data and unaudited scenes", async () => {
  const appearance = { skinIndex: 2, eyesIndex: 5, mouthIndex: 7, accessoryIndex: 3, outfitIndex: 2, hatIndex: 1 };
  const portrait = (playerId, sequence, hatIndex) => ({ sequence, sceneEpoch: 2, t: sequence * 21,
    type: "appearance", playerId, appearance: { ...appearance, hatIndex, steamId: "private-steam-id" } });
  let live = { ...LIVE, sceneName: "Airport", gameBuildId: "27441198", gameVersion: "3.2.0",
    positionAuthority: "photon-character-hip", delivery: "snapshot", lastMotionSequence: 0, motion: [],
    appearanceBaselines: [portrait("p1", 1, 1), portrait("p2", 2, 2), portrait("p3", 3, 3)] };
  const f = await fixture((req, res) => write(res, 200, { capture: SNAPSHOT, live }));
  try {
    let players = new Map();
    const client = new PacketWatchClient({ captureId: `DRXPTJAB.${FEATURE}`,
      onAirport: update => { players = mergeAirportPlayers(players, update); } });
    const poll = async () => (await fetch(f.base + client.endpoint())).json();
    const entry = await poll();
    assert.deepEqual(entry.live.appearanceBaselines, [{ type: "appearance", playerId: "p1", t: 21,
      appearance: { ...appearance, ready: true, source: "photon-persistent-cosmetics" } }]);
    client.consume(entry);
    assert.equal(players.get("p1").appearance.hatIndex, 1);
    live = { ...live, delivery: "delta", baseSequence: 10, lastSequence: 12, baseMotionSequence: 0,
      records: [portrait("p1", 11, 5), portrait("p2", 12, 4)] };
    const delta = await poll();
    assert.equal(delta.live.appearanceBaselines, undefined);
    assert.deepEqual(delta.live.records.map(e => e.sequence), [11]);
    assert.ok(!JSON.stringify([entry, delta]).includes("private-steam-id"));
    client.consume(delta);
    assert.equal(players.get("p1").appearance.hatIndex, 5);
    assert.equal(players.size, 1);
    for (const overrides of [{ positionAuthority: "unknown" }, { sceneName: "MainMenu" }, { gameVersion: "3.1.0" }]) {
      const original = live;
      live = { ...live, baseSequence: 12, lastSequence: 13, records: [portrait("p1", 13, 6)], ...overrides };
      const denied = await poll();
      assert.equal(denied.live.airportParticipants, undefined);
      assert.deepEqual(denied.live.records, []);
      live = original;
    }
    client.stop();
  } finally { await f.close(); }
});

test("observed condor actions pass once per observation, preserve short attacks and never expose private or foreign targets", async t => {
  const attack = { id: 1, t: 100, objectId: "condor:755", playerId: "p1", activity: "swooping", pos: null };
  let live = { ...LIVE, gameBuildId: "26542162", gameVersion: "3.1.0", positionAuthority: "photon-character-hip",
    condorActions: [{ ...attack, internal: API_KEY }] };
  const f = await fixture((req, res) => write(res, 200, { capture: SNAPSHOT, live }));
  t.after(() => f.close());
  await f.login();
  const read = async () => (await (await f.send(`/captures/DRXPTJAB/${FEATURE}/live`)).json());
  const snapshots = [], updates = [];
  const client = new PacketWatchClient({ captureId: `DRXPTJAB.${FEATURE}`, onSnapshot: s => snapshots.push(s),
    onWorld: u => updates.push(u.record) });
  const first = await read();
  assert.deepEqual(first.live.condorActions, [attack]);
  client.consume(first);
  const event = snapshots[0].snapshot.records.at(-1).record;
  assert.equal(event.scope, "condor_target");
  assert.equal(event.upserts[0].targetPlayerId, "p1"); assert.equal(event.upserts[0].pos, null);
  live.condorActions.push({ ...attack, id: 2, t: 110, activity: "carrying" }, { ...attack, id: 3, t: 150, activity: "ended" });
  client.consume(await read()); client.consume(await read());
  assert.deepEqual(updates.map(u => [u.t, u.upserts[0]?.activity, u.removed]), [[110, "carrying", []], [150, undefined, ["condor:755"]]]);
  live.condorActions = [{ ...attack, playerId: "p2" }]; assert.equal((await read()).live.condorActions, undefined);
  live.condorActions = [attack]; live.gameBuildId = "unknown"; assert.equal((await read()).live.condorActions, undefined);
});

test("tongue starts and releases survive shared polls with eagle actions and keep private fields off the wire", async t => {
  const frog = { id: 1, t: 100, objectId: "frog:18", playerId: "p1", activity: "tongue" };
  const eagle = { id: 1, t: 90, objectId: "condor:775", playerId: "p1", activity: "swooping", pos: null };
  let live = { ...LIVE, gameBuildId: "26542162", gameVersion: "3.1.0", positionAuthority: "photon-character-hip",
    frogActions: [{ ...frog, privateField: API_KEY, pos: [99, 99, 99] }], condorActions: [eagle] };
  const f = await fixture((req, res) => write(res, 200, { capture: SNAPSHOT, live }));
  t.after(() => f.close());
  await f.login();
  const read = async () => (await (await f.send(`/captures/DRXPTJAB/${FEATURE}/live`)).json());
  const snapshots = [], updates = [];
  const client = new PacketWatchClient({ captureId: `DRXPTJAB.${FEATURE}`, onSnapshot: s => snapshots.push(s),
    onWorld: u => updates.push(u.record) });
  const first = await read();
  assert.deepEqual(first.live.frogActions, [frog]);
  client.consume(first); client.consume(first);
  assert.equal(updates.length, 0);
  const tongue = snapshots[0].snapshot.records.map(r => r.record).find(r => r.scope === "frog_target").upserts[0];
  assert.deepEqual([tongue.objectId, tongue.actionTime, tongue.targetPlayerId, tongue.pos], ["tongue:frog:18", 100, "p1", null]);
  live.frogActions.push({ ...frog, id: 2, t: 125, activity: "ended" });
  live.condorActions.push({ ...eagle, id: 2, t: 120, activity: "carrying" });
  client.consume(await read()); client.consume(await read());
  assert.equal(updates.length, 2);
  assert.equal(updates.find(r => r.scope === "condor_target").upserts[0].actionTime, 120);
  assert.deepEqual(updates.find(r => r.scope === "frog_target").removed, ["tongue:frog:18"]);
  for (const patch of [{ playerId: "p9" }, { objectId: "condor:18" }, { activity: "grounded" }, { t: 99000 }]) {
    live.frogActions = [{ ...frog, ...patch }];
    const invalid = await read();
    assert.equal(invalid.live.frogActions, undefined);
    assert.equal(invalid.live.condorActions.length, 2);
  }
  live = { ...live, sceneEpoch: 3, records: live.records.map(r => ({ ...r, sceneEpoch: 3 })), frogActions: [frog], condorActions: [] };
  client.consume(await read());
  assert.equal(snapshots.at(-1).snapshot.records.filter(r => r.record.scope === "frog_target").length, 1);
  client.stop();
});

test("observed frogs require a fresh ground orientation and stale or held frogs clear only the frog layer", async t => {
  const frog = { objectId: "frog:15", pos: [2, 4, 8], rotation: [0, 0, 0, 1], positionTime: 11500 };
  let live = { ...LIVE, gameBuildId: "26542162", gameVersion: "3.1.0", positionAuthority: "photon-character-hip",
    frogs: [{ ...frog, privateField: API_KEY }] };
  const f = await fixture((req, res) => write(res, 200, { capture: SNAPSHOT, live }));
  t.after(() => f.close());
  await f.login();
  const read = async () => (await (await f.send(`/captures/DRXPTJAB/${FEATURE}/live`)).json());
  const snapshots = [], updates = [];
  const client = new PacketWatchClient({ captureId: `DRXPTJAB.${FEATURE}`, onSnapshot: s => snapshots.push(s),
    onWorld: u => updates.push(u.record) });
  const first = await read();
  assert.deepEqual(first.live.frogs, [frog]); client.consume(first); client.consume(first);
  assert.deepEqual(updates, []);
  const initial = snapshots[0].snapshot.records.at(-1).record;
  assert.equal(initial.scope, "frog");
  assert.deepEqual(initial.objects[0].rot, frog.rotation);
  live.lastPacketSeconds = 14; client.consume(await read());
  assert.equal(updates.length, 1); assert.equal(updates[0].scope, "frog"); assert.deepEqual(updates[0].objects, []);
  live.frogs = [{ ...frog, rotation: [0, 0, 0, 0] }]; assert.equal((await read()).live.frogs, undefined);
});

test("observed zombies expose only verified entity state and reach the world snapshot channel", async () => {
  const zombie = { objectId: "z10125", kind: "zombie", prefabName: "MushroomZombie", source: "photon-observed-zombie",
    pos: [84.22, 265.71, 352.87], positionTime: 11500, positionSource: "photon-character-hip",
    spawnTime: 11000, activity: "sleeping", state: "sleeping", stateTime: 11000,
    stateEvidence: "native-initial-state", warningRadius: 20, privateToken: API_KEY };
  let live = { ...LIVE, gameBuildId: "26542162", gameVersion: "3.1.0", zombieProjectionVersion: 1, zombies: [zombie] };
  const f = await fixture((req, res) => write(res, 200, { capture: SNAPSHOT, live }));
  try {
    await f.login();
    const read = async () => (await (await f.send(`/captures/DRXPTJAB/${FEATURE}/live`)).json());
    const value = await read();
    assert.equal(value.live.zombieProjectionVersion, 1);
    assert.equal(value.live.zombies[0].stateEvidence, "native-initial-state");
    assert.ok(!JSON.stringify(value).includes(API_KEY));
    const frames = [], client = new PacketWatchClient({ captureId: `DRXPTJAB.${FEATURE}`, onWorld: frame => frames.push(frame) });
    client.consume(value);
    assert.equal(frames[0].record.objects[0].state, "sleeping");
    assert.equal(frames[0].record.complete, true); assert.equal(frames[0].record.t, 12000);
    client.consume(value); assert.equal(frames.length, 1, "unchanged world is not appended twice");
    live = { ...live, zombies: [{ ...zombie, state: "active", activity: "chasing", stateEvidence: "photon-rpc" }] };
    client.consume(await read()); assert.equal(frames.at(-1).record.objects[0].state, "active");
    const active = { ...live.zombies[0], targetPlayerId: "p1", targetObservedAtMs: 11800, fallEligibleAtMs: 130950 };
    const roster = [{ ...LIVE.players[0], actorNumber: 1, connected: true }, LIVE.players[1]];
    live = { ...live, players: roster, zombies: [active] };
    client.consume(await read());
    assert.equal(frames.at(-1).record.objects[0].targetPlayerId, "p1");
    assert.equal(frames.at(-1).record.objects[0].targetObservedAtMs, 11800);
    assert.equal(frames.at(-1).record.objects[0].fallEligibleAtMs, 130950);
    for (const badDeadline of [-1, "130950", 131100, null]) {
      live.zombies = [{ ...active, fallEligibleAtMs: badDeadline }];
      const [entity] = (await read()).live.zombies;
      assert.equal(entity.fallEligibleAtMs, null);
      assert.equal(entity.targetPlayerId, "p1");
    }
    for (const patch of [{targetPlayerId: "p2"}, {targetPlayerId: "p9"}, {targetObservedAtMs: 10500},
      {targetObservedAtMs: 12500}, {targetPlayerId: null}, {state: "sleeping"}, {state: "dead"}]) {
      live.zombies = [{ ...active, ...patch }];
      const [entity] = (await read()).live.zombies;
      assert.equal(entity.targetPlayerId, undefined);
      assert.equal(entity.targetObservedAtMs, undefined);
    }
    live = { ...live, zombies: [active], players: [{...roster[0], connected: false}, roster[1]] };
    client.consume(await read());
    assert.equal(frames.at(-1).record.objects[0].targetPlayerId, undefined);
    live = { ...live, zombies: [] };
    client.consume(await read()); assert.deepEqual(frames.at(-1).record.objects, [], "confirmed destroy removes old positions");
    for (const patch of [{ gameBuildId: "99999" }, { zombieProjectionVersion: 2 }, { zombies: [{ ...zombie, pos: [null, 0, 0] }] }]) {
      live = { ...LIVE, gameBuildId: "26542162", gameVersion: "3.1.0", zombieProjectionVersion: 1, zombies: [zombie], ...patch };
      assert.equal((await read()).live.zombies, undefined);
    }
    client.stop();
  } finally { await f.close(); }
});

test("navigation exposes only validated choices for players and preserves reset and window baselines", async () => {
  const observed = { skinIndex: 2, eyesIndex: 5, mouthIndex: 7, accessoryIndex: 3, outfitIndex: 2, hatIndex: 1, steamId: API_KEY };
  const publicChoice = { skinIndex: 2, eyesIndex: 5, mouthIndex: 7, accessoryIndex: 3,
    outfitIndex: 2, hatIndex: 1, ready: true, source: "photon-persistent-cosmetics" };
  const record = (sequence, playerId, appearance) => ({ sequence, sceneEpoch: 2, type: "appearance", t: sequence * 100, playerId, appearance });
  let live = { ...LIVE, gameVersion: "3.1.0", gameBuildId: "26542162", lastSequence: 15,
    players: [...LIVE.players.map(player => ({ ...player, appearance: observed, appearanceTime: 240 })),
      { playerId: "p3", name: "Retained teammate", appearance: observed, appearanceTime: 340 },
      { playerId: "p4", name: "Invalid cosmetic", appearance: { ...observed, eyesIndex: -1 }, appearanceTime: 100 }],
    appearanceBaselines: [{ ...record(1, "p1", observed), t: 40 },
      { ...record(1, "p4", observed), sceneEpoch: 1 }, record(2, "p2", observed)],
    records: [...LIVE.records, record(11, "p1", observed), record(12, "p2", observed),
      record(13, "p4", { ...observed, eyesIndex: 256 }), record(14, "p1", null), record(15, "p99", observed)] };
  const f = await fixture((req, res) => write(res, 200, { capture: SNAPSHOT, live }));
  try {
    await f.login();
    const response = await f.send(`/captures/DRXPTJAB/${FEATURE}/live`);
    assert.equal(response.status, 200);
    const value = await response.json();
    assert.deepEqual(value.live.records.map(entry => entry.sequence), [9, 10, 11, 14]);
    assert.deepEqual(value.live.records[2].record.appearance, publicChoice);
    assert.deepEqual(value.live.records[3].record, { type: "appearance", playerId: "p1", t: 1400, appearance: null, appearanceReady: false });
    assert.deepEqual(value.live.appearanceBaselines, [
      { type: "appearance", playerId: "p1", t: 40, appearance: publicChoice },
      { type: "appearance", playerId: "p3", t: 340, appearance: publicChoice },
    ]);
    assert.ok(!JSON.stringify(value).includes(API_KEY));
    live = { ...live, gameBuildId: "99999" };
    const unknown = await (await f.send(`/captures/DRXPTJAB/${FEATURE}/live`)).json();
    assert.equal(unknown.live.appearanceBaselines, undefined);
    assert.deepEqual(unknown.live.records.map(entry => entry.sequence), [9, 10]);
  } finally { await f.close(); }
});

test("latest movement is public only for a bound player, same scene and a recent matching sample", async () => {
  const actor = { ...LIVE.players[0], actorNumber: 1, viewId: 1001, connected: true, isInactive: false, flags: 64, updatedSeconds: .27 };
  const base = { ...LIVE, gameBuildId: "26542162", gameVersion: "3.1.0", positionAuthority: "photon-character-hip",
    navigationProjectionVersion: 3, activeSegment: 1, lastPacketSeconds: .29, players: [actor],
    records: [{ ...LIVE.records[1], activeSegment: 1 }] };
  let live = base;
  const f = await fixture((_req, res) => write(res, 200, { capture: SNAPSHOT, live }));
  const readLive = async () => (await (await f.send(`/captures/DRXPTJAB/${FEATURE}/live`)).json()).live;
  try {
    await f.login();
    const dto = await readLive();
    assert.deepEqual(dto.movements, [{ playerId: "p1", t: 270, activeSegment: 1, movement: "climbing" }]);
    assert.equal(dto.records[0].record.movement, undefined);
    for (const patch of [{ activeSegment: 2 }, { gameBuildId: "26155610" }, { navigationProjectionVersion: 2 },
      { lastPacketSeconds: .26 }, { lastPacketSeconds: 5 }, { positionAuthority: "unknown" },
      ...[{ connected: false }, { viewId: null }, { actorNumber: 2 }, { isCollector: true }, { flags: 256 },
        { updatedSeconds: .19 }, { updatedSeconds: .302 }].map(overrides => ({ players: [{ ...actor, ...overrides }] }))]) {
      live = { ...base, ...patch };
      assert.equal((await readLive()).movements, undefined);
    }
  } finally { await f.close(); }
});

test("verified v4 samples expose historical stamina, held prefab, movement and complete observed conditions", async () => {
  const hud = { stamina01: 0, extraStamina01: .25, motionFlags: 66, heldItemPrefab: "Airplane Food",
    statusLevels: [0, .2, 0, 0, 0, 0, 0, .1, .2, 0, 0, 0, 0, 0, 0],
    afflictionTypeIds: [15, 20], petrifyAmount: 35, hidden: API_KEY };
  const base = { ...LIVE, gameBuildId: "26542162", gameVersion: "3.1.0", positionAuthority: "photon-character-hip",
    navigationProjectionVersion: 4, players: [{ ...LIVE.players[0], actorNumber: 1 }],
    records: [{ ...LIVE.records[1], activeSegment: 1, playerHud: hud }] };
  let live = base;
  const f = await fixture((_req, res) => write(res, 200, { capture: SNAPSHOT, live }));
  const read = async () => (await (await f.send(`/captures/DRXPTJAB/${FEATURE}/live`)).json()).live;
  try {
    await f.login();
    const dto = await read(), record = dto.records[0].record;
    assert.equal(record.movement, "rope"); assert.equal(record.stamina01, 0); assert.equal(record.extraStamina01, .25);
    assert.deepEqual(record.item, { prefabName: "Airplane Food" }); assert.deepEqual(record.conditions, ["Hunger", "Weight", "Hot"]);
    assert.ok(!JSON.stringify(dto).includes(API_KEY));
    const trace = createLiveTrace(dto.manifest); appendLiveRecord(trace, record);
    const at = t => tracePlayerStateAtTime(trace, "p1", t);
    assert.equal(at(.19).movement, null); assert.equal(at(.21).movement, "rope");
    const observed = at(.21);
    assert.equal(observed.telemetry.item.prefabName, "Airplane Food"); assert.deepEqual(observed.navigationConditions, record.conditions);
    assert.deepEqual(observed.status.values.map(value => value.type), ["Hunger", "Weight", "Hot", "Petrify"]);
    assert.equal(observed.status.maxStamina, .5); assert.equal(observed.status.maxExtraStamina, .65);
    assert.deepEqual(observed.status.effects.map(effect => effect.type), ["ZombieBite", "ClimbingChalk"]);
    assert.equal(at(1.701).movement, null); assert.equal(at(1.701).telemetry, null);
    assert.equal(at(1.701).status, null);
    live = { ...base, gameBuildId: "27441198", gameVersion: "3.2.0" };
    const current = await read();
    assert.equal(current.manifest.gameBuildId, "27441198");
    assert.equal(current.records[0].record.stamina01, 0);
    assert.equal(current.records[0].record.movement, "rope");
    assert.ok(!JSON.stringify(current).includes(API_KEY));
    for (const patch of [{ gameBuildId: "26155610" }, { gameBuildId: "27441198" }, { gameVersion: "3.2.0" },
      { navigationProjectionVersion: 3 }, { positionAuthority: "unknown" },
      { records: [{ ...base.records[0], playerId: "p2" }] }]) {
      live = { ...base, ...patch };
      assert.equal((await read()).records[0].record.navigationPose, undefined);
    }
    live = { ...base, records: [{ ...base.records[0], playerHud: { stamina01: 4, motionFlags: -1, heldItemPrefab: API_KEY, statusLevels: [1], afflictionTypeIds: [26], petrifyAmount: 101 } }] };
    const invalid = (await read()).records[0].record;
    for (const field of ["movement", "conditions", "statusLevels", "item", "stamina01", "afflictionTypeIds", "petrifyAmount"]) assert.equal(invalid[field], undefined);
    live.records[0].playerHud = { heldItemPrefab: "", statusLevels: Array(15).fill(0), afflictionTypeIds: [], petrifyAmount: 0 };
    const empty = (await read()).records[0].record;
    assert.equal(empty.heldItemName, ""); assert.deepEqual(empty.conditions, []);
    assert.deepEqual(empty.afflictionTypeIds, []); assert.equal(empty.petrifyAmount, 0);
  } finally { await f.close(); }
});

test("a full navigation HUD window can exceed the old four MiB envelope", async () => {
  const playerHud = { stamina01: .12345678, extraStamina01: .7654321, motionFlags: 64, heldItemPrefab: "Airplane Food",
    statusLevels: Array(15).fill(.123456789) };
  const sample = { ...LIVE.records[1], pos: [123.456789, 123.456789, 123.456789], playerHud };
  const live = { ...LIVE, gameBuildId: "26542162", gameVersion: "3.1.0", positionAuthority: "photon-character-hip",
    navigationProjectionVersion: 4, lastSequence: 10000, players: [{ ...LIVE.players[0], actorNumber: 1 }],
    records: Array.from({ length: 10000 }, (_, i) => ({ ...sample, sequence: i + 1, t: i * 10 })) };
  assert.ok(Buffer.byteLength(JSON.stringify(live)) > 4 * 1024 * 1024);
  const f = await fixture((_req, res) => write(res, 200, { capture: SNAPSHOT, live }));
  try {
    await f.login();
    const response = await f.send(`/captures/DRXPTJAB/${FEATURE}/live`);
    assert.equal(response.status, 200);
    const value = await response.json();
    assert.equal(value.live.records.length, 10000);
    assert.equal(value.live.records.at(-1).record.movement, "climbing");
  } finally { await f.close(); }
});

test("live projection rejects mixed scene records, invalid coordinates, ordering and oversized buffers", async () => {
  let live;
  const f = await fixture((req, res) => write(res, 200, { capture: SNAPSHOT, live }));
  try {
    await f.login();
    for (const patch of [{ roomCode: "DSVEHQAB" }, { sceneEpoch: -1 }, { lastSequence: 8 },
      { records: [...LIVE.records].reverse() }, { records: Array(10001).fill(LIVE.records[1]) },
      { records: [{ ...LIVE.records[1], sceneEpoch: 1 }] }, { records: [{ ...LIVE.records[1], pos: [null, 2, 3] }] },
      { records: [{ ...LIVE.records[1], playerId: "../private" }] }, { records: [{ ...LIVE.records[1], type: "raw_packet" }] }]) {
      live = { ...LIVE, ...patch };
      const response = await f.send(`/captures/DRXPTJAB/${FEATURE}/live`);
      assert.equal(response.status, 502); assert.equal((await response.json()).code, "upstream_invalid_response");
    }
  } finally { await f.close(); }
});

test("public and operator motion polling forward both cursors and resume with only new rows", async t => {
  const live = { ...LIVE, gameVersion: "3.1.0", gameBuildId: "26542162", positionAuthority: "photon-character-hip" };
  const path = `/captures/DRXPTJAB/${FEATURE}/live`;
  const pose = (seq, t) => [seq, t, 12.125, -3.5, 1.75, 35];
  const snapshot = { delivery: "snapshot", lastMotionSequence: 14,
    motion: [["p1", 0, [pose(9, 12000), pose(14, 12100)]]] };
  const delta = { delivery: "delta", baseSequence: 10, baseMotionSequence: 14, lastMotionSequence: 17, lastSequence: 10,
    records: [], motion: [["p2", 1, [pose(16, 12166)]], ["p1", null, [pose(15, 12133), pose(17, 12200)]]] };
  let projection = { ...live, ...snapshot };
  const f = await fixture((_req, res) => write(res, 200, { capture: SNAPSHOT, live: projection }));
  t.after(() => f.close());
  const read = async (get, query) => {
    const response = await get(path + query);
    assert.equal(response.status, 200);
    return (await response.json()).live;
  };
  assert.equal((await f.send(path + "?motion=1")).status, 401);
  assert.equal(f.calls.length, 0);
  await f.login();
  for (const get of [f.send, url => fetch(f.base + "/api/navigation" + url)]) {
    assert.equal((await read(get, "")).delivery, undefined);
    assert.equal(f.calls.at(-1).path, "/api/v1" + path);
    const first = await read(get, "?motion=1");
    assert.equal(f.calls.at(-1).path, "/api/v1" + path + "?motion=1");
    assert.deepEqual(first.motion, snapshot.motion);
    assert.equal(first.delivery, "snapshot"); assert.deepEqual(first.records.map(r => r.sequence), [9, 10]);

    projection = { ...live, ...delta };
    const continued = await read(get, "?afterMotion=14&after=10&epoch=2&motion=1");
    assert.equal(f.calls.at(-1).path, "/api/v1" + path + "?motion=1&epoch=2&after=10&afterMotion=14");
    assert.deepEqual(continued.records, []); assert.equal(continued.baseSequence, 10);
    assert.equal(continued.baseMotionSequence, 14); assert.equal(continued.lastMotionSequence, 17);
    assert.deepEqual(continued.motion, [delta.motion[1]]);

    projection = { ...live, ...snapshot };
    assert.equal((await read(get, "?motion=1&epoch=1&after=5&afterMotion=1")).delivery, "snapshot");
    projection = live; // Older collectors and sealed runs have no motion envelope.
    assert.equal((await read(get, "?motion=1")).delivery, undefined);
    projection = { ...live, ...snapshot };
  }
});

test("motion cursors and supplemental payloads are bounded and validated before consumption", async t => {
  const pose = [5, 151, 1, 2, 3, 10];
  const base = { ...LIVE, delivery: "delta", baseSequence: 9, baseMotionSequence: 4, lastMotionSequence: 5,
    records: [LIVE.records[1]], motion: [["p1", 0, [pose]]] };
  let live = base;
  const f = await fixture((_req, res) => write(res, 200, { capture: SNAPSHOT, live }));
  t.after(() => f.close());
  const url = f.base + `/api/navigation/captures/DRXPTJAB/${FEATURE}/live`;
  for (const query of ["?motion=2", "?motion=1&extra=x", "?motion=1&after=7", "?motion=1&after=-1&epoch=2&afterMotion=0",
    "?motion=1&epoch=2&after=0&after=3", "?motion=1&epoch=2&after=0&afterMotion=9007199254740992"]) {
    assert.equal((await fetch(url + query)).status, 400);
  }
  assert.equal((await fetch(url.replace("/live", "") + "?motion=1")).status, 400);
  assert.equal(f.calls.length, 0);
  const cursor = "?motion=1&epoch=2&after=9&afterMotion=4";
  for (const patch of [{ sceneEpoch: 1 }, { baseSequence: 8 }, { baseMotionSequence: 3 }, { lastSequence: 8 },
    { records: LIVE.records }, { lastMotionSequence: 6 }, { motion: [["p1", 0, [pose, pose]]] },
    { motion: [["p1", 0, [[5, 100, 1, 2, 3, null]]]] }, { motion: [["p1", -2, [pose]]] },
    { motion: [["p1", 0, [[5, 100, 1, 2, 3, 10, API_KEY]]]] }, { motion: [["p1", 0, [[5, 151, 1e10, 2, 3, 0]]]] },
    { motion: [["p1", 0, Array.from({ length: 129 }, (_, i) => [i + 5, 200 + i, 1, 2, 3, 10])]], lastMotionSequence: 133 }]) {
    live = { ...base, ...patch };
    const response = await fetch(url + cursor);
    assert.equal(response.status, 502); assert.equal((await response.json()).code, "upstream_invalid_response");
  }
  live = base;
  assert.equal((await fetch(url + "?motion=1")).status, 502); // A new viewer must receive a snapshot.
  assert.equal((await fetch(url)).status, 502);
});

test("ZIP download uses sanitized Unicode host name, preserves bytes/range and strips private headers", async () => {
  const bytes = Buffer.from([80, 75, 3, 4, 10, 0]);
  const f = await fixture((req, res) => {
    if (req.url.startsWith("/api/v1/captures/")) return write(res, 200, { ...SNAPSHOT, status: "completed", archiveAvailable: true,
      hostName: "房主/测试", completedUtc: "2026-10-29T00:00:00Z" });
    const partial = Boolean(req.headers.range), data = partial ? bytes.subarray(1, 4) : bytes;
    res.writeHead(partial ? 206 : 200, { "content-type": "application/zip", "content-length": data.length,
      ...(partial ? { "content-range": "bytes 1-3/6" } : {}), "set-cookie": `secret=${API_KEY}`, "content-disposition": `inline; filename=${API_KEY}` });
    res.end(data);
  });
  try {
    assert.equal((await f.send(`/replays/DRXPTJAB/${FEATURE}/archive.zip`)).status, 401);
    await f.login();
    for (const partial of [false, true]) {
      const response = await f.send(`/replays/DRXPTJAB/${FEATURE}/archive.zip`, { headers: partial ? { range: "bytes=1-3" } : {} });
      assert.equal(response.status, partial ? 206 : 200);
      assert.equal(response.headers.get("set-cookie"), null);
      assert.match(response.headers.get("content-disposition"), /filename\*=UTF-8''/);
      assert.ok(decodeURIComponent(response.headers.get("content-disposition")).includes(`房主_测试-DRXPTJAB-${FEATURE}.zip`));
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), partial ? bytes.subarray(1, 4) : bytes);
    }
  } finally { await f.close(); }
});

test("expired and missing archives fail without fetching a ZIP and live errors remain specific", async () => {
  let mode = "expired";
  const f = await fixture((req, res) => {
    if (mode === "live") return write(res, 409, { code: "live_unavailable", secret: API_KEY });
    write(res, 200, { ...SNAPSHOT, status: mode, archiveAvailable: false });
  });
  try {
    await f.login();
    for (mode of ["expired", "recording"]) assert.equal((await f.send(`/replays/DRXPTJAB/${FEATURE}/archive.zip`)).status, 410);
    assert.equal(f.calls.length, 2); assert.ok(f.calls.every(call => call.path.startsWith("/api/v1/captures/")));
    mode = "live"; const response = await f.send(`/captures/DRXPTJAB/${FEATURE}/live`);
    assert.equal(response.status, 409); assert.equal((await response.json()).code, "live_unavailable");
  } finally { await f.close(); }
});

test("multi-gigabyte recording metadata and a late ZIP range pass without buffering the archive", async () => {
  const size = 5 * 1024 ** 3, bytes = Buffer.from([1, 2, 3]);
  const completed = { ...SNAPSHOT, status: "completed", archiveAvailable: true,
    bytes: size + 100, zipBytes: size, completedUtc: "2026-10-29T00:00:00Z" };
  const f = await fixture((req, res) => {
    if (req.url.startsWith("/api/v1/captures/")) return write(res, 200, completed);
    res.writeHead(206, { "content-type": "application/zip", "content-length": bytes.length,
      "content-range": `bytes ${size - 3}-${size - 1}/${size}` });
    res.end(bytes);
  });
  try {
    await f.login();
    const status = await (await f.send(`/captures/DRXPTJAB/${FEATURE}`)).json();
    assert.equal(status.bytes, completed.bytes);
    assert.equal(status.zipBytes, size);
    const response = await f.send(`/replays/DRXPTJAB/${FEATURE}/archive.zip`, {
      headers: { range: `bytes=${size - 3}-` },
    });
    assert.equal(response.status, 206);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  } finally { await f.close(); }
});

test("public navigation starts with a room code and exposes only the exact recording capability", async () => {
  const f = await fixture((req, res) => write(res, req.method === "POST" ? 202 : 200,
    { ...SNAPSHOT, status: req.method === "POST" ? "connecting" : "recording", secret: API_KEY }));
  const nav = (path, init = {}) => fetch(f.base + "/api/navigation" + path, init);
  try {
    assert.deepEqual(await (await nav("/session")).json(), { configured: true, captures: [] });
    const response = await nav("/rooms", { method: "POST", headers: { origin: f.base,
      "content-type": "application/json", "idempotency-key": "guest-start-000000001", cookie: "irrelevant=private-browser-value" },
      body: '{"roomCode":" drxptjab "}' });
    assert.equal(response.status, 202); assert.equal(response.headers.get("set-cookie"), null);
    const value = await response.json(); assert.equal(value.capture.featureCode, FEATURE);
    assert.equal(value.capture.status, "recording"); assert.equal(value.reused, false);
    assert.ok(!JSON.stringify(value).includes(API_KEY));
    assert.equal(f.calls[0].body, '{"roomCode":"DRXPTJAB"}'); assert.equal(f.calls[0].headers.cookie, undefined);
    assert.equal(f.calls[0].headers.authorization, `Bearer ${API_KEY}`);
    assert.equal((await nav(`/captures/DRXPTJAB/${FEATURE}`)).status, 200);
    const before = f.calls.length;
    for (const path of ["/captures", "/rooms/DRXPTJAB", "/captures/DRXPTJAB", `/captures/DRXPTJAB/${FEATURE}/stop`, `/replays/DRXPTJAB/${FEATURE}/file`])
      assert.equal((await nav(path)).status, 404, path);
    assert.equal((await nav(`/captures/DRXPTJAB/${FEATURE}`, { method: "POST" })).status, 405);
    assert.equal(f.calls.length, before);
    assert.equal((await f.send("/captures")).status, 401);
    assert.equal((await f.send(`/captures/DRXPTJAB/${FEATURE}/stop`, { method: "POST" })).status, 401);
  } finally { await f.close(); }
});

test("a map visitor can dismiss only the selected navigation session, including after a room code is reused", async t => {
  const room = SNAPSHOT.roomCode, next = "FEDCBA9876543210FEDC";
  const path = feature => `/captures/${room}/${feature}`;
  const captures = new Map([[FEATURE, "recording"]]);
  const f = await fixture((req, res, call) => {
    assert.equal(req.method, "POST");
    const feature = req.url.split("/")[5];
    assert.equal(req.url, "/api/v1" + path(feature) + "/stop");
    assert.equal(call.headers.authorization, `Bearer ${API_KEY}`);
    assert.equal(call.headers.cookie, undefined);
    assert.equal(call.body, "");
    if (!captures.has(feature)) return write(res, 404, { code: "capture_not_found" });
    if (captures.get(feature) !== "completed") captures.set(feature, "stopping");
    const status = captures.get(feature);
    write(res, status === "completed" ? 200 : 202, { ...SNAPSHOT, featureCode: feature, status, private: API_KEY });
  });
  t.after(() => f.close());
  const leave = async feature => {
    const response = await fetch(f.base + "/api/navigation" + path(feature) + "/leave", { method: "POST", headers: { origin: f.base } });
    return [response.status, await response.json()];
  };
  for (let i = 0; i < 2; i++) {
    const [status, capture] = await leave(FEATURE);
    assert.equal(status, 202);
    assert.equal(capture.featureCode, FEATURE);
    assert.equal(capture.status, "stopping");
    assert.ok(!JSON.stringify(capture).includes(API_KEY));
  }
  captures.set(FEATURE, "completed");
  captures.set(next, "recording");
  const [status, ended] = await leave(FEATURE);
  assert.equal(status, 200);
  assert.equal(ended.featureCode, FEATURE);
  assert.equal(ended.status, "completed");
  assert.equal(captures.get(next), "recording");
  assert.equal((await leave("00000000000000000000"))[0], 404);
  assert.equal(f.calls.length, 4);
});

test("visitor leave requires a same-origin bodyless POST to a current room and exact feature", async t => {
  const f = await fixture((req, res) => write(res, 202, { ...SNAPSHOT, status: "stopping" }), { navigationStartsPerMinute: 1 });
  t.after(() => f.close());
  const base = f.base + "/api/navigation", path = `/captures/${SNAPSHOT.roomCode}/${FEATURE}/leave`;
  for (const [suffix, method, headers, body, status] of [
    [path, "GET", {}, undefined, 405],
    [path, "POST", {}, undefined, 403],
    [path, "POST", { origin: "https://foreign.invalid" }, undefined, 403],
    [path + "?room=another", "POST", { origin: f.base }, undefined, 400],
    [path, "POST", { origin: f.base }, "unexpected", 400],
    [path.replace(SNAPSHOT.roomCode, "DRXPTJ"), "POST", { origin: f.base }, undefined, 400],
    [path.replace(FEATURE, "short"), "POST", { origin: f.base }, undefined, 404],
    [path.replace("captures", "replays"), "POST", { origin: f.base }, undefined, 405],
    [path.replace("/leave", "/stop"), "POST", { origin: f.base }, undefined, 404],
  ]) {
    assert.equal((await fetch(base + suffix, { method, headers, body })).status, status);
  }
  assert.equal(f.calls.length, 0);
  const options = { method: "POST", headers: { origin: f.base } };
  assert.equal((await fetch(base + path, options)).status, 202);
  assert.equal((await fetch(base + path, options)).status, 429);
  assert.equal((await f.send(path.replace("/leave", "/stop"), options)).status, 401);
  assert.equal(f.calls.length, 1);
});

test("multiple visitors attach to one active feature while a recycled room has a separate history identity", async () => {
  const nextFeature = "FEDCBA9876543210FEDC";
  let activeFeature = FEATURE, first = true;
  const f = await fixture((req, res) => {
    if (req.method === "POST") {
      const status = first ? 202 : 200; first = false;
      return write(res, status, { ...SNAPSHOT, featureCode: activeFeature });
    }
    const feature = req.url.split("/").at(-1);
    if (![FEATURE, nextFeature].includes(feature)) return write(res, 404, { code: "capture_not_found" });
    write(res, 200, { ...SNAPSHOT, featureCode: feature, status: feature === activeFeature ? "recording" : "completed" });
  });
  const start = key => fetch(f.base + "/api/navigation/rooms", { method: "POST", headers: { origin: f.base,
    "content-type": "application/json", "idempotency-key": key }, body: '{"roomCode":"DRXPTJAB"}' });
  try {
    const a = await (await start("visitor-one-00000001")).json(), b = await (await start("visitor-two-00000002")).json();
    assert.equal(a.capture.featureCode, b.capture.featureCode); assert.equal(b.reused, true);
    activeFeature = nextFeature; first = true;
    const next = await (await start("visitor-new-run-00003")).json();
    assert.equal(next.capture.featureCode, nextFeature); assert.equal(next.reused, false);
    const old = await fetch(f.base + `/api/navigation/captures/DRXPTJAB/${FEATURE}`);
    assert.equal((await old.json()).status, "completed");
    assert.equal((await fetch(f.base + "/api/navigation/captures/DRXPTJAB")).status, 404);
    assert.equal((await fetch(f.base + "/api/navigation/rooms/DRXPTJAB/history")).status, 404);
  } finally { await f.close(); }
});

test("public navigation validates origin and bounded admission without opening administrative access", async () => {
  const f = await fixture((req, res) => write(res, 200, SNAPSHOT), { navigationStartsPerMinute: 2 });
  const start = headers => fetch(f.base + "/api/navigation/rooms", { method: "POST", headers: {
    origin: f.base, "content-type": "application/json", "idempotency-key": "navigation-test-00001", ...headers }, body: '{"roomCode":"DRXPTJAB"}' });
  try {
    assert.equal((await start({ origin: "https://other.invalid" })).status, 403);
    assert.equal(f.calls.length, 0);
    assert.equal((await start()).status, 200); assert.equal((await start()).status, 200);
    const limited = await start(); assert.equal(limited.status, 429); assert.equal((await limited.json()).code, "rate_limited");
    assert.equal(f.calls.length, 4);
    assert.equal((await fetch(f.base + "/api/navigation/session?room=DRXPTJAB")).status, 400);
  } finally { await f.close(); }
});

test("public live and ZIP use only full room-feature identity and preserve expiry handling", async () => {
  let expired = false;
  const f = await fixture((req, res) => {
    if (req.url.endsWith("/live")) return write(res, expired ? 410 : 200,
      expired ? { code: "archive_expired" } : { capture: SNAPSHOT, live: LIVE });
    if (req.url.endsWith("/archive.zip")) { res.writeHead(200, { "content-type": "application/zip" }); res.end(Buffer.from('PK')); return; }
    return write(res, 200, { ...SNAPSHOT, status: expired ? "expired" : "completed", archiveAvailable: !expired, hostName: "Host" });
  });
  const get = path => fetch(f.base + "/api/navigation" + path);
  try {
    const live = await get(`/captures/DRXPTJAB/${FEATURE}/live`); assert.equal(live.status, 200);
    assert.equal((await live.json()).live.manifest.gameBuildId, "26155610");
    const zip = await get(`/replays/DRXPTJAB/${FEATURE}/archive.zip`); assert.equal(zip.status, 200); assert.equal(await zip.text(), 'PK');
    expired = true;
    assert.equal((await get(`/replays/DRXPTJAB/${FEATURE}/archive.zip`)).status, 410);
    const ended = await get(`/captures/DRXPTJAB/${FEATURE}/live`); assert.equal(ended.status, 410); assert.equal((await ended.json()).code, "archive_expired");
  } finally { await f.close(); }
});

test("administrator listing includes every active room while public navigation exposes no global list", async () => {
  const second = { ...SNAPSHOT, roomCode: "DSVEHQAB", featureCode: "B".repeat(20), status: "connecting", hostName: "Second host", privateTicket: API_KEY };
  let activeCaptures = [{ ...SNAPSHOT, hostName: "First host", privateTicket: API_KEY }, second];
  const f = await fixture((req, res) => {
    if (req.url === "/api/v1/captures") return write(res, 200, { active: activeCaptures[0] ?? null, activeCaptures, history: [], hasMore: false });
    const selected = activeCaptures.find(item => req.url.includes(`/${item.roomCode}/${item.featureCode}`));
    if (!selected) return write(res, 404, { code: "capture_not_found" });
    if (req.url.endsWith("/stop")) selected.status = "stopping";
    return write(res, 200, selected);
  });
  try {
    assert.equal((await f.send("/captures")).status, 401);
    assert.equal((await fetch(f.base + "/api/navigation/captures")).status, 404);
    await f.login();
    const value = await (await f.send("/captures")).json();
    assert.deepEqual(value.activeCaptures.map(item => item.roomCode), ["DRXPTJAB", "DSVEHQAB"]);
    assert.deepEqual(value.active, value.activeCaptures[0]); assert.ok(!JSON.stringify(value).includes(API_KEY));
    await f.send(`/captures/DSVEHQAB/${second.featureCode}/stop`, { method: "POST" });
    assert.equal(activeCaptures[0].status, "recording"); assert.equal(activeCaptures[1].status, "stopping");
    assert.equal(f.calls.filter(item => item.path.endsWith("/stop")).length, 1);
    activeCaptures = [];
    const empty = await (await f.send("/captures")).json(); assert.equal(empty.active, null); assert.deepEqual(empty.activeCaptures, []);
  } finally { await f.close(); }
});

test("active room DTO rejects excessive, duplicated, inactive or inconsistent entries", async () => {
  const second = { ...SNAPSHOT, roomCode: "DSVEHQAB", featureCode: "B".repeat(20) };
  let active = SNAPSHOT, activeCaptures = [SNAPSHOT, second];
  const f = await fixture((req, res) => write(res, 200, { active, activeCaptures, history: [], hasMore: false }));
  try {
    await f.login();
    for (activeCaptures of [null, Array(17).fill(SNAPSHOT), [SNAPSHOT, { ...SNAPSHOT, featureCode: second.featureCode }],
      [{ ...SNAPSHOT, status: "completed" }], [second], []]) {
      const result = await f.send("/captures"); assert.equal(result.status, 502); assert.equal((await result.json()).code, "upstream_invalid_response");
    }
    active = null; activeCaptures = [SNAPSHOT]; assert.equal((await f.send("/captures")).status, 502);
    active = SNAPSHOT; activeCaptures = undefined;
    assert.equal((await (await f.send("/captures")).json()).activeCaptures.length, 1, "legacy single-room collectors remain readable");
  } finally { await f.close(); }
});

test("public admission preserves capacity errors and different room snapshots independently", async () => {
  const captures = new Map([["DRXPTJAB", SNAPSHOT], ["DSVEHQAB", { ...SNAPSHOT, roomCode: "DSVEHQAB", featureCode: "B".repeat(20) }]]);
  const f = await fixture((req, res, call) => {
    if (req.method === "POST") {
      const item = captures.get(JSON.parse(call.body).roomCode);
      return item ? write(res, 200, item) : write(res, 429, { code: "capture_capacity" });
    }
    const item = [...captures.values()].find(value => req.url.endsWith(`/${value.roomCode}/${value.featureCode}`));
    return item ? write(res, 200, item) : write(res, 404, { code: "capture_not_found" });
  });
  const start = roomCode => fetch(f.base + "/api/navigation/rooms", { method: "POST", headers: { origin: f.base,
    "content-type": "application/json", "idempotency-key": `room-request-${roomCode}-000001` }, body: JSON.stringify({ roomCode }) });
  try {
    for (const room of captures.keys()) {
      const result = await start(room); assert.equal(result.status, 200);
      const value = await result.json(); assert.equal(value.capture.roomCode, room); assert.equal(value.capture.featureCode, captures.get(room).featureCode);
    }
    const full = await start("ABCDEF23"); assert.equal(full.status, 429); assert.equal((await full.json()).code, "capture_capacity");
    assert.equal((await start("DRXPTJAB")).status, 200, "existing room still attaches when new-room capacity is full");
  } finally { await f.close(); }
});

test("shared Steam failure DTO preserves only fixed diagnostic codes for administrators and visitors", async () => {
  let code;
  const f = await fixture((req, res) => write(res, 200, { ...SNAPSHOT, status: "failed", errorCode: code,
    errors: [`RAW_PRIVATE_MESSAGE ${API_KEY}`], message: `RAW_PRIVATE_MESSAGE ${OPERATOR}`, privateTicket: API_KEY }));
  try {
    await f.login();
    for (code of ["steam_session_busy", "steam_login_required", "steam_broker_timeout", "steam_broker_ended",
      "steam_broker_protocol", "steam_ticket_reused", "steam_ticket_capacity"]) {
      for (const response of [await f.send(`/captures/DRXPTJAB/${FEATURE}`),
        await fetch(f.base + `/api/navigation/captures/DRXPTJAB/${FEATURE}`)]) {
        assert.equal(response.status, 200);
        const value = await response.json(); assert.equal(value.errorCode, code);
        assert.equal(value.errors.length, 1);
        assert.ok(!JSON.stringify(value).includes("RAW_PRIVATE_MESSAGE"));
        assert.ok(!JSON.stringify(value).includes(API_KEY)); assert.ok(!JSON.stringify(value).includes(OPERATOR));
        assert.equal(Object.hasOwn(value, "message"), false); assert.equal(Object.hasOwn(value, "privateTicket"), false);
      }
    }
  } finally { await f.close(); }
});

const lookupRoom = (fixture, roomCode, init = {}) => fetch(fixture.base + "/api/navigation/rooms/lookup", {
  method: "POST", headers: { origin: fixture.base, "content-type": "application/json", ...init.headers },
  body: JSON.stringify({ roomCode }), ...Object.fromEntries(Object.entries(init).filter(([key]) => key !== "headers")),
});

test("current eight-character admission and legacy six-character archive identities remain separate", async () => {
  const legacy = "DRXPTJ", current = "DYILUS97";
  const f = await fixture((req, res, call) => {
    const roomCode = req.method === "POST" ? JSON.parse(call.body).roomCode
      : req.url.split("/").find(part => [legacy, current].includes(part));
    if (req.url.startsWith("/api/v1/rooms/")) return write(res, 200, { roomCode, active: null,
      history: [{ ...SNAPSHOT, roomCode, status: "completed", archiveAvailable: true, zipBytes: 2, completedUtc: "2026-11-16T00:00:00Z" }], hasMore: false });
    if (req.url.endsWith("/archive.zip")) { res.writeHead(200, { "content-type": "application/zip" }); res.end("PK"); return; }
    return write(res, 200, { ...SNAPSHOT, roomCode, status: "completed", archiveAvailable: true, completedUtc: "2026-11-16T00:00:00Z" });
  });
  try {
    await f.login();
    const start = (roomCode, admin = false) => (admin ? f.send("/captures", { method: "POST", headers: {
      "content-type": "application/json", "idempotency-key": "current-room-admin-00001" }, body: JSON.stringify({ roomCode }) })
      : fetch(f.base + "/api/navigation/rooms", { method: "POST", headers: { origin: f.base,
        "content-type": "application/json", "idempotency-key": "current-room-public-0001" }, body: JSON.stringify({ roomCode }) }));
    for (const admin of [false, true]) {
      const before = f.calls.length;
      for (const invalid of [legacy, "DYILUS90", "D1ILUS97", "QYILUS97", "DYILUS977"])
        assert.equal((await start(invalid, admin)).status, 400, `${admin} ${invalid}`);
      assert.equal(f.calls.length, before, "invalid admission never reaches Collector");
      assert.equal((await start(current.toLowerCase(), admin)).status, 200);
    }
    for (const room of [legacy, current]) {
      const found = await lookupRoom(f, room);
      assert.equal(found.status, 200); assert.equal((await found.json()).history[0].roomCode, room);
      for (const prefix of ["/api/navigation", PREFIX]) {
        const status = await fetch(f.base + `${prefix}/captures/${room}/${FEATURE}`, { headers: { cookie: f.cookie() } });
        assert.equal(status.status, 200); assert.equal((await status.json()).roomCode, room);
        const zip = await fetch(f.base + `${prefix}/replays/${room}/${FEATURE}/archive.zip`, { headers: { cookie: f.cookie() } });
        assert.equal(zip.status, 200); assert.equal(await zip.text(), "PK");
      }
    }
    assert.deepEqual(await (await fetch(f.base + "/api/navigation/session")).json(), { configured: true, captures: [] });
    assert.equal((await fetch(f.base + "/api/navigation/captures")).status, 404);
  } finally { await f.close(); }
});
const savedCapture = (featureCode = FEATURE) => ({ ...SNAPSHOT, featureCode, status: "completed", archiveAvailable: true,
  completedUtc: "2026-10-28T12:04:00Z", hostName: "Saved host", zipBytes: 100 });

test("fresh visitors receive no room list; an explicit code finds only that room without joining", async () => {
  const active = { ...SNAPSHOT, featureCode: "A".repeat(20), privateTicket: API_KEY };
  const f = await fixture((req, res) => {
    assert.equal(req.url, "/api/v1/rooms/DRXPTJAB/captures"); assert.equal(req.method, "GET");
    write(res, 200, { roomCode: "DRXPTJAB", active, history: [{ ...savedCapture(), privateTicket: API_KEY }], hasMore: false,
      allRooms: ["DSVEHQAB"], privateToken: OPERATOR });
  });
  try {
    assert.deepEqual(await (await fetch(f.base + "/api/navigation/session")).json(), { configured: true, captures: [] });
    for (const path of ["/api/navigation/captures", "/api/navigation/rooms", "/api/navigation/rooms/lookup", "/api/navigation/rooms/DRXPTJAB/captures"])
      assert.equal((await fetch(f.base + path)).status, 404, path);
    assert.equal(f.calls.length, 0, "opening a fresh page and probing list routes cannot contact the collector");
    const response = await lookupRoom(f, " drxptjab "); assert.equal(response.status, 200);
    const value = await response.json();
    assert.equal(value.roomCode, "DRXPTJAB"); assert.equal(value.active.featureCode, active.featureCode);
    assert.deepEqual(value.history.map(item => item.featureCode), [FEATURE]);
    assert.ok(!JSON.stringify(value).includes("DSVEHQAB"));
    assert.ok(!JSON.stringify(value).includes(API_KEY) && !JSON.stringify(value).includes(OPERATOR));
    assert.equal(f.calls.length, 1); assert.equal(f.calls[0].body, "");
    assert.equal(f.calls[0].headers["idempotency-key"], undefined);
    assert.equal(f.calls[0].headers.authorization, `Bearer ${API_KEY}`);
    assert.equal(f.calls[0].headers.cookie, undefined);
  } finally { await f.close(); }
});

test("new devices can recover completed recordings by entered code; absent codes return an empty result", async () => {
  const f = await fixture((req, res) => {
    const roomCode = req.url.includes("DRXPTJAB") ? "DRXPTJAB" : "DSVEHQAB";
    write(res, 200, { roomCode, active: null, history: roomCode === "DRXPTJAB" ? [savedCapture(), savedCapture("B".repeat(20))] : [], hasMore: false });
  });
  try {
    const value = await (await lookupRoom(f, "DRXPTJAB")).json();
    assert.equal(value.active, null); assert.equal(value.history.length, 2);
    assert.ok(value.history.every(item => item.archiveAvailable && item.roomCode === "DRXPTJAB"));
    const absent = await lookupRoom(f, "DSVEHQAB"); assert.equal(absent.status, 200);
    assert.deepEqual(await absent.json(), { roomCode: "DSVEHQAB", active: null, history: [], hasMore: false,
      retention: { maxPerHost: 2, maxAgeDays: 7 } });
    assert.equal(f.calls.length, 2);
    assert.ok(f.calls.every(call => call.method === "GET" && call.path.startsWith("/api/v1/rooms/")), "no new capture or ticket is requested");
  } finally { await f.close(); }
});

test("room lookup rejects another room, failed archives, duplicate identities and excessive results", async () => {
  let value;
  const f = await fixture((req, res) => write(res, 200, value));
  const valid = { roomCode: "DRXPTJAB", active: null, history: [savedCapture()], hasMore: false };
  const invalid = [
    { ...valid, roomCode: "DSVEHQAB" },
    { ...valid, active: { ...SNAPSHOT, roomCode: "DSVEHQAB" } },
    { ...valid, active: savedCapture() },
    { ...valid, history: [{ ...savedCapture(), roomCode: "DSVEHQAB" }] },
    { ...valid, history: [{ ...savedCapture(), status: "failed", errorCode: "room_not_found" }] },
    { ...valid, history: [{ ...savedCapture(), archiveAvailable: false }] },
    { ...valid, history: [{ ...savedCapture(), completedUtc: null }] },
    { ...valid, history: [savedCapture(), savedCapture()] },
    { ...valid, active: SNAPSHOT },
    { ...valid, history: Array(21).fill(savedCapture()) },
    { ...valid, hasMore: "yes" },
    { ...valid, history: null },
  ];
  try {
    for (value of invalid) {
      const response = await lookupRoom(f, "DRXPTJAB");
      assert.equal(response.status, 502); assert.equal((await response.json()).code, "upstream_invalid_response");
    }
  } finally { await f.close(); }
});

test("public room lookup requires a same-origin explicit body and rejects broad or malformed requests", async () => {
  const f = await fixture();
  try {
    assert.equal((await lookupRoom(f, "DRXPTJAB", { headers: { origin: "https://attacker.invalid" } })).status, 403);
    assert.equal((await fetch(f.base + "/api/navigation/rooms/lookup", { method: "POST", headers: { "content-type": "application/json" }, body: '{"roomCode":"DRXPTJAB"}' })).status, 403);
    for (const body of [{}, { roomCode: "" }, { roomCode: "*" }, { roomCode: "DRXPTJAB", all: true }, { roomCode: ["DRXPTJAB", "DSVEHQAB"] }])
      assert.equal((await lookupRoom(f, "DRXPTJAB", { body: JSON.stringify(body) })).status, 400);
    assert.equal((await fetch(f.base + "/api/navigation/rooms/lookup?room=DRXPTJAB")).status, 400);
    assert.equal(f.calls.length, 0);
  } finally { await f.close(); }
});

test("room lookup and admission share the room-code rate limit and never return cacheable lists", async () => {
  const f = await fixture((req, res) => write(res, 200, { roomCode: "DRXPTJAB", active: null, history: [], hasMore: false }), { navigationStartsPerMinute: 1 });
  try {
    const first = await lookupRoom(f, "DRXPTJAB"); assert.equal(first.status, 200);
    assert.equal(first.headers.get("cache-control"), "no-store"); assert.equal(first.headers.get("referrer-policy"), "no-referrer");
    const next = await lookupRoom(f, "DRXPTJAB"); assert.equal(next.status, 429); assert.equal((await next.json()).code, "rate_limited");
    const start = await fetch(f.base + "/api/navigation/rooms", { method: "POST", headers: { origin: f.base,
      "content-type": "application/json", "idempotency-key": "rate-limited-start-000001" }, body: '{"roomCode":"DRXPTJAB"}' });
    assert.equal(start.status, 429); assert.equal(f.calls.length, 1);
  } finally { await f.close(); }
});
