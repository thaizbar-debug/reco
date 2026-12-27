#!/usr/bin/env python3
"""Valorizador · Tasaciones como índice de zona para el precio de OFERTA.

El precio de oferta y el de tasación no se mezclan: las tasaciones solo entran como una
variable que dice "qué tan cara es esta cuadra frente al resto del distrito".

Índice de zona de un punto = mediana, entre las tasaciones de departamentos a 300 m / 500 m
(ubicadas por número de puerta, sin repetidas), de cuánto se aleja cada una de la media de
su distrito y año (en log). Así no depende del año de la tasación ni del nivel del distrito.

Mide con los avisos de venta de departamentos de ReCo (Lima Metropolitana, con coordenadas),
con validación cruzada repetida (5 × 5 partes):
  0. Línea base: mediana del distrito de los avisos (10+ datos).
  0z. Línea base × índice de zona (un solo coeficiente, ajustado en entrenamiento).
  1. Modelo: distrito, fecha, área, dormitorios, baños, cocheras, piso, antigüedad, avenida.
  2. + coordenadas.
  3. + índice de zona.
  4. + coordenadas e índice de zona.

Dos escenarios:
  · "al_azar": partes al azar. Varios avisos del mismo proyecto pueden quedar en
    entrenamiento y prueba, y las coordenadas "recuerdan" el proyecto.
  · "cuadra_nueva": todos los avisos a unos 100 m (misma cuadra o proyecto) quedan juntos
    fuera del entrenamiento: es lo que pasa al valorizar un inmueble donde ReCo no tiene avisos.

Solo imprime cifras agregadas.

Uso (Cloud Shell):
  node scripts/valorizador/tabla.js --out ~/avisos.csv
  ~/venv/bin/python scripts/valorizador/indice-zona.py ~/tas_geo.json ~/avisos.csv ~/indice_zona.json
"""
import json
import math
import sys
from collections import defaultdict

import lightgbm as lgb
import numpy as np
import pandas as pd

SEMILLA = 42
MIN_N = 10
LIMA_METRO = 'Lima Metropolitana'
CELDA = 0.005
PARAMS = dict(objective='quantile', alpha=0.5, learning_rate=0.05, num_leaves=15, min_data_in_leaf=10,
              bagging_fraction=0.8, bagging_freq=1, feature_fraction=0.9, verbose=-1, seed=SEMILLA)
RONDAS = 300
BASE = ['key', 't', 'area', 'dorm', 'banos', 'cochera', 'piso', 'antig', 'avenida']
ZONA = ['zona300', 'zona500', 'n_tas500']
MODELOS = {'1_modelo': BASE, '2_mas_coordenadas': BASE + ['lat', 'lng'],
           '3_mas_indice_zona': BASE + ZONA, '4_mas_coordenadas_e_indice_zona': BASE + ['lat', 'lng'] + ZONA}


def dist_m(lat1, lng1, lat2, lng2):
    r = math.pi / 180
    h = math.sin((lat2 - lat1) * r / 2) ** 2 + math.cos(lat1 * r) * math.cos(lat2 * r) * math.sin((lng2 - lng1) * r / 2) ** 2
    return 2 * 6371000 * math.asin(math.sqrt(h))


def metricas(real, pred):
    ok = np.isfinite(pred)
    if not ok.any():
        return None
    e = np.abs(pred[ok] / real[ok] - 1)
    return {'n': int(ok.sum()), 'error_mediano_pct': round(float(np.median(e)) * 100, 1),
            'dentro_10_pct': round(float(np.mean(e <= .10)) * 100, 1), 'dentro_20_pct': round(float(np.mean(e <= .20)) * 100, 1)}


def tasaciones(path):
    """Desvío de cada tasación de departamento frente a la media de su distrito y año (log)."""
    regs = json.load(open(path, encoding='utf-8')).get('registros', [])
    vistos, filas = set(), []
    for r in regs:
        if r.get('region') != LIMA_METRO or r.get('tipo') != 'depa' or r.get('nivel') != 'numero' or not (r.get('vu') or 0) > 0:
            continue
        firma = (r['anio'], round(r['vu']), round(r['lat'], 4), round(r['lng'], 4))
        if firma in vistos:
            continue
        vistos.add(firma)
        filas.append((r['key'], int(r['anio']), float(r['lat']), float(r['lng']), math.log(r['vu'])))
    t = pd.DataFrame(filas, columns=['key', 'anio', 'lat', 'lng', 'lv'])
    g = t.groupby(['key', 'anio'])['lv']
    t['n_g'] = g.transform('size')
    t['dev'] = np.where(t['n_g'] >= 5, t['lv'] - g.transform('mean'), t['lv'] - t.groupby('key')['lv'].transform('mean'))
    return t


def indice_zona(av, t):
    idx = defaultdict(list)
    for i, (la, ln) in enumerate(zip(t['lat'], t['lng'])):
        idx[(math.floor(la / CELDA), math.floor(ln / CELDA))].append(i)
    LA, LN, D = t['lat'].values, t['lng'].values, t['dev'].values
    z3, z5, n5 = [], [], []
    for la, ln in zip(av['lat'], av['lng']):
        if not (np.isfinite(la) and np.isfinite(ln)):
            z3.append(np.nan); z5.append(np.nan); n5.append(0); continue
        cy, cx = math.floor(la / CELDA), math.floor(ln / CELDA)
        v3, v5 = [], []
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                for j in idx.get((cy + dy, cx + dx), ()):
                    d = dist_m(la, ln, LA[j], LN[j])
                    if d <= 500: v5.append(D[j])
                    if d <= 300: v3.append(D[j])
        z3.append(float(np.median(v3)) if len(v3) >= 3 else np.nan)
        z5.append(float(np.median(v5)) if len(v5) >= 3 else np.nan)
        n5.append(len(v5))
    av = av.copy()
    av['zona300'], av['zona500'], av['n_tas500'] = z3, z5, n5
    return av


def mediana_distrito(tr, te, excluir_propio):
    out = []
    grupos = {k: g['usd_m2'] for k, g in tr.groupby('key')}
    for i, k in zip(te.index, te['key']):
        g = grupos.get(k)
        if g is None: out.append(np.nan); continue
        if excluir_propio and i in g.index: g = g.drop(i)
        out.append(float(np.median(g)) if len(g) >= MIN_N else np.nan)
    return np.array(out)


def main():
    if len(sys.argv) < 3:
        print(__doc__); sys.exit(1)
    t = tasaciones(sys.argv[1])
    av = pd.read_csv(sys.argv[2])
    av = av[(av['fuente'] == 'ReCo') & (av['precio_tipo'] == 'oferta')].dropna(subset=['lat', 'lng', 'usd_m2']).reset_index(drop=True)
    av = indice_zona(av, t)
    cubiertos = np.isfinite(av['zona500'].values)
    res = {'avisos': int(len(av)), 'tasaciones_depa_para_el_indice': int(len(t)),
           'avisos_con_indice_zona_500m_pct': round(float(cubiertos.mean()) * 100, 1)}
    cuadra = (av['lat'].round(3).astype(str) + ',' + av['lng'].round(3).astype(str)).values
    for esc, grupos in (('al_azar', np.arange(len(av))), ('cuadra_nueva', cuadra)):
        res[esc] = evaluar(av, grupos, cubiertos)
    txt = json.dumps(res, ensure_ascii=False, indent=1)
    if len(sys.argv) > 3:
        open(sys.argv[3], 'w', encoding='utf-8').write(txt)
        print('Resumen guardado en', sys.argv[3])
    print(txt)


def evaluar(av, grupos, cubiertos):
    cats = sorted(av['key'].unique())
    real = av['usd_m2'].values
    preds = defaultdict(list)
    rng = np.random.default_rng(SEMILLA)
    ug = pd.unique(grupos)
    for rep in range(5):
        asign = dict(zip(ug, rng.integers(0, 5, len(ug))))
        fold = np.array([asign[g] for g in grupos])
        P = {m: np.full(len(av), np.nan) for m in ['0_linea_base', '0z_linea_base_x_indice_zona', *MODELOS]}
        for f in range(5):
            tr, te = av[fold != f], av[fold == f]
            b_te = mediana_distrito(tr, te, False)
            P['0_linea_base'][fold == f] = b_te
            # un solo coeficiente: log(precio / mediana del distrito) ≈ β · índice de zona
            b_tr = mediana_distrito(tr, tr, True)
            ok = np.isfinite(b_tr) & np.isfinite(tr['zona500'].values)
            beta = float(np.sum(tr['zona500'].values[ok] * np.log(tr['usd_m2'].values[ok] / b_tr[ok])) / max(np.sum(tr['zona500'].values[ok] ** 2), 1e-9)) if ok.sum() >= MIN_N else 0.0
            z = np.nan_to_num(te['zona500'].values, nan=0.0)
            P['0z_linea_base_x_indice_zona'][fold == f] = b_te * np.exp(beta * z)
            preds['beta'].append(beta)
            for nom, cols in MODELOS.items():
                X = tr[cols].copy(); Xt = te[cols].copy()
                X['key'] = pd.Categorical(X['key'], categories=cats); Xt['key'] = pd.Categorical(Xt['key'], categories=cats)
                m = lgb.train(PARAMS, lgb.Dataset(X, np.log(tr['usd_m2'].values), categorical_feature=['key']), RONDAS)
                P[nom][fold == f] = np.exp(m.predict(Xt))
        for k, v in P.items():
            preds[k].append(v)
    res = {'coeficiente_indice_zona': round(float(np.median(preds['beta'])), 2), 'todos': {}, 'solo_avisos_con_indice': {}}
    for k in ['0_linea_base', '0z_linea_base_x_indice_zona', *MODELOS]:
        # promedio de las 5 repeticiones de cada métrica
        for grupo, i in (('todos', np.ones(len(av), bool)), ('solo_avisos_con_indice', cubiertos)):
            ms = [metricas(real[i], p[i]) for p in preds[k]]
            ms = [m for m in ms if m]
            if ms:
                res[grupo][k] = {c: (round(float(np.mean([m[c] for m in ms])), 1) if c != 'n' else int(np.mean([m[c] for m in ms]))) for c in ms[0]}
    return res


if __name__ == '__main__':
    main()
