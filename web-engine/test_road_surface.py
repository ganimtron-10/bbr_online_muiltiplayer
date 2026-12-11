import struct
import unittest

from road_surface import RoadSurface


class RoadSurfaceTests(unittest.TestCase):
    def test_road_height_at_a_banked_overpass(self):
        # One banked road triangle at two elevations, with the upper deck mirrored.
        mesh = struct.pack(
            "<I12fI3H", 3, 0, 0, 0, 1, 4, 0, 2, 1, 0, 4, 0, 1, 3, 0, 1, 2
        )

        def with_material(name):
            return mesh + struct.pack("<IBI32s12x", 1, 0xE0, 1, name)

        class Assets:
            def read(self, key):
                return with_material(b"Ice" if key == "upper" else b"Wood")

        surface = RoadSurface()
        assets = Assets()
        surface.add(assets, "lower", [])
        surface.add(assets, "upper", [([0, 0, 5], [0, 0, 90], [1, -1, 1])])
        self.assertEqual(surface.contact(1, 2, 0), (0.5, "Wood"))
        self.assertEqual(surface.contact(1, 2, 6), (6, "Ice"))
        self.assertEqual(surface.contact(3, 3, 1), (None, None))
        self.assertEqual(surface.contact(1, 1, 25), (None, None))

        # The raised wooden deck takes precedence over the underlying track.
        surface.add(assets, "lower", [([0, 0, 1], [0, 0, 0], [1, 1, 1])], ramp=True)
        self.assertEqual(surface.contact(1, 2, 0), (1.5, "Wood"))


if __name__ == "__main__":
    unittest.main()
