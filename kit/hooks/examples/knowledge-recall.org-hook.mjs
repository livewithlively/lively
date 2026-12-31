// ───────────────────────────────────────────────────────────────────────────
// org_hook 소스 (event=UserPromptSubmit·PreCompact·PostToolUse·Stop) — 시드 훅 knowledge-recall · knowledge-recall-compact · knowledge-recall-deliver · knowledge-recall-stop.
//  lively-hook-order: free — 이 훅은 앞 훅의 결과(프로젝트 붙이기 · 자료 받기)에 기대지 않고, 뒤 훅도 이 훅에 기대지 않는다.
//   그래서 러너가 뜨자마자 다른 훅과 함께 돈다(run-custom.mjs «차례가 필요 없는 훅» · #6793). 출력 자리는 종전 그대로다.
//  ⚠ 키트 번들 파일 아님. run-custom.mjs 가 매 세션 게이트웨이에서 fetch 해 임시 .mjs(ESM)로 실행한다.
//  하는 일: 입력 프롬프트와 **의미적으로 가까운 팀 지식 인덱스**를 주입(벡터검색 #172, proactive 회수).
//   게이트웨이 /api/ui/knowledge/recall(text, prev) 이 **절대 관련도 게이팅** → 무관 프롬프트엔 무주입(노이즈 억제). 기준선·건수·질의는 서버가 정한다(#5204 — 되돌릴 때 훅을 안 바꿔도 된다).
//  불변식: 절대 세션을 막지 않는다(무조건 exit 0). **본문 아님** — 제목·소환키·맞은 절의 자리·1줄 스니펫 인덱스만(본문은 knowledge_get).
//  run-custom.mjs(2026-06-26~)가 UserPromptSubmit stdout 을 additionalContext 로 주입(SessionStart 와 동형).
//  #5197 — 사람 프롬프트에만 소환하고, 같은 대화에 이미 넣은 지식은 다시 넣지 않는다. 같은 소스가 PreCompact 로도 등록된다
//   (knowledge-recall-compact) — 압축되면 주입 내용이 대화에서 사라지므로 그 대화의 기록을 비운다. 훅 본문이 stdin 의
//   hook_event_name 으로 두 판을 구분한다. PreCompact 를 쓰는 까닭: 주입이 되는 세 하네스(claude·codex·cursor)에 다 있는
//   이벤트다(cursor 엔 PostCompact 가 없다). 압축이 실패해도 그 지식이 한 번 더 들어올 뿐이다.
//  #6183 자동 소환 v2 — 워크스페이스가 v2 를 켜면(org_recall_v2_set mode=on) 게이트웨이가 바로 답하지 않고 뒤에서 고른다
//   (읽는 모델이 훅 시간 4초 안에 못 끝난다). 그때 응답은 {pending, recall_id} 이고, 이 훅은 그 id 를 이 대화의 기록 폴더에 적어 두었다가
//   첫 도구 호출 때(시드 훅 knowledge-recall-deliver — 같은 소스 · PostToolUse) 결과를 받아 넣는다. 적어 둔 것이 없으면 그 판은 파일 하나만
//   보고 끝난다(망에 안 나간다). 읽는 모델이 보는 «직전 대화의 끝부분» 은 대화 기록 파일(transcript_path)에서 이 훅이 만들어 보낸다 — 기록에 남지 않는다.
//   Claude Code와 Codex가 나중 전달을 청한다(defer). 결정모델이 제때 고른 지식은 요청 시점에 바로 들어간다.
//   두 단계(2026-12-14): on 은 요청 즉시 첫 단계 상위 2건과 «더 고르는 중» 안내를 넣고, 고른 나머지는 첫 도구 결과 뒤(knowledge-recall-deliver)나
//   턴 끝(knowledge-recall-stop — 막기로 이유에 실어 한 번 더 보게 한다)에 넣는다. 도구 없이 끝나는 턴(실측 17%)도 턴 끝에서 받는다.
// ───────────────────────────────────────────────────────────────────────────
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

// #1750 — 세션 소속 신호: 게이트웨이가 x-lively-session(→ 세션 정본 gw_session_map)·x-lively-workspace 로
//  이 세션의 워크스페이스 컨텍스트를 되찾는다. 안 실으면 primary 로 간주되므로(폴백) secondary 세션의
//  훅 호출이 조용히 primary 데이터를 읽고 쓴다 — dev '다온' 실측이 정확히 그 사고다.
const SCOPE_HDRS = {
  ...(String(process.env.LIVELY_SESSION_ID || "").trim() ? { "x-lively-session": String(process.env.LIVELY_SESSION_ID).trim() } : {}),
  ...(String(process.env.LVLY_TENANT_SLUG || "").trim() ? { "x-lively-workspace": String(process.env.LVLY_TENANT_SLUG).trim() } : {}),
};


const MIN_PROMPT_CHARS = 12;  // 너무 짧은 프롬프트(ok/네/yes 등)는 스킵(노이즈·낭비 방지)
const FETCH_MS = 4000;
const HARNESS = (process.env.LIVELY_HARNESS || "claude").toLowerCase();
const CAN_DEFER = HARNESS === "claude" || HARNESS === "codex";
// 사람이 쓰지 않은 입력 — 작업 완료 알림·서브에이전트 보고·세션 간 메시지(#5197). 주입 턴의 86%가 여기 붙었고 같은 턴 열람률은
//  0.1~0.2%였다(사람 프롬프트 6.4%). 러너가 lively_prompt_injected 를 싣지 않는 경로(표시 이전 키트 등)의 폴백으로 글머리로 가른다. 앞 세 꼴이 stdin 에 그대로 온다(Claude Code 2.1.314 실측).
//  «Another Claude session…» 은 대화 기록(jsonl)에 저장될 때 붙는 머리말이다 — stdin 에 와도 걸리게 함께 둔다.
//  화면이 «사람이 친 말» 을 가르는 넓은 목록은 web/lib/ask-text.ts INJECTED_RE 다. 여기엔 stdin 에서 잰 것만 둔다.
const NOT_HUMAN = /^(?:<task-notification>|<agent-message[\s>]|<cross-session-message[\s>]|Another Claude session sent a message)/;
const SEEN_DIR = path.join(os.tmpdir(), "lively-hooks");   // 다른 시드 훅과 같은 per-user tmp
const SID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

// 이 대화에 주입한 지식의 기록 파일 — 열쇠는 하네스의 session_id 다. LIVELY_SESSION_ID 는 pane 에 고정이라 쓰면 안 된다:
//  /clear 는 같은 pane 에서 새 대화를 열고 새 session_id 를 주므로(실측), 그 순간 기록이 저절로 새로 시작돼야 한다.
//  열쇠를 못 정하면 null — 기록 없이 종전처럼 매번 주입한다. 서브에이전트 호출도 null 이다: 부모 session_id 에 agent_id 가 붙어 오는데
//  자식과 부모는 컨텍스트가 달라서, 같은 기록을 쓰면 한쪽이 받은 지식을 다른 쪽이 못 받고 자식의 압축이 부모 기록을 지운다.
const seenFileOf = (input) => {
  if (String(input.agent_id ?? "").trim()) return null;
  const sid = String(input.session_id || "");
  return SID_RE.test(sid) ? path.join(SEEN_DIR, `${sid}.recall-seen`) : null;
};
const readSeen = (file) => { try { return new Set(fs.readFileSync(file, "utf8").split("\n").filter(Boolean)); } catch { return new Set(); } };

// 앞 턴 사람 말(#5204) — «응 그걸로 해» 같은 짧은 프롬프트는 그것만으로 찾을 수 없어 게이트웨이가 앞에 붙여 묻는다. 대화 기록 파일의 꼴은 하네스마다 달라 훅이 따로 기억한다.
//  주입 기록과 같은 열쇠 · 같은 폴더다 — 열쇠를 못 정하면 앞 턴 없이 묻는다.
//  ⚠ 사람이 친 글(앞 300자)이 파일에 남는다. 그래서 — 폴더가 나만 쓰는 폴더일 때만 읽고 쓴다(공용 /tmp 에서 남이 먼저 만든 폴더면 안 쓴다 · 링크도 그래서 막힌다) ·
//   파일은 나만 읽는다 · 하루 지난 파일은 새 세션의 첫 프롬프트가 지운다.
const PREV_CHARS = 300;
const PREV_KEEP_MS = 24 * 60 * 60_000;
const prevFileOf = (seenFile) => (seenFile ? seenFile.replace(/\.recall-seen$/, ".recall-prev") : null);
const ownDir = () => {
  try {
    fs.mkdirSync(SEEN_DIR, { recursive: true, mode: 0o700 });
    const s = fs.lstatSync(SEEN_DIR);
    return s.isDirectory() && (typeof process.getuid !== "function" || (s.uid === process.getuid() && (s.mode & 0o022) === 0));
  } catch { return false; }
};
const dropStalePrev = () => {
  try {
    for (const f of fs.readdirSync(SEEN_DIR)) {
      const p = path.join(SEEN_DIR, f);
      if ((f.endsWith(".recall-prev") || f.endsWith(".recall-v2") || f.endsWith(".recall-pending")) && Date.now() - fs.statSync(p).mtimeMs > PREV_KEEP_MS) fs.rmSync(p, { force: true });
    }
  } catch { /* 못 지우면 다음 세션이 다시 본다 */ }
};
const readPrev = (file) => {
  try { return fs.readFileSync(file, "utf8"); }
  catch { dropStalePrev(); return ""; }   // 파일이 없다 = 이 세션의 첫 프롬프트
};
//  앞 n 자 — 서로게이트 쌍을 가르지 않는다(짝 잃은 글자는 임베딩 서버가 거절할 수 있다).
const head = (s, n) => { const c = s.charCodeAt(n - 1); return s.slice(0, c >= 0xd800 && c <= 0xdbff ? n - 1 : n); };
const writePrev = (file, text) => {
  try { fs.writeFileSync(file, head(text, PREV_CHARS), { mode: 0o600 }); }
  catch { /* 못 적으면 다음 턴이 앞 턴 없이 나갈 뿐이다 */ }
};

// ── #6183 v2 — 나중 전달 ──────────────────────────────────────────────────────
//  pending 파일 = 이 대화의 마지막 요청에 대해 게이트웨이가 뒤에서 고르고 있는 소환의 id. 새 요청이 오면 덮인다(지난 요청의 소환은 버린다).
const pendingFileOf = (seenFile) => (seenFile ? seenFile.replace(/\.recall-seen$/, ".recall-pending") : null);
//  v2 표시 파일 — 게이트웨이가 지난 응답에 실어 준 이 워크스페이스의 v2 상태(on · shadow · off). 직전 대화 끝부분은 on · shadow 일 때만 만들어 보낸다
//   (꺼진 워크스페이스에서 대화 기록을 읽고 보내지 않게). 대화의 첫 요청은 앞 대화가 없으니 표시가 없어도 잃는 것이 없다.
const modeFileOf = (seenFile) => (seenFile ? seenFile.replace(/\.recall-seen$/, ".recall-v2") : null);
const readMode = (file) => { try { return fs.readFileSync(file, "utf8").trim(); } catch { return ""; } };
// 할 일이 없다는 표(#6793 — 읽는 쪽 규칙은 kit/hooks/hook-skip.mjs ②) — «이 이벤트들에서 · ms 동안 · 이 파일들이 이대로면» 러너가 이 훅을 띄우지 않는다.
//  자리(LIVELY_HOOK_IDLE_FILE)는 러너가 준다. 안 주면(옛 러너 · 막는 이벤트) 아무것도 적지 않는다 = 종전처럼 늘 뜬다.
const idle = (events, ms, paths = []) => {
  const file = String(process.env.LIVELY_HOOK_IDLE_FILE || "").trim();
  if (!file) return;
  const at = Date.now(), tmp = `${file}.${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  try { fs.writeFileSync(tmp, JSON.stringify({ at, until: at + ms, events, paths }), { mode: 0o600 }); fs.renameSync(tmp, file); }
  catch { try { fs.rmSync(tmp, { force: true }); } catch { /* 표가 안 남으면 다음에 또 뜰 뿐이다 */ } }
};
//  전달 두 판(도구 뒤 · 턴 끝)은 기다리는 소환이 없으면 할 일이 없다 — 다음 요청이 pending 파일을 만들면 표가 저절로 무효가 된다.
//   pf 가 없으면(하위 에이전트 · 나중 전달을 안 쓰는 하네스) 이 대화에선 생길 일이 없다.
const restDeliver = (pf = null) => idle(["PostToolUse", "Stop"], 60 * 60_000, pf ? [[pf, null, null]] : []);
const PENDING_KEEP_MS = 3 * 60_000;   // 이보다 오래된 것은 지난 일이다 — 넣지 않는다
const DELIVER_FETCH_MS = 1500;        // 도구 호출마다 도는 판이라 짧게 — 못 받으면 다음 도구 호출이 다시 묻는다
const STOP_WAIT_MS = 3000;            // 턴 끝 — 아직 고르는 중이면 게이트웨이가 이만큼 기다려 준다(이 턴의 마지막 기회다)
//  두 단계 전달(2026-12-14 상민) — 요청 즉시 넣은 2건 아래에 붙이는 안내. 모델이 2건만 믿고 굳히거나, 결과를 기다리느라 멈추지 않게.
const PENDING_NOTICE = "(이 요청에 더 맞는 지식을 지금 고르는 중입니다. 기다리지 말고 진행하세요 — 고른 것은 첫 도구 호출 직후나 답을 마칠 때 덧붙여 넣습니다.)\n";
const CTX_CHARS = 2000;
const HEADER = "[관련 팀 지식 — Lively 컨텍스트 저장소(자동 검색)]\n";
const fmtEntries = (entries) => entries.map((e) => {
  const where = e.line ? `L${e.line}` + (e.section ? ` «${e.section}»` : "") : `유사도 ${Math.round((Number(e.similarity) || 0) * 100)}%`;
  const snip = String(e.snippet || "").replace(/\s+/g, " ").trim().slice(0, 100);
  return `- ${e.title || e.name} (${e.name}) · ${where}` + (snip ? `\n  ${snip}` : "");
});

//  읽는 모델에게 줄 «직전 대화의 끝부분» — 실험(#6183 e_prep_extract2 render · rich)과 같은 꼴: [사용자] · [AI] · [도구 호출] · [도구 결과 앞부분] 줄을 잇고 뒤 2,000자.
//  대화 기록 파일의 꼬리만 읽는다(커지면 넓혀 1MB 까지 — 훅 시간 안에서 동기로 읽는다). 못 읽으면 빈 글 — 읽는 모델은 «첫 요청» 으로 본다.
const textOf = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.filter((x) => x && typeof x === "object" && x.type === "text").map((x) => String(x.text ?? "")).join("\n") : "");
const NOT_HUMAN_HEAD = ["<task-notification>", "<local-command", "<command-", "<agent-message", "<cross-session-message", "Another Claude session sent a message"];
const humanOf = (o) => {
  const c = o?.message?.content;
  if (Array.isArray(c) && c.some((x) => x && typeof x === "object" && x.type === "tool_result")) return null;
  const t = textOf(c), org = o?.origin && typeof o.origin === "object" ? o.origin.kind : null;
  if (o?.isCompactSummary || t.trimStart().startsWith("This session is being continued")) return null;
  if (org && org !== "human") return null;
  if (o?.isMeta) return null;
  const s = t.trimStart();
  return NOT_HUMAN_HEAD.some((h) => s.startsWith(h)) ? null : t;
};
const ARG_KEYS = ["q", "query", "name", "file_path", "path", "pattern", "command", "description", "url", "prompt", "title", "id", "repo"];
const argText = (name, inp) => {
  const short = String(name || "").split("__").pop();
  if (!inp || typeof inp !== "object") return short;
  const keep = [];
  for (const k of ARG_KEYS) { const v = inp[k]; if ((typeof v === "string" || typeof v === "number") && String(v).trim()) keep.push(`${k}=${String(v).slice(0, 160)}`); }
  return (short + " " + keep.join(" ")).slice(0, 260);
};
const renderLines = (jsonl) => {
  const out = [];
  for (const l of jsonl.split("\n")) {
    if (!l || (!l.includes('"user"') && !l.includes('"assistant"') && !l.includes('"attachment"'))) continue;
    let o; try { o = JSON.parse(l); } catch { continue; }
    if (!o || o.isSidechain) continue;
    if (o.type === "user") {
      const c = o.message?.content;
      if (Array.isArray(c)) for (const x of c) {
        if (x && typeof x === "object" && x.type === "tool_result") {
          const r = (typeof x.content === "string" ? x.content : textOf(x.content)) || "";
          if (r.slice(0, 300).trim()) out.push("[도구 결과 앞부분] " + r.slice(0, 300).replace(/\n/g, " "));
        }
      }
      const h = humanOf(o);
      if (h != null) out.push({ human: h });
    } else if (o.type === "attachment") {
      const a = o.attachment || {};
      if (a.type === "queued_command") {
        const org = a.origin && typeof a.origin === "object" ? a.origin.kind : null;
        const txt = typeof a.prompt === "string" ? a.prompt : textOf(a.prompt);
        if (org === "human" && txt) out.push({ human: txt });
      }
    } else if (o.type === "assistant") {
      const c = o.message?.content;
      if (!Array.isArray(c)) continue;
      const tx = textOf(c).trim();
      if (tx) out.push("[AI] " + tx.slice(0, 1500));
      for (const u of c) if (u && typeof u === "object" && u.type === "tool_use") out.push("[도구 호출] " + argText(u.name, u.input));
    }
  }
  return out;
};

// 코덱스 rollout의 사용자·AI 발화만 읽는다. 사용자 역할로 기록된 지침·훅 주입도 제외한다.
const renderCodexLines = (jsonl) => {
  const out = [];
  for (const line of jsonl.split("\n")) {
    if (!line.includes('"response_item"')) continue;
    let row; try { row = JSON.parse(line); } catch { continue; }
    const p = row?.payload;
    if (row?.type !== "response_item" || p?.type !== "message" || !Array.isArray(p.content)) continue;
    if (p.role !== "user" && p.role !== "assistant") continue;
    const human = p.role === "user";
    const kinds = p.internal_chat_message_metadata_passthrough?.content_item_kinds;
    if (human && Array.isArray(kinds) && !kinds.includes("user.text")) continue;
    const textType = human ? "input_text" : "output_text";
    const text = p.content.filter((c) => c?.type === textType && typeof c.text === "string").map((c) => c.text).join("\n").trim();
    if (!text) continue;
    if (human) {
      if (/^(?:#\s*AGENTS\.md instructions\b|<[a-z][a-z0-9_-]*(?:\s|>)|\[관련 팀 지식)/i.test(text) || NOT_HUMAN_HEAD.some((h) => text.startsWith(h))) continue;
      out.push({ human: text });
    } else {
      out.push("[AI] " + head(text, 1500));
    }
  }
  return out;
};

const tailChars = (s, n) => { const a = Array.from(s); return a.length <= n ? s : a.slice(a.length - n).join(""); };
const conversationTail = (transcriptPath, prompt, n = CTX_CHARS) => {
  if (!transcriptPath || typeof transcriptPath !== "string") return "";
  let fd;
  try {
    fd = fs.openSync(transcriptPath, "r");
    const size = fs.fstatSync(fd).size;
    for (const want of [262144, 1048576]) {
      const len = Math.min(size, want), buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      let text = buf.toString("utf8");
      if (len < size) text = text.slice(text.indexOf("\n") + 1);   // 잘린 첫 줄은 버린다
      const items = HARNESS === "codex" ? renderCodexLines(text) : renderLines(text);
      //  지금 요청이 이미 기록에 들어가 있으면 뺀다 — 읽는 모델은 요청을 따로 받는다.
      const last = items[items.length - 1];
      if (last && typeof last === "object" && String(last.human).trim() === String(prompt).trim()) items.pop();
      const joined = items.map((x) => (typeof x === "object" ? "[사용자] " + String(x.human).slice(0, 1500) : x)).join("\n");
      if (Array.from(joined).length >= n || len >= size) return tailChars(joined, n);
    }
    return "";
  } catch { return ""; }
  finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* 닫힘 */ } }
};

(async () => {
  // 1) 프롬프트 — UserPromptSubmit stdin JSON 의 prompt
  const stdinData = await new Promise((resolve) => {
    let d = "", done = false; const fin = () => { if (!done) { done = true; resolve(d); } };
    try { process.stdin.setEncoding("utf8"); process.stdin.on("data", (c) => { d += c; if (d.length > 262144) fin(); }); process.stdin.on("end", fin); process.stdin.on("error", fin); setTimeout(fin, 600); }
    catch { fin(); }
  });
  let input = {};
  try { input = JSON.parse(stdinData || "{}"); } catch { return; }
  const seenFile = seenFileOf(input);
  if (input.hook_event_name === "PreCompact") {                 // 압축 → 이 대화의 기록을 비워 압축 뒤에 다시 소환되게 한다
    if (seenFile) {
      try { fs.rmSync(seenFile, { force: true }); } catch { /* 못 지우면 압축 뒤 재주입이 빠질 뿐이다 */ }
    }
    return;
  }

  // 게이트웨이 base + 토큰 (run-custom/session-preload 와 동일 출처)
  const gateway = () => {
    const HOME = process.env.LIVELY_HOME || os.homedir();
    const readLocal = (rel) => { try { return fs.readFileSync(path.join(HOME, ".lively", rel), "utf8").trim() || null; } catch { return null; } };
    const token = (process.env.LIVELY_TOKEN || "").trim() || readLocal("token");
    if (!token) return null;
    const base = ((process.env.LIVELY_GATEWAY_URL || "").trim() || readLocal("gateway-url") || "http://localhost:8080")
      .replace(/\/?(mcp)?\/*$/i, "").replace(/\/+$/, "");
    return { token, base };
  };
  const post = async (g, rel, body, ms) => {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms);
    try {
      const res = await fetch(`${g.base}${rel}`, {
        method: "POST", signal: ctl.signal,
        headers: { authorization: "Bearer " + g.token, "content-type": "application/json", ...SCOPE_HDRS },
        body: JSON.stringify(body),
      });
      return res.ok ? await res.json() : null;
    } catch { return null; }
    finally { clearTimeout(t); }
  };

  // 이 대화에 이미 넣은 지식은 뺀다. 뺀 자리를 더 낮은 순위로 채우지 않는다 — 무작위 문서 쌍의 31.6%가 기준선을 넘어서(#1617 0단계)
  //  채우면 턴마다 새 문서 4건이 들어온다. 주입은 종전 상위 4건의 부분집합으로 남는다.
  //  인덱스만 주입(본문 아님). 제목·소환키(name)·맞은 절의 자리·1줄 스니펫. 문서 벡터로 찾았으면(조각 색인이 덜 찼거나 되돌렸을 때) 자리 대신 유사도다.
  //  절의 자리를 싣는 까닭(#5204): 같은 후보를 세 형식으로 보여 판정시키면 일치 절을 보여 준 형식의 유의미 열람이 84.9% → 90.3% 로 올랐고 무관 열람은 구간 안이었다.
  //  notice — 넣을 지식이 없어도 붙이는 안내(두 단계 전달의 «더 고르는 중»). 지식만 «넣음» 기록에 남는다.
  const receipt = e => e.memory === true && typeof e.memory_receipt === "string" &&
    /^[0-9a-f]{64}$/.test(e.memory_receipt) ? e.memory_receipt : "";
  const seenKey = e => receipt(e) || e.name;
  const emit = async (all, lead, notice = "") => {
    let entries = Array.isArray(all) ? all.filter((e) => e && typeof e.name === "string") : [];
    if (seenFile) { const seen = readSeen(seenFile); entries = entries.filter(e => !seen.has(seenKey(e))); }
    if (!entries.length && !notice) return;
    // 소환은 역할과 동시에 돈다. 새 러너만 두 결과를 합칠 때 전달이 확인된 판을 뺀다.
    const lines = fmtEntries(entries);
    const merge = process.env.LIVELY_MERGE_RECALL === "1";
    const staged = merge && process.env.LIVELY_STAGE_INJECTION === "1";
    const body = staged || merge && entries.some(receipt)
      ? JSON.stringify({ livelyRecall: 1, header: HEADER, lead, lines, ids: entries.map(receipt), notice,
        keys: staged && seenFile ? entries.map(seenKey) : undefined })
      : HEADER + (entries.length ? lead + lines.join("\n") + "\n" : "") + (notice || "");
    // 읽는 쪽이 닫혔으면 콜백이 오류를 받고 error 이벤트도 터진다 — 삼켜서 exit 0 을 지키고, 못 나간 지식은 적지 않는다.
    process.stdout.on("error", () => {});
    const wrote = await new Promise((resolve) => { try { process.stdout.write(body, (err) => resolve(!err)); } catch { resolve(false); } });
    // 출력이 나간 뒤에 적는다 — 반대 순서면 그 사이 훅이 끊겼을 때 넣지 못한 지식이 «넣음» 으로 남아 이 대화엔 다시 안 온다.
    if (seenFile && wrote && !staged) {
      try { fs.mkdirSync(SEEN_DIR, { recursive: true, mode: 0o700 }); fs.appendFileSync(seenFile, entries.map(seenKey).join("\n") + "\n"); }
      catch { /* 못 적으면 다음 턴에 다시 주입될 뿐이다 */ }
    }
  };

  // #6183 v2 — 첫 도구 호출: 게이트웨이가 뒤에서 고른 소환을 받아 넣는다. 적어 둔 것이 없으면 파일 하나만 보고 끝난다(망에 안 나간다).
  if (input.hook_event_name === "PostToolUse") {
    if (!CAN_DEFER) { restDeliver(); return; }
    const pf = pendingFileOf(seenFile);
    if (!pf) { restDeliver(); return; }
    let pend;
    try { pend = JSON.parse(fs.readFileSync(pf, "utf8")); } catch { if (!fs.existsSync(pf)) restDeliver(pf); return; }
    const id = Number(pend && pend.id), at = Number(pend && pend.at);
    const drop = () => {   // 이 id 를 아직 들고 있을 때만 지운다 — 그 사이 새 요청이 새 id 를 적었을 수 있다
      try { const cur = JSON.parse(fs.readFileSync(pf, "utf8")); if (Number(cur && cur.id) === id) fs.rmSync(pf, { force: true }); }
      catch { /* 이미 없다 */ }
    };
    if (!Number.isSafeInteger(id) || id < 1 || !(Date.now() - at < PENDING_KEEP_MS)) { drop(); return; }
    const g = gateway();
    if (!g) return;
    const j = await post(g, "/api/ui/knowledge/recall/result", { id, via: "tool" }, DELIVER_FETCH_MS);
    if (!j || j.status === "pending") return;   // 망 실패 · 아직 고르는 중 — 다음 도구 호출이 다시 묻는다
    drop();                                      // done · failed · gone — 다시 묻지 않는다(게이트웨이도 한 번만 준다)
    if (j.status !== "done") return;             // 실패 · 없음에 실린 목록은 믿지 않는다
    await emit(j.entries, "앞서 알린 대로, 이번 요청에 맞춰 더 고른 팀 지식입니다. 관련되면 knowledge_get(name)으로 본문을 확인하고, 무관하면 무시하세요.\n");
    return;
  }

  // #6183 두 단계 전달 — 턴 끝(Stop): 첫 도구 호출이 없었거나 마지막 도구 뒤에 결과가 나왔으면 여기서 넣는다. 이 턴의 마지막 기회다.
  //  넣을 것이 있으면 «막기»(decision:block)로 이유에 실어 모델이 한 번 더 보게 한다 — 러너가 그것만 하네스에 넘긴다.
  //  이미 한 번 이어 가게 한 턴(stop_hook_active)이면 묻지도 않는다. 받든 못 받든 이 요청의 기다림은 여기서 끝낸다.
  if (input.hook_event_name === "Stop") {
    if (!CAN_DEFER) { restDeliver(); return; }
    if (input.stop_hook_active === true || input.stopHookActive === true) return;
    const pf = pendingFileOf(seenFile);
    if (!pf) { restDeliver(); return; }
    let pend;
    try { pend = JSON.parse(fs.readFileSync(pf, "utf8")); } catch { if (!fs.existsSync(pf)) restDeliver(pf); return; }
    const id = Number(pend && pend.id), at = Number(pend && pend.at);
    const drop = () => {
      try { const cur = JSON.parse(fs.readFileSync(pf, "utf8")); if (Number(cur && cur.id) === id) fs.rmSync(pf, { force: true }); }
      catch { /* 이미 없다 */ }
    };
    if (!Number.isSafeInteger(id) || id < 1 || !(Date.now() - at < PENDING_KEEP_MS)) { drop(); return; }
    const g = gateway();
    if (!g) { drop(); return; }
    const j = await post(g, "/api/ui/knowledge/recall/result", { id, via: "stop", wait_ms: STOP_WAIT_MS }, STOP_WAIT_MS + 1500);
    drop();
    if (!j || j.status !== "done") return;
    let entries = Array.isArray(j.entries) ? j.entries.filter((e) => e && typeof e.name === "string") : [];
    if (seenFile) { const seen = readSeen(seenFile); entries = entries.filter((e) => !seen.has(e.name)); }
    if (!entries.length) return;
    const reason = HEADER + "답을 마치기 전에, 이번 요청에 맞춰 더 고른 팀 지식이 도착했습니다. 답에 반영할 것이 있으면 이어서 보완하고, 없으면 짧게 마치세요.\n"
      + fmtEntries(entries).join("\n") + "\n";
    process.stdout.on("error", () => {});
    const wrote = await new Promise((resolve) => { try { process.stdout.write(JSON.stringify({ decision: "block", reason }) + "\n", (err) => resolve(!err)); } catch { resolve(false); } });
    if (seenFile && wrote) {
      try { fs.mkdirSync(SEEN_DIR, { recursive: true, mode: 0o700 }); fs.appendFileSync(seenFile, entries.map((e) => e.name).join("\n") + "\n"); }
      catch { /* 못 적으면 다음 턴에 다시 주입될 뿐이다 */ }
    }
    return;
  }

  // lively_prompt_injected: 작업 끝 알림·하위 에이전트 보고 같은 하네스 주입 메시지(러너가 kit/hooks/prompt-origin.mjs 로 판정).
  if (input.lively_prompt_injected) return;
  const prompt = String(input.prompt || "").trim();
  if (prompt.startsWith("/") || prompt.startsWith("!")) return; // 슬래시·뱅 커맨드 → 스킵
  if (NOT_HUMAN.test(prompt)) return;                           // 알림·메시지 → 스킵
  const mine = !!seenFile && ownDir();
  const prevFile = mine ? prevFileOf(seenFile) : null;
  const prev = prevFile ? readPrev(prevFile) : "";
  if (prevFile && prompt) writePrev(prevFile, prompt);          // 짧아서 건너뛰는 턴도 다음 턴에는 앞 턴이다
  //  새 사람 요청 — 지난 요청의 소환이 아직 안 들어갔으면 버린다(그 요청의 일이 끝났다).
  const pf = mine ? pendingFileOf(seenFile) : null;
  if (pf) { try { fs.rmSync(pf, { force: true }); } catch { /* 없으면 그만 */ } }
  if (prompt.length < MIN_PROMPT_CHARS) return;                 // 짧음 → 스킵

  const g = gateway();
  if (!g) return;
  //  나중 전달(#6183) — 기록 폴더가 내 것이고 나중 전달을 받을 수 있을 때만 청한다.
  const defer = !!pf && CAN_DEFER;
  const modeFile = mine ? modeFileOf(seenFile) : null;
  const lastMode = modeFile ? readMode(modeFile) : "";
  const ctx = defer && (lastMode === "on" || lastMode === "shadow") ? conversationTail(input.transcript_path, prompt) : "";

  // 의미 유사 지식 회수(절대 관련도 게이팅) — knowledge_recall. 무관/임베딩 off → 빈 결과. v2 on 이면 {pending, recall_id}.
  const j = await post(g, "/api/ui/knowledge/recall",
    { text: head(prompt, 3000), ...(prev ? { prev } : {}), ...(defer ? { defer: true, ...(ctx ? { ctx } : {}) } : {}) }, FETCH_MS);
  if (!j) return;
  if (modeFile) { try { fs.writeFileSync(modeFile, String(j.v2 === "on" || j.v2 === "shadow" ? j.v2 : "off"), { mode: 0o600 }); } catch { /* 다음 요청이 끝부분 없이 갈 뿐이다 */ } }
  if (j.pending && pf && Number.isSafeInteger(Number(j.recall_id)) && Number(j.recall_id) > 0) {
    try { fs.writeFileSync(pf, JSON.stringify({ id: Number(j.recall_id), at: Date.now() }), { mode: 0o600 }); }
    catch { /* 못 적으면 이번 요청의 소환이 빠질 뿐이다 */ }
  }
  //  v2 on(두 단계) — 첫 단계 상위 2건을 지금 넣고 «더 고르는 중» 안내를 붙인다. 기다림을 못 적었으면(기록 폴더 문제) 안내는 거짓이 되니 붙이지 않는다.
  if (j.pending && pf && fs.existsSync(pf)) {
    await emit(j.entries, "아래는 이 요청과 가장 가까운 팀 지식입니다(먼저 넣음). 관련되면 knowledge_get(name)으로 본문을 확인하고, 무관하면 무시하세요.\n", PENDING_NOTICE);
    return;
  }
  // 관련 지식 없음 → 무주입(게이팅의 핵심 — 모든 프롬프트를 오염시키지 않는다)
  await emit(j.entries, "아래는 이 요청과 의미적으로 가까운 기존 팀 지식입니다. 관련되면 knowledge_get(name)으로 본문을 확인하고, 무관하면 무시하세요.\n");
})().then(() => process.exit(0)).catch(() => process.exit(0));
