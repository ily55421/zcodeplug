# Session Statistics Footer

A local ZCode extension that displays conversation-level turns, steps, Token usage, generation speed, tool calls, elapsed time and context usage in the `conversation.footer` slot.

The extension process owns the per-session aggregate. It reads v4 conversation rows, refreshes Token usage through `sessions.getTokenUsage`, refreshes context composition on its change event, and uses `models.onDidGenerate` for streaming estimates and final speed. It keeps a one-second local clock only while the focused session has a running turn. Historical row recovery pages through `sessions.readRows`; a `stale` row event hides the old aggregate until recovery succeeds.

The extension declares `sessions.read`. Without that grant, the rows subscription is rejected and the footer publishes no dynamic value. It provides no remote or Web host functionality.

## Development

From the repository root:

```powershell
pnpm --dir plugins/session-statistics-footer typecheck
pnpm --dir plugins/session-statistics-footer build
pnpm --dir plugins/session-statistics-footer validate
```

The build writes `dist/extension.js`, the local marketplace artifact declared in `.zcode-plugin/plugin.json`.
