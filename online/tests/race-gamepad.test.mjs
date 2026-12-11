import test from "node:test";
import assert from "node:assert/strict";
import { raceGamepad } from "../static/race-gamepad.mjs";

test("standard controller maps analog pedals, steering and single-press actions", () => {
  const buttons = Array.from({ length: 17 }, () => ({value: 0, pressed: false}));
  const pad = {index: 1, mapping: "standard", connected: true, axes: [0.56], buttons};
  let items = 0, abilities = 0;
  const input = raceGamepad(() => [null, pad], () => items++, () => abilities++);
  input.discover();
  buttons[0].pressed = true;
  buttons[6].value = 0.25;
  buttons[7].value = 0.75;
  input.poll();
  assert.equal(items, 0);
  assert.ok(Math.abs(input.state.steer + 0.5) < 1e-9);
  assert.equal(input.state.throttle, 0.75);
  assert.equal(input.state.brake, 0.25);
  buttons[0].pressed = false;
  buttons[1].value = 1;
  buttons[14].pressed = true;
  input.poll();
  assert.equal(input.state.steer, 1);
  assert.equal(input.state.brake, 1);
  buttons[0].pressed = buttons[3].pressed = true;
  input.poll();
  input.poll();
  assert.deepEqual([items, abilities], [1, 1]);
  buttons[14].pressed = false;
  pad.axes[0] = -0.09;
  input.poll();
  assert.equal(input.state.steer, 0);
  input.clear();
  input.poll();
  assert.deepEqual([items, abilities], [1, 1]);
  pad.connected = false;
  input.poll();
  assert.deepEqual(input.state, {steer: 0, throttle: 0, brake: 0});
});

test("unavailable controllers do not poll the browser during driving", () => {
  let reads = 0;
  const input = raceGamepad(() => { reads++; throw new Error("blocked"); }, () => {}, () => {});
  input.discover();
  input.poll();
  input.poll();
  assert.equal(reads, 1);
});
