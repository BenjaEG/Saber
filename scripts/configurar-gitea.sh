#!/usr/bin/env bash
# Prepara Gitea para saber (se puede volver a correr: lo que ya existe no se toca):
#   1. usuario administrador de Gitea y usuario mcp-bot (el que hace los commits de las notas)
#   2. repo de notas (KB_REPO) con una carpeta por categoría y la etiqueta "conflicto"
#   3. mcp-bot como colaborador con escritura
#   4. GITEA_TOKEN, GITEA_ADMIN_TOKEN y WEBHOOK_SECRET en .env (si están vacíos; no se muestran)
#   5. webhook del repo hacia el servidor (push de main)
# Uso, desde la raíz del repo y con Gitea levantado (scripts/inicializar.sh):
#   ./scripts/configurar-gitea.sh
# La contraseña del administrador se pide por teclado (o GITEA_ADMIN_PASSWORD en el entorno).
set -euo pipefail
cd "$(dirname "$0")/.."

[ -f .env ] || { echo "Falta .env: copiá .env.example a .env." >&2; exit 1; }
leer() { grep -E "^$1=" .env | tail -1 | cut -d= -f2- || true; }
poner() { # poner VARIABLE valor: solo si está vacía en .env
  if [ -n "$(leer "$1")" ]; then echo "    $1 ya está en .env: no se toca."; return; fi
  if grep -qE "^$1=" .env; then sed -i "s|^$1=.*|$1=$2|" .env; else printf '%s=%s\n' "$1" "$2" >> .env; fi
  echo "    $1 guardado en .env (no se muestra)."
}

GITEA=${GITEA_LOCAL:-http://127.0.0.1:3000}   # dirección de Gitea vista desde este equipo
ADMIN=${GITEA_ADMIN_USUARIO:-saber-admin}
KB_REPO=$(leer KB_REPO); KB_REPO=${KB_REPO:-saber/kb}
DUENO=${KB_REPO%%/*}; REPO=${KB_REPO#*/}
CATEGORIAS=$(leer CATEGORIAS); CATEGORIAS=${CATEGORIAS:-desarrollo,hardware,infraestructura,redes,windows}
CORREO=$(leer CORREO_DOMINIO); CORREO=${CORREO:-saber.local}

# El aviso de Gitea sobre ALLOWED_HOST_LIST es esperado: se filtra para no ensuciar la salida.
gitea_cli() { docker compose exec -T -u git gitea gitea "$@" </dev/null 2> >(grep -v "ALLOWED_HOST_LIST only restricts" >&2); }
existe_usuario() { gitea_cli admin user list | awk 'NR>1 {print $2}' | grep -qx "$1"; }

for _ in $(seq 1 30); do curl -sf "$GITEA/api/healthz" >/dev/null && break; sleep 2; done
curl -sf "$GITEA/api/healthz" >/dev/null || { echo "Gitea no responde en $GITEA. ¿Corriste scripts/inicializar.sh?" >&2; exit 1; }
gitea_cli migrate >/tmp/saber-migrate.log 2>&1 || { cat /tmp/saber-migrate.log >&2; exit 1; }

echo "1/5 Usuarios…"
if [ -z "${GITEA_ADMIN_PASSWORD:-}" ]; then
  read -rsp "    Contraseña para el administrador de Gitea \"$ADMIN\" (nueva o la actual): " GITEA_ADMIN_PASSWORD; echo
fi
if existe_usuario "$ADMIN"; then echo "    $ADMIN ya existe."
else
  gitea_cli admin user create --admin --username "$ADMIN" --email "$ADMIN@$CORREO" \
    --password "$GITEA_ADMIN_PASSWORD" --must-change-password=false >/dev/null
  echo "    Creado el administrador $ADMIN."
fi
if existe_usuario mcp-bot; then echo "    mcp-bot ya existe."
else
  # mcp-bot nunca entra por la web: contraseña al azar que no se guarda.
  gitea_cli admin user create --username mcp-bot --email "mcp-bot@$CORREO" \
    --password "$(openssl rand -base64 24)" --must-change-password=false >/dev/null
  echo "    Creado mcp-bot."
fi

api() { # api MÉTODO ruta [json]
  curl -sf -u "$ADMIN:$GITEA_ADMIN_PASSWORD" -H "Content-Type: application/json" -X "$1" "$GITEA/api/v1$2" ${3:+-d "$3"}
}
codigo() { curl -s -o /dev/null -w '%{http_code}' -u "$ADMIN:$GITEA_ADMIN_PASSWORD" "$GITEA/api/v1$1"; }
[ "$(codigo /user)" = 200 ] || { echo "La contraseña de $ADMIN no es correcta." >&2; exit 1; }

echo "2/5 Repo $KB_REPO…"
if [ "$DUENO" != "$ADMIN" ] && [ "$(codigo "/orgs/$DUENO")" != 200 ]; then
  api POST /orgs "{\"username\":\"$DUENO\",\"visibility\":\"private\"}" >/dev/null
  echo "    Creada la organización $DUENO."
fi
if [ "$(codigo "/repos/$KB_REPO")" = 200 ]; then echo "    El repo ya existe."
else
  destino=$([ "$DUENO" = "$ADMIN" ] && echo /user/repos || echo "/orgs/$DUENO/repos")
  api POST "$destino" "{\"name\":\"$REPO\",\"private\":true,\"auto_init\":true,\"default_branch\":\"main\",\"description\":\"Notas de saber\"}" >/dev/null
  archivos=$(printf '%s' "$CATEGORIAS" | tr ',' '\n' | sed '/^$/d' \
    | awk '{printf "%s{\"operation\":\"create\",\"path\":\"notas/%s/.gitkeep\",\"content\":\"Cg==\"}", (NR>1?",":""), $1}')
  api POST "/repos/$KB_REPO/contents" "{\"branch\":\"main\",\"message\":\"Estructura de saber\",\"files\":[$archivos,{\"operation\":\"create\",\"path\":\"grupos.json\",\"content\":\"$(printf '{}\n' | base64)\"}]}" >/dev/null
  echo "    Creado con las categorías: $CATEGORIAS."
fi
if ! api GET "/repos/$KB_REPO/labels?limit=100" | grep -q '"name":"conflicto"'; then
  api POST "/repos/$KB_REPO/labels" '{"name":"conflicto","color":"#e11d21","description":"Una nota contradice a otra: lo resuelve una persona"}' >/dev/null
  echo "    Creada la etiqueta conflicto."
fi

echo "3/5 Permisos de mcp-bot…"
api PUT "/repos/$KB_REPO/collaborators/mcp-bot" '{"permission":"write"}' >/dev/null
echo "    mcp-bot puede escribir en $KB_REPO."

echo "4/5 Tokens y secreto del webhook…"
if [ -z "$(leer GITEA_TOKEN)" ]; then
  poner GITEA_TOKEN "$(gitea_cli admin user generate-access-token --username mcp-bot --token-name "saber-$(date +%s)" --scopes write:repository,write:issue --raw)"
else echo "    GITEA_TOKEN ya está en .env: no se toca."; fi
if [ -z "$(leer GITEA_ADMIN_TOKEN)" ]; then
  poner GITEA_ADMIN_TOKEN "$(gitea_cli admin user generate-access-token --username "$ADMIN" --token-name "saber-web-$(date +%s)" --scopes write:admin,write:repository,read:user --raw)"
else echo "    GITEA_ADMIN_TOKEN ya está en .env: no se toca."; fi
poner WEBHOOK_SECRET "$(openssl rand -hex 32)"

echo "5/5 Webhook…"
if api GET "/repos/$KB_REPO/hooks" | grep -q 'http://mcp:8080/webhook'; then echo "    Ya existe."
else
  api POST "/repos/$KB_REPO/hooks" "{\"type\":\"gitea\",\"active\":true,\"events\":[\"push\"],\"branch_filter\":\"main\",\"config\":{\"url\":\"http://mcp:8080/webhook\",\"content_type\":\"json\",\"secret\":\"$(leer WEBHOOK_SECRET)\"}}" >/dev/null
  echo "    Creado: push de main → http://mcp:8080/webhook."
fi

cat <<FIN

Listo. Ahora:
  docker compose up -d --build
  docker compose run --rm mcp node src/clave-admin.js   # contraseña del admin local de la web
Después entrá a la web, generá tu token en "Mi acceso" y conectá tu IA (docs/conectar-una-ia.md).
FIN
