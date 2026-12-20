// 가져오기 AI 로그인 장면만 돈다 — 겹침 표 OV1~OV3(큰 창과 팝업이 겹치지 않는다) · LN1~LN9(로그인은 한 팝업에서 끝나고 다른 창이 다시 묻지 않는다).
//  하네스(가짜 서버 · 가짜 도우미 · 페이지)는 connect-hub-runtime.test.mjs 하나를 같이 쓴다(#6509). 그 파일 하나로는 CI 파일당 예산
//  (45초 · run-tests --budget)을 넘어서 몫을 나눴다(#6324 2026-12-20): 여기는 HUB_PART=login 으로 그 파일을 부른다.
//  사양은 그 파일의 «(#6324 2026-12-20 원준 …) 겹침 표» · «LN — AI 카드의 팝업에서 로그인을 마치면» 절에 있다.
process.env.HUB_PART = "login";
await import("./connect-hub-runtime.test.mjs");
