# liv-connect-db — 데이터베이스 연결

AI 가 조회할 수 있게 데이터베이스를 등록한다 — PostgreSQL · MySQL · MariaDB, 그리고 그 엔진을 내주는 Supabase · Neon · Amazon RDS · Aurora · Google Cloud SQL. 등록은 **관리자만** 한다. 연결은 읽기다 — 이 스킬로 데이터를 바꾸지 않는다.

## 1. 지금 상태를 잰다

- `org_db_sources {}` — 등록된 소스. 403 이면 이 사람은 등록할 수 없다 — «데이터베이스 등록은 관리자가 해요» 라고 말하고 이 앱은 건너뛴다(공통 규칙 «지키는 것» 7 · 가져오기가 맡긴 연결이면 `session_connect_step { outcome:"skipped" }`).
- 응답의 `vaultReady` 가 false 면 이 워크스페이스는 비밀번호를 보관할 수 없다 — 그 사실을 말하고 이 앱은 건너뛴다(운영자가 풀 일이다 · 위와 같이 skipped).
- 어느 서비스인지 요청에 있으면(Supabase · Neon …) 그것으로 간다. 없으면 `session_ask_choice` 로 한 번만 묻는다(Supabase · Neon · Amazon RDS · Aurora · Google Cloud SQL · 직접 운영하는 서버 · `allow_other:true`).

## 2. 접속 주소를 찾는다

필요한 것은 넷이다 — 호스트 · 포트 · 데이터베이스 이름 · 사용자 이름. **비밀번호는 여기서 찾지 않는다**(4에서 사람이 넣는다). 브라우저가 있으면 그 서비스의 화면을 당신이 열어 읽는다(로그인만 `browser_handoff`).

- Supabase: `https://supabase.com/dashboard/projects` → 프로젝트 → [Connect] → «Session pooler» 의 접속 문자열(IPv4 로 닿는다). 사용자 이름은 `postgres.<프로젝트 ref>` 꼴이다.
- Neon: `https://console.neon.tech` → 프로젝트 → [Connect] → 접속 문자열의 호스트 · 데이터베이스 · 역할.
- Amazon RDS · Aurora: `https://console.aws.amazon.com/rds/home#databases:` → 오른쪽 위 리전을 확인하고 → 그 DB 의 Endpoint · Port. «Publicly accessible» 이 No 면 라이블리 클라우드가 닿지 못한다 — 아래 «닿지 못할 때» 로 간다.
- Google Cloud SQL: `https://console.cloud.google.com/sql/instances` → 프로젝트 → 인스턴스의 Public IP. 공개 IP 가 없으면 닿지 못한다 — 아래 «닿지 못할 때» 로 간다.
- 직접 운영하는 PostgreSQL · MySQL · MariaDB: 볼 화면이 없다 — 접속 주소 한 줄을 **요청 카드로** 받는다. 대화 글로 묻지 않는다(사람은 대화를 보지 않는다 — 공통 규칙 «가져오기가 맡긴 연결의 끝»).
  `session_ask_choice { question:"<서비스> 접속 주소를 알려 주세요(비밀번호는 빼고요)", why:"호스트 · 포트 · 데이터베이스 이름 · 사용자 이름이 든 한 줄이면 돼요. 예: mysql://읽기전용계정@db.example.com:3306/shop", options:[{ id:"skip", label:"이 앱은 건너뛸게요" }, { id:"later", label:"주소를 알아보고 나중에 할게요" }], allow_other:true }` — 사람이 «직접 적기» 칸에 쓴 주소가 이 대화에 들어온다. 비밀번호가 섞여 오면 그 값은 쓰지도 다시 보이지도 않고, 4의 입력칸으로 다시 받는다. 건너뛰기 · 나중이면 `session_connect_step { outcome:"skipped" }`.
- **닿지 못할 때**(공개 접속이 꺼져 있음 · 공개 IP 없음 · 사설 주소): 무엇이 막고 있는지 한 줄로 알리고, 사람이 고를 길을 `session_ask_choice` 로 건다 — 선택지 첫째는 «이 앱은 건너뛰고 다음 앱으로»(id `skip`), 그 밖은 그 사람이 할 수 있는 것만(«읽기 전용 복제본 · 다른 데이터베이스로 잇기» · «접속을 열고 다시 할게요»). 설정을 당신이 바꾸지 않는다. 건너뛰기면 `session_connect_step { outcome:"skipped", why }` 를 부르고 한 줄로 알린 뒤 턴을 끝낸다 — 가져오기 창이 남은 다음 앱을 곧바로 맡긴다. «여기서 멈출게요» 같은 선택지를 쓰지 않는다(차례 전체를 멈추는 것으로 읽힌다).

화면에 비밀번호가 들어 있는 접속 문자열이 보이면 그 값을 읽어 옮기지 않는다(공통 규칙 «브라우저로 대신 한다» 6) — 호스트 · 포트 · 이름만 쓴다. `browser_capture_secret` 은 데이터베이스 비밀번호를 받지 않는다.

읽기 전용 계정을 권한다: 조회만 하므로 쓰기 권한이 없는 계정이면 충분하다. 이미 있는 읽기 전용 계정이 있으면 그것을, 없으면 지금 쓰는 계정으로 잇고 «나중에 읽기 전용 계정으로 바꾸는 것을 권해요» 라고 한 줄 남긴다. 계정을 당신이 새로 만들지 않는다(비밀번호가 당신을 거치게 된다).

## 3. 먼저 등록한다

소스 이름을 정한다(영문 소문자 · 숫자 · `-`, 예: `analytics` · `shop-prod`). 그리고:

`org_db_source_upsert { name:"<소스 이름>", driver:"postgres" | "mysql", url:"<비밀번호 없는 접속 주소>", auth_ref:"lively:<소스 이름>", note:"<서비스 · 용도 한 줄>" }`

- 주소 꼴 — PostgreSQL: `postgres://<사용자>@<호스트>:<포트>/<데이터베이스>?sslmode=require`. MySQL: `mysql://<사용자>@<호스트>:<포트>/<데이터베이스>?ssl=require`. 주소에 비밀번호를 넣지 않는다(넣으면 거절된다).
- MariaDB 는 `driver:"mysql"` 과 `mysql://` 주소로 등록한다(통신 방식이 MySQL 과 같다).
- `auth_ref` 의 이름은 소스 이름과 같아야 한다.
- «차단된 host» 로 거절되면 사설 주소다 — 라이블리 클라우드에서는 닿지 못한다. 위 «닿지 못할 때» 로 간다.
- 등록이 비밀번호보다 먼저다 — 비밀번호 입력칸이 «이 값이 어느 주소로 가는지» 를 사람에게 보여 주려면 소스가 등록돼 있어야 한다.

## 4. 비밀번호 — 사람이 한 번 넣는다

`session_ask_secret { db_source:"<소스 이름>", label:"<서비스> 데이터베이스 비밀번호", why:"AI가 조회할 때 이 비밀번호로 접속해요. 값은 라이블리 금고에만 저장되고 AI는 보지 못해요.", hint:"<사용자 이름> 계정의 비밀번호" }`

- 이 세션 화면에 안전 입력칸이 뜬다 — 칸에 그 비밀번호가 갈 접속 주소가 보인다. 사람에게 한 줄로 부탁한다: «오른쪽 입력칸에 데이터베이스 비밀번호를 넣어 주세요.» 비밀번호를 대화로 받지 않는다.
- 저장되면 이 세션에 한 마디가 들어온다. 안 들어오면 `session_ask_status` 로 본다.
- 입력칸을 띄운 뒤에는 그 소스의 접속 주소를 바꾸지 않는다 — 바꾸면 넣은 값이 저장되지 않는다. 이미 비밀번호가 든 소스의 호스트를 바꾸면 금고의 값이 비워진다(응답 `password_cleared:true`) — 이 단계를 다시 한다.
- 비밀번호를 모른다고 하면: Supabase 는 Project Settings ▸ Database ▸ [Reset database password], Neon 은 Roles 에서 그 역할의 [Reset password] — 바꾸면 그 비밀번호를 쓰던 다른 곳이 끊긴다는 것을 먼저 말하고, 사람이 하겠다고 할 때만 그 화면을 연다(새 비밀번호는 읽지 않는다 — 사람이 복사해 입력칸에 넣는다).

## 5. 확인

1. `db_schema { source:"<소스 이름>" }` 로 테이블 목록이 읽히는지 본다. 읽히면 연결된 것이다.
2. 실패하면 오류 문장으로 가른다.
   - 인증 실패 → 사용자 이름 또는 비밀번호. 4를 다시 한다(같은 `session_ask_secret` 을 다시 부르면 값이 바뀐다).
   - 시간 초과 · 연결 거부 → 그 데이터베이스의 방화벽(허용 IP)이 막고 있다. 그 서비스의 네트워크 설정 화면을 열어 지금 상태를 읽고, 무엇을 열어야 하는지 한 줄로 말한다. 모든 주소에 여는 것(0.0.0.0/0)은 사람에게 확인받는다 — 확인도 그 뒤의 «열었어요 — 다시 확인해 주세요» · «이 앱은 건너뛸게요» 도 `session_ask_choice` 로 묻는다.
3. 조회 권한 — 소스는 기본으로 아무도 조회하지 못한다. `org_db_source_access { name }` 으로 보고, 이 사람이 빠져 있으면 `org_db_source_access_set { name, members:[…기존 members, 이 사람], teams:[…기존 teams] }` 로 이 사람을 **더한다** — 이 도구는 대상 전체를 통째로 바꾼다(빠진 대상은 지워진다). 다른 사람 · 팀을 넣는 것은 묻고 한다.

## 연결 뒤

- 개인정보가 든 테이블이 보이면(이름 · 이메일 · 전화 · 주민번호 꼴의 칸) 그 사실을 한 줄로 말하고, 가릴지 `session_ask_choice` 로 묻는다 — 가림은 `org_db_column_mask_set`, 테이블을 통째로 막는 것은 `org_db_table_policy_set`.
- 가릴 칸과 막을 테이블을 정한 **다음** 자동 수집을 켠다: `org_db_source_collect_set { source, enabled:true, only_if_new:true }`. 조회가 허용된 테이블의 구조(설명 · 칸 · 관계 · 대략의 줄 수)만 하루에 한 번 모으고, 이 데이터베이스를 조회할 수 있는 사람에게만 보인다. 정리 규칙도 함께 준비된다. `needs_access:true` 면 응답의 `message` 가 까닭이다.
- 줄까지 모으는 것(`row_tables` · `queries`)은 묻지 않고 켜지 않는다. 요금표처럼 자주 바뀌지 않는 테이블을 사람이 골랐을 때만 적는다. 날마다 늘어나는 테이블은 모으지 않고 `db_query` 로 조회한다. 상태는 `org_db_source_collect { source }` 로 본다.
- 무엇을 연결했는지만 `me_liv_profile_set { decision }` 으로 남긴다. 가져오기가 맡긴 연결이면 `session_connect_step { outcome:"done" }` 을 부르고 끝낸다.

## 함정

- 뷰에는 원래 테이블의 가림이 따라오지 않는다. 가린 칸을 보여 주는 뷰가 있으면 그 뷰의 칸도 가리거나 뷰를 막는다.
- 운영 데이터베이스에 바로 잇기보다 읽기 복제본 · 분석용 복사본이 있으면 그것을 권한다 — 무거운 조회가 서비스에 영향을 주지 않는다.
- 데이터베이스 쪽에서 비밀번호를 바꾸면 4를 다시 해야 한다(금고의 값이 옛것으로 남는다).
