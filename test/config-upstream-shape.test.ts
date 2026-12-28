import { expect, test } from "bun:test";
import { parseConfig } from "../src/config.ts";

for (const upstream of [[], [{ command: "fixture" }], "", "fixture", 0, 42, false, true]) {
  test(`reports malformed shared upstream ${JSON.stringify(upstream)}`, () => {
    expect(() => parseConfig({name: "sample", upstream, accounts: {a: {command: "fixture"}}} as never, {}))
      .toThrow('config "upstream" must be an object');
  });
}

test("omitted, null and empty shared upstream retain account-local configuration", () => {
  const expected = {name: "sample", accounts: {a: {kind: "stdio" as const, command: "fixture", args: [], env: {}, cwd: undefined}}, store: undefined};
  for (const upstream of [undefined, null, {}]) {
    expect(parseConfig({name: "sample", upstream, accounts: {a: {command: "fixture"}}} as never, {})).toEqual(expected);
  }
});

test("valid shared upstream retains merge and explicit account order", () => {
  const cfg = parseConfig({ name: "sample", upstream: {command: "fixture", args: ["shared"], cwd: "${DIR}"}, accounts: {z: {}, a: {args: []}}}, {DIR: "/fixture"});
  expect(Object.keys(cfg.accounts)).toEqual(["z", "a"]);
  expect(cfg.accounts.z).toMatchObject({kind:"stdio", command:"fixture", args:["shared"], cwd:"/fixture"});
  expect(cfg.accounts.a).toMatchObject({kind:"stdio", command:"fixture", args:[], cwd:"/fixture"});
});
