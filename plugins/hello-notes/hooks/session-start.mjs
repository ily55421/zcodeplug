#!/usr/bin/env node
// SessionStart Hook：会话开始时把最近几条笔记作为上下文注入（docs/plugin-hooks-compat.md）。
// 宿主注入 ZCODE_PLUGIN_DATA；stdin 是 HookInput JSON；stdout 是 hook 输出 JSON。
// 没有笔记时什么都不输出：空 stdout 表示不注入上下文。
import { readNotes, searchNotes } from "../lib/notes-store.mjs";

const RECENT = 5;

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  return raw ? JSON.parse(raw) : {};
}

try {
  const input = await readStdin();
  const dataDir = process.env.ZCODE_PLUGIN_DATA ?? process.env.CLAUDE_PLUGIN_DATA;
  const notes = dataDir ? await readNotes(dataDir) : [];
  if (notes.length > 0) {
    const recent = searchNotes(notes, "", RECENT)
      .map((note) => `- [${note.id}] ${note.text.slice(0, 120)}`)
      .join("\n");
    const additionalContext = [
      `The user has ${notes.length} saved note(s) in the hello-notes plugin. Most recent:`,
      recent,
      "Use the hello-notes MCP tools (list_notes, add_note, delete_note) when the user refers to their notes.",
    ].join("\n");
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: { hookEventName: input.hookEventName ?? "SessionStart", additionalContext },
      }),
    );
  }
} catch (error) {
  // Hook 失败只写 stderr，退出码 0：不因为笔记读取失败阻断会话。
  process.stderr.write(`[hello-notes] session-start hook skipped: ${error?.message}\n`);
}
