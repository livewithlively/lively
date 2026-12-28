// 장면들이 함께 쓰는 값.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { existsSync } from 'node:fs';
import { here } from '../lib.mjs';

/** 홈에서 지시를 보내면 열리는 세션(fixtures/00-shell.mjs 의 NEW_SESSION_ID 와 같다). */
export const NEW_SESSION = 'box-haneul-kim-a1b2c3d4';
export const WORKING = 'box-haneul-kim-b2c3d4e5';
export const NEEDS = 'box-haneul-kim-c3d4e5f6';
export const DONE = 'box-haneul-kim-d4e5f6a7';

/** 터미널에 조금씩 흘려보낼 글자(fixtures/05-session.mjs 의 TERM_FLOW). 그 파일이 없으면 빈 것으로 둔다. */
const f = path.join(here, 'fixtures/05-session.mjs');
export const FLOW = existsSync(f) ? ((await import(pathToFileURL(f).href)).TERM_FLOW || {}) : {};

/** 사이드바의 그 세션 줄(누르는 단추)과 줄 전체. */
export const ROW = (id) => `.v2-app-inst[data-instance="sess:${id}"] .v2-app-inst-open`;
export const ROWBOX = (id) => `.v2-app-inst[data-instance="sess:${id}"]`;
