import struct
import unittest
from types import SimpleNamespace

from course_assets import wheel_anchors


class VehicleRigTests(unittest.TestCase):
    def test_wheel_translations_follow_bone_names_past_suspension_links(self):
        names = ["root", "Front_L", "shock", "piston", "Rear_R"]
        model = (
            struct.pack("<I", len(names))
            + b"".join(struct.pack("<32s", name.encode()) for name in names)
            + struct.pack("<5i", -1, 0, 0, 2, 0)
            + b"".join(struct.pack("<3f20x", i, -i, 0.5) for i in range(len(names)))
        )
        suspension = {"Model Asset": "rig", "Corners": [{"WheelBone": "Front_L"}, {"WheelBone": "Rear_R"}]}
        assets = SimpleNamespace(read={"VuAnimatedModelAsset/rig": model}.__getitem__)
        self.assertEqual(wheel_anchors(assets, suspension),
                         {"Front_L": (1, -1, 0.5), "Rear_R": (4, -4, 0.5)})
