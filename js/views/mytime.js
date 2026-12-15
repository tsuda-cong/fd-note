// MyTime から取り込む: ファイル選択 → 読み込む内容の選択と件数の確認 → 取り込み

import { loadAll, migrateData, SCHEMA_VERSION } from '../db.js';
import { currentYm, formatYm } from '../dates.js';
import { monthSummary } from '../calc.js';
import { restoreBackup } from '../backup.js';
import { readMyTime, buildImport, lastRecordYears, hasMyTimeRecords } from '../mytime.js';
import { setTitle, esc, toast, choose } from '../ui.js';

function checkbox(name, label, checked = true) {
  return `<label class="check"><input type="checkbox" name="${name}" ${checked ? 'checked' : ''}><span>${label} <small class="count" data-count="${name}"></small></span></label>`;
}

export async function render(el) {
  setTitle('MyTime から取り込む', '#/backup');
  el.innerHTML = `
    <section class="card">
      <h2>MyTime のバックアップを取り込む</h2>
      <p class="muted small">MyTime で書き出したバックアップ（.mytimedb）を選ぶと、この端末の中で変換して取り込みます。ファイルも中身も、どこにも送りません。</p>
      <p class="note small">取り込む前に、念のため今のデータを書き出しておいてください（<a href="#/backup">バックアップ</a>）。</p>
      <label class="btn btn-primary btn-block btn-big file-btn">
        ファイルを選ぶ
        <input type="file" hidden>
      </label>
      <p class="pw-status small mt-status" role="status"></p>
    </section>
    <div class="mt-step"></div>`;

  const status = el.querySelector('.mt-status');
  const step = el.querySelector('.mt-step');

  el.querySelector('input[type="file"]').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    status.textContent = '読み込んでいます…';
    step.innerHTML = '';
    let source;
    try {
      source = await readMyTime(await f.arrayBuffer());
    } catch (err) {
      status.textContent = '';
      await choose(err.message, [{ label: '閉じる', value: null }]);
      return;
    }
    status.textContent = `「${f.name}」を読み込みました。取り込む内容を選んでください。`;
    await showChoices(source);
  });

  async function showChoices(source) {
    const years = lastRecordYears(source);
    const before = await loadAll();
    const reimport = hasMyTimeRecords(before);

    step.innerHTML = `
      <form class="card mt-form" autocomplete="off">
        <h2>読み込む内容</h2>
        ${checkbox('people', '訪問先')}
        <div class="mt-sub">
          <label class="field inline"><span>最後の記録が</span>
            <select name="sinceYear">
              <option value="">すべて</option>
              ${years.map((y) => `<option value="${y}">${y}年以降</option>`).join('')}
            </select></label>
          ${checkbox('visits', '訪問の記録')}
          ${checkbox('lessons', 'レッスンの記録')}
          ${checkbox('pubs', '配布した出版物（訪問・レッスンのメモに書きます）')}
        </div>
        ${checkbox('times', '奉仕時間（調整値を含む）')}
        ${checkbox('others', '野外奉仕以外の時間')}
      </form>

      <section class="card mt-notes-card">
        <h2>取り込めないもの・注意</h2>
        <ul class="mt-notes small"></ul>
        <p class="small mt-carry"></p>
      </section>

      <section class="card">
        ${reimport ? '<p class="note small">前に MyTime から取り込んだ記録があります。同じ記録は上書きされ、取り込んだあと fd-note で直した内容（レッスン生の印、地図の位置、メモなど）は MyTime の内容に戻ります。</p>' : ''}
        <p class="mt-summary"></p>
        <button type="button" class="btn btn-primary btn-block btn-big" data-action="import">取り込む</button>
      </section>`;

    const form = step.querySelector('form');
    let current = null;

    const options = () => {
      const fd = new FormData(form);
      const people = fd.get('people') === 'on';
      return {
        people,
        visits: people && fd.get('visits') === 'on',
        lessons: people && fd.get('lessons') === 'on',
        pubs: people && fd.get('pubs') === 'on',
        sinceYear: Number(fd.get('sinceYear')) || null,
        times: fd.get('times') === 'on',
        others: fd.get('others') === 'on',
      };
    };

    const update = async () => {
      const opts = options();
      // 「訪問先」を外したら、その下の3つは選べないようにする
      for (const name of ['visits', 'lessons', 'pubs', 'sinceYear']) form.elements[name].disabled = !opts.people;
      // 件数（チェックを外していても、選んだときの件数を出す）
      const all = await buildImport(source, { ...opts, visits: true, lessons: true, pubs: true, times: true, others: true, people: true });
      const label = { people: all.counts.people, visits: all.counts.visits, lessons: all.counts.lessons, pubs: all.counts.pubs, times: all.counts.serviceTimes, others: all.counts.otherTimes };
      for (const [k, n] of Object.entries(label)) form.querySelector(`[data-count="${k}"]`).textContent = `（${n}件）`;

      current = await buildImport(source, opts);
      const c = current.counts;
      const parts = [
        opts.people && `訪問先 ${c.people}件`,
        opts.visits && `訪問の記録 ${c.visits}件`,
        opts.lessons && `レッスンの記録 ${c.lessons}件`,
        opts.pubs && c.pubs && `配布した出版物 ${c.pubs}件（メモ）`,
        opts.times && `奉仕時間 ${c.serviceTimes}件`,
        opts.others && `野外奉仕以外の時間 ${c.otherTimes}件`,
      ].filter(Boolean);
      step.querySelector('.mt-summary').innerHTML = parts.length
        ? `<strong>取り込む内容：</strong>${esc(parts.join('、'))}`
        : '取り込む内容が選ばれていません。';
      step.querySelector('[data-action="import"]').disabled = !parts.length;

      step.querySelector('.mt-notes').innerHTML = current.notes.length
        ? current.notes.map((n) => `<li>${esc(n)}</li>`).join('')
        : '<li>ありません。</li>';

      // 過去の端数は今月の繰り越しに影響するので、取り込んだあとの繰り越しも出す
      const ym = currentYm();
      const merged = { ...before, serviceTimes: [...new Map([...before.serviceTimes, ...current.data.serviceTimes].map((r) => [r.id, r])).values()] };
      const now = monthSummary(ym, before).carryIn;
      const after = monthSummary(ym, merged).carryIn;
      step.querySelector('.mt-carry').textContent = opts.times
        ? `${formatYm(ym)}の「前月からの繰り越し」は、いま ${now}分です。取り込むと ${after}分になります。`
        : '';
    };

    form.addEventListener('change', update);
    await update();

    step.querySelector('[data-action="import"]').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        await restoreBackup(migrateData(current.data, SCHEMA_VERSION), 'merge');
      } catch (err) {
        btn.disabled = false;
        await choose(`取り込めませんでした：${err.message}`, [{ label: '閉じる', value: null }]);
        return;
      }
      const c = current.counts;
      step.innerHTML = `
        <section class="card">
          <h2>取り込みました</h2>
          <p>訪問先 ${c.people}件、訪問の記録 ${c.visits}件、レッスンの記録 ${c.lessons}件、奉仕時間 ${c.serviceTimes}件、野外奉仕以外の時間 ${c.otherTimes}件を取り込みました。</p>
          <p class="muted small">レッスン生の印や教材、地図の位置は取り込まれないので、必要に応じてカルテで設定してください。</p>
          <a class="btn btn-primary btn-block" href="#/visits">訪問の一覧を見る</a>
          <a class="btn btn-block" href="#/record">奉仕の記録を見る</a>
        </section>`;
      status.textContent = '';
      toast('取り込みました');
    });
  }
}
