// 커넥터 config/시크릿 해소 — 커넥터가 process.env 를 직접 읽던 것의 단일 간접 계층 (프로젝트 #541 태스크 1).
//
//   · CONNECTOR_SPECS = 커넥터별 설정 필드의 **단일 진실원천**(scheduler/index.ts 의 CRON_ACTIONS 패턴과 동형).
//     관리탭이 이걸 읽어 커넥터 설정 폼을 동적 생성하고(하드코딩 폼 제거), config 해소·검증·문서의 SoT.
//     새 커넥터/필드 추가 = 여기 1개 항목(+커넥터 모듈) — 커넥터 코드는 process.env 이름을 모른다.
//
//   · resolveConnectorConfig(system) = 커넥터 config 를 해소한다. **현재 백엔드 = env 폴백(byte-identical)** —
//     각 필드의 env 이름에서 읽어 종전 process.env 직접 읽기와 정확히 같은 값을 돌려준다(빈 문자열→undefined 정규화).
//     ⚠ 토큰 저장 백엔드(#541 태스크 5, 관리탭)가 정해지면 **이 함수 뒤에만** DB(org_connector)+시크릿 복호화를
//     끼운다 — 커넥터 5개(slack/discord/notion/clickup/clickup-push)는 무변경(이 분리가 본 계층의 목적).
//
//   · 모듈 레벨 캐시(system 별, 프로세스당 1회 로드) — clickup 처럼 매 요청마다 토큰을 읽어도 DB 부하 0.
//     커넥터는 서브프로세스(run-sync/run-push)로 짧게 살다 죽으므로 stale 우려 없음.
import { itemsPool } from "../db/client.js";
import { logger } from "../log.js";
import { isEncrypted, tryDecryptSecret } from "../org/credentials/secret-box.js";
import { currentTenant } from "../org/tenant-context.js";
import { resolveSlackTokenSource, vaultReader } from "../org/credentials/slack-token-source.js";
import { resolveNotionTokenSource, notionVaultReader } from "../org/credentials/notion-token-source.js";
import { resolveFigmaTokenSource, figmaVaultReader } from "../org/credentials/figma-token-source.js";
import { resolvePlainTokenSource, plainVaultReader, CLICKUP_TOKEN_KIND, CLICKUP_TOKEN_SPEC, ZOTERO_TOKEN_KIND, ZOTERO_TOKEN_SPEC } from "../org/credentials/plain-token-source.js";
import { resolveGithubTokenSource, githubVaultDeps } from "../org/credentials/github-token-source.js";
import { resolveGitlabTokenSource, gitlabVaultDeps } from "../org/credentials/gitlab-token-source.js";
import { resolveLinearTokenSource, linearVaultDeps } from "../org/credentials/linear-token-source.js";
import { resolveGoogleTokenSource, googleVaultReader, isGoogleCollectorSystem } from "../org/credentials/google-token-source.js";

/** 커넥터 설정 필드 1개의 메타데이터. 관리탭 폼·해소·(미래)암호화의 공용 기술. */
export interface ConnectorField {
  /** 해소 결과 객체의 프로퍼티 키 — 예: "bot_token". 커넥터는 이 키로 값을 읽는다(env 이름 비의존). */
  key: string;
  /** 폴백 env 변수 이름 — 예: "SLACK_BOT_TOKEN". 현재 해소 백엔드가 이 env 에서 읽는다. */
  env: string;
  /** 시크릿 여부 — 관리탭 마스킹·redact·(미래)암호화 대상. */
  secret: boolean;
  /** 없으면 커넥터가 동작 불가(토큰 등). 관리탭 필수 표시·검증. */
  required?: boolean;
  /** 관리탭 표시 라벨. */
  label?: string;
  /** 관리탭 입력 힌트(placeholder). */
  hint?: string;
  /** 스코프 픽커(#586) — 지정 시 관리탭이 '목록에서 선택' 버튼을 붙이고 discover API 로 옵션을 채운다. */
  picker?: "notion_pages" | "clickup_lists";
}

/** 커넥터 1종의 설정 스펙. */
export interface ConnectorSpec {
  system: string;
  /** 사람이 읽는 커넥터 이름(관리탭 표시). */
  label: string;
  fields: ConnectorField[];
  /** 토큰 발급 가이드(#586) — 관리탭 폼 상단 접이식 안내. */
  guide?: { intro?: string; steps: string[]; url?: string };
}

// ── 단일 진실원천 — 커넥터별 설정 필드. env 이름은 종전 .env.example 과 정확히 일치(byte-identical). ──
export const CONNECTOR_SPECS: Record<string, ConnectorSpec> = {
  // 슬랙은 **두 모드**다(#1531) — 어느 토큰을 넣었는지가 곧 모드다.
  //  · 유저 토큰(xoxp-) = 공개채널 기록 스윕(conversations.history, #5040) — 봇 초대 없이 **전 공개채널**. 비공개는 가져오지 않는다.
  //  · 봇 토큰(xoxb-)   = 멤버십 스윕 — **봇이 초대된 채널만**, 대신 **비공개 채널이 들어온다**.
  //  둘은 배타가 아니라 상보라 보통 수집기를 둘 만든다(공개 전체 1개 + 비공개 담당 봇 1개). 커서는
  //  인스턴스별로 갈리므로(#1419) 서로의 진행을 밀지 않는다. 한 수집기에 둘 다 넣으면 유저 토큰이 이긴다.
  slack: {
    system: "slack",
    label: "Slack",
    guide: {
      intro: "가장 쉬운 길: [가져오기 ▸ Slack] 에서 계정을 연결한 뒤 '자료 가져오기'를 켜면 이 수집기가 자동으로 만들어집니다(토큰 칸 비움, '토큰 출처'가 그 연결을 가리킴). 아래는 토큰을 직접 넣는 경우입니다. 토큰 종류가 수집 방식을 결정합니다. **유저 토큰(xoxp-)** 은 공개 채널 기록을 읽어 봇 초대 없이 전 공개채널을 모읍니다(비공개는 가져오지 않습니다). **봇 토큰(xoxb-)** 은 봇이 초대된 채널만 읽는 대신 **비공개 채널을 수집할 수 있습니다**. 둘 다 필요하면 수집기를 두 개 만드세요 — 각자 커서를 가지므로 서로 간섭하지 않습니다.",
      steps: [
        "api.slack.com/apps ▸ 앱 선택(없으면 [Create New App] ▸ From scratch — 워크스페이스 선택)",
        "[공개채널 전체를 훑을 때] OAuth & Permissions ▸ 'User Token Scopes': channels:history, channels:read, users:read, users:read.email(파일까지 받으려면 files:read) → [Install to Workspace] → 'User OAuth Token'(xoxp-…) 을 아래 User Token 에 저장. 채널 초대 불필요.",
        "[비공개 채널을 수집할 때] 같은 화면 'Bot Token Scopes': groups:history, groups:read, channels:history, channels:read, users:read (+첨부까지 받으려면 files:read) → 재설치 → 'Bot User OAuth Token'(xoxb-…) 을 아래 Bot Token 에 저장",
        "봇 토큰은 **초대된 채널만** 읽습니다 — 대상 채널에서 /invite @봇이름 으로 초대하세요(초대 안 된 채널은 조용히 빠집니다)",
        "모니터링·알람 등 노이즈 채널은 '제외 채널'에, 봇이 초대된 채널 중 일부만 원하면 '대상 채널'에 적으세요.",
      ],
      url: "https://api.slack.com/apps",
    },
    fields: [
      // ⚠ required 를 뗀 이유: 봇 전용 수집기는 유저 토큰이 **없는 것이 정상**이다. 대신 커넥터가 부팅 때
      //  "둘 중 하나는 있어야 한다"를 검사하고 어느 쪽을 넣어야 하는지 알려준다(빈 값 = 조용한 무수집 방지).
      { key: "user_token", env: "SLACK_USER_TOKEN", secret: true, label: "User Token", hint: "xoxp-... — 초대 없이 전 공개채널(channels:history·channels:read). 비공개 채널을 원하면 아래 Bot Token 을 쓰세요" },
      { key: "bot_token", env: "SLACK_BOT_TOKEN", secret: true, label: "Bot Token", hint: "xoxb-... — 봇이 초대된 채널만 수집(**비공개 채널 포함**). User Token 을 함께 넣으면 그쪽이 우선합니다" },
      // #1881 — 붙여넣기 대신 금고에서: [Slack 연결]로 저장된 토큰을 그대로 쓴다. 값이 있으면 위 두 칸·env 를 덮어쓴다.
      { key: "token_source", env: "SLACK_TOKEN_SOURCE", secret: false, label: "토큰 출처", hint: "member:<구성원 id> = 그 사람이 [Slack 연결]로 저장한 계정(초대 없이 공개채널 수집) · bot = Lively 봇(초대된 채널·비공개 포함, 워크스페이스가 둘이면 bot:<team_id>) · 비우면 위 토큰 칸을 씁니다" },
      { key: "channels", env: "SLACK_CHANNELS", secret: false, label: "대상 채널", hint: "모을 채널 — 채널명·id 를 공백·쉼표로 구분(비우면 전체). 개인 연결(공개 채널)·봇 모드 **둘 다** 적용됩니다(#2243)" },
      { key: "noise_exclude", env: "SLACK_NOISE_EXCLUDE", secret: false, label: "제외 채널", hint: "수집에서 제외할 채널명을 공백·쉼표로 구분해 입력 (예: alerts monitoring) — 모니터링·알람 등 메시지가 많은 봇 채널에 사용합니다." },
      { key: "backfill_since", env: "SLACK_BACKFILL_SINCE", secret: false, label: "최초 수집 시작일", hint: "이 날짜 이후의 자료만 수집합니다 (YYYY-MM-DD, 비우면 활동이 있는 과거 전체를 자동 수집)" },
    ],
  },
  discord: {
    system: "discord",
    label: "Discord",
    guide: {
      steps: [
        "discord.com/developers/applications ▸ [New Application] ▸ Bot 탭 ▸ [Reset Token] 으로 봇 토큰 발급",
        "Privileged Gateway Intents 에서 MESSAGE CONTENT INTENT 켜기",
        "OAuth2 ▸ URL Generator 로 서버에 봇 초대(Read Messages/History 권한)",
      ],
      url: "https://discord.com/developers/applications",
    },
    fields: [
      { key: "bot_token", env: "DISCORD_BOT_TOKEN", secret: true, required: true, label: "Bot Token" },
      { key: "channels", env: "DISCORD_CHANNELS", secret: false, label: "채널 allowlist", hint: "채널 id 쉼표구분 (비우면 봇이 보는 전체)" },
    ],
  },
  notion: {
    system: "notion",
    label: "Notion",
    guide: {
      intro: "가장 쉬운 길: [가져오기 ▸ Notion] 에서 '자료 가져오기'를 켜면 노션이 여는 화면에서 모을 페이지만 고르면 됩니다 — 이 수집기가 자동으로 만들어지고 토큰 칸은 비워 둡니다('토큰 출처'가 그 연결을 가리킴). 아래는 토큰을 직접 넣는 경우(셀프호스팅 등)입니다. 노션은 '내부(Internal) 통합'의 시크릿 토큰으로 읽습니다. 통합 생성은 워크스페이스 오너만 가능합니다.",
      steps: [
        "notion.so/profile/integrations → [+ 새 통합] — 이름 자유, 연결된 워크스페이스 = 싱크할 워크스페이스, 종류 = 내부(Internal). (Internal 이 안 보이면 그 워크스페이스 오너가 아닌 것 — 오너에게 생성을 요청하세요)",
        "통합 ▸ 기능(Capabilities): '콘텐츠 읽기' 필수 + '댓글 읽기'·'사용자 정보(이메일 포함) 읽기' 권장",
        "구성(Configuration) 탭의 '내부 통합 시크릿'(ntn_… / secret_…) 복사 → 아래 Integration Token 에 저장",
        "노션에서 싱크할 최상위 페이지(또는 팀스페이스) 열기 → ⋯ ▸ 연결(Connections) ▸ 이 통합 추가 — 여기 공유한 범위가 곧 싱크 범위(하위 페이지 자동 포함)",
        "저장 후 [지금 싱크] — 첫 실행은 전체 백필, 이후 자동 증분",
      ],
      url: "https://www.notion.so/profile/integrations",
    },
    fields: [
      { key: "token", env: "NOTION_TOKEN", secret: true, required: true, label: "Integration Token", hint: "secret_..." },
      { key: "instance", env: "NOTION_INSTANCE", secret: false, label: "Instance", hint: "워크스페이스 식별자 (기본 default)" },
      // #1881 — 붙여넣기 대신 금고에서: [자료 가져오기]로 저장된 Lively 연결을 그대로 쓴다. 값이 있으면 위 토큰 칸·env 를 덮어쓴다.
      { key: "token_source", env: "NOTION_TOKEN_SOURCE", secret: false, label: "토큰 출처", hint: "org = [자료 가져오기]로 저장된 Lively 연결(워크스페이스가 둘이면 org:<workspace_id>) · 비우면 위 Integration Token 칸을 씁니다" },
      // #551 무손실 싱크 옵션
      { key: "root_pages", env: "NOTION_ROOT_PAGES", secret: false, label: "루트 페이지", picker: "notion_pages", hint: "페이지 URL·슬러그·id 아무 형태나 쉼표구분 — 지정 시 그 서브트리만 싱크(비우면 통합에 공유된 전체). 공유 직후엔 search 인덱싱 지연이 있어 루트 지정이 즉시 반영에 유리" },
      { key: "exclude_pages", env: "NOTION_EXCLUDE_PAGES", secret: false, label: "제외 페이지", picker: "notion_pages", hint: "여기 지정한 페이지·DB 와 그 하위 전체를 싱크에서 제외(쉼표구분). 루트 안의 특정 서브트리를 빼거나 전체 공유 중 일부만 뺄 때. 이미 싱크된 항목은 다음 전체 싱크에서 자동 보관 처리(제외 해제 시 복원)" },
      { key: "comments", env: "NOTION_COMMENTS", secret: false, label: "댓글 수집", hint: "page(기본: 페이지 단위) | all(블록 단위, 고비용) | off" },
      { key: "asset_dir", env: "NOTION_ASSET_DIR", secret: false, label: "첨부 파일 저장 경로", hint: "이미지/파일 다운로드 디렉터리 (기본 ./data/notion-assets)" },
      // #5012 — 셀프호스트 디스크 보호. 동영상 몇 개가 첨부 용량의 대부분을 차지한다(위시스트 실측 0.5% 파일 = 74% 용량).
      { key: "asset_max_mb", env: "NOTION_ASSET_MAX_MB", secret: false, label: "첨부 크기 상한(MB)", hint: "이보다 큰 첨부는 받아 두지 않고 원본 링크 안내만 남깁니다(기본 50). 디스크 여유가 전체의 15%(최소 5GB) 아래로 내려가도 받지 않습니다" },
      { key: "api_version", env: "NOTION_API_VERSION", secret: false, label: "API 버전", hint: "기본 2025-09-03 (data_source 분리)" },
    ],
  },
  clickup: {
    system: "clickup",
    label: "ClickUp",
    guide: {
      steps: [
        "ClickUp 우하단 아바타 ▸ Settings ▸ Apps — 'API Token' 에서 [Generate](personal token, pk_…) 후 복사",
        "아래 API Token 에 저장 → 리스트 필드는 [목록에서 선택] 으로 고르면 됩니다",
      ],
      url: "https://app.clickup.com/settings/apps",
    },
    fields: [
      { key: "api_token", env: "CLICKUP_API_TOKEN", secret: true, label: "API Token", hint: "personal token (pk_...) — 아래 '토큰 출처'를 쓰면 비워 둡니다" },
      { key: "token_source", env: "CLICKUP_TOKEN_SOURCE", secret: false, label: "토큰 출처", hint: "org = 관리탭 자격 금고의 조직 공용 clickup_token · member:<구성원 id> = 그 사람이 [가져오기 ▸ ClickUp]에 저장한 토큰 · 비우면 위 API Token 칸을 씁니다" },
      { key: "include_list_ids", env: "CLICKUP_INCLUDE_LIST_IDS", secret: false, label: "포함 리스트", picker: "clickup_lists", hint: "설정 시 이 리스트만 싱크 (쉼표구분)" },
      { key: "exclude_list_ids", env: "CLICKUP_EXCLUDE_LIST_IDS", secret: false, label: "제외 리스트", picker: "clickup_lists", hint: "노이즈/샘플 리스트 (쉼표구분)" },
      { key: "container_list_id", env: "CLICKUP_CONTAINER_LIST_ID", secret: false, label: "컨테이너 리스트", picker: "clickup_lists", hint: "아웃바운드 create 대상 List" },
    ],
  },
  // GitHub 커넥터(#2247) — 이슈·PR 대화·릴리스. 토큰은 금고(github_pat: PAT 또는 [GitHub 연결] 묶음)를 token_source 로 가리킨다.
  github: {
    system: "github",
    label: "GitHub",
    guide: {
      intro: "고른 저장소의 이슈·PR 본문과 댓글, 릴리스 노트를 자료로 모읍니다. 토큰은 [가져오기 ▸ GitHub]에서 계정을 연결하면 그걸 그대로 씁니다(토큰 출처 member:<내 구성원 id>).",
      steps: [
        "[가져오기 ▸ GitHub]에서 [계정으로 연결](저장소 고르기)하거나 PAT 를 저장합니다",
        "'토큰 출처'에 member:<내 구성원 id> 를 적습니다(토큰 칸은 비워 둡니다)",
        "'저장소'에 owner/repo 를 넣습니다(공백·줄바꿈으로 여러 개, 주소를 그대로 붙여넣어도 됩니다) — 비우면 연결 화면에서 고른 저장소가 기본값입니다",
      ],
      url: "https://github.com/settings/tokens",
    },
    fields: [
      { key: "token", env: "GITHUB_TOKEN", secret: true, label: "토큰", hint: "ghp_… / github_pat_… — 아래 '토큰 출처'를 쓰면 비워 둡니다" },
      { key: "token_source", env: "GITHUB_TOKEN_SOURCE", secret: false, label: "토큰 출처", hint: "org = 관리탭 자격 금고의 조직 공용 github_pat · member:<구성원 id> = 그 사람의 [GitHub 연결]/PAT · 비우면 위 토큰 칸을 씁니다" },
      { key: "host", env: "GITHUB_HOST", secret: false, label: "호스트", hint: "기본 github.com — GitHub Enterprise 면 그 호스트" },
      { key: "repos", env: "GITHUB_REPOS", secret: false, label: "저장소", hint: "owner/repo — 공백·줄바꿈으로 여러 개. GitHub 주소를 그대로 붙여넣어도 됩니다" },
      { key: "include_prs", env: "GITHUB_INCLUDE_PRS", secret: false, label: "PR 포함", hint: "on(기본) | off — PR 본문·리뷰 댓글" },
      { key: "include_releases", env: "GITHUB_INCLUDE_RELEASES", secret: false, label: "릴리스 포함", hint: "on(기본) | off — 릴리스 노트" },
      //  #2243 3차 — 앱 상세의 «언제부터». 첫 수집(커서 없음)에서 이 날짜를 하한으로 쓴다. 이후엔 커서가 이기므로
      //   과거를 더 읽으려면 전량 다시 읽기가 필요하다(화면이 그 말을 한다).
      { key: "backfill_since", env: "GITHUB_BACKFILL_SINCE", secret: false, label: "언제부터", hint: "YYYY-MM-DD — 비우면 볼 수 있는 과거 전체" },
    ],
  },
  // GitLab 커넥터(#2247) — 이슈·MR 대화·릴리스. 개인 액세스 토큰(read_api)만 — [계정 로그인] 토큰(DCR)은 REST 불가.
  gitlab: {
    system: "gitlab",
    label: "GitLab",
    guide: {
      intro: "고른 프로젝트의 이슈·MR 본문과 노트, 릴리스 노트를 자료로 모읍니다. 토큰은 [가져오기 ▸ GitLab]에 저장한 개인 액세스 토큰(read_api)을 그대로 씁니다 — 계정 로그인으로 받은 토큰으로는 GitLab 이 자료 읽기를 막습니다.",
      steps: [
        "GitLab ▸ 프로필 ▸ Preferences ▸ Access Tokens 에서 read_api 범위의 토큰을 만들어 [가져오기 ▸ GitLab]에 저장합니다(회사 GitLab 이면 호스트도 함께)",
        "'토큰 출처'에 member:<내 구성원 id> 를 적습니다(토큰 칸은 비워 둡니다) — 호스트는 그 토큰의 호스트를 따라갑니다",
        "'프로젝트'에 group/project 경로를 넣습니다(공백·줄바꿈으로 여러 개, 주소를 그대로 붙여넣어도 됩니다)",
      ],
      url: "https://gitlab.com/-/user_settings/personal_access_tokens",
    },
    fields: [
      { key: "token", env: "GITLAB_TOKEN", secret: true, label: "토큰", hint: "glpat-… (read_api) — 아래 '토큰 출처'를 쓰면 비워 둡니다" },
      { key: "token_source", env: "GITLAB_TOKEN_SOURCE", secret: false, label: "토큰 출처", hint: "org = 관리탭 자격 금고의 조직 공용 gitlab_pat · member:<구성원 id> = 그 사람이 저장한 개인 토큰 · 비우면 위 토큰 칸을 씁니다" },
      { key: "host", env: "GITLAB_HOST", secret: false, label: "호스트", hint: "기본 gitlab.com — 회사 GitLab 이면 그 호스트. 토큰 출처를 쓰면 그 토큰의 호스트가 기본값" },
      { key: "projects", env: "GITLAB_PROJECTS", secret: false, label: "프로젝트", hint: "group/project — 공백·줄바꿈으로 여러 개. 주소를 그대로 붙여넣어도 됩니다" },
      { key: "include_mrs", env: "GITLAB_INCLUDE_MRS", secret: false, label: "MR 포함", hint: "on(기본) | off" },
      { key: "include_releases", env: "GITLAB_INCLUDE_RELEASES", secret: false, label: "릴리스 포함", hint: "on(기본) | off" },
      //  #2243 3차 — 앱 상세의 «언제부터». 첫 수집(커서 없음)에서 이 날짜를 하한으로 쓴다. 이후엔 커서가 이기므로
      //   과거를 더 읽으려면 전량 다시 읽기가 필요하다(화면이 그 말을 한다).
      { key: "backfill_since", env: "GITLAB_BACKFILL_SINCE", secret: false, label: "언제부터", hint: "YYYY-MM-DD — 비우면 볼 수 있는 과거 전체" },
    ],
  },
  // Linear 커넥터(#2247) — 이슈·댓글·문서(GraphQL). 토큰은 라이블리 Linear 앱(linear_app)을 token_source 로 가리킨다.
  linear: {
    system: "linear",
    label: "Linear",
    guide: {
      intro: "워크스페이스의 이슈·댓글과 문서를 자료로 모읍니다. [가져오기 ▸ Linear ▸ 자료 가져오기]를 켜면 Linear 화면에서 [허용] 한 번으로 연결됩니다(토큰 출처 member:<내 구성원 id>).",
      steps: [
        "[가져오기 ▸ Linear]에서 자료 가져오기를 켜면 Linear 동의 화면이 열립니다 — [허용]",
        "'토큰 출처'에 member:<내 구성원 id> 를 적습니다(토큰 칸은 비워 둡니다)",
        "팀을 좁히려면 '팀'에 팀 키(예 ENG PRD)를 넣습니다 — 비우면 워크스페이스 전체",
      ],
      url: "https://linear.app/settings/api",
    },
    fields: [
      { key: "token", env: "LINEAR_TOKEN", secret: true, label: "토큰", hint: "lin_api_… 개인 API 키도 됩니다 — 아래 '토큰 출처'를 쓰면 비워 둡니다" },
      { key: "token_source", env: "LINEAR_TOKEN_SOURCE", secret: false, label: "토큰 출처", hint: "member:<구성원 id> = 그 사람이 [자료 가져오기]에서 연결한 라이블리 Linear 앱 토큰 · 비우면 위 토큰 칸을 씁니다" },
      { key: "teams", env: "LINEAR_TEAMS", secret: false, label: "팀", hint: "팀 키(예 ENG PRD) — 공백·쉼표로 여러 개. 비우면 워크스페이스 전체" },
      { key: "asset_max_mb", env: "LINEAR_ASSET_MAX_MB", secret: false, label: "첨부 크기 상한(MB)", hint: "이보다 큰 첨부(이미지·영상)는 받아 두지 않고 원래 링크를 남깁니다(기본 50). 디스크 여유가 전체의 15%(최소 5GB) 아래로 내려가도 받지 않습니다" },
      { key: "include_documents", env: "LINEAR_INCLUDE_DOCUMENTS", secret: false, label: "문서 포함", hint: "on(기본) | off — Linear Documents" },
      //  #2243 3차 — 앱 상세의 «언제부터». 첫 수집(커서 없음)에서 이 날짜를 하한으로 쓴다. 이후엔 커서가 이기므로
      //   과거를 더 읽으려면 전량 다시 읽기가 필요하다(화면이 그 말을 한다).
      { key: "backfill_since", env: "LINEAR_BACKFILL_SINCE", secret: false, label: "언제부터", hint: "YYYY-MM-DD — 비우면 볼 수 있는 과거 전체" },
    ],
  },
  // Google 커넥터 — OAuth2 refresh-token(google-auth.ts). client_id 는 공개 식별자(secret 아님), client_secret·refresh_token 은 시크릿.
  gmail: {
    system: "gmail",
    label: "Gmail",
    guide: {
      intro:
        "★ 보통은 이 칸을 채울 일이 없습니다 — [가져오기 ▸ Google] 에서 [자료 가져오기]를 켜면 " +
        "그 연결로 수집이 돌고(token_source=member:<켠 사람>), 토큰을 복사할 일이 없습니다(#1881 G3). " +
        "아래 3칸은 **셀프호스팅·기존 배포용 수동 경로**입니다.",
      steps: [
        "console.cloud.google.com ▸ API 및 서비스 ▸ 사용자 인증 정보 ▸ [사용자 인증 정보 만들기 ▸ OAuth 클라이언트 ID]",
        "OAuth 동의 화면을 **게시(In production)** — Testing 상태면 refresh token 이 7일 만에 만료돼 수집이 멈춥니다",
        "gmail.readonly scope 로 승인해 refresh token 발급(설치 키트의 google-oauth 헬퍼)",
        "세 값을 아래에 저장 — 또는 '토큰 출처'에 member:<구성원 id> 를 넣어 금고 연결을 가리키게 하세요",
      ],
      url: "https://console.cloud.google.com/apis/credentials",
    },
    fields: [
      { key: "client_id", env: "GMAIL_CLIENT_ID", secret: false, required: true, label: "OAuth Client ID", hint: "xxxx.apps.googleusercontent.com" },
      { key: "client_secret", env: "GMAIL_CLIENT_SECRET", secret: true, required: true, label: "OAuth Client Secret" },
      { key: "refresh_token", env: "GMAIL_REFRESH_TOKEN", secret: true, required: true, label: "Refresh Token", hint: "gmail.readonly scope" },
      { key: "token_source", env: "GMAIL_TOKEN_SOURCE", secret: false, label: "토큰 출처", hint: "member:<구성원 id> = 그 사람이 [Google 연결]로 저장한 자격 · 비우면 위 세 칸(Client ID/Secret/Refresh Token)을 씁니다" },
      { key: "query", env: "GMAIL_QUERY", secret: false, label: "검색 쿼리", hint: "Gmail 검색식 (예: -from:noreply, 비우면 전체)" },
    ],
  },
  // Outlook 커넥터(#4211) — Microsoft Graph 메일 → 자료(email). 토큰은 **켠 사람의 [Outlook 연결]** 뿐이다(붙여넣기 칸이 없다):
  //  Microsoft 토큰은 1시간짜리라 붙여 둘 수 있는 값이 없고, 갱신엔 앱의 client_secret 이 필요해 사람이 들고 다닐 것이 아니다.
  outlook: {
    system: "outlook",
    label: "Outlook",
    guide: {
      intro:
        "[가져오기 ▸ Outlook]에서 [자료 가져오기]를 켜면 Microsoft 화면에서 [허용] 한 번으로 연결되고, 그 연결로 메일이 자료함에 쌓입니다" +
        "(token_source=member:<켠 사람>). 회사 계정(Microsoft 365)은 회사 관리자가 먼저 «조직 전체 허용»을 해야 합니다 — 링크는 같은 화면에 있습니다.",
      steps: [
        "[가져오기 ▸ Outlook]에서 [Outlook 연결] — Microsoft 화면에서 계정을 고르고 [허용]",
        "«관리자 승인 필요»가 뜨면 같은 화면의 [관리자에게 보낼 링크]를 회사 관리자에게 보냅니다(관리자가 한 번 [수락])",
        "[자료 가져오기]를 켭니다 — 지운 편지함·정크·임시 보관함은 가져오지 않습니다",
      ],
      url: "https://outlook.office.com/mail/",
    },
    fields: [
      { key: "token_source", env: "OUTLOOK_TOKEN_SOURCE", secret: false, required: true, label: "토큰 출처", hint: "member:<구성원 id> = 그 사람이 [Outlook 연결]로 저장한 계정" },
      { key: "backfill_since", env: "OUTLOOK_BACKFILL_SINCE", secret: false, label: "언제부터", hint: "YYYY-MM-DD — 비우면 메일함 전체" },
    ],
  },
  gdrive: {
    system: "gdrive",
    label: "Google Drive",
    guide: {
      intro:
        "★ 보통은 이 칸을 채울 일이 없습니다 — [가져오기 ▸ Google] 의 [자료 가져오기] 토글이 " +
        "연결 하나로 드라이브·Gmail 을 함께 켭니다(#1881 G3). 아래는 셀프호스팅·기존 배포용 수동 경로입니다.",
      steps: [
        "Gmail 가이드와 같은 OAuth 클라이언트를 쓰면 됩니다(1개 토큰이 Drive·Gmail 공용)",
        "drive.readonly scope 포함해 refresh token 발급 → 아래 저장 — 또는 '토큰 출처'에 member:<구성원 id>",
      ],
      url: "https://console.cloud.google.com/apis/credentials",
    },
    fields: [
      { key: "client_id", env: "GDRIVE_CLIENT_ID", secret: false, required: true, label: "OAuth Client ID", hint: "xxxx.apps.googleusercontent.com" },
      { key: "client_secret", env: "GDRIVE_CLIENT_SECRET", secret: true, required: true, label: "OAuth Client Secret" },
      { key: "refresh_token", env: "GDRIVE_REFRESH_TOKEN", secret: true, required: true, label: "Refresh Token", hint: "drive.readonly scope" },
      { key: "token_source", env: "GDRIVE_TOKEN_SOURCE", secret: false, label: "토큰 출처", hint: "member:<구성원 id> = 그 사람이 [Google 연결]로 저장한 자격 · 비우면 위 세 칸(Client ID/Secret/Refresh Token)을 씁니다" },
      { key: "folders", env: "GDRIVE_FOLDERS", secret: false, label: "폴더 id", hint: "이 폴더들만 (쉼표구분, 비우면 전체 Drive)" },
    ],
  },
  gcalendar: {
    system: "gcalendar",
    label: "Google Calendar",
    guide: {
      intro:
        "[가져오기 ▸ Google] 의 [자료 가져오기]에서 캘린더를 켜면 그 연결로 일정이 자료함에 쌓입니다. " +
        "일정을 고치면 다시 읽고 지우면 자료함에서도 지웁니다. 아래는 셀프호스팅 배포용 수동 경로입니다.",
      steps: [
        "Gmail 가이드와 같은 OAuth 클라이언트를 쓰면 됩니다(1개 토큰이 공용)",
        "calendar.readonly scope 를 포함해 refresh token 발급 → 아래 저장 — 또는 '토큰 출처'에 member:<구성원 id>",
      ],
      url: "https://console.cloud.google.com/apis/credentials",
    },
    fields: [
      { key: "client_id", env: "GCALENDAR_CLIENT_ID", secret: false, required: true, label: "OAuth Client ID", hint: "xxxx.apps.googleusercontent.com" },
      { key: "client_secret", env: "GCALENDAR_CLIENT_SECRET", secret: true, required: true, label: "OAuth Client Secret" },
      { key: "refresh_token", env: "GCALENDAR_REFRESH_TOKEN", secret: true, required: true, label: "Refresh Token", hint: "calendar.readonly scope" },
      { key: "token_source", env: "GCALENDAR_TOKEN_SOURCE", secret: false, label: "토큰 출처", hint: "member:<구성원 id> = 그 사람이 [Google 연결]로 저장한 자격 · 비우면 위 세 칸(Client ID/Secret/Refresh Token)을 씁니다" },
      { key: "backfill_since", env: "GCALENDAR_BACKFILL_SINCE", secret: false, label: "언제부터", hint: "YYYY-MM-DD — 비우면 1년 전 일정부터" },
    ],
  },
  // 파일 앱(#6921) — 토큰은 켠 사람의 연결뿐이다(붙여넣기 칸이 없다). 공통 규칙은 resumable/file-connector.ts.
  onedrive: {
    system: "onedrive",
    label: "OneDrive",
    guide: {
      intro:
        "[가져오기 ▸ 원드라이브]에서 [자료 가져오기]를 켜면 원드라이브 화면에서 [허용] 한 번으로 연결되고, 그 계정의 파일이 자료함에 쌓입니다" +
        "(token_source=member:<켠 사람>). 바뀐 파일은 다시 읽고, 지운 파일은 자료함에서도 지웁니다. 권한은 읽기만 받습니다.",
      steps: [
        "[가져오기 ▸ 원드라이브]에서 [원드라이브 연결]을 눌러 계정을 고르고 [허용]",
        "일부 폴더만 모으려면 '폴더'에 경로를 한 줄에 하나씩 적습니다(예: /기획/2026)",
      ],
      url: "https://onedrive.live.com/",
    },
    fields: [
      { key: "token_source", env: "ONEDRIVE_TOKEN_SOURCE", secret: false, required: true, label: "토큰 출처", hint: "member:<구성원 id> = 그 사람이 [원드라이브 연결]로 저장한 계정" },
      { key: "folders", env: "ONEDRIVE_FOLDERS", secret: false, label: "폴더", hint: "이 폴더와 그 아래만. 경로를 한 줄에 하나씩(예: /기획/2026). 비우면 전부" },
    ],
  },
  dropbox: {
    system: "dropbox",
    label: "Dropbox",
    guide: {
      intro:
        "[가져오기 ▸ 드롭박스]에서 [자료 가져오기]를 켜면 드롭박스 화면에서 [허용] 한 번으로 연결되고, 그 계정의 파일이 자료함에 쌓입니다" +
        "(token_source=member:<켠 사람>). 바뀐 파일은 다시 읽고, 지운 파일은 자료함에서도 지웁니다. 권한은 읽기만 받습니다.",
      steps: [
        "[가져오기 ▸ 드롭박스]에서 [드롭박스 연결]을 눌러 계정을 고르고 [허용]",
        "일부 폴더만 모으려면 '폴더'에 경로를 한 줄에 하나씩 적습니다(예: /기획/2026)",
      ],
      url: "https://www.dropbox.com/home",
    },
    fields: [
      { key: "token_source", env: "DROPBOX_TOKEN_SOURCE", secret: false, required: true, label: "토큰 출처", hint: "member:<구성원 id> = 그 사람이 [드롭박스 연결]로 저장한 계정" },
      { key: "folders", env: "DROPBOX_FOLDERS", secret: false, label: "폴더", hint: "이 폴더와 그 아래만. 경로를 한 줄에 하나씩(예: /기획/2026). 비우면 전부" },
    ],
  },
  // 도메인위키(#696) — 로컬 git 마크다운 미러(team_wiki) → 지식. 자격증명 없음(로컬 경로만). 인입 시 상대 .md·[[..]]·notion URL 링크를 #/k/ 로 정규화.
  "domain-wiki": {
    system: "domain-wiki",
    label: "도메인 위키 (Git Markdown)",
    guide: {
      intro: "로컬에 체크아웃된 마크다운 위키 repo(예: git@git.example.com:acme-dev/domain-wiki.git 의 clone)를 지식으로 인입합니다. 파일 1개=지식 1개(name=파일명 슬러그), 상대경로 .md·[[위키링크]]·노션 URL 링크는 인입 시 내부 #/k/ 링크로 자동 정규화됩니다. 자격증명 불필요 — 게이트웨이가 읽을 수 있는 로컬 경로만 지정하세요.",
      steps: [
        "게이트웨이 호스트에 repo 를 clone/pull (예: /srv/lively/shared/repos/domain-wiki) — 게이트웨이 프로세스가 읽을 수 있는 경로",
        "아래 '체크아웃 경로'에 그 절대경로 저장 (content 하위 폴더가 기본 스캔 대상)",
        "저장 후 [지금 싱크] — 매 실행 워킹트리 전량 재인입(멱등). 삭제된 파일은 아카이브로 전파",
        "선택: 'git pull' 을 true 로 하면 싱크 전 ff-only pull 시도(자격증명 필요, 없으면 워킹트리 그대로)",
        "큰 문서 레포: '식별 방식'을 path 로 — 파일명이 겹쳐도 서로 덮지 않습니다. 범위는 포함/제외 경로, 폴더별 카테고리는 산출 설정 category_rules([{match, category}])로",
      ],
    },
    fields: [
      { key: "repo_path", env: "DOMAIN_WIKI_PATH", secret: false, required: true, label: "체크아웃 경로", hint: "로컬 repo 절대경로 (예: /srv/lively/shared/repos/domain-wiki)" },
      { key: "content_subdir", env: "DOMAIN_WIKI_CONTENT", secret: false, label: "콘텐츠 하위폴더", hint: "스캔할 하위폴더 (기본 content)" },
      { key: "git_pull", env: "DOMAIN_WIKI_GIT_PULL", secret: false, label: "싱크 전 git pull", hint: "true 면 ff-only pull 시도 (기본 false — 워킹트리 그대로 읽음)" },
      { key: "base_url", env: "DOMAIN_WIKI_BASE_URL", secret: false, label: "원본 blob URL 접두", hint: "external_url 구성용 (기본 gitlab blob/main)" },
      { key: "instance", env: "DOMAIN_WIKI_INSTANCE", secret: false, label: "Instance", hint: "repo 식별자 (기본 domain-wiki)" },
      //  경로 식별 · 범위 · 가리기 — 큰 제품 문서 레포용(파일명이 겹치는 레포). 비우면 종전 동작 그대로.
      { key: "id_mode", env: "DOMAIN_WIKI_ID_MODE", secret: false, label: "식별 방식", hint: "slug(기본 · 파일명이 곧 지식 이름) | path(레포 상대경로로 식별 — 같은 파일명이 여럿이거나 한글 파일명이 있는 레포). 첫 싱크 전에 정한다 — 나중에 바꾸면 옛 행은 보관되고 새로 만들어진다(사람이 붙인 분류·핀은 옛 행에 남는다)" },
      { key: "include", env: "DOMAIN_WIKI_INCLUDE", secret: false, label: "포함 경로", hint: "glob, 쉼표 또는 줄바꿈 구분(줄바꿈을 쓰면 쉼표는 패턴의 일부) (예: Card/, docs/**/*.md) — 비우면 전부, 적었는데 유효한 패턴이 없으면 아무것도 안 들어온다. 범위를 좁히면 범위 밖이 된 문서의 지식은 다음 싱크에 보관된다" },
      { key: "exclude", env: "DOMAIN_WIKI_EXCLUDE", secret: false, label: "제외 경로", hint: "glob, 쉼표 또는 줄바꿈 구분 (예: **/_archive/ = 어느 깊이든, scripts/ = 루트의 그 폴더, CLAUDE.md = 어느 깊이의 그 파일) — 포함보다 우선. 이미 들어온 문서를 제외하면 그 지식은 다음 싱크에 보관된다" },
      { key: "mask", env: "DOMAIN_WIKI_MASK", secret: false, label: "민감정보 가리기", hint: "phone,email,bizno,rrn 또는 all — 쓰기 전에 전화번호·이메일·사업자번호·주민/법인번호를 가림 (기본 안 가림 · 모르는 낱말이 있으면 전부 가림). 첫 싱크 전에 켠다 — 나중에 켜면 이전 판(변경 이력)에 가리기 전 본문이 남는다. 파일 경로·이름은 가리지 않는다(민감한 경로는 제외 경로로)" },
      { key: "mask_keep_email_domains", env: "DOMAIN_WIKI_MASK_KEEP_EMAIL", secret: false, label: "남길 이메일 도메인", hint: "쉼표 구분 (예: example.com) — 조직 구성원 주소는 가리지 않음" },
    ],
  },
  // 피그마(#1881 F5) — 수집 단위는 **파일의 코멘트**다(캔버스가 아니라 코멘트에 결정·피드백이 쌓인다).
  //  범위 선언 장치가 링크와 팀 id 인 이유는 connectors/figma.ts 머리말 참조 — 피그마엔 채널 열거도
  //  페이지 선택기도 없다(공개 OAuth 앱은 파일 열거 금지 · team_id 는 API 로 못 얻는다).
  figma: {
    system: "figma",
    label: "Figma",
    guide: {
      intro: "피그마는 '어느 파일을 볼지'를 사람이 정해 줘야 합니다 — 피그마엔 채널 목록 같은 게 없습니다. 가장 쉬운 길은 **파일 링크를 그대로 붙여넣는 것**입니다(주소창에서 복사). 팀 전체를 훑으려면 '팀 id' 를 한 번 넣으세요. 토큰은 개인 액세스 토큰(figd_…)을 씁니다 — 발급할 때 허용범위를 고르는 화면이 나옵니다.",
      steps: [
        "Figma ▸ 오른쪽 위 계정 ▸ Settings ▸ Security ▸ Personal access tokens ▸ [Generate new token]",
        "허용범위(scopes)에서 file_comments:read · file_content:read · file_metadata:read · folders:read · current_user:read 를 켭니다 — folders:read 가 없으면 팀 전체 훑기가 안 됩니다",
        "만들어진 토큰(figd_…)을 아래 '토큰' 칸에 저장합니다. (이미 [내 설정 ▸ 외부 서비스 관리 ▸ Figma]에 저장해 뒀다면 토큰 칸을 비우고 '토큰 출처'에 member:<내 구성원 id> 를 적으세요)",
        "수집할 대상을 정합니다 — '파일 링크'에 피그마 주소를 붙여넣거나(여러 개면 줄바꿈·공백으로 구분), '팀 id'에 팀 주소(figma.com/files/team/<여기>/…)의 id 를 넣습니다",
        "훑고 싶지 않은 파일이 있으면 '제외 파일'에 이름 조각을 적습니다(예: archive 백업)",
      ],
      url: "https://www.figma.com/settings",
    },
    fields: [
      { key: "token", env: "FIGMA_TOKEN", secret: true, label: "토큰", hint: "figd_... — Figma ▸ Settings ▸ Security ▸ Personal access tokens. 아래 '토큰 출처'를 쓰면 비워 둡니다" },
      { key: "token_source", env: "FIGMA_TOKEN_SOURCE", secret: false, label: "토큰 출처", hint: "org = 관리탭 자격 금고의 조직 공용 figma_token · member:<구성원 id> = 그 사람이 [외부 서비스 관리 ▸ Figma]에 저장한 토큰 · 비우면 위 토큰 칸을 씁니다" },
      { key: "file_keys", env: "FIGMA_FILE_KEYS", secret: false, label: "파일 링크", hint: "피그마 파일 주소를 그대로 붙여넣으세요(여러 개면 공백·줄바꿈으로 구분). 파일 키만 적어도 됩니다" },
      { key: "team_ids", env: "FIGMA_TEAM_IDS", secret: false, label: "팀 id", hint: "팀 전체를 훑습니다 — figma.com/files/team/<여기>/… 주소에서 복사(피그마는 팀 id 를 API 로 주지 않습니다). 팀이 여럿이면 수집기를 팀당 하나 두는 편이 낫습니다" },
      { key: "exclude_files", env: "FIGMA_EXCLUDE_FILES", secret: false, label: "제외 파일", hint: "이름에 이 조각이 들어간 파일은 건너뜁니다(예: archive 백업) — 공백·쉼표 구분" },
    ],
  },
  // Zotero — 수집 단위는 **논문 한 편**(서지 + 그 논문에 단 주석·노트)이다. 연구자의 생각은 서지가 아니라 주석·노트에 있다
  //  (connectors/zotero.ts 머리말). 범위는 라이브러리(개인·그룹)와 컬렉션, 종류는 주석·노트·전문 색인·자동 태그를 켜고 끈다.
  zotero: {
    system: "zotero",
    label: "Zotero",
    guide: {
      intro: "Zotero 는 연구자가 논문을 모으고 PDF 에 하이라이트·코멘트를 다는 곳입니다. 라이블리는 논문마다 서지·초록과 그 논문에 단 주석·노트를 한 자료로 묶어 가져옵니다. 키는 zotero.org 에서 만드는 개인 API 키를 씁니다.",
      steps: [
        "zotero.org/settings/keys 를 엽니다(로그인 필요) ▸ [Create new private key] — 설정 메뉴 이름은 계정마다 «Feeds/API»·«Security» 로 다르게 보여 주소로 가는 편이 확실합니다",
        "Personal Library 의 «Allow library access» 와 «Allow notes access» 를 켭니다 — 노트 권한이 없으면 노트가 빠집니다. 연구실 그룹도 모으려면 Default Group Permissions 를 «Read Only» 로 둡니다",
        "[Save Key] 를 누르면 나오는 키를 아래 'API 키' 칸에 저장합니다. (이미 [가져오기 ▸ Zotero]에 저장해 뒀다면 키 칸을 비우고 '키 출처'에 member:<내 구성원 id> 를 적으세요)",
        "모을 라이브러리를 정합니다 — 비우면 이 키가 읽을 수 있는 라이브러리 전부(개인 + 그룹)입니다. 좁히려면 users/<id> · groups/<id> 를 적고, 컬렉션만 모으려면 컬렉션 key 를 적습니다(컬렉션을 적으면 그 컬렉션만 — 다른 라이브러리를 통째로 함께 모으려면 라이브러리 칸에도 적습니다).",
      ],
      url: "https://www.zotero.org/settings/keys/new",
    },
    fields: [
      { key: "token", env: "ZOTERO_API_KEY", secret: true, label: "API 키", hint: "zotero.org/settings/keys 에서 만든 개인 키. 아래 '키 출처'를 쓰면 비워 둡니다" },
      { key: "token_source", env: "ZOTERO_TOKEN_SOURCE", secret: false, label: "키 출처", hint: "org = 관리탭 자격 금고의 조직 공용 zotero_token · member:<구성원 id> = 그 사람이 [가져오기 ▸ Zotero]에 저장한 키 · 비우면 위 키 칸을 씁니다" },
      { key: "libraries", env: "ZOTERO_LIBRARIES", secret: false, label: "라이브러리", hint: "users/<id> · groups/<id> (공백 구분, 그룹 주소 그대로도 됩니다). 비우면 이 키가 읽을 수 있는 라이브러리 전부" },
      { key: "collections", env: "ZOTERO_COLLECTIONS", secret: false, label: "컬렉션", hint: "컬렉션 key(8자) — 넣으면 그 컬렉션(하위 포함)만 모읍니다. 다른 라이브러리를 통째로 함께 모으려면 위 라이브러리 칸에도 적으세요. 비우면 라이브러리 전체" },
      { key: "include_annotations", env: "ZOTERO_INCLUDE_ANNOTATIONS", secret: false, label: "주석", hint: "PDF 하이라이트·코멘트 — on/off (기본 on)" },
      { key: "include_notes", env: "ZOTERO_INCLUDE_NOTES", secret: false, label: "노트", hint: "논문 노트·독립 노트 — on/off (기본 on)" },
      { key: "include_fulltext", env: "ZOTERO_INCLUDE_FULLTEXT", secret: false, label: "전문 색인", hint: "Zotero 가 색인한 본문 텍스트 — on/off (기본 off · 논문당 3만 자까지)" },
      { key: "include_auto_tags", env: "ZOTERO_INCLUDE_AUTO_TAGS", secret: false, label: "자동 태그", hint: "DB 에서 가져올 때 붙은 주제어 — on/off (기본 off · 손으로 단 태그는 늘 모읍니다)" },
    ],
  },
  // 데이터베이스(#6921) — 접속은 등록한 DB 소스(org_db_source)가 갖는다. 여기 칸은 «무엇을 가져올지» 뿐이고 화면은 가져오기 ▸ 데이터베이스의 «자동 수집» 이다.
  database: {
    system: "database",
    label: "데이터베이스",
    guide: {
      intro: "등록한 데이터베이스의 표 구조(설명, 칸, 관계, 대략의 줄 수)를 모읍니다. 줄은 고른 표와 저장한 조회만 가져옵니다. 그 데이터베이스를 조회할 수 있는 사람에게만 보입니다.",
      steps: ["가져오기 ▸ 데이터베이스에서 데이터베이스를 등록하고 조회할 수 있는 사람을 정합니다", "같은 화면의 [자동 수집]에서 켭니다"],
    },
    fields: [
      { key: "source", env: "DB_COLLECT_SOURCE", secret: false, label: "DB 소스", hint: "등록한 DB 소스 이름" },
      { key: "tables", env: "DB_COLLECT_TABLES", secret: false, label: "구조를 모을 표", hint: "공백으로 구분, * 무늬 가능. 비우면 조회가 허용된 표 전부" },
      { key: "row_tables", env: "DB_COLLECT_ROW_TABLES", secret: false, label: "줄까지 가져올 표", hint: "공백으로 구분, * 무늬 가능. 비우면 줄을 가져오지 않습니다" },
      { key: "queries", env: "DB_COLLECT_QUERIES", secret: false, label: "저장한 조회", hint: '[{"title":"제목","sql":"SELECT …"}]' },
      { key: "row_limit", env: "DB_COLLECT_ROW_LIMIT", secret: false, label: "줄 수 상한", hint: "표나 조회마다 1~500 (기본 100)" },
    ],
  },
};

// ════════ 다중 수집기 인스턴스 해소 (#1419 T1) ════════
//  이 파일 상단이 약속한 확장을 그대로 이행한다 — "토큰 저장 백엔드가 정해지면 **이 함수 뒤에만** 끼운다.
//  커넥터 5개는 무변경(이 분리가 본 계층의 목적)." 이제 끼우는 것이 '어느 인스턴스의 설정인가'다.
//
//  ⚠ 커넥터 모듈(slack/notion/clickup/gmail/gdrive/discord/domain-wiki)은 여전히 `resolveConnectorConfig("slack")`
//   한 줄만 부른다 — 그들이 몇 번째 인스턴스로 돌고 있는지 **몰라도 되게** 하는 것이 요점이다. 대신 바깥에서
//   '지금 어느 인스턴스인가'를 씌운다. 그 씌우는 방식이 호출 맥락에 따라 둘이다:
//
//   · **싱크 서브프로세스**(run-sync) — `bindCollector()` 로 프로세스 전체를 못 박는다. 프로세스 하나가
//     수집기 하나만 담당하고 짧게 살다 죽으므로 전역 바인딩이 정확하다.
//   · **장수 게이트웨이**(discover 픽커·멤버 매핑 등 REST 경로) — 전역은 **틀린 도구**다. 요청 두 개가 서로 다른
//     수집기로 동시에 들어오면 늦게 도착한 쪽이 앞선 요청의 바인딩을 갈아엎는다(조용히 남의 토큰으로 호출).
//     그래서 `withCollector(c, fn)` 로 **비동기 컨텍스트에만** 씌운다(AsyncLocalStorage — 요청별 격리).
//
//  해소 순서(3단 폴백 — 무중단 제1계약):
//   ① 바인딩된 수집기(org_collector) → ② 레거시 기본 인스턴스(org_collector 미마이그레이션분: org_connector)
//   → ③ env. 어느 단계가 비어도 다음으로 떨어지므로, org_collector 가 **텅 빈 배포는 종전과 완전히 동일**하다.
import { AsyncLocalStorage } from "node:async_hooks";

/** 수집기 바인딩 — 어느 인스턴스로 해소할 것인가. */
export interface CollectorBinding {
  id: number;
  presetKey: string;
  instanceKey: string;
  /**
   * 산출 정책(#1419 T3) — 이 수집기의 결과를 자료로 둘지 지식으로 올릴지. 미러가 라우팅에 쓴다.
   *  바인딩에 실어 나르는 이유: 미러(v6/connector-mirror)는 항목 단위로 불리는데 그때마다 DB 를 되묻으면
   *  항목당 쿼리 한 번이 붙는다. 프로세스가 곧 수집기 하나라 시작할 때 한 번 읽어 들고 다니는 게 맞다.
   */
  outputMode?: import("../org/ingest/ingest-classify.js").CollectorOutputMode;
  /** 지식 직행 시 적용할 규칙(대상 분류·기본 유형·이름 접두어). output_config 원문. */
  outputConfig?: Record<string, unknown>;
  /**
   * 바인딩할 때 읽은 설정 판(org_collector.version, #4059). 설정이 바뀔 때마다 올라간다.
   *  노션 전체 점검 스윕이 «이 run 이 본 범위가 지금 설정의 범위인가» 를 이 값으로 가른다.
   */
  version?: number;
}

// ── 해소 캐시 ──
//  ⚠ 키에 **수집기 id 가 반드시 들어간다**(`<워크스페이스>:<collectorId|_>:<system>`). system 만으로 키를 잡으면 게이트웨이에서
//   먼저 조회한 수집기의 토큰이 캐시에 눌러앉아, 그 다음 요청이 다른 수집기를 물어도 그 값을 돌려준다 —
//   '남의 워크스페이스 토큰으로 호출'이라는 조용하고 위험한 오작동이 된다.
const _cache = new Map<string, Promise<Record<string, string | undefined>>>();

/** 프로세스 전역 바인딩(싱크 서브프로세스 전용). null = 레거시 단일 인스턴스 모드(종전 동작). */
let _boundCollector: CollectorBinding | null = null;
/** 요청 범위 바인딩(장수 게이트웨이) — 전역보다 우선한다. */
const _als = new AsyncLocalStorage<CollectorBinding | null>();

/** 지금 유효한 바인딩 — 요청 범위가 있으면 그것, 없으면 프로세스 전역. */
function activeBinding(): CollectorBinding | null {
  const scoped = _als.getStore();
  return scoped !== undefined ? scoped : _boundCollector;
}

/**
 * 이 **프로세스**를 한 수집기 인스턴스에 못 박는다(#1419 T1). run-sync 가 첫 해소보다 먼저 부른다.
 *  ⚠ 장수 게이트웨이에서는 쓰지 마라 — 동시 요청이 서로의 바인딩을 덮는다. 거기선 withCollector 를 쓴다.
 */
export function bindCollector(c: CollectorBinding | null): void {
  _boundCollector = c;
}

/**
 * fn 을 이 수집기 바인딩 **안에서** 실행한다(게이트웨이 REST 경로용 — 요청별 격리).
 *  AsyncLocalStorage 라 동시 요청끼리 섞이지 않고, fn 이 끝나면 바인딩도 함께 사라진다.
 */
export function withCollector<T>(c: CollectorBinding | null, fn: () => Promise<T>): Promise<T> {
  return _als.run(c, fn);
}

/**
 * (#5999) 범위 덮어쓰기 — 단위 관리 수집기의 실행(run-sync)이 «이번 판에 읽을 단위» 로 프리셋의 범위 칸을 덮는다.
 *  커넥터 모듈은 그 사실을 모른 채 종전대로 제 설정을 읽는다(무엇을 읽을지는 수집 단위 표의 담당 판정이 정한다 — unit-scope.ts).
 *  바인딩된 수집기의 해소에만 적용되고, 걸거나 풀 때 해소 캐시를 비운다(판마다 범위가 다르다).
 *  ⚠ 프로세스 전역이다 — 수집기 실행 프로세스 전용. 장수 게이트웨이에서 쓰지 마라(bindCollector 와 같은 이유).
 */
let _scopeOverride: Record<string, string> | null = null;
export function setScopeOverride(o: Record<string, string> | null): void {
  _scopeOverride = o && Object.keys(o).length ? { ...o } : null;
  _cache.clear();
}

/** 지금 바인딩된 수집기(없으면 null) — run-sync·clickup 커서가 네임스페이스 계산에 쓴다. */
export function boundCollector(): CollectorBinding | null {
  return activeBinding();
}

/**
 * 지금 맥락의 커서 네임스페이스 — connector_state(system, instance) 의 instance.
 *  바인딩이 없으면 종전 그대로 '_'(레거시 단일 인스턴스). 그래서 마이그레이션된 기본 수집기가
 *  instance_key='_' 를 물려받으면 **커서가 그대로 승계**된다(전체 재수집 없음).
 */
export function collectorInstanceKey(): string {
  return activeBinding()?.instanceKey ?? "_";
}

/**
 * 미러 행에 남기는 **수집기 표식**(#4059) — `<프리셋>:<커서 네임스페이스>`.
 *  한 외부 워크스페이스를 수집기 여럿이 나눠 맡으면 미러 행(external_instance 축)을 함께 쓴다. 그때 «이번 run 이
 *  못 본 것 = 사라진 것» 이라는 스윕 추론은 **그 수집기가 맡은 행에서만** 참이라, 누가 어느 행을 봤는지를 행에 남긴다.
 *  커서 네임스페이스와 같은 축이라 같은 instance_key 로 다시 만든 수집기는 커서와 함께 표식도 이어받는다.
 *  프리셋이 키에 들어가는 이유: instance_key 는 프리셋 안에서만 유일하다(org_collector_instance_uq).
 *  바인딩이 없으면(레거시 단일 인스턴스) `<system>:_` — 마이그레이션된 기본 수집기(instance_key='_')와 같은 값이다.
 */
export function collectorClaimKey(system: string): string {
  const b = activeBinding();
  return `${b?.presetKey ?? system}:${b?.instanceKey ?? "_"}`;
}

/** 이 설정에는 토큰이 없다 — 물어볼 수 없었을 뿐, 거절당한 것도 자료가 사라진 것도 아니다. */
export class NotConnected extends Error { override name = "NotConnected"; }

/**
 * 커넥터 config 해소. 반환 객체의 키 = CONNECTOR_SPECS[system].fields[].key.
 * 백엔드 = 바인딩된 수집기 → org_connector(레거시 기본) → env 폴백. 미지정/빈 문자열은 undefined 로
 * 정규화(종전 falsy 검사와 동치). 미정의 system 은 빈 객체.
 */
export function resolveConnectorConfig(system: string): Promise<Record<string, string | undefined>> {
  const bound = activeBinding();
  // 바인딩의 프리셋이 물어본 system 과 다르면 그 바인딩은 이 조회에 무관하다 — 레거시 키로 떨어뜨려
  //  캐시가 인스턴스별로 쪼개지지 않게 한다(한 프로세스가 남의 system 을 곁다리로 읽는 경로).
  const scope = bound && bound.presetKey === system ? String(bound.id) : "_";
  const cacheKey = `${currentTenant()?.id ?? ""}:${scope}:${system}`;   // 수집기를 묶지 않은 기본 설정(_)은 워크스페이스마다 다르다
  let p = _cache.get(cacheKey);
  if (!p) {
    p = loadConnectorConfig(system, bound && bound.presetKey === system ? bound : null);
    _cache.set(cacheKey, p);
  }
  return p;
}

// 🔴 이 폴백을 **조용히** 하지 않는다. 폴백 자체는 옳다(테이블 부재 배포도 돌아야 한다). 문제는 침묵이었다 —
//  테넌트 바인딩 누락으로 DB 가 42704 로 거부한 것이 「토큰 미설정」 에러로 표면화되어, 원인을 «토큰 문제» 로
//  오진하게 만들었다(2026-09-21 실측: 아웃바운드 크론이 매 틱 죽는데 토큰은 멀쩡했다). 동작은 그대로 두고
//  **왜 env 로 떨어졌는지**만 남긴다 — 설정 캐시 세대당 (system, 계층) 별 1회(resetConnectorConfigCache 가 함께 비운다).
const _warnedConfigRead = new Set<string>();
function warnConfigReadFailed(system: string, table: string, e: unknown, collectorId?: number): void {
  const key = `${system}:${table}`;
  if (_warnedConfigRead.has(key)) return;
  _warnedConfigRead.add(key);
  logger.warn({ system, table, collectorId, err: (e as Error)?.message ?? String(e) },
    "커넥터 설정을 DB 에서 읽지 못해 다음 계층으로 폴백합니다 — 토큰이 비어 보이면 이 원인부터 보세요");
}

async function loadConnectorConfig(
  system: string, bound: CollectorBinding | null,
): Promise<Record<string, string | undefined>> {
  const spec = CONNECTOR_SPECS[system];
  const out: Record<string, string | undefined> = {};
  if (!spec) return out;

  // ── 백엔드: 수집기 인스턴스 → org_connector(레거시) → env 폴백 ──
  //  관리탭이 저장한 값이 있으면 그걸 쓰고(시크릿은 secret-box 복호화), 없거나 DB 미연결이면 env 로 폴백한다
  //  (byte-identical 무중단 — DB 부재·마스터키 부재·행 부재·복호화 실패 전부 env 로 수렴). 캐시라 조합당 1회 조회.
  let dbConfig: Record<string, unknown> = {};
  let dbSecrets: Record<string, unknown> = {};
  // ① 바인딩된 수집기 — 호출자가 프리셋 일치를 이미 확인해 넘긴다(불일치면 null).
  if (bound) {
    try {
      const r = await itemsPool.query<{ config: Record<string, unknown> | null; secrets: Record<string, unknown> | null }>(
        `SELECT config, secrets FROM org_collector WHERE id=$1`, [bound.id]);
      if (r.rows[0]) { dbConfig = r.rows[0].config ?? {}; dbSecrets = r.rows[0].secrets ?? {}; }
    } catch (e) { warnConfigReadFailed(system, "org_collector", e, bound.id); /* 테이블 부재(마이그레이션 전) → 아래 레거시 경로로 */ }
  }
  // ② 레거시 기본 인스턴스(org_connector) — **바인딩이 없을 때만** 본다.
  //  ⚠ 바인딩이 있으면 이 층을 건너뛴다. 안 그러면 새로 만든 수집기(아직 토큰 미입력)가 기존 기본 인스턴스의
  //   토큰을 조용히 물려받아 **남의 워크스페이스를 긁는다** — 게다가 커서 네임스페이스는 달라서 같은 자료를
  //   처음부터 다시 훑는다. 수집기는 자기 설정으로 완결돼야 하고, 빈 필수값은 화면이 막는다(저장 시 검증).
  //   마이그레이션이 기존 값을 수집기로 복사하므로 이 생략으로 잃는 것은 없다(기본 인스턴스는 자기 값을 갖는다).
  let legacyConfig: Record<string, unknown> = {};
  let legacySecrets: Record<string, unknown> = {};
  if (!bound) {
    try {
      const r = await itemsPool.query<{ config: Record<string, unknown> | null; secrets: Record<string, unknown> | null }>(
        `SELECT config, secrets FROM org_connector WHERE system=$1`, [system]);
      if (r.rows[0]) { legacyConfig = r.rows[0].config ?? {}; legacySecrets = r.rows[0].secrets ?? {}; }
    } catch (e) { warnConfigReadFailed(system, "org_connector", e); /* 테이블 부재/DB 미연결 → 전량 env 폴백 */ }
  }

  for (const f of spec.fields) {
    let v: string | undefined;
    if (f.secret) {
      // 시크릿: DB 암호문 복호화(gcm$…). 암호화 안 된 평문 저장분도 관용. 실패/부재면 미확정(→다음 단계).
      const enc = dbSecrets[f.key] ?? legacySecrets[f.key];
      if (typeof enc === "string" && enc) v = isEncrypted(enc) ? (tryDecryptSecret(enc) ?? undefined) : enc;
    } else {
      // 비밀 아닌 설정: DB config 평문.
      const c = dbConfig[f.key] ?? legacyConfig[f.key];
      if (typeof c === "string" && c) v = c;
    }
    if (v == null || v === "") v = process.env[f.env]; // env 폴백
    out[f.key] = v != null && v !== "" ? v : undefined;
  }
  // ── (#5999) 범위 덮어쓰기 — 바인딩된 수집기의 이번 판 범위(맡은 단위). 프리셋 필드에 있는 범위 칸만 덮는다(자격 칸은 못 덮는다). ──
  if (bound && _scopeOverride) {
    for (const f of spec.fields) {
      if (f.secret || !Object.prototype.hasOwnProperty.call(_scopeOverride, f.key)) continue;
      out[f.key] = _scopeOverride[f.key] !== "" ? _scopeOverride[f.key] : undefined;
    }
  }
  // ── 슬랙 토큰 출처(#1881) — token_source 가 있으면 붙여넣기·env 값을 **덮어쓴다**(출처를 명시했으면 그 출처만). ──
  if (system === "slack" && out.token_source) {
    const r = await resolveSlackTokenSource(out.token_source, vaultReader);
    if (r) {
      if (r.warning) console.warn(`slack token_source: ${r.warning}`);
      out.user_token = r.user_token;
      out.bot_token = r.bot_token;
    }
  }
  // ── 노션 토큰 출처(#1881 N3) — 같은 규약: 출처를 명시했으면 그 출처만(붙여넣기·env 덮어씀). ──
  if (system === "notion" && out.token_source) {
    const r = await resolveNotionTokenSource(out.token_source, notionVaultReader);
    if (r) {
      if (r.warning) console.warn(`notion token_source: ${r.warning}`);
      out.token = r.token;
    }
  }
  // ── 피그마 토큰 출처(#1881 F5) — 같은 규약. 다만 여기 담기는 건 OAuth 토큰이 아니라 개인 액세스 토큰(PAT)이다:
  //  공개 OAuth 앱은 파일 열거 엔드포인트를 못 써서 팀 전체 수집이 PAT 로만 성립한다(figma-token-source.ts 참조).
  if (system === "figma" && out.token_source) {
    const r = await resolveFigmaTokenSource(out.token_source, figmaVaultReader);
    if (r) {
      if (r.warning) console.warn(`figma token_source: ${r.warning}`);
      out.token = r.token;
    }
  }
  // ── ClickUp 토큰 출처(#2247) — 같은 규약(출처를 명시했으면 그 출처만). 개인 API 토큰(pk_…) 평문.
  if (system === "clickup" && out.token_source) {
    const r = await resolvePlainTokenSource(out.token_source, plainVaultReader(CLICKUP_TOKEN_KIND), CLICKUP_TOKEN_SPEC);
    if (r) {
      if (r.warning) console.warn(`clickup token_source: ${r.warning}`);
      out.api_token = r.token;
    }
  }
  // ── Zotero 키 출처 — 같은 규약(출처를 명시했으면 그 출처만). 개인 API 키 평문.
  if (system === "zotero" && out.token_source) {
    const r = await resolvePlainTokenSource(out.token_source, plainVaultReader(ZOTERO_TOKEN_KIND), ZOTERO_TOKEN_SPEC);
    if (r) {
      if (r.warning) console.warn(`zotero token_source: ${r.warning}`);
      out.token = r.token;
    }
  }
  // ── GitHub 토큰 출처(#2247) — 같은 규약. 묶음/정적·만료 갱신은 http_proxy 와 같은 부품(github-token-source.ts).
  if (system === "github" && out.token_source) {
    const r = await resolveGithubTokenSource(out.token_source, out.host ?? "github.com", githubVaultDeps);
    if (r) {
      if (r.warning) console.warn(`github token_source: ${r.warning}`);
      out.github_installation_id = r.installationId;
      out.token = r.token;
    }
  }
  // ── GitLab 토큰 출처(#2247) — 같은 규약 + host 가 비면 토큰 슬롯의 호스트를 쓴다.
  if (system === "gitlab" && out.token_source) {
    const r = await resolveGitlabTokenSource(out.token_source, out.host, gitlabVaultDeps);
    if (r) {
      if (r.warning) console.warn(`gitlab token_source: ${r.warning}`);
      out.token = r.token;
      if (r.host && !out.host) out.host = r.host;
    }
  }
  // ── Linear 토큰 출처(#2247) — 같은 규약(라이블리 앱 토큰 묶음, 만료 갱신은 http_proxy 부품).
  if (system === "linear" && out.token_source) {
    const r = await resolveLinearTokenSource(out.token_source, linearVaultDeps);
    if (r) {
      if (r.warning) console.warn(`linear token_source: ${r.warning}`);
      out.token = r.token;
    }
  }
  // ── 구글 토큰 출처(#1881 G3) — 같은 규약이되 **액세스 토큰이 아니라 갱신 자격 3칸**을 채운다.
  //  구글 액세스 토큰은 1시간짜리라 커넥터가 들고 있으면 곧 죽는다. google-auth.ts 의 교환·만료캐시 경로는
  //  그대로 두고 값의 출처만 붙여넣기 → 금고로 옮긴다(googleAccessToken 무변경).
  if (isGoogleCollectorSystem(system) && out.token_source) {
    const r = await resolveGoogleTokenSource(out.token_source, system, googleVaultReader);
    if (r) {
      if (r.warning) console.warn(`${system} token_source: ${r.warning}`);
      // 명시한 출처가 못 풀리면 **비운다** — 붙여넣기 값으로 조용히 떨어지면 "연결자가 나갔는데 옛 자격으로
      //  계속 긁는" 꼴이 된다(슬랙·노션과 같은 규약).
      out.client_id = r.client_id;
      out.client_secret = r.client_secret;
      out.refresh_token = r.refresh_token;
    }
  }
  return out;
}

/** 테스트/재설정용 — 해소 캐시 무효화(관리탭에서 config 갱신 후 등). */
export function resetConnectorConfigCache(): void {
  _warnedConfigRead.clear(); // 캐시 세대가 바뀌면 warn 도 다시 한 번 낼 수 있어야 한다(재발 은폐 방지).
  _cache.clear();
}
