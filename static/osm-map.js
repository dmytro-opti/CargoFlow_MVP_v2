import {
  atlas,
  city,
  tr,
  esc,
  fmt,
  duration,
  money,
  situations,
  phases,
  icon,
} from './portal-ui.js';
import { attachLocalMap } from './local-map.js';
const L = window.L;
const roadKey = (a, b) => a + '|' + b;
const canonical = (a, b) => [a, b].sort().join('|');
export class DispatchMap {
  constructor(
    id,
    {
      scope = 'ukraine',
      onRoad,
      onCity,
      onDriver,
      onPickStop,
      network = null,
      compact = false,
    } = {},
  ) {
    this.el = document.getElementById(id);
    this.scope = scope;
    this.network = network;
    this.onRoad = onRoad;
    this.onCity = onCity;
    this.onPickStop = onPickStop;
    this.onDriver = onDriver;
    this.compact = compact;
    this.legs = [];
    this.stops = [];
    this.vehicles = new Map();
    this.plans = [];
    this.label = 'cost';
    this.map = L.map(this.el, {
      scrollWheelZoom: false,
      zoomControl: false,
      preferCanvas: false,
      minZoom: 3,
      maxZoom: 18,
      attributionControl: true,
    });
    this.map.attributionControl.setPrefix(false);
    this.map.attributionControl.addAttribution(
      '<a target="_blank" rel="noopener" href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a>',
    );
    this.map.createPane('baseVector');
    this.map.getPane('baseVector').style.zIndex = 190;
    fetch('/static/assets/europe.json')
      .then((r) => r.json())
      .then((data) =>
        L.geoJSON(data, {
          pane: 'baseVector',
          interactive: false,
          style: (f) => ({
            color: '#c6ccb9',
            weight: 1,
            fillOpacity: 1,
            fillColor: f.properties.name === 'Ukraine' ? '#f8f5e9' : '#e9eee2',
          }),
        }).addTo(this.map),
      )
      .catch(() => {});
    attachLocalMap(this.map);
    this.tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxNativeZoom: 19,
      opacity: 0.97,
      updateWhenIdle: true,
      keepBuffer: 1,
    }).addTo(this.map);
    this.map.createPane('cf-labels');
    this.map.getPane('cf-labels').style.zIndex = 590;
    this.roads = L.layerGroup().addTo(this.map);
    this.paths = L.layerGroup().addTo(this.map);
    this.labels = L.layerGroup().addTo(this.map);
    this.nodes = L.layerGroup().addTo(this.map);
    this.el.style.background = '#dde9e7';
    const controls = L.control({ position: 'topright' });
    controls.onAdd = () => {
      const wrap = L.DomUtil.create('div', 'cf-map-tools');
      wrap.innerHTML = `<button type="button" aria-label="${tr('Наблизити', 'Zoom in')}">+</button><button type="button" aria-label="${tr('Віддалити', 'Zoom out')}">−</button><button type="button" aria-label="${tr('Показати маршрут', 'Fit route')}">${icon('expand', 16)}</button>`;
      L.DomEvent.disableClickPropagation(wrap);
      const [plus, minus, fit] = wrap.children;
      plus.onclick = () => this.map.zoomIn();
      minus.onclick = () => this.map.zoomOut();
      fit.onclick = () => this.fit(Boolean(this.legs.length));
      return wrap;
    };
    controls.addTo(this.map);
    const status = L.control({ position: 'bottomleft' });
    status.onAdd = () => {
      this.status = L.DomUtil.create('span', 'map-status');
      this.status.textContent = tr('Дорожні дані OSM', 'OSM road data');
      return this.status;
    };
    status.addTo(this.map);
    this.tiles.on('tileerror', () => {
      this.status.textContent = tr(
        'Фон недоступний · збережені дороги OSM',
        'Basemap unavailable · saved OSM roads',
      );
    });
    this.tiles.on('tileload', () => {
      this.status.textContent = 'OpenStreetMap';
    });
    this.map.on('zoomend moveend', () => this.drawLabels());
    this.fit(false);
    this.draw();
    new ResizeObserver(() => this.map.invalidateSize({ pan: false })).observe(this.el);
  }
  point(id) {
    const p = atlas.places[id];
    return p ? [p.lat, p.lon] : null;
  }
  geometry(a, b) {
    return atlas.roads[roadKey(a, b)]?.geometry || [];
  }
  visible(id) {
    return this.scope === 'europe' || atlas.places[id]?.country === 'UA';
  }
  fit(route = true) {
    let coords = route ? this.legs.flatMap((e) => this.geometry(e.from, e.to)) : [];
    if (!coords.length && this.compact && this.stops.length)
      coords = this.stops.map((id) => this.point(id));
    if (!coords.length)
      coords =
        this.scope === 'europe'
          ? [
              [45.55, 12.4],
              [53.1, 37.3],
            ]
          : [
              [46.32, 23.2],
              [51.45, 36.6],
            ];
    this.map.fitBounds(L.latLngBounds(coords), { padding: [26, 24], maxZoom: 13, animate: false });
  }
  setScope(scope) {
    this.scope = scope;
    this.draw();
    this.fit(false);
  }
  setNetwork(network) {
    this.network = network;
    this.draw();
  }
  setLabel(label) {
    this.label = label;
    this.drawLabels();
  }
  setPlan(segments = [], stops = [], plans = []) {
    this.legs = segments.filter((e) => e.from && e.to);
    this.stops = [...new Set(stops)];
    this.plans = plans;
    this.draw();
  }
  draw() {
    this.roads.clearLayers();
    this.paths.clearLayers();
    this.nodes.clearLayers();
    for (const edge of this.network?.edges || []) {
      if (!this.visible(edge.a) || !this.visible(edge.b)) continue;
      const line = L.polyline(this.geometry(edge.a, edge.b), {
        color: edge.delay_minutes ? '#aa8551' : '#627f88',
        weight: 2,
        opacity: 0.74,
      }).addTo(this.roads);
      const hit = L.polyline(line.getLatLngs(), { weight: 13, opacity: 0 }).addTo(this.roads);
      hit.on('click', () => this.roadInfo(edge));
    }
    for (const trip of this.plans)
      for (const e of trip.route.events.filter((e) => e.km)) {
        if (this.visible(e.from) && this.visible(e.to))
          L.polyline(this.geometry(e.from, e.to), {
            color: '#454b55',
            weight: 3,
            opacity: 0.6,
            interactive: false,
          }).addTo(this.paths);
      }
    for (const e of this.legs) {
      const points = this.geometry(e.from, e.to);
      if (!points.length) continue;
      L.polyline(points, { color: '#fff', weight: 7, opacity: 0.85, interactive: false }).addTo(
        this.paths,
      );
      const segment = L.polyline(points, {
        color: e.type === 'empty' ? '#595d66' : '#f0500d',
        weight: 4,
        dashArray: e.type === 'empty' ? '8 7' : undefined,
      }).addTo(this.paths);
      segment.on('click', () =>
        this.roadInfo(
          this.network?.edges.find((x) => canonical(x.a, x.b) === canonical(e.from, e.to)),
          e,
        ),
      );
    }
    const markers =
      (this.network && !this.compact) || this.onPickStop
        ? Object.keys(atlas.places).filter((k) => this.visible(k))
        : this.stops;
    for (const k of markers) {
      if (!atlas.places[k]) continue;
      const p = atlas.places[k];
      const primary = this.stops.includes(k);
      const m = L.circleMarker(this.point(k), {
        radius: primary ? 6 : 4,
        weight: 2,
        color: primary ? '#e3470d' : '#435359',
        fill: true,
        fillColor: 'white',
        fillOpacity: 1,
        className: 'city-group',
      }).addTo(this.nodes);
      m.getElement()?.setAttribute('data-stop', k);
      m.getElement()?.setAttribute('aria-label', city(k));
      m.bindTooltip(esc(city(k)), {
        permanent: primary || this.map.getZoom() >= 8,
        direction: 'top',
        className: 'hub-label',
        offset: [0, -4],
      });
      m.on('click', () => {
        const a = document.createElement('div');
        a.innerHTML = `<strong>${esc(city(k))}</strong><br><span>${fmt(p.lat, 5)}, ${fmt(p.lon, 5)}</span><br><a href="${esc(p.url)}" target="_blank" rel="noopener">OpenStreetMap ↗</a>`;
        if (this.onCity) {
          const b = document.createElement('button');
          b.textContent = tr('Замовлення звідси', 'Find orders here');
          b.onclick = () => this.onCity(k);
          a.append(document.createElement('br'), b);
        }
        if (this.onPickStop) {
          const actions = document.createElement('div');
          actions.className = 'actions paired-stops';
          for (const [field, label] of [
            ['a', tr('Забрати тут', 'Pick up here')],
            ['b', tr('Доставити сюди', 'Deliver here')],
          ]) {
            const button = document.createElement('button');
            button.className = 'btn light sm';
            button.textContent = label;
            button.onclick = () => {
              this.map.closePopup();
              this.onPickStop(field, k);
            };
            actions.append(button);
          }
          a.append(actions);
        }
        m.bindPopup(a).openPopup();
      });
    }
    this.drawLabels();
  }
  roadInfo(edge, leg) {
    if (this.onRoad && edge) {
      const direction = leg && this.network?.directions[roadKey(leg.from, leg.to)];
      return this.onRoad(direction || edge, leg);
    }
    const a = leg?.from || edge?.a,
      b = leg?.to || edge?.b,
      road = atlas.roads[roadKey(a, b)];
    if (!road) return;
    const p = road.geometry[Math.floor(road.geometry.length / 2)];
    L.popup()
      .setLatLng(p)
      .setContent(
        `<b>${esc(city(a))} → ${esc(city(b))}</b><br>${esc(road.refs.join(' · '))} · ${fmt(road.km, 1)} ${tr('км', 'km')}<br>${esc(road.streets.slice(0, 2).join(' · '))}`,
      )
      .openOn(this.map);
  }
  drawLabels() {
    if (!this.labels) return;
    this.labels.clearLayers();
    if (!this.network) return;
    const active = new Map(this.legs.map((e) => [canonical(e.from, e.to), e]));
    const occupied = [];
    const edges = [...this.network.edges].sort(
      (a, b) => Number(active.has(canonical(b.a, b.b))) - Number(active.has(canonical(a.a, a.b))),
    );
    for (const edge of edges) {
      if (!this.visible(edge.a) || !this.visible(edge.b)) continue;
      const sel = active.get(canonical(edge.a, edge.b));
      const e = (sel && this.network.directions?.[roadKey(sel.from, sel.to)]) || edge;
      if (
        (this.label === 'border' && !e.border_hours) ||
        (this.label === 'traffic' && !e.delay_minutes)
      )
        continue;
      const points = this.geometry(e.a, e.b),
        mid = points[Math.floor(points.length / 2)];
      if (!mid || !this.map.getBounds().contains(mid)) continue;
      const pixel = this.map.latLngToContainerPoint(mid);
      if (occupied.some((p) => Math.abs(p.x - pixel.x) < 73 && Math.abs(p.y - pixel.y) < 24))
        continue;
      occupied.push(pixel);
      const label =
        this.label === 'distance'
          ? `${fmt(e.km, 0)} ${tr('км', 'km')}`
          : this.label === 'border'
            ? duration(e.border_hours)
            : this.label === 'traffic'
              ? `+${e.delay_minutes} ${tr('хв', 'min')}`
              : money(sel?.cost ?? e.cost);
      L.marker(mid, {
        pane: 'cf-labels',
        keyboard: true,
        title: `${city(e.a)} → ${city(e.b)} · ${label}`,
        icon: L.divIcon({
          className: 'road-tag ' + (sel ? 'active' : ''),
          html: esc(label),
          iconSize: [68, 21],
          iconAnchor: [34, 10],
        }),
      })
        .addTo(this.labels)
        .on('click', () => this.roadInfo(e, sel));
    }
  }
  setPositions(list, selected) {
    const keep = new Set();
    for (const p of list) {
      const id = p.vehicle_id;
      keep.add(id);
      let m = this.vehicles.get(id);
      if (!m) {
        m = L.marker([p.lat, p.lon], {
          zIndexOffset: 1000,
          icon: L.divIcon({
            className: 'truck-pin vehicle-pin',
            html: icon('truck', 17),
            iconSize: [28, 28],
            iconAnchor: [14, 14],
          }),
        }).addTo(this.map);
        this.vehicles.set(id, m);
        m.on('click', () => this.onDriver?.(id));
      }
      m.setLatLng([p.lat, p.lon]);
      m.getElement()?.classList.toggle('selected', id === selected);
      m.bindTooltip(`${esc(id)} · ${esc(phases[p.phase] || p.phase)}`);
    }
    for (const [id, m] of this.vehicles)
      if (!keep.has(id)) {
        m.remove();
        this.vehicles.delete(id);
      }
  }
  follow(id) {
    const m = this.vehicles.get(id);
    if (m) this.map.setView(m.getLatLng(), Math.max(9, this.map.getZoom()));
  }
}
