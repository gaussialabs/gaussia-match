import { describe, expect, it } from "vitest";
import { compareSignal, compareSignals, extractSignals } from "../src/tolerance";
import { run } from "./helpers";

const tol = { period: 0.001, epoch: 0.01, depthRel: 0.05 };
const s = { tic: 1000001, period: 3.286, epoch: 1325.7412, depth: 412.4 };

describe("tolerance compare (advisory)", () => {
  it("matches within tolerances and folds the epoch by whole periods", () => {
    const c = compareSignal(s, { ...s, period: 3.2864, epoch: s.epoch + 2 * 3.286 + 0.004, depth: 400 }, tol);
    expect(c.match).toBe(true);
    expect(c.delta.cycles).toBe(2);
    expect(c.delta.epoch).toBeLessThan(0.01);
  });

  it("names every tolerance that failed", () => {
    const c = compareSignal(s, { tic: 2, period: 3.3, epoch: s.epoch + 0.5, depth: 300 }, tol);
    expect(c.match).toBe(false);
    expect(c.failed).toEqual(["tic", "period", "epoch", "depth"]);
  });

  it("pairs lists, reports the leftovers", () => {
    const a = [s, { tic: 7, period: 10, epoch: 1400, depth: 900 }];
    const b = [{ ...s, period: 3.2861 }, { tic: 8, period: 5, epoch: 1400, depth: 100 }];
    const r = compareSignals(a, b, tol);
    expect(r.advisory).toBe(true);
    expect(r.matched.map((m) => [m.a, m.b])).toEqual([[0, 0]]);
    expect(r.onlyA).toEqual([1]);
    expect(r.onlyB).toEqual([1]);
    expect(r.agree).toBe(false);
  });

  it("picks the closest partner when two are within tolerance", () => {
    const r = compareSignals([s], [{ ...s, period: 3.2869 }, { ...s, period: 3.2861 }], tol);
    expect(r.matched[0]?.b).toBe(1);
  });

  it("tolerances are required", () => {
    expect(() => compareSignal(s, s, { period: 0.1, epoch: 0.1 } as never)).toThrow(/depthRel/);
  });

  it("extracts signals from the three accepted shapes", () => {
    expect(extractSignals([s])).toEqual([s]);
    expect(extractSignals({ signals: [{ ...s, snr: 9 }] })).toEqual([s]);
    expect(extractSignals({ stars: [{ tic: s.tic, signals: [{ period: s.period, epoch: s.epoch, depth: s.depth }] }] })).toEqual([s]);
    expect(() => extractSignals({ foo: 1 })).toThrow(/no signals/);
  });

  it("cli compare: different hashes, same signal within tolerance", async () => {
    const args = ["compare", "examples/result.node-a.json", "examples/result.node-c.json", "--period-tol", "0.001", "--epoch-tol", "0.01", "--depth-tol", "0.05"];
    const r = await run(...args, "--json");
    expect(r.code).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.hashesEqual).toBe(false);
    expect(out.agree).toBe(true);
    const tight = await run("compare", "examples/result.node-a.json", "examples/result.node-c.json", "--period-tol", "0.00001", "--epoch-tol", "0.01", "--depth-tol", "0.05");
    expect(tight.code).toBe(1);
    expect((await run("compare", "examples/result.node-a.json", "examples/result.node-c.json")).code).toBe(2);
  });
});
