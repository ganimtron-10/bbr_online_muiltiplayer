import struct
import unittest
from types import SimpleNamespace

from course_assets import mesh


class ModelUvTests(unittest.TestCase):
    def test_uv_offsets_for_sky_normal_and_tangent_layouts(self):
        for layout in ("sky", "normal", "tangent"):
            with self.subTest(layout=layout):
                shader = b"uniform sampler2D SkyTexture;" if layout == "sky" else b"attribute vec3 aNormal;"
                if layout == "tangent":
                    shader += b"attribute vec3 aTangent;"
                shader += b"attribute vec2 aTexCoord0;"
                material = struct.pack("<I", len(shader)) + shader

                files = {"VuMaterialAsset/test": material}
                assets = SimpleNamespace(files=files, read=files.__getitem__)

                vertices = b"".join(
                    struct.pack("<3f", u, v, 0)
                    + (bytes(4) if layout != "sky" else b"")
                    + (bytes(4) if layout == "tangent" else b"")
                    + struct.pack("<2f", u, v)
                    for u, v in [(0, 0), (1, 0), (0, 1)]
                )
                group = struct.pack("<6I", 0, 0, 0, 2, 0, 1) + bytes(64)
                model = (
                    struct.pack("<I", 1)
                    + b"test\0"
                    + struct.pack("<I", 1)
                    + b"shape\0"
                    + struct.pack("<I", 1)
                    + group
                    + struct.pack("<3I", 1, len(vertices) // 3, len(vertices))
                    + vertices
                    + struct.pack("<I3H", 3, 0, 1, 2)
                )
                self.assertEqual(mesh(model, assets)[0]["uv"], [0, 0, 1, 0, 0, 1])
