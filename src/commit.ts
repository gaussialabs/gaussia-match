import { type Address, encodeAbiParameters, type Hex, keccak256, parseAbiParameters } from "viem";
import { randomBytes32, toAddress, toBytes32, toResultHash32 } from "./hex";

/** ABI layout of a result commitment. Solidity: `keccak256(abi.encode(jobId, resultHash, wallet, salt))`. */
export const COMMIT_ABI = parseAbiParameters("bytes32 jobId, bytes32 resultHash, address wallet, bytes32 salt");

/** What a node reveals, plus the job and wallet it is bound to. */
export interface CommitInput {
  /** bytes32 job id. */
  jobId: string;
  /** sha256 of the canonical result JSON: `sha256:<hex>`, `0x<hex>` or `<hex>`. */
  resultHash: string;
  /** The node's wallet. The commitment is bound to it, so a copied commitment can't be revealed by anyone else. */
  wallet: string;
  /** 32 random bytes. Keep it secret until the reveal. */
  salt: string;
}

/** The normalized fields that go into the hash. */
export interface CommitFields {
  jobId: Hex;
  resultHash: Hex;
  wallet: Address;
  salt: Hex;
}

export function normalizeCommitInput(c: CommitInput): CommitFields {
  return {
    jobId: toBytes32(c.jobId, "jobId"),
    resultHash: toResultHash32(c.resultHash),
    wallet: toAddress(c.wallet),
    salt: toBytes32(c.salt, "salt"),
  };
}

/** The ABI encoding that is hashed: 4 words, 128 bytes. */
export function encodeCommit(c: CommitInput): Hex {
  const f = normalizeCommitInput(c);
  return encodeAbiParameters(COMMIT_ABI, [f.jobId, f.resultHash, f.wallet, f.salt]);
}

/** commit = keccak256(abi.encode(bytes32 jobId, bytes32 resultHash, address wallet, bytes32 salt)). */
export function commitHash(c: CommitInput): Hex {
  return keccak256(encodeCommit(c));
}

/** A fresh salt: 32 bytes from the platform CSPRNG (Web Crypto). */
export function randomSalt(): Hex {
  return randomBytes32();
}

/** Build a commitment, generating a salt when none is given. Returns the salt so the node can reveal later. */
export function makeCommit(c: Omit<CommitInput, "salt"> & { salt?: string }): CommitFields & { commit: Hex } {
  const fields = normalizeCommitInput({ ...c, salt: c.salt ?? randomSalt() });
  return { ...fields, commit: commitHash(fields) };
}

/** Does this reveal open this commitment? False for any mismatch; throws only on malformed input. */
export function verifyReveal(commit: string, reveal: CommitInput): boolean {
  return toBytes32(commit, "commit") === commitHash(reveal);
}
