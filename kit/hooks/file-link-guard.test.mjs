// 파일 웹 주소 막기 훅(시드 file-link-guard · file-link-guard-ask) — **훅 프로세스를 실제로 띄워** 출력(막기 여부)으로 본다.
//  ⚠ 훅을 import 하지 않는다 — 모듈 끝에서 process.exit(0) 을 불러 시험 프로세스를 먼저 죽인다(session-name-ask.test 머리말).
//
//  원준 2026-12-06: «파일 주는건 항상 경로로 … 요청하지 않는 한 파일을 절대로 url 로 주지 않게끔 하드하게 강제».
//  이 훅이 틀렸을 때 나는 일:
//   🔴 막아야 할 때 못 막으면 — AI 가 `<게이트웨이>/ui/#/f?…` 를 준 채 턴을 끝내고, 누르면 곁칸 웹 칸에 앱이 한 겹 더 뜬다.
//   🔴 막지 말아야 할 때 막으면 — 사람이 «링크 줘» 했는데도 경로로 다시 쓰게 하거나, 주소 꼴을 설명하는 개발 대화마다 턴이 늘어난다.
//   🔴 이미 한 번 이어 간 턴을 또 막으면 — 턴이 끝나지 않는다.
//
// 실행: node kit/hooks/file-link-guard.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { sandboxEnv } from "../testlib/os-sandbox.mjs";

const HOOK = path.join(path.dirname(fileURLToPath(import.meta.url)), "examples", "file-link-guard.org-hook.mjs");
//  표식(<세션>.link-ok)은 훅이 os.tmpdir() 아래에 쓴다 — 시험은 제 임시 폴더(TMPDIR)를 줘서 실 tmp 를 건드리지 않는다.
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "flg-"));
let pass = 0, seq = 0;
const ok = (name) => { pass++; console.log(`ok  ${name}`); };
const newSid = () => `flg-${process.pid}-${seq++}`;

/** 훅을 한 번 띄운다 → { status, out(JSON|null), raw }. */
function hook(input) {
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify(input),
    env: { ...process.env, ...sandboxEnv({ tmp: TMP }), LIVELY_OFF: "", LIVELY_HOOKS_OFF: "" },
    encoding: "utf8", timeout: 15000,
  });
  const raw = (r.stdout || "").trim();
  let out = null; try { out = raw ? JSON.parse(raw) : null; } catch { out = { unparsable: raw }; }
  return { status: r.status, out, raw, stderr: r.stderr };
}
const stop = (sid, reply, extra = {}) => hook({ session_id: sid, hook_event_name: "Stop", stop_hook_active: false, cwd: "/Users/u/workspace/project/5869", last_assistant_message: reply, ...extra });
const prompt = (sid, text, extra = {}) => hook({ session_id: sid, hook_event_name: "UserPromptSubmit", prompt: text, ...extra });

const GW = "https://lively-46e3.app.lvly.io";
const F_LINK = `${GW}/ui/#/f?root=shared&path=project%2F5869%2Fbenji-6-single.html`;
const OTHER = `${GW}/ui/#/f?root=shared&path=project%2F4526%2Flively-logo-v19.html`;
const b64 = Buffer.from(JSON.stringify({ t: "x", m: "GET", r: "shared", p: "project/5696/OpenAI_vs_Anthropic_v9.html", s: "u", e: 1 })).toString("base64url");
const SIGNED = `${GW}/api/files/s/v1.${b64}.c2lnbmF0dXJl`;

try {
  // ── 막는다 ──
  {
    const r = stop(newSid(), `시안 두 개 만들었습니다.\n- ${F_LINK}\n- ${OTHER}\n확인해 주세요.`);
    assert.equal(r.status, 0);
    assert.equal(r.out?.decision, "block", r.raw);
    assert.match(r.out.reason, /\/Users\/u\/workspace\/project\/5869\/benji-6-single\.html/);
    assert.match(r.out.reason, /\/Users\/u\/workspace\/project\/4526\/lively-logo-v19\.html/);
    assert.doesNotMatch(r.out.reason, /%2F/);   // 경로는 인코딩 없이
    ok("G1 자료 보기 링크(#/f)를 준 답은 막고, 같은 파일의 전체 경로(인코딩 없이 · 다른 프로젝트도)를 돌려준다");
  }
  {
    const r = stop(newSid(), `받기: ${SIGNED}`, { cwd: "/work/shared/project/5577" });
    assert.equal(r.out?.decision, "block", r.raw);
    assert.match(r.out.reason, /\/work\/shared\/project\/5696\/OpenAI_vs_Anthropic_v9\.html/);
    ok("G2 서명 주소(/api/files/s/…)도 막는다 — 주소 속 파일을 매니지드 경로(/work/shared/…)로 바꿔 준다");
  }
  {
    const r = stop(newSid(), `여기: ${GW}/ui/#/f?root=shared&path=docs%2Fa.md 입니다.`);
    assert.equal(r.out?.decision, "block", r.raw);
    assert.match(r.out.reason, /file_path/);
    ok("G3 프로젝트 밖 공유 파일도 막는다 — 경로를 모르면 file_path 로 받으라고 한다");
  }
  {
    const r = stop(newSid(), `미리보기: ${GW}/api/ui/v6/projects/5869/file?path=a.png`);
    assert.equal(r.out?.decision, "block", r.raw);
    assert.match(r.out.reason, /project\/5869\/a\.png/);
    ok("G4 파일 API 주소(/api/ui/v6/projects/N/file?path=)도 막는다");
  }

  // ── 막지 않는다 ──
  {
    const quiet = [
      ["경로만", "결과: /Users/u/workspace/project/5869/benji-6-single.html"],
      ["코드 블록 안", "꼴은 이렇습니다:\n```\n" + F_LINK + "\n```\n끝."],
      ["자리표 주소", "링크 꼴은 `https://<게이트웨이>/ui/#/f?root=shared&path=project%2F<번호>%2F…` 입니다."],
      ["말줄임 든 주소", `예: ${GW}/ui/#/f?root=shared&path=project%2F5869%2F… 처럼`],
      ["지식 링크", `지식: ${GW}/ui/#/k/terminal-link-audit-5650`],
      ["화면 링크", `프로젝트: ${GW}/ui/#/projects/5869`],
      ["미리보기", `미리보기: ${GW}/preview/p1541/ui/`],
      ["남의 사이트", "참고: https://example.com/a.html"],
    ];
    for (const [name, reply] of quiet) {
      const r = stop(newSid(), reply);
      assert.equal(r.status, 0, name);
      assert.equal(r.raw, "", `${name}: ${r.raw}`);
    }
    ok(`G5 막지 않는 답 ${quiet.length}가지 — 경로 · 코드 블록 · 자리표 · 말줄임 · 지식 · 화면 · 미리보기 · 남의 사이트`);
  }
  {
    const r = stop(newSid(), F_LINK, { stop_hook_active: true });
    assert.equal(r.raw, "");
    ok("G6 이미 Stop 훅으로 이어 간 턴(stop_hook_active)이면 막지 않는다");
  }
  {
    const r = hook({ session_id: newSid(), hook_event_name: "Stop", stop_hook_active: false });
    assert.equal(r.status, 0); assert.equal(r.raw, "");
    ok("G7 마지막 답을 모르면(구 하네스) 아무것도 안 한다");
  }

  // ── 사람이 달라고 했으면 ──
  {
    const asks = ["이 파일 링크로 줘", "URL 좀 보내줘", "공유 링크 하나 만들어줘", "웹 주소 알려줘", "send me the link please", "링크 좀 따줘"];
    for (const text of asks) {
      const sid = newSid();
      prompt(sid, text);
      const r = stop(sid, `여기: ${F_LINK}`);
      assert.equal(r.raw, "", `«${text}» 뒤에 막음: ${r.raw}`);
    }
    ok(`G8 사람이 링크 · URL 을 달라고 한 턴은 막지 않는다(${asks.length}가지 말)`);
  }
  {
    const notAsks = ["링크가 왜 앱을 띄우냐", "url 로 주지 마", "파일 만들어줘", "주소창에서 복사했어",
      "링크 보내지 마", "URL 알려주지 마", "링크 공유하지 말고 경로로 줘", "주소 복사하지 마세요", "링크 남기지 않게 해"];
    for (const text of notAsks) {
      const sid = newSid();
      prompt(sid, text);
      const r = stop(sid, `여기: ${F_LINK}`);
      assert.equal(r.out?.decision, "block", `«${text}» 뒤에 안 막음`);
    }
    ok(`G9 링크라는 낱말만 든 말 · 하지 말라는 말(달라는 말이 아님)은 막는다(${notAsks.length}가지)`);
  }
  {
    const sid = newSid();
    prompt(sid, "링크로 줘");
    assert.ok(fs.existsSync(path.join(TMP, "lively-hooks", `${sid}.link-ok`)), "표식은 시험의 임시 폴더에");
    prompt(sid, "좋아 다음 거 해줘");
    assert.ok(!fs.existsSync(path.join(TMP, "lively-hooks", `${sid}.link-ok`)), "다음 지시에서 걷힌다");
    const r = stop(sid, `여기: ${F_LINK}`);
    assert.equal(r.out?.decision, "block");
    ok("G10 달라고 한 건 그 지시 한 번뿐 — 다음 지시에선 다시 막는다");
  }
  {
    const sid = newSid();
    prompt(sid, "링크로 줘", { lively_prompt_injected: true });
    const r = stop(sid, `여기: ${F_LINK}`);
    assert.equal(r.out?.decision, "block");
    ok("G11 하네스가 밀어 넣은 지시(작업 끝 알림 등)는 사람의 요청으로 치지 않는다");
  }
  {
    const r = hook({ session_id: newSid(), hook_event_name: "Stop", stop_hook_active: false, last_assistant_message: F_LINK, cwd: "/Users/u/workspace/project/5869" });
    const r2 = spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ session_id: newSid(), hook_event_name: "Stop", last_assistant_message: F_LINK }), env: { ...process.env, ...sandboxEnv({ tmp: TMP }), LIVELY_OFF: "1" }, encoding: "utf8" });
    assert.equal(r.out?.decision, "block");
    assert.equal((r2.stdout || "").trim(), "");
    ok("G12 LIVELY_OFF(인코그니토)면 아무것도 안 한다 · 대조군은 막는다");
  }
  console.log(`file-link-guard tests: ${pass} passed`);
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}
