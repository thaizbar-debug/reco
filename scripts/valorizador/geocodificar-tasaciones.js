#!/usr/bin/env node
// Ubica en el mapa (lat/lng) las direcciones de las tasaciones de Vanet con el
// geocodificador de HERE, para la capa de tasaciones y el valorizador (avenida,
// esquina, zona).
//
// Las tasaciones son datos protegidos: la salida NUNCA va al repositorio (la web
// es pública). Se sube a Firestore protegido con subir-tasaciones-firestore.js.
//
// Uso (Cloud Shell, con la clave de servidor de HERE, la misma de las Functions):
//   export HERE_API_KEY=...            # sin restricción de dominio
//   node scripts/valorizador/geocodificar-tasaciones.js <tasaciones.xlsx> <salida.json> [--todas] [--dry]
//
//   --todas   también fuera de Lima Metropolitana (por defecto, solo Lima Metropolitana)
//   --dry     no llama a HERE: muestra cómo se limpia cada dirección
//   --reintentar [--max-consultas N]
//             segunda pasada solo para las que quedaron sin ubicar, por distrito o por
//             urbanización: prueba la calle sin la urbanización, la calle sin número y
//             las otras calles de la dirección (p. ej. "Jr. A N° 1 y Av. B N° 2").
//             Máximo 2 consultas por tasación y N en total (por defecto 9000), para
//             no pasar el cupo gratuito de HERE (30,000 al mes).
//
// Se puede cortar y volver a correr: las direcciones ya ubicadas no se repiten.
// Precisión de cada punto: numero (puerta), calle, urbanizacion (zona) o sin ubicar.
// Un resultado fuera del distrito de la tasación se descarta.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const XLSX = require('xlsx');
const M = require('../../assets/mercado-reglas.js');

const ROOT = path.join(__dirname, '..', '..');
const [SRC, OUT] = process.argv.slice(2).filter((a, i, arr) => !a.startsWith('--') && arr[i - 1] !== '--max-consultas');
const TODAS = process.argv.includes('--todas'), DRY = process.argv.includes('--dry'), REINTENTAR = process.argv.includes('--reintentar');
const iMax = process.argv.indexOf('--max-consultas');
const MAX_CONSULTAS = iMax > 0 ? +process.argv[iMax + 1] || 9000 : 9000;
const KEY = process.env.HERE_API_KEY || '';
if (!SRC || !OUT) { console.error('Uso: geocodificar-tasaciones.js <tasaciones.xlsx> <salida.json> [--todas] [--dry]'); process.exit(1); }
if (path.resolve(OUT).startsWith(path.resolve(ROOT) + path.sep)) { console.error('La salida tiene datos protegidos: escríbela fuera del repositorio.'); process.exit(1); }
if (!DRY && !KEY) { console.error('Falta HERE_API_KEY (clave de servidor de HERE).'); process.exit(1); }

// ── Limpieza de la dirección ───────────────────────────────────────────
const VIA = '(?:av(?:enida|da)?|calle|ca|jr|jir[oó]n|pasaje|psje|pje|malec[oó]n|prolongaci[oó]n|prol|alameda|carretera|paseo|ovalo|óvalo)';
const RE_CALLE = new RegExp(`\\b(${VIA})\\.?\\s+([^,;()]+?)\\s*(?:,|\\s)\\s*(?:n(?:[°ºo.]|ro\\.?|[uú]mero)\\s*)?(\\d{1,5})\\b`, 'i');
const RE_CALLE_SN = new RegExp(`\\b(${VIA})\\.?\\s+([^,;()\\d]{3,60})`, 'i');
const RE_URB = /\b(?:urb(?:anizaci[oó]n)?|asoc(?:iaci[oó]n)?|coop(?:erativa)?|aa\.?\s?hh\.?|asentamiento humano|pueblo joven|p\.\s?j\.|residencial|conjunto habitacional|programa de vivienda)\.?\s+([^,;()]{3,70})/i;
const VIAS = { av: 'Avenida', avenida: 'Avenida', avda: 'Avenida', calle: 'Calle', ca: 'Calle', jr: 'Jirón', jiron: 'Jirón', 'jirón': 'Jirón',
  pasaje: 'Pasaje', psje: 'Pasaje', pje: 'Pasaje', malecon: 'Malecón', 'malecón': 'Malecón', prolongacion: 'Prolongación', 'prolongación': 'Prolongación',
  prol: 'Prolongación', alameda: 'Alameda', carretera: 'Carretera', paseo: 'Paseo', ovalo: 'Óvalo', 'óvalo': 'Óvalo' };
const limpiar = s => String(s || '').replace(/\s+/g, ' ').replace(/\b(departamento|dpto|oficina|local|estacionamiento|dep[oó]sito|piso|s[oó]tano|unidad inmobiliaria|secci[oó]n|block|torre)\b.*$/i, '').trim();

function consulta(ubic, distrito) {
  const u = String(ubic || '').replace(/\s+/g, ' ');
  if (!u || /^no se cont/i.test(u)) return null;
  const urbM = u.match(RE_URB);
  const urb = urbM ? limpiar(urbM[1]).replace(/\s+(mz|manzana|lote|lt|sector|etapa)\b.*$/i, '').replace(/[.\s]+$/, '').trim() : '';
  const c = u.match(RE_CALLE);
  const dist = `${distrito}, Lima, Perú`;
  // "Calle X Mz E Lote 13": el 13 es el lote, no la puerta → solo calle
  if (c && !/\b(mz|manzana|lote|lt|sub lote)\b/i.test(c[2])) {
    const via = VIAS[M.norm(c[1]).replace(/\./g, '')] || c[1];
    const nombre = limpiar(c[2]).replace(/\s+(n|nro|numero|número)$/i, '');
    return { q: `${via} ${nombre} ${c[3]}, ${urb ? urb + ', ' : ''}${dist}`, nivel: 'numero' };
  }
  const s = u.match(RE_CALLE_SN);
  if (s) {
    const via = VIAS[M.norm(s[1]).replace(/\./g, '')] || s[1];
    const nombre = limpiar(s[2]).replace(/\s+(mz|manzana|lote|lt)\b.*$/i, '').replace(/\s+(n|nro|numero|número|s\/n)$/i, '').trim();
    if (nombre.length >= 3) return { q: `${via} ${nombre}, ${urb ? urb + ', ' : ''}${dist}`, nivel: 'calle' };
  }
  if (urb) return { q: `${urb}, ${dist}`, nivel: 'urbanizacion' };
  return null;
}

// Consultas alternativas para la segunda pasada (de la más precisa a la menos).
const RE_CALLES = new RegExp(`\\b(${VIA})\\.?\\s+([^,;()]+?)\\s*(?:,|\\s)\\s*(?:n(?:[°ºo.]|ro\\.?|[uú]mero)\\s*)?(\\d{1,5})\\b`, 'gi');
function alternativas(ubic, distrito, original) {
  const u = String(ubic || '').replace(/\s+/g, ' ');
  if (!u || /^no se cont/i.test(u)) return [];
  const dist = `${distrito}, Lima, Perú`, out = [];
  for (const c of u.matchAll(RE_CALLES)) {
    if (/\b(mz|manzana|lote|lt|sub lote)\b/i.test(c[2])) continue;
    const via = VIAS[M.norm(c[1]).replace(/\./g, '')] || c[1];
    const nombre = limpiar(c[2]).replace(/\s+(n|nro|numero|número)$/i, '');
    if (nombre.length < 3) continue;
    out.push({ q: `${via} ${nombre} ${c[3]}, ${dist}`, nivel: 'numero' });
    out.push({ q: `${via} ${nombre}, ${dist}`, nivel: 'calle' });
  }
  const s = u.match(RE_CALLE_SN);
  if (s) {
    const via = VIAS[M.norm(s[1]).replace(/\./g, '')] || s[1];
    const nombre = limpiar(s[2]).replace(/\s+(mz|manzana|lote|lt)\b.*$/i, '').replace(/\s+(n|nro|numero|número|s\/n)$/i, '').trim();
    if (nombre.length >= 3) out.push({ q: `${via} ${nombre}, ${dist}`, nivel: 'calle' });
  }
  const vistos = new Set([original]);
  return out.filter(c => !vistos.has(c.q) && vistos.add(c.q)).slice(0, 2);
}

// ── Lectura del Excel ──────────────────────────────────────────────────
function leer(file) {
  const wb = XLSX.readFile(file);
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 });
  const head = rows[0].map(h => M.norm(h || ''));
  const col = re => head.findIndex(h => re.test(h));
  const c = { anio: col(/^ano$/), ubic: col(/^ubicacion/), dist: col(/^distrito/), dep: col(/^departamento/), vc: col(/^valor comercial/), vu: col(/^valor unitario/) };
  if (Object.values(c).some(i => i < 0)) throw new Error('Columnas inesperadas: ' + rows[0].join(', '));
  const filas = rows.slice(1).filter(r => r && r.length).map(r => ({ anio: +r[c.anio] || 0, ubicacion: r[c.ubic] || '', distrito: r[c.dist] || '', departamento: r[c.dep] || '', vc: +r[c.vc] || 0, vu: +r[c.vu] || 0 }));
  return M.limpiarTasaciones(filas).filter(o => !o.motivo && (TODAS || o.region === M.LIMA_METRO)).map(o => {
    const distrito = M.distNombre(o.f.distrito, o.f.departamento).replace(/\s*\(.*\)$/, '');
    return {
      id: crypto.createHash('sha1').update([o.anio, o.f.ubicacion, o.f.vc, o.vu, o.key].join('|')).digest('hex').slice(0, 12),
      anio: o.anio, tipo: o.tipo, key: o.key, distrito, region: o.region, vu: o.vu, vc: o.f.vc || null,
      area: o.f.vc > 0 ? Math.round(o.f.vc / o.vu * 10) / 10 : null, ubic: String(o.f.ubicacion).trim()
    };
  });
}

// ── HERE ───────────────────────────────────────────────────────────────
const NIVEL_HERE = { houseNumber: 'numero', street: 'calle', intersection: 'calle', addressBlock: 'calle', locality: 'urbanizacion', place: 'calle' };
async function geocodificar(q, key) {
  const url = 'https://geocode.search.hereapi.com/v1/geocode?' + new URLSearchParams({ q, in: 'countryCode:PER', limit: '1', lang: 'es', apiKey: KEY });
  for (let intento = 0; intento < 4; intento++) {
    const r = await fetch(url);
    if (r.status === 429 || r.status >= 500) { await new Promise(s => setTimeout(s, 1500 * (intento + 1))); continue; }
    if (!r.ok) throw new Error(`HERE ${r.status}: ${(await r.text()).slice(0, 200)}`);
    const it = ((await r.json()).items || [])[0];
    if (!it || !it.position) return { nivel: 'sin ubicar' };
    const a = it.address || {};
    // El punto debe caer en el mismo distrito de la tasación.
    const distHere = M.distKey(a.district || a.city || '', a.county === 'Callao' || a.state === 'Callao' ? 'Callao' : 'Lima');
    if (distHere && key && distHere.split('|')[0] !== key.split('|')[0] && M.distKey(a.city || '', 'Lima').split('|')[0] !== key.split('|')[0]) {
      return { nivel: 'sin ubicar', motivo: 'otro distrito: ' + (a.district || a.city) };
    }
    const tipoHere = it.resultType === 'locality' && it.localityType === 'district' ? 'distrito' : NIVEL_HERE[it.resultType] || 'calle';
    return { lat: +it.position.lat.toFixed(6), lng: +it.position.lng.toFixed(6), nivel: tipoHere, label: a.label || '', score: it.scoring ? it.scoring.queryScore : null };
  }
  throw new Error('HERE no respondió tras 4 intentos');
}

(async () => {
  const filas = leer(SRC);
  const previo = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : { registros: [] };
  const hechos = new Map(previo.registros.map(r => [r.id, r]));
  const pendientes = filas.filter(f => !hechos.has(f.id));
  console.log(`${filas.length} tasaciones · ${hechos.size} ya procesadas · ${pendientes.length} pendientes`);
  if (REINTENTAR) return reintentar(filas, hechos, OUT);
  if (DRY) {
    const cnt = {};
    pendientes.forEach(f => { const c = consulta(f.ubic, f.distrito); cnt[c ? c.nivel : 'sin dirección'] = (cnt[c ? c.nivel : 'sin dirección'] || 0) + 1; });
    console.log('Consulta que se enviaría, por nivel:', cnt);
    pendientes.slice(0, 40).forEach(f => { const c = consulta(f.ubic, f.distrito); console.log('·', f.ubic.slice(0, 90), '\n   →', c ? `[${c.nivel}] ${c.q}` : '(sin dirección utilizable)'); });
    return;
  }
  const guardar = () => {
    const registros = [...hechos.values()];
    const resumen = {}; registros.forEach(r => { resumen[r.nivel] = (resumen[r.nivel] || 0) + 1; });
    fs.writeFileSync(OUT, JSON.stringify({ metadata: { fuente: 'Vanet Data — tasaciones (datos protegidos)', geocodificador: 'HERE Geocoding & Search v7', generado: new Date().toISOString().slice(0, 10), resumen }, registros }));
    return resumen;
  };
  let i = 0, n = 0;
  const trabajar = async () => {
    while (i < pendientes.length) {
      const f = pendientes[i++];
      const c = consulta(f.ubic, f.distrito);
      let g = { nivel: 'sin ubicar', motivo: 'sin dirección utilizable' };
      if (c) {
        g = await geocodificar(c.q, f.key);
        // HERE no puede ser más preciso que lo que trae la dirección
        const orden = ['numero', 'calle', 'urbanizacion', 'distrito'];
        if (g.lat != null && orden.indexOf(g.nivel) < orden.indexOf(c.nivel)) g.nivel = c.nivel;
        g.q = c.q;
      }
      hechos.set(f.id, { ...f, ...g });
      if (++n % 200 === 0) console.log(n, 'procesadas', JSON.stringify(guardar()));
      await new Promise(s => setTimeout(s, 220));   // ~4 por segundo por hilo, dentro del límite de HERE
    }
  };
  await Promise.all([trabajar(), trabajar()]);
  console.log('Listo:', JSON.stringify(guardar()));
})().catch(e => { console.error(e.message || e); process.exit(1); });

function guardarEn(hechos, out) {
  const registros = [...hechos.values()];
  const resumen = {}; registros.forEach(r => { resumen[r.nivel] = (resumen[r.nivel] || 0) + 1; });
  fs.writeFileSync(out, JSON.stringify({ metadata: { fuente: 'Vanet Data — tasaciones (datos protegidos)', geocodificador: 'HERE Geocoding & Search v7', generado: new Date().toISOString().slice(0, 10), resumen }, registros }));
  return resumen;
}

async function reintentar(filas, hechos, out) {
  const IMPRECISOS = new Set(['sin ubicar', 'distrito', 'urbanizacion']);
  const porId = new Map(filas.map(f => [f.id, f]));
  const cola = [...hechos.values()].filter(r => IMPRECISOS.has(r.nivel) && !r.reintento && porId.has(r.id))
    .map(r => ({ r, alts: alternativas(r.ubic, r.distrito, r.q) })).filter(x => x.alts.length);
  const total = cola.reduce((a, x) => a + x.alts.length, 0);
  console.log(`Segunda pasada: ${cola.length} tasaciones con otra forma de buscarlas (hasta ${Math.min(total, MAX_CONSULTAS)} consultas).`);
  if (DRY) { cola.slice(0, 30).forEach(x => console.log('·', x.r.ubic.slice(0, 90), '\n   →', x.alts.map(a => `[${a.nivel}] ${a.q}`).join('\n   → '))); return; }
  const orden = ['numero', 'calle', 'urbanizacion', 'distrito'];
  let usadas = 0, mejoradas = 0, n = 0, i = 0;
  const trabajar = async () => {
    while (i < cola.length && usadas < MAX_CONSULTAS) {
      const { r, alts } = cola[i++];
      let nuevo = null;
      for (const c of alts) {
        if (usadas >= MAX_CONSULTAS) break;
        usadas++;
        const g = await geocodificar(c.q, r.key);
        await new Promise(s => setTimeout(s, 220));
        if (g.lat == null) continue;
        if (orden.indexOf(g.nivel) < orden.indexOf(c.nivel)) g.nivel = c.nivel;
        if (g.nivel === 'numero' || g.nivel === 'calle') { nuevo = { ...g, q2: c.q }; break; }
      }
      hechos.set(r.id, nuevo ? { ...r, ...nuevo, reintento: true } : { ...r, reintento: true });
      if (nuevo) mejoradas++;
      if (++n % 200 === 0) console.log(n, 'revisadas ·', mejoradas, 'ubicadas ·', usadas, 'consultas', JSON.stringify(guardarEn(hechos, out)));
    }
  };
  await Promise.all([trabajar(), trabajar()]);
  console.log(`Listo (segunda pasada): ${mejoradas} ubicadas de ${n} revisadas · ${usadas} consultas ·`, JSON.stringify(guardarEn(hechos, out)));
}
