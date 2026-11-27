# Changelog

## v0.2.0 · 2026-11-27

- Job state machine `MatchJob` for one job and two assigned wallets: both commit before either can reveal (`early_reveal` refused), one commitment per wallet (`already_committed`), copied commitments refused (`duplicate_commit`), reveals checked against the commitment (`bad_reveal`).
- Deadlines from a caller-supplied clock: a commit no-show opens the slot for a blind replacement (`needs_replacement`, `replace`); a reveal no-show expires the job. No-shows are flagged in the outcome.
- Outcomes `verified` (with the agreed hash and the wallets to pay) and `mismatch`. Event log for audit and replay.
- SPEC.md: "Job state machine".

## v0.1.0 · 2026-11-27

First release. Everything runs offline. Specs are draft v0.

- Result commitments: `commitHash` = `keccak256(abi.encode(bytes32 jobId, bytes32 resultHash, address wallet, bytes32 salt))`, encoded with viem so a Solidity contract can recompute it. Checked against a hand-built ABI encoding in the tests and against Foundry `cast` by hand.
- `randomSalt` (32 bytes from Web Crypto), `makeCommit`, `verifyReveal`.
- Canonical JSON v0 and `resultHash`: sorted keys, no whitespace, every number rounded half-even to 6 decimal places on its exact binary value, sha256 hex. Same digits as Python's `decimal` module with `ROUND_HALF_EVEN`.
- CLI `gaussia-match`: `commit`, `verify`, `result-hash`, `--json`, documented exit codes.
- ESM and CJS builds with types. Node 20+.
