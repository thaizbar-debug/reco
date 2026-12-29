# Valorizador de Reco

Valor referencial de un inmueble (primero departamentos de Lima Metropolitana) con un
modelo propio, para la consulta "¿Cuánto vale mi inmueble?" y el "Valor estimado Reco"
de cada aviso. Mismas reglas que el resto de las cifras: datos reales y validados,
`assets/mercado-reglas.js`, sin mezclar oferta, cierre y tasación.

## Fase 0 (hecha): datos y prueba del modelo

1. **Tabla de entrenamiento**:
   `node scripts/valorizador/tabla.js --bcrp <bd-desagregada-venta.xlsx> --hist <historicos.json> --tas <tasaciones.xlsx> --out <fuera-del-repo>/tabla.csv`
   - BCRP: base desagregada oficial de avisos (área, dormitorios, baños, cocheras, piso,
     vista, antigüedad). Precio de oferta.
   - ReCo: avisos de venta de la plataforma. Precio de oferta.
   - SUNARP: cierres. Solo para medir y ajustar oferta → cierre; no entran al
     entrenamiento de oferta.
   - La tabla trae precios protegidos: el script se niega a escribirla dentro del repo.
2. **Prueba**: `pip install -r scripts/valorizador/requirements.txt` y
   `python3 scripts/valorizador/entrenar.py <tabla.csv> <carpeta-salida>`.
   LightGBM por cuantiles (p10, p25, p50, p75, p90) sobre el log del precio por m².
   Escribe `metricas.json` (fuera del repo).

### Resultado (oferta, departamentos, Lima Metropolitana, dic. 2026)

| Prueba | Mediana del distrito (hoy) | Modelo |
|---|---|---|
| Inmuebles de 2026 que el modelo no vio (1,687) | error 15,3% · 61% dentro de ±20% | **error 10,5% · 78% dentro de ±20%** |
| Solo avisos de ReCo (163) | 16,4% | **12,5%** |
| Sin reentrenar (entrenado hasta 2025, valoriza 2026) | 17,3% | **11,1%** |
| Formulario corto (distrito, área, dorm., baños, cochera) | — | 12,6% |

- Lo que más pesa: distrito (50%), antigüedad (15%), área (11%), cochera y fecha (9% c/u).
- Rangos: el p25–p75 cubre 43% de los casos (debería 50%) y el p10–p90, 76% (debería 80%):
  hay que calibrarlos en la Fase 1 antes de mostrarlos.
- Falta ubicación fina (zona/manzana): la base del BCRP no trae coordenadas y las
  tasaciones no tienen dirección geocodificada. Es la mejora más grande pendiente.

### Tasaciones y ubicación (prueba del 24/12/2026)

- **Tasaciones de departamentos (4,551, Lima Metropolitana, 2017–2023)**: el valor unitario
  de tasación sale **+17% sobre la oferta** del mismo distrito, año y área (no más bajo).
  Probablemente por cómo se mide el área (el valor unitario de la tasación no incluye
  cocheras ni depósitos, que se valoran aparte); hay que confirmarlo con Vanet antes de
  usarlo como referencia "conservadora".
  - Agregarlas al modelo de **oferta** no lo mejora (10,5% → 10,9%): no se usan para eso.
  - Sirven para un **valor de tasación estimado** aparte: error 14,8% (mediana del
    distrito: 20,0%).
- **Ubicación leída de la dirección tasada** (mismo distrito y año):
  - Departamento en avenida: **+12%** (controlando el área).
  - Casa en avenida: **+54%**; terreno en avenida: **+31%**; terreno en esquina: **+33%**.
  - Varía mucho por distrito (casas y terrenos en avenida: La Victoria +93%, Miraflores
    +55%, Surco +38%, San Isidro +31%).
  - En los avisos de ReCo la etiqueta "Avenida" no distingue (está en casi la mitad de los
    avisos): hay que pedir el dato en el formulario o calcularlo con el mapa.

### Ubicar las tasaciones en el mapa (geocodificación)

Las tasaciones solo traen la dirección escrita. Para usarlas en el mapa (capa de
tasaciones, avenida, esquina, zona) hay que convertirla en coordenadas con HERE, el
mismo servicio que usa la plataforma al publicar avisos.

- De 15,934 tasaciones de Lima Metropolitana: 9,848 traen calle y número, 1,868 solo
  la calle, 2,834 solo la urbanización y 1,384 no traen dirección utilizable.
- Solo se suben las que quedan ubicadas por número o calle; las demás quedan fuera.
- Un resultado que cae fuera del distrito de la tasación se descarta.

Pasos (Google Cloud Shell, con el Excel descargado del Drive de ReCo):

1. `export HERE_API_KEY=<clave de servidor de HERE>` (la de `functions/.env`, sin
   restricción de dominio).
2. `node scripts/valorizador/geocodificar-tasaciones.js ~/tasaciones.xlsx ~/tas_geo.json`
   (unas 14,500 consultas, ~1 hora; si se corta, se vuelve a correr y sigue).
3. `NODE_PATH=functions/node_modules node scripts/valorizador/subir-tasaciones-firestore.js ~/tas_geo.json`
   → `_marketProtected/tasaciones_geo` (solo administradores).
4. Se ven en admin → Mercado → **Tasaciones**: mapa con filtros por tipo, año y distrito,
   color por quintil y el valor típico solo con 10 o más tasaciones.

### Resultado de la primera pasada (26/12/2026)

15,912 tasaciones: 8,191 ubicadas por número de puerta, 2,216 solo por calle (las 10,407
que se subieron), 1,215 por urbanización, 1,871 solo por distrito y 2,419 sin ubicar.

### Segunda pasada (las que no quedaron ubicadas)

`node scripts/valorizador/geocodificar-tasaciones.js <tasaciones.xlsx> ~/tas_geo.json --reintentar [--dry] [--max-consultas N]`

Prueba la calle sin la urbanización, la calle sin número y las otras calles de la
dirección. Máximo 2 consultas por tasación y 9,000 en total por defecto (cupo gratuito
de HERE: 30,000 al mes). Luego se vuelve a correr `subir-tasaciones-firestore.js`.

### Ubicación y comparables cercanos

`node scripts/valorizador/analizar-ubicacion.js ~/tas_geo.json`

Solo imprime cifras agregadas, sin ninguna tasación individual. Con las tasaciones
ubicadas por número de puerta mide:
- **Comparables cercanos:** la mediana de las tasaciones del mismo tipo a 300 m y a 500 m
  (±1 año), con y sin las del mismo edificio, frente a la mediana del distrito y año.
- **Avenida y esquina por zona:** el premio comparando con vecinos de la misma zona
  (celdas de unos 400 m) y no con el distrito entero, controlando el área y el año.
  "Esquina" = la dirección dice esquina o nombra dos vías con número unidas por "y".

### Modelo de tasación con ubicación

```
python3 -m venv ~/venv && ~/venv/bin/pip install -r scripts/valorizador/requirements.txt
~/venv/bin/python scripts/valorizador/modelo-tasaciones.py ~/tas_geo.json ~/modelo_ubicacion.json
```

Validación cruzada en 5 partes: línea base (mediana del distrito, tipo y año) frente al modelo
básico (tipo, distrito, año y área) y sus tres versiones con más datos: + avenida y esquina,
+ coordenadas, + comparables cercanos (tasaciones a 300 m, a 500 m y del mismo edificio,
calculadas solo con las de entrenamiento). Se mide en dos escenarios: "inmueble cualquiera"
y "edificio nuevo", que deja fuera del entrenamiento el edificio entero. Las tasaciones
repetidas (mismo tipo, año, valor y punto) cuentan una sola vez. Solo imprime cifras
agregadas.

### Tasaciones como índice de zona para el precio de oferta

```
node scripts/valorizador/tabla.js --out ~/avisos.csv
~/venv/bin/python scripts/valorizador/indice-zona.py ~/tas_geo.json ~/avisos.csv ~/indice_zona.json
```

Las tasaciones no se mezclan con la oferta. Solo aportan, para cada aviso, cuánto se alejan
las tasaciones a 300 m y a 500 m de la media de su distrito y año. Eso indica qué tan cara es
la cuadra frente al resto del distrito. Se mide con los avisos de venta de departamentos de
ReCo, que tienen coordenadas, usando validación cruzada repetida (5 × 5 partes).

Resultado (diciembre 2026, 392 avisos, 3 223 tasaciones de departamentos): con partes al
azar, coordenadas e índice bajan el error de 13,4% a 10,2%, pero casi todo es efecto del mismo
proyecto. Con la cuadra fuera del entrenamiento ("cuadra nueva", el caso real de una dirección
sin avisos), ningún modelo entrenado solo con los avisos de ReCo le gana a la mediana del distrito
(16,3%); el índice como ajuste simple la baja a 15,5% (coeficiente 0,27). Se usa así: un ajuste
pequeño sobre el modelo de oferta de la Fase 0.

## Fase 1 (en curso): valorizador en el admin

Admin → Mercado → **Valorizador** (solo administradores). Da dos cifras que nunca se mezclan:

- **Precio de oferta estimado** (departamentos): modelo de la Fase 0 (BCRP + avisos de ReCo)
  × `exp(0,27 × índice de zona)`, con el índice de las tasaciones de departamentos a 500 m
  (3 o más; si no, sin ajuste).
- **Valor de tasación estimado** (departamento, casa, terreno, comercial): tipo, distrito, año,
  área, avenida, esquina y coordenadas; necesita el punto en el mapa.

Los rangos (p25–p75) se calibran con datos que el modelo no vio para que contengan el valor
real la mitad de las veces (sin calibrar quedaban en 38%).

Pasos en Cloud Shell, con la tabla de la Fase 0 (`~/tabla.csv`) y las tasaciones ubicadas
(`~/tas_geo.json`):

```
cd ~/reco && git checkout main && git pull
~/venv/bin/python scripts/valorizador/exportar-modelo.py --tabla ~/tabla.csv --tas ~/tas_geo.json --out ~/valorizador_modelo.json
NODE_PATH=functions/node_modules node scripts/valorizador/subir-modelo-firestore.js ~/valorizador_modelo.json
```

- `exportar-modelo.py` entrena con todos los datos, mide el error con datos no vistos, calibra
  el rango y guarda los árboles, las métricas y 12 casos de control por modelo. Se niega a
  escribir dentro del repositorio.
- `subir-modelo-firestore.js` comprueba que `assets/valorizador-modelo.js` (el evaluador del
  navegador) da lo mismo que Python en los casos de control, y lo sube a
  `_marketProtected/valorizador_modelo` (índice) + `valorizador_modelo_<n>` (partes).
- Las pruebas usan `tests/fixtures/valorizador-modelo-sintetico.json`, hecho con datos
  sintéticos (sin precios reales).

Siguiente: revisar casos reales en el admin, luego Cloud Function `valorizar`, página pública
y "Valor estimado Reco" en los avisos. No mostrar valor si el rango es demasiado ancho o el
distrito no tiene datos suficientes.
