#!/usr/bin/env node
// Análisis de ubicación con las tasaciones ubicadas en el mapa (salida de
// geocodificar-tasaciones.js). Imprime SOLO cifras agregadas: ninguna tasación
// individual sale del archivo de entrada.
//
// Uso (Cloud Shell, donde está ~/tas_geo.json):
//   node scripts/valorizador/analizar-ubicacion.js ~/tas_geo.json [resumen.json]
//
// Mide dos cosas, solo con tasaciones de Lima Metropolitana ubicadas por número
// de puerta (las ubicadas solo por calle pueden caer a varias cuadras), contando una
// sola vez las tasaciones repetidas:
//
// 1. Comparables cercanos: para cada tasación, la mediana del US$/m² de las
//    tasaciones del mismo tipo a 300 m / 500 m y de ±1 año. ¿Qué tan cerca queda
//    del valor real, frente a la mediana del distrito y año (línea base)?
// 2. Avenida y esquina: el premio comparando contra vecinos de la misma zona
//    (celdas de ~400 m), no del distrito entero, controlando área y año. Así no se
//    confunde "está en avenida" con "está en una zona cara del distrito".

const fs = require('fs');
const M = require('../../assets/mercado-reglas.js');

const [src, out] = process.argv.slice(2);
if (!src) { console.error('Uso: analizar-ubicacion.js <tas_geo.json> [resumen.json]'); process.exit(1); }

const TIPOS = ['depa', 'casa', 'terreno', 'comercial'];
const MIN_N = 10;
const VIA = '(?:av(?:enida|da)?|calle|ca|jr|jiron|pasaje|psje|pje|malecon|prolongacion|prol|alameda|carretera|paseo|ovalo)';
// Mismas reglas que scripts/valorizador/tabla.js para "avenida" y "esquina"
const RE_AV = /(?:^|[\s,(:])(?:av|avda|avenida)\b/, RE_ESQ = /esquina|\besq\b|interseccion|cruce de/;
// Dos vías distintas con número unidas por "y" (p. ej. "Jr. A N° 1 y Av. B N° 2") = esquina
const RE_DOS_VIAS = new RegExp(`\\b${VIA}\\.?\\s+[^,;]+?\\d+[^,;]*?\\sy\\s+(?:por\\s+(?:el|la)\\s+)?${VIA}\\.?\\s`);

function marcas(ubic) {
  const u = M.norm(ubic || '');
  return { avenida: RE_AV.test(u) ? 1 : 0, esquina: RE_ESQ.test(u) || RE_DOS_VIAS.test(u) ? 1 : 0, esqTexto: RE_ESQ.test(u) ? 1 : 0 };
}
const mediana = a => { const s = a.slice().sort((x, y) => x - y), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; };
const pct = (x, d = 1) => Math.round(x * 100 * 10 ** d) / 10 ** d;
const dist = (a, b) => {
  const R = 6371000, r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};
function metricas(real, est) {
  const e = real.map((y, i) => Math.abs(est[i] / y - 1)).filter(Number.isFinite);
  return e.length ? { n: e.length, error_mediano_pct: pct(mediana(e)), dentro_10_pct: pct(e.filter(x => x <= .1).length / e.length), dentro_20_pct: pct(e.filter(x => x <= .2).length / e.length) } : null;
}

// Mínimos cuadrados (ecuaciones normales con eliminación de Gauss); X sin constante
function mco(X, y) {
  const k = X[0].length, A = Array.from({ length: k }, () => new Array(k + 1).fill(0));
  X.forEach((x, i) => { for (let a = 0; a < k; a++) { for (let b = 0; b < k; b++) A[a][b] += x[a] * x[b]; A[a][k] += x[a] * y[i]; } });
  for (let c = 0; c < k; c++) {
    let p = c; for (let r = c + 1; r < k; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];
    if (Math.abs(A[c][c]) < 1e-12) return null;
    for (let r = 0; r < k; r++) if (r !== c) { const f = A[r][c] / A[c][c]; for (let j = c; j <= k; j++) A[r][j] -= f * A[c][j]; }
  }
  return A.map((row, i) => row[k] / A[i][i]);
}
// Efecto de una marca con efectos fijos por grupo (zona o distrito) + área + año
function efecto(rows, marca, otra, grupo) {
  const g = new Map();
  rows.forEach(r => { const k = grupo(r); if (!g.has(k)) g.set(k, []); g.get(k).push(r); });
  // solo grupos con casos con y sin la marca (si no, no aportan a la comparación)
  const usar = [...g.values()].filter(v => v.length >= 2 && v.some(r => r[marca]) && v.some(r => !r[marca]));
  const filas = usar.flat();
  const con = filas.filter(r => r[marca]).length;
  if (con < MIN_N || filas.length - con < MIN_N) return { n: filas.length, con_marca: con, efecto_pct: null };
  const anios = [...new Set(filas.map(r => r.anio))].sort().slice(1);
  const X = [], y = [];
  usar.forEach(v => {
    const cols = v.map(r => [r[marca], otra ? r[otra] : 0, Math.log(r.area || 80), ...anios.map(a => r.anio === a ? 1 : 0)]);
    const ly = v.map(r => Math.log(r.vu));
    const mx = cols[0].map((_, j) => cols.reduce((s, c) => s + c[j], 0) / cols.length), my = ly.reduce((s, v2) => s + v2, 0) / ly.length;
    cols.forEach((c, i) => { X.push(c.map((x, j) => x - mx[j])); y.push(ly[i] - my); });
  });
  const keep = X[0].map((_, j) => X.some(x => Math.abs(x[j]) > 1e-9));
  const b = mco(X.map(x => x.filter((_, j) => keep[j])), y);
  return { n: filas.length, zonas: usar.length, con_marca: con, efecto_pct: b ? pct(Math.exp(b[0]) - 1) : null };
}

const { registros = [] } = JSON.parse(fs.readFileSync(src, 'utf8'));
// Qué se deja fuera y por qué (para que los totales cuadren con la geocodificación)
const excluidas = {};
const fuera = m => { excluidas[m] = (excluidas[m] || 0) + 1; };
const vistos = new Set();
const base = registros.filter(r => {
  if (r.region !== M.LIMA_METRO) return fuera('fuera de Lima Metropolitana'), false;
  if (r.lat == null || !['numero', 'calle'].includes(r.nivel)) return fuera('sin ubicación precisa'), false;
  if (!TIPOS.includes(r.tipo)) return fuera('tipo sin clasificar (edificio entero, lote matriz, solo estacionamiento)'), false;
  if (!(r.vu > 0)) return fuera('sin valor'), false;
  // una sola vez las repetidas: lotes de una habilitación tasados juntos o el mismo
  // inmueble tasado varias veces (mismo tipo, año, valor por m² y punto)
  const firma = [r.tipo, r.anio, Math.round(r.vu), r.lat.toFixed(4), r.lng.toFixed(4)].join('|');
  if (vistos.has(firma)) return fuera('repetida (mismo tipo, año, valor y punto)'), false;
  vistos.add(firma); return true;
});
const exactos = base.filter(r => r.nivel === 'numero').map(r => ({ ...r, ...marcas(r.ubic) }));
const res = { generado: new Date().toISOString().slice(0, 10), total_ubicadas: base.length, por_numero: exactos.length, excluidas, comparables: {}, ubicacion: {} };

// ── 1. Comparables cercanos ──
const CELDA = 0.005;   // ~550 m: índice espacial
const celdas = new Map();
exactos.forEach((r, i) => { const k = Math.floor(r.lat / CELDA) + ',' + Math.floor(r.lng / CELDA); if (!celdas.has(k)) celdas.set(k, []); celdas.get(k).push(i); });
const vecinos = (r, radio) => {
  const cy = Math.floor(r.lat / CELDA), cx = Math.floor(r.lng / CELDA), out2 = [];
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) (celdas.get((cy + dy) + ',' + (cx + dx)) || []).forEach(j => {
    const o = exactos[j];
    if (o.id !== r.id && o.tipo === r.tipo && Math.abs(o.anio - r.anio) <= 1 && dist(r, o) <= radio) out2.push(o);
  });
  return out2;
};
const grupoDist = new Map();
exactos.forEach(r => { const k = r.tipo + '|' + r.key + '|' + r.anio; if (!grupoDist.has(k)) grupoDist.set(k, []); grupoDist.get(k).push(r); });
for (const tipo of TIPOS) {
  const filas = exactos.filter(r => r.tipo === tipo);
  if (filas.length < MIN_N) continue;
  const out2 = { n: filas.length };
  // línea base: mediana del distrito y año, sin la propia tasación, con 10+ datos
  const yb = [], eb = [];
  filas.forEach(r => { const g = grupoDist.get(r.tipo + '|' + r.key + '|' + r.anio).filter(o => o.id !== r.id); if (g.length >= MIN_N) { yb.push(r.vu); eb.push(mediana(g.map(o => o.vu))); } });
  out2.linea_base_mediana_distrito_anio = metricas(yb, eb);
  for (const radio of [300, 500]) {
    for (const mismoEdificio of [true, false]) {
      const y = [], e = [], yB = [], eB = [];
      filas.forEach(r => {
        let v = vecinos(r, radio);
        if (!mismoEdificio) v = v.filter(o => dist(r, o) > 15);   // fuera del mismo edificio o lote
        if (v.length < 3) return;
        y.push(r.vu); e.push(mediana(v.map(o => o.vu)));
        const g = grupoDist.get(r.tipo + '|' + r.key + '|' + r.anio).filter(o => o.id !== r.id);
        if (g.length >= MIN_N) { yB.push(r.vu); eB.push(mediana(g.map(o => o.vu))); }
      });
      out2[`vecinos_${radio}m${mismoEdificio ? '' : '_sin_mismo_edificio'}`] = {
        cobertura_pct: pct(y.length / filas.length), ...metricas(y, e),
        linea_base_en_los_mismos_casos: metricas(yB, eB)
      };
    }
  }
  res.comparables[tipo] = out2;
}

// ── 2. Avenida y esquina por zona ──
const zona = r => r.tipo + '|' + Math.floor(r.lat / 0.0036) + ',' + Math.floor(r.lng / 0.0036);
const distrito = r => r.tipo + '|' + r.key;
for (const tipo of TIPOS) {
  const filas = exactos.filter(r => r.tipo === tipo);
  if (filas.length < MIN_N) continue;
  res.ubicacion[tipo] = {
    n: filas.length, con_avenida: filas.filter(r => r.avenida).length, con_esquina: filas.filter(r => r.esquina).length,
    avenida_vs_mismo_distrito: efecto(filas, 'avenida', 'esquina', distrito),
    avenida_vs_misma_zona_400m: efecto(filas, 'avenida', 'esquina', zona),
    esquina_vs_misma_zona_400m: efecto(filas, 'esquina', 'avenida', zona)
  };
}
// Casas y terrenos juntos, por distrito (donde hay suficientes en avenida)
const ct = exactos.filter(r => r.tipo === 'casa' || r.tipo === 'terreno');
res.ubicacion.casa_terreno_avenida_por_distrito = {};
[...new Set(ct.map(r => r.key))].forEach(k => {
  const f = ct.filter(r => r.key === k), e = efecto(f, 'avenida', 'esquina', zona);
  if (e.efecto_pct != null) res.ubicacion.casa_terreno_avenida_por_distrito[k.split('|')[0]] = e;
});

const txt = JSON.stringify(res, null, 1);
if (out) { fs.writeFileSync(out, txt); console.log('Resumen guardado en', out); }
console.log(txt);
