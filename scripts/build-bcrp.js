#!/usr/bin/env node
// Consolida los precios de departamentos del BCRP (Lima Metropolitana) a partir de
// los archivos oficiales descargados de estadisticas.bcrp.gob.pe:
//   - Base desagregada de venta    (precios-inmobiliarios-bd-desagregada-venta-AAAA-T.xlsx)
//   - Base desagregada de alquiler (precios-inmobiliarios-bd-desagregada-alquiler-AAAA-T.xlsx)
//   - Opcional: carpeta con las series trimestrales "Venta de departamentos por
//     distrito (dólares corrientes por m2)" (Trimestral-*.xlsx). Si se pasa, el
//     script comprueba que sus valores coinciden con la mediana de la base
//     desagregada y usa el valor oficial publicado para esos distritos.
//
// Uso:
//   node scripts/build-bcrp.js <venta.xlsx> <alquiler.xlsx> [carpeta-series]
//
// Escribe data/bcrp_departamentos.json. Las reglas (distritos, rangos, duplicados,
// mínimo de 10 datos) son las de assets/mercado-reglas.js.

const fs = require('fs');
const path = require('path');
const XLSX = require('xlsx');
const M = require('../assets/mercado-reglas.js');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'data', 'bcrp_departamentos.json');
const [VENTA, ALQ, SERIES] = process.argv.slice(2);
if (!VENTA || !ALQ) {
  console.error('Uso: node scripts/build-bcrp.js <venta.xlsx> <alquiler.xlsx> [carpeta-series]');
  process.exit(1);
}

// Rangos para descartar errores de digitación en la base histórica (desde 1998).
// Venta: US$/m² (mismo rango que los cierres SUNARP). Alquiler: S/ por m² al mes.
const RANGO_VENTA = [100, 15000];
const RANGO_ALQ = M.RANGOS.alqM2;
const VENTANA = 4; // trimestres que forman la cifra "último año"

const r0 = n => Math.round(n);
const r2 = n => Math.round(n * 100) / 100;
const qid = (y, t) => `${y}-T${t}`;

function leerBase(file, tipo) {
  const wb = XLSX.readFile(file);
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 });
  const head = rows[0].map(h => M.norm(h || ''));
  const col = re => head.findIndex(h => re.test(h));
  const c = {
    anio: col(/^ano$/), trim: col(/^trimestre$/), usd: col(/dolares corrientes/), pen: col(/soles corrientes/),
    dist: col(/^distrito$/), area: col(/^superficie/), hab: col(/habitaciones/), banos: col(/banos/),
    garaj: col(/garaj|garag/), piso: col(/piso/), vista: col(/vista/), antig: col(/antiguedad/)
  };
  if (Object.values(c).some(i => i < 0)) throw new Error(`Columnas inesperadas en ${tipo}: ${rows[0].join(', ')}`);
  return rows.slice(1).filter(r => r && r[c.anio]).map(r => ({
    y: +r[c.anio], t: +r[c.trim], usd: +r[c.usd], pen: +r[c.pen], dist: String(r[c.dist] || '').trim(),
    area: +r[c.area], firma: [r[c.anio], r[c.trim], r[c.usd], M.distNorm(r[c.dist]), r[c.area], r[c.hab], r[c.banos], r[c.garaj], r[c.piso], r[c.vista], r[c.antig]].join('|')
  }));
}

// Series trimestrales oficiales: { 'miraflores|lima': { codigo, nombre, q: {'2026-T3': 2561.87} } }
function leerSeries(dir) {
  const out = {};
  if (!dir) return out;
  fs.readdirSync(dir).filter(f => /\.xlsx$/i.test(f)).forEach(f => {
    const wb = XLSX.readFile(path.join(dir, f));
    if (!wb.Sheets.Metadatos || !wb.Sheets.Trimestrales) return;
    const meta = Object.fromEntries(XLSX.utils.sheet_to_json(wb.Sheets.Metadatos, { header: 1 }).filter(r => r[0]).map(r => [r[0], r[1]]));
    if (!/venta de departamentos por distrito/i.test(meta['Grupo de serie'] || '')) return;
    const nombre = String(meta['Nombre de serie'] || '').trim();
    const key = M.distKey(nombre, 'Lima');
    const q = {};
    XLSX.utils.sheet_to_json(wb.Sheets.Trimestrales, { header: 1 }).slice(2).forEach(([p, v]) => {
      const m = /^T([1-4])(\d{2})$/.exec(String(p || ''));
      if (m && typeof v === 'number' && v > 0) q[qid(2000 + +m[2], +m[1])] = v;
    });
    out[key] = { codigo: meta['Código de serie'], nombre, actualizado: meta['Fecha de actualización'], q };
  });
  return out;
}

function limpiar(filas, tipo) {
  const vistos = new Set();
  const motivos = {};
  const ok = [];
  const excl = m => { motivos[m] = (motivos[m] || 0) + 1; };
  filas.forEach(f => {
    if (!f.dist) return excl('sin distrito');
    const key = M.distKey(f.dist, 'Lima');
    if (M.region(M.depNorm('Lima', f.dist), f.dist) !== M.LIMA_METRO) return excl('fuera de Lima Metropolitana');
    if (!(f.area > 0) || !(f.usd > 0)) return excl('sin precio o área');
    if (vistos.has(f.firma)) return excl('duplicado');
    vistos.add(f.firma);
    if (tipo === 'venta') {
      const m2 = f.usd / f.area;
      if (m2 < RANGO_VENTA[0] || m2 > RANGO_VENTA[1]) return excl('precio por m² fuera de rango');
      ok.push({ key, dist: f.dist, q: qid(f.y, f.t), y: f.y, usd: m2 });
    } else {
      const pen = f.pen / f.area;
      if (pen < RANGO_ALQ[0] || pen > RANGO_ALQ[1]) return excl('alquiler por m² fuera de rango');
      ok.push({ key, dist: f.dist, q: qid(f.y, f.t), y: f.y, usd: f.usd / f.area, pen });
    }
  });
  return { ok, motivos, total: filas.length };
}

const ordQ = a => a.sort((x, y) => x.localeCompare(y, 'en', { numeric: true }));

function agrupar(items, campo) {
  const G = {};
  items.forEach(i => { ((G[i.q] = G[i.q] || [])).push(i[campo]); });
  return G;
}

function serieTrimestral(items, campo, dec) {
  const out = {};
  const G = agrupar(items, campo);
  ordQ(Object.keys(G)).forEach(q => {
    const s = M.stats(G[q]);
    if (s.ok) out[q] = { m: dec(s.med), n: s.raw };
  });
  return out;
}

function ventana(items, qs, campo) {
  const set = new Set(qs);
  return M.stats(items.filter(i => set.has(i.q)).map(i => i[campo]));
}

function main() {
  const venta = limpiar(leerBase(VENTA, 'venta'), 'venta');
  const alq = limpiar(leerBase(ALQ, 'alquiler'), 'alquiler');
  const series = leerSeries(SERIES);

  const todosQ = ordQ([...new Set(venta.ok.map(i => i.q).concat(alq.ok.map(i => i.q)))]);
  const ultQ = todosQ.slice(-VENTANA);

  // Control: la serie oficial debe ser la mediana de la base desagregada (sin limpiar).
  const control = { comparados: 0, iguales: 0, max_dif_pct: 0 };
  if (Object.keys(series).length) {
    const brutos = {};
    leerBase(VENTA, 'venta').forEach(f => {
      if (f.area > 0) (brutos[M.distKey(f.dist, 'Lima') + '#' + qid(f.y, f.t)] = brutos[M.distKey(f.dist, 'Lima') + '#' + qid(f.y, f.t)] || []).push(f.usd / f.area);
    });
    Object.entries(series).forEach(([k, s]) => Object.entries(s.q).forEach(([q, v]) => {
      const b = brutos[k + '#' + q];
      if (!b) return;
      const d = Math.abs(M.quantile(b.slice().sort((x, y) => x - y), .5) / v - 1) * 100;
      control.comparados++;
      if (d < 0.1) control.iguales++;
      control.max_dif_pct = Math.max(control.max_dif_pct, r2(d));
    }));
  }

  // Año completo: mediana de todos los avisos del año (no promedio de trimestres).
  // En alquiler la variación se mide en S/ (la moneda en que se publica).
  // "trimestres" dice cuántos trimestres tiene el año (el año en curso puede estar incompleto).
  const anual = (items, campo, dec) => {
    const G = {};
    items.forEach(i => (G[i.y] = G[i.y] || []).push(i));
    const out = {};
    Object.keys(G).sort().forEach(y => {
      const s = M.stats(G[y].map(i => i[campo]));
      if (!s.ok) return;
      const ts = new Set(G[y].map(i => i.q.slice(-1)));
      out[y] = { m: dec(s.med), p25: dec(s.p25), p75: dec(s.p75), n: s.raw, trimestres: ts.size };
      const pen = G[y][0].pen != null;
      if (pen) { const sp = M.stats(G[y].map(i => i.pen)); Object.assign(out[y], { pen: r2(sp.med), pen25: r2(sp.p25), pen75: r2(sp.p75) }); }
      // Variación anual con los mismos trimestres del año anterior (el año en curso
      // puede tener solo T1–T3: se compara con T1–T3 del año anterior).
      const prev = (G[+y - 1] || []).filter(i => ts.has(i.q.slice(-1)));
      const sp = M.stats(prev.map(i => i[pen ? 'pen' : campo]));
      if (sp.ok) out[y].var = r2(((pen ? out[y].pen : s.med) / sp.med - 1) * 100);
    });
    return out;
  };

  const keys = [...new Set(venta.ok.map(i => i.key).concat(alq.ok.map(i => i.key)))].sort();
  const distritos = {};
  keys.forEach(k => {
    const v = venta.ok.filter(i => i.key === k), a = alq.ok.filter(i => i.key === k);
    const of = series[k];
    const vq = serieTrimestral(v, 'usd', r0);
    if (of) Object.entries(of.q).forEach(([q, val]) => { vq[q] = { m: r0(val), n: (vq[q] || {}).n || 0, oficial: 1 }; });
    const aq = serieTrimestral(a, 'usd', r2);
    const apq = serieTrimestral(a, 'pen', r2);
    Object.keys(aq).forEach(q => { aq[q].pen = (apq[q] || {}).m; });
    const vu = ventana(v, ultQ, 'usd'), au = ventana(a, ultQ, 'usd'), ap = ventana(a, ultQ, 'pen');
    const ultimo = {};
    if (vu.ok) ultimo.venta = { m: r0(vu.med), p25: r0(vu.p25), p75: r0(vu.p75), n: vu.raw };
    if (au.ok) ultimo.alquiler = { m: r2(au.med), p25: r2(au.p25), p75: r2(au.p75), pen: r2(ap.med), n: au.raw };
    if (ultimo.venta && ultimo.alquiler) ultimo.rent = r2(ultimo.alquiler.m * 12 / ultimo.venta.m * 100);
    if (!Object.keys(vq).length && !Object.keys(aq).length) return;
    distritos[k] = {
      d: M.distNombre(k.split('|')[0], k.split('|')[1]),
      serie_oficial: of ? of.codigo : null,
      n_venta: v.length, n_alquiler: a.length,
      ultimo, venta: vq, alquiler: aq,
      venta_anual: anual(v, 'usd', r0), alquiler_anual: anual(a, 'usd', r2)
    };
  });

  // Lima Metropolitana (todos los distritos de la base juntos)
  const lvu = ventana(venta.ok, ultQ, 'usd'), lau = ventana(alq.ok, ultQ, 'usd'), lap = ventana(alq.ok, ultQ, 'pen');
  // Promedio simple de las medianas oficiales por distrito (igual al "Promedio" de las
  // Notas de Estudios del BCRP).
  const oficiales = Object.keys(series).filter(k => distritos[k]);
  const promedio = {};
  ordQ([...new Set(oficiales.flatMap(k => Object.keys(series[k].q)))]).forEach(q => {
    const vs = oficiales.map(k => distritos[k].venta[q]).filter(Boolean).map(x => x.m);
    if (vs.length) promedio[q] = { m: r0(vs.reduce((a, b) => a + b, 0) / vs.length), distritos: vs.length };
  });

  // Notas de Estudios del BCRP (data/bcrp_notas_estudios.json, de scripts/extraer-notas-bcrp.py):
  // índice ponderado oficial, PER y alquiler anual por distrito tal como los publica el BCRP.
  const NOTAS_FILE = path.join(ROOT, 'data', 'bcrp_notas_estudios.json');
  const notas = fs.existsSync(NOTAS_FILE) ? JSON.parse(fs.readFileSync(NOTAS_FILE, 'utf8')) : null;
  const difNotas = [];
  if (notas) {
    Object.entries(notas.distritos).forEach(([nombre, t]) => {
      if (nombre === 'Promedio') return;
      const k = M.distKey(nombre, 'Lima');
      const d = distritos[k];
      if (!d) return;
      d.per_oficial = t.per || {};
      d.alquiler_anual_oficial = t.alquiler_anual || {};
      // Control: el precio de venta de la nota debe coincidir con la serie oficial.
      Object.entries(t.venta || {}).forEach(([q, v]) => {
        const s = d.venta[q];
        if (s && Math.abs(s.m / v - 1) > 0.01) difNotas.push({ distrito: d.d, trimestre: q, nota: v, serie: s.m });
      });
    });
  }
  const lima = {
    distritos: Object.keys(distritos).length,
    distritos_oficiales: oficiales.map(k => distritos[k].d),
    promedio_simple_12: promedio,
    indice_oficial: notas ? notas.agregado : null,
    per_oficial: notas ? (notas.distritos.Promedio || {}).per || {} : {},
    alquiler_anual_oficial: notas ? (notas.distritos.Promedio || {}).alquiler_anual || {} : {},
    ultimo: {
      venta: { m: r0(lvu.med), p25: r0(lvu.p25), p75: r0(lvu.p75), n: lvu.raw },
      alquiler: { m: r2(lau.med), p25: r2(lau.p25), p75: r2(lau.p75), pen: r2(lap.med), n: lau.raw },
      rent: r2(lau.med * 12 / lvu.med * 100)
    },
    venta: serieTrimestral(venta.ok, 'usd', r0),
    alquiler: serieTrimestral(alq.ok, 'usd', r2),
    venta_anual: anual(venta.ok, 'usd', r0),
    alquiler_anual: anual(alq.ok, 'usd', r2)
  };

  const out = {
    metadata: {
      fuente: 'BCRP — Banco Central de Reserva del Perú, Departamento de Estadísticas de Precios',
      url: 'https://estadisticas.bcrp.gob.pe',
      archivos: [path.basename(VENTA), path.basename(ALQ)].concat(Object.values(series).map(s => `${s.codigo} (${s.nombre})`)),
      que_mide: 'Precios de oferta (avisos) de departamentos recopilados por el BCRP en distritos de Lima Metropolitana. Venta en US$ por m²; alquiler mensual en US$ y S/ por m².',
      cobertura: `${keys.length} distritos de Lima Metropolitana (incluye Callao). Venta desde ${todosQ[0]}, alquiler desde ${ordQ(alq.ok.map(i => i.q))[0]}.`,
      ultimo_trimestre: todosQ[todosQ.length - 1],
      ventana_ultimo: `${ultQ[0]} a ${ultQ[ultQ.length - 1]}`,
      metodologia: 'Mediana del precio por m² por distrito y trimestre (lo mismo que publica el BCRP en sus series). Para los distritos con serie oficial se usa el valor publicado; para los demás, la mediana se calcula con la base desagregada. Solo se publican medianas con 10 o más datos. Se excluyen avisos repetidos y valores fuera de rango.',
      reglas: 'assets/mercado-reglas.js',
      series_oficiales: Object.values(series).map(s => s.codigo).sort(),
      control_series: control,
      notas_estudios: notas ? {
        archivo: 'data/bcrp_notas_estudios.json',
        notas: notas.metadata.notas_usadas.length,
        diferencias_con_series: difNotas,
        criterio: 'Si una nota difiere más de 1% de la serie oficial, se usa la serie (que coincide con la base desagregada).'
      } : null,
      venta: { filas: venta.total, validas: venta.ok.length, excluidas: venta.motivos },
      alquiler: { filas: alq.total, validas: alq.ok.length, excluidas: alq.motivos },
      generado: new Date().toISOString().slice(0, 10)
    },
    lima,
    distritos
  };
  fs.writeFileSync(OUT, JSON.stringify(out) + '\n');
  console.log(`OK ${path.relative(ROOT, OUT)} · ${keys.length} distritos · último ${out.metadata.ultimo_trimestre}`);
  console.log('venta', out.metadata.venta, '\nalquiler', out.metadata.alquiler, '\ncontrol series', control);
  console.log('Lima Metropolitana último año', lima.ultimo);
}

main();
