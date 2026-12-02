/* ==================== 歷史賽事 ====================
 * 把每場賽事存在這支手機的瀏覽器（localStorage），之後可依地點與日期回顧。
 * 依賴 index.html 的全域：appState、computePlayerStats、escapeHtml、showToast、randomToken。
 */
(function () {
  'use strict';

  const HISTORY_KEY = 'pickle_history_v1';
  const LAST_VENUE_KEY = 'pickle_last_venue_v1';
  const NO_VENUE = '__none__';

  const ui = { view: 'list', id: null, venue: 'ALL', range: 'all', from: '', to: '', editing: false, confirmDel: false, syncMode: 'info', prefill: '', confirmOff: false };

  // ---------- 儲存 ----------
  // 本機保存「全部」紀錄，包含已刪除的墓碑（deleted:true），這樣刪除也能同步到其他裝置
  function rawHistory() {
    try {
      const arr = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
      return Array.isArray(arr) ? arr : [];
    } catch (e) {
      return [];
    }
  }

  function loadHistory() {
    return rawHistory().filter(r => !r.deleted);
  }

  function writeRaw(list) {
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(list));
      return true;
    } catch (e) {
      showToast('歷史紀錄空間不足，請先匯出備份並刪除舊紀錄', 'error');
      return false;
    }
  }

  // 鍵順序固定的 JSON，避免雲端 jsonb 重排鍵順序造成「看起來有變動」
  function stable(v) {
    if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
    if (v && typeof v === 'object') {
      return '{' + Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}';
    }
    return JSON.stringify(v);
  }

  function stamp(rec) { rec.updatedAt = Date.now(); return rec; }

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

      const list = rawHistory();
      const i = list.findIndex(r => r.id === appState.sessionId);
      const prev = i >= 0 ? list[i] : null;

      // 撤銷到沒有任何場次時，留下墓碑（讓其他裝置也移除這筆）
      if (!matches.length) {
        if (prev && !prev.deleted) {
          list[i] = stamp({ id: prev.id, deleted: true, startedAt: prev.startedAt });
          if (writeRaw(list)) scheduleSync();
        }
        return;
      }

      const keepMeta = !!(prev && !prev.deleted && prev.edited); // 事後手動改過的資料不被覆蓋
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

      // 內容沒變就不重寫、不同步（比較時忽略 updatedAt）
      if (prev && !prev.deleted) {
        const { updatedAt, ...prevBody } = prev;
        if (stable(prevBody) === stable(rec)) return;
      }
      stamp(rec);
      if (i >= 0) list[i] = rec; else list.push(rec);
      if (writeRaw(list)) scheduleSync();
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
    document.getElementById('history-back').classList.toggle('hidden', ui.view === 'list');
    if (ui.view === 'detail') renderDetail(rec);
    else if (ui.view === 'sync') renderSyncPanel();
    else renderList();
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
        <div id="hs-bar"></div>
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
    paintSyncBar();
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
    const list = rawHistory();
    const rec = list.find(r => r.id === id && !r.deleted);
    if (!rec) return;
    rec.name = document.getElementById('he-name').value.trim();
    rec.venue = document.getElementById('he-venue').value.trim();
    const ms = new Date(document.getElementById('he-date').value).getTime();
    if (!isNaN(ms)) rec.startedAt = ms;
    rec.edited = true;
    stamp(rec);
    if (writeRaw(list)) {
      ui.editing = false;
      showToast('已更新賽事資料', 'success');
      scheduleSync();
      render();
    }
  }

  function deleteRecord(id) {
    const list = rawHistory();
    const i = list.findIndex(r => r.id === id);
    if (i >= 0) list[i] = stamp({ id, deleted: true, startedAt: list[i].startedAt });
    if (!writeRaw(list)) return;
    // 若刪的是正在進行的這場，停止之後的自動存檔，避免剛刪掉又被寫回
    if (appState && appState.sessionId === id) appState.archiveOff = true;
    ui.view = 'list'; ui.id = null; ui.confirmDel = false;
    showToast('已刪除這筆賽事紀錄', 'info');
    scheduleSync();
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
      const list = rawHistory();
      let added = 0, updated = 0;
      incoming.forEach(r => {
        const i = list.findIndex(x => x.id === r.id);
        delete r.deleted;
        if (i < 0) { list.push(stamp(r)); added++; }
        else if (list[i].deleted || r.matches.length > list[i].matches.length) { list[i] = stamp(r); updated++; }
      });
      if (writeRaw(list)) {
        showToast(`匯入完成：新增 ${added} 場、更新 ${updated} 場`, 'success');
        scheduleSync();
        render();
      }
    } catch (e) {
      showToast('匯入失敗，請確認是備份檔', 'error');
    }
  }


  // ==================== 跨裝置同步（同步碼） ====================
  // 同步碼只存在各裝置本機；送到雲端的是它的 SHA-256 雜湊，雲端不會知道同步碼本身。
  const SYNC_STATE_KEY = 'pickle_history_sync_v1';
  const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // 去掉容易混淆的 0 O 1 I L
  const CODE_LEN = 16;
  const sstat = { state: 'idle', at: 0, error: '' };
  let syncing = false, syncAgain = false, syncTimer = null;

  function getSync() {
    try {
      const s = JSON.parse(localStorage.getItem(SYNC_STATE_KEY) || 'null');
      return s && typeof s.code === 'string' ? s : null;
    } catch (e) { return null; }
  }
  function setSync(s) {
    try {
      if (s) localStorage.setItem(SYNC_STATE_KEY, JSON.stringify(s));
      else localStorage.removeItem(SYNC_STATE_KEY);
    } catch (e) { /* ignore */ }
  }

  function genCode() {
    let out = '';
    const limit = Math.floor(256 / CODE_ALPHABET.length) * CODE_ALPHABET.length;
    while (out.length < CODE_LEN) {
      const bytes = new Uint8Array(32);
      crypto.getRandomValues(bytes);
      for (const b of bytes) {
        if (b < limit && out.length < CODE_LEN) out += CODE_ALPHABET[b % CODE_ALPHABET.length];
      }
    }
    return out;
  }
  function normalizeCode(str) { return String(str || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }
  function validCode(c) { return c.length === CODE_LEN && [...c].every(ch => CODE_ALPHABET.includes(ch)); }
  function formatCode(c) { return c.match(/.{1,4}/g).join('-'); }

  async function syncId(code) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('pickle-flow:' + code));
    return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');
  }

  async function rpc(fn, args) {
    const res = await fetch(LIVE_URL + '/rest/v1/rpc/' + fn, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: LIVE_KEY, Authorization: 'Bearer ' + LIVE_KEY },
      body: JSON.stringify(args)
    });
    if (!res.ok) throw new Error(fn + ' ' + res.status);
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  const ts = r => r.updatedAt || r.startedAt || 0;

  // 把雲端的紀錄併入本機：只有比較新的才會取代
  function mergeRemote(rows) {
    if (!rows.length) return 0;
    const list = rawHistory();
    let changed = 0;
    rows.forEach(row => {
      const local = list.find(x => x.id === row.id);
      if (local && row.updated_ms <= ts(local)) return;
      let rec;
      if (row.deleted) {
        rec = { id: row.id, deleted: true, startedAt: (row.data && row.data.startedAt) || 0, updatedAt: row.updated_ms };
      } else {
        const d = row.data || {};
        if (!validRecord(d)) return;
        rec = Object.assign({}, d, { id: row.id, deleted: false, updatedAt: row.updated_ms });
        delete rec.deleted;
      }
      if (local) list[list.indexOf(local)] = rec; else list.push(rec);
      changed++;
    });
    if (changed) writeRaw(list);
    return changed;
  }

  async function doSync(st) {
    const id = await syncId(st.code);
    let pulled = 0;

    // 1. 先取回雲端的變更
    let since = st.lastPull || 0;
    for (let guard = 0; guard < 200; guard++) {
      const rows = await rpc('pickle_hist_pull', { p_sync: id, p_since: since, p_limit: 50 });
      pulled += mergeRemote(rows);
      if (!rows.length) break;
      const maxTs = Math.max(...rows.map(r => r.server_ts));
      const progressed = maxTs > since;
      since = maxTs;
      if (rows.length < 50 || !progressed) break;
    }
    st.lastPull = since;

    // 2. 再上傳本機比較新的紀錄
    const pending = rawHistory().filter(r => ts(r) > (st.lastPush || 0));
    let pushed = 0;
    for (let i = 0; i < pending.length; i += 10) {
      const batch = pending.slice(i, i + 10).map(r => ({
        id: r.id,
        data: r.deleted ? { startedAt: r.startedAt || 0 } : r,
        deleted: !!r.deleted,
        updated_ms: ts(r)
      }));
      await rpc('pickle_hist_push', { p_sync: id, p_records: batch });
      pushed += batch.length;
    }
    if (pending.length) st.lastPush = Math.max(...pending.map(ts));
    return { pulled, pushed };
  }

  async function sync() {
    const st = getSync();
    if (!st) return null;
    if (syncing) { syncAgain = true; return null; }
    syncing = true;
    sstat.state = 'syncing'; paintSyncBar();
    let result = null;
    try {
      result = await doSync(st);
      setSync(st);
      sstat.state = 'ok'; sstat.at = Date.now(); sstat.error = '';
      if (result.pulled) refreshOpenView();
    } catch (e) {
      console.warn('歷史同步失敗:', e);
      sstat.state = 'error'; sstat.error = String(e && e.message || e);
    } finally {
      syncing = false;
      paintSyncBar();
    }
    if (syncAgain) { syncAgain = false; scheduleSync(0); }
    return result;
  }

  function scheduleSync(delay = 1500) {
    if (!getSync()) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(sync, delay);
  }

  // 同步到新資料時，如果歷史頁開著就更新畫面（編輯中不打斷使用者）
  function refreshOpenView() {
    const m = document.getElementById('modal-history');
    if (!m || m.classList.contains('hidden')) return;
    if (ui.view === 'list' || (ui.view === 'detail' && !ui.editing)) render();
  }

  function fmtClock(ms) {
    const d = new Date(ms), p = n => String(n).padStart(2, '0');
    return `${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function paintSyncBar() {
    const bar = document.getElementById('hs-bar');
    if (!bar) return;
    const st = getSync();
    if (!st) {
      bar.innerHTML = `
        <div class="rounded-2xl border border-sky-200 bg-sky-50 p-3">
          <div class="text-sm font-black text-sky-900">☁️ 跨裝置同步</div>
          <div class="text-xs text-sky-800/80 mt-0.5">啟用後，手機和電腦的歷史賽事會自動保持一致。</div>
          <div class="grid grid-cols-2 gap-2 mt-2.5">
            <button id="hs-enable" class="h-9 rounded-xl bg-sky-600 text-white text-xs font-black">啟用同步</button>
            <button id="hs-join" class="h-9 rounded-xl bg-white border border-sky-200 text-sky-700 text-xs font-bold">輸入同步碼</button>
          </div>
        </div>`;
      document.getElementById('hs-enable').addEventListener('click', () => { ui.view = 'sync'; ui.syncMode = 'enable'; render(); });
      document.getElementById('hs-join').addEventListener('click', () => { ui.view = 'sync'; ui.syncMode = 'join'; ui.prefill = ''; render(); });
      return;
    }
    const label = sstat.state === 'syncing' ? '同步中…'
      : sstat.state === 'error' ? '同步失敗，稍後會自動重試'
      : sstat.at ? `已同步（${fmtClock(sstat.at)}）` : '準備同步…';
    const tone = sstat.state === 'error' ? 'border-amber-200 bg-amber-50 text-amber-800' : 'border-emerald-200 bg-emerald-50 text-emerald-800';
    bar.innerHTML = `
      <div class="rounded-2xl border ${tone} px-3 py-2 flex items-center justify-between gap-2">
        <span class="text-xs font-black">☁️ ${label}</span>
        <span class="flex gap-1.5">
          <button id="hs-now" class="px-2.5 py-1 rounded-lg bg-white/80 border border-black/10 text-[11px] font-bold">立即同步</button>
          <button id="hs-code" class="px-2.5 py-1 rounded-lg bg-white/80 border border-black/10 text-[11px] font-bold">同步碼</button>
        </span>
      </div>`;
    document.getElementById('hs-now').addEventListener('click', () => sync());
    document.getElementById('hs-code').addEventListener('click', () => { ui.view = 'sync'; ui.syncMode = 'info'; ui.confirmOff = false; render(); });
  }

  function renderSyncPanel() {
    title().textContent = '☁️ 跨裝置同步';
    const st = getSync();
    let inner = '';

    if (ui.syncMode === 'info' && st) {
      const code = formatCode(st.code);
      inner = `
        <section class="bg-white border border-slate-200 rounded-2xl p-4">
          <div class="text-xs font-bold text-slate-500">你的同步碼</div>
          <div class="mt-1 text-2xl font-black tracking-wider text-slate-900 select-all break-all">${code}</div>
          <div class="grid grid-cols-2 gap-2 mt-3">
            <button id="sy-copy-code" class="h-10 rounded-xl bg-slate-100 text-slate-700 text-xs font-bold">複製同步碼</button>
            <button id="sy-copy-link" class="h-10 rounded-xl bg-sky-600 text-white text-xs font-black">複製同步連結</button>
          </div>
        </section>
        <section class="bg-white border border-slate-200 rounded-2xl p-4 text-xs text-slate-600 leading-relaxed">
          <div class="font-black text-slate-800 text-sm mb-1">在另一台裝置加入</div>
          在電腦或另一支手機打開這個網站，進入「歷史賽事」→「輸入同步碼」貼上即可；
          或把「同步連結」傳給自己（例如 LINE），開啟後會自動帶入同步碼。
          <div class="mt-2 font-bold text-amber-700">⚠️ 知道同步碼的人都能看到並修改這份歷史，請不要公開分享。</div>
        </section>
        <button id="sy-off" class="h-11 rounded-xl ${ui.confirmOff ? 'bg-rose-600 text-white' : 'bg-white border border-rose-200 text-rose-600'} text-xs font-black">${ui.confirmOff ? '再按一次確認停用' : '停用這台裝置的同步'}</button>
        <p class="text-[11px] text-slate-400 font-semibold text-center">停用只會讓這台裝置不再同步，本機與雲端的資料都會保留。</p>`;
    } else if (ui.syncMode === 'join') {
      inner = `
        <section class="bg-white border border-slate-200 rounded-2xl p-4">
          <label class="text-xs font-bold text-slate-600">輸入同步碼</label>
          <input id="sy-input" value="${escapeHtml(ui.prefill)}" placeholder="XXXX-XXXX-XXXX-XXXX" autocapitalize="characters" autocomplete="off" spellcheck="false" class="mt-1.5 w-full h-12 rounded-xl border border-slate-300 px-3 text-lg font-black tracking-wider uppercase" />
          <p class="text-[11px] text-slate-500 mt-2">加入後，這台裝置的歷史會和該同步碼的雲端資料合併，不會覆蓋或刪除任何一邊的紀錄。</p>
          <button id="sy-join" class="mt-3 w-full h-11 rounded-xl bg-sky-600 text-white text-sm font-black">加入同步</button>
        </section>`;
    } else {
      inner = `
        <section class="bg-white border border-slate-200 rounded-2xl p-4 text-xs text-slate-600 leading-relaxed">
          <div class="font-black text-slate-900 text-sm mb-1">啟用跨裝置同步</div>
          會為你建立一組同步碼，並把這台裝置的歷史賽事上傳到雲端。之後在其他裝置輸入同步碼，就能看到並自動同步同一份歷史。
          <div class="mt-2 font-bold text-amber-700">⚠️ 賽事內容（球友姓名、比分、地點）會存在雲端。知道同步碼的人都能存取，不需要註冊或登入。同步碼弄丟時，無法在新裝置取回雲端資料（本機資料仍在）。</div>
          <button id="sy-create" class="mt-3 w-full h-11 rounded-xl bg-sky-600 text-white text-sm font-black">建立同步碼並啟用</button>
        </section>`;
    }
    body().innerHTML = `<div class="max-w-2xl mx-auto p-4 flex flex-col gap-3">${inner}</div>`;

    const $ = id => document.getElementById(id);
    if ($('sy-create')) $('sy-create').addEventListener('click', enableSync);
    if ($('sy-join')) $('sy-join').addEventListener('click', joinSync);
    if ($('sy-input')) $('sy-input').addEventListener('keydown', e => { if (e.key === 'Enter') joinSync(); });
    if ($('sy-copy-code')) $('sy-copy-code').addEventListener('click', () => copyPlain(formatCode(st.code), '已複製同步碼'));
    if ($('sy-copy-link')) $('sy-copy-link').addEventListener('click', () => copyPlain(joinLink(st.code), '已複製同步連結'));
    if ($('sy-off')) $('sy-off').addEventListener('click', () => {
      if (!ui.confirmOff) {
        ui.confirmOff = true; renderSyncPanel();
        setTimeout(() => { if (ui.confirmOff && ui.view === 'sync') { ui.confirmOff = false; renderSyncPanel(); } }, 4000);
        return;
      }
      setSync(null); ui.confirmOff = false; sstat.state = 'idle';
      showToast('已停用這台裝置的同步', 'info');
      window.historyBack();
    });
  }

  function joinLink(code) {
    return new URL('index.html?sync=' + code, location.href).href;
  }

  async function copyPlain(text, okMsg) {
    let ok = false;
    try { await navigator.clipboard.writeText(text); ok = true; } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.cssText = 'position:fixed;opacity:0;top:0;left:0';
      document.body.appendChild(ta); ta.select();
      try { ok = document.execCommand('copy'); } catch (e2) { /* ignore */ }
      ta.remove();
    }
    showToast(ok ? okMsg : '複製失敗，請手動選取複製', ok ? 'success' : 'error');
  }

  async function enableSync() {
    const code = genCode();
    setSync({ code, lastPull: 0, lastPush: 0 });
    ui.syncMode = 'info';
    render();
    const r = await sync();
    if (r) showToast(`同步已啟用，已上傳 ${r.pushed} 場賽事`, 'success');
    else if (sstat.state === 'error') showToast('已建立同步碼，但目前連不上雲端，之後會自動重試', 'warning');
  }

  async function joinSync() {
    const code = normalizeCode(document.getElementById('sy-input').value);
    if (!validCode(code)) { showToast('同步碼格式不正確，應為 16 碼英數字', 'error'); return; }
    setSync({ code, lastPull: 0, lastPush: 0 });
    ui.syncMode = 'info'; ui.prefill = '';
    render();
    const r = await sync();
    if (!r) { if (sstat.state === 'error') showToast('已加入，但目前連不上雲端，之後會自動重試', 'warning'); return; }
    showToast(r.pulled
      ? `已加入同步：從雲端取得 ${r.pulled} 場賽事`
      : `雲端目前沒有這組同步碼的資料，已上傳本機 ${r.pushed} 場。若是輸入錯誤，請停用後重新輸入。`,
      r.pulled ? 'success' : 'warning');
  }

  // 打開 index.html?sync=CODE 時，帶到「輸入同步碼」畫面，由使用者按下確認才加入
  function handleJoinLink() {
    try {
      const url = new URL(location.href);
      const raw = url.searchParams.get('sync');
      if (!raw) return;
      url.searchParams.delete('sync');
      history.replaceState(null, '', url.pathname + url.search + url.hash);
      const code = normalizeCode(raw);
      if (!validCode(code)) return;
      const cur = getSync();
      if (cur && cur.code === code) return;
      window.openHistory();
      ui.view = 'sync'; ui.syncMode = 'join'; ui.prefill = formatCode(code);
      render();
    } catch (e) { /* ignore */ }
  }

  // ---------- 開關 ----------
  window.openHistory = function () {
    ui.view = 'list'; ui.editing = false; ui.confirmDel = false; ui.confirmOff = false;
    document.getElementById('modal-history').classList.remove('hidden');
    document.body.classList.add('fs-lock-body');
    render();
    sync();
  };
  window.closeHistory = function () {
    document.getElementById('modal-history').classList.add('hidden');
    document.body.classList.remove('fs-lock-body');
  };
  window.historyBack = function () { ui.view = 'list'; ui.editing = false; ui.confirmDel = false; ui.confirmOff = false; render(); };

  document.addEventListener('keydown', e => {
    const m = document.getElementById('modal-history');
    if (e.key === 'Escape' && m && !m.classList.contains('hidden')) {
      if (ui.view !== 'list') window.historyBack(); else window.closeHistory();
    }
  });

  document.addEventListener('DOMContentLoaded', () => {
    const v = document.getElementById('setup-venue');
    if (v) v.addEventListener('input', () => { v.dataset.touched = '1'; });
    window.refreshSetupMeta();
    handleJoinLink();
    sync();
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });
  window.addEventListener('online', () => sync());
})();
