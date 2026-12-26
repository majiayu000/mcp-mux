import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

function checkUsage(args: string[], exitCode: number) {
  const result = Bun.spawnSync([process.execPath, "--no-install", cli, ...args]);
  expect(result.stdout.toString()).toBe("");
  expect(result.stderr.toString()).toStartWith("usage:");
  expect(result.exitCode).toBe(exitCode);
}

test("explicit help does not load a configuration", () => {
  checkUsage(["--help"], 0);
  checkUsage(["-h"], 0);
  checkUsage(["serve", "--help"], 0);
  checkUsage(["status", "-h"], 0);
});

test("missing commands and configuration paths are usage errors", () => {
  checkUsage([], 2);
  checkUsage(["serve"], 2);
  checkUsage(["status"], 2);
  checkUsage(["unknown"], 2);
});

test("unknown commands and superfluous arguments are usage errors before config loading", async () => {
  const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "mux-cli-usage-"));
  try {
    const missing = join(dir, "absent.json");
    const malformed = join(dir, "malformed.json");
    await writeFile(malformed, "{");
    for (const path of [missing, malformed]) {
      for (const args of [
        ["unknown", path],
        ["serve", path, "unexpected"],
        ["status", path, "unexpected"],
        ["login", path, "a", "unexpected"],
        ["logout", path, "a", "unexpected"],
        ["serve", path, "--no-browser"],
        ["status", path, "--no-browser"],
        ["logout", path, "a", "--no-browser"],
      ]) {
        checkUsage(args, 2);
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("valid command argument shapes still load config; account diagnostics remain precise", async () => {
  const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "mux-cli-valid-"));
  try {
    const missing = join(dir, "absent.json");
    for (const args of [
      ["serve", missing],
      ["status", missing],
      ["login", missing, "a"],
      ["login", missing, "a", "--no-browser"],
      ["--no-browser", "login", missing, "a"],
      ["logout", missing, "a"],
    ]) {
      const result = Bun.spawnSync([process.execPath, "--no-install", cli, ...args]);
      expect(result.stdout.toString()).toBe("");
      expect(result.stderr.toString()).toContain("config not found:");
      expect(result.exitCode).toBe(1);
    }
    const config = join(dir, "config.json");
    // The fixture command is never launched: all cases fail account selection
    // or the OAuth requirement before any upstream or store access.
    await writeFile(config, JSON.stringify({ name: "sample", accounts: { a: { command: "unused-synthetic-command" } } }));
    for (const [args, message] of [
      [["login", config], "login needs an account name; one of: a"],
      [["logout", config], "logout needs an account name; one of: a"],
      [["login", config, "missing"], 'unknown account "missing"; one of: a'],
      [["logout", config, "missing"], 'unknown account "missing"; one of: a'],
      [["login", config, "a", "--no-browser"], 'account "a" is not an OAuth'],
    ] as const) {
      const result = Bun.spawnSync([process.execPath, "--no-install", cli, ...args]);
      expect(result.stdout.toString()).toBe("");
      expect(result.stderr.toString()).toContain(message);
      expect(result.exitCode).toBe(1);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
