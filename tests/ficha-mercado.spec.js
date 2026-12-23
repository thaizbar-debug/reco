// Ficha pública (index.html): el contexto de mercado usa solo datos reales.
//  · Departamentos: precio de oferta consolidado del año (BCRP + avisos de Reco).
//  · Otros tipos: tasaciones del mismo distrito (distrito + departamento) y del mismo tipo.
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
  // sin nombres de fuentes: las cifras públicas son análisis de Reco, con aviso de referenciales
  expect(r.chart).not.toContain('Vanet');
  expect(r.chart).toContain('Cifras referenciales');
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

test('departamentos: precio de oferta del año (BCRP + Reco) en vez de tasaciones; casas siguen con tasaciones', async ({ page }) => {
  await page.waitForFunction(() => _CONS && _CONS.distritos);
  const r = await page.evaluate(() => ({
    depa: buildMercadoChart({ district: 'Miraflores', department: 'Lima', type: 'Departamento', op: 'Venta' }, true),
    alq: _consFor({ district: 'Miraflores', department: 'Lima', type: 'Departamento', op: 'Alquiler' }),
    casa: buildMercadoChart({ district: 'Miraflores', department: 'Lima', type: 'Casa', op: 'Venta' }, true),
    aqp: _consFor({ district: 'Miraflores', department: 'Arequipa', type: 'Departamento', op: 'Venta' }),
  }));
  expect(r.depa).toContain('Precio de oferta por año');
  expect(r.depa).not.toContain('BCRP');
  expect(r.depa).not.toContain('Vanet');
  expect(r.depa).toContain('Cifras referenciales');
  expect(r.alq.tipo).toBe('alquiler');
  expect(r.alq.act.m).toBeGreaterThan(10);
  expect(r.alq.act.m).toBeLessThan(100);
  expect(r.casa).not.toContain('BCRP');
  expect(r.aqp).toBeNull();

  const id = await page.evaluate(() => (properties.find((x) => x.op === 'Venta' && x.type === 'Departamento' && x.district === 'Miraflores' && x.area > 0) || {}).id);
  await page.evaluate((id) => openFullReport(id), id);
  const fr = page.locator('#frOverlay');
  await expect(fr).toHaveClass(/open/);
  await expect(fr).toContainText('Contexto del mercado');
  await expect(fr).toContainText('Precio de oferta');
  // textos cortos: valor con /m², rango sin explicaciones, variación sin fechas, lectura para el usuario
  const ctx0 = fr.locator('.fr-sec', { hasText: 'Contexto del mercado' });
  await expect(ctx0).toContainText(/US\$ [\d,]+ \/m²/);
  await expect(ctx0).toContainText(/Rango: US\$ [\d,]+ – US\$ [\d,]+/);
  await expect(ctx0).toContainText('Frente al año anterior');
  await expect(ctx0).not.toContainText(/\(ene|20\d\d/);
  await expect(ctx0).toContainText(/buena oportunidad|En línea con el mercado|Por encima de la zona|Precio de estreno/);
  await expect(fr).not.toContainText('Lima Moderna');
  await expect(fr).toContainText('Cifras referenciales');
  // zonificación y riesgos no son cifras de precios: conservan su referencia normativa
  const ctx = fr.locator('.fr-sec', { hasText: 'Contexto del mercado' });
  await expect(ctx).not.toContainText('Fuente');
  await expect(fr).not.toContainText('BCRP');
  await expect(fr).not.toContainText('Vanet Data —');
});

test('preguntas frecuentes: las cifras son análisis de Reco y solo referenciales', async ({ page }) => {
  const r = await page.evaluate(() => FAQS.flatMap((g) => g.items));
  const q = r.find((x) => /sustento/.test(x.q));
  expect(q.a).toMatch(/referenciales/);
  expect(q.a).toMatch(/no son una tasación/);
  expect(r.find((x) => /cifras de precios/.test(x.q)).a).toMatch(/análisis propios de Reco.*fuentes externas/);
  // respuestas cortas
  for (const x of r) expect(x.a.length, x.q).toBeLessThan(500);
  const lim = r.find((x) => /limitaciones/.test(x.q)).a;
  expect(lim).toMatch(/^• Para comparabilidad, solo publicamos precios con 10 o más datos/);
  expect(lim).toMatch(/atípicos/);
  expect(lim).toMatch(/oferta.*mayor que el de los históricos/);
  expect(lim).not.toMatch(/año en curso|;/);
  expect(lim).toMatch(/cobertura es mayor en Lima Metropolitana\.$/);
  expect(r.find((x) => /rango/.test(x.q)).a).toMatch(/percentil 25 al 75/);
  // sin promesas de estimar o proyectar
  expect(JSON.stringify(r)).not.toMatch(/proyectar|estimaciones basadas/);
});

test('páginas "Precio del m²": sin nombres de fuentes y con aviso de cifras referenciales', async () => {
  const fs = require('fs');
  const h = fs.readFileSync(require('path').join(__dirname, '..', 'busqueda-especial', 'precio-m2-miraflores', 'index.html'), 'utf8');
  expect(h).toContain('Cifras referenciales de Reco');
  expect(h).toMatch(/se ofrece hoy a US\$ [\d,]+ por m²/);
  expect(h).toMatch(/Rango: US\$ [\d,]+ – US\$ [\d,]+ por m²/);
  expect(h).not.toMatch(/BCRP|Vanet Data\)/);
});
