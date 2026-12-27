"""Export selected 3.2 hazard candidates with direct per-scene source binding.

The optional private audit records the actual Antlion hill frame. Only the
selected Roots marker survey is part of the public map sidecar.
"""
from pathlib import Path
import argparse
import json
import math
from build_maps import game_info, pid
from export_zombie_hazards import (NATIVE_32, ASSEMBLIES, authenticate, extract_map,
                                   publication, require, safe_child, selected_layer, sha)


def hills(scene, hosts, roots, names):
    for obj in hosts:
        scene.env.typetree_generator = scene.gen
        data = obj.read_typetree()
        tid = scene.transform(pid(data['m_GameObject']))
        stage = selected_layer(scene, tid, roots)
        if stage is None or not data.get('m_Enabled'):
            continue
        require(stage == 2, 'Unexpected Antlion stage')
        children = [pid(r) for r in scene.read(tid)['m_Children']]
        children = [t for t in children if scene.read(pid(scene.read(t)['m_GameObject']))['m_Name'] == 'Hill']
        require(len(children) == 1, 'Missing Antlion hill')
        anchor, = children
        hill = scene.read(pid(scene.read(anchor)['m_GameObject']))
        properties = {}
        for ref in hill['m_Component']:
            part = scene.objects[pid(ref['component'])]
            if part.type.name != 'MonoBehaviour':
                continue
            scene.env.typetree_generator = None
            head = part.parse_monobehaviour_head()
            name = names[(head.m_Script.m_FileID, head.m_Script.m_PathID)]
            scene.env.typetree_generator = scene.gen
            properties[name] = part.read_typetree()
        collision = properties.get('CollisionModifier', {})
        climb = properties.get('ClimbModifierSurface', {})
        require(hill['m_IsActive'] and hill['m_Layer'] in (20, 21) and collision.get('standable')
                and collision['m_Enabled'] and not collision['applyEffects']
                and not collision['useBounceCoroutine'] and not collision.get('additionalMods')
                and climb.get('staticClimbCost') and not climb['onlySlideDown']
                and not climb['applyStatus'] and not climb['applyPetrify'] and not climb['slipModifier']
                and climb['speedMultiplier'] == climb['staminaUsageMultiplier'] == 1,
                'Unreviewed antlion surface')
        matrix = scene.world(anchor)[:3].tolist()
        center = scene.world(tid)[:3, 3].tolist()
        require(math.dist(center, [r[3] for r in matrix]) < .001, 'Distinct Antlion and Hill origins')
        yield {'transform': matrix, 'center': center, 'acquire': 12, 'hold': 16, 'standExclusion': 16}


def survey(entry, game, cache, packs, names, proof, extra_survey=None):
    key = entry['mapPackId']
    manifest = json.loads(safe_child(packs, key + '/map-pack.json').read_bytes())
    path = names[entry['sceneName']]
    evidence = proof[Path(path).parts[0]]
    file, = [f for f in evidence['files'] if f['name'] == Path(path).name]
    record = dict(sceneName=entry['sceneName'], mapSlot=entry['mapSlot'],
                  sceneFile=path, sourceSceneSha256=file['sha256'])
    sand = []
    # Keep the hazard audit independent of a later renderer-only inspection,
    # which can also resolve Unity built-ins and is checked against the GLB.
    collected = []
    def survey_hills(scene, hosts, roots, scripts):
        sand.extend(hills(scene, hosts, roots, scripts))
        if extra_survey is not None:
            collected.append(scene)
    result = extract_map((entry, manifest, record, str(cache), str(game), evidence),
                         NATIVE_32, survey_hills)
    mesa = any(m['segment'] == 2 and m['biome'] == 'Mesa' for m in manifest['layers'])
    require(bool(sand) == mesa, 'Unexpected selected antlion placements')
    if extra_survey is not None:
        extra_survey(collected.pop(), manifest)
    return {'map': result, 'hills': sand}


def evidence(game, cache):
    data = game / 'PEAK_Data'
    names, version, build = game_info(game)
    require(str(build) == NATIVE_32 and version.startswith('3.2.0') and len(names) == 208,
            'Expected Steam build 27441198')
    authenticate(data / 'Managed/Assembly-CSharp.dll', ASSEMBLIES[NATIVE_32])
    proofs = {}
    for name in sorted({Path(x).parts[0] for x in names.values()}):
        item = json.loads(safe_child(cache, name + '/extraction-evidence.json').read_bytes())
        require(item['sourceBundle'] == name + '.assetbundle', 'Wrong bundle')
        authenticate(data / 'StreamingAssets/maps' / item['sourceBundle'], item['sourceBundleSha256'])
        proofs[name] = item
    return names, proofs


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    for key in ('game', 'cache', 'packs', 'catalog', 'work', 'out'):
        ap.add_argument('--' + key, type=Path, required=True)
    args = ap.parse_args()
    args.work.mkdir(exist_ok=True, parents=True)
    names, proof = evidence(args.game, args.cache)
    entries = sorted((x for x in json.loads(args.catalog.read_bytes())['mapPacks']
                      if str(x['gameBuildId']) == NATIVE_32 and x.get('enabled', True)), key=lambda x:x['mapSlot'])
    require([x['mapSlot'] for x in entries] == list(range(208)), 'Incomplete native map catalog')
    output = []
    for entry in entries:
        item = survey(entry, args.game, args.cache, args.packs, names, proof)
        output.append(item['map'])
        (args.work / (entry['sceneName'] + '.json')).write_text(json.dumps(item), encoding='utf8')
        print(entry['sceneName'], len(item['map']['markers']), len(item['hills']), flush=True)
    side = publication(NATIVE_32, output, sha(args.game / 'PEAK_Data/resources.assets'),
                       {'nativeSurveySha256': sha(Path(__file__))})
    args.out.write_text(json.dumps(side, ensure_ascii=False, separators=(',', ':')) + '\n', encoding='utf8')


if __name__ == '__main__':
    main()
