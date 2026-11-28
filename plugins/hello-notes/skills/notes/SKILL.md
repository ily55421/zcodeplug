---
name: notes
description: Save, find and delete the user's short notes with the hello-notes MCP tools. Use when the user asks to remember, record, look up or forget something.
---

# Notes

The hello-notes plugin stores short notes in its own data directory. Notes are shared by every session and workspace on this machine.

## Tools

| Tool | When |
| --- | --- |
| `add_note` | The user asks to remember or record something. Keep `text` to the essential fact; add at most 5 short `tags`. |
| `list_notes` | The user asks what they saved, or a task depends on an earlier note. Pass `query` to filter by text or tag. |
| `delete_note` | The user asks to forget a note. Look up its `id` with `list_notes` first and confirm before deleting. |

In the tool list these appear as `mcp__hello_notes__add_note`, `mcp__hello_notes__list_notes` and `mcp__hello_notes__delete_note`.

## Rules

- Do not save secrets such as passwords or tokens. Tell the user to keep them in a password manager instead.
- After saving, reply with the note id so the user can refer to it later.
- If a tool returns `limit-exceeded`, tell the user the note limit is set in **Settings → Plugins → hello-notes**.
