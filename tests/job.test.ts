import { describe, expect, it } from "vitest";
import { makeCommit } from "../src/commit";
import { idFromLabel } from "../src/hex";
import { MatchError, type MatchErrorCode, MatchJob } from "../src/job";
import { A, B, C, D } from "./helpers";

const jobId = idFromLabel("planet-hunt/test-job");
const GOOD = "aa".repeat(32);
const BAD = "bb".repeat(32);

function node(wallet: string, result: string) {
  const c = makeCommit({ jobId, resultHash: result, wallet });
  return { wallet, commit: c.commit, reveal: { resultHash: result, salt: c.salt } };
}

const newJob = () => new MatchJob({ jobId, nodes: [A, B], start: 1000, commitWindow: 100, revealWindow: 50 });

function refused(fn: () => void, code: MatchErrorCode): void {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(MatchError);
    expect((e as MatchError).code).toBe(code);
    return;
  }
  throw new Error(`expected MatchError ${code}`);
}

describe("job state machine", () => {
  it("match: both commit, both reveal the same hash, verified", () => {
    const job = newJob();
    const a = node(A, GOOD);
    const b = node(B, GOOD);
    job.commit(A, a.commit, 1010);
    expect(job.status).toBe("committing");
    job.commit(B, b.commit, 1020);
    expect(job.status).toBe("revealing");
    expect(job.snapshot().revealDeadline).toBe(1070);
    job.reveal(A, a.reveal, 1030);
    job.reveal(B, b.reveal, 1040);
    expect(job.status).toBe("verified");
    expect(job.outcome()).toEqual({ status: "verified", resultHash: `0x${GOOD}`, agreed: [A, B], outliers: [], noShows: [] });
    expect(job.events.map((e) => e.type)).toEqual([
      "assigned",
      "assigned",
      "committed",
      "committed",
      "reveals_open",
      "revealed",
      "revealed",
      "closed",
    ]);
  });

  function mismatched() {
    const job = newJob();
    const a = node(A, GOOD);
    const b = node(B, BAD);
    job.commit(A, a.commit, 1001);
    job.commit(B, b.commit, 1002);
    job.reveal(A, a.reveal, 1003);
    job.reveal(B, b.reveal, 1004);
    return job;
  }

  it("mismatch: different hashes wait for a tiebreak node", () => {
    const job = mismatched();
    expect(job.status).toBe("needs_tiebreak");
    expect(job.outcome()).toBeUndefined();
    expect(job.events.at(-1)).toEqual({ type: "mismatch", at: 1004, hashes: [`0x${GOOD}`, `0x${BAD}`] });
  });

  it("tiebreak: the third node sides with A, B is flagged as the outlier", () => {
    const job = mismatched();
    refused(() => job.assignTiebreak(B, 1005), "duplicate_wallet");
    job.assignTiebreak(C, 1005);
    expect(job.status).toBe("committing");
    refused(() => job.commit(A, node(A, GOOD).commit, 1006), "not_assigned");
    const c = node(C, GOOD);
    job.commit(C, c.commit, 1010);
    expect(job.status).toBe("revealing");
    job.reveal(C, c.reveal, 1020);
    expect(job.outcome()).toEqual({
      status: "verified",
      resultHash: `0x${GOOD}`,
      agreed: [A, C],
      outliers: [B],
      noShows: [],
    });
  });

  it("tiebreak: the third node sides with B, A is flagged", () => {
    const job = mismatched();
    job.assignTiebreak(C, 1005);
    const c = node(C, BAD);
    job.commit(C, c.commit, 1010);
    job.reveal(C, c.reveal, 1020);
    expect(job.outcome()).toMatchObject({ status: "verified", resultHash: `0x${BAD}`, agreed: [B, C], outliers: [A] });
  });

  it("tiebreak: three different hashes, no majority, nobody paid or flagged", () => {
    const job = mismatched();
    job.assignTiebreak(C, 1005);
    const c = node(C, "cc".repeat(32));
    job.commit(C, c.commit, 1010);
    job.reveal(C, c.reveal, 1020);
    expect(job.outcome()).toEqual({ status: "no_majority", resultHash: undefined, agreed: [], outliers: [], noShows: [] });
  });

  it("tiebreak node no-show at commit gets replaced; at reveal it expires the job", () => {
    const job = mismatched();
    job.assignTiebreak(C, 1005);
    expect(job.advance(1105)).toBe("needs_replacement");
    job.replace(D, 1106);
    const d = node(D, GOOD);
    job.commit(D, d.commit, 1110);
    job.reveal(D, d.reveal, 1111);
    expect(job.outcome()).toMatchObject({ status: "verified", agreed: [A, D], outliers: [B], noShows: [C] });

    const job2 = mismatched();
    job2.assignTiebreak(C, 1005);
    job2.commit(C, node(C, GOOD).commit, 1010);
    expect(job2.advance(1060)).toBe("expired");
    expect(job2.outcome()?.noShows).toEqual([C]);
  });

  it("assignTiebreak is refused unless the pair mismatched", () => {
    refused(() => newJob().assignTiebreak(C, 1001), "no_tiebreak");
  });

  it("early reveal is rejected while the other node has not committed", () => {
    const job = newJob();
    const a = node(A, GOOD);
    job.commit(A, a.commit, 1001);
    refused(() => job.reveal(A, a.reveal, 1002), "early_reveal");
    expect(job.status).toBe("committing");
    expect(job.snapshot().slots[0]?.status).toBe("committed");
  });

  it("double commit is rejected and the first commitment stands", () => {
    const job = newJob();
    const a = node(A, GOOD);
    const a2 = node(A, BAD);
    job.commit(A, a.commit, 1001);
    refused(() => job.commit(A, a2.commit, 1002), "already_committed");
    expect(job.snapshot().slots[0]?.commit).toBe(a.commit);
  });

  it("a copied commitment is rejected", () => {
    const job = newJob();
    const a = node(A, GOOD);
    job.commit(A, a.commit, 1001);
    refused(() => job.commit(B, a.commit, 1002), "duplicate_commit");
  });

  it("a reveal that does not open the commitment is rejected; the right one still works", () => {
    const job = newJob();
    const a = node(A, GOOD);
    const b = node(B, GOOD);
    job.commit(A, a.commit, 1001);
    job.commit(B, b.commit, 1002);
    refused(() => job.reveal(A, { ...a.reveal, resultHash: BAD }, 1003), "bad_reveal");
    refused(() => job.reveal(A, b.reveal, 1003), "bad_reveal");
    job.reveal(A, a.reveal, 1004);
    refused(() => job.reveal(A, a.reveal, 1005), "already_revealed");
  });

  it("strangers can't commit or reveal", () => {
    const job = newJob();
    refused(() => job.commit(C, node(C, GOOD).commit, 1001), "not_assigned");
  });

  it("no-show at commit: the slot opens for a replacement, who commits blind", () => {
    const job = newJob();
    const a = node(A, GOOD);
    job.commit(A, a.commit, 1050);
    expect(job.advance(1100)).toBe("needs_replacement");
    refused(() => job.commit(B, node(B, GOOD).commit, 1101), "commit_closed");
    refused(() => job.reveal(A, a.reveal, 1101), "early_reveal");
    refused(() => job.replace(A, 1102), "duplicate_wallet");
    job.replace(C, 1102);
    expect(job.status).toBe("committing");
    expect(job.snapshot().commitDeadline).toBe(1202);
    const c = node(C, GOOD);
    job.commit(C, c.commit, 1150);
    job.reveal(A, a.reveal, 1160);
    job.reveal(C, c.reveal, 1170);
    expect(job.outcome()).toEqual({ status: "verified", resultHash: `0x${GOOD}`, agreed: [A, C], outliers: [], noShows: [B] });
  });

  it("no-show by both nodes: two replacements", () => {
    const job = newJob();
    expect(job.advance(1200)).toBe("needs_replacement");
    job.replace(C, 1201);
    expect(job.status).toBe("needs_replacement");
    job.replace(D, 1202);
    refused(() => job.replace(B, 1203), "no_open_slot");
    expect(job.status).toBe("committing");
    expect(job.usedWallets()).toEqual([A, B, C, D]);
  });

  it("no-show at reveal: the job expires and the late node is flagged", () => {
    const job = newJob();
    const a = node(A, GOOD);
    const b = node(B, GOOD);
    job.commit(A, a.commit, 1001);
    job.commit(B, b.commit, 1002);
    job.reveal(A, a.reveal, 1010);
    expect(job.advance(1052)).toBe("expired");
    expect(job.outcome()).toEqual({ status: "expired", resultHash: undefined, agreed: [], outliers: [], noShows: [B] });
    refused(() => job.reveal(B, b.reveal, 1053), "job_closed");
  });

  it("deadlines are applied before the call: a commit at the deadline is late", () => {
    const job = newJob();
    refused(() => job.commit(A, node(A, GOOD).commit, 1100), "commit_closed");
  });

  it("time can't go backwards", () => {
    const job = newJob();
    job.advance(1050);
    refused(() => job.advance(1049), "clock_backwards");
  });

  it("a job needs two different wallets", () => {
    expect(() => new MatchJob({ jobId, nodes: [A, A.toUpperCase().replace("0X", "0x")], start: 0, commitWindow: 1, revealWindow: 1 })).toThrow(MatchError);
  });
});

describe("public snapshot", () => {
  it("hides revealed hashes from a tiebreak node until the job closes", () => {
    const job = newJob();
    const a = node(A, GOOD);
    const b = node(B, BAD);
    job.commit(A, a.commit, 1001);
    job.commit(B, b.commit, 1002);
    job.reveal(A, a.reveal, 1003);
    job.reveal(B, b.reveal, 1004);
    job.assignTiebreak(C, 1005);
    const pub = job.publicSnapshot();
    expect(pub.redacted).toBe(true);
    const text = JSON.stringify(pub);
    expect(text).not.toContain(GOOD);
    expect(text).not.toContain(BAD);
    expect(pub.slots.map((s) => s.resultHash)).toEqual([null, null, undefined]);
    expect(pub.slots[0]?.commit).toBe(a.commit); // commitments stay visible
    expect(pub.events.find((e) => e.type === "mismatch")).toMatchObject({ hashes: [null, null] });
    // the private snapshot still has them
    expect(JSON.stringify(job.snapshot())).toContain(GOOD);

    const c = node(C, GOOD);
    job.commit(C, c.commit, 1010);
    job.reveal(C, c.reveal, 1020);
    const done = job.publicSnapshot();
    expect(done.redacted).toBe(false);
    expect(done.slots.map((s) => s.resultHash)).toEqual([`0x${GOOD}`, `0x${BAD}`, `0x${GOOD}`]);
  });
});
