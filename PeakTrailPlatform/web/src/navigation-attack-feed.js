import { tr } from "./i18n.js";
import { MAP_LOOT_FROG_ICON_URL, MAP_LOOT_ZOMBIE_ICON_URL } from "./map-loot-style.js";

const marker = file => new URL(`./map-markers/${file}`, import.meta.url).href;
const teeth = marker("attack-teeth.svg"), tongue = marker("attack-tongue.svg");
const wing = marker("condor-wing.png"), talons = marker("condor-talons.png");
const animals = new Map([
  ["zombie", { portrait: MAP_LOOT_ZOMBIE_ICON_URL, actions: {
    targeted: [teeth, "蘑菇僵尸锁定", "Mushroom zombie targeting"],
  } }],
  ["frog", { portrait: MAP_LOOT_FROG_ICON_URL, actions: {
    pulling: [tongue, "青蛙卷住", "Frog pulling"],
  } }],
  ["condor", { portrait: marker("condor-head.png"), actions: {
    swooping: [wing, "老鹰俯冲", "Condor swooping at"],
    carrying: [talons, "老鹰抓住", "Condor carrying"],
  } }],
]);

export function createNavigationAttackFeed(panel) {
  const doc = panel.ownerDocument;
  const rows = new Map();
  const element = (tag, name) => {
    const el = doc.createElement(tag);
    el.className = name;
    return el;
  };
  const image = (name, src) => {
    const img = element("img", name);
    img.alt = "";
    img.draggable = false;
    if (src) img.src = src;
    return img;
  };

  const feed = element("div", "navigation-attack-feed");
  feed.hidden = true;
  feed.setAttribute("role", "status");
  feed.setAttribute("aria-atomic", "false");
  panel.append(feed);

  function createRow(kind, animal) {
    const el = element("div", "navigation-attack-row");
    el.dataset.kind = kind;
    const action = image("navigation-attack-action");
    const recipient = element("span", "navigation-attack-recipient");
    const head = image("navigation-attack-head");
    const initial = element("span", "navigation-attack-initial");
    const name = element("span", "navigation-attack-name");
    const label = element("span", "navigation-attack-description");
    recipient.setAttribute("aria-hidden", "true");
    recipient.append(initial, head, name);
    const portrait = image("navigation-attack-animal", animal.portrait);
    let timer = null;
    if (kind === "zombie") {
      const attacker = element("span", "navigation-attack-source");
      timer = element("span", "navigation-attack-timer");
      timer.setAttribute("role", "timer");
      timer.setAttribute("aria-live", "off");
      timer.hidden = true;
      attacker.append(portrait, timer);
      el.append(attacker);
    } else {
      el.append(portrait);
    }
    el.append(action, recipient, label);
    feed.append(el);
    return { el, action, head, initial, name, label, timer, seconds: null, portraitUrl: null };
  }

  // Each update is a snapshot. Keep DOM identity for repeated telemetry and
  // late-arriving portraits so a continuous lock plays its entrance only once.
  function update(attacks) {
    const present = new Set();
    for (const attack of attacks) {
      const animal = animals.get(attack.kind);
      const action = animal && Object.hasOwn(animal.actions, attack.phase) && animal.actions[attack.phase];
      if (!action || attack.sourceId == null || !attack.targetId) continue;
      const key = `${attack.kind}:${attack.sourceId}`;
      if (present.has(key)) continue;
      present.add(key);
      let row = rows.get(key);
      if (!row) {
        row = createRow(attack.kind, animal);
        rows.set(key, row);
      }
      if (row.el.dataset.phase !== attack.phase) {
        row.el.dataset.phase = attack.phase;
        row.action.src = action[0];
      }
      if (attack.kind === "zombie" && row.targetId != null && row.targetId !== attack.targetId) {
        const teeth = image("navigation-attack-action", action[0]);
        row.action.replaceWith(teeth);
        row.action = teeth;
      }
      row.targetId = attack.targetId;
      if (row.timer) {
        const seconds = Number.isFinite(attack.remainingSeconds) && attack.remainingSeconds >= 0
          ? Math.ceil(attack.remainingSeconds) : null;
        const label = tr("距僵尸可被击倒的时间", "Time until the zombie is vulnerable to knockdown");
        if (seconds !== row.seconds || row.timer.title !== label) {
          row.seconds = seconds;
          row.timer.hidden = seconds === null;
          if (seconds === null) row.timer.textContent = "";
          else if (seconds === 0) row.timer.textContent = tr("可击倒", "Vulnerable");
          else row.timer.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
          row.timer.title = label;
          row.timer.setAttribute("aria-label", seconds === 0 ? tr("僵尸现在可被击倒", "Zombie vulnerable to knockdown") : label);
        }
      }
      const name = attack.targetName || String(attack.targetId);
      const description = tr(`${action[1]}${name}`, `${action[2]} ${name}`);
      if (row.label.textContent !== description) row.label.textContent = description;
      if (row.name.textContent !== name) {
        row.name.textContent = name;
        row.initial.textContent = Array.from(name)[0];
      }
      const portraitUrl = attack.portraitUrl || "";
      if (row.portraitUrl !== portraitUrl) {
        row.portraitUrl = portraitUrl;
        if (portraitUrl) row.head.src = portraitUrl;
        else row.head.removeAttribute("src");
        row.head.hidden = !portraitUrl;
        row.initial.hidden = Boolean(portraitUrl);
      }
    }
    for (const [key, row] of rows) {
      if (present.has(key)) continue;
      row.el.remove();
      rows.delete(key);
    }
    feed.hidden = rows.size === 0;
  }

  return { update, dispose() { rows.clear(); feed.remove(); } };
}
