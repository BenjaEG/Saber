# Configuración

Todo se configura en `.env` (ver [.env.example](../.env.example)). `docker-compose.yml` las pasa al contenedor `mcp`.

## Obligatorias

| Variable | Qué es |
| --- | --- |
| `MEILI_MASTER_KEY` | Clave maestra de Meilisearch. Solo la usan los scripts; el servidor no. |
| `MEILI_MCP_KEY` | Clave restringida al índice `notas` (buscar, documentos, ajustes, tareas). La crea `scripts/inicializar.sh`. |
| `GITEA_TOKEN` | Token del usuario `mcp-bot` (`write:repository`, `write:issue`). Lo crea `scripts/configurar-gitea.sh`. |
| `WEBHOOK_SECRET` | Secreto HMAC del webhook de Gitea. Lo crea `scripts/configurar-gitea.sh`. |
| `KB_REPO` | Repo de notas, `<dueño>/<repo>`. Por defecto `saber/kb`. |

## Direcciones

| Variable | Por defecto | Qué es |
| --- | --- | --- |
| `MCP_PUBLIC_URL` | `http://localhost:8080/mcp` | Dirección del MCP vista desde las PCs. La web pública es la misma sin `/mcp` (o `WEB_PUBLIC_URL`). Sale en **Mi acceso** y en los links de las herramientas. |
| `GITEA_PUBLIC_URL` | `http://localhost:3000` | Dirección de Gitea vista desde las PCs, para los links "Ver en Gitea" y de los issues. |
| `GUIA_URL` | — | Link a una guía de conexión que se muestra en **Mi acceso**. Si es una nota de saber (`…/#/nota/<id>`), se abre dentro de la web. |
| `TRUST_PROXY` | — | IP (o IPs separadas por coma) del proxy inverso. Vacío = sin proxy. |
| `SABER_SUBRED` | `172.30.0.0/16` | Subred de la red de Docker. Meilisearch y los webhooks de Gitea la necesitan permitida. Cambiala si choca con una red tuya. |

## Usuarios y login

| Variable | Por defecto | Qué es |
| --- | --- | --- |
| `ADMIN_LOCAL_USUARIO` | `saber-admin` | Admin local de la web. Contraseña: `docker compose run --rm mcp node src/clave-admin.js`. |
| `ADMIN_INICIAL` | — | Usuarios del dominio que arrancan como administradores (separados por coma). |
| `LDAP_URLS` | — | Servidores LDAP o LDAPS separados por coma, en orden de preferencia. Vacío = solo admin local. |
| `LDAP_DOMINIO` | — | Dominio para armar `usuario@dominio` al autenticar. |
| `LDAP_BASE_DN` | — | Base para buscar el nombre y el correo de la persona. |
| `LDAP_VERIFICAR_TLS` | `true` | Validar el certificado del servidor LDAPS. |
| `LDAP_CA_FILE` | — | Certificado de la CA interna, dentro del contenedor. |
| `LDAP_BIND_USUARIO`, `LDAP_BIND_PASSWORD` | — | Cuenta de servicio opcional: permite buscar personas del dominio desde **Administración** para completar su nombre y correo al habilitarlas. El login no la usa. |
| `GITEA_ADMIN_TOKEN` | — | Token de un admin de Gitea (`write:admin`, `write:repository`, `read:user`). Con él, la web crea y bloquea usuarios de Gitea al habilitar o quitar personas. |
| `CORREO_DOMINIO` | `saber.local` | Dominio del correo de los commits cuando la persona no tiene correo. |

## Otras

| Variable | Por defecto | Qué es |
| --- | --- | --- |
| `CATEGORIAS` | `desarrollo,hardware,infraestructura,redes,windows` | Carpetas de `notas/` que crea `configurar-gitea.sh`. Después, una categoría es cualquier carpeta de `notas/`. |
| `TZ` | `America/Argentina/Buenos_Aires` | Zona horaria de los logs. |
| `REINDEX_MINUTOS` | `15` | Reindexación periódica, además del webhook. `0` la apaga. |
| `GITEA_USER` | `mcp-bot` | Usuario dueño de `GITEA_TOKEN`. |
| `PORT` | `8080` | Puerto del servidor dentro del contenedor. |

## Archivos de datos

| Ruta en el host | Qué guarda |
| --- | --- |
| `data/gitea` | Gitea: repos, usuarios, issues. **Lo que hay que respaldar.** |
| `data/mcp/tokens.json` | Personas habilitadas, permisos y el SHA-256 de su token. Permisos `600`, dueño uid 1000. |
| `data/mcp/admin-local.json` | Hash de la contraseña del admin local. |
| `data/mcp/kb` | Clon del repo de notas que usa el indexador. Se regenera. |
| `data/meili`, `data/ollama` | Índice y modelo. Se regeneran. |
