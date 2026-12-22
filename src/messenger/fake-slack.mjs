// 시험 전용 — 가짜 슬랙 Web API(#6668). 글 · 이어 쓰기 · 처리 중 표시 · 본인에게만 보이는 글을 기억해 «사람 눈에 무엇이 남았나» 를 잰다.
//  문서에 적힌 규칙만 흉내 낸다(이어 쓰는 글은 고칠 수 없다 · 닫힌 글에는 이어 쓸 수 없다 …). 진짜 슬랙에서 확인한 것이 아니다.
import http from "node:http";
import { WebSocketServer } from "ws";

export class FakeSlack {
  constructor() {
    this.msgs = [];            // { channel, ts, thread, text, blocks, streaming, user, bot_id, metadata, deleted }
    this.sessions = new Map(); // channel|thread → status
    this.whispers = [];        // { channel, user, thread, text }
    this.calls = [];           // { method, token, body }
    this.reactions = [];
    this.people = {};          // user → users.info 의 user
    this.channels = {};        // channel → conversations.info 의 channel
    this.bots = {};            // token → { user_id, bot_id, team_id, features }
    this.faults = [];          // { method, mode, left }
    this.after = [];           // { method, fn } — 그 메서드를 한 번 처리한 뒤, 답하기 전에 부른다
    this.seq = 100;
  }
  /** 다음 n 번의 그 메서드를 망가뜨린다 — limited: 429 · lost: 하고도 답하지 않음 · down: 하지 않고 답하지 않음 · error:<이름> */
  fault(method, mode, left = 1) { this.faults.push({ method, mode, left }); }
  /** 다음 한 번 그 메서드를 처리한 뒤(답하기 전에) fn 을 부른다 — «메신저는 했는데 부른 쪽이 죽었다» 를 만든다. */
  then(method, fn) { this.after.push({ method, fn }); }
  /** 슬랙처럼 지금 시각(초).차례. skew 는 우리 시계와의 어긋남(초) */
  newTs() { return `${Math.floor(Date.now() / 1000) + (this.skew ?? 0)}.${String(++this.seq).padStart(6, "0")}`; }
  visible(channel, thread) { return this.msgs.filter((m) => !m.deleted && m.channel === channel && (thread === undefined || m.thread === thread) && m.bot_id); }
  texts(channel, thread) { return this.visible(channel, thread).map((m) => m.text); }
  buttons(m) { return (m.blocks ?? []).flatMap((b) => (b.type === "actions" ? b.elements : [])); }
  count(method) { return this.calls.filter((c) => c.method === method).length; }

  async start() {
    this.server = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => { raw += c; });
      req.on("end", async () => {
        const method = (req.url ?? "").replace(/^\/api\//, "");
        const token = String(req.headers.authorization ?? "").replace(/^Bearer /, "");
        let body = {};
        if (String(req.headers["content-type"] ?? "").includes("json")) { try { body = JSON.parse(raw || "{}"); } catch { body = {}; } } else body = Object.fromEntries(new URLSearchParams(raw));
        this.calls.push({ method, token, body, at: Date.now() });
        const send = (status, j, h = {}) => { res.writeHead(status, { "content-type": "application/json", ...h }); res.end(JSON.stringify(j)); };
        const f = this.faults.find((x) => x.method === method && x.left > 0);
        if (f) {
          f.left--;
          if (f.mode === "limited") return send(429, { ok: false, error: "ratelimited" }, { "retry-after": "1" });
          if (f.mode === "down") return undefined;                    // 답하지 않는다(부르는 쪽이 시간 초과로 끊는다)
          if (f.mode.startsWith("error:")) return send(200, { ok: false, error: f.mode.slice(6) });
        }
        const out = this.answer(method, token, body);
        const h = this.after.findIndex((x) => x.method === method);
        if (h >= 0) await this.after.splice(h, 1)[0].fn(body, out);
        if (f?.mode === "lost") return undefined;
        return send(200, out);
      });
    });
    //  소켓 모드 — apps.connections.open 이 준 주소로 게이트웨이가 붙는다.
    this.sockets = [];
    this.wss = new WebSocketServer({ server: this.server });
    this.wss.on("connection", (ws, req) => {
      const c = { ws, app: new URL(req.url, "http://x").searchParams.get("app_id"), acks: [] };
      this.sockets.push(c);
      ws.on("message", (m) => { const j = JSON.parse(String(m)); if (j.envelope_id) c.acks.push(j.envelope_id); });
      ws.on("close", () => { this.sockets = this.sockets.filter((x) => x !== c); });
      ws.send(JSON.stringify({ type: "hello", num_connections: 1, connection_info: { app_id: c.app } }));
    });
    await new Promise((ok) => this.server.listen(0, "127.0.0.1", ok));
    this.base = `http://127.0.0.1:${this.server.address().port}/api`;
  }
  /** 소켓으로 이벤트 하나를 보낸다(슬랙이 보내는 꼴). */
  push(app, payload, type = "events_api") { const id = `env-${++this.seq}`; this.sockets.find((x) => x.app === app).ws.send(JSON.stringify({ envelope_id: id, type, payload, accepts_response_payload: false })); return id; }
  async stop() { for (const c of this.sockets) c.ws.terminate(); this.wss.close(); this.server.closeAllConnections?.(); await new Promise((ok) => this.server.close(ok)); }

  answer(method, token, b) {
    if (method === "apps.connections.open") return this.apps?.[token] ? { ok: true, url: `ws://127.0.0.1:${this.server.address().port}/?app_id=${this.apps[token]}` } : { ok: false, error: "invalid_auth" };
    const bot = this.bots[token];
    if (!bot) return { ok: false, error: "invalid_auth" };
    const find = (ts = b.ts) => this.msgs.find((m) => m.channel === b.channel && m.ts === ts && !m.deleted);
    const textOf = () => b.markdown_text ?? (b.blocks ?? []).filter((x) => x.type === "markdown").map((x) => x.text).join("\n") ?? b.text ?? "";
    const feature = bot.features ?? {};
    switch (method) {
      case "auth.test": return { ok: true, user_id: bot.user_id, bot_id: bot.bot_id, team_id: bot.team_id, team: "시험 팀" };
      case "users.info": return this.people[b.user] ? { ok: true, user: { id: b.user, team_id: bot.team_id, ...this.people[b.user] } } : { ok: false, error: "user_not_found" };
      case "conversations.list": {
        const ims = [...new Set(this.msgs.filter((m) => m.channel.startsWith("D")).map((m) => m.channel))].map((id) => ({ id, is_im: true, user: `U${id.slice(1)}` }));
        return { ok: true, channels: b.types === "im" ? ims : [], response_metadata: { next_cursor: "" } };
      }
      //  자리에 있는 사람 — 적어 두지 않은 자리는 모두가 있다. 배열의 배열이면 쪽을 나눈 것이다.
      case "conversations.members": {
        const m = this.channels[b.channel]?.members ?? Object.keys(this.people), pages = Array.isArray(m[0]) ? m : [m], i = Number(b.cursor || 0);
        return this.channels[b.channel] ? { ok: true, members: pages[i], response_metadata: { next_cursor: i + 1 < pages.length ? String(i + 1) : "" } } : { ok: false, error: "channel_not_found" };
      }
      case "conversations.info": return this.channels[b.channel] ? { ok: true, channel: { id: b.channel, ...this.channels[b.channel] } } : { ok: false, error: "channel_not_found" };
      case "conversations.replies": case "conversations.history": {
        const list = this.msgs.filter((m) => m.channel === b.channel && !m.deleted && (method.endsWith("history") ? !m.thread : m.thread === b.ts || m.ts === b.ts)
          && (!b.oldest || Number(m.ts) >= Number(b.oldest)) && (!b.latest || Number(m.ts) < Number(b.latest)));
        return { ok: true, has_more: false, messages: list.map((m) => ({ ts: m.ts, thread_ts: m.thread, text: m.text, user: m.user, ...(m.bot_id ? { bot_id: m.bot_id } : {}), ...(m.metadata ? { metadata: m.metadata } : {}) })) };
      }
      case "chat.postMessage": {
        if (this.channels[b.channel]?.closed) return { ok: false, error: "not_in_channel" };
        const channel = String(b.channel).startsWith("U") ? `D${String(b.channel).slice(1)}` : b.channel;
        const m = { channel, ts: this.newTs(), thread: b.thread_ts ?? null, text: textOf(), blocks: b.blocks ?? null, streaming: false, user: bot.user_id, bot_id: bot.bot_id, metadata: b.metadata ?? null };
        this.msgs.push(m);
        return { ok: true, channel, ts: m.ts };
      }
      case "chat.update": {
        const m = find();
        if (!m) return { ok: false, error: "message_not_found" };
        if (m.streaming) return { ok: false, error: "streaming_state_conflict" };
        m.text = textOf(); m.blocks = b.blocks ?? null;
        return { ok: true, ts: m.ts };
      }
      case "chat.delete": { const m = find(); if (!m) return { ok: false, error: "message_not_found" }; m.deleted = true; return { ok: true }; }
      case "chat.postEphemeral": this.whispers.push({ channel: b.channel, user: b.user, thread: b.thread_ts ?? null, text: textOf() || b.text }); return { ok: true };
      case "chat.startStream": {
        if (feature.stream) return { ok: false, error: feature.stream };
        if (!b.thread_ts) return { ok: false, error: "invalid_thread_ts" };
        if (!String(b.channel).startsWith("D") && (!b.recipient_user_id || !b.recipient_team_id)) return { ok: false, error: "missing_recipient_user_id" };
        const m = { channel: b.channel, ts: this.newTs(), thread: b.thread_ts, text: b.markdown_text ?? b.chunks?.filter(x => x.type === "markdown_text").map(x => x.text).join("") ?? "", blocks: b.chunks?.find(x => x.type === "blocks")?.blocks ?? null, chunks: !!b.chunks, streaming: true, user: bot.user_id, bot_id: bot.bot_id, metadata: null };
        this.msgs.push(m); this.sessions.set(`${b.channel}|${b.thread_ts}`, "processing");
        return { ok: true, channel: b.channel, ts: m.ts };
      }
      case "chat.appendStream": {
        const m = find();
        if (!m) return { ok: false, error: "message_not_found" };
        if (!m.streaming) return { ok: false, error: m.stopped ? "stopped_by_user" : "message_not_in_streaming_state" };
        if ((b.chunks || b.markdown_text) && m.chunks !== !!b.chunks) return { ok: false, error: "streaming_mode_mismatch" };
        m.text += b.markdown_text ?? b.chunks?.map(x => x.text).join("") ?? "";
        return { ok: true };
      }
      case "chat.stopStream": {
        const m = find();
        if (!m) return { ok: false, error: "message_not_found" };
        if (!m.streaming) return { ok: false, error: m.stopped ? "stopped_by_user" : "message_not_in_streaming_state" };
        if ((b.chunks || b.markdown_text) && m.chunks !== !!b.chunks) return { ok: false, error: "streaming_mode_mismatch" };
        m.text += b.markdown_text ?? b.chunks?.map(x => x.text).join("") ?? ""; m.streaming = false; this.sessions.set(`${b.channel}|${m.thread}`, b.session_status ?? "active");
        return { ok: true };
      }
      case "agents.sessions.setStatus": {
        if (feature.session) return { ok: false, error: feature.session };
        this.sessions.set(`${b.channel_id}|${b.thread_ts}`, b.status);
        return { ok: true, status: b.status, ...(feature.noStop ? { warning: "missing_agent_session_stopped_event_subscription" } : {}) };
      }
      case "chat.getPermalink": return feature.link ? { ok: false, error: feature.link } : { ok: true, permalink: `https://t.slack.com/archives/${b.channel}/p${String(b.message_ts).replace(".", "")}` };
      case "reactions.add": this.reactions.push({ channel: b.channel, ts: b.timestamp, name: b.name }); return { ok: true };
      default: return { ok: false, error: "unknown_method" };
    }
  }
  /** 사람이 슬랙의 중단 단추를 누른 것처럼 — 이어 쓰던 글을 슬랙이 먼저 멈춘다. */
  pressStop(channel, thread) {
    const open = this.msgs.filter((m) => m.channel === channel && m.thread === thread && m.streaming);
    for (const m of open) { m.streaming = false; m.stopped = true; }
    return open.map((m) => m.ts);
  }
  /** 사람이 쓴 글(스레드 읽기 시험). */
  human(channel, user, text, thread = null, ts = this.newTs()) { this.msgs.push({ channel, ts, thread, text, user, bot_id: null }); return ts; }
}
