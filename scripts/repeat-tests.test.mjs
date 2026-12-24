import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { repeat } from "./repeat-tests.mjs";

/** A clock that moves on by `stepMs` each time it is read. */
function clock(stepMs) {
  let time = 0;
  return () => (time += stepMs);
}

describe("repeat", () => {
  it("runs passing tests ten times", () => {
    assert.deepEqual(
      repeat(() => true, clock(1)),
      { runs: 10, passed: true },
    );
  });

  it("stops at the first failure", () => {
    const results = [true, true, false, true];
    assert.deepEqual(
      repeat(() => results.shift(), clock(1)),
      { runs: 3, passed: false },
    );
  });

  it("starts no run after the time budget, but always runs once", () => {
    assert.deepEqual(
      repeat(() => true, clock(2 * 60_000)),
      { runs: 3, passed: true },
    );
    assert.deepEqual(
      repeat(() => true, clock(60 * 60_000)),
      { runs: 1, passed: true },
    );
  });
});
