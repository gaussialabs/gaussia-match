import { type Address, getAddress, type Hex, isAddress, keccak256, toBytes } from "viem";

/** Thrown for malformed input: a bad hex string, address, number or option. */
export class InputError extends Error {
  override name = "InputError";
}

const BYTES32 = /^0x[0-9a-fA-F]{64}$/;

/** A 32-byte value as 0x-prefixed lowercase hex. Rejects anything else. */
export function toBytes32(value: string, name = "value"): Hex {
  if (typeof value !== "string" || !BYTES32.test(value)) {
    throw new InputError(`${name} must be 32 bytes of hex: 0x followed by 64 hex characters`);
  }
  return value.toLowerCase() as Hex;
}

/**
 * A result hash (sha256 of canonical JSON) as a bytes32. Accepts the three
 * common spellings: `sha256:<64 hex>`, `0x<64 hex>` or bare `<64 hex>`.
 */
export function toResultHash32(value: string, name = "resultHash"): Hex {
  if (typeof value !== "string") throw new InputError(`${name} must be a string`);
  let v = value.trim();
  if (v.startsWith("sha256:")) v = v.slice(7);
  if (!v.startsWith("0x")) v = `0x${v}`;
  return toBytes32(v, name);
}

/**
 * An EVM address, returned EIP-55 checksummed. All-lowercase and all-uppercase
 * input is accepted; mixed case must carry a valid checksum.
 */
export function toAddress(value: string, name = "wallet"): Address {
  if (typeof value !== "string" || !isAddress(value, { strict: false })) {
    throw new InputError(`${name} is not an address: 0x followed by 40 hex characters`);
  }
  const mixed = /[a-f]/.test(value.slice(2)) && /[A-F]/.test(value.slice(2));
  if (mixed && !isAddress(value, { strict: true })) {
    throw new InputError(`${name} has a mixed-case address with a bad EIP-55 checksum`);
  }
  return getAddress(value);
}

/** Same wallet? Compares addresses case-insensitively. */
export function sameAddress(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** keccak256 of the UTF-8 bytes of a label. Turns a readable id into a bytes32. */
export function idFromLabel(label: string): Hex {
  if (typeof label !== "string" || label.length === 0) throw new InputError("label must be a non-empty string");
  return keccak256(toBytes(label));
}

/** 32 bytes from the platform CSPRNG (Web Crypto), as 0x-prefixed hex. */
export function randomBytes32(): Hex {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (!c?.getRandomValues) throw new Error("no Web Crypto: globalThis.crypto.getRandomValues is required (Node 20+)");
  const b = c.getRandomValues(new Uint8Array(32));
  let s = "0x";
  for (const x of b) s += x.toString(16).padStart(2, "0");
  return s as Hex;
}
