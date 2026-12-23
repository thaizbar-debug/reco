// assets/mercado-reglas.js: reglas de limpieza compartidas por admin.html,
// index.html y las páginas públicas (scripts/seo). Se prueban en Node.
const { test, expect } = require('@playwright/test');
const M = require('../assets/mercado-reglas.js');

test('regiones: Lima Metropolitana = provincia de Lima + Callao; el resto por departamento', () => {
  expect(M.region('Lima', 'Miraflores')).toBe('Lima Metropolitana');
  expect(M.region('Callao', 'Bellavista')).toBe('Lima Metropolitana');
  expect(M.region('Lima', 'Ventanilla')).toBe('Lima Metropolitana');   // distrito del Callao con "Lima"
  expect(M.region('Lima', 'Chilca')).toBe('Lima Provincias');           // Cañete
  expect(M.region('Arequipa', 'Miraflores')).toBe('Arequipa');
  expect(M.region('Junin', 'El Tambo')).toBe('Junín');
  expect(M.region('Trujillo', 'Víctor Larco Herrera')).toBe('La Libertad'); // provincia en el campo departamento
  expect(M.region('', 'VENTANILLA / CALLAO')).toBe('Lima Metropolitana');
  expect(M.region('', 'Surco')).toBe('Lima Metropolitana');             // sin departamento: distrito de Lima
});

test('distritos: misma clave con alias y tildes; mismo nombre en otra región es otro distrito', () => {
  expect(M.distKey('Surco', 'Lima')).toBe('santiago de surco|lima');
  expect(M.distKey('SANTIAGO DE SURCO', 'LIMA')).toBe('santiago de surco|lima');
  expect(M.distKey('Magdalena', 'Lima')).toBe(M.distKey('Magdalena del Mar', 'Lima'));
  expect(M.distKey('Miraflores', 'Lima')).not.toBe(M.distKey('Miraflores', 'Arequipa'));
  expect(M.distKey('Independencia', 'ANCASH')).toBe('independencia|ancash');
  expect(M.distKey('X', 'p37018048')).toBe('');                          // basura en departamento
  expect(M.distNombre('JESUS MARIA', 'LIMA')).toBe('Jesús María');
  expect(M.distNombre('Cercado de Lima', 'Lima')).toBe('Cercado de Lima');
  expect(M.distNombre('Miraflores', 'Arequipa')).toBe('Miraflores (Arequipa)');
});

test('estadística: mediana sin extremos y mínimo de 10 datos', () => {
  const s = M.stats([100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 100000]);
  expect(s.raw).toBe(11);
  expect(s.n).toBe(10);           // el extremo se quita
  expect(s.med).toBe(104.5);
  expect(s.ok).toBe(true);
  expect(M.stats([1, 2, 3]).ok).toBe(false);
});

test('oferta: duplicados, áreas de relleno, venta a precio de alquiler y m² fuera de rango', () => {
  const base = { op: 'Venta', type: 'Departamento', district: 'Lince', department: 'Lima', cur: '$' };
  const r = M.limpiarOferta([
    { ...base, address: 'Av. A 1', price: 200000, area: 100 },
    { ...base, address: 'Av. A 1', price: 200000, area: 100 },      // duplicado
    { ...base, address: 'Av. B 2', price: 150000, area: 1 },        // área de relleno
    { ...base, address: 'Av. C 3', price: 2500, cur: 'S/', area: 60 }, // alquiler mal marcado
    { ...base, address: 'Av. D 4', price: 2000000, area: 50 },      // US$ 40 000 por m²
    { ...base, address: 'Av. E 5', price: 3437 * 100, cur: 'S/', area: 100 }, // soles → US$
    { ...base, op: 'Alquiler', address: 'Av. F 6', price: 100000000, cur: 'S/', area: 80 },
    { ...base, district: 'Zzz', department: '', address: 'Av. G 7', price: 90000, area: 60 },
  ], 3.437);
  expect(r.map((o) => o.motivo)).toEqual(['', 'duplicado', 'área no válida', 'precio de venta muy bajo',
    'precio por m² fuera de rango', '', 'alquiler fuera de rango', 'sin distrito']);
  expect(r[0].m2).toBe(2000);
  expect(r[5].m2).toBeCloseTo(1000, 6);
});

test('cierres SUNARP: m² = precio ÷ área techada; sin duplicados ni áreas imposibles', () => {
  const r = M.limpiarCierres([
    { distrito: 'Jesús María', departamento: 'Lima', tipo: 'Departamento', fecha_venta: 'Agosto 2022', area: 11.61, area_techada: 72.69, precio_prop_usd: 145380 },
    { distrito: 'Jesús María', departamento: 'Lima', tipo: 'Departamento', fecha_venta: 'Agosto 2022', area: 11.61, area_techada: 72.69, precio_prop_usd: 145380 },
    { distrito: 'Los Olivos', departamento: 'Lima', tipo: 'Departamento', fecha_venta: 'Mayo 2021', area: 7117.6, area_techada: 0, precio_prop_usd: 44436 },
    { distrito: 'Chaclacayo', departamento: 'Lima', tipo: 'Terreno', fecha_venta: 'Setiembre 2017', area: 393, precio_prop_usd: 190000 },
  ]);
  expect(r[0].m2).toBe(2000);
  expect(r[0].anio).toBe(2022);
  expect(r[1].motivo).toBe('duplicado');
  expect(r[2].motivo).toBe('área no válida');
  expect(r[3].motivo).toBe('');       // terreno: cuenta, pero no entra al m²
  expect(r[3].m2).toBe(0);
});

test('tasaciones: tipo deducido de la dirección; fuera rústicos, valores por hectárea y duplicados', () => {
  expect(M.tipoTasacion('Jr. Burgos 570, Departamento Nº 205 - 2do piso')).toBe('depa');
  expect(M.tipoTasacion('Av. X 100, Dpto. 301 y Estacionamiento 6')).toBe('depa');
  expect(M.tipoTasacion('Mz. 68, Lote 32, Sector Mariano Melgar')).toBe('terreno');
  expect(M.tipoTasacion('Casa en Calle Los Sauces 541')).toBe('casa');
  expect(M.tipoTasacion('Local Comercial N° 3 - Primer Piso')).toBe('comercial');
  expect(M.tipoTasacion('Lote 10,6 - XIII, Valle Virú, Sector IV')).toBe('rustico');
  expect(M.tipoTasacion('Lote matriz: Calle Juan de la Fuente 827, Lote 1')).toBe('sin clasificar');
  const fila = { anio: 2023, ubicacion: 'Jr. A 1, Departamento 101', distrito: 'Lince', departamento: 'Lima', vc: 150000, vu: 2000 };
  const r = M.limpiarTasaciones([
    fila, { ...fila },
    { ...fila, ubicacion: 'Parcela 5, Valle Virú', distrito: 'Viru', departamento: 'La Libertad', vu: 22000, vc: 1213117 },
    { ...fila, ubicacion: 'Jr. B 2, Departamento 5', vc: 3747451, vu: 3747451 },
    { ...fila, ubicacion: 'Jr. C 3, Departamento 7', vu: 0 },
    { ...fila, ubicacion: 'Jr. D 4, Departamento 9', vu: 50000, vc: 5000000 },
  ]);
  expect(r.map((t) => t.motivo)).toEqual(['', 'duplicado', 'predio rústico (valor por hectárea)',
    'valor unitario igual al total', 'sin valor unitario', 'valor fuera de rango']);
});

test('datos generados: el agregado de tasaciones de la web separa distritos homónimos', () => {
  const T = require('../data/serie_precios_tasaciones_compact.json');
  const keys = Object.keys(T);
  expect(keys.every((k) => /\|/.test(k))).toBe(true);
  expect(T['miraflores|lima'].r).toBe('Lima Metropolitana');
  expect(T['miraflores|lima'].t.depa).toBeTruthy();
  // solo años con 20+ tasaciones
  for (const g of Object.values(T)) for (const s of Object.values(g.t)) for (const a of Object.values(s)) expect(a.n).toBeGreaterThanOrEqual(M.MIN_TAS_ANIO);
  // la web usa exactamente el mismo agregado
  const html = require('fs').readFileSync(require('path').join(__dirname, '..', 'index.html'), 'utf8');
  const m = html.match(/^const TASACIONES_HIST=(.*);$/m);
  expect(JSON.parse(m[1])).toEqual(T);
});

test('datos BCRP: series oficiales, notas de estudios y base desagregada coinciden', () => {
  expect(M.distKey('Ate Vitarte', 'Lima')).toBe('ate|lima');
  expect(M.region('Lima', 'Ate Vitarte')).toBe('Lima Metropolitana');
  const B = require('../data/bcrp_departamentos.json');
  const N = require('../data/bcrp_notas_estudios.json');
  // todo es Lima Metropolitana (incluye Callao), con distrito|departamento
  for (const k of Object.keys(B.distritos)) expect(M.region(k.split('|')[1], k.split('|')[0])).toBe('Lima Metropolitana');
  // valor oficial publicado (Nota de Estudios 04-2025, cuadro 5): Miraflores 2024-III = US$ 2,188/m²
  expect(B.distritos['miraflores|lima'].venta['2024-T3'].m).toBe(2188);
  expect(N.distritos.Miraflores.venta['2024-T3']).toBe(2188);
  // la serie oficial es la mediana de la base desagregada
  expect(B.metadata.control_series.iguales / B.metadata.control_series.comparados).toBeGreaterThan(0.95);
  // el promedio simple de los 12 distritos reproduce el "Promedio" de las notas (±1 por redondeo)
  for (const q of ['2018-T3', '2021-T3', '2024-T2']) expect(Math.abs(B.lima.promedio_simple_12[q].m - N.distritos.Promedio.venta[q])).toBeLessThanOrEqual(1);
  // índice ponderado oficial e indicadores por distrito
  expect(B.lima.indice_oficial.total.usd['2026-T2']).toBe(2089);
  expect(B.distritos['miraflores|lima'].per_oficial['2024-T3']).toBe(18.2);
  // solo medianas con 10+ datos (salvo valores oficiales publicados)
  for (const d of Object.values(B.distritos)) {
    for (const v of Object.values(d.venta)) if (!v.oficial) expect(v.n).toBeGreaterThanOrEqual(M.MIN_N);
    for (const v of Object.values(d.alquiler)) expect(v.n).toBeGreaterThanOrEqual(M.MIN_N);
  }
});

test('consolidar: mismo año y tipo de precio; mínimo de datos, fuente atípica, pesos y control', () => {
  // 3 fuentes: la que se aleja más de 15% de la mediana de las fuentes se descarta
  const c3 = M.consolidar([{ fuente: 'A', m: 2000, n: 100 }, { fuente: 'B', m: 2050, n: 100 }, { fuente: 'C', m: 3000, n: 100 }]);
  expect(c3.m).toBe(2025);
  expect(c3.fuentes.find((f) => f.fuente === 'C').motivo).toBe('atípica');
  // menos de 10 datos: no cuenta
  const c1 = M.consolidar([{ fuente: 'BCRP', m: 2000, n: 500 }, { fuente: 'ReCo', m: 2100, n: 9 }]);
  expect(c1.m).toBe(2000);
  expect(c1.fuentes[1].motivo).toBe('pocos datos');
  // 2 fuentes cercanas: promedio ponderado, con tope de 300 datos por fuente
  const c2 = M.consolidar([{ fuente: 'BCRP', m: 2000, n: 5000 }, { fuente: 'ReCo', m: 2100, n: 100 }]);
  expect(c2.m).toBeCloseTo((2000 * 300 + 2100 * 100) / 400, 6);
  expect(c2.n).toBe(5100);
  expect(c2.alerta).toBe('');
  // 2 fuentes que difieren más de 15%: la de más datos, con alerta
  const cd = M.consolidar([{ fuente: 'BCRP', m: 1400, n: 500 }, { fuente: 'ReCo', m: 1700, n: 40 }]);
  expect(cd.m).toBe(1400);
  expect(cd.alerta).toBe('ReCo difiere +21% de BCRP');
  // control (Urbania): no entra al valor, solo avisa
  const cc = M.consolidar([{ fuente: 'BCRP', m: 2000, n: 500 }, { fuente: 'Urbania', m: 2500, control: true }]);
  expect(cc.m).toBe(2000);
  expect(cc.alerta).toBe('Urbania difiere +25%');
  expect(M.consolidar([{ fuente: 'ReCo', m: 2000, n: 3 }])).toBeNull();
  // rango habitual (p25–p75): cuartiles reales con los mismos pesos; sin cuartiles no hay rango
  const cq = M.consolidar([{ fuente: 'BCRP', m: 2000, p25: 1600, p75: 2400, n: 5000 }, { fuente: 'ReCo', m: 2100, p25: 1700, p75: 2500, n: 100 }]);
  expect(cq.p25).toBeCloseTo((1600 * 300 + 1700 * 100) / 400, 6);
  expect(cq.p75).toBeCloseTo((2400 * 300 + 2500 * 100) / 400, 6);
  expect(M.consolidar([{ fuente: 'BCRP', m: 2000, n: 500 }]).p25).toBeNull();
  expect(M.consolidar([{ fuente: 'BCRP', m: 2000, p25: 1600, p75: 2400, n: 500 }, { fuente: 'ReCo', m: 2100, n: 100 }]).p25).toBeNull();
  expect(M.rentabilidad(30, 2000, 3.5)).toBeCloseTo(30 * 12 / 7000 * 100, 6);
  expect(M.descuento(1500, 1800)).toBeCloseTo(-16.67, 1);
});

test('datos generados: consolidado por año de oferta (BCRP + ReCo) coherente con el BCRP', () => {
  const c = require('../data/mercado_consolidado.json');
  const b = require('../data/bcrp_departamentos.json');
  const y = c.metadata.anio_actual;
  expect(+y).toBeGreaterThanOrEqual(2026);
  for (const [k, d] of Object.entries(c.distritos)) {
    expect(d.region).toBe('Lima Metropolitana');
    for (const tipo of ['venta', 'alquiler']) {
      for (const [yr, v] of Object.entries(d[tipo])) {
        // nunca un valor sin al menos una fuente con 10+ datos
        expect(v.fuentes.some((f) => f.usado && f.n >= 10), `${k} ${tipo} ${yr}`).toBe(true);
        // ninguna cifra se aleja más de 15% del BCRP del mismo año cuando el BCRP se usó
        const bc = v.fuentes.find((f) => f.fuente === 'BCRP' && f.usado);
        if (bc) expect(Math.abs(v.m / bc.m - 1)).toBeLessThan(0.15);
        // rango habitual real: rodea a la mediana
        expect(v.p25, `${k} ${tipo} ${yr} p25`).toBeGreaterThan(0);
        expect(v.p25).toBeLessThanOrEqual(v.m);
        expect(v.p75).toBeGreaterThanOrEqual(v.m);
      }
    }
  }
  // Lima Metropolitana: años con la base del BCRP completos y variación anual del BCRP
  expect(c.lima.venta['2025'].fuentes.find((f) => f.fuente === 'BCRP').m).toBe(b.lima.venta_anual['2025'].m);
  expect(c.lima.venta['2025'].var).toBe(b.lima.venta_anual['2025'].var);
  expect(c.lima.rent[y]).toBeGreaterThan(4);
  expect(c.lima.rent[y]).toBeLessThan(9);
  // no se mezclan cierres ni tasaciones con la oferta
  expect(JSON.stringify(c)).not.toMatch(/SUNARP"|Vanet|Tasaci[oó]n"/);
});
