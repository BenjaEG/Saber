#!/usr/bin/env bash
# Prepara Meilisearch y Ollama la primera vez (se puede volver a correr sin problema):
#   1. levanta gitea, meilisearch y ollama
#   2. baja el modelo de embeddings bge-m3
#   3. crea el índice "notas" con meili-settings.json (embedder, atributos, sinónimos)
#   4. si MEILI_MCP_KEY está vacía en .env, crea una clave restringida al índice y la guarda ahí
# Uso, desde la raíz del repo: ./scripts/inicializar.sh
set -euo pipefail
cd "$(dirname "$0")/.."

[ -f .env ] || { echo "Falta .env: copiá .env.example a .env y completalo." >&2; exit 1; }
leer() { grep -E "^$1=" .env | tail -1 | cut -d= -f2- || true; }
MASTER=$(leer MEILI_MASTER_KEY)
[ -n "$MASTER" ] || { echo "Definí MEILI_MASTER_KEY en .env (openssl rand -hex 32)." >&2; exit 1; }
MEILI=${MEILI_LOCAL:-http://127.0.0.1:7700}   # dirección de Meilisearch vista desde este equipo
meili() { curl -sf -H "Authorization: Bearer $MASTER" -H "Content-Type: application/json" "$@"; }

echo "1/4 Levantando gitea, meilisearch y ollama…"
# mcp todavía no: necesita la clave que se crea en el paso 4.
MEILI_MCP_KEY=pendiente GITEA_TOKEN=pendiente WEBHOOK_SECRET=pendiente \
  docker compose up -d gitea meilisearch ollama
for _ in $(seq 1 30); do curl -sf "$MEILI/health" >/dev/null && break; sleep 2; done
curl -sf "$MEILI/health" >/dev/null || { echo "Meilisearch no respondió en $MEILI." >&2; exit 1; }

echo "2/4 Bajando el modelo bge-m3 (unos 1,2 GB la primera vez)…"
docker compose exec -T ollama ollama pull bge-m3 </dev/null

echo "3/4 Creando el índice notas…"
tarea=$(meili -X PATCH "$MEILI/indexes/notas/settings" --data-binary @meili-settings.json | grep -o '"taskUid":[0-9]*' | cut -d: -f2)
for _ in $(seq 1 60); do
  estado=$(meili "$MEILI/tasks/$tarea" | grep -o '"status":"[a-z]*"' | cut -d'"' -f4)
  [ "$estado" = succeeded ] && break
  [ "$estado" = failed ] && { echo "Meilisearch rechazó meili-settings.json:" >&2; meili "$MEILI/tasks/$tarea" >&2; exit 1; }
  sleep 2
done
[ "$estado" = succeeded ] || { echo "El índice tardó demasiado; revisá: curl $MEILI/tasks/$tarea" >&2; exit 1; }

echo "4/4 Clave de Meilisearch para el servidor…"
if [ -n "$(leer MEILI_MCP_KEY)" ]; then
  echo "    MEILI_MCP_KEY ya está en .env: no se toca."
else
  clave=$(meili -X POST "$MEILI/keys" -d '{
    "name": "saber-mcp",
    "description": "Servidor MCP de saber: solo el índice notas",
    "actions": ["search", "documents.get", "documents.add", "documents.delete", "settings.get", "settings.update", "tasks.get"],
    "indexes": ["notas"], "expiresAt": null }' | grep -o '"key":"[^"]*"' | cut -d'"' -f4)
  [ -n "$clave" ] || { echo "No se pudo crear la clave." >&2; exit 1; }
  if grep -qE '^MEILI_MCP_KEY=' .env; then sed -i "s|^MEILI_MCP_KEY=.*|MEILI_MCP_KEY=$clave|" .env
  else printf 'MEILI_MCP_KEY=%s\n' "$clave" >> .env; fi
  echo "    Guardada en .env (no se muestra)."
fi

cat <<'FIN'

Listo. Falta configurar Gitea (una sola vez) y levantar el servidor:
  - docs/instalacion.md, pasos 4 a 7: usuario mcp-bot, repo de notas, webhook y GITEA_TOKEN.
  - Después: docker compose up -d --build
FIN
