// app-kit.ts — 앱 화면이 함께 쓰는 부품(#6759). 앱은 `@lively/ui` 라는 이름으로만 가져온다.
//  기본 앱을 지을 때 그 이름을 이 파일로 잇는다(scripts/app-ui-build.mjs). 셸이 이미 받은 모듈을 그대로 쓰므로 같은 코드가 두 번 실리지 않는다.
//  화면 부품만 낸다. 셸 · 로그인이 있어야 도는 것은 app-shell.ts(`@lively/shell`)다. 앱을 옮기며 필요한 것을 한 줄씩 늘린다.
export { copyButton, copyText } from './lib/clipboard.js';
export { CTX_OLD_NAMES } from './lib/ctx-names.js';   // 화면 이름 — 도움말이 읽는다
export { el, replaceKids, sv } from './lib/dom.js';
export { relTime } from './lib/format.js';
export { holdButton } from './lib/hold-run.js';
export { iconPath } from './lib/icon-paths.js';
export { renderMarkdown } from './lib/markdown.js';
export { toast } from './lib/overlay.js';
export { fillSlide, fillWhere } from './lib/slide-mark.js';
export { errorNote, secretInput } from './lib/widgets.js';
export { fmtSize } from './projects/files-format.js';
export { confirmDialog } from './ui-primitives.js';
export { guard, projIcon, rowCheck, sessDot, sessIcon, when, whenCell, whenMs } from './v2/bin-rows.js';
export { icon } from './v2/icons.js';
