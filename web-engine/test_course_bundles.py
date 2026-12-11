import gzip
import hashlib
import json
from pathlib import Path
import random
import tempfile
import unittest

from course_assets import write_course_bundles


class CourseBundleTests(unittest.TestCase):
    def test_large_shared_models_round_trip_in_one_cacheable_file(self):
        rng = random.Random(17)
        meshes = {"large": [rng.randrange(65536) for _ in range(20000)], "small": [1], "local": [2]}
        originals = {"A": meshes.copy(), "B": {"large": meshes["large"]}, "C": {"small": meshes["small"]}}
        courses = {key: {"file": f"{key}.json"} for key in originals}
        bundles = {key: {"models": models.copy()} for key, models in originals.items()}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            write_course_bundles(root, courses, bundles, meshes)
            self.assertEqual(courses["A"]["modelFiles"], courses["B"]["modelFiles"])
            self.assertEqual(courses["C"]["modelFiles"], [])
            (name,) = courses["A"]["modelFiles"]
            payload = (root / name).read_bytes()
            self.assertEqual(name, "models-" + hashlib.sha256(payload).hexdigest()[:32] + ".json")
            self.assertEqual(gzip.decompress((root / (name + ".gz")).read_bytes()), payload)
            for key, original in originals.items():
                course = json.loads((root / courses[key]["file"]).read_bytes())
                for shared in course.get("modelFiles", []):
                    course["models"].update(json.loads((root / shared).read_bytes()))
                self.assertEqual(course["models"], original)
