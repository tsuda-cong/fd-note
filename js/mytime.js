// MyTime のバックアップ（.mytimedb、Core Data 形式の SQLite）を、端末の中だけで fd-note のデータに変換する。
// ファイルも中身も外部に送らない。SQLite の読み込みには同梱の sql.js（vendor/sql.js）を使う。
//
// MyTime の表・列は、バックアップ1件をもとにした前提で読む。表や列がないファイルでも止まらないよう、
// 見つからないものは飛ばして、画面に出す。

import { toDateStr, toTimeStr, nowStamp } from './dates.js';
import { loadTowns } from './address.js';
import { DATA_STORES } from './db.js';

const SQL_JS = './vendor/sql.js/sql-wasm.js';
const APPLE_EPOCH = 978307200; // 2001-01-01 UTC の Unix 秒

const VISIT_TYPES = new Set(['Initial Visit', 'Return Visit', 'Transfered Return Visit']);
const LESSON_TYPES = new Set(['Study', 'Transfered Study']);
const ADJUST_MEMO = 'MyTimeでの調整分';

// 取り込まない表（件数だけ出す）
export const SKIPPED_TABLES = [
  ['ZTERRITORY', '区域'],
  ['ZTERRITORYSTREET', '区域の通り'],
  ['ZTERRITORYHOUSE', '区域の家'],
  ['ZPICTURE', '写真'],
  ['ZBULKPLACEMENT', 'まとめて配布'],
];

let sqlPromise = null;
function loadSqlJs() {
  sqlPromise ||= new Promise((resolve, reject) => {
    if (window.initSqlJs) {
      resolve(window.initSqlJs);
      return;
    }
    const s = document.createElement('script');
    s.src = SQL_JS;
    s.onload = () => resolve(window.initSqlJs);
    s.onerror = () => reject(new Error('読み込みの部品（sql.js）を開けませんでした'));
    document.head.append(s);
  }).then((init) => init({ locateFile: (f) => `./vendor/sql.js/${f}` }))
    .catch((e) => {
      sqlPromise = null;
      throw e;
    });
  return sqlPromise;
}

const pad2 = (n) => String(n).padStart(2, '0');

// 2001-01-01 UTC からの秒数 → 端末のローカル時刻（00:00 は時刻なし）
function fromApple(sec) {
  const d = new Date((Number(sec) + APPLE_EPOCH) * 1000);
  const hm = toTimeStr(d);
  const date = toDateStr(d);
  return { date, time: hm === '00:00' ? '' : hm, stamp: `${date}T${hm}:${pad2(d.getSeconds())}`, sec: Number(sec) };
}

function ymFromNumber(v) {
  const n = Number(v);
  return `${Math.floor(n / 100)}-${pad2(n % 100)}`;
}

// ---- SQLite の読み取り（表や列がなくても止まらない） ----

function query(db, sql) {
  const res = db.exec(sql);
  if (!res.length) return [];
  const { columns, values } = res[0];
  return values.map((row) => Object.fromEntries(columns.map((c, i) => [c, row[i]])));
}

function tableSet(db) {
  return new Set(query(db, "SELECT name FROM sqlite_master WHERE type = 'table'").map((r) => r.name));
}

function columnSet(db, table) {
  return new Set(query(db, `PRAGMA table_info("${table}")`).map((r) => r.name));
}

const pick = (cols, names) => names.find((n) => cols.has(n)) || null;
const val = (row, col) => (col ? row[col] : null);
const str = (v) => (v == null ? '' : String(v).trim());

// ファイルを読んで、変換の元になる形にする（ここでは選択に関係なく全部読む）
export async function readMyTime(buffer) {
  const SQL = await loadSqlJs();
  let db;
  try {
    db = new SQL.Database(new Uint8Array(buffer));
    query(db, 'SELECT 1');
  } catch {
    throw new Error('このファイルは読めませんでした。MyTime のバックアップ（.mytimedb）を選んでください。');
  }
  try {
    const tables = tableSet(db);
    if (!tables.has('ZCALL') && !tables.has('ZTIMEENTRY')) {
      throw new Error('MyTime のバックアップではないようです（訪問先や時間の表が見つかりません）。');
    }
    const missing = ['ZCALL', 'ZRETURNVISIT', 'ZPUBLICATION', 'ZTIMEENTRY', 'ZTIMETYPE', 'ZSTATISTICSADJUSTMENT']
      .filter((t) => !tables.has(t));

    // 訪問先
    const calls = [];
    let deletedCalls = 0;
    const callCols = tables.has('ZCALL') ? columnSet(db, 'ZCALL') : new Set();
    if (tables.has('ZCALL')) {
      for (const r of query(db, 'SELECT * FROM ZCALL')) {
        if (Number(val(r, pick(callCols, ['ZDELETEDCALL'])) || 0) !== 0) {
          deletedCalls++;
          continue;
        }
        const lat = Number(val(r, pick(callCols, ['ZLATTITUDE', 'ZLATITUDE'])) || 0);
        const lng = Number(val(r, pick(callCols, ['ZLONGITUDE'])) || 0);
        calls.push({
          pk: r.Z_PK,
          name: str(val(r, 'ZNAME')),
          pref: str(val(r, 'ZSTATE')),
          city: str(val(r, 'ZCITY')),
          street: str(val(r, 'ZSTREET')),
          house: str(val(r, 'ZHOUSENUMBER')),
          apt: str(val(r, 'ZAPARTMENTNUMBER')),
          lat: lat && lng ? lat : null,
          lng: lat && lng ? lng : null,
          extra: [],
        });
      }
    }
    const callByPk = new Map(calls.map((c) => [c.pk, c]));

    // 追加項目（項目名: 値）→ 訪問先のメモ（結合は ZTYPE = 種類の Z_PK の前提。実データでは未確認）
    if (tables.has('ZADDITIONALINFORMATION')) {
      const infoCols = columnSet(db, 'ZADDITIONALINFORMATION');
      const typeNames = new Map();
      if (tables.has('ZADDITIONALINFORMATIONTYPE')) {
        const tcols = columnSet(db, 'ZADDITIONALINFORMATIONTYPE');
        const nameCol = pick(tcols, ['ZNAME', 'ZTITLE']);
        for (const r of query(db, 'SELECT * FROM ZADDITIONALINFORMATIONTYPE')) typeNames.set(r.Z_PK, str(val(r, nameCol)));
      }
      for (const r of query(db, 'SELECT * FROM ZADDITIONALINFORMATION')) {
        const call = callByPk.get(val(r, pick(infoCols, ['ZCALL'])));
        if (!call) continue;
        let v = str(val(r, pick(infoCols, ['ZVALUE'])));
        if (!v && val(r, pick(infoCols, ['ZNUMBER'])) != null) v = String(val(r, 'ZNUMBER'));
        if (!v && val(r, pick(infoCols, ['ZDATE'])) != null) v = fromApple(val(r, 'ZDATE')).date;
        if (!v && val(r, pick(infoCols, ['ZBOOLEAN'])) != null) v = Number(val(r, 'ZBOOLEAN')) ? 'はい' : 'いいえ';
        if (!v) continue;
        const label = typeNames.get(val(r, pick(infoCols, ['ZTYPE']))) || '追加項目';
        call.extra.push(`${label}: ${v}`);
      }
    }

    // 配布した出版物（訪問の記録ごと）
    const pubsByVisit = new Map();
    if (tables.has('ZPUBLICATION')) {
      const pcols = columnSet(db, 'ZPUBLICATION');
      for (const r of query(db, 'SELECT * FROM ZPUBLICATION')) {
        const rv = val(r, pick(pcols, ['ZRETURNVISIT']));
        if (rv == null) continue;
        const name = str(val(r, pick(pcols, ['ZTITLE']))) || str(val(r, pick(pcols, ['ZNAME']))) || '（名前なし）';
        const count = Number(val(r, pick(pcols, ['ZCOUNT'])) || 1);
        if (!pubsByVisit.has(rv)) pubsByVisit.set(rv, []);
        pubsByVisit.get(rv).push({ name, count });
      }
    }

    // 訪問・レッスンの記録
    const records = [];
    let orphanRecords = 0;
    if (tables.has('ZRETURNVISIT')) {
      const rcols = columnSet(db, 'ZRETURNVISIT');
      const dateCol = pick(rcols, ['ZDATE', 'ZTIMESTAMP']);
      for (const r of query(db, 'SELECT * FROM ZRETURNVISIT')) {
        const call = callByPk.get(val(r, pick(rcols, ['ZCALL'])));
        const sec = val(r, dateCol);
        if (!call || sec == null) {
          orphanRecords++;
          continue;
        }
        records.push({
          pk: r.Z_PK,
          callPk: call.pk,
          at: fromApple(sec),
          notes: str(val(r, pick(rcols, ['ZNOTES']))),
          type: str(val(r, pick(rcols, ['ZTYPE']))),
          pubs: pubsByVisit.get(r.Z_PK) || [],
        });
      }
    }

    // 時間
    const typeName = new Map();
    if (tables.has('ZTIMETYPE')) {
      const tcols = columnSet(db, 'ZTIMETYPE');
      const nameCol = pick(tcols, ['ZNAME', 'ZTITLE', 'ZTYPE']);
      for (const r of query(db, 'SELECT * FROM ZTIMETYPE')) typeName.set(r.Z_PK, str(val(r, nameCol)));
    }
    const times = [];
    if (tables.has('ZTIMEENTRY')) {
      const ecols = columnSet(db, 'ZTIMEENTRY');
      const dateCol = pick(ecols, ['ZDATE', 'ZTIMESTAMP', 'ZSTARTDATE']);
      for (const r of query(db, 'SELECT * FROM ZTIMEENTRY')) {
        const sec = val(r, dateCol);
        if (sec == null) continue;
        const typePk = val(r, pick(ecols, ['ZTYPE']));
        times.push({
          pk: r.Z_PK,
          typePk,
          typeName: typeName.get(typePk) || null, // 種類が分からないものは取り込まない
          at: fromApple(sec),
          minutes: Number(val(r, pick(ecols, ['ZMINUTES'])) || 0),
          notes: str(val(r, pick(ecols, ['ZNOTES']))),
        });
      }
    }

    // 調整値（ZTIMESTAMP は日時ではなく YYYYMM、ZADJUSTMENT は分）
    const adjustments = [];
    if (tables.has('ZSTATISTICSADJUSTMENT')) {
      const acols = columnSet(db, 'ZSTATISTICSADJUSTMENT');
      for (const r of query(db, 'SELECT * FROM ZSTATISTICSADJUSTMENT')) {
        const ts = val(r, pick(acols, ['ZTIMESTAMP']));
        if (ts == null) continue;
        adjustments.push({
          pk: r.Z_PK,
          type: str(val(r, pick(acols, ['ZTYPE']))),
          ym: ymFromNumber(ts),
          minutes: Number(val(r, pick(acols, ['ZADJUSTMENT'])) || 0),
        });
      }
    }

    const skipped = SKIPPED_TABLES
      .filter(([t]) => tables.has(t))
      .map(([t, label]) => ({ label, count: Number(query(db, `SELECT COUNT(*) AS n FROM "${t}"`)[0].n) }))
      .filter((s) => s.count);

    return { calls, deletedCalls, records, orphanRecords, times, adjustments, skipped, missing };
  } finally {
    db.close();
  }
}

// ---- 選んだ内容で、fd-note のバックアップと同じ形の data を作る ----

const isLesson = (r) => LESSON_TYPES.has(r.type);

function pubsText(pubs) {
  return pubs.length ? `配布: ${pubs.map((p) => (p.count > 1 ? `${p.name} ×${p.count}` : p.name)).join('、')}` : '';
}

const normalize = (s) => s.normalize('NFKC').replace(/ヶ/g, 'ケ').replace(/ヵ/g, 'カ');

// 町名一覧と前方一致（長い町名を優先）。一致しなければ町名は空
function splitTown(street, towns) {
  if (!towns || !street) return { town: '', rest: street };
  const s = normalize(street);
  const hit = [...towns].sort((a, b) => b.length - a.length).find((t) => s.startsWith(normalize(t)));
  return hit ? { town: hit, rest: street.slice(hit.length) } : { town: '', rest: street };
}

// 訪問先ごとの「最後の記録の年」（絞り込みの選択肢に使う）
export function lastRecordYears(source) {
  const years = new Set();
  for (const c of source.calls) {
    const recs = source.records.filter((r) => r.callPk === c.pk);
    if (recs.length) years.add(Math.max(...recs.map((r) => Number(r.at.date.slice(0, 4)))));
  }
  return [...years].sort((a, b) => b - a);
}

/**
 * opts: { people, visits, lessons, pubs, sinceYear (null = すべて), times, others }
 * 返り値: { data, counts, notes }
 */
export async function buildImport(source, opts) {
  const data = { settings: null };
  for (const name of DATA_STORES) data[name] = [];
  const notes = [];
  const counts = { people: 0, visits: 0, lessons: 0, pubs: 0, serviceTimes: 0, otherTimes: 0 };
  const now = nowStamp();

  if (source.deletedCalls) notes.push(`削除済みの訪問先 ${source.deletedCalls}件は取り込みません。`);
  const unknownTimes = source.times.filter((t) => !t.typeName).length;
  if (unknownTimes && (opts.times || opts.others)) notes.push(`種類が分からない時間 ${unknownTimes}件は取り込みません。`);
  if (source.orphanRecords) notes.push(`削除済みの訪問先などに付いた記録 ${source.orphanRecords}件は取り込みません。`);

  // 訪問先と、その記録
  if (opts.people) {
    let unknownTypes = 0;
    for (const c of source.calls) {
      const recs = source.records.filter((r) => r.callPk === c.pk).sort((a, b) => a.at.sec - b.at.sec);
      const last = recs[recs.length - 1];
      if (opts.sinceYear && (!last || Number(last.at.date.slice(0, 4)) < opts.sinceYear)) continue;
      // createdAt / updatedAt は、選んだ種類に関係なく元の全記録から決める
      const firstVisit = recs.find((r) => !isLesson(r));
      const { town, rest } = splitTown(c.street, await loadTowns(c.pref, c.city));
      const id = `mytime-call-${c.pk}`;
      data.people.push({
        id,
        name: c.name,
        gender: '',
        pref: c.pref,
        city: c.city,
        town,
        address: `${rest}${c.house}${c.apt ? ` ${c.apt}` : ''}`,
        memo: c.extra.join('\n'),
        lat: c.lat,
        lng: c.lng,
        isStudent: false,
        createdAt: (firstVisit || last)?.at.stamp || now,
        updatedAt: last?.at.stamp || now,
      });
      counts.people++;

      for (const r of recs) {
        const lesson = isLesson(r);
        if (lesson ? !opts.lessons : !opts.visits) continue;
        const known = lesson || VISIT_TYPES.has(r.type);
        if (!known) unknownTypes++;
        const pub = opts.pubs ? pubsText(r.pubs) : '';
        if (pub) counts.pubs += r.pubs.length;
        const memo = [known ? '' : `（MyTime の種類：${r.type || '不明'}）`, r.notes, pub].filter(Boolean).join('\n');
        const rec = { id: `mytime-rv-${r.pk}`, personId: id, date: r.at.date, time: r.at.time, memo, createdAt: r.at.stamp };
        if (lesson) {
          data.lessonRecords.push({ ...rec, publicationId: null, item: null, point: null });
          counts.lessons++;
        } else {
          data.visits.push(rec);
          counts.visits++;
        }
      }
    }
    if (unknownTypes) notes.push(`種類が分からない記録 ${unknownTypes}件は、訪問の記録として取り込み、メモに種類名を残します。`);
  }

  // 奉仕時間（Hours）と調整値
  if (opts.times) {
    const hours = source.times.filter((t) => t.typeName === 'Hours');
    const nonPositive = hours.filter((t) => t.minutes <= 0).length;
    if (nonPositive) notes.push(`0分以下の奉仕時間 ${nonPositive}件は取り込みません。`);
    const list = hours.filter((t) => t.minutes > 0).map((t) => ({
      id: `mytime-time-${t.pk}`, date: t.at.date, minutes: t.minutes, memo: t.notes, createdAt: t.at.stamp, sec: t.at.sec,
    }));
    for (const a of source.adjustments.filter((x) => x.type === 'Hours' && x.minutes)) {
      const inMonth = list.filter((t) => t.date.slice(0, 7) === a.ym && !t.id.startsWith('mytime-adj-'))
        .sort((x, y) => y.sec - x.sec);
      if (a.minutes > 0) {
        const date = inMonth[0]?.date || `${a.ym}-01`;
        list.push({ id: `mytime-adj-${a.pk}`, date, minutes: a.minutes, memo: ADJUST_MEMO, createdAt: `${date}T00:00:00`, sec: -1 });
      } else {
        // マイナス: その月の新しい記録から順に差し引く
        let left = -a.minutes;
        for (const t of inMonth) {
          const take = Math.min(left, t.minutes);
          t.minutes -= take;
          left -= take;
          if (!left) break;
        }
        if (left) notes.push(`${Number(a.ym.slice(0, 4))}年${Number(a.ym.slice(5))}月の調整（マイナス）のうち ${left}分は、差し引く記録がなく取り込めません。`);
      }
    }
    data.serviceTimes = list.filter((t) => t.minutes > 0).map(({ sec, ...t }) => t);
    counts.serviceTimes = data.serviceTimes.length;
    const otherAdj = source.adjustments.filter((x) => x.type !== 'Hours').length;
    if (otherAdj) notes.push(`時間以外の調整値 ${otherAdj}件は取り込みません。`);
  }

  // 野外奉仕以外の時間（Hours 以外）: 月ごと・種類ごとに合計して1時間単位にする
  if (opts.others) {
    const groups = new Map();
    for (const t of source.times.filter((x) => x.typeName && x.typeName !== 'Hours' && x.minutes > 0)) {
      const key = `${t.at.date.slice(0, 7)}|${t.typePk}`;
      if (!groups.has(key)) groups.set(key, { ym: t.at.date.slice(0, 7), typePk: t.typePk, title: t.typeName, minutes: 0, last: t.at });
      const g = groups.get(key);
      g.minutes += t.minutes;
      if (t.at.sec > g.last.sec) g.last = t.at;
    }
    for (const g of [...groups.values()].sort((a, b) => a.ym.localeCompare(b.ym))) {
      const h = Math.floor(g.minutes / 60);
      const rem = g.minutes % 60;
      const when = `${Number(g.ym.slice(0, 4))}年${Number(g.ym.slice(5))}月`;
      if (rem) notes.push(`野外奉仕以外の時間「${g.title}」${when}の端数 ${rem}分は、1時間単位のため取り込めません。`);
      if (!h) continue;
      data.otherTimes.push({ id: `mytime-other-${g.ym}-${g.typePk}`, date: g.last.date, title: g.title, hours: h, createdAt: g.last.stamp });
    }
    counts.otherTimes = data.otherTimes.length;
  }

  for (const s of source.skipped) notes.push(`${s.label} ${s.count}件は取り込みません。`);
  if (source.missing.length) notes.push(`ファイルに見つからなかった表：${source.missing.join('、')}（その分は取り込みません）。`);
  return { data, counts, notes };
}

// 前に MyTime から取り込んだ記録があるか（再取り込みの警告に使う）
export function hasMyTimeRecords(all) {
  return DATA_STORES.some((name) => (all[name] || []).some((r) => typeof r.id === 'string' && r.id.startsWith('mytime-')));
}
