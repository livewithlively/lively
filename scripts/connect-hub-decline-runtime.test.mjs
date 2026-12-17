// 가져오기 [못 해요] 장면 DH1~DH5(AI 가 한 줄로 끝냄 · 다음에 · 다시 넘김 · 물음 · 말 없이 끝냄)만 돈다 — 하네스(가짜 서버 · 가짜 도우미 · 페이지)는
//  connect-hub-runtime.test.mjs 하나를 같이 쓴다(#6509). 그 파일 하나로는 CI 파일당 예산(45초 · run-tests --budget)을 넘어서 몫을 나눴다:
//  여기는 HUB_PART=decline 으로 그 파일을 부른다. DH6~DH11 · DHQ 는 connect-hub-decline-edge-runtime.test.mjs.
//  사양 · 엣지 표는 그 파일의 «(#6509) [못 해요] 뒤에도 차례가 멈추지 않는다» 절에 있다.
process.env.HUB_PART = "decline";
await import("./connect-hub-runtime.test.mjs");
