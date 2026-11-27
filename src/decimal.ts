import { InputError } from "./hex";

/**
 * Exact decimal rounding for IEEE-754 doubles.
 *
 * `scaleHalfEven(x, d)` returns the integer nearest to x * 10^d, computed on
 * the exact binary value of x (not on its shortest decimal string), with ties
 * going to the even integer. This matches Python's
 * `Decimal(x).quantize(Decimal(10) ** -d, rounding=ROUND_HALF_EVEN)` and C
 * `printf("%.*f")` on glibc, so a Python producer and this library round the
 * same double to the same digits.
 */
export function scaleHalfEven(x: number, decimals: number): bigint {
  if (!Number.isFinite(x)) throw new InputError(`not a finite number: ${x}`);
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 30) throw new InputError("decimals must be 0..30");
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, x);
  const hi = view.getUint32(0);
  const lo = view.getUint32(4);
  const negative = hi >>> 31 === 1;
  const exp = (hi >>> 20) & 0x7ff;
  const frac = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo);
  // value = m * 2^e exactly
  const m = exp === 0 ? frac : frac | (1n << 52n);
  const e = exp === 0 ? -1074 : exp - 1075;
  const num = m * 10n ** BigInt(decimals);
  let q: bigint;
  if (e >= 0) {
    q = num << BigInt(e);
  } else {
    const den = 1n << BigInt(-e);
    q = num / den;
    const r2 = (num % den) * 2n;
    if (r2 > den || (r2 === den && q % 2n === 1n)) q += 1n;
  }
  return negative ? -q : q;
}

/** Render a scaled integer n / 10^d as a minimal decimal string: no trailing zeros, no "-0". */
export function formatScaled(n: bigint, decimals: number): string {
  if (n === 0n) return "0";
  const neg = n < 0n;
  const digits = (neg ? -n : n).toString().padStart(decimals + 1, "0");
  const int = decimals === 0 ? digits : digits.slice(0, -decimals);
  const fracPart = decimals === 0 ? "" : digits.slice(-decimals).replace(/0+$/, "");
  return `${neg ? "-" : ""}${int}${fracPart ? `.${fracPart}` : ""}`;
}

const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/;

/**
 * Parse a plain decimal string ("12.5", "-0.000123") into n with value
 * n / 10^d, rounding extra digits half to even. No exponents, no "+", no
 * leading/trailing dot: one spelling per number.
 */
export function parseDecimalScaled(s: string, decimals: number): bigint {
  const m = DECIMAL.exec(s.trim());
  if (!m) throw new InputError(`not a plain decimal number: "${s}"`);
  const [, sign, int = "0", frac = ""] = m;
  const kept = (frac + "0".repeat(decimals)).slice(0, decimals);
  const rest = frac.slice(decimals);
  let n = BigInt(int + kept);
  if (rest.length > 0) {
    const first = rest.charCodeAt(0) - 48;
    const tail = /[1-9]/.test(rest.slice(1));
    if (first > 5 || (first === 5 && (tail || n % 2n === 1n))) n += 1n;
  }
  return sign === "-" ? -n : n;
}
