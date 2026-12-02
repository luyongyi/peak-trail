"""Source-independent world export contracts; no installed game needed."""
import importlib.util
from pathlib import Path
from types import SimpleNamespace
import unittest
import tempfile

import numpy as np

spec = importlib.util.spec_from_file_location('export_world_assets', Path(__file__).with_name('export-world-assets.py'))
world = importlib.util.module_from_spec(spec)
spec.loader.exec_module(world)


class WorldAssetTests(unittest.TestCase):
    def test_prefab_local_transform_retains_metres_and_negative_axes(self):
        root = np.array([[0, 0, 2, 100], [0, 3, 0, 200], [-4, 0, 0, 300], [0, 0, 0, 1]], dtype=float)
        local = np.array([[1, 2, 3, 1], [-2, 0.5, -1, 1]])
        world_points = (root @ local.T).T[:, :3]
        actual = world.relative_positions(world_points.reshape(-1), np.linalg.inv(root))
        np.testing.assert_allclose(np.array(actual).reshape(-1, 3), local[:, :3])

    def test_prefab_coordinates_are_not_recentred_or_resized(self):
        points = [0, 3, 0, 8, -2, 4]
        self.assertEqual(world.relative_positions(points, np.eye(4)), points)

    def test_image_exports_never_fabricate_runtime_render_textures(self):
        exporter = object.__new__(world.WorldExporter)
        exporter.resolve = lambda *_: SimpleNamespace(type=SimpleNamespace(name='RenderTexture'))
        self.assertIsNone(exporter.image(None, {}))

    def test_layer_origin_respects_mirror_and_texture_srgb_before_filter(self):
        pixels = np.array([[[0, 0, 0], [128, 0, 0]], [[255, 0, 0], [64, 0, 0]]])
        self.assertEqual(world.texture_origin_red(pixels, 1, 2, 2), 1)
        self.assertEqual(world.texture_origin_red(pixels, 0, 1, 1), 1)
        expected = world.module.srgb_to_linear(pixels[:, :, 0] / 255).mean()
        self.assertAlmostEqual(world.texture_origin_red(pixels, 1, 0, 0), expected)
        self.assertNotAlmostEqual(expected, world.module.srgb_to_linear(pixels[:, :, 0].mean() / 255))

    def test_ground_transition_uses_declared_color21_not_stale_color2(self):
        rgba = lambda r, g, b, a: dict(zip('rgba', [r, g, b, a]))
        colors = {'_BaseColor': rgba(1, 1, 1, 1), '_Tint': rgba(.8, .6, .4, 1),
                  '_Color1': rgba(1, 0, 0, .5), '_Color21': rgba(0, 1, 0, 0),
                  '_Color2': rgba(0, 0, 1, 1), '_Color3': rgba(0, 0, 0, .5),
                  **{f'_Remap{i}': rgba(0, 1, 0, 0) for i in (1, 2, 3)}}
        color, weights = world.zombie_layer_color(colors, [1, 1, 1])
        np.testing.assert_allclose(weights, [.5, 0, .5])
        np.testing.assert_allclose(color, [.4, .15, .1])

    def test_only_explicit_zombie_bake_encodes_linear_preview(self):
        spec = importlib.util.spec_from_file_location('preview_test', Path(__file__).with_name('render-previews.py'))
        preview = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(preview)
        part = {'role': 'mushroom', 'positions': [-1, -1, 0, 1, -1, 0, 0, 1, 0],
                'uv': [0, 0, 0, 0, 0, 0], 'colors': [.25] * 9,
                'colorsSpace': 'linear', 'groups': [{'indices': [0, 1, 2],
                'material': {'color': [1., 1., 1., 1.], 'colorSpace': 'linear'}}]}
        with tempfile.TemporaryDirectory() as directory:
            renderer = preview.Renderer(directory, 32)
            legacy = np.asarray(renderer.render([part]))
            part['groups'][0]['material']['sourceProperties'] = {'albedoBake': world.ZOMBIE_ALBEDO_BAKE}
            baked = np.asarray(renderer.render([part]))
            np.testing.assert_array_equal(legacy[:, :, 3], baked[:, :, 3])
            self.assertGreater(baked[16, 16, 0], legacy[16, 16, 0] + 50)
            # Existing materials carrying colorSpace alone must stay unchanged.
            part['groups'][0]['material'].pop('sourceProperties')
            np.testing.assert_array_equal(legacy, np.asarray(renderer.render([part])))


if __name__ == '__main__':
    unittest.main()
