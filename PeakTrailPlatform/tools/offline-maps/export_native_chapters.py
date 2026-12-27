"""Resolve native 3.2 campfires and finale nodes against their own scene and layer hashes."""
import argparse
import gc
import hashlib
import json
from pathlib import Path
from UnityPy.helpers.TypeTreeGenerator import TypeTreeGenerator
from build_maps import Scene, pid, game_info
from export_campfire_templates import extract_map


def read_scene(game, scene_path, sha):
    with scene_path.open("rb") as handle:
        if hashlib.file_digest(handle, 'sha256').hexdigest() != sha:
            raise ValueError('Campfire source scene SHA mismatch')
    scene = Scene(scene_path, game, static_only=True)
    scripts = {}
    for obj in scene.objects.values():
        if obj.type.name != 'MonoBehaviour':
            continue
        head = obj.parse_monobehaviour_head()
        key = (head.m_Script.m_FileID, head.m_Script.m_PathID)
        if key not in scripts:
            scripts[key] = head.m_Script.read().m_ClassName
        if scripts[key] == 'MapHandler':
            gen = TypeTreeGenerator(scene.file.unity_version)
            gen.load_local_game(str(game))
            scene.env.typetree_generator = gen
            scene.special['MapHandler'] = obj.read_typetree()
            scene.env.typetree_generator = None
            return scene
    raise ValueError('Missing native MapHandler')


def descendants(scene, root, trail=''):
    go = scene.read(root)
    name = trail + go['m_Name']
    t = scene.transform(root)
    yield name, root, t
    for child in scene.read(t)['m_Children']:
        yield from descendants(scene, pid(scene.read(pid(child))['m_GameObject']), name + '/')


def peak_nodes(scene, peak):
    result = {'landmarks': {}, 'supports': []}
    for path, root, t in descendants(scene, peak['rootGameObject']):
        name = path.split('/')[-1]
        if any(x in name.lower() for x in ('flare', 'final', 'bridge', 'reachedpeak', 'flag')):
            result['landmarks'][path] = list(scene.world(t)[:3, 3])
        if peak['rootName'] != 'Peak_Kiln Variant':
            continue
        for c in scene.read(root)['m_Component']:
            f = pid(c['component'])
            if scene.objects[f].type.name != 'MeshFilter':
                continue
            m = scene.read(f)['m_Mesh']
            if not pid(m):
                continue
            mesh = scene.ptr(m).deref().peek_name()
            if mesh not in ('Rock_Hill', 'Pillar', 'Peak Bridge'):
                continue
            if 'sourceName_LOD_' in name and not name.endswith('LOD_0'):
                continue
            result['supports'].append({'meshName': mesh, 'sourceGameObject': root, 'path': path,
                                       'matrix': scene.world(t).T.flatten().tolist()})
    return result


def survey_slot(path, game, manifest, enclosure, peak):
    scene = read_scene(game, path, peak['sourceSceneSha256'])
    return collect_chapters(scene, manifest, enclosure, peak)


def collect_chapters(scene, manifest, enclosure, peak):
    if (str(manifest.get('gameBuildId')) != '27441198'
        or manifest['mapPackId'] != enclosure['mapPackId'] or manifest['mapPackId'] != peak['mapPackId']
        or manifest['source']['sceneSha256'] != peak['sourceSceneSha256']
        or manifest['layers'][4]['geometrySha256'] != peak['geometrySha256']):
        raise ValueError('Chapter source identity mismatch')
    result = extract_map(scene, manifest, enclosure['enclosures'][0])
    if len(result['chapters']) != 4:
        raise ValueError('Need all four campfires')
    result.update(peak_nodes(scene, peak))
    result.update(mapSlot=manifest['mapSlot'], sceneSha256=peak['sourceSceneSha256'],
                  finale=peak['geometrySha256'], rootName=peak['rootName'])
    return result


def main():
    p = argparse.ArgumentParser(description=__doc__)
    for field in ('game', 'scenes', 'maps', 'packs', 'out'):
        p.add_argument('--' + field, type=Path, required=True)
    args = p.parse_args()
    names, _, build = game_info(args.game)
    if str(build) != '27441198':
        raise ValueError('Wrong game build')
    args.out.mkdir(exist_ok=True, parents=True)
    def index(field):
        return {x['mapSlot']: x for x in json.loads((args.maps / (field + '.27441198.json')).read_bytes())['maps']}
    peaks, enclosures = index('peaks'), index('enclosures')
    for slot in range(208):
        peak = peaks[slot]
        scene = args.scenes / names[peak['sceneName']]
        manifest = json.loads((args.packs / peak['mapPackId'] / 'map-pack.json').read_bytes())
        row = survey_slot(scene, args.game, manifest, enclosures[slot], peak)
        (args.out / str(slot)).with_suffix('.json').write_text(json.dumps(row), encoding='utf-8')
        gc.collect()


if __name__ == '__main__':
    main()
