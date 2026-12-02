'use strict';
const $ = id => document.getElementById(id);
const make = (tag, text, cls) => {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (cls) el.className = cls;
  return el;
};
const number = new Intl.NumberFormat('es-ES');
const percent = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 2, style: 'percent' });
const oneDecimalPercent = new Intl.NumberFormat('es-ES', { minimumFractionDigits:1, maximumFractionDigits:1, style:'percent' });
const change = new Intl.NumberFormat('es-ES', { signDisplay:'exceptZero', minimumFractionDigits:1, maximumFractionDigits:1 });
const pct = n => percent.format(n / 100);
const colors = { pp:'#78a6d0', psoe:'#f58289', vox:'#99d782', fa:'#dc7e37', salf:'#525a62',
  pacma:'#037e75', fo:'#806b97', podemos:'#8547a5', pcte:'#a44442' };
const color = id => colors[id] ?? '#82929e';
const winnerBreaks = [30,35,40,45,50,60];
const winnerTones = {
  pp:   ['#d3e2ef','#adcbe4','#91b7da','#78a6d0','#6197c9','#4280b8','#24629f'],
  psoe: ['#fbd9db','#f9b9bd','#f7a1a4','#f58289','#f3666d','#e7424b','#ce222e'],
  vox:  ['#e1f4d8','#caeab8','#b1df98','#99d782','#7bc565','#5daf48','#438c34'],
  fa:   ['#ffdfbc','#f9c188','#f2a35a','#e88438','#cd641f','#aa4d13','#80370c'],
  salf: ['#dce1e5','#bdc5cc','#9da8b1','#7e8993','#5f6b75','#47525d','#303a45']
};
function winnerTone(id, share) {
  const band = winnerBreaks.filter(cutoff => share >= cutoff).length;
  return winnerTones[id]?.[band] ?? color(id);
}
function dot(id) {
  const el = make('span', undefined, 'dot');
  el.style.backgroundColor = color(id);
  el.setAttribute('aria-hidden', 'true');
  return el;
}

const MAPBOX_ASSETS = 'https://api.mapbox.com/mapbox-gl-js/v3.36.0/mapbox-gl';
const data = window.MURCIA_MAP;
if (!data) {
  $('status').textContent = 'No se han podido cargar los datos del mapa.';
} else {
  start(data).catch(error => {
    $('status').textContent = error.message.replace(/pk\.[\w.-]+/g, '[token]');
  });
}

async function loadMapbox() {
  const localFile = location.protocol === 'file:';
  const link = make('link');
  link.rel = 'stylesheet';
  link.href = MAPBOX_ASSETS + '.css';
  const script = make('script');
  script.src = MAPBOX_ASSETS + (localFile ? '-csp.js' : '.js');
  const library = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Mapbox no responde. Comprueba la conexión y recarga el mapa.')), 12000);
    script.onload = () => { clearTimeout(timer); resolve(window.mapboxgl); };
    script.onerror = () => { clearTimeout(timer); reject(new Error('No se pudo cargar Mapbox. Comprueba la conexión y recarga el mapa.')); };
  });
  document.head.append(link, script);
  const worker = localFile ? fetch(MAPBOX_ASSETS + '-csp-worker.js', {signal:AbortSignal.timeout(12000)}).then(response => {
    if (!response.ok) throw new Error('No se pudo cargar el motor de Mapbox.');
    return response.text();
  }).catch(() => { throw new Error('No se pudo cargar el motor de Mapbox. Abre el HTML en Edge o Chrome con conexión.'); }) : null;
  const [sdk, code] = await Promise.all([library, worker]);
  if (!sdk?.supported()) throw new Error('Mapbox requiere un navegador compatible con WebGL.');
  if (code) {
    const url = URL.createObjectURL(new Blob([code], {type:'application/javascript'}));
    sdk.workerClass = class extends Worker {
      constructor() { super(url, {type:'classic'}); }
    };
  }
  return sdk;
}

async function baseStyle(token) {
  try {
    const response = await fetch('https://api.mapbox.com/styles/v1/mapbox/light-v11?access_token=' + encodeURIComponent(token), {
      signal:AbortSignal.timeout(8000)
    });
    if (!response.ok) throw new Error('El estilo no está disponible (HTTP ' + response.status + ')');
    const style = buildElectoralStyle(await response.json());
    for (const layer of style.layers) {
      if (!/^(callejero|carreteras-principales)/.test(layer.id)) continue;
      const property = 'line-opacity';
      const opacity = layer.paint[property];
      const factor = layer.id.endsWith('-borde') ? .57 : .69;
      layer.paint[property] = Array.isArray(opacity) ? opacity.map((item,index) => index >= 4 && index % 2 === 0 ? item * factor : item) : opacity * factor;
    }
    return style;
  } catch (error) {
    console.warn('Callejero de Mapbox:', error.message);
    $('baseStatus').textContent = ' · Callejero de Mapbox no disponible';
    return {version:8, sources:{}, layers:[{id:'base',type:'background',paint:{'background-color':'#f3f6f7'}}]};
  }
}

async function start({ geography, sections, municipalities, missing }) {
  const token = document.querySelector('meta[name="mapbox-public-token"]')?.content;
  if (!token?.startsWith('pk.')) throw new Error('Falta el token público de Mapbox en el HTML.');
  const [sdk, style] = await Promise.all([loadMapbox(), baseStyle(token)]);
  const bounds = new sdk.LngLatBounds();
  const sectionBounds = new Map();
  const searchAreas = [];
  for (const feature of geography.features) {
    const { properties, geometry } = feature;
    const winner = sections[properties.code]?.rows[0];
    properties.hasVotes = Boolean(winner);
    properties.winnerColor = winner ? winnerTone(winner[0],winner[3]) : '#d1d9dd';
    const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
    const featureBounds = new sdk.LngLatBounds();
    for (const [outline, ...holes] of polygons) {
      const box = new sdk.LngLatBounds();
      for (const point of outline) box.extend(point);
      featureBounds.extend(box);
      searchAreas.push({box, outline, holes});
    }
    bounds.extend(featureBounds);
    sectionBounds.set(properties.code,featureBounds);
  }
  const padding = 22;
  const map = new sdk.Map({
    container:$('map'), accessToken:token, style, bounds, fitBoundsOptions:{padding},
    maxZoom:18, minZoom:5, maxPitch:0, dragRotate:false, scrollZoom:true
  });
  map.touchZoomRotate.disableRotation();
  map.addControl(new sdk.NavigationControl({showCompass:false}), 'top-left');
  let resizeFrame = 0;
  const card = $('results');
  const frame = $('map').parentElement;
  const canvas = map.getCanvas();
  let activeCode = null;
  let pointerType = 'mouse';
  new ResizeObserver(() => {
    cancelAnimationFrame(resizeFrame);
    resizeFrame = requestAnimationFrame(() => map.resize());
  }).observe($('map'));
  const sectionFilter = code => ['==', ['get','code'], code ?? ''];
  const styleTimeout = setTimeout(() => {
    if (!map.getSource('sections')) $('status').textContent = 'Mapbox está tardando en cargar. Comprueba la conexión o recarga el mapa.';
  }, 18000);
  map.on('error', ({error}) => {
    if (map.getSource('sections') && [401,403].includes(error?.status)) {
      $('baseStatus').textContent = ' · Callejero de Mapbox no disponible';
    }
  });
  map.once('style.load', () => {
    clearTimeout(styleTimeout);
    map.addSource('sections', {type:'geojson',data:geography});
    const firstRoad = map.getLayer('base-water') ? 'base-water' : undefined;
    const firstLabel = map.getStyle().layers.find(layer => layer.type === 'symbol')?.id;
    map.addLayer({id:'section-fill',type:'fill',source:'sections',paint:{
      'fill-color':['get','winnerColor'],
      'fill-opacity':['case',['get','hasVotes'],.96,.35]
    }}, firstRoad);
    map.addLayer({id:'section-outline',type:'line',source:'sections',paint:{
      'line-color':'#fff','line-width':.5,'line-opacity':.3
    }}, firstLabel);
    map.addLayer({id:'hovered-section',type:'line',source:'sections',filter:sectionFilter(null),paint:{'line-color':'#344b5c','line-width':1.4}}, firstLabel);
    canvas.addEventListener('pointermove', event => {
      if (event.pointerType !== 'mouse' || event.buttons || map.isMoving()) return;
      const rect = canvas.getBoundingClientRect();
      const point = [event.clientX - rect.left,event.clientY - rect.top];
      const code = hitSection(point);
      if (code) show(code, 'mouse', point);
      else clear();
    });
    canvas.addEventListener('pointerleave', event => { if (event.pointerType === 'mouse') clear(); });
    canvas.addEventListener('pointerdown', event => { pointerType = event.pointerType; });
    canvas.addEventListener('pointercancel', event => { if (event.pointerType === 'mouse') clear(); });
    map.on('click', event => {
      if (pointerType !== 'touch' && pointerType !== 'pen') return;
      const code = hitSection(event.point);
      if (!code) { clear(); return; }
      show(code,'touch');
      focusSection(code);
    });
    map.on('movestart', () => { if (card.dataset.mode !== 'touch') clear(); });
    document.addEventListener('pointerdown', event => {
      if (!$('map').contains(event.target) && !card.contains(event.target)) clear();
    });
    document.addEventListener('keydown', event => { if (event.key === 'Escape') clear(); });
    $('closeResults').addEventListener('click', () => {
      clear();
      canvas.focus({preventScroll:true});
    });
    bindAddressSearch(map, token, bounds, searchAreas);
    $('status').hidden = true;
  });
  if (missing.length) $('coverage').textContent = ' · ' + missing.length + ' secciones con resultados sin contorno';

  function hitSection(point) {
    const code = map.queryRenderedFeatures(point,{layers:['section-fill']})[0]?.properties.code;
    return sections[code] ? code : null;
  }

  function clear() {
    if (!activeCode) return;
    activeCode = null;
    card.hidden = true;
    map.setFilter('hovered-section', sectionFilter(null));
  }

  function focusSection(code) {
    const mapRect = canvas.getBoundingClientRect();
    const visibleHeight = card.getBoundingClientRect().top - mapRect.top;
    const controlsHeight = $('mapSearch').getBoundingClientRect().bottom - mapRect.top;
    const top = Math.min(Math.floor(visibleHeight * .42), Math.max(16, Math.ceil(controlsHeight + 10)));
    const gap = Math.max(8, Math.round((visibleHeight - top) * .13));
    const side = Math.round(mapRect.width * .15);
    map.fitBounds(sectionBounds.get(code), {
      padding:{top:top + gap,right:side,bottom:Math.ceil(mapRect.height - visibleHeight + gap),left:side},
      maxZoom:15.5, duration:500, retainPadding:false
    });
  }

  function show(code, mode, point) {
    if (code !== activeCode) {
      activeCode = code;
      map.setFilter('hovered-section', sectionFilter(code));
      $('municipality').textContent = municipalities[code.slice(0,5)].name;
      $('section').textContent = 'Distrito ' + code.slice(5,7) + ', sección ' + code.slice(7);
      render(sections[code]);
      $('figures').scrollTop = 0;
    }
    card.dataset.mode = mode;
    card.hidden = false;
    if (mode === 'mouse') {
      const [x,y] = point;
      const gap = 14;
      const edge = 8;
      const w = card.offsetWidth;
      const h = card.offsetHeight;
      const left = x + w + gap <= frame.clientWidth - edge ? x + gap : Math.max(edge, x - w - gap);
      const top = Math.max(edge, Math.min(y - 22, frame.clientHeight - h - edge));
      card.style.left = left + 'px';
      card.style.top = top + 'px';
    } else {
      card.style.removeProperty('left');
      card.style.removeProperty('top');
    }
  }

  function render(section) {
    const table = make('table');
    table.setAttribute('aria-label','Resultados de 2026 y diferencia frente a 2023');
    const head = table.createTHead().insertRow();
    for (const label of ['Partido','Votos','%','Dif.']) {
      const th = make('th',label);
      th.scope = 'col';
      head.append(th);
    }
    const body = table.createTBody();
    for (const [id,label,votes,share,delta] of section.rows) {
      if (votes === 0) continue;
      const row = body.insertRow();
      const name = make('th');
      name.scope = 'row';
      name.append(dot(id), label);
      row.append(name);
      row.insertCell().textContent = number.format(votes);
      row.insertCell().textContent = pct(share);
      const difference = row.insertCell();
      difference.textContent = delta == null ? '—' : change.format(delta);
      if (delta) difference.className = delta > 0 ? 'gain' : 'loss';
    }
    const abstention = make('div',undefined,'abstention');
    for (const [year,value] of [['2026',section.abstention],['2023',section.abstention2023]]) {
      const item = make('span');
      item.append(make('strong',year), ' Abst. ' + (value == null ? '—' : oneDecimalPercent.format(value / 100)));
      abstention.append(item);
    }
    const note = make('p','Dif. frente a 2023, en puntos porcentuales.','note');
    const limitations = {
      absent:'La sección no figura en los resultados de 2023.',
      changed:'El contorno de la sección cambió desde 2023.',
      unverified:'No se pudo verificar el contorno de la sección en ambos años.'
    };
    $('figures').replaceChildren(abstention, table, note);
    if (limitations[section.comparison]) $('figures').append(make('p',limitations[section.comparison],'note'));
    $('figures').append(blockSummary(section));
  }
}

function bindAddressSearch(map, token, bounds, areas) {
  const search = $('mapSearch');
  const form = $('addressForm');
  const input = $('address');
  const status = $('addressStatus');
  const results = $('addressResults');
  const submit = form.querySelector('button');
  let pending = null;
  const bbox = [bounds.getWest(),bounds.getSouth(),bounds.getEast(),bounds.getNorth()].join(',');
  const zooms = {address:16, street:15, neighborhood:14, locality:13.6, place:12.8, postcode:13};
  search.hidden = false;

  function announce(text) {
    status.textContent = text;
    status.hidden = !text;
  }
  function reset() {
    pending?.abort();
    pending = null;
    results.hidden = true;
    results.replaceChildren();
    submit.disabled = false;
    announce('');
  }
  function inRegion(feature) {
    const point = feature.geometry?.coordinates;
    if (!Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite) || !bounds.contains(point)) return false;
    const region = feature.properties?.context?.region;
    if (['ES-MU','ES-MC'].includes(region?.region_code_full) || ['MU','MC'].includes(region?.region_code)) return true;
    return areas.some(({box,outline,holes}) => box.contains(point) &&
      pointInRing(point,outline) && !holes.some(hole => pointInRing(point,hole)));
  }
  function showResult(feature) {
    const properties = feature.properties ?? {};
    const name = properties.name ?? properties.full_address;
    if (!name) return null;
    const item = make('li');
    const button = make('button');
    button.type = 'button';
    button.append(make('strong',name));
    if (properties.place_formatted) button.append(make('small',properties.place_formatted));
    button.addEventListener('click', () => {
      reset();
      input.value = name;
      input.blur();
      map.easeTo({center:feature.geometry.coordinates,zoom:zooms[properties.feature_type] ?? 13.5,duration:650});
      map.getCanvas().focus({preventScroll:true});
      announce('Mapa centrado en ' + name + '.');
    });
    item.append(button);
    return item;
  }
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const query = input.value.trim();
    reset();
    if (query.length < 3) {
      announce('Introduce al menos tres caracteres.');
      input.focus();
      return;
    }
    const request = new AbortController();
    pending = request;
    submit.disabled = true;
    announce('Buscando…');
    try {
      const params = new URLSearchParams({
        q:query,country:'es',language:'es',bbox,types:'address,street,place,locality,neighborhood,postcode',
        autocomplete:'false',limit:'8',access_token:token
      });
      const signal = AbortSignal.any([request.signal,AbortSignal.timeout(10000)]);
      const response = await fetch('https://api.mapbox.com/search/geocode/v6/forward?' + params,{signal});
      if (!response.ok) throw new Error('Búsqueda no disponible');
      const payload = await response.json();
      if (pending !== request) return;
      const matches = (payload.features ?? []).filter(inRegion).map(showResult).filter(Boolean).slice(0,5);
      if (!matches.length) {
        announce('Sin resultados en la Región de Murcia.');
        return;
      }
      results.replaceChildren(...matches);
      results.hidden = false;
      announce(matches.length === 1 ? '1 resultado.' : matches.length + ' resultados.');
    } catch {
      if (pending === request) announce('No se pudo completar la búsqueda. Inténtalo de nuevo.');
    } finally {
      if (pending === request) {
        pending = null;
        submit.disabled = false;
      }
    }
  });
  input.addEventListener('input',reset);
  search.addEventListener('keydown',event => {
    if (event.key === 'Escape') {
      reset();
      input.focus();
    }
  });
  document.addEventListener('pointerdown',event => { if (!search.contains(event.target)) reset(); });
}

function pointInRing([x,y], ring) {
  let inside = false;
  for (let i=0, j=ring.length-1; i<ring.length; j=i++) {
    const [xi,yi] = ring[i];
    const [xj,yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function blockSummary(section) {
  const totals = {left:0,other:0,right:0};
  const left = new Set(['psoe','fa','podemos']);
  const right = new Set(['pp','vox','salf']);
  for (const [id,,votes] of section.rows) totals[left.has(id) ? 'left' : right.has(id) ? 'right' : 'other'] += votes;
  const block = make('section',undefined,'bloc-summary');
  block.setAttribute('aria-label','Voto por bloques en la sección');
  const labels = make('div',undefined,'bloc-labels');
  const bar = make('div',undefined,'bloc-bar');
  bar.setAttribute('aria-hidden','true');
  for (const [id,label] of [['left','Izquierda'],['other','Otros'],['right','Derecha']]) {
    const item = make('span');
    const share = 100 * totals[id] / section.valid;
    item.append(make('strong',label,'bloc-' + id), ' ' + pct(share));
    labels.append(item);
    const segment = make('span',undefined,'bloc-' + id);
    segment.style.width = share + '%';
    bar.append(segment);
  }
  block.append(labels,bar,make('p','Voto válido de la sección · En blanco ' + pct(100 * section.blank / section.valid),'note'));
  return block;
}

function roadLines(source, id, classes, { minzoom, widths, casingWidths, opacity, casingOpacity }) {
  const layer = {
    type: 'line', source, 'source-layer': 'road', minzoom,
    filter: ['all', ['==', ['geometry-type'], 'LineString'], ['in', ['get', 'class'], ['literal', classes]]],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
  };
  return [
    { ...layer, id: `${id}-borde`, paint: { 'line-color': '#8c9fa9', 'line-opacity': casingOpacity, 'line-width': ['interpolate', ['linear'], ['zoom'], ...casingWidths] } },
    { ...layer, id, paint: { 'line-color': '#fff', 'line-opacity': opacity, 'line-width': ['interpolate', ['linear'], ['zoom'], ...widths] } },
  ];
}

function buildElectoralStyle(original) {
  const source = original.layers.find(layer => layer['source-layer'] === 'road' && layer.type === 'line')?.source;
  if (!source || !original.sources[source]) throw new Error('El estilo de Mapbox no incluye el callejero.');

  const geographicLabels = new Set(['place_label', 'natural_label']);
  const waterLabels = new Set(['waterway-label', 'water-line-label', 'water-point-label']);
  const highwayClasses = ['motorway', 'motorway_link', 'trunk', 'trunk_link'];
  const name = ['downcase', ['to-string', ['get', 'name']]];
  const streetNameOnly = [
    'all',
    ['has', 'name'],
    ['!=', ['get', 'name'], ['get', 'ref']],
    ['!', ['in', ['get', 'class'], ['literal', highwayClasses]]],
    ['!', ['in', ['slice', name, 0, 3], ['literal', ['cv-', 'ap-', 'rm-']]]],
    ['!', ['in', ['slice', name, 0, 2], ['literal', ['a-', 'n-', 'e-']]]],
    ['!=', ['slice', name, 0, 9], 'carretera'],
    ['!', ['in', ['slice', name, 0, 5], ['literal', ['ctra.', 'ctra ', 'crta.', 'crta ']]]],
    ['!=', ['slice', name, 0, 9], 'autopista'],
    ['!=', ['slice', name, 0, 7], 'autovía'],
    ['!=', ['slice', name, 0, 7], 'autovia'],
  ];

  const labels = original.layers.flatMap(layer => {
    if (layer.type !== 'symbol' || !layer.layout?.['text-field'] || layer.source !== source) return [];
    const isStreet = layer['source-layer'] === 'road' && !layer.layout['icon-image'] && !/shield|exit|number|golf|ferry|aerial/i.test(layer.id);
    const isPlace = geographicLabels.has(layer['source-layer']) && (layer['source-layer'] === 'place_label' || waterLabels.has(layer.id));
    if (!(isStreet || isPlace) || layer.id === 'block-number-label') return [];
    const layout = { ...layer.layout };
    delete layout['icon-image'];
    const label = { ...layer, layout, paint: { ...layer.paint, 'text-color': '#263a46', 'text-halo-color': '#fff', 'text-halo-width': 1.15 } };
    if (isStreet) {
      label.layout['text-field'] = ['get', 'name'];
      label.filter = layer.filter ? ['all', layer.filter, streetNameOnly] : streetNameOnly;
    }
    return [label];
  });

  const localClasses = ['street', 'street_limited', 'service', 'pedestrian'];
  const mainClasses = [...highwayClasses, 'primary', 'secondary', 'tertiary', 'primary_link', 'secondary_link', 'tertiary_link', 'link'];
  const streetsUrl = 'mapbox://mapbox.mapbox-streets-v8';
  return {
    version: 8,
    glyphs: original.glyphs,
    sources: {
      [source]: { ...original.sources[source], url: streetsUrl },
      'general-water': { type: 'vector', url: streetsUrl, maxzoom: 10 },
    },
    layers: [
      { id: 'white-background', type: 'background', paint: { 'background-color': '#fff' } },
      { id: 'base-water', type: 'fill', source: 'general-water', 'source-layer': 'water', paint: { 'fill-color': '#eff4f7', 'fill-opacity': .56 } },
      { id: 'base-waterways', type: 'line', source, 'source-layer': 'waterway', minzoom: 10, filter: ['==', ['get', 'class'], 'river'],
        paint: { 'line-color': '#dfe8ec', 'line-opacity': .58, 'line-width': ['interpolate', ['linear'], ['zoom'], 10, .7, 15, 3.3, 17, 6.3] } },
      ...roadLines(source, 'callejero', localClasses, {
        minzoom: 12, widths: [12, .4, 16, 1.15, 19, 3.2], casingWidths: [12, .7, 16, 1.65, 19, 4],
        opacity: ['interpolate', ['linear'], ['zoom'], 12, .18, 16, .28, 19, .39], casingOpacity: .18,
      }),
      ...roadLines(source, 'carreteras-principales', mainClasses, {
        minzoom: 7, widths: [7, .75, 11, 1.55, 16, 2.8, 19, 6], casingWidths: [7, 1.35, 11, 2.2, 16, 3.75, 19, 7.2],
        opacity: ['interpolate', ['linear'], ['zoom'], 7, .72, 13, .51, 19, .6], casingOpacity: .36,
      }),
      ...labels,
    ],
  };
}

