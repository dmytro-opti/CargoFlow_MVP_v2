import {
  atlas,
  city,
  tr,
  esc,
  fmt,
  duration,
  money,
  vehicleName,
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
    this.following = null;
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
    this.map.on('dragstart', () => this.stopFollowing());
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
      fit.onclick = () => {
        this.stopFollowing();
        this.fit(Boolean(this.legs.length));
      };
      return wrap;
    };
    controls.addTo(this.map);
    const tracking = L.control({ position: 'topleft' });
    tracking.onAdd = () => {
      this.stopFollow = L.DomUtil.create('button', 'map-follow-stop');
      this.stopFollow.type = 'button';
      this.stopFollow.hidden = true;
      L.DomEvent.disableClickPropagation(this.stopFollow);
      this.stopFollow.onclick = () => this.stopFollowing();
      return this.stopFollow;
    };
    tracking.addTo(this.map);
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
    this.stopFollowing();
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
      const target = segment.getElement();
      if (target) {
        target.setAttribute('tabindex', '0');
        target.setAttribute('role', 'button');
        target.setAttribute('aria-label', city(e.from) + ' → ' + city(e.to));
        target.dataset.road = roadKey(e.from, e.to);
        target.onkeydown = (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            segment.fire('click');
          }
        };
      }
      segment.bindTooltip(esc(city(e.from)) + ' → ' + esc(city(e.to)), { sticky: true });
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
    const a = leg?.from || edge?.a,
      b = leg?.to || edge?.b,
      road = atlas.roads[roadKey(a, b)];
    if (!road) return;
    const focus = () => {
      this.stopFollowing();
      this.map.fitBounds(road.geometry, { padding: [20, 20], maxZoom: 15 });
    };
    const reverse = () =>
      this.roadInfo(
        this.network?.directions[roadKey(b, a)] || { a: b, b: a },
        this.legs.find((e) => e.from === b && e.to === a),
      );
    if (this.onRoad && edge) {
      return this.onRoad(this.network?.directions[roadKey(a, b)] || edge, leg, focus, reverse);
    }
    const p = road.geometry[Math.floor(road.geometry.length / 2)];
    const panel = document.createElement('div');
    panel.className = 'map-inspector';
    panel.innerHTML = `<strong>${esc(city(a))} → ${esc(city(b))}</strong><small>${esc(road.refs.join(' · ') || tr('Місцева дорога', 'Local road'))}</small>
      <span>${fmt(road.km, 1)} ${tr('км', 'km')} · ${duration(road.minutes / 60)} OSRM</span>
      ${leg?.cost != null ? `<span>${tr('Вартість відрізка', 'Planned segment cost')} · ${money(leg.cost, 2)}</span>` : ''}
      ${leg?.end != null && leg.start != null ? `<span>${tr('Плановий час', 'Planned time')} · ${duration(leg.end - leg.start)}</span>` : ''}
      <small>${esc(road.streets.slice(0, 3).join(' · '))}</small>
      <div class="map-pop-actions"><button type="button" data-zoom-road>${tr('Наблизити дорогу', 'Zoom to road')}</button><button type="button" data-reverse-road>${tr('Зворотний напрямок', 'Reverse direction')}</button></div>`;
    panel.querySelector('[data-zoom-road]').onclick = focus;
    panel.querySelector('[data-reverse-road]').onclick = reverse;
    this.roadPopup ??= L.popup({ maxWidth: 250 });
    const switching =
      this.roadPopup.isOpen() && this.roadPopup.getElement().contains(document.activeElement);
    this.roadPopup.setLatLng(p).setContent(panel).openOn(this.map);
    if (switching) panel.querySelector('[data-reverse-road]').focus({ preventScroll: true });
  }
  drawLabels() {
    if (!this.labels) return;
    this.labels.clearLayers();
    const active = new Map();
    for (const leg of this.legs) {
      const key = canonical(leg.from, leg.to);
      if (!active.has(key) || active.get(key).type === 'empty') active.set(key, leg);
    }
    const occupied = [];
    const edges = this.network
      ? [...this.network.edges].sort(
          (a, b) =>
            Number(active.has(canonical(b.a, b.b))) - Number(active.has(canonical(a.a, a.b))),
        )
      : Array.from(active.values(), (leg) => ({
          a: leg.from,
          b: leg.to,
          km: atlas.roads[roadKey(leg.from, leg.to)]?.km,
        }));
    for (const edge of edges) {
      if (this.network && (!this.visible(edge.a) || !this.visible(edge.b))) continue;
      const sel = active.get(canonical(edge.a, edge.b));
      const e = (sel && this.network?.directions?.[roadKey(sel.from, sel.to)]) || edge;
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
        this.label === 'distance' || (this.label === 'cost' && sel?.cost == null && e.cost == null)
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
  vehiclePanel(id, name) {
    const panel = document.createElement('div');
    panel.className = 'map-inspector vehicle-inspector';
    panel.innerHTML = `<strong>${esc(name)}</strong><span data-phase></span><b data-road></b><small data-motion></small><small data-eta></small><button type="button" data-follow-car>${tr('Стежити за авто', 'Follow vehicle')}</button>`;
    panel.querySelector('button').onclick = () => this.follow(id);
    return panel;
  }
  setPositions(list, selected) {
    const keep = new Set();
    for (const p of list) {
      const id = p.vehicle_id;
      const name = [p.vehicle_name ? vehicleName({ name: p.vehicle_name }) : id, p.plate]
        .filter(Boolean)
        .join(' · ');
      keep.add(id);
      let m = this.vehicles.get(id);
      if (!m) {
        m = L.marker([p.lat, p.lon], {
          zIndexOffset: 1000,
          title: name,
          alt: name,
          icon: L.divIcon({
            className: 'truck-pin vehicle-pin',
            html: icon('truck', 17),
            iconSize: [28, 28],
            iconAnchor: [14, 14],
          }),
        }).addTo(this.map);
        m.on('click', () => this.onDriver?.(id));
        m.bindPopup(this.vehiclePanel(id, name), { autoPan: false, maxWidth: 250 });
        m.bindTooltip('');
        m.getElement().dataset.vehicle = id;
        this.vehicles.set(id, m);
      }
      m.setLatLng([p.lat, p.lon]);
      m.getElement()?.classList.toggle('selected', id === selected);
      m.setTooltipContent(`${esc(name)} · ${esc(phases[p.phase] || p.phase)}`);
      const panel = m.getPopup().getContent();
      panel.querySelector('[data-phase]').textContent = phases[p.phase] || p.phase;
      panel.querySelector('[data-road]').textContent =
        p.from_city && p.from_city !== p.next_city
          ? city(p.from_city) + ' → ' + city(p.next_city)
          : city(p.next_city) || '';
      panel.querySelector('[data-motion]').textContent = [
        p.road_speed_kmh != null ? fmt(p.road_speed_kmh) + ' ' + tr('км/год', 'km/h') : '',
        p.leg_progress != null ? fmt(p.leg_progress) + '% ' + tr('відрізка', 'of segment') : '',
      ]
        .filter(Boolean)
        .join(' · ');
      const remaining = p.delivery_remaining ?? p.remaining;
      panel.querySelector('[data-eta]').textContent =
        remaining != null
          ? (p.delivery_remaining != null
              ? tr('До доставки', 'Until delivery')
              : tr('До кінця рейсу', 'Trip remaining')) +
            ' · ' +
            duration(remaining)
          : '';
      if (id === this.following) this.map.panTo(m.getLatLng(), { animate: false });
    }
    for (const [id, m] of this.vehicles)
      if (!keep.has(id)) {
        if (id === this.following) this.stopFollowing();
        m.remove();
        this.vehicles.delete(id);
      }
  }
  stopFollowing() {
    this.following = null;
    this.stopFollow.hidden = true;
  }
  follow(id) {
    const m = this.vehicles.get(id);
    if (!m) return;
    this.following = id;
    this.stopFollow.hidden = false;
    this.stopFollow.textContent = tr('Зупинити стеження', 'Stop following') + ' · ' + id;
    this.map.setView(m.getLatLng(), Math.max(9, this.map.getZoom()), { animate: false });
    m.openPopup();
  }
}
