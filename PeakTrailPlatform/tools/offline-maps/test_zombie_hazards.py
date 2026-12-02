import hashlib
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest

from export_zombie_hazards import (FIELDS, authenticate, conditions, safe_child,
                                   selected_layer, validate_map, validate_prefab,
                                   verify_loaded_files)


def prefab(**changes):
    return dict(FIELDS, isNPCZombie=1, m_Enabled=1, **changes)


class ZombieSurveyTests(unittest.TestCase):
    def test_serialized_prefab_overrides_class_defaults_and_keeps_gaze_los(self):
        result = conditions({'cullRandomly': True}, prefab())
        self.assertEqual(result['distanceBeforeWakeup'], 20)
        self.assertEqual(result['distanceToEnable'], 40)
        self.assertEqual(result['lookAngleBeforeWakeup'], 60)
        self.assertTrue(result['requiresLineOfSight'])
        self.assertEqual(result['gazeOwner'], 'player-head')
        self.assertEqual(result['distanceMetric'], 'three-dimensional')
        self.assertEqual(result['retentionProbability'], .333)
        self.assertEqual(result['minAscent'], 0)
        self.assertEqual(result['hazardSetting'], 'Hazard_Zombies')
        self.assertTrue(result['masterClientSpawnOnly'])
        self.assertTrue(result['spawnOncePerSpawner'])

    def test_nonrandom_spawner_still_has_runtime_requirements(self):
        result = conditions({'cullRandomly': False}, prefab())
        self.assertEqual(result['retentionProbability'], 1)
        self.assertTrue(result['hazardSettingEnabled'])
        self.assertEqual(result['minAscent'], 0)

    def test_unreviewed_prefab_cannot_silently_publish_guessed_circle(self):
        for field, value in [('distanceBeforeWakeup', 30), ('lookAngleBeforeWakeup', 30),
                             ('distanceToEnable', 45), ('isNPCZombie', 0), ('m_Enabled', 0)]:
            data = prefab()
            data[field] = value
            with self.subTest(field=field), self.assertRaises(ValueError):
                validate_prefab(data)

    def test_current_manifest_scene_build_slot_and_hash_are_all_bound(self):
        entry = {'mapPackId': 'sha256-example', 'sceneName': 'Level_1', 'mapSlot': 1}
        record = {'sceneName': 'Level_1', 'mapSlot': 1,
                  'sourceSceneSha256': 'a' * 64, 'sceneFile': 'bundle/BuildPlayer-Level_1'}
        manifest = dict(entry, gameBuildId='26542162', source={
            'sceneSha256': record['sourceSceneSha256'], 'sceneFile': record['sceneFile']})
        validate_map(entry, manifest, record)
        for key, value in [('gameBuildId', '26155610'), ('mapPackId', 'sha256-other'),
                           ('mapSlot', 2), ('sceneName', 'Level_2')]:
            with self.subTest(key=key), self.assertRaises(ValueError):
                validate_map(entry, dict(manifest, **{key: value}), record)
        with self.assertRaises(ValueError):
            validate_map(entry, dict(manifest, source=dict(manifest['source'], sceneSha256='b' * 64)), record)

    def test_inactive_child_is_excluded_but_selected_scene_root_is_runtime_activated(self):
        ptr = lambda value: {'m_PathID': value}
        data = {1: {'m_GameObject': ptr(101), 'm_Father': ptr(2)},
                2: {'m_GameObject': ptr(102), 'm_Father': ptr(3)},
                3: {'m_GameObject': ptr(103), 'm_Father': ptr(0)},
                101: {'m_IsActive': 1}, 102: {'m_IsActive': 1}, 103: {'m_IsActive': 0}}
        scene = SimpleNamespace(read=lambda key: data[key])
        self.assertEqual(selected_layer(scene, 1, {3: 1}), 1)
        self.assertIsNone(selected_layer(scene, 1, {}))
        data[102]['m_IsActive'] = 0
        self.assertIsNone(selected_layer(scene, 1, {3: 1}))

    def test_corrupt_scene_and_dependency_hashes_are_rejected(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            source = root / 'BuildPlayer-Level_1'
            source.write_bytes(b'authentic scene')
            good = hashlib.sha256(source.read_bytes()).hexdigest()
            authenticate(source, good)
            with self.assertRaises(ValueError):
                authenticate(source, '0' * 64)
            with self.assertRaises(ValueError):
                authenticate(source, good, 999)
            asset = root / 'BuildPlayer-Level_1.sharedAssets'
            asset.write_bytes(b'authenticated prefab dependency')
            evidence = {'files': [{'name': asset.name, 'bytes': asset.stat().st_size,
                                   'sha256': hashlib.sha256(asset.read_bytes()).hexdigest()}]}
            scene = SimpleNamespace(env=SimpleNamespace(files={'dependency':
                SimpleNamespace(name=asset.name.lower())}))
            verify_loaded_files(scene, root, evidence)
            evidence['files'][0]['sha256'] = '0' * 64
            with self.assertRaises(ValueError):
                verify_loaded_files(scene, root, evidence)
            with self.assertRaises(ValueError):
                safe_child(root, '../outside-game-input')


if __name__ == '__main__':
    unittest.main()
