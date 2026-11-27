import type { Address, Hex } from "viem";
import { verifyReveal } from "./commit";
import { InputError, toAddress, toBytes32, toResultHash32 } from "./hex";

/** Why a call on a job was refused. Stable codes, safe to switch on. */
export type MatchErrorCode =
  | "not_assigned"
  | "already_committed"
  | "duplicate_commit"
  | "commit_closed"
  | "early_reveal"
  | "not_committed"
  | "already_revealed"
  | "bad_reveal"
  | "reveal_closed"
  | "no_open_slot"
  | "no_tiebreak"
  | "duplicate_wallet"
  | "job_closed"
  | "clock_backwards";

/** A refused call. The job's state is unchanged when this is thrown. */
export class MatchError extends Error {
  override name = "MatchError";
  constructor(
    readonly code: MatchErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export type SlotStatus = "assigned" | "committed" | "revealed" | "no_show";

export interface Slot {
  wallet: Address;
  /** 1 = the matching pair, 2 = the tiebreak node. */
  round: number;
  status: SlotStatus;
  commit?: Hex;
  committedAt?: number;
  resultHash?: Hex;
  revealedAt?: number;
  /** Set when this slot was opened to replace a node that did not commit in time. */
  replaces?: Address;
}

export type JobStatus =
  /** Assigned nodes are committing. */
  | "committing"
  /** Every active node has committed; reveals are open. */
  | "revealing"
  /** A node missed the commit deadline. Nothing was revealed yet, so a replacement can take its slot. */
  | "needs_replacement"
  /** Terminal: both reveals carry the same result hash. */
  | "verified"
  /** The pair revealed different hashes. A third node must be assigned (`assignTiebreak`). */
  | "needs_tiebreak"
  /** Terminal: after the tiebreak all three hashes differ. Nobody is paid and nobody is flagged. */
  | "no_majority"
  /** Terminal: a node missed the reveal deadline after reveals had started. */
  | "expired";

export type JobEvent =
  | { type: "assigned"; at: number; wallet: Address; round: number; replaces?: Address }
  | { type: "committed"; at: number; wallet: Address; commit: Hex }
  | { type: "reveals_open"; at: number; deadline: number }
  | { type: "revealed"; at: number; wallet: Address; resultHash: Hex }
  | { type: "no_show"; at: number; wallet: Address; phase: "commit" | "reveal" }
  | { type: "mismatch"; at: number; hashes: Hex[] }
  | { type: "closed"; at: number; status: JobStatus };

export interface JobOutcome {
  status: "verified" | "no_majority" | "expired";
  /** The agreed result hash (verified only). */
  resultHash?: Hex;
  /** Wallets whose revealed result is the agreed one (verified only). These are the nodes the pool pays. */
  agreed: Address[];
  /** Wallets whose revealed result lost the 2-of-3 majority after a tiebreak. */
  outliers: Address[];
  /** Wallets that missed a deadline in this job. */
  noShows: Address[];
}

export interface MatchJobConfig {
  /** bytes32 job id. Every commitment for this job must use it. */
  jobId: string;
  /** The two assigned wallets. Must differ. */
  nodes: readonly [string, string];
  /** When commits open (unix seconds, or any monotonic clock the caller uses consistently). */
  start: number;
  /** How long nodes have to commit, from `start` or from a replacement's assignment. */
  commitWindow: number;
  /** How long nodes have to reveal, from the moment the last commitment arrived. */
  revealWindow: number;
}

export interface JobSnapshot {
  jobId: Hex;
  status: JobStatus;
  round: number;
  commitDeadline: number;
  revealDeadline?: number;
  slots: Slot[];
  outcome?: JobOutcome;
}

/** A slot as shown publicly: `resultHash` is null while the job is open. */
export type PublicSlot = Omit<Slot, "resultHash"> & { resultHash?: Hex | null };

/** An event as shown publicly: revealed hashes are null while the job is open. */
export type PublicJobEvent =
  | Exclude<JobEvent, { type: "revealed" } | { type: "mismatch" }>
  | { type: "revealed"; at: number; wallet: Address; resultHash: Hex | null }
  | { type: "mismatch"; at: number; hashes: (Hex | null)[] };

export interface PublicJobSnapshot extends Omit<JobSnapshot, "slots"> {
  slots: PublicSlot[];
  events: PublicJobEvent[];
  /** True while the job is open and hashes are hidden. */
  redacted: boolean;
}

const TERMINAL: ReadonlySet<JobStatus> = new Set(["verified", "no_majority", "expired"]);

const num = (x: number, name: string): number => {
  if (typeof x !== "number" || !Number.isFinite(x)) throw new InputError(`${name} must be a finite number`);
  return x;
};

/**
 * The commit-reveal state machine for one job (SPEC.md "Job state machine").
 *
 * Every method takes `now` explicitly, so the machine is deterministic and
 * can be replayed from its event log. Deadlines are applied at the start of
 * every call. A refused call throws `MatchError` and leaves the state as it was.
 */
export class MatchJob {
  readonly jobId: Hex;
  private readonly commitWindow: number;
  private readonly revealWindow: number;
  private readonly slotList: Slot[] = [];
  private readonly log: JobEvent[] = [];
  private st: JobStatus = "committing";
  private roundNo = 1;
  private commitDeadline: number;
  private revealDeadline: number | undefined;
  private clock: number;
  private result: JobOutcome | undefined;

  constructor(cfg: MatchJobConfig) {
    this.jobId = toBytes32(cfg.jobId, "jobId");
    this.commitWindow = num(cfg.commitWindow, "commitWindow");
    this.revealWindow = num(cfg.revealWindow, "revealWindow");
    if (this.commitWindow <= 0 || this.revealWindow <= 0) throw new InputError("windows must be positive");
    const start = num(cfg.start, "start");
    if (!Array.isArray(cfg.nodes) || cfg.nodes.length !== 2) throw new InputError("a job needs exactly two nodes");
    const a = toAddress(cfg.nodes[0], "nodes[0]");
    const b = toAddress(cfg.nodes[1], "nodes[1]");
    if (a.toLowerCase() === b.toLowerCase()) {
      throw new MatchError("duplicate_wallet", "the two nodes on a job must be different wallets");
    }
    this.clock = start;
    this.commitDeadline = start + this.commitWindow;
    for (const w of [a, b]) {
      this.slotList.push({ wallet: w, round: 1, status: "assigned" });
      this.log.push({ type: "assigned", at: start, wallet: w, round: 1 });
    }
  }

  /** Current status after applying deadlines up to `now`. */
  advance(now: number): JobStatus {
    this.tick(now);
    return this.st;
  }

  get status(): JobStatus {
    return this.st;
  }

  get events(): readonly JobEvent[] {
    return this.log;
  }

  /** Terminal outcome, or undefined while the job is open. */
  outcome(): JobOutcome | undefined {
    return (
      this.result && {
        ...this.result,
        agreed: [...this.result.agreed],
        outliers: [...this.result.outliers],
        noShows: [...this.result.noShows],
      }
    );
  }

  /** Every wallet that has held a slot on this job (a replacement or tiebreak node must not be one of them). */
  usedWallets(): Address[] {
    return this.slotList.map((s) => s.wallet);
  }

  /** A full copy of the state, including revealed result hashes. */
  snapshot(): JobSnapshot {
    return {
      jobId: this.jobId,
      status: this.st,
      round: this.roundNo,
      commitDeadline: this.commitDeadline,
      revealDeadline: this.revealDeadline,
      slots: this.slotList.map((s) => ({ ...s })),
      outcome: this.outcome(),
    };
  }

  /**
   * The state that is safe to show anyone while the job is open: the same as
   * `snapshot()` plus the event log, but every revealed result hash is
   * replaced by `null` until the job is closed. Commitments stay visible
   * (they hide the result). Serve this to nodes, not `snapshot()`: in a
   * tiebreak the third node must not see the pair's hashes before it
   * commits. Once the job is closed, nothing is hidden.
   */
  publicSnapshot(): PublicJobSnapshot {
    const snap = this.snapshot();
    const redacted = !TERMINAL.has(this.st);
    const hide = <T>(v: T): T | null => (redacted ? null : v);
    return {
      ...snap,
      redacted,
      slots: snap.slots.map((sl) => (sl.resultHash ? { ...sl, resultHash: hide(sl.resultHash) } : { ...sl })),
      events: this.log.map((e): PublicJobEvent => {
        if (e.type === "revealed") return { ...e, resultHash: hide(e.resultHash) };
        if (e.type === "mismatch") return { ...e, hashes: e.hashes.map((h) => hide(h)) };
        return { ...e };
      }),
    };
  }

  /** Record a node's commitment. Commitments are opaque until revealed. */
  commit(wallet: string, commit: string, now: number): void {
    this.tick(now);
    const w = toAddress(wallet);
    const c = toBytes32(commit, "commit");
    this.open();
    const slot = this.findSlot(w);
    if (slot.status === "committed" || slot.status === "revealed") {
      throw new MatchError("already_committed", `${w} has already committed on this job`);
    }
    if (slot.status === "no_show" || (this.st !== "committing" && this.st !== "needs_replacement")) {
      throw new MatchError("commit_closed", `commits are closed for ${w}`);
    }
    if (this.active().some((s) => s.commit === c)) {
      throw new MatchError("duplicate_commit", "this commitment was already submitted by another node");
    }
    slot.status = "committed";
    slot.commit = c;
    slot.committedAt = now;
    this.log.push({ type: "committed", at: now, wallet: w, commit: c });
    this.maybeOpenReveals(now);
  }

  /** Reveal a result. Refused until every active node has committed, and refused if it does not open the commitment. */
  reveal(wallet: string, data: { resultHash: string; salt: string }, now: number): void {
    this.tick(now);
    const w = toAddress(wallet);
    const resultHash = toResultHash32(data.resultHash);
    const salt = toBytes32(data.salt, "salt");
    this.open();
    const slot = this.findSlot(w);
    if (slot.status === "assigned" || slot.status === "no_show") {
      throw new MatchError("not_committed", `${w} has not committed on this job`);
    }
    if (slot.status === "revealed") throw new MatchError("already_revealed", `${w} has already revealed`);
    if (this.st !== "revealing") {
      throw new MatchError(
        "early_reveal",
        "reveals open only after every assigned node has committed: revealing now would show the answer",
      );
    }
    if (!verifyReveal(slot.commit as Hex, { jobId: this.jobId, resultHash, wallet: w, salt })) {
      throw new MatchError("bad_reveal", `the reveal from ${w} does not open its commitment`);
    }
    slot.status = "revealed";
    slot.resultHash = resultHash;
    slot.revealedAt = now;
    this.log.push({ type: "revealed", at: now, wallet: w, resultHash });
    this.maybeResolve(now);
  }

  /**
   * Give a no-show's slot to another wallet. Allowed only in
   * `needs_replacement`, which happens before anything is revealed, so the
   * replacement commits blind like everyone else. Opens a fresh commit window.
   */
  replace(wallet: string, now: number): void {
    this.tick(now);
    const w = toAddress(wallet);
    this.open();
    if (this.st !== "needs_replacement") throw new MatchError("no_open_slot", "no slot is waiting for a replacement");
    if (this.slotList.some((s) => s.wallet.toLowerCase() === w.toLowerCase())) {
      throw new MatchError("duplicate_wallet", `${w} already held a slot on this job`);
    }
    const gone = this.slotList.find((s) => s.round === this.roundNo && s.status === "no_show" && !this.isReplaced(s));
    if (!gone) throw new MatchError("no_open_slot", "no slot is waiting for a replacement");
    this.slotList.push({ wallet: w, round: this.roundNo, status: "assigned", replaces: gone.wallet });
    this.log.push({ type: "assigned", at: now, wallet: w, round: this.roundNo, replaces: gone.wallet });
    if (!this.slotList.some((s) => s.round === this.roundNo && s.status === "no_show" && !this.isReplaced(s))) {
      this.st = "committing";
      this.commitDeadline = now + this.commitWindow;
    }
  }

  /**
   * After a mismatch, assign the third node. It commits and reveals in its
   * own round with a fresh commit window. Its result decides by 2-of-3
   * majority; the node in the minority is flagged as the outlier.
   *
   * The pair's revealed hashes must not reach the third node before it
   * commits, or it could copy one. See SPEC.md "Third-node tiebreak".
   */
  assignTiebreak(wallet: string, now: number): void {
    this.tick(now);
    const w = toAddress(wallet);
    this.open();
    if (this.st !== "needs_tiebreak") throw new MatchError("no_tiebreak", "the job is not waiting for a tiebreak");
    if (this.slotList.some((s) => s.wallet.toLowerCase() === w.toLowerCase())) {
      throw new MatchError("duplicate_wallet", `${w} already held a slot on this job`);
    }
    this.roundNo = 2;
    this.slotList.push({ wallet: w, round: 2, status: "assigned" });
    this.log.push({ type: "assigned", at: now, wallet: w, round: 2 });
    this.st = "committing";
    this.commitDeadline = now + this.commitWindow;
    this.revealDeadline = undefined;
  }

  // ---- internals ----

  private tick(now: number): void {
    num(now, "now");
    if (now < this.clock) throw new MatchError("clock_backwards", `time went backwards: ${now} < ${this.clock}`);
    this.clock = now;
    if (TERMINAL.has(this.st)) return;
    if (this.st === "committing" && now >= this.commitDeadline) {
      const late = this.active().filter((s) => s.status === "assigned");
      for (const s of late) {
        s.status = "no_show";
        this.log.push({ type: "no_show", at: this.commitDeadline, wallet: s.wallet, phase: "commit" });
      }
      if (late.length > 0) this.st = "needs_replacement";
    }
    if (this.st === "revealing" && this.revealDeadline !== undefined && now >= this.revealDeadline) {
      const late = this.active().filter((s) => s.status === "committed");
      for (const s of late) {
        s.status = "no_show";
        this.log.push({ type: "no_show", at: this.revealDeadline, wallet: s.wallet, phase: "reveal" });
      }
      // Reveals have started, so at least one answer may be public: the round cannot continue blind.
      if (late.length > 0) this.close("expired", this.revealDeadline);
    }
  }

  private open(): void {
    if (TERMINAL.has(this.st)) throw new MatchError("job_closed", `the job is closed (${this.st})`);
  }

  private isReplaced(s: Slot): boolean {
    return this.slotList.some((x) => x.replaces?.toLowerCase() === s.wallet.toLowerCase());
  }

  /** Slots of the current round that are still in play. */
  private active(): Slot[] {
    return this.slotList.filter((s) => s.round === this.roundNo && s.status !== "no_show");
  }

  private findSlot(w: Address): Slot {
    const mine = this.slotList.filter((s) => s.wallet.toLowerCase() === w.toLowerCase());
    const slot = mine[mine.length - 1];
    if (!slot) throw new MatchError("not_assigned", `${w} is not assigned to this job`);
    if (slot.round !== this.roundNo) throw new MatchError("not_assigned", `${w} is not assigned to the current round`);
    return slot;
  }

  private maybeOpenReveals(now: number): void {
    if (this.st !== "committing") return;
    const act = this.active();
    if (act.length > 0 && act.every((s) => s.status === "committed")) {
      this.st = "revealing";
      this.revealDeadline = now + this.revealWindow;
      this.log.push({ type: "reveals_open", at: now, deadline: this.revealDeadline });
    }
  }

  private maybeResolve(now: number): void {
    const act = this.active();
    if (!act.every((s) => s.status === "revealed")) return;
    if (this.roundNo === 1) {
      const [a, b] = act as [Slot, Slot];
      if (a.resultHash === b.resultHash) {
        this.close("verified", now, a.resultHash, [a.wallet, b.wallet]);
      } else {
        this.st = "needs_tiebreak";
        this.log.push({ type: "mismatch", at: now, hashes: [a.resultHash as Hex, b.resultHash as Hex] });
      }
      return;
    }
    // Tiebreak: the third node's hash against the pair's.
    const pair = this.slotList.filter((s) => s.round === 1 && s.status === "revealed");
    const third = act[0] as Slot;
    const agree = pair.filter((s) => s.resultHash === third.resultHash);
    if (agree.length === 1) {
      const outliers = pair.filter((s) => s.resultHash !== third.resultHash).map((s) => s.wallet);
      this.close("verified", now, third.resultHash, [(agree[0] as Slot).wallet, third.wallet], outliers);
    } else {
      this.close("no_majority", now);
    }
  }

  private close(
    status: JobOutcome["status"],
    at: number,
    resultHash?: Hex,
    agreed: Address[] = [],
    outliers: Address[] = [],
  ): void {
    this.st = status;
    this.result = {
      status,
      resultHash,
      agreed,
      outliers,
      noShows: this.slotList.filter((s) => s.status === "no_show").map((s) => s.wallet),
    };
    this.log.push({ type: "closed", at, status });
  }
}
