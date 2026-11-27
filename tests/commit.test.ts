import { keccak256 } from "viem";
import { describe, expect, it } from "vitest";
import { commitHash, encodeCommit, makeCommit, randomSalt, verifyReveal } from "../src/commit";
import { idFromLabel, toAddress } from "../src/hex";
import { A, B, word } from "./helpers";

const base = {
  jobId: idFromLabel("planet-hunt/sector-12/batch-0007"),
  resultHash: `sha256:${"ab".repeat(32)}`,
  wallet: A,
  salt: `0x${"5a".repeat(32)}`,
};

describe("commitments", () => {
  it("encodes abi.encode(bytes32, bytes32, address, bytes32) as four static words", () => {
    const manual = `0x${word(base.jobId)}${word("ab".repeat(32))}${word(A)}${word(base.salt)}`;
    expect(encodeCommit(base)).toBe(manual);
    expect(commitHash(base)).toBe(keccak256(manual as `0x${string}`));
  });

  it("accepts the three spellings of a result hash", () => {
    const h = "ab".repeat(32);
    const c = commitHash(base);
    expect(commitHash({ ...base, resultHash: `0x${h}` })).toBe(c);
    expect(commitHash({ ...base, resultHash: h })).toBe(c);
    expect(commitHash({ ...base, resultHash: h.toUpperCase() })).toBe(c);
  });

  it("verifyReveal accepts the right reveal and rejects any changed field", () => {
    const c = commitHash(base);
    expect(verifyReveal(c, base)).toBe(true);
    expect(verifyReveal(c, { ...base, wallet: B })).toBe(false);
    expect(verifyReveal(c, { ...base, salt: `0x${"5b".repeat(32)}` })).toBe(false);
    expect(verifyReveal(c, { ...base, resultHash: "cd".repeat(32) })).toBe(false);
    expect(verifyReveal(c, { ...base, jobId: idFromLabel("other") })).toBe(false);
  });

  it("random salts are 32 bytes and differ", () => {
    const s = new Set(Array.from({ length: 64 }, () => randomSalt()));
    expect(s.size).toBe(64);
    for (const x of s) expect(x).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it("makeCommit generates a salt when none is given and the result verifies", () => {
    const { salt: _s, ...rest } = base;
    const c = makeCommit(rest);
    expect(verifyReveal(c.commit, { ...rest, salt: c.salt })).toBe(true);
  });

  it("rejects malformed input", () => {
    expect(() => commitHash({ ...base, jobId: "0x1234" })).toThrow(/32 bytes/);
    expect(() => commitHash({ ...base, wallet: "0x123" })).toThrow(/address/);
    expect(() => commitHash({ ...base, salt: "salt" })).toThrow(/32 bytes/);
    // mixed case with a broken checksum
    expect(() => toAddress("0xAbCdEf0000000000000000000000000000000000")).toThrow(/checksum/);
  });
});
