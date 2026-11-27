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
    expect(job.outcome()).toEqual({ status: "verified", resultHash: `0x${GOOD}`, agreed: [A, B], noShows: [] });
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

  it("mismatch: different hashes close the job as a mismatch, nobody agreed", () => {
    const job = newJob();
    const a = node(A, GOOD);
    const b = node(B, BAD);
    job.commit(A, a.commit, 1001);
    job.commit(B, b.commit, 1002);
    job.reveal(A, a.reveal, 1003);
    job.reveal(B, b.reveal, 1004);
    expect(job.status).toBe("mismatch");
    expect(job.outcome()?.agreed).toEqual([]);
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
    expect(job.outcome()).toEqual({ status: "verified", resultHash: `0x${GOOD}`, agreed: [A, C], noShows: [B] });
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
    expect(job.outcome()).toEqual({ status: "expired", resultHash: undefined, agreed: [], noShows: [B] });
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
