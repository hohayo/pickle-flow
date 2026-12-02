/* ==================== 歷史賽事 ====================
 * 把每場賽事存在這支手機的瀏覽器（localStorage），之後可依地點與日期回顧。
 * 依賴 index.html 的全域：appState、computePlayerStats、escapeHtml、showToast、randomToken。
 */
(function () {
  'use strict';

  const HISTORY_KEY = 'pickle_history_v1';
  const LAST_VENUE_KEY = 'pickle_last_venue_v1';
  const NO_VENUE = '__none__';

  const ui = { view: 'list', id: null, venue: 'ALL', range: 'all', from: '', to: '', editing: false, confirmDel: false };

  // ---------- 儲存 ----------
  function loadHistory() {
    try {
      const arr = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
      return Array.isArray(arr) ? arr : [];
    } catch (e) {
      return [];
    }
  }

  function saveHistory(list) {
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(list));
      return true;
    } catch (e) {
      showToast('歷史紀錄空間不足，請先匯出備份並刪除舊紀錄', 'error');
      return false;
    }
  }

  // 每次存檔時同步目前賽事（有完成場次才會存），重新開賽也不會遺失
  window.archiveCurrentSession = function () {
    try {
      if (!appState || appState.view !== 'DASHBOARD' || appState.archiveOff) return;
      const matches = appState.matches || [];

      if (!appState.sessionId) {
        if (!matches.length) return;
        appState.sessionId = randomToken(6);
        appState.startedAt = appState.startedAt || appState.matchStartTime || Date.now();
      }

      const list = loadHistory();
      const i = list.findIndex(r => r.id === appState.sessionId);

      // 撤銷到沒有任何場次時，移除這筆紀錄
      if (!matches.length) {
        if (i >= 0) { list.splice(i, 1); saveHistory(list); }
        return;
      }

      const prev = i >= 0 ? list[i] : null;
      const keepMeta = !!(prev && prev.edited); // 事後手動改過的資料不被覆蓋
      const rec = {
        id: appState.sessionId,
        name: keepMeta ? prev.name : (appState.sessionName || ''),
        venue: keepMeta ? prev.venue : (appState.venue || ''),
        startedAt: keepMeta ? prev.startedAt : (appState.startedAt || Date.now()),
        endedAt: appState.endedAt || null,
        ended: !!appState.ended,
        target: appState.targetScore || 11,
        rule: appState.winRule === 'FIRST_TO' ? 'FIRST_TO' : 'WIN_BY_2',
        players: appState.players.map(p => ({ id: p.id, name: p.name, color: p.color })),
        matches,
        edited: keepMeta
      };

      if (prev && JSON.stringify(prev) === JSON.stringify(rec)) return;
      if (i >= 0) list[i] = rec; else list.push(rec);
      saveHistory(list);
    } catch (e) {
      console.warn('歷史賽事存檔失敗:', e);
    }
  };

  // ---------- 開賽設定欄位（名稱、地點） ----------
  function knownVenues() {
    const set = new Set();
    loadHistory().forEach(r => { if (r.venue) set.add(r.venue); });
    return [...set];
  }

  window.refreshSetupMeta = function () {
    const dl = document.getElementById('venue-list');
    if (dl) dl.innerHTML = knownVenues().map(v => `<option value="${escapeHtml(v)}"></option>`).join('');
    const input = document.getElementById('setup-venue');
    if (input && !input.value && !input.dataset.touched) {
      try { input.value = localStorage.getItem(LAST_VENUE_KEY) || ''; } catch (e) { /* ignore */ }
    }
  };

  window.readSetupMeta = function () {
    const venue = (document.getElementById('setup-venue').value || '').trim();
    const name = (document.getElementById('setup-session-name').value || '').trim();
    try { localStorage.setItem(LAST_VENUE_KEY, venue); } catch (e) { /* ignore */ }
    return { venue, name };
  };

  // ---------- 統計 ----------
  function statsOf(rec) {
    const players = rec.players.map(p => ({ id: p.id, name: p.name, color: p.color, active: true }));
    const map = computePlayerStats(players, rec.matches);
    return Object.values(map)
      .filter(s => s.games > 0)
      .sort((a, b) => b.wins - a.wins || b.winRate - a.winRate || b.diff - a.diff);
  }

  function championsOf(rows) {
    if (!rows.length) return [];
    const key = s => [s.wins, s.winRate, s.diff].join();
    const top = key(rows[0]);
    return rows.filter(s => key(s) === top);
  }

  function nameMap(rec) {
    const m = {};
    rec.players.forEach(p => { m[p.id] = p.name; });
    return m;
  }

  // ---------- 格式 ----------
  const WEEK = ['日', '一', '二', '三', '四', '五', '六'];
  function fmtDate(ms) {
    const d = new Date(ms);
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())}（${WEEK[d.getDay()]}）${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  function toLocalInput(ms) {
    const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60000);
    return d.toISOString().slice(0, 16);
  }
  function ruleText(rec) {
    return `${rec.target} 分制・${rec.rule === 'FIRST_TO' ? '先到先贏' : '領先 2 分'}`;
  }
  function dayStart(str) { return new Date(str + 'T00:00:00').getTime(); }
  function dayEnd(str) { return new Date(str + 'T23:59:59.999').getTime(); }

  // ---------- 篩選 ----------
  function applyFilters(list) {
    const now = new Date();
    let from = -Infinity, to = Infinity;
    if (ui.range === 'month') from = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    else if (ui.range === '3m') from = Date.now() - 90 * 86400000;
    else if (ui.range === 'year') from = new Date(now.getFullYear(), 0, 1).getTime();
    else if (ui.range === 'custom') {
      if (ui.from) from = dayStart(ui.from);
      if (ui.to) to = dayEnd(ui.to);
    }
    return list
      .filter(r => r.startedAt >= from && r.startedAt <= to)
      .filter(r => ui.venue === 'ALL' || (ui.venue === NO_VENUE ? !r.venue : r.venue === ui.venue))
      .sort((a, b) => b.startedAt - a.startedAt);
  }

  // ---------- 畫面 ----------
  function body() { return document.getElementById('history-body'); }
  function title() { return document.getElementById('history-title'); }

  function render() {
    const rec = ui.view === 'detail' ? loadHistory().find(r => r.id === ui.id) : null;
    if (ui.view === 'detail' && !rec) ui.view = 'list';
    document.getElementById('history-back').classList.toggle('hidden', ui.view !== 'detail');
    if (ui.view === 'detail') renderDetail(rec); else renderList();
    body().scrollTop = 0;
  }

  function renderList() {
    title().textContent = '📚 歷史賽事';
    const all = loadHistory();
    const list = applyFilters(all);

    const venues = knownVenues();
    const hasNoVenue = all.some(r => !r.venue);
    const venueOpts = ['<option value="ALL">全部地點</option>']
      .concat(venues.map(v => `<option value="${escapeHtml(v)}"${ui.venue === v ? ' selected' : ''}>${escapeHtml(v)}</option>`))
      .concat(hasNoVenue ? [`<option value="${NO_VENUE}"${ui.venue === NO_VENUE ? ' selected' : ''}>未填地點</option>`] : [])
      .join('').replace('<option value="ALL">', `<option value="ALL"${ui.venue === 'ALL' ? ' selected' : ''}>`);
    const rangeOpts = [['all', '全部時間'], ['month', '本月'], ['3m', '近 3 個月'], ['year', '今年'], ['custom', '自訂區間']]
      .map(([v, t]) => `<option value="${v}"${ui.range === v ? ' selected' : ''}>${t}</option>`).join('');

    const cards = list.map(r => {
      const rows = statsOf(r);
      const champs = championsOf(rows).map(s => s.name).join('、');
      const players = r.players.length;
      return `
        <button data-open="${escapeHtml(r.id)}" class="w-full text-left bg-white border border-slate-200 rounded-2xl p-4 shadow-sm active:bg-slate-50 hover:border-emerald-300 transition">
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-bold text-slate-500">${fmtDate(r.startedAt)}</span>
            ${r.ended ? '' : '<span class="text-[10px] font-black px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200">未正式結束</span>'}
          </div>
          <div class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
            <span class="text-base font-black text-slate-900">${escapeHtml(r.name || '匹克球輪轉賽')}</span>
            <span class="text-xs font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-600">📍 ${escapeHtml(r.venue || '未填地點')}</span>
          </div>
          <div class="mt-1.5 text-xs text-slate-500 font-semibold">共 ${r.matches.length} 場・${players} 位球友・${ruleText(r)}</div>
          <div class="mt-1 text-sm font-black text-emerald-700">${champs ? '🏆 冠軍：' + escapeHtml(champs) : ''}</div>
        </button>`;
    }).join('');

    body().innerHTML = `
      <div class="max-w-2xl mx-auto p-4 flex flex-col gap-3">
        <div class="grid grid-cols-2 gap-2">
          <select id="hf-venue" class="h-10 rounded-xl border border-slate-300 bg-white text-sm font-bold text-slate-700 px-2">${venueOpts}</select>
          <select id="hf-range" class="h-10 rounded-xl border border-slate-300 bg-white text-sm font-bold text-slate-700 px-2">${rangeOpts}</select>
        </div>
        <div id="hf-custom" class="${ui.range === 'custom' ? 'grid' : 'hidden'} grid-cols-2 gap-2">
          <input id="hf-from" type="date" value="${escapeHtml(ui.from)}" class="h-10 rounded-xl border border-slate-300 bg-white text-sm px-2" />
          <input id="hf-to" type="date" value="${escapeHtml(ui.to)}" class="h-10 rounded-xl border border-slate-300 bg-white text-sm px-2" />
        </div>
        <div class="flex items-center justify-between text-xs font-bold text-slate-500">
          <span>${all.length === 0 ? '' : `符合 ${list.length} 場（共 ${all.length} 場）`}</span>
          <span class="flex gap-1.5">
            <button id="hf-export" class="px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 text-slate-700">⬇ 備份</button>
            <button id="hf-import" class="px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 text-slate-700">⬆ 匯入</button>
          </span>
        </div>
        ${cards || `<div class="text-center text-slate-400 font-bold py-16 text-sm">${all.length === 0 ? '還沒有歷史賽事。<br><span class="text-xs font-semibold">完成至少一場比賽後會自動保存在這裡。</span>' : '沒有符合條件的賽事'}</div>`}
        <p class="text-[11px] text-slate-400 font-semibold text-center mt-2">資料只存在這支手機的瀏覽器，換手機或清除瀏覽器資料前請先「備份」。</p>
      </div>
      <input id="hf-file" type="file" accept="application/json,.json" class="hidden" />`;

    body().querySelectorAll('[data-open]').forEach(b => b.addEventListener('click', () => {
      ui.view = 'detail'; ui.id = b.dataset.open; ui.editing = false; ui.confirmDel = false; render();
    }));
    document.getElementById('hf-venue').addEventListener('change', e => { ui.venue = e.target.value; renderList(); });
    document.getElementById('hf-range').addEventListener('change', e => { ui.range = e.target.value; renderList(); });
    const f = document.getElementById('hf-from'), t = document.getElementById('hf-to');
    f.addEventListener('change', e => { ui.from = e.target.value; renderList(); });
    t.addEventListener('change', e => { ui.to = e.target.value; renderList(); });
    document.getElementById('hf-export').addEventListener('click', exportBackup);
    const file = document.getElementById('hf-file');
    document.getElementById('hf-import').addEventListener('click', () => file.click());
    file.addEventListener('change', () => { if (file.files[0]) importBackup(file.files[0]); });
  }

  function renderDetail(rec) {
    title().textContent = '賽事回顧';
    const rows = statsOf(rec);
    const champs = championsOf(rows).map(s => s.name);
    const names = nameMap(rec);
    const nm = id => escapeHtml(names[id] || '未知');

    const standings = rows.map((s, i) => `
      <tr class="border-t border-slate-100">
        <td class="py-2 pr-1 text-slate-400 text-xs w-5">${i + 1}</td>
        <td class="py-2 font-black text-slate-800"><span class="inline-block w-2.5 h-2.5 rounded-full mr-1.5 align-middle" style="background:${/^#[0-9a-fA-F]{3,8}$/.test(s.color) ? s.color : '#64748b'}"></span>${escapeHtml(s.name)}</td>
        <td class="py-2 text-right tabular-nums">${s.games}</td>
        <td class="py-2 text-right tabular-nums">${s.wins}</td>
        <td class="py-2 text-right tabular-nums">${s.losses}</td>
        <td class="py-2 text-right tabular-nums">${s.winRate}%</td>
        <td class="py-2 text-right tabular-nums ${s.diff > 0 ? 'text-emerald-600' : s.diff < 0 ? 'text-rose-600' : ''}">${s.diff > 0 ? '+' : ''}${s.diff}</td>
      </tr>`).join('');

    const matches = rec.matches.map(m => {
      const aWon = m.winner === 'A';
      return `
        <div class="grid items-center gap-2 py-2.5 border-t border-slate-100 text-[13px] font-bold" style="grid-template-columns:auto 1fr auto 1fr">
          <span class="text-[11px] text-slate-400">#${Number(m.matchNo) || ''}</span>
          <span class="${aWon ? 'text-emerald-700' : 'text-slate-600'}">${nm(m.teamA[0])} & ${nm(m.teamA[1])}</span>
          <span class="font-black tabular-nums whitespace-nowrap">${Number(m.scoreA)} : ${Number(m.scoreB)}</span>
          <span class="text-right ${aWon ? 'text-slate-600' : 'text-emerald-700'}">${nm(m.teamB[0])} & ${nm(m.teamB[1])}</span>
        </div>`;
    }).join('');

    const editForm = ui.editing ? `
      <div class="mt-3 grid gap-2">
        <input id="he-name" value="${escapeHtml(rec.name)}" placeholder="賽事名稱（選填）" maxlength="40" class="h-10 rounded-xl border border-slate-300 px-3 text-sm" />
        <input id="he-venue" value="${escapeHtml(rec.venue)}" placeholder="地點（選填）" maxlength="40" list="venue-list" class="h-10 rounded-xl border border-slate-300 px-3 text-sm" />
        <input id="he-date" type="datetime-local" value="${toLocalInput(rec.startedAt)}" class="h-10 rounded-xl border border-slate-300 px-3 text-sm" />
        <div class="grid grid-cols-2 gap-2">
          <button id="he-cancel" class="h-10 rounded-xl bg-slate-100 text-slate-700 text-xs font-bold">取消</button>
          <button id="he-save" class="h-10 rounded-xl bg-emerald-600 text-white text-xs font-black">儲存</button>
        </div>
      </div>` : '';

    body().innerHTML = `
      <div class="max-w-2xl mx-auto p-4 flex flex-col gap-3">
        <section class="bg-white border border-slate-200 rounded-2xl p-4">
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0">
              <div class="text-xs font-bold text-slate-500">${fmtDate(rec.startedAt)}</div>
              <div class="text-lg font-black text-slate-900 mt-0.5 break-words">${escapeHtml(rec.name || '匹克球輪轉賽')}</div>
              <div class="text-xs font-bold text-slate-500 mt-0.5">📍 ${escapeHtml(rec.venue || '未填地點')}・${ruleText(rec)}・共 ${rec.matches.length} 場</div>
            </div>
            ${ui.editing ? '' : '<button id="he-edit" class="px-2.5 py-1.5 rounded-lg bg-slate-100 text-slate-700 text-xs font-bold flex-shrink-0">✏️ 編輯</button>'}
          </div>
          ${editForm}
          ${champs.length ? `<div class="mt-3 rounded-xl bg-emerald-50 border border-emerald-200 px-3 py-2 text-sm font-black text-emerald-800">🏆 冠軍：${escapeHtml(champs.join('、'))}</div>` : ''}
          ${rec.ended ? '' : '<div class="mt-2 text-[11px] font-bold text-amber-700">這場賽事沒有按「結束賽事」，以下為最後保存的戰績。</div>'}
        </section>

        <section class="bg-white border border-slate-200 rounded-2xl p-4">
          <h3 class="text-sm font-black text-slate-900 mb-2">🏆 戰績排行榜</h3>
          <table class="w-full text-[13px]">
            <thead><tr class="text-[11px] text-slate-400 text-right"><th></th><th class="text-left font-bold">球友</th><th class="font-bold">場</th><th class="font-bold">勝</th><th class="font-bold">敗</th><th class="font-bold">勝率</th><th class="font-bold">淨勝分</th></tr></thead>
            <tbody>${standings}</tbody>
          </table>
        </section>

        <section class="bg-white border border-slate-200 rounded-2xl p-4">
          <h3 class="text-sm font-black text-slate-900 mb-1">📋 全部場次（新到舊）</h3>
          ${matches}
        </section>

        <div class="grid grid-cols-2 gap-2">
          <button id="hd-line" class="h-11 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs font-black">💬 複製 LINE 戰報</button>
          <button id="hd-csv" class="h-11 rounded-xl bg-slate-100 border border-slate-200 text-slate-700 text-xs font-bold">📥 匯出 CSV</button>
        </div>
        <button id="hd-del" class="h-11 rounded-xl ${ui.confirmDel ? 'bg-rose-600 text-white' : 'bg-white border border-rose-200 text-rose-600'} text-xs font-black">${ui.confirmDel ? '再按一次確認刪除（無法復原）' : '🗑 刪除這筆紀錄'}</button>
      </div>`;

    const $ = id => document.getElementById(id);
    if ($('he-edit')) $('he-edit').addEventListener('click', () => { ui.editing = true; renderDetail(rec); });
    if ($('he-cancel')) $('he-cancel').addEventListener('click', () => { ui.editing = false; renderDetail(rec); });
    if ($('he-save')) $('he-save').addEventListener('click', () => saveMeta(rec.id));
    $('hd-line').addEventListener('click', () => copyText(lineText(rec)));
    $('hd-csv').addEventListener('click', () => downloadCsv(rec));
    $('hd-del').addEventListener('click', () => {
      if (!ui.confirmDel) {
        ui.confirmDel = true; renderDetail(rec);
        setTimeout(() => { if (ui.confirmDel && ui.id === rec.id) { ui.confirmDel = false; if (ui.view === 'detail') renderDetail(rec); } }, 4000);
        return;
      }
      deleteRecord(rec.id);
    });
  }

  // ---------- 動作 ----------
  function saveMeta(id) {
    const list = loadHistory();
    const rec = list.find(r => r.id === id);
    if (!rec) return;
    rec.name = document.getElementById('he-name').value.trim();
    rec.venue = document.getElementById('he-venue').value.trim();
    const ms = new Date(document.getElementById('he-date').value).getTime();
    if (!isNaN(ms)) rec.startedAt = ms;
    rec.edited = true;
    if (saveHistory(list)) {
      ui.editing = false;
      showToast('已更新賽事資料', 'success');
      render();
    }
  }

  function deleteRecord(id) {
    const list = loadHistory().filter(r => r.id !== id);
    if (!saveHistory(list)) return;
    // 若刪的是正在進行的這場，停止之後的自動存檔，避免剛刪掉又被寫回
    if (appState && appState.sessionId === id) appState.archiveOff = true;
    ui.view = 'list'; ui.id = null; ui.confirmDel = false;
    showToast('已刪除這筆賽事紀錄', 'info');
    render();
  }

  async function copyText(text) {
    let ok = false;
    try { await navigator.clipboard.writeText(text); ok = true; } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.cssText = 'position:fixed;opacity:0;top:0;left:0';
      document.body.appendChild(ta); ta.select();
      try { ok = document.execCommand('copy'); } catch (e2) { /* ignore */ }
      ta.remove();
    }
    showToast(ok ? '已複製 LINE 戰報，可直接貼上群組！' : '複製失敗，請手動選取複製', ok ? 'success' : 'error');
  }

  function lineText(rec) {
    const rows = statsOf(rec);
    const names = nameMap(rec);
    const lines = [
      `🏓 ${rec.name || '匹克球雙排輪轉賽'} 戰報（共 ${rec.matches.length} 場）`,
      `📅 ${fmtDate(rec.startedAt)}`,
      `📍 ${rec.venue || '未填地點'}`,
      `——————————————`,
      `🏆 個人戰績排行榜：`
    ];
    rows.forEach((s, i) => {
      lines.push(`${i + 1}. ${s.name}｜${s.wins}勝${s.losses}敗 (${s.winRate}%)｜淨勝 ${s.diff > 0 ? '+' : ''}${s.diff}`);
    });
    if (rec.matches.length) {
      lines.push(`——————————————`, `📋 最近場次紀錄：`);
      rec.matches.slice(0, 5).forEach(m => {
        lines.push(`#${m.matchNo} ${names[m.teamA[0]]}+${names[m.teamA[1]]} ${m.scoreA}:${m.scoreB} ${names[m.teamB[0]]}+${names[m.teamB[1]]}`);
      });
    }
    return lines.join('\n');
  }

  function csvCell(v) { return '"' + String(v).replace(/"/g, '""') + '"'; }

  function download(filename, blob) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
  }

  function downloadCsv(rec) {
    const names = nameMap(rec);
    let csv = '﻿排名,球友姓名,出賽場次,勝場,敗場,勝率(%),總得分,總失分,淨勝分\n';
    statsOf(rec).forEach((s, i) => {
      csv += `${i + 1},${csvCell(s.name)},${s.games},${s.wins},${s.losses},${s.winRate},${s.pf},${s.pa},${s.diff}\n`;
    });
    csv += '\n場次,隊伍A,隊伍B,比分A,比分B,勝方\n';
    [...rec.matches].reverse().forEach(m => {
      csv += `${m.matchNo},${csvCell(names[m.teamA[0]] + '+' + names[m.teamA[1]])},${csvCell(names[m.teamB[0]] + '+' + names[m.teamB[1]])},${m.scoreA},${m.scoreB},${m.winner}\n`;
    });
    const d = new Date(rec.startedAt).toISOString().slice(0, 10);
    download(`匹克球戰績表_${d}${rec.venue ? '_' + rec.venue : ''}.csv`, new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
    showToast('已匯出 CSV 戰績表！', 'success');
  }

  function exportBackup() {
    const list = loadHistory();
    if (!list.length) { showToast('目前沒有可備份的賽事', 'warning'); return; }
    const d = new Date().toISOString().slice(0, 10);
    download(`pickle-flow-history-${d}.json`, new Blob([JSON.stringify({ version: 1, records: list }, null, 1)], { type: 'application/json' }));
    showToast(`已備份 ${list.length} 場賽事`, 'success');
  }

  function validRecord(r) {
    return r && typeof r.id === 'string' && r.id.length >= 4 && Array.isArray(r.players) && Array.isArray(r.matches)
      && typeof r.startedAt === 'number'
      && r.matches.every(m => m && Array.isArray(m.teamA) && Array.isArray(m.teamB) && m.teamA.length === 2 && m.teamB.length === 2);
  }

  async function importBackup(file) {
    try {
      const data = JSON.parse(await file.text());
      const incoming = (data && Array.isArray(data.records) ? data.records : []).filter(validRecord);
      if (!incoming.length) { showToast('檔案內容不是有效的備份', 'error'); return; }
      const list = loadHistory();
      let added = 0, updated = 0;
      incoming.forEach(r => {
        const i = list.findIndex(x => x.id === r.id);
        if (i < 0) { list.push(r); added++; }
        else if (r.matches.length > list[i].matches.length) { list[i] = r; updated++; }
      });
      if (saveHistory(list)) {
        showToast(`匯入完成：新增 ${added} 場、更新 ${updated} 場`, 'success');
        render();
      }
    } catch (e) {
      showToast('匯入失敗，請確認是備份檔', 'error');
    }
  }

  // ---------- 開關 ----------
  window.openHistory = function () {
    ui.view = 'list'; ui.editing = false; ui.confirmDel = false;
    document.getElementById('modal-history').classList.remove('hidden');
    document.body.classList.add('fs-lock-body');
    render();
  };
  window.closeHistory = function () {
    document.getElementById('modal-history').classList.add('hidden');
    document.body.classList.remove('fs-lock-body');
  };
  window.historyBack = function () { ui.view = 'list'; ui.editing = false; ui.confirmDel = false; render(); };

  document.addEventListener('keydown', e => {
    const m = document.getElementById('modal-history');
    if (e.key === 'Escape' && m && !m.classList.contains('hidden')) {
      if (ui.view === 'detail') window.historyBack(); else window.closeHistory();
    }
  });

  document.addEventListener('DOMContentLoaded', () => {
    const v = document.getElementById('setup-venue');
    if (v) v.addEventListener('input', () => { v.dataset.touched = '1'; });
    window.refreshSetupMeta();
  });
})();
