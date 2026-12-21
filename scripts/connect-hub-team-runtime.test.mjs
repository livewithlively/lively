// 가져오기의 팀 랜딩 온보딩 장면 TL0~TL4 만 돈다(#6584) — 하네스(가짜 서버 · 가짜 도우미 · 페이지)는
//  connect-hub-runtime.test.mjs 하나를 같이 쓴다(#6509). 창 모양 장면이 더해진 뒤 그 파일의 기본 몫이 CI 파일당 예산(45초 · run-tests --budget)을
//  넘어서(49초 · 2026-12-21) 몫을 나눴다: 여기는 HUB_PART=team 으로 그 파일을 부른다. 사양은 그 파일의 TL 절에 있다.
process.env.HUB_PART = "team";
await import("./connect-hub-runtime.test.mjs");
