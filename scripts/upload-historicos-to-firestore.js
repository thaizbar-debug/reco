#!/usr/bin/env node
//
// Upload historicos_market.json to Firestore (_marketProtected/historicos)
//
// This script migrates the historical transaction data from the public
// static JSON file to a Firestore document that is admin-only readable
// (see firestore.rules → _marketProtected).
//
// Prerequisites:
//   1. Node.js 18+
//   2. npm install firebase-admin   (in this directory or globally)
//   3. Credenciales: en Google Cloud Shell no hace falta nada (usa la cuenta
//      con la que entraste). Fuera de Cloud Shell: `gcloud auth
//      application-default login`, o una llave en scripts/serviceAccountKey.json
//      (ignorada por git).
//
// Usage:
//   node scripts/upload-historicos-to-firestore.js <path-to-historicos_market.json>
//
// Example:
//   node scripts/upload-historicos-to-firestore.js ~/backup/historicos_market.json
//
// After running:
//   1. Deploy Firestore rules: firebase deploy --only firestore:rules
//   2. Verify in admin.html that Data de Mercado loads correctly
//   3. Confirm data/historicos_market.json is removed from the repo
//

// API modular de firebase-admin (funciona de la v10 a la v14).
const { initializeApp, cert, applicationDefault } = require('firebase-admin/app');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const fs = require('fs');
const path = require('path');

const jsonPath = process.argv[2];
if (!jsonPath) {
  console.error('Usage: node upload-historicos-to-firestore.js <path-to-historicos_market.json>');
  process.exit(1);
}

// Credenciales: si existe scripts/serviceAccountKey.json se usa esa llave;
// si no, las credenciales del entorno (Application Default Credentials), que
// en Google Cloud Shell ya están activas con la cuenta con la que entraste.
// Así no hace falta descargar una llave de cuenta de servicio.
const keyPath = path.join(__dirname, 'serviceAccountKey.json');
initializeApp({
  credential: fs.existsSync(keyPath) ? cert(require(keyPath)) : applicationDefault(),
  projectId: 'reco-5a5dd'
});

const db = getFirestore();

async function main() {
  const raw = JSON.parse(fs.readFileSync(jsonPath, 'utf-8'));
  const historicos = raw.historicos || [];
  const metadata = raw.metadata || {};

  // Strip to only the fields admin.html (Históricos y Data de Mercado) needs
  // id: el mismo código del inmueble en data/properties.json (público, sin
  // precio); el panel lo usa para mostrar cada histórico con su dirección.
  const records = historicos.map(h => ({
    id:               h.id || '',
    distrito:         h.distrito || '',
    departamento:     h.departamento || '',
    tipo:             h.tipo || '',
    fecha_venta:      h.fecha_venta || '',
    precio_m2_usd:    h.precio_m2_usd || 0,
    precio_prop_usd:  h.precio_prop_usd || 0,
    precio_total_usd: h.precio_total_usd || 0
  }));

  console.log(`Uploading ${records.length} records to _marketProtected/historicos...`);

  await db.collection('_marketProtected').doc('historicos').set({
    records,
    metadata,
    uploadedAt: FieldValue.serverTimestamp()
  });

  console.log('Done. Verify in admin.html → Data de Mercado.');
  console.log('Then deploy rules: firebase deploy --only firestore:rules');
  process.exit(0);
}

main().catch(e => { console.error(e); process.exit(1); });
