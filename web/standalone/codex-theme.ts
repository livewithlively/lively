// catalog.ts가 /theme에 지정하는 One Half Light·Dark. 구문 강조 밖의 xterm 기본색과
// 대화 화면에도 같은 색을 쓴다. 바탕 대비 4.5 미만인 글자색은 명도를 보정했다.
const LIGHT = {
  background: '#FAFAFA', foreground: '#383A42', cursor: '#3569D9', selectionBackground: '#D6E4FF',
  black: '#383A42', red: '#C54035', green: '#357B34', yellow: '#875D00',
  blue: '#3569D9', magenta: '#A626A4', cyan: '#006E9B', white: '#505965',
  brightBlack: '#57616D', brightRed: '#C54035', brightGreen: '#357B34', brightYellow: '#875D00',
  brightBlue: '#3569D9', brightMagenta: '#A626A4', brightCyan: '#006E9B', brightWhite: '#383A42',
};
const DARK = {
  background: '#282C34', foreground: '#DCDFE4', cursor: '#61AFEF', selectionBackground: '#454C5A',
  black: '#99A1AF', red: '#E5717B', green: '#98C379', yellow: '#E5C07B',
  blue: '#61AFEF', magenta: '#C678DD', cyan: '#56B6C2', white: '#DCDFE4',
  brightBlack: '#ABB2BF', brightRed: '#E5717B', brightGreen: '#98C379', brightYellow: '#E5C07B',
  brightBlue: '#61AFEF', brightMagenta: '#C678DD', brightCyan: '#56B6C2', brightWhite: '#FFFFFF',
};

export const codexTheme = (dark: boolean) => dark ? DARK : LIGHT;
export const CODEX_AUTO_NAME = '코덱스 기본 · One Half (앱 테마 따름)';
