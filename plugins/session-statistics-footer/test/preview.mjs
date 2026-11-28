import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { statisticsSnapshot } from "../dist/statistics.js";

// Development fixture only: never installed or used as real session statistics.
const state = {
  rows: new Map([
    [1, { rowId: 1, kind: "turnHeader", turnId: "preview", state: "completedSuccess", activeMs: 2156000, outputTokens: 850, modelDurationMs: 1061000, toolDurationMs: 67000, otherDurationMs: 1028000 }],
    ...Array.from({ length: 68 }, (_, index) => [index + 2, { rowId: index + 2, kind: "toolCall", turnId: "preview", toolCallId: `call-${index}`, toolName: `tool-${index % 16}` }]),
  ]),
  tokenUsage: { sessionId: "preview", totalTokens: 195091, inputTokens: 194241, outputTokens: 850, reasoningTokens: 380, cacheReadTokens: 193900, cacheCreationTokens: 0, modelRequestCount: 12, modelErrorCount: 0, inputBaselineBySource: {} },
  contextUsage: { phase: "request", estimatedTokens: 190000, providerContextTokens: 195000, model: { providerId: "fixture", modelId: "fixture", contextWindow: 1050000 }, categories: [{ id: "system_tool_schemas", tokens: 103000 }] },
  lastAccurateTps: 40,
  streamingTps: null,
  metricsTurnId: "preview",
  lastGeneration: { timeToFirstTokenMs: 620 },
};
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, "http://127.0.0.1");
    if (url.pathname !== "/") { response.writeHead(404).end(); return; }
    const locale = url.searchParams.get("locale") === "en" ? "en-US" : "zh-CN";
    const theme = url.searchParams.get("theme") === "light" ? "light" : "dark";
    const status = ["loading", "unavailable", "closed"].includes(url.searchParams.get("status")) ? url.searchParams.get("status") : "ready";
    const data = statisticsSnapshot(state, "preview", status, locale);
    let html = await readFile(new URL("../dist/view.html", import.meta.url), "utf8");
    const bridge = `<script>
      const fixture=${JSON.stringify(data)};
      let calls=0;
      window.zcode={theme:${JSON.stringify(theme)},hostContext:{},
        ready:async()=>{},subscribe:()=>{},onResourceUpdated:()=>{},subscribeResource:async()=>{},
        listResources:async()=>({resources:[{uri:fixture.stateUri}]}),
        callTool:async(name)=>{calls++;document.documentElement.dataset.fixtureCalls=String(calls);return {structuredContent:fixture};}
      };
    </script>`;
    html = html.replace("<head>", `<head>${bridge}`).replace('<html lang="en">', `<html lang="en" data-theme="${theme}">`);
    const width = url.searchParams.get("width") === "280" ? "280px" : "100%";
    html = html.replace("<body>", `<body style="max-width:${width};margin:auto"><aside style="font-size:11px;padding:6px;color:#8d96a0">UI 测试样例 · 非当前会话数据<br><a href="/?theme=dark">深色</a> · <a href="/?theme=light">浅色</a> · <a href="/?theme=dark&width=280">280px</a> · <a href="/?theme=dark&locale=en">English</a> · <a href="/?status=unavailable">不可用</a></aside>`);
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }).end(html);
  } catch (error) { response.writeHead(500).end(String(error)); }
});
server.listen(8767, "127.0.0.1", () => console.log("Statistics UI fixture: http://127.0.0.1:8767/ (sample data only)"));
