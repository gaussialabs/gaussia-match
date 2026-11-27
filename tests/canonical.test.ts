import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { canonicalJson, canonicalNumber, parseJsonStrict, resultHash } from "../src/canonical";
import { formatScaled, parseDecimalScaled, scaleHalfEven } from "../src/decimal";

describe("decimal rounding", () => {
  it("rounds on the exact binary value, ties to even", () => {
    // 1/128 = 0.0078125 exactly: a true tie at 6 places, goes to even (…812).
    expect(scaleHalfEven(0.0078125, 6)).toBe(7812n);
    // 3/128 = 0.0234375: tie, 23437 is odd so it goes up to 23438.
    expect(scaleHalfEven(0.0234375, 6)).toBe(23438n);
    // 0.1234565 is stored slightly below the written value, so it rounds down.
    expect(scaleHalfEven(0.1234565, 6)).toBe(123456n);
    expect(scaleHalfEven(-2.5, 0)).toBe(-2n);
    expect(scaleHalfEven(5e-324, 6)).toBe(0n);
    expect(scaleHalfEven(1e21, 0)).toBe(10n ** 21n);
  });

  it("formats minimal decimals", () => {
    expect(formatScaled(2500000n, 6)).toBe("2.5");
    expect(formatScaled(3000000n, 6)).toBe("3");
    expect(formatScaled(-1n, 6)).toBe("-0.000001");
    expect(formatScaled(0n, 6)).toBe("0");
  });

  it("parses plain decimal strings exactly", () => {
    expect(parseDecimalScaled("3.14159265358979", 9)).toBe(3141592654n);
    expect(parseDecimalScaled("0.0000000025", 9)).toBe(2n); // tie to even
    expect(parseDecimalScaled("0.0000000035", 9)).toBe(4n);
    expect(parseDecimalScaled("0.00000000250001", 9)).toBe(3n);
    expect(parseDecimalScaled("-1.5", 0)).toBe(-2n);
    expect(() => parseDecimalScaled("1e5", 9)).toThrow();
    expect(() => parseDecimalScaled(".5", 9)).toThrow();
  });
});

describe("canonical JSON", () => {
  it("sorts keys, drops whitespace, rounds numbers", () => {
    expect(canonicalJson({ b: 1.0, a: [0.1 + 0.2, -0, "x"], c: { z: null, y: true } })).toBe(
      '{"a":[0.3,0,"x"],"b":1,"c":{"y":true,"z":null}}',
    );
  });

  it("sorts keys by UTF-16 code units", () => {
    expect(canonicalJson({ b: 1, B: 2, "é": 3, a: 4 })).toBe('{"B":2,"a":4,"b":1,"é":3}');
  });

  it("escapes strings like JSON.stringify", () => {
    expect(canonicalJson({ s: 'a"b\\c\n\u0001' })).toBe('{"s":"a\\"b\\\\c\\n\\u0001"}');
  });

  it("writes large and tiny numbers without exponents", () => {
    expect(canonicalNumber(1e21)).toBe("1000000000000000000000");
    expect(canonicalNumber(1e-7)).toBe("0");
    expect(canonicalNumber(4e-7)).toBe("0");
    expect(canonicalNumber(6e-7)).toBe("0.000001");
  });

  it("rejects what is not JSON", () => {
    expect(() => canonicalJson({ a: Number.NaN })).toThrow(/NaN/);
    expect(() => canonicalJson({ a: undefined })).toThrow(/undefined/);
    expect(() => canonicalJson(new Date())).toThrow(/plain objects/);
    expect(() => canonicalJson({ f: () => 1 })).toThrow();
  });

  it("the same data in a different key order and float noise hashes the same", () => {
    const a = { tic: 1000001, signals: [{ period: 3.2860001, depth: 412.4 }] };
    const b = { signals: [{ depth: 412.4000000001, period: 3.28600009999 }], tic: 1000001 };
    expect(resultHash(a)).toBe(resultHash(b));
  });

  it("result_hash is sha256 of the canonical bytes", () => {
    const v = { z: [1, 2.5], a: "TESS" };
    const want = createHash("sha256").update(canonicalJson(v), "utf8").digest("hex");
    expect(resultHash(v)).toBe(want);
    expect(resultHash(v)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("parseJsonStrict", () => {
  it("parses like JSON.parse when keys are unique", () => {
    const t = '{"a":{"b":[{"c":1},{"c":2}],"d":"x,\\"}{"},"e":[]}';
    expect(parseJsonStrict(t)).toEqual(JSON.parse(t));
  });

  it("rejects duplicate keys at any depth, including escaped spellings", () => {
    expect(() => parseJsonStrict('{"a":1,"a":2}')).toThrow(/duplicate key "a" in \$/);
    expect(() => parseJsonStrict('{"x":{"stars":[{"tic":1,"tic":2}]}}')).toThrow(/duplicate key "tic" in \$\.x\.stars\[\]/);
    expect(() => parseJsonStrict('{"a":1,"\\u0061":2}')).toThrow(/duplicate key "a"/);
  });

  it("the same key in sibling objects is fine", () => {
    expect(parseJsonStrict('[{"a":1},{"a":2}]')).toEqual([{ a: 1 }, { a: 2 }]);
  });

  it("still reports syntax errors", () => {
    expect(() => parseJsonStrict('{"a":')).toThrow(SyntaxError);
  });
});
