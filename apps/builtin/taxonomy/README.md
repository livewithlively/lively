# 분류체계 (taxonomy)

지식과 프로젝트가 붙는 분류를 한눈에 보고 고치는 화면입니다. 서버 코드는 코어에 있습니다.

앱 목록에는 서지 않습니다. 위키의 한 화면(「분류 편집」)이고, 위키 사이드바의 [편집]과 프로젝트 리스트 설정의 「분류 고치기」로 엽니다(#6689). 코드는 다른 기본 앱과 같은 모양으로 이 폴더에 둡니다.

- `lively-app.json` 이름과 주소(`#/taxonomy`)
- `ui/main.ts` 화면 입구, `ui/app.ts` 전체 지도 · 손볼 것 · 분류 하나, `ui/side.ts` 사이드바, `ui/taxonomy.css` 이 앱만 쓰는 스타일
- `ui/map.ts` 세고 늘어놓는 규칙. 화면 없이 시험합니다(`scripts/taxonomy-app.test.mjs`)
- `ui/loader.ts` 화면과 사이드바가 함께 쓰는 자료를 언제 다시 받는가(`scripts/taxonomy-load.test.mjs`)

분류 폼은 클래식 화면도 쓰므로 셸에 있습니다(`@lively/shell` 의 `openCategoryForm`).
