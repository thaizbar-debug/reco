#!/usr/bin/env node
// Sube el modelo del valorizador (salida de exportar-modelo.py) a Firestore protegido:
// _marketProtected/valorizador_modelo (índice) + valorizador_modelo_<n> (partes de texto).
// Solo administradores pueden leerlo (firestore.rules). Nunca a un archivo del repositorio.
//
// Uso (Google Cloud Shell, sin llaves: usa la cuenta con la que entraste):
//   NODE_PATH=functions/node_modules node scripts/valorizador/subir-modelo-firestore.js ~/valorizador_modelo.json

const { initializeApp, cert, applicationDefault } = require('firebase-admin/app');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const fs = require('fs');
const path = require('path');
const V = require('../../assets/valorizador-modelo.js');

const src = process.argv[2];
if (!src) { console.error('Uso: subir-modelo-firestore.js <valorizador_modelo.json>'); process.exit(1); }
const texto = fs.readFileSync(src, 'utf8');
const modelo = JSON.parse(texto);

// Antes de subir: el evaluador del navegador debe dar lo mismo que Python
for (const k of ['oferta', 'tasacion']) {
  const v = V.verificar(modelo[k]);
  if (!v.ok) { console.error(`El modelo de ${k} no pasa la verificación (diferencia ${v.peor}). No se sube.`); process.exit(1); }
  console.log(`Verificación ${k}: ${v.casos} casos idénticos a Python.`);
}

const keyPath = path.join(__dirname, '..', 'serviceAccountKey.json');
initializeApp({ credential: fs.existsSync(keyPath) ? cert(require(keyPath)) : applicationDefault(), projectId: 'reco-5a5dd' });
const db = getFirestore();
const TAM = 900000;   // Firestore admite hasta 1 MB por documento

(async () => {
  const col = db.collection('_marketProtected');
  const partes = Math.ceil(texto.length / TAM);
  for (let i = 0; i < partes; i++) {
    await col.doc('valorizador_modelo_' + i).set({ texto: texto.slice(i * TAM, (i + 1) * TAM) });
    console.log(`parte ${i + 1}/${partes}`);
  }
  await col.doc('valorizador_modelo').set({
    partes, version: modelo.version, bytes: texto.length,
    metricas: { oferta: modelo.oferta.metricas, tasacion: modelo.tasacion.metricas },
    uploadedAt: FieldValue.serverTimestamp()
  });
  console.log(`Listo: modelo ${modelo.version} subido en ${partes} partes.`);
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
