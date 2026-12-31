// 같은 세션 안에서 AI 바꾸기 (#6520) — 대화 기록을 옮겨 갈 AI 의 형식으로 바꿔 두고, 지금 AI 를 멈춘다.
//
//  종전 «다른 AI 로 전환»(session-handoff.ts)은 새 세션을 만들고 최근 문답만 첫 지시에 넣었다. 여기서는 세션이 그대로다: 세션 id · 작업 폴더 ·
//   프로젝트 · 태스크 · 초대 · 보내지 못한 지시가 남고, 장부의 «무엇으로 도는가» 만 바뀐다(session-state.switchSessionAi). 다시 띄우는 일은
//   [이어서 열기]와 같은 복원 라우트가 한다 — 새로 고른 AI 가 바뀐 기록을 제 대화로 이어 연다.
//  원래 AI 는 부르지 않는다. 한도가 끝났거나 이미 꺼진 세션도 기록 파일만 있으면 된다(원준 2026-12-24).
//
//  순서가 안전장치다: **옮길 기록을 먼저 만들어 제자리에 둔 뒤** 지금 AI 를 멈춘다. 기록을 못 읽거나 못 두면 세션은 돌던 그대로다.
//   멈추는 사이 기록이 자랐으면(마지막 답이 막 적혔다) 다시 만든다.
import { HttpError } from "../http-error.js";
import { logger } from "../log.js";
import { AUTO_MODE_FLAG, knowsModel, type Harness } from "./catalog.js";
import { effortAllowed, modelEfforts, type ModelMenu } from "./harness-models.js";
import { harnessIo } from "./harness-io/adapter.js";
import { canConvertTo, collectItems, convertItems, type Converted, type ConvertItem } from "./harness-io/transcript-convert.js";
import type { ParseState } from "./harness-io/chat-line.js";
import { forkSourceChunks, type ForkSource, type LastUse } from "./session-fork-copy.js";

/** 이 둘 사이는 같은 세션 안에서 바꾼다 — 읽기와 쓰기를 다 실측한 하네스끼리만. 그 밖은 종전 전환(새 세션 + 요약)이다. */
export const canSwitchInPlace = (from: string, to: string): boolean => from !== to && canConvertTo(from) && canConvertTo(to);

/** 옮겨 간 뒤의 실행 설정 — 모델 · 추론 강도는 그 AI 로 마지막에 쓴 값(없으면 그 AI 의 기본값), **승인 방식은 이 세션의 것 그대로**.
 *  모델 이름은 AI 마다 달라 못 옮기지만, 「확인 후 실행」으로 두던 세션이 AI 를 바꿨다고 묻지 않고 실행하면 안 된다. */
export function switchFlags(now: Record<string, string>, last: object | undefined): Record<string, string> {
  const flags = Object.fromEntries(Object.entries(last ?? {}).filter(([, v]) => !!v)) as Record<string, string>;
  const mode = now[AUTO_MODE_FLAG];
  return mode === undefined ? flags : { ...flags, [AUTO_MODE_FLAG]: mode };
}

/** 그 AI 로 마지막에 쓴 모델 · 추론 강도에서 **이 세션이 도는 컴퓨터가 받는 것만** 남긴다(새 세션 폼의 modelDefault 와 같은 규칙).
 *  마지막 값은 사람마다 하나라 다른 컴퓨터에서 쓴 새 모델일 수 있다. 그대로 넘기면 세션 만들기가 400 으로 거절해, 이미 멈춘 세션이 다시 열리지
 *  않는다(운영 실측 2026-12-25). 모델을 못 받으면 강도도 버린다 — 강도는 그 모델에 맞춰 고른 값이다. */
export function usableModel(last: object | undefined, h: Pick<Harness, "key" | "flags" | "effortsByModel"> | undefined, menu: ModelMenu | null): Record<string, string> {
  const { "--model": model = "", "--effort": effort = "" } = (last ?? {}) as Record<string, string | undefined>;
  const choices = (name: string): string[] | undefined => h?.flags.find((f) => f.name === name)?.choices?.filter(Boolean);
  if (model && !(h && knowsModel(h, model, menu?.models))) return {};
  const efforts = model ? modelEfforts(h?.effortsByModel, menu, model) : undefined;
  const keep = !!effort && effortAllowed(choices("--effort"), menu, model, effort) && (!efforts || efforts.includes(effort));
  return { ...(model ? { "--model": model } : {}), ...(keep ? { "--effort": effort } : {}) };
}

export interface SwitchFacts {
  from: string; to: string; labelOf(h: string): string;
  mine: boolean; superseded: boolean; moving: boolean; hasConv: boolean;
  /** 그 컴퓨터에서 직접 띄운 것을 발견한 행 — 작업 폴더 좌표를 몰라 복원 라우트가 되살리지 않는다. */
  noRoot: boolean;
  /** 다른 컴퓨터에서 도는 세션일 때만. canRead · canPlace = 그 컴퓨터의 프로그램이 꺼진 세션의 기록을 읽을 줄 · 둘 줄 아나. */
  node?: { online: boolean; harnesses: readonly string[] | null; canRead: boolean; canPlace: boolean };
}
/** 바꿀 수 없으면 그 까닭. **AI 를 멈추기 전에** 다 잰다 — 멈춘 뒤에 못 읽거나 못 되살리면 돌던 세션만 잃는다. */
export function switchRefusal(f: SwitchFacts): { status: number; message: string } | null {
  const no = (status: number, message: string): { status: number; message: string } => ({ status, message });
  if (!f.mine) return no(403, "본인이 만든 세션만 AI를 바꿀 수 있습니다.");
  if (f.superseded) return no(409, "이 세션은 이미 다른 세션으로 이어졌습니다. 이어진 세션에서 바꿔 주세요.");
  if (f.from === f.to) return no(409, `이 세션은 이미 ${f.labelOf(f.to)}로 돌고 있습니다. 화면을 새로 고쳐 주세요.`);
  if (!canSwitchInPlace(f.from, f.to)) return no(400, `${f.labelOf(f.from)}에서 ${f.labelOf(f.to) || "그 AI"}로는 같은 세션 안에서 바꿀 수 없습니다.`);
  if (f.moving) return no(409, "이 세션의 컴퓨터를 바꾸고 있어요. 끝나면 다시 골라 주세요.");
  if (f.noRoot) return no(409, "이 세션은 그 컴퓨터에서 직접 만들어진 것이라 작업 폴더 위치를 몰라 AI를 바꿀 수 없습니다. 그 컴퓨터에서 바꿔 주세요.");
  if (f.node) {
    if (!f.node.online) return no(409, "이 세션이 있는 컴퓨터가 지금 연결돼 있지 않습니다. 켜지면 다시 골라 주세요.");
    if (f.node.harnesses?.length && !f.node.harnesses.includes(f.to)) return no(409, `이 세션이 있는 컴퓨터에 ${f.labelOf(f.to)}가 설치돼 있지 않습니다.`);
    if (!f.node.canRead || !f.node.canPlace) return no(409, "이 세션이 있는 컴퓨터의 라이블리 프로그램이 아직 이 기능을 모릅니다. 프로그램은 스스로 갱신되니 잠시 뒤 다시 골라 주세요.");
  }
  if (!f.hasConv) return no(409, "이 세션의 대화 번호를 아직 모릅니다. 한 번이라도 말을 주고받은 뒤에 바꿀 수 있어요.");
  return null;
}

/** 다른 컴퓨터의 기록은 384KB 씩 왕복해 읽는다 — 이보다 크면 뒤쪽만 읽는다(앞은 어차피 거의 다 줄어든다). */
export const REMOTE_READ_MAX = 64 * 1024 * 1024;

/** 기록 → 옮길 항목. 덩어리로 읽고 줄 경계로 잘라 넘긴다(수백 MB 기록도 통째로 들지 않는다). */
export async function readConvertItems(src: ForkSource, harness: string, maxBytes = Infinity, agentChange = false): Promise<{ items: ConvertItem[]; skipped: number; last: LastUse }> {
  const parse = harnessIo(harness)?.parse;
  if (!parse) throw new HttpError(409, "이 AI의 대화 기록은 아직 옮길 수 없습니다.");
  // 담당 변경은 첫 질문부터 읽어야 한다. 원격도 기존 청크 단위로 읽고 문답만 모은다.
  const from = agentChange ? 0 : Math.max(0, src.size - maxBytes);
  const items: ConvertItem[] = [];
  let state: ParseState = {}, held: Buffer[] = [], cutHead = from > 0;
  const take = (text: string): void => { const r = parse(text, state); state = r.state; for (const it of collectItems(r.lines, agentChange)) items.push(it); };
  for await (let part of forkSourceChunks({ size: src.size - from, read: (a, z) => src.read(from + a, from + z) })) {
    if (cutHead) {                                     // 가운데서 시작했다 — 첫 줄은 반쪽이다
      const nl = part.indexOf(0x0a);
      if (nl < 0) continue;
      part = part.subarray(nl + 1); cutHead = false;
    }
    const nl = part.lastIndexOf(0x0a);
    if (nl < 0) { held.push(part); continue; }
    take(Buffer.concat([...held, part.subarray(0, nl + 1)]).toString("utf8"));
    held = [part.subarray(nl + 1)];
  }
  const rest = Buffer.concat(held);
  if (rest.length) take(rest.toString("utf8"));        // 줄바꿈 없이 끝난 마지막 줄 — 반쪽이면 파서가 건너뛴다
  return { items, skipped: from, last: { model: String(state.model ?? ""), effort: String(state.effort ?? "") } };
}

export interface SwitchIo {
  /** 원래 대화 기록을 연다(못 찾으면 사람이 읽을 까닭과 함께 던진다). remote = 다른 컴퓨터에서 왕복해 읽는다. */
  open(): Promise<{ src: ForkSource; file: string | null; remote: boolean; close(): Promise<void> }>;
  /** 바꾼 기록을 새 AI 가 찾는 자리에 둔다. */
  put(body: Buffer, convId: string): Promise<{ file: string; undo(): Promise<void> }>;
  /** 지금 AI 를 멈춘다(이미 꺼졌으면 아무 일도 없다). */
  stop(): Promise<void>;
}

/** whole = 말을 하나도 안 빼고 담았다(줄인 것은 있을 수 있다) — 아니면 화면이 옛 대화도 이어 보여 줘야 한다. */
export interface Switched { convId: string; file: string; converted: Converted; whole: boolean; /** 원래 기록에 마지막으로 적힌 모델과 추론 강도. 적혀 있지 않으면 빈 글이다. */ last: LastUse; undo(): Promise<void> }

/** 멈춘 AI 가 마지막 줄을 마저 적을 틈 — 크기가 이만큼 그대로면 다 적은 것으로 본다. */
const SETTLE_MS = 400, SETTLE_TRIES = 5;

/** 기록을 바꿔 두고 지금 AI 를 멈춘다. 장부는 안 건드린다 — 던졌으면 세션은 원래 AI 의 것 그대로다. */
export async function prepareSwitch(io: SwitchIo, o: { from: string; to: string; cwd: string; labelOf: (h: string) => string; earlierFiles?: readonly string[]; agentChange?: boolean; settleMs?: number }): Promise<Switched> {
  const make = async (): Promise<Switched & { size: number }> => {
    const s = await io.open();
    try {
      const { items, skipped, last } = await readConvertItems(s.src, o.from, s.remote ? REMOTE_READ_MAX : undefined, o.agentChange);
      const converted = convertItems(items, { agentChange: o.agentChange, to: o.to, fromLabel: o.labelOf(o.from), toLabel: o.labelOf(o.to), cwd: o.cwd, sourceFile: s.file, earlierFiles: o.earlierFiles, skippedBytes: skipped });
      if (!converted && o.agentChange) throw new HttpError(409, "이 세션에는 아직 옮길 문답이 없습니다. 이전 담당으로 되돌려 말을 한 번 주고받은 뒤 담당을 바꾸거나 새 세션에서 담당을 골라 주세요.", {body:{code:"no_handoff_dialogue",empty:s.src.size===0}});
      if (!converted) throw new HttpError(409, "이 세션에는 아직 옮길 대화가 없습니다. 새 세션에서 AI를 골라 시작해 주세요.");
      const put = await io.put(Buffer.from(converted.body, "utf8"), converted.convId);
      return { convId: converted.convId, file: put.file, converted, last, whole: !skipped && !converted.report.saysDropped && (!o.agentChange || !converted.report.saysCut), undo: put.undo, size: s.src.size };
    } finally { await s.close(); }
  };
  let out = await make();
  try {
    await io.stop();
    const sizeNow = (): Promise<number> => io.open().then(async (s) => { await s.close(); return s.src.size; });
    let now = await sizeNow();
    for (let i = 0; i < SETTLE_TRIES; i++) {
      await new Promise((r) => setTimeout(r, o.settleMs ?? SETTLE_MS));
      const again = await sizeNow();
      if (again === now) break;
      now = again;
    }
    if (now !== out.size) {
      const next = await make();
      await out.undo();
      out = next;
    }
  } catch (e) {
    await out.undo().catch((err) => logger.warn({ err, file: out.file }, "AI 전환: 쓰지 않은 대화 사본을 치우지 못함"));
    throw e;
  }
  return out;
}
