import * as i18n from "../src/i18n.js";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { classifyRouteSegment, normalizeRoute, routeSegmentName } from "../src/map-route.js";

// Run the production navigation functions with small DOM/viewer ports, without
// booting the page, downloading assets or creating a WebGL context.
const source = await readFile(new URL("../src/app.js", import.meta.url), "utf8");
const names = ["asSegment", "segmentChineseBase", "segmentDisplayName", "collectSegmentOptions",
  "defaultSegment", "overviewSegmentOptions", "adjacentSegment", "renderSegmentNavigation",
  "populateSegmentControls", "chooseSegment", "syncSegmentToPlayback"];
function appFunction(name) {
  const match = source.match(new RegExp(`^function ${name}\\([^]*?^\\}`, "m"));
  assert.ok(match, `app.js declares ${name}`);
  return match[0];
}
function node() {
  const classes = new Set();
  return {
    hidden: false, value: "", textContent: "", children: [],
    classList: { contains: (name) => classes.has(name), remove: (name) => classes.delete(name),
      add: (name) => classes.add(name), toggle: (name, active) => active ? classes.add(name) : classes.delete(name) },
    setAttribute() {}, replaceChildren() { this.children = []; }, append(child) { this.children.push(child); },
  };
}
function fixture(branch = "swamp-temple") {
  const finale = branch === "swamp-temple" ? "Swamp" : "Volcano";
  const ids = { Shore: 0, Roots: 7, Alpine: 2, Swamp: 8, Volcano: 3, Void: 17 };
  const layers = ["Shore", "Roots", "Alpine", finale, finale, "Void"].map((biome, segment) => ({
    segment, biome, biomeId: ids[biome], name: `${biome}_Segment`,
  }));
  const route = normalizeRoute({ branch, segments: layers.map((layer) => ({ ...layer, index: layer.segment })) });
  const state = {
    mapPack: { mapPackId: "map", gameBuildId: "25306743", layers }, usingCompatibleMap: true,
    routeView: { route, source: "map", hiddenSegments: new Set() },
    segmentOptions: [], segmentTimeline: [], selectedSegment: 4, segmentSelectionMode: "manual",
    segmentMapStatuses: new Map(), currentTime: 0, trace: null,
  };
  const elements = Object.fromEntries(["segmentNavigator", "segmentOrdinal", "segmentName", "inspectorStageTools",
    "routeSummary", "previousSegmentButton", "nextSegmentButton", "followSegmentButton",
    "segmentLoadStatus", "layerSelect"].map((key) => [key, node()]));
  const selected = [];
  const ports = {
    ...i18n,
    state, elements, classifyRouteSegment, routeSegmentName, document: { createElement: node },
    viewer: { setActiveSegment: (segment) => selected.push(segment), setViewIntent() {} },
    segmentAtTime: () => state.segmentTimeline[0]?.segment ?? null,
    selectedSegmentStatus: () => ({ status: "ready", text: "已就绪" }),
    updateSceneMeta() {}, markSegmentTransition() {}, updateWorldTelemetry() {},
    syncCommunityContext() {},
  };
  const labels = source.match(/const SEGMENT_NAMES_ZH = new Map\(\[[^]*?\]\);/)[0];
  const api = new Function(...Object.keys(ports), `${labels}\n${names.map(appFunction).join("\n")}\nreturn { ${names.join(",")} };`)(...Object.values(ports));
  api.populateSegmentControls();
  return { api, state, elements, selected };
}

test("navigation arrows wrap in both directions, pin the observed teammate at the playhead, and never change stage", () => {
  const trace = { participants: [{ id: "a", nickname: "Scout" }, { id: "b", nickname: "Scout" },
    { id: "gone" }, { id: "c", nickname: "Third" }, { id: "observer", isCollector: true }] };
  const state = { watch: { active: true, trace, kind: "packet", status: "ended" }, trace };
  const current = new Set(["a", "b", "c", "observer"]);
  const viewer = { trace, followTargetId: null, canFollowPlayer(id) { return current.has(id); },
    lockFollowTarget(id) { this.followTargetId = id; } };
  const nodes = new Map();
  const $ = id => { if (!nodes.has(id)) nodes.set(id, node()); return nodes.get(id); };
  const airportPlayers = { followTargetId: null, followablePlayers: () => [trace.participants[0]], focus(id) { this.followTargetId = id; } };
  const ports = { state, viewer, $, airportPlayers, tr: i18n.tr, elements: { segmentName: { textContent: "雾沼" } } };
  const methods = ["adjacentPlayer", "roomPlayerSelection", "syncRoomPlayerNavigator", "stepRoomPlayer"];
  const api = new Function(...Object.keys(ports), `${methods.map(appFunction).join("\n")}\nreturn { ${methods} };`)(...Object.values(ports));
  api.syncRoomPlayerNavigator();
  assert.equal($("watchPlayerName").textContent, "选择队员");
  api.stepRoomPlayer(-1); assert.equal(viewer.followTargetId, "c");
  api.stepRoomPlayer(1); assert.equal(viewer.followTargetId, "a");
  api.stepRoomPlayer(1); assert.equal(viewer.followTargetId, "b", "duplicate names keep independent identities");
  assert.equal($("watchPlayerOrdinal").textContent, "雾沼 · 2/3");
  current.delete("b"); current.delete("c"); api.stepRoomPlayer(-1);
  assert.equal(viewer.followTargetId, "a");
  assert.equal($("watchPreviousTeammate").disabled, true);
  current.delete("a"); api.syncRoomPlayerNavigator();
  assert.equal($("watchPlayerName").textContent, "等待队员位置");
  assert.equal($("watchNextTeammate").disabled, true);
  state.watch.trace = null; state.watch.airport = state.watch.airportModelAvailable = true;
  state.watch.status = "waiting"; api.stepRoomPlayer(1);
  assert.equal(airportPlayers.followTargetId, "a"); assert.equal($("watchPlayerOrdinal").textContent, "机场 · 1/1");
  state.watch.active = false; api.syncRoomPlayerNavigator(); assert.equal($("watchPlayerNavigator").hidden, true);
});

test("both verified branch finales identify their shared summit without creating a new layer", () => {
  for (const [branch, expected] of [["swamp-temple", "城塞 · 含顶峰"], ["volcano-kiln", "熔炉 · 含顶峰"]]) {
    for (const build of ["25306743", "25739797", "26134529"]) {
      const f = fixture(branch);
      f.state.mapPack.gameBuildId = build;
      f.api.renderSegmentNavigation();
      assert.equal(f.elements.segmentName.textContent, expected);
      assert.equal(f.elements.segmentOrdinal.textContent, "第 5 / 5 关");
      assert.deepEqual(f.state.segmentOptions.map((entry) => entry.segment), [0, 1, 2, 3, 4, 5]);
      assert.equal(f.elements.nextSegmentButton.disabled, false);
      assert.equal(f.elements.nextSegmentButton.title, "浏览额外区域：天底（并非固定下一关）");
      assert.equal(f.api.adjacentSegment(f.state.segmentOptions, 4, 1).segment, 5);
    }
  }
});

test("future or missing build evidence does not extend the verified shared-summit mapping", () => {
  for (const gameBuildId of ["999", undefined]) {
    const f = fixture();
    f.state.mapPack.gameBuildId = gameBuildId;
    f.api.renderSegmentNavigation();
    assert.equal(f.elements.segmentName.textContent, "城塞");
  }
});

test("the verified 26155610 static-map build retains its shared-summit labels", () => {
  const f = fixture();
  f.state.mapPack.gameBuildId = "26155610";
  f.api.renderSegmentNavigation();
  assert.equal(f.elements.segmentName.textContent, "城塞 · 含顶峰");
});

test("recorded route uses its recording build, independently of the loaded map build", () => {
  const f = fixture();
  f.state.routeView.source = "recorded";
  f.state.trace = { manifest: { gameBuildId: "999" } };
  f.api.renderSegmentNavigation();
  assert.equal(f.elements.segmentName.textContent, "城塞");
  f.state.trace.manifest.gameBuildId = "25306743";
  f.state.mapPack.gameBuildId = "999";
  f.api.renderSegmentNavigation();
  assert.equal(f.elements.segmentName.textContent, "城塞 · 含顶峰");
});

test("Nadir can be selected and navigated back from while staying outside the mountain overview", () => {
  const f = fixture();
  f.api.chooseSegment(5, "manual");
  assert.deepEqual(f.selected, [5]);
  assert.equal(f.elements.segmentName.textContent, "天底");
  assert.equal(f.elements.segmentOrdinal.textContent, "额外区域");
  assert.equal(f.elements.previousSegmentButton.disabled, false);
  assert.equal(f.elements.nextSegmentButton.disabled, true);
  assert.equal(f.api.adjacentSegment(f.state.segmentOptions, 5, -1).segment, 4);
  assert.equal(f.api.adjacentSegment(f.state.segmentOptions, 5, 1), undefined);
  assert.deepEqual(f.api.overviewSegmentOptions().map((entry) => entry.segment), [0, 1, 2, 3, 4]);
  assert.match(f.elements.layerSelect.children.find((option) => option.value === "5").textContent, /^额外区域 · 天底/);
});

test("automatic selection follows recorded Nadir data and does not infer arrival from the route", () => {
  const f = fixture();
  f.state.segmentSelectionMode = "auto";
  f.state.segmentTimeline = [{ t: 0, segment: 4 }];
  f.api.syncSegmentToPlayback();
  assert.equal(f.state.selectedSegment, 4);
  f.state.segmentTimeline = [{ t: 0, segment: 5 }];
  f.api.syncSegmentToPlayback();
  assert.equal(f.state.selectedSegment, 5);
  assert.equal(f.elements.segmentName.textContent, "天底");
});

test("extra-area classification uses actual biomes and keeps chapter ordinals correct at any array position", () => {
  const f = fixture();
  f.state.routeView.route = null;
  f.state.mapPack.layers = [
    { segment: 0, biome: "Void", biomeId: 17, name: "Void" },
    { segment: 5, biome: "Shore", biomeId: 0, name: "Shore" },
    { segment: 6, biome: "Roots", biomeId: 7, name: "Roots" },
  ];
  f.state.selectedSegment = 5;
  f.api.populateSegmentControls();
  assert.deepEqual(f.state.segmentOptions.map((entry) => entry.isVoid), [true, false, false]);
  assert.match(f.elements.layerSelect.children[2].textContent, /^第 1 关 · 海岸/);
  assert.equal(f.elements.segmentOrdinal.textContent, "第 1 / 2 关");
  assert.equal(f.api.adjacentSegment(f.state.segmentOptions, 6, 1).segment, 0);
  assert.equal(f.api.adjacentSegment(f.state.segmentOptions, 0, -1).segment, 6);
});

test("unknown branch and contradictory biome metadata do not claim a summit or Nadir", () => {
  const f = fixture();
  f.state.routeView.route = normalizeRoute({ segments: [{ index: 4, biome: "Swamp", biomeId: 3, name: "Unknown" }] });
  assert.equal(f.api.segmentChineseBase({ segment: 4, biome: "Swamp" }), "第五关（分支未确认）");
  f.state.routeView.route = null;
  f.state.mapPack.layers = [{ segment: 5, biome: "Void", biomeId: 5, name: "Unknown" }];
  f.api.populateSegmentControls();
  assert.equal(f.state.segmentOptions[0].isVoid, false);
  assert.doesNotMatch(f.elements.segmentName.textContent, /天底|顶峰/);
});

test("overview previous/next return to mountain endpoints and empty navigation stays empty", () => {
  const f = fixture();
  assert.equal(f.api.adjacentSegment(f.state.segmentOptions, null, -1).segment, 4);
  assert.equal(f.api.adjacentSegment(f.state.segmentOptions, null, 1).segment, 0);
  assert.equal(f.api.adjacentSegment(f.state.segmentOptions, 0, -1), undefined);
  assert.equal(f.api.adjacentSegment([], null, 1), undefined);
});

test("English navigation retains game area names and counts each chapter exactly once", () => {
  i18n.setLocale("en", { persist: false });
  try {
    const f = fixture();
    assert.equal(f.elements.segmentName.textContent, "THE CITADEL · includes PEAK");
    assert.equal(f.elements.segmentOrdinal.textContent, "Stage 5 / 5");
    const options = f.elements.layerSelect.children;
    assert.match(options[1].textContent, /^Stage 1 · SHORE/);
    assert.match(options[5].textContent, /^Stage 5 · THE CITADEL/);
    assert.match(options[6].textContent, /^Extra area · NADIR/);
    assert.equal(f.state.selectedSegment, 4);
    assert.deepEqual(f.selected, []);
  } finally { i18n.setLocale("zh-CN", { persist: false }); }
});
