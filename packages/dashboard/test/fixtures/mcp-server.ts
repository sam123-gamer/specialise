/** A small connector that runs as a command, for tests. */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const server = new McpServer({ name: "notes", version: "1" });
server.registerTool("shout", { description: "Say it louder", inputSchema: { text: z.string() } }, async ({ text }) => ({
  content: [{ type: "text", text: `${text.toUpperCase()} ${process.env.NOTES_KEY ?? "no key"} ${process.env.HIDDEN_FROM_TOOLS ?? "nothing leaked"}` }],
}));
server.registerTool("fail", { description: "Always fails" }, async () => ({ isError: true, content: [{ type: "text", text: "Broken on purpose" }] }));
await server.connect(new StdioServerTransport());
