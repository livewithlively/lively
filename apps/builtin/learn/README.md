# 사용 가이드 (learn)

처음 온 사람이 쉬운 것부터 따라 하며 배우는 앱입니다. 서버 코드는 없습니다.

갈래는 넷입니다. 주소가 곧 자리입니다.

| 갈래 | 주소 | 내용 |
|---|---|---|
| 시작하기 | `#/learn`, `#/learn/start/<단계>` | 짧은 단계 여덟 개. 단계마다 짧은 영상과 번호가 있는 순서, [직접 해 보기] |
| 원리 | `#/learn/how`, `#/learn/how/<원리>` | 뒤에서 일어나는 일과 그것이 왜 중요한지 |
| 앱 | `#/learn/apps?h=<앱>` | 앱마다 무엇을 하고 언제 여는지 |
| 설명서 | `#/learn/docs`, `#/learn/docs/<문서>?h=<절>` | 화면과 단추를 하나씩 적은 문서. 첫 화면에는 문 하나만 두고 찾기로 닿습니다 |

## 파일

- `lively-app.json` 이름, 권한, 주소(`#/learn`)
- `ui/main.ts` 화면 입구. `mount(root, lively)` 와 `titleOf(route)` 를 내보냅니다.
- `ui/app.ts` 머리 줄(갈래, 찾기)과 앱 안 이동. `ui/route.ts` 주소 풀기와 만들기
- `ui/home.ts` 첫 화면, `ui/lesson.ts` 단계, `ui/pages.ts` 원리와 앱, `ui/manual.ts` 설명서
- `ui/guide-content.ts` 단계, 원리, 앱 카드, 하고 싶은 일의 원고
- `ui/docs-content.ts` 설명서 원고. 화면이 바뀌면 같은 커밋에서 원고도 고치고 `DOC_AS_OF` 를 그날로 바꿉니다.
- `ui/render.ts` 본문 그리기, `ui/figures.ts` 도식, `ui/media.ts` 짧은 영상, `ui/search.ts` 찾기, `ui/progress.ts` 마친 단계(이 브라우저에만 남깁니다)
- `ui/guide.css` 스타일

## 영상

단계의 짧은 영상(`public/media/guide/<이름>.mp4`)과 안내 영상 세 편(`public/media/welcome-*.mp4`)은
`scripts/guide-shots/` 가 실제 화면을 예시 데이터로 띄워 찍습니다. 화면이 바뀌면 그 폴더의 안내대로 다시 찍습니다.

## 시험

원고와 주소, 찾기, 화면 이동, 화면 폭의 규칙은 `scripts/guide-docs.test.mjs` 가 봅니다.
앱 카드의 이름과 주소가 제품의 앱 목록과 달라지면 그 시험이 알려 줍니다.
