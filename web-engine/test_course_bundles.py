import gzip
import hashlib
import json
from pathlib import Path
import random
import subprocess
import tempfile
import unittest

from course_assets import write_course_bundles


class CourseBundleTests(unittest.TestCase):
    def test_large_shared_models_round_trip_in_one_cacheable_file(self):
        rng = random.Random(17)
        def part(positions):
            return [{"material": "test", "positions": positions, "uv": [0, 0, -1.5, 1, 0, 1], "indices": [0, 2, 1]}]

        meshes = {
            "large": part([rng.randrange(65536) for _ in range(20001)]),
            "small": part([-1.25, 0, 0, 2.5, 0, 0, 0, 2, 0]),
            "local": part([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        }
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
                binary = root / course["geometryFile"]
                self.assertEqual(binary.read_bytes(), gzip.decompress((root / (binary.name + ".gz")).read_bytes()))
                decoder = (Path(__file__).resolve().parents[1] / "online/static/course-geometry.mjs").as_uri()
                script = """
                    import {readFileSync} from "node:fs";
                    const {decodeCourseGeometry} = await import(process.argv[1]);
                    const course = JSON.parse(readFileSync(process.argv[2]));
                    const bytes = Uint8Array.from(readFileSync(process.argv[3]));
                    decodeCourseGeometry(course.models, course.geometryLayout, bytes.buffer);
                    console.log(JSON.stringify(course.models, (_, v) => ArrayBuffer.isView(v) ? [...v] : v));
                """
                course["models"] = json.loads(subprocess.check_output([
                    "node", "--input-type=module", "-e", script, decoder, root / courses[key]["file"], binary,
                ]))
                for shared in course.get("modelFiles", []):
                    course["models"].update(json.loads((root / shared).read_bytes()))
                self.assertEqual(course["models"], original)
