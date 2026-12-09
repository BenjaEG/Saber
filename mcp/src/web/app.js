// Web de saber: buscar, explorar, leer notas y administrar usuarios. Sin dependencias.
'use strict';

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Fragmentos de Meilisearch: las coincidencias vienen entre \u0001 y \u0002.
const resaltar = (s) => esc(s).replace(/\u0001/g, '<mark>').replace(/\u0002/g, '</mark>');
const fechaHora = (iso) => (iso ? new Date(iso).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' }) : '—');
const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;

const ICONOS = {
  buscar: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  carpeta: '<path d="M3 7h7l2 2h9v10H3z"/>',
  clip: '<path d="m21 12-8.5 8.5a5 5 0 0 1-7-7L14 5a3.5 3.5 0 0 1 5 5l-8.5 8.5a2 2 0 0 1-3-3L15 8"/>',
  alerta: '<path d="M12 9v4M12 17h.01"/><path d="M10.3 3.9 2 18a2 2 0 0 0 1.7 3h16.6a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/>',
};
const icono = (n) => `<svg class="icono" viewBox="0 0 24 24" aria-hidden="true">${ICONOS[n]}</svg>`;
const iniciales = (nombre) => String(nombre || '?').split(/[\s._-]+/).filter(Boolean).slice(0, 2).map((p) => p[0].toUpperCase()).join('');

let yo = null;
let info = {};
let cacheNotas = null;

// ---------- API ----------

async function api(metodo, ruta, cuerpo) {
  const r = await fetch(ruta, {
    method: metodo,
    credentials: 'same-origin',
    headers: { 'X-Saber': '1', ...(cuerpo !== undefined && { 'Content-Type': 'application/json' }) },
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
  });
  const datos = await r.json().catch(() => ({}));
  if (r.status === 401 && ruta !== '/api/login') {
    mostrarLogin();
    throw new Error('Tu sesión venció. Volvé a ingresar.');
  }
  if (!r.ok) throw new Error(datos.error || `Error ${r.status}`);
  return datos;
}

function avisar(texto) {
  const el = $('#aviso');
  el.textContent = texto;
  el.hidden = false;
  clearTimeout(avisar.t);
  avisar.t = setTimeout(() => { el.hidden = true; }, 3500);
}

// ---------- Sesión ----------

function mostrarLogin() {
  yo = null;
  $('.barra-superior').hidden = true;
  $('#vista').hidden = true;
  $('#login').hidden = false;
  $('#usuario').focus();
}

async function entrar(ev) {
  ev.preventDefault();
  const err = $('#error-login');
  const boton = $('#form-login button[type=submit]');
  err.hidden = true;
  boton.disabled = true;
  try {
    await api('POST', '/api/login', { usuario: $('#usuario').value.trim(), password: $('#password').value });
    $('#password').value = '';
    await iniciarSesion();
  } catch (e) {
    err.textContent = e.message;
    err.hidden = false;
    $('#password').select();
  } finally {
    boton.disabled = false;
  }
}

async function iniciarSesion() {
  const r = await api('GET', '/api/yo');
  yo = r.usuario;
  info = r;
  cacheNotas = null;
  $('#login').hidden = true;
  $('.barra-superior').hidden = false;
  $('#vista').hidden = false;
  $('#quien').textContent = yo.local ? `${yo.id} (local)` : yo.nombre;
  $('#avatar').textContent = iniciales(yo.local ? yo.id : yo.nombre);
  $('nav a[data-vista=admin]').hidden = !yo.permisos.includes('admin');
  $('nav a[data-vista=acceso]').hidden = Boolean(yo.local);
  if (yo.local && !location.hash) location.hash = '#/admin';
  rutear();
}

async function salir() {
  await api('POST', '/api/logout').catch(() => {});
  mostrarLogin();
}

// ---------- Rutas: #/buscar?q=…, #/explorar?cat=…, #/nota/<id>/<seccion>, #/grupo/<nombre>/<id>, #/admin ----------

function rutaActual() {
  const h = location.hash.replace(/^#\/?/, '') || 'buscar';
  const [camino, consulta = ''] = h.split('?');
  const partes = camino.split('/').map(decodeURIComponent);
  return { vista: partes[0], partes: partes.slice(1), params: new URLSearchParams(consulta) };
}

async function rutear() {
  if (!yo) return;
  const { vista, partes, params } = rutaActual();
  const seccionNav = ['nota', 'grupo', 'adjunto'].includes(vista) ? 'explorar' : vista;
  $$('.barra-superior nav a').forEach((a) => a.classList.toggle('activa', a.dataset.vista === seccionNav));
  const el = $('#vista');
  try {
    if (vista === 'explorar') await vistaExplorar(el, params);
    else if (vista === 'nota') await vistaNota(el, partes[0], partes[1]);
    else if (vista === 'grupo') await vistaGrupo(el, partes[0], partes[1], partes[2]);
    else if (vista === 'adjunto') await vistaAdjunto(el, partes[0], partes[1]);
    else if (vista === 'admin' && yo.permisos.includes('admin')) await vistaAdmin(el);
    else if (vista === 'acceso' && !yo.local) await vistaAcceso(el);
    else await vistaBuscar(el, params);
  } catch (e) {
    el.innerHTML = `<div class="alerta error">${esc(e.message)}</div>`;
  }
}

// ---------- Vista simple: las notas de una misma serie se muestran juntas ----------
// Solo cambia la presentación: cada nota sigue siendo un archivo aparte y la IA las ve igual.

const vistaSimple = () => localStorage.getItem('saber.vistaSimple') !== '0';
const casillaVistaSimple = () => `<label class="casilla" title="Muestra juntas las notas de una misma serie (por ejemplo, todas las del ERP)">
  <input type="checkbox" id="vista-simple"${vistaSimple() ? ' checked' : ''}> Vista simple</label>`;
function activarVistaSimple(alCambiar) {
  $('#vista-simple').addEventListener('change', (ev) => {
    localStorage.setItem('saber.vistaSimple', ev.target.checked ? '1' : '0');
    alCambiar();
  });
}
// "ERP — cierre de mes" dentro del grupo "ERP" se muestra como "Cierre de mes".
// Solo si después del nombre del grupo viene un separador; si no, el título queda entero.
const sinPrefijo = (titulo, grupo) => {
  if (!grupo || !titulo.startsWith(grupo)) return titulo;
  const m = titulo.slice(grupo.length).match(/^\s*[—–:-]\s+(.+)$/);
  return m ? m[1].charAt(0).toUpperCase() + m[1].slice(1) : titulo;
};
const rutaGrupo = (g, id) => `#/grupo/${encodeURIComponent(g)}${id ? `/${encodeURIComponent(id)}` : ''}`;

// Agrupa una lista ordenada. Un grupo con una sola nota se muestra como nota suelta.
function agrupar(lista, grupoDe) {
  const cuenta = new Map();
  for (const x of lista) { const g = grupoDe(x); if (g) cuenta.set(g, (cuenta.get(g) || 0) + 1); }
  const items = [];
  const vistos = new Map();
  for (const x of lista) {
    const g = grupoDe(x);
    if (g && cuenta.get(g) > 1) {
      if (!vistos.has(g)) { const item = { grupo: g, miembros: [] }; vistos.set(g, item); items.push(item); }
      vistos.get(g).miembros.push(x);
    } else {
      items.push({ nota: x });
    }
  }
  return items;
}

// Series: grupos con al menos dos notas vigentes, de la más grande a la más chica.
function seriesDe(notas) {
  const por = new Map();
  for (const n of notas) {
    if (!n.grupo || n.estado !== 'vigente') continue;
    if (!por.has(n.grupo)) por.set(n.grupo, []);
    por.get(n.grupo).push(n);
  }
  return [...por].filter(([, l]) => l.length > 1).sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0], 'es'));
}

function lateralSeries(notas, actual) {
  const series = seriesDe(notas);
  if (!series.length) return '';
  return `<div class="tarjeta"><h2>Series</h2><div class="lista-series">
    ${series.map(([g, l]) => `<a href="${rutaGrupo(g)}"${g === actual ? ' class="activa"' : ''}>${esc(g)} <span class="cuenta">${l.length}</span></a>`).join('')}
  </div></div>`;
}

// ---------- Buscar ----------

const MODOS = [
  ['equilibrado', 'Equilibrado'],
  ['significado', 'Por significado'],
  ['palabras', 'Por palabras exactas'],
];

async function vistaBuscar(el, params) {
  const q = params.get('q') || '';
  const modo = params.get('modo') || 'equilibrado';
  const todas = params.get('todas') === '1';
  el.innerHTML = `
    <h1>¿Qué querés saber?</h1>
    <p class="intro">Buscá con tus palabras: encuentra notas aunque usen otros términos.</p>
    <form id="form-buscar" class="busqueda">
      <label class="campo-busqueda">${icono('buscar')}
        <input name="q" type="search" value="${esc(q)}" placeholder="Ej.: cuántos backups guardamos en PBS" autocomplete="off" required aria-label="Buscar"></label>
      <select name="modo" aria-label="Modo de búsqueda">
        ${MODOS.map(([v, t]) => `<option value="${v}"${v === modo ? ' selected' : ''}>${t}</option>`).join('')}
      </select>
      <button type="submit">Buscar</button>
    </form>
    <div class="opciones">
      <label class="casilla"><input type="checkbox" id="todas"${todas ? ' checked' : ''}> Incluir notas reemplazadas</label>
      ${casillaVistaSimple()}
    </div>
    <div class="con-lateral">
      <div class="principal" id="resultados"></div>
      <aside class="lateral-derecha" id="lateral-buscar"></aside>
    </div>`;

  obtenerNotas().then(({ notas }) => { const a = $('#lateral-buscar'); if (a) a.innerHTML = lateralSeries(notas); }).catch(() => {});
  const form = $('#form-buscar');
  const ir = () => {
    const p = new URLSearchParams({ q: form.q.value.trim(), modo: form.modo.value });
    if ($('#todas').checked) p.set('todas', '1');
    location.hash = `#/buscar?${p}`;
  };
  form.addEventListener('submit', (ev) => { ev.preventDefault(); ir(); });
  $('#todas').addEventListener('change', () => { if (form.q.value.trim()) ir(); });
  activarVistaSimple(() => rutear());
  if (!q) { form.q.focus(); return mostrarRecientes($('#resultados')); }

  const res = $('#resultados');
  res.innerHTML = '<p class="sutil">Buscando…</p>';
  const p = new URLSearchParams({ q, modo });
  if (todas) p.set('todas', '1');
  const [{ hits }, { notas }] = await Promise.all([api('GET', `/api/buscar?${p}`), obtenerNotas()]);
  if (!hits.length) {
    res.innerHTML = '<div class="vacio">No encontré nada. Probá con otras palabras o con el modo "Por significado".</div>';
    return;
  }
  // Agrupar por nota, en el orden del mejor resultado.
  const porNota = new Map();
  for (const h of hits) {
    if (!porNota.has(h.nota)) porNota.set(h.nota, []);
    porNota.get(h.nota).push(h);
  }
  const grupoDe = new Map(notas.map((n) => [n.id, n.grupo]));
  const tamSerie = new Map(seriesDe(notas).map(([g, l]) => [g, l.length]));
  const resultados = [...porNota.values()];
  const items = vistaSimple() ? agrupar(resultados, (secs) => grupoDe.get(secs[0].nota)) : resultados.map((nota) => ({ nota }));

  const cuerpoNota = (secs, grupo) => {
    const n = secs[0];
    const serie = !grupo && tamSerie.has(grupoDe.get(n.nota)) ? grupoDe.get(n.nota) : '';
    return `
        <div class="encabezado">
          <a class="titulo" href="#/nota/${encodeURIComponent(n.nota)}">${esc(sinPrefijo(n.titulo, grupo))}</a>
          ${grupo ? (n.estado !== 'vigente' ? `<span class="etiqueta ${esc(n.estado)}">${esc(n.estado)}</span>` : '') : `<span class="etiqueta ${esc(n.estado)}">${esc(n.estado)}</span>`}
          ${serie ? `<a class="etiqueta" href="${rutaGrupo(serie)}">Serie ${esc(serie)}</a>` : ''}
        </div>
        <p class="resumen">${esc(n.resumen)}</p>
        <div class="meta"><span>${esc(n.autor)}</span><span>${esc(n.fecha)}</span> ${etiquetasTags(n.tags)}</div>
        <ul class="secciones">
          ${secs.map((s) => `<li>
            <a href="#/nota/${encodeURIComponent(s.nota)}/${encodeURIComponent(s.ref.split('#')[1])}">${esc(s.seccion)}</a>
            ${s.fragmento ? `<p class="fragmento">${resaltar(s.fragmento)}</p>` : ''}
          </li>`).join('')}
        </ul>`;
  };

  res.innerHTML = `<div class="resumen-resultados"><strong>${plural(porNota.size, 'nota', 'notas')}</strong> para «${esc(q)}» · ${plural(hits.length, 'sección', 'secciones')}</div>`
    + items.map((it) => (it.grupo
      ? `<article class="tarjeta resultado grupo">
          <div class="encabezado-grupo">${icono('carpeta')}<a href="${rutaGrupo(it.grupo)}">${esc(it.grupo)}</a>
            <span class="etiqueta serie">Serie · ${plural(tamSerie.get(it.grupo) || it.miembros.length, 'nota', 'notas')}</span></div>
          ${it.miembros.map((secs) => `<div class="sub-resultado">${cuerpoNota(secs, it.grupo)}</div>`).join('')}
          <a class="ver-serie" href="${rutaGrupo(it.grupo)}">Ver las ${tamSerie.get(it.grupo) || it.miembros.length} notas de ${esc(it.grupo)} →</a>
        </article>`
      : `<article class="tarjeta resultado">${cuerpoNota(it.nota)}</article>`)).join('');
}

async function mostrarRecientes(el) {
  const { notas } = await obtenerNotas();
  const recientes = notas.filter((n) => n.estado === 'vigente').slice(0, 5);
  if (!recientes.length) { el.innerHTML = '<div class="vacio">Todavía no hay notas. Pedile a tu IA que guarde algo en saber.</div>'; return; }
  el.innerHTML = `<h2>Últimas notas</h2><div class="lista-notas">${recientes.map((n) => tarjetaNota(n)).join('')}</div>`;
}

function etiquetasTags(tags = []) {
  if (!tags.length) return '';
  return `<span class="tags">${tags.map((t) => `<span class="tag">${esc(t)}</span>`).join('')}</span>`;
}

// ---------- Explorar ----------

async function obtenerNotas() {
  // Se guarda la promesa: si dos partes de la vista la piden a la vez, se trae una sola vez.
  if (!cacheNotas) cacheNotas = api('GET', '/api/notas').catch((e) => { cacheNotas = null; throw e; });
  return cacheNotas;
}

function tarjetaNota(n) {
  return `
    <a class="tarjeta nota-item" href="#/nota/${encodeURIComponent(n.id)}">
      <span class="cabeza"><span class="titulo">${esc(n.titulo)}</span>
        ${n.estado !== 'vigente' ? `<span class="etiqueta ${esc(n.estado)}">${esc(n.estado)}</span>` : ''}
        ${n.interno ? '<span class="etiqueta interno">interna</span>' : ''}</span>
      <p>${esc(n.resumen)}</p>
      <span class="meta"><span>${esc(n.categoria || 'sin categoría')}</span><span>${esc(n.fecha)}</span><span>${plural(n.secciones, 'sección', 'secciones')}</span>${n.adjuntos ? `<span>${plural(n.adjuntos, 'adjunto', 'adjuntos')}</span>` : ''} ${etiquetasTags(n.tags.slice(0, 4))}</span>
    </a>`;
}

const MAX_EN_TARJETA = 5;
function tarjetaGrupo(g, notas) {
  const tags = [...new Set(notas.flatMap((n) => n.tags))].slice(0, 5);
  const visibles = notas.length > MAX_EN_TARJETA + 1 ? notas.slice(0, MAX_EN_TARJETA - 1) : notas;
  return `
    <a class="tarjeta nota-item grupo-item" href="${rutaGrupo(g)}">
      <span class="cabeza">${icono('carpeta')}<span class="titulo">${esc(g)}</span>
        ${notas.some((n) => n.interno) ? '<span class="etiqueta interno">interna</span>' : ''}
        <span class="cuenta-grupo">${plural(notas.length, 'nota', 'notas')}</span></span>
      <span class="meta">${etiquetasTags(tags)}</span>
      <ul class="grupo-notas">${visibles.map((n) => `<li>${esc(sinPrefijo(n.titulo, g))}${n.estado !== 'vigente' ? ` <span class="etiqueta ${esc(n.estado)}">${esc(n.estado)}</span>` : ''}</li>`).join('')}
        ${visibles.length < notas.length ? `<li class="mas">y ${notas.length - visibles.length} más</li>` : ''}</ul>
    </a>`;
}

async function vistaExplorar(el, params) {
  cacheNotas = null; // en Explorar siempre se trae la lista fresca
  const { notas, categorias } = await obtenerNotas();
  const cat = params.get('cat') || '';
  const conteo = (c) => notas.filter((n) => n.categoria === c && n.estado === 'vigente').length;

  const vigentes = notas.filter((n) => n.estado === 'vigente');
  const series = seriesDe(notas);
  const enSeries = series.reduce((t, [, l]) => t + l.length, 0);
  el.innerHTML = `
    <div class="cabecera-vista">
      <div>
        <h1>Explorar</h1>
        <p>${plural(vigentes.length, 'nota vigente', 'notas vigentes')} · ${plural(series.length, 'serie', 'series')} · ${plural(vigentes.length - enSeries, 'suelta', 'sueltas')}</p>
      </div>
      <div class="controles">
        <label class="filtro">${icono('buscar')}<input type="search" id="filtro" placeholder="Filtrar por título, resumen, autor o tag" autocomplete="off" aria-label="Filtrar"></label>
        <div class="segmentado" role="group" aria-label="Vista">
          <button type="button" data-simple="1" aria-pressed="${vistaSimple()}">Vista simple</button>
          <button type="button" data-simple="0" aria-pressed="${!vistaSimple()}">Todas las notas</button>
        </div>
      </div>
    </div>
    <div class="categorias">
      <a href="#/explorar"${!cat ? ' class="activa"' : ''}>Todas <span class="cuenta">${vigentes.length}</span></a>
      ${categorias.map((c) => `<a href="#/explorar?cat=${encodeURIComponent(c)}"${c === cat ? ' class="activa"' : ''}>${esc(c)} <span class="cuenta">${conteo(c)}</span></a>`).join('')}
      <label class="casilla" style="margin-left:auto"><input type="checkbox" id="ver-todas"> Mostrar reemplazadas</label>
    </div>
    <div class="lista-notas" id="lista"></div>`;

  $$('.segmentado button', el).forEach((b) => b.addEventListener('click', () => {
    localStorage.setItem('saber.vistaSimple', b.dataset.simple);
    $$('.segmentado button', el).forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    pintar();
  }));
  const pintar = () => {
    const f = $('#filtro').value.trim().toLowerCase();
    const todas = $('#ver-todas').checked;
    const lista = notas.filter((n) => (!cat || n.categoria === cat)
      && (todas || n.estado === 'vigente')
      && (!f || [n.titulo, n.resumen, n.autor, n.id, n.grupo, ...n.tags].join(' ').toLowerCase().includes(f)));
    if (!lista.length) { $('#lista').innerHTML = '<div class="vacio">No hay notas con ese filtro.</div>'; return; }
    const items = vistaSimple() ? agrupar(lista, (n) => n.grupo) : lista.map((nota) => ({ nota }));
    $('#lista').innerHTML = items.map((it) => (it.grupo ? tarjetaGrupo(it.grupo, it.miembros) : tarjetaNota(it.nota))).join('');
  };
  $('#filtro').addEventListener('input', pintar);
  $('#ver-todas').addEventListener('change', pintar);
  pintar();
}

// ---------- Adjuntos, HTML aislados y diagramas ----------

const SANDBOX = 'allow-scripts allow-popups allow-popups-to-escape-sandbox';
const tamano = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);

function marcoHtml(url, titulo) {
  return `<figure class="embed">
    <iframe src="${esc(url)}" sandbox="${SANDBOX}" loading="lazy" title="${esc(titulo)}"></iframe>
    <figcaption>${esc(titulo)} · <a href="${esc(url)}" target="_blank" rel="noopener">Abrir en pestaña nueva</a></figcaption>
  </figure>`;
}

// Los adjuntos que el texto ya muestra no se repiten: van solo en la lista lateral.
function bloqueAdjuntos(n, articulo) {
  if (!n.adjuntos?.length) return '';
  const usados = new Set($$('a.adjunto, a.imagen', articulo).map((a) => a.getAttribute('href')));
  const sueltos = n.adjuntos.filter((a) => !usados.has(a.url));
  if (!sueltos.length) return '';
  return `<section class="seccion adjuntos-nota" id="sec-${esc(n.id)}-adjuntos">
    <h2>Adjuntos</h2>
    ${sueltos.map((a) => {
      const d = a.descripcion || a.archivo;
      if (a.imagen) return `<figure class="figura"><a href="${esc(a.url)}" class="imagen" target="_blank" rel="noopener"><img src="${esc(a.url)}" alt="${esc(d)}" loading="lazy"></a><figcaption>${esc(d)}</figcaption></figure>`;
      if (a.embed) return marcoHtml(a.url, d);
      return `<p><a class="adjunto" href="${esc(a.url)}" target="_blank" rel="noopener"${a.descarga ? ' download' : ''}>${esc(a.archivo)}</a> — ${esc(d)} <span class="sutil">(${esc(a.tipo)}, ${tamano(a.tamano)})</span></p>`;
    }).join('')}
  </section>`;
}

function listaAdjuntos(n) {
  if (!n.adjuntos?.length) return '';
  return `<h2>Adjuntos</h2>
    <ul class="lista-adjuntos">${n.adjuntos.map((a) => `<li><span class="tipo-adjunto">${esc(a.tipo)}</span>
      <span><a href="${esc(a.url)}" target="_blank" rel="noopener"${a.descarga ? ' download' : ''}>${esc(a.archivo)}</a> <span class="sutil">${tamano(a.tamano)}</span>${a.descripcion ? `<span class="meta">${esc(a.descripcion)}</span>` : ''}</span></li>`).join('')}</ul>`;
}

// ---------- Link directo a un adjunto: #/adjunto/<nota>/<archivo> ----------
// Es el link que la IA le pasa al usuario por chat. Si no hay sesión, primero se muestra el login
// y después se llega acá. Lo que se ve en el navegador (HTML, PDF, imágenes) se abre en esta misma
// pestaña; lo que se descarga (CSV, DOCX) se descarga y la página queda con el detalle.
async function vistaAdjunto(el, idNota, archivo) {
  const n = await api('GET', `/api/notas/${encodeURIComponent(idNota)}`);
  const rutaNota = `#/nota/${encodeURIComponent(n.id)}`;
  const a = (n.adjuntos || []).find((x) => x.archivo === archivo);
  if (!a) {
    el.innerHTML = `<div class="alerta error">La nota «${esc(n.titulo)}» no tiene el adjunto «${esc(archivo || '')}».</div>
      <p><a href="${rutaNota}">Ver la nota y sus adjuntos →</a></p>`;
    return;
  }
  el.innerHTML = `<div class="tarjeta adjunto-directo">
      <p class="sutil">${icono('clip')} Adjunto · ${esc(a.tipo.toUpperCase())} · ${tamano(a.tamano)}</p>
      <h1>${esc(a.archivo)}</h1>
      ${a.descripcion ? `<p>${esc(a.descripcion)}</p>` : ''}
      <p class="meta">De la nota <a href="${rutaNota}">${esc(n.titulo)}</a></p>
      <p class="sutil" id="estado-adjunto">${a.descarga ? 'La descarga tendría que empezar sola.' : 'Abriendo…'}</p>
      <div class="botones">
        <a class="boton secundario" href="${rutaNota}">Ver la nota</a>
        <a class="boton" id="abrir-adjunto" href="${esc(a.url)}"${a.descarga ? ` download="${esc(a.archivo)}"` : ''}>${a.descarga ? 'Descargar' : 'Abrir'}</a>
      </div>
    </div>`;
  if (a.descarga) {
    $('#abrir-adjunto').click();
    $('#estado-adjunto').textContent = 'Si la descarga no empezó, tocá Descargar.';
  } else {
    // replace: con "Atrás" se vuelve a donde estaba el usuario, no a esta página intermedia.
    location.replace(a.url);
  }
}

// Los links a HTML adjuntos (mapas) se muestran en un iframe aislado debajo del párrafo.
function incrustarHtml(raiz) {
  for (const a of $$('a[data-embed]', raiz)) {
    if (a.dataset.listo) continue;
    a.dataset.listo = '1';
    const tmp = document.createElement('div');
    tmp.innerHTML = marcoHtml(a.getAttribute('href'), a.textContent);
    (a.closest('p') || a).after(tmp.firstElementChild);
  }
}

let cargaMermaid = null;
function cargarMermaid() {
  if (!cargaMermaid) {
    cargaMermaid = new Promise((resolver, rechazar) => {
      const s = document.createElement('script');
      s.src = '/vendor/mermaid.min.js';
      s.onload = () => {
        window.mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          theme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'default',
        });
        resolver(window.mermaid);
      };
      s.onerror = () => { cargaMermaid = null; rechazar(new Error('No se pudo cargar Mermaid.')); };
      document.head.append(s);
    });
  }
  return cargaMermaid;
}

async function dibujarDiagramas(raiz) {
  const bloques = $$('pre.mermaid-fuente', raiz);
  if (!bloques.length) return;
  let mermaid;
  try { mermaid = await cargarMermaid(); } catch { return; }
  for (const [i, pre] of bloques.entries()) {
    try {
      const { svg } = await mermaid.render(`diagrama-${Date.now()}-${i}`, pre.textContent);
      const div = document.createElement('div');
      div.className = 'diagrama';
      div.innerHTML = svg;
      pre.replaceWith(div);
    } catch {
      pre.classList.add('con-error');
      pre.title = 'No se pudo dibujar el diagrama: se muestra el texto.';
    }
  }
}

function mejorarContenido(raiz) {
  incrustarHtml(raiz);
  dibujarDiagramas(raiz);
  $$('[data-adjuntar]', raiz).forEach((b) => b.addEventListener('click', () => dialogoAdjuntar(b.dataset.adjuntar)));
}

const ACEPTA = '.png,.jpg,.jpeg,.webp,.gif,.svg,.html,.pdf,.csv,.docx';
const MAX_ADJUNTO = 10 * 1024 * 1024;

function dialogoAdjuntar(idNota) {
  abrirDialogo(`
    <form class="form-dialogo">
      <h2>Adjuntar archivo</h2>
      <p class="meta">A la nota <code>${esc(idNota)}</code>. Lo importante tiene que estar en el texto de la nota: el adjunto lo ilustra.</p>
      <div class="campo"><label for="a-archivo">Archivo</label>
        <input id="a-archivo" name="archivo" type="file" required accept="${ACEPTA}">
        <small>Hasta 10 MB: HTML (mapas), imágenes, SVG, PDF, CSV o DOCX. Los HTML se muestran aislados.</small></div>
      <div class="campo"><label for="a-desc">Descripción</label>
        <input id="a-desc" name="descripcion" required minlength="3" maxlength="300" autocomplete="off" placeholder="Qué muestra. Ej.: Mapa de enlaces entre sucursales">
        <small>Es lo que encuentra el buscador. Sin contraseñas ni datos personales: las imágenes no se pueden revisar solas.</small></div>
      <p class="alerta error" hidden></p>
      <div class="botones"><button type="button" class="secundario" data-cerrar>Cancelar</button><button type="submit">Subir</button></div>
    </form>`, async (f) => {
    const archivo = f.archivo.files[0];
    if (!archivo) throw new Error('Elegí un archivo.');
    if (archivo.size > MAX_ADJUNTO) throw new Error('El archivo supera 10 MB.');
    const p = new URLSearchParams({ archivo: archivo.name, descripcion: f.descripcion.value.trim() });
    const r = await fetch(`/api/notas/${encodeURIComponent(idNota)}/adjuntos?${p}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'X-Saber': '1', 'Content-Type': 'application/octet-stream' },
      body: archivo,
    });
    const datos = await r.json().catch(() => ({}));
    if (r.status === 401) { $('#dialogo').close(); mostrarLogin(); return; }
    if (!r.ok) throw new Error(datos.error || `Error ${r.status}`);
    $('#dialogo').close();
    avisar('Adjunto subido. Aparece en la nota en unos segundos.');
    cacheNotas = null;
    setTimeout(rutear, 2500);
  });
}

// ---------- Nota ----------

async function vistaNota(el, id, seccion) {
  const [n, lista] = await Promise.all([
    api('GET', `/api/notas/${encodeURIComponent(id)}`),
    obtenerNotas().then((r) => r.notas).catch(() => []),
  ]);
  const fuentes = n.fuentes.map((f) => (/^https?:\/\//i.test(f)
    ? `<a href="${esc(f)}" target="_blank" rel="noopener noreferrer">${esc(f)}</a>` : esc(f))).join('<br>');
  const serie = n.grupo ? lista.filter((x) => x.grupo === n.grupo && (x.estado === 'vigente' || x.id === n.id)) : [];
  const MAX_SERIE = 7;
  let enLista = serie;
  if (serie.length > MAX_SERIE) {
    const i = Math.max(0, serie.findIndex((x) => x.id === n.id));
    const desde = Math.min(Math.max(0, i - 3), serie.length - MAX_SERIE);
    enLista = serie.slice(desde, desde + MAX_SERIE);
  }
  el.innerHTML = `
    <nav class="migas" aria-label="Ubicación"><a href="#/explorar">Explorar</a><span class="sep">/</span><a href="#/explorar?cat=${encodeURIComponent(n.categoria)}">${esc(n.categoria || 'sin categoría')}</a>${n.grupo ? `<span class="sep">/</span><a href="${rutaGrupo(n.grupo, n.id)}">${esc(n.grupo)}</a>` : ''}</nav>
    <div class="nota">
      <article>
        <div class="chips">
          <span class="etiqueta ${esc(n.estado)}">${esc(n.estado)}</span>
          ${n.interno ? '<span class="etiqueta interno">interna</span>' : ''}
          ${n.confianza ? `<span class="etiqueta">confianza ${esc(n.confianza)}</span>` : ''}
        </div>
        <h1>${esc(n.titulo)}</h1>
        <p class="resumen-nota">${esc(n.resumen)}</p>
        <div class="meta-nota">
          <span>${esc(n.autor)}</span><span>${esc(n.fecha)}</span>
          ${n.reemplaza ? `<span>Reemplaza a <a href="#/nota/${encodeURIComponent(n.reemplaza)}">${esc(n.reemplaza)}</a></span>` : ''}
          ${n.puedeAdjuntar ? `<span class="acciones-nota"><button type="button" class="secundario con-icono" data-adjuntar="${esc(n.id)}">${icono('clip')}Adjuntar archivo</button></span>` : ''}
        </div>
        ${n.reemplazadaPor ? `<div class="banda">${icono('alerta')}<span>Esta nota fue reemplazada por <a href="#/nota/${encodeURIComponent(n.reemplazadaPor)}">${esc(n.reemplazadaPor)}</a>.</span></div>` : ''}
        ${n.estado === 'en-conflicto' ? `<div class="banda">${icono('alerta')}<span>Esta nota tiene un conflicto abierto en Gitea.</span></div>` : ''}
        ${n.secciones.map((s) => `
          <section class="seccion" id="sec-${esc(s.slug)}">
            <h2>${esc(s.titulo)}</h2>
            ${s.html}
          </section>`).join('')}
      </article>
      <aside class="indice">
        <div class="tarjeta">
          <h2>En esta nota</h2>
          <ol>${n.secciones.map((s) => `<li><a href="#/nota/${encodeURIComponent(n.id)}/${encodeURIComponent(s.slug)}">${esc(s.titulo)}</a></li>`).join('')}</ol>
        </div>
        ${serie.length > 1 ? `<div class="tarjeta">
          <div class="cabeza-serie"><h2>Serie ${esc(n.grupo)}</h2><span class="cuenta">${plural(serie.length, 'nota', 'notas')}</span></div>
          <div class="serie-lista">
            ${enLista.map((x) => (x.id === n.id
              ? `<span class="actual" aria-current="page">${esc(sinPrefijo(x.titulo, n.grupo))}</span>`
              : `<a href="#/nota/${encodeURIComponent(x.id)}">${esc(sinPrefijo(x.titulo, n.grupo))}</a>`)).join('')}
            <a class="ver-serie" href="${rutaGrupo(n.grupo, n.id)}">Ver la serie completa →</a>
          </div>
        </div>` : ''}
        ${n.adjuntos.length ? `<div class="tarjeta">${listaAdjuntos(n)}</div>` : ''}
        <div class="tarjeta">
          <dl class="ficha">
            <dt>Id</dt><dd><code>${esc(n.id)}</code></dd>
            <dt>Categoría</dt><dd>${esc(n.categoria || 'sin categoría')}</dd>
            ${n.grupo && serie.length <= 1 ? `<dt>Grupo</dt><dd><a href="${rutaGrupo(n.grupo, n.id)}">${esc(n.grupo)}</a></dd>` : ''}
          </dl>
          ${n.tags.length ? `<div class="meta">${etiquetasTags(n.tags)}</div>` : ''}
        </div>
        ${fuentes ? `<div class="fuentes"><strong>${plural(n.fuentes.length, 'Fuente', 'Fuentes')}</strong><div>${fuentes}</div></div>` : ''}
        <a href="${esc(n.giteaUrl)}" target="_blank" rel="noopener noreferrer">Ver en Gitea</a>
      </aside>
    </div>`;
  const articulo = $('article', el);
  articulo.insertAdjacentHTML('beforeend', bloqueAdjuntos(n, articulo));
  mejorarContenido(el);
  if (seccion) {
    const s = document.getElementById(`sec-${seccion}`);
    if (s) {
      s.scrollIntoView({ block: 'start' });
      s.classList.add('resaltada');
    }
  } else {
    window.scrollTo(0, 0);
  }
}

// ---------- Grupo: las notas de una serie, una debajo de la otra ----------

async function vistaGrupo(el, nombre, idNota, seccion) {
  cacheNotas = null;
  const { notas } = await obtenerNotas();
  const lista = notas.filter((n) => n.grupo === nombre && n.estado === 'vigente');
  if (!lista.length) throw new Error(`No hay notas vigentes en el grupo "${nombre}".`);
  lista.sort((a, b) => a.titulo.localeCompare(b.titulo, 'es'));
  const completas = await Promise.all(lista.map((n) => api('GET', `/api/notas/${encodeURIComponent(n.id)}`)));
  const secciones = completas.reduce((t, n) => t + n.secciones.length, 0);

  el.innerHTML = `
    <nav class="migas" aria-label="Ubicación"><a href="#/explorar">Explorar</a><span class="sep">/</span><span>Serie</span></nav>
    <div class="nota">
      <article>
        <div class="chips"><span class="etiqueta serie">Serie · ${plural(completas.length, 'nota', 'notas')}</span></div>
        <h1>${esc(nombre)}</h1>
        <p class="resumen-nota">${completas.length} notas, ${secciones} secciones. Cada nota sigue siendo independiente: abrila para ver su ficha, sus fuentes o compartir su link.</p>
        ${completas.map((n) => `
          <section class="nota-del-grupo" id="nota-${esc(n.id)}" data-nota="${esc(n.id)}">
            <h2 class="titulo-nota"><a href="#/nota/${encodeURIComponent(n.id)}">${esc(sinPrefijo(n.titulo, nombre))}</a>
              ${n.interno ? '<span class="etiqueta interno">interna</span>' : ''}</h2>
            <p class="resumen-nota">${esc(n.resumen)}</p>
            <div class="meta">${esc(n.categoria || 'sin categoría')} · ${esc(n.autor)} · ${esc(n.fecha)} ${etiquetasTags(n.tags)}</div>
            ${n.secciones.map((s) => `
              <section class="seccion" id="sec-${esc(n.id)}-${esc(s.slug)}">
                <h3>${esc(s.titulo)}</h3>
                ${s.html}
              </section>`).join('')}
          </section>`).join('')}
      </article>
      <aside class="indice">
        <div class="tarjeta">
          <h2>Notas de la serie</h2>
          <ol class="indice-serie">${completas.map((n) => `<li>
            <details${n.id === idNota ? ' open' : ''}>
              <summary>${esc(sinPrefijo(n.titulo, nombre))}</summary>
              <ul>
                <li><a href="${rutaGrupo(nombre, n.id)}">Ir al comienzo</a></li>
                ${n.secciones.map((s) => `<li><a href="${rutaGrupo(nombre, n.id)}/${encodeURIComponent(s.slug)}"${n.id === idNota && s.slug === seccion ? ' aria-current="true"' : ''}>${esc(s.titulo)}</a></li>`).join('')}
              </ul>
            </details></li>`).join('')}</ol>
          <button type="button" class="boton-texto" id="abrir-todas">Desplegar todas</button>
        </div>
        ${lateralSeries(notas, nombre)}
      </aside>
    </div>`;
  for (const n of completas) {
    const sec = $(`[data-nota="${CSS.escape(n.id)}"]`, el);
    sec.insertAdjacentHTML('beforeend', bloqueAdjuntos(n, sec));
  }
  mejorarContenido(el);
  $('#abrir-todas').addEventListener('click', (ev) => {
    const abrir = $$('.indice-serie details', el).some((d) => !d.open);
    $$('.indice-serie details', el).forEach((d) => { d.open = abrir; });
    ev.target.textContent = abrir ? 'Plegar todas' : 'Desplegar todas';
  });
  const destino = (idNota && seccion && document.getElementById(`sec-${idNota}-${seccion}`))
    || (idNota && document.getElementById(`nota-${idNota}`));
  if (destino) {
    destino.scrollIntoView({ block: 'start' });
    destino.classList.add('resaltada');
  } else {
    window.scrollTo(0, 0);
  }
}

// ---------- Mi acceso (token propio del MCP) ----------

// La guía es una nota de saber: se abre como ruta de esta misma web, entre por el host que entre
// (el nombre público o la dirección interna), sin pestaña nueva ni otro login.
function linkGuia(texto = 'guía de conexión') {
  let u;
  try { u = new URL(info.guiaUrl, location.href); } catch { return esc(texto); }
  if (u.pathname === '/' && u.hash.startsWith('#/')) return `<a href="${esc(u.hash)}">${esc(texto)}</a>`;
  return `<a href="${esc(u.href)}" target="_blank" rel="noopener noreferrer">${esc(texto)}</a>`;
}

async function vistaAcceso(el) {
  const { usuario: u } = await api('GET', '/api/yo');
  yo = u;
  el.innerHTML = `<div class="acceso">
    <h1>Mi acceso</h1>
    <p class="sutil">Tu token conecta Claude Code, Claude Desktop o Cursor con saber. Las notas que guardes quedan a nombre de <strong>${esc(u.nombre)}</strong>.</p>
    <div class="tarjeta">
      <dl class="ficha">
        <dt>Usuario</dt><dd><code>${esc(u.id)}</code></dd>
        <dt>Permisos</dt><dd>${u.permisos.map((p) => `<span class="etiqueta">${esc(p)}</span>`).join(' ')}</dd>
        <dt>Token del MCP</dt><dd>${u.tieneToken ? `generado el ${esc(fechaHora(u.tokenCreado))}` : '<strong>todavía no generaste uno</strong>'}</dd>
        <dt>Dirección del MCP</dt><dd><code>${esc(info.mcpUrl)}</code></dd>
      </dl>
      <div class="botones">
        ${u.tieneToken ? '<button type="button" class="secundario" id="revocar-propio">Revocar mi token</button>' : ''}
        <button type="button" id="generar-propio">${u.tieneToken ? 'Generar uno nuevo' : 'Generar mi token'}</button>
      </div>
    </div>
    ${info.guiaUrl ? `<p class="meta">Cómo conectarlo en cada programa: ${linkGuia()}.</p>` : ''}</div>`;

  $('#generar-propio').addEventListener('click', () => {
    if (!u.tieneToken) return generarPropio();
    abrirDialogo(`
      <form class="form-dialogo">
        <h2>Generar un token nuevo</h2>
        <p>El token actual deja de funcionar en el momento: vas a tener que reemplazarlo en todos tus programas.</p>
        <p class="alerta error" hidden></p>
        <div class="botones"><button type="button" class="secundario" data-cerrar>Cancelar</button><button type="submit">Generar</button></div>
      </form>`, generarPropio);
  });
  $('#revocar-propio')?.addEventListener('click', () => abrirDialogo(`
    <form class="form-dialogo">
      <h2>Revocar mi token</h2>
      <p>Tus programas dejan de poder usar saber hasta que generes otro.</p>
      <p class="alerta error" hidden></p>
      <div class="botones"><button type="button" class="secundario" data-cerrar>Cancelar</button><button type="submit" class="peligro">Revocar</button></div>
    </form>`, async () => {
    await api('DELETE', '/api/yo/token');
    $('#dialogo').close();
    avisar('Token revocado.');
    rutear();
  }));
}

async function generarPropio() {
  const r = await api('POST', '/api/yo/token');
  mostrarToken(r.token);
}

// Muestra el token una sola vez, con el comando para Claude Code listo para copiar.
function mostrarToken(token) {
  const comando = `claude mcp add --transport http --scope user saber ${info.mcpUrl} --header "Authorization: Bearer ${token}"`;
  abrirDialogo(`
    <div class="form-dialogo">
      <h2>Tu token</h2>
      <div class="alerta">Copialo ahora: <strong>no se vuelve a mostrar</strong>. No lo compartas.</div>
      ${bloqueSecreto('s-token', 'Token', token)}
      ${bloqueSecreto('s-cmd', 'Comando para Claude Code (PowerShell)', comando, 3)}
      <p class="meta">Si ya tenías <code>saber</code> configurado, primero corré <code>claude mcp remove saber --scope user</code>.
        ${info.guiaUrl ? `Para Claude Desktop y Cursor: ${linkGuia()}.` : ''}</p>
      <div class="botones"><button type="button" data-cerrar>Ya lo copié</button></div>
    </div>`);
  activarCopiar();
  $('#dialogo').addEventListener('close', rutear, { once: true });
}

function bloqueSecreto(id, rotulo, valor, filas = 1) {
  return `
    <div class="campo"><label for="${id}">${rotulo}</label>
      <div class="secreto"><textarea id="${id}" rows="${filas}" readonly>${esc(valor)}</textarea>
      <button type="button" class="secundario" data-copiar="${id}">Copiar</button></div></div>`;
}

function activarCopiar() {
  $$('[data-copiar]').forEach((b) => b.addEventListener('click', () => copiar($(`#${b.dataset.copiar}`))));
}

// ---------- Administración ----------

async function vistaAdmin(el) {
  const [estado, { usuarios }] = await Promise.all([api('GET', '/api/admin/estado'), api('GET', '/api/admin/usuarios')]);
  const colab = estado.colaboradores ? new Set(estado.colaboradores) : null;
  const i = estado.indice;
  const alertas = [];
  if (!estado.ldap.configurado) alertas.push('El login por LDAP no está configurado: solo puede entrar el administrador local.');
  else if (!estado.ldap.verificaTls) alertas.push('El certificado del Active Directory <strong>no se está verificando</strong> (los certificados LDAPS de los DCs están vencidos). Las contraseñas viajan cifradas, pero sin comprobar que el servidor sea el real. Cuando se renueven, poné <code>LDAP_VERIFICAR_TLS=true</code>.');
  if (!estado.adminLocal.configurado) alertas.push(`El administrador local <code>${esc(estado.adminLocal.usuario)}</code> no tiene contraseña. Definila en el servidor con <code>docker compose run --rm mcp node src/clave-admin.js</code>.`);
  if (!estado.giteaAdmin) alertas.push('Falta <code>GITEA_ADMIN_TOKEN</code> en el <code>.env</code>: podés dar y quitar acceso a saber, pero no crear cuentas ni manejar colaboradores en Gitea.');

  el.innerHTML = `
    <h1>Administración</h1>
    <div class="cuadros">
      <div class="tarjeta cuadro"><div class="valor">${i.notas}</div><div class="rotulo">notas indexadas</div></div>
      <div class="tarjeta cuadro"><div class="valor">${i.secciones}</div><div class="rotulo">secciones</div></div>
      <div class="tarjeta cuadro"><div class="valor">${usuarios.length}</div><div class="rotulo">usuarios con acceso</div></div>
      <div class="tarjeta cuadro"><div class="valor">${estado.meilisearch && !i.error ? 'OK' : 'Error'}</div><div class="rotulo">búsqueda · ${esc(fechaHora(i.fecha))}</div></div>
    </div>
    <div class="meta">Repo <a href="${esc(estado.giteaPublico)}/${esc(estado.repo)}" target="_blank" rel="noopener noreferrer">${esc(estado.repo)}</a> · commit <code>${esc((i.commit || '').slice(0, 8) || '—')}</code>
      · LDAP ${estado.ldap.configurado ? esc(estado.ldap.dominio) : 'sin configurar'}
      <button type="button" class="boton-texto" id="reindexar">Reindexar ahora</button></div>
    ${i.error ? `<div class="alerta error">Última indexación con error: ${esc(i.error)}</div>` : ''}
    ${alertas.map((a) => `<div class="alerta">${a}</div>`).join('')}

    <div class="titulo-seccion">
      <h2>Usuarios con acceso</h2>
      <button type="button" id="nuevo-usuario">Dar acceso</button>
    </div>
    <p class="meta">Entran con su usuario y contraseña del dominio, y desde "Mi acceso" generan su propio token del MCP.</p>
    ${usuarios.length ? `
    <div class="tabla-contenedor"><table class="datos">
      <thead><tr><th>Usuario</th><th>Permisos</th><th>Gitea</th><th>Token del MCP</th><th>Último ingreso</th><th></th></tr></thead>
      <tbody>
        ${usuarios.map((u) => `
          <tr data-id="${esc(u.id)}">
            <td><strong>${esc(u.nombre)}</strong><div class="meta"><code title="Usuario del dominio (LDAP)">${esc(u.id)}</code>${u.email ? ` · ${esc(u.email)}` : ''}${u.id === yo.id ? ' · vos' : ''}</div></td>
            <td>${u.permisos.map((p) => `<span class="etiqueta${p === 'admin' ? ' vigente' : ''}">${esc(p)}</span>`).join(' ')}${u.nube ? ' <span class="etiqueta">nube</span>' : ''}</td>
            <td>${u.gitea ? `${esc(u.gitea)}<div class="meta">${colab ? (colab.has(u.gitea) ? 'colaborador de kb' : 'no es colaborador') : ''}</div>` : '<span class="sutil">sin vincular</span>'}</td>
            <td>${u.tieneToken ? esc(fechaHora(u.tokenCreado)) : '<span class="sutil">sin token</span>'}</td>
            <td>${u.ultimoIngreso ? esc(fechaHora(u.ultimoIngreso)) : '<span class="sutil">nunca</span>'}</td>
            <td class="acciones">
              <button type="button" class="boton-texto" data-accion="editar">Editar</button>
              ${u.tieneToken ? '<button type="button" class="boton-texto" data-accion="revocar">Revocar token</button>' : ''}
              ${u.id === yo.id ? '' : '<button type="button" class="boton-texto" data-accion="quitar">Quitar</button>'}
            </td>
          </tr>`).join('')}
      </tbody>
    </table></div>` : '<div class="vacio">Nadie tiene acceso todavía. Usá "Dar acceso".</div>'}`;

  $('#reindexar').addEventListener('click', async () => {
    await api('POST', '/api/admin/reindexar');
    avisar('Reindexación pedida. Las notas nuevas tardan alrededor de un minuto.');
  });
  $('#nuevo-usuario').addEventListener('click', () => dialogoNuevo(estado));
  $$('tr[data-id] button').forEach((b) => b.addEventListener('click', () => {
    const u = usuarios.find((x) => x.id === b.closest('tr').dataset.id);
    if (b.dataset.accion === 'editar') dialogoEditar(u, estado);
    if (b.dataset.accion === 'revocar') dialogoRevocar(u);
    if (b.dataset.accion === 'quitar') dialogoQuitar(u, estado);
  }));
}

function abrirDialogo(html, alEnviar) {
  const d = $('#dialogo');
  $('#dialogo-cuerpo').innerHTML = html;
  const form = $('form', d);
  $$('[data-cerrar]', d).forEach((b) => b.addEventListener('click', () => d.close()));
  if (form && alEnviar) {
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const err = $('.alerta.error', form);
      const boton = $('button[type=submit]', form);
      if (err) err.hidden = true;
      boton.disabled = true;
      try {
        await alEnviar(form);
      } catch (e) {
        if (err) { err.textContent = e.message; err.hidden = false; }
      } finally {
        boton.disabled = false;
      }
    });
  }
  if (!d.open) d.showModal();
  $('input:not([type=checkbox]):not([readonly]), textarea:not([readonly])', d)?.focus();
}

const casillasPermisos = (actuales = ['lectura', 'escritura']) => ['lectura', 'escritura', 'admin']
  .map((p) => `<label class="casilla"><input type="checkbox" name="permisos" value="${p}"${actuales.includes(p) ? ' checked' : ''}> ${p}</label>`).join('');

const permisosDe = (form) => $$('input[name=permisos]:checked', form).map((c) => c.value);

function dialogoNuevo(estado) {
  abrirDialogo(`
    <form class="form-dialogo">
      <h2>Dar acceso</h2>
      <div class="campo"><label for="n-id">Usuario del dominio</label>
        <div class="fila">
          <input id="n-id" name="usuario" required placeholder="jperez" autocomplete="off">
          ${estado.ldap.puedeBuscar ? '<button type="button" class="secundario" id="buscar-ad">Buscar en el AD</button>' : ''}
        </div>
        <small>El mismo con el que entra a Windows (sin el dominio).</small></div>
      <div class="fila">
        <div class="campo"><label for="n-nombre">Nombre</label><input id="n-nombre" name="nombre" required placeholder="Como figura como autor"></div>
        <div class="campo"><label for="n-email">Email</label><input id="n-email" name="email" type="email"></div>
      </div>
      <small class="sutil">Si los dejás como el usuario o vacíos, se completan con los datos del AD en su primer ingreso.</small>
      <div class="campo"><label>Permisos en saber</label><div class="fila">${casillasPermisos()}</div></div>
      <label class="casilla"><input type="checkbox" name="nube"> Cliente en la nube (no ve notas internas)</label>
      <fieldset${estado.giteaAdmin ? '' : ' disabled'}>
        <legend>Gitea</legend>
        <label class="casilla"><input type="checkbox" name="giteaVincular"${estado.giteaAdmin ? ' checked' : ''}> Crear o vincular su cuenta y agregarla como colaboradora de <code>${esc(estado.repo)}</code></label>
        <div class="fila">
          <div class="campo"><label for="n-gu">Usuario de Gitea</label><input id="n-gu" name="giteaUsuario" placeholder="Igual al del dominio"></div>
          <div class="campo"><label for="n-gp">Permiso en el repo</label>
            <select id="n-gp" name="giteaPermiso"><option value="write">Escritura</option><option value="read">Lectura</option></select></div>
        </div>
        <small class="sutil">Si la cuenta ya existe se usa esa; si no, se crea con una contraseña inicial que hay que cambiar al entrar.</small>
      </fieldset>
      <p class="alerta error" hidden></p>
      <div class="botones"><button type="button" class="secundario" data-cerrar>Cancelar</button><button type="submit">Dar acceso</button></div>
    </form>`, async (f) => {
    const r = await api('POST', '/api/admin/usuarios', {
      id: f.usuario.value.trim(),
      nombre: f.nombre.value.trim(),
      email: f.email.value.trim(),
      permisos: permisosDe(f),
      nube: f.nube.checked,
      giteaVincular: estado.giteaAdmin && f.giteaVincular.checked,
      giteaUsuario: f.giteaUsuario.value.trim(),
      giteaPermiso: f.giteaPermiso.value,
    });
    mostrarAlta(r);
  });

  const f = $('#dialogo form');
  f.usuario.addEventListener('input', () => { if (!f.nombre.dataset.tocado) f.nombre.value = f.usuario.value.trim(); });
  f.nombre.addEventListener('input', () => { f.nombre.dataset.tocado = '1'; });
  $('#buscar-ad')?.addEventListener('click', async () => {
    const err = $('.alerta.error', f);
    err.hidden = true;
    try {
      const d = await api('GET', `/api/admin/directorio/${encodeURIComponent(f.usuario.value.trim())}`);
      f.usuario.value = d.usuario;
      if (d.nombre) { f.nombre.value = d.nombre; f.nombre.dataset.tocado = '1'; }
      if (d.email) f.email.value = d.email;
      if (d.deshabilitada) { err.textContent = 'Atención: la cuenta está deshabilitada en el AD.'; err.hidden = false; }
    } catch (e) {
      err.textContent = e.message;
      err.hidden = false;
    }
  });
}

function mostrarAlta(r) {
  abrirDialogo(`
    <div class="form-dialogo">
      <h2>Acceso dado a ${esc(r.usuario.nombre)}</h2>
      ${r.avisos.map((a) => `<p>${esc(a)}</p>`).join('')}
      ${r.giteaPassword ? `
        <div class="alerta">Contraseña inicial de Gitea: copiala ahora, <strong>no se vuelve a mostrar</strong>.</div>
        ${bloqueSecreto('s-pass', `Contraseña inicial de Gitea (usuario ${esc(r.usuario.gitea)})`, r.giteaPassword)}` : ''}
      ${info.guiaUrl ? `<p class="meta">Pasale la ${linkGuia()}.</p>` : ''}
      <div class="botones"><button type="button" data-cerrar>Listo</button></div>
    </div>`);
  activarCopiar();
  $('#dialogo').addEventListener('close', rutear, { once: true });
}

function dialogoEditar(u, estado) {
  const colaboradores = estado.colaboradores || [];
  abrirDialogo(`
    <form class="form-dialogo">
      <h2>Editar ${esc(u.nombre)}</h2>
      <div class="campo"><label for="e-usuario">Usuario del dominio (LDAP)</label><input id="e-usuario" name="usuario" required autocomplete="off" spellcheck="false" value="${esc(u.id)}"><small>Con este usuario entra a la web: tiene que ser su usuario de Windows. Si lo cambiás, su token sigue andando.</small></div>
      <div class="campo"><label for="e-nombre">Nombre</label><input id="e-nombre" name="nombre" required value="${esc(u.nombre)}"><small>Es el autor que figura en las notas nuevas.</small></div>
      <div class="campo"><label for="e-email">Email</label><input id="e-email" name="email" type="email" value="${esc(u.email)}"><small>Si coincide con el de Gitea, los commits quedan vinculados a su cuenta.</small></div>
      <div class="campo"><label>Permisos</label><div class="fila">${casillasPermisos(u.permisos)}</div></div>
      <label class="casilla"><input type="checkbox" name="nube"${u.nube ? ' checked' : ''}> Cliente en la nube (no ve notas internas)</label>
      <div class="campo"><label for="e-gitea">Usuario de Gitea vinculado</label>
        <input id="e-gitea" name="gitea" list="colaboradores" value="${esc(u.gitea || '')}" placeholder="Sin vincular">
        <datalist id="colaboradores">${colaboradores.map((c) => `<option value="${esc(c)}">`).join('')}</datalist>
        <small>Solo vincula: no crea la cuenta ni cambia colaboradores.</small></div>
      <p class="alerta error" hidden></p>
      <div class="botones"><button type="button" class="secundario" data-cerrar>Cancelar</button><button type="submit">Guardar</button></div>
    </form>`, async (f) => {
    await api('PATCH', `/api/admin/usuarios/${encodeURIComponent(u.id)}`, {
      id: f.usuario.value.trim(),
      nombre: f.nombre.value.trim(),
      email: f.email.value.trim(),
      permisos: permisosDe(f),
      nube: f.nube.checked,
      gitea: f.gitea.value.trim() || null,
    });
    $('#dialogo').close();
    avisar('Usuario actualizado.');
    if (u.id === yo.id) await iniciarSesion(); else rutear();
  });
}

function dialogoRevocar(u) {
  abrirDialogo(`
    <form class="form-dialogo">
      <h2>Revocar el token de ${esc(u.nombre)}</h2>
      <p>Sus programas dejan de poder usar saber en el momento. Sigue pudiendo entrar a la web y generar uno nuevo; para sacarle el acceso del todo, usá "Quitar".</p>
      <p class="alerta error" hidden></p>
      <div class="botones"><button type="button" class="secundario" data-cerrar>Cancelar</button><button type="submit" class="peligro">Revocar token</button></div>
    </form>`, async () => {
    await api('DELETE', `/api/admin/usuarios/${encodeURIComponent(u.id)}/token`);
    $('#dialogo').close();
    avisar(`Token de ${u.id} revocado.`);
    rutear();
  });
}

function dialogoQuitar(u, estado) {
  const gitea = u.gitea && estado.giteaAdmin;
  abrirDialogo(`
    <form class="form-dialogo">
      <h2>Quitar a ${esc(u.nombre)}</h2>
      <p>Deja de poder entrar a la web y su token deja de funcionar en el momento. Sus notas quedan en la base.</p>
      ${u.gitea ? `
        <fieldset${gitea ? '' : ' disabled'}>
          <legend>Gitea: ${esc(u.gitea)}</legend>
          <label class="casilla"><input type="checkbox" name="colaborador" checked> Quitarlo como colaborador de <code>${esc(estado.repo)}</code></label>
          <label class="casilla"><input type="checkbox" name="bloquear" checked> Bloquear su ingreso a Gitea (la cuenta y sus commits quedan)</label>
          ${gitea ? '' : '<small class="sutil">Falta GITEA_ADMIN_TOKEN: no se puede tocar Gitea desde acá.</small>'}
        </fieldset>` : '<p class="sutil">No tiene cuenta de Gitea vinculada.</p>'}
      <p class="alerta error" hidden></p>
      <div class="botones"><button type="button" class="secundario" data-cerrar>Cancelar</button><button type="submit" class="peligro">Quitar</button></div>
    </form>`, async (f) => {
    const p = new URLSearchParams();
    if (gitea && f.colaborador.checked) p.set('colaborador', '1');
    if (gitea && f.bloquear.checked) p.set('bloquear', '1');
    const r = await api('DELETE', `/api/admin/usuarios/${encodeURIComponent(u.id)}?${p}`);
    abrirDialogo(`
      <div class="form-dialogo">
        <h2>Acceso quitado</h2>
        ${r.avisos.map((a) => `<p>${esc(a)}</p>`).join('')}
        ${r.errores.map((a) => `<p class="alerta error">${esc(a)}</p>`).join('')}
        <div class="botones"><button type="button" data-cerrar>Listo</button></div>
      </div>`);
    $('#dialogo').addEventListener('close', rutear, { once: true });
  });
}

// El portapapeles moderno exige HTTPS; en la red interna (HTTP) se usa el método viejo.
async function copiar(textarea) {
  textarea.select();
  try {
    if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(textarea.value);
    else document.execCommand('copy');
    avisar('Copiado.');
  } catch {
    avisar('No se pudo copiar: seleccionalo y copialo a mano.');
  }
}

// ---------- Inicio ----------

document.addEventListener('DOMContentLoaded', () => {
  $('#form-login').addEventListener('submit', entrar);
  $('#salir').addEventListener('click', salir);
  window.addEventListener('hashchange', rutear);
  iniciarSesion().catch(() => mostrarLogin());
});
