#!/usr/bin/env python3
"""Valorizador · Fase 0 — línea base y primer modelo (departamentos, Lima Metropolitana).

Lee la tabla de scripts/valorizador/tabla.js y mide, con datos que el modelo NO vio:
  · Línea base: la mediana del distrito del año (lo que hoy publica Reco).
  · Modelo: gradient boosting (LightGBM) por cuantiles sobre el log del precio por m²,
    con distrito, fecha, área, dormitorios, baños, cocheras, piso, vista y antigüedad.
    p50 = valor; p25–p75 = rango; p10–p90 = rango amplio (para decidir si se muestra).
  · Oferta → cierre: el modelo se entrena SOLO con oferta (BCRP + ReCo). Los cierres de
    SUNARP se usan aparte para medir cuánto difiere el cierre de la oferta.

Escribe metricas.json e informe.md en la carpeta de salida (fuera del repositorio: la
tabla trae precios protegidos). No guarda el modelo todavía (Fase 1).

Uso: python3 scripts/valorizador/entrenar.py <tabla.csv> <carpeta-salida>
Requiere: pip install lightgbm pandas numpy
"""
import json
import os
import sys

import lightgbm as lgb
import numpy as np
import pandas as pd

SEMILLA = 42
DESDE = 2015          # años anteriores: otro mercado, otra calidad de datos
MIN_N = 10            # misma regla que la web: medianas con 10 o más datos
COMPLETO = ['key', 't', 'area', 'dorm', 'banos', 'cochera', 'piso', 'vista', 'antig']
BASICO = ['key', 't', 'area', 'dorm', 'banos', 'cochera']   # lo que pediría el formulario corto
CUANTILES = [0.1, 0.25, 0.5, 0.75, 0.9]
PARAMS = dict(n_estimators=600, learning_rate=0.05, num_leaves=63, min_child_samples=30,
              subsample=0.8, subsample_freq=1, colsample_bytree=0.9, verbose=-1, random_state=SEMILLA)


def metricas(real, pred, lo=None, hi=None, lo2=None, hi2=None):
    e = np.abs(pred / real - 1)
    m = {'n': int(len(real)), 'error_mediano_pct': round(float(np.median(e)) * 100, 1),
         'dentro_10_pct': round(float(np.mean(e <= .10)) * 100, 1), 'dentro_20_pct': round(float(np.mean(e <= .20)) * 100, 1)}
    if lo is not None:
        m['cobertura_p25_p75_pct'] = round(float(np.mean((real >= lo) & (real <= hi))) * 100, 1)
        m['ancho_p25_p75_pct'] = round(float(np.median((hi - lo) / pred)) * 100, 1)
    if lo2 is not None:
        m['cobertura_p10_p90_pct'] = round(float(np.mean((real >= lo2) & (real <= hi2))) * 100, 1)
        m['ancho_p10_p90_pct'] = round(float(np.median((hi2 - lo2) / pred)) * 100, 1)
    return m


def preparar(df, cols, cats):
    X = df[cols].copy()
    X['key'] = pd.Categorical(X['key'], categories=cats)
    X['area'] = np.log(X['area'])
    return X


def entrenar(train, cols, cats):
    X, y = preparar(train, cols, cats), np.log(train['usd_m2'].values)
    return {q: lgb.LGBMRegressor(objective='quantile', alpha=q, **PARAMS).fit(X, y) for q in CUANTILES}


def predecir(modelos, df, cols, cats):
    X = preparar(df, cols, cats)
    P = {q: np.exp(m.predict(X)) for q, m in modelos.items()}
    # los cuantiles se estiman por separado: se ordenan para que nunca se crucen
    arr = np.sort(np.vstack([P[q] for q in CUANTILES]), axis=0)
    return {q: arr[i] for i, q in enumerate(CUANTILES)}


def base_mediana(train, test, por_anio=True):
    """Mediana del distrito (del mismo año si por_anio) con 10+ datos; si no, la de Lima."""
    g = ['key', 'anio'] if por_anio else ['key']
    med = train.groupby(g)['usd_m2'].agg(['median', 'size'])
    med = med[med['size'] >= MIN_N]['median']
    lima = train.groupby('anio')['usd_m2'].median() if por_anio else pd.Series({0: train['usd_m2'].median()})
    out = []
    for _, r in test.iterrows():
        k = (r['key'], r['anio']) if por_anio else r['key']
        out.append(med.get(k, lima.get(r['anio'] if por_anio else 0, train['usd_m2'].median())))
    return np.array(out, dtype=float)


def main(tabla, salida):
    os.makedirs(salida, exist_ok=True)
    df = pd.read_csv(tabla)
    df = df[df['anio'] >= DESDE].reset_index(drop=True)
    oferta = df[df['precio_tipo'] == 'oferta'].reset_index(drop=True)
    cierre = df[df['precio_tipo'] == 'cierre'].reset_index(drop=True)
    cats = sorted(oferta['key'].unique())
    rng = np.random.default_rng(SEMILLA)
    ultimo = int(oferta['anio'].max())
    res = {'datos': {
        'oferta_por_fuente': oferta['fuente'].value_counts().to_dict(),
        'oferta_por_anio': {int(k): int(v) for k, v in oferta['anio'].value_counts().sort_index().items()},
        'cierres_sunarp': int(len(cierre)),
        'cierres_por_anio': {int(k): int(v) for k, v in cierre['anio'].value_counts().sort_index().items()},
        'distritos': len(cats), 'desde': DESDE, 'ultimo_anio': ultimo}}

    # ── Prueba 1: inmuebles del año en curso que el modelo no vio (20% al azar) ──
    # Simula el uso real: alguien consulta hoy un departamento. La línea base usa la
    # mediana del distrito del mismo año, calculada con el resto de los datos.
    es_test = (oferta['anio'] == ultimo) & (rng.random(len(oferta)) < 0.2)
    es_test |= (oferta['fuente'] == 'ReCo') & (rng.random(len(oferta)) < 0.3)
    train, test = oferta[~es_test], oferta[es_test].reset_index(drop=True)
    base = base_mediana(train, test)
    prueba1 = {'linea_base_mediana_distrito': metricas(test['usd_m2'].values, base)}
    modelos = {}
    for nombre, cols in [('modelo_completo', COMPLETO), ('modelo_basico', BASICO)]:
        modelos[nombre] = entrenar(train, cols, cats)
        P = predecir(modelos[nombre], test, cols, cats)
        prueba1[nombre] = metricas(test['usd_m2'].values, P[0.5], P[0.25], P[0.75], P[0.1], P[0.9])
        if nombre == 'modelo_completo':
            Pc = P
    # Por fuente: los avisos de ReCo son el caso de uso de la plataforma
    por_fuente = {}
    for f in test['fuente'].unique():
        i = (test['fuente'] == f).values
        por_fuente[f] = {'linea_base': metricas(test['usd_m2'].values[i], base[i]),
                         'modelo': metricas(test['usd_m2'].values[i], Pc[0.5][i], Pc[0.25][i], Pc[0.75][i], Pc[0.1][i], Pc[0.9][i])}
    prueba1['por_fuente'] = por_fuente
    # Por distrito (los que tienen 50+ casos de prueba)
    por_d = {}
    for k, g in test.groupby('key'):
        if len(g) < 50:
            continue
        i = g.index.values
        por_d[g['distrito'].iloc[0]] = {'n': int(len(g)), 'base': metricas(g['usd_m2'].values, base[i])['error_mediano_pct'],
                                        'modelo': metricas(g['usd_m2'].values, Pc[0.5][i])['error_mediano_pct']}
    prueba1['por_distrito'] = dict(sorted(por_d.items(), key=lambda x: -x[1]['n']))
    # Importancia de cada dato (ganancia), modelo completo p50
    imp = modelos['modelo_completo'][0.5].booster_.feature_importance('gain')
    prueba1['importancia_pct'] = {c: round(float(v) / float(imp.sum()) * 100, 1) for c, v in sorted(zip(COMPLETO, imp), key=lambda x: -x[1])}
    res['prueba_inmuebles_no_vistos'] = prueba1

    # ── Prueba 2: hacia adelante — entrenar hasta el año anterior y valorizar el año en curso ──
    # Mide qué pasa si el modelo no se reentrena: muestra cada cuánto conviene hacerlo.
    tr2, te2 = oferta[oferta['anio'] < ultimo], oferta[oferta['anio'] == ultimo].reset_index(drop=True)
    m2 = entrenar(tr2, COMPLETO, cats)
    P2 = predecir(m2, te2, COMPLETO, cats)
    b2 = base_mediana(tr2[tr2['anio'] == ultimo - 1].assign(anio=ultimo), te2)   # mediana del año anterior
    res['prueba_sin_reentrenar'] = {'linea_base_mediana_anio_anterior': metricas(te2['usd_m2'].values, b2),
                                    'modelo_hasta_anio_anterior': metricas(te2['usd_m2'].values, P2[0.5], P2[0.25], P2[0.75], P2[0.1], P2[0.9])}

    # ── Prueba 3: cierres SUNARP — oferta estimada vs. precio de cierre ──
    # Con el modelo entrenado con toda la oferta: ¿cuánto se aleja el cierre de la oferta
    # estimada para ese mismo inmueble y fecha? El factor se mide con validación cruzada
    # (5 partes) para no medirlo con los mismos casos que se evalúan.
    if len(cierre) >= 50:
        mt = entrenar(oferta, COMPLETO, cats)
        cierre_ok = cierre[cierre['key'].isin(cats)].reset_index(drop=True)
        Pk = predecir(mt, cierre_ok, COMPLETO, cats)
        ratio = cierre_ok['usd_m2'].values / Pk[0.5]
        folds = rng.integers(0, 5, len(cierre_ok))
        aj = np.empty(len(cierre_ok))
        for f in range(5):
            aj[folds == f] = Pk[0.5][folds == f] * np.median(ratio[folds != f])
        b3 = base_mediana(oferta, cierre_ok, por_anio=True)
        res['prueba_cierres_sunarp'] = {
            'n': int(len(cierre_ok)), 'cierre_vs_oferta_estimada_pct': round((float(np.median(ratio)) - 1) * 100, 1),
            'por_anio_pct': {int(y): round((float(np.median(ratio[(cierre_ok['anio'] == y).values])) - 1) * 100, 1)
                             for y in sorted(cierre_ok['anio'].unique()) if (cierre_ok['anio'] == y).sum() >= MIN_N},
            'oferta_mediana_distrito_sin_ajuste': metricas(cierre_ok['usd_m2'].values, b3),
            'modelo_sin_ajuste': metricas(cierre_ok['usd_m2'].values, Pk[0.5]),
            'modelo_con_ajuste_oferta_a_cierre': metricas(cierre_ok['usd_m2'].values, aj)}

    # ── Prueba 4: tasaciones (otro tipo de precio) ──
    tas = df[df['precio_tipo'] == 'tasacion'].reset_index(drop=True)
    tas = tas[tas['key'].isin(cats)].reset_index(drop=True)
    if len(tas) >= 100:
        res['prueba_tasaciones'] = prueba_tasaciones(oferta, tas, train, test, cats, rng, prueba1['modelo_completo'])
        res['ubicacion'] = efecto_ubicacion(tas, oferta[oferta['fuente'] == 'ReCo'])

    with open(os.path.join(salida, 'metricas.json'), 'w') as fh:
        json.dump(res, fh, ensure_ascii=False, indent=2)
    print(json.dumps(res, ensure_ascii=False, indent=2))


def prueba_tasaciones(oferta, tas, train, test, cats, rng, ref):
    """¿Qué aportan las tasaciones? Nunca se mezclan como si fueran oferta: entran con
    una marca (es_tasacion) para que el modelo aprenda la diferencia entre ambos precios."""
    out = {'n': int(len(tas)), 'por_anio': {int(k): int(v) for k, v in tas['anio'].value_counts().sort_index().items()}}
    # a) diferencia tasación vs. oferta estimada para el mismo distrito, fecha y área
    mt = entrenar(oferta, COMPLETO, cats)
    P = predecir(mt, tas, COMPLETO, cats)
    ratio = tas['usd_m2'].values / P[0.5]
    out['tasacion_vs_oferta_estimada_pct'] = round((float(np.median(ratio)) - 1) * 100, 1)
    out['tasacion_vs_oferta_por_anio_pct'] = {int(y): round((float(np.median(ratio[(tas['anio'] == y).values])) - 1) * 100, 1)
                                             for y in sorted(tas['anio'].unique()) if (tas['anio'] == y).sum() >= MIN_N}
    # b) modelo de oferta entrenado también con tasaciones (marcadas): ¿mejora la oferta?
    cols = COMPLETO + ['avenida', 'es_tasacion']
    tr = pd.concat([train.assign(es_tasacion=0), tas.assign(es_tasacion=1)], ignore_index=True)
    m = entrenar(tr, cols, cats)
    Pb = predecir(m, test.assign(es_tasacion=0), cols, cats)
    out['oferta_sin_tasaciones'] = ref
    out['oferta_con_tasaciones'] = metricas(test['usd_m2'].values, Pb[0.5], Pb[0.25], Pb[0.75], Pb[0.1], Pb[0.9])
    i = (test['fuente'] == 'ReCo').values
    out['oferta_con_tasaciones_solo_reco'] = metricas(test['usd_m2'].values[i], Pb[0.5][i])
    # c) estimar el valor de TASACIÓN de un inmueble (validación cruzada, 5 partes)
    folds = rng.integers(0, 5, len(tas))
    pred, base = np.empty(len(tas)), np.empty(len(tas))
    for f in range(5):
        tr_t, te_t = tas[folds != f], tas[folds == f]
        mm = entrenar(pd.concat([oferta.assign(es_tasacion=0), tr_t.assign(es_tasacion=1)], ignore_index=True), cols, cats)
        pred[folds == f] = predecir(mm, te_t.assign(es_tasacion=1), cols, cats)[0.5]
        base[folds == f] = base_mediana(tr_t, te_t, por_anio=False)
    out['estimar_tasacion'] = {'linea_base_mediana_distrito': metricas(tas['usd_m2'].values, base),
                               'modelo': metricas(tas['usd_m2'].values, pred)}
    return out


def efecto_ubicacion(tas, reco):
    """Peso de estar en avenida o esquina, comparando dentro del mismo distrito y año
    (efectos fijos) y controlando el área: así no se confunde con 'distrito caro'."""
    def fe(df, flag, ctrl):
        df = df.dropna(subset=[flag]).copy()
        df['g'] = df['key'] + '|' + df['anio'].astype(str)
        df = df[df.groupby('g')['g'].transform('size') >= MIN_N]
        if df[flag].sum() < MIN_N or (1 - df[flag]).sum() < MIN_N:
            return None
        y = np.log(df['usd_m2']); y = y - y.groupby(df['g']).transform('mean')
        X = df[[flag] + ctrl].astype(float).fillna(df[ctrl].median() if ctrl else 0)
        X = X - X.groupby(df['g']).transform('mean')
        b = np.linalg.lstsq(X.values, y.values, rcond=None)[0]
        return {'efecto_pct': round(float(np.exp(b[0]) - 1) * 100, 1), 'n': int(len(df)), 'con_marca': int(df[flag].sum())}
    t2 = tas.assign(larea=np.log(tas['area']))
    r2 = reco.assign(larea=np.log(reco['area']))
    return {'tasaciones_depa_avenida': fe(t2, 'avenida', ['esquina', 'larea']),
            'tasaciones_depa_esquina': fe(t2, 'esquina', ['avenida', 'larea']),
            'avisos_reco_avenida': fe(r2, 'avenida', ['larea'])}


if __name__ == '__main__':
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
