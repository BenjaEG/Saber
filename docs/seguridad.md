# Seguridad

saber guarda conocimiento interno de infraestructura. Está pensado para correr **solo en la red interna**: ni la web ni el MCP deberían publicarse a internet.

## Red

- Meilisearch y Ollama escuchan solo en `127.0.0.1` del host; el servidor los alcanza por la red de Docker. Las IAs nunca les hablan directo.
- Gitea queda en la red interna. Sus webhooks solo pueden llamar a la subred de Docker de saber.
- Para publicarlo con nombre y HTTPS, el ejemplo de Traefik ([traefik/saber.yml](../traefik/saber.yml)) agrega una lista de IPs internas permitidas y encabezados de seguridad.
- `TRUST_PROXY` hace que se confíe en `X-Forwarded-For` **solo** cuando el pedido viene del proxy: un cliente no puede inventarse otra IP para esquivar el freno de intentos.

## Identidad y acceso

- **Tokens de las IAs:** 32 bytes al azar, uno por persona. Se muestran una sola vez y en `tokens.json` se guarda solo su SHA-256: ni un admin puede recuperarlos. Revocar o regenerar corta el anterior al instante. El archivo se relee solo cuando cambia, sin reiniciar.
- **Login de la web:** LDAPS contra Active Directory, y solo para personas habilitadas en una lista de acceso (estar en el dominio no alcanza). Un admin local con contraseña hasheada (scrypt, comparación en tiempo constante) permite entrar si el AD no responde.
- **Freno de intentos:** 10 fallidos por IP o 3 por usuario en 15 minutos, por debajo del umbral típico de bloqueo de cuentas del AD, para que un atacante no pueda bloquear cuentas a propósito.
- **Sesiones del lado del servidor**, no JWT: la cookie (`HttpOnly`, `SameSite=Strict`, `Secure` por HTTPS) lleva solo un id al azar de 32 bytes. Cerrar sesión o quitarle el acceso a alguien la corta en el momento. En cada pedido se vuelven a leer los permisos.
- **Permisos por token:** `lectura`, `escritura`, `admin`, y la marca `nube`, que oculta las notas internas a IAs que corren fuera de la red.
- **Autoría:** el autor de cada commit lo pone el servidor según el token. Una IA no puede firmar como otra persona.

## Contenido

- **Datos sensibles:** `proponer` y `adjuntar` rechazan contraseñas o secretos con valor, credenciales en URLs, tokens Bearer, claves privadas, claves de AWS, tokens de GitHub, GitLab o Slack, JWT, CUIT/CUIL y DNI. El mensaje de error dice el tipo de dato, nunca lo repite.
- **IPs internas** solo en notas marcadas `interno: true`.
- **Nada se pisa:** las IAs no pueden editar ni borrar notas; los cambios entran como notas nuevas y los desacuerdos como issues. Todo queda en el historial de Git.

## Web

- CSP `default-src 'self'`, sin recursos de terceros: las fuentes y Mermaid se descargan al construir la imagen y se sirven desde el mismo servidor.
- El Markdown se renderiza con el HTML crudo escapado y solo con links `http(s)` y `mailto`.
- Los adjuntos HTML y SVG se sirven con CSP `sandbox` (sin acceso al origen de saber, ni a sus cookies ni a su API) y se muestran en un iframe aislado. Las descargas por `/bajar` van siempre como archivo adjunto, con `sandbox` y `default-src 'none'`.
- La API exige un encabezado propio (`X-Saber`) además de la cookie `SameSite=Strict`, como defensa extra contra CSRF.

## Secretos del servidor

- Todos en `.env` (permisos `600`), nunca en el repo ni en el compose. Los scripts los generan y los escriben sin mostrarlos.
- El servidor usa una **clave de Meilisearch restringida** al índice `notas` y a las acciones que necesita: no puede ver otras claves, crear índices ni borrar el índice. La master key solo la usan los scripts.
- `mcp-bot` es un usuario sin privilegios de Gitea con escritura solo en el repo de notas.
- El contenedor corre como el usuario `node` (uid 1000), no como root.

## Límites conocidos

- Los tokens quedan en texto plano en la configuración de cada cliente (Claude Code, Cursor): es como funcionan hoy los clientes MCP.
- La detección de datos sensibles es por patrones: reduce errores, pero no reemplaza el criterio de la persona que confirma la nota.
