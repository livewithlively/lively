// ChatGPT 에 연결된 앱의 원문 → 저장 단계의 공통 꼴 (#5999) — **순수**. 지메일과 슬랙이다.
//
//  ── 슬랙(#6533) ── ChatGPT 의 Slack 앱은 Claude 의 Slack 커넥터와 도구 이름 · 설명이 같다(앱 디렉터리 실측 2026-12-21). 그래서 바꿔 놓지 않고
//   이름만 떼어 같은 해석기(connector-parse)에 넘긴다. 결과의 모양이 다르면 그 해석기가 «제 모양이 아니다» 로 가려 못 푼 결과로 남는다 —
//   읽은 위치도, 볼 수 있는 구성원도 옮기지 않는다.
//
//  ── 지메일 ──
//
//  도구 이름 · 인자 · 결과가 Claude 커넥터와 다르다. 여기서 Claude 지메일의 꼴(search_threads · get_message)로 바꿔 놓으면, 단위별로 나누고
//   «다 읽었다» 를 판정하는 자리(collect-plan harvestUnits)와 자료로 만드는 자리(connector-parse gmailItem)가 제공자를 몰라도 된다 —
//   같은 메일은 어느 길로 들어와도 같은 좌표(메시지 id) · 같은 칸이 된다.
//
//  형식 근거(실측 2026-12-15, codex 0.172.0 · 지식 chatgpt-apps-codex-impl-plan-5999 «일곱째 덧붙임»): 내용은 structuredContent 에 온다
//   (원문 기록에는 그 JSON 글로 담긴다 — direct/channel hookResponse).
//   · get_profile   {id, name, email, …}
//   · search_emails {emails:[{id, thread_id, from_, subject, …}], next_page_token: 글 | null} — 빈 검색은 emails: [] · null
//   · read_email    {id, thread_id, label_ids, snippet, internal_date(밀리초 글), payload:{mime_type, filename, headers:[{name,value}],
//                    body:{size, base64_url_content, content, attachment_id}, parts:[…같은 짜임] | null}}
//  제 모양이 아니면 json 을 비운다(null) — harvestUnits 가 «풀지 못한 결과» 로 세고 읽은 위치를 옮기지 않는다. 검색의 메일 하나라도 id 가
//   제 꼴이 아니면 그 쪽 전체가 그렇다: 그 메일을 조용히 빠뜨리고 «다 읽었다» 로 적지 않게.
import { stripHtml } from "../../connectors/gmail-html.js";
import { captureOf, SLACK_READ_TOOLS, type Capture, type CaptureFile } from "./connector-parse.js";

const isRec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const GMAIL_ID = /^[0-9a-f]{10,24}$/i;
const MAIL = /^[^@\s]+@[^@\s]+$/;
/** 원문 기록의 도구 이름 — direct/channel captureToolName 이 적는 꼴. */
const TOOL = /^mcp__codex_apps__gmail\.([a-z_]+)$/;
const SLACK_TOOL = /^mcp__codex_apps__slack\.([a-z_]+)$/;
const MAX_PART_DEPTH = 10;

/** 첨부가 아닌 첫 본문 조각 — 겹친 parts 를 앞에서부터 깊이 훑는다(구글 API 커넥터 extractBodyText 와 같은 차례). */
function partText(part: unknown, mime: string, depth = 0): string | null {
  if (!isRec(part) || depth > MAX_PART_DEPTH) return null;
  const body = isRec(part.body) ? part.body : {};
  //  이름이 있거나 첨부 id 가 있는 조각은 첨부 파일이다 — 첨부한 .txt 가 메일 본문이 되지 않게.
  if (String(part.mime_type ?? "").toLowerCase() === mime && !str(part.filename) && !str(body.attachment_id)) {
    const b64 = str(body.base64_url_content);
    const text = str(body.content) || (b64 ? Buffer.from(b64, "base64url").toString("utf8") : "");
    if (text) return text;
  }
  for (const p of Array.isArray(part.parts) ? part.parts : []) {
    const t = partText(p, mime, depth + 1);
    if (t) return t;
  }
  return null;
}

/** 메일 본문 — text/plain 이 먼저, 없으면 HTML 을 글로(Claude 커넥터도 글 본문이 없으면 HTML 을 글로 바꿔 준다). 둘 다 없으면 null. */
export function chatgptMailBody(payload: unknown): string | null {
  const plain = partText(payload, "text/plain");
  if (plain) return plain;
  const html = partText(payload, "text/html");
  return html ? stripHtml(html) || null : null;
}

function profileJson(j: Record<string, unknown>): Record<string, unknown> | null {
  const email = str(j.email)?.trim().toLowerCase();
  return email && MAIL.test(email) ? { email } : null;
}

function searchJson(j: Record<string, unknown>): Record<string, unknown> | null {
  const next = j.next_page_token;
  if (j.error != null || !Array.isArray(j.emails) || !(next == null || typeof next === "string")) return null;
  const threads: unknown[] = [];
  for (const e of j.emails) {
    const id = isRec(e) ? str(e.id) : null;
    if (!id || !GMAIL_ID.test(id)) return null;
    threads.push({ id: str((e as Record<string, unknown>).thread_id) || id, messages: [{ id }] });
  }
  return { threads, ...(next ? { nextPageToken: next } : {}) };
}

function messageJson(j: Record<string, unknown>): Record<string, unknown> | null {
  const id = str(j.id);
  if (j.error != null || !id || !GMAIL_ID.test(id) || !isRec(j.payload)) return null;
  const headers = Array.isArray(j.payload.headers) ? j.payload.headers : [];
  const header = (name: string): string | null => {
    for (const h of headers) if (isRec(h) && String(h.name ?? "").toLowerCase() === name) return str(h.value);
    return null;
  };
  return {
    id, threadId: str(j.thread_id), subject: header("subject"), sender: header("from"), date: header("date"), internalDate: j.internal_date,
    plaintextBody: chatgptMailBody(j.payload), snippet: str(j.snippet), labelIds: j.label_ids,
  };
}

/** 원문 한 건 → 공통 꼴. 아는 도구가 아니면(Claude 판의 원문 포함) null — 제공자가 섞인 원문을 받지 않는다. */
export function readChatgptCapture(c: CaptureFile): Capture | null {
  const slack = isRec(c) ? SLACK_TOOL.exec(str(c.tool_name) ?? "")?.[1] : undefined;
  if (slack) return (SLACK_READ_TOOLS as readonly string[]).includes(slack) ? { ...captureOf("Slack", slack, c), provider: "chatgpt" } : null;
  const name = isRec(c) ? TOOL.exec(str(c.tool_name) ?? "")?.[1] : undefined;
  if (name !== "get_profile" && name !== "search_emails" && name !== "read_email") return null;
  const raw = captureOf("Gmail", name, c);
  const j = isRec(raw.json) ? raw.json : null;
  const provider = "chatgpt" as const;
  if (name === "get_profile") return { ...raw, provider, json: j && profileJson(j) };
  if (name === "read_email") return { ...raw, provider, tool: "get_message", input: { messageId: raw.input.message_id }, json: j && messageJson(j) };
  const token = str(raw.input.next_page_token);
  return { ...raw, provider, tool: "search_threads", input: { query: raw.input.query, ...(token ? { pageToken: token } : {}) }, json: j && searchJson(j) };
}

/**
 * 한 판의 원문 → 공통 꼴. 메일함 주소(get_profile)를 메일마다 찍는다 — Claude 결과에서 메일함을 가리는 칸(viewUrl 의 authuser)과 같은 자리라,
 *  남의 메일함이면 저장 단계가 그 단위에 넣지 않는다(stray).
 *  ⚠ 메일함 주소를 모르면 **메일을 하나도 돌려주지 않는다** — 누구의 메일함인지 모르는 글을 그 사람 단위에 넣지 않는다.
 *   다른 앱(슬랙)의 원문은 메일함과 상관없다 — 메일함을 확인하지 못한 판이어도 그대로 돌려준다.
 */
export function readChatgptCaptures(files: readonly CaptureFile[]): Capture[] {
  const caps = files.map(readChatgptCapture).filter((c): c is Capture => !!c);
  const boxes = new Set(caps.filter((c) => c.tool === "get_profile" && c.error == null).map((c) => (isRec(c.json) ? String(c.json.email) : "")));
  const box = boxes.size === 1 ? [...boxes][0] : "";
  const stamp = (m: unknown): unknown => (isRec(m) ? { ...m, viewUrl: `https://mail.google.com/mail/?authuser=${encodeURIComponent(box)}#all/${String(m.id)}` } : m);
  return caps.flatMap((c): Capture[] => {
    if (c.connector !== "Gmail" || c.tool === "get_profile" || c.error != null) return [c];
    if (!box) return [];
    if (!isRec(c.json)) return [c];
    if (c.tool === "get_message") return [{ ...c, json: stamp(c.json) }];
    const threads = (c.json.threads as Array<{ id: string; messages: unknown[] }>).map((t) => ({ ...t, messages: t.messages.map(stamp) }));
    return [{ ...c, json: { ...c.json, threads } }];
  });
}
