// Presentation-only spectator framing. No climbing/contact normals are recorded:
// the optional outward direction below is measured from the loaded map triangles.
import { createSectionPlane, orientSectionPlane } from "./section-plane.js";

export const FOLLOW_DISTANCE = 56;
export const FOLLOW_MIN_DISTANCE = 12;
export const FOLLOW_MAX_DISTANCE = 140;
// Interior framing limits, not measurements of a room or a collision radius.
export const FOLLOW_INTERIOR_DISTANCE = 18;
export const FOLLOW_INTERIOR_MIN_DISTANCE = 4;
export const FOLLOW_INTERIOR_MAX_DISTANCE = 28;
const TAU = Math.PI * 2;
const INTERIOR_CONE = Math.PI * 5 / 12;
const FOLLOW_DOWN_ANGLE = 0.6;
const DEG = Math.PI / 180;
// Metres in the authored Pipe frame. In the recorded climb the inside platforms
// reach 40 m from the axis; the entrance and the exit bridge run along Z.
const KILN_HALF_WIDTH = 47;
const KILN_GATE_DEPTH = 100;
const AXIS_DIRECTION_ENTER = 4, AXIS_DIRECTION_LEAVE = 2;
const clamp = (x, low, high) => Math.min(high, Math.max(low, x));
const angleDelta = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));

/** A geometry-aware observer, independent of the network playhead / OrbitControls. */
export class SpectatorCamera {
  constructor({ THREE, query }) {
    this.THREE = THREE;
    this.query = query;
    for (const name of ["position", "look", "anchor", "previous", "velocity", "aim", "direction", "tmp", "right", "end", "viewPosition", "viewRight", "viewUp", "viewRay"])
      this[name] = new THREE.Vector3();
    this.initialized = false;
    this.probeIn = 0;
    this.solution = null;
    this.lastRequest = "";
    this.mode = null;
    this.probeSection = createSectionPlane(THREE);
    this.probeEye = new THREE.Vector3();
    this.interiorCenter = new THREE.Vector3();
    this.interiorReferenceReady = false;
    this.interiorSideKnown = false;
    this.axisCenter = new THREE.Vector3();
    this.axisReferenceReady = false;
    this.axisDirectionKnown = false;
    this.axisAzimuth = 0;
  }

  // Centre visibility alone can select a long, narrow slot between two rocks.
  // Check the subject's surrounding screen-space footprint, penalizing only
  // foreground hits. The wall directly behind a climber is useful context.
  viewOpenness(direction, distance, section) {
    this.viewPosition.copy(this.anchor).addScaledVector(direction, distance);
    this.viewRight.set(direction.z, 0, -direction.x).normalize();
    this.viewUp.crossVectors(direction, this.viewRight).normalize();
    let clear = 0;
    for (const [x, y] of [[-.3, 0], [.3, 0], [0, .22], [0, -.22], [-.23, .16], [.23, .16], [-.23, -.16], [.23, -.16]]) {
      this.viewRay.copy(this.anchor).addScaledVector(this.viewRight, distance * x)
        .addScaledVector(this.viewUp, distance * y).sub(this.viewPosition);
      const length = this.viewRay.length();
      this.viewRay.divideScalar(length);
      const hit = this.query?.cast(this.viewPosition, this.viewRay, length * 0.82, section);
      if (!hit) clear++;
    }
    return clear / 8;
  }

  invalidate() { this.probeIn = 0; }
  reset() {
    this.initialized = false; this.probeIn = 0; this.solution = null;
    this.axisReferenceReady = false; this.axisDirectionKnown = false;
  }

  directionAt(azimuth, pitch, out = this.direction) {
    const c = Math.cos(pitch);
    return out.set(Math.sin(azimuth) * c, Math.sin(pitch), Math.cos(azimuth) * c);
  }

  sectionAt(direction, distance, section) {
    if (!section) return null;
    const probe = this.probeSection;
    probe.axisX = section.axisX; probe.axisZ = section.axisZ;
    probe.value.copy(section.value);
    probe.footing.value.copy(section.footing.value);
    probe.keepContactWall = section.keepContactWall;
    this.probeEye.copy(this.anchor).addScaledVector(direction, distance);
    const backX = this.probeEye.x - this.look.x, backZ = this.probeEye.z - this.look.z;
    orientSectionPlane(probe, backX, backZ, this.probeEye);
    return probe;
  }

  // Sphere-like camera clearance, tested at the centre and four near-plane
  // offsets. Only exact triangle intersections shorten the boom, never AABBs.
  clearance(origin, direction, distance, wide = false, section) {
    const padding = 0.8;
    const hit = this.query?.cast(origin, direction, distance + padding, section);
    let allowed = hit ? Math.max(0.15, hit.distance - padding) : distance;
    if (wide && allowed > 1) {
      this.right.set(direction.z, 0, -direction.x).normalize();
      for (const [horizontal, vertical] of [[0.55, 0], [-0.55, 0], [0, 0.55], [0, -0.55]]) {
        this.end.copy(direction).multiplyScalar(distance).addScaledVector(this.right, horizontal);
        this.end.y += vertical;
        const length = this.end.length();
        this.end.divideScalar(length);
        const side = this.query?.cast(origin, this.end, length + padding, section);
        if (side) allowed = Math.min(allowed, Math.max(0.15, (side.distance - padding) * distance / length));
      }
    }
    return Math.min(distance, allowed);
  }

  selectView({ distance, azimuth, pitch, climbAzimuth, preferredAzimuth, interior, manual, sectionPlane }) {
    let preferred = Number.isFinite(preferredAzimuth) ? preferredAzimuth : azimuth;
    if (!manual && !sectionPlane && Number.isFinite(climbAzimuth)) {
      preferred = climbAzimuth;
      // Face the next checkpoint while the uphill composition is clear. A
      // side wall, a nearby tree or the player's motion cannot turn this shot.
      const direction = this.directionAt(preferred, .22);
      const available = this.clearance(this.anchor, direction, distance, true);
      if (available >= distance * .98 && this.viewOpenness(direction, available) >= 5 / 8)
        return { azimuth: preferred, pitch: .22, distance: available, normalFound: false, climbAligned: true };
    }
    let inward = null;
    if (sectionPlane && !manual) {
      const dx = sectionPlane.axisX - this.anchor.x, dz = sectionPlane.axisZ - this.anchor.z;
      if (Math.hypot(dx, dz) > 3) inward = Math.atan2(dx, dz);
      preferred = inward ?? azimuth;
    }
    let normalFound = false;
    let closest = 5;
    if (!manual && !interior) {
      for (let i = 0; i < 8; i++) {
        this.directionAt(i * TAU / 8, 0);
        const hit = this.query?.cast(this.anchor, this.direction, closest);
        // Near-vertical faces only: a floor, tree canopy or a distant mountain
        // must not pretend to be the player's current climbing surface.
        if (hit && hit.distance < closest && Math.abs(hit.normal.y) < 0.7) {
          closest = hit.distance;
          preferred = Math.atan2(hit.normal.x, hit.normal.z);
          normalFound = true;
        }
      }
    }
    const basePitch = manual ? pitch : interior ? 0.1 : 0.22;
    const angles = manual ? [azimuth] : [azimuth, preferred, ...[-1, 1, -2, 2, -3, 3, -4, 4, 6].map((x) => preferred + x * Math.PI / 6)];
    if (inward !== null) angles.push(inward);
    const pitches = manual ? [pitch] : interior ? [basePitch, 0.3] : [basePitch, 0.5, 0.85];
    let best = null, incumbent = null;
    const evaluate = (angle, elevation) => {
      this.directionAt(angle, elevation);
      const section = this.sectionAt(this.direction, distance, sectionPlane);
      const available = this.clearance(this.anchor, this.direction, distance, true, section);
      const reach = available / distance;
      const outward = Math.cos(angleDelta(angle, preferred));
      const continuity = Math.cos(angleDelta(angle, azimuth));
      const openness = !manual && available > 3 ? this.viewOpenness(this.direction, available, section) : 0;
      const courtyard = inward === null ? 0 : Math.cos(angleDelta(angle, inward));
      const score = reach * 8 + outward * (normalFound && section ? 3.6 : normalFound ? 2.1 : 0.55) + courtyard
        + continuity * 0.85 + openness * 3 - Math.abs(elevation - basePitch) * 1.2;
      const candidate = { azimuth: angle, pitch: elevation, distance: available, score, normalFound, openness };
      if (!best || score > best.score) best = candidate;
      return candidate;
    };
    if (!manual && this.solution) incumbent = evaluate(this.azimuth, this.pitch);
    for (const angle of angles) for (const elevation of pitches) evaluate(angle, elevation);
    // Coarse directions can straddle a narrow but genuinely open outside view.
    // Refine around the best one so the result isn't dependent on entry angle.
    if (!manual) for (const step of [Math.PI / 12, Math.PI / 24]) {
      const center = best.azimuth, elevation = best.pitch;
      evaluate(center - step, elevation); evaluate(center + step, elevation);
    }
    // Keep a useful, unobstructed composition across noisy nearest-face normals
    // and discrete openness scores. A material improvement may still win.
    if (incumbent && incumbent.distance > distance * .9 && incumbent.openness >= .75
      && best.score - incumbent.score < 1.35) return incumbent;
    return best;
  }

  /** A verified source layout centre supplied by the scene, in renderer-world
   * coordinates. No map bounds, player trail centroid or room radius is inferred.
   * Y is deliberately not an eye/target height: the player remains the subject. */
  setInteriorReference(reference) {
    const center = reference?.center;
    this.interiorReferenceReady = Array.isArray(center) && center.length === 3 && center.every(Number.isFinite);
    if (this.interiorReferenceReady) this.interiorCenter.fromArray(center);
    const dx = this.interiorCenter.x - this.anchor.x, dz = this.interiorCenter.z - this.anchor.z;
    this.interiorRadius = this.interiorReferenceReady ? Math.hypot(dx, dz) : 0;
    this.interiorSideKnown = this.interiorReferenceReady && this.interiorRadius > 0.05;
    this.interiorAzimuth = this.interiorSideKnown ? Math.atan2(dx, dz) : null;
  }

  interiorAngleAllowed(azimuth) {
    return !this.interiorSideKnown || Math.abs(angleDelta(azimuth, this.interiorAzimuth)) <= INTERIOR_CONE + 1e-8;
  }

  // A presentation domain: stay on the subject's side of the centre plane and
  // no farther from the reference axis than the subject. This is not a fake
  // cylindrical collision wall. Its size comes from centre-to-player distance,
  // and actual source triangles can always shorten it further.
  interiorDistanceLimit(direction, distance, manual) {
    if (manual || !this.interiorReferenceReady) return distance;
    if (!this.interiorSideKnown) return Math.min(distance, FOLLOW_INTERIOR_MIN_DISTANCE);
    const horizontal = Math.hypot(direction.x, direction.z);
    if (horizontal < 1e-8) return distance;
    const inward = ((this.interiorCenter.x - this.anchor.x) * direction.x
      + (this.interiorCenter.z - this.anchor.z) * direction.z) / this.interiorRadius;
    if (inward <= 0) return 0;
    // The first bound stops before crossing the centre's transverse plane;
    // the second prevents a mostly-tangential candidate from drifting outward.
    const planeLimit = this.interiorRadius * .98 / inward;
    const radialLimit = 2 * this.interiorRadius * inward / (horizontal * horizontal);
    return Math.max(0, Math.min(distance, planeLimit, radialLimit * .98));
  }

  interiorClearance(azimuth, pitch, distance, manual) {
    this.directionAt(azimuth, pitch);
    const limited = this.interiorDistanceLimit(this.direction, distance, manual);
    return limited > 0 ? this.clearance(this.anchor, this.direction, limited, true) : 0;
  }

  selectInteriorView({ distance, azimuth, pitch, manual }) {
    let preferred = this.interiorSideKnown ? this.interiorAzimuth : azimuth;
    let normalFound = false;
    if (!manual && !this.interiorSideKnown) {
      let closest = 5;
      for (let i = 0; i < 8; i++) {
        this.directionAt(i * TAU / 8, 0);
        const hit = this.query?.cast(this.anchor, this.direction, closest);
        if (hit && hit.distance < closest && Math.abs(hit.normal.y) < .7) {
          closest = hit.distance; preferred = Math.atan2(hit.normal.x, hit.normal.z); normalFound = true;
        }
      }
    }
    const offsets = this.interiorSideKnown ? [0, -1, 1, -2, 2, -3, 3, -4, 4, -5, 5]
      : [0, -2, 2, -4, 4, -6, 6, -8, 8, 12];
    const angles = manual ? [azimuth] : [azimuth, ...offsets.map(value => preferred + value * Math.PI / 12)];
    const pitches = manual ? [pitch] : [.1, .25, -.08];
    let best = null, incumbent = null;
    const evaluate = (angle, elevation) => {
      if (!manual && !this.interiorAngleAllowed(angle)) return null;
      const available = this.interiorClearance(angle, elevation, distance, manual);
      const openness = !manual && available > 3 ? this.viewOpenness(this.direction, available) : 0;
      const score = available / distance * 4 + Math.cos(angleDelta(angle, preferred))
        * (this.interiorSideKnown ? 3 : normalFound ? 2 : .25)
        + Math.cos(angleDelta(angle, azimuth)) * .6 + openness * .8 - Math.abs(elevation - .1) * 1.2;
      const candidate = { azimuth: angle, pitch: elevation, distance: available, score, normalFound, openness };
      if (!best || score > best.score) best = candidate;
      return candidate;
    };
    if (!manual && this.solution) incumbent = evaluate(this.azimuth, this.pitch);
    for (const angle of angles) for (const elevation of pitches) evaluate(angle, elevation);
    if (!manual) {
      const center = best.azimuth, elevation = best.pitch;
      evaluate(center - Math.PI / 24, elevation); evaluate(center + Math.PI / 24, elevation);
    }
    if (incumbent && incumbent.distance > Math.min(distance * .85, best.distance * .95)
        && best.score - incumbent.score < .8) return incumbent;
    return best;
  }

  updateInterior(anchor, deltaSeconds, options) {
    const dt = clamp(Number.isFinite(deltaSeconds) ? deltaSeconds : 0, 0, .05);
    const suppliedDistance = Number(options.distance);
    const distance = clamp(Number.isFinite(suppliedDistance) && suppliedDistance > 0 ? suppliedDistance : FOLLOW_INTERIOR_DISTANCE,
      FOLLOW_INTERIOR_MIN_DISTANCE, FOLLOW_INTERIOR_MAX_DISTANCE);
    const manual = Boolean(options.manual);
    const initialAzimuth = Number.isFinite(options.azimuth) ? options.azimuth : .6;
    const initialPitch = clamp(Number.isFinite(options.pitch) ? options.pitch : .1, -.35, 1.2);
    const first = !this.initialized || options.discontinuity || this.previous.distanceTo(anchor) > 25;
    this.anchor.copy(anchor);
    this.setInteriorReference(options.interiorReference);
    if (first) {
      this.initialized = true; this.look.copy(anchor); this.velocity.set(0, 0, 0);
      this.azimuth = initialAzimuth; this.pitch = initialPitch; this.probeIn = 0; this.solution = null;
    } else this.look.lerp(anchor, 1 - Math.exp(-dt * 9));
    this.previous.copy(anchor);
    // A chapter/reference arriving mid-follow may invalidate an exterior angle.
    // Re-select immediately, rather than damping through its forbidden side.
    const invalidSide = !manual && !this.interiorAngleAllowed(this.azimuth);
    const referenceKey = this.interiorReferenceReady ? this.interiorCenter.toArray().join(",") : "unknown";
    const request = `interior:${referenceKey}:${distance}:${manual ? `${initialAzimuth}:${initialPitch}` : "auto"}`;
    this.probeIn -= dt;
    const invalidSolution = !manual && this.solution && !this.interiorAngleAllowed(this.solution.azimuth);
    if (!this.solution || this.probeIn <= 0 || request !== this.lastRequest || invalidSide || invalidSolution) {
      this.solution = this.selectInteriorView({ distance, azimuth: manual ? initialAzimuth : this.azimuth, pitch: initialPitch, manual });
      this.probeIn = .28; this.lastRequest = request;
    }
    let solution = this.solution;
    let currentSafe = invalidSide ? 0 : this.interiorClearance(this.azimuth, this.pitch, distance, manual);
    if (!manual && !invalidSide && currentSafe < distance * .5 && solution.distance > distance * .7 && this.probeIn < .28) {
      solution = this.solution = this.selectInteriorView({ distance, azimuth: this.azimuth, pitch: initialPitch, manual });
      this.probeIn = .28;
    }
    const immediate = first || manual || invalidSide;
    const turn = immediate ? 1 : 1 - Math.exp(-dt * 2.8);
    let azimuth = this.azimuth + angleDelta(solution.azimuth, this.azimuth) * turn;
    let pitch = this.pitch + (solution.pitch - this.pitch) * turn;
    // The permitted cone itself rotates as the player goes around the interior.
    if (!manual && !this.interiorAngleAllowed(azimuth)) azimuth = solution.azimuth;
    let safe = this.interiorClearance(azimuth, pitch, distance, manual);
    let relocated = Boolean(invalidSide && !first);
    if (!manual && !immediate && currentSafe > solution.distance * .85 && safe < currentSafe * .8) {
      azimuth = this.azimuth; pitch = this.pitch; safe = currentSafe;
    }
    if (!manual && safe < Math.min(distance * .3, solution.distance * .4) && solution.distance > 2) {
      const destination = this.interiorClearance(solution.azimuth, solution.pitch, distance, false);
      if (destination > Math.max(safe * 2, solution.distance * .65)) {
        azimuth = solution.azimuth; pitch = solution.pitch; safe = destination; relocated = !first;
      }
    }
    this.azimuth = azimuth; this.pitch = pitch;
    this.boom = immediate || relocated ? safe : Math.min(safe, this.boom + (safe - this.boom) * (1 - Math.exp(-dt * 5)));
    this.directionAt(azimuth, pitch);
    this.position.copy(anchor).addScaledVector(this.direction, this.boom);
    return { position: this.position, target: this.look, distance: this.position.distanceTo(anchor), desiredDistance: distance,
      constrained: this.position.distanceTo(anchor) < distance * .95, geometryDerived: solution.normalFound,
      azimuth, pitch, relocated, mode: "interior", interiorReferenceReady: this.interiorReferenceReady,
      interiorSideKnown: this.interiorSideKnown };
  }

  updateFixed(anchor, options) {
    const { interior } = options;
    const requestedDistance = Number(options.distance);
    const defaultDistance = interior ? FOLLOW_INTERIOR_DISTANCE : FOLLOW_DISTANCE;
    const distance = clamp(Number.isFinite(requestedDistance) && requestedDistance > 0 ? requestedDistance : defaultDistance,
      interior ? FOLLOW_INTERIOR_MIN_DISTANCE : FOLLOW_MIN_DISTANCE,
      interior ? FOLLOW_INTERIOR_MAX_DISTANCE : FOLLOW_MAX_DISTANCE);
    // The native maps progress along Unity +Z. Renderer Z is reflected, so
    // the camera sits on the player's +Z side and looks through them uphill.
    const azimuth = 0, pitch = FOLLOW_DOWN_ANGLE;
    this.position.copy(anchor).addScaledVector(this.directionAt(azimuth, pitch), distance);
    this.look.copy(anchor);
    return { position: this.position, target: this.look, distance, desiredDistance: distance,
      constrained: false, relocated: false, azimuth, pitch,
      mode: interior ? "interior" : "exterior" };
  }

  updatePlatform(anchor, options) {
    const view = options.platformView, kiln = view.kind === "kiln", tower = kiln || view.kind === "citadel";
    const aspect = Number.isFinite(view.aspect) && view.aspect > 0 ? view.aspect : 1;
    const zoomDistance = tower ? 36 : FOLLOW_DISTANCE;
    const zoom = clamp(Number(options.distance) || zoomDistance, FOLLOW_MIN_DISTANCE, FOLLOW_MAX_DISTANCE) / zoomDistance;
    const tilt = (tower ? 3 : 15) * DEG; // From vertical; render -Z is uphill.
    const cos = Math.cos(tilt), sin = Math.sin(tilt);
    let halfWidth = 21, halfDepth = 21, lift = 40;
    if (tower) {
      const scale = Number.isFinite(view.heightScale) && view.heightScale > 0 ? view.heightScale : 1;
      const aboveOrigin = (anchor.y - view.center[1]) / scale;
      if (kiln) {
        halfWidth = KILN_HALF_WIDTH;
        const gate = clamp(Math.max((19 - aboveOrigin) / 40, (aboveOrigin - 279) / 16), 0, 1);
        halfDepth = halfWidth + (KILN_GATE_DEPTH - halfWidth) * gate;
      } else {
        // Frame the central stairs and platforms with a 60 m half-width. The
        // entry hall at tower-base height runs 114 m off-axis in the Level_17
        // recording. Side bridges beyond the default frame are handled below.
        halfWidth = 60;
        halfDepth = halfWidth + 64 * clamp((84 - aboveOrigin) / 80, 0, 1);
      }
      // Roughly one platform above the climb. Several storeys overhead put the
      // floor of the next platform in front of the current one.
      lift = 28;
    }
    // At a narrow viewport or either shaft gate, gain only the altitude needed
    // to fit the whole platform. The player's horizontal motion cannot move or
    // zoom the Kiln camera. The elongated entrances need depth but no extra width.
    const maxHalfFov = 61 * DEG;
    lift = Math.max(lift, halfDepth / Math.tan(maxHalfFov - tilt),
      (halfWidth / (aspect * Math.tan(maxHalfFov)) + halfDepth * sin) / cos);
    const halfFov = Math.max(tilt + Math.atan(halfDepth / lift),
      Math.atan2(halfWidth, aspect * (lift * cos - halfDepth * sin)));
    if (view.kind === "citadel") {
      // A few seeds have long side bridges. Keep the default tower frame
      // until the actual player reaches its edge. In camera space their
      // depth is lift*cos - dz*sin and their screen-up is -lift*sin - dz*cos.
      const dx = anchor.x - view.center[0], dz = anchor.z - view.center[2];
      const safeSlope = .92 * Math.tan(halfFov);
      const fitWidth = (Math.abs(dx) / (aspect * safeSlope) + dz * sin) / cos;
      const fitDepth = dz >= 0 ? dz * (cos + safeSlope * sin) / (safeSlope * cos - sin)
        : -dz * (cos - safeSlope * sin) / (safeSlope * cos + sin);
      lift = Math.max(lift, fitWidth, fitDepth);
    }
    const fov = 2 * halfFov / DEG;
    const x = tower ? view.center[0] : anchor.x, z = tower ? view.center[2] : anchor.z;
    const elevation = lift * zoom;
    this.position.set(x, anchor.y + elevation, z);
    this.look.set(x, anchor.y, z - elevation * Math.tan(tilt));
    return { position: this.position, target: this.look, distance: this.position.distanceTo(anchor),
      desiredDistance: options.distance || zoomDistance, azimuth: 0, pitch: Math.PI / 2 - tilt,
      fov, constrained: false, relocated: false, mode: this.mode };
  }

  // The caller opts in only for the verified native Pipe axis. This track is
  // independent of wall collisions: foreground objects are handled by the
  // renderer rather than shortening the camera boom or choosing another side.
  updateAxis(anchor, _deltaSeconds, options) {
    const center = options.axisFollow.center;
    const changedAxis = !this.axisReferenceReady || center.some((value, index) => value !== this.axisCenter.getComponent(index));
    const jumped = this.initialized && (options.discontinuity || this.previous.distanceTo(anchor) > 25);
    const first = !this.initialized || changedAxis || jumped;
    const wasInitialized = this.initialized;
    this.axisCenter.fromArray(center); this.axisReferenceReady = true;
    const dx = anchor.x - center[0], dz = anchor.z - center[2], radialDistance = Math.hypot(dx, dz);
    if (first) this.axisDirectionKnown = radialDistance >= AXIS_DIRECTION_ENTER;
    else if (radialDistance <= AXIS_DIRECTION_LEAVE) this.axisDirectionKnown = false;
    else if (radialDistance >= AXIS_DIRECTION_ENTER) this.axisDirectionKnown = true;

    const radialAngle = Math.atan2(dx, dz);
    if (first) {
      const eye = options.cameraPosition;
      const eyeValid = eye && [eye.x, eye.z].every(Number.isFinite)
        && Math.hypot(eye.x - anchor.x, eye.z - anchor.z) >= AXIS_DIRECTION_LEAVE;
      // The axis itself has no radial bearing. Retain the current view when
      // possible instead of letting centimetre noise pick opposite directions.
      this.axisAzimuth = this.axisDirectionKnown ? radialAngle : eyeValid
        ? Math.atan2(eye.x - anchor.x, eye.z - anchor.z)
        : !changedAxis && wasInitialized ? this.axisAzimuth : Number.isFinite(options.azimuth) ? options.azimuth : 0;
    } else if (this.axisDirectionKnown) {
      // The marker is already interpolated. Additional angular damping would
      // make the camera look past the pillar as the player rounds it. Unwrap
      // the bearing only, keeping camera -> player -> axis aligned in XZ.
      this.axisAzimuth += angleDelta(radialAngle, this.axisAzimuth);
    }

    const requested = Number(options.distance);
    const distance = clamp(Number.isFinite(requested) && requested > 0 ? requested : 36,
      FOLLOW_MIN_DISTANCE, FOLLOW_MAX_DISTANCE);
    // Stay outside the player and look inward towards the central pillar.
    // The eye-to-player distance is stable even where the climbing route's
    // radius changes; only the camera's orbit radius around the axis changes.
    const horizontal = Math.sqrt(.75) * distance, elevation = distance * .5;
    this.position.set(anchor.x + Math.sin(this.axisAzimuth) * horizontal,
      anchor.y + elevation, anchor.z + Math.cos(this.axisAzimuth) * horizontal);
    const orbitRadius = Math.hypot(this.position.x - center[0], this.position.z - center[2]);
    this.look.copy(anchor); this.previous.copy(anchor); this.anchor.copy(anchor);
    this.initialized = true;
    const offsetX = this.position.x - anchor.x, offsetZ = this.position.z - anchor.z;
    this.azimuth = Math.atan2(offsetX, offsetZ);
    this.pitch = Math.atan2(elevation, Math.hypot(offsetX, offsetZ));
    return { position: this.position, target: this.look, distance: this.position.distanceTo(anchor),
      desiredDistance: distance, orbitRadius, axisAzimuth: this.axisAzimuth,
      constrained: false, relocated: wasInitialized && (changedAxis || jumped), geometryDerived: false,
      azimuth: this.azimuth, pitch: this.pitch, mode: "axis", axisDirectionKnown: this.axisDirectionKnown };
  }

  update(anchor, deltaSeconds, options = {}) {
    if (!anchor || ![anchor.x, anchor.y, anchor.z].every(Number.isFinite)) return null;
    const axisCenter = options.axisFollow?.center;
    const axisFollow = Array.isArray(axisCenter) && axisCenter.length === 3 && axisCenter.every(Number.isFinite);
    const view = options.platformView;
    const platform = options.fixedFollow && (view?.kind === "caldera" || view?.kind === "gloom" ||
      (view?.kind === "kiln" || view?.kind === "citadel") &&
      Array.isArray(view.center) && view.center.length === 3 && view.center.every(Number.isFinite));
    const mode = options.interior ? "interior" : "exterior";
    const cameraMode = platform ? `${view.kind}-platform` : axisFollow ? "axis" : options.fixedFollow ? `fixed-${mode}` : mode;
    if (cameraMode !== this.mode) { this.reset(); this.mode = cameraMode; }
    if (platform) return this.updatePlatform(anchor, options);
    if (axisFollow) return this.updateAxis(anchor, deltaSeconds, options);
    if (options.fixedFollow) return this.updateFixed(anchor, options);
    if (mode === "interior") return this.updateInterior(anchor, deltaSeconds, options);
    const dt = clamp(Number.isFinite(deltaSeconds) ? deltaSeconds : 0, 0, 0.05);
    const distance = clamp(Number(options.distance) || FOLLOW_DISTANCE, FOLLOW_MIN_DISTANCE, FOLLOW_MAX_DISTANCE);
    const manual = Boolean(options.manual);
    const initialAzimuth = Number.isFinite(options.azimuth) ? options.azimuth : 0.6;
    const initialPitch = clamp(Number.isFinite(options.pitch) ? options.pitch : 0.22, -0.35, 1.2);
    const jumped = this.initialized && (options.discontinuity || this.previous.distanceTo(anchor) > 25);
    const first = !this.initialized || jumped;
    this.anchor.copy(anchor);
    if (first) {
      this.previous.copy(anchor); this.velocity.set(0, 0, 0);
      this.look.copy(anchor); this.position.copy(options.cameraPosition || anchor);
      this.azimuth = initialAzimuth; this.pitch = initialPitch;
      this.initialized = true; this.probeIn = 0; this.solution = null;
    } else if (dt > 0) {
      this.tmp.copy(anchor).sub(this.previous).divideScalar(dt).clampLength(0, 30);
      this.velocity.lerp(this.tmp, 1 - Math.exp(-dt * 5));
    }
    this.previous.copy(anchor);
    // Very small velocity framing, never a future/recorded pose and no guessed
    // eye-height offset: the recorder supplies the character's torso centre.
    this.tmp.copy(this.velocity).multiplyScalar(0.12).clampLength(0, 1.5);
    this.aim.copy(anchor).add(this.tmp);
    this.look.lerp(this.aim, first ? 1 : 1 - Math.exp(-dt * 9));

    const request = `${manual}:${options.interior}:${options.climbAzimuth ?? ""}:${distance}:${manual ? `${initialAzimuth}:${initialPitch}` : "auto"}`;
    this.probeIn -= dt;
    if (!this.solution || this.probeIn <= 0 || request !== this.lastRequest) {
      this.solution = this.selectView({ distance, azimuth: manual ? initialAzimuth : this.azimuth,
        pitch: initialPitch, climbAzimuth: options.climbAzimuth, preferredAzimuth: options.preferredAzimuth, interior: options.interior, manual, sectionPlane: options.sectionPlane });
      this.probeIn = 0.28;
      this.lastRequest = request;
    }
    let solution = this.solution;
    // A cached opening can close as the player walks around a corner. Re-query
    // in the same frame, using the same wide clearance as final placement.
    this.directionAt(this.azimuth, this.pitch);
    let currentSafe = this.clearance(this.anchor, this.direction, distance, true,
      this.sectionAt(this.direction, distance, options.sectionPlane));
    if (!manual && currentSafe < distance * .65 && solution.distance > distance * .7 && this.probeIn < .28) {
      solution = this.solution = this.selectView({ distance, azimuth: this.azimuth,
        pitch: initialPitch, climbAzimuth: options.climbAzimuth, preferredAzimuth: options.preferredAzimuth, interior: options.interior, manual, sectionPlane: options.sectionPlane });
      this.probeIn = .28;
    }
    // Interpolate the orbit, not the chord between camera positions. A Cartesian
    // lerp cuts through a convex cliff even when both orbit endpoints are clear.
    const turn = first || manual ? 1 : 1 - Math.exp(-dt * 2.8);
    let nextAzimuth = this.azimuth + angleDelta(solution.azimuth, this.azimuth) * turn;
    let nextPitch = this.pitch + (solution.pitch - this.pitch) * turn;
    this.directionAt(nextAzimuth, nextPitch);
    let safe = this.clearance(this.anchor, this.direction, distance, true,
      this.sectionAt(this.direction, distance, options.sectionPlane));
    let relocated = false;
    if (!manual && !first && currentSafe > distance * .85 && safe < currentSafe * .8) {
      // Do not abandon an open view to begin an obstructed orbit transition.
      nextAzimuth = this.azimuth; nextPitch = this.pitch; safe = currentSafe;
    }
    // If terrain suddenly closes the current view, cut to a verified clear
    // destination rather than spend seconds looking through the player's body.
    // This is only an automatic emergency transition, never manual orbit.
    if (!manual && safe < distance * .3 && solution.distance > distance * .7) {
      this.directionAt(solution.azimuth, solution.pitch);
      const safeDestination = this.clearance(this.anchor, this.direction, distance, true,
        this.sectionAt(this.direction, distance, options.sectionPlane));
      if (safeDestination > distance * 0.65) {
        nextAzimuth = solution.azimuth; nextPitch = solution.pitch;
        safe = safeDestination; relocated = true;
      }
    }
    this.azimuth = nextAzimuth; this.pitch = nextPitch;
    this.boom = first || relocated ? safe : Math.min(safe, this.boom + (safe - this.boom) * (1 - Math.exp(-dt * 5)));
    this.directionAt(this.azimuth, this.pitch);
    this.position.copy(this.anchor).addScaledVector(this.direction, this.boom);
    if (solution.climbAligned) this.look.copy(this.anchor);
    return { position: this.position, target: this.look, distance: this.position.distanceTo(anchor),
      desiredDistance: distance, constrained: this.position.distanceTo(anchor) < distance * 0.65,
      geometryDerived: solution.normalFound, azimuth: this.azimuth, pitch: this.pitch, relocated, mode: "exterior" };
  }
}
