// admin.html → Inicio, Mercado (Resumen / Distritos / Tendencias) y Embudo.
// Reglas: medianas, mínimo de datos para mostrar un valor, m² solo de
// departamentos, venta en US$ / alquiler en S/ con el tipo de cambio del BCRP,
// indicadores de Lima Metropolitana y las demás regiones aparte
// (las reglas de limpieza en sí se prueban en tests/mercado-reglas.spec.js).
const { test, expect } = require('@playwright/test');
const { routeStubs } = require('./helpers/browser-stubs');

async function abrirPanel(page, { records = [], pubs = [], stats, consolidado } = {}) {
  await routeStubs(page);
  // sin el inventario real ni el consolidado (BCRP), para que los números dependan solo de
  // cada prueba; consolidado: 'real' usa data/mercado_consolidado.json, un objeto lo reemplaza
  await page.route('**/data/properties.json*', (r) => r.fulfill({ json: { properties: [] } }));
  if (consolidado !== 'real') await page.route('**/data/mercado_consolidado.json*', (r) => r.fulfill({ json: consolidado || {} }));
  await page.goto('http://localhost:3123/admin.html', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof loadAllData === 'function' && typeof db !== 'undefined');
  await page.evaluate(({ records, pubs, stats }) => {
    const docs = (arr) => ({ docs: arr.map((o) => ({ id: o.id, data: () => o })) });
    const coleccion = (nombre) => {
      const q = {
        orderBy: () => q, limit: () => q, where: () => q,
        get: async () => (nombre === 'publications' ? docs(pubs) : { docs: [] }),
        add: async () => ({}),
        doc: (id) => ({
          get: async () => (nombre === '_marketProtected' && id === 'historicos'
            ? { exists: true, data: () => ({ records, metadata: {} }) }
            : { exists: false, data: () => ({}) }),
        }),
      };
      return q;
    };
    db.collection = coleccion;
    window.__llamadas = [];
    fns.httpsCallable = (n) => async (args) => { window.__llamadas.push([n, args]); return { data: stats || {} }; };
    window._currentUser = { uid: 'admin1', email: 'admin@x.y' };
    document.getElementById('loginGate').style.display = 'none';
    document.getElementById('adminShell').style.display = 'block';
  }, { records, pubs, stats });
  await page.evaluate(() => loadAllData());
}

test('mercado: medianas, mínimo de datos y solo departamentos en el m²', async ({ page }) => {
  const pubs = [];
  // 12 departamentos en Jesús María a US$ 1000..1110 por m² (100 m²) y un terreno carísimo
  for (let i = 0; i < 12; i++) pubs.push({ id: 'v' + i, op: 'Venta', type: 'Departamento', district: 'Jesús María', department: 'Lima', price: (1000 + i * 10) * 100, currency: 'USD', area: 100, status: 'approved' });
  pubs.push({ id: 't1', op: 'Venta', type: 'Terreno', district: 'Jesús María', department: 'Lima', price: 99000000, currency: 'USD', area: 100, status: 'approved' });
  // pendiente: no cuenta para el mercado
  pubs.push({ id: 'p1', op: 'Venta', type: 'Departamento', district: 'Jesús María', department: 'Lima', price: 900000000, currency: 'USD', area: 100, status: 'pending' });
  // área de relleno (1 m²) y "venta" a precio de alquiler: no entran
  pubs.push({ id: 'x1', op: 'Venta', type: 'Departamento', district: 'Jesús María', department: 'Lima', price: 150000, currency: 'USD', area: 1, status: 'approved' });
  pubs.push({ id: 'x2', op: 'Venta', type: 'Departamento', district: 'Jesús María', department: 'Lima', price: 2500, currency: 'PEN', area: 60, status: 'approved' });
  // 3 alquileres en Jesús María → "pocos datos (3)" en esa columna
  for (let i = 0; i < 3; i++) pubs.push({ id: 'a' + i, op: 'Alquiler', type: 'Departamento', district: 'Jesús María', department: 'Lima', price: 2000 + i, currency: 'PEN', area: 60, status: 'approved' });
  // solo 3 departamentos en San Luis → no llega al mínimo y no sale en el ranking
  for (let i = 0; i < 3; i++) pubs.push({ id: 'o' + i, op: 'Venta', type: 'Departamento', district: 'San Luis', department: 'Lima', price: 200000 + i, currency: 'USD', area: 100, status: 'approved' });
  // 12 en Miraflores de Arequipa: otra región, no se mezcla con Lima Metropolitana
  for (let i = 0; i < 12; i++) pubs.push({ id: 'q' + i, op: 'Venta', type: 'Departamento', district: 'Miraflores', department: 'Arequipa', price: 90000 + i, currency: 'USD', area: 100, status: 'approved' });
  await abrirPanel(page, { pubs });

  const r = await page.evaluate(() => {
    const m = _mmCompute();
    const d = m.dists.find((x) => x.key === 'jesus maria|lima');
    const o = m.dists.find((x) => x.key === 'san luis|lima');
    const aqp = m.dists.find((x) => x.key === 'miraflores|arequipa');
    const reg = m.regiones.map((g) => g.name + ':' + g.venta.raw);
    return { med: d.venta.med, n: d.venta.n, ok: d.venta.ok, otroOk: o.venta.ok, otroRaw: o.venta.raw,
      lmRaw: m.venta.raw, aqpName: aqp.name, aqpRegion: aqp.region, reg, excl: m.excluidosOferta };
  });
  expect(r.n).toBe(12); // ni el terreno, ni la pendiente, ni el área de relleno, ni el alquiler mal marcado
  expect(r.med).toBe(1055);
  expect(r.ok).toBe(true);
  expect(r.otroOk).toBe(false);
  expect(r.otroRaw).toBe(3);
  // indicadores principales: solo Lima Metropolitana (12 de Jesús María + 3 de San Luis)
  expect(r.lmRaw).toBe(15);
  expect(r.aqpName).toBe('Miraflores (Arequipa)');
  expect(r.aqpRegion).toBe('Arequipa');
  expect(r.reg).toEqual(['Lima Metropolitana:15', 'Arequipa:12']);
  expect(r.excl).toEqual({ 'área no válida': 1, 'precio de venta muy bajo': 1 });

  await page.evaluate(() => { _mmTab = 'resumen'; _mmDist = ''; navigateTo('market'); });
  await expect(page.locator('#mmContent')).toContainText('Lima Metropolitana');
  await expect(page.locator('#mmContent .mm-regiones')).toContainText('Arequipa');

  await page.evaluate(() => { _mmTab = 'distritos'; _mmDist = ''; navigateTo('market'); });
  await expect(page.locator('#mmContent')).toContainText('US$ 1,055');
  await expect(page.locator('#mmContent')).not.toContainText('San Luis');

  // ficha del distrito y volver
  await page.locator('#mmContent tr', { hasText: 'Jesús María' }).click();
  await expect(page.locator('#mmContent h2')).toHaveText('Jesús María');
  await page.locator('#mmContent button', { hasText: 'Todos los distritos' }).click();
  await expect(page.locator('#mmContent table')).toBeVisible();
  // sin textos internos de desarrollo
  await expect(page.locator('#mainContent')).not.toContainText('R-CROSS');
  await expect(page.locator('#mainContent')).not.toContainText('sprint');
});

test('alquiler en soles: los dólares se convierten con el tipo de cambio', async ({ page }) => {
  const pubs = [];
  for (let i = 0; i < 6; i++) pubs.push({ id: 'a' + i, op: 'Alquiler', type: 'Departamento', district: 'Lince', department: 'Lima', price: 2000, currency: 'PEN', area: 50, status: 'approved' });
  for (let i = 0; i < 6; i++) pubs.push({ id: 'b' + i, op: 'Alquiler', type: 'Departamento', district: 'Lince', department: 'Lima', price: 1000, currency: 'USD', area: 50, status: 'approved' });
  await abrirPanel(page, { pubs });
  const r = await page.evaluate(() => { const m = _mmCompute(); return { tc: m.tc, med: m.alq.med, n: m.alq.n }; });
  expect(r.n).toBe(12);
  expect(r.tc).toBeGreaterThan(3);
  expect(r.med).toBeCloseTo((2000 + 1000 * r.tc) / 2, 5);
});

test('cierres SUNARP: m² sobre área techada, últimos 5 años y regiones aparte', async ({ page }) => {
  const rec = (id, o) => ({ id, distrito: 'Miraflores', departamento: 'Lima', tipo: 'Departamento', area: 0, ...o });
  const records = [];
  // precio_m2_usd viene mal (sobre el área de terreno): se recalcula con el área techada → 2000
  for (let i = 0; i < 12; i++) records.push(rec('h' + i, { fecha_venta: 'Enero 2024', area: 5.5, area_techada: 100 + i, precio_prop_usd: 2000 * (100 + i), precio_m2_usd: 36000 }));
  for (let i = 0; i < 12; i++) records.push(rec('g' + i, { fecha_venta: 'Marzo 2017', area_techada: 80 + i, precio_prop_usd: 500 * (80 + i) }));
  for (let i = 0; i < 12; i++) records.push(rec('c' + i, { tipo: 'Casa', fecha_venta: 'Enero 2024', area_techada: 200 + i, precio_prop_usd: 9000 * (200 + i) }));
  // duplicado exacto: se cuenta una vez
  records.push(rec('h0bis', { fecha_venta: 'Enero 2024', area: 5.5, area_techada: 100, precio_prop_usd: 200000 }));
  // Miraflores de Arequipa: otra región, fuera de Lima Metropolitana
  for (let i = 0; i < 12; i++) records.push(rec('a' + i, { departamento: 'Arequipa', fecha_venta: 'Enero 2024', area_techada: 100 + i, precio_prop_usd: 700 * (100 + i) }));
  await abrirPanel(page, { records });
  const r = await page.evaluate(() => {
    const m = _mmCompute();
    const aqp = m.regiones.find((g) => g.name === 'Arequipa');
    return { med: m.cierre.med, n: m.cierre.n, desde: m.cierreDesde, serie: m.cierreSerie.map((s) => s.yr + ':' + s.med),
      aqp: aqp && aqp.cierre.med, dup: m.excluidosCierres.duplicado };
  });
  expect(r.desde).toBe(2020);
  expect(r.n).toBe(12);
  expect(r.med).toBe(2000);
  expect(r.serie).toEqual(['2017:500', '2024:2000']);
  expect(r.aqp).toBe(700);
  expect(r.dup).toBe(1);
  await page.evaluate(() => { _mmTab = 'tendencias'; navigateTo('market'); });
  await expect(page.locator('#mmContent')).toContainText('Serie anual');
});

test('inicio: acciones del día y el mercado en breve', async ({ page }) => {
  const pubs = [{ id: 'p1', op: 'Venta', type: 'Casa', district: 'Lima', price: 1, currency: 'USD', status: 'pending', address: 'Av. Pendiente 123' }];
  await abrirPanel(page, { pubs });
  await page.evaluate(() => navigateTo('dashboard'));
  const mc = page.locator('#mainContent');
  await expect(mc.locator('h1')).toHaveText('Inicio');
  await expect(mc).toContainText('Por moderar');
  await expect(mc).toContainText('Av. Pendiente 123');
  await expect(mc).toContainText('El mercado en breve');
  await expect(mc).not.toContainText('Llaves Otorgadas');
  // la tarjeta "Por moderar" lleva a Propiedades filtrado en pendientes
  await mc.locator('.kpi-card', { hasText: 'Por moderar' }).click();
  expect(await page.evaluate(() => [_currentView, _pubFilter.status])).toEqual(['publications', 'pending']);
});

test('embudo de publicación: se ve en el panel (antes solo en Moderación)', async ({ page }) => {
  const stats = {
    embudo: [{ paso: 'inicio', usuarios: 10, eventos: 14 }, { paso: 'publicado', usuarios: 1, eventos: 1 }],
    canales: [{ canal: 'whatsapp', veces: 3, inmuebles: 5, vaciasPct: 0, msPromedio: 2500 }],
    bloqueados: [], conversionPct: 10, respaldoPct: 0, truncado: false,
  };
  await abrirPanel(page, { stats });
  await page.evaluate(() => navigateTo('embudo'));
  const mc = page.locator('#mainContent');
  await expect(mc).toContainText('Chat de WhatsApp');
  await expect(mc).toContainText('1 usuario · 1 vez');
  await expect(mc).toContainText('10 usuarios · 14 veces');
  await mc.locator('button', { hasText: '90 días' }).click();
  await expect.poll(() => page.evaluate(() => window.__llamadas.map((l) => l[1].dias))).toEqual([30, 90]);
});

test('consolidado por año: junta BCRP y ReCo del mismo año, descarta la fuente que se aleja y compara cierres solo del mismo año', async ({ page }) => {
  const f = (m, n) => ({ fuente: 'BCRP', m, n, usado: true });
  const consolidado = {
    metadata: { bcrp_ultimo_trimestre: '2026-T3' },
    lima: { venta: { 2024: { m: 1500, n: 900, fuentes: [f(1500, 900)] }, 2026: { m: 1600, n: 900, fuentes: [f(1600, 900)], var: 4.2 } },
      alquiler: { 2026: { m: 30, n: 800, fuentes: [f(30, 800)] } } },
    distritos: {
      'surquillo|lima': { d: 'Surquillo', region: 'Lima Metropolitana',
        venta: { 2024: { m: 1800, n: 300, fuentes: [f(1800, 300)] }, 2026: { m: 2000, n: 300, fuentes: [f(2000, 300), { fuente: 'Urbania', m: 2100 }], var: 6.5 } },
        alquiler: { 2026: { m: 35, n: 200, fuentes: [f(35, 200)] } } },
      'lince|lima': { d: 'Lince', region: 'Lima Metropolitana', venta: { 2026: { m: 1500, n: 400, fuentes: [f(1500, 400)], var: 1 } }, alquiler: {} },
    },
  };
  const pubs = [];
  // Surquillo 2026 en ReCo: US$ 2,100 por m² (dentro del 15%): entra con su peso
  for (let i = 0; i < 12; i++) pubs.push({ id: 's' + i, op: 'Venta', type: 'Departamento', district: 'Surquillo', department: 'Lima', price: 2100 * 100, currency: 'USD', area: 100, status: 'approved', listedAt: '2026-05-01' });
  // Lince 2026 en ReCo: US$ 3,000 (el doble que el BCRP): se usa la fuente con más datos y queda alerta
  for (let i = 0; i < 12; i++) pubs.push({ id: 'l' + i, op: 'Venta', type: 'Departamento', district: 'Lince', department: 'Lima', price: 3000 * 100, currency: 'USD', area: 100, status: 'approved', listedAt: '2026-05-01' });
  // cierres SUNARP de Surquillo en 2024 a US$ 1,500 (con oferta de 2024: se comparan) y en 2017 (sin oferta: no)
  const rec = (id, o) => ({ id, distrito: 'Surquillo', departamento: 'Lima', tipo: 'Departamento', area_techada: 100, precio_prop_usd: 150000, ...o });
  const records = [];
  for (let i = 0; i < 12; i++) records.push(rec('h' + i, { fecha_venta: 'Enero 2024', area_techada: 100 + i, precio_prop_usd: 1500 * (100 + i) }));
  for (let i = 0; i < 12; i++) records.push(rec('g' + i, { fecha_venta: 'Enero 2017', area_techada: 100 + i, precio_prop_usd: 900 * (100 + i) }));
  await abrirPanel(page, { pubs, records, consolidado });
  const r = await page.evaluate(() => {
    const m = _mmCompute();
    const s = m.dists.find((x) => x.key === 'surquillo|lima'), l = m.dists.find((x) => x.key === 'lince|lima');
    return { AY: m.AY, sV: s.act.venta.m, sVar: s.act.venta.var, sUsadas: s.act.venta.fuentes.filter((x) => x.usado).map((x) => x.fuente),
      sCierre: Object.keys(s.cierreY), lV: l.act.venta.m, lAlerta: l.act.venta.alerta, lMotivo: l.act.venta.fuentes.find((x) => x.fuente === 'ReCo').motivo,
      limaV: m.act.venta.m, rent: m.act.rent };
  });
  expect(r.AY).toBe('2026');
  // (2000×300 + 2100×12) / 312
  expect(Math.round(r.sV)).toBe(Math.round((2000 * 300 + 2100 * 12) / 312));
  expect(r.sVar).toBe(6.5);
  expect(r.sUsadas).toEqual(['BCRP', 'ReCo']);
  expect(r.lV).toBe(1500);
  expect(r.lMotivo).toBe('difiere de la fuente con más datos');
  expect(r.lAlerta).toMatch(/ReCo difiere \+100% de BCRP/);
  expect(r.rent).toBeGreaterThan(5);
  expect(r.rent).toBeLessThan(8);

  await page.evaluate(() => { _mmTab = 'resumen'; _mmDist = ''; navigateTo('market'); });
  const mc = page.locator('#mmContent');
  await expect(mc).toContainText('2026 (ene–set)');
  // cierre vs. oferta: Surquillo 2024 → 1500 / 1800 − 1 = −17%; necesita 3 comparaciones para el KPI
  await expect(mc).not.toContainText('Cierre frente a oferta');
  await page.evaluate(() => { _mmTab = 'distritos'; _mmDist = ''; navigateTo('market'); });
  await expect(mc.locator('tr', { hasText: 'Lince' })).toContainText('⚠');
  await expect(mc.locator('thead')).not.toContainText('Tasación');
  await page.evaluate(() => { _mmTab = 'distritos'; _mmDist = 'surquillo|lima'; navigateTo('market'); });
  // tabla por año: el cierre de 2024 se compara con la oferta de 2024; 2017 no tiene oferta
  await expect(mc.locator('tr', { hasText: '2024' })).toContainText('-17%');
  await expect(mc.locator('tr', { hasText: '2017' })).not.toContainText('%');
  await mc.locator('summary', { hasText: 'Ver las fuentes' }).click();
  await expect(mc).toContainText('Urbania');
});

test('consolidado real: Lima Metropolitana con BCRP y ReCo, sin "por verificar" ni tasaciones mezcladas', async ({ page }) => {
  await abrirPanel(page, { consolidado: 'real' });
  await page.waitForFunction(() => _marketData.cons && _marketData.cons.distritos && _marketData.bcrp);
  const r = await page.evaluate(() => {
    const m = _mmCompute();
    const d = m.dists.find((x) => x.key === 'miraflores|lima');
    return { lima: m.act.venta, d: d.act.venta, b: m.bAnual.find((x) => x.yr === '2025') };
  });
  expect(r.lima.m).toBeGreaterThan(1500);
  expect(r.lima.m).toBeLessThan(2500);
  expect(r.lima.fuentes.some((f) => f.fuente === 'BCRP' && f.usado)).toBe(true);
  expect(r.d.m).toBeGreaterThan(1800);
  // rango habitual (p25–p75) real alrededor del valor
  expect(r.d.p25).toBeLessThan(r.d.m);
  expect(r.d.p75).toBeGreaterThan(r.d.m);
  // el índice oficial del BCRP queda como control (2025 = promedio de 1841, 1867, 1900, 2009)
  expect(r.b.precio).toBe(1904);
  await page.evaluate(() => { _mmTab = 'tendencias'; _mmDist = ''; navigateTo('market'); });
  await expect(page.locator('#mmContent')).toContainText('Precio de oferta de departamentos');
  await page.evaluate(() => { _mmTab = 'distritos'; _mmDist = 'miraflores|lima'; navigateTo('market'); });
  await expect(page.locator('#mmContent')).toContainText('Rango habitual');
  await expect(page.locator('#mainContent')).not.toContainText('por verificar');
  await expect(page.locator('#mainContent')).not.toContainText('Lima Moderna');
});

test('mercado → tasaciones: mapa solo admin, filtro por tipo y mínimo de datos', async ({ page }) => {
  await abrirPanel(page);
  await page.evaluate(() => {
    const campos = ['id', 'anio', 'tipo', 'distrito', 'usd_m2', 'area', 'lat', 'lng', 'precision', 'direccion'];
    const filas = [];
    for (let i = 0; i < 12; i++) filas.push(JSON.stringify(['d' + i, 2021, 'depa', 'Miraflores', 2000 + i * 10, 80, -12.12 + i * 0.001, -77.03, 'numero', 'Av. Larco ' + (100 + i)]));
    for (let i = 0; i < 3; i++) filas.push(JSON.stringify(['c' + i, 2021, 'casa', 'Surco', 1500, 200, -12.14, -76.99, 'calle', 'Calle X']));
    const docs = { tasaciones_geo: { partes: 1, campos }, tasaciones_geo_0: { filas } };
    const prev = db.collection;
    window.__leidos = [];
    db.collection = (n) => {
      const c = prev(n);
      if (n !== '_marketProtected') return c;
      return { ...c, doc: (id) => ({ get: async () => { window.__leidos.push(id); return docs[id] ? { exists: true, data: () => docs[id] } : c.doc(id).get(); } }) };
    };
    // Leaflet de mentira: solo cuenta los puntos que se dibujan
    window.__puntos = [];
    const cadena = { addTo() { return cadena; }, on() { return cadena; }, bindPopup(h) { window.__puntos[window.__puntos.length - 1].popup = h; return cadena; } };
    window.L = {
      map: () => ({ setView() { return this; }, fitBounds() {}, remove() {} }),
      tileLayer: (u) => { window.__fondo = u; return cadena; }, layerGroup: () => cadena, latLngBounds: (x) => x,
      circleMarker: (ll) => { window.__puntos.push({ ll }); return cadena; },
    };
    _mmNav('tasaciones', '');
  });
  await page.waitForFunction(() => window.__puntos.length > 0);
  const txt = await page.locator('#mmContent').innerText();
  expect(txt).toMatch(/tasaciones en el mapa/i);
  expect(txt).toMatch(/US\$ 2[.,]0\d\d/);
  expect(await page.evaluate(() => window.__leidos)).toContain('tasaciones_geo_0');
  expect(await page.evaluate(() => window.__puntos.length)).toBe(12);
  expect(await page.evaluate(() => window.__puntos[0].popup)).toContain('Av. Larco');
  // fondo del mapa: HERE, igual que la plataforma
  expect(await page.evaluate(() => window.__fondo)).toContain('maps.hereapi.com');
  // casas: solo 3 → no se muestra el valor típico
  await page.selectOption('#tasTipo', 'casa');
  await expect(page.locator('#mmContent')).toContainText('Pocos datos (3)');
  expect(await page.evaluate(() => window.__puntos.length)).toBe(15);
});

test('mercado → valorizador: oferta y tasación por separado, con el modelo protegido', async ({ page }) => {
  // modelo de prueba: scripts/valorizador/exportar-modelo.py con datos sintéticos (sin precios reales)
  const modelo = JSON.stringify(require('./fixtures/valorizador-modelo-sintetico.json'));
  await abrirPanel(page);
  await page.evaluate((texto) => {
    const mitad = Math.ceil(texto.length / 2);
    const campos = ['id', 'anio', 'tipo', 'distrito', 'usd_m2', 'area', 'lat', 'lng', 'precision', 'direccion'];
    const filas = [];
    for (let i = 0; i < 6; i++) filas.push(JSON.stringify(['d' + i, 2021, 'depa', 'Miraflores', 2400 + i * 10, 80, -12.12 + i * 0.0005, -77.03, 'numero', 'Calle ' + i]));
    for (let i = 0; i < 6; i++) filas.push(JSON.stringify(['e' + i, 2021, 'depa', 'Miraflores', 1600 + i * 10, 80, -12.13 + i * 0.0005, -77.04, 'numero', 'Calle ' + i]));
    const docs = {
      valorizador_modelo: { partes: 2, version: 'prueba' },
      valorizador_modelo_0: { texto: texto.slice(0, mitad) }, valorizador_modelo_1: { texto: texto.slice(mitad) },
      tasaciones_geo: { partes: 1, campos }, tasaciones_geo_0: { filas },
    };
    const prev = db.collection;
    window.__leidos = [];
    db.collection = (n) => {
      const c = prev(n);
      if (n !== '_marketProtected') return c;
      return { ...c, doc: (id) => ({ get: async () => { window.__leidos.push(id); return docs[id] ? { exists: true, data: () => docs[id] } : c.doc(id).get(); } }) };
    };
    const cadena = { addTo() { return cadena; }, on() { return cadena; }, setLatLng() { return cadena; } };
    window.L = { map: () => ({ setView() { return this; }, on() { return this; }, remove() {} }), tileLayer: () => cadena, marker: () => cadena };
    _mmNav('valorizador', '');
  }, modelo);
  await expect(page.locator('#valKey')).toBeVisible();
  expect(await page.evaluate(() => window.__leidos)).toContain('valorizador_modelo_1');
  // sin punto en el mapa: solo el precio de oferta
  await page.selectOption('#valKey', 'miraflores|lima');
  await page.fill('#valArea', '90');
  await page.click('text=Valorizar');
  const res = page.locator('#valResultado');
  await expect(res).toContainText(/precio de oferta estimado/i);
  await expect(res).toContainText('Sin ajuste de zona');
  await expect(res).toContainText('Marca el inmueble en el mapa');
  const sinZona = await page.evaluate(() => _valRes.oferta.p50);
  // punto junto a las tasaciones más caras: ajuste de zona positivo y valor de tasación
  await page.evaluate(() => { _valPonerPunto(-12.1188, -77.03); });
  await page.click('text=Valorizar');
  await expect(res).toContainText(/valor de tasación estimado/i);
  await expect(res).toContainText('Ajuste de zona +');
  const r = await page.evaluate(() => _valRes);
  expect(r.oferta.zona.n).toBe(6);
  expect(r.oferta.p50).toBeGreaterThan(sinZona);
  expect(r.oferta.p25).toBeLessThan(r.oferta.p50);
  expect(r.oferta.p75).toBeGreaterThan(r.oferta.p50);
  expect(r.tasacion.p50).toBeGreaterThan(0);
  // otro tipo: no hay precio de oferta (solo departamentos)
  await page.selectOption('#valTipo', 'casa');
  await page.click('text=Valorizar');
  await expect(res).toContainText('solo está disponible para departamentos');
  await expect(page.locator('#mainContent')).not.toContainText('Lima Moderna');
});
