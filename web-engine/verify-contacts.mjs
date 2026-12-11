import assert from "node:assert/strict";
import { wheelContactSampler } from "../online/static/wheel-contacts.mjs";

const anchors = {
  Front_L: [-0.7, 1.2, 0.37], Front_R: [0.7, 1.2, 0.37],
  Rear_L: [-0.7, -1, 0.37], Rear_R: [0.7, -1, 0.37],
};
const contacts = wheelContactSampler(
  anchors,
  (distance, lateral) => ({ z: 2 + 0.1 * distance + 0.2 * lateral, width: 10 }),
  (_, lateral) => lateral > 0 ? { name: "Ice", friction: 0.2 } : { name: "Wood", friction: 0.8 },
  0.4,
);
const near = (value, expected) => assert.ok(Math.abs(value - expected) < 1e-9);
const straight = contacts(0, 0, 0, {});
near(straight.height, 2);
near(straight.friction, 0.5);
near(Math.tan(straight.pitch), 0.1);
near(Math.tan(straight.roll), 0.2);
const turning = contacts(10, 2, Math.PI / 2, {});
near(turning.height, 3.4);
near(turning.friction, 0.2);
near(Math.tan(turning.pitch), 0.2);
near(Math.tan(turning.roll), -0.1);
console.log("Four-wheel contact checks passed on a bank, incline and mixed surface.");
