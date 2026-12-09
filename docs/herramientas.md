# Herramientas MCP y formato de las notas

El servidor expone 7 herramientas por MCP sobre streamable HTTP (`POST /mcp`, sin sesión, respuesta JSON). Cada token tiene permisos `lectura`, `escritura` y/o `admin` (este último solo para la web). Un token marcado `nube` no ve las notas `interno: true` ni sus adjuntos: sirve para IAs que corren fuera de la red.

## Lectura

### `buscar(q, tags?, limite=5)`

Búsqueda híbrida sobre las secciones de las notas vigentes. Agrupa por nota, en el orden de su mejor resultado:

```
postgres-backups: Backup diario con pg_dump -Fc a las 02:00, se guardan 14 días… (vigente, 2026-12-09, Ana Gómez) · grupo Base de datos
  📎 1 adjunto: restauracion.pdf (Procedimiento de restauración paso a paso). Los adjuntos son para el usuario…
  [postgres-backups#retencion] Retención
  [postgres-backups#como-se-hace] Cómo se hace
```

### `leer(ref)`

`id#seccion` devuelve solo esa sección, con estado, autor, confianza y fuentes. `id` devuelve la nota entera. Arriba avisa si fue reemplazada, a qué serie pertenece (y cuáles son las otras notas) y qué adjuntos tiene.

### `grupos(nombre?)`

Sin nombre, lista las series vigentes con su cantidad de notas. Con nombre, las notas de esa serie con su resumen, para recorrerla.

### `adjunto(nota, archivo, guardar_en_disco=false)`

No devuelve el contenido. Devuelve:

- un **link permanente** `…/#/adjunto/<nota>/<archivo>` para pasarle al usuario. En el navegador pide login si hace falta; después abre los HTML, PDF e imágenes, y descarga los CSV y DOCX. Respeta los permisos de quien lo abre;
- con `guardar_en_disco=true` (cuando el usuario pidió guardarlo y la IA tiene terminal), además una URL `…/bajar/<ticket>` de **un solo uso**, válida 5 minutos y sin token, y el comando `curl -fsSo <archivo> <url>`. El archivo va al disco sin pasar por la conversación.

## Escritura

### `proponer(id, categoria, markdown, confirmado=false)`

1. Sin confirmar: valida y devuelve las 3 notas más parecidas, más una indicación de grupo (la serie con la que va, la que hereda de la nota que reemplaza o los grupos de las parecidas).
2. La IA revisa: si alguna dice lo mismo, no guarda; si alguna la contradice, usa `conflicto`; si la reemplaza, pone su id en `reemplaza`.
3. Con `confirmado=true`: crea `notas/<categoria>/<id>.md` en el repo con un commit a nombre de la persona. Nunca pisa un archivo existente.

Rechaza la nota si:

- el id no es minúsculas, números y guiones, o ya existe; o la categoría no es una carpeta de `notas/`;
- falta algún campo obligatorio, el resumen tiene más de una línea o más de 250 caracteres, o no hay ninguna sección `##` con contenido;
- tiene datos sensibles: contraseñas o secretos con valor, credenciales en URLs, tokens Bearer, claves privadas, claves de AWS, tokens de GitHub, GitLab o Slack, JWT, CUIT/CUIL o DNI. El error dice el tipo de dato, nunca lo repite;
- tiene IPs privadas y no está marcada `interno: true`;
- usa un grupo que ya existe con otras mayúsculas.

### `adjuntar(nota, archivo, descripcion, contenido?, confirmado=false)`

HTML, PNG, JPG, WEBP, GIF, SVG, PDF, CSV o DOCX, hasta 10 MB. Sin confirmar devuelve un resumen para mostrarle al usuario y esperar su OK. Confirmado:

- si la IA tiene terminal, recibe una URL `…/subir/<ticket>` de un solo uso (5 minutos) para subir el archivo con `curl --data-binary @archivo`, sin pasarlo por la conversación;
- si no, puede mandar el contenido de archivos de texto chicos (HTML, SVG o CSV de hasta 512 KB);
- si tampoco, le pide al usuario que lo suba desde la web.

La descripción es obligatoria: es lo que se indexa. El contenido de texto pasa por la misma detección de datos sensibles que las notas.

### `conflicto(a, b, motivo)`

Abre un issue con la etiqueta `conflicto` en el repo de notas, con las dos referencias y el motivo, y devuelve su link. No modifica ninguna nota.

## Formato de una nota

```markdown
---
titulo: Backups de PostgreSQL con pg_dump
resumen: Backup diario con pg_dump -Fc a las 02:00, se guardan 14 días y se prueba la restauración cada mes.
fecha: 2026-12-09
fuentes:
  - /etc/cron.d/pg-backup en db01
confianza: alta            # alta | media | baja
estado: vigente
reemplaza: null            # o el id de la nota que reemplaza
interno: false             # true si tiene IPs o nombres internos
grupo: Base de datos       # opcional: serie a la que pertenece
tags: [postgresql, backups]
---

## Cómo se hace

Un cron corre `pg_dump -Fc` a las 02:00…

## Retención

Se guardan 14 días…
```

- El `resumen` es una línea con el dato concreto: es lo que la IA ve primero en cada resultado.
- Cada sección `##` tiene que entenderse sola, porque se busca y se lee por separado.
- El `autor` lo pone el servidor.
- Para diagramas, bloques ` ```mermaid `: la web los dibuja.
- Para mostrar un adjunto: `![descripción](../../adjuntos/<id>/<archivo>)` para imágenes y `[descripción](../../adjuntos/<id>/<archivo>)` para el resto.
