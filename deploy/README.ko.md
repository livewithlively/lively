# Lively 배포 (셀프호스트)

*[English](README.md)*

운영자가 **코드 없이** 한 호스트에 올리는 패키징. Linux·macOS 양쪽을 지원한다.

## 토폴로지 — Option 2 (store=도커 / gateway=네이티브)

```
 ┌─ 호스트(EC2 Linux · 또는 Mac) ───────────────────────────────────┐
 │                                                                   │
 │   gateway (네이티브: systemd | launchd)                           │
 │     · MCP(/mcp) · 웹UI(/ui) · 전달(/install) · 중앙박스(웹터미널)  │
 │     · node dist/index.js  ←─ .env                                  │
 │            │ localhost:5432                                        │
 │            ▼                                                       │
 │   store (docker compose)                                          │
 │     · items-db = pgvector/pgvector:pg18  (지식·v6·도메인맵)        │
 │     · embeddings = Ollama (선택, profile)                          │
 │                                                                   │
 │   docker (호스트)  ←─ 중앙박스 세션이 그대로 사용(DinD 없음)        │
 └───────────────────────────────────────────────────────────────────┘
```

**왜 게이트웨이는 네이티브인가:** 게이트웨이가 중앙박스(웹터미널) 세션을 *프로세스 안에서* tmux/PTY 로 띄운다.
게이트웨이를 컨테이너에 넣으면 그 세션도 컨테이너 안 → 팀 레포 빌드/`docker compose` 가 **DinD 함정**에 빠진다.
네이티브로 두면 세션이 호스트 docker 를 그대로 쓴다. (근거: `knowledge_get central-box-design`)

> full-docker(게이트웨이까지 컨테이너 = Option 1)는 `docker compose --profile gateway up` 로 미리보기 가능하지만,
> 중앙박스를 쓰려면 러너 분리가 선행돼야 한다(추후).

## 한 줄 설치 (bootstrap.sh) — "코드 없이"

`bootstrap.sh` 가 **코드 획득 → install.sh** 를 한 번에 한다. 운영자는 소스·git clone·빌드 없이 한 줄:

```bash
curl -fsSL https://raw.githubusercontent.com/livewithlively/lively/main/deploy/bootstrap.sh | PUBLIC_URL=http://<host>:8080 BOOTSTRAP_ADMIN_EMAIL=you@org.com ORG_DOMAIN=org.com bash
```

### 구조 — 코드 획득(교체 가능) ↔ 설치(전달 방식 무관)

```
 bootstrap.sh ─ 코드 획득 ──────────────────┐       install.sh ─ 설치(코드가 어떻게 왔는지 모름)
   온라인 : git clone | LIVELY_CODE_URL(tgz) │  →    1 deps  2 .env  3 store  4 build
   오프라인: LIVELY_BUNDLE(로컬 tgz)          │        5 service  6 bootstrap  7 kit
   → APP_DIR 에 풀고 install.sh 실행 ─────────┘       (OFFLINE=1 이면 네트워크 단계 스킵)
```

**설치 로직(install.sh)은 전달 방식과 무관** → 코드 획득만 바꾸면 온라인↔오프라인 전환(install.sh 무수정).

| | 온라인 (기본, 지금) | 오프라인 (에어갭 — 구조만, 번들 CI 는 추후) |
|---|---|---|
| 코드 획득 | `git clone` / `LIVELY_CODE_URL` tgz | `LIVELY_BUNDLE` 로컬 tgz |
| node·deps | install.sh 가 설치 + `npm ci`(릴리스 번들은 `--omit=dev`, node-pty 자동) | 번들에 node_modules 동봉 → `OFFLINE=1` 이 `npm ci` 스킵 |
| 인터넷 | 필요(npm·nodejs·github) | 불필요 |
| 아티팩트 | 작음(코드만) | 큼(node_modules·dist·런타임 동봉) |

- **지금 = 온라인.** 오프라인은 **플래그(`LIVELY_BUNDLE` + `OFFLINE=1`)로 이미 분기**돼 있다 — 남은 건 *살찐 번들(node_modules 동봉)을 굽는 CI* 뿐(에어갭 설치 수요가 생기면 추가).
- **private 레포** 다운로드: `LIVELY_CODE_TOKEN`(Bearer) 추가. 공개(OSS) 레포면 토큰 불요(`git clone` 기본).
- 코드만 받고 검증: `LIVELY_FETCH_ONLY=1`.

### 릴리스 발행 (메인테이너 — 태그 푸쉬)

`.github/workflows/release.yml` 가 **`vX.Y.Z` 태그 푸쉬 시 자동**으로: 빌드 → `lively.tgz`(dist+public+kit+deploy+docker-compose.yml+package*+apps/builtin+운영 스크립트 일부, 소스·node_modules 미포함 = arch 무관) → GitHub Release 발행.

```bash
git tag v0.1.0 && git push origin v0.1.0     # → Actions 가 Release v0.1.0 + 에셋(lively.tgz) 발행
```

그러면 운영자는 버전만 주면 됨 — bootstrap 이 에셋 URL 을 자동 구성:
```bash
curl -fsSL https://raw.githubusercontent.com/livewithlively/lively/main/deploy/bootstrap.sh | LIVELY_VERSION=latest PUBLIC_URL=… BOOTSTRAP_ADMIN_EMAIL=… bash
```
(공개 레포라 토큰 불요. private 포크의 릴리스를 받을 때만 `LIVELY_CODE_TOKEN`(Bearer) — 그때 bootstrap 은 GitHub API 에셋 엔드포인트로 받는다.)

#### 같은 태그가 **데스크톱 앱도** 낸다 — 그리고 그건 오래 걸린다

`release-desktop.yml` 도 같은 `v*` 태그에 걸려 mac/win/linux 앱을 만들어 **같은 릴리스에 붙인다**. 즉 태그 하나 = 서버 번들 + 데스크톱 앱.

⚠ **맥 잡이 긴 축이다.** universal(x64+arm64 합본)이라 두 arch 를 만들어 합친다.
실측 v0.1.355(합본 전): mac 4분 · win 1분 · linux 0분(매트릭스 병렬). 합본 뒤로는 **맥만 대략 2배**를 잡아라.
맥이 universal 이어야 하는 이유는 `release-desktop.yml` 머리말 참조 — 온보딩 «앱 받기» 가 arch 를 가릴 수 없다.

★ **기다릴 거면 blocking 하지 마라.** 사람이든 AI 든 태그를 밀어 놓고 그 앞에 앉아 있을 이유가 없다.
푸시하고 **다른 일을 하다가** 완료를 통지로 받아라. 검증도 릴리스가 끝난 뒤 한 번이면 된다.

```bash
git tag -a v0.1.1 -m "…" && git push origin v0.1.1
# ↓ 완료될 때까지 백그라운드로 기다리고(턴을 붙잡지 않는다), 끝나면 결과만 본다
#   AI 라면 Bash(run_in_background: true) 로 — foreground 의 sleep 루프는 그 시간만큼 대화를 막는다
until [ "$(gh run list --limit 20 --json headBranch,status         --jq '[.[]|select(.headBranch=="v0.1.1")|select(.status!="completed")]|length')" = 0 ]; do sleep 60; done
gh release view v0.1.1 --json assets --jq '.assets[].name'
```

발행 뒤 확인할 것 둘:
- **온보딩 [앱 받기]** 는 코드에 버전이 안 박혀 있고 `releases/latest` 를 그때그때 묻는다 → 새 릴리스가 자동으로 최신이 된다(배포 불요). 단 `latest` 는 **draft·prerelease 를 건너뛴다**.
- **자동 업데이트**는 `latest-mac.yml` 의 `version:` 이 새 값인지 본다. 태그가 `desktop/package.json` 의 version 을 덮어쓰지 못하면 업데이터가 영원히 "이미 최신"으로 판정한다.

## 최초 설치 (새 박스 — install.sh)

> 전체 흐름: 코드 전달(릴리스 번들 `lively.tgz` — [빠른 시작](../README.ko.md#빠른-시작-셀프호스트) — 또는 rsync·git clone) → 아래 `install.sh` → `claude` 로그인.
> EC2 라면 그 앞에 인프라 프로비저닝(`terraform apply` 등)이 온다. (인프라·rsync 명령은 각 조직의 인프라 레포 문서를 참조하세요.)

```bash
# 호스트에서 (코드가 이미 와 있는 상태)
PUBLIC_URL=http://<host>:8080 BOOTSTRAP_ADMIN_EMAIL=you@org.com ORG_DOMAIN=org.com \
  bash deploy/install.sh
```

`install.sh` 가 OS 를 감지해 7단계를 수행한다(전부 멱등·비파괴):

| 단계 | 내용 |
|---|---|
| 1 의존성 | docker · node22 · tmux · build-deps · Claude Code (`deploy/<os>/provision.sh`). mac 은 Homebrew 와 Docker(Docker Desktop 또는 colima)가 먼저 있어야 한다 |
| 2 .env | 없으면 시크릿(`openssl rand`) 자동 생성 — **있으면 보존** |
| 3 store | `docker compose up -d --wait items-db` (pgvector, 127.0.0.1 바인딩) |
| 4 빌드 | 소스 배포(git clone·rsync)면 `npm ci && npm run build`. 릴리스 번들(`dist` 동봉·`src` 없음)이면 빌드 생략, `npm ci --omit=dev` 만 |
| 5 서비스+TLS | (Linux) 메모리 안전장치 — swap 이 없으면 swap 파일 생성 + earlyoom (`LIVELY_SWAP_SIZE`, 기본 8G · `LIVELY_MEM_SAFETY=off` 로 생략) → systemd(Linux) / launchd(Mac) 등록·기동 + `/healthz`(listen) + **`/readyz` `schema=ready` 대기**(스키마 자가 마이그레이션·첫 부팅 자가 재기동까지) + `LIVELY_DOMAIN` 있으면 Caddy 자동 HTTPS |
| 6 부트스트랩 | 첫 관리자(웹 세션 로그인 계정) · 익명 baseline · 기본 커넥터 시드 — `deploy/bootstrap-*.mjs` (⚠ 준비 대기 뒤에 · 스키마 미준비면 ≤60s 자체 재시도). **하나라도 실패하면 요약에 ✗ 로 나오고 install.sh 가 비-0 으로 끝난다** — 게이트웨이는 떠 있으니 ✗ 항목의 명령만 재실행하면 된다 |
| 7 서버 AI + 중앙박스 키트 | (Linux) 서버에서 띄울 AI 넷(클로드·챗GPT·제미나이·그록) 중 없는 것을 깐다 — 실패는 경고(아래 «서버 AI 프로그램») → 호스트 claude 에 lively 설치(MCP+훅+컨텍스트) — `deploy/install-kit.sh`. **웹터미널 세션이 맥락 CRUD 가능해짐.** |

환경변수: `LIVELY_DOMAIN`(설정 시 자동 HTTPS — 아래 [TLS](#tls-자동-https--caddy)) · `PUBLIC_URL` · `BOOTSTRAP_ADMIN_EMAIL`
· `BOOTSTRAP_ADMIN_PASSWORD`(생략 시 랜덤) · `ORG_DOMAIN` · `WITH_EMBEDDINGS=1`(임베딩 사이드카+provider=http+설치 말미 백필까지 e2e — t4g.large+ 권장) · `FORCE=1`(기존 :8080 감지 무시).

## 임베딩(벡터검색 #172) 켜기

기본 off(검색 = grep 폴백). provider 를 켜면 게이트웨이가 미임베딩분(**기존 지식 포함**)을 자동 백필 스윕으로 채운다(부팅 30초 뒤·10분 주기·커넥터 동기화 뒤 — #669, 관리 화면에서 일시중지 가능). 아래 경로는 그 주기를 기다리지 않고 **기존 지식 백필**까지 바로 돌린다.

- **기존 박스 한 방:** `bash deploy/enable-embeddings.sh` — 로컬 Ollama 사이드카(bge-m3) 기동 + 모델 pull 완료 대기 → `.env` `EMBEDDINGS_PROVIDER=http` → 게이트웨이 재시작 → 기존 지식 백필(약 5분, 남은 것은 게이트웨이가 이어서 채운다). 백필이 실패하면 exit 1 로 끝나고 `.env` 설정은 그대로 남는다. 4GB 박스는 RAM 가드로 중단(→ 업사이즈 / 외부 엔드포인트 / `FORCE=1`).
  - 외부 엔드포인트(사이드카 없이): `EMBEDDINGS_BASE_URL=<host> EMBEDDINGS_MODEL=<m> [EMBEDDINGS_AUTH_ENV=<키담은env이름>] bash deploy/enable-embeddings.sh --external`
- **웹 UI(관리자):** [수집 · 증류 ▸ AI 주입기 설정] 의 ‘의미 검색 (임베딩)’ 섹션 — provider/base_url/model/dim 저장(무재시작) + [기존 지식 임베딩(백필)] 버튼(진행 표시) + 자동 백필 일시중지/재개.
- **처음부터:** `WITH_EMBEDDINGS=1 bash deploy/install.sh`.

끄기: `bash deploy/disable-embeddings.sh`(provider off + 사이드카 down — 벡터 데이터는 보존). 모델 스왑: `EMBEDDINGS_MODEL` 변경 후 `node --env-file-if-exists=.env scripts/backfill-embeddings.mjs --model-changed`(차원이 다르면 `--all`).

## 업데이트 (기존 박스 — update.sh)

최초 설치와 다르다: **의존성·`.env`·데이터(볼륨)·claude 인증·관리자/baseline 은 그대로 두고 코드를 갱신**한다(서비스 유닛은 템플릿에서 다시 렌더하되 서비스 유저는 유지).
부트스트랩(관리자·baseline)은 멱등이라 재실행 불요(기본 커넥터 시드만 다시 돌아 새 기본 커넥터를 받는다). 스키마는 게이트웨이 부팅(재시작) 시 자가 마이그레이션.

```bash
# 1) 새 코드 전달 — operator 머신의 '깨끗한 main' 에서 rsync (WIP 섞지 말 것: git clone 또는 worktree at origin/main).
rsync -az --delete \
  --exclude node_modules --exclude .git --exclude dist --exclude logs \
  --exclude backups --exclude '.env*' --exclude '*.bak*' --exclude var/repos \
  -e "ssh -i ~/.ssh/<key>" <clean-main>/  ubuntu@<host>:<APP_DIR>/

# 2) 박스에서 반영 — 빌드 → store 멱등 → 재시작 → healthz. kit/ 가 바뀌었으면 --kit.
ssh -i ~/.ssh/<key> ubuntu@<host> 'cd <APP_DIR> && bash deploy/update.sh --kit'
```

> `<APP_DIR>` = 그 박스의 실제 설치 경로. [빠른 시작](../README.ko.md#빠른-시작-셀프호스트)대로 설치했으면 `/opt/lively`, `bootstrap.sh` 기본값은 `~/lively`(`LIVELY_APP_DIR`), **레포명 전환 전에 설치된 박스는
> `~/context-ontology` 그대로다**(아래 참조 — 디렉터리는 옮기지 않는다).

| | 최초 설치 (`install.sh`) | 업데이트 (`update.sh`) |
|---|---|---|
| 의존성(docker·node·tmux·claude) | 설치 | 건드리지 않음 |
| 서버 AI 넷(클로드·챗GPT·제미나이·그록, Linux) | 없는 것만 설치 | 없는 것만 설치(재시작 뒤) — 있는 것은 새 판으로 올리지 않음 |
| `.env`·시크릿 | 없으면 생성 | 보존 |
| store(pgvector) | 생성 | 멱등 반영(이미지/compose 변경만) |
| 메모리 안전장치(Linux swap·earlyoom) | 설정 | 멱등 재적용(기존 설정 존중) |
| 빌드·서비스 | 등록·기동 | 빌드 후 유닛 재렌더(유저 유지) + **재시작** |
| 첫 관리자·baseline | 시드 | 건너뜀(멱등·이미 존재) |
| 기본 커넥터 | 시드 | 없는 것만 시드(기존 보존) |
| 중앙박스 키트 | 설치 | `--kit` 일 때만 갱신 |

- **빌드 실패 시**: `update.sh` 가 재시작 전에 중단 → 기존 게이트웨이 계속 가동(다운 없음).
- **롤백**: 이전 main 커밋을 rsync 후 다시 `update.sh`.
- **git clone 박스**라면 1) 대신 `git pull` 후 `update.sh`.
- **릴리스 번들 박스**(`lively.tgz` 로 설치)라면 1) 대신 새 번들을 `<APP_DIR>` 에 풀고(`curl -fsSL https://github.com/livewithlively/lively/releases/latest/download/lively.tgz | tar -xz -C <APP_DIR>` — `.env`·데이터는 번들에 없어 보존) `update.sh` — 빌드 없이 `npm ci --omit=dev` 만 돈다.
- ⚠ **blue-green 박스에서는 `update.sh` 가 거부한다** — 그 박스의 배포 경로는 `deploy-release.sh` 다(바로 아래 절).

## 무중단 배포 (blue-green) — **opt-in · AWS ALB 앞단 전용**

기본 배포(`update.sh`)는 게이트웨이를 **제자리에서 재시작**하므로 수 초의 다운타임이 있다. 게이트웨이가
웹터미널 PTY/tmux 를 프로세스 안에 들고 있어, 조직 전원 + 세션 MCP 가 붙는 라이브 표면에서는 그 순단이
문제가 된다. blue-green 은 **한 박스 안에서 두 색(blue/green)을 번갈아 띄워** 그 순단을 없앤다.

### 적용 범위 — 아무 셀프호스트 박스에나 켜는 기능이 아니다

| 전제 | 내용 |
|---|---|
| OS | Linux/systemd 전용(mac 은 단일 launchd — 스크립트가 `die` 한다) |
| 앞단 | **AWS ALB 가 인스턴스 타깃에 직결**돼 있어야 한다. flip primitive 자체가 *ALB 타깃 그룹의 타깃 포트 스왑*이라, `--tg-arn` 없이는 실행되지 않는다(Caddy·nginx·traefik 앞단은 지원 대상 아님) |
| TG 설정 | 헬스체크가 `traffic-port` 여야 한다(고정 포트면 포트별 판정이 성립하지 않아 flip 후 전면 outage). 진입 전 preflight 로 단언하고, 아니면 중단한다 |
| ALB idle timeout | 게이트웨이는 놀고 있는 연결을 65초 유지해 ALB 기본 idle timeout(60초)보다 길다. ALB idle timeout 을 60초보다 늘렸다면 `LIVELY_HTTP_KEEPALIVE_MS` 를 그보다 크게 준다 — 아니면 게이트웨이가 막 닫은 연결을 ALB 가 재사용할 때 간헐적으로 502 가 난다 |
| IAM | 박스 instance role 에 해당 TG 한정 `elbv2:RegisterTargets` · `DeregisterTargets` · `DescribeTargetHealth` · `DescribeTargetGroups` |
| 릴리스 | 배포할 코드(dist + node_modules)가 **이미 준비된 디렉터리**로 박스에 있어야 한다. 릴리스 디렉터리를 만드는 일(빌드·전달)은 이 스크립트 밖이다 |

즉 이 모드는 **Lively 를 AWS ALB 뒤에서 운영하는 배포에 한정된 opt-in 경로**다. 흡수를 돌리지 않은 박스는
아무 영향을 받지 않는다(레이아웃도, 유닛도 생기지 않는다).

### 토폴로지

```
ALB:443 ─▶ 인스턴스 타깃 (blue:8081 | green:8082)     flip = ALB 타깃 포트 스왑
localhost:8080 ─▶ loopback alias ─▶ 현재 active color   세션 클라 핀(~/.lively/gateway-url)의 고정 진입점
```

`:8080` 은 flip pool 에서 빠져 **loopback alias 전용**이 된다(`systemd-socket-proxyd`). 세션이 핀해 둔
`localhost:8080` 이 포트가 바뀌어도 계속 현재 active 를 향하게 하려는 것 — 이게 없으면 flip 이 전 세션의
재연결을 끊는다(2026-08-03 실제 사고).

### 레이아웃 (`${LIVELY_ROOT:-/opt/lively}`)

```
releases/<id>/            릴리스별 코드(dist·node_modules)
shared/{.env,data}        공유 상태(배포마다 보존). items-db 는 docker named volume 이라 애초에 이 밖
logs/gateway-<color>.log  공유 로그      color-env/<color>.env   per-color PORT
<color> → releases/<id>   color→릴리스   active-color            상태파일(blue|green)
current / previous        편의 심볼릭(previous = 즉시 롤백 대상)
```

### 절차

```bash
# ① 1회성 흡수 — 기존 단일유닛 설치를 blue-green 레이아웃으로. 백업 먼저, flip 안 함(구 유닛이 계속 서빙).
bash deploy/migrate-to-bluegreen.sh              # 계획만(dry-run)
bash deploy/migrate-to-bluegreen.sh --confirm

# ② 이후 매 배포 — idle color 에 올려 로컬 /readyz 통과 후에만 ALB flip.
bash deploy/deploy-release.sh --release <준비된 릴리스 dir> --tg-arn <ALB 타깃그룹 ARN>

# ③ 롤백 — previous 로 같은 명령을 재실행(재빌드 없이 수 초).
bash deploy/deploy-release.sh --release "$LIVELY_ROOT/previous" --tg-arn <ALB 타깃그룹 ARN>
```

**롤백 안전 불변식**: ALB register(+healthy 확인)가 구 포트 deregister보다 **먼저**, active-color 커밋은
deregister 성공 **뒤**, old 유닛 stop 이 **맨 마지막**. 어느 단계에서 실패하든 old color 가 계속 서빙한다
(= flip 을 안 하는 것이 곧 자동 롤백). 순수 결정 로직은 `deploy/lib/bluegreen.sh`, 계약은
`deploy/bluegreen-logic.test.mjs` 가 락한다.

### 무중단의 실제 범위 (과장하지 않기)

| 경로 | 보장 |
|---|---|
| ALB → HTTP·MCP | 무중단. 두 포트가 겹치는 구간이 있고 구 포트는 ALB dereg delay(기본 300s) 동안 draining |
| 웹터미널 WS | **끊긴다 → 재접속.** tmux 세션은 `KillMode=process` 로 살아남아 그대로 re-attach |
| `localhost:8080` 핀 | 새 연결은 무중단(socket 은 상시 listen). flip 순간의 **in-flight 연결은 끊긴다**(forwarder 재지정 = 프록시 재시작) |
| `--drain-seconds`(기본 5) | old 유닛을 5초 뒤 정지한다 — ALB 의 300s draining 보다 훨씬 짧다. 긴 커넥션을 온전히 흘리려면 `--keep-old` 로 남기고 나중에 수동 정지(대신 그동안 게이트웨이 2개 = 메모리 2배) |

### 서비스 이름 전환 (레포명 `lively` 로 바뀐 뒤 첫 업데이트)

레포명이 `context-ontology` → `lively` 로 바뀌면서 서비스 이름도 함께 바뀌었다.
**기존 박스는 `update.sh` 를 한 번 돌리면 자동 전환된다 — 손으로 할 일은 없다.**

| | 이전 | 이후 |
|---|---|---|
| systemd 유닛 | `context-ontology-gateway` | **`lively-gateway`** |
| launchd label (mac) | `io.lvly.context-ontology` | **`io.lvly.lively`** |
| 릴리스 에셋 | `context-ontology.tgz` | **`lively.tgz`** |
| 설치 디렉터리(`APP_DIR`) | — | **그대로 둔다** |
| docker compose 프로젝트명 | — | **그대로 둔다** |

`update.sh` 가 자동으로 하는 일:

1. 구 유닛에서 서비스 유저(`User=`)를 **승계**한다(비격리 박스의 유저가 바뀌지 않게).
2. 구 유닛을 `disable --now` → 유닛 파일 삭제 → `daemon-reload`.
3. 새 이름으로 유닛을 렌더하고 `enable` + `restart` → `/healthz` 확인.

**디렉터리와 compose 프로젝트명을 일부러 안 바꾸는 이유**: 설치 디렉터리를 옮기면 진행 중인 tmux 세션·로그
append 경로가 끊긴다. compose 프로젝트명을 바꾸면 named volume 이름(`<프로젝트>_items-db-data`)이 달라져
**items-db 가 빈 DB 로 새로 생성된다**(지식·프로젝트 데이터 유실). 둘 다 이름만 다를 뿐 동작에 영향이 없으므로
그대로 두는 편이 안전하다.

전환 확인:

```bash
systemctl status lively-gateway                      # active (running)
systemctl list-unit-files | grep context-ontology    # 아무것도 안 나와야 정상
curl -fsS localhost:8080/healthz                     # {"ok":true}  — liveness(listen). 스키마 완료 신호가 아니다
curl -s localhost:8080/readyz | grep -o '"schema":"[a-z]*"'   # "schema":"ready" — 마이그레이션·시딩 완료(pending/restarting 이면 503)
journalctl -u lively-gateway -n 50 --no-pager     # 유닛 시작·정지 기록(게이트웨이 출력은 logs/gateway.log)
```

⚠ 전환 중 게이트웨이가 잠깐 멈춘다(구 유닛 stop → 신규 start). tmux 세션은 `KillMode=process` 라 살아남고,
재시작 뒤 웹터미널에서 그대로 re-attach 된다.

## TLS (자동 HTTPS — Caddy)

**`LIVELY_DOMAIN` 하나면 끝.** 설정하면 `install.sh`(5단계)가 Caddy 리버스 프록시(profile=proxy)를 띄워
**Let's Encrypt 인증서를 자동 발급·갱신**하고 `:443` 을 종단해 네이티브 게이트웨이(`localhost:8080`)로 프록시한다.
`PUBLIC_URL` 은 자동으로 `https://도메인` 이 되고(→ 세션 쿠키 `Secure`), HTTP→HTTPS 리다이렉트·WebSocket(웹터미널)은 Caddy 가 투명 처리한다.

```bash
# 최초 설치부터 HTTPS로 (도메인 A레코드가 이 호스트를 향해야 발급됨)
LIVELY_DOMAIN=gw.org.com BOOTSTRAP_ADMIN_EMAIL=you@org.com ORG_DOMAIN=org.com \
  bash deploy/install.sh
```

**기존 박스에 TLS 추가:** `.env` 에 `LIVELY_DOMAIN=gw.org.com` 한 줄 추가(필요 시 `PUBLIC_URL=https://gw.org.com` 도) → `bash deploy/update.sh`. `proxy_up` 이 Caddy 를 기동한다.

- **전제:** 도메인의 A(또는 AAAA) 레코드가 이 호스트 공인 IP 를 향해야 한다(ACME HTTP-01). 방화벽/SG 는 `80`·`443` 개방. `8080` 직접 공개는 불필요(SG 로 차단, 디버그는 `ssh -L 8080:localhost:8080`).
- **인증서 영속:** `caddy-data` 볼륨(ACME 계정·인증서). 삭제 시 재발급(Let's Encrypt rate-limit 주의).
- **도메인 없이(IP만):** `LIVELY_DOMAIN` 을 비우면 프록시 없음 — `:8080` 직접(신뢰 IP 로 SG 제한) 또는 SSH 터널. Let's Encrypt 는 IP 인증서를 발급하지 않으므로 공개 서비스엔 도메인 필요.
- **커스텀 프록시/사내 CA:** `deploy/Caddyfile` 을 수정하거나, 별도 프록시(nginx 등)를 `localhost:8080` 앞단에 두면 된다.
  - ⚠ **긴 요청 타임아웃 필수(nginx 등):** 프로젝트 레포 provision(`POST /api/ui/v6/projects/:id/provision`)은
    `async:true` 로 부르지 않으면(그때는 시작만 하고 202 로 즉답 — #1180) 박스에서 `git clone`/`fetch`/`worktree`(내부 예산 180s/op)를 **동기로** 수행한다. nginx 기본 `proxy_read_timeout`(60s)
    으로는 최초 클론·느린 네트워크에서 응답 전에 끊겨 **504 Gateway Time-out** 이 난다(백엔드 git 은 계속 진행 → 재시도 시 성공).
    앞단 프록시에 넉넉한 타임아웃을 준다. Caddy 는 기본 무제한이라 무관, nginx 라면:
    ```nginx
    # provision 등 장시간 git 작업 경로에만 넉넉히(스코프 권장)
    location /api/ui/v6/ {
        proxy_pass http://127.0.0.1:8080;
        proxy_read_timeout    600s;
        proxy_send_timeout    600s;
        proxy_connect_timeout 60s;
        # WebSocket Upgrade 통과 — 웹터미널(xterm)의 WS 는 /terminal/ws 라 이 location 밖이다:
        #  그 경로를 받는 location(보통 /)에도 아래 세 줄을 둔다
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
    }
    ```
    적용: 위 블록을 server{} 안에 추가 → `nginx -t && nginx -s reload`. (비동기 모드는 #1180 에서 들어갔다 — 동기 호출 경로에만 이 타임아웃이 필요하다.)

## 중앙박스 키트 (왜 호스트에도 까나)

게이트웨이의 **중앙박스(웹터미널) 세션은 이 호스트에서 claude 를 돌린다.** 그 세션이 lively MCP 로 조직 맥락을
CRUD 하려면, 멤버 로컬 PC 처럼 **호스트의 claude 에도 lively 키트가 깔려 있어야 한다.** 그래서 설치 7단계에
`install-kit.sh` 를 포함한다(멤버 로컬 설치와 동일 end-state, 단 gateway=localhost·OS무관 경로).

- 멤버는 `curl <게이트웨이>/cli | sh` → lively CLI 로 깐다. 중앙박스는 토큰·경로가 달라 `install-kit.sh` 가
  게이트웨이 `/install` 번들의 OS-무관 설치 엔진(`setup/user-install.mjs` + `setup/register-clients.sh`)을 직접 실행한다.
- 결과: `~/.lively/{token,gateway-url,context.md,hooks/…}` + lively CLI(`~/.lively/bin/lively`) + `~/.claude/settings.json`(훅 비파괴 머지·auto-approve)
  + user scope MCP 등록(`~/.claude.json` 의 `mcpServers` — `claude mcp add --scope user` 와 같은 결과). 검증: `claude mcp list | grep lively` → `✔ Connected`.
- 단독 재설치: `bash deploy/install-kit.sh` (env: `LIVELY_TOKEN`·`LIVELY_GATEWAY`·`KIT_HARNESS=claude,codex`).
- 웹터미널 세션의 Claude 계정은 멤버별이다: 기본(멀티프로필 #346)은 멤버 전용 `CLAUDE_CONFIG_DIR`(`~/.lively/profiles/<slug>/claude`)로 뜨고,
  멤버가 그 세션에서 한 번 로그인한다(`LIVELY_MULTIPROFILE=0` = 단일 유저 박스용 공유 모드). Linux 는 멤버별 OS 유저 격리(#524)를
  **새 설치에서 기본으로 켠다**(#5031 — `install.sh` 가 `install-isolation.sh` 를 돌리고 게이트웨이를 다시 띄운다 · 끄려면 `LIVELY_MEMBER_ISOLATION=off`).
  `OFFLINE=1`·`LIVELY_SERVER_AIS=off` 박스와 기존 설치 위에 다시 돌린 경우(`FORCE=1`)는 기본으로 켜지 않는다(`LIVELY_MEMBER_ISOLATION=on` 으로 켬).
  구성원 OS 계정과 그 사람 몫 클로드·챗GPT(약 700MB)는 그 사람이 이 서버에서 세션·작업을 처음 열 때 만든다 — 웹 세션 · 처음 설정의 서버 AI [연결] ·
  프로젝트 대화 · 에이전트 작업 등. PC 의 AI 만 쓰는 사람은 비용 0.
  기존 박스는 업데이트해도 모드가 그대로다 — 켜려면 `sudo GATEWAY_USER=<게이트웨이 유저> bash deploy/linux/install-isolation.sh` 뒤 게이트웨이 재시작(구성원은 AI 에 다시 로그인).
  켜진 박스에서 끄려면 `.env` 에 `LIVELY_MEMBER_ISOLATION=off` 뒤 게이트웨이 재시작.
  격리를 켜면 AI 다섯(클로드·챗GPT·제미나이·그록·Cursor)의 로그인이 모두 구성원 홈에 따로 남는다.
  격리가 없으면 클로드만 멤버별(위 프로필)이고 나머지는 박스 공용 계정 하나다.
- 서버 AI 프로그램(#4970): 설치(`install.sh` 7/7)와 업데이트(`update.sh` · blue-green `deploy-release.sh`)가 다섯을 갖춘다 — 없는 것만 깔고, 실패는 경고로 넘어간다(리눅스).
  하나에 `LIVELY_SERVER_AIS_TIMEOUT` 초(기본 600)까지 기다린다. 처음 받을 때는 수백 MB~1GB 안팎이다(실측 클로드 280MB · 챗GPT 424MB, 그록 165MB,
  제미나이·Cursor 따로). 바깥 사이트(claude.ai · npm · x.ai · antigravity.google · cursor.com)에서 실행 파일을 받으면 안 되는 박스는 `LIVELY_SERVER_AIS=off` 로 끈다.
  게이트웨이 유저 몫으로 클로드(네이티브)·챗GPT(install-codex-user), 박스 전체(/usr/local/bin)에 제미나이·그록·Cursor(install-harness-clis —
  매니지드 세션 이미지와 같은 설치). 격리 박스는 구성원마다 클로드·챗GPT 를 따로 깐다(provision-member). 처음 설정 «AI 연결» 은 이 서버에
  깔린 AI 만 보인다. 손으로 다시 돌리려면 `sudo bash deploy/install-harness-clis.sh [agy] [grok] [cursor]`. 이미 있는 것은 업데이트가 새 판으로
  올리지 않는다 — 클로드·챗GPT 는 스스로 올리고, 제미나이·그록·Cursor는 같은 스크립트를 `FORCE=1` 로 다시 돌린다. 챗GPT 를 깔 때 게이트웨이
  유저의 `~/.npmrc` 끝에 주석 한 줄과 `prefix=<그 홈>/.npm-global` 이 더해진다(이미 prefix 가 있으면 그대로 — 챗GPT 자동 업데이트가 그 홈에
  쓰게). 게이트웨이가 root 로 돌면 챗GPT 는 깔지 않는다(root 의 npm 전역 자리를 바꾸지 않으려고 — 필요하면 `sudo npm i -g @openai/codex`).
  요구: root · `runuser`(util-linux) · `nobody` 계정 · curl · 실행 가능한 임시 자리(`/tmp` 가 noexec 면 `TMPDIR=/var/tmp`). 설치기는 권한 없는 계정으로 돈다.
  격리 박스에서는 처음 설정을 여는 구성원마다 서버 계정(홈 + 구성원 몫 claude·codex, 수백 MB)이 생긴다 — 만들기는 인사 장면에서 시작해 인사·이름을
  보는 동안 돈다(PC 의 AI 로 하는 사람 · 인사에서 [나중에 할게요] 로 나가는 사람도).
  격리 구성원 키트는 다섯(claude·codex·antigravity·grok·cursor)을 배선한다 — **이미 계정이 있는 구성원**은 `provision-member.sh` 를 다시 돌려야 다섯을 받는다(멱등).

## 디렉토리 구조 (Linux/Mac 패리티가 구조로 드러남 — 주요 파일만)

```
deploy/
  bootstrap.sh        # 한 줄 설치 진입점(curl|bash): 코드 획득(온라인/오프라인) → install.sh
  install.sh          # 설치 엔진 (OS 감지 → <os>/provision.sh, 7단계). 전달 방식 무관.
  update.sh           # 기존 박스 업데이트(빌드→재시작→healthz, --kit)
  uninstall.sh        # 제거(install 역연산): 서비스·컨테이너·키트 제거 / --purge=볼륨·.env·디렉토리까지
  lib/common.sh       # 공유: 로그·OS감지·시크릿·.env 비파괴 생성·store_up·healthz·proxy_up(TLS)
  lib/bluegreen.sh    # blue-green 순수 결정 로직(deploy-release.sh 가 source)
  Caddyfile           # Caddy 리버스 프록시 설정(자동 HTTPS — LIVELY_DOMAIN)
  env.example         # .env 문서(시크릿 없음)
  initdb/01-init.sh   # pgvector 최초 init: domainmap DB 생성
  bootstrap-admin.mjs # 첫 관리자(세션 로그인) 시드
  bootstrap-baseline.mjs # 익명 조직 baseline(페르소나·규칙) 시드 — 빈 경우만
  bootstrap-connectors.mjs # 기본 커넥터 카탈로그 시드 — 없는 것만
  install-kit.sh      # 중앙박스 키트 — 호스트 claude 에 lively(MCP+훅+컨텍스트) 설치
  enable-embeddings.sh  # 임베딩(벡터검색) 켜기 — 사이드카→provider=http→재시작→기존 지식 백필(기존 박스, 멱등)
  disable-embeddings.sh # 임베딩 끄기 — provider off + 사이드카 down(벡터 데이터 보존)
  migrate-to-bluegreen.sh # blue-green 1회성 흡수(opt-in)
  deploy-release.sh   # blue-green 배포·롤백(ALB flip)
  linux/              # ── Linux 지원 ──
    provision.sh                          # apt·docker·node·claude / systemd 설치
    lively-gateway.service      # systemd 유닛 템플릿
    lively-gateway@.service     # blue-green 템플릿 유닛(color 인스턴스)
    lively-loopback.{socket,service} # blue-green :8080 loopback alias
    install-isolation.sh        # 멤버별 OS 유저 격리(#524 · 새 설치 기본 #5031)
  install-harness-clis.sh       # 제미나이(agy)·그록 CLI 를 박스 전체에(설치·업데이트가 부른다, #4970)
  mac/                # ── macOS 지원 ──
    provision.sh                          # brew(tmux·node)·docker 확인·claude / launchd 설치
    io.lvly.lively.plist        # launchd plist 템플릿
../docker-compose.yml # store(items-db) + embeddings(profile) + gateway(profile) + caddy(profile=proxy, TLS)
../Dockerfile         # 게이트웨이 이미지(full-docker/Option 1 용)
```

## 운영

| 작업 | Linux (systemd) | macOS (launchd) |
|---|---|---|
| 상태 | `systemctl status lively-gateway` | `launchctl print gui/$(id -u)/io.lvly.lively` |
| 로그 | `tail -f logs/gateway.log` (`journalctl -u lively-gateway` 에는 시작·정지 기록만) | `tail -f logs/gateway.log` |
| 재시작 | `sudo systemctl restart lively-gateway` | `launchctl kickstart -k gui/$(id -u)/io.lvly.lively` |
| 코드 반영 | `bash deploy/update.sh` (소스 체크아웃이면 `npm run build && sudo systemctl restart …` 도 가능) | `bash deploy/update.sh` (소스 체크아웃이면 `scripts/restart-gateway.sh`) |
| store | `docker compose ps` · `docker compose logs items-db` | 동일 |

**백업(중요):** 조직 지식 전체가 `items-db-data` 볼륨에 있다.
`docker compose exec -T items-db pg_dump -U lively items > backup.sql` (+ domainmap). EC2 면 EBS 스냅샷 병행.

## 보안 메모

- store(pgvector)는 `127.0.0.1` 바인딩 — 외부 노출 안 함.
- **TLS:** `LIVELY_DOMAIN` 설정 시 Caddy 자동 HTTPS(위 [TLS](#tls-자동-https--caddy)) — 공개 서비스는 이걸 권장. 미설정(IP 직결)이면 :8080 을 SG/방화벽으로 신뢰 IP 제한.
- `.env`(시크릿)는 0600, `.gitignore` 등재. 정적 토큰은 admin/runtime 불가(kill-switch) — 사람관리는 세션 로그인.

## 추후 (TODO)

- Option 1(러너 분리 → 게이트웨이 컨테이너화), 에어갭 오프라인 번들.
