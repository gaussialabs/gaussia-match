import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { assignNodes } from "../src/assign";
import { candidateHash, encodeCandidate, encodeCandidateFields } from "../src/candidate";
import { canonicalJson, resultHash } from "../src/canonical";
import { commitHash, encodeCommit } from "../src/commit";
import { VOTE_DOMAIN, voteCommitHash } from "../src/votes";

// biome-ignore lint/suspicious/noExplicitAny: vector files are plain JSON
const load = (name: string): any => JSON.parse(readFileSync(new URL(`../vectors/${name}`, import.meta.url), "utf8"));

describe("test vectors", () => {
  it("canonical.json", () => {
    const f = load("canonical.json");
    expect(f.vectors.length).toBeGreaterThan(5);
    for (const v of f.vectors) {
      expect(canonicalJson(v.input), v.name).toBe(v.canonical);
      expect(resultHash(v.input), v.name).toBe(v.resultHash);
    }
  });

  it("commit.json", () => {
    for (const v of load("commit.json").vectors) {
      expect(encodeCommit(v.input), v.name).toBe(v.encoded);
      expect(commitHash(v.input), v.name).toBe(v.commit);
    }
  });

  it("assign.json", () => {
    for (const v of load("assign.json").vectors) {
      const r = assignNodes(v.input);
      expect(r.selected, v.name).toEqual(v.selected);
      expect(r.ranking, v.name).toEqual(v.ranking);
      expect(r.duplicates, v.name).toEqual(v.duplicates);
    }
  });

  it("vote.json", () => {
    const f = load("vote.json");
    expect(f.domain).toBe(VOTE_DOMAIN);
    for (const v of f.vectors) expect(voteCommitHash(v.input), v.name).toBe(v.commit);
  });

  it("candidate.json", () => {
    for (const v of load("candidate.json").vectors) {
      const e = encodeCandidateFields(v.input);
      expect(
        { tic: e.tic.toString(), period: e.period.toString(), epoch: e.epoch.toString(), depth: e.depth.toString(), finders: e.finders },
        v.name,
      ).toEqual(v.fixed);
      expect(encodeCandidate(v.input), v.name).toBe(v.encoded);
      expect(candidateHash(v.input), v.name).toBe(v.candidateHash);
    }
  });
});
