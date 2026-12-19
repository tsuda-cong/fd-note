// 訪問先の一覧（並び替え・絞り込み・検索）

import { loadAll, getSettings } from '../db.js';
import { formatDate, formatDateTime, relativeLabel, sortKey } from '../dates.js';
import { summarizePeople, displayName, fullAddress, placeLabel, STATUS } from '../model.js';
import { setTitle, esc, options } from '../ui.js';

// 並び替えと絞り込みの選択は、この端末に覚えておく（キーは fd-note: で始める）
const PREFS_KEY = 'fd-note:visits-list';

const SORTS = [
  ['recent', '最終訪問が新しい順'],
  ['oldest', '最終訪問が古い順'],
  ['next', '次回の予定が近い順'],
  ['address', '住所順'],
  ['name', '名前順'],
];
const FILTERS = [
  ['all', 'すべて'],
  ['student', 'レッスン生'],
  ['planned', '次回予定あり'],
  ['stale', 'しばらく訪問なし'],
];

// 検索欄の文字（アプリを開いている間だけ覚える。カルテから戻ったときやタブを切り替えたときに残す）
let lastSearch = '';

// town の値: '' すべて ／ 'c:市区町村' その市区町村のすべて ／ 't:市区町村\t町名' その町名 ／ 'n:' 町名なし
const DEFAULT_PREFS = { sort: 'recent', filter: 'all', town: '' };

function loadPrefs() {
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') || {};
  } catch { /* 読めなければ初期値 */ }
  // 1.9.0 までの「市区町村」の絞り込みは、「〇〇市のすべて」として引き継ぐ
  if (saved.town == null && saved.place) saved.town = `c:${saved.place}`;
  delete saved.place;
  return { ...DEFAULT_PREFS, ...saved };
}

const townOf = (p) => (p.town || '').trim();
const townKey = (p) => (townOf(p) ? `t:${placeLabel(p)}\t${townOf(p)}` : 'n:');

function townMatcher(value) {
  if (!value) return () => true;
  if (value === 'n:') return (p) => !townOf(p);
  if (value.startsWith('c:')) return (p) => placeLabel(p) === value.slice(2);
  return (p) => townKey(p) === value;
}

// 町名の選択肢: 訪問先にある町名を、市区町村ごとにまとめて五十音順に。件数を添える。
// 住所の初期値の市区町村を先に。市区町村が1つだけなら見出しを付けない。
function townOptions(people, home, selected) {
  const groups = new Map();
  let none = 0;
  // 市区町村の「すべて」の件数には、町名を入れていない訪問先も含める
  for (const p of people) {
    const t = townOf(p);
    const place = placeLabel(p);
    if (!t) none += 1;
    if (!t && !place) continue;
    if (!groups.has(place)) groups.set(place, { city: p.city || p.pref || '', towns: new Map(), n: 0 });
    const g = groups.get(place);
    g.n += 1;
    if (t) g.towns.set(t, (g.towns.get(t) || 0) + 1);
  }
  const places = [...groups.keys()].sort((a, b) => (b === home) - (a === home) || a.localeCompare(b, 'ja'));
  const opt = (value, label) => `<option value="${esc(value)}" ${value === selected ? 'selected' : ''}>${esc(label)}</option>`;
  const townsHtml = (place) => [...groups.get(place).towns]
    .sort(([a], [b]) => a.localeCompare(b, 'ja'))
    .map(([t, n]) => opt(`t:${place}\t${t}`, `${t}（${n}）`)).join('');
  const values = new Set(['']);
  for (const place of places) {
    values.add(`c:${place}`);
    for (const t of groups.get(place).towns.keys()) values.add(`t:${place}\t${t}`);
  }
  if (none) values.add('n:');
  const body = places.length > 1
    ? places.map((place) => {
      const g = groups.get(place);
      return `<optgroup label="${esc(place || '市区町村なし')}">
        ${opt(`c:${place}`, `${g.city || '市区町村なし'}のすべて（${g.n}）`)}${townsHtml(place)}</optgroup>`;
    }).join('')
    : places.map(townsHtml).join('');
  return {
    // 選べるもの（「すべて」以外）の数。1つ以下なら町名の欄は出さない
    count: (places.length > 1 ? places.length : 0)
      + places.reduce((n, place) => n + groups.get(place).towns.size, 0) + (none ? 1 : 0),
    values,
    html: `${opt('', 'すべて')}${body}${none ? opt('n:', `町名なし（${none}）`) : ''}`,
  };
}

function savePrefs(p) {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(p)); } catch { /* 保存できなくても動作には影響しない */ }
}

const lastKey = (p) => (p.lastVisit ? sortKey(p.lastVisit.date, p.lastVisit.time) : '');

const sorters = {
  recent: (a, b) => lastKey(b).localeCompare(lastKey(a)),
  oldest: (a, b) => lastKey(a).localeCompare(lastKey(b)),
  next: (a, b) => {
    const ka = a.nextPlan ? sortKey(a.nextPlan.date, a.nextPlan.time) : '~';
    const kb = b.nextPlan ? sortKey(b.nextPlan.date, b.nextPlan.time) : '~';
    return ka.localeCompare(kb);
  },
  name: (a, b) => displayName(a).localeCompare(displayName(b), 'ja'),
  // 市区町村ごとにまとめ、その中は町名・番地の順（番地の数字は数として比べる）。住所なしは最後。
  address: (a, b) => (!fullAddress(a) - !fullAddress(b))
    || placeLabel(a).localeCompare(placeLabel(b), 'ja')
    || `${a.town || ''}${a.address || ''}`.localeCompare(`${b.town || ''}${b.address || ''}`, 'ja', { numeric: true }),
};

const matchers = {
  all: () => true,
  student: (p) => p.isStudent,
  planned: (p) => !!p.nextPlan,
  stale: (p) => p.status === 'stale',
};

function rowHtml(p) {
  const last = p.lastVisit ? `最終 ${formatDate(p.lastVisit.date)}（${relativeLabel(p.lastVisit.date)}）` : '訪問の記録なし';
  return `
    <a class="list-item" href="#/person/${esc(p.id)}">
      <span class="dot" style="background:${STATUS[p.status].color}" title="${esc(STATUS[p.status].label)}"></span>
      <div class="li-main">
        <div class="li-title">${esc(displayName(p))}
          ${p.isStudent ? '<span class="badge student">レッスン生</span>' : ''}
          ${p.lat == null ? '<span class="badge">位置なし</span>' : ''}</div>
        ${fullAddress(p) ? `<div class="li-sub">${esc(fullAddress(p))}</div>` : ''}
        <div class="li-sub">${last}</div>
        ${p.nextPlan ? `<div class="li-sub next">次回 ${esc(formatDateTime(p.nextPlan.date, p.nextPlan.time))}</div>` : ''}
      </div>
    </a>`;
}

export async function render(el) {
  setTitle('訪問');
  const [all, settings] = await Promise.all([loadAll(), getSettings()]);
  const people = summarizePeople(all, settings);
  const home = settings.defaultPlace ? `${settings.defaultPlace.pref}${settings.defaultPlace.city}` : '';
  const prefs = loadPrefs();
  if (!sorters[prefs.sort]) prefs.sort = 'recent';
  if (!matchers[prefs.filter]) prefs.filter = 'all';
  let towns = townOptions(people, home, prefs.town);
  // 町名の欄を出さないとき（選ぶものがないとき）や、前の選択がもう無いときは「すべて」に戻す
  if (prefs.town && (towns.count <= 1 || !towns.values.has(prefs.town))) {
    prefs.town = '';
    towns = townOptions(people, home, '');
  }

  el.innerHTML = `
    <a class="btn btn-primary btn-block btn-big" href="#/visit/new">＋ 新しい訪問を記録</a>
    ${people.length ? `
    <div class="card list-tools">
      <input type="search" class="search" placeholder="名前・住所・メモで探す" aria-label="検索" autocomplete="off" value="${esc(lastSearch)}">
      <div class="sel-row">
        <label class="mini-sel ${prefs.filter !== 'all' ? 'on' : ''}"><span>表示</span>
          <select class="filter">${options(FILTERS, prefs.filter)}</select></label>
        ${towns.count > 1 ? `<label class="mini-sel ${prefs.town ? 'on' : ''}"><span>町名</span>
          <select class="town">${towns.html}</select></label>` : ''}
      </div>
    </div>
    <div class="count-row">
      <p class="muted small count"></p>
      <label class="sort-link"><select class="sort" aria-label="並び順">${options(SORTS, prefs.sort)}</select></label>
    </div>
    <div class="list card people-list"></div>` : `
    <section class="card">
      <p>まだ訪問先がありません。</p>
      <p class="muted">「新しい訪問を記録」から、最初の訪問を入れてください。</p>
    </section>`}`;

  if (!people.length) return;

  const listEl = el.querySelector('.people-list');
  const countEl = el.querySelector('.count');
  const searchEl = el.querySelector('.search');

  function draw() {
    const q = searchEl.value.trim();
    const rows = people
      .filter(matchers[prefs.filter])
      .filter(townMatcher(prefs.town))
      .filter((p) => !q || [p.name, fullAddress(p), p.memo].some((s) => (s || '').includes(q)))
      .sort(sorters[prefs.sort]);
    countEl.textContent = `${rows.length}件 ／ 全${people.length}件`;
    listEl.innerHTML = rows.length ? rows.map(rowHtml).join('') : '<p class="muted">当てはまる訪問先はありません</p>';
  }

  el.querySelector('.filter').addEventListener('change', (e) => {
    prefs.filter = e.target.value;
    e.target.closest('.mini-sel').classList.toggle('on', prefs.filter !== 'all');
    savePrefs(prefs);
    draw();
  });
  el.querySelector('.town')?.addEventListener('change', (e) => {
    prefs.town = e.target.value;
    e.target.closest('.mini-sel').classList.toggle('on', !!prefs.town);
    savePrefs(prefs);
    draw();
  });
  el.querySelector('.sort').addEventListener('change', (e) => {
    prefs.sort = e.target.value;
    savePrefs(prefs);
    draw();
  });
  searchEl.addEventListener('input', () => {
    lastSearch = searchEl.value;
    draw();
  });
  draw();
}
