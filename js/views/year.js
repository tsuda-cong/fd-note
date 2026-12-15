// 年度の集計: 奉仕年度（9月〜翌年8月）の奉仕時間を月ごとに並べ、合計を出す

import { loadAll, getSettings } from '../db.js';
import { currentYm } from '../dates.js';
import { typeInfo } from '../model.js';
import { yearSummary, serviceYearOf, formatMinutes } from '../calc.js';
import { setTitle } from '../ui.js';

const monthLabel = (ym) => `${Number(ym.slice(5))}月`;

export async function render(el, { query }) {
  const nowYm = currentYm();
  const y = /^\d{4}$/.test(query.get('y') || '') ? Number(query.get('y')) : serviceYearOf(nowYm);
  setTitle('年度の集計', '#/record');
  const [all, settings] = await Promise.all([loadAll(), getSettings()]);
  const info = typeInfo(settings.userType);

  const nav = `
    <div class="month-nav">
      <a class="btn" href="#/year?y=${y - 1}" aria-label="前の年度">‹</a>
      <strong>${y}年9月〜${y + 1}年8月<small>${y + 1}奉仕年度</small></strong>
      <a class="btn" href="#/year?y=${y + 1}" aria-label="次の年度">›</a>
    </div>`;

  if (!info.hours) {
    el.innerHTML = `${nav}
      <section class="card">
        <p>${settings.userType ? '伝道者の区分では、時間の入力がないため、年度の時間の集計はありません。' : 'まだ区分が選ばれていません。開拓者の方は、設定で区分を選ぶと時間の集計が出ます。'}</p>
        <a class="btn btn-block" href="#/settings">区分を変える</a>
      </section>`;
    return;
  }

  const sum = yearSummary(y, all);
  // 経過した月（今月まで）。過ぎた年度は12か月、これからの年度は0か月
  const elapsed = sum.months.filter((m) => m.ym <= nowYm);
  const lastMonth = elapsed[elapsed.length - 1];
  const average = elapsed.length ? Math.round((sum.reportHours / elapsed.length) * 10) / 10 : 0;
  const inProgress = elapsed.length > 0 && elapsed.length < 12;

  el.innerHTML = `${nav}
    <section class="card report-card">
      <h2>報告した時間の合計${inProgress ? ' <small>（年度の途中）</small>' : ''}</h2>
      <div class="big-number">${sum.reportHours}<small>時間</small></div>
      <table class="calc">
        <tr><th>記録した時間の合計</th><td>${formatMinutes(sum.recordedMinutes)}</td></tr>
        <tr><th>年度はじめの繰り越し</th><td>${sum.carryIn}分</td></tr>
        ${lastMonth ? `<tr class="carry"><th>${inProgress ? 'いまの繰り越し' : '年度末の繰り越し'}</th><td>${lastMonth.carryOut}分</td></tr>` : ''}
        ${elapsed.length ? `<tr><th>月平均（${elapsed.length}か月）</th><td>${average}時間</td></tr>` : ''}
        ${info.other ? `<tr><th>野外奉仕以外の時間の合計</th><td>${sum.otherHours}時間</td></tr>` : ''}
      </table>
      <p class="muted small">「報告した時間」は、毎月の報告の時間（1時間に満たない分を翌月に繰り越したあとの時間）を足したものです。</p>
    </section>

    <section class="card">
      <h2>月ごとの時間</h2>
      <div class="list">
        ${sum.months.map((m) => {
          const future = m.ym > nowYm;
          return `
            <a class="list-item year-row ${future ? 'future' : ''}" href="#/report?ym=${m.ym}">
              <span class="year-month">${monthLabel(m.ym)}</span>
              <div class="li-main">
                <div class="li-title">${future ? '—' : `報告 ${m.reportHours}時間`}${m.ym === nowYm ? ' <small>（今月）</small>' : ''}</div>
                ${future ? '' : `<div class="li-sub">記録 ${formatMinutes(m.monthMinutes)}／翌月へ ${m.carryOut}分${info.other && m.otherHours ? `／野外奉仕以外 ${m.otherHours}時間` : ''}</div>`}
              </div>
            </a>`;
        }).join('')}
      </div>
      <p class="muted small">月を押すと、その月の報告が開きます。</p>
    </section>`;
}
