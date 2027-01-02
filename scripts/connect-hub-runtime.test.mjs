#!/usr/bin/env node
// #6065 가져오기 — 실제 브라우저에서 눌러 본다(apps/builtin/connect/ui/app.ts). 판정 표는 connect-hub-view.test.mjs, 여기는 «눌렀을 때 무슨 일이 나나».
//
//  한 페이지다(2026-12-10 원준 «온보딩 퍼널은 외부 앱 연결과 같게» · «뭐 하나 누르면 목록이 사이드바로 넘어가는 건 맘에 안 든다»).
//  세션 화면 · 브라우저를 세우는 일은 셸이 준다(opts.drive) — 여기서는 가짜를 넣고 «몇 번 · 무엇으로 불렸나» 를 본다.
//
// ── 엣지 표 (행마다 단언 하나 이상) ──────────────────────────────────────────────
//  한 페이지
//   P1   평소 — 띠 없음 · 제목 가져오기 · 수집 · 지식 설정 링크 · AI | 파일 칸 · 쓰던 앱 · 코드 저장소 · 칸 넷 줄 · 겹화살괄호 0 · 옛 이름 0
//   P2   ★ 처음 설정 주소 — 같은 페이지 + 띠 · AI 1 · 앱 연결 1 → [홈으로](주) · 체크(AI ✓ · 파일 지금 · 앱 ✓)
//   P3   ★ AI 0 — 띠 [나중에 할게요](주 아님) · AI 칸 먼저 표시 · 팀이 이어 둔 앱이 있으면 팀 환영 말
//   P4   ★ 평소 주소인데 처음 설정이 남은 사람 — 같은 띠가 선다(두 길이 같은 화면)
//  처음 설정 끝내기
//   F1   ★ [나중에 할게요] → 확인창 → POST 1 · 끝냄 표식 · 곧바로 홈(영상 창 없음)
//   F2   AI 1 · 자료 정리 승인이 남음 · [홈으로] → 승인 창이 먼저 · 끝내기 요청 0
//  여러 개 골라 한 번에
//   S1   ★ 칸을 누르면 체크 · 아래 띠 «2개 한 번에 가져오기» · 다시 누르면 풂 · [선택 해제] → 띠 사라짐 · 맡기기 0
//   S2   ★ [가져오기] → 창 → [시작하기] → 첫 말 = 슬랙 · 덮는 창(지금 할 일 · 차례) · ★ 목록은 그대로 보인다 · 대화는 숨김 · 브라우저 1
//        · 넘김 → 내 차례 · [작게 보기] → 맨 위 한 줄 · 누르면 다시 창 · [AI에게 물어보기] → 대화
//   S3   ★ AI 0 → [1개 가져오기 예약] → 맡기기 0 · AI 가 연결되면 창 없이 이어서 시작
//   S4   ★ 웹에서 넘어온 칸(take) → 창 없이 곧바로 시작 · 꼴이 틀린 열쇠는 버린다
//  웹
//   W1   ★ 브라우저 — 안내 한 줄 · 띠 단추 [앱에서 가져오기] → lively://open?ws=<워크스페이스>&take=slack,notion
//  처음 설정 — AI 칸만 밝힌다(2026-12-11 원준 «AI 부분에만 스포트라이트 · 튜토리얼처럼 · AI 먼저 연결 · 안내도 적당한 위치에»)
//   O1   ★ 처음 설정 · AI 0 — AI 칸만 밝다(띠 · 파일 · 쓰던 앱 · 코드 저장소는 inert) · AI 칸 위 말풍선 하나 · [나중에] → 밝힘만 걷히고 이 화면에 남는다
//   O2   평소 주소(가져오기) · 처음 설정이 남은 사람 · AI 0 — 밝히지 않는다(처음 설정 주소에서만 — 띠는 서도)
//   O3   처음 설정 · AI 1 — 밝히지 않는다
//   O4   ★ 처음 설정 · AI 0 → AI 가 연결되면(창으로 돌아옴) 밝힘이 저절로 걷힌다
//   O5   ★ 파일 걸음(원준 2026-12-14) — 파일을 올려도 저절로 넘어가지 않는다 · [다음] 이 서고 말풍선의 [건너뛰기] 는 걷힌다 · 더 올릴 수 있다 · [다음] 을 눌러야 넘어간다
//   O6   ★ 지난번에 정해 둔 폴더가 있어도 파일 걸음은 보인다(건너뛰지 않는다) · [다음] 이 처음부터 선다
//  데이터베이스도 골라 맡긴다(2026-12-11 원준 «왜 데이터베이스는 선택해서 연결하는 거 안 되나 · 우상단에 체크박스가 없네»)
//   B1   ★ 연결 전 데이터베이스 칸에 체크칸(연결된 칸은 연결됨 그대로) · 앱 칸과 함께 골라 [가져오기] → 첫 말 = 그 데이터베이스 연결
//   B2   ★ 웹 — 고른 데이터베이스 칸을 앱으로 넘기는 열쇠는 db-<종류>(앱이 받는 꼴)
//   B3   ★ 앱 — 웹에서 넘어온 db-<종류> 로 그 칸을 골라 곧바로 시작 · 꼴이 아닌 열쇠(_db)는 버린다
//  상세
//   D1   ★ 연결된 칸 → 한 페이지 상세 · 주소 #/connect/<앱> · 목록은 숨음 · [← 가져오기] → 주소 #/connect · 맡기기 0 · 연결된 AI 칸 → AI 계정 페이지
//   D2   주소 #/connect/_git → 오른쪽 칸
//  차례가 끝나면 도우미를 닫는다(#5999 · 2026-12-14 상민 «연결 완료되면 바로 닫으면 안 됨?») — 서버 판정은 connect-helper-close.test · connect-run.test X
//   H1   ★ 차례가 다 끝나고 조용하면 닫기 문을 한 번 부른다(이번 차례의 세션 id 로) · 닫힌 뒤엔 다시 부르지 않는다 · 그 세션의 대화 · 브라우저를 걷는다 · 끝 칸은 그대로
//   H2   ★ 부르지 않는 때 — 남은 앱이 있다 · 도우미가 일하는 중(세션 목록) · 로그인 넘김 · 물음이 걸려 있다 · 대화를 펴 두었다 / 풀리면 그때 한 번 부른다
//   H3   서버가 «아직 일하는 중»(retry)이면 잠깐 뒤 다시 부르고, 닫히면 멈춘다 · 닫히기 전엔 대화 · 브라우저를 걷지 않는다
//   H4   서버가 거절(403) · 다시 불러도 같다(retry:false) → 한 번으로 끝 / 서버 고장(500)은 다시 부른다 · 횟수 상한에서 멈춘다
//   H5   ★ 닫은 뒤 새 차례 — 닫은 세션 id 를 그대로 주고, 서버가 새 세션을 주면 그 세션으로 대화 · 브라우저가 다시 선다 · 그 차례가 끝나면 새 세션을 닫는다
//   H6   ★ 알리미(도우미의 말) — 닫힌 뒤(대화 기록을 못 읽어도) 마지막 말이 그대로 보인다(빈 칸 · 오류 아님) · 화면이 닫은 뒤엔 말 읽기를 멈추고 쥐고 있던 말을 지우지 않는다
//  ChatGPT 길(#5999 · 2026-12-14 상민 «구글 같은 애가 클로드 커넥터로 되는 것처럼 챗지피티도 · 내가 그걸로 연결하게 하라»)
//   G1   ★ 구글 상세(이미 Claude 로 이어진 앱) ▸ «내 ChatGPT 계정에 연결하기» ▸ [ChatGPT로 연결] → 연결 도우미에게 «구글을 ChatGPT 로 연결해 줘» 가 간다
//        · 상세가 닫히고 창이 선다 · 차례 칸으로 올리지 않는다(이미 이어진 앱이라 올리면 곧바로 끝난 칸이 된다)
//   G2   ★ 대조 — 연결 전 앱(클릭업 · AI 가 맡는 토큰 길) 상세의 [연결] 이 넘기는 말은 종전 그대로(ChatGPT 가 없다)
//   G3   ★ ChatGPT 에만 연결된 구글 — 가져오기 칸이 «연결됨» 이 아니다(그 길은 아직 모으지 못한다) · 상세에 «모으기는 준비 중» 한 줄
//   G4   웹(맡길 세션 없음) — [ChatGPT로 연결] 대신 서버가 준 주소의 [ChatGPT에서 연결 ↗] · 맡기기 0
//  연결 전용 앱도 함께 골라 한 번에(#6531 · 2026-12-17 상민 «아웃룩은 다른 앱이랑 같이 선택해서 자동연결이 안 되고 연결 방법 선택이라 뜬다 · ux 개 안 좋아»)
//   MS6531a ★ Claude 만 연결 — 아웃룩 칸은 체크칸 · 슬랙과 함께 [가져오기] · 아웃룩 차례에 묻지 않고 «아웃룩을 Claude 로» 를 맡긴다 · 상세로 안 간다
//   MS6531b ★ 둘 다 연결 — 슬랙 차례엔 묻지 않는다 · 아웃룩 차례에 창이 묻는다(물음 · 까닭 · [Claude로 연결] [ChatGPT로 연결] · 사람 차례 · 맡기기 그대로 ·
//            칸의 아랫줄 · 걸음 · [AI에게 물어보기] 없음 · 브라우저 자리 말 · 접힌 띠의 말) → [ChatGPT로 연결] → 같은 세션에 «아웃룩을 ChatGPT 로» → 연결되면 끝
//   MS6531c ★ 원드라이브만(둘 다 연결) — 세션이 없어도 창이 서서 묻는다 · 자료 정리 승인 칸 없음 · [Claude로 연결] → 그 계정으로 맡긴다 ·
//            고른 뒤 도우미가 뜨는 동안에도 창이 서 있다(사라졌다 다시 서지 않는다)
//   MS6531d ★ 웹에서 넘어온 아웃룩(ChatGPT 만) — 곧바로 ChatGPT 로 맡긴다 · 상세 · 창 · «가져오기 목록에서 선택해 주세요» 알림 없음
//   MS6531e 다시 로그인이 필요한 아웃룩(Claude 길) — 손볼 칸을 누르면 그 계정으로 곧바로 맡긴다
//   MS6531f ★ 고를 때는 둘이었는데 차례가 오기 전에 하나로 줄었다 — 묻지 않고 남은 계정으로 맡긴다
//   MS6531g 묻는 동안 두 길이 모두 꺼졌다 — 빈 물음에 가두지 않고 건너뛰고 까닭을 알린다(그 앱만이었으면 창이 닫힌다)
//  드롭박스(#6546) — 원드라이브와 같은 연결 전용 앱(Claude 의 Dropbox 커넥터 · ChatGPT 의 Dropbox 앱 · ChatGPT 설치 주소 없음)
//   DB6546a ★ Claude 만 연결 — 드롭박스 칸은 체크칸(아랫줄 «파일 · 폴더») · 슬랙과 함께 [가져오기] · 드롭박스 차례에 묻지 않고 «드롭박스를 Claude 로» · 연결되면 끝
//   DB6546b ★ 상세(renderConnectApp) — «그런 앱이 없어요» 가 아니라 AI 계정 카드 둘(Dropbox 이름 · 설명 · 공식 로고) · 수집 · 도구 칸 없음 ·
//            ChatGPT 칸에 설치 주소 링크 없음 · [ChatGPT로 연결] → 도우미에게 «드롭박스를 ChatGPT 로»
//   G5   ChatGPT 길이 없는 응답(스위치 꺼짐) — 상세에 ChatGPT 칸이 없다
//   G6   ★ 차례 칸 없이 맡긴 창([ChatGPT로 연결] · [AI에게 부탁하기])은 화면을 새로 세워도 다시 선다(같은 세션 · 말을 다시 보내지 않는다)
//        · 사람이 닫았으면 서지 않는다 · 세션이 사라졌으면 서지 않는다 · (대조) 연 적이 없으면 서지 않는다
//  내가 끄는 AI 계정 길 · AI 계정 로그아웃(#5999 · 2026-12-14 상민 «이미 가져오기에선 클로드로 연결돼 있고 이거 해제 왜 못하냐 · 다시 로그인 눌러도 해제는 안 되네»)
//   K1   ★ Claude 로만 이어진 구글의 서랍에 [연결 끊기] 가 선다(종전엔 숨어 있었다) · 누르면 확인 창이 잃는 것(앞으로 모으지 않는다)과 남는 것(모은 자료 · Claude 안의 연결)을 말한다
//        · [취소] → 보내지 않는다 · 서랍 그대로
//   K2   ★ 확인 → POST /api/ui/me/connect/route {app:"google", provider:"claude", enabled:false} · 상세가 닫히고 칸이 «연결됨» 이 아니다 · «껐어요» · 로그인 정보 해제 문은 부르지 않는다
//   K3   ★ 끈 뒤 그 앱 상세 — «더 보기» 가 펴져 있고 «내가 꺼 둔 길이에요» + [다시 켜기] · 누르면 {enabled:true} · 칸이 다시 «연결됨»
//   K4   ★ 계정 연결(OAuth)과 ai 길이 둘 다 있으면 종전 해제가 먼저다 — 확인 창 글도 종전 그대로(«… 연결을 해제할까요?» · 로그인 정보가 지워집니다) · ai 길을 끄는 문은 부르지 않는다
//   K5   끊을 것이 없는 연결된 칸(라이블리 앱으로 모으는 중 · 내 로그인 정보 없음 · ai 길 없음)에는 [연결 끊기] 가 서지 않는다(종전)
//   K7~K10 슬랙(#6709) — 서버가 정한 범위로 끊는다: 봇 수집만 남은 상태도 끊는다 · 관리할 수 없으면 까닭만 · 남의 연결이 있으면 내 것만 · 옛 서버는 종전 해제
//   K6   다시 로그인이 필요한 Claude 길(손볼 것)의 서랍에도 [연결 끊기] 가 선다 — 로그인을 고치기 전에 끌 수 있다
//   L2   ★ AI 계정 화면 — 로그인된 계정 칸에 [로그아웃] · 로그인돼 있지 않은 칸에는 없다 · 누르면 확인 창(새 세션 · 자료 가져오기 · 자료 정리가 멈춘다) · [취소] → 보내지 않는다
//   L3   ★ 확인 → POST /api/ui/me/ai-accounts/logout {harness:"claude"} · 칸을 다시 그린다(그 칸의 [로그아웃] 이 사라진다) · 이 화면의 AI 줄도 다시 읽는다
//  연결 도우미의 창이 뜨고 · 닫히고 · 다시 이어지는 때(#5999 · 2026-12-15 상민 «유저한테 도우미 세션은 없는 거임 · 가져오기 화면에서 보여야지» ·
//   «가져오기 열 때 도우미 띄운다고? 낭비» · «닫힌 후에도 사람이 재개했을 때 … 이도저도 못하는 상황 만들지 말고 도우미가 알아서 잘 떠서 계속 이어 가게»)
//   사양(행위): ① 가져오기를 여는 것만으로 도우미를 새로 시작하지 않는다 — 이미 떠서 일하는 중(화면에 질문 포함)이거나 이 컴퓨터의 그 세션 브라우저가
//    사람에게 넘어와 있을 때만 그 세션의 연결 창을 세운다(같은 세션 · 말을 다시 보내지 않는다 · 이 화면이 시작하지 않은 도우미여도).
//    ② 차례 없는 연결은 도우미가 쉬는 채(넘김 · 물음 · 맡기는 중 아님)로 잠깐(30초) 이어지면 화면이 닫아 달라고 부르고, 사람이 그 창을 닫으면
//    쉬는 도우미는 바로 닫아 달라고 부른다(일하는 중이면 닫지 않는다). ③ 연결이 끝나지 않았는데 도우미가 닫혔으면 창은 «도우미가 쉬고 있어요» —
//    마지막 말 · 하던 일 · [이어서 하기] · 닫기. 브라우저는 치우지 않는다. [이어서 하기] 나 사람이 누른 [완료] 가 도우미를 다시 불러 같은 연결을 잇는다(한 번만).
//   도우미 · 세션 목록 · 넘김은 셸이 준다(drive.helper · alive · busy · watch · unheard) — 여기서는 가짜가 그 값을 정한다(mkDriveX).
//   뜨는 때
//   RA1  ★ 살아 있는 도우미가 일하는 중(이 화면이 시작하지 않았다) → 그 세션의 연결 창(대화 · 브라우저)이 선다 · 맡기기 0 · 차례 칸 없음
//   RA2  ★ 쉬는 중이지만 넘김 상태 → 선다(화면을 열 때 이미 넘김) · 화면이 열려 있는 동안 넘김이 뜨면 곧 선다(셸의 알림 — 살핌 간격을 기다리지 않는다)
//   RA3  세우지 않는다 — 도우미 없음 · 쉬는 중이고 넘김 없음 · 모름(일하는지 모르고 넘김 없음) · 화면이 닫은 세션 · 처음 설정 화면 · 이미 다른 연결 창이 열려 있음 ·
//        차례가 살아 있음(접힌 띠가 먼저) · 다리에 새 함수가 없음(옛 셸) · 웹(다리 없음) / 어느 경우에도 맡기기 0 · (대조) 같은 장면에서 다른 세션이 일하면 선다
//   RA4  ★ 사람이 닫은 뒤 — 화면이 열려 있는 동안 같은 사정(일하는 중 · 그때 떠 있던 넘김)으로 다시 서지 않는다 · 화면을 새로 세웠을 때 넘김이면 다시 선다 ·
//        새로 세웠어도 일하는 중뿐이면 서지 않는다 · 닫은 뒤 새로 뜬 넘김이면 열려 있는 화면에서도 선다 · 일하는 도우미는 닫아 달라고 부르지 않는다
//   닫는 때
//   RB1  ★ 차례 없는 연결 — 쉬는 채로 30초 직전엔 부르지 않는다 · 직후에 한 번 부른다(이번 세션 id) (경계)
//   RB2  ★ [완료] 직후(넘김이 방금 걷힘) — 깨우는 틈(8초)에도 · 걷힌 뒤 30초 전에도 부르지 않는다(걷힌 때부터 다시 잰다) · 일하는 중이면 부르지 않고 쉬기 시작한 때부터 30초 ·
//        물음이 걸려 있으면 부르지 않는다 · 일하는지 모르면 부르지 않는다
//   RB3  서버가 «아직 일하는 중»(retry) → 잠깐 뒤 다시 부르고 닫히면 멈춘다 · 닫히기 전엔 대화를 걷지 않는다
//   RB4  ★ 사람이 창을 닫았다 — 쉬는 중: 바로 한 번 부른다 / 일하는 중: 부르지 않는다(기다려도) / 넘김 중: 부르지 않는다 / 방금 [완료] 를 눌렀다: 부르지 않는다 /
//        일하는 중에 닫은 창은 새 넘김으로 다시 서고(말을 다시 보내지 않는다) 같은 연결이다(그 뒤의 이어 하기가 처음 맡긴 말을 안다)
//   RB5  차례 있는 연결은 종전 그대로(H1~H5) — 차례가 도는 중에는 도우미가 쉬어도 30초 규칙으로 닫지 않는다 /
//        이어받은 도우미(이 화면이 맡기지 않았다)는 쉬어도 · 창을 닫아도 화면이 닫아 달라고 부르지 않는다(남의 차례의 칸 사이일 수 있다 — 서버 정비가 맡는다)
//   닫힌 뒤
//   RC1  ★ 화면이 닫은 뒤 — 창은 그대로 · «쉬고 있어요»([이어서 하기] · 닫기) · 대화는 걷힌다 · ★ 브라우저는 치우지 않는다 · 마지막 말이 보인다 · 오류 알림 없음
//   RC2  ★ 서버가 닫은 뒤(세션 목록이 «멈춤») — 같은 상태 · 브라우저 그대로 / 방금 맡긴 세션의 «멈춤» 은 믿지 않는다(떠 있는 것을 본 뒤 · 맡긴 지 한참이면 믿는다)
//   RC3  ★ [이어서 하기] → 맡기기 한 번 · 말 = 처음 맡긴 말 + 이어 하기 한 줄 · 세션 id = 닫힌 세션 · 새 세션의 대화 · 브라우저로 다시 선다 · 겹쳐 눌러도 한 번
//   RC4  ★ 사람이 [완료] 를 눌렀는데 전하지 못했다 → 화면이 받아(알림 없음) 저절로 이어 간다 · 겹쳐 와도 한 번 · 이어 간 뒤 옛 세션의 늦은 알림도 받는다(다시 맡기지 않는다) ·
//        다른 세션의 것은 받지 않는다 · 멈춘 줄 모르던 도우미여도 이어 간다 · [못 해요] 는 받되 다시 맡기지 않는다(쉬는 중)
//   RC5  ★ 다시 열었을 때 «쉬는 중» 유지 — 창 · 마지막 말 · 브라우저가 다시 서고 대화는 서지 않는다 · 저절로 다시 시작하지 않는다(맡기기 0) /
//        세션이 목록에서 사라졌어도(서버가 닫았다) 끝나지 않은 연결은 쉬는 중으로 남는다
//   RC6  그만두기 — 쉬는 창을 닫으면 그 연결의 기억을 지운다: 다시 열어도 창이 없다 · 늦은 [완료] 를 받지 않는다(셸이 종전 알림) · 닫기 문을 또 부르지 않는다
//   RC7  로그인한 AI 가 없다(ai:false) → 종전 «AI 계정을 먼저» 알림 · 쉬는 중 그대로 / 맡기기 실패 → 까닭 한 줄 · 쉬는 중 · 다시 누르면 다시 맡긴다(되면 선다)
//   RC8  ★ 차례 있는 연결 — 차례 도중 도우미가 멈추면 쉬는 중(차례 목록은 그대로 · 접힌 띠도 그렇게 말한다) · [이어서 하기] → 말 = 지금 칸의 말 + 한 줄 · 새 세션으로 선다
//   RC9  새로 들인 값이 비었을 때 — 기억한 말이 없다(이 화면이 맡긴 적 없는 도우미) → 이어 하기의 말 = 앱을 정하지 않은 말 + 한 줄 /
//        다리에 새 함수가 없다(옛 셸 · alive · helper · unheard 없음) → 화면이 닫은 뒤의 쉬는 중 · 이어 하기는 그대로 된다(사라진 세션은 종전대로 걷는다 — G6)
//   RC10 ★ 세션 행이 목록에서 사라졌다(그 컴퓨터가 끊겼다) — 잠깐이면 그대로 · 1분 이어지면 쉬는 중(브라우저 그대로) / 그사이 돌아오면 처음부터 다시 센다
//   RC11 ★ 이어 하기의 말에 앞 도우미의 마지막 말이 실린다(말로 묻고 닫힌 도우미의 물음이 사라지지 않는다) / 차례 없는 연결의 머리말은 «멈춤» 이 아니다 · 차례 있는 연결은 «잠시 멈춤»
//   RC12 ★ 가져오기를 열기 전에 도우미가 넘김을 남기고 닫혔다 → 쉬는 중으로 선다(맡기기 0 · 대화 없음 · 브라우저 있음) · [완료] → 그 연결의 말로 이어 간다 ·
//        그만두면 다시 서지 않는다 / 맡긴 말을 모르면(빈 값) 앱을 정하지 않은 말
//  앱이 바뀌면 앞 일의 상태를 걷는다 · 차례 없는 연결의 ✕(2026-12-17 상민 «앱이 바뀌면 상태가 그대로 유지되면 안 되는 거 아닌가» · «닫고 진행상황확인 화면으로 바꿀 수 있어야»)
//   AP1  ★ 앞 일(RDS)의 물음을 건 도우미에 다른 앱을 맡김 — 맡기는 동안 · 맡긴 뒤 그 물음 0(늦게 온 목록에 섞여도) · 맡기기 전 브라우저 걷기(reset) · clearAsks ·
//        빈 탭 위 «○○ 여는 중이에요» · 새 일의 물음은 보인다(내 차례)
//   AP2  ★ 한 차례 안의 다음 칸(앞 칸 건너뜀) — 같은 도우미에 맡기기 전에 걷는다 · 앞 칸의 물음이 사라진다 / 첫 칸(새로 연 세션)은 걷지 않는다
//   AP3  세션을 모른 채 맡겼는데 떠 있던 도우미가 받았다 → 맡긴 뒤 걷는다(맡긴 때 기준) · 새로 열었으면 걷지 않는다 · 차례 없는 말([AI에게 부탁하기])은 걷지 않는다
//   TK1  ★ 차례 없는 연결 — ✕ 가 선다 · 누르면 진행 화면(지금 할 일 = 맡긴 일 · [AI에게 물어보기]) · 넘김 · 물음은 내 차례 · [AI에게 물어보기] 로 대화 ·
//        창을 새로 세우면 종전대로 대화가 먼저 · 이어받은 도우미 창에도 ✕(이름 «AI에게 부탁한 일») · 말을 다시 보내지 않는다
//   빨강 증명(2026-12-15): 고치기 전 소스(SRC_ROOT=<origin/main 을 푼 폴더>)로 RA1~RB4 · RC1~RC9 17행이 빨강(RB5 는 종전 동작을 지키는 행이라 앞뒤 모두 초록).
//    가드마다 한 줄씩 깬 변이(복사한 나무에서)로 행을 짚었다 — 닫은 세션 · 처음 설정 · 열린 창 · 쉬는 중/모름 가드 → RA3 / 사람이 닫은 창 · 새로 세움 예외 → RA4 /
//    «잠깐» 25초 · 40초 → RB1 / 모르면 쉬는 것으로 · 넘김 · 물음 중에도 센다 → RB2 / 창 닫기의 일하는 중 · 방금 [완료] · 넘김 가드 → RB4 / 이어받은 도우미도 닫는다 → RB5 /
//    쉬는 창이 브라우저를 치운다 → RC1 · RC2 외 / 방금 맡긴 세션의 멈춤을 믿는다 → RC2 / 겹침 가드 제거 → RC3 · RC4 / 늦은 [완료] 기억 제거 · [못 해요] 에도 다시 맡김 → RC4 /
//    다시 열면 쉬는 창을 안 세움 · 사라진 세션의 연결을 걷음 → RC5 / 그만둬도 기억을 남김 → RC6 / ai:false 를 성공처럼 · 실패 까닭을 버림 → RC7 / 차례 있는 연결은 쉬는 중이 아님 → RC8 /
//    이어 하기 한 줄을 안 붙임 · 닫힌 세션 id 를 안 줌 → RC3 · RC4 · RC8 · RC9.
//  페이지가 새로 실린 뒤 — 하던 가져오기가 이어진다(#6518 · 2026-12-17 상민 «아직 연결 시작 안 한 앱이 남았는데 … 재시작되니까 연결 화면도 닫히고 연결 화면으로 가는 버튼도 사라져 있음»)
//   사양: 페이지가 새로 실려도(앱 업데이트 재시작 · 새로고침) 차례 · 맡겨 둔 도우미 · 창 모양이 그대로 서고, 남은 앱을 이어서 맡긴다. 새 페이지 = 새 모듈 판 + 같은 저장소(reborn).
//    앞 판은 «갑자기 내려간» 것으로 친다(kill — 화면을 내리는 길이 적는 값에 기대지 않는다). 꼴 · 검사의 표는 hub-run-store.test S1~S11.
//   RS0  페이지가 내려갈 때(pagehide) 마지막 값을 적는다 — 떠 있는 것을 본 도우미(화면을 다시 그리지 않는 변화)가 멈춰 있으면 다시 뜬 앱에서 곧바로 쉬는 중
//   RS1  ★ 신고 그대로 — 창을 크게 편 채 [슬랙 하는 중 · 노션 아직] → 창 · 차례 그대로 · 맡기기 0 · 같은 세션의 화면 · 브라우저 → 접으면 띠 → 슬랙이 끝나면 노션을 같은 도우미에게
//   RS2  띠로 접어 둔 채 → 띠 · [열기] → 같은 세션의 창 / 창을 편 채 다른 화면에 가 있다(화면 내림) → 띠
//   RS3  ★ 다시 뜨는 사이 도우미가 닫혔다 → 쉬는 중(차례 그대로 · 저절로 다시 맡기지 않음) → [이어서 하기] → 지금 칸의 말 + 한 줄 · 닫힌 세션 id
//   RS4  ★ 첫 지시를 맡기는 도중(세션을 아직 못 받음)에 내려갔다 → 슬랙부터 다시 맡기고 창이 선다(막다른 차례가 아니다)
//   RS5  같은 기기의 다른 사람 → 되살리지 않고 지운다 / RS6 다 끝난 차례 → 되살리지 않고 지운다 / RS7 웹(도우미 없음) → 되살리지 않고 그대로 둔다
//   RS8  저장 차단(읽기 · 쓰기 · 지우기가 던진다) → 가져오기는 메모리로 그대로 돈다 · 새 페이지는 빈 화면(죽지 않는다)
//   RS9  띄워 둔 동안 — 같은 값은 1분 안에 다시 쓰지 않는다 · 바뀐 값(창을 접음)은 곧바로 · 1분이 지나면 적은 때를 새로 한다
//   ⏱ 1분 넘는 기다림(RS3 · RS9)은 기다리지 않고 Date.now 만 민다 — 가상 시계라도 그동안 도는 살핌(3초) · 다시 읽기(8초)가 실제 시간을 먹어
//     파일당 45초 예산에 걸렸다(CI 실측 47.0s · 2026-12-17). 다시 읽기는 창 포커스로 부른다(같은 reloadTiles 길).
//   RS10 (#6498 코드 저장소 칸) 깃허브 계정 연결 뒤 저장소 고르기를 기다리는 채 다시 떴다 → 그대로 내 차례 · [저장소 선택하기] · 노션을 열지 않음 ·
//        고르는 창을 저절로 다시 띄우지 않음 → [나중에 고르기] → 노션으로 간다
//  AI 로그인 차례 — AI 계정 길의 앱(#5999 · 2026-12-15 상민 «ai커넥터로 연결하는앱을 가져오기에서 연결할때는 해당 ai 서버로그인안돼있으면 하는 플로우 추가해»)
//   LG1  ★ 중앙 없음 · 컴퓨터 있음 · 구글(Claude 길) → 시작 창이 까닭을 말한다 · 차례 [Claude 로그인, 구글] · 맡기기 0 · 그 AI 의 로그인 칸만 펴진다(로그인 시작 1) ·
//        «내 컴퓨터에는 이미 로그인돼 있지만 …» · 서버 · 중앙 · 세션 · 토큰이라는 말 0 → 로그인되면 누르지 않아도 구글이 맡겨진다(1) · 연결 확인 1 · AI 목록은 페이지로 돌아온다
//   LG2  ★ 둘 다 없음(평소) → «AI 계정부터» 로 막지 않고 로그인 차례가 선다(컴퓨터 얘기는 하지 않는다) → 로그인되면 구글 · 함께 고른 토큰 앱(클릭업)이 이어진다
//   LG3  중앙 있음 → 종전 그대로([구글] · 로그인 시작 0)
//   LG4  ★ 모름(null) → 강요하지 않는다 — 종전 그대로
//   LG5  ★ Claude 길 앱 둘 → 로그인 차례는 하나
//   LG6  ★ Claude 길 차례 도중 상세의 [ChatGPT 로그인하기] → [Claude 로그인, 구글, ChatGPT 로그인] · 각 로그인 뒤에 제 일만 맡긴다
//   LG7  ★ 로그인을 건너뜀 → 구글만 «로그인하면 이어서 할 수 있어요» 로 남고 클릭업은 간다(오류 아님) → 구글을 다시 고르면 로그인 차례가 다시 선다 / 구글뿐이면 창이 닫힌다(«다 가져왔어요» 없음)
//   LG8  ★ 다른 화면에 갔다 옴 → 접힌 띠 → 열면 하던 로그인을 잇는다(새로 띄우지 않는다) / 그사이 로그인했으면 누르지 않아도 구글로 간다
//   LG9  ★ 로그인 실패 → 차례는 그대로 · [다시 시도] → 새로 띄운다 → 되면 구글로 간다
//   LG10 AI 길이 아닌 앱(토큰 길)만 → 로그인 차례 없음
//   LG11 ★ 자료 정리 승인이 함께 → 로그인이 먼저(로그인 → 승인 → 구글)
//   LG12 ★ 상세 — Claude 칸의 [Claude 로그인하기] · ChatGPT 칸의 [ChatGPT 로그인하기] → 다른 창을 열지 않고 로그인 차례 → 그 연결로 이어진다.
//        서버가 needs 를 안 줘도(확인한 적 없음 · 옛 서버) 같다 / 중앙에 있으면 종전 [ChatGPT로 연결]
//   LG13 ★ 처음 설정 · AI 0 → 종전 흐름(예약 · AI 칸)이 먼저 → 컴퓨터에 로그인하면 이어서 시작하되 로그인 차례가 앞선다
//   LG14 웹 → 종전대로 앱으로 넘긴다(로그인 차례는 앱이 세운다)
//  AI 로그인 흐름 — 필요할 때마다(#5999 · 2026-12-15 상민 «이 클로드 챗지피티 중앙(증류)로그인 플로우를 가져오기 앱 내에 구현해놓고 필요할때마다 그 플로우를 유저가 타게 해줘»)
//   FL1  ★ 두 걸음 다 필요(주소로 옴) → ① 로그인 → 서버가 여전히 필요하다고 하면 ② 자료 정리 승인이 저절로 → 둘 다 끝나면 «다 됐어요» · 걸음 표시 둘 · 도우미에게 맡기기 0
//   FL2  ★ ①만 — 로그인한 뒤 서버가 «이 사람에게 필요 없다» 고 하면 ②는 보이지도 않는다
//   FL3  ②만(로그인은 돼 있다) → 승인 칸이 곧바로 · 로그인 시작 0
//   FL4  ★ 둘 다 됨 → «다 됐어요» · [닫기] → 창이 닫히고 주소도 걷힌다
//   FL5  ★ 곧 끝남 + 로그인돼 있음 → ①을 다시 · 날짜를 말한다 · 서버가 «로그인됨» 이라 해도 새로 로그인하기 전에는 끝이 아니다 · 실패로 끝나면(종료 코드 1) 끝이 아니다 → 새로 되면 끝 ·
//        같은 알림을 다시 누르면 또 시키지 않는다
//   FL6  이미 끝남(서버도 로그인 없음) → 까닭에 날짜와 «멈췄어요»
//   FL7  ★ 까닭 없음 → 같은 흐름이 말만 다르게 선다(모르는 까닭은 주소를 읽을 때 버린다 — central-login.test) · 모르는 AI 는 PC4
//   FL8  ★ 이어서 할 앱 — 있으면 그 앱의 차례로(맡기기 1 · 주소 걷힘) / 모르는 앱 → «다 됐어요» / 이미 이어진 앱 → 그 앱의 상세
//   FL9  ★ 도중에 닫고(새로 고침) 같은 주소로 → 남은 걸음부터(로그인은 했으니 승인)
//   FL10 ★ 자료 정리 현황을 못 읽음 → 같은 창에서 다시 확인할 수 있다
//   FL11 ★ 웹(도우미 없음) — 같은 흐름이 된다 · 앱이 있으면 그 앱의 상세로 · 상세의 [Claude 로그인하기] 도 이 흐름
//   FL12 ★ 직접 [연결]은 작은 칸만 · AI 계정 표의 [다시 로그인]은 공통 창을 유지한다 · 그 표에 자료 정리에만 쓰는 로그인은 없다(#6830)
//   FL14 ★ 어느 AI 인지 모르는 알림(login=auto) → 승인이 필요한 AI 로 · 쓰는 AI 가 ChatGPT 뿐이면 ChatGPT 로
//   FL15 ★ 주소에서 지정된 앱은 상세로 안내한다. 화면에서 누른 연결만 차례로 시작한다.
//   FL16 ★ 뒤로 가기 — 끝낸 뒤 주소는 바꿔치기다(기록이 늘지 않는다) · 같은 주소가 다시 들어와도 방금 마친 로그인을 또 시키지 않는다(ends 없음) · 사람이 [다시 로그인] 을 누르면 시킨다
//   FL17 ★ ChatGPT 는 아직 모으지 않는다 — 까닭에 «모으기» 를 말하지 않는다
//   PC6  Claude · ChatGPT 가 아닌 AI(이 서버에 있다) → 종전 띠 — 까닭 · 그 줄 아래 로그인 칸 · 마치면 «마쳤어요»(로그인 창은 서지 않는다)
//   FL13 로그인을 건너뛰면 창이 닫히고 «다 됐어요» 라고 하지 않는다 / 승인만 건너뛰면 나중에 해도 된다고 말한다
//  자동으로 가져올 폴더
//   A1   ★ 데스크톱 — 정해 둔 폴더 줄 · [폴더 고르기] → 고르기 창 → 묻는 창(자동이 기본) → [가져오기] → 훑고 읽고 올린다(경로 = 폴더 이름/…) · [그만 가져오기] → 뺀다
//   A2   웹 — 앱에서 정할 수 있다는 한 줄
//
//  크롬이 없는 면에서는 건너뛴다(app-gate-modal.test.mjs 와 같은 규약).
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { buildSync } from "esbuild";
import { CONNECT_CSS, livelyNames } from "./app-ui-load.mjs";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

let pass = 0, fail = 0;
//  (#6509) 이 파일은 여러 몫으로 돈다 — 기본(main · 이 파일을 바로 돌릴 때) · 도우미 창 RA·RB·RC·RS(helper: connect-hub-helper-runtime.test.mjs) ·
//   [못 해요] DH1~DH5(decline: connect-hub-decline-runtime.test.mjs) · DH6~DH11 · DHQ(decline-edge: connect-hub-decline-edge-runtime.test.mjs).
//   몫마다 파일이 HUB_PART 를 정하고 이 파일을 부른다.
//   한 파일로는 CI 파일당 예산(45초 · run-tests --budget)을 자주 넘었다 — 병렬 묶음 뒤쪽에 놓이면 46~51초(2026-12-17 · main 머지 큐 포함 최근 10건 중 4건).
//   DH 는 도우미가 일하는 창을 연 채 가상 시간을 오래 보내는 장면이라 가상 1초당 CI 시간이 다른 장면의 몇 배다(DH 12행 한 파일이 CI 27~45초) — 둘로 나눴다.
//   하네스(가짜 서버 · 가짜 도우미 · 페이지)는 하나이고 몫마다 장면(step)과 행(t)만 고른다. 몫은 장면 열쇠 · 행 이름의 머리로 가른다(행 «RC4» ↔ 장면 «rc4»).
//   ⚠ 새 장면 · 행은 머리가 같은 묶음의 몫으로 간다 — 새 머리는 기본 몫이다.
//   (#6324) 가져오기 AI 로그인의 겹침 표(OV · ov…)와 «로그인은 한 팝업에서» 장면(LN · ln…)은 login 몫(connect-hub-login-runtime.test.mjs)이다 —
//   기본 몫에 두면 CI 44~49초로 예산을 넘었다(2026-12-20).
//   처음 설정의 로그인 차례(FL · fl…)와 로그인 칸(LG · lg…)은 flow 몫(connect-hub-flow-runtime.test.mjs)이다 — #6584 장면이 더해진 뒤 기본 몫이 CI 46초였다(2026-12-20).
//   (#6578) 팀 랜딩 온보딩 장면(TL · tl…)은 team 몫(connect-hub-team-runtime.test.mjs)이다 — 기본 몫이 다시 머지 큐에서 CI 45~53초였다(2026-12-21).
//   TL 여섯 장면이 기본 몫 시간의 절반 남짓이다. TL0 은 p2 장면(처음 설정 화면)을 기준으로 견주므로 team 몫은 p2 장면도 돌린다(P2 행은 기본 몫 그대로 — SHARED_STEPS).
//   도우미 닫기 장면(H · h…)은 helper 몫이다 — 닫기 재시도(HELPER_CLOSE_RETRY_MS)를 여러 번 기다리는 장면이라 기본 몫 가상 시간의 5분의 4였고,
//   그동안 화면의 폴링이 계속 돌아 CPU 가 모자란 러너에서 기본 몫 실제 시간의 5분의 1 남짓이었다(2026-12-21).
const hubPartOf = (key) => (/^dh[1-5]$/.test(key) ? "decline" : /^dh[6-8]$/.test(key) ? "decline-edge" : /^dh/.test(key) ? "decline-late" : /^(r[abcs]|h|fp)\d/.test(key) ? "helper" : /^(ov|ln)/.test(key) ? "login" : /^(fl|lg)\d/.test(key) ? "flow" : /^tl\d/.test(key) ? "team" : /^pn\d/.test(key) ? "personal" : "main");
//   (#6584) 개인용 리브 온보딩 장면(PN · pn…)은 personal 몫(connect-hub-personal-runtime.test.mjs)이다.
//  [못 해요] 뒤쪽 장면(DH9~DH11 · DHQ)은 decline-late 몫(connect-hub-decline-late-runtime.test.mjs)이다 — decline-edge 몫이 CI 43~49초로 예산을 넘나들었다(2026-12-21).
const HUB_PART = ["decline", "decline-edge", "decline-late", "helper", "login", "flow", "team", "personal"].includes(process.env.HUB_PART) ? process.env.HUB_PART : "main";
//  다른 몫의 행이 기준으로 읽는 장면 — 그 몫에서도 돈다(행은 제 몫에서만 단언한다).
const SHARED_STEPS = { p2: ["team"] };
const t = (name, fn) => {
  if (hubPartOf(String(name).split(/\s/)[0].toLowerCase()) !== HUB_PART) return;
  try { fn(); pass++; console.log(`ok  ${name}`); }
  catch (e) { fail++; console.log(`FAIL ${name}\n     ${String(e.message).split("\n").slice(0, 4).join("\n     ")}`); }
};
const ROOT = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정)"); process.exit(0); }
const CSS = ["01-base.css", "03-components.css", "34-service-logins.css", "41-onboarding.css", CONNECT_CSS].map((f) => path.join(ROOT, "public/styles", f)).filter(existsSync);
if (!existsSync(path.join(ROOT, "apps/builtin/connect/ui/app.ts"))) { console.log("FAIL U0 apps/builtin/connect/ui/app.ts 가 없다 — 연결 화면이 없다\n\n0 passed, 1 failed"); process.exit(1); }
//  없는 이름(고치기 전 코드의 resetHubRun 등)은 undefined 로 둔다 — 묶기에서 죽지 않고 행마다 빨갛게 떨어지게.
const bundle = buildSync({
  //  hub-upload.ts 는 2026-12-10 에 생겼다 — 고치기 전 나무(SRC_ROOT)에 없으면 빈 것으로 묶는다(묶기에서 죽지 않고 행마다 빨갛게 떨어지게).
  stdin: { contents: (existsSync(path.join(ROOT, "web/v2/hub-upload.ts")) ? "import * as U from './web/v2/hub-upload.ts';" : "const U = {};") + " import * as H from './apps/builtin/connect/ui/app.ts'; import * as C from './web/v2/central-login.ts'; export const openCentralLogin = C.openCentralLogin; export { bgUploadRetry } from './web/v2/bg-upload.ts'; export const renderConnectHub = H.renderConnectHub, HUB_COPY = H.HUB_COPY, resetHubRun = H.resetHubRun, HUB_POLL_MS = H.HUB_POLL_MS, HELPER_CLOSE_RETRY_MS = H.HELPER_CLOSE_RETRY_MS, HELPER_CLOSE_TRIES = H.HELPER_CLOSE_TRIES, NOTE_POLL_MS = H.NOTE_POLL_MS, TALK_QUIET_MS = H.TALK_QUIET_MS, HELPER_LOOK_MS = H.HELPER_LOOK_MS, DECLINE_IDLE_MS = H.DECLINE_IDLE_MS, askedInWords = H.askedInWords, resetHubUpload = U.resetHubUpload; export { state } from './web/core.ts'; export { openConnectRun } from './apps/builtin/connect/ui/run.ts'; export { livWave } from './apps/builtin/connect/ui/team.ts';", resolveDir: ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "HUB", alias: livelyNames(ROOT), write: false, platform: "browser", target: "es2020", logLevel: "silent",
}).outputFiles[0].text;

async function PAGE_MAIN() {
  const R = {};
  //  브라우저 기본 확인 창은 화면을 멈춘다(헤드리스에서는 시험이 통째로 서 버린다) — 가로채 몇 번 불렸나만 센다. 화면은 제 확인 창(confirmDialog)을 쓴다.
  let nativeConfirms = 0; window.confirm = () => { nativeConfirms++; return true; };
  const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
  const J = (o, status) => new Response(JSON.stringify(o), { status: status || 200, headers: { "content-type": "application/json" } });
  const calls = [];
  //  파일 올리기는 XHR 로 나간다 — 가짜로 받아 적는다(putDelay 뒤 200).
  const puts = [];
  let putDelay = 30;
  let putFail = null;   // { n, status } — 다음 n 건을 그 상태로 답한다(5xx = 일시 오류 · 4xx = 다시 보내도 같다)
  window.XMLHttpRequest = class {
    open(m, u) { this.m = m; this.u = String(u); }
    setRequestHeader() {}
    send() {
      const u = new URL(this.u, location.href); puts.push(this.m + " " + u.pathname + u.search);
      const bad = putFail && putFail.n > 0 ? (putFail.n--, putFail.status) : 0;
      setTimeout(() => { this.status = bad || 200; this.responseText = "{}"; this.onload && this.onload(); }, putDelay);
    }
  };
  const APP = (app, label, st, ready) => ({ app, label, app_ready: ready !== false, routes: [{ kind: "app", state: st }], recommended: 0, blocked_before: [] });
  const base = () => ({
    claude: true, codex: false, noAi: false,
    apps: [APP("slack", "슬랙", "connect"), APP("notion", "노션", "connect"), APP("google", "구글", "set_scope"), APP("clickup", "클릭업", "collecting"), APP("linear", "리니어", "ask_admin", false)],
    repos: [{ name: "web", clone_url: "https://github.com/acme/web.git" }, { name: "ops", clone_url: "git@git.acme.test:ops/infra.git" }],
    dbs: [{ name: "main", driver: "postgres", host: "db.internal.example.test" }, { name: "ro", driver: "mysql", host: "ro.cluster-ro-abc123.ap-northeast-2.rds.amazonaws.com" }],
    progress: null, welcomeGetFail: false, finishFail: false,
    hl: { needed: false, harnesses: [] },
    fs: {}, fsDel: [],
  });
  let srv = base();
  const W = "/api/ui/me/welcome", ST = "/api/ui/org/connect-status", GC = "/api/ui/org/github/collect";
  window.fetch = async (url, init) => {
    const u = new URL(String(url), location.href); const p = u.pathname; const post = !!(init && init.method === "POST");
    calls.push({ p, post, body: post ? String(init.body || "") : "" });
    if (p === "/api/ui/app-properties") return srv.developerTools
      ? J({ apps: [{ kind: srv.developerTools === "uninstalled" ? "screen" : "installed", id: "previews", title: "미리보기", status: srv.developerTools }] })
      : J({}, 404);
    //  (#5999) 로그아웃할 수 있나(canLogout)는 서버가 준다 — 로그인된 내 계정일 때만 참(srv.canLogout 을 켠 장면에서만 싣는다).
    if (p === "/api/ui/me/ai-accounts" && srv.aiDown > 0) { srv.aiDown--; return J({ error: "Gateway Timeout" }, 504); }
    if (p === "/api/ui/me/ai-accounts" && srv.deviceReadFails) return J({}, 503);
    if (p === "/api/ui/me/ai-accounts") return J({ accounts: srv.noAi ? [] : [
      { key: "claude", label: "Claude Code", installed: true, loggedIn: srv.claude, ...(srv.canLogout ? { canLogout: srv.claude === true, scope: "isolated", where: "내 홈" } : {}),
        //  (#6237) 켜 둔 내 컴퓨터의 Claude 로그인 — 장면이 srv.claudePc 를 줄 때만 싣는다.
        ...(srv.claudePc !== undefined ? { pc: { loggedIn: srv.claudePc, node: "mac" } } : {}) },
      ...(srv.grok !== undefined ? [{ key: "grok", label: "Grok", installed: true, loggedIn: srv.grok }] : []),
      { key: "codex", label: "Codex", installed: true, loggedIn: srv.codex, ...(srv.codexPc ? { pc: { loggedIn: true, node: "book" } } : {}), ...(srv.canLogout ? { canLogout: srv.codex === true, scope: "isolated", where: "내 홈" } : {}) },
    ], devices: srv.devices });
    if (post && p === "/api/ui/me/ai-accounts/logout") {
      const b = JSON.parse(String(init.body || "{}")); (srv.logouts = srv.logouts || []).push(b);
      if (b.harness === "claude") srv.claude = false; if (b.harness === "codex") srv.codex = false;
      return J({ ok: true });
    }
    //  (#5999) 내 연결 표 — 계정 연결(OAuth)이 있는 장면만 srv.oauth 를 준다.
    if (p === "/api/ui/me/oauth/connectors") return J({ connectors: srv.oauth || [] });
    if (post && p === "/api/ui/me/oauth/disconnect") { (srv.disconnects = srv.disconnects || []).push(JSON.parse(String(init.body || "{}"))); srv.oauth = []; return J({ ok: true }); }
    //  (#6709) 슬랙 끊기의 범위 — 장면이 srv.slackOff 를 줄 때만 답한다(없으면 옛 서버 — 404). 끊으면 슬랙 칸이 «연결 전» 이 된다.
    if (p === "/api/ui/org/slack/disconnect") {
      if (!srv.slackOff) return J({ error: "not found" }, 404);
      const cut = JSON.parse(String(init?.body || "{}"));   // scope 가 없으면 보기만
      if (cut.scope) { (srv.slackCuts = srv.slackCuts || []).push(cut); srv.oauth = []; if (srv.slackOff.scope === "team") srv.apps = srv.apps.map((a) => (a.app === "slack" ? APP("slack", "슬랙", "connect") : a)); return J({ ...srv.slackOff, disconnected: true, stopped: [] }); }
      return J({ ...srv.slackOff, disconnected: false });
    }
    //  (#5999) 내가 끄는 ai 길 — 받은 값대로 그 앱의 그 길을 off · member 로(다시 켜면 연결됨으로) 바꿔, 다시 읽은 화면이 그 상태를 보게 한다.
    if (post && p === "/api/ui/me/connect/route") {
      const b = JSON.parse(String(init.body || "{}")); (srv.routeCalls = srv.routeCalls || []).push(b);
      const hit = (r) => r.kind === "ai" && (b.provider === "chatgpt" ? r.provider === "chatgpt" : !r.provider);
      srv.apps = srv.apps.map((a) => {
        if (a.app !== b.app) return a;
        const routes = a.routes.map((r) => (hit(r) ? (b.enabled ? { kind: "ai", state: "connected", ai_app: r.ai_app, ...(r.provider ? { provider: r.provider } : {}) }
          : { kind: "ai", state: "off", ai_app: r.ai_app, off_reason: "member", ...(r.provider ? { provider: r.provider } : {}) }) : r));
        const rec = routes.findIndex((r) => r.state === "connected");
        return { ...a, routes, recommended: rec >= 0 ? rec : 0, blocked_before: rec > 0 ? [0] : [] };
      });
      return J({ ok: true, app: b.app, provider: b.provider, enabled: b.enabled, changed: true });
    }
    //  (#5999) AI 로그인 칸 — srv.loginFail 이면 그 사유로 실패한 상태를 답한다(없으면 종전처럼 빈 답 = 기다리는 중).
    //   srv.loginState 는 그 답을 통째로 정한다(이미 로그인된 사람의 다시 로그인 — loggedIn 은 처음부터 참이다).
    if (p === "/api/ui/me/ai-login/state" && srv.loginState) return J(srv.loginState);
    if (p === "/api/ui/me/ai-login/state" && srv.loginFail) return J({ step: "failed", error: srv.loginFail });
    //  (#6559) 칸 목록(연결 상태)이 늦다 — 풀어 줄 때까지 불러오는 동안의 뼈대가 선다.
    if (srv.hangStatus && p === ST) await srv.hangStatus;
    if (p === ST && srv.statusDown > 0) { srv.statusDown--; return J({ error: "Gateway Timeout" }, 504); }
    if (p === ST) return J({ prereq: { vault_ready: true, callback_url: srv.callbackUrl ?? null }, can_collect: srv.canCollect ?? true, gateway_url: null, apps: srv.apps });
    if (p === "/api/ui/me/credentials" && srv.credentials) return J({ credentials: srv.credentials });
    if (p === GC && srv.githubCollection) {
      if (!post) return J(srv.githubCollection);
      if (srv.failGitHubSave) { srv.failGitHubSave = false; return J({ error: "잠시 뒤 다시 시도해 주세요." }, 503); }
      if (srv.githubSaveDelay) await sleep(srv.githubSaveDelay);
      const next = JSON.parse(init.body);
      if (next.scope?.repos === "archive") return J({ ok: false, needs_scope: true, message: "저장소를 소유자/저장소 형식으로 입력해 주세요." });
      srv.githubCollection = { ...srv.githubCollection, ...next };
      const github = APP("github", "깃허브", srv.githubCollection.enabled ? "collecting" : "set_scope");
      if (srv.githubCollection.enabled) github.routes.push({ kind: "token", state: "set_scope" });
      srv.apps = [github];
      return J({ ok: true });
    }
    if (srv.personalRepo) {
      if (p === GC + "/options") return J({ key: "repos", unit: "저장소", host: "github.com", can_register: true,
        can_collect: true, options: [{ id: "solo/diary", label: "solo/diary", hint: "비공개", default_branch: "work" }] });
      if (p === "/api/ui/repos") return J({ repos: [], can_register: true, domainmapRepos: [] });
      if (p === "/api/ui/domainmap/repo/create" && post) return J({ id: 17 });
    }
    if (p === GC + "/options" && srv.githubCollection) return J({ key: "repos", unit: "저장소", emptyMeansAll: true,
      options: srv.noRepoOptions ? [] : [{ id: "acme/web", label: "acme/web" }, { id: "acme/docs", label: "acme/docs" }] });
    if (p === "/api/ui/repos") return J({ repos: srv.repos });
    //  개인 폴더 uploads/ — 올린 파일 창이 읽고 지운다. 지우면 목록에서도 빠진다.
    if (p === "/api/ui/terminal/browse") {
      const at = u.searchParams.get("path") || "";
      if (init && init.method === "DELETE") {
        srv.fsDel.push(at); const cut = at.lastIndexOf("/"); const dir = at.slice(0, cut), name = at.slice(cut + 1);
        srv.fs[dir] = (srv.fs[dir] || []).filter((i) => i.name !== name); return J({ ok: true, trashed: 1 });
      }
      return J({ root: "personal", path: at, items: srv.fs[at] || [] });
    }
    if (p === "/api/ui/org/db-sources") return J({ sources: srv.dbs, envSources: [] });
    //  (#5999) 바로 연결 — 허용 화면 주소를 주는 문(앱마다). srv.authz[앱] = 답(없으면 그 앱의 주소) · srv.authzCalls = 부른 기록.
    {
      const AUTHZ = { "/api/ui/org/messenger/install": "slack", "/api/ui/org/github/connect": "github", "/api/ui/me/oauth/connect": "slack", "/api/ui/org/notion/collect/connect": "notion", "/api/ui/org/linear/collect/connect": "linear", "/api/ui/org/google/collect/connect": "google", "/api/ui/org/outlook/connect": "outlook" };
      if (post && AUTHZ[p]) {
        const app = p === "/api/ui/me/oauth/connect" && JSON.parse(init.body || "{}").server === "microsoft" ? "outlook" : AUTHZ[p];
        (srv.authzCalls = srv.authzCalls || []).push({ app, body: (() => { try { return JSON.parse(String((init && init.body) || "{}")); } catch (_) { return null; } })() });
        const a = (srv.authz || {})[app];
        if (srv.authzDelay) await sleep(srv.authzDelay);
        if (a && a.status) return J({ error: a.error || "막혔어요" }, a.status);
        return J(a || { ok: true, authorization_url: "https://" + app + ".example.invalid/authorize?state=x" });
      }
    }
    //  (#5999) 도우미의 말 — 대화 기록 문은 공통 대화 줄(ndjson)을 준다.
    if (/^\/api\/ui\/terminal\/sessions\/[^/]+\/transcript$/.test(p)) {
      srv.trReads = (srv.trReads || 0) + 1;
      if (srv.trDelay) await sleep(srv.trDelay);   // (#6509) 느린 기록 읽기 — 첫 읽기 전에 [못 해요] 를 누르는 장면
      (srv.trQs = srv.trQs || []).push(u.search);
      if (!srv.transcript) return J({ error: "아직 없음" }, 404);
      const all = srv.transcript + "\n";
      const from = u.searchParams.get("from");
      const body = from !== null ? all.slice(Number(from)) : all;
      return new Response(body, { status: 200, headers: { "content-type": "application/x-ndjson", "X-Log-To": String(all.length), "X-Log-Bytes": String(all.length), "X-Session-Uuid": "conv-1" } });
    }
    //  (#5999) 도우미 닫기 문 — srv.closeAns(몇 번째 부름) 가 답을 정한다(없으면 «닫았다»). { status } 면 그 상태로 거절한다.
    if (post && p === "/api/ui/me/connect/close") {
      const body = (() => { try { return JSON.parse(String((init && init.body) || "{}")); } catch (_) { return null; } })();
      (srv.closeCalls = srv.closeCalls || []).push(body);
      const a = typeof srv.closeAns === "function" ? srv.closeAns(srv.closeCalls.length) : srv.closeAns;
      if (a && a.status) return J({ error: a.error || "거절" }, a.status);
      return J(a || { closed: true, session_id: body && body.session_id });
    }
    //  (상민 2026-12-17) 가져오기 칸의 사정 — 도우미가 알린 칸의 끝(ended). srv.turn 이 답을 정한다(없으면 칸 없음). 부른 세션을 적는다.
    if (!post && p === "/api/ui/me/connect/turn") {
      (srv.turnQs = srv.turnQs || []).push(u.searchParams.get("session_id"));
      return J(srv.turn || { step: null, ended: null, hold: false, why: "no-step" });
    }
    //  연결 세션이 건 물음(session_ask_choice) — 가져오는 중 창이 브라우저 아래에 그린다.
    //  (#6584 6판) 온보딩 끝 화면의 유입 설문 — 사람이 누른 선택지를 적는다.
    if (post && p === "/api/ui/me/team-onboarding/survey") {
      const sv = (() => { try { return JSON.parse(String((init && init.body) || "{}")); } catch (_) { return null; } })();
      (srv.surveys = srv.surveys || []).push(sv && sv.choice); return J({ ok: true, choice: sv && sv.choice });
    }
    //  (#6584) 끝 흐름의 채널 고르기 — srv.chans 가 목록이다(없으면 내 슬랙 로그인이 없는 것 · "fail" 이면 못 읽음). 저장은 srv.chanSaves 에 쌓인다.
    if (p === "/api/ui/org/slack/collect/options") return J(srv.chans === "fail" ? { freeform: true, options: [] } : { freeform: false, options: srv.chans || [] });
    if (post && p === "/api/ui/org/slack/collect") {
      (srv.chanSaves = srv.chanSaves || []).push(JSON.parse(String((init && init.body) || "{}")));
      return srv.chanSaveFail ? J({ error: "막힘" }, 500) : J({ ok: true, enabled: true });
    }
    if (p === "/api/ui/org/slack/collect") return J({ me_connected: !!srv.chans, channels: srv.chanSet || "" });
    //  (#6584) 개인용 리브 — srv.pn 이 서버의 상태다(없으면 개인용으로 가입하지 않은 사람). 부른 일은 srv.pnCalls 에 쌓인다. 코드는 code 의 답에만 싣는다.
    if (post && p === "/api/ui/me/personal-liv") {
      const pn = srv.pn; if (!pn) return J({ on: false });
      const b = JSON.parse(String((init && init.body) || "{}")); (srv.pnCalls = srv.pnCalls || []).push(b.action + ":" + b.provider + ":" + b.consent);
      if (pn.down > 0) { pn.down--; return J({ error: "Gateway Timeout" }, 504); }
      if (b.action === "status" && pn.holdStatus) {
        const stale=J({on:true,...pn}); await pn.holdStatus; return stale;
      }
      if (pn.channelStep && !["invite", "code", "disconnect"].includes(b.action)) {
        if (b.action === "prepare" && b.consent) pn.provider=b.provider;
        if (b.action === "findRooms") pn.listing={phase:"checking"};
        if (b.action === "roomStatus") {
          if (pn.problem) pn.listing={phase:"error",error:"확인하지 못했어요."};
          else {
            pn[pn.provider]=true;
            pn.listing={phase:"choose",review:"own",direct:pn.provider==="chatgpt",rooms:[{id:1,name:"기획",private:false},{id:3,name:"고객지원",private:true}]};
          }
        }
        if (b.action==="selectRooms" && b.review==="own" && b.consent) { pn.selected=b.ids; pn.sourceCount=b.ids.length; pn.listing=undefined; }
        return J({ on:true,email:"me@example.test",...pn, connected:{claude:!!pn.claude,chatgpt:!!pn.chatgpt} });
      }
      if (b.action === "useEmail" && pn.receiver?.id === b.receiver) { pn.receiver = undefined; pn.phase = "idle"; }
      if (b.action === "invite") { pn.used = b.receiver; pn.phase = "creating"; }
      if (b.action === "code" && pn.direct) {
        pn.phase = "active";
        return J({ on: true, phase: pn.phase });
      }
      if (b.action === "disconnect") pn.phase = "idle";
      if (b.action === "code") return J({ on: true, phase: "waiting", code: "LIV-0123456789ABCDEF0123" });
      if (b.action !== "status") return J({ on: true, phase: pn.phase });
      return J({ on: true, phase: pn.phase, email: "me@example.test", receiver:pn.receiver, identifyUrl:pn.identifyUrl, direct:pn.direct, channelName:pn.channelName, connected: { claude: !!pn.claude, chatgpt: !!pn.chatgpt } });
    }
    if (p === "/api/ui/me/asks") return J({ asks: (srv.asks || []).filter((a) => !u.searchParams.get("session") || a.session_id === u.searchParams.get("session")) });
    if (p === "/api/ui/me/app-gate") return J({ state: "done", workspace: { id: "11111111-2222-3333-4444-555555555555", name: "ACME" } });
    //  (#6584) 팀 랜딩 온보딩 상태 — srv.team 이 답을 정한다(없으면 대상 아님 · "404" 면 이 창구를 모르는 옛 서버).
    //  (#6584) 온보딩 도구 — srv.teamRunAns 가 답이다(없으면 거절). 끝났다고 답하면 상태도 끝난 것으로 바꾼다.
    if (post && p === "/api/ui/org/team-onboarding/run") {
      srv.teamRuns = (srv.teamRuns || 0) + 1;
      if (!srv.teamRunAns) return J({ error: "리브 앱을 설치해 주세요" }, 409);
      if (srv.teamRunAns.hang) return new Promise(() => {});
      if (srv.teamRunAns.done) srv.team = { ...srv.team, done: true, can_run: false };
      return J(srv.teamRunAns);
    }
    //  srv.teamDown · srv.aiDown 이 남은 수만큼 실패한다(서버가 잠깐 멈췄다 — QA 실측 2026-12-25).
    if (p === "/api/ui/me/team-onboarding") srv.teamAsks = (srv.teamAsks || 0) + 1;
    if (p === "/api/ui/me/team-onboarding" && srv.teamUnknown > 0) { srv.teamUnknown--; return J({ on: false, unknown: true }); }
    if (p === "/api/ui/me/team-onboarding" && srv.teamDown > 0) { srv.teamDown--; return J({ error: "Gateway Timeout" }, 504); }
    if (p === "/api/ui/me/team-onboarding") return srv.team === "404" ? J({ error: "없는 주소" }, 404) : J(srv.team ? { ...srv.team, chat_url: "https://slack.com/app_redirect?app=A1&team=T1" } : { on: false });
    //  느린 서버 — 처음 설정 진행 · 자료 정리 자리가 오래 걸린다(실측 3초 · 1초). 풀어 줄 때까지 답하지 않는다.
    if (srv.hang && (p === "/api/ui/me/headless" || (p === W && !post))) await srv.hang;
    if (p === "/api/ui/me/headless") return srv.hlFail ? J({ error: "x" }, 500) : J(srv.hl);
    if (p === "/api/ui/collect/units") {
      if (u.searchParams.get("mine") === "1") {
        (srv.unitReads = srv.unitReads || []).push({ app: u.searchParams.get("app"), state: u.searchParams.get("state") });
        return J({ units: srv.myUnits || [] });
      }
      return J({ units: [] });
    }
    if (p === W && !post) return srv.welcomeGetFail ? J({ error: "x" }, 500) : J({ done: false, progress: srv.progress });
    if (p === W && post) return srv.finishFail ? J({ error: "서버가 바빠요" }, 500) : J({ ok: true });
    return J({ ok: true });
  };
  const posts = (p) => calls.filter((c) => c.post && c.p === p).map((c) => JSON.parse(c.body));
  const gets = (p) => calls.filter((c) => !c.post && c.p === p).length;
  localStorage.setItem("lively_ui_token", "t");
  const HUB = (new Function(document.getElementById("src").textContent + "\n;return HUB;"))();
  const me = (admin) => { HUB.state.me = { email: "me@example.test", display_name: "김하나", first_run: true, welcome_pending: true, scopes: admin ? ["read", "write", "admin"] : ["read", "write"], workspace: { kind: "team", hub_url: "https://app.example.test" } }; };
  //  링크를 눌렀을 때 화면이 막았나 — 화면(뿌리)의 처리 뒤에 문서에서 읽고, 실제 이동은 늘 막는다(시험 쪽이 떠나지 않게).
  let lastPrevented = null; const opened = [];
  document.addEventListener("click", (e) => { const a = e.target && e.target.closest && e.target.closest("a[href]"); if (!a) return; lastPrevented = e.defaultPrevented; if (/^lively:/.test(a.getAttribute("href"))) opened.push(a.getAttribute("href")); e.preventDefault(); });
  //  셸이 주는 것(세션 화면 · 브라우저)의 가짜 — 몇 번 · 무엇으로 불렸나를 적는다.
  const mkDrive = (mode) => {
    const D = { start: [], sids: [], session: [], browser: [], sDestroy: 0, bDestroy: 0, handoff: null, mode: mode || "ok", sid: "box-1", exists: undefined };
    D.api = {
      start: async (text, o) => { D.start.push({ text, fromWelcome: !!(o && o.fromWelcome) }); D.sids.push((o && o.sessionId) || null); await sleep(D.delay || 20); if (D.mode === "throw") throw new Error("서버가 바빠요"); if (D.mode === "noai") return { ai: false }; return { ai: true, sessionId: D.sid }; },
      session: (h, sid) => { D.session.push(sid); if (D.mode === "nosession") throw new Error("세션 화면 고장"); const n = document.createElement("div"); n.className = "stub-term"; n.dataset.sid = sid; h.replaceChildren(n); return { destroy() { D.sDestroy++; } }; },
      browser: (h, sid, handoff, nav) => { D.browser.push(sid); const n = document.createElement("div"); n.className = "stub-web"; h.replaceChildren(n); D.handoff = handoff; D.nav = nav; return { destroy() { D.bDestroy++; } }; },
      exists: () => D.exists,
      //  (#5999) 세션 목록이 말하는 «일하는 중» — undefined 면 모름(화면이 서버에 묻는다).
      busy: () => (D.busy === undefined ? null : D.busy),
    };
    return D;
  };
  let cur = null; let host = null;
  const mount = async (mode, o) => {
    o = o || {};
    if (cur) { try { cur.destroy(); } catch (_) { /* 앞 판 */ } } if (host) host.remove();
    if (HUB.resetHubRun && !o.keepRun) HUB.resetHubRun();
    if (HUB.resetHubUpload && !o.keepUp) HUB.resetHubUpload();
    try { if (o.first || mode === "onboarding") localStorage.removeItem("lively_ob_done"); else localStorage.setItem("lively_ob_done", "1"); if (o.demo) localStorage.removeItem("lively_team_demo"); else localStorage.setItem("lively_team_demo", "claude slack"); } catch (_) { /* */ }
    document.getElementById("toasts").replaceChildren();
    me(!!o.admin); if (o.org) HUB.state.me.org_name = o.org; HUB.state.me.welcome_pending = !!(o.first || mode === "onboarding"); if (o.userId) HUB.state.me.userId = o.userId; if (o.teamFirst || o.teamFirst === null) HUB.state.me.team_first_run = o.teamFirst; window.livelyDesktop = o.desk || undefined; location.hash = mode === "onboarding" ? "#/welcome" : "#/connect" + (o.pane ? "/" + o.pane : ""); await sleep(10);
    host = document.createElement("div"); document.getElementById("root").append(host);
    const log = { done: 0 };
    cur = HUB.renderConnectHub(host, { mode, onWebPersonal: o.onWebPersonal, personalManage: o.personalManage, noticeSid: o.noticeSid, pane: o.pane || null, take: o.take || null, drive: o.drive ? o.drive.api : null, login: o.login ?? o.central ?? null, returnToSource: o.returnToSource, onDone: () => { log.done++; } });
    for (let i = 0; i < 50; i++) { const l = host.querySelector(".cnh-loading"); if (l && l.hidden) break; await sleep(20); }
    await sleep(140);
    return log;
  };
  const q = (s) => host.querySelector(s);
  const qa = (s) => Array.from(host.querySelectorAll(s));
  const toasts = () => document.getElementById("toasts").textContent;
  const done = () => localStorage.getItem("lively_ob_done");
  //  (#6509) 몫이 아닌 장면은 돌지 않는다(위 hubPartOf · HUB_PART · SHARED_STEPS — 페이지에 그대로 실린다).
  const step = async (k, fn) => { if (window.hubPartOf(k) !== window.HUB_PART && !(window.SHARED_STEPS[k] || []).includes(window.HUB_PART)) return; try { R[k] = await fn(); } catch (e) { R[k] = { threw: String((e && e.stack) || e).slice(0, 400) }; } };
  const press = async (el, ms) => { if (!el) throw new Error("누를 것이 없다"); el.click(); await sleep(ms || 80); };
  const tile = (k) => q('.cnh-tile[data-key="' + k + '"]');
  const vis = (s) => { const n = typeof s === "string" ? q(s) : s; return !!n && !n.hidden && n.getClientRects().length > 0; };
  const modal = () => { const m = document.querySelector(".ov-back:not(.closing) > .cnh-modal:not(.cnh-fq)"); return m ? { title: m.querySelector(".cnh-modal-t").textContent, go: m.querySelector(".cnh-m-go") } : null; };
  const snap = () => ({
    title: q(".cnh-title").textContent, lede: q(".cnh-lede").textContent, adv: q(".cnh-adv").getAttribute("href"), props: !!q('.cnh-hd-r [aria-label="가져오기 앱 속성"]'),
    welcome: vis(".cnh-welcome") ? { t: q(".cnh-w-t").textContent, checks: qa(".cnh-ck").map((c) => c.dataset.state || ""), btn: q(".cnh-w-btn").textContent, kind: q(".cnh-w-btn").dataset.kind, primary: q(".cnh-w-btn").classList.contains("btn-primary") } : null,
    aiNeed: vis(".cnh-chip-need"), panels: qa(".cnh-panel").filter(vis).map((p) => p.dataset.sec),
    gals: qa(".cnh-gal").filter(vis).map((g) => [g.dataset.sec, g.querySelector("h2").textContent]),
    //  (#6539) 코드 저장소 · 데이터베이스는 묶음이 따로다 — 보이는 묶음의 이름표를 차례대로.
    data: qa(".cnh-data").filter(vis).map((d) => d.querySelector(".cnh-grp").textContent),
    chips: qa(".cnh-fchip").filter(vis).map((c) => c.dataset.f),
    tiles: Object.fromEntries(qa(".cnh-tile").map((t) => [t.dataset.key, t.dataset.state + ":" + t.querySelector(".cnh-tile-s").textContent])),
    cols: (() => { const g = q('.cnh-gal[data-sec="apps"] .cnh-tiles'); return g ? getComputedStyle(g).gridTemplateColumns.trim().split(/\s+/).length : 0; })(),
    sel: vis(".cnh-selbar") ? { n: q(".cnh-sel-n").textContent, s: q(".cnh-sel-s").textContent, go: q(".cnh-sel-go").textContent, off: q(".cnh-sel-go").disabled } : null,
    sheet: vis(".cnh-sheet") ? { name: q(".cnh-sh-name").textContent, now: q(".cnh-now").dataset.who, nowT: q(".cnh-now-t").textContent, term: vis(".cnh-term"), web: !!q(".cnh-web .stub-web"), plan: qa(".cnh-plan-i").map((i) => i.dataset.key + ":" + i.dataset.state) } : null,
    qbar: vis(".cnh-qbar") ? q(".cnh-qbar").textContent : null,
    drawer: vis(".cnh-page"), pageT: vis(".cnh-page") ? (q(".cnh-page .v2-title")?.textContent || "") : null, listShown: vis(".cnh-gal") && qa(".cnh-tile").filter(vis).length > 0,
    note: vis(".cnh-note"), hash: location.hash,
  });

  /* ── 한 페이지 ── */
  await step("p1", async () => { await mount("normal", { drive: mkDrive() }); return { s: snap(), text: q(".cnh").innerText }; });
  await step("p2", async () => { await mount("onboarding", { drive: mkDrive() }); return snap(); });
  await step("p3", async () => { srv = base(); srv.claude = false; await mount("onboarding", { drive: mkDrive() }); const r = snap(); srv = base(); return r; });
  await step("p4", async () => { await mount("normal", { first: true, drive: mkDrive() }); return snap(); });
  await step("l1", async () => {
    let release; srv = base(); srv.hang = new Promise((r) => { release = r; });
    const t0 = Date.now(); await mount("normal", { drive: mkDrive() });
    const r = { shown: q(".cnh-loading")?.hidden === true, tiles: qa(".cnh-tile").length, ms: Date.now() - t0 };
    release(); srv = base(); await sleep(80);
    return r;
  });
  //  (#6559) 불러오는 동안의 뼈대 — 다 불러온 칸과 같은 틀 · 같은 자리(원준 2026-12-18 «폭이 안 맞아서 눈에서 티틱거려»).
  await step("sk1", async () => {
    let release; srv = base(); srv.hangStatus = new Promise((r) => { release = r; });
    //  처음 여는 사람으로(앞 장면이 읽어 둔 칸 — 같은 사람이면 그것부터 그려 뼈대가 서지 않는다).
    await mount("normal", { drive: mkDrive(), userId: "sk1-fresh" });
    const box = (n) => { if (!n) return null; const b = n.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top), Math.round(b.width)]; };
    const cols = (n) => (n ? getComputedStyle(n).gridTemplateColumns.trim().split(/\s+/).length : 0);
    const sk = { shown: vis(".cnh-loading"), frame: box(q(".cnh-loading .cnh-duo")), ai: box(q('.cnh-loading [data-sk="ai"]')), files: box(q('.cnh-loading [data-sk="files"]')), tiles: cols(q(".cnh-loading .cnh-tiles")) };
    release(); await sleep(200);
    //  위에 새로 선 줄(손볼 것 · 안내 · 처음 설정)만큼은 다 불러온 칸이 내려가는 게 맞다 — 그 높이를 빼고 잰다.
    const above = [".cnh-welcome", ".cnh-attn-list", ".cnh-qbar", ".cnh-note", ".cnh-coach"].map((s) => q(s)).filter((n) => vis(n)).reduce((h, n) => h + n.getBoundingClientRect().height + (parseFloat(getComputedStyle(n).marginTop) || 0) + (parseFloat(getComputedStyle(n).marginBottom) || 0), 0);
    const lift = (b) => (b ? [b[0], b[1] - Math.round(above), b[2]] : b);
    const real = { shown: vis(".cnh-loading"), frame: lift(box(q(".cnh-body .cnh-duo"))), ai: lift(box(q('.cnh-body [data-sec="ai"]'))), files: lift(box(q('.cnh-body [data-sec="files"]'))), tiles: cols(q('.cnh-gal[data-sec="apps"] .cnh-tiles')) };
    srv = base();
    return { sk, real, above: Math.round(above), galFirst: q(".cnh-gal")?.dataset.sec ?? null, panelFirst: q(".cnh-panel")?.dataset.sec ?? null };
  });
  await step("p5", async () => { await mount("onboarding", { drive: mkDrive(), admin: true }); return { a: snap(), sameAsNormal: null }; });

  /* ── 처음 설정 끝내기 ── */
  await step("f1", async () => {
    srv = base(); srv.claude = false; const log = await mount("onboarding", { drive: mkDrive() }); const n0 = posts(W).length, p0 = posts('/api/ui/me/liv-profile').length;
    const lockOn = cur.firstRun();
    //  [나중에 할게요] → 가운데 확인 창. [계속하기] 면 그대로 남는다.
    await press(q(".cnh-w-btn"), 120);
    const cf = document.querySelector(".ov-confirm");
    const ask = cf ? { title: cf.querySelector("h3").textContent, lines: Array.from(cf.querySelectorAll(".ov-confirm-line")).map((x) => x.textContent), btns: Array.from(cf.querySelectorAll(".ov-confirm-acts button")).map((b) => b.textContent) } : null;
    if (cf) cf.querySelector(".ov-confirm-acts .btn-primary").click(); await sleep(80);
    const stay = { posts: posts(W).length - n0, hash: location.hash, lock: cur.firstRun() };
    await press(q(".cnh-w-btn"), 120);
    document.querySelector(".ov-confirm-back:not(.closing) .ov-confirm .btn-ghost")?.click();
    await sleep(300);
    const film = document.querySelector(".wf-modal");
    const r = { posts: posts(W).length - n0, hash: location.hash, done: done(), onDone: log.done, film: !!film, oldGuide: !!document.querySelector('.sg-back'), marks: posts('/api/ui/me/liv-profile').slice(p0), confirm: !!document.querySelector(".ov-confirm"), lockOn, lockOff: cur.firstRun() === false, ask, stay };
    srv = base(); return r;
  });
  await step("f2", async () => {
    srv = base(); srv.hl = { needed: true, harnesses: [] }; await mount("onboarding", { drive: mkDrive() }); const n0 = posts(W).length;
    await press(q(".cnh-w-btn"), 200);
    const m = modal(); const r = { kind: q(".cnh-w-btn").dataset.kind, modal: m ? m.title : null, posts: posts(W).length - n0 };
    if (m) document.querySelector(".cnh-m-cancel").click(); await sleep(60);
    srv = base(); return r;
  });
  //  (격리 리뷰 2026-12-12) 승인 창의 [시작하기] 가 실제로 승인 칸을 차례에 올린다 — «승인만» 차례가 빈 차례가 되면 아무것도 시작하지 않는다.
  await step("f2b", async () => {
    const D = mkDrive(); srv = base(); srv.hl = { needed: true, harnesses: [] }; await mount("onboarding", { drive: D });
    await press(q(".cnh-w-btn"), 200);
    const m = modal(); const title = m ? m.title : null;
    if (m) await press(m.go, 400);
    const r = { title, start: D.start.map((x) => x.text), plan: qa(".cnh-plan-i").map((x) => x.dataset.key + ":" + x.dataset.state), sheet: vis(".cnh-sheet"),
      seat: vis(".cnh-seat .aiacct-login"), asked: posts("/api/ui/me/headless-login/start").slice(-1) };
    srv = base(); return r;
  });
  await step("f3", async () => {
    srv = base(); const log = await mount("onboarding", { drive: mkDrive() }); const n0 = posts(W).length;
    await press(q(".cnh-w-btn"), 300);
    //  원준 2026-12-11 — 먼저 축하 창. 닫기 전에는 끝내지 않는다(홈 · 영상 0).
    const cel = document.querySelector('.cnh-celeb');
    const before = { celeb: cel ? [cel.querySelector('.cnh-celeb-t').textContent, cel.querySelector('.cnh-celeb-go').textContent] : null, posts: posts(W).length - n0, film: !!document.querySelector('.wf-modal') };
    cel?.querySelector('.cnh-celeb-go')?.click();
    await sleep(300);
    const film = document.querySelector('.wf-modal');
    const r = { before, hash: location.hash, done: log.done, film: !!film, oldGuide: !!document.querySelector('.sg-back'), celebGone: !document.querySelector('.cnh-celeb') };
    return r;
  });

  /* ── 여러 개 골라 한 번에 ── */
  await step("s1", async () => {
    const D = mkDrive(); await mount("normal", { drive: D });
    await press(tile("app:slack")); await press(tile("app:notion"));
    const a = { s: snap(), checked: [tile("app:slack").getAttribute("aria-checked"), tile("app:notion").getAttribute("aria-checked")] };
    await press(tile("app:notion"));
    const b = snap();
    await press(q(".cnh-sel-off"));
    return { a, b: b.sel, c: snap().sel, start: D.start.length };
  });
  await step("s2", async () => {
    const D = mkDrive(); await mount("normal", { drive: D });
    await press(tile("app:slack")); await press(tile("app:notion"));
    await press(q(".cnh-sel-go"), 120);
    const m = modal(); const before = D.start.length;
    await press(m.go, 260);
    const s = snap(); s.time = vis(".cnh-now-time"); s.card = q(".cnh-now").textContent;
    //  내 차례 — Windows 여도 암호 키 창 안내는 없다(#6496 상민 2026-12-17 «패스키 뜨지도 않았는데 경고문구»)
    Object.defineProperty(navigator, "userAgent", { configurable: true, get: () => "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Lively" });
    D.handoff(true); await sleep(60); const turn = snap(); turn.key = q(".cnh-now-key")?.textContent ?? null;
    delete navigator.userAgent;
    //  AI 차례로 돌아왔을 때 2분이 지났다 — 지난 시간과 기다려 달라는 말
    const realNow = Date.now; Date.now = () => realNow() + 125_000;
    D.handoff(false); await sleep(60);
    const late = { time: vis(".cnh-now-time") ? q(".cnh-now-time").textContent : null, key: !!q(".cnh-now-key") };
    Date.now = realNow;
    await press(q(".cnh-mini"), 100); const mini = snap();
    await press(q(".cnh-qbar"), 100); const back = snap();
    const troubleT = q(".cnh-trouble").textContent;
    await press(q(".cnh-trouble"), 80); const talk = snap(); talk.troubleT = troubleT; talk.head = vis(".cnh-talk-h"); talk.nowShown = vis(".cnh-now");
    return { modal: m.title, before, start: D.start.slice(), session: D.session.length, browser: D.browser.length, s, turn, late, mini, back, talk, troubleT: talk.troubleT };
  });
  //  원준 2026-12-11 — 다 끝나면 끝 칸 하나만(지금 할 일 · [AI에게 물어보기] 는 걷는다) · [닫기] → 처음 설정이면 축하 창 → 홈 · 영상.
  await step("s5", async () => {
    const D = mkDrive(); srv = base(); await mount("onboarding", { drive: D }); const n0 = posts(W).length;
    await press(tile("app:slack")); await press(q(".cnh-sel-go"), 120); await press(modal().go, 260);
    const mid = { now: vis(".cnh-now"), help: vis(".cnh-help-foot"), end: vis(".cnh-plan-end") };
    srv.apps = srv.apps.map((a) => a.app === "slack" ? { ...a, routes: [{ kind: "app", state: "collecting" }] } : a);
    window.dispatchEvent(new Event("focus")); await sleep(500);
    const fin = { name: q(".cnh-sh-name").textContent, now: vis(".cnh-now"), help: vis(".cnh-help-foot"), end: vis(".cnh-plan-end") ? [q(".cnh-plan-end-t").textContent, q(".cnh-plan-end-s").textContent] : null,
      allDoneTimes: (q(".cnh-sheet").innerText.match(/가져왔어요/g) || []).length, posts: posts(W).length - n0 };
    await press(q(".cnh-plan-fin"), 150);
    const cel = document.querySelector(".cnh-celeb"); const celeb = cel ? cel.querySelector(".cnh-celeb-t").textContent : null;
    const mid2 = { posts: posts(W).length - n0, hash: location.hash };
    cel?.querySelector(".cnh-celeb-go")?.click(); await sleep(300);
    const film = document.querySelector(".wf-modal");
    const r = { mid, fin, celeb, mid2, after: { posts: posts(W).length - n0, hash: location.hash, film: !!film, sheet: vis(".cnh-sheet") } };
    srv = base(); return r;
  });
  //  다음 앱으로 넘어갔는데 브라우저에 앞 앱의 끝 화면이 남았다(원준 2026-12-11) — 덮는 판 · 새 주소가 오면 걷힌다.
  //  AI 가 물음을 걸면(session_ask_choice) 대화창이 아니라 브라우저 아래에 고르는 칸이 뜨고 내 차례가 된다.
  await step("s6", async () => {
    const D = mkDrive(); srv = base(); await mount("normal", { drive: D });
    await press(tile("app:slack")); await press(tile("app:notion")); await press(q(".cnh-sel-go"), 120); await press(modal().go, 260);
    const cov = () => (vis(".cnh-web-cover") ? q(".cnh-cover-t").textContent : null);
    const blank = cov();
    D.nav("https://slack.com/signin"); await sleep(40); const page = cov();
    srv.apps = srv.apps.map((a) => a.app === "slack" ? { ...a, routes: [{ kind: "app", state: "collecting" }] } : a);
    D.nav("https://w.example.test/ui/?slack=ok#/connect/slack"); await sleep(40); const same = cov();
    window.dispatchEvent(new Event("focus")); await sleep(500);
    const next = { name: q(".cnh-sh-name").textContent, cover: cov(), stage: q(".cnh-web-frame").dataset.cover };
    D.nav("https://api.notion.com/v1/oauth/authorize?x=1"); await sleep(40); const gone = cov();
    srv.asks = [{ id: "a1", kind: "choice", kind_label: "고르기", title: "어느 페이지?", session_id: "box-1", status: "open", created_at: "2026-12-11T00:00:00Z", resolved_at: null, result: null,
      payload: { question: "어느 노션 페이지를 가져올까요?", options: [{ id: "all", label: "전부" }, { id: "team", label: "팀 위키" }], allow_other: true } }];
    await mount("normal", { drive: D, keepRun: true }); await press(q(".cnh-qbar"), 400);
    const ask = { dock: vis(".cnh-ask"), q: q(".cnh-ask")?.innerText.includes("어느 노션 페이지를 가져올까요?"), now: q(".cnh-now").dataset.who, nowT: q(".cnh-now-t").textContent, who: q(".cnh-sheet").dataset.who, term: vis(".cnh-term"), cover: cov() };
    srv = base(); return { blank, page, same, next, gone, ask };
  });
  //  (#5999 · 2026-12-12 상민 «리니어 가져오는 중 창만 뜨고 진행이 안 돼») — 차례의 다음 칸은 이번 차례의 세션을 함께 준다(떠 있으면 거기 넣는다).
  //   서버가 멈춘 세션 대신 새 세션을 열어 다른 id 를 돌려주면, 창의 대화 · 브라우저가 새 세션으로 다시 선다(옛 세션 화면에 갇히지 않는다).
  await step("s7", async () => {
    const D = mkDrive(); srv = base(); await mount("normal", { drive: D });
    await press(tile("app:slack")); await press(tile("app:notion")); await press(q(".cnh-sel-go"), 120); await press(modal().go, 260);
    const first = { sids: D.sids.slice(), term: q(".stub-term")?.dataset.sid ?? null };
    D.sid = "box-2";      //  이제 서버는 «멈춘 box-1 대신 새로 열었다» 고 답한다
    srv.apps = srv.apps.map((a) => a.app === "slack" ? { ...a, routes: [{ kind: "app", state: "collecting" }] } : a);
    window.dispatchEvent(new Event("focus")); await sleep(500);
    const r = { first, sids: D.sids.slice(), name: q(".cnh-sh-name").textContent, term: q(".stub-term")?.dataset.sid ?? null,
      session: D.session.slice(-1)[0], browser: D.browser.slice(-1)[0], sDestroy: D.sDestroy, bDestroy: D.bDestroy, sheet: vis(".cnh-sheet") };
    srv = base(); return r;
  });
  //  (#5999 · 2026-12-12 상민) 자동 연결이 막히면 사람이 돌아갈 길 — 한 앱만 고르면 띠에 [직접 연결]. 누르면 고른 것을 풀고 그 앱의 상세를
  //   AI 없이(사람 길) 연다. 둘 이상이면 숨는다. 대조: 같은 앱 상세를 주소(#/connect/slack)로 열면 앱 안에선 AI 길이다.
  await step("s8", async () => {
    const D = mkDrive(); srv = base(); await mount("normal", { drive: D });
    await press(tile("app:slack"));
    const one = { manual: vis(".cnh-sel-manual"), text: q(".cnh-sel-manual")?.textContent ?? null };
    await press(tile("app:notion"));
    const two = { manual: vis(".cnh-sel-manual") };
    await press(tile("app:notion"));
    const back = { manual: vis(".cnh-sel-manual") };
    await press(q(".cnh-sel-manual"), 400);
    const opened = { way: q(".cnh-detail")?.dataset.way ?? null, hash: location.hash, sel: vis(".cnh-selbar"), drawer: vis(".cnh-page"), start: D.start.length };
    await mount("normal", { drive: D, pane: "slack" }); await sleep(300);
    const viaHash = { way: q(".cnh-detail")?.dataset.way ?? null };
    await mount("normal", {}); await press(tile("app:slack"));
    const web = { manual: vis(".cnh-sel-manual") };
    await press(q(".cnh-sel-manual"), 400);
    web.way = q(".cnh-detail")?.dataset.way ?? null;
    srv = base(); return { one, two, back, opened, viaHash, web };
  });
  await step("github-collection-settings", async () => {
    const md = () => ({
      title: q(".cnh-page .v2-title")?.textContent, scopeOpen: q("#cn-collect-sect")?.open === true,
      optionCount: qa(".cn-pick-list input").length, focused: document.activeElement?.id === "cn-tool", sheet: vis(".cnh-sheet"),
      hasSwitch: !!q('#cn-tool input[aria-label="자료 가져오기"]'),
    });
    const D = mkDrive();
    const setup = { ...base(), apps: [APP("github", "깃허브", "set_scope")], credentials: [{ kind: "github_pat", has_secret: true }],
      githubCollection: { enabled: false, scope: {} } };
    srv = { ...setup, repos: [] };
    await mount("normal", { drive: D, admin: true });
    const cardCopy = tile("code:github").querySelector(".cnh-tile-s").textContent;
    await press(tile("code:github"), 300);
    const fromTile = { ...md(), starts: D.start.length, browsers: D.browser.length };

    const D2 = mkDrive();
    srv = { ...setup, failGitHubSave: true };
    const before = posts(GC).length;
    await mount("normal", { drive: D2 });
    const action = q('.cnh-attn[data-key="code:github"] button');
    const actionCopy = action?.textContent;
    if (action) await press(action, 300);
    const fromNotice = md();
    const choices = qa(".cn-pick-list input");
    if (choices.length) await press(choices[1]);
    const writesBeforeEnable = posts(GC).length - before;
    const save = q(".cn-pick-ft button");
    if (save) await press(save, 400);
    const canRetry = !!choices[1]?.checked && !!save?.isConnected && !save.disabled && !q('#cn-tool input[aria-label="자료 가져오기"]');
    if (canRetry) await press(save, 400);
    const enabled = q('#cn-tool input[aria-label="자료 가져오기"]')?.checked === true;
    const keptScopeOpen = q("#cn-collect-sect")?.open === true;
    const focusedAfterEnable = document.activeElement?.id === "cn-tool";
    const headingAfterEnable = q("#cn-tool h3")?.textContent;
    if (vis(".cnh-page")) await press(q(".cnh-page-back"));
    const noticeRemains = !!q('.cnh-attn[data-key="code:github"]');
    srv = base();
    return { cardCopy, actionCopy, fromTile, fromNotice, writesBeforeEnable, canRetry, enabled, keptScopeOpen, focusedAfterEnable, headingAfterEnable, noticeRemains,
      starts: D2.start.length, browsers: D2.browser.length, changes: posts(GC).slice(before) };
  });
  await step("repo-availability", async () => {
    const result = [];
    for (const developerTools of ["uninstalled", "disabled", "active", null]) {
      srv = { ...base(), developerTools, apps: [APP("github", "깃허브", "connect")], repos: [] };
      const before = calls.length;
      await mount("onboarding", { userId: "tools-" + developerTools });
      result.push([developerTools, calls.slice(before).some(c => c.p === "/api/ui/repos"),
        !!tile("code:github"), !!tile("code:other"), !!tile("code:_")]);
    }
    srv = base();
    return result;
  });
  await step("code-web-direct", async () => {
    const rows = [];
    for (const app of ["github", "gitlab"]) {
      srv = { ...base(), apps: [APP(app, app, "connect")], repos: [] };
      await mount("normal", {});
      await press(tile("code:" + app));
      const label = q(".cnh-sel-go").textContent;
      const duplicate = vis(".cnh-sel-manual");
      const before = opened.length;
      await press(q(".cnh-sel-go"), 300);
      rows.push({ label, duplicate, detail: vis(".cnh-page"), selection: vis(".cnh-selbar"), opened: opened.length - before });
    }
    srv = base();
    return rows;
  });
  await step("github-personal-code-only", async () => {
    const create = "/api/ui/domainmap/repo/create";
    const before = posts(GC).length, added = posts(create).length;
    srv = { ...base(), apps: [APP("github", "깃허브", "set_scope")], credentials: [{ kind: "github_pat", has_secret: true }],
      githubCollection: { me_connected: true, enabled: false, scope: {} }, personalRepo: true };
    const drive = mkDrive();
    await mount("normal", { drive, admin: true });
    await press(tile("code:github"), 300);
    await press(q("#cn-tool .rc-entry button"), 250);
    await press(document.querySelector('.rc-row input[aria-label="solo/diary 코드 작업"]'));
    await press(document.querySelector(".rc-actions .btn-primary"), 400);
    srv = base();
    return { collection: posts(GC).slice(before), registered: posts(create).slice(added), logins: drive.browser.length };
  });
  await step("github-collection-scope-input", async () => {
    const baseApp = { ...base(), apps: [APP("github", "깃허브", "set_scope")], credentials: [{ kind: "github_pat", has_secret: true }], repos: [] };
    srv = { ...baseApp, githubCollection: { enabled: false, scope: { repos: "acme/archive" } } };
    const before = posts(GC).length;
    await mount("normal", { pane: "github" });
    const input = q(".cn-scope-in");
    const saved = input?.value;
    let invalid = null;
    if (input) {
      input.value = "archive";
      await press(q(".cn-scope-row button"));
      invalid = { feedback: toasts(), kept: q(".cn-scope-in")?.value, enabled: srv.githubCollection.enabled };
      input.value = saved;
    }
    if (q(".cn-scope-row button")) await press(q(".cn-scope-row button"), 300);
    const savedAfterEnable = q(".cn-scope-in")?.value;

    srv = { ...baseApp, noRepoOptions: true, githubCollection: { enabled: false, scope: {} } };
    await mount("normal", { pane: "github" });
    const all = q(".cn-scope-row button")?.textContent;
    const privateNote = q(".cn-pick .cn-set-hint")?.textContent;
    if (q(".cn-scope-row button")) await press(q(".cn-scope-row button"), 300);
    srv = base();
    return { saved, savedAfterEnable, invalid, all, privateNote, changes: posts(GC).slice(before) };
  });
  await step("github-collection-return", async () => {
    srv = { ...base(), apps: [APP("github", "깃허브", "set_scope")], credentials: [{ kind: "github_pat", has_secret: true }],
      githubCollection: { enabled: false, scope: {} }, githubSaveDelay: 350 };
    const D = mkDrive();
    const before = posts(GC).length;
    await mount("normal", { drive: D });
    await press(tile("code:github"), 200);
    if (!q(".cn-pick-ft button")) return null;
    await press(qa(".cn-pick-list input")[0]);
    await press(q(".cn-pick-ft button"), 30);
    await press(q(".cnh-page-back"), 500);
    const enabled = tile("code:github").dataset.state;
    await press(tile("code:github"), 200);
    await press(q('#cn-tool input[aria-label="자료 가져오기"]'), 500);
    await press(q(".cnh-page-back"));
    const disabled = !!q('.cnh-attn[data-key="code:github"]');
    srv = base();
    return { enabled, disabled, changes: posts(GC).slice(before) };
  });
  //  (#5999 · 2026-12-12 상민 «진행상황 및 사용자에게 주는 메세지가 있으면 그거 보여주고 필요시 사용자가 말걸고») 도우미의 말 —
  //   창이 대화 전체 대신 도우미가 사람에게 한 마지막 말 하나를 보이고, 그 말로 턴을 끝냈으면 «답을 기다려요»(사람 차례), 말 걸기는 이번 차례의 세션으로.
  await step("github-retry", async () => {
    const D = mkDrive();
    srv = { ...base(), codexPc: true, repos: [], apps: [APP("github", "깃허브", "connect")] };
    srv.transcript = JSON.stringify({ type: "assistant", timestamp: new Date().toISOString(), isApiErrorMessage: true, failedResponseHadNoToolCall: true,
      message: { content: [{ type: "text", text: "Claude Code can't use your Claude subscription, usually because a payment is past due" }] } });
    const start = D.api.start;
    D.api.start = (text, o) => { D.retry = o.retryWith; return start(text, o); };
    D.api.execution = (sid) => sid === "box-1" ? { computer: "맥미니", ai: "claude" } : { computer: "맥북", ai: "codex" };
    await mount("normal", { drive: D });
    await press(tile("code:github")); await press(q(".cnh-sel-go"), 120); await press(modal().go, 400);
    const card = q(".cnh-now").innerText, loading = vis(".cnh-web-cover");
    const retry = q(".cnh-now-retry");
    D.sid = "box-2"; srv.transcript = "";
    if (retry) { retry.click(); retry.click(); await sleep(350); }
    srv = base();
    return { card, loading, retry: D.retry, starts: D.start, sids: D.sids, browser: D.browser, after: q(".cnh-now").innerText };
  });
  await step("retry-next-app", async () => {
    const D = mkDrive();
    srv = { ...base(), codex: true };
    srv.transcript = JSON.stringify({ type: "assistant", timestamp: new Date().toISOString(), isApiErrorMessage: true, failedResponseHadNoToolCall: true,
      message: { content: [{ type: "text", text: "Claude Code can't use your Claude subscription" }] } });
    await mount("normal", { drive: D });
    await press(tile("app:slack")); await press(tile("app:notion")); await press(q(".cnh-sel-go"), 120); await press(modal().go, 400);
    const first = vis(".cnh-now-retry");
    await press(q(".cnh-plan-skip"), 200);
    await sleep(HUB.NOTE_POLL_MS + 300);
    const second = vis(".cnh-now-retry");
    srv = base();
    return { first, second, count: D.start.length };
  });
  //  (상민 2026-12-17 «PostgreSQL 에서 여기서 멈출게요 눌렀는데 도우미가 끝나 버림 · 뒤에 앱 많이 남았는데») 도우미가 칸의 끝을 알리면(서버 me_connect_turn 의 ended)
  //   창이 그 칸을 건너뛰고 다음 칸을 곧바로 맡긴다 — 맡길 때 지금 칸 · 남은 칸을 싣고, 다른 칸의 끝 · 끝냄(done)으로는 건너뛰지 않는다.
  await step("step-end-skip", async () => {
    //  6초 주기(NOTE_POLL_MS)를 이 장면에서만 0.15초로 돌린다 — 주기 세 번을 실제로 기다리면 이 파일 하나가 CI 파일당 예산(45초)을 넘었다(50초).
    //   고정 시간 대신 «창이 칸의 끝을 읽으러 온 횟수» 로 판정 시점을 잡는다. 이 장면이 만든 주기 타이머는 다음 장면의 mount(destroy → dropRun)가 걷는다.
    const realSI = window.setInterval;
    window.setInterval = (fn, ms, ...a) => realSI(fn, ms === HUB.NOTE_POLL_MS ? 150 : ms, ...a);
    try {
      const D = mkDrive();
      const steps = [];
      const start = D.api.start;
      D.api.start = (text, o) => { steps.push(o && o.step ? JSON.parse(JSON.stringify(o.step)) : null); return start(text, o); };
      srv = { ...base() };
      await mount("normal", { drive: D });
      await press(tile("app:slack")); await press(tile("app:notion")); await press(q(".cnh-sel-go"), 120); await press(modal().go, 400);
      const plan = () => qa(".cnh-plan-i").map((x) => x.dataset.key + ":" + x.dataset.state);
      const reads = () => (srv.turnQs || []).length;
      //  새 값을 준 뒤 창이 n 번 더 읽으러 올 때까지(상한 4초) — 읽기는 겹치지 않으니 n 번째 읽기가 오면 그 앞 읽기의 처리는 끝났다.
      const readsAfter = async (n) => { const want = reads() + n; for (let i = 0; i < 160 && reads() < want; i++) await sleep(25); await sleep(200); };
      const first = { starts: D.start.length, step: steps[0] ?? null };
      D.busy = false;   // 도우미의 턴이 끝났다(세션 목록이 쉬는 중)
      const lab = steps[0] ? steps[0].label : "";
      srv.turn = { step: steps[0], ended: { outcome: "skipped", label: "다른 앱", why: "", at: 11 }, hold: false, why: "ended" };
      await readsAfter(2);
      const other = { starts: D.start.length, plan: plan() };
      srv.turn = { step: steps[0], ended: { outcome: "done", label: lab, why: "", at: 12 }, hold: false, why: "ended" };
      await readsAfter(2);
      const done = { starts: D.start.length, plan: plan() };
      srv.turn = { step: steps[0], ended: { outcome: "skipped", label: lab, why: "접속이 막혔다", at: 13 }, hold: false, why: "ended" };
      const before = D.start.length;
      for (let i = 0; i < 160 && D.start.length <= before; i++) await sleep(25);
      await sleep(200);
      const skipped = { starts: D.start.length, step: steps[1] ?? null, plan: plan(), text: D.start.length ? D.start.at(-1).text : "" };
      const turnReads = reads(), turnSid = (srv.turnQs || [])[0] ?? null;
      srv = base();
      return { first, other, done, skipped, turnReads, turnSid };
    } finally { window.setInterval = realSI; }
  });
  for (const fails of [false, true]) await step(fails ? "retry-navigation-failure" : "retry-navigation", async () => {
    const D = mkDrive();
    srv = { ...base(), codex: true };
    srv.transcript = JSON.stringify({ type: "assistant", timestamp: new Date().toISOString(), isApiErrorMessage: true, failedResponseHadNoToolCall: true,
      message: { content: [{ type: "text", text: "Claude Code can't use your Claude subscription" }] } });
    await mount("normal", { drive: D });
    await press(tile("app:slack")); await press(q(".cnh-sel-go"), 120); await press(modal().go, 400);
    const label = q(".cnh-now-retry").textContent;
    let release;
    D.api.start = () => new Promise((done, reject) => { release = () => fails ? reject(new Error("다시 연결해 주세요")) : done({ ai: true, sessionId: "box-2" }); });
    q(".cnh-now-retry").click();
    const next = mkDrive();
    await mount("normal", { drive: next, keepRun: true });
    await press(q(".cnh-qbar"), 150);
    if (!fails) srv.transcript = "";
    release(); await sleep(200);
    if (fails) { srv = base(); return q(".cnh-now").innerText; }
    srv = base();
    return { label, final: next.browser.at(-1), prompts: next.start.length };
  });
  await step("connect-origin", async () => {
    const k = "lively_term_create_prefs", before = localStorage.getItem(k);
    const post = async () => {
      await HUB.openConnectRun({ text: "연결" });
      return posts("/api/ui/me/connect/open").at(-1);
    };
    try {
      localStorage.setItem(k, JSON.stringify({ harness: "codex" }));
      const pc = { tools: [], node: { id: "book" } };
      window.livelyDesktop = { computer: { state: async () => pc } };
      const auto = await post();
      pc.gatewayUrl = "https://another.example.invalid";
      const other = await post();
      localStorage.setItem(k, JSON.stringify({ nodeDefault: "central" }));
      return { auto, other, fixed: await post() };
    } finally {
      if (before == null) localStorage.removeItem(k); else localStorage.setItem(k, before);
      window.livelyDesktop = undefined;
    }
  });
  await step("s10", async () => {
    const D = mkDrive(); srv = base();
    const now = new Date().toISOString();
    srv.transcript = [
      { type: "assistant", timestamp: now, message: { role: "assistant", content: [{ type: "text", text: "슬랙 워크스페이스가 둘이에요. 어느 쪽을 연결할까요?" }] } },
      { type: "system", subtype: "turn_duration", timestamp: now },
    ].map((x) => JSON.stringify(x)).join("\n");
    await mount("normal", { drive: D });
    await press(tile("app:slack")); await press(q(".cnh-sel-go"), 120); await press(modal().go, 400);
    const shown = { note: vis(".cnh-note"), head: q(".cnh-note-h")?.textContent ?? null, text: q(".cnh-note-t")?.textContent ?? null, now: q(".cnh-now")?.dataset.who ?? null, nowT: q(".cnh-now-t")?.textContent ?? null, nowS: q(".cnh-now-s")?.textContent ?? null, reads: srv.trReads || 0, firstQ: (srv.trQs || [])[0] ?? null,
      //  (#6173) 말 걸기 칸은 걷었다 — 입력칸 · 보내기 단추가 없다. 대화는 [AI에게 물어보기] 로.
      input: !!q(".cnh-note input, .cnh-note textarea, .cnh-note form"), trouble: vis(".cnh-trouble"), sheetText: q(".cnh-sheet").innerText };
    await press(q(".cnh-mini"), 100); const qbar = q(".cnh-qbar")?.textContent ?? null;
    srv = base(); return { shown, qbar };
  });
  //  (#5999 · 2026-12-14 상민 «연결 완료되면 바로 닫으면 안 됨? 리소스 아깝게») — 차례가 다 끝나면 화면이 도우미를 닫아 달라고 부른다.
  const closes = () => (srv.closeCalls || []).slice();
  const pickGo = async (keys) => { for (const k of keys) await press(tile("app:" + k)); await press(q(".cnh-sel-go"), 120); await press(modal().go, 260); };
  const linked = (app) => { srv.apps = srv.apps.map((a) => a.app === app ? { ...a, routes: [{ kind: "app", state: "collecting" }] } : a); };
  const look = async () => { window.dispatchEvent(new Event("focus")); await sleep(500); };
  const RETRY = HUB.HELPER_CLOSE_RETRY_MS || 20000;
  //  FP7 (#6584 · 원준 2026-12-28 «하나 수정하면 모든 다른 앱들도 다 수정해야지») 칸을 골라 시작하면 — 도우미가 맡는 칸은 첫 화면이 먼저 열리고, 바로 연결 칸은 허용 화면이 열린다.
  await step("fp7", async () => {
    const TOK = (app, label) => ({ app, label, app_ready: true, recommended: 0, blocked_before: [], routes: [{ kind: "token", state: "connect" }] });
    const G = "https://chatgpt.com/apps/x/connector_1";
    const AIS = (app, label) => ({ app, label, app_ready: false, recommended: 0, blocked_before: [], routes: [{ kind: "ai", state: "connect", ai_app: app, connection_only: true },
      { kind: "ai", provider: "chatgpt", state: "connect", ai_app: app, ai_connect_url: G, connection_only: true }] });
    const GOOGLE = { app: "google", label: "구글", app_ready: false, recommended: 1, blocked_before: [0], routes: [{ kind: "app", state: "preparing" }, { kind: "ai", state: "connect", ai_app: "gmail" }] };
    const out = {}; let n = 0;
    for (const [key, rows, ai] of [["app:figma", [TOK("figma", "피그마")]], ["app:clickup", [TOK("clickup", "클릭업")]], ["app:zotero", [TOK("zotero", "조테로")]], ["code:github", [TOK("github", "깃허브")]], ["code:gitlab", [TOK("gitlab", "깃랩")]],
      ["app:google", [GOOGLE]], ["app:onedrive", [AIS("onedrive", "원드라이브")]], ["app:dropbox", [AIS("dropbox", "드롭박스")], "codex"], ["app:outlook", [AIS("outlook", "아웃룩")]],
      ["db:supabase", []], ["db:neon", []], ["db:gcloud", []], ["db:other", []], ["app:slack", [APP("slack", "슬랙", "connect")]], ["app:notion", [APP("notion", "노션", "connect")]], ["app:linear", [APP("linear", "리니어", "connect")]]]) {
      const D = mkDrive(), primed = []; D.api.prime = (sid, url) => { primed.push(sid + " " + url); return true; }; D.api.page = (h, url) => { primed.push("허용 화면"); h.replaceChildren(); return { destroy() {} }; };
      srv = { ...base(), apps: rows, repos: [], dbs: [], claude: ai !== "codex", codex: ai === "codex" };
      await mount("normal", { drive: D, admin: true, userId: "u-fp7-" + (n++) });
      await press(tile(key)); await press(q(".cnh-sel-go"), 120); const m = modal(); if (m) await press(m.go, 260);
      const web = primed[0]?.startsWith("box-1 ") && D.nav; let say = null;
      if (web && key === "code:gitlab") { D.nav("https://gitlab.com/users/sign_in"); await sleep(60); say = q(".cnh-now").textContent; }
      out[key] = { primed, asked: D.start.length, ...(say ? { say } : {}) };
    }
    srv = base(); return out;
  });
  await step("h1", async () => {
    const D = mkDrive(); srv = base(); await mount("normal", { drive: D });
    await pickGo(["slack"]);
    const before = { calls: closes().length, term: !!q(".stub-term") };
    linked("slack"); await look();
    const first = closes();
    const after = { s: D.sDestroy, b: D.bDestroy, term: !!q(".stub-term"), end: vis(".cnh-plan-end") ? q(".cnh-plan-end-t").textContent : null, sheet: vis(".cnh-sheet"), toast: toasts() };
    //  화면을 통째로 다시 그려도(주소가 바뀌었다) 닫은 세션의 대화 · 브라우저를 다시 세우지 않는다.
    cur.select(null); await sleep(100);
    await sleep(RETRY * 3 + 1000); await look(); await look();
    const later = { calls: closes().length, sheet: vis(".cnh-sheet"), end: vis(".cnh-plan-end"), session: D.session.length, browser: D.browser.length, term: !!q(".stub-term") };
    srv = base(); return { before, first, after, later };
  });
  await step("h2", async () => {
    //  남은 앱이 있다 — 부르지 않는다. 나머지까지 끝나면 그때 한 번.
    const D = mkDrive(); srv = base(); await mount("normal", { drive: D });
    await pickGo(["slack", "notion"]); linked("slack"); await look();
    const left = { calls: closes().length, name: q(".cnh-sh-name").textContent };
    await sleep(RETRY + 1000); left.later = closes().length;
    linked("notion"); await look(); left.done = closes().length;
    //  도우미가 일하는 중(세션 목록이 그렇게 말한다) — 부르지 않고, 쉬면 부른다.
    const D2 = mkDrive(); D2.busy = true; srv = base(); await mount("normal", { drive: D2 });
    await pickGo(["slack"]); linked("slack"); await look();
    const busy = { calls: closes().length, end: vis(".cnh-plan-end") };
    await sleep(RETRY * 2 + 1000); busy.later = closes().length;
    D2.busy = false; await sleep(RETRY + 1000); busy.idle = closes().length;
    //  로그인 넘김이 걸려 있다 — 부르지 않고, 돌려받으면 부른다.
    const D3 = mkDrive(); srv = base(); await mount("normal", { drive: D3 });
    await pickGo(["slack"]); D3.handoff(true); await sleep(40); linked("slack"); await look();
    const hand = { calls: closes().length, end: vis(".cnh-plan-end") };
    await sleep(RETRY + 1000); hand.later = closes().length;
    D3.handoff(false); await sleep(300); hand.back = closes().length;
    //  물음이 걸려 있다(session_ask_choice) — 부르지 않고, 답이 나면 부른다.
    const D4 = mkDrive(); srv = base();
    srv.asks = [{ id: "a9", kind: "choice", kind_label: "고르기", title: "어느 채널?", session_id: "box-1", status: "open", created_at: "2026-12-14T00:00:00Z", resolved_at: null, result: null,
      payload: { question: "어느 채널을 가져올까요?", options: [{ id: "all", label: "전부" }], allow_other: false } }];
    await mount("normal", { drive: D4 });
    await pickGo(["slack"]); await sleep(300); const dock = vis(".cnh-ask"); linked("slack"); await look();
    const ask = { dock, calls: closes().length };
    await sleep(RETRY + 1000); ask.later = closes().length;
    srv.asks = []; await sleep(16000); await look(); ask.answered = closes().length;
    //  사람이 도우미와의 대화를 펴 두었다 — 부르지 않고, 대화를 닫으면 부른다.
    const D5 = mkDrive(); srv = base(); await mount("normal", { drive: D5 });
    await pickGo(["slack"]); await press(q(".cnh-trouble"), 80); linked("slack"); await look();
    const talk = { open: vis(".cnh-talk-h"), calls: closes().length };
    await sleep(RETRY + 1000); talk.later = closes().length;
    await press(q(".cnh-talk-x"), 200); talk.shut = closes().length;
    srv = base(); return { left, busy, hand, ask, talk };
  });
  await step("h3", async () => {
    const D = mkDrive(); srv = base(); await mount("normal", { drive: D });
    srv.closeAns = (n) => (n < 3 ? { closed: false, session_id: "box-1", why: "working", retry: true } : { closed: true, session_id: "box-1" });
    await pickGo(["slack"]); linked("slack"); await look();
    const a = { calls: closes().length, s: D.sDestroy, term: !!q(".stub-term") };
    await sleep(RETRY + 500); const b = { calls: closes().length, s: D.sDestroy };
    await sleep(RETRY + 500); const c = { calls: closes().length, s: D.sDestroy, term: !!q(".stub-term") };
    await sleep(RETRY * 3); await look(); const d = { calls: closes().length, toast: toasts() };
    srv = base(); return { a, b, c, d };
  });
  await step("h4", async () => {
    const run = async (ans, waits) => {
      const D = mkDrive(); srv = base(); srv.closeAns = ans; await mount("normal", { drive: D });
      await pickGo(["slack"]); linked("slack"); await look();
      const first = closes().length;
      await sleep(RETRY * waits + 1000); await look();
      return { first, later: closes().length, s: D.sDestroy, end: vis(".cnh-plan-end"), toast: toasts() };
    };
    const denied = await run({ status: 403, error: "연결 도우미 세션이 아닙니다" }, 3);
    const same = await run({ closed: false, session_id: null, why: "none", retry: false }, 3);
    const broken = await run({ status: 500, error: "서버 고장" }, 2);
    const cap = await run({ closed: false, session_id: "box-1", why: "working", retry: true }, (HUB.HELPER_CLOSE_TRIES || 15) + 5);
    srv = base(); return { denied, same, broken, cap, tries: HUB.HELPER_CLOSE_TRIES };
  });
  await step("h5", async () => {
    const D = mkDrive(); srv = base(); await mount("normal", { drive: D });
    await pickGo(["slack"]); linked("slack"); await look();
    const closed = { calls: closes(), term: !!q(".stub-term") };
    //  끝 칸을 닫고 새 차례 — 서버는 «닫힌 box-1 대신 새로 열었다» 고 답한다.
    await press(q(".cnh-plan-fin"), 150);
    D.sid = "box-2";
    await pickGo(["notion"]);
    const next = { sids: D.sids.slice(), term: q(".stub-term")?.dataset.sid ?? null, browser: D.browser[D.browser.length - 1], sheet: vis(".cnh-sheet"), name: q(".cnh-sh-name")?.textContent ?? null, calls: closes().length };
    linked("notion"); await look();
    const done = { calls: closes(), term: !!q(".stub-term") };
    srv = base(); return { closed, next, done };
  });
  await step("h6", async () => {
    const say = (text) => { const now = new Date().toISOString(); return [
      { type: "assistant", timestamp: now, message: { role: "assistant", content: [{ type: "text", text }] } },
      { type: "system", subtype: "turn_duration", timestamp: now },
    ].map((x) => JSON.stringify(x)).join("\n"); };
    const POLL = HUB.NOTE_POLL_MS || 6000;
    //  가져오는 중에 서버 정비가 도우미를 닫았다 — 대화 기록을 더는 못 읽는다(404). 마지막 말은 그대로 남는다.
    const D = mkDrive(); srv = base(); srv.transcript = say("노션 워크스페이스에 로그인해 주세요.");
    await mount("normal", { drive: D });
    await pickGo(["slack", "notion"]); await sleep(400);
    const shown = { note: vis(".cnh-note"), text: q(".cnh-note-t")?.textContent ?? null };
    srv.transcript = null; const r0 = srv.trReads || 0;
    await sleep(POLL * 3 + 500);
    const gone = { note: vis(".cnh-note"), text: q(".cnh-note-t")?.textContent ?? null, reads: (srv.trReads || 0) - r0, toast: toasts(), sheet: vis(".cnh-sheet") };
    //  화면이 닫았다(차례가 끝났다) — 말 읽기를 멈추고, 쥐고 있던 말을 지우지 않는다.
    const D2 = mkDrive(); srv = base(); srv.transcript = say("슬랙 연결을 마쳤어요.");
    await mount("normal", { drive: D2 });
    await pickGo(["slack"]); await sleep(400);
    const before = q(".cnh-note-t")?.textContent ?? null;
    linked("slack"); await look();
    const r1 = srv.trReads || 0;
    await sleep(POLL * 3 + 500);
    const closed = { calls: closes().length, before, text: q(".cnh-note-t")?.textContent ?? null, reads: (srv.trReads || 0) - r1, end: vis(".cnh-plan-end"), toast: toasts() };
    srv = base(); return { shown, gone, closed };
  });
  //  (#6173 윈도우 피드백 «슬랙 누르면 창 뜨는 게 너무 오래 걸려 · 무조건 먼저 띄우고 로딩») — 세션을 세우는 동안(서버 1.2초) 창은 이미 서 있다.
  await step("s31", async () => {
    const D = mkDrive(); D.delay = 1200; srv = base(); await mount("normal", { drive: D });
    await press(tile("app:slack")); await press(q(".cnh-sel-go"), 120); await press(modal().go, 150);
    const early = { sheet: vis(".cnh-sheet"), name: q(".cnh-sh-name")?.textContent ?? null, cover: vis(".cnh-web-cover") ? [q(".cnh-cover-t").textContent, q(".cnh-cover-s").textContent] : null,
      web: !!q(".cnh-web .stub-web"), browser: D.browser.length, start: D.start.length, help: vis(".cnh-help-foot"), nowT: q(".cnh-now-t")?.textContent ?? null, plan: qa(".cnh-plan-i").map((i) => i.dataset.key + ":" + i.dataset.state), sel: vis(".cnh-selbar") };
    await sleep(1400);
    const late = { sheet: vis(".cnh-sheet"), web: !!q(".cnh-web .stub-web"), browser: D.browser, session: D.session, help: vis(".cnh-help-foot"), coverS: vis(".cnh-web-cover") ? q(".cnh-cover-s").textContent : null, sel: vis(".cnh-selbar") };
    //  기다리는 동안 [작게 보기] 로 접으면 접힌 채로 남는다(서버 답이 와도 창을 다시 펴지 않는다).
    const D2 = mkDrive(); D2.delay = 900; await mount("normal", { drive: D2 });
    await press(tile("app:notion")); await press(q(".cnh-sel-go"), 120); await press(modal().go, 120);
    await press(q(".cnh-mini"), 80);
    const mini = { sheet: vis(".cnh-sheet"), qbar: vis(".cnh-qbar") };
    await sleep(1100);
    const miniLate = { sheet: vis(".cnh-sheet"), qbar: vis(".cnh-qbar") };
    //  실패 — 먼저 띄운 창을 걷고 차례를 비운다(고른 칸은 남아 다시 누를 수 있다).
    const D3 = mkDrive("throw"); D3.delay = 600; await mount("normal", { drive: D3 });
    await press(tile("app:slack")); await press(q(".cnh-sel-go"), 120); await press(modal().go, 120);
    const failEarly = vis(".cnh-sheet");
    await sleep(800);
    const failed = { sheet: vis(".cnh-sheet"), qbar: vis(".cnh-qbar"), toast: toasts(), sel: snap().sel, tiles: snap().tiles["app:slack"] };
    srv = base(); return { early, late, mini, miniLate, failEarly, failed };
  });
  //  (#6173 윈도우 피드백 «슬랙 · 노션 누르면 다시 지피티 로그인(1/2)으로 올라가는데 거기만 강조») — AI 가 없어 앱 가져오기가 막혔는데
  //   AI 로그인 칸이 사람을 기다리면(data-wait="login") 그 칸만 밝힌다. 칸 자체는 ai-login-panel 이 그린다(시험은 표식만 단다 — 실물은 app-ai-login.test.mjs O6).
  await step("s32", async () => {
    const D = mkDrive(); srv = base(); srv.claude = false; await mount("normal", { drive: D });
    const it = qa("#cnhAiList .ob-ai-item").find((x) => /Codex|ChatGPT/.test(x.textContent));
    const p = document.createElement("div"); p.className = "aiacct-login"; p.dataset.wait = "login";
    const li = document.createElement("li"); li.className = "ob-gs"; li.dataset.state = "on"; li.textContent = "브라우저에서 ChatGPT 로그인 (2/2)"; p.append(li); it.append(p);
    await press(tile("app:slack")); await press(q(".cnh-sel-go"), 150);
    const on = { lspot: it.classList.contains("cnh-lspot"), root: q(".cnh").classList.contains("cnh-lspotting"), step: li.classList.contains("cnh-lspot-step"), toast: toasts(), flash: q('.cnh-panel[data-sec="ai"]').classList.contains("cnh-flash"), go: snap().sel?.go ?? null, start: D.start.length,
      dim: /\d{3,}px/.test(getComputedStyle(p).boxShadow) && getComputedStyle(p).zIndex === "6" };
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await sleep(40);
    const esc = { lspot: it.classList.contains("cnh-lspot"), root: q(".cnh").classList.contains("cnh-lspotting") };
    //  기다리는 로그인이 없으면 종전대로(AI 칸 깜빡임 · «AI 계정을 먼저»).
    await mount("normal", { drive: mkDrive() });
    await press(tile("app:slack")); await press(q(".cnh-sel-go"), 150);
    const none = { lspot: !!q(".cnh-lspot"), toast: toasts(), flash: q('.cnh-panel[data-sec="ai"]').classList.contains("cnh-flash") };
    srv = base(); return { on, esc, none };
  });
  //  (#5999 · 2026-12-12 상민 «유저가 로그인해야 하면 해야 하는 앱을 프론트에 보여주고 로그인받고» · «병렬연결» 의 첫 걸음) 바로 연결 —
  //   로그인형 앱은 AI 에 맡기지 않고 가져오기 창이 허용 화면을 바로 연다. 허용을 마치고 돌아오면 곧바로 상태를 읽고 다음 앱의 허용 화면으로 간다.
  /** 그 일을 하는 동안 평소 브라우저로 나간 주소(window.open). */
  const openedBy = async (fn) => { const real = window.open, out = []; window.open = (u) => { out.push(String(u)); return null; }; try { await fn(); } finally { window.open = real; } return out; };
  //  이 창의 브라우저 칸을 보는 장면은 리니어로 한다(슬랙은 로그인 화면을 바꿔 싣는 규칙이 따로 있다 — s33).
  const planNow = () => qa(".cnh-plan-i").map((x) => x.dataset.key + ":" + x.dataset.state);
  const baseL = () => { const b = base(); b.apps = b.apps.map((a) => (a.app === "linear" ? APP("linear", "리니어", "connect") : a)); return b; };
  const mkDriveP = (mode) => {
    const D = mkDrive(mode); D.page = []; D.pDestroy = 0; D.pnav = null;
    D.api.page = (h, key, url, nav) => { D.page.push({ key, url }); D.pnav = nav; const n = document.createElement("div"); n.className = "stub-page"; n.dataset.url = url; h.replaceChildren(n); return { destroy() { D.pDestroy++; } }; };
    return D;
  };
  const collecting = (app) => { srv.apps = srv.apps.map((a) => a.app === app ? { ...a, routes: [{ kind: "app", state: "collecting" }] } : a); };
  const dface = () => ({ sheet: vis(".cnh-sheet"), who: q(".cnh-now")?.dataset.who ?? null, nowT: q(".cnh-now-t")?.textContent ?? null, note: vis(".cnh-note"), help: vis(".cnh-help-foot"),
    steps: qa(".cnh-step").map((x) => x.textContent + ":" + x.dataset.state), plan: qa(".cnh-plan-i").map((x) => x.dataset.key + ":" + x.dataset.state), page: q(".stub-page")?.dataset.url ?? null, term: !!q(".stub-term") });
  await step("s11", async () => {
    Object.defineProperty(navigator, "userAgent", { configurable: true, get: () => "Mozilla/5.0 (Macintosh; Intel Mac OS X) Lively" });
    const D = mkDriveP(); srv = baseL(); await mount("normal", { drive: D });
    await press(tile("app:notion")); await press(tile("app:linear")); await press(q(".cnh-sel-go"), 120); await press(modal().go, 400);
    const a = { ...dface(), start: D.start.length, calls: (srv.authzCalls || []).map((c) => c.app + ":" + JSON.stringify(c.body)), pages: D.page.map((x) => x.key + "|" + x.url) };
    a.passkey = !!q(".cnh-now-key");
    delete navigator.userAgent;
    //  사람이 허용을 마쳤다 — 중계가 돌려보낸 화면으로 탭이 바뀌고, 서버에서는 수집이 켜졌다.
    collecting("notion"); D.pnav("https://lively.example.invalid/ui/?notion=ok#/connect/notion"); await sleep(500);
    const b = { ...dface(), start: D.start.length, calls: (srv.authzCalls || []).map((c) => c.app), pages: D.page.map((x) => x.url), pDestroy: D.pDestroy, toast: toasts() };
    collecting("linear"); D.pnav("https://lively.example.invalid/ui/?linear=ok#/connect/linear"); await sleep(500);
    const c = { plan: qa(".cnh-plan-i").map((x) => x.dataset.key + ":" + x.dataset.state), end: vis(".cnh-plan-end"), start: D.start.length, session: D.session.length };
    srv = base(); return { a, b, c };
  });
  //  (#6494 상민 2026-12-17 «워크스페이스 주소 아는 사람이 얼마나되겠니 · 슬랙 계정으로 로그인한 후 워크스페이스 선택하는 플로우로») 바로 연결의 슬랙 —
  //   매니지드의 허용 주소는 계정 서버 중계(app.lvly.io/oauth/slack/start)다. 로그인 안 된 칸은 중계 → 허용 화면 → «워크스페이스의 Slack URL»
  //   (workspace-signin?redir=/oauth?…)로 간다. 그 화면에 서면 같은 redir 을 단 이메일 로그인 화면으로 바꿔 싣고, 로그인 뒤 슬랙 앱으로
  //   빠지면 허용 주소로 한 번 다시 싣는다. (#6205 는 slack.com 허용 주소일 때만 로그인 화면을 먼저 열어 매니지드에선 한 번도 걸리지 않았다.)
  const SLACK_RELAY = "https://app.lvly.io/oauth/slack/start?state=s&gw=https%3A%2F%2Fws.app.lvly.io";
  const SLACK_REDIR = "/oauth?client_id=1.2&scope=channels%3Ahistory&state=r&granular_bot_scope=1&team=";
  const SLACK_WSI = "https://slack.com/workspace-signin?redir=" + encodeURIComponent(SLACK_REDIR);
  const SLACK_LOGIN = "https://slack.com/signin?redir=" + encodeURIComponent(SLACK_REDIR);
  /** 팀 차례의 슬랙 안내(평소 브라우저) — 평소 가져오기에는 서지 않는다. */
  const sg = () => ({ on: vis(".cnh-sg"), phase: q(".cnh-sg")?.dataset.phase ?? null, go: vis(".cnh-sg-go") ? q(".cnh-sg-go").textContent : null, more: qa(".cnh-sg-acts button:not(.cnh-sg-go)").filter((b) => b.offsetParent).map((b) => b.textContent), frame: vis(".cnh-web-frame"), nowT: q(".cnh-now-t")?.textContent ?? null });
  const slackDirect = async (url) => {
    const D = mkDriveP(); srv = base();
    srv.authz = { slack: { ok: true, authorization_url: url } };
    await mount("normal", { drive: D });
    await press(tile("app:slack")); await press(q(".cnh-sel-go"), 120); await press(modal().go, 400);
    return D;
  };
  await step("s33", async () => {
    const D = await slackDirect(SLACK_RELAY);
    const a = { pages: D.page.map((x) => x.key + "|" + x.url), guide: sg().on, frame: vis(".cnh-web-frame"), sw: q(".cnh-switch-browser")?.textContent ?? null, who: q(".cnh-now")?.dataset.who ?? null, sub: q(".cnh-now-s")?.textContent ?? null, calls: (srv.authzCalls || []).map((c) => c.app) };
    D.pnav(SLACK_WSI); await sleep(60);                       // R2 슬랙이 주소 입력 화면으로 돌렸다
    const b = { pages: D.page.map((x) => x.url), pDestroy: D.pDestroy };
    D.pnav(SLACK_LOGIN + "#/signin"); await sleep(60);        // R3 로그인 화면 안에서 움직였다(이메일 · 확인 코드)
    const c = { pages: D.page.length, pDestroy: D.pDestroy };
    D.pnav("https://app.slack.com/client/T01/C02"); await sleep(80);   // R4 로그인 뒤 슬랙 앱으로 빠졌다
    const d = { pages: D.page.map((x) => x.url), pDestroy: D.pDestroy };
    D.pnav("https://app.slack.com/client/T01/C03"); await sleep(60);   // R5 허용 주소로 다시 연 칸
    const e = { pages: D.page.length, pDestroy: D.pDestroy };
    srv = base(); return { a, b, c, d, e };
  });
  await step("s33b", async () => {
    //  R6 이미 로그인 — 중계 뒤 허용 화면이 바로 선다
    let D = await slackDirect(SLACK_RELAY);
    D.pnav("https://lvly.slack.com/oauth?client_id=1.2&state=r"); await sleep(60);
    const signed = { pages: D.page.length, pDestroy: D.pDestroy };
    //  R7 사람이 로그인 화면의 «워크스페이스 URL을 입력해 보세요» 를 골랐다(redir 없음)
    D.pnav("https://slack.com/workspace-signin"); await sleep(60);
    const chose = { pages: D.page.length, pDestroy: D.pDestroy };
    //  R8 주소 입력 화면이 거듭 온다(슬랙이 로그인 화면을 다시 돌린다) — 상한(2)까지만
    for (let i = 0; i < 5; i++) { D.pnav(SLACK_WSI + "&n=" + i); await sleep(50); }
    const loop = { logins: D.page.filter((x) => x.url === SLACK_LOGIN).length, pages: D.page.length };
    //  R8 경계 — [다시 열기] 로 새로 시작하면 다시 센다(새 시도의 첫 주소 입력 화면은 바꿔 싣는다)
    srv = base(); D = await slackDirect(SLACK_RELAY);
    D.pnav(SLACK_WSI); await sleep(60);
    const fresh = { pages: D.page.map((x) => x.url) };
    srv = base(); return { signed, chose, loop, fresh };
  });
  await step("s33c", async () => {
    //  R9 직결(셀프호스트 — 허용 주소가 slack.com) — 그대로 열고, 주소 입력 화면이면 바꿔 싣는다
    const AUTH = "https://slack.com/oauth/v2/authorize?client_id=1.2&state=s";
    const D = await slackDirect(AUTH);
    const first = D.page.map((x) => x.url);
    D.pnav(SLACK_WSI); await sleep(60);
    const swapped = D.page.map((x) => x.url);
    //  R11 다른 앱(노션) 칸은 슬랙 주소 입력 화면을 봐도 바꿔 싣지 않는다
    const N = mkDriveP(); srv = base();
    srv.authz = { notion: { ok: true, authorization_url: "https://api.notion.com/v1/oauth/authorize?state=x" } };
    await mount("normal", { drive: N });
    await press(tile("app:notion")); await press(q(".cnh-sel-go"), 120); if (modal()) await press(modal().go, 400); else await sleep(400);
    const nFirst = N.page.map((x) => x.url);
    if (N.pnav) { N.pnav(SLACK_WSI); await sleep(60); }
    const notion = { first: nFirst, pages: N.page.length, pDestroy: N.pDestroy, wired: !!N.pnav };
    srv = base(); return { AUTH, first, swapped, notion };
  });
  await step("s33d", async () => {
    //  R12 평소 가져오기에서 사람이 [기본 브라우저에서 로그인] 을 골랐다 — 안내 화면 없이 그 주소를 평소 브라우저로 열고, [앱에서 다시 열기] 로 돌아온다. 이어지면 다음 앱으로 간다.
    const AUTH = "https://slack.com/oauth/v2/authorize?client_id=1.2&state=s", out = {};
    for (const [k, url] of [["relay", SLACK_RELAY], ["self", AUTH]]) {
      const D = await slackDirect(url);
      const outs = await openedBy(() => press(q(".cnh-switch-browser"), 400));
      const outside = { outs, guide: sg().on, frame: vis(".cnh-web-frame"), nowT: q(".cnh-now-t")?.textContent ?? null, sw: q(".cnh-switch-browser")?.textContent ?? null, pages: D.page.length };
      const again = await openedBy(() => press(q(".cnh-switch-browser"), 400));
      out[k] = { outside, back: { outs: again, pages: D.page.map((x) => x.url), frame: vis(".cnh-web-frame") } };
    }
    srv = base(); return { AUTH, ...out };
  });
  await step("s12", async () => {
    const D = mkDriveP(); srv = baseL(); srv.claude = false; srv.apps = [...srv.apps, APP("figma", "피그마", "connect")];
    await mount("normal", { drive: D });
    await press(tile("app:figma")); await press(tile("app:linear")); await press(q(".cnh-sel-go"), 120);
    if (modal()) await press(modal().go, 400); else await sleep(400);
    const r = { ...dface(), start: D.start.length, calls: (srv.authzCalls || []).map((c) => c.app), toast: toasts(), figmaPicked: tile("app:figma")?.dataset.state ?? null };
    srv = base(); return r;
  });
  await step("s13", async () => {
    const D = mkDriveP(); srv = baseL(); srv.authz = { linear: { status: 409, error: "리니어 앱이 아직 준비되지 않았어요" } };
    await mount("normal", { drive: D });
    await press(tile("app:linear")); await press(tile("app:notion")); await press(q(".cnh-sel-go"), 120); await press(modal().go, 400);
    const a = { ...dface(), retry: vis(".cnh-now-retry"), sub: q(".cnh-now-s")?.textContent ?? null, pages: D.page.length };
    srv.authz = {}; await press(q(".cnh-now-retry"), 400);
    const b = { ...dface(), calls: (srv.authzCalls || []).map((c) => c.app), pages: D.page.map((x) => x.url) };
    await press(q(".cnh-plan-skip"), 400);
    const c = { ...dface(), calls: (srv.authzCalls || []).map((c2) => c2.app), pages: D.page.map((x) => x.url) };
    srv = base(); return { a, b, c };
  });
  await step("s14", async () => {
    const D = mkDriveP(); srv = baseL(); srv.apps = [...srv.apps, APP("figma", "피그마", "connect")];
    await mount("normal", { drive: D });
    await press(tile("app:figma")); await press(tile("app:linear")); await press(q(".cnh-sel-go"), 120); await press(modal().go, 400);
    const a = { ...dface(), start: D.start.length };
    collecting("linear"); D.pnav("https://gw.example.invalid/oauth/callback?code=x&state=y"); await sleep(600);
    const b = { ...dface(), start: D.start.map((x) => x.text), session: D.session.length, pDestroy: D.pDestroy };
    srv = base(); return { a, b };
  });
  await step("s15", async () => {
    const D = mkDriveP(); srv = baseL(); srv.authz = { linear: { authorized: true, message: "이미 연결되어 있습니다" } };
    await mount("normal", { drive: D });
    await press(tile("app:linear")); await press(q(".cnh-sel-go"), 120);
    collecting("linear");
    await press(modal().go, 600);
    const r = { pages: D.page.length, start: D.start.length, plan: qa(".cnh-plan-i").map((x) => x.dataset.key + ":" + x.dataset.state), end: vis(".cnh-plan-end") };
    srv = base(); return r;
  });
  await step("s16", async () => {
    //  옛 셸(세션 없는 브라우저 칸을 못 준다) — 종전처럼 AI 가 맡는다.
    const D = mkDrive(); srv = base(); await mount("normal", { drive: D });
    await press(tile("app:slack")); await press(q(".cnh-sel-go"), 120); await press(modal().go, 400);
    const r = { start: D.start.length, calls: (srv.authzCalls || []).length, term: !!q(".stub-term") };
    srv = base(); return r;
  });
  await step("s17", async () => {
    //  바로 연결만 고른 차례 — 자료 정리 승인이 남아 있어도 승인 칸을 얹지 않고, 시작 전 창은 AI 얘기를 하지 않는다.
    const D = mkDriveP(); srv = base(); srv.hl = { needed: true, harnesses: [] }; await mount("normal", { drive: D });
    await press(tile("app:slack")); await press(q(".cnh-sel-go"), 120);
    const pts = Array.from(document.querySelectorAll(".ov-back:not(.closing) .cnh-pt-t")).map((x) => x.textContent);
    await press(modal().go, 400);
    const r = { pts, plan: qa(".cnh-plan-i").map((x) => x.dataset.key + ":" + x.dataset.state), start: D.start.length };
    srv = base(); return r;
  });
  await step("s18", async () => {
    //  화면을 떠났다 돌아온다 — 허용 화면 탭은 떠날 때 닫히고, 돌아오면 세션 없는 차례도 접힌 띠로 선다 · 펴면 같은 허용 화면이 다시 선다.
    const D = mkDriveP(); srv = baseL(); await mount("normal", { drive: D });
    await press(tile("app:linear")); await press(q(".cnh-sel-go"), 120); await press(modal().go, 400);
    const a = { pages: D.page.length, pDestroy: D.pDestroy };
    const D2 = mkDriveP(); await mount("normal", { drive: D2, keepRun: true });
    const b = { leftDestroy: D.pDestroy, qbar: vis(".cnh-qbar"), sheet: vis(".cnh-sheet"), qtext: q(".cnh-qbar")?.textContent ?? null };
    await press(q(".cnh-qbar"), 300);
    const c = { sheet: vis(".cnh-sheet"), pages: D2.page.map((x) => x.url), calls: (srv.authzCalls || []).map((x) => x.app) };
    srv = base(); return { a, b, c };
  });
  await step("s21", async () => {
    //  주소 답을 기다리는 사이 화면을 떠났다 돌아온다 — 그 칸을 다시 시작한다(주소를 새로 받는다). 창은 접힌 채.
    const D = mkDriveP(); srv = baseL(); srv.authzDelay = 400; await mount("normal", { drive: D });
    await press(tile("app:linear")); await press(q(".cnh-sel-go"), 120); await press(modal().go, 80);
    const D2 = mkDriveP(); srv.authzDelay = 0; await mount("normal", { drive: D2, keepRun: true });
    await sleep(700);
    const a = { calls: (srv.authzCalls || []).map((x) => x.app), qbar: vis(".cnh-qbar"), sheet: vis(".cnh-sheet") };
    await press(q(".cnh-qbar"), 300);
    const b = { sheet: vis(".cnh-sheet"), nowT: q(".cnh-now-t")?.textContent ?? null, pages: D2.page.map((x) => x.url) };
    srv = base(); return { a, b };
  });
  await step("externalPasskey", async () => {
    const D = mkDriveP(), calls = [], nativeOpen = window.open;
    const url = "https://linear.app/oauth/authorize?client_id=1.2&state=";
    window.open = (...args) => { calls.push(args); return null; };
    try {
      srv = baseL(); srv.authz = { linear: { authorization_url: url + "first" } };
      await mount("normal", { drive: D });
      await press(tile("app:linear")); await press(q(".cnh-sel-go"), 120); await press(modal().go, 400);
      D.pnav("https://example.invalid/signin?step=private");
      srv.authz.linear.authorization_url = url + "second";
      await press(q(".cnh-switch-browser"), 300);
      const outside = { ...dface(), label: q(".cnh-switch-browser")?.textContent, calls: calls.slice(), dropped: D.pDestroy };
      srv.authz.linear.authorization_url = url + "third";
      await press(q(".cnh-switch-browser"), 300);
      const inside = { pages: D.page.length, label: q(".cnh-switch-browser")?.textContent };
      await press(q(".cnh-switch-browser"), 300);
      collecting("linear"); window.dispatchEvent(new Event("focus")); await sleep(HUB.HUB_POLL_MS + 600);
      return { outside, inside, done: dface(), start: D.start.length };
    } finally { window.open = nativeOpen; srv = base(); }
  });
  await step("s22", async () => {
    //  윈도우 — «바로 연결» 칸에서 사람이 로그인하는 동안에도 암호 키 창 안내는 없다(#6496).
    Object.defineProperty(navigator, "userAgent", { configurable: true, get: () => "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Lively" });
    try {
      const D = mkDriveP(); srv = baseL(); srv.authzDelay = 250; await mount("normal", { drive: D });
      await press(tile("app:linear")); await press(q(".cnh-sel-go"), 120); await press(modal().go, 80);
      const opening = { nowT: q(".cnh-now-t")?.textContent ?? null, key: !!q(".cnh-now-key") };
      srv.authzDelay = 0; await sleep(600);
      const open = { nowT: q(".cnh-now-t")?.textContent ?? null, key: q(".cnh-now-key")?.textContent ?? null };
      D.pnav("https://gw.example.invalid/oauth/callback?code=x&state=y"); await sleep(300);
      const back = { nowT: q(".cnh-now-t")?.textContent ?? null, key: !!q(".cnh-now-key") };
      srv = base(); return { opening, open, back };
    } finally { delete navigator.userAgent; }
  });
  await step("s19", async () => {
    //  주소를 기다리는 사이 건너뛴다 — 답이 오면 곧바로 다음 앱을 시작한다(8초 틱을 기다리지 않는다).
    const D = mkDriveP(); srv = baseL(); srv.authzDelay = 300; await mount("normal", { drive: D });
    await press(tile("app:linear")); await press(tile("app:notion")); await press(q(".cnh-sel-go"), 120); await press(modal().go, 120);
    await press(q(".cnh-plan-skip"), 60);
    srv.authzDelay = 0; await sleep(900);
    const r = { plan: qa(".cnh-plan-i").map((x) => x.dataset.key + ":" + x.dataset.state), calls: (srv.authzCalls || []).map((x) => x.app), pages: D.page.map((x) => x.url) };
    srv = base(); return r;
  });
  //  (#6505 · 2026-12-17 상민 «건너뛰기 누른 적 없어 · 피그마 연결 지가 알아서 하다가 끝나니까 갑자기 건너뛰기로 보인거임» ·
  //   «건너뛰기 누르면 어차피 다음 거 연결 진행하라고 프롬프트 가지 않음?? 그 앞에 유저가 건너뛰기를 눌렀습니다 정도 붙이든가»)
  const kRows = () => qa(".cnh-plan-i").map((i) => i.dataset.key + ":" + i.dataset.state);
  const kNote = () => q(".cnh-plan-note")?.textContent ?? null;
  const kStarts = (D) => D.start.map((x) => x.text);
  //  E6 · E2 — 맡긴 앱(슬랙)을 건너뛰면 다음 말(노션)에 머리 · 연결 전이면 다시 읽어도 건너뜀 · 노션이 끝나 다음 말(피그마)엔 머리가 다시 붙지 않는다
  await step("skp1", async () => {
    const D = mkDrive(); srv = base(); srv.apps = [...srv.apps, APP("figma", "피그마", "connect")]; await mount("normal", { drive: D });
    await press(tile("app:slack")); await press(tile("app:notion")); await press(tile("app:figma")); await press(q(".cnh-sel-go"), 120); await press(modal().go, 260);
    await press(q('.cnh-plan-i[data-key="app:slack"] .cnh-plan-skip'), 300);
    const skipped = { rows: kRows(), note: kNote(), starts: kStarts(D) };
    window.dispatchEvent(new Event("focus")); await sleep(500);
    const still = { rows: kRows() };
    collecting("notion"); window.dispatchEvent(new Event("focus")); await sleep(500);
    const next = { rows: kRows(), starts: kStarts(D) };
    srv = base(); return { skipped, still, next };
  });
  //  E1 — 건너뛴 슬랙을 도우미가 마저 연결했다 → 슬랙 줄 «완료» · 넘어갈 때의 한 줄도 «연결 끝» · 알림
  await step("skp2", async () => {
    const D = mkDrive(); srv = base(); await mount("normal", { drive: D });
    await press(tile("app:slack")); await press(tile("app:notion")); await press(q(".cnh-sel-go"), 120); await press(modal().go, 260);
    await press(q('.cnh-plan-i[data-key="app:slack"] .cnh-plan-skip'), 300);
    const before = { rows: kRows(), note: kNote() };
    document.getElementById("toasts").replaceChildren();
    collecting("slack"); window.dispatchEvent(new Event("focus")); await sleep(500);
    const after = { rows: kRows(), note: kNote(), toast: toasts(), starts: kStarts(D) };
    srv = base(); return { before, after };
  });
  //  E7 — 맡긴 적 없는 칸(바로 연결 슬랙)을 건너뛰면 다음 말(피그마)엔 머리가 없다
  await step("skp3", async () => {
    const D = mkDriveP(); srv = base(); srv.apps = [...srv.apps, APP("figma", "피그마", "connect")]; await mount("normal", { drive: D });
    await press(tile("app:figma")); await press(tile("app:slack")); await press(q(".cnh-sel-go"), 120); await press(modal().go, 400);
    const first = kRows();
    await press(q('.cnh-plan-i[data-key="app:slack"] .cnh-plan-skip'), 400);
    const r = { first, rows: kRows(), starts: kStarts(D) };
    srv = base(); return r;
  });
  //  E9 — 슬랙 단추를 잡아 둔 채 슬랙을 건너뛰고, 한참(0.7초) 뒤 그 옛 단추를 또 누른다 → 노션은 그대로 지금 칸
  await step("skp4", async () => {
    const D = mkDrive(); srv = base(); srv.apps = [...srv.apps, APP("figma", "피그마", "connect")]; await mount("normal", { drive: D });
    await press(tile("app:slack")); await press(tile("app:notion")); await press(tile("app:figma")); await press(q(".cnh-sel-go"), 120); await press(modal().go, 260);
    const old = q('.cnh-plan-i[data-key="app:slack"] .cnh-plan-skip');
    await press(old, 700);
    const mid = { rows: kRows(), n: D.start.length };
    old.click(); await sleep(300);
    const r = { mid, rows: kRows(), n: D.start.length };
    srv = base(); return r;
  });
  //  E10 — 건너뛴 뒤 599ms 의 누름은 받지 않고(경계 안) · 600ms 의 누름은 받는다(경계). 화면의 시계(Date.now)를 장면이 쥔다 — 타이머가 늦게 깨도 경계가 정확하다.
  await step("skp5", async () => {
    const D = mkDrive(); srv = base(); srv.apps = [...srv.apps, APP("figma", "피그마", "connect")]; await mount("normal", { drive: D });
    await press(tile("app:slack")); await press(tile("app:notion")); await press(tile("app:figma")); await press(q(".cnh-sel-go"), 120); await press(modal().go, 260);
    const realNow = Date.now; let clock = realNow(); Date.now = () => clock;
    try {
      q('.cnh-plan-i[data-key="app:slack"] .cnh-plan-skip').click(); await sleep(150);
      clock += 599; const btn599 = q('.cnh-plan-i[data-key="app:notion"] .cnh-plan-skip'); btn599?.click(); await sleep(150);
      const inside = { btn: !!btn599, rows: kRows(), n: D.start.length };
      clock += 1; const btn600 = q('.cnh-plan-i[data-key="app:notion"] .cnh-plan-skip'); btn600?.click(); await sleep(300);
      return { inside, btn600: !!btn600, rows: kRows(), starts: kStarts(D) };
    } finally { Date.now = realNow; srv = base(); }
  });
  //  E11 — 첫 말(슬랙)을 넣는 데 1.5초 걸린다 · 그사이 슬랙을 건너뛴다 → 곧바로 «건너뜀» · 넣기가 끝나면 8초 틱 전에 노션을 맡긴다(머리 포함)
  await step("skp6", async () => {
    const D = mkDrive(); D.delay = 1500; srv = base(); await mount("normal", { drive: D });
    await press(tile("app:slack")); await press(tile("app:notion")); await press(q(".cnh-sel-go"), 120); await press(modal().go, 200);
    await press(q('.cnh-plan-i[data-key="app:slack"] .cnh-plan-skip'), 100);
    const now = { rows: kRows(), n: D.start.length };
    D.delay = 20; await sleep(1500);
    const r = { now, rows: kRows(), starts: kStarts(D) };
    srv = base(); return r;
  });
  //  E13 — 도우미에게 맡긴 자료 정리 승인 칸을 건너뛴다 → 다음 말의 머리는 «Claude 자료 정리 승인» 이라 부른다(«연결» 이 아니다)
  await step("skp8", async () => {
    const D = mkDrive(); srv = base(); srv.hl = { needed: true, harnesses: [] }; await mount("normal", { drive: D });
    await press(tile("app:slack")); await press(q(".cnh-sel-go"), 120); const m = modal(); if (m) await press(m.go, 300);
    const first = { rows: kRows(), starts: kStarts(D) };
    await press(q('.cnh-plan-i[data-key="seat:claude"] .cnh-plan-skip'), 400);
    const r = { first, rows: kRows(), starts: kStarts(D) };
    srv = base(); return r;
  });
  //  E14 — 건너뛰어 알린 앱(슬랙)을 다시 골라 맡겼다가 또 건너뛴다 → 다음 말에 다시 알린다
  await step("skp9", async () => {
    const D = mkDrive(); srv = base(); srv.apps = [...srv.apps, APP("figma", "피그마", "connect")]; await mount("normal", { drive: D });
    await press(tile("app:slack")); await press(tile("app:notion")); await press(q(".cnh-sel-go"), 120); await press(modal().go, 260);
    await press(q('.cnh-plan-i[data-key="app:slack"] .cnh-plan-skip'), 700);
    const told = kStarts(D);
    //  창을 접고 슬랙 · 피그마를 다시 골라 도는 차례 뒤에 붙인다
    await press(q(".cnh-mini"), 100); await press(tile("app:slack")); await press(tile("app:figma")); await press(q(".cnh-sel-go"), 150); { const m2 = modal(); if (m2) await press(m2.go, 300); }
    const repicked = kRows();
    collecting("notion"); window.dispatchEvent(new Event("focus")); await sleep(500);
    if (!vis(".cnh-plan-skip")) { await press(q(".cnh-qbar"), 150); }
    const mid = { rows: kRows(), starts: kStarts(D) };
    await press(q('.cnh-plan-i[data-key="app:slack"] .cnh-plan-skip'), 400);
    const r = { told, repicked, mid, rows: kRows(), starts: kStarts(D) };
    srv = base(); return r;
  });
  //  E15 — 노션을 맡기다 실패했다(도우미가 받지 못함) → 그 노션을 건너뛰면 다음 말(피그마)엔 머리가 없다
  await step("skp10", async () => {
    const D = mkDrive(); srv = base(); srv.apps = [...srv.apps, APP("figma", "피그마", "connect")]; await mount("normal", { drive: D });
    await press(tile("app:slack")); await press(tile("app:notion")); await press(tile("app:figma")); await press(q(".cnh-sel-go"), 120); await press(modal().go, 260);
    D.mode = "throw"; collecting("slack"); window.dispatchEvent(new Event("focus")); await sleep(500);
    const failed = { rows: kRows(), starts: kStarts(D), toast: toasts() };
    D.mode = "ok";
    await press(q('.cnh-plan-i[data-key="app:notion"] .cnh-plan-skip'), 400);
    const r = { failed, rows: kRows(), starts: kStarts(D) };
    srv = base(); return r;
  });
  //  E16 — 깃허브 칸을 건너뛰었는데 계정이 이어졌다(#6498 의 코드 칸) → «완료» 로 올리되 [나중에 고르기] 로 친다 — 끝 칸에 [깃허브 저장소 선택] 이 남는다
  await step("skp11", async () => {
    const D = mkDriveP();
    srv = { ...base(), apps: [APP("github", "깃허브", "connect"), APP("notion", "노션", "connect")], githubCollection: { me_connected: true, enabled: false, scope: {} }, personalRepo: true };
    await mount("normal", { drive: D, admin: true });
    await press(tile("code:github")); await press(tile("app:notion")); await press(q(".cnh-sel-go"), 120); await press(modal().go, 400);
    await press(q('.cnh-plan-i[data-key="code:github"] .cnh-plan-skip'), 400);
    const skipped = kRows();
    srv.apps = [APP("github", "깃허브", "set_scope"), APP("notion", "노션", "connect")];
    window.dispatchEvent(new Event("focus")); await sleep(500);
    const promoted = { rows: kRows(), picker: !!document.querySelector(".rc-picker:not(.closing)") };
    srv.apps = [APP("github", "깃허브", "set_scope"), APP("notion", "노션", "collecting")];
    window.dispatchEvent(new Event("focus")); await sleep(600);
    const end = { rows: kRows(), endT: q(".cnh-plan-end-t")?.textContent ?? null, repoBtn: qa(".cnh-plan-end .cnh-plan-fin").map((y) => y.textContent) };
    srv = base(); return { skipped, promoted, end };
  });
  //  E12 — 마지막 AI 칸(노션)을 건너뛴다 → 더 맡기는 말이 없다
  await step("skp7", async () => {
    const D = mkDrive(); srv = base(); await mount("normal", { drive: D });
    await press(tile("app:slack")); await press(tile("app:notion")); await press(q(".cnh-sel-go"), 120); await press(modal().go, 260);
    collecting("slack"); window.dispatchEvent(new Event("focus")); await sleep(500);
    const mid = { rows: kRows(), n: D.start.length };
    await press(q('.cnh-plan-i[data-key="app:notion"] .cnh-plan-skip'), 400);
    const r = { mid, rows: kRows(), n: D.start.length };
    srv = base(); return r;
  });
  await step("s20", async () => {
    //  허용을 마치고 돌아왔는데 서버가 한참 «연결됨» 이라 하지 않는다 — «확인 중» 에 가두지 않고 까닭과 [다시 열기].
    const D = mkDriveP(); srv = baseL(); await mount("normal", { drive: D });
    await press(tile("app:linear")); await press(q(".cnh-sel-go"), 120); await press(modal().go, 400);
    D.pnav("https://gw.example.invalid/oauth/callback?code=x&state=y"); await sleep(400);
    const a = { nowT: q(".cnh-now-t")?.textContent ?? null, retry: vis(".cnh-now-retry") };
    const realNow = Date.now; Date.now = () => realNow() + 61_000;
    try { window.dispatchEvent(new Event("focus")); await sleep(500); } finally { Date.now = realNow; }
    const b = { nowT: q(".cnh-now-t")?.textContent ?? null, sub: q(".cnh-now-s")?.textContent ?? null, retry: vis(".cnh-now-retry"), plan: qa(".cnh-plan-i").map((x) => x.dataset.key + ":" + x.dataset.state) };
    srv = base(); return { a, b };
  });
  await step("s20e", async () => {
    //  (#6498) [허용] 뒤 이 워크스페이스가 아닌 주소의 콜백에 섰다 — 1분을 기다리지 않고 바로 까닭과 [다시 열기]. 내 콜백은 종전처럼 «확인 중».
    const D = mkDriveP(); srv = baseL(); srv.callbackUrl = "https://gw.example.invalid/oauth/callback"; await mount("normal", { drive: D });
    await press(tile("app:linear")); await press(q(".cnh-sel-go"), 120); await press(modal().go, 400);
    D.pnav("https://other-ws.example.invalid/oauth/callback?code=x&installation_id=9&state=a.b.c"); await sleep(400);
    const a = { nowT: q(".cnh-now-t")?.textContent ?? null, sub: q(".cnh-now-s")?.textContent ?? null, retry: vis(".cnh-now-retry"), plan: qa(".cnh-plan-i").map((x) => x.dataset.key + ":" + x.dataset.state) };
    srv = baseL(); srv.callbackUrl = "https://gw.example.invalid/oauth/callback";
    const D2 = mkDriveP(); await mount("normal", { drive: D2 });
    await press(tile("app:linear")); await press(q(".cnh-sel-go"), 120); await press(modal().go, 400);
    D2.pnav("https://GW.example.invalid:443/oauth/callback?code=x&state=y"); await sleep(400);
    const b = { nowT: q(".cnh-now-t")?.textContent ?? null, retry: vis(".cnh-now-retry") };
    srv = base(); return { a, b };
  });
  await step("code-pick", async () => {
    //  (#6498 · 2026-12-17 상민 «저장소 연결하기 버튼 떴는데 누를 수 있기 전에 다음 앱으로 넘어가») 깃허브 계정이 연결돼도 곧바로 다음 앱으로 가지 않는다 —
    //   이 자리에서 고르는 창이 뜨고, 저장해야 다음 앱이 시작된다.
    const D = mkDriveP(), created0 = posts("/api/ui/domainmap/repo/create").length;
    srv = { ...base(), apps: [APP("github", "깃허브", "connect"), APP("notion", "노션", "connect")], githubCollection: { me_connected: true, enabled: false, scope: {} }, personalRepo: true };
    await mount("normal", { drive: D, admin: true });
    await press(tile("code:github")); await press(tile("app:notion")); await press(q(".cnh-sel-go"), 120); await press(modal().go, 400);
    const opened = { calls: (srv.authzCalls || []).map((c) => c.app), pages: D.page.map((x) => x.url) };
    srv.apps = [APP("github", "깃허브", "set_scope"), APP("notion", "노션", "connect")];
    D.pnav("https://gw.example.invalid/ui/?github=ok#/connect/github"); await sleep(900);
    const a = { plan: qa(".cnh-plan-i").map((x) => x.dataset.key + ":" + x.dataset.state), nowT: q(".cnh-now-t")?.textContent ?? null,
      pick: vis(".cnh-code-pick"), later: vis(".cnh-code-later"), picker: !!document.querySelector(".rc-picker"), who: q(".cnh-now")?.dataset.who ?? null,
      calls: (srv.authzCalls || []).map((c) => c.app), pDestroy: D.pDestroy };
    await sleep(HUB.HUB_POLL_MS + 300);   // 상태를 다시 읽어도(8초 틱) 넘어가지 않는다
    const held = { plan: qa(".cnh-plan-i").map((x) => x.dataset.key + ":" + x.dataset.state), calls: (srv.authzCalls || []).map((c) => c.app) };
    //  고르는 창이 없으면(고치기 전) 누르지 않고 지나간다 — 단언이 «넘어갔다» 를 잡게.
    const box = document.querySelector('.rc-row input[aria-label="solo/diary 코드 작업"]');
    if (box) { await press(box); await press(document.querySelector(".rc-picker .rc-actions .btn-primary"), 900); }
    const b = { plan: qa(".cnh-plan-i").map((x) => x.dataset.key + ":" + x.dataset.state), calls: (srv.authzCalls || []).map((c) => c.app),
      created: posts("/api/ui/domainmap/repo/create").length - created0, picker: !!document.querySelector(".rc-picker:not(.closing)") };
    srv = base(); return { opened, a, held, b };
  });
  await step("code-later", async () => {
    //  (#6498) [나중에 고르기] — 그 칸은 끝으로 치고, 끝 칸에 [깃허브 저장소 선택]을 남긴다. 고르는 창을 그냥 닫으면 멈춘 채로 남는다.
    const D = mkDriveP();
    srv = { ...base(), apps: [APP("github", "깃허브", "connect")], githubCollection: { me_connected: true, enabled: false, scope: {} }, personalRepo: true };
    await mount("normal", { drive: D, admin: true });
    await press(tile("code:github")); await press(q(".cnh-sel-go"), 120); await press(modal().go, 400);
    srv.apps = [APP("github", "깃허브", "set_scope")];
    D.pnav("https://gw.example.invalid/ui/?github=ok#/connect/github"); await sleep(900);
    const x = document.querySelector(".rc-picker .ov-x, .rc-picker [aria-label='닫기'], .rc-picker .ov-close");
    if (x) x.click(); else document.querySelector(".rc-picker")?.remove();
    await sleep(300);
    const closed = { plan: qa(".cnh-plan-i").map((y) => y.dataset.key + ":" + y.dataset.state), pick: vis(".cnh-code-pick"), fin: !!q(".cnh-plan-end") };
    if (q(".cnh-code-later")) await press(q(".cnh-code-later"), 600);
    const done = { plan: qa(".cnh-plan-i").map((y) => y.dataset.key + ":" + y.dataset.state), endT: q(".cnh-plan-end-t")?.textContent ?? null,
      repoBtn: qa(".cnh-plan-end .cnh-plan-fin").map((y) => y.textContent),
      //  (#6498) 끝 칸 단추 — 붙지 않는다(사이 간격) · [닫기] 는 주 단추가 아니다
      gaps: qa(".cnh-plan-end .cnh-plan-fin").map((y) => y.getBoundingClientRect()).slice(1).map((r, i, arr) => r.top - qa(".cnh-plan-end .cnh-plan-fin")[i].getBoundingClientRect().bottom),
      closePrimary: qa(".cnh-plan-end .cnh-plan-fin").find((y) => y.textContent === HUB.HUB_COPY.close)?.classList.contains("btn-primary") ?? null };
    srv = base(); return { closed, done };
  });
  await step("s3", async () => {
    const D = mkDrive(); srv = base(); srv.claude = false; await mount("normal", { drive: D });
    await press(tile("app:slack"));
    const a = snap().sel;
    await press(q(".cnh-sel-go"), 120);
    const b = { sel: snap().sel, start: D.start.length, modal: !!modal(), toast: toasts() };
    srv.claude = true; window.dispatchEvent(new Event("focus")); await sleep(500);
    const c = { start: D.start.map((x) => x.text), sheet: !!snap().sheet, modal: !!modal() };
    srv = base(); return { a, b, c };
  });
  await step("s4", async () => {
    const D = mkDrive(); await mount("normal", { drive: D, take: ["slack", "notion", "../x"] });
    await sleep(300);
    return { start: D.start.map((x) => x.text), modal: !!modal(), s: snap() };
  });

  /* ── 웹(브라우저) — 앱에서 가져오기 ── */
  await step("w1", async () => {
    await mount("normal", {});
    await press(tile("app:slack")); await press(tile("app:notion"));
    const s = snap(); opened.length = 0;
    await press(q(".cnh-sel-go"), 200);
    return { s, opened: opened.slice() };
  });

  /* ── 처음 설정 — AI 칸만 밝힌다 ── */
  const spot = () => ({
    on: q(".cnh").classList.contains("cnh-spot"), coach: vis(".cnh-coach") ? q(".cnh-coach-t").textContent : null,
    //  #6065(시안) 뒤로 코드 · 데이터베이스는 앱 칸 안의 한 줄이다 — 앱 칸이 잠기면 함께 잠긴다(inert 는 자손까지).
    inert: ["welcome", "files", "apps"].filter((k) => { const n = k === "welcome" ? q(".cnh-welcome") : q('[data-sec="' + k + '"]'); return !!n && n.hasAttribute("inert"); }),
    aiInert: !!q('[data-sec="ai"]').closest("[inert]"),
    //  말풍선은 AI 칸 바로 위에 선다(위 · 아래 순서와 간격)
    coachAbove: (() => { const c = q(".cnh-coach"), a = q('[data-sec="ai"]'); if (!vis(c)) return null; const cr = c.getBoundingClientRect(), ar = a.getBoundingClientRect(); return cr.bottom <= ar.top && ar.top - cr.bottom < 40 && cr.left < ar.left + ar.width / 2; })(),
  });
  await step("o1", async () => {
    srv = base(); srv.claude = false; await mount("onboarding", { drive: mkDrive() }); const a = spot();
    await press(q(".cnh-coach-later"), 120); const b = spot();
    await press(q(".cnh-coach-later"), 120); const c = spot();
    await press(q(".cnh-coach-later"), 120); const d = spot();
    srv = base(); return { a, b, c, d, hash: location.hash };
  });
  await step("o2", async () => { srv = base(); srv.claude = false; await mount("normal", { first: true, drive: mkDrive() }); const r = spot(); srv = base(); return r; });
  await step("o3", async () => { await mount("onboarding", { drive: mkDrive() }); return spot(); });
  await step("o4", async () => {
    srv = base(); srv.claude = false; await mount("onboarding", { drive: mkDrive() }); const a = spot();
    srv.claude = true; window.dispatchEvent(new Event("focus")); await sleep(500); const b = spot();
    srv = base(); return { a, b };
  });

  /* ── 파일 걸음 — 올려도 머문다 ── */
  const fileStep = () => {
    const next = q('[data-up="next"]');
    return { on: q(".cnh").classList.contains("cnh-spot"), coach: vis(".cnh-coach") ? q(".cnh-coach-t").textContent : null,
      next: vis(next) ? next.textContent : null, skip: vis(".cnh-coach-later"),
      filesInert: q('[data-sec="files"]').hasAttribute("inert"), rows: qa(".cnh-fi").length };
  };
  const addFile = async (name) => {
    (q('.cnh-more:not([hidden]) [data-up="files"]') || q('[data-up="files"]')).click();
    const inp = document.body.querySelector(':scope > input[type="file"]');
    const dt = new DataTransfer(); dt.items.add(new File(["x"], name, { type: "text/plain" }));
    inp.files = dt.files; inp.dispatchEvent(new Event("change"));
    await sleep(120);
  };
  await step("o5", async () => {
    await mount("onboarding", { drive: mkDrive() });
    const before = fileStep();
    await addFile("a.txt");
    await sleep(1800);                       // 종전엔 1.2초 뒤 저절로 다음 칸으로 넘어갔다
    const one = fileStep();
    await addFile("b.txt"); await sleep(120);
    const two = fileStep();
    q('[data-up="next"]')?.click(); await sleep(150);
    const after = fileStep();
    return { before, one, two, after, hash: location.hash };
  });
  await step("o6", async () => {
    const folders = { list: async () => [{ path: "/Users/me/docs", name: "docs" }], pick: async () => null, remove: async () => true, scan: async () => [], read: async () => null, onChange: () => () => {} };
    await mount("onboarding", { drive: mkDrive(), desk: { folders } });
    await sleep(200);
    return fileStep();
  });

  /* ── 데이터베이스도 골라 맡긴다 ── */
  const face = (k) => { const n = tile(k); return n ? { state: n.dataset.state, role: n.getAttribute("role"), cbx: !!n.querySelector(".cnh-cbx") } : null; };
  await step("b1", async () => {
    const D = mkDrive(); await mount("normal", { drive: D, admin: true });
    //  (#6539) 회사 서버의 postgres 는 «다른 데이터베이스» 줄(연결됨), Neon 은 연결 전.
    const a = { neon: face("db:neon"), other: face("db:other") };
    await press(tile("db:neon")); await press(tile("app:slack"));
    const sel = snap().sel;
    await press(q(".cnh-sel-go"), 120);
    const m = modal(); if (m) await press(m.go, 300);
    return { a, sel, start: D.start.map((x) => x.text) };
  });
  await step("b2", async () => {
    await mount("normal", { admin: true });
    await press(tile("db:neon")); opened.length = 0;
    await press(q(".cnh-sel-go"), 200);
    return { opened: opened.slice() };
  });
  await step("b3", async () => {
    const D = mkDrive(); await mount("normal", { drive: D, admin: true, take: ["db-neon", "_db"] });
    await sleep(300);
    return { start: D.start.map((x) => x.text), modal: !!modal() };
  });

  /* ── 상세 — 한 페이지(목록 자리를 쓴다) ── */
  await step("d1", async () => {
    const D = mkDrive(); await mount("normal", { drive: D });
    const okKey = Object.entries(snap().tiles).find(([, v]) => v.startsWith("ok:"))[0];
    await press(tile(okKey), 300);
    const a = snap();
    await press(q(".cnh-page-back"), 100);
    const b = snap();
    //  AI 칸 — 연결된 AI 를 누르면 AI 계정 페이지, 다시 [← 가져오기]
    const aiOk = Array.from(document.querySelectorAll("#cnhAiList .ob-ai-item")).find((x) => x.querySelector(".ob-ai-ok"));
    aiOk?.querySelector(".ob-oc-t")?.click();
    await press(q(".cnh-account-all"), 150);
    const ai = snap();
    await press(q(".cnh-page-back"), 100);
    return { okKey, a, b, ai, aiBack: snap(), hadAi: !!aiOk, start: D.start.length };
  });
  await step("d2", async () => { await mount("normal", { drive: mkDrive(), pane: "_git" }); return snap(); });

  /* ── ChatGPT 길(#5999) — 상세의 [ChatGPT로 연결] 이 연결 도우미에게 넘어간다 ── */
  {
    const GPT = (state, o) => Object.assign({ kind: "ai", provider: "chatgpt", state, ai_app: "gmail", ai_connect_url: "https://chatgpt.com/apps/gmail/connector_x" }, o || {});
    const google = (claude, gpt) => ({ app: "google", label: "구글", app_ready: false, recommended: 1, blocked_before: [0],
      routes: [{ kind: "app", state: "preparing" }, { kind: "ai", state: claude, ai_app: "gmail" }].concat(gpt ? [gpt] : []) });
    const withGoogle = (g) => { srv = base(); srv.apps = srv.apps.map((a) => (a.app === "google" ? g : a)); };
    const part = () => q("#cn-chatgpt");
    const btnOf = (host, text) => Array.from((host || document.createElement("div")).querySelectorAll("button, a")).find((b) => b.textContent === text) || null;
    //  장면마다 다른 사람으로 연다 — 가져오기는 지난번에 읽은 칸을 먼저 그리는데(같은 사람일 때만), 그 칸으로 상세의 길이 정해지면
    //   이 장면이 바꿔 둔 앱 상태가 아니라 앞 장면의 것을 보게 된다.
    const openMore = async () => { for (let i = 0; i < 40 && !q("#cn-who"); i++) await sleep(25); const m = q("#cn-who"); if (m) m.open = true; await sleep(60); };
    for (const app of ["outlook", "onedrive"]) for (const ai of ["Claude", "ChatGPT"]) {
      const name = app === "outlook" ? "아웃룩" : "원드라이브";
      const key = app + ai;
      await step(key, async () => {
        const D = mkDrive(); srv = base(); srv.codex = true; srv.claude = true;
        const ms = { app, label: name, app_ready: false, recommended: app === "outlook" ? 1 : 0,
          blocked_before: [], routes: [
            ...(app === "outlook" ? [{ kind: "app", state: "preparing" }] : []),
            { kind: "ai", state: "connect", ai_app: app, connection_only: true },
            GPT("connect", { ai_app: app === "outlook" ? "outlookmail" : "sharepoint",
              ai_connect_url: "https://chatgpt.com/apps/" + app + "/connector_x", connection_only: true })] };
        srv.apps = srv.apps.filter(a => a.app !== app).concat(ms);
        await mount("normal", { drive: D, userId: "u-" + key });
        //  (#6531) 연결 전용 앱 칸도 체크칸이다 — 계정을 사람이 먼저 고르려면 하나만 골라 아래 띠의 [직접 연결]로 상세를 연다.
        const face = { state: tile("app:" + app)?.dataset.state ?? null, role: tile("app:" + app)?.getAttribute("role") ?? null };
        await press(tile("app:" + app), 120);
        await press(q(".cnh-sel-manual"), 250);
        const box = q("#cn-routes");
        const seen = { text: box?.textContent, links: Array.from(box?.querySelectorAll("a") || []).map(a => a.href), tools: !!q("#cn-tool") };
        await press(btnOf(box, ai + "로 연결"), 400);
        const result = { face, seen, starts: D.start.map(x => x.text), progress: q(".cnh-sheet")?.textContent || "" };
        srv = base(); return result;
      });
    }
    await step("msNative", async () => {
      const D = mkDrive(); srv = base(); srv.claude = true;
      srv.apps = srv.apps.filter(a => a.app !== "outlook").concat({
        app: "outlook", label: "아웃룩", app_ready: true, recommended: 1, blocked_before: [],
        routes: [{ kind: "app", state: "connect" }, { kind: "ai", state: "connected", ai_app: "outlook", connection_only: true }] });
      const before = calls.length;
      await mount("normal", { drive: D, pane: "outlook", userId: "u-ms-native" });
      await sleep(250);
      await press(btnOf(q("#cn-routes"), "연결"), 300);
      const r = { starts: D.start.length, consent: calls.slice(before).filter(c => c.post && c.p === "/api/ui/me/oauth/connect" && JSON.parse(c.body).server === "microsoft").length };
      srv = base(); return r;
    });
    /* ── (#6531 · 2026-12-17 상민) 연결 전용 앱(아웃룩 · 원드라이브)도 다른 앱과 함께 골라 한 번에 — 연결된 AI 가 하나면 묻지 않고 그 계정으로,
       둘이면 그 앱의 차례에 창이 «어느 계정으로?» 를 묻는다(상세로 돌려보내지 않는다) ── */
    const MS_APP = (app, label) => ({ app, label, app_ready: false, recommended: app === "outlook" ? 1 : 0, blocked_before: [],
      routes: [...(app === "outlook" ? [{ kind: "app", state: "preparing" }] : []),
        { kind: "ai", state: "connect", ai_app: app, connection_only: true },
        GPT("connect", { ai_app: app === "outlook" ? "outlookmail" : "sharepoint", ai_connect_url: "https://chatgpt.com/apps/" + app + "/connector_x", connection_only: true })] });
    const setMs = (app, provider, state) => { srv.apps = srv.apps.map((a) => (a.app !== app ? a : { ...a, routes: a.routes.map((r) => (r.kind === "ai" && (provider === "chatgpt") === (r.provider === "chatgpt") ? { ...r, state } : r)) })); };
    const slackOn = () => { srv.apps = srv.apps.map((a) => (a.app === "slack" ? { ...a, routes: [{ kind: "app", state: "collecting" }] } : a)); };
    const tileSub = (k) => tile(k)?.querySelector(".cnh-tile-s")?.textContent ?? null;
    await step("ms6531one", async () => {
      const D = mkDrive(); srv = base(); srv.claude = true; srv.codex = false;
      srv.apps = srv.apps.concat(MS_APP("outlook", "아웃룩"));
      await mount("normal", { drive: D, userId: "u-ms6531-one" });
      const face = { state: tile("app:outlook")?.dataset.state ?? null, role: tile("app:outlook")?.getAttribute("role") ?? null, sub: tileSub("app:outlook") };
      await press(tile("app:slack")); await press(tile("app:outlook"));
      await press(q(".cnh-sel-go"), 120);
      const m = modal(); await press(m.go, 300);
      const during = { start: D.start.map((x) => x.text), asked: vis(".cnh-via-acts") };
      slackOn(); window.dispatchEvent(new Event("focus")); await sleep(600);
      const r = { face, modal: m.title, during, asked: vis(".cnh-via-acts"), start: D.start.map((x) => x.text), page: vis(".cnh-page") };
      srv = base(); return r;
    });
    await step("ms6531both", async () => {
      const D = mkDrive(); srv = base(); srv.claude = true; srv.codex = true;
      srv.apps = srv.apps.concat(MS_APP("outlook", "아웃룩"));
      await mount("normal", { drive: D, userId: "u-ms6531-both" });
      const face = tile("app:outlook")?.dataset.state ?? null;
      await press(tile("app:slack")); await press(tile("app:outlook"));
      await press(q(".cnh-sel-go"), 120); await press(modal().go, 300);
      const during = { start: D.start.length, asked: vis(".cnh-via-acts") };   // 슬랙 차례에는 묻지 않는다
      slackOn(); window.dispatchEvent(new Event("focus")); await sleep(600);
      const ask = { shown: vis(".cnh-via-acts"), btns: qa(".cnh-via-acts button").map((b) => b.textContent), t: q(".cnh-now-t")?.textContent ?? null, s: q(".cnh-now-s")?.textContent ?? null,
        who: q(".cnh-sheet")?.dataset.who ?? null, starts: D.start.length, tileSub: tileSub("app:outlook"), steps: qa(".cnh-step").map((x) => x.textContent).join("|"),
        help: vis(".cnh-help-foot"), cover: vis(".cnh-web-cover") ? q(".cnh-cover-t").textContent : null, page: vis(".cnh-page") };
      await press(q(".cnh-mini"), 100); const mini = q(".cnh-qbar")?.textContent ?? null; await press(q(".cnh-qbar"), 150);
      await press(q('.cnh-via-acts button[data-provider="chatgpt"]'), 400);
      const after = { start: D.start.map((x) => x.text), asked: vis(".cnh-via-acts"), sids: D.sids.slice() };
      setMs("outlook", "chatgpt", "connected"); window.dispatchEvent(new Event("focus")); await sleep(600);
      const fin = { end: vis(".cnh-plan-end"), t: q(".cnh-plan-end-t")?.textContent ?? null, outlook: tile("app:outlook")?.dataset.state ?? null };
      srv = base(); return { face, during, ask, mini, after, fin };
    });
    await step("ms6531solo", async () => {
      const D = mkDrive(); srv = base(); srv.claude = true; srv.codex = true;
      srv.apps = srv.apps.concat(MS_APP("onedrive", "원드라이브"));
      await mount("normal", { drive: D, userId: "u-ms6531-solo" });
      await press(tile("app:onedrive")); await press(q(".cnh-sel-go"), 120);
      const m = modal(); await press(m.go, 300);
      const ask = { sheet: vis(".cnh-sheet"), shown: vis(".cnh-via-acts"), t: q(".cnh-now-t")?.textContent ?? null, starts: D.start.length, seat: !!q(".cnh-plan-i[data-key^='seat:']") };
      //  고른 뒤 도우미가 뜨기까지(실제로는 몇 초) — 창이 사라졌다 다시 서지 않는다
      D.delay = 400;
      await press(q('.cnh-via-acts button[data-provider="claude"]'), 120);
      const boot = { sheet: vis(".cnh-sheet"), asked: vis(".cnh-via-acts"), cover: vis(".cnh-web-cover") ? q(".cnh-cover-t").textContent : null };
      await sleep(500);
      const r = { modal: m.title, ask, boot, start: D.start.map((x) => x.text), after: { sheet: vis(".cnh-sheet"), session: D.session.slice(), browser: D.browser.slice() } };
      srv = base(); return r;
    });
    //  고를 때는 둘이었는데 아웃룩 차례가 오기 전에 ChatGPT 에서 로그아웃했다 — 차례가 온 때 하나면 묻지 않는다
    await step("ms6531late", async () => {
      const D = mkDrive(); srv = base(); srv.claude = true; srv.codex = true;
      srv.apps = srv.apps.concat(MS_APP("outlook", "아웃룩"));
      await mount("normal", { drive: D, userId: "u-ms6531-late" });
      await press(tile("app:slack")); await press(tile("app:outlook"));
      await press(q(".cnh-sel-go"), 120); await press(modal().go, 300);
      srv.codex = false; slackOn(); window.dispatchEvent(new Event("focus")); await sleep(700);
      const r = { asked: vis(".cnh-via-acts"), start: D.start.map((x) => x.text), sheet: vis(".cnh-sheet") };
      srv = base(); return r;
    });
    //  묻는 동안 두 길이 모두 꺼졌다(관리자가 막음) — 빈 물음에 가두지 않고 건너뛴다 · 아웃룩만 남아 있었으면 창이 닫힌다
    await step("ms6531gone", async () => {
      const D = mkDrive(); srv = base(); srv.claude = true; srv.codex = true;
      srv.apps = srv.apps.concat(MS_APP("outlook", "아웃룩"));
      await mount("normal", { drive: D, userId: "u-ms6531-gone" });
      await press(tile("app:outlook")); await press(q(".cnh-sel-go"), 120); await press(modal().go, 300);
      const before = vis(".cnh-via-acts");
      srv.apps = srv.apps.map((a) => (a.app !== "outlook" ? a : { ...a, recommended: 0, routes: a.routes.map((r) => (r.kind === "ai" ? { ...r, state: "off", off_reason: "blocked" } : r)) }));
      window.dispatchEvent(new Event("focus")); await sleep(700);
      const r = { before, asked: vis(".cnh-via-acts"), sheet: vis(".cnh-sheet"), start: D.start.length, toasts: toasts() };
      srv = base(); return r;
    });
    await step("ms6531take", async () => {
      const D = mkDrive(); srv = base(); srv.claude = false; srv.codex = true;
      srv.apps = srv.apps.concat(MS_APP("outlook", "아웃룩"));
      await mount("normal", { drive: D, take: ["outlook"], userId: "u-ms6531-take" });
      await sleep(300);
      const r = { start: D.start.map((x) => x.text), modal: !!modal(), page: vis(".cnh-page"), toasts: toasts() };
      srv = base(); return r;
    });
    await step("ms6531fix", async () => {
      const D = mkDrive(); srv = base(); srv.claude = true; srv.codex = true;
      const ms = MS_APP("outlook", "아웃룩"); ms.routes[1] = { ...ms.routes[1], state: "reconnect" };
      srv.apps = srv.apps.concat(ms);
      await mount("normal", { drive: D, userId: "u-ms6531-fix" });
      const face = { state: tile("app:outlook")?.dataset.state ?? null, sub: tileSub("app:outlook") };
      await press(tile("app:outlook"), 400);
      const r = { face, start: D.start.map((x) => x.text), page: vis(".cnh-page"), asked: vis(".cnh-via-acts") };
      srv = base(); return r;
    });
    /* ── (#6546) 드롭박스 — 서버가 주는 꼴 그대로(라이블리 앱 길 없음 · Claude · ChatGPT 연결 전용 · ChatGPT 설치 주소는 잰 적이 없어 없다) ── */
    const DBX_APP = () => ({ app: "dropbox", label: "드롭박스", app_ready: false, recommended: 0, blocked_before: [],
      routes: [{ kind: "ai", state: "connect", ai_app: "dropbox", connection_only: true },
        { kind: "ai", provider: "chatgpt", state: "connect", ai_app: "dropbox", connection_only: true }] });
    await step("dbx6546pick", async () => {
      const D = mkDrive(); srv = base(); srv.claude = true; srv.codex = false;
      srv.apps = srv.apps.concat(DBX_APP());
      await mount("normal", { drive: D, userId: "u-dbx6546-pick" });
      const face = { state: tile("app:dropbox")?.dataset.state ?? null, role: tile("app:dropbox")?.getAttribute("role") ?? null, sub: tileSub("app:dropbox") };
      await press(tile("app:slack")); await press(tile("app:dropbox"));
      await press(q(".cnh-sel-go"), 120);
      const m = modal(); await press(m.go, 300);
      const during = { start: D.start.map((x) => x.text), asked: vis(".cnh-via-acts") };
      slackOn(); window.dispatchEvent(new Event("focus")); await sleep(600);
      const mid = { asked: vis(".cnh-via-acts"), start: D.start.map((x) => x.text), page: vis(".cnh-page") };
      srv.apps = srv.apps.map((a) => (a.app !== "dropbox" ? a : { ...a, routes: a.routes.map((r) => (r.provider ? r : { ...r, state: "connected" })) }));
      window.dispatchEvent(new Event("focus")); await sleep(600);
      const fin = { end: vis(".cnh-plan-end"), t: q(".cnh-plan-end-t")?.textContent ?? null, dropbox: tile("app:dropbox")?.dataset.state ?? null };
      srv = base(); return { face, modal: m.title, during, mid, fin };
    });
    await step("dbx6546detail", async () => {
      const D = mkDrive(); srv = base(); srv.claude = true; srv.codex = true;
      srv.apps = srv.apps.concat(DBX_APP());
      await mount("normal", { drive: D, userId: "u-dbx6546-detail" });
      await press(tile("app:dropbox"), 120);
      await press(q(".cnh-sel-manual"), 250);
      const box = q("#cn-routes");
      const page = q(".v2-connect-app");
      const seen = {
        title: page?.querySelector(".v2-title")?.textContent ?? null, desc: page?.querySelector(".v2-desc")?.textContent ?? null,
        heads: Array.from(box?.querySelectorAll(".cn-rt-hd b") || []).map((b) => b.textContent),
        blurbs: Array.from(box?.querySelectorAll(".cn-rt-bl") || []).map((b) => b.textContent),
        text: box?.textContent ?? "", links: Array.from(box?.querySelectorAll("a") || []).map((a) => a.href),
        tools: !!q("#cn-tool"), collect: !!q("#cn-collect"),
        missing: Array.from(document.querySelectorAll(".v2-empty")).filter((e) => e.offsetParent !== null).map((e) => e.textContent).join("|"),
        logo: page?.querySelector('.svc-tile[data-svc="dropbox"] svg path')?.getAttribute("fill") ?? null,
      };
      const go = btnOf(box, "ChatGPT로 연결");   // 없으면 누르지 않는다 — 아래 단언이 «무엇이 그려졌나» 로 떨어진다(누를 것이 없다는 예외보다 읽기 쉽다)
      if (go) await press(go, 400);
      const r = { seen, starts: D.start.map((x) => x.text), progress: q(".cnh-sheet")?.textContent || "" };
      srv = base(); return r;
    });
    await step("g1", async () => {
      const D = mkDrive(); withGoogle(google("connected", GPT("connect"))); srv.codex = true;   // ChatGPT 로그인이 있는 사람 — 없으면 로그인 차례가 먼저다(LG12)
      await mount("normal", { drive: D, pane: "google", userId: "u-g1" }); await openMore();
      const seen = { head: part()?.querySelector(".cn-more-h")?.textContent ?? null, name: part()?.querySelector(".cn-rt-hd b")?.textContent ?? null,
        soon: part()?.querySelector(".cn-rt-soon")?.textContent ?? null, btns: Array.from(part()?.querySelectorAll(".cn-rt-acts button, .cn-rt-acts a") || []).map((b) => b.textContent),
        claudeHead: Array.from(document.querySelectorAll(".cn-more-h")).map((h) => h.textContent) };
      await press(btnOf(part(), "ChatGPT로 연결"), 400);
      const r = { seen, start: D.start.map((x) => x.text), drawer: vis(".cnh-page"), sheet: vis(".cnh-sheet"), hash: location.hash, steps: qa(".cnh-step").length };
      srv = base(); return r;
    });
    await step("g1row", async () => {
      //  (#6539) 구글은 세 줄이고 상세는 하나다 — 구글 캘린더 줄(모으지 않아 «연결됨»)을 눌러 연 상세에서 [ChatGPT로 연결] 을 눌러도 지메일로 잇는다.
      const D = mkDrive();
      withGoogle({ app: "google", label: "구글", app_ready: true, recommended: 0, blocked_before: [],
        routes: [{ kind: "app", state: "collecting" }, { kind: "ai", state: "connected", ai_app: "gmail" }, GPT("connect")] });
      srv.codex = true;
      await mount("normal", { drive: D, userId: "u-g1row" });
      const cal = { state: tile("app:google-calendar")?.dataset.state ?? null };
      await press(tile("app:google-calendar"), 300);
      const hash = location.hash;
      await openMore();
      await press(btnOf(part(), "ChatGPT로 연결"), 400);
      const r = { cal, hash, start: D.start.map((x) => x.text) };
      srv = base(); return r;
    });
    await step("g6", async () => {
      //  (#5999 · 2026-12-15) 차례 칸 없이 맡긴 창 — 화면을 새로 세워도(다른 화면에 갔다 옴 · 화면이 덮였다 돌아옴) 다시 선다.
      const D = mkDrive(); withGoogle(google("connected", GPT("connect"))); srv.codex = true;
      await mount("normal", { drive: D, pane: "google", userId: "u-g6" }); await openMore();
      await press(btnOf(part(), "ChatGPT로 연결"), 400);
      const stood = () => ({ sheet: vis(".cnh-sheet"), term: q(".cnh-term .stub-term") ? q(".cnh-term .stub-term").dataset.sid : null, web: !!q(".cnh-web .stub-web") });
      const first = { ...stood(), starts: D.start.length };
      D.exists = true;   // 세션 목록에 그 세션이 있다
      await mount("normal", { drive: D, keepRun: true, userId: "u-g6" }); await sleep(300);
      const back = { ...stood(), starts: D.start.length, steps: qa(".cnh-step").length, mini: vis(".cnh-qbar") };
      //  사람이 창을 닫았다 → 다시 세워도 서지 않는다.
      await press(q(".cnh-mini"), 200);
      const closedNow = vis(".cnh-sheet");
      await mount("normal", { drive: D, keepRun: true, userId: "u-g6" }); await sleep(300);
      const afterClose = { ...stood(), starts: D.start.length };
      //  세션이 사라졌다(목록에 없다) → 서지 않는다.
      withGoogle(google("connected", GPT("connect"))); srv.codex = true;
      await mount("normal", { drive: D, pane: "google", userId: "u-g6b" }); await openMore();
      await press(btnOf(part(), "ChatGPT로 연결"), 400);
      const again = stood();
      D.exists = false;
      await mount("normal", { drive: D, keepRun: true, userId: "u-g6b" }); await sleep(300);
      const gone = stood();
      //  (대조) 창을 연 적이 없는 평소 화면은 새로 세워도 창이 없다.
      const D2 = mkDrive(); D2.exists = true;
      await mount("normal", { drive: D2, userId: "u-g6c" }); await mount("normal", { drive: D2, keepRun: true, userId: "u-g6c" }); await sleep(200);
      const plain = { ...stood(), sess: D2.session.length };
      srv = base(); return { first, back, closedNow, afterClose, again, gone, plain };
    });
    await step("g2", async () => {
      //  AI 가 맡는 앱으로 본다(토큰 길) — 슬랙 · 노션 같은 로그인형 앱은 «바로 연결» 이라 도우미에게 말이 가지 않는다.
      const D = mkDrive(); srv = base(); srv.apps = srv.apps.map((a) => (a.app === "clickup" ? { ...a, routes: [{ kind: "token", state: "connect" }] } : a));
      await mount("normal", { drive: D, pane: "clickup", userId: "u-g2" }); await sleep(300);
      const b = btnOf(q("#cn-routes"), "연결");
      const gptPart = !!part();
      await press(b, 400);
      const r = { had: !!b, start: D.start.map((x) => x.text), gptPart };
      srv = base(); return r;
    });
    await step("g3", async () => {
      const D = mkDrive(); withGoogle(google("connect", GPT("connected")));
      await mount("normal", { drive: D, userId: "u-g3" });
      const tileState = snap().tiles["app:google"] ?? null;
      //  대조 — 같은 꼴의 Claude 길이 연결됨이면 칸은 연결됨이다(이 장면의 칸 판정이 길을 실제로 읽는다는 증거).
      withGoogle(google("connected", GPT("connect")));
      await mount("normal", { drive: D, userId: "u-g3b" });
      const tileClaude = snap().tiles["app:google"] ?? null;
      withGoogle(google("connect", GPT("connected")));
      await mount("normal", { drive: D, pane: "google", userId: "u-g3c" }); await openMore();
      const r = { tileState, tileClaude, soon: part()?.querySelector(".cn-rt-soon")?.textContent ?? null, st: part()?.querySelector(".cn-rt-st")?.textContent ?? null,
        btns: Array.from(part()?.querySelectorAll(".cn-rt-acts button, .cn-rt-acts a") || []).map((b) => b.textContent) };
      srv = base(); return r;
    });
    await step("g4", async () => {
      withGoogle(google("connected", GPT("connect"))); srv.codex = true;
      await mount("normal", { pane: "google", userId: "u-g4" }); await openMore();
      const link = btnOf(part(), "ChatGPT에서 연결");
      const r = { btns: Array.from(part()?.querySelectorAll(".cn-rt-acts button, .cn-rt-acts a") || []).map((b) => b.textContent), href: link ? link.getAttribute("href") : null };
      srv = base(); return r;
    });
    await step("g5", async () => {
      const D = mkDrive(); withGoogle(google("connected", null));
      await mount("normal", { drive: D, pane: "google", userId: "u-g5" }); await openMore();
      const r = { more: !!q("#cn-who"), gptPart: !!part(), heads: Array.from(document.querySelectorAll(".cn-more-h")).map((h) => h.textContent) };
      srv = base(); return r;
    });

    /* ── 내가 끄는 AI 계정 길(#5999 · 2026-12-14) — 서랍의 [연결 끊기] · 끈 뒤의 [다시 켜기] ── */
    const offLink = () => Array.from(host.querySelectorAll(".cnh-d-link.cnh-d-red")).find((b) => !b.hidden) || null;
    const waitOff = async () => { for (let i = 0; i < 40 && !offLink(); i++) await sleep(25); return offLink(); };
    const confirmBox = () => { const c = document.querySelector(".ov-back:not(.closing) > .ov-confirm"); return c ? { title: c.querySelector("h3").textContent, msg: c.querySelector(".ov-confirm-msg")?.textContent ?? null,
      note: c.querySelector(".ov-confirm-note")?.textContent ?? null, btns: Array.from(c.querySelectorAll(".ov-confirm-acts button")).map((b) => b.textContent),
      ok: c.querySelector(".ov-confirm-acts button:last-child"), cancel: c.querySelector(".ov-confirm-acts .btn-ghost") } : null; };
    const routeCalls = () => (srv.routeCalls || []).slice();
    await step("k1", async () => {
      const D = mkDrive(); withGoogle(google("connected", null));
      await mount("normal", { drive: D, pane: "google", userId: "u-k1" });
      const link = await waitOff();
      const seen = { drawer: vis(".cnh-page"), link: link ? link.textContent : null };
      await press(link, 150);
      const c = confirmBox();
      const ask = c ? { title: c.title, msg: c.msg, note: c.note, btns: c.btns } : null;
      if (c) await press(c.cancel, 150);
      const stay = { calls: routeCalls().length, drawer: vis(".cnh-page"), confirm: !!confirmBox(), link: !!offLink() };
      //  K2 — 이번엔 확인
      await press(offLink(), 150);
      const c2 = confirmBox(); if (c2) await press(c2.ok, 500);
      const after = { calls: routeCalls(), disconnects: (srv.disconnects || []).length, drawer: vis(".cnh-page"), hash: location.hash, tile: snap().tiles["app:google"] ?? null, toast: toasts(), start: D.start.length };
      //  K3 — 끈 뒤 그 앱의 상세(같은 서버 상태 — 방금 끈 그대로)
      await mount("normal", { drive: D, pane: "google", userId: "u-k1c" });
      for (let i = 0; i < 40 && !q("#cn-who"); i++) await sleep(25);
      await sleep(120);
      const more = q("#cn-who");
      const card = Array.from(more ? more.querySelectorAll(".cn-more-part") : []).find((x) => x.querySelector(".cn-more-h")?.textContent === "내 Claude 계정으로 모으기") || null;
      const offView = { open: !!more && more.open === true, st: card?.querySelector(".cn-rt-st")?.textContent ?? null, bl: card?.querySelector(".cn-rt-bl")?.textContent ?? null,
        btns: Array.from(card?.querySelectorAll(".cn-rt-acts button, .cn-rt-acts a") || []).map((b) => b.textContent), way: q(".cnh-detail")?.dataset.way ?? null };
      await press(btnOf(card, "다시 켜기"), 500);
      await mount("normal", { drive: D, userId: "u-k1d" });
      const back = { calls: routeCalls(), tile: snap().tiles["app:google"] ?? null };
      srv = base(); return { seen, ask, stay, after, offView, back };
    });
    await step("k4", async () => {
      const D = mkDrive(); withGoogle(google("connected", null)); srv.oauth = [{ server: "google", connected: true }];
      await mount("normal", { drive: D, pane: "google", userId: "u-k4" });
      const link = await waitOff();
      await press(link, 150);
      const c = confirmBox();
      const ask = c ? { title: c.title, msg: c.msg, note: c.note, btns: c.btns } : null;
      if (c) await press(c.ok, 400);
      const r = { link: link ? link.textContent : null, ask, disconnects: (srv.disconnects || []).slice(), routeCalls: routeCalls().length };
      srv = base(); return r;
    });
    await step("k5", async () => {
      //  라이블리 앱으로 모으는 중인 칸(클릭업) — 내 로그인 정보도, ai 길도 없다.
      const D = mkDrive(); srv = base();
      await mount("normal", { drive: D, pane: "clickup", userId: "u-k5" });
      await sleep(900);
      const r = { drawer: vis(".cnh-page"), dRe: Array.from(host.querySelectorAll(".cnh-d-link")).some((b) => /다시 로그인/.test(b.textContent)), link: !!offLink() };
      srv = base(); return r;
    });
    await step("k6", async () => {
      const D = mkDrive(); withGoogle(google("reconnect", null));
      await mount("normal", { drive: D, pane: "google", userId: "u-k6" });
      const link = await waitOff();
      const r = { drawer: vis(".cnh-page"), link: link ? link.textContent : null };
      srv = base(); return r;
    });
  }

  /* ── 슬랙 [연결 끊기](#6709) — 내 로그인과 워크스페이스의 봇 연결이 따로다 ── */
  const slackScene = async (off, user, oauth) => {
    const D = mkDrive(), from = calls.length; srv = base(); srv.slackOff = off; srv.oauth = oauth ? [{ server: "slack", connected: true }] : [];
    srv.apps = srv.apps.map((a) => (a.app === "slack" ? APP("slack", "슬랙", "collecting") : a));
    await mount("normal", { drive: D, pane: "slack", userId: user });
    const red = () => Array.from(host.querySelectorAll(".cnh-d-link.cnh-d-red")).find((b) => !b.hidden) || null, note = () => host.querySelector(".cnh-d-offnote")?.textContent ?? null;
    for (let i = 0; i < 40 && !red() && !note(); i++) await sleep(25);
    const r = { drawer: vis(".cnh-page"), link: red() ? red().textContent : null, note: note(), ask: null, cuts: [], disconnects: 0 };
    for (let i = 0; i < 40 && !host.querySelector(".cn-gone .m"); i++) await sleep(25);
    r.detail = host.querySelector(".cn-gone .m")?.textContent ?? null;   // 아래 상세의 [연결 지우기] 옆 한 줄
    if (red()) {
      await press(red(), 150);
      const c = document.querySelector(".ov-back:not(.closing) > .ov-confirm");
      if (c) { r.ask = { title: c.querySelector("h3").textContent, msg: c.querySelector(".ov-confirm-msg")?.textContent ?? null, lines: Array.from(c.querySelectorAll(".ov-confirm-line")).map((x) => x.textContent) }; await press(c.querySelector(".ov-confirm-acts button:last-child"), 500); }
    }
    r.cuts = (srv.slackCuts || []).slice(); r.disconnects = (srv.disconnects || []).length; r.tools = calls.slice(from).filter((c) => c.post && c.p === "/api/ui/me/connect/tools").map((c) => JSON.parse(c.body)); r.closed = !vis(".cnh-page"); r.tile = snap().tiles["app:slack"] ?? null; r.toast = toasts();
    srv = base(); return r;
  };
  await step("k7", () => slackScene({ scope: "team", left: null, others: 0 }, "u-k7", false));
  await step("k8", () => slackScene({ scope: "none", left: "bot", others: 0 }, "u-k8", false));
  await step("k9", () => slackScene({ scope: "mine", left: "others", others: 2 }, "u-k9", true));
  await step("k10", () => slackScene(null, "u-k10", true));

  /* ── AI 계정 화면의 [로그아웃](#5999 · 2026-12-14) ── */
  await step("l2", async () => {
    const D = mkDrive(); srv = base(); srv.canLogout = true;
    await mount("normal", { drive: D, userId: "u-l2" });
    const aiOk = Array.from(document.querySelectorAll("#cnhAiList .ob-ai-item")).find((x) => x.querySelector(".ob-ai-ok"));
    aiOk?.querySelector(".ob-oc-t")?.click();
    await press(q(".cnh-account-all"), 100);
    const rows = () => Array.from(host.querySelectorAll(".cnh-detail .v2me-pblock")).map((b) => ({ name: b.querySelector(".v2me-pname")?.textContent ?? "",
      btns: Array.from(b.querySelectorAll(".aiacct-act button")).map((x) => x.textContent), out: Array.from(b.querySelectorAll(".aiacct-act button")).find((x) => x.textContent === "로그아웃") || null }));
    for (let i = 0; i < 60 && !rows().length; i++) await sleep(25);
    await sleep(60);
    const before = rows().map((x) => [x.name, x.btns]);
    const claude = rows().find((x) => x.name === "Claude");
    await press(claude?.out, 150);
    const c = document.querySelector(".ov-back:not(.closing) > .ov-confirm");
    const ask = c ? { title: c.querySelector("h3").textContent, msg: c.querySelector(".ov-confirm-msg")?.textContent ?? null, note: c.querySelector(".ov-confirm-note")?.textContent ?? null,
      btns: Array.from(c.querySelectorAll(".ov-confirm-acts button")).map((b) => b.textContent) } : null;
    c?.querySelector(".ov-confirm-acts .btn-ghost")?.click(); await sleep(150);
    const stay = { logouts: (srv.logouts || []).length, still: !!rows().find((x) => x.name === "Claude")?.out };
    //  L3 — 이번엔 확인
    const aiGets = gets("/api/ui/me/ai-accounts");
    await press(rows().find((x) => x.name === "Claude")?.out, 150);
    document.querySelector(".ov-back:not(.closing) > .ov-confirm .ov-confirm-acts button:last-child")?.click();
    await sleep(600);
    const r = { title: snap().pageT, before, ask, stay, logouts: (srv.logouts || []).slice(), after: rows().map((x) => [x.name, x.btns]), aiReads: gets("/api/ui/me/ai-accounts") - aiGets, toast: toasts(), nativeConfirms };
    srv = base(); return r;
  });

  /* ── 자동으로 가져올 폴더(데스크톱 앱) ── */
  await step("a1", async () => {
    const F = { list: [{ path: "/Users/me/문서/회사", name: "회사" }], calls: [] };
    const files = [{ rel: "계획.pdf", size: 3, mtime: 1700000000000 }, { rel: "하위/표.xlsx", size: 4, mtime: 1700000000001 }];
    const desk = { folders: {
      list: async (ws) => { F.calls.push("list"); F.ws = ws; return F.list.slice(); },
      pick: async () => { F.calls.push("pick"); const f = { path: "/Users/me/새 폴더", name: "새 폴더" }; F.list.push(f); return f; },
      remove: async (ws, p) => { F.calls.push("remove:" + p); F.list = F.list.filter((x) => x.path !== p); return true; },
      scan: async (ws, p) => { F.calls.push("scan:" + p); return { files, truncated: false }; },
      read: async (ws, p, rel) => { F.calls.push("read:" + rel); return new Uint8Array([1, 2, 3, 4]).buffer; },
      onChange: () => () => {},
    } };
    puts.length = 0;
    await mount("normal", { drive: mkDrive(), desk });
    await press(q('[data-up="auto"]'), 80);
    const a = { rows: [...document.querySelectorAll(".cnh-auto-row")].map((r) => r.innerText.replace(/\s+/g, " ").trim()), webHint: vis(".cnh-auto-web"), stop: document.querySelector(".cnh-auto-stop")?.getAttribute("aria-label") || "",
      sync: (q(".cnh-sync")?.innerText || "").replace(/\s+/g, " ").trim(), dir: q('[data-up="dir"]')?.textContent || "",
      lay: (() => { const R = (sel) => q(sel)?.getBoundingClientRect(); const ai = R('[data-sec="ai"]'), fi = R('[data-sec="files"]'), up = R(".cnh-fcol"), sy = R(".cnh-sync");
        return { inFiles: !!q('[data-sec="files"] .cnh-sync'), duo: !!(ai && fi && fi.left >= ai.right && Math.abs(fi.top - ai.top) < 2 && Math.abs(fi.height - ai.height) < 2), below: !!(up && sy && sy.top >= up.bottom && Math.abs(sy.left - up.left) < 2) }; })() };
    await press([...document.querySelectorAll(".cnh-folder-dialog button")].find(b => b.textContent === "폴더 추가"), 120);
    const b = { modal: !!document.querySelector(".cnh-fq, .cnh-modal") };
    await sleep(500);
    const c = { calls: F.calls.slice(), puts: puts.slice(), rows: document.querySelectorAll(".cnh-auto-row").length, ws: F.ws };
    await press(document.querySelector(".cnh-auto-stop"), 200);
    const result = { a, b, c, d: { rows: document.querySelectorAll(".cnh-auto-row").length, calls: F.calls.filter((x) => x.startsWith("remove")) } };
    document.querySelector(".cnh-folder-dialog")?.remove();
    return result;
  });
  //  원준 2026-12-11 «잘못 올렸는데 여기서 지울 수가 없다» — 올린 파일 창: 서버의 uploads/ 를 보고 골라 지운다 · 고른 수가 준다.
  await step("u1", async () => {
    srv = base(); srv.progress = { scene: "files", state: { uploaded: 17 } };
    srv.fs = { uploads: [{ name: "사진", type: "dir", size: 0 }, { name: "a.pdf", type: "file", size: 2048 }, { name: "b.xlsx", type: "file", size: 10 }],
      "uploads/사진": [{ name: "x.jpg", type: "file", size: 1 }, { name: "z", type: "dir", size: 0 }, { name: "y.jpg", type: "file", size: 1 }], "uploads/사진/z": [{ name: "w.jpg", type: "file", size: 1 }] };
    await mount("normal", {});
    const D = (s) => document.querySelector(s), DA = (s) => Array.from(document.querySelectorAll(s));
    const see = q('[data-up="see"]'); const a = { see: see?.textContent || "", seen: !!see && !see.closest("[hidden]") };
    await press(see, 500);
    a.rows = DA(".upf-row").map((r) => r.dataset.rel); a.dirMeta = D('.upf-row[data-rel="사진"] .upf-meta')?.textContent || "";
    a.delOff = D('[data-upf="del"]').disabled;
    D('.upf-row[data-rel="사진"] .upf-open').click(); await sleep(300);
    const inDir = { rows: DA(".upf-row").map((r) => r.dataset.rel), crumb: (D(".upf-crumb")?.innerText || "").replace(/\s+/g, " ").trim() };
    D(".upf-cr").click(); await sleep(300);
    D('.upf-row[data-rel="사진"] .upf-ck').click(); D('.upf-row[data-rel="b.xlsx"] .upf-ck').click(); await sleep(30);
    const delT = D('[data-upf="del"]').textContent;
    await press(D('[data-upf="del"]'), 200);
    const ask = { t: D(".ov-confirm h3")?.textContent || "", lines: DA(".ov-confirm .ov-confirm-line").map((x) => x.textContent) };
    const n0 = posts(W + "/progress").length;
    D(".ov-confirm .btn-danger").click(); await sleep(700);
    const pr = posts(W + "/progress").slice(n0);
    const b = { del: srv.fsDel.slice(), rows: DA(".upf-row").map((r) => r.dataset.rel), uploaded: pr.length ? pr[pr.length - 1].state.uploaded : null };
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await sleep(300);
    b.closed = !D(".upf");
    return { a, inDir, delT, ask, b };
  });
  await step("a2", async () => { await mount("normal", {}); return { hint: vis(".cnh-auto-web"), dir: !!q('[data-up="dir"]'), sync: !!q(".cnh-sync") }; });

  //  ── (#6237) 내 컴퓨터의 AI 로그인 · 중앙 컴퓨터 로그인 자리 ──
  const routes = [];
  window.addEventListener("message", (e) => { if (e.data && e.data.type === "lively:open-route") routes.push(String(e.data.href)); });
  const aiCard = (k) => { const w = qa(".ob-ai-item").find((x) => x.dataset.key === k || (x.querySelector(".ob-oc-t") || {}).textContent === k); return w || null; };
  const cardOf = (name) => { const w = aiCard(name); return w ? { on: w.querySelector(".ob-ai-card").classList.contains("ob-on"), ok: (w.querySelector(".ob-ai-ok") || {}).textContent || "",
    sub: ((w.querySelector(".ob-oc-d") || {}).textContent || "").trim(), more: !!w.querySelector(".ob-ai-central"), go: !!w.querySelector(".ob-ai-go:not([hidden])"), panel: !!w.querySelector(".aiacct-login:not([hidden])") } : null; };
  const startCalls = () => posts("/api/ui/me/ai-login/start").map((b) => b.harness);
  const banner = () => { const b = q(".cnh-central"); return b && !b.hidden ? { state: b.dataset.state, head: (b.querySelector("b") || {}).textContent || "", back: !!b.querySelector('[data-act="back"]'),
    backPrimary: !!b.querySelector('[data-act="back"].btn-primary') } : null; };
  //  (#6324) «로그인을 마쳤어요» 창 — 문서(body)에 붙는다(가져오기 칸 밖). 닫히는 중(.closing)인 것은 없는 것으로 본다.
  const doneBoxes = () => Array.from(document.querySelectorAll(".ov-confirm-back:not(.closing) .cl-done"));
  const doneBox = () => { const b = doneBoxes()[0]; return b ? { title: b.querySelector("h3").textContent, msg: b.querySelector(".ov-confirm-msg").textContent, n: doneBoxes().length } : null; };
  const doneOk = () => press(document.querySelector('.ov-confirm-back:not(.closing) .cl-done [data-act="done-ok"]'), 250);
  //  PC1 — Claude 는 내 컴퓨터에만 로그인(중앙엔 없음) · ChatGPT 는 둘 다 없음 → Claude 줄 «연결됨 · 내 컴퓨터» + [중앙 컴퓨터에도 연결] · AI 칸은 «다 됨».
  await step("pc1", async () => {
    srv = base(); srv.claude = false; srv.codex = false; srv.claudePc = true;
    await mount("normal", {});
    return { claude: cardOf("Claude"), codex: cardOf("ChatGPT"), head: (q('[data-sec="ai"] .cnh-ph-r') || {}).textContent || "", starts: startCalls() };
  });
  //  PC2 — 중앙 로그인 자리(새 세션이 중앙에서 열리려다 넘어왔다): 띠가 까닭 · [하던 화면으로] 를 말하고 Claude 의 중앙 로그인을 곧바로 편다.
  //   중앙 로그인을 마치고(서버가 연결됨으로) 창으로 돌아오면 띠가 «마쳤어요» · [하던 화면으로] 가 앞에 선다 → 누르면 그 탭(#/p/7)으로.
  await step("pc2", async () => {
    srv = base(); srv.claude = false; srv.codex = false; srv.claudePc = true;
    const n0 = startCalls().length;
    await mount("normal", { pane: "_ai", login: { ai: "claude", back: "#/p/7" } });
    await sleep(300);
    const view = () => ({ banner: banner(), sheet: vis(".cnh-sheet"), panel: vis('.cnh-device-cards .ob-ai-open .aiacct-login'), code: vis('.cnh-device-cards .ob-gs-in'), stray: q(".cnh-central").textContent.includes("null"), starts: startCalls().slice(n0), popup: doneBox() });
    const wait = view();
    srv.claude = true;
    window.dispatchEvent(new Event("focus")); await sleep(900);
    const done = view();
    routes.length = 0;
    await doneOk();
    //  한 로그인에 한 번 — 다시 읽어도(여전히 «마쳤어요») 창이 또 서지 않는다.
    window.dispatchEvent(new Event("focus")); await sleep(500);
    return { wait, done, routes: routes.slice(), sheet: vis(".cnh-sheet"), again: doneBox() };
  });
  await step("pcHomeClose", async () => {
    srv = base(); srv.claude = false; srv.claudePc = false;
    await mount("normal", { userId: "u-home-close" });
    const n0 = startCalls().length;
    cur.centralLogin({ ai: "claude", back: "#/" });
    await sleep(500);
    const view = () => [vis(".cnh-sheet"), vis("#cnhAiList .ob-ai-open .ob-gs-in"), banner()?.back, startCalls().slice(n0)];
    const opened = view();
    await press(q("#cnhAiList .ob-ai-open .cnh-ai-close"), 150);
    await focus(500);
    const closed = view();
    return { opened, closed, popup: doneBox() };
  });
  //  PC3 — 이미 중앙에 로그인돼 있으면 칸을 펴지 않고 띠가 곧바로 «마쳤어요».
  await step("pc3", async () => {
    srv = base(); srv.claude = true; srv.codex = false; srv.claudePc = false;
    const n0 = startCalls().length;
    await mount("normal", { pane: "_ai", login: { ai: "claude", back: "#/" } });
    await sleep(300);
    const r = { banner: banner(), starts: startCalls().slice(n0), end: q(".cnh-plan-end-t")?.textContent ?? null, back: vis('.cnh-plan-end [data-act="back"]'), popup: doneBox() };
    routes.length = 0;
    await doneOk();
    return { ...r, routes: routes.slice(), sheet: vis(".cnh-sheet"), after: doneBox() };
  });
  //  PC4 — 이 서버에 없는 AI 로 왔다(목록에 그 줄이 없다) → 띠가 그 사실과 할 일을 말한다(칸을 펴지 않는다).
  await step("pc4", async () => {
    srv = base(); srv.claude = false;
    await mount("normal", { pane: "_ai", login: { ai: "grok", back: "#/" } });
    await sleep(300);
    return { banner: banner(), text: (q(".cnh-central") || {}).textContent || "", popup: doneBox() };
  });
  //  PC6 — Claude · ChatGPT 가 아닌 AI 는 종전 띠다(로그인 창은 그 둘만 맡는다).
  await step("pc6", async () => {
    srv = base(); srv.claude = true; srv.grok = false;
    const n0 = startCalls().length;
    await mount("normal", { pane: "_ai", central: { ai: "grok", back: "#/p/7" } });
    await sleep(300);
    const wait = { banner: banner(), card: cardOf("Grok"), starts: startCalls().slice(n0), sheet: vis(".cnh-sheet") };
    srv.grok = true; window.dispatchEvent(new Event("focus")); await sleep(500);
    const done = { banner: banner(), sheet: vis(".cnh-sheet"), popup: doneBox() };
    //  (#6324) Esc 로 닫아도 돌아간다 — 띠에 돌아가는 단추가 없으니 닫는 길마다 답이 같아야 갇히지 않는다.
    routes.length = 0; document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await sleep(250);
    const r = { wait, done, routes: routes.slice(), after: doneBox() }; srv = base(); return r;
  });
  // 중앙 기기의 [연결]은 같은 중앙 로그인 창을 연다.
  await step("pcRemote", async () => {
    srv = base(); srv.claude = true;
    srv.devices = [{ id: "mac", name: "Office", online: true, harnesses: ["claude"], logins: { claude: false } }];
    let returns = 0;
    await mount("normal", { pane: "_ai", login: { ai: "claude", pc: "mac", back: "#/" }, returnToSource: () => { returns++; return true; } });
    const active = () => q('.cnh-device-cards:not([hidden])')?.dataset.device;
    const wait = { banner: banner(), device: active(), focus: document.activeElement.textContent };
    const pickCentral = () => press(qa('.cnh-device').find((b) => b.textContent.includes('중앙 컴퓨터')));
    await pickCentral();
    await press(q('.cnh-central [data-act="pc"]'));
    srv.deviceReadFails = true;
    await pickCentral();
    const switched = { device: active(), action: q('.cnh-central [data-act="pc"]')?.textContent };
    srv.deviceReadFails = false;
    await press(q('.cnh-central [data-act="pc"]'));
    const restored = active();
    //  (#6324) 그 PC 에서 로그인을 마쳤는데 사람은 다른 탭에 있다(가져오기 칸이 숨었다) — 창은 그 탭을 덮지 않고 기다린다.
    host.style.display = "none";
    document.dispatchEvent(new Event("visibilitychange")); await sleep(50);   // 헤드리스는 RO 를 알리지 않는다 — 브라우저가 보내는 «숨었다» 를 흉내
    srv.devices[0].logins.claude = true;
    window.dispatchEvent(new Event("focus")); await sleep(300);
    const hidden = { banner: banner(), popup: doneBox() };
    host.style.display = "";
    document.dispatchEvent(new Event("visibilitychange")); await sleep(100);
    const done = { banner: banner(), popup: doneBox() };
    routes.length = 0;
    await doneOk();
    const first = { returns, routes: routes.slice(), after: doneBox() };
    //  (#6324 격리 리뷰) 같은 로그인 탭을 다시 쓴다 — 그 PC 가 로그아웃됐다가 다시 로그인하면 창이 또 서고 또 돌려보낸다(갇히지 않는다).
    srv.devices[0].logins.claude = false;
    window.dispatchEvent(new Event("focus")); await sleep(300);
    const relogout = { banner: banner(), popup: doneBox() };
    srv.devices[0].logins.claude = true;
    window.dispatchEvent(new Event("focus")); await sleep(300);
    const second = doneBox();
    await doneOk();
    //  꺼진 컴퓨터 — 여기서 할 일이 없으니 돌아가는 단추가 있다.
    srv.devices[0].logins.claude = false; srv.devices[0].online = false;
    window.dispatchEvent(new Event("focus")); await sleep(300);
    const off = banner();
    return { wait, switched, restored, hidden, done, ...first, relogout, second, returns2: returns, off };
  });
  await step("pc5", async () => {
    srv = base(); srv.claude = false; srv.codex = false; srv.claudePc = true;
    const n0 = startCalls().length;
    await mount("normal", {});
    await press(aiCard("Claude").querySelector(".ob-ai-go"), 400);
    const small = () => ({ sheet: vis(".cnh-sheet"), panel: vis('#cnhAiList .ob-ai-open > .aiacct-login'), starts: startCalls().slice(n0) });
    const opened = small();
    await focus(500);
    const refreshed = small();
    const input = q('#cnhAiList .ob-ai-open input');
    input.value = 'test-auth-code';
    const paste0 = posts('/api/ui/me/ai-login/paste').length;
    await press(Array.from(q('#cnhAiList .ob-ai-open').querySelectorAll('button')).find(b => b.textContent === '확인'), 150);
    return { opened, refreshed, pasted: posts('/api/ui/me/ai-login/paste').slice(paste0), sheet: vis('.cnh-sheet') };
  });
  await step("pc5codex", async () => {
    srv = base(); srv.claude = false; srv.codex = false;
    const n0 = startCalls().length;
    await mount("normal", {});
    await press(aiCard("ChatGPT").querySelector(".ob-ai-go"), 300);
    return { sheet: vis('.cnh-sheet'), panel: vis('#cnhAiList .ob-ai-open > .aiacct-login'), starts: startCalls().slice(n0) };
  });
  await step("pc5first", async () => {
    srv = base(); srv.claude = false; srv.codex = false;
    const n0 = startCalls().length;
    await mount("onboarding", {});
    await press(aiCard("Claude").querySelector(".ob-ai-go"), 400);
    return { sheet: vis('.cnh-sheet'), panel: vis('#cnhAiList .ob-ai-open > .aiacct-login'), starts: startCalls().slice(n0) };
  });

  await step("pc5local", async () => {
    srv = base(); srv.claude = false; srv.codex = false;
    let pcCalls = 0, cancelled = 0;
    const n0 = startCalls().length;
    const desk = { computer: {
      state: async () => ({ tools: [{ id: 'claude', detected: true, installed: true }], node: { id: 'local-pc', connected: true }, gatewayUrl: location.origin }),
      onChange: () => () => {},
      aiPcLogin: () => { pcCalls++; return new Promise(() => {}); },
      aiLoginCancel: async () => { cancelled++; },
    } };
    await mount("normal", { desk, userId: 'u-pc5local' });
    await press(aiCard('Claude').querySelector('.ob-ai-go'), 400);
    const direct = { sheet: vis('.cnh-sheet'), panel: vis('#cnhAiList .ob-ai-open > .aiacct-login'), pcCalls, starts: startCalls().slice(n0) };
    await press(q('#cnhAiList .aiacct-code-login'), 400);
    return { direct, explicit: { sheet: vis('.cnh-sheet'), panel: vis('#cnhAiList .cnh-device-cards:not([hidden]) .ob-ai-open > .aiacct-login'), pcCalls, cancelled, starts: startCalls().slice(n0) } };
  });

  /* ── AI 로그인 차례 — AI 계정 길의 앱(#5999 · 2026-12-15) ── */
  {
    const AIR = (app, label, o) => ({ app, label, app_ready: false, recommended: 1, blocked_before: [0], routes: [{ kind: "app", state: "preparing" }, Object.assign({ kind: "ai", state: "connect", ai_app: "gmail" }, o || {})] });
    const GPTR = (o) => Object.assign({ kind: "ai", provider: "chatgpt", state: "connect", ai_app: "gmail", ai_connect_url: "https://chatgpt.com/apps/gmail/connector_x" }, o || {});
    //  구글 = Claude 길(연결 전) · 클릭업 = 토큰 길(연결 전). o.claude · o.pc · o.codex 가 로그인, o.google · o.notion 이 앱 줄을 갈음한다.
    const set = (o) => {
      srv = base(); srv.claude = o.claude; srv.codex = o.codex === undefined ? false : o.codex; if (o.pc !== undefined) srv.claudePc = o.pc;
      srv.apps = srv.apps.map((a) => a.app === "google" ? (o.google || AIR("google", "구글")) : a.app === "clickup" ? { ...a, routes: [{ kind: "token", state: "connect" }] } : a.app === "notion" && o.notion ? o.notion : a);
      if (o.hl) srv.hl = o.hl;
    };
    const REF = "/api/ui/me/ai-connectors/refresh";
    const marks = () => ({ starts: posts("/api/ui/me/ai-login/start").length, refs: posts(REF).length });
    const since = (m) => ({ starts: posts("/api/ui/me/ai-login/start").slice(m.starts), refs: posts(REF).slice(m.refs) });
    const focus = async (ms) => { window.dispatchEvent(new Event("focus")); await sleep(ms || 600); };
    const plan = () => qa(".cnh-plan-i").map((i) => i.dataset.key + ":" + i.dataset.state);
    //  창의 로그인 자리 — 보이는 로그인 안내가 어느 AI 의 것인가(칸은 하나만 보여야 한다).
    const pane = () => ({ sheet: vis(".cnh-sheet"), box: vis(".cnh-login"), panels: qa(".cnh-login .ob-ai-item").filter((w) => { const p = w.querySelector(".aiacct-login"); return !!p && vis(p); }).map((w) => w.dataset.key),
      cards: qa(".cnh-login .ob-ai-card").filter((c) => vis(c)).length, web: vis(".cnh-web-frame"), home: !!q('[data-sec="ai"] #cnhAiList'),
      who: vis(".cnh-now") ? q(".cnh-now").dataset.who : null, t: vis(".cnh-now") ? q(".cnh-now-t").textContent : null, s: vis(".cnh-now") ? q(".cnh-now-s")?.textContent ?? "" : null });
    const tsub = (k) => tile(k) ? tile(k).dataset.state + ":" + tile(k).querySelector(".cnh-tile-s").textContent : null;
    const go = async (keys) => { for (const k of keys) await press(tile(k)); await press(q(".cnh-sel-go"), 150); const m = modal(); const pts = Array.from(document.querySelectorAll(".cnh-pt-t, .cnh-pt-d")).map((x) => x.textContent); const r = { title: m ? m.title : null, pts }; if (m) await press(m.go, 400); return r; };
    const texts = (D) => D.start.map((x) => x.text);

    await step("lg1", async () => {
      const D = mkDrive(); set({ claude: false, pc: true }); const m = marks();
      await mount("normal", { drive: D, userId: "u-lg1" });
      const ask = await go(["app:google"]);
      const at = { ...pane(), plan: plan(), starts: texts(D), login: since(m).starts, refs: since(m).refs.length, words: q(".cnh-sh-left").innerText + " " + ask.pts.join(" ") };
      srv.claude = true; await focus(900);
      const after = { ...pane(), plan: plan(), starts: texts(D), refs: since(m).refs, session: D.session.length, browser: D.browser.length };
      srv = base(); return { ask, at, after };
    });
    await step("lg2", async () => {
      const D = mkDrive(); set({ claude: false }); const m = marks();
      await mount("normal", { drive: D, userId: "u-lg2" });
      const ask = await go(["app:google", "app:clickup"]);
      const at = { ...pane(), plan: plan(), starts: texts(D), login: since(m).starts.length, toast: toasts() };
      srv.claude = true; await focus(1200);
      const r = { ask: ask.title, at, after: { plan: plan().map((x) => x.split(":").slice(0, 2).join(":")), first: texts(D)[0] } };
      srv = base(); return r;
    });
    await step("lg3", async () => {
      const D = mkDrive(); set({ claude: true }); const m = marks();
      await mount("normal", { drive: D, userId: "u-lg3" }); const ask = await go(["app:google"]);
      const r = { pts: ask.pts.length, plan: plan(), starts: texts(D), login: since(m).starts.length, refs: since(m).refs.length, box: pane().box }; srv = base(); return r;
    });
    await step("lg4", async () => {
      const D = mkDrive(); set({ claude: null, pc: true }); const m = marks();
      await mount("normal", { drive: D, userId: "u-lg4" }); await go(["app:google"]);
      const r = { plan: plan(), starts: texts(D), login: since(m).starts.length }; srv = base(); return r;
    });
    await step("lg5", async () => {
      const D = mkDrive(); set({ claude: false, pc: true, notion: AIR("notion", "노션", { ai_app: "notion" }) }); const m = marks();
      await mount("normal", { drive: D, userId: "u-lg5" }); const ask = await go(["app:google", "app:notion"]);
      const r = { title: ask.title, plan: plan(), login: since(m).starts.length, starts: texts(D) }; srv = base(); return r;
    });
    const openMore2 = async () => { for (let i = 0; i < 40 && !q("#cn-who"); i++) await sleep(25); const x = q("#cn-who"); if (x) x.open = true; await sleep(60); };
    const cardBtns = (head) => { const c = qa(".cn-more-part").find((x) => x.querySelector(".cn-more-h")?.textContent === head); return Array.from(c ? c.querySelectorAll(".cn-rt-acts button, .cn-rt-acts a") : []); };
    const CL = "내 Claude 계정으로 모으기", GP = "내 ChatGPT 계정에 연결하기";
    const withGpt = (o) => { const g = AIR("google", "구글", o); g.routes.push(GPTR()); return g; };
    await step("lg6", async () => {
      const D = mkDrive(); set({ claude: false, pc: true, google: withGpt() });
      await mount("normal", { drive: D, userId: "u-lg6" }); await go(["app:google"]);
      await press(q(".cnh-mini"), 100); cur.select("google"); await openMore2();
      await press(cardBtns(GP).find((b) => b.textContent === "ChatGPT 로그인하기"), 300);
      const a = { plan: plan(), starts: texts(D) };
      srv.claude = true; await focus(900); const b = { plan: plan(), starts: texts(D) };
      srv.apps = srv.apps.map((x) => (x.app === "google" ? { ...x, routes: x.routes.map((r) => (r.kind === "ai" && !r.provider ? { ...r, state: "connected" } : r)) } : x));
      await focus(700); const c = { ...pane(), plan: plan(), starts: texts(D) };
      srv.codex = true; await focus(1200); const d = { starts: texts(D), sheet: vis(".cnh-sheet"), term: !!q(".cnh-term .stub-term"), plan: vis(".cnh-plan") };
      srv = base(); return { a, b, c, d };
    });
    await step("lg7", async () => {
      const D = mkDrive(); set({ claude: false, pc: true });
      await mount("normal", { drive: D, userId: "u-lg7" }); await go(["app:google", "app:clickup"]);
      await press(q(".cnh-plan-skip"), 500);
      const a = { plan: plan(), starts: texts(D), sub: tsub("app:google"), item: q('.cnh-plan-i[data-key="app:google"]')?.textContent ?? null, errs: document.querySelectorAll("#toasts .err, #toasts .toast-err").length, toast: toasts(), box: pane().box };
      //  남겨 둔 앱을 다시 고른다
      await press(q(".cnh-mini"), 100); await go(["app:google"]);
      const b = { plan: plan(), sub: tsub("app:google") };
      //  구글뿐인 차례
      const D2 = mkDrive(); set({ claude: false, pc: true }); await mount("normal", { drive: D2, userId: "u-lg7b" }); await go(["app:google"]); await press(q(".cnh-plan-skip"), 400);
      const c = { sheet: vis(".cnh-sheet"), qbar: vis(".cnh-qbar"), starts: D2.start.length, sub: tsub("app:google"), toast: toasts() };
      const m = marks(); await go(["app:google"]); const d = { ...pane(), plan: plan(), login: since(m).starts.length };
      srv = base(); return { a, b, c, d };
    });
    await step("lg8", async () => {
      const D = mkDrive(); set({ claude: false, pc: true }); const m = marks();
      await mount("normal", { drive: D, userId: "u-lg8" }); await go(["app:google"]);
      await mount("normal", { drive: D, keepRun: true, userId: "u-lg8" }); await sleep(300);
      const back = { sheet: vis(".cnh-sheet"), qbar: vis(".cnh-qbar") ? q(".cnh-qbar").textContent : null };
      await press(q(".cnh-qbar"), 300);
      const open = { ...pane(), plan: plan(), login: since(m).starts.map((x) => x.restart), starts: D.start.length };
      //  나가 있는 동안 로그인했다
      srv.claude = true; await mount("normal", { drive: D, keepRun: true, userId: "u-lg8" }); await sleep(700);
      const r = { back, open, after: { starts: texts(D), plan: RUNPLAN() } }; srv = base(); return r;
    });
    function RUNPLAN() { return q(".cnh-qbar") && vis(".cnh-qbar") ? q(".cnh-qbar").textContent : plan().join(","); }
    await step("lg9", async () => {
      const D = mkDrive(); set({ claude: false, pc: true }); srv.loginFail = "로그인 시간이 지났어요"; const m = marks();
      await mount("normal", { drive: D, userId: "u-lg9" }); await go(["app:google"]); await sleep(400);
      const failed = { ...pane(), plan: plan(), note: q(".cnh-login .aiacct-note")?.textContent ?? "", starts: D.start.length };
      srv.loginFail = null;
      await press(Array.from(q(".cnh-login").querySelectorAll(".aiacct-login button")).find((b) => b.textContent === "다시 시도" && !b.closest("[hidden]")), 300);
      const again = { login: since(m).starts.map((x) => x.restart), plan: plan() };
      srv.claude = true; await focus(900);
      const r = { failed, again, after: texts(D) }; srv = base(); return r;
    });
    await step("lg10", async () => {
      const D = mkDrive(); set({ claude: false, pc: true }); const m = marks();
      await mount("normal", { drive: D, userId: "u-lg10" }); await go(["app:clickup"]);
      const r = { plan: plan(), starts: texts(D), login: since(m).starts.length }; srv = base(); return r;
    });
    await step("lg11", async () => {
      const D = mkDrive(); set({ claude: false, pc: true, codex: true, hl: { needed: true, harnesses: [{ key: "codex", needed: false }] } });
      await mount("normal", { drive: D, userId: "u-lg11" }); await go(["app:google"]);
      const a = plan(); const n0 = D.start.length; srv.claude = true; await focus(900);
      const b = { plan: plan(), seat: vis(".cnh-seat .aiacct-login"), starts: texts(D) };
      srv.hl = { needed: true, harnesses: [{ key: "claude", connected: true }] }; await focus(900);
      const r = { a, n0, b, c: { plan: plan(), starts: texts(D) } }; srv = base(); return r;
    });
    await step("lg15", async () => {
      const D = mkDrive(); set({ claude: true });
      srv.apps = srv.apps.map((a) => a.app === "google" || a.app === "notion"
        ? AIR(a.app, a.label, GPTR({ needs: "chatgpt_login" })) : a);
      const m = marks();
      await mount("normal", { drive: D, pane: "google", userId: "u-lg15" }); await openMore2();
      await press(cardBtns(GP).find((b) => b.textContent === "ChatGPT 로그인하기"), 350);
      await press(q(".cnh-mini"), 100); cur.select("notion"); await openMore2();
      await press(cardBtns(GP).find((b) => b.textContent === "ChatGPT 로그인하기"), 350);
      const waiting = { plan: plan(), logins: since(m).starts.length, starts: texts(D) };
      srv.codex = true; await focus(1000);
      const first = texts(D);
      srv.apps = srv.apps.map((a) => a.app === "google" ? AIR(a.app, a.label, GPTR({ state: "connected" })) : a);
      await focus(900);
      const r = { waiting, first, second: texts(D) }; srv = base(); return r;
    });
    await step("lg16", async () => {
      const D = mkDrive(); set({ claude: false, pc: true, hl: { needed: true, harnesses: [] } });
      await mount("normal", { drive: D, userId: "u-lg16" }); await go(["app:google", "app:clickup"]);
      await press(q(".cnh-plan-skip"), 400);
      srv.claude = true; await focus(900);
      const r = { plan: plan(), starts: texts(D) }; srv = base(); return r;
    });
    await step("lg17", async () => {
      const D = mkDrive(); set({ claude: false, google: AIR("google", "구글", { needs: "claude_login" }) });
      await mount("normal", { drive: D, pane: "google", userId: "u-lg17" }); await openMore2();
      await press(cardBtns(CL).find((b) => b.textContent === "Claude 로그인하기"), 350);
      srv.apps = srv.apps.map((a) => a.app === "google" ? AIR(a.app, a.label, { state: "connected" }) : a);
      srv.claude = true; await focus(900);
      const linked = { starts: texts(D), plan: plan() };
      const unit = { app: "gmail", state: "active", route: "member_ai", assignee: { kind: "member", member_id: "u-lg17" } };
      const read = { read_at: "2026-12-15T09:30:00Z", read_by: "u-lg17" };
      srv.myUnits = [{ ...unit, read_at: null }]; await focus(700);
      const unread = plan();
      srv.myUnits = [{ ...unit, ...read, assignee: { ...unit.assignee, provider: "chatgpt" } }]; await focus(700);
      const otherProvider = plan();
      srv.myUnits = [{ ...unit, ...read, read_by: "previous-assignee" }]; await focus(700);
      const previousAssignee = plan();
      srv.myUnits = [{ ...unit, ...read }]; await focus(700);
      const r = { linked, unread, otherProvider, previousAssignee, collected: plan(), reads: srv.unitReads || [] }; srv = base(); return r;
    });
    await step("lg12", async () => {
      const one = async (head, text, o, uid) => {
        const D = mkDrive(); set(Object.assign({ claude: false, pc: true }, o)); await mount("normal", { drive: D, pane: "google", userId: uid }); await openMore2();
        const btns = cardBtns(head).map((b) => b.textContent);
        await press(cardBtns(head).find((b) => b.textContent === text), 400);
        const at = { ...pane(), page: vis(".cnh-page"), plan: plan(), starts: texts(D), meModal: !!document.querySelector(".me-modal, .mem-back") };
        if (head === CL) srv.claude = true; else srv.codex = true;
        await focus(1200);
        const r = { btns, at, after: texts(D), term: !!q(".cnh-term .stub-term"), sheet: vis(".cnh-sheet") };
        srv = base(); return r;
      };
      return {
        claude: await one(CL, "Claude 로그인하기", { google: AIR("google", "구글", { needs: "claude_login" }) }, "u-lg12a"),
        claudeBlind: await one(CL, "Claude 로그인하기", {}, "u-lg12b"),                        // needs 없음 — 확인한 적 없음 · 옛 서버
        claudeAlt: await one(CL, "Claude 로그인하기", { google: { ...AIR("google", "구글", { needs: "claude_login" }),
          app_ready: true, recommended: 0, blocked_before: [], routes: [{ kind: "app", state: "connect" }, { kind: "ai", state: "connect", ai_app: "gmail", needs: "claude_login" }] } }, "u-lg12e"),
        gpt: await one(GP, "ChatGPT 로그인하기", { claude: true, google: withGpt() }, "u-lg12c"),
        gptOn: await one(GP, "ChatGPT로 연결", { claude: true, codex: true, google: withGpt() }, "u-lg12d"),
      };
    });
    await step("lg13", async () => {
      const D = mkDrive(); set({ claude: false }); const m = marks();
      await mount("onboarding", { drive: D, userId: "u-lg13" }); for (let i = 0; i < 3 && q(".cnh-coach-later") && vis(".cnh-coach"); i++) await press(q(".cnh-coach-later"), 80);
      await press(tile("app:google")); await press(q(".cnh-sel-go"), 200);
      const a = { modal: !!modal(), sheet: vis(".cnh-sheet"), sel: snap().sel, login: since(m).starts.length, toast: toasts() };
      srv.claudePc = true; await focus(900);
      const b = { ...pane(), plan: plan(), starts: D.start.length, celeb: !!document.querySelector(".cnh-celeb") };
      srv.claude = true; await focus(900);
      const r = { a, b, after: texts(D), welcome: vis(".cnh-welcome"), hash: location.hash }; srv = base(); return r;
    });
    await step("lg14", async () => {
      set({ claude: false }); opened.length = 0; const m = marks();
      await mount("normal", { userId: "u-lg14" }); await press(tile("app:google")); await press(q(".cnh-sel-go"), 300);
      const r = { opened: opened.slice(), sheet: vis(".cnh-sheet"), login: since(m).starts.length }; srv = base(); return r;
    });

    /* ── AI 로그인 흐름(주소 · 다시 로그인) ── */
    const HL = (claude, codex) => ({ needed: true, harnesses: [{ key: "claude", label: "Claude", connected: false, ...claude }, { key: "codex", label: "Codex", connected: false, needed: false, ...(codex || {}) }] });
    const hstarts = () => posts("/api/ui/me/headless-login/start");
    const flow = async (D, uid, c, o) => { await mount("normal", Object.assign({ drive: D, pane: "_ai", userId: uid, central: Object.assign({ ai: "claude", back: null }, c) }, o || {})); await sleep(300); };
    const fl = () => ({ sheet: vis(".cnh-sheet"), name: vis(".cnh-sheet") ? q(".cnh-sh-name").textContent : null, login: vis('.cnh-login .ob-ai-item.cnh-login-on .aiacct-login'), seat: vis(".cnh-seat .aiacct-login"),
      t: vis(".cnh-now") ? q(".cnh-now-t").textContent : null, s: vis(".cnh-now") ? q(".cnh-now-s")?.textContent ?? "" : null, steps: qa(".cnh-step").map((x) => x.textContent.replace(/^\d/, "") + ":" + x.dataset.state),
      end: vis(".cnh-plan-end") ? [q(".cnh-plan-end-t").textContent, ...qa(".cnh-plan-end button").map((b) => b.textContent)] : null });
    await step("msWebLogin", async () => {
      const results = [];
      for (const logged of [false, true]) {
        set({ claude: logged, hl: HL({ needed: true }) });
        const h0 = hstarts().length;
        srv.apps.push({ app: "onedrive", label: "원드라이브", app_ready: false, recommended: 0, blocked_before: [],
          routes: [{ kind: "ai", ai_app: "onedrive", state: "connect", connection_only: true }] });
        await flow(null, "u-ms-web" + logged, { app: "onedrive", why: "app" });
        const login = fl().login;
        if (!logged) { srv.claude = true; await focus(900); await focus(400); }
        results.push({ login, seat: fl().seat, approvals: hstarts().length - h0, detail: vis("#cn-routes") });
      }
      srv = base(); return results;
    });
    await step("fl1", async () => {
      const D = mkDrive(); set({ claude: false, hl: HL({ needed: true }) }); const h0 = hstarts().length;
      await flow(D, "u-fl1", {}); const a = { ...fl(), starts: texts(D) };
      srv.claude = true; await focus(900); await focus(400);
      const b = { ...fl(), asked: hstarts().slice(h0), starts: texts(D), browser: vis(".cnh-web-frame") };
      D.handoff?.(true); await sleep(50);
      const turn = q(".cnh-sheet").dataset.who;
      D.handoff?.(false); await sleep(50);
      srv.hl = HL({ connected: true, needed: false }); await focus(900); const c = fl();
      const r = { a, b, c, turn, closed: srv.closeCalls || [] }; srv = base(); return r;
    });
    await step("fl2", async () => {
      const D = mkDrive(); set({ claude: false, hl: HL({ needed: true }) }); const h0 = hstarts().length;
      await flow(D, "u-fl2", {}); const a = fl();
      srv.claude = true; srv.hl = HL({ needed: false, need_reason: "session_login" }); await focus(900);
      const r = { a, b: fl(), asked: hstarts().length - h0 }; srv = base(); return r;
    });
    await step("fl3", async () => {
      const D = mkDrive(); set({ claude: true, hl: HL({ needed: true }) }); const m = marks(); const h0 = hstarts().length;
      await flow(D, "u-fl3", { why: "distill" });
      const r = { a: fl(), login: since(m).starts.length, asked: hstarts().length - h0, starts: texts(D) }; srv = base(); return r;
    });
    await step("fl18", async () => {
      const results = [];
      for (const failure of ["throw", "noai"]) {
        const D = mkDrive(failure); set({ claude: true, hl: HL({ needed: true }) }); const h0 = hstarts().length;
        await flow(D, "u-fl18-" + failure, { why: "distill" });
        await focus(400);
        results.push({ starts: texts(D), seat: fl().seat, asked: hstarts().slice(h0), browser: vis(".cnh-web-frame") });
      }
      srv = base(); return results;
    });
    await step("fl4", async () => {
      const D = mkDrive(); set({ claude: true, hl: HL({ connected: true, needed: false }) }); const m = marks();
      await flow(D, "u-fl4", {}); cur.centralLogin({ ai: "claude", back: null }); await sleep(300);   // 같은 주소로 다시 와도 같은 창이다
      location.hash = "#/connect/_ai?login=claude"; await sleep(20); const a = fl(); await press(q('.cnh-plan-end [data-act="close"]'), 150);
      const r = { a, login: since(m).starts.length, shut: vis(".cnh-sheet"), hash: location.hash }; srv = base(); return r;
    });
    await step("fl5", async () => {
      const D = mkDrive(); set({ claude: true, hl: HL({ needed: false }) }); srv.loginState = { loggedIn: true, url: "https://claude.com/x", needsPaste: true, step: "done" }; const m = marks();
      const C = { why: "soon", ends: "2026-12-20" };
      await flow(D, "u-fl5", C); const a = { ...fl(), login: since(m).starts };
      await focus(1200); const still = fl();
      srv.loginState = { loggedIn: true, exited: true, exitCode: 1, error: "코드가 맞지 않아요", step: "done" }; await sleep(5000); const bad = { ...fl(), note: q(".cnh-login .aiacct-note")?.textContent ?? "" };
      srv.loginState = { loggedIn: true, exited: true, exitCode: -1, step: "done" }; await sleep(7000); const killed = fl();      // 신호로 죽었다(서버는 -1 로 적는다)
      srv.loginState = { loggedIn: true, exited: true, step: "done" }; await sleep(7000); const blind = fl();                       // 종료 코드가 안 왔다
      srv.loginState = { loggedIn: true, exited: true, exitCode: null, step: "done" }; await sleep(7000); const nul = fl();
      srv.loginState = { loggedIn: true, exited: true, exitCode: 0, step: "done" }; await sleep(9000); const ok = fl();
      srv.loginState = null; const m2 = marks(); await flow(D, "u-fl5", C); const again = { ...fl(), login: since(m2).starts.length };
      const m3 = marks(); await flow(D, "u-fl5", { why: "soon", ends: "2027-01-20" }); const next = { login: since(m3).starts.length, sheet: vis(".cnh-login") };
      srv = base(); return { a, still, bad, killed, blind, nul, ok, again, next };
    });
    await step("fl6", async () => { const D = mkDrive(); set({ claude: false }); await flow(D, "u-fl6", { why: "ended", ends: "2026-12-12" }); const r = fl(); srv = base(); return r; });
    await step("fl7", async () => { const D = mkDrive(); set({ claude: false, codex: false }); await flow(D, "u-fl7", { ai: "codex" }); const r = fl(); srv = base(); return r; });
    await step("fl8", async () => {
      const D = mkDrive(); set({ claude: false }); await flow(D, "u-fl8", { why: "app", app: "google" }); location.hash = "#/connect/_ai?login=claude&app=google"; await sleep(20);
      const a = { ...fl(), plan: plan() }; srv.claude = true; await focus(900);
      const b = { sheet: vis(".cnh-sheet"), page: vis(".cnh-page"), starts: texts(D), hash: location.hash };
      const D2 = mkDrive(); set({ claude: false }); await flow(D2, "u-fl8b", { app: "zzz" }); srv.claude = true; await focus(900); const unknown = { ...fl(), starts: D2.start.length };
      const D3 = mkDrive(); set({ claude: false }); srv.apps = srv.apps.map((x) => (x.app === "google" ? { ...x, routes: x.routes.map((r) => (r.kind === "ai" ? { ...r, state: "connected" } : r)) } : x));
      await flow(D3, "u-fl8c", { app: "google" }); srv.claude = true; await focus(1200); const linked = { sheet: vis(".cnh-sheet"), page: vis(".cnh-page"), hash: location.hash, starts: D3.start.length };
      srv = base(); return { a, b, unknown, linked };
    });
    await step("fl9", async () => {
      const D = mkDrive(); set({ claude: false, hl: HL({ needed: true }) }); await flow(D, "u-fl9", {});
      //  도중에 닫는다 — 접힌 띠로 남고, 같은 주소로 다시 오면 창이 다시 선다.
      await press(q(".cnh-mini"), 100); const mini = vis(".cnh-qbar"); const m = marks();
      cur.centralLogin({ ai: "claude", back: null }); await sleep(500); const back = { ...fl(), login: since(m).starts.length };
      srv.claude = true; await flow(D, "u-fl9", {});
      const fresh = { ...fl(), starts: texts(D) };   // 새로 고침 — 로그인은 돼 있어 승인부터 이어 간다
      srv = base(); return { mini, back, fresh };
    });
    await step("fl10", async () => {
      const D = mkDrive(); set({ claude: false }); srv.hlFail = true; const h0 = hstarts().length;
      await flow(D, "u-fl10", {}); srv.claude = true; await focus(900);
      const failed = { ...fl(), retry: vis(".cnh-check-retry") };
      srv.hlFail = false; await press(q(".cnh-check-retry"), 350);
      const retried = fl();
      set({ claude: true }); srv.hl = {}; const m = marks();
      await flow(D, "u-fl10b", { why: "distill" });
      const already = { ...fl(), starts: since(m).starts.length, retry: vis(".cnh-check-retry") };
      const r = { failed, retried, already, asked: hstarts().length - h0 }; srv = base(); return r;
    });
    await step("fl19", async () => {
      const D = mkDrive(); set({ claude: false, hl: HL({ needed: true }) }); await flow(D, "u-fl19", {});
      let release;
      srv.hang = new Promise((resolve) => { release = resolve; });
      srv.claude = true; await focus(500);
      const at = fl();
      await mount("normal", { drive: D, keepRun: true, userId: "u-fl19" }); await press(q(".cnh-qbar"), 100);
      srv.hang = null; release(); await focus(900);
      const r = { at, after: fl(), starts: texts(D) }; srv = base(); return r;
    });
    await step("fl20", async () => {
      const D = mkDrive(); set({ claude: true }); await mount("normal", { drive: D, userId: "u-fl20" }); await go(["app:google"]);
      cur.centralLogin({ ai: "claude", app: "google", back: null }); await sleep(400);
      cur.centralLogin({ ai: "claude", back: "#/p/7" }); await sleep(400);
      const during = { plan: plan(), starts: texts(D) };
      srv.apps = srv.apps.map((a) => a.app === "google" ? AIR(a.app, a.label, { state: "collecting" }) : a);
      await focus(900);
      await press(q(".cnh-plan-fin"), 500);
      const after = fl(), popup = doneBox();
      routes.length = 0; await doneOk();
      const r = { during, after, popup, routes: routes.slice(), starts: texts(D) }; srv = base(); return r;
    });
    await step("fl11", async () => {
      set({ claude: false, hl: HL({ needed: true }) }); await flow(null, "u-fl11", { app: "google", why: "app" }); const a = fl();
      srv.claude = true; await focus(900); const b = fl(); srv.hl = HL({ connected: true }); await focus(1200);
      const c = { sheet: vis(".cnh-sheet"), page: vis(".cnh-page"), hash: location.hash };
      set({ claude: false }); await mount("normal", { pane: "google", userId: "u-fl11b" }); await openMore2();
      await press(cardBtns(CL).find((x) => x.textContent === "Claude 로그인하기"), 400); const d = fl();
      srv = base(); return { a, b, c, d };
    });
    await step("accountPanel", async () => {
      set({ claude: true, hl: HL({connected: true}), google: {
        ...AIR("google", "구글"), routes: [{kind: "ai", provider: "claude", state: "connected", ai_app: "gmail"}],
      } });
      srv.canLogout = true;
      await mount("normal", { drive: mkDrive(), userId: "account-panel" });
      const m = marks();
      await press(aiCard("Claude").querySelector(".cnh-account-open"), 120);
      const usage = q(".cnh-account-drawer")?.textContent;
      await press(q(".cnh-account-actions .btn-primary"), 120);
      await press(document.querySelector(".ov-confirm-back:not(.closing) .ov-confirm-acts button:last-child"), 500);
      const result = { usage, restarts: since(m).starts.map(x => x.restart), logouts: srv.logouts?.length || 0, drawer: !!q(".cnh-account-drawer") };
      srv = base(); return result;
    });
    await step("fl12", async () => {
      set({ claude: false }); await mount("normal", { userId: "u-fl12a" }); await press(aiCard("Claude").querySelector(".ob-ai-go"), 400); const web = fl();
      set({ claude: false }); await mount("normal", { drive: mkDrive(), desk: { computer: {} }, userId: "u-fl12b" }); await press(aiCard("Claude").querySelector(".ob-ai-go"), 400); const desk = { ...fl(), card: cardOf("Claude") };
      const grid = async (name, text, uid) => {
        await mount("normal", { drive: mkDrive(), userId: uid }); qa(".ob-ai-item .ob-oc-t").find((x) => x.textContent === "Claude").click();
        await press(q(".cnh-account-all"), 100);
        for (let i = 0; i < 60 && !q(".cnh-detail .v2me-pblock"); i++) await sleep(25); await sleep(60);
        const row = qa(".cnh-detail .v2me-pblock").find((b) => b.querySelector(".v2me-pname")?.textContent === name);
        const cols = qa(".cnh-detail .v2me-phead .v2me-pk").map((x) => x.childNodes[0].textContent), cells = row.querySelectorAll(".v2me-pcell").length, btns = Array.from(row.querySelectorAll(".aiacct-act button")).map((b) => b.textContent);
        await press(Array.from(row.querySelectorAll(".aiacct-act button")).find((b) => b.textContent === text), 500); return { ...fl(), page: vis(".cnh-page"), cols, cells, btns };
      };
      set({ claude: true, hl: HL({ needed: true }) }); srv.loginState = { loggedIn: true, step: "done" }; const relogin = await grid("Claude", "다시 로그인", "u-fl12c");
      srv = base(); return { web, desk, relogin };
    });
    await step("fl14", async () => {
      const D = mkDrive(); set({ claude: true, hl: HL({ needed: true }) }); await flow(D, "u-fl14", { ai: "auto", why: "distill" }); const a = { ...fl(), start: texts(D).at(-1) };
      set({ claude: false, codex: true, hl: HL({ needed: true }, { needed: true }) }); await flow(D, "u-fl14b", { ai: "auto", why: "distill" }); const b = { ...fl(), start: texts(D).at(-1) };
      srv = base(); return { a, b };
    });
    await step("fl15", async () => {
      const at = async (D, c, uid) => { await flow(D, uid, c); await sleep(400); return { sheet: vis(".cnh-sheet"), qbar: vis(".cnh-qbar"), page: vis(".cnh-page"), hash: location.hash, starts: texts(D), authz: (srv.authzCalls || []).length, pages: (D.page || []).length }; };
      const addr = async (app) => { location.hash = "#/connect/_ai?login=claude&app=" + app; await sleep(20); };
      const D1 = mkDrive(); set({ claude: true }); await mount("normal", { drive: D1, userId: "u-fl15x" }); await addr("google"); const viaAi = await at(D1, { app: "google" }, "u-fl15a");
      //  바로 연결(허용 화면) — 브라우저 칸을 주는 구동이어야 이 길이 있다.
      const D2 = mkDrive(); D2.page = []; D2.api.page = (h, key, url) => { D2.page.push(url); return { destroy() {} }; }; set({ claude: true }); const direct = await at(D2, { app: "slack" }, "u-fl15b");
      const D3 = mkDrive(); set({ claude: true }); const token = await at(D3, { app: "clickup", back: "#/p/7" }, "u-fl15c");
      const D4 = mkDrive(); set({ claude: false }); await flow(D4, "u-fl15d", { app: "clickup" }); const before = plan(); await press(q(".cnh-plan-skip"), 500); const skip = { before, page: vis(".cnh-page"), sheet: vis(".cnh-sheet"), starts: texts(D4) };
      const D5 = mkDrive(); set({ claude: false }); await flow(D5, "u-fl15e", { app: "google" }); await press(q(".cnh-plan-skip"), 500); const skipAi = { page: vis(".cnh-page"), sheet: vis(".cnh-sheet"), starts: texts(D5), toast: toasts() };
      const D6 = mkDrive(); set({ claude: true, hl: HL({ needed: true }) }); await flow(D6, "u-fl15f", { app: "google" }); const n0 = D6.start.length; srv.hl = HL({ connected: true }); await focus(900); const seated = { n0, starts: texts(D6) };
      //  화면의 단추로 왔다 — 사람이 눌렀다.
      const D7 = mkDrive(); set({ claude: true }); HUB.openCentralLogin("claude", null, { app: "google" }); const pressed = await at(D7, { app: "google" }, "u-fl15g");
      const D8 = mkDrive(); set({ claude: true }); const once = await at(D8, { app: "google" }, "u-fl15h");   // 그 표시는 한 번만 쓴다
      srv = base(); return { viaAi, direct, token, skip, skipAi, seated, pressed, once };
    });
    await step("fl16", async () => {
      const D = mkDrive(); set({ claude: true, hl: HL({ needed: false }) }); srv.loginState = { loggedIn: true, step: "done" };
      await mount("normal", { drive: D, pane: "_ai", userId: "u-fl16" });
      location.hash = "#/connect/_ai?login=claude&why=again"; await sleep(20); const C = { ai: "claude", back: null, why: "again" }; const m = marks();
      cur.centralLogin(C); await sleep(500); const first = since(m).starts.length; const len = history.length;
      srv.loginState = { loggedIn: true, exited: true, exitCode: 0, step: "done" }; await sleep(5000);
      const ended = { ...fl(), hash: location.hash, grew: history.length - len };
      await press(q('.cnh-plan-end [data-act="close"]'), 150);
      //  [뒤로] 로 같은 주소가 다시 들어온다
      srv.loginState = { loggedIn: true, step: "done" }; const m2 = marks(); cur.centralLogin(C); await sleep(500); const back = { ...fl(), login: since(m2).starts.length };
      await press(q('.cnh-plan-end [data-act="close"]'), 150);
      const m3 = marks(); HUB.openCentralLogin("claude", null, { why: "again" }); cur.centralLogin(C); await sleep(500); const press2 = { login: since(m3).starts.length, box: vis(".cnh-login") };
      srv = base(); return { first, ended, back, press2 };
    });
    await step("fl17", async () => {
      const D = mkDrive(); set({ claude: true, codex: false }); await flow(D, "u-fl17", { ai: "codex", why: "ended", ends: "2026-12-12" }); const r = fl(); srv = base(); return r;
    });
    await step("fl13", async () => {
      const D = mkDrive(); set({ claude: false }); await flow(D, "u-fl13", {}); await press(q(".cnh-plan-skip"), 300); const a = { ...fl(), toast: toasts() };
      set({ claude: true, hl: HL({ needed: true }) }); await flow(D, "u-fl13b", {}); await press(q(".cnh-plan-skip"), 300); const b = { ...fl(), toast: toasts() };
      srv = base(); return { a, b };
    });

    /* ── (#6324 2026-12-20 원준 «코덱스랑 클코 로그인 눌렀는데 모달과 팝업이 겹쳐뜨는 경우 … 아직 남아있는 경로가 있잖아») 겹침 표 ──
     *  큰 창(.cnh-sheet)이 서 있는 동안 그 안의 로그인 칸이 팝업 꼴(떠 있는 칸 · 화살표 · ✕)이면 겹침이다.
     *  popup — 큰 창 밖에 보이는 로그인 칸(AI 카드의 팝업). AI 카드를 눌러 연 로그인은 큰 창 없이 팝업 하나다. */
    const layers = () => {
      const panels = qa(".aiacct-login").filter((p) => vis(p));
      const inSheet = panels.filter((p) => !!p.closest(".cnh-sheet"));
      return {
        sheet: vis(".cnh-sheet"), popup: panels.length - inSheet.length, inSheet: inSheet.length,
        floating: inSheet.filter((p) => getComputedStyle(p).position === "absolute").length,
        arrow: qa(".cnh-sheet .cnh-device-cards").some((c) => vis(c) && getComputedStyle(c, "::after").content !== "none"),
        close: qa(".cnh-sheet .cnh-ai-close").some((b) => vis(b)),
      };
    };
    const pcDesk = () => ({ computer: {
      state: async () => ({ tools: [{ id: "claude", detected: true, installed: true }, { id: "codex", detected: true, installed: true }], node: { id: "local-pc", connected: true }, gatewayUrl: location.origin }),
      onChange: () => () => {}, aiPcLogin: () => new Promise(() => {}), aiLoginCancel: async () => {},
    } });
    const OV = {
      ovgpt: async () => { set({ claude: false, codex: false }); await mount("normal", { userId: "u-ovgpt" }); await press(aiCard("ChatGPT").querySelector(".ob-ai-go"), 400); },
      ovfirstclaude: async () => { set({ claude: false, codex: false }); await mount("onboarding", { userId: "u-ovfc" }); await press(aiCard("Claude").querySelector(".ob-ai-go"), 400); },
      ovfirstgpt: async () => { set({ claude: false, codex: false }); await mount("onboarding", { userId: "u-ovfg" }); await press(aiCard("ChatGPT").querySelector(".ob-ai-go"), 400); },
      ovpccentral: async () => { set({ claude: false, codex: false }); await mount("normal", { desk: pcDesk(), userId: "u-ovpc" }); await press(aiCard("Claude").querySelector(".ob-ai-go"), 400); await press(q("#cnhAiList .aiacct-code-login"), 500); },
      ovagain: async () => { set({ claude: true, hl: HL({ needed: false }) }); srv.loginState = { loggedIn: true, step: "done" }; await mount("normal", { drive: mkDrive(), pane: "_ai", userId: "u-ovag" }); cur.centralLogin({ ai: "claude", back: null, why: "again" }); await sleep(500); },
      ovsoon: async () => { set({ claude: true, hl: HL({ needed: false }) }); srv.loginState = { loggedIn: true, url: "https://claude.com/x", needsPaste: true, step: "done" }; await flow(mkDrive(), "u-ovsoon", { why: "soon", ends: "2026-12-20" }); },
      ovflow: async () => { set({ claude: false, hl: HL({ needed: true }) }); await flow(mkDrive(), "u-ovflow", {}); },
      ovdistill: async () => { set({ claude: true, hl: HL({ needed: true }) }); await flow(mkDrive(), "u-ovdis", { why: "distill" }); },
      ovapp: async () => { set({ claude: false, pc: true }); await mount("normal", { drive: mkDrive(), userId: "u-ovapp" }); await go(["app:google"]); },
    };
    for (const [k, fn] of Object.entries(OV)) await step(k, async () => { await fn(); const r = layers(); if (k === "ovdistill") r.now = vis(".cnh-sheet .cnh-now"); srv = base(); return r; });

    /* ── (#6324 2026-12-20 원준 «가져오기에서 로그인 한 번에 그 팝업에서 다 되게 했는데 일부 경우 그 다음 아예 모달 띄워서 첫번째가 클로드 연결을 한 번 더») ──
     *  LN — AI 카드의 팝업에서 로그인을 마치면 서버가 더 필요하다는 것(이 PC 로그인 뒤 서버 로그인 · 자료 정리 승인)을 **같은 팝업이** 잇는다.
     *  나중에 다른 창(처음 설정 끝의 승인 창 · 앱 차례의 로그인)이 같은 것을 다시 묻지 않는다. */
    const pcLogin = () => {
      const r = { calls: 0, resolve: null };
      return { r, desk: { computer: {
        state: async () => ({ tools: [{ id: "claude", detected: true, installed: true }, { id: "codex", detected: true, installed: true }], node: { id: "local-pc", connected: true }, gatewayUrl: location.origin }),
        onChange: () => () => {}, aiLoginCancel: async () => {},
        aiPcLogin: () => { r.calls++; return new Promise((z) => { r.resolve = () => z({ ok: true }); }); },
      } } };
    };
    const localDev = (claude) => [{ id: "local-pc", name: "이 컴퓨터", online: true, harnesses: ["claude", "codex"], logins: { claude, codex: false } }];
    const chainView = () => {
      const p = qa(".aiacct-login").find((x) => vis(x) && !x.closest(".cnh-sheet"));
      return { sheet: vis(".cnh-sheet"), chain: p ? p.dataset.chain || null : null, head: p?.querySelector(".aiacct-next")?.textContent || null,
        ahead: !!p?.querySelector(".aiacct-ahead"), held: !!q(".aiacct-login[data-chain]"), modal: modal()?.title ?? null };
    };
    const SERVER_WAIT = { loggedIn: false, url: "https://claude.com/x", needsPaste: true, step: "waiting" };
    const SERVER_DONE = { loggedIn: true, exited: true, exitCode: 0, step: "done" };
    //  PC 로그인을 마치게 한다 — 노드가 그 로그인을 알린 것처럼 기기 줄과 AI 줄의 «내 컴퓨터» 로그인(pc)을 바꾸고 다시 읽힌다.
    //   칸이 마친 뒤 스스로 다시 읽는 때(2.5초)를 지나서 잰다 — 그 읽기가 줄을 «연결됨» 으로 바꿔도 둘째 걸음의 칸이 남아 있어야 한다.
    const pcFinish = async (P) => { srv.devices = localDev(true); srv.claudePc = true; P.r.resolve(); await sleep(500); await focus(700); await sleep(2200); };
    await step("ln1", async () => {
      //  ★ 이 PC 에 Claude 로그인 · 서버는 자료 정리 승인이 필요(세션 로그인을 빌려 쓰는 워크스페이스) → 같은 팝업에서 서버 로그인(2/2) → 끝나면 더 묻지 않는다
      set({ claude: false, codex: false, hl: HL({ needed: true }) }); srv.devices = localDev(false); srv.loginState = SERVER_WAIT; const P = pcLogin(); const m = marks(); const h0 = hstarts().length;
      await mount("normal", { desk: P.desk, userId: "u-ln1" });
      await press(aiCard("Claude").querySelector(".ob-ai-go"), 700); const a = { ...chainView(), pc: P.r.calls, starts: since(m).starts.map((x) => x.harness) };
      await pcFinish(P); const b = { ...chainView(), starts: since(m).starts.map((x) => x.harness) };
      srv.claude = true; srv.hl = HL({ needed: false }); srv.loginState = SERVER_DONE; await sleep(3500); await focus(900);
      const c = { ...chainView(), starts: since(m).starts.map((x) => x.harness), seat: hstarts().length - h0 };
      srv = base(); return { a, b, c };
    });
    await step("ln2", async () => {
      //  ★ 처음 설정 · 서버가 승인은 필요 없다고 해도(실행 계정이 따로 있다) — 처음 설정은 앱을 모으므로 서버 로그인을 같은 팝업에서 잇는다 · 끝내기에 승인 창 없음
      set({ claude: false, codex: false, hl: HL({ needed: false }) }); srv.devices = localDev(false); srv.loginState = SERVER_WAIT; const P = pcLogin(); const m = marks();
      await mount("onboarding", { desk: P.desk, drive: mkDrive(), userId: "u-ln2" });
      await press(aiCard("Claude").querySelector(".ob-ai-go"), 700);
      await pcFinish(P); const b = { ...chainView(), starts: since(m).starts.map((x) => x.harness) };
      srv.claude = true; srv.loginState = SERVER_DONE; await sleep(3500); await focus(900); const c = chainView();
      await press(q(".cnh-w-btn"), 300); const home = { modal: modal()?.title ?? null };
      if (modal()) document.querySelector(".cnh-m-cancel").click(); await sleep(60);
      document.querySelectorAll(".cnh-celeb").forEach((x) => x.remove());   // 축하 창은 문서에 붙는다 — 다음 장면에 남기지 않는다
      srv = base(); return { b, c, home };
    });
    await step("ln3", async () => {
      //  처음 설정이 아니고 서버도 필요 없다고 한다 — 이 PC 로그인으로 끝난다(둘째 걸음 없음 · 서버 로그인 시작 0)
      set({ claude: false, codex: false, hl: HL({ needed: false }) }); srv.devices = localDev(false); const P = pcLogin(); const m = marks();
      await mount("normal", { desk: P.desk, userId: "u-ln3" });
      await press(aiCard("Claude").querySelector(".ob-ai-go"), 700); const a = chainView();
      await pcFinish(P); await sleep(1200); const b = { ...chainView(), starts: since(m).starts.map((x) => x.harness) };
      srv = base(); return { a, b };
    });
    await step("ln4", async () => {
      //  ★ 중앙 컴퓨터의 ChatGPT 로그인 · 서버가 ChatGPT 의 자료 정리 승인이 필요 → 같은 팝업에서 승인(2/2) · 큰 창 없음
      set({ claude: false, codex: false, hl: HL({ needed: false }, { needed: true }) }); srv.loginState = SERVER_WAIT; const m = marks(); const h0 = hstarts().length;
      await mount("normal", { userId: "u-ln4" });
      await press(aiCard("ChatGPT").querySelector(".ob-ai-go"), 600); const a = chainView();
      srv.codex = true; srv.loginState = SERVER_DONE; await sleep(3500); await focus(900);
      const b = { ...chainView(), starts: since(m).starts.map((x) => x.harness), seat: hstarts().slice(h0).map((x) => x.harness) };
      srv = base(); return { a, b };
    });
    await step("ln5", async () => {
      //  중앙 컴퓨터의 Claude 로그인 — 서버의 Claude 로그인이 자료 정리도 맡는다(세션 로그인) · 판정이 늦게 와도(아직 needed) 승인을 잇지 않는다
      set({ claude: false, codex: false, hl: HL({ needed: true }) }); srv.loginState = SERVER_WAIT; const h0 = hstarts().length;
      await mount("normal", { userId: "u-ln5" });
      await press(aiCard("Claude").querySelector(".ob-ai-go"), 600);
      srv.claude = true; srv.loginState = SERVER_DONE; await sleep(3500); await focus(900);
      const r = { ...chainView(), seat: hstarts().length - h0 }; srv = base(); return r;
    });
    await step("ln6", async () => {
      //  ★ 처음 설정 · AI 전에 Claude 계정 길의 앱(지메일)을 골라 두었다(예약) → 이 PC 로그인 뒤 같은 팝업이 서버 로그인을 받는 동안 차례를 시작하지 않는다 →
      //   끝나면 로그인 차례 없이 지메일부터 시작한다(같은 로그인을 큰 창에서 다시 묻지 않는다)
      const D = mkDrive(); set({ claude: false, codex: false, hl: HL({ needed: false }) }); srv.devices = localDev(false); srv.loginState = SERVER_WAIT; const P = pcLogin();
      await mount("onboarding", { desk: P.desk, drive: D, userId: "u-ln6" });
      await press(tile("app:google")); await press(q(".cnh-sel-go"), 300); const ask = modal(); if (ask) await press(ask.go, 300);
      await press(aiCard("Claude").querySelector(".ob-ai-go"), 700);
      await pcFinish(P); const held = { ...chainView(), plan: plan(), started: texts(D).length };
      srv.claude = true; srv.loginState = SERVER_DONE; await sleep(3500); await focus(1200);
      const after = { sheet: vis(".cnh-sheet"), plan: plan().map((x) => x.split(":").slice(0, 2).join(":")), first: texts(D)[0] || null, held: !!q(".aiacct-login[data-chain]") };
      srv = base(); return { ask: ask ? ask.title : null, held, after };
    });
    await step("ln7", async () => {
      //  처음 설정 · 이 PC 로그인 뒤 둘째 걸음(서버 로그인)을 팝업에 둔 채 닫고 [홈으로] — 같은 것을 따로 창으로 다시 묻지 않는다
      set({ claude: false, codex: false, hl: HL({ needed: true }) }); srv.devices = localDev(false); srv.loginState = SERVER_WAIT; const P = pcLogin();
      await mount("onboarding", { desk: P.desk, drive: mkDrive(), userId: "u-ln7" });
      await press(aiCard("Claude").querySelector(".ob-ai-go"), 700);
      await pcFinish(P); const b = chainView();
      await press(q("#cnhAiList .cnh-ai-close"), 200); const closed = chainView();
      document.getElementById("toasts").replaceChildren(); document.querySelectorAll(".cnh-celeb").forEach((x) => x.remove());
      await press(q(".cnh-w-btn"), 300); const home = { modal: modal()?.title ?? null, shown: chainView().chain, toast: toasts(), hash: location.hash, celeb: !!document.querySelector(".cnh-celeb") };
      if (modal()) document.querySelector(".cnh-m-cancel").click(); await sleep(60);
      await press(q(".cnh-w-btn"), 600); const home2 = { modal: modal()?.title ?? null, celeb: !!document.querySelector(".cnh-celeb") };
      if (modal()) document.querySelector(".cnh-m-cancel").click(); await sleep(60);
      document.querySelector(".cnh-celeb .cnh-celeb-go")?.click(); await sleep(900); home2.hash = location.hash;
      document.querySelectorAll(".cnh-celeb").forEach((x) => x.remove());
      srv = base(); return { b: b.chain, closed: { held: closed.held, shown: closed.chain }, home, home2 };
    });
    //  ★ (격리 리뷰 2) 이 화면 · 목록이 PC 로그인을 팝업보다 먼저 본다(앱의 약속은 아직) — 예약한 앱이 그 틈에 로그인 차례로 시작하지 않는다.
    await step("ln6r", async () => {
      const D = mkDrive(); set({ claude: false, codex: false, hl: HL({ needed: false }) }); srv.devices = localDev(false); srv.loginState = SERVER_WAIT; const P = pcLogin();
      await mount("onboarding", { desk: P.desk, drive: D, userId: "u-ln6r" });
      await press(tile("app:google")); await press(q(".cnh-sel-go"), 300); const ask = modal(); if (ask) await press(ask.go, 300);
      await press(aiCard("Claude").querySelector(".ob-ai-go"), 700);
      //  목록 · 허브가 먼저 PC 로그인을 본다(팝업의 앱 약속은 아직)
      srv.devices = localDev(true); srv.claudePc = true; await focus(1500);
      const early = { ...chainView(), plan: plan(), started: texts(D).length, modal: modal()?.title ?? null, loginsInPlan: plan().filter((x) => x.startsWith("login:")) };
      P.r.resolve(); await sleep(1500);
      const late = { ...chainView(), plan: plan(), started: texts(D).length, modal: modal()?.title ?? null };
      srv = base(); return { early, late };
    });
    //  ★ (격리 리뷰 2) 남은 걸음을 «이 컴퓨터» 칸에 두고 «중앙 컴퓨터» 를 보다가 [홈으로] — 그 기기 칸으로 옮겨 팝업을 편다.
    await step("ln7h", async () => {
      set({ claude: false, codex: false, hl: HL({ needed: true }) }); srv.devices = localDev(false); srv.loginState = SERVER_WAIT; const P = pcLogin();
      await mount("onboarding", { desk: P.desk, drive: mkDrive(), userId: "u-ln7h" });
      await press(aiCard("Claude").querySelector(".ob-ai-go"), 700);
      await pcFinish(P); const b = chainView();
      const tabs = qa(".cnh-device").map((x) => x.dataset.deviceId + ":" + x.getAttribute("aria-selected"));
      const cen = q('.cnh-device[data-device-id="@central"]'); if (cen) { await press(cen, 400); }
      const afterTab = { ...chainView(), tabs, held: !!q(".aiacct-login[data-chain]") };
      document.getElementById("toasts").replaceChildren(); document.querySelectorAll(".cnh-celeb").forEach((x) => x.remove());
      await press(q(".cnh-w-btn"), 300); const home = { modal: modal()?.title ?? null, shown: chainView().chain, toast: toasts(), hash: location.hash, celeb: !!document.querySelector(".cnh-celeb") };
      if (modal()) document.querySelector(".cnh-m-cancel").click(); await sleep(60);
      document.querySelectorAll(".cnh-celeb").forEach((x) => x.remove());
      srv = base(); return { b: b.chain, afterTab, home };
    });
    //  ★ (격리 리뷰 2) 이 PC 로그인 칸에서 [중앙 컴퓨터에 로그인] 으로 옮긴 뒤 PC 줄이 «연결됨» 이 돼도 — 버린 칸이 되살아나 서버 로그인을 또 시작하지 않는다.
    await step("ln7c", async () => {
      set({ claude: false, codex: false, hl: HL({ needed: true }) }); srv.devices = localDev(false); srv.loginState = SERVER_WAIT; const P = pcLogin(); const m = marks();
      await mount("onboarding", { desk: P.desk, drive: mkDrive(), userId: "u-ln7c" });
      await press(aiCard("Claude").querySelector(".ob-ai-go"), 700);
      const link = q(".aiacct-code-login"); const had = !!link; if (link) await press(link, 900);
      const snap = () => ({ panels: qa(".aiacct-login").map((x) => ({ chain: x.dataset.chain || null, vis: vis(x), t: x.innerText.slice(0, 60) })), starts: since(m).starts.map((x) => x.harness), tabs: qa(".cnh-device").map((x) => x.dataset.deviceId + ":" + x.getAttribute("aria-selected")) });
      const a = snap();
      srv.devices = localDev(true); srv.claudePc = true; await sleep(9500);
      const b = snap();
      srv = base(); return { had, a, b };
    });
    await step("ln8a", async () => {
      //  (advisor 2026-12-20) 처음 설정 · 중앙 컴퓨터의 ChatGPT 로그인 · 승인은 필요 없다 · 목록이 아직 못 본 채 곧바로 [홈으로] —
      //   칸이 둘째 걸음을 묻는 동안(ask) «한 걸음 남았어요» 라고 거짓으로 말하지 않고, 남은 것이 없으면 그대로 끝낸다.
      set({ claude: false, codex: false, hl: HL({ needed: false }, { needed: false }) }); srv.loginState = SERVER_WAIT;
      await mount("onboarding", { drive: mkDrive(), userId: "u-ln8a" });
      await press(aiCard("ChatGPT").querySelector(".ob-ai-go"), 600);
      document.getElementById("toasts").replaceChildren(); document.querySelectorAll(".cnh-celeb").forEach((x) => x.remove());
      srv.codex = true; await focus(700);   // 이 화면은 «연결됨» 을 봤다 — 기기 목록(8초마다)과 칸의 폴링(서버 로그인 «기다리는 중») 은 아직
      const before = { chain: qa(".aiacct-login").map((x) => x.dataset.chain || null).filter(Boolean), poll: srv.loginState.step };
      await press(q(".cnh-w-btn"), 1500);
      const home = { modal: modal()?.title ?? null, toast: toasts(), celeb: !!document.querySelector(".cnh-celeb"), before };
      if (modal()) document.querySelector(".cnh-m-cancel").click(); await sleep(60);
      document.querySelectorAll(".cnh-celeb").forEach((x) => x.remove());
      srv = base(); return { home };
    });
    await step("ln6x", async () => {
      //  ★ (격리 리뷰 3) 팝업이 서버 로그인(2/2)을 받는 중에 사람이 앱을 골라 [시키기] — 큰 창이 같은 로그인을 또 묻지 않는다.
      //   차례는 예약해 두고 팝업을 편 채 알린다. 팝업이 끝나면 로그인 차례 없이 이어서 시작한다.
      const D = mkDrive(); set({ claude: false, codex: false, hl: HL({ needed: false }) }); srv.devices = localDev(false); srv.loginState = SERVER_WAIT; const P = pcLogin(); const m = marks();
      await mount("onboarding", { desk: P.desk, drive: D, userId: "u-ln6x" });
      await press(aiCard("Claude").querySelector(".ob-ai-go"), 700);
      await pcFinish(P); const held = chainView().chain;
      document.getElementById("toasts").replaceChildren();
      await press(tile("app:google")); await press(q(".cnh-sel-go"), 600);
      const after = { ...chainView(), modal: modal()?.title ?? null, plan: plan(), started: texts(D).length, toast: toasts(), starts: since(m).starts.map((x) => x.harness) };
      if (modal()) document.querySelector(".cnh-m-cancel").click(); await sleep(60);
      srv.claude = true; srv.loginState = SERVER_DONE; await sleep(3500); await focus(1200);
      const fin = { ...chainView(), modal: modal()?.title ?? null, plan: plan(), starts: since(m).starts.map((x) => x.harness) };
      if (modal()) document.querySelector(".cnh-m-cancel").click(); await sleep(60);
      srv = base(); return { held, after, fin };
    });
    await step("ln7f", async () => {
      //  ★ (격리 리뷰 3) 이 PC 로그인이 실패한 칸 — 나중에 PC 줄이 «연결됨» 이 돼도 그 칸이 되살아나 서버 로그인을 시작하지 않는다(다시 시도를 누르지 않았다).
      set({ claude: false, codex: false, hl: HL({ needed: true }) }); srv.devices = localDev(false); srv.loginState = SERVER_WAIT;
      const R = { outs: [] };
      const desk = { computer: {
        state: async () => ({ tools: [{ id: "claude", detected: true, installed: true }, { id: "codex", detected: true, installed: true }], node: { id: "local-pc", connected: true }, gatewayUrl: location.origin }),
        onChange: () => () => {}, aiLoginCancel: async () => {},
        aiPcLogin: () => new Promise((z) => { R.outs.push(z); }),
      } };
      const m = marks();
      await mount("onboarding", { desk, drive: mkDrive(), userId: "u-ln7f" });
      await press(aiCard("Claude").querySelector(".ob-ai-go"), 700);
      const had = R.outs.length;
      R.outs[0]?.({ ok: false, reason: "failed", error: "로그인을 못 했어요" }); await sleep(600);
      srv.devices = localDev(true); srv.claudePc = true; await focus(1500); await sleep(9500);
      const r = { had, chains: qa(".aiacct-login").map((x) => x.dataset.chain || null).filter(Boolean), starts: since(m).starts.map((x) => x.harness) };
      srv = base(); return r;
    });
    await step("ln8b", async () => {
      //  ★ (격리 리뷰 3) LN8A 와 같되 ChatGPT 의 자료 정리 승인이 남았다 — 이 화면이 먼저 «연결됨» 을 봤어도 [홈으로] 가 승인 창을 따로 세우지 않고
      //   팝업이 승인(2/2)을 잇게 한 뒤 그 팝업을 편다.
      set({ claude: false, codex: false, hl: HL({ needed: false }, { needed: true }) }); srv.loginState = SERVER_WAIT;
      await mount("onboarding", { drive: mkDrive(), userId: "u-ln8b" });
      await press(aiCard("ChatGPT").querySelector(".ob-ai-go"), 600);
      document.getElementById("toasts").replaceChildren(); document.querySelectorAll(".cnh-celeb").forEach((x) => x.remove());
      srv.codex = true; await focus(700);
      const before = { chain: qa(".aiacct-login").map((x) => x.dataset.chain || null).filter(Boolean), poll: srv.loginState.step };
      await press(q(".cnh-w-btn"), 1500);
      const home = { modal: modal()?.title ?? null, ...chainView(), toast: toasts(), celeb: !!document.querySelector(".cnh-celeb"), before };
      if (modal()) document.querySelector(".cnh-m-cancel").click(); await sleep(60);
      document.querySelectorAll(".cnh-celeb").forEach((x) => x.remove());
      srv = base(); return home;
    });
    //  (#6324 격리 리뷰 4) 미루기는 «그 차례가 로그인 · 승인을 물을 때» 만 — 고른 것이 바뀌면 다시 미루고 · 같은 것을 다시 누르면 세우고 · [연결] 도 잇는다.
    const LSNAP = () => ({ ...chainView(), modal: modal()?.title ?? null, mtext: (document.querySelector(".ov-back:not(.closing) > .cnh-modal") || {}).innerText || null, plan: plan(), toast: toasts(),
      selGo: (q(".cnh-sel-go") || {}).disabled ?? null, popups: qa(".aiacct-login").filter((x) => vis(x) && !x.closest(".cnh-sheet")).length });
    await step("lnh1", async () => {
      //  팝업이 서버 로그인(2/2)을 받는 중 — 지메일 [시키기] 를 미룬다 → 슬랙을 더 골라 [시키기] — 고른 것이 바뀌었으니 다시 미룬다(큰 창 없음) →
      //   같은 것을 한 번 더 누르면 그대로 세운다(팝업을 버렸을 수 있다).
      const D = mkDrive(); set({ claude: false, codex: false, hl: HL({ needed: false }) }); srv.devices = localDev(false); srv.loginState = SERVER_WAIT; const P = pcLogin();
      await mount("onboarding", { desk: P.desk, drive: D, userId: "u-lnh1" });
      await press(aiCard("Claude").querySelector(".ob-ai-go"), 700);
      await pcFinish(P); const held = chainView().chain;
      document.getElementById("toasts").replaceChildren();
      await press(tile("app:google")); await press(q(".cnh-sel-go"), 600);
      const s1 = LSNAP();
      document.getElementById("toasts").replaceChildren();
      await press(tile("app:slack")); await press(q(".cnh-sel-go"), 600);
      const s2 = LSNAP();
      document.getElementById("toasts").replaceChildren();
      await press(q(".cnh-sel-go"), 600);
      const s3 = LSNAP();
      if (modal()) document.querySelector(".cnh-m-cancel").click(); await sleep(60);
      srv = base(); return { held, s1, s2, s3 };
    });
    await step("lnh2", async () => {
      //  AI 없이 되는 «바로 연결» 앱 — 팝업이 첫 로그인을 받는 중이어도 미루지 않는다(그 차례는 로그인을 묻지 않는다).
      const D = mkDriveP(); set({ claude: false, codex: false, hl: HL({ needed: false }) }); srv.apps = baseL().apps; srv.devices = localDev(false); srv.loginState = SERVER_WAIT; const P = pcLogin();
      await mount("onboarding", { desk: P.desk, drive: D, userId: "u-lnh2" });
      await press(aiCard("Claude").querySelector(".ob-ai-go"), 700);
      document.getElementById("toasts").replaceChildren();
      const busy = qa(".aiacct-login").length;
      await press(tile("app:linear"), 200); await press(q(".cnh-sel-go"), 800);
      const s1 = { ...LSNAP(), busy };
      if (modal()) { document.querySelector(".cnh-m-go").click(); await sleep(1200); }
      const s2 = { pages: D.page.length };
      if (modal()) document.querySelector(".cnh-m-cancel").click(); await sleep(60);
      srv = base(); return { s1, s2 };
    });
    await step("lnh3", async () => {
      //  ChatGPT 가 이미 로그인돼 있고 Claude 팝업이 로그인을 받는 중 — 지메일 차례가 Claude 로그인을 묻는다 → 미룬다. 다시 누르면 세운다.
      const D = mkDrive(); set({ claude: false, codex: true, hl: HL({ needed: false }) }); srv.devices = localDev(false); srv.loginState = SERVER_WAIT; const P = pcLogin();
      await mount("onboarding", { desk: P.desk, drive: D, userId: "u-lnh3" });
      await press(aiCard("Claude").querySelector(".ob-ai-go"), 700);
      document.getElementById("toasts").replaceChildren();
      await press(tile("app:google")); await press(q(".cnh-sel-go"), 800);
      const s1 = LSNAP();
      await press(q(".cnh-sel-go"), 800);
      const s2 = LSNAP();
      if (modal()) document.querySelector(".cnh-m-cancel").click(); await sleep(60);
      srv = base(); return { s1, s2 };
    });
    await step("ln8", async () => {
      //  ★ (격리 리뷰 2026-12-20) 목록이 칸보다 먼저 로그인을 본다 — 서버에 ChatGPT 자격이 생겼고 목록이 다시 읽었는데 칸의 폴링은 아직 «기다리는 중».
      //   종전엔 목록이 칸을 걷어 둘째 걸음(승인)을 잃고 [홈으로] 에서 승인 창이 따로 섰다.
      set({ claude: false, codex: false, hl: HL({ needed: false }, { needed: true }) }); srv.loginState = SERVER_WAIT; const h0 = hstarts().length;
      await mount("onboarding", { drive: mkDrive(), userId: "u-ln8" });
      await press(aiCard("ChatGPT").querySelector(".ob-ai-go"), 600);
      srv.codex = true; await sleep(9000);   // 기기 목록은 8초마다 다시 읽는다 — 칸의 폴링(서버 로그인 상태)은 그대로 «기다리는 중»
      const b = { ...chainView(), seat: hstarts().slice(h0).map((x) => x.harness), poll: srv.loginState.step };
      document.getElementById("toasts").replaceChildren();
      await press(q(".cnh-w-btn"), 300); const home = { modal: modal()?.title ?? null, shown: chainView().chain };
      if (modal()) document.querySelector(".cnh-m-cancel").click(); await sleep(60);
      srv = base(); return { b, home };
    });
    await step("ln9", async () => {
      //  ★ 세션 로그인을 빌려 쓰지 않는 워크스페이스(session_login_allowed false) · 처음 설정 · 이 PC 에 Claude 로그인 →
      //   서버 로그인(2/3) → 승인(3/3) 을 같은 팝업에서 잇는다. 시작할 때 «세 번» 을 알린다.
      set({ claude: false, codex: false, hl: { ...HL({ needed: true }), session_login_allowed: false } }); srv.devices = localDev(false); srv.loginState = SERVER_WAIT; const P = pcLogin(); const h0 = hstarts().length;
      await mount("onboarding", { desk: P.desk, drive: mkDrive(), userId: "u-ln9" });
      await press(aiCard("Claude").querySelector(".ob-ai-go"), 700);
      const p0 = qa(".aiacct-login").find((x) => vis(x) && !x.closest(".cnh-sheet")); const a = { ahead: p0?.querySelector(".aiacct-ahead")?.textContent || null };
      await pcFinish(P); const b = chainView();
      srv.claude = true; srv.loginState = SERVER_DONE; await sleep(3500); await focus(900);
      const c = { ...chainView(), seat: hstarts().slice(h0).map((x) => x.harness) };
      srv = base(); return { a, b, c };
    });
  }

  /* ── 연결 도우미의 창이 뜨고 · 닫히고 · 다시 이어지는 때(#5999 · 2026-12-15) ── */
  {
    //  셸이 주는 새 다리(도우미 · 떠 있나 · 알림 · 전하지 못한 [완료])의 가짜. live — 살아 있는 내 도우미 · aliveBy — 세션마다 떠 있나(없으면 모름).
    const mkDriveX = (mode) => {
      const D = mkDrive(mode); D.live = null; D.aliveBy = {}; D.watchers = []; D.takers = []; D.helperCalls = 0;
      D.api.alive = (sid) => (sid in D.aliveBy ? D.aliveBy[sid] : null);
      D.api.helper = () => { D.helperCalls++; return D.live; };
      D.api.watch = (fn) => { D.watchers.push(fn); return () => { D.watchers = D.watchers.filter((x) => x !== fn); }; };
      D.api.unheard = (take) => { D.takers.push(take); return () => { D.takers = D.takers.filter((x) => x !== take); }; };
      D.tell = () => { for (const fn of D.watchers.slice()) fn(); };                                   // 넘김이 뜨거나 걷혔다
      D.pressed = (sid, done) => D.takers.slice().map((take) => take(sid, { done: done !== false }));   // 사람이 누른 답을 전하지 못했다
      return D;
    };
    const QT = HUB.TALK_QUIET_MS || 30000, LOOK = HUB.HELPER_LOOK_MS || 3000;
    const said = (text) => { const now = new Date().toISOString(); return [
      { type: "assistant", timestamp: now, message: { role: "assistant", content: [{ type: "text", text }] } },
      { type: "system", subtype: "turn_duration", timestamp: now },
    ].map((x) => JSON.stringify(x)).join("\n"); };
    //  차례 없는 연결을 연다 — 목록에 없는 앱 이름을 찾아 [AI에게 부탁하기](말 = 그 이름의 연결).
    const talkGo = async (D, uid, o) => {
      await mount("normal", Object.assign({ drive: D, userId: uid }, o || {}));
      const f = q(".cnh-find-in"); f.value = "지라"; f.dispatchEvent(new Event("input", { bubbles: true })); await sleep(30);
      await press(q(".cnh-help"), 300);
    };
    const rs = () => ({ sheet: vis(".cnh-sheet"), rest: !!q(".cnh-sheet") && q(".cnh-sheet").dataset.rest === "true", go: vis(".cnh-rest-go"), x: vis(".cnh-rest-x"),
      term: q(".cnh-term .stub-term") ? q(".cnh-term .stub-term").dataset.sid : null, web: !!q(".cnh-web .stub-web") });
    //  화면이 닫아 쉬는 중이 된 차례 없는 연결(RC 의 바탕) — 도우미가 쉬는 채로 30초가 지났다.
    const restGo = async (D, uid, text) => {
      srv = base(); if (text) srv.transcript = said(text);
      D.busy = false; await talkGo(D, uid); await sleep(QT + 1500);
    };

    await step("helperNoticeFirst", async () => {
      const D = mkDriveX(); srv = base();
      await mount("normal", { drive: D, userId: "u-notice-cache" });
      D.api.helper = (sid) => ({ sessionId: sid === "box-2" ? "box-2" : "box-1", busy: true, handoff: true });
      await mount("normal", { drive: D, userId: "u-notice-cache", noticeSid: "box-2" });
      const r = { ...rs(), browser: D.browser.slice(), starts: D.start.length };
      srv = base(); return r;
    });
    await step("helperNotice", async () => {
      const D = mkDriveX(); srv = base();
      const opts = { drive: D, userId: "u-helper-notice" };
      await mount("normal", opts);
      await pickGo(["slack", "notion"]); await press(q(".cnh-mini"), 100);
      const sid = D.session[0];
      D.live = { sessionId: sid, busy: false, handoff: true };
      const snap = () => ({ sheet: vis(".cnh-sheet"), qbar: vis(".cnh-qbar"), browser: D.browser.at(-1), starts: D.start.length });
      cur.revealHelper("old-helper"); await sleep(100);
      const stale = snap();
      cur.revealHelper(sid); await sleep(100);
      const same = snap();
      await press(q(".cnh-mini"), 100);
      D.tell(); await sleep(200);
      const collapsed = snap();
      await mount("normal", { ...opts, keepRun: true });
      const back = snap();
      cur.revealHelper(sid); await sleep(100);
      const returned = snap();
      const B = mkDriveX(); B.live = { sessionId: "box-9", busy: false, handoff: true };
      await mount("normal", { drive: B, userId: "u-helper-shut" });
      B.handoff(true); await press(q(".cnh-mini"), 100);
      cur.revealHelper("box-9"); await sleep(100);
      const reopened = { ...rs(), starts: B.start.length };
      srv = base(); return { sid, stale, same, collapsed, back, returned, reopened };
    });
    await step("ra1", async () => {
      const D = mkDriveX(); D.live = { sessionId: "box-9", busy: true, handoff: false }; srv = base();
      await mount("normal", { drive: D, userId: "u-ra1" }); await sleep(300);
      const r = { ...rs(), starts: D.start.length, session: D.session.slice(), browser: D.browser.slice(), steps: qa(".cnh-step").length, qbar: vis(".cnh-qbar"), asked: D.helperCalls > 0 };
      srv = base(); return r;
    });
    await step("ra2", async () => {
      //  화면을 열 때 이미 넘김 상태다(도우미는 쉬는 중 — AI 가 기다리다 턴을 끝냈다).
      const D = mkDriveX(); D.live = { sessionId: "box-9", busy: false, handoff: true }; srv = base();
      await mount("normal", { drive: D, userId: "u-ra2" }); await sleep(300);
      const atOpen = { ...rs(), starts: D.start.length };
      //  화면이 열려 있는 동안 넘김이 뜬다 — 셸이 알리면 살핌 간격을 기다리지 않고 선다.
      const D2 = mkDriveX(); D2.live = { sessionId: "box-8", busy: false, handoff: false };
      await mount("normal", { drive: D2, userId: "u-ra2b" }); await sleep(LOOK * 2 + 500);
      const before = rs();
      D2.live = { sessionId: "box-8", busy: false, handoff: true }; D2.tell(); await sleep(200);
      const after = { ...rs(), starts: D2.start.length, watchers: D2.watchers.length };
      srv = base(); return { atOpen, before, after };
    });
    await step("ra3", async () => {
      const wait = LOOK * 2 + 500;
      const one = async (live, mode, o) => { const D = mkDriveX(); D.live = live; srv = base(); await mount(mode || "normal", Object.assign({ drive: D }, o || {})); await sleep(wait); return { sheet: vis(".cnh-sheet"), starts: D.start.length, session: D.session.length, asked: D.helperCalls > 0 }; };
      const none = await one(null, null, { userId: "u-ra3a" });
      const idle = await one({ sessionId: "box-9", busy: false, handoff: false }, null, { userId: "u-ra3b" });
      const unknown = await one({ sessionId: "box-9", busy: null, handoff: false }, null, { userId: "u-ra3c" });
      const onboarding = await one({ sessionId: "box-9", busy: true, handoff: true }, "onboarding", {});
      //  화면이 닫은 세션 — 차례가 끝나 닫은 box-1 이 (목록이 늦어) 아직 일하는 것처럼 보여도 세우지 않는다. (대조) 다른 세션이 일하면 선다.
      const D = mkDriveX(); srv = base(); await mount("normal", { drive: D, userId: "u-ra3d" });
      await pickGo(["slack"]); linked("slack"); await look();
      const closedCalls = closes().length;
      await press(q(".cnh-plan-fin"), 150);
      D.live = { sessionId: "box-1", busy: true, handoff: false }; await sleep(wait);
      const closed = { calls: closedCalls, sheet: vis(".cnh-sheet"), session: D.session.length };
      D.live = { sessionId: "box-7", busy: true, handoff: false }; await sleep(wait);
      const other = { ...rs(), starts: D.start.length };
      //  이미 다른 연결 창이 열려 있다(차례 없는 연결 box-1) — 다른 도우미가 일해도 그 창을 바꾸지 않는다.
      const D2 = mkDriveX(); D2.busy = true; srv = base(); await talkGo(D2, "u-ra3e");
      D2.live = { sessionId: "box-9", busy: true, handoff: true }; D2.tell(); await sleep(wait);
      const openNow = { ...rs(), session: D2.session.slice() };
      //  차례가 살아 있다 — 접힌 띠가 먼저다(창을 세우지 않는다).
      const D3 = mkDriveX(); srv = base(); await mount("normal", { drive: D3, userId: "u-ra3f" });
      await pickGo(["slack", "notion"]); await press(q(".cnh-mini"), 100);
      D3.live = { sessionId: "box-9", busy: true, handoff: true }; D3.tell(); await sleep(wait);
      const planLive = { sheet: vis(".cnh-sheet"), qbar: vis(".cnh-qbar"), session: D3.session.slice() };
      //  다리에 새 함수가 없다(옛 셸) — 세션 목록이 «일하는 중» 이라 해도 세울 도우미를 알 길이 없다.
      const D4 = mkDrive(); D4.busy = true; D4.exists = true; srv = base(); await mount("normal", { drive: D4, userId: "u-ra3g" }); await sleep(wait);
      const oldShell = { sheet: vis(".cnh-sheet"), session: D4.session.length, starts: D4.start.length };
      //  웹(다리 없음).
      srv = base(); await mount("normal", { userId: "u-ra3h" }); await sleep(wait);
      const web = { sheet: vis(".cnh-sheet") };
      srv = base(); return { none, idle, unknown, onboarding, closed, other, openNow, planLive, oldShell, web };
    });
    await step("ra4", async () => {
      const D = mkDriveX(); D.busy = true; D.live = { sessionId: "box-9", busy: true, handoff: true }; srv = base();
      await mount("normal", { drive: D, userId: "u-ra4" }); await sleep(300);
      D.handoff(true); await sleep(40);   // 그 세션의 브라우저도 넘김 상태다
      const first = rs();
      //  사람이 닫는다 — 화면이 열려 있는 동안 같은 넘김 · 일하는 중으로는 다시 서지 않는다.
      await press(q(".cnh-mini"), 200);
      D.tell(); await sleep(LOOK * 3 + 500);
      const shut = { ...rs(), calls: closes().length, sessions: D.session.length };
      //  화면을 새로 세웠다(다른 화면에 갔다 옴) — 넘김이 떠 있으면 다시 선다(사람이 눌러야 할 것이 있다).
      await mount("normal", { drive: D, keepRun: true, userId: "u-ra4" }); await sleep(300);
      const fresh = { ...rs(), starts: D.start.length };
      //  다시 닫고, 넘김이 걷혔다(일하는 중만) — 새로 세워도 서지 않는다.
      D.handoff(true); await sleep(40);
      await press(q(".cnh-mini"), 200);
      D.live = { sessionId: "box-9", busy: true, handoff: false };
      await mount("normal", { drive: D, keepRun: true, userId: "u-ra4" }); await sleep(LOOK * 2 + 500);
      const busyOnly = rs();
      //  그 화면이 열려 있는 동안 새 넘김이 떴다 — 선다.
      D.live = { sessionId: "box-9", busy: false, handoff: true }; D.tell(); await sleep(200);
      const newHand = { ...rs(), starts: D.start.length, calls: closes().length };
      srv = base(); return { first, shut, fresh, busyOnly, newHand };
    });

    await step("rb1", async () => {
      const D = mkDriveX(); D.busy = false; srv = base(); await talkGo(D, "u-rb1");
      const open = { ...rs(), calls: closes().length, starts: D.start.map((x) => x.text), qt: HUB.TALK_QUIET_MS };
      await sleep(QT - 2000); const before = closes().length;
      await sleep(3500); const after = closes();
      await sleep(QT * 2); const later = closes().length;
      srv = base(); return { open, before, after, later };
    });
    await step("rb2", async () => {
      //  넘김 → [완료](넘김이 걷힘) → 화면이 8초 뒤 도우미를 깨운다. 그 틈에도, 걷힌 뒤 30초 전에도 닫지 않는다.
      const D = mkDriveX(); D.busy = false; srv = base(); await talkGo(D, "u-rb2");
      await sleep(1000); D.handoff(true); await sleep(QT + 10000);
      const during = closes().length;
      D.handoff(false); await sleep(9000);
      const wakeGap = closes().length;
      D.busy = true; await sleep(QT * 2);          // 깨어난 도우미가 일한다
      const working = closes().length;
      D.busy = false; await sleep(QT - LOOK - 2000);   // 쉬기 시작 — 그때부터 다시 잰다(살핌 한 번의 늦음까지 쳐서 아직 30초 전)
      const idleEarly = closes().length;
      await sleep(LOOK + 6000);
      const idleLate = closes().length;
      //  넘김이 걷힌 뒤 도우미가 다시 일하지 않았다면 — 걷힌 때부터 30초다(그 전엔 0, 지나면 1).
      const D1 = mkDriveX(); D1.busy = false; srv = base(); await talkGo(D1, "u-rb2d");
      await sleep(1000); D1.handoff(true); await sleep(QT + 5000); D1.handoff(false);
      await sleep(QT - 2000); const gapEarly = closes().length;
      await sleep(3500); const gapLate = closes().length;
      //  물음이 걸려 있다.
      const D2 = mkDriveX(); D2.busy = false; srv = base();
      srv.asks = [{ id: "a7", kind: "choice", kind_label: "고르기", title: "어느 계정?", session_id: "box-1", status: "open", created_at: "2026-12-15T00:00:00Z", resolved_at: null, result: null,
        payload: { question: "어느 계정으로 할까요?", options: [{ id: "a", label: "회사" }], allow_other: false } }];
      await talkGo(D2, "u-rb2b"); await sleep(QT + 10000);
      const asking = { dock: vis(".cnh-ask"), calls: closes().length };
      //  일하는지 모른다(세션 목록에 아직 없다).
      const D3 = mkDriveX(); srv = base(); await talkGo(D3, "u-rb2c"); await sleep(QT + 10000);
      const unknown = closes().length;
      srv = base(); return { during, wakeGap, working, idleEarly, idleLate, gapEarly, gapLate, asking, unknown };
    });
    await step("rb3", async () => {
      const D = mkDriveX(); D.busy = false; srv = base();
      srv.closeAns = (n) => (n < 2 ? { closed: false, session_id: "box-1", why: "working", retry: true } : { closed: true, session_id: "box-1" });
      await talkGo(D, "u-rb3"); await sleep(QT + 1500);
      const a = { calls: closes().length, ...rs() };
      await sleep(RETRY + 1500);
      const b = { calls: closes().length, ...rs() };
      await sleep(RETRY * 3);
      const c = closes().length;
      srv = base(); return { a, b, c };
    });
    await step("rb4", async () => {
      //  쉬는 중 — 바로 부른다.
      const D = mkDriveX(); D.busy = false; srv = base(); await talkGo(D, "u-rb4a"); await sleep(2000);
      await press(q(".cnh-mini"), 200);
      const idle = { calls: closes(), sheet: vis(".cnh-sheet") };
      //  일하는 중 — 부르지 않는다(도우미는 계속 일한다).
      const D2 = mkDriveX(); D2.busy = true; srv = base(); await talkGo(D2, "u-rb4b"); await sleep(2000);
      await press(q(".cnh-mini"), 200); await sleep(QT + 5000);
      const busy = { calls: closes().length, sheet: vis(".cnh-sheet") };
      //  그 도우미가 사람을 필요로 한다(새 넘김) — 창이 다시 서고, 같은 연결이다: 그 뒤 멈추면 이어 하기가 처음 맡긴 말을 안다.
      D2.live = { sessionId: "box-1", busy: false, handoff: true }; D2.tell(); await sleep(200);
      const again = { ...rs(), starts: D2.start.length };
      D2.aliveBy["box-1"] = false; await sleep(LOOK + 500);
      D2.sid = "box-2"; await press(q(".cnh-rest-go"), 400);
      again.resumed = D2.start.map((x) => x.text); again.sids = D2.sids.slice(); again.termAfter = rs().term;
      //  넘김 중 — 부르지 않는다.
      const D3 = mkDriveX(); D3.busy = false; srv = base(); await talkGo(D3, "u-rb4c"); await sleep(1000);
      D3.handoff(true); await sleep(200); await press(q(".cnh-mini"), 200); await sleep(2000);
      const hand = closes().length;
      //  방금 [완료] 를 눌렀다(넘김이 걷힌 지 1초) — 화면이 곧 도우미를 깨운다. 부르지 않는다.
      const D4 = mkDriveX(); D4.busy = false; srv = base(); await talkGo(D4, "u-rb4d"); await sleep(1000);
      D4.handoff(true); await sleep(500); D4.handoff(false); await sleep(1000); await press(q(".cnh-mini"), 200); await sleep(2000);
      const justDone = closes().length;
      //  바깥(가림막)을 눌러도 닫기 단추와 같다.
      const D5 = mkDriveX(); D5.busy = false; srv = base(); await talkGo(D5, "u-rb4e"); await sleep(2000);
      await press(q(".cnh-sheet-scrim"), 200);
      const scrim = { calls: closes(), sheet: vis(".cnh-sheet") };
      srv = base(); return { idle, busy, again, hand, justDone, scrim };
    });
    await step("rb5", async () => {
      const D = mkDriveX(); D.busy = false; D.aliveBy["box-1"] = true; srv = base(); await mount("normal", { drive: D, userId: "u-rb5" });
      await pickGo(["slack", "notion"]); await sleep(QT * 2);
      const r = { calls: closes().length, ...rs(), name: q(".cnh-sh-name")?.textContent ?? null };
      //  이어받은 도우미(이 화면이 맡기지 않았다) — 쉬어도 30초 규칙으로 닫지 않고, 창을 닫아도 닫아 달라고 부르지 않는다(남의 차례의 칸 사이일 수 있다).
      const D2 = mkDriveX(); D2.busy = true; D2.live = { sessionId: "box-9", busy: true, handoff: false }; srv = base();
      await mount("normal", { drive: D2, userId: "u-rb5b" }); await sleep(300);
      const stood = rs();
      D2.busy = false; D2.live = { sessionId: "box-9", busy: false, handoff: false }; await sleep(QT * 2);
      const quiet = { calls: closes().length, ...rs() };
      await press(q(".cnh-mini"), 300);
      r.adopted = { stood, quiet, shut: closes().length, sheet: vis(".cnh-sheet") };
      srv = base(); return r;
    });

    await step("rc1", async () => {
      const D = mkDriveX(); await restGo(D, "u-rc1", "지라 계정에 로그인해 주세요.");
      const r = { ...rs(), calls: closes(), s: D.sDestroy, b: D.bDestroy, note: vis(".cnh-note") ? q(".cnh-note-t").textContent : null, toast: toasts(),
        what: vis(".cnh-rest-what"), trouble: vis(".cnh-trouble"), text: q(".cnh-sheet").innerText };
      srv = base(); return r;
    });
    await step("rc2", async () => {
      //  방금 맡긴 세션 — 목록이 «멈춤» 이라 해도(아직 떠 있다고 오르기 전) 믿지 않는다.
      const D = mkDriveX(); D.busy = true; srv = base(); await talkGo(D, "u-rc2");
      D.aliveBy["box-1"] = false; await sleep(LOOK * 2 + 500);
      const early = rs();
      //  떠 있는 것을 본 뒤의 «멈춤» 은 믿는다(서버 정비가 닫았다 · 게이트웨이가 다시 떴다).
      D.aliveBy["box-1"] = true; await sleep(LOOK + 500);
      D.handoff(true); await sleep(100);   // 사람이 로그인하던 중이었다
      D.aliveBy["box-1"] = false; await sleep(LOOK + 500);
      const stopped = { ...rs(), s: D.sDestroy, b: D.bDestroy, calls: closes().length, toast: toasts() };
      //  떠 있는 것을 못 봤어도 맡긴 지 한참이면 믿는다.
      const D2 = mkDriveX(); D2.busy = true; srv = base(); await talkGo(D2, "u-rc2b");
      D2.aliveBy["box-1"] = false; await sleep(70000);
      const late = { ...rs(), b: D2.bDestroy };
      srv = base(); return { early, stopped, late };
    });
    await step("rc10", async () => {
      const D = mkDriveX(); D.busy = true; srv = base(); await talkGo(D, "u-rc10");
      D.exists = true; D.aliveBy["box-1"] = true; await sleep(LOOK + 500);
      const miss = () => { delete D.aliveBy["box-1"]; D.exists = false; };
      miss(); await sleep(50000); const brief = rs();
      D.exists = true; D.aliveBy["box-1"] = true; await sleep(LOOK + 500);   // 돌아왔다
      miss(); await sleep(50000); const again = rs();                        // 새로 센 50초 — 합치면 100초지만 이어진 것이 아니다
      await sleep(15000 + LOOK);
      const r = { brief, again, gone: rs(), b: D.bDestroy, calls: closes().length, toast: toasts() };
      srv = base(); return r;
    });
    await step("rc12", async () => {
      const PROMPT = "라이블리 liv-connect 스킬로 구글을 ChatGPT 로 연결해 줘.";
      const D = mkDriveX(); D.live = { sessionId: "box-9", busy: false, handoff: true, closed: true, prompt: PROMPT }; D.aliveBy["box-9"] = false; srv = base();
      await mount("normal", { drive: D, userId: "u-rc12" }); await sleep(300);
      const atOpen = { ...rs(), starts: D.start.length, session: D.session.length, calls: closes().length };
      D.sid = "box-10"; const took = D.pressed("box-9", true); await sleep(500);
      const done = { ...rs(), starts: D.start.map((x) => x.text), sids: D.sids.slice() };
      const D2 = mkDriveX(); D2.live = { sessionId: "box-8", busy: false, handoff: true, closed: true }; D2.aliveBy["box-8"] = false; srv = base();
      await mount("normal", { drive: D2, userId: "u-rc12b" }); await sleep(300);
      await press(q(".cnh-rest-x"), 200); await sleep(LOOK * 2 + 500);
      const quit = { ...rs(), starts: D2.start.length };
      const D3 = mkDriveX(); D3.live = { sessionId: "box-7", busy: false, handoff: true, closed: true }; D3.aliveBy["box-7"] = false; srv = base();
      await mount("normal", { drive: D3, userId: "u-rc12c" }); await sleep(300);
      D3.sid = "box-11"; await press(q(".cnh-rest-go"), 500);
      const r = { PROMPT, atOpen, took, done, quit, blind: D3.start.map((x) => x.text) };
      srv = base(); return r;
    });
    await step("rc11", async () => {
      const D = mkDriveX(); await restGo(D, "u-rc11", "어느 메일함을 붙일까요?");
      const head = q(".cnh-now-h")?.textContent ?? null;
      D.sid = "box-2"; q(".cnh-rest-go").click(); await sleep(500);
      const r = { head, starts: D.start.map((x) => x.text) };
      srv = base(); return r;
    });
    await step("rc3", async () => {
      const D = mkDriveX(); await restGo(D, "u-rc3");
      const before = { ...rs(), starts: D.start.length };
      D.sid = "box-2"; D.delay = 200;
      const b = q(".cnh-rest-go"); if (!b) throw new Error("[이어서 하기] 가 없다");
      b.click(); b.click(); await sleep(60);
      const going = { disabled: !!q(".cnh-rest-go") && q(".cnh-rest-go").disabled, starts: D.start.length };
      q(".cnh-rest-go")?.click(); await sleep(500);
      const r = { before, going, after: rs(), starts: D.start.map((x) => x.text), sids: D.sids.slice(), browser: D.browser.slice(), session: D.session.slice(), toast: toasts() };
      srv = base(); return r;
    });
    await step("rc4", async () => {
      //  쉬는 중 — 사람이 [완료] 를 눌렀고, 셸은 그 말을 닫힌 세션에 전하지 못했다.
      const D = mkDriveX(); await restGo(D, "u-rc4");
      D.sid = "box-2"; D.delay = 200;
      const took = [D.pressed("box-1", true), D.pressed("box-1", true)]; await sleep(60);
      const mid = D.start.length;
      await sleep(500);
      const done = { ...rs(), starts: D.start.map((x) => x.text), sids: D.sids.slice(), toast: toasts() };
      const lateOld = D.pressed("box-1", true); const other = D.pressed("box-zzz", true); await sleep(400);
      const late = { lateOld, other, starts: D.start.length };
      //  멈춘 줄 모르던 도우미(세션 목록은 아직 일하는 중이라 한다) — 전하지 못했다는 알림이 곧 멈췄다는 뜻이다.
      const D2 = mkDriveX(); D2.busy = true; srv = base(); await talkGo(D2, "u-rc4b"); await sleep(2000);
      D2.sid = "box-3";
      const took2 = D2.pressed("box-1", true); await sleep(400);
      const unaware = { took: took2, ...rs(), starts: D2.start.length, sids: D2.sids.slice() };
      //  [못 해요] — 받되(알림 없음) 다시 맡기지 않는다.
      const D3 = mkDriveX(); await restGo(D3, "u-rc4c");
      const took3 = D3.pressed("box-1", false); await sleep(400);
      const declined = { took: took3, ...rs(), starts: D3.start.length };
      srv = base(); return { took, mid, done, late, unaware, declined };
    });
    await step("rc5", async () => {
      const D = mkDriveX(); await restGo(D, "u-rc5", "구글 로그인 화면을 열어 두었어요.");
      const before = { ...rs(), note: vis(".cnh-note") ? q(".cnh-note-t").textContent : null };
      srv.transcript = null;   // 닫힌 도우미의 대화 기록은 더 못 읽는다
      D.exists = true;
      await mount("normal", { drive: D, keepRun: true, userId: "u-rc5" }); await sleep(400);
      const back = { ...rs(), note: vis(".cnh-note") ? q(".cnh-note-t").textContent : null, starts: D.start.length, session: D.session.length, browser: D.browser.slice(), calls: closes().length, toast: toasts() };
      //  서버가 닫았고 세션이 목록에서 사라졌다 — 끝나지 않은 연결은 걷지 않고 쉬는 중으로 남긴다.
      const D2 = mkDriveX(); D2.busy = true; srv = base(); await talkGo(D2, "u-rc5b"); await sleep(65000);
      D2.exists = false;
      await mount("normal", { drive: D2, keepRun: true, userId: "u-rc5b" }); await sleep(400);
      const vanished = { ...rs(), starts: D2.start.length, session: D2.session.length };
      srv = base(); return { before, back, vanished };
    });
    await step("rc6", async () => {
      const D = mkDriveX(); await restGo(D, "u-rc6");
      const n0 = closes().length;
      await press(q(".cnh-rest-x"), 200);
      const shut = { sheet: vis(".cnh-sheet"), calls: closes().length - n0, b: D.bDestroy };
      D.exists = true;
      await mount("normal", { drive: D, keepRun: true, userId: "u-rc6" }); await sleep(LOOK + 500);
      const back = { ...rs(), starts: D.start.length };
      const took = D.pressed("box-1", true); await sleep(300);
      srv = base(); return { shut, back, took, starts: D.start.length };
    });
    await step("rc7", async () => {
      const D = mkDriveX(); await restGo(D, "u-rc7");
      D.mode = "noai"; await press(q(".cnh-rest-go"), 300);
      const noAi = { ...rs(), starts: D.start.length, toast: toasts(), want: HUB.HUB_COPY.needAi, enabled: !!q(".cnh-rest-go") && !q(".cnh-rest-go").disabled };
      D.mode = "throw"; await press(q(".cnh-rest-go"), 300);
      const failed = { ...rs(), starts: D.start.length, err: vis(".cnh-rest-err") ? q(".cnh-rest-err").textContent : null, enabled: !!q(".cnh-rest-go") && !q(".cnh-rest-go").disabled };
      D.mode = "ok"; D.sid = "box-2"; await press(q(".cnh-rest-go"), 400);
      const again = { ...rs(), starts: D.start.length, err: vis(".cnh-rest-err") };
      srv = base(); return { noAi, failed, again };
    });
    await step("rc8", async () => {
      const D = mkDriveX(); D.busy = true; D.aliveBy["box-1"] = true; srv = base(); await mount("normal", { drive: D, userId: "u-rc8" });
      await pickGo(["slack", "notion"]); await sleep(LOOK + 500);
      const running = rs();
      D.handoff(true); await sleep(100);
      D.aliveBy["box-1"] = false; await sleep(LOOK + 500);
      const stopped = { ...rs(), b: D.bDestroy, plan: qa(".cnh-plan-i").map((i) => i.dataset.key + ":" + i.dataset.state), name: q(".cnh-sh-name")?.textContent ?? null, tile: tile("app:slack")?.querySelector(".cnh-tile-s")?.textContent ?? null, want: HUB.HUB_COPY.restShort };
      await press(q(".cnh-rest-x"), 200);
      const mini = { sheet: vis(".cnh-sheet"), qbar: vis(".cnh-qbar"), rest: q(".cnh-qbar")?.dataset.rest ?? null };
      await press(q(".cnh-qbar"), 200);
      const reopened = rs();
      D.sid = "box-2"; D.aliveBy["box-2"] = true;
      await press(q(".cnh-rest-go"), 500);
      const r = { running, stopped, mini, reopened, after: rs(), starts: D.start.map((x) => x.text), sids: D.sids.slice(), plan: qa(".cnh-plan-i").map((i) => i.dataset.key + ":" + i.dataset.state) };
      srv = base(); return r;
    });
    await step("rc9", async () => {
      //  이 화면이 맡긴 적 없는 도우미(이어받았다) — 기억한 말이 없다.
      const D = mkDriveX(); D.live = { sessionId: "box-9", busy: true, handoff: false }; srv = base();
      await mount("normal", { drive: D, userId: "u-rc9" }); await sleep(300);
      D.aliveBy["box-9"] = false; D.live = null; await sleep(LOOK + 500);
      const adopted = { ...rs(), what: vis(".cnh-rest-what") };
      D.sid = "box-10"; await press(q(".cnh-rest-go"), 400);
      const resumed = { ...rs(), starts: D.start.map((x) => x.text), sids: D.sids.slice() };
      //  옛 셸(새 함수 없음) — 화면이 닫은 뒤의 쉬는 중과 이어 하기는 다리의 새 함수 없이도 된다.
      const D2 = mkDrive(); D2.busy = false; srv = base(); await talkGo(D2, "u-rc9b"); await sleep(QT + 1500);
      const old = { ...rs(), calls: closes().length };
      D2.sid = "box-2"; await press(q(".cnh-rest-go"), 400);
      const oldResumed = { ...rs(), starts: D2.start.length, sids: D2.sids.slice() };
      srv = base(); return { adopted, resumed, old, oldResumed };
    });

    /* ── (#6518) 페이지가 새로 실린 뒤(앱 업데이트 재시작 · 새로고침) — 하던 가져오기가 이어진다 ──
     *  새 페이지 = 새 모듈 판(메모리가 빈 차례) + 같은 저장소(localStorage). 앞 판은 «갑자기 내려간» 것으로 친다 — 화면을 내리는 길(destroy)이 적는 값에
     *  기대지 않게, 내리기 전의 저장소 값을 쥐었다가 내린 뒤 그대로 되돌린다(앱이 꺼질 때 화면 내리기가 돌지 않을 수 있다).
     *  ⚠ RS0 은 맨 앞이어야 한다 — 새 판을 만든 뒤에는 그 판들도 pagehide 를 들어 저마다의 차례를 적는다(시험 페이지에만 있는 일). */
    const RUN_KEY = "lively_v2_import_run";
    const kill = () => {
      const v = localStorage.getItem(RUN_KEY);
      if (cur) { try { cur.destroy(); } catch (_) { /* 앞 판 */ } cur = null; }
      if (host) { host.remove(); host = null; }
      if (v === null) localStorage.removeItem(RUN_KEY); else localStorage.setItem(RUN_KEY, v);
      return v;
    };
    const reborn = async (D, uid, admin) => {
      const H = (new Function(document.getElementById("src").textContent + "\n;return HUB;"))();
      H.state.me = { email: "me@example.test", display_name: "김하나", first_run: true, welcome_pending: false, scopes: admin ? ["read", "write", "admin"] : ["read", "write"], workspace: { kind: "team", hub_url: "https://app.example.test" }, userId: uid };
      localStorage.setItem("lively_ob_done", "1");
      document.getElementById("toasts").replaceChildren();
      location.hash = "#/connect"; await sleep(10);
      host = document.createElement("div"); document.getElementById("root").append(host);
      cur = H.renderConnectHub(host, { mode: "normal", pane: null, take: null, drive: D ? D.api : null, login: null, onDone: () => {} });
      for (let i = 0; i < 50; i++) { const l = host.querySelector(".cnh-loading"); if (l && l.hidden) break; await sleep(20); }
      await sleep(140);
      return H;
    };
    const planOf = () => qa(".cnh-plan-i").map((i) => i.dataset.key + ":" + i.dataset.state);
    const qb = () => (vis(".cnh-qbar") ? { t: q(".cnh-q-t")?.textContent ?? "", n: q(".cnh-q-n")?.textContent ?? "", rest: q(".cnh-qbar").dataset.rest } : null);
    const slackOn = () => { srv.apps = srv.apps.map((a) => a.app === "slack" ? { ...a, routes: [{ kind: "app", state: "collecting" }] } : a); };
    const stored = () => { try { return JSON.parse(localStorage.getItem(RUN_KEY) || "null"); } catch (_) { return "깨짐"; } };

    //  RS0 페이지가 내려갈 때(pagehide) 마지막 값을 적는다 — 도우미가 떠 있는 것을 본 것(화면을 다시 그리지 않는 변화)까지.
    await step("rs0", async () => {
      const D = mkDriveX(); D.busy = true; D.aliveBy["box-1"] = true; srv = base(); await mount("normal", { drive: D, userId: "u-rs0" });
      await pickGo(["slack", "notion"]); await sleep(LOOK + 500);   // 살핌이 «떠 있다» 를 봤다
      window.dispatchEvent(new Event("pagehide"));
      kill();
      const D2 = mkDriveX(); D2.aliveBy["box-1"] = false;   // 다시 뜬 앱에서 보니 그 도우미는 멈춰 있다
      await reborn(D2, "u-rs0"); await sleep(LOOK + 500);
      const r = { ...rs(), starts: D2.start.length };
      srv = base(); return r;
    });
    //  RS1 ★ 신고 그대로 — 창을 크게 편 채 [슬랙(도우미가 하는 중) · 노션(아직 시작 안 함)] 에서 앱이 다시 떴다.
    await step("rs1", async () => {
      const D = mkDrive(); srv = base(); await mount("normal", { drive: D, userId: "u-rs1" });
      await pickGo(["slack", "notion"]);
      const before = { sheet: vis(".cnh-sheet"), starts: D.start.map((x) => x.text), plan: planOf() };
      const saved = kill();
      const D2 = mkDrive(); await reborn(D2, "u-rs1");
      const after = { sheet: vis(".cnh-sheet"), name: vis(".cnh-sheet") ? q(".cnh-sh-name").textContent : null, plan: planOf(), starts: D2.start.length, session: D2.session.slice(), browser: D2.browser.slice() };
      await press(q(".cnh-mini"), 120);
      const mini = { sheet: vis(".cnh-sheet"), qbar: qb() };
      //  슬랙이 연결됐다 — 앱이 다시 뜨기 전에 맡기지 못한 노션을 같은 도우미에게 이어서 맡긴다.
      slackOn(); window.dispatchEvent(new Event("focus")); await sleep(500);
      const next = { starts: D2.start.map((x) => x.text), sids: D2.sids.slice(), qbar: qb() };
      await press(q(".cnh-qbar"), 150);
      const opened = { sheet: vis(".cnh-sheet"), plan: planOf() };
      srv = base(); return { before, saved: saved !== null, after, mini, next, opened };
    });
    //  RS2 띠로 접어 둔 채 다시 떴다 → 띠 · [열기] → 같은 세션의 창 / RS2b 창을 크게 편 채 다른 화면에 갔다가(화면 내림) 다시 떴다 → 띠
    await step("rs2", async () => {
      const D = mkDrive(); srv = base(); await mount("normal", { drive: D, userId: "u-rs2" });
      await pickGo(["slack", "notion"]); await press(q(".cnh-mini"), 120);
      const before = { sheet: vis(".cnh-sheet"), qbar: qb() };
      kill();
      const D2 = mkDrive(); await reborn(D2, "u-rs2");
      const after = { sheet: vis(".cnh-sheet"), qbar: qb(), starts: D2.start.length };
      await press(q(".cnh-qbar"), 150);
      const opened = { sheet: vis(".cnh-sheet"), plan: planOf(), starts: D2.start.length, session: D2.session.slice() };
      const D3 = mkDrive(); srv = base(); await mount("normal", { drive: D3, userId: "u-rs2b" });
      await pickGo(["slack", "notion"]);
      cur.destroy(); cur = null;   // 다른 화면으로 갔다
      kill();
      const D4 = mkDrive(); await reborn(D4, "u-rs2b");
      const away = { sheet: vis(".cnh-sheet"), qbar: qb(), starts: D4.start.length };
      srv = base(); return { before, after, opened, away };
    });
    //  RS3 ★ 다시 뜨는 사이 도우미가 닫혔다 → 쉬는 중(차례 그대로 · 저절로 다시 맡기지 않음) → [이어서 하기] → 지금 칸의 말 + 한 줄 · 닫힌 세션 id
    await step("rs3", async () => {
      const D = mkDrive(); srv = base(); await mount("normal", { drive: D, userId: "u-rs3" });
      await pickGo(["slack", "notion"]);
      kill();
      const D2 = mkDriveX(); D2.aliveBy["box-1"] = false;
      await reborn(D2, "u-rs3");
      //  방금 맡긴 세션의 «멈춤» 을 믿는 때(1분)가 지났다 — 1분을 기다리지 않고 시계만 민다(기다리면 그동안의 살핌 · 다시 읽기가 시험 시간을 잡아먹는다).
      const realNow = Date.now; Date.now = () => realNow() + 61_000;
      try {
        await sleep(LOOK + 500);
        const resting = { ...rs(), plan: planOf(), starts: D2.start.length };
        D2.sid = "box-2"; D2.aliveBy["box-2"] = true;
        await press(q(".cnh-rest-go"), 500);
        const r = { resting, after: rs(), starts: D2.start.map((x) => x.text), sids: D2.sids.slice(), plan: planOf() };
        srv = base(); return r;
      } finally { Date.now = realNow; }
    });
    //  RS4 ★ 첫 지시를 맡기는 도중(세션을 아직 못 받음)에 앱이 내려갔다 → 막다른 차례가 아니다: 슬랙부터 다시 맡기고 창이 선다.
    await step("rs4", async () => {
      const D = mkDrive(); D.api.start = (text) => { D.start.push({ text }); return new Promise(() => { /* 답이 오기 전에 내려간다 */ }); };
      srv = base(); await mount("normal", { drive: D, userId: "u-rs4" });
      await pickGo(["slack", "notion"]);
      const before = { sheet: vis(".cnh-sheet"), starts: D.start.length };
      kill();
      const D2 = mkDrive(); await reborn(D2, "u-rs4"); await sleep(300);
      const r = { before, sheet: vis(".cnh-sheet"), starts: D2.start.map((x) => x.text), sids: D2.sids.slice(), plan: planOf(), session: D2.session.slice() };
      srv = base(); return r;
    });
    //  RS5 같은 기기 · 같은 워크스페이스의 다른 사람 → 되살리지 않고 지운다
    await step("rs5", async () => {
      const D = mkDrive(); srv = base(); await mount("normal", { drive: D, userId: "u-rs5a" });
      await pickGo(["slack", "notion"]);
      const saved = kill();
      const D2 = mkDrive(); await reborn(D2, "u-rs5b");
      const r = { saved: saved !== null, sheet: vis(".cnh-sheet"), qbar: qb(), starts: D2.start.length, plan: planOf(), kept: localStorage.getItem(RUN_KEY) };
      srv = base(); return r;
    });
    //  RS6 다 끝난 차례(끝 칸) → 되살리지 않고 지운다
    await step("rs6", async () => {
      const D = mkDrive(); srv = base(); await mount("normal", { drive: D, userId: "u-rs6" });
      await pickGo(["slack"]);
      slackOn(); window.dispatchEvent(new Event("focus")); await sleep(500);
      const end = vis(".cnh-plan-end");
      const saved = kill();
      const D2 = mkDrive(); await reborn(D2, "u-rs6");
      const r = { end, saved: saved !== null, sheet: vis(".cnh-sheet"), qbar: qb(), starts: D2.start.length, kept: localStorage.getItem(RUN_KEY) };
      srv = base(); return r;
    });
    //  RS7 웹(도우미 없음) → 되살리지 않고 적어 둔 값도 그대로 둔다(데스크톱 앱의 것이다)
    await step("rs7", async () => {
      const D = mkDrive(); srv = base(); await mount("normal", { drive: D, userId: "u-rs7" });
      await pickGo(["slack", "notion"]);
      const saved = kill();
      await reborn(null, "u-rs7"); await sleep(200);
      const r = { saved: saved !== null, sheet: vis(".cnh-sheet"), qbar: qb(), plan: planOf(), same: localStorage.getItem(RUN_KEY) === saved };
      srv = base(); return r;
    });
    //  RS8 적어 두는 곳을 못 쓴다(저장 차단 — 읽기 · 쓰기 · 지우기가 던진다) → 가져오기는 메모리로 그대로 돈다 · 새 페이지는 빈 화면(죽지 않는다)
    await step("rs8", async () => {
      const P = Storage.prototype, real = { get: P.getItem, set: P.setItem, del: P.removeItem };
      const blocked = (k) => String(k).startsWith(RUN_KEY);
      P.getItem = function (k) { if (blocked(k)) throw new Error("저장 차단"); return real.get.call(this, k); };
      P.setItem = function (k, v) { if (blocked(k)) throw new Error("저장 차단"); return real.set.call(this, k, v); };
      P.removeItem = function (k) { if (blocked(k)) throw new Error("저장 차단"); return real.del.call(this, k); };
      try {
        const D = mkDrive(); srv = base(); await mount("normal", { drive: D, userId: "u-rs8" });
        await pickGo(["slack", "notion"]);
        const running = { sheet: vis(".cnh-sheet"), starts: D.start.map((x) => x.text), plan: planOf() };
        if (cur) { try { cur.destroy(); } catch (_) { /* */ } cur = null; } if (host) { host.remove(); host = null; }
        const D2 = mkDrive(); await reborn(D2, "u-rs8");
        const reborned = { sheet: vis(".cnh-sheet"), qbar: qb(), loaded: qa(".cnh-tile").length > 0 };
        srv = base(); return { running, reborned };
      } finally { P.getItem = real.get; P.setItem = real.set; P.removeItem = real.del; }
    });
    //  RS9 띄워 둔 동안 — 같은 값은 1분 안에 다시 쓰지 않는다(적은 때 그대로) · 바뀐 값은 곧바로 · 1분이 지나면 적은 때만 새로 한다
    await step("rs9", async () => {
      const D = mkDrive(); srv = base(); await mount("normal", { drive: D, userId: "u-rs9" });
      await pickGo(["slack", "notion"]);
      const s0 = stored();
      //  시계만 민다(오래 기다리면 그동안의 살핌 · 다시 읽기가 시험 시간을 잡아먹는다) · 다시 읽기는 창 포커스로 부른다(8초 틱과 같은 길 — reloadTiles → 띠).
      const realNow = Date.now; let shift = 0; Date.now = () => realNow() + shift;
      let s30, sMini, s95;
      try {
        shift = 30_000; window.dispatchEvent(new Event("focus")); await sleep(300);   // 30초 뒤 상태를 다시 읽어 띠를 다시 그렸다
        s30 = stored();
        await press(q(".cnh-mini"), 120);
        sMini = stored();
        shift = 30_000 + 61_000; window.dispatchEvent(new Event("focus")); await sleep(300);   // 그로부터 1분 넘게 지나 다시 읽었다
        s95 = stored();
      } finally { Date.now = realNow; }
      srv = base();
      return { a0: s0 && s0.at, a30: s30 && s30.at, view0: s0 && s0.view, viewMini: sMini && sMini.view, aMini: sMini && sMini.at, a95: s95 && s95.at, view95: s95 && s95.view };
    });
    //  RS10 (#6498 의 코드 저장소 칸) 깃허브 계정은 연결됐고 저장소 고르기를 기다리는 채(고르는 창은 닫았다) 다시 떴다 →
    //   깃허브 칸은 그대로 내 차례 · [저장소 선택하기] · [나중에 고르기] · 다음 앱(노션)을 열지 않는다 · 고르는 창을 저절로 다시 띄우지 않는다(한 번만) →
    //   [나중에 고르기] → 노션으로 간다
    await step("rs10", async () => {
      const D = mkDriveP();
      srv = { ...base(), apps: [APP("github", "깃허브", "connect"), APP("notion", "노션", "connect")], githubCollection: { me_connected: true, enabled: false, scope: {} }, personalRepo: true };
      await mount("normal", { drive: D, admin: true, userId: "u-rs10" });
      await press(tile("code:github")); await press(tile("app:notion")); await press(q(".cnh-sel-go"), 120); await press(modal().go, 400);
      srv.apps = [APP("github", "깃허브", "set_scope"), APP("notion", "노션", "connect")];
      D.pnav("https://gw.example.invalid/ui/?github=ok#/connect/github"); await sleep(900);
      const x = document.querySelector(".rc-picker .ov-x, .rc-picker [aria-label='닫기'], .rc-picker .ov-close");
      if (x) x.click(); else document.querySelector(".rc-picker")?.remove();
      await sleep(300);
      const before = { plan: planOf(), pick: vis(".cnh-code-pick"), calls: (srv.authzCalls || []).map((c) => c.app) };
      kill();
      const D2 = mkDriveP(); await reborn(D2, "u-rs10", true);
      window.dispatchEvent(new Event("focus")); await sleep(600);   // 상태를 다시 읽어도(8초 틱과 같은 길) 넘어가지 않는다
      const after = { sheet: vis(".cnh-sheet"), plan: planOf(), pick: vis(".cnh-code-pick"), later: vis(".cnh-code-later"), picker: !!document.querySelector(".rc-picker:not(.closing)"),
        calls: (srv.authzCalls || []).map((c) => c.app), pages: D2.page.length };
      if (q(".cnh-code-later")) await press(q(".cnh-code-later"), 600);
      const later = { plan: planOf(), calls: (srv.authzCalls || []).map((c) => c.app) };
      document.querySelector(".rc-picker")?.remove();
      srv = base(); return { before, after, later };
    });

    /* ── 앱이 바뀌면 앞 일의 상태를 걷는다(2026-12-17 상민 «앱이 바뀌면 상태가 그대로 유지되면 안 되는 거 아닌가») ── */
    //  도우미는 사람마다 하나다 — 조테로를 맡겼더니 RDS 를 하던 그 세션의 구글 로그인 화면과 «어느 RDS 인가요?» 가 그대로 떴고, 조테로로 넘어간 뒤에도 물음이 남았다.
    const ASK = (id, sid, question) => ({ id, kind: "choice", kind_label: "고르기", title: question, session_id: sid, status: "open", created_at: "2026-12-17T00:00:00Z", resolved_at: null, result: null,
      payload: { question, options: [{ id: "a", label: "가" }, { id: "b", label: "나" }], allow_other: true } });
    const askShown = (text) => vis(".cnh-ask") && q(".cnh-ask").innerText.includes(text);
    //  맡기기를 적는 다리 — reset(앞 화면 걷기) · start(clearAsks) 의 차례와 값을 적는다. ans — 서버의 답(created · canceledAsks).
    const mkDriveH = (sid, ans) => {
      const D = mkDriveX(); D.sid = sid; D.order = []; D.resets = []; D.clears = []; D.mid = null; D.holdMs = 0;
      D.api.reset = (s, since) => { D.order.push("reset:" + s); D.resets.push({ sid: s, since }); };
      D.api.start = async (text, o) => {
        D.start.push({ text, fromWelcome: !!(o && o.fromWelcome) }); D.sids.push((o && o.sessionId) || null);
        D.order.push("start:" + ((o && o.sessionId) || "")); D.clears.push(o && o.clearAsks === true); D.startAt = Date.now();
        //  맡기는 동안(서버가 아직 답하지 않았다)의 창 — 앞 일의 물음이 보이면 안 된다.
        if (D.holdMs) { await sleep(D.holdMs); D.mid = { ask: !!q(".cnh-ask") && vis(".cnh-ask"), who: q(".cnh-now")?.dataset.who ?? null, nowT: q(".cnh-now-t")?.textContent ?? null }; }
        await sleep(20);
        return { ai: true, sessionId: D.sid, ...(typeof ans === "function" ? ans() : ans || {}) };
      };
      return D;
    };
    await step("ap1", async () => {
      //  가져오기를 열자 RDS 물음을 건 채 일하는 도우미의 창이 선다(RA1) → 사람이 창을 닫고 노션을 골라 맡긴다.
      const D = mkDriveH("box-9", { created: false, canceledAsks: ["a-rds"] });
      D.busy = true; D.live = { sessionId: "box-9", busy: true, handoff: false }; D.holdMs = 600;
      srv = base(); srv.asks = [ASK("a-rds", "box-9", "이번에 연결할 RDS · Aurora 데이터베이스는 어느 것인가요?")];
      await mount("normal", { drive: D, userId: "u-ap1" }); await sleep(400);
      const before = { sheet: vis(".cnh-sheet"), ask: askShown("RDS") };
      await press(q(".cnh-mini"), 150);
      await pickGo(["notion"]); await sleep(800);
      //  (늦게 온 목록) 서버 가짜는 물음을 실제로 지우지 않는다 — 내렸다고 답한 물음이 목록에 다시 섞여 와도 그리지 않아야 한다.
      const after = { sheet: vis(".cnh-sheet"), name: q(".cnh-sh-name")?.textContent ?? null, ask: askShown("RDS"), who: q(".cnh-now")?.dataset.who ?? null, nowT: q(".cnh-now-t")?.textContent ?? null,
        cover: vis(".cnh-web-cover") ? q(".cnh-cover-t").textContent : null };
      D.nav(""); await sleep(40); const blank = vis(".cnh-web-cover") ? q(".cnh-cover-t").textContent : null;
      //  새 일의 물음은 그대로 보인다(되묻기 15초).
      srv.asks = [ASK("a-rds", "box-9", "이번에 연결할 RDS · Aurora 데이터베이스는 어느 것인가요?"), ASK("a-notion", "box-9", "어느 노션 페이지를 가져올까요?")];
      await sleep(16000);
      const fresh = { notion: askShown("노션 페이지"), rds: askShown("RDS"), who: q(".cnh-now")?.dataset.who ?? null, nowT: q(".cnh-now-t")?.textContent ?? null };
      const r = { before, mid: D.mid, after, blank, fresh, order: D.order.slice(), clears: D.clears.slice(), sinceOk: D.resets.every((x) => x.since <= D.startAt) };
      srv = base(); return r;
    });
    await step("ap2", async () => {
      //  한 차례 안에서 다음 칸으로 — 슬랙을 하다 물음이 걸린 채 건너뛰면 노션을 같은 도우미에 맡기며 걷는다.
      const D = mkDriveH("box-1", () => (D.start.length >= 2 ? { created: false, canceledAsks: ["a-slack"] } : { created: true }));
      srv = base(); await mount("normal", { drive: D, userId: "u-ap2" });
      await pickGo(["slack", "notion"]); await sleep(200);
      srv.asks = [ASK("a-slack", "box-1", "어느 슬랙 워크스페이스인가요?")]; await sleep(16000);
      const asked = { ask: askShown("슬랙 워크스페이스"), name: q(".cnh-sh-name").textContent };
      await press(q(".cnh-plan-skip"), 600);
      const r = { asked, name: q(".cnh-sh-name").textContent, ask: askShown("슬랙 워크스페이스"), order: D.order.slice(), clears: D.clears.slice(), sids: D.sids.slice() };
      srv = base(); return r;
    });
    await step("ap3", async () => {
      //  화면이 세션을 모른 채 맡겼다(새 창 · 다시 연 앱) — 서버가 떠 있던 도우미에 넣었으면 그 세션도 걷는다 · 새로 열었으면 걷지 않는다.
      const D = mkDriveH("box-7", { created: false });
      srv = base(); await mount("normal", { drive: D, userId: "u-ap3" }); await pickGo(["notion"]); await sleep(200);
      const existing = { order: D.order.slice(), sinceOk: D.resets.every((x) => x.since <= D.startAt) };
      const N = mkDriveH("box-5", { created: true });
      srv = base(); await mount("normal", { drive: N, userId: "u-ap3b" }); await pickGo(["notion"]); await sleep(200);
      const created = { order: N.order.slice() };
      //  (대조) 차례 없는 말([AI에게 부탁하기]) · 그 연결을 잇는 말 — 앞 일을 걷지 않는다(같은 일이다).
      const T = mkDriveH("box-3", { created: false });
      srv = base(); await talkGo(T, "u-ap3c");
      const talk = { order: T.order.slice(), clears: T.clears.slice() };
      srv = base(); return { existing, created, talk };
    });

    /* ── 차례 없는 연결의 닫기(✕) · 진행 화면(2026-12-17 상민 «닫고 진행상황확인 화면으로 바꿀 수 있어야 하는데? 이거 버그임?») ── */
    await step("tk1", async () => {
      const D = mkDriveX(); D.busy = true; srv = base(); await talkGo(D, "u-tk1");
      const view = () => ({ talk: vis(".cnh-talk-h"), x: vis(".cnh-talk-x"), term: vis(".cnh-term"), now: vis(".cnh-now"), help: vis(".cnh-trouble"),
        who: q(".cnh-now")?.dataset.who ?? null, nowT: q(".cnh-now-t")?.textContent ?? "", nowS: q(".cnh-now-s")?.textContent ?? "" });
      const open = view();
      await press(q(".cnh-talk-x"), 120); const closed = view();
      D.handoff(true); await sleep(80); const hand = view();
      D.handoff(false); await sleep(80);
      srv.asks = [ASK("a-jira", "box-1", "어느 지라 프로젝트인가요?")]; await sleep(16000); const asked = { ...view(), ask: askShown("지라 프로젝트") };
      srv.asks = []; await sleep(16000);
      await press(q(".cnh-trouble"), 120); const reopened = view();
      await press(q(".cnh-talk-x"), 120);
      //  다른 화면에 갔다 오면(창을 새로 세움) 종전대로 대화가 먼저다.
      await mount("normal", { drive: D, userId: "u-tk1", keepRun: true }); await sleep(200); const remount = view();
      //  이어받은 도우미(이 화면이 맡긴 일을 모른다 — 사람이 신고한 그 창) — ✕ 로 진행 화면 · 이름은 «AI에게 부탁한 일».
      const A = mkDriveX(); A.busy = true; A.live = { sessionId: "box-9", busy: true, handoff: true }; srv = base();
      await mount("normal", { drive: A, userId: "u-tk1b" }); await sleep(300);
      const adoptedOpen = view();
      await press(q(".cnh-talk-x"), 120); const adopted = view();
      const r = { open, closed, hand, asked, reopened, remount, adoptedOpen, adopted, starts: D.start.length + A.start.length, want: { what: HUB.HUB_COPY.whatHelp, me: HUB.HUB_COPY.talkMeS, ai: HUB.HUB_COPY.talkAiS } };
      srv = base(); return r;
    });
    if (cur) { try { cur.destroy(); } catch (_) { /* 마지막 판 */ } cur = null; }
  }

  /* ── (#6509) [못 해요] 뒤에도 차례가 멈추지 않는다 — 상민 2026-12-17 «클릭업 로그인하다가 못해요 눌렀더니 그냥 이 상태로 멈춰버림 ·
   *    모든 차례 다 끝날 때까지 멈추지 않게» · «유저가 무슨 문제 겪는지 확인도 안 하고 그냥 끝내버리는 게 맞냐» ── */
  {
    const POLL = HUB.NOTE_POLL_MS || 6000, LOOK = HUB.HELPER_LOOK_MS || 3000, IDLE = HUB.DECLINE_IDLE_MS || 45000;
    const iso = (ms) => new Date(Date.now() + ms).toISOString();
    const J1 = (o) => JSON.stringify(o);
    const aiSaid = (text, ts) => [J1({ type: "assistant", timestamp: ts, message: { role: "assistant", content: [{ type: "text", text }] } }), J1({ type: "system", subtype: "turn_duration", timestamp: ts })].join("\n");
    const human = (text, ts) => J1({ type: "user", timestamp: ts, message: { role: "user", content: text } });
    const sn = (D) => ({ plan: qa(".cnh-plan-i").map((i) => i.dataset.key + ":" + i.dataset.state), nowT: q(".cnh-now-t")?.textContent ?? null, nowS: q(".cnh-now-s")?.textContent ?? null,
      who: q(".cnh-now")?.dataset.who ?? null, note: vis(".cnh-note") ? q(".cnh-note-t").textContent : null, skip: vis(".cnh-now-skip") ? q(".cnh-now-skip").textContent : null,
      cover: vis(".cnh-web-cover") ? q(".cnh-cover-t").textContent : null, starts: D.start.map((x) => x.text), sids: D.sids.slice() });
    //  도우미가 슬랙 로그인을 넘기고 턴을 끝낸 자리(«지금 상태» 에 그 말이 보인다) — 클릭업 실측과 같은 자리다.
    const handed = async (D, uid, keys) => {
      //  화면이 다음 칸을 맡기면 그 지시는 도우미의 대화 기록에 사람 말로 남는다(실제와 같게 — 그 뒤 앞 앱의 말은 지난 말이다).
      const start = D.api.start;
      D.api.start = async (text, o) => { const r = await start(text, o); if (typeof srv.transcript === "string") srv.transcript += "\n" + human(text, iso(0)); return r; };
      srv = base(); await mount("normal", { drive: D, userId: uid }); await pickGo(keys || ["slack", "notion"]);
      srv.transcript = aiSaid("슬랙 로그인 화면을 열었어요. 로그인하고 [완료]를 눌러 주세요.", iso(0));
      D.handoff(true); await sleep(POLL + 500);
    };
    await step("dh1", async () => {
      const D = mkDrive(); D.busy = true; await handed(D, "u-dh1");
      const turn = sn(D);
      D.handoff(false, { done: false, reason: "no_account" }); await sleep(200);
      const asked = sn(D);
      await sleep(POLL * 2 + 500);   // 깨우는 말이 들어가기 전 — 누르기 전의 옛 말로는 넘어가지 않는다
      const stale = sn(D);
      srv.transcript += "\n" + human("[못 해요]를 눌렀어요 — 까닭: 계정이 없어요.", iso(1000)) + "\n" + aiSaid("슬랙 계정이 없어서 건너뛰었어요.", iso(2000));
      D.busy = false;   // 턴이 끝났다 — 세션 목록도 쉬는 중
      await sleep(POLL + 800);
      const moved = { ...sn(D), sub: q('.cnh-plan-i[data-key="app:slack"] .cnh-plan-sub')?.textContent ?? null, notice: q(".cnh-plan-note")?.textContent ?? null };
      srv = base(); return { turn, asked, stale, moved };
    });
    await step("dh2", async () => {
      //  «다음에 할게요» — 같은 길(AI 가 한 줄로 끝내면 넘어간다) · 그 사이 창은 «건너뛰는 중» · 마지막 칸이면 차례가 끝난다(멈추지 않는다)
      const D = mkDrive(); D.busy = true; await handed(D, "u-dh2", ["slack"]);
      D.handoff(false, { done: false, reason: "later" }); await sleep(200);
      const asked = sn(D);
      srv.transcript += "\n" + human("[못 해요]를 눌렀어요 — 까닭: 다음에 할게요.", iso(1000)) + "\n" + aiSaid("슬랙은 다음에 하기로 하고 건너뛰었어요.", iso(2000));
      D.busy = false;
      await sleep(POLL + 800);
      const end = { ...sn(D), fin: vis(".cnh-plan-end") ? q(".cnh-plan-end-t").textContent : null, sub: q('.cnh-plan-i[data-key="app:slack"] .cnh-plan-sub')?.textContent ?? null };
      srv = base(); return { asked, end };
    });
    await step("dh3", async () => {
      //  AI 가 다른 길(비밀번호 재설정)로 다시 넘겼다 → 사람 차례(넘어가지 않는다) → [완료] 는 [못 해요] 를 지운다 → 그 뒤 AI 가 말로 멈추면 «확인이 필요해요» + [건너뛰고 다음으로]
      const D = mkDrive(); D.busy = true; await handed(D, "u-dh3");
      D.handoff(false, { done: false, reason: "forgot" }); await sleep(200);
      const asked = sn(D);
      srv.transcript += "\n" + human("[못 해요]를 눌렀어요 — 까닭: 비밀번호를 몰라요.", iso(1000)) + "\n" + aiSaid("비밀번호 재설정 화면을 열었어요. 메일을 받아 새 비밀번호로 로그인해 주세요.", iso(2000));
      D.handoff(true); await sleep(POLL + 800);
      const again = sn(D);
      D.handoff(false, { done: true }); await sleep(100);
      srv.transcript += "\n" + human("[완료]를 눌렀어요 — 부탁하신 것(로그인 등)을 마쳤어요.", iso(3000)) + "\n" + aiSaid("토큰 화면이 열리지 않아요.", iso(4000));
      await sleep(POLL + 800);
      const stopped = sn(D);
      await sleep(IDLE + LOOK * 2);   // [못 해요] 가 지워졌다 — 말 없는 받침도 돌지 않는다
      const still = sn(D);
      await press(q(".cnh-now-skip"), 400);
      const skipped = sn(D);
      srv = base(); return { asked, again, stopped, still, skipped };
    });
    await step("dh4", async () => {
      //  AI 가 고르는 물음을 걸었다 → 답할 때까지 넘어가지 않는다 / 사람이 [AI에게 물어보기] 로 말하는 중이면 넘어가지 않고, 닫으면 넘어간다
      const D = mkDrive(); D.busy = true; await handed(D, "u-dh4");
      D.handoff(false, { done: false, reason: "other", note: "회사 SSO 로만 들어가요" }); await sleep(200);
      const asked = sn(D);
      srv.asks = [{ id: "a61", kind: "choice", kind_label: "고르기", title: "어떻게 할까요?", session_id: "box-1", status: "open", created_at: "2026-12-17T00:00:00Z", resolved_at: null, result: null,
        payload: { question: "회사 SSO 로 로그인할까요?", options: [{ id: "sso", label: "SSO 로 로그인" }, { id: "skip", label: "건너뛰기" }], allow_other: true } }];
      srv.transcript += "\n" + human("[못 해요]를 눌렀어요 — 까닭: 직접 적음.", iso(1000)) + "\n" + aiSaid("SSO 로 로그인할지 골라 주세요.", iso(2000));
      await sleep(16000);
      const asking = { ...sn(D), dock: vis(".cnh-ask") };
      srv.asks = []; await press(q(".cnh-trouble"), 100);   // 답했고 · 사람이 도우미와 말하기를 폈다
      srv.transcript += "\n" + human("건너뛰기", iso(3000)) + "\n" + aiSaid("슬랙은 건너뛸게요.", iso(4000));
      D.busy = false;
      await sleep(16000);
      const talking = { ...sn(D), talk: vis(".cnh-talk-h") };
      await press(q(".cnh-talk-x"), 100); await sleep(LOOK + 500);
      const closed = sn(D);
      srv = base(); return { asked, asking, talking, closed };
    });
    await step("dh5", async () => {
      //  AI 가 말 없이 턴을 끝냈다 — 세션 목록이 쉬는 중이라 하고 DECLINE_IDLE_MS 가 지나면 넘어간다(그 전엔 · 일하는 중이면 아니다)
      const D = mkDrive(); D.busy = true; await handed(D, "u-dh5");
      D.handoff(false, { done: false, reason: "broken" }); await sleep(200);
      await sleep(IDLE + LOOK * 2);
      const busy = sn(D);
      D.busy = false; await sleep(LOOK + 300);
      const early = sn(D);   // 쉬는 중이 된 지 얼마 안 됐어도 누른 지는 IDLE 이 지났다 — 넘어간다
      const D2 = mkDrive(); D2.busy = false; await handed(D2, "u-dh5b");
      D2.handoff(false, { done: false, reason: "broken" }); await sleep(IDLE - LOOK * 3);
      const before = sn(D2);
      await sleep(LOOK * 5);
      const after = sn(D2);
      srv = base(); return { busy, early, before, after };
    });
    await step("dh6", async () => {
      //  도우미가 닫혀 [못 해요] 를 전하지 못했다(셸이 알린다) — 차례 도중이면 쉬는 채로 멈추지 않는다:
      //   «다음에 할게요» · «계정이 없어요» → 건너뛰고 다음 칸(새 도우미) / 그 밖 → 그 까닭을 실어 도우미를 다시 부른다
      const withUnheard = (D) => { D.takers = []; D.api.unheard = (take) => { D.takers.push(take); return () => { D.takers = D.takers.filter((x) => x !== take); }; }; return D; };
      const D = withUnheard(mkDrive()); D.busy = true; await handed(D, "u-dh6");
      D.handoff(false, { done: false, reason: "later" }); await sleep(100);
      D.sid = "box-2";
      const took = D.takers.map((take) => take("box-1", { done: false, reason: "later" })); await sleep(500);
      const later = { ...sn(D), took, toast: toasts() };
      const D2 = withUnheard(mkDrive()); D2.busy = true; await handed(D2, "u-dh6b");
      D2.handoff(false, { done: false, reason: "forgot" }); await sleep(100);
      D2.sid = "box-3";
      D2.takers.forEach((take) => take("box-1", { done: false, reason: "forgot" })); await sleep(500);
      const forgot = sn(D2);
      //  다시 부른 도우미도 곧 닫혔다 — 같은 [못 해요] 로 거듭 부르지 않는다(쉬는 창의 [이어서 하기] 가 남는다)
      D2.takers.forEach((take) => take("box-3", { done: false })); await sleep(LOOK * 3);
      const again = { starts: D2.start.length, rest: !!q(".cnh-sheet") && q(".cnh-sheet").dataset.rest === "true", go: vis(".cnh-rest-go") };
      //  사람이 [이어서 하기] — 그 [못 해요] 로 새 도우미의 일을 건너뛰지 않는다(새 도우미가 말로 멈추면 «확인이 필요해요»)
      D2.sid = "box-4"; await press(q(".cnh-rest-go"), 400);
      srv.transcript += "\n" + aiSaid("슬랙 로그인 상태를 확인했어요.", iso(9000));
      await sleep(POLL + 800);
      const manual = { ...sn(D2), last: D2.start.at(-1).text };
      srv = base(); return { later, forgot, again, manual };
    });
    await step("dh7", async () => {
      //  [못 해요] 뒤 AI 의 다음 턴이 구독 오류로 멈췄다 — «AI 가 마쳤다» 로 건너뛰지 않는다 · «연결이 멈췄어요» 창이 선다
      const D = mkDrive(); D.busy = false; await handed(D, "u-dh7");
      D.handoff(false, { done: false, reason: "forgot" }); await sleep(200);
      const ts = iso(2000);
      srv.transcript += "\n" + human("[못 해요]를 눌렀어요 — 까닭: 비밀번호를 몰라요.", iso(1000)) + "\n" + JSON.stringify({ type: "assistant", timestamp: ts, isApiErrorMessage: true, failedResponseHadNoToolCall: true,
        message: { role: "assistant", content: [{ type: "text", text: "Claude Code can't use your Claude subscription right now." }] } });
      await sleep(POLL + 800); await sleep(LOOK * 2);
      const r = sn(D);
      srv = base(); return r;
    });
    await step("dh8", async () => {
      //  AI 가 새 말을 했지만 세션 목록은 아직 «일하는 중» — 넘기지 않는다 · 쉬는 중이 되면 넘어간다
      const D = mkDrive(); D.busy = true; await handed(D, "u-dh8");
      D.handoff(false, { done: false, reason: "broken" }); await sleep(200);
      srv.transcript += "\n" + human("[못 해요]를 눌렀어요 — 까닭: 화면이 이상해요.", iso(1000)) + "\n" + aiSaid("로그인 화면을 처음부터 다시 열어 볼게요.", iso(2000));
      await sleep(POLL + 800); await sleep(LOOK * 2);
      const busy = sn(D);
      D.busy = false; await sleep(LOOK + 800);
      const idle = sn(D);
      srv = base(); return { busy, idle };
    });
    await step("dh9", async () => {
      //  [못 해요] 뒤 AI 가 물음 카드 대신 말로 물었다 — 사람이 답할 차례(넘기지 않는다 · 말이 보인다 · [건너뛰고 다음으로])
      const D = mkDrive(); D.busy = false; await handed(D, "u-dh9");
      D.handoff(false, { done: false, reason: "other", note: "회사 계정으로만 들어가요" }); await sleep(200);
      srv.transcript += "\n" + human("[못 해요]를 눌렀어요 — 까닭: 직접 적음.", iso(1000)) + "\n" + aiSaid("회사 계정이면 [SSO 로 로그인]을 눌러 볼까요?", iso(2000));
      await sleep(POLL + 800); await sleep(IDLE + LOOK * 2);   // 말 없는 받침(45초)도 그 물음을 넘기지 않는다
      const r = sn(D);
      srv = base(); return r;
    });
    await step("dh10", async () => {
      //  화면이 기록을 처음 읽기 전에 [못 해요] 를 눌렀다 — 첫 읽기의 옛 말(누르기 전)로 건너뛰지 않는다 · AI 의 새 말로는 넘어간다
      const D = mkDrive(); D.busy = false;
      const start = D.api.start;
      D.api.start = async (text, o) => { const r = await start(text, o); if (typeof srv.transcript === "string") srv.transcript += "\n" + human(text, iso(0)); return r; };
      srv = base(); srv.transcript = ""; srv.trDelay = 1500;
      await mount("normal", { drive: D, userId: "u-dh10" }); await pickGo(["slack", "notion"]);
      srv.transcript += "\n" + aiSaid("슬랙 로그인 화면을 열었어요. 로그인하고 [완료]를 눌러 주세요.", iso(0));
      D.handoff(true); await sleep(50);
      D.handoff(false, { done: false, reason: "no_account" }); await sleep(200);
      const early = sn(D);
      await sleep(2500 + LOOK * 2);   // 첫 읽기가 옛 말을 가져왔다
      const first = sn(D);
      srv.trDelay = 0;
      srv.transcript += "\n" + human("[못 해요]를 눌렀어요 — 까닭: 계정이 없어요.", iso(3000)) + "\n" + aiSaid("슬랙 계정이 없어서 건너뛰었어요.", iso(4000));
      await sleep(POLL + 800);
      const moved = sn(D);
      srv = base(); return { early, first, moved };
    });
    await step("dh11", async () => {
      //  사람이 목록의 [건너뛰기] 로 다음 앱으로 넘긴 뒤 옛 앱(슬랙)의 띠에서 [못 해요] 를 눌렀다 — 그 답을 새 앱(노션)에 붙이지 않는다
      const D = mkDrive(); D.busy = false; await handed(D, "u-dh11");
      await press(q(".cnh-plan-skip"), 400);
      D.handoff(false, { done: false, reason: "later" }); await sleep(200);
      srv.transcript += "\n" + aiSaid("노션 로그인 화면을 열었어요.", iso(5000));
      await sleep(POLL + 800); await sleep(LOOK * 2);
      const r = sn(D);
      srv = base(); return r;
    });
    R.dhq = ["할까요?", "할까요? ", "할까요?»", "할까요?)", "보낼까요？", "건너뛰었어요.", "다음에 다시 연결할 수 있어요", "어디서 막혔나요? 알려 주세요.", "", null].map((x) => HUB.askedInWords ? HUB.askedInWords(x) : "없음");
  }

  /* ── (#6584) 팀 랜딩 온보딩 — 표시가 켜진 워크스페이스의 처음 설정만 «AI 로그인 → 슬랙 → 슬랙 AI 팀원» 차례로 열린다 ──
   *  장면을 맨 끝에 둔다: tl1 이 AI 로그인 칸을 열어 로그인 시작을 부르는데, 앞 장면(pc1)이 «지금까지 로그인을 시작한 적 없다» 를 전체 셈으로 본다. */
  const TEAM_ON = { on: true, can_run: true, done: false, steps_done: [], tool: "org_team_onboarding_run" };
  //  (#6584 5판) 창의 모양 — 이름 · 머리 세 칸 · 내가 할 일(보이는 줄) · 셈 · AI 칸과 칩.
  const teamFace = () => {
    const sh = q(".cnh-sheet");
    return { team: sh ? sh.dataset.team : null, ds3: sh ? sh.classList.contains("ds3") : null, name: q(".cnh-sh-name")?.textContent ?? null,
      bar: qa(".cnh-tb").map((x) => x.dataset.state), mine: qa(".cnh-tp-list > li:not([hidden]) .cnh-plan-nm").map((x) => x.textContent),
      n: q(".cnh-tp-n")?.textContent ?? null, ai: q(".cnh-tai")?.dataset.state ?? null, aiT: q(".cnh-tai-h b")?.textContent ?? null,
      chips: qa(".cnh-tai-c").map((x) => x.dataset.state), end: q(".cnh-plan-end-t")?.textContent ?? null };
  };
  //  (#6584 5판) AI 계정 고르기 · 평소 브라우저 로그인의 얼굴 — 고르기 카드 · 로그인 칸이 섰나 · 창 그림의 탭 이름 · 코드 칸 그림 · 되돌리기 · 그 줄의 [건너뛰기] 와 아래 글.
  const pickFace = () => ({ on: vis(".cnh-tpick"), cards: qa(".cnh-tpick-c").map((x) => x.dataset.ai), login: vis(".cnh-login"), tab: vis(".cnh-tbw") ? q(".cnh-tbw-tab")?.textContent ?? null : vis(".cnh-login .dm") ? "시연" : null,
    code: vis(".cnh-tbw-code"), back: vis(".cnh-tlh-back") ? q(".cnh-tlh-back").textContent : null, skip: vis(".cnh-tp:not([hidden]) .cnh-plan-skip"), subs: qa(".cnh-tp-list .cnh-plan-sub").length,
    sheetPick: q(".cnh-sheet")?.dataset.pick ?? null });
  //  (#6584 5판 03) 첫 카드 — 보이나 · 제목 · 손 흔드는 리브 · [초대하기] 하나 · 그동안 왼쪽 칸이 보이나.
  const introFace = () => ({ on: vis(".cnh-tintro"), sheetIntro: q(".cnh-sheet")?.dataset.intro ?? null, h: q(".cnh-tintro-h")?.textContent ?? null, liv: qa(".cnh-tintro .cnh-wave").length, buttons: qa(".cnh-tintro button").length, words: (q(".cnh-tintro")?.textContent ?? "").replace(/\s+/g, " ").trim(),
    go: q(".cnh-tintro-go")?.textContent ?? null, left: vis(".cnh-sh-left"), pick: vis(".cnh-tpick"), login: vis(".cnh-login") });
  //  (원준 2026-12-24 캡처 4건) 첫 카드의 리브 그림 두 장 · 창 뒤의 막(가리나 · 비치지 않나) · Claude 승인 화면 그림.
  //  시험 화면에는 그림 파일이 없어 곧 «못 불러옴» 이 된다 — 갓 만든 것을 바로 읽는다. bare — 손 그림만 못 불러왔을 때 남는 그림.
  const waveFace = () => {
    const w = HUB.livWave(), imgs = () => [...w.querySelectorAll("img")]; q(".cnh").append(w);
    const parts = imgs().map((i) => { const c = getComputedStyle(i); return { cls: i.className, src: i.getAttribute("src"), cut: c.clipPath, moves: c.animationName }; });
    imgs().find((i) => i.className === "cnh-wave-hand").dispatchEvent(new Event("error"));
    const bare = imgs().map((i) => i.getAttribute("src")); w.remove();
    return { parts, bare };
  };
  const coverFace = () => { const c = getComputedStyle(q(".cnh-sheet-scrim")).backgroundColor, a = /^rgba\(.*, *([\d.]+)\)$/.exec(c), k = q(".cnh-bk"), b = k?.getBoundingClientRect();
    return { cover: q(".cnh").dataset.cover ?? null, body: document.body.classList.contains("cnh-cover"), scrim: vis(".cnh-sheet-scrim"), veil: a ? Number(a[1]) : 1, slack: vis(".cnh-bk"), full: !!b && b.width >= innerWidth && b.height >= innerHeight,
      deco: k ? [k.getAttribute("aria-hidden"), getComputedStyle(k).pointerEvents, k.querySelectorAll("a, button, input, [tabindex]").length] : null, words: k?.textContent ?? "" }; };
  //  로그인 칸이 한 화면에 드나 — 창 높이를 줄여 가며, 브라우저 그림이 가로로 넓은지 · 칸이 스크롤되는지 · 누를 단추가 그림 안에 다 있는지 잰다.
  const fitFace = () => { const sheet = q(".cnh-sheet"), out = [];
    for (const h of [null, 740, 700, 640, 600]) { sheet.style.cssText = h ? `bottom:auto;height:${h}px` : ""; window.dispatchEvent(new Event("resize")); const w = (vis(".cnh-login .dm") ? q(".cnh-login .dm-fit") : q(".cnh-tbw")).getBoundingClientRect(), pane = q(".cnh-sh-b > .cnh-login"), b = [...document.querySelectorAll(".cnh-tbw .cnh-tbw-cta, .cnh-tbw .cnh-tbw-ok, .cnh-login .dm-box")].find((x) => vis(".cnh-login .dm") ? x.matches(".dm-box") : !x.matches(".dm-box") && getComputedStyle(x).visibility === "visible").getBoundingClientRect();
      out.push([h, w.width > w.height * 1.25, pane.scrollHeight - pane.clientHeight, b.bottom <= w.bottom + 1 && b.top >= w.top - 1]); }
    sheet.style.cssText = ""; return out; };
  const introGo = async () => { if (q(".cnh-tintro-go")) await press(q(".cnh-tintro-go"), 200); };
  //  tl0 — 표시 없음(대상 아님 · 옛 서버 · 관리자 아님 · 끝남): 처음 설정 화면이 p2 와 같고 차례가 서지 않는다.
  await step("tl0", async () => {
    const out = {};
    for (const [k, team] of [["off", { on: false }], ["old", "404"], ["member", { ...TEAM_ON, can_run: false }], ["done", { ...TEAM_ON, done: true, can_run: false }], ["junk", { on: "true", can_run: 1 }]]) {
      const D = mkDrive(); srv = base(); srv.team = team;
      const before = gets("/api/ui/me/team-onboarding");
      await mount("onboarding", { drive: D }); await sleep(200);
      out[k] = { s: snap(), starts: D.start.length, asked: gets("/api/ui/me/team-onboarding") - before, toasts: toasts() };
    }
    srv = base();
    return out;
  });
  //  tl0n — 표시가 켜져 있어도 처음 설정이 아니면(평소 가져오기) · 맡길 도우미가 없으면(웹) 묻지도 서지도 않는다.
  await step("tl0n", async () => {
    srv = base(); srv.team = TEAM_ON;
    const b1 = gets("/api/ui/me/team-onboarding");
    await mount("normal", { drive: mkDrive(), admin: true }); await sleep(200);
    const normal = { sheet: snap().sheet, asked: gets("/api/ui/me/team-onboarding") - b1 };
    const b2 = gets("/api/ui/me/team-onboarding");
    await mount("onboarding", { admin: true }); await sleep(200);
    const web = { sheet: snap().sheet, asked: gets("/api/ui/me/team-onboarding") - b2 };
    srv = base();
    return { normal, web };
  });
  //  tl1 — 표시 켬 · 라이블리에 로그인된 AI 가 없다: AI 로그인(둘 중 하나) → 슬랙 → 슬랙 AI 팀원. 로그인 칸은 도우미에게 맡기지 않는다.
  /* ── (#6584) 개인용 리브의 온보딩 창 — 팀 온보딩과 같은 틀 · 장마다 리브. ── */
  const pnSheet = () => qa(".cnh-sheet").filter(vis).pop() || null;
  const pnAt = () => {
    const s = pnSheet(); if (!s) return null;
    return { at: s.dataset.screen || (s.querySelector(".cnh-tneed .cnh-tend-t") || s.querySelector(".cnh-now-t")).textContent, name: s.querySelector(".cnh-sh-name").textContent, team: s.dataset.team,
      liv: Array.from(s.querySelectorAll(".cnh-sh-b .cnh-liv, .cnh-sh-b .cnh-wave, .cnh-sh-logo .cnh-liv")).filter(vis).length, sad: !!s.querySelector('img[src*="liv-sad"]'), cover: s.parentElement.dataset.cover };
  };
  const pnGo = async (act, ms) => { await press((pnSheet() || host).querySelector('[data-act="' + act + '"]'), ms || 200); return pnAt(); };
  const pnBase = (pn, o) => { srv = base(); srv.claude = false; srv.pn = { phase: "idle", ...pn }; Object.assign(srv, o || {}); for (const k of ["lively_personal_run", "lively_personal_intro"]) localStorage.removeItem(k); };
  const PN_SLACK = { app: "slack", label: "슬랙", app_ready: true, routes: [{ kind: "ai", state: "collecting", ai_app: "slack" }, { kind: "app", state: "connect" }], recommended: 0, blocked_before: [] };
  await step("pn21", async () => {
    pnBase();
    const original = Storage.prototype.setItem;
    let start;
    try {
      Storage.prototype.setItem = function(k,v) {
        if (k === "lively_personal_intro") throw Error("storage unavailable");
        return original.call(this,k,v);
      };
      await mount("onboarding", { drive: mkDrive() });
      start = (await pnGo("start"))?.at;
    } finally { Storage.prototype.setItem = original; }

    pnBase({ phase: "waiting", claude: true }, { claude: true });
    await mount("onboarding", { drive: mkDrive() });
    let release;
    srv.pn.holdStatus = new Promise(resolve => { release = resolve; });
    const count = srv.pnCalls.length;
    await sleep(4500);
    const polling = srv.pnCalls.length > count;
    const during = (await pnGo("code", 300))?.at;
    release(); await sleep(200);
    const after = pnAt()?.at;
    pnBase({phase:"blocked", channelStep:true, statusUnavailable:true}, {claude:true});
    await mount("onboarding", {drive:mkDrive()});
    const disconnected = pnSheet().innerText;
    const fallback = disconnected.includes("자료 가져오기 중단") && !disconnected.includes("멈췄어요");
    srv = base(); return {start, polling, during, after, fallback};
  });
  await step("pn1", async () => {
    pnBase(); const D = mkDrive(); const r = { seen: [] };
    await mount("onboarding", { drive: D }); r.seen.push(pnAt());
    r.seen.push(await pnGo("start"));
    await press(q('.cnh-tpick-c[data-ai="claude"]'), 900); r.seen.push(pnAt());
    r.prepare = srv.pnCalls.filter((x) => x.startsWith("prepare"));
    //  로그인 도중 새로고침 — 같은 창이 이어진다.
    await mount("onboarding", { drive: D, keepRun: true }); await sleep(600); r.reload = pnAt();
    srv.claude = true; srv.loginState = { step: "done", loggedIn: true }; await sleep(20000); r.slack = pnAt();
    srv.apps = [PN_SLACK]; srv.pn.claude = true; await sleep(30000); r.ready = pnAt();
    r.seen.push(await pnGo("go", 600)); r.seen.push(await pnGo("invite", 300));
    srv.pn.phase = "waiting"; await sleep(4500); r.seen.push(pnAt());
    r.seen.push(await pnGo("code", 300)); r.code = q(".cnh-psn-code").textContent;
    srv.pn.phase = "active"; await sleep(4500); r.seen.push(pnAt()); r.conf = !!q(".cnh-psn .cnh-conf");
    const n = posts(W).length; await pnGo("go", 600);
    r.end = { sheet: !!pnSheet(), finished: posts(W).length - n, celeb: !!document.querySelector(".cnh-celeb-card"), run: localStorage.getItem("lively_personal_run"), cover: document.body.classList.contains("cnh-cover") };
    srv = base(); return r;
  });
  await step("pn5", async () => {
    pnBase(); const D = mkDrive();
    Object.assign(D.api, { personalWeb: true, page: undefined, prime: undefined, browser: () => null });
    await mount("onboarding", { drive: D });
    const intro = pnAt()?.at;
    await pnGo("start"); const sharing = pnSheet().innerText;
    const beforeButtons = pnSheet().querySelector('.cnh-psn-ok').getBoundingClientRect().bottom <= pnSheet().querySelector('.cnh-tpick-cs').getBoundingClientRect().top;
    await press(q('.cnh-tpick-c[data-ai="claude"]'), 900);
    const login = pnAt()?.at;
    srv.claude = true; srv.loginState = { step: "done", loggedIn: true }; await sleep(20000);
    const a = q(".cnh-psn-web a");
    const link = { href: a?.href, visible: !!a && vis(a), rel: a?.rel };
    srv.apps = [PN_SLACK]; srv.pn.claude = true; await sleep(30000);
    const ready = pnAt()?.at;
    await pnGo("go", 600); const invite = pnAt()?.at;
    srv = base(); return { intro, login, link, ready, invite, beforeButtons, sharing, visibility: pnSheet().innerText };
  });
  await step("pn2", async () => {
    pnBase(); await mount("onboarding", { drive: mkDrive() }); await pnGo("start"); await press(q('.cnh-tpick-c[data-ai="claude"]'), 900);
    await press(pnSheet().querySelector(".cnh-plan-skip"), 1500); const skipped = pnAt(); const again = await pnGo("go", 600);
    srv = base(); return { skipped, again };
  });
  await step("pn3", async () => {
    const r = {};
    for (const ph of ["failed", "unavailable", "blocked"]) { pnBase({ phase: ph, claude: true }, { claude: true }); await mount("onboarding", { drive: mkDrive() }); r[ph] = pnAt(); }
    pnBase({ claude: true }, { claude: true }); await mount("onboarding", { drive: mkDrive() }); srv.pn.down = 1; await pnGo("invite", 300);
    r.err = (pnSheet().querySelector('[role="alert"]') || {}).textContent; r.retry = (await pnGo("invite", 300)).at;
    pnBase({ phase: "active", claude: true }, { claude: true, finishFail: true }); await mount("onboarding", { drive: mkDrive() }); await pnGo("go", 600); r.stay = pnAt() && pnAt().at;
    srv = base(); return r;
  });
  await step("pn7", async () => {
    const target = { id:"verified", label:"두 번째 회사 · 하린" };
    pnBase({claude:true, identifyUrl:"https://qa.test/auth/slack?liv-receiver=1", receiver:target, direct:true, channelName:"liv-12ab34cd"}, {claude:true});
    await mount("onboarding",{drive:mkDrive()});
    await pnGo("useEmail", 300);
    const mail = !srv.pn.receiver && !srv.pn.used && pnSheet().innerText.includes("me@example.test");
    srv.pn.receiver = target;
    await mount("onboarding",{drive:mkDrive()});
    const alternate = pnSheet().querySelector('[data-act="identify"]')?.href;
    const to = pnSheet().innerText.includes(target.label);
    const disclosure = pnSheet().querySelector('.cnh-psn-recipient p');
    const explained = !!disclosure && /프로필 사진, 사용자 ID와 팀 ID/.test(disclosure.innerText) &&
      /앱을 설치하거나 권한을 넓히면 회사 관리자.*활동 로그.*앱 이름.*처리한 사람의 이름, 이메일.*처리 시각/.test(disclosure.innerText) &&
      !disclosure.innerText.includes("이메일, 확인 시각") &&
      !!(disclosure.compareDocumentPosition(pnSheet().querySelector('[data-act="identify"]')) & Node.DOCUMENT_POSITION_FOLLOWING);
    await pnGo("invite",300);
    const used = srv.pn.used;
    srv.pn.phase="waiting"; await sleep(5500);
    const accept = pnSheet().innerText.includes("liv-12ab34cd") && pnSheet().innerText.includes("비공개");
    const done = (await pnGo("code",350))?.at;
    const paste = !!pnSheet().querySelector(".cnh-psn-code");
    srv=base();
    return {alternate,mail,to,explained,used,accept,done,paste};
  });
  await step("pn8",async () => {
    pnBase({channelStep:true});
    const D=mkDrive(); Object.assign(D.api,{personalWeb:true,prime:undefined,page:undefined,browser:()=>null});
    await mount("onboarding",{drive:D}); await pnGo("start");
    await press(q('.cnh-tpick-c[data-ai="claude"]'),900);
    const login=pnAt()?.at;
    srv.claude=true; srv.loginState={step:"done",loggedIn:true}; await sleep(24000);
    if (pnAt()?.at !== "rooms") await pnGo("go",800);
    const connected=pnAt()?.at;
    if(connected!=="rooms")return {login,connected};
    const before=srv.pnCalls.filter(x=>x.startsWith("selectRooms")||x.startsWith("invite")).length;
    const settings=pnSheet().querySelector(".cnh-psn-web a")?.href;
    srv.pn.problem=true;await pnGo("findRooms",500);await sleep(5100);
    const retry=!!pnSheet().querySelector("[role=alert]");
    srv.pn.problem=false;await pnGo("findRooms",500);await sleep(5100);
    const root=pnSheet();
    const check=root.querySelector('[data-act=selectRooms]');
    const none=check?.disabled,listed=root.querySelectorAll('input[type=checkbox]').length;
    const privateSeen=root.innerText.includes("비공개");
    const search=root.querySelector('[type=search]');
    search.value="기"; search.dispatchEvent(new Event("input"));
    const matching=root.querySelectorAll('input[type=checkbox]').length;
    root.querySelector('input[type=checkbox]').click();
    search.value="";search.dispatchEvent(new Event("input"));
    const enabled=!check.disabled;
    const invite=(await pnGo("selectRooms",500)).at;
    const selected=srv.pn.selected;
    await mount("onboarding",{drive:mkDrive()});
    const back=pnAt()?.at;
    const automatic=srv.pnCalls.filter(x=>x.startsWith("invite")).length;
    srv=base();return {login,connected,before,settings,retry,none,listed,privateSeen,matching,enabled,invite,selected,back,automatic};
  });
  await step("pn9",async()=>{
    pnBase({channelStep:true,provider:"chatgpt",chatgpt:true,sourceCount:0},{codex:true});
    await mount("onboarding",{drive:mkDrive()});
    const go = pnAt()?.at;
    const settings=pnSheet().querySelector(".cnh-psn-web a")?.href;
    if(go!=="rooms")return {go,settings};
    await pnGo("findRooms",400);await sleep(5000);
    const cadence=pnSheet().innerText.includes("5분")&&pnSheet().innerText.includes("14일");
    for(const el of pnSheet().querySelectorAll("input[type=checkbox]"))el.click();
    const dest=(await pnGo("selectRooms")).at;
    const ids=srv.pn.selected;
    const change=(await pnGo("prev")).at;await sleep(5000);
    const checked=pnSheet().querySelectorAll('input:checked').length;
    srv=base();return {go,settings,cadence,dest,ids,change,checked};
  });
  await step("pn10",async()=>{
    pnBase({channelStep:true},{claude:false,codex:false});
    const D=mkDrive(); Object.assign(D.api,{personalWeb:true,prime:undefined,page:undefined,browser:()=>null});
    srv.loginState={loggedIn:false,url:"https://auth.openai.com/codex/device",code:"TEST-ONLY",step:"waiting"};
    await mount("onboarding",{drive:D}); await pnGo("start");
    await press(q('.cnh-tpick-c[data-ai="codex"]'),2300);
    const liveCode=()=>[...host.querySelectorAll(".aiacct-coderow")].some(e=>!!e.offsetWidth);
    const shown=liveCode();
    const canCopy=()=>[...host.querySelectorAll(".ob-gs-open")].some(e=>!!e.offsetWidth&&e.textContent.includes("코드 복사하고 ChatGPT 열기"));
    const combo=canCopy();
    srv.loginState={loggedIn:false,exited:true,exitCode:1,step:"failed",error:"Error: Device auth failed: timeout"};
    await sleep(5500);
    const expired=!!host.querySelector(".aiacct-note")?.textContent.includes("유효 시간이 지났어요"),hidden=!liveCode(),cleared=![...host.querySelectorAll(".aiacct-code")].some(e=>e.textContent);
    const oldLink=[...host.querySelectorAll("a.ob-gs-open")].some(a=>a.offsetWidth&&a.hasAttribute("href"));
    const retry=[...host.querySelectorAll(".aiacct-foot button")].find(e=>e.offsetWidth&&e.textContent==="다시 시도");
    srv.loginState={loggedIn:false,url:"https://auth.example.test/device",code:"TEST-SECOND",step:"waiting"};
    if(retry)await press(retry,2500);
    const again=liveCode(),otherOrigin=canCopy();
    await press(q(".cnh-tlh-back"),500);
    const prev=pnAt()?.at;
    srv=base();return {shown,hidden,cleared,expired,again,prev,combo,oldLink,otherOrigin};
  });
  await step("pn20",async()=>{
    const old=Object.getOwnPropertyDescriptor(navigator,"clipboard");
    let wrote=0;
    try{
      Object.defineProperty(navigator,"clipboard",{configurable:true,value:{
        writeText:async()=>{wrote++;throw new DOMException("blocked","NotAllowedError");}
      }});
      pnBase({channelStep:true},{claude:false,codex:false});
      const D=mkDrive();Object.assign(D.api,{personalWeb:true,prime:undefined,page:undefined,browser:()=>null});
      srv.loginState={loggedIn:false,url:"https://auth.openai.com/codex/device",code:"SAMPLE",step:"waiting"};
      await mount("onboarding",{drive:D,userId:"copy-denied"});await pnGo("start");
      await press(q('.cnh-tpick-c[data-ai="codex"]'),2300);
      const early=wrote,link=()=>[...host.querySelectorAll("a.ob-gs-open")].find(vis);
      await press(q(".aiacct-copy"),500);
      const field=q(".aiacct-manual-value");
      const chosen=!!field&&field.readOnly&&field.value==="SAMPLE"&&field.selectionStart===0&&field.selectionEnd===field.value.length;
      const guide=!!q(".aiacct-manual-tip")?.innerText.includes("직접 복사");
      const manual=link()?.textContent==="직접 복사했어요. ChatGPT 열기";
      const renew=[...host.querySelectorAll(".aiacct-renew")].find(vis);
      srv.loginState.code="SECOND";
      if(renew)await press(renew,2500);
      const fresh=field?.value===""&&!host.querySelector(".aiacct-manual-value")&&q(".aiacct-code")?.textContent==="SECOND"&&link()?.textContent==="코드 복사하고 ChatGPT 열기";
      await press(q(".aiacct-copy"),500);
      const before=q(".aiacct-manual-value");
      srv.loginState={loggedIn:false,exited:true,exitCode:1,step:"failed",error:"Device auth failed: timeout"};
      await sleep(5600);
      const emptied=before?.value===""&&!host.querySelector(".aiacct-manual-value")&&!link();
      return {early,wrote,chosen,guide,manual,fresh,emptied};
    }finally{
      if(old)Object.defineProperty(navigator,"clipboard",old);
      else delete navigator.clipboard;
      srv=base();
    }
  });
  await step("pn18",async()=>{
    pnBase({channelStep:true},{claude:false,codex:false});
    const D=mkDrive(); Object.assign(D.api,{personalWeb:true,prime:undefined,page:undefined,browser:()=>null});
    srv.loginState={loggedIn:false,url:"https://auth.openai.com/codex/device",step:"waiting"};
    await mount("onboarding",{drive:D,userId:"new-code"}); await pnGo("start");
    await press(q('.cnh-tpick-c[data-ai="codex"]'),1500);
    const renew=()=>[...host.querySelectorAll("button")].find(b=>vis(b)&&b.textContent==="새 코드 받기");
    const early=!!renew(), starts=()=>posts("/api/ui/me/ai-login/start");
    const before=starts().length;
    srv.loginState.code="SAMPLE-ONE"; await sleep(4200);
    const button=renew(), guide=!!q(".cnh-tlh-do")?.textContent.includes("돌아");
    srv.loginState.code="SAMPLE-TWO";
    if(button)await press(button,2500);
    const latest=[...host.querySelectorAll(".aiacct-code")].filter(vis);
    const fresh=latest.length===1&&latest[0].textContent==="SAMPLE-TWO";
    const again=starts().length-before, restart=starts().at(-1)?.restart;
    srv.loginState={loggedIn:false,exited:true,exitCode:1,step:"failed",error:"Device auth failed: timeout"};
    await sleep(5900);
    const expired=!!renew(),old=!!host.querySelector(".aiacct-code")?.textContent;
    srv=base();return {early,guide,ready:!!button,fresh,again,restart,expired,old};
  });
  await step("pn11",async()=>{
    pnBase({channelStep:true,provider:"chatgpt",sourceCount:0},{codex:false});
    const D=mkDrive(); Object.assign(D.api,{personalWeb:true,prime:undefined,page:undefined,browser:()=>null});
    await mount("onboarding",{drive:D});
    const screen=pnAt()?.at,reason=!!pnSheet()?.innerText.includes("ChatGPT 로그인이 끝나지 않았어요");
    const attempts=srv.pnCalls.filter(x=>!x.startsWith("status")).length;
    srv=base();return {screen,reason,attempts};
  });
  await step("pn19",async()=>{
    const launch=async who=>{
      pnBase({channelStep:true,provider:"chatgpt",sourceCount:0},{claude:false,codex:false});
      const D=mkDrive();Object.assign(D.api,{personalWeb:true,prime:undefined,page:undefined,browser:()=>null});
      await mount("onboarding",{drive:D,userId:who});
    };
    await launch("late-login");await sleep(17000);
    window.dispatchEvent(new Event("focus"));await sleep(900);
    const start=pnAt()?.at,n=posts("/api/ui/me/ai-login/start").length;
    const was=srv.pnCalls.length;
    srv.codex=true;srv.pn.down=1;await sleep(12500);
    const retried=srv.pn.down===0 && srv.pnCalls.slice(was).filter(x=>x.startsWith("status")).length>=2;
    const after=pnAt()?.at,restarts=posts("/api/ui/me/ai-login/start").length-n;
    await launch("changing-login");
    let release; srv.pn.holdStatus=new Promise(r=>{release=r;});
    const count=()=>srv.pnCalls.filter(k=>k.startsWith("status")).length;
    const initial=count();srv.codex=true;window.dispatchEvent(new Event("focus"));await sleep(800);
    const held=count()>initial;
    await press(q('.cnh-tpick-c[data-ai="claude"]'),1800);
    release();await sleep(1500);
    const other=!!q(".cnh-now-t")?.textContent.includes("Claude");
    srv=base();return {start,after,restarts,held,other,retried};
  });
  await step("pn17",async()=>{
    const open=async (who,provider,codex=false)=>{
      pnBase({channelStep:true,provider,sourceCount:0},{claude:false,codex});
      const D=mkDrive(); Object.assign(D.api,{personalWeb:true,prime:undefined,page:undefined,browser:()=>null});
      await mount("onboarding",{drive:D,userId:who});
    };
    const back=async()=>{window.dispatchEvent(new Event("focus")); await sleep(1800); return pnAt()?.at;};
    const actions=()=>srv.pnCalls.filter(x=>!x.startsWith("status")).length+posts("/api/ui/me/ai-login/start").length;
    await open("return-to-chatgpt","chatgpt");
    const start=pnAt()?.at, n=actions();
    srv.claude=true; const other=await back();
    srv.codexPc=true; const pc=await back();
    srv.codex=true; const done=await back();
    const correct=!!pnSheet()?.querySelector('a[href^="https://chatgpt.com/"]'), attempts=actions()-n;
    if(done==="rooms")await pnGo("prev");
    const manual=await back();
    await open("return-to-claude","claude");
    const m=actions();
    srv.claude=true; const claude=await back(),more=actions()-m;
    await open("changed-provider","chatgpt");
    srv.pn.provider="claude";srv.codex=true;const changed=await back();
    await open("recheck-login","chatgpt",null);
    const unknown=pnAt()?.at, blocked=!!pnSheet()?.innerText.includes("확인하지 못했어요");
    srv.codex=true;window.dispatchEvent(new PageTransitionEvent("pageshow",{persisted:true}));await sleep(1800);
    const restored=pnAt()?.at;
    srv=base();return {start,other,pc,done,correct,attempts,manual,claude,more,changed,unknown,blocked,restored};
  });
  await step("pn12",async()=>{
    const D=mkDrive();D.api.personalWeb=true;
    pnBase({channelStep:true,phase:"active",provider:"chatgpt",chatgpt:true,sourceCount:1,selected:[3]},{codex:true});
    await mount("normal",{drive:D,personalManage:true});
    if(!vis('[data-act="editRooms"]'))return {edit:false};
    const edit=(await pnGo("editRooms")).at;
    await sleep(4800);
    const checked=pnSheet().querySelectorAll('input:checked').length;
    const info=pnSheet().innerText.includes("저장한 글");
    for(const el of pnSheet().querySelectorAll("input[type=checkbox]"))el.click();
    const saved=(await pnGo("selectRooms")).at;
    const chosen=srv.pn.selected,again=srv.pnCalls.some(c=>/^(invite|disconnect)/.test(c));
    pnBase({channelStep:true,phase:"blocked",needsDisconnect:true},{codex:true});
    await mount("normal",{drive:D,personalManage:true});
    const recovery=pnSheet().innerText.includes("연결 해제 다시 시도하기")&&!pnSheet().innerText.includes("소속이");
    srv=base();return {edit,checked,info,saved,chosen,again,recovery};
  });
  await step("pn13",async()=>{
    pnBase({channelStep:true},{claude:false,codex:false});
    const D=mkDrive(); Object.assign(D.api,{personalWeb:true,prime:undefined,page:undefined,browser:()=>null});
    srv.loginState={loggedIn:false,url:"https://auth.example.test/device",code:"SAMPLE-ONLY",step:"waiting"};
    await mount("onboarding",{drive:D,userId:"reopen"});await pnGo("start");
    await press(q('.cnh-tpick-c[data-ai="codex"]'),2200);
    const count=()=>posts("/api/ui/me/ai-login/start").length;
    const prior=count(),recorded=!!localStorage.getItem("lively_v2_import_run");
    const user=HUB.state.me;
    cur.destroy();host.remove();
    const restored=(new Function(document.getElementById("src").textContent + "\n;return HUB;"))();
    restored.state.me=user;
    host=document.createElement("div");document.getElementById("root").append(host);
    cur=restored.renderConnectHub(host,{mode:"onboarding",drive:D.api,onDone:()=>{}});
    await sleep(2500);
    const at=pnAt()?.at,again=count()-prior;
    const recovery=!!pnSheet()?.innerText.includes("로그인이 끝나지 않았어요");
    srv=base();return {recorded,at,again,recovery};
  });
  await step("pn16",async()=>{
    const open=async more=>{
      pnBase({channelStep:true,provider:"chatgpt",chatgpt:true,sourceCount:1,phase:"waiting",channelName:"liv-0000abcd",
        direct:true,invitedTeam:"T98765432",...more},{codex:true});
      await mount("onboarding",{drive:mkDrive()});
      return pnSheet()?.querySelector('a[data-act="activity"]');
    };
    const a=await open({});
    const href=a?.href, manual=vis('[data-act="code"]');
    const safe=a?.rel.includes("noreferrer")&&a?.rel.includes("noopener")&&a.target==="_blank";
    const help=pnSheet().querySelector('details');
    help?.querySelector('summary')?.click();
    const alt=help?.open&&/메일/.test(help.innerText)&&/외부/.test(help.innerText)&&/프로필/.test(help.innerText);
    const foreign=!!(await open({invitedTeam:"T98765432/other"}));
    const mail=!!(await open({direct:false}));
    const missing=!!(await open({invitedTeam:undefined}));
    const unverified=!!(await open({phase:"idle"}));
    const clear=[...pnSheet().querySelectorAll('.cnh-psn-ok strong')].some(x=>x.innerText.includes("관리자"));
    srv=base();return {href,manual,safe,alt,foreign,mail,missing,unverified,clear};
  });
  await step("pn15",async()=>{
    const states=[];
    for(const phase of ["idle","failed","unavailable"]){
      pnBase({channelStep:true,provider:"chatgpt",chatgpt:true,sourceCount:1,phase},{codex:true});
      await mount("onboarding",{drive:mkDrive()});
      const stop=[...pnSheet().querySelectorAll("button")].find(e=>e.textContent.includes("가져오기 중단"));
      if(!stop){states.push("missing");continue}
      if(phase!=="idle"&&![...pnSheet().querySelectorAll("button")].some(e=>e.offsetWidth&&e.textContent==="라이블리로 가기")){
        states.push("no exit");continue;
      }
      await press(stop,250);
      const confirm=[...document.querySelectorAll("button")].find(e=>e.offsetWidth&&e.textContent.trim()==="연결 해제");
      if(!confirm){states.push("no confirm");continue}
      await press(confirm,400);
      states.push(srv.pnCalls.some(x=>x.startsWith("disconnect:"))&&!srv.pnCalls.some(x=>x.startsWith("invite:"))?"stopped":"continued");
    }
    pnBase({channelStep:true,provider:"chatgpt",chatgpt:true,sourceCount:1,phase:"waiting",inviteUncertain:true},{codex:true});
    await mount("onboarding",{drive:mkDrive()});
    const retry=pnSheet().innerText.includes("초대 전송을 확인하지 못했어요")&&vis('[data-act="code"]');
    srv=base();return {states,retry};
  });
  await step("pn14",async()=>{
    const open=async more=>{
      pnBase({channelStep:true,provider:"chatgpt",chatgpt:true,sourceCount:1,phase:"active",channelName:"liv-0000abcd",
        channel:"C12345678",slackTeam:"T98765432",...more},{codex:true});
      await mount("onboarding",{drive:mkDrive()});
      return pnSheet()?.querySelector('a[data-act="go"]');
    };
    const go=await open({});
    const href=go?.href,label=go?.textContent;
    const privateLink=go?.rel.includes("noreferrer")&&go.target==="_blank";
    const fallback=!!pnSheet()?.innerText.includes("liv-0000abcd");
    const first=/먼저.*알려/.test(pnSheet()?.innerText)&&/단추/.test(pnSheet()?.innerText)&&/알림 설정/.test(pnSheet()?.innerText);
    const wrong=!!(await open({slackTeam:"T00000000&channel=C99999999"}));
    const waiting=!!(await open({phase:"waiting"}));
    const absent=!!(await open({channel:undefined}));
    srv=base();return {href,label,privateLink,fallback,first,wrong,waiting,absent};
  });
  await step("pn6", async () => {
    // 설치하지 않은 웹에서 창을 닫았다가 새로 열어도 개인용 설정이 남아야 한다.
    let clicks = 0;
    const onWebPersonal = () => { clicks++; };
    pnBase(); srv.pn = null;
    await mount("normal", { onWebPersonal });
    const hidden = !q(".cnh-psn-open");
    pnBase({ phase: "waiting", claude: true }, { claude: true });
    await mount("normal", { onWebPersonal });
    const quiet = !pnSheet();
    await press(q(".cnh-psn-open"));
    const D = mkDrive(); D.api.personalWeb = true;
    await mount("normal", { drive: D, personalManage: true });
    const resume = pnAt()?.at;
    pnBase({ phase: "active", claude: true }, { claude: true });
    await mount("normal", { drive: D, personalManage: true });
    const cut = vis('[data-act="cut"]');
    await press(q(".cnh-psn-x"));
    const closed = !pnSheet();
    srv = base(); return { clicks, hidden, quiet, resume, cut, closed };
  });
  await step("pn4", async () => {
    pnBase(); srv.pn = null; await mount("onboarding", { drive: mkDrive() }); const off = { sheet: !!pnSheet(), btn: vis(".cnh-psn-open"), calls: posts("/api/ui/me/personal-liv").length };
    pnBase({ phase: "active", claude: true }, { claude: true }); await mount("normal", { drive: mkDrive() }); await sleep(200);
    const quiet = !!pnSheet(); await press(q(".cnh-psn-open"), 400); const managed = { ...pnAt(), conf: !!q(".cnh-psn .cnh-conf"), close: vis(".cnh-psn-x") };
    const n = posts(W).length; await press(q(".cnh-psn-x"), 300); const r = { off: { ...off }, quiet, managed, shut: !pnSheet(), finished: posts(W).length - n };
    srv = base(); return r;
  });

  await step("tl1", async () => {
    const D = mkDrive(); srv = base(); srv.claude = false; srv.codex = false; srv.team = TEAM_ON;
    try { localStorage.removeItem("lively_team_intro"); } catch (_) { /* */ }
    await mount("onboarding", { drive: D, admin: true }); await sleep(300);
    //  첫 카드가 먼저 선다 — [초대하기] 를 눌러야 AI 계정 고르기다. 아무것도 시작되지 않았다(로그인 요청 0).
    const logins = () => posts("/api/ui/me/ai-login/start").length;
    const l0 = logins();
    const intro = { ...introFace(), plan: planNow().length, logins: logins() - l0 };
    const wave = waveFace(), cover = { open: coverFace() };
    await press(q(".cnh-sheet-scrim"), 300); cover.pressed = coverFace();   // 뒤 그림을 눌러도 창은 그대로다
    //  (#6783) [작게 보기] 가 없다 · 화면을 떠났다 돌아와도 접힌 띠가 아니라 창이 그대로다.
    const noMini = { btn: vis(".cnh-mini"), words: q(".cnh-sheet").innerText.includes("작게 보기") };
    await mount("onboarding", { drive: mkDrive(), admin: true, keepRun: true }); await sleep(300);
    noMini.back = { sheet: vis(".cnh-sheet"), strip: vis(".cnh-qbar") }; cover.back = coverFace();
    await introGo();
    const r = { plan: planNow(), sheet: !!snap().sheet, starts: D.start.length, nowT: snap().sheet ? snap().sheet.nowT : null, face: teamFace(), pick: pickFace(), intro, after: introFace(), wave, cover, noMini };
    //  다시 열어도(차례를 새로 세운다) 첫 카드는 다시 서지 않는다 — 이 기기에서 한 번이다.
    await mount("onboarding", { drive: mkDrive(), admin: true }); await sleep(300);
    r.again = introFace();
    srv = base();
    return r;
  });
  //  tl5 — (#6584 5판 · 원준 2026-12-23) AI 계정 고르기: ChatGPT 를 고른다 → [Claude 고르기] 는 곧바로 Claude 로그인이다(고르기로 돌아가지 않는다) → 그 로그인을 [건너뛰기] → [Claude 고르기].
  await step("tl5", async () => {
    const D = mkDrive(); srv = base(); srv.claude = false; srv.codex = false; srv.team = TEAM_ON;
    await mount("onboarding", { drive: D, admin: true }); await sleep(300);
    const starts = () => posts("/api/ui/me/ai-login/start").map((b) => b.harness);
    const s0 = starts().length;
    const at = () => ({ plan: planNow().slice(0, 2), pick: pickFace(), starts: starts().slice(s0), nowT: snap().sheet ? snap().sheet.nowT : null, note: q(".cnh-plan-note")?.textContent ?? null });
    await introGo();
    await press(q('.cnh-tpick-c[data-ai="codex"]'), 600);
    const codex = at(), fit = { codex: fitFace() };
    await press(q(".cnh-tlh-back"), 400);
    const repick = at();
    await press(q('.cnh-tpick-c[data-ai="claude"]'), 900);
    const claude = at(); fit.claude = fitFace(); const guide = qa(".cnh-login .ob-gs-t").map((x) => x.textContent);
    await sleep(900); await press(q('.cnh-tp[data-key="login:claude"] .cnh-plan-skip'), 900);
    const skipped = at();
    //  건너뛴 뒤에도 [Claude 고르기] 가 듣는다(건너뛴 칸을 되살린다) → 화면을 새로 세운다(차례는 그대로다).
    await press(q(".cnh-tlh-back"), 400); await press(q('.cnh-tpick-c[data-ai="claude"]'), 900);
    const again = at();
    await mount("onboarding", { drive: D, admin: true, keepRun: true }); await sleep(300);
    if (!vis(".cnh-sheet") && q(".cnh-qbar")) await press(q(".cnh-qbar"), 400);
    const remount = at();
    srv = base();
    return { codex, repick, claude, fit, guide, skipped, again, remount };
  });
  //  tl9 — (#6911 · 원준 2026-12-27) 브라우저를 열기 전의 움직이는 안내 — 되풀이해 돌고, 할 일은 그 아래에 처음부터 있다.
  await step("tl9", async () => {
    const watch = async (box) => {
      const steps = [], words = [];
      for (let i = 0; i < 400; i++) {
        const n = Number(q(".dm-say i")?.textContent); if (n === 1 && steps.length > 1 && steps.at(-1) !== 1) break; if (steps.at(-1) !== n) steps.push(n);
        const w = q(".dm-page")?.innerText ?? ""; if (words.at(-1) !== w) words.push(w);
        await sleep(100);
      }
      return { steps, words: words.join("\n"), end: box().dataset.demo };
    };
    const lg = () => q(".cnh-sh-b > .cnh-login"), sl = () => q(".cnh-sg");
    const openClaude = async (demo) => { srv = base(); srv.claude = false; srv.codex = false; srv.team = TEAM_ON; await mount("onboarding", { drive: mkDrive(), admin: true, demo }); await sleep(300); await introGo(); await press(q('.cnh-tpick-c[data-ai="claude"]'), 400); };
    await openClaude(true);
    const claude = { start: { demo: lg().dataset.demo, input: vis(".cnh-login .ob-gs-in"), put: vis(".cnh-login .ob-gs-put"), clip: !!q(".ob-gs-clip"), skip: !!q(".cnh-dm-skip") }, ...(await watch(lg)) };
    const top = () => Math.round(q(".cnh-login .ob-gs-in").getBoundingClientRect().top - q(".cnh-login .dm-fit").getBoundingClientRect().bottom);
    const t0 = top(); const a = q(".cnh-login .ob-gs-open"); a.removeAttribute("target"); a.setAttribute("href", "#x"); a.hidden = false; a.addEventListener("click", (e) => e.preventDefault()); await press(a, 300);
    const out = { demo: lg().dataset.demo, pic: vis(".cnh-login .dm-fit"), input: vis(".cnh-login .ob-gs-in"), moved: Math.abs(top() - t0) > 60 };
    srv = base(); srv.team = { ...TEAM_ON, slack_app: { unified: true } };
    await mount("onboarding", { drive: mkDriveP(), admin: true, demo: true }); await sleep(400);
    const slack = { start: { demo: sl().dataset.demo, go: vis(".cnh-sg-go"), skip: !!q(".cnh-sg .cnh-dm-skip") }, ...(await watch(sl)) };
    srv = base(); return { claude, slack, out };
  });
  //  tl2 — 표시 켬 · AI 로그인됨 · 슬랙 연결 전: 슬랙 → 슬랙 AI 팀원(로그인 칸 없음). 첫 말은 슬랙 연결이다.
  await step("tl2", async () => {
    const D = mkDrive(); srv = base(); srv.team = TEAM_ON;
    await mount("onboarding", { drive: D, admin: true }); await sleep(400);
    const r = { plan: planNow(), start: D.start.map((x) => x.text), face: teamFace() };
    srv = base();
    return r;
  });
  await step("tl2unified", async () => {
    const D = mkDriveP(); srv = base(); srv.team = { ...TEAM_ON, slack_app: { unified: true } };
    srv.authz = { slack: { ok: true, authorization_url: SLACK_RELAY.replace("slack/start", "slack-agent/start") } };
    const at = calls.length;
    await mount("onboarding", { drive: D, admin: true }); await sleep(400);
    const before = (srv.authzCalls || []).length;
    const consent = q(".cnh-sg")?.innerText || "";
    const pic = qa(".cnh-sg .dm").map((x) => x.innerText).join("\n");
    const outs = await openedBy(() => press(q(".cnh-sg-go"), 400));
    const requests = calls.slice(at).filter(c => c.post && ["/api/ui/me/oauth/connect", "/api/ui/org/messenger/install"].includes(c.p)).map(c => [c.p, JSON.parse(c.body)]);
    srv = base(); return { before, consent, requests, pages: D.page.length, outs, pic };
  });
  //  (#6584 · 원준 2026-12-22 «슬랙 앱 추가만») 앱을 추가하면 리브 칸은 AI 에 맡기지 않고 서버가 마무리한다.
  await step("tl2direct", async () => {
    const one = async (o) => {
      const D = mkDriveP(); srv = base(); srv.team = { ...TEAM_ON, slack_app: { unified: true } };
      srv.authz = { slack: { ok: true, authorization_url: SLACK_RELAY.replace("slack/start", "slack-agent/start") } };
      try { localStorage.removeItem("lively_team_slack_ack"); } catch (_) { /* */ }
      const at = calls.length;
      await mount("onboarding", { drive: D, admin: true }); await sleep(400);
      await openedBy(() => press(q(".cnh-sg-go"), 400));
      const acked = localStorage.getItem("lively_team_slack_ack") !== null;
      if (o.forget) localStorage.removeItem("lively_team_slack_ack");
      srv.team = { ...TEAM_ON, slack_app: { installed: o.installed } };
      srv.teamRunAns = o.ans;
      collecting("slack"); await sleep(9200);
      const runs = calls.slice(at).filter(c => c.post && c.p === "/api/ui/org/team-onboarding/run").map(c => JSON.parse(c.body));
      const r = { acked, runs, starts: D.start.length, plan: planNow(), end: teamFace().end || null, toasts: toasts() };
      srv = base(); return r;
    };
    const r = {
      ok: await one({ installed: true, ans: { done: true, steps: [] } }),
      forgot: await one({ installed: true, ans: { done: true, steps: [] }, forget: true }),
      notInstalled: await one({ installed: false, ans: { done: true, steps: [] } }),
      refused: await one({ installed: true, ans: null }),
      half: await one({ installed: true, ans: { done: false, steps: [] } }),
    };
    try { localStorage.removeItem("lively_team_slack_ack"); } catch (_) { /* */ }
    return r;
  });
  //  (#6748) 팀 차례의 슬랙은 이 창의 브라우저 칸이 아니라 평소 브라우저에서 허용한다 — 안내 · 단추 · 기다림 · 다시 열기.
  await step("tl2app", async () => {
    const D = mkDriveP(); srv = base(); srv.team = TEAM_ON;
    srv.authz = { slack: { ok: true, authorization_url: SLACK_RELAY } };
    await mount("onboarding", { drive: D, admin: true }); await sleep(400);
    const before = { ...sg(), calls: (srv.authzCalls || []).length, pages: D.page.length, starts: D.start.length };
    const outs = await openedBy(() => press(q(".cnh-sg-go"), 400));
    const open = { ...sg(), outs, pages: D.page.length, calls: (srv.authzCalls || []).map(x => x.app), extra: qa(".cnh-switch-browser, .cnh-now-retry").length };
    const again = await openedBy(() => press(q(".cnh-sg-again"), 400));
    const unverified = D.start.length;
    collecting("slack"); window.dispatchEvent(new Event("focus")); await sleep(1500);
    const after = { on: vis(".cnh-sg"), calls: (srv.authzCalls || []).length, start: D.start.map(x => x.text), plan: planNow() };
    srv = base(); return { before, open, again, unverified, after };
  });
  //  평소 브라우저에서 거절했다 — 그 결과는 브라우저 탭이 말하고(relay-return), 이 창은 안내에 남아 다시 열 수 있다. 이 창의 브라우저 칸으로 가는 길은 없다.
  await step("tl2cancel", async () => {
    const D = mkDriveP(); srv = base(); srv.team = TEAM_ON;
    srv.authz = { slack: { ok: true, authorization_url: SLACK_RELAY } };
    await mount("onboarding", { drive: D, admin: true }); await sleep(400);
    await openedBy(() => press(q(".cnh-sg-go"), 400));
    window.dispatchEvent(new Event("focus")); await sleep(700);
    const back = { ...sg(), pages: D.page.length, starts: D.start.length, inapp: qa(".cnh-sg-inapp, .cnh-switch-browser").length };
    const again = await openedBy(() => press(q(".cnh-sg-again"), 400));
    srv = base(); return { back, again };
  });
  //  주소를 못 받았다 — 안내에 까닭과 다시 시도가 선다(왼쪽 카드의 단추와 겹치지 않는다). 다시 누르면 평소 브라우저로 나간다.
  await step("tl2err", async () => {
    const D = mkDriveP(); srv = base(); srv.team = TEAM_ON;
    srv.authz = { slack: { status: 409, error: "슬랙 앱이 아직 준비되지 않았어요" } };
    await mount("onboarding", { drive: D, admin: true }); await sleep(400);
    const none = await openedBy(() => press(q(".cnh-sg-go"), 400));
    const err = { ...sg(), err: q(".cnh-sg-err")?.textContent, left: vis(".cnh-now-retry"), none };
    //  아는 승인 주소가 아니다 — 어디에도 열지 않고 까닭을 낸다.
    srv.authz = { slack: { ok: true, authorization_url: "https://evil.example.invalid/authorize?state=x" } };
    const odd = await openedBy(() => press(q(".cnh-sg-go"), 400));
    const strange = { outs: odd, go: sg().go, err: q(".cnh-sg-err")?.textContent ?? "", pages: D.page.length };
    srv.authz = { slack: { ok: true, authorization_url: SLACK_RELAY } };
    const outs = await openedBy(() => press(q(".cnh-sg-go"), 400));
    const r = { err, strange, outs, phase: sg().phase, errGone: !vis(".cnh-sg-err"), pages: D.page.length };
    srv = base(); return r;
  });
  //  (원준 2026-12-23 «슬랙 연결을 건너뛸 수 있게해놨어?? 이런 미친 플로우가 맞아?») 슬랙 앱 추가에는 [건너뛰기] 가 없다 — 안내에도, 왼쪽 줄에도. 다른 두 줄은 종전대로다.
  await step("tl2skip", async () => {
    const D = mkDriveP(); srv = base(); srv.team = TEAM_ON;
    await mount("onboarding", { drive: D, admin: true }); await sleep(400);
    const row = q('.cnh-plan-i[data-key="app:slack"]');
    const out = { turn: planNow(), row: !!row, skips: qa(".cnh-plan-skip, .cnh-now-skip").filter((b) => b.offsetParent).length };
    srv = base(); return out;
  });
  //  (#6894) AI 로그인을 모두 건너뛴 사람의 슬랙 추가 화면 — 추가할 수 없다는 알림 없이, 왼쪽 리브 칸이 필요한 것을 말한다.
  await step("tl2noai", async () => {
    const D = mkDriveP(); srv = base(); srv.claude = false; srv.codex = false; srv.team = TEAM_ON;
    document.getElementById("toasts").replaceChildren();
    await mount("onboarding", { drive: D, admin: true }); await sleep(300); await introGo();
    await press(q('.cnh-tpick-c[data-ai="claude"]'), 900);
    for (const k of ["claude", "codex"]) { await sleep(900); await press(q(`.cnh-tp[data-key="login:${k}"] .cnh-plan-skip`), 900); }
    const liv = q(".cnh-tai-h b"), box = q(".cnh-tai").getBoundingClientRect(), t = liv.getBoundingClientRect();
    const out = { turn: planNow(), toast: toasts(), liv: liv.textContent, inside: t.right <= box.right + 1 && liv.scrollWidth <= liv.clientWidth + 1, go: vis(".cnh-sg-go") };
    srv = base(); return out;
  });
  //  (#6894 1번) AI 계정 없이 슬랙 앱만 추가하고 끝난 사람 — «가져오기를 마쳤어요» 대신 할 일을 말하고, 단추로 AI 계정 고르기부터 이어 리브 초대까지 간다.
  await step("tl2need", async () => {
    const until = async (f, n = 240) => { for (let i = 0; i < n && !f(); i++) await sleep(25); await sleep(120); };
    const who = () => String(location.host) + ":" + String(HUB.state.me.userId || "");
    const face = () => { const n = q(".cnh-tneed"), box = q(".cnh-sh-left"); return !n ? null : { t: n.querySelector(".cnh-plan-end-t").textContent, s: n.querySelector(".cnh-plan-end-s").textContent, btns: Array.from(n.querySelectorAll("button")).map((b) => b.textContent),
      only: q(".cnh-plan").childElementCount === 1, fits: box.scrollHeight <= box.clientHeight + 1, old: q(".cnh-sheet").textContent.includes("가져오기를 마쳤어요") }; };
    const skipBoth = async () => {
      await sleep(300); await introGo();
      await press(q('.cnh-tpick-c[data-ai="claude"]'), 900);
      for (const k of ["claude", "codex"]) { await sleep(900); await press(q(`.cnh-tp[data-key="login:${k}"] .cnh-plan-skip`), 900); }
    };
    const start = async (o) => {
      const D = mkDriveP(); srv = base(); srv.claude = false; srv.codex = false; srv.team = { ...TEAM_ON, slack_app: { unified: true } };
      if (o.signup) { srv.apps = srv.apps.map((a) => (a.app === "slack" ? APP("slack", "슬랙", "collecting") : a)); srv.team = { ...TEAM_ON, slack_app: { installed: true, signup: true, unified: true } }; }
      me(true); localStorage.setItem("lively_team_slack_ack", who());
      const log = await mount("onboarding", { drive: D, admin: true }); await skipBoth();
      const before = face();
      if (!o.signup) { srv.team = { ...TEAM_ON, slack_app: { installed: true, unified: true } }; collecting("slack"); window.dispatchEvent(new Event("focus")); await sleep(1500); }
      return { D, log, before };
    };
    const a = await start({});
    const end = face(), plan = a.D.start.length;
    const same = q(".cnh-tneed"); window.dispatchEvent(new Event("focus")); await sleep(600); const kept = q(".cnh-tneed") === same;
    await press(q('.cnh-tneed [data-act="ai"]'), 300);
    const pick = { on: vis(".cnh-tpick-h"), cards: qa(".cnh-tpick-c").map((c) => c.dataset.ai), gone: !q(".cnh-tneed") };
    await press(q(".cnh-tpick .cnh-prev, .cnh-tpick-h ~ .cnh-prev"), 300);
    const back = { need: !!face(), intro: vis(".cnh-tintro-go") };
    await press(q('.cnh-tneed [data-act="ai"]'), 300); await press(q('.cnh-tpick-c[data-ai="claude"]'), 900);
    const login = planNow();
    srv.teamRunAns = { done: true }; srv.claude = true; window.dispatchEvent(new Event("focus")); await until(() => q(".cnh-idc"), 240);
    const joined = { card: !!q(".cnh-idc"), runs: srv.teamRuns || 0 };
    //  화면을 새로 세워도(새로고침) 끝 화면이 그대로 서고, 그 사이 다른 화면에서 AI 계정을 연결했으면 리브 초대로 이어진다.
    const c = await start({});
    await mount("onboarding", { drive: c.D, admin: true, keepRun: true }); await until(() => q(".cnh-tneed")); const reload = face();
    srv.teamRunAns = { done: true }; srv.claude = true; window.dispatchEvent(new Event("focus")); await until(() => q(".cnh-idc"), 400);
    const elsewhere = { card: !!q(".cnh-idc"), need: !!q(".cnh-tneed") };
    const b = await start({ signup: true });
    const signup = { face: face(), before: b.before };
    await press(q('.cnh-tneed [data-act="close"]'), 700);
    const close = { ask: !!document.querySelector(".ov-confirm"), done: b.log.done, hash: location.hash };
    localStorage.removeItem("lively_team_slack_ack"); srv = base();
    return { early: a.before, end, starts: plan, kept, pick, back, login, joined, reload, elsewhere, signup, close };
  });
  //  (원준 2026-12-25 «슬랙 연결을 나중에 하는 선택지는 없어야») 슬랙 추가 단계에는 미루거나 닫는 길이 없다 — 누르기 전 · 허용을 기다리는 동안 · Esc · 창 바깥.
  await step("tl7", async () => {
    const D = mkDriveP(); srv = base(); srv.team = TEAM_ON; srv.authz = { slack: { ok: true, authorization_url: SLACK_RELAY } };
    const log = await mount("onboarding", { drive: D, admin: true }); await sleep(400);
    const n0 = posts(W).length;
    const seen = () => qa(".cnh-sheet button").filter((b) => !b.closest(".dm-dots") && b.offsetParent && b.getClientRects().length).map((b) => b.textContent.trim());
    const mid = (n) => { const r = n.getBoundingClientRect(); return r.left + r.width / 2; };
    const ask = { btns: seen(), off: Math.abs(mid(q(".cnh-sg-go")) - mid(q(".cnh-sg"))) };
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); q(".cnh-sheet").parentElement.click(); await sleep(300);
    const stay = { sheet: vis(".cnh-sheet"), slack: sg().on, posts: posts(W).length - n0, done: log.done, ask: !!document.querySelector(".ov-confirm") };
    await openedBy(() => press(q(".cnh-sg-go"), 400));
    const wait = { btns: seen(), off: Math.abs(mid(q(".cnh-sg-again")) - mid(q(".cnh-sg"))) };
    //  하루 넘게 쉬었다 홈에서 가져오기를 다시 연 사람 — 띠의 [열기] 로 같은 단계를 이어 한다.
    await mount("normal", { drive: D, admin: true, keepRun: true }); await sleep(300);
    const strip = { sheet: vis(".cnh-sheet"), strip: vis(".cnh-qbar"), cover: q(".cnh").dataset.cover, body: document.body.classList.contains("cnh-cover") };
    await press(q(".cnh-qbar"), 300); const open = { sheet: vis(".cnh-sheet"), slack: sg().on, mini: vis(".cnh-mini") };
    srv = base(); return { ask, stay, wait, strip, open };
  });
  /* ── (2026-12-24 원준 «앱 설치만 하면 되게. 따로 추가 연결 누르지 않게») AI 로그인 다음은 곧바로 Lively 앱 추가다 — Claude · ChatGPT 에 슬랙을 따로 잇는 칸은 없다 ── */
  const slackWithAi = (st) => ({ app: "slack", label: "슬랙", app_ready: true, routes: [{ kind: "app", state: "connect" }, { kind: "ai", state: st, ai_app: "slack" }], recommended: st === "connected" ? 1 : 0, blocked_before: [] });
  const setAi = (st) => { srv = base(); srv.team = TEAM_ON; srv.authz = { slack: { ok: true, authorization_url: SLACK_RELAY } }; srv.apps = srv.apps.map((a) => (a.app === "slack" ? slackWithAi(st) : a)); };
  const onlyApp = () => ({ guides: qa(".cnh-sg").length, sg: sg(), plan: planNow(), mine: teamFace().mine, n: teamFace().n, bar: teamFace().bar, asks: calls.filter((c) => c.post && c.p === "/api/ui/me/ai-connectors/refresh").length });
  await step("tl6a", async () => {
    const out = {};
    for (const st of ["connect", "connected"]) {   // 내 Claude 에 슬랙이 이어져 있든 아니든 같다
      const D = mkDriveP(); setAi(st); const n = onlyApp().asks;
      await mount("onboarding", { drive: D, admin: true }); await sleep(500);
      out[st] = { ...onlyApp(), starts: D.start.length }; out[st].asks -= n;
    }
    srv = base(); return out;
  });
  await step("tl6g", async () => {
    //  ChatGPT 를 골라 로그인을 마치면 다음은 Lively 앱 추가다.
    const D = mkDriveP(); setAi("connect"); srv.claude = false;
    await mount("onboarding", { drive: D, admin: true }); await sleep(300); await introGo();
    await press(q('.cnh-tpick-c[data-ai="codex"]'), 600);
    const login = { plan: planNow(), sg: vis(".cnh-sg") };
    srv.codex = true; window.dispatchEvent(new Event("focus")); await sleep(1500);
    const after = onlyApp();
    srv = base(); return { login, after };
  });
  await step("tl6r", async () => {
    //  없앤 칸에 멈춘 채 앱이 새 판으로 다시 떴다 — 새 페이지(새 모듈 판) + 옛 판이 적어 둔 차례.
    const KEY = "lively_v2_import_run"; const D0 = mkDriveP(); setAi("connect"); srv.claude = false;
    await mount("onboarding", { drive: D0, admin: true, userId: "u-tl6r" }); await sleep(300); await introGo();
    await press(q('.cnh-tpick-c[data-ai="codex"]'), 600);
    window.dispatchEvent(new Event("pagehide"));
    const old = JSON.parse(localStorage.getItem(KEY) || "null");
    if (!old) return { old };
    const at = old.run.plan.findIndex((x) => x.key === "app:slack");
    old.run.plan.splice(at, 0, { key: "ailink:slack", kind: "app", label: "ChatGPT에 슬랙 연결", icon: "slack", way: "direct", aiLink: true, ai: "codex" });
    old.run.done = ["login:codex"]; old.run.sent = "ailink:slack"; old.at = Date.now();
    cur.destroy(); cur = null; host.remove();
    localStorage.setItem(KEY, JSON.stringify(old));
    srv.codex = true;
    const H = (new Function(document.getElementById("src").textContent + "\n;return HUB;"))(); H.state.me = { ...HUB.state.me };
    const D = mkDriveP(); host = document.createElement("div"); document.getElementById("root").append(host);
    cur = H.renderConnectHub(host, { mode: "onboarding", pane: null, take: null, drive: D.api, login: null, onDone: () => {} });
    await sleep(900);
    const r = onlyApp();
    const outs = await openedBy(() => press(q(".cnh-sg-go"), 400));
    localStorage.removeItem(KEY); srv = base(); return { ...r, outs };
  });
  //  tl3 — 표시 켬 · AI 로그인됨 · 슬랙은 이미 모으는 중: 슬랙 AI 팀원 칸만. 도우미가 끝을 알리고 서버가 «끝남» 이면 그 칸이 끝난다 — 아니면 그대로다.
  await step("tl3", async () => {
    const realSI = window.setInterval;
    window.setInterval = (fn, ms, ...a) => realSI(fn, ms === HUB.NOTE_POLL_MS ? 150 : ms, ...a);
    try {
      const D = mkDrive(); const steps = [];
      const start = D.api.start;
      D.api.start = (text, o) => { steps.push(o && o.step ? JSON.parse(JSON.stringify(o.step)) : null); return start(text, o); };
      srv = base(); srv.apps = srv.apps.map((a) => (a.app === "slack" ? APP("slack", "슬랙", "collecting") : a)); srv.team = TEAM_ON; srv.repos = srv.repos.slice(0, 1);
      await mount("onboarding", { drive: D, admin: true }); await sleep(400);
      const first = { plan: planNow(), start: D.start.map((x) => x.text), step: steps[0] ?? null, nowT: snap().sheet ? snap().sheet.nowT : null, face: teamFace() };
      const reads = () => (srv.turnQs || []).length;
      const readsAfter = async (n) => { const want = reads() + n; for (let i = 0; i < 160 && reads() < want; i++) await sleep(25); await sleep(250); };
      D.busy = false;
      //  도우미는 끝났다고 알렸는데 서버의 온보딩은 아직 끝나지 않았다(인사 걸음이 남음) — 칸은 그대로다.
      srv.turn = { step: steps[0], ended: { outcome: "done", label: steps[0] ? steps[0].label : "", why: "", at: 21 }, hold: false, why: "ended" };
      await readsAfter(2);
      const notYet = { plan: planNow() };
      //  서버가 끝남으로 답한다 — 새 끝 신호에서 칸이 끝난다.
      srv.team = { ...TEAM_ON, done: true, can_run: false };
      srv.chans = [["공지", 12], ["고객문의", 8], ["개발", 6], ["개발-배포", 4], ["마케팅", 5]].map(([n, k]) => ({ id: n, label: "#" + n, hint: k + "명" }));
      srv.turn = { step: steps[0], ended: { outcome: "done", label: steps[0] ? steps[0].label : "", why: "", at: 22 }, hold: false, why: "ended" };
      let seenToast = "";
      for (let i = 0; i < 200 && !q(".cnh-tend"); i++) { await sleep(25); }
      for (let i = 0; i < 20 && !seenToast; i++) { seenToast = toasts(); if (!seenToast) await sleep(25); }
      await sleep(200);
      const done = { plan: planNow(), toasts: seenToast, starts: D.start.length, face: teamFace() };
      //  (#6584 6판) 끝 흐름 — 사원증 → 유입 설문 → 슬랙에서 부르기. 한 일의 목록은 없다.
      const endFace = () => ({ stage: q(".cnh-tend")?.dataset.stage ?? null, card: !!q(".cnh-idc"), name: q(".cnh-idc-name")?.firstChild?.textContent ?? null,
        opts: qa(".cnh-tsv-o").map((x) => x.dataset.id), pct: vis(".cnh-tpct"), notice: vis(".cnh-tnotice") });
      const end = { card: endFace() };
      const chFace = () => ({ stage: q(".cnh-tend")?.dataset.stage ?? null, n: q(".cnh-tpk-h b")?.textContent ?? null, all: q(".cnh-tpk-all")?.getAttribute("aria-checked") ?? null,
        on: qa('.cnh-tpk-r[aria-checked="true"]').map((x) => x.dataset.id), shown: qa(".cnh-tpk-r").filter((x) => !x.hidden).length, off: q('.cnh-tend-go[data-act="next"]')?.disabled ?? null });
      const next = async () => { q('.cnh-tend-go[data-act="next"]').click(); await sleep(120); };
      await next(); end.ch = chFace();
      //  검색으로 좁힌 채 [모두] 를 누르면 보이는 줄만 바뀐다. 모두 끄면 [계속] 을 누를 수 없다.
      const find = async (t) => { const i = q(".cnh-tpk-find"); i.value = t; i.dispatchEvent(new Event("input", { bubbles: true })); await sleep(20); };
      await find("개발"); q(".cnh-tpk-all").click(); await sleep(20); end.chFind = chFace();
      await find(""); q(".cnh-tpk-all").click(); q(".cnh-tpk-all").click(); await sleep(20); end.chNone = chFace();
      for (const id of ["공지", "고객문의"]) q(`.cnh-tpk-r[data-id="${id}"]`).click();
      //  저장이 막히면 넘어가지 않고 까닭과 [건너뛰기] 를 낸다.
      srv.chanSaveFail = true; await next(); end.chErr = { stage: chFace().stage, err: vis(".cnh-tpk-err"), skip: vis('.cnh-tend-skip[data-act="skip"]'), off: chFace().off };
      srv.chanSaveFail = false; await next(); end.chSaved = (srv.chanSaves || []).slice(-1)[0];
      const toolFace = () => ({ stage: q(".cnh-tend")?.dataset.stage ?? null, shown: qa(".cnh-ttl-c").filter((x) => !x.hidden).map((x) => x.dataset.key), more: vis(".cnh-ttl-more"), words: qa(".cnh-ttl-t").filter((x) => x.offsetParent).length, slack: q('.cnh-ttl-c[data-key="app:slack"]')?.dataset.state ?? null, on: qa('.cnh-ttl-c[aria-checked="true"]').map((x) => x.dataset.key), off: q('.cnh-tend-go[data-act="next"]')?.disabled ?? null, heights: new Set(qa(".cnh-ttl-c").filter((x) => !x.hidden).map((x) => Math.round(x.getBoundingClientRect().height))).size });
      end.tools = toolFace(); end.offs = qa('.cnh-ttl-c[data-state="off"]').map((x) => { const s = x.querySelector("small"); return [x.dataset.key, s?.textContent ?? "", !!s && s.scrollWidth <= s.clientWidth]; });
      q('.cnh-ttl-c[data-key="app:notion"]').click(); await sleep(20); end.toolPick = toolFace();
      //  (원준 2026-12-23 «그 연결을 저 창 위에서 하면서 보여주는 게 맞을 것 같은데?») [연결하기] — 같은 창에서 이어 연결한다. 끝나면 설문부터 잇는다.
      end.connectT = q('.cnh-tend-go[data-act="next"]')?.textContent ?? null;
      await next(); await sleep(500);
      const runFace = () => ({ plan: planNow(), team: q(".cnh-sheet")?.dataset.team ?? null, fin: q(".cnh-sheet")?.dataset.fin ?? null, tend: !!q(".cnh-tend"), sheet: vis(".cnh-sheet"), name: q(".cnh-sh-name")?.textContent ?? null, bars: qa(".cnh-tb").map((x) => x.dataset.state), list: q(".cnh-plan-t")?.textContent ?? null, starts: D.start.length });
      end.run = runFace();
      //  (#6783 QA 실측) 연결하는 동안에는 고른 도구가 켜진 도구 장으로 적는다 — 도우미가 서기 전에 새로고침해도 고른 것이 남는다. 창이 펴져 있으면 «연결됨» 알림을 띄우지 않는다(단추를 덮었다).
      const spotNow = () => { const o = JSON.parse(localStorage.getItem("lively_team_end") || "null"); return o && [o.stage, o.tools]; };
      end.spotRun = spotNow(); document.querySelectorAll("#toasts .toast").forEach((x) => x.remove());
      collecting("notion"); srv.turn = { step: steps.at(-1), ended: { outcome: "done", label: steps.at(-1) ? steps.at(-1).label : "", why: "", at: 23 }, hold: false, why: "ended" };
      window.dispatchEvent(new Event("focus"));
      for (let i = 0; i < 400 && !q(".cnh-tend"); i++) await sleep(25);
      await sleep(200);
      end.spotDone = spotNow(); end.toasts = [...document.querySelectorAll("#toasts .toast-t")].map((x) => x.textContent);
      end.survey = endFace(); end.before = (srv.surveys || []).slice();
      q('.cnh-tsv-o[data-id="linkedin"]').click(); await sleep(120);
      end.slack = endFace(); end.sent = (srv.surveys || []).slice();
      //  다시 그려도(서버 값이 또 온다) 걸음이 처음으로 돌아가지 않는다.
      await sleep(1200); end.after = endFace().stage;
      //  (원준 «라이블리 둘러보기 없애도 돼») 마지막 장의 단추는 [슬랙 열기] 하나다.
      end.lastBtns = qa(".cnh-tend a, .cnh-tend button").filter((b) => b.offsetParent && !b.closest(".cnh-tend-dots")).map((b) => b.textContent);
      //  (#6783 · 원준 2026-12-25 «뒤에 왜 가져오기 창이..? 애초에 일로 갈 게 아닌 거 같아») [슬랙 열기] — 축하 창 없이 끝 화면이 선 채로 처음 설정을 마치고 홈으로 간다.
      const noOut = (e) => { if (e.target.closest?.("a.cnh-slack-open")) e.preventDefault(); }; document.addEventListener("click", noOut, true);
      location.hash = "#/context"; const posts0 = posts(W).length; let bare = false, party = false;
      //  (#6911 · 원준 2026-12-27) [슬랙 열기] 는 슬랙만 연다 — 이 화면은 그대로다. [라이블리로 가기] 가 처음 설정을 마치고 홈으로 간다.
      const sl = q('.cnh-tend-go[data-act="slack"]'); sl.click(); await sleep(300);
      end.slackOnly = { stage: endFace().stage, hash: location.hash, posts: posts(W).length - posts0, href: sl.getAttribute("href"), target: sl.target };
      q('.cnh-tend-skip[data-act="home"]').click();
      for (let i = 0; i < 80 && location.hash !== "#/"; i++) { await sleep(25); if (document.querySelector(".cnh-celeb")) party = true; if (location.hash !== "#/" && !vis(".cnh-sheet")) bare = true; }
      document.removeEventListener("click", noOut, true); document.querySelectorAll(".cnh-celeb").forEach((x) => x.remove());
      end.home = { hash: location.hash, posts: posts(W).length - posts0, party, bare };
      done.end = end;
      srv = base();
      return { first, notYet, done };
    } finally { window.setInterval = realSI; }
  });
  //  tl3c — 끝 흐름의 갈래: 이미 채널을 정했으면 묻지 않는다 · 목록을 못 읽으면 까닭과 다시 불러오기 · 모두면 빈 글로 저장한다(나중에 생긴 채널도) · 도구를 안 고르면 평소처럼 닫힌다.
  await step("tl3c", async () => {
    const run = async (o) => {
      srv = base(); srv.apps = srv.apps.map((a) => (a.app === "slack" ? APP("slack", "슬랙", "collecting") : a));
      try { localStorage.removeItem("lively_team_end"); if (o.began) localStorage.setItem("lively_team_end", String(location.host) + ":" + String(HUB.state.me.userId || "")); } catch (_) { /* */ }
      srv.team = { ...TEAM_ON, slack_app: { installed: true, unified: true } }; srv.teamRunAns = { done: true }; Object.assign(srv, o);
      me(true); localStorage.setItem("lively_team_slack_ack", String(location.host) + ":" + String(HUB.state.me.userId || ""));
      await mount("onboarding", { drive: mkDriveP(), admin: true });
      for (let i = 0; i < 200 && !q(".cnh-tend"); i++) await sleep(25);
      await sleep(100); if (o.began) return { stage: q(".cnh-tend")?.dataset.stage ?? null }; if (!q('.cnh-tend-go[data-act="next"]')) return { stage: null, plan: planNow() };
      q('.cnh-tend-go[data-act="next"]').click(); await sleep(150);
      return { stage: q(".cnh-tend").dataset.stage, bad: q(".cnh-tpk-say")?.dataset.bad ?? null, retry: vis('.cnh-tend-go[data-act="retry"]'), skip: vis('.cnh-tend-skip[data-act="skip"]') };
    };
    const list = [{ id: "a", label: "#a" }, { id: "b", label: "#b" }];
    const set = await run({ chans: list, chanSet: "a" });
    const noLogin = await run({});
    const fail = await run({ chans: "fail" });
    srv.chans = list; q('.cnh-tend-go[data-act="retry"]').click(); await sleep(150);
    const again = { stage: q(".cnh-tend").dataset.stage, rows: qa(".cnh-tpk-r").length };
    q('.cnh-tend-go[data-act="next"]').click(); await sleep(150);
    const saved = (srv.chanSaves || []).slice(); 
    q('.cnh-tend-skip[data-act="skip"]').click(); await sleep(60);
    const afterSkip = q(".cnh-tend").dataset.stage;
    q(".cnh-tend-skip").click(); await sleep(60);
    const last = { stage: q(".cnh-tend").dataset.stage, go: q(".cnh-tend-go").textContent };
    const reopened = (await run({ began: true })).stage; localStorage.removeItem("lively_team_end");
    localStorage.removeItem("lively_team_slack_ack"); srv = base();
    return { reopened, set, noLogin, fail, again, saved, afterSkip, last };
  });
  //  tl3w — (원준 QA 2026-12-28 «기본 창 사이즈에서는 잘려» · «이 화면도 조금 스크롤돼») 앱은 창 위 36px 를 창 끌기 줄로 쓴다. 그만큼 낮은 창에서도 끝 흐름의 장은 스크롤되지 않는다.
  await step("tl3w", async () => {
    const who = String(location.host) + ":" + String(HUB.state.me.userId || ""); const out = []; const low = document.createElement("style"); document.head.append(low);
    try {
      for (const stage of ["card", "tools", "survey", "slack"]) {
        srv = base(); srv.apps = srv.apps.map((a) => (a.app === "slack" ? APP("slack", "슬랙", "collecting") : a));
        srv.team = { ...TEAM_ON, slack_app: { installed: true, unified: true } }; srv.teamRunAns = { done: true };
        localStorage.setItem("lively_team_slack_ack", who); localStorage.setItem("lively_team_end", JSON.stringify({ who, stage, channels: null, tools: [] }));
        for (const h of [740, 640, 600]) {
          low.textContent = `.cnh .cnh-sheet { bottom: auto !important; height: ${h}px !important; }`;
          await mount("onboarding", { drive: mkDriveP(), admin: true, org: "lively.agent.1의 워크스페이스" });
          for (let i = 0; i < 200 && !q(".cnh-tend"); i++) await sleep(25);
          await sleep(600); const b = q(".cnh-sh-left"); out.push([stage, h, q(".cnh-tend")?.dataset.stage === stage, Math.max(0, b.scrollHeight - b.clientHeight)]);
        }
      }
      return out;
    } finally { low.remove(); localStorage.removeItem("lively_team_end"); localStorage.removeItem("lively_team_slack_ack"); srv = base(); me(true); }
  });
  //  tl0r — (#6783 · 원준 2026-12-25 «온보딩 도중에 새로고침하니까 여전히 가져오기로 빠지는데») 켜질 때 서버가 잠깐 실패해도 온보딩 창이 선다.
  await step("tl0r", async () => {
    const until = async (f, n = 240) => { for (let i = 0; i < n && !f(); i++) await sleep(25); await sleep(120); };
    const one = async (o, team = true) => {
      const D = mkDriveP(); srv = base(); srv.claude = false; srv.codex = false; srv.team = TEAM_ON; Object.assign(srv, o);
      localStorage.removeItem("lively_team_end");
      await mount("onboarding", { drive: D, admin: true, teamFirst: team }); await until(() => vis(".cnh-sheet"), team !== false && srv.team !== "404" && srv.team.on ? 240 : 60);
      return { sheet: vis(".cnh-sheet"), plan: HUB.hubRunSnapshot ? null : qa(".cnh-tp[data-key], .cnh-plan-i[data-key]").map((x) => x.dataset.key), asks: srv.teamAsks || 0 };
    };
    try {
      return { fine: await one({}), team: await one({ teamDown: 2 }), status: await one({ aiDown: 1 }), old: await one({ team: "404" }), other: await one({ teamDown: 2 }, false),
        unknown: await one({ teamUnknown: 2 }, null), unknownMe: await one({}, null), notTeam: await one({ team: { on: false } }, null) };
    } finally { srv = base(); me(true); }
  });
  //  tl3e — (#6783 · 원준 2026-12-25 «중간에 새로고침을 하든 이상하게 나가지든 그 다음 플로우도 문제 없게») 끝 흐름 어느 장에서 화면이 새로 서도 같은 장 · 같은 선택이다.
  await step("tl3e", async () => {
    const KEY2 = "lively_team_end"; const who = String(location.host) + ":" + String(HUB.state.me.userId || "");
    const D = mkDriveP();
    const face = () => ({ stage: q(".cnh-tend")?.dataset.stage ?? null, ch: qa('.cnh-tpk-r[aria-checked="true"]').map((x) => x.dataset.id), tl: qa('.cnh-ttl-c[aria-checked="true"]').map((x) => x.dataset.key), rows: qa(".cnh-ttl-c").length > 0 });
    const until = async (f, n = 200) => { for (let i = 0; i < n && !f(); i++) await sleep(25); await sleep(120); };
    const again = async (o) => { await mount("onboarding", { drive: D, admin: true, keepRun: true, ...(o || {}) }); await until(() => q(".cnh-tend")); return face(); };
    try {
      localStorage.removeItem(KEY2);
      srv = base(); srv.apps = srv.apps.map((a) => (a.app === "slack" ? APP("slack", "슬랙", "collecting") : a));
      srv.team = { ...TEAM_ON, slack_app: { installed: true, unified: true } }; srv.teamRunAns = { done: true };
      srv.chans = [{ id: "a", label: "#a" }, { id: "b", label: "#b" }, { id: "c", label: "#c" }];
      me(true); localStorage.setItem("lively_team_slack_ack", who);
      await mount("onboarding", { drive: D, admin: true }); await until(() => q(".cnh-tend"));
      const card = await again();
      q('.cnh-tend-go[data-act="next"]').click(); await sleep(120);
      q('.cnh-tpk-r[data-id="b"]').click(); await sleep(20);
      const channels = await again();
      q('.cnh-tend-go[data-act="next"]').click(); await sleep(150);
      const saved = (srv.chanSaves || []).slice(-1)[0]; srv.chanSet = "a c";
      q('.cnh-ttl-c[data-key="app:notion"]').click(); await sleep(20);
      const tools = await again();
      //  새로 고치는데 앱 상태 답이 한 번 끊겼다 — 예비 목록(다른 이름 · 연결 표시 없음)이 아니라 같은 목록이 선다(QA 실측 2026-12-25).
      const names = () => qa(".cnh-ttl-c").map((x) => x.textContent).join("|"); const n0 = names(); srv.statusDown = 1; const cut = await again(); await until(() => names() === n0, 60);
      const toolsCut = { stage: cut.stage, same: names() === n0, tl: face().tl, left: srv.statusDown };
      //  그사이 노션이 연결됐다 — 고른 것에서 빠지고 [연결하기] 는 꺼진다.
      const apps0 = srv.apps; srv.apps = srv.apps.map((a) => (a.app === "notion" ? APP("notion", "노션", "collecting") : a));
      const toolsOn = { ...(await again()), off: q('.cnh-tend-go[data-act="next"]')?.disabled ?? null }; srv.apps = apps0;
      q('.cnh-tend-skip[data-act="skip"]').click(); await sleep(60);
      const survey = await again();
      q(".cnh-tend-skip").click(); await sleep(60);
      const slack = await again();
      //  남의 자리 · 깨진 글은 처음부터 선다.
      localStorage.setItem(KEY2, JSON.stringify({ who: "other", stage: "slack", channels: null, tools: [] })); const other = await again();
      localStorage.setItem(KEY2, "{"); const broken = await again();
      //  끝내면 지운다 — 다음 팀 차례가 마지막 장에서 시작하지 않는다.
      localStorage.setItem(KEY2, JSON.stringify({ who, stage: "slack", channels: null, tools: [] })); await again();
      const noOut = (e) => { if (e.target.closest?.("a.cnh-slack-open")) e.preventDefault(); }; document.addEventListener("click", noOut, true);
      q('.cnh-tend-skip[data-act="home"]').click(); await until(() => localStorage.getItem(KEY2) === null, 80); document.removeEventListener("click", noOut, true);
      const left = localStorage.getItem(KEY2);
      //  차례가 이 기기에 없다(하루 넘게 지났다 · 다른 컴퓨터) — 서버가 끝났다고 답한다. 적어 둔 자리가 있거나 끝낸 본인이면 이어 보이고, 나중에 온 사람에게는 세우지 않는다. 다시 맡기지도 않는다.
      const bare = async (o, spot) => {
        localStorage.removeItem(KEY2); if (spot) localStorage.setItem(KEY2, JSON.stringify({ who, stage: "survey", channels: null, tools: [] }));
        srv.team = { ...TEAM_ON, done: true, can_run: false, slack_app: { installed: true, unified: true }, ...o }; const D2 = mkDriveP(); const runs = srv.teamRuns || 0;
        await mount("onboarding", { drive: D2, admin: true }); await sleep(500);
        return [q(".cnh-tend")?.dataset.stage ?? null, vis(".cnh-sheet"), D2.start.length, (srv.teamRuns || 0) - runs];
      };
      const lost = { spot: await bare({ mine: false }, true), mine: await bare({ mine: true }, false), guest: await bare({ mine: false }, false) };
      //  서버가 마치는 동안 화면이 새로 섰다 — 차례에 리브 칸만 있어도 «들어오는 중» 창이 선다(가져오기 화면이 드러나지 않는다).
      localStorage.removeItem(KEY2); srv.team = { ...TEAM_ON, slack_app: { installed: true, unified: true } }; srv.teamRunAns = { hang: true }; const runs1 = srv.teamRuns || 0;
      await mount("onboarding", { drive: mkDriveP(), admin: true }); await sleep(400);
      const wait = [vis(".cnh-sheet"), q(".cnh-tend")?.dataset.stage ?? null, (srv.teamRuns || 0) - runs1];
      return { card, channels, saved, tools, toolsCut, toolsOn, survey, slack, other, broken, left, lost, wait };
    } finally { localStorage.removeItem(KEY2); localStorage.removeItem("lively_team_slack_ack"); document.querySelectorAll(".cnh-celeb").forEach((x) => x.remove()); srv = base(); }
  });
  //  tl3m — 고른 도구를 맡긴 채 화면을 떠났다 돌아왔을 때: 접힌 띠가 아니라 창이 서고, 연결이 끝나거나 건너뛰면 설문이 선다 · 앞의 도구를 다시 시작하지 않는다.
  await step("tl3m", async () => {
    const realSI = window.setInterval;
    window.setInterval = (fn, ms, ...a) => realSI(fn, ms === HUB.NOTE_POLL_MS ? 150 : ms, ...a);
    const celeb = () => !!document.querySelector(".cnh-celeb");
    const until = async (f, n = 400) => { for (let i = 0; i < n && !f(); i++) await sleep(25); await sleep(150); };
    const run = async (finish) => {
      const D = mkDrive(); const steps = []; const start = D.api.start;
      D.api.start = (text, o) => { steps.push(o && o.step ? JSON.parse(JSON.stringify(o.step)) : null); return start(text, o); };
      srv = base(); srv.apps = srv.apps.map((a) => (a.app === "slack" ? APP("slack", "슬랙", "collecting") : a));
      localStorage.removeItem("lively_team_end");
      srv.team = { ...TEAM_ON, slack_app: { installed: true, unified: true } }; srv.teamRunAns = { done: true }; srv.chans = [{ id: "a", label: "#a" }]; srv.chanSet = "a";
      me(true); localStorage.setItem("lively_team_slack_ack", String(location.host) + ":" + String(HUB.state.me.userId || ""));
      await mount("onboarding", { drive: D, admin: true });
      await until(() => q(".cnh-tend"));
      q('.cnh-tend-go[data-act="next"]').click(); await sleep(150);
      const stage = q(".cnh-tend")?.dataset.stage ?? null;
      q('.cnh-ttl-c[data-key="app:notion"]').click(); await sleep(20);
      q('.cnh-tend-go[data-act="next"]').click(); await sleep(600);
      const run = { sheet: vis(".cnh-sheet"), bar: vis(".cnh-qbar"), mini: vis(".cnh-mini"), plan: planNow(), starts: D.start.length };
      await mount("onboarding", { drive: D, admin: true, keepRun: true }); await sleep(300);
      const back = { sheet: vis(".cnh-sheet"), bar: vis(".cnh-qbar"), plan: planNow(), starts: D.start.length };
      if (finish) { collecting("notion"); srv.turn = { step: steps.at(-1), ended: { outcome: "done", label: steps.at(-1) ? steps.at(-1).label : "", why: "", at: 31 }, hold: false, why: "ended" }; window.dispatchEvent(new Event("focus")); }
      else q('.cnh-plan-i[data-key="app:notion"] .cnh-plan-skip')?.click();
      await until(() => q(".cnh-tend") || celeb());
      const after = { sheet: vis(".cnh-sheet"), stage: q(".cnh-tend")?.dataset.stage ?? null, celeb: celeb(), starts: D.start.length };
      return { stage, run, back, after };
    };
    try { return { done: await run(true), skip: await run(false) }; }
    finally { window.setInterval = realSI; localStorage.removeItem("lively_team_end"); localStorage.removeItem("lively_team_slack_ack"); srv = base(); }
  });
  //  tl3f — (#6783 QA 실측 2026-12-25) 도우미에게 맡기지 못해도 온보딩 밖(가져오기)으로 나가지 않는다: 도구는 고른 채로 도구 고르기에 머물고, 리브 칸은 창을 둔 채 다시 맡긴다.
  await step("tl3f", async () => {
    const until = async (f, n = 200) => { for (let i = 0; i < n && !f(); i++) await sleep(25); await sleep(150); };
    const who = () => String(location.host) + ":" + String(HUB.state.me.userId || "");
    const ready = () => {
      srv = base(); srv.apps = srv.apps.map((a) => (a.app === "slack" ? APP("slack", "슬랙", "collecting") : a));
      localStorage.removeItem("lively_team_end"); srv.team = { ...TEAM_ON, slack_app: { installed: true, unified: true } }; srv.chans = [{ id: "a", label: "#a" }]; srv.chanSet = "a";
      me(true); localStorage.setItem("lively_team_slack_ack", who());
    };
    const tool = async (mode, reload) => {
      const D = mkDrive(); ready(); srv.teamRunAns = { done: true };
      await mount("onboarding", { drive: D, admin: true }); await until(() => q(".cnh-tend"));
      q('.cnh-tend-go[data-act="next"]').click(); await sleep(150);
      q('.cnh-ttl-c[data-key="app:notion"]').click(); await sleep(20);
      D.mode = mode; D.delay = 200; q('.cnh-tend-go[data-act="next"]').click(); await until(() => q(".cnh-ttl-n")?.dataset.bad === "true");
      const face = () => ({ sheet: vis(".cnh-sheet"), stage: q(".cnh-tend")?.dataset.stage ?? null, on: qa('.cnh-ttl-c[aria-checked="true"]').map((x) => x.dataset.key), off: q('.cnh-tend-go[data-act="next"]')?.disabled ?? null });
      const held = { ...face(), why: q(".cnh-ttl-n")?.textContent ?? null, toasts: toasts() };
      if (reload) await mount("onboarding", { drive: D, admin: true, keepRun: true });
      const back = reload ? face() : null;
      D.mode = "ok"; q('.cnh-tend-go[data-act="next"]')?.click(); await sleep(700);
      return { held, back, again: [vis(".cnh-sheet"), planNow()] };
    };
    try {
      const noai = await tool("noai"), fail = await tool("throw", true);
      //  앱 추가까지 하고 화면을 새로 연 사람 — 리브 칸이 첫 칸이다. 서버도 도우미도 받지 못했다가 다음 읽기에 서버가 마친다.
      const D = mkDrive("throw"); ready();
      await mount("onboarding", { drive: D, admin: true }); await until(() => D.start.length > 0); await sleep(200);
      const held = { sheet: vis(".cnh-sheet"), plan: planNow(), starts: D.start.length };
      srv.teamRunAns = { done: true }; window.dispatchEvent(new Event("focus")); await until(() => q(".cnh-tend"));
      return { noai, fail, liv: { held, end: [vis(".cnh-sheet"), q(".cnh-tend")?.dataset.stage ?? null] } };
    } finally { localStorage.removeItem("lively_team_end"); localStorage.removeItem("lively_team_slack_ack"); srv = base(); }
  });
  /* ── (#6783) 가입하며 슬랙에 앱을 먼저 추가한 사람 ── */
  const signedUp = () => { srv.team = { ...TEAM_ON, slack_app: { installed: true, signup: true } }; };
  const pctNow = () => Number((vis(".cnh-tpct") ? q(".cnh-tpct b").textContent : "").replace("%", "")) || null;
  const faceNow = () => { const f = teamFace(); return { names: qa(".cnh-tb").map((x) => x.textContent), bar: f.bar, mine: f.mine, n: f.n, end: f.end, pct: pctNow(), sg: vis(".cnh-sg"), plan: planNow() }; };
  const teamRuns = (at) => calls.slice(at).filter((c) => c.post && c.p === "/api/ui/org/team-onboarding/run").map((c) => JSON.parse(c.body));
  await step("tl8first", async () => {
    try { localStorage.removeItem("lively_team_slack_ack"); } catch (_) { /* */ }
    const D = mkDriveP(); srv = base(); srv.claude = false; srv.codex = false; signedUp();   // 슬랙 줄은 아직 옛 값(연결 전)이다
    const at = calls.length;
    await mount("onboarding", { drive: D, admin: true }); await sleep(300); await introGo();
    const pick = { ...faceNow(), cards: pickFace().cards };
    await press(q('.cnh-tpick-c[data-ai="claude"]'), 600); const login = faceNow();
    await mount("onboarding", { drive: D, admin: true, keepRun: true }); await sleep(400); const back = faceNow();   // 화면을 새로 열었다
    await press(q(".cnh-tp:not([hidden]) .cnh-plan-skip"), 600); const skip = faceNow();   // 고른 로그인을 건너뛰어 남은 로그인이 섰다
    srv.teamRunAns = { hang: true };
    srv.codex = true; window.dispatchEvent(new Event("focus")); await sleep(1500);
    const enter = { ...faceNow(), nowT: q(".cnh-now-t")?.textContent ?? null, runs: teamRuns(at), starts: D.start.length };
    srv = base(); return { pick, login, back, skip, enter };
  });
  await step("tl8done", async () => {
    //  다른 기기처럼 누른 기록이 없어도 서버가 마무리한다 — 리브 칸을 AI 에 맡기지 않는다.
    const D = mkDriveP(); srv = base(); srv.claude = false; srv.codex = false; signedUp(); srv.teamRunAns = { done: true, steps: [] };
    const at = calls.length;
    await mount("onboarding", { drive: D, admin: true }); await sleep(300); await introGo();
    await press(q('.cnh-tpick-c[data-ai="codex"]'), 600);
    srv.codex = true; window.dispatchEvent(new Event("focus")); await sleep(2500);
    const r = { end: teamFace().end, names: faceNow().names, runs: teamRuns(at), starts: D.start.length, guides: (srv.authzCalls || []).length };
    //  입사 카드에서 화면을 새로 열었다 — 적어 둔 차례가 없는 기기라 서버의 말로 다시 선다.
    srv.team = { ...srv.team, done: true, mine: true };
    await mount("onboarding", { drive: mkDriveP(), admin: true }); await sleep(1500); r.back = faceNow();
    srv = base(); return r;
  });
  await step("tl8late", async () => {
    //  앱이 열렸을 때는 설치가 아직이다 — 종전 순서로 시작하고, 로그인 도중 설치가 끝나면 하던 로그인은 그대로 두고 다음 전환 때 앱 추가를 건너뛴다.
    const D = mkDriveP(); srv = base(); srv.claude = false; srv.codex = false; srv.team = { ...TEAM_ON, slack_app: { unified: true } };
    const at = calls.length;
    await mount("onboarding", { drive: D, admin: true }); await sleep(300); await introGo();
    await press(q('.cnh-tpick-c[data-ai="claude"]'), 600); const before = { ...faceNow(), login: vis(".cnh-login"), nowT: q(".cnh-now-t")?.textContent ?? null };
    signedUp(); collecting("slack"); await sleep(9200); const mid = { ...faceNow(), login: vis(".cnh-login"), nowT: q(".cnh-now-t")?.textContent ?? null };
    srv.teamRunAns = { done: true, steps: [] };
    const seen = []; const watch = window.setInterval(() => { if (vis(".cnh-sg")) seen.push(1); }, 20);
    srv.claude = true; window.dispatchEvent(new Event("focus")); await sleep(2500); window.clearInterval(watch);
    const r = { before, mid, seen: seen.length, end: teamFace().end, runs: teamRuns(at), starts: D.start.length };
    srv = base(); return r;
  });
  //  tl4 — (#6584 5판) 평소 가져오기의 차례(슬랙 · 노션)는 종전 모양 그대로다: 팀 표시 · 3판 토큰 · 세 칸 막대 · AI 칸이 없다.
  await step("tl4", async () => {
    const D = mkDrive(); srv = base(); await mount("normal", { drive: D });
    await press(tile("app:slack")); await press(tile("app:notion"));
    await press(q(".cnh-sel-go"), 120);
    await press(modal().go, 260);
    const r = { face: teamFace(), steps: qa(".cnh-steps > .cnh-step").length, head: q(".cnh-plan-t")?.textContent ?? null, pick: pickFace(), intro: introFace(), cover: coverFace() };
    srv = base();
    return r;
  });
  //  장면이 다 돌았다 — 남은 타이머를 전부 걷는다. 크롬은 가상 시간 예산(virtualTimeBudget — 75분)을 다 흘려보낸 뒤에야 결과를 내는데,
  //   마지막 장면의 화면이 살아 있으면 그 폴링(차례 · 도우미 말 · 로그인 상태)이 남은 예산 내내 돈다. 장면 수와 무관하게 파일마다 그 값을 치러,
  //   몫을 아무리 나눠도 CI 에서 파일당 40초대였다(2026-12-21 실측: 장면 3개짜리 decline-edge 몫 48초 · team 몫 45초).
  try { if (cur) cur.destroy(); } catch (_) { /* 마지막 판 */ }
  const lastTimer = window.setTimeout(() => {}, 0);
  for (let i = 1; i <= lastTimer; i++) { window.clearTimeout(i); window.clearInterval(i); }
  window.setTimeout = () => 0; window.setInterval = () => 0; window.requestAnimationFrame = () => 0;
  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const page = `<!doctype html><html data-theme="light"><meta charset="utf-8">
${CSS.map((f) => `<link rel="stylesheet" href="${path.basename(f)}">`).join("")}
<style>html,body{margin:0}</style><div id="toasts"></div><pre id="out" style="position:fixed;left:-9999px">PENDING</pre><div id="root"></div>
<script type="text/plain" id="src">${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>window.HUB_PART = ${JSON.stringify(HUB_PART)}; window.hubPartOf = ${hubPartOf.toString()}; window.SHARED_STEPS = ${JSON.stringify(SHARED_STEPS)};</script>
<script>(${PAGE_MAIN.toString()})().catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script>`;
//  (#6509) 가상 시간 예산 — DH 장면들(45초 받침 대기 포함)이 더해져 3,000초를 넘었다. 실제 시간은 20초 안팎이다.
const dom = await dumpDom(chrome, { html: page, serve: true, prefix: "connect-hub-", virtualTimeBudget: 4500000, timeoutMs: 300000, args: ["--window-size=1280,900"], copy: CSS });
const res = readOut(dom);
assert.ok(res.text !== null, `결과를 못 받았다 — ${res.out}`);
const R = JSON.parse(res.text);
assert.ok(!R.fatal, R.fatal);
const got = (k) => { const v = R[k]; assert.ok(v, `${k} — 그 장면까지 못 갔다`); assert.ok(!v.threw, `${k} — 화면이 그 모양이 아니다: ${v.threw}`); return v; };
const HOW = " 옆 브라우저를 직접 조작해서 끝까지 진행하고, 로그인처럼 내가 해야 하는 것만 넘겨 줘.";
const APPROVE_CLAUDE = "라이블리 liv-connect 스킬로 Claude 자료 정리 승인을 해 줘." + HOW;
const APPROVE_CODEX = "라이블리 liv-connect 스킬로 ChatGPT 자료 정리 승인을 해 줘." + HOW;
const GOOGLE_CLAUDE = "라이블리 liv-connect-claude 스킬로 지메일을 Claude 로 연결해 줘." + HOW;   // (#6539) 구글의 Claude 길은 지메일이다
const NOTION_VIA = "라이블리 liv-connect 스킬로 노션을 ChatGPT 로 연결해 줘." + HOW;
const SLACK = "라이블리 liv-connect 스킬로 슬랙 연결해 줘." + HOW, NOTION = "라이블리 liv-connect 스킬로 노션 연결해 줘." + HOW;
//  (#6494) S33~S33c 의 기대값 — 페이지 안 장면(PAGE_MAIN)과 같은 값을 여기서 따로 셈한다(장면이 돌려준 값을 그대로 믿지 않는다).
const SLACK_RELAY = "https://app.lvly.io/oauth/slack/start?state=s&gw=https%3A%2F%2Fws.app.lvly.io";
const SLACK_LOGIN = "https://slack.com/signin?redir=" + encodeURIComponent("/oauth?client_id=1.2&scope=channels%3Ahistory&state=r&granular_bot_scope=1&team=");

t("repo-availability 저장소는 미리보기 앱을 쓰지 않는 웍스에서도 조회하고 등록 줄을 보인다", () => {
  assert.deepEqual(got("repo-availability"), ["uninstalled", "disabled", "active", null].map(status => [status, true, true, true, false]));
});
t("P1 평소 — 한 페이지(AI | 파일 · 쓰던 앱 · 코드 저장소) · 띠 없음 · 겹화살괄호 · 옛 이름 없음", () => {
  const { s, text } = got("p1");
  assert.deepEqual({ title: s.title, adv: s.adv, props: s.props, welcome: s.welcome, panels: s.panels }, { title: "가져오기", adv: "#/context/sources", props: true, welcome: null, panels: ["ai", "files"] });
  //  #6065 시안 — 코드 저장소는 같은 칸 안 작은 이름표 아래에 선다 · (#6539) 관리자가 아니면 데이터베이스 묶음은 없다
  assert.deepEqual([s.gals.map((g) => g.join(":")), s.data, s.chips], [["apps:쓰던 앱"], ["코드 저장소"], ["all", "work", "code"]]);
  assert.equal(s.cols, 4);
  assert.ok(!/[«»]/.test(text) && !/외부 앱 연결/.test(text), text.slice(0, 300));
  assert.equal(s.listShown, true);
});
t("P2 ★ 처음 설정 주소 — 같은 페이지 + 띠 · AI 1 · 앱 연결 1 → [홈으로]", () => {
  const s = got("p2"), n = got("p1").s;
  assert.deepEqual({ ...s, welcome: null, hash: null }, { ...n, welcome: null, hash: null }, "처음 설정 화면과 평소 화면이 띠 말고도 다르다");
  //  #6065 시안 — 처음 설정인데 들어올 때 이미 AI 가 있다 = 지난번에 하다 나간 사람. 띠는 «이어서 해 주세요».
  assert.deepEqual(s.welcome, { t: "이어서 해 주세요", checks: ["done", "cur", "done"], btn: "홈으로", kind: "home", primary: true });
});
t("P3 ★ AI 0 — [나중에 할게요](주 아님) · AI 칸 먼저 · 팀이 이어 둔 앱이 있으면 팀 환영", () => {
  const s = got("p3");
  assert.deepEqual(s.welcome, { t: "팀에 오신 걸 환영해요", checks: ["cur", "", "done"], btn: "나중에 할게요", kind: "later", primary: false });
  assert.equal(s.aiNeed, false); // Device management replaces the old first badge.
});
t("P4 ★ 평소 주소 · 처음 설정이 남은 사람 — 같은 띠가 선다", () => assert.deepEqual(got("p4").welcome, got("p2").welcome));
// ── (#6584) 팀 랜딩 온보딩 ──
const TEAMMATE = "라이블리 liv-connect-slack 스킬의 «슬랙에서 답하는 AI 팀원» 절차대로 슬랙 AI 팀원을 만들어 줘." + HOW + " 끝나면 session_connect_step 의 app 에 «슬랙 AI 팀원» 을 적어 알려 줘.";
t("TL0 ★ 표시 없음 — 처음 설정 화면과 차례가 종전 그대로다(대상 아님 · 옛 서버 · 관리자 아님 · 끝남 · 모르는 꼴)", () => {
  const r = got("tl0"), base = got("p2");
  for (const k of ["off", "old", "member", "done", "junk"]) {
    assert.deepEqual({ ...r[k].s, welcome: null, hash: null }, { ...base, welcome: null, hash: null }, `★ ${k} — 표시가 없는데 처음 설정 화면이 달라졌다`);
    assert.equal(r[k].s.sheet, null, `★ ${k} — 차례가 스스로 섰다`);
    assert.equal(r[k].starts, 0, `★ ${k} — 도우미에게 일을 맡겼다`);
    assert.equal(r[k].asked, 1, `${k} — 온보딩 상태를 한 번 물었다(배선)`);
    assert.equal(r[k].toasts, "", `${k} — 알림이 떴다`);
  }
});
t("TL0n 처음 설정이 아니면 · 맡길 도우미가 없으면(웹) 묻지도 서지도 않는다", () => {
  const r = got("tl0n");
  assert.deepEqual(r.normal, { sheet: null, asked: 0 }, "★ 평소 가져오기에서 팀 랜딩 차례가 섰다");
  assert.deepEqual(r.web, { sheet: null, asked: 0 }, "★ 웹에서 팀 랜딩 차례가 섰다");
});
t("PN1 ★ 개인용 리브 — 첫 카드부터 끝까지 팀 온보딩과 같은 창이고, 장마다 리브가 있다", () => {
  const r = got("pn1");
  assert.deepEqual(r.seen.map((x) => x && x.at), ["intro", "pick", "Claude에 로그인해 주세요", "ask", "making", "accept", "code", "end"]);
  for (const x of [...r.seen, r.reload, r.slack, r.ready]) {
    assert.equal(x.team, "true", `★ ${x.at} — 팀 온보딩의 창 모양이 아니다`); assert.equal(x.cover, "true", `★ ${x.at} — 뒤를 덮지 않는다`);
    assert.ok(x.liv >= 1, `★ ${x.at} — 리브가 없다`); assert.equal(x.name, "내 슬랙에서 리브와 일하기", `${x.at} — 창 이름이 앞뒤 장과 다르다`);
  }
  assert.deepEqual(r.prepare, ["prepare:claude:true"], "★ 동의를 실어 한 번만 준비한다");
  assert.equal(r.reload.at, "Claude에 로그인해 주세요", "★ 로그인 도중 새로고침하면 개인용 온보딩이 사라진다");
  assert.match(r.slack.at, /슬랙/, "로그인 뒤 슬랙 대화 차례가 아니다"); assert.match(r.ready.at, /준비를 마쳤어요/);
  assert.equal(r.code, "LIV-0123456789ABCDEF0123"); assert.equal(r.conf, true, "방금 끝났는데 색종이가 없다");
  assert.deepEqual(r.end, { sheet: false, finished: 1, celeb: false, run: null, cover: false }, "★ [시작하기] 뒤에 처음 설정이 끝나지 않거나 다른 창이 겹친다");
});
t("PN5 개인용 웹에서도 설치 없이 AI 로그인, 슬랙 연결, 초대 동의까지 이어진다", () => {
  const r = got("pn5");
  assert.equal(r.intro, "intro");
  assert.equal(r.login, "Claude에 로그인해 주세요");
  assert.equal(r.link.href, "https://claude.ai/settings/connectors");
  assert.ok(r.link.visible);
  assert.match(r.link.rel, /noopener/);
  assert.match(r.ready, /준비를 마쳤어요/);
  assert.equal(r.invite, "ask");
  assert.ok(r.beforeButtons, "동의하기 전에 공유 범위를 확인할 수 있다");
  assert.match(r.sharing, /동료의 글/); assert.match(r.sharing, /앱 정보/);
  assert.match(r.sharing, /활동 로그에서 앱 이름과 설치한 사람의 이름, 이메일, 설치 시각/);
  assert.match(r.visibility, /계정 서버.*질문과 답변.*제안문.*암호화.*한 시간/);
  assert.match(r.visibility, /실행을 요청하면.*사본.*요청 시점부터.*최대 한 시간/);
  assert.match(r.visibility, /제안 종류와 근거 글 번호.*두 시간/);
  assert.match(r.visibility, /승인 담당 채널/); assert.match(r.visibility, /비공개 대화도 내보내기/);
});
t("PN2 ★ 건너뛰어도 가져오기 화면이 드러나지 않는다 — 같은 창에서 다시 고른다", () => {
  const r = got("pn2");
  assert.ok(r.skipped, "★ 창이 사라졌다"); assert.match(r.skipped.at, /아직 연결을 마치지 않았어요/); assert.equal(r.skipped.sad, true); assert.equal(r.again.at, "pick");
});
t("PN3 ★ 막히면 까닭과 할 일을 말한다 — 시무룩한 리브 · 오류 뒤 다시 누르기 · 못 마쳤으면 창이 남는다", () => {
  const r = got("pn3");
  assert.deepEqual(["failed", "unavailable", "blocked"].map((k) => [r[k].at, r[k].sad]), [["failed", true], ["off", true], ["stopped", true]]);
  assert.equal(r.err, "연결 상태를 확인하지 못했어요. 잠시 후 다시 시도해 주세요."); assert.equal(r.retry, "making"); assert.equal(r.stay, "end");
});
t("PN7 슬랙에서 확인한 계정과 실제 채널명을 표시하고 코드 입력 없이 완료한다", () => {
  assert.deepEqual(got("pn7"),{ alternate:"https://qa.test/auth/slack?liv-receiver=1",mail:true,to:true,explained:true,used:"verified",accept:true,done:"end",paste:false });
});
t("PN8 로그인 뒤 직접 고른 채널만 동의하고 새로고침해도 초대를 보내지 않는다",()=>{
  assert.deepEqual(got("pn8"),{login:"Claude에 로그인해 주세요",connected:"rooms",before:0,settings:"https://claude.ai/settings/connectors",retry:true,none:true,listed:2,
    privateSeen:true,matching:1,enabled:true,invite:"ask",selected:[1],back:"ask",automatic:0});
});
t("PN9 이미 연결된 ChatGPT에서도 슬랙의 두 채널을 선택하고 다시 확인한다",()=>{
  assert.deepEqual(got("pn9"),{go:"rooms",settings:"https://chatgpt.com/#settings/Connectors",cadence:true,dest:"ask",ids:[1,3],change:"rooms",checked:2});
});
t("PN10 기기 인증 실패 때 이전 번호를 지우고 재시도하거나 AI를 다시 고를 수 있다",()=>{
  assert.deepEqual(got("pn10"),{shown:true,hidden:true,cleared:true,expired:true,again:true,prev:"pick",combo:true,oldLink:false,otherOrigin:false});
});
t("PN21 저장을 막아도 시작하고, 확인 중에도 누른 단추를 처리하며 연결 상태를 모를 때 수집을 중단할 수 있다",()=>{
  assert.deepEqual(got("pn21"), {start:"pick", polling:true, during:"code", after:"code", fallback:true});
});
t("PN20 복사가 거부되면 현재 칸에서 직접 복사하고 번호를 바꾸거나 만료되면 이전 칸을 비운다",()=>{
  assert.deepEqual(got("pn20"),{early:0,wrote:2,chosen:true,guide:true,manual:true,fresh:true,emptied:true},JSON.stringify(got("pn20")));
});
t("PN18 ChatGPT가 앞선 코드를 거절해도 서버 만료를 기다리지 않고 본인이 새 코드를 받을 수 있다",()=>{
  assert.deepEqual(got("pn18"),{early:false,guide:true,ready:true,fresh:true,again:1,restart:true,expired:false,old:false},JSON.stringify(got("pn18")));
});
t("PN11 로그인 전 새로 열면 이유와 AI 선택을 보여주고 가입을 진행하지 않는다",()=>{
  assert.deepEqual(got("pn11"),{screen:"pick",reason:true,attempts:0});
});
t("PN19 승인 기록이 늦고 한 번 끊겨도 자동으로 이어 가며 그 사이 직접 바꾼 AI를 유지한다",()=>{
  assert.deepEqual(got("pn19"),{start:"pick",after:"rooms",restarts:0,held:true,other:true,retried:true},JSON.stringify(got("pn19")));
});
t("PN17 새 창에서 승인한 AI만 이어 가며 다시 고르기를 누르면 자동으로 넘어가지 않는다",()=>{
  assert.deepEqual(got("pn17"),{start:"pick",other:"pick",pc:"pick",done:"rooms",correct:true,attempts:0,
    manual:"pick",claude:"rooms",more:0,changed:"pick",unknown:"pick",blocked:true,restored:"rooms"},JSON.stringify(got("pn17")));
});
t("PN12 사용 중인 채널과 알림 조건을 유지하며 읽을 대화만 바꾸고 해제 재시도를 구별한다",()=>{
  assert.deepEqual(got("pn12"),{edit:"rooms",checked:1,info:true,saved:"end",chosen:[1],again:false,recovery:true});
});
t("PN13 웹에서 로그인 도중 창을 새로 열어도 승인용 코드를 자동으로 다시 요청하지 않는다",()=>{
  assert.deepEqual(got("pn13"),{recorded:true,at:"pick",again:0,recovery:true},JSON.stringify(got("pn13")));
});
t("PN16 본인이 선택한 회사만 초대 확인 화면으로 바로 연결하고 다른 기기에서 찾는 법도 알려 준다",()=>{
  assert.deepEqual(got("pn16"),{href:"https://app.slack.com/client/T98765432/activity-inbox",manual:true,
    safe:true,alt:true,foreign:false,mail:false,missing:false,unverified:false,clear:true},JSON.stringify(got("pn16")));
});
t("PN15 초대 전에도 자료 수집을 멈추고 전송 여부가 불확실할 때 기존 초대를 확인한다",()=>{
  assert.deepEqual(got("pn15"),{states:["stopped","stopped","stopped"],retry:true},JSON.stringify(got("pn15")));
});
t("PN14 수락한 회사 슬랙의 리브 채널만 열고, 초대 중이거나 주소를 확인하지 못하면 링크를 주지 않는다",()=>{
  assert.deepEqual(got("pn14"),{href:"https://slack.com/app_redirect?channel=C12345678&team=T98765432",label:"슬랙에서 리브 열기",privateLink:true,fallback:true,first:true,wrong:false,waiting:false,absent:false},JSON.stringify(got("pn14")));
});
t("PN6 웹 재방문에서 개인용만 초대를 이어가거나 연결을 해제한다", () => {
  assert.deepEqual(got("pn6"), { clicks: 1, hidden: true, quiet: true, resume: "accept", cut: true, closed: true });
});
t("PN4 ★ 개인용으로 가입하지 않은 사람에게는 창도 단추도 없다 · 평소에는 단추로만 연다", () => {
  const r = got("pn4");
  assert.equal(r.off.sheet, false, "★ 다른 사람에게 개인용 창이 떴다"); assert.equal(r.off.btn, false); assert.ok(r.off.calls > 0, "묻지도 않았다(배선)");
  assert.equal(r.quiet, false, "평소 화면에 창이 저절로 떴다"); assert.equal(r.managed.at, "end"); assert.equal(r.managed.conf, false, "다시 열 때마다 축하한다");
  assert.equal(r.managed.close, true); assert.equal(r.shut, true); assert.equal(r.finished, 0, "★ 관리 창을 닫았는데 처음 설정을 건드렸다");
});
t("TL1 ★ 표시 켬 · AI 로그인 없음 — AI 로그인 → 슬랙 → 슬랙 AI 팀원 차례로 창이 열린다", () => {
  const r = got("tl1");
  assert.deepEqual(r.plan.map((x) => x.split(":").slice(0, 2).join(":")), ["login:claude", "login:codex", "app:slack", "agent:slack"], "★ 차례가 AI 로그인 → 슬랙 → AI 팀원이 아니다");
  assert.equal(r.plan[0], "login:claude:turn", "로그인 칸은 사람 차례다"); assert.deepEqual(r.plan.slice(1).map((x) => x.split(":")[2]), ["wait", "wait", "wait"]);
  assert.equal(r.sheet, true, "창이 열리지 않았다");
  assert.equal(r.starts, 0, "★ AI 로그인 전에 도우미에게 일을 맡겼다");
  //  (#6584 5판 · 원준 2026-12-21 «클로드 코덱스 고르는 창도 없고») 로그인 칸보다 먼저 AI 계정을 고른다 — 고르기 전에는 로그인 칸이 서지 않는다.
  assert.match(r.nowT, /AI 계정을 골라 주세요/, "★ 첫 칸이 AI 계정 고르기가 아니다");
  assert.deepEqual(r.pick, { on: true, cards: ["claude", "codex"], login: false, tab: null, code: false, back: null, skip: false, subs: 0, sheetPick: "true" }, "★ 할 일 줄에 작은 부제가 남았다(원준 2026-12-23)");
  //  (#6584 5판 · 원준 2026-12-21 «할 일이 너무 많아 보인다») 사람 몫은 두 줄(AI 계정 연결 · 슬랙에 Lively 앱 추가) — 로그인 칸 둘은 한 줄로 서고, AI 팀원은 AI 칸의 칩이다.
  assert.deepEqual(r.face, { team: "true", ds3: true, name: "슬랙에 리브 초대하기", bar: ["now", "todo", "todo"], mine: ["AI 계정 연결", "슬랙에 Lively 앱 추가"], n: "0 / 2",
    ai: "wait", aiT: "나머지는 리브가 합니다", chips: ["wait", "wait", "wait"], end: null });
});
t("TL2 표시 켬 · AI 로그인됨 — 슬랙 → 슬랙 AI 팀원 · 첫 말은 슬랙 연결", () => {
  const r = got("tl2");
  assert.deepEqual(r.plan, ["app:slack:doing", "agent:slack:wait"]);
  assert.deepEqual(r.start, [SLACK], "★ 슬랙 연결보다 AI 팀원을 먼저 맡겼다");
  //  로그인이 이미 돼 있으면 그 줄은 끝난 줄로만 선다(차례 칸 없음) — 셈은 1 / 2 에서 시작한다.
  assert.deepEqual([r.face.bar, r.face.mine, r.face.n, r.face.ai], [["done", "now", "todo"], ["AI 계정 연결", "슬랙에 Lively 앱 추가"], "1 / 2", "wait"]);
});
t("TL3 ★ 슬랙이 이미 이어져 있으면 AI 팀원 칸만 — 그 절차를 맡기고, 서버가 끝남으로 답할 때만 칸이 끝난다", () => {
  const r = got("tl3");
  assert.deepEqual(r.first.plan, ["agent:slack:doing"]);
  assert.deepEqual(r.first.start, [TEAMMATE], "★ AI 팀원 칸의 지시문");
  assert.equal(r.first.step.label, "슬랙 AI 팀원", "칸 이름 — 도우미가 session_connect_step 에 적는 이름과 같다");
  assert.equal(r.first.nowT, "리브가 슬랙에 들어오는 중");
  assert.deepEqual(r.notYet.plan, ["agent:slack:doing"], "★ 서버의 온보딩이 끝나지 않았는데 칸을 끝냈다");
  assert.deepEqual(r.done.plan, [], "★ 끝 화면에 한 일의 목록이 남았다(6판 — 목록 대신 사원증)");
  assert.deepEqual([r.done.end.card.stage, r.done.end.card.card, r.done.end.card.name, r.done.end.card.pct, r.done.end.card.notice], ["card", true, "리브", false, false], "★ 서버가 끝남으로 답했는데 사원증이 서지 않았다");
  //  (원준 2026-12-23 «우리 채널 고르기 걸음 있어 · 도구 고르기도 만들어 놨잖아») 사원증 → 채널 → 도구 → 설문.
  assert.deepEqual(r.done.end.ch, { stage: "channels", n: "5개 선택", all: "true", on: ["공지", "고객문의", "개발", "개발-배포", "마케팅"], shown: 5, off: false }, "★ 사원증 다음이 채널 고르기가 아니다");
  assert.deepEqual([r.done.end.chFind.shown, r.done.end.chFind.on], [2, ["공지", "고객문의", "마케팅"]], "★ 검색 중의 [모두] 가 안 보이는 줄까지 바꿨다");
  assert.deepEqual([r.done.end.chNone.on, r.done.end.chNone.off], [[], true], "★ 하나도 안 골랐는데 [계속] 이 눌린다");
  assert.deepEqual(r.done.end.chErr, { stage: "channels", err: true, skip: true, off: false }, "★ 저장이 막혔는데 넘어갔거나 빠져나갈 길이 없다");
  assert.deepEqual(r.done.end.chSaved, { enabled: true, channels: "공지 고객문의" }, "★ 고른 채널이 저장되지 않았다");
  assert.deepEqual([r.done.end.tools.stage, r.done.end.tools.words, r.done.end.tools.more, r.done.end.tools.off], ["tools", 3, false, true], "★ 도구가 갈래(쓰던 앱 · 코드 저장소 · 데이터베이스)로 나뉘어 있지 않다");
  //  (#6911 · 원준 2026-12-27 «공간 여백 저렇게 많은데 더보기로 숨겨») 다 들어가는 창(이 시험은 1280×900)에서는 모두 보인다. [더 보기] 는 작은 창에서만 선다.
  assert.ok(r.done.end.tools.shown.length > 8 && r.done.end.tools.shown.includes("app:slack"), "★ 큰 창에서 도구를 숨겼다: " + r.done.end.tools.shown);
  assert.equal(r.done.end.tools.heights, 1, "★ «연결됨» 이 붙은 칸의 높이가 다르다");
  //  (#6894 9번) 고를 수 없는 칸은 저마다 까닭을 말하고, 그 글이 칸에서 잘리지 않는다.
  assert.deepEqual(r.done.end.offs.find((x) => x[0] === "code:other"), ["code:other", "나중에 연결할 수 있어요", true], "★ 다른 Git 저장소 칸이 못 고르는 까닭을 말하지 않는다");
  assert.deepEqual(r.done.end.offs.filter((x) => !x[1] || !x[2] || x[1] === "저장소"), [], "★ 까닭 없이 흐린 칸이 있다(또는 글이 잘렸다)");
  assert.deepEqual([r.done.end.toolPick.on, r.done.end.toolPick.off], [["app:notion"], false]);
  //  (원준 2026-12-23) 고른 도구는 같은 창에서 이어 연결한다 — 앞의 차례(리브 칸)는 끝난 채 두고 도구의 줄만 보인다. 끝나면 설문이다(사원증부터 다시 돌지 않는다).
  assert.equal(r.done.end.connectT, "연결하기");
  assert.deepEqual(r.done.end.run, { plan: ["app:notion:doing"], team: "true", fin: "false", tend: false, sheet: true, name: "리브가 쓸 도구 연결하기", bars: ["done", "done", "done", "now"], list: "연결할 도구", starts: 2 }, "★ 고른 도구를 이 창에서 이어 연결하지 않는다");
  assert.deepEqual([r.done.end.spotRun, r.done.end.spotDone], [["tools", ["app:notion"]], ["survey", []]], "★ 도구를 연결하다 새로고침하면 고른 도구가 사라지거나, 다 끝난 뒤에도 도구 고르기로 되돌아간다");
  assert.deepEqual(r.done.end.toasts, [], "★ 온보딩 창이 펴져 있는데 «연결됨» 알림이 떠 단추를 덮는다");
  assert.deepEqual(r.done.end.lastBtns, ["슬랙 열기", "라이블리로 가기"], "★ 마지막 장의 단추");
  assert.deepEqual(r.done.end.slackOnly, { stage: "slack", hash: "#/context", posts: 0, href: "https://slack.com/app_redirect?app=A1&team=T1", target: "_blank" }, "★ [슬랙 열기] 를 눌렀는데 슬랙 대신 이 화면이 넘어갔다");
  assert.deepEqual(r.done.end.home, { hash: "#/", posts: 1, party: false, bare: false }, "★ [라이블리로 가기] 뒤에 축하 창이나 가져오기 화면을 거친다");
  assert.equal(r.done.end.survey.stage, "survey"); assert.equal(r.done.end.survey.opts.length, 12); assert.deepEqual(r.done.end.before, [], "고르기 전에는 보내지 않는다");
  assert.deepEqual(r.done.end.sent, ["linkedin"], "★ 고른 유입 경로를 한 번 보낸다");
  assert.deepEqual([r.done.end.slack.stage, r.done.end.after], ["slack", "slack"], "설문 뒤 슬랙에서 부르기(무료 제공량 장은 뺐다 — 원준 2026-12-22) · 다시 그려도 그 자리");
  assert.doesNotMatch(r.done.toasts, /슬랙에 리브가 들어왔어요/, "사원증이 선 창에 같은 말을 한 번 더 띄웠다 — 그 알림이 다음 단추를 덮는다");
  assert.equal(r.done.starts, 1, "끝난 뒤 같은 일을 또 맡겼다");
  assert.deepEqual([r.first.face.bar, r.first.face.n, r.first.face.ai, r.first.face.aiT, r.first.face.chips], [["done", "done", "now"], "2 / 2", "doing", "리브가 슬랙에 들어오는 중", ["now", "wait", "wait"]]);
  assert.deepEqual([r.done.face.bar, r.done.face.ai, r.done.face.chips, r.done.face.end], [["done", "done", "done"], null, [], r.done.face.end]);
  assert.match(r.done.face.end, /^축하합니다! 리브가 .+에 입사했어요$/);
});
t("TL3C ★ 채널을 이미 정했거나 내 슬랙 로그인이 없으면 묻지 않는다 · 못 읽으면 다시 불러오거나 건너뛴다 · 모두면 범위를 비워 저장한다", () => {
  const r = got("tl3c");
  assert.deepEqual([r.set.stage, r.noLogin.stage], ["tools", "tools"], "★ 고를 것이 없는데 채널 고르기가 섰다");
  assert.deepEqual(r.fail, { stage: "channels", bad: "true", retry: true, skip: true }, "★ 목록을 못 읽었는데 조용히 넘어갔다");
  assert.deepEqual(r.again, { stage: "channels", rows: 2 });
  assert.deepEqual(r.saved, [{ enabled: true, channels: "" }], "★ 모두 골랐으면 범위를 비워 저장한다");
  assert.deepEqual([r.afterSkip, r.last], ["survey", { stage: "slack", go: "슬랙 열기" }], "도구를 고르지 않으면 평소의 마지막 장이다");
  assert.equal(r.reopened, "survey", "★ 도구 연결을 시작한 뒤 창을 다시 열었는데 사원증부터 다시 돈다");
});
t("TL0R ★ 켜질 때 서버가 잠깐 실패해도 팀 온보딩 창이 선다 — 가져오기 화면으로 나가지 않는다 · 옛 서버와 그 밖의 사람은 종전 그대로", () => {
  const r = got("tl0r");
  assert.equal(r.fine.sheet, true); assert.equal(r.fine.asks, 1);
  assert.deepEqual([r.team.sheet, r.team.plan], [true, r.fine.plan], "★ 상태를 한 번 못 읽었다고 가져오기 화면에 남았다");
  assert.deepEqual([r.status.sheet, r.status.plan], [true, r.fine.plan], "★ AI 계정을 못 읽은 채 로그인 칸이 빠진 차례를 세웠다");
  assert.deepEqual([r.old.sheet, r.old.asks], [false, 1], "옛 서버에 되풀이해 묻는다");
  assert.deepEqual([r.other.sheet, r.other.asks], [false, 1], "팀 온보딩이 아닌 사람에게 되풀이해 묻는다");
  assert.deepEqual([r.unknown.sheet, r.unknown.plan], [true, r.fine.plan], "★ 서버가 아직 모른다고 답했는데 가져오기 화면에 남았다(원준 QA 2026-12-28)");
  assert.deepEqual([r.unknownMe.sheet, r.unknownMe.plan], [true, r.fine.plan], "★ 내 정보에 표시를 못 받았다고 온보딩이 서지 않았다");
  assert.deepEqual([r.notTeam.sheet, r.notTeam.asks], [false, 1], "대상이 아니라는 답을 받고도 되풀이해 묻는다");
});
t("TL3W ★ 앱의 기본 창 높이에서도 사원증 · 도구 · 설문 · 슬랙 장이 스크롤되지 않는다", () => {
  const r = got("tl3w"); assert.equal(r.length, 12);
  for (const [stage, h, on, over] of r) { assert.ok(on, `${stage} 장이 서지 않았다`); assert.equal(over, 0, `★ ${stage} 장이 높이 ${h}px 창에서 ${over}px 넘친다`); }
});
t("TL3E ★ 끝 흐름의 어느 장에서 새로고침해도 같은 장이 같은 선택으로 선다 · 남의 자리와 깨진 글은 버린다 · 끝내면 지운다", () => {
  const r = got("tl3e"); const f = (stage, ch = [], tl = [], rows = false) => ({ stage, ch, tl, rows });
  assert.deepEqual(r.card, f("card"));
  assert.deepEqual(r.channels, f("channels", ["a", "c"]), "★ 새로고침하자 채널 고르기에서 튕기거나 고른 것이 풀렸다");
  assert.deepEqual(r.saved, { enabled: true, channels: "a c" }, "★ 되살린 선택과 다른 채널을 저장했다");
  assert.deepEqual(r.tools, f("tools", [], ["app:notion"], true), "★ 새로고침하자 도구 고르기에서 튕기거나 고른 것이 풀렸다");
  assert.deepEqual(r.toolsCut, { stage: "tools", same: true, tl: ["app:notion"], left: 0 }, "★ 새로고침하다 앱 상태 답이 한 번 끊기자 도구 목록이 예비 이름으로 바뀌었다");
  assert.deepEqual(r.toolsOn, { ...f("tools", [], [], true), off: true }, "★ 이미 연결된 도구를 다시 연결하려 한다");
  assert.deepEqual([r.survey, r.slack], [f("survey"), f("slack")], "★ 새로고침하자 사원증부터 다시 돈다");
  assert.deepEqual([r.other.stage, r.broken.stage], ["card", "card"]);
  assert.equal(r.left, null, "★ 끝낸 뒤에도 자리가 남았다");
  assert.deepEqual(r.lost, { spot: ["survey", true, 0, 0], mine: ["card", true, 0, 0], guest: [null, false, 0, 0] }, "★ 차례를 잃은 본인이 끝 흐름을 못 보거나, 나중에 온 사람에게 섰거나, 끝난 일을 다시 맡겼다");
  assert.deepEqual(r.wait, [true, null, 1], "★ 리브가 들어오는 동안 새로 연 화면에 가져오기가 드러난다");
});
t("TL3F ★ 연결을 맡기지 못해도 온보딩 창이 닫히지 않는다 — 고른 도구를 켠 채 까닭을 말하고 다시 누를 수 있다 · 리브 칸은 다음 읽기에 이어진다", () => {
  const r = got("tl3f"); const on = { sheet: true, stage: "tools", on: ["app:notion"], off: false };
  assert.deepEqual(r.noai.held, { ...on, why: "리브가 쓸 AI 계정을 확인하지 못했습니다. 연결하기를 다시 누르거나 건너뛰기를 누르세요.", toasts: "" }, "★ 서버가 AI 가 없다고 하자 온보딩 밖으로 나갔거나 고른 것이 사라졌다");
  assert.deepEqual(r.fail.held, { ...on, why: "도구 연결을 시작하지 못했습니다. 연결하기를 다시 누르거나 건너뛰기를 누르세요.", toasts: "" }, "★ 서버가 실패하자 온보딩 밖으로 나갔거나 고른 것이 사라졌다");
  assert.deepEqual(r.fail.back, on, "★ 실패한 뒤 새로고침하자 고른 것이 사라졌다");
  assert.deepEqual([r.noai.again, r.fail.again], [[true, ["app:notion:doing"]], [true, ["app:notion:doing"]]], "★ 다시 눌러도 연결이 시작되지 않는다");
  assert.equal(r.liv.held.sheet, true, "★ 리브 칸을 맡기지 못하자 가져오기 화면이 드러났다");
  assert.deepEqual(r.liv.end, [true, "card"], "★ 서버가 돌아왔는데 리브 칸이 이어지지 않는다");
});
t("TL2UNIFIED 관리자가 앱 추가를 눌러야 자료와 대화를 한 번에 신청한다", () => {
  const r = got("tl2unified");
  assert.deepEqual(r.requests, [["/api/ui/org/messenger/install", { with_data: true }]]);
  assert.equal(r.before, 0); assert.equal(r.pages, 0); assert.deepEqual(r.outs, [SLACK_RELAY.replace("slack/start", "slack-agent/start")], "★ 통합 설치가 평소 브라우저에서 열리지 않는다");
  assert.doesNotMatch(r.consent, /가입하지 않은|게스트|회사 자료/, "★ 원준이 지운 안내 문장이 앱 추가 화면에 남았다(2026-12-25)");
  assert.doesNotMatch(r.pic.split("\n").filter(Boolean).reduce((t, l) => t.replace(l, ""), r.consent), /승인하지 않은|심사/, "«승인하지 않은 앱» 을 그림 밖에서 따로 설명한다(원준 2026-12-22)");
  //  (원준 2026-12-23 «82번에 대한 안내를 해줘») 먼저 만나는 로그인 화면부터 차례대로 — 왼쪽 로그인 · 오른쪽 허용. 워크스페이스 주소를 찾으라고 하지 않는다.
  assert.doesNotMatch(r.consent, /워크스페이스 ?(?:URL|주소)/i);
  assert.doesNotMatch(r.consent, /채널을 고/, "앱 추가 뒤 채널을 고른다고 말한다");
});
//  ── (#6584 · 원준 2026-12-22 «슬랙 앱 추가만 하는 걸로») 엣지 표 ──
//   TL2D1  이 기기에서 앱 추가를 눌렀다 · 서버가 끝냈다      → AI 에 맡기지 않는다(start 0) · 도구를 { external_ack:true } 로 한 번 · 끝 화면
//   TL2D2  누른 기록이 없다(다른 기기 · 지움)               → 도구를 부르지 않는다 · AI 가 맡아 안내하고 묻는다
//   TL2D3  앱이 아직 설치되지 않았다                        → 도구를 부르지 않는다 · AI 가 맡는다
//   TL2D4  서버가 거절했다 · 끝나지 않았다고 답했다         → 끝났다고 하지 않는다 · AI 가 이어 받는다
t("TL2D1 앱 추가를 누르면 리브 칸은 AI 에 맡기지 않고 서버가 마무리한다", () => {
  const r = got("tl2direct").ok;
  assert.equal(r.acked, true, "★ 앱 추가를 누른 것이 적히지 않는다");
  assert.deepEqual(r.runs, [{ external_ack: true }], "★ 온보딩 도구를 채널 없이 한 번 부르지 않는다");
  assert.equal(r.starts, 0, "★ 리브 칸을 AI 에 맡겼다 — 채널 고르기 · 초대 물음이 다시 선다");
  assert.match(String(r.end), /^축하합니다! 리브가 .+에 입사했어요$/, "★ 끝 화면이 서지 않았다");
  assert.doesNotMatch(r.toasts, /슬랙에 리브가 들어왔어요/, "사원증이 선 창에 같은 말을 한 번 더 띄웠다");
});
t("TL2D2 앱 추가를 누른 기록이 없으면 동의를 대신 보내지 않는다", () => {
  const r = got("tl2direct").forgot;
  assert.deepEqual([r.runs, r.starts], [[], 1], "★ 앱 추가를 누르지 않은 사람의 동의를 보냈다");
  assert.deepEqual(r.plan.filter((x) => /^agent:slack/.test(x)), ["agent:slack:doing"]);
});
t("TL2D3 앱이 설치되지 않았으면 도구를 부르지 않고 AI 가 맡는다", () => {
  const r = got("tl2direct").notInstalled;
  assert.deepEqual([r.runs, r.starts], [[], 1]);
});
t("TL2D4 서버가 거절하거나 끝나지 않았다고 하면 끝났다고 하지 않는다", () => {
  for (const k of ["refused", "half"]) {
    const r = got("tl2direct")[k];
    assert.deepEqual([r.runs.length, r.starts, r.end], [1, 1, null], `★ ${k} — 끝나지 않았는데 끝 화면이 섰다`);
    assert.deepEqual(r.plan.filter((x) => /^agent:slack/.test(x)), ["agent:slack:doing"]);
  }
});
t("TL2APP ★ 슬랙 앱 추가는 평소 브라우저에서 연다 — 안내가 서고 · 이 창의 브라우저 칸은 없고 · 실제 연결된 뒤에만 다음으로 간다", () => {
  const r = got("tl2app");
  assert.deepEqual(r.before, { on: true, phase: "ask", go: "슬랙에 추가하기", more: [], frame: false, nowT: "슬랙에 Lively를 추가해 주세요", calls: 0, pages: 0, starts: 0 }, "★ 누르기 전에 주소를 받거나 화면을 열었다");
  assert.deepEqual(r.open, { on: true, phase: "wait", go: null, more: ["이전", "브라우저 다시 열기"], frame: false, nowT: "브라우저에서 허용을 누르세요", outs: [SLACK_RELAY], pages: 0, calls: ["slack"], extra: 0 }, "★ 평소 브라우저가 아니라 이 창에서 열렸다");
  assert.deepEqual(r.again, [SLACK_RELAY], "다시 열기가 브라우저를 다시 열지 않는다");
  assert.equal(r.unverified, 0, "★ 연결되기 전에 다음 일을 시작했다");
  assert.deepEqual(r.after, { on: false, calls: 2, start: [TEAMMATE], plan: ["app:slack:done", "agent:slack:doing"] }, "★ 앱으로 돌아왔는데 다음 단계로 넘어가지 않았다");
});
t("TL2CANCEL ★ 허용하지 않고 돌아오면 안내에 남아 다시 열 수 있다 — 이 앱 안에서 여는 길은 없다", () => {
  const r = got("tl2cancel");
  assert.deepEqual([r.back.on, r.back.phase, r.back.more, r.back.frame, r.back.pages, r.back.starts, r.back.inapp], [true, "wait", ["이전", "브라우저 다시 열기"], false, 0, 0, 0]);
  assert.deepEqual(r.again, [SLACK_RELAY]);
});
t("TL2ERR 승인 주소를 못 받으면 안내에 까닭과 다시 시도가 서고, 다시 누르면 평소 브라우저로 나간다", () => {
  const r = got("tl2err");
  assert.deepEqual([r.err.on, r.err.phase, r.err.go, r.err.left, r.err.none], [true, "ask", "다시 시도하기", false, []]);
  assert.match(r.err.err, /아직 준비되지 않았어요/);
  assert.deepEqual([r.strange.outs, r.strange.go, r.strange.pages, r.strange.err.length > 5], [[], "다시 시도하기", 0, true], "★ 슬랙이 아닌 주소를 열었거나 까닭이 없다");
  assert.deepEqual([r.outs, r.phase, r.errGone, r.pages], [[SLACK_RELAY], "wait", true, 0]);
});
t("TL2SKIP ★ 팀 차례의 슬랙 앱 추가는 건너뛸 수 없다", () => {
  assert.deepEqual(got("tl2skip"), { turn: ["app:slack:turn", "agent:slack:wait"], row: true, skips: 0 });
});
t("TL2NOAI ★ AI 로그인을 모두 건너뛰면 슬랙 추가 화면의 말이 서로 어긋나지 않는다 — 알림 없음 · 왼쪽 리브 칸이 필요한 것을 말한다(#6894)", () => {
  assert.deepEqual(got("tl2noai"), { turn: ["login:claude:skip", "login:codex:skip", "app:slack:turn", "agent:slack:skip"], toast: "", liv: "AI 계정을 연결하면 리브를 초대할 수 있어요", inside: true, go: true });
});
t("TL2NEED ★ AI 계정 없이 끝나면 «가져오기를 마쳤어요» 대신 할 일을 말하고, 단추 하나로 AI 계정 고르기 → 로그인 → 리브 초대까지 이어진다(#6894 1번)", () => {
  const r = got("tl2need");
  const face = { t: "슬랙에 Lively를 추가했어요", s: "리브를 쓰려면 Claude나 ChatGPT에 로그인해 주세요.", btns: ["AI 계정 연결하기", "닫기"], only: true, fits: true, old: false };
  assert.equal(r.early, null, "슬랙 앱을 추가하기 전에 끝 화면이 섰다");
  assert.deepEqual([r.end, r.starts, r.kept], [face, 0, true], "★ 끝 화면의 글 · 단추가 다르거나 다시 그리며 갈렸다");
  assert.deepEqual(r.pick, { on: true, cards: ["claude", "codex"], gone: true }, "★ [AI 계정 연결하기] 가 고르기를 열지 않는다");
  assert.deepEqual(r.back, { need: true, intro: false }, "★ 고르기의 [이전] 이 끝 화면으로 돌아가지 않는다");
  assert.deepEqual(r.login, ["login:claude:turn", "login:codex:wait", "app:slack:done", "agent:slack:wait"]);
  assert.deepEqual(r.joined, { card: true, runs: 1 }, "★ 로그인한 뒤 리브 초대로 이어지지 않는다");
  assert.deepEqual(r.reload, face, "★ 새로고침하면 끝 화면이 사라진다");
  assert.deepEqual(r.elsewhere, { card: true, need: false }, "★ 다른 화면에서 AI 계정을 연결하고 돌아와도 로그인해 달라고 한다");
  assert.deepEqual(r.signup.face, face, "가입하며 슬랙에 추가한 사람의 끝 화면이 다르다");
  assert.deepEqual(r.close, { ask: false, done: 1, hash: "#/" }, "★ [닫기] 가 같은 것을 또 묻거나 홈으로 가지 않는다");
});
//  ── (#6584 5판) AI 계정 고르기 · 평소 브라우저 로그인 — 엣지 표 ──
//   TL1i  첫 카드가 고르기보다 먼저 선다 — 손 흔드는 리브 · 한 문장 · 단추 하나 · 왼쪽 칸 없음 · 로그인 요청 0
//   TL1j  [초대하기] → 고르기 · 다시 열어도 첫 카드는 서지 않는다(이 기기에서 한 번)
//   TL5a  ChatGPT 를 고른다 → 그 앞의 Claude 로그인 칸은 건너뛰고(알림 줄 «○○ 로그인 건너뜀» 없음) ChatGPT 로그인이 한 번 시작된다 · 창 그림(탭 ChatGPT · 코드 칸 그림) · [Claude 고르기] · [건너뛰기]
//   TL5b  [Claude 고르기] → 곧바로 Claude 로그인이 시작된다 · 창 그림(탭 Claude · 코드 칸 그림 없음) · 단추는 [ChatGPT 고르기]
//   TL5d  고른 로그인을 [건너뛰기] → 다시 묻지 않고 남은 ChatGPT 로그인이 선다(종전 차례 그대로) · 로그인 칸 사이의 «건너뜀» 한 줄은 없다
//   TL5e  그 뒤 [Claude 고르기] → 사람이 건너뛴 칸을 되살려 그 로그인을 연다
//   TL5f  고른 뒤 화면을 새로 세운다(차례는 남는다) → 다시 묻지 않고 하던 로그인 칸이 선다(고른 사실은 저장되는 차례에서 읽는다)
t("TL6a ★ AI 로그인 다음은 곧바로 Lively 앱 추가다 — 내 Claude 에 슬랙이 이어져 있든 아니든 따로 잇는 칸이 서지 않는다", () => {
  const r = got("tl6a");
  for (const st of ["connect", "connected"]) {
    assert.deepEqual(r[st].plan, ["app:slack:turn", "agent:slack:wait"], "★ 앱 추가 말고 다른 칸이 섰다 — " + st);
    assert.deepEqual([r[st].guides, r[st].sg.on, r[st].sg.go], [1, true, "슬랙에 추가하기"], st);
    assert.deepEqual([r[st].mine, r[st].n, r[st].bar], [["AI 계정 연결", "슬랙에 Lively 앱 추가"], "1 / 2", ["done", "now", "todo"]], st);
    assert.deepEqual([r[st].asks, r[st].starts], [0, 0], "★ 내 AI 계정의 연결을 확인하러 갔다 — " + st);
  }
});
t("TL6g ★ ChatGPT 로 로그인하면 이어서 Lively 앱 추가가 선다", () => {
  const r = got("tl6g");
  assert.deepEqual([r.login.plan, r.login.sg], [["login:claude:skip", "login:codex:turn", "app:slack:wait", "agent:slack:wait"], false]);
  assert.deepEqual(r.after.plan, ["login:claude:skip", "login:codex:done", "app:slack:turn", "agent:slack:wait"]);
  assert.deepEqual([r.after.guides, r.after.sg.on, r.after.sg.go], [1, true, "슬랙에 추가하기"]);
});
t("TL6r ★ 없앤 칸에 멈춰 있던 사람은 새 판에서 Lively 앱 추가부터 이어서 한다", () => {
  const r = got("tl6r");
  assert.deepEqual(r.plan, ["login:claude:skip", "login:codex:done", "app:slack:turn", "agent:slack:wait"], "★ 진행한 것을 잃었거나 없앤 칸이 되살아났다");
  assert.deepEqual([r.sg.on, r.sg.go, r.outs], [true, "슬랙에 추가하기", [SLACK_RELAY]], "★ 다음으로 갈 단추가 없다");
});
t("TL5a ★ ChatGPT 를 고르면 그 로그인이 선다 — Claude 칸은 조용히 건너뛰고 · 창 그림이 ChatGPT 의 것이다", () => {
  const r = got("tl5").codex;
  assert.deepEqual(r.plan, ["login:claude:skip", "login:codex:turn"], "★ 고른 AI 의 로그인 칸이 지금 칸이 아니다");
  assert.deepEqual(r.starts, ["codex"], "★ 고른 AI 의 로그인만 한 번 시작해야 한다");
  assert.equal(r.note, null, "고르느라 건너뛴 칸을 «건너뜀» 으로 알렸다");
  assert.match(r.nowT, /ChatGPT에 로그인해 주세요/);
  assert.deepEqual(r.pick, { on: false, cards: [], login: true, tab: "시연", code: false, back: "이전", skip: true, subs: 0, sheetPick: "false" });
});
t("TL5b ★ [이전] 은 AI 고르기로 돌아간다 — 다른 AI 를 고르면 그 로그인이 선다(#6911)", () => {
  const p = got("tl5").repick; assert.deepEqual([p.pick.on, p.pick.cards, p.pick.login], [true, ["claude", "codex"], false], "★ [이전] 을 눌렀는데 고르기 화면이 아니다");
  const r = got("tl5").claude;
  assert.deepEqual(r.plan, ["login:claude:turn", "login:codex:wait"]);
  assert.deepEqual(r.starts, ["codex", "claude"], "★ Claude 로그인이 시작되지 않았다");
  assert.match(r.nowT, /Claude에 로그인해 주세요/);
  assert.deepEqual(r.pick, { on: false, cards: [], login: true, tab: "시연", code: false, back: "이전", skip: true, subs: 0, sheetPick: "false" });
});
t("TL5d 고른 로그인을 [건너뛰기] — 다시 묻지 않고 남은 로그인이 선다", () => {
  const r = got("tl5").skipped;
  assert.deepEqual(r.plan, ["login:claude:skip", "login:codex:turn"]);
  assert.equal(r.pick.on, false, "건너뛴 뒤 또 골라 달라고 했다");
  assert.equal(r.pick.tab, "시연");
  assert.equal(r.note, null, "로그인 칸 사이의 «건너뜀» 한 줄이 남았다");
});
t("TL5e ★ 건너뛴 뒤 [이전] 으로 다시 Claude 를 고른다 — 건너뛴 로그인 칸을 되살려 그 로그인을 연다(누른 단추가 아무 일도 안 하지 않는다)", () => {
  const r = got("tl5").again;
  assert.deepEqual(r.plan, ["login:claude:turn", "login:codex:wait"], "★ 건너뛴 칸이 되살아나지 않았다");
  assert.deepEqual([r.pick.on, r.pick.login, r.pick.tab, r.note], [false, true, "시연", null]);
});
t("TL5f ★ 고른 뒤 화면을 새로 세워도(차례는 그대로) 다시 묻지 않는다 — 하던 로그인 칸이 선다", () => {
  const r = got("tl5").remount;
  assert.deepEqual(r.plan, ["login:claude:turn", "login:codex:wait"]);
  assert.deepEqual({ on: r.pick.on, login: r.pick.login, tab: r.pick.tab, back: r.pick.back }, { on: false, login: true, tab: "시연", back: "이전" }, "★ 로그인하던 사람에게 AI 계정을 또 골라 달라고 했다");
});
t("TL1i ★ 첫 카드가 먼저 선다 — 손 흔드는 리브와 [초대하기] 하나 · 누르기 전에는 고르기도 로그인도 서지 않는다", () => {
  const r = got("tl1").intro;
  assert.deepEqual({ on: r.on, sheetIntro: r.sheetIntro, left: r.left, pick: r.pick, login: r.login }, { on: true, sheetIntro: "true", left: false, pick: false, login: false }, "★ 첫 카드가 서지 않았거나 다른 칸과 함께 섰다");
  assert.equal(r.h, "우리 팀 슬랙에 리브가 들어와요");
  assert.deepEqual([r.liv, r.buttons, r.words], [1, 1, "우리 팀 슬랙에 리브가 들어와요초대하기"], "★ 첫 카드에 읽을 것이 더 있다(원준 2026-12-23 «여기에 읽을걸 이렇게 많게 하지마»)");
  assert.equal(r.go, "초대하기");
  assert.equal(r.plan, 4, "차례는 이미 서 있다(걷히면 곧바로 고르기)"); assert.equal(r.logins, 0, "★ [초대하기] 전에 로그인을 시작했다");
});
t("TL1w ★ 손 흔드는 리브 — 손이 없는 몸 그림 위에서 손 그림만 움직인다 · 네모로 자르지 않는다(원준 2026-12-24 «머리도 잘림»)", () => {
  const { parts: w, bare } = got("tl1").wave;
  assert.deepEqual(w.map((x) => [x.cls, x.src]), [["cnh-wave-body", "media/liv-wave-body.webp"], ["cnh-wave-hand", "media/liv-wave-hand.webp"]], "★ 몸이 아래 · 손이 위 — 두 그림이 따로다");
  assert.deepEqual(w.map((x) => x.cut), ["none", "none"], "★ 그림을 네모로 잘라 머리 일부가 손과 함께 움직인다");
  assert.deepEqual(w.map((x) => x.moves), ["none", "cnh-wave"], "손만 움직인다");
  for (const x of w) assert.ok(existsSync(path.join(ROOT, "public", x.src)), x.src + " 가 없다");
  assert.deepEqual(bare, ["media/liv-mascot.webp"], "★ 손 그림이 안 뜨면 손 없는 몸이 아니라 온전한 리브가 가만히 선다");
});
t("TL1c ★ 팀 창이 펴진 동안 뒤에는 가입 창 뒤와 같은 흐린 슬랙만 보인다 · 누를 수 없다 · 돌아와도 그대로다(원준 2026-12-24)", () => {
  const c = got("tl1").cover;
  const { words, ...open } = c.open;
  assert.deepEqual(open, { cover: "true", body: true, scrim: true, veil: 0, slack: true, full: true, deco: ["true", "none", 0] }, "★ 창 뒤로 가져오기 화면이 비친다");
  assert.match(words, /우리 팀 검색[\s\S]*# 고객문의[\s\S]*#고객문의에 메시지 보내기/, "뒤 그림이 슬랙이 아니다");
  assert.deepEqual(c.pressed, c.open, "★ 뒤 그림을 눌렀더니 창이 접힌다");
  assert.deepEqual(c.back, c.open);
  //  윈도우 앱의 창 단추는 맨윗줄 바탕과 body 글자색을 쓴다 — 이 둘이 없으면 보라색 창 오른쪽 위에 흰 네모가 뜬다.
  const css = readFileSync(path.join(ROOT, "public/styles/41-onboarding.css"), "utf8");
  assert.match(css, /body\.cnh-cover \{ color: #fff; \}/); assert.match(css, /body\.cnh-cover #v2-root\.ob-import > \.v2-topbar \{ background: #360D37; \}/);
});
t("TL7 ★ 팀 창에는 [작게 보기] 가 없다 · 떠났다 돌아와도 접히지 않는다(원준 2026-12-24 «작게보기 싹 다 빼버려»)", () => {
  assert.deepEqual(got("tl1").noMini, { btn: false, words: false, back: { sheet: true, strip: false } });
});
t("TL7b ★ 슬랙 추가 단계에는 나중으로 미루는 길이 없다(원준 2026-12-25) — 누르기 전 · 허용을 기다리는 동안 · Esc · 창 바깥 · 다시 열면 띠에서 이어 한다", () => {
  const r = got("tl7");
  assert.deepEqual(r.ask.btns, ["슬랙에 추가하기"], "★ 슬랙 추가 화면에 다른 단추가 있다");
  assert.deepEqual(r.wait.btns, ["이전", "브라우저 다시 열기"], "★ 허용을 기다리는 화면에 다른 단추가 있다");
  assert.ok(r.ask.off < 1 && r.wait.off < 1, `단추가 가운데에 서지 않는다 — ${r.ask.off} · ${r.wait.off}`);
  assert.deepEqual(r.stay, { sheet: true, slack: true, posts: 0, done: 0, ask: false }, "★ Esc 나 창 바깥을 눌러 닫혔거나 처음 설정이 끝났다");
  assert.deepEqual(r.strip, { sheet: false, strip: true, cover: "false", body: false });
  assert.deepEqual(r.open, { sheet: true, slack: true, mini: false });
});
t("TL9 ★ 로그인 · 승인 · 코드 복사 · 붙여넣기를 위에서 되풀이해 보여 주고, [브라우저 열기]와 코드 칸은 처음부터 끝까지 그 아래에 있다(#6911)", () => {
  const { claude: c, slack: s, out } = got("tl9");
  assert.deepEqual(c.start, { demo: "do", input: true, put: true, clip: false, skip: false }, "★ 그림 아래에 코드 칸이 처음부터 있지 않거나 [붙여넣기] · [건너뛰기] 가 남았다");
  assert.deepEqual(c.steps, [1, 2, 3, 4], "★ 안내의 차례"); assert.deepEqual(out, { demo: "out", pic: true, input: true, moved: false }, "★ 브라우저를 연 뒤 화면이 바뀌었다");
  assert.match(c.words, /이메일로 계속하기[\s\S]*승인[\s\S]*인증 코드[\s\S]*코드 복사[\s\S]*Claude가 연결됐습니다/, "★ 로그인부터 붙여넣기까지 다 보이지 않는다");
  for (const x of ["Claude Code 앱이 Claude", "계정은 다음 용도로 사용됩니다:", "Anthropic 프로필 정보에 접근", "코딩 세션에 개인정보 보호 설정 적용", "거절"]) assert.ok(c.words.includes(x), "실제 승인 화면의 말이 없다: " + x);
  assert.doesNotMatch(c.words + s.words, /Authorize|would like|Sign in|Allow/, "그림에 영어 화면이 남았다");
  assert.deepEqual([s.start, s.steps, s.end], [{ demo: "do", go: true, skip: false }, [1, 2, 3], "do"], "★ 슬랙 안내의 차례");
  assert.match(s.words, /로그인하려면 이메일 주소를 입력하세요[\s\S]*Slack에서 승인하지 않은 앱[\s\S]*허용[\s\S]*앱으로 돌아가기/);
});
t("TL5h ★ AI 로그인 칸은 스크롤 없이 한 화면에 든다 · 브라우저 그림은 늘 가로로 넓다(원준 2026-12-25)", () => {
  const { fit } = got("tl5");
  for (const [ai, rows] of Object.entries(fit)) for (const [h, wide, over, whole] of rows) assert.deepEqual([wide, over, whole], [true, 0, true], `${ai} · 창 높이 ${h ?? "그대로"} — 가로로 넓은가 · 넘친 높이 · 누를 단추가 다 보이나`);
});
t("TL1j [초대하기] 를 누르면 걷히고 왼쪽 칸이 돌아온다 — 다시 열어도 첫 카드는 서지 않는다", () => {
  const r = got("tl1");
  assert.deepEqual({ on: r.after.on, sheetIntro: r.after.sheetIntro, left: r.after.left, pick: r.after.pick }, { on: false, sheetIntro: "false", left: true, pick: true });
  assert.deepEqual({ on: r.again.on, pick: r.again.pick }, { on: false, pick: true }, "★ 한 번 넘긴 첫 카드가 다시 섰다");
});
t("TL3m ★ 도구를 연결하는 중에 화면을 떠났다 와도 창이 그대로다 — 끝나거나 건너뛰면 설문이 선다 · 도구를 다시 시작하지 않는다", () => {
  const r = got("tl3m");
  for (const k of ["done", "skip"]) {
    assert.equal(r[k].stage, "tools", k);
    assert.deepEqual(r[k].run, { sheet: true, bar: false, mini: false, plan: ["app:notion:doing"], starts: 1 }, k + " — 고른 도구를 맡기지 않았거나 [작게 보기] 가 있다");
    assert.deepEqual(r[k].back, { sheet: true, bar: false, plan: ["app:notion:doing"], starts: 1 }, "★ " + k + " — 돌아오니 창이 접혀 있거나 도구를 다시 시작했다");
    assert.deepEqual(r[k].after, { sheet: true, stage: "survey", celeb: false, starts: 1 }, "★ " + k + " — 도구 차례가 끝났는데 설문이 서지 않았다");
  }
});
//  ── (#6783) 가입하며 슬랙에 앱을 먼저 추가한 사람 — 엣지 표 ──
//   TL8a  설치가 끝나 있다(줄은 옛 값)      → 슬랙(완료) · AI 계정 · 리브 초대 순서 · 「1 / 2」 · 28% · 앱 추가 안내 없음
//   TL8b  로그인하다 새로 연다 · 건너뛴다     → 같은 순서 · 같은 셈 · 퍼센트가 내려가지 않는다
//   TL8c  AI 로그인이 끝났다                 → 앱 추가를 건너뛰고 곧바로 리브 칸 · 서버가 마무리(AI 에 맡기지 않는다 · 누른 기록 없어도)
//   TL8d  열었을 때는 설치 전, 로그인 도중 끝 → 하던 로그인과 줄 순서는 그대로 · 다음 전환 때 앱 추가를 건너뛴다
t("TL8a ★ 가입하며 앱을 추가했으면 슬랙이 먼저 끝난 순서로 선다 — 1 / 2 · 28%", () => {
  const r = got("tl8first");
  assert.deepEqual(r.pick, { names: ["슬랙 앱 추가", "AI 계정", "리브 초대"], bar: ["done", "now", "todo"], mine: ["슬랙에 Lively 앱 추가", "AI 계정 연결"], n: "1 / 2", end: null, pct: 28, sg: false,
    plan: ["login:claude:turn", "login:codex:wait", "agent:slack:wait"], cards: ["claude", "codex"] }, "★ 앱을 이미 추가한 사람에게 종전 순서를 보인다");
});
t("TL8b ★ 로그인을 기다리는 동안에도 · 화면을 새로 열어도 · 고른 로그인을 건너뛰어도 같은 순서와 셈이다", () => {
  const r = got("tl8first");
  for (const k of ["login", "back", "skip"]) {
    assert.deepEqual([r[k].names, r[k].bar, r[k].mine, r[k].n, r[k].sg], [r.pick.names, r.pick.bar, r.pick.mine, "1 / 2", false], k);
    assert.ok(r[k].pct >= 28 && r[k].pct < 45, `★ ${k} — 퍼센트가 뒤로 갔거나 다음 칸을 앞질렀다: ${r[k].pct}`);
  }
});
t("TL8c ★ AI 로그인이 끝나면 앱 추가를 건너뛰고 리브가 들어온다 — 서버가 마무리하고 끝 화면이 선다", () => {
  const e = got("tl8first").enter, d = got("tl8done");
  assert.deepEqual([e.names, e.bar, e.n, e.sg, e.nowT, e.starts], [["슬랙 앱 추가", "AI 계정", "리브 초대"], ["done", "done", "now"], "2 / 2", false, "리브가 슬랙에 들어오는 중", 0]);
  assert.ok(e.pct >= 45, "★ 리브 칸의 퍼센트 — " + e.pct);
  assert.deepEqual(e.runs, [{ external_ack: true }]);
  assert.deepEqual([d.runs, d.starts, d.guides], [[{ external_ack: true }], 0, 0], "★ 가입하며 앱을 추가한 사람의 리브 칸을 AI 에 맡기거나 앱 추가를 또 청했다");
  assert.match(String(d.end), /^축하합니다! 리브가 .+에 입사했어요$/);
  assert.deepEqual([d.names, d.back.names, d.back.end], [["슬랙 앱 추가", "AI 계정", "리브 초대"], d.names, d.end], "★ 입사 카드에서 새로 열면 단계의 순서가 뒤집힌다");
});
t("TL8d ★ 설치가 늦게 끝나도 하던 로그인은 그대로다 — 다음 전환 때 앱 추가를 건너뛴다", () => {
  const r = got("tl8late");
  assert.deepEqual([r.before.names, r.before.bar, r.before.n, r.before.login], [["AI 계정", "슬랙 앱 추가", "리브 초대"], ["now", "todo", "todo"], "0 / 2", true], "설치 전에는 종전 순서다");
  assert.deepEqual([r.mid.names, r.mid.mine, r.mid.login, r.mid.nowT], [r.before.names, r.before.mine, true, r.before.nowT], "★ 로그인하는 동안 화면이 바뀌었다");
  assert.deepEqual([r.mid.bar, r.mid.n], [["now", "done", "todo"], "1 / 2"]);
  assert.ok(r.mid.pct >= r.before.pct, "★ 퍼센트가 뒤로 갔다");
  assert.deepEqual([r.seen, r.runs, r.starts], [0, [{ external_ack: true }], 0], "★ 이미 추가한 앱을 또 추가하라고 했다");
  assert.match(String(r.end), /^축하합니다! 리브가 .+에 입사했어요$/);
});
t("TL4 ★ 평소 가져오기의 차례는 종전 모양 — 팀 표시 · 3판 토큰 · 세 칸 막대 · AI 칸 없음", () => {
  const r = got("tl4");
  assert.deepEqual({ on: r.intro.on, sheetIntro: r.intro.sheetIntro }, { on: false, sheetIntro: "false" }, "평소 가져오기에 첫 카드가 섰다");
  assert.deepEqual([r.cover.cover, r.cover.scrim, r.cover.veil, r.cover.slack, r.cover.words], ["false", true, 0.35, false, ""], "★ 평소 가져오기의 막은 종전대로 뒤가 비치고, 슬랙 그림을 만들지도 않는다");
  assert.deepEqual({ on: r.pick.on, tab: r.pick.tab, back: r.pick.back, sheetPick: r.pick.sheetPick }, { on: false, tab: null, back: null, sheetPick: "false" }, "평소 가져오기에 AI 계정 고르기 · 창 그림이 섰다");
  assert.deepEqual({ team: r.face.team, ds3: r.face.ds3, bar: r.face.bar, ai: r.face.ai, n: r.face.n }, { team: "false", ds3: false, bar: [], ai: null, n: null });
  assert.notEqual(r.face.name, "슬랙에 리브 초대하기");
  assert.ok(r.steps > 0, "종전 걸음(열기 · 로그인 …)이 머리에 없다");
  assert.equal(r.head, "이번에 가져오는 것");
});
//  (#6539 · 원준 2026-12-17) 코드 저장소와 데이터베이스는 묶음을 나눈다 — 끝의 «다른 …» 줄이 그 묶음의 나머지를 받는다. 범위(관리자만)는 이름표에서 한 번.
t("P5 ★ 관리자 — 코드 저장소 · 데이터베이스가 따로 묶음(이름표 둘 · 거르기 알약)", () => assert.deepEqual([got("p5").a.data, got("p5").a.chips], [["코드 저장소", "데이터베이스 · 관리자만"], ["all", "work", "code", "db"]]));
t("연결된 깃허브의 타일을 누르면 수집 설정이 열리고 도우미가 시작하지 않는다", () => {
  const r = got("github-collection-settings");
  assert.deepEqual(r.fromTile, { title: "GitHub", scopeOpen: true, optionCount: 2, focused: true, sheet: false, hasSwitch: false, starts: 0, browsers: 0 });
  assert.equal(r.cardCopy, "연결됨 · 수집 꺼짐");
});
t("등록된 코드 저장소가 있어도 꺼진 수집을 알리고 선택한 저장소로만 켠다", () => {
  const r = got("github-collection-settings");
  assert.equal(r.actionCopy, "수집 설정");
  assert.deepEqual(r.fromNotice, { title: "GitHub", scopeOpen: true, optionCount: 2, focused: true, sheet: false, hasSwitch: false });
  assert.deepEqual([r.starts, r.browsers, r.writesBeforeEnable], [0, 0, 0]);
  assert.equal(r.canRetry, true);
  assert.deepEqual(r.changes, [{ enabled: true, scope: { repos: "acme/docs" } }, { enabled: true, scope: { repos: "acme/docs" } }]);
  assert.deepEqual([r.enabled, r.keptScopeOpen, r.focusedAfterEnable, r.noticeRemains], [true, true, true, false]);
  assert.equal(r.headingAfterEnable, "켜고 끄기");
});
t("웹에서 깃허브나 깃랩만 고르면 직접 연결 단추 하나로 웹 상세 화면을 연다", () => {
  assert.deepEqual(got("code-web-direct"), Array(2).fill({ label: "직접 연결", duplicate: false, detail: true, selection: false, opened: 0 }));
});
t("연결된 개인 계정에서 코드 작업만 선택하면 다시 로그인하거나 수집을 켜지 않고 저장소를 등록한다", () => {
  assert.deepEqual(got("github-personal-code-only"), { collection: [], logins: 0,
    registered: [{ name: "diary", git_url: "https://github.com/solo/diary.git", default_branch: "work" }] });
});
t("목록에서 저장한 범위를 못 찾으면 입력란에 범위를 유지하고, 전체 범위는 명시해서 켠다", () => {
  const r = got("github-collection-scope-input");
  assert.deepEqual([r.saved, r.savedAfterEnable], ["acme/archive", "acme/archive"]);
  assert.deepEqual([r.invalid.kept, r.invalid.enabled], ["archive", false]);
  assert.match(r.invalid.feedback, /소유자\/저장소/);
  assert.equal(r.all, "전체 저장소 수집 켜기");
  assert.match(r.privateNote, /비공개 저장소/);
  assert.deepEqual(r.changes, [{ enabled: true, scope: { repos: "archive" } }, { enabled: true, scope: { repos: "acme/archive" } }, { enabled: true, scope: { repos: "" } }]);
});
t("저장 중 목록으로 돌아가거나 수집을 끄면 깃허브 카드 상태가 갱신된다", () => {
  assert.deepEqual(got("github-collection-return"), { enabled: "ok", disabled: true,
    changes: [{ enabled: true, scope: { repos: "acme/web" } }, { enabled: false }] });
});

//  원준 2026-12-11 — [나중에 할게요] 를 누르기 전까지 셸은 잠기고(firstRun), 누르면 가운데 확인 창 하나: 아직 안 끝났다 · 이 안내로 못 돌아온다.
t("F1 ★ [나중에 할게요] → 가운데 확인 창([계속하기]면 그대로) → [끝내기]로 끝내고 곧바로 홈(영상 없음) · 잠금 풀림", () => {
  assert.deepEqual(got("f1"), { posts: 1, hash: "#/", done: "1", onDone: 1, film: false, oldGuide: false, marks: [{ share_guide_seen: true, welcome_film_seen: true }], confirm: false,
    lockOn: true, lockOff: true,
    ask: { title: "처음 설정을 여기서 끝낼까요?", lines: ["아직 다 끝나지 않았어요. 지금 끝내면 이 화면에서 가이드의 도움을 받을 수 없어요.", "다만 이 페이지의 설정은 나중에도 좌측 홈 버튼 하단에 가져오기 버튼에서 똑같이 할 수 있어요."], btns: ["계속하기", "끝내기"] },
    stay: { posts: 0, hash: "#/welcome", lock: true } });
});
t("F2 자료 정리 승인이 남았으면 [홈으로] 앞에 승인 창 — 끝내기 요청 0", () => {
  assert.deepEqual(got("f2"), { kind: "home", modal: "자료 정리 승인이 남았어요", posts: 0 });
});
t("F2b ★ 처음 설정의 [시작하기]가 연결 도우미에 자료 정리 승인을 맡긴다", () => {
  const r = got("f2b");
  assert.equal(r.title, "자료 정리 승인이 남았어요");
  assert.deepEqual(r.plan, ["seat:claude:doing"], "승인 칸이 차례에 올라온다");
  assert.deepEqual([r.start, r.seat], [[APPROVE_CLAUDE], false]);
  assert.equal(r.sheet, true);
});
t("F3 ★ AI 연결 후 [홈으로] → 축하 창 → [닫기] → 구 안내도 영상도 없이 곧바로 홈", () => {
  assert.deepEqual(got("f3"), { before: { celeb: ["환영해요! 준비를 모두 마쳤어요", "닫기"], posts: 0, film: false }, hash: '#/', done: 1, film: false, oldGuide: false, celebGone: true });
});

t("S1 ★ 칸을 눌러 여러 개 고른다 — 아래 띠 · 풀기 · 선택 해제", () => {
  const r = got("s1");
  assert.deepEqual(r.a.checked, ["true", "true"]);
  assert.equal(r.a.s.tiles["app:slack"].split(":")[0], "sel");
  assert.deepEqual(r.a.s.sel, { n: "슬랙 · 노션", s: "로그인만 차례로 해 주시면 나머지는 AI가 합니다", go: "2개 한 번에 가져오기", off: false });
  assert.equal(r.b.go, "1개 한 번에 가져오기"); assert.equal(r.c, null); assert.equal(r.start, 0);
});
t("S2 ★ 가져오기 → 덮는 창 · 목록은 그대로 · 하나씩 · 내 차례 · 작게 보기 · AI에게 물어보기 · 지난 시간 · 암호 키 안내 없음", () => {
  const r = got("s2");
  assert.doesNotMatch(r.s.card, /null|undefined/);
  assert.equal(r.modal, "2개를 차례로 가져와요"); assert.equal(r.before, 0);
  assert.deepEqual(r.start, [{ text: SLACK, fromWelcome: false }], "★ 한 번에 하나가 아니다");
  assert.deepEqual({ session: r.session, browser: r.browser }, { session: 1, browser: 1 });
  assert.equal(r.s.listShown, true, "★ 가져오는 중에 목록이 사라졌다");
  assert.deepEqual({ name: r.s.sheet.name, now: r.s.sheet.now, term: r.s.sheet.term, web: r.s.sheet.web, plan: r.s.sheet.plan },
    { name: "슬랙", now: "ai", term: false, web: true, plan: ["app:slack:doing", "app:notion:wait"] });
  assert.deepEqual([r.s.tiles["app:slack"].split(":")[0], r.s.tiles["app:notion"].split(":")[0]], ["doing", "next"]);
  assert.equal(r.s.sel, null, "시작한 칸이 아래 띠에 남았다");
  assert.deepEqual([r.turn.sheet.now, r.turn.sheet.nowT, r.turn.tiles["app:slack"].split(":")[0]], ["me", "슬랙에 로그인해 주세요", "turn"]);
  //  오래 걸릴 때 — 1분 전엔 조용하고, 2분째엔 지난 시간과 기다려 달라는 말. 내 차례(Windows)에 암호 키 창 안내를 붙이지 않는다(#6496 — 저절로 뜨던 창은 앱이 막는다).
  assert.equal(r.s.time, false, "막 시작했는데 지난 시간을 보였다");
  assert.equal(r.late.time, "2분째 하고 있어요 · 처음 연결은 몇 분 걸려요. 조금만 기다려 주세요. 이 창을 닫아도 계속돼요.");
  assert.equal(r.turn.key, null, "★ 패스키 창이 뜨지도 않았는데 윈도우 내 차례 카드에 암호 키 안내를 보였다");
  assert.equal(r.late.key, false, "AI 차례인데 암호 키 안내가 남았다");
  assert.equal(r.troubleT, "AI에게 물어보기", "도움 단추가 «문제가 있어요» 로 남았다");
  assert.equal(r.mini.sheet, null); assert.match(r.mini.qbar, /가져오는 중.*슬랙.*다음 노션.*열기/);
  assert.ok(r.back.sheet && r.back.qbar === null);
  //  [AI에게 물어보기] — 왼쪽이 AI 와의 대화로 바뀐다(머리 «문제 해결 · AI와 대화», 지금 할 일 · 차례는 접힌다)
  assert.deepEqual([r.talk.sheet.term, r.talk.head, r.talk.nowShown], [true, true, false]);
});
t("S5 ★ 다 끝나면 끝 칸 하나 · 지금 할 일 · [AI에게 물어보기] 걷힘 → [닫기] → 축하 창 → [닫기] → 홈(영상 없음)", () => {
  assert.deepEqual(got("s5"), {
    mid: { now: true, help: true, end: false },
    fin: { name: "가져오기 완료", now: false, help: false, end: ["다 가져왔어요", "가져온 자료는 AI가 정리해 둘게요."], allDoneTimes: 1, posts: 0 },
    celeb: "환영해요! 준비를 모두 마쳤어요", mid2: { posts: 0, hash: "#/welcome" },
    after: { posts: 1, hash: "#/", film: false, sheet: false },
  });
});
t("S6 ★ 빈 탭 · 앞 앱의 끝 화면은 덮는다 · 새 주소면 걷는다 · AI 물음은 브라우저 아래에(대화창 아님)", () => {
  assert.deepEqual(got("s6"), {
    blank: "슬랙 여는 중이에요", page: null, same: "슬랙 연결을 확인하고 있어요",
    next: { name: "노션", cover: "노션 여는 중이에요", stage: "true" }, gone: null,
    ask: { dock: true, q: true, now: "me", nowT: "노션: 골라 주세요", who: "me", term: false, cover: null },
  });
});
t("S7 ★ 다음 칸은 이번 차례의 세션을 함께 준다 · 서버가 새 세션을 열어 주면 창의 대화 · 브라우저가 새 세션으로 다시 선다", () => {
  const r = got("s7");
  assert.deepEqual(r.first, { sids: [null], term: "box-1" }, "첫 칸에 세션을 줬거나(새 차례인데) 창이 첫 세션으로 서지 않았다");
  assert.deepEqual(r.sids, [null, "box-1"], "★ 다음 칸에 이번 차례의 세션을 주지 않았다 — 서버가 떠 있는 세션에 넣을 수 없다");
  assert.equal(r.name, "노션");
  assert.deepEqual({ term: r.term, session: r.session, browser: r.browser }, { term: "box-2", session: "box-2", browser: "box-2" }, "★ 새 세션으로 다시 서지 않았다 — 옛(멈춘) 세션 화면에 갇힌다");
  assert.ok(r.sDestroy >= 1 && r.bDestroy >= 1, "옛 세션의 대화 · 브라우저를 걷지 않았다");
  assert.equal(r.sheet, true);
});
t("S8 ★ 한 앱만 고르면 띠에 [직접 연결] — 누르면 고른 것을 풀고 그 앱 상세를 AI 없이 연다 · 둘이면 숨는다 · 웹에서도", () => {
  const r = got("s8");
  assert.deepEqual(r.one, { manual: true, text: "직접 연결" }, "★ 한 앱을 골랐는데 직접 연결 길이 없다 — 자동 연결이 막히면 돌아갈 길이 없다");
  assert.equal(r.two.manual, false, "둘을 골랐는데 직접 연결이 보인다(한 번에 한 앱)");
  assert.equal(r.back.manual, true, "다시 하나가 됐는데 직접 연결이 돌아오지 않는다");
  assert.deepEqual(r.opened, { way: "manual", hash: "#/connect/slack", sel: false, drawer: true, start: 0 }, "★ 직접 연결이 AI 에게 맡겼거나 상세를 안 열었다");
  assert.equal(r.viaHash.way, "ai", "대조가 무너졌다 — 앱 안에서 주소로 연 상세는 AI 길이어야 한다(표식이 길을 가르지 못한다)");
  assert.deepEqual(r.web, { manual: true, way: "manual" }, "웹에서 직접 연결이 없다");
});
t("S11 ★ 바로 연결 — AI 에 맡기지 않고 허용 화면을 바로 연다 · 사람 차례 · 돌아오면 곧바로 다음 앱 · 다 끝나면 끝 칸", () => {
  const r = got("s11");
  assert.equal(r.a.start, 0, "★ 로그인형 앱을 AI 에게 맡겼다");
  assert.deepEqual(r.a.calls, ['notion:{}'], "★ 고른 순서의 첫 앱(노션)의 허용 화면 주소를 받지 않았다(한 번에 하나)");
  assert.deepEqual(r.a.pages, ["connect-direct|https://notion.example.invalid/authorize?state=x"], "★ 허용 화면을 브라우저 칸에 열지 않았다");
  assert.deepEqual([r.a.sheet, r.a.who, r.a.note, r.a.help, r.a.term], [true, "me", false, false, false], "★ 바로 연결 칸이 «내 차례» 가 아니거나 세션 칸(도우미의 말 · AI에게 물어보기 · 대화)이 보인다");
  assert.match(r.a.nowT || "", /노션에 로그인하고 허용해 주세요/);
  assert.deepEqual(r.a.steps, ["1로그인 · 허용:me", "2연결 확인:todo"]);
  assert.deepEqual(r.a.plan, ["app:notion:turn", "app:linear:wait"]);
  //  노션이 끝나면 8초 틱을 기다리지 않고 리니어의 허용 화면으로
  assert.deepEqual(r.b.calls, ["notion", "linear"], "★ 허용을 마치고 돌아왔는데 다음 앱으로 안 넘어갔다");
  assert.deepEqual(r.b.pages, ["https://notion.example.invalid/authorize?state=x", "https://linear.example.invalid/authorize?state=x"]);
  assert.equal(r.b.pDestroy, 1, "앞 앱의 허용 화면을 치우지 않았다");
  assert.deepEqual(r.b.plan, ["app:notion:done", "app:linear:turn"]);
  assert.match(r.b.toast, /노션/);
  assert.equal(r.b.start, 0);
  assert.deepEqual(r.c, { plan: ["app:notion:done", "app:linear:done"], end: true, start: 0, session: 0 }, "★ 다 끝났는데 끝 칸이 아니거나 AI 세션을 열었다");
});
t("S12 ★ 바로 연결 — AI 계정이 없어도 로그인형 앱은 간다 · AI 가 맡을 앱은 골라 둔 채 남긴다", () => {
  const r = got("s12");
  assert.equal(r.start, 0);
  assert.deepEqual(r.calls, ["linear"], "★ AI 계정이 없다고 로그인형 앱까지 막았다");
  assert.equal(r.sheet, true);
  assert.deepEqual(r.plan, ["app:linear:turn"], "★ AI 가 맡을 앱(피그마)을 AI 없이 차례에 올렸다");
  assert.match(r.toast, /AI 없이 되는 앱부터/);
  assert.equal(r.figmaPicked, "sel", "AI 가 맡을 앱의 고름이 풀렸다(AI 계정을 연결해도 이어지지 않는다)");
});
t("S13 ★ 바로 연결 — 허용 화면 주소를 못 받으면 까닭과 [다시 열기] · 건너뛰면 다음 앱", () => {
  const r = got("s13");
  assert.equal(r.a.pages, 0);
  assert.equal(r.a.retry, true, "★ 막혔는데 다시 열 길이 없다");
  assert.match(r.a.nowT || "", /리니어 연결을 열지 못했어요/);
  assert.match(r.a.sub || "", /리니어 앱이 아직 준비되지 않았어요/, "★ 서버가 말한 까닭을 보이지 않는다");
  assert.deepEqual(r.b.calls, ["linear", "linear"], "[다시 열기] 가 같은 앱을 다시 시작하지 않았다");
  assert.deepEqual(r.b.pages, ["https://linear.example.invalid/authorize?state=x"]);
  assert.match(r.b.nowT || "", /리니어에 로그인하고 허용해 주세요/);
  assert.deepEqual(r.c.plan, ["app:linear:skip", "app:notion:turn"], "건너뛰었는데 다음 앱으로 안 갔다");
  assert.deepEqual(r.c.pages.slice(-1), ["https://notion.example.invalid/authorize?state=x"]);
});
t("S14 ★ 바로 연결 → AI — 바로 연결 칸이 먼저 · 끝나면 AI 가 맡을 앱을 세션에 넘긴다(직결 콜백 주소로도 돌아옴을 안다)", () => {
  const r = got("s14");
  assert.deepEqual(r.a.plan, ["app:linear:turn", "app:figma:wait"], "★ 고른 순서(피그마 먼저)대로 AI 를 먼저 기다린다 — 바로 연결 칸이 앞이어야 한다");
  assert.equal(r.a.start, 0);
  assert.equal(r.b.start.length, 1, "★ 바로 연결이 끝났는데 AI 가 맡을 앱을 안 넘겼다");
  assert.match(r.b.start[0], /피그마/);
  assert.deepEqual([r.b.session, r.b.pDestroy, r.b.term, r.b.page], [1, 1, true, null], "AI 칸으로 넘어갔는데 허용 화면이 남았거나 세션 화면이 안 섰다");
  assert.deepEqual(r.b.plan, ["app:linear:done", "app:figma:doing"]);
  assert.equal(r.b.note, false, "(#6173) 말 걸기 칸을 걷었으니 AI 가 아직 아무 말도 안 했으면 알리미 칸을 빈 채로 세우지 않는다(말이 오면 선다 — S10)");
});
t("S15 바로 연결 — 이미 연결돼 있으면(authorized) 허용 화면 없이 끝난 칸이 된다", () => {
  const r = got("s15");
  assert.deepEqual(r, { pages: 0, start: 0, plan: ["app:linear:done"], end: true });
});
t("S16 바로 연결 — 세션 없는 브라우저 칸을 못 주는 셸에서는 종전처럼 AI 가 맡는다", () => {
  const r = got("s16");
  assert.deepEqual(r, { start: 1, calls: 0, term: true });
});
t("S17 ★ 바로 연결만 고른 차례 — 승인 칸을 얹지 않고 · 시작 전 창이 AI 얘기를 하지 않는다", () => {
  const r = got("s17");
  assert.deepEqual(r.plan, ["app:slack:turn"], "★ 바로 연결만 골랐는데 AI 가 하는 승인 칸을 얹었다");
  assert.equal(r.start, 0);
  assert.deepEqual(r.pts, ["앱의 허용 화면이 바로 열려요", "로그인하고 허용을 눌러 주세요"], "★ AI 가 하지 않는 차례인데 시작 전 창이 «AI가 페이지를 열고 …» 라고 한다");
});
t("S18 ★ 떠났다 돌아온다 — 허용 화면 탭은 떠날 때 닫히고 · 세션 없는 차례도 접힌 띠로 서고 · 펴면 허용 화면이 다시 선다", () => {
  const r = got("s18");
  assert.deepEqual(r.a, { pages: 1, pDestroy: 0 });
  assert.equal(r.b.leftDestroy, 1, "★ 화면을 떠났는데 허용 화면 탭이 남았다(일회용 state 가 든 주소가 탭 기억에 남는다)");
  assert.deepEqual([r.b.qbar, r.b.sheet], [true, false], "★ 돌아왔는데 진행 중인 차례의 띠가 없다(세션 없는 차례를 못 알아본다)");
  assert.match(r.b.qtext || "", /리니어/);
  assert.equal(r.c.sheet, true);
  assert.deepEqual(r.c.pages, ["https://linear.example.invalid/authorize?state=x"], "펴도 허용 화면이 다시 서지 않는다");
  assert.deepEqual(r.c.calls, ["linear"], "돌아왔다고 허용 화면 주소를 다시 받았다(같은 주소를 다시 세우면 된다)");
});
t("S21 ★ 주소를 기다리다 떠났다 돌아오면 그 칸을 다시 시작한다 — «여는 중» 에 갇히지 않는다", () => {
  const r = got("s21");
  assert.deepEqual(r.a.calls, ["linear", "linear"], "★ 돌아왔는데 허용 화면 주소를 다시 받지 않았다(주소 없이 «여는 중» 에 갇힌다)");
  assert.deepEqual([r.a.qbar, r.a.sheet], [true, false], "돌아오자마자 창이 펼쳐졌다(접힌 채여야 한다)");
  assert.equal(r.b.sheet, true);
  assert.match(r.b.nowT || "", /리니어에 로그인하고 허용해 주세요/);
  assert.deepEqual(r.b.pages, ["https://linear.example.invalid/authorize?state=x"]);
});
t("기본 브라우저 로그인은 새 승인 주소를 열고, 다시 앱으로 돌아오거나 서버에서 연결을 확인할 수 있다", () => {
  const r = got("externalPasskey");
  assert.deepEqual(r.outside.calls, [["https://linear.app/oauth/authorize?client_id=1.2&state=second", "_blank", "noopener,noreferrer"]]);
  assert.equal(r.outside.dropped, 1);
  assert.equal(r.outside.label, "앱에서 다시 열기");
  assert.deepEqual(r.inside, { pages: 2, label: "기본 브라우저에서 로그인" });
  assert.deepEqual(r.done.plan, ["app:linear:done"]);
  assert.equal(r.start, 0);
});
t("S22 ★ 윈도우의 바로 연결 — 여는 중 · 허용 화면 · 돌아온 뒤 어디에도 암호 키 창 안내가 없다(#6496)", () => {
  const r = got("s22");
  assert.equal(r.opening.key, false, "주소를 받기 전인데 안내가 떴다");
  assert.equal(r.open.key, null, "★ 윈도우에서 바로 연결로 로그인하는 동안 암호 키 창 안내를 보였다");
  assert.equal(r.back.key, false, "허용을 마치고 돌아왔는데 안내가 남았다");
  assert.equal(got("s11").a.passkey, false, "윈도우가 아닌데 암호 키 창 안내가 떴다");
});
t("FP7 ★ 가져오기의 앱마다 — 도우미가 맡는 칸은 첫 화면이 먼저 열리고 · 바로 연결 칸은 허용 화면이 열린다", () => {
  const f = R.fp7; assert.ok(f && !f.threw, JSON.stringify(f));
  const want = { "app:figma": "https://www.figma.com/settings", "app:clickup": "https://app.clickup.com/settings/apps", "app:zotero": "https://www.zotero.org/settings/keys/new",
    "code:github": "https://github.com/settings/tokens/new?scopes=repo&description=Lively", "code:gitlab": "https://gitlab.com/-/user_settings/personal_access_tokens?name=Lively&scopes=read_api",
    "app:google": "https://claude.ai/customize/connectors", "app:onedrive": "https://claude.ai/customize/connectors", "app:outlook": "https://claude.ai/customize/connectors", "app:dropbox": "https://chatgpt.com/apps/x/connector_1",
    "db:supabase": "https://supabase.com/dashboard/projects", "db:neon": "https://console.neon.tech", "db:gcloud": "https://console.cloud.google.com/sql/instances" };
  for (const [k, url] of Object.entries(want)) assert.deepEqual([k, f[k].primed, f[k].asked], [k, ["box-1 " + url], 1], "★ 첫 화면이 먼저 열리지 않았다");
  assert.deepEqual([f["db:other"].primed, f["db:other"].asked], [[], 1], "주소를 모르는 칸에서 화면을 열었다");
  for (const k of ["app:slack", "app:notion", "app:linear"]) assert.deepEqual([k, f[k].primed[0], f[k].asked], [k, "허용 화면", 0], "★ 바로 연결 칸이 허용 화면을 열지 않았다");
  assert.match(f["code:gitlab"].say, /회사 깃랩/);
});
t("S19 주소를 기다리는 사이 건너뛰면 답이 오는 대로 다음 앱을 시작한다", () => {
  const r = got("s19");
  assert.deepEqual(r.plan, ["app:linear:skip", "app:notion:turn"]);
  assert.deepEqual(r.calls, ["linear", "notion"], "건너뛴 뒤 다음 앱을 시작하지 않았다(8초 틱을 기다린다)");
  assert.deepEqual(r.pages, ["https://notion.example.invalid/authorize?state=x"], "건너뛴 앱의 허용 화면을 열었다");
});
//  (#6505) 기대값 — 사양(spec)의 머리: «사용자가 [건너뛰기]를 눌렀어» 로 시작하고 · 건너뛴 앱 이름이 들고 · 다음 앱의 지시가 그대로 뒤에 온다.
const FIGMA = "라이블리 liv-connect 스킬로 피그마 연결해 줘." + HOW;
const SKIP_LEAD = "사용자가 [건너뛰기]를 눌렀어";
const skipHead = (text, skippedName, next) => {
  assert.ok(text.startsWith(SKIP_LEAD), `★ 건너뛴 다음 지시가 «${SKIP_LEAD}» 로 시작하지 않는다: ${text.slice(0, 80)}`);
  assert.ok(text.slice(0, text.length - next.length).includes(skippedName), `머리에 건너뛴 앱(${skippedName})이 없다: ${text.slice(0, 80)}`);
  assert.ok(text.endsWith(next), `머리 뒤에 다음 앱의 지시가 그대로 오지 않는다: ${text}`);
};
t("SP1 ★ 맡긴 앱을 건너뛰면 다음 말 앞에 «사용자가 [건너뛰기]를 눌렀어» — 한 번만 · 연결 전이면 다시 읽어도 건너뜀(#6505)", () => {
  const r = got("skp1");
  assert.equal(r.skipped.rows[0], "app:slack:skip");
  assert.match(r.skipped.rows[1], /^app:notion:(doing|turn)$/);
  assert.equal(r.skipped.starts.length, 2, "건너뛴 뒤 다음 앱을 맡기지 않았다");
  assert.equal(r.skipped.starts[0], SLACK);
  skipHead(r.skipped.starts[1], "슬랙", NOTION);
  assert.ok(r.skipped.note.includes("슬랙 건너뜀"), `넘어갈 때의 한 줄: ${r.skipped.note}`);
  assert.equal(r.still.rows[0], "app:slack:skip", "연결되지 않았는데 «완료» 가 됐다");
  assert.equal(r.next.starts.length, 3, "노션이 끝났는데 피그마를 맡기지 않았다");
  assert.equal(r.next.starts[2], FIGMA, "★ 이미 알린 건너뜀을 다음 말에 또 붙였다");
  assert.deepEqual(r.next.rows.slice(0, 2), ["app:slack:skip", "app:notion:done"]);
});
t("SP2 ★ 건너뛴 앱을 도우미가 마저 연결하면 그 줄은 «완료» · 넘어갈 때의 한 줄도 «연결 끝» (#6505 피그마 실측)", () => {
  const r = got("skp2");
  assert.equal(r.before.rows[0], "app:slack:skip");
  assert.ok(r.before.note.includes("슬랙 건너뜀"));
  assert.equal(r.after.rows[0], "app:slack:done", "★ 연결됐는데 차례에는 «건너뜀» 으로 남았다");
  assert.equal(r.after.note, "슬랙 연결 끝 · 다음은 노션", "★ 연결됐는데 한 줄은 아직 «건너뜀» 이라 한다");
  assert.ok(r.after.toast.includes("슬랙 연결을 마쳤어요"), `알림: ${r.after.toast}`);
  assert.equal(r.after.starts.length, 2, "«완료» 로 올리면서 도우미에게 말을 더 넣었다");
});
t("SP3 맡긴 적 없는 칸(바로 연결)을 건너뛴 뒤의 말에는 머리가 없다 (#6505)", () => {
  const r = got("skp3");
  assert.match(r.first[0], /^app:slack:/, "바로 연결 칸이 맨 앞이 아니다 — 장면이 사양과 다르다");
  assert.equal(r.rows[0], "app:slack:skip");
  assert.deepEqual(r.starts, [FIGMA], "도우미가 모르는 앱을 건너뛰었다고 알렸다");
});
t("SP4 ★ [건너뛰기] 는 그 단추가 붙은 줄만 — 이미 넘어간 줄의 옛 단추를 또 눌러도 다음 앱을 건너뛰지 않는다 (#6505)", () => {
  const r = got("skp4");
  assert.equal(r.mid.rows[0], "app:slack:skip"); assert.match(r.mid.rows[1], /^app:notion:(doing|turn)$/); assert.equal(r.mid.n, 2);
  assert.match(r.rows[1], /^app:notion:(doing|turn)$/, "★ 옛 슬랙 단추가 노션을 건너뛰었다");
  assert.equal(r.n, 2, "옛 단추가 다음 앱(피그마)을 맡겼다");
});
t("SP5 ★ 건너뛴 뒤 600ms 안의 누름은 받지 않는다 — 599ms 무시 · 600ms 받음(경계) (#6505)", () => {
  const r = got("skp5");
  assert.equal(r.inside.btn, true, "장면이 사양과 다르다 — 599ms 에 노션의 [건너뛰기] 가 없었다(누름이 아무것도 안 눌렀다)");
  assert.ok(r.inside.n >= 2, "장면이 사양과 다르다 — 노션을 맡기지 않았다");
  assert.match(r.inside.rows[1], /^app:notion:(doing|turn)$/, "★ 건너뛴 직후(599ms)의 누름이 다음 앱까지 건너뛰었다");
  assert.equal(r.inside.n, 2, "★ 599ms 의 누름이 다음 앱(피그마)을 맡겼다");
  assert.equal(r.btn600, true, "600ms 에 노션의 [건너뛰기] 가 없었다");
  assert.equal(r.rows[1], "app:notion:skip", "600ms 가 지났는데 [건너뛰기] 가 듣지 않는다(경계)");
  assert.equal(r.starts.length, 3);
  skipHead(r.starts[2], "노션", FIGMA);
});
t("SP6 ★ 말을 넣는 중에 건너뛰면 곧바로 «건너뜀» · 넣기가 끝나면 8초를 기다리지 않고 다음 앱(머리 포함) (#6505)", () => {
  const r = got("skp6");
  assert.equal(r.now.n, 1, "장면이 사양과 다르다 — 첫 말을 넣는 중이어야 한다");
  assert.equal(r.now.rows[0], "app:slack:skip", "★ 눌렀는데 줄이 그대로다(또 누르게 된다)");
  assert.equal(r.starts.length, 2, "★ 넣기가 끝났는데 다음 앱을 맡기지 않았다(8초 틱을 기다린다)");
  skipHead(r.starts[1], "슬랙", NOTION);
  assert.deepEqual(r.rows, ["app:slack:skip", "app:notion:doing"]);
});
t("SP8 ★ 맡긴 자료 정리 승인 칸을 건너뛰면 다음 말이 «Claude 자료 정리 승인» 을 건너뛴다고 알린다(«연결» 이라 부르지 않는다) (#6505 격리 리뷰)", () => {
  const r = got("skp8");
  assert.equal(r.first.rows[0], "seat:claude:doing", "장면이 사양과 다르다 — 승인 칸이 맨 앞에 도우미 몫으로 서지 않았다: " + r.first.rows.join(","));
  assert.deepEqual(r.first.starts, [APPROVE_CLAUDE]);
  assert.equal(r.rows[0], "seat:claude:skip");
  assert.equal(r.starts.length, 2, "승인을 건너뛰었는데 슬랙을 맡기지 않았다");
  skipHead(r.starts[1], "Claude 자료 정리 승인", SLACK);
  assert.ok(!r.starts[1].includes("Claude 연결"), "★ 승인 칸을 «Claude 연결» 이라 불렀다: " + r.starts[1].slice(0, 80));
});
t("SP9 ★ 건너뛰어 알린 앱을 다시 골라 또 건너뛰면 다음 말에 다시 알린다 (#6505 격리 리뷰)", () => {
  const r = got("skp9");
  assert.equal(r.told.length, 2); skipHead(r.told[1], "슬랙", NOTION);
  assert.ok(r.repicked.includes("app:slack:wait") && r.repicked.includes("app:figma:wait"), "장면이 사양과 다르다 — 다시 고른 칸이 차례 뒤에 붙지 않았다: " + r.repicked.join(","));
  assert.equal(r.mid.starts.length, 3, "노션이 끝났는데 다시 고른 슬랙을 맡기지 않았다: " + r.mid.rows.join(","));
  assert.equal(r.mid.starts[2], SLACK, "다시 맡긴 슬랙 말에 머리가 붙었다(건너뛴 게 없다)");
  assert.equal(r.starts.length, 4, "다시 건너뛴 뒤 피그마를 맡기지 않았다");
  skipHead(r.starts[3], "슬랙", FIGMA);
});
t("SP10 맡기다 실패한 앱(도우미가 못 받음)을 건너뛰면 다음 말에 머리가 없다 (#6505 격리 리뷰)", () => {
  const r = got("skp10");
  assert.equal(r.failed.starts.length, 2, "장면이 사양과 다르다 — 노션을 맡기려 하지 않았다");
  assert.ok(r.failed.toast.length > 0, "장면이 사양과 다르다 — 맡기기 실패를 알리지 않았다");
  assert.match(r.failed.rows[1], /^app:notion:(doing|turn)$/);
  assert.equal(r.rows[1], "app:notion:skip");
  assert.equal(r.starts.length, 3);
  assert.equal(r.starts[2], FIGMA, "★ 도우미가 받지 못한 앱을 «하던 중이면 멈춰» 라고 알렸다");
});
t("SP11 ★ 건너뛴 깃허브 칸의 계정이 이어지면 «완료» · 저장소는 나중에 고르는 것으로 — 끝 칸에 [깃허브 저장소 선택] (#6505 × #6498)", () => {
  const r = got("skp11");
  assert.equal(r.skipped[0], "code:github:skip", "장면이 사양과 다르다 — 깃허브를 건너뛰지 못했다: " + r.skipped.join(","));
  assert.equal(r.promoted.rows[0], "code:github:done", "★ 계정이 이어졌는데 «건너뜀» 으로 남았다");
  assert.equal(r.promoted.picker, false, "건너뛴 칸인데 저장소 고르는 창을 띄웠다(지금 차례는 노션이다)");
  assert.deepEqual(r.end.rows, ["code:github:done", "app:notion:done"]);
  assert.ok(r.end.repoBtn.includes("깃허브 저장소 선택"), "★ 저장소를 고르지 않았는데 끝 칸에 [깃허브 저장소 선택] 이 없다: " + JSON.stringify(r.end));
});
t("SP7 마지막 AI 칸을 건너뛰면 더 맡기는 말이 없다 (#6505)", () => {
  const r = got("skp7");
  assert.deepEqual(r.mid.rows, ["app:slack:done", "app:notion:doing"]); assert.equal(r.mid.n, 2);
  assert.deepEqual(r.rows, ["app:slack:done", "app:notion:skip"]);
  assert.equal(r.n, 2, "건너뛸 다음 칸이 없는데 도우미에게 말을 넣었다");
});
t("S20 ★ 돌아왔는데 한참 연결이 확인되지 않는다 — «확인 중» 에 가두지 않고 까닭과 [다시 열기]", () => {
  const r = got("s20");
  assert.match(r.a.nowT || "", /리니어 연결 확인 중/);
  assert.equal(r.a.retry, false);
  assert.match(r.b.nowT || "", /리니어 연결을 열지 못했어요/, "★ 1분이 지나도 «확인 중» 그대로다(빠져나올 길이 없다)");
  assert.match(r.b.sub || "", /허용 뒤 1분이 지나도 연결이 확인되지 않았어요/);
  assert.doesNotMatch(r.b.sub || "", /끝까지 진행했는지/, "1분 시한 문구가 사용자 탓으로 읽힌다");
  assert.equal(r.b.retry, true);
  assert.deepEqual(r.b.plan, ["app:linear:turn"]);
});
t("S20e ★ 남의 워크스페이스 콜백에 서면 1분을 기다리지 않고 바로 까닭과 [다시 열기] · 내 콜백은 종전처럼 확인 중(#6498)", () => {
  const r = got("s20e");
  assert.match(r.a.nowT || "", /리니어 연결을 열지 못했어요/, "★ 남의 콜백인데 «확인 중» 으로 1분을 기다린다");
  assert.match(r.a.sub || "", /이 워크스페이스가 아닌 주소로 돌아와서 연결이 저장되지 않았어요/);
  assert.equal(r.a.retry, true, "남의 콜백인데 [다시 열기] 가 없다");
  assert.deepEqual(r.a.plan, ["app:linear:turn"], "실패했는데 칸을 끝냈다");
  assert.match(r.b.nowT || "", /리니어 연결 확인 중/, "★ 내 워크스페이스 콜백(대문자 · 기본 포트 표기)을 남의 것으로 본다");
  assert.equal(r.b.retry, false);
});
t("CP1 ★ 깃허브 계정이 연결돼도 곧바로 다음 앱으로 넘어가지 않는다 — 이 자리에서 고르는 창이 뜨고, 저장해야 다음 앱이 시작된다(#6498)", () => {
  const r = got("code-pick");
  assert.deepEqual(r.opened.calls, ["github"], "깃허브 바로 연결이 허용 주소를 받지 않았다(장면이 전제를 못 세웠다)");
  assert.deepEqual(r.a.plan, ["code:github:turn", "app:notion:wait"], "★ 계정 연결만으로 깃허브 칸을 끝내고 다음 앱으로 넘어갔다(저장소를 고를 틈이 없다)");
  assert.deepEqual(r.a.calls, ["github"], "★ 저장소를 고르기 전에 다음 앱(노션)의 허용 화면을 열었다");
  assert.match(r.a.nowT || "", /깃허브 계정을 연결했어요/);
  assert.equal(r.a.pick, true, "[저장소 선택하기] 가 없다");
  assert.equal(r.a.later, true, "[나중에 고르기] 가 없다");
  assert.equal(r.a.picker, true, "연결 직후 고르는 창이 뜨지 않았다(사람이 단추를 찾아야 한다)");
  assert.equal(r.a.who, "me", "고르는 차례인데 AI 차례로 보인다");
  assert.ok(r.a.pDestroy >= 1, "중계의 결과 화면(그 안의 [저장소 선택하기] 링크)이 남았다 — 단추가 둘이 된다");
  assert.deepEqual(r.held.plan, ["code:github:turn", "app:notion:wait"], "★ 상태를 다시 읽자(8초 틱) 넘어갔다");
  assert.deepEqual(r.held.calls, ["github"]);
  assert.equal(r.b.created, 1, "고르는 창의 저장이 저장소를 등록하지 않았다");
  assert.deepEqual(r.b.plan, ["code:github:done", "app:notion:turn"], "저장했는데 다음 앱으로 가지 않는다");
  assert.deepEqual(r.b.calls, ["github", "notion"], "저장 뒤 노션의 허용 화면을 열지 않았다");
});
t("CP2 [나중에 고르기] — 창을 그냥 닫으면 멈춘 채로 남고, 누르면 끝 칸에 [깃허브 저장소 선택] 이 남는다(#6498)", () => {
  const r = got("code-later");
  assert.deepEqual(r.closed.plan, ["code:github:turn"], "고르는 창을 닫았더니 칸을 끝냈다");
  assert.equal(r.closed.pick, true, "창을 닫은 뒤 다시 열 [저장소 선택하기] 가 없다");
  assert.equal(r.closed.fin, false);
  assert.deepEqual(r.done.plan, ["code:github:done"]);
  assert.match(r.done.endT || "", /계정 연결을 마쳤어요/);
  assert.ok(r.done.repoBtn.includes("깃허브 저장소 선택"), "나중에 고른다고 했는데 끝 칸에 [깃허브 저장소 선택] 이 없다");
  assert.ok(r.done.gaps.length >= 1 && r.done.gaps.every((g) => g >= 6), `★ 끝 칸 단추가 붙어 한 덩어리로 보인다(간격 ${JSON.stringify(r.done.gaps)})`);
  assert.equal(r.done.closePrimary, false, "저장소를 고를 차례인데 [닫기] 가 같은 주 단추로 섰다");
});
t("깃허브 구독 거절 직후 위치와 재시도 표시 · 두 번 눌러도 새 세션 한 번", () => {
  const r = got("github-retry");
  assert.doesNotMatch(r.card, /null|undefined|payment/);
  assert.match(r.card, /맥미니 · 클로드/);
  assert.match(r.card, /코덱스로 다시 시도/);
  assert.equal(r.loading, false);
  assert.equal(r.retry, "codex");
  assert.deepEqual(r.sids, [null, "box-1"]);
  assert.deepEqual(r.browser, ["box-1", "box-2"]);
  assert.deepEqual(r.starts[1], r.starts[0]);
  assert.match(r.after, /맥북 · 코덱스/);
});
t("앞 앱의 구독 거절을 다음 앱의 재시도 사유로 쓰지 않는다", () => {
  assert.deepEqual(got("retry-next-app"), { first: true, second: false, count: 2 });
});
t("SE ★ 도우미가 칸의 끝(건너뜀)을 알리면 그 칸을 건너뛰고 다음 앱을 곧바로 맡긴다 — 지금 칸 · 남은 칸을 싣고, 다른 칸의 끝 · 끝냄으로는 넘기지 않는다", () => {
  const r = got("step-end-skip");
  assert.deepEqual(r.first, { starts: 1, step: { label: "슬랙", left: ["노션"] } }, "★ 칸을 맡길 때 지금 칸 · 남은 칸을 안 보낸다");
  assert.equal(r.other.starts, 1, "★ 다른 칸의 끝으로 지금 칸을 건너뛰었다");
  assert.equal(r.done.starts, 1, "끝냄(done)인데 연결 확인 없이 다음 칸을 맡겼다");
  assert.equal(r.skipped.starts, 2, "★ 도우미가 건너뜀을 알렸는데 다음 앱을 맡기지 않는다 — PostgreSQL 에서 멈춘 그 버그");
  assert.deepEqual(r.skipped.step, { label: "노션", left: [] }, "다음 칸을 맡길 때 지금 칸이 틀렸다");
  assert.equal(r.skipped.plan[0], "app:slack:skip", "건너뛴 칸이 «건너뜀» 으로 남지 않는다");
  assert.match(r.skipped.text, /노션/, "다음 지시가 노션이 아니다");
  assert.doesNotMatch(r.skipped.text, /^사용자가 \[건너뛰기\]를 눌렀어/, "도우미가 스스로 건너뛴 칸을 «사용자가 [건너뛰기]를 눌렀어» 로 알렸다(#6505 머리)");
  assert.ok(r.turnReads >= 3, `칸의 끝을 서버에서 읽지 않는다(${r.turnReads}번)`);
  assert.equal(r.turnSid, "box-1", "다른 세션의 칸을 읽었다");
});
t("중앙에만 코덱스 로그인 · 재시도 중 재진입해도 새 세션으로 이어진다", () => {
  assert.match(got("retry-navigation-failure"), /다시 연결해 주세요/);
  const r = got("retry-navigation");
  assert.deepEqual(r, { label: "중앙 컴퓨터에서 코덱스로 다시 시도", final: "box-2", prompts: 0 });
});
t("연결을 누른 컴퓨터와 선호 AI 전송 · 다른 워크스페이스와 중앙 고정은 제외", () => {
  const r = got("connect-origin");
  assert.deepEqual(r.auto, { text: "연결", preferred_ai: "codex", local_node: "book" });
  assert.equal(r.other.local_node, undefined);
  assert.deepEqual(r.fixed, { text: "연결", node: "central" });
});
t("S10 ★ 알리미(지금 상태) — 마지막 말 하나를 보이고 · 말로 턴을 끝냈으면 «확인이 필요해요»(내 차례) · (#6173) 말 걸기 칸 없음 · 도우미라는 말 없음", () => {
  const r = got("s10");
  assert.ok(r.shown.reads >= 1, "AI 의 말을 읽지 않았다(배선)");
  assert.equal(r.shown.firstQ, "?tail=262144", "처음 읽기가 꼬리(256KB)가 아니다");
  assert.equal(r.shown.note, true, "★ 알리미 칸이 안 보인다");
  assert.equal(r.shown.head, "알리미 · 지금 상태", "★ 칸 이름이 알리미가 아니다");
  assert.equal(r.shown.text, "슬랙 워크스페이스가 둘이에요. 어느 쪽을 연결할까요?", "★ AI 가 사람에게 한 말을 안 보인다");
  assert.equal(r.shown.now, "me", "★ AI 가 물어보고 기다리는데 «AI가 하는 중» 으로 보인다(처음 신고와 같은 모양)");
  assert.equal(r.shown.nowT, "슬랙: 확인이 필요해요");
  assert.match(r.shown.nowS || "", /AI에게 물어보기/, "답할 길(대화)을 말하지 않는다");
  assert.equal(r.shown.input, false, "★ 말 걸기 칸(도우미에게 말하기 · 보내기)이 남았다");
  assert.equal(r.shown.trouble, true, "대화로 가는 [AI에게 물어보기] 가 없다 — 답할 길이 사라졌다");
  assert.doesNotMatch(r.shown.sheetText, /도우미/, `창에 «도우미» 가 남았다: ${r.shown.sheetText}`);
  assert.match(r.qbar || "", /슬랙 · 확인이 필요해요/, `접은 띠가 사람 차례를 안 말한다: ${r.qbar}`);
});
//  (#6494) 엣지 표 R1~R11 — scratchpad 사양의 화면 동작 행. 단언은 가짜 브라우저 칸이 «무엇을 몇 번 열었나 · 몇 번 내렸나» 로 한다.
t("S33 ★ 바로 연결의 슬랙(매니지드 중계) — 허용 주소를 그대로 열고, 슬랙이 «워크스페이스의 Slack URL» 로 돌리면 같은 redir 의 이메일 로그인 화면으로 바꿔 싣는다 · 로그인 화면 안에서는 그대로 · 로그인 뒤 슬랙 앱으로 빠지면 허용 주소로 한 번 다시 싣는다", () => {
  const r = got("s33");
  assert.deepEqual(r.a.calls, ["slack"], "배선 — 허용 주소를 받는 문을 부르지 않았다");
  assert.deepEqual(r.a.pages, ["connect-direct|" + SLACK_RELAY], "R1 허용 주소(중계)를 그대로 열지 않았다");
  assert.equal(r.a.who, "me");
  assert.match(r.a.sub || "", /슬랙 계정.*로그인.*워크스페이스를 고른/, `R10 왼쪽 안내가 새 흐름(계정 로그인 → 워크스페이스 고르기 → 허용)을 말하지 않는다: ${r.a.sub}`);
  assert.deepEqual(r.b, { pages: [SLACK_RELAY, SLACK_LOGIN], pDestroy: 1 }, "★ R2 «워크스페이스의 Slack URL» 화면을 그대로 두었다 — 사람이 워크스페이스 주소를 넣어야 한다");
  assert.deepEqual(r.c, { pages: 2, pDestroy: 1 }, "R3 로그인 화면 안에서 움직였는데 칸을 다시 세웠다");
  assert.deepEqual(r.d, { pages: [SLACK_RELAY, SLACK_LOGIN, SLACK_RELAY], pDestroy: 2 }, "★ R4 로그인 뒤 슬랙 앱으로 빠졌는데 허용 화면으로 보내지 않았다");
  assert.deepEqual(r.e, { pages: 3, pDestroy: 2 }, "R5 허용 주소로 다시 연 칸에서 또 바꿔 싣는다(돌고 돈다)");
});
t("S33b 슬랙 칸 — 이미 로그인(허용 화면이 바로 섬)은 그대로 · 사람이 고른 주소 입력(redir 없음)은 그대로 · 주소 입력이 거듭 와도 한 시도에 2번까지 · 새 시도는 다시 센다", () => {
  const r = got("s33b");
  assert.deepEqual(r.signed, { pages: 1, pDestroy: 0 }, "R6 이미 로그인해 허용 화면이 섰는데 칸을 다시 세웠다");
  assert.deepEqual(r.chose, { pages: 1, pDestroy: 0 }, "R7 사람이 고른 주소 입력 화면을 로그인 화면으로 바꿨다");
  assert.deepEqual(r.loop, { logins: 2, pages: 3 }, `★ R8 주소 입력 화면이 거듭 올 때 바꿔 싣는 횟수가 상한(2)이 아니다: ${JSON.stringify(r.loop)}`);
  assert.deepEqual(r.fresh.pages, [SLACK_RELAY, SLACK_LOGIN], "R8 새로 시작한 시도인데 바꿔 싣지 않는다(앞 시도의 횟수를 이어 셌다)");
});
t("S33c 직결(slack.com 허용 주소)도 그대로 열고 주소 입력이면 바꿔 싣는다 · 다른 앱(노션) 칸은 슬랙 주소 입력 화면을 봐도 그대로", () => {
  const r = got("s33c");
  assert.deepEqual(r.first, [r.AUTH], "R9 직결 허용 주소를 그대로 열지 않았다(이미 로그인한 사람도 로그인 화면을 거친다)");
  assert.deepEqual(r.swapped, [r.AUTH, SLACK_LOGIN], "★ R9 직결에서 «워크스페이스의 Slack URL» 화면을 바꿔 싣지 않았다");
  assert.equal(r.notion.wired, true, "배선 — 노션 칸의 브라우저가 서지 않았다");
  assert.deepEqual({ pages: r.notion.pages, pDestroy: r.notion.pDestroy }, { pages: 1, pDestroy: 0 }, "R11 노션 칸이 슬랙 로그인 화면으로 바꿔 실었다");
});
t("S33d ★ 평소 가져오기의 슬랙에는 평소 브라우저 안내가 서지 않는다 — [기본 브라우저에서 로그인] 을 고른 사람만 나가고 [앱에서 다시 열기] 로 돌아온다", () => {
  const a = got("s33").a, r = got("s33d");
  assert.deepEqual([a.guide, a.frame, a.sw], [false, true, "기본 브라우저에서 로그인"], "★ 팀 온보딩의 안내가 일반 가져오기에 섰거나, 바꾸는 단추가 없다");
  const self = new URL(r.self.outside.outs[0]);
  assert.deepEqual([r.relay.outside.outs, r.self.outside.outs.length, self.origin + self.pathname], [[SLACK_RELAY], 1, "https://slack.com/signin"], "평소 브라우저로 여는 주소가 다르다(직접 설치는 로그인 화면부터)");
  //  돌아갈 곳은 슬랙이 스스로 싣는 /oauth 다 — /oauth/v2/authorize 면 목록의 [열기] 가 슬랙 오류로 끝난다(원준 2026-12-24).
  const back = new URL(self.searchParams.get("redir"), "https://slack.com"); assert.equal(back.origin + back.pathname, "https://slack.com/oauth");
  for (const [k, v] of new URL(r.AUTH).searchParams) assert.deepEqual(back.searchParams.getAll(k), [v], k);
  for (const [k, url] of [["relay", SLACK_RELAY], ["self", r.AUTH]]) {
    assert.deepEqual([r[k].outside.guide, r[k].outside.nowT, r[k].outside.sw, r[k].outside.pages], [false, "슬랙 연결을 기다리고 있어요", "앱에서 다시 열기", 1], k);
    assert.deepEqual(r[k].back, { outs: [], pages: [url, url], frame: true }, `${k} — 앱으로 돌아왔는데 이 창의 브라우저 칸이 서지 않는다`);
  }
});
t("S31 ★ 창은 누르자마자 선다 — 세션이 서기 전엔 «슬랙 여는 중이에요 · AI가 준비하고 있어요» · 서면 브라우저 · 접으면 접힌 채 · 실패면 창을 걷는다", () => {
  const r = got("s31");
  assert.deepEqual({ sheet: r.early.sheet, name: r.early.name, start: r.early.start }, { sheet: true, name: "슬랙", start: 1 }, `★ 서버 답(1.2초)을 기다리느라 창이 안 떴다: ${JSON.stringify(r.early)}`);
  assert.deepEqual(r.early.cover, ["슬랙 여는 중이에요", "AI가 준비하고 있어요"], JSON.stringify(r.early.cover));
  assert.deepEqual({ web: r.early.web, browser: r.early.browser }, { web: false, browser: 0 }, "세션도 없는데 브라우저를 세웠다");
  assert.equal(r.early.help, false, "열 대화도 없는데 [AI에게 물어보기] 를 보인다");
  assert.equal(r.early.nowT, "슬랙 가져오는 중");
  assert.deepEqual(r.early.plan, ["app:slack:doing"]);
  assert.equal(r.early.sel, false, "창을 먼저 띄웠는데 아래 띠(고른 칸)가 창 밑으로 비친다");
  assert.deepEqual({ sheet: r.late.sheet, web: r.late.web, browser: r.late.browser, session: r.late.session, help: r.late.help, sel: r.late.sel }, { sheet: true, web: true, browser: ["box-1"], session: ["box-1"], help: true, sel: false });
  assert.notEqual(r.late.coverS, "AI가 준비하고 있어요", "세션이 섰는데 준비 중이라고 한다");
  assert.deepEqual(r.mini, { sheet: false, qbar: true }, "기다리는 동안 접을 수 없다");
  assert.deepEqual(r.miniLate, { sheet: false, qbar: true }, "★ 접어 뒀는데 서버 답이 오자 창이 다시 펴졌다");
  assert.equal(r.failEarly, true, "실패 시험의 배선 — 창이 먼저 뜨지 않았다");
  assert.deepEqual({ sheet: r.failed.sheet, qbar: r.failed.qbar }, { sheet: false, qbar: false }, "★ 시작에 실패했는데 먼저 띄운 창이 남았다");
  assert.match(r.failed.toast, /가져오기를 시작하지 못했어요\. 서버가 바빠요/);
  assert.equal(r.failed.sel && r.failed.sel.n, "슬랙", "실패했는데 고른 칸을 잃었다(다시 누를 수 없다)");
});
t("S32 ★ AI가 없어 예약해도 로그인용 전체 화면 가림은 만들지 않는다", () => {
  const r = got("s32");
  assert.deepEqual({ lspot: r.on.lspot, root: r.on.root, step: r.on.step }, { lspot: false, root: false, step: false }, `★ 기다리는 로그인 칸을 안 밝혔다: ${JSON.stringify(r.on)}`);
  assert.equal(r.on.dim, false, `밝힌 칸 밖이 어두워지지 않는다(스타일)`);
  assert.match(r.on.toast, /AI 계정을 먼저 연결/);
  assert.equal(r.on.flash, true, "로그인 칸을 밝혔는데 AI 칸 전체도 깜빡인다");
  assert.deepEqual({ go: r.on.go, start: r.on.start }, { go: "1개 예약됨", start: 0 }, "예약이 안 됐다 — 로그인이 끝나도 이어서 가져오지 않는다");
  assert.deepEqual(r.esc, { lspot: false, root: false }, "Esc 로 밝힘이 안 걷힌다");
  assert.deepEqual(r.none, { lspot: false, toast: "AI 계정을 먼저 연결해 주세요. 앱 가져오기는 AI가 해요.", flash: true }, `기다리는 로그인이 없는데 종전대로가 아니다: ${JSON.stringify(r.none)}`);
});
t("S3 ★ AI 0 — 예약 → AI 가 연결되면 이어서 시작", () => {
  const r = got("s3");
  assert.equal(r.a.go, "1개 가져오기 예약");
  assert.deepEqual({ start: r.b.start, modal: r.b.modal }, { start: 0, modal: false }); assert.match(r.b.sel.s, /AI 연결이 끝나면/); assert.equal(r.b.sel.off, true);
  assert.deepEqual(r.c, { start: [SLACK], sheet: true, modal: false });
});
t("S4 ★ 웹에서 넘어온 칸 — 창 없이 곧바로 · 틀린 열쇠는 버린다", () => {
  const r = got("s4");
  assert.deepEqual(r.start, [SLACK]); assert.equal(r.modal, false); assert.deepEqual(r.s.sheet.plan, ["app:slack:doing", "app:notion:wait"]);
});
t("W1 ★ 웹 — [앱에서 가져오기] 가 고른 칸을 앱으로 넘긴다", () => {
  const r = got("w1");
  assert.equal(r.s.note, true); assert.deepEqual([r.s.sel.go, r.s.sel.s], ["앱에서 가져오기", "Lively 앱이 열리면서 바로 시작해요"]);
  assert.deepEqual(r.opened, ["lively://open?ws=11111111-2222-3333-4444-555555555555&take=slack%2Cnotion"]);
});
const OFF = { on: false, coach: null, inert: [], aiInert: false, coachAbove: null };
//  #6065 따라하기 — 위 띠의 1 · 2 · 3 을 차례로 밝힌다. 띠는 흐리지 않는다(몇 번째인지 거기서 보인다).
t("O1 ★ 처음 설정 · AI 0 — AI만 밝히고 [나중에] 뒤 파일과 앱을 쓴다", () => {
  const r = got("o1");
  assert.deepEqual(r.a, { on: true, coach: "AI 계정부터 연결하세요", inert: ["files", "apps"], aiInert: false, coachAbove: true });
  assert.deepEqual(r.b, OFF); // AI is the only spotlight step (#6291).
  //  이 서버는 이미 이어진 앱이 있다 — 끝난 3 은 건너뛰고 따라하기가 끝난다
  assert.deepEqual([r.c, r.d], [OFF, OFF]);
  assert.equal(r.hash, "#/welcome", "[나중에] 가 처음 설정을 떠났다");
});
t("O2 평소 주소 · 처음 설정이 남은 사람 · AI 0 — 밝히지 않는다(처음 설정 주소에서만)", () => assert.deepEqual(got("o2"), OFF));
t("O3 처음 설정 · AI 1 — 안내 없이 파일과 앱을 쓴다", () => { const r = got("o3"); assert.deepEqual([r.on, r.coach, r.aiInert], [false, null, false]); });
t("O4 ★ AI 연결 뒤 AI 안내만 끝난다", () => { const r = got("o4"); assert.equal(r.a.coach, "AI 계정부터 연결하세요"); assert.deepEqual([r.b.on, r.b.coach], [false, null]); });
t("O5 ★ 파일을 올려도 머문다 — [다음] 을 눌러야 넘어간다(더 올릴 수 있다)", () => {
  const r = got("o5");
  assert.deepEqual(r.before, { on: false, coach: null, next: null, skip: false, filesInert: false, rows: 0 });
  assert.deepEqual(r.one, { on: false, coach: null, next: null, skip: false, filesInert: false, rows: 1 }, "★ 파일 하나에 저절로 다음 칸으로 넘어갔거나 [다음] 이 없다");
  assert.deepEqual(r.two, { ...r.one, rows: 2 }, "★ 둘째 파일을 올릴 수 없다");
  //  이어진 앱이 있는 서버라 다음 걸음(쓰던 앱)은 끝난 것 — 따라하기가 끝나고 [다음] 도 걷힌다
  assert.deepEqual([r.after.on, r.after.next, r.after.filesInert], [false, null, false]);
  assert.equal(r.hash, "#/welcome");
});
t("O6 ★ 정해 둔 폴더가 있어도 추가 안내로 파일을 잠그지 않는다", () => {
  const r = got("o6");
  assert.deepEqual([r.on, r.coach, r.next, r.filesInert], [false, null, null, false]);
});
const NEON = "라이블리 liv-connect-db 스킬로 Neon 데이터베이스를 연결해 줘." + HOW;
t("B1 ★ 연결 전 데이터베이스 칸에 체크칸 · 앱 칸과 함께 골라 맡긴다", () => {
  const r = got("b1");
  assert.deepEqual(r.a, { neon: { state: "pick", role: "checkbox", cbx: true }, other: { state: "ok", role: null, cbx: false } });
  assert.equal(r.sel.n, "Neon · 슬랙");
  assert.deepEqual(r.start, [NEON]);
});
t("B2 ★ 웹 — 데이터베이스 칸은 db-<종류> 열쇠로 앱에 넘긴다", () => {
  assert.deepEqual(got("b2").opened, ["lively://open?ws=11111111-2222-3333-4444-555555555555&take=db-neon"]);
});
t("B3 ★ 앱 — 넘어온 db-<종류> 로 그 칸을 골라 곧바로 시작 · _db 는 버린다", () => {
  assert.deepEqual(got("b3"), { start: [NEON], modal: false });
});
t("D1 ★ 상세는 한 페이지 — 목록 자리를 쓰고 [← 가져오기] 로 돌아온다 · 연결된 AI 를 누르면 AI 계정 페이지", () => {
  const r = got("d1");
  //  (#6539) 구글 세 줄은 상세 하나(google)를 함께 쓴다 — 고정값에서 «연결됨» 인 첫 줄이 구글 캘린더일 수 있다.
  const detailOf = (k) => { const a = k.split(":")[1]; return a === "google-drive" || a === "google-calendar" ? "google" : a; };
  assert.deepEqual({ drawer: r.a.drawer, list: r.a.listShown, hash: r.a.hash }, { drawer: true, list: false, hash: "#/connect/" + detailOf(r.okKey) });
  assert.equal(r.b.listShown, true, "돌아왔는데 목록이 안 보인다");
  assert.equal(r.hadAi, true, "연결된 AI 줄이 없다(시험 전제)");
  assert.deepEqual({ page: r.ai.drawer, list: r.ai.listShown, title: r.ai.pageT }, { page: true, list: false, title: "AI 계정" }, "★ 연결된 AI 칸을 눌러도 반응이 없다");
  assert.deepEqual({ page: r.aiBack.drawer, list: r.aiBack.listShown }, { page: false, list: true });
  assert.deepEqual({ drawer: r.b.drawer, hash: r.b.hash, start: r.start }, { drawer: false, hash: "#/connect", start: 0 });
});
t("D2 주소 #/connect/_git → 상세 페이지", () => assert.equal(got("d2").drawer, true));
for (const app of ["outlook", "onedrive"]) for (const ai of ["Claude", "ChatGPT"]) {
  t("마이크로소프트 연결 선택 " + app + " " + ai, () => {
    const r = got(app + ai);
    assert.deepEqual(r.face, { state: "pick", role: "checkbox" }, "★ 연결 전용 앱 칸이 체크칸이 아니다(#6531)");
    assert.match(r.progress, /연결 확인/);
    assert.doesNotMatch(r.progress, /범위 정하기|첫 수집/);
    assert.match(r.seen.text, /Microsoft 365/);
    assert.match(r.seen.text, app === "outlook" ? /Microsoft Outlook Email/ : /회사·학교/);
    assert.equal(r.seen.tools, false);
    assert.ok(r.seen.links.some(url => url.startsWith("https://claude.ai/")));
    assert.ok(r.seen.links.includes("https://chatgpt.com/apps/" + app + "/connector_x"));
    assert.equal(r.starts.length, 1);
    assert.ok(r.starts[0].includes(ai + " 로 연결") && r.starts[0].includes(app === "outlook" ? "아웃룩" : "원드라이브"));
  });
}
t("클로드만 연결된 아웃룩에서 자체 연결을 누르면 허용 절차를 시작한다", () => {
  assert.deepEqual(got("msNative"), { starts: 0, consent: 1 });
});
const MS_VIA = (app, ai) => (ai === "Claude" ? "라이블리 liv-connect-claude 스킬로 " : "라이블리 liv-connect 스킬로 ") + app + (app === "아웃룩" ? "을 " : "를 ") + ai + " 로 연결해 줘." + HOW;
t("MS6531a ★ Claude 만 연결 — 아웃룩 칸은 체크칸 · 슬랙과 함께 골라 한 번에 · 아웃룩 차례에 묻지 않고 Claude 로 맡긴다", () => {
  const r = got("ms6531one");
  assert.deepEqual(r.face, { state: "pick", role: "checkbox", sub: "메일 · 일정" }, "★ 아웃룩이 여전히 «연결 방법 선택» 칸이다");
  assert.equal(r.modal, "2개를 차례로 가져와요");
  assert.equal(r.during.start.length, 1); assert.match(r.during.start[0], /슬랙/); assert.equal(r.during.asked, false);
  assert.deepEqual(r.start.slice(1), [MS_VIA("아웃룩", "Claude")], "★ Claude 만 연결돼 있는데 계정을 물었거나 다른 계정으로 맡겼다");
  assert.equal(r.asked, false, "★ 고를 것이 하나인데 물었다");
  assert.equal(r.page, false, "상세로 돌려보냈다");
});
t("MS6531b ★ 둘 다 연결 — 슬랙 차례엔 묻지 않고, 아웃룩 차례에 창이 «어느 계정으로?» 를 묻는다 · 고르면 그 계정으로 이어 간다", () => {
  const r = got("ms6531both");
  assert.equal(r.face, "pick");
  assert.deepEqual(r.during, { start: 1, asked: false });
  assert.equal(r.ask.shown, true, "★ 아웃룩 차례에 묻는 칸이 없다");
  assert.deepEqual(r.ask.btns, ["Claude로 연결", "ChatGPT로 연결"]);
  assert.equal(r.ask.t, "아웃룩을 어느 계정으로 연결할까요?");
  assert.equal(r.ask.s, "Claude와 ChatGPT가 모두 연결돼 있어요. 아웃룩을 연결할 계정을 골라 주세요.");
  assert.equal(r.ask.who, "me", "사람 차례로 보이지 않는다");
  assert.equal(r.ask.starts, 1, "★ 고르기 전에 도우미에게 맡겼다");
  assert.equal(r.ask.tileSub, "연결할 계정을 골라 주세요");
  assert.match(r.ask.steps, /계정 고르기/);
  assert.equal(r.ask.help, false, "고르는 칸에 [AI에게 물어보기] 가 선다");
  assert.equal(r.ask.cover, "아웃룩 연결 계정을 고르고 있어요", "브라우저 자리에 «여는 중» 이 보인다");
  assert.equal(r.ask.page, false, "상세로 돌려보냈다");
  assert.match(r.mini, /아웃룩 · 연결할 계정을 골라 주세요/);
  assert.deepEqual(r.after.start, [r.after.start[0], MS_VIA("아웃룩", "ChatGPT")], "★ 고른 계정으로 맡기지 않았다");
  assert.equal(r.after.asked, false);
  assert.equal(r.after.sids[1], "box-1", "같은 도우미 세션에 이어서 맡기지 않았다");
  assert.deepEqual(r.fin, { end: true, t: "다 가져왔어요", outlook: "ok" });
});
t("MS6531c ★ 원드라이브만 골랐다(둘 다 연결) — 세션이 없어도 창이 서서 묻는다 · 자료 정리 승인은 얹지 않는다 · 고르면 그 계정으로", () => {
  const r = got("ms6531solo");
  assert.equal(r.modal, "1개를 차례로 가져와요");
  assert.deepEqual(r.ask, { sheet: true, shown: true, t: "원드라이브를 어느 계정으로 연결할까요?", starts: 0, seat: false });
  assert.deepEqual(r.boot, { sheet: true, asked: false, cover: "원드라이브 여는 중이에요" }, "★ 고른 뒤 도우미가 뜨는 동안 창이 사라졌다");
  assert.deepEqual(r.start, [MS_VIA("원드라이브", "Claude")]);
  assert.deepEqual(r.after, { sheet: true, session: ["box-1"], browser: ["box-1"] }, "도우미가 뜬 뒤 창에 그 세션이 서지 않았다");
});
t("MS6531f ★ 고를 때는 둘이었는데 차례가 오기 전에 하나로 줄었다 — 묻지 않고 남은 계정(Claude)으로 맡긴다", () => {
  const r = got("ms6531late");
  assert.equal(r.asked, false, "★ 하나로 줄었는데 물었다");
  assert.deepEqual(r.start.slice(1), [MS_VIA("아웃룩", "Claude")]);
  assert.equal(r.sheet, true);
});
t("MS6531g 묻는 동안 두 길이 모두 꺼졌다 — 빈 물음에 가두지 않고 건너뛰고 까닭을 알린다(아웃룩만이면 창이 닫힌다)", () => {
  const r = got("ms6531gone");
  assert.equal(r.before, true);
  assert.equal(r.asked, false, "★ 고를 계정이 없는 물음에 가뒀다");
  assert.equal(r.start, 0);
  assert.equal(r.sheet, false);
  assert.match(r.toasts, /아웃룩은 지금 연결할 수 있는 계정이 없어서 건너뛰었어요/);
});
t("DB6546a ★ 드롭박스를 슬랙과 함께 골라 한 번에(Claude 만 연결) — 체크칸 · 아랫줄 «파일 · 폴더» · 드롭박스 차례에 묻지 않고 Claude 로 맡긴다 · 연결되면 끝", () => {
  const r = got("dbx6546pick");
  assert.deepEqual(r.face, { state: "pick", role: "checkbox", sub: "파일 · 폴더" }, "★ 드롭박스 칸이 체크칸이 아니거나 아랫줄이 가져오는 것이 아니다");
  assert.equal(r.modal, "2개를 차례로 가져와요");
  assert.equal(r.during.start.length, 1); assert.match(r.during.start[0], /슬랙/); assert.equal(r.during.asked, false);
  assert.deepEqual(r.mid.start.slice(1), [MS_VIA("드롭박스", "Claude")], "★ Claude 만 연결돼 있는데 계정을 물었거나 다른 계정으로 맡겼다");
  assert.equal(r.mid.asked, false, "★ 고를 것이 하나인데 물었다");
  assert.equal(r.mid.page, false, "상세로 돌려보냈다");
  assert.deepEqual(r.fin, { end: true, t: "다 가져왔어요", dropbox: "ok" }, "★ 드롭박스의 Claude 길이 연결됐는데 차례가 끝나지 않는다");
});
t("DB6546b ★ 드롭박스 상세 — AI 계정 카드 둘(«그런 앱이 없어요» 아님 · 수집 · 도구 칸 없음) · Dropbox 이름과 설명 · 공식 로고 · [ChatGPT로 연결] → 도우미에게 맡긴다", () => {
  const r = got("dbx6546detail");
  assert.doesNotMatch(r.seen.missing, /그런 앱이 없습니다/, "★ 드롭박스 상세가 «그런 앱이 없어요» 로 떨어졌다");
  assert.equal(r.seen.title, "드롭박스");
  assert.equal(r.seen.desc, "연결할 AI 계정을 선택하세요. 라이블리에서 자료를 자동으로 수집하지 않습니다.", "★ AI 계정 전용 상세가 아니다");
  assert.deepEqual(r.seen.heads, ["Claude 커넥터", "ChatGPT 앱"]);
  assert.deepEqual(r.seen.blurbs, ["Claude에 드롭박스를 연결해 두면 Claude가 내 드롭박스 파일을 찾아 읽을 수 있습니다.", "ChatGPT의 Dropbox 앱으로 내 드롭박스 파일을 찾아 읽을 수 있습니다."], "★ 드롭박스 설명이 아니다");
  assert.match(r.seen.text, /Claude에서 Dropbox 커넥터를 연결하면 여기서 보입니다\./);
  assert.match(r.seen.text, /ChatGPT에서 Dropbox 앱을 연결하면 여기서 보입니다\./);
  assert.doesNotMatch(r.seen.text, /Microsoft|마이크로소프트|셰어포인트|원드라이브/, "★ 드롭박스 상세에 마이크로소프트 말이 섞였다");
  assert.deepEqual({ tools: r.seen.tools, collect: r.seen.collect }, { tools: false, collect: false }, "수집 · 도구 칸이 선다");
  assert.ok(r.seen.links.some((u) => u.startsWith("https://claude.ai/")), "Claude 커넥터 화면 링크가 없다");
  assert.ok(!r.seen.links.some((u) => u.startsWith("https://chatgpt.com/")), "잰 적 없는 ChatGPT 설치 주소 링크가 있다");
  assert.equal(r.seen.logo, "#0061FF", "드롭박스 공식 로고(브랜드색)가 아니다");
  assert.equal(r.starts.length, 1);
  assert.ok(r.starts[0].includes("드롭박스를 ChatGPT 로 연결해 줘"), r.starts[0]);
  assert.match(r.progress, /연결 확인/);
  assert.doesNotMatch(r.progress, /범위 정하기|첫 수집/);
});
t("MS6531d ★ 웹에서 넘어온 아웃룩(ChatGPT 만 연결) — 상세로 돌려보내지 않고 곧바로 ChatGPT 로 맡긴다 · 안내 알림 없음", () => {
  const r = got("ms6531take");
  assert.deepEqual(r.start, [MS_VIA("아웃룩", "ChatGPT")]);
  assert.equal(r.modal, false); assert.equal(r.page, false);
  assert.doesNotMatch(r.toasts, /선택해 주세요/);
});
t("MS6531e 다시 로그인이 필요한 아웃룩(Claude 길) — 손볼 칸을 누르면 그 계정으로 곧바로 맡긴다(상세 · 물음 없음)", () => {
  const r = got("ms6531fix");
  assert.deepEqual(r.face, { state: "fix", sub: "다시 로그인이 필요해요" });
  assert.deepEqual(r.start, [MS_VIA("아웃룩", "Claude")]);
  assert.equal(r.page, false); assert.equal(r.asked, false);
});
//  (#6539) 구글은 지메일 · 구글 드라이브 · 구글 캘린더 세 줄이다. Claude · ChatGPT 길은 지메일만 잇는다(ai_app gmail) — 도우미에게도 «지메일» 로 말한다.
const GOOGLE_VIA = "라이블리 liv-connect 스킬로 지메일을 ChatGPT 로 연결해 줘." + HOW;
t("G1R ★ 구글 캘린더 줄로 연 구글 상세의 [ChatGPT로 연결] 도 지메일로 잇는다(캘린더엔 AI 계정 길이 없다)", () => {
  const r = got("g1row");
  assert.deepEqual([r.cal.state, r.hash], ["ok", "#/connect/google"], "시험 전제 — 캘린더 줄이 «연결됨» 이고 누르면 구글 상세가 열린다");
  assert.deepEqual(r.start, [GOOGLE_VIA], "★ 누른 줄(구글 캘린더)로 ChatGPT 연결을 맡겼다");
});
t("G1 ★ 구글 상세의 [ChatGPT로 연결] → 연결 도우미에게 «구글을 ChatGPT 로 연결해 줘» · 상세가 닫히고 창이 선다 · 차례 칸은 없다", () => {
  const r = got("g1");
  assert.equal(r.seen.head, "내 ChatGPT 계정에 연결하기", "상세의 «더 보기» 에 ChatGPT 칸이 없다");
  assert.equal(r.seen.name, "ChatGPT 앱");
  assert.deepEqual(r.seen.btns, ["ChatGPT로 연결", "ChatGPT에서 직접 열기", "다시 확인"]);
  assert.equal(r.seen.soon, "ChatGPT로 자료를 모으는 기능은 준비 중입니다. 연결은 지금 해 둘 수 있습니다.", "★ 연결해도 수집이 시작되지 않는다는 한 줄이 없다");
  assert.ok(r.seen.claudeHead.includes("내 Claude 계정으로 모으기"), "Claude 칸이 사라졌다");
  assert.deepEqual(r.start, [GOOGLE_VIA], "★ 도우미에게 간 말에 ChatGPT 가 없다 — 도우미는 권하는 길(Claude)을 고른다");
  assert.deepEqual({ drawer: r.drawer, sheet: r.sheet, hash: r.hash, steps: r.steps }, { drawer: false, sheet: true, hash: "#/connect", steps: 0 }, "상세가 닫히고 창이 서야 한다 · 차례 칸으로 올리지 않는다");
});
t("G6 ★ 차례 칸 없이 맡긴 창([ChatGPT로 연결])은 화면을 새로 세워도 다시 선다 — 같은 세션의 대화 · 브라우저 · 말을 다시 보내지 않는다 / 닫았거나 세션이 사라졌으면 서지 않는다", () => {
  const r = got("g6");
  assert.deepEqual(r.first, { sheet: true, term: "box-1", web: true, starts: 1 }, "시험 전제 — 처음에 창 · 대화 · 브라우저가 서야 한다");
  assert.deepEqual({ sheet: r.back.sheet, term: r.back.term, web: r.back.web }, { sheet: true, term: "box-1", web: true },
    "★ 화면을 새로 세우니 연결 창 · AI 브라우저가 사라졌다 — 로그인 넘김의 [완료] 를 누를 자리가 없다(윤상민 2026-12-15)");
  assert.equal(r.back.starts, 1, "★ 돌아왔을 때 도우미에게 말을 다시 보냈다(같은 일을 두 번 시킨다)");
  assert.equal(r.back.steps, 0, "차례 칸이 생겼다 — 이 창은 차례가 없는 창이다");
  assert.equal(r.closedNow, false, "시험 전제 — 닫기 단추가 창을 닫아야 한다");
  assert.deepEqual({ sheet: r.afterClose.sheet, term: r.afterClose.term, starts: r.afterClose.starts }, { sheet: false, term: null, starts: 1 }, "★ 사람이 닫은 창이 다시 섰다");
  assert.equal(r.again.sheet, true, "시험 전제 — 둘째 판의 창이 서야 한다");
  assert.deepEqual({ sheet: r.gone.sheet, term: r.gone.term }, { sheet: false, term: null }, "★ 사라진 세션의 창을 다시 세웠다");
  assert.deepEqual(r.plain, { sheet: false, term: null, web: false, sess: 0 }, "(대조) 창을 연 적이 없는데 창이 섰다");
});
t("G2 ★ 대조 — 연결 전 앱 상세의 [연결] 이 넘기는 말은 종전 그대로다(ChatGPT 가 섞이지 않는다)", () => {
  const r = got("g2");
  assert.equal(r.had, true, "클릭업 상세에 [연결] 이 없다(시험 전제)");
  assert.deepEqual(r.start, ["라이블리 liv-connect 스킬로 클릭업 연결해 줘." + HOW]);
  assert.equal(r.gptPart, false, "ChatGPT 길이 없는 앱에 ChatGPT 칸이 섰다");
});
t("G3 ★ ChatGPT 에만 연결된 구글 — 가져오기 칸은 «연결됨» 이 아니고, 상세는 «모으기는 준비 중 · 수집은 아직 시작되지 않아요» 를 말한다", () => {
  const r = got("g3");
  assert.ok(r.tileState && !r.tileState.startsWith("ok:"), `★ 모이는 것이 없는데 칸이 연결됨이다 — ${r.tileState}`);
  assert.ok(String(r.tileClaude).startsWith("ok:"), `대조가 무너졌다 — Claude 길이 연결됨인 구글 칸은 연결됨이어야 한다: ${r.tileClaude}`);
  assert.equal(r.st, "ChatGPT에 Gmail 앱이 연결돼 있습니다.");
  assert.equal(r.soon, "ChatGPT로 자료를 모으는 기능은 준비 중입니다. 연결은 돼 있지만 수집은 아직 시작되지 않습니다.");
  assert.deepEqual(r.btns, ["다시 확인"]);
});
t("G4 웹(맡길 세션 없음) — 서버가 준 주소의 [ChatGPT에서 연결 ↗] 이 선다", () => {
  const r = got("g4");
  assert.deepEqual(r.btns, ["ChatGPT에서 연결", "다시 확인"]);
  assert.equal(r.href, "https://chatgpt.com/apps/gmail/connector_x");
});
t("G5 ChatGPT 길이 없는 응답(스위치 꺼진 워크스페이스) — 상세에 ChatGPT 칸이 없다 · Claude 칸은 그대로", () => {
  const r = got("g5");
  assert.equal(r.more, true, "상세의 «더 보기» 가 없다(시험 전제)");
  assert.equal(r.gptPart, false);
  assert.ok(r.heads.includes("내 Claude 계정으로 모으기"));
  assert.ok(!r.heads.some((h) => /ChatGPT/.test(h)));
});
//  (#5999 · 2026-12-14 상민 «이미 가져오기에선 클로드로 연결돼 있고 이거 해제 왜 못하냐») ai 길로만 이어진 칸의 [연결 끊기] · 끈 뒤의 [다시 켜기] · AI 계정 [로그아웃].
t("K1 ★ Claude 로만 이어진 구글의 서랍에 [연결 끊기] 가 서고, 확인 창이 잃는 것과 남는 것을 말한다 · [취소] 는 보내지 않는다", () => {
  const r = got("k1");
  assert.deepEqual(r.seen, { drawer: true, link: "연결 끊기" }, "★ ai 길로만 이어진 앱의 서랍에 [연결 끊기] 가 없다 — 해제할 길이 없다");
  assert.deepEqual(r.ask, {
    title: "구글을 Claude로 모으는 것을 끌까요?",
    msg: "앞으로 내 Claude 계정으로 구글 자료를 모으지 않습니다.",
    note: "이미 모은 자료는 남습니다. Claude 안의 구글 연결도 그대로입니다. 그 연결까지 끊으려면 Claude 설정에서 해제해 주세요.",
    btns: ["취소", "끄기"],
  });
  assert.deepEqual(r.stay, { calls: 0, drawer: true, confirm: false, link: true }, "[취소] 인데 보냈거나 서랍이 닫혔다");
});
t("K2 ★ 확인 → 그 길을 끄는 문으로 보낸다(app · provider · enabled:false) · 상세가 닫히고 칸이 «연결됨» 이 아니다 · 로그인 정보 해제는 부르지 않는다", () => {
  const r = got("k1").after;
  assert.deepEqual(r.calls, [{ app: "google", provider: "claude", enabled: false }]);
  assert.equal(r.disconnects, 0, "지울 로그인 정보가 없는 길인데 해제 문을 불렀다");
  assert.deepEqual({ drawer: r.drawer, hash: r.hash, start: r.start }, { drawer: false, hash: "#/connect", start: 0 }, "상세가 닫혀야 한다 · AI 에게 맡기지 않는다");
  assert.ok(r.tile && !r.tile.startsWith("ok:"), `★ 껐는데 칸이 아직 연결됨이다 — ${r.tile}`);
  assert.match(r.toast, /껐습니다\. 내 Claude 계정으로 구글 자료를 모으지 않습니다\. 이미 모은 자료는 남습니다\./);
});
t("K3 ★ 끈 뒤 그 앱 상세 — «더 보기» 가 펴져 «내가 꺼 둔 길이에요» + [다시 켜기] · 누르면 다시 켜지고 칸이 «연결됨» 으로 돌아온다", () => {
  const r = got("k1");
  assert.equal(r.offView.open, true, "★ «더 보기» 가 접혀 있다 — 꺼 둔 사실과 [다시 켜기] 가 숨는다");
  assert.equal(r.offView.st, "꺼 둔 연결 방법입니다. 내 Claude 계정으로 Gmail 자료를 모으지 않습니다.");
  assert.equal(r.offView.bl, "다시 켜면 그때부터 계속 모읍니다. 이미 모은 자료는 그대로 있습니다.");
  assert.deepEqual(r.offView.btns, ["다시 켜기"]);
  assert.deepEqual(r.back.calls, [{ app: "google", provider: "claude", enabled: false }, { app: "google", provider: "claude", enabled: true }]);
  assert.ok(String(r.back.tile).startsWith("ok:"), `다시 켰는데 칸이 연결됨이 아니다 — ${r.back.tile}`);
});
t("K4 ★ 계정 연결(OAuth)과 ai 길이 둘 다 있으면 종전 해제가 먼저다 — 글도 종전 그대로 · ai 길을 끄는 문은 부르지 않는다", () => {
  const r = got("k4");
  assert.equal(r.link, "연결 끊기");
  assert.deepEqual(r.ask, { title: "Google 연결을 해제할까요?", msg: "AI가 이 앱을 내 계정으로 쓰지 못하게 됩니다.", note: "저장해 둔 로그인 정보가 지워집니다. 다시 쓰려면 처음부터 연결해야 합니다.", btns: ["취소", "연결 해제"] });
  assert.deepEqual(r.disconnects, [{ server: "google" }]);
  assert.equal(r.routeCalls, 0, "★ 종전 해제인데 ai 길을 끄는 문을 불렀다");
});
t("K5 끊을 것이 없는 연결된 칸(내 로그인 정보도 ai 길도 없음)에는 [연결 끊기] 가 서지 않는다", () => {
  const r = got("k5");
  assert.deepEqual({ drawer: r.drawer, dRe: r.dRe }, { drawer: true, dRe: true }, "서랍이 서지 않았다(시험 전제)");
  assert.equal(r.link, false);
});
t("K6 다시 로그인이 필요한 Claude 길의 서랍에도 [연결 끊기] 가 선다", () => {
  const r = got("k6");
  assert.deepEqual(r, { drawer: true, link: "연결 끊기" }, JSON.stringify(r));
});
t("K7 ★ 슬랙 — 내 로그인은 지웠는데 봇 수집이 남은 상태에서도 [연결 끊기] 가 서고, 끊으면 «연결됨» 이 아니다", () => {
  const r = got("k7");
  assert.deepEqual({ drawer: r.drawer, link: r.link }, { drawer: true, link: "연결 끊기" }, "★ 끊을 길이 없다 — 슬랙이 «연결됨» 인 채로 갇힌다");
  assert.equal(r.ask.title, "슬랙 연결을 끊을까요?");
  assert.ok(r.ask.lines.some((l) => /자료함에 남습니다/.test(l)) && r.ask.lines.some((l) => /리브와 나누는 대화는 그대로/.test(l)), JSON.stringify(r.ask));
  assert.deepEqual(r.tools, [{ app: "slack", enabled: true }], "★ 꺼 둔 «직접 사용» 이 남는다 — 다시 연결해도 AI 가 슬랙을 못 쓴다");
  assert.deepEqual(r.cuts, [{ scope: "team" }]); assert.equal(r.closed, true); assert.ok(!/연결됨/.test(JSON.stringify(r.tile)), JSON.stringify(r.tile));
});
t("K8 ★ 슬랙 — 관리할 수 없는 사람에게는 단추 대신 누가 끊을 수 있는지 말한다", () => {
  const r = got("k8");
  assert.deepEqual({ link: r.link, note: r.note, cuts: r.cuts }, { link: null, note: "워크스페이스의 슬랙 수집이 켜져 있습니다. 워크스페이스 관리자가 끊을 수 있습니다.", cuts: [] });
});
t("K9 ★ 슬랙 — 다른 구성원이 연결해 두었으면 내 것만 끊고, 팀 수집이 남는다고 확인 창과 결과에서 말한다", () => {
  const r = got("k9");
  assert.ok(/다른 구성원 2명/.test(r.detail ?? "") && !/자료 가져오기도 함께 멈추고/.test(r.detail ?? ""), `★ 상세의 말이 범위와 다르다 — ${r.detail}`);
  assert.equal(r.ask.title, "내 슬랙 연결을 끊을까요?"); assert.ok(r.ask.lines.some((l) => /다른 구성원 2명/.test(l) && /계속됩니다/.test(l)), JSON.stringify(r.ask));
  assert.deepEqual(r.cuts, [{ scope: "mine" }]); assert.equal(r.disconnects, 0); assert.ok(/계속됩니다/.test(JSON.stringify(r.toast)), JSON.stringify(r.toast));
});
t("K10 슬랙 — 이 문이 없는 옛 서버에서는 종전 해제로 간다", () => {
  const r = got("k10");
  assert.deepEqual({ link: r.link, title: r.ask.title, disconnects: r.disconnects, cuts: r.cuts }, { link: "연결 끊기", title: "Slack 연결을 해제할까요?", disconnects: 1, cuts: [] });
});
t("L2 ★ AI 계정 화면 — 로그인된 계정 칸에만 [로그아웃] · 확인 창이 멈추는 것과 남는 것을 말한다 · [취소] 는 보내지 않는다", () => {
  const r = got("l2");
  assert.equal(r.title, "AI 계정");
  assert.deepEqual(r.before, [["Claude", ["다시 로그인", "로그아웃"]], ["ChatGPT", ["로그인"]]], "★ 로그인된 칸에 [로그아웃] 이 없거나, 로그인돼 있지 않은 칸에 섰다");
  assert.deepEqual(r.ask, {
    title: "Claude Code 에서 로그아웃할까요?",
    msg: "이 계정으로 새 AI 세션을 열 수 없고, 이 로그인으로 하던 자료 가져오기 · 자료 정리가 멈춥니다.",
    note: "내 로그인 정보만 지웁니다. 다시 로그인하면 계속 쓸 수 있습니다.",
    btns: ["취소", "로그아웃"],
  });
  assert.deepEqual(r.stay, { logouts: 0, still: true }, "[취소] 인데 로그아웃을 보냈다");
  assert.equal(r.nativeConfirms, 0, "브라우저 기본 확인 창을 썼다 — 화면의 확인 창(무엇이 멈추는지 말하는 창)을 거쳐야 한다");
});
t("L3 ★ 확인 → 로그아웃 문으로 보내고 칸을 다시 그린다(그 칸의 [로그아웃] 이 사라진다) · 이 화면의 AI 줄도 다시 읽는다", () => {
  const r = got("l2");
  assert.deepEqual(r.logouts, [{ harness: "claude" }]);
  assert.deepEqual(r.after, [["Claude", ["로그인"]], ["ChatGPT", ["로그인"]]], "★ 로그아웃했는데 칸이 그대로다(다시 그리지 않았다)");
  assert.ok(r.aiReads >= 2, `표와 이 화면의 AI 줄을 다시 읽어야 한다 — 다시 읽은 횟수 ${r.aiReads}`);
  assert.match(r.toast, /Claude Code에서 로그아웃했습니다/);
});
const q0 = (x) => String(x ?? "");
//  원준 2026-12-11 — [폴더 고르기] 는 «파일이냐 폴더냐» 로 읽힌다. 한 번 올리기는 [폴더째 올리기], 계속 가져오기는 따로 선 «자동으로 가져올 폴더» 줄의 [폴더 경로 정하기].
//  줄이 이미 무엇을 하는지 말했으니 고른 뒤 다시 묻지 않는다.
//  원준 2026-12-11 «가져오기 탭 로딩이 미친듯이 오래» — 처음 설정 진행(GET /me/welcome 실측 3초)과 자료 정리 자리(/me/headless 1초)를 기다리지 않고 칸을 그린다.
t("L1 ★ 느린 진행 · 자료 정리 자리를 기다리지 않고 칸부터 그린다", () => { const r = got("l1"); assert.equal(r.shown, true, JSON.stringify(r)); assert.ok(r.tiles > 0, JSON.stringify(r)); });
//  (#6559) 원준 2026-12-18 «가져오기 화면의 로딩 중 화면이 옛날 화면이라 지금이랑 폭이 안맞아서 화면이 눈에서 티틱거려» — 종전 뼈대는 폭 820 가운데 상자 셋이었고,
//   손볼 것 줄의 빈 여백(18)이 뼈대를 밀어 내렸다. 뼈대는 다 불러온 칸의 틀을 그대로 쓰고, 칸 이름(.cnh-gal · .cnh-panel)은 다 불러온 칸만 갖는다.
t("SK1 ★ 불러오는 동안의 뼈대가 다 불러온 칸과 같은 틀 · 같은 자리에 선다(AI 칸 | 파일 칸 · 쓰던 앱 줄 수) — 끝나는 순간 칸이 옮겨 가지 않는다", () => {
  const r = got("sk1");
  assert.equal(r.sk.shown, true, JSON.stringify(r)); assert.equal(r.real.shown, false, JSON.stringify(r));
  assert.ok(r.sk.frame && r.real.frame && r.sk.ai && r.sk.files, JSON.stringify(r));
  assert.deepEqual([r.sk.frame, r.sk.ai, r.sk.files, r.sk.tiles], [r.real.frame, r.real.ai, r.real.files, r.real.tiles], JSON.stringify(r));
  assert.deepEqual([r.galFirst, r.panelFirst], ["apps", "ai"], "칸 이름은 다 불러온 칸만 갖는다(찾는 쪽이 뼈대를 잡지 않는다)");
});
t("A1 ★ 자동으로 가져올 폴더 — 따로 선 줄 · 경로 정하기 · 묻지 않고 올리기 · 그만", () => {
  const r = got("a1");
  assert.equal(r.a.rows.length, 1); assert.match(r.a.rows[0], /회사 · ~\/문서\/회사.*자동으로 가져와요/); assert.match(q0(r.a.stop), /회사 그만 가져오기/); assert.equal(r.a.webHint, false);
  assert.match(r.a.sync, /^폴더 동기화 · 켜짐 회사 폴더를 계속 가져와요 관리$/); assert.equal(r.a.dir, "폴더째 올리기");
  //  원준 2026-12-11 «자동으로 가져올 폴더는 파일 안에» · 나란히 둔 AI | 파일은 한쪽이 길면 다른 쪽이 비었다 — AI 위 · 파일 아래로 쌓고, 파일 칸 안에서 올리기 | 자동 폴더를 같은 높이로 나란히.
  assert.deepEqual(r.a.lay, { inFiles: true, duo: true, below: true }, "AI · 파일이 같은 높이로 나란히 · 자동 폴더는 파일 칸 안 올리기 아래(원준 2026-12-11 «다시 2열로»)");
  assert.equal(r.b.modal, false, "경로를 고른 뒤 다시 묻는 창이 떴다");
  assert.ok(r.c.calls.includes("pick") && r.c.calls.includes("scan:/Users/me/새 폴더") && r.c.calls.includes("read:하위/표.xlsx"), r.c.calls.join(","));
  assert.equal(r.c.puts.length, 2, r.c.puts.join("\n")); assert.ok(r.c.puts.some((p) => p.includes(encodeURIComponent("새 폴더")) || p.includes("새 폴더")), r.c.puts.join("\n"));
  assert.equal(r.c.rows, 2); assert.match(r.c.ws, /^[A-Za-z0-9._:-]{1,80}$/);
  assert.equal(r.d.rows, 1); assert.equal(r.d.calls.length, 1);
});
t("U1 ★ 올린 파일 창 — 서버의 uploads/ · 폴더는 들어가 보고 · 골라 지우면 묻고 · 휴지통 안내 · 고른 수가 준다 · Esc 로 닫힌다", () => {
  const r = got("u1");
  assert.deepEqual(r.a, { see: "올린 파일 보기", seen: true, rows: ["사진", "a.pdf", "b.xlsx"], dirMeta: "파일 3개", delOff: true });
  assert.deepEqual(r.inDir, { rows: ["사진/z", "사진/x.jpg", "사진/y.jpg"], crumb: "올린 파일 사진" });
  assert.equal(r.delT, "2개 지우기"); assert.equal(r.ask.t, "2개를 지울까요?");
  assert.deepEqual(r.ask.lines, ["폴더는 안에 든 파일까지 함께 지워져요.", "자료로 만든 파일은 휴지통에서 되살릴 수 있어요. 영상 · 압축처럼 자료가 아닌 파일은 되살릴 수 없어요."]);
  assert.deepEqual(r.b.del, ["uploads/사진", "uploads/b.xlsx"]); assert.deepEqual(r.b.rows, ["a.pdf"]);
  assert.equal(r.b.uploaded, 13, "17개에서 지운 4개(폴더 안 3 + 1)를 뺀다"); assert.equal(r.b.closed, true);
});
//  (#5999 · 2026-12-14 상민 «연결 완료되면 바로 닫으면 안 됨? 리소스 아깝게») — 차례가 끝나면 화면이 도우미를 닫는다.
t("H1 ★ 차례가 다 끝나고 조용하면 닫기 문을 한 번 부른다 · 닫힌 뒤엔 다시 부르지 않는다 · 그 세션의 대화 · 브라우저를 걷는다", () => {
  const r = got("h1");
  assert.deepEqual(r.before, { calls: 0, term: true }, "차례가 도는 중인데 닫기를 불렀다");
  assert.deepEqual(r.first, [{ session_id: "box-1" }], "★ 차례가 끝났는데 닫기 문을 부르지 않았다(또는 이번 차례의 세션 id 가 아니다)");
  assert.deepEqual(r.after, { s: 1, b: 1, term: false, end: "다 가져왔어요", sheet: true, toast: "슬랙 연결을 마쳤어요." }, "닫힌 뒤 그 세션의 대화 · 브라우저를 걷지 않았거나, 끝 칸이 바뀌었다");
  assert.equal(r.later.calls, 1, "★ 닫힌 세션에 닫기를 두 번 불렀다");
  assert.deepEqual([r.later.sheet, r.later.end, r.later.session, r.later.browser, r.later.term], [true, true, 1, 1, false], "★ 닫은 세션의 대화 · 브라우저를 다시 세웠다");
});
t("H2 ★ 부르지 않는 때 — 남은 앱 · 도우미가 일하는 중 · 로그인 넘김 · 물음 · 대화를 펴 둠 / 풀리면 그때 한 번", () => {
  const r = got("h2");
  assert.deepEqual(r.left, { calls: 0, name: "노션", later: 0, done: 1 }, "★ 차례에 남은 앱이 있는데 도우미를 닫으려 했다");
  assert.deepEqual(r.busy, { calls: 0, end: true, later: 0, idle: 1 }, "★ 도우미가 일하는 중인데 닫기를 불렀다(또는 쉰 뒤에도 안 불렀다)");
  assert.deepEqual(r.hand, { calls: 0, end: true, later: 0, back: 1 }, "★ 로그인 넘김을 기다리는 중인데 닫기를 불렀다(또는 돌려받은 뒤에도 안 불렀다)");
  assert.deepEqual(r.ask, { dock: true, calls: 0, later: 0, answered: 1 }, "★ 물음이 걸려 있는데 닫기를 불렀다(또는 답이 난 뒤에도 안 불렀다)");
  assert.deepEqual(r.talk, { open: true, calls: 0, later: 0, shut: 1 }, "사람이 도우미와 대화 중인데 닫기를 불렀다(또는 대화를 닫은 뒤에도 안 불렀다)");
});
t("H3 서버가 «아직 일하는 중» 이면 잠깐 뒤 다시 부르고, 닫히면 멈춘다 · 닫히기 전엔 대화 · 브라우저를 걷지 않는다", () => {
  const r = got("h3");
  assert.deepEqual(r.a, { calls: 1, s: 0, term: true }, "안 닫혔는데 화면을 걷었다");
  assert.deepEqual(r.b, { calls: 2, s: 0 });
  assert.deepEqual(r.c, { calls: 3, s: 1, term: false }, "닫혔는데 화면을 안 걷었다");
  assert.deepEqual(r.d, { calls: 3, toast: "" }, "닫힌 뒤에도 다시 불렀다(또는 오류 알림이 떴다)");
});
t("H4 서버가 거절 · 다시 불러도 같다 → 한 번으로 끝 / 서버 고장은 다시 부른다 · 횟수 상한에서 멈춘다", () => {
  const r = got("h4");
  assert.deepEqual([r.denied.first, r.denied.later, r.denied.s], [1, 1, 0], "거절당한 닫기를 되풀이한다");
  assert.deepEqual([r.same.first, r.same.later], [1, 1], "다시 불러도 같은 답인데 되풀이한다");
  assert.ok(r.broken.later >= 2, `서버 고장인데 다시 부르지 않았다(${r.broken.later})`);
  assert.equal(r.tries, 15);
  assert.equal(r.cap.later, r.tries, "★ 횟수 상한을 넘겨 불렀다(또는 못 채웠다)");
  //  닫기가 안 돼도 사람 화면은 그대로다 — 끝 칸은 서 있고, 오류 알림은 없다(연결됨 알림은 그새 사라졌다)
  for (const x of [r.denied, r.same, r.broken, r.cap]) assert.deepEqual([x.end, x.toast, x.s], [true, "", 0]);
});
t("H5 ★ 닫은 뒤 새 차례 — 닫은 세션 id 를 그대로 주고, 서버가 준 새 세션으로 다시 선다 · 그 차례가 끝나면 새 세션을 닫는다", () => {
  const r = got("h5");
  assert.deepEqual(r.closed, { calls: [{ session_id: "box-1" }], term: false });
  assert.deepEqual(r.next.sids, [null, "box-1"], "새 차례가 닫은 세션 id 를 주지 않았다(서버가 갈음을 알릴 수 없다)");
  assert.deepEqual({ term: r.next.term, browser: r.next.browser, sheet: r.next.sheet, name: r.next.name, calls: r.next.calls }, { term: "box-2", browser: "box-2", sheet: true, name: "노션", calls: 1 }, "★ 새 세션의 대화 · 브라우저가 서지 않았다(닫은 세션 표시에 갇혔다)");
  assert.deepEqual(r.done, { calls: [{ session_id: "box-1" }, { session_id: "box-2" }], term: false }, "새 차례가 끝났는데 새 세션을 닫지 않았다");
});
t("H6 ★ 알리미 — 닫힌 뒤 대화 기록을 못 읽어도 마지막 말이 그대로다(빈 칸 · 오류 아님) · 화면이 닫은 뒤엔 말 읽기를 멈추고 쥐던 말을 지우지 않는다", () => {
  const r = got("h6");
  assert.deepEqual(r.shown, { note: true, text: "노션 워크스페이스에 로그인해 주세요." });
  assert.ok(r.gone.reads >= 2, `닫힌 뒤 다시 읽어 보지 않았다(${r.gone.reads}) — 이 행이 «못 읽는 판» 을 재지 못한다`);
  assert.deepEqual({ note: r.gone.note, text: r.gone.text, toast: r.gone.toast, sheet: r.gone.sheet }, { note: true, text: "노션 워크스페이스에 로그인해 주세요.", toast: "", sheet: true }, "★ 대화 기록을 못 읽자 알리미가 비거나 오류로 바뀌었다");
  assert.equal(r.closed.calls, 1);
  assert.equal(r.closed.before, "슬랙 연결을 마쳤어요.");
  assert.equal(r.closed.text, "슬랙 연결을 마쳤어요.", "★ 화면이 도우미를 닫으면서 쥐고 있던 마지막 말을 지웠다");
  assert.equal(r.closed.reads, 0, "닫은 세션의 대화 기록을 계속 읽는다");
  assert.deepEqual([r.closed.end, r.closed.toast], [true, ""], "끝 칸이 사라졌거나 오류 알림이 떴다");
});
//  ── (#5999 · 2026-12-15) 연결 도우미의 창이 뜨고 · 닫히고 · 다시 이어지는 때 ──
const JIRA = "라이블리 liv-connect 스킬로 지라 연결해 줘." + HOW, ANYAPP = "라이블리 liv-connect 스킬로 외부 앱 연결 도와줘." + HOW;
const RESUME = " 앞서 하던 연결을 이어서 하는 거야. 내가 하던 로그인은 이미 마쳤을 수 있으니, 지금 연결 상태부터 확인하고 남은 것만 진행해 줘.";
const STOOD = (sid) => ({ sheet: true, rest: false, go: false, x: false, term: sid, web: true });
const RESTING = { sheet: true, rest: true, go: true, x: true, term: null, web: true };
const NOWIN = { sheet: false, rest: false, go: false, x: false, term: null, web: false };
const pick = (o) => ({ sheet: o.sheet, rest: o.rest, go: o.go, x: o.x, term: o.term, web: o.web });
t("도우미가 둘인 경우 이전 화면을 다시 그릴 때도 알림을 보낸 도우미부터 연다", () => {
  const r = got("helperNoticeFirst");
  assert.deepEqual([pick(r), r.browser, r.starts], [STOOD("box-2"), ["box-2"], 0]);
});

t("알림을 누르면 해당 도우미의 접힌 창을 펼친다. 돌아오거나 닫은 뒤에도 원래 브라우저를 쓰고 새 지시를 보내지 않는다", () => {
  const r = got("helperNotice");
  assert.ok(r.sid);
  for (const s of [r.stale, r.collapsed, r.back]) assert.deepEqual([s.sheet, s.qbar], [false, true]);
  for (const s of [r.same, r.returned]) assert.deepEqual(s, { sheet: true, qbar: false, browser: r.sid, starts: 1 });
  assert.deepEqual([pick(r.reopened), r.reopened.starts], [STOOD("box-9"), 0]);
});

t("RA1 ★ 살아 있는 도우미가 일하는 중(이 화면이 시작하지 않았다) → 그 세션의 연결 창이 선다 · 맡기기 0 · 차례 칸 없음", () => {
  const r = got("ra1");
  assert.equal(r.asked, true, "시험 전제 — 화면이 셸에 도우미를 물어야 한다");
  assert.deepEqual(pick(r), STOOD("box-9"), "★ 살아서 일하는 도우미가 있는데 가져오기에 창이 서지 않는다(사람이 볼 자리가 없다 — 윤상민 2026-12-15)");
  assert.deepEqual({ starts: r.starts, session: r.session, browser: r.browser, steps: r.steps, qbar: r.qbar }, { starts: 0, session: ["box-9"], browser: ["box-9"], steps: 0, qbar: false },
    "★ 창을 세우면서 말을 보냈거나(도우미를 새로 시작 · 같은 일을 또 시킴) 그 세션이 아닌 것을 세웠다");
});
t("RA2 ★ 쉬는 중이지만 넘김 상태 → 선다 · 화면이 열려 있는 동안 넘김이 뜨면 곧 선다", () => {
  const r = got("ra2");
  assert.deepEqual([pick(r.atOpen), r.atOpen.starts], [STOOD("box-9"), 0], "★ 사람이 [완료] 를 눌러야 하는 도우미가 있는데 창이 서지 않는다");
  assert.deepEqual(pick(r.before), NOWIN, "쉬는 중이고 넘김도 없는데 창을 세웠다");
  assert.equal(r.after.watchers, 1, "시험 전제 — 화면이 셸의 알림을 들어야 한다");
  assert.deepEqual([pick(r.after), r.after.starts], [STOOD("box-8"), 0], "★ 넘김이 떴는데(셸이 알렸다) 창이 곧 서지 않는다");
});
t("RA3 세우지 않는다 — 도우미 없음 · 쉬는 중 · 모름 · 화면이 닫은 세션 · 처음 설정 · 이미 창이 열림 · 차례가 살아 있음 · 옛 셸 · 웹 / 맡기기 0", () => {
  const r = got("ra3");
  for (const k of ["none", "idle", "unknown", "onboarding"]) assert.deepEqual({ sheet: r[k].sheet, starts: r[k].starts, session: r[k].session }, { sheet: false, starts: 0, session: 0 }, `★ ${k} — 창을 세웠거나 도우미를 새로 시작했다(가져오기를 여는 것만으로 띄우지 않는다)`);
  for (const k of ["none", "idle", "unknown"]) assert.equal(r[k].asked, true, `시험 전제(${k}) — 화면이 도우미를 물었어야 이 행이 무엇을 잰다`);
  assert.deepEqual(r.closed, { calls: 1, sheet: false, session: 1 }, "★ 화면이 닫은 세션의 창을 다시 세웠다");
  assert.deepEqual([pick(r.other), r.other.starts], [STOOD("box-7"), 1], "(대조) 같은 장면에서 다른 도우미가 일하면 서야 한다 — 위 행이 살핌이 죽어서 통과한 것이 아니다");
  assert.deepEqual([r.openNow.term, r.openNow.session], ["box-1", ["box-1"]], "★ 이미 열려 있는 연결 창을 다른 도우미의 것으로 바꿨다");
  assert.deepEqual(r.planLive, { sheet: false, qbar: true, session: ["box-1"] }, "★ 차례가 살아 있는데(접힌 띠) 다른 도우미의 창을 세웠다");
  assert.deepEqual(r.oldShell, { sheet: false, session: 0, starts: 0 }, "다리에 새 함수가 없는데 창을 세웠다");
  assert.equal(r.web.sheet, false);
});
t("RA4 ★ 사람이 닫은 뒤 — 열려 있는 동안 같은 사정으로 다시 서지 않는다 · 새로 세웠을 때 넘김이면 선다 · 일하는 중뿐이면 서지 않는다 · 새 넘김이면 선다", () => {
  const r = got("ra4");
  assert.deepEqual(pick(r.first), STOOD("box-9"), "시험 전제 — 처음에 창이 서야 한다");
  assert.deepEqual([pick(r.shut), r.shut.sessions], [NOWIN, 1], "★ 사람이 닫은 창이 같은 넘김 · 일하는 중으로 다시 섰다(닫을 수 없는 창)");
  assert.equal(r.shut.calls, 0, "★ 일하는 도우미를 닫아 달라고 불렀다");
  assert.deepEqual([pick(r.fresh), r.fresh.starts], [STOOD("box-9"), 0], "★ 화면을 새로 세웠는데 넘김 상태인 도우미의 창이 서지 않는다(사람이 눌러야 할 것이 있다)");
  assert.deepEqual(pick(r.busyOnly), NOWIN, "★ 닫은 창이 — 넘김도 없이 일하는 중뿐인데 — 새로 세운 화면에 다시 섰다");
  assert.deepEqual([pick(r.newHand), r.newHand.starts, r.newHand.calls], [STOOD("box-9"), 0, 0], "★ 닫은 뒤 새로 뜬 넘김인데 창이 서지 않는다(일하던 도우미가 사람을 필요로 한다)");
});
t("RB1 ★ 차례 없는 연결 — 쉬는 채로 30초 직전엔 닫기를 부르지 않는다 · 직후에 한 번 부른다(경계)", () => {
  const r = got("rb1");
  assert.deepEqual([pick(r.open), r.open.calls, r.open.starts], [STOOD("box-1"), 0, [JIRA]], "시험 전제 — 차례 없는 연결의 창이 서야 한다");
  //  «잠깐» 은 30초다 — [완료] 뒤 화면이 도우미를 깨우는 틈(8초)과 턴 사이의 쉼보다 길고, 서버 정비의 10분보다 훨씬 짧다(아래 직전 · 직후는 이 값에 맞춰 잰다).
  assert.equal(r.open.qt, 30_000, "★ 차례 없는 연결의 «잠깐» 이 30초가 아니다");
  assert.equal(r.before, 0, "★ 30초가 되기 전에 닫아 달라고 불렀다(턴 사이의 짧은 쉼에 닫는다)");
  assert.deepEqual(r.after, [{ session_id: "box-1" }], "★ 쉬는 채로 30초가 지났는데 닫아 달라고 부르지 않았다(서버 정비의 10분을 기다린다) — 또는 이번 세션 id 가 아니다");
  assert.equal(r.later, 1, "닫힌 뒤에도 다시 불렀다");
});
t("RB2 ★ [완료] 직후의 깨우는 틈 · 걷힌 뒤 30초 전 · 일하는 중 · 물음 · 모름 — 닫기를 부르지 않는다 / 쉬기 시작한 때 · 넘김이 걷힌 때부터 30초", () => {
  const r = got("rb2");
  assert.equal(r.during, 0, "★ 사람이 로그인하는 중(넘김)인데 닫아 달라고 불렀다");
  assert.equal(r.wakeGap, 0, "★ [완료] 를 누른 직후(화면이 도우미를 깨우는 틈)에 닫아 달라고 불렀다 — 넘김 전의 조용함을 이어 셌다");
  assert.equal(r.working, 0, "★ 도우미가 일하는 중인데 닫아 달라고 불렀다");
  assert.equal(r.idleEarly, 0, "★ 방금 쉬기 시작했는데 닫아 달라고 불렀다(쉬기 시작한 때부터 다시 재야 한다)");
  assert.equal(r.idleLate, 1, "쉬기 시작한 지 30초가 지났는데 부르지 않았다");
  assert.deepEqual([r.gapEarly, r.gapLate], [0, 1], "★ 넘김이 걷힌 때부터 30초를 재지 않는다(그 전에 불렀거나 · 지나도 안 불렀다)");
  assert.deepEqual(r.asking, { dock: true, calls: 0 }, "★ 물음이 걸려 있는데 닫아 달라고 불렀다");
  assert.equal(r.unknown, 0, "도우미가 쉬는지 모르는데 닫아 달라고 불렀다");
});
t("RB3 서버가 «아직 일하는 중» 이면 잠깐 뒤 다시 부르고 닫히면 멈춘다 · 닫히기 전엔 대화를 걷지 않는다", () => {
  const r = got("rb3");
  assert.deepEqual([r.a.calls, pick(r.a)], [1, STOOD("box-1")], "안 닫혔는데 대화를 걷었다");
  assert.deepEqual([r.b.calls, pick(r.b)], [2, RESTING], "서버가 다시 부르라 했는데 부르지 않았다(또는 닫힌 뒤 쉬는 중이 아니다)");
  assert.equal(r.c, 2, "닫힌 뒤에도 다시 불렀다");
});
t("RB4 ★ 사람이 창을 닫았다 — 쉬는 중이면 바로 닫아 달라고 부른다 / 일하는 중 · 넘김 중 · 방금 [완료] 면 부르지 않는다", () => {
  const r = got("rb4");
  assert.deepEqual(r.idle, { calls: [{ session_id: "box-1" }], sheet: false }, "★ 쉬는 도우미의 창을 닫았는데 바로 닫아 달라고 부르지 않았다(10분 정비를 기다린다)");
  assert.deepEqual(r.busy, { calls: 0, sheet: false }, "★ 일하는 도우미를 닫아 달라고 불렀다(창을 닫아도 도우미는 계속 일해야 한다)");
  assert.deepEqual([pick(r.again), r.again.starts], [STOOD("box-1"), 1],
    "★ 일하는 중에 닫은 창 — 도우미가 사람을 필요로 하는데(새 넘김) 다시 서지 않는다(또는 말을 다시 보냈다)");
  assert.deepEqual([r.again.resumed, r.again.sids, r.again.termAfter], [[JIRA, JIRA + RESUME], [null, "box-1"], "box-2"], "창만 닫았던 연결인데 다시 선 뒤의 이어 하기가 처음 맡긴 말을 잊었다");
  assert.equal(r.hand, 0, "★ 사람이 로그인하는 중(넘김)인 도우미를 닫아 달라고 불렀다");
  assert.equal(r.justDone, 0, "★ 방금 [완료] 를 눌렀는데(깨우는 틈) 닫아 달라고 불렀다");
  assert.deepEqual(r.scrim, { calls: [{ session_id: "box-1" }], sheet: false }, "바깥을 눌러 닫은 것이 닫기 단추와 다르다");
});
t("RB5 차례 있는 연결 — 차례가 도는 중에는 도우미가 쉬어도 30초 규칙으로 닫지 않는다(종전: 차례가 다 끝나야 닫는다 — H1~H5)", () => {
  const r = got("rb5");
  assert.deepEqual([r.calls, r.sheet, r.rest, r.name], [0, true, false, "슬랙"], "★ 차례가 도는 중인 도우미를 닫아 달라고 불렀다");
  assert.deepEqual(pick(r.adopted.stood), STOOD("box-9"), "시험 전제 — 이어받은 도우미의 창이 서야 한다");
  assert.deepEqual([r.adopted.quiet.calls, pick(r.adopted.quiet)], [0, STOOD("box-9")], "★ 이 화면이 맡기지 않은 도우미를 30초 규칙으로 닫아 달라고 불렀다(남의 차례를 끊을 수 있다)");
  assert.deepEqual([r.adopted.shut, r.adopted.sheet], [0, false], "★ 이어받은 도우미의 창을 닫았더니 그 도우미를 닫아 달라고 불렀다");
});
t("RC1 ★ 화면이 닫은 뒤 — 창은 그대로 · 쉬는 중([이어서 하기] · 닫기) · 대화는 걷힌다 · 브라우저는 치우지 않는다 · 마지막 말 · 오류 알림 없음", () => {
  const r = got("rc1");
  assert.deepEqual(r.calls, [{ session_id: "box-1" }], "시험 전제 — 화면이 닫아 달라고 불러야 한다");
  assert.deepEqual(pick(r), RESTING, "★ 도우미가 닫힌 뒤 창이 쉬는 중을 보이지 않는다(빈 화면 · 끊긴 대화 · 사라진 창)");
  assert.deepEqual([r.s, r.b], [1, 0], "★ 닫힌 도우미의 대화를 안 걷었거나, 사람이 로그인하던 브라우저를 치웠다");
  assert.equal(r.note, "지라 계정에 로그인해 주세요.", "★ 도우미가 마지막으로 한 말이 보이지 않는다");
  assert.deepEqual([r.what, r.trouble, r.toast], [true, false, ""], "하던 일이 안 보이거나 · 닫힌 도우미에게 묻는 단추가 남았거나 · 오류 알림이 떴다");
  assert.ok(!/세션|프로세스|[«»]/.test(r.text), `쉬는 중 화면에 어려운 말이 있다: ${r.text.slice(0, 200)}`);
});
t("RC2 ★ 서버가 닫은 뒤(세션 목록이 «멈춤») — 쉬는 중 · 브라우저 그대로 / 방금 맡긴 세션의 «멈춤» 은 믿지 않는다 · 한참 지나면 믿는다", () => {
  const r = got("rc2");
  assert.deepEqual(pick(r.early), STOOD("box-1"), "★ 방금 맡긴 세션을 멈춘 것으로 봤다(목록에 떠 있다고 오르기 전이다)");
  assert.deepEqual(pick(r.stopped), RESTING, "★ 서버가 닫은 도우미인데 창이 쉬는 중으로 바뀌지 않는다(끊긴 대화가 남는다)");
  assert.deepEqual([r.stopped.s, r.stopped.b, r.stopped.calls, r.stopped.toast], [1, 0, 0, ""], "★ 사람이 로그인하던 브라우저를 치웠다(또는 닫기를 불렀다 · 오류 알림)");
  assert.deepEqual([pick(r.late), r.late.b], [RESTING, 0], "맡긴 지 한참인데도 «멈춤» 을 믿지 않는다");
});
t("RC10 ★ 세션 행이 목록에서 사라졌다 — 잠깐이면 그대로 · 1분 이어지면 쉬는 중 · 브라우저 그대로 / 그사이 돌아오면 다시 센다", () => {
  const r = got("rc10");
  assert.deepEqual([pick(r.brief), pick(r.again)], [STOOD("box-1"), STOOD("box-1")], "★ 목록이 잠깐 비었을 뿐인데 창을 쉬는 중으로 바꿨다(또는 돌아온 뒤에도 이어서 셌다)");
  assert.deepEqual([pick(r.gone), r.b, r.calls, r.toast], [RESTING, 0, 0, ""], "★ 행이 사라진 지 1분이 넘었는데 끊긴 대화가 선 채 누를 것이 없다");
});
t("RC12 ★ 가져오기를 열기 전에 닫힌 도우미가 남긴 로그인 — 쉬는 중으로 선다 · [완료] 로 그 연결을 이어 간다 · 그만두면 다시 안 선다", () => {
  const r = got("rc12");
  assert.deepEqual([pick(r.atOpen), r.atOpen.starts, r.atOpen.session, r.atOpen.calls], [RESTING, 0, 0, 0], "★ 로그인 화면은 남아 있는데 창도 [이어서 하기] 도 없다(또는 저절로 다시 시작했다)");
  assert.deepEqual([r.took, pick(r.done), r.done.sids], [[true], STOOD("box-10"), ["box-9"]], "★ [완료] 를 눌러도 이어 가지 않는다");
  assert.equal(r.done.starts.length, 1); assert.ok(r.done.starts[0].startsWith(r.PROMPT + RESUME), `★ 무슨 연결이었는지 잃었다: ${r.done.starts[0]}`);
  assert.deepEqual([r.quit.sheet, r.quit.go, r.quit.x, r.quit.starts], [false, false, false, 0], "★ 그만둔 창이 3초마다 다시 선다");   // 감춘 창 안에 남은 요소는 보지 않는다(RC6 과 같다)
  assert.ok(r.blind.length === 1 && r.blind[0].includes("외부 앱 연결 도와줘"), "맡긴 말을 모를 때의 말이 없다");
});
t("RC11 ★ 이어 하기의 말에 앞 도우미의 마지막 말이 실린다 · 차례 없는 연결의 머리말은 «멈춤» 이 아니다", () => {
  const r = got("rc11");
  assert.equal(r.starts.length, 2, "시험 전제 — 한 번 이어 가야 한다");
  assert.ok(r.starts[1].startsWith(JIRA + RESUME) && r.starts[1].endsWith("«어느 메일함을 붙일까요?»"), `★ 앞 도우미가 묻고 닫혔는데 새 도우미가 그 물음을 모른다: ${r.starts[1]}`);
  assert.equal(r.head, "여기까지 했어요", "다 하고 쉬는 것일 수도 있는데 멈췄다고 말한다");
});
t("RC3 ★ [이어서 하기] → 맡기기 한 번 · 말 = 처음 맡긴 말 + 이어 하기 한 줄 · 세션 id = 닫힌 세션 · 새 세션으로 다시 선다 · 겹쳐 눌러도 한 번", () => {
  const r = got("rc3");
  assert.deepEqual([pick(r.before), r.before.starts], [RESTING, 1], "시험 전제 — 쉬는 중이어야 한다");
  assert.deepEqual(r.going, { disabled: true, starts: 2 }, "★ 겹쳐 눌렀더니 두 번 맡겼다(또는 누르는 동안 단추가 살아 있다)");
  assert.deepEqual(r.starts, [JIRA, JIRA + RESUME], "★ 다시 맡긴 말이 처음 말 + 이어 하기 한 줄이 아니다(또는 한 번이 아니다)");
  assert.deepEqual(r.sids, [null, "box-1"], "★ 닫힌 세션 id 를 주지 않았다(서버가 새 세션으로 갈음할 수 없다)");
  assert.deepEqual([pick(r.after), r.browser, r.session, r.toast], [STOOD("box-2"), ["box-1", "box-2"], ["box-1", "box-2"], ""], "★ 새 세션의 대화 · 브라우저로 다시 서지 않았다");
});
t("RC4 ★ [완료] 를 눌렀는데 전하지 못했다 → 화면이 받아 저절로 이어 간다 · 한 번만 · 늦은 알림도 받는다 · 다른 세션은 안 받는다 · [못 해요] 는 다시 맡기지 않는다", () => {
  const r = got("rc4");
  assert.deepEqual(r.took, [[true], [true]], "★ 화면이 받지 않았다 — «전하지 못했어요 · 다시 시작해 주세요» 알림만 뜨고 멈춘다(운영 2026-12-15)");
  assert.equal(r.mid, 2, "★ [완료] 가 겹쳐 왔더니 두 번 맡겼다(또는 한 번도 안 맡겼다)");
  assert.deepEqual([pick(r.done), r.done.starts, r.done.sids, r.done.toast], [STOOD("box-2"), [JIRA, JIRA + RESUME], [null, "box-1"], ""], "★ 사람이 단추를 한 번 더 누르지 않아도 이어 가야 한다");
  assert.deepEqual(r.late, { lateOld: [true], other: [false], starts: 2 }, "★ 이어 간 뒤 옛 세션의 늦은 알림에 또 맡겼거나(같은 일 두 번) · 다른 세션의 것을 받았다");
  assert.deepEqual([r.unaware.took, pick(r.unaware), r.unaware.starts, r.unaware.sids], [[true], STOOD("box-3"), 2, [null, "box-1"]], "멈춘 줄 모르던 도우미의 [완료] 를 이어 가지 못한다");
  assert.deepEqual([r.declined.took, pick(r.declined), r.declined.starts], [[true], RESTING, 1], "[못 해요] 에 도우미를 다시 불렀다(또는 받지 않았다)");
});
t("RC5 ★ 다시 열었을 때 쉬는 중 유지 — 마지막 말 · 브라우저가 다시 서고 대화는 서지 않는다 · 저절로 다시 시작하지 않는다 / 목록에서 사라졌어도 남는다", () => {
  const r = got("rc5");
  assert.deepEqual([pick(r.before), r.before.note], [RESTING, "구글 로그인 화면을 열어 두었어요."], "시험 전제");
  assert.deepEqual(pick(r.back), RESTING, "★ 가져오기를 다시 열었더니 끝나지 않은 연결이 사라졌다(막다른 화면)");
  assert.equal(r.back.note, "구글 로그인 화면을 열어 두었어요.", "다시 열었더니 도우미의 마지막 말이 사라졌다");
  assert.deepEqual([r.back.starts, r.back.session, r.back.browser, r.back.calls, r.back.toast], [1, 1, ["box-1", "box-1"], 1, ""], "★ 다시 열기만 했는데 도우미를 다시 시작했거나(낭비) · 닫힌 대화를 세웠거나 · 브라우저를 안 세웠다");
  assert.deepEqual([pick(r.vanished), r.vanished.starts, r.vanished.session], [RESTING, 1, 1], "★ 서버가 닫아 목록에서 사라진 도우미 — 끝나지 않은 연결을 걷어 버렸다");
});
t("RC6 그만두기 — 쉬는 창을 닫으면 그 연결의 기억을 지운다(다시 열어도 없다 · 늦은 [완료] 를 받지 않는다 · 닫기 문을 또 부르지 않는다)", () => {
  const r = got("rc6");
  assert.deepEqual([r.shut.sheet, r.shut.calls], [false, 0], "이미 닫힌 도우미를 또 닫아 달라고 불렀다(또는 창이 안 닫혔다)");
  assert.deepEqual([pick(r.back), r.back.starts], [NOWIN, 1], "★ 그만둔 연결이 다시 섰다");
  assert.deepEqual([r.took, r.starts], [[false], 1], "★ 그만둔 연결의 [완료] 를 받아 도우미를 다시 불렀다");
});
t("RC7 로그인한 AI 가 없다 → 종전 «AI 계정을 먼저» · 쉬는 중 그대로 / 맡기기 실패 → 까닭 한 줄 · 쉬는 중 · 다시 누르면 다시 맡긴다", () => {
  const r = got("rc7");
  assert.deepEqual([pick(r.noAi), r.noAi.starts, r.noAi.enabled], [RESTING, 2, true], "AI 가 없는데 쉬는 중이 깨졌다(또는 다시 누를 수 없다)");
  assert.equal(r.noAi.toast, r.noAi.want, "★ 로그인한 AI 가 없는데 종전의 AI 연결 안내가 없다");
  assert.deepEqual([pick(r.failed), r.failed.starts, r.failed.enabled], [RESTING, 3, true], "★ 맡기기가 실패했는데 쉬는 중으로 남지 않는다(다시 누를 수 없다)");
  assert.ok(r.failed.err && r.failed.err.length > 0, "★ 맡기기가 실패했는데 까닭을 알리지 않는다");
  assert.deepEqual([pick(r.again), r.again.starts, r.again.err], [STOOD("box-2"), 4, false], "다시 눌렀는데 이어 가지 못한다(또는 지난 실패의 까닭이 남았다)");
});
t("RC8 ★ 차례 있는 연결 — 차례 도중 도우미가 멈추면 쉬는 중(차례 목록 · 접힌 띠) · [이어서 하기] → 지금 칸의 말 + 한 줄 · 새 세션", () => {
  const r = got("rc8");
  assert.deepEqual([r.running.sheet, r.running.rest, r.running.term], [true, false, "box-1"], "시험 전제 — 차례가 돌고 있어야 한다");
  assert.deepEqual(pick(r.stopped), RESTING, "★ 차례 도중 도우미가 멈췄는데 «AI가 가져오는 중» 으로 남는다(영영 안 끝난다)");
  assert.deepEqual([r.stopped.b, r.stopped.name, r.stopped.plan.length, r.stopped.plan[1]], [0, "슬랙", 2, "app:notion:wait"], "브라우저를 치웠거나 차례 목록이 사라졌다");
  assert.equal(r.stopped.tile, r.stopped.want, "칸이 여전히 «가져오는 중» 이라 말한다");
  assert.deepEqual(r.mini, { sheet: false, qbar: true, rest: "true" }, "★ 접힌 띠가 쉬는 중을 말하지 않는다(또는 닫기가 차례를 걷었다)");
  assert.deepEqual(pick(r.reopened), RESTING);
  assert.deepEqual([r.starts, r.sids], [[SLACK, SLACK + RESUME], [null, "box-1"]], "★ 차례 있는 연결의 이어 하기가 지금 칸의 말 + 한 줄을 닫힌 세션 id 와 함께 맡기지 않는다");
  assert.deepEqual([pick(r.after), r.plan.length], [STOOD("box-2"), 2], "새 세션으로 다시 서지 않았다(또는 차례가 걷혔다)");
});
t("RC9 새로 들인 값이 비었을 때 — 기억한 말이 없으면 앱을 정하지 않은 말 + 한 줄 / 옛 셸(새 함수 없음)에서도 쉬는 중 · 이어 하기는 된다", () => {
  const r = got("rc9");
  assert.deepEqual([pick(r.adopted), r.adopted.what], [RESTING, false], "이어받은 도우미가 멈췄는데 쉬는 중이 아니다(또는 모르는 «하던 일» 을 지어냈다)");
  assert.deepEqual([pick(r.resumed), r.resumed.starts, r.resumed.sids], [STOOD("box-10"), [ANYAPP + RESUME], ["box-9"]], "★ 기억한 말이 없을 때 이어 하기가 빈 말 · undefined 를 맡긴다");
  assert.deepEqual([pick(r.old), r.old.calls], [RESTING, 1], "옛 셸에서 화면이 닫은 뒤 쉬는 중이 아니다");
  assert.deepEqual([pick(r.oldResumed), r.oldResumed.starts, r.oldResumed.sids], [STOOD("box-2"), 2, [null, "box-1"]]);
});
//  #6065 시안 — 웹의 파일 칸은 앱과 같다(폴더째 올리기는 된다). 자동으로 가져올 폴더 안내 줄은 두지 않는다 — 위의 파란 안내 띠가 앱으로 보낸다.
t("A2 웹 — 폴더째 올리기와 앱에서 폴더 정하기 줄이 보인다", () => assert.deepEqual(got("a2"), { hint: false, dir: true, sync: true }));

//  ── (#6237) 상민 2026-12-14 «AI 로그인은 PC 에 한 번 · 이미 로그인된 노드면 로그인 과정 없이 · 중앙을 고르면 안내 후 가져오기의 서버 로그인으로» ──
t("accountPanel shows collection and distillation status and restarts central login without logout", () => {
  const result = got("accountPanel");
  assert.match(result.usage, /지메일/);   // (#6539) 이 계정으로 모으는 구글 자료는 지메일이다(구글 줄이 세 줄로 나뉨)
  assert.match(result.usage, /별도 승인 완료/);
  assert.deepEqual(result.restarts, [true]);
  assert.equal(result.logouts, 0);
  assert.equal(result.drawer, false);
});
t("PC1 ★ 중앙 카드는 합쳐진 PC 로그인 상태를 상속하지 않는다", () => {
  const r = got("pc1");
  assert.ok(r.claude && !r.claude.on && r.claude.go, `Claude 줄: ${JSON.stringify(r.claude)}`);
  assert.equal(r.claude.sub, ""); // Fixed cards communicate the required action on the button.
  assert.equal(r.claude.more, false, "내 컴퓨터만 연결된 줄에 [중앙 컴퓨터에도 연결] 이 없다");
  assert.ok(r.codex && !r.codex.on && r.codex.go && !r.codex.more, `ChatGPT 줄(둘 다 없음)은 종전 그대로 [연결]: ${JSON.stringify(r.codex)}`);
  assert.equal(r.head, "", "AI 상태는 카드에 표시하고 머리글에는 반복하지 않는다");
  assert.deepEqual(r.starts, [], "아무것도 누르지 않았는데 로그인을 시작했다");
});
t("PC2 시키기에서 중앙 Claude 로그인으로 이동하면 작은 팝업만 한 번 열리고 완료 후 원래 탭으로 돌아간다", () => {
  const r = got("pc2");
  //  (#6324) 로그인 전에는 돌아가는 단추가 없다 — 돌아가 [시키기] 를 누르면 같은 안내로 다시 온다(원준 2026-12-18).
  assert.deepEqual(r.wait.banner, { state: "wait", head: "중앙 컴퓨터에서 Claude를 쓰려고 로그인해요", back: false, backPrimary: false });
  assert.deepEqual([r.wait.sheet, r.wait.panel, r.wait.code, r.wait.stray, r.wait.starts, r.wait.popup], [false, true, true, false, ["claude"], null]);
  assert.deepEqual(r.done.banner, { state: "done", head: "✓ 중앙 컴퓨터에 Claude 연결을 마쳤어요", back: false, backPrimary: false });
  assert.deepEqual([r.done.sheet, r.done.panel, r.done.stray, r.done.starts], [false, false, false, ["claude"]]);
  //  마치면 단추를 찾게 하지 않는다 — 창이 알리고 [확인] 이 쓰던 탭(#/p/7)으로 돌려보낸다.
  assert.deepEqual(r.done.popup, { title: "✓ 중앙 컴퓨터에 Claude 로그인을 마쳤습니다", msg: "원래 화면으로 돌아갑니다.", n: 1 });
  assert.deepEqual([r.routes, r.sheet], [["#/p/7"], false], "★ [확인] 이 쓰던 탭(#/p/7)으로 데려가지 않는다");
  assert.equal(r.again, null, "★ 같은 로그인에 창이 또 섰다");
});
t("PC2B 홈에서 열린 팝업을 닫고 다시 포커스해도 닫혀 있다 · 로그인 전이라 돌아가는 단추는 없다", () => {
  const r = got("pcHomeClose");
  assert.deepEqual(r.opened, [false, true, false, ["claude"]]);
  assert.deepEqual(r.closed, [false, false, false, ["claude"]]);
  assert.equal(r.popup, null, "로그인을 마치지 않았는데 «마쳤어요» 창이 섰다");
});
t("PC3 이미 중앙에 로그인 → 칸을 펴지 않고 곧바로 «다 됐어요»", () => {
  const r = got("pc3");
  assert.deepEqual([r.banner, r.end, r.back], [null, "다 됐어요", false]);
  assert.deepEqual(r.starts, [], "이미 된 로그인을 또 시작했다");
  //  (#6324) 이미 돼 있어도 같은 창 — [확인] 이 돌려보내고 흐름 창도 닫힌다.
  assert.deepEqual(r.popup, { title: "✓ 중앙 컴퓨터에 Claude 로그인을 마쳤습니다", msg: "홈 화면으로 돌아갑니다.", n: 1 });
  assert.deepEqual([r.routes, r.sheet, r.after], [["#/"], false, null]);
});
t("PC4 이 서버에 없는 AI 로 왔다 → 띠가 그 사실과 할 일을 말한다", () => {
  const r = got("pc4");
  //  (#6324) 여기서 할 수 있는 일이 없다 — 이때만 돌아가는 단추를 둔다(기본 단추가 아니다).
  assert.deepEqual(r.banner, { state: "stuck", head: "이 서버에서는 Grok을 쓸 수 없어요", back: true, backPrimary: false });
  assert.match(r.text, /홈 화면으로 돌아가 내 컴퓨터를 고르거나 다른 AI를 골라/);
  assert.match(r.text, /홈 화면으로 돌아가기$/);
  assert.equal(r.popup, null);
});
t("PC6 기기 로그인 안내는 현재 카드의 기기를 확인하고 원래 초안으로 복귀한다", () => {
  const r = got("pcRemote");
  assert.equal(r.wait.banner.state, "wait");
  assert.equal(r.wait.device, "mac");
  assert.equal(r.wait.focus, "로그인");
  assert.deepEqual(r.switched, { device: "@central", action: "해당 컴퓨터 보기" });
  assert.equal(r.restored, "mac");
  //  (#6324) 그 PC 에서 마쳤을 때 가져오기가 숨어 있으면 창은 기다린다(지금 보는 탭을 덮지 않는다) — 다시 보이면 선다.
  assert.deepEqual([r.hidden.banner.state, r.hidden.popup], ["done", null], "★ 숨은 가져오기가 지금 보는 화면 위에 창을 띄웠다");
  assert.deepEqual(r.done, { banner: { state: "done", head: "✓ Office에서 Claude 로그인을 마쳤어요", back: false, backPrimary: false },
    popup: { title: "✓ Office에서 Claude 로그인을 마쳤습니다", msg: "홈 화면으로 돌아갑니다.", n: 1 } });
  //  돌아가는 곳은 이 탭을 연 탭(쓰던 글)이다 — 주소로 찾지 않는다.
  assert.deepEqual([r.returns, r.routes, r.after], [1, [], null]);
  assert.deepEqual(r.relogout, { banner: { state: "wait", head: "Office에서 Claude 로그인이 필요해요", back: false, backPrimary: false }, popup: null });
  assert.equal(r.second && r.second.title, "✓ Office에서 Claude 로그인을 마쳤습니다", "★ 같은 탭에서 두 번째로 마친 로그인에 창이 서지 않았다(갇힌다)");
  assert.equal(r.returns2, 2);
  assert.deepEqual(r.off, { state: "stuck", head: "Office에서 Claude 로그인이 필요해요", back: true, backPrimary: false });
});
t("PC6 ★ Claude · ChatGPT 가 아닌 AI 는 종전 띠 — 까닭 · 그 줄 아래 로그인 칸 → «마쳤어요» 창 · Esc 로 닫아도 돌아간다", () => {
  const r = got("pc6");
  assert.deepEqual(r.wait.banner, { state: "wait", head: "중앙 컴퓨터에서 Grok을 쓰려고 로그인해요", back: false, backPrimary: false });
  assert.deepEqual([r.wait.card && r.wait.card.panel, r.wait.starts, r.wait.sheet], [true, ["grok"], false]);
  assert.deepEqual(r.done, { banner: { state: "done", head: "✓ 중앙 컴퓨터에 Grok 연결을 마쳤어요", back: false, backPrimary: false }, sheet: false,
    popup: { title: "✓ 중앙 컴퓨터에 Grok 로그인을 마쳤습니다", msg: "원래 화면으로 돌아갑니다.", n: 1 } });
  assert.deepEqual([r.routes, r.after], [["#/p/7"], null], "★ Esc 로 닫은 사람이 돌아가지 못했다");
});
t("PC5 일반 기기 직접 연결은 작은 인증 칸만 열고 초점 복귀·코드 제출에도 큰 창을 열지 않는다", () => {
  const r = got("pc5");
  assert.deepEqual(r.opened, { sheet: false, panel: true, starts: ["claude"] });
  assert.deepEqual(r.refreshed, r.opened);
  assert.deepEqual(r.pasted.map(x => x.code), ["test-auth-code"]);
  assert.equal(r.sheet, false);
});
//  (#6324 2026-12-20 원준 «코덱스랑 클코 로그인 눌렀는데 모달과 팝업이 겹쳐뜨는 경우 지난번에 없애라고 했는데 아직 남아있는 경로가 있잖아»)
//   종전(#6416)엔 ChatGPT · 처음 설정 · [중앙 컴퓨터에 로그인] 이 큰 창(그 안에 팝업)을 띄웠다 — 이제 모두 카드의 팝업 하나다. 승인은 같은 팝업이 잇는다(LN 표).
t("PC5C ★ ChatGPT 직접 연결도 작은 칸 하나 — 큰 창을 띄우지 않는다", () => {
  assert.deepEqual(got("pc5codex"), { sheet: false, panel: true, starts: ["codex"] });
});
t("PC5F ★ 처음 설정의 Claude [로그인] 도 작은 칸 하나 — 큰 창을 띄우지 않는다", () => {
  assert.deepEqual(got("pc5first"), { sheet: false, panel: true, starts: ["claude"] });
});

t("PC5L ★ 노드 PC 직접 로그인은 작은 칸 · [중앙 컴퓨터에 로그인] 도 중앙 컴퓨터 카드의 작은 칸(큰 창 없음)", () => {
  const r = got('pc5local');
  assert.deepEqual(r.direct, { sheet: false, panel: true, pcCalls: 1, starts: [] }, JSON.stringify(r));
  assert.deepEqual(r.explicit, { sheet: false, panel: true, pcCalls: 1, cancelled: 1, starts: ['claude'] }, JSON.stringify(r));
});

//  ── (#5999 · 2026-12-15) AI 로그인 차례 ──
//  (#6539) 구글 줄은 지메일 · 구글 드라이브 · 구글 캘린더로 나뉘었고, 시험의 Claude 길 줄(ai_app gmail)은 지메일 줄이다.
const GOOGLE = "라이블리 liv-connect 스킬로 지메일 연결해 줘." + HOW, CLICKUP = "라이블리 liv-connect 스킬로 클릭업 연결해 줘." + HOW;
const LOGIN_PANE = { sheet: true, box: true, panels: ["ai:claude"], cards: 0, web: false, home: false, who: "me" };
const lpick = (x) => ({ sheet: x.sheet, box: x.box, panels: x.panels, cards: x.cards, web: x.web, home: x.home, who: x.who });
t("LG1 ★ 내 컴퓨터에만 로그인한 사람이 구글(Claude 길)을 고르면 — 로그인 차례가 먼저(까닭 · 그 AI 의 로그인 칸만) → 로그인되면 누르지 않아도 구글로", () => {
  const r = got("lg1");
  assert.equal(r.ask.title, "1개를 차례로 가져와요", "로그인까지 «가져올 것» 으로 셌다");
  assert.equal(r.ask.pts[0], "먼저 Claude에 로그인해 주세요", "★ 시작하기 전에 로그인이 있다는 것을 말하지 않는다");
  assert.deepEqual([r.at.plan, r.at.starts], [["login:claude:turn", "app:google:wait"], []], "★ 로그인을 묻지 않고 구글을 맡겼다(중앙에 로그인이 없어 연결 확인 · 수집이 안 된다)");
  assert.deepEqual(lpick(r.at), LOGIN_PANE, "★ 창에 그 AI 의 로그인 칸만 서지 않았다");
  assert.deepEqual(r.at.login.map((x) => x.harness), ["claude"], "로그인을 한 번 시작해야 한다");
  assert.match(r.at.t, /^Claude에 로그인해 주세요$/);
  assert.match(r.at.s, /내 컴퓨터에는 이미 로그인돼 있지만, Claude에 연결해 둔 앱의 자료를 라이블리가 읽으려면 여기서도 한 번 로그인해야 해요/, "★ «이미 했는데 왜 또» 에 답하지 않는다");
  assert.doesNotMatch(r.at.words, /서버|중앙|세션|토큰/, "비개발자에게 어려운 말을 쓴다");
  assert.equal(r.at.refs, 0, "시험 전제 — 로그인 전에는 확인을 부르지 않는다");
  assert.deepEqual(r.after.starts, [GOOGLE], "★ 로그인이 끝났는데 구글로 넘어가지 않는다(또는 두 번 맡겼다)");
  assert.deepEqual(r.after.plan, ["login:claude:done", "app:google:doing"]);
  assert.deepEqual([r.after.box, r.after.home, r.after.web, r.after.session, r.after.browser], [false, true, true, 1, 1], "로그인 자리가 걷히지 않았거나 AI 목록이 페이지로 돌아오지 않았다");
  assert.deepEqual(r.after.refs, [{}], "★ 로그인한 뒤 연결 확인을 다시 부르지 않으면 상세가 또 로그인을 청한다");
});
t("LG2 ★ 로그인한 AI 가 하나도 없는 사람 — 로그인 차례가 서고, 로그인되면 구글과 함께 고른 클릭업까지 이어진다", () => {
  const r = got("lg2");
  assert.deepEqual([r.at.plan, r.at.starts, r.at.login], [["login:claude:turn", "app:google:wait"], [], 1], "★ 로그인 차례가 서지 않았다");
  assert.deepEqual(lpick(r.at), LOGIN_PANE);
  assert.doesNotMatch(r.at.s, /내 컴퓨터/, "컴퓨터에 로그인돼 있지 않은 사람에게 컴퓨터 얘기를 한다");
  assert.equal(r.at.toast, "", "막힌 것처럼 알림을 띄운다");
  assert.equal(r.after.first, GOOGLE);
  assert.deepEqual(r.after.plan, ["login:claude", "app:google", "app:clickup"], "★ 남겨 둔 클릭업이 이어지지 않는다");
});
t("LG3 · LG4 ★ 이미 로그인돼 있거나(중앙 있음) 모르면(못 읽음) 종전 그대로 — 로그인 차례 0 · 곧바로 구글", () => {
  const a = got("lg3"), b = got("lg4");
  assert.deepEqual(a, { pts: 4, plan: ["app:google:doing"], starts: [GOOGLE], login: 0, refs: 0, box: false }, "이미 로그인된 사람의 흐름이 바뀌었다");
  assert.deepEqual(b, { plan: ["app:google:doing"], starts: [GOOGLE], login: 0 }, "★ 로그인을 모르는데 강요했다");
});
t("LG5 ★ 같은 AI 를 쓰는 앱 둘 → 로그인 차례는 하나", () => {
  const r = got("lg5");
  assert.deepEqual([r.plan, r.login, r.starts, r.title], [["login:claude:turn", "app:google:wait", "app:notion:wait"], 1, [], "2개를 차례로 가져와요"]);
});
t("LG6 ★ Claude 길과 ChatGPT 길이 섞임 — 로그인은 AI 마다 하나 · 각 로그인 뒤에 제 일만 맡긴다", () => {
  const r = got("lg6");
  assert.deepEqual(r.a, { plan: ["login:claude:turn", "app:google:wait", "login:codex:wait", "app:google:chatgpt:wait"], starts: [] });
  assert.deepEqual([r.b.plan, r.b.starts], [["login:claude:done", "app:google:doing", "login:codex:wait", "app:google:chatgpt:wait"], [GOOGLE]], "Claude 로그인 뒤");
  assert.deepEqual([r.c.plan[2], r.c.panels, r.c.starts], ["login:codex:turn", ["ai:codex"], [GOOGLE]], "★ ChatGPT 로그인 차례에 ChatGPT 의 로그인 칸이 서지 않는다");
  assert.deepEqual(r.d, { starts: [GOOGLE, GOOGLE_VIA], sheet: true, term: true, plan: true }, "ChatGPT 로그인 뒤 고른 연결을 한 번 맡긴다");
});
t("LG15 같은 AI에 두 앱을 골라도 로그인 한 번 뒤 두 연결을 차례로 실행한다", () => {
  const r = got("lg15");
  assert.deepEqual(r.waiting, { plan: ["login:codex:turn", "app:google:chatgpt:wait", "app:notion:chatgpt:wait"], logins: 1, starts: [] });
  assert.deepEqual(r.first, [GOOGLE_VIA]);
  assert.deepEqual(r.second, [GOOGLE_VIA, NOTION_VIA]);
});
t("LG16 늦게 끝난 로그인은 건너뛴 앱에 승인 단계를 넣지 않는다", () => {
  assert.deepEqual(got("lg16"), { plan: ["login:claude:skip", "app:google:skip", "app:clickup:doing"], starts: [CLICKUP] });
});
t("LG17 Claude 연결 뒤 그 경로에서 자료를 읽어야 연결 차례가 끝난다", () => {
  const r = got("lg17");
  const doing = ["login:claude:done", "app:google:claude:doing"];
  assert.deepEqual(r.linked, { starts: [GOOGLE_CLAUDE], plan: doing });
  assert.deepEqual([r.unread, r.otherProvider, r.previousAssignee], [doing, doing, doing]);
  assert.deepEqual(r.collected, ["login:claude:done", "app:google:claude:done"]);
  assert.ok(r.reads.some((x) => x.app === "gmail" && x.state === "active"));
});
t("LG7 ★ 로그인을 건너뛰면 그 AI 의 앱만 «로그인하면 이어서 할 수 있어요» 로 남고 나머지는 간다 · 다시 고르면 로그인 차례가 다시 선다", () => {
  const r = got("lg7");
  assert.deepEqual([r.a.plan, r.a.starts], [["login:claude:skip", "app:google:skip", "app:clickup:doing"], [CLICKUP]], "★ 구글을 로그인 없이 맡겼거나 클릭업까지 멈췄다");
  assert.equal(r.a.sub, "pick:로그인하면 이어서 할 수 있어요", "★ 남겨 둔 앱이 왜 남았는지 말하지 않는다");
  assert.match(r.a.item, /로그인하면 이어서 할 수 있어요/);
  assert.deepEqual([r.a.errs, r.a.box], [0, false], "오류처럼 보이거나 로그인 자리가 남았다");
  assert.deepEqual(r.b.plan, ["app:clickup:doing", "login:claude:wait", "app:google:wait"], "★ 다시 골랐는데 로그인 차례가 다시 서지 않는다");
  assert.deepEqual(r.c, { sheet: false, qbar: false, starts: 0, sub: "pick:로그인하면 이어서 할 수 있어요", toast: "Claude에 로그인하면 이어서 할 수 있어요." }, "구글뿐인 차례 — 가져온 것이 없는데 «다 가져왔어요» 를 보이거나 창이 남는다");
  assert.deepEqual([r.d.plan, lpick(r.d).box], [["login:claude:turn", "app:google:wait"], true]);
});
t("LG8 ★ 다른 화면에 갔다 와도 차례가 이어진다 — 접힌 띠 · 하던 로그인을 잇는다(새로 띄우지 않는다) / 그사이 로그인했으면 곧바로 구글", () => {
  const r = got("lg8");
  assert.equal(r.back.sheet, false);
  assert.match(String(r.back.qbar), /Claude · 로그인해 주세요/, "★ 돌아왔더니 차례가 사라졌다");
  assert.deepEqual([r.open.plan, lpick(r.open)], [["login:claude:turn", "app:google:wait"], LOGIN_PANE], "★ 다시 열었더니 로그인 칸이 없다");
  assert.deepEqual([r.open.login, r.open.starts], [[true, false], 0], "★ 돌아왔을 때 로그인을 새로 띄웠다 — 브라우저에서 받아 온 코드가 죽는다");
  assert.deepEqual(r.after.starts, [GOOGLE], "★ 나가 있는 동안 로그인했는데 구글로 이어지지 않는다");
});
t("LG9 ★ 로그인이 실패해도 차례는 그대로 · [다시 시도] → 새로 띄운다 → 되면 구글로", () => {
  const r = got("lg9");
  assert.deepEqual([r.failed.plan, r.failed.starts, r.failed.panels], [["login:claude:turn", "app:google:wait"], 0, ["ai:claude"]]);
  assert.match(r.failed.note, /로그인 시간이 지났어요/, "실패한 까닭이 보이지 않는다");
  assert.deepEqual(r.again, { login: [true, true], plan: ["login:claude:turn", "app:google:wait"] }, "[다시 시도] 가 새로 띄우지 않는다");
  assert.deepEqual(r.after, [GOOGLE]);
});
t("LG10 AI 계정 길이 아닌 앱만 → 로그인 차례 없음(종전 그대로)", () => assert.deepEqual(got("lg10"), { plan: ["app:clickup:doing"], starts: [CLICKUP], login: 0 }));
t("LG11 ★ 자료 정리 승인과 함께면 로그인이 먼저", () => {
  const r = got("lg11");
  //  승인이 필요한지는 로그인한 뒤에야 안다(로그인 하나로 도는 워크스페이스가 있다) — 그래서 처음엔 로그인만 보이고, 필요하면 바로 다음 걸음으로 선다.
  assert.deepEqual([r.a, r.n0], [["login:claude:turn", "app:google:wait"], 0]);
  assert.deepEqual(r.b, { plan: ["login:claude:done", "seat:claude:doing", "app:google:wait"], seat: false, starts: [APPROVE_CLAUDE] }, "로그인 뒤에 승인을 먼저 맡긴다");
  assert.deepEqual(r.c, { plan: ["login:claude:done", "seat:claude:done", "app:google:doing"], starts: [APPROVE_CLAUDE, GOOGLE] }, "승인 확인 뒤 구글로 넘어간다");
});
t("LG12 ★ 상세의 «로그인부터» 카드 — 다른 창 없이 로그인 차례 → 그 연결로 이어진다(서버가 needs 를 안 줘도) · 로그인돼 있으면 종전 [ChatGPT로 연결]", () => {
  const r = got("lg12");
  for (const k of ["claude", "claudeBlind", "claudeAlt"]) {
    assert.deepEqual(r[k].btns, ["Claude 로그인하기", "다시 확인"], k + " — 로그인이 없는데 «Claude에서 연결» 로 보낸다(또는 로그인 뒤 다시 확인할 길이 없다)");
    assert.deepEqual([r[k].at.plan, r[k].at.starts, lpick(r[k].at), r[k].at.page, r[k].at.meModal], [["login:claude:turn", "app:google:claude:wait"], [], LOGIN_PANE, false, false], k);
    assert.deepEqual(r[k].after, [GOOGLE_CLAUDE], k + " 로그인 뒤 선택한 연결로 이어진다");
  }
  assert.deepEqual([r.gpt.btns[0], r.gpt.at.plan, r.gpt.at.panels, r.gpt.at.starts], ["ChatGPT 로그인하기", ["login:codex:turn", "app:google:chatgpt:wait"], ["ai:codex"], []], "ChatGPT");
  assert.deepEqual([r.gpt.after, r.gpt.sheet, r.gpt.term], [[GOOGLE_VIA], true, true], "★ ChatGPT 로그인 뒤 그 연결의 창이 서지 않는다");
  assert.deepEqual([r.gptOn.at.box, r.gptOn.at.starts, r.gptOn.after], [false, [GOOGLE_VIA], [GOOGLE_VIA]], "로그인돼 있는 사람의 [ChatGPT로 연결] 이 바뀌었다");
});
//  (#6324 2026-12-20 원준 «코덱스랑 클코 로그인 눌렀는데 모달과 팝업이 겹쳐뜨는 경우 지난번에 없애라고 했는데 아직 남아있는 경로가 있잖아»)
//   AI 카드 · 그 칸의 링크로 연 로그인은 큰 창 없이 팝업 하나 — Claude 만이 아니다(ChatGPT · 처음 설정 · [중앙 컴퓨터에 로그인]).
const POPUP_ONLY = { sheet: false, popup: 1, inSheet: 0, floating: 0, arrow: false, close: false };
for (const k of ["ovgpt", "ovfirstclaude", "ovfirstgpt", "ovpccentral"]) {
  t(`OV1 ★ ${k} — AI 카드에서 연 로그인은 큰 창 없이 팝업 하나`, () => { assert.deepEqual(got(k), POPUP_ONLY, JSON.stringify(got(k))); });
}
//   큰 창이 서는 로그인(주소 · 다시 로그인 · 자료 정리 · 앱 차례)은 그 창의 한 칸이다 — 창 안에 떠 있는 팝업 · 화살표 · ✕ 가 없다.
//   inSheet — 창 안에 로그인 칸이 실제로 서 있다(칸이 아예 안 그려져도 통과하지 않게).
const IN_SHEET = { sheet: true, popup: 0, inSheet: 1, floating: 0, arrow: false, close: false };
for (const k of ["ovagain", "ovsoon", "ovflow", "ovapp"]) {
  t(`OV2 ★ ${k} — 큰 창 안의 로그인은 창의 한 칸(떠 있는 팝업 없음)`, () => { assert.deepEqual(got(k), IN_SHEET, JSON.stringify(got(k))); });
}
//   자료 정리 승인 창은 기기 카드가 아닌 승인 칸을 그린다 — 종전에도 겹치지 않았다(이 수정이 그 길을 깨지 않았는지만 본다).
//   자료 정리 승인은 도우미가 받는다(FL3) — 창에는 차례 머리(.cnh-now)만 서고 로그인 칸이 없다. 겹칠 칸 자체가 없음을 본다(종전 그대로).
t("OV3 ovdistill — 자료 정리 승인 창은 도우미가 받는다: 창의 차례 머리만 · 로그인 칸 · 떠 있는 칸 · 화살표 · ✕ 없음", () => { assert.deepEqual(got("ovdistill"), { ...IN_SHEET, inSheet: 0, now: true }, JSON.stringify(got("ovdistill"))); });
//  (#6324) LN — 로그인 뒤 서버가 더 필요하다는 것은 같은 팝업이 잇는다(원준 2026-12-20 «왜 일을 여러번하게하는거야 그것도 사용자 앞에서 미숙해보이게»).
const NEXT_CENTRAL = "✓ 이 컴퓨터에 로그인했습니다라이블리 서버에도 한 번 로그인하면 끝납니다. (2/2)", NEXT_SEAT = "✓ 로그인했습니다자료 정리용으로 한 번만 더 허용하면 끝납니다. (2/2)";
t("LN1 ★ 이 PC 의 Claude 로그인 뒤 서버가 필요하면 — 시작할 때 «두 번» 을 알리고 · 같은 팝업에서 서버 로그인(2/2) · 끝나면 더 묻지 않는다(큰 창 0)", () => {
  const r = got("ln1");
  assert.deepEqual(r.a, { sheet: false, chain: null, head: null, ahead: true, held: false, modal: null, pc: 1, starts: [] }, JSON.stringify(r.a));
  assert.deepEqual(r.b, { sheet: false, chain: "central", head: NEXT_CENTRAL, ahead: false, held: true, modal: null, starts: ["claude"] }, JSON.stringify(r.b));
  assert.deepEqual([r.c.sheet, r.c.held, r.c.modal, r.c.starts, r.c.seat], [false, false, null, ["claude"], 0], JSON.stringify(r.c));
});
t("LN2 ★ 처음 설정 — 서버 승인이 필요 없다고 해도 같은 팝업에서 서버 로그인을 잇는다 · [홈으로] 에 승인 창 없음", () => {
  const r = got("ln2");
  assert.deepEqual([r.b.sheet, r.b.chain, r.b.head, r.b.starts], [false, "central", NEXT_CENTRAL, ["claude"]], JSON.stringify(r.b));
  assert.deepEqual([r.c.held, r.c.sheet], [false, false], JSON.stringify(r.c));
  assert.deepEqual(r.home, { modal: null });
});
t("LN3 처음 설정이 아니고 서버가 필요 없다고 하면 이 PC 로그인으로 끝난다 — 둘째 걸음 · 서버 로그인 0", () => {
  const r = got("ln3");
  assert.equal(r.a.ahead, false, JSON.stringify(r.a));
  assert.deepEqual([r.b.sheet, r.b.held, r.b.starts], [false, false, []], JSON.stringify(r.b));
});
t("LN4 ★ 중앙 컴퓨터의 ChatGPT 로그인 뒤 승인이 필요하면 같은 팝업에서 승인(2/2) — 큰 창 없음", () => {
  const r = got("ln4");
  assert.deepEqual([r.a.sheet, r.a.ahead], [false, true], JSON.stringify(r.a));
  assert.deepEqual([r.b.sheet, r.b.chain, r.b.head, r.b.starts, r.b.seat], [false, "seat", NEXT_SEAT, ["codex"], ["codex"]], JSON.stringify(r.b));
});
t("LN5 중앙 컴퓨터의 Claude 로그인은 자료 정리도 맡는다 — 판정이 아직 needed 여도 승인을 잇지 않는다", () => {
  const r = got("ln5");
  assert.deepEqual([r.sheet, r.held, r.seat], [false, false, 0], JSON.stringify(r));
});
t("LN6 ★ 예약해 둔 Claude 길 앱 — 팝업이 서버 로그인을 받는 동안 차례를 시작하지 않고, 끝나면 로그인 차례 없이 그 앱부터", () => {
  const r = got("ln6");
  assert.deepEqual([r.held.chain, r.held.sheet, r.held.started], ["central", false, 0], JSON.stringify(r));
  assert.equal(r.after.held, false, JSON.stringify(r.after));
  assert.ok(!r.after.plan.some((x) => x.startsWith("login:")), "★ 팝업에서 받은 로그인을 차례가 또 묻는다: " + JSON.stringify(r.after));
  assert.ok(r.after.plan.some((x) => x.startsWith("app:google")), JSON.stringify(r.after));
});
t("LN7 둘째 걸음을 팝업에 둔 채 닫고 [홈으로] — 따로 창으로 다시 묻지 않고 그 팝업을 다시 펴 남았다고 알린다 · 한 번 더 누르면 그냥 끝낸다", () => {
  const r = got("ln7");
  assert.equal(r.b, "central");
  assert.deepEqual(r.closed, { held: true, shown: null }, JSON.stringify(r));
  assert.deepEqual([r.home.modal, r.home.shown], [null, "central"], "★ 닫아 둔 둘째 걸음을 알리지 않고 끝냈거나 창으로 다시 물었다: " + JSON.stringify(r.home));
  assert.ok(r.home.toast.includes("로그인 단계가 하나 남았어요"), JSON.stringify(r.home));
  assert.deepEqual([r.home.hash !== "#/", r.home.celeb], [true, false], "첫 [홈으로] 에 끝내 버렸다: " + JSON.stringify(r.home));
  assert.deepEqual(r.home2, { modal: null, celeb: true, hash: "#/" }, "★ 두 번째 [홈으로] 가 끝내지 않았거나 승인 창을 띄웠다: " + JSON.stringify(r.home2));
});
t("LN6R ★ 이 화면 · 목록이 PC 로그인을 팝업보다 먼저 봐도 — 예약한 앱이 로그인 차례로 시작하지 않고(큰 창 없음) 팝업이 서버 로그인을 잇는다", () => {
  const r = got("ln6r");
  assert.deepEqual([r.early.sheet, r.early.modal, r.early.loginsInPlan, r.early.started, r.early.chain], [false, null, [], 0, "central"], "★ 예약한 앱이 그 틈에 로그인 차례로 시작했다: " + JSON.stringify(r.early));
  assert.deepEqual([r.late.sheet, r.late.modal, r.late.plan, r.late.chain], [false, null, [], "central"], JSON.stringify(r.late));
});
t("LN7H ★ 남은 걸음을 다른 기기 칸에 두고 [홈으로] — 그 기기 칸으로 옮겨 팝업을 편다(말만 하고 아무것도 안 보이지 않게)", () => {
  const r = got("ln7h");
  assert.equal(r.b, "central");
  assert.deepEqual([r.afterTab.chain, r.afterTab.held], [null, true], "시험이 헛돈다 — 다른 기기 칸으로 옮기지 못했다: " + JSON.stringify(r.afterTab));
  assert.deepEqual([r.home.modal, r.home.shown, r.home.celeb], [null, "central", false], JSON.stringify(r.home));
  assert.ok(r.home.toast.includes("로그인 단계가 하나 남았어요"), JSON.stringify(r.home));
});
t("LN7C ★ [중앙 컴퓨터에 로그인] 으로 옮겨 버린 PC 칸 — 나중에 PC 줄이 «연결됨» 이 돼도 되살아나 서버 로그인을 또 시작하지 않는다", () => {
  const r = got("ln7c");
  assert.equal(r.had, true, "시험이 헛돈다 — [중앙 컴퓨터에 로그인] 이 없다");
  assert.deepEqual(r.b.starts, ["claude"], "★ 버린 칸이 서버 로그인을 또 시작했다(사람이 하던 로그인을 끊는다): " + JSON.stringify(r.b));
  assert.ok(!r.b.panels.some((x) => x.chain), "★ 버린 칸이 둘째 걸음으로 되살아났다: " + JSON.stringify(r.b.panels));
});
t("LN8A [홈으로] 를 칸이 둘째 걸음을 묻는 사이에 눌러도 — 남은 것이 없으면 «한 걸음 남았어요» 라고 하지 않고 끝낸다", () => {
  const r = got("ln8a");
  assert.ok(!r.home.toast.includes("하나 남았어요"), "★ 남은 걸음이 없는데 남았다고 했다: " + JSON.stringify(r.home));
  assert.deepEqual([r.home.before.chain, r.home.before.poll], [[], "waiting"], "시험이 헛돈다 — 칸이 이미 끝을 봤다: " + JSON.stringify(r.home));
  assert.deepEqual([r.home.modal, r.home.celeb], [null, true], JSON.stringify(r.home));
});
t("LN6X ★ 팝업이 서버 로그인(2/2)을 받는 중에 [시키기] — 큰 창 · 로그인 차례 없이 예약하고 팝업을 편다. 팝업이 끝나면 로그인 차례 없이 시작한다", () => {
  const r = got("ln6x");
  assert.equal(r.held, "central", "시험이 헛돈다 — 팝업이 둘째 걸음에 있지 않다: " + JSON.stringify(r));
  assert.deepEqual([r.after.modal, r.after.sheet, r.after.plan, r.after.started, r.after.chain, r.after.starts], [null, false, [], 0, "central", ["claude"]], "★ 팝업이 받는 로그인을 큰 창이 또 물었다: " + JSON.stringify(r.after));
  assert.ok(r.after.toast.includes("로그인을 마치면 이어서 시작해요"), JSON.stringify(r.after));
  assert.ok(r.fin.plan.some((x) => x.startsWith("app:google")) && !r.fin.plan.some((x) => x.startsWith("login:")), "팝업이 끝난 뒤 예약한 앱이 로그인 차례 없이 시작해야 한다: " + JSON.stringify(r.fin));
  assert.deepEqual([r.fin.modal, r.fin.starts], [null, ["claude"]], JSON.stringify(r.fin));
});
t("LN7F ★ 이 PC 로그인이 실패한 칸 — 나중에 PC 줄이 «연결됨» 이 돼도 되살아나 서버 로그인을 시작하지 않는다", () => {
  const r = got("ln7f");
  assert.equal(r.had, 1, "시험이 헛돈다 — 앱 로그인이 불리지 않았다: " + JSON.stringify(r));
  assert.deepEqual([r.chains, r.starts], [[], []], "★ 실패한 칸이 되살아났다: " + JSON.stringify(r));
});
t("LN8B ★ 이 화면이 먼저 ChatGPT «연결됨» 을 봤고 승인이 남았다 — [홈으로] 가 승인 창을 따로 세우지 않고 팝업이 승인(2/2)을 잇는다", () => {
  const r = got("ln8b");
  assert.deepEqual([r.before.chain, r.before.poll], [[], "waiting"], "시험이 헛돈다 — 칸이 이미 끝을 봤다: " + JSON.stringify(r));
  assert.deepEqual([r.modal, r.chain, r.celeb], [null, "seat", false], "★ 승인을 큰 창에서 따로 물었다: " + JSON.stringify(r));
  assert.ok(r.toast.includes("로그인 단계가 하나 남았어요"), JSON.stringify(r));
});
t("LNH1 ★ 미룬 뒤 고른 것을 바꿔 [시키기] — 다시 미룬다(큰 창 없음) · 같은 것을 한 번 더 누르면 그대로 세운다(막다른 길 없음)", () => {
  const r = got("lnh1");
  assert.equal(r.held, "central", "시험이 헛돈다: " + JSON.stringify(r));
  for (const [k, x] of [["s1", r.s1], ["s2", r.s2]]) {
    assert.deepEqual([x.modal, x.sheet, x.chain, x.popups], [null, false, "central", 1], `★ ${k}: 팝업이 받는 로그인을 큰 창이 또 물었다: ` + JSON.stringify(x));
    assert.ok(x.toast.includes("로그인을 마치면 이어서 시작해요"), k + JSON.stringify(x));
    assert.equal(x.selGo, false, k + ": [시키기] 가 막혔다(다시 누를 수 없다): " + JSON.stringify(x));
  }
  assert.ok(r.s3.modal, "같은 것을 다시 누르면 세워야 한다: " + JSON.stringify(r.s3));
});
t("LNH2 ★ AI 없이 되는 «바로 연결» 앱은 팝업이 로그인을 받는 중이어도 미루지 않는다(종전 그대로 — 허용 화면이 열린다)", () => {
  const r = got("lnh2");
  assert.equal(r.s1.busy, 1, "시험이 헛돈다 — 팝업이 없다: " + JSON.stringify(r));
  assert.ok(/앱의 허용 화면이 바로 열려요/.test(r.s1.mtext || ""), JSON.stringify(r.s1));
  assert.equal(r.s1.toast, "", JSON.stringify(r.s1));
  assert.equal(r.s2.pages, 1, JSON.stringify(r));
});
t("LNH3 ★ ChatGPT 가 로그인돼 있어도 그 차례가 Claude 로그인을 묻고 Claude 팝업이 로그인 중이면 — 미루고, 다시 누르면 세운다", () => {
  const r = got("lnh3");
  assert.deepEqual([r.s1.modal, r.s1.sheet, r.s1.selGo], [null, false, false], JSON.stringify(r.s1));
  assert.ok(r.s1.toast.includes("로그인을 마치면 이어서 시작해요"), JSON.stringify(r.s1));
  assert.ok(r.s2.modal, "다시 누르면 세워야 한다: " + JSON.stringify(r.s2));
});
t("LN8 ★ 목록이 칸보다 먼저 로그인을 봐도 — 칸이 걷히지 않고 같은 팝업에서 승인(2/2) · [홈으로] 에 승인 창 없음", () => {
  const r = got("ln8");
  assert.equal(r.b.poll, "waiting", "시험이 헛돈다 — 칸의 폴링이 끝을 봤다");
  assert.deepEqual([r.b.sheet, r.b.chain, r.b.head, r.b.seat], [false, "seat", NEXT_SEAT, ["codex"]], "★ 목록이 칸을 걷어 둘째 걸음을 잃었다: " + JSON.stringify(r.b));
  assert.deepEqual(r.home, { modal: null, shown: "seat" }, JSON.stringify(r.home));
});
t("LN9 ★ 세션 로그인을 빌려 쓰지 않는 워크스페이스 — 이 PC 로그인 → 서버 로그인(2/3) → 승인(3/3) 을 같은 팝업에서 · 시작할 때 «세 번»", () => {
  const r = got("ln9");
  assert.equal(r.a.ahead, "로그인을 세 번 해야 합니다. 이 컴퓨터의 로그인을 마치면 라이블리 서버 로그인과 자료 정리용 허용 화면이 차례로 열립니다.", JSON.stringify(r.a));
  assert.deepEqual([r.b.chain, r.b.head], ["central", "✓ 이 컴퓨터에 로그인했습니다라이블리 서버에도 한 번 로그인해 주세요. (2/3)"], JSON.stringify(r.b));
  assert.deepEqual([r.c.sheet, r.c.chain, r.c.head, r.c.seat], [false, "seat", "✓ 라이블리 서버에 로그인했습니다자료 정리용으로 한 번만 더 허용하면 끝납니다. (3/3)", ["claude"]], "★ 서버 로그인 뒤 남은 승인을 잇지 않았다: " + JSON.stringify(r.c));
});
t("LG13 ★ 처음 설정 — AI 가 없으면 종전대로 예약 · AI 칸이 먼저 → 컴퓨터에 로그인하면 이어서 시작하되 로그인 차례가 앞선다 · 처음 설정은 끝나지 않는다", () => {
  const r = got("lg13");
  assert.deepEqual([r.a.modal, r.a.sheet, r.a.sel && r.a.sel.go, r.a.login], [false, false, "1개 예약됨", 0], "처음 설정의 종전 흐름이 깨졌다");
  assert.deepEqual([r.b.plan, r.b.starts, r.b.box, r.b.celeb], [["login:claude:turn", "app:google:wait"], 0, true, false]);
  assert.deepEqual([r.after, r.welcome, r.hash], [[GOOGLE], true, "#/welcome"]);
});
t("원드라이브 웹 로그인 전후 모두 자료 정리 승인 없이 연결 선택으로 돌아온다", () => {
  assert.deepEqual(got("msWebLogin"), [true, false].map(login => ({ login, seat: false, approvals: 0, detail: true })));
});
const FLOW = (o) => ({ sheet: true, name: "Claude 로그인", login: false, seat: false, t: null, s: null, steps: [], end: null, ...o });
const LOGIN_T = "Claude에 로그인해 주세요", SEAT_T = "Claude 자료 정리를 허용해 주세요", SEAT_S = "모은 자료를 Claude가 정리할 수 있게 한 번만 더 허용해 주세요.", PLAIN_S = "라이블리에서 Claude를 쓰려면 한 번 로그인해 주세요.";
const HELPER_SEAT_T = "Claude 자료 정리 승인 준비 중";
t("FL1 ★ 로그인 뒤 도우미가 같은 창에서 승인 화면을 열고, 저장을 확인하면 닫힌다", () => {
  const r = got("fl1");
  assert.deepEqual(r.a, { ...FLOW({ login: true, t: LOGIN_T, s: PLAIN_S }), starts: [] });
  assert.deepEqual([r.b.sheet, r.b.login, r.b.seat, r.b.t, r.b.asked, r.b.starts, r.b.browser],
    [true, false, false, HELPER_SEAT_T, [], [APPROVE_CLAUDE], true]);
  assert.equal(r.turn, "me");
  assert.deepEqual(r.c, FLOW({ end: ["다 됐어요", "닫기"] }), "★ 둘 다 끝났는데 «다 됐어요» 가 없다");
  assert.deepEqual(r.closed, [{ session_id: "box-1" }]);
});
t("FL2 ★ 로그인만 필요 — 로그인 뒤 서버가 필요 없다고 하면 승인 걸음은 보이지도 않는다", () => {
  const r = got("fl2");
  assert.deepEqual(r.a.steps, [], "필요할지 모르는 걸음을 미리 보였다");
  assert.deepEqual([r.b, r.asked], [FLOW({ end: ["다 됐어요", "닫기"] }), 0], "★ 서버가 필요 없다고 했는데 승인을 청했다");
});
t("FL3 승인만 필요 — 로그인을 건너뛰고 곧바로 승인", () => {
  const r = got("fl3");
  assert.deepEqual([r.a.login, r.a.seat, r.a.t, r.login, r.asked, r.starts], [false, false, HELPER_SEAT_T, 0, 0, [APPROVE_CLAUDE]]);
});
t("FL18 도우미를 열 수 없으면 같은 단계에서 직접 승인한다", () => {
  const expected = { starts: [APPROVE_CLAUDE], seat: true, asked: [{ harness: "claude", restart: false }], browser: false };
  assert.deepEqual(got("fl18"), [expected, expected]);
});
t("FL4 ★ 둘 다 돼 있는 사람 — «다 됐어요» 와 [닫기] · 닫으면 주소도 걷힌다", () => assert.deepEqual(got("fl4"), { a: FLOW({ end: ["다 됐어요", "닫기"] }), login: 0, shut: false, hash: "#/connect" }));
t("FL5 ★ 곧 끝남 — 로그인돼 있어도 다시 로그인하게 하고, 새로 로그인한 때에만 끝난다(서버의 «로그인됨» · 실패한 로그인으로는 끝나지 않는다) · 같은 알림은 또 시키지 않는다", () => {
  const r = got("fl5");
  assert.deepEqual([r.a.login.map((x) => x.restart), r.a.t, r.a.s], [[true], LOGIN_T, "Claude 로그인이 12월 20일에 끝나요. 지금 다시 로그인해 두면 자료 모으기가 끊기지 않아요."], "★ 이미 로그인돼 있다고 그냥 지나갔다");
  assert.deepEqual([r.still.end, r.still.t], [null, LOGIN_T], "★ 서버가 «로그인됨» 이라고 했을 뿐인데 끝난 것으로 쳤다");
  assert.deepEqual([r.bad.end, /코드가 맞지 않아요/.test(r.bad.note)], [null, true], "★ 실패한 다시 로그인을 끝난 것으로 쳤다(옛 로그인이 남아 있어서)");
  assert.deepEqual([r.killed.end, r.blind.end, r.nul.end], [null, null, null], "★ 신호로 죽었거나 종료 코드가 없는 로그인을 끝난 것으로 쳤다");
  assert.deepEqual(r.ok.end, ["다 됐어요", "닫기"], "★ 새로 로그인했는데 끝나지 않는다");
  assert.deepEqual([r.again.end, r.again.login], [["다 됐어요", "닫기"], 0], "같은 알림을 다시 눌렀더니 또 로그인을 시킨다");
  assert.deepEqual(r.next, { login: 1, sheet: true }, "다음 만료의 알림까지 걸렀다");
});
t("FL6 이미 끝나서 — 날짜와 «모으기가 멈췄어요»", () => assert.deepEqual(got("fl6"), FLOW({ login: true, t: LOGIN_T, s: "Claude 로그인이 12월 12일에 만료되어 자료 가져오기가 멈췄어요. 다시 로그인하면 계속 가져와요." })));
t("FL7 ★ 까닭 없이 ChatGPT 로 — 같은 흐름", () => assert.deepEqual(got("fl7"), FLOW({ name: "ChatGPT 로그인", login: true, t: "ChatGPT에 로그인해 주세요", s: "라이블리에서 ChatGPT를 쓰려면 한 번 로그인해 주세요." })));
t("FL8 ★ 주소에 지정한 앱은 로그인 뒤 상세를 연다", () => {
  const r = got("fl8");
  assert.deepEqual(r.a.plan, ["login:claude:turn"]);
  assert.deepEqual(r.b, { sheet: false, page: true, starts: [], hash: "#/connect/google" }, JSON.stringify(r.b));
  assert.deepEqual([r.unknown.end, r.unknown.starts], [["다 됐어요", "닫기"], 0]);
  assert.deepEqual(r.linked, { sheet: false, page: true, hash: "#/connect/google", starts: 0 });
});
t("FL9 ★ 도중에 닫아도 막다르지 않다 — 접힌 띠 · 같은 주소로 다시 오면 그 창(로그인을 새로 띄우지 않는다) · 새로 고치면 남은 걸음부터", () => {
  const r = got("fl9");
  assert.deepEqual([r.mini, r.back.login, r.back.t], [true, 0, LOGIN_T], JSON.stringify(r.back));
  assert.deepEqual([r.fresh.login, r.fresh.seat, r.fresh.t, r.fresh.starts], [false, false, HELPER_SEAT_T, [APPROVE_CLAUDE]]);
});
t("FL10 ★ 자료 정리 확인이 실패하면 같은 창에서 다시 확인한다", () => {
  const r = got("fl10");
  assert.deepEqual([r.failed.end, r.failed.retry, r.already.end, r.already.starts, r.already.retry, r.asked], [null, true, null, 0, true, 0], JSON.stringify(r));
  assert.deepEqual(r.retried.end, ["다 됐어요", "닫기"], JSON.stringify(r.retried));
});
t("FL19 로그인 뒤 확인 중에 화면을 나갔다 와도 승인을 이어 간다", () => {
  const r = got("fl19");
  assert.deepEqual([r.at.t, r.at.end, r.after.t, r.starts], ["자료 정리 승인 상태 확인 중", null, HELPER_SEAT_T, [APPROVE_CLAUDE]]);
});
t("FL20 다른 로그인 요청은 진행 중인 앱을 보존하고 닫은 뒤 열린다", () => {
  const r = got("fl20");
  assert.deepEqual(r.during, { plan: ["app:google:doing"], starts: [GOOGLE] });
  //  (#6324) 돌아갈 곳이 있는 로그인 흐름의 끝 — 칸에는 [닫기] 만, 돌려보내는 것은 «마쳤어요» 창이다.
  assert.deepEqual([r.after.end, r.starts], [["다 됐어요", "닫기"], [GOOGLE]]);
  assert.deepEqual([r.popup && r.popup.title, r.routes], ["✓ 중앙 컴퓨터에 Claude 로그인을 마쳤습니다", ["#/p/7"]]);
});
t("FL11 ★ 웹에서도 같은 흐름 — 두 걸음 → 그 앱의 상세 · 상세의 [Claude 로그인하기] 도 이 창", () => {
  const r = got("fl11");
  assert.deepEqual([r.a.login, r.b.seat, r.c], [true, true, { sheet: false, page: true, hash: "#/connect/google" }]);
  assert.deepEqual([r.d.sheet, r.d.login], [true, true], "★ 웹의 상세가 다른 창을 연다");
});
t("FL12 ★ 직접 연결은 작은 칸 · 명시적인 다시 로그인은 공통 창을 유지한다 · 표에는 자리마다의 로그인만 있다", () => {
  const r = got("fl12");
  assert.deepEqual([r.web.sheet, r.web.login], [false, false]);
  assert.deepEqual([r.desk.sheet, r.desk.login, r.desk.card.panel], [false, false, true]);
  assert.deepEqual([r.relogin.login, r.relogin.page, r.relogin.s], [true, false, "Claude에 새로 로그인해 주세요. 지금 로그인을 새 로그인으로 바꿔요."]);
  assert.deepEqual([r.relogin.cols, r.relogin.cells, r.relogin.btns], [["AI", "내 컴퓨터", "중앙 컴퓨터"], 2, ["다시 로그인"]], "★ 자료 정리에만 쓰는 계정을 따로 연결하게 하는 칸이 남았다");
});
t("FL14 ★ 어느 AI 인지 모르는 알림 — 승인이 필요한 AI 로 간다", () => {
  const r = got("fl14");
  assert.deepEqual([r.a.seat, r.a.name, r.a.start, r.b.seat, r.b.name, r.b.start],
    [false, "Claude 로그인", APPROVE_CLAUDE, false, "ChatGPT 로그인", APPROVE_CODEX]);
});
t("FL15 ★ 주소로 앱 상세까지 도착하고 사람이 고른 앱 연결만 시작한다", () => {
  const r = got("fl15");
  const DETAIL = (app) => ({ sheet: false, qbar: false, page: true, hash: "#/connect/" + app, starts: [], authz: 0, pages: 0 });
  assert.deepEqual(r.viaAi, DETAIL("google"), "★ 이미 로그인된 사람이 링크를 열었을 뿐인데 도우미를 띄웠다");
  assert.deepEqual(r.direct, DETAIL("slack"), "★ 링크를 열었을 뿐인데 허용 화면을 열었다");
  assert.deepEqual(r.token, DETAIL("clickup"));
  assert.deepEqual(r.skip, { before: ["login:claude:turn"], page: true, sheet: false, starts: [] }, "★ 로그인을 건너뛰었는데 연결을 시작했다");
  assert.deepEqual([r.skipAi.page, r.skipAi.sheet, r.skipAi.starts], [true, false, []]);
  assert.deepEqual(r.seated, { n0: 1, starts: [APPROVE_CLAUDE] }, "승인 상태가 바뀌었을 뿐인데 연결을 시작했다");
  assert.deepEqual([r.pressed.starts, r.pressed.sheet], [[GOOGLE], true], "★ 화면의 단추로 왔는데 이어 가지 않는다");
  assert.deepEqual(r.once.starts, [], "한 번 누른 표시가 다음 주소에도 쓰였다");
});
t("FL16 ★ 뒤로 가기로 방금 마친 로그인을 또 시키지 않는다 — 주소는 바꿔치기 · 사람이 다시 누르면 시킨다", () => {
  const r = got("fl16");
  assert.deepEqual([r.first, r.ended.end, r.ended.hash, r.ended.grew], [1, ["다 됐어요", "닫기"], "#/connect", 0], "★ 주소를 걷으면서 기록을 쌓았다(뒤로 가기가 로그인으로 돌아온다)");
  assert.deepEqual([r.back.login, r.back.end], [0, ["다 됐어요", "닫기"]], "★ 뒤로 가기에 멀쩡한 로그인을 또 시켰다");
  assert.deepEqual(r.press2, { login: 1, box: true }, "★ 사람이 [다시 로그인] 을 눌렀는데 시키지 않는다");
});
t("FL17 ★ ChatGPT — 아직 모으지 않으니 «모으기» 를 말하지 않는다", () => assert.equal(got("fl17").s, "ChatGPT 로그인이 12월 12일에 만료됐어요. 다시 로그인하면 계속 쓸 수 있어요."));
t("FL13 건너뛰기 — 로그인을 미루면 «다 됐어요» 라 하지 않고 닫힌다 · 승인만 미루면 나중에 해도 된다고 말한다", () => {
  const r = got("fl13");
  assert.deepEqual([r.a.sheet, r.a.toast, r.b.sheet, r.b.toast], [false, "Claude에 로그인하면 이어서 할 수 있어요.", false, "Claude 자료 정리는 나중에 허용해도 돼요."]);
});
t("LG14 웹 — 고른 앱은 종전대로 데스크톱 앱으로 넘긴다(로그인 차례는 앱이 세운다)", () => {
  const r = got("lg14");
  assert.deepEqual([r.opened.length, r.sheet, r.login], [1, false, 0]);
  assert.match(r.opened[0], /^lively:\/\/open\?.*take=google/);
});

//  ── (#6518 · 2026-12-17 윤상민 «아직 연결 시작 안 한 앱이 남았는데 … 재시작되니까 연결 화면도 닫히고 연결 화면으로 가는 버튼도 사라져 있음») ──
//   페이지가 새로 실린 뒤(앱 업데이트 재시작 · 새로고침) 하던 가져오기가 이어진다. 꼴 · 검사 · 버리는 때의 표는 hub-run-store.test S1~S11.
const NO_RUN = { sheet: false, qbar: null };
t("RS0 페이지가 내려갈 때(pagehide) 마지막 값을 적는다 — 떠 있는 것을 본 도우미가 멈춰 있으면 다시 뜬 앱에서 곧바로 쉬는 중", () => {
  const r = got("rs0");
  assert.deepEqual([pick(r), r.starts], [RESTING, 0], "★ 내려가기 전에 본 것(도우미가 떠 있었다)을 적지 않아 멈춘 도우미를 «하는 중» 으로 보인다(또는 저절로 다시 맡겼다)");
});
t("RS1 ★ 신고 — 창을 크게 편 채 앱이 다시 떴다: 창 · 차례 그대로 · 지시를 다시 보내지 않는다 · 접으면 띠 · 슬랙이 끝나면 남은 노션을 같은 도우미에게", () => {
  const r = got("rs1");
  assert.deepEqual([r.before.sheet, r.before.starts, r.before.plan], [true, [SLACK], ["app:slack:doing", "app:notion:wait"]], "시험 전제 — 슬랙을 맡긴 채 창이 떠 있어야 한다");
  assert.deepEqual([r.after.sheet, r.after.name, r.after.plan], [true, "슬랙", ["app:slack:doing", "app:notion:wait"]], "★ 다시 뜬 앱에서 연결 창이 닫혀 있다(또는 차례가 사라졌다)");
  assert.deepEqual([r.after.starts, r.after.session, r.after.browser], [0, ["box-1"], ["box-1"]], "★ 같은 도우미의 화면 · 브라우저로 다시 서지 않았다(또는 지시를 다시 보냈다)");
  assert.equal(r.mini.sheet, false);
  assert.ok(r.mini.qbar, "★ 창을 접었는데 창으로 가는 띠([열기])가 없다");
  assert.deepEqual([r.mini.qbar.t, r.mini.qbar.rest], ["슬랙 · AI가 가져오는 중", "false"]);
  assert.match(r.mini.qbar.n, /노션/, "띠가 남은 앱을 말하지 않는다");
  assert.deepEqual([r.next.starts, r.next.sids], [[NOTION], ["box-1"]], "★ 앱이 다시 뜨기 전에 맡기지 못한 노션을 이어서 맡기지 않는다(또는 새 도우미를 띄웠다)");
  assert.deepEqual([r.opened.sheet, r.opened.plan], [true, ["app:slack:done", "app:notion:doing"]]);
});
t("RS2 띠로 접어 둔 채 다시 떴다 → 띠 · [열기] → 같은 세션의 창(맡기기 0) / 창을 편 채 다른 화면에 가 있다 다시 떴다 → 띠", () => {
  const r = got("rs2");
  assert.deepEqual([r.before.sheet, !!r.before.qbar], [false, true], "시험 전제 — 띠로 접혀 있어야 한다");
  assert.deepEqual([r.after.sheet, !!r.after.qbar, r.after.starts], [false, true, 0], "★ 접어 둔 채 다시 떴는데 띠가 없다(또는 창을 크게 폈다)");
  assert.deepEqual([r.opened.sheet, r.opened.plan, r.opened.starts, r.opened.session], [true, ["app:slack:doing", "app:notion:wait"], 0, ["box-1"]], "★ 띠의 [열기] 가 하던 도우미의 창을 세우지 않는다");
  assert.deepEqual([r.away.sheet, !!r.away.qbar, r.away.starts], [false, true, 0], "다른 화면에 가 있다 다시 떴는데 창이 크게 섰다(돌아왔을 때와 다르다) · 또는 띠가 없다");
});
t("RS3 ★ 다시 뜨는 사이 도우미가 닫혔다 → 쉬는 중(차례 그대로 · 저절로 다시 맡기지 않음) → [이어서 하기] → 지금 칸의 말 + 한 줄 · 닫힌 세션 id · 새 세션", () => {
  const r = got("rs3");
  assert.deepEqual([pick(r.resting), r.resting.starts, r.resting.plan.length, r.resting.plan[1]], [RESTING, 0, 2, "app:notion:wait"], "★ 닫힌 도우미를 «하는 중» 으로 두거나 차례를 잃었다(또는 저절로 다시 맡겼다)");
  assert.deepEqual([r.starts, r.sids], [[SLACK + RESUME], ["box-1"]], "★ 이어 하기가 지금 칸의 말 + 한 줄을 닫힌 세션 id 와 함께 맡기지 않는다");
  assert.deepEqual([pick(r.after), r.plan.length], [STOOD("box-2"), 2], "새 세션으로 다시 서지 않았다(또는 차례가 걷혔다)");
});
t("RS4 ★ 첫 지시를 맡기는 도중에 내려갔다 → 막다른 차례가 아니다: 슬랙부터 다시 맡기고(세션 없이) 창이 선다", () => {
  const r = got("rs4");
  assert.deepEqual([r.before.sheet, r.before.starts], [true, 1], "시험 전제 — 첫 지시를 맡기는 중이어야 한다");
  assert.deepEqual([r.sheet, r.starts, r.sids], [true, [SLACK], [null]], "★ 첫 지시가 닿았는지 모르는 차례가 창도 띠도 없이 멈췄다(또는 다른 말을 맡겼다)");
  assert.deepEqual([r.plan, r.session], [["app:slack:doing", "app:notion:wait"], ["box-1"]]);
});
t("RS5 같은 기기 · 같은 워크스페이스의 다른 사람 → 되살리지 않고 지운다", () => {
  const r = got("rs5");
  assert.equal(r.saved, true, "시험 전제 — 앞사람의 차례가 적혀 있어야 한다");
  assert.deepEqual([r.sheet, r.qbar, r.starts, r.plan, r.kept], [false, null, 0, [], null], "★ 다른 사람의 가져오기 차례를 되살렸다(또는 남겨 두었다)");
});
t("RS6 다 끝난 차례(끝 칸) → 되살리지 않고 지운다", () => {
  const r = got("rs6");
  assert.deepEqual([r.end, r.saved], [true, true], "시험 전제 — 끝 칸이 선 채 적혀 있어야 한다");
  assert.deepEqual({ sheet: r.sheet, qbar: r.qbar, starts: r.starts, kept: r.kept }, { ...NO_RUN, starts: 0, kept: null }, "★ 다 끝난 차례가 다시 떴다(또는 적어 둔 값이 남았다)");
});
t("RS7 웹(도우미 없음) → 되살리지 않고 적어 둔 값은 그대로 둔다", () => {
  const r = got("rs7");
  assert.equal(r.saved, true, "시험 전제");
  assert.deepEqual([r.sheet, r.qbar, r.plan, r.same], [false, null, [], true], "웹이 데스크톱 앱의 차례를 세웠거나 지웠다");
});
t("RS8 적어 두는 곳을 못 쓴다(저장 차단) → 가져오기는 그대로 돈다 · 새 페이지는 빈 화면(죽지 않는다)", () => {
  const r = got("rs8");
  assert.deepEqual([r.running.sheet, r.running.starts, r.running.plan], [true, [SLACK], ["app:slack:doing", "app:notion:wait"]], "★ 저장소를 못 쓴다고 가져오기가 멈췄다");
  assert.deepEqual([r.reborned.sheet, r.reborned.qbar, r.reborned.loaded], [false, null, true], "저장소를 못 읽는 새 페이지가 칸도 못 그렸다");
});
t("RS9 띄워 둔 동안 — 같은 값은 1분 안에 다시 쓰지 않는다 · 바뀐 값은 곧바로 · 1분이 지나면 적은 때를 새로 한다", () => {
  const r = got("rs9");
  assert.ok(Number.isFinite(r.a0), "시험 전제 — 적혀 있어야 한다");
  assert.equal(r.a30, r.a0, "같은 값을 상태를 다시 읽을 때마다 다시 썼다");
  assert.deepEqual([r.view0, r.viewMini], ["open", "mini"], "★ 창을 접었는데 곧바로 적지 않았다(그 사이 다시 뜨면 크게 선다)");
  assert.ok(r.aMini > r.a30, "바뀐 값을 적은 때가 그대로다");
  assert.ok(r.a95 > r.aMini, `★ 1분이 지나도 적은 때를 새로 하지 않는다(오래 띄워 둔 가져오기가 하루 규칙에 걸린다) — 적은 때 ${JSON.stringify([r.a0, r.a30, r.aMini, r.a95])}`);
  assert.equal(r.view95, "mini");
});
t("RS10 (#6498) 깃허브 저장소 고르기를 기다리는 채 다시 떴다 → 그대로 내 차례 · [저장소 선택하기] · 노션을 열지 않음 · 고르는 창은 한 번만 → [나중에 고르기] → 노션", () => {
  const r = got("rs10");
  assert.deepEqual([r.before.plan, r.before.pick, r.before.calls], [["code:github:turn", "app:notion:wait"], true, ["github"]], "시험 전제 — 깃허브 저장소 고르기를 기다려야 한다");
  assert.deepEqual([r.after.sheet, r.after.plan], [true, ["code:github:turn", "app:notion:wait"]], "★ 다시 뜬 앱에서 저장소 고르기 차례가 사라졌다(또는 다음 앱으로 넘어갔다)");
  assert.deepEqual([r.after.pick, r.after.later], [true, true], "★ 다시 뜬 앱에서 [저장소 선택하기] · [나중에 고르기] 가 없다");
  assert.deepEqual([r.after.calls, r.after.pages], [["github"], 0], "★ 다시 뜬 앱이 깃허브를 다시 허용하게 하거나 노션을 열었다");
  assert.equal(r.after.picker, false, "이미 한 번 띄운 고르는 창을 다시 뜬 앱이 또 띄웠다");
  assert.deepEqual([r.later.plan, r.later.calls], [["code:github:done", "app:notion:turn"], ["github", "notion"]], "[나중에 고르기] 뒤 노션으로 가지 않는다");
});

//  ── (2026-12-17 상민) 앱이 바뀌면 앞 일의 상태를 걷는다 · 차례 없는 연결의 ✕ ──
t("AP1 ★ 앞 일(RDS)의 물음을 건 도우미에 다른 앱을 맡기면 — 맡기는 동안 · 맡긴 뒤 그 물음이 안 보이고, 맡기기 전에 브라우저를 걷고 서버에 물음을 내려 달라고 한다", () => {
  const r = got("ap1");
  assert.deepEqual(r.before, { sheet: true, ask: true }, "시험 전제 — 가져오기를 열면 RDS 물음을 건 도우미의 창이 선다");
  assert.deepEqual([r.mid && r.mid.ask, r.mid && r.mid.who], [false, "ai"], "★ 노션을 맡기는 동안 앞 일(RDS)의 물음이 창 아래에 떴다 — 사람은 노션의 물음으로 읽는다");
  assert.ok(r.mid && !String(r.mid.nowT).includes("골라 주세요"), "★ 맡기는 동안 지금 할 일이 «골라 주세요»(앞 일의 물음)였다");
  assert.deepEqual({ sheet: r.after.sheet, name: r.after.name, ask: r.after.ask, who: r.after.who }, { sheet: true, name: "노션", ask: false, who: "ai" },
    "★ 서버가 내렸다고 답한 앞 일의 물음이 (늦게 온 목록에 섞여) 다시 그려졌다 — 조테로로 넘어간 뒤에도 RDS 선택창이 남던 그 모양");
  assert.equal(r.blank, "노션 여는 중이에요", "걷어 낸 빈 브라우저 위에 «노션 여는 중이에요» 가 서지 않는다");
  assert.deepEqual(r.order, ["reset:box-9", "start:box-9"], "★ 맡기기 전에 도우미 브라우저(앞 일의 구글 로그인 화면)를 걷지 않았다");
  assert.deepEqual([r.clears, r.sinceOk], [[true], true], "★ 새 칸을 맡기면서 앞 일의 물음을 내려 달라고 하지 않았다(또는 걷는 기준 시각이 맡긴 뒤다)");
  assert.deepEqual(r.fresh, { notion: true, rds: false, who: "me", nowT: "노션: 골라 주세요" }, "★ 새 일(노션)의 물음까지 숨겼거나 앞 일의 물음이 되살아났다");
});
t("AP2 ★ 한 차례 안에서 다음 칸으로(앞 칸을 물음이 걸린 채 건너뜀) — 같은 도우미에 맡기기 전에 걷고 앞 칸의 물음이 사라진다", () => {
  const r = got("ap2");
  assert.deepEqual(r.asked, { ask: true, name: "슬랙" }, "시험 전제 — 슬랙 차례에 슬랙의 물음이 보인다");
  assert.deepEqual({ name: r.name, ask: r.ask }, { name: "노션", ask: false }, "★ 노션으로 넘어갔는데 슬랙의 물음이 남았다");
  assert.deepEqual(r.order, ["start:", "reset:box-1", "start:box-1"], "★ 둘째 칸을 맡기기 전에 첫 칸의 화면을 걷지 않았다(첫 칸은 걷을 것이 없다)");
  assert.deepEqual([r.clears, r.sids], [[true, true], [null, "box-1"]]);
});
t("AP3 화면이 세션을 모른 채 맡겼는데 서버가 떠 있던 도우미에 넣었다 → 그 세션을 맡긴 뒤 걷는다(맡긴 때 기준) · 새로 열었으면 걷지 않는다 · 차례 없는 말은 걷지 않는다", () => {
  const r = got("ap3");
  assert.deepEqual([r.existing.order, r.existing.sinceOk], [["start:", "reset:box-7"], true], "★ 새 창에서 맡긴 앱이 떠 있던 도우미로 갔는데 그 세션의 앞 화면을 걷지 않았다");
  assert.deepEqual(r.created.order, ["start:"], "새로 연 세션은 걷을 것이 없다");
  assert.deepEqual(r.talk, { order: ["start:"], clears: [false] }, "★ [AI에게 부탁하기](같은 연결을 잇는 말)에서 앞 일을 걷었다");
});
t("TK1 ★ 차례 없는 연결 — 대화 머리에 ✕ · 누르면 진행 화면(지금 할 일 · [AI에게 물어보기]) · 넘김 · 물음은 내 차례 · [AI에게 물어보기] 로 대화 · 새로 세우면 대화가 먼저", () => {
  const r = got("tk1");
  assert.deepEqual([r.open.talk, r.open.x, r.open.term], [true, true, true], "★ 차례 없는 연결의 대화에 ✕ 가 없다 — 진행 화면으로 바꿀 길이 없다(상민 신고)");
  assert.deepEqual({ talk: r.closed.talk, term: r.closed.term, now: r.closed.now, help: r.closed.help, who: r.closed.who, nowT: r.closed.nowT, nowS: r.closed.nowS },
    { talk: false, term: false, now: true, help: true, who: "ai", nowT: "지라 연결", nowS: r.want.ai }, "★ ✕ 를 눌러도 진행 화면(지금 할 일)으로 바뀌지 않는다");
  assert.deepEqual({ talk: r.hand.talk, who: r.hand.who, nowT: r.hand.nowT, nowS: r.hand.nowS }, { talk: false, who: "me", nowT: "지라 연결", nowS: r.want.me.replace(/\[([^\]]+)\]/g, "$1") }, "진행 화면에서 넘김이 내 차례로 보이지 않는다");
  assert.deepEqual({ talk: r.asked.talk, who: r.asked.who, nowT: r.asked.nowT, ask: r.asked.ask }, { talk: false, who: "me", nowT: "지라 연결: 골라 주세요", ask: true }, "진행 화면에서 물음이 «골라 주세요» 로 보이지 않는다");
  assert.deepEqual([r.reopened.talk, r.reopened.term, r.reopened.now], [true, true, false], "[AI에게 물어보기] 가 대화를 다시 열지 않는다");
  assert.deepEqual([r.remount.talk, r.remount.x], [true, true], "창을 새로 세웠을 때의 기본(대화가 먼저)이 바뀌었다");
  assert.deepEqual([r.adoptedOpen.talk, r.adoptedOpen.x], [true, true], "★ 이어받은 도우미의 창(신고한 그 창)에 ✕ 가 없다");
  assert.deepEqual({ talk: r.adopted.talk, now: r.adopted.now, nowT: r.adopted.nowT }, { talk: false, now: true, nowT: r.want.what }, "이어받은 도우미의 진행 화면 — 맡긴 일을 모르면 «AI에게 부탁한 일»");
  assert.equal(r.starts, 1, "✕ · [AI에게 물어보기] · 새로 세우기가 도우미에게 말을 또 보냈다");
});

// ── (#6509) [못 해요] 뒤에도 차례가 멈추지 않는다 ──────────────────────────────────────────
//  사양: 사람이 넘김에 [못 해요] 를 누르고 까닭을 고르면, 창은 «다른 방법을 찾고 있어요»(사람 차례가 아니다 · 누르기 전의 옛 말은 걷는다)를 말한다.
//   AI 가 그 까닭을 받고 새 말로 턴을 끝냈는데 그 앱이 연결되지 않았고 다시 넘기지도 묻지도 않았으면, 화면이 그 앱을 건너뛰고 다음 앱을 맡긴다
//   (그 칸에 «못 해요 · 까닭» 을 남긴다). 다시 넘겼거나 · 물음이 걸렸거나 · 사람이 도우미와 말하는 중이면 넘기지 않는다. [완료] 는 [못 해요] 를 지운다.
//   말 없이 끝냈으면 세션 목록이 쉬는 중이고 누른 지 DECLINE_IDLE_MS 가 지났을 때 넘어간다. 도우미가 닫혀 답을 전하지 못했으면 «다음에» · «계정 없음» 은
//   건너뛰고 다음 칸, 그 밖은 까닭을 실어 도우미를 다시 부른다. AI 가 말로 멈춘 «확인이 필요해요» 창에는 [건너뛰고 다음으로] 가 선다.
//  엣지 표:
//   DH1 ★ 클릭업 실측 — [못 해요]·계정 없음 → «다른 방법을 찾고 있어요» · 옛 말 숨김 · 옛 말로는 안 넘어감 → AI 가 한 줄로 끝냄 → 다음 앱(같은 세션) · 칸에 까닭
//   DH2 ★ 다음에 할게요 · 마지막 칸 → «건너뛰는 중» → 차례가 끝난다(일부만 가져왔어요)
//   DH3 ★ 다시 넘김 → 사람 차례 · [완료] 뒤 AI 가 말로 멈춤 → 저절로 안 넘어감(받침도 안 돈다) · [건너뛰고 다음으로] → 다음 앱
//   DH4 ★ 물음이 걸림 → 안 넘어감 · 사람이 도우미와 말하는 중 → 안 넘어감 · 닫으면 넘어감
//   DH5 말 없이 끝냄 — 일하는 중이면 안 넘어감 · 쉬는 중 + IDLE 지남 → 넘어감 · IDLE 전엔 안 넘어감
//   DH6 ★ 도우미가 닫혀 답을 전하지 못함 — 다음에 → 건너뛰고 다음 칸 · 비밀번호 모름 → 까닭을 실어 다시 부름(차례는 그대로)
t("DH1 ★ [못 해요](계정 없음) 뒤 AI 가 한 줄로 끝내면 다음 앱으로 넘어간다 — 클릭업 실측 · 옛 말로는 넘어가지 않는다", () => {
  const r = got("dh1");
  assert.deepEqual([r.turn.plan, r.turn.who, r.turn.starts], [["app:slack:turn", "app:notion:wait"], "me", [SLACK]], "넘김 자리를 못 세웠다");
  assert.deepEqual([r.asked.nowT, r.asked.who, r.asked.note, r.asked.plan, r.asked.starts], ["슬랙: 다른 방법을 찾고 있어요", "ai", null, ["app:slack:doing", "app:notion:wait"], [SLACK]],
    "★ [못 해요] 뒤에 사람 차례(확인이 필요해요)로 서거나 · 누르기 전의 옛 말을 그대로 보였다");
  assert.match(r.asked.nowS, /계정이 없어요/, "고른 까닭을 말하지 않는다");
  assert.deepEqual([r.stale.plan, r.stale.starts], [["app:slack:doing", "app:notion:wait"], [SLACK]], "★ 누르기 전의 옛 말(턴 끝)로 건너뛰었다");
  assert.deepEqual([r.moved.plan, r.moved.starts, r.moved.sids], [["app:slack:skip", "app:notion:doing"], [SLACK, NOTION], [null, "box-1"]], "★ AI 가 건너뛰었다고 했는데 다음 앱으로 안 갔다(클릭업 실측 — 멈춤) · 또는 AI 가 스스로 건너뛴 칸에 «사용자가 [건너뛰기]를 눌렀어» 를 붙였다");
  assert.equal(r.moved.sub, "못 해요 · 계정이 없어요", "건너뛴 칸에 까닭이 없다");
  assert.equal(r.moved.notice, "슬랙 건너뜀 · 다음은 노션");
});
t("DH2 ★ «다음에 할게요» · 마지막 칸 → «건너뛰는 중» → 차례가 끝난다(멈추지 않는다)", () => {
  const r = got("dh2");
  assert.deepEqual([r.asked.nowT, r.asked.who, r.asked.cover], ["슬랙: 건너뛰는 중이에요", "ai", "다음으로 넘어가는 중이에요"], "★ «다음에 할게요» 뒤에 «여는 중» 이라고 하거나 사람 차례로 섰다");
  assert.deepEqual([r.end.plan, r.end.starts], [["app:slack:skip"], [SLACK]], "마지막 칸을 건너뛰지 못했다");
  assert.equal(r.end.fin, "가져오기를 마쳤어요", "★ 마지막 칸을 건너뛰었는데 차례의 끝 칸이 서지 않았다(멈춤)");
  assert.equal(r.end.sub, "못 해요 · 다음에 할게요");
});
t("DH3 ★ 다른 길로 다시 넘기면 사람 차례 · [완료] 뒤 AI 가 말로 멈추면 저절로 안 넘어가고 [건너뛰고 다음으로] 가 선다", () => {
  const r = got("dh3");
  assert.match(r.asked.nowS, /비밀번호를 몰라요/);
  assert.deepEqual([r.again.plan, r.again.who, r.again.starts], [["app:slack:turn", "app:notion:wait"], "me", [SLACK]], "★ AI 가 다시 넘겼는데 건너뛰었다");
  assert.deepEqual([r.stopped.plan, r.stopped.nowT, r.stopped.skip, r.stopped.starts], [["app:slack:turn", "app:notion:wait"], "슬랙: 확인이 필요해요", "건너뛰고 다음으로", [SLACK]],
    "★ [완료] 를 누른 뒤의 멈춤을 [못 해요] 처럼 건너뛰었거나 · 사람이 넘길 단추가 없다");
  assert.deepEqual([r.still.plan, r.still.starts], [["app:slack:turn", "app:notion:wait"], [SLACK]], "★ 지워진 [못 해요] 의 받침이 돌았다");
  assert.deepEqual([r.skipped.plan, r.skipped.starts.length, r.skipped.starts[0]], [["app:slack:skip", "app:notion:doing"], 2, SLACK], "[건너뛰고 다음으로] 가 다음 앱을 맡기지 않았다");
  skipHead(r.skipped.starts[1], "슬랙", NOTION);   // 사람이 누른 건너뛰기 — #6505 의 머리가 붙는다(도우미가 하던 슬랙을 멈춘다)
});
t("DH4 ★ 물음이 걸렸거나 사람이 도우미와 말하는 중이면 넘어가지 않는다 · 말하기를 닫으면 넘어간다", () => {
  const r = got("dh4");
  assert.match(r.asked.nowS, /직접 적음: «회사 SSO 로만 들어가요»/);
  assert.deepEqual([r.asking.dock, r.asking.plan, r.asking.starts], [true, ["app:slack:turn", "app:notion:wait"], [SLACK]], "★ 물음이 걸렸는데 건너뛰었다");
  assert.deepEqual([r.talking.talk, r.talking.starts], [true, [SLACK]], "★ 사람이 도우미와 말하는 중인데 건너뛰었다");
  assert.deepEqual([r.closed.plan, r.closed.starts], [["app:slack:skip", "app:notion:doing"], [SLACK, NOTION]], "말하기를 닫았는데 넘어가지 않았다");
});
t("DH5 말 없이 끝낸 AI — 쉬는 중 + DECLINE_IDLE_MS 가 지나야 넘어간다(일하는 중 · 그 전엔 아니다)", () => {
  const r = got("dh5");
  assert.deepEqual(r.busy.starts, [SLACK], "★ 일하는 중인데 넘어갔다");
  assert.deepEqual([r.early.plan, r.early.starts], [["app:slack:skip", "app:notion:doing"], [SLACK, NOTION]], "쉬는 중 + 시간이 지났는데 넘어가지 않았다");
  assert.deepEqual(r.before.starts, [SLACK], "★ DECLINE_IDLE_MS 전에 넘어갔다(AI 가 찾던 다른 길을 버린다)");
  assert.deepEqual(r.after.starts, [SLACK, NOTION], "DECLINE_IDLE_MS 뒤에도 넘어가지 않았다");
});
t("DH6 ★ 도우미가 닫혀 [못 해요] 를 전하지 못했다 — 다음에 → 건너뛰고 다음 칸 · 비밀번호 모름 → 까닭을 실어 다시 부른다(쉬는 채로 멈추지 않는다)", () => {
  const r = got("dh6");
  assert.deepEqual([r.later.took, r.later.plan, r.later.starts, r.later.sids, r.later.toast.includes("전하지 못했어요")], [[true], ["app:slack:skip", "app:notion:doing"], [SLACK, NOTION], [null, "box-1"], false],
    "★ «다음에 할게요» 를 받고도 쉬는 채로 멈췄다");
  assert.deepEqual(r.forgot.plan, ["app:slack:doing", "app:notion:wait"], "까닭이 있는데 건너뛰었다");
  assert.equal(r.forgot.starts.length, 2, "도우미를 다시 부르지 않았다");
  assert.ok(r.forgot.starts[1].startsWith(SLACK) && /까닭: 비밀번호를 몰라요/.test(r.forgot.starts[1]) && /앞서 하던 연결을 이어서/.test(r.forgot.starts[1]), "★ 다시 부르는 말에 [못 해요] 의 까닭이 없다: " + r.forgot.starts[1]);
  assert.deepEqual(r.forgot.sids, [null, "box-1"], "닫힌 세션 id 로 다시 부르지 않았다");
  assert.deepEqual(r.again, { starts: 2, rest: true, go: true }, "★ 다시 부른 도우미가 또 닫혔는데 같은 [못 해요] 로 거듭 불렀거나 · [이어서 하기] 가 없다");
  assert.ok(!/까닭:/.test(r.manual.last) && r.manual.starts.length === 3, "[이어서 하기] 의 말에 [못 해요] 를 다시 실었다: " + r.manual.last);
  assert.deepEqual([r.manual.plan, r.manual.nowT], [["app:slack:turn", "app:notion:wait"], "슬랙: 확인이 필요해요"], "★ 사람이 [이어서 하기] 를 눌렀는데 앞 [못 해요] 로 건너뛰었다");
});
//  리뷰(2026-12-17, 격리 리뷰어)가 짚은 자리 — DH7~DH11 · DHQ
t("DH7 ★ [못 해요] 뒤 구독 오류로 멈춤 → 건너뛰지 않고 «연결이 멈췄어요» 창", () => {
  const r = got("dh7");
  assert.deepEqual([r.plan, r.starts, r.nowT], [["app:slack:turn", "app:notion:wait"], [SLACK], "슬랙 연결이 멈췄어요"], "★ 구독 오류를 «AI 가 마쳤다» 로 보고 건너뛰었거나 · 멈춤 창을 가렸다");
});
t("DH8 ★ AI 가 새 말을 했어도 세션 목록이 «일하는 중» 이면 넘기지 않는다 · 쉬는 중이 되면 넘어간다", () => {
  const r = got("dh8");
  assert.deepEqual([r.busy.plan, r.busy.starts], [["app:slack:doing", "app:notion:wait"], [SLACK]], "★ AI 가 일하는 중인데 건너뛰었다(15초 조용함은 턴 끝이 아니다)");
  assert.deepEqual([r.idle.plan, r.idle.starts], [["app:slack:skip", "app:notion:doing"], [SLACK, NOTION]], "쉬는 중이 됐는데 넘어가지 않았다");
});
t("DH9 ★ [못 해요] 뒤 AI 가 말로 물었다 → 사람 차례(넘기지 않는다 · 물음이 보인다 · [건너뛰고 다음으로])", () => {
  const r = got("dh9");
  assert.deepEqual([r.plan, r.starts, r.nowT, r.note, r.skip], [["app:slack:turn", "app:notion:wait"], [SLACK], "슬랙: 확인이 필요해요", "회사 계정이면 [SSO 로 로그인]을 눌러 볼까요?", "건너뛰고 다음으로"],
    "★ AI 가 사람에게 물었는데 묻는 말을 숨기고 건너뛰었다(«확인도 안 하고 끝낸다»)");
});
t("DH10 ★ 첫 읽기 전에 누른 [못 해요] — 첫 읽기의 옛 말로 건너뛰지 않는다 · AI 의 새 말로는 넘어간다", () => {
  const r = got("dh10");
  assert.deepEqual(r.early.starts, [SLACK]);
  assert.deepEqual([r.first.plan, r.first.starts], [["app:slack:doing", "app:notion:wait"], [SLACK]], "★ 누르기 전의 옛 말(첫 읽기)로 건너뛰었다");
  assert.deepEqual([r.moved.plan, r.moved.starts], [["app:slack:skip", "app:notion:doing"], [SLACK, NOTION]], "AI 가 새로 말하고 끝냈는데 넘어가지 않았다");
});
t("DH11 ★ [건너뛰기] 로 넘긴 뒤 옛 앱 띠에서 누른 [못 해요] 는 새 앱에 붙지 않는다", () => {
  const r = got("dh11");
  assert.deepEqual([r.plan, r.starts.length, r.starts[0]], [["app:slack:skip", "app:notion:turn"], 2, SLACK], "★ 옛 앱의 [못 해요] 로 새 앱(노션)까지 건너뛰었다");
  skipHead(r.starts[1], "슬랙", NOTION);
});
t("DHQ 말로 묻기 — 끝이 물음표(닫는 따옴표 · 괄호 · 빈칸 건너뜀)일 때만", () => {
  assert.deepEqual(R.dhq, [true, true, true, true, true, false, false, false, false, false]);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
