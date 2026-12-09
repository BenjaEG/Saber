# Conectar Claude Code, Claude Desktop o Cursor

Cada persona usa **su propio token**: lo genera en la web, en **Mi acceso**, y se muestra una sola vez. Las notas que guarde su IA quedan a su nombre. En los ejemplos, reemplazá `https://saber.ejemplo.com` por tu dirección (`MCP_PUBLIC_URL` sin `/mcp`) y `<tu_token>` por el token.

## Claude Code

Un comando lo deja disponible en todos los proyectos (también en la pestaña Code de Claude Desktop):

```bash
claude mcp add --transport http --scope user saber https://saber.ejemplo.com/mcp --header "Authorization: Bearer <tu_token>"
claude mcp list   # saber: … (HTTP) - ✔ Connected
```

Abrí una sesión nueva para que tome las herramientas. **Mi acceso** muestra este mismo comando con el token ya puesto.

## Claude Desktop (chat)

El chat se conecta con [`mcp-remote`](https://www.npmjs.com/package/mcp-remote), un puente que corre en tu PC (hace falta Node.js 18 o más). Los *custom connectors* de Settings → Connectors no sirven para un servidor interno: se conectan desde la nube de Anthropic.

Settings → Developer → **Edit Config**, y en `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "saber": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://saber.ejemplo.com/mcp", "--header", "Authorization:${AUTH}"],
      "env": { "AUTH": "Bearer <tu_token>" }
    }
  }
}
```

Cerrá Claude Desktop del todo (también desde la bandeja del sistema) y volvé a abrirlo. Si saber se usa por HTTP sin TLS, agregá `"--allow-http"` a `args`.

## Cursor

Settings → MCP → **Add new MCP server** (`~/.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "saber": {
      "url": "https://saber.ejemplo.com/mcp",
      "headers": { "Authorization": "Bearer <tu_token>" }
    }
  }
}
```

## Que la IA la use sin pedírselo

Al conectarse, el servidor ya le manda a la IA sus instrucciones de uso. Para que además la consulte siempre, agregá esto a tu `~/.claude/CLAUDE.md` (o a las User Rules de Cursor):

```markdown
## Base de conocimiento "saber"
- Antes de investigar un tema técnico, llamá a la herramienta buscar del MCP saber.
- Si un resultado sirve, usá leer solo para la sección que necesitás.
- Al terminar una investigación, guardá lo aprendido con proponer. Revisá las notas parecidas antes de confirmar.
- Si lo nuevo contradice una nota existente, no la edites: usá conflicto.
- Nunca guardes contraseñas, tokens ni datos personales.
```

## En el día a día

- *"Fijate primero en saber cómo está armado el backup de la base."*
- *"Guardá en saber lo que aprendimos."* La IA muestra las notas parecidas y pide confirmación.
- *"Pasame el mapa de la red."* La IA te da el link del adjunto.

## Problemas comunes

| Síntoma | Qué hacer |
| --- | --- |
| `401` | Token revocado o mal copiado, o falta `Bearer ` adelante. Generá uno nuevo en **Mi acceso**. |
| No conecta | Abrí `/salud` en el navegador. Si no abre, es la red, el DNS o el proxy. |
| Claude Code no muestra las herramientas | La sesión se abrió antes de agregar saber: abrí una nueva. |
| Una nota recién guardada no aparece | Los embeddings tardan unos segundos por sección: esperá un minuto. |
