// Ficha pública (index.html): el contexto de mercado usa solo datos reales.
//  · Tasaciones del mismo distrito (distrito + departamento) y del mismo tipo de inmueble.
//  · Solo años con 20+ tasaciones; no se estiman años.
//  · Sin "comparables cercanos" simulados.
const { test, expect } = require('@playwright/test');
const { routeStubs } = require('./helpers/browser-stubs');

test.beforeEach(async ({ page }) => {
  await routeStubs(page);
  await page.goto('http://localhost:3123/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__recoDataReady === true, null, { timeout: 20000 });
});

test('tasaciones del mismo tipo y distrito, sin años estimados', async ({ page }) => {
  const r = await page.evaluate(() => {
    const serie = (p) => { const t = _tasFor(p); return t && { tipo: t.tipo, label: t.label, anos: t.serie.map((s) => s.y), n: t.serie.map((s) => s.n) }; };
    return {
      depa: serie({ district: 'Miraflores', department: 'Lima', type: 'Departamento' }),
      sinDep: serie({ district: 'Miraflores', type: 'Departamento' }),
      aqp: serie({ district: 'Miraflores', department: 'Arequipa', type: 'Departamento' }),
      nada: serie({ district: 'Distrito Inexistente', department: 'Lima', type: 'Departamento' }),
      chart: buildTasChart({ district: 'Miraflores', department: 'Lima', type: 'Departamento' }, true),
    };
  });
  expect(r.depa.tipo).toBe('depa');
  expect(r.depa.label).toBe('Departamentos');
  expect(r.depa.n.every((n) => n >= 20)).toBe(true);
  expect(r.sinDep).toEqual(r.depa);          // sin departamento: distrito de Lima
  expect(r.aqp).toBeNull();                  // Miraflores de Arequipa no usa datos de Lima
  expect(r.nada).toBeNull();
  expect(r.chart).toContain('Departamentos');
  expect(r.chart).toContain('Vanet Data');
  expect(r.chart).not.toContain('estimado');
  expect(r.chart).not.toContain('BCRP');
});

test('la ficha completa no muestra comparables simulados', async ({ page }) => {
  await page.evaluate(() => openFullReport(properties.find((x) => x.op === 'Venta' && x.district === 'Miraflores').id));
  const fr = page.locator('#frOverlay');
  await expect(fr).toHaveClass(/open/);
  await expect(fr).not.toContainText('Comparables cercanos');
  await expect(fr).not.toContainText('radio 600m');
  await expect(fr).not.toContainText('SUNARP, BCRP y MEF');
});
