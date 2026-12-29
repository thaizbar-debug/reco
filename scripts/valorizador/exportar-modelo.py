#!/usr/bin/env python3
"""Valorizador · Fase 1 — entrena los modelos finales y los exporta para el admin.

Dos modelos, que nunca se mezclan (tipos de precio distintos):

  · OFERTA (departamentos, Lima Metropolitana): el modelo de la Fase 0, con BCRP y avisos de
    ReCo (tabla de tabla.js): distrito, fecha, área, dormitorios, baños, cocheras, piso,
    vista y antigüedad. En el admin se le suma un ajuste de zona con las tasaciones
    cercanas (coeficiente --beta, medido con indice-zona.py).
  · TASACIÓN (departamento, casa, terreno, comercial): tipo, distrito, año, área, avenida,
    esquina y coordenadas (modelo 3 de modelo-tasaciones.py), con las tasaciones ubicadas
    de geocodificar-tasaciones.js.

Para cada uno: cuantiles 25 / 50 / 75 (LightGBM) y un factor de calibración del rango, medido
con datos que el modelo no vio, para que el rango contenga el valor real la mitad de las veces.

Salida: un JSON con los árboles (lo evalúa assets/valorizador-modelo.js en el navegador), las
métricas y vectores de control para verificar que el navegador calcula lo mismo que Python.
Trae información derivada de datos protegidos: se guarda FUERA del repositorio y se sube a
Firestore protegido con subir-modelo-firestore.js.

Uso (Cloud Shell):
  ~/venv/bin/python scripts/valorizador/exportar-modelo.py \\
      --tabla ~/tabla.csv --tas ~/tas_geo.json --out ~/valorizador_modelo.json [--beta 0.27]
"""
import argparse
import importlib.util
import json
import math
import os
from datetime import date

import lightgbm as lgb
import numpy as np
import pandas as pd

SEMILLA = 42
DESDE = 2015
MIN_N = 10
RONDAS = 300
PARAMS = dict(objective='quantile', learning_rate=0.06, num_leaves=31, min_data_in_leaf=30, bagging_fraction=0.8,
              bagging_freq=1, feature_fraction=0.9, verbose=-1, seed=SEMILLA, num_threads=0)
CUANTILES = [0.25, 0.5, 0.75]
OFERTA = [('key', 'cat'), ('t', 'num'), ('area', 'log'), ('dorm', 'num'), ('banos', 'num'), ('cochera', 'num'),
          ('piso', 'num'), ('vista', 'num'), ('antig', 'num')]
TASACION = [('tipo', 'cat'), ('key', 'cat'), ('anio', 'num'), ('area', 'log'), ('avenida', 'num'), ('esquina', 'num'),
            ('lat', 'num'), ('lng', 'num'), ('es_calle', 'num')]

_spec = importlib.util.spec_from_file_location('mt', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'modelo-tasaciones.py'))
MT = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(MT)


def matriz(df, feats, cats):
    X = pd.DataFrame(index=df.index)
    for nom, tipo in feats:
        if tipo == 'cat':
            X[nom] = pd.Categorical(df[nom], categories=cats[nom])
        elif tipo == 'log':
            X[nom] = np.log(df[nom].astype(float))
        else:
            X[nom] = df[nom].astype(float)
    return X


def entrenar(df, feats, cats):
    X, y = matriz(df, feats, cats), np.log(df['vu'].values)
    catf = [n for n, t in feats if t == 'cat']
    return {q: lgb.train({**PARAMS, 'alpha': q}, lgb.Dataset(X, y, categorical_feature=catf), RONDAS) for q in CUANTILES}


def predecir_log(modelos, df, feats, cats):
    X = matriz(df, feats, cats)
    arr = np.sort(np.vstack([modelos[q].predict(X) for q in CUANTILES]), axis=0)   # nunca se cruzan
    return arr[0], arr[1], arr[2]


def calibrar(real, lo, m, hi):
    """Factor k para que [m − k(m − lo), m + k(hi − m)] (en log) contenga la mitad de los casos."""
    ly = np.log(real)
    cob = lambda k: float(np.mean((ly >= m - k * (m - lo)) & (ly <= m + k * (hi - m))))
    a, b = 0.2, 6.0
    for _ in range(40):
        k = (a + b) / 2
        a, b = (k, b) if cob(k) < 0.5 else (a, k)
    k = (a + b) / 2
    return round(k, 3), round(cob(1.0) * 100, 1), round(cob(k) * 100, 1)


def metricas(real, lo, m, hi, k):
    p = np.exp(m)
    e = np.abs(p / real - 1)
    ancho = np.exp(m + k * (hi - m)) - np.exp(m - k * (m - lo))
    return {'n': int(len(real)), 'error_mediano_pct': round(float(np.median(e)) * 100, 1),
            'dentro_10_pct': round(float(np.mean(e <= .1)) * 100, 1), 'dentro_20_pct': round(float(np.mean(e <= .2)) * 100, 1),
            'ancho_rango_pct': round(float(np.median(ancho / p)) * 100, 1)}


def num(x, d=6):
    return float(f'{x:.{d}g}')


def compactar(booster):
    """Árboles de LightGBM en un formato corto: hoja {v}; corte {f, t, c?, d?, m?, l, r}."""
    def nodo(n):
        if 'leaf_value' in n:
            return {'v': num(n['leaf_value'], 8)}
        o = {'f': n['split_feature'], 'l': nodo(n['left_child']), 'r': nodo(n['right_child'])}
        if n['decision_type'] == '==':
            o['c'] = 1
            o['t'] = [int(x) for x in str(n['threshold']).split('||')]
        else:
            o['t'] = num(n['threshold'], 10)
        if n.get('default_left'):
            o['d'] = 1
        mt = {'None': 0, 'Zero': 1, 'NaN': 2}[n.get('missing_type', 'None')]
        if mt:
            o['m'] = mt
        return o
    return [nodo(t['tree_structure']) for t in booster.dump_model()['tree_info']]


def exportar(modelos, feats, cats, k):
    return {'features': [{'nombre': n, 'tipo': t, **({'categorias': cats[n]} if t == 'cat' else {})} for n, t in feats],
            'calibracion_k': k, 'cuantiles': {str(q): compactar(modelos[q]) for q in CUANTILES}}


def control(modelos, df, feats, cats, k, n=12):
    """Casos de prueba con la predicción de Python: el navegador debe dar lo mismo."""
    s = df.sample(min(n, len(df)), random_state=SEMILLA)
    lo, m, hi = predecir_log(modelos, s, feats, cats)
    out = []
    for i, (_, r) in enumerate(s.iterrows()):
        x = {}
        for nom, _t in feats:
            v = r[nom]
            x[nom] = None if (isinstance(v, float) and math.isnan(v)) else (v.item() if hasattr(v, 'item') else v)
        out.append({'x': x, 'p25': num(math.exp(m[i] - k * (m[i] - lo[i])), 9), 'p50': num(math.exp(m[i]), 9),
                    'p75': num(math.exp(m[i] + k * (hi[i] - m[i])), 9)})
    return out


def modelo_oferta(path):
    d = pd.read_csv(path)
    d = d[(d['precio_tipo'] == 'oferta') & (d['anio'] >= DESDE)].reset_index(drop=True).rename(columns={'usd_m2': 'vu'})
    cats = {'key': sorted(d['key'].unique())}
    rng = np.random.default_rng(SEMILLA)
    ultimo = int(d['anio'].max())
    # prueba: 20% del último año + 30% de los avisos de ReCo (igual que entrenar.py)
    te = ((d['anio'] == ultimo) & (rng.random(len(d)) < 0.2)) | ((d['fuente'] == 'ReCo') & (rng.random(len(d)) < 0.3))
    tr, ts = d[~te], d[te]
    mods = entrenar(tr, OFERTA, cats)
    lo, m, hi = predecir_log(mods, ts, OFERTA, cats)
    k, cob_antes, cob_despues = calibrar(ts['vu'].values, lo, m, hi)
    med = tr.groupby('key')['vu'].median()
    base = ts['key'].map(med).values
    i_reco = (ts['fuente'] == 'ReCo').values
    met = {'datos': int(len(d)), 'por_fuente': d['fuente'].value_counts().to_dict(), 'ultimo_anio': ultimo,
           'prueba': metricas(ts['vu'].values, lo, m, hi, k),
           'prueba_avisos_reco': metricas(ts['vu'].values[i_reco], lo[i_reco], m[i_reco], hi[i_reco], k),
           'linea_base_mediana_distrito_error_pct': round(float(np.nanmedian(np.abs(base / ts['vu'].values - 1))) * 100, 1),
           'cobertura_rango_sin_calibrar_pct': cob_antes, 'cobertura_rango_calibrado_pct': cob_despues}
    final = entrenar(d, OFERTA, cats)
    return {**exportar(final, OFERTA, cats, k), 'metricas': met, 'control': control(final, d, OFERTA, cats, k),
            't_ultimo': float(d['t'].max())}


def modelo_tasacion(path):
    df, excl = MT.cargar(path)
    df = df.reset_index(drop=True)
    df['area'] = np.exp(df['larea'])
    cats = {'tipo': sorted(df['tipo'].unique()), 'key': sorted(df['key'].unique())}
    # calibración con validación cruzada por edificio (el edificio entero fuera del entrenamiento)
    rng = np.random.default_rng(SEMILLA)
    ug = pd.unique(df['edificio'])
    asign = dict(zip(ug, rng.integers(0, 5, len(ug))))
    fold = df['edificio'].map(asign).values
    lo, m, hi = (np.zeros(len(df)) for _ in range(3))
    for f in range(5):
        mods = entrenar(df[fold != f], TASACION, cats)
        lo[fold == f], m[fold == f], hi[fold == f] = predecir_log(mods, df[fold == f], TASACION, cats)
    k, cob_antes, cob_despues = calibrar(df['vu'].values, lo, m, hi)
    met = {'datos': int(len(df)), 'por_tipo': df['tipo'].value_counts().to_dict(), 'excluidas': excl,
           'edificio_nuevo': metricas(df['vu'].values, lo, m, hi, k),
           'cobertura_rango_sin_calibrar_pct': cob_antes, 'cobertura_rango_calibrado_pct': cob_despues,
           'por_tipo_error_pct': {t: metricas(df['vu'].values[i], lo[i], m[i], hi[i], k)['error_mediano_pct']
                                  for t in cats['tipo'] for i in [(df['tipo'] == t).values] if i.sum() >= MIN_N}}
    por_anio = df['anio'].value_counts()
    anio_ref = int(max(a for a, n in por_anio.items() if n >= 200)) if (por_anio >= 200).any() else int(df['anio'].max())
    final = entrenar(df, TASACION, cats)
    return {**exportar(final, TASACION, cats, k), 'metricas': met, 'control': control(final, df, TASACION, cats, k),
            'anio_referencia': anio_ref}


def main():
    global RONDAS
    ap = argparse.ArgumentParser()
    ap.add_argument('--tabla', required=True)
    ap.add_argument('--tas', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--beta', type=float, default=0.27)
    ap.add_argument('--rondas', type=int, default=300, help='árboles por cuantil (menos = archivo más chico; solo para pruebas)')
    a = ap.parse_args()
    RONDAS = a.rondas
    repo = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    if os.path.abspath(a.out).startswith(repo + os.sep) and not os.environ.get('RECO_FIXTURE_SINTETICO'):
        raise SystemExit('La salida trae información derivada de datos protegidos: escríbela fuera del repositorio.')
    print('Entrenando el modelo de oferta…')
    of = modelo_oferta(a.tabla)
    print('Entrenando el modelo de tasación…')
    ta = modelo_tasacion(a.tas)
    res = {'version': date.today().isoformat(), 'oferta': of, 'tasacion': ta,
           'ajuste_zona': {'beta': a.beta, 'radio_m': 500, 'min_tasaciones': 3,
                           'nota': 'precio de oferta × exp(beta × índice de zona); índice = mediana del desvío (log) '
                                   'de las tasaciones de departamentos a 500 m frente a su distrito y año'}}
    txt = json.dumps(res, ensure_ascii=False, separators=(',', ':'))
    open(a.out, 'w', encoding='utf-8').write(txt)
    print(f'Listo: {a.out} ({len(txt) / 1e6:.1f} MB)')
    print(json.dumps({'oferta': of['metricas'], 'tasacion': ta['metricas'], 'calibracion': {'oferta': of['calibracion_k'], 'tasacion': ta['calibracion_k']}},
                     ensure_ascii=False, indent=1))


if __name__ == '__main__':
    main()
