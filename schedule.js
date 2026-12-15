// ==================== 多場地賽程表（可列印計分） ====================
// 依開賽設定頁的名單（含固定搭檔／全部固定搭檔），把每一輪分配到 N 個場地，
// 產生可列印的紙本計分表。與即時輪轉（單一場地）互不影響。
(function () {
  const SCHEDULE_KEY = 'pickleflow_schedule_v1';
  let sched = loadSchedule(); // 最後一次產生的賽程
  let opts = {
    courts: sched ? sched.courts : 2,
    rounds: sched ? sched.rounds : null
  };

  function loadSchedule() {
    try { return JSON.parse(localStorage.getItem(SCHEDULE_KEY)) || null; } catch (e) { return null; }
  }
  function saveSchedule() {
    try { localStorage.setItem(SCHEDULE_KEY, JSON.stringify(sched)); } catch (e) { /* ignore */ }
  }

  // ---------- 名單 ----------
  // units：每個單位是 1 人（拆對）或 2 人（固定搭檔）
  function readRoster() {
    const names = setupDraftNames.map((n, i) => (n && n.trim() ? n.trim() : `球友${i + 1}`));
    const teamsMode = appState.rotationMode === 'TEAMS';
    const units = [];
    if (teamsMode) {
      for (let i = 0; i + 1 < names.length; i += 2) units.push([i, i + 1]);
    } else {
      const paired = new Set();
      setupPairs.forEach(pr => { units.push([pr[0], pr[1]]); paired.add(pr[0]); paired.add(pr[1]); });
      names.forEach((_, i) => { if (!paired.has(i)) units.push([i]); });
    }
    return { names, units, teamsMode };
  }

  function maxCourts(n) { return Math.max(1, Math.min(4, Math.floor(n / 4))); }
  function defaultRounds(n, courts) {
    // 每人約打 6 場
    return Math.max(1, Math.min(30, Math.round((6 * n) / (4 * courts))));
  }

  function shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  // ---------- 排程演算法 ----------
  function generate(roster, courts, rounds) {
    const n = roster.names.length;
    const games = Array(n).fill(0);
    const lastPlayed = Array(n).fill(-1);
    const partner = {}; // "a-b" -> 次數
    const opp = {};
    const key = (a, b) => (a < b ? `${a}-${b}` : `${b}-${a}`);
    const cnt = (m, a, b) => m[key(a, b)] || 0;
    const out = [];

    for (let r = 0; r < rounds; r++) {
      const slots = courts * 4;
      // 1) 選人：先場數少的、再休息久的，同分隨機
      const order = shuffle(roster.units.slice()).sort((u, v) => {
        const gu = Math.min(...u.map(i => games[i])), gv = Math.min(...v.map(i => games[i]));
        if (gu !== gv) return gu - gv;
        const lu = Math.max(...u.map(i => lastPlayed[i])), lv = Math.max(...v.map(i => lastPlayed[i]));
        return lu - lv;
      });
      let chosen = [];
      let used = 0;
      for (const u of order) {
        if (used + u.length <= slots) { chosen.push(u); used += u.length; }
        if (used === slots) break;
      }
      if (used < slots) {
        // 只剩 1 格：拿掉最後一位單人，換一組固定搭檔
        const lastSingle = chosen.map(u => u.length).lastIndexOf(1);
        const spare = order.find(u => u.length === 2 && !chosen.includes(u));
        if (lastSingle >= 0 && spare) {
          chosen.splice(lastSingle, 1);
          chosen.push(spare);
          used += 1;
        }
      }
      const roundCourts = Math.floor(used / 4);
      // 2) 組隊與對戰：多次隨機嘗試，挑重複搭檔／對手最少的組合
      let best = null;
      for (let t = 0; t < 400; t++) {
        const fixed = chosen.filter(u => u.length === 2).map(u => u.slice());
        const singles = shuffle(chosen.filter(u => u.length === 1).map(u => u[0]));
        const teams = fixed.slice();
        for (let i = 0; i + 1 < singles.length; i += 2) teams.push([singles[i], singles[i + 1]]);
        shuffle(teams);
        const matches = [];
        for (let c = 0; c < roundCourts; c++) matches.push([teams[2 * c], teams[2 * c + 1]]);
        let cost = 0;
        matches.forEach(([A, B]) => {
          [A, B].forEach(T => { cost += 10 * cnt(partner, T[0], T[1]) ** 2; });
          A.forEach(a => B.forEach(b => { cost += cnt(opp, a, b) ** 2; }));
        });
        if (!best || cost < best.cost) best = { cost, matches };
        if (cost === 0) break;
      }
      const matches = best ? best.matches : [];
      const playing = new Set();
      matches.forEach(([A, B]) => {
        [A, B].forEach(T => { partner[key(T[0], T[1])] = cnt(partner, T[0], T[1]) + 1; });
        A.forEach(a => B.forEach(b => { opp[key(a, b)] = cnt(opp, a, b) + 1; }));
        [...A, ...B].forEach(i => { games[i]++; lastPlayed[i] = r; playing.add(i); });
      });
      const resting = roster.names.map((_, i) => i).filter(i => !playing.has(i));
      out.push({ matches, resting });
    }
    return { rounds: out, games };
  }

  // ---------- 畫面 ----------
  function ensureModal() {
    if (document.getElementById('schedule-modal')) return;
    const el = document.createElement('div');
    el.id = 'schedule-modal';
    el.className = 'hidden fixed inset-0 z-50 bg-slate-900/50 overflow-y-auto';
    el.innerHTML = `
      <div class="sched-shell min-h-full flex items-start justify-center p-3 sm:p-6">
        <div class="sched-card bg-white rounded-3xl w-full max-w-5xl shadow-2xl p-4 sm:p-6">
          <div class="no-print flex items-start justify-between gap-3 mb-4">
            <div>
              <span class="text-xs font-black uppercase tracking-wider text-emerald-600">MULTI-COURT SCHEDULE</span>
              <h3 class="text-xl font-black text-slate-900 mt-0.5">多場地賽程表</h3>
              <p class="text-xs text-slate-500 mt-1">使用設定頁的名單與固定搭檔，自動分配每一輪的場地，可列印成紙本計分表。</p>
            </div>
            <button onclick="closeScheduleModal()" class="w-9 h-9 shrink-0 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-600 font-black" aria-label="關閉">✕</button>
          </div>
          <div class="no-print grid grid-cols-1 sm:grid-cols-3 gap-3 mb-4">
            <div class="bg-slate-50 border border-slate-200 rounded-2xl p-3">
              <label class="block text-xs font-bold text-slate-600 mb-2">場地數</label>
              <div id="sched-court-btns" class="grid grid-cols-4 gap-1.5"></div>
            </div>
            <div class="bg-slate-50 border border-slate-200 rounded-2xl p-3">
              <label class="block text-xs font-bold text-slate-600 mb-2">輪數</label>
              <div class="flex items-center gap-2">
                <button onclick="changeScheduleRounds(-1)" class="w-9 h-9 rounded-xl bg-white border border-slate-200 font-black">-</button>
                <input id="sched-rounds" type="number" min="1" max="30" onchange="setScheduleRounds(this.value)" class="flex-1 h-9 bg-white border border-slate-200 rounded-xl text-center font-black text-emerald-600 focus:outline-none focus:border-emerald-500" />
                <button onclick="changeScheduleRounds(1)" class="w-9 h-9 rounded-xl bg-white border border-slate-200 font-black">+</button>
              </div>
              <p id="sched-per-player" class="text-[11px] text-slate-500 mt-1.5"></p>
            </div>
            <div class="flex flex-col gap-2 justify-end">
              <button onclick="generateSchedule()" class="h-10 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-black shadow-sm">🎲 產生／重新分配</button>
              <button id="sched-print-btn" onclick="printSchedule()" class="h-10 rounded-xl bg-slate-900 hover:bg-slate-700 text-white text-sm font-black shadow-sm disabled:opacity-40">🖨 列印計分表</button>
            </div>
          </div>
          <div class="no-print flex flex-wrap items-center justify-between gap-2 mb-3 bg-emerald-50 border border-emerald-200 rounded-2xl px-3 py-2.5">
            <span id="sched-progress" class="text-xs font-bold text-emerald-800"></span>
            <button id="sched-import-btn" onclick="importScheduleResults()" class="h-9 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow-sm disabled:opacity-40">📊 結算並開啟排行榜</button>
          </div>
          <div id="sched-notice" class="no-print hidden mb-3 text-xs font-bold text-amber-700 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2"></div>
          <div id="schedule-sheet"></div>
        </div>
      </div>`;
    document.body.appendChild(el);
  }

  function renderControls() {
    const { names } = readRoster();
    const max = maxCourts(names.length);
    if (opts.courts > max) opts.courts = max;
    if (!opts.rounds) opts.rounds = defaultRounds(names.length, opts.courts);
    document.getElementById('sched-court-btns').innerHTML = [1, 2, 3, 4].map(c => {
      const disabled = c > max;
      const active = c === opts.courts;
      return `<button ${disabled ? 'disabled' : ''} onclick="setScheduleCourts(${c})" title="${disabled ? `${c} 個場地至少需 ${c * 4} 人` : ''}"
        class="h-9 rounded-xl text-sm transition ${active ? 'bg-emerald-600 text-white font-black shadow-sm' : 'bg-white border border-slate-200 text-slate-600 font-bold hover:bg-slate-100'} disabled:opacity-30 disabled:cursor-not-allowed">${c}</button>`;
    }).join('');
    document.getElementById('sched-rounds').value = opts.rounds;
    const per = (opts.rounds * opts.courts * 4) / names.length;
    document.getElementById('sched-per-player').textContent =
      `${names.length} 人・每輪 ${opts.courts * 4} 人上場，每人約打 ${per.toFixed(1)} 場`;
  }

  function sheetHtml() {
    if (!sched) {
      return '<div class="text-center text-sm text-slate-400 py-16 border-2 border-dashed border-slate-200 rounded-2xl">選好場地數與輪數後，按「產生／重新分配」。</div>';
    }
    const esc = escapeHtml;
    const nm = i => esc(sched.names[i]);
    const team = T => T.map(nm).join('<span class="sched-amp"> / </span>');
    const box = (r, c, side) => {
      const v = scoreOf(r, c)[side];
      return `<input class="sched-box" type="number" inputmode="numeric" min="0" max="99" value="${v == null ? '' : v}"
        oninput="setScheduleScore(${r}, ${c}, ${side}, this.value)" aria-label="第 ${r + 1} 輪場地 ${c + 1} 比分" />`;
    };
    const title = esc(sched.title || '匹克球賽程表');
    const sub = [sched.venue && `📍 ${esc(sched.venue)}`, esc(sched.date), esc(sched.rule), `${sched.courts} 個場地・${sched.rounds} 輪`]
      .filter(Boolean).join('　');
    const head = `<tr><th class="sched-round-col">輪</th>${Array.from({ length: sched.courts }, (_, c) => `<th>場地 ${c + 1}</th>`).join('')}<th class="sched-rest-col">休息</th></tr>`;
    const body = sched.list.map((rd, r) => `
      <tr>
        <td class="sched-round-col">${r + 1}</td>
        ${Array.from({ length: sched.courts }, (_, c) => {
          const m = rd.matches[c];
          if (!m) return '<td class="sched-empty">—</td>';
          return `<td><div class="sched-match">
            <div class="sched-team">${team(m[0])}</div>${box(r, c, 0)}
            <div class="sched-vs">vs</div>
            <div class="sched-team">${team(m[1])}</div>${box(r, c, 1)}
          </div></td>`;
        }).join('')}
        <td class="sched-rest-col">${rd.resting.map(nm).join('、') || '—'}</td>
      </tr>`).join('');
    // 個人總表：上場輪次 + 勝場記錄欄
    const tally = sched.names.map((name, i) => {
      const playRounds = sched.list.map((rd, r) => rd.matches.some(m => m[0].includes(i) || m[1].includes(i)) ? r + 1 : null).filter(Boolean);
      return `<tr><td class="sched-name">${esc(name)}</td><td>${playRounds.join(', ')}</td><td class="sched-num">${playRounds.length}</td><td></td><td></td></tr>`;
    }).join('');
    return `
      <div class="sched-print">
        <div class="sched-title">${title}</div>
        <div class="sched-sub">${sub}</div>
        <table class="sched-table">${head}${body}</table>
        <p class="sched-hint">比分請寫在隊名右側方框內；賽後可在畫面上輸入比分，按「結算並開啟排行榜」。</p>
        <div class="sched-tally-wrap">
          <div class="sched-section">個人統計</div>
          <table class="sched-table sched-tally">
            <tr><th>球友</th><th>上場輪次</th><th class="sched-num">場數</th><th class="sched-num">勝</th><th class="sched-num">得失分</th></tr>
            ${tally}
          </table>
        </div>
      </div>`;
  }

  function render() {
    renderControls();
    document.getElementById('schedule-sheet').innerHTML = sheetHtml();
    document.getElementById('sched-print-btn').disabled = !sched;
    renderProgress();
    const notice = document.getElementById('sched-notice');
    const stale = sched && JSON.stringify(sched.names) !== JSON.stringify(readRoster().names);
    notice.classList.toggle('hidden', !stale);
    if (stale) notice.textContent = '設定頁的名單已變更，下方是先前產生的賽程；按「產生／重新分配」可用新名單重排。';
  }

  // ---------- 比分 ----------
  function scoreOf(r, c) {
    return (sched && sched.scores && sched.scores[`${r}-${c}`]) || [null, null];
  }
  function scoredMatches() {
    const done = [], ties = [];
    let total = 0;
    sched.list.forEach((rd, r) => rd.matches.forEach((m, c) => {
      total++;
      const [a, b] = scoreOf(r, c);
      if (a == null || b == null) return;
      if (a === b) ties.push(`第 ${r + 1} 輪場地 ${c + 1}`);
      else done.push({ r, c, m, a, b });
    }));
    return { done, ties, total };
  }
  function renderProgress() {
    const el = document.getElementById('sched-progress');
    const btn = document.getElementById('sched-import-btn');
    if (!sched) { el.textContent = '產生賽程後，可在這裡輸入比分並接到排行榜。'; btn.disabled = true; return; }
    const { done, ties, total } = scoredMatches();
    el.textContent = `已輸入比分 ${done.length} / ${total} 場` + (ties.length ? `・${ties.length} 場平手需修正` : '');
    btn.disabled = done.length === 0;
  }

  window.setScheduleScore = function (r, c, side, v) {
    if (!sched) return;
    sched.scores = sched.scores || {};
    const n = parseInt(v, 10);
    const cur = scoreOf(r, c).slice();
    cur[side] = isNaN(n) || n < 0 ? null : n;
    if (cur[0] == null && cur[1] == null) delete sched.scores[`${r}-${c}`];
    else sched.scores[`${r}-${c}`] = cur;
    saveSchedule();
    renderProgress();
  };

  // 把已輸入比分的場次變成一場「已結束」的賽事：排行榜、場次紀錄、LINE 戰報、CSV、歷史賽事都能用
  window.importScheduleResults = function () {
    if (!sched) return;
    const { done, ties } = scoredMatches();
    if (!done.length) { showToast('請先輸入至少一場的比分！', 'warning'); return; }
    if (ties.length) { showToast(`${ties.join('、')} 是平手，請修正後再結算。`, 'warning'); return; }
    if (appState.view === 'DASHBOARD' && appState.source !== 'SCHEDULE' && !appState.ended) {
      showToast('目前有進行中的輪轉賽事，請先結束或重新開賽再結算賽程表。', 'warning');
      return;
    }
    if (!sched.id) { sched.id = randomToken(6); saveSchedule(); }
    const players = sched.names.map((name, i) => ({
      id: `s${i + 1}_${sched.id}`, name, color: AVATAR_COLORS[i % AVATAR_COLORS.length], active: true
    }));
    const pid = i => players[i].id;
    // 依輪次、場地排序；appState.matches 是新的在前
    const matches = done.map((x, k) => ({
      matchNo: k + 1,
      teamA: x.m[0].map(pid),
      teamB: x.m[1].map(pid),
      scoreA: x.a,
      scoreB: x.b,
      winner: x.a > x.b ? 'A' : 'B',
      timestamp: `第 ${x.r + 1} 輪・場地 ${x.c + 1}`,
      startTime: null, endTime: null, durationSec: null
    })).reverse();
    const prev = appState;
    appState = {
      view: 'DASHBOARD',
      source: 'SCHEDULE',
      targetScore: prev.targetScore || 11,
      winRule: getWinRule(),
      ended: true,
      endedAt: Date.now(),
      sessionId: sched.id, // 重複結算會更新同一筆歷史賽事
      sessionName: sched.title || '',
      venue: sched.venue || '',
      startedAt: sched.createdAt || Date.now(),
      rotationMode: 'SPLIT',
      pairs: [], teamQueue: [], waitSeq: {}, seqCounter: 0,
      matchNumber: matches.length + 1,
      splitToggle: false,
      animSpeed: prev.animSpeed || 'normal',
      stepStage: 'PLAYING',
      players,
      courtA: [], courtB: [], leftQueue: [], rightQueue: [],
      matches,
      undoStack: [],
      sortBy: 'wins'
    };
    saveState();
    window.closeScheduleModal();
    enterDashboardView();
    showToast(`已結算 ${matches.length} 場比賽 🏆`, 'success');
  };

  // ---------- 對外函式 ----------
  window.openScheduleModal = function () {
    ensureModal();
    render();
    document.getElementById('schedule-modal').classList.remove('hidden');
    document.body.style.overflow = 'hidden';
  };
  window.closeScheduleModal = function () {
    document.getElementById('schedule-modal').classList.add('hidden');
    document.body.style.overflow = '';
  };
  window.setScheduleCourts = function (c) {
    const n = readRoster().names.length;
    opts.courts = Math.min(maxCourts(n), Math.max(1, c));
    opts.rounds = defaultRounds(n, opts.courts);
    renderControls();
  };
  window.setScheduleRounds = function (v) {
    opts.rounds = Math.min(30, Math.max(1, parseInt(v, 10) || 1));
    renderControls();
  };
  window.changeScheduleRounds = function (d) { window.setScheduleRounds(opts.rounds + d); };

  window.generateSchedule = function () {
    const roster = readRoster();
    if (sched && sched.scores && Object.keys(sched.scores).length && !window.confirm('重新分配會清除目前已輸入的比分，確定嗎？')) return;
    if (roster.names.length < opts.courts * 4) {
      showToast(`${opts.courts} 個場地至少需要 ${opts.courts * 4} 人！`, 'warning');
      return;
    }
    const res = generate(roster, opts.courts, opts.rounds);
    const meta = { name: (document.getElementById('setup-session-name') || {}).value || '', venue: (document.getElementById('setup-venue') || {}).value || '' };
    sched = {
      names: roster.names,
      courts: opts.courts,
      rounds: opts.rounds,
      title: meta.name.trim(),
      venue: meta.venue.trim(),
      date: new Date().toLocaleDateString('zh-TW', { year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short' }),
      rule: ruleLabel(),
      createdAt: Date.now(),
      id: randomToken(6),
      scores: {},
      list: res.rounds
    };
    saveSchedule();
    render();
    const g = res.games;
    showToast(`已分配 ${opts.rounds} 輪，每人打 ${Math.min(...g)}～${Math.max(...g)} 場`, 'success');
  };

  window.printSchedule = function () {
    if (!sched) return;
    let style = document.getElementById('sched-page-style');
    if (!style) {
      style = document.createElement('style');
      style.id = 'sched-page-style';
      document.head.appendChild(style);
    }
    style.textContent = `@page { size: A4 ${sched.courts >= 3 ? 'landscape' : 'portrait'}; margin: 10mm; }`;
    document.body.classList.add('printing-schedule');
    const done = () => { document.body.classList.remove('printing-schedule'); window.removeEventListener('afterprint', done); };
    window.addEventListener('afterprint', done);
    window.print();
  };
})();
