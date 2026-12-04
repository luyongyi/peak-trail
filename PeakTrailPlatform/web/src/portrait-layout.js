const finite = (value, fallback) => Number.isFinite(Number(value)) ? Number(value) : fallback;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export const GROUP_RADIUS_METERS = 4;

/** Native metre positions decide proximity, independently of map height scaling.
 * Every pair in a group must be close: a chain cannot swallow distant players.
 * Projected entries also need overlapping portraits, so zooming in separates them. */
export function clusterPlayerEntries(entries, radius = GROUP_RADIUS_METERS) {
  const clusters = [...(entries || [])].sort((a, b) => String(a.id).localeCompare(String(b.id))).map(entry => [entry]);
  const limit = Math.max(0, finite(radius, GROUP_RADIUS_METERS));
  const validPosition = entry => Array.isArray(entry?.pos) && entry.pos.length === 3 && entry.pos.every(Number.isFinite);
  const pairDistance = (a, b) => {
    if (!validPosition(a) || !validPosition(b)) return Infinity;
    const distance = Math.hypot(...a.pos.map((value, axis) => value - b.pos[axis]));
    if (distance > limit) return Infinity;
    const projected = [a.x, a.y, a.size, b.x, b.y, b.size];
    if (projected.every(Number.isFinite)
      && Math.hypot(a.x - b.x, a.y - b.y) > (a.size + b.size) / 2 + 4) return Infinity;
    return distance;
  };
  for (;;) {
    let best = null;
    for (let i = 0; i < clusters.length; i += 1) {
      for (let j = i + 1; j < clusters.length; j += 1) {
        const distance = Math.max(...clusters[i].flatMap(a => clusters[j].map(b => pairDistance(a, b))));
        if (Number.isFinite(distance) && (!best || distance < best.distance)) best = { i, j, distance };
      }
    }
    if (!best) return clusters;
    clusters[best.i].push(...clusters[best.j]);
    clusters.splice(best.j, 1);
  }
}

/** Project a modest 2.4 m marker into CSS pixels, with readable but compact limits. */
export function portraitScreenSize(depth, viewportHeight, { fov = 38, zoom = 1 } = {}) {
  const pixels = Math.max(1, finite(viewportHeight, 1)) * 2.4 * Math.max(.01, finite(zoom, 1))
    / (2 * Math.tan(clamp(finite(fov, 38), 1, 179) * Math.PI / 360) * Math.max(.01, finite(depth, 10000)));
  return clamp(pixels, 14, 32);
}

// Use homogeneous coordinates before the perspective divide so a player behind
// the eye still points to the correct side. Pixels account for the screen aspect.
export function projectNavigationPortrait(clipX, clipY, clipW, width, height, size = 28, forceEdge = false) {
  if (!(width > 0 && height > 0) || !Number.isFinite(clipX + clipY + clipW)) return null;
  const cx = width / 2, cy = height / 2;
  if (!forceEdge && clipW > 0 && Math.abs(clipX) <= clipW && Math.abs(clipY) <= clipW) {
    return { x: cx * (1 + clipX / clipW), y: cy * (1 - clipY / clipW), edge: null, angle: 0 };
  }
  let dx = clipX * cx, dy = -clipY * cy;
  if (Math.abs(dx) + Math.abs(dy) < .000001) {
    if (clipW === 0) return null; // A point exactly at the eye has no bearing.
    dx = 0; dy = clipW < 0 ? 1 : -1;
  }
  const inset = size / 2 + 12; // Space for the outward arrow and stroke.
  const rx = Math.max(.01, cx - inset), ry = Math.max(.01, cy - inset);
  const horizontal = Math.abs(dx) / rx >= Math.abs(dy) / ry;
  const scale = horizontal ? rx / Math.abs(dx) : ry / Math.abs(dy);
  return { x: cx + scale * dx, y: cy + scale * dy,
    edge: horizontal ? (dx < 0 ? "left" : "right") : (dy < 0 ? "top" : "bottom"),
    angle: Math.atan2(dy, dx) * 180 / Math.PI };
}

export function setPortraitEdge(element, { edge, angle }) {
  if (edge) {
    if (element.dataset.edge !== edge) element.dataset.edge = edge;
    element.style.setProperty("--edge-angle", `${Math.round(angle)}deg`);
  } else if (element.dataset.edge !== undefined) delete element.dataset.edge;
}

const obstacleCache = new WeakMap();
export function navigationPortraitObstacles(overlay) {
  const panel = overlay?.parentElement;
  if (!panel?.querySelectorAll) return [];
  // The HUD and controls change far less often than the 3D camera. Only read
  // their layout when edge portraits exist, never once per player or frame.
  const now = performance.now(), previous = obstacleCache.get(overlay);
  if (previous && now < previous.until) return previous.rects;
  const origin = overlay.getBoundingClientRect(), rects = [];
  const view = overlay.ownerDocument?.defaultView;
  if (view) {
    const css = view.getComputedStyle(overlay);
    const inset = side => parseFloat(css.getPropertyValue(`--portrait-safe-${side}`)) || 0;
    const left = inset("left") - origin.left, right = origin.right - (view.innerWidth - inset("right"));
    const top = inset("top") - origin.top, bottom = origin.bottom - (view.innerHeight - inset("bottom"));
    if (left > 0) rects.push({ left: 0, right: left, top: 0, bottom: origin.height });
    if (right > 0) rects.push({ left: origin.width - right, right: origin.width, top: 0, bottom: origin.height });
    if (top > 0) rects.push({ left: 0, right: origin.width, top: 0, bottom: top });
    if (bottom > 0) rects.push({ left: 0, right: origin.width, top: origin.height - bottom, bottom: origin.height });
  }
  for (const control of panel.querySelectorAll("#watchPlayerNavigator, #playerHud, .camera-touch-controls")) {
    const rect = control.getBoundingClientRect();
    if (rect.width && rect.height) rects.push({ left: rect.left - origin.left, top: rect.top - origin.top,
      right: rect.right - origin.left, bottom: rect.bottom - origin.top });
  }
  obstacleCache.set(overlay, { rects, until: now + 250 });
  return rects;
}

// Fit edge neighbours along the border in bearing order, including several
// players at exactly the same bearing. Arrows keep pointing at their own target.
function layoutEdgePortraits(entries, { width, height, obstacles = [] }) {
  const positions = [];
  for (const edge of ["top", "bottom", "left", "right"]) {
    const horizontal = edge === "top" || edge === "bottom", axis = horizontal ? "x" : "y";
    const group = entries.filter(entry => entry.edge === edge)
      .sort((a, b) => a[axis] - b[axis] || a.id.localeCompare(b.id));
    if (!group.length) continue;
    const maxSize = Math.max(...group.map(entry => entry.size)), length = horizontal ? width : height;
    // Top/bottom portraits own the corners so the side portraits can never cover them.
    const margin = Math.min(length / 2, maxSize / 2 + 12 + (horizontal ? 0 : maxSize + 4));
    const gap = Math.min(maxSize + 4, (length - margin * 2) / Math.max(1, group.length - 1));
    const fromStart = [], fromEnd = [];
    for (let i = 0; i < group.length; i++) {
      fromStart[i] = Math.max(group[i][axis], i ? fromStart[i - 1] + gap : margin);
    }
    for (let i = group.length - 1; i >= 0; i--) {
      fromEnd[i] = Math.min(group[i][axis], i < group.length - 1 ? fromEnd[i + 1] - gap : length - margin);
    }
    for (const [i, entry] of group.entries()) {
      const along = clamp((fromStart[i] + fromEnd[i]) / 2, margin + i * gap,
        length - margin - (group.length - 1 - i) * gap);
      const x0 = horizontal ? along : entry.x, y0 = horizontal ? entry.y : along;
      const { x, y } = avoidEdgeControls(x0, y0, entry.size, width, height, obstacles, positions);
      positions.push({ ...entry, left: clamp(x - entry.size / 2, 0, Math.max(0, width - entry.size)),
        top: clamp(y - entry.size / 2, 0, Math.max(0, height - entry.size)) });
    }
  }
  return positions;
}

function avoidEdgeControls(x, y, size, width, height, obstacles, placed) {
  const pad = size / 2 + 10;
  const hits = (cx, cy) => obstacles.some(r => cx + pad > r.left && cx - pad < r.right && cy + pad > r.top && cy - pad < r.bottom)
    || placed.some(p => Math.abs(cx - p.left - p.size / 2) < (size + p.size) / 2
      && Math.abs(cy - p.top - p.size / 2) < (size + p.size) / 2);
  if (!hits(x, y)) return { x, y };
  // Try the sides and corners of the actual controls. A full-width HUD shifts
  // the cue upwards; a full-height phone notch shifts it horizontally.
  const xs = [x], ys = [y];
  for (const r of obstacles) { xs.push(r.left - pad, r.right + pad); ys.push(r.top - pad, r.bottom + pad); }
  for (const p of placed) {
    xs.push(p.left - size / 2 - 2, p.left + p.size + size / 2 + 2);
    ys.push(p.top - size / 2 - 2, p.top + p.size + size / 2 + 2);
  }
  let best = { x, y }, distance = Infinity;
  for (const cx of xs) for (const cy of ys) {
    const cost = (cx - x) ** 2 + (cy - y) ** 2;
    if (cost >= distance || cx < pad || cy < pad || cx > width - pad || cy > height - pad || hits(cx, cy)) continue;
    best = { x: cx, y: cy }; distance = cost;
  }
  return best;
}

/** Keep natural overlaps and fan out near-identical pixels so every portrait
 * still has a visible edge. Player positions and camera anchors are untouched. */
export function layoutNavigationPortraits(entries, viewport) {
  const { width, height } = viewport;
  const stacks = new Map();
  const edges = [];
  for (const entry of entries) {
    if (entry.edge) { edges.push(entry); continue; }
    const key = `${Math.round(entry.x / 4)}:${Math.round(entry.y / 4)}`;
    const stack = stacks.get(key);
    if (stack) stack.push(entry);
    else stacks.set(key, [entry]);
  }
  const placed = [...stacks.values()].flatMap(stack => {
    const maxSize = Math.max(...stack.map(entry => entry.size));
    const span = Math.min(24, (stack.length - 1) * 8, Math.max(0, width - maxSize));
    const center = stack.reduce((sum, entry) => sum + entry.x, 0) / stack.length;
    const inset = (maxSize + span) / 2;
    const stackCenter = width < 2 * inset ? width / 2 : clamp(center, inset, width - inset);
    return stack.sort((a, b) => a.id.localeCompare(b.id)).map((entry, index) => ({
      ...entry,
      left: clamp(stackCenter + (stack.length > 1 ? span * (index / (stack.length - 1) - .5) : 0) - entry.size / 2,
        0, Math.max(0, width - entry.size)),
      top: clamp(entry.y - entry.size / 2, 0, Math.max(0, height - entry.size)),
    }));
  });
  return edges.length ? placed.concat(layoutEdgePortraits(edges, viewport)) : placed;
}

/** Deterministic, small-group label layout. Anchors stay untouched for leader lines. */
export function layoutPortraitLabels(anchors, viewport, { gap = 6, padding = 4, anchorGap = 8, maxDisplacement = Infinity } = {}) {
  const width = Math.max(1, finite(viewport?.width, 1));
  const height = Math.max(1, finite(viewport?.height, 1));
  const edge = clamp(finite(padding, 4), 0, (Math.min(width, height) - 1) / 2);
  const spacing = Math.max(0, finite(gap, 6));
  const displacement = Math.max(0, finite(maxDisplacement, Infinity));
  const placed = [];
  const sorted = [...anchors].sort((a, b) => String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0);
  for (const anchor of sorted) {
    const w = clamp(finite(anchor.width, 42), 1, width - edge * 2);
    const h = clamp(finite(anchor.height, 60), 1, height - edge * 2);
    const anchorX = finite(anchor.x, width / 2);
    const anchorY = finite(anchor.y, height / 2);
    const maxX = width - edge - w;
    const maxY = height - edge - h;
    const initialX = clamp(anchorX - w / 2, edge, maxX);
    const initialY = clamp(anchorY - h - Math.max(0, finite(anchorGap, 8)), edge, maxY);
    // Existing rectangle edges give exact non-overlapping alternatives without
    // a pixel search, force simulation, animation state or input-order jitter.
    const xs = new Set([initialX, edge, maxX]);
    const ys = new Set([initialY, edge, maxY]);
    if (Number.isFinite(displacement)) {
      xs.add(clamp(initialX - displacement, edge, maxX));
      xs.add(clamp(initialX + displacement, edge, maxX));
      ys.add(clamp(initialY - displacement, edge, maxY));
      ys.add(clamp(initialY + displacement, edge, maxY));
    }
    for (const other of placed) {
      xs.add(clamp(other.left - w - spacing, edge, maxX));
      xs.add(clamp(other.left + other.width + spacing, edge, maxX));
      ys.add(clamp(other.top - h - spacing, edge, maxY));
      ys.add(clamp(other.top + other.height + spacing, edge, maxY));
    }
    let best = null;
    for (const left of xs) for (const top of ys) {
      if (Math.hypot(left - initialX, top - initialY) > displacement + 1e-6) continue;
      let overlap = 0;
      for (const other of placed) {
        const x = Math.max(0, Math.min(left + w + spacing, other.left + other.width + spacing)
          - Math.max(left, other.left));
        const y = Math.max(0, Math.min(top + h + spacing, other.top + other.height + spacing)
          - Math.max(top, other.top));
        overlap += x * y;
      }
      const distance = (left - initialX) ** 2 + (top - initialY) ** 2 * 1.2;
      const candidate = { left, top, overlap, distance };
      if (!best || overlap < best.overlap || (overlap === best.overlap && (distance < best.distance
        || (distance === best.distance && (top < best.top || (top === best.top && left < best.left)))))) {
        best = candidate;
      }
    }
    placed.push({ id: anchor.id, left: best.left, top: best.top, width: w, height: h, anchorX, anchorY });
  }
  return placed;
}
