"""Survey current-build MushroomZombieSpawner candidates without running PEAK.

Only authenticated selected Roots scene roots are exported. Warning circles are
horizontal references for a three-dimensional, gaze/line-of-sight gated wakeup;
they are not guaranteed spawns, live enemy positions, or pursuit boundaries.
"""
from __future__ import annotations

import argparse
from concurrent.futures import ProcessPoolExecutor
import gc
import hashlib
import json
import math
from pathlib import Path
import re

BUILD = '26542162'
ASSEMBLY_SHA = 'a3643f11dc444d86491270b224c0a0caf9126a10b26731feb97fc85ad1d82038'
NATIVE_32 = '27441198'
ASSEMBLIES = {BUILD: ASSEMBLY_SHA, NATIVE_32: 'c1335179372694dcbbfaa36438faab06c78507cdc101232bddd38f3b05caff6b'}
TYPE = {'id': 'animal-mushroom-zombie', 'category': 'animal', 'name': '小僵尸预设点',
        'nameEn': 'Mushroom zombie spawn', 'color': '#ef625b'}
FIELDS = {'distanceBeforeWakeup': 20.0, 'lookAngleBeforeWakeup': 60.0,
          'distanceToEnable': 40.0, 'distanceBeforeChase': 10.0,
          'zombieSprintDistance': 10.0, 'zombieLungeDistance': 4.0,
          'initialWakeUpTime': 2.0, 'lifetime': 120.0}
_authenticated = {}


def sha(path):
    with Path(path).open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def require(value, message):
    if not value:
        raise ValueError(message)


def safe_child(root, name):
    root = Path(root).resolve()
    result = (root / name).resolve()
    require(result.is_relative_to(root) and result != root, 'Unsafe source path')
    return result


def authenticate(path, expected, size=None):
    path = Path(path)
    stat = path.stat()
    key = (str(path.resolve()), stat.st_size, stat.st_mtime_ns, expected)
    require(size is None or stat.st_size == size, f'Source size mismatch: {path.name}')
    if key not in _authenticated:
        require(sha(path) == expected, f'Source SHA-256 mismatch: {path.name}')
        _authenticated[key] = True


def validate_prefab(data):
    require(bool(data.get('isNPCZombie')), 'Expected an NPC zombie prefab')
    require(bool(data.get('m_Enabled')), 'Zombie prefab component is disabled')
    for field, value in FIELDS.items():
        require(data.get(field) == value, f'Unaudited zombie prefab rule: {field}')


def conditions(data, prefab):
    validate_prefab(prefab)
    cull = bool(data['cullRandomly'])
    return {'distanceBeforeWakeup': prefab['distanceBeforeWakeup'],
            'distanceMetric': 'three-dimensional', 'requiresLineOfSight': True,
            'lookAngleBeforeWakeup': prefab['lookAngleBeforeWakeup'],
            'gazeOwner': 'player-head', 'distanceToEnable': prefab['distanceToEnable'],
            'cullRandomly': cull, 'retentionProbability': 0.333 if cull else 1,
            'minAscent': 0, 'hazardSetting': 'Hazard_Zombies',
            'hazardSettingEnabled': True, 'serializedEnabled': True,
            'masterClientSpawnOnly': True, 'spawnOncePerSpawner': True}


def selected_layer(scene, transform_id, roots):
    """Follow only a candidate's ancestors, preserving canonical root activation."""
    from build_maps import pid
    current = transform_id
    seen = set()
    while current:
        require(current not in seen, 'Cyclic Transform ancestry')
        seen.add(current)
        if current in roots:
            return roots[current]
        tree = scene.read(current)
        if not scene.read(pid(tree['m_GameObject'])).get('m_IsActive'):
            return None
        current = pid(tree['m_Father'])
    return None


def validate_map(entry, manifest, receipt, build=BUILD):
    require(manifest['mapPackId'] == entry['mapPackId']
            and build in ASSEMBLIES and str(manifest['gameBuildId']) == build
            and manifest['sceneName'] == entry['sceneName'] == receipt['sceneName']
            and manifest['mapSlot'] == entry['mapSlot'] == receipt['mapSlot']
            and manifest['source']['sceneSha256'] == receipt['sourceSceneSha256']
            and manifest['source']['sceneFile'] == receipt['sceneFile'],
            'Current manifest/receipt identity mismatch')


def verify_loaded_files(scene, directory, evidence):
    """Authenticate the actual dependencies UnityPy consulted, not only the scene."""
    files = {item['name'].casefold(): item for item in evidence['files']}
    for loaded in scene.env.files.values():
        name = Path(loaded.name).name
        require(name.casefold() in files, f'Unreviewed scene dependency: {name}')
        item = files[name.casefold()]
        authenticate(safe_child(directory, item['name']), item['sha256'], item['bytes'])


def extract_map(job, build=BUILD, survey=None):
    # UnityPy/native type-tree modules are lazy so validation tests need no game.
    from build_maps import Scene, pid
    from UnityPy.helpers.TypeTreeGenerator import TypeTreeGenerator
    from UnityPy.classes import PPtr
    entry, manifest, map_receipt, cache, game, evidence = job
    validate_map(entry, manifest, map_receipt, build)
    path = safe_child(cache, map_receipt['sceneFile'])
    authenticate(path, map_receipt['sourceSceneSha256'])
    scene = Scene(path, Path(game), static_only=True)
    scene.gen = TypeTreeGenerator(scene.file.unity_version)
    scene.gen.load_local_game(str(game))
    names, candidates, hosts = {}, [], []
    for obj in scene.objects.values():
        if obj.type.name != 'MonoBehaviour':
            continue
        scene.env.typetree_generator = None
        head = obj.parse_monobehaviour_head()
        key = (head.m_Script.m_FileID, head.m_Script.m_PathID)
        if key not in names:
            names[key] = head.m_Script.read().m_ClassName
        name = names[key]
        if name == 'MapHandler':
            scene.env.typetree_generator = scene.gen
            scene.special[name] = obj.read_typetree()
        elif name == 'MushroomZombieSpawner':
            candidates.append(obj)
        elif survey is not None and name == 'Antlion':
            hosts.append(obj)
    require('MapHandler' in scene.special, 'Source scene has no MapHandler')
    roots = {}
    for index, segment in scene.layers():
        for field in ('_segmentParent', '_segmentCampfire'):
            if pid(segment.get(field, {})):
                roots[scene.transform(pid(segment[field]))] = index
    layers = {layer['segment']: layer for layer in manifest['layers']}
    # Audit the selected native route independently of the web manifest.
    route = scene.route()
    for segment in route['segments']:
        require(segment['index'] in layers and layers[segment['index']]['biome'] == segment['biome'],
                'Selected native biome differs from canonical layer')
    prefab_cache, markers = {}, []
    ignored = 0
    for obj in candidates:
        scene.env.typetree_generator = scene.gen
        data = obj.read_typetree()
        tid = scene.transform(pid(data['m_GameObject']))
        segment = selected_layer(scene, tid, roots)
        if not data.get('m_Enabled') or segment is None:
            ignored += 1
            continue
        layer = layers[segment]
        require(layer['biome'] == 'Roots', 'Zombie spawner is in a selected non-Roots biome')
        reference = data['mushroomZombiePrefab']
        key = (reference['m_FileID'], reference['m_PathID'])
        if key not in prefab_cache:
            prefab = scene.ptr(reference).deref()
            prefab_data = prefab.read_typetree()
            go = PPtr(**prefab_data['m_GameObject'], assetsfile=prefab.assets_file).read()
            require(go.m_Name == 'MushroomZombie', 'Unexpected scene zombie prefab name')
            validate_prefab(prefab_data)
            prefab_cache[key] = (prefab_data, {
                'file': prefab.assets_file.name, 'pathId': str(prefab.path_id),
                'gameObjectPathId': str(pid(prefab_data['m_GameObject'])),
                'objectSha256': hashlib.sha256(prefab.get_raw_data()).hexdigest()})
        prefab_data, prefab_source = prefab_cache[key]
        position = scene.world(tid)[:3, 3]
        require(all(math.isfinite(value) for value in position), 'Invalid spawner world position')
        markers.append({'id': f'{layer["id"]}:zombie-spawner:{obj.path_id}',
                        'type': TYPE['id'], 'category': 'animal', 'name': TYPE['name'],
                        'pos': [round(float(value), 6) for value in position],
                        'segment': segment, 'layerId': layer['id'],
                        'placement': 'randomized-candidate',
                        'warningRadius': prefab_data['distanceBeforeWakeup'],
                        'source': {'sourceKind': 'serialized-scene-component',
                                   'component': 'MushroomZombieSpawner',
                                   'componentPathId': str(obj.path_id), 'transformPathId': str(tid),
                                   'anchor': 'component-world-position',
                                   'sceneSha256': map_receipt['sourceSceneSha256'],
                                   'geometrySha256': layer['geometrySha256'],
                                   'prefab': prefab_source,
                                   'conditions': conditions(data, prefab_data)}})
    if survey is not None:
        survey(scene, hosts, roots, names)
    verify_loaded_files(scene, path.parent, evidence)
    # Loading, metadata parsing and rule validation above never execute Unity.
    result = {'mapPackId': manifest['mapPackId'], 'sceneName': manifest['sceneName'],
              'mapSlot': manifest['mapSlot'], 'sourceSceneSha256': map_receipt['sourceSceneSha256'],
              'layers': [{'id': layer['id'], 'segment': layer['segment'],
                          'geometrySha256': layer['geometrySha256']} for layer in manifest['layers']],
              'markers': markers,
              'audit': {'serializedSpawners': len(candidates), 'ignoredInactiveOrUnselected': ignored,
                        'duplicatePositions': len(markers) - len({tuple(m['pos']) for m in markers}),
                        'selectedRoots': any(layer['biome'] == 'Roots' for layer in manifest['layers'])}}
    require(len({marker['id'] for marker in markers}) == len(markers), 'Duplicate spawner identity')
    del scene
    gc.collect()
    return result


def publication(build, maps, resources, proof):
    return {'schemaVersion': 1, 'gameBuildId': build,
              'source': {'kind': 'serialized-scene-hazard-survey',
                         'hazardCoverage': 'Selected Roots NPC spawn candidates. Radius is a horizontal reference for 3D wakeup distance, player gaze and terrain line of sight; random culling, run settings and runtime population limits still apply.',
                         'assemblySha256': ASSEMBLIES[build],
                         'resourcesSha256': resources,
                         **proof,
                         'exporterSha256': sha(Path(__file__)),
                         'rules': {'prefabFields': FIELDS,
                                   'wakeup': 'distance < 20m; player head gaze angle <= 60 degrees; terrain linecast clear; valid living non-bot target',
                                   'activation': 'any Character.Center <= 40m from the source spawner; master client; ZombieManager population limit',
                                   'chase': '(distanceToTarget >= distanceBeforeChase OR timeSpentAwake > 2s) AND line of sight; not a circular pursuit boundary',
                                   'spawnSetting': 'Hazard_Zombies != 0 AND currentAscent >= 0',
                                   'despawn': 'no character within 100m; sleeping/dead with none within 45m; dead for 10s; owner-controlled',
                                   'lifetime': '120s threshold affects fall/pass-out death handling, not a guaranteed timed despawn',
                                   'sources': ['MushroomZombieSpawner.Start/ReadyToSpawn/Spawn',
                                               'MushroomZombie.DoSleeping/HasLineOfSight/DoIdle/ReadyToDisable',
                                               'Ascents.shouldSpawnZombie', 'ZombieManager.Update']}},
              'types': [TYPE], 'maps': maps}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--game', type=Path, required=True)
    parser.add_argument('--cache', type=Path, required=True)
    parser.add_argument('--catalog', type=Path, required=True)
    parser.add_argument('--manifests', type=Path, required=True)
    parser.add_argument('--receipt', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--jobs', type=int, choices=(1, 2, 3), default=2)
    parser.add_argument('--progress-dir', type=Path)
    args = parser.parse_args()
    receipt = json.loads(args.receipt.read_text(encoding='utf8'))
    require(receipt.get('verified') is True and receipt.get('targetBuildId') == BUILD
            and receipt['assembly']['sha256'] == ASSEMBLY_SHA, 'Unsupported current-build receipt')
    steam = (args.game.parent.parent / 'appmanifest_3527290.acf').read_text(encoding='utf8')
    require(re.search(r'"buildid"\s+"' + BUILD + r'"', steam), 'Installed Steam build differs')
    data = args.game / 'PEAK_Data'
    authenticate(data / 'Managed/Assembly-CSharp.dll', ASSEMBLY_SHA)
    authenticate(data / 'resources.assets', receipt['sceneOrder']['assetSha256'])
    bundle_evidence = {}
    for bundle in receipt['bundles']:
        native = safe_child(data, bundle['file'])
        authenticate(native, bundle['sha256'], bundle['bytes'])
        directory = safe_child(args.cache, native.stem)
        file = directory / 'extraction-evidence.json'
        authenticate(file, bundle['extractionEvidenceSha256'])
        evidence = json.loads(file.read_text(encoding='utf8'))
        require(evidence['sourceBundleSha256'] == bundle['sha256'], 'Cache bundle identity differs')
        bundle_evidence[native.stem] = evidence
    catalog = json.loads(args.catalog.read_text(encoding='utf8'))
    entries = sorted((entry for entry in catalog['mapPacks'] if entry.get('enabled')
                      and str(entry['gameBuildId']) == BUILD), key=lambda value: value['mapSlot'])
    require(len(entries) == 208 and [entry['mapSlot'] for entry in entries] == list(range(208)),
            'Expected every current canonical map exactly once')
    receipts = {entry['mapSlot']: entry for entry in receipt['maps']}
    jobs = []
    for entry in entries:
        manifest = json.loads(safe_child(args.manifests, entry['mapPackId'] + '/map-pack.json').read_text(encoding='utf8'))
        record = receipts[entry['mapSlot']]
        validate_map(entry, manifest, record)
        jobs.append((entry, manifest, record, str(args.cache), str(args.game),
                     bundle_evidence[Path(record['sceneFile']).parts[0]]))
    maps = []
    if args.progress_dir:
        args.progress_dir.mkdir(parents=True, exist_ok=True)
    with ProcessPoolExecutor(max_workers=args.jobs) as pool:
        for result in pool.map(extract_map, jobs):
            maps.append(result)
            if args.progress_dir:
                (args.progress_dir / (result['sceneName'] + '.json')).write_text(
                    json.dumps(result, ensure_ascii=False, separators=(',', ':')), encoding='utf8')
            print(f'{result["sceneName"]}: {len(result["markers"])} zombie candidates', flush=True)
    output = publication(BUILD, maps, receipt['sceneOrder']['assetSha256'], {'mapEquivalenceReceiptSha256': sha(args.receipt)})
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(output, ensure_ascii=False, separators=(',', ':')) + '\n', encoding='utf8')
    counts = [len(result['markers']) for result in maps if result['audit']['selectedRoots']]
    print(json.dumps({'maps': len(maps), 'rootsMaps': len(counts), 'totalCandidates': sum(counts),
                      'minimumPerRoots': min(counts), 'maximumPerRoots': max(counts),
                      'outputBytes': args.output.stat().st_size}), flush=True)


if __name__ == '__main__':
    main()
