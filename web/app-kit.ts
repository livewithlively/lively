// app-kit.ts — 앱 화면이 함께 쓰는 부품(#6759). 앱은 `@lively/ui` 라는 이름으로만 가져온다.
//  기본 앱을 지을 때 그 이름을 이 파일로 잇는다(scripts/app-ui-build.mjs). 셸이 이미 받은 모듈을 그대로 쓰므로 같은 코드가 두 번 실리지 않는다.
//  화면 부품만 낸다. 셸 · 로그인이 있어야 도는 것은 app-shell.ts(`@lively/shell`)다. 앱을 옮기며 필요한 것을 한 줄씩 늘린다.
export { copyButton, copyText } from './lib/clipboard.js';
export { CTX_APP_NAME, CTX_OLD_NAMES, CTX_TAB } from './lib/ctx-names.js';   // 화면 이름
export { el, replaceKids, spin12, sv } from './lib/dom.js';
export { absTime, fmtNum, relTime } from './lib/format.js';
export { holdButton } from './lib/hold-run.js';
export { darkPair, hexToHsv, type Hsv, hsvToHex, normHex, tooLight } from './lib/icon-color.js';
export { appGlyphName, iconPath, ICONS } from './lib/icon-paths.js';
export { busy } from './lib/inplace.js';
export { countLiv } from './lib/liv-mark.js';
export { renderMarkdown, safeHref } from './lib/markdown.js';
export { liftOverAnchorLayer, closeOverlay, openOverlay, toast } from './lib/overlay.js';
export { fillSlide, fillWhere } from './lib/slide-mark.js';
export { touchOnly, touchText } from './lib/touch-only.js';
export { sayInto, sayNode, sayPlain } from './lib/say.js';
export { uiText } from './lib/uitext.js';
export { cardHead, errorNote, secretInput, secretRow } from './lib/widgets.js';
export { LIV_CARD, LIV_ROW, livMark, livSum, madeBy } from './liv-mark.js';
export { fmtSize } from './projects/files-format.js';
export { fileLabelThumb, folderThumb } from './projects/files-icons.js';
export { presetSvcKey, svcTile } from './svc-icons.js';
export { svcLogo } from './svc-logos.js';
export { promptDialog, confirmDialog, overlay, overlayBox, skeleton } from './ui-primitives.js';
export { guard, projIcon, rowCheck, sessDot, sessIcon, when, whenCell, whenMs } from './v2/bin-rows.js';
export { showRowMenu, type CtxRow, showCtxMenu } from './v2/ctx-menu.js';
export { appGlassIcon, builtinAppIcon } from './v2/glass-icon.js';
export { fitGrow, growText } from './v2/grow-text.js';
export { icon } from './v2/icons.js';
export { initDragRangeSelect } from './lib/drag-select.js';
export { setGlyph } from './lib/glyph-icon.js';
export { greetingAt } from './lib/greeting.js';
export { PHONE_MQ, phoneWidth } from './lib/phone-layout.js';
