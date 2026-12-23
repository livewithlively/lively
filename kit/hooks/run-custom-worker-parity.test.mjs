#!/usr/bin/env node
// 결정 전파·무결성·이벤트별 계약을 스레드 경로에서도 검증한다(#5034).
import { runWorkerParity } from "../testlib/run-custom-worker-parity.mjs";

runWorkerParity(new URL("./run-custom.test.mjs", import.meta.url));
