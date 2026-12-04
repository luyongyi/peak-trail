import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import test from "node:test";
import { setLocale } from "../src/i18n.js";
import { createNavigationAttackFeed } from "../src/navigation-attack-feed.js";

function fixture() {
  const doc = { createElement() {
    return { ownerDocument: doc, children: [], dataset: {}, textContent: "", attrs: new Map(),
      setAttribute(key, value) { this.attrs.set(key, value); },
      removeAttribute(key) { delete this[key]; },
      append(...nodes) { for (const node of nodes) { node.parent = this; this.children.push(node); } },
      replaceWith(node) { node.parent = this.parent; this.parent.children[this.parent.children.indexOf(this)] = node; },
      remove() { this.parent.children = this.parent.children.filter(el => el !== this); },
    };
  } };
  const panel = doc.createElement("section");
  const feed = createNavigationAttackFeed(panel);
  return { panel, root: panel.children[0], feed };
}

const target = { targetId: "p2", targetName: "小红", portraitUrl: "data:image/png;base64,red" };
const condor = { ...target, sourceId: 19, kind: "condor", phase: "swooping" };
const frog = { ...target, sourceId: 19, kind: "frog", phase: "pulling" };
const zombie = { ...target, sourceId: 20, kind: "zombie", phase: "targeted" };

test("simultaneous animals use distinct action art, share a target and disappear on release", () => {
  const { panel, root, feed } = fixture();
  assert.equal(root.hidden, true);
  feed.update([frog, condor, zombie, zombie]);
  assert.equal(root.hidden, false);
  assert.equal(root.children.length, 3);
  const [f, c, z] = root.children;
  assert.match(f.children[0].src, /gloom-frog\.png$/); assert.match(f.children[1].src, /tongue\.svg$/);
  assert.match(z.children[0].src, /mushroom-zombie\.png$/); assert.match(z.children[1].src, /teeth\.svg$/);
  assert.match(c.children[0].src, /condor-head\.png$/); assert.match(c.children[1].src, /wing\.png$/);
  feed.update([condor]); assert.deepEqual(root.children, [c]);
  feed.update([{ ...frog, phase: "grounded" }, { ...zombie, targetId: null }, { ...condor, phase: "toString" }]);
  assert.equal(root.children.length, 0);
  assert.equal(root.hidden, true);
  feed.dispose(); assert.equal(panel.children.length, 0);
});

test("a condor switches from wing to talons in the same row, preserves its portrait and exposes the phase", () => {
  const { root, feed } = fixture();
  feed.update([condor]); const [row] = root.children, [, glyph, recipient, description] = row.children;
  const [initial, head, name] = recipient.children;
  assert.equal(head.src, target.portraitUrl); assert.equal(initial.hidden, true); assert.equal(name.textContent, "小红");
  const carry = { ...condor, phase: "carrying" };
  feed.update([carry]); feed.update([carry]);
  assert.equal(root.children[0], row); assert.equal(row.children[1], glyph);
  assert.match(glyph.src, /condor-talons\.png$/); assert.equal(head.src, target.portraitUrl);
  assert.equal(description.textContent, "老鹰抓住小红");
  try {
    setLocale("en", { persist: false }); feed.update([carry]);
    assert.equal(description.textContent, "Condor carrying 小红");
  } finally { setLocale("zh-CN", { persist: false }); }
});

test("a retarget clears the old face until the new player's native portrait arrives", () => {
  const { root, feed } = fixture();
  feed.update([frog]); const row = root.children[0], [initial, head, name] = row.children[2].children;
  const next = { ...frog, targetId: "p4", targetName: "<录>", portraitUrl: null };
  feed.update([next]);
  assert.equal(head.hidden, true); assert.equal(head.src, undefined); assert.equal(initial.textContent, "<");
  assert.equal(name.textContent, "<录>");
  feed.update([{ ...next, portraitUrl: "data:image/png;base64,blue" }]);
  assert.equal(root.children[0], row); assert.equal(head.hidden, false); assert.equal(initial.hidden, true);
  assert.equal(head.src, "data:image/png;base64,blue");
});

test("the zombie teeth snap once per new target and stay still on portrait or nickname updates", () => {
  const { root, feed } = fixture();
  feed.update([zombie]);
  const [row] = root.children, original = row.children[1];
  feed.update([{ ...zombie, targetName: "new nickname", portraitUrl: "new portrait" }]);
  assert.equal(row.children[1], original);
  const retarget = { ...zombie, targetId: "p9" };
  feed.update([retarget]);
  const next = row.children[1];
  assert.notEqual(next, original);
  assert.equal(next.src, original.src);
  feed.update([retarget]);
  assert.equal(root.children[0], row); assert.equal(row.children[1], next);
});

test("all cropped condor portraits match their documented local game asset renders", () => {
  const dir = new URL("../src/map-markers/", import.meta.url);
  const native = JSON.parse(readFileSync(new URL("condor-source.json", dir)));
  for (const icon of native.portraits) {
    const bytes = readFileSync(new URL(icon.file, dir));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), icon.sha256);
  }
});
