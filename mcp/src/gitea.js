// Escritura en el repo kb por la API de Gitea (archivos e issues).
export class Gitea {
  constructor({ url, token, repo, publico }) {
    this.url = url.replace(/\/+$/, '');
    this.publico = (publico || url).replace(/\/+$/, '');
    this.token = token;
    this.repo = repo;
    this.etiquetas = new Map();
  }

  // Gitea arma los links con su URL interna (http://gitea:3000): pasarlos a la que se abre desde la red.
  urlPublica(u) {
    if (!u) return '';
    try {
      const x = new URL(u);
      return this.publico + x.pathname + x.search + x.hash;
    } catch {
      return u;
    }
  }

  async api(metodo, ruta, cuerpo) {
    const r = await fetch(`${this.url}/api/v1${ruta}`, {
      method: metodo,
      headers: {
        Authorization: `token ${this.token}`,
        Accept: 'application/json',
        ...(cuerpo !== undefined && { 'Content-Type': 'application/json' }),
      },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    });
    const txt = await r.text();
    let json = null;
    try { json = txt ? JSON.parse(txt) : null; } catch { /* respuesta no JSON */ }
    if (!r.ok) {
      const err = new Error(`Gitea ${r.status}: ${json?.message ?? txt.slice(0, 200)}`);
      err.status = r.status;
      throw err;
    }
    return json;
  }

  #ruta(archivo) {
    return archivo.split('/').map(encodeURIComponent).join('/');
  }

  async existe(archivo) {
    try {
      await this.api('GET', `/repos/${this.repo}/contents/${this.#ruta(archivo)}?ref=main`);
      return true;
    } catch (e) {
      if (e.status === 404) return false;
      throw e;
    }
  }

  // Crea un archivo nuevo en main. Gitea responde 422 si ya existe: nunca pisa.
  async crearArchivo({ archivo, contenido, mensaje, autor }) {
    const r = await this.api('POST', `/repos/${this.repo}/contents/${this.#ruta(archivo)}`, {
      content: Buffer.from(contenido, 'utf8').toString('base64'),
      message: mensaje,
      branch: 'main',
      author: autor,
    });
    return { sha: r.commit?.sha ?? '', url: this.urlPublica(r.content?.html_url) };
  }

  // Varios archivos nuevos en un solo commit (adjunto + su descripción). Falla si alguno ya existe.
  async crearArchivos({ archivos, mensaje, autor }) {
    const r = await this.api('POST', `/repos/${this.repo}/contents`, {
      files: archivos.map((a) => ({
        operation: 'create',
        path: a.archivo,
        content: (Buffer.isBuffer(a.contenido) ? a.contenido : Buffer.from(a.contenido, 'utf8')).toString('base64'),
      })),
      message: mensaje,
      branch: 'main',
      author: autor,
    });
    return { sha: r.commit?.sha ?? '' };
  }

  async idEtiqueta(nombre) {
    if (!this.etiquetas.has(nombre)) {
      const lista = await this.api('GET', `/repos/${this.repo}/labels?limit=100`);
      const e = lista.find((l) => l.name.toLowerCase() === nombre.toLowerCase());
      if (!e) throw new Error(`No existe la etiqueta "${nombre}" en ${this.repo}`);
      this.etiquetas.set(nombre, e.id);
    }
    return this.etiquetas.get(nombre);
  }

  async crearIssue({ titulo, cuerpo, etiqueta }) {
    const labels = etiqueta ? [await this.idEtiqueta(etiqueta)] : [];
    const r = await this.api('POST', `/repos/${this.repo}/issues`, { title: titulo, body: cuerpo, labels });
    return { numero: r.number, url: this.urlPublica(r.html_url) };
  }

  // --- Usuarios y colaboradores (requieren un token de administrador de Gitea) ---

  async colaboradores() {
    const lista = await this.api('GET', `/repos/${this.repo}/collaborators?limit=100`);
    return (lista || []).map((c) => c.login.toLowerCase());
  }

  async usuarioExiste(usuario) {
    try {
      await this.api('GET', `/users/${encodeURIComponent(usuario)}`);
      return true;
    } catch (e) {
      if (e.status === 404) return false;
      throw e;
    }
  }

  // Crea la cuenta con una contraseña inicial que Gitea obliga a cambiar en el primer ingreso.
  async crearUsuario({ usuario, email, nombre, password }) {
    return this.api('POST', '/admin/users', {
      username: usuario,
      email,
      full_name: nombre,
      password,
      must_change_password: true,
      send_notify: false,
    });
  }

  async bloquearUsuario(usuario, bloquear = true) {
    return this.api('PATCH', `/admin/users/${encodeURIComponent(usuario)}`, {
      login_name: usuario,
      source_id: 0,
      prohibit_login: bloquear,
    });
  }

  async agregarColaborador(usuario, permiso = 'write') {
    return this.api('PUT', `/repos/${this.repo}/collaborators/${encodeURIComponent(usuario)}`, { permission: permiso });
  }

  async quitarColaborador(usuario) {
    try {
      await this.api('DELETE', `/repos/${this.repo}/collaborators/${encodeURIComponent(usuario)}`);
    } catch (e) {
      if (e.status !== 404) throw e;
    }
  }
}
