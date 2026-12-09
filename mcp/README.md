# saber-mcp: el servidor

Servidor MCP, web y API de saber. Es la única puerta de las IAs y de las personas al repo de notas. Para instalar todo el sistema, mirá el [README principal](../README.md).

## Rutas

| Ruta | Para qué | Autenticación |
| --- | --- | --- |
| `POST /mcp` | MCP por streamable HTTP, sin sesión | `Authorization: Bearer <token>` |
| `POST /webhook` | Push de Gitea al repo de notas: reindexa | Firma `X-Gitea-Signature` (HMAC-SHA256 con `WEBHOOK_SECRET`) |
| `POST /subir/:ticket` | Subir un adjunto con la URL de un solo uso de `adjuntar` | El ticket |
| `GET /bajar/:ticket` | Bajar un adjunto con la URL de un solo uso de `adjunto` | El ticket |
| `GET /salud` | Estado de Meilisearch y de la última indexación | Ninguna |
| `/`, `/api/*` | Web y su API | Cookie de sesión + cabecera `X-Saber` |

## Código

| Archivo | Qué hace |
| --- | --- |
| `src/server.js` | Arranque, configuración desde el entorno, rutas HTTP, autenticación por token |
| `src/herramientas.js` | Las 7 herramientas MCP y las instrucciones que recibe la IA al conectarse |
| `src/notas.js` | Parseo y validación de notas: frontmatter, secciones, datos sensibles, IPs, grupos |
| `src/indexador.js` | Clon del repo, sincronización incremental con Meilisearch, reintentos |
| `src/meili.js` | Cliente mínimo de Meilisearch (búsqueda híbrida, documentos, tareas) |
| `src/gitea.js` | Cliente de la API de Gitea: archivos, issues, usuarios, colaboradores |
| `src/adjuntos.js` | Tipos permitidos, tickets de subida y bajada, validación de contenido |
| `src/usuarios.js` | `tokens.json`: usuarios, permisos y hashes de tokens; se relee cuando cambia |
| `src/ldap.js` | Login contra Active Directory por LDAPS, con varios servidores |
| `src/adminLocal.js`, `src/clave-admin.js` | Admin local de la web (hash scrypt) y el script para ponerle contraseña |
| `src/web.js` | API de la web: sesiones, freno de intentos, administración |
| `src/render.js` | Markdown → HTML seguro para la web |
| `src/web/` | La web: `index.html`, `app.js` y `estilo.css`, sin framework ni build |

## Desarrollo

Node.js 22 o más.

```bash
npm ci
npm test          # node --test, sin servicios externos
```

Los tests cubren validación de notas, datos sensibles, render de Markdown, tokens y permisos, tickets de adjuntos y el cliente de Gitea (con un servidor falso).

Para correrlo fuera de Docker, apuntá las variables a un Gitea y un Meilisearch existentes:

```bash
MEILI_URL=http://127.0.0.1:7700 MEILI_KEY=… GITEA_URL=http://127.0.0.1:3000 GITEA_TOKEN=… \
KB_REPO=saber/kb WEBHOOK_SECRET=… TOKENS_FILE=./tokens.json KB_DIR=./kb npm start
```

Todas las variables están en [docs/configuracion.md](../docs/configuracion.md).

## Imagen

El `Dockerfile` usa `node:22-slim` con `git`, instala solo las dependencias de producción y baja en tiempo de construcción las fuentes y Mermaid que sirve la web (así no carga nada de terceros). Corre como el usuario `node` (uid 1000); `/data` guarda `tokens.json`, `admin-local.json` y el clon del repo.
