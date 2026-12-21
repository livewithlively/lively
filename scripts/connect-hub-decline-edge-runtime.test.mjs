// 가져오기 [못 해요] 장면 DH6~DH8(도우미가 닫힘 · 구독 오류 · 일하는 중)만 돈다 — DH9~DH11 · DHQ 는 connect-hub-decline-late-runtime.test.mjs(2026-12-21 · 이 몫이 CI 43~49초였다).
//
//  하네스는 connect-hub-runtime.test.mjs 하나를 같이 쓴다(#6509). CI 파일당 예산(45초) 때문에 DH 를 둘로 나눴다: 여기는 HUB_PART=decline-edge 로
//  그 파일을 부른다. DH1~DH5 는 connect-hub-decline-runtime.test.mjs. 사양 · 엣지 표는 그 파일의 «(#6509) [못 해요] 뒤에도 차례가 멈추지 않는다» 절에 있다.
process.env.HUB_PART = "decline-edge";
await import("./connect-hub-runtime.test.mjs");
