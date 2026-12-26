#!/usr/bin/env node
// Sube las tasaciones ubicadas (salida de geocodificar-tasaciones.js) a Firestore
// protegido: _marketProtected/tasaciones_geo_<n> (solo administradores pueden
// leerlas, ver firestore.rules). Nunca a un archivo del repositorio: la web es pública.
//
// Se parte en documentos de 3,000 tasaciones (Firestore admite hasta 1 MB por
// documento) y se guarda un índice en _marketProtected/tasaciones_geo.
// Solo se suben las que tienen ubicación precisa (número de puerta o calle).
//
// Uso (Google Cloud Shell, sin llaves: usa la cuenta con la que entraste):
//   cd ~/reco/functions && npm ci && cd ..
//   NODE_PATH=functions/node_modules node scripts/valorizador/subir-tasaciones-firestore.js <tas_geo.json>

const { initializeApp, cert, applicationDefault } = require('firebase-admin/app');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const fs = require('fs');
const path = require('path');

const src = process.argv[2];
if (!src) { console.error('Uso: subir-tasaciones-firestore.js <tas_geo.json>'); process.exit(1); }

const keyPath = path.join(__dirname, '..', 'serviceAccountKey.json');
initializeApp({ credential: fs.existsSync(keyPath) ? cert(require(keyPath)) : applicationDefault(), projectId: 'reco-5a5dd' });
const db = getFirestore();
const PRECISOS = new Set(['numero', 'calle']);
const TAM = 3000;

(async () => {
  const { registros = [], metadata = {} } = JSON.parse(fs.readFileSync(src, 'utf8'));
  // Campos compactos: [id, año, tipo, distrito, US$/m², área, lat, lng, precisión, dirección]
  const filas = registros.filter(r => r.lat != null && PRECISOS.has(r.nivel))
    .map(r => [r.id, r.anio, r.tipo, r.distrito, r.vu, r.area, r.lat, r.lng, r.nivel, (r.ubic || '').slice(0, 160)]);
  const col = db.collection('_marketProtected');
  const partes = Math.ceil(filas.length / TAM);
  for (let i = 0; i < partes; i++) {
    await col.doc('tasaciones_geo_' + i).set({ filas: filas.slice(i * TAM, (i + 1) * TAM).map(f => JSON.stringify(f)) });
    console.log(`parte ${i + 1}/${partes}`);
  }
  await col.doc('tasaciones_geo').set({
    partes, total: filas.length, sinUbicacionPrecisa: registros.length - filas.length,
    campos: ['id', 'anio', 'tipo', 'distrito', 'usd_m2', 'area', 'lat', 'lng', 'precision', 'direccion'],
    metadata, uploadedAt: FieldValue.serverTimestamp()
  });
  console.log(`Listo: ${filas.length} tasaciones con ubicación precisa (${registros.length - filas.length} quedaron fuera).`);
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
