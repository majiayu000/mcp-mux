import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { rm } from "node:fs/promises";
import { startMockOAuthServer } from "../examples/mock-oauth-server.ts";
import { parseConfig, type HttpAccount } from "../src/config.ts";
import { checkAccounts, storeKey } from "../src/mux.ts";
import { login } from "../src/oauth.ts";
import { EncryptedFileStore } from "../src/store.ts";
import { tmp } from "./helpers.ts";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";

const tool = (name: string): Tool => ({ name, inputSchema: { type: "object" } });

for (const [name, pages] of [
  ["single page", [[tool("whoami"), tool("search_mail")]]],
  ["two pages", [[tool("whoami")], [tool("search_mail")]]],
  ["empty intermediate page", [[tool("whoami")], [], [tool("search_mail")]]],
  ["empty inventory", [[]]],
] as const) {
  test(`login and status agree on complete inventory: ${name}`, async () => {
    const mock = startMockOAuthServer({ toolPages: pages.map((p) => [...p]) });
    const dir = await tmp("oauth-pages");
    try {
      const cfg = parseConfig({ name: "mail", upstream: { url: mock.url, oauth: {} },
        accounts: { a: { oauth: { authorizeParams: { login_hint: "alice@work.example" } } } } });
      const store = new EncryptedFileStore(join(dir, "creds.json"), randomBytes(32).toString("base64"));
      const result = await login({ account: cfg.accounts.a as HttpAccount, key: storeKey("mail", "a"), store,
        open: async (u) => { await fetch(u, { redirect: "follow" }); } });
      const count = pages.flat().length;
      const cursors = pages.map((_, i) => i === 0 ? null : String(i));
      expect(result).toEqual({ tools: count });
      expect(mock.stats.listCursors).toEqual(cursors);
      expect(await checkAccounts(cfg, (a) => a, store)).toEqual([{ account: "a", ok: true, tools: count }]);
      expect(mock.stats.listCursors).toEqual([...cursors, ...cursors]);
      expect(mock.stats.codeExchanges).toBe(1);
    } finally {
      mock.stop();
      await rm(dir, { recursive: true, force: true });
    }
  });
}

test("login fails rather than reporting a verified inventory when a later page fails", async () => {
  const mock = startMockOAuthServer({ toolPages: [[tool("whoami")], [tool("search_mail")]], failToolPage: 1 });
  const dir = await tmp("oauth-pages-fail");
  try {
    const cfg = parseConfig({ name: "mail", upstream: { url: mock.url, oauth: {} },
      accounts: { a: { oauth: { authorizeParams: { login_hint: "alice@work.example" } } } } });
    const store = new EncryptedFileStore(join(dir, "creds.json"), randomBytes(32).toString("base64"));
    await expect(login({ account: cfg.accounts.a as HttpAccount, key: storeKey("mail", "a"), store,
      open: async (u) => { await fetch(u, { redirect: "follow" }); } })).rejects.toThrow("later tool page failed");
    expect(mock.stats.listCursors).toEqual([null, "1"]);
    expect(mock.stats.codeExchanges).toBe(1);
    expect(await checkAccounts(cfg, (a) => a, store)).toEqual([
      { account: "a", ok: false, error: expect.stringContaining("later tool page failed") },
    ]);
    expect(mock.stats.listCursors).toEqual([null, "1", null, "1"]);
  } finally {
    mock.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

for (const failToolPage of [undefined, 1]) {
  test(`CLI login --no-browser reports ${failToolPage === undefined ? "all pages" : "later-page failure"}`, async () => {
    const mock = startMockOAuthServer({ toolPages: [[tool("whoami")], [tool("search_mail")]], failToolPage });
    const dir = await tmp("oauth-cli-pages");
    try {
      const config = join(dir, "config.json");
      await Bun.write(config, JSON.stringify({ name: "mail", upstream: { url: mock.url, oauth: {} },
        accounts: { a: { oauth: { authorizeParams: { login_hint: "alice@work.example" } } } },
        store: { type: "file", path: join(dir, "creds.json") } }));
      const cli = join(import.meta.dir, "../src/cli.ts");
      const proc = Bun.spawn([process.execPath, "--no-install", cli, "login", config, "a", "--no-browser"], {
        stdout: "pipe", stderr: "pipe", env: { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, MCP_MUX_STORE_KEY: randomBytes(32).toString("base64") },
      });
      const killer = setTimeout(() => proc.kill(), 8_000);
      try {
        const stdout = new Response(proc.stdout).text();
        let stderr = "", visited = false;
        const decoder = new TextDecoder();
        for await (const chunk of proc.stderr) {
          stderr += decoder.decode(chunk, { stream: true });
          const match = stderr.match(/\n(http:\/\/127\.0\.0\.1:\d+\/authorize\?[^\r\n]+)\r?\n/);
          if (match && !visited) {
            const url = new URL(match[1]!);
            expect(url.origin).toBe(new URL(mock.url).origin);
            visited = true;
            await fetch(url, { redirect: "follow" });
          }
        }
        stderr += decoder.decode();
        expect(visited).toBe(true);
        expect(await stdout).toBe("");
        expect(await proc.exited).toBe(failToolPage === undefined ? 0 : 1);
        const summary = stderr.split(/\r?\n/).filter((line) => line.startsWith("[mcp-mux]")).join("\n");
        if (failToolPage === undefined) {
          expect(summary).toContain('logged in "a" (2 tools available)');
        } else {
          expect(summary).toContain("later tool page failed");
          expect(summary).not.toContain('logged in "a"');
        }
        expect(mock.stats.listCursors).toEqual([null, "1"]);
      } finally {
        clearTimeout(killer);
        proc.kill();
        await proc.exited;
      }
    } finally {
      mock.stop();
      await rm(dir, { recursive: true, force: true });
    }
  }, 10_000);
}
