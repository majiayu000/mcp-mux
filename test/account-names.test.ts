import { expect, test } from "bun:test";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { parseConfig } from "../src/config.ts";
import { text, tmp } from "./helpers.ts";

const cli = join(import.meta.dir, "../src/cli.ts");
const echo = join(import.meta.dir, "fixtures/echo-server.ts");
const names = ["__proto__", "constructor", "toString", "ordinary"];
const config = (accounts: string[]) => ({
  name: "synthetic", upstream: { command: process.execPath, args: [echo] },
  accounts: Object.fromEntries(accounts.map((n) => [n, { env: { WHO: n } }])),
});

test("parsed config retains every valid account name as an own enumerable property", () => {
  const cfg = parseConfig(JSON.parse(JSON.stringify(config(names))), {});
  expect(Object.keys(cfg.accounts)).toEqual(names);
  expect(Object.getPrototypeOf(cfg.accounts)).toBe(Object.prototype);
  for (const n of names) {
    expect(Object.hasOwn(cfg.accounts, n)).toBe(true);
    expect(cfg.accounts[n]).toMatchObject({ env: { WHO: n } });
  }
});

test("CLI status and serve include every configured account, even '__proto__' alone", async () => {
  const dir = await tmp("account-names");
  try {
    const path = join(dir, "config.json");
    for (const accounts of [names, ["__proto__"]]) {
      await writeFile(path, JSON.stringify(config(accounts)));
      const status = Bun.spawnSync([process.execPath, "--no-install", cli, "status", path]);
      expect(status.exitCode).toBe(0);
      expect(status.stdout.toString().trim().split("\n").map((line) => line.split("\t")[0])).toEqual(accounts);
      const client = new Client({ name: "test", version: "0" });
      try {
        await client.connect(new StdioClientTransport({
          command: process.execPath, args: ["--no-install", cli, "serve", path], stderr: "ignore",
        }));
        const { tools } = await client.listTools();
        const get = tools.find((t) => t.name === "get_env")!;
        expect(get.inputSchema.properties!.account).toMatchObject({ enum: accounts });
        for (const name of accounts) {
          const result = await client.callTool({ name: "get_env", arguments: { account: name, name: "WHO" } });
          expect(text(result)).toBe(name);
          expect(result._meta).toMatchObject({ "mcp-mux/account": name });
        }
        await expect(client.callTool({ name: "get_env", arguments: { account: "missing", name: "WHO" } })).rejects.toThrow("unknown account");
      } finally {
        await client.close();
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);

test("CLI login and logout reject inherited but unconfigured names before touching the store", async () => {
  const dir = await tmp("inherited-account");
  try {
    const path = join(dir, "config.json");
    const store = join(dir, "credentials.json");
    // Use an absent synthetic file; a rejected lookup must not create it.
    await writeFile(path, JSON.stringify({ ...config(["ordinary"]), store: { type: "file", path: store } }));
    const env = { ...process.env, MCP_MUX_STORE_KEY: Buffer.alloc(32, 7).toString("base64") };
    const actual = [];
    for (const cmd of ["login", "logout"]) {
      for (const n of ["__proto__", "constructor", "toString", "hasOwnProperty", "missing"]) {
        const result = Bun.spawnSync([process.execPath, "--no-install", cli, cmd, path, n], { env });
        actual.push({ cmd, n, exit: result.exitCode, unknown: result.stderr.toString().includes(`unknown account "${n}"; one of: ordinary`) });
      }
    }
    expect(actual).toEqual(["login", "logout"].flatMap((cmd) =>
      ["__proto__", "constructor", "toString", "hasOwnProperty", "missing"].map((n) => ({ cmd, n, exit: 1, unknown: true }))));
    expect(await Bun.file(store).exists()).toBe(false);
    // A configured prototype-like name still works; the lookup isn't a blacklist.
    await writeFile(path, JSON.stringify({ ...config(["constructor"]), store: { type: "file", path: store } }));
    const valid = Bun.spawnSync([process.execPath, "--no-install", cli, "logout", path, "constructor"], { env });
    expect(valid.exitCode).toBe(0);
    expect(valid.stderr.toString()).toContain('removed stored credentials for "constructor"');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);
