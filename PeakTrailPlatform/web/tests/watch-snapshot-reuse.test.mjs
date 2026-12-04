import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createLiveTrace, appendLiveRecord, finalizeLiveFlush } from "../src/protocol.js";
import { trimWatchTrace } from "../src/watch-window.js";
import { worldObjectsAtTime } from "../src/world-timeline.js";

const source = readFileSync(new URL("../src/app.js", import.meta.url), "utf8")
  .match(/^async function applyWatchSnapshot\([^]*?^\}/m)[0];
function traceAt(t) {
  const trace = createLiveTrace({ schemaVersion: 1, sessionId: "room", sceneName: "Level_1", gameBuildId: "26542162",
    projectionVersion: 1, coordinateSpace: "unity-world-meters", identityMode: "session-player-id" }, { sessionId: "room:2" });
  appendLiveRecord(trace, { type: "sample", playerId: "p1", t, pos: [0, 0, t / 1000] });
  finalizeLiveFlush(trace);
  return trace;
}

test("same-scene resync refreshes the window in place without replacing terrain or camera", async () => {
  for (const following of [true, false]) {
    const old = traceAt(8000), fresh = traceAt(12000);
    appendLiveRecord(old, { type: "world_snapshot", scope: "zombie", t: 7900, complete: true, objects: [
      { objectId: "z10125", kind: "zombie", pos: [1, 2, 3], state: "active", source: "photon-observed-zombie" },
    ] });
    appendLiveRecord(fresh, { type: "world_delta", t: 6000, scope: "condor_target", upserts: [], removed: ["condor:755"] });
    finalizeLiveFlush(old);
    old.lifeEventsByPlayer = new Map([["stale", []]]);
    const state = { trace: old, usingCompatibleMap: true, traceSelectionRevision: 3, currentTime: 7,
      selectedSegment: 2, segmentSelectionMode: "manual", lastRenderSignature: "same-world",
      watch: { kind: "packet", active: true, trace: old, epoch: 2, initializing: false, following } };
    const viewer = { trace: old }, calls = [];
    const forbidden = () => { throw new Error("Resync must not rebuild terrain or camera"); };
    const ports = { state, viewer, finalizeLiveFlush, trimWatchTrace, LIVE_TRAIL_S: .3,
      performance: { now: () => 0 }, liveCameraController: { begin: forbidden, suspend: forbidden },
      flushWatch: () => calls.push("refresh"), updatePlaybackTime: t => calls.push(t) };
    const apply = new Function(...Object.keys(ports), `${source}; return applyWatchSnapshot;`)(...Object.values(ports));
    await apply({ epoch: 2, status: "live" }, fresh);
    assert.equal(state.trace, old); assert.equal(viewer.trace, old); assert.equal(state.watch.trace, old);
    assert.equal(old.duration, 12); assert.equal(old.lifeEventsByPlayer, undefined);
    assert.equal(state.selectedSegment, 2); assert.equal(state.segmentSelectionMode, "manual");
    assert.equal(state.lastRenderSignature, "same-world");
    assert.equal(state.traceSelectionRevision, 3, "resync must preserve the selected scene's pending asset requests");
    assert.deepEqual(calls, ["refresh", following ? 11.7 : 7]);
    assert.equal(worldObjectsAtTime(old.worldTimeline, 11.7)[0].revealed, true, "backfilled birds must retain earlier zombie activation");
    appendLiveRecord(old, { type: "world_snapshot", t: 12000, complete: true, objects: [] });
    finalizeLiveFlush(old);
    assert.deepEqual(worldObjectsAtTime(old.worldTimeline, 12), [], "confirmed empty world still removes the retained NPC");
  }
});

test("a pending exact-build avatar load survives same-scene resync and is cancelled only by an actual selection change", async () => {
  const assetSource = readFileSync(new URL("../src/app.js", import.meta.url), "utf8")
    .match(/^function syncGameAssetsForTrace\([^]*?^\}/m)[0];
  for (const changeSelection of [false, true]) {
    const old = traceAt(8000), fresh = traceAt(12000);
    const state = { trace: old, usingCompatibleMap: true, traceSelectionRevision: 3, currentTime: 7,
      watch: { kind: "packet", active: true, trace: old, epoch: 2, initializing: false, following: true } };
    let resolveAssets;
    const pendingAssets = new Promise(resolve => { resolveAssets = resolve; });
    const pack = { gameBuildId: "26542162" }, applied = [];
    const viewer = { trace: old, setGameAssetPack: value => applied.push(value) };
    const ports = { state, viewer, finalizeLiveFlush, trimWatchTrace, LIVE_TRAIL_S: .3,
      performance: { now: () => 0 }, flushWatch() {}, updatePlaybackTime() {}, updatePlayerTelemetry() {},
      cachedGameAssetPack: () => pendingAssets };
    const api = new Function(...Object.keys(ports), `${source}\n${assetSource}; return { applyWatchSnapshot, syncGameAssetsForTrace };`)(...Object.values(ports));
    api.syncGameAssetsForTrace(old, state.traceSelectionRevision);
    await api.applyWatchSnapshot({ epoch: 2, status: "live" }, fresh);
    if (changeSelection) { state.traceSelectionRevision++; state.trace = traceAt(20000); }
    resolveAssets(pack); await pendingAssets; await Promise.resolve();
    assert.equal(state.gameAssetPack, changeSelection ? null : pack);
    assert.deepEqual(applied, changeSelection ? [null] : [null, pack]);
    if (!changeSelection) assert.equal(state.gameAssetStatus, "ready");
  }
});

test("epoch, map and build transitions still enter the full map replacement path", async () => {
  for (const change of [old => old.manifest.sceneName = "Level_3", old => old.manifest.gameBuildId = "old-build",
    (_old, state) => state.watch.epoch = 1, (_old, state) => state.usingCompatibleMap = false]) {
    const old = traceAt(8000), fresh = traceAt(12000), viewer = { trace: old };
    const state = { trace: old, usingCompatibleMap: true, watch: { kind: "packet", active: true, trace: old, epoch: 2 } };
    change(old, state);
    const ports = { state, viewer, liveCameraController: { begin() { throw new Error("full-map-path"); } } };
    const apply = new Function(...Object.keys(ports), `${source}; return applyWatchSnapshot;`)(...Object.values(ports));
    await assert.rejects(apply({ epoch: 2 }, fresh), /full-map-path/);
  }
});
