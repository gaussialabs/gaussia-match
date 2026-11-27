// Regenerates vectors/*.json from the built library (pnpm build first).
// Inputs are fixed; outputs are recomputed. tests/vectors.test.ts checks the
// committed files, and scripts/check-canonical.py rechecks canonical.json in Python.
import { writeFileSync } from "node:fs";
import {
  assignNodes,
  CANONICAL_DECIMALS,
  candidateHash,
  canonicalJson,
  commitHash,
  encodeCandidate,
  encodeCommit,
  encodeCandidateFields,
  idFromLabel,
  resultHash,
  VOTE_DOMAIN,
  voteCommitHash,
} from "../dist/index.js";

const w = (d) => `0x${d.repeat(40)}`;
const b32 = (d) => `0x${d.repeat(64 / d.length)}`;
const out = (name, data) => writeFileSync(new URL(`../vectors/${name}`, import.meta.url), `${JSON.stringify(data, null, 2)}\n`);

// ---- canonical JSON ----
const canonicalCases = [
  ["sorted keys, no whitespace", { b: 1, a: { d: [3, 2, 1], c: "x" } }],
  ["float noise rounds away", { period: 3.28600009999, depth: 412.4000000002 }],
  ["0.1 + 0.2", 0.1 + 0.2],
  ["exact tie 1/128 goes to even", 0.0078125],
  ["exact tie 3/128 goes to even (up)", 0.0234375],
  ["negative zero", -0],
  ["tiny values", [4e-7, 5e-7, 6e-7, -4e-7]],
  ["large values without exponent", [1e21, 123456789012.5]],
  ["integers and trailing zeros", [3.0, 2.5, -1.25, 1000000]],
  ["strings and escapes", { s: 'quote " backslash \\ newline \n tab \t ctl \u0001 é 🪐' }],
  ["literals and empty containers", { t: true, f: false, n: null, a: [], o: {} }],
  ["unicode key order (UTF-16)", { b: 1, B: 2, a: 3, "é": 4, Z: 5 }],
];
out("canonical.json", {
  spec: "SPEC.md#canonical-json",
  decimals: CANONICAL_DECIMALS,
  vectors: canonicalCases.map(([name, input]) => ({ name, input, canonical: canonicalJson(input), resultHash: resultHash(input) })),
});

// ---- result commitments ----
const commitCases = [
  ["label job, simple values", { jobId: idFromLabel("planet-hunt/vector-0001"), resultHash: "ab".repeat(32), wallet: w("1"), salt: b32("5a") }],
  ["all-zero job and salt", { jobId: b32("0"), resultHash: "00".repeat(32), wallet: w("2"), salt: b32("0") }],
  ["all-ones", { jobId: b32("f"), resultHash: "ff".repeat(32), wallet: "0xFFfFfFffFFfffFFfFFfFFFFFffFFFffffFfFFFfF", salt: b32("f") }],
  ["checksummed wallet", { jobId: idFromLabel("planet-hunt/vector-0002"), resultHash: resultHash({ stars: [] }), wallet: "0x52908400098527886E0F7030069857D2E4169EE7", salt: idFromLabel("salt") }],
];
out("commit.json", {
  spec: "SPEC.md#result-commitment",
  abi: "bytes32 jobId, bytes32 resultHash, address wallet, bytes32 salt",
  vectors: commitCases.map(([name, input]) => ({ name, input, encoded: encodeCommit(input), commit: commitHash(input) })),
});

// ---- assignment ----
const nodes = ["1", "2", "3", "4", "5", "6", "7", "8"].map(w);
const assignCases = [
  ["pair from 8 wallets", { seed: idFromLabel("vector-seed-1"), jobId: idFromLabel("planet-hunt/vector-0001"), nodes, count: 2 }],
  ["same seed, other job", { seed: idFromLabel("vector-seed-1"), jobId: idFromLabel("planet-hunt/vector-0002"), nodes, count: 2 }],
  ["duplicates count once", { seed: idFromLabel("vector-seed-2"), jobId: idFromLabel("planet-hunt/vector-0001"), nodes: [w("1"), w("1"), w("2"), w("3")], count: 2 }],
];
const pair = assignNodes(assignCases[0][1]);
assignCases.push(["tiebreak: exclude the pair", { ...assignCases[0][1], count: 1, exclude: pair.selected }]);
out("assign.json", {
  spec: "SPEC.md#node-assignment",
  abi: "bytes32 seed, bytes32 jobId, address wallet",
  vectors: assignCases.map(([name, input]) => {
    const r = assignNodes(input);
    return { name, input, selected: r.selected, ranking: r.ranking, duplicates: r.duplicates };
  }),
});

// ---- votes ----
const signalId = idFromLabel("signal/vector-0001");
out("vote.json", {
  spec: "SPEC.md#sealed-votes",
  abi: "bytes32 domain, bytes32 signalId, uint8 choice, address voter, bytes32 salt",
  domain: VOTE_DOMAIN,
  choiceCodes: { transit: 1, not_transit: 2, unsure: 3 },
  vectors: ["transit", "not_transit", "unsure"].map((choice, i) => {
    const input = { signalId, choice, voter: w(String(i + 1)), salt: b32("7") };
    return { name: choice, input, commit: voteCommitHash(input) };
  }),
});

// ---- candidates ----
const candCases = [
  ["three finders, unsorted input", { tic: "1000001", period: "3.286", epoch: "1325.7412", depth: "412.4", finders: [w("2"), w("1"), w("3")] }],
  ["one finder", { tic: "2000002", period: "6.268", epoch: "1338.88", depth: "1500", finders: [w("9")] }],
  ["rounding at 9 decimals (half to even)", { tic: "1", period: "0.0000000015", epoch: "0.0000000025", depth: "12.3456789125", finders: [w("a"), w("b")] }],
  ["long period, big epoch", { tic: "18446744073709551615", period: "365.25", epoch: "3650.123456789", depth: "84", finders: [w("c")] }],
];
out("candidate.json", {
  spec: "SPEC.md#sealed-candidates",
  abi: "uint64 tic, uint256 period, uint256 epoch, uint256 depth, address[] finders",
  scale: 9,
  vectors: candCases.map(([name, input]) => {
    const e = encodeCandidateFields(input);
    return {
      name,
      input,
      fixed: { tic: e.tic.toString(), period: e.period.toString(), epoch: e.epoch.toString(), depth: e.depth.toString(), finders: e.finders },
      encoded: encodeCandidate(input),
      candidateHash: candidateHash(input),
    };
  }),
});
console.log("vectors written");
