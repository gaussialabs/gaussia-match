import { type Address, encodeAbiParameters, type Hex, keccak256, parseAbiParameters } from "viem";
import { InputError, toAddress, toBytes32 } from "./hex";

/** score(wallet) = uint256(keccak256(abi.encode(bytes32 seed, bytes32 jobId, address wallet))). */
export const ASSIGN_ABI = parseAbiParameters("bytes32 seed, bytes32 jobId, address wallet");

export interface AssignInput {
  /** bytes32 seed, for example a block hash that was not known when the node list was fixed. */
  seed: string;
  /** bytes32 job id. */
  jobId: string;
  /** Candidate node wallets. Order does not matter. A wallet listed twice gets one entry. */
  nodes: readonly string[];
  /** How many nodes to select. Default 2 (the matching pair). */
  count?: number;
  /** Wallets that may not be selected, for example the pair already on this job when picking a tiebreak node. */
  exclude?: readonly string[];
}

export interface RankedNode {
  wallet: Address;
  /** keccak256 score as 0x hex. Lowest score ranks first. */
  score: Hex;
}

export interface Assignment {
  seed: Hex;
  jobId: Hex;
  /** The first `count` wallets of `ranking`. */
  selected: Address[];
  /** Every eligible wallet, lowest score first. */
  ranking: RankedNode[];
  /** Wallets that appeared more than once in `nodes` (each kept once). */
  duplicates: Address[];
  /** Wallets in `nodes` dropped because they were in `exclude`. */
  excluded: Address[];
}

/** One wallet's score for one job and seed. */
export function nodeScore(seed: string, jobId: string, wallet: string): Hex {
  return keccak256(
    encodeAbiParameters(ASSIGN_ABI, [toBytes32(seed, "seed"), toBytes32(jobId, "jobId"), toAddress(wallet)]),
  );
}

/**
 * Deterministic node assignment (SPEC.md "Node assignment"). Every eligible
 * wallet gets score = keccak256(abi.encode(seed, jobId, wallet)); the wallets
 * with the lowest scores are selected. The result depends only on the seed,
 * the job id and the set of wallets, never on list order, and anyone can
 * recompute it.
 */
export function assignNodes(input: AssignInput): Assignment {
  const seed = toBytes32(input.seed, "seed");
  const jobId = toBytes32(input.jobId, "jobId");
  const count = input.count ?? 2;
  if (!Number.isInteger(count) || count < 1) throw new InputError("count must be a positive integer");
  if (!Array.isArray(input.nodes)) throw new InputError("nodes must be an array of wallets");

  const excludeSet = new Set((input.exclude ?? []).map((w, i) => toAddress(w, `exclude[${i}]`).toLowerCase()));
  const seen = new Set<string>();
  const dupes = new Map<string, Address>();
  const excluded = new Map<string, Address>();
  const eligible: Address[] = [];
  input.nodes.forEach((w, i) => {
    const a = toAddress(w, `nodes[${i}]`);
    const key = a.toLowerCase();
    if (seen.has(key)) {
      dupes.set(key, a);
      return;
    }
    seen.add(key);
    if (excludeSet.has(key)) {
      excluded.set(key, a);
      return;
    }
    eligible.push(a);
  });

  const ranking = eligible
    .map((wallet) => ({ wallet, score: nodeScore(seed, jobId, wallet), n: 0n }))
    .map((r) => ({ ...r, n: BigInt(r.score) }))
    .sort((a, b) => (a.n < b.n ? -1 : a.n > b.n ? 1 : a.wallet.toLowerCase() < b.wallet.toLowerCase() ? -1 : 1))
    .map(({ wallet, score }) => ({ wallet, score }));

  if (ranking.length < count) {
    throw new InputError(`need ${count} distinct eligible wallets, have ${ranking.length}`);
  }
  return {
    seed,
    jobId,
    selected: ranking.slice(0, count).map((r) => r.wallet),
    ranking,
    duplicates: [...dupes.values()],
    excluded: [...excluded.values()],
  };
}
