import { expect, test } from "bun:test";
import { parseConfig } from "../src/config.ts";

for (const accounts of [null, [{ command: "fixture" }], "example", 42, true]) {
  test(`rejects non-object account map ${JSON.stringify(accounts)}`, () => {
    expect(() => parseConfig({ name: "x", upstream: { command: "fixture" }, accounts } as never, {}))
      .toThrow('config "accounts" must be an object');
  });
}

for (const a of [null, [], ["fixture"], "", "fixture", 0, true]) {
  test(`rejects non-object account override ${JSON.stringify(a)}`, () => {
    expect(() => parseConfig({ name: "x", upstream: { command: "fixture" }, accounts: { a } } as never, {}))
      .toThrow('account "a" must be an object');
  });
}

test("preserves empty overrides and explicit account order", () => {
  const cfg = parseConfig({ name: "x", upstream: { command: "fixture", args: ["one"] }, accounts: { z: {}, a: { args: [] } } }, {});
  expect(Object.keys(cfg.accounts)).toEqual(["z", "a"]);
  expect(cfg.accounts.z).toMatchObject({ kind: "stdio", command: "fixture", args: ["one"] });
  expect(cfg.accounts.a).toMatchObject({ kind: "stdio", command: "fixture", args: [] });
  expect(() => parseConfig({ name: "x", accounts: {} } as never, {})).toThrow("config has no accounts");
});
