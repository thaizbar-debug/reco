// Panel de admin → 📈 Publicar: textos del embudo y nombres de canal en español.
const { test, expect } = require('@playwright/test');
const { routeStubs } = require('./helpers/browser-stubs');

test('embudo de publicación: singular/plural, "Fotos sin nota" y canales en español', async ({ page }) => {
  await routeStubs(page);
  await page.goto('http://localhost:3123/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof _adminStatsHTML === 'function');
  const html = await page.evaluate(() => {
    const d = document.createElement('div');
    d.id = 'embudoTest';
    d.innerHTML = _adminStatsHTML({
      dias: 30, total: 20, truncado: false, conversionPct: 0, respaldoPct: 0, bloqueados: [],
      embudo: [
        { paso: 'inicio', eventos: 11, usuarios: 2 },
        { paso: 'fotos', eventos: 0, usuarios: 0 },
        { paso: 'fallo', eventos: 1, usuarios: 1 },
      ],
      canales: [
        { canal: 'url', veces: 7, inmuebles: 21, vaciasPct: 0, msPromedio: 5300 },
        { canal: 'text', veces: 2, inmuebles: 2, vaciasPct: 0, msPromedio: 7600 },
        { canal: 'documento', veces: 1, inmuebles: 9, vaciasPct: 0, msPromedio: 21700 },
        { canal: 'otro_nuevo', veces: 1, inmuebles: 1, vaciasPct: 0, msPromedio: null },
      ],
    });
    document.body.appendChild(d);
    return d.innerText;
  });
  expect(html).toContain('2 usuarios · 11 veces');
  expect(html).toContain('1 usuario · 1 vez');
  expect(html).not.toContain('1 usuarios');
  expect(html).toContain('Fotos sin nota');
  expect(html).not.toContain('Empezó por fotos');
  expect(html).toContain('Enlace');
  expect(html).toContain('Texto pegado');
  expect(html).toContain('Documento');
  expect(html).toContain('otro_nuevo'); // un canal sin traducción se muestra tal cual
  expect(html).not.toMatch(/\burl\b/);
});
