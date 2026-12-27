import { kilnPeakSupportData } from "./kiln-peak-support-data.js";

import { kilnGeometry32 } from "./kiln-peak-support-data-32.js";

const geometryHashes = new Map([[kilnPeakSupportData.buildId,new Set(kilnPeakSupportData.geometrySha256)],
  ["27441198",new Set(kilnGeometry32)]]);

/** Match native source renderer identity, never all rocks sharing a material. */
export function kilnPeakSupports(layer, buildId, document) {
  if (layer?.segment !== 4 || !geometryHashes.get(String(buildId))?.has(layer.geometrySha256?.toLowerCase())) return null;
  const names = document.nodes?.map(node => document.meshes?.[node.mesh]?.name) || [];
  const cutY = kilnPeakSupportData.platformMinY - kilnPeakSupportData.collarDepth;
  return {
    cutY,
    matches(nodeIndex, matrix) {
      const values = matrix.elements || matrix;
      return kilnPeakSupportData.templates.some(source => source.meshName === names[nodeIndex]
        && source.matrix.every((value, index) => Number.isFinite(values[index])
          && Math.abs(value - values[index]) <= (index >= 12 && index <= 14 ? 0.0003 : 0.00001)));
    },
  };
}

/** Physically split the eleven audited summit supports. Both pieces together are
 * the original surface, so the previous chapter keeps its complete backdrop.
 * Compact referenced vertices only: Unity static batches can share enormous
 * position/UV buffers with unrelated renderers. CPU picking sees the same cut
 * as rendering, and no per-frame shader or geometry work is needed. */
export function partitionKilnPeakSupport(THREE, geometry, worldMatrix, cutY) {
  const index = geometry.getIndex(), position = geometry.getAttribute("position");
  const count = index?.count ?? position?.count ?? 0;
  if (!position || geometry.groups.length || geometry.drawRange.start !== 0
      || geometry.drawRange.count < count || count % 3
      || Object.keys(geometry.morphAttributes).length
      || Object.values(geometry.attributes).some(attribute => attribute.isInstancedBufferAttribute)) return [{ geometry }];
  const e = worldMatrix.elements, distances = new Map();
  const sourceIndex = i => index ? index.getX(i) : i;
  const distance = i => {
    if (!distances.has(i)) distances.set(i, e[1] * position.getX(i) + e[5] * position.getY(i)
      + e[9] * position.getZ(i) + e[13] - cutY);
    return distances.get(i);
  };
  let below = false, above = false;
  for (let i = 0; i < count; i++) {
    const d = distance(sourceIndex(i)); below ||= d < 0; above ||= d >= 0;
  }
  if (!below || !above) return [{ geometry, kilnPeakCollar: !below, kilnPeakSupport: below }];

  const attributes = Object.entries(geometry.attributes), values = attributes.map(() => []);
  const vertices = new Map(), lower = [], upper = [];
  const append = (key, a, b = a, t = 0) => {
    if (vertices.has(key)) return vertices.get(key);
    const next = vertices.size;
    attributes.forEach(([name, attribute], at) => {
      for (let component = 0; component < attribute.itemSize; component++) {
        const av = attribute.getComponent(a, component), bv = attribute.getComponent(b, component);
        values[at].push(av + (bv - av) * t);
      }
    });
    vertices.set(key, next); return next;
  };
  const original = i => append(`v${i}`, i);
  const intersection = (a, b) => {
    if (distance(a) === 0) return original(a);
    if (distance(b) === 0) return original(b);
    if (a > b) [a, b] = [b, a];
    return append(`e${a}:${b}`, a, b, distance(a) / (distance(a) - distance(b)));
  };
  const clip = (triangle, keepUpper, output) => {
    const polygon = [];
    for (let j = 0; j < 3; j++) {
      const a = triangle[j], b = triangle[(j + 1) % 3];
      const insideA = keepUpper ? distance(a) >= 0 : distance(a) <= 0;
      const insideB = keepUpper ? distance(b) >= 0 : distance(b) <= 0;
      if (insideA) polygon.push(original(a));
      if (insideA !== insideB) polygon.push(intersection(a, b));
    }
    const unique = polygon.filter((value, i) => value !== polygon[(i + polygon.length - 1) % polygon.length]);
    for (let i = 1; i + 1 < unique.length; i++) output.push(unique[0], unique[i], unique[i + 1]);
  };
  for (let i = 0; i < count; i += 3) {
    const triangle = [sourceIndex(i), sourceIndex(i + 1), sourceIndex(i + 2)];
    // A triangle exactly on the plane belongs to the collar only.
    if (triangle.every(v => distance(v) >= 0)) upper.push(...triangle.map(original));
    else if (triangle.every(v => distance(v) <= 0)) lower.push(...triangle.map(original));
    else { clip(triangle, true, upper); clip(triangle, false, lower); }
  }
  const compact = attributes.map(([name, attribute], i) => [name,
    new THREE.Float32BufferAttribute(values[i], attribute.itemSize)]);
  const part = (indices, flag) => {
    const result = new THREE.BufferGeometry();
    for (const [name, attribute] of compact) result.setAttribute(name, attribute);
    result.setIndex(indices);
    // Do not use computeBoundingBox: both compact attribute buffers are shared,
    // while each piece has its own index subset. The loader measures indices.
    return { geometry: result, [flag]: true };
  };
  return [upper.length && part(upper, "kilnPeakCollar"), lower.length && part(lower, "kilnPeakSupport")].filter(Boolean);
}
