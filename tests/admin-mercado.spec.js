// admin.html → Inicio, Mercado (Resumen / Distritos / Tendencias) y Embudo.
// Reglas: medianas, mínimo de datos para mostrar un valor, m² solo de
// departamentos y venta en US$ / alquiler en S/ con el tipo de cambio del BCRP.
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
  // 12 departamentos en Distrito Prueba a US$ 1000..1110 por m² (100 m²) y un terreno carísimo
  for (let i = 0; i < 12; i++) pubs.push({ id: 'v' + i, op: 'Venta', type: 'Departamento', district: 'Distrito Prueba', department: 'Lima', price: (1000 + i * 10) * 100, currency: 'USD', area: 100, status: 'approved' });
  pubs.push({ id: 't1', op: 'Venta', type: 'Terreno', district: 'Distrito Prueba', department: 'Lima', price: 99000000, currency: 'USD', area: 100, status: 'approved' });
  // pendiente: no cuenta para el mercado
  pubs.push({ id: 'p1', op: 'Venta', type: 'Departamento', district: 'Distrito Prueba', department: 'Lima', price: 900000000, currency: 'USD', area: 100, status: 'pending' });
  // 3 alquileres en Distrito Prueba → "pocos datos (3)" en esa columna
  for (let i = 0; i < 3; i++) pubs.push({ id: 'a' + i, op: 'Alquiler', type: 'Departamento', district: 'Distrito Prueba', department: 'Lima', price: 2000, currency: 'PEN', area: 60, status: 'approved' });
  // solo 3 departamentos en Otro Distrito → no llega al mínimo y no sale en el ranking
  for (let i = 0; i < 3; i++) pubs.push({ id: 'o' + i, op: 'Venta', type: 'Departamento', district: 'Otro Distrito', department: 'Lima', price: 200000, currency: 'USD', area: 100, status: 'approved' });
  await abrirPanel(page, { pubs });

  const r = await page.evaluate(() => {
    const m = _mmCompute();
    const d = m.dists.find((x) => x.key === 'distrito prueba');
    const o = m.dists.find((x) => x.key === 'otro distrito');
    return { med: d.venta.med, n: d.venta.n, ok: d.venta.ok, otroOk: o.venta.ok, otroRaw: o.venta.raw };
  });
  expect(r.n).toBe(12); // ni el terreno ni la pendiente
  expect(r.med).toBe(1055);
  expect(r.ok).toBe(true);
  expect(r.otroOk).toBe(false);
  expect(r.otroRaw).toBe(3);

  await page.evaluate(() => { _mmTab = 'distritos'; _mmDist = ''; navigateTo('market'); });
  await expect(page.locator('#mmContent')).toContainText('US$ 1,055');
  await expect(page.locator('#mmContent')).toContainText('pocos datos (3)');
  await expect(page.locator('#mmContent')).not.toContainText('Otro Distrito');

  // ficha del distrito y volver
  await page.locator('#mmContent tr', { hasText: 'Distrito Prueba' }).click();
  await expect(page.locator('#mmContent h2')).toHaveText('Distrito Prueba');
  await page.locator('#mmContent button', { hasText: 'Todos los distritos' }).click();
  await expect(page.locator('#mmContent table')).toBeVisible();
  // sin textos internos de desarrollo
  await expect(page.locator('#mainContent')).not.toContainText('R-CROSS');
  await expect(page.locator('#mainContent')).not.toContainText('sprint');
});

test('alquiler en soles: los dólares se convierten con el tipo de cambio', async ({ page }) => {
  const pubs = [];
  for (let i = 0; i < 6; i++) pubs.push({ id: 'a' + i, op: 'Alquiler', type: 'Departamento', district: 'X', price: 2000, currency: 'PEN', area: 50, status: 'approved' });
  for (let i = 0; i < 6; i++) pubs.push({ id: 'b' + i, op: 'Alquiler', type: 'Departamento', district: 'X', price: 1000, currency: 'USD', area: 50, status: 'approved' });
  await abrirPanel(page, { pubs });
  const r = await page.evaluate(() => { const m = _mmCompute(); return { tc: m.tc, med: m.alq.med, n: m.alq.n }; });
  expect(r.n).toBe(12);
  expect(r.tc).toBeGreaterThan(3);
  expect(r.med).toBeCloseTo((2000 + 1000 * r.tc) / 2, 5);
});

test('cierres: solo departamentos de los últimos 5 años; tendencia por año', async ({ page }) => {
  const records = [];
  for (let i = 0; i < 12; i++) records.push({ id: 'h' + i, distrito: 'Miraflores', tipo: 'Departamento', fecha_venta: 'Enero 2024', precio_m2_usd: 2000 });
  for (let i = 0; i < 12; i++) records.push({ id: 'g' + i, distrito: 'Miraflores', tipo: 'Departamento', fecha_venta: 'Marzo 2017', precio_m2_usd: 500 });
  for (let i = 0; i < 12; i++) records.push({ id: 'c' + i, distrito: 'Miraflores', tipo: 'Casa', fecha_venta: 'Enero 2024', precio_m2_usd: 9000 });
  await abrirPanel(page, { records });
  const r = await page.evaluate(() => { const m = _mmCompute(); return { med: m.cierre.med, n: m.cierre.n, desde: m.cierreDesde, serie: m.cierreSerie.map((s) => s.yr + ':' + s.med) }; });
  expect(r.desde).toBe(2020);
  expect(r.n).toBe(12);
  expect(r.med).toBe(2000);
  expect(r.serie).toEqual(['2017:500', '2024:2000']);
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
