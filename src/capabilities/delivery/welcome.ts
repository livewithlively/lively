// delivery ▸ welcome — 처음 설정(#/welcome)이 쓰는 서버 문 (#1813).
//
//  왜 서버로 올렸나: 온보딩 화면이 지금까지 **연출만** 했다. 자료 수는 하드코딩 41,
//   갈래 이름은 상수 표, 사람이 고른 답은 localStorage, 끝났다는 표식도 localStorage 였다.
//   그래서 기기를 바꾸면 온보딩이 다시 뜨고, "이대로 나눠 주세요"를 눌러도 워크스페이스엔
//   아무 일도 일어나지 않았다. 여기 셋을 두어 그 세 가지를 전부 실물로 바꾼다.
//
//   ① GET  /api/ui/me/welcome          — 실측 조회(내가 올린 자료·종류별 집계·지금 갈래·끝냈는지)
//   ② (걷음 #6237 2026-12-15) 올린 자료를 LLM 에게 보여 갈래를 제안받던 문(me_welcome_analyze · _read) —
//      화면 · 앱 어디에서도 부르지 않았다(2026-12-14 확인). 걷기 전 모습은 git 이력에 있다.
//   ③ POST /api/ui/me/welcome/progress — **하다 만 자리**를 남긴다(#2207 — 창을 닫아도 그 장면부터 잇게)
//   ④ POST /api/ui/me/welcome          — 사람이 승인한 것을 **진짜로 반영**(갈래 생성·프로필·완료)

import crypto from "node:crypto";
import { z } from "zod";
import type { Capability } from "../types.js";
import { HttpError } from "../rest-util.js";
import type { LivelyUser } from "../../context.js";
import { restRead } from "./shared.js";
import type { SetupWelcome } from "../../org/liv/setup-status.js";

/** 갈래 후보 상한 — 서랍이 열 개를 넘으면 고르는 일이 일이 된다. */
const MAX_DRAWERS = 10;
/** 집계·목록에 쓰는 자료 표본 상한. */
const SAMPLE_CAP = 200;

/**
 * 자료 kind → 사람이 읽는 이름. source.ts 의 SOURCE_KINDS 와 짝이다.
 *  ⚠ 여기에 **없는** kind(= 파일류)는 이름 대신 **확장자**로 가른다 — 아래 tallySources 참조.
 *   `local_file`·`other` 를 여기 넣으면 안 된다: 넣는 순간 올린 파일이 전부 한 서랍이 된다.
 */
const KIND_LABEL: Record<string, string> = {
  transcript: "회의 전사록", minutes: "회의록", email: "메일", slack: "슬랙", discord: "디스코드",
  notion_doc: "노션 문서", clickup_doc: "클릭업 문서", drive_file: "드라이브 파일",
};

/** 갈래 key — 사람이 적은 이름에서 슬러그를 뽑는다. 한글이면 해시로 떨어뜨려도 이름은 그대로 남는다. */
export function drawerKey(name: string): string {
  const ascii = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  if (ascii) return ascii;
  return `d-${crypto.createHash("sha1").update(name.trim()).digest("hex").slice(0, 10)}`;
}

/** 어디에도 안 맞는 자료의 묶음 이름 — 집계(tallySources)의 나머지 칸이다. */
const OTHER_DRAWER = "그 밖의 자료";

/** 종류 이름이 곧 내용의 갈래인 kind — 회의 기록은 «어디서 왔나» 가 아니라 «무엇인가» 라 서랍 이름이 될 수 있다(분석 프롬프트의 예도 회의록이다). */
const CONTENT_KINDS = new Set(["transcript", "minutes"]);

/**
 * 출처·형식만 말하는 갈래인가(순수) — 집계(tallySources)가 붙이는 이름 중 회의 기록(CONTENT_KINDS)을 뺀 전부
 *  (자료 출처 · 확장자 묶음 · 나머지 칸)다.
 *
 *  이런 갈래는 카테고리로 만들지 않는다. 카테고리는 «무엇에 대한 지식인가» 의 축인데, 슬랙·메일·이미지·그 밖의 자료는
 *   «어디서 왔나 · 어떤 형식인가» 다. 출처는 자료 연결(knowledge_source → source.kind)에 이미 남는다. 카테고리로 만들면
 *   그 갈래의 증류 레인이 목적지를 그 카테고리로 고정해, 내용이 무엇이든 출처 칸에 쌓인다(분류가 내용을 보지 않는다).
 *   그 자료는 목적지를 비운 레인(안전망 등 — 증류가 category_list 를 보고 내용에 맞는 분류를 고른다)의 몫이다.
 */
export function isSourceDrawer(name: string): boolean {
  const n = String(name ?? "").trim();
  return n === OTHER_DRAWER || Object.values(EXT_BUCKET).includes(n)
    || Object.entries(KIND_LABEL).some(([kind, label]) => label === n && !CONTENT_KINDS.has(kind));
}

/** 하다 만 자리를 저장할 때의 크기 상한(#2207). 화면 상태는 답 몇 줄이라 이 값을 넘을 이유가 없다.
 *  ⚠ 넘으면 **거절한다**(조용히 자르지 않는다) — 잘린 JSON 은 다음에 이어 열 때 그냥 깨진 상태다. */
export const PROGRESS_MAX_BYTES = 32 * 1024;
/** 장면 key — 어떤 장면이 있는지는 화면이 정한다. 서버는 목록을 모르고 **모양만** 본다. */
const SCENE_RE = /^[A-Za-z0-9_-]{1,40}$/;

/**
 * 화면이 보낸 «하다 만 자리»를 저장할 모양으로 다듬는다(순수) (#2207).
 *
 * 서버는 `state` 를 **해석하지 않는다** — 장면이 늘고 줄 때마다 서버 스키마를 따라 고치게 만들면
 *  그 순간부터 두 벌이 어긋난다(같은 이유로 리브 프로필도 대화 본문을 복제하지 않는다).
 *  대신 지키는 것 셋: 장면 key 의 모양 · 전체 크기 · JSON 으로 다시 읽히는가.
 */
export function normalizeProgress(input: Record<string, unknown>, now: string): { at: string; scene: string; state: Record<string, unknown> } {
  const scene = String(input.scene ?? "").trim();
  if (!SCENE_RE.test(scene)) throw new HttpError(400, "scene 이 올바르지 않습니다");
  const raw = input.state;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new HttpError(400, "state 는 객체여야 합니다");
  let json: string;
  try { json = JSON.stringify(raw); } catch { throw new HttpError(400, "state 를 저장할 수 없습니다"); }
  if (!json || json === "{}") throw new HttpError(400, "저장할 진행이 없습니다");
  if (Buffer.byteLength(json, "utf8") > PROGRESS_MAX_BYTES) throw new HttpError(413, "진행 상태가 너무 큽니다");
  return { at: now, scene, state: JSON.parse(json) as Record<string, unknown> };
}

/** 올린 자료를 종류·확장자로 **실제로** 센다(순수). LLM 이 없어도 이 숫자는 진짜다. */
export function tallySources(entries: Array<{ kind?: string | null; title?: string | null }>): Array<{ key: string; name: string; n: number }> {
  const byKind = new Map<string, number>();
  for (const e of entries) {
    const kind = String(e.kind || "other");
    // 이름이 붙은 kind(슬랙·메일 …)는 그대로. **그 밖은 전부 파일류**로 보고 확장자로 한 겹 더 가른다.
    //  ⚠ 실측(2026-08-26): 온보딩 업로드는 `local_file` 로 들어온다. 'other' 만 갈랐더니
    //   올린 파일이 통째로 '그 밖의 자료' 한 서랍에 뭉쳤다 — 그래서 화이트리스트가 아니라 **여집합**으로 판정한다.
    let bucket = KIND_LABEL[kind];
    if (!bucket) {
      const ext = (String(e.title || "").match(/\.([A-Za-z0-9]{1,8})$/)?.[1] || "").toLowerCase();
      bucket = EXT_BUCKET[ext] ?? OTHER_DRAWER;
    }
    byKind.set(bucket, (byKind.get(bucket) ?? 0) + 1);
  }
  return [...byKind.entries()]
    .map(([name, n]) => ({ key: drawerKey(name), name, n }))
    .sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
}

const EXT_BUCKET: Record<string, string> = {
  doc: "문서", docx: "문서", hwp: "문서", hwpx: "문서", pdf: "문서", txt: "문서", md: "문서", rtf: "문서", odt: "문서",
  xls: "표·수치", xlsx: "표·수치", csv: "표·수치", tsv: "표·수치", numbers: "표·수치",
  ppt: "발표 자료", pptx: "발표 자료", key: "발표 자료",
  png: "이미지", jpg: "이미지", jpeg: "이미지", gif: "이미지", webp: "이미지", svg: "이미지", heic: "이미지",
  zip: "묶음 파일", tar: "묶음 파일", gz: "묶음 파일", "7z": "묶음 파일", rar: "묶음 파일",
  json: "데이터", xml: "데이터", yaml: "데이터", yml: "데이터",
};

/**
 * 올린 파일 이름에서 **같은 꼴이 여러 개**인 묶음을 찾는다(순수).
 *  날짜·번호만 다른 것들(주간회의_2026-08-1주 / -2주 …)이 곧 '주기적으로 만드는 문서'다.
 *  ⚠ 온보딩이 "같은 양식 문서가 여러 달치 있네요" 라고 말하려면 **실제로 본 것**이어야 한다 —
 *   종전엔 그 관찰을 상수 표에서 꺼내 써서, 사람의 파일과 무관한 이름을 대며 단정했다.
 */
export function repeatedForms(names: string[]): Array<{ skel: string; names: string[] }> {
  const groups = new Map<string, { skel: string; names: string[] }>();
  for (const raw of names || []) {
    const base = String(raw).replace(/\.[A-Za-z0-9]{1,8}$/, "");
    // 숫자 자리를 지우고 남는 뼈대가 같으면 같은 꼴이다.
    const skel = base.replace(/\d+/g, "#").replace(/[\s_\-\u2013\u2014.]+/g, " ").trim();
    // 뼈대에 숫자 아닌 글자가 **하나도 없으면** 이름이라 할 것이 없다 —
    //  '1.pdf'·'2.pdf'·'2026-08-01.png' 를 '같은 양식 문서'라고 부르면 그건 지어낸 관찰이다.
    //  ⚠ 두 자 이상을 요구하면 'A 1.md' 같은 한 글자 이름이 통째로 빠진다(테스트 ㉛에서 잡혔다).
    if (skel.replace(/[#\s]/g, "").length < 1) continue;
    const g = groups.get(skel) ?? { skel, names: [] };
    g.names.push(String(raw));
    groups.set(skel, g);
  }
  return [...groups.values()].filter((g) => g.names.length >= 2)
    .sort((a, b) => b.names.length - a.names.length || a.skel.localeCompare(b.skel));
}

export const welcomeCapabilities: Capability[] = [
  // ── ① 실측 조회 ──────────────────────────────────────────────────────────
  restRead("me_welcome_get", "처음 설정 현황",
    "처음 설정(#/welcome) 화면이 쓰는 실측 — 내가 올린 자료 수와 종류별 집계, 지금 있는 갈래, " +
    "그리고 처음 설정을 끝냈는지. **여기 숫자는 연출이 아니라 조회 결과다.**",
    [{ method: "GET", paths: ["/api/ui/me/welcome"], parse: () => ({}) }],
    async (_input: unknown, user: LivelyUser) => {
      const userId = user?.userId;
      if (!userId) throw new HttpError(401, "인증이 필요합니다");
      return welcomeSnapshot(userId);
    }),

  //  (#5167) 처음 설정에서 올린 파일이 지식이 되기까지의 단계 — 화면 구석의 진행 띠가 이것만 말한다(org/liv/setup-status.ts).
  //   setup:null = 말할 것 없음(파일을 안 올렸다 · 리브가 오지 않는 갈래). 못 읽으면 오류로 답한다 — 화면은 단계를 그대로 두고 다시 묻는다.
  restRead("me_welcome_setup", "처음 설정 뒤 정리 단계",
    "처음 설정에서 올린 파일이 지식이 되기까지 지금 어느 단계인가 — 올리는 중 · 리브가 곧 시작 · 규칙 세우는 중 · 정리 중(남은 수) · 자격 승인 필요 · 끝 · 멈춤.",
    [{ method: "GET", paths: ["/api/ui/me/welcome/setup"], parse: () => ({}) }],
    async (_input: unknown, user: LivelyUser) => {
      const userId = user?.userId;
      if (!userId) throw new HttpError(401, "인증이 필요합니다");
      const { getLivProfile } = await import("../../org/store.js");
      return { setup: await welcomeSetup(userId, (await getLivProfile(userId)).welcome ?? null) };
    }),

  // ── ③ 하다 만 자리 저장(#2207) ─────────────────────────────────────────────
  //  왜 필요한가: 진행 상태가 브라우저 sessionStorage 하나였다. 탭을 닫으면 사라지므로, 온보딩을 하다
  //   나간 사람은 app.lvly.io 로 다시 들어와도 **이름부터** 다시 물었다. 답을 받아 놓고 잃는 것은
  //   이름·업무를 그 자리에서 남기기로 한 결정(#1813)과 같은 결함이다 — 자리표까지 서버가 든다.
  //  ⚠ 자동 저장이라 자주 불린다. 그래서 하는 일은 **한 줄 쓰기**뿐이다(집계·LLM·외부 호출 없음).
  restRead("me_welcome_progress", "처음 설정 진행 저장",
    "처음 설정(#/welcome)에서 **지금 어디까지 왔는지**를 서버에 남긴다. 중간에 창을 닫아도 다음에 " +
    "들어오면 그 장면부터 이어 간다. state 는 화면이 쥔 상태 그대로이고 서버는 해석하지 않는다. " +
    "끝나면(POST /api/ui/me/welcome) 저절로 지워진다.",
    [{ method: "POST", paths: ["/api/ui/me/welcome/progress"], parse: (req) => req.body ?? {} }],
    async (input: Record<string, unknown>, user: LivelyUser) => {
      const userId = user?.userId;
      if (!userId) throw new HttpError(401, "인증이 필요합니다");
      const { getLivProfile, setLivWelcomeProgress } = await import("../../org/store.js");
      const { assertNoHardSecrets } = await import("../../org/ingest/redact.js");

      // 지우기 — 처음부터 다시 하기로 했을 때. 저장과 같은 문으로 받는다(문을 두 개 내지 않는다).
      if (input.clear === true) { await setLivWelcomeProgress(userId, null); return { ok: true, cleared: true }; }

      // 이미 끝낸 사람의 진행은 받지 않는다 — 받으면 그 값이 다음 로그인에 «아직 하는 중» 으로 읽힌다.
      const liv = await getLivProfile(userId);
      if (liv.welcome?.done_at || liv.onboarded_at) return { ok: true, skipped: "done" };

      const progress = normalizeProgress(input, new Date().toISOString());
      //  온보딩 답이 멤버 레코드에 남는다 — 사람이 입력창에 토큰을 붙여 넣었으면 여기서 막는다(welcome 반영과 같은 규율).
      assertNoHardSecrets(JSON.stringify(progress.state), "welcome-progress");
      await setLivWelcomeProgress(userId, progress);
      return { ok: true, at: progress.at, scene: progress.scene };
    }, false, {
      scene: z.string().optional().describe("멈춘 장면 key — 다음에 이 장면부터 연다"),
      state: z.record(z.unknown()).optional().describe("화면이 쥔 진행 상태 그대로(서버는 해석하지 않는다)"),
      clear: z.boolean().optional().describe("true 면 저장된 진행을 지운다(처음부터 다시)"),
    }),

  // ── ③′ 앱 문 상태(#5965) ──────────────────────────────────────────────────
  //  웹 화면이 부팅 때 한 번 묻는다 — pending 이면 홈 위에 «동료 초대 → 앱 받기 → 소개» 모달을 띄우고 뒤 화면을 잠근다(web/v2/app-gate.ts).
  //  판정은 계정 서버가 한다(멤버십의 app_gate). 여기는 읽어서 화면에 줄 모양으로만 고른다 — 못 읽으면 잠그지 않는다.
  restRead("me_app_gate", "앱 문 상태",
    "이 워크스페이스에서 내가 **데스크톱 앱을 한 번 거쳤는지**를 준다. state: pending(아직 — 웹 화면이 앱 받기 안내로 잠긴다) · " +
    "done(거쳤다) · null(대상 아님 — 셀프호스트이거나 이 정책 전에 들어온 구성원). open_url 은 «앱에서 열기» 화면 주소다.",
    [{ method: "GET", paths: ["/api/ui/me/app-gate"], parse: () => ({}) }],
    async (_input: Record<string, unknown>, user: LivelyUser) => {
      if (!user?.userId) throw new HttpError(401, "인증이 필요합니다");
      const { readAppGate } = await import("./managed-cp.js");
      return readAppGate(user);
    }, false, {}),

  // ── ③″ 사용량(#5965) ─────────────────────────────────────────────────────
  //  설정 «사용량» 이 연 때 묻는다. 계정 서버가 판정한 그대로(managed-cp.readMyUsage). 셀프호스트는 available:false.
  restRead("me_usage", "내 계정 사용량",
    "내 계정의 사용량과 한도를 준다 — 저장 공간(폴더 · DB, 내가 만든 워크스페이스별 폴더 용량 포함) · 이번 주 세션 사용시간 · 오늘 임베딩, " +
    "그리고 상태(ok · warn · over)와 남은 유예. 셀프호스트(라이블리가 운영하는 계정 서버가 없는 곳)는 available:false.",
    [{ method: "GET", paths: ["/api/ui/me/usage"], parse: () => ({}) }],
    async (_input: Record<string, unknown>, user: LivelyUser) => {
      if (!user?.userId) throw new HttpError(401, "인증이 필요합니다");
      const { readMyUsage } = await import("./managed-cp.js");
      return readMyUsage(user);
    }, false, {}),

  // ── ④ 반영 ───────────────────────────────────────────────────────────────
  restRead("me_welcome_apply", "처음 설정 결과 반영",
    "처음 설정에서 사람이 정한 것을 **실제로 반영한다** — 부를 이름, 자료함 갈래 생성, 업무 방식과 결정 기록, " +
    "그리고 처음 설정 완료 표식. 갈래 생성은 이미 있는 key 를 건너뛰므로 다시 눌러도 안전하다.",
    [{ method: "POST", paths: ["/api/ui/me/welcome"], parse: (req) => req.body ?? {} }],
    async (input: Record<string, unknown>, user: LivelyUser) => {
      const userId = user?.userId;
      if (!userId) throw new HttpError(401, "인증이 필요합니다");
      const { getMember, upsertMember, appendLivProfile } = await import("../../org/store.js");
      const { assertNoHardSecrets } = await import("../../org/ingest/redact.js");
      const { listCategories, createCategory } = await import("../../v6/category-store.js");

      const s = (v: unknown, max: number): string | null => {
        if (v == null) return null;
        const t = String(v).trim().slice(0, max);
        if (!t) return null;
        assertNoHardSecrets(t, "welcome");   // 온보딩 답도 멤버 레코드에 남는다 — 평문 시크릿 차단
        return t;
      };

      //  (#4970) 팀의 구조를 만들 수 있는가는 **관리 권한**이 정한다 — «누가 먼저 왔나»(합류 판정)가 아니다. 종전 판정은 셀프호스트
      //   기본 워크스페이스에서 등록부가 답을 못 해 인원수로 폴백했고, 관리자 계정을 먼저 만든 회사에서 대표가 합류자로 읽혔다.
      //   권한은 서버가 아는 사실이다 — 화면이 보낸 값은 받지 않는다(받으면 요청 한 줄로 팀 구조를 바꿀 수 있다).
      const { isAdmin } = await import("../principal.js");
      const admin = isAdmin(user);

      // ── 부를 이름 ──
      const nickname = s(input.name, 80);
      const member = await getMember(userId);
      if (nickname && member) {
        // ⚠ **display_name 도 함께** 넣는다. 화면이 사람 이름을 읽는 자리는 전부 display_name 이고
        //  (rail.ts·side.ts·views.ts 모두 `display_name || email || userId`), nickname 은 활동 로그·알림에서만 쓰인다.
        //  nickname 만 넣으면 「어떻게 불러 드릴까요」에 답해도 사이드바엔 이메일 앞부분이 계속 뜬다(#1813).
        // ⚠ **display_name 만** 넣는다. 「어떻게 불러 드릴까요」의 답은 곧 표시이름이다.
        //  닉네임은 [내 설정 ▸ 프로필]에서 따로 정하고, 「이 닉네임을 내 이름으로 사용」을 켠 사람만 그것으로 불린다
        //  (personName 단일 판정). 여기서 nickname 까지 덮으면 그 사람이 정해 둔 닉네임이 날아간다.
        await upsertMember({ id: userId, display_name: nickname }, { actor: userId, source: "welcome" } as never)
          .catch(() => { /* 이름은 못 바꿔도 온보딩을 막지 않는다 */ });
        // #2188 ① — 매니지드면 **계정 서버에도 알린다.** 워크스페이스는 이 화면보다 **먼저** 만들어지므로
        //  이름이 자리표시자("내 워크스페이스")로 굳는다. 신고(장원준 2026-08-27):
        //  *"처음에 입력한 이름이 워크스페이스에 반영되지 않았어 — ~~의 워크스페이스로 되어 있어야 하는데."*
        //  구글 SSO 경로는 계정 이름을 알아서 처음부터 «<이름>의 워크스페이스» 로 짓는다(CP ensurePersonalWorkspace) —
        //  이메일+비밀번호 경로만 그 이름을 알 자리가 없었고, 그 자리가 바로 여기다.
        //  ⚠ **부수효과다** — 계정 서버가 죽어도 온보딩은 그대로 진행된다(이름은 이미 이 워크스페이스에 저장됐다).
        //  CP 는 비어 있는 값만 채운다(사람이 고쳐 둔 이름은 안 덮는다 — tenant-workspace-routes.ts B3).
        const { resolveCpTarget, callCpBestEffort } = await import("./managed-cp.js");
        await callCpBestEffort(await resolveCpTarget(user, { optional: true }).catch(() => null),
          "/api/tenant/account-name", { name: nickname });
      }

      // ── 팀의 구조(갈래·증류기·레인·묶음) — 관리 권한이 있는 사람만 만든다(#4970 · 종전 #1631 «워크스페이스를 연 사람만») ──
      //  권한 없는 구성원은 팀이 이미 만들어 둔 것을 쓴다. 그 사람의 답(직무·용도)으로 팀 묶음을 심거나 레인을 세우면
      //   신입의 처음 설정이 팀 설정을 바꾼다(리뷰 §3-2 ②). 이름·하는 일·완료 표식·진행 지우기는 아래에서 그대로 한다.
      //  (#4970) 처음 설정은 이제 서랍을 묻지 않는다(인사 → 이름 → 외부 앱 연결) — 화면이 보내는 drawers 가 비어 있어 사실상 묶음 시드만 남는다.
      const created: string[] = [];
      const skipped: string[] = [];
      const excluded: string[] = [];   // 출처·형식 갈래 — 카테고리도 레인도 만들지 않는다(isSourceDrawer)
      if (admin) {
        // ── 자료함 갈래 ── 사람이 승인한 것만 만든다. 이미 있으면 건너뛴다(다시 눌러도 안전).
        const wanted = Array.isArray(input.drawers) ? input.drawers.slice(0, MAX_DRAWERS) : [];
        const existing = new Set((await listCategories(null).catch(() => [] as Array<{ key?: string }>)).map((c) => String(c.key ?? "")));
        for (const d of wanted) {
          const name = s(typeof d === "string" ? d : (d as Record<string, unknown>)?.name, 60);
          if (!name) continue;
          if (isSourceDrawer(name)) { excluded.push(name); continue; }
          const key = drawerKey(name);
          if (existing.has(key)) { skipped.push(name); continue; }
          try {
            await createCategory({
              key, name,
              //  정의는 필수다(category_create 가 40자 하한으로 막는다). 사람이 «왜 이 갈래인지»를 적었으면
              //   그것을 쓰고, 안 적었으면 최소한 «무엇이 들어오는 자리인지» 를 문장으로 남긴다 — 빈 정의로 만들면
              //   나중에 분류가 이름의 어감으로만 판정한다(#1631 실측: 정의 0자 워크스페이스가 실제로 나왔다).
              should: s((d as Record<string, unknown>)?.why, 400)
                ?? `처음 설정에서 만든 갈래입니다. ${name}에 해당하는 자료가 여기로 모이고, 다른 갈래에 더 맞는 자료는 그쪽으로 보냅니다. 쓰면서 범위가 또렷해지면 이 정의를 고쳐 주세요.`,
            } as never, { actor: userId, source: "welcome" } as never);
            created.push(name); existing.add(key);
          } catch { skipped.push(name); }   // 권한이 없거나 경합 — 온보딩을 멈추지 않는다
        }

        // ── 올린 자료가 **지식이 되게** 켠다 ── 갈래(=위키 분류)만 만들면 빈 서랍이다.
        //  로컬 자료 증류기는 첫 업로드 때 **꺼진 채로** 만들어져 있다(#1881 L3 local-preset 머리말):
        //   셀프서브 사용자는 '증류기' 를 모르니 여기 «이렇게 나눴는데 맞나요» 승인이 그 스위치라고 설계돼 있었는데,
        //   정작 그 자리에서 켜는 코드가 없었다(실측 2026-08-27) — 그래서 승인해도 자료가 자료로만 남았다.
        //  ⚠ 갈래를 하나도 안 만든 사람(전부 건너뛴 경우)에게는 켜지 않는다 — 승인한 적이 없기 때문이다.
        //  ⚠ 실패해도 온보딩은 끝난다(비치명) — 증류는 나중에 관리 화면에서도 켤 수 있다.
        if (created.length) {
          try {
            const { ensureLocalFilesDistiller } = await import("../../org/distill/local-preset.js");
            await ensureLocalFilesDistiller({ enable: true, actor: userId, requester: userId, source: "welcome" });
          } catch (e) { console.warn(`[welcome] 로컬 증류기를 켜지 못했습니다: ${(e as Error)?.message ?? e}`); }
        }
        // ── 레인 뼈대(#1631) ── 서랍(만든 것 + 이미 있던 것)마다 꺼진 증류기 초안 + catch-all. 리브(2턴)가 표본을 읽고
        //  이 초안을 채운다 — 서버는 답만으로 정해지는 뼈대를 즉시 만들어 AI 없이도 "정리 자리"가 보이게 한다. 멱등·비치명.
        const skeletonDrawers = wanted
          .map((d) => s(typeof d === "string" ? d : (d as Record<string, unknown>)?.name, 60))
          .filter((n): n is string => !!n && !isSourceDrawer(n))
          .map((n) => ({ key: drawerKey(n), name: n }));
        if (skeletonDrawers.length) {
          try {
            const { applyLaneSkeleton } = await import("../../org/liv/lane-skeleton.js");
            await applyLaneSkeleton({ drawers: skeletonDrawers, cadence: s(input.cadence, 20), actor: userId });
          } catch (e) { console.warn(`[welcome] 레인 뼈대를 만들지 못했습니다: ${(e as Error)?.message ?? e}`); }
        }
        // ── 묶음 시드(#1631) ── 갈래(카테고리)는 금세 열 개를 넘는다. 그때 화면이 한 줄로 늘어서면 «내 일» 이 안 보인다.
        //  그래서 그 사람의 무대·직무에서 나온 세 칸 묶음을 미리 넣어 둔다(v6/category-groups.ts — 세 갈래의 분할이라
        //  「기타」가 없다). 묶음보다 먼저 생긴 카테고리(서랍·계정 서버 기본 카테고리)도 이 자리에서 세 칸에 넣는다(placeUngroupedCategories).
        //  묶음은 **화면에서만 보이는 층**이라 분류·증류·소환은 한 칸도 안 바뀐다.
        //  ⚠ 멱등: 이미 묶음이 있으면 아무것도 안 한다(사람이 고친 이름·순서를 덮지 않는다).
        //  ⚠ 비치명: 못 만들어도 처음 설정은 끝난 것이다 — 묶음은 나중에 화면·리브가 언제든 만들 수 있다.
        try {
          const { seedCategoryGroups } = await import("../../v6/category-group-store.js");
          await seedCategoryGroups({ stage: s(input.stage, 40), job: s(input.job, 200), actor: userId });
        } catch (e) { console.warn(`[welcome] 카테고리 묶음을 시드하지 못했습니다: ${(e as Error)?.message ?? e}`); }
      }

      // ── 업무 방식과 결정 ── 리브의 기억이 사는 자리에 남긴다(다음 세션의 리브가 이걸 읽는다).
      //  (#3872, 원준 결정 2026-09-14) 워크스페이스 용도는 그 자리를 정할 수 있는 사람이 정한다 — (#4970) 관리 권한이 없는 사람의 답은 용도가 되지 않는다.
      //   welcome.stage 는 workspacePurposeStage 가 «먼저 답한 사람» 순으로 읽는 칸이라, 권한 없는 사람에게는 보낸 값 대신
      //   지금의 용도(아무도 안 정했으면 null)를 적는다. (#4970) 처음 설정 화면은 용도를 더는 묻지 않는다 — 옛 화면·직접 호출만 보낸다.
      const { WORK_ASIS_SEP, workspacePurposeStage } = await import("../../org/store/members.js");
      const { currentTenant } = await import("../../org/tenant-context.js");
      const job = s(input.job, 200);
      const stage = admin
        ? s(input.stage, 40)
        : await workspacePurposeStage(currentTenant()?.id ?? null).catch(() => null);
      const nowline = s(input.nowline, 300);
      const firstOrder = s(input.first_order, 400);
      const asis = [stage ? STAGE_LABEL[stage] ?? stage : null, job].filter(Boolean).join(WORK_ASIS_SEP) || null;
      if (asis || nowline) {
        await appendLivProfile(userId, {
          work: { asis: asis ?? undefined, tobe: nowline ? `시간을 가장 많이 쓰는 일: ${nowline}` : undefined, by: "self" },
        }).catch(() => { /* 비치명 */ });
      }
      const decisions: Array<{ what: string; why?: string }> = [];
      if (created.length) decisions.push({ what: `자료함 갈래 ${created.length}개 생성`, why: created.join(" · ") });
      const cadence = s(input.cadence, 20);
      if (cadence && cadence !== "no") decisions.push({ what: cadence === "month" ? "매달 반복하는 문서가 있다" : "매주 반복하는 문서가 있다" });
      const share = s(input.share, 20);
      if (share) decisions.push({ what: `자료를 보는 범위: ${SHARE_LABEL[share] ?? share}` });
      if (firstOrder) decisions.push({ what: "첫 지시", why: firstOrder });
      for (const d of decisions) {
        await appendLivProfile(userId, { decision: { at: new Date().toISOString(), what: d.what, why: d.why, by: "self" } })
          .catch(() => { /* 비치명 */ });
      }

      // ── 완료 표식 ── 서버가 안다. 기기를 바꿔도 온보딩이 다시 뜨지 않는다.
      //  main(#2039)은 같은 사실을 `onboarded_at` 으로 보고 부팅 판정(me.first_run)을 한다 — 두 표식을 **한 번에** 찍는다.
      //   welcome 만 찍으면 다음 부팅에 first_run 이 여전히 true 라 처음 설정이 또 뜬다.
      //  (#1631) 이미 열린 리브 세션이 있으면 그 좌표를 지킨다 — welcome 은 통째로 덮이는 필드라 여기서 안 실으면 사라진다.
      const { getLivProfile: readLiv } = await import("../../org/store.js");
      const priorWelcome = (await readLiv(userId).catch(() => null))?.welcome ?? null;
      const priorSession = priorWelcome?.session_id ?? null;
      //  같은 리브 세션을 다시 쓰는 반영(처음 설정을 다시 눌렀다)이면 그 세션에 이미 찍힌 진행 표식과 갈래를 지킨다 — welcome 은 통째로
      //   덮이는 칸이라 안 실으면 사라지고, 사라지면 2턴이 같은 세션에 또 나간다(처음 수집 끝·증류 지시·포기). 판정은 org/liv/welcome-marks.ts.
      //  (#4970) 새로 끝내는 사람에게는 리브 세션이 없다 — 갈래(flow)를 적지 않는다(리브 2턴 후보가 되지 않는다).
      const { carryWelcomeProgress, composeWelcomeMarks } = await import("../../org/liv/welcome-marks.js");
      const keep = carryWelcomeProgress(priorWelcome);
      //  (#5060) 올린 파일이 지식이 되는 길 — 처음 설정에서 파일을 올렸으면 2턴(증류 지시)이 그 파일로 카테고리·정리 규칙을 세운다.
      //   갈래(flow)는 화면이 고른 다음 걸음(next)으로 정한다: [연결할게요] = connect(연결 대화가 끝나면 같은 세션에 2턴 — 세션 id 는
      //   me_liv_open from:"welcome" 이 적는다) · [나중에 할게요] + 올린 파일 = files(올리기가 끝나면 스윕이 리브 세션을 새로 열어 2턴).
      //   ⚠ 관리 권한이 있는 사람만 — 2턴은 팀의 카테고리를 만든다(위 #4970 «팀의 구조»와 같은 선).
      //   ⚠ files 는 서버에서 띄울 AI 가 있을 때만 — 없으면 새로 열 세션이 없어 스윕이 한 번 실패하고 포기할 뿐이다(싼 판정: 자격 파일).
      const nowIso = new Date().toISOString();
      //  로그인한 AI 는 2턴 후보(관리 권한)일 때만 잰다(자격 파일 — 싼 판정). 잰 것은 welcome.harnesses 로 남긴다 — 2턴 스윕이 리브 세션을
      //   새로 열 때 그 자리에서 로그인을 못 재면 이 AI 로 연다(코덱스만 이은 사람에게 claude 세션이 열리던 것, 원준님 2026-10-30).
      const loggedAi = admin
        ? await (async () => {
          const { memberLoggedInHarnessesAny } = await import("../../terminal/profiles.js");
          return memberLoggedInHarnessesAny(userId).catch(() => [] as string[]);
        })()
        : [];
      const { HEADLESS_KEYS } = await import("../../node/headless-harness.js");
      //  서버 AI(files 갈래의 조건) = 헤드리스 규약을 아는 하네스에 로그인돼 있다.
      const serverAi = input.next === "later" && (input.upload === "running" || input.upload === "done")
        && loggedAi.some((k) => HEADLESS_KEYS.includes(k));
      const fresh = welcomeFlowMarks({ admin, next: input.next, upload: input.upload, serverAi, now: nowIso });
      const profile = await appendLivProfile(userId, {
        //  갈래·2턴 표식은 옮겨 실은 것(keep)이 이기고, 이번에 새로 올린 파일의 표식은 fresh 가 이긴다(composeWelcomeMarks).
        //  (#5058) connect_at — [연결할게요]로 끝냈다는 표식. 셸은 이 표식이 있고 리브가 처음 수집 끝을 찍기 전까지 그 대화를 지킨다
        //   (first-run.ts onboardingLockSession). [나중에 할게요]로 끝내면 적지 않는다 — 그 사람은 잠기지 않는다.
        welcome: { done_at: nowIso, drawers: created, first_order: firstOrder, session_id: priorSession, stage: stage || null, ...composeWelcomeMarks(fresh, keep),
          connect_at: input.connect === true ? nowIso : null, harnesses: loggedAi.length ? loggedAi : (priorWelcome?.harnesses ?? null) },
        onboarded: true,
      });
      //  (#5167) 파일 갈래인데 올리기가 이미 끝났다 — 리브를 정비 주기(매니지드 5분)까지 기다리게 하지 않고 지금 연다.
      //   스윕이 판정한다(같은 함수 · 같은 멱등 표식). 늦거나 실패해도 다음 정비가 같은 일을 한다 — 기다리지 않는다.
      if (profile.welcome?.flow === "files" && profile.welcome?.upload_done_at) {
        void import("../../org/liv/second-turn-sweep.js").then(({ kickLivSecondTurn }) => kickLivSecondTurn()).catch(() => { /* 다음 정비가 한다 */ });
      }
      //  하다 만 자리(#2207)는 여기서 걷는다 — 끝난 사람에게 «이어서 하기» 가 남아 있으면 안 된다.
      //  ⚠ 비치명: 못 지워도 끝난 것은 끝난 것이다(GET 이 done 일 때 progress 를 내주지 않는다).
      const { setLivWelcomeProgress } = await import("../../org/store.js");
      await setLivWelcomeProgress(userId, null).catch(() => { /* 비치명 */ });
      //  (#5965) 매니지드면 계정 서버에 «이 워크스페이스에서 처음 설정을 마쳤다» 를 알린다 — 앱에서 처음 승인한 멤버십의 문이 닫혀
      //   이제 일반 브라우저로도 들어올 수 있다(managed-cp.ts signalAppOnboarded). 완료 표식을 찍은 **뒤**에 부른다.
      //  ⚠ 부수효과다 — **기다리지 않는다**(계정 서버가 느리면 «끝냈다» 는 답이 그만큼 늦는다). 던지지 않고, 유실되면 다음 부팅(me)이
      //   다시 보낸다. 처음 설정은 이미 끝난 것이다.
      void import("./managed-cp.js").then(({ signalAppOnboarded }) => signalAppOnboarded(user)).catch(() => { /* 부수효과 */ });
      //  (#4970) 리브 킥오프는 없다 — 처음 설정이 끝나며 리브 세션을 저절로 열던 길(#1631 → #4213 T13)을 걷었다.
      //   외부 앱 연결은 사람이 [연결할게요]를 눌렀을 때 me_liv_open 이 리브 세션에 맡긴다(없으면 로그인한 AI 로 연다 — #4970 «리브 = 세션 하나»).
      //  flow(#5060) — 정리 지시(리브 2턴)가 어느 갈래로 오는가. 화면은 이 값으로만 «리브가 정리해 둘게요» 를 말한다(약속을 지어내지 않게).
      return { ok: true, created, skipped, excluded, welcome: profile.welcome ?? null, flow: profile.welcome?.flow ?? null };
    }, false, {
      name: z.string().optional().describe("이렇게 불러 주세요(닉네임)"),
      stage: z.string().optional().describe("company|solo|study (옛 academy|student 도 받는다)"),
      job: z.string().optional().describe("맡은 일"),
      drawers: z.array(z.union([z.string(), z.object({ name: z.string(), why: z.string().optional() })])).optional()
        .describe("승인한 자료함 갈래 — 실제 카테고리로 만든다. 출처·형식 이름(슬랙·메일·이미지·그 밖의 자료 …)은 만들지 않고 excluded 로 돌려준다"),
      cadence: z.string().optional().describe("month|week|no — 정기 문서 주기"),
      share: z.string().optional().describe("me|team|dept|ext — 자료를 보는 범위"),
      nowline: z.string().optional().describe("시간을 가장 많이 쓰는 일"),
      first_order: z.string().optional().describe("첫 지시로 고른 문장"),
      upload: z.enum(["running", "done"]).optional()
        .describe("(#5060) 처음 설정에서 파일 올리기를 시작했나 — running = 아직 올라가는 중(끝나면 me_liv_profile_set upload_done) · done = 다 올렸다"),
      next: z.enum(["connect", "later"]).optional()
        .describe("(#5060) 처음 설정의 마지막 고름 — connect = 외부 앱 연결 대화로 간다 · later = 나중에(올린 파일이 있으면 정리 세션이 따로 열린다)"),
      connect: z.boolean().optional().describe("(#5058) [연결할게요]로 끝냈다 — 이어지는 리브 대화(앱 연결)까지가 처음 설정이다"),
    }),
];

/**
 * (순수, #5060) 처음 설정 반영이 welcome 에 찍을 갈래·올리기 표식. 화면이 보낸 값(next·upload)은 **모양만** 믿는다 — 모르는 값은 없는 것.
 *  · connect — 관리 권한 + [연결할게요]. 세션 id 는 연결 대화를 연 뒤 me_liv_open(from:"welcome")이 적는다.
 *  · files   — 관리 권한 + [나중에 할게요] + 올린 파일 + 서버에서 띄울 AI. 올리기가 끝나면 스윕이 리브 세션을 새로 연다.
 *  · 그 밖   — null(정리 지시 없음). 올리기 표식은 갈래와 무관하게 남긴다(2턴이 기다릴 근거).
 */
export function welcomeFlowMarks(i: { admin: boolean; next: unknown; upload: unknown; serverAi: boolean; now: string }):
  { flow: "connect" | "files" | null; upload_started_at: string | null; upload_done_at: string | null } {
  const upload = i.upload === "running" || i.upload === "done" ? i.upload : null;
  const flow = !i.admin ? null
    : i.next === "connect" ? "connect"
    : i.next === "later" && upload && i.serverAi ? "files"
    : null;
  return { flow, upload_started_at: upload ? i.now : null, upload_done_at: upload === "done" ? i.now : null };
}

//  ⚠ 1단 답은 **두 곳**으로 간다 — 사람 말(STAGE_LABEL)은 work.asis(계정 층: "이 사람이 하는 일"), 답 그대로의 key 는
//   welcome.stage(워크스페이스 층: "이 자리가 담는 것"). 한 칸에 합치면 #2265 가 고친 덮어쓰기가 그대로 되살아난다.
//   (#4970) 리브 1턴에 싣던 자리 이름 표(STAGE_PURPOSE)는 킥오프와 함께 걷었다.
const STAGE_LABEL: Record<string, string> = {
  company: "회사·조직에서 팀과 함께 일한다", solo: "1인·프리랜서로 여러 일을 한다",
  study: "학업·연구를 한다",
  academy: "학교·연구실에서 연구한다", student: "학생으로 수업·시험·진로를 준비한다",
};
const SHARE_LABEL: Record<string, string> = {
  me: "나만 본다", team: "우리 팀이 같이 본다", dept: "여러 부서와 나눈다", ext: "고객·외부에 낸다",
};

/**
 * (#1631) 처음 설정 현황 **실측** — GET /api/ui/me/welcome 의 본문.
 *  테넌트 축은 호출 컨텍스트(요청의 워크스페이스)가 정한다 — 여기서 고르지 않는다.
 */
export async function welcomeSnapshot(userId: string) {
  const { getMember, getLivProfile } = await import("../../org/store.js");
  const { listSources, countSources } = await import("../../v6/source-store.js");
  const { listCategories } = await import("../../v6/category-store.js");

  // AI 가 이어져 있나 — **분석을 누르기 전에** 알아야 한다. 안 그러면 사람이 «읽어 주세요» 를 누르고
  //  나서야 거절을 본다.
  //  ⚠ 판정 기준은 **그 사람이 로그인한 하네스**다(setup-token 이 아니다). 매니지드에서 사람은 웹 터미널에서
  //   `claude` 를 한 번 띄워 로그인하고, 그 자격은 자기 프로필(~/.claude/.credentials.json)에 남는다.
  //   헤드리스 실행은 그 프로필로 폴백한다(tasks.ts: "리스가 없으면 노드 로컬 프로필/자격 폴백").
  //   setup-token 리스는 **그 프로필이 없는 자리**(남의 노드 위탁)에서 쓰는 보조 수단이라, 그걸로 판정하면
  //   웹 터미널에서 이미 로그인한 사람을 «AI 안 이었음» 으로 잘못 막는다.
  //  ⚠ 여기는 **폴링 자리**다(화면이 온보딩 내내 되묻는다) — 로그인 프로브(실측 4.3초·상한 25초)를 붙이면
  //   조회마다 네트워크 왕복이 붙는다. 그래서 싼 판정(자격 파일)만 쓴다. 자격 파일이 없는 하네스까지 재는
  //   일은 **결정 지점**에서 한 번만 한다 — (#4970) 리브 세션을 새로 열 때(me_liv_open). ai-login.test ⑥ 이 지킨다.
  const { memberLoggedInHarnessesAny } = await import("../../terminal/profiles.js");
  const { HEADLESS_KEYS } = await import("../../node/headless-harness.js");

  const [member, liv, entries, total, cats, loggedIn] = await Promise.all([
    getMember(userId),
    getLivProfile(userId),
    //  ⚠ 뷰어는 **이 사람**이다(2026-09-12) — 종전엔 null(특권)이라 팀 워크스페이스에 갓 들어온 구성원에게도
    //   남이 올린 비공개 자료의 제목이 최대 200건 실려 나갔다.
    listSources({ limit: SAMPLE_CAP, offset: 0 }, userId).catch(() => [] as Array<Record<string, unknown>>),
    countSources({}, userId).catch(() => 0),
    listCategories(null).catch(() => [] as Array<Record<string, unknown>>),
    memberLoggedInHarnessesAny(userId).catch(() => [] as string[]),
  ]);
  //  (#4970) 합류 판정(joining — «초대로 들어왔나»)·팀 소개 숫자는 걷었다. 처음 설정은 첫 관리자·합류자를 가르지 않는다(인사 → 이름 →
  //   외부 앱 연결) — 갈림은 연결 스킬 안에서 서비스별 등록 상태 × 관리 권한으로 한다. 계정 서버 membership 조회도 함께 사라졌다.
  // 헤드리스 규약을 아는 하네스로만 센다 — 로그인했어도 헤드리스로 못 돌리면 분석이 안 된다.
  const aiHarnesses = loggedIn.filter((k) => HEADLESS_KEYS.includes(k));
  const rows = (entries as Array<{ kind?: string | null; title?: string | null }>);
  const done = !!(liv.welcome?.done_at || liv.onboarded_at);
  return {
    done,   // 어느 표식이든 하나면 끝난 것(#2039 와 합류)
    done_at: liv.welcome?.done_at ?? null,
    // #2171 — **보여준 적 있나**(끝냈나와 별개). 자동 진입은 이 표식으로 평생 한 번만 한다.
    shown_at: liv.welcome_shown_at ?? null,
    //  (#5060) 처음 설정을 데스크톱 앱 안에서 마지막으로 연 시각 — 브라우저에서 [앱 받기]를 누른 탭이 이 값으로 «앱에서 이어 하는 중» 을 안다.
    desktop_seen_at: liv.desktop_seen_at ?? null,
    //  하다 만 자리(#2207) — 이 값이 있으면 화면은 **이름부터가 아니라 그 장면부터** 다시 연다.
    //  ⚠ 끝낸 사람에게는 내주지 않는다. 남아 있는 옛 진행이 «이어서 하기» 로 되살아나면
    //   이미 끝낸 설정을 다시 하게 된다(끝냈다는 사실이 진행보다 세다).
    progress: done ? null : (liv.welcome_progress ?? null),
    // 이 사람의 AI 가 이어졌나(분석이 실제로 돌 수 있나) + 무엇으로 도는가. 자격 값은 절대 싣지 않는다.
    ai_ready: aiHarnesses.length > 0,
    ai_harnesses: aiHarnesses,
    profile: {
      display_name: member?.display_name ?? null,
      nickname: member?.nickname ?? null,
      work: liv.work ?? null,
    },
    uploads: {
      total,
      sampled: rows.length,
      kinds: tallySources(rows),
      names: rows.map((r) => String(r.title ?? "")).filter(Boolean).slice(0, SAMPLE_CAP),
      // '주기적으로 만드는 문서' 를 말할 근거 — 실제 파일 이름에서 본 것만 담는다.
      forms: repeatedForms(rows.map((r) => String(r.title ?? "")).filter(Boolean)).slice(0, 5),
    },
    categories: (cats as Array<{ key?: string; name?: string }>)
      .map((c) => ({ key: String(c.key ?? ""), name: String(c.name ?? "") })),
  };
}
export type WelcomeSnapshot = Awaited<ReturnType<typeof welcomeSnapshot>>;

/**
 * (#5167) 처음 설정 뒤 단계 — 판정은 setupStatus(순수), 여기는 재료만 읽는다. 파일을 안 올렸거나 안 끝났으면 아무것도 읽지 않는다.
 *  화면 구석 띠가 몇 시간 폴링하는 자리라 처음 설정 현황(welcomeSnapshot — 자료 200건·집계)과 떼어 따로 연다(GET /api/ui/me/welcome/setup).
 *  · 남은 자료 = 올린 파일을 받는 켜진 정리마다의 남은 수 합(증류기 배정과 같은 질의). 그런 정리가 없으면 null.
 *  · 자격 막힘 = 이 사람 자격 때문에 정리 잡이 멈춘 흔적이 있고, 그 뒤 되살린 자격이 없다(headlessStatusFor 의 failure — 연결 뒤 실패만 남는다).
 */
export async function welcomeSetup(userId: string, welcome: SetupWelcome | null) {
  const { setupStatus } = await import("../../org/liv/setup-status.js");
  if (!welcome?.done_at || !welcome.upload_started_at) return null;
  if (!welcome.distill_at) return setupStatus({ welcome, backlog: null, credentialBlocked: false });
  const { listDistillers, countDistillerBacklog } = await import("../../org/distill/distiller.js");
  const { headlessStatusFor } = await import("../../org/credentials/headless-connect.js");
  //  ⚠ 못 읽은 것을 0 으로 접지 않는다 — 0 은 «끝» 이라 띠가 «정리했어요» 를 말하고 감시를 멈춘다(격리 리뷰 2026-10-30). 실패는 던져
  //   라우트가 오류로 답하고, 화면은 그 단계를 그대로 둔 채 다시 묻는다.
  const [all, hs] = await Promise.all([listDistillers(), headlessStatusFor({ memberId: userId, isAdmin: false })]);
  //  올린 파일(local_file)을 받는 켜진 정리만 센다 — 담당 종류가 비었으면(catch-all) 받는다. 슬랙 레인이 비었다고 «끝» 이 아니다.
  const on = all.filter((d) => d.enabled && (!d.match_kinds?.length || d.match_kinds.includes("local_file")));
  const backlog = on.length ? (await Promise.all(on.map((d) => countDistillerBacklog(d, all)))).reduce((a, b) => a + b, 0) : null;
  const rows = hs.harnesses;
  const credentialBlocked = rows.some((h) => !!h.failure) && !rows.some((h) => h.connected && !h.failure);
  return setupStatus({ welcome, backlog, credentialBlocked });
}
