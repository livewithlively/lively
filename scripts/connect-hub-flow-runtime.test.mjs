// 가져오기 처음 설정의 로그인 차례 장면 FL1~FL20 과 로그인 칸 장면 LG1~LG17 만 돈다 — 하네스(가짜 서버 · 가짜 도우미 · 페이지)는
//  connect-hub-runtime.test.mjs 하나를 같이 쓴다(#6509). 그 파일 하나로는 CI 파일당 예산(45초 · run-tests --budget)을 넘어서 몫을 나눴다
//  (#6324 2026-12-20): 여기는 HUB_PART=flow 로 그 파일을 부른다. 사양은 그 파일의 FL · LG 절에 있다.
process.env.HUB_PART = "flow";
await import("./connect-hub-runtime.test.mjs");
