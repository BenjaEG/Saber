# Instalación y operación

## Requisitos

- Linux con Docker y el plugin Compose (probado con Compose 5.8).
- `curl` y `openssl` en el host.
- 4 GB de RAM y unos 3 GB de disco (el modelo `bge-m3` ocupa 1,2 GB). No hace falta GPU.
- Opcional: Active Directory o LDAP para el login, y un proxy inverso con HTTPS.

## Pasos

1. **Clonar y crear `.env`.**

   ```bash
   git clone <este repo> saber && cd saber
   cp .env.example .env && chmod 600 .env
   ```

   Completá `MEILI_MASTER_KEY` (`openssl rand -hex 32`) y, si lo vas a usar desde otras PCs, `GITEA_PUBLIC_URL` y `MCP_PUBLIC_URL` con la dirección real del servidor. El resto se puede dejar como está. Ver [configuracion.md](configuracion.md).

2. **Meilisearch y Ollama.**

   ```bash
   ./scripts/inicializar.sh
   ```

   Levanta `gitea`, `meilisearch` y `ollama`, baja `bge-m3`, crea el índice `notas` con [meili-settings.json](../meili-settings.json) y guarda en `.env` una clave de Meilisearch restringida a ese índice (`MEILI_MCP_KEY`). Se puede volver a correr.

3. **Gitea.**

   ```bash
   ./scripts/configurar-gitea.sh
   ```

   Pide una contraseña para el administrador de Gitea (`saber-admin`) y crea:
   - el usuario `mcp-bot`, que hace los commits de las notas;
   - el repo de notas (`KB_REPO`, por defecto `saber/kb`, privado) con una carpeta por categoría (`CATEGORIAS`) y la etiqueta `conflicto`;
   - `GITEA_TOKEN` (de `mcp-bot`), `GITEA_ADMIN_TOKEN` y `WEBHOOK_SECRET` en `.env`, sin mostrarlos;
   - el webhook del repo hacia `http://mcp:8080/webhook`.

   También se puede volver a correr: lo que ya existe no se toca.

4. **Levantar el servidor.**

   ```bash
   docker compose up -d --build
   curl http://localhost:8080/salud      # "ok": true
   ```

5. **Administrador de la web.**

   ```bash
   docker compose run --rm mcp node src/clave-admin.js
   ```

   Pide la contraseña del admin local (`ADMIN_LOCAL_USUARIO`, por defecto `saber-admin`) y guarda solo su hash. Sirve para entrar aunque no haya LDAP.

6. **Primer uso.** Entrá a `http://<servidor>:8080`, en **Administración** habilitá a las personas del dominio, y cada una genera su token en **Mi acceso**. Para conectar las IAs: [conectar-una-ia.md](conectar-una-ia.md).

## Con Active Directory

Completá `LDAP_URLS`, `LDAP_DOMINIO` y `LDAP_BASE_DN`. Las personas entran con su usuario y contraseña de Windows, pero solo si un admin las habilitó en la web (lista de acceso). `ADMIN_INICIAL` define quiénes arrancan como administradores.

Si el certificado de los controladores de dominio lo emite una CA interna, montá su certificado en el contenedor y apuntá `LDAP_CA_FILE` a él. Usá `LDAP_VERIFICAR_TLS=false` solo de forma temporal: la contraseña viaja cifrada, pero no se comprueba que el servidor sea realmente el DC.

Si el contenedor no resuelve los nombres del dominio (pasa cuando Docker arranca antes que el DHCP), descomentá `dns` y `dns_search` en `docker-compose.yml`.

## Detrás de un proxy con HTTPS

saber está pensado para la red interna. Para publicarlo con un nombre y HTTPS:

- Usá el proxy que ya tengas; hay un ejemplo para Traefik en [traefik/saber.yml](../traefik/saber.yml), con una lista de IPs internas permitidas.
- `MCP_PUBLIC_URL=https://saber.ejemplo.com/mcp`: es la dirección que muestra la web y la que usan los links de las herramientas.
- `TRUST_PROXY=<IP del proxy>`: así el freno de intentos de login y los logs usan la IP real de cada persona. Solo se confía en `X-Forwarded-For` cuando el pedido viene de esa IP.
- La cookie de sesión se marca `Secure` automáticamente cuando el pedido llega por HTTPS.

## Operación

| Tarea | Cómo |
| --- | --- |
| Ver el estado | `curl http://localhost:8080/salud` o **Administración** en la web |
| Logs | `docker compose logs -f mcp` |
| Reindexar a mano | **Administración → Reindexar**, o `docker compose restart mcp` |
| Backup | El repo de notas en Gitea (`data/gitea`). `data/mcp/tokens.json` guarda usuarios y hashes de tokens. El índice y el modelo se regeneran |
| Actualizar el servidor | `git pull && docker compose up -d --build mcp` |
| Actualizar una imagen | Cambiar la etiqueta en `docker-compose.yml` y `docker compose up -d <servicio>`. Antes de cambiar de versión de Meilisearch, leé sus notas de versión: puede pedir migrar los datos. Reindexar desde cero siempre es posible |

### Cosas que conviene saber

- **Gitea copia las variables `GITEA__...` a su `app.ini` y no las borra** cuando se quitan del compose. Si sacás una, borrala también de `data/gitea/gitea/conf/app.ini`.
- **Webhooks en Gitea 28:** para llamar a una IP privada hay que permitirla en `[security] ALLOWED_HOST_LIST`; un nombre de host no alcanza. El compose permite la subred de Docker de saber (`SABER_SUBRED`). Si el webhook falla, el log de Gitea dice `denied by egress policy`.
- **Meilisearch y Ollama:** Meilisearch bloquea por defecto las llamadas a IPs privadas, y Ollama está en una. Por eso el compose fija la subred de Docker y la permite con `MEILI_EXPERIMENTAL_ALLOWED_IP_NETWORKS`.
- **Un reinicio del contenedor `mcp` cierra las sesiones de la web** (viven en memoria). Los tokens de las IAs no se ven afectados.
