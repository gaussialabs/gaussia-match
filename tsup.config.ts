import { defineConfig } from "tsup";

export default defineConfig([
  {
    // The library: ESM + CJS with types. No Node built-ins, so it also runs in
    // browsers and edge runtimes. Salts use Web Crypto (globalThis.crypto).
    entry: { index: "src/index.ts" },
    format: ["esm", "cjs"],
    dts: true,
    sourcemap: true,
    clean: false,
    splitting: false,
    target: "es2022",
    outDir: "dist",
    platform: "neutral",
    external: ["viem"],
  },
  {
    // The CLI (Node). src/cli.ts starts with a shebang; esbuild keeps it.
    entry: { cli: "src/cli.ts" },
    format: ["esm"],
    dts: false,
    sourcemap: true,
    clean: false,
    splitting: false,
    target: "es2022",
    outDir: "dist",
    platform: "node",
    external: ["viem"],
  },
]);
