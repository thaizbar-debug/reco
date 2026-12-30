#!/usr/bin/env python3
"""Valorizador — ¿cuánto suma cada característica extra (terraza, piscina, servicio…)?

El BCRP solo trae área, dormitorios, baños, cocheras, piso, vista y antigüedad. Las demás
características solo están en los avisos de ReCo (columnas c_* de tabla.js). Este script mide,
con precios reales, si agregarlas mejora el precio de oferta estimado:

  1. Modelo base (LightGBM p50) entrenado con el BCRP.
  2. En los avisos de ReCo: base + sesgo (la diferencia típica ReCo vs. BCRP) frente a
     base + ajuste por características (ridge sobre el residuo), con validación cruzada
     repetida en dos escenarios: al azar y "cuadra nueva" (la cuadra entera fuera).
  3. Efecto de cada característica con intervalo del 90% (bootstrap).

Una característica entra al valorizador solo si (a) su intervalo no cruza 0, (b) el efecto tiene
sentido y (c) el ajuste mejora el error en "cuadra nueva". Mientras no pase, se pregunta y se
guarda, pero no cambia el valor. Solo imprime cifras agregadas.

Uso: ~/venv/bin/python scripts/valorizador/caracteristicas.py ~/tabla.csv [~/caracteristicas.json]
"""
import json
import sys

import lightgbm as lgb
import numpy as np
import pandas as pd

BASE = ['key', 't', 'area', 'dorm', 'banos', 'cochera', 'piso', 'vista', 'antig']
P = dict(objective='quantile', alpha=.5, learning_rate=.06, num_leaves=31, min_data_in_leaf=30, bagging_fraction=.8,
         bagging_freq=1, feature_fraction=.9, verbose=-1, seed=42)
LAMBDAS = [5, 20, 80]


def ridge(X, y, lam):
    mu, b0 = X.mean(0), y.mean()
    A = X - mu
    w = np.linalg.solve(A.T @ A + lam * np.eye(A.shape[1]), A.T @ (y - b0))
    return (lambda Z: b0 + (Z - mu) @ w), w


def main():
    d = pd.read_csv(sys.argv[1])
    d = d[(d['precio_tipo'] == 'oferta') & (d['anio'] >= 2015)].reset_index(drop=True)
    C = [c for c in d.columns if c.startswith('c_')] + ['estreno', 'pisos_edif']
    cats = sorted(d['key'].unique())

    def X(df):
        x = df[BASE].copy()
        x['key'] = pd.Categorical(x['key'], categories=cats)
        x['area'] = np.log(x['area'])
        return x

    reco, bcrp = d[d['fuente'] == 'ReCo'].reset_index(drop=True), d[d['fuente'] != 'ReCo']
    C = [c for c in C if c in reco and reco[c].fillna(0).astype(float).gt(0).sum() >= 10]   # 10+ avisos con la característica
    mb = lgb.train(P, lgb.Dataset(X(bcrp), np.log(bcrp['usd_m2']), categorical_feature=['key']), 300)
    real = reco['usd_m2'].values
    base = mb.predict(X(reco))
    res = np.log(real) - base
    F = reco[C].fillna(0).values.astype(float)
    if 'pisos_edif' in C:
        F[:, C.index('pisos_edif')] = np.log1p(F[:, C.index('pisos_edif')])
    err = lambda p: float(np.median(np.abs(np.exp(p) / real - 1))) * 100
    out = {'avisos_reco': int(len(reco)), 'con_cada_caracteristica': {c: int((F[:, i] > 0).sum()) for i, c in enumerate(C)},
           'error_base_sola_pct': round(err(base), 1)}
    cuadra = (reco['lat'].round(3).astype(str) + ',' + reco['lng'].round(3).astype(str)).values
    for esc, grp in (('al_azar', np.arange(len(reco))), ('cuadra_nueva', cuadra)):
        r = {}
        for lam in [None] + LAMBDAS:
            e = []
            for rep in range(5):
                rng = np.random.default_rng(rep)
                u = pd.unique(grp)
                a = dict(zip(u, rng.integers(0, 5, len(u))))
                f = np.array([a[x] for x in grp])
                p = np.zeros(len(reco))
                for k in range(5):
                    tr, te = f != k, f == k
                    p[te] = base[te] + (np.median(res[tr]) if lam is None else ridge(F[tr], res[tr], lam)[0](F[te]))
                e.append(err(p))
            r['base_mas_sesgo' if lam is None else f'base_mas_caracteristicas_lambda{lam}'] = round(float(np.mean(e)), 1)
        out[esc] = r
    _, w = ridge(F, res, 20)
    rng = np.random.default_rng(0)
    bs = np.array([ridge(F[i], res[i], 20)[1] for i in (rng.integers(0, len(F), len(F)) for _ in range(300))])
    lo, hi = np.percentile(bs, 5, 0), np.percentile(bs, 95, 0)
    out['efecto_pct_intervalo_90'] = {c: [round(float(np.expm1(w[i])) * 100, 1), round(float(np.expm1(lo[i])) * 100, 1), round(float(np.expm1(hi[i])) * 100, 1)]
                                      for i, c in sorted(enumerate(C), key=lambda x: -abs(w[x[0]]))}
    mejora = min(v for k, v in out['cuadra_nueva'].items() if k != 'base_mas_sesgo') < out['cuadra_nueva']['base_mas_sesgo']
    out['conclusion'] = ('El ajuste por características mejora el error en cuadra nueva: revisar qué efectos tienen sentido antes de activarlos.'
                         if mejora else 'Todavía no mejora el error en cuadra nueva: preguntar y guardar, sin cambiar el valor.')
    txt = json.dumps(out, ensure_ascii=False, indent=1)
    if len(sys.argv) > 2:
        open(sys.argv[2], 'w', encoding='utf-8').write(txt)
    print(txt)


if __name__ == '__main__':
    main()
