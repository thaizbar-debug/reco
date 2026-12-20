#!/usr/bin/env python3
"""Extrae las tablas de las "Notas de Estudios del BCRP — Indicadores del mercado
inmobiliario" (PDF oficiales descargados de bcrp.gob.pe) y las consolida en
data/bcrp_notas_estudios.json.

Uso:
    python3 scripts/extraer-notas-bcrp.py <carpeta-con-pdfs> [salida.json]

Necesita `pdftotext` (poppler-utils). Toma de cada nota:
  - Cuadros 1-3: promedio ponderado de medianas de precios de venta por m²
    (12 distritos, sector de ingresos altos y sector de ingresos medios),
    en US$ corrientes y en soles constantes de 2009.
  - Tablas por distrito: precio de venta en US$/m², alquiler anual en US$/m²
    y PER (precio de venta / alquiler anual).
Si un trimestre aparece en varias notas, se queda el valor de la nota más
reciente. Solo se usan notas con la metodología de 12 distritos (desde 2019);
las anteriores (10 distritos) se listan pero no se mezclan.
"""
import glob
import json
import os
import re
import subprocess
import sys
import unicodedata

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ORD = {'primer': 1, 'segundo': 2, 'tercer': 3, 'cuarto': 4}
ROM = {'I': 1, 'II': 2, 'III': 3, 'IV': 4}
DIST = ['Barranco', 'Jesús María', 'La Molina', 'Lince', 'Magdalena', 'Miraflores', 'Pueblo Libre', 'San Borja',
        'San Isidro', 'San Miguel', 'Surco', 'Surquillo', 'Promedio']
NUM = re.compile(r'-?\d{1,3}(?:[ ,]\d{3})(?![\d,])|-?\d+,\d(?!\d)|-?\d+(?:\.\d+)?')


def sin_tildes(s):
    return ''.join(c for c in unicodedata.normalize('NFD', s) if unicodedata.category(c) != 'Mn').lower()


def nums(s):
    out = []
    for t in NUM.findall(s):
        if re.fullmatch(r'-?\d+,\d', t):
            out.append(float(t.replace(',', '.')))
        else:
            out.append(float(t.replace(' ', '').replace(',', '')))
    return out


def qkey(y, t):
    return f'{y}-T{t}'


def qsort(k):
    y, t = k.split('-T')
    return (int(y), int(t))


def leer_nota(pdf):
    txt = subprocess.run(['pdftotext', '-layout', pdf, '-'], capture_output=True, text=True, check=True).stdout
    m = re.search(r'No\.\s*(\d+)\s*[-–]\s*(\d+) de (\w+) de (\d{4})', txt)
    if not m or 'MERCADO INMOBILIARIO' not in txt[:3000].upper():
        return None
    nid = f'{int(m.group(1)):02d}-{m.group(4)}'
    ref = re.search(r'(primer|segundo|tercer|cuarto) trimestre (?:de |del )?(?:a[ñn]o )?(\d{4})', txt, re.I)
    m2 = re.search(r'DEL (IV|I{1,3})T DE (\d{4})', txt)
    ref_q = (int(m2.group(2)), ROM[m2.group(1)]) if m2 else (int(ref.group(2)), ORD[ref.group(1).lower()])
    hq = [(int(y), ROM[r]) for y, r in re.findall(r'(\d{4})\s*-\s*(IV|I{1,3})T?', txt)]
    if hq and max(hq) > ref_q:
        ref_q = max(hq)
    nd = re.search(r'Promedio simple de los (\d+) distritos', txt)
    rec = {'nota': nid, 'fecha': f'{m.group(2)} {m.group(3)} {m.group(4)}', 'ref': qkey(*ref_q),
           'distritos': int(nd.group(1)) if nd else None, 'agregado': {}, 'tablas': {}, 'avisos': []}
    lines = txt.split('\n')
    usd = [l for l in lines if re.match(r'\s*US\$ por m2\s+\d', l)]
    sol = [l for l in lines if re.match(r'\s*Soles constantes \(2009\) por m2\s+\d', l)]
    for i, sector in enumerate(['total', 'alto', 'medio']):
        for unidad, L in (('usd', usd), ('pen2009', sol)):
            if i >= len(L):
                continue
            y, t = ref_q
            serie = {}
            for x in reversed(nums(L[i].split('m2', 1)[1])):
                serie[qkey(y, t)] = x
                t -= 1
                if t == 0:
                    y, t = y - 1, 4
            rec['agregado'].setdefault(sector, {})[unidad] = serie
    for i, l in enumerate(lines):
        if not re.search(r'Cuadro\s*\d', l):
            continue
        title = ' '.join(lines[i:i + 4]).upper()
        if 'PER' in title and 'ALQUILER ANUAL' in title:
            tipo = 'per'
        elif 'ALQUILER ANUAL' in title:
            tipo = 'alquiler_anual'
        elif 'PRECIO DE VENTA EN US' in title:
            tipo = 'venta'
        else:
            continue
        j = i
        while j < min(i + 8, len(lines) - 1) and not re.search(r'\d{4}\s*-\s*I', lines[j]):
            j += 1
        qs = [qkey(int(y), ROM[r]) for y, r in re.findall(r'(\d{4})\s*-\s*(IV|I{1,3})T?', lines[j])]
        tabla = {}
        for row in lines[j + 1:j + 25]:
            if 'Fuente' in row:
                break
            name = next((d for d in DIST if sin_tildes(row.strip()).startswith(sin_tildes(d))), None)
            if not name:
                continue
            v = nums(re.sub(r'^\s*\d/', '', row.strip()[len(name):]))
            if len(v) != len(qs):
                rec['avisos'].append(f'{tipo} {name}: {len(v)} valores para {len(qs)} columnas')
                continue
            tabla[name] = dict(zip(qs, v))
        if tabla and tipo not in rec['tablas']:
            rec['tablas'][tipo] = tabla
    return rec


def main():
    if len(sys.argv) < 2:
        sys.exit('Uso: python3 scripts/extraer-notas-bcrp.py <carpeta-con-pdfs> [salida.json]')
    carpeta = sys.argv[1]
    salida = sys.argv[2] if len(sys.argv) > 2 else os.path.join(ROOT, 'data', 'bcrp_notas_estudios.json')
    notas = {}
    for pdf in sorted(glob.glob(os.path.join(carpeta, '*.pdf'))):
        r = leer_nota(pdf)
        if r and r['nota'] not in notas:
            notas[r['nota']] = r
    orden = sorted(notas.values(), key=lambda r: r['ref'])
    usadas = [r for r in orden if r['distritos'] == 12]

    agregado = {}
    for sector in ('total', 'alto', 'medio'):
        for unidad in ('usd', 'pen2009'):
            val = {}
            for r in usadas:
                val.update(r['agregado'].get(sector, {}).get(unidad, {}))
            agregado.setdefault(sector, {})[unidad] = {q: val[q] for q in sorted(val, key=qsort)}
    distritos = {}
    for tipo in ('venta', 'alquiler_anual', 'per'):
        for r in usadas:
            for d, t in r['tablas'].get(tipo, {}).items():
                distritos.setdefault(d, {}).setdefault(tipo, {}).update(t)
    for d in distritos.values():
        for tipo in d:
            d[tipo] = {q: d[tipo][q] for q in sorted(d[tipo], key=qsort)}

    out = {
        'metadata': {
            'fuente': 'BCRP — Notas de Estudios, "Indicadores del mercado inmobiliario" (datos de avisos de Urbania)',
            'url': 'https://www.bcrp.gob.pe/publicaciones/notas-de-estudios.html',
            'que_mide': 'Precios de oferta (avisos), no de cierre. Promedio ponderado de las medianas por m² de 12 distritos '
                        '(sector alto: Barranco, La Molina, Miraflores, San Borja, San Isidro, Surco; sector medio: '
                        'Jesús María, Lince, Magdalena, Pueblo Libre, San Miguel, Surquillo). PER = precio de venta / '
                        'alquiler anual por m² (años de alquiler para recuperar la compra).',
            'regla': 'Si un trimestre aparece en varias notas, vale la nota más reciente. Solo notas de 12 distritos.',
            'notas_usadas': [{'nota': r['nota'], 'fecha': r['fecha'], 'trimestre': r['ref']} for r in usadas],
            'notas_no_usadas': [{'nota': r['nota'], 'trimestre': r['ref'], 'motivo': 'metodología de 10 distritos'}
                                for r in orden if r['distritos'] != 12],
            'avisos_lectura': {r['nota']: r['avisos'] for r in orden if r['avisos']},
        },
        'agregado': agregado,
        'distritos': distritos,
    }
    with open(salida, 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, separators=(',', ':'))
        f.write('\n')
    t = agregado['total']['usd']
    print(f'OK {os.path.relpath(salida, ROOT)} · {len(usadas)} notas · agregado {min(t, key=qsort)} a {max(t, key=qsort)}')


if __name__ == '__main__':
    main()
