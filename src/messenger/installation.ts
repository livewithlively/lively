// 메신저 설치 하나(#6668) — 흐름(inbound · display)이 아는 설치의 꼴. 메신저마다 여는 함수는 자기 폴더에 있다(slack/installation.ts).
import type { ActorRef } from "../agent-runtime/contract.js";
import type { MessengerAdapter, ReplyProfile } from "./adapter.js";
import type { ConversationSettings } from "./decide.js";
import { getBridge } from "../org/bridge/store.js";

export interface Installation {
  /** 다리 id — 실행 코어의 installationId */
  id: string;
  settings: ConversationSettings;
  adapter: MessengerAdapter;
  profile?(runId: string): Promise<ReplyProfile | null>;
  assign?(raw: string, prior: { install: string; key: string; thread: string; sender: string; member: string } | null): Promise<{ key: string; text: string } | { problem: string } | null>;
  /** 보낸 사람의 신원 — 서버가 확인한 것만으로 만든다(글 본문 · 단추 값은 쓰지 않는다). */
  actor(externalId: string): Promise<ActorRef>;
  /** 구성원의 이 메신저 식별자 — 확인된 신원 표만 본다. 모르면 null */
  externalOf(memberId: string): Promise<string | null>;
  /** 그 메신저 계정을 자기 라이블리 계정에 잇는 한 번짜리 주소(본인에게만 보인다). 만들 수 없으면 null */
  confirmUrl(externalId: string, name: string | null): Promise<string | null>;
  /** 이 봇과의 1:1 대화를 여는 주소. 모르면 null */
  chatUrl: string | null;
  /** 관리자가 보는 다리 상태에 남긴다 */
  problem(why: string): void;
}
type Opener = (id: string) => Promise<Installation | null>;
let open: Opener = async (id) => (await import("./slack/installation.js")).openSlackInstallation(id);
/** 켜진 설치를 연다 — 없거나 꺼졌으면 null. 토큰이 비었으면 던진다(갈아 끼우는 중일 수 있다). */
export const openInstallation: Opener = (id) => open(id);
/** 꺼져 있어도 남아 있는 설치인가 — 다시 켜지면 이어서 보일 수 있다. */
export const installationExists = async (id: string): Promise<boolean> => (await getBridge(id)) !== null;
/** 시험 전용 — 설치 여는 함수를 바꾼다(null 이면 되돌린다). */
export function setInstallationOpenerForTest(f: Opener | null): void { open = f ?? (async (id) => (await import("./slack/installation.js")).openSlackInstallation(id)); }
