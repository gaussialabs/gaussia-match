# gaussia-match

Blind matching for [Gaussia](https://gaussia.app), the volunteer search for exoplanet candidates in open NASA TESS data. Every Gaussia job runs on two nodes, and a result only counts when both agree. A node first commits a hash of its result, and reveals it only after the other node has committed too, so neither can copy the other.

This library is that commit-reveal step and the rules around it, in TypeScript, with the same encoding a Solidity contract would use.

- **Result commitments.** `keccak256(abi.encode(jobId, resultHash, wallet, salt))`, bound to the node's wallet, with a 32-byte random salt.
- **Reveal check.** `verifyReveal` tells you if a reveal opens a commitment.
- **Job state machine.** Two assigned nodes, both commit before either can reveal, commit and reveal deadlines, no-show replacement before anything is revealed, then `verified`, or a third-node tiebreak.
- **Third-node tiebreak.** On a mismatch a third node runs the job; its result decides by 2-of-3 majority and the node in the minority is flagged as the outlier.
- **Canonical result hash.** Sorted keys, every number rounded half-even to 6 places, sha256. Two honest runs whose floats differ only in the last bits hash the same.
- **CLI.** `gaussia-match commit | verify | result-hash`, offline, `--json` everywhere.

## Quickstart

```sh
git clone https://github.com/gaussialabs/gaussia-match && cd gaussia-match
pnpm install                      # also builds dist/
alias gaussia-match="node $PWD/dist/cli.js"
```

`examples/` holds two illustrative results for the same job, written by two nodes in a different key order and with float noise in the last digits. The result fields are made up for the example: the real format belongs to the node software, which is not published yet. All output below is real.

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
job.outcome(); // { status: "verified", resultHash, agreed: [walletA, walletB], noShows: [] }
```

A node that misses the commit deadline is flagged and its slot can go to a replacement (`job.replace(wallet, now)`). A node that misses the reveal deadline expires the job. If the pair disagrees, the job waits for a third node:

```ts
job.status;                     // "needs_tiebreak"
job.assignTiebreak(walletC, 60);
job.commit(walletC, commitC, 70);
job.reveal(walletC, revealC, 80);
job.outcome(); // { status: "verified", agreed: [walletA, walletC], outliers: [walletB], ... }
```

Three different hashes end as `no_majority`: nobody is paid, nobody is flagged. The full rules are in [SPEC.md](SPEC.md#job-state-machine) and [SPEC.md](SPEC.md#third-node-tiebreak).

ESM and CJS, with types. The library has no Node built-ins (salts use Web Crypto), so it also runs in browsers and edge runtimes. The CLI needs Node 20+.

## Spec

[SPEC.md](SPEC.md) defines every hash so it can be recomputed without this code: [canonical JSON](SPEC.md#canonical-json), the [result commitment](SPEC.md#result-commitment), the [job state machine](SPEC.md#job-state-machine) and the [third-node tiebreak](SPEC.md#third-node-tiebreak).

## Exit codes

| Code | Meaning |
|---|---|
| 0 | ok, or the check passed |
| 1 | a check failed |
| 2 | usage or input error |

## Honest limits

- This is a library and a CLI. It does not run a network, a job queue or a contract. At launch the Gaussia team runs the job coordinator, which uses this code; that role is shown openly in the app.
- In a tiebreak the pair has already revealed. Whoever runs the job (the coordinator at launch) must keep those two hashes from the third node until it commits, or it could copy one. The library records them; withholding them is the operator's job.
- The on-chain verifier contract is planned, not deployed. The encoding is plain `abi.encode` so it can verify these commitments without changes.
- Rounding to 6 decimal places absorbs most float noise, not all: two values on either side of a rounding boundary still hash differently.
- Specs are draft v0 and may change before v1.

## License

Apache-2.0
