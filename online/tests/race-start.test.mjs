import test from "node:test";
import assert from "node:assert/strict";
import { raceStart } from "../static/race-start.mjs";

const lights = {go: 5, boostable: 4.8, boostPoint: 5.05, phases: [[1,"3"],[2,"2"],[3,"1"],[4,". . ."],[5,"Go!!"]]};

test("the starting cues follow elapsed room time even if a frame is skipped", () => {
  const race = raceStart(lights, 10000, false);
  assert.deepEqual([5200,6100,7400,8680,9200,10000,11000].map(t => race.label(t)),
    ["","3","2","1",". . .","Go!!",""]);
});

test("only a new press in the final window held through the boost point launches once", () => {
  for (const [when, release, expected] of [[9799,false,false],[9801,false,true],[9999,true,false],[10000,false,false]]) {
    const race = raceStart(lights, 10000, false);
    race.input(when,true);
    assert.equal(race.launch(10030),false);
    if (release) race.input(10040,false);
    assert.equal(race.launch(10060),expected);
    assert.equal(race.launch(10075),false);
  }
  const held = raceStart(lights, 10000, true);
  held.input(9900,true);
  assert.equal(held.launch(10060),false);
});
