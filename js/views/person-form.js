// 新しい訪問の入力 ／ 訪問先の基本情報の編集

import { get, getAll, put, write, newRecord, getSettings, deletePerson } from '../db.js';
import { publicationsByUsage, pubPickerHtml, bindPubPicker, readPubPicker } from '../publications.js';
import { isDateStr, isTimeStr, nowStamp } from '../dates.js';
import { GENDERS, displayName } from '../model.js';
import { setTitle, esc, toast, confirmDialog, refresh, dateTimeFields } from '../ui.js';
import { loadMunicipalities, loadLastPlace, saveLastPlace, addressFieldsHtml, bindAddressFields, readAddressFields } from '../address.js';

// 一覧を読めなかったときは、都道府県・市区町村も手入力にする
const NO_LIST = { prefs: [], citiesOf: () => [] };

function genderRadios(selected) {
  return GENDERS.map((g) => `
    <label><input type="radio" name="gender" value="${g.value}" ${g.value === selected ? 'checked' : ''}><span>${g.label}</span></label>`).join('');
}

const text = (fd, name) => String(fd.get(name) || '').trim();

export async function render(el, { params: [id] }) {
  const editing = !!id;
  const p = editing ? await get('people', id) : null;
  if (editing && !p) {
    setTitle('訪問先', '#/visits');
    el.innerHTML = '<section class="card"><p>この訪問先は見つかりません。</p></section>';
    return;
  }
  setTitle(editing ? '訪問先を編集' : '新しい訪問', editing ? `#/person/${id}` : '#/visits');
  const [{ defaultPlace }, muni, pubs, given] = await Promise.all([
    getSettings(),
    loadMunicipalities().catch((e) => { toast(e.message); return NO_LIST; }),
    editing ? [] : getAll('publications'),
    editing ? [] : getAll('visitPublications'),
  ]);
  const pickable = publicationsByUsage(pubs, given);
  // 編集ではその人の住所。新しい訪問では、設定の「住所の初期値」、なければ最後に選んだ都道府県・市区町村
  const initial = editing
    ? { pref: p.pref || '', city: p.city || '', town: p.town || '', address: p.address || '' }
    : { ...(defaultPlace || loadLastPlace() || {}), town: '', address: '' };

  el.innerHTML = `
    <form class="card" data-form="person" autocomplete="off">
      ${editing ? '' : dateTimeFields({ dateLabel: '訪問日', timeLabel: '時刻' })}
      <label class="field"><span>名前</span>
        <input type="text" name="name" value="${esc(p?.name)}" placeholder="わかる範囲で（空欄でも可）"></label>
      <fieldset class="field"><legend>性別</legend>
        <div class="segmented">${genderRadios(p?.gender ?? '')}</div></fieldset>
      ${addressFieldsHtml(muni, initial)}
      <label class="field"><span>メモ</span>
        <textarea name="memo" rows="3" placeholder="話した内容、関心など">${esc(p?.memo)}</textarea></label>
      ${editing ? `
      <fieldset class="field"><legend>地図の位置 <small class="muted pos-state">${p.lat != null ? '指定済み' : 'まだ指定していません'}</small></legend>
        <div class="pos-row">
          <button type="button" class="btn" data-after="map">${p.lat != null ? '地図で位置を変更' : '地図で位置を指定'}</button>
          ${p.lat != null ? '<button type="button" class="btn btn-ghost-danger" data-after="clearpin">位置を削除</button>' : ''}
        </div>
        <p class="muted small pos-note">押すと、ここまでに入力した内容を保存してから進みます。</p>
      </fieldset>` : `
      ${pubPickerHtml(pickable)}
      <label class="check"><input type="checkbox" name="isStudent"><span>レッスン生</span></label>
      <fieldset class="sub">
        <legend>次回の予定（任意）</legend>
        ${dateTimeFields({ date: '', time: '', dateName: 'nextDate', timeName: 'nextTime', required: false })}
        <label class="field"><span>予定のメモ</span><input type="text" name="nextMemo"></label>
      </fieldset>`}
      <button class="btn btn-primary btn-block btn-big" name="after" value="">保存する</button>
      ${editing ? `
      <div class="danger-zone">
        <button type="button" class="btn btn-danger-outline btn-block" data-action="delete-person">この訪問先を削除</button>
        <p class="muted small">訪問の履歴・予定・渡した出版物・レッスンの記録と進み具合もすべて消えます。確認が出てから消えます。</p>
      </div>` : '<button class="btn btn-block" name="after" value="map">保存して、地図で位置を指定する</button>'}
    </form>`;

  const form = el.querySelector('form');
  bindAddressFields(form, muni);
  bindPubPicker(form, pickable);

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    save(e.submitter?.value || '');
  });

  // 編集画面: 「地図で位置を変更／指定」「位置を削除」は、入力中の内容を保存してから行う
  form.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-after]');
    if (b) {
      save(b.dataset.after);
      return;
    }
    if (!e.target.closest('[data-action="delete-person"]')) return;
    if (!(await confirmDialog(`「${displayName(p)}」を削除しますか？`, {
      ok: '削除する', danger: true, detail: '訪問の履歴、予定、渡した出版物、レッスンの記録と進み具合もすべて消え、過去の月のレッスン件数も減ります。元に戻せません。',
    }))) return;
    await deletePerson(id);
    toast('削除しました');
    location.replace('#/visits');
  });

  async function save(after) {
    const fd = new FormData(form);
    const fields = {
      name: text(fd, 'name'),
      gender: text(fd, 'gender'),
      ...readAddressFields(form),
      memo: text(fd, 'memo'),
    };
    if (fields.pref || fields.city) saveLastPlace(fields.pref, fields.city);

    if (editing) {
      if (after === 'clearpin' && !(await confirmDialog('地図の位置を削除しますか？', { ok: '削除する', danger: true }))) return undefined;
      const next = { ...p, ...fields, updatedAt: nowStamp() };
      if (after === 'clearpin') {
        next.lat = null;
        next.lng = null;
      }
      await put('people', next);
      if (after === 'map') {
        location.replace(`#/map?pick=${id}`);
      } else if (after === 'clearpin') {
        toast('地図の位置を削除しました');
        refresh();
      } else {
        toast('保存しました');
        location.replace(`#/person/${id}`);
      }
      return undefined;
    }

    const date = text(fd, 'date');
    if (!isDateStr(date)) return toast('訪問日を入れてください');
    const time = isTimeStr(text(fd, 'time')) ? text(fd, 'time') : '';
    const person = newRecord({ ...fields, isStudent: fd.get('isStudent') === 'on', lat: null, lng: null });
    person.updatedAt = person.createdAt;
    const visit = newRecord({ personId: person.id, date, time, memo: '' });
    const nd = text(fd, 'nextDate');
    const plan = isDateStr(nd)
      ? newRecord({ personId: person.id, date: nd, time: isTimeStr(text(fd, 'nextTime')) ? text(fd, 'nextTime') : '', memo: text(fd, 'nextMemo'), done: false })
      : null;
    const distributed = readPubPicker(form).map((d) => newRecord({ personId: person.id, visitId: visit.id, date, ...d }));
    await write(['people', 'visits', 'plans', 'visitPublications'], (s) => {
      s('people').put(person);
      s('visits').put(visit);
      if (plan) s('plans').put(plan);
      for (const d of distributed) s('visitPublications').put(d);
    });
    toast('保存しました');
    location.replace(after === 'map' ? `#/map?pick=${person.id}` : `#/person/${person.id}`);
    return undefined;
  }
}
