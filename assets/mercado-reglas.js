/* ReCo — reglas de limpieza y agrupación de datos de mercado.
 *
 * Única fuente de verdad para limpiar oferta (avisos de Comprar/Alquilar),
 * cierres (históricos SUNARP) y tasaciones antes de calcular cualquier cifra.
 * La usan admin.html, index.html (window.RecoMercado) y los scripts de Node
 * (require('../assets/mercado-reglas.js')). Pruebas: tests/mercado-reglas.spec.js.
 *
 * Regiones: "Lima Metropolitana" = provincia de Lima (43 distritos) + Callao (7).
 * El resto se agrupa por departamento ("Arequipa", "La Libertad"…) y el resto de
 * la región Lima como "Lima Provincias". Un distrito se identifica por
 * distrito + departamento: Miraflores (Lima) ≠ Miraflores (Arequipa).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RecoMercado = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Mínimo de datos para mostrar una cifra (mediana) de un distrito o grupo.
  const MIN_N = 10;
  // Mínimo de tasaciones de un año para mostrarlo en una serie / calcular variación.
  const MIN_TAS_ANIO = 20;
  const LIMA_METRO = 'Lima Metropolitana';

  const norm = s => String(s == null ? '' : s).normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[.,]/g, ' ').replace(/\s+/g, ' ').trim();
  // Tildes de nombres frecuentes (la clave normalizada no las tiene).
  const TILDES = { maria: 'maría', jesus: 'jesús', martin: 'martín', brena: 'breña', rimac: 'rímac', peru: 'perú',
    ancon: 'ancón', lurin: 'lurín', pachacamac: 'pachacámac', junin: 'junín', ancash: 'áncash', huanuco: 'huánuco',
    apurimac: 'apurímac', jose: 'josé', victor: 'víctor', canete: 'cañete', concepcion: 'concepción', belen: 'belén',
    ramon: 'ramón', andres: 'andrés', simon: 'simón', sebastian: 'sebastián', yanahuara: 'yanahuara', chancay: 'chancay' };
  const MINUS = ['de', 'del', 'la', 'las', 'los', 'y', 'el'];
  const title = s => String(s || '').toLowerCase().split(' ').map((w, i) => {
    w = TILDES[w] || w;
    return i > 0 && MINUS.includes(w) ? w : w.charAt(0).toUpperCase() + w.slice(1);
  }).join(' ');

  // ── Distritos ────────────────────────────────────────────────────────────
  const DIST_LIMA = ['ancon', 'ate', 'barranco', 'brena', 'carabayllo', 'chaclacayo', 'chorrillos', 'cieneguilla',
    'comas', 'el agustino', 'independencia', 'jesus maria', 'la molina', 'la victoria', 'lima', 'lince', 'los olivos',
    'lurigancho', 'lurin', 'magdalena del mar', 'miraflores', 'pachacamac', 'pucusana', 'pueblo libre', 'puente piedra',
    'punta hermosa', 'punta negra', 'rimac', 'san bartolo', 'san borja', 'san isidro', 'san juan de lurigancho',
    'san juan de miraflores', 'san luis', 'san martin de porres', 'san miguel', 'santa anita', 'santa maria del mar',
    'santa rosa', 'santiago de surco', 'surquillo', 'villa el salvador', 'villa maria del triunfo'];
  const DIST_CALLAO = ['callao', 'bellavista', 'carmen de la legua reynoso', 'la perla', 'la punta', 'ventanilla', 'mi peru'];
  const DIST_ALIAS = {
    'surco': 'santiago de surco', 'magdalena': 'magdalena del mar', 'cercado de lima': 'lima', 'cercado': 'lima',
    'lima cercado': 'lima', 'chosica': 'lurigancho', 'lurigancho chosica': 'lurigancho', 'lurigancho-chosica': 'lurigancho',
    'smp': 'san martin de porres', 'sjl': 'san juan de lurigancho', 'sjm': 'san juan de miraflores',
    'vmt': 'villa maria del triunfo', 'ves': 'villa el salvador', 'carmen de la legua': 'carmen de la legua reynoso',
    'carmen de la legua y reynoso': 'carmen de la legua reynoso', 'suquillo': 'surquillo', 'ate vitarte': 'ate',
    'veinteseis de octubre': 'veintiseis de octubre', 'larco herrera': 'victor larco herrera', 'tambo': 'el tambo'
  };
  // Nombres que llegan como "departamento" pero son provincias o errores de tipeo.
  const DEP_ALIAS = {
    'lim': 'lima', 'areuipa': 'arequipa', 'cuzco': 'cusco', 'cerro de pasco': 'pasco', 'huaraz': 'ancash',
    'trujillo': 'la libertad', 'chiclayo': 'lambayeque', 'canete': 'lima', 'huacho': 'lima', 'huaral': 'lima',
    'provincia constitucional del callao': 'callao',
    // ciudades / provincias / errores de tipeo vistos en las tasaciones
    'tingo maria': 'huanuco', 'iquitos': 'loreto', 'libertad': 'la libertad', 'la liibertad': 'la libertad',
    'tarapoto': 'san martin', 'chimbote': 'ancash', 'santa': 'ancash', 'huaras': 'ancash', 'pucalpa': 'ucayali',
    'pucallpa': 'ucayali', 'chiclayo-lambayeque': 'lambayeque', 'lambayque': 'lambayeque', 'huarochiri/lima': 'lima',
    'huancayo': 'junin', 'sayan': 'lima', 'pisco': 'ica', 'chincha': 'ica', 'chincha / ica': 'ica', 'huaura': 'lima',
    'amazona': 'amazonas', 'huamanga': 'ayacucho', 'la mar / ayacucho': 'ayacucho', 'mariscal nieto': 'moquegua',
    'moquiegua': 'moquegua', 'lma': 'lima', 'li0': 'lima', 'lia': 'lima', 'oxapampa': 'pasco', 'paita': 'piura',
    'pura': 'piura', 'chepen': 'la libertad', 'san ramon / puno': 'puno'
  };
  const DEPARTAMENTOS = ['amazonas', 'ancash', 'apurimac', 'arequipa', 'ayacucho', 'cajamarca', 'callao', 'cusco',
    'huancavelica', 'huanuco', 'ica', 'junin', 'la libertad', 'lambayeque', 'lima', 'loreto', 'madre de dios',
    'moquegua', 'pasco', 'piura', 'puno', 'san martin', 'tacna', 'tumbes', 'ucayali'];

  function distNorm(d) {
    let s = norm(d).replace(/^distrito de /, '');
    // "VENTANILLA / CALLAO", "LA PERLA - CALLAO" → distrito; el sufijo se usa como departamento
    s = s.split(/\s*\/\s*|\s+-\s+/)[0].trim();
    return DIST_ALIAS[s] || s;
  }
  function depNorm(dep, district) {
    let s = norm(dep);
    if (DEP_ALIAS[s]) s = DEP_ALIAS[s];
    const raw = norm(district);
    if (/^piura\W/.test(s)) s = 'piura';
    if (!DEPARTAMENTOS.includes(s)) s = '';   // basura ("lince", números de partida…): sin departamento
    if (!s) {
      if (/(^|[\s/-])callao$/.test(raw) || DIST_CALLAO.includes(distNorm(district))) return 'callao';
      // Sin departamento: un distrito de la provincia de Lima se asume en Lima (la gran mayoría de los datos).
      if (DIST_LIMA.includes(distNorm(district))) return 'lima';
      return '';
    }
    // Distritos del Callao que llegan con departamento "Lima"
    if (s === 'lima' && DIST_CALLAO.includes(distNorm(district))) return 'callao';
    return s;
  }
  function region(dep, district) {
    const d = distNorm(district), p = depNorm(dep, district);
    if (p === 'callao') return LIMA_METRO;
    if (p === 'lima') return DIST_LIMA.includes(d) ? LIMA_METRO : 'Lima Provincias';
    return p ? title(p) : '';
  }
  // Clave única de distrito: "miraflores|lima", "miraflores|arequipa".
  function distKey(district, dep) {
    const d = distNorm(district); if (!d) return '';
    const p = depNorm(dep, district);
    return p ? d + '|' + p : '';
  }
  function distNombre(district, dep) {
    const d = distNorm(district);
    const nombre = d === 'lima' ? 'Cercado de Lima' : title(d);
    return region(dep, district) === LIMA_METRO ? nombre : nombre + ' (' + title(depNorm(dep, district)) + ')';
  }

  // ── Estadística ──────────────────────────────────────────────────────────
  function quantile(sorted, q) {
    if (!sorted.length) return 0;
    const i = (sorted.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
  }
  // Mediana y cuartiles; con 10+ datos se quitan extremos (regla IQR 1,5).
  function stats(arr) {
    let v = arr.filter(x => isFinite(x) && x > 0).sort((a, b) => a - b);
    const raw = v.length;
    if (v.length >= MIN_N) {
      const q1 = quantile(v, .25), q3 = quantile(v, .75), k = 1.5 * (q3 - q1);
      v = v.filter(x => x >= q1 - k && x <= q3 + k);
    }
    return { n: v.length, raw, ok: v.length >= MIN_N, med: quantile(v, .5), p25: quantile(v, .25), p75: quantile(v, .75) };
  }

  // ── Oferta (avisos de Comprar / Alquilar) ───────────────────────────────
  const R = {
    ventaUsdMin: 10000,                       // menos que esto en "venta" suele ser un alquiler mal marcado
    ventaM2: { min: 300, max: 15000 },        // US$/m² departamento / casa
    alqPen: { min: 400, max: 60000 },         // S/ al mes
    alqM2: { min: 8, max: 250 },              // S/ por m² al mes
    areaDepa: { min: 20, max: 1000 },
    areaCasa: { min: 40, max: 5000 }
  };
  const TIPO_OFERTA = { 'Departamento': 'depa', 'Casa': 'casa', 'Terreno': 'terreno', 'Oficina': 'comercial',
    'Local': 'comercial', 'Local comercial': 'comercial' };

  // Devuelve [{p, key, region, tipo, usd, pen, m2, motivo}] — motivo vacío = válido.
  function limpiarOferta(pubs, tc) {
    tc = tc > 0 ? tc : 3.75;
    const vistos = new Set();
    return (pubs || []).map(p => {
      const op = p.op, tipo = TIPO_OFERTA[p.type] || 'otros';
      const key = distKey(p.district, p.department);
      const out = { p, key, region: region(p.department, p.district), tipo, op, usd: 0, pen: 0, m2: 0, motivo: '' };
      const price = +p.price || 0, area = +p.area || 0;
      if (!(price > 0)) { out.motivo = 'sin precio'; return out; }
      out.usd = p.cur === 'S/' ? price / tc : price;
      out.pen = p.cur === 'S/' ? price : price * tc;
      const firma = [norm(p.address), key, op, price, area].join('|');
      if (p.address && vistos.has(firma)) { out.motivo = 'duplicado'; return out; }
      vistos.add(firma);
      if (!key) { out.motivo = 'sin distrito'; return out; }
      const rA = tipo === 'depa' ? R.areaDepa : tipo === 'casa' ? R.areaCasa : null;
      if (op === 'Venta') {
        if (out.usd < R.ventaUsdMin) { out.motivo = 'precio de venta muy bajo'; return out; }
        if (rA) {
          if (!(area >= rA.min && area <= rA.max)) { out.motivo = 'área no válida'; return out; }
          out.m2 = out.usd / area;
          if (out.m2 < R.ventaM2.min || out.m2 > R.ventaM2.max) { out.motivo = 'precio por m² fuera de rango'; out.m2 = 0; return out; }
        }
      } else if (op === 'Alquiler') {
        if (out.pen < R.alqPen.min || out.pen > R.alqPen.max) { out.motivo = 'alquiler fuera de rango'; return out; }
        if (rA && area > 0) {
          if (area >= rA.min && area <= rA.max) {
            const m = out.pen / area;
            if (m >= R.alqM2.min && m <= R.alqM2.max) out.m2 = m;
          }
        }
      }
      return out;
    });
  }

  // ── Cierres (históricos SUNARP) ──────────────────────────────────────────
  function anio(fecha) { const m = String(fecha || '').match(/(19|20)\d{2}/); return m ? +m[0] : 0; }
  // El precio por m² se recalcula siempre igual: precio del inmueble / área techada
  // (si no hay área techada, área total). Así todos los cierres se comparan igual.
  function limpiarCierres(recs) {
    const vistos = new Set();
    return (recs || []).map(r => {
      const tipo = r.tipo === 'Departamento' ? 'depa' : r.tipo === 'Casa' ? 'casa' : r.tipo === 'Terreno' ? 'terreno' : 'otros';
      const key = distKey(r.distrito, r.departamento);
      const out = { r, key, region: region(r.departamento, r.distrito), tipo, anio: anio(r.fecha_venta), m2: 0, motivo: '' };
      const precio = +r.precio_prop_usd || +r.precio_total_usd || 0;
      const firma = [key, r.fecha_venta, +r.area_techada || 0, +r.area || 0, precio].join('|');
      if (vistos.has(firma)) { out.motivo = 'duplicado'; return out; }
      vistos.add(firma);
      if (!key) { out.motivo = 'sin distrito'; return out; }
      if (!(precio > 0)) { out.motivo = 'sin precio'; return out; }
      if (!out.anio) { out.motivo = 'sin fecha'; return out; }
      const rA = tipo === 'depa' ? R.areaDepa : tipo === 'casa' ? R.areaCasa : null;
      if (!rA) return out;  // terrenos / otros: se cuentan, pero no entran al precio por m²
      const base = +r.area_techada > 0 ? +r.area_techada : +r.area || 0;
      if (!(base >= rA.min && base <= rA.max)) { out.motivo = 'área no válida'; return out; }
      out.m2 = precio / base;
      if (out.m2 < 100 || out.m2 > R.ventaM2.max) { out.motivo = 'precio por m² fuera de rango'; out.m2 = 0; }
      return out;
    });
  }

  // ── Tasaciones ───────────────────────────────────────────────────────────
  // El Excel no trae el tipo de inmueble: se deduce de la dirección tasada.
  const TIPOS_TAS = { depa: 'Departamentos', casa: 'Casas', terreno: 'Terrenos urbanos', comercial: 'Oficinas y locales', todos: 'Todos los inmuebles' };
  function tipoTasacion(ubic) {
    const u = norm(ubic);
    if (!u) return 'sin clasificar';
    if (/parcela|valle|rustic|hectar|unidad catastral|\bfundo rustico/.test(u)) return 'rustico';
    if (/dep(ar)?ta?m|dpto|\bdpt\b|\bdept\b|\bflat\b|duplex|penthouse|\bdep n/.test(u)) return 'depa';
    if (/oficina|local comercial|\blocal\b|tienda|stand|galeria/.test(u)) return 'comercial';
    if (/\bcasa\b|vivienda|residencia|chalet|casa habitacion/.test(u)) return 'casa';
    if (/lote matriz|edificio|estacionamiento|deposito/.test(u)) return 'sin clasificar';
    if (/terreno|\blote\b|\bmz\b|manzana|sub ?lote/.test(u)) return 'terreno';
    return 'sin clasificar';
  }
  const TAS_M2 = { depa: [200, 10000], casa: [100, 10000], comercial: [200, 15000], terreno: [3, 12000], 'sin clasificar': [3, 15000] };
  // fila = {anio, ubicacion, distrito, departamento, vc, vu}
  function limpiarTasaciones(filas) {
    const vistos = new Set();
    return (filas || []).map(f => {
      const tipo = tipoTasacion(f.ubicacion);
      const key = distKey(f.distrito, f.departamento);
      const out = { f, key, region: region(f.departamento, f.distrito), tipo, anio: +f.anio || 0, vu: +f.vu || 0, motivo: '' };
      if (!(out.vu > 0)) { out.motivo = 'sin valor unitario'; return out; }
      const firma = [out.anio, norm(f.ubicacion), +f.vc || 0, out.vu].join('|');
      if (vistos.has(firma)) { out.motivo = 'duplicado'; return out; }
      vistos.add(firma);
      if (!key) { out.motivo = 'sin distrito o departamento'; return out; }
      if (!out.anio) { out.motivo = 'sin año'; return out; }
      if (tipo === 'rustico') { out.motivo = 'predio rústico (valor por hectárea)'; return out; }
      if (+f.vc > 0 && +f.vc / out.vu < 10) { out.motivo = 'valor unitario igual al total'; return out; }
      const [a, b] = TAS_M2[tipo];
      if (out.vu < a || out.vu > b) { out.motivo = 'valor fuera de rango'; return out; }
      return out;
    });
  }

  // ── Consolidación de fuentes (por distrito, tipo de precio y año) ───────────
  // Junta las cifras de varias fuentes del MISMO tipo de precio y del MISMO año
  // (oferta con oferta, alquiler con alquiler; nunca oferta con cierres o
  // tasaciones, que son de otra naturaleza y suelen ser menores).
  //   fuentes: [{ fuente, m, n, control }]
  //   · Solo cuentan las fuentes con MIN_N datos o más.
  //   · Con 3 o más fuentes, se descarta la que se aleja más de CONS.tol de la
  //     mediana de las fuentes (atípica).
  //   · Con 2 fuentes que difieren más de CONS.tol, se usa la de más datos y se
  //     marca una alerta para revisarla.
  //   · El valor es el promedio ponderado por cantidad de datos, con un tope de
  //     CONS.pesoMax por fuente para que ninguna se imponga solo por tamaño.
  //   · Las fuentes "control" (p. ej. Urbania, que no publica cuántos datos usa y
  //     comparte origen con el BCRP) no entran al valor: solo avisan si difieren.
  //   · Rango habitual (p25–p75): la mitad central de los avisos. Si las fuentes
  //     usadas traen sus cuartiles, se combinan con los mismos pesos que el valor.
  //     Nunca se inventa un ±%: sin cuartiles reales no hay rango.
  const CONS = { tol: 0.15, pesoMax: 300 };
  function consolidar(fuentes) {
    const fs = (fuentes || []).filter(f => f && f.m > 0).map(f => {
      const o = { fuente: f.fuente, m: f.m, n: f.n || 0, control: !!f.control, usado: false, motivo: '' };
      if (f.p25 > 0 && f.p75 >= f.p25) { o.p25 = f.p25; o.p75 = f.p75; }
      return o;
    });
    const cand = [];
    fs.forEach(f => {
      if (f.control) f.motivo = 'control';
      else if (f.n < MIN_N) f.motivo = 'pocos datos';
      else cand.push(f);
    });
    if (!cand.length) return null;
    let alerta = '';
    const dif = (a, b) => Math.abs(a / b - 1);
    if (cand.length >= 3) {
      const med = quantile(cand.map(f => f.m).sort((a, b) => a - b), .5);
      cand.forEach(f => { if (dif(f.m, med) > CONS.tol) f.motivo = 'atípica'; });
    } else if (cand.length === 2) {
      const [a, b] = cand;
      if (dif(a.m, b.m) > CONS.tol && dif(b.m, a.m) > CONS.tol) {
        (a.n >= b.n ? b : a).motivo = 'difiere de la fuente con más datos';
        const [x, y] = a.n >= b.n ? [a, b] : [b, a];
        alerta = y.fuente + ' difiere ' + (y.m > x.m ? '+' : '') + Math.round((y.m / x.m - 1) * 100) + '% de ' + x.fuente;
      }
    }
    const usar = cand.filter(f => !f.motivo);
    let sw = 0, sv = 0, n = 0;
    usar.forEach(f => { const w = Math.min(f.n, CONS.pesoMax); sw += w; sv += w * f.m; n += f.n; f.usado = true; });
    const m = sv / sw;
    let p25 = null, p75 = null;
    if (usar.every(f => f.p25 > 0)) {
      let a = 0, b = 0;
      usar.forEach(f => { const w = Math.min(f.n, CONS.pesoMax); a += w * f.p25; b += w * f.p75; });
      p25 = a / sw; p75 = b / sw;
    }
    fs.filter(f => f.control).forEach(f => {
      const d = (f.m / m - 1) * 100;
      if (Math.abs(d) > CONS.tol * 100) alerta = alerta || (f.fuente + ' difiere ' + (d > 0 ? '+' : '') + Math.round(d) + '%');
    });
    return { m, n, p25, p75, fuentes: fs, alerta };
  }
  // Rentabilidad bruta anual (%): alquiler mensual por m² en S/ × 12 ÷ (venta US$/m² × tipo de cambio).
  function rentabilidad(alqPenM2, ventaUsdM2, tc) {
    return alqPenM2 > 0 && ventaUsdM2 > 0 && tc > 0 ? alqPenM2 * 12 / (ventaUsdM2 * tc) * 100 : null;
  }
  // Diferencia (%) entre el precio de cierre (o tasación) y la oferta del MISMO año.
  function descuento(cierre, oferta) {
    return cierre > 0 && oferta > 0 ? (cierre / oferta - 1) * 100 : null;
  }

  function contarMotivos(items) {
    const c = {};
    items.forEach(i => { if (i.motivo) c[i.motivo] = (c[i.motivo] || 0) + 1; });
    return c;
  }

  return { MIN_N, MIN_TAS_ANIO, LIMA_METRO, RANGOS: R, TIPOS_TAS, DIST_LIMA, DIST_CALLAO,
    norm, title, distNorm, depNorm, region, distKey, distNombre, quantile, stats, anio,
    limpiarOferta, limpiarCierres, tipoTasacion, limpiarTasaciones, contarMotivos,
    CONS, consolidar, rentabilidad, descuento };
});
