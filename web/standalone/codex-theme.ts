// 두 화면이 같은 값을 사용한다. 단독 터미널과 앱에서 각각 빌드하므로 브라우저 의존성을 두지 않는다.
const LIGHT = {
  background: '#FFFFFF', foreground: '#1F2328', cursor: '#1557BF', selectionBackground: '#CDE3FF',
  black: '#191D23', red: '#B42338', green: '#116A48', yellow: '#875500',
  blue: '#1557BF', magenta: '#7840AB', cyan: '#076975', white: '#505965',
  brightBlack: '#57616D', brightRed: '#C0273E', brightGreen: '#08764C', brightYellow: '#925900',
  brightBlue: '#185BC4', brightMagenta: '#8740B2', brightCyan: '#08717F', brightWhite: '#1F2328',
};
const DARK = {
  background: '#151619', foreground: '#E8E9EC', cursor: '#89B9FF', selectionBackground: '#2F4666',
  black: '#8D96A0', red: '#FF8991', green: '#71DCAA', yellow: '#EDC575',
  blue: '#89B9FF', magenta: '#CAA4FF', cyan: '#75D7E0', white: '#D3D7DD',
  brightBlack: '#A3ABB5', brightRed: '#FFA2A8', brightGreen: '#89EBBE', brightYellow: '#FFD589',
  brightBlue: '#A3C9FF', brightMagenta: '#DCBBFF', brightCyan: '#9AEAF2', brightWhite: '#F7F8FA',
};

export const codexTheme = (dark: boolean) => dark ? DARK : LIGHT;
export const CODEX_AUTO_NAME = '코덱스 기본 · 앱 테마 따름';
