// 가져오기 [못 해요] 장면 DH9~DH11 · DHQ(말로 물음 · 첫 읽기 전 · 옛 띠 · 물음표 판정)만 돈다 —
//  하네스는 connect-hub-runtime.test.mjs 하나를 같이 쓴다(#6509). decline-edge 몫(DH6~DH11 · DHQ)이 CI 파일당 예산(45초)을 넘나들어(43~49초 · 2026-12-21)
//  둘로 나눴다: 여기는 HUB_PART=decline-late 로 그 파일을 부른다. DH1~DH5 는 connect-hub-decline-runtime.test.mjs · DH6~DH8 은 connect-hub-decline-edge-runtime.test.mjs.
process.env.HUB_PART = "decline-late";
await import("./connect-hub-runtime.test.mjs");
