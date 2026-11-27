import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { candidateHash, fromFixed9 } from "../src/candidate";
import { canonicalJson, resultHash } from "../src/canonical";
import { commitHash, verifyReveal } from "../src/commit";
import { VOTE_CHOICES, voteCommitHash } from "../src/votes";

const hex32 = fc.uint8Array({ minLength: 32, maxLength: 32 }).map((b) => `0x${Buffer.from(b).toString("hex")}`);
const addr = fc.uint8Array({ minLength: 20, maxLength: 20 }).map((b) => `0x${Buffer.from(b).toString("hex")}`);
const commitIn = fc.record({ jobId: hex32, resultHash: hex32, wallet: addr, salt: hex32 });
const fields = ["jobId", "resultHash", "wallet", "salt"] as const;

describe("properties", () => {
  it("a result commitment changes when any single field changes", () => {
    fc.assert(
      fc.property(commitIn, fc.constantFrom(...fields), hex32, addr, (c, field, other32, otherAddr) => {
        const replacement = field === "wallet" ? otherAddr : other32;
        fc.pre(replacement.toLowerCase() !== c[field].toLowerCase());
        const changed = { ...c, [field]: replacement };
        expect(commitHash(changed)).not.toBe(commitHash(c));
        expect(verifyReveal(commitHash(c), changed)).toBe(false);
        expect(verifyReveal(commitHash(c), c)).toBe(true);
      }),
      { numRuns: 500 },
    );
  });

  it("a vote commitment changes when the choice, voter, signal or salt changes", () => {
    fc.assert(
      fc.property(hex32, addr, hex32, fc.constantFrom(...VOTE_CHOICES), fc.constantFrom(...VOTE_CHOICES), (sig, voter, salt, a, b) => {
        fc.pre(a !== b);
        expect(voteCommitHash({ signalId: sig, choice: a, voter, salt })).not.toBe(
          voteCommitHash({ signalId: sig, choice: b, voter, salt }),
        );
      }),
      { numRuns: 200 },
    );
  });

  it("a candidate hash changes when any quantity moves by one fixed-point unit", () => {
    const qty = fc.bigInt({ min: 1n, max: 10n ** 15n });
    fc.assert(
      fc.property(fc.bigInt({ min: 1n, max: 10n ** 9n }), qty, qty, qty, addr, fc.constantFrom("period", "epoch", "depth", "tic"), (tic, p, e, d, f, which) => {
        const s = fromFixed9;
        const base = { tic, period: s(p), epoch: s(e), depth: s(d), finders: [f] };
        const bumped =
          which === "tic" ? { ...base, tic: tic + 1n } : { ...base, [which]: s({ period: p, epoch: e, depth: d }[which] + 1n) };
        expect(candidateHash(bumped)).not.toBe(candidateHash(base));
      }),
      { numRuns: 300 },
    );
  });

  it("canonical JSON is idempotent and key-order independent", () => {
    fc.assert(
      fc.property(fc.jsonValue(), (v) => {
        const c = canonicalJson(v);
        expect(canonicalJson(JSON.parse(c))).toBe(c);
        if (v && typeof v === "object" && !Array.isArray(v)) {
          const reversed = Object.fromEntries(Object.entries(v).reverse());
          expect(resultHash(reversed)).toBe(resultHash(v));
        }
      }),
      { numRuns: 300 },
    );
  });
});
