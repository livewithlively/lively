// 곁칸 상태 capability(#6256) — 곁칸에 무엇을 열어 두었나(배치 · 켜 둔 탭 · 웹 탭 주소 · 뷰어 파일 · 지식 문서 탭 · 기본 앱).
//  개인 UI 상태라 REST 전용(mcp:false), scope:null(인증만 — 셸 개인화와 동형). 경로 prefix=/api/ui/v6/pane-state.
//  REST 는 input(zod) 을 안 쓰고 mount.parse 가 검증한다(types.ts) — 정리 · 허용목록 · 상한은 pane-state-store 가 전담.
//  저장 뒤 **그 사람의 다른 창 · 다른 기기**에 «곁칸 상태가 바뀌었다» 를 민다(notify-bus NotifyPaneEvent) — 받은 창이 다시 읽는다.
import { z } from "zod";
import type { Capability } from "./types.js";
import { getPaneState, patchPaneState } from "../v6/pane-state-store.js";
import { publishNotify } from "../v6/notify-bus.js";
import { hereSlug } from "../v6/notify-scope.js";
import { logger } from "../log.js";

/** 저장한 창의 표식 — 화면이 창마다 하나 만든다(web/v2/pane-sync.ts). 그 창은 제 사건을 건너뛴다. 모양이 틀리면 비운다. */
const ORIGIN_RE = /^[A-Za-z0-9_-]{1,64}$/;

const paneStateIndex: Capability = {
  name: "pane_state_index",
  title: "내 곁칸 상태",
  description: "로그인한 멤버의 곁칸 상태(프로젝트별 배치, 세션별로 켜 둔 탭, 웹 탭 주소, 뷰어 탭 파일, 지식 문서 탭, 기본 앱). 다른 기기·창에서 열어 둔 곁칸을 그대로 잇는 데 쓴다.",
  scope: null,
  input: {},
  expose: {
    mcp: false,
    rest: [{ method: "GET", paths: ["/api/ui/v6/pane-state"], parse: () => ({}) }],
  },
  handler: async (_input, user) => await getPaneState(user?.userId ?? ""),
};

let seq = 0;
const paneStateSet: Capability = {
  name: "pane_state_set",
  title: "곁칸 상태 저장",
  description: "곁칸 상태를 항목 단위로 저장한다. set 은 { 저장소: { 키: 값 } } 을 넣거나 바꾸고, del 은 { 저장소: [키] } 를 지운다. 허용목록 밖 저장소 · 규격 밖 값은 버리고 dropped 로 개수만 알린다. 저장 뒤 그 멤버의 다른 창에 «바뀌었다» 사건을 민다.",
  scope: null,
  input: { set: z.record(z.unknown()).optional(), del: z.record(z.unknown()).optional(), origin: z.string().optional() },
  expose: {
    mcp: false,
    rest: [{ method: "POST", paths: ["/api/ui/v6/pane-state"],
      parse: (req) => { const b = (req.body ?? {}) as Record<string, unknown>; return { set: b.set, del: b.del, origin: b.origin }; } }],
  },
  handler: async (input: any, user) => {
    const uid = user?.userId ?? "";
    const out = await patchPaneState(uid, { set: input?.set, del: input?.del });
    if (out.set || out.deleted) {
      //  ⚠ 비치명 — 알림이 실패해도 저장은 끝났다(다른 창은 보이게 될 때 · 다시 열 때 읽는다).
      try {
        const origin = typeof input?.origin === "string" && ORIGIN_RE.test(input.origin) ? input.origin : "";
        publishNotify({ ws: hereSlug(), member: uid }, { type: "pane", origin, rev: out.rev, key: `pn:${out.rev}:${++seq}`, ts: Date.now() });
      } catch (e) { logger.warn({ err: e }, "곁칸 상태 알림 전달 실패(비치명)"); }
    }
    return out;
  },
};

export const paneStateCapabilities: Capability[] = [paneStateIndex, paneStateSet];
