# gaussia-match

Blind matching for [Gaussia](https://gaussia.app), the volunteer search for exoplanet candidates in open NASA TESS data. Every Gaussia job runs on two nodes, and a result only counts when both agree. A node first commits a hash of its result, and reveals it only after the other node has committed too, so neither can copy the other.

This library is that commit-reveal step and the rules around it, in TypeScript, with the same encoding a Solidity contract would use.

- **Result commitments.** `keccak256(abi.encode(jobId, resultHash, wallet, salt))`, bound to the node's wallet, with a 32-byte random salt.
- **Reveal check.** `verifyReveal` tells you if a reveal opens a commitment.
- **Job state machine.** Two assigned nodes, both commit before either can reveal, commit and reveal deadlines, no-show replacement before anything is revealed, then `verified`, or a third-node tiebreak.
- **Third-node tiebreak.** On a mismatch a third node runs the job; its result decides by 2-of-3 majority and the node in the minority is flagged as the outlier.
- **Deterministic assignment.** `keccak256(abi.encode(seed, jobId, wallet))` per wallet, lowest scores win, duplicate wallets counted once. Anyone can recompute who should have got a job.
- **Sealed votes.** Reviewers commit `transit`, `not_transit` or `unsure` with a salt, reveal only after commits close, and the tally applies a threshold you pass in. Reveals that don't match are refused.
- **Sealed candidates.** `keccak256(abi.encode(tic, period, epoch, depth, finders[]))` with 9-decimal fixed point, finders sorted, and a check that a revealed candidate matches its seal.
- **Tolerance compare (advisory).** When two hashes differ, check whether the decoded results still found the same signals (period, epoch folded by whole periods, depth) within tolerances you choose. It explains a mismatch; it never verifies a job.
- **Canonical result hash.** Sorted keys, every number rounded half-even to 6 places, sha256. Two honest runs whose floats differ only in the last bits hash the same.
- **CLI.** `gaussia-match commit | verify | result-hash | assign | vote | candidate | compare`, offline, `--json` everywhere.

## Quickstart

```sh
git clone https://github.com/gaussialabs/gaussia-match && cd gaussia-match
pnpm install                      # also builds dist/
alias gaussia-match="node $PWD/dist/cli.js"
```

`examples/` holds three illustrative results for the same job (`node-a` and `node-b` differ only in key order and float noise in the last digits, `node-c` has slightly different numbers) and a node list. The result fields are made up for the example: the real format comes from the search step, [gaussia-search](https://github.com/gaussialabs/gaussia-search), whose `result.json` this library can hash as-is. All output below is real.

**1. Hash a result.**

```console
$ gaussia-match result-hash examples/result.node-a.json
file         examples/result.node-a.json
canonical    {"job":"planet-hunt/example-0001","pipeline":"example","stars":[{"signals":[{"depth":412.4,"epoch":1325.7412,"period":3.286,"snr":11.73}],"tic":1000001},{"signals":[],"tic":1000002}]}
result_hash  a8de9a2afcec87d4005d46126037f4df5747fb0e2185c57349254ead46536d9b

$ gaussia-match result-hash examples/result.node-b.json
...
result_hash  a8de9a2afcec87d4005d46126037f4df5747fb0e2185c57349254ead46536d9b
```

Same hash: `3.28600009999` and `3.2860001` both round to `3.286`.

**2. Commit to it.** Without `--salt`, a fresh salt comes from the system CSPRNG.

```console
$ gaussia-match commit --job-label planet-hunt/example-0001 --result examples/result.node-a.json --wallet 0x1111111111111111111111111111111111111111
job     0x9841a938a4dfaaed48a2fd1ce2df9fc2129b86032e976c3f39107ab380f55a74
result  0xa8de9a2afcec87d4005d46126037f4df5747fb0e2185c57349254ead46536d9b
wallet  0x1111111111111111111111111111111111111111
salt    0x689e38404ac4a0ac74cbe93b8e821181b1cfc8ec47518a9bc346e4737abf57b1
commit  0xca07b46a1a89115fafb04d75bc3f739ea8c8dc5d3b1406cfa3aa3662b44efd78

Salt generated from the system CSPRNG. Keep it secret and keep it: you need it to reveal.
```

**3. Check a reveal.**

```console
$ gaussia-match verify --commit 0xca07b46a1a89115fafb04d75bc3f739ea8c8dc5d3b1406cfa3aa3662b44efd78 \
    --job-label planet-hunt/example-0001 --result examples/result.node-a.json \
    --wallet 0x1111111111111111111111111111111111111111 \
    --salt 0x689e38404ac4a0ac74cbe93b8e821181b1cfc8ec47518a9bc346e4737abf57b1
PASS  the reveal opens commitment 0xca07b46a1a89115fafb04d75bc3f739ea8c8dc5d3b1406cfa3aa3662b44efd78
```

Change any field (another wallet, another salt, another result) and it prints `FAIL` and exits 1.

**4. Who runs a job?** `examples/nodes.json` lists five wallets, one of them twice. The seed here is `keccak256("example-seed")`; in practice it would be, for example, a block hash.

```console
$ gaussia-match assign --seed 0x7de730df0b99b33b849cc5c2bc507c14ec5bca0657e6062791b8960607e0699c \
    --job-label planet-hunt/example-0001 --nodes examples/nodes.json
seed        0x7de730df0b99b33b849cc5c2bc507c14ec5bca0657e6062791b8960607e0699c
job         0x9841a938a4dfaaed48a2fd1ce2df9fc2129b86032e976c3f39107ab380f55a74
eligible    5
duplicates  0x1111111111111111111111111111111111111111
excluded    none

rank  wallet                                      score
   1  0x2222222222222222222222222222222222222222  0x268956665df700666a782e0c86fdb1a8d4f80cc90c2b8aa806b56efdf273f9f0  selected
   2  0x1111111111111111111111111111111111111111  0xa31ba39e2ec8be0f37373080fd644373756ffa967b3e325fbbf6369f7aef4048  selected
   3  0x5555555555555555555555555555555555555555  0xb06e07bd6d9559c2e667a8f67b5f7548a6dc1641d88db0a5a2c5df7e005df3d3
   4  0x4444444444444444444444444444444444444444  0xcf97d8e78c2f86d7475f92728731388b388db672373e150264c0d17d5a50aec3
   5  0x3333333333333333333333333333333333333333  0xd3d6a9ea2c1ae994a1dd55ab969703b5b03709a1bfce4f0f339c434bdc402393
```

If those two disagree, the tiebreak node is the next one in the ranking: run it again with `--count 1 --exclude <A> --exclude <B>` and you get `0x5555…5555`.

**5. A sealed candidate.** Values as decimal strings, finders in any order:

```console
$ gaussia-match candidate --tic 1000001 --period 3.286 --epoch 1325.7412 --depth 412.4 \
    --finder 0x2222222222222222222222222222222222222222 \
    --finder 0x1111111111111111111111111111111111111111 \
    --finder 0x3333333333333333333333333333333333333333
tic      1000001
period   3286000000  (3.286 d)
epoch    1325741200000  (1325.7412 BTJD)
depth    412400000000  (412.4 ppm)
finders  0x1111111111111111111111111111111111111111, 0x2222222222222222222222222222222222222222, 0x3333333333333333333333333333333333333333
hash     0x61cf96b31b118dac0542ec71f65955c0c6f66dd88fc2bab02942a53d3f43931c
```

Add `--seal <hash>` to check revealed values against a seal: `PASS` exits 0, `FAIL` exits 1.

**6. Why did two results not match?** `examples/result.node-c.json` found the same signal with slightly different numbers, and reported the next transit as its epoch. The hashes differ, so the job would go to a tiebreak; the advisory compare shows the signal is the same within the tolerances given:

```console
$ gaussia-match compare examples/result.node-a.json examples/result.node-c.json \
    --period-tol 0.001 --epoch-tol 0.01 --depth-tol 0.05
a          examples/result.node-a.json  (1 signal, result_hash a8de9a2afcec…)
b          examples/result.node-c.json  (1 signal, result_hash ef1e053ca554…)
hashes     differ: this job would go to a tiebreak
tolerance  period 0.001 d, epoch 0.01 d, depth 5%

  MATCH  tic 1000001 P=3.2860001  dP=0.0000399 d  dT0=0.0000800 d (1 cycles)  dDepth=0.630%

AGREE  1 matched, 0 only in a, 0 only in b (advisory: only equal result hashes verify a job)
```

The tolerances above are example values, not Gaussia parameters.

**7. A sealed review vote.**

```console
$ gaussia-match vote --signal-label signal/example-0001 --choice transit \
    --wallet 0x3333333333333333333333333333333333333333 \
    --salt 0x7777777777777777777777777777777777777777777777777777777777777777
signal  0x931db5cc53fda3d9ac6f46200edbe834253ed078c23fe8eea2fead3759818437
choice  transit
voter   0x3333333333333333333333333333333333333333
salt    0x7777777777777777777777777777777777777777777777777777777777777777
commit  0x2ab998479ec5241d90d0cc8948f632dee141d77a057086c1c342d7054e00c4ad

Salt given on the command line.
```

Revealing a different choice against that commitment fails:

```console
$ gaussia-match vote --signal-label signal/example-0001 --choice not_transit \
    --wallet 0x3333333333333333333333333333333333333333 \
    --salt 0x7777777777777777777777777777777777777777777777777777777777777777 \
    --commit 0x2ab998479ec5241d90d0cc8948f632dee141d77a057086c1c342d7054e00c4ad
FAIL  the vote reveal does not open commitment 0x2ab998479ec5241d90d0cc8948f632dee141d77a057086c1c342d7054e00c4ad
```

## Library

```ts
import { makeCommit, verifyReveal, resultHash, idFromLabel } from "gaussia-match";

const jobId = idFromLabel("planet-hunt/example-0001");
const hash = resultHash(result);                       // 64 hex chars
const c = makeCommit({ jobId, resultHash: hash, wallet }); // { commit, salt, ... }
// publish c.commit, keep c.salt
verifyReveal(c.commit, { jobId, resultHash: hash, wallet, salt: c.salt }); // true
```

Drive one job through commit and reveal (times are whatever clock you use, here seconds):

```ts
import { MatchJob } from "gaussia-match";

const job = new MatchJob({ jobId, nodes: [walletA, walletB], start: 0, commitWindow: 600, revealWindow: 300 });
job.commit(walletA, commitA, 10);
job.reveal(walletA, { resultHash, salt }, 20); // throws MatchError "early_reveal": B has not committed
job.commit(walletB, commitB, 30);            // reveals open, deadline 330
job.reveal(walletA, revealA, 40);
job.reveal(walletB, revealB, 50);
job.outcome(); // { status: "verified", resultHash, agreed: [walletA, walletB], outliers: [], noShows: [] }
```

A node that misses the commit deadline is flagged and its slot can go to a replacement (`job.replace(wallet, now)`). A node that misses the reveal deadline expires the job. If the pair disagrees, the job waits for a third node:

```ts
job.status;                     // "needs_tiebreak"
job.assignTiebreak(walletC, 60);
job.commit(walletC, commitC, 70);
job.reveal(walletC, revealC, 80);
job.outcome(); // { status: "verified", agreed: [walletA, walletC], outliers: [walletB], ... }
```

Three different hashes end as `no_majority`: nobody is paid, nobody is flagged. Show nodes `job.publicSnapshot()`, which hides every revealed hash until the job closes, so the third node can't copy the pair. The rules are in SPEC.md: [job state machine](SPEC.md#job-state-machine) and [third-node tiebreak](SPEC.md#third-node-tiebreak).

ESM and CJS, with types. The library has no Node built-ins (salts use Web Crypto), so it also runs in browsers and edge runtimes. The CLI needs Node 20+.

## Spec

[SPEC.md](SPEC.md) defines every hash so it can be recomputed without this code: [canonical JSON](SPEC.md#canonical-json), the [result commitment](SPEC.md#result-commitment), the [job state machine](SPEC.md#job-state-machine), the [third-node tiebreak](SPEC.md#third-node-tiebreak), [node assignment](SPEC.md#node-assignment), [sealed votes](SPEC.md#sealed-votes), [sealed candidates](SPEC.md#sealed-candidates) and the [advisory tolerance compare](SPEC.md#tolerance-compare-advisory).

## Test vectors

[`vectors/`](vectors) has JSON vectors for canonical JSON, result commitments, assignment, votes and candidates. Use them to check a port in another language. `scripts/check-canonical.py` already recomputes the canonical JSON vectors in plain Python:

```console
$ python3 scripts/check-canonical.py
ok   sorted keys, no whitespace
...
12/12 canonical vectors match in Python
```

## Solidity parity

[`solidity/src/GaussiaMatch.sol`](solidity/src/GaussiaMatch.sol) is a Solidity **reference library** (not a contract, not deployed) with the same set of hashes in Solidity: `commitHash`, `verifyReveal`, `nodeScore`, `voteCommitHash` and `candidateHash` (which also enforces sorted, unique finders). `scripts/gen-sol-vectors.mjs` turns every JSON vector into a Foundry test, so `forge test` proves the EVM computes the same bytes as the TypeScript library:

```console
$ pnpm test:sol
15 solidity vector tests written
...
Ran 2 test suites in 7.48ms (6.06ms CPU time): 20 tests passed, 0 failed, 0 skipped (20 total tests)
```

It is a library for a future contract to import. It is not deployed anywhere.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | ok, or the check passed |
| 1 | a check failed |
| 2 | usage or input error |

## Honest limits

- Gaussia's node network, pools and contracts are in progress. Nothing in this repo runs on-chain.
- This is a library and a CLI. It does not run a network, a job queue or a contract, and it does not include the job coordinator service, which the Gaussia team runs at launch.
- Assignment is only as fair as its seed. At launch the coordinator picks the seed (for example a later block hash) and runs the selection; anyone can recheck it from the published seed and node list. A block producer has some influence over a block hash.
- In a tiebreak the pair has already revealed. Whoever runs the job (the coordinator at launch) must keep those two hashes from the third node until it commits, or it could copy one. `job.publicSnapshot()` is the view to serve: it replaces every revealed hash with `null` until the job closes. Serving the full `snapshot()` instead is the operator's mistake to avoid.
- No contract is deployed. `solidity/src/GaussiaMatch.sol` is a Solidity reference library of pure hash functions, tested against the vectors; the job, escrow and sealing contracts that would import it are in progress.
- Rounding to 6 decimal places absorbs most float noise, not all: two values on either side of a rounding boundary still hash differently. Result files with duplicate keys are refused rather than guessed at.
- The vote threshold is still open (in progress), so `tally` requires you to pass one. The library does nothing about Sybil voters beyond an optional allow-list.
- Candidate seals have no salt (see [SPEC.md](SPEC.md#sealed-candidates)). Nothing here writes a seal on-chain; the sealing contract is planned.
- Specs are draft v0 and may change before v1.

## License

Apache-2.0
