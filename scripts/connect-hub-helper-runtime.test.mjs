// 가져오기 연결 도우미의 창 장면(RA · RB · RC · RS — 뜨고 · 닫히고 · 다시 이어지는 때)과 도우미 닫기 장면(H1~H6)만 돈다 — 하네스는 connect-hub-runtime.test.mjs 하나를 같이 쓴다.
//  그 파일 하나로는 CI 파일당 예산(45초 · run-tests --budget)을 자주 넘어서 몫을 나눴다(#6509): 여기는 HUB_PART=helper 로 그 파일을 부른다.
//  사양 · 엣지 표는 그 파일 머리의 «연결 도우미의 창이 뜨고 · 닫히고 · 다시 이어지는 때» 절에 있다.
process.env.HUB_PART = "helper";
await import("./connect-hub-runtime.test.mjs");
