// 지은 앱 화면(public/app/apps/<앱>/ui/main.js)의 타입 — 원본은 apps/ 에 있어 이 프로젝트가 컴파일하지 않는다(#6759). 앱 쪽이 규약을 지키는지는 apps/tsconfig.ui.json 이 본다.
declare module '*.css';
declare module '*/ui/main.js' {
  export const mount: import('./app-ui.js').AppUi['mount'];
  export const titleOf: import('./app-ui.js').AppUi['titleOf'];
}
