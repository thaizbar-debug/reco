const { test, expect } = require('@playwright/test');

// Perfil del anunciante + Exportar PDF desde el detalle completo.
test.describe('Perfil del anunciante y ficha PDF', () => {

  test.beforeEach(async ({ page }) => {
    await page.goto('http://localhost:3123/', { waitUntil: 'domcontentloaded' });
    // Espera la carga completa (incluye Firestore en CI), no solo el JSON.
    await page.waitForFunction(() => window.__recoDataReady === true, null, { timeout: 20000 });
  });

  test('GEO existe desde el inicio (no falla si se filtra mientras Firestore carga)', async ({ page }) => {
    await page.goto('http://localhost:3123/', { waitUntil: 'domcontentloaded' });
    expect(await page.evaluate(() => typeof GEO)).toBe('object');
  });

  test('_publisherOf: comunidad usa userId y nunca el email; inventario propio es Equipo Reco', async ({ page }) => {
    const r = await page.evaluate(() => [
      _publisherOf({ userId: 'u1', userName: 'Ana Pérez', userEmail: 'ana@x.com' }),
      _publisherOf({ userId: 'u2', userName: '', userEmail: 'secreto@x.com' }),
      _publisherOf({ id: '1-A' })
    ]);
    expect(r[0]).toEqual({ key: 'u1', name: 'Ana Pérez', isReco: false });
    expect(r[1].name).toBe('Anunciante');
    expect(JSON.stringify(r[1])).not.toContain('secreto');
    expect(r[2]).toEqual({ key: 'reco', name: 'Equipo Reco', isReco: true });
  });

  test('_agTrim descarta el 10% extremo con 10+ datos', async ({ page }) => {
    const v = await page.evaluate(() => _agTrim([1, 100, 100, 100, 100, 100, 100, 100, 100, 1e9]));
    expect(v).toBe(100);
  });

  test('el perfil lista solo Comprar/Alquilar y los filtros funcionan', async ({ page }) => {
    await page.evaluate(() => openPublisherProfile('reco'));
    await expect(page.locator('#agOverlay')).toHaveClass(/open/);
    await expect(page.locator('.ag-name')).toHaveText('Equipo Reco');
    // Misma regla que el buscador/portada: solo Comprar/Alquilar con fotos.
    const expected = await page.evaluate(() => properties.filter(p => p.op !== 'Histórico' && !p.userId && driveAssets(p).photos.length > 0).length);
    await expect(page.locator('#agCount')).toHaveText(`${expected} propiedades`);
    await page.click('#agOpSeg button[data-op="Alquiler"]');
    const nAlq = await page.evaluate(() => properties.filter(p => p.op === 'Alquiler' && !p.userId && driveAssets(p).photos.length > 0).length);
    await expect(page.locator('#agCount')).toContainText(`${nAlq} propiedades de ${expected}`);
    const ops = await page.$$eval('#agList .p-card .badge-op-alquiler, #agList .p-card .badge-op-venta', els => [...new Set(els.map(e => e.textContent))]);
    expect(ops).toEqual(['Alquiler']);
  });

  test('el perfil usa la misma tarjeta que Comprar/Alquilar y abre el detalle completo', async ({ page }) => {
    await page.evaluate(() => openPublisherProfile('reco'));
    const card = page.locator('#agList .p-card').first();
    await expect(card).toBeVisible();
    await expect(card.locator('.card-img .cimg-track')).toHaveCount(1);
    await expect(card.locator('.card-specs')).toHaveCount(1);
    // ids propios: no chocan con las tarjetas de la lista principal
    expect(await card.getAttribute('id')).toMatch(/^agcard-/);
    const dup = await page.evaluate(() => [...document.querySelectorAll('#agList [id]')].filter(e => document.querySelectorAll('#' + CSS.escape(e.id)).length > 1).length);
    expect(dup).toBe(0);
    await card.locator('.card-body').click();
    await expect(page.locator('#frOverlay')).toHaveClass(/open/);
  });

  test('el perfil cambia de vista: fila, 2 y 3 columnas (2 por defecto en pantalla ancha)', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.evaluate(() => { _agView = null; openPublisherProfile('reco'); });
    await expect(page.locator('#agList')).toHaveClass(/view-2col/);
    await expect(page.locator('#agViewToggle button[data-view="2col"]')).toHaveClass(/active/);
    await page.click('#agViewToggle button[data-view="3col"]');
    await expect(page.locator('#agList')).toHaveClass(/view-3col/);
    const tops = await page.$$eval('#agList .p-card', els => els.slice(0, 3).map(e => Math.round(e.getBoundingClientRect().top)));
    expect(new Set(tops).size).toBe(1); // 3 tarjetas en la misma fila
    await page.click('#agViewToggle button[data-view="list"]');
    await expect(page.locator('#agList')).toHaveClass(/view-list/);
    // se recuerda al filtrar y al volver a abrir el perfil
    await page.click('#agBedsSeg button[data-beds="2"]');
    await expect(page.locator('#agList')).toHaveClass(/view-list/);
    await page.evaluate(() => { closePublisherProfile(); openPublisherProfile('reco'); });
    await expect(page.locator('#agList')).toHaveClass(/view-list/);
  });

  test('filtros del perfil: se ocultan con la flecha y la barra de vista queda anclada', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.evaluate(() => { _agFCollapsed = null; openPublisherProfile('reco'); });
    await expect(page.locator('#agFBody')).toBeVisible();
    await expect(page.locator('#agFToggle')).toHaveText('▲ Ocultar filtros');
    await page.click('#agBedsSeg button[data-beds="2"]');
    await page.click('#agFToggle');
    await expect(page.locator('#agFBody')).toBeHidden();
    await expect(page.locator('#agFToggle')).toHaveText('▼ Filtros (1)');
    // Al bajar por la lista, la barra con la vista y la flecha sigue a la vista.
    await page.evaluate(() => { const ov = document.getElementById('agOverlay'); ov.scrollTop = document.getElementById('agList').offsetTop + 1500; });
    const box = await page.locator('#agViewToggle').boundingBox();
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeLessThan(200);
    // Los filtros ocupan poco: se ve más de la mitad de la pantalla de lista.
    await page.click('#agFToggle');
    const alto = await page.locator('#agFilters').boundingBox();
    expect(alto.height).toBeLessThan(800 * 0.35);
  });

  test('en pantallas bajas (celular, tablet con barra del navegador) los filtros arrancan ocultos', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 575 });
    await page.evaluate(() => { _agFCollapsed = null; openPublisherProfile('reco'); });
    await expect(page.locator('#agFBody')).toBeHidden();
    await expect(page.locator('#agViewToggle')).toBeVisible();
    await page.click('#agFToggle');
    await expect(page.locator('#agFBody')).toBeVisible();
  });

  test('el filtro de dormitorios del perfil usa botones como el buscador', async ({ page }) => {
    await page.evaluate(() => openPublisherProfile('reco'));
    await expect(page.locator('#agBedsSeg button')).toHaveText(['Todos', '1', '2', '3', '4+']);
    await page.click('#agBedsSeg button[data-beds="3"]');
    await expect(page.locator('#agBedsSeg button[data-beds="3"]')).toHaveClass(/active/);
    const n = await page.evaluate(() => _agFiltered().length);
    const esperado = await page.evaluate(() => _ag.list.filter(p => p.beds >= 3).length);
    expect(n).toBe(esperado);
    await expect(page.locator('#agCount')).toContainText(`${esperado} `);
  });

  test('el logo cierra el perfil y el detalle completo y lleva al inicio', async ({ page }) => {
    await page.evaluate(() => openPublisherProfile('reco'));
    await expect(page.locator('#agOverlay')).toHaveClass(/open/);
    await page.evaluate(() => goHome());
    await expect(page.locator('#agOverlay')).not.toHaveClass(/open/);
    await expect(page.locator('body')).toHaveClass(/show-home/);
    const id = await page.evaluate(() => properties.find(p => p.op === 'Venta').id);
    await page.evaluate(id => openFullReport(id), id);
    await expect(page.locator('#frOverlay')).toHaveClass(/open/);
    await page.evaluate(() => goHome());
    await expect(page.locator('#frOverlay')).not.toHaveClass(/open/);
  });

  test('"atrás" del navegador cierra el perfil', async ({ page }) => {
    await page.evaluate(() => goToApp('#op=venta'));
    await page.evaluate(() => openPublisherProfile('reco'));
    await expect(page.locator('#agOverlay')).toHaveClass(/open/);
    await page.goBack();
    await expect(page.locator('#agOverlay')).not.toHaveClass(/open/);
    expect(await page.evaluate(() => location.hash)).toBe('#op=venta');
  });

  test('perfil abierto desde un enlace compartido: "atrás" vuelve a Reco, no sale de la web', async ({ page }) => {
    await page.goto('http://localhost:3123/#anunciante=reco', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__recoDataReady === true, null, { timeout: 20000 });
    await expect(page.locator('#agOverlay')).toHaveClass(/open/);
    await page.goBack();
    await expect(page.locator('#agOverlay')).not.toHaveClass(/open/);
    expect(page.url()).toMatch(/^http:\/\/localhost:3123\/$/);
  });

  test('el nombre del anunciante en el detalle abre su perfil', async ({ page }) => {
    const id = await page.evaluate(() => properties.find(p => p.op === 'Venta').id);
    await page.evaluate(id => openFullReport(id), id);
    await page.click('.fr-agent-link');
    await expect(page.locator('#agOverlay')).toHaveClass(/open/);
    expect(await page.evaluate(() => location.hash)).toBe('#anunciante=reco');
  });

  test('el tipo de cambio se carga del JSON del BCRP y convierte soles a dólares', async ({ page }) => {
    await page.waitForFunction(() => _TC.fecha === '2026-10-02' || _TC.fecha > '2026-10-02');
    const r = await page.evaluate(() => ({ tc: _TC.valor, usd: _agUsd({ cur: 'S/', price: _TC.valor * 1000 }) }));
    expect(r.tc).toBeGreaterThan(3);
    expect(r.tc).toBeLessThan(4.5);
    expect(Math.round(r.usd)).toBe(1000);
  });

  test('_tcApply: gana el TC con fecha más reciente y descarta valores absurdos', async ({ page }) => {
    const r = await page.evaluate(() => {
      _TC.valor = 3.437; _TC.fecha = '2026-10-02';
      _tcApply(3.70, '2025-08');           // más antiguo → se ignora
      const a = _TC.valor;
      _tcApply(34.5, '2026-10-05');        // fuera de rango → se ignora
      const b = _TC.valor;
      _tcApply(3.452, '2026-10-05');       // Firestore más reciente → gana
      return [a, b, _TC.valor, _TC.fecha];
    });
    expect(r).toEqual([3.437, 3.437, 3.452, '2026-10-05']);
  });

  test('los totales del perfil cuadran con los contadores de la portada', async ({ page }) => {
    const r = await page.evaluate(() => {
      const hasPhoto = p => driveAssets(p).photos.length > 0;
      const I = _agInsights(_publisherListings('reco'));
      return { nV: I.nV, nA: I.nA,
        landingV: properties.filter(p => p.op === 'Venta' && !p.userId && hasPhoto(p) && p.price > 0).length,
        landingA: properties.filter(p => p.op === 'Alquiler' && !p.userId && hasPhoto(p) && p.price > 0).length };
    });
    expect(r.nV).toBe(r.landingV);
    expect(r.nA).toBe(r.landingA);
  });

  test('Exportar PDF abre una ficha imprimible en una pestaña nueva', async ({ page, context }) => {
    const id = await page.evaluate(() => properties.find(p => p.op === 'Venta').id);
    await page.evaluate(id => openFullReport(id), id);
    // Un solo botón (antes quedaba una copia falsa que solo decía "PDF generado").
    await expect(page.locator('button', { hasText: '↗ Exportar PDF' })).toHaveCount(1);
    await expect(page.locator('.fr-sidebar-actions button', { hasText: /Guardar/ })).toHaveCount(1);
    const [popup] = await Promise.all([
      context.waitForEvent('page'),
      page.click('text=↗ Exportar PDF')
    ]);
    await popup.waitForLoadState('domcontentloaded');
    expect(await popup.title()).toMatch(/^Reco - /);
    // El enlace lleva al detalle completo (#ficha=) en otra pestaña, y el logo existe.
    const enlace = popup.locator('a.btn', { hasText: 'Ver esta propiedad en Reco' });
    await expect(enlace).toHaveAttribute('href', `https://recosac.com/#ficha=${encodeURIComponent(id)}`);
    await expect(enlace).toHaveAttribute('target', '_blank');
    await expect(popup.locator('header img')).toHaveAttribute('src', 'https://recosac.com/icons/reco-192.png');
    await expect(popup.locator('h1')).toBeVisible();
    await expect(popup.getByRole('heading', { name: 'Características', exact: true })).toBeVisible();
  });
});

test.describe('Enlace de la ficha PDF', () => {
  test('#ficha=ID abre el detalle completo; #prop=ID sigue abriendo la vista previa', async ({ page }) => {
    await page.goto('http://localhost:3123/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__recoDataReady === true, null, { timeout: 20000 });
    const id = await page.evaluate(() => properties.find(p => p.op === 'Venta').id);

    await page.goto(`http://localhost:3123/#ficha=${encodeURIComponent(id)}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__recoDataReady === true, null, { timeout: 20000 });
    await expect(page.locator('#frOverlay')).toHaveClass(/open/);
    await expect(page.locator('#frOverlay button', { hasText: '↗ Exportar PDF' })).toHaveCount(1);

    await page.evaluate(() => { document.getElementById('frOverlay').classList.remove('open'); });
    await page.evaluate((i) => goToApp('#prop=' + encodeURIComponent(i)), id);
    await expect(page.locator('#frOverlay')).not.toHaveClass(/open/);
  });
});

test.describe('Modo demo', () => {
  test('?demo=1 suma propiedades de prueba y muestra el aviso', async ({ page }) => {
    await page.goto('http://localhost:3123/?demo=1', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__recoDataReady === true, null, { timeout: 20000 });
    await expect(page.locator('#demoBanner')).toBeVisible();
    await page.click('#demoBanner button[data-pub="demo-inmobiliaria-andina"]');
    await expect(page.locator('.ag-name')).toHaveText('Inmobiliaria Andina (demo)');
    await expect(page.locator('.ag-av')).toHaveText('IA');
    await expect(page.locator('#agCount')).toHaveText('12 propiedades');
  });

  test('una visita normal no carga datos de prueba', async ({ page }) => {
    await page.goto('http://localhost:3123/', { waitUntil: 'domcontentloaded' });
    // Espera la carga completa (incluye Firestore en CI), no solo el JSON.
    await page.waitForFunction(() => window.__recoDataReady === true, null, { timeout: 20000 });
    expect(await page.evaluate(() => properties.filter(p => p.id.startsWith('DEMO-')).length)).toBe(0);
    expect(await page.locator('#demoBanner').count()).toBe(0);
  });
});
