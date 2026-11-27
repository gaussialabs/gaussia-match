import { encodeAbiParameters, keccak256 } from "viem";
import { describe, expect, it } from "vitest";
import { assignNodes, nodeScore } from "../src/assign";
import { idFromLabel } from "../src/hex";
import { A, B, C, D, E, run, word } from "./helpers";

const seed = idFromLabel("example-seed");
const jobId = idFromLabel("planet-hunt/test-job");
const nodes = [A, B, C, D, E];

describe("deterministic assignment", () => {
  it("score is keccak256(abi.encode(bytes32 seed, bytes32 jobId, address wallet))", () => {
    const manual = `0x${word(seed)}${word(jobId)}${word(A)}` as const;
    expect(nodeScore(seed, jobId, A)).toBe(keccak256(manual));
    expect(manual).toBe(
      encodeAbiParameters(
        [{ type: "bytes32" }, { type: "bytes32" }, { type: "address" }],
        [seed, jobId, A],
      ),
    );
  });

  it("selects the lowest scores, in order", () => {
    const r = assignNodes({ seed, jobId, nodes });
    const sorted = [...nodes].sort((x, y) => (BigInt(nodeScore(seed, jobId, x)) < BigInt(nodeScore(seed, jobId, y)) ? -1 : 1));
    expect(r.selected).toEqual(sorted.slice(0, 2));
    expect(r.ranking.map((n) => n.wallet)).toEqual(sorted);
  });

  it("does not depend on list order or address case", () => {
    const r1 = assignNodes({ seed, jobId, nodes });
    const r2 = assignNodes({ seed, jobId, nodes: [...nodes].reverse().map((w) => w.toLowerCase()) });
    expect(r2.selected).toEqual(r1.selected);
  });

  it("a wallet listed twice is counted once and reported", () => {
    const r = assignNodes({ seed, jobId, nodes: [A, B, A, A.toLowerCase(), C], count: 3 });
    expect(r.ranking).toHaveLength(3);
    expect(new Set(r.selected).size).toBe(3);
    expect(r.duplicates).toEqual([A]);
  });

  it("exclude picks the tiebreak node from the rest of the ranking", () => {
    const pair = assignNodes({ seed, jobId, nodes });
    const third = assignNodes({ seed, jobId, nodes, count: 1, exclude: pair.selected });
    expect(third.selected).toEqual([pair.ranking[2]?.wallet]);
    expect(third.excluded).toEqual(pair.selected);
  });

  it("changes with the seed and with the job", () => {
    const base = assignNodes({ seed, jobId, nodes }).ranking.map((n) => n.wallet);
    const seeds = Array.from({ length: 8 }, (_, i) => idFromLabel(`seed-${i}`));
    const rankings = seeds.map((s) => assignNodes({ seed: s, jobId, nodes }).ranking.map((n) => n.wallet).join());
    expect(new Set([...rankings, base.join()]).size).toBeGreaterThan(1);
  });

  it("refuses when there are not enough distinct wallets", () => {
    expect(() => assignNodes({ seed, jobId, nodes: [A, A] })).toThrow(/2 distinct/);
    expect(() => assignNodes({ seed, jobId, nodes: [A, B], exclude: [B] })).toThrow(/distinct/);
  });

  it("cli assign matches the library and handles the examples file", async () => {
    const r = await run("assign", "--seed", seed, "--job", jobId, "--nodes", "examples/nodes.json", "--json");
    expect(r.code).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.selected).toEqual(assignNodes({ seed, jobId, nodes }).selected);
    expect(out.duplicates).toEqual([A]);
    const t = await run("assign", "--seed", seed, "--job", jobId, "--nodes", "examples/nodes.json", "--count", "1", "--exclude", out.selected[0], "--exclude", out.selected[1], "--json");
    expect(JSON.parse(t.stdout).selected).toEqual([out.ranking[2].wallet]);
    expect((await run("assign", "--seed", "0x12", "--job", jobId, "--nodes", "examples/nodes.json")).code).toBe(2);
  });
});
