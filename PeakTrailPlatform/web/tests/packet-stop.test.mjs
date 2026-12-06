import assert from "node:assert/strict";
import test from "node:test";
import { setLocale } from "../src/i18n.js";
import { createPacketStop } from "../src/packet-stop.js";

const roomCode = "PD527J2F", featureCode = "0123456789ABCDEF0123", id = `${roomCode}.${featureCode}`;
const leave = `/api/navigation/captures/${roomCode}/${featureCode}/leave`;
const response = (status, value) => ({ status, ok: status >= 200 && status < 300, json: async () => value });
const stopAccepted = () => response(202, { roomCode, featureCode, status: "stopping" });
const tick = () => new Promise(resolve => setImmediate(resolve));

function fixture(reply = stopAccepted) {
  const names = ["group", "button", "buttonLabel", "menu", "dialog", "form", "title", "description", "status", "cancel", "confirm"];
  const elements = Object.fromEntries(names.map(name => [name, new EventTarget()]));
  const calls = [];
  const summary = { focus() { summary.focused = true; } };
  elements.menu.querySelector = () => summary;
  elements.dialog.showModal = () => { elements.dialog.open = true; };
  elements.dialog.close = () => { elements.dialog.open = false; elements.dialog.dispatchEvent(new Event("close")); };
  const client = createPacketStop({
    ...elements,
    fetchImpl(path, options) {
      calls.push({ path, options });
      return reply(path, options);
    },
  });
  const click = name => elements[name].dispatchEvent(new Event("click"));
  const submit = () => elements.form.dispatchEvent(new Event("submit", { cancelable: true }));
  return { ...elements, client, calls, click, submit, summary };
}

test("leaving navigation requires one explicit confirmation and sends no credentials", async () => {
  const f = fixture();
  for (const status of ["completed", "cancelled", "expired", "stopping"]) {
    f.client.update(id, status);
    assert.equal(f.group.hidden, true);
    f.click("button");
    f.submit();
  }
  assert.equal(f.calls.length, 0);
  f.client.update(id, "recording");
  assert.equal(f.group.hidden, false);
  f.click("button");
  assert.equal(f.dialog.open, true);
  assert.match(f.description.textContent, /队友/);
  f.click("cancel");
  assert.equal(f.calls.length, 0);
  assert.equal(f.summary.focused, true);
  f.click("button");
  f.submit();
  f.submit();
  await tick();
  assert.equal(f.calls.length, 1);
  const [{ path, options }] = f.calls;
  assert.equal(path, leave);
  assert.equal(options.method, "POST");
  assert.equal(options.mode, "same-origin");
  assert.equal(options.referrerPolicy, "origin");
  assert.equal(options.credentials, "omit");
  assert.equal(options.body, undefined);
  assert.equal(f.dialog.open, false);
  f.client.update(id, "recording");
  assert.equal(f.button.disabled, true);
  assert.equal(f.client.leaving, true);
  f.client.update(id, "stopping");
  assert.equal(f.group.hidden, true);
});

test("closing the viewer sends nothing and a recycled room never receives a previous confirmation", async () => {
  let finish;
  const f = fixture(() => new Promise(resolve => { finish = resolve; }));
  f.client.update(id, "recording");
  f.click("button");
  f.client.update(null, null);
  assert.equal(f.dialog.open, false);
  assert.equal(f.calls.length, 0);
  f.client.update(id, "connecting");
  f.click("button");
  f.submit();
  const change = `${roomCode}.00000000000000000000`;
  f.client.update(change, "recording");
  assert.ok(f.calls[0].options.signal.aborted);
  finish(stopAccepted());
  await tick();
  assert.deepEqual(f.calls.map(call => call.path), [leave]);
  assert.equal(f.dialog.open, false);
  assert.equal(f.client.leaving, false);
  assert.equal(f.button.disabled, false);
});

test("unconfirmed requests can be retried and a room ended by a teammate is identified", async () => {
  setLocale("en", { persist: false });
  try {
    const replies = [
      response(503),
      response(202, { roomCode, featureCode: "FFFFFFFFFFFFFFFFFFFF", status: "stopping" }),
      response(409, { code: "capture_not_active" }),
    ];
    const f = fixture(() => replies.shift());
    f.client.update(id, "recording");
    f.click("button");
    for (let i = 0; i < 2; i++) {
      f.submit();
      await tick();
      assert.equal(f.confirm.disabled, false);
      assert.match(f.status.textContent, /unconfirmed/);
    }
    f.submit();
    await tick();
    assert.equal(f.confirm.disabled, true);
    assert.match(f.status.textContent, /session has ended/);
    f.client.update(id, "completed");
    assert.equal(f.dialog.open, false);
    assert.equal(f.group.hidden, true);
  } finally {
    setLocale("zh-CN", { persist: false });
  }
});

test("an already completed capture is acknowledged immediately", async () => {
  const f = fixture(() => response(200, { roomCode, featureCode, status: "completed" }));
  f.client.update(id, "recording");
  f.click("button");
  f.submit();
  await tick();
  assert.equal(f.status.textContent, "本次导航已结束。");
  assert.equal(f.confirm.disabled, true);
  assert.equal(f.client.leaving, false);
  f.submit();
  assert.equal(f.calls.length, 1);
});
