// 笔记存储：MCP 服务、SessionStart Hook 与扩展共用这一份实现。
// 数据只放在插件数据目录（MCP/Hook 的 ${ZCODE_PLUGIN_DATA}，扩展的 ctx.extension.dataPath）。
// 每个会话各起一个 MCP 进程，多个进程会同时写同一个文件，所以写入加文件锁并用临时文件原子替换。
import { mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { watch } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";

export const NOTES_FILE = "notes.json";
export const TEXT_MAX = 2000;
export const TAG_MAX = 24;
export const TAGS_MAX = 5;
export const DEFAULT_MAX_NOTES = 200;

const LOCK_FILE = "notes.lock";
const LOCK_STALE_MS = 10_000;
const LOCK_WAIT_MS = 3_000;

export class NotesError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function notesFile(dataDir) {
  return join(dataDir, NOTES_FILE);
}

export async function readNotes(dataDir) {
  let raw;
  try {
    raw = await readFile(notesFile(dataDir), "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
  const parsed = JSON.parse(raw);
  return Array.isArray(parsed?.notes) ? parsed.notes.filter(isNote) : [];
}

export async function addNote(dataDir, input, options = {}) {
  const text = typeof input?.text === "string" ? input.text.trim() : "";
  if (!text) throw new NotesError("invalid-input", "text is required");
  if (text.length > TEXT_MAX) throw new NotesError("invalid-input", `text exceeds ${TEXT_MAX} characters`);
  const tags = normalizeTags(input?.tags);
  const max = positiveInteger(options.maxNotes, DEFAULT_MAX_NOTES);
  return withLock(dataDir, async () => {
    const notes = await readNotes(dataDir);
    if (notes.length >= max) throw new NotesError("limit-exceeded", `at most ${max} notes`);
    const note = {
      id: `n_${Date.now().toString(36)}${randomBytes(3).toString("hex")}`,
      text,
      tags,
      createdAt: new Date().toISOString(),
    };
    await writeNotes(dataDir, [...notes, note]);
    return note;
  });
}

export async function deleteNote(dataDir, id) {
  if (typeof id !== "string" || !id) throw new NotesError("invalid-input", "id is required");
  return withLock(dataDir, async () => {
    const notes = await readNotes(dataDir);
    const next = notes.filter((note) => note.id !== id);
    if (next.length === notes.length) return false;
    await writeNotes(dataDir, next);
    return true;
  });
}

/** 按文字与标签做不区分大小写的子串匹配，最新的在前。 */
export function searchNotes(notes, query = "", limit = 20) {
  const needle = String(query).trim().toLowerCase();
  const matched = needle
    ? notes.filter(
        (note) =>
          note.text.toLowerCase().includes(needle) ||
          note.tags.some((tag) => tag.toLowerCase().includes(needle)),
      )
    : notes;
  return [...matched].reverse().slice(0, positiveInteger(limit, 20));
}

/**
 * 监听笔记文件变化（文件系统事件，不轮询）。同一次写入会触发多个事件，合并成一次回调。
 * 监听目录而不是文件：文件替换（rename）后文件句柄会失效，首次写入前文件也不存在。
 */
export function watchNotes(dataDir, listener) {
  let timer;
  let watcher;
  try {
    watcher = watch(dataDir, (_event, filename) => {
      if (filename && filename !== NOTES_FILE) return;
      clearTimeout(timer);
      timer = setTimeout(listener, 100);
    });
  } catch {
    return { dispose() {} };
  }
  watcher.on("error", () => watcher.close());
  return {
    dispose() {
      clearTimeout(timer);
      watcher.close();
    },
  };
}

async function writeNotes(dataDir, notes) {
  const file = notesFile(dataDir);
  const temp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(temp, `${JSON.stringify({ version: 1, notes }, null, 2)}\n`, "utf8");
  await rename(temp, file);
}

async function withLock(dataDir, run) {
  await mkdir(dataDir, { recursive: true });
  const lock = join(dataDir, LOCK_FILE);
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      const handle = await open(lock, "wx");
      await handle.close();
      break;
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      const age = await stat(lock).then(
        (info) => Date.now() - info.mtimeMs,
        () => 0,
      );
      // 进程崩溃留下的旧锁：超过时限直接清掉再抢。
      if (age > LOCK_STALE_MS) await rm(lock, { force: true });
      else if (Date.now() > deadline) throw new NotesError("busy", "notes store is busy");
      else await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
  try {
    return await run();
  } finally {
    await rm(lock, { force: true });
  }
}

function normalizeTags(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new NotesError("invalid-input", "tags must be an array");
  const tags = [...new Set(value.map((tag) => String(tag).trim()).filter(Boolean))];
  if (tags.length > TAGS_MAX) throw new NotesError("invalid-input", `at most ${TAGS_MAX} tags`);
  if (tags.some((tag) => tag.length > TAG_MAX))
    throw new NotesError("invalid-input", `a tag has at most ${TAG_MAX} characters`);
  return tags;
}

function positiveInteger(value, fallback) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : fallback;
}

function isNote(value) {
  return (
    value &&
    typeof value.id === "string" &&
    typeof value.text === "string" &&
    Array.isArray(value.tags) &&
    typeof value.createdAt === "string"
  );
}
