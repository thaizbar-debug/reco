#!/usr/bin/env node
// Valorizador · Fase 0 — tabla única de entrenamiento (departamentos, Lima Metropolitana).
//
// Junta, con las mismas reglas de limpieza que el resto de la plataforma
// (assets/mercado-reglas.js):
//   · BCRP: base desagregada oficial de avisos de venta (con área, dormitorios, baños,
//     cocheras, piso, vista y antigüedad). Precio de OFERTA.
//   · ReCo: avisos de venta publicados en ReCo (data/properties.json y, si hay
//     credenciales, publicaciones aprobadas de usuarios). Precio de OFERTA.
//   · SUNARP: históricos de compraventa (precio de CIERRE). Solo para medir y ajustar
//     la diferencia oferta → cierre; nunca se mezcla con la oferta al entrenar.
//   · Tasaciones (Vanet): valor unitario de perito (precio de TASACIÓN). Otro tipo de
//     precio: se marca aparte y se usa para medir la diferencia con la oferta y el peso
//     de la ubicación (avenida, esquina), que viene en la dirección tasada.
//
// Ubicación: "avenida" y "esquina" se leen de la dirección (tasaciones, avisos de ReCo)
// o de las etiquetas del aviso. La base del BCRP no trae dirección: queda sin dato.
//
// La tabla contiene datos protegidos (precios de SUNARP): NUNCA se guarda en el
// repositorio. Se escribe fuera de él (carpeta temporal o almacenamiento privado).
//
// Uso:
//   node scripts/valorizador/tabla.js --bcrp <bd-desagregada-venta.xlsx> [--hist <historicos.json>] [--tas <tasaciones.xlsx>] --out <tabla.csv>

const fs = require('fs');
const path = require('path');
const XLSX = require('xlsx');
const M = require('../../assets/mercado-reglas.js');

const ROOT = path.join(__dirname, '..', '..');
const arg = k => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : ''; };
const BCRP = arg('bcrp'), HIST = arg('hist'), TAS = arg('tas'), OUT = arg('out');
// --bcrp es opcional: sin él la tabla solo trae los avisos de ReCo (y lo demás que se pase),
// útil en Cloud Shell para indice-zona.py, que solo necesita los avisos con coordenadas.
if (!OUT) { console.error('Uso: tabla.js [--bcrp <venta.xlsx>] [--hist <historicos.json>] [--tas <tasaciones.xlsx>] --out <tabla.csv>'); process.exit(1); }
if (path.resolve(OUT).startsWith(path.resolve(ROOT) + path.sep)) {
  console.error('La tabla tiene precios protegidos: escríbela fuera del repositorio.'); process.exit(1);
}

// Características extra: solo las traen los avisos de ReCo (el BCRP no las tiene). Se usan para
// medir, con precios reales, cuánto suma cada una sobre el modelo base (caracteristicas.py).
const CARACT = {
  c_terraza: /^terraza$/, c_balcon: /^balcon$/, c_jardin: /^jardin$/, c_piscina: /^piscina$/, c_gimnasio: /^gimnasio$/,
  c_servicio: /^(cuarto|bano) de servicio$/, c_deposito: /^deposito$/, c_vista_mar: /^vista al mar$/, c_vista_parque: /^vista a parque$/,
  c_conserje: /^(conserje|recepcion)$/, c_parrilla: /^zona de parrilla/, c_aire: /^aire acondicionado$/, c_walkin: /^walk-in closet$/,
  c_lavanderia: /^area de lavanderia$/, c_ascensor: /^ascensor$/
};
const COLS = ['fuente', 'precio_tipo', 'key', 'distrito', 'anio', 'trim', 't', 'area', 'dorm', 'banos', 'cochera', 'piso', 'vista', 'antig', 'avenida', 'esquina', 'lat', 'lng',
  'pisos_edif', 'estreno', ...Object.keys(CARACT), 'usd_m2'];
const num = v => (v === '' || v == null || !isFinite(+v) ? null : +v);
const t = (y, q) => +(y + (q - 1) / 4).toFixed(2);
const limaMetro = (dist, dep) => M.region(dep, dist) === M.LIMA_METRO;
// Ubicación leída de una dirección: 1 = sí, 0 = no, null = sin dirección.
const RE_AV = /(?:^|[\s,(:])(?:av|avda|avenida)\b/, RE_ESQ = /esquina|\besq\b|interseccion|cruce de/;
function ubicacion(texto) {
  const u = M.norm(texto);
  return u ? { avenida: RE_AV.test(u) ? 1 : 0, esquina: RE_ESQ.test(u) ? 1 : 0 } : { avenida: null, esquina: null };
}
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'setiembre', 'octubre', 'noviembre', 'diciembre'];

// ── BCRP ──────────────────────────────────────────────────────────────
function bcrp(file) {
  if (!file) return { out: [], excl: {} };
  const wb = XLSX.readFile(file);
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 });
  const head = rows[0].map(h => M.norm(h || ''));
  const col = re => head.findIndex(h => re.test(h));
  const c = {
    anio: col(/^ano$/), trim: col(/^trimestre$/), usd: col(/dolares corrientes/), dist: col(/^distrito$/), area: col(/^superficie/),
    hab: col(/habitaciones/), banos: col(/banos/), garaj: col(/garaj|garag/), piso: col(/piso/), vista: col(/vista/), antig: col(/antiguedad/)
  };
  if (Object.values(c).some(i => i < 0)) throw new Error('Columnas inesperadas en la base del BCRP: ' + rows[0].join(', '));
  const vistos = new Set(), out = [], excl = {};
  const no = m => { excl[m] = (excl[m] || 0) + 1; };
  rows.slice(1).forEach(r => {
    if (!r || !r[c.anio]) return;
    const dist = String(r[c.dist] || '').trim();
    if (!dist || !limaMetro(dist, 'Lima')) return no('fuera de Lima Metropolitana');
    const firma = [c.anio, c.trim, c.usd, c.area, c.hab, c.banos, c.garaj, c.piso, c.vista, c.antig].map(i => r[i]).concat(M.distNorm(dist)).join('|');
    if (vistos.has(firma)) return no('duplicado');
    vistos.add(firma);
    const area = num(r[c.area]), usd = num(r[c.usd]);
    if (!(area >= 20 && area <= 1000)) return no('área no válida');
    if (!(usd >= 10000)) return no('precio muy bajo');
    const m2 = usd / area;
    if (m2 < 300 || m2 > 15000) return no('precio por m² fuera de rango');
    const y = +r[c.anio], q = +r[c.trim];
    const piso = num(r[c.piso]), vista = num(r[c.vista]), antig = num(r[c.antig]);
    out.push({
      fuente: 'BCRP', precio_tipo: 'oferta', key: M.distKey(dist, 'Lima'), distrito: M.distNombre(dist, 'Lima'), anio: y, trim: q, t: t(y, q),
      area, dorm: num(r[c.hab]), banos: num(r[c.banos]), cochera: num(r[c.garaj]),
      // En la base, piso 0 = sin dato (desde 2023 casi todas las filas vienen en 0).
      piso: piso > 0 ? piso : null, vista: vista === 0 || vista === 1 ? vista : null,
      antig: antig != null && antig >= 0 && antig <= 100 ? antig : null, avenida: null, esquina: null, lat: null, lng: null, usd_m2: +m2.toFixed(2)
    });
  });
  return { out, excl };
}

// ── ReCo ──────────────────────────────────────────────────────────────
async function reco() {
  const { loadStatic, loadPublications } = require('../seo/data');
  const tc = +((JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'tc_pen_usd_bcrp.json'), 'utf8')).ultimo || {}).valor) || 3.75;
  const pubs = loadStatic().concat(await loadPublications());
  const out = [], excl = {};
  M.limpiarOferta(pubs, tc).forEach(o => {
    const p = o.p;
    if (o.op !== 'Venta' || o.tipo !== 'depa') return;
    if (o.motivo) { excl[o.motivo] = (excl[o.motivo] || 0) + 1; return; }
    if (o.region !== M.LIMA_METRO) { excl['fuera de Lima Metropolitana'] = (excl['fuera de Lima Metropolitana'] || 0) + 1; return; }
    const f = String(p.publishedAt || p.listedAt || p.date || '').match(/^(\d{4})-(\d{2})/);
    const y = f ? +f[1] : new Date().getFullYear(), q = f ? Math.ceil(+f[2] / 3) : Math.ceil((new Date().getMonth() + 1) / 3);
    const feats = (p.features || []).map(M.norm);
    const ub = ubicacion(p.address);
    if (feats.includes('avenida')) ub.avenida = 1;
    out.push({
      fuente: 'ReCo', precio_tipo: 'oferta', key: o.key, distrito: M.distNombre(p.district, p.department), anio: y, trim: q, t: t(y, q),
      area: +p.area, dorm: p.beds > 0 ? +p.beds : null, banos: p.baths > 0 ? +p.baths : null, cochera: p.park != null ? +p.park : null,
      piso: p.floor > 0 ? +p.floor : null, vista: feats.some(x => /^vista a /.test(x)) ? 1 : null,
      antig: p.age != null && p.age >= 0 && p.age <= 100 ? +p.age : null, ...ub, lat: num(p.lat), lng: num(p.lng),
      pisos_edif: p.floors > 0 ? +p.floors : null, estreno: p.isNew ? 1 : 0,
      ...Object.fromEntries(Object.entries(CARACT).map(([k, re]) => [k, feats.some(x => re.test(x)) ? 1 : 0])),
      usd_m2: +o.m2.toFixed(2)
    });
  });
  return { out, excl };
}

// ── SUNARP (cierres) ──────────────────────────────────────────────────
function sunarp(file) {
  if (!file) return { out: [], excl: {} };
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  const recs = Array.isArray(j) ? j : j.historicos || [];
  const out = [], excl = {};
  M.limpiarCierres(recs).forEach(o => {
    const r = o.r;
    if (o.tipo !== 'depa') return;
    if (o.motivo || !(o.m2 > 0)) { const m = o.motivo || 'sin precio por m²'; excl[m] = (excl[m] || 0) + 1; return; }
    if (o.region !== M.LIMA_METRO) { excl['fuera de Lima Metropolitana'] = (excl['fuera de Lima Metropolitana'] || 0) + 1; return; }
    const mes = MESES.indexOf(M.norm(String(r.fecha_venta || '').split(' ')[0])) + 1;
    const q = mes > 0 ? Math.ceil(mes / 3) : 2;
    out.push({
      fuente: 'SUNARP', precio_tipo: 'cierre', key: o.key, distrito: M.distNombre(r.distrito, r.departamento), anio: o.anio, trim: q, t: t(o.anio, q),
      area: +r.area_techada > 0 ? +r.area_techada : +r.area, dorm: null, banos: null, cochera: r.estacionamientos != null ? +r.estacionamientos : null,
      piso: null, vista: null, antig: r.antiguedad != null && r.antiguedad >= 0 && r.antiguedad <= 100 ? +r.antiguedad : null, ...ubicacion(r.direccion),
      lat: num(r.lat), lng: num(r.lng), usd_m2: +o.m2.toFixed(2)
    });
  });
  return { out, excl };
}

// ── Tasaciones (Vanet) ────────────────────────────────────────────────
// El Excel trae valor comercial y valor unitario: área ≈ comercial ÷ unitario.
function tasaciones(file) {
  if (!file) return { out: [], excl: {} };
  const wb = XLSX.readFile(file);
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 });
  const head = rows[0].map(h => M.norm(h || ''));
  const col = re => head.findIndex(h => re.test(h));
  const c = { anio: col(/^ano$/), ubic: col(/^ubicacion/), dist: col(/^distrito/), dep: col(/^departamento/), vc: col(/^valor comercial/), vu: col(/^valor unitario/) };
  if (Object.values(c).some(i => i < 0)) throw new Error('Columnas inesperadas en las tasaciones: ' + rows[0].join(', '));
  const filas = rows.slice(1).filter(r => r && r.length).map(r => ({ anio: +r[c.anio] || 0, ubicacion: r[c.ubic] || '', distrito: r[c.dist] || '', departamento: r[c.dep] || '', vc: +r[c.vc] || 0, vu: +r[c.vu] || 0 }));
  const out = [], excl = {};
  const no = m => { excl[m] = (excl[m] || 0) + 1; };
  M.limpiarTasaciones(filas).forEach(o => {
    if (o.motivo) return no(o.motivo);
    if (o.tipo !== 'depa') return no('otro tipo de inmueble');
    if (o.region !== M.LIMA_METRO) return no('fuera de Lima Metropolitana');
    const area = o.f.vc > 0 ? o.f.vc / o.vu : 0;
    out.push({
      fuente: 'Tasación', precio_tipo: 'tasacion', key: o.key, distrito: M.distNombre(o.f.distrito, o.f.departamento), anio: o.anio, trim: 2, t: t(o.anio, 2),
      area: area >= 20 && area <= 1000 ? +area.toFixed(1) : null, dorm: null, banos: null, cochera: null, piso: null, vista: null, antig: null,
      ...ubicacion(o.f.ubicacion), lat: null, lng: null, usd_m2: o.vu
    });
  });
  return { out, excl };
}

(async () => {
  const b = bcrp(BCRP), r = await reco(), s = sunarp(HIST), z = tasaciones(TAS);
  const rows = [...b.out, ...r.out, ...s.out, ...z.out];
  const csv = v => (v == null ? '' : /[",\n]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v));
  fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
  fs.writeFileSync(OUT, COLS.join(',') + '\n' + rows.map(x => COLS.map(k => csv(x[k])).join(',')).join('\n') + '\n');
  const resumen = { BCRP: { filas: b.out.length, excluidas: b.excl }, ReCo: { filas: r.out.length, excluidas: r.excl }, SUNARP: { filas: s.out.length, excluidas: s.excl }, Tasaciones: { filas: z.out.length, excluidas: z.excl } };
  fs.writeFileSync(OUT.replace(/\.csv$/, '') + '.resumen.json', JSON.stringify(resumen, null, 2));
  console.log(JSON.stringify(resumen, null, 2));
})().catch(e => { console.error(e); process.exit(1); });
