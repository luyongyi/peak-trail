const TAU = Math.PI * 2;
const EPS = 1e-7;
const compareText = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const point = (circle, angle) => [circle.x + Math.cos(angle) * circle.radius, circle.z + Math.sin(angle) * circle.radius];
const pointDistance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

function exposedArcs(circle, circles) {
  const covered = [];
  for (const other of circles) {
    if (other === circle) continue;
    const d = distance(circle, other);
    if (d + circle.radius <= other.radius + EPS) return [];
    // Tangencies have no covered arc: touching outlines remain independent.
    if (d >= circle.radius + other.radius - EPS || d + other.radius <= circle.radius + EPS) continue;
    const center = (Math.atan2(other.z - circle.z, other.x - circle.x) + TAU) % TAU;
    const half = Math.acos(Math.max(-1, Math.min(1,
      (circle.radius ** 2 + d ** 2 - other.radius ** 2) / (2 * circle.radius * d))));
    const start = center - half, end = center + half;
    if (start < 0) covered.push([0, end], [start + TAU, TAU]);
    else if (end > TAU) covered.push([start, TAU], [0, end - TAU]);
    else covered.push([start, end]);
  }
  if (!covered.length) return [[0, TAU]];
  covered.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [];
  for (const interval of covered) {
    const last = merged.at(-1);
    if (last && interval[0] <= last[1] + EPS) last[1] = Math.max(last[1], interval[1]);
    else merged.push([...interval]);
  }
  const visible = [];
  let cursor = 0;
  for (const [start, end] of merged) {
    if (start > cursor + EPS) visible.push([cursor, start]);
    cursor = Math.max(cursor, end);
  }
  if (cursor < TAU - EPS) visible.push([cursor, TAU]);
  // Do not create a fake junction at angle zero.
  if (visible.length > 1 && visible[0][0] === 0 && visible.at(-1)[1] === TAU) {
    const first = visible.shift(), last = visible.pop();
    visible.push([last[0], first[1] + TAU]);
  }
  return visible;
}

function signedArea(loop) {
  const origin = loop[0];
  let sum = 0;
  for (let i = 1; i < loop.length; i++) {
    const a = loop[i - 1], b = loop[i];
    sum += (a[0] - origin[0]) * (b[1] - origin[1]) - (b[0] - origin[0]) * (a[1] - origin[1]);
  }
  return sum / 2;
}

function unionLoops(input, segments) {
  // Keep only one of coincident circles, and discard circles contained by one
  // larger circle. Their source markers are retained in the group's metadata.
  const circles = input.filter((circle, index) => !input.some((other, otherIndex) => {
    if (index === otherIndex) return false;
    const d = distance(circle, other);
    return d + circle.radius <= other.radius + EPS
      && (other.radius > circle.radius + EPS || otherIndex < index);
  }));
  const arcs = [], loops = [];
  const sample = (circle, start, end) => {
    const count = Math.max(1, Math.ceil((end - start) / TAU * segments));
    return Array.from({ length: count + 1 }, (_, i) => point(circle, start + (end - start) * i / count));
  };
  for (const circle of circles) for (const [start, end] of exposedArcs(circle, circles)) {
    const points = sample(circle, start, end);
    if (end - start >= TAU - EPS) { points[points.length - 1] = [...points[0]]; loops.push(points); }
    else arcs.push({ circle, start, end, points });
  }
  const remaining = new Set(arcs.map((_, i) => i));
  while (remaining.size) {
    const index = remaining.values().next().value;
    remaining.delete(index);
    let current = arcs[index];
    const loop = current.points.map(p => [...p]);
    while (pointDistance(loop.at(-1), loop[0]) > EPS * 100 && remaining.size) {
      const candidates = [...remaining].filter(i => pointDistance(arcs[i].points[0], loop.at(-1)) <= EPS * 100);
      if (!candidates.length) break;
      // At a degenerate junction follow the clockwise-most continuation,
      // keeping the filled union to the left of its boundary.
      const turn = candidate => Math.atan2(Math.sin(candidate.start - current.end), Math.cos(candidate.start - current.end));
      candidates.sort((a, b) => turn(arcs[a]) - turn(arcs[b]) || a - b);
      const next = candidates[0]; remaining.delete(next); current = arcs[next];
      loop.push(...current.points.slice(1));
    }
    if (pointDistance(loop.at(-1), loop[0]) <= EPS * 100) {
      loop[loop.length - 1] = [...loop[0]];
      // Inner holes run clockwise. The requested display keeps outer rings
      // only, without filling the enclosed area or fabricating a convex hull.
      if (signedArea(loop) > EPS) loops.push(loop);
    }
  }
  return loops;
}

/** Merge only intersecting circles in the same chapter with a bounded TOTAL
 * height span. Height-ordered grouping prevents a 0 -> 5 -> 10 m overlap chain
 * from joining different floors. Output uses Unity world metres; loops are
 * closed and counter-clockwise when viewed in the X/Z plane. */
export function buildWarningContours(markers, { maxHeightSpan = 6, circleSegments = 96 } = {}) {
  const span = Number.isFinite(maxHeightSpan) && maxHeightSpan >= 0 ? maxHeightSpan : 6;
  const segments = Number.isInteger(circleSegments) ? Math.max(16, Math.min(512, circleSegments)) : 96;
  const circles = (Array.isArray(markers) ? markers : []).filter(marker => Array.isArray(marker?.pos)
    && marker.pos.length === 3 && marker.pos.every(value => Number.isFinite(value) && Math.abs(value) <= 1e7)
    && Number.isFinite(marker.warningRadius) && marker.warningRadius > 0 && marker.warningRadius <= 100
    && typeof marker.id === "string" && Number.isInteger(marker.segment) && typeof marker.layerId === "string")
    .map(marker => ({ id: marker.id, x: marker.pos[0], y: marker.pos[1], z: marker.pos[2],
      radius: marker.warningRadius, segment: marker.segment, layerId: marker.layerId }));
  circles.sort((a, b) => a.segment - b.segment || compareText(a.layerId, b.layerId) || a.y - b.y
    || a.x - b.x || a.z - b.z || b.radius - a.radius || compareText(a.id, b.id));
  const groups = [];
  for (const circle of circles) {
    const matches = groups.filter(group => group.segment === circle.segment && group.layerId === circle.layerId
      && circle.y - group.minY <= span + EPS
      && group.circles.some(other => distance(circle, other) <= circle.radius + other.radius + EPS));
    if (!matches.length) {
      groups.push({ segment: circle.segment, layerId: circle.layerId, minY: circle.y, maxY: circle.y, circles: [circle] });
      continue;
    }
    const target = matches[0];
    target.circles.push(circle); target.maxY = circle.y;
    for (const other of matches.slice(1)) {
      target.circles.push(...other.circles); target.minY = Math.min(target.minY, other.minY);
      groups.splice(groups.indexOf(other), 1);
    }
  }
  return { groups: groups.map(group => {
    group.circles.sort((a, b) => a.x - b.x || a.z - b.z || b.radius - a.radius || a.y - b.y || compareText(a.id, b.id));
    const y = group.circles.reduce((sum, circle) => sum + circle.y, 0) / group.circles.length;
    return { memberIds: group.circles.map(circle => circle.id).sort(compareText), segment: group.segment, layerId: group.layerId,
      y, minY: group.minY, maxY: group.maxY,
      loops: unionLoops(group.circles, segments).map(loop => loop.map(p => [p[0], y, p[1]])) };
  }) };
}
