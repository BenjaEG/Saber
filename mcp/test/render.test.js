import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown } from '../src/render.js';

test('escapa HTML crudo', () => {
  const html = renderMarkdown('Hola <script>alert(1)</script>\n\n<img src=x onerror=alert(1)>');
  assert.ok(!html.includes('<script'), html);
  assert.ok(!html.includes('<img'), html);
  assert.match(html, /&lt;script&gt;/);
});

test('solo links seguros', () => {
  assert.ok(!renderMarkdown('[x](javascript:alert(1))').includes('href'));
  const ok = renderMarkdown('[docs](https://pbs.proxmox.com/docs/)');
  assert.match(ok, /href="https:\/\/pbs\.proxmox\.com\/docs\/"/);
  assert.match(ok, /rel="noopener noreferrer"/);
});

test('imágenes externas como link, no embebidas', () => {
  const html = renderMarkdown('![diagrama](https://ejemplo.com/a.png)');
  assert.ok(!html.includes('<img'));
  assert.match(html, /\[imagen: diagrama\]/);
});

test('markdown normal', () => {
  const html = renderMarkdown('**negrita** y `codigo`\n\n| a | b |\n| - | - |\n| 1 | 2 |');
  assert.match(html, /<strong>negrita<\/strong>/);
  assert.match(html, /<code>codigo<\/code>/);
  assert.match(html, /<table>/);
});
