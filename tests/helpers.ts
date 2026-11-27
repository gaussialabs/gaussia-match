import { vi } from "vitest";
import { main } from "../src/run-cli";

/** Run the CLI in-process and capture stdout, stderr and the exit code. */
export async function run(...argv: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = "";
  let stderr = "";
  const o = vi.spyOn(process.stdout, "write").mockImplementation((s) => {
    stdout += String(s);
    return true;
  });
  const e = vi.spyOn(process.stderr, "write").mockImplementation((s) => {
    stderr += String(s);
    return true;
  });
  try {
    const code = await main(argv);
    return { code, stdout, stderr };
  } finally {
    o.mockRestore();
    e.mockRestore();
  }
}

/** Left-pad a hex value (without 0x) to one 32-byte ABI word. */
export const word = (hex: string): string => hex.replace(/^0x/, "").toLowerCase().padStart(64, "0");

export const A = "0x1111111111111111111111111111111111111111";
export const B = "0x2222222222222222222222222222222222222222";
export const C = "0x3333333333333333333333333333333333333333";
export const D = "0x4444444444444444444444444444444444444444";
export const E = "0x5555555555555555555555555555555555555555";
