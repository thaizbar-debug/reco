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

## Pruebas

- Web: `npm ci && npx playwright test`
- Servidor: `cd functions && npm ci && npm test`

## Despliegue

- La web (GitHub Pages) se publica sola al fusionar en `main`.
- Las Cloud Functions **no**: hay que desplegarlas a mano con `firebase deploy --only functions:<nombres>`
  (ver `BACKEND_SETUP.md`, `docs/IA.md` y `docs/INTEGRACIONES.md`). No usar `--only functions`
  (todas) mientras falten secretos de integraciones aún no activadas.
