#!/usr/bin/env node
// hello-notes 的 stdio MCP 服务。零依赖：MCP stdio 传输是按行分隔的 JSON-RPC 2.0。
// 规则：stdout 只写协议消息，调试日志一律写 stderr（UI_PLUGIN.md「常见问题定位」）。
// 正式插件推荐用官方 SDK @modelcontextprotocol/server 并打包进 dist；这里手写是为了让示例不需要 npm install。
import { createInterface } from "node:readline";
import { addNote, deleteNote, readNotes, searchNotes, NotesError } from "../lib/notes-store.mjs";

const SERVER_INFO = { name: "hello-notes", version: "0.1.0" };
const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const dataDir = process.env.HELLO_NOTES_DATA;
const maxNotes = Number(process.env.HELLO_NOTES_MAX) || undefined;

const TOOLS = [
  {
    name: "add_note",
    title: "Add note",
    description: "Save a short note for the user. Use when the user asks to remember or record something.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "Note text, at most 2000 characters" },
        tags: { type: "array", items: { type: "string" }, description: "Up to 5 short tags" },
      },
      required: ["text"],
      additionalProperties: false,
    },
  },
  {
    name: "list_notes",
    title: "List notes",
    description: "List saved notes, newest first. Optional query filters by text or tag.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 100 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "delete_note",
    title: "Delete note",
    description: "Delete one note by id. Confirm with the user before deleting.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: { destructiveHint: true },
  },
];

const handlers = {
  async add_note(args) {
    const note = await addNote(dataDir, { text: args.text, tags: args.tags }, { maxNotes });
    return result(`Saved note ${note.id}.`, { note });
  },
  async list_notes(args) {
    const notes = searchNotes(await readNotes(dataDir), args.query, args.limit ?? 20);
    const text = notes.length
      ? notes.map((note) => `- [${note.id}] ${note.text}${note.tags.length ? ` #${note.tags.join(" #")}` : ""}`).join("\n")
      : "No notes.";
    return result(text, { notes });
  },
  async delete_note(args) {
    const deleted = await deleteNote(dataDir, args.id);
    return result(deleted ? `Deleted note ${args.id}.` : `Note ${args.id} not found.`, { deleted });
  },
};

function result(text, structuredContent) {
  return { content: [{ type: "text", text }], structuredContent };
}

async function handle(message) {
  const { id, method, params } = message;
  switch (method) {
    case "initialize": {
      const requested = params?.protocolVersion;
      return {
        protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : SUPPORTED_PROTOCOL_VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      };
    }
    case "ping":
      return {};
    case "tools/list":
      return { tools: TOOLS };
    case "tools/call": {
      const handler = handlers[params?.name];
      if (!handler) throw rpcError(-32602, `Unknown tool: ${params?.name}`);
      if (!dataDir) return toolError("HELLO_NOTES_DATA is not set; check mcpServers.env in plugin.json");
      try {
        return await handler(params.arguments ?? {});
      } catch (error) {
        // 业务错误按 MCP 约定放进结果（isError），模型能读到原因；协议错误才走 JSON-RPC error。
        if (error instanceof NotesError) return toolError(`${error.code}: ${error.message}`);
        log("tool failed", params.name, error?.message);
        return toolError("internal error, see server log");
      }
    }
    default:
      if (id === undefined) return undefined; // 通知（如 notifications/initialized）不回包
      throw rpcError(-32601, `Method not found: ${method}`);
  }
}

function toolError(text) {
  return { content: [{ type: "text", text }], isError: true };
}

function rpcError(code, message) {
  return Object.assign(new Error(message), { rpcCode: code });
}

function send(payload) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...payload })}\n`);
}

function log(...args) {
  process.stderr.write(`[hello-notes] ${args.join(" ")}\n`);
}

const lines = createInterface({ input: process.stdin });
lines.on("line", async (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    send({ id: null, error: { code: -32700, message: "Parse error" } });
    return;
  }
  try {
    const value = await handle(message);
    if (message.id !== undefined && value !== undefined) send({ id: message.id, result: value });
  } catch (error) {
    if (message.id !== undefined)
      send({ id: message.id, error: { code: error.rpcCode ?? -32603, message: error.message } });
  }
});
lines.on("close", () => process.exit(0));
log("ready", dataDir ? "" : "(HELLO_NOTES_DATA missing)");
