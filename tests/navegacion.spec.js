// Regla de la plataforma: toda ventana o vista que se abre encima se cierra
// con su botón, con el logo (goHome) y con "atrás" del navegador/celular.
const { test, expect } = require('@playwright/test');
const { routeStubs } = require('./helpers/browser-stubs');

const VENTA = "properties.find(x=>x.op==='Venta').id";
const VENTANAS = [
  ['detailPanel',        `openDetail(${VENTA})`],
  ['frOverlay',          `openFullReport(${VENTA})`],
  ['agOverlay',          "openPublisherProfile('reco')"],
  ['pubModal',           "goToApp('#publish')"],
  ['photoLightbox',      "openLightbox(['icons/reco-192.png','icons/reco-192.png'],0)"],
  ['authOverlay',        "openAuthModal('login')"],
  ['contactOverlay',     `openContactModal(${VENTA},'visita','test')`],
  ['histModal',          'openHistModal()'],
  ['areaModal',          'openAreaModal()'],
  ['svModal',            "openStreetView(-12.1,-77.03,'x')"],
];
const abierta = (page, id) => page.evaluate(id => document.getElementById(id).classList.contains('open'), id);

test.describe('Navegación: logo y "atrás" cierran cualquier ventana', () => {
  test.beforeEach(async ({ page }) => {
    await routeStubs(page);
    await page.goto('http://localhost:3123/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__recoDataReady === true, null, { timeout: 20000 });
    await page.evaluate(() => {
      window.__user = { uid: 'u1', email: 'a@b.c', emailVerified: true, reload: async () => {}, getIdToken: async () => 't' };
      Object.defineProperty(auth, 'currentUser', { configurable: true, get: () => window.__user });
      goToApp('#op=venta');
    });
  });

  for (const [id, abrir] of VENTANAS) {
    test(`${id}: el logo la cierra y lleva al inicio`, async ({ page }) => {
      await page.evaluate(abrir);
      await expect.poll(() => abierta(page, id)).toBe(true);
      await page.evaluate(() => goHome());
      await expect.poll(() => abierta(page, id)).toBe(false);
      await expect(page.locator('body')).toHaveClass(/show-home/);
    });

    test(`${id}: "atrás" la cierra y deja la página de abajo`, async ({ page }) => {
      await page.evaluate(abrir);
      await expect.poll(() => abierta(page, id)).toBe(true);
      await page.goBack();
      await expect.poll(() => abierta(page, id)).toBe(false);
      await expect(page.locator('body')).not.toHaveClass(/show-home/);
    });
  }

  test('cerrar con su botón no deja un "atrás" muerto', async ({ page }) => {
    await page.evaluate(() => openDetail(properties.find(x => x.op === 'Venta').id));
    await expect.poll(() => abierta(page, 'detailPanel')).toBe(true);
    await page.evaluate(() => closeDetail());
    await page.waitForTimeout(300);
    await page.goBack(); // un solo "atrás" vuelve a la entrada anterior (el inicio)
    await expect(page.locator('body')).toHaveClass(/show-home/);
  });

  test('ventanas apiladas: "atrás" cierra primero la de encima', async ({ page }) => {
    await page.evaluate(() => openFullReport(properties.find(x => x.op === 'Venta').id));
    await page.evaluate(() => openLightbox(['icons/reco-192.png', 'icons/reco-192.png'], 0));
    await expect.poll(() => abierta(page, 'photoLightbox')).toBe(true);
    await page.goBack();
    await expect.poll(() => abierta(page, 'photoLightbox')).toBe(false);
    expect(await abierta(page, 'frOverlay')).toBe(true);
    await page.goBack();
    await expect.poll(() => abierta(page, 'frOverlay')).toBe(false);
    expect(await page.evaluate(() => location.hash)).toBe('#op=venta');
  });

  test('fotos cerradas con ✕ dentro del detalle completo: "atrás" cierra el detalle', async ({ page }) => {
    await page.evaluate(() => openFullReport(properties.find(x => x.op === 'Venta').id));
    await page.evaluate(() => openLightbox(['icons/reco-192.png'], 0));
    await page.evaluate(() => closeLightbox());
    await page.waitForTimeout(300);
    await page.goBack();
    await expect.poll(() => abierta(page, 'frOverlay')).toBe(false);
  });
});

test.describe('Navegación: páginas legales y "Mi cuenta"', () => {
  test.beforeEach(async ({ page }) => {
    await routeStubs(page);
    await page.goto('http://localhost:3123/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__recoDataReady === true, null, { timeout: 20000 });
    await page.evaluate(() => {
      window.__user = { uid: 'u1', email: 'a@b.c', emailVerified: true, reload: async () => {}, getIdToken: async () => 't' };
      Object.defineProperty(auth, 'currentUser', { configurable: true, get: () => window.__user });
      goToApp('#op=venta');
    });
  });

  for (const via of ['logo', 'atrás']) {
    test(`página legal: ${via} sale de ella`, async ({ page }) => {
      await page.evaluate(() => { location.hash = '#terminos'; });
      await expect(page.locator('body')).toHaveClass(/show-legal/);
      if (via === 'logo') await page.evaluate(() => goHome()); else await page.goBack();
      await expect(page.locator('body')).not.toHaveClass(/show-legal/);
    });

    test(`Mi cuenta: ${via} sale de ella`, async ({ page }) => {
      await page.evaluate(() => { history.pushState({}, '', '#favoritos'); _checkUserHash(); });
      await expect(page.locator('body')).toHaveClass(/show-user/);
      if (via === 'logo') await page.evaluate(() => goHome()); else await page.goBack();
      await expect(page.locator('body')).not.toHaveClass(/show-user/);
    });
  }
});
