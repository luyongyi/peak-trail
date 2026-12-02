"""Add original item/placed-object meshes and a sourced NPC portrait to a pack.

Models retain prefab-local metres. This does not recover historical world state:
the recorder must supply each instance's lifetime and world transform.
"""
import argparse
import hashlib
import importlib.util
import json
import sys
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('peak_visual_export', HERE / 'export-game-assets.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
sys.path.insert(0, str(HERE.parent / 'offline-maps'))
from build_maps import game_info


def pointer(obj):
    return {'m_FileID': 0, 'm_PathID': obj.path_id}


def components(go):
    return [c.component.deref() for c in go.read().m_Component]


def transform(go):
    return next(c for c in components(go) if c.type.name in ('Transform', 'RectTransform'))


def walk(go, include_inactive=False):
    if not include_inactive and not go.read().m_IsActive:
        return
    yield go
    for child in transform(go).read().m_Children:
        yield from walk(child.read().m_GameObject.deref(), include_inactive)


def relative_positions(positions, inverse_root):
    vertices = np.asarray(positions, dtype=float).reshape(-1, 3)
    homogeneous = np.concatenate((vertices, np.ones((len(vertices), 1))), axis=1)
    return np.round((inverse_root @ homogeneous.T).T[:, :3], 6).reshape(-1).tolist()


# Audited current Forward VS/PS bytecode: UV1 -> TEXCOORD4.xy, layer masks
# _Color1 -> _Color21 -> _Color3, then _Tint and normalized vertex RGB.
# Saved _Color2/_HueShifts are stale properties and are NOT used by this shader.
ZOMBIE_MUSHROOM_MATERIAL_SHA = 'ef102e234f8503c7c4efb621c7c903073155936f0859d3d179500062cb7cc7e5'
GROUND_TRANSITION_SHADER_SHA = '5135b9ccf373af22ce2249d29c924ac36ff6bfb0b24d2f08f150f875e08c2098'
ZOMBIE_ALBEDO_BAKE = 'ground-transition-zombie-static-uv1-v1'


def texture_origin_red(pixels, color_space, wrap_u, wrap_v):
    """Bilinear Unity UV=(0,0); decoded images have their origin at top left.

    Repeat averages opposite edges. Clamp and Mirror both address the first
    texel at this boundary. Texture sRGB decode precedes interpolation.
    """
    if color_space not in (0, 1) or wrap_u not in (0, 1, 2) or wrap_v not in (0, 1, 2):
        raise ValueError('Unaudited zombie layer sampler')
    xs = [-1, 0] if wrap_u == 0 else [0, 0]
    ys = [-1, 0] if wrap_v == 0 else [-1, -1]
    values = np.asarray(pixels)[np.repeat(ys, 2), np.tile(xs, 2), 0] / 255
    return float((module.srgb_to_linear(values) if color_space == 1 else values).mean())


def zombie_layer_color(colors, samples):
    """Current static linear albedo; scene lighting/water effects are excluded."""
    color = np.array([colors['_BaseColor'][key] for key in 'rgb'], dtype=float)
    weights = []
    for i, name in enumerate(('_Color1', '_Color21', '_Color3'), 1):
        remap, layer = colors[f'_Remap{i}'], colors[name]
        value = np.clip((samples[i - 1] - remap['r']) / (remap['g'] - remap['r']), 0, 1)
        weight = float(value * value * (3 - 2 * value) * layer['a'])
        color += (np.array([layer[key] for key in 'rgb']) - color) * weight
        weights.append(weight)
    return color * [colors['_Tint'][key] for key in 'rgb'], weights


class WorldExporter(module.Exporter):
    def renderer_model(self, pointer, mesh_override=None, material_overrides=None, role=None, origin=None):
        part = super().renderer_model(pointer, mesh_override, material_overrides, role, origin)
        if role != 'mushroom' or self.build != '26542162':
            return part
        renderer = self.resolve(origin or self.refs_obj, pointer)
        data = renderer.read()
        mesh = (mesh_override or data.m_Mesh.deref()) if renderer.type.name == 'SkinnedMeshRenderer' else next(
            component for component in components(data.m_GameObject.deref())
            if component.type.name == 'MeshFilter').read().m_Mesh.deref()
        handler = module.MeshHandler(mesh.read())
        handler.process()
        if material_overrides or len(data.m_Materials) != 1 or handler.m_UV1:
            raise ValueError('Zombie mushroom source/UV layout changed; audit before baking')
        material = data.m_Materials[0].deref()
        shader = material.read().m_Shader.deref()
        if (hashlib.sha256(material.get_raw_data()).hexdigest() != ZOMBIE_MUSHROOM_MATERIAL_SHA
                or hashlib.sha256(shader.get_raw_data()).hexdigest() != GROUND_TRANSITION_SHADER_SHA):
            raise ValueError('Zombie mushroom material/shader changed; audit before baking')
        props = material.read_typetree()['m_SavedProperties']
        colors, floats, textures = (dict(props[key]) for key in ('m_Colors', 'm_Floats', 'm_TexEnvs'))
        # Source hashes also pin inactive triplanar/top-down/animation paths,
        # white missing BaseTexture, zero hue shifts and full vertex multiplier.
        if floats['_UseUV2'] != 1 or floats['_VertexColorAmount'] != 1:
            raise ValueError('Zombie mushroom vertex/UV controls changed')
        samples, sources = [], []
        for i in (1, 2, 3):
            texture = self.resolve(material, textures[f'_Texture{i}']['m_Texture'])
            tex = texture.read()
            settings = tex.m_TextureSettings
            if settings.m_FilterMode != 1:
                raise ValueError('Expected bilinear zombie layer filtering')
            sample = texture_origin_red(np.asarray(tex.image.convert('RGBA')), tex.m_ColorSpace,
                                        settings.m_WrapU, settings.m_WrapV)
            samples.append(sample)
            sources.append({'property': f'_Texture{i}', 'file': texture.assets_file.name,
                            'pathId': texture.path_id, 'name': tex.m_Name,
                            'sha256': hashlib.sha256(texture.get_raw_data()).hexdigest(),
                            'colorSpace': tex.m_ColorSpace, 'filterMode': settings.m_FilterMode,
                            'wrapU': settings.m_WrapU, 'wrapV': settings.m_WrapV, 'sampleLinear': sample})
        albedo, weights = zombie_layer_color(colors, samples)
        vertex_colors = np.asarray(handler.m_Colors, dtype=float)
        if vertex_colors.shape != (len(handler.m_Vertices), 4):
            raise ValueError('Zombie mushroom must retain source RGBA vertex colors')
        part['colors'] = np.round(vertex_colors[:, :3] / 255 * albedo, 8).reshape(-1).tolist()
        part['colorsSpace'] = 'linear'
        for group in part['groups']:
            group['material'].update(color=[1.0, 1.0, 1.0, 1.0], colorSpace='linear',
                approximation='Source static layer albedo and vertex colors; neutral preview lighting',
                sourceProperties={'albedoBake': ZOMBIE_ALBEDO_BAKE,
                    'materialFile': material.assets_file.name, 'materialPathId': material.path_id,
                    'materialSha256': ZOMBIE_MUSHROOM_MATERIAL_SHA,
                    'shaderFile': shader.assets_file.name, 'shaderPathId': shader.path_id,
                    'shaderSha256': GROUND_TRANSITION_SHADER_SHA,
                    'meshFile': mesh.assets_file.name, 'meshPathId': mesh.path_id,
                    'meshSha256': hashlib.sha256(mesh.get_raw_data()).hexdigest(),
                    'layerUv': [0, 0], 'layerSamples': sources, 'layerWeights': weights,
                    'staticControls': {key: floats[key] for key in ('_UseUV2', '_ViewDirBlend',
                        '_VertexColorAmount', '_HueStr1', '_HueStr2', '_UV1', '_UV2', '_UV3',
                        '_TopDown1On', '_TopDown2On', '_TopDown3On',
                        '_Triplanar1On', '_Triplanar2On', '_Triplanar3On')},
                    'layerColorProperties': ['_Color1', '_Color21', '_Color3'],
                    'linearBaseColor': albedo.tolist(), 'sourceColors': colors,
                    'vertexColorEncoding': 'UNorm8 linear multiplier',
                    'vertexColorMin': vertex_colors.min(0).tolist(),
                    'vertexColorMax': vertex_colors.max(0).tolist()})
        return part

    def image(self, origin, ref, group='textures'):
        obj = self.resolve(origin, ref)
        # A camera's RenderTexture exists only during play; exporting a dummy
        # screenshot would be fabricated. Keep its surrounding physical mesh.
        if obj and obj.type.name not in ('Texture2D', 'Sprite'):
            return None
        return super().image(origin, ref, group)

    def material(self, origin, ref, role=None):
        material = super().material(origin, ref, role)
        obj = self.resolve(origin, ref)
        if not obj:
            return material
        data = obj.read_typetree()
        shader = self.resolve(obj, data['m_Shader']).read_typetree()['m_ParsedForm']
        properties = {prop['m_Name']: prop for prop in shader['m_PropInfo']['m_Props']}
        saved = data['m_SavedProperties']
        colors = dict(saved.get('m_Colors', []))
        # _Tint is only a multiplier in Peak_Standard. Preserve source base
        # albedo rather than tinting every mushroom the same neutral grey.
        name = next((name for name in ('_BaseColor', '_Color', '_Tint')
                     if name in colors and name in properties and properties[name]['m_Type'] == 0), None)
        if name:
            rgba = [colors[name][k] for k in 'rgba']
            flags = properties[name]['m_Flags']
            material['color'] = rgba
            material['colorSpace'] = 'linear' if flags & (16 | 32) else 'srgb'
            material['sourceColor'] = {'property': name, 'flags': flags, 'storedRgba': rgba}
        textures = dict(saved.get('m_TexEnvs', []))
        tex = next((textures[key] for key in ('_BaseTexture', '_BaseMap', '_MainTex')
                    if key in properties and key in textures and textures[key]['m_Texture']['m_PathID']), None)
        if tex:
            material['texture'] = self.image(obj, tex['m_Texture'])
            material['textureScale'] = [tex['m_Scale'][k] for k in 'xy']
            material['textureOffset'] = [tex['m_Offset'][k] for k in 'xy']
        else:
            material.pop('texture', None)
        material['shader'] = shader['m_Name']
        material['approximation'] = 'Source base albedo and UV texture; custom layer masks, animation and lighting are not reproduced'
        return material

    def model_for(self, go):
        inverse_root = np.linalg.inv(self.transform(transform(go)))
        parts = []
        ignored_lods = set()
        nodes = list(walk(go))
        for node in nodes:
            for component in components(node):
                if component.type.name != 'LODGroup':
                    continue
                lods = component.read_typetree().get('m_LODs', [])
                for lod in lods[1:]:
                    for ref in lod.get('renderers', []):
                        ref = ref.get('renderer', ref)
                        renderer = self.resolve(component, ref)
                        if renderer:
                            ignored_lods.add((renderer.assets_file.name, renderer.path_id))
        for node in nodes:
            for renderer in components(node):
                if renderer.type.name not in ('MeshRenderer', 'SkinnedMeshRenderer'):
                    continue
                if (renderer.assets_file.name, renderer.path_id) in ignored_lods:
                    continue
                if not renderer.read().m_Enabled:
                    continue
                part = self.renderer_model(pointer(renderer), origin=renderer)
                part['positions'] = relative_positions(part['positions'], inverse_root)
                if part['positions']:
                    parts.append(part)
        return {'parts': parts, 'coordinateSpace': 'unity-prefab-local-meters',
                'source': {'file': go.assets_file.name, 'pathId': go.path_id, 'prefabName': go.read().m_Name},
                'limitations': ['Neutral serialized pose; dynamic animation and custom shader layers are not reproduced']}

    def zombie(self):
        zombie = next(o for name, o in self.behaviours if name == 'MushroomZombie'
                      and self.resolve(o, o.read_typetree()['m_GameObject']).read().m_Name == 'MushroomZombie')
        data = zombie.read_typetree()
        go = self.resolve(zombie, data['m_GameObject'])
        descendants = list(walk(go, True))
        refs_obj = next(c for node in descendants for c in components(node)
                        if c.type.name == 'MonoBehaviour' and c.parse_monobehaviour_head().m_Script.m_PathID
                        and c.parse_monobehaviour_head().m_Script.read().m_ClassName == 'CustomizationRefs')
        refs = refs_obj.read_typetree()
        selected = [(refs['PlayerRenderers'][0], 'skin'), (refs['EyeRenderers'][0], 'eyes'),
                    (refs['EyeRenderers'][1], 'eyes'), (refs['mouthRenderer'], 'mouth')]
        parts = [self.renderer_model(ref, role=role, origin=refs_obj) for ref, role in selected]
        eye_texture = self.image(zombie, data['zombieEyeTexture'])
        # The zombie-specific eye is a real game texture. Other feature geometry
        # and the mouth come from this NPC prefab, not a player's cosmetics.
        for part in parts:
            if part['role'] == 'eyes':
                for group in part['groups']:
                    group['material']['texture'] = eye_texture
        # Use the NPC prefab's skin material, never a hardcoded player skin.
        skin = parts[0]['groups'][0]['material'].get('skinColor', [1, 1, 1, 1])[:3]
        # These source mushroom meshes are parented to the head. In game they
        # grow over time; the map portrait is a clearly labelled mature NPC
        # reference, not an assertion about the recorded growth animation.
        head_go = self.resolve(refs_obj, refs['PlayerRenderers'][0]).read().m_GameObject.deref()
        head_bone = transform(head_go).read().m_Father.read().m_GameObject.deref()
        head_descendants = {(node.assets_file.name, node.path_id) for node in walk(head_bone, True)}
        for ref in data['mushroomVisuals']:
            visual = self.resolve(zombie, ref)
            if (visual.assets_file.name, visual.path_id) not in head_descendants:
                continue
            for node in walk(visual, True):
                for renderer in components(node):
                    if renderer.type.name in ('MeshRenderer', 'SkinnedMeshRenderer') and renderer.read().m_Enabled:
                        parts.append(self.renderer_model(pointer(renderer), role='mushroom', origin=renderer))
        model = self.save('models/world/mushroom-zombie-head.json', {'parts': parts,
                          'source': {'file': go.assets_file.name, 'pathId': go.path_id},
                          'coordinateSpace': 'unity-prefab-neutral-pose'})
        preview_spec = importlib.util.spec_from_file_location('peak_previews', HERE / 'render-previews.py')
        preview_module = importlib.util.module_from_spec(preview_spec)
        preview_spec.loader.exec_module(preview_module)
        icon = 'previews/world-mushroom-zombie-head.png'
        (self.root / icon).parent.mkdir(parents=True, exist_ok=True)
        preview_module.Renderer(self.root, 256).render(parts, skin=skin).save(self.root / icon)
        return {'objectId': 'MushroomZombie', 'prefabName': 'MushroomZombie', 'kind': 'zombie',
                'icon': icon, 'headModel': model,
                'source': {'file': go.assets_file.name, 'pathId': go.path_id},
                'portraitKind': 'original-npc-head-mature-reference',
                'portraitLimitations': 'Source head/eyes/skin and mature head mushrooms; not recorded growth or attack pose',
                'distanceBeforeWakeup': data['distanceBeforeWakeup'], 'distanceToEnable': data['distanceToEnable']}

    def run_world(self):
        catalog = json.loads((self.root / 'catalog.json').read_text(encoding='utf8'))
        if str(catalog.get('gameBuildId')) != self.build or str(game_info(self.game)[2]) != self.build:
            raise ValueError('Installed game and asset catalog must match --build exactly')
        database = next(o for classname, o in self.behaviours if classname == 'ItemDatabase')
        items = {(item['itemId'], item['prefabName']): item for item in catalog['items']}
        failures = []
        count = 0
        for ref in database.read_typetree()['Objects']:
            item_obj = self.resolve(database, ref)
            data = item_obj.read_typetree()
            go = self.resolve(item_obj, data['m_GameObject'])
            entry = items.get((data['itemID'], go.read().m_Name))
            if not entry:
                continue
            try:
                model = self.model_for(go)
                if not model['parts']:
                    entry['worldModelUnavailableReason'] = 'no-enabled-source-mesh'
                    continue
                entry['worldModel'] = self.save(f"models/world/item-{entry['itemId']}-{module.slug(entry['prefabName'])}.json", model)
                entry.pop('worldModelUnavailableReason', None)
                count += 1
            except Exception as exc:
                entry['worldModelUnavailableReason'] = f'{type(exc).__name__}: {exc}'
                failures.append({'itemId': entry['itemId'], 'reason': entry['worldModelUnavailableReason']})
        objects = []
        seen = set()
        for classname, obj in self.behaviours:
            if classname not in ('ShelfShroom', 'CloudFungus'):
                continue
            ref = obj.read_typetree().get('instantiateOnBreak')
            go = self.resolve(obj, ref)
            if not go or (go.assets_file.name, go.path_id) in seen:
                continue
            seen.add((go.assets_file.name, go.path_id))
            model = self.model_for(go)
            name = go.read().m_Name
            entry = {'objectId': name, 'prefabName': name, 'kind': 'placed-object', 'source': model['source']}
            if model['parts']:
                entry['model'] = self.save(f'models/world/{module.slug(name)}.json', model)
            else:
                entry['modelUnavailableReason'] = 'source-is-particle-effect-without-solid-mesh'
            objects.append(entry)
        objects.append(self.zombie())
        catalog['worldObjects'] = objects
        # Retain the existing explicit allowlist, adding only files referenced by
        # this exporter. No private capture directory belongs in this asset tree.
        allowed = {asset['path'] for asset in catalog['assets']}
        allowed.update(self.images.values())
        allowed.update(entry['worldModel'] for entry in catalog['items'] if entry.get('worldModel'))
        for entry in objects:
            allowed.update(entry[key] for key in ('model', 'headModel', 'icon') if entry.get(key))
        assets = []
        for name in sorted(allowed):
            path = (self.root / name).resolve()
            if not path.is_relative_to(self.root.resolve()) or path.suffix not in ('.png', '.json'):
                raise ValueError(f'Unsafe existing asset reference: {name}')
            assets.append({'path': name, 'sha256': hashlib.sha256(path.read_bytes()).hexdigest(),
                           'bytes': path.stat().st_size})
        catalog['assets'] = assets
        self.save('catalog.json', catalog)
        print(json.dumps({'itemModels': count, 'worldObjects': objects, 'failures': failures,
                          'totalAssetBytes': sum(asset['bytes'] for asset in catalog['assets'])}))


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--game', default=r'C:\Program Files (x86)\Steam\steamapps\common\PEAK')
    parser.add_argument('--output', default=str(HERE.parents[2] / 'local/assets/game-assets'))
    parser.add_argument('--build', default='25306743')
    args = parser.parse_args()
    WorldExporter(args.game, args.output, args.build).run_world()
