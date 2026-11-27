# gaussia-match spec (draft v0)

This document defines the hashes and rules `gaussia-match` implements. Anything here can be recomputed without this library: the encodings are plain Solidity `abi.encode` and sha256.

Status: draft v0. Values may change before v1. Nothing on-chain is deployed.

## Conventions

- `bytes32` values are written as `0x` + 64 hex characters. Input is case-insensitive; output is lowercase.
- Addresses are 20-byte EVM addresses. All-lowercase and all-uppercase input is accepted; mixed case must carry a valid EIP-55 checksum. Output is checksummed.
- `abi.encode` is the Solidity ABI encoding (head/tail, 32-byte words). `keccak256` is Ethereum's Keccak-256.
- A readable id (a job name, a signal name) becomes a `bytes32` as `keccak256(utf8(label))` (`idFromLabel`, CLI `--job-label`).

## Canonical JSON

`result_hash` is how two nodes compare results without showing them. The result format itself (which fields a node returns for a job) comes from the search step, gaussia-search (its `result.json`). This section fixes only how any JSON result is turned into bytes and hashed, so both sides of a match hash the same data the same way.

Canonical JSON v0:

1. Values: `null`, `true`, `false`, numbers, strings, arrays and objects. No `NaN`, `Infinity` or `undefined`.
2. Objects: keys sorted ascending by UTF-16 code units (the default JavaScript string sort, as in RFC 8785). Duplicate keys are an error: parsers disagree on which duplicate wins, so such a file could hash differently on two nodes. `parseJsonStrict` (used by every CLI command that reads JSON) refuses them.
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

`scripts/check-canonical.py` is a standalone Python implementation of these rules; CI runs it against `vectors/canonical.json`.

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

## Job state machine

One job, two assigned wallets (`MatchJob`). All times come from the caller (`now`), so a coordinator, a test or a future contract can drive the same machine from its own clock. Deadlines are applied at the start of every call. A refused call throws `MatchError` with a stable `code` and changes nothing.

```
            commit A, commit B                 reveal A, reveal B
committing ───────────────────▶ revealing ───────────────────────▶ verified (hashes equal)
    │                              │                           └─▶ needs_tiebreak (hashes differ)
    │ commit deadline,             │ reveal deadline,
    │ someone missing              │ someone missing
    ▼                              ▼
needs_replacement               expired
    │ replace(wallet)
    └──▶ committing (fresh commit window)
```

Rules:

1. Commits open at `start` and close at `start + commitWindow`. Each assigned wallet commits once (`already_committed`). A commitment equal to one already on the job is refused (`duplicate_commit`): it can only be a copy, and a copy can't be revealed by another wallet anyway.
2. Reveals open only when every active slot has committed. A reveal before that is refused (`early_reveal`). This is the blind part: no answer is shown while someone can still choose theirs.
3. The reveal deadline is `revealWindow` after the last commitment.
4. A reveal must open the slot's commitment with this job's id and the slot's wallet (`bad_reveal` otherwise). A refused reveal can be retried with the right data until the deadline.
5. Commit deadline passed with a slot still empty: that wallet is flagged `no_show` and the job is `needs_replacement`. Nothing has been revealed, so `replace(wallet)` can give the slot to a new wallet, which commits blind. A wallet that held any slot on the job can't take another (`duplicate_wallet`). Once every empty slot is filled, a fresh commit window starts.
6. Reveal deadline passed with a slot unrevealed: that wallet is flagged `no_show` and the job is `expired` (terminal). Reveals have started, so an answer may already be public; the round can't continue blind. The coordinator re-queues the job as a new job.
7. Both slots revealed: equal result hashes → `verified`, and `agreed` lists both wallets (the ones the pool pays). Different hashes → `needs_tiebreak` (see below).
8. Time never goes backwards (`clock_backwards`).

## Third-node tiebreak

When the pair disagrees, the job goes to a third node and the outlier is flagged.

1. In `needs_tiebreak` the coordinator calls `assignTiebreak(wallet, now)`. The wallet must not have held any slot on this job (`duplicate_wallet`). Use `assignNodes` with `exclude` set to `job.usedWallets()` to pick it deterministically (see "Node assignment").
2. Round 2 has one slot. It follows the same rules as round 1: commit within `commitWindow` of the assignment, reveal within `revealWindow` of the commitment, commit no-show → `needs_replacement`, reveal no-show → `expired`. The pair can't commit or reveal again (`not_assigned`).
3. The third node's hash decides by 2-of-3 majority:
   - equal to one of the pair's hashes → `verified` with that hash; `agreed` = that pair node and the third node; the other pair node is listed in `outliers`.
   - equal to neither → `no_majority` (terminal): nobody is paid and nobody is flagged, because no result has two votes.
4. A pair can't produce "equal to both": the two pair hashes differ by definition.

Blindness in the tiebreak: by the time the third node is assigned, the pair has revealed. If the third node could see those two hashes before committing, it could copy one and always land in the majority. The revealed hashes must therefore be withheld from the third node until it commits. At launch the coordinator holds them. `publicSnapshot()` is the view meant for nodes and the public: while the job is open, every revealed result hash in slots and events is `null`; commitments stay visible because they hide the result. After the job closes, nothing is hidden. An on-chain version, where reveals are public, needs a different order (for example the third node committing before the pair reveals); that design is in progress and outside this spec.

## Node assignment

Which nodes get a job is decided by a hash, so anyone can recompute it from public inputs (`assignNodes`).

Inputs: a `bytes32` seed, the `bytes32` job id, the set of candidate wallets, a count (2 for the pair) and an optional exclude list.

1. Normalize every wallet. A wallet listed more than once counts once (reported in `duplicates`), so no wallet can hold two slots on one job by registering twice.
2. Drop excluded wallets (reported in `excluded`).
3. For each remaining wallet: `score = uint256(keccak256(abi.encode(bytes32 seed, bytes32 jobId, address wallet)))`.
4. Sort by score ascending (ties, which need a keccak collision, go to the lower address). Select the first `count`.

This is rendezvous hashing: the result depends only on the seed, the job and the set of wallets, never on list order. Adding or removing one wallet changes a job's pair only if that wallet ranks in its top `count`.

The tiebreak node is `assignNodes` with `count: 1` and `exclude` = every wallet that already held a slot on the job. A replacement for a no-show works the same way.

Choosing the seed: it must not be known when the node set is fixed, or someone could register wallets that score low for a target job. A block hash of a block after the node set was fixed is one option. A block hash is not perfect randomness: the block's producer has some influence over it. At launch the coordinator picks the seed and runs this selection; publishing the seed, the node set and the result lets anyone check it. A seed source that no single party controls is planned for the on-chain version.

## Sealed votes

Reviewers vote on each signal: `transit`, `not_transit` or `unsure`. A vote is committed first and revealed only after commits close, so nobody sees a vote before casting theirs.

```
VOTE_DOMAIN = keccak256("gaussia.vote.v0")
vote commit = keccak256(abi.encode(bytes32 VOTE_DOMAIN, bytes32 signalId, uint8 choice, address voter, bytes32 salt))
choice codes: transit = 1, not_transit = 2, unsure = 3  (0 is never valid)
```

The domain word makes a vote commitment a different preimage from a result commitment, so one can never be passed off as the other.

Round rules (`VoteRound`, all times from the caller):

1. Commits while `now < commitDeadline`, one per voter (`already_committed`). An optional allow-list limits who may vote (`not_eligible`).
2. Reveals while `commitDeadline <= now < revealDeadline`. Before that: `early_reveal`. After: `reveal_closed`. A reveal must open the voter's commitment (`bad_reveal`).
3. Tally only once `now >= revealDeadline` (`not_closed`), so the count can't change after it is read.
4. Unrevealed commitments count for no side (`unrevealed`).
5. The caller passes the threshold. Gaussia has not fixed it (in progress; whitepaper: "a signal needs several matching votes"), so the library has no default.
   - `passed`: transit ≥ threshold and transit > not_transit.
   - `rejected`: not_transit ≥ threshold and not_transit > transit.
   - otherwise `undecided`. `unsure` votes are reported but never decide.

## Sealed candidates

When a signal passes review, a hash of the candidate is written on-chain with its finders; the details stay hidden until the reveal.

```
candidateHash = keccak256(abi.encode(uint64 tic, uint256 period, uint256 epoch, uint256 depth, address[] finders))
```

| Field | Meaning | Unit | Encoding |
|---|---|---|---|
| `tic` | TESS Input Catalog id of the star | | `uint64`, > 0 |
| `period` | orbital period | days | fixed point, value × 10^9, `uint256` |
| `epoch` | mid-transit time | BTJD = BJD_TDB − 2457000, days | fixed point, value × 10^9, `uint256` |
| `depth` | transit depth | ppm | fixed point, value × 10^9, `uint256` |
| `finders` | wallets credited with the find | | `address[]`, sorted ascending by address value, no duplicates, at least one |

Fixed point: a value becomes `round(value × 10^9)`, half to even. A decimal string (`"3.286"`) is converted exactly; a double is converted on its exact binary value, as in canonical JSON. Negative values are refused. 10^9 is a nanoday for period and epoch (under 0.1 ms) and 10^-9 ppm for depth, far below what TESS can measure, so the rounding never merges two different candidates. Pass decimal strings when you can: the same string always gives the same integer in any language.

Finders are sorted before hashing so the hash does not depend on the order someone typed them in.

Example (cross-checked with Foundry `cast abi-encode` + `cast keccak`): tic 1000001, period `3.286`, epoch `1325.7412`, depth `412.4`, finders `0x1111…`, `0x2222…`, `0x3333…` → `0x61cf96b31b118dac0542ec71f65955c0c6f66dd88fc2bab02942a53d3f43931c`.

Reveal check (`verifyCandidate`): recompute the hash from the revealed values and compare it with the seal.

Hidden until revealed, and its limit: there is no salt. The hash hides the values because guessing them means guessing a star, a period and an epoch to a nanoday and a depth to 10^-9 ppm at once. Someone who already has the exact same numbers (for example a node that ran the same job) can confirm a guess, but such a node is a finder already. When the reveal happens is still open (whitepaper: "reveal timing TBD").

## Tolerance compare (advisory)

The match rule is equal `result_hash`, and only that. The tolerance compare exists to explain a mismatch: did the two nodes find the same signals with slightly different numbers, or different signals? It never verifies, pays or flags anyone.

`compareSignal(a, b, tol)` for two decoded signals `{ tic, period, epoch, depth }` (units as in "Sealed candidates"):

- `tic` must be equal.
- `|period_a − period_b| ≤ tol.period` (days).
- Epoch: `Δ = epoch_b − epoch_a`, `P = (period_a + period_b) / 2`, `cycles = round(Δ / P)`, residual `|Δ − cycles × P| ≤ tol.epoch` (days). Two nodes may report different transits of the same planet.
- `|depth_a − depth_b| / max(|depth_a|, |depth_b|) ≤ tol.depthRel`.

`compareSignals(a[], b[], tol)` pairs lists greedily: each signal in `a`, in order, takes the unused signal in `b` that matches with the lowest sum of (delta / tolerance). Leftovers are `onlyA` / `onlyB`; `agree` means none are left.

All three tolerances are required. Gaussia has not fixed values for them, so the library has no defaults.

`extractSignals` accepts three shapes, because the node result format is in progress: an array of signals, `{ signals: [...] }`, or `{ stars: [{ tic, signals: [...] }] }`.

## Test vectors

`vectors/` holds JSON test vectors for every hash in this spec: `canonical.json`, `commit.json` (with the ABI encoding), `assign.json` (full rankings), `vote.json` and `candidate.json` (fixed-point values and encoding). They ship in the npm package. An implementation in another language should reproduce every `expected` field from the `input`.

`scripts/gen-vectors.mjs` regenerates them from fixed inputs; CI regenerates and fails if they differ from the committed files.

## Solidity reference

`solidity/src/GaussiaMatch.sol` (a reference library, not deployed) implements the result commitment, the assignment score, the vote commitment and the candidate hash in Solidity, with the encodings above. `candidateHash` reverts unless finders are strictly ascending (sorted, no duplicates) and non-empty, so a contract can only store the canonical form. `voteCommitHash` reverts on a choice code outside 1..3.

`solidity/test/Vectors.t.sol` is generated from `vectors/` and asserts every vector in the EVM; `GaussiaMatch.t.sol` adds fuzz tests (a reveal opens only its own commitment; a vote commitment never equals a result commitment with the same fields). Both run in CI with Foundry.

## Event log

The event log (`events`) records every assignment, commitment, reveal, no-show and close with its time, so a run can be audited or replayed.
