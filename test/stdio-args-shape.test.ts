import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseConfig } from "../src/config.ts";

const malformed = ["", "fixture.ts", false, 42, {}, [null], ["one", 2], [["one"]]];
for (const args of malformed) {
  test(`rejects non-string-array effective stdio args ${JSON.stringify(args)}`, () => {
    const message = 'account "a": "args" must be an array of strings';
    const shared = { name: "x", upstream: { command: "fixture", args }, accounts: { a: {} } };
    const override = { name: "x", upstream: { command: "fixture", args: ["one"] }, accounts: { a: { args } } };
    expect(() => parseConfig(shared as never, {})).toThrow(message);
    expect(() => parseConfig(override as never, {})).toThrow(message);
  });
}

test("valid or absent args retain override, expansion, order and nullish default semantics", () => {
  const raw = {
    name: "x", upstream: { command: "fixture", args: ["one", "${VALUE}", ""] },
    accounts: { shared: {}, override: { args: ["two", "two"] }, empty: { args: [] }, defaulted: { args: null } },
  };
  const cfg = parseConfig(raw as never, { VALUE: "two words" });
  expect(cfg.accounts.shared).toMatchObject({ args: ["one", "two words", ""] });
  expect(cfg.accounts.override).toMatchObject({ args: ["two", "two"] });
  expect(cfg.accounts.empty).toMatchObject({ args: [] });
  expect(cfg.accounts.defaulted).toMatchObject({ args: [] });
  expect(parseConfig({ name: "x", upstream: { command: "fixture" }, accounts: { a: {} } }, {}).accounts.a)
    .toMatchObject({ args: [] });
  expect(parseConfig({ name: "x", upstream: { command: "fixture", args: "bad" }, accounts: { a: { args: [] } } } as never, {}).accounts.a)
    .toMatchObject({ args: [] });
});

test("status rejects invalid args during config loading before contacting an upstream", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mux-args-shape-"));
  try {
    const path = join(dir, "config.json");
    // Deliberately nonexistent synthetic command: no process or remote server can be invoked.
    await writeFile(path, JSON.stringify({ name: "x", upstream: { command: join(dir, "nonexistent"), args: [3] }, accounts: { a: {} } }));
    const cli = join(import.meta.dir, "../src/cli.ts");
    const result = Bun.spawnSync([process.execPath, "--no-install", cli, "status", path]);
    expect(result.exitCode).toBe(1);
    expect(result.stdout.toString()).toBe("");
    expect(result.stderr.toString()).toBe('[mcp-mux] fatal: account "a": "args" must be an array of strings\n');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("rejects typed sparse arrays instead of passing missing string arguments", () => {
  const sparse = new Array<string>(1);
  const sparseTail = ["one"];
  sparseTail.length = 2;
  const message = 'account "a": "args" must be an array of strings';
  for (const args of [sparse, sparseTail]) {
    expect(() => parseConfig({ name: "x", upstream: { command: "fixture", args }, accounts: { a: {} } }, {}))
      .toThrow(message);
    expect(() => parseConfig({ name: "x", upstream: { command: "fixture", args: ["one"] }, accounts: { a: { args } } }, {}))
      .toThrow(message);
  }
});

test("HTTP account args remain irrelevant to its transport", () => {
  const cfg = parseConfig({ name: "x", upstream: { url: "https://fixture.invalid", args: new Array<string>(1) }, accounts: { a: {} } }, {});
  expect(cfg.accounts.a).toEqual({ kind: "http", url: "https://fixture.invalid", headers: {}, oauth: undefined });
});
