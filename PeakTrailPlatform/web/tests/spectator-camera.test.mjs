import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "../../vendor/three/0.180.0/build/three.module.js";
import { SpectatorCamera, FOLLOW_DISTANCE, FOLLOW_INTERIOR_DISTANCE, FOLLOW_INTERIOR_MAX_DISTANCE } from "../src/spectator-camera.js";
import { FollowTerrainQuery } from "../src/follow-terrain.js";
import { createSectionPlane, orientSectionPlane } from "../src/section-plane.js";

const v = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
// Analytic planes stand in for the query port, not the production triangle query.
function planes(definitions) {
  let calls = 0;
  return {
    get calls() { return calls; },
    cast(origin, direction, far) {
      calls++;
      let result = null;
      for (const [axis, at] of definitions) {
        if (Math.abs(direction[axis]) < 1e-8) continue;
        const distance = (at - origin[axis]) / direction[axis];
        if (distance <= 0.001 || distance > far || result && distance >= result.distance) continue;
        const normal = v(); normal[axis] = -Math.sign(direction[axis]);
        result = { distance, normal, point: origin.clone().addScaledVector(direction, distance) };
      }
      return result;
    },
  };
}
function settle(rig, anchor, options = {}, steps = 240, dt = 1 / 60) {
  let result;
  for (let i = 0; i < steps; i++) result = rig.update(anchor, dt, options);
  return result;
}

test("default observer stays farther out, with no fictitious head-height offset", () => {
  const query = planes([]), rig = new SpectatorCamera({ THREE, query });
  const anchor = v(50, 120, -30);
  const result = settle(rig, anchor, { preferredAzimuth: 0, azimuth: 0, cameraPosition: v(1000, 1000, 1000) });
  assert.ok(Math.abs(result.distance - FOLLOW_DISTANCE) < 0.01);
  assert.deepEqual(result.target.toArray(), anchor.toArray());
  assert.equal(result.geometryDerived, false);
});

test("near actual cliff wins over an incorrect map-centre prior", () => {
  const query = planes([["z", 0]]), rig = new SpectatorCamera({ THREE, query });
  const result = settle(rig, v(0, 10, 1), { azimuth: Math.PI, preferredAzimuth: Math.PI, cameraPosition: v(0, 10, -70) });
  assert.ok(result.position.z > 50, "camera is on the player's exposed side, never behind the cliff");
  assert.ok(result.distance > 50); assert.equal(result.geometryDerived, true);
});

test("an open uphill shot holds its heading through sideways movement, with a clear fallback at a cliff", () => {
  const query = planes([["x", 0]]), rig = new SpectatorCamera({ THREE, query });
  const options = { azimuth: -1.4, climbAzimuth: 0 };
  for (let i = 0; i < 120; i++) {
    const anchor = v(3 + .7 * Math.sin(i / 8), 3 + i / 30, -i / 8);
    const shot = rig.update(anchor, 1/60, options);
    assert.equal(shot.azimuth, 0);
    assert.ok(shot.target.equals(anchor));
    assert.equal(shot.geometryDerived, false);
  }
  const otherRig = new SpectatorCamera({ THREE, query: planes([["z", 1]]) });
  const aroundCliff = otherRig.update(v(), 1/60, options);
  assert.ok(aroundCliff.position.z < 1 && aroundCliff.distance > 40);
  const manual = rig.update(v(3, 7, -15), 1/60, { ...options, manual: true, azimuth: .8, pitch: .2 });
  assert.ok(Math.abs(manual.azimuth - .8) < 1e-7);
});

test("fixed navigation faces uphill from above and keeps its exact boom through occluders", () => {
  const query = planes([["z", 1], ["x", 5], ["y", 4]]);
  const rig = new SpectatorCamera({ THREE, query });
  const options = { fixedFollow: true, climbAzimuth: 0, azimuth: 1.8, pitch: 0.1, distance: FOLLOW_DISTANCE };
  for (const anchor of [v(0, 0, 0), v(10, 15, 15), v(4, 6, -10)]) {
    const pose = rig.update(anchor, 1/60, options);
    const offset = pose.position.clone().sub(anchor);
    assert.equal(pose.azimuth, 0);
    assert.ok(offset.y >= FOLLOW_DISTANCE * 0.55);
    assert.ok(offset.z > 0 && Math.abs(offset.x) < 1e-8);
    assert.ok(Math.abs(offset.length() - FOLLOW_DISTANCE) < 1e-8);
    assert.equal(pose.constrained, false);
    assert.ok(pose.target.equals(anchor));
  }
  assert.equal(query.calls, 0);
});

test("navigation keeps the same axis in enclosures, after seeks and during zoom", () => {
  const rig = new SpectatorCamera({ THREE, query: planes([["x", 1], ["z", 5]]) });
  const options = { fixedFollow: true, interiorReference: { center: [3, 0, 0] },
    manual: true, azimuth: Math.PI, pitch: -0.3, climbAzimuth: Math.PI };
  const first = rig.update(v(), 1/60, options);
  const heading = first.position.clone().normalize();
  for (const offset of [v(-12, 6, 10), v(30, 16, 110)]) {
    const inside = rig.update(offset, 1/60, { ...options, interior: true, discontinuity: true });
    assert.equal(inside.distance, FOLLOW_INTERIOR_DISTANCE);
    assert.equal(inside.position.x, offset.x);
    assert.ok(inside.position.clone().sub(offset).normalize().distanceTo(heading) < 1e-10);
    const zoom = rig.update(offset, 1/60, { ...options, interior: true, distance: 6 });
    assert.equal(zoom.distance, 6);
    assert.ok(zoom.position.clone().sub(offset).normalize().distanceTo(heading) < 1e-10);
  }
});

test("packet Kiln rides the Pipe axis vertically and frames platforms through the gates on desktop and portrait", () => {
  const center = [32, 884.69, -2047];
  const source = { cast() { throw Error("the Kiln camera must not pick a new angle against a shell"); } };
  for (const aspect of [16 / 9, 1, 390 / 844]) {
    const rig = new SpectatorCamera({ THREE, query: source });
    const options = { fixedFollow: true, manual: true, axisFollow: { center }, azimuth: 2,
      platformView: { kind: "kiln", center, aspect }, distance: 36 };
    let lastEyeY = -Infinity;
    for (const [y, x, z] of [[861, 0, 89.2], [920, -40.2, 0], [950, 0, -40.2], [1100, 40.2, 0], [1184, 0, -90]]) {
      const player = v(center[0] + x, y, center[2] + z);
      const first = rig.update(player, .01, options).position.clone();
      const shot = rig.update(player, .04, { ...options, azimuth: -2, discontinuity: true });
      const height = shot.position.y - y;
      assert.ok(first.equals(shot.position));
      assert.equal(shot.mode, "kiln-platform");
      assert.deepEqual([shot.position.x, shot.position.z], [center[0], center[2]]);
      assert.ok(shot.position.y > lastEyeY, "ascending the route cannot move the eye down");
      assert.ok(height >= 28 && height < 75 && shot.fov <= 122.00001);
      if (aspect >= 1 && y === 950) assert.ok(height < 33, "only one platform overhead inside the shaft");
      assert.equal(shot.azimuth, 0);
      assert.ok(Math.abs(shot.pitch * 180 / Math.PI - 87) < 1e-9);
      const camera = new THREE.PerspectiveCamera(shot.fov, aspect, .1, 20000);
      camera.position.copy(shot.position); camera.lookAt(shot.target); camera.updateMatrixWorld();
      const ndc = player.clone().project(camera);
      assert.ok(Math.max(Math.abs(ndc.x), Math.abs(ndc.y)) < .96, `platform edge visible: ${aspect} ${player.toArray()} ${ndc.toArray()}`);
      lastEyeY = shot.position.y;
    }
    const normal = rig.update(v(32, 932, -2047), .02, options);
    const savedHeight = normal.position.y - 932;
    const zoom = rig.update(v(32, 932, -2047), .02, { ...options, distance: 18 });
    assert.ok(Math.abs(zoom.position.y - 932 - savedHeight * .5) < 1e-9);
    assert.equal(zoom.fov, normal.fov);
  }
});

test("Caldera camera remains over the scout facing uphill as the lava and player elevation change", () => {
  const rig = new SpectatorCamera({ THREE, query: { cast() { throw Error("fixed volcano view must not collide"); } } });
  const options = { fixedFollow: true, platformView: { kind: "caldera", aspect: .5 }, azimuth: 2, manual: true };
  let previousDirection, clearance;
  for (const anchor of [v(11, 700, 125), v(-8, 720, 132), v(-60, 690, 51)]) {
    const shot = rig.update(anchor, 1 / 31, options);
    assert.equal(shot.mode, "caldera-platform");
    assert.equal(shot.position.x, anchor.x); assert.equal(shot.position.z, anchor.z);
    assert.ok(clearance === undefined || Math.abs(shot.position.y - anchor.y - clearance) < 1e-9);
    const direction = shot.target.clone().sub(shot.position).normalize();
    assert.ok(direction.z < 0 && direction.y < -.95);
    if (previousDirection) assert.ok(previousDirection.distanceTo(direction) < 1e-9);
    previousDirection = direction; clearance = shot.position.y - anchor.y;
    const camera = new THREE.PerspectiveCamera(shot.fov, .5, .1, 20000);
    camera.position.copy(shot.position); camera.lookAt(shot.target); camera.updateMatrixWorld();
    assert.ok(Math.abs(anchor.clone().project(camera).y) < .6);
  }
  assert.equal(rig.update(v(), .02, { fixedFollow: true, platformView: { kind: "kiln", center: [2, NaN, 0] } }).mode, "exterior");
  const ordinaryRig = new SpectatorCamera({ THREE, query: null });
  assert.equal(ordinaryRig.update(v(), .02, { ...options, fixedFollow: false, manual: true }).mode, "exterior");
});

test("Citadel uses its own tower, entrance depth and constant heading, with room for platforms on mobile", () => {
  const center = [7, 805.1, -2092.5], rig = new SpectatorCamera({ THREE, query: null });
  for (const aspect of [16 / 9, 390 / 844]) {
    const opts = { fixedFollow: true, platformView: { kind: "citadel", center, aspect }, distance: 36 };
    let lastHeight = -Infinity;
    for (const [x, y, z] of [[3.89, 806.8, 1978.29], [28, 865, 2086], [45.5, 986, 2092.5], [-39, 1184, 2130]]) {
      const player = v(x, y, -z), shot = rig.update(player, 1/60, opts);
      assert.equal(shot.mode, "citadel-platform"); assert.equal(shot.azimuth, 0);
      assert.equal(shot.position.x, center[0]); assert.equal(shot.position.z, center[2]);
      assert.ok(shot.position.y > lastHeight && shot.position.y > player.y + 30);
      lastHeight = shot.position.y;
      const camera = new THREE.PerspectiveCamera(shot.fov, aspect, .08, 20000);
      camera.position.copy(shot.position); camera.lookAt(shot.target); camera.updateMatrixWorld();
      const ndc = player.clone().project(camera);
      assert.ok(Math.max(Math.abs(ndc.x), Math.abs(ndc.y)) < .98);
    }
    const centerPlayer = v(center[0], 1010, center[2]);
    const base = rig.update(centerPlayer, .02, opts);
    const baseEye = base.position.clone(), baseFov = base.fov;
    for (const [dx, dz] of [[-23, 17], [32, -37], [21, 35]]) {
      const regular = rig.update(centerPlayer.clone().add(v(dx, 0, dz)), .02, opts);
      assert.ok(regular.position.equals(baseEye), "walking between normal platforms does not change camera altitude");
      assert.equal(regular.fov, baseFov);
    }
    for (const [dx, dz] of [[121, -15], [-106, 50], [10, 121], [8, -121]]) {
      const climber = centerPlayer.clone().add(v(dx, 0, dz));
      const bridge = rig.update(climber, .02, opts);
      assert.deepEqual([bridge.position.x, bridge.position.z], [center[0], center[2]]);
      assert.equal(bridge.fov, baseFov); assert.equal(bridge.azimuth, 0);
      const camera = new THREE.PerspectiveCamera(bridge.fov, aspect, 6, 20000);
      camera.position.copy(bridge.position); camera.lookAt(bridge.target); camera.updateMatrixWorld();
      const ndc = climber.clone().project(camera);
      assert.ok(Math.max(Math.abs(ndc.x), Math.abs(ndc.y)) <= .921, "a long bridge beyond the normal tower frame remains visible");
    }
    const player = v(31, 820, -1850);
    const gloom = rig.update(player, .04, { fixedFollow: true, manual: true, azimuth: Math.PI, platformView: { kind: "gloom", aspect } });
    assert.equal(gloom.mode, "gloom-platform"); assert.equal(gloom.position.x, 31); assert.equal(gloom.position.z, -1850);
    assert.equal(gloom.position.y, 860); assert.equal(gloom.azimuth, 0);
  }
});

test("verified axis follow keeps camera, player and pillar in order without querying collisions", () => {
  const query = { calls: 0, cast() { this.calls++; throw new Error("axis follow must not shorten around a wall"); } };
  const rig = new SpectatorCamera({ THREE, query });
  const center = [20, 880, -2047], anchor = v(60, 900, -2047);
  const options = { axisFollow: { center }, fixedFollow: true, interior: true, manual: true, distance: 36 };
  const horizontal = Math.sqrt(36 ** 2 - 18 ** 2);
  let shot = rig.update(anchor, 1 / 60, options);
  assert.equal(shot.mode, "axis");
  assert.ok(shot.position.distanceTo(v(60 + horizontal, 918, -2047)) < 1e-9);
  assert.ok(Math.abs(shot.distance - 36) < 1e-9);
  assert.equal(shot.desiredDistance, 36);
  assert.ok(shot.target.equals(anchor)); assert.equal(shot.geometryDerived, false); assert.equal(shot.constrained, false);
  for (let i = 1; i <= 240; i++) {
    const angle = i / 240 * 2 * Math.PI, radius = 16 + 33 * (1 + Math.sin(angle * 2)) / 2;
    anchor.set(center[0] + Math.cos(angle) * radius, 900 + i / 4, center[2] + Math.sin(angle) * radius);
    shot = rig.update(anchor, 1 / 60, options);
    const cameraRadial = v(shot.position.x - center[0], 0, shot.position.z - center[2]);
    const playerRadial = v(anchor.x - center[0], 0, anchor.z - center[2]);
    const eyeToPlayer = playerRadial.clone().sub(cameraRadial), playerToAxis = playerRadial.clone().negate();
    assert.ok(eyeToPlayer.dot(playerToAxis) > 0, "the pillar is beyond the player in the viewing direction");
    assert.ok(eyeToPlayer.clone().cross(playerToAxis).length() < 1e-8, "the view remains radial even while rounding the pillar");
    assert.ok(cameraRadial.length() > playerRadial.length(), "the camera stays outside the player's climbing radius");
    assert.ok(Math.abs(cameraRadial.length() - radius - horizontal) < 1e-9);
    assert.ok(Math.abs(shot.orbitRadius - cameraRadial.length()) < 1e-9);
    assert.ok(Math.abs(shot.distance - 36) < 1e-9, "changes in route radius do not push the camera away from the player");
    assert.equal(shot.position.y, anchor.y + 18);
    assert.ok(shot.target.equals(anchor));
  }
  assert.equal(query.calls, 0);
});

test("axis bearing follows the interpolated marker across plus/minus pi without lag or a full turn", () => {
  const rig = new SpectatorCamera({ THREE, query: planes([]) }), options = { axisFollow: { center: [0, 0, 0] }, distance: 36 };
  const atAngle = angle => v(40 * Math.sin(angle), 100, 40 * Math.cos(angle));
  const first = rig.update(atAngle(Math.PI - .02), 1 / 60, options);
  const angle = first.axisAzimuth, previous = first.position.clone();
  const second = rig.update(atAngle(-Math.PI + .02), 1 / 60, options);
  assert.ok(Math.abs(second.axisAzimuth - angle - .04) < 1e-10);
  assert.ok(second.position.distanceTo(previous) < 3, "a wrap crossing is a short continuous movement");
  const playerToEye = second.position.clone().sub(second.target).setY(0).normalize();
  assert.ok(playerToEye.distanceTo(second.target.clone().setY(0).normalize()) < 1e-10);
  const returned = rig.update(atAngle(Math.PI - .02), 1 / 60, options);
  assert.ok(Math.abs(returned.axisAzimuth - angle) < 1e-10);
});

test("near-axis hysteresis holds the bearing through noise and restores inward framing once direction is reliable", () => {
  const rig = new SpectatorCamera({ THREE, query: planes([]) }), options = { axisFollow: { center: [0, 0, 0] }, distance: 36 };
  rig.update(v(5, 20, 0), 1 / 60, options);
  const near = rig.update(v(2, 21, 0), 1 / 60, options), held = near.axisAzimuth;
  assert.equal(near.axisDirectionKnown, false);
  for (const point of [v(-.01, 22, .01), v(.01, 23, -.01), v(-3, 24, 0), v(0, 25, 0), v(-3.9, 26, 0)]) {
    const shot = rig.update(point, 1 / 60, options);
    assert.equal(shot.axisAzimuth, held); assert.equal(shot.axisDirectionKnown, false);
    assert.equal(shot.position.y, point.y + 18);
    assert.ok(shot.position.x > point.x, "centimetre noise cannot swap camera sides near the axis");
    assert.ok(Math.abs(shot.distance - 36) < 1e-9);
  }
  const release = rig.update(v(-4, 27, 0), 1 / 60, options);
  assert.equal(release.axisDirectionKnown, true);
  assert.ok(release.position.x < -4, "after a real axis crossing the camera must face inward from the new outer side");
  assert.ok(Math.abs(release.position.z) < 1e-9);
  const insideBand = rig.update(v(-3, 27, 0), 1 / 60, options);
  assert.equal(insideBand.axisDirectionKnown, true, "re-entry threshold differs from the hold threshold");
  assert.ok(insideBand.position.x < -3);
});

test("starting near the axis preserves the eye-to-player bearing and zoom controls the real follow distance", () => {
  const rig = new SpectatorCamera({ THREE, query: planes([]) });
  const options = { axisFollow: { center: [10, 40, -20] }, cameraPosition: v(20, 80, -19) };
  const anchor = v(10, 50, -19);
  const first = rig.update(anchor, 1 / 60, options);
  assert.ok(first.position.distanceTo(v(10 + Math.sqrt(972), 68, -19)) < 1e-9);
  assert.equal(first.desiredDistance, 36);
  const angle = first.axisAzimuth;
  for (const [requested, expected] of [[18, 18], [72, 72], [6, 12], [200, 140], [NaN, 36], [-1, 36]]) {
    const zoomed = rig.update(anchor, 1 / 60, { ...options, distance: requested });
    assert.ok(Math.abs(zoomed.distance - expected) < 1e-9);
    assert.equal(zoomed.desiredDistance, expected);
    assert.equal(zoomed.position.y, anchor.y + expected / 2);
    assert.equal(zoomed.axisAzimuth, angle); assert.ok(zoomed.target.equals(anchor));
  }
  const atAxis = new SpectatorCamera({ THREE, query: planes([]) });
  const fallback = atAxis.update(v(), 0, { axisFollow: { center: [0, 0, 0] }, azimuth: .7 });
  assert.equal(fallback.axisDirectionKnown, false); assert.equal(fallback.axisAzimuth, .7);
  assert.ok(Math.abs(fallback.distance - 36) < 1e-9);
});

test("axis teleports, explicit seeks, changed centres and mode transitions reset the orbit immediately", () => {
  const rig = new SpectatorCamera({ THREE, query: planes([]) });
  const options = { axisFollow: { center: [0, 0, 0] }, distance: 36, fixedFollow: true };
  const horizontal = Math.sqrt(972);
  rig.update(v(40, 100, 0), 1 / 60, options);
  const jumped = rig.update(v(-40, 200, 0), 1 / 60, options);
  assert.ok(jumped.position.distanceTo(v(-40 - horizontal, 218, 0)) < 1e-9); assert.equal(jumped.relocated, true);
  const seek = rig.update(v(-40, 200, 5), 1 / 60, { ...options, discontinuity: true });
  assert.ok(Math.abs(seek.axisAzimuth - Math.atan2(-40, 5)) < 1e-9);
  assert.equal(seek.relocated, true);
  const changed = rig.update(v(-40, 200, 5), 1 / 60, { ...options, axisFollow: { center: [-50, 20, 5] } });
  assert.ok(changed.position.distanceTo(v(-40 + horizontal, 218, 5)) < 1e-9);
  assert.equal(changed.relocated, true);
  const normal = rig.update(v(-40, 200, 5), 1 / 60, { fixedFollow: true, distance: 36 });
  assert.equal(normal.mode, "exterior"); assert.equal(normal.position.x, -40);
  assert.equal(rig.axisReferenceReady, false);
  const returned = rig.update(v(0, 200, -40), 1 / 60, options);
  assert.ok(returned.position.distanceTo(v(0, 218, -40 - horizontal)) < 1e-9);
});

test("axis framing uses the displayed marker without frame-rate lag and rejects invalid references", () => {
  const options = { axisFollow: { center: [0, 0, 0] }, distance: 36 }, positions = [];
  for (const dt of [1 / 30, 1 / 120, NaN, -2, 0]) {
    const rig = new SpectatorCamera({ THREE, query: planes([]) });
    rig.update(v(0, 50, -40), dt, options);
    const anchor = v(-10, 51, -38), pose = rig.update(anchor, dt, options);
    const angleError = pose.axisAzimuth - Math.atan2(-10, -38);
    assert.ok(Math.abs(Math.atan2(Math.sin(angleError), Math.cos(angleError))) < 1e-9);
    assert.ok(pose.target.equals(anchor));
    assert.ok(Math.abs(pose.distance - 36) < 1e-9);
    assert.ok([...pose.position.toArray(), pose.distance, pose.pitch].every(Number.isFinite));
    positions.push(pose.position.clone());
  }
  for (const position of positions) assert.ok(position.distanceTo(positions[0]) < 1e-9);
  const rig = new SpectatorCamera({ THREE, query: planes([]) });
  for (const center of [null, [], [0, NaN, 0], [0, 0], [0, 0, Infinity]]) {
    const pose = rig.update(v(1, 2, 3), 1 / 60, { fixedFollow: true, axisFollow: { center } });
    assert.equal(pose.mode, "exterior"); assert.equal(pose.azimuth, 0);
  }
});

test("enclosed interiors shorten a clear boom instead of forcing a distant camera outside walls", () => {
  const query = planes([["z", 10], ["z", -10], ["x", 12], ["x", -12], ["y", 5], ["y", -2]]);
  const rig = new SpectatorCamera({ THREE, query });
  const result = settle(rig, v(), { interior: true, azimuth: 0, cameraPosition: v(0, 1, 4) });
  assert.ok(result.distance > 6 && result.distance < 16);
  assert.ok(result.position.y < 5 && result.position.y > -2);
  assert.ok(Math.abs(result.position.x) < 12 && Math.abs(result.position.z) < 10);
  assert.equal(result.constrained, true);
});

test("a manual orbit retains its chosen side, but cannot put the camera through a wall", () => {
  const query = planes([["z", 5]]), rig = new SpectatorCamera({ THREE, query });
  const result = settle(rig, v(), { manual: true, azimuth: 0, pitch: 0, distance: 70, cameraPosition: v(0, 0, 4) });
  assert.ok(result.position.z > 3 && result.position.z < 4.21);
  assert.ok(Math.abs(result.position.x) < 0.001);
});

test("manual terminal orbit rotates the cut with the viewer and restores hard collision when closed", () => {
  const rock = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), new THREE.MeshBasicMaterial());
  rock.material.userData.peakSectionPlane = true; rock.position.z = 2;
  const query = new FollowTerrainQuery(THREE).setRoots([rock]);
  const rig = new SpectatorCamera({ THREE, query });
  const orbit = { manual: true, azimuth: 0, pitch: 0, distance: 36 };
  const sectionPlane = createSectionPlane(THREE);
  orientSectionPlane(sectionPlane, 0, 1, v(0, 0, 36));
  const open = rig.update(v(), 1 / 60, { ...orbit, sectionPlane });
  assert.ok(Math.abs(open.distance - 36) < 0.01);
  const closed = rig.update(v(), 1 / 60, orbit);
  assert.ok(closed.distance > 1 && closed.distance < 1.3);
  const reopening = rig.update(v(), 1 / 60, { ...orbit, sectionPlane });
  assert.ok(reopening.distance > closed.distance && reopening.distance < 5, "ordinary orbit expansion is damped");
  assert.equal(reopening.relocated, false);
});

test("automatic half-section follows either climbing face, retaining the entire contacted wall even outside an inner column", () => {
  const anchor = v(0, 6, 24);
  for (const offset of [-0.55, 0.55]) {
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(80, 80), new THREE.MeshBasicMaterial());
    wall.material.userData.peakSectionPlane = true;
    wall.position.z = anchor.z + offset;
    const rig = new SpectatorCamera({ THREE, query: new FollowTerrainQuery(THREE).setRoots([wall]) });
    const section = createSectionPlane(THREE);
    section.keepContactWall = true;
    section.footing.value.set(anchor.x, anchor.y + 0.15, anchor.z, 3);
    const view = settle(rig, anchor, { distance: 36, preferredAzimuth: Math.PI, sectionPlane: section }, 30);
    assert.ok((view.position.z - anchor.z) * offset < 0, "camera stays on the player's side of the wall");
    assert.ok(view.distance > 30);
    orientSectionPlane(section, view.position.x - anchor.x, view.position.z - anchor.z, view.position);
    assert.ok(wall.position.z * section.value.y + section.value.z < -3, "the wall stays on the retained half, beyond the contact patch");
    wall.geometry.dispose(); wall.material.dispose();
  }
});

test("clear-space movement is smooth and approximately frame-rate independent", () => {
  function run(hz) {
    const rig = new SpectatorCamera({ THREE, query: planes([]) });
    settle(rig, v(), { manual: true, azimuth: 0, pitch: 0, cameraPosition: v(0, 0, 56) });
    let previous = rig.position.clone(), maxStep = 0;
    for (let i = 1; i <= hz * 2; i++) {
      const result = rig.update(v(i / hz * 2, i / hz, 0), 1 / hz, { manual: true, azimuth: 0, pitch: 0 });
      maxStep = Math.max(maxStep, result.position.distanceTo(previous)); previous.copy(result.position);
    }
    return { position: rig.position.clone(), maxStep };
  }
  const slow = run(30), fast = run(120);
  assert.ok(slow.position.distanceTo(fast.position) < 0.1);
  assert.ok(slow.maxStep < 0.1);
});

test("teleport and rewind reset velocity and never orbit an invented intermediate player", () => {
  const rig = new SpectatorCamera({ THREE, query: planes([]) });
  settle(rig, v(), { azimuth: 0, cameraPosition: v(0, 0, 56) });
  const target = v(100, 200, -300);
  const result = rig.update(target, 1 / 60, { azimuth: 0, discontinuity: true });
  assert.ok(Math.abs(result.distance - FOLLOW_DISTANCE) < 0.01);
  assert.deepEqual(result.target.toArray(), target.toArray());
  assert.equal(rig.velocity.length(), 0);
  const back = rig.update(v(), 1 / 60, { discontinuity: true });
  assert.deepEqual(back.target.toArray(), [0, 0, 0]);
});

test("geometry candidate scans are throttled while final camera safety runs every frame", () => {
  const query = planes([]), rig = new SpectatorCamera({ THREE, query });
  rig.update(v(), 1 / 60, { cameraPosition: v(0, 0, 56) });
  const afterFirst = query.calls;
  rig.update(v(), 1 / 60, {});
  assert.ok(afterFirst > 25);
  assert.ok(query.calls - afterFirst <= 10, "a stable frame has only current/next wide-boom checks");
  rig.invalidate();
  rig.update(v(), 1 / 60, {});
  assert.ok(query.calls - afterFirst > 25);
});

test("negative/NaN frame deltas and invalid targets cannot poison the pose", () => {
  const rig = new SpectatorCamera({ THREE, query: planes([]) });
  settle(rig, v(), { cameraPosition: v(0, 0, 56) });
  for (const delta of [0, -1, NaN, Infinity]) {
    const result = rig.update(v(), delta, {});
    assert.ok([...result.position.toArray(), ...result.target.toArray()].every(Number.isFinite));
  }
  assert.equal(rig.update(v(NaN), 1 / 60), null);
});

test("a centre-clear slot is rejected when nearby foreground rocks cover the surrounding view", () => {
  const query = { cast(origin, direction) {
    if (origin.z > 42 && (Math.abs(direction.x) > .05 || Math.abs(direction.y + .218) > .05))
      return { distance: 3, normal: v(0, 0, 1) };
    return null;
  } };
  const rig = new SpectatorCamera({ THREE, query });
  const result = settle(rig, v(), { preferredAzimuth: 0, azimuth: 0, cameraPosition: v(0, 10, 56) });
  assert.ok(Math.abs(result.azimuth) > .5, "uses a wider outside view instead of only keeping the centre visible");
  assert.ok(result.distance > 50);
});

test("blocked smoothing transitions relocate to a verified clear side instead of lingering at the player's face", () => {
  const rig = new SpectatorCamera({ THREE, query: planes([["z", 0]]) });
  const anchor = v(0, 10, 1);
  settle(rig, anchor, { preferredAzimuth: 0, azimuth: 0, cameraPosition: v(0, 10, 60) });
  rig.position.set(0, 10, -20); // a previous view on the other side of a corner
  rig.azimuth = Math.PI;
  const result = rig.update(anchor, 1 / 60, {});
  assert.equal(result.relocated, true);
  assert.ok(result.position.z > 50); assert.ok(result.distance > 50);
});

test("candidate selection rejects a thin opening that cannot fit the camera near plane", () => {
  const query = { cast(origin, direction, far) {
    if (origin.length() < .001 && direction.z > .9 && Math.abs(direction.x) > .002 && far > 3)
      return { distance: 3, normal: v(0, 0, -1) };
    return null;
  } };
  const rig = new SpectatorCamera({ THREE, query });
  const result = settle(rig, v(), { preferredAzimuth: 0, azimuth: 0 });
  assert.ok(result.distance > 50);
  assert.ok(Math.abs(result.azimuth) > .4);
  assert.ok(rig.solution.distance > 50, "selected reach uses the same wide test as final placement");
});

test("an opening closed by movement refreshes its cached candidate in the same frame", () => {
  let closed = false;
  const wall = planes([["z", 4]]);
  const query = { cast: (...args) => closed ? wall.cast(...args) : null };
  const rig = new SpectatorCamera({ THREE, query });
  settle(rig, v(), { azimuth: 0, preferredAzimuth: 0 });
  rig.probeIn = .25; // regular 0.28s candidate scan is not due
  closed = true;
  const result = rig.update(v(), 1 / 60, { preferredAzimuth: 0 });
  assert.ok(result.distance > 50);
  assert.ok(result.position.z < 4, "verified safe destination remains on this side of the wall");
  assert.equal(result.relocated, true);
});

test("a genuinely narrow interior keeps throttled scans instead of rescanning every frame", () => {
  const query = planes([["z", 8], ["z", -8], ["x", 8], ["x", -8], ["y", 8], ["y", -8]]);
  const rig = new SpectatorCamera({ THREE, query });
  rig.update(v(), 1 / 60, { interior: true });
  const before = query.calls;
  rig.update(v(), 1 / 60, { interior: true });
  assert.ok(query.calls - before <= 10);
});

function roomWithOpenDoor() {
  // Synthetic test room, not an assertion about any PEAK chapter's dimensions.
  // Open ceiling and a real gap in the +X wall allow an unconstrained long boom
  // to escape; source triangles alone cannot express the desired inward view.
  const group = new THREE.Group(), material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  const wall = (size, position) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), material); mesh.position.set(...position); group.add(mesh);
  };
  wall([.5, 30, 50], [-25, 10, 0]);
  wall([50, 30, .5], [0, 10, -25]); wall([50, 30, .5], [0, 10, 25]);
  wall([.5, 30, 18], [25, 10, -16]); wall([.5, 30, 18], [25, 10, 16]);
  wall([50, .5, 50], [0, -5, 0]);
  return new FollowTerrainQuery(THREE).setRoots([group]);
}

test("interior follows from the source-centre side despite an open door, open roof and initially external camera", () => {
  const query = roomWithOpenDoor(), rig = new SpectatorCamera({ THREE, query });
  const anchor = v(21, 5, 0), reference = { center: [0, 0, 0] };
  assert.equal(query.cast(anchor, v(1, 0, 0), 100), null, "the door genuinely opens outward");
  assert.equal(query.cast(anchor, v(0, 1, 0), 100), null, "there is no invented roof");
  for (let frame = 0; frame < 240; frame++) {
    const pose = rig.update(anchor, 1 / 60, { interior: true, interiorReference: reference,
      preferredAzimuth: Math.PI / 2, azimuth: Math.PI / 2, cameraPosition: v(80, 20, 0) });
    assert.equal(pose.mode, "interior"); assert.equal(pose.interiorReferenceReady, true);
    assert.ok(pose.position.x < anchor.x && pose.position.x >= 0, `must remain on inner, subject-side half: ${pose.position.x}`);
    assert.ok(pose.distance <= FOLLOW_INTERIOR_DISTANCE + 1e-7);
    assert.deepEqual(pose.target.toArray(), anchor.toArray(), "watch the player, never the centre pivot");
  }
});

test("interior default and wheel distances are presentation limits independent of the room size", () => {
  const anchor = v(100, 10, 0), reference = { center: [0, 10000, 0] };
  for (const [request, expected] of [[undefined, 18], [9, 9], [22, 22], [140, 28], [Infinity, 18]]) {
    const rig = new SpectatorCamera({ THREE, query: null });
    const pose = settle(rig, anchor, { interior: true, interiorReference: reference, distance: request });
    assert.equal(pose.desiredDistance, expected); assert.ok(Math.abs(pose.distance - expected) < 1e-7);
    assert.ok(Math.abs(pose.position.y - anchor.y) < 10, "source centre height must not lift the camera toward an invented eye/pivot");
  }
  assert.equal(FOLLOW_INTERIOR_MAX_DISTANCE, 28);
});

test("reference-constrained interior remains inward even before any map triangles load", () => {
  const rig = new SpectatorCamera({ THREE, query: null }), anchor = v(8, 150, -3);
  const result = rig.update(anchor, 1 / 60, { interior: true, interiorReference: { center: [0, 0, -3] },
    cameraPosition: v(500, 500, 500), azimuth: Math.PI / 2 });
  assert.ok(result.position.x < 8 && result.position.x > 0, "shortens before the centre plane, even without geometry");
  assert.ok(Math.hypot(result.position.x, result.position.z + 3) <= 8 + 1e-7,
    "a diagonal boom may exceed the direct centre distance but cannot drift outside the player's radius");
  assert.ok(result.distance <= 18 + 1e-7); assert.equal(result.constrained, true);
  assert.equal(result.geometryDerived, false, "source-centre framing is not a recorded/queried climbing normal");
});

test("near the source centre, diagonal candidates cannot drift farther out or cross to its other side", () => {
  const rig = new SpectatorCamera({ THREE, query: null }), anchor = v(1.2, 10, 0);
  for (const initial of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
    rig.reset();
    const pose = settle(rig, anchor, { interior: true, interiorReference: { center: [0, 100, 0] }, distance: 28, azimuth: initial });
    assert.ok(pose.position.x >= 0 && pose.position.x < 1.2);
    assert.ok(Math.hypot(pose.position.x, pose.position.z) <= 1.2 + 1e-7);
  }
});

test("missing or malformed reference never uses an outward map-centre prior or invents a cylinder", () => {
  for (const reference of [undefined, { center: [NaN, 0, 0] }, { center: [0, 0] }, { center: "0,0,0" }]) {
    const a = new SpectatorCamera({ THREE, query: null }), b = new SpectatorCamera({ THREE, query: null });
    const options = { interior: true, interiorReference: reference, azimuth: 1.1 };
    const first = settle(a, v(), { ...options, preferredAzimuth: 0 });
    const second = settle(b, v(), { ...options, preferredAzimuth: Math.PI });
    assert.equal(first.interiorReferenceReady, false); assert.equal(first.interiorSideKnown, false);
    assert.ok(first.position.distanceTo(second.position) < 1e-8);
    assert.ok(first.distance <= 18 + 1e-8);
  }
});

test("reference-less interior uses actual nearby wall free-side normals, without treating them as room boundaries", () => {
  const rig = new SpectatorCamera({ THREE, query: planes([["x", 3]]) });
  const pose = settle(rig, v(2, 10, 0), { interior: true, azimuth: Math.PI / 2, preferredAzimuth: Math.PI / 2 });
  assert.equal(pose.geometryDerived, true); assert.equal(pose.interiorReferenceReady, false);
  assert.ok(pose.position.x < 2); assert.ok(pose.distance <= 18 + 1e-8);
});

test("verified centre arriving late and exterior-to-interior transitions cannot show one external frame", () => {
  const rig = new SpectatorCamera({ THREE, query: null }), anchor = v(20, 10, 0);
  settle(rig, anchor, { azimuth: Math.PI / 2, preferredAzimuth: Math.PI / 2 });
  assert.ok(rig.position.x > 60);
  const inside = rig.update(anchor, 1 / 60, { interior: true, interiorReference: { center: [0, 0, 0] }, azimuth: Math.PI / 2 });
  assert.ok(inside.position.x < 20 && inside.position.x > 0);
  assert.equal(inside.desiredDistance, 18); assert.deepEqual(inside.target.toArray(), anchor.toArray());
  const outside = rig.update(anchor, 1 / 60, { azimuth: Math.PI / 2, preferredAzimuth: Math.PI / 2 });
  assert.equal(outside.mode, "exterior"); assert.equal(outside.desiredDistance, 56);
  rig.update(anchor, 1 / 60, { interior: true, azimuth: Math.PI / 2 });
  assert.ok(rig.position.x > 20, "unknown interior has no evidence to invent its inward side");
  const late = rig.update(anchor, 1 / 60, { interior: true, interiorReference: { center: [0, 0, 0] }, azimuth: Math.PI / 2 });
  assert.ok(late.position.x < 20 && late.position.x >= 0); assert.equal(late.relocated, true);
});

test("manual interior orbit retains user direction but still respects actual walls and the distance limit", () => {
  const anchor = v(20, 10, 0), options = { interior: true, interiorReference: { center: [0, 0, 0] },
    manual: true, azimuth: Math.PI / 2, pitch: 0, distance: 100 };
  const free = settle(new SpectatorCamera({ THREE, query: null }), anchor, options);
  assert.ok(free.position.x > anchor.x); assert.ok(Math.abs(free.distance - 28) < 1e-8);
  const wall = settle(new SpectatorCamera({ THREE, query: planes([["x", 24]]) }), anchor, options);
  assert.ok(wall.position.x > anchor.x && wall.position.x < 24);
  assert.equal(wall.relocated, false);
});

test("moving around the reference axis never lerps through the forbidden outer half-space", () => {
  const rig = new SpectatorCamera({ THREE, query: null }), reference = { center: [0, 0, 0] };
  for (let i = 0; i <= 360; i++) {
    const angle = i * Math.PI / 180, anchor = v(Math.sin(angle) * 9, 20, Math.cos(angle) * 9);
    const pose = rig.update(anchor, 1 / 60, { interior: true, interiorReference: reference });
    const towardCentre = v(-anchor.x, 0, -anchor.z), offset = pose.position.clone().sub(anchor); offset.y = 0;
    assert.ok(offset.dot(towardCentre) >= -1e-7);
    assert.ok(Math.hypot(pose.position.x, pose.position.z) <= 9 + 1e-7);
    assert.ok(offset.dot(towardCentre.clone().normalize()) <= 9 + 1e-7, "do not cross the centre plane");
  }
});

test("standing exactly at the source axis has no invented inward direction", () => {
  const rig = new SpectatorCamera({ THREE, query: null });
  const result = settle(rig, v(10, 20, 30), { interior: true, interiorReference: { center: [10, 0, 30] } });
  assert.equal(result.interiorReferenceReady, true); assert.equal(result.interiorSideKnown, false);
  assert.ok(result.distance <= 4 + 1e-8);
  assert.ok(result.position.toArray().every(Number.isFinite));
});

test("a cached candidate leaving the rotating inward cone is refreshed before the next scheduled scan", () => {
  const rig = new SpectatorCamera({ THREE, query: null });
  const options = { interior: true, interiorReference: { center: [0, 0, 0] } };
  settle(rig, v(20, 10, 0), options);
  rig.solution.azimuth = Math.PI / 2; // cached candidate invalidated by an axis/subject turn
  rig.probeIn = .25;
  const result = rig.update(v(20, 10, 0), 1 / 60, options);
  assert.ok(rig.interiorAngleAllowed(rig.solution.azimuth));
  assert.ok(result.position.x < 20 && result.position.x > 0);
  assert.ok(result.distance > 10, "does not collapse to the subject while waiting for a stale candidate");
});
