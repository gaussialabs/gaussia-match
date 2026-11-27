import { type Address, encodeAbiParameters, type Hex, keccak256, parseAbiParameters } from "viem";
import { formatScaled, parseDecimalScaled, scaleHalfEven } from "./decimal";
import { InputError, toAddress, toBytes32 } from "./hex";

/** Fixed-point scale for period, epoch and depth: 9 decimal places (value * 10^9). */
export const CANDIDATE_DECIMALS = 9;

/** candidateHash = keccak256(abi.encode(uint64 tic, uint256 period, uint256 epoch, uint256 depth, address[] finders)). */
export const CANDIDATE_ABI = parseAbiParameters(
  "uint64 tic, uint256 period, uint256 epoch, uint256 depth, address[] finders",
);

const UINT64_MAX = (1n << 64n) - 1n;

export interface Candidate {
  /** TESS Input Catalog id of the star. Positive integer. */
  tic: number | bigint | string;
  /** Orbital period in days. */
  period: number | string;
  /** Mid-transit time in BTJD (BJD_TDB - 2457000), days. */
  epoch: number | string;
  /** Transit depth in ppm. */
  depth: number | string;
  /** Wallets credited with the find. Order does not matter; they are sorted before hashing. */
  finders: readonly string[];
}

export interface EncodedCandidate {
  tic: bigint;
  period: bigint;
  epoch: bigint;
  depth: bigint;
  /** Sorted ascending by address value, no duplicates. */
  finders: Address[];
}

function tic(v: number | bigint | string): bigint {
  let n: bigint;
  if (typeof v === "bigint") n = v;
  else if (typeof v === "number") {
    if (!Number.isSafeInteger(v)) throw new InputError("tic must be an integer");
    n = BigInt(v);
  } else if (typeof v === "string" && /^\d+$/.test(v.trim())) n = BigInt(v.trim());
  else throw new InputError(`tic must be a positive integer, got "${String(v)}"`);
  if (n <= 0n || n > UINT64_MAX) throw new InputError("tic must be a positive integer that fits in uint64");
  return n;
}

/**
 * A quantity as a fixed-point integer with 9 decimals. Decimal strings are
 * parsed exactly; JS numbers are rounded on their exact binary value. Both
 * round half to even. Negative values are refused.
 */
export function toFixed9(v: number | string, name = "value"): bigint {
  let n: bigint;
  if (typeof v === "number") n = scaleHalfEven(v, CANDIDATE_DECIMALS);
  else if (typeof v === "string") n = parseDecimalScaled(v, CANDIDATE_DECIMALS);
  else throw new InputError(`${name} must be a number or a decimal string`);
  if (n < 0n) throw new InputError(`${name} must not be negative`);
  return n;
}

/** The fixed-point value back as a decimal string. */
export function fromFixed9(n: bigint): string {
  return formatScaled(n, CANDIDATE_DECIMALS);
}

/** Sort finders ascending by address value. Duplicates are an error: one wallet is credited once. */
export function normalizeFinders(finders: readonly string[]): Address[] {
  if (!Array.isArray(finders) || finders.length === 0) throw new InputError("a candidate needs at least one finder");
  const list = finders.map((f, i) => toAddress(f, `finders[${i}]`));
  const sorted = [...list].sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : a.toLowerCase() > b.toLowerCase() ? 1 : 0));
  for (let i = 1; i < sorted.length; i++) {
    if ((sorted[i] as string).toLowerCase() === (sorted[i - 1] as string).toLowerCase()) {
      throw new InputError(`finder ${sorted[i]} is listed twice`);
    }
  }
  return sorted;
}

export function encodeCandidateFields(c: Candidate): EncodedCandidate {
  return {
    tic: tic(c.tic),
    period: toFixed9(c.period, "period"),
    epoch: toFixed9(c.epoch, "epoch"),
    depth: toFixed9(c.depth, "depth"),
    finders: normalizeFinders(c.finders),
  };
}

/** The ABI bytes that are hashed. */
export function encodeCandidate(c: Candidate): Hex {
  const e = encodeCandidateFields(c);
  return encodeAbiParameters(CANDIDATE_ABI, [e.tic, e.period, e.epoch, e.depth, e.finders]);
}

/** The seal written on-chain for a candidate. */
export function candidateHash(c: Candidate): Hex {
  return keccak256(encodeCandidate(c));
}

/** Does a revealed candidate match its seal? */
export function verifyCandidate(seal: string, c: Candidate): boolean {
  return toBytes32(seal, "seal") === candidateHash(c);
}
