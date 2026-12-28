# 사용 가이드의 사진과 영상 찍기

사용 가이드(`apps/builtin/learn`)의 짧은 영상 여덟 편과 안내 영상 세 편을 만드는 도구입니다.
**실제 화면 코드**를 띄우고 서버 응답만 지어낸 예시 데이터로 주어서 찍습니다. 화면이 바뀌면 다시 돌리기만 하면 지금 화면으로 된 영상이 나옵니다.
실제 워크스페이스의 자료는 한 글자도 쓰지 않습니다. 제품 번들과 CI 에는 들어가지 않습니다.

| 파일 | 하는 일 |
|---|---|
| `mock-gateway.mjs` | 가짜 게이트웨이. `public/` 의 빌드 결과를 그대로 주고 `/api/ui/*` 는 `fixtures/` 가 답합니다. 터미널 화면의 글자도 흉내 냅니다 |
| `world.mjs` | 예시 워크스페이스 「온도커피」. 사람, 프로젝트, 세션, 지식, 자료가 여기에 있습니다. 전부 지어낸 것입니다 |
| `shapes.mjs` | 여러 화면이 함께 쓰는 목록 한 줄의 꼴 |
| `fixtures/*.mjs` | 화면별 응답. 파일 이름 순으로 읽고, 먼저 답한 처리기가 이깁니다 |
| `scenes/*.mjs` | 영상 한 편의 대본. 어디를 누르고 무슨 자막을 띄울지 적습니다 |
| `film.mjs` | 대본대로 화면을 움직이며 사진을 찍고, 커서와 확대와 자막을 얹어 mp4 로 굽습니다 |
| `slides.mjs` | 자막마다 한 장면으로 묶은 시간표를 만듭니다. 가이드의 단계 화면이 이 시간표대로 영상을 넘겨 보여 줍니다 |
| `stage.html` | 굽는 무대. 시각 t 의 그림을 그립니다(벽시계를 쓰지 않아 같은 대본은 늘 같은 영상입니다) |
| `snap.mjs` | 주소 몇 개를 사진으로 찍어 보는 확인 도구 |

## 다시 찍기

```sh
npm run build                              # 화면 빌드(public/). 세션 화면까지 쓰므로 전체 빌드를 돌립니다
cd scripts/guide-shots && npm install      # playwright-core, ffmpeg-static, pretendard (이 폴더에만 깝니다)
node film.mjs --all                        # 전부. public/media/guide/*.mp4 와 public/media/welcome-*.mp4
node film.mjs wiki                         # 한 편만
node film.mjs wiki --sheet                 # 굽지 않고 장면마다 한 장씩 모은 판(out/wiki/sheet.jpg). 대본을 고칠 때 먼저 봅니다
node film.mjs wiki --keep                  # 찍어 둔 사진을 다시 쓰고 굽기만 다시(자막이나 시간만 고쳤을 때)
```

필요한 것은 이 컴퓨터의 Google Chrome 입니다. 글꼴(Pretendard)과 ffmpeg 는 `npm install` 이 함께 받습니다.

찍은 뒤에는 `node scripts/guide-docs.test.mjs` 와 `node scripts/welcome-film.test.mjs` 를 돌립니다.
걸음에 적어 둔 영상 길이(`apps/builtin/learn/ui/guide-content.ts` 의 `clip.seconds`)가 실제와 3초 넘게 다르면 앞의 시험이 알려 줍니다.

## 고칠 때

- **화면이 바뀌어 대본의 단추를 못 찾으면** `film.mjs` 가 「화면에 없습니다: <선택자>」 로 멈춥니다. `scenes/` 의 그 줄을 지금 화면의 선택자로 고칩니다.
- **화면이 새 응답을 읽기 시작하면** 그 자리가 비어 보입니다. `node mock-gateway.mjs --port 4400` 을 띄워 화면을 열고 `http://127.0.0.1:4400/__unmocked` 에서 처리기 없이 지나간 요청을 본 뒤 `fixtures/` 에 답을 더합니다. 응답의 꼴은 화면 코드(`web/`, `apps/builtin/*/ui/`)와 서버 라우트(`src/`)에서 확인합니다.
- **예시 데이터**를 바꾸려면 `world.mjs` 를 고칩니다. 실제 회사, 사람, 자료의 이름을 넣지 않습니다.
- **단계 영상에는 자막을 굽지 않습니다.** 대본에 `captions: false` 를 주면 자막 없이 굽고, 자막 글과 시간을 `apps/builtin/learn/ui/clip-slides.ts` 에 적습니다. 가이드가 그 글을 영상 아래에 크게 보여 줍니다. 대본의 자막을 고치면 `node film.mjs <이름> --keep` 으로 다시 구워 시간표를 맞춥니다. 안내 영상 세 편(intro, tour, guide)은 영상 창에서 따로 틀기 때문에 자막을 굽습니다.
- **자막**은 합니다체로 짧게 씁니다. 화면에 보이는 이름과 단추 글자를 그대로 부릅니다. 가이드 본문(`guide-content.ts`)과 같은 말을 씁니다.
- 영상은 걸음 화면에서 작게 보입니다. 작은 글자를 읽어야 하는 장면은 `focus` 로 그 자리를 확대합니다.

## 대본 쓰는 법

`scenes/<이름>.mjs` 는 `export default { name, size, run(s) }` 를 냅니다. `s` 의 쓰임은 다음과 같습니다.

| 쓰임 | 뜻 |
|---|---|
| `s.open('#/주소')` | 화면을 엽니다 |
| `s.shot({ say, focus, spot, hold })` | 지금 화면을 `hold` 초 보여 줍니다. `say` 는 자막, `focus` 는 확대할 요소(`null` 이면 전체), `spot` 은 테두리를 두를 요소 |
| `s.point(선택자, { say })` | 커서를 그 요소로 옮깁니다 |
| `s.click(선택자, { say })` | 커서를 옮겨 누릅니다. 누른 뒤의 화면은 다음 줄이 찍습니다 |
| `s.type('글', { say })` | 글자를 칩니다 |
| `s.flow([함수...], { say })` | 화면을 바꾸는 일을 차례로 하며 한 장씩 찍습니다(AI 의 답이 흘러나오는 모습) |
| `s.term(세션 id, '글자')` | 터미널 화면에 글자를 더 흘려보냅니다 |
| `s.card({ kicker, title, sub })` | 글만 있는 제목 장면 |

자막(`say`)과 확대(`focus`)는 다시 주기 전까지 앞 장면의 것이 이어집니다.
