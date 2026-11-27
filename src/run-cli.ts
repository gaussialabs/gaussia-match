import { readFile } from "node:fs/promises";
import { version } from "../package.json";
import { assignNodes } from "./assign";
import { candidateHash, encodeCandidateFields, fromFixed9 } from "./candidate";
import { canonicalJson, parseJsonStrict, resultHash } from "./canonical";
import { makeCommit, verifyReveal } from "./commit";
import { InputError, idFromLabel, toBytes32, toResultHash32 } from "./hex";
import { compareSignals, extractSignals } from "./tolerance";
import { makeVoteCommit, VOTE_CHOICES, type VoteChoice, verifyVoteReveal } from "./votes";

/** Exit codes. Documented in README "Exit codes". */
export const EXIT = { ok: 0, failed: 1, usage: 2 } as const;

class UsageError extends Error {}

const HELP = `gaussia-match ${version}
Blind two-node matching for Gaussia. Offline: nothing here talks to a network or a chain.

Usage
  gaussia-match commit --job <bytes32> --result-hash <hex> --wallet <addr> [--salt <bytes32>]
                                            commitment for one job result (random salt if none given)
  gaussia-match verify --commit <bytes32> --job <bytes32> --result-hash <hex> --wallet <addr> --salt <bytes32>
                                            does a reveal open a commitment?
  gaussia-match result-hash <result.json>   canonical JSON and its sha256 (the result_hash)
  gaussia-match assign --seed <bytes32> --job <bytes32> --nodes <nodes.json> [--count 2] [--exclude <addr>]...
                                            deterministic node selection for one job
  gaussia-match vote --signal <bytes32> --choice <transit|not_transit|unsure> --wallet <addr> [--salt <bytes32>] [--commit <bytes32>]
                                            sealed review vote: commitment, or check a reveal with --commit
  gaussia-match candidate --tic <id> --period <days> --epoch <btjd> --depth <ppm> --finder <addr>... [--seal <bytes32>]
                                            sealed candidate hash, or check a reveal against a seal with --seal
  gaussia-match compare <a.json> <b.json> --period-tol <days> --epoch-tol <days> --depth-tol <fraction>
                                            advisory: do two decoded results find the same signals within tolerances?

Inputs
  --job-label <text>      instead of --job: job id = keccak256(utf8(text))
  --result <file.json>    instead of --result-hash: hash this result file first
  --signal-label <text>   instead of --signal: signal id = keccak256(utf8(text))
  --nodes <file.json>     JSON array of wallets, or of objects with a "wallet" field

Options
  --json                  machine-readable output on stdout
  -h, --help              this help
  -v, --version           print the version

Exit codes
  0  ok, or the check passed
  1  a check failed (a reveal does not open its commitment, compare found signals without a partner)
  2  usage or input error

Spec: https://github.com/gaussialabs/gaussia-match/blob/main/SPEC.md
`;

const BOOL = new Set(["json", "help", "version"]);

interface Args {
  cmd: string | undefined;
  positional: string[];
  flags: Map<string, string[]>;
}

function parseArgs(argv: string[]): Args {
  const a: Args = { cmd: undefined, positional: [], flags: new Map() };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i] as string;
    let name: string | undefined;
    let value: string | undefined;
    if (t === "-h") name = "help";
    else if (t === "-v") name = "version";
    else if (t.startsWith("--")) {
      const eq = t.indexOf("=");
      name = eq === -1 ? t.slice(2) : t.slice(2, eq);
      if (eq !== -1) value = t.slice(eq + 1);
    }
    if (name === undefined) {
      if (a.cmd === undefined) a.cmd = t;
      else a.positional.push(t);
      continue;
    }
    if (BOOL.has(name)) {
      if (value !== undefined) throw new UsageError(`--${name} takes no value`);
      value = "true";
    } else if (value === undefined) {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) throw new UsageError(`--${name} needs a value`);
      value = next;
      i++;
    }
    const list = a.flags.get(name) ?? [];
    list.push(value);
    a.flags.set(name, list);
  }
  return a;
}

class Flags {
  constructor(
    private readonly f: Map<string, string[]>,
    allowed: string[],
  ) {
    const ok = new Set([...allowed, ...BOOL]);
    for (const k of f.keys()) if (!ok.has(k)) throw new UsageError(`unknown option --${k}`);
  }
  has(k: string): boolean {
    return this.f.has(k);
  }
  one(k: string): string | undefined {
    const v = this.f.get(k);
    if (v && v.length > 1) throw new UsageError(`--${k} given more than once`);
    return v?.[0];
  }
  need(k: string): string {
    const v = this.one(k);
    if (v === undefined) throw new UsageError(`missing --${k}`);
    return v;
  }
  all(k: string): string[] {
    return this.f.get(k) ?? [];
  }
}

interface Out {
  code: number;
  text: string;
  json: unknown;
}

async function readJsonFile(path: string): Promise<unknown> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (e) {
    throw new InputError(`cannot read ${path}: ${(e as Error).message}`);
  }
  try {
    return parseJsonStrict(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw);
  } catch (e) {
    if (e instanceof InputError) throw new InputError(`${path}: ${e.message}`);
    throw new InputError(`${path} is not valid JSON: ${(e as Error).message}`);
  }
}

function jobId(f: Flags): string {
  const hex = f.one("job");
  const label = f.one("job-label");
  if (hex !== undefined && label !== undefined) throw new UsageError("give --job or --job-label, not both");
  if (label !== undefined) return idFromLabel(label);
  if (hex === undefined) throw new UsageError("missing --job (or --job-label)");
  return toBytes32(hex, "--job");
}

async function resultHashArg(f: Flags): Promise<string> {
  const hex = f.one("result-hash");
  const file = f.one("result");
  if (hex !== undefined && file !== undefined) throw new UsageError("give --result-hash or --result, not both");
  if (file !== undefined) return resultHash(await readJsonFile(file));
  if (hex === undefined) throw new UsageError("missing --result-hash (or --result)");
  return toResultHash32(hex, "--result-hash").slice(2);
}

const rows = (r: [string, string][]): string => {
  const w = Math.max(...r.map(([k]) => k.length));
  return r.map(([k, v]) => `${k.padEnd(w)}  ${v}`).join("\n");
};

async function cmdCommit(a: Args): Promise<Out> {
  const f = new Flags(a.flags, ["job", "job-label", "result-hash", "result", "wallet", "salt"]);
  const generated = !f.has("salt");
  const c = makeCommit({
    jobId: jobId(f),
    resultHash: await resultHashArg(f),
    wallet: f.need("wallet"),
    salt: f.one("salt"),
  });
  const text = [
    rows([
      ["job", c.jobId],
      ["result", c.resultHash],
      ["wallet", c.wallet],
      ["salt", c.salt],
      ["commit", c.commit],
    ]),
    "",
    generated
      ? "Salt generated from the system CSPRNG. Keep it secret and keep it: you need it to reveal."
      : "Salt given on the command line.",
  ].join("\n");
  return { code: EXIT.ok, text, json: { ...c, saltGenerated: generated } };
}

async function cmdVerify(a: Args): Promise<Out> {
  const f = new Flags(a.flags, ["commit", "job", "job-label", "result-hash", "result", "wallet", "salt"]);
  const commit = toBytes32(f.need("commit"), "--commit");
  const reveal = { jobId: jobId(f), resultHash: await resultHashArg(f), wallet: f.need("wallet"), salt: f.need("salt") };
  const ok = verifyReveal(commit, reveal);
  const text = ok
    ? `PASS  the reveal opens commitment ${commit}`
    : `FAIL  the reveal does not open commitment ${commit}`;
  return { code: ok ? EXIT.ok : EXIT.failed, text, json: { commit, valid: ok } };
}

async function cmdResultHash(a: Args): Promise<Out> {
  new Flags(a.flags, []);
  const file = a.positional[0];
  if (!file || a.positional.length > 1) throw new UsageError("usage: gaussia-match result-hash <result.json>");
  const value = await readJsonFile(file);
  const canonical = canonicalJson(value);
  const hash = resultHash(value);
  const shown = canonical.length > 200 ? `${canonical.slice(0, 200)}… (${canonical.length} bytes)` : canonical;
  return {
    code: EXIT.ok,
    text: rows([
      ["file", file],
      ["canonical", shown],
      ["result_hash", hash],
    ]),
    json: { file, canonical, resultHash: hash },
  };
}

async function cmdAssign(a: Args): Promise<Out> {
  const f = new Flags(a.flags, ["seed", "job", "job-label", "nodes", "count", "exclude"]);
  const file = f.need("nodes");
  const raw = await readJsonFile(file);
  if (!Array.isArray(raw)) throw new InputError(`${file} must be a JSON array`);
  const nodes = raw.map((x, i) => {
    if (typeof x === "string") return x;
    if (x && typeof x === "object" && typeof (x as { wallet?: unknown }).wallet === "string") {
      return (x as { wallet: string }).wallet;
    }
    throw new InputError(`${file}[${i}] is neither a wallet string nor an object with a "wallet" field`);
  });
  const countRaw = f.one("count");
  const count = countRaw === undefined ? 2 : Number(countRaw);
  if (!Number.isInteger(count) || count < 1) throw new UsageError("--count must be a positive integer");
  const r = assignNodes({ seed: f.need("seed"), jobId: jobId(f), nodes, count, exclude: f.all("exclude") });
  const lines = [
    rows([
      ["seed", r.seed],
      ["job", r.jobId],
      ["eligible", String(r.ranking.length)],
      ["duplicates", r.duplicates.length ? r.duplicates.join(", ") : "none"],
      ["excluded", r.excluded.length ? r.excluded.join(", ") : "none"],
    ]),
    "",
    "rank  wallet                                      score",
    ...r.ranking.map((n, i) => `${String(i + 1).padStart(4)}  ${n.wallet}  ${n.score}${i < count ? "  selected" : ""}`),
  ];
  return { code: EXIT.ok, text: lines.join("\n"), json: r };
}

async function cmdVote(a: Args): Promise<Out> {
  const f = new Flags(a.flags, ["signal", "signal-label", "choice", "wallet", "salt", "commit"]);
  const hex = f.one("signal");
  const label = f.one("signal-label");
  if (hex !== undefined && label !== undefined) throw new UsageError("give --signal or --signal-label, not both");
  if (hex === undefined && label === undefined) throw new UsageError("missing --signal (or --signal-label)");
  const signalId = label !== undefined ? idFromLabel(label) : toBytes32(hex as string, "--signal");
  const choice = f.need("choice") as VoteChoice;
  if (!VOTE_CHOICES.includes(choice)) throw new UsageError(`--choice must be one of ${VOTE_CHOICES.join(", ")}`);
  const wallet = f.need("wallet");
  const commit = f.one("commit");
  if (commit !== undefined) {
    const salt = f.need("salt");
    const ok = verifyVoteReveal(commit, { signalId, choice, voter: wallet, salt });
    return {
      code: ok ? EXIT.ok : EXIT.failed,
      text: ok ? `PASS  the vote reveal opens commitment ${commit}` : `FAIL  the vote reveal does not open commitment ${commit}`,
      json: { commit: toBytes32(commit, "--commit"), valid: ok },
    };
  }
  const generated = !f.has("salt");
  const v = makeVoteCommit({ signalId, choice, voter: wallet, salt: f.one("salt") });
  const text = [
    rows([
      ["signal", v.signalId],
      ["choice", v.choice],
      ["voter", v.voter],
      ["salt", v.salt],
      ["commit", v.commit],
    ]),
    "",
    generated ? "Salt generated from the system CSPRNG. Keep it secret until the reveal phase." : "Salt given on the command line.",
  ].join("\n");
  return { code: EXIT.ok, text, json: { ...v, saltGenerated: generated } };
}

async function cmdCandidate(a: Args): Promise<Out> {
  const f = new Flags(a.flags, ["tic", "period", "epoch", "depth", "finder", "seal"]);
  const finders = f.all("finder").flatMap((x) => x.split(",")).map((x) => x.trim()).filter(Boolean);
  if (finders.length === 0) throw new UsageError("missing --finder (repeat it, or give a comma-separated list)");
  const c = { tic: f.need("tic"), period: f.need("period"), epoch: f.need("epoch"), depth: f.need("depth"), finders };
  const e = encodeCandidateFields(c);
  const hash = candidateHash(c);
  const fixed = {
    tic: e.tic.toString(),
    period: e.period.toString(),
    epoch: e.epoch.toString(),
    depth: e.depth.toString(),
    finders: e.finders,
  };
  const table = rows([
    ["tic", fixed.tic],
    ["period", `${fixed.period}  (${fromFixed9(e.period)} d)`],
    ["epoch", `${fixed.epoch}  (${fromFixed9(e.epoch)} BTJD)`],
    ["depth", `${fixed.depth}  (${fromFixed9(e.depth)} ppm)`],
    ["finders", e.finders.join(", ")],
    ["hash", hash],
  ]);
  const seal = f.one("seal");
  if (seal === undefined) return { code: EXIT.ok, text: table, json: { ...fixed, scale: 9, candidateHash: hash } };
  const sealHex = toBytes32(seal, "--seal");
  const ok = sealHex === hash;
  return {
    code: ok ? EXIT.ok : EXIT.failed,
    text: `${table}\n\n${ok ? "PASS  matches seal" : "FAIL  does not match seal"} ${sealHex}`,
    json: { ...fixed, scale: 9, candidateHash: hash, seal: sealHex, valid: ok },
  };
}

function tolArg(f: Flags, k: string): number {
  const v = Number(f.need(k));
  if (!Number.isFinite(v) || v < 0) throw new UsageError(`--${k} must be a non-negative number`);
  return v;
}

async function cmdCompare(a: Args): Promise<Out> {
  const f = new Flags(a.flags, ["period-tol", "epoch-tol", "depth-tol"]);
  const [fa, fb] = a.positional;
  if (!fa || !fb || a.positional.length > 2) {
    throw new UsageError("usage: gaussia-match compare <a.json> <b.json> --period-tol <d> --epoch-tol <d> --depth-tol <f>");
  }
  const tol = { period: tolArg(f, "period-tol"), epoch: tolArg(f, "epoch-tol"), depthRel: tolArg(f, "depth-tol") };
  const ra = await readJsonFile(fa);
  const rb = await readJsonFile(fb);
  const sa = extractSignals(ra);
  const sb = extractSignals(rb);
  const rep = compareSignals(sa, sb, tol);
  const ha = resultHash(ra);
  const hb = resultHash(rb);
  const n = (k: number) => `${k} signal${k === 1 ? "" : "s"}`;
  const fmt = (x: number) => (x === 0 ? "0" : x.toPrecision(3));
  const lines = [
    rows([
      ["a", `${fa}  (${n(sa.length)}, result_hash ${ha.slice(0, 12)}…)`],
      ["b", `${fb}  (${n(sb.length)}, result_hash ${hb.slice(0, 12)}…)`],
      ["hashes", ha === hb ? "equal: this job would verify" : "differ: this job would go to a tiebreak"],
      ["tolerance", `period ${tol.period} d, epoch ${tol.epoch} d, depth ${tol.depthRel * 100}%`],
    ]),
    "",
    ...rep.matched.map((m) => {
      const s = sa[m.a] as { tic: number; period: number };
      return `  MATCH  tic ${s.tic} P=${s.period}  dP=${fmt(m.delta.period)} d  dT0=${fmt(m.delta.epoch)} d (${m.delta.cycles} cycles)  dDepth=${fmt(m.delta.depthRel * 100)}%`;
    }),
    ...rep.onlyA.map((i) => `  ONLY A tic ${sa[i]?.tic} P=${sa[i]?.period}`),
    ...rep.onlyB.map((i) => `  ONLY B tic ${sb[i]?.tic} P=${sb[i]?.period}`),
    "",
    `${rep.agree ? "AGREE" : "DIFFER"}  ${rep.matched.length} matched, ${rep.onlyA.length} only in a, ${rep.onlyB.length} only in b (advisory: only equal result hashes verify a job)`,
  ];
  return {
    code: rep.agree ? EXIT.ok : EXIT.failed,
    text: lines.join("\n"),
    json: { ...rep, resultHashA: ha, resultHashB: hb, hashesEqual: ha === hb },
  };
}

const COMMANDS: Record<string, (a: Args) => Promise<Out>> = {
  commit: cmdCommit,
  verify: cmdVerify,
  "result-hash": cmdResultHash,
  assign: cmdAssign,
  vote: cmdVote,
  candidate: cmdCandidate,
  compare: cmdCompare,
};

/** Run the CLI. Returns the exit code; never calls process.exit. */
export async function main(argv: string[]): Promise<number> {
  let json = argv.includes("--json");
  try {
    const a = parseArgs(argv);
    json = a.flags.has("json");
    if (a.flags.has("version")) {
      process.stdout.write(`${version}\n`);
      return EXIT.ok;
    }
    if (a.flags.has("help") || a.cmd === undefined) {
      process.stdout.write(HELP);
      return a.cmd === undefined && !a.flags.has("help") ? EXIT.usage : EXIT.ok;
    }
    const run = COMMANDS[a.cmd];
    if (!run) throw new UsageError(`unknown command "${a.cmd}". Run gaussia-match --help`);
    const out = await run(a);
    process.stdout.write(json ? `${JSON.stringify(out.json, null, 2)}\n` : `${out.text}\n`);
    return out.code;
  } catch (e) {
    if (e instanceof UsageError || e instanceof InputError) {
      if (json) process.stdout.write(`${JSON.stringify({ error: e.message }, null, 2)}\n`);
      else process.stderr.write(`error: ${e.message}\n`);
      return EXIT.usage;
    }
    throw e;
  }
}
