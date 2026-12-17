// ─────────────────────────────────────────────────────────────────────────────
// ReCo — fotos con IA (lógica pura, sin red).
//
// analyzePhotos (functions/index.js) manda las fotos de un inmueble, en baja
// resolución, a la IA, que SOLO etiqueta cada una: qué ambiente muestra, qué
// tan buena es y si tiene marca de agua, texto encima o personas. La portada y
// el orden los decide este módulo con reglas fijas, para que las mismas fotos
// den siempre la misma propuesta (aunque el usuario las haya movido antes):
//   portada  según el tipo de inmueble (depa: sala; casa: fachada; …), la de
//            mejor calidad sin problemas; nunca un plano
//   orden    portada · ambientes en el orden de recorrido del tipo · fotos con
//            problemas · planos al final
//   empates  mejor calidad primero y luego una clave fija de cada foto (su
//            huella), nunca la posición en que estaba
// ─────────────────────────────────────────────────────────────────────────────
'use strict';

const AMBIENTES = ['fachada', 'sala', 'comedor', 'cocina', 'dormitorio', 'bano', 'terraza', 'vista',
  'area_comun', 'estacionamiento', 'exterior', 'otro', 'plano'];

// Orden de recorrido y portada preferida por tipo de inmueble. Los ambientes
// que no están en `orden` van después, en el orden de AMBIENTES; 'plano'
// siempre al final.
const REGLAS = {
  depa: {
    orden: ['sala', 'comedor', 'cocina', 'dormitorio', 'bano', 'terraza', 'vista', 'area_comun', 'fachada', 'estacionamiento', 'exterior', 'otro'],
    portada: ['sala', 'vista', 'terraza'],
  },
  casa: {
    orden: ['fachada', 'sala', 'comedor', 'cocina', 'dormitorio', 'bano', 'terraza', 'vista', 'area_comun', 'estacionamiento', 'exterior', 'otro'],
    portada: ['fachada', 'sala', 'terraza'],
  },
  terreno: {
    orden: ['exterior', 'vista', 'fachada', 'terraza', 'area_comun', 'estacionamiento', 'otro'],
    portada: ['exterior', 'vista'],
  },
  // Oficina y local: el interior principal (la IA lo marca como sala u otro).
  comercial: {
    orden: ['sala', 'otro', 'fachada', 'cocina', 'bano', 'area_comun', 'estacionamiento', 'exterior', 'vista', 'terraza', 'comedor', 'dormitorio'],
    portada: ['sala', 'otro', 'fachada'],
  },
};

// "Departamento", "Casa", "Oficina", "Local comercial", "Terreno"… → reglas.
function grupoDeTipo(tipo) {
  const t = String(tipo || '').toLowerCase();
  if (/casa|chalet|villa/.test(t)) return 'casa';
  if (/terreno|lote/.test(t)) return 'terreno';
  if (/oficina|local|comercial|tienda/.test(t)) return 'comercial';
  return 'depa'; // departamento, dúplex, otros
}

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['fotos'],
  properties: {
    fotos: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['indice', 'ambiente', 'calidad', 'marca_agua', 'texto', 'personas'],
        properties: {
          indice: { type: 'integer' },
          ambiente: { type: 'string', enum: AMBIENTES },
          calidad: { type: 'integer' },
          marca_agua: { type: 'boolean' },
          texto: { type: 'boolean' },
          personas: { type: 'boolean' },
        },
      },
    },
  },
};

const PROMPT = `Eres un fotógrafo inmobiliario. Recibes fotos de UN inmueble en venta o alquiler, numeradas desde 0.
Para cada foto devuelve:
- indice: su número.
- ambiente: fachada (frente del edificio o la casa), sala, comedor, cocina, dormitorio, bano, terraza (balcón, azotea o jardín propio), vista (lo que se ve desde el inmueble), area_comun (piscina, gimnasio, lobby, parrilla, juegos), estacionamiento, exterior (calle, entorno, parque o el terreno mismo), plano (plano, croquis o render de distribución) u otro.
- calidad: de 1 a 5 como foto de un aviso (5: nítida, iluminada, ordenada y bien encuadrada; 1: borrosa, oscura, torcida o que no muestra el inmueble).
- marca_agua: true si tiene logo, marca de agua o nombre de otro portal o inmobiliaria sobre la foto.
- texto: true si tiene texto, precio, teléfono o diseño de afiche encima (un flyer).
- personas: true si se ve a una persona reconocible.
Califica cada foto por sí misma, sin compararla con las demás. Devuelve una entrada por foto, en el mismo orden.`;

// Contenido para la IA: un texto y cada foto con su número.
function content(dataUrls) {
  const out = [{ type: 'text', text: `${dataUrls.length} foto(s) del mismo inmueble:` }];
  dataUrls.forEach((u, i) => {
    out.push({ type: 'text', text: `Foto ${i}:` });
    out.push({ type: 'image', dataUrl: u });
  });
  return out;
}

const _problema = (f) => f.marcaAgua || f.texto || f.personas || f.calidad <= 2;

// Una etiqueta (de la IA o de la caché) en su forma limpia.
// Una foto sin etiqueta válida queda como 'otro' de calidad 3.
function etiqueta(f) {
  const x = f || {};
  const c = Math.round(Number(x.calidad));
  return {
    ambiente: AMBIENTES.includes(x.ambiente) ? x.ambiente : 'otro',
    calidad: c >= 1 && c <= 5 ? c : 3,
    marcaAgua: x.marca_agua === true || x.marcaAgua === true,
    texto: x.texto === true,
    personas: x.personas === true,
  };
}

// Respuesta de la IA → etiquetas por foto, en el orden de las fotos.
function etiquetas(parsed, n) {
  const porIndice = new Map();
  (parsed && Array.isArray(parsed.fotos) ? parsed.fotos : []).forEach((f, pos) => {
    const i = Number.isInteger(f && f.indice) && f.indice >= 0 && f.indice < n ? f.indice : pos;
    if (i < n && !porIndice.has(i)) porIndice.set(i, f);
  });
  const fotos = [];
  for (let i = 0; i < n; i++) fotos.push(etiqueta(porIndice.get(i)));
  return fotos;
}

// Etiquetas → { portada, orden } (índices) con las reglas del tipo.
//   opts.tipo   tipo de inmueble ("Departamento", "Casa"…)
//   opts.claves clave fija por foto (su huella) para desempatar
function proponer(fotos, opts) {
  const o = opts || {};
  const reglas = REGLAS[grupoDeTipo(o.tipo)];
  const claves = Array.isArray(o.claves) ? o.claves : [];
  const clave = (i) => String(claves[i] != null ? claves[i] : '');
  const posAmbiente = (a) => {
    const k = reglas.orden.indexOf(a);
    return k >= 0 ? k : reglas.orden.length + AMBIENTES.indexOf(a);
  };
  // Empates: mejor calidad, luego la huella (no depende de cómo estaban), luego el índice.
  const desempate = (a, b) => fotos[b].calidad - fotos[a].calidad
    || (clave(a) < clave(b) ? -1 : clave(a) > clave(b) ? 1 : 0) || a - b;

  const idx = fotos.map((f, i) => i);
  if (!idx.length) return { portada: 0, orden: [] };
  const prefPortada = (i) => {
    const k = reglas.portada.indexOf(fotos[i].ambiente);
    return k >= 0 ? k : reglas.portada.length + posAmbiente(fotos[i].ambiente);
  };
  const buenas = idx.filter((i) => fotos[i].ambiente !== 'plano' && !_problema(fotos[i]));
  let portada;
  if (buenas.length) {
    portada = buenas.slice().sort((a, b) => prefPortada(a) - prefPortada(b) || desempate(a, b))[0];
  } else {
    // Ninguna sin problemas: la que vaya primero en el recorrido (nunca un plano si hay otra).
    const noPlano = idx.filter((i) => fotos[i].ambiente !== 'plano');
    portada = (noPlano.length ? noPlano : idx).slice()
      .sort((a, b) => prefPortada(a) - prefPortada(b) || desempate(a, b))[0];
  }
  const rango = (i) => {
    const f = fotos[i];
    if (i === portada) return [0, 0];
    if (f.ambiente === 'plano') return [3, 0];
    return [_problema(f) ? 2 : 1, posAmbiente(f.ambiente)];
  };
  const orden = idx.slice().sort((a, b) => {
    const ra = rango(a), rb = rango(b);
    return ra[0] - rb[0] || ra[1] - rb[1] || desempate(a, b);
  });
  return { portada, orden };
}

// Respuesta de la IA → { fotos, portada, orden }.
function normalizar(parsed, n, opts) {
  const fotos = etiquetas(parsed, n);
  return { fotos, ...proponer(fotos, opts) };
}

module.exports = { AMBIENTES, REGLAS, SCHEMA, PROMPT, grupoDeTipo, content, etiqueta, etiquetas, proponer, normalizar };
