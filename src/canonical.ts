import { type Hex, sha256, toBytes } from "viem";
import { formatScaled, scaleHalfEven } from "./decimal";
import { InputError } from "./hex";

/** Decimal places every number is rounded to in canonical JSON v0. */
export const CANONICAL_DECIMALS = 6;

/** A JSON value as parsed by JSON.parse. */
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

/** Canonical form of one number: rounded half-even to 6 places, minimal digits, no exponent. */
export function canonicalNumber(x: number, decimals = CANONICAL_DECIMALS): string {
  if (typeof x !== "number" || !Number.isFinite(x)) throw new InputError(`canonical JSON has no NaN or Infinity: ${x}`);
  return formatScaled(scaleHalfEven(x, decimals), decimals);
}

/**
 * Canonical JSON v0 (see SPEC.md "Canonical JSON"):
 * - object keys sorted by UTF-16 code units, no duplicates, no whitespace;
 * - every number rounded half-even to 6 decimal places on its exact binary
 *   value, written with minimal digits and no exponent (2.50 -> 2.5, 3.0 -> 3,
 *   -0 -> 0);
 * - strings escaped as JSON.stringify does (the RFC 8785 rules);
 * - only null, booleans, numbers, strings, arrays and plain objects.
 */
export function canonicalJson(value: unknown, decimals = CANONICAL_DECIMALS): string {
  return write(value, decimals, "$");
}

function write(v: unknown, d: number, path: string): string {
  if (v === null) return "null";
  switch (typeof v) {
    case "boolean":
      return v ? "true" : "false";
    case "number":
      if (!Number.isFinite(v)) throw new InputError(`${path}: NaN and Infinity are not JSON`);
      return canonicalNumber(v, d);
    case "string":
      return JSON.stringify(v);
    case "object": {
      if (Array.isArray(v)) return `[${v.map((x, i) => write(x, d, `${path}[${i}]`)).join(",")}]`;
      const proto = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null) throw new InputError(`${path}: only plain objects are JSON`);
      const obj = v as Record<string, unknown>;
      const keys = Object.keys(obj).sort();
      const parts: string[] = [];
      for (const k of keys) {
        if (obj[k] === undefined) throw new InputError(`${path}.${k}: undefined is not JSON`);
        parts.push(`${JSON.stringify(k)}:${write(obj[k], d, `${path}.${k}`)}`);
      }
      return `{${parts.join(",")}}`;
    }
    default:
      throw new InputError(`${path}: ${typeof v} is not JSON`);
  }
}

/** result_hash: sha256 of the UTF-8 bytes of canonical JSON, as 64 lowercase hex characters (no prefix). */
export function resultHash(value: unknown, decimals = CANONICAL_DECIMALS): string {
  return (sha256(toBytes(canonicalJson(value, decimals))) as Hex).slice(2);
}
