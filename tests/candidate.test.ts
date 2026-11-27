import { keccak256 } from "viem";
import { describe, expect, it } from "vitest";
import { candidateHash, encodeCandidate, encodeCandidateFields, fromFixed9, toFixed9, verifyCandidate } from "../src/candidate";
import { A, B, C, run, word } from "./helpers";

const cand = { tic: 1000001, period: "3.286", epoch: "1325.7412", depth: "412.4", finders: [B, A, C] };

describe("sealed candidates", () => {
  it("encodes uint64, three uint256 and a dynamic address[] exactly like abi.encode", () => {
    const manual =
      "0x" +
      word((1000001).toString(16)) +
      word((3286000000n).toString(16)) +
      word((1325741200000n).toString(16)) +
      word((412400000000n).toString(16)) +
      word("a0") + // offset of the array: 5 head words * 32
      word("3") +
      word(A) +
      word(B) +
      word(C);
    expect(encodeCandidate(cand)).toBe(manual);
    expect(candidateHash(cand)).toBe(keccak256(manual as `0x${string}`));
  });

  it("finder order does not matter, duplicates are refused", () => {
    expect(candidateHash({ ...cand, finders: [C, B, A] })).toBe(candidateHash(cand));
    expect(() => candidateHash({ ...cand, finders: [A, A.toLowerCase()] })).toThrow(/twice/);
    expect(() => candidateHash({ ...cand, finders: [] })).toThrow(/finder/);
  });

  it("fixed point: 9 decimals, strings exact, numbers on their binary value, half to even", () => {
    expect(toFixed9("3.286")).toBe(3286000000n);
    expect(toFixed9(3.286)).toBe(3286000000n);
    expect(toFixed9("0.0000000005")).toBe(0n);
    expect(toFixed9("0.0000000015")).toBe(2n);
    expect(toFixed9("1325.74120000049")).toBe(1325741200000n);
    expect(fromFixed9(1325741200000n)).toBe("1325.7412");
    expect(() => toFixed9("-1")).toThrow(/negative/);
    expect(() => toFixed9("1e3")).toThrow();
    expect(encodeCandidateFields({ ...cand, tic: "1000001" }).tic).toBe(1000001n);
    expect(() => encodeCandidateFields({ ...cand, tic: 0 })).toThrow(/tic/);
    expect(() => encodeCandidateFields({ ...cand, tic: "18446744073709551616" })).toThrow(/uint64/);
  });

  it("verifyCandidate: the revealed values match the seal; any change does not", () => {
    const seal = candidateHash(cand);
    expect(verifyCandidate(seal, cand)).toBe(true);
    expect(verifyCandidate(seal, { ...cand, period: "3.286000001" })).toBe(false);
    expect(verifyCandidate(seal, { ...cand, tic: 1000002 })).toBe(false);
    expect(verifyCandidate(seal, { ...cand, finders: [A, B] })).toBe(false);
    expect(verifyCandidate(seal, { ...cand, depth: "412.5" })).toBe(false);
    expect(verifyCandidate(seal, { ...cand, epoch: "1325.7413" })).toBe(false);
  });

  it("cli candidate prints the hash and checks a seal", async () => {
    const args = ["candidate", "--tic", "1000001", "--period", "3.286", "--epoch", "1325.7412", "--depth", "412.4", "--finder", `${B},${A}`, "--finder", C];
    const out = JSON.parse((await run(...args, "--json")).stdout);
    expect(out.candidateHash).toBe(candidateHash(cand));
    expect(out.period).toBe("3286000000");
    expect((await run(...args, "--seal", out.candidateHash)).code).toBe(0);
    expect((await run(...args, "--seal", `0x${"00".repeat(32)}`)).code).toBe(1);
    expect((await run("candidate", "--tic", "1", "--period", "1", "--epoch", "1", "--depth", "1")).code).toBe(2);
  });
});
