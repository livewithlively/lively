#!/usr/bin/env node
// 실행 순서·동시 실행 계약을 스레드 경로에서도 검증한다. W6b·W6c 는 프로세스 폴백 경계도 본다.
import { runWorkerParity } from "../testlib/run-custom-worker-parity.mjs";

runWorkerParity(new URL("./run-custom-order.test.mjs", import.meta.url));
