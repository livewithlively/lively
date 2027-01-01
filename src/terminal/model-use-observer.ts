// #6336 — control의 sent는 접수일 뿐이다. 요청 뒤 새로 적힌 하네스 사실만 사용 기억으로 승격한다.
// 대기열이 HTTP의 8초 대기를 넘겨도 관측은 계속하며, 새 전환 요청은 같은 세션의 옛 관측을 취소한다.
import { rememberUsedModel } from "./last-used-model.js";
import type { ByteReader } from "./harness-io/window.js";

interface Cursor { key: string; offset: number }
interface ReadResult { cursor: Cursor; lines: string }
interface UseSession { id: string; owner: string; kind?: string | null; harness: string; flags: Record<string, string> }
interface Observation { model?: string; effort?: string; at?: number }

/** 요청/LLM 본문은 증거가 아니다. Codex의 적용 이벤트·턴 설정, Claude의 로컬 명령 결과/실제 응답만 본다. */
export function appliedModelUse(lines: string, harness: string, since: number): Observation {
  const out: Observation = {};
  for (const line of lines.split("\n")) {
    let o: any;
    try { o = JSON.parse(line); } catch { continue; }
    if (o.isSidechain || !Number.isFinite(Date.parse(o.timestamp)) || Date.parse(o.timestamp) < since) continue;
    let changed = false;
    if (harness === "codex") {
      const settings = o.type === "event_msg" && o.payload?.type === "thread_settings_applied" ? o.payload.thread_settings
        : o.type === "turn_context" ? o.payload : null;
      if (typeof settings?.model === "string") { out.model = settings.model; changed = true; }
      const effort = o.type === "turn_context" ? settings?.effort ?? settings?.reasoning_effort : settings?.reasoning_effort;
      if (typeof effort === "string") { out.effort = effort; changed = true; }
    } else if (harness === "claude") {
      if (o.type === "assistant" && typeof o.message?.model === "string" && !o.message.model.startsWith("<")) { out.model = o.message.model; changed = true; }
      if (o.type === "assistant" && typeof o.effort === "string") { out.effort = o.effort; changed = true; }
      const stdout = o.type === "user" && typeof o.message?.content === "string" ? /<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/.exec(o.message.content)?.[1]?.replace(/\u001b\[[0-9;]*m/g, "") : "";
      const model = /\bSet model to\s+([^\n<]+?)(?:\s+and saved\b|$)/i.exec(stdout || "")?.[1];
      const effort = /\b(?:Set|Changed) (?:effort(?: level)?|reasoning effort) to\s+([a-z]+)/i.exec(stdout || "")?.[1];
      if (model) { out.model = model.trim(); changed = true; }
      if (effort) { out.effort = effort.toLowerCase(); changed = true; }
    }
    if (changed) out.at = Date.parse(o.timestamp);
  }
  return out;
}

/**
 * #6782 — 옮긴 클로드 대화를 이어 열 모델. 마지막으로 답한 모델의 정확한 이름이고, 그 뒤에 사람이 모델을 바꿨으면 바꾼 별칭이다.
 * 세션의 flags 로는 알 수 없다. 거기엔 처음 연 별칭만 있고, 클로드는 도중에 바꿔도 갱신하지 않는다.
 * 원문은 수십 MB 일 수 있어 끝에서부터 한 줄씩 본다. 못 찾으면 없다(flags 대로 뜬다).
 */
export function carriedClaudeModel(transcript: Buffer): string | undefined {
  for (let end = transcript.length, start: number; end > 0; end = start - 1) {
    start = transcript.lastIndexOf(10, end - 1) + 1;
    const line = transcript.subarray(start, end);
    if (!line.includes('"assistant"') && !line.includes("Set model to")) continue;
    const { model } = appliedModelUse(line.toString("utf8"), "claude", 0);
    if (model) return /^claude-[a-z0-9-]+$/.test(model) ? model : /^(?:fable|opus|sonnet|haiku)\b/i.exec(model)?.[0].toLowerCase();
  }
  return undefined;
}

const modelMatches = (actual: string | undefined, want: string): boolean => {
  if (!actual) return false;
  if (actual === want) return true;
  const slug = actual.toLowerCase().replace(/^claude-/, "").replace(/[\s._]+/g, "-");
  return slug === want || (['opus', 'sonnet', 'haiku', 'fable'].includes(want) && slug.startsWith(want + '-'));
};

/** 하네스가 남긴 대화 원문. key 는 대화 번호다. */
export interface WrittenTalk { key: string; size: number; read<T>(fn: (r: ByteReader) => Promise<T>): Promise<T> }
/** 대화창과 같은 검증된 대화 좌표/파일 관문을 재사용한다. */
export async function openTalk(id: string, nodeId: string): Promise<WrittenTalk | null> {
  if (nodeId) {
    const { prefetchReader } = await import("./harness-io/window.js");
    const { nodeSessionMapFor } = await import("../sessions/session-state.js");
    const { nodeRpc } = await import("../node/registry.js");
    const { nodeTranscriptSize, readNodeTranscriptRange } = await import("./node-chat-transcript.js");
    const mapped = (await nodeSessionMapFor([id])).get(id);
    if (!mapped || mapped.node_id !== nodeId) return null;
    const o = { nodeId, sessionId: id, threadId: mapped.conv_uuid, rpc: nodeRpc };
    const size = await nodeTranscriptSize(o);
    if (size === null) return null;
    return { key: mapped.conv_uuid, size, read: (fn) => fn(prefetchReader((a, b) => readNodeTranscriptRange(o, a, b), size)) };
  }
  const { resolveTranscript } = await import("./transcript-locate.js");
  const t = await resolveTranscript(id);
  return t.ok ? { key: t.uuid, size: t.found.size, read: (fn) => t.tfs.read(t.found.file, t.found.size, fn) } : null;
}

/** 한 번에 최대 256KiB, 반 줄은 다음 관측으로 남긴다. */
async function readUse(id: string, nodeId: string, cursor: Cursor | null): Promise<ReadResult | null> {
  const { readAlignedWindow } = await import("./harness-io/window.js");
  const talk = await openTalk(id, nodeId);
  if (!talk) return null;
  const { key, size } = talk;
  const start = !cursor ? Math.max(0, size - 256 * 1024) : cursor.key === key ? Math.min(cursor.offset, size) : 0;
  const win = await talk.read((r) => readAlignedWindow(r, size, start, Math.min(size, start + 256 * 1024), false));
  return { cursor: { key, offset: win.to }, lines: win.data.toString("utf8") };
}

const watching = new Map<string, symbol>();
const sleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms).unref(); });
interface WatchDeps {
  read: (cursor: Cursor | null) => Promise<ReadResult | null>;
  save: typeof rememberUsedModel;
  pause: (ms: number) => Promise<void>;
  defer: (work: Promise<void>) => void;
  now: () => number;
  polls: number;
}

/** 실행 경계의 시험 seam: 실패 전송이면 관측/저장 0, 접수·pending이면 새 적용 사실을 기다린다. */
export async function sendWithModelMemory<T extends { failed: string | null }>(
  actor: string, session: UseSession | undefined, nodeId: string,
  wanted: { model?: string; effort?: string }, flags: Record<string, string>, send: () => Promise<T>,
  deps: Partial<WatchDeps> = {},
): Promise<T> {
  if (!session || actor !== session.owner || session.kind !== "human" || !['codex', 'claude'].includes(session.harness)) return send();
  const d: WatchDeps = {
    read: (cursor) => readUse(session.id, nodeId, cursor),
    save: rememberUsedModel, pause: sleep,
    defer: (work) => { void work.catch(() => undefined); }, now: Date.now, polls: 360, ...deps,
  };
  const token = Symbol();
  watching.set(session.id, token);
  const since = d.now();
  const baseline = await d.read(null).catch(() => null);
  const known = appliedModelUse(baseline?.lines ?? "", session.harness, 0);
  let cursor = baseline?.cursor ?? { key: "", offset: 0 };
  let sent: T;
  try { sent = await send(); } catch (err) { if (watching.get(session.id) === token) watching.delete(session.id); throw err; }
  if (sent.failed) { if (watching.get(session.id) === token) watching.delete(session.id); return sent; }
  d.defer((async () => {
    const observed: Observation = {};
    try {
      for (let i = 0; i < d.polls && watching.get(session.id) === token; i++) {
        const got = await d.read(cursor).catch(() => null);
        if (watching.get(session.id) !== token) return;
        if (got) { cursor = got.cursor; Object.assign(observed, appliedModelUse(got.lines, session.harness, since)); }
        if ((!wanted.model || modelMatches(observed.model, wanted.model)) && (!wanted.effort || observed.effort === wanted.effort)) {
          const actualModel = observed.model || known.model;
          // 모델을 요청한 경우는 검증된 요청 별칭, 강도만 요청한 경우는 실제 관측한 모델을 보존한다.
          const model = wanted.model || (session.harness === "claude" ? /^(?:claude-)?(opus|sonnet|haiku|fable)(?:[- .]|$)/i.exec(actualModel || "")?.[1]?.toLowerCase() : actualModel) || flags["--model"] || "";
          // Claude의 모델 전환은 기존 강도를 유지한다. Codex는 모델이 바뀌며 강도가 초기화될 수 있어
          // 그 경우에는 새 적용 이벤트의 강도 또는 호출자가 모델 지원 여부를 검사한 flags만 쓴다.
          const effort = observed.effort ?? (session.harness === "claude" ? known.effort : undefined) ?? flags["--effort"] ?? "";
          if (watching.get(session.id) !== token) return;
          await d.save(actor, { ...session, usedAt: observed.at, flags: { ...flags, "--model": model, "--effort": effort } });
          return;
        }
        await d.pause(Math.min(1000 + i * 500, 10_000));
      }
    } finally { if (watching.get(session.id) === token) watching.delete(session.id); }
  })());
  return sent;
}
