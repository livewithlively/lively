# 사용 가이드 (learn)

라이블리의 화면별 사용법과 용어를 보여 주는 앱입니다. 서버 코드는 없습니다.

- `lively-app.json` 이름, 권한, 주소(`#/learn`)
- `ui/main.ts` 화면 입구. `mount(root, lively)` 와 `titleOf(route)` 를 내보냅니다.
- `ui/app.ts` 세 칸 화면과 앱 안 이동, `ui/render.ts` 본문, `ui/figures.ts` 도식, `ui/search.ts` 찾기
- `ui/docs-content.ts` 원고. 화면이 바뀌면 같은 커밋에서 원고도 고치고 `DOC_AS_OF` 를 그날로 바꿉니다.
- `ui/guide.css` 스타일

원고의 규칙은 `scripts/guide-docs.test.mjs` 가 봅니다.
