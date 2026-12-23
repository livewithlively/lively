# Lively

*[한국어](architecture.ko.md)*

Lively's **unified context store** — a single in-house **MCP gateway** that every local AI tool (Claude Code · Codex · OpenCode · Antigravity CLI · Grok Build · Cursor …) connects to.
It exposes organizational knowledge (WIKI) · taxonomy (category) · projects/tasks · domain context · DB (read-only)
in one place, governed by **per-user authentication + scopes**. The gateway also runs the web UI · web terminal · collectors · scheduler.

```
Local CLIs ──(Streamable HTTP /mcp, Bearer)──▶ this gateway ──▶ knowledge (WIKI) · taxonomy/projects/tasks · context · DB (read-only)
                                                   └ single boundary for auth · scopes · audit
```

> If only local CLIs and in-house browsers connect, **no public exposure is needed.** An intranet URL is enough.
> (Connecting external chat surfaces such as claude.ai or ChatGPT via OAuth requires a public address they can reach.)
> Note, however, that model inference goes to an LLM cloud, so **tool results (code, DB data) are sent out as context** —
> if compliance applies, consider PII masking or a self-hosted model.

## Structure

| Area | File | Notes |
|---|---|---|
| Entry point | `src/index.ts` · `src/boot/mcp-transport.ts` | Express + Streamable HTTP + bearer auth |
| Server assembly | `src/server.ts` · `src/mcp/dynamic-tools.ts` · `src/mcp/app-declared-tools.ts` | Registers the capability layer — the MCP surface is auto-registered from `expose.mcp:true` capabilities (single SoT — no hard-coded count; the actual set is decided by `buildToolCandidates`/`isToolExposed` in `src/capabilities/index.ts`) + web-defined `org_tool` (http_proxy) **registered dynamically** on `/mcp` (SSRF guard) · built-in on/off gating + app manifest `mcp_tools` **registered per request in the version the caller sees** (gateway-written text only before consent · executed by executors in `src/apps/app-mcp-executors.ts` — #5050 · first executor `server` = calls the app server route synchronously on the caller's behalf (claim identity) · tools over 30 s run as a background job the gateway waits on, `src/apps/app-mcp-server-executor.ts` · `src/apps/app-server-call.ts` — #5053) |
| **Security boundary** | `src/context.ts` | `resolveUser → requireScope` — the first line of every tool |
| Auth | `src/auth/bearer.ts` | Static tokens (`AUTH_TOKENS_JSON`) + **DB tokens** (`auth_token`, sha256 · instant revoke · no restart needed). Tokens issued by the OAuth 2.1 authorization server (`src/org/auth/oauth-*.ts`, #1473) also land in the same `auth_token` and go through this verifier |
| **Capability layer** | `src/capabilities/*` | op = single definition of schema · scope · handler + selective exposure via `expose{mcp,rest}` — knowledge · categories · projects-v6 · task-v6 · activity · context · domainmap-curation · **delivery (web admin/delivery)** |
| **Delivery/admin** | `src/capabilities/delivery.ts` (+ `delivery/`) | The web `/ui` 'Admin' tab — org-content (enforced rules · context · WIKI index · members) · tokens · **custom hooks (`org_hook`) · AI tools (`org_tool`) · MCP servers · runtime settings**. admin/runtime scope · exposed over both REST (web) and MCP (agents) (#549 — revocable DB tokens only; every write is audited in `org_content_audit`). A per-item 'effect on members' meaning panel + auto-approve |
| **Org knowledge (WIKI)** | `src/capabilities/knowledge.ts` (+ `knowledge/`) | `knowledge_save`/`knowledge_grep`/`knowledge_search`/`knowledge_get`/`knowledge_list`/`knowledge_set_lifecycle`/`knowledge_set_wiki`/`knowledge_set_searchable` (exclude from agent search, auto-recall and embedding; human screens still find it, marked)/`knowledge_link_category`/`knowledge_delete` (trash · humans only) — the single `knowledge` table is the source of truth (SoT). New saves require one category + a type (page-type) (#290). See §SoT below |
| **Taxonomy (category)** | `src/capabilities/categories.ts` | `category_*` (create/update/get/list/delete · edge_*) — business · product · system taxonomy. **Product category = domain** (repo-independent, single `category` table) |
| Projects/tasks | `src/capabilities/projects-v6.ts` · `src/capabilities/task-*.ts` · `src/capabilities/activity.ts` | `project_*_v6`/`task_*_v6`/`activity_*` |
| Domain context | `src/capabilities/context.ts` | `context_overview`/`debt_list`/`repo_*`/`domainmap_proxy` — domainmap reads (direct reader functions) + repo management. (`all_domains` · `domain_list`/`domain_get` were **removed** — replaced by v6 `category_*`) |
| domainmap engine | `src/domainmap/` | Absorbed engine module — `db.ts` (re-export shim for the items DB pool — the real one is `src/db/client.ts`) · `core/` (reconcile · changelog · mappings · debts · domain-debt · refresh · refresh-fs · repos · scan-fs · schema) · `cli.ts` (host CLI) · `webhook.ts` (HMAC push-refresh) · `git-pull.ts` (scheduler polling refresh) (unified DB — `ITEMS_DATABASE_URL`) |
| **AI browser (#4993)** | `src/browser/relay.ts` · `src/browser/routes.ts` · `src/capabilities/browser.ts` · `web/v2/browser-host.ts` · `web/v2/browser-host-kit.ts` · `web/v2/browser-tabs.ts` · `web/v2/remote-web.ts` | `browser_*` tools (status · tabs · navigate · screenshot · act · read · fill · upload · text · eval · console · dialog · handoff) drive a tab in the member's **desktop app** (the session's side-pane [Web]) — the gateway relays each command over SSE to that member's app screen (`GET /api/ui/browser/host/stream`, Bearer only) and takes the result back by POST; relay key = tenant slug + member, scope `memory`, app principals refused. Page dialogs (alert · confirm, #5883) are taken off Electron's window-modal sheet by the desktop main (`desktop/main/browser-surface.mjs` `createDialogBroker`, private `-run-dialog` event) and drawn on that tab instead — the human or `browser_dialog` answers. A host that let a command time out ranks last until it speaks again. The AI's ⌘/Ctrl+A · Z · Shift+Z run inside the page (`pageEditCommand`), not via `<webview>.selectAll()`/`undo()`/`redo()`, which act on whatever holds the window's focus — the shell, once the focus guard hands focus back (#6522). The AI's Tab is sent inside the focus guard's hold (`holdFocus`), so tabbing past the page's last field does not move the shell's keyboard focus or scroll (#6540). When a shell iframe (terminal · file preview) disappears, `web/v2/frame-focus.ts` re-announces the shell's focused frame — otherwise Chromium's record of it stays empty and a click into a `<webview>` never moves the keyboard there, so typed text goes to the shell (#6721; measured with `desktop/tools/key-probe`). Typed text · eval code · URLs are kept out of `mcp_call_log` (`SECRET_ARG_FIELDS` · `ORIGIN_ONLY_ARG_FIELDS`). Single-process in-memory relay (same premise as the notify bus) |
| DB | `src/tools/db.ts` | `db_sources` / `db_schema` / `db_query` — multiple data sources (`source` argument · registered in `org_db_source`), firewall · RLS · timeout · audit |
| DB safeguards | `src/db/firewall.ts` · `src/db/sources.ts` | Single SELECT only + blocks dangerous functions (`set_config`/`current_setting`, etc.) + denies sensitive tables (`auth_token` · `org_*`) · source registry |
| RLS example | `sql/rls-example.sql` | Read-only role + row policies |
| Client registration | `scripts/register-clients.sh` | Registers 4 clients |

> The old `memory_*` (retired 2026-06-24) · `ctx_*` (absorbed) · `search_items`/`get_item` · `propose_domain`/`domain_set_should` · old `pm_task_*` have all been merged into the `knowledge_*`/`category_*`/`task_*_v6` surfaces above. The `code_*` tools were cut.

## Code structure conventions (set by the #1313 structural refactoring campaign)

We split files that had grown to thousands of lines from features piled on top of each other, along clear axes. Know these three things before adding new code.

### ① Subsystem directories — where files live

| Directory | Responsibility |
|---|---|
| `src/capabilities/` | **Surface** — op (schema · scope · handler) definitions and `expose{mcp,rest}`. Subfolders (`knowledge/` · `delivery/`) split large surfaces |
| `src/v6/` | **Canonical store layer** — one file per entity + co-located tests. Its own conventions are in [`src/v6/README.md`](../src/v6/README.md) |
| `src/org/` | Org settings · delivery (rollout/onboarding) · credential vault · auth · collection policy stores |
| `src/db/` | The **generic** `db_query` stack (firewall · masking · source registry · access audit). It must not know the ontology — code that does lives only in `src/db/self/` |
| `src/domainmap/` | Domain map engine (`core/` + CLI + webhook + git polling. Shares the DB pool in `src/db/client.ts`) |
| `src/connectors/` | Collection connectors (Slack · Notion · GitHub … — registry in `index.ts`) + incremental sync runner (`run-sync.ts`) |
| `src/apps/` | App (agent · tool) package loader · installation · worker execution host (#1780) |
| `src/enterprise/` · `src/ee/` | The Enterprise boundary — `src/enterprise/` is the core-side hook registry and dynamic loader; `src/ee/` is the optional module (commercial license). The core never imports `src/ee/` statically |
| `src/node/` · `src/terminal/` · `src/sessions/` · `src/preview/` · `src/scheduler/` · `src/broker/` | Worker nodes · terminal · session logs · preview environments · cron · broker |
| `web/*.ts` (root) | One tab/screen module = one file |
| `web/lib/` | Framework-free **shared layer** (dom · net · format · markdown · state · overlay · avatar …). **Never imports a page** (machine-checked) |
| `web/v2/` | The new app shell (#1719) — left rail · sidebar · app instances · docked panes. Its root is `web/v2/main.ts` |
| `web/dash/` · `web/projects/` · `web/taskmodal/` · `web/editor/` · `web/terminal/` | Pieces of large screens split along their axes (home shell + widgets / board · detail parts / task modal sections / block editor / terminal parts). The same-named `web/<x>.ts` (for the dashboard, `web/dashboard-home.ts`; for the editor, `web/block-editor.ts`) is the barrel |
| `web/app-ui.ts` · `web/app-kit.ts` · `web/app-shell.ts` | The only file that loads app-folder screens (`apps/builtin/<app>/ui/main.ts`) and passes shell questions to them (`askAppUi`), the component kit apps import as `@lively/ui`, and the shell functions built-in apps import as `@lively/shell` (#6759) |
| `web/standalone/` | Separate tsconfig — for classic `<script>` standalone pages. **Must not be mixed into the SPA bundle (`public/app`)** |

`public/app/` · `dist/` (+ standalone page bundles such as `public/terminal.js`) are **build outputs** — web outputs are kept out of git just like `dist/` (#2054), and `npm run build` produces them. Don't edit them by hand.

### ② The barrel pattern — keeping old import paths alive

When splitting a large file, we don't change dozens of consumers in one commit. Instead, **the original file name stays as a re-export-only barrel**
(`web/taskmodal.ts` · `web/admin.ts` are pure barrels, `web/core.ts` is a gate + barrel, `web/learn.ts` only for its UI-primitive part).

- **No logic in barrels.** The real code lives in modules whose names say what they do.
- **Don't add new symbols to barrels.** New consumers import directly from the real module — routing through a barrel creates
  **fake ownership** by passing through symbols whose ownership has already moved, and that was the main cause of circular imports.
- Barrels only **shrink**. When a barrel has zero consumers, delete the file.

### ③ Four resident gates — machines guard the structure

CI, not human eyes, catches refactors that quietly break something. If you touched the structure, run all four.

| Gate | Command | Accident it prevents |
|---|---|---|
| **Runner** | `node scripts/run-tests.mjs` | General unit regressions. Auto-discovered from source globs, so **adding a test = just creating the file** (no registration). Runs **in parallel (`-j`) and to the end even on failure**, collecting failures into one report at the end (#1431 — measured 121s→42s). Tiers and options: [`scripts/README.md`](../scripts/README.md) |
| **Surface snapshot** | `node dist/capabilities/surface-snapshot.test.js` | MCP/REST ops quietly disappearing, or schemas · paths · order changing, while files are moved and split. If this turns red in a refactoring commit, **that itself is the regression signal** — use `UPDATE_SURFACE_SNAPSHOT=1` only for intentional surface changes |
| **Boundaries** | `node scripts/check-imports.mjs` | New circular imports (known leftovers are listed with their owning item) · layer-violating edges (store→surface, store→express, generic db→ontology, `web/lib`→page) · new large files over 500 lines (warning) |
| **Bundle** | `npm run build` (built into `scripts/build-node-agent.mjs`) | DB-related modules newly landing in the worker node agent bundle — the '**no DB on nodes**' contract. There are two lists (#2165): approved `scripts/node-agent-allowed-modules.json` (what nodes actually use — a person decides and moves entries by hand) · debt `scripts/node-agent-known-debt.json` (what should come out — it only shrinks, and is re-frozen only via `UPDATE_NODE_AGENT_ALLOWLIST=1`). A module in neither list fails the build. `node scripts/node-agent-bundle-map.mjs` shows the edges to cut |

**A file's first lines (the header) are a contract.** It's the first place an AI reads, so if it's wrong, grep-based navigation goes astray entirely.
Write a one-line role + consumers + import-direction rules, and **when you move or split a file, fix its header too**
(good examples: the `web/wiki-*.ts` family). If a name doesn't match the role, rename the file.

## The source of truth (SoT) for org knowledge = the single `knowledge` table

The **only home** for **our knowledge** (decisions · designs · runbooks · curated notes) is **the v6 `knowledge` DB table**. Record the **full text** in-flow, right there, with `knowledge_save` — don't create new `.md` files in the repo or write file pointers. Injection · search · publishing · static fallback all come from **the single DB `knowledge` source**, and there is no runtime/boot path that reads a file tree as canonical. (For background and design, see the wiki: `knowledge_grep "context-os"` / `knowledge_grep "design-doc"`.)

- **`.md` files in the repo (root design docs · the former `research/*.md`) = retired from the knowledge SoT** — demoted to backups/generated output; new org knowledge goes into `knowledge`, not the repo.
- **External originals** (ClickUp · Notion · code) are owned externally → the gateway keeps them only as **mirrors (provenance=observed)**. Don't duplicate them; author only derived insights separately.
- The taxonomy is `category` (business · product · system) — **product category = domain** (repo-independent). `knowledge_link_category` links knowledge ↔ categories.

## Permission scopes (scope)

Single source of truth for allowed scopes: **`src/auth/scopes.ts`** (the types union · web `mw()` · token validation are all derived from it; `src/capabilities/scopes.ts` is a re-export shim). Scopes are granted to tokens/members and required by capabilities and MCP tools.

| scope | Meaning |
|---|---|
| `items` | External-app tool calls — the call scope of the http_proxy presets (Slack · GitHub · Google, etc.) and MCP proxies (Notion · Linear), for both read and write tools — plus the GitHub connection. Despite the name, this is not "item lookup" |
| `context` | Domain map · repo registry · categories · teams, plus delegation (`delegate_*`) · agent jobs · NAS files |
| `memory` | Org content — most surfaces, including knowledge · projects/tasks · sources. The default member scopes are `items` · `context` · `memory` · `db` · `code` |
| `db` (`db:<source>`) | `db_query`/`db_schema` (all sources or a specific source) |
| `admin` | Data/policy administration (sections · members · WIKI index · tokens · publishing) |
| `runtime` | **Defines what runs on member machines** — custom hooks · AI tools. Separate from admin (admin ⊉ runtime) |
| `code` | Code-work extras — preview environments · repo branches · stack profiles · broker runs |

- **Static tokens (`AUTH_TOKENS_JSON`) are refused for admin/runtime actions** (`DANGEROUS_SCOPES`) — no fleet code/policy changes with an unrevocable token (kill-switch). Only DB tokens (`auth_token`, instant revoke) can exercise admin rights.
- Web `mw()` treats unknown scopes as **fail-closed (403)** — this closes the hole where a missing branch lets a request "pass on authentication alone".

### New permission model (in transition, #5799)

The seven scopes above are being replaced by **10 feature areas × a level (read · write) + 4 roles**. The enforcement points (MCP and REST adapters · the app screen bridge · external-app tools) share one decision, `permits`: **only a principal that carries the new `grants`** is judged by the new rule, while a principal with old scopes only is judged exactly as before. `grants` is attached only to principals of **members that have a role** (`org_member.role` — `role` · `grants` on `org_member_upsert`). Nothing changes for a member without a role.

| Permission | UI name | Covers |
|---|---|---|
| `content` | 맥락 | Knowledge · sources · projects · tasks · categories · domain map · shared-folder files |
| `pipeline` | 수집 · 증류 | Collectors · distillers · classifiers · managers · schedules · alerts · embeddings · AI delivery |
| `external` | 외부 앱 | External-app tool calls (granted per app) |
| `code` | 코드 | Reading repo revisions · the repo registry (granted per repo) |
| `session` | 세션 | Web terminal sessions · browser tools |
| `run` | 원격 실행 | Delegation · agent jobs · preview environments |
| `db` | DB | DB queries (granted per source — denied by default) |
| `admin` | 관리 | Members · teams · visibility policy · DB sources · app installation |
| `secrets` | 자격 | Tokens · service logins · OAuth app registration |
| `harness` | 하네스 설정 | Custom hooks · AI tool definitions · harness assets |

- Definitions · translation from the old scopes · roles (guest · member · admin · owner): **`src/auth/permissions.ts`**. Capability → permission table: **`src/capabilities/permission-map.ts`**.
- The level is derived from whether the capability mutates the context store (`capMutates`). Targets (DB sources · repos · external apps) are not encoded in the permission name; people and teams are granted on the target.
- **When you add a capability that has a scope, add one line to the table** — otherwise `permission-map.test` fails and names it.
- That test checks every capability against every combination of old scopes: what an old scope allowed is still allowed after translation, and nothing widens toward the dangerous permissions. Capabilities that are narrowed on purpose are listed in `NARROWED` with the reason.
- **Role storage**: `org_member.role` (guest · member · admin · owner) + `org_member.grants` (individual permissions on top of the role). Assigning a role also writes a mirror of the new permissions in old scope names into `scopes` (for code that still reads `scopes` and for rollback — never used for decisions). Tokens and app principals of a role member carry "the member's permissions ∩ the issued ceiling (token scopes · app consent)" (`principalGrants` · `cappedGrantsField`). You cannot grant write on a dangerous permission you do not hold. DB sources are denied by default for role members (until per-source grants land). Both columns are read as `to_jsonb(row) -> 'role'` to survive the rollout window.
- **New members are created with a role**: a member created with neither a role nor `scopes` (admin form, REST, MCP) and company-account auto-provisioning get the member role (`DEFAULT_MEMBER_ROLE`). Creating with `scopes` only, or with an explicit `role: null`, still makes a legacy member (old clients, permissionless system members). The admin form no longer offers the legacy mode for new or role-based members; its "pick individually" choice is stored as the guest role plus per-permission grants. Existing legacy members stay as they are until given a role.
- **Moving legacy members**: `org_member_role_plan` (preview) and `org_member_role_apply` move legacy members to roles. The plan is computed in `auth/role-migration.ts` — `admin`+`runtime` → owner, `admin` → admin, otherwise member. If the member role would widen what the person has today (anything beyond harness-settings read and the DB query entitlement), they instead get the guest role plus their current permissions as individual grants. Members with no permissions are not moved. Members who queried via legacy `db` are designated on the currently registered sources (designation first, role second). The member list shows "move to roles" to admins only while legacy members remain.
- **Permissions from teams**: a team (org team or permission group) can carry a role (`team.access_role`) and individual grants (`team.access_grants`). A member's permissions = own role ∪ own grants ∪ what their non-archived teams give (`memberGrants`) — added **only for role-based members**; legacy members are unaffected by team membership. The three member readers (roster, web session, token auth) share one SQL fragment (`org/store/team-access-sql.ts`), so team and membership changes apply from the next request (nothing is denormalized). The principal's `scopes` mirror the effective permissions (`effectiveScopes`; the stored mirror reflects only the member's own). Putting permissions on a team, or adding someone to a team that carries them, is subject to the "you cannot give a dangerous write you do not hold" rule (`ungivable`), and once any team carries permissions team editing is admin-only. The member view shows where each permission comes from (role, individual grant, team name) via `grantSources`.
- **Updating the gateway does not change member permissions** (2026-12-02 incident — automatic migration moved a shared-seat account to the member role, its permission copy gained `code` and `db`, the seat was judged elevated and switched off, and scheduled AI runs were refused): automatic migration (`member-role-migration` — `org/role-migration-apply.ts sweepLegacyMembers`) is **off by default** and moves members only with `LIVELY_ROLE_MIGRATION=auto`. Admins migrate after reviewing the preview (`org_member_role_apply`). Shared-seat accounts are never moved by either path (skip `shared-seat`), and the opted-in automatic migration also skips non-human accounts (skip `non-human`). The same sweep restores shared-seat accounts that the automatic migration moved and nobody has touched since. The role combination for a shared seat is guest plus content write and external write (`ai-runs/plan.ts SEAT_ROLE`). Migration stays lossless: anything the role would lower is kept as an individual grant (keep), and legacy `db` continues as the all-sources designation (`org_db_source_grant.source = '*'` — current and future sources, including the built-in self source). Members with no permissions are not moved. By the same principle the capability map's `NARROWED` is empty (team editing and the collector-settings read are back where they were; the admin-only rule once teams carry access is the handler's conditional check). **Per-repo designation must follow the same principle when it is built** — people who hold code permissions today keep seeing and editing every repo, including ones registered later.
- **External tool servers and harness components in app installs** (#5806): setting or changing an external tool server's connection, auth or control fields (URL, command, transport, lane, auth env, call scope, level, PII scrub, argument logging, auth kind, auth scope key, auth mode — only the fields the lane actually uses) requires harness-settings write (legacy `runtime`) (`org/delivery/mcp-server-control.ts`). Saving a preset as-is, toggling, note and sort stay at collect-and-distill write. The check runs right before the write against the same prior row (`upsertMcpServer`'s `authorize`). Admin app install (`org_app_install`) requires the same permission when the package carries skills, external tool servers or HTTP tools. The refresh diagnostic probe never carries the SigV4 secret, and the probe to the server URL runs only for static tokens (`diagProbePlan`).
- **Job permission ceiling** (#5806 follow-up): a job never exceeds the principal that started it. When the starter is narrower than the member's current permissions (team grants included) — a token minted with chosen scopes or a source-limited DB token — that range becomes the job's ceiling (`auth/job-ceiling.ts`). App jobs record it in `org_app_job.scope_ceiling`, cut the run identity to it and hand it to jobs started inside. Agent jobs record it in `org_agent_job.scope_ceiling` and mint their token within it when the runner boots. Jobs started by an unnarrowed member or by an app server are unchanged, and the app AI run path does not carry the ceiling yet.
- **Target grants — DB sources**: `org_db_source_grant` (source × member · team). A role member needs **both** the `db` permission and this grant to query a source (`dbSourceAllowed` in `org/store/db-source-grants.ts`, used by `db_sources` · `db_schema` · `db_query`). Grants are read and replaced with `org_db_source_access` · `org_db_source_access_set` (admin). Members without a role are unaffected.
- **Team kind**: `team.kind` = `team` (affiliation) | `group` (permission group). Access checks treat both the same (`team_member`); only where they are shown differs (`teams` · `groups` in `whoami`). Once a team is the subject of a DB grant, editing teams becomes admin-only (`anyTeamGrant`).
- `cap-permission.test` checks that a principal with old scopes only gets **exactly the same** decision as before for every capability × all 128 scope subsets. When you add an enforcement point, do not call `scopes.includes(...)` directly; use `permits(user, oldScope, need)` (or `capAllowed` · `isAdmin` · `canManageWorkspace`).

## Running

```bash
cp .env.example .env      # fill in tokens/DB
npm install
npm run build             # or: npm run dev
npm start
curl localhost:8080/healthz
```

For long-running (background) use, redirect **logs to `logs/gateway.log` (inside the repo, a durable location)**:

```bash
nohup node --env-file-if-exists=.env dist/index.js >> logs/gateway.log 2>&1 &
```

Don't redirect to `/tmp` — operational logs such as write audits vanish on reboot (per-op durable audit
is kept separately in the items DB audit table, but logs also belong in a durable location by default).

Docker: `docker compose up -d` starts only the store (items-db, pgvector) — the gateway runs natively on the host by default (`deploy/`).
To run the gateway in a container too: `docker compose --profile gateway up -d --build`

## Vector/hybrid search (optional — #172)

Knowledge search has two tools: **`knowledge_search`** (the default for finding — fuses lexical **BM25** ∪ vector embeddings with **RRF** (`Σ 1/(rank+60)`); takes natural language, keywords, or identifiers) + **`knowledge_grep`** (literal match · regex · counts, ripgrep-style — always works). It retrieves by meaning even when the words do not appear verbatim.

The lexical index lives in plain tables with no extension (`knowledge_lex_doc` · `knowledge_lex_posting` — tokenizer rules in `src/v6/knowledge-lex.ts`). A housekeeping sweep aligns it with `knowledge` every minute; until 98% of documents are indexed, or if the SQL fails, search falls back to the grep channel. These are derived tables — empty them together with `knowledge_chunk` and the sweep rebuilds them. If you change the tokenizer rules, bump `LEX_RULES_VERSION`. Queries containing identifiers (issue numbers, file paths) use the lexical channel alone.

Knowledge chunks (`knowledge_chunk` — one vector per section, rules in `src/v6/knowledge-chunk.ts`) are aligned by the same sweep. Chunks with unchanged text keep their vectors. A housekeeping job fills empty vectors, up to 100 every 10 minutes and 7,000 in the last 24 hours (`LIVELY_CHUNK_EMBED_DAILY_MAX`). ⚠ Document vectors send only the first 8,000 characters to the embedding server, but chunks send **the whole body of searchable documents** (up to 1,000 chunks per document) — deployments using an external endpoint send more data. To stop it, turn embeddings off or pause them. If you change dimensions, recreate `knowledge_chunk.embedding_vector` by hand like the other embedding columns.

Search (`knowledge_search`) and automatic recall (`POST /api/ui/knowledge/recall`, seed hook `knowledge-recall`) use chunks once 98% of them have vectors from the current model, and document vectors until then (`src/v6/knowledge-chunk-search.ts`). The 98% is measured over the scope that call searches: a search or recall restricted to categories (the category argument, the app read scope, or their intersection) counts only the chunks of knowledge in those categories. So a large batch arriving in another category no longer sends a fully embedded scope back to document vectors, and a large batch inside the scope sends that scope to document vectors even when the workspace as a whole is above 98% (`chunk_search.active` in `org_embeddings_status` stays workspace-wide). The server decides the recall threshold, count, and query; recall stays on document vectors unless the model is the one the threshold was measured on (bge-m3). Chunks changed by a save are embedded right away (up to 40 per document; the housekeeping job picks up the rest). To pair short prompts with the previous turn, the recall hook keeps the first 300 characters of what the person typed in the temp folder (`lively-hooks`, owner-only files) for a day. To roll back, call `org_embeddings_chunk_search {enabled:false}` — within 30 seconds search returns to document vectors while chunk indexing and embedding keep running. `org_embeddings_status` reports `chunk_backlog` and `chunk_search`.

Session searches and reads are recorded in `knowledge_search_log` (90 days, or the session retention period if shorter · deleted with a full session purge · the auto-recall path stores no query text). The built-in `db_query` source cannot read it.

**Embeddings are off by default** — until they are turned on, `knowledge_search` uses the lexical channel alone (no downtime · backward compatible). Turning it on is opt-in:

```bash
# 1) .env: EMBEDDINGS_PROVIDER=http  (default sidecar = Ollama bge-m3, OpenAI-compatible /v1/embeddings)
# 2) Start the embeddings sidecar (+ automatic model pull)
docker compose --profile embeddings up -d
# 3) Backfill existing knowledge (later saves are embedded automatically on write)
npm run build && node --env-file-if-exists=.env scripts/backfill-embeddings.mjs
```

- **Requires pgvector** — the `vector` extension in the items DB (`ITEMS_DATABASE_URL`). At boot it idempotently creates `CREATE EXTENSION IF NOT EXISTS vector` + `knowledge.embedding_vector vector(N)` + an HNSW (cosine) index (if permissions or the extension are missing, it warns and uses **lexical fallback** — nothing breaks).
- **Inference seam = config-over-code (swap models freely).** provider/base_url/model/dimensions/auth_env are set in `org_runtime_config.embedding_config` (web · DB, no restart) or `.env` `EMBEDDINGS_*` (bootstrap seed) — the DB wins. **The contract is OpenAI-compatible `/v1/embeddings`**, so you can switch to OpenAI · local TEI/vLLM · a customer's own endpoint by changing only base_url. For secrets, `EMBEDDINGS_AUTH_ENV` = only the environment variable **name** (the value isn't stored).
- **Changing models:** change `EMBEDDINGS_MODEL` → `docker compose exec embeddings ollama pull <model>` → if the dimensions differ, also change `EMBEDDINGS_DIMENSIONS` and run `scripts/backfill-embeddings.mjs --all`. The default bge-m3 (1024d, multilingual) can be swapped losslessly for KURE-v1 (same 1024d → re-embedding only) for stronger Korean.
- To turn it off: `EMBEDDINGS_PROVIDER=off` (or org_runtime_config provider=off) → back to the lexical channel immediately.

## How "control by permissions" is actually implemented (free-form SQL safeguards)

`db_query` accepts free-form SELECT, but makes it safe by pushing control down to the **DB layer**:

1. **Read-only replica + read-only role** — physically blocks DDL/DML (the connection URL of the registered source)
2. **Per-user RLS** — on every request the user is injected into the source's `rls` session variable (e.g. `app.current_user`) → the DB's RLS policies filter rows (`sql/rls-example.sql`)
3. **Query firewall** — single SELECT only, dangerous functions blocked (`src/db/firewall.ts`)
4. **`statement_timeout` + row limit** — protects against resource exhaustion (`.env`)
5. **Audit log of every query** (`src/db/audit.ts` — operational log lines. The durable access audit `db_access_log` is the `src/db/access-log.ts` contract + an Enterprise implementation)

> RLS = row filter, gateway = column masking (PII — Enterprise, `src/ee/db/mask.ts`). The firewall is a secondary line of defense;
> **the real permission boundary is the read-only role + RLS**.

> **Multiple data sources:** register several production DBs by name in `org_db_source` (the web Admin tab or `org_db_source_upsert`) and pick one with the
> `source` argument of `db_query`/`db_schema` (automatic registration from the `DATABASE_URL`/`DB_SOURCES_JSON` env vars was retired on 2026-06-23). If unspecified: the source named `default` → if exactly one source is registered, that one →
> if none are registered, the built-in `self` (admin only, the gateway's own items DB); otherwise it must be specified (list them with `db_sources`).
> Per-source `rls` GUC · `maxRows` · `timeoutMs` overrides — **a source without `rls` has no row-level isolation** (table-level isolation is the read-only role's job).
> Permission is scope `db` (all sources) or `db:<source>` (specific). Drivers are postgres · mysql (#715 — mysql has no RLS equivalent). (For the design, see the wiki: `knowledge_grep "멀티db 읽기"`)

## Client registration

```bash
STORE_URL=http://localhost:8080/mcp LIVELY_TOKEN=<your-token> ./scripts/register-clients.sh
```

## Version caveat

The `@modelcontextprotocol/sdk` APIs (`registerTool`, `StreamableHTTPServerTransport`,
the `requireBearerAuth` import path) can change with every minor version. If you get type errors after `npm i @modelcontextprotocol/sdk@latest`,
adjust those signatures to the installed version.
