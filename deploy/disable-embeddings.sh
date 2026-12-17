#!/usr/bin/env bash
set -euo pipefail
# ─────────────────────────────────────────────────────────────────────────────
# 임베딩(벡터검색 #172)을 끈다 — enable-embeddings.sh 의 역연산(멱등·비파괴):
#   ① DB(org_runtime_config.embedding_config) + .env 를 provider=off 로 (UI/env 어느 경로로 켰든 확실히 off)
#   ② 게이트웨이 재시작 → 검색은 grep 폴백으로 무중단 전환
#   ③ 임베딩 사이드카 down (ollama-models 볼륨은 보존)
# ⚠ 벡터 컬럼·이미 채운 임베딩은 '보존'한다 — 다시 켜면 재사용(재백필 불요). 데이터 삭제 아님.
# ─────────────────────────────────────────────────────────────────────────────
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/common.sh
source "$DIR/lib/common.sh"
cd "$APP_DIR"
[ -f "$APP_DIR/.env" ] || die ".env 없음."
PORT="$(grep -E '^PORT=' "$APP_DIR/.env" | head -n1 | cut -d= -f2- || true)"; export PORT="${PORT:-8080}"

phase "provider=off (DB + .env — 어느 경로로 켰든 확실히)"
# DB config(관리탭 UI 로 켠 경우) 우선순위가 env 보다 높으므로 DB 도 반드시 off. best-effort.
if db_err="$(node --env-file="$APP_DIR/.env" -e '
const { pathToFileURL } = require("node:url");
import(pathToFileURL(process.argv[1]).href).then(async ({ itemsPool }) => {
  try { await itemsPool.query("UPDATE org_runtime_config SET embedding_config=$1::jsonb WHERE id=1", [JSON.stringify({ provider: "off" })]); }
  finally { await itemsPool.end(); }
}).then(() => process.exit(0), (e) => { console.error(e?.message || e?.errors?.map((x) => x.message).join("; ") || e?.code || String(e)); process.exit(1); });
' "$APP_DIR/dist/items/store.js" 2>&1 >/dev/null)"; then
  ok "DB embedding_config → off"
else
  warn "DB off 실패 — 관리탭에서 임베딩을 켰다면 DB 설정이 .env 보다 우선이라 켜진 채 남는다(관리탭에서 끄기). env 로만 켰다면 무시: ${db_err##*$'\n'}"
fi
set_env "$APP_DIR/.env" EMBEDDINGS_PROVIDER off
ok ".env EMBEDDINGS_PROVIDER=off (벡터 컬럼·임베딩 데이터는 보존)"

phase "게이트웨이 재시작(검색 grep 폴백)"
restart_gateway
wait_healthz

phase "임베딩 사이드카 down"
# ⚠ 서비스 이름을 지정해 그 둘만 지운다 — `--profile embeddings down` 은 profile 없는 서비스(items-db)까지
#  내린다(compose v2.29·v5.5 실측: items-db 컨테이너 제거, 네이티브 게이트웨이가 DB 를 잃는다). rm -s 는 멈춘 뒤 지운다.
dc compose --profile embeddings rm -sf embeddings embeddings-init >/dev/null 2>&1 || true
ok "사이드카 정지(ollama-models 볼륨 보존)"

ok "임베딩 비활성화 완료 — 검색은 grep 폴백. 다시 켜기: deploy/enable-embeddings.sh"
