#!/usr/bin/env node
// Consolidado de precios de OFERTA de departamentos por distrito y año
// → data/mercado_consolidado.json (lo leen index.html, admin.html y las páginas
// "Precio del m²").
//
// Fuentes (todas de oferta, mismo tipo de precio, comparadas dentro del mismo año):
//   · BCRP: base desagregada de avisos (data/bcrp_departamentos.json, de build-bcrp.js).
//   · ReCo: avisos de Comprar/Alquilar (data/properties.json y, si hay credenciales,
//     publicaciones aprobadas de usuarios). Año = fecha de publicación.
//   · Urbania (data/urbania_index.json): solo control, no entra al valor.
// Las reglas (mínimo de datos, atípicas, pesos) son RecoMercado.consolidar en
// assets/mercado-reglas.js. Los cierres SUNARP y las tasaciones NO se mezclan con
// la oferta: el admin los compara aparte, año por año.
//
// Uso: node scripts/build-mercado-consolidado.js
// (build-seo-pages.js lo llama con los mismos avisos que usa para las páginas).

const fs = require('fs');
const path = require('path');
const M = require('../assets/mercado-reglas.js');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'data', 'mercado_consolidado.json');
const DESDE = 2010; // primer año con tipo de cambio mensual del BCRP en data/tc_pen_usd_bcrp.json
const leer = f => JSON.parse(fs.readFileSync(path.join(ROOT, 'data', f), 'utf8'));
const r0 = n => Math.round(n);
const r2 = n => Math.round(n * 100) / 100;

// Año del aviso: fecha de publicación; un aviso aprobado sin fecha es oferta de hoy
// (mismo criterio que el admin).
function anioDe(p) {
  const m = String(p.date || p.publishedAt || p.listedAt || '').match(/^(\d{4})/);
  return m ? +m[1] : new Date().getFullYear();
}

// ReCo: medianas por clave (distrito|departamento o región) y año.
function recoPorAnio(listings, tc) {
  const V = {}, A = {};
  const push = (G, k, y, v) => { ((G[k] = G[k] || {})[y] = G[k][y] || []).push(v); };
  M.limpiarOferta(listings, tc).forEach(o => {
    if (o.motivo || o.tipo !== 'depa' || !(o.m2 > 0)) return;
    const y = anioDe(o.p);
    const G = o.op === 'Venta' ? V : o.op === 'Alquiler' ? A : null;
    if (!G) return;
    push(G, o.key, y, o.m2);
    if (o.region === M.LIMA_METRO) push(G, M.LIMA_METRO, y, o.m2);
  });
  const st = G => Object.fromEntries(Object.entries(G).map(([k, ys]) => [k, Object.fromEntries(Object.entries(ys).map(([y, v]) => { const s = M.stats(v); return [y, { m: s.med, p25: s.p25, p75: s.p75, n: s.n, raw: s.raw }]; }))]));
  return { venta: st(V), alquiler: st(A) };
}

const limpiarFuentes = fs => fs.map(f => {
  const o = { fuente: f.fuente, m: f.fuente === 'Urbania' || f.m >= 100 ? r0(f.m) : r2(f.m), n: f.n, usado: f.usado };
  if (f.p25 > 0) { o.p25 = o.m >= 100 ? r0(f.p25) : r2(f.p25); o.p75 = o.m >= 100 ? r0(f.p75) : r2(f.p75); }
  if (f.motivo) o.motivo = f.motivo;
  return o;
});

// Una serie anual consolidada a partir de { año: [fuentes] }.
function serie(porAnio, varBcrp) {
  const out = {};
  Object.keys(porAnio).sort().forEach(y => {
    const c = M.consolidar(porAnio[y]);
    if (!c) return;
    const rd = v => (c.m >= 100 ? r0(v) : r2(v));
    const o = { m: rd(c.m), n: c.n, fuentes: limpiarFuentes(c.fuentes) };
    if (c.p25 != null) { o.p25 = rd(c.p25); o.p75 = rd(c.p75); }
    if (c.alerta) o.alerta = c.alerta;
    const b = c.fuentes.find(f => f.fuente === 'BCRP' && f.usado);
    if (b && varBcrp[y] != null) o.var = varBcrp[y];
    out[y] = o;
  });
  return out;
}

function buildConsolidado(listings) {
  const bcrp = leer('bcrp_departamentos.json');
  const urb = leer('urbania_index.json');
  const tc = leer('tc_pen_usd_bcrp.json');
  const tcHoy = +((tc.ultimo || {}).valor) || 3.75;
  const tcAnio = y => tc.anual[y] || tcHoy;
  const tcUrb = tc.mensual[urb.metadata.periodo];
  const yUrb = urb.metadata.periodo.slice(0, 4);
  const reco = recoPorAnio(listings || [], tcHoy);

  function armar(key, b, u) {
    const V = {}, A = {}, varV = {}, varA = {};
    const add = (G, y, f) => { if (+y >= DESDE) (G[y] = G[y] || []).push(f); };
    Object.entries((b && b.venta_anual) || {}).forEach(([y, v]) => { add(V, y, { fuente: 'BCRP', m: v.m, p25: v.p25, p75: v.p75, n: v.n }); if (v.var != null) varV[y] = v.var; });
    Object.entries((b && b.alquiler_anual) || {}).forEach(([y, v]) => { if (v.pen) add(A, y, { fuente: 'BCRP', m: v.pen, p25: v.pen25, p75: v.pen75, n: v.n }); if (v.var != null) varA[y] = v.var; });
    Object.entries(reco.venta[key] || {}).forEach(([y, v]) => add(V, y, { fuente: 'ReCo', m: v.m, p25: v.p25, p75: v.p75, n: v.n }));
    Object.entries(reco.alquiler[key] || {}).forEach(([y, v]) => add(A, y, { fuente: 'ReCo', m: v.m, p25: v.p25, p75: v.p75, n: v.n }));
    if (u && tcUrb) {
      if (u.venta_pen_m2 && V[yUrb]) V[yUrb].push({ fuente: 'Urbania', m: u.venta_pen_m2 / tcUrb, control: true });
      if (u.alquiler_pen_100m2 && A[yUrb]) A[yUrb].push({ fuente: 'Urbania', m: u.alquiler_pen_100m2 / 100, control: true });
    }
    const venta = serie(V, varV), alquiler = serie(A, varA);
    // Rentabilidad bruta del año: alquiler y venta consolidados del MISMO año.
    const rent = {};
    Object.keys(venta).forEach(y => { if (alquiler[y]) rent[y] = r2(M.rentabilidad(alquiler[y].m, venta[y].m, tcAnio(y))); });
    return { venta, alquiler, rent };
  }

  const distritos = {};
  const keys = new Set([...Object.keys(bcrp.distritos), ...Object.keys(reco.venta), ...Object.keys(reco.alquiler)]);
  keys.forEach(k => {
    if (k === M.LIMA_METRO || !k.includes('|')) return;
    const [d, p] = k.split('|');
    const s = armar(k, bcrp.distritos[k], urb.distritos[k]);
    if (!Object.keys(s.venta).length && !Object.keys(s.alquiler).length) return;
    distritos[k] = { d: M.distNombre(d, p), region: M.region(p, d), ...s };
  });
  const lima = armar(M.LIMA_METRO, bcrp.lima, urb.lima);
  const anios = Object.keys(lima.venta).sort();

  return {
    metadata: {
      que_es: 'Precio de oferta (avisos) de departamentos por año: venta en US$ por m² y alquiler en S/ por m² al mes. Cada año junta las fuentes de oferta de ese mismo año.',
      fuentes: {
        BCRP: `${bcrp.metadata.fuente}. Base desagregada de avisos, ${bcrp.metadata.cobertura}`,
        ReCo: 'Avisos de departamentos publicados en ReCo (inventario de Equipo Reco y publicaciones aprobadas de usuarios). Año = fecha de publicación.',
        Urbania: `${urb.metadata.fuente} (${urb.metadata.periodo}). ${urb.metadata.uso}`
      },
      reglas: `Solo fuentes con ${M.MIN_N} o más datos. Con 3 o más fuentes se descarta la que se aleja más de ${M.CONS.tol * 100}% de la mediana de las fuentes; con 2 que difieren más de ${M.CONS.tol * 100}% se usa la de más datos y queda una alerta. Valor = promedio ponderado por datos (tope ${M.CONS.pesoMax} por fuente). Rango habitual = cuartiles 25 y 75 de los avisos (la mitad central), combinados con los mismos pesos. Urbania solo controla. La variación anual es la del BCRP comparando los mismos trimestres. Rentabilidad = alquiler anual ÷ precio de venta del mismo año (tipo de cambio promedio del año, BCRP).`,
      no_incluye: 'Cierres SUNARP y tasaciones: son precios de otra naturaleza (negociados o de perito, y con fecha anterior) y no se mezclan con la oferta.',
      bcrp_ultimo_trimestre: bcrp.metadata.ultimo_trimestre,
      anio_actual: anios[anios.length - 1],
      tc_actual: tcHoy,
      reglas_codigo: 'assets/mercado-reglas.js (RecoMercado.consolidar)',
      generado: new Date().toISOString().slice(0, 10)
    },
    lima,
    distritos
  };
}

if (require.main === module) {
  (async () => {
    const { loadStatic, loadPublications } = require('./seo/data');
    const listings = loadStatic().concat(await loadPublications());
    const out = buildConsolidado(listings);
    fs.writeFileSync(OUT, JSON.stringify(out) + '\n');
    const y = out.metadata.anio_actual;
    console.log(`OK ${path.relative(ROOT, OUT)} · ${Object.keys(out.distritos).length} distritos · año actual ${y}`);
    console.log('Lima Metropolitana', y, JSON.stringify(out.lima.venta[y]), JSON.stringify(out.lima.alquiler[y]), out.lima.rent[y]);
  })().catch(e => { console.error(e); process.exit(1); });
}

module.exports = { buildConsolidado, OUT };
