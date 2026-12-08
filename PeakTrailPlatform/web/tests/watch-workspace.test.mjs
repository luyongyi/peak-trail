import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { appendLiveRecord, createLiveTrace, finalizeLiveFlush } from "../src/protocol.js";
import { trimWatchTrace } from "../src/watch-window.js";
import { parseWatchId, parseWatchCode, watchCodeFromState } from "../src/watch-client.js";

const source = readFileSync(new URL("../src/app.js", import.meta.url), "utf8");
function functions(names, ports) {
  ports = { viewer: null, itemEventPanel: { sync() {} }, watchText: value => value, tr: value => value, formatNumber: String,
    packetStop: { update() {} }, syncNavigationSupply() {}, syncRoomPlayerNavigator() {},
    liveCameraController: { begin() {}, suspend() {}, resume() {}, checkpoint() {} }, syncWatchCamera() {},
    selectedSegmentStatus: () => ({ status: "ready" }), errorUiText: value => String(value || ""), ...ports };
  return new Function(...Object.keys(ports), names.map(name => {
    const match = source.match(new RegExp(`^(?:async )?function ${name}\\([^]*?^\\}`, "m"));
    assert.ok(match, name); return match[0];
  }).join("\n") + `\nreturn {${names.join(",")}};`)(...Object.values(ports));
}
const manifest = { schemaVersion: 1, sessionId: "s", sceneName: "Level_1",
  coordinateSpace: "unity-world-meters", identityMode: "session-player-id" };
const makeTrace = (id = "p1") => {
  const trace = createLiveTrace(manifest);
  appendLiveRecord(trace, { type: "participant", playerId: id, nickname: id });
  appendLiveRecord(trace, { type: "sample", playerId: id, t: 1000, pos: [0, 0, 0] });
  return trace;
};

test("watch flush updates events, chapter progression and growing timeline while preserving scroll position", () => {
  const trace = makeTrace();
  const state = { trace, currentTime: 1, watch: { active: true, trace, dirty: true, playerKey: "" }, segmentTimeline: [] };
  appendLiveRecord(trace, { type: "event", event: "segment_change", t: 2000, activeSegment: 2 });
  const elements = { eventList: { scrollTop: 38 }, timeline: {}, totalTime: {}, sampleCount: {} };
  const calls = { events: 0, chapters: 0, tracks: 0, players: 0 };
  const api = functions(["flushWatch"], { state, elements, finalizeLiveFlush, trimWatchTrace,
    buildSegmentTimeline: trace => trace.events.filter(e => e.type === "segment_change"),
    viewer: { refreshTracks: () => calls.tracks++ }, updatePlayers: () => calls.players++,
    updateEvents: () => { calls.events++; elements.eventList.scrollTop = 0; },
    formatTime: String, updatePlaybackTime() {}, syncSegmentToPlayback: () => calls.chapters++,
    updatePlayerTelemetry() {}, updateWatchStatus() {} });
  api.flushWatch();
  assert.equal(state.segmentTimeline[0].activeSegment, 2);
  assert.equal(calls.events, 1); assert.equal(calls.chapters, 1); assert.equal(calls.tracks, 1);
  assert.equal(calls.players, 1); assert.equal(elements.eventList.scrollTop, 38);
  assert.equal(elements.timeline.max, "2");
});

test("watch snapshot asynchronously loading an old map cannot replace a newer publisher epoch", async () => {
  const first = makeTrace("old"), second = makeTrace("new");
  const state = { traceSelectionRevision: 0, watch: { active: true }, mapPack: null };
  let resolveOld;
  const oldMap = new Promise(resolve => { resolveOld = resolve; });
  const rendered = [];
  const api = functions(["applyWatchSnapshot"], { state, createLiveTrace, appendLiveRecord, finalizeLiveFlush, trimWatchTrace,
    elements: { appShell: { classList: { add() {}, remove() {} } } },
    LIVE_TRAIL_S: .3, resetSegmentNavigation() {}, viewer: { setFollowTarget() {} }, setPlaying() {},
    syncGameAssetsForTrace() {}, syncMapForTrace: trace => trace === first ? oldMap : Promise.resolve(),
    clearAutomaticMap: async () => {}, assessCompatibility: () => ({}),
    renderData: async () => rendered.push(state.trace), updateTraceUI() {}, updateMapUI() {},
    updateCompatibilityUI() {}, flushWatch() {}, updatePlaybackTime() {} });
  const oldAttach = api.applyWatchSnapshot({ epoch: 1 }, first);
  await api.applyWatchSnapshot({ epoch: 2 }, second);
  resolveOld(); await oldAttach;
  assert.equal(state.trace, second);
  assert.equal(state.watch.epoch, 2);
  assert.deepEqual(rendered, [second]);
  assert.deepEqual(state.trace.participants.map(p => p.id), ["new"]);
});

test("an airport data resync keeps its viewport while a new scene epoch resets it", async () => {
  const state = { watch: { active: true, trace: null, epoch: 2, airportModelAvailable: true },
    traceSelectionRevision: 5, mapRequestRevision: 4, lastRenderSignature: "watch-empty" };
  let frames = 0, resets = 0;
  const api = functions(["applyPacketWaitingSnapshot"], { state,
    viewer: { setFollowTarget() { resets++; } }, renderData: async () => { frames++; },
    clearAutomaticMap: async () => {}, resetSegmentNavigation() {}, updateTraceUI() {}, updateMapUI() {},
    updateWatchStatus() {}, elements: { appShell: { classList: { remove() {} } } } });
  await api.applyPacketWaitingSnapshot({ epoch: 2, airportModelAvailable: true });
  assert.deepEqual([state.traceSelectionRevision, frames, resets], [5, 0, 0]);
  await api.applyPacketWaitingSnapshot({ epoch: 3, airportModelAvailable: true });
  assert.deepEqual([state.traceSelectionRevision, frames, resets], [6, 1, 1]);
  assert.equal(state.watch.epoch, 3);
});

test("live time-follow is separate from paused replay and does not depend on the disabled legacy feature", () => {
  const trace = makeTrace();
  const state = { trace, watch: { active: true, trace, following: true, status: "live" }, live: {} };
  const api = functions(["isLiveFollowing"], { state, elements: {} });
  assert.equal(api.isLiveFollowing(), true);
  state.watch.following = false; assert.equal(api.isLiveFollowing(), false);
  state.watch.following = true; state.watch.status = "ended"; assert.equal(api.isLiveFollowing(), false);
  state.watch.status = "live"; state.watch.initializing = true; assert.equal(api.isLiveFollowing(), false);
});

test("navigation supplies receive the camera target only in current live packet navigation", () => {
  const trace = makeTrace();
  const state = { trace, watch: { active: true, kind: "packet", id: "ABCDEFGH.12345678901234567890",
    trace, captureStatus: "recording", connection: "connected", following: true, epoch: 2 } };
  const updates = [], viewer = { followTargetId: "p1" };
  const api = functions(["syncNavigationSupply"], { state, viewer, navigationSupply: { update: next => updates.push(next) } });
  api.syncNavigationSupply();
  assert.equal(updates.at(-1).followsLive, true);
  assert.equal(updates.at(-1).playerId, "p1");
  assert.equal(updates.at(-1).sceneEpoch, 2);
  state.watch.following = false;
  api.syncNavigationSupply();
  assert.equal(updates.at(-1).followsLive, false);
  Object.assign(state.watch, { following: true, captureStatus: "completed" });
  api.syncNavigationSupply();
  assert.equal(updates.at(-1).followsLive, false);
  state.watch.kind = "v2";
  api.syncNavigationSupply();
  assert.equal(updates.at(-1).captureId, null);
});

test('ended watch snapshots expose retained Nadir facts while only confirmed durable sessions claim automatic saving', async () => {
  const { watchProgressLabel } = await import('../src/watch-window.js');
  const trace = makeTrace();
  appendLiveRecord(trace, { type: 'event', event: 'segment_change', t: 1000, activeSegment: 5 });
  appendLiveRecord(trace, { type: 'event', event: 'nadir-wall', t: 1000, playerId: 'p1', activeSegment: 5 });
  appendLiveRecord(trace, { type: 'event', event: 'nadir-chase', t: 1000, playerId: 'p1', activeSegment: 5 });
  appendLiveRecord(trace, { type: 'event', event: 'nadir', t: 2000, playerId: 'p1', activeSegment: 5 });
  appendLiveRecord(trace, { type: 'event', event: 'run_end', t: 3000, activeSegment: 5 });
  appendLiveRecord(trace, { type: 'sample', t: 200000, playerId: 'p1', pos: [1, 2, 3], activeSegment: 5 });
  finalizeLiveFlush(trace); trimWatchTrace(trace);
  trace.manifest.recorderVersion = '0.8.2';
  const state = { currentTime: trace.duration, trace,
    watch: { active: true, trace, status: 'ended', connection: 'connected', following: true } };
  const nodes = new Map(), $ = id => { if (!nodes.has(id)) nodes.set(id, { dataset: {}, classList: { toggle() {} } }); return nodes.get(id); };
  const api = functions(['updateWatchStatus'], { state, $, watchProgressLabel, updateWatchShareUI() {},
    elements: { playButton: { classList: { toggle() {} }, setAttribute() {} } } });
  api.updateWatchStatus();
  assert.match($('watchStatusText').textContent, /直播已结束.*天底通关/);
  assert.doesNotMatch($('watchStatusText').textContent, /登顶/);
  assert.doesNotMatch($('watchTimeStatus').textContent, /自动保存/, 'recorder version alone is not persistence evidence');
  state.watch.persistence = 'memory'; api.updateWatchStatus();
  assert.doesNotMatch($('watchTimeStatus').textContent, /自动保存/);
  state.watch.persistence = 'durable'; api.updateWatchStatus();
  assert.match($('watchTimeStatus').textContent, /自动保存/);
  assert.deepEqual(trace.milestones.map(e => e.type), ['segment_change', 'nadir_wall', 'nadir_chase', 'nadir', 'run_end']);
  assert.equal(watchProgressLabel({ milestones: [{ type: 'run_end', t: 3 }] }), '攀登结束');
});

function watchNodes() {
  const nodes = new Map(), classes = new Set();
  const $ = id => { if (!nodes.has(id)) nodes.set(id, { dataset: {}, classList: { toggle() {} }, setAttribute() {}, getAttribute() { return null; } }); return nodes.get(id); };
  const appShell = { classList: { add(...names) { names.forEach(name => classes.add(name)); }, remove(...names) { names.forEach(name => classes.delete(name)); }, toggle(name, value) { if (value) classes.add(name); else classes.delete(name); } } };
  return { $, classes, elements: { appShell, playButton: $('play'), segmentNavigator: $('navigator'), inspectorStageTools: $('stageTools') } };
}

function watchMapFixture(locale = 'zh-CN') {
  const f = watchNodes(), trace = makeTrace();
  trace.manifest.gameBuildId = '26155610';
  const state = { trace, currentTime: 0, traceSelectionRevision: 0, mapPack: null, dailyMapStatus: null,
    usingCompatibleMap: false, selectedSegment: 0, segmentMapStatuses: new Map(),
    watch: { active: true, trace, status: 'live', connection: 'connected', following: true } };
  const ports = { ...f, state, finalizeLiveFlush, trimWatchTrace, LIVE_TRAIL_S: .3,
    tr: (zh, en) => locale === 'en' ? en : zh, getLocale: () => locale,
    resetSegmentNavigation() {}, viewer: { setFollowTarget() {} }, setPlaying() {}, syncGameAssetsForTrace() {},
    clearAutomaticMap: async () => { state.mapPack = null; },
    assessCompatibility: (_manifest, pack) => ({ compatible: Boolean(pack), reasons: [] }),
    renderData: async () => { state.usingCompatibleMap = Boolean(state.mapPack && state.compatibility?.compatible); },
    updateTraceUI() {}, updateMapUI() {}, updateCompatibilityUI() {}, flushWatch() {}, updatePlaybackTime() {},
    watchProgressLabel: () => '', updateWatchShareUI() {}, segmentStatusKey: String };
  return { ...f, trace, state, api: (syncMapForTrace) => functions(
    ['applyWatchSnapshot', 'errorUiText', 'selectedSegmentStatus', 'updateWatchStatus'], { ...ports, syncMapForTrace }) };
}

test('map load failures stay visible in both watch languages without hiding the received path, and clear on recovery', async () => {
  for (const locale of ['zh-CN', 'en']) {
    const f = watchMapFixture(locale);
    const failure = Object.assign(new Error(locale === 'en' ? 'Unable to load map pack' : '无法加载地图包'), { detail: 'HTTP 404 Not Found' });
    let fail = true;
    const api = f.api(async () => { if (fail) throw failure; f.state.mapPack = { mapPackId: 'recovered' }; f.state.dailyMapStatus = null; });
    await api.applyWatchSnapshot({ epoch: 1 }, f.trace);
    api.updateWatchStatus();
    assert.equal(f.state.watch.trace, f.trace);
    assert.equal(f.trace.sampleCount, 1);
    assert.equal(f.state.watch.initializing, false);
    assert.equal(f.classes.has('watch-loading'), false);
    assert.equal(f.$('watchNotice').hidden, true, 'a map failure must not cover the live path');
    assert.equal(f.state.watch.connection, 'connected');
    assert.match(f.$('watchFreshness').textContent, /404/);
    assert.match(f.$('watchFreshness').textContent, locale === 'en' ? /map could not load.*trails only/ : /底图加载失败.*仅显示足迹/);
    assert.match(f.$('watchFreshness').title, /404/);
    assert.equal(api.selectedSegmentStatus().status, 'error');
    if (locale === 'en') assert.doesNotMatch(f.$('watchFreshness').title, /\p{Script=Han}/u);
    fail = false;
    await api.applyWatchSnapshot({ epoch: 2 }, f.trace);
    api.updateWatchStatus();
    assert.equal(f.state.usingCompatibleMap, true);
    assert.doesNotMatch(f.$('watchFreshness').textContent, /404|map could not load|底图加载失败/);
    assert.equal(f.$('watchFreshness').title, '');
  }
});

test('a missing watch map names the required build and waiting rooms do not retain the warning', () => {
  for (const locale of ['zh-CN', 'en']) {
    const f = watchMapFixture(locale), api = f.api(async () => {});
    f.state.dailyMapStatus = { title: locale === 'en' ? 'No matching map for Level_1' : 'Level_1 尚无匹配底图',
      detail: locale === 'en' ? 'A map for build 26155610 is required' : '需要 build 26155610 的匹配底图' };
    api.updateWatchStatus();
    assert.match(f.$('watchFreshness').textContent, /26155610/);
    f.state.watch.trace = null;
    f.state.watch.awaitingRun = true;
    f.state.watch.status = 'waiting';
    api.updateWatchStatus();
    assert.doesNotMatch(f.$('watchFreshness').textContent, /26155610/);
    assert.equal(f.$('watchFreshness').title, '');
  }
});

test('a late map failure cannot replace the new epoch map state while old-map cleanup finishes', async () => {
  const f = watchMapFixture(), next = makeTrace('new');
  let finishCleanup, beginCleanup;
  const cleaning = new Promise(resolve => { beginCleanup = resolve; });
  const cleanup = new Promise(resolve => { finishCleanup = resolve; });
  const api = functions(['applyWatchSnapshot', 'errorUiText'], {
    state: f.state, elements: f.elements, finalizeLiveFlush, trimWatchTrace, LIVE_TRAIL_S: .3,
    resetSegmentNavigation() {}, viewer: { setFollowTarget() {} }, setPlaying() {}, syncGameAssetsForTrace() {},
    syncMapForTrace: async () => { throw new Error('old map failure'); },
    clearAutomaticMap: () => { beginCleanup(); return cleanup; }, getLocale: () => 'zh-CN',
  });
  const pending = api.applyWatchSnapshot({ epoch: 1 }, f.trace);
  await cleaning;
  f.state.traceSelectionRevision++;
  f.state.trace = next;
  f.state.watch.trace = next;
  f.state.dailyMapStatus = null;
  finishCleanup();
  await pending;
  assert.equal(f.state.dailyMapStatus, null);
  assert.equal(f.state.watch.trace, next);
});

test('waiting UI explains airport preparation without showing a map, replay window, or persistence claim', () => {
  const f = watchNodes(), state = { currentTime: 0, trace: null, playing: false,
    watch: { active: true, awaitingRun: true, trace: null, status: 'waiting', connection: 'connected', persistence: 'durable', following: true } };
  const api = functions(['updateWatchStatus'], { ...f, state, updateWatchShareUI() {}, watchProgressLabel: () => '' });
  api.updateWatchStatus();
  assert.equal(f.classes.has('watch-empty'), true);
  assert.equal(f.$('watchStatusText').textContent, '等待主播入图');
  assert.match(f.$('watchNoticeText').textContent, /机场.*自动开始观战/);
  assert.equal(f.$('watchTimeStatus').textContent, '');
  assert.equal(f.$('watchCamera').hidden, true); assert.equal(f.$('watchTimebar').hidden, true);
  state.watch.status = 'ended'; api.updateWatchStatus();
  assert.equal(f.$('watchStatusText').textContent, '等待已结束');
  assert.equal(f.$('watchNoticeText').textContent, '等待已结束，本次尚未开始攀登');
  assert.equal(f.$('watchNotice').hidden, true);
  assert.equal(f.$('watchEnded').hidden, false);
  assert.equal(f.$('watchTimeStatus').textContent, '');
  state.watch.trace = makeTrace(); state.watch.awaitingRun = false; state.watch.status = 'live'; api.updateWatchStatus();
  assert.equal(f.classes.has('watch-empty'), false); assert.equal(f.$('watchCamera').hidden, false);
  assert.equal(f.$('watchNextPlayer').hidden, false, 'legacy viewers keep the player switch in their menu');
});

test('packet navigation distinguishes joining, confirmed terminal and departure', () => {
  const f = watchNodes(), watch = { active: true, kind: 'packet', id: 'ABCDEFGH.123', trace: null,
    connection: 'waiting', status: 'live', captureStatus: 'connecting', following: true };
  const state = { currentTime: 0, watch };
  const api = functions(['updateWatchStatus'], { ...f, state, viewer: { setAirportVisible: visible => visible ? 'ready' : null }, updateWatchShareUI() {}, watchProgressLabel: () => '' });
  api.updateWatchStatus();
  assert.equal(f.$('watchStatusText').textContent, '正在加入房间');
  assert.equal(f.classes.has('watch-airport'), false);
  Object.assign(watch, { captureStatus: 'recording', airport: true, airportModelAvailable: true });
  api.updateWatchStatus();
  assert.equal(f.$('watchStatusText').textContent, 'Peak_Map 已加入房间');
  assert.equal(f.classes.has('watch-airport'), true);
  assert.match(f.$('watchNoticeText').textContent, /登机后/);
  watch.connection = 'reconnecting'; api.updateWatchStatus();
  assert.equal(f.classes.has('watch-airport'), true, 'a polling reconnect keeps the observed airport and player positions visible');
  Object.assign(watch, { connection: 'connected', trace: makeTrace() }); api.updateWatchStatus();
  assert.equal(f.classes.has('watch-airport'), false);
  assert.equal(f.$('watchCamera').hidden, false);
  assert.equal(f.$('watchNextPlayer').hidden, true, 'room navigation already has the on-map player arrows');
});

test('waiting does not request a wake lock, while activated live playback retains the existing policy', () => {
  const desired = [], state = { watch: { active: true, status: 'waiting', awaitingRun: true, trace: null }, live: {}, playing: false };
  const fullscreen = { active: false };
  const api = functions(['syncWakeLock'], { state, fullscreen, wakeLock: { setDesired: value => desired.push(value) }, syncWakeLockChip() {} });
  api.syncWakeLock();
  Object.assign(state.watch, { status: 'live', trace: makeTrace(), awaitingRun: false }); api.syncWakeLock();
  state.watch.status = 'ended'; api.syncWakeLock();
  assert.deepEqual(desired, [false, true, false]);
  Object.assign(state.watch, { status: 'waiting', trace: null, awaitingRun: true });
  fullscreen.active = true; api.syncWakeLock();
  fullscreen.active = false; api.syncWakeLock();
  assert.deepEqual(desired.slice(-2), [true, false], 'fullscreen waiting requests awake; leaving it restores the waiting policy');
  state.playing = true; fullscreen.active = true; api.syncWakeLock();
  fullscreen.active = false; api.syncWakeLock();
  assert.deepEqual(desired.slice(-2), [true, true], 'leaving fullscreen must not release active playback');
});

test('empty waiting renders clear the old scene without mounting or requesting a cached daily map', async () => {
  const f = watchNodes(), calls = [], cached = { mapPackId: 'previous-map', layers: [] };
  const state = { workspaceMode: 'watch', trace: null, mapPack: cached, usingCompatibleMap: true, segmentOptions: [1] };
  const api = functions(['renderDataNow'], { ...f, state, resolveReplayRoute: map => { assert.equal(map, null); return { layers: [] }; },
    viewer: { setData: async input => calls.push(input) }, updateEmptyState() {}, syncCommunityContext() {},
    populateSegmentControls() { throw new Error('Reserved room must not derive a chapter from the cached map'); } });
  await api.renderDataNow(); await api.renderDataNow();
  assert.deepEqual(calls, [{ mapPack: null, trace: null, useMap: false, activeSegment: null }]);
  assert.equal(state.mapPack, cached, 'cached metadata can later be matched against the real manifest');
  assert.equal(state.usingCompatibleMap, false); assert.deepEqual(state.segmentOptions, []);
  assert.equal(f.elements.segmentNavigator.hidden, true);
  assert.equal(f.elements.inspectorStageTools.hidden, true);
});

test('empty snapshots invalidate an old map selection without constructing a trace or loading a map', async () => {
  const f = watchNodes(), old = makeTrace(), state = { trace: old, traceCollection: {}, currentTime: 5, traceSelectionRevision: 7, mapRequestRevision: 8,
    watch: { active: true, trace: old, epoch: 2, initializing: true, dirty: true } };
  let renders = 0;
  const api = functions(['applyEmptyWatchSnapshot'], { ...f, state, setPlaying() {}, viewer: { setFollowTarget() {} }, updateWatchStatus() {}, syncWakeLock() {}, renderData: async () => renders++ });
  await api.applyEmptyWatchSnapshot({ status: 'waiting', epoch: 0 });
  assert.equal(state.trace, null); assert.equal(state.watch.trace, null); assert.equal(state.watch.awaitingRun, true);
  assert.equal(state.watch.epoch, 0); assert.equal(state.currentTime, 0);
  assert.equal(state.traceSelectionRevision, 8); assert.equal(state.mapRequestRevision, 9); assert.equal(renders, 1);
});

test('app keeps the waiting session and code while activation creates only the real trace and starts the existing map flow', async () => {
  const f = watchNodes(), state = { watch: {}, live: {}, mapPack: null, traceSelectionRevision: 0, mapRequestRevision: 0 };
  const id = 'a'.repeat(32), activated = [], parsed = [];
  const waiting = { status: 'waiting', epoch: 0, manifest: null, sessionId: 'session', watchCode: 'ABCD', watchId: id, lastSeq: 0, snapshotSeq: 0, snapshot: { records: [] } };
  let callbacks;
  class Client {
    constructor(options) { callbacks = options; }
    async start() { callbacks.onState(waiting); callbacks.onSnapshot(waiting); }
  }
  const api = functions(['startWatch', 'applyEmptyWatchSnapshot'], { ...f, state,
    parseWatchId, parseWatchCode, watchCodeFromState, WatchClient: Client,
    cancelWatchJoin() {}, stopWatch() {}, disconnectLive() {}, setPlaying() {}, resetSegmentNavigation() {},
    viewer: { setFollowTarget() {} }, syncWorkspaceState() {}, dismissGate() {}, renderData: async () => {},
    updateWatchStatus() {}, syncWakeLock() {}, createTrailEstimator: () => ({}), setInterval: () => 1,
    flushWatch() {}, updatePlaybackTime() {}, appendLiveRecord,
    createLiveTrace: (...args) => { parsed.push(args[0]); return createLiveTrace(...args); },
    applyWatchSnapshot: async (data, trace) => { activated.push(data); state.watch.trace = trace; state.watch.awaitingRun = false; },
    elements: { ...f.elements, modeChip: {} } });
  await api.startWatch(id, { replaceUrl: false, watchCode: 'ABCD' });
  assert.equal(parsed.length, 0); assert.equal(state.watch.awaitingRun, true); assert.equal(state.watch.code, 'ABCD');
  const client = state.watch.client;
  const live = { ...waiting, status: 'live', epoch: 1, manifest, snapshot: { records: [{ seq: 1, record: { type: 'sample', t: 1000, playerId: 'p1', pos: [1, 2, 3] } }] } };
  callbacks.onSnapshot(live); callbacks.onState(live);
  assert.equal(parsed.length, 1); assert.equal(parsed[0].sceneName, 'Level_1'); assert.equal(activated.length, 1);
  assert.equal(state.watch.client, client); assert.equal(state.watch.id, id); assert.equal(state.watch.code, 'ABCD');
  assert.equal(state.watch.awaitingRun, false); assert.equal(state.watch.trace.sampleCount, 1);
});
