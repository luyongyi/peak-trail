// PEAK 3.1 (26542162), FrogTongue.CheckAllCharacters and the serialized Frog
// prefab in resources.assets (#30969). Distances are 3D metres. A terrain
// linecast, fall state and cooldowns also gate actual tongue attacks.
export const FROG_LOCK = Object.freeze({ reach: 18, halfAngle: 14, fleeDistance: 10 });

/** The horizontal cross section at the frog's height, aligned to its yaw (+Z).
 * Without a facing observation the dashed circle shows distance only. */
export function frogRangeSegments(hasObservedFacing, horizontalForward = 1) {
  const { reach, halfAngle, fleeDistance } = FROG_LOCK;
  const points = [];
  if (!hasObservedFacing) {
    for (let i = 0; i < 40; i++) {
      for (const a of [i, i + .58]) {
        const angle = a * Math.PI / 20;
        points.push(reach * Math.cos(angle), 0, reach * Math.sin(angle));
      }
    }
  } else {
    const cosLimit = Math.cos(halfAngle * Math.PI / 180);
    // dot(horizontal direction, 3D forward) = cos(yaw offset) * cos(pitch).
    if (horizontalForward <= cosLimit) return new Float32Array();
    const angle = Math.acos(cosLimit / Math.min(1, horizontalForward));
    const point = (radius, yaw) => [radius * Math.sin(yaw), 0, radius * Math.cos(yaw)];
    const arcSteps = 10;
    for (const radius of [fleeDistance, reach]) {
      for (let i = 0; i < arcSteps; i++)
        points.push(...point(radius, angle * (2 * i / arcSteps - 1)), ...point(radius, angle * (2 * (i + 1) / arcSteps - 1)));
    }
    for (const yaw of [-angle, angle])
      points.push(...point(fleeDistance, yaw), ...point(reach, yaw));
    // Connect the separate attack band to its owner across the flee zone.
    for (let d = 1; d < fleeDistance; d += 2) points.push(0, 0, d, 0, 0, Math.min(d + 0.8, fleeDistance));
  }
  return new Float32Array(points);
}
