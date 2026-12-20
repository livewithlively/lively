#!/usr/bin/env node
// 말을 보낸 직후의 세션 화면 — **하네스가 그릴 때까지 대화창에 머물다가, 그린 순간 터미널로 넘긴다**(#4794, 런타임).
//
//  신고(상민님 2026-10-16): «대화창에서 프롬프트 보냈을 때 터미널로 넘어가는데, 터미널 화면으로 이동하고 실제 하네스 안에
//   내용이 보이기까지 2~3초 동안 빈 터미널 화면이 보인다 — 하네스 안에 내용이 보이게 되는 순간 넘기는 게 낫다.»
//  고침: 세션 화면(web/session-chat.ts termWarm)은 firstPrompt 를 들고 열리면 대화창을 보인 채 터미널 액자를 대화창 자리에
//   숨겨(visibility:hidden · inert) 먼저 붙이고, 액자(web/standalone/terminal.ts watchFirstPaint)가 «처음 그렸다»
//   (lively-term-painted)를 알리면 그때 넘긴다. 숨은 액자는 붙자마자 초점을 가져가지 않는다(frameHiddenNow).
//  후속(상민님 2026-10-16: «프롬프트가 실제로 전송된 시점에 전환하는 게 좋지 않을지»): 넘기는 때는 «그렸다» + «보낸 말이 대화
//   기록에 나타났다(에코)» 둘 다다. 그렸는데 말이 8초 안에 안 들어가면 그때 넘긴다(로그인·경고 창은 터미널에서 봐야 한다).
//   그래서 «그린 뒤 넘긴다» 를 재는 장면(W1·W5·W7·W8·W15·W17)은 말이 먼저 들어간 판으로 둔다(echoAt) — 그 순서는 W22 가 뒤집어 잰다.
//
//  엣지 표(행마다 장면 하나):
//   W1 말을 보내 연 화면 · 하네스가 0.8초 뒤 그린다 → 그리기 전엔 대화창(액자는 숨어 붙어 있음 · 대화창과 같은 크기 · 초점은 입력칸)
//      · 그린 뒤 터미널(숨김 걷힘 · 터미널에 초점) · 넘긴 때는 그린 때 뒤, 0.3초 남짓 안
//   W2 그냥 연 화면(firstPrompt 없음) → 종전처럼 처음부터 터미널(숨겨 붙이기 없음)
//   W3 하네스가 끝내 안 그린다(공백만 계속 온다) → 5초에도 · 20초에도 대화창 · 상한(25초) 뒤 터미널(종전 화면으로 물러남)
//   W4 숨겨 붙이는 중 사람이 [⋯ ▸ 보기 ▸ 터미널로] → 곧바로 터미널(초점도) · 그 뒤 신호가 와도 그대로
//   W5 숨겨 붙이는 중 입력칸에 글을 쓰고 있다 → 그려도 화면을 뺏지 않는다(대화창 · 글 그대로 · 초점 그대로) · 다음 목록 갱신도 안 뺏는다
//   W6 숨겨 붙이는 중 액자가 «박스 없음» → 액자를 걷고 대화창(터미널로 안 넘어감)
//   W7 숨겨 붙이는 중 목록 갱신이 «살아 있다» 를 다시 줘도 넘기지 않는다 → 그린 뒤에 넘긴다
//   W8 그린 뒤 스피너처럼 쉬지 않고 다시 그린다 → 멎기를 끝없이 기다리지 않는다(처음 그린 때부터 1.5초 상한)
//   W9 말을 보내 열었는데 터미널이 없다(멈춘 행) → 숨겨 붙이기 없음 · 대화창(종전)
//   W10 말을 보내 열 때 목록 행이 한 틱 늦어 터미널이 없었다 → 갱신으로 터미널이 생기면 곧바로 넘기지 않고 숨겨 붙인다 · 그린 뒤 넘긴다
//   W11 대화가 본자리인 화면(chatHome — 리브 탭도 첫 지시를 들고 온다) · 첫 지시 → 숨겨 붙이기 없음(대화창 · 액자 없음)
//   W12 못 간 글을 들고 온 화면(draft) · 첫 지시 → 숨겨 붙이기 없음 · 글은 입력칸에
//   W13 관측 못 한 행(observed:false) · 첫 지시 → 숨겨 붙이기 없음
//   W14 숨겨 붙이는 중 화면이 부서진다(destroy) → 상한이 지나도 아무 일 없음(오류 없음)
//   W15 숨은 탭(display:none)에서 열렸다가 보인다 → 숨은 액자가 그때 대화창 자리·크기로 맞춰진다 · 그린 뒤 넘긴다
//       ⚠ 이 헤드리스(--dump-dom · 가상 시간)는 그리기 단계를 안 돌려 requestAnimationFrame 도 ResizeObserver 도 한 번도 안 뜬다
//        (실측 2026-10-16: rAF 0회 · RO 0회 — display:none → flex 로 보여도). 그래서 이 장면만 가짜 RO 를 끼워, 대화창 칸을 지켜보는지와
//        그 콜백이 자리를 다시 맞추는지 · 끝나면 끊는지를 잰다(진짜 브라우저에선 탭이 보이는 순간 RO 가 뜬다).
//   W16 숨겨 붙이는 중 액자가 «끝났다»(status end) → 기다리지 않고 곧바로 터미널(그 배너를 봐야 한다)
//   W17 사람이 이 화면 밖(다른 입력칸)에 초점을 두고 있다 → 그려서 넘기되 초점은 빼앗지 않는다
//   W18 숨겨 붙이는 중 연결 오류(status err) → 넘기지 않되 머리줄 칩으로는 보인다
//   W19 숨겨 붙이는 중 목록 갱신이 «대화가 본자리»(대화 런타임 — chatHome)를 알려 온다 → 숨겨 붙이기를 접고 그려도 넘기지 않는다
//   W20 되살린 화면(기록이 이미 있다) · 매니지드 행(노드 칸 = 세션 호스트 — 큐 되살리기가 건너뛴다) → 기다리는 동안 방금 보낸 말이
//       대화창에 대기 말풍선으로 **한 번** 보인다(매니지드 실측: 되살린 뒤 6초 동안 그 말이 없었다)
//   W20b 같은데 기록의 마지막 사람 말이 이미 그 말이다 → 두 번 그리지 않는다(대기 말풍선 없음)
//   W21 멈춘 세션 대화창에서 말을 보내 되살리는 중(복원 요청이 느리다) 목록 갱신이 «살아 있다» 를 먼저 실어 온다
//       → 옛 화면은 터미널로 넘기지 않는다(매니지드 실측: 옛 화면이 빈 터미널로 넘어갔다가 다시 마운트되며 대화창으로 돌아가는 깜빡임)
//       · #4996 같은 id 로 되살아나면 옮겨 가지 않는다(화면을 다시 만들지 않는다 · 알림 없음) — 그 화면이 숨겨 붙였다가 말이 들어간 뒤 넘긴다
//       · 되살린 직후 «중단됨» 을 실은 늦은 목록 갱신이 붙인 터미널을 걷지 않는다
//   W21 은 «방금 되살렸다»(revivedHere) 도 잰다 — 셸의 열람 도장이 늦은 목록을 기다리지 않게
//   W22 되살린 화면(매니지드 행 · 기록 있음) · 하네스가 먼저 그리고 말은 2.6초에 들어간다 → 그린 뒤에도 대화창(대기 말풍선 그대로)
//       · 말이 기록에 나타난 뒤 터미널(읽는 주기 0.7초 안) · 대기 줄은 걷힌다
//   W23 그렸는데 말이 끝내 안 들어간다(로그인·경고 창) → 그린 뒤 4초에도 대화창 · 그린 때부터 8초 뒤 터미널(그 창을 보게)
//       · 읽는 주기: 그리기 전엔 느리게(3초) · 그린 뒤 기다리는 동안만 0.7초 · 넘긴 뒤엔 다시 느리게
//   W24 그 컴퓨터의 세션(노드 — 대화는 중앙 기록으로만 읽힌다) → 중앙 기록은 턴이 끝나야 자라 에코를 못 본다 · 기다리지 않고 그린 때 넘긴다
//   W25 기록 읽기가 느려 하네스가 먼저 그렸다 · 그 말은 이미 기록에 있다(들어갔다) → 읽는 동안은 대화창 · 다 읽은 그 자리에서 터미널
//       (그린 때도 아니고 8초 뒤도 아니다)
//   W26 읽기가 느린데(0.5초) 그 읽기 도중에 하네스가 그렸다 → 그린 순간 깨운 읽기가 도는 읽기와 같은 자리부터 겹친다(겹쳤는지도 잰다)
//       · 보낸 말은 한 번만 그려진다(겹친 읽기의 낡은 답은 버린다 — 고치기 전엔 두 번 그려졌다)
//   W27 새로 연 세션(홈 입력창) — 기록 파일이 아직 없다(404) · 말이 들어가면서 파일이 생긴다 → 그려도 그때까지 대화창 · 생긴 뒤 터미널
//   W28 첫 말이 빗금 명령(/compact) — 기록엔 다른 모양으로 적혀 대기 말풍선과 안 맞는다 → 기다리지 않고 그린 때 넘긴다
//   W29 멤버 PC 행(노드 칸 = 그 컴퓨터) — 박스 경로는 409 node 인데 대화 id 를 모른다 → 지켜볼 곳이 없어(src 없음 — 중앙 기록 좌표가 없다)
//       에코를 못 본다 → 기다리지 않고 그린 때 넘긴다(8초를 헛되이 쓰지 않는다 — 격리 검토가 찾음)
//   W29b 매니지드 행(노드 칸 = 세션 호스트)인데 대화 id 를 모르고 기록 파일도 아직 없다 → 세션 호스트는 «그 컴퓨터» 가 아니라(#4904)
//       박스 기록을 지켜본다 → W27 처럼 그 말이 기록에 나타날 때까지 대화창 · 나타난 뒤 터미널
//       (#4904 전엔 세션 호스트 좌표를 멤버 PC 로 읽어 src 가 없었고, 그래서 이 장면이 W29 였다)
//   W35 #4996 다른 사람이 터미널로 보고 있다(얼굴 줄 term) → 대화창으로 연다(액자 없음 · 안내) · 말을 보내면 숨겨 붙였다가 들어간 뒤 터미널
//   W36 다른 사람이 대화창으로 보고 있다 → 종전대로 터미널 · W37 얼굴 줄을 아직 모른다 → 액자 없이 기다렸다가 답으로 판정
//   W38 답이 끝내 안 온다 → 1.2초 뒤 터미널 · W39 도장 안 찍는 화면(awaitViewers 없음) → 종전 그대로
//   W40 다시 켠 탭(셸 reshown) — 떠나 있는 동안 다른 사람이 터미널을 쥐었으면 처음 열 때처럼 비켜 선다(판정까지 «대화» 로 알림 · 비키면 액자를 걷음)
//   W40e 그렇게 비켜 선 탭에서 말을 보내면 처음 열 때(W35)처럼 그 말이 들어간 뒤 터미널로
//   W30 되살린 화면 · 그린 뒤 서버가 «다 쳤다»(outbox.typed — 세션 상태 통로) → 기록 에코를 기다리지 않고 그 자리에서 터미널
//       (에코는 Claude Code 가 제출 훅을 다 돈 뒤 적어 몇 초 늦다 — 매니지드 실측. 이 장면엔 에코가 아예 없다)
//   W31 «다 쳤다» 가 다른 말(다른 탭에서 보낸 것)의 것 → 넘기지 않는다
//   W32 «다 쳤다» 가 그리기 전에 왔다 → 그린 때 넘긴다
//   W33 리브 세션(#4940 — 보기는 일반 세션과 같다 · 대화 고정을 안 준다) · 첫 지시가 하네스 첫 실행 화면(글자 스타일 고르기)에
//       막혀 끝내 안 들어간다 → 그리기 전엔 tui 대화창 · 그린 때부터 8초 뒤 터미널. 실측 2026-10-23 셀프호스트: 대화 고정이라 «전달하는 중…» 에 갇혔다.
//       (#5713 — AI 가 건 요청 카드는 이 화면이 아니라 곁칸 «요청» 칸에 뜬다. 이 화면에 물음 자리가 없다.)
//   W33b 그 뒤 사람이 [⋯ ▸ 보기 ▸ 대화로] → 대화창으로 돌아온다
//   W34 이 화면 **밖**의 입력칸(곁칸 «요청» 칸의 비밀 값 칸 — #5713)에 치는 중에 저절로 터미널로 넘어간다 → 넘어가되 초점·값은 그 칸에 남는다
//       (#4940 격리 리뷰 실측: 터미널이 초점을 가져가 이어 치는 값이 하네스 입력칸으로 갔다)
//   W41 #5809 넘길 때 입력칸에 쓰는 중이라 대화창에 붙들어 둔 판(W5) → 그 글을 보내면, 그 말이 들어간 뒤 터미널로(붙든 채 영영 남지 않는다)
//       (상민님 2026-11-26: «프롬프트 보내고 하네스 띄우기 전에 하나 더 보내면 하네스가 떴는데도 터미널로 안 넘어간다»)
//   W42 #6591 멈춘 세션에 말을 보내 되살리는 중에 한 번 더 보냈다 → 튕기지 않고 줄을 서서, 앞의 말 뒤에 서버로 간다(종전: 입력칸으로 튕기고
//       알림만 — 곧 터미널로 넘어가며 그 글이 가려졌다) · 터미널로 한 번 넘어간다
//   W42b 같은데 서버가 **새 세션 id** 를 만들었다(노드 세션) · 첫 말은 /compact → 둘 다 새 id 로 순서대로 · 쓰다 만 글은 입력칸과 새 id 의 기억에
//   W42c 되살리기가 실패했다 → 두 말 다 입력칸으로 돌아온다(그사이 쓰던 글도 남는다)
//   W43 #5809 붙들어 둔 판에서 사람이 [⋯ ▸ 보기] 로 터미널에 갔다가 대화로 돌아왔다 → 그 뒤에 보내도 대화창에 머문다(고른 화면이 이긴다)
//   W44 #6165 꺼진 세션에 말을 보내 되살렸는데 서버가 **새 세션 id** 를 만들었다(그 컴퓨터의 세션 · 강제 복원) → 같은 화면이 그 id 를 이어받는다
//        (옮겨 가지 않음 · 알림 없음 · onRekeyed 한 번 · 말은 새 id 로 · 액자도 새 id · 이전 대화와 보낸 말이 한 번씩 · 그 말이 들어간 뒤 터미널)
//   W45 새 id 인데 **새 대화**로 열렸다(fresh) → 종전대로 옮겨 간다 · W46 onRekeyed 를 안 준 화면 → 종전대로 · W49 이미 다른 세션으로 이어졌다(movedTo) → 종전대로
//   W47 꺼진 **노드 세션**(박스 경로 404 → 중앙 기록으로 읽던 화면)이 새 id 를 이어받는다 → 새 세션의 기록을 읽던 자리부터 잇는다(이전 대화가 두 벌 서지 않는다)
//   W48 W47 인데 새 세션의 박스 경로가 «그 컴퓨터 것»(409 node)만 답한다 → 중앙 기록으로 물러나되 읽던 자리 그대로(두 벌 서지 않는다)
//   W50 W47 인데 새 세션의 박스 경로가 거듭 «없다»(404)만 답한다 → 세 번 뒤 읽던 중앙 기록으로 돌아간다(읽던 자리 그대로)
//   W51 겉을 맞춰 줄 호출자가 «못 맞춘다»(onRekeyed 가 false)고 답한다 → 화면은 아무것도 바꾸지 않고 종전대로 옮겨 간다
//   W52 #6165 후속 — **말 없이** 되살린 판: 복원할 좌표가 없는 꺼진 박스의 [이어서 대화하기] → 서버가 같은 대화를 새 박스에서 이었다(mode=resume)
//        → 같은 화면이 그 박스를 이어받는다(옮겨 가지 않음 · 알림 없음 · 바닥 단추 줄 걷힘) · 하네스가 그린 순간 터미널로(기다릴 말이 없다)
//   W53 그 길인데 서버가 대화 없는 새 세션을 만들었다(mode=fallback) → 종전대로 옮겨 간다
//   W54 오래 못 닿는 세션의 대기 말풍선 [이어서 열기] → 새 id 로 떴다 → 같은 화면 · 알림 없음 · 그 말풍선이 «전달 대기» 로 남고 한 번만 보인다 · 터미널
//   W55 [이어서 열기] 인데 같은 id 로 다시 떴다 → 옮겨 가지 않는다(종전: «세션을 다시 띄웠어요» 알림 + 다시 그림)
//   W56 [이어서 열기] 인데 새 대화로 열렸다(fresh) → 종전대로 알림과 함께 옮겨 간다
//   W57 [이어서 열기] 인데 대화 고르기 화면으로 열렸다(picker — 사람이 다른 대화를 고를 수 있다) → 이어받지 않는다
//   G  겹친 읽기 가드(배선 — 소스 글로 본다): 오프셋·지켜보는 곳 둘 다 보고 버린 뒤 곧 다시 읽는다 · 압축 뒤 두 번째 읽기도 · 다시 여는 중엔
//       읽지 않는다. 런타임으로 재기 어려운 갈래(지켜보는 곳 갈아타기 · 통보 중 30초 주기)는 격리 검토가 따로 재 두었다.
//  순수 판정(«그렸나» · 기다릴 시간 · «숨었나» 의 액자 밖)은 노드 시험 term-first-paint.test.mjs 가 맡는다.
//
//  가짜는 «서버» 와 «하네스 출력» 뿐이다. 세션 화면은 실제 모듈(web/session-chat.ts)을, 액자는 실제 터미널 모듈
//   (web/standalone/terminal.ts — watchFirstPaint · frameHiddenNow)과 실제 xterm(public/vendor)을 같은 출처(http)로 싣는다.
//   file:// 로는 액자·셸의 출처가 갈려 postMessage 를 잴 수 없다(headless-chrome.mjs serve 머리말).
//  fail-first: `SRC_ROOT=<옛 트리>`(web/ · public/styles · public/vendor/xterm 이 있는 곳)로 옛 코드를 물린다.
//  크롬이 없는 면에서는 조용히 건너뛴다(종료코드 0).
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — 보낸 뒤 터미널 넘기기 런타임 검증 미실행"); process.exit(0); }

const CSS = ["01-base.css", "03-components.css", "36-chat.css", "38-chat-tui.css"].map((f) => path.join(ROOT, "public/styles", f)).filter(existsSync);
const XTERM = ["xterm.min.js", "xterm.min.css"].map((f) => path.join(ROOT, "public/vendor/xterm", f));
for (const f of XTERM) if (!existsSync(f)) { console.error(`FAIL  vendored xterm 없음: ${f}`); process.exit(1); }
const sc = buildSync({
  stdin: { contents: "export { mountSessionChat } from './web/session-chat.ts'; export { setViewers, forgetHeard } from './web/v2/presence.ts';", resolveDir: ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "SC", write: false, platform: "browser", target: "es2020", logLevel: "silent",
}).outputFiles[0].text;
const tm = buildSync({
  entryPoints: [path.join(ROOT, "web/standalone/terminal.ts")], bundle: true, format: "iife", globalName: "TM", write: false,
  platform: "browser", target: "es2020", define: { TERMJS_BUILD: JSON.stringify("test") }, logLevel: "silent",
}).outputFiles[0].text;

//  가짜 터미널 페이지 — 실제 모듈의 두 함수를 terminal.ts boot() 가 거는 자리 그대로 건다(나머지 boot 는 소켓·서버가 필요해 뺀다).
//   주소: frame.html?session=<id>&embed=1 [&ink=<ms> 그 뒤 하네스가 그린다] [&spin=1 그린 뒤 쉬지 않고 다시 그림]
//         [&blank=1 공백만 계속] [&gone=<ms> 그 뒤 «박스 없음»] [&end=<ms> 그 뒤 «끝났다»(status end)] [&err=<ms> 그 뒤 연결 오류(status err)]
//   test-* 메시지는 이 시험이 재는 관측(때 · 크기 · 초점)이다 — 세션 화면은 모르는 종류라 버린다.
const FRAME = `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="xterm.min.css">
<style>html,body{margin:0;height:100%;overflow:hidden}#h{position:absolute;inset:0}</style><div id="h"></div>
<script src="xterm.min.js"></script><script src="tm.js"></script>
<script>
(function () {
  var q = new URLSearchParams(location.search);
  var id = q.get('session');
  var say = function (o) { try { parent.postMessage(Object.assign({ id: id }, o), location.origin); } catch (_) {} };
  var term = new Terminal({ cols: 80, rows: 24, fontSize: 13 });
  term.open(document.getElementById('h'));
  TM.__injectRefsForTest({ term: term });
  if (TM.watchFirstPaint) TM.watchFirstPaint();                       // boot() 가 term.onData 다음에 거는 자리
  var hidden = TM.frameHiddenNow ? TM.frameHiddenNow() : false;        // onopen 의 초점 가드 — 옛 판엔 없다(늘 초점)
  if (!hidden) term.focus();
  say({ type: 'test-boot', hidden: hidden, w: innerWidth, h: innerHeight, at: Date.now() });
  say({ type: 'lively-term-status', text: '연결됨', cls: 'ok', paneShell: false });
  window.addEventListener('message', function (ev) {                  // 종전 setupEmbedBridge 의 'focus' 명령과 같은 동작
    if (ev.source !== parent) return;
    var m = ev.data;
    if (m && m.type === 'lively-term' && m.cmd === 'focus') { term.focus(); say({ type: 'test-focused', at: Date.now() }); }
  });
  term.write('\\x1b[2J\\x1b[H');                                       // 하네스가 뜨기 전의 빈 pane
  if (q.get('blank')) setInterval(function () { term.write('\\x1b[H   \\r\\n  \\x1b[K'); }, 200);
  var ink = Number(q.get('ink') || -1);
  if (ink >= 0) setTimeout(function () {
    say({ type: 'test-ink', at: Date.now() });
    term.write('\\x1b[?1049h\\x1b[H\\u256d\\u2500\\u2500\\u2500\\u256e\\r\\n\\u2502 Welcome to Claude Code \\u2502\\r\\n\\u2570\\u2500\\u2500\\u2500\\u256f\\r\\n> ');
    if (q.get('spin')) { var i = 0; setInterval(function () { term.write('\\x1b[6;1H' + '|/-\\\\'.charAt(i++ % 4)); }, 100); }
  }, ink);
  var end = Number(q.get('end') || -1);
  if (end >= 0) setTimeout(function () { say({ type: 'lively-term-status', text: '세션 종료됨', cls: 'end' }); }, end);
  var err = Number(q.get('err') || -1);
  if (err >= 0) setTimeout(function () { say({ type: 'lively-term-status', text: '연결 끊김 — 재연결 중…', cls: 'err' }); }, err);
  var gone = Number(q.get('gone') || -1);
  if (gone >= 0) setTimeout(function () { parent.postMessage({ type: 'lively-term-gone', id: id, restorable: true, canRestore: true }, location.origin); }, gone);
})();
</script>`;

async function PAGE_MAIN() {
  const R = {};
  const pageErrors = [];
  window.addEventListener("error", (e) => pageErrors.push(String(e.message || e)));
  window.addEventListener("unhandledrejection", (e) => pageErrors.push("rej: " + String(e.reason && e.reason.message || e.reason)));
  const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
  const until = async (fn, max) => { for (let t = 0; t < max && !fn(); t += 25) await sleep(25); };
  const J = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { "content-type": "application/json" } });
  //  W20 의 기록 — 이미 오간 말이 있는 세션(되살리기는 늘 이 모양이다). 그 밖의 세션은 빈 기록.
  const line = (o) => JSON.stringify(o) + "\n";
  const said = (role, text, ts) => role === "user"
    ? line({ type: "user", timestamp: ts, message: { role: "user", content: text } })
    : line({ type: "assistant", timestamp: ts, message: { role: "assistant", model: "claude-opus-4-1", content: [{ type: "text", text }] } });
  const TRANSCRIPTS = {
    "box-w20": said("user", "이전에 물어본 말", "2026-10-16T01:00:00Z") + said("assistant", "이전 답", "2026-10-16T01:00:05Z"),
    "box-w20b": said("user", "이전에 물어본 말", "2026-10-16T01:00:00Z") + said("assistant", "이전 답", "2026-10-16T01:00:05Z")
      + said("user", "되살리며 보낸 말 W20", "2026-10-16T01:01:00Z"),
  };
  TRANSCRIPTS["box-w22"] = TRANSCRIPTS["box-w20"];
  TRANSCRIPTS["box-w25"] = TRANSCRIPTS["box-w20"] + said("user", "되살리며 보낸 말 W25", "2026-10-16T01:01:00Z");
  //  보낸 말이 «들어갔다» — 서버(아웃박스)가 하네스 입력창에 넣고 Enter 를 친 뒤 그 말이 대화 기록에 나타나는 때. 장면마다 건다.
  const ECHO = {};
  const echoAt = (id, ms, text) => { ECHO[id] = { at: Date.now() + ms, text }; };
  const SLOW = { "box-w25": 1500, "box-w26": 500, "box-w30": 1500 };  // W25 — 기록 읽기가 느리다(그사이 하네스가 그린다) · W26 — 읽기마다 0.5초
                                                                       //  · W30 — 읽기마다 1.5초(넘김이 다음 읽기 끝의 재확인이 아니라 알림 자체에서 나오는지 가른다)
  const NOTYET = {};                                                   // W27 — 그 때까지 기록 파일이 없다(404)
  //  세션 상태 통로(/events) — 이 장면들만 진짜 스트림으로 연다(나머지는 종전처럼 404). pushEv 로 서버 알림을 흘린다.
  const EV = {}, EV_ON = new Set(["box-w30", "box-w31", "box-w32"]);
  const pushEv = (sid, o) => { const c = EV[sid]; if (c) c.enqueue(new TextEncoder().encode("data: " + JSON.stringify(o) + "\n\n")); };
  const FETCHES = [];
  //  #6165 W44~W49 — 복원이 **새 세션 id** 를 만든다(그 컴퓨터의 세션 · 강제 복원). 응답 모양은 서버(routes.ts 복원)와 같다.
  const RESTORE = {
    "box-w42b": { ok: true, resumed: "precise", session: { id: "box-w42bn", label: "세션", harness: "claude", chatMode: "tmux" } },
    "box-w44": { ok: true, resumed: "precise", session: { id: "box-w44n", label: "세션", harness: "claude", chatMode: "tmux", agentState: "idle" } },
    "box-w45": { ok: true, resumed: "fresh", session: { id: "box-w45n", label: "세션", harness: "claude", chatMode: "tmux" } },
    "box-w46": { ok: true, resumed: "precise", session: { id: "box-w46n", label: "세션", harness: "claude", chatMode: "tmux" } },
    "box-w47": { ok: true, resumed: "precise", session: { id: "box-w47n", label: "세션", harness: "claude", chatMode: "tmux", node: { id: "n-w47", name: "n-w47", online: true } } },
    "box-w48": { ok: true, resumed: "precise", session: { id: "box-w48n", label: "세션", harness: "claude", chatMode: "tmux", node: { id: "n-w48", name: "n-w48", online: true } } },
    "box-w49": { ok: true, already: true, id: "box-w49n", movedTo: "box-w49n" },
    "box-w50": { ok: true, resumed: "precise", session: { id: "box-w50n", label: "세션", harness: "claude", chatMode: "tmux", node: { id: "n-w50", name: "n-w50", online: true } } },
    "box-w54": { ok: true, resumed: "precise", session: { id: "box-w54n", label: "세션", harness: "claude", chatMode: "tmux" } },
    "box-w55": { ok: true, resumed: "precise", session: { id: "box-w55", label: "세션", harness: "claude", chatMode: "tmux" } },
    "box-w56": { ok: true, resumed: "fresh", session: { id: "box-w56n", label: "세션", harness: "claude", chatMode: "tmux" } },
    "box-w57": { ok: true, resumed: "picker", session: { id: "box-w57n", label: "세션", harness: "claude", chatMode: "tmux" } },
    "box-w51": { ok: true, resumed: "precise", session: { id: "box-w51n", label: "세션", harness: "claude", chatMode: "tmux" } },
  };
  const PRIOR = (n) => said("user", "이전에 물어본 말 " + n, "2026-12-11T09:00:00Z") + said("assistant", "이전 답 " + n, "2026-12-11T09:23:13Z");
  for (const n of ["w44", "w45", "w46", "w49", "w51", "w52", "w53", "w54", "w55", "w56", "w57"]) { TRANSCRIPTS["box-" + n] = PRIOR(n); TRANSCRIPTS["box-" + n + "n"] = PRIOR(n); }   // 같은 대화를 잇는 새 박스 — 같은 기록 파일
  const LOGS = { "u-w47": PRIOR("w47"), "u-w48": PRIOR("w48"), "u-w50": PRIOR("w50") };       // 꺼진 노드 세션의 중앙 기록(대화 id 별)
  TRANSCRIPTS["box-w47n"] = PRIOR("w47");                              // 새 세션은 그 컴퓨터에서 같은 대화 파일을 잇는다 — 중앙 기록과 바이트가 같다
  //  #6165 후속 — 기록으로 잇기(POST /api/ui/v6/sessions/<대화>/resume)의 응답 · 못 닿는 세션의 큐 행(오래 못 닿음 → [이어서 열기])
  const RESUME = {
    "u-w52": { mode: "resume", session: { id: "box-w52n", label: "세션", harness: "claude", chatMode: "tmux" }, node: { name: "맥미니" } },
    "u-w53": { mode: "fallback", session: { id: "box-w53n", label: "세션", harness: "claude", chatMode: "tmux" }, reason: "같은 프로젝트에 대화 없는 새 세션을 만들었어요." },
  };
  const RESUMED = [];
  const STALLED = (text) => ({ id: 9, seq: 1, text, status: "queued", kind: "prompt", attempts: 2, last_error: "unreachable",
    created_at: new Date(Date.now() - 10 * 60_000).toISOString(), updated_at: new Date().toISOString(), delivered_at: null, stalled_since: new Date(Date.now() - 6 * 60_000).toISOString() });
  const QUEUE = { "box-w54": "못 닿는 동안 보낸 말 W54", "box-w55": "못 닿는 동안 보낸 말 W55", "box-w56": "못 닿는 동안 보낸 말 W56", "box-w57": "못 닿는 동안 보낸 말 W57" };
  QUEUE["box-w54n"] = QUEUE["box-w54"];                                // 서버가 큐를 새 세션으로 넘겼다
  const RESTORED = {};                                                 // 세션별 «복원을 불렀다»
  const LOGF = [];                                                     // 중앙 기록 읽기마다 { conv, from, node }
  const NODE409 = {};                                                  // 박스 경로가 «그 컴퓨터 것»(409 node)이라고 답한 수
  const MISS404 = {};                                                  // 박스 경로가 «없다»(404)고 답한 수
  const OUTBOX = {};                                                   // 세션별 큐 묻기 횟수
  const PROMPTED = {};                                                 // 세션별 «말을 큐에 넣었다»
  let VIEW_EVS = 0;                                                    // #4996 보는 것이 바뀌었다는 알림(셸이 곧바로 도장을 찍는다)
  window.addEventListener("lively:session-view", () => { VIEW_EVS++; });                                                  // 기록 읽기마다 { sid, start, end } — W23 주기 · W26 겹침
  const PROMPTS = {};                                                  // 세션별 받은 말(순서대로)
  window.fetch = async (url, init) => {
    const u = new URL(String(url), location.href);
    if (/\/transcript$/.test(u.pathname)) {
      //  진짜 서버처럼 창(from · 크기)을 머리에 싣는다 — 안 실으면 화면의 폴링이 «파일이 줄었다(교체)» 로 읽고 처음부터 다시 그린다(낙관 턴이 사라진다).
      const sid = decodeURIComponent((/\/sessions\/([^/]+)\/transcript$/.exec(u.pathname) || [])[1] || "");
      if (sid === "box-w29") return J({ error: "node" }, 409);   // W29 — 멤버 PC 의 세션: 박스 경로는 409 node 인데 대화 uuid 를 모른다(중앙 기록 좌표도 없다)
      if (sid === "box-w24") return J({ error: "node", uuid: "u-w24", node: "n-w24" }, 409);   // W24 — 그 컴퓨터의 세션: 서버가 중앙 기록 좌표를 알려 준다
      if (sid === "box-w50n") { MISS404[sid] = (MISS404[sid] || 0) + 1; return J({ error: "이 노드 세션의 대화 id를 아직 모릅니다" }, 404); }   // W50 — 새 세션의 박스 경로가 거듭 «없다»
      if (sid === "box-w47" || sid === "box-w48" || sid === "box-w50") return J({ error: "대화 기록 파일을 찾지 못했습니다" }, 404);   // #6165 — 꺼진 노드 세션: 박스 경로로는 못 읽는다(중앙 기록으로)
      if (sid === "box-w48n") { NODE409[sid] = (NODE409[sid] || 0) + 1; return J({ error: "node", uuid: "u-w48", node: "n-w48" }, 409); }   // W48 — 새 세션도 «그 컴퓨터 것» 이라고만 답한다
      const fr = { sid, start: Date.now(), end: 0, from: u.searchParams.get("from"), tail: u.searchParams.get("tail") }; FETCHES.push(fr);
      if (SLOW[sid]) await sleep(SLOW[sid]);
      fr.end = Date.now();
      if (NOTYET[sid] && Date.now() < NOTYET[sid]) return J({ error: "아직 없음" }, 404);
      const e = ECHO[sid];
      const all = (TRANSCRIPTS[sid] || "") + (e && Date.now() >= e.at ? said("user", e.text, new Date(e.at).toISOString()) : "");
      const from = u.searchParams.has("from") ? Math.min(Number(u.searchParams.get("from")) || 0, all.length) : 0;
      return new Response(all.slice(from), { status: 200, headers: { "content-type": "text/plain",
        "X-Log-Bytes": String(all.length), "X-Log-From": String(from), "X-Log-To": String(all.length) } });
    }
    if (/\/events$/.test(u.pathname)) {
      const sid = decodeURIComponent((/\/sessions\/([^/]+)\/events$/.exec(u.pathname) || [])[1] || "");
      if (!EV_ON.has(sid)) return J({ error: "no" }, 404);
      return new Response(new ReadableStream({ start(c) { EV[sid] = c; } }), { status: 200, headers: { "content-type": "text/event-stream" } });
    }
    if (/\/log$/.test(u.pathname)) {                                  // W24 — 중앙 기록(턴이 끝나야 자란다 — 그사이엔 빈 채)
      //  #6165 W47 · W48 — 대화 id 별 중앙 기록(꺼진 노드 세션의 대화창이 읽는 곳). 그 밖은 종전처럼 빈 기록.
      const conv = decodeURIComponent((/\/sessions\/([^/]+)\/log$/.exec(u.pathname) || [])[1] || "");
      if (LOGS[conv] !== undefined) {
        const e = ECHO[conv];
        const all = LOGS[conv] + (e && Date.now() >= e.at ? said("user", e.text, new Date(e.at).toISOString()) : "");
        const from = u.searchParams.has("from") ? Math.min(Number(u.searchParams.get("from")) || 0, all.length) : 0;
        LOGF.push({ conv, from: u.searchParams.get("from"), node: u.searchParams.get("node") });
        return new Response(all.slice(from), { status: 200, headers: { "content-type": "text/plain",
          "X-Log-Bytes": String(all.length), "X-Log-From": String(from), "X-Log-To": String(all.length) } });
      }
      return new Response("", { status: 200, headers: { "content-type": "text/plain", "X-Log-Bytes": "0", "X-Log-From": "0", "X-Log-To": "0" } });
    }
    if (/\/resume$/.test(u.pathname)) {                               // #6165 후속 — 기록으로 잇기(W52 · W53)
      const conv = decodeURIComponent((/\/sessions\/([^/]+)\/resume$/.exec(u.pathname) || [])[1] || "");
      RESUMED.push(conv);
      await sleep(700);
      return RESUME[conv] ? J(RESUME[conv]) : J({ error: "no" }, 404);
    }
    if (/\/outbox$/.test(u.pathname)) {                               // W21 — 그 자리에서 되살린 화면도 큐를 묻나(#4996 리뷰)
      const sid = decodeURIComponent((/\/sessions\/([^/]+)\/outbox$/.exec(u.pathname) || [])[1] || "");
      OUTBOX[sid] = (OUTBOX[sid] || 0) + 1;
      //  W21 — 진짜 서버처럼 들어가기 전까지는 그 말의 큐 행(대기)이 있다. 들어가면(에코) 행이 빠진다.
      const e = ECHO[sid];
      if (sid === "box-w21" && PROMPTED[sid] && !(e && Date.now() >= e.at)) return J({ items: [{ id: 7, text: "되살리며 보낸 말 W21", status: "queued" }] });
      if (sid === "box-w44n" && PROMPTED[sid] && !(e && Date.now() >= e.at)) return J({ items: [{ id: 7, text: "되살리며 보낸 말 W44", status: "queued" }] });   // #6165 — 새 세션의 큐
      //  W54~W56 — 오래 못 닿는 세션의 큐 행. 복원 전엔 «못 닿음», 복원 뒤(그 말이 들어가기 전)엔 평범한 대기.
      if (QUEUE[sid] && !(e && Date.now() >= e.at)) {
        const revived = RESTORED[sid] || RESTORED[sid.replace(/n$/, "")];
        return J({ items: [revived ? { ...STALLED(QUEUE[sid]), last_error: null, stalled_since: null } : STALLED(QUEUE[sid])] });
      }
      return J({ items: [] });
    }
    if (/\/restore$/.test(u.pathname)) {                              // W21 — 느린 복원(같은 id 로 다시 띄웠다)
      const sid = decodeURIComponent((/\/sessions\/([^/]+)\/restore$/.exec(u.pathname) || [])[1] || "");
      await sleep(900);
      if (sid === "box-w42c") return J({ error: "그 컴퓨터가 꺼져 있어요" }, 409);   // W42c — 되살리기 실패
      RESTORED[sid] = true;
      if (RESTORE[sid]) return J(RESTORE[sid]);                        // #6165 — 서버가 새 id 를 만든 복원(W44~W49)
      return J({ session: { id: sid } });
    }
    if (/\/prompt$/.test(u.pathname)) {                               // 큐에 넣었다 — 그 뒤부터 큐 행이 선다(W21)
      const psid = decodeURIComponent((/\/sessions\/([^/]+)\/prompt$/.exec(u.pathname) || [])[1] || "");
      PROMPTED[psid] = true;
      (PROMPTS[psid] ||= []).push(JSON.parse((init && init.body) || "{}").text);
      return J({ outbox_id: 7 });
    }
    return J({ error: "no" }, 404);
  };
  localStorage.setItem("lively_ui_token", "t");
  const SC = (new Function(document.getElementById("src").textContent + "\n;return SC;"))();
  //  액자가 보낸 시험 관측(때 · 크기 · 초점).
  const fx = {};
  window.addEventListener("message", (ev) => {
    const m = ev.data;
    if (!m || typeof m.type !== "string" || !m.type.startsWith("test-")) return;
    (fx[m.id] ||= {})[m.type] = m;
  });
  const row = (id, alive) => ({ id, label: "세션", live: true, alive, node: null, owned: true, stateKey: alive ? "idle" : "restorable", stateLabel: alive ? "대기" : "중단됨",
    projectId: null, projectName: "", raw: alive ? { harness: "claude", chatMode: "tmux", agentState: "idle" } : { harness: "claude", chatMode: "tmux", restorable: true } });
  const mount = (id, frameQ, opts, alive = true, rawExtra = null, hidden = false, topExtra = null) => {
    const box = document.createElement("div");
    box.style.cssText = "position:fixed;left:0;top:0;width:1000px;height:700px;flex-direction:column;background:#fff;display:" + (hidden ? "none" : "flex");
    document.body.append(box);
    const t0 = Date.now();
    const r0 = row(id, alive);
    if (rawExtra) Object.assign(r0.raw, rawExtra);
    if (topExtra) Object.assign(r0, topExtra);
    const h = SC.mountSessionChat(box, r0, Object.assign({
      terminalSrc: (t) => (t.live && t.alive ? `frame.html?session=${encodeURIComponent(t.id)}&embed=1&${frameQ}` : null),
      onResumed: () => {},
    }, opts || {}));
    const wrap = box.querySelector(".sc-wrap");
    const chat = box.querySelector(".sc-chat");
    const th = box.querySelector(".sc-term");
    //  넘긴 때 — 터미널 모드가 처음 선 때(25ms 간격으로 본다)
    let termAt = 0;
    const iv = setInterval(() => { if (!termAt && wrap.classList.contains("sc-mode-term")) termAt = Date.now(); }, 25);
    const snap = () => {
      const fr = th.querySelector("iframe");
      const a = document.activeElement;
      return {
        term: wrap.classList.contains("sc-mode-term"), warm: wrap.classList.contains("sc-term-warm"),
        chatShown: !chat.hidden, termHidden: th.hidden, inert: th.hasAttribute("inert"), vis: getComputedStyle(th).visibility,
        inlineBox: !!(th.style.top || th.style.height), frame: !!fr,
        chip: (() => { const c = box.querySelector(".sc-termstat"); return c && !c.hidden ? c.textContent : null; })(),
        focus: a && fr && a === fr ? "frame" : a && a.classList && a.classList.contains("livc-input") ? "input" : a ? a.tagName.toLowerCase() : "",
      };
    };
    const geo = () => { const c = chat.getBoundingClientRect(), t = th.getBoundingClientRect(); return { chat: [Math.round(c.top), Math.round(c.height), Math.round(c.width)], term: [Math.round(t.top), Math.round(t.height), Math.round(t.width)] }; };
    return {
      box, h, snap, geo, t0, termAt: () => (termAt ? termAt - t0 : 0), fx: () => fx[id] || {},
      input: () => box.querySelector("textarea.livc-input"),
      done: () => { clearInterval(iv); try { h.destroy(); } catch (_) { /* 이미 */ } box.remove(); },
      //  대화창 안에서 그 글이 몇 번 보이나(글 마디 단위) · 대기 줄 글
      count: (text) => chat.innerText.split(text).length - 1,   // tui 모양은 글을 여러 마디로 쪼개 그린다 — 보이는 글(innerText)로 센다
      qstate: () => [...chat.querySelectorAll(".dt-qstate")].map((e) => e.textContent).join(" | "),
    };
  };
  try {
    // W1 — 말을 보내 연 화면 · 0.8초 뒤 그린다
    {
      echoAt("box-w1", 300, "첫 지시 — 하네스 띄워서 이걸 해 줘");     // 말이 먼저 들어간 판 — 넘기는 때는 그린 때(머리말)
      const v = mount("box-w1", "ink=800", { firstPrompt: "첫 지시 — 하네스 띄워서 이걸 해 줘" });
      await sleep(450);
      await until(() => v.fx()["test-boot"], 2000);                     // 첫 액자는 xterm 을 처음 읽느라 늦게 설 수 있다 — 그린 때(ink)는 선 때부터 센다
      R.w1 = { before: v.snap(), geo: v.geo(), boot: v.fx()["test-boot"] || null };
      await sleep(1600);
      R.w1.after = v.snap();
      R.w1.termAt = v.termAt();
      const ink = v.fx()["test-ink"];
      R.w1.inkAt = ink ? ink.at - v.t0 : null;
      R.w1.focused = !!v.fx()["test-focused"];
      v.done();
    }
    // W2 — 그냥 연 화면
    {
      const v = mount("box-w2", "ink=800", {});
      await sleep(200);
      R.w2 = { at200: v.snap() };
      v.done();
    }
    // W3 — 끝내 안 그린다(공백만)
    {
      const v = mount("box-w3", "blank=1", { firstPrompt: "첫 지시" });
      await sleep(5000);
      R.w3 = { at5s: v.snap() };
      await sleep(15000);
      R.w3.at20s = v.snap();
      await sleep(6000);
      R.w3.at26s = v.snap();
      R.w3.termAt = v.termAt();
      v.done();
    }
    // W4 — 숨겨 붙이는 중 사람이 [⋯ ▸ 보기 ▸ 터미널로]
    {
      const v = mount("box-w4", "ink=1500", { firstPrompt: "첫 지시" });
      await sleep(400);
      const more = document.querySelector('button[aria-label="더 보기"]');
      if (more) more.click();
      await sleep(150);
      const go = [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "터미널로");
      R.w4 = { menu: !!more, btn: !!go };
      if (go) go.click();
      await sleep(150);
      R.w4.afterPick = v.snap();
      R.w4.focused = !!v.fx()["test-focused"];
      await sleep(2200);
      R.w4.afterInk = v.snap();
      R.w4.ink = !!v.fx()["test-ink"];
      v.done();
    }
    // W5 — 입력칸에 쓰는 중
    {
      echoAt("box-w5", 300, "첫 지시");
      const v = mount("box-w5", "ink=900", { firstPrompt: "첫 지시" });
      await sleep(300);
      const inp = v.input();
      inp.focus(); inp.value = "추가로 이것도"; inp.dispatchEvent(new Event("input"));
      await sleep(1700);
      R.w5 = { after: v.snap(), value: inp.value, ink: !!v.fx()["test-ink"] };
      v.h.update(row("box-w5", true));                                   // 다음 목록 갱신(20초 주기)
      await sleep(200);
      R.w5.afterUpdate = v.snap();
      v.done();
    }
    // W6 — 숨겨 붙이는 중 «박스 없음»
    {
      const v = mount("box-w6", "gone=500&ink=900", { firstPrompt: "첫 지시" });
      await sleep(1800);
      R.w6 = { after: v.snap(), termAt: v.termAt() };
      v.done();
    }
    // W7 — 목록 갱신이 «살아 있다» 를 다시 줘도
    {
      echoAt("box-w7", 300, "첫 지시");
      const v = mount("box-w7", "ink=1200", { firstPrompt: "첫 지시" });
      await sleep(300);
      v.h.update(row("box-w7", true));
      await sleep(200);
      R.w7 = { afterUpdate: v.snap() };
      await sleep(1800);
      R.w7.after = v.snap();
      v.done();
    }
    // W8 — 그린 뒤 쉬지 않고 다시 그린다
    {
      echoAt("box-w8", 300, "첫 지시");
      const v = mount("box-w8", "ink=500&spin=1", { firstPrompt: "첫 지시" });
      await sleep(3500);
      const ink = v.fx()["test-ink"];
      R.w8 = { after: v.snap(), termAt: v.termAt(), inkAt: ink ? ink.at - v.t0 : null };
      v.done();
    }
    // W9 — 말을 보내 열었는데 터미널이 없다(멈춘 행)
    {
      const v = mount("box-w9", "ink=300", { firstPrompt: "첫 지시" }, false);
      await sleep(900);
      R.w9 = { after: v.snap(), termAt: v.termAt() };
      v.done();
    }
    // W10 — 열 때 행이 늦었다(터미널 없음) → 갱신으로 생긴다
    {
      const v = mount("box-w10", "ink=600", { firstPrompt: "첫 지시" }, false);
      await sleep(300);
      R.w10 = { atOpen: v.snap() };
      v.h.update(row("box-w10", true));
      await sleep(300);
      R.w10.afterUpdate = v.snap();
      await sleep(2200);
      R.w10.after = v.snap();
      const ink = v.fx()["test-ink"];
      R.w10.inkAt = ink ? ink.at - v.t0 : null;
      R.w10.termAt = v.termAt();
      v.done();
    }
    // W11 — 대화가 본자리인 화면
    {
      const v = mount("box-w11", "ink=300", { firstPrompt: "첫 지시", chatHome: true });
      await sleep(1200);
      R.w11 = { after: v.snap(), termAt: v.termAt() };
      v.done();
    }
    // W12 — 못 간 글을 들고 온 화면
    {
      const v = mount("box-w12", "ink=300", { firstPrompt: "첫 지시", draft: "못 간 글" });
      await sleep(1200);
      R.w12 = { after: v.snap(), termAt: v.termAt(), value: v.input() ? v.input().value : null };
      v.done();
    }
    // W13 — 관측 못 한 행
    {
      const v = mount("box-w13", "ink=300", { firstPrompt: "첫 지시" }, true, { observed: false });
      await sleep(1200);
      R.w13 = { after: v.snap(), termAt: v.termAt() };
      v.done();
    }
    // W14 — 숨겨 붙이는 중 부서진다
    {
      const v = mount("box-w14", "ink=2000", { firstPrompt: "첫 지시" });
      await sleep(400);
      R.w14 = { before: v.snap() };
      const errs0 = pageErrors.length;
      const wrapEl = v.box.querySelector(".sc-wrap");
      v.done();
      R.w14.warmAfterDestroy = wrapEl.classList.contains("sc-term-warm");   // 부서질 때 곧바로 걷혔나(상한 타이머를 남기지 않았나)
      await sleep(2000);
      R.w14.newErrors = pageErrors.slice(errs0);
    }
    // W15 — 숨은 탭에서 열렸다가 보인다(가짜 RO — 머리말 ⚠)
    {
      const RealRO = window.ResizeObserver;
      const fakes = [];
      window.ResizeObserver = class { constructor(cb) { this.cb = cb; this.els = []; this.dead = false; fakes.push(this); } observe(el) { this.els.push(el); } unobserve() {} disconnect() { this.dead = true; } };
      try {
        echoAt("box-w15", 300, "첫 지시");
        const v = mount("box-w15", "ink=1500", { firstPrompt: "첫 지시" }, true, null, true);
        await sleep(400);
        R.w15 = { hiddenSnap: v.snap(), hiddenGeo: v.geo() };
        v.box.style.display = "flex";
        const chatEl = v.box.querySelector(".sc-chat");
        R.w15.watchesChat = fakes.some((f) => !f.dead && f.els.includes(chatEl));
        for (const f of fakes) if (!f.dead) f.cb([]);               // 탭이 보이는 순간 진짜 브라우저가 부르는 자리
        await sleep(100);
        R.w15.shownSnap = v.snap(); R.w15.geo = v.geo();
        await sleep(2500);
        R.w15.after = v.snap();
        const mine = fakes.filter((f) => f.els.includes(chatEl));      // 대화창 칸을 지켜보는 것(숨겨 붙이기의 것) — 다른 부품의 RO 는 제 몫이다
        R.w15.watchers = mine.length;
        R.w15.disconnected = mine.length > 0 && mine.every((f) => f.dead);
        v.done();
      } finally { window.ResizeObserver = RealRO; }
    }
    // W16 — 숨겨 붙이는 중 «끝났다»
    {
      const v = mount("box-w16", "end=500", { firstPrompt: "첫 지시" });
      await sleep(2200);
      const boot = v.fx()["test-boot"];
      R.w16 = { after: v.snap(), termAt: v.termAt(), endAt: boot ? boot.at - v.t0 + 500 : null };
      v.done();
    }
    // W17 — 이 화면 밖에 초점
    {
      const outside = document.createElement("input");
      outside.id = "outside-input"; outside.style.cssText = "position:fixed;right:0;bottom:0;width:120px";
      document.body.append(outside);
      echoAt("box-w17", 300, "첫 지시");
      const v = mount("box-w17", "ink=900", { firstPrompt: "첫 지시" });
      await sleep(300);
      outside.focus();
      await sleep(1800);
      R.w17 = { after: v.snap(), focusedFrame: !!v.fx()["test-focused"], active: document.activeElement === outside ? "outside" : (document.activeElement ? document.activeElement.tagName : "") };
      v.done(); outside.remove();
    }
    // W18 — 숨겨 붙이는 중 연결 오류
    {
      const v = mount("box-w18", "err=500", { firstPrompt: "첫 지시" });
      await sleep(2200);
      R.w18 = { after: v.snap() };
      v.done();
    }
    // W19 — 숨겨 붙이는 중 «대화가 본자리» 를 뒤늦게 안다
    {
      const v = mount("box-w19", "ink=900", { firstPrompt: "첫 지시" });
      await sleep(300);
      const r19 = row("box-w19", true); r19.raw.runtimeMode = "chat";
      v.h.update(r19);
      await sleep(200);
      R.w19 = { afterUpdate: v.snap() };
      await sleep(1600);
      R.w19.after = v.snap(); R.w19.ink = !!v.fx()["test-ink"]; R.w19.termAt = v.termAt();
      v.done();
    }
    // W20 — 되살린 화면 · 매니지드 행 · 이미 있는 기록
    {
      const v = mount("box-w20", "ink=1500", { firstPrompt: "되살리며 보낸 말 W20" }, true, null, false, { node: "sesshost-test" });
      await sleep(800);
      R.w20 = { during: v.snap(), n: v.count("되살리며 보낸 말 W20"), prev: v.count("이전에 물어본 말"), qstate: v.qstate() };
      v.done();
    }
    // W20b — 기록의 마지막 사람 말이 이미 그 말
    {
      const v = mount("box-w20b", "ink=1500", { firstPrompt: "되살리며 보낸 말 W20" }, true, null, false, { node: "sesshost-test" });
      await sleep(800);
      R.w20b = { during: v.snap(), n: v.count("되살리며 보낸 말 W20"), qstate: v.qstate() };
      v.done();
    }
    // W21 — 말로 되살리는 중 목록이 «살아 있다» 를 먼저 실어 온다 · #4996 같은 id 로 되살아나면 그 화면이 그대로 이어 간다
    {
      let routed = null;
      const v = mount("box-w21", "ink=300", { onResumed: (id) => { routed = id; } }, false);
      await sleep(400);
      const inp = v.input();
      const wrap0 = v.box.querySelector(".sc-wrap");
      R.w21 = { before: v.snap(), hasInput: !!inp, revivedBefore: v.h.revivedHere() };
      inp.value = "되살리며 보낸 말 W21"; inp.dispatchEvent(new Event("input"));
      const form = inp.closest("form");
      if (form && form.requestSubmit) form.requestSubmit(); else inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      echoAt("box-w21", 2600, "되살리며 보낸 말 W21");                  // 하네스가 뜬 뒤 그 말이 기록에 들어간다
      await sleep(300);
      v.h.update(row("box-w21", true));                                 // 복원 응답보다 먼저 온 목록 갱신
      await sleep(200);
      R.w21.duringRevive = v.snap();
      const ob0 = OUTBOX["box-w21"] || 0;
      await sleep(900);                                                 // 복원 응답(0.9초) 뒤 — 같은 화면이 «전달 대기» 로 숨겨 붙인다
      R.w21.afterRestore = v.snap();
      R.w21.outboxAsked = (OUTBOX["box-w21"] || 0) - ob0;
      R.w21.qstate = v.qstate();
      v.h.update(row("box-w21", false));                                // #4996 — 되살리기 전 사실(«중단됨») 을 실은 늦은 목록 갱신
      await sleep(200);
      R.w21.afterStale = v.snap();
      R.w21.revivedAfter = v.h.revivedHere();                           // #4996 — 셸의 열람 도장이 목록 대신 이 값을 본다
      await sleep(2600);
      R.w21.routed = routed;
      R.w21.sameWrap = v.box.querySelector(".sc-wrap") === wrap0 && wrap0.isConnected;
      R.w21.after = v.snap();
      R.w21.n = v.count("되살리며 보낸 말 W21");
      R.w21.toasts = document.getElementById("toasts").textContent;
      v.done();
    }
    // W44~W49 — #6165 꺼진 세션에 말을 보내 되살렸는데 서버가 새 세션 id 를 만들었다
    {
      const send = (v, text) => {
        const inp = v.input();
        inp.value = text; inp.dispatchEvent(new Event("input"));
        const form = inp.closest("form");
        if (form && form.requestSubmit) form.requestSubmit(); else inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      };
      const frameSrc = (v) => { const f = v.box.querySelector(".sc-term iframe"); return f ? String(f.getAttribute("src") || "") : ""; };
      const toastsNow = () => document.getElementById("toasts").textContent;
      //  한 장면 — 꺼진 세션을 열고 · 말을 보내고 · 복원 응답(0.9초) 뒤와 그 말이 들어간 뒤를 잰다.
      const scene = async (n, o = {}) => {
        const sid = "box-" + n, nid = sid + "n", text = "되살리며 보낸 말 " + n.toUpperCase();
        let routed = null; const rekeyed = [];
        const opts = { onResumed: (id) => { routed = id; } };
        if (!o.noRekey) opts.onRekeyed = (a, b, row) => { rekeyed.push([a, b, !!(row && row.id === b)]); if (o.refuse) return false; };
        const v = mount(sid, "ink=300", opts, false, o.raw || null, false, o.top || null);
        await sleep(500);
        const wrap0 = v.box.querySelector(".sc-wrap");
        document.getElementById("toasts").replaceChildren(); const toast0 = 0;   // 앞 장면의 알림은 비우고 잰다(사라지는 알림 길이로 자르면 글이 잘린다)
        const r = { before: v.snap(), idBefore: v.h.id, priorBefore: v.count("이전 답 " + n), hasInput: !!v.input() };
        send(v, text);
        echoAt(o.echoKey || nid, 2200, text);                           // 새 세션의 하네스가 뜬 뒤 그 말이 기록에 들어간다
        await sleep(1300);                                              // 복원 응답(0.9초) 뒤
        r.afterRestore = v.snap(); r.idAfter = v.h.id; r.frameSrc = frameSrc(v); r.qstate = v.qstate();
        r.sameWrapMid = v.box.querySelector(".sc-wrap") === wrap0 && wrap0.isConnected;
        if (o.lateRow) { v.h.update(Object.assign(row(nid, true), o.top || {})); await sleep(150); r.afterRow = v.snap(); }
        await sleep(2600);
        r.after = v.snap(); r.routed = routed; r.rekeyed = rekeyed;
        if (o.more) await sleep(o.more);                                // W48 — 중앙 기록의 다음 읽기(턴 단위 주기)까지 기다린다
        r.sameWrap = v.box.querySelector(".sc-wrap") === wrap0 && wrap0.isConnected;
        r.prior = v.count("이전 답 " + n); r.priorAsk = v.count("이전에 물어본 말 " + n); r.said = v.count(text);
        r.toasts = toastsNow().slice(toast0);
        r.promptedNew = !!PROMPTED[nid]; r.promptedOld = !!PROMPTED[sid];
        r.newReads = FETCHES.filter((f) => f.sid === nid).map((f) => f.from);
        r.oldReadsAfter = FETCHES.filter((f) => f.sid === sid && f.start > v.t0 + 1900).length;   // 이어받은 뒤에도 옛 세션 기록을 읽나
        r.logReads = LOGF.filter((f) => f.conv === "u-" + n).map((f) => f.from);
        r.node409 = NODE409[nid] || 0; r.miss404 = MISS404[nid] || 0;
        r.headSid = (v.box.querySelector(".sc-head") || { dataset: {} }).dataset.sid;
        r.priorLen = PRIOR(n).length;
        v.done();
        return r;
      };
      R.w44 = await scene("w44", { lateRow: true });
      R.w45 = await scene("w45");
      R.w46 = await scene("w46", { noRekey: true });
      R.w47 = await scene("w47", { raw: { claudeSessionId: "u-w47" }, top: { node: "n-w47" } });
      R.w48 = await scene("w48", { raw: { claudeSessionId: "u-w48" }, top: { node: "n-w48" }, echoKey: "u-w48", more: 9000 });
      R.w49 = await scene("w49");
      R.w50 = await scene("w50", { raw: { claudeSessionId: "u-w50" }, top: { node: "n-w50" }, echoKey: "u-w50", more: 9000 });
      R.w51 = await scene("w51", { refuse: true });

      //  ── 말 없이 되살린 판(#6165 후속) ──
      //  W52 · W53 — 복원할 좌표가 없는 꺼진 박스(restorable 아님): 바닥의 [이어서 대화하기] 가 기록으로 잇는다.
      const resumeScene = async (n) => {
        const sid = "box-" + n, nid = sid + "n";
        let routed = null; const rekeyed = [];
        const v = mount(sid, "ink=600", { onResumed: (id) => { routed = id; }, onRekeyed: (a, b, row) => { rekeyed.push([a, b, !!(row && row.id === b)]); } },
          false, { restorable: false, claudeSessionId: "u-" + n });
        await sleep(500);
        const wrap0 = v.box.querySelector(".sc-wrap");
        document.getElementById("toasts").replaceChildren(); const toast0 = 0;   // 앞 장면의 알림은 비우고 잰다(사라지는 알림 길이로 자르면 글이 잘린다)
        const btn = [...v.box.querySelectorAll("button")].find((b) => b.textContent.trim() === "이어서 대화하기");
        const r = { before: v.snap(), hasBtn: !!btn, barBefore: !!v.box.querySelector(".sc-bar"), priorBefore: v.count("이전 답 " + n) };
        if (btn) btn.click();
        await sleep(1000);                                              // 응답(0.7초) 뒤 · 하네스가 그리기(0.6초) 전
        r.afterResume = v.snap(); r.frameSrc = frameSrc(v); r.idAfter = v.h.id; r.barAfter = !!v.box.querySelector(".sc-bar");
        r.inputShown = !!v.input() && v.input().offsetParent !== null;
        await sleep(1800);
        r.after = v.snap(); r.termAt = v.termAt(); r.routed = routed; r.rekeyed = rekeyed;
        r.sameWrap = v.box.querySelector(".sc-wrap") === wrap0 && wrap0.isConnected;
        r.prior = v.count("이전 답 " + n); r.toasts = toastsNow().slice(toast0);
        r.resumed = RESUMED.filter((c) => c === "u-" + n).length;
        v.done();
        return r;
      };
      R.w52 = await resumeScene("w52");
      R.w53 = await resumeScene("w53");
      //  W54~W56 — 살아 있다고 알려진 세션인데 오래 못 닿아 대기 말풍선에 [이어서 열기] 가 섰다.
      const stalledScene = async (n) => {
        const sid = "box-" + n, nid = RESTORE[sid].session.id, text = QUEUE[sid];
        let routed = null; const rekeyed = [];
        const v = mount(sid, "ink=400", { onResumed: (id) => { routed = id; }, onRekeyed: (a, b, row) => { rekeyed.push([a, b, !!(row && row.id === b)]); } }, true);
        await sleep(900);
        const wrap0 = v.box.querySelector(".sc-wrap");
        document.getElementById("toasts").replaceChildren(); const toast0 = 0;   // 앞 장면의 알림은 비우고 잰다(사라지는 알림 길이로 자르면 글이 잘린다)
        const btn = [...v.box.querySelectorAll("button")].find((b) => b.textContent.trim() === "이어서 열기");
        const r = { hasBtn: !!btn, saidBefore: v.count(text), qBefore: v.qstate(), revivedBefore: v.h.revivedHere() };
        if (btn) btn.click();
        echoAt(nid, 2600, text);                                        // 되살아난 하네스가 뜬 뒤 그 말이 들어간다
        await sleep(1300);                                              // 복원 응답(0.9초) 뒤
        r.afterRestore = v.snap(); r.frameSrc = frameSrc(v); r.idAfter = v.h.id; r.qAfter = v.qstate(); r.saidAfter = v.count(text);
        r.revivedAfter = v.h.revivedHere();
        await sleep(2900);
        r.after = v.snap(); r.routed = routed; r.rekeyed = rekeyed;
        r.sameWrap = v.box.querySelector(".sc-wrap") === wrap0 && wrap0.isConnected;
        r.said = v.count(text); r.prior = v.count("이전 답 " + n); r.toasts = toastsNow().slice(toast0);
        v.done();
        return r;
      };
      R.w54 = await stalledScene("w54");
      R.w55 = await stalledScene("w55");
      R.w56 = await stalledScene("w56");
      R.w57 = await stalledScene("w57");
    }
    // W35~W39 — #4996 다른 사람이 터미널로 보고 있으면 대화창으로 연다 · 말을 보내면 터미널로
    {
      SC.setViewers("box-w35", [{ id: "jang", name: "장원준", term: true }]);   // 막 들은 얼굴 줄 — 장원준이 터미널로 보고 있다
      const v = mount("box-w35", "ink=300", { awaitViewers: true });
      await sleep(1500);
      R.w35 = { before: v.snap(), note: v.box.textContent.includes("장원준님이 이 세션을 터미널로 보고 있어요") };
      v.h.update(row("box-w35", true));                                  // 목록 갱신(20초 주기)이 비켜 선 화면을 터미널로 되돌리지 않는다
      await sleep(200);
      R.w35.beforeUpdate = v.snap();
      const inp = v.input();
      inp.value = "비켜 선 화면에서 보낸 말 W35"; inp.dispatchEvent(new Event("input"));
      const form = inp.closest("form");
      if (form && form.requestSubmit) form.requestSubmit(); else inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      echoAt("box-w35", 1200, "비켜 선 화면에서 보낸 말 W35");
      await sleep(400);
      R.w35.afterSend = v.snap();
      await sleep(2600);
      R.w35.after = v.snap(); R.w35.noteAfter = v.box.textContent.includes("터미널로 보고 있어요");
      v.h.update(row("box-w35", true));                                  // 그 뒤 목록 갱신 — 터미널 그대로
      await sleep(200);
      R.w35.afterUpdate = v.snap();
      v.done();
    }
    {
      SC.setViewers("box-w36", [{ id: "jang", name: "장원준", term: false }]);  // 대화창으로 보고 있다 — 창 크기 다툼이 없다
      const v = mount("box-w36", "ink=300", { awaitViewers: true });
      await sleep(300);
      R.w36 = { at300: v.snap() };
      v.done();
    }
    {
      const v = mount("box-w37", "ink=300", { awaitViewers: true });     // 얼굴 줄을 아직 못 들었다 — 첫 도장 응답을 기다린다
      await sleep(300);
      R.w37 = { waiting: v.snap() };
      SC.setViewers("box-w37", [{ id: "jang", name: "장원준", term: true }]);
      await sleep(100);
      R.w37.after = v.snap();
      v.done();
    }
    {
      const ev0 = VIEW_EVS;
      const v = mount("box-w38", "ink=300", { awaitViewers: true });     // 답이 끝내 안 온다 — 기다림(1.2초) 뒤 종전대로 터미널
      await sleep(600);
      R.w38 = { waiting: v.snap(), evWaiting: VIEW_EVS - ev0 };
      await sleep(1000);
      R.w38.after = v.snap(); R.w38.evAfter = VIEW_EVS - ev0; R.w38.viewMode = v.h.viewMode();
      v.done();
    }
    {
      SC.setViewers("box-w35b", [{ id: "jang", name: "장원준", term: true }]);   // 비켜 섰다가 쥐고 있던 사람이 나간다
      const v = mount("box-w35b", "ink=300", { awaitViewers: true });
      await sleep(300);
      R.w35b = { yielded: v.snap(), note: v.box.textContent.includes("터미널로 보고 있어요") };
      SC.setViewers("box-w35b", [{ id: "jang", name: "장원준", term: false }]);
      await sleep(300);
      R.w35b.after = v.snap(); R.w35b.noteAfter = v.box.textContent.includes("터미널로 보고 있어요");
      v.done();
    }
    {
      SC.setViewers("box-w39", [{ id: "jang", name: "장원준", term: true }]);
      const v = mount("box-w39", "ink=300", {});                        // 도장을 안 찍는 화면(awaitViewers 없음) — 종전 그대로
      await sleep(200);
      R.w39 = { at200: v.snap() };
      v.done();
    }
    // W40 — #4996 다시 켠 탭: 터미널로 보던 화면을 뒤에 두었다가 다시 켰는데 그새 다른 사람이 터미널을 쥐었다
    {
      SC.setViewers("box-w40", []);                                      // 처음엔 아무도 없다 — 곧바로 터미널
      const v = mount("box-w40", "ink=300", { awaitViewers: true });
      await sleep(300);
      R.w40 = { open: v.snap() };
      SC.setViewers("box-w40", [{ id: "jang", name: "장원준", term: true }]);   // 보는 중에 남이 터미널로 들어왔다 — 먼저 보던 쪽은 비켜 서지 않는다
      await sleep(150);
      R.w40.stay = v.snap();
      const ev0 = VIEW_EVS;
      SC.forgetHeard("box-w40");                                         // 셸이 떠날 때 하는 일(leaveViewed) — 떠난 뒤엔 밀어 주는 줄을 못 받는다
      v.h.reshown();                                                     // 셸이 이 탭을 다시 켰다(떠나 있던 사이 장원준이 쥐었다)
      R.w40.right = { s: v.snap(), view: v.h.viewMode(), evs: VIEW_EVS - ev0 };
      SC.setViewers("box-w40", [{ id: "jang", name: "장원준", term: true }]);   // 다시 켜며 찍은 도장의 응답
      await sleep(150);
      R.w40.after = v.snap(); R.w40.note = v.box.textContent.includes("장원준님이 이 세션을 터미널로 보고 있어요"); R.w40.viewAfter = v.h.viewMode();
      v.h.reshown();                                                     // 비켜 선 화면을 다시 켜도 그대로
      await sleep(100);
      R.w40.again = v.snap();
      v.done();
    }
    {
      SC.setViewers("box-w40b", []);
      const v = mount("box-w40b", "ink=300", { awaitViewers: true });
      await sleep(300);
      SC.forgetHeard("box-w40b");
      v.h.reshown();
      R.w40b = { right: v.snap(), view: v.h.viewMode() };
      SC.setViewers("box-w40b", []);                                     // 아무도 안 쥐었다 — 가린 액자를 다시 보인다
      await sleep(150);
      R.w40b.after = v.snap(); R.w40b.view2 = v.h.viewMode();
      v.done();
    }
    {
      SC.setViewers("box-w40c", []);
      const v = mount("box-w40c", "ink=300", { awaitViewers: true });
      await sleep(300);
      SC.forgetHeard("box-w40c");
      v.h.reshown();                                                     // 도장 응답이 끝내 안 온다 — 1.2초 뒤 종전대로 터미널
      await sleep(1400);
      R.w40c = { after: v.snap(), view: v.h.viewMode() };
      v.done();
    }
    {
      SC.setViewers("box-w40e", []);                                     // W40e — 다시 켜며 비켜 선 탭에서 말을 보낸다
      const v = mount("box-w40e", "ink=300", { awaitViewers: true });
      await sleep(1500);                                                 // 액자가 붙고 «그렸다» 까지 지나간 뒤
      SC.forgetHeard("box-w40e");
      v.h.reshown();
      SC.setViewers("box-w40e", [{ id: "jang", name: "장원준", term: true }]);
      await sleep(150);
      R.w40e = { yielded: v.snap() };
      const inp = v.input();
      inp.value = "다시 켜고 비켜 선 탭에서 보낸 말 W40e"; inp.dispatchEvent(new Event("input"));
      inp.closest("form").requestSubmit();
      echoAt("box-w40e", 1200, "다시 켜고 비켜 선 탭에서 보낸 말 W40e");
      await sleep(3000);
      R.w40e.after = v.snap(); R.w40e.view = v.h.viewMode();
      v.done();
    }
    {
      SC.setViewers("box-w40f", []);                                     // W40f — 떠나기 전에 들은 줄엔 장원준이 쥐고 있었다 · 돌아와 찍은 도장은 답이 없다
      const v = mount("box-w40f", "ink=300", { awaitViewers: true });
      await sleep(300);
      SC.setViewers("box-w40f", [{ id: "jang", name: "장원준", term: true }]);
      await sleep(100);
      SC.forgetHeard("box-w40f");
      v.h.reshown();
      await sleep(1400);
      R.w40f = { after: v.snap(), view: v.h.viewMode() };
      v.done();
    }
    {
      SC.setViewers("box-w40d", []);
      const v = mount("box-w40d", "ink=300", { awaitViewers: true });
      await sleep(300);
      SC.setViewers("box-w40d", [{ id: "jang", name: "장원준", term: true }]);   // 떠나지 않은 채(곁칸 등) 밀려 온 줄 — 막 들었다
      await sleep(100);
      v.h.reshown();
      R.w40d = { right: v.snap(), note: v.box.textContent.includes("장원준님이 이 세션을 터미널로 보고 있어요") };
      v.done();
    }
    // W22 — 되살린 화면(매니지드 행) · 먼저 그리고 말은 2.6초에 들어간다
    {
      const v = mount("box-w22", "ink=600", { firstPrompt: "되살리며 보낸 말 W22" }, true, null, false, { node: "sesshost-test" });
      echoAt("box-w22", 2600, "되살리며 보낸 말 W22");
      await sleep(1800);
      const ink = v.fx()["test-ink"];
      R.w22 = { during: v.snap(), n: v.count("되살리며 보낸 말 W22"), qstate: v.qstate(), inkAt: ink ? ink.at - v.t0 : null, echoAt: ECHO["box-w22"].at - v.t0 };
      await sleep(2400);
      R.w22.after = v.snap(); R.w22.termAt = v.termAt(); R.w22.qstateAfter = v.qstate(); R.w22.focused = !!v.fx()["test-focused"];
      v.done();
    }
    // W23 — 그렸는데 말이 끝내 안 들어간다(그리기는 3초 뒤 — 그 전의 읽는 주기도 잰다)
    {
      const v = mount("box-w23", "ink=3000", { firstPrompt: "첫 지시 W23" });
      await sleep(8000);
      R.w23 = { at8s: v.snap(), qstate: v.qstate() };
      await sleep(7000);
      const ink = v.fx()["test-ink"];
      R.w23.at15s = v.snap(); R.w23.inkAt = ink ? ink.at - v.t0 : null; R.w23.termAt = v.termAt();
      R.w23.reads = FETCHES.filter((f) => f.sid === "box-w23").map((f) => f.start - v.t0);
      v.done();
    }
    // W24 — 그 컴퓨터의 세션(중앙 기록으로만 읽힌다)
    {
      const v = mount("box-w24", "ink=600", { firstPrompt: "첫 지시 W24" }, true, null, false, { node: "n-w24" });
      await sleep(2000);
      const ink = v.fx()["test-ink"];
      R.w24 = { after: v.snap(), qstate: v.qstate(), inkAt: ink ? ink.at - v.t0 : null, termAt: v.termAt() };
      v.done();
    }
    // W25 — 기록 읽기가 느리다 · 그 말은 이미 기록에 있다
    {
      const v = mount("box-w25", "ink=300", { firstPrompt: "되살리며 보낸 말 W25" }, true, null, false, { node: "sesshost-test" });
      await sleep(1100);
      R.w25 = { during: v.snap(), painted: !!v.fx()["test-ink"] };
      await sleep(1400);
      R.w25.after = v.snap(); R.w25.termAt = v.termAt(); R.w25.qstate = v.qstate();
      v.done();
    }
    // W26 — 읽기가 느린데(0.5초) 하네스가 그 읽기 도중에 그렸다 → 그린 순간의 읽기가 도는 읽기와 겹치면 같은 줄을 두 번 그린다
    {
      echoAt("box-w26", 700, "보낸 말 W26");
      const v = mount("box-w26", "ink=1000", { firstPrompt: "보낸 말 W26" });
      await sleep(300);
      const inp = v.input();
      inp.focus(); inp.value = "쓰는 중"; inp.dispatchEvent(new Event("input"));   // 화면을 대화창에 붙잡아 둔다(보이는 글로 센다)
      await sleep(3200);
      const f26 = FETCHES.filter((f) => f.sid === "box-w26");
      R.w26 = { n: v.count("보낸 말 W26"), after: v.snap(), ink: !!v.fx()["test-ink"],
        overlapped: f26.some((a, i) => f26.some((b, j) => j > i && a.start < b.end && b.start < a.end)) };
      v.done();
    }
    // W27 — 새로 연 세션 · 기록 파일이 말이 들어가면서 생긴다
    {
      NOTYET["box-w27"] = Date.now() + 2600;
      echoAt("box-w27", 2600, "첫 지시 W27");
      const v = mount("box-w27", "ink=600", { firstPrompt: "첫 지시 W27" });
      await sleep(1800);
      R.w27 = { during: v.snap(), n: v.count("첫 지시 W27"), echoAt: ECHO["box-w27"].at - v.t0, ink: !!v.fx()["test-ink"] };
      await sleep(2400);
      R.w27.after = v.snap(); R.w27.termAt = v.termAt();
      v.done();
    }
    // W29 — 멤버 PC 행 · 박스 경로 409 node · 대화 id 모름(지켜볼 곳이 없다)
    {
      const v = mount("box-w29", "ink=600", { firstPrompt: "첫 지시 W29" }, true, null, false, { node: "pc-test" });
      await sleep(2000);
      const ink = v.fx()["test-ink"];
      R.w29 = { after: v.snap(), n: v.count("첫 지시 W29"), inkAt: ink ? ink.at - v.t0 : null, termAt: v.termAt() };
      v.done();
    }
    // W29b — 매니지드 행(세션 호스트) · 대화 id 모름 · 기록 파일이 말이 들어가면서 생긴다(박스 기록을 지켜본다 — #4904)
    {
      NOTYET["box-w29b"] = Date.now() + 2600;
      echoAt("box-w29b", 2600, "첫 지시 W29b");
      const v = mount("box-w29b", "ink=600", { firstPrompt: "첫 지시 W29b" }, true, null, false, { node: "sesshost-test" });
      await sleep(1800);
      const ink = v.fx()["test-ink"];
      R.w29b = { during: v.snap(), n: v.count("첫 지시 W29b"), echoAt: ECHO["box-w29b"].at - v.t0, ink: !!ink };
      await sleep(2400);
      R.w29b.after = v.snap(); R.w29b.termAt = v.termAt();
      v.done();
    }
    // W30 — 되살린 화면 · 그린 뒤 서버가 «다 쳤다»(에코 없음)
    {
      const v = mount("box-w30", "ink=600", { firstPrompt: "되살리며 보낸 말 W30\n둘째 줄" }, true, null, false, { node: "sesshost-test" });
      await sleep(1600);
      R.w30 = { before: v.snap(), ink: v.fx()["test-ink"] ? v.fx()["test-ink"].at - v.t0 : null };
      pushEv("box-w30", { t: "outbox.typed", id: 7, head: "되살리며 보낸 말 W30 둘째 줄" });   // 서버는 줄바꿈을 공백으로 편 한 줄을 친다
      const typedAt = Date.now() - v.t0;
      await sleep(800);
      R.w30.after = v.snap(); R.w30.termAt = v.termAt(); R.w30.typedAt = typedAt;
      v.done();
    }
    // W31 — «다 쳤다» 가 다른 말의 것
    {
      const v = mount("box-w31", "ink=600", { firstPrompt: "되살리며 보낸 말 W31" }, true, null, false, { node: "sesshost-test" });
      await sleep(1600);
      pushEv("box-w31", { t: "outbox.typed", id: 8, head: "다른 탭에서 보낸 말" });
      await sleep(1400);
      R.w31 = { after: v.snap(), termAt: v.termAt(), ink: !!v.fx()["test-ink"] };
      v.done();
    }
    // W32 — «다 쳤다» 가 그리기 전에
    {
      const v = mount("box-w32", "ink=1500", { firstPrompt: "되살리며 보낸 말 W32" }, true, null, false, { node: "sesshost-test" });
      await sleep(600);
      pushEv("box-w32", { t: "outbox.typed", id: 9, head: "되살리며 보낸 말 W32" });
      await sleep(400);
      R.w32 = { before: v.snap() };
      await sleep(1600);
      const ink = v.fx()["test-ink"];
      R.w32.after = v.snap(); R.w32.inkAt = ink ? ink.at - v.t0 : null; R.w32.termAt = v.termAt();
      v.done();
    }
    // W28 — 첫 말이 빗금 명령
    {
      const v = mount("box-w28", "ink=600", { firstPrompt: "/compact" });
      await sleep(2000);
      const ink = v.fx()["test-ink"];
      R.w28 = { after: v.snap(), inkAt: ink ? ink.at - v.t0 : null, termAt: v.termAt() };
      v.done();
    }
    // W33 — 리브 세션(보기는 일반 세션) · 첫 지시가 첫 실행 화면에 막혀 안 들어간다(에코 없음)
    {
      const v = mount("box-w33", "ink=600", { firstPrompt: "liv-connect 스킬로 이 워크스페이스의 외부 앱 연결을 도와줘." });
      await sleep(1500);
      R.w33 = { before: v.snap(), tui: !!v.box.querySelector(".livc-tui"), dock: !!v.box.querySelector(".sc-liv-askdock, .liv-ask") };
      await sleep(9500);
      const ink = v.fx()["test-ink"];
      R.w33.after = v.snap(); R.w33.inkAt = ink ? ink.at - v.t0 : null; R.w33.termAt = v.termAt();
      //  W33b — 사람이 대화로 돌아간다
      const more = v.box.querySelector('button[aria-label="더 보기"]');
      if (more) more.click();
      await sleep(150);
      const back = [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "대화로");
      if (back) back.click();
      await sleep(200);
      R.w33.backBtn = !!back; R.w33.back = v.snap();
      v.done();
    }
    // W34 — 이 화면 밖의 입력칸(곁칸 «요청» 칸의 비밀 값 칸)에 치는 중에 저절로 터미널로 넘어간다
    {
      const v = mount("box-w34", "ink=600", { firstPrompt: "liv-connect 스킬로 이 워크스페이스의 외부 앱 연결을 도와줘." });
      await sleep(1200);
      //  곁칸은 세션 화면(sc-wrap)의 형제다 — 그 안의 요청 카드 입력칸을 흉내 낸다(카드 틀 · 클래스는 실제와 같다).
      const pane = document.createElement("div"); pane.className = "pn-part pn-sessask";
      const inp = document.createElement("input"); inp.type = "password"; inp.className = "liv-ask-input";
      pane.append(inp); document.body.append(pane);
      R.w34 = { hasInput: true, outside: !v.box.contains(inp), before: v.snap() };
      inp.focus(); inp.value = "sk-w34-secret"; inp.dispatchEvent(new Event("input", { bubbles: true }));
      R.w34.focusedBefore = document.activeElement === inp;
      await sleep(9500);
      const a = document.activeElement;
      R.w34.after = v.snap();
      R.w34.keptFocus = a === inp;
      R.w34.active = a ? a.tagName + "." + String(a.className || "") : "";
      R.w34.value = inp.value;
      R.w34.termFocused = !!v.fx()["test-focused"];
      pane.remove();
      v.done();
    }
    // W41~W43 — #5809 쓰는 중이라 대화창에 붙들어 둔 판에서 그 글을 보낸다
    {
      const submit = (inp) => { const f = inp.closest("form"); if (f && f.requestSubmit) f.requestSubmit(); else inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); };
      //  첫 말이 기록에 들어간 뒤의 기록(그 줄 그대로) + 둘째 말이 ms 뒤에 들어간다 — 기록은 뒤로만 자란다(앞 줄의 글자가 바뀌면 화면이 «파일이 바뀌었다» 로 읽는다).
      const nextEcho = (sid, ms, text) => { const e = ECHO[sid]; TRANSCRIPTS[sid] = (TRANSCRIPTS[sid] || "") + said("user", e.text, new Date(e.at).toISOString()); echoAt(sid, ms, text); };
      // W41 — 말을 보내 연 화면 · 넘길 때 쓰는 중 → 붙듦 → 보냄
      {
        echoAt("box-w41", 300, "첫 지시 W41");
        const v = mount("box-w41", "ink=900", { firstPrompt: "첫 지시 W41" });
        await sleep(300);
        const inp = v.input();
        inp.focus(); inp.value = "이어서 보낸 말 W41"; inp.dispatchEvent(new Event("input"));
        await sleep(1700);                                              // 그렸고 첫 말도 들어갔다 — 쓰는 중이라 대화창(W5)
        R.w41 = { held: v.snap() };
        nextEcho("box-w41", 1200, "이어서 보낸 말 W41");
        const sentAt = Date.now();
        submit(inp);
        await sleep(400);
        R.w41.sent = v.snap();                                          // 보낸 말이 아직 안 들어갔다 — 대화창에서 기다린다(#4794)
        R.w41.qn = v.count("이어서 보낸 말 W41");
        await sleep(2600);
        R.w41.after = v.snap();
        R.w41.termAfterSend = v.termAt() ? v.t0 + v.termAt() - sentAt : 0;
        R.w41.echoAfterSend = ECHO["box-w41"].at - sentAt;
        v.done();
      }
      // W42 · W42b · W42c — 되살리는 중에 한 번 더 보냄
      for (const [k, first, id2] of [["w42", "되살리며 보낸 말 W42", "box-w42"], ["w42b", "/compact", "box-w42bn"], ["w42c", "되살리며 보낸 말 W42c", "box-w42c"]]) {
        const id = "box-" + k, second = "뜨기 전에 한 번 더 " + k;
        const v = mount(id, "ink=300", { onRekeyed: () => true }, false);
        await sleep(400);
        const inp = v.input();
        const type = (t) => { inp.focus(); inp.value = t; inp.dispatchEvent(new Event("input")); };
        const toast0 = document.getElementById("toasts").textContent.length;
        type(first); submit(inp);
        echoAt(id2, 2200, first);
        await sleep(300);                                               // 복원 요청(0.9초)이 도는 중
        type(second); submit(inp);
        await sleep(100);
        const r = R[k] = { inputAfter: inp.value, shown: v.count(second), toasts: document.getElementById("toasts").textContent.slice(toast0) };
        if (k !== "w42") type("쓰다 만 글 " + k);
        if (k === "w42b") inp.blur();
        await sleep(3400);
        r.sent = PROMPTS[id2] || []; r.sentOld = id === id2 ? [] : PROMPTS[id] || [];
        r.after = v.snap(); r.input = inp.value; r.n = v.count(second);
        r.draft = [localStorage.getItem("lv-compose:" + id), localStorage.getItem("lv-compose:" + id2)];
        v.done();
      }
      // W43 — 붙들어 둔 판에서 사람이 [보기] 로 터미널에 갔다가 대화로 돌아왔다 → 보내도 대화창
      {
        echoAt("box-w43", 300, "첫 지시 W43");
        const v = mount("box-w43", "ink=900", { firstPrompt: "첫 지시 W43" });
        await sleep(300);
        const inp = v.input();
        inp.focus(); inp.value = "이어서 보낸 말 W43"; inp.dispatchEvent(new Event("input"));
        await sleep(1700);
        const pickView = async (label) => {
          const more = v.box.querySelector('button[aria-label="더 보기"]');
          if (more) more.click();
          await sleep(150);
          const b = [...document.querySelectorAll("button")].find((x) => x.textContent.trim() === label);
          if (b) b.click();
          await sleep(200);
          return !!b;
        };
        R.w43 = { held: v.snap() };
        R.w43.toTerm = await pickView("터미널로"); R.w43.atTerm = v.snap();
        R.w43.toChat = await pickView("대화로"); R.w43.atChat = v.snap();
        nextEcho("box-w43", 600, "이어서 보낸 말 W43");
        inp.focus();
        submit(inp);
        await sleep(2600);
        R.w43.after = v.snap();
        v.done();
      }
    }
  } catch (e) { R.err = String(e && e.stack || e); }
  R.pageErrors = pageErrors;
  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const files = mkdtempSync(path.join(tmpdir(), "term-warm-src-"));
const write = (name, text) => { const f = path.join(files, name); writeFileSync(f, text); return f; };
const page = `<!doctype html><html data-theme="light"><meta charset="utf-8">
${CSS.map((f) => `<link rel="stylesheet" href="${path.basename(f)}">`).join("")}
<style>html,body{margin:0}</style><div id="toasts"></div><pre id="out" style="position:fixed;left:-9999px">PENDING</pre>
<script type="text/plain" id="src">${sc.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})().catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script>`;
let dom;
try {
  dom = await dumpDom(chrome, {
    html: page, serve: true, prefix: "term-warm-", virtualTimeBudget: 420000, timeoutMs: 90000, args: ["--window-size=1200,900"],
    copy: [...CSS, ...XTERM, write("frame.html", FRAME), write("tm.js", tm)],
  });
} finally { rmSync(files, { recursive: true, force: true }); }
const res = readOut(dom);
if (res.text === null) { console.error(`FAIL  페이지가 결과를 안 냈다(out=${JSON.stringify(res.out)}): ${dom.slice(0, 400)}`); process.exit(1); }
const R = JSON.parse(res.text);
if (process.env.DEBUG) console.log(JSON.stringify(R, null, 1));

let pass = 0, fail = 0;
const Js = (v) => JSON.stringify(v);
const check = (cond, n, got) => { if (cond) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL  ${n} :: 실제 ${Js(got)}`); } };
if (R.fatal || R.err) { fail++; console.error(`FAIL  페이지가 던졌다: ${String(R.fatal || R.err).split("\n").slice(0, 3).join(" | ")}`); }
const near = (a, b, tol = 2) => Math.abs(a - b) <= tol;

const w1 = R.w1 || {};
const b1 = w1.before || {};
check(!b1.term && b1.warm && b1.chatShown && b1.frame && !b1.termHidden && b1.inert && b1.vis === "hidden",
  "W1 그리기 전 — 대화창이 보이고 터미널 액자는 숨은 채 붙어 있다(visibility:hidden · inert)", b1);
const g1 = w1.geo || { chat: [], term: [] };
check(g1.chat.length === 3 && g1.chat.every((x, i) => near(x, g1.term[i])) && !!w1.boot && near(w1.boot.w, g1.chat[2]) && near(w1.boot.h, g1.chat[1]),
  "W1 숨은 액자는 대화창과 같은 자리·같은 크기다(넘길 때 크기가 안 바뀐다)", { geo: g1, frame: w1.boot && [w1.boot.w, w1.boot.h] });
check(!!w1.boot && w1.boot.hidden === true && b1.focus === "input",
  "W1 숨은 액자는 붙자마자 초점을 가져가지 않는다 — 초점은 대화창 입력칸", { boot: w1.boot, focus: b1.focus });
const a1 = w1.after || {};
check(a1.term && !a1.warm && !a1.chatShown && !a1.termHidden && !a1.inert && a1.vis === "visible" && !a1.inlineBox,
  "W1 그린 뒤 — 터미널로 넘어갔다(숨김·inert·임시 자리 걷힘)", a1);
check(w1.inkAt != null && w1.termAt > 0 && w1.termAt >= w1.inkAt && w1.termAt - w1.inkAt <= 700,
  "W1 넘긴 때 = 하네스가 그린 뒤 · 멎기를 조금(0.3초) 기다린 만큼만 늦게", { inkAt: w1.inkAt, termAt: w1.termAt });
check(w1.focused && a1.focus === "frame", "W1 넘긴 뒤 터미널에 초점(바로 칠 수 있다)", { focused: w1.focused, focus: a1.focus });

const w2 = (R.w2 || {}).at200 || {};
check(w2.term && !w2.warm && w2.frame && !w2.inert, "W2 그냥 연 화면은 종전처럼 처음부터 터미널(숨겨 붙이기 없음)", w2);

const w3 = R.w3 || {};
check((w3.at5s || {}).warm && !(w3.at5s || {}).term && (w3.at20s || {}).warm && !(w3.at20s || {}).term, "W3 공백만 오면 «그렸다» 가 아니다 — 5초에도 · 20초에도 대화창(느린 하네스를 기다린다)", { at5s: w3.at5s, at20s: w3.at20s });
check((w3.at26s || {}).term && !(w3.at26s || {}).warm && w3.termAt >= 24500 && w3.termAt <= 26000,
  "W3 끝내 안 그리면 상한(25초) 뒤 종전처럼 터미널로", { at26s: w3.at26s, termAt: w3.termAt });

const w4 = R.w4 || {};
check(w4.menu && w4.btn && (w4.afterPick || {}).term && !(w4.afterPick || {}).warm && w4.focused && (w4.afterPick || {}).focus === "frame",
  "W4 숨겨 붙이는 중 사람이 [터미널로] → 곧바로 터미널 · 초점도 터미널(숨어 붙을 때 못 잡은 초점)", w4);
check(w4.ink && (w4.afterInk || {}).term && !(w4.afterInk || {}).warm, "W4 그 뒤 신호가 와도 그대로 터미널", w4.afterInk);

const w5 = R.w5 || {};
const a5 = w5.after || {};
check(w5.ink && !a5.term && !a5.warm && a5.chatShown && a5.termHidden && w5.value === "추가로 이것도" && a5.focus === "input",
  "W5 입력칸에 쓰는 중이면 그려도 화면을 뺏지 않는다(대화창 · 글 · 초점 그대로)", w5);
check(!(w5.afterUpdate || {}).term && (w5.afterUpdate || {}).chatShown, "W5 그 뒤 목록 갱신도 쓰던 대화창을 터미널로 안 가져간다(대화창을 고른 것으로 친다)", w5.afterUpdate);

const w6 = R.w6 || {};
const a6 = w6.after || {};
check(!a6.term && !a6.frame && !a6.warm && a6.chatShown && !w6.termAt,
  "W6 숨겨 붙이는 중 «박스 없음» → 액자를 걷고 대화창(터미널로 안 넘어감)", w6);

const w7 = R.w7 || {};
check((w7.afterUpdate || {}).warm && !(w7.afterUpdate || {}).term, "W7 목록 갱신이 «살아 있다» 를 다시 줘도 그리기 전엔 넘기지 않는다", w7.afterUpdate);
check((w7.after || {}).term && !(w7.after || {}).warm, "W7 그린 뒤에는 넘긴다", w7.after);

const w8 = R.w8 || {};
check((w8.after || {}).term && w8.inkAt != null && w8.termAt - w8.inkAt >= 1300 && w8.termAt - w8.inkAt <= 2200,
  "W8 쉬지 않고 다시 그려도 처음 그린 때부터 1.5초 상한에 넘긴다", { inkAt: w8.inkAt, termAt: w8.termAt });

const w9 = R.w9 || {};
const a9 = w9.after || {};
check(!a9.term && !a9.warm && !a9.frame && a9.chatShown && !w9.termAt, "W9 터미널이 없는 화면은 숨겨 붙이기 없이 대화창(종전)", w9);

const w10 = R.w10 || {};
check(!(w10.atOpen || {}).frame && !(w10.atOpen || {}).term && (w10.afterUpdate || {}).warm && (w10.afterUpdate || {}).frame && !(w10.afterUpdate || {}).term,
  "W10 열 때 터미널이 없었으면 — 갱신으로 생길 때 곧바로 넘기지 않고 숨겨 붙인다", w10);
check((w10.after || {}).term && w10.inkAt != null && w10.termAt >= w10.inkAt, "W10 그린 뒤에 넘긴다", { inkAt: w10.inkAt, termAt: w10.termAt, after: w10.after });

const noWarm = (x) => !!x && !x.term && !x.warm && !x.frame && x.chatShown;
check(noWarm((R.w11 || {}).after) && !(R.w11 || {}).termAt, "W11 대화가 본자리인 화면(chatHome)은 첫 지시가 있어도 숨겨 붙이지 않는다", R.w11);
check(noWarm((R.w12 || {}).after) && !(R.w12 || {}).termAt && (R.w12 || {}).value === "못 간 글", "W12 못 간 글을 들고 온 화면은 숨겨 붙이지 않는다 · 글은 입력칸에", R.w12);
check(noWarm((R.w13 || {}).after) && !(R.w13 || {}).termAt, "W13 관측 못 한 행(observed:false)은 숨겨 붙이지 않는다", R.w13);
const w14 = R.w14 || {};
check((w14.before || {}).warm && w14.warmAfterDestroy === false && Array.isArray(w14.newErrors) && !w14.newErrors.length, "W14 숨겨 붙이는 중 부서지면 그 자리에서 걷힌다(상한 타이머도 함께 거둔다) · 오류 0", w14);
const w15 = R.w15 || {};
const g15 = w15.geo || { chat: [], term: [] };
check((w15.hiddenSnap || {}).warm && w15.watchesChat && (w15.shownSnap || {}).warm && !(w15.shownSnap || {}).term && g15.chat.length === 3 && g15.chat[1] > 100 && g15.chat.every((x, i) => near(x, g15.term[i])),
  "W15 숨은 탭에서 열렸다 보이면(대화창 칸의 크기 변화) 숨은 액자가 그때 대화창 자리·크기로 맞춰진다", { watches: w15.watchesChat, hiddenGeo: w15.hiddenGeo, shown: w15.shownSnap, geo: g15 });
check((w15.after || {}).term && !(w15.after || {}).warm && w15.disconnected === true, "W15 그린 뒤 넘긴다 · 대화창 칸 지켜보기는 끊는다", { after: w15.after, watchers: w15.watchers, disconnected: w15.disconnected });
const w16 = R.w16 || {};
check((w16.after || {}).term && !(w16.after || {}).warm && w16.endAt != null && w16.termAt >= w16.endAt - 50 && w16.termAt <= w16.endAt + 400,
  "W16 액자가 «끝났다» 고 하면 기다리지 않고 그 자리에서 터미널로(배너를 보게)", w16);
const w17 = R.w17 || {};
check((w17.after || {}).term && !w17.focusedFrame && w17.active === "outside", "W17 이 화면 밖에 초점이 있으면 넘기되 초점은 빼앗지 않는다", w17);
const w18 = R.w18 || {};
check((w18.after || {}).warm && !(w18.after || {}).term && /재연결/.test(String((w18.after || {}).chip || "")), "W18 연결 오류는 넘기지 않되 머리줄 칩으로 보인다", w18.after);

const w19 = R.w19 || {};
check(!(w19.afterUpdate || {}).warm && !(w19.afterUpdate || {}).term && w19.ink && !(w19.after || {}).term && !w19.termAt,
  "W19 숨겨 붙이는 중 «대화가 본자리» 를 알게 되면 접고 · 그려도 터미널로 안 넘긴다", w19);

const w20 = R.w20 || {};
check((w20.during || {}).warm && !(w20.during || {}).term && w20.prev === 1 && w20.n === 1 && /전달 대기 중/.test(String(w20.qstate || "")),
  "W20 되살린 화면(매니지드 행 · 기록 있음) — 기다리는 동안 방금 보낸 말이 대화창에 대기 말풍선으로 한 번 보인다", w20);
const w20b = R.w20b || {};
check((w20b.during || {}).warm && w20b.n === 1 && !w20b.qstate, "W20b 기록에 이미 그 말이 있으면 두 번 그리지 않는다(대기 말풍선 없음)", w20b);

const w21 = R.w21 || {};
check(w21.hasInput && !(w21.duringRevive || {}).term,
  "W21 말로 되살리는 중 목록이 «살아 있다» 를 먼저 실어 와도 옛 화면을 빈 터미널로 넘기지 않는다", w21.duringRevive);
check(w21.routed === null && w21.sameWrap && !/다시 띄웠|이어받기 세션을 열었/.test(String(w21.toasts || "")),
  "W21 ★ 같은 id 로 되살아나면 옮겨 가지 않는다(onResumed 없음 · 같은 화면 · 알림 없음) — 종전엔 셸이 탭을 통째로 다시 그렸다(#4996)", { routed: w21.routed, sameWrap: w21.sameWrap, toasts: w21.toasts });
check((w21.afterRestore || {}).warm && (w21.afterRestore || {}).frame && !(w21.afterRestore || {}).term && /전달 대기 중/.test(String(w21.qstate || "")) && w21.outboxAsked >= 1,
  "W21 되살린 뒤 같은 화면이 터미널을 숨겨 붙이고 보낸 말은 «전달 대기» 로 남는다 · 서버 큐를 묻는다(다시 마운트된 화면이 하던 일)", { afterRestore: w21.afterRestore, qstate: w21.qstate, outboxAsked: w21.outboxAsked });
check((w21.afterStale || {}).frame && !(w21.afterStale || {}).term,
  "W21 되살린 직후 «중단됨» 을 실은 늦은 목록 갱신이 방금 붙인 터미널을 걷지 않는다", w21.afterStale);
check(w21.revivedBefore === false && w21.revivedAfter === true,
  "W21 ★ 같은 id 로 되살린 화면은 목록이 «중단됨» 이어도 «방금 되살렸다» 를 셸에 알린다 — 열람 도장이 목록을 기다리지 않게(#4996)", { before: w21.revivedBefore, after: w21.revivedAfter });
check((w21.after || {}).term && !(w21.after || {}).warm && w21.n === 1,
  "W21 그 말이 들어간 뒤 터미널로 넘어간다 · 보낸 말은 한 번만 보인다", { after: w21.after, n: w21.n });

const w35 = R.w35 || {};
check(!(w35.before || {}).term && !(w35.before || {}).frame && (w35.before || {}).chatShown && w35.note,
  "W35 ★ 다른 사람이 터미널로 보고 있으면 대화창으로 연다 — 액자를 아예 안 붙인다(붙는 순간 그 사람 창 크기가 바뀐다) · 안내가 보인다", { before: w35.before, note: w35.note });
check(!(w35.beforeUpdate || {}).term && !(w35.beforeUpdate || {}).frame,
  "W35 비켜 선 동안 목록 갱신이 터미널로 되돌리지 않는다", w35.beforeUpdate);
check((w35.afterSend || {}).frame && !(w35.afterSend || {}).term,
  "W35 비켜 선 화면에서 말을 보내면 터미널을 숨겨 붙인다(그 말이 들어갈 때까지는 대화창)", w35.afterSend);
check((w35.after || {}).term && !(w35.after || {}).warm && !w35.noteAfter && (w35.afterUpdate || {}).term,
  "W35 ★ 그 말이 들어간 뒤 터미널로 넘어간다 · 안내는 걷힌다 · 다음 목록 갱신도 그대로", { after: w35.after, noteAfter: w35.noteAfter, afterUpdate: w35.afterUpdate });
check((R.w36 || {}).at300 && R.w36.at300.term && R.w36.at300.frame,
  "W36 다른 사람이 대화창으로 보고 있으면(창 크기 다툼 없음) 종전대로 터미널", R.w36);
check(!(R.w37 && R.w37.waiting || {}).frame && (R.w37 && R.w37.after || {}).chatShown && !(R.w37 && R.w37.after || {}).frame,
  "W37 얼굴 줄을 아직 못 들었으면 액자를 붙이지 않고 기다린다 · 답이 오면 그때 판정(터미널로 보는 사람 → 대화창)", R.w37);
check(!(R.w38 && R.w38.waiting || {}).frame && (R.w38 && R.w38.after || {}).term && (R.w38 && R.w38.after || {}).frame,
  "W38 답이 끝내 안 오면 1.2초 뒤 종전대로 터미널(모르면 막지 않는다)", R.w38);
check(R.w38 && R.w38.evWaiting === 0 && R.w38.evAfter === 1 && R.w38.viewMode === "term",
  "W38 ★ 기다리던 액자가 붙는 순간 «터미널로 본다» 를 한 번 알린다(셸이 곧바로 도장 — 다음에 오는 사람이 16초 동안 못 보지 않게)", R.w38);
const w35b = R.w35b || {};
check(!(w35b.yielded || {}).frame && w35b.note && (w35b.after || {}).term && (w35b.after || {}).frame && !w35b.noteAfter,
  "W35b 터미널을 쥐고 있던 사람이 나가거나 대화로 옮기면 비켜 선 판을 풀고 터미널로 돌아간다 · 안내는 걷힌다", w35b);
check((R.w39 || {}).at200 && R.w39.at200.term && R.w39.at200.frame,
  "W39 도장을 안 찍는 화면(awaitViewers 없음)은 종전 그대로 곧바로 터미널", R.w39);
const w40 = R.w40 || {};
check((w40.open || {}).term && (w40.stay || {}).term && (w40.stay || {}).vis === "visible",
  "W40 먼저 터미널로 보던 사람은 남이 들어와도 비켜 서지 않는다(나중에 온 쪽이 비킨다)", { open: w40.open, stay: w40.stay });
check(w40.right && w40.right.view === "chat" && w40.right.evs === 1 && w40.right.s.vis === "visible" && w40.right.s.frame,
  "W40 ★ 다시 켠 탭은 판정이 날 때까지 «대화로 본다» 고 곧바로 알린다(셸 도장이 «터미널» 로 나가지 않게) · 액자는 가리지 않는다", w40.right);
check((w40.after || {}).chatShown && !(w40.after || {}).term && !(w40.after || {}).frame && w40.note && w40.viewAfter === "chat" && (w40.again || {}).chatShown,
  "W40 ★ 떠나 있는 사이 다른 사람이 터미널을 쥐었으면 다시 켠 탭이 대화창으로 비켜 선다 · 붙어 있던 액자는 걷는다 · 안내", { after: w40.after, note: w40.note, again: w40.again });
const w40b = R.w40b || {};
check(w40b.right && w40b.view === "chat" && (w40b.after || {}).term && (w40b.after || {}).frame && w40b.view2 === "term",
  "W40b 아무도 안 쥐었으면 터미널 그대로 · «터미널» 로 다시 알림", w40b);
const w40f = R.w40f || {};
check((w40f.after || {}).term && (w40f.after || {}).frame && w40f.view === "term",
  "W40f 답이 시한 안에 안 오면 떠나기 전의 낡은 줄로 비켜 서지 않는다(그 사람은 이미 나갔을 수 있다 — 모르면 막지 않는다)", w40f);
const w40e = R.w40e || {};
check((w40e.yielded || {}).chatShown && !(w40e.yielded || {}).frame && (w40e.after || {}).term && !(w40e.after || {}).warm && w40e.view === "term",
  "W40e ★ 다시 켜며 비켜 선 탭에서 말을 보내면 그 말이 들어간 뒤 터미널로(25초 시한까지 밀리지 않는다 — 격리 리뷰)", w40e);
const w40c = R.w40c || {};
check((w40c.after || {}).term && (w40c.after || {}).vis === "visible" && w40c.view === "term",
  "W40c 다시 켠 뒤 도장 응답이 안 오면 1.2초 뒤 종전대로 터미널(모르면 막지 않는다)", w40c);
const w40d = R.w40d || {};
check((w40d.right || {}).chatShown && !(w40d.right || {}).term && w40d.note,
  "W40d 얼굴 줄을 막 들었으면 다시 켜는 즉시 판정한다(기다리지 않음)", w40d);
const w22 = R.w22 || {};
check(w22.inkAt != null && w22.inkAt < 1200 && (w22.during || {}).warm && !(w22.during || {}).term && (w22.during || {}).chatShown && w22.n === 1 && /전달 대기 중/.test(String(w22.qstate || "")),
  "W22 하네스가 그렸어도 보낸 말이 아직 안 들어갔으면 대화창에 머문다(대기 말풍선 그대로)", w22);
check((w22.after || {}).term && !(w22.after || {}).warm && w22.termAt >= w22.echoAt && w22.termAt <= w22.echoAt + 1000 && !w22.qstateAfter && w22.focused,
  "W22 말이 기록에 나타난 뒤(읽는 주기 0.7초 안)에 터미널로 · 대기 줄은 걷히고 터미널에 초점", { echoAt: w22.echoAt, termAt: w22.termAt, after: w22.after, qstateAfter: w22.qstateAfter });
const w23 = R.w23 || {};
check((w23.at8s || {}).warm && !(w23.at8s || {}).term && /전달 대기 중/.test(String(w23.qstate || "")) && w23.inkAt != null && w23.inkAt < 3600,
  "W23 그렸는데 말이 안 들어가면 — 그린 뒤 4초에도 대화창(대기 말풍선)", { at8s: w23.at8s, inkAt: w23.inkAt });
check((w23.at15s || {}).term && !(w23.at15s || {}).warm && w23.inkAt != null && w23.termAt - w23.inkAt >= 8200 && w23.termAt - w23.inkAt <= 8800,
  "W23 끝내 안 들어가면 그린 때부터 8초 뒤 터미널로(로그인·경고 창을 보게)", { inkAt: w23.inkAt, termAt: w23.termAt });
{
  const rd = w23.reads || [], ink = w23.inkAt ?? 0, sw = w23.termAt || 0;
  const n = (a, b) => rd.filter((t) => t >= a && t < b).length;
  const before = n(800, ink + 250), waiting = n(ink + 1300, ink + 7300), after = n(sw + 800, sw + 3600);
  check(before <= 1 && waiting >= 6 && after <= 1,
    "W23 읽는 주기 — 그리기 전엔 느리게 · 그린 뒤 말을 기다리는 동안만 0.7초 · 넘긴 뒤엔 다시 느리게", { before, waiting, after, reads: rd });
}
const w24 = R.w24 || {};
check((w24.after || {}).term && w24.inkAt != null && w24.termAt >= w24.inkAt && w24.termAt - w24.inkAt <= 700 && /전달 대기 중/.test(String(w24.qstate || "")),
  "W24 중앙 기록으로만 읽히는 세션은 에코를 기다리지 않고 그린 때 넘긴다(대기 말풍선은 있어도)", w24);
const w25 = R.w25 || {};
check(w25.painted && (w25.during || {}).warm && !(w25.during || {}).term,
  "W25 기록을 아직 읽는 중에 하네스가 그렸으면 — 다 읽을 때까지 대화창", w25.during);
check((w25.after || {}).term && w25.termAt >= 1450 && w25.termAt <= 2100 && !w25.qstate,
  "W25 다 읽어 보니 그 말이 이미 들어가 있으면 그 자리에서 터미널로(8초를 기다리지 않는다) · 대기 말풍선 없음", { termAt: w25.termAt, qstate: w25.qstate });

const w26 = R.w26 || {};
check(w26.ink && w26.overlapped && w26.n === 1 && (w26.after || {}).chatShown,
  "W26 그린 순간 깨운 읽기가 도는 읽기와 겹쳐도(겹침 확인) 보낸 말은 한 번만 그려진다 — 낡은 답은 버린다", w26);
const w27 = R.w27 || {};
check(w27.ink && (w27.during || {}).warm && !(w27.during || {}).term && w27.n === 1,
  "W27 새로 연 세션 — 기록 파일이 아직 없어도 보낸 말이 들어갈 때까지 대화창(그 말이 보인다)", w27);
check((w27.after || {}).term && w27.termAt >= w27.echoAt && w27.termAt <= w27.echoAt + 1000,
  "W27 기록 파일이 생기며 그 말이 나타난 뒤 터미널로", { echoAt: w27.echoAt, termAt: w27.termAt, after: w27.after });
const w28 = R.w28 || {};
check((w28.after || {}).term && w28.inkAt != null && w28.termAt >= w28.inkAt && w28.termAt - w28.inkAt <= 700,
  "W28 빗금 명령(/compact)은 에코를 기다리지 않고 그린 때 넘긴다", w28);
const w30 = R.w30 || {};
check(w30.ink != null && (w30.before || {}).warm && !(w30.before || {}).term,
  "W30 그렸어도 «다 쳤다» 전엔 대화창(에코 없음)", w30.before);
check((w30.after || {}).term && w30.termAt >= w30.typedAt && w30.termAt <= w30.typedAt + 300,
  "W30 서버가 그 말을 다 치고 Enter 까지 누른 순간(outbox.typed) 터미널로 — 기록 에코·8초를 기다리지 않는다", { typedAt: w30.typedAt, termAt: w30.termAt });
const w31 = R.w31 || {};
check(w31.ink && (w31.after || {}).warm && !(w31.after || {}).term && !w31.termAt,
  "W31 다른 말의 «다 쳤다» 로는 넘기지 않는다", w31);
const w32 = R.w32 || {};
check((w32.before || {}).warm && !(w32.before || {}).term && (w32.after || {}).term && w32.inkAt != null && w32.termAt >= w32.inkAt && w32.termAt - w32.inkAt <= 700,
  "W32 «다 쳤다» 가 그리기 전에 왔으면 — 그리기 전엔 대화창 · 그린 때 넘긴다", { before: w32.before, inkAt: w32.inkAt, termAt: w32.termAt });
const w33 = R.w33 || {};
check((w33.before || {}).warm && !(w33.before || {}).term && w33.tui && w33.dock === false,
  "W33 리브 세션 — 그리기 전엔 tui 대화창(숨겨 붙임) · 이 화면에 물음 자리가 없다(요청은 곁칸 «요청» 칸 — #5713)", { before: w33.before, tui: w33.tui, dock: w33.dock });
check((w33.after || {}).term && w33.inkAt != null && w33.termAt - w33.inkAt >= 7800 && w33.termAt - w33.inkAt <= 8900,
  "W33 ★ 리브 세션도 첫 지시가 막혀 안 들어가면 그린 때부터 8초 뒤 터미널로 넘어간다(대화창에 머물지 않는다)", { after: w33.after, inkAt: w33.inkAt, termAt: w33.termAt });
check(w33.backBtn && !(w33.back || {}).term,
  "W33b [보기 ▸ 대화로] 로 대화창에 돌아온다", { btn: w33.backBtn, back: w33.back });
const w34 = R.w34 || {};
check(w34.hasInput && w34.outside && w34.focusedBefore && (w34.after || {}).term,
  "W34 곁칸 요청 카드에 치는 중이어도 하네스가 뜨면 터미널로 넘어간다", w34);
check(w34.keptFocus && w34.value === "sk-w34-secret" && !w34.termFocused,
  "W34 ★ 넘어갈 때 초점·값이 요청 카드 입력칸에 남는다 — 터미널이 초점을 가져가면 이어 치는 비밀 값이 하네스 입력칸으로 간다", { keptFocus: w34.keptFocus, active: w34.active, value: w34.value, termFocused: w34.termFocused });
const w29 = R.w29 || {};
check((w29.after || {}).term && w29.inkAt != null && w29.termAt >= w29.inkAt && w29.termAt - w29.inkAt <= 700,
  "W29 지켜볼 기록이 없는 화면(멤버 PC 행 · 대화 id 모름 · 파일 없음)은 기다리지 않고 그린 때 넘긴다", w29);
const w29b = R.w29b || {};
check(w29b.ink && (w29b.during || {}).warm && !(w29b.during || {}).term && w29b.n === 1,
  "W29b 매니지드 행(세션 호스트 · 대화 id 모름 · 파일 없음) — 박스 기록을 지켜봐 그 말이 들어갈 때까지 대화창(#4904)", w29b);
check((w29b.after || {}).term && w29b.termAt >= w29b.echoAt && w29b.termAt <= w29b.echoAt + 1000,
  "W29b 기록 파일이 생기며 그 말이 나타난 뒤 터미널로(W27 과 같다)", { echoAt: w29b.echoAt, termAt: w29b.termAt, after: w29b.after });
{
  //  W41~W43 — #5809 쓰는 중이라 대화창에 붙들어 둔 판에서 그 글을 보낸다
  const w41 = R.w41 || {}, w42 = R.w42 || {}, w43 = R.w43 || {};
  check((w41.held || {}).term === false && (w41.held || {}).chatShown === true,
    "W41 전제 — 넘길 때 입력칸에 쓰는 중이면 대화창에 붙든다(W5 와 같다)", w41.held);
  check((w41.sent || {}).term === false && w41.qn >= 1,
    "W41 그 글을 보낸 직후엔 아직 대화창이다 — 보낸 말이 들어가기를 기다린다(말풍선이 보인다)", { sent: w41.sent, qn: w41.qn });
  check((w41.after || {}).term === true && w41.termAfterSend >= w41.echoAfterSend && w41.termAfterSend <= w41.echoAfterSend + 1500,
    "W41 ★ 붙들어 둔 판에서 보낸 말이 들어간 뒤 터미널로 넘어간다(종전: 영영 대화창)", { after: w41.after, termAfterSend: w41.termAfterSend, echoAfterSend: w41.echoAfterSend });
  check(w42.inputAfter === "" && w42.shown === 1 && !/이어서 여는 중/.test(w42.toasts),
    "W42 ★ 되살리는 중에 한 번 더 보낸 말이 튕기지 않는다(입력칸은 비고 말풍선으로 남는다)", w42);
  check(JSON.stringify(w42.sent) === JSON.stringify(["되살리며 보낸 말 W42", "뜨기 전에 한 번 더 w42"]) && (w42.after || {}).term,
    "W42 ★ 두 말이 보낸 순서대로 서버로 가고 터미널로 넘어간다", w42);
  const w42b = R.w42b || {}, w42c = R.w42c || {};
  check(JSON.stringify(w42b.sent) === JSON.stringify(["/compact", "뜨기 전에 한 번 더 w42b"]) && w42b.sentOld.length === 0,
    "W42b ★ 새 세션 id 로 되살아나도 두 말이 순서대로 새 세션으로 간다", w42b);
  check(w42b.input === "쓰다 만 글 w42b" && !w42b.draft[0] && /쓰다 만 글 w42b/.test(w42b.draft[1] || ""),
    "W42b ★ 쓰다 만 글이 입력칸에 남고 기억도 새 id 로 옮겨진다", w42b);
  check(w42c.sent && w42c.sent.length === 0 && w42c.input === "되살리며 보낸 말 W42c\n뜨기 전에 한 번 더 w42c\n쓰다 만 글 w42c" && (w42c.after || {}).chatShown,
    "W42c ★ 되살리지 못하면 보낸 말도 쓰던 글도 전부 입력칸에 돌아온다", w42c);
  check(w43.toTerm && (w43.atTerm || {}).term === true && w43.toChat && (w43.atChat || {}).term === false && (w43.after || {}).term === false,
    "W43 붙들어 둔 판에서 사람이 [보기] 로 화면을 직접 골랐으면(터미널 → 대화) 그 뒤에 보내도 고른 대화창에 머문다", w43);
}
{
  //  W44~W49 — #6165 되살리기가 새 세션 id 를 만들어도 화면을 다시 만들지 않는다
  const w44 = R.w44 || {}, w45 = R.w45 || {}, w46 = R.w46 || {}, w47 = R.w47 || {}, w48 = R.w48 || {}, w49 = R.w49 || {};
  const moved = /이어받기 세션을 열었|다시 띄웠|옮겼습니다/;
  check(w44.hasInput && w44.idBefore === "box-w44" && w44.priorBefore === 1 && !(w44.before || {}).frame,
    "W44 전제(배선) — 꺼진 세션은 대화창으로 열리고(액자 없음) 이전 대화가 보인다", { before: w44.before, id: w44.idBefore, prior: w44.priorBefore });
  check(w44.routed === null && w44.sameWrap && w44.sameWrapMid && !moved.test(String(w44.toasts || "")),
    "W44 ★ 새 id 로 되살아나도 옮겨 가지 않는다(onResumed 없음 · 같은 화면 · 알림 없음) — 종전엔 알림과 함께 탭을 통째로 다시 그렸다(#6165)", { routed: w44.routed, sameWrap: w44.sameWrap, toasts: w44.toasts });
  check(Js(w44.rekeyed) === Js([["box-w44", "box-w44n", true]]) && w44.idAfter === "box-w44n",
    "W44 ★ 겉을 맞추라는 알림(onRekeyed 옛 id · 새 id · 복원 응답의 전문)이 한 번 가고, 화면의 세션 id 가 새 id 다", { rekeyed: w44.rekeyed, id: w44.idAfter });
  check((w44.afterRestore || {}).warm && (w44.afterRestore || {}).frame && !(w44.afterRestore || {}).term && /session=box-w44n(&|$)/.test(String(w44.frameSrc || "")) && /전달 대기 중/.test(String(w44.qstate || "")),
    "W44 이어받은 화면이 **새 세션의** 터미널을 숨겨 붙이고 보낸 말은 «전달 대기» 로 남는다", { afterRestore: w44.afterRestore, frameSrc: w44.frameSrc, qstate: w44.qstate });
  check(w44.promptedNew && !w44.promptedOld, "W44 보낸 말은 새 세션에 들어간다(꺼진 옛 세션이 아니라)", { new: w44.promptedNew, old: w44.promptedOld });
  check((w44.newReads || []).length >= 1 && (w44.newReads || []).every((f) => Number(f) === w44.priorLen) && w44.oldReadsAfter === 0,
    "W44 ★ 새 세션의 기록을 **읽던 자리부터** 잇는다(처음부터 다시 읽지 않는다) · 옛 세션 기록은 더 안 읽는다", { newReads: w44.newReads, priorLen: w44.priorLen, oldReadsAfter: w44.oldReadsAfter });
  check(w44.prior === 1 && w44.priorAsk === 1 && w44.said === 1,
    "W44 ★ 이전 대화도 보낸 말도 한 번씩만 보인다(다시 그리지 않았다 · 두 벌 서지 않았다)", { prior: w44.prior, priorAsk: w44.priorAsk, said: w44.said });
  check((w44.afterRow || {}).frame && (w44.after || {}).term && !(w44.after || {}).warm,
    "W44b 새 id 의 살아 있는 행을 실은 목록 갱신 뒤에도 그대로 · 그 말이 들어간 뒤 터미널로 한 번 넘어간다", { afterRow: w44.afterRow, after: w44.after });
  check(w45.routed === "box-w45n" && (w45.rekeyed || []).length === 0 && w45.idAfter === "box-w45",
    "W45 새 id 인데 새 대화(fresh)로 열렸으면 이어받지 않는다 — 화면의 대화가 그 세션 것이 아니다 · 종전대로 옮겨 간다", { routed: w45.routed, rekeyed: w45.rekeyed, id: w45.idAfter });
  check(w46.routed === "box-w46n" && w46.idAfter === "box-w46" && w46.promptedNew,
    "W46 겉을 맞춰 줄 호출자가 없는 화면(onRekeyed 없음)은 종전대로 옮겨 간다 · 말은 새 세션에 넣는다", { routed: w46.routed, id: w46.idAfter, prompted: w46.promptedNew });
  check(w49.routed === "box-w49n" && (w49.rekeyed || []).length === 0,
    "W49 이미 다른 세션으로 이어진 판(movedTo)은 이어받지 않는다 · 종전대로 옮겨 간다", { routed: w49.routed, rekeyed: w49.rekeyed });
  check(w47.hasInput && w47.priorBefore === 1 && (w47.logReads || []).length >= 1,
    "W47 전제(배선) — 꺼진 노드 세션은 중앙 기록으로 이전 대화를 그린다", { prior: w47.priorBefore, logReads: w47.logReads });
  check(w47.routed === null && w47.sameWrap && Js(w47.rekeyed) === Js([["box-w47", "box-w47n", true]]) && !moved.test(String(w47.toasts || "")),
    "W47 ★ 꺼진 노드 세션도 새 id 를 그 자리에서 이어받는다(옮겨 가지 않음 · 알림 없음)", { routed: w47.routed, sameWrap: w47.sameWrap, rekeyed: w47.rekeyed, toasts: w47.toasts });
  check((w47.newReads || []).length >= 1 && (w47.newReads || []).every((f) => Number(f) === w47.priorLen) && w47.prior === 1 && w47.priorAsk === 1 && w47.said === 1,
    "W47 ★ 중앙 기록으로 읽던 자리부터 새 세션의 기록을 잇는다 — 이전 대화가 두 벌 서지 않고 보낸 말은 한 번", { newReads: w47.newReads, priorLen: w47.priorLen, prior: w47.prior, priorAsk: w47.priorAsk, said: w47.said });
  check((w47.after || {}).term && !(w47.after || {}).warm, "W47 그 말이 들어간 뒤 터미널로 넘어간다", w47.after);
  check(w48.routed === null && w48.sameWrap && w48.node409 >= 1 && w48.prior === 1 && w48.priorAsk === 1 && w48.said === 1,
    "W48 ★ 새 세션의 박스 경로가 «그 컴퓨터 것» 이라고만 답해 중앙 기록으로 물러나도 이전 대화가 두 벌 서지 않는다(읽던 자리 그대로)", { routed: w48.routed, node409: w48.node409, prior: w48.prior, priorAsk: w48.priorAsk, said: w48.said, logReads: w48.logReads });
  check((w48.logReads || []).slice(1).length >= 1 && (w48.logReads || []).slice(1).every((f) => Number(f) === w48.priorLen || Number(f) > w48.priorLen),
    "W48 물러난 뒤 중앙 기록은 읽던 자리부터 읽는다(0 부터가 아니다)", { logReads: w48.logReads, priorLen: w48.priorLen });
  const w50 = R.w50 || {}, w51 = R.w51 || {};
  check(w50.routed === null && w50.sameWrap && w50.miss404 >= 3 && (w50.logReads || []).slice(1).length >= 1 && (w50.logReads || []).slice(1).every((f) => Number(f) >= w50.priorLen),
    "W50 ★ 새 세션의 박스 경로가 거듭 «없다» 면 세 번 뒤 읽던 중앙 기록으로 돌아가 읽던 자리부터 읽는다(404 만 되묻지 않는다)", { routed: w50.routed, miss404: w50.miss404, logReads: w50.logReads, priorLen: w50.priorLen });
  check(w50.prior === 1 && w50.priorAsk === 1 && w50.said === 1, "W50 돌아간 뒤에도 이전 대화와 보낸 말이 한 번씩", { prior: w50.prior, priorAsk: w50.priorAsk, said: w50.said });
  check(w51.routed === "box-w51n" && Js(w51.rekeyed) === Js([["box-w51", "box-w51n", true]]) && w51.idAfter === "box-w51" && w51.headSid === "box-w51" && w51.promptedNew && w51.said === 1,
    "W51 ★ 겉을 못 맞춘다(onRekeyed 가 false)고 답하면 화면은 아무것도 바꾸지 않고 종전대로 옮겨 간다 · 말은 새 세션에 넣는다", { routed: w51.routed, rekeyed: w51.rekeyed, id: w51.idAfter, headSid: w51.headSid, prompted: w51.promptedNew, said: w51.said });
  //  W52~W56 — #6165 후속: 말 없이 되살린 판 · [이어서 열기]
  const w52 = R.w52 || {}, w53 = R.w53 || {}, w54 = R.w54 || {}, w55 = R.w55 || {}, w56 = R.w56 || {};
  check(w52.hasBtn && w52.barBefore && w52.priorBefore === 1 && !(w52.before || {}).frame,
    "W52 전제(배선) — 복원할 좌표가 없는 꺼진 박스는 바닥에 [이어서 대화하기] 단추 줄이 서고 이전 대화가 보인다", { hasBtn: w52.hasBtn, bar: w52.barBefore, prior: w52.priorBefore });
  check(w52.resumed === 1 && w52.routed === null && w52.sameWrap && Js(w52.rekeyed) === Js([["box-w52", "box-w52n", true]]) && w52.idAfter === "box-w52n" && !moved.test(String(w52.toasts || "")) && !/이어서 열었어요/.test(String(w52.toasts || "")),
    "W52 ★ 기록으로 이은 새 박스(mode=resume)를 같은 화면이 이어받는다(옮겨 가지 않음 · 알림 없음) — 종전엔 알림과 함께 다시 그렸다", { resumed: w52.resumed, routed: w52.routed, sameWrap: w52.sameWrap, rekeyed: w52.rekeyed, id: w52.idAfter, toasts: w52.toasts });
  check((w52.afterResume || {}).warm && (w52.afterResume || {}).frame && !(w52.afterResume || {}).term && /session=box-w52n(&|$)/.test(String(w52.frameSrc || "")) && w52.barAfter === false && w52.inputShown === true,
    "W52 이어받은 직후 — 새 박스의 터미널을 숨겨 붙이고 대화창에 머문다 · 바닥 단추 줄이 걷히고 입력칸이 선다", { afterResume: w52.afterResume, frameSrc: w52.frameSrc, bar: w52.barAfter, input: w52.inputShown });
  check((w52.after || {}).term && !(w52.after || {}).warm && w52.termAt > 0 && w52.prior === 1,
    "W52 ★ 기다릴 말이 없으니 하네스가 그린 순간 터미널로 넘어간다 · 이전 대화는 한 번만", { after: w52.after, termAt: w52.termAt, prior: w52.prior });
  check(w53.resumed === 1 && w53.routed === "box-w53n" && (w53.rekeyed || []).length === 0 && w53.idAfter === "box-w53",
    "W53 서버가 대화 없는 새 세션을 만들었으면(mode=fallback) 이어받지 않는다 — 화면의 대화가 그 세션 것이 아니다 · 종전대로 옮겨 간다", { routed: w53.routed, rekeyed: w53.rekeyed, id: w53.idAfter });
  check(w54.hasBtn && w54.saidBefore === 1 && /못 닿고 있어요/.test(String(w54.qBefore || "")),
    "W54 전제(배선) — 오래 못 닿는 세션의 대기 말풍선에 [이어서 열기] 가 선다", { hasBtn: w54.hasBtn, said: w54.saidBefore, q: w54.qBefore });
  check(w54.routed === null && w54.sameWrap && Js(w54.rekeyed) === Js([["box-w54", "box-w54n", true]]) && w54.idAfter === "box-w54n" && !moved.test(String(w54.toasts || "")),
    "W54 ★ [이어서 열기] 가 새 id 를 만들어도 옮겨 가지 않는다(같은 화면 · 알림 없음 · onRekeyed 한 번)", { routed: w54.routed, sameWrap: w54.sameWrap, rekeyed: w54.rekeyed, id: w54.idAfter, toasts: w54.toasts });
  check((w54.afterRestore || {}).frame && /session=box-w54n(&|$)/.test(String(w54.frameSrc || "")) && w54.saidAfter === 1 && /전달 대기 중/.test(String(w54.qAfter || "")) && !/못 닿고/.test(String(w54.qAfter || "")),
    "W54 대기하던 말풍선은 그대로 한 번 · «전달 대기» 로 바뀐다 · 액자는 새 세션의 것", { afterRestore: w54.afterRestore, frameSrc: w54.frameSrc, said: w54.saidAfter, q: w54.qAfter });
  check((w54.after || {}).term && w54.said === 1 && w54.prior === 1,
    "W54 그 말이 들어간 뒤 터미널로 · 말도 이전 대화도 한 번씩", { after: w54.after, said: w54.said, prior: w54.prior });
  check(w55.hasBtn && w55.routed === null && w55.sameWrap && (w55.rekeyed || []).length === 0 && w55.idAfter === "box-w55" && !moved.test(String(w55.toasts || "")) && w55.revivedBefore === false && w55.revivedAfter === true,
    "W55 ★ [이어서 열기] 가 같은 id 로 다시 띄웠으면 옮겨 가지 않는다(알림 없음 · «방금 되살렸다» 를 셸에 알림) — 종전엔 «세션을 다시 띄웠어요» 와 함께 다시 그렸다", { routed: w55.routed, sameWrap: w55.sameWrap, rekeyed: w55.rekeyed, toasts: w55.toasts, revived: [w55.revivedBefore, w55.revivedAfter] });
  check((w55.after || {}).frame && w55.said === 1, "W55 같은 화면이 터미널을 다시 붙이고 대기하던 말은 한 번", { after: w55.after, said: w55.said });
  check(w56.hasBtn && w56.routed === "box-w56n" && (w56.rekeyed || []).length === 0 && /새 대화로 열었어요/.test(String(w56.toasts || "")),
    "W56 [이어서 열기] 가 새 대화로 열렸으면(fresh) 이어받지 않는다 — 종전대로 알림과 함께 옮겨 간다", { routed: w56.routed, rekeyed: w56.rekeyed, toasts: w56.toasts });
  const w57 = R.w57 || {};
  check(w57.hasBtn && w57.routed === "box-w57n" && (w57.rekeyed || []).length === 0 && w57.idAfter === "box-w57",
    "W57 [이어서 열기] 가 대화 고르기 화면으로 열렸으면(picker) 이어받지 않는다 — 사람이 다른 대화를 고를 수 있다 · 종전대로 옮겨 간다", { routed: w57.routed, rekeyed: w57.rekeyed, id: w57.idAfter });
}
{
  //  G — 겹친 읽기 가드의 배선(소스 글). 런타임으로 못 잡는 갈래를 한 글자도 안 빠뜨리게 박아 둔다.
  const scSrc = readFileSync(path.join(ROOT, "web/session-chat.ts"), "utf8");
  const pollBody = scSrc.slice(scSrc.indexOf("  async function poll(): Promise<void> {"), scSrc.indexOf("  function clearAll(): void {"));
  check(pollBody.length > 500
    && /if \(opening\) \{ schedule\(\); return; \}/.test(pollBody)
    && /if \(src !== src0 \|\| loadedTo !== from0\) \{ pokePoll\(\); return; \}/.test(pollBody)
    && /if \(src !== src0 \|\| loadedTo !== 0\) \{ pokePoll\(\); return; \}/.test(pollBody)
    && /warmSwitchIfDelivered\(\);[^\n]*\n\s*schedule\(\);\s*\n\s*\}\s*$/.test(pollBody),
    "G 겹친 읽기 가드 — 다시 여는 중엔 안 읽는다 · 오프셋·지켜보는 곳 둘 다 보고 버린 뒤 곧 다시 읽는다 · 압축 뒤 두 번째 읽기도 · 읽기 끝마다 넘길지 다시 본다",
    pollBody.length);
}

check(!(R.pageErrors || []).length, "E 페이지 오류 없음", R.pageErrors);
console.log(`\nterm-warm-runtime: ${pass} 통과 · ${fail} 실패`);
process.exit(fail ? 1 : 0);
