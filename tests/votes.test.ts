import { encodeAbiParameters, keccak256, toBytes } from "viem";
import { describe, expect, it } from "vitest";
import { commitHash } from "../src/commit";
import { idFromLabel } from "../src/hex";
import {
  makeVoteCommit,
  VOTE_DOMAIN,
  type VoteChoice,
  VoteError,
  type VoteErrorCode,
  VoteRound,
  verifyVoteReveal,
  voteCommitHash,
} from "../src/votes";
import { A, B, C, D, E, run, word } from "./helpers";

const signalId = idFromLabel("signal/tic-1000001/p3.286");
const SALT = `0x${"77".repeat(32)}` as const;

function refused(fn: () => unknown, code: VoteErrorCode): void {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(VoteError);
    expect((e as VoteError).code).toBe(code);
    return;
  }
  throw new Error(`expected VoteError ${code}`);
}

describe("vote commitments", () => {
  it("encodes (domain, signalId, uint8 choice, voter, salt) as five words", () => {
    expect(VOTE_DOMAIN).toBe(keccak256(toBytes("gaussia.vote.v0")));
    const manual = `0x${word(VOTE_DOMAIN)}${word(signalId)}${word("01")}${word(A)}${word(SALT)}` as const;
    expect(voteCommitHash({ signalId, choice: "transit", voter: A, salt: SALT })).toBe(keccak256(manual));
    expect(manual).toBe(
      encodeAbiParameters(
        [{ type: "bytes32" }, { type: "bytes32" }, { type: "uint8" }, { type: "address" }, { type: "bytes32" }],
        [VOTE_DOMAIN, signalId, 1, A, SALT],
      ),
    );
  });

  it("each choice gives a different commitment, and none equals a result commitment", () => {
    const hs = (["transit", "not_transit", "unsure"] as VoteChoice[]).map((choice) =>
      voteCommitHash({ signalId, choice, voter: A, salt: SALT }),
    );
    expect(new Set(hs).size).toBe(3);
    expect(hs).not.toContain(commitHash({ jobId: signalId, resultHash: word("01"), wallet: A, salt: SALT }));
  });

  it("verifyVoteReveal rejects a changed choice or voter", () => {
    const v = makeVoteCommit({ signalId, choice: "transit", voter: A });
    expect(verifyVoteReveal(v.commit, { signalId, choice: "transit", voter: A, salt: v.salt })).toBe(true);
    expect(verifyVoteReveal(v.commit, { signalId, choice: "unsure", voter: A, salt: v.salt })).toBe(false);
    expect(verifyVoteReveal(v.commit, { signalId, choice: "transit", voter: B, salt: v.salt })).toBe(false);
    expect(() => voteCommitHash({ signalId, choice: "maybe" as VoteChoice, voter: A, salt: SALT })).toThrow(/choice/);
  });
});

describe("vote round", () => {
  const round = (eligible?: string[]) => new VoteRound({ signalId, commitDeadline: 100, revealDeadline: 200, eligible });

  function cast(r: VoteRound, voter: string, choice: VoteChoice, at = 10) {
    const v = makeVoteCommit({ signalId, choice, voter });
    r.commit(voter, v.commit, at);
    return v;
  }

  it("commit, reveal after commits close, tally with a threshold", () => {
    const r = round();
    const votes = [cast(r, A, "transit"), cast(r, B, "transit"), cast(r, C, "transit"), cast(r, D, "not_transit"), cast(r, E, "unsure")];
    refused(() => r.reveal(A, { choice: "transit", salt: votes[0]?.salt as string }, 50), "early_reveal");
    for (const v of votes.slice(0, 4)) r.reveal(v.voter, { choice: v.choice, salt: v.salt }, 150);
    refused(() => r.tally({ threshold: 3 }, 199), "not_closed");
    const t = r.tally({ threshold: 3 }, 200);
    expect(t.counts).toEqual({ transit: 3, not_transit: 1, unsure: 0 });
    expect(t.unrevealed).toBe(1);
    expect(t.decision).toBe("passed");
    expect(r.tally({ threshold: 4 }, 201).decision).toBe("undecided");
  });

  it("not_transit majority over the threshold rejects; a tie is undecided", () => {
    const r = round();
    const vs = [cast(r, A, "not_transit"), cast(r, B, "not_transit"), cast(r, C, "transit")];
    for (const v of vs) r.reveal(v.voter, { choice: v.choice, salt: v.salt }, 150);
    expect(r.tally({ threshold: 2 }, 300).decision).toBe("rejected");

    const r2 = round();
    const ws = [cast(r2, A, "not_transit"), cast(r2, B, "transit")];
    for (const v of ws) r2.reveal(v.voter, { choice: v.choice, salt: v.salt }, 150);
    expect(r2.tally({ threshold: 1 }, 300).decision).toBe("undecided");
  });

  it("rejects double commits, late commits, bad and late reveals", () => {
    const r = round();
    const v = cast(r, A, "transit");
    refused(() => r.commit(A, v.commit, 11), "already_committed");
    refused(() => r.commit(B, v.commit, 100), "commit_closed");
    refused(() => r.reveal(A, { choice: "not_transit", salt: v.salt }, 120), "bad_reveal");
    refused(() => r.reveal(B, { choice: "transit", salt: v.salt }, 120), "not_committed");
    r.reveal(A, { choice: "transit", salt: v.salt }, 121);
    refused(() => r.reveal(A, { choice: "transit", salt: v.salt }, 122), "already_revealed");
    const r2 = round();
    const w = cast(r2, A, "transit");
    refused(() => r2.reveal(A, { choice: "transit", salt: w.salt }, 200), "reveal_closed");
  });

  it("an allow-list keeps others out", () => {
    const r = round([A]);
    refused(() => cast(r, B, "transit"), "not_eligible");
    cast(r, A, "transit");
  });

  it("threshold is required and must be positive", () => {
    expect(() => round().tally({ threshold: 0 }, 300)).toThrow(/threshold/);
  });
});

describe("cli vote", () => {
  it("commits and checks a reveal", async () => {
    const c = JSON.parse((await run("vote", "--signal", signalId, "--choice", "transit", "--wallet", A, "--salt", SALT, "--json")).stdout);
    expect(c.commit).toBe(voteCommitHash({ signalId, choice: "transit", voter: A, salt: SALT }));
    const base = ["vote", "--signal", signalId, "--wallet", A, "--salt", SALT, "--commit", c.commit];
    expect((await run(...base, "--choice", "transit")).code).toBe(0);
    expect((await run(...base, "--choice", "unsure")).code).toBe(1);
    expect((await run("vote", "--signal", signalId, "--wallet", A, "--choice", "yes")).code).toBe(2);
  });
});
