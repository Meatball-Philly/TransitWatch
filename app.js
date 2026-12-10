const API_V1 = CONFIG.TRANSITOUS.replace('/v6', '/v1');

let state = {
  region: null,
  viewCenter: null,
  departures: [],
  buses: [],
  alprs: [],
  cctvs: [],
  alerts: [],
  activeLayer: 'TRANSIT',
  mode: 'DEPARTURES',
  map: null,
  userMarker: null,
  stopLayer: null,
  busLayer: null,
  alprLayer: null,
  cctvLayer: null
};

const heartPinSvg = '<svg class="heart-pin" viewBox="0 0 24 24"><path fill="#E11D48" stroke="#FFF5F7" stroke-width="1.5" d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>';

function initMap(lat, lon) {
  state.viewCenter = { lat: lat, lon: lon };
  if (!state.map) {
    state.map = L.map('map', { zoomControl: false }).setView([lat, lon], 15);
    L.tileLayer(CONFIG.MAP_TILES, { maxZoom: 19 }).addTo(state.map);
    state.stopLayer = L.layerGroup().addTo(state.map);
    state.busLayer = L.layerGroup().addTo(state.map);
    state.alprLayer = L.layerGroup().addTo(state.map);
    state.cctvLayer = L.layerGroup().addTo(state.map);
    state.map.on('moveend', function() {
      document.getElementById('scanBtn').style.display = 'block';
    });
  } else {
    state.map.setView([lat, lon], 15);
  }
  if (state.userMarker) state.userMarker.remove();
  const icon = L.divIcon({ html: heartPinSvg, className: '', iconSize: [24, 24], iconAnchor: [12, 22] });
  state.userMarker = L.marker([lat, lon], { icon: icon }).addTo(state.map);
}

function scanMapArea() {
  if (!state.map) return;
  const c = state.map.getCenter();
  state.viewCenter = { lat: c.lat, lon: c.lng };
  document.getElementById('scanBtn').style.display = 'none';
  fetchNearby();
  fetchSurveillance();
  fetchLiveBuses();
}

function centerOnSelf() {
  if (!state.map || !state.region) return;
  state.map.setView([state.region.lat, state.region.lon], 15);
  state.viewCenter = { lat: state.region.lat, lon: state.region.lon };
  document.getElementById('scanBtn').style.display = 'none';
  fetchNearby();
  fetchLiveBuses();
  fetchSurveillance();
}

function toggleMapSize() {
  const wrap = document.getElementById('map-wrap');
  wrap.classList.toggle('expanded');
  setTimeout(() => { if (state.map) state.map.invalidateSize(); }, 220);
}

function openLocModal() {
  document.getElementById('closeModalBtn').style.display = state.region ? 'block' : 'none';
  document.getElementById('locModal').classList.add('open');
}

function closeLocModal() { document.getElementById('locModal').classList.remove('open'); }

function saveRegion(lat, lon, name) {
  state.region = { lat, lon, name };
  localStorage.setItem(CONFIG.STORE_KEY, JSON.stringify(state.region));
  document.getElementById('locLabel').textContent = name;
  closeLocModal();
  initMap(lat, lon);
  fetchNearby();
  fetchLiveBuses();
  fetchSurveillance();
}

function useGPS() {
  document.getElementById('updatedTxt').textContent = 'Locating...';
  navigator.geolocation.getCurrentPosition(
    async (pos) => {
      const { latitude: lat, longitude: lon } = pos.coords;
      let label = lat.toFixed(3) + ', ' + lon.toFixed(3);
      try {
        const res = await fetch(API_V1 + '/reverse-geocode?place=' + lat + ',' + lon);
        const data = await res.json();
        if (data && data[0] && data[0].name) label = data[0].name;
      } catch (_) {}
      saveRegion(lat, lon, label);
    },
    () => alert('Location permission denied. Type a city or station name instead.'),
    { enableHighAccuracy: true, timeout: 8000 }
  );
}

async function searchRegion() {
  const q = document.getElementById('cityInput').value.trim();
  if (!q) return;
  const res = await fetch(API_V1 + '/geocode?text=' + encodeURIComponent(q));
  const data = await res.json();
  if (data && data.length) {
    saveRegion(data[0].lat, data[0].lon, data[0].name);
  } else {
    alert('Location not found. Try a larger city or station name.');
  }
}

async function fetchNearby() {
  const center = state.viewCenter || state.region;
  if (!center || state.mode !== 'DEPARTURES') return;
  document.getElementById('updatedTxt').textContent = 'Updating...';
  const { lat, lon } = center;
  const delta = 0.012;
  const stopsUrl = API_V1 + '/map/stops?min=' + (lat - delta) + ',' + (lon - delta) + '&max=' + (lat + delta) + ',' + (lon + delta);
  try {
    const stopsRes = await fetch(stopsUrl);
    const stops = await stopsRes.json();
    state.stopLayer.clearLayers();
    const topStops = (stops || []).slice(0, 12);
    topStops.forEach(s => {
      L.circleMarker([s.lat, s.lon], {
        radius: 5, color: '#FFF5F7', weight: 1, fillColor: '#9F1239', fillOpacity: 0.75
      }).bindPopup('<b>Stop:</b> ' + s.name).addTo(state.stopLayer);
    });

    const stopPromises = topStops.map(s =>
      fetch(CONFIG.TRANSITOUS + '/stoptimes?stopId=' + encodeURIComponent(s.id) + '&n=10')
        .then(r => r.json())
        .then(d => (d.stopTimes || []).map(st => ({ ...st, stopName: s.name })))
        .catch(() => [])
    );
    const results = (await Promise.all(stopPromises)).flat();
    results.sort((a, b) => new Date(a.place.departure) - new Date(b.place.departure));
    state.departures = results;
    localStorage.setItem(CONFIG.CACHE_KEY, JSON.stringify(results));
    renderAgencyChips();
    renderDepartures();
    const now = new Date();
    document.getElementById('updatedTxt').textContent = '♥ ' + now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch (e) {
    document.getElementById('updatedTxt').textContent = 'Offline / Retry';
  }
}

async function fetchLiveBuses() {
  const center = state.viewCenter || state.region;
  if (!center) return;
  try {
    const res = await fetch(CONFIG.PROXIES[0] + encodeURIComponent(CONFIG.SEPTA_BUSES));
    const data = await res.json();
    const routes = data && data.routes && data.routes[0] ? data.routes[0] : {};
    const nearby = [];
    Object.keys(routes).forEach(route => {
      (routes[route] || []).forEach(v => {
        const vLat = parseFloat(v.lat);
        const vLon = parseFloat(v.lng);
        if (Math.abs(vLat - center.lat) < 0.025 && Math.abs(vLon - center.lon) < 0.025) {
          nearby.push({ route: route, lat: vLat, lon: vLon, dest: v.destination || route, offset: v.Offset_sec || 0, block: v.BlockID || '' });
        }
      });
    });
    state.buses = nearby;
    state.busLayer.clearLayers();
    nearby.forEach(b => {
      const bIcon = L.divIcon({ className: 'bus-dot', html: b.route, iconSize: [26, 26], iconAnchor: [13, 13] });
      L.marker([b.lat, b.lon], { icon: bIcon })
        .bindPopup('<b>Route ' + b.route + '</b><br/>To: ' + b.dest + '<br/>Updated ' + b.offset + 's ago')
        .addTo(state.busLayer);
    });
    renderAgencyChips();
    if (state.activeLayer === 'BUSES') renderDepartures();
  } catch (_) {}
}

async function fetchSurveillance() {
  const center = state.viewCenter || state.region;
  if (!center) return;
  const gridKey = 'tw_surv_v2_' + center.lat.toFixed(2) + '_' + center.lon.toFixed(2);
  const cached = localStorage.getItem(gridKey);
  let elements = null;
  if (cached) {
    const parsed = JSON.parse(cached);
    if (Date.now() - parsed.ts < 86400000) elements = parsed.elements;
  }
  if (!elements) {
    const q = '[out:json][timeout:10];node["man_made"="surveillance"](around:1500,' + center.lat + ',' + center.lon + ');out body;';
    try {
      const res = await fetch(CONFIG.OVERPASS + encodeURIComponent(q));
      const data = await res.json();
      elements = data.elements || [];
      localStorage.setItem(gridKey, JSON.stringify({ ts: Date.now(), elements: elements }));
    } catch (_) { return; }
  }
  state.alprs = [];
  state.cctvs = [];
  state.alprLayer.clearLayers();
  state.cctvLayer.clearLayers();

  try {
    const paUrl = CONFIG.PENNDOT_CAMS + (center.lon - 0.03) + ',' + (center.lat - 0.03) + ',' + (center.lon + 0.03) + ',' + (center.lat + 0.03) + '&geometryType=esriGeometryEnvelope&inSR=4326&outSR=4326&outFields=*&f=json';
    const paRes = await fetch(paUrl);
    const paData = await paRes.json();
    (paData.features || []).forEach(f => {
      const a = f.attributes || {};
      const g = f.geometry || {};
      if (g.y && g.x) {
        const imgUrl = a.url || a.URL || a.image_url || a.IMAGE_URL || a.video_url || a.VIDEO_URL || a.snapshot_url || a.SNAPSHOT_URL || '';
        const camName = a.location_desc || a.LOCATION_DESC || a.camera_name || a.CAMERA_NAME || a.location || a.LOCATION || 'Highway Cam';
        const cam = { lat: g.y, lon: g.x, operator: 'PennDOT Live (5s refresh)', zone: camName, mount: a.COUNTY || a.county || 'Live Feed', img: imgUrl };
        state.cctvs.push(cam);
        const pop = '<b>🎥 ' + cam.zone + '</b><br/>' + cam.operator + (imgUrl ? '<br/><img referrerpolicy="no-referrer" class="cam-img" src="' + imgUrl + '" />' : '<br/><a href="https://511pa.com" target="_blank" style="color:#E11D48">Open 511PA Stream ↗</a>');
        L.circleMarker([g.y, g.x], { radius: 7, color: '#10B981', weight: 2, fillColor: '#E11D48', fillOpacity: 0.95 }).bindPopup(pop).addTo(state.cctvLayer);
      }
    });
  } catch (_) {}

  elements.forEach(n => {
    const tags = n.tags || {};
    const isAlpr = tags['surveillance:type'] === 'ALPR' || (tags.operator && /flock/i.test(tags.operator));
    const op = tags.operator || tags['surveillance:operator'] || tags.brand || tags.manufacturer || tags.name || 'Unlisted Operator';
    const detail = tags.description || tags.note || tags['camera:mount'] || tags['surveillance:zone'] || 'Street Pole';
    const dir = tags['camera:direction'] ? ' • Facing ' + tags['camera:direction'] : '';
    const item = { lat: n.lat, lon: n.lon, operator: op, zone: detail, mount: dir, img: '' };
    if (isAlpr) {
      state.alprs.push(item);
      L.circleMarker([n.lat, n.lon], { radius: 7, color: '#F59E0B', weight: 2, fillColor: '#0F0507', fillOpacity: 0.95 })
        .bindPopup('<b>📷 ALPR Reader</b><br/>Operator: ' + op + '<br/>Mount: ' + detail + dir).addTo(state.alprLayer);
    } else {
      state.cctvs.push(item);
      L.circleMarker([n.lat, n.lon], { radius: 6, color: '#10B981', weight: 2, fillColor: '#0F0507', fillOpacity: 0.95 })
        .bindPopup('<b>🎥 Street CCTV</b><br/>' + op + ' (' + detail + ')<br/><a href="https://511pa.com" target="_blank" style="color:#E11D48">Check 511PA Live Cams ↗</a>').addTo(state.cctvLayer);
    }
  });
  renderAgencyChips();
  if (state.activeLayer === 'ALPR' || state.activeLayer === 'CCTV') renderDepartures();
}

function renderAgencyChips() {
  const tabs = [
    { id: 'TRANSIT', label: '♥ Departures (' + state.departures.length + ')' },
    { id: 'BUSES', label: '🚌 Live Buses (' + state.buses.length + ')' },
    { id: 'ALPR', label: '📷 ALPRs (' + state.alprs.length + ')' },
    { id: 'CCTV', label: '🎥 CCTV (' + state.cctvs.length + ')' }
  ];
  document.getElementById('agencyChips').innerHTML = tabs.map(t =>
    '<button class="chip ' + (state.activeLayer === t.id ? 'active' : '') + '" onclick="setLayer(\'' + t.id + '\')">' + t.label + '</button>'
  ).join('');
}

function setLayer(id) {
  state.activeLayer = id;
  renderAgencyChips();
  renderDepartures();
}

async function locatePin(lat, lon, idx) {
  state.map.setView([lat, lon], 17);
  const el = document.getElementById('addr_' + idx);
  if (el && el.textContent.indexOf('•') === -1) {
    try {
      const r = await fetch(API_V1 + '/reverse-geocode?place=' + lat + ',' + lon);
      const d = await r.json();
      if (d && d[0] && d[0].name) el.textContent += ' • ' + d[0].name;
    } catch (_) {}
  }
}

function renderDepartures() {
  if (state.mode !== 'DEPARTURES') return;
  const feed = document.getElementById('feed');
  if (state.activeLayer === 'BUSES') {
    if (!state.buses.length) { feed.innerHTML = '<div class="empty">No live SEPTA vehicles in this map view.<br/>Pan the map and tap ♥ Scan This Area.</div>'; return; }
    feed.innerHTML = state.buses.map(b =>
      '<div class="card" onclick="state.map.setView([' + b.lat + ',' + b.lon + '],17)"><div class="card-left"><div class="route-top"><span class="badge">Route ' + b.route + '</span><span class="headsign">' + b.dest + '</span></div><div class="sub">Live GPS • Block ' + b.block + '</div></div><div class="eta-box"><div class="eta-min">LIVE</div><div class="eta-sub">' + b.offset + 's ago</div></div></div>'
    ).join('');
    return;
  }
  if (state.activeLayer === 'ALPR') {
    if (!state.alprs.length) { feed.innerHTML = '<div class="empty">No crowdsourced ALPRs mapped within 1.5km.<br/>Pan to major corridors and tap ♥ Scan This Area.</div>'; return; }
    feed.innerHTML = state.alprs.map((a, i) =>
      '<div class="card" onclick="locatePin(' + a.lat + ',' + a.lon + ',' + i + ')"><div class="card-left"><div class="route-top"><span class="badge" style="border-color:#F59E0B">ALPR</span><span class="headsign">' + a.operator + '</span></div><div id="addr_' + i + '" class="sub">' + a.zone + a.mount + ' (' + a.lat.toFixed(4) + ', ' + a.lon.toFixed(4) + ')</div></div><div class="eta-box"><div class="eta-sub late">TAP MAP</div></div></div>'
    ).join('');
    return;
  }
  if (state.activeLayer === 'CCTV') {
    if (!state.cctvs.length) { feed.innerHTML = '<div class="empty">No public CCTV nodes mapped within 1.5km.<br/>Pan to Center City / highways and tap ♥ Scan This Area.</div>'; return; }
    feed.innerHTML = state.cctvs.map((c, i) =>
      '<div class="card" style="flex-direction:column;align-items:stretch;" onclick="locatePin(' + c.lat + ',' + c.lon + ',' + i + ')"><div style="display:flex;justify-content:space-between;align-items:center;"><div class="card-left"><div class="route-top"><span class="badge" style="border-color:#10B981">CCTV</span><span class="headsign">' + c.zone + '</span></div><div id="addr_' + i + '" class="sub">' + c.operator + ' (' + c.lat.toFixed(4) + ', ' + c.lon.toFixed(4) + ')</div></div><a href="https://511pa.com" target="_blank" onclick="event.stopPropagation()" class="btn-ghost" style="text-decoration:none;color:#FFF;">511PA ↗</a></div>' + (c.img ? '<img referrerpolicy="no-referrer" class="cam-img" src="' + c.img + '" />' : '') + '</div>'
    ).join('');
    return;
  }
  const list = state.departures;
  if (!list.length) {
    feed.innerHTML = '<div class="empty">No live departures found nearby.<br/>Try panning the map and tapping ♥ Scan This Area.</div>';
    return;
  }
  const now = Date.now();
  feed.innerHTML = list.slice(0, 25).map(d => {
    const depTime = new Date(d.place.departure).getTime();
    const schedTime = new Date(d.place.scheduledDeparture || d.place.departure).getTime();
    const mins = Math.max(0, Math.round((depTime - now) / 60000));
    const delayMin = Math.round((depTime - schedTime) / 60000);
    const statusText = d.realTime ? (delayMin > 0 ? '+' + delayMin + 'm late' : 'On time') : 'Scheduled';
    return '<div class="card"><div class="card-left"><div class="route-top"><span class="badge">' + (d.routeShortName || d.mode) + '</span><span class="headsign">' + (d.headsign || d.agencyName) + '</span></div><div class="sub">' + d.stopName + ' • ' + (d.agencyName || '') + '</div></div><div class="eta-box"><div class="eta-min">' + (mins === 0 ? 'Now' : mins + 'm') + '</div><div class="eta-sub ' + (delayMin > 0 ? 'late' : '') + '">' + statusText + '</div></div></div>';
  }).join('');
}

async function planTrip() {
  const destText = document.getElementById('destInput').value.trim();
  if (!destText || !state.region) return;
  state.mode = 'ROUTE';
  document.getElementById('clearRouteBtn').style.display = 'block';
  document.getElementById('agencyChips').innerHTML = '<span class="chip active">♥ Best Routes</span>';
  const feed = document.getElementById('feed');
  feed.innerHTML = '<div class="empty">Calculating live transit routes...</div>';

  try {
    const geoRes = await fetch(API_V1 + '/geocode?text=' + encodeURIComponent(destText) + '&place=' + state.region.lat + ',' + state.region.lon);
    const geo = await geoRes.json();
    if (!geo || !geo.length) {
      feed.innerHTML = '<div class="empty">Destination not found. Try adding city or station name.</div>';
      return;
    }
    const to = geo[0];
    const planUrl = API_V1 + '/plan?fromPlace=' + state.region.lat + ',' + state.region.lon + '&toPlace=' + to.lat + ',' + to.lon;
    const planRes = await fetch(planUrl);
    const plan = await planRes.json();
    const itins = plan.itineraries || [];
    if (!itins.length) {
      feed.innerHTML = '<div class="empty">No transit routes found to ' + to.name + '.</div>';
      return;
    }
    feed.innerHTML = itins.slice(0, 6).map(it => {
      const mins = Math.round(it.duration / 60);
      const start = new Date(it.startTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const end = new Date(it.endTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const legsHtml = it.legs.map(l =>
        l.mode === 'WALK'
          ? '<span class="leg-pill">Walk ' + Math.max(1, Math.round(l.duration / 60)) + 'm</span>'
          : '<span class="badge">' + (l.routeShortName || l.mode) + '</span>'
      ).join('→');
      return '<div class="card itin-card">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;">' +
          '<span style="font-weight:800;font-size:16px;color:var(--crimson);">' + mins + ' min</span>' +
          '<span class="sub">' + start + ' – ' + end + '</span>' +
        '</div>' +
        '<div class="legs">' + legsHtml + '</div>' +
      '</div>';
    }).join('');
  } catch (e) {
    feed.innerHTML = '<div class="empty">Error fetching route. Check connection and try again.</div>';
  }
}

function clearTrip() {
  state.mode = 'DEPARTURES';
  document.getElementById('destInput').value = '';
  document.getElementById('clearRouteBtn').style.display = 'none';
  renderAgencyChips();
  renderDepartures();
  fetchNearby();
}

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.region && state.mode === 'DEPARTURES') {
    fetchNearby();
  }
});

(function boot() {
  const saved = localStorage.getItem(CONFIG.STORE_KEY);
  const cachedDeps = localStorage.getItem(CONFIG.CACHE_KEY);
  if (saved) {
    state.region = JSON.parse(saved);
    document.getElementById('locLabel').textContent = state.region.name;
    initMap(state.region.lat, state.region.lon);
    if (cachedDeps) {
      state.departures = JSON.parse(cachedDeps);
      renderAgencyChips();
      renderDepartures();
    }
    fetchNearby();
    fetchLiveBuses();
    fetchSurveillance();
  } else {
    openLocModal();
  }
  setInterval(() => {
    if (document.visibilityState === 'visible' && state.region && state.mode === 'DEPARTURES') {
      fetchNearby();
      fetchLiveBuses();
    }
  }, 20000);
})();
