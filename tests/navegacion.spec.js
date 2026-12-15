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

test.describe('Refrescar la página mantiene el inmueble abierto', () => {
  test.beforeEach(async ({ page }) => {
    await routeStubs(page);
    await page.goto('http://localhost:3123/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__recoDataReady === true, null, { timeout: 20000 });
    await page.evaluate(() => goToApp('#q=Miraflores&op=venta'));
  });
  const recargar = async (page) => {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__recoDataReady === true, null, { timeout: 20000 });
  };

  test('vista previa: la URL lleva el inmueble y al refrescar sigue abierto; "atrás" lo cierra sin salir de Reco', async ({ page }) => {
    const [a, b] = await page.evaluate(() => properties.filter(x => x.op === 'Venta').slice(0, 2).map(x => x.id));
    await page.evaluate(id => openDetail(id), a);
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('#prop=' + encodeURIComponent(a));
    // Otro inmueble con la vista previa abierta: cambia la URL, sin otra entrada.
    const len = await page.evaluate(() => history.length);
    await page.evaluate(id => openDetail(id), b);
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('#prop=' + encodeURIComponent(b));
    expect(await page.evaluate(() => history.length)).toBe(len);
    await recargar(page);
    await expect.poll(() => abierta(page, 'detailPanel')).toBe(true);
    expect(await page.evaluate(() => S.selectedId)).toBe(b);
    await page.goBack(); // el navegador conserva el historial: vuelve a la búsqueda de antes
    await expect.poll(() => abierta(page, 'detailPanel')).toBe(false);
    expect(await page.evaluate(() => location.hash)).toBe('#q=Miraflores&op=venta');
  });

  test('detalle completo: la URL lleva el inmueble y al refrescar sigue abierto; "atrás" lo cierra', async ({ page }) => {
    const id = await page.evaluate(() => properties.find(x => x.op === 'Venta').id);
    await page.evaluate(id => openFullReport(id), id);
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('#ficha=' + encodeURIComponent(id));
    await page.goBack(); // sin refrescar, "atrás" vuelve a la búsqueda de antes
    await expect.poll(() => abierta(page, 'frOverlay')).toBe(false);
    expect(await page.evaluate(() => location.hash)).toBe('#q=Miraflores&op=venta');
    await page.evaluate(id => openFullReport(id), id);
    await recargar(page);
    await expect.poll(() => abierta(page, 'frOverlay')).toBe(true);
    await page.goBack();
    await expect.poll(() => abierta(page, 'frOverlay')).toBe(false);
    expect(await page.evaluate(() => location.hash)).toBe('#q=Miraflores&op=venta');
  });

  test('enlace compartido a un inmueble: "atrás" vuelve a Reco, no sale de la web', async ({ page }) => {
    const id = await page.evaluate(() => properties.find(x => x.op === 'Venta').id);
    for (const ruta of ['#prop=', '#ficha=']) {
      const nueva = await page.context().newPage();
      await nueva.goto('http://localhost:3123/' + ruta + encodeURIComponent(id), { waitUntil: 'domcontentloaded' });
      await nueva.waitForFunction(() => window.__recoDataReady === true, null, { timeout: 20000 });
      const capa = ruta === '#prop=' ? 'detailPanel' : 'frOverlay';
      await expect.poll(() => abierta(nueva, capa)).toBe(true);
      await nueva.goBack();
      await expect.poll(() => abierta(nueva, capa)).toBe(false);
      expect(nueva.url()).toMatch(/^http:\/\/localhost:3123\/$/);
      await nueva.close();
    }
  });

  test('vista previa → detalle completo → atrás no reabre la vista previa', async ({ page }) => {
    const id = await page.evaluate(() => properties.find(x => x.op === 'Venta').id);
    await page.evaluate(id => openDetail(id), id);
    await page.evaluate(id => openFullReport(id), id);
    await page.goBack();
    await expect.poll(() => abierta(page, 'frOverlay')).toBe(false);
    await page.waitForTimeout(400);
    expect(await abierta(page, 'detailPanel')).toBe(false);
    expect(await page.evaluate(() => location.hash)).toBe('#q=Miraflores&op=venta');
  });
});
