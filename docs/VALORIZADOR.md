# Valorizador de Reco

Valor referencial de un inmueble (primero departamentos de Lima Metropolitana) con un
modelo propio, para la consulta "¿Cuánto vale mi inmueble?" y el "Valor estimado Reco"
de cada aviso. Mismas reglas que el resto de las cifras: datos reales y validados,
`assets/mercado-reglas.js`, sin mezclar oferta, cierre y tasación.

## Fase 0 (hecha): datos y prueba del modelo

1. **Tabla de entrenamiento**:
   `node scripts/valorizador/tabla.js --bcrp <bd-desagregada-venta.xlsx> --hist <historicos.json> --out <fuera-del-repo>/tabla.csv`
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

## Fase 1 (siguiente)
Calibrar rangos, guardar el modelo en almacenamiento privado, Cloud Function
`valorizar`, página pública y "Valor estimado Reco" en los avisos. No mostrar valor si el
rango p10–p90 es demasiado ancho o el distrito no tiene datos suficientes.
