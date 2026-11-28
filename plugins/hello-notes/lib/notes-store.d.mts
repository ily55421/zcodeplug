// notes-store.mjs 的类型声明，供 src/extension.ts 做类型检查。
export interface Note {
  id: string;
  text: string;
  tags: string[];
  createdAt: string;
}

export type NotesErrorCode = "invalid-input" | "limit-exceeded" | "busy";

export declare class NotesError extends Error {
  readonly code: NotesErrorCode;
}

export declare const NOTES_FILE: string;
export declare const TEXT_MAX: number;
export declare const TAG_MAX: number;
export declare const TAGS_MAX: number;
export declare const DEFAULT_MAX_NOTES: number;

export declare function notesFile(dataDir: string): string;
export declare function readNotes(dataDir: string): Promise<Note[]>;
export declare function addNote(
  dataDir: string,
  input: { text: string; tags?: string[] },
  options?: { maxNotes?: number },
): Promise<Note>;
export declare function deleteNote(dataDir: string, id: string): Promise<boolean>;
export declare function searchNotes(notes: readonly Note[], query?: string, limit?: number): Note[];
export declare function watchNotes(dataDir: string, listener: () => void): { dispose(): void };
