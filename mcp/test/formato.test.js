import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatearResultados } from '../src/herramientas.js';

const hit = (nota, slug, seccion, resumen) => ({
  ref: `${nota}#${slug}`, nota, seccion, resumen, estado: 'vigente', fecha: '2026-12-07', autor: 'agomez',
});

test('agrupa por nota en el orden del mejor resultado y no repite el resumen', () => {
  const texto = formatearResultados([
    hit('mcp', 'desplegar', 'Desplegar cambios', 'Servidor MCP'),
    hit('mcp', 'tokens', 'Tokens', 'Servidor MCP'),
    hit('base', 'conectar', 'Conectar un cliente', 'VM srv-saber'),
    hit('mcp', 'herramientas', 'Herramientas', 'Servidor MCP'),
  ]);
  assert.equal(texto, [
    'mcp: Servidor MCP (vigente, 2026-12-07, agomez)',
    '  [mcp#desplegar] Desplegar cambios',
    '  [mcp#tokens] Tokens',
    '  [mcp#herramientas] Herramientas',
    'base: VM srv-saber (vigente, 2026-12-07, agomez)',
    '  [base#conectar] Conectar un cliente',
  ].join('\n'));
  assert.equal(texto.match(/Servidor MCP/g).length, 1);
});

test('funciona con documentos viejos sin nota ni seccion', () => {
  assert.equal(
    formatearResultados([{ ref: 'x#a', resumen: 'r', estado: 'vigente', fecha: 'f', autor: 'a' }]),
    'x: r (vigente, f, a)\n  [x#a]',
  );
});
