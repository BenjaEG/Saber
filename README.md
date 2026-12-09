# saber

**Una base de conocimiento técnica compartida entre las IAs de un equipo de sistemas.**

Cada vez que alguien del equipo resuelve algo con una IA (Claude Code, Claude Desktop, Cursor), lo que se aprendió se pierde en el chat. saber lo guarda: las IAs consultan la base **antes** de investigar y guardan lo nuevo **al terminar**, como notas en Markdown versionadas en Git. Las personas las leen y las administran desde una web.

Se conecta por [MCP](https://modelcontextprotocol.io) (Model Context Protocol), así que cualquier cliente compatible la usa sin plugins propios.

![Búsqueda en la web de saber](docs/img/buscar.png)

## Qué hace

- **Búsqueda híbrida** por palabras y por significado (embeddings `bge-m3` con Ollama, en CPU y sin servicios externos). "¿Cada cuánto se respalda la base?" encuentra la nota que dice "pg_dump diario a las 02:00".
- **Notas que no se pisan.** La IA nunca edita ni borra: lo nuevo entra como nota nueva que *reemplaza* a la anterior, y si algo contradice una nota existente abre un issue para que lo resuelva una persona.
- **Antes de guardar, revisa.** `proponer` valida el formato, muestra las 3 notas más parecidas y solo guarda cuando la IA confirma. Rechaza contraseñas, tokens, claves privadas, DNI/CUIT e IPs internas en notas públicas.
- **Lectura por sección.** Cada sección `##` se indexa aparte: la IA trae solo los párrafos que necesita, no la nota entera, y gasta menos contexto.
- **Series de notas.** Las notas de un mismo sistema se agrupan (con una regla explícita para que la IA no agrupe solo por tecnología) y la IA recorre la serie antes de concluir.
- **Adjuntos para las personas.** Mapas HTML, imágenes, PDF o CSV quedan junto a la nota. La IA sabe que existen y le pasa el link al usuario, pero no los lee: lo importante tiene que estar escrito.
- **Web para el equipo:** buscar, explorar por categoría o por serie, diagramas Mermaid, login con Active Directory y un token personal por persona para conectar su IA.

## Cómo funciona

```mermaid
flowchart LR
  subgraph PCs del equipo
    CC[Claude Code] & CD[Claude Desktop] & CU[Cursor]
    NAV[Navegador]
  end
  subgraph Servidor Docker
    MCP["servidor saber<br/>MCP + web (Node)"]
    G[("Gitea<br/>repo kb: notas .md")]
    M[("Meilisearch<br/>búsqueda híbrida")]
    O["Ollama<br/>bge-m3"]
  end
  AD[(Active Directory)]
  CC & CD & CU -- "MCP por HTTP<br/>token personal" --> MCP
  NAV -- "HTTPS, sesión" --> MCP
  MCP -- "commits, issues" --> G
  G -- "webhook push" --> MCP
  MCP -- "indexa secciones" --> M
  M -- "embeddings" --> O
  MCP -- LDAPS --> AD
```

1. La IA llama a `buscar`; el servidor consulta Meilisearch con búsqueda híbrida y devuelve notas con sus secciones.
2. Para guardar, la IA llama a `proponer`: el servidor valida, muestra las parecidas y, con confirmación, hace el commit en Gitea a nombre de la persona.
3. Cada push (de la IA o de alguien editando en Gitea) dispara un webhook: el servidor sincroniza el índice, mandando solo las secciones que cambiaron.

**Git es la fuente de verdad.** El índice y el modelo se regeneran; lo único que hay que respaldar es el repo de notas.

## Herramientas MCP

| Herramienta | Qué hace |
| --- | --- |
| `buscar` | Búsqueda híbrida en las notas vigentes, agrupada por nota, con grupo y adjuntos |
| `leer` | Una sección (`id#seccion`) o la nota entera |
| `grupos` | Las series de notas, o las notas de una serie |
| `adjunto` | Link para que el usuario abra o descargue un adjunto (o una URL de un uso para bajarlo al disco) |
| `proponer` | Valida una nota nueva, muestra las parecidas y la guarda al confirmar |
| `adjuntar` | Sube un archivo a una nota, con resumen previo y OK del usuario |
| `conflicto` | Abre un issue cuando algo contradice una nota |

Detalle en [docs/herramientas.md](docs/herramientas.md).

## Stack

- **Servidor:** Node.js 22, [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) (streamable HTTP, sin estado), Express 5, Zod. Web en HTML, CSS y JS sin framework ni build.
- **Búsqueda:** Meilisearch con embedder de Ollama (`bge-m3`, multilingüe, 1024 dimensiones).
- **Almacenamiento:** Gitea (notas en Markdown con frontmatter, issues para conflictos).
- **Identidad:** LDAPS contra Active Directory, tokens personales (solo se guarda su SHA-256).
- **Despliegue:** Docker Compose; pensado para correr detrás de un proxy inverso (ejemplo con Traefik) y solo en la red interna.

## Probarlo

Requisitos: Docker con Compose, `curl` y `openssl`. Unos 4 GB de RAM y 3 GB de disco.

```bash
git clone <este repo> saber && cd saber
cp .env.example .env && chmod 600 .env
# Completá MEILI_MASTER_KEY con: openssl rand -hex 32
./scripts/inicializar.sh        # Meilisearch, Ollama y el índice
./scripts/configurar-gitea.sh   # usuarios, repo de notas, tokens y webhook
docker compose up -d --build
docker compose run --rm mcp node src/clave-admin.js   # contraseña del admin de la web
```

Entrá a `http://localhost:8080`, generá tu token en **Mi acceso** y conectá tu IA con [docs/conectar-una-ia.md](docs/conectar-una-ia.md).

## Documentación

- [Arquitectura y decisiones de diseño](docs/arquitectura.md)
- [Instalación y operación](docs/instalacion.md)
- [Configuración (variables de entorno)](docs/configuracion.md)
- [Conectar Claude Code, Claude Desktop o Cursor](docs/conectar-una-ia.md)
- [Herramientas MCP y formato de las notas](docs/herramientas.md)
- [Seguridad](docs/seguridad.md)
- [Desarrollo y tests](mcp/README.md)

## Capturas

| Una nota con su índice | Explorar por series |
| --- | --- |
| ![Nota](docs/img/nota.png) | ![Explorar](docs/img/explorar.png) |

## Contexto

Lo armé para el equipo de sistemas de una empresa industrial, donde corre en una VM interna: varias personas, cada una con su IA, compartiendo lo que aprenden de la infraestructura (servidores, red, backups, sistemas propios). Los datos de esa instalación no están en este repo; las capturas usan datos de ejemplo.

## Licencia

[MIT](LICENSE).
