---
description: Summarize the saved hello-notes, optionally filtered by a keyword or tag.
argument-hint: "[keyword or tag]"
skills: notes
---

Use the `notes` skill for this request.

Filter: $ARGUMENTS

1. Call `list_notes` with `query` set to the filter above (omit `query` when the filter is empty) and `limit` 100.
2. Group the notes by tag. Put notes without tags under "Untagged".
3. For each group, give a one-line summary followed by the note ids.
4. End with the total number of notes. Do not change or delete any note.
