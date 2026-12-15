// Autoguardado de Publicar (solo texto): si se refresca la página con
// Publicar abierto, se recupera lo escrito. Las fotos no se guardan.
const { test, expect } = require('@playwright/test');
const { setupImportPage } = require('./helpers/browser-stubs');

const guardado = (page) => page.evaluate(() => JSON.parse(sessionStorage.getItem('reco_pub_auto') || 'null'));
// Simula el refresco: la página pierde el estado en memoria y Publicar se
// vuelve a abrir (como hace el arranque con #publish), sin pasar por cerrar.
const refrescar = (page) => page.evaluate(() => {
  document.getElementById('pubOverlay').classList.remove('open');
  document.getElementById('pubModal').classList.remove('open');
  _pubBulkRows = []; _pubBulkBatchId = '';
  openPublish();
});

test.describe('Publicar: autoguardado del texto', () => {
  test.beforeEach(async ({ page }) => { await setupImportPage(page); });

  test('el enlace y el texto pegado se recuperan al refrescar', async ({ page }) => {
    await page.fill('#pubUrlInput', 'https://urbania.pe/inmueble/123');
    await page.fill('#pubPasteText', 'Vendo dpto. en Surco, 3 dorm, 90 m2, US$ 185 mil');
    await expect.poll(() => guardado(page).then(s => s && s.paste)).toContain('Vendo dpto.');
    await refrescar(page);
    await expect(page.locator('#pubPasteText')).toHaveValue('Vendo dpto. en Surco, 3 dorm, 90 m2, US$ 185 mil');
    await expect(page.locator('#pubUrlInput')).toHaveValue('https://urbania.pe/inmueble/123');
    await expect.poll(() => page.evaluate(() => __toasts.join(' '))).toContain('Recuperamos lo que estabas escribiendo');
  });

  test('el formulario "llenar a mano" se recupera (sin fotos)', async ({ page }) => {
    await page.evaluate(() => _pubSetTab('single'));
    await page.evaluate(() => { _pd.title = 'Depa con vista al mar'; _pd.desc = 'Frente al malecón'; _pd.price = '250000'; _pd.photos = ['data:image/png;base64,xx']; });
    await page.evaluate(() => document.getElementById('pubModal').dispatchEvent(new Event('input', { bubbles: true })));
    await expect.poll(() => guardado(page).then(s => s && s.edit && s.edit.pd.title)).toBe('Depa con vista al mar');
    const s = await guardado(page);
    expect(s.edit.pd.photos).toBeUndefined(); // las fotos no se guardan
    await refrescar(page);
    const r = await page.evaluate(() => ({ tab: _pubTab, title: _pd.title, desc: _pd.desc, price: _pd.price, fotos: _pd.photos.length }));
    expect(r).toEqual({ tab: 'single', title: 'Depa con vista al mar', desc: 'Frente al malecón', price: '250000', fotos: 0 });
  });

  test('cerrar Publicar a propósito borra lo guardado', async ({ page }) => {
    await page.fill('#pubPasteText', 'algo');
    await expect.poll(() => guardado(page)).not.toBeNull();
    await page.evaluate(() => closePublish());
    expect(await guardado(page)).toBeNull();
    await page.evaluate(() => openPublish());
    await expect(page.locator('#pubPasteText')).toHaveValue('');
  });

  test('lo guardado por otra cuenta no se recupera', async ({ page }) => {
    await page.fill('#pubPasteText', 'texto de otra persona');
    await expect.poll(() => guardado(page)).not.toBeNull();
    await page.evaluate(() => { window.__user = Object.assign({}, window.__user, { uid: 'otra' }); });
    await refrescar(page);
    await expect(page.locator('#pubPasteText')).toHaveValue('');
  });

  test('con Publicar abierto la URL es #publish (al refrescar se reabre)', async ({ page }) => {
    await page.evaluate(() => { closePublish(); goToApp('#publish'); });
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('#publish');
  });
});

test.describe('Publicar: refresco real de la página', () => {
  test('refrescar con sesión iniciada reabre Publicar con el texto escrito', async ({ page }) => {
    // Sesión "iniciada" desde el arranque: el Auth falso avisa del usuario.
    await page.addInitScript(() => {
      const user = { uid: 'u1', email: 'a@b.c', emailVerified: true, reload: async () => {}, getIdToken: async () => 't' };
      let fb;
      Object.defineProperty(window, 'firebase', { configurable: true, get: () => fb, set: (v) => {
        const authFn = v.auth;
        v.auth = Object.assign(function(){ const a = authFn(); a.currentUser = user;
          a.onAuthStateChanged = (cb) => { setTimeout(() => cb(user), 0); return () => {}; }; return a; }, authFn);
        fb = v;
      } });
    });
    await setupImportPage(page);
    await page.evaluate(() => { closePublish(); goToApp('#publish'); });
    await page.fill('#pubPasteText', 'Alquilo casa en La Molina, 4 dorm');
    await expect.poll(() => guardado(page).then(s => s && s.paste)).toContain('La Molina');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.locator('#pubModal')).toHaveClass(/open/, { timeout: 15000 });
    await expect(page.locator('#pubPasteText')).toHaveValue('Alquilo casa en La Molina, 4 dorm');
    // "atrás" cierra Publicar y no vuelve a abrirse
    await page.goBack();
    await expect(page.locator('#pubModal')).not.toHaveClass(/open/);
  });
});
