// 슬랙 화면 조각(#6668) — 순수. 단추에는 추측할 수 없는 글(token)과 몇 번째인지만 싣는다. 무엇을 고르는지 · 누가 누를 수 있는지는 표에만 있다.
//  글은 표준 마크다운(markdown 블록 · markdown_text)으로 보낸다. 슬랙의 한 글 상한은 12,000자다(docs.slack.dev/reference/block-kit/blocks/markdown-block).
import type { Controls, OutMessage } from "../adapter.js";
import type { Signal, SignalPlace } from "../signal.js";
import { escapeMrkdwn, quiet, solidBold } from "./text.js";

/** 우리 단추의 action_id 앞 글 — 이 앞 글이 없는 단추는 앱의 것이다(종전 경로로 넘긴다). */
export const ACTION_PREFIX = "lvm:";
const TOKEN_RE = /^[A-Za-z0-9_-]{20,64}$/;
const cut = (s: string, n: number): string => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const plain = (s: string, n: number): Record<string, unknown> => ({ type: "plain_text", text: cut(s, n) || "?", emoji: false });
const button = (token: string, act: string, label: string, style?: "primary" | "danger"): Record<string, unknown> =>
  ({ type: "button", action_id: `${ACTION_PREFIX}${act}`, text: plain(label, 75), value: token, ...(style ? { style } : {}) });
const actions = (elements: Array<Record<string, unknown>>): Array<Record<string, unknown>> => {
  const out: Array<Record<string, unknown>> = [];
  for (let n = 0; n < elements.length; n += 25) out.push({ type: "actions", elements: elements.slice(n, n + 25) });
  return out;
};
/** 체크박스 하나에 담는 선택지 수(슬랙 상한). 넘으면 번호 답으로 받는다. */
const CHECKBOX_MAX = 10;

/** 선택지를 글로도 적는다 — 단추가 보이지 않는 자리(알림 · 옛 화면)에서도 번호로 답할 수 있게. */
function choiceText(c: Extract<Controls, { kind: "choice" }>): string {
  const lines = c.options.map((o, n) => `${n + 1}. ${cut(o.label, 200)}${o.description ? ` — ${cut(o.description, 300)}` : ""}`);
  const how = c.multiple ? "여러 개를 고를 수 있어요. 번호로 답해도 돼요(예: 1, 3)." : c.allowText ? "번호로 답하거나, 원하는 내용을 이 스레드에 써 주세요." : "번호로 답해도 돼요.";
  return [...lines, "", how].join("\n");
}
function controlBlocks(c: Controls): Array<Record<string, unknown>> {
  if (c.kind === "stop") return actions([button(c.token, "stop", "중단")]);
  if (c.kind === "approval") return actions(c.options.map((o, n) => button(c.token, `pick:${n}`, o.label, o.tone === "no" || o.tone === "risky" ? "danger" : o.tone === "yes" && n === 0 ? "primary" : undefined)));
  if (!c.multiple) return actions(c.options.map((o, n) => button(c.token, `pick:${n}`, `${n + 1}. ${o.label}`)));
  if (c.options.length > CHECKBOX_MAX) return [];
  return actions([
    { type: "checkboxes", action_id: `${ACTION_PREFIX}mark`, options: c.options.map((o, n) => ({ text: plain(`${n + 1}. ${o.label}`, 75), value: String(n) })) },
    button(c.token, "submit", "보내기", "primary"),
  ]);
}
/** 보낼 글의 전체 마크다운 — 이름 · 값 줄과 선택지 번호까지. */
export function bodyText(m: OutMessage): string {
  const fields = (m.fields ?? []).map((f) => `**${cut(f.name, 40)}**: ${f.value}`).join("\n");
  const choice = m.controls?.kind === "choice" ? choiceText(m.controls) : "";
  return solidBold(quiet([m.text, fields, choice].filter((x) => x.trim()).join("\n\n")));
}

/** 알림에 쓸 맨글 — 블록이 있는 글의 알림(휴대폰 · 화면 읽기)은 마크다운을 풀지 않아 별표와 주소가 그대로 보인다. */
const unmarked = (md: string): string => md.replace(/(?<!\\)\[([^\]\n]*)\]\([^)\n]*\)/g, "$1").replace(/\*\*|~~|\u2060/g, "").replace(/\\([!-/:-@[-`{-~])/g, "$1");

export function profileBlocks(profile: NonNullable<OutMessage["profile"]>): Record<string, unknown>[] {
  return [{ type: "context", elements: [
    ...(profile.image ? [{ type: "image", image_url: profile.image, alt_text: profile.name }] : []),
    { type: "plain_text", text: profile.name + " · 에이전트", emoji: false },
  ] }];
}

/**
 * 보낼 칸. 단추가 있거나 나중에 단추를 뗄 글(rich)은 블록으로, 답 글은 markdown_text 하나로 보낸다. 고칠 때도 같은 꼴로 보내야 슬랙이 앞 블록을 남기지 않는다.
 *  text 는 알림과 화면 읽기에 쓰는 글이다.
 */
export function messageArgs(m: OutMessage, rich: boolean): Record<string, unknown> {
  const text = bodyText(m).slice(0, 11_900);
  if (!rich && !m.controls && !m.profile) return { markdown_text: text };
  const people = (m.call?.people ?? []).filter((id) => /^[UW][A-Z0-9]{1,30}$/.test(id)).slice(0, 10);
  return {
    text: cut(escapeMrkdwn(unmarked(text)), 2000),
    blocks: [
      ...(m.profile ? profileBlocks(m.profile) : []),
      { type: "markdown", text },
      ...(people.length ? [{ type: "context", elements: [{ type: "mrkdwn", text: `${escapeMrkdwn(m.call!.label)}: ${people.map((id) => `<@${id}>`).join(" ")}` }] }] : []),
      ...(m.controls ? controlBlocks(m.controls) : []),
    ],
  };
}

// ── 받은 누름 ───────────────────────────────────────────────────────────────────────────────
const objOf = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null);
const sOf = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

/** 우리 단추를 누른 상호작용이면 읽은 값, 아니면 null(앱의 단추). «mark»(체크만 함)는 아무 일도 아니라 "idle" 이다. */
export function readPress(payload: Record<string, unknown>, place: SignalPlace, externalId: string): Extract<Signal, { kind: "press" }> | "idle" | null {
  if (payload.type !== "block_actions") return null;
  const a = objOf(Array.isArray(payload.actions) ? payload.actions[0] : null);
  const id = sOf(a?.action_id);
  if (!a || !id?.startsWith(ACTION_PREFIX)) return null;
  const act = id.slice(ACTION_PREFIX.length);
  if (act === "mark") return "idle";
  const token = sOf(a.value);
  if (!token || !TOKEN_RE.test(token)) return "idle";
  const pick = /^pick:(\d{1,2})$/.exec(act);
  const base = { kind: "press" as const, place, sender: { externalId }, token };
  if (act === "stop") return { ...base, act: "stop", index: null, selected: [] };
  if (pick) return { ...base, act: "pick", index: Number(pick[1]), selected: [Number(pick[1])] };
  if (act !== "submit") return "idle";
  const values = objOf(objOf(payload.state)?.values) ?? {};
  const selected: number[] = [];
  for (const block of Object.values(values)) {
    const opts = objOf(objOf(block)?.[`${ACTION_PREFIX}mark`])?.selected_options;
    for (const o of Array.isArray(opts) ? opts : []) {
      const n = Number(sOf(objOf(o)?.value) ?? NaN);
      if (Number.isInteger(n) && n >= 0 && n < CHECKBOX_MAX && !selected.includes(n)) selected.push(n);
    }
  }
  return { ...base, act: "submit", index: null, selected: selected.sort((x, y) => x - y) };
}
