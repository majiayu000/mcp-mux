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
