"""Recompute vectors/canonical.json with Python's standard library only.

Implements SPEC.md "Canonical JSON" independently of the TypeScript code
and checks every canonical string and result_hash. Exit 1 on any mismatch.
Usage: python3 scripts/check-canonical.py [vectors/canonical.json]
"""
import hashlib
import json
import sys
from decimal import ROUND_HALF_EVEN, Decimal


def canonical_number(x):
    d = Decimal(x).quantize(Decimal("1e-6"), rounding=ROUND_HALF_EVEN)
    s = format(d, "f")
    if "." in s:
        s = s.rstrip("0").rstrip(".")
    return "0" if s in ("-0", "") else s


def utf16_key(k):
    return k.encode("utf-16-be")


def canonical(v):
    if v is None:
        return "null"
    if v is True:
        return "true"
    if v is False:
        return "false"
    if isinstance(v, (int, float)):
        return canonical_number(float(v)) if isinstance(v, float) else canonical_number(v)
    if isinstance(v, str):
        return json.dumps(v, ensure_ascii=False)
    if isinstance(v, list):
        return "[" + ",".join(canonical(x) for x in v) + "]"
    if isinstance(v, dict):
        keys = sorted(v.keys(), key=utf16_key)
        return "{" + ",".join(json.dumps(k, ensure_ascii=False) + ":" + canonical(v[k]) for k in keys) + "}"
    raise TypeError(type(v))


def main():
    path = sys.argv[1] if len(sys.argv) > 1 else "vectors/canonical.json"
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    bad = 0
    for vec in data["vectors"]:
        c = canonical(vec["input"])
        h = hashlib.sha256(c.encode("utf-8")).hexdigest()
        ok = c == vec["canonical"] and h == vec["resultHash"]
        bad += not ok
        print(("ok   " if ok else "FAIL ") + vec["name"])
        if not ok:
            print("  want", vec["canonical"], "\n  got ", c)
    print(f"{len(data['vectors']) - bad}/{len(data['vectors'])} canonical vectors match in Python")
    sys.exit(1 if bad else 0)


main()
