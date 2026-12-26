import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, parseConfig } from "../src/config.ts";

for (const field of ["command", "url", "cwd"] as const) {
  const fallback = field === "url" ? { url: "https://fixture.invalid" } : { command: "fixture", cwd: "/fixture" };
  for (const value of [false, true, 0, 42, [], ["https://fixture.invalid"], {}, { nested: "fixture" }]) {
    test(`rejects malformed effective ${field} ${JSON.stringify(value)}`, () => {
      const message = `account "a": "${field}" must be a string`;
      expect(() => parseConfig({ name: "x", upstream: { ...fallback, [field]: value }, accounts: { a: {} } } as never, {})).toThrow(message);
      expect(() => parseConfig({ name: "x", upstream: fallback, accounts: { a: { [field]: value } } } as never, {})).toThrow(message);
    });
  }
}

test("preserves effective overrides and expansion, including nullish/empty transport selectors", () => {
  const cfg = parseConfig({
    name: "x", upstream: { command: "fixture", cwd: "${DIR}" }, accounts: {
      local: {}, http: { command: "${EMPTY}", url: "${URL}", cwd: false }, nullable: { command: null, url: "${URL}" },
      override: { command: "other", cwd: "" },
    },
  } as never, { DIR: "/tmp/fixture", EMPTY: "", URL: "https://fixture.invalid" });
  expect(cfg.accounts.local).toEqual({ kind: "stdio", command: "fixture", args: [], env: {}, cwd: "/tmp/fixture" });
  expect(cfg.accounts.http).toEqual({ kind: "http", url: "https://fixture.invalid", headers: {}, oauth: undefined });
  expect(cfg.accounts.nullable).toEqual(cfg.accounts.http);
  expect(cfg.accounts.override).toMatchObject({ command: "other", cwd: "" });
  expect(parseConfig({name: "x", upstream: {command: 5}, accounts: {a: {command: "fixture"}}} as never, {}).accounts.a)
    .toMatchObject({ command: "fixture" });
  expect(() => parseConfig({ name: "x", accounts: { a: { command: "fixture", url: "https://fixture.invalid" } } }, {})).toThrow("not both");
});

test("JSON config rejects malformed selectors and cwd before upstream connection", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mux-scalar-shape-"));
  try {
    const path = join(dir, "config.json");
    for (const [field, fields] of [
      ["command", { command: 42 }],
      ["url", { command: join(dir, "nonexistent"), url: false }],
      ["cwd", { command: join(dir, "nonexistent"), cwd: ["fixture"] }],
    ] as const) {
      await writeFile(path, JSON.stringify({ name: "x", accounts: { a: fields } }));
      const message = `account "a": "${field}" must be a string`;
      await expect(loadConfig(path)).rejects.toThrow(message);
      const result = Bun.spawnSync([process.execPath, "--no-install", join(import.meta.dir, "../src/cli.ts"), "status", path]);
      expect(result.exitCode).toBe(1);
      expect(result.stdout.toString()).toBe("");
      expect(result.stderr.toString()).toBe(`[mcp-mux] fatal: ${message}\n`);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
