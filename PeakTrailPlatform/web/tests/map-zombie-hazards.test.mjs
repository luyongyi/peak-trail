import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeMapLoot, lootForLayers } from '../src/map-loot.js';

function fixture() {
  const hash = 'a'.repeat(64);
  const layer = { id: 'segment-01-roots', biome: 'Roots', segment: 1, geometrySha256: hash };
  const manifest = { gameBuildId: '26542162', mapPackId: `sha256-${hash}`, mapSlot: 0,
    sceneName: 'Level_0', source: { sceneSha256: hash }, layers: [layer] };
  const marker = { id: 'roots:zombie:1', type: 'animal-mushroom-zombie', category: 'animal',
    placement: 'randomized-candidate', layerId: layer.id, segment: 1, pos: [1, 2, 3], warningRadius: 20,
    source: { sourceKind: 'serialized-scene-component', component: 'MushroomZombieSpawner',
      componentPathId: '123', anchor: 'component-world-position', sceneSha256: hash, geometrySha256: hash,
      conditions: { distanceBeforeWakeup: 20, distanceMetric: 'three-dimensional', requiresLineOfSight: true,
        lookAngleBeforeWakeup: 60, cullRandomly: true, retentionProbability: 0.333, minAscent: 0 } } };
  const raw = { schemaVersion: 1, gameBuildId: manifest.gameBuildId,
    types: [{ id: marker.type, category: 'animal', name: '小僵尸预设点', nameEn: 'Mushroom zombie spawn' }],
    maps: [{ mapPackId: manifest.mapPackId, mapSlot: 0, sceneName: manifest.sceneName,
      sourceSceneSha256: hash, layers: [layer], markers: [marker] }] };
  return { raw, manifest, marker };
}

test('verified Roots spawn candidates retain native warning semantics and only appear in their own chapter', () => {
  const { raw, manifest, marker } = fixture();
  const result = normalizeMapLoot(raw, manifest);
  assert.ok(result);
  assert.deepEqual(result.markers[0].source.conditions, marker.source.conditions);
  assert.equal(result.markers[0].warningRadius, 20);
  assert.equal(result.markers[0].placement, 'randomized-candidate');
  assert.equal(lootForLayers(result.markers, manifest.layers, 1).length, 1);
  assert.equal(lootForLayers(result.markers, manifest.layers, 0).length, 0);
});

test('unverified positions, another biome, and fabricated warning radii are rejected', () => {
  const changes = [
    ({ marker }) => { marker.warningRadius = 0; },
    ({ marker }) => { marker.warningRadius = 200; },
    ({ marker }) => { marker.warningRadius = NaN; },
    ({ marker }) => { marker.warningRadius = '20'; },
    ({ marker }) => { delete marker.warningRadius; },
    ({ marker }) => { marker.warningRadius = 40; },
    ({ marker }) => { marker.placement = 'fixed'; },
    ({ marker }) => { marker.source.component = 'Spawner'; },
    ({ marker }) => { marker.source.sourceKind = 'geometry'; },
    ({ marker }) => { delete marker.source.geometrySha256; },
    ({ marker }) => { marker.source.sceneSha256 = 'b'.repeat(64); },
    ({ marker }) => { marker.source.conditions.distanceMetric = 'horizontal'; },
    ({ marker }) => { marker.source.conditions.requiresLineOfSight = false; },
    ({ marker }) => { delete marker.source.conditions.lookAngleBeforeWakeup; },
    ({ marker }) => { marker.source.conditions.lookAngleBeforeWakeup = 360; },
    ({ manifest }) => { manifest.layers[0].biome = 'Jungle'; },
  ];
  for (const change of changes) {
    const f = fixture(); change(f);
    assert.equal(normalizeMapLoot(f.raw, f.manifest), null, change.toString());
  }
});

test('ordinary animal markers cannot accidentally inherit a zombie warning radius', () => {
  const { raw, manifest, marker } = fixture();
  marker.type = raw.types[0].id = 'animal-capybara';
  assert.equal(normalizeMapLoot(raw, manifest), null);
  delete marker.warningRadius;
  assert.ok(normalizeMapLoot(raw, manifest));
});
