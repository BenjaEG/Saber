# Arquitectura y decisiones de diseño

## Componentes

| Servicio | Imagen | Puerto | Exposición | Para qué |
| --- | --- | --- | --- | --- |
| `gitea` | `gitea/gitea:28.4.0` | 3000 web, 2222 SSH | Red interna | Repo de notas (fuente de verdad) e issues de conflictos |
| `meilisearch` | `getmeili/meilisearch:v1.60.0` | 7700 | Solo `127.0.0.1` | Índice con búsqueda híbrida |
| `ollama` | `ollama/ollama:0.40.21` | 11434 | Solo `127.0.0.1` | Embeddings `bge-m3` en CPU |
| `mcp` | se construye de `./mcp` | 8080 | Red interna, idealmente detrás de un proxy HTTPS | Servidor MCP, web y API |

Las IAs **solo** hablan con `mcp`. Nunca tienen acceso directo a Gitea, Meilisearch ni Ollama.

## Flujo de una nota

```mermaid
sequenceDiagram
  participant IA
  participant S as servidor saber
  participant G as Gitea
  participant M as Meilisearch
  participant O as Ollama
  IA->>S: proponer(id, categoria, markdown)
  S->>S: valida formato, datos sensibles, IPs
  S->>M: busca las 3 notas más parecidas
  S-->>IA: "Formato OK. Parecidas: …" (no guarda)
  IA->>S: proponer(…, confirmado=true)
  S->>G: commit notas/<categoria>/<id>.md (autor = la persona)
  G-->>S: webhook push
  S->>G: git fetch + reset
  S->>M: solo las secciones nuevas o cambiadas
  M->>O: embeddings de esas secciones
```

## El índice

- **Una sección `##` = un documento** de Meilisearch (`id` = `nota--seccion`). Lo que hay antes del primer `##` queda como "Introducción". Así `buscar` devuelve referencias `nota#seccion` y `leer` trae solo ese pedazo: menos contexto gastado por la IA y resultados más precisos.
- **Sincronización incremental.** Cada documento lleva un hash de su contenido; al reindexar solo se mandan las secciones que cambiaron y se borran las que ya no existen. Con `bge-m3` en CPU cada sección tarda segundos en embeberse, así que esto importa.
- **Cuándo reindexa:** al arrancar, en cada push (webhook de Gitea), después de cada `proponer` o `adjuntar` y cada 15 minutos por las dudas. Los pedidos simultáneos se agrupan. Si falla (por ejemplo, Gitea todavía arrancando después de reiniciar el servidor), reintenta con espera creciente hasta cada 5 minutos.
- **Búsqueda híbrida:** `semanticRatio` 0.5 para `buscar` (palabras y significado por igual) y 0.7 para buscar notas parecidas al proponer (pesa más el significado).
- **Sinónimos:** `sinonimos.json` en el repo de notas se carga en Meilisearch cuando cambia.

## Notas que nunca se pisan

- Ninguna herramienta edita ni borra una nota. Una nota con `reemplaza: X` deja a `X` como `reemplazada` en el índice (deja de aparecer en las búsquedas), pero su archivo queda igual: el historial siempre se puede leer.
- Si algo contradice una nota, la IA no decide quién tiene razón: `conflicto` abre un issue con la etiqueta `conflicto` y lo resuelve una persona.
- El autor del commit lo pone el servidor según el token, nunca la IA.

## Series (grupos)

El grupo de una nota sale, en este orden, de `grupos.json` en la raíz del repo de notas (sirve para agrupar notas existentes sin editarlas), del campo `grupo` del frontmatter o del prefijo del título antes de " — ". Una nota reemplazada sigue el grupo de la que la reemplaza, y la nueva hereda el de la vieja si no tiene uno propio.

Las instrucciones que recibe cada IA al conectarse incluyen una regla explícita: agrupar solo notas del mismo sistema, proyecto o documento, crear un grupo nuevo solo si va a tener al menos dos notas, y **no agrupar por tecnología** (dos notas sobre Windows no son una serie).

## Adjuntos

Viven en el repo de notas como `adjuntos/<nota>/<archivo>`, con su descripción en `<archivo>.json`; lo que se indexa es la descripción. La IA no lee el contenido: `buscar` y `leer` le avisan qué adjuntos hay y `adjunto` le da un link para pasarle al usuario. Ver [herramientas.md](herramientas.md).

## Por qué así

- **Git como base de datos.** Las notas son archivos Markdown legibles sin saber: se pueden revisar, editar a mano, hacer backup con cualquier herramienta y recuperar versiones viejas. Meilisearch es solo un índice descartable.
- **Un servidor MCP propio y no acceso directo.** Es el único lugar donde se aplican las reglas (validación, datos sensibles, permisos, autoría). Una IA con acceso directo a Gitea podría pisar notas.
- **Sin estado en MCP.** Cada pedido HTTP crea un servidor y un transporte nuevos (`sessionIdGenerator: undefined`): no hay sesiones que limpiar y el servidor se puede reiniciar sin cortar a nadie.
- **Embeddings locales.** `bge-m3` corre en CPU dentro de la red: las notas internas nunca salen a un servicio externo.
- **Web sin framework ni build.** Un `index.html`, un CSS y un JS: nada que compilar, dependencias mínimas y CSP `default-src 'self'` (fuentes y Mermaid se sirven desde el mismo servidor).
