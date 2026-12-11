import struct
import unittest

from road_surface import RoadSurface


class RoadSurfaceTests(unittest.TestCase):
    def test_road_height_at_a_banked_overpass(self):
        # One banked road triangle at two elevations, with the upper deck mirrored.
        mesh = struct.pack(
            "<I12fI3H", 3, 0, 0, 0, 1, 4, 0, 2, 1, 0, 4, 0, 1, 3, 0, 1, 2
        )

        class Assets:
            def read(self, key):
                return mesh

        surface = RoadSurface()
        assets = Assets()
        surface.add(assets, "road", [])
        surface.add(assets, "road", [([0, 0, 5], [0, 0, 90], [1, -1, 1])])
        self.assertEqual(surface.height(1, 2, 0), 0.5)
        self.assertEqual(surface.height(1, 2, 6), 6)
        self.assertIsNone(surface.height(3, 3, 1))
        self.assertIsNone(surface.height(1, 1, 25))


if __name__ == "__main__":
    unittest.main()
