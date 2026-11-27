import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { commitHash } from "../src/commit";
import { idFromLabel } from "../src/hex";
import { A, run } from "./helpers";

const H = "ab".repeat(32);
const SALT = `0x${"5a".repeat(32)}`;

describe("cli: commitments", () => {
  let tmp: string;
  beforeAll(async () => {
    tmp = await mkdtemp(join(tmpdir(), "gaussia-match-"));
  });
  afterAll(async () => {
    await rm(tmp, { recursive: true, force: true });
  });

  it("commit with a given salt matches the library", async () => {
    const r = await run("commit", "--job-label", "job-1", "--result-hash", H, "--wallet", A, "--salt", SALT, "--json");
    expect(r.code).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.commit).toBe(commitHash({ jobId: idFromLabel("job-1"), resultHash: H, wallet: A, salt: SALT }));
    expect(out.saltGenerated).toBe(false);
  });

  it("commit without a salt generates one; verify passes, a wrong salt fails with exit 1", async () => {
    const c = JSON.parse((await run("commit", "--job-label", "job-1", "--result-hash", H, "--wallet", A, "--json")).stdout);
    expect(c.saltGenerated).toBe(true);
    const args = ["--job-label", "job-1", "--result-hash", H, "--wallet", A];
    const ok = await run("verify", "--commit", c.commit, ...args, "--salt", c.salt);
    expect(ok.code).toBe(0);
    expect(ok.stdout).toContain("PASS");
    const bad = await run("verify", "--commit", c.commit, ...args, "--salt", SALT);
    expect(bad.code).toBe(1);
    expect(bad.stdout).toContain("FAIL");
  });

  it("result-hash prints canonical JSON and the sha256; --result feeds commit", async () => {
    const f = join(tmp, "result.json");
    await writeFile(f, '{ "b": 2.50, "a": [1, 2] }');
    const r = await run("result-hash", f, "--json");
    const out = JSON.parse(r.stdout);
    expect(out.canonical).toBe('{"a":[1,2],"b":2.5}');
    const c = JSON.parse(
      (await run("commit", "--job-label", "j", "--result", f, "--wallet", A, "--salt", SALT, "--json")).stdout,
    );
    expect(c.resultHash).toBe(`0x${out.resultHash}`);
  });

  it("a result file with a duplicate key is refused (exit 2) instead of hashed", async () => {
    const f = join(tmp, "dup.json");
    await writeFile(f, '{ "tic": 1, "tic": 2 }');
    const r = await run("result-hash", f);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('duplicate key "tic"');
    const bom = join(tmp, "bom.json");
    await writeFile(bom, '\ufeff{"a":1}');
    expect((await run("result-hash", bom)).code).toBe(0);
  });

  it("usage errors exit 2", async () => {
    expect((await run("commit", "--wallet", A)).code).toBe(2);
    expect((await run("commit", "--job", "0x12", "--result-hash", H, "--wallet", A)).code).toBe(2);
    expect((await run("nope")).code).toBe(2);
    expect((await run("commit", "--bogus", "1")).code).toBe(2);
    expect((await run()).code).toBe(2);
    expect((await run("--help")).code).toBe(0);
  });
});
