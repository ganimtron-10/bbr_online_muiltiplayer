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

let height = 0, velocity = 0, previousGround = 0;
function step(ground) {
  engine.stepGroundSupport(height, velocity, previousGround, ground, 80, 20, 1 / 60, 32);
  height = memory.getFloat32(32, true);
  velocity = memory.getFloat32(36, true);
  previousGround = ground;
}
for (let frame = 0; frame < 120; frame++) step(0);
assert.ok(Math.abs(height) < 1e-5 && Math.abs(velocity) < 1e-5);
for (let frame = 1; frame <= 120; frame++) step(3 * frame / 60);
let peak = 0;
for (let frame = 0; frame < 240; frame++) {
  const before = velocity;
  const unloaded = height - 6 > 9.81 / 80;
  step(6);
  if (unloaded) assert.ok(Math.abs(velocity - before + 9.81 / 60) < 1e-5);
  assert.ok(height >= 5.87999);
  peak = Math.max(peak, height - 6);
}
assert.ok(peak > 0.2 && peak < 0.8);
assert.ok(Math.abs(height - 6) < 1e-4 && Math.abs(velocity) < 1e-4);
console.log("Ground support, ballistic crest and stable landing passed.");
