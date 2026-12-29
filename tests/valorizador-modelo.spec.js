// assets/valorizador-modelo.js: el navegador debe calcular lo mismo que LightGBM en Python
// (casos de control del modelo de prueba), sin cruzar los cuantiles, y el índice de zona
// sigue las reglas de scripts/valorizador/indice-zona.py.
const { test, expect } = require('@playwright/test');
const V = require('../assets/valorizador-modelo.js');
const M = require('./fixtures/valorizador-modelo-sintetico.json');

test('evaluador de árboles = Python (oferta y tasación)', () => {
  for (const k of ['oferta', 'tasacion']) {
    const v = V.verificar(M[k]);
    expect(v.casos).toBeGreaterThan(5);
    expect(v.ok).toBe(true);
  }
});

test('cuantiles ordenados y datos faltantes o desconocidos no rompen el cálculo', () => {
  const p = V.predecir(M.oferta, { key: 'distrito que no existe', t: 2026, area: 70 });
  expect(p.p25).toBeLessThanOrEqual(p.p50);
  expect(p.p50).toBeLessThanOrEqual(p.p75);
  expect(Number.isFinite(p.p50)).toBe(true);
});

test('índice de zona: solo departamentos con número, sin repetidos, 3+ a 500 m', () => {
  const t = (o) => Object.assign({ tipo: 'depa', precision: 'numero', distrito: 'Miraflores', anio: 2021 }, o);
  const tas = [
    ...[0, 1, 2, 3, 4].map((i) => t({ usd_m2: 1000, lat: -12.2 + i * 0.0001, lng: -77.0 })),       // zona barata (lejos)
    ...[0, 1, 2, 3, 4].map((i) => t({ usd_m2: 3000, lat: -12.1 + i * 0.0001, lng: -77.0 })),       // zona cara
    t({ usd_m2: 3000, lat: -12.1, lng: -77.0 }),                                                      // repetida
    t({ usd_m2: 9000, lat: -12.1, lng: -77.0001, tipo: 'casa' }),                                     // otro tipo
    t({ usd_m2: 9000, lat: -12.1, lng: -77.0002, precision: 'calle' }),                               // sin número
  ];
  const z = V.indiceZona(tas, -12.1002, -77.0);
  expect(z.n).toBe(5);
  expect(z.indice).toBeCloseTo(Math.log(3000) - (Math.log(1000) + Math.log(3000)) / 2, 6);
  expect(V.indiceZona(tas, -12.15, -77.0).indice).toBe(null);   // nada a 500 m
  expect(V.indiceZona(tas, null, null).indice).toBe(null);
});
