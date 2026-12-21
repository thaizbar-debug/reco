// admin.html → Compartir: imágenes para redes (canvas) e informe mensual (PDF).
// Usan los mismos cálculos de Mercado: sin datos suficientes, no se genera nada.
const { test, expect } = require('@playwright/test');
const { routeStubs } = require('./helpers/browser-stubs');

async function abrirPanel(page, pubs) {
  await routeStubs(page);
  await page.route('**/data/properties.json*', (r) => r.fulfill({ json: { properties: [] } }));
  // sin el consolidado (BCRP): las cifras dependen solo de los avisos de cada prueba
  await page.route('**/data/mercado_consolidado.json*', (r) => r.fulfill({ json: {} }));
  await page.goto('http://localhost:3123/admin.html', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof loadAllData === 'function' && typeof db !== 'undefined');
  await page.evaluate((pubs) => {
    const docs = (arr) => ({ docs: arr.map((o) => ({ id: o.id, data: () => o })) });
    const coleccion = (nombre) => {
      const q = { orderBy: () => q, limit: () => q, where: () => q,
        get: async () => (nombre === 'publications' ? docs(pubs) : { docs: [] }),
        doc: () => ({ get: async () => ({ exists: false, data: () => ({}) }) }) };
      return q;
    };
    db.collection = coleccion;
    window.__copiado = [];
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { window.__copiado.push(t); } }, configurable: true });
    window._currentUser = { uid: 'admin1', email: 'admin@x.y' };
    document.getElementById('loginGate').style.display = 'none';
    document.getElementById('adminShell').style.display = 'block';
  }, pubs);
  await page.evaluate(() => loadAllData());
}

const depas = (n, distrito, usdM2) => Array.from({ length: n }, (_, i) => ({
  id: distrito + i, op: 'Venta', type: 'Departamento', district: distrito, department: 'Lima',
  price: usdM2 * 100, currency: 'USD', area: 100, status: 'approved',
}));

test('imagen para redes: dibuja la tarjeta, cambia de formato y arma el texto con la fuente', async ({ page }) => {
  await abrirPanel(page, depas(12, 'Miraflores', 2000));
  await page.evaluate(() => { _shTpl = 'precio'; _shFmt = 'cuadrado'; navigateTo('compartir'); });
  const cv = page.locator('#shCanvas');
  await expect(cv).toBeVisible();
  expect(await cv.evaluate((c) => [c.width, c.height])).toEqual([1080, 1080]);
  // el canvas no está en blanco
  expect(await cv.evaluate((c) => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4000) if (d[i] < 200) n++; return n; })).toBeGreaterThan(10);
  await expect(page.locator('#shTexto')).toHaveValue(/US\$ 2,000 por m²/);
  await expect(page.locator('#shTexto')).toHaveValue(/Fuente: ReCo \(recosac\.com\)/);
  await expect(page.locator('#shTexto')).toHaveValue(/Lima Metropolitana/);
  // ya no se ofrecen plantillas de tasaciones (valor de perito, aparte de la oferta)
  expect(await page.locator('#shTpl option').evaluateAll((os) => os.map((o) => o.value))).not.toContain('valorizacion');

  await page.selectOption('#shFmt', 'vertical');
  expect(await cv.evaluate((c) => [c.width, c.height])).toEqual([1080, 1920]);

  await page.locator('#mainContent button', { hasText: /^Copiar$/ }).click();
  await expect.poll(() => page.evaluate(() => window.__copiado.length)).toBe(1);
});

test('sin datos suficientes no genera imagen', async ({ page }) => {
  await abrirPanel(page, depas(3, 'Miraflores', 2000));
  await page.evaluate(() => { _shTpl = 'precio'; navigateTo('compartir'); });
  await expect(page.locator('#shMsg')).toContainText('no hay datos suficientes');
  await expect(page.locator('#shCanvas')).toBeHidden();
  await expect(page.locator('#shAcciones')).toBeHidden();
});

test('ficha de distrito: elige el distrito y lo usa en la imagen y el texto', async ({ page }) => {
  await abrirPanel(page, [...depas(12, 'Miraflores', 2000), ...depas(12, 'Barranco', 2500)]);
  await page.evaluate(() => { _shTpl = 'distrito'; _shDist = ''; navigateTo('compartir'); });
  await page.selectOption('#shDist', 'barranco|lima');
  await expect(page.locator('#shTexto')).toHaveValue(/Barranco/);
  await expect(page.locator('#shTexto')).toHaveValue(/US\$ 2,500/);
});

test('informe mensual: se abre, trae la cita y se cierra con Volver y con atrás', async ({ page }) => {
  await abrirPanel(page, [...depas(12, 'Miraflores', 2000), ...depas(12, 'Barranco', 2500)]);
  await page.evaluate(() => navigateTo('compartir'));
  await page.locator('#mainContent button', { hasText: 'Ver informe' }).click();
  const inf = page.locator('#shInforme');
  await expect(inf).toBeVisible();
  await expect(inf).toContainText('Informe de mercado inmobiliario');
  await expect(inf).toContainText('Cómo citarnos');
  await expect(inf).toContainText('Lima Metropolitana');
  await expect(inf).not.toContainText('BCRP m²');
  await expect(inf.locator('.ri-t')).toContainText('Barranco');
  // columna sin ningún dato (alquiler) no aparece
  await expect(inf.locator('.ri-t thead')).not.toContainText('Alquiler');
  await inf.locator('button', { hasText: 'Volver' }).click();
  await expect(inf).toBeHidden();

  await page.locator('#mainContent button', { hasText: 'Ver informe' }).click();
  await expect(inf).toBeVisible();
  await page.goBack();
  await expect(inf).toBeHidden();
});

test('Mercado → Lo más destacado: copia cada frase con la fuente', async ({ page }) => {
  await abrirPanel(page, depas(12, 'Miraflores', 2000));
  await page.evaluate(() => { _mmTab = 'resumen'; navigateTo('market'); });
  await page.locator('#mmContent li button', { hasText: 'Copiar' }).first().click();
  await expect.poll(() => page.evaluate(() => window.__copiado[0] || '')).toMatch(/^En Lima Metropolitana, el m² de un departamento se ofrece a US\$ 2,000 en \d{4}.*Fuente: ReCo \(recosac\.com\)/);
});
