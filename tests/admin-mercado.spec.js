// admin.html → Inicio, Mercado (Resumen / Distritos / Tendencias) y Embudo.
// Reglas: medianas, mínimo de datos para mostrar un valor, m² solo de
// departamentos, venta en US$ / alquiler en S/ con el tipo de cambio del BCRP,
// indicadores de Lima Metropolitana y las demás regiones aparte
// (las reglas de limpieza en sí se prueban en tests/mercado-reglas.spec.js).
const { test, expect } = require('@playwright/test');
const { routeStubs } = require('./helpers/browser-stubs');

async function abrirPanel(page, { records = [], pubs = [], stats } = {}) {
  await routeStubs(page);
  // sin el inventario real, para que los números dependan solo de cada prueba
  await page.route('**/data/properties.json*', (r) => r.fulfill({ json: { properties: [] } }));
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
  await expect(page.locator('#mmContent')).toContainText('pocos datos (3)');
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

test('BCRP oficial: precio y alquiler por distrito, índice de 12 distritos y sin "por verificar"', async ({ page }) => {
  await abrirPanel(page);
  await page.waitForFunction(() => _marketData.bcrp && _marketData.bcrp.distritos);
  const r = await page.evaluate(() => {
    const m = _mmCompute();
    const d = m.dists.find((x) => x.key === 'miraflores|lima');
    const b = m.bAnual.find((x) => x.yr === '2025');
    return { bcrp: d && d.bcrp, b, ultimo: m.bAnual[m.bAnual.length - 1] };
  });
  expect(r.bcrp.mediana_usd_m2).toBeGreaterThan(1000);
  expect(r.bcrp.alq.pen).toBeGreaterThan(10);
  expect(r.bcrp.oficial).toBe(true);
  // 2025 = promedio de los 4 trimestres del índice oficial (1841, 1867, 1900, 2009)
  expect(r.b.precio).toBe(1904);
  expect(r.b.est).toBe(false);
  await page.evaluate(() => { _mmTab = 'distritos'; _mmDist = 'miraflores|lima'; navigateTo('market'); });
  await expect(page.locator('#mmContent')).toContainText('BCRP · alquiler por m²');
  await expect(page.locator('#mmContent')).not.toContainText('BCRP 2025 · m²');
  await page.evaluate(() => { _mmTab = 'tendencias'; _mmDist = ''; navigateTo('market'); });
  await expect(page.locator('#mmContent')).toContainText('Índice oficial · 12 distritos');
  await expect(page.locator('#mmContent')).not.toContainText('Por verificar con la fuente oficial');
});
