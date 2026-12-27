#!/usr/bin/env python3
"""Valorizador · ¿Cuánto mejora el modelo de TASACIÓN con la ubicación?

Lee las tasaciones ubicadas en el mapa (salida de geocodificar-tasaciones.js) y mide,
con validación cruzada (5 partes), el error al estimar el valor de tasación por m² con:

  0. Línea base: mediana del distrito, tipo y año (con 10+ datos).
  1. Modelo básico: tipo, distrito, año y área.
  2. + avenida y esquina (leídas de la dirección).
  3. + coordenadas (lat/lng).
  4. + comparables cercanos: mediana de las tasaciones del mismo tipo a 300 m y 500 m
     (±1 año) y del mismo edificio, calculadas SOLO con las tasaciones de entrenamiento.

Dos escenarios:
  · "inmueble cualquiera": partes al azar (puede haber otras tasaciones del mismo edificio).
  · "edificio nuevo": el edificio entero queda fuera del entrenamiento (lo que pasa cuando
    alguien consulta un inmueble donde nunca hubo una tasación).

Limpieza antes de medir: solo Lima Metropolitana, ubicadas por número de puerta o calle,
tipos departamento / casa / terreno / comercial, y una sola vez las tasaciones repetidas
(mismo tipo, año, valor por m² y punto: lotes de una habilitación tasados juntos o el
mismo inmueble tasado varias veces).

Solo imprime cifras agregadas: ninguna tasación individual sale del archivo de entrada.

Uso (Cloud Shell):
  python3 -m venv ~/venv && ~/venv/bin/pip install -r scripts/valorizador/requirements.txt
  ~/venv/bin/python scripts/valorizador/modelo-tasaciones.py ~/tas_geo.json ~/modelo_ubicacion.json
"""
import json
import math
import re
import sys
import unicodedata
from collections import defaultdict

import lightgbm as lgb
import numpy as np
import pandas as pd

SEMILLA = 42
MIN_N = 10
TIPOS = ['depa', 'casa', 'terreno', 'comercial']
LIMA_METRO = 'Lima Metropolitana'
PARAMS = dict(objective='quantile', learning_rate=0.05, num_leaves=31, min_data_in_leaf=20, bagging_fraction=0.8,
              bagging_freq=1, feature_fraction=0.9, verbose=-1, seed=SEMILLA)
RONDAS = 500


def entrenar(X, y, alpha):
    # API nativa de LightGBM (no necesita scikit-learn)
    return lgb.train({**PARAMS, 'alpha': alpha}, lgb.Dataset(X, y, categorical_feature=[c for c in ('tipo', 'key') if c in X.columns]), RONDAS)

VIA = r'(?:av(?:enida|da)?|calle|ca|jr|jiron|pasaje|psje|pje|malecon|prolongacion|prol|alameda|carretera|paseo|ovalo)'
# Mismas reglas que tabla.js / analizar-ubicacion.js
RE_AV = re.compile(r'(?:^|[\s,(:])(?:av|avda|avenida)\b')
RE_ESQ = re.compile(r'esquina|\besq\b|interseccion|cruce de')
RE_DOS_VIAS = re.compile(r'\b' + VIA + r'\.?\s+[^,;]+?\d+[^,;]*?\sy\s+(?:por\s+(?:el|la)\s+)?' + VIA + r'\.?\s')


def norm(s):
    s = unicodedata.normalize('NFD', str(s or '').lower())
    return re.sub(r'\s+', ' ', ''.join(c for c in s if unicodedata.category(c) != 'Mn')).strip()


def dist_m(lat1, lng1, lat2, lng2):
    r = math.pi / 180
    h = math.sin((lat2 - lat1) * r / 2) ** 2 + math.cos(lat1 * r) * math.cos(lat2 * r) * math.sin((lng2 - lng1) * r / 2) ** 2
    return 2 * 6371000 * math.asin(math.sqrt(h))


def metricas(real, pred, lo=None, hi=None):
    ok = np.isfinite(pred)
    real, pred = real[ok], pred[ok]
    if not len(real):
        return None
    e = np.abs(pred / real - 1)
    m = {'n': int(len(real)), 'error_mediano_pct': round(float(np.median(e)) * 100, 1),
         'dentro_10_pct': round(float(np.mean(e <= .10)) * 100, 1), 'dentro_20_pct': round(float(np.mean(e <= .20)) * 100, 1)}
    if lo is not None:
        lo, hi = lo[ok], hi[ok]
        m['cobertura_p25_p75_pct'] = round(float(np.mean((real >= lo) & (real <= hi))) * 100, 1)
    return m


def cargar(path):
    regs = json.load(open(path, encoding='utf-8')).get('registros', [])
    cuenta = defaultdict(int)
    filas, vistos = [], set()
    for r in regs:
        if r.get('region') != LIMA_METRO: cuenta['fuera de Lima Metropolitana'] += 1; continue
        if r.get('lat') is None or r.get('nivel') not in ('numero', 'calle'): cuenta['sin ubicación precisa'] += 1; continue
        if r.get('tipo') not in TIPOS: cuenta['tipo sin clasificar (edificio entero, lote matriz, solo estacionamiento)'] += 1; continue
        if not (r.get('vu') or 0) > 0: cuenta['sin valor'] += 1; continue
        firma = (r['tipo'], r['anio'], round(r['vu']), round(r['lat'], 4), round(r['lng'], 4))
        if firma in vistos: cuenta['repetida (mismo tipo, año, valor y punto)'] += 1; continue
        vistos.add(firma)
        u = norm(r.get('ubic'))
        filas.append(dict(tipo=r['tipo'], key=r['key'], anio=int(r['anio']), vu=float(r['vu']),
                          larea=math.log(r['area']) if r.get('area') else np.nan,
                          lat=float(r['lat']), lng=float(r['lng']), es_calle=1 if r['nivel'] == 'calle' else 0,
                          avenida=1 if RE_AV.search(u) else 0,
                          esquina=1 if (RE_ESQ.search(u) or RE_DOS_VIAS.search(u)) else 0,
                          edificio=f"{round(r['lat'], 4)},{round(r['lng'], 4)}"))
    return pd.DataFrame(filas), dict(cuenta)


CELDA = 0.005


def vecinos(tr, te, mismo_conjunto):
    """Mediana de vecinos (mismo tipo, ±1 año) del conjunto de entrenamiento `tr` para cada fila de `te`.
    Solo se usan como comparables las ubicadas por número de puerta (las de calle pueden caer lejos)."""
    idx = defaultdict(list)
    trn = tr[tr['es_calle'] == 0]
    for i, (la, ln) in zip(trn.index, zip(trn['lat'], trn['lng'])):
        idx[(math.floor(la / CELDA), math.floor(ln / CELDA))].append(i)
    T, A, LA, LN, V = trn['tipo'].to_dict(), trn['anio'].to_dict(), trn['lat'].to_dict(), trn['lng'].to_dict(), trn['vu'].to_dict()
    out = {k: [] for k in ('med300', 'n300', 'med500', 'n500', 'med_edif', 'n_edif')}
    for i, r in te.iterrows():
        cy, cx = math.floor(r['lat'] / CELDA), math.floor(r['lng'] / CELDA)
        v300, v500, ved = [], [], []
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                for j in idx.get((cy + dy, cx + dx), ()):
                    if (mismo_conjunto and j == i) or T[j] != r['tipo'] or abs(A[j] - r['anio']) > 1:
                        continue
                    d = dist_m(r['lat'], r['lng'], LA[j], LN[j])
                    if d <= 500: v500.append(V[j])
                    if d <= 300: v300.append(V[j])
                    if d <= 15: ved.append(V[j])
        for nom, v in (('300', v300), ('500', v500), ('_edif', ved)):
            out['med' + nom].append(float(np.median(v)) if v else np.nan)
            out['n' + nom].append(len(v))
    f = pd.DataFrame(out, index=te.index)
    for c in ('med300', 'med500', 'med_edif'):
        f['l' + c] = np.log(f[c])
    return f[['lmed300', 'n300', 'lmed500', 'n500', 'lmed_edif', 'n_edif']]


BASICO = ['tipo', 'key', 'anio', 'larea']
MODELOS = {
    '1_basico': BASICO,
    '2_mas_avenida_esquina': BASICO + ['avenida', 'esquina'],
    '3_mas_coordenadas': BASICO + ['avenida', 'esquina', 'lat', 'lng', 'es_calle'],
    '4_mas_comparables_cercanos': BASICO + ['avenida', 'esquina', 'lat', 'lng', 'es_calle',
                                            'lmed300', 'n300', 'lmed500', 'n500', 'lmed_edif', 'n_edif'],
}


def preparar(df, cats):
    X = df.copy()
    for c in ('tipo', 'key'):
        X[c] = pd.Categorical(X[c], categories=cats[c])
    return X


def linea_base(tr, te):
    g1 = tr.groupby(['tipo', 'key', 'anio'])['vu'].agg(['median', 'size'])
    g2 = tr.groupby(['tipo', 'key'])['vu'].agg(['median', 'size'])
    out = []
    for t, k, a in zip(te['tipo'], te['key'], te['anio']):
        v = np.nan
        if (t, k, a) in g1.index and g1.loc[(t, k, a), 'size'] >= MIN_N: v = g1.loc[(t, k, a), 'median']
        elif (t, k) in g2.index and g2.loc[(t, k), 'size'] >= MIN_N: v = g2.loc[(t, k), 'median']
        out.append(v)
    return np.array(out, dtype=float)


def evaluar(df, grupos, cats):
    rng = np.random.default_rng(SEMILLA)
    ug = pd.unique(grupos)
    asign = dict(zip(ug, rng.integers(0, 5, len(ug))))
    fold = np.array([asign[g] for g in grupos])
    pred = {m: np.full(len(df), np.nan) for m in ['0_linea_base', *MODELOS]}
    lo, hi = np.full(len(df), np.nan), np.full(len(df), np.nan)
    imp = defaultdict(float)
    for f in range(5):
        tr, te = df[fold != f], df[fold == f]
        pred['0_linea_base'][fold == f] = linea_base(tr, te)
        vtr, vte = vecinos(tr, tr, True), vecinos(tr, te, False)
        Xtr, Xte = preparar(pd.concat([tr, vtr], axis=1), cats), preparar(pd.concat([te, vte], axis=1), cats)
        y = np.log(tr['vu'].values)
        for nom, cols in MODELOS.items():
            m = entrenar(Xtr[cols], y, 0.5)
            pred[nom][fold == f] = np.exp(m.predict(Xte[cols]))
            if nom == '4_mas_comparables_cercanos':
                for c, g in zip(cols, m.feature_importance('gain')): imp[c] += g
                for a, arr in ((0.25, lo), (0.75, hi)):
                    arr[fold == f] = np.exp(entrenar(Xtr[cols], y, a).predict(Xte[cols]))
    real = df['vu'].values
    res = {}
    for t in ['todos', *TIPOS]:
        i = np.ones(len(df), bool) if t == 'todos' else (df['tipo'] == t).values
        if i.sum() < MIN_N: continue
        res[t] = {m: metricas(real[i], p[i], *((lo[i], hi[i]) if m == '4_mas_comparables_cercanos' else ())) for m, p in pred.items()}
    tot = sum(imp.values()) or 1
    res['importancia_modelo_4_pct'] = {c: round(v / tot * 100, 1) for c, v in sorted(imp.items(), key=lambda x: -x[1])}
    return res


def main():
    if len(sys.argv) < 2:
        print(__doc__); sys.exit(1)
    df, excluidas = cargar(sys.argv[1])
    df = df.reset_index(drop=True)
    cats = {c: sorted(df[c].unique()) for c in ('tipo', 'key')}
    res = {'tasaciones_usadas': int(len(df)), 'por_tipo': df['tipo'].value_counts().to_dict(),
           'excluidas': excluidas,
           'inmueble_cualquiera': evaluar(df, np.arange(len(df)), cats),
           'edificio_nuevo': evaluar(df, df['edificio'].values, cats)}
    txt = json.dumps(res, ensure_ascii=False, indent=1)
    if len(sys.argv) > 2:
        open(sys.argv[2], 'w', encoding='utf-8').write(txt)
        print('Resumen guardado en', sys.argv[2])
    print(txt)


if __name__ == '__main__':
    main()
