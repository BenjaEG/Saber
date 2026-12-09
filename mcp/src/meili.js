// Cliente mínimo de la API REST de Meilisearch.
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

function estable(v) {
  if (Array.isArray(v)) return `[${v.map(estable).sort().join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${estable(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}

export class Meili {
  constructor({ url, key, indice = 'notas', embedder = 'bge' }) {
    this.url = url.replace(/\/+$/, '');
    this.key = key;
    this.indice = indice;
    this.embedder = embedder;
  }

  async req(metodo, ruta, cuerpo) {
    const r = await fetch(this.url + ruta, {
      method: metodo,
      headers: {
        Authorization: `Bearer ${this.key}`,
        ...(cuerpo !== undefined && { 'Content-Type': 'application/json' }),
      },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    });
    const txt = await r.text();
    let json = null;
    try { json = txt ? JSON.parse(txt) : null; } catch { /* respuesta no JSON */ }
    if (!r.ok) throw new Error(`Meilisearch ${r.status}: ${json?.message ?? txt.slice(0, 200)}`);
    return json;
  }

  async esperar(tarea, maxMs = 10 * 60_000) {
    const fin = Date.now() + maxMs;
    while (Date.now() < fin) {
      const t = await this.req('GET', `/tasks/${tarea.taskUid}`);
      if (t.status === 'succeeded') return t;
      if (t.status === 'failed' || t.status === 'canceled') {
        throw new Error(`Tarea ${t.uid} de Meilisearch ${t.status}: ${t.error?.message ?? ''}`);
      }
      await dormir(500);
    }
    throw new Error(`La tarea ${tarea.taskUid} de Meilisearch no terminó a tiempo`);
  }

  async salud() {
    try { return (await fetch(`${this.url}/health`)).ok; } catch { return false; }
  }

  async idsYHashes() {
    const m = new Map();
    const limite = 1000;
    for (let offset = 0; ; offset += limite) {
      const r = await this.req('GET', `/indexes/${this.indice}/documents?fields=id,hash&limit=${limite}&offset=${offset}`);
      for (const d of r.results) m.set(d.id, d.hash);
      if (r.results.length < limite) return m;
    }
  }

  async agregar(docs) {
    for (let i = 0; i < docs.length; i += 100) {
      await this.esperar(await this.req('POST', `/indexes/${this.indice}/documents`, docs.slice(i, i + 100)));
    }
  }

  async borrar(ids) {
    if (ids.length) await this.esperar(await this.req('POST', `/indexes/${this.indice}/documents/delete-batch`, ids));
  }

  // Solo actualiza si cambiaron: así no se dispara una tarea en cada reindexación.
  async sinonimos(nuevos) {
    const actuales = await this.req('GET', `/indexes/${this.indice}/settings/synonyms`);
    if (estable(actuales) === estable(nuevos)) return false;
    await this.esperar(await this.req('PUT', `/indexes/${this.indice}/settings/synonyms`, nuevos));
    return true;
  }

  async buscar({ q, filtro, limite = 5, ratio = 0.5 }) {
    const r = await this.req('POST', `/indexes/${this.indice}/search`, {
      q,
      hybrid: { embedder: this.embedder, semanticRatio: ratio },
      filter: filtro,
      limit: limite,
      attributesToRetrieve: ['ref', 'nota', 'seccion', 'resumen', 'estado', 'fecha', 'autor'],
    });
    return r.hits;
  }

  // Para la web: además devuelve un fragmento recortado del contenido, con las coincidencias marcadas
  // entre \u0001 y \u0002 (la web los escapa y los convierte en <mark>).
  async buscarWeb({ q, filtro, limite = 20, ratio = 0.5 }) {
    const r = await this.req('POST', `/indexes/${this.indice}/search`, {
      q,
      hybrid: { embedder: this.embedder, semanticRatio: ratio },
      filter: filtro,
      limit: limite,
      attributesToRetrieve: ['ref', 'nota', 'seccion', 'titulo', 'resumen', 'estado', 'fecha', 'autor', 'tags', 'contenido'],
      attributesToCrop: ['contenido'],
      cropLength: 40,
      attributesToHighlight: ['contenido'],
      highlightPreTag: '\u0001',
      highlightPostTag: '\u0002',
      showRankingScore: true,
    });
    return r.hits.map(({ contenido, _formatted, _rankingScore, ...h }) => ({
      ...h,
      fragmento: _formatted?.contenido ?? '',
      puntaje: _rankingScore,
    }));
  }
}
