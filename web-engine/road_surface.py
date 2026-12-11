"""Bake original collision-mesh elevations along the playable route."""

import math
import struct
from collections import defaultdict


def transformed(vertices, chain):
    for position, rotation, scale in reversed(chain):
        rx, ry, rz = map(math.radians, rotation)
        sx, sy, sz = map(math.sin, (rx, ry, rz))
        cx, cy, cz = map(math.cos, (rx, ry, rz))
        result = []
        for vx, vy, vz in vertices:
            x, y, z = vx * scale[0], vy * scale[1], vz * scale[2]
            y, z = y * cx - z * sx, y * sx + z * cx
            x, z = x * cy + z * sy, -x * sy + z * cy
            result.append(
                (
                    position[0] + x * cz - y * sz,
                    position[1] + x * sz + y * cz,
                    position[2] + z,
                )
            )
        vertices = result
    return vertices


class RoadSurface:
    def __init__(self):
        self.cells = defaultdict(list)
        self.meshes = {}
        self.ramps = defaultdict(list)

    def add(self, assets, key, chain, *, ramp=False):
        if key not in self.meshes:
            data = assets.read(key)
            (count,) = struct.unpack_from("<I", data)
            end = 4 + 16 * count
            vertices = [v[:3] for v in struct.iter_unpack("<4f", data[4:end])]
            (index_count,) = struct.unpack_from("<I", data, end)
            triangles = list(
                struct.iter_unpack("<3H", data[end + 4 : end + 4 + 2 * index_count])
            )
            offset = end + 4 + 2 * index_count
            (tag_count,) = struct.unpack_from("<I", data, offset)
            if tag_count != len(triangles):
                raise ValueError(f"Unexpected triangle material count in {key}")
            tags = data[offset + 4 : offset + 4 + tag_count]
            offset += 4 + tag_count
            (material_count,) = struct.unpack_from("<I", data, offset)
            names = [
                data[start : start + 32].split(b"\0", 1)[0].decode("ascii")
                for start in range(offset + 4, offset + 4 + material_count * 44, 44)
            ]
            # The high three bits carry triangle flags.
            materials = [names[tag & 31] for tag in tags]
            self.meshes[key] = vertices, triangles, materials
        vertices, triangles, materials = self.meshes[key]
        points = transformed(vertices, chain)
        cells = self.ramps if ramp else self.cells
        for indices, material in zip(triangles, materials):
            a, b, c = (points[i] for i in indices)
            bx, by, bz = (v - u for u, v in zip(a, b))
            cx, cy, cz = (v - u for u, v in zip(a, c))
            det = bx * cy - cx * by
            if abs(det) < 0.001 or (ramp and det < 0):
                continue
            triangle = a, bx, by, bz, cx, cy, cz, 1 / det, material
            for x in range(
                math.floor(min(a[0], b[0], c[0]) / 16),
                math.floor(max(a[0], b[0], c[0]) / 16) + 1,
            ):
                for y in range(
                    math.floor(min(a[1], b[1], c[1]) / 16),
                    math.floor(max(a[1], b[1], c[1]) / 16) + 1,
                ):
                    cells[x, y].append(triangle)

    @staticmethod
    def intersections(triangles, x, y):
        for a, bx, by, bz, cx, cy, cz, inv_det, material in triangles:
            dx, dy = x - a[0], y - a[1]
            u, v = (dx * cy - dy * cx) * inv_det, (bx * dy - by * dx) * inv_det
            if min(u, v, 1 - u - v) >= -0.00001:
                yield round(a[2] + bz * u + cz * v, 3), material

    def contact(self, x, y, reference):
        cell = math.floor(x / 16), math.floor(y / 16)
        best = (None, None)
        error = 6
        for z, material in self.intersections(self.cells.get(cell, ()), x, y):
            if abs(z - reference) < error:
                best, error = (z, material), abs(z - reference)
        for z, material in self.intersections(self.ramps.get(cell, ()), x, y):
            if abs(z - reference) <= 8 and (best[0] is None or z > best[0]):
                best = z, material
        return best

    def profile(self, route):
        ends = route[1:] + route[:1]
        lengths = [math.dist(a[:3], b[:3]) for a, b in zip(route, ends)]
        angles = [math.atan2(b[1] - a[1], b[0] - a[0]) for a, b in zip(route, ends)]
        total = sum(lengths)
        heights, materials = [], []
        index, start = 0, 0
        count = math.ceil(total / 4)
        for row in range(count):
            distance = row * total / count
            while index + 1 < len(route) and start + lengths[index] <= distance:
                start += lengths[index]
                index += 1
            t = (distance - start) / lengths[index]
            x, y, z, width = [
                a + (b - a) * t for a, b in zip(route[index], ends[index])
            ]
            angle = angles[index]
            turn_in = math.remainder(angle - angles[index - 1], math.tau)
            turn_out = math.remainder(
                angles[(index + 1) % len(route)] - angle, math.tau
            )
            heading = angle + 0.5 * ((t - 1) * turn_in + t * turn_out)
            contacts = [
                self.contact(
                    x - offset * width * math.sin(heading),
                    y + offset * width * math.cos(heading),
                    z,
                )
                for offset in (-1, -0.5, 0, 0.5, 1)
            ]
            heights.append([height for height, _ in contacts])
            materials.append([material for _, material in contacts])
        return heights, materials
