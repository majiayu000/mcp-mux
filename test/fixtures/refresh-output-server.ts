// Synthetic upstream that rereads its one-tool inventory on each list and call.
import { readFileSync } from "node:fs";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult, type Tool } from "@modelcontextprotocol/sdk/types.js";

const snapshot = (): { tool: Tool; output: CallToolResult } => JSON.parse(readFileSync(process.argv[2]!, "utf8"));
const server = new Server({ name: "refresh-output-fixture", version: "1" }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [snapshot().tool] }));
server.setRequestHandler(CallToolRequestSchema, async () => snapshot().output);
await server.connect(new StdioServerTransport());
