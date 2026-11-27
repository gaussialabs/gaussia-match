import { InputError } from "./hex";

/** One transit signal, decoded. Units as in SPEC.md "Sealed candidates": days, BTJD days, ppm. */
export interface Signal {
  tic: number;
  period: number;
  epoch: number;
  depth: number;
}

/**
 * Tolerances for the advisory compare. All required: Gaussia has not fixed
 * any values, so the caller states them.
 */
export interface Tolerances {
  /** Max |period A - period B|, days. */
  period: number;
  /** Max epoch difference after folding to the nearest transit, days. */
  epoch: number;
  /** Max |depth A - depth B| / max(depth A, depth B), as a fraction (0.05 = 5%). */
  depthRel: number;
}

export interface SignalDelta {
  period: number;
  /** Epoch difference after removing whole periods. */
  epoch: number;
  /** Whole periods between the two epochs. */
  cycles: number;
  depthRel: number;
}

export interface SignalCompare {
  match: boolean;
  delta: SignalDelta;
  /** Which tolerances failed. Empty when match is true. */
  failed: ("tic" | "period" | "epoch" | "depth")[];
}

export interface CompareReport {
  /** Always true: this compare never decides a job. Only equal result hashes do. */
  advisory: true;
  tolerances: Tolerances;
  /** Pairs of indexes into a and b that agree within tolerance. */
  matched: { a: number; b: number; delta: SignalDelta }[];
  onlyA: number[];
  onlyB: number[];
  /** Every signal on each side has a partner. */
  agree: boolean;
}

function checkTol(t: Tolerances): Tolerances {
  for (const k of ["period", "epoch", "depthRel"] as const) {
    const v = t?.[k];
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0) {
      throw new InputError(`tolerance ${k} is required and must be a non-negative number`);
    }
  }
  return { period: t.period, epoch: t.epoch, depthRel: t.depthRel };
}

function checkSignal(s: Signal, name: string): Signal {
  for (const k of ["tic", "period", "epoch", "depth"] as const) {
    if (typeof s?.[k] !== "number" || !Number.isFinite(s[k])) throw new InputError(`${name}.${k} must be a number`);
  }
  if (s.period <= 0) throw new InputError(`${name}.period must be positive`);
  return s;
}

/** Compare two signals within tolerances. Advisory. */
export function compareSignal(a: Signal, b: Signal, tol: Tolerances): SignalCompare {
  const t = checkTol(tol);
  checkSignal(a, "a");
  checkSignal(b, "b");
  const dPeriod = Math.abs(a.period - b.period);
  const p = (a.period + b.period) / 2;
  const raw = b.epoch - a.epoch;
  const cycles = Math.round(raw / p);
  const dEpoch = Math.abs(raw - cycles * p);
  const maxDepth = Math.max(Math.abs(a.depth), Math.abs(b.depth));
  const dDepth = maxDepth === 0 ? 0 : Math.abs(a.depth - b.depth) / maxDepth;
  const failed: SignalCompare["failed"] = [];
  if (a.tic !== b.tic) failed.push("tic");
  if (dPeriod > t.period) failed.push("period");
  if (dEpoch > t.epoch) failed.push("epoch");
  if (dDepth > t.depthRel) failed.push("depth");
  return { match: failed.length === 0, delta: { period: dPeriod, epoch: dEpoch, cycles, depthRel: dDepth }, failed };
}

/**
 * Pair up two signal lists within tolerances (SPEC.md "Tolerance compare").
 * Greedy: each signal in `a`, in order, takes the closest unused matching
 * signal in `b`. Advisory only: a job is verified by equal result hashes, never by this.
 */
export function compareSignals(a: readonly Signal[], b: readonly Signal[], tol: Tolerances): CompareReport {
  const t = checkTol(tol);
  a.forEach((s, i) => {
    checkSignal(s, `a[${i}]`);
  });
  b.forEach((s, i) => {
    checkSignal(s, `b[${i}]`);
  });
  const used = new Set<number>();
  const matched: CompareReport["matched"] = [];
  const onlyA: number[] = [];
  a.forEach((sa, i) => {
    let best: { j: number; cost: number; delta: SignalDelta } | undefined;
    b.forEach((sb, j) => {
      if (used.has(j)) return;
      const c = compareSignal(sa, sb, t);
      if (!c.match) return;
      const n = (x: number, tolx: number) => (tolx === 0 ? 0 : x / tolx);
      const cost = n(c.delta.period, t.period) + n(c.delta.epoch, t.epoch) + n(c.delta.depthRel, t.depthRel);
      if (!best || cost < best.cost) best = { j, cost, delta: c.delta };
    });
    if (best) {
      used.add(best.j);
      matched.push({ a: i, b: best.j, delta: best.delta });
    } else onlyA.push(i);
  });
  const onlyB = b.map((_, j) => j).filter((j) => !used.has(j));
  return { advisory: true, tolerances: t, matched, onlyA, onlyB, agree: onlyA.length === 0 && onlyB.length === 0 };
}

/**
 * Pull signals out of a decoded result. Accepted shapes, since the node's
 * result format is not published yet:
 * - an array of signals `[{ tic, period, epoch, depth }]`;
 * - `{ signals: [...] }` with a `tic` on each signal;
 * - `{ stars: [{ tic, signals: [{ period, epoch, depth }] }] }`.
 * Extra fields are ignored.
 */
export function extractSignals(result: unknown): Signal[] {
  const pick = (s: unknown, tic: unknown, name: string): Signal => {
    const o = (s ?? {}) as Record<string, unknown>;
    return checkSignal(
      { tic: (o.tic ?? tic) as number, period: o.period as number, epoch: o.epoch as number, depth: o.depth as number },
      name,
    );
  };
  if (Array.isArray(result)) return result.map((s, i) => pick(s, undefined, `[${i}]`));
  const r = result as Record<string, unknown> | null;
  if (r && Array.isArray(r.signals)) return r.signals.map((s, i) => pick(s, undefined, `signals[${i}]`));
  if (r && Array.isArray(r.stars)) {
    const out: Signal[] = [];
    r.stars.forEach((star, i) => {
      const st = (star ?? {}) as Record<string, unknown>;
      if (!Array.isArray(st.signals)) throw new InputError(`stars[${i}].signals must be an array`);
      st.signals.forEach((s, j) => {
        out.push(pick(s, st.tic, `stars[${i}].signals[${j}]`));
      });
    });
    return out;
  }
  throw new InputError("no signals found: expected an array, { signals: [...] } or { stars: [{ tic, signals }] }");
}
