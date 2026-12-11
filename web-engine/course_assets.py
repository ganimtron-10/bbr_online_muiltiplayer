"""Prepare original racing circuits and low-detail model geometry for local play."""

from collections import defaultdict
import argparse
import gzip
import hashlib
import io
import json
import math
import lzma
from pathlib import Path
import struct
import zlib
from urllib.request import urlopen
from zipfile import ZipFile

from PIL import Image
import texture2ddecoder

from compile_engine import compile_apk
from road_surface import RoadSurface
from engine_audio import engine_clips, extract_race_audio

APK_HASH = "0777b6e2961f21ef286a13a475ad1744caee7b48f2ddb9574ed0dce1d1ea8541"
THREE_HASH = "3e690ac7d180b0aadf0891bea39eec643e29e2d3e75c99b18689518665f69ba6"


class Archive:
    def __init__(self, data):
        self.files = {}
        self.add(data)

    def add(self, data):
        offset, count = struct.unpack_from("<II", data, 8)
        for _ in range(count):
            end = data.index(0, offset)
            self.files[data[offset:end].decode()] = (
                data,
                struct.unpack_from("<5I", data, end + 1),
            )
            offset = end + 21

    def read(self, name):
        source, (offset, size, stored, _, flags) = self.files[name]
        data = source[offset : offset + stored]
        if flags >> 16 == 1:
            data = zlib.decompress(data)
        if flags >> 16 == 2:
            decoder = lzma.LZMADecompressor(format=lzma.FORMAT_ALONE)
            data = decoder.decompress(
                data[:5] + struct.pack("<Q", size) + data[5:], max_length=size
            )
        if len(data) != size:
            raise ValueError(f"Unexpected asset size for {name}")
        return data


def document(data):
    (size,) = struct.unpack_from("<I", data)
    if data[4:12] != b"VUJB\0\0\0\1":
        raise ValueError("Unsupported course document")
    stream = io.BytesIO(data[12 : 4 + size])

    def integer():
        return struct.unpack(">I", stream.read(4))[0]

    def string():
        return stream.read(integer()).decode()

    def value():
        kind = integer()
        if kind == 0:
            return None
        if kind == 1:
            return struct.unpack(">i", stream.read(4))[0]
        if kind == 2:
            return struct.unpack(">f", stream.read(4))[0]
        if kind == 3:
            return bool(stream.read(1)[0])
        if kind == 4:
            return string()
        if kind == 5:
            return [value() for _ in range(integer())]
        if kind == 6:
            return {string(): value() for _ in range(integer())}
        if kind == 8:
            return stream.read(integer())
        raise ValueError(f"Unsupported course field {kind}")

    result = value()
    if stream.read(1):
        raise ValueError("Unexpected trailing document data")
    return result


def car_stage_ratings(data, car, stage):
    def children(node):
        kind, count, offsets = struct.unpack_from("<III", data, node)
        if kind != 5:
            raise ValueError("Expected spreadsheet array")
        return [node + offset for offset in struct.unpack_from(f"<{count}I", data, node + offsets)]

    def string(cell):
        if struct.unpack_from("<I", data, cell)[0] != 4:
            raise ValueError("Expected spreadsheet text")
        start = cell + struct.unpack_from("<I", data, cell + 8)[0]
        return data[start:data.index(0, start)].decode()

    header, *rows = children(8)
    columns = [string(cell) for cell in children(header)]
    car_col, stage_col = columns.index("Car"), columns.index("Stage")
    for row in rows:
        cells = children(row)
        if string(cells[car_col]) != car:
            continue
        if struct.unpack_from("<i", data, cells[stage_col] + 8)[0] == stage:
            ratings = {}
            for column, field in (("Max Speed", "maxSpeedMph"), ("Max Power", "horsepower"),
                                  ("Steering", "steeringFactor"), ("Traction", "tractionFactor")):
                cell = cells[columns.index(column)]
                kind = struct.unpack_from("<I", data, cell)[0]
                if kind not in (1, 2):
                    raise ValueError(f"Expected numeric {column}")
                ratings[field] = struct.unpack_from("<i" if kind == 1 else "<f", data, cell + 8)[0]
            return ratings
    raise ValueError(f"Missing stage ratings for {car} stage {stage}")


def mesh(data, assets):
    stream = io.BytesIO(data)

    def integer():
        return struct.unpack("<I", stream.read(4))[0]

    def name():
        pos = stream.tell()
        end = data.index(0, pos)
        stream.seek(end + 1)
        return data[pos:end].decode()

    materials = [name() for _ in range(integer())]
    groups = []
    for _ in range(integer()):
        name()
        for _ in range(integer()):
            groups.append(struct.unpack("<6I", stream.read(24)))
            stream.read(32)
        stream.read(32)
    buffers = []
    for _ in range(integer()):
        stride, length = integer(), integer()
        vertices = stream.read(length)
        positions = [
            round(v, 4)
            for i in range(0, length, stride)
            for v in struct.unpack_from("<3f", vertices, i)
        ]
        count = integer()
        indices = struct.unpack(f"<{count}H", stream.read(count * 2))
        buffers.append((positions, indices, vertices, stride))
    uv_offsets = []
    for material in materials:
        key = "VuMaterialAsset/" + material
        shader = assets.read(key) if key in assets.files else b""
        vertex_shader = shader[4 : 4 + int.from_bytes(shader[:4], "little")]
        if b"uniform sampler2D SkyTexture;" in shader:
            uv_offsets.append(12)
        else:
            uv_offsets.append(20 if b"attribute vec3 aTangent;" in vertex_shader else 16)
    parts = []
    for buf, material, low, high, first, triangles in groups:
        positions, indices, vertices, stride = buffers[buf]
        offset = uv_offsets[material]
        uv = (
            [round(value, 5) for index in range(low, high + 1)
             for value in struct.unpack_from("<2f", vertices, index * stride + offset)]
            if stride >= offset + 8 else []
        )
        section = indices[first : first + triangles * 3]
        if len(section) != triangles * 3 or min(section) < low or max(section) > high:
            raise ValueError("Invalid triangle range")
        parts.append(
            dict(
                material=materials[material],
                positions=positions[3 * low : 3 * (high + 1)],
                uv=uv,
                indices=[index - low for index in section],
            )
        )
    return parts


def vector(props, name, default):
    axes = props.get(name, {})
    return [axes.get(axis, default) for axis in "XYZ"]


def wheel_anchors(assets, suspension):
    bones = [corner["WheelBone"] for corner in suspension["Corners"]]
    model = assets.read("VuAnimatedModelAsset/" + suspension["Model Asset"])
    table = model.index(b"root".ljust(32, b"\0"))
    count = struct.unpack_from("<I", model, table - 4)[0]
    names = [name.rstrip(b"\0").decode("ascii") for name in struct.unpack_from("<" + "32s" * count, model, table)]
    parents = table + 32 * count
    hierarchy = struct.unpack_from(f"<{count}i", model, parents)
    transforms = parents + 4 * count
    anchors = {}
    for bone in bones:
        index = names.index(bone)
        if hierarchy[index] != 0:
            raise ValueError(f"Wheel {bone} is not attached to the root")
        anchors[bone] = struct.unpack_from("<3f", model, transforms + index * 32)
    return anchors


def pickup_locations(assets, course, route):
    root = document(assets.read(f"VuProjectAsset/{course}_Race"))["RootEntity"]
    row = document(assets.read("VuTemplateAsset/Gameplay/Gameplay_Powerups"))[
        "RootEntity"
    ]
    positions = []

    def transform(point, props):
        x, y, z = [a * b for a, b in zip(point, vector(props, "Scale", 1))]
        rx, ry, rz = map(math.radians, vector(props, "Rotation", 0))
        y, z = y * math.cos(rx) - z * math.sin(rx), y * math.sin(rx) + z * math.cos(rx)
        x, z = x * math.cos(ry) + z * math.sin(ry), -x * math.sin(ry) + z * math.cos(ry)
        x, y = x * math.cos(rz) - y * math.sin(rz), x * math.sin(rz) + y * math.cos(rz)
        return [a + b for a, b in zip((x, y, z), vector(props, "Position", 0))]

    def visit(node, chain, override=None):
        data = node.get("data", {})

        def pose(data):
            return (
                data.get("Components", {})
                .get("VuTransformComponent", {})
                .get("Properties", {})
            )

        chain = [pose(data) | pose(override or {})] + chain
        kind = node["type"]
        if kind in ("#Gameplay/Gameplay_Powerup", "VuPowerUpEntity"):
            point = [0, 0, 0]
            for props in chain:
                point = transform(point, props)
            positions.append(point)
        elif kind == "#Gameplay/Gameplay_Powerups":
            overrides = data.get("ChildEntities", {})
            for child in row["data"]["ChildEntities"]:
                visit(child, chain, overrides.get(child["name"], {}))
        else:
            children = data.get("ChildEntities", [])
            if isinstance(children, list):
                for child in children:
                    visit(child, chain)

    visit(root, [])
    markers = []
    for point in positions:
        nearest = math.inf
        distance = 0
        marker = None
        for a, b in zip(route, route[1:] + route[:1]):
            delta = [b[i] - a[i] for i in range(3)]
            length = math.hypot(*delta)
            if not length:
                continue
            t = max(
                0,
                min(1, sum((point[i] - a[i]) * delta[i] for i in range(3)) / length**2),
            )
            gap = [point[i] - (a[i] + t * delta[i]) for i in range(3)]
            separation = math.hypot(*gap)
            if separation < nearest:
                nearest = separation
                lateral = (delta[0] * gap[1] - delta[1] * gap[0]) / max(
                    0.001, math.hypot(*delta[:2])
                )
                width = a[3] + t * (b[3] - a[3])
                marker = (
                    [round(distance + t * length, 2), round(lateral, 2)]
                    if abs(lateral) <= width + 1 and abs(gap[2]) < 8
                    else None
                )
            distance += length
        if marker is not None:
            markers.append(marker)
    return sorted(markers)


def write_texture(assets, asset, out, limit=256, decal=False):
    key = "VuTextureAsset/" + asset
    if key not in assets.files:
        return None
    texture = assets.read(key)
    format_id = 0x83F3 if decal else 0x8D64
    if len(texture) < 70 or struct.unpack_from("<I", texture, 33)[0] != format_id:
        return None
    width, height = struct.unpack_from("<II", texture, 46)
    size = ((width + 3) // 4) * ((height + 3) // 4) * (16 if decal else 8)
    if not (0 < width <= 4096 and 0 < height <= 4096 and 70 + size <= len(texture)):
        return None
    decode = texture2ddecoder.decode_bc3 if decal else texture2ddecoder.decode_etc1
    rgba = decode(texture[70 : 70 + size], width, height)
    image = Image.frombytes("RGBA", (width, height), rgba, "raw", "BGRA").convert(
        "RGBA" if decal else "RGB"
    )
    image.thumbnail((limit, limit), Image.Resampling.LANCZOS)
    encoded = io.BytesIO()
    image.save(encoded, format="WEBP", quality=82)
    content = encoded.getvalue()
    filename = "texture-" + hashlib.sha256(content).hexdigest()[:32] + ".webp"
    (out / filename).write_bytes(content)
    return filename


def write_textures(assets, models, out):
    textures = {}
    for material in sorted(
        {part["material"] for pieces in models.values() for part in pieces}
    ):
        key = "VuMaterialAsset/" + material
        if key not in assets.files:
            continue
        shader = assets.read(key)
        sky = b"uniform sampler2D SkyTexture;" in shader
        tag = b"SkyTexture\0" if sky else b"DiffuseTexture\0"
        i = shader.rfind(tag)
        if i < 0:
            continue
        asset = (
            shader[i + len(tag) + 4 :]
            .split(b"\0", 1)[0]
            .decode("ascii", errors="replace")
        )
        filename = write_texture(assets, asset, out, 512 if sky else 256)
        if filename:
            textures[material.lower()] = filename
    return textures


def camera_setup(camera, constants):
    return {
        "verticalFov": constants["Camera"]["VerticalFOV"],
        "localOffset": vector(camera, "Target Local Offset", 0),
        "worldHeight": camera["Target World Z Offset"],
        "pitch": camera["Ideal Pitch"], "distance": camera["Ideal Distance"],
        "lagDistance": camera["Lag Distance"],
    }


def vehicle_stages(assets, key):
    stages = document(assets.read("VuDBAsset/CarDB"))[key]["Stages"]
    car_ratings = assets.read("VuSpreadsheetAsset/Cars")
    engines, handling_stages = [], []
    for index, stage in enumerate(stages):
        ratings = car_stage_ratings(car_ratings, key, index)
        engines.append({
            "idleRpm": stage["Engine"]["Min RPM"], "redline": stage["Engine"]["Max RPM"],
            "maxSpeedMph": ratings["maxSpeedMph"], "horsepower": ratings["horsepower"],
        })
        handling_stages.append({key: ratings[key] for key in ("steeringFactor", "tractionFactor")})
    return engines, handling_stages


def vehicle_setup(assets, out, key):
    cars = document(assets.read("VuDBAsset/CarDB"))
    car = cars[key]
    chassis = cars["Default"]["Chassis"] | car["Chassis"]
    bodies = [s["LOD 1 Model Asset"] for s in car["Stages"] if "LOD 1 Model Asset" in s]
    body = bodies[0]
    tire = document(assets.read("VuDBAsset/WheelDB"))[car["FrontWheels"]]
    wheel = tire["LOD 1 Model Asset"]
    driver = document(assets.read("VuDBAsset/DriverDB"))["Rad"]["LOD 2 Model Asset"]
    surfaces = document(assets.read("VuDBAsset/SurfaceDB"))
    return dict(
        handling={
            "mass": car["Mass"],
            "gears": car["Engine"]["Gear Count"],
            "idleRpm": car["Stages"][0]["Engine"]["Min RPM"],
            "redline": car["Stages"][0]["Engine"]["Max RPM"],
            "headroomRpm": car["Engine"]["Headroom RPM"],
            **car_stage_ratings(assets.read("VuSpreadsheetAsset/Cars"), key, 0),
            "steering": {
                "lowSpeed": chassis["Slow Steering Boat Speed"], "highSpeed": chassis["Fast Steering Boat Speed"],
                "lowRate": chassis["Slow Steering Speed"], "highRate": chassis["Fast Steering Speed"],
                "airRate": chassis["Air Steering Speed"],
            },
            "dragCoefficient": chassis["Drag Coeff"],
            "longFriction": tire["Long Friction Coeff"],
            "brakeForce": car["Engine"]["Max Braking Force"],
            "sandFriction": next(
                s["Friction"] for s in surfaces if s["Name"] == "Sand"
            ),
            "spring": car["Suspension"]["Lower Spring Coeff"],
            "damping": car["Suspension"]["Damping Coeff"],
        },
        driver={"model": driver, "offset": vector(car, "Driver Offset", 0)},
        bodies=bodies,
        body=body,
        wheel=wheel,
        wheelMotion={
            "radius": tire["Radius"], "steerDegrees": cars["Default"]["Max Steering Angle"],
            "blurDegreesPerSecond": tire["Blur Angular Velocity"],
            "blurTexture": write_texture(assets, tire["Blur Skin"]["Textures"]["DiffuseTexture"], out),
        },
        wheelAnchors=wheel_anchors(assets, car["Suspension"]),
    )


def build_course(assets, course, out, playlist, mesh_cache, vehicle):
    root = document(assets.read("VuTemplateAsset/Levels/" + course))["RootEntity"]
    bodies = vehicle["bodies"]
    def read_mesh(name):
        if name not in mesh_cache:
            mesh_cache[name] = mesh(assets.read("VuStaticModelAsset/" + name), assets)
        return mesh_cache[name]

    models = {name: read_mesh(name) for name in [*bodies, vehicle["wheel"], vehicle["driver"]["model"]]}
    road_surface = RoadSurface()
    waypoints = {}
    scenery = []
    template_models = {}
    ramp_colliders = {}
    environment = {}
    skies = []
    zone_boxes = []

    def load_model(draw):
        model = draw.get("LOD 1 Model Asset") or draw.get("Model Asset")
        key = "VuStaticModelAsset/" + (model or "")
        if key not in assets.files:
            return None
        if model not in models:
            try:
                models[model] = read_mesh(model)
            except ValueError:
                return None
        return model

    def visit(node, ancestors, zone=0):
        data = node.get("data", {})
        components = data.get("Components", {})
        props = components.get("VuTransformComponent", {}).get("Properties", {})
        pose = [
            vector(props, "Position", 0),
            vector(props, "Rotation", 0),
            vector(props, "Scale", 1),
        ]
        chain = ancestors + [pose] if props else ancestors
        kind = node["type"]
        settings = data.get("Properties", {})
        if kind == "VuZoneEntity":
            zone = settings.get("Zone", 1)
        if kind == "VuZoneMaskBoxEntity":
            zone_boxes.append((chain, [int(k) for k, v in settings.items() if k.isdigit() and v]))
        if kind == "VuSkyBoxEntity":
            model = settings["Model Asset"]
            models[model] = read_mesh(model)
            skies.append({"model": model, "zone": zone, "chain": chain,
                          "height": settings.get("Height Offset", 0)})
        if kind == "VuGlobalGfxSettingsEntity":
            for name in ("Fog Color", "Water Ambient Color"):
                if name in settings:
                    rgb = settings[name]
                    environment[name] = rgb["R"] << 16 | rgb["G"] << 8 | rgb["B"]
            environment["Fog Start"] = settings.get("Fog Start", 50)
            environment["Fog End"] = settings.get("Fog End", 420)
        if kind == "VuAiWaypointEntity":
            refs = components["VuScriptComponent"].get("Refs", {})
            if data.get("Properties", {}).get("Start"):
                starts.append(node["name"])
            if ancestors:
                raise ValueError("Waypoint parent transform needs composition")
            waypoints[node["name"]] = (
                pose[0],
                pose[2][0],
                refs.get("NextPrimary", "").split("/")[-1],
            )
        if (
            kind.startswith(("#Plant/", "#Building/", "#Env/", "#Prop/"))
            and "VuTemplateAsset/" + kind[1:] in assets.files
        ):
            if kind not in template_models:
                template = document(assets.read("VuTemplateAsset/" + kind[1:]))[
                    "RootEntity"
                ].get("data", {})
                draw = (
                    template.get("Components", {})
                    .get("Vu3dDrawStaticModelComponent", {})
                    .get("Properties", {})
                )
                template_models[kind] = load_model(draw)
                if kind == "#Prop/Prop_RampA":
                    rigid = template["Components"]["VuRigidBodyComponent"]["Properties"]
                    ramp_colliders[kind] = "VuCollisionMeshAsset/" + rigid["Collision Mesh Asset"]
            if template_models[kind]:
                scenery.append([template_models[kind], chain])
                if kind in ramp_colliders:
                    road_surface.add(assets, ramp_colliders[kind], chain, ramp=True)
        if kind.startswith("#Tile/"):
            tile = document(assets.read("VuTemplateAsset/" + kind[1:]))
            visit(tile["RootEntity"], chain, zone)
        draw = components.get("Vu3dDrawStaticModelComponent", {}).get("Properties", {})
        if draw:
            model = load_model(draw)
            if model:
                scenery.append([model, chain])
                rigid = components.get("VuRigidBodyComponent", {}).get("Properties", {})
                collider = "VuCollisionMeshAsset/" + rigid.get(
                    "Collision Mesh Asset", ""
                )
                if model.startswith(("Env/", "Level/")) and collider in assets.files:
                    road_surface.add(assets, collider, chain)
        children = data.get("ChildEntities", [])
        if isinstance(children, list):
            for child in children:
                visit(child, chain, zone)

    starts = []
    visit(root, [])
    if skies:
        for sky in skies[1:]:
            sky["zones"] = [chain for chain, mask in zone_boxes if sky["zone"] in mask]
        environment["skies"] = skies
    (start,) = starts
    route = []
    seen = set()
    current = start
    while current not in seen:
        seen.add(current)
        position, width, current = waypoints[current]
        route.append([*position, width])
    if current != start or len(route) < 3:
        raise ValueError("Primary route did not close at the starting grid")
    textures = write_textures(assets, models, out)
    surfaces = document(assets.read("VuDBAsset/SurfaceDB"))
    pickups = pickup_locations(assets, course, route)
    effects = document(assets.read("VuDBAsset/CarEffectDB"))
    effect = effects["Boost"]
    ghost = effects["Skeleton"]
    slick = effects["OilSlick"]["OilSlickData"]
    victim = effects[slick["CarEffect"]]
    oil = {
        "width": slick["Size"]["X"], "length": slick["Size"]["Y"],
        "duration": victim["Duration"], "steering": victim["SteeringFactor"],
        "interval": victim["SteeringErrorInterval"], "error": victim["SteeringErrorAmount"],
    }
    boost = {key: effect[key] for key in ("Power", "Duration", "InstantRatio", "Speed")}
    heights, materials = road_surface.profile(route)
    material_ids = {entry["Name"]: index for index, entry in enumerate(surfaces)}
    bundle = dict(
        roadHeights=heights,
        roadMaterials=[
            [material_ids.get(material, -1) for material in row] for row in materials
        ],
        surfaceTypes=[{"name": entry["Name"], "friction": entry["Friction"]} for entry in surfaces],
        pickups=pickups,
        boost=boost,
        oil=oil,
        environment=environment,
        playlist=playlist,
        **vehicle,
        textures=textures,
        route=route,
        models=models,
        scenery=scenery,
    )
    file = out / ("beach.json" if course == "BeachA" else course + ".json")
    print(
        f"{len(route)} primary sectors, {len(models)} models, {len(scenery)} scenery placements"
    )
    return bundle, {
        "file": file.name,
        "bodyCount": len(bodies),
        "ghost": {
            "duration": ghost["Duration"], "alpha": ghost["CarAlpha"],
            "color": [ghost["OverrideColor"][key] for key in ("R", "G", "B")],
        },
        "pickups": pickups,
        "telezorp": {"range": effects["Alien"]["Range"], "duration": effects["Alien"]["Duration"]},
        "boostSeconds": boost["Duration"],
        "oil": oil,
        "length": sum(
            math.dist(a[:3], b[:3]) for a, b in zip(route, route[1:] + route[:1])
        ),
    }


def write_course_geometry(out, models):
    payload = bytearray()
    layout = []
    for model, parts in models.items():
        sections = []
        for part in parts:
            sections.append([part["material"], len(part["positions"]), len(part["uv"]), len(part["indices"])])
            # Coordinates already use these decimal precisions in the mesh importer.
            for field, stride, scale in (("positions", 3, 10000), ("uv", 2, 100000), ("indices", 1, 1)):
                previous = [0] * stride
                for i, value in enumerate(part[field]):
                    axis = i % stride
                    current = round(value * scale)
                    delta = current - previous[axis]
                    previous[axis] = current
                    unsigned = 2 * delta if delta >= 0 else -2 * delta - 1
                    while unsigned >= 128:
                        payload.append((unsigned & 127) | 128)
                        unsigned >>= 7
                    payload.append(unsigned)
        layout.append([model, sections])
    name = "geometry-" + hashlib.sha256(payload).hexdigest()[:32] + ".bin"
    (out / name).write_bytes(payload)
    (out / (name + ".gz")).write_bytes(gzip.compress(payload, compresslevel=6, mtime=0))
    return name, layout


def write_course_bundles(out, courses, bundles, meshes):
    owners = defaultdict(list)
    for course, bundle in bundles.items():
        for model in bundle["models"]:
            owners[model].append(course)
    groups = defaultdict(dict)
    for model, tracks in owners.items():
        if len(tracks) > 1:
            groups[tuple(tracks)][model] = meshes[model]

    for tracks, models in groups.items():
        content = json.dumps(models, separators=(",", ":"), allow_nan=False).encode()
        packed = gzip.compress(content, compresslevel=6, mtime=0)
        # Keep small models inline to limit concurrent requests on first visit.
        if len(packed) < 24 * 1024:
            continue
        name = "models-" + hashlib.sha256(content).hexdigest()[:32] + ".json"
        (out / name).write_bytes(content)
        (out / (name + ".gz")).write_bytes(packed)
        for course in tracks:
            bundles[course].setdefault("modelFiles", []).append(name)
            for model in models:
                del bundles[course]["models"][model]
    for course, bundle in bundles.items():
        courses[course]["modelFiles"] = bundle.get("modelFiles", [])
        geometry, layout = write_course_geometry(out, bundle["models"])
        bundle.update(models={}, geometryFile=geometry, geometryLayout=layout)
        courses[course]["geometryFile"] = geometry
        file = out / courses[course]["file"]
        content = json.dumps(bundle, separators=(",", ":"), allow_nan=False).encode()
        file.write_bytes(content)
        file.with_suffix(".json.gz").write_bytes(gzip.compress(content, compresslevel=6, mtime=0))


def prepare_line_map(assets, out):
    root = document(assets.read("VuTemplateAsset/UI/HUD_RaceElements"))["RootEntity"]
    nodes = {}
    pending = [root]
    while pending:
        node = pending.pop()
        nodes[node.get("name")] = node["data"].get("Properties", {})
        pending.extend(node["data"].get("ChildEntities", []))

    def icon(asset, size):
        data = assets.read("VuTextureAsset/" + asset)
        width, height = struct.unpack_from("<II", data, 46)
        if struct.unpack_from("<I", data, 33)[0] != 0x83F3:
            raise ValueError(f"Unsupported race HUD texture: {asset}")
        rgba = texture2ddecoder.decode_bc3(data[70:], width, height)
        image = Image.frombytes("RGBA", (width, height), rgba, "raw", "BGRA")
        image.thumbnail(size, Image.Resampling.LANCZOS)
        encoded = io.BytesIO()
        image.save(encoded, format="WEBP", quality=86)
        content = encoded.getvalue()
        filename = "texture-" + hashlib.sha256(content).hexdigest()[:32] + ".webp"
        (out / filename).write_bytes(content)
        return filename

    layout = nodes["LineMap01"]
    drivers = document(assets.read("VuDBAsset/DriverDB"))
    return {
        "flag": icon(nodes["LineMap FlagR"]["Texture Asset"], (64, 64)),
        "emptyFlag": icon(nodes["LineMap FlagR_empty"]["Texture Asset"], (64, 64)),
        "bar": icon(nodes["LineMap back"]["Texture Asset"], (460, 16)),
        "localSize": layout["Owner Size"]["X"], "peerSize": layout["Opponent Size"]["X"],
        "otherLapAlpha": layout["Different Lap Color"]["A"] / 255,
        "portraits": {k: icon(v["PortraitImage"], (64, 64)) for k, v in drivers.items() if "PortraitImage" in v},
    }


def prepare(apk, out):
    with apk.open("rb") as source:
        digest = hashlib.file_digest(source, "sha256").hexdigest()
    if digest != APK_HASH:
        raise ValueError("Expected the original 1.2.22 (126) APK")
    with ZipFile(apk) as package:
        sound_library = package.read("lib/armeabi-v7a/libfmod.so")
        assets = Archive(package.read("assets/Assets.apf"))
        assets.add(package.read("assets/Expansion.apf"))
    out.mkdir(parents=True, exist_ok=True)
    event = document(assets.read("VuDBAsset/CarDB"))["Buggy"]["Engine"]["Audio"]["Run"]
    effects = document(assets.read("VuDBAsset/CarEffectDB"))
    ability_sounds = {
        key: effects[driver][field].rsplit("/", 1)[-1]
        for key, driver, field in (
            ("zorpLock", "Alien", "StartSfx"), ("zorpSuccess", "Alien", "SuccessSfx"),
            ("zorpMiss", "Alien", "FailSfx"), ("ghost", "Skeleton", "StartSfx"),
        )
    }
    ability_sounds["discoHit"] = "disco_hit_impact"
    recordings = set(engine_clips(event).values()) | set(ability_sounds.values())
    texture = assets.read("VuTextureAsset/Pfx/OilSlick")
    width, height = struct.unpack_from("<II", texture, 46)
    if struct.unpack_from("<I", texture, 33)[0] != 0x83F3:
        raise ValueError("Unexpected oil slick texture format")
    rgba = texture2ddecoder.decode_bc3(texture[70:], width, height)
    Image.frombytes("RGBA", (width, height), rgba, "raw", "BGRA").save(out / "oil.webp", quality=85)
    playlist = []
    constants = document(assets.read("VuDBAsset/ConstantDB"))
    for track in constants["MusicList"]:
        stream = track["Stream"]
        data = assets.read("VuAudioStreamAsset/" + stream)
        (size,) = struct.unpack_from("<I", data)
        if size != len(data) - 4 or data[4:7] != b"ID3":
            raise ValueError(f"Unexpected audio stream for {stream}")
        filename = stream + ".mp3"
        (out / filename).write_bytes(data[4:])
        playlist.append({"file": filename, "volume": 10 ** (track["Volume"] / 20)})
    names = document(assets.read("VuStringAsset/en"))["Strings"]
    drivers = {}
    for key, entry in document(assets.read("VuDBAsset/DriverDB")).items():
        model = entry.get("LOD 2 Model Asset")
        if not model:
            continue
        drivers[key] = names["Driver_" + key]
        if key != "Rad":
            pieces = mesh(assets.read("VuStaticModelAsset/" + model), assets)
            textures = write_textures(assets, {model: pieces}, out)
            transparent = {}
            for piece in pieces:
                material = piece["material"]
                shader = assets.read("VuMaterialAsset/" + material)
                field = b"DiffuseAlpha\0" + struct.pack("<I", 1)
                alpha = shader.rfind(field)
                if alpha < 0:
                    continue
                opacity = struct.unpack_from("<f", shader, alpha + len(field))[0]
                if 0 <= opacity < 1:
                    transparent[material.lower()] = opacity
            file = out / f"driver-{key}.json"
            file.write_text(json.dumps(
                {"model": model, "parts": pieces, "textures": textures, "opacity": transparent},
                separators=(",", ":")
            ))
            file.with_suffix(".json.gz").write_bytes(gzip.compress(file.read_bytes(), compresslevel=6, mtime=0))
    line_map = prepare_line_map(assets, out)
    paints = {
        entry["Name"]: int.from_bytes(bytes(entry["Color"][channel] for channel in "RGB"), "big")
        for entry in document(assets.read("VuDBAsset/ColorDB"))
    }
    decals = {
        entry["Name"]: write_texture(assets, entry["Texture"], out, decal=True)
        for entry in document(assets.read("VuDBAsset/DecalDB")) if entry["Name"] != "None"
    }
    skin = document(assets.read("VuDBAsset/CarSkinDB"))["Buggy"]
    engines, handling_stages = vehicle_stages(assets, "Buggy")
    buggy = vehicle_setup(assets, out, "Buggy")
    cars = document(assets.read("VuDBAsset/CarDB"))
    wheels = document(assets.read("VuDBAsset/WheelDB"))
    skins = document(assets.read("VuDBAsset/CarSkinDB"))
    catalog = {}
    for key, car in cars.items():
        if key in ("Default", "Buggy"):
            continue
        vehicle = vehicle_setup(assets, out, key)
        models = [*vehicle["bodies"], vehicle["wheel"]]
        if car["RearWheels"] != car["FrontWheels"]:
            rear = wheels[car["RearWheels"]]
            vehicle["rearWheel"] = rear["LOD 1 Model Asset"]
            vehicle["rearWheelMotion"] = {
                "radius": rear["Radius"], "blurDegreesPerSecond": rear["Blur Angular Velocity"],
                "blurTexture": write_texture(assets, rear["Blur Skin"]["Textures"]["DiffuseTexture"], out),
            }
            models.append(vehicle["rearWheel"])
        geometry = {name: mesh(assets.read("VuStaticModelAsset/" + name), assets) for name in models}
        vehicle["textures"] = write_textures(assets, geometry, out)
        vehicle["models"] = geometry
        vehicle["decalColor"] = paints[skins[key]["DecalColor"]]
        vehicle["camera"] = camera_setup(car["Camera"], constants)
        clips = engine_clips(car["Engine"]["Audio"]["Run"])
        recordings.update(clips.values())
        filename = f"vehicle-{key}.json"
        content = json.dumps(vehicle, separators=(",", ":"), allow_nan=False).encode()
        (out / filename).write_bytes(content)
        (out / (filename + ".gz")).write_bytes(gzip.compress(content, compresslevel=6, mtime=0))
        tunes, stages = vehicle_stages(assets, key)
        catalog[key] = {
            "name": names["Car_" + key], "file": filename, "bodyCount": len(vehicle["bodies"]),
            "defaultDecal": skins[key]["Decal"], "audioClips": clips,
            "engines": tunes, "handlingStages": stages,
        }
    extract_race_audio(assets, sound_library, out, recordings)
    (out / "vehicles.json").write_text(json.dumps(catalog))
    courses, bundles, mesh_cache = {}, {}, {}
    missile = effects["Disco"]["MissileData"]
    victim = effects[missile["CarEffect"]]
    ball = missile["LoopingPfx"]
    ball_parts = mesh(assets.read("VuStaticModelAsset/" + ball), assets)
    (out / "disco-ball.json").write_text(json.dumps(ball_parts, separators=(",", ":")))
    disco = {
        "name": names["Driver_Disco_Ability"], "speed": missile["Speed"],
        "height": missile["Altitute"], "lifetime": missile["LifeTime"], "radius": missile["CarApplyRadius"],
        "duration": victim["Duration"], "steering": victim["SteeringFactor"],
        "error": victim["SteeringErrorAmount"], "interval": victim["SteeringErrorInterval"],
    }
    timing = {step["Event"]: step["Time"] for step in constants["StartLightSequence"]}
    hud = document(assets.read("VuTemplateAsset/UI/HUD_StartLights"))["RootEntity"]["data"]
    labels = {node["name"]: names[node["data"]["Properties"]["String ID"]]
              for node in hud["ChildEntities"] if node["type"] == "VuUITextEntity"}
    boost_start = effects["BoostStart"]
    start_lights = {
        "go": timing["Start"], "boostable": timing["Boostable"], "boostPoint": timing["BoostPoint"],
        "phases": [[timing[str(i)], labels[f"StartText_{i:02}"]] for i in range(1, 4)]
                  + [[timing["3"] + 1, labels["StartText_04"]], [timing["Start"], labels["StartText_Go"]]],
        "amount": boost_start["Amount"], "angle": boost_start["Angle"], "duration": boost_start["Duration"],
    }
    for course in sorted(
        key.removeprefix("Track_") for key in names if key.startswith("Track_")
    ):
        bundles[course], courses[course] = build_course(assets, course, out, playlist, mesh_cache, buggy)
        courses[course]["startLights"] = start_lights
        courses[course]["disco"] = disco
        bundles[course]["camera"] = camera_setup(cars["Buggy"]["Camera"], constants)
        bundles[course]["abilitySounds"] = {key: name + ".ogg" for key, name in ability_sounds.items()}
        bundles[course]["lineMap"] = line_map
        bundles[course]["decals"] = decals
        bundles[course]["decalColor"] = paints[skin["DecalColor"]]
        courses[course]["decals"] = list(decals)
        courses[course]["defaultDecal"] = skin["Decal"]
        courses[course]["paints"] = paints
        courses[course]["handlingStages"] = handling_stages
        courses[course]["engines"] = engines
        courses[course]["drivers"] = drivers
        courses[course]["name"] = names["Track_" + course]
    write_course_bundles(out, courses, bundles, mesh_cache)
    (out / "courses.json").write_text(json.dumps(courses))
    compile_apk(apk, out / "engine.wasm")
    three = out / "three.module.min.js"
    if (
        not three.exists()
        or hashlib.sha256(three.read_bytes()).hexdigest() != THREE_HASH
    ):
        with urlopen(
            "https://cdn.jsdelivr.net/npm/three@0.160.1/build/three.module.min.js",
            timeout=30,
        ) as res:
            code = res.read()
        if hashlib.sha256(code).hexdigest() != THREE_HASH:
            raise ValueError("Three.js dependency checksum mismatch")
        three.write_bytes(code)
    three.with_suffix(".js.gz").write_bytes(
        gzip.compress(three.read_bytes(), compresslevel=6, mtime=0)
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("apk", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    prepare(args.apk, args.output)
