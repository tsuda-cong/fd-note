// 記録の削除: 選んだ種類の記録をまとめて削除する（元に戻せないので、確認を2回取る）

import { loadAll, getMeta, write, PERSON_STORES } from '../db.js';
import { formatDate, daysBetween, todayStr } from '../dates.js';
import { setTitle, esc, toast, confirmDialog } from '../ui.js';

const isMyTime = (r) => typeof r.id === 'string' && r.id.startsWith('mytime-');

const KINDS = [
  { key: 'people', label: '訪問先', note: 'その人の訪問の記録・次回の予定・レッスンの予定と記録・渡した出版物・教材・進み具合も一緒に消えます。過去の月のレッスン件数も減ります。' },
  { key: 'serviceTimes', label: '奉仕時間の記録', note: '月の報告・年度の集計の時間と、繰り越しも変わります。' },
  { key: 'otherTimes', label: '野外奉仕以外の時間の記録', note: '' },
];

// 削除する記録を、ストアごとの id の一覧にする
function targets(all, selected, onlyMyTime) {
  const pick = (list) => (onlyMyTime ? list.filter(isMyTime) : list);
  const out = {};
  if (selected.people) {
    const people = pick(all.people);
    const ids = new Set(people.map((p) => p.id));
    out.people = people.map((p) => p.id);
    for (const name of PERSON_STORES) out[name] = all[name].filter((r) => ids.has(r.personId)).map((r) => r.id);
  }
  if (selected.serviceTimes) out.serviceTimes = pick(all.serviceTimes).map((r) => r.id);
  if (selected.otherTimes) out.otherTimes = pick(all.otherTimes).map((r) => r.id);
  return out;
}

export async function render(el) {
  setTitle('記録の削除', '#/settings');
  const [all, lastBackup] = await Promise.all([loadAll(), getMeta('lastBackupAt')]);
  const hasMyTime = KINDS.some((k) => all[k.key].some(isMyTime));
  const backupDays = lastBackup ? daysBetween(lastBackup.slice(0, 10), todayStr()) : null;

  el.innerHTML = `
    <section class="card warn">
      <h2>削除の前に</h2>
      <p>削除した記録は<strong>元に戻せません</strong>。必ず先に、今のデータを書き出しておいてください。</p>
      <p class="small">最後のバックアップ：<strong>${lastBackup ? `${formatDate(lastBackup.slice(0, 10))}（${backupDays === 0 ? '今日' : `${backupDays}日前`}）` : 'まだありません'}</strong></p>
      <a class="btn btn-block" href="#/backup">バックアップを書き出す</a>
    </section>

    <form class="card er-form" autocomplete="off">
      <h2>削除する記録を選ぶ</h2>
      ${hasMyTime ? `
      <fieldset class="field"><legend>対象</legend>
        <div class="segmented">
          <label><input type="radio" name="scope" value="all" checked><span>すべての記録</span></label>
          <label><input type="radio" name="scope" value="mytime"><span>MyTime から取り込んだ記録だけ</span></label>
        </div>
      </fieldset>` : ''}
      ${KINDS.map((k) => `
        <label class="check"><input type="checkbox" name="${k.key}"><span>${k.label} <small class="count" data-count="${k.key}"></small></span></label>
        ${k.note ? `<p class="muted small er-note">${k.note}</p>` : ''}`).join('')}
      <p class="muted small">設定（区分・名前・住所の初期値など）と出版物のリストは消えません。</p>
    </form>

    <section class="card">
      <p class="er-summary"></p>
      <button type="button" class="btn btn-danger btn-block btn-big" data-action="erase" disabled>選んだ記録を削除する</button>
    </section>`;

  const form = el.querySelector('form');
  const button = el.querySelector('[data-action="erase"]');
  let plan = null;

  const update = () => {
    const fd = new FormData(form);
    const onlyMyTime = fd.get('scope') === 'mytime';
    const selected = Object.fromEntries(KINDS.map((k) => [k.key, fd.get(k.key) === 'on']));
    // 件数（チェックしていなくても、選んだときの件数を出す）
    const every = targets(all, { people: true, serviceTimes: true, otherTimes: true }, onlyMyTime);
    for (const k of KINDS) form.querySelector(`[data-count="${k.key}"]`).textContent = `（${every[k.key].length}件）`;

    plan = targets(all, selected, onlyMyTime);
    const lines = [];
    if (selected.people) {
      lines.push(`訪問先 ${plan.people.length}件（訪問の記録 ${plan.visits.length}件、レッスンの記録 ${plan.lessonRecords.length}件などを含む）`);
    }
    if (selected.serviceTimes) lines.push(`奉仕時間の記録 ${plan.serviceTimes.length}件`);
    if (selected.otherTimes) lines.push(`野外奉仕以外の時間の記録 ${plan.otherTimes.length}件`);
    const total = Object.values(plan).reduce((s, ids) => s + ids.length, 0);
    el.querySelector('.er-summary').innerHTML = lines.length
      ? `<strong>削除する記録：</strong>${esc(lines.join('、'))}${onlyMyTime ? '（MyTime から取り込んだものだけ）' : ''}`
      : '削除する記録を選んでください。';
    button.disabled = !total;
    plan.text = lines.join('\n');
  };
  form.addEventListener('change', update);
  update();

  button.addEventListener('click', async () => {
    const backupNote = backupDays === 0 ? '' : '今日はまだバックアップを書き出していません。\n';
    if (!(await confirmDialog('選んだ記録を削除しますか？', {
      ok: '削除する', danger: true, detail: `${plan.text}\n\n${backupNote}元に戻せません。`,
    }))) return;
    if (!(await confirmDialog('本当に削除しますか？', {
      ok: '削除する', danger: true, detail: 'これが最後の確認です。削除した記録は、バックアップのファイルから読み込む以外に戻す方法はありません。',
    }))) return;
    const { text, ...stores } = plan;
    const names = Object.keys(stores).filter((n) => stores[n].length);
    await write(names, (s) => {
      for (const n of names) for (const id of stores[n]) s(n).delete(id);
    });
    toast('削除しました');
    location.hash = '#/';
  });
}
