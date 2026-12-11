import { esc, lang } from './portal-ui.js';

const L = window.L;
const bounds = L.latLngBounds([49.17, 28.025], [49.389, 28.578]);
const styles = {
  green: { color: '#d8e6c6', fill: true, weight: 0 },
  water: { color: '#a7cddc', fill: true, weight: 0 },
  river: { color: '#a7cddc', weight: 2 },
  street: { color: '#d9d4c8', weight: 1.25 },
  rail: { color: '#acabb1', weight: 1.1, dashArray: '4 3' },
  road: { color: '#efc588', weight: 2.4 },
  main: { color: '#e7aa68', weight: 3 },
};
let snapshot;
function loadSnapshot() {
  if (!snapshot)
    snapshot = fetch('/static/assets/vinnytsia-map.json')
      .then((response) => {
        if (!response.ok) throw Error('Local map unavailable');
        return response.json();
      })
      .catch((error) => {
        snapshot = undefined;
        throw error;
      });
  return snapshot;
}

// Render underneath the raster tiles. A hotel Wi-Fi outage still leaves real streets and villages.
export function attachLocalMap(map) {
  const pane = map.createPane('local-map');
  pane.style.zIndex = '195';
  pane.style.pointerEvents = 'none';
  const labelPane = map.createPane('local-names');
  labelPane.style.zIndex = '196';
  labelPane.style.pointerEvents = 'none';
  const renderer = L.canvas({ pane: 'local-map', padding: 0.1 });
  const labels = L.layerGroup().addTo(map);
  let data,
    pending = false;
  async function update() {
    const visible = map.getZoom() >= 8 && bounds.intersects(map.getBounds());
    pane.style.display = labelPane.style.display = visible ? '' : 'none';
    if (!visible) return;
    if (!data) {
      if (pending) return;
      pending = true;
      try {
        data = await loadSnapshot();
        for (const [kind, style] of Object.entries(styles)) {
          const shapes = data.shapes[kind] || [];
          if (!shapes.length) continue;
          const options = {
            ...style,
            fillOpacity: 1,
            interactive: false,
            renderer,
            pane: 'local-map',
            smoothFactor: 0.7,
          };
          if (style.fill)
            L.polygon(
              shapes.map((ring) => [ring]),
              options,
            ).addTo(map);
          else L.polyline(shapes, options).addTo(map);
        }
      } catch {
        return;
      } finally {
        pending = false;
      }
    }
    labels.clearLayers();
    const occupied = [];
    for (const [rank, lat, lon, uk, en] of data.labels) {
      if (
        (rank >= 6 && map.getZoom() < 12) ||
        (rank >= 4 && map.getZoom() < 10) ||
        !map.getBounds().contains([lat, lon])
      )
        continue;
      const point = map.latLngToContainerPoint([lat, lon]);
      if (occupied.some((p) => Math.abs(p.x - point.x) < 105 && Math.abs(p.y - point.y) < 22))
        continue;
      occupied.push(point);
      const html = esc(lang === 'en' && en ? en : uk);
      L.marker([lat, lon], {
        pane: 'local-names',
        interactive: false,
        keyboard: false,
        icon: L.divIcon({
          className: rank >= 6 ? 'local-place street-name' : 'local-place',
          html,
          iconSize: [120, 16],
          iconAnchor: [60, 8],
        }),
      }).addTo(labels);
    }
  }
  map.on('moveend zoomend', update);
  if (map.getZoom() !== undefined) update();
}
