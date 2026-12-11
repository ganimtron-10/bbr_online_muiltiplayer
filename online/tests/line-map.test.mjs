import assert from "node:assert/strict";
import test from "node:test";
import { lapPosition } from "../static/line-map.mjs";

test("progress wraps only when another lap remains", () => {
  assert.deepEqual(lapPosition(-1, 100, 2), {lap: 0, fraction: 0});
  assert.deepEqual(lapPosition(75, 100, 2), {lap: 0, fraction: 0.75});
  assert.deepEqual(lapPosition(100, 100, 2), {lap: 1, fraction: 0});
  assert.deepEqual(lapPosition(200, 100, 2), {lap: 1, fraction: 1});
  assert.deepEqual(lapPosition(105, 100, 1), {lap: 0, fraction: 1});
});
