// 세션 표면(#2439 ④) — **컴맹 중학생이 쓸 수 있나**를 값으로 지킨다.
//
//  ⚠ 왜 이 테스트가 필요한가: 이 프로젝트의 «반쪽 UX» 는 두 얼굴이었다.
//   ① 기능이 없다 — 승인·슬래시·사용량이 화면에 아예 안 그려졌다(2026-08-31 사고).
//   ② 있는 척하는데 안 닿는다 — 카드는 뜨는데 눌러도 아무 데도 안 간다.
//  ①은 «그리나» 로, ②는 «배선했나» 로 지킨다. 규칙이 맞아도 **안 부르면** 화면은 그대로다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8");
let pass = 0;
const ok = (cond, name) => { assert.ok(cond, name); pass++; console.log(`ok  ${name}`); };

const V = await import(pathToFileURL(join(root, "public/app/session-surface-view.js")).href);

// ── 승인 카드 ────────────────────────────────────────────────────────────────────
{
  ok(V.askHeadline({ id: "1", toolName: "Bash", title: "rm -rf /tmp/x" }) === "rm -rf /tmp/x",
    "① 제목은 «무엇을 하려는가» — 도구 이름만으로는 판단할 수 없다");
  ok(V.askKind({ id: "1", toolName: "Bash" }) === "명령 실행", "② 종류는 사람 말로('Bash' 아님)");
  ok(V.askKind({ id: "1", toolName: "execute" }) === "명령 실행", "②-b grok ACP 의 kind 도 같은 말로");
  ok(V.askDetail({ id: "1", toolName: "Bash", input: { command: ["ls", "-la"] } }) === "ls -la",
    "③ 본문은 원문 그대로 — 요약하면 무엇을 허용하는지 모른다");

  //  ★ 실측 카드를 그려 보고 잡은 것(2026-09-01): 경로가 제목·본문·설명에 **세 번** 나오고
  //   정작 «무엇을 쓸 것인가»(content)는 JSON 안에 escape 된 채 묻혔다.
  //   제목이 «어디에» 를 말하므로 본문은 «무엇을» 이어야 한다.
  ok(V.askDetail({ id: "1", toolName: "Write", input: { file_path: "/a/b.ts", content: "hello()" } }) === "hello()",
    "③-b 파일에 쓰는 도구는 **쓸 내용**이 본문이다(JSON 껍데기가 아니라)");
  ok(V.askDetail({ id: "1", toolName: "Edit", input: { file_path: "/a/b.ts", old_string: "x", new_string: "y" } }) === "y",
    "③-c 고치는 도구는 **바뀔 결과**를 보여 준다");
  ok(V.askWhy({ id: "1", toolName: "Write", title: "/a/b/session-tasks.ts", description: "session-tasks.ts" }) === null,
    "③-d ★ 제목에 이미 담긴 설명은 안 그린다 — 같은 말이 두 줄로 서면 정보가 0이다");
  ok(V.askWhy({ id: "1", toolName: "Bash", title: "npm test", description: "테스트를 돌립니다" }) === "테스트를 돌립니다",
    "③-e 새 정보를 주는 설명은 그린다");

  ok(V.askIsRisky({ id: "1", toolName: "Bash", input: { command: "rm -rf build" } }) === true,
    "④ 되돌리기 어려운 것은 경고한다");
  ok(V.askIsRisky({ id: "1", toolName: "Bash", input: { command: "npm test" } }) === false,
    "④-b 흔한 명령엔 경고 안 한다 — 늘 빨간 화면은 안 빨간 화면과 같다");

  const acp = V.askChoices({ id: "1", toolName: "execute", suggestions: [
    { optionId: "a1", name: "한 번 허용", kind: "allow_once" },
    { optionId: "a2", name: "항상 허용", kind: "allow_always" },
    { optionId: "r1", name: "거부", kind: "reject_once" },
  ] });
  ok(acp.map((c) => c.value.optionId).join() === "a1,a2,r1",
    "⑤ 하네스가 준 선택지는 그대로 — 지어낸 값은 튕기고 그 턴이 선다");
  ok(acp[2].value.allow === false, "⑤-b 거부 선택지는 allow=false");

  ok(V.askChoices({ id: "1", toolName: "Bash" }).map((c) => c.label).join() === "허용,거부",
    "⑥ «항상 허용» 은 근거 없이 안 그린다 — 없는데 그리면 «껐는데 또 묻네» 가 된다");
  ok(V.askChoices({ id: "1", toolName: "Bash", suggestions: [{ type: "addRules" }] }).length === 3,
    "⑥-b 하네스가 감을 주면 그때 그린다");
}

// ── 슬래시 ───────────────────────────────────────────────────────────────────────
{
  ok(V.slashQuery("/rev", 4) === "rev", "⑦ 줄 맨 앞의 / 면 목록을 연다");
  ok(V.slashQuery("보고 src/foo", 11) === null, "⑦-b 경로의 / 에는 안 뜬다(방해만 된다)");
  ok(V.slashQuery("/review 파일", 11) === null, "⑦-c 이미 명령을 고른 뒤엔 닫는다");
  ok(V.slashMatches([{ name: "model" }, { name: "compact" }, { name: "mcp" }], "m")
      .map((c) => c.name).join() === "model,mcp,compact", "⑧ 앞글자 일치가 먼저");
  const r = V.applySlash("/mo뒤", 3, "model");
  ok(r.text === "/model 뒤" && r.caret === 7, "⑨ 고른 명령이 끼워지고 커서가 따라간다");
}

// ── 사실·사용량 ──────────────────────────────────────────────────────────────────
{
  ok(V.usageLine({ utilization: { five_hour: 0.2 } }) === null,
    "⑩ 여유로우면 아무 말 안 한다 — 늘 뜨는 숫자는 화면만 좁힌다");
  const now = Date.now();
  const line = V.usageLine({ utilization: { five_hour: 0.55, weekly: 0.92 }, resetsAt: now + 3600_000 }, now);
  ok(line.startsWith("사용량 92%"), "⑩-b 여러 창 중 가장 빡빡한 것만 말한다");
  ok(V.factChips({}).length === 0, "⑪ 모르는 것은 칩으로 안 그린다(빈 칩은 «없다» 로 읽힌다)");
  ok(V.factChips({ permissionMode: "needs-auth" })[0] === "로그인 필요", "⑪-b 로그인 필요는 그 말로");
  ok(V.factChips({ permissionMode: "weird" })[0] === "weird", "⑪-c 모르는 값은 그대로(지어낸 번역이 더 나쁘다)");
}

// ── 막다른 길 금지 ───────────────────────────────────────────────────────────────
{
  //  선택지 순수 로직
  const QS = [{ question: "Q1", options: [{ label: "A" }, { label: "B" }] },
              { question: "Q2", multiSelect: true, options: [{ label: "X" }, { label: "Y" }] }];
  ok(V.isQuestion({ id: "1", toolName: "AskUserQuestion", questions: QS }) === true, "⑫-q 질문을 알아본다");
  ok(V.isQuestion({ id: "1", toolName: "Bash" }) === false, "⑫-q2 승인은 질문이 아니다");
  ok(V.answersReady(QS, [["A"], []]) === false, "⑫-q3 덜 고르면 못 보낸다");
  ok(V.answersReady(QS, [["A"], ["X"]]) === true, "⑫-q4 다 고르면 보낼 수 있다");
  const built = V.buildAnswers(QS, [["A"], ["X", "Y"]]);
  ok(built["Q1"] === "A", "⑬-q 하나 고르는 질문은 문자열");
  ok(Array.isArray(built["Q2"]) && built["Q2"].length === 2,
    "⑬-q2 ★ 여러 개는 **배열** — 문자열로 이으면 ', ' 가 든 label 과 구별이 안 된다");

  ok(V.terminalOnlyNote([]) === null, "⑫ 전부 되면 조용하다");
  const n = V.terminalOnlyNote(["approve", "slash"]);
  ok(n.includes("승인") && n.includes("슬래시 명령") && n.includes("터미널"),
    "⑫-b ★ 못 하는 기능은 말해 준다 — 안 말하면 사람이 찾아 헤매다 포기한다");
}

// ── 배선 ─────────────────────────────────────────────────────────────────────────
//  규칙이 맞아도 **안 부르면** 화면은 그대로다. 그래서 «부르나» 를 소스에서 확인한다.
{
  const surface = read("web/session-tasks.ts");
  ok(/permission\.asked/.test(surface) && /drawAsk/.test(surface), "⑬ 승인 이벤트를 카드로 그린다");
  ok(/events\/answer/.test(surface), "⑭ ★ 카드가 실제로 **답을 보낸다**(안 보내면 그 턴이 TTL 까지 선다)");
  ok(/permission\.resolved/.test(surface), "⑮ 다른 창에서 답하면 이 화면의 카드도 접는다");
  ok(/'facts'/.test(surface) && /paintMenu/.test(surface), "⑯ 슬래시 목록이 자동완성으로 이어진다");
  ok(/'usage'/.test(surface) && /usageLine/.test(surface), "⑰ 사용량을 그린다");
  ok(/terminalOnlyNote/.test(surface), "⑱ «터미널에서 하세요» 안내를 그린다");
  ok(/cxl-ask/.test(surface),
    "⑲ ★ 승인 카드는 codex 와 **같은 클래스** — 하네스마다 화면이 갈리면 그게 반쪽 UX 다");

  //  ★ 2026-09-01 화면 확인에서 잡은 진짜 버그: 카드에 «null» 이 글자로 찍혀 있었다.
  //   `el()` 은 null 자식을 거르지만 DOM 의 append()/replaceChildren() 은 **"null" 문자열로 넣는다.**
  //   눈으로 안 봤으면 못 잡았을 종류라, 다시 들어오지 못하게 못 박는다.
  ok(/card\.append\(\.\.\.\[[\s\S]*?\]\.filter\(Boolean\)\)/.test(surface),
    "㉔ ★ 승인 카드가 null 자식을 거른다 — 안 거르면 화면에 «null» 이 찍힌다");
  ok(/replaceChildren\(\.\.\.\[[\s\S]*?\]\.filter\(Boolean\)\)/.test(surface),
    "㉔-b 사실 칩 줄도 마찬가지");
  ok(/c\.primary && !risky/.test(surface),
    "㉕ ★ 위험한 요청엔 아무 버튼도 파랗게 안 세운다 — `rm -rf` 옆의 큰 파란 [허용] 은 «여길 누르세요» 로 읽힌다");

  const chat = read("web/session-chat.ts");
  ok(/input: view\.input/.test(chat), "⑳ 입력칸을 넘긴다 — 안 넘기면 슬래시 자동완성이 붙을 자리가 없다");
  ok(/terminalOnly/.test(chat), "㉑ 서버가 준 «못 하는 축» 을 화면에 넘긴다");
  ok(/events\/interrupt/.test(chat), "㉒ 멈춤이 하네스 무관 통로를 탄다");

  //  ★ 2026-09-01 신고: 대화 런타임을 켰는데도 claude 세션이 **터미널로 열렸다.**
  //   원인은 `chatFirst()` 가 두 뜻을 겸한 것 — «codex app-server 인가»(층을 붙일 근거)와
  //   «대화창이 본자리인가»(어느 탭으로 열지)를 한 함수가 답하고 있었다. chatMode 가 'tmux' 인
  //   claude 는 첫 뜻으로 거짓이라, 둘째 뜻까지 거짓이 되어 터미널이 기본이 됐다.
  //  ★★ #4135 — **코덱스는 언제나 터미널이 본자리다**(원준님 지시 2026-09-25). 한 번 걷어냈다가 되돌린 줄이다:
  //   걷어낸 이유(«pane 이 셸인 app-server 세션을 터미널로 열면 친 말이 zsh 로 간다»)는 셸 안내줄 + [터미널로
  //   넘기기] 가 이미 메웠다. 새 세션은 이 항이 없어도 터미널이고(chatMode='tmux'), 이 항이 실제로 가르는 것은
  //   **이 변경 전에 태어난 app-server 세션**이다 — 거기서도 사람은 터미널을 먼저 본다.
  ok(/const isCodex = \(\): boolean => String\(target\.raw\?\.harness \|\| ''\) === 'codex';/.test(chat),
    "㉚ 코덱스 여부를 하네스 행으로 판정한다");
  ok(/!isCodex\(\) && \(chatFirst\(\) \|\| String\(target\.raw\?\.runtimeMode/.test(chat),
    "㉚-b ★ 코덱스는 app-server·대화 런타임 여부와 무관하게 터미널을 먼저 연다");
  //  (#4970) 리브 세션은 이름 글자(livChat)가 아니라 셸이 리브 좌표로 알아본다. (#4940) 셸은 리브 세션에 chatHome 을 안 준다(일반 세션 보기) —
  //   chatHome 은 화면이 명시로 대화를 요청한 자리 몫으로 남는다. 옛 킥오프만 이름(2턴과 함께 걷는다).
  ok(/const chatHome = \(\): boolean => livKickoff\(\) \|\| !!opts\.chatHome/.test(chat),
    "㉚-c 명시 요청(chatHome)·옛 킥오프는 코덱스여도 대화가 본자리다(그건 하네스 축이 아니다)");
  //  ㉚-d #4632 앱빌더 시험 세션은 터미널로 바로 열린다(원준 2026-10-16 «그냥 한 방에 터미널로») — 대화 겹으로 바꿔 보면 앱빌더가 넣은 첫 지시는
  //   사람 말로 그리지 않는다(«이거 안보여줄 수는 없나?»): 라이브(applyLine) · 되그리기(older) · 낙관 첫 말 · 되감기 넷 다.
  ok(!/trySess\(\)/.test(chat), "㉚-d 시험 세션을 대화 보기로 붙잡지 않는다(터미널이 본자리)");
  ok(/if \(isHiddenBrief\(text\)\) \{ cur = newRec\(null, o\.timestamp\); running = true; return; \}/.test(chat)
    && /if \(isHiddenBrief\(ut\)\) \{ b = \{ text: null,/.test(chat)
    && /opts\.firstPrompt && !isHiddenBrief\(String\(opts\.firstPrompt\)\)/.test(chat),
    "㉚-d 시험 세션의 첫 지시는 라이브 · 되그리기 · 낙관 첫 말 어디서도 말풍선이 되지 않는다");
  {
    const trail = readFileSync(join(root, "web/session-trail.ts"), "utf8");
    //  #4850 — 되감기의 제외 규칙(끊김·이어 가기·주입·시험 세션 첫 지시)을 notHumanSay 한 벌로 모았다(사람 말 줄 · 끼워 넣은 말 두 가지가 같이 쓴다).
    ok(/export const isHiddenBrief = \(t: string\): boolean => isTrySessionTitle\(t\);/.test(trail)
      && /export const notHumanSay = \(t: string\): boolean => [^\n]*\|\| isHiddenBrief\(t\);/.test(trail)
      && /if \(o\.isMeta \|\| !text\.trim\(\) \|\| notHumanSay\(text\)\) continue;/.test(trail)
      && /if \(!notHumanSay\(q\.text\)\) trailSay\(/.test(trail),
      "㉚-d 되감기(발자취)도 시험 세션의 첫 지시를 사람 말로 세우지 않는다 — 판정은 시험 세션 첫 지시 머리(lib/builder-flow TRY_TITLE_RE)");
  }
  //  ⚠ 항이 **더 붙는 것**은 막지 않는다 — #3847 이 «서버가 관측 못 한 세션(observed:false)은 대화로 연다» 를
  //   더했다. 여기서 재는 것은 «첫 화면의 축이 chatHome() 인가» 다(chatFirst() 로 정하면 claude 가 터미널로 열린다).
  //  #4794 — 첫 화면 판정이 chatFirstView 로 꺼내졌다(그 뒤 «말을 보낸 직후» 가 붙는다). 그 축이 여전히 chatHome() 에서 시작하는지 잰다.
  ok(/const chatFirstView = chatHome\(\)[^;\n]{0,80};[\s\S]{0,600}setMode\(chatFirstView[^;\n]{0,40}\? 'chat' : 'term'\)/.test(chat),
    "㉛ ★ 첫 화면을 그 축으로 정한다 — chatFirst() 로 정하면 claude 가 터미널로 열린다");
  ok(/!modeChosen && [^;\n]{0,24}mode === 'chat' && !chatHome\(\)/.test(chat),
    "㉜ tmux 라고 되돌리는 분기가 대화 런타임 세션을 되돌리지 않는다(두 줄이 서로 밀치면 화면이 깜빡인다)");
  ok(/if \(!hadLive && live && !modeChosen && mode === 'term' && chatHome\(\)\) setMode\('chat'\);/.test(chat),
    "㉜-b 코덱스 실시간 층이 늦게 붙어도 터미널 기본 보기를 되돌리지 않는다");

  //  ★ 2026-09-01 신고: "클로드 왜 중간 대답은 표시 안되냐? 최종대답밖에 표시못함?"
  //   원인은 **대화 id 매핑**이었다. 화면이 대화 파일을 찾는 유일한 단서가 claude_session_id 인데
  //   (chat-routes: «매핑이 없으면 404 가 정답이다»), 종전엔 세션 안에서 도는 훅만 그 값을 보고했다.
  //   대화 런타임은 우리가 띄운 프로세스라 훅이 보고할 때까지(보통 툴 한 번 뒤) 파일을 못 찾고,
  //   그때쯤이면 턴이 끝나 최종 답만 보였다. 우리는 첫 줄에서 이미 그 id 를 안다 — 그 자리에서 적는다.
  const deliver = read("src/terminal/deliver-prompt.ts");
  ok(/setClaudeSessionId\(sessionId, r\.convId/.test(deliver),
    "㉝ ★ 대화 런타임이 연 대화 id 를 세션 매핑에 적는다 — 안 적으면 중간 응답이 화면에 안 온다");
  ok(/r\.convId !== (?:localState|st)\?\.claude_session_id/.test(deliver),
    "㉝-b 같은 값이면 다시 쓰지 않는다(매 프롬프트마다 DB 를 두드리지 않게)");

  //  ★ 선택지 카드(#2439) — 상민님이 계속 신고한 그것.
  ok(/function drawQuestion/.test(surface) && /isQuestion\(ask\)/.test(surface),
    "㉞ ★ 질문은 승인과 **다른 카드**로 그린다(허용/거부가 아니라 선택지 버튼)");
  ok(/buildAnswers\(qs, picked\)/.test(surface),
    "㉞-b 고른 값을 answers 로 만들어 보낸다(키=질문 전문)");
  ok(/answersReady\(qs, picked\)/.test(surface),
    "㉞-c 다 안 고르면 [보내기] 를 못 누른다 — 빈 답을 보내면 턴이 헛돈다");

  const css = read("public/styles/36-chat.css");
  ok(/\.stk-warn/.test(css) && /\.stk-slash/.test(css), "㉓ 경고·자동완성에 스타일이 있다(없으면 안 보인다)");
  ok(/\.cxl-ask\.is-risky/.test(css), "㉖ 위험 카드가 카드째로 티가 난다");
  ok(/\.stk-q-opt/.test(css) && /\.stk-q-opt\.is-on/.test(css),
    "㉞-d 선택지 버튼과 «고른 상태» 스타일이 있다(없으면 뭘 골랐는지 안 보인다)");

  //  ★ 2026-09-01 다크 모드 확인에서 잡은 함정: `--surface-1`·`--surface-2` 는 **이 레포에 정의된 적이
  //   없는 토큰**이다(쓰이기만 한다). 폴백 `#fff` 를 달아 두면 다크에서 **흰 배경 + 밝은 글자**가 되어
  //   슬래시 메뉴가 통째로 안 읽힌다. 그래서 이 파일이 쓰는 토큰은 **양쪽 테마에 실재해야** 한다.
  //  ⚠ 토큰이 01-base 에만 있는 것은 아니다 — `--livc-mono` 는 35-liv.css 가 :root 에 얹는다.
  //   여기서 01-base 만 보면 «미정의» 라는 거짓 실패가 난다(그러면 다음 사람이 테스트를 지운다).
  const base = read("public/styles/01-base.css") + read("public/styles/35-liv.css");
  const dark = read("public/styles/90-dark.css");
  const mine = css.slice(css.indexOf(".stk-dock"));
  const used = [...new Set([...mine.matchAll(/var\(--([a-z0-9-]+)/g)].map((m) => m[1]))];
  //  ⚠ 줄 앞 앵커(^)로 찾으면 안 된다 — `:root { --livc-mono: … }` 처럼 **한 줄에 몰아 쓴** 정의를
  //   놓치고 «미정의» 라는 거짓 실패가 난다(그러면 다음 사람이 이 테스트를 지운다).
  const defined = (src, t) => new RegExp(`[{;\\s]--${t}\\s*:`).test(src);
  const undef = used.filter((t) => !defined(base, t));
  ok(undef.length === 0, `㉗ ★ 쓰는 토큰이 라이트 테마에 전부 정의돼 있다 (미정의: ${undef.join(", ") || "없음"})`);
  //  on-fill(칠한 위의 글자색)·livc-mono(글꼴)·ic-stroke(선 아이콘 굵기)·hd-r/hd-b(#5319 머리 줄 높이 — 크기)는 테마와 무관해 다크에서 다시 정의하지 않는다.
  const noDark = used.filter((t) => defined(base, t) && !defined(dark, t)
    && t !== "on-fill" && t !== "livc-mono" && t !== "ic-stroke" && t !== "hd-r" && t !== "hd-b");
  ok(noDark.length === 0, `㉘ ★ 다크 테마에도 정의돼 있다 (미정의: ${noDark.join(", ") || "없음"})`);
  ok(!/surface-1|surface-2/.test(mine),
    "㉙ ★ 정의된 적 없는 --surface-* 토큰을 안 쓴다 — #fff 폴백이 다크에서 흰 배경을 만든다");
}

// ── #4135 «이 터미널은 셸이다» 안내줄 + 터미널로 넘기기 배선 ────────────────────────────────
//  실측 사고(원준님 2026-09-25): 새 codex 세션에서 [보기 ▸ 터미널로 보기] 를 누르고 명령을 쳤는데 Codex 로 가지
//  않았다. 그 pane 은 **셸**이기 때문이다(대화 런타임 세션의 정상 모양). 화면이 그 사실을 말하지 않으면 사람은
//  «터미널이 고장났다» 로 읽는다. 그래서 ① 그 줄을 그리나 ② 넘기는 단추가 실제로 배선됐나를 값으로 지킨다.
{
  const sc = read("web/session-chat.ts");
  ok(/class: 'sc-shellbar'/.test(sc), "㉚ 셸 pane 안내줄을 그린다");
  ok(/function paintShellBar\(\)/.test(sc) && /chatFirst\(\) \|\| String\(target\.raw\?\.runtimeMode \|\| ''\) === 'chat'/.test(sc),
    "㉛ ★ 판정의 바탕은 «pane 이 셸인가» 두 갈래다(codex app-server · 대화 런타임) — 모르면 안 띄운다");
  ok((sc.match(/paintShellBar\(\);/g) || []).length >= 2,
    "㉜ ★ setMode 와 목록 갱신 **둘 다** 다시 그린다 — 행이 늦게 오는 세션(방금 만든 것)이 안내를 놓치면 안 된다");
  //  ★ #4135 — **프레임이 본 것이 목록을 이긴다.** 노드 스냅샷이 낡으면 목록은 «이 세션은 app-server» 라고
  //   말하는데, 그 값만 믿으면 멀쩡히 코덱스가 도는 터미널 위에 «여기 친 말은 Codex 에게 안 갑니다» 라는
  //   거짓 경고가 선다(원준님 실측 2026-09-25: «이건 왜 뜨는거야? 밑에서 입력 잘만 되는데?»).
  ok(/paneShell !== false && \(chatFirst\(\)/.test(sc),
    "㉝-b ★ pane 에서 셸이 아닌 것이 돌고 있으면 안내줄을 띄우지 않는다(거부권)");
  ok(/m\.paneShell === true \|\| m\.paneShell === false/.test(sc),
    "㉝-c 프레임이 보낸 판정만 받는다 — «모름»(null·없음)으로 덮지 않는다");
  const term = read("web/standalone/terminal.ts");
  ok(/paneShell: lastPaneCmd \? lastPaneShell : null/.test(term),
    "㉝-d 판정은 프레임이 한다 — 목록 두 벌을 만들지 않는다");
  ok(/postPaneCmd\(String\(st\.cmd \|\| ''\), paneIsShell\(st\)\)/.test(term),
    "㉝-e pane 상태가 올 때마다 알린다(재접속·앱 교체에도 따라간다)");
  ok(/onclick: \(\) => void handoffToTerminal\(\)/.test(sc), "㉝ 안내줄의 단추가 넘기기에 배선돼 있다(죽은 단추 금지)");
  ok(/async function handoffToTerminal/.test(sc) && /codex-chat\/release/.test(sc),
    "㉞ 넘기기는 release 통로를 부른다");
  ok(/setMode\('term'\);[\s\S]{0,120}toast\(r\.launched/.test(sc),
    "㉟ ★ 넘긴 뒤 **그 화면으로 데려간다** — 넘겨 놓고 대화창에 남기면 사람이 갈 곳을 모른다");
  ok(/String\(r\.command \|\| ''\)/.test(sc),
    "㊱ ★ 명령을 못 쳤을 땐 **칠 수 있는 한 줄**을 보여 준다 — 종전엔 앞 8자로 잘린 id 라 칠 수가 없었다");
  const css = read("public/styles/36-chat.css");
  ok(/\.sc-shellbar \{/.test(css) && /\.sc-term \{ flex-direction: column/.test(css),
    "㊲ 안내줄이 액자 위에 서도록 터미널 칸이 세로로 쌓인다");
}

console.log(`\n${pass}건 통과`);
