// PEAK 3.1 (26542162), FrogTongue.CheckAllCharacters and the serialized Frog
// prefab in resources.assets (#30969). Distances are 3D metres. A terrain
// linecast, fall state and cooldowns also gate actual tongue attacks.
export const FROG_LOCK = Object.freeze({ reach: 18, halfAngle: 14, fleeDistance: 10 });

/** Local-space LineSegments positions (Unity metres). With an observed pose,
 * rotate the shell by the frog's world quaternion, +Z forward. The dashed
 * circle is only the horizontal reach guide when facing is unknown. */
export function frogRangeSegments(hasObservedFacing) {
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
    const angle = halfAngle * Math.PI / 180;
    const point = (radius, yaw) => [radius * Math.sin(angle) * Math.cos(yaw),
      radius * Math.sin(angle) * Math.sin(yaw), radius * Math.cos(angle)];
    for (const radius of [fleeDistance, reach]) {
      for (let i = 0; i < 32; i++) points.push(...point(radius, i * Math.PI / 16), ...point(radius, (i + 1) * Math.PI / 16));
    }
    for (let i = 0; i < 4; i++) {
      const yaw = i * Math.PI / 2;
      points.push(...point(fleeDistance, yaw), ...point(reach, yaw));
    }
  }
  return new Float32Array(points);
}
