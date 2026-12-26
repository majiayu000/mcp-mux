import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, parseConfig } from "../src/config.ts";

const transports = [
  { field: "env", upstream: { command: "synthetic-unused" }, kind: "stdio" },
  { field: "headers", upstream: { url: "https://fixture.invalid" }, kind: "http" },
] as const;

for (const { field, upstream, kind } of transports) {
  const message = `account "fixture": "${field}" must be an object of strings`;
  for (const value of ["", "text", [], ["text"], false, 0, 42, true, { K: 1 }, { K: null }, { K: [] }, { K: { nested: "value" } }]) {
    test(`${kind} rejects malformed ${field} ${JSON.stringify(value)} despite coercive merge`, () => {
      expect(() => parseConfig({
        name: "x", upstream: { ...upstream, [field]: value }, accounts: { fixture: {} },
      } as never, {})).toThrow(message);
      expect(() => parseConfig({
        name: "x", upstream: { ...upstream, [field]: { A: "base" } }, accounts: { fixture: { [field]: value } },
      } as never, {})).toThrow(message);
    });
  }

  test(`${kind} preserves merged map overrides, expansion, nullish defaults and effective values`, () => {
    const shared = { ...upstream, [field]: { A: "base", B: "${TOKEN}", C: "stay" } };
    const cfg = parseConfig({
      name: "x", upstream: shared, accounts: { fixture: { [field]: { A: "", D: "added" } }, fallback: { [field]: null }, absent: {} },
    } as never, { TOKEN: "two words" });
    expect(cfg.accounts.fixture).toMatchObject({ kind, [field]: { A: "", B: "two words", C: "stay", D: "added" } });
    for (const name of ["fallback", "absent"]) {
      expect(cfg.accounts[name]).toMatchObject({ kind, [field]: { A: "base", B: "two words", C: "stay" } });
    }
    expect(parseConfig({ name: "x", upstream: { ...upstream, [field]: { K: 1 } }, accounts: { fixture: { [field]: { K: "corrected" } } } } as never, {}).accounts.fixture)
      .toMatchObject({ kind, [field]: { K: "corrected" } });
    expect(parseConfig({ name: "x", upstream: { ...upstream, [field]: null }, accounts: { fixture: {} } } as never, {}).accounts.fixture)
      .toMatchObject({ kind, [field]: {} });
  });
}

test("validates the selected transport after expanding command and URL fields", () => {
  const cases = [
    { command: "synthetic-unused", url: "${EMPTY}", env: ["malformed"] },
    { command: "${EMPTY}", url: "https://fixture.invalid", headers: ["malformed"] },
  ];
  for (const [i, fields] of cases.entries()) {
    const field = i === 0 ? "env" : "headers";
    expect(() => parseConfig({ name: "x", accounts: { fixture: fields } } as never, { EMPTY: "" }))
      .toThrow(`account "fixture": "${field}" must be an object of strings`);
  }
});

test("maps irrelevant to the selected transport do not become new validation errors", () => {
  const cfg = parseConfig({ name: "x", accounts: {
    local: { command: "synthetic-unused", headers: ["irrelevant"] },
    remote: { url: "https://fixture.invalid", env: ["irrelevant"] },
  } } as never, {});
  expect(cfg.accounts.local).toMatchObject({ kind: "stdio", env: {} });
  expect(cfg.accounts.remote).toMatchObject({ kind: "http", headers: {} });
});

test("loadConfig rejects malformed map values in actual JSON input", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mux-map-shape-"));
  try {
    const path = join(dir, "config.json");
    for (const { field, upstream } of transports) {
      await writeFile(path, JSON.stringify({ name: "x", upstream, accounts: { fixture: { [field]: ["malformed"] } } }));
      await expect(loadConfig(path)).rejects.toThrow(`account "fixture": "${field}" must be an object of strings`);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
