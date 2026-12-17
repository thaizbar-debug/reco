#!/usr/bin/env node
// Guardián de PRs: evita que un PR borre por accidente código que ya está en main.
//
// Qué pasó (22/11/2026): varios PRs se fusionaron el mismo día partiendo de
// versiones viejas del código y, al fusionarse, borraron lo que otros PRs
// acababan de agregar (perfil del anunciante, ficha PDF, tipo de cambio diario,
// Guía de la zona, etc.). Nadie lo notó porque el PR no decía "borra".
//
// Este script compara el resultado de fusionar el PR (HEAD) con main (BASE) y
// falla si:
//   1. La rama del PR no contiene el último commit de main ("rama desactualizada").
//   2. El PR borra archivos, funciones (function x / exports.x) o constantes
//      globales (CONSTANTES_EN_MAYÚSCULAS) que existen en main.
//
// Si los borrados son intencionales, se agrega la etiqueta "borrado-intencional"
// al PR y el guardián los lista como aviso sin fallar.
//
// Uso local:  node scripts/guardian-pr.js [base] [head]
//             (por defecto origin/main y HEAD)
// En CI:      .github/workflows/guardian-pr.yml

const { execFileSync } = require('child_process');
const fs = require('fs');

const BASE = process.argv[2] || process.env.GUARD_BASE || 'origin/main';
const HEAD = process.argv[3] || process.env.GUARD_HEAD || 'HEAD';
const PR_HEAD = process.env.GUARD_PR_HEAD || HEAD; // commit de la rama (no el de prueba de fusión)
const LABELS = (process.env.GUARD_LABELS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
const ALLOW = LABELS.includes('borrado-intencional');

// Carpetas generadas automáticamente: sus borrados no cuentan.
const IGNORE = [/^inmueble\//, /^busqueda-especial\//, /^sitemap\.xml$/, /^test-results\//, /package-lock\.json$/];
// Archivos de código donde se buscan funciones y constantes.
const CODE = /\.(html|js|mjs|cjs)$/;

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
}
function show(rev, path) {
  try { return git('show', `${rev}:${path}`); } catch { return null; }
}
function names(src) {
  const out = new Set();
  const add = (re) => { for (const m of src.matchAll(re)) out.add(m[1]); };
  add(/\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/g);
  add(/\bexports\.([A-Za-z_$][\w$]*)\s*=/g);
  add(/^\s*(?:const|let|var)\s+([A-Z][A-Z0-9_]{2,})\s*=/gm);
  return out;
}

const problems = [];   // fallan el chequeo
const warnings = [];   // solo aviso

// 1. ¿La rama tiene el último main?
try {
  git('merge-base', '--is-ancestor', BASE, PR_HEAD);
} catch {
  const behind = git('rev-list', '--count', `${PR_HEAD}..${BASE}`).trim();
  problems.push(
    `La rama del PR está desactualizada: le faltan ${behind} commit(s) de main.\n` +
    `   → En GitHub, botón "Update branch" (o: git fetch origin && git merge origin/main),\n` +
    `     revisa que no se pierda nada al resolver conflictos y vuelve a subir la rama.`
  );
}

// 2. ¿Qué borra el PR respecto de main?
const removedFiles = [];
const removedNames = [];
for (const line of git('diff', '--name-status', '--no-renames', BASE, HEAD).split('\n')) {
  if (!line) continue;
  const [status, path] = line.split('\t');
  if (IGNORE.some(re => re.test(path))) continue;
  if (status === 'D') { removedFiles.push(path); continue; }
  if (status !== 'M' || !CODE.test(path)) continue;
  const before = show(BASE, path), after = show(HEAD, path);
  if (before == null || after == null) continue;
  const a = names(after);
  const gone = [...names(before)].filter(n => !a.has(n));
  if (gone.length) removedNames.push({ path, gone });
}

const lines = [];
if (removedFiles.length) {
  lines.push(`Archivos que este PR borra (${removedFiles.length}):`);
  removedFiles.slice(0, 60).forEach(f => lines.push(`   - ${f}`));
  if (removedFiles.length > 60) lines.push(`   … y ${removedFiles.length - 60} más`);
}
for (const { path, gone } of removedNames) {
  lines.push(`Funciones o constantes que desaparecen de ${path} (${gone.length}):`);
  lines.push('   ' + gone.slice(0, 80).join(', ') + (gone.length > 80 ? ` … y ${gone.length - 80} más` : ''));
}
if (lines.length) {
  const msg = lines.join('\n');
  if (ALLOW) warnings.push(msg + '\n(Permitido: el PR tiene la etiqueta "borrado-intencional".)');
  else problems.push(
    msg + '\n   → Si es un error, actualiza la rama con main y recupera lo borrado.\n' +
    '   → Si es intencional, explica en el PR por qué y agrega la etiqueta "borrado-intencional".'
  );
}

const report = [
  problems.length ? '❌ Guardián de PRs: hay problemas' : '✅ Guardián de PRs: el PR no borra código de main',
  ...problems.map(p => '\n' + p),
  ...warnings.map(w => '\n⚠️ ' + w),
].join('\n');
console.log(report);
if (process.env.GITHUB_STEP_SUMMARY) {
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + report + '\n```\n');
}
process.exit(problems.length ? 1 : 0);
