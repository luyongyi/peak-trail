import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from '../../vendor/three/0.180.0/build/three.module.js';
import { FollowOcclusionModules, prepareFollowOcclusionMesh, applyFollowOcclusion } from '../src/follow-occlusion.js';
import { FollowTerrainQuery } from '../src/follow-terrain.js';

function fixture() {
  const root = new THREE.Group(), original = new THREE.BoxGeometry(1, 1, .4);
  const shared = {}, neighbour = {}, rear = {};
  const meshes = [];
  function batch(points, modules, { protectedFloor = false, geometry = original } = {}) {
    const mesh = new THREE.InstancedMesh(geometry, new THREE.MeshBasicMaterial(), points.length);
    points.forEach((point, index) => mesh.setMatrixAt(index, new THREE.Matrix4().makeTranslation(...point)));
    geometry.computeBoundingBox();
    modules.forEach((module, index) => {
      module.followBounds ||= new THREE.Box3();
      module.followBounds.union(geometry.boundingBox.clone().translate(new THREE.Vector3(...points[index])));
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.userData.followModules = modules;
    mesh.userData.followOcclusionProtected = protectedFloor;
    prepareFollowOcclusionMesh(mesh, THREE);
    root.add(mesh); meshes.push(mesh); return mesh;
  }
  const front = batch([[0, 0, 6], [5, 0, 6]], [shared, neighbour]);
  const secondFace = batch([[4, 3, 6]], [shared]);
  const behind = batch([[0, 0, 3]], [rear]);
  const contact = batch([[0, 0, .1]], [{}]);
  const passage = batch([[0, 0, 4]], [{}], { protectedFloor: true });
  const camera = new THREE.PerspectiveCamera(40, 1, .08, 100);
  camera.position.set(0, 0, 10); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
  const anchor = new THREE.Vector3(), query = new FollowTerrainQuery(THREE).setRoots([root]);
  const controller = new FollowOcclusionModules(THREE); controller.setRoots([root]);
  const options = { query, camera, anchor, radius: 2 };
  const mask = mesh => [...mesh.geometry.getAttribute('peakFollowHidden')?.array || []];
  return { root, original, front, secondFace, behind, contact, passage, camera, anchor, query, controller, options, mask };
}

test('hide every blocking module with its other faces, but not another instance or contact floor', () => {
  const f = fixture();
  assert.equal(f.controller.update(f.options), 2);
  assert.deepEqual(f.mask(f.front), [1, 0]);
  assert.deepEqual(f.mask(f.secondFace), [1], 'a second primitive hides even outside the ray footprint');
  assert.deepEqual(f.mask(f.behind), [1], 'the next object behind the first obstruction hides in the same update');
  assert.deepEqual(f.mask(f.contact), [0]);
  assert.deepEqual(f.mask(f.passage), [0], 'protected passage always binds a visible mask');
});

test('hidden masks never change geometry queries or instance matrices, and unchanged masks are not uploaded again', () => {
  const f = fixture(), tree = f.query.tree, version = f.front.instanceMatrix.version;
  const matrix = [...f.front.instanceMatrix.array];
  f.controller.update(f.options);
  const maskVersion = f.front.geometry.getAttribute('peakFollowHidden').version;
  for (let frame = 0; frame < 60; frame++) assert.equal(f.controller.update({ ...f.options, deltaSeconds: 1/60 }), 2);
  assert.equal(f.query.tree, tree);
  assert.equal(f.front.instanceMatrix.version, version);
  assert.deepEqual([...f.front.instanceMatrix.array], matrix);
  assert.equal(f.front.geometry.getAttribute('peakFollowHidden').version, maskVersion);
  assert.deepEqual(f.mask(f.front), [1, 0]);
});

test('moving the view away, resetting follow, and changing roots restore complete modules', () => {
  const f = fixture(); f.controller.update(f.options);
  f.camera.position.x = 20; f.anchor.x = 20; f.camera.updateMatrixWorld();
  assert.equal(f.controller.update({ ...f.options, deltaSeconds: 0 }), 0, 'teleport bypasses throttling');
  assert.deepEqual(f.mask(f.front), [0, 0]);
  f.camera.position.x = 0; f.anchor.x = 0; f.camera.updateMatrixWorld();
  f.controller.update(f.options); f.controller.reset();
  assert.deepEqual(f.mask(f.front), [0, 0]); assert.deepEqual(f.mask(f.secondFace), [0]);
  f.controller.update(f.options); f.controller.setRoots([]);
  assert.deepEqual(f.mask(f.behind), [0]); assert.equal(f.controller.modules.size, 0);
  f.controller.setRoots([f.root]); f.controller.update(f.options); f.controller.dispose();
  assert.deepEqual(f.mask(f.front), [0, 0]); assert.equal(f.controller.modules.size, 0);
});

test('module masks are batch-local while all large vertex/index buffers remain shared', () => {
  const f = fixture();
  assert.notEqual(f.front.geometry, f.secondFace.geometry);
  assert.equal(f.front.geometry.attributes.position, f.original.attributes.position);
  assert.equal(f.front.geometry.index, f.original.index);
  assert.notEqual(f.front.geometry.attributes.peakFollowHidden, f.secondFace.geometry.attributes.peakFollowHidden);
  assert.equal(f.original.attributes.peakFollowHidden, undefined);
  assert.deepEqual(f.front.geometry.groups, f.original.groups);
});

test('side rays catch foreground beside the anchor but stop before contact surfaces', () => {
  const f = fixture();
  f.front.setMatrixAt(0, new THREE.Matrix4().makeTranslation(.9, 0, 5));
  f.front.instanceMatrix.needsUpdate = true;
  f.behind.visible = false;
  assert.equal(f.controller.update(f.options), 1);
  assert.deepEqual(f.mask(f.front), [1, 0]);
  assert.deepEqual(f.mask(f.contact), [0]);
  f.front.visible = false;
  assert.equal(f.controller.update(f.options), 0, 'actual visibility still applies to hidden modules');
});

function coastFixture() {
  const root = new THREE.Group();
  function add(size, point, module = {}, options = {}) {
    const geometry = new THREE.BoxGeometry(...size), matrix = new THREE.Matrix4().makeTranslation(...point);
    const mesh = new THREE.InstancedMesh(geometry, new THREE.MeshBasicMaterial(options), 1);
    mesh.setMatrixAt(0, matrix); mesh.instanceMatrix.needsUpdate = true;
    geometry.computeBoundingBox();
    module.followBounds ||= new THREE.Box3();
    module.followBounds.union(geometry.boundingBox.clone().applyMatrix4(matrix));
    mesh.userData.followModules = [module]; prepareFollowOcclusionMesh(mesh, THREE);
    root.add(mesh); return mesh;
  }
  const camera = new THREE.PerspectiveCamera(40, 1, .08, 200);
  const anchor = new THREE.Vector3(0, .3, 0);
  camera.position.set(0, 8, 10); camera.lookAt(anchor); camera.updateMatrixWorld();
  const controller = new FollowOcclusionModules(THREE), query = new FollowTerrainQuery(THREE);
  const options = { query, camera, anchor, radius: 9 };
  const setup = () => { query.setRoots([root]); controller.setRoots([root]); };
  const mask = mesh => mesh.geometry.getAttribute('peakFollowHidden').getX(0);
  return { root, add, camera, anchor, controller, options, setup, mask };
}

test('a descending shore view keeps the broad sand base and hides only the independent foreground rock', () => {
  const f = coastFixture();
  const sand = f.add([40, .2, 30], [0, -.8, 0]);
  const rock = f.add([2, 2, .5], [0, 4, 5]);
  const shell = f.add([.5, 1, .5], [1, 4, 5], rock.userData.followModules[0], { transparent: true, opacity: .5 });
  f.setup();
  const eye = f.camera.position.clone();
  assert.equal(f.controller.update(f.options), 1);
  assert.equal(f.mask(sand), 0, 'never punch a rectangular hole down to the water');
  assert.equal(f.mask(rock), 1); assert.equal(f.mask(shell), 1, 'the confirmed rock still hides as one complete module');
  assert.deepEqual(f.camera.position, eye, 'occlusion does not push the camera towards the player');
});

test('a nearby support protects all its source material slots, including a foreground lip', () => {
  const f = coastFixture(), shared = {};
  const floor = f.add([6, .2, 8], [0, -.8, 0], shared);
  const lip = f.add([2, 2, .5], [0, 4, 5], shared);
  f.setup();
  assert.equal(f.controller.update(f.options), 0);
  assert.equal(f.mask(floor), 0); assert.equal(f.mask(lip), 0);
  f.root.position.set(100, 20, -150); f.root.scale.z = -1;
  f.camera.position.set(100, 28, -160); f.anchor.set(100, 20.3, -150);
  f.camera.lookAt(f.anchor); f.camera.updateMatrixWorld(); f.setup();
  assert.equal(f.controller.update(f.options), 0, 'support protection uses the same transformed viewer coordinates');
  assert.equal(f.mask(floor), 0);
});

test('a large combined renderer ahead of the player is retained even without nearby contact', () => {
  const f = coastFixture();
  const ground = f.add([40, 1, 30], [0, 4, 20]);
  f.setup();
  assert.equal(f.controller.update(f.options), 0);
  assert.equal(f.mask(ground), 0, 'a hit on one edge must not remove the whole terrain chunk');
});

test('zooming out does not widen the hide footprint into unrelated rocks on either side', () => {
  const f = coastFixture();
  const side = f.add([.5, 1, .5], [4.5, 4.15, 5]);
  f.setup();
  assert.equal(f.controller.update(f.options), 0);
  assert.equal(f.mask(side), 0);
});

test('a tall narrow tree ahead of the player still hides; height alone does not make it continuous terrain', () => {
  const f = coastFixture();
  const trunk = f.add([1, 20, 1], [0, 6, 5]);
  f.setup();
  assert.equal(f.controller.update(f.options), 1);
  assert.equal(f.mask(trunk), 1);
});

test('one protected primitive protects its shared source module from hits on another primitive', () => {
  const f = fixture();
  f.secondFace.userData.followOcclusionProtected = true;
  f.controller.setRoots([f.root]);
  assert.equal(f.controller.update(f.options), 1);
  assert.deepEqual(f.mask(f.front), [0, 0]); assert.deepEqual(f.mask(f.secondFace), [0]);
  assert.deepEqual(f.mask(f.behind), [1]);
});

test('unclassified sources stay visible and contact protection bypasses the throttled broad-phase interval', () => {
  const f = fixture();
  delete f.front.userData.followModules[0].followBounds;
  f.controller.setRoots([f.root]);
  assert.equal(f.controller.update(f.options), 1);
  assert.deepEqual(f.mask(f.front), [0, 0], 'unknown source bounds are not permission to erase a renderer');
  f.anchor.z = 1.4;
  assert.equal(f.controller.update({ ...f.options, deltaSeconds: 0 }), 0);
  assert.deepEqual(f.mask(f.behind), [0], 'approaching the support restores it immediately');
});

test('a removed recorded instance is not revived by resetting camera visibility', () => {
  const f = fixture(); f.controller.update(f.options);
  f.front.setMatrixAt(0, new THREE.Matrix4().makeScale(0, 0, 0)); f.front.instanceMatrix.needsUpdate = true;
  f.controller.update(f.options); f.controller.reset();
  const matrix = new THREE.Matrix4(); f.front.getMatrixAt(0, matrix);
  assert.equal(matrix.determinant(), 0);
  assert.equal(f.front.visible, true);
});

test('opaque Standard and Basic shaders discard entire instances without edge gradients', () => {
  for (const Material of [THREE.MeshStandardMaterial, THREE.MeshBasicMaterial]) {
    const material = new Material(), subject = { value: new THREE.Vector4(0, 0, -10, 2) };
    applyFollowOcclusion(material, subject);
    const shader = { uniforms: {}, vertexShader: '#include <begin_vertex>', fragmentShader: '#include <clipping_planes_fragment>' };
    material.onBeforeCompile(shader);
    assert.equal(shader.uniforms.peakFollowSubject, subject);
    assert.match(shader.vertexShader, /vPeakFollowHidden = peakFollowHidden/);
    assert.match(shader.fragmentShader, /vPeakFollowHidden > 0.5\) discard/);
    assert.doesNotMatch(shader.fragmentShader, /smoothstep|vViewPosition|Bayer|radius/);
    assert.deepEqual(material.defaultAttributeValues.peakFollowHidden, [0]);
    assert.equal(material.transparent, false); assert.equal(material.depthWrite, true);
  }
});


test('transparent material slots follow their solid owner without making unrelated effects obstruct the view', () => {
  const f = fixture();
  f.secondFace.material.transparent = true;
  f.secondFace.material.depthWrite = false;
  f.secondFace.material.userData.peakSourceEffect = { kind: 'antisphere' };
  assert.equal(f.controller.update(f.options), 2);
  assert.deepEqual(f.mask(f.secondFace), [1]);
  // Put the effect in the ray but remove its solid owner. It cannot trigger
  // whole-module hiding by itself, even though it accepts a shared hide mask.
  f.front.visible = false;
  f.secondFace.setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, 0, 6));
  f.secondFace.instanceMatrix.needsUpdate = true;
  assert.equal(f.controller.update(f.options), 1);
  assert.deepEqual(f.mask(f.secondFace), [0]);
});
