import { parseCaptureId } from "./packet-watch-client.js";
import { watchText } from "./watch-text.js";

const STOPPABLE = new Set(["connecting", "recording"]);

export function createPacketStop({ group, button, buttonLabel, menu, dialog, form, title, description,
  status, cancel, confirm, onAccepted = () => {}, fetchImpl = (...args) => globalThis.fetch(...args) }) {
  let target = null, accepted = false, inFlight = null, message = "";

  function render() {
    group.hidden = target === null;
    button.disabled = accepted;
    buttonLabel.textContent = watchText(accepted ? "Peak_Map 正在退出房间" : "让 Peak_Map 退出房间");
    title.textContent = watchText("让 Peak_Map 退出房间？");
    description.textContent = watchText("队友的实时导航也会结束。已录内容将保存。");
    status.textContent = watchText(message);
    status.hidden = !message;
    cancel.textContent = watchText("取消");
    cancel.disabled = inFlight !== null;
    confirm.textContent = watchText("确认退出");
    confirm.disabled = inFlight !== null || message === "本次导航已结束。";
  }

  function reset() {
    inFlight?.abort();
    inFlight = null;
    message = "";
  }

  button.addEventListener("click", () => {
    if (!target || accepted || dialog.open) return;
    message = "";
    render();
    menu.open = false;
    dialog.showModal();
  });

  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (!target || accepted || confirm.disabled || !dialog.open) return;
    const capture = target, controller = new AbortController();
    const current = () => inFlight === controller && target === capture && dialog.open;
    inFlight = controller;
    message = "Peak_Map 正在退出房间";
    render();
    const deadline = setTimeout(() => controller.abort(), 12_000);
    try {
      const response = await fetchImpl(`/api/navigation/captures/${capture.replace(".", "/")}/leave`, {
        // The map defaults to no-referrer. Send only our origin so the bridge can verify the POST.
        method: "POST", mode: "same-origin", credentials: "omit", referrerPolicy: "origin", signal: controller.signal,
        cache: "no-store", redirect: "error", headers: { Accept: "application/json" },
      });
      if (!current()) return;
      if (!response.ok) {
        const detail = response.status === 409 ? await response.json() : null;
        if (!current()) return;
        if (detail?.code === "capture_not_active") message = "本次导航已结束。";
        else if (response.status === 429) message = "请求过于频繁，请稍后再试。";
        else message = "尚未确认退出，请查看导航状态后重试。";
        return;
      }
      const value = await response.json();
      if (!current()) return;
      if (`${value?.roomCode}.${value?.featureCode}` !== capture) throw new Error("Unexpected capture");
      if (response.status === 200 && value.status === "completed") {
        message = "本次导航已结束。";
        return;
      }
      if (response.status !== 202 || value.status !== "stopping") throw new Error("Unexpected room leave response");
      accepted = true;
      inFlight = null;
      dialog.close();
      render();
      onAccepted();
    } catch {
      if (current()) message = "尚未确认退出，请查看导航状态后重试。";
    } finally {
      clearTimeout(deadline);
      if (current()) {
        inFlight = null;
        render();
      }
    }
  });

  cancel.addEventListener("click", () => dialog.close());
  dialog.addEventListener("cancel", event => { if (inFlight) event.preventDefault(); });
  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    reset();
    if (target && !menu.hidden) menu.querySelector("summary")?.focus();
  });

  return {
    get leaving() { return accepted; },
    update(captureId, captureStatus) {
      const next = STOPPABLE.has(captureStatus) ? parseCaptureId(captureId) : null;
      if (next !== target) {
        target = next;
        accepted = false;
        reset();
        if (dialog.open) dialog.close();
      }
      render();
    },
  };
}
