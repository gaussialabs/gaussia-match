# gaussia-match spec (draft v0)

This document defines the hashes and rules `gaussia-match` implements. Anything here can be recomputed without this library: the encodings are plain Solidity `abi.encode` and sha256.

Status: draft v0. Values may change before v1. Nothing on-chain is deployed.

## Conventions

- `bytes32` values are written as `0x` + 64 hex characters. Input is case-insensitive; output is lowercase.
- Addresses are 20-byte EVM addresses. All-lowercase and all-uppercase input is accepted; mixed case must carry a valid EIP-55 checksum. Output is checksummed.
- `abi.encode` is the Solidity ABI encoding (head/tail, 32-byte words). `keccak256` is Ethereum's Keccak-256.
- A readable id (a job name, a signal name) becomes a `bytes32` as `keccak256(utf8(label))` (`idFromLabel`, CLI `--job-label`).

## Canonical JSON

`result_hash` is how two nodes compare results without showing them. The result format itself (which fields a node returns for a job) belongs to the node software, gaussia-search, which is not published yet. This section fixes only how any JSON result is turned into bytes and hashed, so both sides of a match hash the same data the same way.

Canonical JSON v0:

1. Values: `null`, `true`, `false`, numbers, strings, arrays and objects. No `NaN`, `Infinity` or `undefined`.
2. Objects: keys sorted ascending by UTF-16 code units (the default JavaScript string sort, as in RFC 8785).
3. No whitespace anywhere.
4. Strings: escaped as ECMAScript `JSON.stringify` does (`\"`, `\\`, `\b \f \n \r \t`, other control characters as lowercase `\u00xx`, everything else literal UTF-8).
5. Numbers: every number is rounded to **6 decimal places**, half to even, on the exact binary value of the IEEE-754 double. It is then written with the fewest digits: no exponent, no trailing zeros, no trailing dot, and `-0` is `0`. Examples: `2.50` → `2.5`, `3.0` → `3`, `0.1 + 0.2` → `0.3`, `1/128` (`0.0078125`, an exact tie) → `0.007812`, `1e21` → `1000000000000000000000`, `4e-7` → `0`.
6. `result_hash = sha256(utf8(canonical))`, written as 64 lowercase hex characters. When it goes into a commitment it is the `bytes32` `0x<hex>`. `sha256:<hex>` is accepted as input.

Why rounding: two honest nodes running the same pinned container on different GPUs can differ in the last bits of a float. Rounding before hashing lets those runs hash equal in the common case. It is not a guarantee: two values on either side of a rounding boundary (for example 0.0000124999 and 0.0000125001) still round apart, and the two hashes differ like any other mismatch. A producer must express quantities in units where 6 decimal places keep the precision that matters (for example transit depth in ppm rather than as a fraction).

Python reference for rule 5 (same output as this library):

```python
from decimal import Decimal, ROUND_HALF_EVEN
def canonical_number(x: float) -> str:
    d = Decimal(x).quantize(Decimal("1e-6"), rounding=ROUND_HALF_EVEN)
    s = format(d, "f")
    if "." in s:
        s = s.rstrip("0").rstrip(".")
    return "0" if s in ("-0", "") else s
```

Python sorts keys by code point, not by UTF-16 code unit. The two orders differ only when keys mix characters above U+FFFF with characters in U+E000..U+FFFF. Keep result keys ASCII and they agree.

## Result commitment

```
commit = keccak256(abi.encode(bytes32 jobId, bytes32 resultHash, address wallet, bytes32 salt))
```

- `jobId`: the job's id.
- `resultHash`: the node's `result_hash`.
- `wallet`: the node's wallet. Binding the wallet means a node that copies another node's commitment cannot reveal it as its own.
- `salt`: 32 random bytes from a CSPRNG, secret until the reveal. Without it, a node could hash likely results and test them against the other node's commitment.

The encoding is four static words (128 bytes). Solidity:

```solidity
bytes32 commit = keccak256(abi.encode(jobId, resultHash, wallet, salt));
```

A reveal `(jobId, resultHash, wallet, salt)` opens `commit` when the hash of the reveal equals `commit` (`verifyReveal`).
