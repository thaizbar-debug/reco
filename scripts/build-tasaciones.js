#!/usr/bin/env node
// Regenera los agregados de tasaciones (Vanet Data) con las reglas de
// assets/mercado-reglas.js: distrito + departamento, tipo de inmueble deducido
// de la dirección, sin duplicados, sin predios rústicos (valor por hectárea)
// y sin valores fuera de rango.
//
// Uso:
//   node scripts/build-tasaciones.js <ruta/al/tasaciones_inmuebles_consolidado.xlsx>
//
// El Excel original NO va en el repositorio (la web es pública): se guarda en el
// Drive de ReCo y se pasa su ruta local.
//
// Escribe:
//   data/tasaciones_full.json                 (admin: años con 10+ tasaciones, con cuartiles)
//   data/serie_precios_tasaciones_compact.json (público: años con 20+ tasaciones)
//   index.html → línea `const TASACIONES_HIST=…;` (mismo contenido que el compacto)

const fs = require('fs');
const path = require('path');
const XLSX = require('xlsx');
const M = require('../assets/mercado-reglas.js');

const ROOT = path.join(__dirname, '..');
const SRC = process.argv[2];
if (!SRC) { console.error('Uso: node scripts/build-tasaciones.js <ruta/al/tasaciones_inmuebles_consolidado.xlsx>'); process.exit(1); }
const TIPOS = ['depa', 'casa', 'terreno', 'comercial'];

function leerFilas(file) {
  const wb = XLSX.readFile(file);
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 });
  const head = rows[0].map(h => M.norm(h));
  const col = re => head.findIndex(h => re.test(h));
  const c = { anio: col(/^ano$/), ubic: col(/^ubicacion/), dist: col(/^distrito/), dep: col(/^departamento/), vc: col(/^valor comercial/), vu: col(/^valor unitario/) };
  if (Object.values(c).some(i => i < 0)) throw new Error('Columnas inesperadas en el Excel: ' + rows[0].join(', '));
  return rows.slice(1).filter(r => r && r.length).map(r => ({
    anio: +r[c.anio] || 0, ubicacion: r[c.ubic] || '', distrito: r[c.dist] || '', departamento: r[c.dep] || '',
    vc: +r[c.vc] || 0, vu: +r[c.vu] || 0
  }));
}

const r0 = n => Math.round(n);

function main() {
  const filas = leerFilas(SRC);
  const items = M.limpiarTasaciones(filas);
  const validas = items.filter(i => !i.motivo);

  // Agrupar por distrito → tipo → año
  const G = {};
  validas.forEach(i => {
    const g = G[i.key] || (G[i.key] = { f: i.f, region: i.region, n: 0, tipos: {} });
    g.n++;
    [i.tipo, 'todos'].forEach(t => {
      if (t === 'sin clasificar') return;
      const tt = g.tipos[t] || (g.tipos[t] = {});
      (tt[i.anio] = tt[i.anio] || []).push(i.vu);
    });
  });

  const full = {}, compact = {};
  Object.keys(G).sort().forEach(k => {
    const g = G[k];
    const nombre = M.distNombre(g.f.distrito, g.f.departamento);
    const fullT = {}, compT = {};
    Object.entries(g.tipos).forEach(([t, años]) => {
      Object.keys(años).sort().forEach(y => {
        const s = M.stats(años[y]);
        if (s.raw >= M.MIN_N) (fullT[t] = fullT[t] || {})[y] = { m: r0(s.med), p25: r0(s.p25), p75: r0(s.p75), n: s.raw };
        if (s.raw >= M.MIN_TAS_ANIO) (compT[t] = compT[t] || {})[y] = { m: r0(s.med), n: s.raw };
      });
    });
    if (Object.keys(fullT).length) {
      full[k] = { distrito: nombre, departamento: M.title(M.depNorm(g.f.departamento, g.f.distrito)), region: g.region, n: g.n, tipos: fullT };
    }
    if (Object.keys(compT).length) compact[k] = { d: nombre, r: g.region, n: g.n, t: compT };
  });

  const porAnio = {};
  filas.forEach(f => { const a = porAnio[f.anio] || (porAnio[f.anio] = { filas: 0, con_valor: 0 }); a.filas++; if (f.vu > 0) a.con_valor++; });

  const metadata = {
    fuente: 'Vanet Data — tasaciones_inmuebles_consolidado.xlsx',
    version: 2,
    reglas: 'assets/mercado-reglas.js (limpiarTasaciones)',
    unidad: 'US$/m² — valor unitario de la tasación',
    total_filas: filas.length,
    validas: validas.length,
    excluidas: M.contarMotivos(items),
    por_anio: porAnio,
    tipos: Object.fromEntries(TIPOS.concat('todos').map(t => [t, M.TIPOS_TAS[t]])),
    criterio: `Años con ${M.MIN_N}+ tasaciones (público: ${M.MIN_TAS_ANIO}+). Mediana sin extremos (IQR). Tipo deducido de la dirección; las no clasificadas solo cuentan en "todos".`
  };
  fs.writeFileSync(path.join(ROOT, 'data', 'tasaciones_full.json'), JSON.stringify({ metadata, grupos: full }, null, 1) + '\n');
  const compStr = JSON.stringify(compact);
  fs.writeFileSync(path.join(ROOT, 'data', 'serie_precios_tasaciones_compact.json'), compStr + '\n');

  const idx = path.join(ROOT, 'index.html');
  const html = fs.readFileSync(idx, 'utf8');
  const re = /^const TASACIONES_HIST=.*;$/m;
  if (!re.test(html)) throw new Error('No se encontró la línea const TASACIONES_HIST= en index.html');
  fs.writeFileSync(idx, html.replace(re, () => 'const TASACIONES_HIST=' + compStr + ';'));

  console.log(`Filas: ${filas.length} · válidas: ${validas.length} · distritos: ${Object.keys(full).length} (públicos: ${Object.keys(compact).length})`);
  console.log('Excluidas:', metadata.excluidas);
}

main();
