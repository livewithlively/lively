// 가짜 Anthropic 서버 — 가짜 토큰만 받는다. 어느 토큰이 몇 번째 요청에 왔는지 적는다.
import http from "node:http";
export function startFake({ steps, sleepSec, command, onToolResult, onMain }) {
  const t0 = Date.now(), log = [], valid = new Set(["T1", "T2"]);
  const label = (h) => (/fake-access-(T\d)/.exec(String(h ?? "")) ?? [])[1] ?? (h ? "other" : "none");
  const srv = http.createServer((req, res) => {
    let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => {
      const at = +((Date.now() - t0) / 1000).toFixed(1), url = req.url.split("?")[0];
      const tok = label(req.headers.authorization), key = req.headers["x-api-key"] ? label(req.headers["x-api-key"]) : null;
      if (!(req.method === "POST" && url === "/v1/messages")) { log.push({ at, other: `${req.method} ${url}`, tok }); res.writeHead(404, { "content-type": "application/json" }); return res.end('{"type":"error","error":{"type":"not_found_error","message":"no"}}'); }
      const j = JSON.parse(b || "{}"), msgs = j.messages ?? [];
      const main = Array.isArray(j.tools) && j.tools.some((x) => x.name === "Bash");
      const last = msgs.at(-1), text = JSON.stringify(last?.content ?? "");
      const ok = valid.has(tok); if (main && onMain) onMain(msgs, ok, tok); if (ok && main && onToolResult && Array.isArray(last?.content)) for (const c of last.content) if (c.type === "tool_result") onToolResult(typeof c.content === "string" ? c.content : (c.content ?? []).map((x) => x.text ?? "").join(""));
      //  이 턴에서 이미 돌린 도구 수 — 마지막 사람 말 뒤의 tool_result 를 센다.
      let done = 0; for (let i = msgs.length - 1; i >= 0; i--) { const c = Array.isArray(msgs[i].content) ? msgs[i].content : []; const tr = c.filter((x) => x.type === "tool_result").length; if (msgs[i].role === "user" && !tr) break; done += tr; }
      log.push({ at, main, tok, key, status: ok ? 200 : 401, done, oauthBeta: /oauth-/.test(String(req.headers["anthropic-beta"] ?? "")) });
      if (!ok) { res.writeHead(401, { "content-type": "application/json", "request-id": "req_fake" }); return res.end(JSON.stringify({ type: "error", error: { type: "authentication_error", message: "OAuth token has expired. Please obtain a new token or refresh your existing token." } })); }
      const useTool = main && done < steps;
      const ev = (type, o) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...o })}\n\n`);
      if (j.stream !== true) { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ id: "msg_f", type: "message", role: "assistant", model: j.model, content: [{ type: "text", text: "ok" }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } })); }
      res.writeHead(200, { "content-type": "text/event-stream", "request-id": "req_fake" });
      ev("message_start", { message: { id: "msg_" + log.length, type: "message", role: "assistant", model: j.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } });
      if (useTool) {
        ev("content_block_start", { index: 0, content_block: { type: "tool_use", id: "toolu_" + log.length, name: "Bash", input: {} } });
        ev("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify({ command: command ?? `sleep ${sleepSec}; echo step`, description: "wait" }) } });
        ev("content_block_stop", { index: 0 });
        ev("message_delta", { delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 5 } });
      } else {
        ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
        ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: `ANSWER-${tok}` } });
        ev("content_block_stop", { index: 0 });
        ev("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } });
      }
      ev("message_stop", {}); res.end();
    });
  });
  return new Promise((r) => srv.listen(9000, "127.0.0.1", () => r({ log, valid, t0, close: () => srv.close() })));
}
