/* Valorizador · evaluador de los modelos exportados por scripts/valorizador/exportar-modelo.py
 * (árboles de LightGBM por cuantiles 25 / 50 / 75 sobre el log del US$/m²).
 *
 * window.RecoValorizador (navegador) / module.exports (Node, pruebas).
 *
 *   predecir(modelo, x)      → { p25, p50, p75 } en US$/m², con el rango ya calibrado
 *   verificar(modelo)        → { ok, peor } compara con los casos de control de Python
 *   indiceZona(tas, lat, lng, opts) → { indice, n } desvío típico de las tasaciones de
 *                                 departamentos a 500 m frente a su distrito y año
 *
 * Mismas reglas que LightGBM para decidir cada corte (valores faltantes, categorías).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RecoValorizador = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const CERO = 1e-35;

  function arbol(n, x) {
    while (n.v === undefined) {
      const val = x[n.f];
      let izq;
      if (n.c) {
        const iv = Number.isFinite(val) ? Math.trunc(val) : -1;
        izq = iv >= 0 && n.t.indexOf(iv) >= 0;
      } else {
        let v = val;
        if (!Number.isFinite(v) && n.m !== 2) v = 0;           // sin manejo de faltantes: cuenta como 0
        if ((n.m === 1 && Math.abs(v) <= CERO) || (n.m === 2 && !Number.isFinite(v))) izq = !!n.d;
        else izq = v <= n.t;
      }
      n = izq ? n.l : n.r;
    }
    return n.v;
  }

  // Convierte los datos del inmueble al orden y forma que espera el modelo
  function vector(modelo, x) {
    return modelo.features.map(f => {
      const v = x[f.nombre];
      if (f.tipo === 'cat') { const i = f.categorias.indexOf(v); return i >= 0 ? i : -1; }
      if (v === null || v === undefined || v === '' || !Number.isFinite(+v)) return NaN;
      return f.tipo === 'log' ? Math.log(+v) : +v;
    });
  }

  function predecir(modelo, x) {
    const v = vector(modelo, x);
    const q = ['0.25', '0.5', '0.75'].map(k => modelo.cuantiles[k].reduce((s, t) => s + arbol(t, v), 0)).sort((a, b) => a - b);
    const k = modelo.calibracion_k || 1, [lo, m, hi] = q;
    return { p25: Math.exp(m - k * (m - lo)), p50: Math.exp(m), p75: Math.exp(m + k * (hi - m)) };
  }

  function verificar(modelo) {
    let peor = 0;
    (modelo.control || []).forEach(c => {
      const p = predecir(modelo, c.x);
      ['p25', 'p50', 'p75'].forEach(k => { peor = Math.max(peor, Math.abs(p[k] / c[k] - 1)); });
    });
    return { ok: peor < 1e-4, peor, casos: (modelo.control || []).length };
  }

  function dist(la1, ln1, la2, ln2) {
    const r = Math.PI / 180, a = Math.sin((la2 - la1) * r / 2) ** 2 + Math.cos(la1 * r) * Math.cos(la2 * r) * Math.sin((ln2 - ln1) * r / 2) ** 2;
    return 2 * 6371000 * Math.asin(Math.sqrt(a));
  }
  const mediana = a => { const s = a.slice().sort((x, y) => x - y), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; };

  // tas: filas de _marketProtected/tasaciones_geo ({tipo, key, anio, usd_m2, lat, lng, precision})
  // Mismas reglas que scripts/valorizador/indice-zona.py
  let _cacheTas = null, _cacheDev = null;
  function desvios(tas) {
    if (_cacheTas === tas) return _cacheDev;
    const vistos = new Set(), filas = [];
    tas.forEach(t => {
      if (t.tipo !== 'depa' || t.precision !== 'numero' || !(t.usd_m2 > 0)) return;
      const firma = [t.anio, Math.round(t.usd_m2), (+t.lat).toFixed(4), (+t.lng).toFixed(4)].join('|');
      if (vistos.has(firma)) return;
      vistos.add(firma); filas.push({ key: t.key, anio: t.anio, lat: +t.lat, lng: +t.lng, lv: Math.log(t.usd_m2) });
    });
    const grupo = {}, dist_ = {};
    filas.forEach(f => { (grupo[f.key + '|' + f.anio] = grupo[f.key + '|' + f.anio] || []).push(f.lv); (dist_[f.key] = dist_[f.key] || []).push(f.lv); });
    const prom = a => a.reduce((s, v) => s + v, 0) / a.length;
    filas.forEach(f => { const g = grupo[f.key + '|' + f.anio]; f.dev = f.lv - (g.length >= 5 ? prom(g) : prom(dist_[f.key])); });
    _cacheTas = tas; _cacheDev = filas;
    return filas;
  }
  function indiceZona(tas, lat, lng, opts) {
    const o = Object.assign({ radio_m: 500, min_tasaciones: 3 }, opts || {});
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || !tas || !tas.length) return { indice: null, n: 0 };
    const v = desvios(tas).filter(f => Math.abs(f.lat - lat) < 0.01 && Math.abs(f.lng - lng) < 0.01 && dist(lat, lng, f.lat, f.lng) <= o.radio_m).map(f => f.dev);
    return { indice: v.length >= o.min_tasaciones ? mediana(v) : null, n: v.length };
  }

  // Tasaciones del mismo tipo cerca de un punto (contexto para el admin)
  function cercanas(tas, tipo, lat, lng, radio) {
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || !tas) return [];
    return tas.filter(t => t.tipo === tipo && t.precision === 'numero' && Math.abs(t.lat - lat) < 0.01 && Math.abs(t.lng - lng) < 0.01)
      .map(t => Object.assign({ d: dist(lat, lng, t.lat, t.lng) }, t)).filter(t => t.d <= (radio || 500)).sort((a, b) => a.d - b.d);
  }

  return { predecir, verificar, indiceZona, cercanas, mediana, _arbol: arbol, _vector: vector };
}));
