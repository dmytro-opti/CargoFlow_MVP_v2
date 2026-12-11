import { icon } from './icons.js';

const esc = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const NS = 'http://www.w3.org/2000/svg';
export const project = (lon, lat) => [
  lon * 50,
  ((-Math.log(Math.tan(Math.PI / 4 + (Math.max(-80, Math.min(80, lat)) * Math.PI) / 360)) * 180) /
    Math.PI) *
    50,
];
const key = (a, b) => [a, b].sort().join('|');

export class RoadMap {
  constructor(container, geography, network, callbacks) {
    this.container = container;
    this.geography = geography;
    this.network = network;
    this.callbacks = callbacks;
    this.scope = 'ukraine';
    this.label = 'cost';
    this.routes = [];
    this.positions = [];
    this.selected = 'VAN';
    this.money = (x) => '₴' + Math.round(x);
    this.route = null;
    this.following = false;
    container.innerHTML = `<svg class="map-svg" role="img" aria-label="Interactive map of Ukraine with road costs and live vehicle positions"><defs><pattern id="map-grid" width="35" height="35" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r=".65" fill="#bec7b7" opacity=".26"/></pattern></defs><g id="geo-layer"></g><g id="country-labels"></g><g id="road-layer"></g><g id="route-layer"></g><g id="cost-layer"></g><g id="city-layer"></g><g id="vehicle-layer"></g></svg>`;
    this.svg = container.querySelector('svg');
    this.renderCountries();
    this.render();
    this.bindPanZoom();
    this.observer = new ResizeObserver(() => this.reset());
    this.observer.observe(container);
    document.getElementById('zoom-in').onclick = () => this.zoom(0.77);
    document.getElementById('zoom-out').onclick = () => this.zoom(1.3);
    document.getElementById('map-reset').onclick = () => {
      this.following = false;
      this.reset();
    };
    document.getElementById('map-follow').onclick = () => {
      this.following = !this.following;
      this.follow();
    };
  }
  layer(id) {
    return this.svg.querySelector('#' + id);
  }
  setScope(scope) {
    this.scope = scope;
    this.following = false;
    this.render();
    this.reset();
  }
  setLabel(label) {
    this.label = label;
    this.renderRoads();
  }
  setNetwork(network) {
    this.network = network;
    this.render();
  }
  setMoney(fn) {
    this.money = fn;
    this.renderRoads();
  }
  setRoute(route, selected, trips = []) {
    this.route = route;
    this.selected = selected;
    this.routes = trips;
    this.renderRoads();
    this.renderCities();
    this.renderVehicles();
  }
  setPositions(positions) {
    this.positions = positions;
    this.renderVehicles();
    if (this.following) this.follow();
  }
  visibleCity(city) {
    return this.scope === 'europe' || this.network.cities[city].country === 'UA';
  }
  point(city) {
    const c = this.network.cities[city];
    return project(c.lon, c.lat);
  }
  line(a, b) {
    const [x, y] = this.point(a),
      [xx, yy] = this.point(b);
    return `M${x},${y}L${xx},${yy}`;
  }
  renderCountries() {
    const path = (geometry) => {
      const rings = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
      return rings
        .map((poly) =>
          poly
            .map(
              (ring) =>
                ring
                  .map((coord, i) => {
                    const [x, y] = project(...coord);
                    return `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`;
                  })
                  .join('') + 'Z',
            )
            .join(''),
        )
        .join('');
    };
    const features = [...this.geography.features].sort(
      (a, b) =>
        (a.properties.name === 'Ukraine' ? 1 : 0) - (b.properties.name === 'Ukraine' ? 1 : 0),
    );
    this.layer('geo-layer').innerHTML =
      features
        .map(
          (f) =>
            `<path class="country ${f.properties.name === 'Ukraine' ? 'ukraine' : ''}" d="${path(f.geometry)}"/>`,
        )
        .join('') +
      '<rect x="350" y="-4500" width="2400" height="2500" fill="url(#map-grid)" pointer-events="none"/>';
    const names = [
      ['U K R A I N E', 32.1, 47.5, 'ukraine-label'],
      ['POLAND', 20.5, 51.2, ''],
      ['ROMANIA', 25, 45.6, ''],
      ['MOLDOVA', 28.5, 47.45, ''],
      ['SLOVAKIA', 19.2, 48.7, ''],
      ['HUNGARY', 19.4, 46.6, ''],
      ['BELARUS', 28, 53.2, ''],
      ['GERMANY', 11.4, 51.1, ''],
      ['CZECHIA', 15.3, 49.5, ''],
    ];
    this.layer('country-labels').innerHTML =
      names
        .map(([name, lon, lat, cls]) => {
          const [x, y] = project(lon, lat);
          return `<text class="country-label ${cls}" x="${x}" y="${y}">${name}</text>`;
        })
        .join('') +
      (() => {
        const [x, y] = project(32, 44.1);
        return `<text class="map-sea-label" x="${x}" y="${y}">B L A C K  S E A</text>`;
      })();
  }
  selectedEdges() {
    return new Map(
      (this.route?.events || []).filter((e) => e.km).map((e) => [key(e.from, e.to), e]),
    );
  }
  render() {
    this.renderRoads();
    this.renderCities();
    this.renderVehicles();
  }
  renderRoads() {
    const edges = this.network.edges.filter((e) => this.visibleCity(e.a) && this.visibleCity(e.b));
    const selected = this.selectedEdges();
    this.layer('road-layer').innerHTML = edges
      .map(
        (e, i) =>
          `<path class="road-base" d="${this.line(e.a, e.b)}"/><path class="road-hit" data-edge="${i}" tabindex="0" role="button" aria-label="${esc(e.a + ' to ' + e.b + ', ' + this.money(e.cost))}" d="${this.line(e.a, e.b)}"><title>${esc(e.a + ' → ' + e.b + ' · ' + e.km + ' km · ' + this.money(e.cost))}</title></path>`,
      )
      .join('');
    let routes = '';
    for (const trip of this.routes) {
      if (trip.vehicle_id === this.selected) continue;
      routes += (trip.route.events || [])
        .filter((e) => e.km && this.visibleCity(e.from) && this.visibleCity(e.to))
        .map((e) => `<path class="road-route agent-route" d="${this.line(e.from, e.to)}"/>`)
        .join('');
    }
    for (const e of (this.route?.events || []).filter(
      (e) => e.km && this.visibleCity(e.from) && this.visibleCity(e.to),
    ))
      routes += `<path class="road-route-halo" d="${this.line(e.from, e.to)}"/><path class="road-route ${e.type === 'empty' ? 'empty' : ''}" d="${this.line(e.from, e.to)}"/>`;
    this.layer('route-layer').innerHTML = routes;
    const occupied = [];
    const sorted = edges
      .map((e, i) => ({ ...e, index: i }))
      .sort((a, b) => Number(selected.has(key(b.a, b.b))) - Number(selected.has(key(a.a, a.b))));
    this.layer('cost-layer').innerHTML = sorted
      .map((e) => {
        const [x, y] = this.point(e.a),
          [xx, yy] = this.point(e.b);
        const mx = (x + xx) / 2,
          my = (y + yy) / 2;
        const active = selected.get(key(e.a, e.b));
        if (this.label === 'border' && !e.border_hours) return '';
        const minutes = Math.round(e.border_hours * 60);
        const text =
          this.label === 'cost'
            ? this.money(active?.cost ?? e.cost, true)
            : this.label === 'distance'
              ? `${e.km} km`
              : `${Math.floor(minutes / 60)}h ${minutes % 60 ? (minutes % 60) + 'm ' : ''}border`;
        const width = text.length * 6 + 13;
        if (
          !active &&
          occupied.some(
            ([ox, oy, ow]) => Math.abs(ox - mx) < (ow + width) / 2 + 4 && Math.abs(oy - my) < 21,
          )
        )
          return '';
        occupied.push([mx, my, width]);
        return `<g class="edge-label ${active ? 'selected' : ''}" data-edge="${e.index}" transform="translate(${mx},${my})"><rect x="${-width / 2}" y="-9" width="${width}" height="18" rx="4"/><text y="0">${esc(text)}</text></g>`;
      })
      .join('');
    this.svg.querySelectorAll('[data-edge]').forEach((el) => {
      const action = () =>
        this.callbacks.road(
          edges[Number(el.dataset.edge)],
          selected.get(key(edges[Number(el.dataset.edge)].a, edges[Number(el.dataset.edge)].b)),
        );
      el.onclick = (ev) => {
        ev.stopPropagation();
        action();
      };
      el.onkeydown = (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          action();
        }
      };
    });
  }
  renderCities() {
    const routeCities = new Set(
      (this.route?.events || []).filter((e) => e.km).flatMap((e) => [e.from, e.to]),
    );
    const offsets = {
      Kyiv: [8, -10],
      Vinnytsia: [8, 17],
      Zhytomyr: [-9, -12],
      Lviv: [-10, -12],
      Ternopil: [-9, 17],
      Khmelnytskyi: [7, -10],
      Rivne: [7, -10],
      Odesa: [8, 16],
      Chisinau: [-10, 17],
      Uman: [7, -10],
      Mykolaiv: [8, 15],
      Dnipro: [8, 17],
      Kharkiv: [8, -10],
      Poltava: [8, -10],
    };
    this.layer('city-layer').innerHTML = Object.entries(this.network.cities)
      .filter(([city]) => this.visibleCity(city))
      .map(([city]) => {
        const [x, y] = this.point(city);
        const [dx, dy] = offsets[city] || [8, -10];
        const cls = routeCities.has(city) ? 'route-city' : '';
        return `<g class="city-group" data-city="${esc(city)}" transform="translate(${x},${y})" role="button" tabindex="0" aria-label="Show orders for ${esc(city)}"><circle class="city-dot ${cls}" r="${city === 'Kyiv' ? 5 : 3.8}"/><text class="city-name ${cls}" x="${dx}" y="${dy}" text-anchor="${dx < 0 ? 'end' : 'start'}">${esc(city)}</text></g>`;
      })
      .join('');
    this.layer('city-layer')
      .querySelectorAll('[data-city]')
      .forEach((el) => {
        el.onclick = (ev) => {
          ev.stopPropagation();
          this.callbacks.city(el.dataset.city);
        };
        el.onkeydown = (ev) => {
          if (ev.key === 'Enter') this.callbacks.city(el.dataset.city);
        };
      });
  }
  renderVehicles() {
    const active = this.positions;
    const previous = new Map(
      [...this.layer('vehicle-layer').querySelectorAll('.vehicle-pin')].map((e) => [
        e.dataset.vehicle,
        e,
      ]),
    );
    const ids = new Set(active.map((p) => p.vehicle_id));
    for (const [id, el] of previous) if (!ids.has(id)) el.remove();
    for (const p of active) {
      const [x, y] = project(p.lon, p.lat);
      let el = previous.get(p.vehicle_id);
      if (!el) {
        el = document.createElementNS(NS, 'g');
        el.classList.add('vehicle-pin');
        el.dataset.vehicle = p.vehicle_id;
        el.setAttribute('role', 'button');
        el.setAttribute('tabindex', '0');
        el.innerHTML =
          '<title></title><circle class="vehicle-pulse" r="19"/><rect class="vehicle-body" x="-14" y="-14" width="28" height="28" rx="8"/><path d="M-7-5H2V3H-7ZM2-2H5L8 1V4H2M-5 5h.1M5 5h.1" fill="none" stroke="white" stroke-width="1.5"/><text class="vehicle-name-tag" x="19" y="4"></text>';
        el.onclick = () => this.callbacks.vehicle(p.vehicle_id);
        el.onkeydown = (ev) => {
          if (ev.key === 'Enter') this.callbacks.vehicle(p.vehicle_id);
        };
        this.layer('vehicle-layer').append(el);
      }
      el.setAttribute('transform', `translate(${x},${y})`);
      el.classList.toggle('selected', p.vehicle_id === this.selected);
      el.setAttribute('aria-label', `${p.vehicle_id}: ${p.phase}, next ${p.next_city}`);
      el.querySelector('text').textContent = p.vehicle_id;
      el.querySelector('title').textContent =
        `${p.vehicle_id} · ${p.phase} · next ${p.next_city} · ${Math.round(p.progress)}% complete`;
    }
  }
  applyView() {
    this.svg.setAttribute('viewBox', this.view.join(' '));
  }
  reset() {
    if (!this.svg) return;
    const bounds = this.scope === 'ukraine' ? [21.8, 43.6, 38, 52.7] : [10.8, 43.1, 37.8, 54.1];
    const [x, y] = project(bounds[0], bounds[3]),
      [xx, yy] = project(bounds[2], bounds[1]);
    const ratio = (this.container.clientWidth || 850) / (this.container.clientHeight || 430);
    let w = xx - x,
      h = yy - y;
    if (w / h < ratio) w = h * ratio;
    else h = w / ratio;
    this.view = [(x + xx) / 2 - w / 2, (y + yy) / 2 - h / 2, w, h];
    this.applyView();
  }
  zoom(factor, center) {
    if (!this.view) return;
    const [x, y, w, h] = this.view;
    if ((factor < 1 && w < 170) || (factor > 1 && w > 3500)) return;
    const [cx, cy] = center || [x + w / 2, y + h / 2];
    this.view = [cx + (x - cx) * factor, cy + (y - cy) * factor, w * factor, h * factor];
    this.following = false;
    this.applyView();
  }
  follow() {
    document.getElementById('map-follow').classList.toggle('orange', this.following);
    const p = this.positions.find((p) => p.vehicle_id === this.selected);
    if (!this.following || !p) return;
    const [x, y] = project(p.lon, p.lat);
    const w = Math.min(this.view[2], 600),
      h = (w * this.container.clientHeight) / this.container.clientWidth;
    this.view = [x - w / 2, y - h / 2, w, h];
    this.applyView();
  }
  bindPanZoom() {
    let drag = null;
    this.svg.addEventListener('pointerdown', (e) => {
      if (e.target.closest('[data-edge],[data-city],.vehicle-pin')) return;
      drag = { x: e.clientX, y: e.clientY, view: [...this.view] };
      this.svg.setPointerCapture(e.pointerId);
      this.following = false;
    });
    this.svg.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const scale = drag.view[2] / this.container.clientWidth;
      this.view = [
        drag.view[0] - (e.clientX - drag.x) * scale,
        drag.view[1] - (e.clientY - drag.y) * scale,
        drag.view[2],
        drag.view[3],
      ];
      this.applyView();
    });
    const finish = () => {
      drag = null;
    };
    this.svg.addEventListener('pointerup', finish);
    this.svg.addEventListener('pointercancel', finish);
    this.svg.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const rect = this.svg.getBoundingClientRect();
        const [x, y, w, h] = this.view;
        this.zoom(e.deltaY > 0 ? 1.12 : 0.89, [
          x + ((e.clientX - rect.left) / rect.width) * w,
          y + ((e.clientY - rect.top) / rect.height) * h,
        ]);
      },
      { passive: false },
    );
  }
}
