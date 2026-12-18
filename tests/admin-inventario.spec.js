// admin.html: además de las publicaciones de usuarios (Firestore), muestra el
// inventario de Equipo Reco (data/properties.json, solo lectura) y los
// históricos con su precio protegido (_marketProtected/historicos, por id).
const { test, expect } = require('@playwright/test');
const { routeStubs } = require('./helpers/browser-stubs');
const fs = require('fs');
const path = require('path');

const props = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'properties.json'), 'utf8')).properties;
const nVenta = props.filter((p) => p.op === 'Venta').length;
const nAlq = props.filter((p) => p.op === 'Alquiler').length;
const hist = props.filter((p) => p.op === 'Histórico');

async function abrirPanel(page, { records, histError, fsError } = {}) {
  await routeStubs(page);
  await page.goto('http://localhost:3123/admin.html', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof loadAllData === 'function' && typeof db !== 'undefined');
  await page.evaluate(({ records, histError, fsError }) => {
    const vacio = { docs: [], exists: false, data: () => ({}) };
    const coleccion = (nombre) => {
      const q = {
        orderBy: () => q, limit: () => q, where: () => q,
        get: async () => { if (fsError) { const e = new Error('Missing or insufficient permissions.'); e.code = 'permission-denied'; throw e; } return vacio; },
        add: async () => ({}),
        doc: (id) => ({
          get: async () => {
            if (nombre === '_marketProtected' && id === 'historicos') {
              if (histError) { const e = new Error('Missing or insufficient permissions.'); e.code = 'permission-denied'; throw e; }
              if (records) return { exists: true, data: () => ({ records, metadata: {} }) };
            }
            return vacio;
          },
          update: async () => { window.__escrituras = (window.__escrituras || 0) + 1; },
          delete: async () => { window.__escrituras = (window.__escrituras || 0) + 1; },
        }),
      };
      return q;
    };
    db.collection = coleccion;
    window._currentUser = { uid: 'admin1', email: 'admin@x.y' };
  }, { records, histError, fsError });
  await page.evaluate(() => loadAllData());
}

test('cuenta el inventario de Equipo Reco y une los históricos con su precio', async ({ page }) => {
  const records = hist.slice(0, 3).map((h, i) => ({
    id: h.id, distrito: h.district, departamento: h.department, tipo: h.type,
    fecha_venta: 'Setiembre 2017', precio_m2_usd: 1000 + i, precio_prop_usd: 100000 + i, precio_total_usd: 150000 + i,
  }));
  await abrirPanel(page, { records });

  const r = await page.evaluate(() => ({
    pubs: _pubs.length, readOnly: _pubs.filter((p) => p.readOnly).length,
    hist: _historicos.length, conPrecio: _historicos.filter((p) => p.priceTotal > 0).length,
    h0: (() => { const h = _historicos.find((x) => x.priceTotal > 0); return h && { total: h.priceTotal, fecha: h.fechaVenta, ms: h.createdAt && h.createdAt.getTime() }; })(),
  }));
  expect(r.pubs).toBe(nVenta + nAlq);
  expect(r.readOnly).toBe(nVenta + nAlq);
  expect(r.hist).toBe(hist.length);
  expect(r.conPrecio).toBe(3);
  expect(r.h0.fecha).toBe('Setiembre 2017');
  expect(r.h0.ms).toBe(Date.UTC(2017, 8, 1));

  // Dashboard: el total incluye el inventario; "Aprobadas" solo cuenta publicaciones de usuarios.
  await page.evaluate(() => navigateTo('dashboard'));
  await expect(page.locator('#mainContent')).toContainText(`${nVenta + nAlq} de Equipo Reco`);

  // Propiedades: inventario marcado y sin botones de moderación.
  await page.evaluate(() => { _pubFilter.status = 'archivo'; navigateTo('publications'); });
  // (el panel está detrás del login, así que se revisa el contenido, no la visibilidad)
  await expect(page.locator('#mainContent .badge', { hasText: 'Equipo Reco' }).first()).toBeAttached();
  await expect(page.locator('#mainContent')).toContainText('Solo lectura');
  await expect(page.locator('#mainContent button', { hasText: 'Despublicar' })).toHaveCount(0);

  // Históricos: subtítulo con cuántos tienen precio y la fecha de venta.
  await page.evaluate(() => navigateTo('historicos'));
  await expect(page.locator('#mainContent .subtitle')).toContainText('3 con precio');

  // Las acciones que escriben se bloquean para el inventario.
  const bloqueado = await page.evaluate(async (id) => { await deletePub(id); await approvePub(id); return window.__escrituras || 0; }, props.find((p) => p.op === 'Venta').id);
  expect(bloqueado).toBe(0);
});

test('si no se pueden leer los históricos protegidos, lo dice en pantalla', async ({ page }) => {
  await abrirPanel(page, { histError: true });
  await page.evaluate(() => navigateTo('market'));
  await expect(page.locator('#mainContent')).toContainText('No se pudieron leer los históricos protegidos');
  await expect(page.locator('#mainContent')).toContainText('permission-denied');
});

test('históricos subidos sin id: pide volver a subirlos', async ({ page }) => {
  await abrirPanel(page, { records: [{ distrito: 'Miraflores', tipo: 'Departamento', fecha_venta: 'Enero 2020', precio_total_usd: 1 }] });
  await page.evaluate(() => navigateTo('historicos'));
  await expect(page.locator('#mainContent')).toContainText('vuelve a subirlos');
});

test('si Firestore niega el acceso, igual muestra el inventario y el error', async ({ page }) => {
  await abrirPanel(page, { fsError: true, histError: true });
  const n = await page.evaluate(() => _pubs.length);
  expect(n).toBe(nVenta + nAlq);
  await page.evaluate(() => navigateTo('dashboard'));
  await expect(page.locator('#mainContent')).toContainText('No se pudieron leer las publicaciones/solicitudes de Firestore: permission-denied');
  await expect(page.locator('#mainContent')).toContainText(`${nVenta + nAlq} de Equipo Reco · 0 de usuarios`);
});

test('admin.html activa App Check con la misma clave que la web', async () => {
  const admin = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const web = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const clave = (t) => (t.match(/RECAPTCHA_V3_SITE_KEY\s*=\s*'([^']+)'/) || [])[1];
  expect(clave(admin)).toBeTruthy();
  expect(clave(admin)).toBe(clave(web));
  expect(admin).toMatch(/appCheck\(\)\.activate\(/);
});
