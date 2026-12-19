// 地図（Leaflet）の共通部品。地図の画面とカルテの地図で使う。
// 外部に出るのは地図タイル画像の取得だけ。住所や名前は送らない（ジオコーディングは使わない）。

import { formatDate, formatDateTime } from './dates.js';
import { displayName, STATUS } from './model.js';
import { esc } from './ui.js';

export const TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
export const ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>';

// Leaflet は地図を開いたときにだけ読み込む（ファイルはアプリに同梱）
let leafletPromise = null;
export function loadLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  leafletPromise ||= new Promise((resolve, reject) => {
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = './vendor/leaflet/leaflet.css';
    const cssLoaded = new Promise((r) => { css.onload = r; css.onerror = r; });
    document.head.append(css);
    const js = document.createElement('script');
    js.src = './vendor/leaflet/leaflet.js';
    js.onload = () => cssLoaded.then(() => resolve(window.L));
    js.onerror = () => {
      leafletPromise = null;
      reject(new Error('地図の部品を読み込めませんでした'));
    };
    document.head.append(js);
  });
  return leafletPromise;
}

export function popupHtml(p, { link = true } = {}) {
  return `
    <div class="popup">
      <strong>${esc(displayName(p))}</strong><br>
      <span style="color:${STATUS[p.status].color}">●</span> ${STATUS[p.status].label}<br>
      ${p.lastVisit ? `最終 ${esc(formatDate(p.lastVisit.date))}<br>` : ''}
      ${p.nextPlan ? `次回 ${esc(formatDateTime(p.nextPlan.date, p.nextPlan.time))}<br>` : ''}
      ${link ? `<a href="#/person/${esc(p.id)}">カルテを開く</a>` : ''}
    </div>`;
}

// 訪問先のピン（色で状態を表す）
export function personMarker(L, p, { radius = 11, opacity = 1 } = {}) {
  return L.circleMarker([p.lat, p.lng], {
    radius,
    color: '#ffffff',
    weight: 3,
    fillColor: STATUS[p.status].color,
    fillOpacity: opacity,
  });
}
