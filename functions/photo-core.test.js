// Tests de fotos con IA (lógica pura). Sin framework: node functions/photo-core.test.js
'use strict';

const assert = require('assert');
const P = require('./photo-core');

const f = (indice, ambiente, calidad, extra) => ({ indice, ambiente, calidad, marca_agua: false, texto: false, personas: false, ...(extra || {}) });
const et = (ambiente, calidad, extra) => P.etiqueta({ ambiente, calidad, ...(extra || {}) });

console.log('  content');
const c = P.content(['data:image/jpeg;base64,AA', 'data:image/jpeg;base64,BB']);
assert.strictEqual(c.filter((x) => x.type === 'image').length, 2);
assert.ok(c.every((x) => x.type !== 'image' || /^data:image\//.test(x.dataUrl)));
assert.strictEqual(c[3].text, 'Foto 1:');

console.log('  la IA solo etiqueta: el esquema ya no pide portada');
assert.deepStrictEqual(P.SCHEMA.required, ['fotos']);
assert.ok(!('portada' in P.SCHEMA.properties));
assert.ok(!/portada:/.test(P.PROMPT));

console.log('  grupoDeTipo');
assert.strictEqual(P.grupoDeTipo('Departamento'), 'depa');
assert.strictEqual(P.grupoDeTipo('Casa'), 'casa');
assert.strictEqual(P.grupoDeTipo('Terreno'), 'terreno');
assert.strictEqual(P.grupoDeTipo('Oficina'), 'comercial');
assert.strictEqual(P.grupoDeTipo('Local comercial'), 'comercial');
assert.strictEqual(P.grupoDeTipo(''), 'depa');
assert.strictEqual(P.grupoDeTipo('Otros'), 'depa');

console.log('  portada según el tipo de inmueble');
const mix = [et('fachada', 5), et('sala', 5), et('vista', 5), et('dormitorio', 5), et('exterior', 5)];
assert.strictEqual(P.proponer(mix, { tipo: 'Departamento' }).portada, 1); // sala
assert.strictEqual(P.proponer(mix, { tipo: 'Casa' }).portada, 0); // fachada
assert.strictEqual(P.proponer(mix, { tipo: 'Terreno' }).portada, 4); // exterior
assert.strictEqual(P.proponer(mix, { tipo: 'Oficina' }).portada, 1); // interior principal (sala)
// Depa sin sala: vista; sin sala ni vista: terraza.
assert.strictEqual(P.proponer([et('fachada', 5), et('vista', 4), et('terraza', 5)], { tipo: 'Departamento' }).portada, 1);
assert.strictEqual(P.proponer([et('fachada', 5), et('dormitorio', 5), et('terraza', 4)], { tipo: 'Departamento' }).portada, 2);
// Casa sin fachada: sala.
assert.strictEqual(P.proponer([et('cocina', 5), et('sala', 4), et('terraza', 5)], { tipo: 'Casa' }).portada, 1);

console.log('  orden de recorrido por tipo; problemas y planos al final');
const casa = [et('bano', 4), et('plano', 5), et('cocina', 4), et('sala', 5), et('fachada', 4), et('dormitorio', 4, { marca_agua: true })];
assert.deepStrictEqual(P.proponer(casa, { tipo: 'Casa' }).orden, [4, 3, 2, 0, 5, 1]); // fachada · sala · cocina · baño · (marca de agua) · plano
assert.deepStrictEqual(P.proponer(casa, { tipo: 'Departamento' }).orden, [3, 2, 0, 4, 5, 1]); // sala · cocina · baño · fachada · (marca) · plano

console.log('  empates: mejor calidad, luego la huella, nunca la posición');
const dos = [et('dormitorio', 3), et('dormitorio', 5), et('sala', 5)];
assert.deepStrictEqual(P.proponer(dos, { tipo: 'Departamento' }).orden, [2, 1, 0]); // el dormitorio de calidad 5 primero

console.log('  las mismas fotos, ordenadas de cualquier forma, dan la misma propuesta');
// 6 fotos con huella fija; dos salas y dos dormitorios de igual calidad (empates).
const set = [
  { k: 'aa', e: et('sala', 5) }, { k: 'bb', e: et('sala', 5) }, { k: 'cc', e: et('dormitorio', 4) },
  { k: 'dd', e: et('dormitorio', 4) }, { k: 'ee', e: et('cocina', 4) }, { k: 'ff', e: et('plano', 5) },
];
const propuesta = (lista, tipo) => {
  const r = P.proponer(lista.map((x) => x.e), { tipo, claves: lista.map((x) => x.k) });
  return r.orden.map((i) => lista[i].k).join(',');
};
const permutaciones = [
  [0, 1, 2, 3, 4, 5], [5, 4, 3, 2, 1, 0], [3, 0, 5, 1, 4, 2], [1, 0, 3, 2, 5, 4], [2, 5, 0, 4, 1, 3],
];
for (const tipo of ['Departamento', 'Casa', 'Terreno', 'Oficina']) {
  const base = propuesta(set, tipo);
  permutaciones.forEach((p) => assert.strictEqual(propuesta(p.map((i) => set[i]), tipo), base, `${tipo} ${p}`));
}
assert.strictEqual(propuesta(set, 'Departamento'), 'aa,bb,ee,cc,dd,ff'); // sala (portada) · sala · cocina · dormitorios · plano

console.log('  ninguna foto sin problemas: la primera del recorrido, nunca un plano');
let r = P.proponer([et('plano', 5), et('sala', 5, { texto: true }), et('cocina', 5, { personas: true })], { tipo: 'Departamento' });
assert.strictEqual(r.portada, 1);
r = P.proponer([et('plano', 4), et('plano', 5)], {});
assert.strictEqual(r.portada, 1); // solo planos: el de mejor calidad
assert.deepStrictEqual(P.proponer([], {}), { portada: 0, orden: [] });

console.log('  etiquetas: respuesta incompleta o inválida');
let fotos = P.etiquetas({ fotos: [{ indice: 1, ambiente: 'sotano', calidad: 12, marca_agua: 'si' }] }, 3);
assert.deepStrictEqual(fotos.map((x) => [x.ambiente, x.calidad, x.marcaAgua]), [['otro', 3, false], ['otro', 3, false], ['otro', 3, false]]);
assert.deepStrictEqual(P.etiquetas(null, 2).length, 2);
// Índices repetidos o fuera de rango: cuenta la posición.
fotos = P.etiquetas({ fotos: [f(7, 'cocina', 4), f(7, 'sala', 4)] }, 2);
assert.deepStrictEqual(fotos.map((x) => x.ambiente), ['cocina', 'sala']);
// La etiqueta guardada en caché (marcaAgua) se lee igual que la de la IA (marca_agua).
assert.deepStrictEqual(P.etiqueta({ ambiente: 'sala', calidad: 4, marcaAgua: true }), P.etiqueta({ ambiente: 'sala', calidad: 4, marca_agua: true }));

console.log('  normalizar: etiquetas + reglas (la portada de la IA se ignora)');
r = P.normalizar({ portada: 0, fotos: [f(0, 'bano', 4), f(1, 'plano', 5), f(2, 'cocina', 4), f(3, 'sala', 5), f(4, 'dormitorio', 4)] }, 5, { tipo: 'Departamento' });
assert.strictEqual(r.portada, 3);
assert.deepStrictEqual(r.orden, [3, 2, 4, 0, 1]); // sala · cocina · dormitorio · baño · plano
assert.deepStrictEqual(r.fotos[1], { ambiente: 'plano', calidad: 5, marcaAgua: false, texto: false, personas: false });

console.log('photo-core: OK');
