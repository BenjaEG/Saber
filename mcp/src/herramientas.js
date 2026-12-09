// Las herramientas que ven las IAs: buscar, leer, adjunto, grupos, proponer, adjuntar y conflicto.
import { z } from 'zod';
import { ID_RE, validarNota, serializarNota, detectarSensibles, grupoDe } from './notas.js';
import { Indexador, SLUG_ADJUNTOS } from './indexador.js';
import { correoDe } from './correo.js';
import { TIPOS, MAX_BYTES, MAX_TEXTO_DIRECTO, TICKET_MS, normalizarNombre, extension, validarAdjunto } from './adjuntos.js';

const kb = (n) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

// Los adjuntos no son para que la IA los lea: sabe que existen y le pasa el link al usuario.
const ADJ_PARA_USUARIO = 'son para el usuario, no para leer: si los necesita, pedí el link con adjunto y pasáselo';
export function listarAdjuntos(n) {
  if (!n.adjuntos?.length) return '';
  return `Adjuntos (${ADJ_PARA_USUARIO}):\n${n.adjuntos
    .map((a) => `- ${a.archivo} (${a.tipo}, ${kb(a.tamano)}): ${a.descripcion || 'sin descripción'}`).join('\n')}`;
}

// Una línea corta para buscar y para leer por sección: que la IA siempre sepa que hay adjuntos.
export function lineaAdjuntos(n) {
  const lista = n?.adjuntos || [];
  if (!lista.length) return '';
  const corta = (d) => (d && d.length > 70 ? `${d.slice(0, 67).trimEnd()}…` : d);
  return `📎 ${lista.length === 1 ? '1 adjunto' : `${lista.length} adjuntos`}: `
    + lista.map((a) => `${a.archivo}${a.descripcion ? ` (${corta(a.descripcion)})` : ''}`).join('; ')
    + `. Los adjuntos ${ADJ_PARA_USUARIO}.`;
}

const ok = (texto) => ({ content: [{ type: 'text', text: texto }] });
const error = (texto) => ({ content: [{ type: 'text', text: texto }], isError: true });
const comillas = (s) => JSON.stringify(String(s));

// Grupos (series) con al menos dos notas vigentes que el usuario puede ver: nombre -> [notas].
// Un "grupo" de una sola nota no se muestra: es solo un prefijo de título.
export function gruposVigentes(notas, usuario = {}) {
  const por = new Map();
  for (const n of notas.values()) {
    if (!n.grupo || n.reemplazadaPor || n.estado !== 'vigente' || (usuario.nube && n.interno)) continue;
    if (!por.has(n.grupo)) por.set(n.grupo, []);
    por.get(n.grupo).push(n);
  }
  for (const [g, lista] of por) if (lista.length < 2) por.delete(g);
  return por;
}

// Agrupa las secciones por nota, en el orden de su mejor resultado: el resumen va una sola vez.
//   id: resumen (estado, fecha, autor) · grupo X
//     [id#seccion] Título de la sección
export function formatearResultados(hits) {
  const grupos = new Map();
  for (const h of hits) {
    const id = h.nota ?? String(h.ref).split('#')[0];
    if (!grupos.has(id)) grupos.set(id, []);
    grupos.get(id).push(h);
  }
  return [...grupos].map(([id, secciones]) => {
    const p = secciones[0];
    return [
      `${id}: ${p.resumen} (${p.estado}, ${p.fecha}, ${p.autor})${p.grupo ? ` · grupo ${p.grupo}` : ''}`,
      ...(p.adjuntos ? [`  ${p.adjuntos}`] : []),
      ...secciones.map((s) => `  [${s.ref}] ${s.seccion ?? ''}`.trimEnd()),
    ].join('\n');
  }).join('\n');
}

export const INSTRUCCIONES = [
  'Base de conocimiento técnica compartida del equipo de sistemas.',
  'Antes de investigar un tema técnico, usá buscar. Con leer traé solo la sección que necesitás.',
  'Al terminar una investigación, guardá lo aprendido con proponer: primero sin confirmar, revisá las notas parecidas y después confirmá.',
  'Si lo nuevo contradice una nota existente, no la reemplaces: usá conflicto.',
  'Si el usuario quiere guardar un archivo (HTML con mapas, imagen, PDF, CSV), usá adjuntar: siempre primero sin confirmar, mostrale el resumen y esperá su OK.',
  'Si tenés terminal, subí el archivo desde el disco con la URL de un solo uso que te da adjuntar; si no, pedile que lo suba desde la web.',
  'Lo importante va siempre en el texto de la nota: el adjunto ilustra. Para diagramas, preferí bloques mermaid.',
  'Los adjuntos no son para que los leas: buscar y leer te avisan cuáles hay (📎); si el usuario los necesita o los pide, llamá a adjunto y pasale el link.',
  'Las notas de una misma serie están agrupadas (todas las notas de un mismo sistema, proyecto o documento): buscar y leer muestran el grupo, y grupos lista las notas de cada serie; si una nota es parte de una serie, mirá las otras antes de concluir.',
  'Regla para agrupar al proponer: si la nota es del mismo proyecto, sistema o documento que un grupo existente, poné grupo con su nombre exacto (mirá grupos);',
  'creá un grupo nuevo solo si ya hay o va a haber al menos dos notas de esa serie y ningún grupo existente sirve;',
  'no agrupes solo por tecnología o tema amplio (Windows, redes, Python): dos notas que solo comparten tecnología no son una serie;',
  'una nota que reemplaza a otra va en el mismo grupo que ella. Si ves notas existentes que deberían estar juntas y no lo están, avisale al usuario: se agrupan en grupos.json del repo kb.',
  'Nunca guardes contraseñas, tokens ni datos personales.',
].join(' ');

export function registrarHerramientas(server, { usuario, indexador, meili, gitea, adjuntos, webPublica = '', log }) {
  const puede = (p) => usuario.permisos.includes(p);

  const notaVisible = (id) => {
    const n = indexador.notas.get(id);
    if (!n || (usuario.nube && n.interno)) return null;
    return n;
  };

  const filtroBase = () => ['estado = "vigente"', ...(usuario.nube ? ['interno = false'] : [])];

  // Los hits de Meilisearch no traen el grupo (vive en el índice en memoria): se agrega acá.
  const series = () => gruposVigentes(indexador.notas, usuario);
  // También agrega la línea de adjuntos de la nota (📎), para que la IA sepa que existen.
  const conGrupo = (hits) => {
    const s = series();
    return hits.map((h) => {
      const n = indexador.notas.get(h.nota ?? String(h.ref).split('#')[0]);
      const g = n?.grupo;
      const adj = lineaAdjuntos(n);
      return { ...h, ...(g && s.has(g) && { grupo: g }), ...(adj && { adjuntos: adj }) };
    });
  };
  const lineaGrupo = (n) => {
    const lista = n.grupo && series().get(n.grupo);
    if (!lista) return '';
    const otras = lista.filter((x) => x.id !== n.id).map((x) => x.id);
    return `Grupo: ${n.grupo} (${lista.length} notas). Otras de la serie: ${otras.join(', ')}. Para verlas con su resumen: grupos con nombre "${n.grupo}".`;
  };

  if (puede('lectura')) {
    server.registerTool('buscar', {
      title: 'Buscar en saber',
      description: 'Busca en las notas vigentes (por palabras y por significado). Devuelve cada nota con su resumen y debajo las secciones encontradas como [ref] título. Para el detalle, usá leer con el ref.',
      inputSchema: {
        q: z.string().trim().min(1).max(300).describe('Palabras clave o pregunta'),
        tags: z.array(z.string()).max(10).optional().describe('Solo notas con alguno de estos tags'),
        limite: z.number().int().min(1).max(20).default(5),
      },
      annotations: { readOnlyHint: true },
    }, async ({ q, tags, limite }) => {
      const filtro = filtroBase();
      if (tags?.length) filtro.push(`tags IN [${tags.map((t) => comillas(t.toLowerCase())).join(', ')}]`);
      try {
        const hits = await meili.buscar({ q, filtro: filtro.join(' AND '), limite });
        return ok(hits.length ? formatearResultados(conGrupo(hits)) : 'Sin resultados en saber.');
      } catch (e) {
        log(`buscar: ${e.message}`);
        return error(`No se pudo buscar: ${e.message}`);
      }
    });

    server.registerTool('leer', {
      title: 'Leer nota de saber',
      description: 'Lee una nota. Con "id#seccion" devuelve solo esa sección (preferible); con "id", la nota entera.',
      inputSchema: {
        ref: z.string().trim().min(1).max(200).describe('Ej.: pbs-retencion#politica-actual o pbs-retencion'),
      },
      annotations: { readOnlyHint: true },
    }, async ({ ref }) => {
      const [id, sec] = ref.replace(/^\[|\]$/g, '').split('#');
      const n = notaVisible(id);
      if (!n) return error(`No existe la nota "${id}".`);

      const avisos = [];
      if (n.reemplazadaPor) avisos.push(`Atención: reemplazada por "${n.reemplazadaPor}".`);
      else if (n.estado !== 'vigente') avisos.push(`Atención: estado ${n.estado}.`);
      const grupo = lineaGrupo(n);
      if (grupo) avisos.push(grupo);
      if (sec && sec !== SLUG_ADJUNTOS && n.adjuntos?.length) avisos.push(lineaAdjuntos(n));
      const aviso = avisos.length ? `${avisos.join('\n')}\n\n` : '';

      const lista = listarAdjuntos(n);
      if (!sec) return ok(aviso + n.crudo + (lista ? `\n\n---\n${lista}` : ''));
      if (sec === SLUG_ADJUNTOS) return ok(lista || `La nota "${id}" no tiene adjuntos.`);

      const s = n.secciones.find((x) => x.slug === sec);
      if (!s) return error(`La nota "${id}" no tiene la sección "${sec}". Secciones: ${n.secciones.map((x) => x.slug).join(', ')}`);
      const meta = `${Indexador.estadoEfectivo(n)}, ${n.fecha}, ${n.autor}, confianza ${n.confianza || '?'}`;
      const fuentes = n.fuentes.length ? `\nFuentes: ${n.fuentes.join(', ')}` : '';
      return ok(`${aviso}# ${n.titulo} › ${s.titulo}\n(${meta})${fuentes}\n\n${s.contenido}`);
    });

    server.registerTool('adjunto', {
      title: 'Link a un adjunto de saber',
      description: 'Da el link para que el USUARIO abra o descargue un adjunto de una nota (mapa HTML, imagen, PDF, CSV, DOCX). '
        + 'No devuelve el contenido: los adjuntos no son para que la IA los lea, lo importante está en el texto de la nota. '
        + 'Usalo cuando el usuario pide el archivo o cuando le sirve verlo, y pasale el link tal cual. '
        + 'Con guardar_en_disco=true (solo si el usuario pidió guardarlo en su PC y tenés terminal) también da una URL de un solo uso para bajarlo con curl.',
      inputSchema: {
        nota: z.string().trim().min(1).max(100).describe('id de la nota'),
        archivo: z.string().trim().min(1).max(100).describe('Nombre del adjunto, como lo listan buscar o leer'),
        guardar_en_disco: z.boolean().default(false).describe('true solo si el usuario pidió guardarlo en su disco y tenés terminal'),
      },
      annotations: { readOnlyHint: true },
    }, async ({ nota, archivo, guardar_en_disco: alDisco }) => {
      const n = notaVisible(nota);
      if (!n) return error(`No existe la nota "${nota}".`);
      const a = n.adjuntos.find((x) => x.archivo === archivo);
      if (!a) return error(`La nota "${nota}" no tiene el adjunto "${archivo}". ${listarAdjuntos(n) || 'No tiene adjuntos.'}`);
      const cabecera = `${a.archivo} (${a.tipo}, ${kb(a.tamano)}), de la nota ${nota}: ${a.descripcion || 'sin descripción'}`;
      const accion = TIPOS[a.tipo]?.descarga ? 'lo descarga' : 'lo abre';
      const link = webPublica
        ? `${webPublica}/#/adjunto/${encodeURIComponent(nota)}/${encodeURIComponent(archivo)}`
        : null;
      const partes = [cabecera, ''];
      partes.push(link
        ? `Link para el usuario (en el navegador ${accion}; si no entró a saber, le pide su usuario de Windows; no vence y se puede compartir con quien tenga acceso):\n${link}`
        : 'Se ve en la web de saber, en la nota, sección Adjuntos.');
      if (alDisco) {
        if (!adjuntos || !webPublica) partes.push('', 'No hay descarga directa configurada: que lo baje desde el link.');
        else {
          const url = `${webPublica}/bajar/${adjuntos.ticketDescarga({ usuario, nota, archivo })}`;
          log(`adjunto: URL de descarga para ${usuario.nombre}: ${nota}/${archivo}`);
          partes.push('', `Para guardarlo en el disco: URL de un solo uso, vence en ${TICKET_MS / 60_000} minutos y no lleva token. Bajalo directo al archivo, sin mostrar el contenido:`,
            `- PowerShell o cmd (con curl.exe, no curl): curl.exe -fsSo "${archivo}" ${url}`,
            `- bash: curl -fsSo "${archivo}" ${url}`,
            'Si vence o falla, pedí otra con adjunto.');
        }
      }
      partes.push('', 'No leas ni muestres el contenido del archivo: pasale el link al usuario.');
      return ok(partes.join('\n'));
    });

    server.registerTool('grupos', {
      title: 'Series de notas en saber',
      description: 'Sin nombre: lista los grupos (series de notas de un mismo proyecto, sistema o documento) con cuántas notas tiene cada uno. '
        + 'Con nombre: lista las notas vigentes de ese grupo con su resumen, para recorrer la serie. Usalo antes de proponer, para elegir el grupo.',
      inputSchema: {
        nombre: z.string().trim().max(80).optional().describe('Nombre exacto del grupo, como lo muestran buscar, leer o esta misma herramienta'),
      },
      annotations: { readOnlyHint: true },
    }, async ({ nombre }) => {
      const s = series();
      if (!nombre) {
        if (!s.size) return ok('Todavía no hay grupos.');
        return ok([...s].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0], 'es'))
          .map(([g, lista]) => {
            const tags = [...new Set(lista.flatMap((n) => n.tags))].slice(0, 6).join(', ');
            return `- ${g} (${lista.length} notas; tags: ${tags})`;
          }).join('\n'));
      }
      const g = [...s.keys()].find((k) => k.toLowerCase() === nombre.toLowerCase());
      if (!g) return error(`No hay un grupo "${nombre}". Grupos: ${[...s.keys()].join(', ') || 'ninguno'}.`);
      const lista = [...s.get(g)].sort((a, b) => a.titulo.localeCompare(b.titulo, 'es'));
      return ok(`Grupo ${g}: ${lista.length} notas vigentes.\n`
        + lista.map((n) => `${n.id}: ${n.resumen} (${n.fecha}, ${n.autor}; ${n.secciones.length} secciones)`).join('\n'));
    });
  }

  if (puede('escritura')) {
    const cats = indexador.categorias.length ? indexador.categorias.join(', ') : 'las carpetas de notas/';

    server.registerTool('proponer', {
      title: 'Proponer nota a saber',
      description: 'Propone una nota nueva. Primero llamala con confirmado=false: valida el formato y devuelve las 3 notas más parecidas. '
        + 'Si no repite ni contradice nada, repetí la llamada con confirmado=true para guardarla. '
        + 'Formato: frontmatter con titulo, resumen (una línea con el dato concreto), fecha AAAA-MM-DD, fuentes, confianza (alta|media|baja), '
        + 'estado: vigente, reemplaza (id o vacío), interno (true|false), tags; y secciones "## " que se entiendan solas. El autor lo pone el servidor. '
        + 'Opcional: grupo, para que la web muestre juntas las notas de una misma serie (sin grupo, se agrupan por el prefijo del título antes de " — "). '
        + 'Para mostrar un adjunto: ![descripción](../../adjuntos/<id>/<archivo>) para imágenes y [descripción](../../adjuntos/<id>/<archivo>) para HTML o PDF; '
        + 'el archivo se sube con adjuntar después de guardar la nota. Para diagramas, preferí bloques ```mermaid.',
      inputSchema: {
        id: z.string().trim().describe('Nombre del archivo sin .md: minúsculas, guiones, sin tildes. Ej.: pbs-retencion'),
        categoria: z.string().trim().describe(`Carpeta dentro de notas/: ${cats}`),
        markdown: z.string().min(1).max(60_000).describe('La nota completa, con frontmatter'),
        confirmado: z.boolean().default(false),
      },
    }, async ({ id, categoria, markdown, confirmado }) => {
      const errores = [];
      if (!ID_RE.test(id)) errores.push('id inválido: solo minúsculas, números y guiones, sin tildes.');
      else if (indexador.notas.has(id)) errores.push(`Ya existe una nota con id "${id}". Las notas no se pisan: usá otro id y poné reemplaza: ${id} si corresponde.`);
      if (!indexador.categorias.includes(categoria)) errores.push(`categoria inválida. Opciones: ${cats}.`);

      const v = validarNota(markdown);
      errores.push(...v.errores);
      if (v.data?.reemplaza && !indexador.notas.has(v.data.reemplaza)) errores.push(`reemplaza apunta a "${v.data.reemplaza}", que no existe.`);
      if (errores.length) return error(`Nota rechazada:\n- ${errores.join('\n- ')}`);

      // Grupo: el campo grupo, o el prefijo del título; si no tiene, hereda el de la nota que reemplaza.
      const s = series();
      if (v.data.grupo) {
        const existente = [...s.keys()].find((k) => k.toLowerCase() === v.data.grupo.toLowerCase());
        if (existente && existente !== v.data.grupo) return error(`Nota rechazada:\n- El grupo ya existe como "${existente}": usá ese nombre exacto.`);
      }
      const grupoPropio = grupoDe(v.data);
      const reemplazada = v.data.reemplaza ? indexador.notas.get(v.data.reemplaza) : null;

      if (!confirmado) {
        let parecidas = [];
        try {
          const q = `${v.data.titulo} ${v.data.resumen}`.slice(0, 300);
          parecidas = conGrupo(await meili.buscar({ q, filtro: usuario.nube ? 'interno = false' : undefined, limite: 3, ratio: 0.7 }));
        } catch (e) {
          log(`proponer/parecidas: ${e.message}`);
          return error(`El formato está bien, pero no se pudieron buscar notas parecidas: ${e.message}`);
        }
        let grupo;
        if (grupoPropio && s.has(grupoPropio)) grupo = `Grupo: ${grupoPropio} (${s.get(grupoPropio).length} notas). Va con esa serie.`;
        else if (v.data.grupo) grupo = `Grupo nuevo: "${v.data.grupo}". Solo tiene sentido si va a haber al menos dos notas de esa serie y ningún grupo existente sirve (mirá grupos); si no, sacá grupo.`;
        else if (reemplazada?.grupo && s.has(reemplazada.grupo)) grupo = `Grupo: hereda "${reemplazada.grupo}" de la nota que reemplaza.`;
        else {
          const cercanos = [...new Set(parecidas.map((h) => h.grupo).filter(Boolean))];
          grupo = cercanos.length
            ? `Sin grupo. Las notas parecidas están en ${cercanos.map((g) => `"${g}"`).join(', ')}: si esta nota es de la misma serie (mismo proyecto, sistema o documento), agregá grupo con ese nombre exacto. Si solo comparten tecnología, dejala sin grupo.`
            : 'Sin grupo. Si es parte de una serie existente, mirá grupos; si no, está bien así.';
        }
        const lista = parecidas.length ? formatearResultados(parecidas) : '(ninguna)';
        return ok(`Formato OK. Notas más parecidas:\n${lista}\n\n${grupo}\n\n`
          + 'Si alguna dice lo mismo, no la guardes. Si alguna la contradice, usá conflicto. '
          + 'Si la reemplaza, poné su id en reemplaza. Si no, repetí la llamada con confirmado=true.');
      }

      const archivo = `notas/${categoria}/${id}.md`;
      const data = { ...v.data, autor: usuario.nombre };
      try {
        if (await gitea.existe(archivo)) return error(`Ya existe ${archivo} en el repo.`);
        const r = await gitea.crearArchivo({
          archivo,
          contenido: serializarNota(data, v.cuerpo),
          mensaje: `nota: ${id}${data.reemplaza ? ` (reemplaza ${data.reemplaza})` : ''}`,
          autor: { name: usuario.nombre, email: correoDe(usuario) },
        });
        adjuntos?.recordar(id, { interno: data.interno });
        indexador.programar(`proponer ${id}`);
        log(`nota creada por ${usuario.nombre}: ${archivo} ${r.sha.slice(0, 8)}`);
        return ok(`Guardada: ${archivo} (commit ${r.sha.slice(0, 8)}). Se puede buscar en unos segundos.`);
      } catch (e) {
        log(`proponer/guardar: ${e.message}`);
        return error(`No se pudo guardar: ${e.message}`);
      }
    });

    if (adjuntos) {
      server.registerTool('adjuntar', {
        title: 'Adjuntar archivo a una nota de saber',
        description: 'Adjunta un archivo a una nota existente: HTML (mapas), imagen (png, jpg, webp, gif, svg), PDF, CSV o DOCX, hasta 10 MB. '
          + 'Siempre en dos pasos: primero con confirmado=false, que valida y devuelve un resumen; mostráselo al usuario y esperá su OK. '
          + 'Después, con confirmado=true: '
          + '(a) si tenés terminal o el archivo está en el disco, NO mandes contenido: te devuelvo una URL de un solo uso (5 minutos) y el comando curl para subirlo directo desde el disco; '
          + `(b) si no tenés terminal y es texto chico (html, svg o csv de hasta ${kb(MAX_TEXTO_DIRECTO)}), mandalo en contenido; `
          + '(c) si no se puede de ninguna de las dos formas, pedile al usuario que lo suba desde la web, en la nota. '
          + 'La descripción es obligatoria: una línea que diga qué muestra; es lo que se indexa. Los adjuntos no se pisan.',
        inputSchema: {
          nota: z.string().trim().min(1).max(100).describe('id de la nota a la que se adjunta'),
          archivo: z.string().trim().min(1).max(120).describe('Nombre del archivo con extensión. Se normaliza a minúsculas y guiones: "Mapa Sucursales.html" → "mapa-sucursales.html"'),
          descripcion: z.string().trim().min(3).max(300).describe('Qué muestra el archivo, en una línea'),
          contenido: z.string().max(MAX_TEXTO_DIRECTO).optional().describe('Solo para html, svg o csv chicos cuando no hay terminal. Si el archivo está en el disco, no lo mandes'),
          confirmado: z.boolean().default(false),
        },
      }, async ({ nota, archivo: nombre, descripcion, contenido, confirmado }) => {
        const archivo = normalizarNombre(nombre);
        const { n, errores } = adjuntos.revisar({ nota, archivo, descripcion, usuario });
        const tipo = TIPOS[extension(archivo)];
        let buffer = null;
        if (contenido !== undefined && !errores.length) {
          if (!tipo.texto) errores.push(`Un .${extension(archivo)} no se manda como contenido: llamá sin contenido y subilo desde el disco con la URL.`);
          else {
            buffer = Buffer.from(contenido, 'utf8');
            errores.push(...validarAdjunto({ archivo, descripcion, buffer, interno: n.interno }));
          }
        } else if (!errores.length) {
          const sensibles = detectarSensibles(descripcion, { interno: n.interno });
          if (sensibles.length) errores.push(`La descripción tiene datos sensibles: ${sensibles.join(', ')}.`);
        }
        if (errores.length) return error(`Adjunto rechazado:\n- ${errores.join('\n- ')}`);

        const titulo = n.titulo ? ` («${n.titulo}»)` : '';
        if (!confirmado) {
          const modo = buffer
            ? `con el contenido que mandaste (${kb(buffer.length)})`
            : 'desde el disco, con una URL de un solo uso (o desde la web si no tenés terminal)';
          return ok(`Resumen para confirmar:\n- Archivo: ${archivo}${archivo !== nombre ? ` (normalizado de "${nombre}")` : ''}\n`
            + `- Nota: ${nota}${titulo}\n- Descripción: ${descripcion}\n- Se sube ${modo}, a nombre de ${usuario.nombre}.\n\n`
            + 'Mostrale este resumen al usuario y esperá su OK. Después repetí la llamada con confirmado=true.');
        }

        if (buffer) {
          try {
            const r = await adjuntos.guardar({ nota, archivo, descripcion, buffer, usuario });
            return ok(`Subido: ${r.ruta} (commit ${r.sha.slice(0, 8)}).\nPara mostrarlo en una nota nueva: ${r.markdown}`
              + (webPublica ? `\nSe ve en ${webPublica}/#/nota/${encodeURIComponent(nota)}` : ''));
          } catch (e) {
            if (!e.adjunto) log(`adjuntar: ${e.message}`);
            return error(`No se subió: ${e.message}`);
          }
        }

        const t = adjuntos.ticket({ usuario, nota, archivo, descripcion });
        const url = `${webPublica}/subir/${t}`;
        log(`adjuntar: URL de subida para ${usuario.nombre}: ${nota}/${archivo}`);
        return ok(`Subida autorizada: ${archivo} → nota ${nota}${titulo}. La URL vence en ${TICKET_MS / 60_000} minutos y sirve una sola vez; no lleva token.\n\n`
          + 'Subí el archivo directo desde el disco (no pases el contenido por acá):\n'
          + `- PowerShell o cmd (con curl.exe, no curl): curl.exe --data-binary "@C:\\ruta\\al\\${archivo}" ${url}\n`
          + `- bash: curl --data-binary "@/ruta/al/${archivo}" ${url}\n\n`
          + `Si sale bien, responde "Subido: …" con el markdown para referenciarlo. Si vence o falla, pedí otra URL. Máximo ${MAX_BYTES / 1024 / 1024} MB.\n`
          + (webPublica ? `Si no tenés terminal, pedile al usuario que lo suba desde ${webPublica}/#/nota/${encodeURIComponent(nota)} → Adjuntar archivo.` : ''));
      });
    }

    server.registerTool('conflicto', {
      title: 'Registrar conflicto en saber',
      description: 'Registra que lo que encontraste contradice una nota existente. Abre un issue con la etiqueta conflicto para que lo resuelva una persona. No modifica ninguna nota.',
      inputSchema: {
        a: z.string().trim().describe('ref o id de la nota existente'),
        b: z.string().trim().describe('ref o id de la otra nota, o el id de la nota que propusiste y no guardaste'),
        motivo: z.string().trim().min(10).max(3000).describe('Qué dice cada una y por qué se contradicen, con fuentes'),
      },
    }, async ({ a, b, motivo }) => {
      const idA = a.replace(/^\[|\]$/g, '').split('#')[0];
      const idB = b.replace(/^\[|\]$/g, '').split('#')[0];
      const nA = notaVisible(idA);
      if (!nA) return error(`No existe la nota "${idA}".`);
      const nB = notaVisible(idB);
      const sensibles = detectarSensibles(motivo, { interno: nA.interno });
      if (sensibles.length) return error(`El motivo tiene datos sensibles: ${sensibles.join(', ')}. Sacalos.`);

      const desc = (ref, n) => (n
        ? `- \`${ref}\` (${n.ruta}): ${n.resumen} — ${n.autor}, ${n.fecha}`
        : `- \`${ref}\`: propuesta no guardada`);
      const cuerpo = [
        '## Notas en conflicto',
        desc(a, nA),
        desc(b, nB),
        '',
        '## Motivo',
        motivo,
        '',
        `_Registrado por ${usuario.nombre} desde el MCP._`,
      ].join('\n');

      try {
        const r = await gitea.crearIssue({ titulo: `Conflicto: ${idA} ↔ ${idB}`.slice(0, 200), cuerpo, etiqueta: 'conflicto' });
        log(`conflicto #${r.numero} por ${usuario.nombre}: ${idA} vs ${idB}`);
        return ok(`Conflicto registrado: issue #${r.numero} ${r.url}`);
      } catch (e) {
        log(`conflicto: ${e.message}`);
        return error(`No se pudo crear el issue: ${e.message}`);
      }
    });
  }
}
