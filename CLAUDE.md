# Reglas del repositorio ReCo

## Antes de abrir o actualizar un PR: partir siempre del `main` más reciente

El 22/11/2026 varios PRs se fusionaron partiendo de versiones viejas del código y
borraron, sin que nadie lo notara, lo que otros PRs acababan de agregar (perfil del
anunciante, ficha PDF, tipo de cambio diario, Guía de la zona, carga por lotes). Se
recuperó en un PR aparte. Para que no vuelva a pasar:

1. **Crear la rama desde el último `main`:** `git fetch origin && git checkout -b <rama> origin/main`.
2. **Antes de subir cambios y antes de fusionar, traer lo nuevo de `main`:**
   `git fetch origin && git merge origin/main`. Al resolver conflictos, **combinar**
   las dos versiones; nunca reemplazar un archivo entero (`index.html`,
   `functions/index.js`) por la versión de la rama.
3. **No copiar archivos completos desde otra rama, una descarga o un chat:** aplicar
   solo los cambios.
4. **El check "Guardián de PRs"** (`.github/workflows/guardian-pr.yml`,
   `scripts/guardian-pr.js`) falla si la rama está desactualizada o si el PR borra
   archivos, funciones o constantes que hoy están en `main`. Se puede correr local:
   `node scripts/guardian-pr.js origin/main HEAD`.
   - Si el borrado es un error: actualizar la rama con `main` y recuperar lo borrado.
   - Si es intencional: explicarlo en la descripción del PR y agregar la etiqueta
     `borrado-intencional`.
5. **Nunca desactivar ni saltarse el Guardián ni las pruebas** para poder fusionar.

## Navegación: toda ventana se cierra con su botón, el logo y "atrás"

Regla de la plataforma: cualquier vista o ventana que se abre encima (vista previa,
detalle completo, perfil del anunciante, publicar, fotos, Street View, formularios,
login, etc.) debe cerrarse con **su propio botón, con el logo y con "atrás"** del
navegador o del celular.
- Una ventana nueva se registra en `_LAYERS` (al inicio de `index.html`) con su
  función de cierre: así agrega su entrada al historial y el logo la cierra.
- Las vistas con hash propio (`#anunciante=`, `#ficha=`, `#perfil`…) manejan su
  historial y se cierran en `_closeFullViews()`.
- Agregar su caso a `tests/navegacion.spec.js`.

## Datos de mercado: solo datos reales y validados

- **Nunca** mostrar datos inventados, simulados o generados por IA como si fueran reales
  (cifras, comparables, series, "estimaciones" de fuentes externas). Igual que las fotos:
  solo lo que existe de verdad.
- Toda cifra de mercado (admin, ficha pública, páginas de "Precio del m²", material para
  compartir) pasa por las reglas de `assets/mercado-reglas.js` (`RecoMercado`): sin
  duplicados, áreas y precios posibles, distrito = distrito + departamento, medianas con
  10 o más datos. Si se cambia una regla, se cambia ahí y en `tests/mercado-reglas.spec.js`.
- Regiones: decir **Lima Metropolitana** (provincia de Lima + Callao) o el distrito/región
  que corresponda. Nunca "Lima Moderna". Las demás regiones van aparte, sin mezclarse.
- Fuentes externas (BCRP, MEF, IMP…): solo con el archivo oficial descargado de la entidad;
  mientras no esté verificado se marca "por verificar" y no se usa en material público.
- **Nunca subir al repositorio los Excel o archivos originales con precios** (SUNARP, tasaciones,
  bases del BCRP): GitHub Pages publica todo el repo en recosac.com. Los originales viven en el
  Drive de ReCo; `.gitignore` bloquea `data/*.xlsx`.
- Tasaciones: al recibir un Excel nuevo, `node scripts/build-tasaciones.js <ruta.xlsx>`
  regenera `data/tasaciones_full.json`, `data/serie_precios_tasaciones_compact.json` y la
  línea `TASACIONES_HIST` de `index.html`.
- BCRP (precios de oferta de departamentos, Lima Metropolitana): con los archivos oficiales
  descargados de estadisticas.bcrp.gob.pe y bcrp.gob.pe, primero
  `python3 scripts/extraer-notas-bcrp.py <carpeta-con-PDF-de-Notas-de-Estudios>` →
  `data/bcrp_notas_estudios.json`, y luego
  `node scripts/build-bcrp.js <bd-desagregada-venta.xlsx> <bd-desagregada-alquiler.xlsx> [carpeta-series-trimestrales]`
  → `data/bcrp_departamentos.json`. Los Excel/PDF originales no se suben al repositorio.
- Consolidado por año (`data/mercado_consolidado.json`): precio de **oferta** de departamentos
  por distrito y año, juntando las fuentes del **mismo año** (BCRP + avisos de ReCo; Urbania,
  `data/urbania_index.json`, solo como control) con `RecoMercado.consolidar`. Lo regenera
  `node scripts/build-mercado-consolidado.js` (y el workflow de páginas SEO cada día). Lo usan
  el admin (Mercado, Compartir, Informe), la ficha de cada aviso y las páginas "Precio del m²".
- Nunca mezclar tipos de precio: oferta (avisos), cierre (SUNARP) y tasación (perito) se
  muestran aparte y solo se comparan dentro del mismo distrito y año. Pocas cifras por vista.

## Pruebas

- Web: `npm ci && npx playwright test`
- Servidor: `cd functions && npm ci && npm test`

## Despliegue

- La web (GitHub Pages) se publica sola al fusionar en `main`.
- Las Cloud Functions **no**: hay que desplegarlas a mano con `firebase deploy --only functions:<nombres>`
  (ver `BACKEND_SETUP.md`, `docs/IA.md` y `docs/INTEGRACIONES.md`). No usar `--only functions`
  (todas) mientras falten secretos de integraciones aún no activadas.
