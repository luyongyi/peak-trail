import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = path => readFile(new URL(path, import.meta.url), "utf8");
const [home, mods, guide, record, css] = await Promise.all(
  ["../index.html", "../mods.html", "../guide.html", "../record.html", "../home.css"].map(read));
const release = JSON.parse(await read("../../data/packet-replay/release.json"));

test("all public navigation and download entrypoints use the current Windows package", () => {
  const header = home.match(/<header class="home-header">[\s\S]*?<\/header>/)?.[0];
  const services = home.match(/<nav class="home-services"[^>]*>([\s\S]*?)<\/nav>/);
  assert.doesNotMatch(header, /href="\.\/(?:record|mods)\.html"/);
  assert.ok(services);
  assert.ok(home.indexOf('id="homeLandscape"') < services.index);
  assert.ok(services.index < home.indexOf('<footer class="home-footer">'));
  assert.deepEqual([...services[1].matchAll(/<a[^>]+href="([^"]+)"/g)].map(match => match[1]), ["./record.html"]);
  assert.match(services[0], /aria-labelledby="homeNavigationName"/);
  assert.match(services[1], /id="homeNavigationName">Peak导航<\/strong>/);
  assert.match(services[1], /class="home-service-icon" aria-hidden="true">\s*<svg\b/);
  assert.doesNotMatch(home, /href="(?:\.\/mods\.html|[^"]*peak-packet-replay-windows\.zip)"/);
  assert.match(header, /class="gate-brand"[\s\S]*?id="homeTitle">今日地图<\/h1>[\s\S]*?class="home-actions"/);
  assert.match(home, /<section class="home-route"[^>]*aria-labelledby="homeTitle">/);
  const recordHeader = record.match(/<header class="record-header">[\s\S]*?<\/header>/)?.[0];
  assert.match(recordHeader, /class="record-replay-shortcut" href="\.\/guide\.html#replay"[\s\S]*?Windows 组件[\s\S]*?返回地图/);
  assert.match(guide, /<section id="replay"[\s\S]*?href="\/downloads\/peak-packet-replay-windows\.zip"[\s\S]*?<\/section>/);
  assert.deepEqual([...record.matchAll(/<section\b[^>]*class="panel record-tool\b[^>]*aria-labelledby="([^"]+)"/g)].map(match => match[1]),
    ["navigationHeading", "replaySearchHeading"]);
  assert.match(record, /id="navigationForm"[\s\S]*?id="replaySearchForm"[\s\S]*?id="replaySearchResults"[\s\S]*?id="navigationHistoryPanel"/);
  for (const page of [mods, guide]) {
    assert.ok(page.includes(release.downloadPath));
    assert.match(page, /Windows/);
    assert.match(page, /PEAK 3\.2\.0/);
    for (const match of page.matchAll(/href="([^"#]+)"/g)) {
      if (match[1].includes("downloads/")) assert.equal(match[1].replace(/^\.?\//, ""), release.downloadPath);
    }
  }
  for (const page of [home, mods, guide, record])
    assert.doesNotMatch(page, /downloads\/(?:recorder|memories)\//);
});

test("navigation instructions keep room consent, retention and native replay prerequisites", () => {
  assert.match(record, /征得队友同意/);
  assert.equal((record.match(/data-replay-retention>录像最长保存 7 天/g) || []).length, 2);
  assert.match(guide, /录像最长保存 7 天/);
  assert.match(guide, /data-language-toggle/);
  assert.match(guide, /src="\.\/src\/mods-text\.js"/);
  assert.match(guide, /Windows x64/);
  assert.match(guide, /正版 PEAK 3\.2\.0/);
  assert.match(guide, /回放 3\.1\.0 或 3\.0\.1 录像/);
  assert.match(guide, /PeakPacketReplay\.legacy-maps\.txt/);
  assert.match(guide, /PEAK_Data\\StreamingAssets\\maps/);
  assert.ok(guide.includes('href="https://github.com/luyongyi/peak-trail/releases/download/packet-replay-windows-2026.11.18.4/peak-packet-replay-windows.zip"'));
  assert.ok(guide.includes('href="https://github.com/luyongyi/peak-trail/releases/download/packet-replay-windows-2026.11.09.2/peak-packet-replay-windows.zip"'));
  assert.match(guide, /保持 Steam 登录/);
  assert.match(guide, /退出游戏/);
  assert.match(guide, /BepInEx 5/);
  assert.match(guide, /主菜单按 F8/);
  assert.match(guide, /浏览本地 ZIP/);
  for (const page of [mods, guide, record]) assert.doesNotMatch(page, /Play-Replay\.cmd|独立回放副本|复制本机游戏资源/);
});

test("a fresh page contains no recorded rooms and keeps session identity out of display", () => {
  assert.match(record, /id="navigationHistoryList"[^>]*><\/div>/);
  assert.match(record, /id="navigationFeature" hidden aria-hidden="true"/);
  assert.match(home, /id="gateReplay"[^>]*\bhidden\b[^>]*\bdisabled\b/);
  assert.match(home, /id="communityToggle"[^>]*aria-expanded="false"/);
  assert.match(css, /safe-area-inset-bottom/);
  assert.match(guide, /viewport-fit=cover/);
});

test("room entry shows the Lone Wolf badge and its version-specific character count rule", async () => {
  const note = record.match(/<\/form>\s*<details class="lone-wolf-note">([\s\S]*?)<\/details>/)?.[1];
  assert.ok(note);
  assert.match(note, /<summary>[\s\S]*?使用导航不影响独狼徽章判定[\s\S]*?<\/summary>/);
  assert.match(note, /PEAK 3\.2\.0[\s\S]*?TestWonRun\(\)[\s\S]*?Character\.AllCharacters\.Count == 1/);
  const src = note.match(/<img[^>]* src="(\.\/src\/badges\/[\w-]+\.jpg)"/)?.[1];
  assert.ok(src);
  const icon = await readFile(new URL(`../${src}`, import.meta.url));
  assert.equal(icon.readUInt16BE(0), 0xffd8);
});
