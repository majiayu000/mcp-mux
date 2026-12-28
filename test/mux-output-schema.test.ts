import { expect, test } from "bun:test";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ListToolsResultSchema, type CallToolResult, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { parseConfig } from "../src/config.ts";
import { buildMux, connectAccount } from "../src/mux.ts";
import { clientFor, tmp } from "./helpers.ts";

const fixture = join(import.meta.dir, "fixtures/paged-server.ts");
type Schema = NonNullable<Tool["outputSchema"]>;
const tool = (name: string, outputSchema: Schema): Tool => ({ name, inputSchema: { type: "object" }, outputSchema });
const result = (name: string, value: Record<string, unknown>): CallToolResult => ({
  content: [{ type: "text", text: name }], structuredContent: value,
});

async function run(tools: Tool[], outputs: Record<string, CallToolResult>) {
  const dir = await tmp("output-schema");
  const settings = join(dir, "settings.json");
  let mux: Awaited<ReturnType<typeof buildMux>> | undefined;
  let client: Awaited<ReturnType<typeof clientFor>> | undefined;
  try {
    // Separate pages exercise the complete upstream tool inventory.
    await writeFile(settings, JSON.stringify({ pages: tools.map((t) => [t]), outputs, trace: join(dir, "trace") }));
    const cfg = parseConfig({ name: "output-schema", upstream: { command: "bun", args: [fixture, settings] }, accounts: { a: {} } });
    mux = await buildMux(cfg);
    client = await clientFor(mux);
    // Request the advertised schemas without populating the downstream SDK's independent schema cache.
    const listed = await client.request({ method: "tools/list" }, ListToolsResultSchema);
    expect(listed.tools.map((t) => t.outputSchema)).toEqual(tools.map((t) => t.outputSchema));
    const results: CallToolResult[] = [];
    for (const t of tools) {
      const called = await client.callTool({ name: t.name, arguments: { account: "a" } });
      results.push(called as CallToolResult);
    }
    return results;
  } finally {
    await client?.close();
    await mux?.close();
    await rm(dir, { recursive: true, force: true });
  }
}

function schema(field: string, id?: string): Schema {
  return { type: "object", ...(id === undefined ? {} : { $id: id }), properties: { [field]: { type: "string" } }, required: [field] };
}

for (const mode of ["shared ID", "distinct IDs", "identical schemas", "no IDs"] as const) {
  for (const reverse of [false, true]) {
    test(`independent schema definitions (${mode}, reverse: ${reverse})`, async () => {
      const firstId = mode === "no IDs" ? undefined : "https://example.invalid/weather";
      const secondId = mode === "distinct IDs" ? "https://example.invalid/population" : firstId;
      const field = mode === "identical schemas" ? "city" : "country";
      const tools = [tool("weather", schema("city", firstId)), tool("population", schema(field, secondId))];
      const outputs = {
        weather: result("weather", { city: "Paris" }),
        population: result("population", { [field]: "France" }),
      };
      if (reverse) tools.reverse();
      const called = await run(tools, outputs);
      expect(called).toEqual(tools.map((t) => ({
        ...outputs[t.name as keyof typeof outputs], _meta: { "mcp-mux/account": "a" },
      })));
    });
  }
}

test("keeps each schema's local pointer and relative/absolute resource references", async () => {
  const id = "https://example.invalid/geography/root.json";
  const scoped = (field: string): Schema => ({
    type: "object", $id: id, required: [field, "label", "alias"],
    properties: {
      [field]: { $ref: "#/definitions/value" },
      label: { $ref: "label.json" },
      alias: { $ref: id + "#/definitions/value" },
    },
    definitions: { value: { type: "string" }, label: { $id: "label.json", type: "string" } },
  });
  const tools = [tool("weather", scoped("city")), tool("population", scoped("country"))];
  const outputs = {
    weather: result("weather", { city: "Paris", label: "capital", alias: "Paris" }),
    population: result("population", { country: "France", label: "nation", alias: "France" }),
  };
  const called = await run(tools, outputs);
  expect(called).toEqual(tools.map((t) => ({
    ...outputs[t.name as keyof typeof outputs], _meta: { "mcp-mux/account": "a" },
  })));
});

test("normal validation still rejects an invalid result through a referenced property", async () => {
  const checked: Schema = {
    type: "object", $id: "https://example.invalid/checked", required: ["label"],
    properties: { label: { $ref: "#/definitions/label" } },
    definitions: { label: { type: "string", format: "date" } },
  };
  const [called] = await run([tool("checked", checked)], { checked: result("checked", { label: "not a date" }) });
  expect(called?.isError).toBe(true);
  expect(called?.structuredContent).toBeUndefined();
  expect(called?.content[0]).toMatchObject({ type: "text", text: expect.stringContaining("Structured content does not match") });
});


test("a refreshed inventory compiles the changed definition at the same resource ID", async () => {
  const dir = await tmp("refresh-output-schema");
  const settings = join(dir, "settings.json");
  const id = "https://example.invalid/geography";
  const save = async (field: string, value: string) => {
    const entry = { tool: tool("geography", schema(field, id)), output: result("geography", { [field]: value }) };
    await writeFile(settings, JSON.stringify(entry));
    return entry;
  };
  const cfg = parseConfig({ name: "refresh-output", upstream: {
    command: "bun", args: [join(import.meta.dir, "fixtures/refresh-output-server.ts"), settings],
  }, accounts: { a: {} } });
  let client: Awaited<ReturnType<typeof connectAccount>> | undefined;
  try {
    await save("city", "Paris");
    client = await connectAccount(cfg.name, "a", cfg.accounts.a!);
    for (const [field, value] of [["city", "Paris"], ["country", "France"], ["city", "Lyon"]] as const) {
      const entry = await save(field, value);
      expect((await client.listTools()).tools).toEqual([entry.tool]);
      expect(await client.callTool({ name: "geography" })).toEqual(entry.output);
    }
  } finally {
    await client?.close();
    await rm(dir, { recursive: true, force: true });
  }
});
