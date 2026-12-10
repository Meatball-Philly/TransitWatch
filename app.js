const API_V1 = CONFIG.TRANSITOUS.replace('/v6', '/v1');
const TROLLEY_ROUTES = new Set(['10', '11', '13', '15', '34', '36', '101', '102', 'G']);

let state = {
  region: null,
  viewCenter: null,
  departures: [],
  vehicles: [],
  alerts: [],
  routeFilter: null,
  activeLayer: 'TRANSIT',
  mode: 'DEPARTURES',
  bikeMode: false,
  map: null,
  tileLayer: null,
  userMarker: null,
  stopLayer: null,
  vehLayer: null
};

const heartPinSvg = '<svg class="heart-pin" viewBox="0 0 24 24"><path fill="#E11D48" stroke="#FFF5F7" stroke-width="1.5" d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>';

function initMap(lat, lon) {
  state.viewCenter = { lat: lat, lon: lon };
  if (!state.map) {
    state.map = L.map('map', { zoomControl: false }).setView([lat, lon], 15);
    state.tileLayer = L.tileLayer(CONFIG.MAP_TILES, { maxZoom: 19 }).addTo(state.map);
    state.stopLayer = L.layerGroup().addTo(state.map);
    state.vehLayer = L.layerGroup().addTo(state.map);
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

function toggleBikeLayer() {
  if (!state.map || !state.tileLayer) return;
  state.bikeMode = !state.bikeMode;
  const btn = document.getElementById('bikeBtn');
  btn.classList.toggle('active', state.bikeMode);
  state.tileLayer.setUrl(state.bikeMode ? CONFIG.BIKE_TILES : CONFIG.MAP_TILES);
}

function scanMapArea() {
  if (!state.map) return;
  const c = state.map.getCenter();
  state.viewCenter = { lat: c.lat, lon: c.lng };
  document.getElementById('scanBtn').style.display = 'none';
  fetchNearby();
  fetchLiveVehicles();
}

function centerOnSelf() {
  if (!state.map || !state.region) return;
  state.map.setView([state.region.lat, state.region.lon], 15);
  state.viewCenter = { lat: state.region.lat, lon: state.region.lon };
  document.getElementById('scanBtn').style.display = 'none';
  fetchNearby();
  fetchLiveVehicles();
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
  fetchLiveVehicles();
  fetchAlerts();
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

async function fetchWithProxy(targetUrl) {
  for (let i = 0; i < CONFIG.PROXIES.length; i++) {
    try {
      const res = await fetch(CONFIG.PROXIES[i] + encodeURIComponent(targetUrl));
      if (res.ok) return await res.json();
    } catch (_) {}
  }
  throw new Error('All proxies failed');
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
      fetch(CONFIG.TRANSITOUS + '/stoptimes?stopId=' + encodeURIComponent(s.stopId || s.id) + '&n=10')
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

async function fetchLiveVehicles() {
  const center = state.viewCenter || state.region;
  if (!center) return;
  const nearby = [];

  const [busData, railData, amtrakData] = await Promise.allSettled([
    fetchWithProxy(CONFIG.SEPTA_BUSES),
    fetchWithProxy(CONFIG.SEPTA_TRAINS),
    fetch(CONFIG.AMTRAK_TRAINS).then(r => r.json())
  ]);

  if (busData.status === 'fulfilled' && busData.value && busData.value.routes) {
    const routes = busData.value.routes[0] || {};
    Object.keys(routes).forEach(route => {
      (routes[route] || []).forEach(v => {
        const vLat = parseFloat(v.lat);
        const vLon = parseFloat(v.lng);
        if (Math.abs(vLat - center.lat) < 0.025 && Math.abs(vLon - center.lon) < 0.025) {
          const isTrolley = TROLLEY_ROUTES.has(String(route));
          nearby.push({
            kind: isTrolley ? 'Trolley' : 'Bus',
            css: isTrolley ? 'veh-trolley' : 'veh-bus',
            badge: String(route),
            route: String(route),
            lat: vLat,
            lon: vLon,
            dest: v.destination || route,
            status: (v.Offset_sec || 0) + 's ago',
            sub: (isTrolley ? 'SEPTA Trolley' : 'SEPTA Bus') + ' • Block ' + (v.BlockID || '')
          });
        }
      });
    });
  }

  if (railData.status === 'fulfilled' && Array.isArray(railData.value)) {
    railData.value.forEach(t => {
      const tLat = parseFloat(t.lat);
      const tLon = parseFloat(t.lon);
      if (Math.abs(tLat - center.lat) < 0.045 && Math.abs(tLon - center.lon) < 0.045) {
        const late = parseInt(t.late || 0, 10);
        nearby.push({
          kind: 'Regional Rail',
          css: 'veh-rail',
          badge: 'RR',
          route: t.line || 'Regional Rail',
          lat: tLat,
          lon: tLon,
          dest: (t.line || '') + ' → ' + (t.dest || ''),
          status: late > 0 ? '+' + late + 'm late' : 'On time',
          sub: 'Train #' + (t.trainno || '') + ' • Next: ' + (t.nextstop || '')
        });
      }
    });
  }

  if (amtrakData.status === 'fulfilled' && amtrakData.value) {
    Object.keys(amtrakData.value).forEach(num => {
      (amtrakData.value[num] || []).forEach(a => {
        const aLat = parseFloat(a.lat);
        const aLon = parseFloat(a.lon);
        if (Math.abs(aLat - center.lat) < 0.06 && Math.abs(aLon - center.lon) < 0.06) {
          nearby.push({
            kind: 'Amtrak',
            css: 'veh-amtrak',
            badge: 'AMK',
            route: a.routeName || 'Amtrak #' + num,
            lat: aLat,
            lon: aLon,
            dest: (a.routeName || 'Amtrak') + ' → ' + (a.destName || ''),
            status: a.trainTimely || 'Live',
            sub: 'Amtrak #' + num + ' • ' + Math.round(a.velocity || 0) + ' mph'
          });
        }
      });
    });
  }

  state.vehicles = nearby;
  renderVehicleDots();
  renderAgencyChips();
  if (state.activeLayer === 'VEHICLES') renderDepartures();
}

function renderVehicleDots() {
  state.vehLayer.clearLayers();
  const list = state.routeFilter
    ? state.vehicles.filter(v => v.route.toUpperCase().includes(state.routeFilter.toUpperCase()))
    : state.vehicles;
  list.forEach(v => {
    const vIcon = L.divIcon({
      className: 'veh-dot ' + v.css,
      html: v.badge,
      iconSize: [26, 26],
      iconAnchor: [13, 13]
    });
    L.marker([v.lat, v.lon], { icon: vIcon })
      .bindPopup('<b>' + v.kind + ' ' + v.route + '</b><br/>' + v.dest + '<br/>' + v.sub + ' (' + v.status + ')')
      .addTo(state.vehLayer);
  });
}

async function fetchAlerts() {
  try {
    const data = await fetchWithProxy(CONFIG.SEPTA_ALERTS);
    const list = Array.isArray(data) ? data : [];
    state.alerts = list.filter(a => a && (a.current_message || a.advisory_message || a.detour_message));
    renderAgencyChips();
    renderDepartures();
  } catch (_) {}
}

function toggleRouteFilter(route) {
  state.routeFilter = (state.routeFilter === route) ? null : route;
  renderVehicleDots();
  renderAgencyChips();
  renderDepartures();
}

function renderAgencyChips() {
  const tabs = [
    { id: 'TRANSIT', label: '♥ Departures (' + state.departures.length + ')' },
    { id: 'VEHICLES', label: '● Live (' + state.vehicles.length + ')' },
    { id: 'ALERTS', label: '⚠ Alerts (' + state.alerts.length + ')' }
  ];
  const filterChip = state.routeFilter
    ? '<button class="chip active" onclick="toggleRouteFilter(\'' + state.routeFilter.replace(/'/g, "\\'") + '\')">✕ Route ' + state.routeFilter + '</button>'
    : '';
  document.getElementById('agencyChips').innerHTML = filterChip + tabs.map(t =>
    '<button class="chip ' + (state.activeLayer === t.id ? 'active' : '') + '" onclick="setLayer(\'' + t.id + '\')">' + t.label + '</button>'
  ).join('');
}

function setLayer(id) {
  state.activeLayer = id;
  renderAgencyChips();
  renderDepartures();
}

function getRouteAlert(routeShortName) {
  if (!routeShortName || !state.alerts.length) return null;
  const target = String(routeShortName).toUpperCase();
  return state.alerts.find(a => {
    const r = String(a.route_name || a.route_id || '').toUpperCase();
    return r === target || r.includes('ROUTE ' + target) || r.includes(' ' + target + ' ');
  });
}

function renderDepartures() {
  if (state.mode !== 'DEPARTURES') return;
  const feed = document.getElementById('feed');
  if (state.activeLayer === 'ALERTS') {
    if (!state.alerts.length) {
      feed.innerHTML = '<div class="empty">No active SEPTA service alerts or detours reported.</div>';
      return;
    }
    feed.innerHTML = state.alerts.slice(0, 30).map(a => {
      const title = a.route_name || a.route_id || 'SEPTA Alert';
      const rawMsg = a.detour_message || a.current_message || a.advisory_message || '';
      const cleanMsg = rawMsg.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
      return '<div class="card itin-card"><div class="route-top"><span class="badge" style="border-color:var(--warn)">⚠ ' + title + '</span></div><div class="sub" style="white-space:normal;line-height:1.4;">' + cleanMsg + '</div></div>';
    }).join('');
    return;
  }
  if (state.activeLayer === 'VEHICLES') {
    if (!state.vehicles.length) {
      feed.innerHTML = '<div class="empty">No live buses, trolleys, or trains in this view.<br/>Pan the map and tap ♥ Scan This Area.</div>';
      return;
    }
    const vList = state.routeFilter
      ? state.vehicles.filter(v => v.route.toUpperCase().includes(state.routeFilter.toUpperCase()))
      : state.vehicles;
    feed.innerHTML = vList.map(v =>
      '<div class="card" onclick="state.map.setView([' + v.lat + ',' + v.lon + '],17);toggleRouteFilter(\'' + v.route.replace(/'/g, "\\'") + '\')"><div class="card-left"><div class="route-top"><span class="badge">' + v.kind + ' ' + v.route + '</span><span class="headsign">' + v.dest + '</span></div><div class="sub">' + v.sub + '</div></div><div class="eta-box"><div class="eta-min">LIVE</div><div class="eta-sub">' + v.status + '</div></div></div>'
    ).join('');
    return;
  }
  const list = state.routeFilter
    ? state.departures.filter(d => String(d.routeShortName || d.mode).toUpperCase() === state.routeFilter.toUpperCase())
    : state.departures;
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
    const hasAlert = getRouteAlert(d.routeShortName);
    const alertBadge = hasAlert ? '<span class="badge" style="background:var(--warn);border-color:var(--warn);color:#0F0507;">⚠ Alert</span>' : '';
    const rName = String(d.routeShortName || d.mode).replace(/'/g, "\\'");
    return '<div class="card" onclick="toggleRouteFilter(\'' + rName + '\')"><div class="card-left"><div class="route-top"><span class="badge">' + (d.routeShortName || d.mode) + '</span>' + alertBadge + '<span class="headsign">' + (d.headsign || d.agencyName) + '</span></div><div class="sub">' + d.stopName + ' • ' + (d.agencyName || '') + '</div></div><div class="eta-box"><div class="eta-min">' + (mins === 0 ? 'Now' : mins + 'm') + '</div><div class="eta-sub ' + (delayMin > 0 ? 'late' : '') + '">' + statusText + '</div></div></div>';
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
    fetchLiveVehicles();
    fetchAlerts();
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
    fetchLiveVehicles();
    fetchAlerts();
  } else {
    openLocModal();
  }
  setInterval(() => {
    if (document.visibilityState === 'visible' && state.region && state.mode === 'DEPARTURES') {
      fetchNearby();
      fetchLiveVehicles();
    }
  }, 20000);
})();
