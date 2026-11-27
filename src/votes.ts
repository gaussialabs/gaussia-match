import { type Address, encodeAbiParameters, type Hex, keccak256, parseAbiParameters, toBytes } from "viem";
import { InputError, randomBytes32, toAddress, toBytes32 } from "./hex";

/** The three answers on the review page (whitepaper: "transit, not a transit, or unsure"). */
export const VOTE_CHOICES = ["transit", "not_transit", "unsure"] as const;
export type VoteChoice = (typeof VOTE_CHOICES)[number];

/** On-chain code of each choice. 0 is unused so an empty value is never a valid vote. */
export const VOTE_CODE: Readonly<Record<VoteChoice, number>> = { transit: 1, not_transit: 2, unsure: 3 };

/** Domain tag so a vote commitment can never be confused with a result commitment. */
export const VOTE_DOMAIN: Hex = keccak256(toBytes("gaussia.vote.v0"));

/** vote commit = keccak256(abi.encode(VOTE_DOMAIN, signalId, uint8 choice, voter, salt)). */
export const VOTE_ABI = parseAbiParameters("bytes32 domain, bytes32 signalId, uint8 choice, address voter, bytes32 salt");

export interface VoteInput {
  /** bytes32 id of the signal under review. */
  signalId: string;
  choice: VoteChoice;
  voter: string;
  /** 32 random bytes, secret until the reveal. */
  salt: string;
}

function choiceCode(c: VoteChoice): number {
  const code = VOTE_CODE[c];
  if (code === undefined) throw new InputError(`choice must be one of ${VOTE_CHOICES.join(", ")}`);
  return code;
}

export function voteCommitHash(v: VoteInput): Hex {
  return keccak256(
    encodeAbiParameters(VOTE_ABI, [
      VOTE_DOMAIN,
      toBytes32(v.signalId, "signalId"),
      choiceCode(v.choice),
      toAddress(v.voter, "voter"),
      toBytes32(v.salt, "salt"),
    ]),
  );
}

/** Build a vote commitment, generating a salt when none is given. */
export function makeVoteCommit(v: Omit<VoteInput, "salt"> & { salt?: string }): {
  signalId: Hex;
  choice: VoteChoice;
  voter: Address;
  salt: Hex;
  commit: Hex;
} {
  const salt = toBytes32(v.salt ?? randomBytes32(), "salt");
  const out = { signalId: toBytes32(v.signalId, "signalId"), choice: v.choice, voter: toAddress(v.voter, "voter"), salt };
  return { ...out, commit: voteCommitHash(out) };
}

export function verifyVoteReveal(commit: string, v: VoteInput): boolean {
  return toBytes32(commit, "commit") === voteCommitHash(v);
}

export type VoteErrorCode =
  | "not_eligible"
  | "already_committed"
  | "commit_closed"
  | "early_reveal"
  | "not_committed"
  | "already_revealed"
  | "bad_reveal"
  | "reveal_closed"
  | "not_closed"
  | "clock_backwards";

export class VoteError extends Error {
  override name = "VoteError";
  constructor(
    readonly code: VoteErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface VoteRoundConfig {
  signalId: string;
  /** Commits are accepted while now < commitDeadline. */
  commitDeadline: number;
  /** Reveals are accepted while commitDeadline <= now < revealDeadline. */
  revealDeadline: number;
  /** Optional allow-list of voters. Omit for an open round. */
  eligible?: readonly string[];
}

export interface TallyOptions {
  /** Matching votes a side needs to win. Required: Gaussia has not fixed this number yet. */
  threshold: number;
}

export interface Tally {
  signalId: Hex;
  counts: Record<VoteChoice, number>;
  /** Committed but never revealed. Not counted for any side. */
  unrevealed: number;
  threshold: number;
  /**
   * passed: transit >= threshold and transit > not_transit.
   * rejected: not_transit >= threshold and not_transit > transit.
   * undecided: anything else.
   */
  decision: "passed" | "rejected" | "undecided";
  voters: { voter: Address; choice: VoteChoice | null }[];
}

interface Ballot {
  voter: Address;
  commit: Hex;
  choice?: VoteChoice;
}

/**
 * Sealed votes for one signal (SPEC.md "Sealed votes"). Commit phase, then a
 * reveal phase that opens only when commits close, so nobody can see a vote
 * before casting theirs. Tally after reveals close.
 */
export class VoteRound {
  readonly signalId: Hex;
  private readonly commitDeadline: number;
  private readonly revealDeadline: number;
  private readonly eligible: Set<string> | undefined;
  private readonly ballots = new Map<string, Ballot>();
  private clock = Number.NEGATIVE_INFINITY;

  constructor(cfg: VoteRoundConfig) {
    this.signalId = toBytes32(cfg.signalId, "signalId");
    if (!Number.isFinite(cfg.commitDeadline) || !Number.isFinite(cfg.revealDeadline)) {
      throw new InputError("deadlines must be finite numbers");
    }
    if (cfg.revealDeadline <= cfg.commitDeadline) throw new InputError("revealDeadline must be after commitDeadline");
    this.commitDeadline = cfg.commitDeadline;
    this.revealDeadline = cfg.revealDeadline;
    this.eligible = cfg.eligible && new Set(cfg.eligible.map((w, i) => toAddress(w, `eligible[${i}]`).toLowerCase()));
  }

  phase(now: number): "commit" | "reveal" | "closed" {
    return now < this.commitDeadline ? "commit" : now < this.revealDeadline ? "reveal" : "closed";
  }

  commit(voter: string, commit: string, now: number): void {
    this.tick(now);
    const v = toAddress(voter, "voter");
    const c = toBytes32(commit, "commit");
    const key = v.toLowerCase();
    if (this.eligible && !this.eligible.has(key)) throw new VoteError("not_eligible", `${v} may not vote on this signal`);
    if (this.phase(now) !== "commit") throw new VoteError("commit_closed", "commits are closed");
    if (this.ballots.has(key)) throw new VoteError("already_committed", `${v} has already committed`);
    this.ballots.set(key, { voter: v, commit: c });
  }

  reveal(voter: string, data: { choice: VoteChoice; salt: string }, now: number): void {
    this.tick(now);
    const v = toAddress(voter, "voter");
    const b = this.ballots.get(v.toLowerCase());
    if (!b) throw new VoteError("not_committed", `${v} has no commitment`);
    const ph = this.phase(now);
    if (ph === "commit") throw new VoteError("early_reveal", "votes stay sealed until commits close");
    if (ph === "closed") throw new VoteError("reveal_closed", "reveals are closed");
    if (b.choice) throw new VoteError("already_revealed", `${v} has already revealed`);
    if (!verifyVoteReveal(b.commit, { signalId: this.signalId, choice: data.choice, voter: v, salt: data.salt })) {
      throw new VoteError("bad_reveal", `the reveal from ${v} does not open its commitment`);
    }
    b.choice = data.choice;
  }

  /** Count the revealed votes. Only after reveals close, so the result can't change. */
  tally(opts: TallyOptions, now: number): Tally {
    this.tick(now);
    if (!Number.isInteger(opts.threshold) || opts.threshold < 1) {
      throw new InputError("threshold must be a positive integer");
    }
    if (this.phase(now) !== "closed") throw new VoteError("not_closed", "tally only after reveals close");
    const counts: Record<VoteChoice, number> = { transit: 0, not_transit: 0, unsure: 0 };
    let unrevealed = 0;
    const voters: Tally["voters"] = [];
    for (const b of this.ballots.values()) {
      if (b.choice) counts[b.choice]++;
      else unrevealed++;
      voters.push({ voter: b.voter, choice: b.choice ?? null });
    }
    const t = opts.threshold;
    const decision =
      counts.transit >= t && counts.transit > counts.not_transit
        ? "passed"
        : counts.not_transit >= t && counts.not_transit > counts.transit
          ? "rejected"
          : "undecided";
    return { signalId: this.signalId, counts, unrevealed, threshold: t, decision, voters };
  }

  private tick(now: number): void {
    if (typeof now !== "number" || !Number.isFinite(now)) throw new InputError("now must be a finite number");
    if (now < this.clock) throw new VoteError("clock_backwards", `time went backwards: ${now} < ${this.clock}`);
    this.clock = now;
  }
}
