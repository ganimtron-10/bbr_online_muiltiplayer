import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const module = await WebAssembly.compile(await readFile(process.argv[2]));
assert.deepEqual(WebAssembly.Module.imports(module), []);
const { exports: engine } = await WebAssembly.instantiate(module);
const memory = new DataView(engine.memory.buffer);
const asBits = new DataView(new ArrayBuffer(4));

function bits(value) {
  asBits.setFloat32(0, value, true);
  return asBits.getUint32(0, true);
}

const start = [-2, 4, 8];
const end = [6, -4, 0];
for (let i = 0; i < 3; i++) {
  memory.setFloat32(0x80 + 4 * i, start[i], true);
  memory.setFloat32(0x90 + 4 * i, end[i], true);
}
for (const t of [0, 0.25, 0.5, 1]) {
  engine.pointAlongRacingLine(0, bits(t), 256);
  for (let i = 0; i < 3; i++) {
    assert.equal(memory.getFloat32(256 + 4 * i, true), start[i] * (1 - t) + end[i] * t);
  }
}
memory.setUint32(512 + 0x128, 1024, true);
memory.setFloat32(1028, 0, true);
assert.equal(engine.getMaxForwardSpeed(512), 0);
memory.setFloat32(1028, 36, true);
asBits.setInt32(0, engine.getMaxForwardSpeed(512), true);
assert.equal(asBits.getFloat32(0, true), 16.09343910217285);
for (const [velocity, contacts, expected] of [
  [[3, 4, 0], 4, [-7.500000476837158, -10, 0]],
  [[-4, 0, 0], 2, [4, 0, 0]],
  [[3, 4, 0], 0, [0, 0, 0]],
  [[0.0003, 0, 0], 4, [0, 0, 0]],
]) {
  for (let axis = 0; axis < 3; axis++) memory.setFloat32(4 * axis, 1, true);
  engine.applyChassisDrag(...velocity, 0.5, contacts, 0);
  for (let axis = 0; axis < 3; axis++)
    assert.equal(memory.getFloat32(4 * axis, true), 1 + expected[axis]);
}
console.log("Racing-line, maximum-speed and chassis drag checks passed.");
