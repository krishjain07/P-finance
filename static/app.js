/* FinLedger Personal Finance SPA */
(function () {
  'use strict';

  // -------------------------------------------------------------------------
  // State & Utilities
  // -------------------------------------------------------------------------
  const state = {
    currentScreen: 'home',
    qaTab: 'expense',
    meta: null,
    dashboard: null,
    investments: null,
    people: [],
    reserves: null,
    bills: null,
    autopays: null,
    recurringIncomes: null,
    notifications: null,
    notifFilter: 'all',
    transactions: [],
    charts: { allocation: null, expenses: null, anTrend: null, anRhythm: null, anCatDonut: null, anWealth: null },
    analyticsTimeframe: 'this_month',
    analyticsSpendView: 'month',
    analyticsSubTab: 'overview',
    analyticsRhythm: 'weekday',
    billsSubTab: 'overview',
    billsHistoryFilter: 'all',
    billsStatusFilter: 'all',
    peopleView: 'all',
    peopleSort: 'amount_desc',
    invTab: 'all',
    invHideZero: false,
    invSort: 'value_desc',
    resFilter: 'all',
    resSort: 'default',
    histSort: 'date_desc',
    invTrades: [],
    drawerWalletId: null,
    drawerTab: 'details',
    drawerTxs: [],
    drawerReqSeq: 0,
    analyticsCache: {},
    analyticsData: null,
    theme: localStorage.getItem('pf_theme') || 'dark',
    privacyBlur: localStorage.getItem('pf_privacy_blur') === '1',
    userId: 'admin',
    lockEnabled: true,
    defaultPinChanged: false,
    settledExpanded: false,
    editingGroupId: null,
    settingsPanel: null,
    billsDeckIdx: 0,
    billsDeckExpanded: false,
    billsDeckInst: null,
  };

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function todayISO() {
    // Always evaluate dates in Indian Standard Time (IST, UTC+05:30)
    const istMs = Date.now() + 330 * 60000;
    return new Date(istMs).toISOString().slice(0, 10);
  }

  function round2(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
  }

  function fmtINR(amount, withSign = false) {
    const n = Number(amount) || 0;
    const abs = Math.abs(n).toLocaleString('en-IN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    if (withSign) {
      if (n > 0.005) return `+₹${abs}`;
      if (n < -0.005) return `-₹${abs}`;
      return `₹0.00`;
    }
    return n < -0.005 ? `-₹${abs}` : `₹${abs}`;
  }

  function moneySpan(amount, extraClass = '', withSign = false) {
    return `<span class="money-val tabular-nums ${extraClass}">${esc(fmtINR(amount, withSign))}</span>`;
  }

  function showToast(msg, type = 'success') {
    const container = $('#toast-container');
    const el = document.createElement('div');
    const colors =
      type === 'error'
        ? 'bg-[#E11D48]/95 border border-white/25 text-white'
        : type === 'info'
        ? 'bg-[var(--pill-active-bg)] border border-[var(--border-strong)] text-[var(--pill-active-text)]'
        : 'bg-[#059669]/95 border border-white/25 text-white';
    el.className = `pointer-events-auto px-4 py-2.5 rounded-[20px] backdrop-blur-xl shadow-xl text-xs sm:text-sm font-semibold ${colors} transition-all`;
    el.textContent = msg;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      setTimeout(() => el.remove(), 200);
    }, 2800);
  }

  async function api(url, opts = {}) {
    const fetchOpts = {
      credentials: 'same-origin',
      headers: { ...(opts.headers || {}) },
      ...opts,
    };
    if (fetchOpts.body && !(fetchOpts.body instanceof FormData) && typeof fetchOpts.body !== 'string') {
      fetchOpts.headers['Content-Type'] = 'application/json';
      fetchOpts.body = JSON.stringify(fetchOpts.body);
    }
    const res = await fetch(url, fetchOpts);
    if (res.status === 401) {
      showLockScreen();
      throw new Error('Authentication required');
    }
    if (!res.ok) {
      let detail = `Request failed (${res.status})`;
      try {
        const data = await res.json();
        if (data.detail) detail = data.detail;
      } catch (_) {}
      throw new Error(detail);
    }
    const ct = res.headers.get('content-type') || '';
    if (ct.includes('application/json')) return res.json();
    return res;
  }

  // -------------------------------------------------------------------------
  // Theme & Privacy
  // -------------------------------------------------------------------------
  function _syncAppearanceSublabel() {
    const subApp = $('#settings-sub-appearance');
    if (subApp) {
      const themeName = state.theme.charAt(0).toUpperCase() + state.theme.slice(1);
      subApp.textContent = `Theme: ${themeName} • Privacy Blur: ${state.privacyBlur ? 'On' : 'Off'}`;
    }
  }

  function applyTheme(theme) {
    state.theme = theme || 'dark';
    localStorage.setItem('pf_theme', state.theme);
    const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    const isDark = state.theme === 'dark' || (state.theme === 'system' && prefersDark);
    document.documentElement.classList.toggle('dark', isDark);

    $$('.theme-opt-btn').forEach((btn) => {
      const active = btn.dataset.themeVal === state.theme;
      btn.className = active
        ? 'theme-opt-btn py-2 px-3 rounded-full text-xs font-semibold glass-pill-active transition'
        : 'theme-opt-btn py-2 px-3 rounded-full text-xs font-semibold text-[var(--text-muted)] hover:text-[var(--text-primary)] transition';
    });
    _syncAppearanceSublabel();
    Motion.ElasticTabs?.syncAll(false);
    window.FinOpticalGlass?.refreshTheme?.();
    if (state.dashboard) renderCharts();
    if (state.analyticsData && state.currentScreen === 'analytics') renderAnalyticsScreen();
  }

  function applyPrivacyBlur(enabled) {
    state.privacyBlur = Boolean(enabled);
    localStorage.setItem('pf_privacy_blur', state.privacyBlur ? '1' : '0');
    document.body.classList.toggle('privacy-blurred', state.privacyBlur);
    const toggle = $('#settings-privacy-toggle');
    if (toggle) toggle.checked = state.privacyBlur;
    const btn = $('#header-privacy-btn');
    if (btn) {
      btn.classList.toggle('glass-pill-active', state.privacyBlur);
    }
    _syncAppearanceSublabel();
  }

  document.addEventListener('click', (e) => {
    const mv = e.target.closest('.money-val');
    if (mv && state.privacyBlur) {
      mv.classList.toggle('revealed');
    }
  });

  // -------------------------------------------------------------------------
  // Auth / Lock Screen
  // -------------------------------------------------------------------------
  const Motion = window.FinMotion || {};
  const undoQueue = Motion.useUndoQueue ? Motion.useUndoQueue() : {
    enqueueDelete: () => '',
    animateItemExit: () => Promise.resolve(),
    hasPending: () => false,
    isPendingKey: () => false,
    resetAll: () => {},
  };

  function holdBtnHtml(opts) {
    if (Motion.HoldToConfirmButton?.html) {
      return Motion.HoldToConfirmButton.html(opts);
    }
    return `<button type="button" ${opts.attrs || ''} class="${opts.cls || ''}">${esc(opts.label || 'Delete')}</button>`;
  }

  function _cloneVal(v) {
    try {
      return structuredClone(v);
    } catch (_) {
      return JSON.parse(JSON.stringify(v));
    }
  }

  // Optimistic delta & KPI reconciliation helpers (for instant UI feedback during 10s Undo window)
  function _recomputeDashboardKpisFromState() {
    const dash = state.dashboard;
    if (!dash || !dash.kpis) return;
    const wallets = dash.wallets || [];
    const bankCash = round2(wallets.filter((w) => w.wallet_type !== 'credit_card').reduce((s, w) => s + Number(w.balance || 0), 0));
    const ccWallets = wallets.filter((w) => w.wallet_type === 'credit_card');
    const axisDue = round2(ccWallets.reduce((s, w) => s + Math.max(0, -Number(w.balance || 0)), 0));
    const billedDue = round2(ccWallets.reduce((s, w) => s + Number(w.credit_card?.billed_due || 0), 0));
    const unbilledAmt = round2(ccWallets.reduce((s, w) => s + Number(w.credit_card?.unbilled_amount || 0), 0));

    const people = state.people || [];
    const owedToMe = round2(people.filter((p) => Number(p.balance || 0) > 0.005).reduce((s, p) => s + Number(p.balance || 0), 0));
    const iOwe = round2(people.filter((p) => Number(p.balance || 0) < -0.005).reduce((s, p) => s + (-Number(p.balance || 0)), 0));
    const netFriends = round2(owedToMe - iOwe);
    const invVal = round2(dash.kpis.total_investment_value || 0);

    dash.kpis.bank_cash_total = bankCash;
    dash.kpis.axis_card_due = axisDue;
    dash.kpis.billed_card_due = billedDue;
    dash.kpis.unbilled_card_amount = unbilledAmt;
    dash.kpis.owed_to_me = owedToMe;
    dash.kpis.i_owe = iOwe;
    dash.kpis.net_friend_dues = netFriends;
    dash.kpis.true_net_worth = round2(bankCash + invVal + netFriends - axisDue);
  }

  function _adjustWalletOptimistic(walletId, delta, exactCcAlloc = null) {
    const wid = Number(walletId);
    const d = Number(delta || 0);
    if (!wid || Math.abs(d) < 0.0001) return null;
    let recordedAlloc = null;
    const patchList = (arr, trackAlloc) => {
      if (!Array.isArray(arr)) return;
      const w = arr.find((x) => Number(x.id) === wid);
      if (!w) return;
      w.balance = round2(Number(w.balance || 0) + d);
      if (w.wallet_type === 'credit_card' && w.credit_card) {
        const cc = w.credit_card;
        const out = round2(Math.max(0, -w.balance));
        const surp = round2(Math.max(0, w.balance));
        cc.total_outstanding = out;
        cc.credit_surplus = surp;
        if (exactCcAlloc) {
          cc.billed_due = round2(Math.max(0, Number(cc.billed_due || 0) - Number(exactCcAlloc.billedDelta || 0)));
          cc.unbilled_amount = round2(Math.max(0, Number(cc.unbilled_amount || 0) - Number(exactCcAlloc.unbilledDelta || 0)));
          // Reconcile if overlapping pending card deletions shifted statement vs unbilled capacity
          const excess = round2(cc.billed_due + cc.unbilled_amount - out);
          if (excess > 0.005) {
            const trimUnb = Math.min(cc.unbilled_amount, excess);
            cc.unbilled_amount = round2(cc.unbilled_amount - trimUnb);
            const remExcess = round2(excess - trimUnb);
            if (remExcess > 0.005) cc.billed_due = round2(Math.max(0, cc.billed_due - remExcess));
          } else if (out - (cc.billed_due + cc.unbilled_amount) > 0.005) {
            cc.unbilled_amount = round2(Math.max(0, out - cc.billed_due));
          }
        } else {
          const prevBilled = Number(cc.billed_due || 0);
          const prevUnbilled = Number(cc.unbilled_amount || 0);
          if (d > 0) {
            const takeUnbilled = Math.min(prevUnbilled, d);
            cc.unbilled_amount = round2(prevUnbilled - takeUnbilled);
            const rem = round2(d - takeUnbilled);
            if (rem > 0) cc.billed_due = round2(Math.max(0, prevBilled - rem));
          } else {
            cc.unbilled_amount = round2(prevUnbilled + (-d));
          }
          if (trackAlloc) {
            recordedAlloc = {
              billedDelta: round2(cc.billed_due - prevBilled),
              unbilledDelta: round2(cc.unbilled_amount - prevUnbilled),
            };
          }
        }
        if (cc.credit_limit > 0) {
          cc.available_limit = round2(Math.max(0, cc.credit_limit - out));
          cc.utilization_pct = round2((out / cc.credit_limit) * 100);
        }
      }
    };
    patchList(state.dashboard?.wallets, true);
    patchList(state.meta?.wallets, false);
    patchList(state.meta?.all_wallets, false);
    _recomputeDashboardKpisFromState();
    return recordedAlloc;
  }

  function _adjustPersonOptimistic(personId, delta) {
    const pid = Number(personId);
    const d = Number(delta || 0);
    if (!pid || Math.abs(d) < 0.0001) return;
    [state.people, state.meta?.people, state.meta?.all_people].forEach((arr) => {
      if (!Array.isArray(arr)) return;
      const p = arr.find((x) => Number(x.id) === pid);
      if (p) p.balance = round2(Number(p.balance || 0) + d);
    });
    _recomputeDashboardKpisFromState();
  }

  function _applyTxDeltaOptimistic(tx, sign, allocRecord = null) {
    // sign = +1 reverses tx (on optimistic delete); sign = -1 re-applies tx (on undo restore)
    if (!tx) return {};
    const outAlloc = {};
    const recordWalletAdj = (wid, delta) => {
      const exact = allocRecord ? allocRecord[String(wid)] : null;
      const rec = _adjustWalletOptimistic(wid, delta, exact);
      if (rec) outAlloc[String(wid)] = rec;
    };
    const amt = Number(tx.amount || 0);
    if (tx.settlement_role === 'variance') {
      if (tx.paid_by_person_id) {
        if (tx.action_type === 'expense') {
          _adjustPersonOptimistic(tx.paid_by_person_id, round2(Number(tx.my_share ?? amt) * sign));
        } else if (tx.action_type === 'income') {
          _adjustPersonOptimistic(tx.paid_by_person_id, round2(-amt * sign));
        }
      }
      return outAlloc;
    }
    if (tx.action_type === 'expense') {
      const share = Number(tx.my_share ?? amt);
      if (tx.borrow_mode === 'liability_only') {
        if (tx.paid_by_person_id) _adjustPersonOptimistic(tx.paid_by_person_id, round2(share * sign));
      } else if ((tx.paid_by_type === 'wallet' || (!tx.paid_by_type && tx.wallet_id)) && tx.wallet_id) {
        recordWalletAdj(tx.wallet_id, round2(amt * sign));
        (tx.splits || []).forEach((s) => {
          _adjustPersonOptimistic(s.person_id, round2(-Number(s.share_amount || 0) * sign));
        });
      } else if ((tx.paid_by_type === 'person' || (!tx.paid_by_type && tx.paid_by_person_id)) && tx.paid_by_person_id) {
        _adjustPersonOptimistic(tx.paid_by_person_id, round2(share * sign));
      }
    } else if (tx.action_type === 'income') {
      if (tx.wallet_id) recordWalletAdj(tx.wallet_id, round2(-amt * sign));
    } else if (tx.action_type === 'transfer') {
      if (tx.from_type === 'wallet' && tx.from_id) recordWalletAdj(tx.from_id, round2(amt * sign));
      if (tx.from_type === 'person' && tx.from_id) _adjustPersonOptimistic(tx.from_id, round2(-amt * sign));
      if (tx.to_type === 'wallet' && tx.to_id) recordWalletAdj(tx.to_id, round2(-amt * sign));
      if (tx.to_type === 'person' && tx.to_id) _adjustPersonOptimistic(tx.to_id, round2(amt * sign));
    } else if (tx.action_type === 'invest_buy') {
      if (tx.wallet_id) recordWalletAdj(tx.wallet_id, round2(amt * sign));
    } else if (tx.action_type === 'invest_sell') {
      if (tx.wallet_id) recordWalletAdj(tx.wallet_id, round2(-amt * sign));
    }
    return outAlloc;
  }

  function _reconcileAnalyticsAfterOptimistic() {
    if (!state.analyticsData) return;
    if (state.analyticsData.kpis && state.dashboard?.kpis) {
      const dk = state.dashboard.kpis;
      const ak = state.analyticsData.kpis;
      ak.liquid_cash = dk.bank_cash_total;
      ak.net_worth = dk.true_net_worth;
      ak.true_net_worth = dk.true_net_worth;
      ak.owed_to_me = dk.owed_to_me;
      ak.i_owe = dk.i_owe;
      ak.net_friend_dues = dk.net_friend_dues;
      const ccWallets = (state.dashboard.wallets || []).filter((w) => w.wallet_type === 'credit_card');
      if (ccWallets.length > 0) {
        const totalOut = round2(ccWallets.reduce((s, w) => s + Math.max(0, -Number(w.balance || 0)), 0));
        const totalLim = round2(ccWallets.reduce((s, w) => s + Number(w.credit_card?.credit_limit ?? w.credit_limit ?? 0), 0));
        ak.credit_card_outstanding = totalOut;
        ak.total_credit_limit = totalLim;
        ak.credit_utilization_pct = totalLim > 0 ? round2((totalOut / totalLim) * 100) : 0;
      }
      if (state.analyticsData.spend_capacity) {
        const sc = state.analyticsData.spend_capacity;
        sc.liquid_cash = dk.bank_cash_total;
        sc.available_liquid_cash = dk.bank_cash_total;
        sc.cc_billed_due = dk.billed_card_due;
        sc.cc_unbilled_amount = dk.unbilled_card_amount;
        if (sc.waterfall?.cycle1) {
          sc.waterfall.cycle1.current_liquid_cash = dk.bank_cash_total;
          sc.waterfall.cycle1.cc_billed_due = dk.billed_card_due;
        }
        if (sc.waterfall?.cycle2) {
          sc.waterfall.cycle2.cc_unbilled_amount = dk.unbilled_card_amount;
          sc.waterfall.cycle2.total_commitments = round2(dk.unbilled_card_amount + Number(sc.bills_upcoming || sc.waterfall.cycle2.bills_upcoming || 0));
        }
      }
    }
    state.analyticsData = _reconcileAnalyticsWithPeople(state.analyticsData, state.people, { force: true });
    if (state.analyticsData.reserves_snapshot && state.reserves?.summary) {
      const rs = state.reserves.summary;
      state.analyticsData.reserves_snapshot.total_reserved = rs.total_reserved;
      state.analyticsData.reserves_snapshot.total_target = rs.total_target;
      state.analyticsData.reserves_snapshot.overall_pct = rs.overall_pct;
      state.analyticsData.reserves_snapshot.goal_count = rs.goal_count;
    }
  }

  function _reapplyPendingOperationsAfterRefresh() {
    const entries = undoQueue.getPendingEntries ? undoQueue.getPendingEntries() : [];
    if (!entries.length) return;
    entries.forEach((entry) => {
      try {
        entry.reapplyOnRefresh?.();
      } catch (_) {}
    });
  }

  function _recalcReservesSummaryOptimistic() {
    if (!state.reserves) return;
    const list = state.reserves.reserves || [];
    const total_reserved = round2(list.reduce((s, r) => s + Number(r.current_amount || 0), 0));
    const total_target = round2(list.reduce((s, r) => s + Number(r.target_amount || 0), 0));
    const overall_pct = total_target > 0 ? round2((total_reserved / total_target) * 100) : 0;
    state.reserves.summary = {
      ...state.reserves.summary,
      total_reserved,
      total_target,
      overall_pct,
      goal_count: list.length,
    };
  }

  function _syncOpenPersonModalOptimistic() {
    const modal = $('#person-modal');
    if (!modal || modal.classList.contains('hidden') || !state.openPersonModalData) return;
    const pid = Number(state.openPersonModalData.person?.id || 0);
    if (!pid) return;
    const freshPerson = (state.people || []).find((p) => Number(p.id) === pid);
    if (freshPerson) {
      state.openPersonModalData = {
        ...state.openPersonModalData,
        person: { ...state.openPersonModalData.person, balance: freshPerson.balance },
      };
    }
    openPersonModal(state.openPersonModalData);
  }

  function _reRenderAfterQueueChange() {
    _reconcileAnalyticsAfterOptimistic();
    renderHomeScreen();
    if (state.drawerWalletId) renderAccountDrawer();
    renderPeopleScreen();
    _syncOpenPersonModalOptimistic();
    renderInvestmentsScreen();
    renderReservesScreen();
    renderBillsScreen();
    renderAutoPaysSection();
    renderRecurringIncomesSection();
    renderNotificationsScreen();
    renderSettingsScreen();
    if (state.currentScreen === 'history') renderHistoryList();
    if (state.currentScreen === 'analytics') renderAnalyticsScreen();
    if (Motion.ElasticTabs?.syncAll) Motion.ElasticTabs.syncAll(false);
  }

  async function queueTransactionDelete(txId, triggerBtn) {
    const tid = Number(txId);
    const key = `tx:${tid}`;
    if (undoQueue.isPendingKey(key)) return;
    undoQueue.reserveKey?.(key);

    let tx = (state.transactions || []).find((x) => !x._isReserveEntry && Number(x.id) === tid);
    if (!tx) {
      tx = (state.drawerTxs || []).find((x) => Number(x.id) === tid);
    }
    if (!tx) {
      try {
        tx = await api(`/api/transactions/${tid}`);
      } catch (err) {
        undoQueue.releaseKey?.(key);
        showToast(err.message || 'Transaction not found', 'error');
        return;
      }
    }

    // Collect full linked settlement group (if this transaction is part of a Full Settlement pair)
    let groupTxs = [tx];
    const gid = (tx.settlement_group_id || '').trim();
    if (gid) {
      let peers = (state.transactions || []).filter((x) => !x._isReserveEntry && x.settlement_group_id === gid);
      if (Array.isArray(tx.linked_transactions) && tx.linked_transactions.length >= peers.length) {
        peers = tx.linked_transactions;
      }
      if (peers.length < 2) {
        try {
          const fullTx = await api(`/api/transactions/${tid}`);
          if (Array.isArray(fullTx.linked_transactions) && fullTx.linked_transactions.length) {
            peers = fullTx.linked_transactions;
          }
        } catch (_) {}
      }
      if (peers.length > 0) {
        const seen = new Set();
        groupTxs = [];
        peers.forEach((p) => {
          const pidNum = Number(p.id);
          if (!seen.has(pidNum)) {
            seen.add(pidNum);
            groupTxs.push(p);
          }
        });
      }
    }

    const groupKeys = groupTxs.map((x) => `tx:${Number(x.id)}`);
    if (groupKeys.some((k) => k !== key && undoQueue.isPendingKey(k))) {
      undoQueue.releaseKey?.(key);
      return;
    }
    groupKeys.forEach((k) => undoQueue.reserveKey?.(k));

    const exitNodes = new Set();
    if (triggerBtn) {
      const primaryRow = triggerBtn.closest('[data-undo-key]');
      if (primaryRow) exitNodes.add(primaryRow);
    }
    groupKeys.forEach((k) => {
      document.querySelectorAll(`[data-undo-key="${CSS.escape(k)}"]`).forEach((n) => exitNodes.add(n));
    });
    if (exitNodes.size > 0) {
      await Promise.all(Array.from(exitNodes).map((n) => undoQueue.animateItemExit(n)));
    }

    // Re-find indices after awaiting exit animation (handles concurrent deletions safely)
    const snapItems = groupTxs.map((item) => {
      const itemId = Number(item.id);
      const origHistIdx = (state.transactions || []).findIndex((x) => !x._isReserveEntry && Number(x.id) === itemId);
      const origDrawerIdx = (state.drawerTxs || []).findIndex((x) => Number(x.id) === itemId);
      const origSilverIdx = (state.investments?.silver_logs || []).findIndex((x) => Number(x.id) === itemId);
      const origSilverLog = origSilverIdx >= 0 ? _cloneVal(state.investments.silver_logs[origSilverIdx]) : null;
      const origInvTradeIdx = (state.invTrades || []).findIndex((x) => Number(x.id) === itemId);
      const origInvTrade = origInvTradeIdx >= 0 ? _cloneVal(state.invTrades[origInvTradeIdx]) : null;
      return {
        id: itemId,
        snap: _cloneVal(item),
        origHistIdx,
        origDrawerIdx,
        origSilverIdx,
        origSilverLog,
        origInvTradeIdx,
        origInvTrade,
        ccAllocRecord: null,
      };
    });

    const removeFromLists = () => {
      snapItems.forEach((it) => {
        const hi = (state.transactions || []).findIndex((x) => !x._isReserveEntry && Number(x.id) === it.id);
        if (hi >= 0) state.transactions.splice(hi, 1);
        const di = (state.drawerTxs || []).findIndex((x) => Number(x.id) === it.id);
        if (di >= 0) state.drawerTxs.splice(di, 1);
        const si = (state.investments?.silver_logs || []).findIndex((x) => Number(x.id) === it.id);
        if (si >= 0) state.investments.silver_logs.splice(si, 1);
        const ii = (state.invTrades || []).findIndex((x) => Number(x.id) === it.id);
        if (ii >= 0) state.invTrades.splice(ii, 1);
      });
    };

    const reverseAllOptimistic = () => {
      snapItems.forEach((it) => {
        it.ccAllocRecord = _applyTxDeltaOptimistic(it.snap, +1);
      });
    };

    removeFromLists();
    reverseAllOptimistic();
    state.analyticsCache = {};
    _reRenderAfterQueueChange();

    const doRestore = async () => {
      const sortedHist = [...snapItems].filter((it) => it.origHistIdx >= 0).sort((a, b) => a.origHistIdx - b.origHistIdx);
      sortedHist.forEach((it) => {
        if (!(state.transactions || []).some((x) => !x._isReserveEntry && Number(x.id) === it.id)) {
          state.transactions.splice(Math.min(it.origHistIdx, state.transactions.length), 0, _cloneVal(it.snap));
        }
      });
      const sortedDrawer = [...snapItems].filter((it) => it.origDrawerIdx >= 0).sort((a, b) => a.origDrawerIdx - b.origDrawerIdx);
      sortedDrawer.forEach((it) => {
        if (!(state.drawerTxs || []).some((x) => Number(x.id) === it.id)) {
          state.drawerTxs.splice(Math.min(it.origDrawerIdx, state.drawerTxs.length), 0, _cloneVal(it.snap));
        }
      });
      snapItems.forEach((it) => {
        if (it.origSilverLog && state.investments?.silver_logs) {
          if (!state.investments.silver_logs.some((x) => Number(x.id) === it.id)) {
            state.investments.silver_logs.splice(Math.min(it.origSilverIdx, state.investments.silver_logs.length), 0, _cloneVal(it.origSilverLog));
          }
        }
        if (it.origInvTrade && state.invTrades) {
          if (!state.invTrades.some((x) => Number(x.id) === it.id)) {
            state.invTrades.splice(Math.min(it.origInvTradeIdx, state.invTrades.length), 0, _cloneVal(it.origInvTrade));
          }
        }
        _applyTxDeltaOptimistic(it.snap, -1, it.ccAllocRecord);
      });
      state.analyticsCache = {};
      _reRenderAfterQueueChange();
    };

    const meta = tx.settlement_meta || snapItems.find((s) => s.snap.settlement_meta)?.snap.settlement_meta;
    const lbl = groupTxs.length > 1 && meta
      ? `Full settlement (${meta.person_name || 'linked'})`
      : (tx.note || tx.category_name || tx.asset_name || fmtINR(tx.amount));
    undoQueue.enqueueDelete({
      id: tid,
      itemKey: key,
      itemKeys: groupKeys,
      label: lbl,
      snapshot: snapItems[0].snap,
      originalIndex: Math.max(0, snapItems[0].origHistIdx),
      reapplyOnRefresh: () => {
        removeFromLists();
        reverseAllOptimistic();
      },
      restoreFn: doRestore,
      onCommitError: async (err) => {
        await doRestore();
        showToast(err?.message || 'Could not delete transaction', 'error');
      },
      commitFn: async () => {
        await api(`/api/transactions/${tid}`, { method: 'DELETE' });
        if (state.openPersonModalData?.entries) {
          const deletedSet = new Set(snapItems.map((it) => it.id));
          state.openPersonModalData.entries = state.openPersonModalData.entries.filter((en) => !deletedSet.has(Number(en.id)));
        }
      },
      keepaliveCommitFn: () => {
        fetch(`/api/transactions/${tid}`, { method: 'DELETE', credentials: 'same-origin', keepalive: true }).catch(() => {});
      },
      onAfterCommit: async (empty) => {
        if (empty && !$('#app-shell').classList.contains('hidden')) {
          await refreshAll({ fresh: true }).catch(() => {});
          if (state.openPersonModalData?.person?.id && !$('#person-modal')?.classList.contains('hidden')) {
            try {
              const freshLedger = await api(`/api/people/${state.openPersonModalData.person.id}/ledger`);
              openPersonModal(freshLedger);
            } catch (_) {}
          }
        }
      },
    });
  }

  function showLockScreen() {
    undoQueue.resetAll?.();
    closeAccountDrawer({ immediate: true });
    $('#app-shell').classList.add('hidden');
    $('#lock-screen').classList.remove('hidden');
    $('#default-pin-hint').classList.toggle('hidden', state.defaultPinChanged);
    const lockWarnEl = $('#lock-storage-warning');
    if (lockWarnEl) {
      if (state.storage?.mode === 'blob_suspended') {
        lockWarnEl.innerHTML = '<strong>Vercel Blob Store Suspended:</strong> Cloud database could not be downloaded (HTTP 403), so this instance booted on temporary defaults (<span class="font-mono font-bold">admin / 1234</span>). Your saved data stays in Vercel Blob until the store is unsuspended in Vercel Storage.';
        lockWarnEl.classList.remove('hidden');
      } else {
        lockWarnEl.classList.add('hidden');
      }
    }
    $('#login-error').classList.add('hidden');
    const uidInput = $('#login-user-id');
    const pwdInput = $('#login-password');
    pwdInput.value = '';
    setTimeout(() => (uidInput.value ? pwdInput : uidInput).focus(), 50);
  }

  function showAppShell() {
    $('#lock-screen').classList.add('hidden');
    $('#app-shell').classList.remove('hidden');
    _syncNavStates(state.currentScreen || 'home');
    Motion.ElasticTabs?.syncAll(false);
  }

  async function initAuth() {
    try {
      const status = await api('/api/auth/status');
      state.lockEnabled = status.lock_enabled;
      state.defaultPinChanged = status.default_pin_changed;
      state.storage = status.storage || null;
      if (status.user_id) state.userId = status.user_id;
      applyTheme(status.theme || state.theme);
      applyPrivacyBlur(status.privacy_blur);

      if (!status.authenticated) {
        showLockScreen();
      } else {
        showAppShell();
        await refreshAll({ fresh: true });
      }
    } catch (err) {
      showLockScreen();
    }
  }

  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('#login-error');
    errEl.classList.add('hidden');
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          user_id: $('#login-user-id').value.trim(),
          password: $('#login-password').value,
          remember: $('#login-remember').checked,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        errEl.textContent = data.detail || 'Invalid User ID or password';
        errEl.classList.remove('hidden');
        return;
      }
      if (data.user_id) state.userId = data.user_id;
      state.defaultPinChanged = Boolean(data.default_pin_changed);
      showAppShell();
      await refreshAll({ fresh: true });
    } catch (err) {
      errEl.textContent = 'Connection failed';
      errEl.classList.remove('hidden');
    }
  });

  async function lockAppNow() {
    undoQueue.flushAll?.();
    await fetch('/api/auth/lock', { method: 'POST', credentials: 'same-origin' });
    showLockScreen();
  }

  $('#header-lock-btn').addEventListener('click', lockAppNow);
  $('#settings-lock-now-btn').addEventListener('click', lockAppNow);

  $('#pin-warning-pill').addEventListener('click', () => {
    state.settingsPanel = 'profile';
    navigateTo('settings');
  });

  function closeNotifPopover() {
    const pop = $('#header-notif-popover');
    if (Motion.OriginPopover) {
      Motion.OriginPopover.close(pop);
    } else {
      pop?.classList.add('hidden');
    }
  }

  $('#header-notif-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    const pop = $('#header-notif-popover');
    const btn = $('#header-notif-btn');
    if (!pop) {
      navigateTo('notifications');
      return;
    }
    if (Motion.OriginPopover) {
      const opened = Motion.OriginPopover.toggle(pop, btn, { origin: 'top right' });
      if (opened) {
        renderNotificationsScreen();
        Motion.ElasticTabs?.syncAll(false);
      }
    } else {
      const willOpen = pop.classList.contains('hidden');
      pop.classList.toggle('hidden', !willOpen);
      if (willOpen) {
        renderNotificationsScreen();
        Motion.ElasticTabs?.syncAll(false);
      }
    }
  });
  $('#pop-notif-close-btn')?.addEventListener('click', closeNotifPopover);
  $('#pop-notif-expand-btn')?.addEventListener('click', () => {
    closeNotifPopover();
    navigateTo('notifications');
  });

  // Wire global tactile motion modules
  Motion.OriginPopover?.init();
  Motion.SquashToggle?.init();
  Motion.HoldToConfirmButton?.init();

  const headerSearchCtrl = Motion.ExpandableSearch?.init({
    wrap: $('#header-search-wrap'),
    shell: $('#header-search-shell'),
    triggerBtn: $('#header-search-trigger'),
    input: $('#header-quick-search'),
    clearBtn: $('#header-search-clear'),
    expandedWidth: 284,
    collapsedWidth: 46,
    onQueryChange: (val) => {
      const hs = $('#hist-search');
      if (hs) hs.value = val;
      if (state.currentScreen === 'history') loadHistory();
    },
    onSubmit: (val) => {
      const hs = $('#hist-search');
      if (hs) hs.value = val;
      navigateTo('history');
    },
  });

  let _remMode = 'wallet';
  function _mountElasticTabBars() {
    if (!Motion.ElasticTabs) return;
    Motion.ElasticTabs.mount($('#top-nav-tabs'), {
      selector: '.nav-btn',
      pillClass: 'fl-elastic-pill-contrast',
      isActive: (b) => b.dataset.nav === state.currentScreen,
    });
    Motion.ElasticTabs.mount($('#qa-tabs'), {
      selector: '.qa-tab-btn',
      pillClass: 'fl-elastic-pill-accent',
      isActive: (b) => b.dataset.qaTab === state.qaTab,
    });
    Motion.ElasticTabs.mount($('#people-view-tabs'), {
      selector: '.people-view-btn',
      pillClass: 'fl-elastic-pill-accent',
      isActive: (b) => b.dataset.peopleView === state.peopleView,
    });
    Motion.ElasticTabs.mount($('#inv-subtabs'), {
      selector: '.inv-tab-btn',
      pillClass: 'fl-elastic-pill-accent',
      isActive: (b) => b.dataset.invTab === state.invTab,
    });
    Motion.ElasticTabs.mount($('#reserves-filter-bar'), {
      selector: '.res-filter-btn',
      pillClass: 'fl-elastic-pill-accent',
      isActive: (b) => b.dataset.resFilter === (state.resFilter || 'all'),
    });
    Motion.ElasticTabs.mount($('#an-timeframe-filters'), {
      selector: '.an-tf-btn',
      pillClass: 'fl-elastic-pill-accent',
      isActive: (b) => b.dataset.anTimeframe === state.analyticsTimeframe,
    });
    Motion.ElasticTabs.mount($('#an-subtab-bar'), {
      selector: '.an-subtab-btn',
      pillClass: 'fl-elastic-pill-accent',
      isActive: (b) => b.dataset.anSubtab === state.analyticsSubTab,
    });
    Motion.ElasticTabs.mount($('#an-rhythm-bar'), {
      selector: '.an-rhythm-btn',
      pillClass: 'fl-elastic-pill-accent',
      isActive: (b) => b.dataset.anRhythm === (state.analyticsRhythm || 'weekday'),
    });
    Motion.ElasticTabs.mount($('#bills-subtab-bar'), {
      selector: '.bills-subtab-btn',
      pillClass: 'fl-elastic-pill-accent',
      isActive: (b) => b.dataset.billsSubtab === (state.billsSubTab || 'overview'),
    });
    Motion.ElasticTabs.mount($('#bills-hist-filter-bar'), {
      selector: '.bills-hist-filter-btn',
      pillClass: 'fl-elastic-pill-accent',
      isActive: (b) => b.dataset.billsHistFilter === (state.billsHistoryFilter || 'all'),
    });
    Motion.ElasticTabs.mount($('#hist-quick-actions'), {
      selector: '.hist-quick-filter-btn',
      pillClass: 'fl-elastic-pill-accent',
      isActive: (b) => (b.dataset.histQuickAction || '') === ($('#hist-filter-action')?.value || ''),
    });
    Motion.ElasticTabs.mount($('#pop-notif-filters'), {
      selector: '.notif-filter-btn',
      pillClass: 'fl-elastic-pill-accent',
      isActive: (b) => b.dataset.notifFilter === state.notifFilter,
    });
    Motion.ElasticTabs.mount($('#notif-filters'), {
      selector: '.notif-filter-btn',
      pillClass: 'fl-elastic-pill-accent',
      isActive: (b) => b.dataset.notifFilter === state.notifFilter,
    });
    Motion.ElasticTabs.mount($('#theme-selector'), {
      selector: '.theme-opt-btn',
      pillClass: 'fl-elastic-pill-accent',
      isActive: (b) => b.dataset.themeVal === state.theme,
    });
    Motion.ElasticTabs.mount($('#rem-mode-pills'), {
      selector: 'button',
      pillClass: 'fl-elastic-pill-accent',
      isActive: (b) => {
        const wallets = _reserveBankCashWallets();
        const useWallet = _remMode === 'wallet' && wallets.length > 0;
        return useWallet ? b.id === 'rem-mode-wallet-btn' : b.id === 'rem-mode-iso-btn';
      },
    });
    Motion.ElasticTabs.mount($('#acct-drawer-tabs'), {
      selector: '.drawer-tab-btn',
      pillClass: 'fl-elastic-pill-contrast',
      isActive: (b) => b.dataset.drawerTab === (state.drawerTab || 'details'),
    });
  }
  _mountElasticTabBars();

  $('#header-privacy-btn').addEventListener('click', async () => {
    const next = !state.privacyBlur;
    applyPrivacyBlur(next);
    try {
      await api('/api/settings/preferences', { method: 'PATCH', body: { privacy_blur: next } });
    } catch (_) {}
  });

  // -------------------------------------------------------------------------
  // Navigation
  // -------------------------------------------------------------------------
  const SCREEN_TITLES = {
    home: 'Home & Quick Add',
    analytics: 'Analytics & Insights',
    people: 'People & Friend Dues',
    investments: 'Investments Portfolio',
    reserves: 'Savings & Reserves',
    bills: 'Recurring Bills & Dues',
    notifications: 'Notifications & Alerts',
    history: 'Transaction History',
    settings: 'Settings & Backup',
  };

  function _syncNavStates(screen) {
    $('#page-title').textContent = SCREEN_TITLES[screen] || 'FinLedger';

    $$('.screen-section').forEach((sec) => {
      sec.classList.toggle('hidden', sec.id !== `screen-${screen}`);
    });

    $$('.nav-btn').forEach((btn) => {
      const active = btn.dataset.nav === screen;
      btn.className = active
        ? 'nav-btn h-full flex items-center px-3 xl:px-4 rounded-full text-xs xl:text-[13px] font-semibold whitespace-nowrap bg-[var(--pill-active-bg)] text-[var(--pill-active-text)] shadow-sm transition'
        : 'nav-btn h-full flex items-center px-3 xl:px-4 rounded-full text-xs xl:text-[13px] font-semibold whitespace-nowrap text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-row-hover)] transition';
    });

    $$('.nav-rail-btn').forEach((btn) => {
      const active = btn.dataset.nav === screen;
      btn.className = active
        ? 'nav-rail-btn rail-tip-btn w-10 h-10 rounded-full flex items-center justify-center bg-[var(--pill-active-bg)] text-[var(--pill-active-text)] shadow-md transition'
        : 'nav-rail-btn rail-tip-btn w-10 h-10 rounded-full flex items-center justify-center text-[var(--text-muted)] hover:bg-[var(--bg-row-hover)] hover:text-[var(--text-primary)] transition';
    });

    $$('.nav-btn-mobile').forEach((btn) => {
      const active = btn.dataset.nav === screen;
      btn.className = active
        ? 'nav-btn-mobile flex flex-col items-center justify-center py-2 text-[10px] font-semibold text-[var(--accent)]'
        : 'nav-btn-mobile flex flex-col items-center justify-center py-2 text-[10px] font-medium text-[var(--text-muted)]';
    });
  }

  function navigateTo(screen, opts = {}) {
    state.currentScreen = screen;
    _syncNavStates(screen);

    if (screen === 'analytics') loadAnalyticsScreen(state.analyticsTimeframe);
    if (screen === 'history') loadHistory();
    if (screen === 'people') renderPeopleScreen();
    if (screen === 'investments') renderInvestmentsScreen();
    if (screen === 'reserves') renderReservesScreen();
    if (screen === 'bills') {
      renderBillsScreen();
      renderAutoPaysSection();
      renderRecurringIncomesSection();
    }
    if (screen === 'notifications') renderNotificationsScreen();
    if (screen === 'settings') renderSettingsScreen();
    Motion.ElasticTabs?.syncAll(false);
    window.FinOpticalGlass?.sync?.();
    if (!opts.skipScroll) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  $$('[data-nav]').forEach((btn) =>
    btn.addEventListener('click', () => {
      if (btn.dataset.nav === 'settings' && state.currentScreen === 'settings' && state.settingsPanel) {
        state.settingsPanel = null;
      } else if (btn.dataset.nav === 'settings' && state.currentScreen !== 'settings') {
        state.settingsPanel = null;
      }
      navigateTo(btn.dataset.nav);
    })
  );
  $$('[data-nav-link]').forEach((btn) =>
    btn.addEventListener('click', () => {
      if (btn.dataset.navLink === 'settings') {
        state.settingsPanel = 'wallets';
      }
      navigateTo(btn.dataset.navLink);
    })
  );

  // -------------------------------------------------------------------------
  // Data Refresh
  // -------------------------------------------------------------------------
  // LocalStorage + In-Flight Race Guard for People Cycle Statuses (Confirmed/Potential & This Cycle/Deferred)
  const _pendingCycleWrites = {};
  let _cycleWriteSeq = 0;
  let _cycleRefreshTimer = null;

  function _cyclePrefsKey() {
    return `pf_person_cycle_prefs_v1_${state.userId || 'admin'}`;
  }

  function _readLocalCyclePrefs() {
    try {
      const raw = localStorage.getItem(_cyclePrefsKey());
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function _writeLocalCyclePref(pid, field, val) {
    try {
      const prefs = _readLocalCyclePrefs();
      const k = String(pid);
      prefs[k] = { ...(prefs[k] || {}), [field]: val, updatedAt: Date.now() };
      localStorage.setItem(_cyclePrefsKey(), JSON.stringify(prefs));
    } catch (_) {}
  }

  function _mergePeopleWithCycleState(serverPeople) {
    const localPrefs = _readLocalCyclePrefs();
    const isVolatileCloud =
      state.storage?.persistent === '0' ||
      state.storage?.mode === 'blob_suspended' ||
      state.storage?.mode === 'ephemeral_sqlite';
    const now = Date.now();
    return (Array.isArray(serverPeople) ? serverPeople : []).map((p) => {
      const pid = String(p.id);
      const pending = _pendingCycleWrites[pid] || {};
      const pref = localPrefs[pid] || {};
      const freshLocal = Number(pref.updatedAt || 0) > 0 && (now - Number(pref.updatedAt || 0)) < 60000;
      let rec = (p.receivable_status || 'potential') === 'confirmed' ? 'confirmed' : 'potential';
      let pay = (p.payable_status || 'current_cycle') === 'deferred' ? 'deferred' : 'current_cycle';
      if (pending.receivable_status) {
        rec = pending.receivable_status.val;
      } else if ((isVolatileCloud || freshLocal) && (pref.receivable_status === 'confirmed' || pref.receivable_status === 'potential')) {
        rec = pref.receivable_status;
      }
      if (pending.payable_status) {
        pay = pending.payable_status.val;
      } else if ((isVolatileCloud || freshLocal) && (pref.payable_status === 'current_cycle' || pref.payable_status === 'deferred')) {
        pay = pref.payable_status;
      }
      return { ...p, receivable_status: rec, payable_status: pay };
    });
  }

  async function refreshAll(opts = {}) {
    const reqOpts = opts.fresh ? { headers: { 'X-Sync-Fresh': '1' } } : {};
    const [meta, dashboard, investments, people, reserves, bills, autopays, recIncomes, notifications, recentTxs] = await Promise.all([
      api('/api/meta', reqOpts),
      api('/api/dashboard', reqOpts),
      api('/api/investments', reqOpts),
      api('/api/people', reqOpts),
      api('/api/reserves', reqOpts).catch((err) => {
        if (err && err.message === 'Authentication required') throw err;
        showToast('Restart app server (start_app.bat) to enable Savings & Reserves backend', 'info');
        return { summary: { total_reserved: 0, total_target: 0, overall_pct: 0, goal_count: 0 }, reserves: [], entries: [] };
      }),
      api('/api/bills', reqOpts).catch((err) => {
        if (err && err.message === 'Authentication required') throw err;
        return { summary: { active_count: 0, paused_count: 0, overdue_count: 0, due_count: 0, pending_count: 0, upcoming_count: 0, paid_count: 0, total_due_now: 0, upcoming_total: 0, total_monthly_commitment: 0 }, bills: [], recent_payments: [] };
      }),
      api('/api/autopays', reqOpts).catch((err) => {
        if (err && err.message === 'Authentication required') throw err;
        return { summary: { now_ist: '', active_count: 0, paused_count: 0, cancelled_count: 0, completed_count: 0, monthly_autopay_total: 0 }, autopays: [], recent_executions: [] };
      }),
      api('/api/recurring-incomes', reqOpts).catch((err) => {
        if (err && err.message === 'Authentication required') throw err;
        return { summary: { now_ist: '', active_count: 0, paused_count: 0, cancelled_count: 0, completed_count: 0, monthly_recurring_income_total: 0 }, recurring_incomes: [], recent_executions: [] };
      }),
      api('/api/notifications', reqOpts).catch((err) => {
        if (err && err.message === 'Authentication required') throw err;
        return { now_ist: '', unread_count: 0, notifications: [] };
      }),
      api('/api/transactions?limit=400', reqOpts).catch(() => []),
    ]);
    state.meta = meta;
    state.dashboard = dashboard;
    state.investments = investments;
    state.invTrades = (Array.isArray(recentTxs) ? recentTxs : []).filter(
      (t) => t.action_type === 'invest_buy' || t.action_type === 'invest_sell'
    );
    const prefs = meta.preferences || {};
    if (meta.storage) state.storage = meta.storage;
    state.userId = prefs.user_id || state.userId || 'admin';
    state.people = _mergePeopleWithCycleState(people);
    state.reserves = reserves;
    state.bills = bills;
    state.autopays = autopays;
    state.recurringIncomes = recIncomes;
    state.notifications = notifications;
    state.analyticsCache = {};
    _reapplyPendingOperationsAfterRefresh();

    const unread = Number(notifications?.unread_count ?? dashboard?.unread_notifications ?? 0);
    const hdrBadge = $('#header-notif-badge');
    if (hdrBadge) {
      hdrBadge.textContent = unread > 99 ? '99+' : String(unread);
      hdrBadge.classList.toggle('hidden', unread <= 0);
    }

    state.lockEnabled = Boolean(prefs.lock_enabled);
    state.defaultPinChanged = Boolean(prefs.default_pin_changed);
    applyTheme(prefs.theme || 'dark');
    applyPrivacyBlur(prefs.privacy_blur);

    const railAv = $('#rail-avatar-char');
    if (railAv) railAv.textContent = String(state.userId || 'A').charAt(0).toUpperCase();
    $('#pin-warning-pill').classList.toggle('hidden', state.defaultPinChanged);

    renderHomeScreen();
    if (state.drawerWalletId) renderAccountDrawer();
    renderPeopleScreen();
    renderInvestmentsScreen();
    renderReservesScreen();
    renderBillsScreen();
    renderAutoPaysSection();
    renderRecurringIncomesSection();
    renderNotificationsScreen();
    renderSettingsScreen();
    populateHistoryFilters();
    if (state.currentScreen === 'analytics') {
      await loadAnalyticsScreen(state.analyticsTimeframe, { force: true });
    }
    if (state.currentScreen === 'history') {
      await loadHistory();
    }
    Motion.ElasticTabs?.syncAll(false);
  }

  // -------------------------------------------------------------------------
  // SCREEN 1: HOME (KPIs, Wallets, Quick-Add Form, Charts)
  // -------------------------------------------------------------------------
  function fmtShortDate(iso) {
    if (!iso) return '';
    const [y, m, d] = iso.split('-').map(Number);
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return `${String(d).padStart(2, '0')} ${months[(m || 1) - 1] || ''}`;
  }

  function renderHomeScreen() {
    const { kpis, wallets, card_reminders = [], bill_reminders = [], bills_summary = {} } = state.dashboard;
    const upcomingBills = (state.bills?.bills || []).filter((b) => b.status === 'upcoming');
    const dueCount = card_reminders.length + bill_reminders.length;

    const remEl = $('#home-cc-reminders');
    state.billsDeckInst?.destroy?.();
    state.billsDeckInst = null;

    remEl.classList.remove('hidden');
    const totalCardDue = round2(card_reminders.reduce((s, c) => s + Number(c.billed_due || 0), 0));
    const totalRecDue = round2(bill_reminders.reduce((s, b) => s + Number(b.amount || 0), 0));
    const unifiedDue = round2(totalCardDue + totalRecDue);

    if (dueCount <= 1) state.billsDeckExpanded = false;
    state.billsDeckIdx = dueCount > 0 ? Math.max(0, Math.min(state.billsDeckIdx, dueCount - 1)) : 0;

    const navBtnsHtml =
      dueCount > 1
        ? `<div class="inline-flex items-center gap-1 shrink-0">
            <button type="button" data-deck-prev="1" data-squash-toggle="1" aria-label="Previous bill" title="Previous bill"
              class="w-8 h-8 rounded-full optical-glass-control glass-btn-ghost flex items-center justify-center transition">
              <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M15 19l-7-7 7-7"/></svg>
            </button>
            <button type="button" data-deck-expand="1" data-squash-toggle="1" aria-label="Expand all bills" aria-expanded="false" title="Expand all bills"
              class="w-8 h-8 rounded-full optical-glass-control glass-btn-ghost flex items-center justify-center transition">
              <svg class="bills-deck-chevron w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7"/></svg>
            </button>
            <button type="button" data-deck-next="1" data-squash-toggle="1" aria-label="Next bill" title="Next bill"
              class="w-8 h-8 rounded-full optical-glass-control glass-btn-ghost flex items-center justify-center transition">
              <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/></svg>
            </button>
          </div>`
        : '';

    const ccHtml = card_reminders
      .map((c) => {
        const urgent = c.reminder_level === 'overdue' || c.reminder_level === 'due_today';
        const soon = c.reminder_level === 'due_soon';
        const tintCls = urgent
          ? 'bills-deck-card-tint-neg text-[var(--neg-text)]'
          : soon
          ? 'bills-deck-card-tint-warn text-[var(--warn-text)]'
          : 'bills-deck-card-tint-accent text-[var(--text-primary)]';
        const btnCls = urgent
          ? 'glass-btn-rose'
          : soon
          ? 'bg-[var(--warn-soft)] hover:bg-[var(--warn-soft)] border border-[var(--warn-border)] text-[var(--warn-text)]'
          : 'glass-btn-primary';
        return `
          <div data-deck-card="cc:${c.wallet_id}" class="bills-deck-card ${tintCls} p-4">
            <div class="bills-deck-content flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div class="space-y-0.5 min-w-0">
                <div class="text-xs sm:text-sm font-bold flex flex-wrap items-center gap-2">
                  <span>Credit Card Due: ${esc(c.name)}</span>
                  <span class="px-2.5 py-0.5 rounded-full bg-[var(--bg-well)] border border-[var(--border-strong)] text-[11px] font-bold">Billed Due: ${moneySpan(c.billed_due)}</span>
                </div>
                <div class="text-xs opacity-90">${esc(c.reminder_text)} • Unbilled (next bill ${esc(fmtShortDate(c.next_bill_date))}): ${moneySpan(c.unbilled_amount)}</div>
              </div>
              <div class="flex items-center gap-2 shrink-0 flex-wrap sm:flex-nowrap">
                <button type="button" data-pay-card="${c.wallet_id}" data-pay-amount="${c.billed_due.toFixed(2)}" data-pay-kind="billed"
                  class="px-3.5 py-2 rounded-xl text-xs font-semibold shrink-0 transition ${btnCls}">
                  Pay Billed Due →
                </button>
                ${navBtnsHtml}
              </div>
            </div>
          </div>`;
      })
      .join('');

    const billHtml = bill_reminders
      .map((b) => {
        const isOverdue = b.status === 'overdue';
        const isDueToday = b.days_until_due === 0;
        const tintCls = isOverdue
          ? 'bills-deck-card-tint-neg text-[var(--neg-text)]'
          : isDueToday
          ? 'bills-deck-card-tint-warn text-[var(--warn-text)]'
          : 'bills-deck-card-tint-accent text-[var(--text-primary)]';
        const badgeCls = isOverdue
          ? 'bg-[var(--neg-soft)] border border-[var(--neg-border)] text-[var(--neg-text)]'
          : isDueToday
          ? 'bg-[var(--warn-soft)] border border-[var(--warn-border)] text-[var(--warn-text)]'
          : 'glass-pill-active';
        const btnCls = isOverdue ? 'glass-btn-rose' : 'glass-btn-emerald';
        return `
          <div data-deck-card="bill:${b.id}" class="bills-deck-card ${tintCls} p-4">
            <div class="bills-deck-content flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div class="space-y-0.5 min-w-0">
                <div class="text-xs sm:text-sm font-bold flex flex-wrap items-center gap-2">
                  <span>Monthly Bill: ${esc(b.name)}</span>
                  <span class="px-2.5 py-0.5 rounded-full bg-[var(--bg-well)] border border-[var(--border-strong)] text-[11px] font-bold">${moneySpan(b.amount)}</span>
                  <span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${badgeCls}">${esc(b.status_badge)}</span>
                </div>
                <div class="text-xs opacity-90">${esc(b.status_text)}${b.default_wallet_name ? ` • Default: ${esc(b.default_wallet_name)}` : ''}</div>
              </div>
              <div class="flex items-center gap-2 shrink-0 flex-wrap sm:flex-nowrap">
                <button type="button" data-bill-pay="${b.id}"
                  class="px-3.5 py-2 rounded-xl text-xs font-semibold shrink-0 transition ${btnCls}">
                  Pay Now →
                </button>
                ${navBtnsHtml}
              </div>
            </div>
          </div>`;
      })
      .join('');

    const upcomingBanner = upcomingBills.length > 0
      ? `<div class="glass-subcard px-3 py-2 rounded-[20px] flex flex-wrap items-center justify-between gap-2 text-xs">
          <div class="flex flex-wrap items-center gap-2 min-w-0">
            <span class="px-2 py-0.5 rounded-full glass-pill-active text-[10px] font-bold">Upcoming Bills (${upcomingBills.length})</span>
            <span class="text-[var(--text-secondary)] truncate">
              ${upcomingBills.slice(0, 3).map((b) => `${esc(b.name)} ${fmtINR(b.amount)} (Due ${esc(fmtShortDate(b.due_date))})`).join(' • ')}${upcomingBills.length > 3 ? ` +${upcomingBills.length - 3} more` : ''}
            </span>
          </div>
          <button type="button" data-open-bills-tab="1" class="text-[11px] font-semibold text-[var(--accent)] hover:underline shrink-0">View All →</button>
        </div>`
      : '';

    const emptyDeckCard = dueCount === 0 && upcomingBills.length === 0
      ? `<div class="glass-card rounded-[24px] px-4 py-3 flex items-center justify-between gap-3">
          <div class="flex items-center gap-2.5 text-xs sm:text-sm font-medium text-[var(--text-secondary)]">
            <span class="w-2.5 h-2.5 rounded-full bg-[var(--pos)] shrink-0"></span>
            <span>All caught up — no upcoming or due bills right now.</span>
          </div>
          <button type="button" data-open-bills-tab="1" class="text-xs font-semibold text-[var(--accent)] hover:underline shrink-0">Schedule Bill →</button>
        </div>`
      : '';

    const headerBar = `
      <div id="bills-deck-header" class="flex flex-wrap items-center justify-between gap-2 px-1">
        <div class="flex flex-wrap items-center gap-2">
          <h3 class="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">Upcoming &amp; Due Bills</h3>
          ${unifiedDue > 0 ? `<span class="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[var(--neg-soft)] border border-[var(--neg-border)] text-[var(--neg-text)] tabular-nums">Total Due Now: ${moneySpan(unifiedDue)}</span>` : ''}
          <span id="bills-deck-pos" class="${dueCount > 1 ? '' : 'hidden'} text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[var(--bg-well)] border border-[var(--border-hairline-color)] text-[var(--text-secondary)] tabular-nums">${state.billsDeckIdx + 1} / ${dueCount}</span>
          ${bills_summary?.upcoming_count > 0 ? `<span class="text-[11px] font-medium text-[var(--text-muted)]">Upcoming: ${moneySpan(bills_summary.upcoming_total)}</span>` : ''}
        </div>
        <button type="button" data-open-bills-tab="1" class="text-xs text-[var(--accent)] font-semibold hover:underline">Manage Recurring Bills →</button>
      </div>`;

    const deckStageHtml = dueCount > 0
      ? `<div id="bills-deck-stage" class="relative" tabindex="0" aria-label="Upcoming and due bills deck">${ccHtml}${billHtml}</div>`
      : '';

    remEl.innerHTML = `${headerBar}${deckStageHtml}${emptyDeckCard}${upcomingBanner}`;

    if (dueCount > 0 && Motion.StackedCardDeck) {
      state.billsDeckInst = Motion.StackedCardDeck.create($('#bills-deck-stage'), {
        initialIndex: state.billsDeckIdx,
        initialExpanded: state.billsDeckExpanded,
        positionEl: $('#bills-deck-pos'),
        onChange: ({ activeIndex, expanded }) => {
          state.billsDeckIdx = activeIndex;
          state.billsDeckExpanded = expanded;
        },
      });
    }

    const ccSub =
      kpis.billed_card_due > 0 || kpis.unbilled_card_amount > 0
        ? `Billed ₹${kpis.billed_card_due.toFixed(0)} • Unbilled ₹${kpis.unbilled_card_amount.toFixed(0)}`
        : 'Zero dues';

    const kpiCards = [
      {
        label: 'Total Bank & Cash',
        val: kpis.bank_cash_total,
        sub: 'Liquid accounts',
        cls: 'text-[var(--text-primary)]',
      },
      {
        label: 'Axis Card Due',
        val: kpis.axis_card_due,
        sub: ccSub,
        cls: kpis.axis_card_due > 0 ? 'text-[var(--neg-text)]' : 'text-[var(--pos-text)]',
      },
      {
        label: 'Net Friend Dues',
        val: kpis.net_friend_dues,
        withSign: true,
        sub: `Owed ₹${kpis.owed_to_me.toFixed(0)} − Owe ₹${kpis.i_owe.toFixed(0)}`,
        navTarget: 'people',
        cls:
          kpis.net_friend_dues > 0.005
            ? 'text-[var(--pos-text)]'
            : kpis.net_friend_dues < -0.005
            ? 'text-[var(--neg-text)]'
            : 'text-[var(--text-primary)]',
      },
      {
        label: 'Investment Value',
        val: kpis.total_investment_value,
        sub: `Cost ${fmtINR(kpis.total_investment_cost)}`,
        navTarget: 'investments',
        cls: 'text-[var(--accent)]',
      },
      {
        label: 'True Net Worth',
        val: kpis.true_net_worth,
        sub: 'Assets − Liabilities',
        highlight: true,
        cls: 'text-[var(--text-primary)]',
      },
    ];

    $('#home-kpi-strip').innerHTML = kpiCards
      .map((c) => {
        if (c.highlight) {
          return `
            <div class="col-span-2 sm:col-span-1 glass-card p-4 bg-[var(--pos-soft)]" style="border-color: var(--pos-border);">
              <div class="text-xs font-medium text-[var(--pos-text)]">${esc(c.label)}</div>
              <div class="kpi-figure text-xl sm:text-[22px] font-bold mt-1.5">${moneySpan(c.val, c.cls, c.withSign)}</div>
              <div class="text-[11px] text-[var(--text-muted)] mt-1">${esc(c.sub)}</div>
            </div>`;
        }
        const navAttr = c.navTarget ? `data-kpi-nav="${c.navTarget}" role="button" tabindex="0"` : '';
        const hoverCls = c.navTarget ? 'glass-card-interactive cursor-pointer' : '';
        return `
          <div ${navAttr} class="glass-card p-4 ${hoverCls}">
            <div class="text-xs font-medium text-[var(--text-muted)]">${esc(c.label)}</div>
            <div class="kpi-figure text-lg sm:text-[20px] font-bold mt-1.5">${moneySpan(c.val, c.cls, c.withSign)}</div>
            <div class="text-[11px] text-[var(--text-muted)] mt-1 truncate">${esc(c.sub)}</div>
          </div>`;
      })
      .join('');

    function _walletGradCls(w, idx) {
      if (w.wallet_type === 'credit_card') return 'glass-aura-cc';
      const nm = String(w.name || '').toLowerCase();
      if (nm.includes('icici')) return 'glass-aura-sapphire';
      if (nm.includes('sbi')) return 'glass-aura-indigo';
      if (nm.includes('sbm')) return 'glass-aura-ice';
      if (w.wallet_type === 'cash' || nm.includes('cash')) return 'glass-aura-emerald';
      return ['glass-aura-sapphire', 'glass-aura-indigo', 'glass-aura-ice', 'glass-aura-emerald'][idx % 4];
    }

    $('#home-wallets-grid').innerHTML = wallets
      .map((w, idx) => {
        const isCard = w.wallet_type === 'credit_card';
        const cc = w.credit_card;
        const gradCls = _walletGradCls(w, idx);
        const badge = isCard ? 'Credit Card' : w.wallet_type === 'cash' ? 'Cash' : 'Bank';

        if (isCard && cc) {
          const hasDue = cc.total_outstanding >= 0.01;
          const payAmt = cc.billed_due >= 0.01 ? cc.billed_due : cc.total_outstanding;
          const payKind = cc.billed_due >= 0.01 ? 'billed' : 'total';
          const hasLimit = cc.credit_limit > 0;
          const limitPct = hasLimit ? Math.min(100, Math.max(0, Number(cc.utilization_pct || 0))) : 0;
          const dueLabel =
            cc.billed_due >= 0.01
              ? `Due ${fmtShortDate(cc.due_date)} • ${cc.days_until_due >= 0 ? cc.days_until_due + 'd left' : 'Overdue ' + (-cc.days_until_due) + 'd'}`
              : `Bill ${cc.billing_day}th • Next ${fmtShortDate(cc.next_bill_date)}`;

          const dueText =
            cc.credit_surplus >= 0.01
              ? `<span class="text-[var(--pos-text)]">+${moneySpan(cc.credit_surplus)}</span>`
              : `${moneySpan(cc.total_outstanding)}`;

          return `
            <div data-wallet-card="${w.id}" class="wallet-card optical-glass-surface wallet-glass-card ${gradCls} cursor-pointer p-4 flex flex-col justify-between gap-2.5">
              <div class="flex items-start justify-between gap-2">
                <div class="min-w-0">
                  <span class="inline-block px-2 py-0.5 rounded-full bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent)] text-[10px] font-semibold">${badge}</span>
                  <div class="text-sm font-bold text-[var(--text-primary)] truncate mt-1.5">${esc(w.name)}</div>
                </div>
                <span aria-hidden="true" class="w-7 h-7 rounded-full optical-glass-control flex items-center justify-center text-xs text-[var(--text-primary)] shrink-0">↗</span>
              </div>

              <div>
                <div class="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">${cc.credit_surplus >= 0.01 ? 'Surplus Balance' : 'Total Outstanding'}</div>
                <div class="kpi-figure text-xl font-bold mt-0.5">${dueText}</div>
              </div>

              <div class="grid grid-cols-2 gap-1.5 text-[10px]">
                <div class="rounded-xl optical-glass-control px-2.5 py-1.5">
                  <div class="text-[var(--text-muted)]">Billed Due</div>
                  <div class="font-bold tabular-nums">${moneySpan(cc.billed_due)}</div>
                </div>
                <div class="rounded-xl optical-glass-control px-2.5 py-1.5">
                  <div class="text-[var(--text-muted)]">Unbilled</div>
                  <div class="font-bold tabular-nums">${moneySpan(cc.unbilled_amount)}</div>
                </div>
                <div class="rounded-xl optical-glass-control px-2.5 py-1.5">
                  <div class="text-[var(--text-muted)]">Total Limit</div>
                  <div class="font-bold tabular-nums">${hasLimit ? moneySpan(cc.credit_limit) : 'Not set'}</div>
                </div>
                <div class="rounded-xl optical-glass-control px-2.5 py-1.5">
                  <div class="text-[var(--text-muted)]">Remaining</div>
                  <div class="font-bold text-[var(--pos-text)] tabular-nums">${hasLimit ? moneySpan(cc.available_limit, 'text-[var(--pos-text)]') : 'Not set'}</div>
                </div>
              </div>

              <div class="space-y-1.5">
                ${hasLimit ? `<div class="w-full h-1.5 rounded-full bg-[var(--bg-well)] border border-[var(--border-hairline-color)] overflow-hidden"><div class="h-full rounded-full ${limitPct > 70 ? 'bg-[var(--neg)]' : limitPct >= 30 ? 'bg-[var(--warn)]' : 'bg-[var(--pos)]'}" style="width:${limitPct}%"></div></div>` : '<div class="cp-tick-strip"></div>'}
                <div class="flex items-center justify-between gap-1.5 text-[10px]">
                  <span class="text-[var(--text-muted)] font-medium truncate">${esc(dueLabel)}</span>
                  ${hasDue ? `<button type="button" data-pay-card="${w.id}" data-pay-amount="${payAmt.toFixed(2)}" data-pay-kind="${payKind}" class="px-2.5 py-0.5 rounded-full glass-btn-primary font-bold shrink-0 transition">Pay →</button>` : ''}
                </div>
              </div>
            </div>`;
        }

        return `
          <div data-wallet-card="${w.id}" class="wallet-card optical-glass-surface wallet-glass-card ${gradCls} cursor-pointer p-4 flex flex-col justify-between gap-3">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <span class="inline-block px-2 py-0.5 rounded-full bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent)] text-[10px] font-semibold">${badge}</span>
                <div class="text-sm font-bold text-[var(--text-primary)] truncate mt-1.5">${esc(w.name)}</div>
              </div>
              <span aria-hidden="true" class="w-7 h-7 rounded-full optical-glass-control flex items-center justify-center text-xs text-[var(--text-primary)] shrink-0">↗</span>
            </div>

            <div>
              <div class="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">Available Balance</div>
              <div class="kpi-figure text-xl sm:text-[22px] font-bold mt-0.5">${moneySpan(w.balance, w.balance < -0.005 ? 'text-[var(--neg-text)]' : '')}</div>
            </div>

            <div class="space-y-2">
              <div class="cp-tick-strip"></div>
              <div class="text-[11px] text-[var(--text-muted)] truncate">${esc(w.description || `${badge} account`)}</div>
            </div>
          </div>`;
      })
      .join('');

    renderQuickAddTabs();
    renderCharts();
  }

  function renderQuickAddTabs() {
    $$('.qa-tab-btn').forEach((btn) => {
      const active = btn.dataset.qaTab === state.qaTab;
      btn.className = active
        ? 'qa-tab-btn py-2 px-2 rounded-xl text-xs sm:text-sm font-semibold glass-pill-active transition'
        : 'qa-tab-btn py-2 px-2 rounded-xl text-xs sm:text-sm font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] border border-transparent transition';
    });
    Motion.ElasticTabs?.syncAll(false);
    renderTransactionForm($('#qa-form-container'), {
      mode: 'create',
      initialTab: state.qaTab,
      onSuccess: async () => {
        await refreshAll();
      },
    });
  }

  $$('.qa-tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.qaTab = btn.dataset.qaTab;
      renderQuickAddTabs();
    });
  });

  // -------------------------------------------------------------------------
  // Unified Transaction Form Builder (Quick-Add + Edit Modal)
  // -------------------------------------------------------------------------
  function renderTransactionForm(container, options = {}) {
    const meta = state.meta;
    if (!meta) return;

    const isEdit = options.mode === 'edit' && options.tx;
    const tx = options.tx || null;

    let tab = options.initialTab || 'expense';
    if (isEdit) {
      if (tx.action_type === 'invest_buy' || tx.action_type === 'invest_sell') tab = 'invest';
      else if (
        (tx.action_type === 'transfer' && (tx.category_name === 'Lend' || tx.category_name === 'Borrow')) ||
        (tx.action_type === 'expense' && tx.borrow_mode === 'liability_only')
      ) tab = 'lend_borrow';
      else tab = tx.action_type;
    }

    const wallets = [...meta.wallets];
    const people = [...meta.people];
    if (isEdit) {
      const refWids = [tx.wallet_id, tx.from_type === 'wallet' ? tx.from_id : null, tx.to_type === 'wallet' ? tx.to_id : null].filter(Boolean);
      refWids.forEach((wid) => {
        if (!wallets.some((w) => w.id === wid)) {
          const found = meta.all_wallets.find((w) => w.id === wid);
          if (found) wallets.push(found);
        }
      });
      const refPids = [
        tx.paid_by_person_id,
        tx.from_type === 'person' ? tx.from_id : null,
        tx.to_type === 'person' ? tx.to_id : null,
        ...(tx.splits || []).map((s) => s.person_id),
      ].filter(Boolean);
      refPids.forEach((pid) => {
        if (!people.some((p) => p.id === pid)) {
          const found = meta.all_people.find((p) => p.id === pid);
          if (found) people.push(found);
        }
      });
    }
    const bankCashWallets = wallets.filter((w) => w.wallet_type !== 'credit_card');
    const groups = meta.split_groups;

    if (tab === 'expense') {
      // Initial state for Expense + Smart Split
      const defaultWalletId = wallets[0]?.id || '';
      let paidByVal = `wallet:${defaultWalletId}`;
      if (isEdit) {
        if (tx.wallet_id) paidByVal = `wallet:${tx.wallet_id}`;
        else if (tx.paid_by_person_id) paidByVal = `person:${tx.paid_by_person_id}`;
      }

      const expState = {
        date: isEdit ? tx.date : todayISO(),
        paidByVal,
        amount: isEdit ? String(tx.amount) : '',
        category: isEdit ? tx.category_name : meta.categories.expense[0]?.name || 'Food',
        note: isEdit ? tx.note : '',
        isSplit: isEdit ? Boolean(tx.is_split) : false,
        splitMode: isEdit && tx.split_mode !== 'none' ? tx.split_mode : 'equal',
        includeMe: isEdit ? Boolean(tx.include_me) : true,
        myShare: isEdit ? Number(tx.my_share) : 0,
        participants: isEdit
          ? (tx.splits || []).map((s) => ({
              person_id: s.person_id,
              name: s.person_name,
              share_amount: Number(s.share_amount),
            }))
          : [],
        personSearch: '',
      };

      const paidByWalletOpts = wallets
        .map((w) => `<option value="wallet:${w.id}">${esc(w.name)}</option>`)
        .join('');
      const paidByPeopleOpts = people
        .map((p) => `<option value="person:${p.id}">${esc(p.name)} (Friend paid)</option>`)
        .join('');
      const expCats = [...meta.categories.expense];
      if (isEdit && tx.category_name && !expCats.some((c) => c.name === tx.category_name)) {
        expCats.push({ id: -1, name: tx.category_name });
      }
      const catOpts = expCats
        .map((c) => `<option value="${esc(c.name)}">${esc(c.name)}</option>`)
        .join('');

      container.innerHTML = `
        <form class="tx-expense-form space-y-4">
          <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div>
              <label class="block text-xs font-medium text-[var(--text-muted)] mb-1">Date</label>
              <input name="date" type="date" value="${esc(expState.date)}" required
                class="w-full px-3 py-2 rounded-xl border text-sm" />
            </div>
            <div>
              <label class="block text-xs font-medium text-[var(--text-muted)] mb-1">Paid By</label>
              <select name="paid_by" class="w-full px-3 py-2 rounded-xl border text-sm">
                <optgroup label="My Wallets & Cards">${paidByWalletOpts}</optgroup>
                <optgroup label="Paid by Friend / Family">${paidByPeopleOpts}</optgroup>
              </select>
            </div>
            <div>
              <label class="block text-xs font-medium text-[var(--text-muted)] mb-1">Total Amount (₹)</label>
              <input name="amount" type="number" step="0.01" min="0.01" placeholder="0.00" value="${esc(expState.amount)}" required
                class="w-full px-3 py-2 rounded-xl border text-sm font-semibold tabular-nums" />
            </div>
            <div>
              <label class="block text-xs font-medium text-[var(--text-muted)] mb-1">Category</label>
              <select name="category" class="w-full px-3 py-2 rounded-xl border text-sm">
                ${catOpts}
              </select>
            </div>
            <div>
              <label class="block text-xs font-medium text-[var(--text-muted)] mb-1">Note</label>
              <input name="note" type="text" placeholder="Dinner, Groceries..." value="${esc(expState.note)}"
                class="w-full px-3 py-2 rounded-xl border text-sm" />
            </div>
          </div>

          <!-- Smart Split Toggle -->
          <div class="glass-subcard flex items-center justify-between px-3.5 py-2.5 rounded-xl">
            <div>
              <div class="text-sm font-semibold">Split this transaction?</div>
              <div class="text-[11px] text-[var(--text-muted)]">Off = 100% personal expense • On = split equally or by exact ₹</div>
            </div>
            <label data-squash-switch="1" class="squash-switch-label relative inline-flex items-center cursor-pointer">
              <input type="checkbox" class="split-toggle sr-only peer" ${expState.isSplit ? 'checked' : ''} />
              <div class="w-11 h-6 bg-[var(--bg-well)] border border-white/20 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-[var(--accent)]"></div>
            </label>
          </div>

          <!-- Expandable Smart Split Panel -->
          <div class="split-panel ${expState.isSplit ? '' : 'hidden'} glass-subcard rounded-[28px] border-[var(--accent-border)] bg-[var(--accent-soft)] p-3 space-y-3">
            <!-- Quick-Group Pills + Inline Add Person -->
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex flex-wrap items-center gap-1.5">
                <span class="text-[11px] font-semibold text-[var(--text-muted)] mr-1">Groups:</span>
                ${groups
                  .map(
                    (g) => `<button type="button" data-group-id="${g.id}" data-squash-toggle="1" class="quick-group-pill qa-group-pill-btn px-2.5 py-1 rounded-full glass-btn-ghost text-[var(--accent)] text-xs font-semibold transition">+ ${esc(g.name)}</button>`
                  )
                  .join('')}
              </div>
              <div class="flex items-center gap-1.5">
                <input type="text" class="inline-person-name px-2.5 py-1 rounded-lg border text-xs w-32" placeholder="New person..." />
                <button type="button" class="inline-person-add-btn px-2.5 py-1 rounded-lg glass-btn-ghost text-xs font-semibold">+ Add Person</button>
              </div>
            </div>

            <!-- Split Mode Selector -->
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="qa-split-mode-bar optical-glass-pill glass-subcard inline-flex rounded-full p-1">
                <button type="button" data-split-mode="equal" data-squash-toggle="1" class="split-mode-btn qa-split-mode-btn px-3 py-1 rounded-full text-xs font-semibold transition">Equal Split (1/N)</button>
                <button type="button" data-split-mode="exact" data-squash-toggle="1" class="split-mode-btn qa-split-mode-btn px-3 py-1 rounded-full text-xs font-semibold transition">Exact Amounts (₹)</button>
              </div>
              <div class="text-[11px] text-[var(--text-muted)] paid-by-split-hint"></div>
            </div>

            <!-- Participant Rows -->
            <div class="space-y-2">
              <!-- Me Row -->
              <div class="glass-subcard flex items-center justify-between gap-2 p-2 rounded-2xl">
                <label class="flex items-center gap-2 text-xs sm:text-sm font-semibold cursor-pointer pl-1">
                  <input type="checkbox" class="include-me-check w-4 h-4 rounded text-[var(--accent)]" ${expState.includeMe ? 'checked' : ''} />
                  <span>Me (My Share)</span>
                </label>
                <div class="flex items-center gap-1.5">
                  <span class="text-xs text-[var(--text-muted)]">₹</span>
                  <input type="number" step="0.01" min="0" class="my-share-input w-24 px-2.5 py-1 rounded-lg border text-xs sm:text-sm text-right font-semibold tabular-nums" value="${expState.myShare.toFixed(2)}" />
                </div>
              </div>

              <!-- Selected Friends List -->
              <div class="split-participants-list space-y-2"></div>

              <!-- Searchable Pre-Populated Picker -->
              <div class="glass-subcard p-2 rounded-2xl border-dashed space-y-2">
                <div class="flex flex-col sm:flex-row gap-2">
                  <input type="text" class="person-filter-input flex-1 px-2.5 py-1.5 rounded-lg border text-xs" placeholder="Search friends/family to add..." />
                  <select class="person-picker-select flex-1 px-2.5 py-1.5 rounded-lg border text-xs"></select>
                  <button type="button" class="add-picked-person-btn px-3 py-1.5 rounded-lg glass-btn-primary text-xs font-semibold">Add to Split</button>
                </div>
              </div>
            </div>

            <!-- Live Validation Bar -->
            <div class="split-validation-bar flex items-center justify-between px-3 py-2 rounded-2xl text-xs font-semibold"></div>
          </div>

          <div class="flex items-center justify-end gap-2 pt-1">
            ${isEdit ? `<button type="button" class="cancel-edit-btn px-4 py-2.5 rounded-xl glass-btn-ghost text-sm font-semibold">Cancel</button>` : ''}
            <button type="submit" class="save-tx-btn px-5 py-2.5 rounded-xl glass-btn-primary disabled:opacity-45 disabled:cursor-not-allowed text-sm font-semibold transition">
              ${isEdit ? 'Save Changes' : 'Save Expense'}
            </button>
          </div>
        </form>`;

      const form = $('.tx-expense-form', container);
      form.paid_by.value = expState.paidByVal;
      form.category.value = expState.category;

      const splitToggle = $('.split-toggle', form);
      const splitPanel = $('.split-panel', form);
      const includeMeCheck = $('.include-me-check', form);
      const myShareInput = $('.my-share-input', form);
      const participantsList = $('.split-participants-list', form);
      const personFilter = $('.person-filter-input', form);
      const personPicker = $('.person-picker-select', form);
      const valBar = $('.split-validation-bar', form);
      const saveBtn = $('.save-tx-btn', form);
      const hintEl = $('.paid-by-split-hint', form);

      function renderPersonPicker() {
        const q = expState.personSearch.trim().toLowerCase();
        const chosenIds = new Set(expState.participants.map((p) => p.person_id));
        const available = state.meta.people.filter(
          (p) => !chosenIds.has(p.id) && (!q || p.name.toLowerCase().includes(q))
        );
        if (available.length === 0) {
          personPicker.innerHTML = `<option value="">${chosenIds.size === state.meta.people.length ? 'All people added' : 'No matching people'}</option>`;
        } else {
          personPicker.innerHTML = available
            .map((p) => `<option value="${p.id}">${esc(p.name)}</option>`)
            .join('');
        }
      }

      const splitModeTabs = Motion.ElasticTabs?.mount(form.querySelector('.qa-split-mode-bar'), {
        selector: '.split-mode-btn',
        pillClass: 'fl-elastic-pill-accent',
        isActive: (b) => b.dataset.splitMode === expState.splitMode,
      });

      function recalcSplit() {
        const total = round2(parseFloat(form.amount.value) || 0);
        const isPaidByFriend = form.paid_by.value.startsWith('person:');
        hintEl.textContent = isPaidByFriend
          ? 'Friend paid: only Your Share becomes payable to them.'
          : 'You paid: each friend share becomes receivable to you.';

        $$('.split-mode-btn', form).forEach((btn) => {
          const active = btn.dataset.splitMode === expState.splitMode;
          btn.className = active
            ? 'split-mode-btn qa-split-mode-btn px-3 py-1 rounded-full text-xs font-semibold glass-pill-active transition'
            : 'split-mode-btn qa-split-mode-btn px-3 py-1 rounded-full text-xs font-semibold text-[var(--text-muted)] hover:text-[var(--text-primary)] border border-transparent transition';
        });
        splitModeTabs?.sync(false);

        if (!expState.isSplit) {
          saveBtn.disabled = false;
          return;
        }

        if (expState.splitMode === 'equal') {
          const n = expState.participants.length + (expState.includeMe ? 1 : 0);
          if (n > 0 && total > 0) {
            const totalPaise = Math.round(total * 100);
            const base = Math.floor(totalPaise / n);
            let rem = totalPaise % n;
            if (expState.includeMe) {
              expState.myShare = (base + (rem > 0 ? 1 : 0)) / 100;
              if (rem > 0) rem -= 1;
            } else {
              expState.myShare = 0;
            }
            expState.participants.forEach((p, idx) => {
              p.share_amount = (base + (idx < rem ? 1 : 0)) / 100;
            });
          } else {
            expState.myShare = 0;
            expState.participants.forEach((p) => {
              p.share_amount = 0;
            });
          }
          myShareInput.value = expState.myShare.toFixed(2);
          myShareInput.readOnly = true;
          myShareInput.classList.add('opacity-75');
        } else {
          if (!expState.includeMe) {
            expState.myShare = 0;
            myShareInput.value = '0.00';
            myShareInput.readOnly = true;
            myShareInput.classList.add('opacity-75');
          } else {
            myShareInput.readOnly = false;
            myShareInput.classList.remove('opacity-75');
          }
        }

        renderParticipantsRows();
        updateValidationBar();
      }

      function renderParticipantsRows() {
        if (expState.participants.length === 0) {
          participantsList.innerHTML = `<div class="text-xs text-[var(--text-muted)] italic px-1">Select a group pill above or add friends below.</div>`;
        } else {
          participantsList.innerHTML = expState.participants
            .map(
              (p, idx) => `
              <div class="glass-subcard flex items-center justify-between gap-2 p-2 rounded-2xl">
                <span class="text-xs sm:text-sm font-medium truncate pl-1">${esc(p.name)}</span>
                <div class="flex items-center gap-2">
                  <span class="text-xs text-[var(--text-muted)]">₹</span>
                  <input type="number" step="0.01" min="0" data-part-idx="${idx}"
                    class="part-share-input w-24 px-2.5 py-1 rounded-lg border text-xs sm:text-sm text-right font-semibold tabular-nums ${expState.splitMode === 'equal' ? 'opacity-75' : ''}"
                    value="${Number(p.share_amount).toFixed(2)}" ${expState.splitMode === 'equal' ? 'readonly' : ''} />
                  <button type="button" data-remove-idx="${idx}" class="remove-part-btn text-[var(--text-muted)] hover:text-[var(--neg-text)] text-sm px-1">✕</button>
                </div>
              </div>`
            )
            .join('');
        }
        renderPersonPicker();
      }

      function updateValidationBar() {
        if (!expState.isSplit) {
          saveBtn.disabled = false;
          return;
        }
        const total = round2(parseFloat(form.amount.value) || 0);
        const allocated = round2(
          (expState.includeMe ? Number(expState.myShare) : 0) +
            expState.participants.reduce((acc, p) => acc + (Number(p.share_amount) || 0), 0)
        );
        const remaining = round2(total - allocated);
        const hasPeople = expState.includeMe || expState.participants.length > 0;
        const valid = total > 0 && hasPeople && Math.abs(remaining) <= 0.01;

        if (valid) {
          valBar.className =
            'split-validation-bar flex items-center justify-between px-3 py-2 rounded-2xl text-xs font-semibold bg-[var(--pos-soft)] border border-[var(--pos-border)] text-[var(--pos-text)]';
          valBar.innerHTML = `<span>Remaining to allocate: ₹0.00</span><span>Ready ✓</span>`;
        } else {
          valBar.className =
            'split-validation-bar flex items-center justify-between px-3 py-2 rounded-2xl text-xs font-semibold bg-[var(--warn-soft)] border border-[var(--warn-border)] text-[var(--warn-text)]';
          valBar.innerHTML = `<span>Remaining to allocate: ${fmtINR(remaining)}</span><span>${
            total <= 0 ? 'Enter Total Amount' : !hasPeople ? 'Select participants' : 'Must equal Total'
          }</span>`;
        }
        saveBtn.disabled = !valid;
      }

      splitToggle.addEventListener('change', () => {
        expState.isSplit = splitToggle.checked;
        splitPanel.classList.toggle('hidden', !expState.isSplit);
        recalcSplit();
      });

      form.amount.addEventListener('input', () => recalcSplit());
      form.paid_by.addEventListener('change', () => recalcSplit());

      includeMeCheck.addEventListener('change', () => {
        expState.includeMe = includeMeCheck.checked;
        recalcSplit();
      });

      myShareInput.addEventListener('input', () => {
        if (expState.splitMode === 'exact') {
          expState.myShare = round2(parseFloat(myShareInput.value) || 0);
          updateValidationBar();
        }
      });

      $$('.split-mode-btn', form).forEach((btn) => {
        btn.addEventListener('click', () => {
          expState.splitMode = btn.dataset.splitMode;
          recalcSplit();
        });
      });

      participantsList.addEventListener('input', (e) => {
        const inp = e.target.closest('.part-share-input');
        if (!inp || expState.splitMode !== 'exact') return;
        const idx = Number(inp.dataset.partIdx);
        expState.participants[idx].share_amount = round2(parseFloat(inp.value) || 0);
        updateValidationBar();
      });

      participantsList.addEventListener('click', (e) => {
        const btn = e.target.closest('.remove-part-btn');
        if (!btn) return;
        const idx = Number(btn.dataset.removeIdx);
        expState.participants.splice(idx, 1);
        recalcSplit();
      });

      personFilter.addEventListener('input', () => {
        expState.personSearch = personFilter.value;
        renderPersonPicker();
      });

      $('.add-picked-person-btn', form).addEventListener('click', () => {
        const pid = Number(personPicker.value);
        if (!pid) return;
        const p = state.meta.people.find((x) => x.id === pid);
        if (!p) return;
        expState.participants.push({ person_id: p.id, name: p.name, share_amount: 0 });
        expState.personSearch = '';
        personFilter.value = '';
        recalcSplit();
      });

      $$('.quick-group-pill', form).forEach((pill) => {
        pill.addEventListener('click', () => {
          const gid = Number(pill.dataset.groupId);
          const group = state.meta.split_groups.find((g) => g.id === gid);
          if (!group) return;
          const existing = new Set(expState.participants.map((p) => p.person_id));
          group.member_ids.forEach((pid) => {
            if (!existing.has(pid)) {
              const p = state.meta.people.find((x) => x.id === pid);
              if (p) expState.participants.push({ person_id: p.id, name: p.name, share_amount: 0 });
            }
          });
          recalcSplit();
        });
      });

      $('.inline-person-add-btn', form).addEventListener('click', async () => {
        const inp = $('.inline-person-name', form);
        const name = inp.value.trim();
        if (!name) return;
        try {
          const created = await api('/api/people', { method: 'POST', body: { name } });
          if (!state.meta.people.some((x) => x.id === created.id)) state.meta.people.push(created);
          if (!state.meta.all_people.some((x) => x.id === created.id)) state.meta.all_people.push(created);
          if (!state.people.some((x) => x.id === created.id)) state.people.push(created);
          // Also add to Paid By friend optgroup in the active form
          const friendOptGroup = form.paid_by?.querySelectorAll('optgroup')?.[1];
          if (friendOptGroup && !friendOptGroup.querySelector(`option[value="person:${created.id}"]`)) {
            const opt = document.createElement('option');
            opt.value = `person:${created.id}`;
            opt.textContent = `${created.name} (Friend paid)`;
            friendOptGroup.appendChild(opt);
          }
          if (!expState.participants.some((p) => p.person_id === created.id)) {
            expState.participants.push({ person_id: created.id, name: created.name, share_amount: 0 });
          }
          inp.value = '';
          recalcSplit();
          renderPeopleScreen();
          renderSettingsScreen();
          populateHistoryFilters();
          showToast(`Added ${created.name}`);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });

      if (isEdit && $('.cancel-edit-btn', form)) {
        $('.cancel-edit-btn', form).addEventListener('click', () => options.onCancel?.());
      }

      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const [pbType, pbIdStr] = form.paid_by.value.split(':');
        const payload = {
          date: form.date.value,
          action_type: 'expense',
          amount: round2(parseFloat(form.amount.value)),
          paid_by_type: pbType,
          wallet_id: pbType === 'wallet' ? Number(pbIdStr) : null,
          paid_by_person_id: pbType === 'person' ? Number(pbIdStr) : null,
          category_name: form.category.value,
          note: form.note.value.trim(),
          is_split: expState.isSplit,
          split_mode: expState.isSplit ? expState.splitMode : 'none',
          include_me: expState.isSplit ? expState.includeMe : true,
          my_share: expState.isSplit ? round2(expState.myShare) : round2(parseFloat(form.amount.value)),
          splits: expState.isSplit
            ? expState.participants.map((p) => ({
                person_id: p.person_id,
                share_amount: round2(p.share_amount),
              }))
            : [],
        };

        try {
          if (isEdit) {
            await api(`/api/transactions/${tx.id}`, { method: 'PUT', body: payload });
            showToast('Expense updated');
          } else {
            await api('/api/transactions', { method: 'POST', body: payload });
            showToast('Expense recorded');
          }
          await options.onSuccess?.();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });

      recalcSplit();
      return;
    }

    if (tab === 'income') {
      const walletOpts = (bankCashWallets.length ? bankCashWallets : wallets)
        .map((w) => `<option value="${w.id}">${esc(w.name)}</option>`)
        .join('');
      const incCats = [...meta.categories.income];
      if (isEdit && tx.category_name && !incCats.some((c) => c.name === tx.category_name)) {
        incCats.push({ id: -1, name: tx.category_name });
      }
      const catOpts = incCats
        .map((c) => `<option value="${esc(c.name)}">${esc(c.name)}</option>`)
        .join('');

      container.innerHTML = `
        <form class="tx-income-form space-y-4">
          <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div>
              <label class="block text-xs font-medium text-[var(--text-muted)] mb-1">Date</label>
              <input name="date" type="date" value="${esc(isEdit ? tx.date : todayISO())}" required
                class="w-full px-3 py-2 rounded-xl border text-sm" />
            </div>
            <div>
              <label class="block text-xs font-medium text-[var(--text-muted)] mb-1">Wallet</label>
              <select name="wallet_id" class="w-full px-3 py-2 rounded-xl border text-sm">
                ${walletOpts}
              </select>
            </div>
            <div>
              <label class="block text-xs font-medium text-[var(--text-muted)] mb-1">Amount (₹)</label>
              <input name="amount" type="number" step="0.01" min="0.01" placeholder="0.00" value="${esc(isEdit ? tx.amount : '')}" required
                class="w-full px-3 py-2 rounded-xl border text-sm font-semibold tabular-nums" />
            </div>
            <div>
              <label class="block text-xs font-medium text-[var(--text-muted)] mb-1">Category</label>
              <select name="category" class="w-full px-3 py-2 rounded-xl border text-sm">
                ${catOpts}
              </select>
            </div>
            <div>
              <label class="block text-xs font-medium text-[var(--text-muted)] mb-1">Note</label>
              <input name="note" type="text" placeholder="Salary, Cashback..." value="${esc(isEdit ? tx.note : '')}"
                class="w-full px-3 py-2 rounded-xl border text-sm" />
            </div>
          </div>
          <div class="flex justify-end gap-2">
            ${isEdit ? `<button type="button" class="cancel-edit-btn px-4 py-2.5 rounded-xl glass-btn-ghost text-sm font-semibold">Cancel</button>` : ''}
            <button type="submit" class="px-5 py-2.5 rounded-xl glass-btn-emerald text-sm font-semibold transition">
              ${isEdit ? 'Save Changes' : 'Save Income'}
            </button>
          </div>
        </form>`;

      const form = $('.tx-income-form', container);
      if (isEdit && tx.wallet_id) form.wallet_id.value = String(tx.wallet_id);
      if (isEdit && tx.category_name) form.category.value = tx.category_name;
      if (isEdit && $('.cancel-edit-btn', form)) {
        $('.cancel-edit-btn', form).addEventListener('click', () => options.onCancel?.());
      }
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const payload = {
          date: form.date.value,
          action_type: 'income',
          wallet_id: Number(form.wallet_id.value),
          amount: round2(parseFloat(form.amount.value)),
          category_name: form.category.value,
          note: form.note.value.trim(),
        };
        try {
          if (isEdit) {
            await api(`/api/transactions/${tx.id}`, { method: 'PUT', body: payload });
            showToast('Income updated');
          } else {
            await api('/api/transactions', { method: 'POST', body: payload });
            showToast('Income added');
          }
          await options.onSuccess?.();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
      return;
    }

    if (tab === 'transfer') {
      const prefill = options.prefill || {};
      const walletOpts = wallets
        .map((w) => {
          const hint = w.wallet_type === 'credit_card' && w.balance < 0 ? ` (Due ₹${Math.abs(w.balance).toFixed(0)})` : '';
          return `<option value="wallet:${w.id}">${esc(w.name)}${hint}</option>`;
        })
        .join('');
      const peopleOpts = people
        .map((p) => {
          const hint = p.balance > 0.005 ? ` (+₹${p.balance.toFixed(0)})` : p.balance < -0.005 ? ` (-₹${Math.abs(p.balance).toFixed(0)})` : '';
          return `<option value="person:${p.id}">${esc(p.name)}${hint}</option>`;
        })
        .join('');

      const initFrom = isEdit
        ? `${tx.from_type}:${tx.from_id}`
        : prefill.fromVal || `wallet:${wallets[0]?.id || ''}`;
      const initTo = isEdit
        ? `${tx.to_type}:${tx.to_id}`
        : prefill.toVal || `wallet:${wallets[1]?.id || wallets[0]?.id || ''}`;

      container.innerHTML = `
        <form class="tx-transfer-form space-y-4">
          <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div>
              <label class="block text-xs font-medium text-[var(--text-muted)] mb-1">Date</label>
              <input name="date" type="date" value="${esc(isEdit ? tx.date : todayISO())}" required
                class="w-full px-3 py-2 rounded-xl border text-sm" />
            </div>
            <div>
              <label class="block text-xs font-medium text-[var(--text-muted)] mb-1">From</label>
              <select name="from_ref" class="w-full px-3 py-2 rounded-xl border text-sm">
                <optgroup label="My Wallets & Cards">${walletOpts}</optgroup>
                <optgroup label="Friends & Family">${peopleOpts}</optgroup>
              </select>
            </div>
            <div>
              <label class="block text-xs font-medium text-[var(--text-muted)] mb-1">To</label>
              <select name="to_ref" class="w-full px-3 py-2 rounded-xl border text-sm">
                <optgroup label="My Wallets & Cards">${walletOpts}</optgroup>
                <optgroup label="Friends & Family">${peopleOpts}</optgroup>
              </select>
            </div>
            <div>
              <div class="flex items-center justify-between gap-1 mb-1">
                <label class="text-xs font-medium text-[var(--text-muted)]">Amount (₹)</label>
                <div class="flex items-center gap-1">
                  <button type="button" class="billed-due-btn hidden text-[10px] font-bold px-2 py-0.5 rounded-full glass-btn-rose"></button>
                  <button type="button" class="full-due-btn hidden text-[10px] font-bold px-2 py-0.5 rounded-full glass-btn-primary"></button>
                </div>
              </div>
              <input name="amount" type="number" step="0.01" min="0.01" placeholder="0.00" value="${esc(isEdit ? tx.amount : prefill.amount || '')}" required
                class="w-full px-3 py-2 rounded-xl border text-sm font-semibold tabular-nums" />
            </div>
            <div>
              <label class="block text-xs font-medium text-[var(--text-muted)] mb-1">Note</label>
              <input name="note" type="text" placeholder="Card bill, Settle up..." value="${esc(isEdit ? tx.note : prefill.note || '')}"
                class="w-full px-3 py-2 rounded-xl border text-sm" />
            </div>
          </div>
          ${isEdit ? '' : `
          <div class="full-settle-panel hidden rounded-[20px] glass-subcard p-3 border border-[var(--border-hairline-color)] space-y-2.5">
            <div class="flex items-center justify-between gap-3">
              <div class="min-w-0">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="text-xs sm:text-sm font-semibold">Full Settlement</span>
                  <span class="full-settle-bal-chip text-[10px] font-bold px-2 py-0.5 rounded-full bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent)] tabular-nums"></span>
                </div>
                <div class="full-settle-desc text-[11px] text-[var(--text-muted)] mt-0.5"></div>
              </div>
              <button type="button" data-squash-toggle="1" role="switch" aria-checked="false" aria-label="Full Settlement"
                class="full-settle-toggle relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border border-[var(--border-strong)] bg-[var(--bg-well)] transition-colors duration-200 focus:outline-none">
                <span class="full-settle-knob inline-block h-4 w-4 translate-x-1 rounded-full bg-[var(--text-primary)] shadow transition-transform duration-200"></span>
              </button>
            </div>
            <div class="full-settle-preview hidden rounded-[12px] px-3 py-2 text-xs font-semibold tabular-nums flex flex-wrap items-center justify-between gap-2"></div>
            <div class="full-settle-warn hidden rounded-[12px] bg-[var(--warn-soft)] border border-[var(--warn-border)] text-[var(--warn-text)] p-2.5 text-xs space-y-2">
              <div class="full-settle-warn-text font-semibold"></div>
              <label class="flex items-center gap-2 cursor-pointer font-semibold select-none">
                <input type="checkbox" class="full-settle-confirm-cb rounded" />
                <span class="full-settle-confirm-label">Yes, close the full balance and record the variance</span>
              </label>
            </div>
          </div>`}
          <div class="flex justify-end gap-2">
            ${isEdit ? `<button type="button" class="cancel-edit-btn px-4 py-2.5 rounded-xl glass-btn-ghost text-sm font-semibold">Cancel</button>` : ''}
            <button type="submit" class="px-5 py-2.5 rounded-xl glass-btn-primary text-sm font-semibold transition">
              ${isEdit ? 'Save Changes' : 'Record Transfer'}
            </button>
          </div>
        </form>`;

      const form = $('.tx-transfer-form', container);
      form.from_ref.value = initFrom;
      form.to_ref.value = initTo;
      const fullDueBtn = $('.full-due-btn', form);
      const billedDueBtn = $('.billed-due-btn', form);
      const settlePanel = $('.full-settle-panel', form);
      const settleToggle = $('.full-settle-toggle', form);
      const settleKnob = $('.full-settle-knob', form);
      const settleBalChip = $('.full-settle-bal-chip', form);
      const settleDesc = $('.full-settle-desc', form);
      const settlePreview = $('.full-settle-preview', form);
      const settleWarn = $('.full-settle-warn', form);
      const settleWarnText = $('.full-settle-warn-text', form);
      const settleConfirmCb = $('.full-settle-confirm-cb', form);
      const settleConfirmLabel = $('.full-settle-confirm-label', form);

      let suggestedDue = 0;
      let suggestedBilled = 0;
      let activeSettleCtx = null; // { direction: 'receipt' | 'payment', person, balanceDue }
      let fullSettlementOn = false;

      function syncSettleToggleVisual() {
        if (!settleToggle || !settleKnob) return;
        settleToggle.setAttribute('aria-checked', fullSettlementOn ? 'true' : 'false');
        if (fullSettlementOn) {
          settleToggle.classList.remove('bg-[var(--bg-well)]', 'border-[var(--border-strong)]');
          settleToggle.classList.add('bg-[var(--pos)]', 'border-[var(--pos)]');
          settleKnob.classList.remove('translate-x-1', 'bg-[var(--text-primary)]');
          settleKnob.classList.add('translate-x-6', 'bg-white');
          form.amount.min = '0';
        } else {
          settleToggle.classList.remove('bg-[var(--pos)]', 'border-[var(--pos)]');
          settleToggle.classList.add('bg-[var(--bg-well)]', 'border-[var(--border-strong)]');
          settleKnob.classList.remove('translate-x-6', 'bg-white');
          settleKnob.classList.add('translate-x-1', 'bg-[var(--text-primary)]');
          form.amount.min = '0.01';
        }
      }

      function evalSettlementState() {
        if (!activeSettleCtx || !fullSettlementOn) {
          settlePreview?.classList.add('hidden');
          settleWarn?.classList.add('hidden');
          if (settleConfirmCb) settleConfirmCb.checked = false;
          return { valid: true, isLarge: false };
        }

        const rawStr = String(form.amount.value ?? '').trim();
        const parsed = rawStr === '' ? NaN : Number(rawStr);
        if (!Number.isFinite(parsed) || parsed < 0) {
          settlePreview.className = 'full-settle-preview rounded-[12px] px-3 py-2 text-xs font-semibold tabular-nums flex flex-wrap items-center justify-between gap-2 bg-[var(--neg-soft)] border border-[var(--neg-border)] text-[var(--neg-text)]';
          settlePreview.innerHTML = `<span>Enter a valid non-negative amount (₹0.00 or higher).</span><span>Balance stays ₹${activeSettleCtx.balanceDue.toFixed(2)}</span>`;
          settleWarn?.classList.add('hidden');
          return { valid: false, isLarge: false };
        }

        const actualPaise = Math.round(parsed * 100);
        const duePaise = Math.round(activeSettleCtx.balanceDue * 100);
        const actualAmt = actualPaise / 100;
        const variancePaise = activeSettleCtx.direction === 'receipt'
          ? (actualPaise - duePaise)
          : (duePaise - actualPaise);
        const varianceAmt = variancePaise / 100;
        const absVar = Math.abs(varianceAmt);

        const actualLabel = activeSettleCtx.direction === 'receipt' ? 'Actual Received' : 'Actual Paid';
        let varLabel = 'Exact Match • ₹0.00';
        let previewTone = 'bg-[var(--bg-well)] border border-[var(--border-hairline-color)] text-[var(--text-primary)]';
        if (variancePaise < 0) {
          varLabel = activeSettleCtx.direction === 'receipt'
            ? `Waived / Rounding: -₹${absVar.toFixed(2)}`
            : `Extra Paid / Rounding: -₹${absVar.toFixed(2)}`;
          previewTone = 'bg-[var(--neg-soft)] border border-[var(--neg-border)] text-[var(--neg-text)]';
        } else if (variancePaise > 0) {
          varLabel = activeSettleCtx.direction === 'receipt'
            ? `Excess / Rounding Gain: +₹${absVar.toFixed(2)}`
            : `Discount / Rounding Gain: +₹${absVar.toFixed(2)}`;
          previewTone = 'bg-[var(--pos-soft)] border border-[var(--pos-border)] text-[var(--pos-text)]';
        }

        settlePreview.className = `full-settle-preview rounded-[12px] px-3 py-2 text-xs font-semibold tabular-nums flex flex-wrap items-center justify-between gap-2 ${previewTone}`;
        settlePreview.innerHTML = `
          <span>${actualLabel}: ${fmtINR(actualAmt)} &bull; ${varLabel}</span>
          <span class="font-bold">New Balance: ₹0.00</span>`;

        const isLarge = Math.abs(variancePaise) > 20000 || (duePaise > 0 && Math.abs(variancePaise) * 10 > duePaise);
        if (isLarge) {
          const waiverHint = actualPaise === 0 ? ' (100% waiver — zero cash enters or leaves your wallets)' : '';
          settleWarnText.textContent = `Large difference of ${fmtINR(absVar)} — are you sure you want to close the full ${fmtINR(activeSettleCtx.balanceDue)} balance?${waiverHint}`;
          if (settleConfirmLabel) {
            settleConfirmLabel.textContent = `Yes, close the full ${fmtINR(activeSettleCtx.balanceDue)} balance and record the adjustment`;
          }
          settleWarn.classList.remove('hidden');
        } else {
          settleWarn.classList.add('hidden');
          if (settleConfirmCb) settleConfirmCb.checked = false;
        }
        return { valid: true, isLarge, variancePaise };
      }

      function updateFullDueButton() {
        const fromVal = form.from_ref.value;
        const toVal = form.to_ref.value;
        suggestedDue = 0;
        suggestedBilled = 0;
        activeSettleCtx = null;

        // Check destination credit card due (e.g. ICICI -> Axis Bank Credit Card)
        if (toVal.startsWith('wallet:')) {
          const wid = Number(toVal.split(':')[1]);
          const w = wallets.find((x) => x.id === wid);
          if (w && w.wallet_type === 'credit_card' && w.balance < -0.005) {
            suggestedDue = round2(-w.balance);
            if (w.credit_card && w.credit_card.billed_due >= 0.01 && Math.abs(w.credit_card.billed_due - suggestedDue) >= 0.01) {
              suggestedBilled = round2(w.credit_card.billed_due);
            }
          }
        }
        // Check person open dues & directional Full Settlement eligibility
        if (fromVal.startsWith('person:') && toVal.startsWith('wallet:')) {
          const pid = Number(fromVal.split(':')[1]);
          const p = people.find((x) => x.id === pid);
          if (p && Math.abs(p.balance) > 0.005) {
            if (!suggestedDue) suggestedDue = round2(Math.abs(p.balance));
            if (p.balance >= 0.01) {
              activeSettleCtx = { direction: 'receipt', person: p, balanceDue: round2(p.balance) };
            }
          }
        } else if (fromVal.startsWith('wallet:') && toVal.startsWith('person:')) {
          const pid = Number(toVal.split(':')[1]);
          const p = people.find((x) => x.id === pid);
          if (p && Math.abs(p.balance) > 0.005) {
            if (!suggestedDue) suggestedDue = round2(Math.abs(p.balance));
            if (p.balance <= -0.01) {
              activeSettleCtx = { direction: 'payment', person: p, balanceDue: round2(-p.balance) };
            }
          }
        }

        if (settlePanel) {
          if (settleConfirmCb) settleConfirmCb.checked = false;
          if (!isEdit && activeSettleCtx) {
            settlePanel.classList.remove('hidden');
            settleBalChip.textContent = `Closes ${fmtINR(activeSettleCtx.balanceDue)} → ₹0.00`;
            settleDesc.textContent = activeSettleCtx.direction === 'receipt'
              ? `${activeSettleCtx.person.name} owes you ${fmtINR(activeSettleCtx.balanceDue)} — auto-records short waiver or excess under Settlement Adjustments / Rounding.`
              : `You owe ${activeSettleCtx.person.name} ${fmtINR(activeSettleCtx.balanceDue)} — auto-records discount or extra paid under Settlement Adjustments / Rounding.`;
          } else {
            settlePanel.classList.add('hidden');
            fullSettlementOn = false;
          }
          syncSettleToggleVisual();
          evalSettlementState();
        }

        if (suggestedBilled > 0) {
          billedDueBtn.textContent = `Billed ₹${suggestedBilled.toFixed(0)}`;
          billedDueBtn.classList.remove('hidden');
        } else {
          billedDueBtn.classList.add('hidden');
        }

        if (suggestedDue > 0) {
          fullDueBtn.textContent = suggestedBilled > 0 ? `Total ₹${suggestedDue.toFixed(0)}` : `Full Due ₹${suggestedDue.toFixed(2)}`;
          fullDueBtn.classList.remove('hidden');
        } else {
          fullDueBtn.classList.add('hidden');
        }
      }

      if (settleToggle) {
        settleToggle.addEventListener('click', () => {
          if (!activeSettleCtx) return;
          fullSettlementOn = !fullSettlementOn;
          if (settleConfirmCb) settleConfirmCb.checked = false;
          syncSettleToggleVisual();
          evalSettlementState();
        });
      }
      form.amount.addEventListener('input', () => {
        if (settleConfirmCb) settleConfirmCb.checked = false;
        evalSettlementState();
      });

      billedDueBtn.addEventListener('click', () => {
        if (suggestedBilled > 0) {
          form.amount.value = suggestedBilled.toFixed(2);
          if (settleConfirmCb) settleConfirmCb.checked = false;
          evalSettlementState();
        }
      });
      fullDueBtn.addEventListener('click', () => {
        if (suggestedDue > 0) {
          form.amount.value = suggestedDue.toFixed(2);
          if (settleConfirmCb) settleConfirmCb.checked = false;
          evalSettlementState();
        }
      });
      form.from_ref.addEventListener('change', updateFullDueButton);
      form.to_ref.addEventListener('change', updateFullDueButton);
      updateFullDueButton();

      if (isEdit && $('.cancel-edit-btn', form)) {
        $('.cancel-edit-btn', form).addEventListener('click', () => options.onCancel?.());
      }
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const [fType, fId] = form.from_ref.value.split(':');
        const [tType, tId] = form.to_ref.value.split(':');
        const useFullSettle = !isEdit && fullSettlementOn && Boolean(activeSettleCtx);
        const rawVal = parseFloat(form.amount.value);
        if (useFullSettle) {
          const check = evalSettlementState();
          if (!check.valid) {
            showToast('Enter a valid non-negative settlement amount', 'error');
            return;
          }
          if (check.isLarge && !settleConfirmCb?.checked) {
            showToast('Please confirm the large difference checkbox to close the full balance', 'error');
            settleConfirmCb?.focus();
            return;
          }
        } else if (!Number.isFinite(rawVal) || rawVal <= 0) {
          showToast('Amount must be greater than 0', 'error');
          return;
        }
        const payload = {
          date: form.date.value,
          action_type: 'transfer',
          from_type: fType,
          from_id: Number(fId),
          to_type: tType,
          to_id: Number(tId),
          amount: round2(rawVal),
          note: form.note.value.trim(),
          full_settlement: useFullSettle,
          confirm_large_variance: Boolean(settleConfirmCb?.checked),
        };
        try {
          if (isEdit) {
            await api(`/api/transactions/${tx.id}`, { method: 'PUT', body: payload });
            showToast('Transfer updated');
          } else {
            await api('/api/transactions', { method: 'POST', body: payload });
            showToast(useFullSettle ? 'Full settlement recorded (balance closed to ₹0.00)' : 'Transfer recorded');
          }
          await options.onSuccess?.();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
      return;
    }

    if (tab === 'invest') {
      const walletOpts = (bankCashWallets.length ? bankCashWallets : wallets)
        .map((w) => `<option value="${w.id}">${esc(w.name)}</option>`)
        .join('');
      const existingAssetNames = meta.assets.map((a) => `<option value="${esc(a.name)}">`).join('');

      container.innerHTML = `
        <form class="tx-invest-form space-y-4">
          <datalist id="asset-name-suggestions">${existingAssetNames}</datalist>
          <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label class="block text-xs font-medium text-[var(--text-muted)] mb-1">Date</label>
              <input name="date" type="date" value="${esc(isEdit ? tx.date : todayISO())}" required
                class="w-full px-3 py-2 rounded-xl border text-sm" />
            </div>
            <div>
              <label class="block text-xs font-medium text-[var(--text-muted)] mb-1">Action</label>
              <select name="invest_action" class="w-full px-3 py-2 rounded-xl border text-sm">
                <option value="invest_buy">Buy</option>
                <option value="invest_sell">Sell / Redeem</option>
              </select>
            </div>
            <div>
              <label class="block text-xs font-medium text-[var(--text-muted)] mb-1">Asset Type</label>
              <select name="asset_type" class="w-full px-3 py-2 rounded-xl border text-sm">
                <option value="Silver">Silver</option>
                <option value="Mutual Fund">Mutual Fund</option>
                <option value="Stock">Stock</option>
              </select>
            </div>
            <div>
              <label class="block text-xs font-medium text-[var(--text-muted)] mb-1">Asset Name / Symbol</label>
              <input name="asset_name" list="asset-name-suggestions" type="text" value="${esc(isEdit ? tx.asset_name : 'Silver')}" required
                class="w-full px-3 py-2 rounded-xl border text-sm" />
            </div>
            <div>
              <label class="block text-xs font-medium text-[var(--text-muted)] mb-1">Wallet</label>
              <select name="wallet_id" class="w-full px-3 py-2 rounded-xl border text-sm">
                ${walletOpts}
              </select>
            </div>
            <div>
              <label class="block text-xs font-medium text-[var(--text-muted)] mb-1">Amount (₹)</label>
              <input name="amount" type="number" step="0.01" min="0.01" placeholder="0.00" value="${esc(isEdit ? tx.amount : '')}" required
                class="w-full px-3 py-2 rounded-xl border text-sm font-semibold tabular-nums" />
            </div>
            <div>
              <label class="block text-xs font-medium text-[var(--text-muted)] mb-1">Quantity (Grams / Units)</label>
              <input name="quantity" type="number" step="0.0001" min="0.0001" placeholder="10.0" value="${esc(isEdit ? tx.quantity : '')}" required
                class="w-full px-3 py-2 rounded-xl border text-sm tabular-nums" />
            </div>
            <div>
              <label class="block text-xs font-medium text-[var(--text-muted)] mb-1">Note</label>
              <input name="note" type="text" placeholder="SIP, Spot buy..." value="${esc(isEdit ? tx.note : '')}"
                class="w-full px-3 py-2 rounded-xl border text-sm" />
            </div>
          </div>
          <div class="flex justify-end gap-2">
            ${isEdit ? `<button type="button" class="cancel-edit-btn px-4 py-2.5 rounded-xl glass-btn-ghost text-sm font-semibold">Cancel</button>` : ''}
            <button type="submit" class="px-5 py-2.5 rounded-xl glass-btn-primary text-sm font-semibold transition">
              ${isEdit ? 'Save Changes' : 'Record Investment'}
            </button>
          </div>
        </form>`;

      const form = $('.tx-invest-form', container);
      if (isEdit) {
        form.elements['invest_action'].value = tx.action_type;
        form.asset_type.value = tx.asset_type || 'Silver';
        form.asset_name.value = tx.asset_name || 'Silver';
        if (tx.wallet_id) form.wallet_id.value = String(tx.wallet_id);
      }

      function syncSilverName() {
        if (form.asset_type.value === 'Silver') {
          form.asset_name.value = 'Silver';
          form.asset_name.readOnly = true;
          form.asset_name.classList.add('opacity-75');
        } else {
          if (form.asset_name.value === 'Silver') form.asset_name.value = '';
          form.asset_name.readOnly = false;
          form.asset_name.classList.remove('opacity-75');
        }
      }
      form.asset_type.addEventListener('change', syncSilverName);
      syncSilverName();

      if (isEdit && $('.cancel-edit-btn', form)) {
        $('.cancel-edit-btn', form).addEventListener('click', () => options.onCancel?.());
      }
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const payload = {
          date: form.date.value,
          action_type: form.elements['invest_action'].value,
          asset_type: form.asset_type.value,
          asset_name: form.asset_name.value.trim(),
          wallet_id: Number(form.wallet_id.value),
          amount: round2(parseFloat(form.amount.value)),
          quantity: Number(form.quantity.value),
          note: form.note.value.trim(),
        };
        try {
          if (isEdit) {
            await api(`/api/transactions/${tx.id}`, { method: 'PUT', body: payload });
            showToast('Investment updated');
          } else {
            await api('/api/transactions', { method: 'POST', body: payload });
            showToast('Investment recorded');
          }
          await options.onSuccess?.();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
      return;
    }

    if (tab === 'lend_borrow') {
      const walletOpts = wallets
        .map((w) => `<option value="${w.id}">${esc(w.name)}</option>`)
        .join('');
      const expCatOpts = (meta.categories.expense || [])
        .map((c) => `<option value="${esc(c.name)}">${esc(c.name)}</option>`)
        .join('');
      const peopleListOpts = people
        .map((p) => `<option value="${esc(p.name)}"></option>`)
        .join('');

      let initKind = 'lend';
      let initBorrowMode = 'cash_bank';
      let initCounterparty = '';
      let initWalletId = wallets[0]?.id || '';
      let initCategory = meta.categories.expense.some((c) => c.name === 'Other') ? 'Other' : (meta.categories.expense[0]?.name || 'Other');
      if (isEdit) {
        if (tx.action_type === 'expense' && tx.borrow_mode === 'liability_only') {
          initKind = 'borrow';
          initBorrowMode = 'liability_only';
          initCounterparty = tx.paid_by_person_name || tx.paid_by_label || '';
          initCategory = tx.category_name || initCategory;
        } else {
          initKind = tx.category_name === 'Borrow' ? 'borrow' : 'lend';
          if (initKind === 'lend') {
            initWalletId = tx.from_id || initWalletId;
            initCounterparty = tx.to_name || '';
          } else {
            initWalletId = tx.to_id || initWalletId;
            initCounterparty = tx.from_name || '';
          }
        }
      }

      container.innerHTML = `
        <form class="tx-lb-form space-y-4">
          <datalist id="lb-counterparty-list">${peopleListOpts}</datalist>
          <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
            <div>
              <label class="block text-xs font-medium text-[var(--text-muted)] mb-1">Date</label>
              <input name="date" type="date" value="${esc(isEdit ? tx.date : todayISO())}" required
                class="w-full px-3 py-2 rounded-xl border text-sm" />
            </div>
            <div>
              <label class="block text-xs font-medium text-[var(--text-muted)] mb-1">Type</label>
              <select name="lb_kind" class="w-full px-3 py-2 rounded-xl border text-sm font-semibold">
                <option value="lend">Lend (I Gave)</option>
                <option value="borrow">Borrow (I Took)</option>
              </select>
            </div>
            <div>
              <div class="flex items-center justify-between gap-1 mb-1">
                <label class="text-xs font-medium text-[var(--text-muted)]">Counterparty / Friend</label>
                <span class="lb-person-hint text-[10px] font-semibold"></span>
              </div>
              <input name="counterparty" list="lb-counterparty-list" type="text" placeholder="Type or pick friend..." value="${esc(initCounterparty)}" required
                class="w-full px-3 py-2 rounded-xl border text-sm" />
            </div>
            <div class="lb-wallet-wrap">
              <label class="block text-xs font-medium text-[var(--text-muted)] mb-1">Account / Bank</label>
              <select name="wallet_id" class="w-full px-3 py-2 rounded-xl border text-sm">
                ${walletOpts}
              </select>
            </div>
            <div class="lb-category-wrap hidden">
              <div class="flex items-center justify-between gap-1 mb-1">
                <label class="text-xs font-medium text-[var(--text-muted)]">Category (Optional)</label>
                <span class="text-[10px] font-semibold text-[var(--warn-text)]">No bank credit</span>
              </div>
              <select name="category_name" class="w-full px-3 py-2 rounded-xl border text-sm">
                ${expCatOpts || '<option value="Other">Other</option>'}
              </select>
            </div>
            <div>
              <label class="block text-xs font-medium text-[var(--text-muted)] mb-1">Amount (₹)</label>
              <input name="amount" type="number" step="0.01" min="0.01" placeholder="0.00" value="${esc(isEdit ? tx.amount : '')}" required
                class="w-full px-3 py-2 rounded-xl border text-sm font-semibold tabular-nums" />
            </div>
            <div>
              <label class="block text-xs font-medium text-[var(--text-muted)] mb-1">Note</label>
              <input name="note" type="text" placeholder="Reason, return date..." value="${esc(isEdit ? tx.note : '')}"
                class="w-full px-3 py-2 rounded-xl border text-sm" />
            </div>
          </div>

          <!-- Two Sub-Options Under Borrowed Money -->
          <div class="lb-borrow-mode-wrap hidden space-y-2">
            <div class="flex items-center justify-between gap-2">
              <span class="text-xs font-semibold text-[var(--text-muted)]">How was this borrowed?</span>
              <span class="lb-no-bank-pill hidden text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-[var(--warn-soft)] border border-[var(--warn-border)] text-[var(--warn-text)]">
                No bank account will be credited
              </span>
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <label class="lb-mode-card cursor-pointer glass-subcard p-3 flex items-start gap-2.5 transition" data-mode-card="cash_bank" data-squash-toggle="1">
                <input type="radio" name="borrow_mode" value="cash_bank" class="mt-0.5 w-4 h-4 accent-[var(--accent)] shrink-0" />
                <div class="min-w-0">
                  <div class="text-xs sm:text-sm font-semibold leading-snug">Cash / Bank Received (Credit Account)</div>
                  <div class="text-[11px] text-[var(--text-muted)] mt-0.5">Credits selected Bank / Cash wallet &amp; increases friend payable.</div>
                </div>
              </label>
              <label class="lb-mode-card cursor-pointer glass-subcard p-3 flex items-start gap-2.5 transition" data-mode-card="liability_only" data-squash-toggle="1">
                <input type="radio" name="borrow_mode" value="liability_only" class="mt-0.5 w-4 h-4 accent-[var(--accent)] shrink-0" />
                <div class="min-w-0">
                  <div class="text-xs sm:text-sm font-semibold leading-snug">Friend Paid My Bill (Liability Only — No Bank Credit)</div>
                  <div class="text-[11px] text-[var(--text-muted)] mt-0.5">Adds to friend payable only • Zero credit to Bank, Card, or Cash.</div>
                </div>
              </label>
            </div>
          </div>

          <div class="flex flex-wrap items-center justify-between gap-2">
            <span class="lb-effect-hint text-xs text-[var(--text-muted)]"></span>
            <div class="flex items-center gap-2">
              ${isEdit ? `<button type="button" class="cancel-edit-btn px-4 py-2.5 rounded-xl glass-btn-ghost text-sm font-semibold">Cancel</button>` : ''}
              <button type="submit" class="px-5 py-2.5 rounded-xl glass-btn-primary text-sm font-semibold transition">
                ${isEdit ? 'Save Changes' : 'Save Lend / Borrow'}
              </button>
            </div>
          </div>
        </form>`;

      const form = $('.tx-lb-form', container);
      form.elements['lb_kind'].value = initKind;
      if (initWalletId) form.wallet_id.value = String(initWalletId);
      if (initCategory && form.category_name) {
        if (!Array.from(form.category_name.options).some((o) => o.value === initCategory)) {
          const opt = document.createElement('option');
          opt.value = initCategory;
          opt.textContent = initCategory;
          form.category_name.appendChild(opt);
        }
        form.category_name.value = initCategory;
      }
      const modeRadios = $$('input[name="borrow_mode"]', form);
      modeRadios.forEach((r) => {
        r.checked = r.value === initBorrowMode;
      });

      const personHint = $('.lb-person-hint', form);
      const effectHint = $('.lb-effect-hint', form);
      const modeWrap = $('.lb-borrow-mode-wrap', form);
      const walletWrap = $('.lb-wallet-wrap', form);
      const categoryWrap = $('.lb-category-wrap', form);
      const noBankPill = $('.lb-no-bank-pill', form);

      function getBorrowMode() {
        const checked = modeRadios.find((r) => r.checked);
        return checked ? checked.value : 'cash_bank';
      }

      function updateHints() {
        const kind = form.elements['lb_kind'].value;
        const bMode = getBorrowMode();
        const isLiabilityOnly = kind === 'borrow' && bMode === 'liability_only';

        modeWrap.classList.toggle('hidden', kind !== 'borrow');
        walletWrap.classList.toggle('hidden', isLiabilityOnly);
        form.wallet_id.disabled = isLiabilityOnly;
        categoryWrap.classList.toggle('hidden', !isLiabilityOnly);
        noBankPill.classList.toggle('hidden', !isLiabilityOnly);
        form.note.placeholder = isLiabilityOnly ? 'Dinner bill paid by friend...' : 'Reason, return date...';

        $$('.lb-mode-card', form).forEach((card) => {
          const active = card.dataset.modeCard === bMode;
          card.className = active
            ? 'lb-mode-card cursor-pointer glass-subcard glass-pill-active p-3 flex items-start gap-2.5 transition'
            : 'lb-mode-card cursor-pointer glass-subcard p-3 flex items-start gap-2.5 transition hover:border-white/25';
        });

        const cname = form.counterparty.value.trim();
        const wName = form.wallet_id.selectedOptions[0]?.textContent || 'Wallet';
        const match = state.people.find((p) => p.name.toLowerCase() === cname.toLowerCase());
        if (match && Math.abs(match.balance) >= 0.01) {
          personHint.textContent = match.balance > 0 ? `Owes ₹${match.balance.toFixed(0)}` : `You owe ₹${(-match.balance).toFixed(0)}`;
          personHint.className = `lb-person-hint text-[10px] font-semibold ${match.balance > 0 ? 'text-[var(--pos-text)]' : 'text-[var(--neg-text)]'}`;
        } else if (cname && !match) {
          personHint.textContent = 'New contact';
          personHint.className = 'lb-person-hint text-[10px] font-semibold text-[var(--accent)]';
        } else {
          personHint.textContent = '';
        }

        if (kind === 'lend') {
          effectHint.textContent = `Deducts from ${wName} and adds to ${cname || 'counterparty'}'s Receivable (+₹ owed to you).`;
        } else if (isLiabilityOnly) {
          effectHint.textContent = `No bank, card, or cash wallet credited. Only increases ${cname || 'friend'}'s Payable (-₹ you owe them).`;
        } else {
          effectHint.textContent = `Credits ${wName} and adds to ${cname || 'counterparty'}'s Payable (-₹ you owe them).`;
        }
      }

      form.elements['lb_kind'].addEventListener('change', updateHints);
      modeRadios.forEach((r) => r.addEventListener('change', updateHints));
      form.counterparty.addEventListener('input', updateHints);
      form.wallet_id.addEventListener('change', updateHints);
      updateHints();

      if (isEdit && $('.cancel-edit-btn', form)) {
        $('.cancel-edit-btn', form).addEventListener('click', () => options.onCancel?.());
      }

      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const cname = form.counterparty.value.trim();
        if (!cname) return;
        try {
          let person = state.meta.all_people.find((p) => p.name.toLowerCase() === cname.toLowerCase());
          if (!person || person.is_archived) {
            person = await api('/api/people', { method: 'POST', body: { name: cname } });
          }
          const kind = form.elements['lb_kind'].value;
          const bMode = getBorrowMode();
          const isLiabilityOnly = kind === 'borrow' && bMode === 'liability_only';
          const amt = round2(parseFloat(form.amount.value));
          let payload;
          if (isLiabilityOnly) {
            payload = {
              date: form.date.value,
              action_type: 'expense',
              paid_by_type: 'person',
              paid_by_person_id: person.id,
              amount: amt,
              category_name: form.category_name.value || 'Other',
              is_split: false,
              borrow_mode: 'liability_only',
              note: form.note.value.trim(),
            };
          } else {
            const wid = Number(form.wallet_id.value);
            payload = {
              date: form.date.value,
              action_type: 'transfer',
              from_type: kind === 'lend' ? 'wallet' : 'person',
              from_id: kind === 'lend' ? wid : person.id,
              to_type: kind === 'lend' ? 'person' : 'wallet',
              to_id: kind === 'lend' ? person.id : wid,
              amount: amt,
              category_name: kind === 'lend' ? 'Lend' : 'Borrow',
              borrow_mode: kind === 'borrow' ? 'cash_bank' : '',
              note: form.note.value.trim(),
            };
          }
          if (isEdit) {
            await api(`/api/transactions/${tx.id}`, { method: 'PUT', body: payload });
            showToast(kind === 'lend' ? 'Lend entry updated' : isLiabilityOnly ? 'Bill paid by friend updated' : 'Borrow entry updated');
          } else {
            await api('/api/transactions', { method: 'POST', body: payload });
            showToast(
              kind === 'lend'
                ? `Lent to ${person.name}`
                : isLiabilityOnly
                ? `${person.name} paid bill recorded (Liability Only)`
                : `Borrowed from ${person.name}`
            );
          }
          await options.onSuccess?.();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
      return;
    }

    if (tab === 'reserve') {
      const reserves = state.reserves?.reserves || meta.reserves || [];
      const reserveOpts = reserves.length
        ? reserves
            .map((r) => `<option value="${r.id}">${esc(r.name)} (Saved: ${fmtINR(r.current_amount)})</option>`)
            .join('')
        : `<option value="">No goals created yet</option>`;
      const transferWallets = (state.meta?.wallets || []).filter((w) => w.wallet_type !== 'credit_card');
      const walletOpts =
        transferWallets.map((w) => `<option value="${w.id}">${esc(w.name)} (${fmtINR(w.balance)})</option>`).join('') +
        `<option value="">Keep Isolated (Do Not Debit Wallet)</option>`;

      container.innerHTML = `
        <form class="tx-reserve-form space-y-4">
          <div class="glass-subcard px-3.5 py-2.5 rounded-xl flex flex-wrap items-center justify-between gap-2 border-[var(--pos-border)] bg-[var(--pos-soft)]">
            <div class="text-xs text-[var(--text-secondary)]">
              <span class="font-bold text-[var(--pos-text)]">Transfer to Goal / Reserve:</span>
              Debits the selected <strong>Bank / Cash</strong> account so saved funds are immediately set aside, or choose <strong>Keep Isolated</strong>.
            </div>
            <button type="button" class="qa-new-reserve-btn px-3 py-1 rounded-full glass-btn-ghost text-xs font-semibold shrink-0">+ New Goal</button>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div>
              <label class="block text-xs font-medium text-[var(--text-muted)] mb-1">Date</label>
              <input name="date" type="date" value="${esc(todayISO())}" required
                class="w-full px-3 py-2 rounded-xl border text-sm" />
            </div>
            <div>
              <label class="block text-xs font-medium text-[var(--text-muted)] mb-1">Select Goal / Reserve</label>
              <select name="reserve_id" required class="w-full px-3 py-2 rounded-xl border text-sm">
                ${reserveOpts}
              </select>
            </div>
            <div>
              <label class="block text-xs font-medium text-[var(--text-muted)] mb-1">Debit From Account</label>
              <select name="wallet_id" class="w-full px-3 py-2 rounded-xl border text-sm">
                ${walletOpts}
              </select>
            </div>
            <div>
              <label class="block text-xs font-medium text-[var(--text-muted)] mb-1">Amount (₹)</label>
              <input name="amount" type="number" step="0.01" min="0.01" placeholder="0.00" required
                class="w-full px-3 py-2 rounded-xl border text-sm font-semibold tabular-nums" />
            </div>
            <div>
              <label class="block text-xs font-medium text-[var(--text-muted)] mb-1">Note / Description</label>
              <input name="note" type="text" placeholder="Monthly saving, bonus stash..."
                class="w-full px-3 py-2 rounded-xl border text-sm" />
            </div>
          </div>
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="qa-res-preview text-xs text-[var(--text-muted)] tabular-nums"></div>
            <button type="submit" ${reserves.length === 0 ? 'disabled' : ''} class="px-5 py-2.5 rounded-xl glass-btn-emerald disabled:opacity-45 disabled:cursor-not-allowed text-sm font-semibold transition">
              Add to Reserve
            </button>
          </div>
        </form>`;

      const form = $('.tx-reserve-form', container);
      if (transferWallets.length > 0) {
        form.wallet_id.value = String(transferWallets[0].id);
      }
      function updateQaResPreview() {
        const prev = $('.qa-res-preview', form);
        if (!prev) return;
        const wid = form.wallet_id.value ? Number(form.wallet_id.value) : null;
        const amt = round2(parseFloat(form.amount.value) || 0);
        if (!wid) {
          prev.textContent = 'Isolated mode: Bank & Cash balances will not change.';
          return;
        }
        const w = transferWallets.find((x) => x.id === wid);
        if (!w) {
          prev.textContent = '';
          return;
        }
        const after = round2(Number(w.balance || 0) - amt);
        prev.innerHTML = amt > 0
          ? `${esc(w.name)}: ${fmtINR(w.balance)} → <strong class="${after < 0 ? 'text-[var(--neg-text)]' : 'text-[var(--pos-text)]'}">${fmtINR(after)}</strong>`
          : `${esc(w.name)} available: ${fmtINR(w.balance)} (will be debited)`;
      }
      form.wallet_id.addEventListener('change', updateQaResPreview);
      form.amount.addEventListener('input', updateQaResPreview);
      updateQaResPreview();
      $('.qa-new-reserve-btn', form)?.addEventListener('click', () => {
        openReserveGoalModal(null);
      });

      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const rid = Number(form.reserve_id.value);
        if (!rid) {
          showToast('Please create and select a Goal / Reserve first', 'error');
          return;
        }
        const widVal = form.wallet_id.value ? Number(form.wallet_id.value) : null;
        const payload = {
          date: form.date.value,
          entry_type: 'deposit',
          amount: round2(parseFloat(form.amount.value)),
          note: form.note.value.trim(),
          wallet_id: widVal,
        };
        try {
          await api(`/api/reserves/${rid}/entries`, { method: 'POST', body: payload });
          showToast(widVal ? 'Debited account and added to Reserve' : 'Added to Reserve (isolated from main accounts)');
          await options.onSuccess?.();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    }
  }

  // -------------------------------------------------------------------------
  // Chart.js Visuals
  // -------------------------------------------------------------------------
  function renderCharts() {
    if (typeof Chart === 'undefined' || !state.dashboard) return;
    Chart.defaults.font.family = '"IBM Plex Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    const isDark = document.documentElement.classList.contains('dark');
    const textColor = isDark ? '#98A9C4' : '#536684';
    const gridColor = isDark ? 'rgba(83, 102, 132, 0.16)' : 'rgba(17, 21, 34, 0.08)';
    const tooltipPlugin = {
      backgroundColor: isDark ? 'rgba(17, 21, 34, 0.90)' : 'rgba(255, 255, 255, 0.94)',
      titleColor: isDark ? '#DCE3EF' : '#111522',
      bodyColor: isDark ? 'rgba(220, 227, 239, 0.80)' : '#536684',
      borderColor: isDark ? 'rgba(152, 169, 196, 0.24)' : 'rgba(17, 21, 34, 0.12)',
      borderWidth: 1,
      padding: 10,
      cornerRadius: 12,
      displayColors: true,
    };

    // 1. Asset Allocation Donut
    const alloc = (state.dashboard.charts.allocation || []).filter((x) => x.value > 0);
    const allocCanvas = $('#chart-allocation');
    const allocEmpty = $('#chart-allocation-empty');
    if (state.charts.allocation) {
      state.charts.allocation.destroy();
      state.charts.allocation = null;
    }
    if (alloc.length === 0) {
      allocCanvas.classList.add('hidden');
      allocEmpty.classList.remove('hidden');
    } else {
      allocCanvas.classList.remove('hidden');
      allocEmpty.classList.add('hidden');
      state.charts.allocation = new Chart(allocCanvas, {
        type: 'doughnut',
        data: {
          labels: alloc.map((a) => a.label),
          datasets: [
            {
              data: alloc.map((a) => a.value),
              backgroundColor: [
                isDark ? '#DCE3EF' : '#1E263B',
                isDark ? '#10B981' : '#059669',
                '#98A9C4',
                isDark ? '#F43F5E' : '#E11D48',
              ],
              borderColor: isDark ? 'rgba(17, 21, 34, 0.72)' : 'rgba(255, 255, 255, 0.88)',
              borderWidth: 2,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          cutout: '66%',
          plugins: {
            tooltip: tooltipPlugin,
            legend: { position: 'bottom', labels: { color: textColor, boxWidth: 12, padding: 14, font: { size: 11 } } },
          },
        },
      });
    }

    // 2. Expense Breakdown Bar
    const expData = state.dashboard.charts.expense_breakdown || [];
    $('#chart-expense-scope').textContent = state.dashboard.charts.expense_scope || '';
    const expCanvas = $('#chart-expenses');
    const expEmpty = $('#chart-expenses-empty');
    if (state.charts.expenses) {
      state.charts.expenses.destroy();
      state.charts.expenses = null;
    }
    if (expData.length === 0) {
      expCanvas.classList.add('hidden');
      expEmpty.classList.remove('hidden');
    } else {
      expCanvas.classList.remove('hidden');
      expEmpty.classList.add('hidden');
      state.charts.expenses = new Chart(expCanvas, {
        type: 'bar',
        data: {
          labels: expData.map((x) => x.category),
          datasets: [
            {
              label: 'My Spend (₹)',
              data: expData.map((x) => x.amount),
              backgroundColor: isDark ? 'rgba(152, 169, 196, 0.72)' : 'rgba(48, 61, 89, 0.78)',
              hoverBackgroundColor: isDark ? '#DCE3EF' : '#111522',
              borderColor: isDark ? '#DCE3EF' : '#1E263B',
              borderWidth: 1,
              borderRadius: 8,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
            tooltip: tooltipPlugin,
          },
          scales: {
            x: { ticks: { color: textColor, font: { size: 11 } }, grid: { display: false }, border: { display: false } },
            y: {
              ticks: { color: textColor, font: { size: 11 } },
              grid: { color: gridColor },
              border: { display: false, dash: [4, 4] },
            },
          },
        },
      });
    }
  }

  // -------------------------------------------------------------------------
  // SCREEN 2: PEOPLE
  // -------------------------------------------------------------------------
  function startSettleWithPerson(person) {
    const defaultWallet = state.meta.wallets.find((w) => w.wallet_type !== 'credit_card') || state.meta.wallets[0];
    if (!defaultWallet) return;
    const owesMe = person.balance > 0;
    navigateTo('home', { skipScroll: true });
    state.qaTab = 'transfer';
    $$('.qa-tab-btn').forEach((b) => {
      const active = b.dataset.qaTab === 'transfer';
      b.className = active
        ? 'qa-tab-btn py-2 px-2 rounded-xl text-xs sm:text-sm font-semibold glass-pill-active transition'
        : 'qa-tab-btn py-2 px-2 rounded-xl text-xs sm:text-sm font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] border border-transparent transition';
    });
    renderTransactionForm($('#qa-form-container'), {
      mode: 'create',
      initialTab: 'transfer',
      prefill: {
        fromVal: owesMe ? `person:${person.id}` : `wallet:${defaultWallet.id}`,
        toVal: owesMe ? `wallet:${defaultWallet.id}` : `person:${person.id}`,
        amount: Math.abs(person.balance).toFixed(2),
        note: `Settled up with ${person.name}`,
      },
      onSuccess: () => refreshAll(),
    });
    $('#qa-form-container').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function renderPeopleScreen() {
    const allReceivables = state.people.filter((p) => p.balance >= 0.01);
    const allPayables = state.people.filter((p) => p.balance <= -0.01);
    const allSettled = state.people.filter((p) => Math.abs(p.balance) < 0.01);

    const view = state.peopleView || 'all';
    $$('.people-view-btn').forEach((btn) => {
      const active = btn.dataset.peopleView === view;
      btn.className = active
        ? 'people-view-btn px-3 py-1.5 rounded-full text-xs font-semibold glass-pill-active transition'
        : 'people-view-btn px-3 py-1.5 rounded-full text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] transition';
    });
    const recCol = $('#people-receivables-col');
    const payCol = $('#people-payables-col');
    const colGrid = $('#people-columns-grid');
    if (recCol && payCol && colGrid) {
      recCol.classList.toggle('hidden', view === 'payables');
      payCol.classList.toggle('hidden', view === 'receivables');
      colGrid.className = view === 'all' ? 'grid grid-cols-1 lg:grid-cols-2 gap-4 items-start' : 'grid grid-cols-1 gap-4 items-start';
    }
    Motion.ElasticTabs?.syncAll(false);

    const sortFn = (isRec) => (a, b) => {
      if (state.peopleSort === 'name_asc') return String(a.name).localeCompare(String(b.name));
      if (state.peopleSort === 'status') {
        const ka = isRec ? (a.receivable_status === 'confirmed' ? 0 : 1) : (a.payable_status === 'current_cycle' ? 0 : 1);
        const kb = isRec ? (b.receivable_status === 'confirmed' ? 0 : 1) : (b.payable_status === 'current_cycle' ? 0 : 1);
        if (ka !== kb) return ka - kb;
      }
      return isRec ? b.balance - a.balance : a.balance - b.balance;
    };
    allReceivables.sort(sortFn(true));
    allPayables.sort(sortFn(false));

    const totalReceivables = round2(allReceivables.reduce((s, p) => s + p.balance, 0));
    const totalPayables = round2(allPayables.reduce((s, p) => s + (-p.balance), 0));
    const netBalance = round2(totalReceivables - totalPayables);

    const netCls =
      netBalance > 0.005
        ? 'text-[var(--pos-text)]'
        : netBalance < -0.005
        ? 'text-[var(--neg-text)]'
        : 'text-[var(--text-primary)]';

    $('#people-summary-strip').innerHTML = `
      <div class="glass-card p-4 border-[var(--pos-border)]">
        <div class="text-xs font-medium text-[var(--text-muted)]">Total Receivables</div>
        <div class="text-xl font-bold mt-1">${moneySpan(totalReceivables, 'text-[var(--pos-text)]', true)}</div>
        <div class="text-[11px] text-[var(--text-muted)] mt-0.5">${allReceivables.length} person(s) owe you</div>
      </div>
      <div class="glass-card p-4 border-[var(--neg-border)]">
        <div class="text-xs font-medium text-[var(--text-muted)]">Total Payables</div>
        <div class="text-xl font-bold mt-1">${moneySpan(-totalPayables, 'text-[var(--neg-text)]', totalPayables > 0)}</div>
        <div class="text-[11px] text-[var(--text-muted)] mt-0.5">You owe ${allPayables.length} person(s)</div>
      </div>
      <div class="glass-card p-4 bg-[var(--accent-soft)] border-[var(--accent-border)]">
        <div class="text-xs font-medium text-[var(--accent)]">Net Balance</div>
        <div class="text-xl font-bold mt-1">${moneySpan(netBalance, netCls, true)}</div>
        <div class="text-[11px] text-[var(--text-muted)] mt-0.5">${netBalance > 0.005 ? 'Overall owed to you' : netBalance < -0.005 ? 'Overall you owe' : 'All squared up'}</div>
      </div>`;

    const q = ($('#people-search')?.value || '').trim().toLowerCase();
    const receivables = q ? allReceivables.filter((p) => p.name.toLowerCase().includes(q)) : allReceivables;
    const payables = q ? allPayables.filter((p) => p.name.toLowerCase().includes(q)) : allPayables;
    const settledPeople = q ? allSettled.filter((p) => p.name.toLowerCase().includes(q)) : allSettled;

    const renderCard = (p, isReceivable) => {
      const initial = esc((p.name || '?').charAt(0).toUpperCase());
      const borderAccent = isReceivable
        ? 'border border-[var(--pos-border)] bg-[var(--pos-soft)]'
        : 'border border-[var(--neg-border)] bg-[var(--neg-soft)]';
      const avatarCls = isReceivable
        ? 'bg-[var(--pos-soft)] text-[var(--pos-text)] border border-[var(--pos-border)]'
        : 'bg-[var(--neg-soft)] text-[var(--neg-text)] border border-[var(--neg-border)]';
      const valCls = isReceivable ? 'text-[var(--pos-text)]' : 'text-[var(--neg-text)]';
      const quickBtnCls = isReceivable ? 'glass-btn-emerald' : 'glass-btn-rose';
      const quickLabel = isReceivable ? 'Settle' : 'Pay';
      const recStatus = (p.receivable_status || 'potential') === 'confirmed' ? 'confirmed' : 'potential';
      const payStatus = (p.payable_status || 'current_cycle') === 'deferred' ? 'deferred' : 'current_cycle';
      const statusControls = isReceivable
        ? `
        <div class="status-toggle-group flex items-center gap-1.5 mt-2" data-status-group="1" role="group" aria-label="Receivable certainty for ${esc(p.name)}">
          <button type="button" data-set-receivable-status="confirmed" data-person-id="${p.id}" aria-pressed="${recStatus === 'confirmed'}"
            title="Will be received as and when asked (counted for Cycle 1 bills)"
            class="status-pill-btn ${recStatus === 'confirmed' ? 'status-pill-emerald-active' : 'status-pill-inactive'}">
            <span class="w-1.5 h-1.5 rounded-full pointer-events-none ${recStatus === 'confirmed' ? 'bg-current' : 'bg-[var(--text-muted)]'}"></span>
            <span class="pointer-events-none">Confirmed</span>
          </button>
          <button type="button" data-set-receivable-status="potential" data-person-id="${p.id}" aria-pressed="${recStatus === 'potential'}"
            title="Potential receivable — excluded from Cycle 1 bill coverage"
            class="status-pill-btn ${recStatus === 'potential' ? 'status-pill-rose-active' : 'status-pill-inactive'}">
            <span class="w-1.5 h-1.5 rounded-full pointer-events-none ${recStatus === 'potential' ? 'bg-current' : 'bg-[var(--text-muted)]'}"></span>
            <span class="pointer-events-none">Potential</span>
          </button>
        </div>`
        : `
        <div class="status-toggle-group flex items-center gap-1.5 mt-2" data-status-group="1" role="group" aria-label="Payable timing for ${esc(p.name)}">
          <button type="button" data-set-payable-status="current_cycle" data-person-id="${p.id}" aria-pressed="${payStatus === 'current_cycle'}"
            title="Payable in the current billing cycle (counted in Cycle 1 dues)"
            class="status-pill-btn ${payStatus === 'current_cycle' ? 'status-pill-emerald-active' : 'status-pill-inactive'}">
            <span class="w-1.5 h-1.5 rounded-full pointer-events-none ${payStatus === 'current_cycle' ? 'bg-current' : 'bg-[var(--text-muted)]'}"></span>
            <span class="pointer-events-none">This Cycle</span>
          </button>
          <button type="button" data-set-payable-status="deferred" data-person-id="${p.id}" aria-pressed="${payStatus === 'deferred'}"
            title="Deferred — payable later, excluded from Cycle 1 dues"
            class="status-pill-btn ${payStatus === 'deferred' ? 'status-pill-rose-active' : 'status-pill-inactive'}">
            <span class="w-1.5 h-1.5 rounded-full pointer-events-none ${payStatus === 'deferred' ? 'bg-current' : 'bg-[var(--text-muted)]'}"></span>
            <span class="pointer-events-none">Deferred</span>
          </button>
        </div>`;
      return `
        <div data-person-id="${p.id}"
          class="person-card glass-subcard cursor-pointer rounded-2xl p-3 ${borderAccent} hover:border-[var(--accent-border)]/50 transition flex items-center justify-between gap-3">
          <div class="flex items-start gap-3 min-w-0">
            <div class="w-9 h-9 rounded-full ${avatarCls} flex items-center justify-center font-bold text-xs shrink-0 mt-0.5">${initial}</div>
            <div class="min-w-0">
              <div class="font-bold text-sm truncate">${esc(p.name)}</div>
              <div class="text-[11px] text-[var(--text-muted)]">Tap for ledger →</div>
              ${statusControls}
            </div>
          </div>
          <div class="flex items-center gap-2 shrink-0">
            <div class="text-right">
              <div class="text-sm sm:text-base font-bold tabular-nums">${moneySpan(p.balance, valCls, true)}</div>
            </div>
            <button type="button" data-quick-settle="${p.id}" class="px-3 py-1.5 rounded-full text-[11px] font-semibold ${quickBtnCls} transition">
              ${quickLabel}
            </button>
            <button type="button" data-person-menu="${p.id}" aria-label="Actions for ${esc(p.name)}" class="w-7 h-7 rounded-full glass-btn-ghost flex items-center justify-center text-xs font-bold">&vellip;</button>
          </div>
        </div>`;
    };

    const recEl = $('#people-receivables-list');
    recEl.innerHTML =
      receivables.length === 0
        ? `<div class="py-6 text-center text-xs text-[var(--text-muted)]">No receivables${q ? ' matching search' : ''}.</div>`
        : receivables.map((p) => renderCard(p, true)).join('');

    const payEl = $('#people-payables-list');
    payEl.innerHTML =
      payables.length === 0
        ? `<div class="py-6 text-center text-xs text-[var(--text-muted)]">No payables${q ? ' matching search' : ''}.</div>`
        : payables.map((p) => renderCard(p, false)).join('');

    $('#settled-people-count').textContent = `(${settledPeople.length})`;
    const settledEl = $('#people-settled-list');
    settledEl.classList.toggle('hidden', !state.settledExpanded);
    $('#settled-chevron').textContent = state.settledExpanded ? 'Hide' : 'Show';

    settledEl.innerHTML = settledPeople
      .map(
        (p) => `
        <button type="button" data-person-id="${p.id}" class="person-card glass-subcard text-left px-3.5 py-2.5 rounded-xl hover:border-[var(--accent-border)]/40 flex items-center justify-between text-xs transition">
          <span class="font-semibold">${esc(p.name)}</span>
          <span class="text-[var(--text-muted)] font-medium">${moneySpan(0)}</span>
        </button>`
      )
      .join('');
  }

  $('#people-search').addEventListener('input', () => renderPeopleScreen());

  $('#toggle-settled-people').addEventListener('click', () => {
    state.settledExpanded = !state.settledExpanded;
    renderPeopleScreen();
  });

  $('#people-quick-add-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const inp = $('#people-quick-add-name');
    const name = inp.value.trim();
    if (!name) return;
    try {
      await api('/api/people', { method: 'POST', body: { name } });
      inp.value = '';
      await refreshAll();
      showToast(`Added ${name}`);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  async function _persistPersonCycleStatusRequest(pid, field, nextVal) {
    try {
      return await api(`/api/people/${pid}/status`, { method: 'POST', body: { [field]: nextVal } });
    } catch (err) {
      if (err && /404|405|Not Found|Method Not Allowed/i.test(String(err.message || ''))) {
        return await api(`/api/people/${pid}`, { method: 'PATCH', body: { [field]: nextVal } });
      }
      throw err;
    }
  }

  async function _savePersonCycleStatus(pid, field, nextVal, label) {
    const idx = state.people.findIndex((p) => Number(p.id) === pid);
    if (idx === -1) return;
    const person = state.people[idx];
    const defaultVal = field === 'receivable_status' ? 'potential' : 'current_cycle';
    const prevVal = person[field] || defaultVal;
    if (prevVal === nextVal) return;

    const seq = ++_cycleWriteSeq;
    const pKey = String(pid);
    _pendingCycleWrites[pKey] = { ...(_pendingCycleWrites[pKey] || {}), [field]: { val: nextVal, seq } };
    _writeLocalCyclePref(pid, field, nextVal);

    state.people = state.people.map((p) => (Number(p.id) === pid ? { ...p, [field]: nextVal } : p));
    state.analyticsCache = {};
    renderPeopleScreen();
    if (state.analyticsData) {
      state.analyticsData = _reconcileAnalyticsWithPeople(state.analyticsData, state.people, { force: true });
      if (state.currentScreen === 'analytics') renderAnalyticsScreen();
    }

    try {
      const updated = await _persistPersonCycleStatusRequest(pid, field, nextVal);
      if (_pendingCycleWrites[pKey]?.[field]?.seq === seq) {
        delete _pendingCycleWrites[pKey][field];
        if (Object.keys(_pendingCycleWrites[pKey]).length === 0) delete _pendingCycleWrites[pKey];
      }
      if (updated && updated.id !== undefined) {
        _writeLocalCyclePref(pid, 'receivable_status', updated.receivable_status || 'potential');
        _writeLocalCyclePref(pid, 'payable_status', updated.payable_status || 'current_cycle');
        state.people = state.people.map((p) =>
          Number(p.id) === pid ? { ...p, ...updated, ...(_pendingCycleWrites[pKey] ? { [field]: _pendingCycleWrites[pKey][field]?.val || updated[field] } : {}) } : p
        );
      }
      state.analyticsCache = {};
      renderPeopleScreen();
      if (_cycleRefreshTimer) clearTimeout(_cycleRefreshTimer);
      _cycleRefreshTimer = setTimeout(async () => {
        if (Object.keys(_pendingCycleWrites).length === 0) {
          try {
            await refreshAll({ fresh: true });
          } catch (_) {}
        }
      }, 350);
      showToast(`${person.name} marked as ${label}`);
    } catch (err) {
      if (_pendingCycleWrites[pKey]?.[field]?.seq === seq) {
        delete _pendingCycleWrites[pKey][field];
        if (Object.keys(_pendingCycleWrites[pKey]).length === 0) delete _pendingCycleWrites[pKey];
      }
      _writeLocalCyclePref(pid, field, prevVal);
      state.people = state.people.map((p) => (Number(p.id) === pid ? { ...p, [field]: prevVal } : p));
      state.analyticsCache = {};
      renderPeopleScreen();
      if (state.analyticsData) {
        state.analyticsData = _reconcileAnalyticsWithPeople(state.analyticsData, state.people, { force: true });
        if (state.currentScreen === 'analytics') renderAnalyticsScreen();
      }
      showToast(err.message || 'Could not update status', 'error');
    }
  }

  async function _handleStatusToggleClick(e) {
    const recToggle = e.target.closest('[data-set-receivable-status]');
    if (recToggle) {
      e.preventDefault();
      e.stopPropagation();
      if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
      const pid = Number(recToggle.dataset.personId);
      const nextStatus = recToggle.dataset.setReceivableStatus === 'confirmed' ? 'confirmed' : 'potential';
      await _savePersonCycleStatus(pid, 'receivable_status', nextStatus, nextStatus === 'confirmed' ? 'Confirmed' : 'Potential');
      Motion.SquashToggle?.bounceBySelector(`[data-set-receivable-status="${nextStatus}"][data-person-id="${pid}"]`, 'pill');
      return true;
    }

    const payToggle = e.target.closest('[data-set-payable-status]');
    if (payToggle) {
      e.preventDefault();
      e.stopPropagation();
      if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
      const pid = Number(payToggle.dataset.personId);
      const nextStatus = payToggle.dataset.setPayableStatus === 'deferred' ? 'deferred' : 'current_cycle';
      await _savePersonCycleStatus(pid, 'payable_status', nextStatus, nextStatus === 'deferred' ? 'Deferred' : 'This Cycle');
      Motion.SquashToggle?.bounceBySelector(`[data-set-payable-status="${nextStatus}"][data-person-id="${pid}"]`, 'pill');
      return true;
    }
    return false;
  }

  $('#people-view-tabs')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-people-view]');
    if (!btn) return;
    state.peopleView = btn.dataset.peopleView || 'all';
    renderPeopleScreen();
  });

  $('#people-menu-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    Motion.OriginPopover?.openMenu(e.currentTarget, [
      {
        labelHtml: 'Sort: Highest Amount',
        active: state.peopleSort === 'amount_desc',
        onClick: () => {
          state.peopleSort = 'amount_desc';
          renderPeopleScreen();
        },
      },
      {
        labelHtml: 'Sort: Name (A–Z)',
        active: state.peopleSort === 'name_asc',
        onClick: () => {
          state.peopleSort = 'name_asc';
          renderPeopleScreen();
        },
      },
      {
        labelHtml: 'Sort: Confirmed / This Cycle First',
        active: state.peopleSort === 'status',
        onClick: () => {
          state.peopleSort = 'status';
          renderPeopleScreen();
        },
      },
      { divider: true },
      {
        labelHtml: 'Reset Filters',
        onClick: () => {
          state.peopleView = 'all';
          state.peopleSort = 'amount_desc';
          if ($('#people-search')) $('#people-search').value = '';
          renderPeopleScreen();
        },
      },
    ]);
  });

  $('#people-receivables-list')?.addEventListener('click', _handleStatusToggleClick);
  $('#people-payables-list')?.addEventListener('click', _handleStatusToggleClick);

  document.addEventListener('click', async (e) => {
    if (e.target.closest('.status-toggle-group, [data-set-receivable-status], [data-set-payable-status]')) {
      return;
    }

    const pMenu = e.target.closest('[data-person-menu]');
    if (pMenu) {
      e.preventDefault();
      e.stopPropagation();
      const pid = Number(pMenu.dataset.personMenu);
      const person = state.people.find((p) => p.id === pid);
      if (!person) return;
      Motion.OriginPopover?.openMenu(pMenu, [
        {
          labelHtml: 'View Full Ledger',
          onClick: async () => {
            try {
              const data = await api(`/api/people/${pid}/ledger`);
              openPersonModal(data);
            } catch (err) {
              showToast(err.message, 'error');
            }
          },
        },
        ...(Math.abs(person.balance) >= 0.01
          ? [
              {
                labelHtml: person.balance > 0 ? 'Settle Receivable →' : 'Pay Payable →',
                onClick: () => startSettleWithPerson(person),
              },
            ]
          : []),
        { divider: true },
        {
          labelHtml: 'Archive Contact',
          danger: true,
          onClick: async () => {
            try {
              await api(`/api/people/${pid}`, { method: 'PATCH', body: { is_archived: true } });
              await refreshAll();
              showToast(`Archived ${person.name}`);
            } catch (err) {
              showToast(err.message, 'error');
            }
          },
        },
      ]);
      return;
    }

    const settleQuick = e.target.closest('[data-quick-settle]');
    if (settleQuick) {
      e.preventDefault();
      e.stopPropagation();
      const pid = Number(settleQuick.dataset.quickSettle);
      const person = state.people.find((p) => p.id === pid);
      if (person) startSettleWithPerson(person);
      return;
    }

    if (e.target.closest('.status-toggle-group, [data-set-receivable-status], [data-set-payable-status], [data-quick-settle], [data-person-menu]')) return;
    const card = e.target.closest('.person-card');
    if (!card) return;
    if (e.target.closest('.money-val') && state.privacyBlur) return;
    const pid = Number(card.dataset.personId);
    try {
      const data = await api(`/api/people/${pid}/ledger`);
      openPersonModal(data);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  function fullSettlementBadgeInfo(tx) {
    if (!tx || !tx.settlement_group_id) return { badges: '', subtitle: '' };
    const meta = tx.settlement_meta || null;
    const sub = meta && Number.isFinite(Number(meta.settled_balance)) && Number.isFinite(Number(meta.actual_amount))
      ? `Settled ₹${Number(meta.settled_balance).toFixed(2)} for ₹${Number(meta.actual_amount).toFixed(2)}`
      : '';
    let badges = `<span class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent)]" title="${esc(sub || 'Full Settlement')}">Full Settlement</span>`;
    if (tx.settlement_role === 'variance') {
      const isLoss = tx.action_type === 'expense';
      badges += isLoss
        ? ` <span class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-[var(--neg-soft)] border border-[var(--neg-border)] text-[var(--neg-text)]">Waived / Rounding</span>`
        : ` <span class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-[var(--pos-soft)] border border-[var(--pos-border)] text-[var(--pos-text)]">Discount / Extra Gain</span>`;
    }
    return { badges, subtitle: sub };
  }

  function openPersonModal(data) {
    state.openPersonModalData = data;
    const { person, entries } = data;
    $('#pm-name').textContent = person.name;
    const balEl = $('#pm-balance-label');
    if (person.balance > 0.005) {
      balEl.innerHTML = `<span class="text-[var(--pos-text)]">Owes you ${fmtINR(person.balance)}</span>`;
    } else if (person.balance < -0.005) {
      balEl.innerHTML = `<span class="text-[var(--neg-text)]">You owe ${fmtINR(-person.balance)}</span>`;
    } else {
      balEl.innerHTML = `<span class="text-[var(--text-muted)]">All settled (₹0.00)</span>`;
    }

    const settleBtn = $('#pm-settle-btn');
    if (Math.abs(person.balance) >= 0.01) {
      settleBtn.classList.remove('hidden');
      settleBtn.onclick = () => {
        state.openPersonModalData = null;
        $('#person-modal').classList.add('hidden');
        startSettleWithPerson(person);
      };
    } else {
      settleBtn.classList.add('hidden');
    }

    const listEl = $('#pm-entries');
    const filteredEntries = entries.filter((en) => !undoQueue.isPendingKey(`tx:${en.id}`));
    if (filteredEntries.length === 0) {
      listEl.innerHTML = `<div class="text-xs text-[var(--text-muted)] text-center py-6">No transactions recorded with ${esc(person.name)} yet.</div>`;
    } else {
      listEl.innerHTML = filteredEntries
        .map((en) => {
          const cls = en.delta >= 0 ? 'text-[var(--pos-text)]' : 'text-[var(--neg-text)]';
          const libBadge = en.borrow_mode === 'liability_only'
            ? `<span class="ml-1.5 text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-[var(--warn-soft)] border border-[var(--warn-border)] text-[var(--warn-text)]">Liability Only</span>`
            : '';
          const fs = fullSettlementBadgeInfo(en);
          const subLine = fs.subtitle && (!en.note || !en.note.includes('Settled ₹'))
            ? ` • ${fs.subtitle}`
            : '';
          return `
            <div data-undo-key="tx:${en.id}" class="glass-subcard p-3 rounded-2xl flex items-center justify-between gap-2">
              <div class="min-w-0">
                <div class="flex flex-wrap items-center gap-1.5 text-xs font-semibold">
                  <span class="truncate">${esc(en.summary)}</span>${libBadge}${fs.badges}
                </div>
                <div class="text-[11px] text-[var(--text-muted)]">${esc(en.date)}${en.note ? ' • ' + esc(en.note) : ''}${esc(subLine)}</div>
              </div>
              <div class="flex items-center gap-2 shrink-0">
                <div class="text-xs sm:text-sm font-bold ${cls} tabular-nums">${fmtINR(en.delta, true)}</div>
                ${holdBtnHtml({
                  label: 'Delete',
                  holdLabel: 'Hold...',
                  cls: 'px-2.5 py-1 rounded-full glass-btn-rose text-[10px] font-semibold',
                  minWidthCls: 'min-w-[54px]',
                  attrs: `data-delete-tx="${en.id}"`,
                })}
              </div>
            </div>`;
        })
        .join('');
    }
    $('#person-modal').classList.remove('hidden');
  }

  $('#pm-close-btn').addEventListener('click', () => {
    state.openPersonModalData = null;
    $('#person-modal').classList.add('hidden');
  });

  // -------------------------------------------------------------------------
  // SCREEN 3: INVESTMENTS
  // -------------------------------------------------------------------------
  function renderInvestmentsScreen() {
    if (!state.investments) return;
    const { summary, silver, silver_logs, mf_stocks } = state.investments;

    // Sync Investments ElasticTabs & filter toggles
    const iTab = state.invTab || 'all';
    $$('.inv-tab-btn').forEach((btn) => {
      const act = btn.dataset.invTab === iTab;
      btn.className = act
        ? 'inv-tab-btn px-3 py-1.5 rounded-full text-xs font-semibold glass-pill-active transition'
        : 'inv-tab-btn px-3 py-1.5 rounded-full text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] transition';
    });
    const hideZeroBtn = $('#inv-hide-zero-btn');
    if (hideZeroBtn) {
      hideZeroBtn.className = state.invHideZero
        ? 'inv-hide-zero-btn px-3 py-1.5 rounded-xl glass-pill-active text-xs font-semibold transition'
        : 'inv-hide-zero-btn px-3 py-1.5 rounded-xl glass-btn-ghost text-xs font-semibold transition';
    }
    $('#inv-silver-card')?.classList.toggle('hidden', iTab === 'mf_stocks' || iTab === 'trades');
    $('#inv-mf-card')?.classList.toggle('hidden', iTab === 'silver' || iTab === 'trades');
    $('#inv-trades-card')?.classList.toggle('hidden', iTab === 'silver' || iTab === 'mf_stocks');
    Motion.ElasticTabs?.syncAll(false);

    const pnlCls = summary.unrealized_pnl >= 0 ? 'text-[var(--pos-text)]' : 'text-[var(--neg-text)]';
    $('#inv-summary-strip').innerHTML = `
      <div class="glass-card p-4">
        <div class="text-xs text-[var(--text-muted)]">Total Invested Cost</div>
        <div class="text-lg font-bold mt-1">${moneySpan(summary.total_invested)}</div>
      </div>
      <div class="glass-card p-4">
        <div class="text-xs text-[var(--text-muted)]">Current Market Value</div>
        <div class="text-lg font-bold mt-1">${moneySpan(summary.total_current_value, 'text-[var(--accent)]')}</div>
      </div>
      <div class="glass-card p-4">
        <div class="text-xs text-[var(--text-muted)]">Unrealized P&amp;L</div>
        <div class="text-lg font-bold mt-1">${moneySpan(summary.unrealized_pnl, pnlCls, true)} <span class="text-xs font-semibold ${pnlCls}">(${summary.unrealized_pnl_pct >= 0 ? '+' : ''}${summary.unrealized_pnl_pct.toFixed(2)}%)</span></div>
      </div>`;

    if (silver) {
      const sPnlCls = silver.unrealized_pnl >= 0 ? 'text-[var(--pos-text)]' : 'text-[var(--neg-text)]';
      const logsHtml =
        silver_logs.length === 0
          ? `<div class="text-xs text-[var(--text-muted)] py-2">No Silver buys/sells logged yet. Use "Invest / Redeem" on Home.</div>`
          : `<div class="overflow-x-auto">
              <table class="w-full text-left text-xs">
                <thead class="text-[var(--text-muted)] border-b border-[var(--border-hairline-color)]">
                  <tr>
                    <th class="py-1.5 pr-3">Date</th>
                    <th class="py-1.5 pr-3">Action</th>
                    <th class="py-1.5 pr-3 text-right">Grams</th>
                    <th class="py-1.5 pr-3 text-right">Amount ₹</th>
                    <th class="py-1.5 pr-3 text-right">Rate ₹/g</th>
                    <th class="py-1.5 pr-3">Wallet</th>
                    <th class="py-1.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody>
                  ${silver_logs
                    .map(
                      (l) => `
                    <tr data-undo-key="tx:${l.id}" class="glass-table-row">
                      <td class="py-1.5 pr-3">${esc(l.date)}</td>
                      <td class="py-1.5 pr-3 font-semibold ${l.action_type === 'invest_buy' ? 'text-[var(--accent)]' : 'text-[var(--warn-text)]'}">${l.action_type === 'invest_buy' ? 'Buy' : 'Sell'}</td>
                      <td class="py-1.5 pr-3 text-right tabular-nums">${l.quantity} g</td>
                      <td class="py-1.5 pr-3 text-right tabular-nums">${moneySpan(l.amount)}</td>
                      <td class="py-1.5 pr-3 text-right tabular-nums">₹${l.rate_per_gram.toFixed(2)}/g</td>
                      <td class="py-1.5 pr-3 text-[var(--text-muted)]">${esc(l.wallet_name)}</td>
                      <td class="py-1.5 text-right">
                        ${holdBtnHtml({
                          label: 'Delete',
                          holdLabel: 'Hold...',
                          cls: 'px-2 py-0.5 rounded-lg glass-btn-rose text-[10px] font-semibold',
                          minWidthCls: 'min-w-[54px]',
                          attrs: `data-delete-tx="${l.id}"`,
                        })}
                      </td>
                    </tr>`
                    )
                    .join('')}
                </tbody>
              </table>
            </div>`;

      $('#inv-silver-card').innerHTML = `
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div class="flex items-center gap-2">
              <span class="px-2.5 py-0.5 rounded-full bg-[var(--bg-well)] border border-[var(--border-strong)] text-[11px] font-bold silver-text">SILVER</span>
              <h3 class="text-base font-bold silver-text">Silver Holdings (Personal)</h3>
            </div>
            <p class="text-xs text-[var(--text-muted)] mt-0.5">Weighted Avg Buy Rate: ₹${silver.avg_buy_price.toFixed(2)}/g</p>
          </div>
          <form id="silver-spot-form" class="flex items-center gap-2">
            <label class="text-xs font-medium text-[var(--text-muted)]">Spot Price (₹/g):</label>
            <input id="silver-spot-input" type="number" step="0.01" min="0" value="${silver.current_price}"
              class="w-28 px-2.5 py-1.5 rounded-xl border text-xs sm:text-sm font-semibold text-right tabular-nums" />
            <button type="submit" class="px-3 py-1.5 rounded-xl glass-btn-primary text-xs font-semibold">Update</button>
          </form>
        </div>

        <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
          <div class="glass-subcard p-3 rounded-xl">
            <div class="text-[11px] text-[var(--text-muted)]">Total Grams Held</div>
            <div class="text-sm sm:text-base font-bold mt-0.5 tabular-nums">${silver.quantity} g</div>
          </div>
          <div class="glass-subcard p-3 rounded-xl">
            <div class="text-[11px] text-[var(--text-muted)]">Invested Cost</div>
            <div class="text-sm sm:text-base font-bold mt-0.5">${moneySpan(silver.invested_cost)}</div>
          </div>
          <div class="glass-subcard p-3 rounded-xl">
            <div class="text-[11px] text-[var(--text-muted)]">Current Value</div>
            <div class="text-sm sm:text-base font-bold mt-0.5">${moneySpan(silver.current_value, 'text-[var(--accent)]')}</div>
          </div>
          <div class="glass-subcard p-3 rounded-xl">
            <div class="text-[11px] text-[var(--text-muted)]">Silver P&amp;L</div>
            <div class="text-sm sm:text-base font-bold mt-0.5">${moneySpan(silver.unrealized_pnl, sPnlCls, true)} <span class="text-[11px] ${sPnlCls}">(${silver.unrealized_pnl_pct.toFixed(1)}%)</span></div>
          </div>
        </div>

        <div class="pt-2 border-t border-[var(--border-hairline-color)]">
          <div class="text-xs font-semibold text-[var(--text-muted)] mb-2">Silver Activity Log</div>
          ${logsHtml}
        </div>`;

      $('#silver-spot-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const price = round2(parseFloat($('#silver-spot-input').value) || 0);
        try {
          await api(`/api/assets/${silver.id}/price`, { method: 'PATCH', body: { current_price: price } });
          await refreshAll();
          showToast('Silver spot price updated');
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    }

    let mfList = mf_stocks.filter((a) => !state.invHideZero || Number(a.quantity || 0) > 0.0001);
    if (state.invSort === 'pnl_desc') {
      mfList = [...mfList].sort((a, b) => Number(b.unrealized_pnl || 0) - Number(a.unrealized_pnl || 0));
    } else if (state.invSort === 'name_asc') {
      mfList = [...mfList].sort((a, b) => String(a.name).localeCompare(String(b.name)));
    } else {
      mfList = [...mfList].sort((a, b) => Number(b.current_value || 0) - Number(a.current_value || 0));
    }

    const tbody = $('#inv-mf-tbody');
    if (mfList.length === 0) {
      tbody.innerHTML = `<tr><td colspan="8" class="px-4 py-6 text-center text-xs text-[var(--text-muted)]">No matching Mutual Funds or Stocks${state.invHideZero ? ' (zero-quantity hidden)' : ''}. Use "Invest / Redeem" on Home.</td></tr>`;
    } else {
      tbody.innerHTML = mfList
        .map((a) => {
          const pCls = a.unrealized_pnl >= 0 ? 'text-[var(--pos-text)]' : 'text-[var(--neg-text)]';
          return `
            <tr class="glass-table-row transition">
              <td class="px-4 py-3 font-semibold">${esc(a.name)}</td>
              <td class="px-3 py-3 text-xs text-[var(--text-muted)]">${esc(a.asset_type)}</td>
              <td class="px-3 py-3 text-right tabular-nums">${a.quantity}</td>
              <td class="px-3 py-3 text-right tabular-nums">₹${a.avg_buy_price.toFixed(2)}</td>
              <td class="px-3 py-3 text-right">${moneySpan(a.invested_cost)}</td>
              <td class="px-3 py-3 text-right">
                <div class="inline-flex items-center gap-1">
                  <input type="number" step="0.01" min="0" value="${a.current_price}" data-asset-price-input="${a.id}"
                    class="w-20 px-2 py-1 rounded-lg border text-xs text-right tabular-nums" />
                  <button type="button" data-save-asset-price="${a.id}" class="px-2 py-1 rounded-lg glass-btn-primary text-[11px] font-semibold">Save</button>
                </div>
              </td>
              <td class="px-3 py-3 text-right">${moneySpan(a.current_value, 'font-semibold')}</td>
              <td class="px-4 py-3 text-right ${pCls} font-semibold tabular-nums">
                ${moneySpan(a.unrealized_pnl, '', true)} <span class="text-[11px]">(${a.unrealized_pnl_pct.toFixed(1)}%)</span>
              </td>
            </tr>`;
        })
        .join('');
    }

    const trades = (state.invTrades || []).filter((t) => !undoQueue.isPendingKey(`tx:${t.id}`));
    const trCnt = $('#inv-trades-count');
    if (trCnt) trCnt.textContent = `${trades.length} trade(s)`;
    const trTbody = $('#inv-trades-tbody');
    if (trTbody) {
      if (trades.length === 0) {
        trTbody.innerHTML = `<tr><td colspan="7" class="px-4 py-6 text-center text-xs text-[var(--text-muted)]">No investment buy or sell trades recorded yet.</td></tr>`;
      } else {
        trTbody.innerHTML = trades
          .map((t) => {
            const isBuy = t.action_type === 'invest_buy';
            return `
              <tr data-undo-key="tx:${t.id}" class="glass-table-row">
                <td class="px-5 py-2.5 whitespace-nowrap">${esc(t.date)}</td>
                <td class="px-3 py-2.5 font-semibold ${isBuy ? 'text-[var(--accent)]' : 'text-[var(--warn-text)]'}">${isBuy ? 'Buy' : 'Sell'}</td>
                <td class="px-3 py-2.5 font-semibold">${esc(t.asset_name || t.category_name)}</td>
                <td class="px-3 py-2.5 text-right tabular-nums">${t.quantity}${t.asset_type === 'Silver' ? ' g' : ''}</td>
                <td class="px-3 py-2.5 text-right font-bold tabular-nums">${moneySpan(t.amount)}</td>
                <td class="px-3 py-2.5 text-xs text-[var(--text-muted)]">${esc(t.wallet_name || '—')}</td>
                <td class="px-5 py-2.5 text-right">
                  ${holdBtnHtml({
                    label: 'Delete',
                    holdLabel: 'Hold...',
                    cls: 'px-2 py-1 rounded-lg glass-btn-rose text-[11px] font-semibold',
                    minWidthCls: 'min-w-[58px]',
                    attrs: `data-delete-tx="${t.id}"`,
                  })}
                </td>
              </tr>`;
          })
          .join('');
      }
    }
  }

  $('#inv-subtabs')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-inv-tab]');
    if (!btn) return;
    state.invTab = btn.dataset.invTab || 'all';
    renderInvestmentsScreen();
  });

  $('#inv-hide-zero-btn')?.addEventListener('click', () => {
    state.invHideZero = !state.invHideZero;
    renderInvestmentsScreen();
  });

  $('#inv-menu-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    Motion.OriginPopover?.openMenu(e.currentTarget, [
      { labelHtml: 'Sort by Current Value', active: state.invSort === 'value_desc', onClick: () => { state.invSort = 'value_desc'; renderInvestmentsScreen(); } },
      { labelHtml: 'Sort by P&amp;L', active: state.invSort === 'pnl_desc', onClick: () => { state.invSort = 'pnl_desc'; renderInvestmentsScreen(); } },
      { labelHtml: 'Sort by Name (A–Z)', active: state.invSort === 'name_asc', onClick: () => { state.invSort = 'name_asc'; renderInvestmentsScreen(); } },
      { divider: true },
      { labelHtml: '+ Buy / Sell Investment', onClick: () => $('#inv-quick-add-btn')?.click() },
    ]);
  });

  document.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-save-asset-price]');
    if (!btn) return;
    const aid = Number(btn.dataset.saveAssetPrice);
    const inp = $(`[data-asset-price-input="${aid}"]`);
    if (!inp) return;
    try {
      await api(`/api/assets/${aid}/price`, {
        method: 'PATCH',
        body: { current_price: round2(parseFloat(inp.value) || 0) },
      });
      await refreshAll();
      showToast('Price / NAV updated');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // -------------------------------------------------------------------------
  // SCREEN 3B: SAVINGS & RESERVES (Strictly Isolated)
  // -------------------------------------------------------------------------
  function renderReservesScreen() {
    const overview = state.reserves;
    if (!overview) return;
    const { summary, reserves, entries } = overview;

    const barPct = summary.total_target > 0 ? Math.min(100, Math.max(0, summary.overall_pct)) : 0;
    const remTotal = round2(Math.max(0, summary.total_target - summary.total_reserved));

    $('#reserves-summary-strip').innerHTML = `
      <div class="glass-card p-5 bg-[var(--accent-soft)] flex flex-col justify-between gap-2" style="border-color: var(--accent-border);">
        <div>
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-semibold text-[var(--accent)]">Total Reserved Funds</span>
            <span class="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent)]">Excluded from Net Worth</span>
          </div>
          <div class="kpi-figure text-2xl sm:text-3xl font-bold mt-2 text-[var(--text-primary)]">${moneySpan(summary.total_reserved)}</div>
        </div>
        <div class="text-xs text-[var(--text-muted)]">Across ${summary.goal_count} active goal(s) / sinking fund(s)</div>
      </div>

      <div class="glass-card p-4 sm:p-5 flex flex-col justify-between gap-3">
        <div class="flex items-start justify-between gap-2">
          <div>
            <div class="text-xs font-medium text-[var(--text-muted)]">Total Target Amount &amp; Overall Progress</div>
            <div class="text-xl sm:text-2xl font-bold mt-1 text-[var(--accent)]">
              ${summary.total_target > 0 ? moneySpan(summary.total_target) : '<span class="text-[var(--text-muted)] text-base">No targets set</span>'}
            </div>
          </div>
          <span class="px-2.5 py-1 rounded-full glass-pill-active text-xs font-bold tabular-nums">
            ${summary.total_target > 0 ? `${summary.overall_pct.toFixed(1)}%` : 'Open'}
          </span>
        </div>
        <div class="space-y-1.5">
          <div class="w-full h-2 rounded-full bg-[var(--bg-well)] overflow-hidden">
            <div class="h-full rounded-full bg-gradient-to-r from-[#10B981] to-[#38BDF8] transition-all duration-300" style="width:${barPct}%"></div>
          </div>
          <div class="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
            <span>${summary.total_target > 0 ? `Remaining: ${fmtINR(remTotal)}` : 'Set target amounts on goals to track progress'}</span>
            <span>${summary.total_target > 0 ? `${fmtINR(summary.total_reserved)} / ${fmtINR(summary.total_target)}` : ''}</span>
          </div>
        </div>
      </div>`;

    const grid = $('#reserves-goals-grid');
    $$('.res-filter-btn').forEach((btn) => {
      const act = btn.dataset.resFilter === (state.resFilter || 'all');
      btn.className = act
        ? 'res-filter-btn px-2.5 py-1 rounded-full text-[11px] font-semibold glass-pill-active transition'
        : 'res-filter-btn px-2.5 py-1 rounded-full text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] transition';
    });
    Motion.ElasticTabs?.syncAll(false);

    let visibleReserves = (reserves || []).filter((r) => !undoQueue.isPendingKey(`reserve:${r.id}`));
    if (state.resFilter === 'completed') {
      visibleReserves = visibleReserves.filter((r) => r.target_amount > 0 && r.current_amount >= r.target_amount - 0.005);
    } else if (state.resFilter === 'active') {
      visibleReserves = visibleReserves.filter((r) => !(r.target_amount > 0 && r.current_amount >= r.target_amount - 0.005));
    }
    if (state.resSort === 'saved_desc') {
      visibleReserves = [...visibleReserves].sort((a, b) => Number(b.current_amount || 0) - Number(a.current_amount || 0));
    } else if (state.resSort === 'pct_desc') {
      visibleReserves = [...visibleReserves].sort((a, b) => Number(b.progress_pct || 0) - Number(a.progress_pct || 0));
    } else if (state.resSort === 'name_asc') {
      visibleReserves = [...visibleReserves].sort((a, b) => String(a.name).localeCompare(String(b.name)));
    }

    if (visibleReserves.length === 0) {
      grid.innerHTML = `
        <div class="md:col-span-2 lg:col-span-3 glass-card p-8 text-center space-y-3">
          <div class="text-sm font-semibold">${reserves.length === 0 ? 'No Savings Goals or Reserves yet' : 'No matching goals in this filter'}</div>
          <p class="text-xs text-[var(--text-muted)] max-w-md mx-auto">
            Create separate sinking funds like Travel Fund, Emergency Reserve, or Gadget Upgrade. All balances here stay completely separate from your bank accounts and Net Worth.
          </p>
          <button type="button" id="reserves-empty-new-btn" class="px-4 py-2 rounded-xl glass-btn-primary text-xs font-semibold">
            + New Goal / Reserve
          </button>
        </div>`;
      $('#reserves-empty-new-btn')?.addEventListener('click', () => openReserveGoalModal(null));
    } else {
      grid.innerHTML = visibleReserves
        .map((r) => {
          const hasTarget = r.target_amount > 0;
          const pctWidth = hasTarget ? Math.min(100, Math.max(0, r.progress_pct)) : 0;
          const completed = hasTarget && r.current_amount >= r.target_amount - 0.005;
          return `
            <div data-undo-key="reserve:${r.id}" class="glass-card glass-card-interactive rounded-[28px] p-4 flex flex-col justify-between gap-3.5">
              <div class="space-y-3">
                <div class="flex items-start justify-between gap-2">
                  <div class="min-w-0">
                    <h4 class="text-sm sm:text-base font-bold truncate">${esc(r.name)}</h4>
                    ${r.target_date ? `<div class="text-[11px] text-[var(--accent)] font-medium mt-0.5">Target Date: ${esc(fmtShortDate(r.target_date))} (${esc(r.target_date)})</div>` : ''}
                  </div>
                  <div class="flex items-center gap-1.5 shrink-0">
                    <span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${
                      completed
                        ? 'bg-[var(--pos-soft)] border border-[var(--pos-border)] text-[var(--pos-text)]'
                        : hasTarget
                        ? 'glass-pill-active'
                        : 'bg-[var(--bg-well)] border border-[var(--border-hairline-color)] text-[var(--text-muted)]'
                    }">
                      ${completed ? 'Funded ✓' : hasTarget ? `${r.progress_pct.toFixed(1)}%` : 'Open Fund'}
                    </span>
                    <button type="button" data-res-menu="${r.id}" aria-label="Goal options" class="w-6 h-6 rounded-full glass-btn-ghost flex items-center justify-center text-xs font-bold">&vellip;</button>
                  </div>
                </div>

                <div class="grid grid-cols-3 gap-2 text-[11px]">
                  <div class="glass-subcard p-2.5 rounded-xl">
                    <div class="text-[var(--text-muted)]">Saved</div>
                    <div class="text-xs sm:text-sm font-bold mt-0.5 text-[var(--pos-text)]">${moneySpan(r.current_amount)}</div>
                  </div>
                  <div class="glass-subcard p-2.5 rounded-xl">
                    <div class="text-[var(--text-muted)]">Target</div>
                    <div class="text-xs sm:text-sm font-bold mt-0.5">${hasTarget ? moneySpan(r.target_amount) : '<span class="text-[var(--text-muted)] font-normal">None</span>'}</div>
                  </div>
                  <div class="glass-subcard p-2.5 rounded-xl">
                    <div class="text-[var(--text-muted)]">Remaining</div>
                    <div class="text-xs sm:text-sm font-bold mt-0.5 text-[var(--accent)]">${hasTarget ? moneySpan(r.remaining_amount) : '<span class="text-[var(--text-muted)] font-normal">—</span>'}</div>
                  </div>
                </div>

                ${
                  hasTarget
                    ? `<div class="w-full h-2 rounded-full bg-[var(--bg-well)] overflow-hidden">
                        <div class="h-full rounded-full ${completed ? 'bg-[var(--pos)]' : 'bg-gradient-to-r from-[#10B981] to-[#38BDF8]'} transition-all duration-300" style="width:${pctWidth}%"></div>
                      </div>`
                    : ''
                }
                ${r.notes ? `<p class="text-xs text-[var(--text-muted)] line-clamp-2">${esc(r.notes)}</p>` : ''}
              </div>

              <div class="flex flex-wrap items-center gap-1.5 pt-2 border-t border-[var(--border-hairline-color)]">
                <button type="button" data-res-deposit="${r.id}" class="flex-1 px-2.5 py-1.5 rounded-xl glass-btn-emerald text-[11px] font-semibold">
                  + Deposit
                </button>
                <button type="button" data-res-withdraw="${r.id}" ${r.current_amount <= 0 ? 'disabled' : ''}
                  class="flex-1 px-2.5 py-1.5 rounded-xl glass-btn-rose disabled:opacity-40 disabled:cursor-not-allowed text-[11px] font-semibold">
                  Withdraw
                </button>
                <button type="button" data-res-edit="${r.id}" class="px-2.5 py-1.5 rounded-xl glass-btn-ghost text-[11px] font-semibold">
                  Edit
                </button>
                ${holdBtnHtml({
                  label: 'Delete',
                  holdLabel: 'Hold...',
                  cls: 'px-2.5 py-1.5 rounded-xl glass-btn-ghost text-[var(--neg-text)] text-[11px] font-semibold',
                  minWidthCls: 'min-w-[64px]',
                  attrs: `data-res-delete="${r.id}"`,
                })}
              </div>
            </div>`;
        })
        .join('');
    }

    const visibleEntries = entries.filter((en) => !undoQueue.isPendingKey(`res_entry:${en.id}`));
    $('#reserves-log-count').textContent = `${visibleEntries.length} entr${visibleEntries.length === 1 ? 'y' : 'ies'}`;
    const tbody = $('#reserves-log-tbody');
    if (visibleEntries.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" class="px-4 py-6 text-center text-xs text-[var(--text-muted)]">No reserve deposits or withdrawals yet.</td></tr>`;
    } else {
      tbody.innerHTML = visibleEntries
        .map((en) => {
          const isDep = en.entry_type === 'deposit';
          const badgeCls = isDep
            ? 'bg-[var(--pos-soft)] text-[var(--pos-text)] border border-[var(--pos-border)]'
            : 'bg-[var(--neg-soft)] text-[var(--neg-text)] border border-[var(--neg-border)]';
          const amtCls = isDep ? 'text-[var(--pos-text)]' : 'text-[var(--neg-text)]';
          const modeLabel = en.wallet_name
            ? `<span class="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent-border)]">${isDep ? `From ${esc(en.wallet_name)}` : `To ${esc(en.wallet_name)}`}</span>`
            : `<span class="text-[10px] px-2 py-0.5 rounded-full bg-[var(--bg-well)] border border-[var(--border-hairline-color)] text-[var(--text-muted)]">Isolated</span>`;
          return `
            <tr data-undo-key="res_entry:${en.id}" class="glass-table-row">
              <td class="px-4 py-2.5 whitespace-nowrap">${esc(en.date)}</td>
              <td class="px-3 py-2.5 font-semibold">${esc(en.reserve_name)}</td>
              <td class="px-3 py-2.5">
                <span class="text-[10px] font-bold px-2 py-0.5 rounded-full ${badgeCls}">${isDep ? 'Deposit' : 'Withdrawal'}</span>
              </td>
              <td class="px-3 py-2.5 whitespace-nowrap">${modeLabel}</td>
              <td class="px-3 py-2.5 text-right font-bold ${amtCls}">${moneySpan(isDep ? en.amount : -en.amount, '', true)}</td>
              <td class="px-3 py-2.5 text-xs text-[var(--text-muted)]">${esc(en.note || '—')}</td>
              <td class="px-4 py-2.5 text-right whitespace-nowrap">
                <div class="inline-flex items-center gap-1.5">
                  <button type="button" data-link-res-entry="${en.id}" class="px-2 py-1 rounded-lg glass-btn-ghost text-[11px] font-semibold">
                    ${en.wallet_name ? 'Change Wallet' : 'Link Wallet'}
                  </button>
                  ${holdBtnHtml({
                    label: 'Delete',
                    holdLabel: 'Hold...',
                    cls: 'px-2 py-1 rounded-lg glass-btn-rose text-[11px] font-semibold',
                    minWidthCls: 'min-w-[58px]',
                    attrs: `data-del-res-entry="${en.id}"`,
                  })}
                </div>
              </td>
            </tr>`;
        })
        .join('');
    }
  }

  function _reserveBankCashWallets() {
    return (state.meta?.wallets || []).filter((w) => w.wallet_type !== 'credit_card');
  }

  function _reserveWalletOptionsHtml(walletsFirst = true) {
    const list = _reserveBankCashWallets();
    const wOpts = list.map((w) => `<option value="${w.id}">${esc(w.name)} (${fmtINR(w.balance)})</option>`).join('');
    const isoOpt = `<option value="">Keep Isolated (Do Not Affect Bank / Cash)</option>`;
    return walletsFirst && list.length > 0 ? wOpts + isoOpt : isoOpt + wOpts;
  }

  function _updateRgmWalletHint() {
    const hint = $('#rgm-wallet-hint');
    if (!hint) return;
    const initAmt = round2(parseFloat($('#rgm-initial').value) || 0);
    const wid = $('#rgm-wallet').value ? Number($('#rgm-wallet').value) : null;
    if (initAmt <= 0) {
      hint.textContent = 'Set Initial Amount > 0 to fund from the selected account when creating this goal.';
      return;
    }
    if (!wid) {
      hint.textContent = 'Isolated: Initial amount will be added without debiting any Bank/Cash wallet.';
      return;
    }
    const w = _reserveBankCashWallets().find((x) => x.id === wid);
    if (!w) {
      hint.textContent = '';
      return;
    }
    const after = round2(Number(w.balance || 0) - initAmt);
    hint.innerHTML = `Debits ${esc(w.name)}: ${fmtINR(w.balance)} → <strong class="${after < 0 ? 'text-[var(--neg-text)]' : 'text-[var(--pos-text)]'}">${fmtINR(after)}</strong>`;
  }

  function _syncRemModeUi() {
    const entryType = $('#rem-entry-type').value;
    const isDep = entryType === 'deposit';
    const wallets = _reserveBankCashWallets();
    if (wallets.length === 0) _remMode = 'isolated';
    const useWallet = _remMode === 'wallet' && wallets.length > 0;

    const wBtn = $('#rem-mode-wallet-btn');
    const iBtn = $('#rem-mode-iso-btn');
    wBtn.textContent = isDep ? 'Debit Bank / Cash' : 'Return to Bank / Cash';
    iBtn.textContent = isDep ? 'Keep Isolated' : 'Spend Only (Isolated)';
    wBtn.disabled = wallets.length === 0;
    wBtn.className = useWallet
      ? 'px-3 py-2 rounded-full text-xs font-semibold transition glass-pill-active'
      : 'px-3 py-2 rounded-full text-xs font-semibold text-[var(--text-muted)] hover:text-[var(--text-primary)] transition disabled:opacity-40';
    iBtn.className = !useWallet
      ? 'px-3 py-2 rounded-full text-xs font-semibold transition glass-pill-active'
      : 'px-3 py-2 rounded-full text-xs font-semibold text-[var(--text-muted)] hover:text-[var(--text-primary)] transition';

    Motion.ElasticTabs?.syncAll(false);
    $('#rem-wallet').classList.toggle('hidden', !useWallet);
    if (useWallet && !$('#rem-wallet').value && wallets.length > 0) {
      $('#rem-wallet').value = String(wallets[0].id);
    }
    _updateRemHint();
  }

  function _updateRemHint() {
    const entryType = $('#rem-entry-type').value;
    const isDep = entryType === 'deposit';
    const wallets = _reserveBankCashWallets();
    const useWallet = _remMode === 'wallet' && wallets.length > 0;
    const wid = useWallet && $('#rem-wallet').value ? Number($('#rem-wallet').value) : null;
    const amt = round2(parseFloat($('#rem-amount').value) || 0);
    const curBal = Number($('#rem-wallet').dataset.reserveBal || 0);
    const w = wid ? wallets.find((x) => x.id === wid) : null;

    if (isDep) {
      if (w) {
        const after = round2(Number(w.balance || 0) - amt);
        $('#rem-max-hint').innerHTML = amt > 0
          ? `Debits <strong>${esc(w.name)}</strong>: ${fmtINR(w.balance)} → <strong class="${after < 0 ? 'text-[var(--neg-text)]' : 'text-[var(--pos-text)]'}">${fmtINR(after)}</strong> (immediately unavailable in wallet).`
          : `Will debit <strong>${esc(w.name)}</strong> (available: ${fmtINR(w.balance)}) and add to this reserve.`;
      } else {
        $('#rem-max-hint').textContent = 'Isolated mode: adds to reserve goal only without changing Bank / Cash balances.';
      }
    } else {
      if (w) {
        const after = round2(Number(w.balance || 0) + amt);
        $('#rem-max-hint').innerHTML = amt > 0
          ? `Max: ${fmtINR(curBal)} • Credits <strong>${esc(w.name)}</strong>: ${fmtINR(w.balance)} → <strong class="text-[var(--pos-text)]">${fmtINR(after)}</strong>.`
          : `Max withdrawable: ${fmtINR(curBal)} • Credits withdrawn funds back to ${esc(w.name)}.`;
      } else {
        $('#rem-max-hint').textContent = `Max withdrawable: ${fmtINR(curBal)} • Tracks spending from reserve without changing Bank / Cash.`;
      }
    }
  }

  function openReserveGoalModal(reserve = null) {
    const isEdit = Boolean(reserve);
    const wallets = _reserveBankCashWallets();
    $('#rgm-id').value = isEdit ? String(reserve.id) : '';
    $('#rgm-title').textContent = isEdit ? `Edit Goal: ${reserve.name}` : 'New Goal / Reserve';
    $('#rgm-submit-btn').textContent = isEdit ? 'Save Changes' : 'Create Goal';
    $('#rgm-name').value = isEdit ? reserve.name : '';
    $('#rgm-target').value = isEdit ? String(reserve.target_amount || 0) : '0';
    $('#rgm-initial').value = '0';
    $('#rgm-initial-wrap').classList.toggle('hidden', isEdit);
    $('#rgm-wallet').innerHTML = _reserveWalletOptionsHtml(true);
    $('#rgm-wallet').value = wallets.length > 0 ? String(wallets[0].id) : '';
    $('#rgm-wallet-wrap').classList.toggle('hidden', isEdit);
    $('#rgm-date').value = isEdit ? reserve.target_date || '' : '';
    $('#rgm-notes').value = isEdit ? reserve.notes || '' : '';
    _updateRgmWalletHint();
    $('#reserve-goal-modal').classList.remove('hidden');
    $('#rgm-name').focus();
  }

  function openReserveEntryModal(reserve, entryType = 'withdrawal') {
    const isDep = entryType === 'deposit';
    const wallets = _reserveBankCashWallets();
    $('#rem-reserve-id').value = String(reserve.id);
    $('#rem-entry-type').value = entryType;
    $('#rem-title').textContent = isDep ? `Add Funds / Deposit to ${reserve.name}` : `Withdraw / Spend from ${reserve.name}`;
    $('#rem-subtitle').textContent = `Available reserve balance: ${fmtINR(reserve.current_amount)}`;
    $('#rem-date').value = todayISO();
    $('#rem-amount').value = '';
    $('#rem-wallet-label').textContent = isDep
      ? 'Fund From Account'
      : 'Withdrawal Mode';
    $('#rem-wallet').innerHTML = wallets
      .map((w) => `<option value="${w.id}">${esc(w.name)} (${fmtINR(w.balance)})</option>`)
      .join('');
    if (wallets.length > 0) $('#rem-wallet').value = String(wallets[0].id);
    $('#rem-wallet').dataset.reserveBal = String(reserve.current_amount || 0);
    _remMode = isDep && wallets.length > 0 ? 'wallet' : 'isolated';
    if (!isDep) {
      $('#rem-amount').max = String(reserve.current_amount);
    } else {
      $('#rem-amount').removeAttribute('max');
    }
    _syncRemModeUi();
    $('#rem-note').value = '';
    const subBtn = $('#rem-submit-btn');
    subBtn.textContent = isDep ? 'Add Deposit' : 'Confirm Withdrawal';
    subBtn.className = isDep
      ? 'px-5 py-2 rounded-xl glass-btn-emerald text-xs sm:text-sm font-semibold'
      : 'px-5 py-2 rounded-xl glass-btn-rose text-xs sm:text-sm font-semibold';
    $('#reserve-entry-modal').classList.remove('hidden');
    $('#rem-amount').focus();
  }

  function openReserveLinkWalletModal(entry) {
    $('#rlm-entry-id').value = String(entry.id);
    const isDep = entry.entry_type === 'deposit';
    $('#rlm-subtitle').textContent = `${entry.reserve_name} • ${isDep ? 'Deposit' : 'Withdrawal'} ${fmtINR(entry.amount)} (${entry.date})`;
    $('#rlm-wallet').innerHTML = _reserveWalletOptionsHtml(false);
    $('#rlm-wallet').value = entry.wallet_id ? String(entry.wallet_id) : '';
    $('#rlm-hint').textContent = isDep
      ? 'Selecting a Bank / Cash wallet immediately deducts this deposit from that wallet balance.'
      : 'Selecting a Bank / Cash wallet credits this withdrawal back to that wallet balance.';
    $('#reserve-link-wallet-modal').classList.remove('hidden');
  }

  $('#rem-mode-wallet-btn')?.addEventListener('click', () => {
    _remMode = 'wallet';
    _syncRemModeUi();
  });
  $('#rem-mode-iso-btn')?.addEventListener('click', () => {
    _remMode = 'isolated';
    _syncRemModeUi();
  });
  $('#rem-wallet')?.addEventListener('change', _updateRemHint);
  $('#rem-amount')?.addEventListener('input', _updateRemHint);
  $('#rgm-wallet')?.addEventListener('change', _updateRgmWalletHint);
  $('#rgm-initial')?.addEventListener('input', _updateRgmWalletHint);

  $('#reserves-new-btn').addEventListener('click', () => openReserveGoalModal(null));
  $('#rgm-close-btn').addEventListener('click', () => $('#reserve-goal-modal').classList.add('hidden'));
  $('#rgm-cancel-btn').addEventListener('click', () => $('#reserve-goal-modal').classList.add('hidden'));
  $('#rem-close-btn').addEventListener('click', () => $('#reserve-entry-modal').classList.add('hidden'));
  $('#rem-cancel-btn').addEventListener('click', () => $('#reserve-entry-modal').classList.add('hidden'));
  $('#rlm-close-btn')?.addEventListener('click', () => $('#reserve-link-wallet-modal').classList.add('hidden'));
  $('#rlm-cancel-btn')?.addEventListener('click', () => $('#reserve-link-wallet-modal').classList.add('hidden'));

  $('#rlm-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const eid = $('#rlm-entry-id').value;
    const wid = $('#rlm-wallet').value ? Number($('#rlm-wallet').value) : null;
    try {
      await api(`/api/reserves/entries/${eid}`, { method: 'PATCH', body: { wallet_id: wid } });
      $('#reserve-link-wallet-modal').classList.add('hidden');
      showToast(wid ? 'Account linked — wallet balance updated' : 'Changed to Isolated (wallet restored)');
      await refreshAll();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  $('#rgm-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const rid = $('#rgm-id').value;
    const body = {
      name: $('#rgm-name').value.trim(),
      target_amount: round2(parseFloat($('#rgm-target').value) || 0),
      target_date: $('#rgm-date').value || '',
      notes: $('#rgm-notes').value.trim(),
    };
    try {
      if (rid) {
        await api(`/api/reserves/${rid}`, { method: 'PUT', body });
        showToast('Goal / Reserve updated');
      } else {
        body.initial_amount = round2(parseFloat($('#rgm-initial').value) || 0);
        body.wallet_id = body.initial_amount > 0 && $('#rgm-wallet').value ? Number($('#rgm-wallet').value) : null;
        await api('/api/reserves', { method: 'POST', body });
        showToast(body.initial_amount > 0 && body.wallet_id ? 'Goal created & debited from wallet' : 'Goal / Reserve created');
      }
      $('#reserve-goal-modal').classList.add('hidden');
      await refreshAll();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  $('#rem-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const rid = $('#rem-reserve-id').value;
    const entryType = $('#rem-entry-type').value;
    const walletId = _remMode === 'wallet' && $('#rem-wallet').value ? Number($('#rem-wallet').value) : null;
    const payload = {
      date: $('#rem-date').value,
      entry_type: entryType,
      amount: round2(parseFloat($('#rem-amount').value)),
      note: $('#rem-note').value.trim(),
      wallet_id: walletId,
    };
    try {
      await api(`/api/reserves/${rid}/entries`, { method: 'POST', body: payload });
      $('#reserve-entry-modal').classList.add('hidden');
      if (entryType === 'deposit') {
        showToast(walletId ? 'Debited account and deposited to Reserve' : 'Deposit recorded in Reserve (isolated)');
      } else {
        showToast(walletId ? 'Withdrawn from Reserve and credited to account' : 'Withdrawal recorded from Reserve');
      }
      await refreshAll();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.addEventListener('click', async (e) => {
    const depBtn = e.target.closest('[data-res-deposit]');
    if (depBtn) {
      const r = state.reserves?.reserves.find((x) => x.id === Number(depBtn.dataset.resDeposit));
      if (r) openReserveEntryModal(r, 'deposit');
      return;
    }
    const wdBtn = e.target.closest('[data-res-withdraw]');
    if (wdBtn) {
      const r = state.reserves?.reserves.find((x) => x.id === Number(wdBtn.dataset.resWithdraw));
      if (r) openReserveEntryModal(r, 'withdrawal');
      return;
    }
    const editBtn = e.target.closest('[data-res-edit]');
    if (editBtn) {
      const r = state.reserves?.reserves.find((x) => x.id === Number(editBtn.dataset.resEdit));
      if (r) openReserveGoalModal(r);
      return;
    }
    const linkBtn = e.target.closest('[data-link-res-entry]');
    if (linkBtn) {
      const en = state.reserves?.entries.find((x) => x.id === Number(linkBtn.dataset.linkResEntry));
      if (en) openReserveLinkWalletModal(en);
      return;
    }
    const resMenuBtn = e.target.closest('[data-res-menu]');
    if (resMenuBtn) {
      e.stopPropagation();
      const r = state.reserves?.reserves.find((x) => x.id === Number(resMenuBtn.dataset.resMenu));
      if (!r) return;
      Motion.OriginPopover?.openMenu(resMenuBtn, [
        { labelHtml: '+ Deposit Funds', onClick: () => openReserveEntryModal(r, 'deposit') },
        { labelHtml: 'Withdraw / Spend', disabled: r.current_amount <= 0, onClick: () => openReserveEntryModal(r, 'withdrawal') },
        { labelHtml: 'Edit Goal', onClick: () => openReserveGoalModal(r) },
      ]);
      return;
    }
    const resFilterBtn = e.target.closest('[data-res-filter]');
    if (resFilterBtn) {
      state.resFilter = resFilterBtn.dataset.resFilter || 'all';
      renderReservesScreen();
      return;
    }
  });

  $('#reserves-menu-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    Motion.OriginPopover?.openMenu(e.currentTarget, [
      { labelHtml: 'Default Order', active: state.resSort === 'default', onClick: () => { state.resSort = 'default'; renderReservesScreen(); } },
      { labelHtml: 'Highest Saved', active: state.resSort === 'saved_desc', onClick: () => { state.resSort = 'saved_desc'; renderReservesScreen(); } },
      { labelHtml: 'Highest % Completed', active: state.resSort === 'pct_desc', onClick: () => { state.resSort = 'pct_desc'; renderReservesScreen(); } },
      { labelHtml: 'Name (A–Z)', active: state.resSort === 'name_asc', onClick: () => { state.resSort = 'name_asc'; renderReservesScreen(); } },
    ]);
  });

  // -------------------------------------------------------------------------
  // AUTO-PAY MANDATES (Inside Bills & Dues)
  // -------------------------------------------------------------------------
  function renderAutoPaysSection() {
    const ov = state.autopays;
    if (!ov) return;
    const { autopays, recent_executions } = ov;

    renderBillsUnifiedOverview();

    const grid = $('#autopays-grid');
    if (autopays.length === 0) {
      grid.innerHTML = `
        <div class="md:col-span-2 lg:col-span-3 glass-card p-7 text-center space-y-2.5">
          <div class="text-sm font-semibold">No Auto-Pay Mandates Yet</div>
          <p class="text-xs text-[var(--text-muted)] max-w-md mx-auto">
            Add SIPs, EMIs, OTT subscriptions, or recurring bank auto-debits with start date, exact IST debit time, duration, pause &amp; cancel controls.
          </p>
          <button type="button" id="autopay-empty-new-btn" class="px-4 py-2 rounded-xl glass-btn-emerald text-xs font-semibold">
            + Add Auto-Pay
          </button>
        </div>`;
      $('#autopay-empty-new-btn')?.addEventListener('click', () => openAutoPayModal(null));
    } else {
      const badgeClsMap = {
        active: 'bg-[var(--pos-soft)] border border-[var(--pos-border)] text-[var(--pos-text)]',
        paused: 'bg-[var(--warn-soft)] border border-[var(--warn-border)] text-[var(--warn-text)]',
        cancelled: 'bg-[var(--neg-soft)] border border-[var(--neg-border)] text-[var(--neg-text)]',
        completed: 'glass-pill-active',
      };
      const visibleAp = autopays.filter((a) => {
        if (undoQueue.isPendingKey(`autopay:${a.id}`)) return false;
        if (state.billsStatusFilter === 'active') return a.status === 'active';
        if (state.billsStatusFilter === 'paused') return a.status === 'paused';
        return true;
      });
      grid.innerHTML = visibleAp
        .map((a) => {
          const bCls = badgeClsMap[a.status] || badgeClsMap.paused;
          const durText = a.duration_months > 0 ? `${a.executed_count}/${a.duration_months} debits` : `${a.executed_count} debits (Ongoing)`;
          const isCancelled = a.status === 'cancelled';
          const isCompleted = a.status === 'completed';
          const isPaused = a.status === 'paused';
          return `
            <div data-undo-key="autopay:${a.id}" class="glass-card glass-card-interactive rounded-[28px] p-4 flex flex-col justify-between gap-3.5">
              <div class="space-y-3">
                <div class="flex items-start justify-between gap-2">
                  <div class="min-w-0">
                    <h4 class="text-sm sm:text-base font-bold truncate">${esc(a.name)}</h4>
                    <div class="text-[11px] text-[var(--text-muted)] mt-0.5">${esc(a.wallet_name)} • ${esc(a.category_name)}</div>
                  </div>
                  <span class="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase shrink-0 ${bCls}">${esc(a.status)}</span>
                </div>

                <div class="flex items-baseline justify-between gap-2">
                  <div class="text-lg sm:text-xl font-bold">${moneySpan(a.amount)}</div>
                  <div class="text-[11px] text-[var(--text-muted)] tabular-nums">Every ${esc(ordinalDay(a.debit_day))} at ${esc(a.debit_time)} IST</div>
                </div>

                <div class="glass-subcard p-2.5 rounded-xl text-xs space-y-0.5">
                  <div class="font-medium text-[var(--text-secondary)]">
                    ${a.next_debit_label ? `Next Debit: ${esc(a.next_debit_label)}` : isCompleted ? 'Completed all scheduled cycles' : isCancelled ? 'Mandate cancelled (no future debits)' : 'Paused (no auto-debits while paused)'}
                  </div>
                  <div class="text-[10px] text-[var(--text-muted)]">
                    Starts ${esc(a.start_date)} • ${esc(durText)}${a.end_date_preview ? ` • Ends ${esc(a.end_date_preview)}` : ''}
                  </div>
                </div>

                ${a.note ? `<p class="text-xs text-[var(--text-muted)] line-clamp-2">${esc(a.note)}</p>` : ''}
              </div>

              <div class="flex flex-wrap items-center gap-1.5 pt-2 border-t border-[var(--border-hairline-color)]">
                ${!isCancelled && !isCompleted ? `<button type="button" data-autopay-toggle="${a.id}" class="flex-1 px-2.5 py-1.5 rounded-xl glass-btn-ghost text-[11px] font-semibold">${isPaused ? 'Resume' : 'Pause'}</button>` : ''}
                ${!isCancelled && !isCompleted ? `<button type="button" data-autopay-cancel="${a.id}" class="px-2.5 py-1.5 rounded-xl glass-btn-ghost text-[var(--warn-text)] text-[11px] font-semibold">Cancel</button>` : ''}
                <button type="button" data-autopay-edit="${a.id}" class="px-2.5 py-1.5 rounded-xl glass-btn-ghost text-[11px] font-semibold">Edit</button>
                ${holdBtnHtml({
                  label: 'Delete',
                  holdLabel: 'Hold...',
                  cls: 'px-2.5 py-1.5 rounded-xl glass-btn-ghost text-[var(--neg-text)] text-[11px] font-semibold',
                  minWidthCls: 'min-w-[64px]',
                  attrs: `data-autopay-delete="${a.id}"`,
                })}
              </div>
            </div>`;
        })
        .join('');
    }

    const visibleExecs = recent_executions.filter((ex) => !ex.transaction_id || !undoQueue.isPendingKey(`tx:${ex.transaction_id}`));
    $('#autopay-exec-count').textContent = `${visibleExecs.length} execution(s)`;
    const tbody = $('#autopay-exec-tbody');
    if (visibleExecs.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6" class="px-4 py-6 text-center text-xs text-[var(--text-muted)]">No auto-pay debits executed yet.</td></tr>`;
    } else {
      tbody.innerHTML = visibleExecs
        .map(
          (ex) => `
          <tr ${ex.transaction_id ? `data-undo-key="tx:${ex.transaction_id}"` : ''} class="glass-table-row">
            <td class="px-5 py-2.5 whitespace-nowrap font-mono text-xs">${esc(ex.scheduled_at_ist)} IST</td>
            <td class="px-3 py-2.5 font-semibold">${esc(ex.autopay_name)}</td>
            <td class="px-3 py-2.5 text-xs"><span class="px-2 py-0.5 rounded-full glass-subcard font-mono">#${ex.cycle_index} (${esc(ex.cycle_key)})</span></td>
            <td class="px-3 py-2.5 text-xs text-[var(--text-muted)]">${esc(ex.wallet_name || '—')}</td>
            <td class="px-3 py-2.5 text-right font-bold text-[var(--neg-text)]">${moneySpan(ex.amount)}</td>
            <td class="px-5 py-2.5 text-right">
              ${ex.transaction_id ? holdBtnHtml({ label: 'Delete', holdLabel: 'Hold...', cls: 'px-2 py-1 rounded-lg glass-btn-rose text-[11px] font-semibold', minWidthCls: 'min-w-[58px]', attrs: `data-delete-tx="${ex.transaction_id}"` }) : '<span class="text-[11px] text-[var(--text-muted)]">—</span>'}
            </td>
          </tr>`
        )
        .join('');
    }
  }

  function updateAutoPayPreview() {
    const startVal = $('#apm-start-date').value || todayISO();
    const dayVal = Number($('#apm-debit-day').value) || 1;
    const timeVal = $('#apm-debit-time').value || '09:00';
    const durVal = Number($('#apm-duration').value) || 0;
    const wSel = $('#apm-wallet');
    const wName = wSel.selectedOptions[0]?.textContent || 'selected account';
    const previewEl = $('#apm-preview');
    if (!previewEl) return;
    const durLbl = durVal > 0 ? `for ${durVal} month(s)` : 'Ongoing until paused/cancelled';
    previewEl.innerHTML = `Auto-debits <strong>${esc(wName)}</strong> on the <strong>${esc(ordinalDay(dayVal))} of every month at ${esc(timeVal)} IST</strong> starting <strong>${esc(startVal)}</strong> (${esc(durLbl)}).`;
  }

  function openAutoPayModal(ap = null) {
    const meta = state.meta;
    if (!meta) return;
    const wallets = [...meta.wallets];
    const cats = [...meta.categories.expense];

    const daySel = $('#apm-debit-day');
    if (daySel && daySel.options.length === 0) {
      daySel.innerHTML = Array.from({ length: 31 }, (_, i) => {
        const d = i + 1;
        return `<option value="${d}">${ordinalDay(d)} of every month</option>`;
      }).join('');
    }

    const wSel = $('#apm-wallet');
    wSel.innerHTML = wallets.map((w) => `<option value="${w.id}">${esc(w.name)}</option>`).join('');
    const cSel = $('#apm-category');
    if (ap?.category_name && !cats.some((c) => c.name === ap.category_name)) {
      cats.push({ id: -1, name: ap.category_name });
    }
    cSel.innerHTML = cats.map((c) => `<option value="${esc(c.name)}">${esc(c.name)}</option>`).join('');

    const isEdit = Boolean(ap);
    const today = todayISO();
    const todayDay = Number(today.split('-')[2]) || 1;
    $('#apm-id').value = isEdit ? String(ap.id) : '';
    $('#apm-title').textContent = isEdit ? `Edit Auto-Pay: ${ap.name}` : 'Add Auto-Pay Mandate';
    $('#apm-submit-btn').textContent = isEdit ? 'Save Changes' : 'Save Auto-Pay';
    $('#apm-name').value = isEdit ? ap.name : '';
    $('#apm-amount').value = isEdit ? String(ap.amount) : '';
    $('#apm-start-date').value = isEdit ? ap.start_date : today;
    $('#apm-debit-time').value = isEdit ? ap.debit_time : '09:00';
    $('#apm-debit-day').value = isEdit ? String(ap.debit_day) : String(todayDay);
    $('#apm-duration').value = isEdit ? String(ap.duration_months || 0) : '0';
    $('#apm-note').value = isEdit ? ap.note || '' : '';
    if (isEdit && ap.wallet_id) wSel.value = String(ap.wallet_id);
    else if (wallets[0]) wSel.value = String(wallets[0].id);
    const defaultCat = cats.some((c) => c.name === 'Bills') ? 'Bills' : (cats[0]?.name || 'Other');
    cSel.value = isEdit ? ap.category_name || defaultCat : defaultCat;

    updateAutoPayPreview();
    $('#autopay-modal').classList.remove('hidden');
    $('#apm-name').focus();
  }

  $('#autopay-new-btn').addEventListener('click', () => openAutoPayModal(null));
  $('#apm-close-btn').addEventListener('click', () => $('#autopay-modal').classList.add('hidden'));
  $('#apm-cancel-btn').addEventListener('click', () => $('#autopay-modal').classList.add('hidden'));
  $('#apm-start-date').addEventListener('change', () => {
    const val = $('#apm-start-date').value;
    if (val && !$('#apm-id').value) {
      const d = Number(val.split('-')[2]);
      if (d >= 1 && d <= 31) $('#apm-debit-day').value = String(d);
    }
    updateAutoPayPreview();
  });
  ['#apm-debit-day', '#apm-debit-time', '#apm-duration', '#apm-wallet'].forEach((sel) => {
    $(sel).addEventListener('change', updateAutoPayPreview);
  });

  $('#apm-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const aid = $('#apm-id').value;
    const payload = {
      name: $('#apm-name').value.trim(),
      amount: round2(parseFloat($('#apm-amount').value)),
      start_date: $('#apm-start-date').value,
      debit_day: Number($('#apm-debit-day').value),
      debit_time: $('#apm-debit-time').value || '09:00',
      duration_months: Number($('#apm-duration').value) || 0,
      wallet_id: Number($('#apm-wallet').value),
      category_name: $('#apm-category').value || 'Bills',
      note: $('#apm-note').value.trim(),
    };
    try {
      if (aid) {
        await api(`/api/autopays/${aid}`, { method: 'PUT', body: payload });
        showToast('Auto-Pay mandate updated');
      } else {
        const res = await api('/api/autopays', { method: 'POST', body: payload });
        showToast(res.executed_count > 0 ? `Auto-Pay saved & ${res.executed_count} due debit executed!` : 'Auto-Pay scheduled (IST)');
      }
      $('#autopay-modal').classList.add('hidden');
      await refreshAll();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.addEventListener('click', async (e) => {
    const toggleBtn = e.target.closest('[data-autopay-toggle]');
    if (toggleBtn) {
      const ap = state.autopays?.autopays.find((x) => x.id === Number(toggleBtn.dataset.autopayToggle));
      if (!ap) return;
      const nextStatus = ap.status === 'paused' ? 'active' : 'paused';
      try {
        await api(`/api/autopays/${ap.id}`, { method: 'PATCH', body: { status: nextStatus } });
        showToast(nextStatus === 'active' ? `Resumed ${ap.name}` : `Paused ${ap.name}`);
        await refreshAll();
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    const cancelBtn = e.target.closest('[data-autopay-cancel]');
    if (cancelBtn) {
      const ap = state.autopays?.autopays.find((x) => x.id === Number(cancelBtn.dataset.autopayCancel));
      if (!ap) return;
      if (!confirm(`Cancel Auto-Pay "${ap.name}"? Future scheduled debits will stop permanently, while past History stays intact.`)) return;
      try {
        await api(`/api/autopays/${ap.id}`, { method: 'PATCH', body: { status: 'cancelled' } });
        showToast(`Cancelled Auto-Pay: ${ap.name}`);
        await refreshAll();
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    const editBtn = e.target.closest('[data-autopay-edit]');
    if (editBtn) {
      const ap = state.autopays?.autopays.find((x) => x.id === Number(editBtn.dataset.autopayEdit));
      if (ap) openAutoPayModal(ap);
      return;
    }
  });

  // -------------------------------------------------------------------------
  // SCREEN 3C: RECURRING MONTHLY BILLS & DUES
  // -------------------------------------------------------------------------
  function renderBillsUnifiedOverview() {
    const billsOv = state.bills;
    const apOv = state.autopays;
    const riOv = state.recurringIncomes;

    const billsSum = billsOv?.summary || {};
    const apSum = apOv?.summary || {};
    const riSum = riOv?.summary || {};
    const billsList = billsOv?.bills || [];
    const apList = apOv?.autopays || [];
    const riList = riOv?.recurring_incomes || [];
    const billPays = billsOv?.recent_payments || [];
    const apExecs = apOv?.recent_executions || [];
    const riExecs = riOv?.recent_executions || [];

    const nowIst = apSum.now_ist || riSum.now_ist || '';
    const clkEl = $('#bills-ist-clock');
    if (clkEl) {
      clkEl.textContent = nowIst ? (nowIst.endsWith('IST') ? `IST Clock: ${nowIst}` : `IST Clock: ${nowIst} IST`) : `IST: ${todayISO()}`;
    }

    // Update live sub-tab badges
    const cBills = $('#bills-tab-count-bills');
    const cAp = $('#bills-tab-count-autopay');
    const cInc = $('#bills-tab-count-income');
    const cHist = $('#bills-tab-count-history');
    if (cBills) cBills.textContent = String(billsList.length);
    if (cAp) cAp.textContent = String(apList.length);
    if (cInc) cInc.textContent = String(riList.length);
    if (cHist) cHist.textContent = String(billPays.length + apExecs.length + riExecs.length);

    // Sync sub-tab pill highlight & visible panel
    const activeTab = state.billsSubTab || 'overview';
    $$('.bills-subtab-btn').forEach((btn) => {
      const isAct = btn.dataset.billsSubtab === activeTab;
      btn.className = isAct
        ? 'bills-subtab-btn px-3.5 py-1.5 rounded-full text-xs font-semibold glass-pill-active whitespace-nowrap transition inline-flex items-center gap-1.5'
        : 'bills-subtab-btn px-3.5 py-1.5 rounded-full text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] whitespace-nowrap transition inline-flex items-center gap-1.5';
    });
    ['overview', 'bills', 'autopay', 'income', 'history'].forEach((t) => {
      const panel = $(`#bills-panel-${t}`);
      if (panel) panel.classList.toggle('hidden', t !== activeTab);
    });
    Motion.ElasticTabs?.syncAll(false);

    // 1. Unified 4-Card KPI Strip
    const dueNow = round2(billsSum.total_due_now || 0);
    const billsMonthly = round2(billsSum.total_monthly_commitment || 0);
    const apTotal = round2(apSum.monthly_autopay_total || 0);
    const incTotal = round2(riSum.monthly_recurring_income_total || 0);
    const fixedOut = round2(billsMonthly + apTotal);
    const netFixed = round2(incTotal - fixedOut);
    const nextRi = riList
      .filter((r) => r.status === 'active' && r.next_credit_label)
      .sort((a, b) => String(a.next_credit_at_ist || a.next_credit_label).localeCompare(String(b.next_credit_at_ist || b.next_credit_label)))[0];

    const kpiStrip = $('#bills-unified-kpi-strip');
    if (kpiStrip) {
      kpiStrip.innerHTML = `
        <div class="glass-card p-4 flex flex-col justify-between ${dueNow > 0 ? 'border-[var(--neg-border)]' : 'border-[var(--pos-border)]'}">
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-medium text-[var(--text-muted)]">Due &amp; Overdue Now</span>
            ${(billsSum.overdue_count || 0) > 0 ? `<span class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-[var(--neg-soft)] border border-[var(--neg-border)] text-[var(--neg-text)] tabular-nums">${billsSum.overdue_count} Overdue</span>` : ''}
          </div>
          <div class="text-xl sm:text-2xl font-bold mt-1.5 tabular-nums">${moneySpan(dueNow, dueNow > 0 ? 'text-[var(--neg-text)]' : 'text-[var(--pos-text)]')}</div>
          <div class="text-[11px] text-[var(--text-muted)] mt-1 tabular-nums">${billsSum.pending_count || 0} awaiting &middot; ${moneySpan(billsSum.upcoming_total || 0)} upcoming / ${billsSum.paid_count || 0} paid</div>
        </div>

        <div class="glass-card p-4 flex flex-col justify-between border-[var(--accent-border)]">
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-medium text-[var(--text-muted)]">Active Auto-Pay</span>
            <span class="text-[10px] font-semibold px-2 py-0.5 rounded-full glass-subcard text-[var(--accent)] tabular-nums">${apSum.active_count || 0} active</span>
          </div>
          <div class="text-xl sm:text-2xl font-bold mt-1.5 tabular-nums">${moneySpan(apTotal, 'text-[var(--accent)]')}</div>
          <div class="text-[11px] text-[var(--text-muted)] mt-1 tabular-nums">${apSum.paused_count || 0} paused &middot; ${apSum.completed_count || 0} done &middot; ${apSum.cancelled_count || 0} cancelled</div>
        </div>

        <div class="glass-card p-4 flex flex-col justify-between border-[var(--pos-border)]">
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-medium text-[var(--text-muted)]">Monthly Recurring Income</span>
            <span class="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-[var(--pos-soft)] border border-[var(--pos-border)] text-[var(--pos-text)] tabular-nums">${riSum.active_count || 0} active</span>
          </div>
          <div class="text-xl sm:text-2xl font-bold mt-1.5 text-[var(--pos-text)] tabular-nums">${moneySpan(incTotal, 'text-[var(--pos-text)]', true)}</div>
          <div class="text-[11px] text-[var(--text-muted)] mt-1 truncate tabular-nums">${nextRi ? `Next: ${esc(nextRi.next_credit_label)}` : 'No active scheduled credit'}</div>
        </div>

        <div class="glass-card p-4 flex flex-col justify-between ${netFixed >= 0 ? 'border-[var(--pos-border)] bg-[var(--pos-soft)]' : 'border-[var(--neg-border)] bg-[var(--neg-soft)]'}">
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-medium text-[var(--text-muted)]">Net Fixed Monthly Flow</span>
            <span class="text-[10px] font-semibold px-2 py-0.5 rounded-full glass-subcard tabular-nums">${netFixed >= 0 ? 'Surplus' : 'Deficit'}</span>
          </div>
          <div class="text-xl sm:text-2xl font-bold mt-1.5 tabular-nums ${netFixed >= 0 ? 'text-[var(--pos-text)]' : 'text-[var(--neg-text)]'}">${moneySpan(netFixed, netFixed >= 0 ? 'text-[var(--pos-text)]' : 'text-[var(--neg-text)]', true)}</div>
          <div class="text-[11px] text-[var(--text-muted)] mt-1 tabular-nums">Income ${moneySpan(incTotal)} &minus; Fixed ${moneySpan(fixedOut)}</div>
        </div>
      `;
    }

    // 2. Overview 3-Column Schedule Strip
    const ovGrid = $('#bills-overview-grid');
    if (ovGrid) {
      const badgeStyles = {
        overdue: 'bg-[var(--neg-soft)] border border-[var(--neg-border)] text-[var(--neg-text)]',
        due: 'bg-[var(--warn-soft)] border border-[var(--warn-border)] text-[var(--warn-text)]',
        upcoming: 'glass-pill-active',
        paid: 'bg-[var(--pos-soft)] border border-[var(--pos-border)] text-[var(--pos-text)]',
        paused: 'bg-[var(--bg-well)] border border-[var(--border-strong)] text-[var(--text-muted)]',
      };
      const apBadge = {
        active: 'bg-[var(--pos-soft)] border border-[var(--pos-border)] text-[var(--pos-text)]',
        paused: 'bg-[var(--warn-soft)] border border-[var(--warn-border)] text-[var(--warn-text)]',
        cancelled: 'bg-[var(--neg-soft)] border border-[var(--neg-border)] text-[var(--neg-text)]',
        completed: 'glass-pill-active',
      };

      const billsColRows = billsList.length === 0
        ? `<div class="py-8 px-4 text-center space-y-2.5">
            <div class="text-xs text-[var(--text-muted)]">No recurring bills added yet.</div>
            <button type="button" data-bills-quick-add="bill" class="px-3 py-1.5 rounded-xl glass-btn-primary text-xs font-semibold">+ Add Recurring Bill</button>
           </div>`
        : billsList.map((b) => {
            const bCls = badgeStyles[b.status] || badgeStyles.upcoming;
            const canPay = !b.is_paused && !b.is_paid_cycle;
            const payCls = b.status === 'overdue' ? 'glass-btn-rose' : b.status === 'due' ? 'glass-btn-emerald' : 'glass-btn-primary';
            const payLbl = b.status === 'upcoming' ? 'Pay Early' : 'Pay Now';
            return `
              <div class="px-4 py-3 border-b border-[var(--border-hairline-color)] last:border-b-0 space-y-2">
                <div class="flex items-start justify-between gap-2">
                  <div class="min-w-0">
                    <div class="flex items-center gap-1.5">
                      <span class="text-sm font-semibold truncate">${esc(b.name)}</span>
                      <span class="px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${bCls}">${esc(b.status_badge)}</span>
                    </div>
                    <div class="text-[11px] text-[var(--text-muted)] mt-0.5">${esc(b.category_name)}${b.default_wallet_name ? ` &middot; ${esc(b.default_wallet_name)}` : ''}</div>
                  </div>
                  <div class="text-sm font-bold shrink-0 tabular-nums">${moneySpan(b.amount)}</div>
                </div>
                <div class="text-[11px] text-[var(--text-muted)] flex flex-wrap items-center justify-between gap-1.5">
                  <span class="truncate">Cycle ${esc(b.cycle_key)} &middot; Due ${esc(fmtShortDate(b.due_date))}</span>
                  <div class="flex items-center gap-1.5 shrink-0">
                    ${canPay ? `<button type="button" data-bill-pay="${b.id}" class="px-2.5 py-1 rounded-lg ${payCls} text-[11px] font-semibold">${payLbl}</button>` : `<span class="text-[10px] font-semibold text-[var(--pos-text)]">${b.is_paused ? 'Paused' : 'Paid ✓'}</span>`}
                    <button type="button" data-bill-toggle-pause="${b.id}" class="px-2 py-1 rounded-lg glass-btn-ghost text-[11px] font-semibold">${b.is_paused ? 'Resume' : 'Pause'}</button>
                    <button type="button" data-bill-edit="${b.id}" class="px-2 py-1 rounded-lg glass-btn-ghost text-[11px] font-semibold">Edit</button>
                  </div>
                </div>
              </div>`;
          }).join('');

      const apColRows = apList.length === 0
        ? `<div class="py-8 px-4 text-center space-y-2.5">
            <div class="text-xs text-[var(--text-muted)]">No auto-pay mandates scheduled.</div>
            <button type="button" data-bills-quick-add="autopay" class="px-3 py-1.5 rounded-xl glass-btn-ghost text-xs font-semibold">+ Add Auto-Pay</button>
           </div>`
        : apList.map((a) => {
            const bCls = apBadge[a.status] || apBadge.paused;
            const canCtrl = a.status !== 'cancelled' && a.status !== 'completed';
            return `
              <div class="px-4 py-3 border-b border-[var(--border-hairline-color)] last:border-b-0 space-y-2">
                <div class="flex items-start justify-between gap-2">
                  <div class="min-w-0">
                    <div class="flex items-center gap-1.5">
                      <span class="text-sm font-semibold truncate">${esc(a.name)}</span>
                      <span class="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase shrink-0 ${bCls}">${esc(a.status)}</span>
                    </div>
                    <div class="text-[11px] text-[var(--text-muted)] mt-0.5">${esc(a.wallet_name)} &middot; Every ${esc(ordinalDay(a.debit_day))} (${esc(a.debit_time)} IST)</div>
                  </div>
                  <div class="text-sm font-bold shrink-0 tabular-nums">${moneySpan(a.amount)}</div>
                </div>
                <div class="text-[11px] text-[var(--text-muted)] flex flex-wrap items-center justify-between gap-1.5">
                  <span class="truncate">${a.next_debit_label ? `Next: ${esc(a.next_debit_label)}` : esc(a.status)}</span>
                  <div class="flex items-center gap-1.5 shrink-0">
                    ${canCtrl ? `<button type="button" data-autopay-toggle="${a.id}" class="px-2 py-1 rounded-lg glass-btn-ghost text-[11px] font-semibold">${a.status === 'paused' ? 'Resume' : 'Pause'}</button>` : ''}
                    <button type="button" data-autopay-edit="${a.id}" class="px-2 py-1 rounded-lg glass-btn-ghost text-[11px] font-semibold">Edit</button>
                  </div>
                </div>
              </div>`;
          }).join('');

      const riColRows = riList.length === 0
        ? `<div class="py-8 px-4 text-center space-y-2.5">
            <div class="text-xs text-[var(--text-muted)]">No recurring income schedules yet.</div>
            <button type="button" data-bills-quick-add="income" class="px-3 py-1.5 rounded-xl glass-btn-emerald text-xs font-semibold">+ Add Recurring Income</button>
           </div>`
        : riList.map((ri) => {
            const bCls = apBadge[ri.status] || apBadge.paused;
            const canCtrl = ri.status === 'active' || ri.status === 'paused';
            return `
              <div class="px-4 py-3 border-b border-[var(--border-hairline-color)] last:border-b-0 space-y-2">
                <div class="flex items-start justify-between gap-2">
                  <div class="min-w-0">
                    <div class="flex items-center gap-1.5">
                      <span class="text-sm font-semibold truncate">${esc(ri.name)}</span>
                      <span class="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase shrink-0 ${bCls}">${esc(ri.status)}</span>
                    </div>
                    <div class="text-[11px] text-[var(--text-muted)] mt-0.5">${esc(ri.category_name)} &rarr; ${esc(ri.wallet_name)} &middot; Every ${esc(ordinalDay(ri.credit_day))}</div>
                  </div>
                  <div class="text-sm font-bold text-[var(--pos-text)] shrink-0 tabular-nums">${moneySpan(ri.amount, 'text-[var(--pos-text)]', true)}</div>
                </div>
                ${ri.next_adjustment_reason ? `<div class="text-[10px] font-semibold text-[var(--warn-text)]">${esc(ri.next_adjustment_reason)}</div>` : ''}
                <div class="text-[11px] text-[var(--text-muted)] flex flex-wrap items-center justify-between gap-1.5">
                  <span class="truncate">${ri.next_credit_label ? `Next: ${esc(ri.next_credit_label)}` : `Started ${esc(fmtShortDate(ri.start_date))}`}</span>
                  <div class="flex items-center gap-1.5 shrink-0">
                    ${canCtrl ? `<button type="button" data-ri-toggle="${ri.id}" class="px-2 py-1 rounded-lg glass-btn-ghost text-[11px] font-semibold">${ri.status === 'paused' ? 'Resume' : 'Pause'}</button>` : ''}
                    <button type="button" data-ri-edit="${ri.id}" class="px-2 py-1 rounded-lg glass-btn-ghost text-[11px] font-semibold">Edit</button>
                  </div>
                </div>
              </div>`;
          }).join('');

      ovGrid.innerHTML = `
        <div class="glass-card flex flex-col justify-between overflow-hidden">
          <div>
            <div class="px-4 py-3 border-b border-[var(--border-hairline-color)] flex items-center justify-between gap-2">
              <div class="flex items-center gap-2 min-w-0">
                <span class="w-2 h-2 rounded-full bg-[var(--warn)] shrink-0"></span>
                <h4 class="text-sm font-semibold tracking-tight truncate">Recurring Bills</h4>
                <span class="px-2 py-0.5 rounded-full glass-subcard text-[10px] font-bold tabular-nums">${billsList.length}</span>
              </div>
              <button type="button" data-bills-subtab="bills" class="text-[11px] font-semibold text-[var(--accent)] hover:underline shrink-0">Manage &amp; History &rarr;</button>
            </div>
            <div>${billsColRows}</div>
          </div>
          <div class="px-4 py-2.5 bg-[var(--bg-well)] border-t border-[var(--border-hairline-color)] flex items-center justify-between text-[11px] text-[var(--text-muted)]">
            <span>Monthly Commitment</span>
            <span class="font-bold text-[var(--text-primary)] tabular-nums">${moneySpan(billsMonthly)}</span>
          </div>
        </div>

        <div class="glass-card flex flex-col justify-between overflow-hidden">
          <div>
            <div class="px-4 py-3 border-b border-[var(--border-hairline-color)] flex items-center justify-between gap-2">
              <div class="flex items-center gap-2 min-w-0">
                <span class="w-2 h-2 rounded-full bg-[var(--accent)] shrink-0"></span>
                <h4 class="text-sm font-semibold tracking-tight truncate">Auto-Pay Mandates</h4>
                <span class="px-2 py-0.5 rounded-full glass-subcard text-[10px] font-bold tabular-nums">${apList.length}</span>
              </div>
              <button type="button" data-bills-subtab="autopay" class="text-[11px] font-semibold text-[var(--accent)] hover:underline shrink-0">All &amp; History &rarr;</button>
            </div>
            <div>${apColRows}</div>
          </div>
          <div class="px-4 py-2.5 bg-[var(--bg-well)] border-t border-[var(--border-hairline-color)] flex items-center justify-between text-[11px] text-[var(--text-muted)]">
            <span>Active Monthly Mandate</span>
            <span class="font-bold tabular-nums">${moneySpan(apTotal, 'text-[var(--accent)]')}</span>
          </div>
        </div>

        <div class="glass-card flex flex-col justify-between overflow-hidden">
          <div>
            <div class="px-4 py-3 border-b border-[var(--border-hairline-color)] flex items-center justify-between gap-2">
              <div class="flex items-center gap-2 min-w-0">
                <span class="w-2 h-2 rounded-full bg-[var(--pos)] shrink-0"></span>
                <h4 class="text-sm font-semibold tracking-tight truncate">Recurring Income</h4>
                <span class="px-2 py-0.5 rounded-full glass-subcard text-[10px] font-bold tabular-nums">${riList.length}</span>
              </div>
              <button type="button" data-bills-subtab="income" class="text-[11px] font-semibold text-[var(--accent)] hover:underline shrink-0">All &amp; History &rarr;</button>
            </div>
            <div>${riColRows}</div>
          </div>
          <div class="px-4 py-2.5 bg-[var(--bg-well)] border-t border-[var(--border-hairline-color)] flex items-center justify-between text-[11px] text-[var(--text-muted)]">
            <span>Scheduled Monthly Credit</span>
            <span class="font-bold tabular-nums">${moneySpan(incTotal, 'text-[var(--pos-text)]', true)}</span>
          </div>
        </div>
      `;
    }

    // 2b. CreditPros Visual Widgets: On-Time Payments Dot Tracker & 12-Month Checkmark Timeline
    const widgetsRow = $('#bills-widgets-row');
    if (widgetsRow) {
      const refYear = Number(String(todayISO()).slice(0, 4)) || 2026;
      const curYm = String(todayISO()).slice(0, 7);
      const billPayDateMap = {};
      billPays.forEach((p) => {
        billPayDateMap[`${p.bill_id}:${p.cycle_key}`] = String(p.paid_date || '').slice(0, 10);
      });
      const eligibleBills = billsList.filter((b) => !b.is_paused);
      const paidBillsOnTimeCount = eligibleBills.filter((b) => {
        if (!b.is_paid_cycle) return false;
        const pDate = billPayDateMap[`${b.id}:${b.cycle_key}`];
        const dueDate = String(b.due_date || '').slice(0, 10);
        return !pDate || !dueDate || pDate <= dueDate;
      }).length;
      const eligibleAp = apList.filter(
        (a) =>
          a.status === 'active' ||
          (a.status === 'completed' && apExecs.some((ex) => ex.autopay_id === a.id && String(ex.cycle_key || '').startsWith(curYm)))
      );
      const eligibleApIds = new Set(eligibleAp.map((a) => a.id));
      const apDoneThisMo = new Set(
        apExecs.filter((ex) => eligibleApIds.has(ex.autopay_id) && String(ex.cycle_key || '').startsWith(curYm)).map((ex) => ex.autopay_id)
      ).size;
      const totalCycleItems = eligibleBills.length + eligibleAp.length;
      const settledCycleItems = Math.min(totalCycleItems, paidBillsOnTimeCount + apDoneThisMo);
      const dotTotal = Math.max(totalCycleItems, 12);
      const dotsHtml = Array.from({ length: dotTotal }, (_, idx) => {
        const isFilled = idx < settledCycleItems;
        return `<span class="cp-dot ${isFilled ? 'cp-dot-filled' : 'cp-dot-hollow'}" title="${isFilled ? 'Paid on time / Auto-executed' : 'Pending this cycle'}"></span>`;
      }).join('');

      const settledMonths = new Set();
      billPays.forEach((p) => {
        const ym = String(p.paid_date || '').slice(0, 7);
        if (ym.startsWith(`${refYear}-`)) settledMonths.add(Number(ym.slice(5, 7)));
      });
      apExecs.forEach((ex) => {
        const ym = String(ex.cycle_key || '').slice(0, 7);
        if (ym.startsWith(`${refYear}-`)) settledMonths.add(Number(ym.slice(5, 7)));
      });
      riExecs.forEach((ex) => {
        const ym = String(ex.cycle_key || '').slice(0, 7);
        if (ym.startsWith(`${refYear}-`)) settledMonths.add(Number(ym.slice(5, 7)));
      });

      const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      const timelineGridHtml = monthNames
        .map((mName, idx) => {
          const mNum = idx + 1;
          const ok = settledMonths.has(mNum);
          return `
            <div class="cp-month-tile" title="${mName} ${refYear}: ${ok ? 'Fixed cycles recorded' : 'No settled cycles yet'}">
              <span class="text-[11px] font-semibold text-[var(--text-secondary)]">${mName}</span>
              <span class="${ok ? 'cp-month-check' : 'cp-month-x'}">${ok ? '✓' : '×'}</span>
            </div>`;
        })
        .join('');

      widgetsRow.innerHTML = `
        <div class="lg:col-span-4 glass-card rounded-[28px] p-4 flex flex-col justify-between gap-4">
          <div class="flex items-start justify-between gap-2">
            <div>
              <div class="text-sm font-semibold tracking-tight">Payments on Time</div>
              <div class="text-[11px] text-[var(--text-muted)] mt-0.5">Active bills &amp; auto-pays settled on time in ${esc(curYm)}</div>
            </div>
            ${(billsSum.overdue_count || 0) > 0 ? `<span class="px-2 py-0.5 rounded-full bg-[var(--neg-soft)] border border-[var(--neg-border)] text-[10px] font-bold text-[var(--neg-text)]">${billsSum.overdue_count} Due</span>` : `<span class="w-7 h-7 rounded-full glass-subcard flex items-center justify-center text-xs">✓</span>`}
          </div>
          <div class="flex items-end justify-between gap-3">
            <div class="tabular-nums leading-none">
              <span class="text-3xl font-bold tracking-tight">${settledCycleItems}</span><span class="text-lg font-semibold text-[var(--text-muted)]">/${totalCycleItems}</span>
            </div>
            <div class="grid grid-cols-6 gap-1.5">${dotsHtml}</div>
          </div>
        </div>

        <div class="lg:col-span-8 glass-card rounded-[28px] p-4 flex flex-col justify-between gap-3.5">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div class="text-sm font-semibold tracking-tight">${refYear} Cycle Activity Timeline</div>
              <div class="text-[11px] text-[var(--text-muted)]">Monthly checkmark record across bill payments, auto-pays &amp; recurring credits</div>
            </div>
            <span class="text-[11px] font-semibold px-2.5 py-0.5 rounded-full glass-subcard tabular-nums">${settledMonths.size}/12 Active Months</span>
          </div>
          <div class="grid grid-cols-4 sm:grid-cols-6 md:grid-cols-12 gap-2">${timelineGridHtml}</div>
        </div>
      `;
    }

    // 3. Unified Chronological History Table
    renderBillsUnifiedHistory();
  }

  function renderBillsUnifiedHistory() {
    const billPays = (state.bills?.recent_payments || []).map((p) => ({
      txId: p.transaction_id,
      sortKey: `${p.paid_date} 23:59`,
      when: p.paid_date,
      name: p.bill_name,
      kind: 'bill',
      kindLabel: 'Bill',
      cycle: p.cycle_key,
      account: p.wallet_name || '—',
      amount: round2(p.paid_amount),
      isIncome: false,
    }));
    const apExecs = (state.autopays?.recent_executions || []).map((ex) => ({
      txId: ex.transaction_id,
      sortKey: ex.scheduled_at_ist || '',
      when: `${ex.scheduled_at_ist} IST`,
      name: ex.autopay_name,
      kind: 'autopay',
      kindLabel: 'Auto-Pay',
      cycle: `#${ex.cycle_index} (${ex.cycle_key})`,
      account: ex.wallet_name || '—',
      amount: round2(ex.amount),
      isIncome: false,
    }));
    const riExecs = (state.recurringIncomes?.recent_executions || []).map((ex) => ({
      txId: ex.transaction_id,
      sortKey: ex.scheduled_at_ist || '',
      when: `${ex.scheduled_at_ist} IST`,
      name: ex.income_name,
      kind: 'income',
      kindLabel: 'Income',
      cycle: `#${ex.cycle_index} (${ex.cycle_key})`,
      account: ex.wallet_name || '—',
      amount: round2(ex.amount),
      isIncome: true,
    }));

    const filter = state.billsHistoryFilter || 'all';
    $$('.bills-hist-filter-btn').forEach((btn) => {
      const act = btn.dataset.billsHistFilter === filter;
      btn.className = act
        ? 'bills-hist-filter-btn px-2.5 py-1 rounded-full text-[11px] font-semibold glass-pill-active transition'
        : 'bills-hist-filter-btn px-2.5 py-1 rounded-full text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] transition';
    });
    Motion.ElasticTabs?.syncAll(false);

    const combined = [...billPays, ...apExecs, ...riExecs]
      .filter((item) => !item.txId || !undoQueue.isPendingKey(`tx:${item.txId}`))
      .filter((item) => filter === 'all' || item.kind === filter)
      .sort((a, b) => b.sortKey.localeCompare(a.sortKey));

    const cntEl = $('#bills-unified-hist-count');
    if (cntEl) cntEl.textContent = `${combined.length} record(s)`;

    const tbody = $('#bills-unified-hist-tbody');
    if (!tbody) return;
    if (combined.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" class="px-4 py-8 text-center text-xs text-[var(--text-muted)]">No fixed-flow payments, auto-pay executions, or recurring income credits match this filter yet.</td></tr>`;
      return;
    }

    const kindBadgeCls = {
      bill: 'bg-[var(--warn-soft)] border border-[var(--warn-border)] text-[var(--warn-text)]',
      autopay: 'bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent)]',
      income: 'bg-[var(--pos-soft)] border border-[var(--pos-border)] text-[var(--pos-text)]',
    };

    tbody.innerHTML = combined
      .map((item) => {
        const amtHtml = item.isIncome
          ? moneySpan(item.amount, 'text-[var(--pos-text)]', true)
          : moneySpan(-item.amount, 'text-[var(--neg-text)]', true);
        return `
          <tr ${item.txId ? `data-undo-key="tx:${item.txId}"` : ''} class="glass-table-row">
            <td class="px-5 py-2.5 whitespace-nowrap font-mono text-xs tabular-nums">${esc(item.when)}</td>
            <td class="px-3 py-2.5 font-semibold">${esc(item.name)}</td>
            <td class="px-3 py-2.5"><span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${kindBadgeCls[item.kind]}">${esc(item.kindLabel)}</span></td>
            <td class="px-3 py-2.5 text-xs"><span class="px-2 py-0.5 rounded-full glass-subcard font-mono">${esc(item.cycle)}</span></td>
            <td class="px-3 py-2.5 text-xs text-[var(--text-muted)]">${esc(item.account)}</td>
            <td class="px-3 py-2.5 text-right font-bold tabular-nums">${amtHtml}</td>
            <td class="px-5 py-2.5 text-right">
              ${item.txId ? holdBtnHtml({ label: 'Delete', holdLabel: 'Hold...', cls: 'px-2 py-1 rounded-lg glass-btn-rose text-[11px] font-semibold', minWidthCls: 'min-w-[58px]', attrs: `data-delete-tx="${item.txId}"` }) : '<span class="text-[11px] text-[var(--text-muted)]">—</span>'}
            </td>
          </tr>`;
      })
      .join('');
  }

  function renderBillsScreen() {
    const overview = state.bills;
    if (!overview) return;
    const { bills, recent_payments } = overview;

    renderBillsUnifiedOverview();

    const grid = $('#bills-grid');
    if (bills.length === 0) {
      grid.innerHTML = `
        <div class="md:col-span-2 lg:col-span-3 glass-card p-8 text-center space-y-3">
          <div class="text-sm font-semibold">No Recurring Monthly Bills Added Yet</div>
          <p class="text-xs text-[var(--text-muted)] max-w-md mx-auto">
            Add Rent, Wi-Fi, Electricity, Gym, or Subscriptions with generation and payable-by days. Due and overdue bills appear automatically on your Dashboard.
          </p>
          <button type="button" id="bills-empty-new-btn" class="px-4 py-2 rounded-xl glass-btn-primary text-xs font-semibold">
            + Add Recurring Bill
          </button>
        </div>`;
      $('#bills-empty-new-btn')?.addEventListener('click', () => openBillModal(null));
    } else {
      const badgeStyles = {
        overdue: 'bg-[var(--neg-soft)] border border-[var(--neg-border)] text-[var(--neg-text)]',
        due: 'bg-[var(--warn-soft)] border border-[var(--warn-border)] text-[var(--warn-text)]',
        upcoming: 'glass-pill-active',
        paid: 'bg-[var(--pos-soft)] border border-[var(--pos-border)] text-[var(--pos-text)]',
        paused: 'bg-[var(--bg-well)] border border-[var(--border-strong)] text-[var(--text-muted)]',
      };
      const visibleBills = bills.filter((b) => {
        if (undoQueue.isPendingKey(`bill:${b.id}`)) return false;
        if (state.billsStatusFilter === 'active') return !b.is_paused;
        if (state.billsStatusFilter === 'paused') return Boolean(b.is_paused);
        return true;
      });
      grid.innerHTML = visibleBills
        .map((b) => {
          const bCls = badgeStyles[b.status] || badgeStyles.upcoming;
          const borderAccent =
            b.status === 'overdue'
              ? 'border border-[var(--neg-border)] bg-[var(--neg-soft)]'
              : b.status === 'due'
              ? 'border border-[var(--warn-border)] bg-[var(--warn-soft)]'
              : b.status === 'paid'
              ? 'border border-[var(--pos-border)] bg-[var(--pos-soft)]'
              : '';
          const canPayNow = !b.is_paused && !b.is_paid_cycle;
          const payBtnCls = b.status === 'overdue' ? 'glass-btn-rose' : b.status === 'due' ? 'glass-btn-emerald' : 'glass-btn-primary';
          const payBtnLabel = b.status === 'upcoming' ? 'Pay Early' : 'Pay Now';
          return `
            <div data-undo-key="bill:${b.id}" class="glass-card glass-card-interactive rounded-[28px] p-4 flex flex-col justify-between gap-3.5 ${borderAccent}">
              <div class="space-y-3">
                <div class="flex items-start justify-between gap-2">
                  <div class="min-w-0">
                    <h4 class="text-sm sm:text-base font-bold truncate">${esc(b.name)}</h4>
                    <div class="text-[11px] text-[var(--text-muted)] mt-0.5">${esc(b.category_name)}${b.default_wallet_name ? ` • ${esc(b.default_wallet_name)}` : ''}</div>
                  </div>
                  <span class="px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${bCls}">${esc(b.status_badge)}</span>
                </div>

                <div class="flex items-baseline justify-between gap-2">
                  <div class="text-lg sm:text-xl font-bold">${moneySpan(b.amount)}</div>
                  <div class="text-[11px] text-[var(--text-muted)] tabular-nums">Every ${esc(ordinalDay(b.gen_day))} → ${esc(ordinalDay(b.due_day))}${b.due_next_month ? ' (Next Month)' : ''}</div>
                </div>

                <div class="glass-subcard p-2.5 rounded-xl text-xs">
                  <div class="font-medium ${b.status === 'overdue' ? 'text-[var(--neg-text)]' : b.status === 'paid' ? 'text-[var(--pos-text)]' : 'text-[var(--text-secondary)]'}">
                    ${esc(b.status_text)}
                  </div>
                  <div class="text-[10px] text-[var(--text-muted)] mt-0.5">
                    Cycle ${esc(b.cycle_key)} • Gen ${esc(fmtShortDate(b.gen_date))} → Due ${esc(fmtShortDate(b.due_date))}
                  </div>
                </div>

                ${b.note ? `<p class="text-xs text-[var(--text-muted)] line-clamp-2">${esc(b.note)}</p>` : ''}
              </div>

              <div class="flex flex-wrap items-center gap-1.5 pt-2 border-t border-[var(--border-hairline-color)]">
                ${
                  canPayNow
                    ? `<button type="button" data-bill-pay="${b.id}" class="flex-1 px-3 py-1.5 rounded-xl ${payBtnCls} text-[11px] font-semibold">${payBtnLabel}</button>`
                    : `<span class="flex-1 px-3 py-1.5 rounded-xl glass-subcard text-center text-[11px] font-semibold text-[var(--text-muted)]">${b.is_paused ? 'Paused' : 'Paid ✓'}</span>`
                }
                <button type="button" data-bill-edit="${b.id}" class="px-2.5 py-1.5 rounded-xl glass-btn-ghost text-[11px] font-semibold">Edit</button>
                <button type="button" data-bill-toggle-pause="${b.id}" class="px-2.5 py-1.5 rounded-xl glass-btn-ghost text-[11px] font-semibold">${b.is_paused ? 'Resume' : 'Pause'}</button>
                ${holdBtnHtml({
                  label: 'Delete',
                  holdLabel: 'Hold...',
                  cls: 'px-2.5 py-1.5 rounded-xl glass-btn-ghost text-[var(--neg-text)] text-[11px] font-semibold',
                  minWidthCls: 'min-w-[64px]',
                  attrs: `data-bill-delete="${b.id}"`,
                })}
              </div>
            </div>`;
        })
        .join('');
    }

    const visiblePays = recent_payments.filter((p) => !p.transaction_id || !undoQueue.isPendingKey(`tx:${p.transaction_id}`));
    $('#bills-payments-count').textContent = `${visiblePays.length} payment(s)`;
    const tbody = $('#bills-payments-tbody');
    if (visiblePays.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6" class="px-4 py-6 text-center text-xs text-[var(--text-muted)]">No recurring bill payments recorded yet.</td></tr>`;
    } else {
      tbody.innerHTML = visiblePays
        .map(
          (p) => `
          <tr ${p.transaction_id ? `data-undo-key="tx:${p.transaction_id}"` : ''} class="glass-table-row">
            <td class="px-5 py-2.5 whitespace-nowrap">${esc(p.paid_date)}</td>
            <td class="px-3 py-2.5 font-semibold">${esc(p.bill_name)}</td>
            <td class="px-3 py-2.5 text-xs"><span class="px-2 py-0.5 rounded-full glass-subcard font-mono">${esc(p.cycle_key)}</span></td>
            <td class="px-3 py-2.5 text-xs text-[var(--text-muted)]">${esc(p.wallet_name || '—')}</td>
            <td class="px-3 py-2.5 text-right font-bold text-[var(--neg-text)]">${moneySpan(p.paid_amount)}</td>
            <td class="px-5 py-2.5 text-right">
              ${p.transaction_id ? holdBtnHtml({ label: 'Delete', holdLabel: 'Hold...', cls: 'px-2 py-1 rounded-lg glass-btn-rose text-[11px] font-semibold', minWidthCls: 'min-w-[58px]', attrs: `data-delete-tx="${p.transaction_id}"` }) : '<span class="text-[11px] text-[var(--text-muted)]">—</span>'}
            </td>
          </tr>`
        )
        .join('');
    }
  }

  function ordinalDay(n) {
    const d = Number(n) || 1;
    const mod100 = d % 100;
    if (mod100 >= 11 && mod100 <= 13) return `${d}th`;
    const mod10 = d % 10;
    if (mod10 === 1) return `${d}st`;
    if (mod10 === 2) return `${d}nd`;
    if (mod10 === 3) return `${d}rd`;
    return `${d}th`;
  }

  function resolveClampedDateISO(year, month1to12, day) {
    const lastDom = new Date(year, month1to12, 0).getDate();
    const d = Math.min(Math.max(1, day), lastDom);
    return `${String(year).padStart(4, '0')}-${String(month1to12).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }

  function updateBillSchedulePreview(autoAdjustMonth = false) {
    const gDay = Number($('#bm-gen-day').value) || 1;
    const dDay = Number($('#bm-due-day').value) || 1;
    const nmSel = $('#bm-due-next-month');
    const sameOpt = nmSel.querySelector('option[value="0"]');
    if (dDay < gDay) {
      nmSel.value = '1';
      if (sameOpt) sameOpt.disabled = true;
    } else {
      if (sameOpt) sameOpt.disabled = false;
      if (autoAdjustMonth && nmSel.dataset.userPicked !== '1') {
        nmSel.value = '0';
      }
    }
    const isNextMonth = nmSel.value === '1';

    const today = todayISO();
    const [yStr, mStr] = today.split('-');
    const y = Number(yStr);
    const m = Number(mStr);
    const genIso = resolveClampedDateISO(y, m, gDay);
    const [ny, nm] = m === 12 ? [y + 1, 1] : [y, m + 1];
    let targetGenIso = genIso;
    let targetDueIso = isNextMonth ? resolveClampedDateISO(ny, nm, dDay) : resolveClampedDateISO(y, m, dDay);
    let cycleLine = `Upcoming cycle: ${esc(fmtShortDate(targetGenIso))} → Payable by ${esc(fmtShortDate(targetDueIso))}`;
    if (!isNextMonth && today > targetDueIso) {
      targetGenIso = resolveClampedDateISO(ny, nm, gDay);
      const nextDueIso = resolveClampedDateISO(ny, nm, dDay);
      cycleLine = `Current cycle (overdue if unpaid): ${esc(fmtShortDate(genIso))} → ${esc(fmtShortDate(targetDueIso))} · Next: ${esc(fmtShortDate(targetGenIso))} → ${esc(fmtShortDate(nextDueIso))}`;
    }

    const previewEl = $('#bm-schedule-preview');
    if (previewEl) {
      previewEl.innerHTML = `Generates on <strong>${esc(ordinalDay(gDay))} of every month</strong> → Payable by <strong>${esc(ordinalDay(dDay))} of ${isNextMonth ? 'next month' : 'the same month'}</strong><br><span class="opacity-85">${cycleLine}</span>`;
    }
  }

  function populateBillModalSelects(bill = null) {
    const meta = state.meta;
    if (!meta) return;
    const wallets = [...meta.wallets];
    const cats = [...meta.categories.expense];

    const genSel = $('#bm-gen-day');
    const dueSel = $('#bm-due-day');
    if (genSel && genSel.options.length === 0) {
      genSel.innerHTML = Array.from({ length: 31 }, (_, idx) => {
        const d = idx + 1;
        return `<option value="${d}">${ordinalDay(d)} of every month${d === 31 ? ' (or month end)' : ''}</option>`;
      }).join('');
    }
    if (dueSel && dueSel.options.length === 0) {
      dueSel.innerHTML = Array.from({ length: 31 }, (_, idx) => {
        const d = idx + 1;
        return `<option value="${d}">${ordinalDay(d)} day</option>`;
      }).join('');
    }

    const wSel = $('#bm-wallet');
    wSel.innerHTML =
      `<option value="">Choose when paying (Optional)</option>` +
      wallets.map((w) => `<option value="${w.id}">${esc(w.name)}</option>`).join('');
    wSel.value = bill && bill.default_wallet_id ? String(bill.default_wallet_id) : '';

    const cSel = $('#bm-category');
    if (bill?.category_name && !cats.some((c) => c.name === bill.category_name)) {
      cats.push({ id: -1, name: bill.category_name });
    }
    cSel.innerHTML = cats.map((c) => `<option value="${esc(c.name)}">${esc(c.name)}</option>`).join('');
    const defaultCat = cats.some((c) => c.name === 'Bills') ? 'Bills' : (cats[0]?.name || 'Other');
    cSel.value = bill?.category_name || defaultCat;
  }

  function openBillModal(bill = null) {
    const isEdit = Boolean(bill);
    populateBillModalSelects(bill);
    $('#bm-id').value = isEdit ? String(bill.id) : '';
    $('#bm-title').textContent = isEdit ? `Edit Bill: ${bill.name}` : 'Add Recurring Bill';
    $('#bm-submit-btn').textContent = isEdit ? 'Save Changes' : 'Save Recurring Bill';
    $('#bm-name').value = isEdit ? bill.name : '';
    $('#bm-amount').value = isEdit ? String(bill.amount) : '';
    $('#bm-gen-day').value = isEdit ? String(bill.gen_day) : '1';
    $('#bm-due-day').value = isEdit ? String(bill.due_day) : '10';
    const nmSel = $('#bm-due-next-month');
    nmSel.dataset.userPicked = isEdit ? '1' : '';
    nmSel.value = isEdit ? (bill.due_next_month ? '1' : '0') : '0';
    $('#bm-note').value = isEdit ? bill.note || '' : '';
    updateBillSchedulePreview(false);
    $('#bill-modal').classList.remove('hidden');
    $('#bm-name').focus();
  }

  $('#bm-gen-day').addEventListener('change', () => updateBillSchedulePreview(true));
  $('#bm-due-day').addEventListener('change', () => updateBillSchedulePreview(true));
  $('#bm-due-next-month').addEventListener('change', () => {
    $('#bm-due-next-month').dataset.userPicked = '1';
    updateBillSchedulePreview(false);
  });

  function openPayBillModal(bill) {
    const meta = state.meta;
    if (!meta) return;
    const wallets = [...meta.wallets];
    const cats = [...meta.categories.expense];

    $('#pbm-bill-id').value = String(bill.id);
    $('#pbm-title').textContent = `Pay Bill: ${bill.name}`;
    $('#pbm-subtitle').textContent = `Cycle ${bill.cycle_key} • Due ${fmtShortDate(bill.due_date)} (${bill.status_badge})`;
    $('#pbm-date').value = todayISO();
    $('#pbm-amount').value = Number(bill.amount).toFixed(2);

    const wSel = $('#pbm-wallet');
    wSel.innerHTML = wallets.map((w) => `<option value="${w.id}">${esc(w.name)}</option>`).join('');
    if (bill.default_wallet_id && wallets.some((w) => w.id === bill.default_wallet_id)) {
      wSel.value = String(bill.default_wallet_id);
    } else if (wallets[0]) {
      wSel.value = String(wallets[0].id);
    }

    const cSel = $('#pbm-category');
    if (bill.category_name && !cats.some((c) => c.name === bill.category_name)) {
      cats.push({ id: -1, name: bill.category_name });
    }
    cSel.innerHTML = cats.map((c) => `<option value="${esc(c.name)}">${esc(c.name)}</option>`).join('');
    cSel.value = bill.category_name || 'Bills';

    $('#pbm-note').value = `Recurring Bill: ${bill.name} (${bill.cycle_key})`;
    $('#pay-bill-modal').classList.remove('hidden');
    $('#pbm-amount').focus();
  }

  $('#bills-new-btn').addEventListener('click', () => openBillModal(null));
  $('#bm-close-btn').addEventListener('click', () => $('#bill-modal').classList.add('hidden'));
  $('#bm-cancel-btn').addEventListener('click', () => $('#bill-modal').classList.add('hidden'));
  $('#pbm-close-btn').addEventListener('click', () => $('#pay-bill-modal').classList.add('hidden'));
  $('#pbm-cancel-btn').addEventListener('click', () => $('#pay-bill-modal').classList.add('hidden'));

  $('#bm-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const bid = $('#bm-id').value;
    const widVal = $('#bm-wallet').value;
    const payload = {
      name: $('#bm-name').value.trim(),
      amount: round2(parseFloat($('#bm-amount').value)),
      gen_day: Number($('#bm-gen-day').value),
      due_day: Number($('#bm-due-day').value),
      due_next_month: $('#bm-due-next-month').value === '1',
      default_wallet_id: widVal ? Number(widVal) : null,
      category_name: $('#bm-category').value || 'Bills',
      note: $('#bm-note').value.trim(),
    };
    try {
      if (bid) {
        await api(`/api/bills/${bid}`, { method: 'PUT', body: payload });
        showToast('Recurring bill updated');
      } else {
        await api('/api/bills', { method: 'POST', body: payload });
        showToast('Recurring bill created');
      }
      $('#bill-modal').classList.add('hidden');
      await refreshAll();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  $('#pbm-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const bid = $('#pbm-bill-id').value;
    const payload = {
      wallet_id: Number($('#pbm-wallet').value),
      amount: round2(parseFloat($('#pbm-amount').value)),
      paid_date: $('#pbm-date').value,
      category_name: $('#pbm-category').value || 'Bills',
      note: $('#pbm-note').value.trim(),
    };
    try {
      await api(`/api/bills/${bid}/pay`, { method: 'POST', body: payload });
      $('#pay-bill-modal').classList.add('hidden');
      showToast('Bill paid & recorded in Ledger');
      await refreshAll();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.addEventListener('click', async (e) => {
    if (e.target.closest('[data-open-bills-tab]')) {
      closeNotifPopover();
      navigateTo('bills');
      return;
    }
    if (e.target.closest('[data-open-people-tab]')) {
      closeNotifPopover();
      navigateTo('people');
      return;
    }
    const payBtn = e.target.closest('[data-bill-pay]');
    if (payBtn) {
      const b = state.bills?.bills.find((x) => x.id === Number(payBtn.dataset.billPay));
      if (b) openPayBillModal(b);
      return;
    }
    const editBtn = e.target.closest('[data-bill-edit]');
    if (editBtn) {
      const b = state.bills?.bills.find((x) => x.id === Number(editBtn.dataset.billEdit));
      if (b) openBillModal(b);
      return;
    }
    const pauseBtn = e.target.closest('[data-bill-toggle-pause]');
    if (pauseBtn) {
      const b = state.bills?.bills.find((x) => x.id === Number(pauseBtn.dataset.billTogglePause));
      if (!b) return;
      try {
        await api(`/api/bills/${b.id}`, {
          method: 'PATCH',
          body: { is_paused: !b.is_paused },
        });
        showToast(b.is_paused ? `Resumed ${b.name}` : `Paused ${b.name}`);
        await refreshAll();
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
  });

  $('#bills-menu-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    Motion.OriginPopover?.openMenu(e.currentTarget, [
      { labelHtml: 'Show All Statuses', active: state.billsStatusFilter === 'all', onClick: () => { state.billsStatusFilter = 'all'; renderBillsScreen(); renderAutoPaysSection(); renderRecurringIncomesSection(); } },
      { labelHtml: 'Active Only', active: state.billsStatusFilter === 'active', onClick: () => { state.billsStatusFilter = 'active'; renderBillsScreen(); renderAutoPaysSection(); renderRecurringIncomesSection(); } },
      { labelHtml: 'Paused Only', active: state.billsStatusFilter === 'paused', onClick: () => { state.billsStatusFilter = 'paused'; renderBillsScreen(); renderAutoPaysSection(); renderRecurringIncomesSection(); } },
    ]);
  });

  // -------------------------------------------------------------------------
  // SCREEN 4: HISTORY
  // -------------------------------------------------------------------------
  function populateHistoryFilters() {
    if (!state.meta) return;
    const wSel = $('#hist-filter-wallet');
    const prevW = wSel.value;
    wSel.innerHTML =
      `<option value="">All Wallets</option>` +
      state.meta.all_wallets.map((w) => `<option value="${w.id}">${esc(w.name)}</option>`).join('');
    wSel.value = prevW;

    const pSel = $('#hist-filter-person');
    const prevP = pSel.value;
    pSel.innerHTML =
      `<option value="">All People</option>` +
      state.meta.all_people.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
    pSel.value = prevP;

    const cSel = $('#hist-filter-category');
    const prevC = cSel.value;
    const allCats = [
      ...state.meta.categories.expense.map((c) => c.name),
      ...state.meta.categories.income.map((c) => c.name),
      'Lend',
      'Borrow',
      'Transfer',
      'Settlement Adjustments / Rounding',
      'Invest (Silver)',
      'Invest (Mutual Fund)',
      'Invest (Stock)',
    ];
    const uniq = Array.from(new Set(allCats));
    cSel.innerHTML =
      `<option value="">All Categories</option>` +
      uniq.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
    cSel.value = prevC;
  }

  // -------------------------------------------------------------------------
  // RECURRING INCOME & INVESTMENT REDEMPTIONS (Inside Bills & Dues)
  // -------------------------------------------------------------------------
  function renderRecurringIncomesSection() {
    const ov = state.recurringIncomes;
    if (!ov) return;
    const { recurring_incomes: incomes, recent_executions } = ov;

    renderBillsUnifiedOverview();

    const grid = $('#rec-incomes-grid');
    if (!incomes.length) {
      grid.innerHTML = `<div class="col-span-full glass-card p-6 text-center text-sm text-[var(--text-muted)]">No recurring income or investment redemption schedules yet. Click <span class="font-semibold text-[var(--pos-text)]">+ Add Recurring Income</span> above to schedule Salary, SWP Redemptions or Dividends.</div>`;
    } else {
      const statusBadge = {
        active: ['Active', 'bg-[var(--pos-soft)] text-[var(--pos-text)] border border-[var(--pos-border)]'],
        paused: ['Paused', 'bg-[var(--warn-soft)] text-[var(--warn-text)] border border-[var(--warn-border)]'],
        completed: ['Completed', 'bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent-border)]'],
        cancelled: ['Cancelled', 'bg-[var(--bg-well)] text-[var(--text-secondary)] dark:text-[var(--text-muted)] border border-[var(--border-strong)]'],
      };
      const typeLabelMap = {
        salary: 'Salary',
        investment_redemption: 'Investment Redemption',
        dividend: 'Dividend / Gain',
        rental: 'Rental / Retainer',
        other: 'Recurring Income',
      };
      const visibleIncomes = incomes.filter((ri) => {
        if (undoQueue.isPendingKey(`ri:${ri.id}`)) return false;
        if (state.billsStatusFilter === 'active') return ri.status === 'active';
        if (state.billsStatusFilter === 'paused') return ri.status === 'paused';
        return true;
      });
      grid.innerHTML = visibleIncomes
        .map((ri) => {
          const [sLabel, sCls] = statusBadge[ri.status] || statusBadge.active;
          const durText = ri.duration_months > 0 ? `${ri.executed_count}/${ri.duration_months} mo (${ri.remaining_count} left)` : `${ri.executed_count} credited • Ongoing`;
          const canControl = ri.status === 'active' || ri.status === 'paused';
          return `
            <div data-undo-key="ri:${ri.id}" class="glass-card rounded-[28px] p-4 space-y-3">
              <div class="flex items-start justify-between gap-2">
                <div class="min-w-0">
                  <div class="text-sm font-bold truncate">${esc(ri.name)}</div>
                  <div class="text-[11px] text-[var(--text-muted)] truncate">${esc(typeLabelMap[ri.income_type] || ri.income_type)} • ${esc(ri.category_name)} → ${esc(ri.wallet_name)}</div>
                </div>
                <span class="shrink-0 text-[10px] font-bold px-2.5 py-0.5 rounded-full ${sCls}">${sLabel}</span>
              </div>
              <div class="flex items-baseline justify-between gap-2">
                <div class="text-xl font-bold">${moneySpan(ri.amount, 'text-[var(--pos-text)]', true)}</div>
                <div class="text-[11px] text-[var(--text-muted)] tabular-nums">Every ${ordinalDay(ri.credit_day)} • ${esc(ri.credit_time)} IST</div>
              </div>
              <div class="glass-subcard p-2.5 rounded-xl text-[11px] space-y-0.5">
                <div class="text-[var(--text-secondary)] font-medium">${ri.next_credit_label ? `Next credit: ${esc(ri.next_credit_label)}` : `Started ${esc(fmtShortDate(ri.start_date))}`}</div>
                ${ri.next_adjustment_reason ? `<div class="text-[10px] font-semibold text-[var(--warn-text)]">${esc(ri.next_adjustment_reason)}</div>` : ''}
                <div class="text-[var(--text-muted)] tabular-nums">${esc(durText)}${ri.end_date_preview ? ` • Ends ${esc(fmtShortDate(ri.end_date_preview))}` : ''}</div>
              </div>
              ${ri.note ? `<div class="text-[11px] text-[var(--text-muted)] truncate">${esc(ri.note)}</div>` : ''}
              <div class="flex flex-wrap items-center gap-1.5 pt-0.5">
                <button type="button" data-ri-edit="${ri.id}" class="px-2.5 py-1.5 rounded-xl glass-btn-ghost text-[11px] font-semibold">Edit</button>
                ${canControl ? `<button type="button" data-ri-toggle="${ri.id}" class="px-2.5 py-1.5 rounded-xl glass-btn-ghost text-[11px] font-semibold">${ri.status === 'paused' ? 'Resume' : 'Pause'}</button>` : ''}
                ${canControl ? `<button type="button" data-ri-cancel="${ri.id}" class="px-2.5 py-1.5 rounded-xl glass-btn-ghost text-[11px] font-semibold text-[var(--warn-text)]">Cancel</button>` : ''}
                ${holdBtnHtml({
                  label: 'Delete',
                  holdLabel: 'Hold...',
                  cls: 'px-2.5 py-1.5 rounded-xl glass-btn-rose text-[11px] font-semibold ml-auto',
                  minWidthCls: 'min-w-[62px]',
                  attrs: `data-ri-delete="${ri.id}"`,
                })}
              </div>
            </div>`;
        })
        .join('');
    }

    const visibleRiExecs = recent_executions.filter((ex) => !ex.transaction_id || !undoQueue.isPendingKey(`tx:${ex.transaction_id}`));
    $('#rec-income-exec-count').textContent = `${visibleRiExecs.length} credit(s)`;
    const tbody = $('#rec-income-exec-tbody');
    if (!visibleRiExecs.length) {
      tbody.innerHTML = `<tr><td colspan="6" class="px-4 py-6 text-center text-xs text-[var(--text-muted)]">No recurring income credits executed yet.</td></tr>`;
    } else {
      tbody.innerHTML = visibleRiExecs
        .map(
          (ex) => `
          <tr ${ex.transaction_id ? `data-undo-key="tx:${ex.transaction_id}"` : ''} class="border-b border-[var(--border-hairline-color)] hover:bg-[var(--bg-row-hover)]">
            <td class="px-5 py-2.5 text-xs tabular-nums">${esc(ex.scheduled_at_ist)} IST</td>
            <td class="px-3 py-2.5 font-semibold">${esc(ex.income_name)}</td>
            <td class="px-3 py-2.5 text-xs tabular-nums">#${ex.cycle_index} (${esc(ex.cycle_key)})</td>
            <td class="px-3 py-2.5 text-xs">${esc(ex.wallet_name)}</td>
            <td class="px-3 py-2.5 text-right font-bold tabular-nums">${moneySpan(ex.amount, 'text-[var(--pos-text)]', true)}</td>
            <td class="px-5 py-2.5 text-right">
              ${ex.transaction_id ? holdBtnHtml({ label: 'Delete', holdLabel: 'Hold...', cls: 'px-2 py-1 rounded-lg glass-btn-rose text-[11px] font-semibold', minWidthCls: 'min-w-[58px]', attrs: `data-delete-tx="${ex.transaction_id}"` }) : '<span class="text-[11px] text-[var(--text-muted)]">—</span>'}
            </td>
          </tr>`
        )
        .join('');
    }
  }

  const INDIAN_HOLIDAYS_JS = {
    '2026-03-04': 'Holi', '2026-03-21': 'Id-ul-Fitr', '2026-03-26': 'Ram Navami', '2026-03-31': 'Mahavir Jayanti',
    '2026-04-03': 'Good Friday', '2026-05-01': 'Buddha Purnima', '2026-05-27': 'Id-ul-Zuha', '2026-06-26': 'Muharram',
    '2026-08-26': 'Milad-un-Nabi', '2026-09-04': 'Janmashtami', '2026-10-20': 'Dussehra', '2026-11-08': 'Diwali',
    '2026-11-24': 'Guru Nanak Jayanti', '2027-03-10': 'Id-ul-Fitr', '2027-03-23': 'Holi', '2027-03-26': 'Good Friday',
    '2027-04-15': 'Ram Navami', '2027-04-19': 'Mahavir Jayanti', '2027-05-17': 'Id-ul-Zuha', '2027-05-20': 'Buddha Purnima',
    '2027-06-16': 'Muharram', '2027-08-25': 'Janmashtami', '2027-10-09': 'Dussehra', '2027-10-29': 'Diwali',
    '2027-11-14': 'Guru Nanak Jayanti',
  };
  function _jsHolidayName(dt) {
    const iso = dt.toISOString().slice(0, 10);
    if (INDIAN_HOLIDAYS_JS[iso]) return INDIAN_HOLIDAYS_JS[iso];
    const mmdd = iso.slice(5);
    if (mmdd === '01-26') return 'Republic Day';
    if (mmdd === '08-15') return 'Independence Day';
    if (mmdd === '10-02') return 'Gandhi Jayanti';
    if (mmdd === '12-25') return 'Christmas Day';
    return null;
  }
  function _jsResolveSalaryCreditDate(startIso, day, adjustHolidays) {
    if (!startIso) return null;
    const [sy, sm, sd] = startIso.split('-').map(Number);
    const clampedDay = (y, m, d) => Math.min(d, new Date(Date.UTC(y, m, 0)).getUTCDate());
    let cy = sy, cm = sm;
    if (clampedDay(sy, sm, day) < sd) {
      cm += 1;
      if (cm > 12) { cm = 1; cy += 1; }
    }
    const nomDay = clampedDay(cy, cm, day);
    const nom = new Date(Date.UTC(cy, cm - 1, nomDay));
    if (!adjustHolidays) return { nomIso: nom.toISOString().slice(0, 10), effIso: nom.toISOString().slice(0, 10), reason: '' };
    const reasons = [];
    const eff = new Date(nom.getTime());
    const fmt = (dt) => fmtShortDate(dt.toISOString().slice(0, 10));
    if (nom.getUTCDay() === 0) {
      reasons.push(`${fmt(nom)} is Sunday`);
      eff.setUTCDate(eff.getUTCDate() + 1);
      for (let i = 0; i < 15; i++) {
        const w = eff.getUTCDay(), h = _jsHolidayName(eff);
        if (w === 0 || w === 6) { reasons.push(`${fmt(eff)} is weekend`); eff.setUTCDate(eff.getUTCDate() + 1); }
        else if (h) { reasons.push(`${fmt(eff)} is ${h}`); eff.setUTCDate(eff.getUTCDate() + 1); }
        else break;
      }
    } else {
      for (let i = 0; i < 15; i++) {
        const w = eff.getUTCDay(), h = _jsHolidayName(eff);
        if (w === 0 || w === 6) { reasons.push(`${fmt(eff)} is ${w === 6 ? 'Saturday' : 'Sunday'}`); eff.setUTCDate(eff.getUTCDate() - 1); }
        else if (h) { reasons.push(`${fmt(eff)} is ${h}`); eff.setUTCDate(eff.getUTCDate() - 1); }
        else break;
      }
    }
    const effIso = eff.toISOString().slice(0, 10);
    const nomIso = nom.toISOString().slice(0, 10);
    return { nomIso, effIso, reason: effIso !== nomIso ? `${reasons.join(' & ')} → credits ${fmtShortDate(effIso)}` : '' };
  }

  function updateRecurringIncomePreview() {
    const day = Number($('#rim-credit-day').value || 26);
    const time = $('#rim-credit-time').value || '09:00';
    const dur = Number($('#rim-duration').value || 0);
    const adj = Boolean($('#rim-adjust-holidays')?.checked);
    const startVal = $('#rim-start-date').value || todayISO();
    const previewFrom = startVal >= todayISO() ? startVal : todayISO();
    const wName = $('#rim-wallet').selectedOptions[0]?.textContent || 'selected account';
    const durLabel = dur > 0 ? `for ${dur} month(s)` : 'ongoing until cancelled';
    const res = _jsResolveSalaryCreditDate(previewFrom, day, adj);
    const adjNote = res && res.reason ? ` Next scheduled credit: ${fmtShortDate(res.effIso)} at ${time} IST (${res.reason}).` : (res ? ` Next credit: ${fmtShortDate(res.effIso)} at ${time} IST.` : '');
    $('#rim-preview').textContent = `Auto-credits ${wName} on the ${ordinalDay(day)} of each month at ${time} IST (${durLabel}).${adjNote}`;
  }

  function openRecurringIncomeModal(ri = null) {
    const wallets = (state.meta?.wallets || []).filter((w) => w.wallet_type !== 'credit_card');
    const cats = [...(state.meta?.categories?.income || [])];
    ['Investment Redemption', 'Dividend / Gain', 'Salary'].forEach((cname) => {
      if (!cats.some((c) => c.name === cname)) cats.push({ id: -1, name: cname });
    });

    const daySel = $('#rim-credit-day');
    if (daySel && daySel.options.length === 0) {
      daySel.innerHTML = Array.from({ length: 31 }, (_, i) => {
        const d = i + 1;
        return `<option value="${d}">${ordinalDay(d)} of every month</option>`;
      }).join('');
    }

    const wSel = $('#rim-wallet');
    wSel.innerHTML = wallets.map((w) => `<option value="${w.id}">${esc(w.name)}</option>`).join('');
    const cSel = $('#rim-category');
    if (ri?.category_name && !cats.some((c) => c.name === ri.category_name)) {
      cats.push({ id: -1, name: ri.category_name });
    }
    cSel.innerHTML = cats.map((c) => `<option value="${esc(c.name)}">${esc(c.name)}</option>`).join('');

    const isEdit = Boolean(ri);
    const today = todayISO();
    $('#rim-id').value = isEdit ? String(ri.id) : '';
    $('#rim-title').textContent = isEdit ? `Edit Recurring Income: ${ri.name}` : 'Add Recurring Income';
    $('#rim-submit-btn').textContent = isEdit ? 'Save Changes' : 'Save Recurring Income';
    $('#rim-name').value = isEdit ? ri.name : '';
    $('#rim-type').value = isEdit ? ri.income_type : 'salary';
    $('#rim-amount').value = isEdit ? String(ri.amount) : '';
    $('#rim-start-date').value = isEdit ? ri.start_date : today;
    $('#rim-credit-time').value = isEdit ? ri.credit_time : '09:00';
    // Salary defaults to 26th of every month with weekend & holiday adjustment enabled
    $('#rim-credit-day').value = isEdit ? String(ri.credit_day) : '26';
    if ($('#rim-adjust-holidays')) {
      $('#rim-adjust-holidays').checked = isEdit ? Boolean(ri.adjust_business_days) : true;
    }
    $('#rim-duration').value = isEdit ? String(ri.duration_months || 0) : '0';
    $('#rim-note').value = isEdit ? ri.note || '' : '';
    if (isEdit && ri.wallet_id) wSel.value = String(ri.wallet_id);
    else if (wallets[0]) wSel.value = String(wallets[0].id);
    cSel.value = isEdit ? (ri.category_name || 'Salary') : 'Salary';

    updateRecurringIncomePreview();
    $('#rec-income-modal').classList.remove('hidden');
    $('#rim-name').focus();
  }

  $('#rec-income-new-btn').addEventListener('click', () => openRecurringIncomeModal(null));
  $('#rim-close-btn').addEventListener('click', () => $('#rec-income-modal').classList.add('hidden'));
  $('#rim-cancel-btn').addEventListener('click', () => $('#rec-income-modal').classList.add('hidden'));
  $('#rim-type').addEventListener('change', () => {
    if ($('#rim-id').value) return;
    const t = $('#rim-type').value;
    if (t === 'salary') {
      $('#rim-category').value = 'Salary';
      $('#rim-credit-day').value = '26';
      if ($('#rim-adjust-holidays')) $('#rim-adjust-holidays').checked = true;
    } else if (t === 'investment_redemption') {
      $('#rim-category').value = 'Investment Redemption';
      if ($('#rim-adjust-holidays')) $('#rim-adjust-holidays').checked = false;
    } else if (t === 'dividend') {
      $('#rim-category').value = 'Dividend / Gain';
      if ($('#rim-adjust-holidays')) $('#rim-adjust-holidays').checked = false;
    } else {
      if ($('#rim-adjust-holidays')) $('#rim-adjust-holidays').checked = false;
    }
    updateRecurringIncomePreview();
  });
  $('#rim-start-date').addEventListener('change', () => {
    const val = $('#rim-start-date').value;
    if (val && !$('#rim-id').value && $('#rim-type').value !== 'salary') {
      const d = Number(val.split('-')[2]);
      if (d >= 1 && d <= 31) $('#rim-credit-day').value = String(d);
    }
    updateRecurringIncomePreview();
  });
  ['#rim-credit-day', '#rim-credit-time', '#rim-duration', '#rim-wallet', '#rim-adjust-holidays'].forEach((sel) => {
    $(sel)?.addEventListener('change', updateRecurringIncomePreview);
  });

  $('#rim-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const rid = $('#rim-id').value;
    const payload = {
      name: $('#rim-name').value.trim(),
      income_type: $('#rim-type').value || 'salary',
      amount: round2(parseFloat($('#rim-amount').value)),
      start_date: $('#rim-start-date').value,
      credit_day: Number($('#rim-credit-day').value),
      credit_time: $('#rim-credit-time').value || '09:00',
      duration_months: Number($('#rim-duration').value) || 0,
      wallet_id: Number($('#rim-wallet').value),
      category_name: $('#rim-category').value || 'Salary',
      note: $('#rim-note').value.trim(),
      adjust_business_days: Boolean($('#rim-adjust-holidays')?.checked),
    };
    try {
      if (rid) {
        await api(`/api/recurring-incomes/${rid}`, { method: 'PUT', body: payload });
        showToast('Recurring income updated');
      } else {
        const res = await api('/api/recurring-incomes', { method: 'POST', body: payload });
        showToast(res.executed_count > 0 ? `Recurring income saved & ${res.executed_count} credit posted!` : `Recurring income scheduled (${res.next_credit_label || 'IST'})`);
      }
      $('#rec-income-modal').classList.add('hidden');
      await refreshAll();
    } catch (err) {
      const msg = err?.message || 'Save failed';
      if (msg === 'Not Found') {
        showToast('Server missing /api/recurring-incomes (404). Hard-refresh (Ctrl+Shift+R) or restart start_app.bat if running locally.', 'error');
      } else {
        showToast(msg, 'error');
      }
    }
  });

  document.addEventListener('click', async (e) => {
    const toggleBtn = e.target.closest('[data-ri-toggle]');
    if (toggleBtn) {
      const ri = state.recurringIncomes?.recurring_incomes.find((x) => x.id === Number(toggleBtn.dataset.riToggle));
      if (!ri) return;
      const nextStatus = ri.status === 'paused' ? 'active' : 'paused';
      try {
        await api(`/api/recurring-incomes/${ri.id}`, { method: 'PATCH', body: { status: nextStatus } });
        showToast(nextStatus === 'active' ? `Resumed ${ri.name}` : `Paused ${ri.name}`);
        await refreshAll();
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    const cancelBtn = e.target.closest('[data-ri-cancel]');
    if (cancelBtn) {
      const ri = state.recurringIncomes?.recurring_incomes.find((x) => x.id === Number(cancelBtn.dataset.riCancel));
      if (!ri) return;
      if (!confirm(`Cancel recurring income "${ri.name}"? Future scheduled credits will stop, while past History stays intact.`)) return;
      try {
        await api(`/api/recurring-incomes/${ri.id}`, { method: 'PATCH', body: { status: 'cancelled' } });
        showToast(`Cancelled: ${ri.name}`);
        await refreshAll();
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
    const editBtn = e.target.closest('[data-ri-edit]');
    if (editBtn) {
      const ri = state.recurringIncomes?.recurring_incomes.find((x) => x.id === Number(editBtn.dataset.riEdit));
      if (ri) openRecurringIncomeModal(ri);
      return;
    }
    const bTabBtn = e.target.closest('[data-bills-subtab]');
    if (bTabBtn) {
      state.billsSubTab = bTabBtn.dataset.billsSubtab || 'overview';
      renderBillsUnifiedOverview();
      return;
    }
    const bHistFilterBtn = e.target.closest('[data-bills-hist-filter]');
    if (bHistFilterBtn) {
      state.billsHistoryFilter = bHistFilterBtn.dataset.billsHistFilter || 'all';
      renderBillsUnifiedHistory();
      return;
    }
    const bQuickAdd = e.target.closest('[data-bills-quick-add]');
    if (bQuickAdd) {
      const kind = bQuickAdd.dataset.billsQuickAdd;
      if (kind === 'bill') openBillModal(null);
      else if (kind === 'autopay') openAutoPayModal(null);
      else if (kind === 'income') openRecurringIncomeModal(null);
      return;
    }
  });

  // -------------------------------------------------------------------------
  // SCREEN 3E: ANALYTICS & INSIGHTS
  // -------------------------------------------------------------------------
  function _anDestroyChart(key) {
    if (state.charts[key]) {
      state.charts[key].destroy();
      state.charts[key] = null;
    }
  }

  function _anChartTheme() {
    const isDark = document.documentElement.classList.contains('dark');
    const textColor = isDark ? '#98A9C4' : '#536684';
    const gridColor = isDark ? 'rgba(83, 102, 132, 0.16)' : 'rgba(17, 21, 34, 0.08)';
    return {
      isDark,
      textColor,
      gridColor,
      tooltip: {
        backgroundColor: isDark ? 'rgba(17, 21, 34, 0.90)' : 'rgba(255, 255, 255, 0.94)',
        titleColor: isDark ? '#DCE3EF' : '#111522',
        bodyColor: isDark ? 'rgba(220, 227, 239, 0.80)' : '#536684',
        borderColor: isDark ? 'rgba(152, 169, 196, 0.24)' : 'rgba(17, 21, 34, 0.12)',
        borderWidth: 1,
        padding: 10,
        cornerRadius: 12,
        displayColors: true,
      },
    };
  }

  function _anDeltaBadge(delta, invertGood = false) {
    if (delta === null || delta === undefined || Number.isNaN(Number(delta))) {
      return '<span class="text-[10px] text-[var(--text-muted)]">No prior period baseline</span>';
    }
    const v = Number(delta);
    const sign = v > 0 ? '+' : '';
    const isGood = invertGood ? v <= 0 : v >= 0;
    const cls = isGood
      ? 'bg-[var(--pos-soft)] text-[var(--pos-text)] border-[var(--pos-border)]'
      : 'bg-[var(--neg-soft)] text-[var(--neg-text)] border-[var(--neg-border)]';
    return `<span class="inline-flex items-center px-1.5 py-0.5 rounded-full border text-[10px] font-bold tabular-nums ${cls}">${sign}${v.toFixed(1)}% vs prior</span>`;
  }

  function _anDateBounds(tf, refIso) {
    const [ry, rm, rd] = refIso.split('-').map(Number);
    const shiftYm = (y, m, delta) => {
      const idx = y * 12 + (m - 1) + delta;
      return [Math.floor(idx / 12), (idx % 12) + 1];
    };
    const pad2 = (n) => String(n).padStart(2, '0');
    const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
    const ymStart = (y, m) => `${y}-${pad2(m)}-01`;
    const ymEnd = (y, m) => `${y}-${pad2(m)}-${pad2(lastDay(y, m))}`;
    const mNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const fmtYm = (y, m) => `${mNames[m - 1]} ${y}`;

    if (tf === 'last_month') {
      const [cy, cm] = shiftYm(ry, rm, -1);
      const [py, pm] = shiftYm(ry, rm, -2);
      return { curStart: ymStart(cy, cm), curEnd: ymEnd(cy, cm), prevStart: ymStart(py, pm), prevEnd: ymEnd(py, pm), label: `Last Month (${fmtYm(cy, cm)})`, prevLabel: fmtYm(py, pm), trendEnd: [cy, cm], trendMonths: 6 };
    }
    if (tf === 'last_3m') {
      const [sy, sm] = shiftYm(ry, rm, -2);
      const [psy, psm] = shiftYm(ry, rm, -5);
      const [pey, pem] = shiftYm(ry, rm, -3);
      return { curStart: ymStart(sy, sm), curEnd: ymEnd(ry, rm), prevStart: ymStart(psy, psm), prevEnd: ymEnd(pey, pem), label: `Last 3 Months (${fmtYm(sy, sm)} – ${fmtYm(ry, rm)})`, prevLabel: 'Prior 3 Months', trendEnd: [ry, rm], trendMonths: 3 };
    }
    if (tf === 'last_6m') {
      const [sy, sm] = shiftYm(ry, rm, -5);
      const [psy, psm] = shiftYm(ry, rm, -11);
      const [pey, pem] = shiftYm(ry, rm, -6);
      return { curStart: ymStart(sy, sm), curEnd: ymEnd(ry, rm), prevStart: ymStart(psy, psm), prevEnd: ymEnd(pey, pem), label: `Last 6 Months (${fmtYm(sy, sm)} – ${fmtYm(ry, rm)})`, prevLabel: 'Prior 6 Months', trendEnd: [ry, rm], trendMonths: 6 };
    }
    if (tf === 'this_year') {
      return { curStart: `${ry}-01-01`, curEnd: `${ry}-12-31`, prevStart: `${ry - 1}-01-01`, prevEnd: `${ry - 1}-12-31`, label: `This Year (${ry})`, prevLabel: String(ry - 1), trendEnd: [ry, rm], trendMonths: rm };
    }
    if (tf === 'all_time') {
      return { curStart: null, curEnd: null, prevStart: null, prevEnd: null, label: 'All Time', prevLabel: null, trendEnd: [ry, rm], trendMonths: 12 };
    }
    const [py, pm] = shiftYm(ry, rm, -1);
    return { curStart: ymStart(ry, rm), curEnd: ymEnd(ry, rm), prevStart: ymStart(py, pm), prevEnd: ymEnd(py, pm), label: `This Month (${fmtYm(ry, rm)})`, prevLabel: fmtYm(py, pm), trendEnd: [ry, rm], trendMonths: 6 };
  }

  async function _buildClientAnalyticsFallback(tf) {
    if (!state.dashboard) await refreshAll();
    const txs = await api('/api/transactions?limit=2000');
    const refIso = todayISO();
    const [ry, rm, rd] = refIso.split('-').map(Number);
    const spec = _anDateBounds(tf, refIso);
    const dash = state.dashboard || {};
    const kpis = dash.kpis || {};
    const wallets = dash.wallets || [];
    const billsSum = dash.bills_summary || {};
    const inv = state.investments || { summary: {}, holdings: [] };
    const people = state.people || [];
    const resvSum = state.reserves?.summary || {};

    const bankCash = round2(kpis.bank_cash_total || 0);
    const ccBilled = round2(kpis.billed_card_due || 0);
    const ccUnbilled = round2(kpis.unbilled_card_amount || 0);
    const ccOutstanding = round2(Math.max(0, -(kpis.credit_card_net || 0)));
    const totalLimit = round2(wallets.filter((w) => w.wallet_type === 'credit_card').reduce((s, w) => s + Number(w.credit_limit || 0), 0));
    const billsDue = round2(billsSum.total_due_now || 0);
    const billsUp = round2(billsSum.upcoming_total || 0);
    const recBills = round2(billsDue + billsUp);
    const iOwe = round2(kpis.i_owe || 0);
    const owedToMe = round2(kpis.owed_to_me || 0);
    const upcomingCommit = round2(ccBilled + recBills + iOwe);
    const safeSpend = round2(bankCash - upcomingCommit);
    const daysInMo = new Date(Date.UTC(ry, rm, 0)).getUTCDate();
    const daysRem = Math.max(1, daysInMo - rd + 1);
    const dailyAllowance = round2(Math.max(0, safeSpend) / daysRem);

    const curYm = `${ry}-${String(rm).padStart(2, '0')}`;
    const curMonthLabel = new Date(Date.UTC(ry, rm - 1, 1)).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
    const ccBilledThisMo = round2(wallets.filter((w) => w.wallet_type === 'credit_card' && Number(w.credit_card?.billed_due || 0) >= 0.01 && (!w.credit_card?.due_date || String(w.credit_card.due_date).slice(0, 7) <= curYm)).reduce((s, w) => s + Number(w.credit_card?.billed_due || 0), 0));
    const ccBilledNextMo = round2(Math.max(0, ccBilled - ccBilledThisMo));
    const billRows = state.bills?.bills || [];
    const billsThisMo = round2(billRows.filter((b) => ['overdue', 'due', 'upcoming'].includes(b.status) && (!b.due_date || String(b.due_date).slice(0, 7) <= curYm)).reduce((s, b) => s + Number(b.amount || 0), 0));
    const billsNextMo = round2(Math.max(0, recBills - billsThisMo));
    const curMoCommit = round2(ccBilledThisMo + billsThisMo + iOwe);
    const curMoSafe = round2(bankCash - curMoCommit);
    const nextMoCommit = round2(ccBilledNextMo + billsNextMo);
    const curMoDailyAllow = round2(Math.max(0, curMoSafe) / daysRem);
    const curMoCommitPct = bankCash > 0 ? Math.round(Math.min(100, (curMoCommit / bankCash) * 100) * 10) / 10 : (curMoCommit > 0 ? 100 : 0);

    const prevIdx = ry * 12 + (rm - 1) - 1;
    const lastYm = `${Math.floor(prevIdx / 12)}-${String((prevIdx % 12) + 1).padStart(2, '0')}`;
    const inRange = (d, s, e) => (!s || d >= s) && (!e || d <= e);

    let periodInc = 0, periodExp = 0, prevInc = 0, prevExp = 0, mtdExp = 0, lastMoExp = 0;
    const catMap = {};
    const wd = [0, 0, 0, 0, 0, 0, 0];
    const wdDates = [[], [], [], [], [], [], []];
    const md = new Array(31).fill(0);
    const refDt = new Date(Date.UTC(ry, rm - 1, rd));
    const weekOffset = (refDt.getUTCDay() + 6) % 7;
    const weekStartDt = new Date(refDt.getTime() - weekOffset * 86400000);
    const weekEndDt = new Date(weekStartDt.getTime() + 6 * 86400000);
    const weekStartIso = weekStartDt.toISOString().slice(0, 10);
    const weekEndIso = weekEndDt.toISOString().slice(0, 10);
    const tw = [0, 0, 0, 0, 0, 0, 0];
    const topEx = [];
    const buckets = {};

    (Array.isArray(txs) ? txs : []).forEach((t) => {
      if (t.action_type !== 'income' && t.action_type !== 'expense') return;
      const d = String(t.date || '').slice(0, 10);
      const ym = d.slice(0, 7);
      const val = t.action_type === 'income' ? Number(t.amount || 0) : Number(t.my_share ?? t.amount ?? 0);
      if (val <= 0) return;
      buckets[ym] = buckets[ym] || { income: 0, expense: 0 };
      if (t.action_type === 'income') buckets[ym].income += val;
      else buckets[ym].expense += val;
      if (t.action_type === 'expense') {
        if (ym === curYm) mtdExp += val;
        else if (ym === lastYm) lastMoExp += val;
        if (d >= weekStartIso && d <= weekEndIso) {
          const dtW = new Date(`${d}T00:00:00Z`);
          if (!Number.isNaN(dtW.getTime())) tw[(dtW.getUTCDay() + 6) % 7] += val;
        }
      }
      if (inRange(d, spec.prevStart, spec.prevEnd)) {
        if (t.action_type === 'income') prevInc += val;
        else prevExp += val;
      }
      if (inRange(d, spec.curStart, spec.curEnd)) {
        if (t.action_type === 'income') periodInc += val;
        else {
          periodExp += val;
          const cat = (t.category_name || 'Other').trim() || 'Other';
          catMap[cat] = catMap[cat] || { category: cat, amount: 0, count: 0 };
          catMap[cat].amount += val;
          catMap[cat].count += 1;
          const dt = new Date(`${d}T00:00:00Z`);
          if (!Number.isNaN(dt.getTime())) {
            const wi = (dt.getUTCDay() + 6) % 7;
            wd[wi] += val;
            if (!wdDates[wi].includes(d)) wdDates[wi].push(d);
            md[dt.getUTCDate() - 1] += val;
          }
          topEx.push({ id: t.id, date: d, category: cat, amount: round2(val), is_split: Boolean(t.is_split), borrow_mode: t.borrow_mode || '', payer: t.wallet_name || (t.paid_by_person_name ? `Paid by ${t.paid_by_person_name}` : '—'), note: t.note || '' });
        }
      }
    });

    periodInc = round2(periodInc); periodExp = round2(periodExp);
    prevInc = round2(prevInc); prevExp = round2(prevExp);
    mtdExp = round2(mtdExp); lastMoExp = round2(lastMoExp);
    const pctDelta = (c, p) => (p > 1e-9 ? Math.round(((c - p) / p) * 1000) / 10 : null);
    const burnRate = round2(mtdExp / Math.max(1, rd));
    const projMoSpend = round2(burnRate * daysInMo);
    const projMoLiq = round2(bankCash - Math.max(0, projMoSpend - mtdExp));
    const mNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const trend = [];
    for (let off = spec.trendMonths - 1; off >= 0; off--) {
      const idx = spec.trendEnd[0] * 12 + (spec.trendEnd[1] - 1) - off;
      const ty = Math.floor(idx / 12), tm = (idx % 12) + 1;
      const ym = `${ty}-${String(tm).padStart(2, '0')}`;
      const inc = round2(buckets[ym]?.income || 0);
      const exp = round2(buckets[ym]?.expense || 0);
      trend.push({ ym, label: `${mNames[tm - 1]} '${String(ty).slice(-2)}`, income: inc, expense: exp, net_cash_flow: round2(inc - exp) });
    }
    const cats = Object.values(catMap).sort((a, b) => b.amount - a.amount).map((c) => ({ ...c, amount: round2(c.amount), share_pct: periodExp > 0 ? Math.round((c.amount / periodExp) * 1000) / 10 : 0 }));
    topEx.sort((a, b) => b.amount - a.amount);

    const holdings = inv.holdings || [];
    const byType = ['Silver', 'Mutual Fund', 'Stock'].map((tname) => {
      const grp = holdings.filter((h) => h.asset_type === tname);
      const cost = round2(grp.reduce((s, h) => s + Number(h.invested_cost || 0), 0));
      const val = round2(grp.reduce((s, h) => s + Number(h.current_value || 0), 0));
      const pnl = round2(val - cost);
      return { asset_type: tname, invested_cost: cost, current_value: val, unrealized_pnl: pnl, unrealized_pnl_pct: cost > 0 ? Math.round((pnl / cost) * 1000) / 10 : 0, holdings_count: grp.filter((h) => Number(h.quantity || 0) > 0).length };
    });
    const invVal = round2(kpis.total_investment_value || 0);
    const invCost = round2(kpis.total_investment_cost || 0);
    const invPnl = round2(invVal - invCost);
    const openFr = people.filter((p) => Math.abs(Number(p.balance || 0)) >= 0.01).sort((a, b) => Math.abs(b.balance) - Math.abs(a.balance)).slice(0, 8);
    const confirmedRec = round2(people.filter((p) => Number(p.balance || 0) > 0 && (p.receivable_status || 'potential') === 'confirmed').reduce((s, p) => s + Number(p.balance || 0), 0));
    const potentialRec = round2(Math.max(0, owedToMe - confirmedRec));
    const curCyclePay = round2(people.filter((p) => Number(p.balance || 0) < 0 && (p.payable_status || 'current_cycle') !== 'deferred').reduce((s, p) => s + (-Number(p.balance || 0)), 0));
    const deferredPay = round2(Math.max(0, iOwe - curCyclePay));
    const wdLabels = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const c1Commit = round2(ccBilled + billsDue + curCyclePay);
    const c1RepayCap = round2(bankCash + confirmedRec);
    const c1CashBefore = round2(bankCash - c1Commit);
    const c1CashShort = round2(Math.max(0, c1Commit - bankCash));
    const c1Raw = round2(c1RepayCap - c1Commit);
    const c1Safe = round2(Math.max(0, c1Raw));
    const c1Uncov = round2(Math.max(0, -c1Raw));
    const c1RecNeed = round2(Math.min(confirmedRec, c1CashShort));
    const c1CovStatus = bankCash >= c1Commit ? 'covered_by_cash' : (c1RepayCap >= c1Commit ? 'collect_confirmed' : 'uncovered_deficit');
    const c1CovPct = c1Commit <= 0 ? 100 : (c1RepayCap <= 0 ? 0 : Math.round(Math.min(100, (c1RepayCap / c1Commit) * 100) * 10) / 10);
    const c1Daily = round2(c1Safe / daysRem);
    const c2Commit = round2(ccUnbilled + billsUp);
    const c2Proj = round2(c1Raw - c2Commit);
    const utilPct = totalLimit > 0 ? Math.round((ccOutstanding / totalLimit) * 1000) / 10 : 0;
    const healthyCap = totalLimit > 0 ? round2(totalLimit * 0.30) : 0;
    const utilPaydown = totalLimit > 0 ? round2(Math.max(0, ccOutstanding - healthyCap)) : 0;
    const defNote = deferredPay > 0 ? ` Deferred liabilities (Red): ${fmtINR(deferredPay)} excluded from Cycle 1 — plan payoff after Cycle 2 salary.` : '';
    const waterfall = {
      cycle1: {
        current_liquid_cash: bankCash,
        confirmed_receivables: confirmedRec,
        potential_receivables: potentialRec,
        collectible_receivables: owedToMe,
        repayment_capacity: c1RepayCap,
        cc_billed_due: ccBilled,
        current_due_bills: billsDue,
        current_cycle_payables: curCyclePay,
        deferred_payables: deferredPay,
        friend_payables: curCyclePay,
        total_friend_payables: iOwe,
        total_commitments: c1Commit,
        cash_before_receivables: c1CashBefore,
        raw_net: c1Raw,
        safe_to_spend: c1Safe,
        cash_shortfall: c1CashShort,
        shortfall: c1CashShort,
        receivables_needed_to_cover: c1RecNeed,
        uncovered_after_receivables: c1Uncov,
        coverage_status: c1CovStatus,
        covered_pct: c1CovPct,
        daily_safe_limit: c1Daily,
      },
      cycle2: {
        carry_forward_surplus: c1Safe,
        carry_forward_deficit: c1Uncov,
        carry_forward_net: c1Raw,
        upcoming_recurring_income: 0,
        cc_unbilled_amount: ccUnbilled,
        next_cycle_bills: billsUp,
        total_commitments: c2Commit,
        projected_balance: c2Proj,
        post_income_daily_limit: round2(Math.max(0, c2Proj) / daysRem),
      },
      advisor: {
        daily_limit: c1Uncov <= 0 && c2Proj > 0 ? round2(Math.min(c1Safe, c2Proj) / daysRem) : 0,
        daily_label: c2Proj < 0 ? 'Essential-Only Spend Mode' : (c1Uncov > 0 ? 'Essential-Only Until Salary' : 'Income-Backed Daily Cap'),
        daily_text: c2Proj < 0
          ? `Cycle 2 projects -${fmtINR(Math.abs(c2Proj))} after Unbilled CC & Next Bills. Hold discretionary spend at ₹0/day until dues clear.`
          : `${fmtINR(round2(Math.max(0, Math.min(c1Safe, c2Proj)) / daysRem))}/day (${daysRem}d left), preserving +${fmtINR(c2Proj)} post-bill buffer.`,
        daily_tone: c2Proj < 0 ? 'rose' : (c1CashShort > 0 ? 'amber' : 'emerald'),
        pay_label: c1CashShort <= 0 ? 'Bank / Cash Routing — Clear Card First' : (c1Uncov <= 0 ? 'Cash + Confirmed Ask -> Clear Card' : 'Prioritize Billed Card Over Extras'),
        pay_text: ccBilled > 0
          ? `Route liquid cash toward Credit Card billed due (${fmtINR(ccBilled)}) first to avoid 36%–42% APR charges and late fees.`
          : 'Keep Savings & Reserves locked; fund fixed dues from Bank / Cash.',
        pay_tone: c1CashShort <= 0 ? 'emerald' : (c1Uncov <= 0 ? 'amber' : 'rose'),
        util_label: utilPct > 30 ? `Cut Utilization Under 30% (${utilPct.toFixed(1)}%)` : `Utilization Healthy (${utilPct.toFixed(1)}%)`,
        util_text: utilPct > 30
          ? `Pay ${fmtINR(utilPaydown)} to drop card utilization under 30% (${fmtINR(healthyCap)} cap); pause new card swipes.`
          : 'Card utilization is below the 30% guideline.',
        util_tone: utilPct > 60 ? 'rose' : (utilPct > 30 ? 'amber' : 'emerald'),
        collect_label: c1CashShort > 0 && confirmedRec > 0 ? 'Collect Confirmed First' : (deferredPay > 0 ? 'Receivable & Deferred Playbook' : 'Receivable Playbook'),
        collect_text: c1CashShort > 0 && confirmedRec > 0
          ? `Collect ${fmtINR(c1RecNeed)} from Confirmed (Green) contacts first. Never budget Potential (Red) ${fmtINR(potentialRec)} for bills.${defNote}`
          : (potentialRec > 0 ? `Keep Potential (Red) ${fmtINR(potentialRec)} off fixed bill budgets.${defNote}` : (deferredPay > 0 ? `No open receivables.${defNote}` : 'No pending friend receivables.')),
        collect_tone: c1CashShort > 0 ? 'rose' : ((potentialRec > 0 || deferredPay > 0) ? 'amber' : 'emerald'),
        unbilled_text: c2Proj >= 0 ? `Post-bill balance projects +${fmtINR(c2Proj)}.` : `Projected deficit of -${fmtINR(Math.abs(c2Proj))}.`,
        unbilled_tone: c2Proj >= 0 ? 'emerald' : 'rose',
      },
    };
    const insights = [
      cats.length ? { tone: 'cyan', title: 'Top Spend Category', text: `${cats[0].category} accounts for ${cats[0].share_pct.toFixed(1)}% (${fmtINR(cats[0].amount)}) of spending in ${spec.label}.` } : { tone: 'neutral', title: 'Top Spend Category', text: `No expenses logged yet in ${spec.label}.` },
      lastMoExp > 0 ? { tone: mtdExp > lastMoExp * 1.1 ? 'rose' : 'emerald', title: 'Month-over-Month Spend', text: `This month's spend (${fmtINR(mtdExp)}) vs last month (${fmtINR(lastMoExp)}): ${pctDelta(mtdExp, lastMoExp) >= 0 ? '+' : ''}${pctDelta(mtdExp, lastMoExp)}%.` } : { tone: 'cyan', title: 'Monthly Baseline', text: `Month-to-date expenses total ${fmtINR(mtdExp)}.` },
      { tone: projMoLiq >= 0 ? 'emerald' : 'rose', title: 'Projected Month-End', text: `At ${fmtINR(burnRate)}/day burn rate, full-month spend projects to ${fmtINR(projMoSpend)}.` },
      { tone: ccBilled > 0 || billsDue > 0 ? 'amber' : 'emerald', title: 'Upcoming Commitments', text: `CC Billed Due ${fmtINR(ccBilled)} + Recurring Bills ${fmtINR(recBills)}.` },
    ];

    return {
      as_of_date: refIso,
      timeframe: tf,
      timeframe_label: spec.label,
      prev_label: spec.prevLabel,
      spend_capacity: { available_liquid_cash: bankCash, current_month_label: curMonthLabel, cc_billed_due: ccBilled, cc_billed_due_this_month: ccBilledThisMo, cc_billed_due_next_month: ccBilledNextMo, cc_unbilled_amount: ccUnbilled, bills_due_now: billsDue, bills_upcoming: billsUp, bills_due_this_month: billsThisMo, bills_due_next_month: billsNextMo, recurring_bills_total: recBills, friend_payables: iOwe, upcoming_commitments: upcomingCommit, safe_to_spend: safeSpend, current_month_commitments: curMoCommit, current_month_safe_to_spend: curMoSafe, current_month_daily_allowance: curMoDailyAllow, current_month_committed_pct: curMoCommitPct, next_month_commitments: nextMoCommit, days_remaining_in_month: daysRem, daily_spend_allowance: dailyAllowance, committed_pct_of_cash: bankCash > 0 ? Math.round(Math.min(100, (upcomingCommit / bankCash) * 100) * 10) / 10 : (upcomingCommit > 0 ? 100 : 0), mtd_expenses: mtdExp, days_elapsed_in_month: rd, daily_burn_rate: burnRate, projected_month_end_spend: projMoSpend, projected_month_end_liquid: projMoLiq, expected_income_this_month: 0, projected_liquid_with_expected_income: projMoLiq, net_overall_with_expected_income: safeSpend, upcoming_incomes: [], waterfall },
      kpis: { true_net_worth: round2(kpis.true_net_worth || 0), bank_cash_total: bankCash, total_investment_value: invVal, total_investment_cost: invCost, total_investment_pnl: invPnl, total_investment_pnl_pct: invCost > 0 ? Math.round((invPnl / invCost) * 1000) / 10 : 0, credit_card_outstanding: ccOutstanding, total_credit_limit: totalLimit, credit_utilization_pct: totalLimit > 0 ? Math.round((ccOutstanding / totalLimit) * 1000) / 10 : 0, period_income: periodInc, period_expenses: periodExp, net_savings: round2(periodInc - periodExp), savings_rate_pct: periodInc > 0 ? Math.round(((periodInc - periodExp) / periodInc) * 1000) / 10 : null, prev_income: spec.prevLabel ? prevInc : null, prev_expenses: spec.prevLabel ? prevExp : null, income_delta_pct: spec.prevLabel ? pctDelta(periodInc, prevInc) : null, expense_delta_pct: spec.prevLabel ? pctDelta(periodExp, prevExp) : null },
      monthly_trend: trend,
      category_breakdown: cats,
      top_expenses: topEx.slice(0, 5),
      spending_rhythm: {
        by_weekday: wdLabels.map((l, i) => ({ label: l, amount: round2(wd[i]), dates: [...wdDates[i]].sort() })),
        by_this_week: wdLabels.map((l, i) => {
          const dtI = new Date(weekStartDt.getTime() + i * 86400000);
          const iso = dtI.toISOString().slice(0, 10);
          return { label: `${l} ${dtI.getUTCDate()}`, date: iso, amount: round2(tw[i]), is_future: iso > refIso, is_today: iso === refIso };
        }),
        week_label: `${fmtShortDate(weekStartIso)} – ${fmtShortDate(weekEndIso)}`,
        by_month_day: md.map((amt, i) => ({ day: i + 1, label: String(i + 1), amount: round2(amt) })),
      },
      portfolio: { wealth_allocation: [{ label: 'Bank & Cash', value: round2(Math.max(0, bankCash)) }, { label: 'Silver', value: byType[0].current_value }, { label: 'MF & Stocks', value: round2(byType[1].current_value + byType[2].current_value) }, { label: 'Friend Receivables', value: owedToMe }], by_asset_type: byType, holdings },
      friends_exposure: { owed_to_me: owedToMe, confirmed_receivables: confirmedRec, potential_receivables: potentialRec, i_owe: iOwe, current_cycle_payables: curCyclePay, deferred_payables: deferredPay, net_position: round2(owedToMe - iOwe), open_balances: openFr, open_count: openFr.length },
      reserves_snapshot: { total_reserved: round2(resvSum.total_reserved || 0), total_target: round2(resvSum.total_target || 0), overall_pct: Number(resvSum.overall_pct || 0), goal_count: Number(resvSum.goal_count || 0), excluded_note: 'Excluded from Net Worth, Income/Expense sums & Spend Capacity.' },
      insights,
    };
  }

  function _reconcileAnalyticsWithPeople(data, peopleList, opts = {}) {
    if (!data || !Array.isArray(peopleList)) return data;
    if (peopleList.length === 0 && !opts.force) return data;
    const sc = data.spend_capacity || {};
    const wf = sc.waterfall || {};
    const c1 = wf.cycle1 || {};
    const c2 = wf.cycle2 || {};
    const fe = data.friends_exposure || {};
    const k = data.kpis || {};

    const owedToMe = round2(peopleList.filter((p) => Number(p.balance || 0) >= 0.01).reduce((s, p) => s + Number(p.balance || 0), 0));
    const confirmedRec = round2(peopleList.filter((p) => Number(p.balance || 0) >= 0.01 && (p.receivable_status || 'potential') === 'confirmed').reduce((s, p) => s + Number(p.balance || 0), 0));
    const potentialRec = round2(Math.max(0, owedToMe - confirmedRec));
    const iOwe = round2(peopleList.filter((p) => Number(p.balance || 0) <= -0.01).reduce((s, p) => s + (-Number(p.balance || 0)), 0));
    const curCyclePay = round2(peopleList.filter((p) => Number(p.balance || 0) <= -0.01 && (p.payable_status || 'current_cycle') !== 'deferred').reduce((s, p) => s + (-Number(p.balance || 0)), 0));
    const deferredPay = round2(Math.max(0, iOwe - curCyclePay));

    const bankCash = round2(Number(c1.current_liquid_cash ?? sc.available_liquid_cash ?? 0));
    const ccBilled = round2(Number(c1.cc_billed_due ?? sc.cc_billed_due ?? 0));
    const billsDue = round2(Number(c1.current_due_bills ?? sc.bills_due_now ?? 0));

    if (
      !opts.force &&
      Math.abs(confirmedRec - Number(c1.confirmed_receivables ?? -1)) < 0.01 &&
      Math.abs(potentialRec - Number(c1.potential_receivables ?? -1)) < 0.01 &&
      Math.abs(curCyclePay - Number(c1.current_cycle_payables ?? -1)) < 0.01 &&
      Math.abs(deferredPay - Number(c1.deferred_payables ?? -1)) < 0.01
    ) {
      return data;
    }

    const daysRem = Math.max(1, Number(sc.days_remaining_in_month || 1));

    const c1Commit = round2(ccBilled + billsDue + curCyclePay);
    const c1RepayCap = round2(bankCash + confirmedRec);
    const c1CashBefore = round2(bankCash - c1Commit);
    const c1CashShort = round2(Math.max(0, c1Commit - bankCash));
    const c1Raw = round2(c1RepayCap - c1Commit);
    const c1Safe = round2(Math.max(0, c1Raw));
    const c1Uncov = round2(Math.max(0, -c1Raw));
    const c1RecNeed = round2(Math.min(confirmedRec, c1CashShort));
    const c1CovStatus = bankCash >= c1Commit ? 'covered_by_cash' : (c1RepayCap >= c1Commit ? 'collect_confirmed' : 'uncovered_deficit');
    const c1CovPct = c1Commit <= 0 ? 100 : (c1RepayCap <= 0 ? 0 : Math.round(Math.min(100, (c1RepayCap / c1Commit) * 100) * 10) / 10);
    const c1Daily = round2(c1Safe / daysRem);

    const c2Income = round2(Number(c2.upcoming_recurring_income ?? sc.expected_income_this_month ?? 0));
    const c2Commit = round2(Number(c2.total_commitments ?? (Number(sc.cc_unbilled_amount || 0) + Number(sc.bills_upcoming || 0))));
    const c2Proj = round2(c1Raw + c2Income - c2Commit);
    const c2PostDaily = round2(Math.max(0, c2Proj) / daysRem);

    const topGreen = peopleList
      .filter((p) => Number(p.balance || 0) >= 0.01 && (p.receivable_status || 'potential') === 'confirmed')
      .sort((a, b) => Number(b.balance) - Number(a.balance))
      .slice(0, 2);
    const topGreenNames = topGreen.map((r) => `${r.name} (₹${Math.round(Number(r.balance)).toLocaleString('en-IN')})`).join(', ');
    const topDef = peopleList
      .filter((p) => Number(p.balance || 0) <= -0.01 && (p.payable_status || 'current_cycle') === 'deferred')
      .sort((a, b) => Number(a.balance) - Number(b.balance))
      .slice(0, 2);
    const topDefNames = topDef.map((r) => `${r.name} (₹${Math.round(Math.abs(Number(r.balance))).toLocaleString('en-IN')})`).join(', ');
    const defNote = deferredPay > 0
      ? ` Deferred liabilities (Red): ${fmtINR(deferredPay)}${topDefNames ? ` (${topDefNames})` : ''} excluded from Cycle 1 — plan payoff after Cycle 2 salary.`
      : '';

    const prevAdv = wf.advisor || {};
    let collectLabel = 'Receivables & Payables Clear';
    let collectTone = 'emerald';
    let collectText = 'No open friend receivables or deferred liabilities pending.';
    if (c1CashShort > 0 && confirmedRec > 0) {
      collectLabel = 'Collect Confirmed First';
      collectTone = c1Uncov <= 0 ? 'amber' : 'rose';
      collectText = `Ask ${topGreenNames || 'Confirmed contacts'} first to collect ${fmtINR(c1RecNeed)} (Confirmed) against your ${fmtINR(c1CashShort)} cash gap.${potentialRec > 0 ? ` Never budget Potential (Red) ${fmtINR(potentialRec)} for fixed bills.` : ''}${defNote}`;
    } else if (c1CashShort > 0 && potentialRec > 0) {
      collectLabel = 'Do Not Rely on Potential Dues';
      collectTone = 'rose';
      collectText = `${fmtINR(c1CashShort)} cash gap with ₹0.00 Confirmed receivables. Do not budget ${fmtINR(potentialRec)} Potential (Red) receivables for fixed bills — only mark reliable repayments Green.${defNote}`;
    } else if (confirmedRec > 0 || potentialRec > 0) {
      const parts = [];
      if (confirmedRec > 0) parts.push(`Confirmed ask: ${topGreenNames} (${fmtINR(confirmedRec)} total)`);
      if (potentialRec > 0) parts.push(`keep ${fmtINR(potentialRec)} Potential (Red) off bill budgets`);
      collectLabel = 'Receivable & Deferred Playbook';
      collectTone = potentialRec === 0 && deferredPay === 0 ? 'cyan' : 'amber';
      collectText = `Cash covers Cycle 1 dues. ${parts.join('; ')}.${defNote}`;
    } else if (deferredPay > 0) {
      collectLabel = 'Deferred Liabilities Reminder';
      collectTone = 'amber';
      collectText = `No open receivables.${defNote}`;
    }

    let dailyLabel = prevAdv.daily_label || 'Income-Backed Daily Cap';
    let dailyTone = prevAdv.daily_tone || 'emerald';
    let dailyText = prevAdv.daily_text || '';
    if (c2Proj < 0) {
      dailyLabel = 'Essential-Only Spend Mode';
      dailyTone = 'rose';
      dailyText = `Cycle 2 projects -${fmtINR(Math.abs(c2Proj))} after Unbilled CC & Next Bills. Hold discretionary spend at ₹0/day until salary credits and billed dues clear.`;
    } else if (c1Uncov > 0) {
      dailyLabel = 'Essential-Only Until Salary';
      dailyTone = 'amber';
      dailyText = `Cycle 1 carries -${fmtINR(c1Uncov)} deficit now; post-salary surplus (${fmtINR(c2Proj)}) resets safe cap to ${fmtINR(c2PostDaily)}/day. Never tap Reserves.`;
    } else {
      const cap = round2(Math.max(0, Math.min(c1Safe, c2Proj)) / daysRem);
      dailyLabel = 'Income-Backed Daily Cap';
      dailyTone = c1CashShort > 0 ? 'amber' : 'emerald';
      dailyText = `${c1CashShort > 0 ? `Once ${fmtINR(c1CashShort)} Confirmed is collected, ` : ''}cap spend at ${fmtINR(cap)}/day (${daysRem}d left), preserving +${fmtINR(c2Proj)} after Unbilled CC & Next Bills.`;
    }

    let payLabel = prevAdv.pay_label || 'Liquidity Ready for All Dues';
    let payTone = prevAdv.pay_tone || 'emerald';
    let payText = prevAdv.pay_text || '';
    if (ccBilled > 0) {
      if (c1CashShort <= 0) {
        payLabel = 'Bank / Cash Routing — Clear Card First';
        payTone = 'emerald';
        payText = `Use ${fmtINR(ccBilled)} from Bank/Cash (${fmtINR(bankCash)} ready) to clear Credit Card billed due first — avoiding 36%–42% APR interest charges and late fees.`;
      } else if (c1Uncov <= 0) {
        payLabel = 'Cash + Confirmed Ask -> Clear Card';
        payTone = 'amber';
        payText = `Use ${fmtINR(bankCash)} from Bank/Cash + collect ${fmtINR(c1CashShort)} from ${topGreenNames} to clear Credit Card billed due (${fmtINR(ccBilled)}) first, avoiding 36%–42% APR charges.`;
      } else {
        payLabel = 'Prioritize Billed Card Over Extras';
        payTone = 'rose';
        payText = `Route ${fmtINR(bankCash)} Bank/Cash${confirmedRec > 0 ? ` + ${fmtINR(confirmedRec)} Confirmed (${topGreenNames})` : ''} toward Credit Card billed due (${fmtINR(ccBilled)}) first (avoids 36%–42% APR); ${fmtINR(c1Uncov)} uncovered deficit must come from next salary or expense cuts.`;
      }
    }

    return {
      ...data,
      spend_capacity: {
        ...sc,
        waterfall: {
          ...wf,
          cycle1: {
            ...c1,
            _synced_cash: bankCash,
            _synced_cc_billed: ccBilled,
            _synced_bills: billsDue,
            confirmed_receivables: confirmedRec,
            potential_receivables: potentialRec,
            collectible_receivables: owedToMe,
            repayment_capacity: c1RepayCap,
            current_cycle_payables: curCyclePay,
            deferred_payables: deferredPay,
            friend_payables: curCyclePay,
            total_friend_payables: iOwe,
            total_commitments: c1Commit,
            cash_before_receivables: c1CashBefore,
            raw_net: c1Raw,
            safe_to_spend: c1Safe,
            cash_shortfall: c1CashShort,
            shortfall: c1CashShort,
            receivables_needed_to_cover: c1RecNeed,
            uncovered_after_receivables: c1Uncov,
            coverage_status: c1CovStatus,
            covered_pct: c1CovPct,
            daily_safe_limit: c1Daily,
          },
          cycle2: {
            ...c2,
            carry_forward_surplus: c1Safe,
            carry_forward_deficit: c1Uncov,
            carry_forward_net: c1Raw,
            projected_balance: c2Proj,
            post_income_daily_limit: c2PostDaily,
          },
          advisor: {
            ...prevAdv,
            daily_limit: c1Uncov <= 0 && c2Proj > 0 ? round2(Math.min(c1Safe, c2Proj) / daysRem) : 0,
            daily_label: dailyLabel,
            daily_tone: dailyTone,
            daily_text: dailyText,
            pay_label: payLabel,
            pay_tone: payTone,
            pay_text: payText,
            collect_label: collectLabel,
            collect_tone: collectTone,
            collect_text: collectText,
          },
        },
      },
      friends_exposure: {
        ...fe,
        owed_to_me: owedToMe,
        confirmed_receivables: confirmedRec,
        potential_receivables: potentialRec,
        i_owe: iOwe,
        current_cycle_payables: curCyclePay,
        deferred_payables: deferredPay,
      },
      kpis: k,
    };
  }

  async function _hydrateThisWeekRhythm(data) {
    if (!data || typeof data !== 'object') return data;
    const sr = data.spending_rhythm || {};
    if (Array.isArray(sr.by_this_week) && sr.by_this_week.length === 7 && sr.week_label) {
      return data;
    }
    const refIso = String(data.as_of_date || todayISO()).slice(0, 10);
    const [ry, rm, rd] = refIso.split('-').map(Number);
    if (!ry || !rm || !rd) return data;
    const refDt = new Date(Date.UTC(ry, rm - 1, rd));
    const weekOffset = (refDt.getUTCDay() + 6) % 7;
    const weekStartDt = new Date(refDt.getTime() - weekOffset * 86400000);
    const weekEndDt = new Date(weekStartDt.getTime() + 6 * 86400000);
    const weekStartIso = weekStartDt.toISOString().slice(0, 10);
    const weekEndIso = weekEndDt.toISOString().slice(0, 10);
    const wdLabels = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const tw = [0, 0, 0, 0, 0, 0, 0];
    const txs = await api('/api/transactions?limit=2000').catch(() => []);
    (Array.isArray(txs) ? txs : []).forEach((t) => {
      if (t.action_type !== 'expense') return;
      const d = String(t.date || '').slice(0, 10);
      const val = Number(t.my_share ?? t.amount ?? 0);
      if (val <= 0 || d < weekStartIso || d > weekEndIso) return;
      const dtW = new Date(`${d}T00:00:00Z`);
      if (!Number.isNaN(dtW.getTime())) tw[(dtW.getUTCDay() + 6) % 7] += val;
    });
    return {
      ...data,
      spending_rhythm: {
        ...sr,
        by_this_week: wdLabels.map((l, i) => {
          const dtI = new Date(weekStartDt.getTime() + i * 86400000);
          const iso = dtI.toISOString().slice(0, 10);
          return { label: `${l} ${dtI.getUTCDate()}`, date: iso, amount: round2(tw[i]), is_future: iso > refIso, is_today: iso === refIso };
        }),
        week_label: `${fmtShortDate(weekStartIso)} – ${fmtShortDate(weekEndIso)}`,
      },
    };
  }

  async function loadAnalyticsScreen(timeframe = state.analyticsTimeframe, opts = {}) {
    const tf = timeframe || 'this_month';
    state.analyticsTimeframe = tf;
    $$('.an-tf-btn').forEach((btn) => {
      const active = btn.dataset.anTimeframe === tf;
      btn.className = active
        ? 'an-tf-btn px-3 py-1.5 rounded-full text-xs font-semibold glass-pill-active transition'
        : 'an-tf-btn px-3 py-1.5 rounded-full text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] border border-transparent transition';
    });
    Motion.ElasticTabs?.syncAll(false);
    if (!opts.force && state.analyticsCache[tf] && Array.isArray(state.analyticsCache[tf]?.spending_rhythm?.by_this_week)) {
      state.analyticsData = _reconcileAnalyticsWithPeople(state.analyticsCache[tf], state.people);
      renderAnalyticsScreen();
      return;
    }
    const scEl = $('#analytics-spend-capacity');
    if (scEl && !state.analyticsData) {
      scEl.innerHTML = '<div class="text-xs text-[var(--text-muted)] py-4 text-center">Loading Analytics &amp; Insights...</div>';
    }
    try {
      let data;
      try {
        data = await api(`/api/analytics?timeframe=${encodeURIComponent(tf)}`, { headers: { 'X-Sync-Fresh': '1' } });
      } catch (apiErr) {
        if (apiErr && apiErr.message === 'Authentication required') throw apiErr;
        data = await _buildClientAnalyticsFallback(tf);
      }
      data = await _hydrateThisWeekRhythm(data);
      data = _reconcileAnalyticsWithPeople(data, state.people);
      state.analyticsCache[tf] = data;
      state.analyticsData = data;
      renderAnalyticsScreen();
    } catch (err) {
      if (err && err.message === 'Authentication required') return;
      if (scEl) {
        scEl.innerHTML = `<div class="flex flex-wrap items-center justify-between gap-2 text-xs text-rose-400 py-2">
          <span>Unable to load analytics: ${esc(err?.message || 'Unknown error')}</span>
          <button type="button" data-an-timeframe="${esc(tf)}" class="px-3 py-1.5 rounded-xl glass-btn-ghost text-xs font-semibold">Retry</button>
        </div>`;
      }
      showToast(err?.message || 'Failed to load analytics', 'error');
    }
  }

  function renderAnalyticsCharts() {
    if (typeof Chart === 'undefined' || !state.analyticsData) return;
    const d = state.analyticsData;
    const th = _anChartTheme();
    const tickFont = { size: 11, family: 'Inter, system-ui, sans-serif' };
    const inrFmt = (v) => '₹' + Number(v || 0).toLocaleString('en-IN');

    // 1. Income vs Expense Trend + Net Cash Flow Line
    const trend = d.monthly_trend || [];
    const trendCanvas = $('#chart-an-trend');
    const trendEmpty = $('#chart-an-trend-empty');
    _anDestroyChart('anTrend');
    const hasTrendData = trend.some((m) => m.income > 0 || m.scheduled_income > 0 || m.expense > 0);
    if (!hasTrendData) {
      trendCanvas.classList.add('hidden');
      trendEmpty.classList.remove('hidden');
    } else {
      trendCanvas.classList.remove('hidden');
      trendEmpty.classList.add('hidden');
      const trendDatasets = [
        {
          label: 'Income (₹)',
          data: trend.map((m) => m.income),
          backgroundColor: th.isDark ? 'rgba(16, 185, 129, 0.72)' : 'rgba(5, 150, 105, 0.76)',
          borderColor: th.isDark ? '#10B981' : '#059669',
          borderWidth: 1,
          borderRadius: 6,
          order: 2,
        },
        ...(trend.some((m) => Number(m.scheduled_income || 0) > 0)
          ? [
              {
                label: 'Scheduled Income (₹)',
                data: trend.map((m) => Number(m.scheduled_income || 0)),
                backgroundColor: th.isDark ? 'rgba(152, 169, 196, 0.36)' : 'rgba(83, 102, 132, 0.40)',
                borderColor: th.isDark ? '#98A9C4' : '#536684',
                borderWidth: 1,
                borderRadius: 6,
                order: 2,
              },
            ]
          : []),
        {
          label: 'Expenses (₹)',
          data: trend.map((m) => m.expense),
          backgroundColor: th.isDark ? 'rgba(244, 63, 94, 0.72)' : 'rgba(225, 29, 72, 0.76)',
          borderColor: th.isDark ? '#F43F5E' : '#E11D48',
          borderWidth: 1,
          borderRadius: 6,
          order: 2,
        },
        {
          type: 'line',
          label: 'Net Cash Flow (₹)',
          data: trend.map((m) => m.net_cash_flow),
          borderColor: th.isDark ? '#DCE3EF' : '#111522',
          backgroundColor: th.isDark ? 'rgba(220, 227, 239, 0.16)' : 'rgba(17, 21, 34, 0.12)',
          borderWidth: 2.2,
          pointRadius: 3.5,
          pointBackgroundColor: th.isDark ? '#DCE3EF' : '#111522',
          tension: 0.3,
          order: 1,
        },
      ];
      state.charts.anTrend = new Chart(trendCanvas, {
        type: 'bar',
        data: {
          labels: trend.map((m) => m.label),
          datasets: trendDatasets,
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          interaction: { mode: 'index', intersect: false },
          plugins: {
            tooltip: {
              ...th.tooltip,
              callbacks: {
                label: (ctx) => `${ctx.dataset.label}: ${inrFmt(ctx.parsed.y)}`,
              },
            },
            legend: { position: 'bottom', labels: { color: th.textColor, boxWidth: 11, padding: 12, font: tickFont } },
          },
          scales: {
            x: { ticks: { color: th.textColor, font: tickFont }, grid: { display: false }, border: { display: false } },
            y: {
              ticks: { color: th.textColor, font: tickFont, callback: (v) => inrFmt(v) },
              grid: { color: th.gridColor },
              border: { display: false, dash: [4, 4] },
            },
          },
        },
      });
    }

    // 2. Daily Spending Rhythm (This Week vs Weekday vs Day of Month)
    const rhythmMode = state.analyticsRhythm || 'weekday';
    const rhythmArr = rhythmMode === 'monthday'
      ? (d.spending_rhythm?.by_month_day || [])
      : (rhythmMode === 'this_week'
        ? (d.spending_rhythm?.by_this_week || [])
        : (d.spending_rhythm?.by_weekday || []));
    const rhythmSub = $('#an-rhythm-subtitle');
    if (rhythmSub) {
      if (rhythmMode === 'this_week') {
        const wLbl = d.spending_rhythm?.week_label || 'Current Week';
        rhythmSub.textContent = `Current week (${wLbl}) — upcoming days ₹0`;
      } else if (rhythmMode === 'monthday') {
        rhythmSub.textContent = `Day of month (1–31) • ${d.timeframe_label || 'Selected timeframe'}`;
      } else {
        rhythmSub.textContent = `Grouped by weekday • ${d.timeframe_label || 'Selected timeframe'}`;
      }
    }
    const rhythmCanvas = $('#chart-an-rhythm');
    const rhythmEmpty = $('#chart-an-rhythm-empty');
    _anDestroyChart('anRhythm');
    if (!rhythmArr.some((x) => x.amount > 0)) {
      rhythmCanvas.classList.add('hidden');
      if (rhythmEmpty) {
        rhythmEmpty.textContent = rhythmMode === 'this_week'
          ? `No expenses logged in current week (${d.spending_rhythm?.week_label || 'Mon–Sun'}).`
          : 'No expenses logged in this timeframe.';
        rhythmEmpty.classList.remove('hidden');
      }
    } else {
      rhythmCanvas.classList.remove('hidden');
      rhythmEmpty.classList.add('hidden');
      const maxR = Math.max(...rhythmArr.map((x) => x.amount), 0);
      state.charts.anRhythm = new Chart(rhythmCanvas, {
        type: 'bar',
        data: {
          labels: rhythmArr.map((x) => x.label),
          datasets: [
            {
              label: 'Spend (₹)',
              data: rhythmArr.map((x) => x.amount),
              backgroundColor: rhythmArr.map((x) =>
                x.amount > 0 && x.amount === maxR
                  ? (th.isDark ? 'rgba(244, 63, 94, 0.80)' : 'rgba(225, 29, 72, 0.82)')
                  : (th.isDark ? 'rgba(152, 169, 196, 0.65)' : 'rgba(48, 61, 89, 0.74)')
              ),
              borderColor: rhythmArr.map((x) =>
                x.amount > 0 && x.amount === maxR
                  ? (th.isDark ? '#F43F5E' : '#E11D48')
                  : (th.isDark ? '#DCE3EF' : '#303D59')
              ),
              borderWidth: 1,
              borderRadius: 6,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
            tooltip: {
              ...th.tooltip,
              callbacks: {
                title: (items) => {
                  const row = rhythmArr[items[0].dataIndex] || {};
                  if (rhythmMode === 'monthday') return `Day ${items[0].label} of Month`;
                  if (rhythmMode === 'this_week') {
                    return `${items[0].label}${row.is_today ? ' (Today)' : row.is_future ? ' (Upcoming)' : ''}`;
                  }
                  return `${items[0].label} (${d.timeframe_label || 'Selected Period'})`;
                },
                label: (ctx) => `Spent: ${inrFmt(ctx.parsed.y)}`,
                afterLabel: (ctx) => {
                  const row = rhythmArr[ctx.dataIndex] || {};
                  if (rhythmMode === 'weekday' && Array.isArray(row.dates) && row.dates.length > 0) {
                    const shown = row.dates.slice(-4).map((iso) => fmtShortDate(iso)).join(', ');
                    const more = row.dates.length > 4 ? ` (+${row.dates.length - 4} more)` : '';
                    return `Dates: ${shown}${more}`;
                  }
                  if (rhythmMode === 'this_week' && row.is_future) return 'Future day in current week';
                  return '';
                },
              },
            },
          },
          scales: {
            x: {
              ticks: { color: th.textColor, font: { size: rhythmMode === 'monthday' ? 9 : 11 } },
              grid: { display: false },
              border: { display: false },
            },
            y: {
              ticks: { color: th.textColor, font: tickFont, callback: (v) => inrFmt(v) },
              grid: { color: th.gridColor },
              border: { display: false, dash: [4, 4] },
            },
          },
        },
      });
    }

    // 3. Category Expense Donut
    const cats = (d.category_breakdown || []).filter((c) => c.amount > 0);
    const catCanvas = $('#chart-an-cat-donut');
    const catEmpty = $('#chart-an-cat-empty');
    _anDestroyChart('anCatDonut');
    if (!cats.length) {
      catCanvas.classList.add('hidden');
      catEmpty.classList.remove('hidden');
    } else {
      catCanvas.classList.remove('hidden');
      catEmpty.classList.add('hidden');
      const palette = [
        th.isDark ? '#DCE3EF' : '#1E263B',
        th.isDark ? '#10B981' : '#059669',
        th.isDark ? '#F43F5E' : '#E11D48',
        '#98A9C4',
        '#536684',
        th.isDark ? '#F59E0B' : '#D97706',
        '#303D59',
        th.isDark ? '#34D399' : '#10B981',
      ];
      state.charts.anCatDonut = new Chart(catCanvas, {
        type: 'doughnut',
        data: {
          labels: cats.map((c) => c.category),
          datasets: [
            {
              data: cats.map((c) => c.amount),
              backgroundColor: cats.map((_, idx) => palette[idx % palette.length]),
              borderColor: th.isDark ? 'rgba(17, 21, 34, 0.72)' : 'rgba(255, 255, 255, 0.88)',
              borderWidth: 2,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          cutout: '64%',
          plugins: {
            tooltip: {
              ...th.tooltip,
              callbacks: {
                label: (ctx) => {
                  const row = cats[ctx.dataIndex];
                  return `${row.category}: ${inrFmt(row.amount)} (${row.share_pct}%)`;
                },
              },
            },
            legend: { position: 'bottom', labels: { color: th.textColor, boxWidth: 10, padding: 10, font: { size: 10 } } },
          },
        },
      });
    }

    // 4. Wealth & Asset Allocation Donut
    const wealth = (d.portfolio?.wealth_allocation || []).filter((w) => w.value > 0);
    const wCanvas = $('#chart-an-wealth');
    const wEmpty = $('#chart-an-wealth-empty');
    _anDestroyChart('anWealth');
    if (!wealth.length) {
      wCanvas.classList.add('hidden');
      wEmpty.classList.remove('hidden');
    } else {
      wCanvas.classList.remove('hidden');
      wEmpty.classList.add('hidden');
      const wColors = {
        'Bank & Cash': th.isDark ? '#DCE3EF' : '#1E263B',
        Silver: '#98A9C4',
        'MF & Stocks': th.isDark ? '#10B981' : '#059669',
        'Friend Receivables': '#536684',
      };
      state.charts.anWealth = new Chart(wCanvas, {
        type: 'doughnut',
        data: {
          labels: wealth.map((w) => w.label),
          datasets: [
            {
              data: wealth.map((w) => w.value),
              backgroundColor: wealth.map((w, idx) => wColors[w.label] || [th.isDark ? '#DCE3EF' : '#1E263B', '#98A9C4', th.isDark ? '#10B981' : '#059669', th.isDark ? '#F43F5E' : '#E11D48'][idx % 4]),
              borderColor: th.isDark ? 'rgba(17, 21, 34, 0.72)' : 'rgba(255, 255, 255, 0.88)',
              borderWidth: 2,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          cutout: '64%',
          plugins: {
            tooltip: {
              ...th.tooltip,
              callbacks: { label: (ctx) => `${ctx.label}: ${inrFmt(ctx.parsed)}` },
            },
            legend: { position: 'bottom', labels: { color: th.textColor, boxWidth: 11, padding: 12, font: tickFont } },
          },
        },
      });
    }
  }

  function renderAnalyticsScreen() {
    const d = state.analyticsData;
    if (!d) return;

    $('#an-timeframe-badge').textContent = d.timeframe_label || 'This Month';

    // Module A: Two-Cycle Cash Flow Waterfall & Smart Spend Advisor
    const sc = d.spend_capacity || {};
    const wf = sc.waterfall || {};
    const rawC1 = wf.cycle1 || {};
    const fbCash = Number(sc.available_liquid_cash || 0);
    const fbConfirmed = Number(rawC1.confirmed_receivables ?? d.friends_exposure?.confirmed_receivables ?? 0);
    const fbPotential = Number(rawC1.potential_receivables ?? d.friends_exposure?.potential_receivables ?? Math.max(0, Number(d.friends_exposure?.owed_to_me || 0) - fbConfirmed));
    const fbCurCyclePay = Number(rawC1.current_cycle_payables ?? d.friends_exposure?.current_cycle_payables ?? sc.friend_payables ?? 0);
    const fbDeferredPay = Number(rawC1.deferred_payables ?? d.friends_exposure?.deferred_payables ?? Math.max(0, Number(d.friends_exposure?.i_owe || 0) - fbCurCyclePay));
    const fbCommit = Number(sc.cc_billed_due || 0) + Number(sc.bills_due_now || 0) + fbCurCyclePay;
    const fbRepayCap = round2(fbCash + fbConfirmed);
    const fbCashShort = round2(Math.max(0, fbCommit - fbCash));
    const fbNetPos = round2(fbRepayCap - fbCommit);
    const fbUncov = round2(Math.max(0, -fbNetPos));
    const c1 = {
      current_liquid_cash: Number(rawC1.current_liquid_cash ?? fbCash),
      confirmed_receivables: fbConfirmed,
      potential_receivables: fbPotential,
      collectible_receivables: Number(rawC1.collectible_receivables ?? d.friends_exposure?.owed_to_me ?? 0),
      repayment_capacity: Number(rawC1.repayment_capacity ?? fbRepayCap),
      cc_billed_due: Number(rawC1.cc_billed_due ?? sc.cc_billed_due ?? 0),
      current_due_bills: Number(rawC1.current_due_bills ?? sc.bills_due_now ?? 0),
      current_cycle_payables: fbCurCyclePay,
      deferred_payables: fbDeferredPay,
      friend_payables: fbCurCyclePay,
      total_commitments: Number(rawC1.total_commitments ?? fbCommit),
      cash_before_receivables: Number(rawC1.cash_before_receivables ?? round2(fbCash - fbCommit)),
      raw_net: Number(rawC1.raw_net ?? fbNetPos),
      safe_to_spend: Number(rawC1.safe_to_spend ?? Math.max(0, fbNetPos)),
      cash_shortfall: Number(rawC1.cash_shortfall ?? rawC1.shortfall ?? fbCashShort),
      shortfall: Number(rawC1.cash_shortfall ?? rawC1.shortfall ?? fbCashShort),
      receivables_needed_to_cover: Number(rawC1.receivables_needed_to_cover ?? round2(Math.min(fbConfirmed, fbCashShort))),
      uncovered_after_receivables: Number(rawC1.uncovered_after_receivables ?? fbUncov),
      coverage_status: rawC1.coverage_status || (fbCash >= fbCommit ? 'covered_by_cash' : (fbRepayCap >= fbCommit ? 'collect_confirmed' : 'uncovered_deficit')),
      covered_pct: Number(
        rawC1.covered_pct !== undefined
          ? rawC1.covered_pct
          : (fbCommit <= 0 ? 100 : (fbRepayCap <= 0 ? 0 : Math.min(100, Math.round((fbRepayCap / fbCommit) * 1000) / 10)))
      ),
      daily_safe_limit: Number(rawC1.daily_safe_limit ?? sc.daily_spend_allowance ?? 0),
    };
    const rawC2 = wf.cycle2 || {};
    const fbC2Commit = Number(sc.cc_unbilled_amount || 0) + Number(sc.bills_upcoming || 0);
    const c2 = {
      carry_forward_surplus: Number(rawC2.carry_forward_surplus ?? c1.safe_to_spend),
      carry_forward_deficit: Number(rawC2.carry_forward_deficit ?? c1.uncovered_after_receivables),
      carry_forward_net: Number(rawC2.carry_forward_net ?? c1.raw_net),
      upcoming_recurring_income: Number(rawC2.upcoming_recurring_income ?? sc.expected_income_this_month ?? 0),
      cc_unbilled_amount: Number(rawC2.cc_unbilled_amount ?? sc.cc_unbilled_amount ?? 0),
      next_cycle_bills: Number(rawC2.next_cycle_bills ?? sc.bills_upcoming ?? 0),
      total_commitments: Number(rawC2.total_commitments ?? fbC2Commit),
      projected_balance: Number(rawC2.projected_balance ?? round2(c1.raw_net + Number(sc.expected_income_this_month || 0) - fbC2Commit)),
    };
    const adv = wf.advisor || {};
    const c1Status = c1.coverage_status;
    const c1CashShort = Number(c1.cash_shortfall || 0);
    const c1Uncov = Number(c1.uncovered_after_receivables || 0);
    const c1HasCashShortfall = c1CashShort > 0.005;
    const c1IsUncovered = c1Status === 'uncovered_deficit' && c1Uncov > 0.005;
    const c1CovPct = Math.max(0, Math.min(100, Number(c1.covered_pct ?? 0)));
    const c2Pos = Number(c2.projected_balance || 0) >= 0;
    const c2Pool = Number(c2.carry_forward_net || 0) + Number(c2.upcoming_recurring_income || 0);
    const c2CovPct = Number(c2.total_commitments || 0) > 0
      ? Math.max(0, Math.min(100, c2Pool > 0 ? Math.round((c2Pool / Number(c2.total_commitments)) * 1000) / 10 : 0))
      : 100;

    const c1BadgeHtml = c1Status === 'covered_by_cash'
      ? `<span class="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[var(--pos-soft)] text-[var(--pos-text)] border border-[var(--pos-border)]">Covered by Cash</span>`
      : c1Status === 'collect_confirmed'
        ? `<span class="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent-border)] tabular-nums">Collect ${fmtINR(c1CashShort)} (Confirmed)</span>`
        : `<span class="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[var(--neg-soft)] text-[var(--neg-text)] border border-[var(--neg-border)] tabular-nums">Uncovered Deficit &middot; ${c1CovPct.toFixed(0)}%</span>`;

    const c1HeroLabel = c1Status === 'covered_by_cash'
      ? 'Current Safe-to-Spend (Cash + Confirmed)'
      : c1Status === 'collect_confirmed'
        ? 'Cycle 1 Net Position (With Confirmed)'
        : 'Uncovered Deficit (After Confirmed)';
    const c1HeroVal = c1IsUncovered ? -c1Uncov : c1.safe_to_spend;
    const c1HeroCls = c1IsUncovered
      ? 'text-[var(--neg-text)]'
      : c1Status === 'collect_confirmed'
        ? 'text-[var(--accent)]'
        : 'text-[var(--pos-text)]';
    const c1BarCls = c1IsUncovered ? 'bg-[var(--neg)]' : (c1Status === 'collect_confirmed' ? 'bg-[var(--accent)]' : 'bg-[var(--pos)]');

    const c1CalloutHtml = c1Status === 'collect_confirmed' && c1HasCashShortfall
      ? `<div class="text-[11px] font-medium text-[var(--accent)] bg-[var(--accent-soft)] border border-[var(--accent-border)] rounded-md px-3 py-2">
           Shortfall of ${moneySpan(c1CashShort)} in bank cash — collect ${moneySpan(c1CashShort)} from Confirmed (Green) friends/family to clear billed dues without touching reserves.
         </div>`
      : c1IsUncovered
        ? `<div class="text-[11px] font-medium text-[var(--neg-text)] bg-[var(--neg-soft)] border border-[var(--neg-border)] rounded-md px-3 py-2">
             Uncovered deficit of ${moneySpan(c1Uncov)} after Liquid Cash${c1.confirmed_receivables > 0 ? ` + ${moneySpan(c1.confirmed_receivables)} Confirmed (Green)` : ''} — cover ${moneySpan(c1Uncov)} from next salary or expense cuts (never Reserves).
           </div>`
        : '';

    const advBadgeCls = {
      emerald: 'text-[var(--pos-text)]',
      cyan: 'text-[var(--accent)]',
      amber: 'text-[var(--warn-text)]',
      rose: 'text-[var(--neg-text)]',
    };

    $('#analytics-spend-capacity').innerHTML = `
      <div class="space-y-5">
        <!-- Waterfall Card Header -->
        <div class="flex flex-wrap items-center justify-between gap-3 pb-3.5 border-b border-[var(--border-hairline-color)]">
          <div class="flex flex-wrap items-center gap-2.5">
            <h4 class="text-base font-semibold tracking-tight">Two-Cycle Cash Flow Waterfall</h4>
            <span class="text-[11px] px-2.5 py-0.5 rounded-full glass-subcard text-[var(--text-muted)] tabular-nums">As of ${esc(d.as_of_date)} (IST)</span>
          </div>
          <div class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[var(--warn-soft)] border border-[var(--warn-border)] text-[11px] font-semibold text-[var(--warn-text)]">
            <svg class="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"/></svg>
            <span>Reserves Locked &amp; Excluded</span>
          </div>
        </div>

        <!-- Two Side-by-Side Waterfall Columns -->
        <div class="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <!-- Column 1: Cycle 1 — Current Obligations -->
          <div class="glass-subcard p-2.5 sm:p-3 rounded-2xl flex flex-col justify-between space-y-4">
            <div class="space-y-3">
              <div class="flex items-start justify-between gap-3">
                <div>
                  <div class="text-xs font-semibold text-[var(--text-muted)]">Due Now — Cycle 1</div>
                  <div class="text-[11px] text-[var(--text-muted)] mt-0.5">Liquid Cash + Confirmed (Green) before next salary</div>
                </div>
                ${c1BadgeHtml}
              </div>

              <div class="flex items-baseline justify-between gap-3">
                <div>
                  <div class="text-[11px] font-medium text-[var(--text-muted)]">${c1HeroLabel}</div>
                  <div class="text-2xl sm:text-3xl font-bold tabular-nums mt-0.5">
                    ${moneySpan(c1HeroVal, c1HeroCls, true)}
                  </div>
                </div>
                <div class="text-right text-xs tabular-nums">
                  <div class="text-[var(--text-muted)] text-[11px]">Burn Rate</div>
                  <div class="font-semibold mt-0.5">${moneySpan(sc.daily_burn_rate)}/day</div>
                </div>
              </div>

              <div class="cp-seg-bar" aria-label="Cycle 1 coverage gauge">
                <div class="cp-seg-pin" style="left:${Math.min(98, Math.max(2, c1CovPct))}%"></div>
                <div class="cp-seg-pill cp-seg-rose"></div>
                <div class="cp-seg-pill cp-seg-amber"></div>
                <div class="cp-seg-pill cp-seg-emerald"></div>
              </div>
              <div class="flex items-center justify-between text-[10px] text-[var(--text-muted)] tabular-nums -mt-1">
                <span>Shortfall (0%)</span>
                <span>Partial (50%)</span>
                <span>Covered (100%)</span>
              </div>

              <div class="space-y-2 pt-1 text-xs tabular-nums">
                <div class="flex items-center justify-between py-1 border-b border-[var(--border-hairline-color)]">
                  <span class="text-[var(--text-secondary)]">Current Liquid Cash (Banks + Cash)</span>
                  <span class="font-semibold text-[var(--accent)]">${moneySpan(c1.current_liquid_cash)}</span>
                </div>
                <div class="flex items-center justify-between">
                  <span class="text-[var(--pos-text)]">Confirmed Receivables <span class="text-[10px] opacity-80">(Green &middot; Available on Ask)</span></span>
                  <span class="font-semibold text-[var(--pos-text)]">+${moneySpan(c1.confirmed_receivables)}</span>
                </div>
                <div class="flex items-center justify-between">
                  <span class="text-[var(--text-muted)]">Credit Card Billed Due</span>
                  <span class="font-medium ${c1.cc_billed_due > 0 ? 'text-[var(--neg-text)]' : ''}">${c1.cc_billed_due > 0 ? `-${moneySpan(c1.cc_billed_due)}` : moneySpan(0)}</span>
                </div>
                <div class="flex items-center justify-between">
                  <span class="text-[var(--text-muted)]">Current Due Recurring Bills</span>
                  <span class="font-medium ${c1.current_due_bills > 0 ? 'text-[var(--warn-text)]' : ''}">${c1.current_due_bills > 0 ? `-${moneySpan(c1.current_due_bills)}` : moneySpan(0)}</span>
                </div>
                <div class="flex items-center justify-between">
                  <span class="text-[var(--text-muted)]">Current-Cycle Payables <span class="text-[10px] text-[var(--pos-text)]">(Green &middot; This Cycle)</span></span>
                  <span class="font-medium ${c1.current_cycle_payables > 0 ? 'text-[var(--neg-text)]' : ''}">${c1.current_cycle_payables > 0 ? `-${moneySpan(c1.current_cycle_payables)}` : moneySpan(0)}</span>
                </div>
              </div>
            </div>

            <div class="pt-3 border-t border-[var(--border-hairline-color)] space-y-2 text-xs tabular-nums">
              <div class="flex items-center justify-between">
                <span class="text-[var(--text-muted)]">Potential Receivables <span class="text-[10px] text-[var(--neg-text)]">(Red &middot; Not counted in Cycle 1 coverage)</span></span>
                <span class="font-medium text-[var(--neg-text)]">${moneySpan(c1.potential_receivables)}</span>
              </div>
              <div class="flex items-center justify-between">
                <span class="text-[var(--text-muted)]">Deferred Liabilities <span class="text-[10px] text-[var(--neg-text)]">(Red &middot; Payable later, excluded from Cycle 1 dues)</span></span>
                <span class="font-medium text-[var(--neg-text)]">${moneySpan(c1.deferred_payables)}</span>
              </div>
              ${c1CalloutHtml}
            </div>
          </div>

          <!-- Column 2: Cycle 2 — Backed by Next Recurring Income -->
          <div class="glass-subcard p-2.5 sm:p-3 rounded-2xl flex flex-col justify-between space-y-4">
            <div class="space-y-3">
              <div class="flex items-start justify-between gap-3">
                <div>
                  <div class="text-xs font-semibold text-[var(--text-muted)]">Backed by Next Income — Cycle 2</div>
                  <div class="text-[11px] text-[var(--text-muted)] mt-0.5">Unbilled card &amp; next-cycle bills settled after current dues</div>
                </div>
                <span class="px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${c2Pos ? 'bg-[var(--pos-soft)] text-[var(--pos-text)] border border-[var(--pos-border)]' : 'bg-[var(--neg-soft)] text-[var(--neg-text)] border border-[var(--neg-border)]'}">
                  ${c2Pos ? 'Income Covered' : 'Tight Next Cycle'}
                </span>
              </div>

              <div class="flex items-baseline justify-between gap-3">
                <div>
                  <div class="text-[11px] font-medium text-[var(--text-muted)]">Projected Post-Bill Balance</div>
                  <div class="text-2xl sm:text-3xl font-bold tabular-nums mt-0.5">
                    ${moneySpan(c2.projected_balance, c2Pos ? 'text-[var(--pos-text)]' : 'text-[var(--neg-text)]', true)}
                  </div>
                </div>
                <div class="text-right text-xs tabular-nums">
                  <div class="text-[var(--text-muted)] text-[11px]">Proj. Mo Spend</div>
                  <div class="font-semibold mt-0.5">${moneySpan(sc.projected_month_end_spend)}</div>
                </div>
              </div>

              <div class="w-full h-2 rounded-full bg-[var(--bg-well)] overflow-hidden">
                <div class="h-full rounded-full ${c2Pos ? 'bg-[var(--accent)]' : 'bg-[var(--neg)]'} transition-all duration-300" style="width:${c2CovPct}%"></div>
              </div>

              <div class="space-y-2 pt-1 text-xs tabular-nums">
                <div class="flex items-center justify-between py-1 border-b border-[var(--border-hairline-color)]">
                  <span class="text-[var(--text-secondary)]">${Number(c2.carry_forward_deficit || 0) > 0 ? 'Carried Deficit from Cycle 1' : 'Carry-Forward from Cycle 1'}</span>
                  <span class="font-semibold ${Number(c2.carry_forward_net || 0) < 0 ? 'text-[var(--neg-text)]' : 'text-[var(--pos-text)]'}">${moneySpan(c2.carry_forward_net, '', true)}</span>
                </div>
                <div class="flex items-center justify-between">
                  <span class="text-[var(--text-muted)]">Upcoming Recurring Income</span>
                  <span class="font-semibold text-[var(--pos-text)]">+${moneySpan(c2.upcoming_recurring_income)}</span>
                </div>
                <div class="flex items-center justify-between">
                  <span class="text-[var(--text-muted)]">CC Unbilled Amount (Next Cycle)</span>
                  <span class="font-medium ${c2.cc_unbilled_amount > 0 ? 'text-[var(--warn-text)]' : ''}">${c2.cc_unbilled_amount > 0 ? `-${moneySpan(c2.cc_unbilled_amount)}` : moneySpan(0)}</span>
                </div>
                <div class="flex items-center justify-between">
                  <span class="text-[var(--text-muted)]">Next-Cycle Recurring Bills</span>
                  <span class="font-medium ${c2.next_cycle_bills > 0 ? 'text-[var(--warn-text)]' : ''}">${c2.next_cycle_bills > 0 ? `-${moneySpan(c2.next_cycle_bills)}` : moneySpan(0)}</span>
                </div>
              </div>
            </div>

            <div class="pt-3 border-t border-[var(--border-hairline-color)] flex items-center justify-between text-xs tabular-nums">
              <span class="text-[var(--text-muted)]">Total Cycle 2 Commitments</span>
              <span class="font-semibold">${moneySpan(c2.total_commitments)}</span>
            </div>
          </div>
        </div>

        <!-- Bottom Footer Bar: Smart Spend Advisor -->
        <div class="pt-4 border-t border-[var(--border-hairline-color)] space-y-2.5">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span class="text-xs font-semibold text-[var(--text-primary)]">Smart Spend Advisor</span>
            <span class="text-[11px] text-[var(--text-muted)]">Zero-based cash flow &middot; &lt;30% utilization &middot; Potential (Red) &amp; Reserves excluded</span>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
            <div class="glass-subcard p-3 rounded-2xl space-y-1.5">
              <div class="flex items-center gap-1.5 text-[11px] font-semibold ${advBadgeCls[adv.pay_tone] || 'text-[var(--accent)]'}">
                <svg class="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z"/></svg>
                <span>${esc(adv.pay_label || 'Liquidity & Bill Routing')}</span>
              </div>
              <p class="text-[11px] text-[var(--text-secondary)] leading-relaxed">${esc(adv.pay_text || '')}</p>
            </div>
            <div class="glass-subcard p-3 rounded-2xl space-y-1.5">
              <div class="flex items-center gap-1.5 text-[11px] font-semibold ${advBadgeCls[adv.util_tone] || 'text-[var(--warn-text)]'}">
                <svg class="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z"/></svg>
                <span>${esc(adv.util_label || 'Credit Utilization (<30%)')}</span>
              </div>
              <p class="text-[11px] text-[var(--text-secondary)] leading-relaxed">${esc(adv.util_text || '')}</p>
            </div>
            <div class="glass-subcard p-3 rounded-2xl space-y-1.5">
              <div class="flex items-center gap-1.5 text-[11px] font-semibold ${advBadgeCls[adv.collect_tone] || 'text-[var(--accent)]'}">
                <svg class="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z"/></svg>
                <span>${esc(adv.collect_label || 'Receivable Playbook')}</span>
              </div>
              <p class="text-[11px] text-[var(--text-secondary)] leading-relaxed">${esc(adv.collect_text || '')}</p>
            </div>
            <div class="glass-subcard p-3 rounded-2xl space-y-1.5">
              <div class="flex items-center gap-1.5 text-[11px] font-semibold ${advBadgeCls[adv.daily_tone] || 'text-[var(--accent)]'}">
                <svg class="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
                <span>${esc(adv.daily_label || 'Income-Backed Daily Cap')}</span>
              </div>
              <p class="text-[11px] text-[var(--text-secondary)] leading-relaxed">${esc(adv.daily_text || '')}</p>
            </div>
          </div>
        </div>
      </div>
    `;

    // Module B: Core Financial KPI Strip (4 Equal-Height Cards)
    const k = d.kpis || {};
    const savRate = k.savings_rate_pct;
    const savCls = savRate === null ? 'text-[var(--text-muted)]' : savRate >= 20 ? 'text-[var(--pos-text)]' : savRate >= 0 ? 'text-[var(--accent)]' : 'text-[var(--neg-text)]';
    const util = Number(k.credit_utilization_pct || 0);
    const utilCls = util < 30 ? 'text-[var(--pos-text)]' : util <= 70 ? 'text-[var(--warn-text)]' : 'text-[var(--neg-text)]';
    const utilBarCls = util < 30 ? 'bg-[var(--pos)]' : util <= 70 ? 'bg-[var(--warn)]' : 'bg-[var(--neg)]';
    const utilBand = k.total_credit_limit > 0 ? (util < 30 ? 'Healthy (<30%)' : util <= 70 ? 'Moderate (30–70%)' : 'High (>70%)') : 'No credit limit set';

    $('#analytics-kpi-strip').innerHTML = `
      <div class="glass-card p-4 flex flex-col justify-between min-h-[118px]">
        <div class="text-xs font-medium text-[var(--text-muted)]">Total Net Worth</div>
        <div class="text-xl font-bold tabular-nums">${moneySpan(k.true_net_worth, k.true_net_worth >= 0 ? 'text-[var(--pos-text)]' : 'text-[var(--neg-text)]')}</div>
        <div class="text-[11px] text-[var(--text-muted)]">Cash + Invest + Net Friends − Card</div>
      </div>
      <div class="glass-card p-4 flex flex-col justify-between min-h-[118px]">
        <div class="text-xs font-medium text-[var(--text-muted)]">Net Savings Rate (${esc(d.timeframe_label)})</div>
        <div class="text-xl font-bold tabular-nums ${savCls}">${savRate === null ? '—' : `${savRate.toFixed(1)}%`}</div>
        <div class="text-[11px] text-[var(--text-muted)] tabular-nums">
          ${k.period_income > 0 ? `Net Saved: ${moneySpan(k.net_savings, k.net_savings >= 0 ? 'text-[var(--pos-text)]' : 'text-[var(--neg-text)]', true)}` : 'No income recorded in period'}
        </div>
      </div>
      <div class="glass-card p-4 flex flex-col justify-between min-h-[118px]">
        <div class="text-xs font-medium text-[var(--text-muted)]">Income vs. Expenses</div>
        <div class="space-y-1 text-xs tabular-nums">
          <div class="flex items-center justify-between">
            <span>In: ${moneySpan(k.period_income, 'font-bold text-[var(--pos-text)]')}</span>
            ${_anDeltaBadge(k.income_delta_pct, false)}
          </div>
          <div class="flex items-center justify-between">
            <span>Out: ${moneySpan(k.period_expenses, 'font-bold text-[var(--neg-text)]')}</span>
            ${_anDeltaBadge(k.expense_delta_pct, true)}
          </div>
        </div>
        <div class="text-[11px] text-[var(--accent)] tabular-nums">
          ${Number(k.expected_income_in_period || 0) > 0 ? `Scheduled: +${moneySpan(k.expected_income_in_period)} (Proj ${moneySpan(k.projected_period_income)})` : 'All scheduled income realized'}
        </div>
      </div>
      <div class="glass-card p-4 flex flex-col justify-between min-h-[126px]">
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-medium text-[var(--text-muted)]">Credit Utilization</span>
          <span class="text-[10px] font-semibold ${utilCls}">${esc(utilBand)}</span>
        </div>
        <div class="space-y-1">
          <div class="text-xl font-bold tabular-nums ${utilCls}">${k.total_credit_limit > 0 ? `${util.toFixed(1)}%` : '0.0%'}</div>
          <div class="cp-seg-bar !pt-2" aria-label="Credit utilization range gauge">
            <div class="cp-seg-pin" style="left:${Math.min(98, Math.max(2, util))}%"></div>
            <div class="cp-seg-pill cp-seg-emerald"></div>
            <div class="cp-seg-pill cp-seg-amber"></div>
            <div class="cp-seg-pill cp-seg-rose"></div>
          </div>
        </div>
        <div class="text-[11px] text-[var(--text-muted)] tabular-nums">
          ${moneySpan(k.credit_card_outstanding)} / ${moneySpan(k.total_credit_limit)}
        </div>
      </div>
    `;

    // Sync Zone 2 Sub-Navigation Pills & Panels
    const activeSub = ['overview', 'spending', 'wealth'].includes(state.analyticsSubTab) ? state.analyticsSubTab : 'overview';
    $$('.an-subtab-btn').forEach((btn) => {
      const active = btn.dataset.anSubtab === activeSub;
      btn.className = active
        ? 'an-subtab-btn px-3.5 py-2 rounded-full text-xs font-semibold glass-pill-active transition'
        : 'an-subtab-btn px-3.5 py-2 rounded-full text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] transition';
    });
    $('#an-panel-overview')?.classList.toggle('hidden', activeSub !== 'overview');
    $('#an-panel-spending')?.classList.toggle('hidden', activeSub !== 'spending');
    $('#an-panel-wealth')?.classList.toggle('hidden', activeSub !== 'wealth');

    // Module F: Smart Computed Insights Strip
    const toneBorder = {
      emerald: 'border-[var(--pos-border)] bg-[var(--pos-soft)]',
      cyan: 'border-[var(--accent-border)] bg-[var(--accent-soft)]',
      rose: 'border-[var(--neg-border)] bg-[var(--neg-soft)]',
      amber: 'border-[var(--warn-border)] bg-[var(--warn-soft)]',
      neutral: 'border-[var(--border-hairline-color)]',
    };
    $('#analytics-insights-strip').innerHTML = (d.insights || [])
      .map(
        (ins) => `
        <div class="glass-card p-3.5 ${toneBorder[ins.tone] || ''}">
          <div class="text-xs font-bold">${esc(ins.title)}</div>
          <div class="text-xs text-[var(--text-secondary)] mt-1 leading-relaxed">${esc(ins.text)}</div>
        </div>`
      )
      .join('');

    // Module C2: Ranked Category Table & Top 5 Expenses
    $('#an-cat-total-label').textContent = `Total: ${fmtINR(k.period_expenses || 0)}`;
    const cats = d.category_breakdown || [];
    $('#an-cat-tbody').innerHTML = cats.length
      ? cats
          .map(
            (c) => `
          <tr class="border-b border-[var(--border-hairline-color)] hover:bg-[var(--bg-row-hover)]">
            <td class="py-1.5 pr-2 font-medium truncate max-w-[120px]">${esc(c.category)} <span class="text-[10px] text-[var(--text-muted)]">(${c.count})</span></td>
            <td class="py-1.5 px-2 text-right tabular-nums text-[var(--text-muted)]">${c.share_pct.toFixed(1)}%</td>
            <td class="py-1.5 pl-2 text-right font-semibold tabular-nums">${moneySpan(c.amount)}</td>
          </tr>`
          )
          .join('')
      : `<tr><td colspan="3" class="py-6 text-center text-[var(--text-muted)]">No categories in timeframe.</td></tr>`;

    const topEx = d.top_expenses || [];
    $('#an-top-expenses').innerHTML = topEx.length
      ? topEx
          .map(
            (tx, i) => `
          <div class="glass-subcard p-2.5 rounded-2xl flex items-center justify-between gap-2">
            <div class="min-w-0">
              <div class="flex items-center gap-1.5">
                <span class="text-[10px] font-bold px-1.5 py-0.5 rounded-md bg-[var(--accent-soft)] text-[var(--accent)] tabular-nums">#${i + 1}</span>
                <span class="text-xs font-semibold truncate">${esc(tx.category)}</span>
                ${tx.is_split ? '<span class="text-[9px] px-1.5 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)]">Split</span>' : ''}
                ${tx.borrow_mode === 'liability_only' ? '<span class="text-[9px] px-1.5 py-0.5 rounded-full bg-[var(--warn-soft)] text-[var(--warn-text)]">Friend Paid</span>' : ''}
              </div>
              <div class="text-[11px] text-[var(--text-muted)] truncate mt-0.5">
                ${esc(fmtShortDate(tx.date))} • ${esc(tx.payer)}${tx.note ? ` • ${esc(tx.note)}` : ''}
              </div>
            </div>
            <div class="text-xs font-bold shrink-0 tabular-nums">${moneySpan(tx.amount, 'text-[var(--neg-text)]')}</div>
          </div>`
          )
          .join('')
      : '<div class="py-8 text-center text-xs text-[var(--text-muted)]">No expenses recorded in this timeframe.</div>';

    // Module D: Portfolio Cost vs Current Value
    const pnlTotal = Number(k.total_investment_pnl || 0);
    const pnlSign = pnlTotal >= 0 ? '+' : '';
    const invBadgeCls = pnlTotal >= 0 ? 'text-[var(--pos-text)]' : 'text-[var(--neg-text)]';
    $('#an-inv-total-badge').innerHTML = `<span class="${invBadgeCls}">Total P&amp;L: ${moneySpan(pnlTotal, invBadgeCls, true)} (${pnlSign}${Number(k.total_investment_pnl_pct || 0).toFixed(1)}%)</span>`;

    const portRows = d.portfolio?.by_asset_type || [];
    $('#an-portfolio-summary').innerHTML = portRows
      .map((a) => {
        const upnl = Number(a.unrealized_pnl || 0);
        const cls = upnl >= 0 ? 'text-[var(--pos-text)]' : 'text-[var(--neg-text)]';
        const pSign = upnl >= 0 ? '+' : '';
        return `
          <div class="glass-subcard p-3 rounded-xl flex flex-wrap items-center justify-between gap-2">
            <div>
              <div class="text-xs font-bold">${esc(a.asset_type)}</div>
              <div class="text-[11px] text-[var(--text-muted)]">${a.holdings_count} active holding(s)</div>
            </div>
            <div class="flex flex-wrap items-center gap-4 text-xs tabular-nums">
              <div><span class="text-[var(--text-muted)] text-[10px] block">Invested</span><span class="font-semibold">${moneySpan(a.invested_cost)}</span></div>
              <div><span class="text-[var(--text-muted)] text-[10px] block">Current</span><span class="font-bold">${moneySpan(a.current_value)}</span></div>
              <div class="text-right"><span class="text-[var(--text-muted)] text-[10px] block">Return</span><span class="font-bold ${cls}">${moneySpan(upnl, cls, true)} (${pSign}${Number(a.unrealized_pnl_pct || 0).toFixed(1)}%)</span></div>
            </div>
          </div>`;
      })
      .join('');

    // Module E: Friends Net Exposure & Isolated Reserves Snapshot
    const fr = d.friends_exposure || {};
    const openFr = fr.open_balances || [];
    $('#an-friends-card').innerHTML = `
      <div class="flex items-center justify-between gap-2">
        <div>
          <h4 class="text-sm font-bold">Friends &amp; Lending Net Exposure</h4>
          <span class="text-[11px] text-[var(--text-muted)]">Includes splits, loans &amp; friend-paid bills</span>
        </div>
        <button type="button" data-an-go="people" class="text-xs font-semibold text-[var(--accent)] hover:underline">Open People →</button>
      </div>
      <div class="grid grid-cols-3 gap-2 text-xs">
        <div class="glass-subcard p-2.5 rounded-xl">
          <div class="text-[10px] text-[var(--text-muted)]">Receivable (Owes Me)</div>
          <div class="font-bold mt-0.5 tabular-nums">${moneySpan(fr.owed_to_me, 'text-[var(--pos-text)]', true)}</div>
        </div>
        <div class="glass-subcard p-2.5 rounded-xl">
          <div class="text-[10px] text-[var(--text-muted)]">Payable (I Owe)</div>
          <div class="font-bold mt-0.5 tabular-nums">${moneySpan(-Math.abs(fr.i_owe || 0), fr.i_owe > 0 ? 'text-[var(--neg-text)]' : '')}</div>
        </div>
        <div class="glass-subcard p-2.5 rounded-xl">
          <div class="text-[10px] text-[var(--text-muted)]">Net Position</div>
          <div class="font-bold mt-0.5 tabular-nums">${moneySpan(fr.net_position, (fr.net_position || 0) >= 0 ? 'text-[var(--pos-text)]' : 'text-[var(--neg-text)]', true)}</div>
        </div>
      </div>
      <div class="space-y-1.5 max-h-44 overflow-y-auto">
        ${openFr.length
          ? openFr
              .map(
                (p) => `
              <div class="flex items-center justify-between text-xs px-3 py-1.5 rounded-xl bg-[var(--bg-well)]">
                <span class="font-medium truncate">${esc(p.name)}</span>
                <span class="font-bold tabular-nums">${moneySpan(p.balance, p.balance >= 0 ? 'text-[var(--pos-text)]' : 'text-[var(--neg-text)]', true)}</span>
              </div>`
              )
              .join('')
          : '<div class="text-xs text-[var(--text-muted)] py-3 text-center">All friend balances settled (₹0.00).</div>'}
      </div>
    `;

    const resv = d.reserves_snapshot || {};
    const resPct = Math.max(0, Math.min(100, Number(resv.overall_pct || 0)));
    $('#an-reserves-card').innerHTML = `
      <div class="flex items-center justify-between gap-2">
        <div>
          <h4 class="text-sm font-bold">Savings &amp; Reserves Snapshot</h4>
          <span class="inline-flex items-center gap-1 mt-1 text-[10px] font-semibold px-2.5 py-0.5 rounded-full bg-[var(--warn-soft)] text-[var(--warn-text)] border border-[var(--warn-border)]">Locked — Never Used for Debt</span>
        </div>
        <button type="button" data-an-go="reserves" class="text-xs font-semibold text-[var(--accent)] hover:underline shrink-0">Open Reserves →</button>
      </div>
      <div class="grid grid-cols-2 gap-2.5 text-xs pt-1">
        <div class="glass-subcard p-3 rounded-xl">
          <div class="text-[10px] text-[var(--text-muted)]">Total Reserved Funds</div>
          <div class="text-base font-bold mt-0.5 tabular-nums">${moneySpan(resv.total_reserved, 'text-[var(--accent)]')}</div>
          <div class="text-[10px] text-[var(--text-muted)] mt-0.5">${resv.goal_count || 0} goal(s)</div>
        </div>
        <div class="glass-subcard p-3 rounded-xl">
          <div class="text-[10px] text-[var(--text-muted)]">Target Completion</div>
          <div class="text-base font-bold mt-0.5 tabular-nums text-[var(--pos-text)]">${resv.total_target > 0 ? `${resPct.toFixed(1)}%` : '—'}</div>
          <div class="text-[10px] text-[var(--text-muted)] mt-0.5">Target: ${resv.total_target > 0 ? moneySpan(resv.total_target) : 'Not set'}</div>
        </div>
      </div>
      <div class="pt-1">
        <div class="w-full h-2 rounded-full bg-[var(--bg-well)] overflow-hidden">
          <div class="h-full rounded-full bg-[var(--pos)]" style="width:${resPct}%"></div>
        </div>
        <p class="text-[11px] text-[var(--text-muted)] mt-2">${esc(resv.excluded_note || 'Excluded from Net Worth & Spend Capacity.')}</p>
      </div>
    `;

    // Sync rhythm toggle styles (keep whitespace-nowrap fixed on right)
    $$('.an-rhythm-btn').forEach((btn) => {
      const active = btn.dataset.anRhythm === state.analyticsRhythm;
      btn.className = active
        ? 'an-rhythm-btn px-2.5 py-1 rounded-full text-[11px] font-semibold glass-pill-active whitespace-nowrap transition'
        : 'an-rhythm-btn px-2.5 py-1 rounded-full text-[11px] font-semibold text-[var(--text-muted)] whitespace-nowrap transition';
    });

    Motion.ElasticTabs?.syncAll(false);
    renderAnalyticsCharts();
  }

  function _downloadCanvasPng(canvasId, filename) {
    const cv = $(`#${canvasId}`);
    if (!cv || cv.classList.contains('hidden')) {
      showToast('Chart has no data to export yet', 'info');
      return;
    }
    const link = document.createElement('a');
    link.download = filename;
    link.href = cv.toDataURL('image/png');
    link.click();
    showToast('Chart PNG exported');
  }

  $('#home-alloc-menu-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    Motion.OriginPopover?.openMenu(e.currentTarget, [
      { labelHtml: 'Export Chart as PNG', onClick: () => _downloadCanvasPng('chart-allocation', 'finledger-allocation.png') },
      { labelHtml: 'Open Wealth &amp; Allocation', onClick: () => { state.analyticsSubTab = 'wealth'; navigateTo('analytics'); } },
      { labelHtml: 'Manage Accounts', onClick: () => { state.settingsPanel = 'wallets'; navigateTo('settings'); } },
    ]);
  });

  $('#home-exp-menu-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    Motion.OriginPopover?.openMenu(e.currentTarget, [
      { labelHtml: 'Export Chart as PNG', onClick: () => _downloadCanvasPng('chart-expenses', 'finledger-expenses.png') },
      { labelHtml: 'Spending Deep Dive', onClick: () => { state.analyticsSubTab = 'spending'; navigateTo('analytics'); } },
      { labelHtml: 'View Expense Ledger', onClick: () => { $('#hist-filter-action').value = 'expense'; navigateTo('history'); } },
    ]);
  });

  document.addEventListener('click', (e) => {
    const chartMenu = e.target.closest('[data-an-chart-menu]');
    if (chartMenu) {
      e.stopPropagation();
      const which = chartMenu.dataset.anChartMenu;
      Motion.OriginPopover?.openMenu(chartMenu, [
        {
          labelHtml: 'Export Chart as PNG',
          onClick: () => _downloadCanvasPng(which === 'rhythm' ? 'chart-an-rhythm' : 'chart-an-trend', `finledger-${which}.png`),
        },
        {
          labelHtml: 'Open Spending Breakdown',
          onClick: () => {
            state.analyticsSubTab = 'spending';
            renderAnalyticsScreen();
          },
        },
        {
          labelHtml: 'View Transactions Ledger',
          onClick: () => navigateTo('history'),
        },
      ]);
      return;
    }
    const tfBtn = e.target.closest('[data-an-timeframe]');
    if (tfBtn) {
      loadAnalyticsScreen(tfBtn.dataset.anTimeframe);
      return;
    }
    const stBtn = e.target.closest('[data-an-subtab]');
    if (stBtn) {
      state.analyticsSubTab = stBtn.dataset.anSubtab;
      renderAnalyticsScreen();
      return;
    }
    const rBtn = e.target.closest('[data-an-rhythm]');
    if (rBtn) {
      state.analyticsRhythm = rBtn.dataset.anRhythm;
      if (state.analyticsRhythm === 'this_week' && state.analyticsData && !Array.isArray(state.analyticsData?.spending_rhythm?.by_this_week)) {
        _hydrateThisWeekRhythm(state.analyticsData).then((hydrated) => {
          state.analyticsData = hydrated;
          if (hydrated?.timeframe) state.analyticsCache[hydrated.timeframe] = hydrated;
          renderAnalyticsScreen();
        }).catch(() => renderAnalyticsScreen());
      } else {
        renderAnalyticsScreen();
      }
      return;
    }
    const goBtn = e.target.closest('[data-an-go]');
    if (goBtn) {
      navigateTo(goBtn.dataset.anGo);
    }
  });

  // -------------------------------------------------------------------------
  // SCREEN 4: HISTORY & EDIT / DELETE
  // -------------------------------------------------------------------------
  async function loadHistory() {
    const params = new URLSearchParams();
    const search = $('#hist-search').value.trim();
    const action = $('#hist-filter-action').value;
    const wallet = $('#hist-filter-wallet').value;
    const person = $('#hist-filter-person').value;
    const cat = $('#hist-filter-category').value;
    const splitsOnly = $('#hist-splits-only').checked;

    if (search) params.set('search', search);
    if (action && action !== 'reserve_allocation') params.set('action_type', action);
    if (wallet) params.set('wallet_id', wallet);
    if (person) params.set('person_id', person);
    if (cat) params.set('category', cat);
    if (splitsOnly) params.set('splits_only', 'true');

    let txs = [];
    if (action !== 'reserve_allocation') {
      txs = await api(`/api/transactions?${params.toString()}`);
    }

    const canShowReserves = !person && !cat && !splitsOnly && (!action || action === 'reserve_allocation');
    if (canShowReserves) {
      const resData = state.reserves || (await api('/api/reserves'));
      const q = search.toLowerCase();
      const walletIdFilter = wallet ? Number(wallet) : null;
      const resItems = (resData.entries || [])
        .filter((en) => !walletIdFilter || en.wallet_id === walletIdFilter)
        .filter((en) => !q || en.reserve_name.toLowerCase().includes(q) || (en.wallet_name || '').toLowerCase().includes(q) || (en.note || '').toLowerCase().includes(q) || en.date.includes(q))
        .map((en) => ({
          _isReserveEntry: true,
          id: en.id,
          date: en.date,
          action_type: 'reserve_allocation',
          entry_type: en.entry_type,
          reserve_name: en.reserve_name,
          wallet_id: en.wallet_id,
          wallet_name: en.wallet_name || '',
          amount: en.amount,
          note: en.note,
        }));
      txs = [...txs, ...resItems].sort((a, b) => {
        if (a.date !== b.date) return b.date.localeCompare(a.date);
        return b.id - a.id;
      });
    }

    state.transactions = txs;
    renderHistoryList();
  }

  function renderHistoryList() {
    const curAct = $('#hist-filter-action')?.value || '';
    $$('.hist-quick-filter-btn').forEach((btn) => {
      const act = (btn.dataset.histQuickAction || '') === curAct;
      btn.className = act
        ? 'hist-quick-filter-btn px-3 py-1 rounded-full text-[11px] font-semibold glass-pill-active transition'
        : 'hist-quick-filter-btn px-3 py-1 rounded-full text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] transition';
    });
    Motion.ElasticTabs?.syncAll(false);

    let items = (state.transactions || []).filter((tx) => {
      const k = tx._isReserveEntry ? `res_entry:${tx.id}` : `tx:${tx.id}`;
      return !undoQueue.isPendingKey(k);
    });
    if (state.histSort === 'date_asc') {
      items = [...items].sort((a, b) => (a.date !== b.date ? a.date.localeCompare(b.date) : a.id - b.id));
    } else if (state.histSort === 'amt_desc') {
      items = [...items].sort((a, b) => Number(b.amount || 0) - Number(a.amount || 0));
    } else if (state.histSort === 'amt_asc') {
      items = [...items].sort((a, b) => Number(a.amount || 0) - Number(b.amount || 0));
    }

    const el = $('#history-list');
    if (!items.length) {
      el.innerHTML = `<div class="glass-card p-8 text-center text-sm text-[var(--text-muted)]">No matching transactions found.</div>`;
      return;
    }

    const badgeMap = {
      expense: ['Expense', 'bg-[var(--neg-soft)] text-[var(--neg-text)] border border-[var(--neg-border)]'],
      income: ['Income', 'bg-[var(--pos-soft)] text-[var(--pos-text)] border border-[var(--pos-border)]'],
      transfer: ['Transfer', 'bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent-border)]'],
      invest_buy: ['Invest Buy', 'bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent-border)]'],
      invest_sell: ['Invest Sell', 'bg-[var(--warn-soft)] text-[var(--warn-text)] border border-[var(--warn-border)]'],
    };

    el.innerHTML = items
      .map((tx) => {
        if (tx._isReserveEntry) {
          const isDep = tx.entry_type === 'deposit';
          const badgeLbl = isDep ? 'Reserve Allocation' : 'Reserve Withdrawal';
          const badgeCls = isDep
            ? 'bg-[var(--pos-soft)] text-[var(--pos-text)] border border-[var(--pos-border)]'
            : 'bg-[var(--neg-soft)] text-[var(--neg-text)] border border-[var(--neg-border)]';
          const title = isDep
            ? `Allocated to ${tx.reserve_name}${tx.wallet_name ? ` (from ${tx.wallet_name})` : ''}`
            : `Withdrawn from ${tx.reserve_name}${tx.wallet_name ? ` (to ${tx.wallet_name})` : ''}`;
          const sourceBadge = tx.wallet_name
            ? `<span class="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent)]">${isDep ? `From ${esc(tx.wallet_name)}` : `To ${esc(tx.wallet_name)}`}</span>`
            : `<span class="text-[10px] px-2 py-0.5 rounded-full optical-glass-control text-[var(--text-muted)]">Excluded from Net Worth</span>`;
          return `
            <div data-undo-key="res_entry:${tx.id}" class="glass-card glass-card-interactive rounded-[28px] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div class="min-w-0">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="text-[10px] font-bold px-2 py-0.5 rounded-full ${badgeCls}">${badgeLbl}</span>
                  ${sourceBadge}
                  <span class="text-xs text-[var(--text-muted)]">${esc(tx.date)}</span>
                </div>
                <div class="text-sm font-semibold mt-1">${esc(title)}</div>
                ${tx.note ? `<div class="text-xs text-[var(--text-muted)] mt-0.5">${esc(tx.note)}</div>` : ''}
              </div>
              <div class="flex sm:flex-col items-center sm:items-end justify-between gap-2 shrink-0">
                <div class="text-base font-bold ${isDep ? 'text-[var(--pos-text)]' : 'text-[var(--neg-text)]'}">${moneySpan(tx.amount)}</div>
                <div class="flex items-center gap-1.5">
                  ${holdBtnHtml({
                    label: 'Delete',
                    holdLabel: 'Hold...',
                    cls: 'px-2.5 py-1 rounded-xl glass-btn-rose text-xs font-semibold',
                    minWidthCls: 'min-w-[64px]',
                    attrs: `data-del-res-entry="${tx.id}"`,
                  })}
                </div>
              </div>
            </div>`;
        }
        let [label, bCls] = badgeMap[tx.action_type] || [tx.action_type, 'bg-[var(--bg-well)] text-[var(--text-secondary)]'];
        let extraBadges = '';
        let title = '';
        const fs = fullSettlementBadgeInfo(tx);
        if (fs.badges) extraBadges += fs.badges;

        if (tx.settlement_role === 'variance') {
          label = 'Settlement Adj.';
          bCls = tx.action_type === 'expense'
            ? 'bg-[var(--neg-soft)] text-[var(--neg-text)] border border-[var(--neg-border)]'
            : 'bg-[var(--pos-soft)] text-[var(--pos-text)] border border-[var(--pos-border)]';
          const who = tx.paid_by_person_name || tx.settlement_meta?.person_name || 'Friend';
          title = `${tx.category_name} • ${who} (${tx.action_type === 'expense' ? 'Waived / Rounding Loss' : 'Discount / Rounding Gain'})`;
        } else if (tx.action_type === 'expense') {
          if (tx.borrow_mode === 'liability_only') {
            label = 'Borrow';
            bCls = 'bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent-border)]';
            extraBadges += `<span class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-[var(--warn-soft)] border border-[var(--warn-border)] text-[var(--warn-text)]">Bill Paid by Friend • Liability Only</span>`;
            title = `${tx.paid_by_label} paid your bill (${tx.category_name}) • No bank credit`;
          } else {
            title = `${tx.category_name} • Paid by ${tx.paid_by_label}`;
          }
        } else if (tx.action_type === 'income') {
          title = `${tx.category_name} → ${tx.wallet_name}`;
        } else if (tx.action_type === 'transfer') {
          if (tx.category_name === 'Lend') {
            label = 'Lend';
            bCls = 'bg-[var(--warn-soft)] text-[var(--warn-text)] border border-[var(--warn-border)]';
            title = `Lent to ${tx.to_name} via ${tx.from_name}`;
          } else if (tx.category_name === 'Borrow') {
            label = 'Borrow';
            bCls = 'bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent-border)]';
            extraBadges += `<span class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-[var(--pos-soft)] border border-[var(--pos-border)] text-[var(--pos-text)]">Bank / Cash Credited</span>`;
            title = `Borrowed from ${tx.from_name} → ${tx.to_name}`;
          } else {
            title = `${tx.from_name} → ${tx.to_name}`;
          }
        } else if (tx.action_type === 'invest_buy') {
          title = `Buy ${tx.quantity} ${tx.asset_type === 'Silver' ? 'g ' : ''}${tx.asset_name} via ${tx.wallet_name}`;
        } else {
          title = `Sell ${tx.quantity} ${tx.asset_type === 'Silver' ? 'g ' : ''}${tx.asset_name} → ${tx.wallet_name}`;
        }

        const splitPills = tx.is_split
          ? `<div class="flex flex-wrap gap-1 mt-1.5">
              <span class="text-[10px] px-2 py-0.5 rounded-full bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent)] font-semibold">My share: ₹${tx.my_share.toFixed(2)}</span>
              ${tx.splits
                .map(
                  (s) => `<span class="text-[10px] px-2 py-0.5 rounded-full bg-[var(--bg-well)] border border-[var(--border-hairline-color)] text-[var(--text-secondary)]">${esc(s.person_name)}: ₹${s.share_amount.toFixed(2)}</span>`
                )
                .join('')}
            </div>`
          : '';
        const settleSubHtml = fs.subtitle && (!tx.note || !tx.note.includes('Settled ₹'))
          ? `<div class="text-[11px] font-medium text-[var(--text-secondary)] mt-0.5">${esc(fs.subtitle)}</div>`
          : '';

        return `
          <div data-undo-key="tx:${tx.id}" class="glass-card glass-card-interactive rounded-[28px] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div class="min-w-0">
              <div class="flex flex-wrap items-center gap-2">
                <span class="text-[10px] font-bold px-2 py-0.5 rounded-full ${bCls}">${label}</span>
                ${extraBadges}
                ${tx.is_split ? `<span class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent)]">Split</span>` : ''}
                <span class="text-xs text-[var(--text-muted)]">${esc(tx.date)}</span>
              </div>
              <div class="text-sm font-semibold mt-1">${esc(title)}</div>
              ${settleSubHtml}
              ${tx.note ? `<div class="text-xs text-[var(--text-muted)] mt-0.5">${esc(tx.note)}</div>` : ''}
              ${splitPills}
            </div>
            <div class="flex sm:flex-col items-center sm:items-end justify-between gap-2 shrink-0">
              <div class="text-base font-bold">${moneySpan(tx.amount)}</div>
              <div class="flex items-center gap-1.5">
                ${tx.settlement_group_id ? '' : `<button type="button" data-edit-tx="${tx.id}" class="px-2.5 py-1 rounded-xl glass-btn-ghost text-xs font-semibold">Edit</button>`}
                ${holdBtnHtml({
                  label: 'Delete',
                  holdLabel: 'Hold...',
                  cls: 'px-2.5 py-1 rounded-xl glass-btn-rose text-xs font-semibold',
                  minWidthCls: 'min-w-[64px]',
                  attrs: `data-delete-tx="${tx.id}"`,
                })}
              </div>
            </div>
          </div>`;
      })
      .join('');
  }

  ['#hist-search', '#hist-filter-action', '#hist-filter-wallet', '#hist-filter-person', '#hist-filter-category', '#hist-splits-only'].forEach((sel) => {
    $(sel).addEventListener(sel === '#hist-search' ? 'input' : 'change', () => loadHistory());
  });

  $('#hist-quick-actions')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-hist-quick-action]');
    if (!btn) return;
    $('#hist-filter-action').value = btn.dataset.histQuickAction || '';
    loadHistory();
  });

  $('#hist-sort-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    Motion.OriginPopover?.openMenu(e.currentTarget, [
      { labelHtml: 'Newest First', active: state.histSort === 'date_desc', onClick: () => { state.histSort = 'date_desc'; renderHistoryList(); } },
      { labelHtml: 'Oldest First', active: state.histSort === 'date_asc', onClick: () => { state.histSort = 'date_asc'; renderHistoryList(); } },
      { labelHtml: 'Highest Amount', active: state.histSort === 'amt_desc', onClick: () => { state.histSort = 'amt_desc'; renderHistoryList(); } },
      { labelHtml: 'Lowest Amount', active: state.histSort === 'amt_asc', onClick: () => { state.histSort = 'amt_asc'; renderHistoryList(); } },
      { divider: true },
      {
        labelHtml: 'Reset All Filters',
        onClick: () => {
          state.histSort = 'date_desc';
          $('#hist-search').value = '';
          $('#hist-filter-action').value = '';
          $('#hist-filter-wallet').value = '';
          $('#hist-filter-person').value = '';
          $('#hist-filter-category').value = '';
          $('#hist-splits-only').checked = false;
          loadHistory();
        },
      },
    ]);
  });

  document.addEventListener('click', async (e) => {
    const editBtn = e.target.closest('[data-edit-tx]');
    if (editBtn) {
      const id = Number(editBtn.dataset.editTx);
      try {
        const tx = await api(`/api/transactions/${id}`);
        $('#edit-tx-modal').classList.remove('hidden');
        renderTransactionForm($('#etm-body'), {
          mode: 'edit',
          tx,
          onCancel: () => $('#edit-tx-modal').classList.add('hidden'),
          onSuccess: async () => {
            $('#edit-tx-modal').classList.add('hidden');
            await refreshAll();
          },
        });
      } catch (err) {
        showToast(err.message, 'error');
      }
    }
  });

  $('#etm-close-btn').addEventListener('click', () => $('#edit-tx-modal').classList.add('hidden'));

  // -------------------------------------------------------------------------
  // SCREEN 5: SETTINGS
  // -------------------------------------------------------------------------
  const SETTINGS_PANEL_TITLES = {
    profile: 'Profile & Security',
    appearance: 'Appearance & Privacy',
    wallets: 'Manage Wallets & Bank Accounts',
    people: 'Manage Friends & Family',
    groups: 'Quick-Split Groups',
    categories: 'Manage Categories',
    backup: 'Data Backup & Export',
  };

  function syncSettingsView() {
    const active = state.settingsPanel;
    const menuEl = $('#settings-menu');
    const detailEl = $('#settings-detail-wrap');
    if (!active) {
      menuEl.classList.remove('hidden');
      detailEl.classList.add('hidden');
      return;
    }
    menuEl.classList.add('hidden');
    detailEl.classList.remove('hidden');
    $('#settings-detail-title').textContent = SETTINGS_PANEL_TITLES[active] || 'Settings';
    $$('.settings-panel').forEach((p) => {
      p.classList.toggle('hidden', p.dataset.settingsPanel !== active);
    });
  }

  $$('[data-settings-open]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.settingsPanel = btn.dataset.settingsOpen;
      syncSettingsView();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });

  $('#settings-back-btn').addEventListener('click', () => {
    state.settingsPanel = null;
    syncSettingsView();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  function renderSettingsScreen() {
    if (!state.meta) return;
    const uid = state.userId || 'admin';
    const initial = uid.charAt(0).toUpperCase() || 'A';
    $('#settings-profile-avatar').textContent = initial;
    $('#settings-detail-avatar').textContent = initial;
    $('#settings-profile-name').textContent = `@${uid}`;
    $('#settings-sub-profile').textContent = `@${uid} • ${state.lockEnabled ? 'Lock Enabled' : 'Lock Disabled'}`;
    const themeName = state.theme.charAt(0).toUpperCase() + state.theme.slice(1);
    $('#settings-sub-appearance').textContent = `Theme: ${themeName} • Privacy Blur: ${state.privacyBlur ? 'On' : 'Off'}`;
    const activeW = state.meta.wallets.length;
    const archW = state.meta.all_wallets.length - activeW;
    $('#settings-sub-wallets').textContent = `${activeW} active${archW > 0 ? ` • ${archW} archived` : ''}`;
    const activeP = state.meta.people.length;
    const archP = state.meta.all_people.length - activeP;
    $('#settings-sub-people').textContent = `${activeP} contacts${archP > 0 ? ` • ${archP} archived` : ''}`;
    $('#settings-sub-groups').textContent = `${state.meta.split_groups.length} preset group(s)`;
    $('#settings-sub-categories').textContent = `${state.meta.categories.expense.length} expense • ${state.meta.categories.income.length} income`;
    $('#settings-origin-url').textContent = window.location.origin;

    const stor = state.meta.storage || {};
    const storEl = $('#settings-storage-status');
    if (storEl) {
      const modeCls =
        stor.mode === 'postgres' || stor.mode === 'vercel_blob'
          ? 'text-[var(--pos-text)]'
          : stor.mode === 'blob_suspended'
          ? 'text-[var(--neg-text)]'
          : stor.mode === 'ephemeral_sqlite'
          ? 'text-[var(--warn-text)]'
          : 'text-[var(--accent)]';
      const warnHtml =
        stor.mode === 'blob_suspended'
          ? `<div class="mt-1.5 text-[11px] text-[var(--warn-text)] leading-relaxed">
              Your Vercel Blob store hit its monthly quota and is suspended on Vercel. Saves work locally in temporary storage until you unsuspend/replace the Blob store (or link PostgreSQL) in Vercel Storage.
            </div>`
          : '';
      storEl.innerHTML = `<div class="flex flex-wrap items-center justify-between gap-2">
        <span class="font-semibold ${modeCls}">${esc(stor.label || 'Local SQLite')}</span>
        <span class="text-[11px] text-[var(--text-muted)]">${stor.persistent === '1' ? 'Persistent Database' : 'Temporary Storage'}</span>
      </div>${warnHtml}`;
    }

    $('#settings-lock-toggle').checked = state.lockEnabled;
    $('#settings-privacy-toggle').checked = state.privacyBlur;
    $('#cp-user-id').value = uid;
    syncSettingsView();

    // Wallets
    const walletTypeLabels = { bank: 'Bank', cash: 'Cash', credit_card: 'Credit Card' };
    $('#settings-wallets-list').innerHTML = state.meta.all_wallets
      .map((w) => {
        const isCard = w.wallet_type === 'credit_card';
        const cc = w.credit_card;
        const typeLabel = walletTypeLabels[w.wallet_type] || w.wallet_type;

        if (isCard) {
          const totalLim = cc ? cc.credit_limit : Number(w.credit_limit || 0);
          const remLim = cc && cc.available_limit !== null ? fmtINR(cc.available_limit) : totalLim > 0 ? fmtINR(Math.max(0, totalLim + w.balance)) : 'Not set';
          const billedAmt = cc ? cc.billed_due : Math.max(0, -w.balance);
          const unbilledAmt = cc ? cc.unbilled_amount : 0;
          const remText = cc ? cc.reminder_text : `Bill Day ${w.billing_day || 16} • Due +${w.due_days || 19} days`;

          return `
          <div class="glass-subcard p-2.5 rounded-2xl space-y-3">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div class="flex items-center gap-2">
                  <span class="text-xs sm:text-sm font-bold">${esc(w.name)}</span>
                  <span class="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-[var(--neg-soft)] border border-[var(--neg-border)] text-[var(--neg-text)]">${typeLabel}</span>
                  ${w.is_archived ? '<span class="text-[10px] text-[var(--warn-text)] font-semibold">(Archived)</span>' : ''}
                </div>
                <div class="text-[11px] text-[var(--accent)] mt-0.5 font-medium">${esc(remText)}</div>
              </div>
              <div class="flex items-center gap-2">
                <button type="button" data-save-w-open="${w.id}" class="px-3 py-1.5 rounded-md glass-btn-primary text-xs font-semibold">Save</button>
                <button type="button" data-toggle-w-arch="${w.id}" data-arch-state="${w.is_archived ? '1' : '0'}" class="px-2.5 py-1.5 rounded-md glass-btn-ghost text-xs font-semibold">
                  ${w.is_archived ? 'Restore' : 'Archive'}
                </button>
              </div>
            </div>

            <div class="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
              <div class="glass-subcard px-2.5 py-1.5 rounded-md">
                <div class="text-[var(--text-muted)]">Total Limit</div>
                <div class="font-bold tabular-nums">${totalLim > 0 ? fmtINR(totalLim) : 'Not set'}</div>
              </div>
              <div class="glass-subcard px-2.5 py-1.5 rounded-md">
                <div class="text-[var(--text-muted)]">Remaining Limit</div>
                <div class="font-bold text-[var(--pos-text)] tabular-nums">${remLim}</div>
              </div>
              <div class="glass-subcard px-2.5 py-1.5 rounded-md">
                <div class="text-[var(--text-muted)]">Billed Amount</div>
                <div class="font-bold ${billedAmt > 0 ? 'text-[var(--neg-text)]' : ''} tabular-nums">${fmtINR(billedAmt)}</div>
              </div>
              <div class="glass-subcard px-2.5 py-1.5 rounded-md">
                <div class="text-[var(--text-muted)]">Unbilled Amount</div>
                <div class="font-bold tabular-nums">${fmtINR(unbilledAmt)}</div>
              </div>
            </div>

            <div class="grid grid-cols-2 sm:grid-cols-5 gap-2 pt-1">
              <div>
                <label class="block text-[10px] text-[var(--text-muted)] mb-1">Total Limit (₹)</label>
                <input type="number" step="100" min="0" value="${w.credit_limit || 0}" data-w-limit="${w.id}"
                  class="w-full px-2.5 py-1.5 rounded-md border text-xs text-right tabular-nums" />
              </div>
              <div>
                <label class="block text-[10px] text-[var(--text-muted)] mb-1">Prev. Billed Due (₹)</label>
                <input type="number" step="0.01" min="0" value="${w.opening_billed ?? (w.opening_balance < 0 ? -w.opening_balance : 0)}" data-w-obilled="${w.id}"
                  class="w-full px-2.5 py-1.5 rounded-md border text-xs text-right tabular-nums" />
              </div>
              <div>
                <label class="block text-[10px] text-[var(--text-muted)] mb-1">Prev. Unbilled (₹)</label>
                <input type="number" step="0.01" min="0" value="${w.opening_unbilled ?? 0}" data-w-ounbilled="${w.id}"
                  class="w-full px-2.5 py-1.5 rounded-md border text-xs text-right tabular-nums" />
              </div>
              <div>
                <label class="block text-[10px] text-[var(--text-muted)] mb-1">Bill Day (1–31)</label>
                <input type="number" min="1" max="31" value="${w.billing_day || 16}" data-w-bday="${w.id}"
                  class="w-full px-2.5 py-1.5 rounded-md border text-xs text-right tabular-nums" />
              </div>
              <div>
                <label class="block text-[10px] text-[var(--text-muted)] mb-1">Due Days After Bill</label>
                <input type="number" min="1" max="60" value="${w.due_days || 19}" data-w-ddays="${w.id}"
                  class="w-full px-2.5 py-1.5 rounded-md border text-xs text-right tabular-nums" />
              </div>
            </div>
          </div>`;
        }

        return `
        <div class="glass-subcard p-2 rounded-2xl flex flex-wrap items-center justify-between gap-2">
          <div class="pl-1">
            <div class="text-xs sm:text-sm font-bold">${esc(w.name)} ${w.is_archived ? '<span class="text-[10px] text-[var(--warn-text)]">(Archived)</span>' : ''}</div>
            <div class="text-[11px] text-[var(--text-muted)]">${esc(typeLabel)} • ${esc(w.description)} • Balance: ${fmtINR(w.balance)}</div>
          </div>
          <div class="flex items-center gap-2">
            <label class="text-[11px] text-[var(--text-muted)]">Opening ₹:</label>
            <input type="number" step="0.01" value="${w.opening_balance}" data-w-open="${w.id}"
              class="w-24 px-2 py-1 rounded-lg border text-xs text-right tabular-nums" />
            <button type="button" data-save-w-open="${w.id}" class="px-2.5 py-1 rounded-lg glass-btn-primary text-xs font-semibold">Save</button>
            <button type="button" data-toggle-w-arch="${w.id}" data-arch-state="${w.is_archived ? '1' : '0'}" class="px-2.5 py-1 rounded-lg glass-btn-ghost text-xs font-semibold">
              ${w.is_archived ? 'Restore' : 'Archive'}
            </button>
          </div>
        </div>`;
      })
      .join('');

    // People
    $('#settings-people-list').innerHTML = state.meta.all_people
      .map(
        (p) => `
        <div class="glass-subcard p-2 rounded-2xl flex items-center justify-between gap-2">
          <div class="min-w-0 pl-1">
            <span class="text-xs font-semibold">${esc(p.name)}</span>
            ${p.is_archived ? '<span class="text-[10px] text-[var(--warn-text)] ml-1">(Archived)</span>' : ''}
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            <button type="button" data-rename-person="${p.id}" data-cur-name="${esc(p.name)}" class="px-2 py-1 rounded-lg glass-btn-ghost text-[11px] font-semibold">Rename</button>
            <button type="button" data-toggle-p-arch="${p.id}" data-arch-state="${p.is_archived ? '1' : '0'}" class="px-2 py-1 rounded-lg glass-btn-ghost text-[11px] font-semibold">
              ${p.is_archived ? 'Restore' : 'Archive'}
            </button>
          </div>
        </div>`
      )
      .join('');

    // Groups
    const peopleById = Object.fromEntries(state.meta.all_people.map((p) => [p.id, p.name]));
    $('#settings-groups-list').innerHTML = state.meta.split_groups
      .filter((g) => !undoQueue.isPendingKey(`group:${g.id}`))
      .map(
        (g) => `
        <div data-undo-key="group:${g.id}" class="glass-subcard p-2 rounded-2xl flex items-center justify-between gap-2">
          <div class="min-w-0 pl-1">
            <div class="text-xs font-bold">${esc(g.name)}</div>
            <div class="text-[11px] text-[var(--text-muted)] truncate">${g.member_ids.map((id) => esc(peopleById[id] || '')).filter(Boolean).join(', ') || 'No members'}</div>
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            <button type="button" data-edit-group="${g.id}" class="px-2 py-1 rounded-lg glass-btn-ghost text-[11px] font-semibold">Edit</button>
            ${holdBtnHtml({
              label: 'Delete',
              holdLabel: 'Hold...',
              cls: 'px-2 py-1 rounded-lg glass-btn-rose text-[11px] font-semibold',
              minWidthCls: 'min-w-[54px]',
              attrs: `data-delete-group="${g.id}"`,
            })}
          </div>
        </div>`
      )
      .join('');

    $('#new-group-members-checks').innerHTML = state.meta.people
      .map(
        (p) => `
        <label class="glass-subcard inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] cursor-pointer">
          <input type="checkbox" value="${p.id}" class="new-grp-member-cb rounded text-[var(--accent)]" />
          <span>${esc(p.name)}</span>
        </label>`
      )
      .join('');
    syncGroupFormMode();

    // Categories
    const renderCatRows = (cats) =>
      cats
        .filter((c) => !undoQueue.isPendingKey(`cat:${c.id}`))
        .map(
          (c) => `
          <div data-undo-key="cat:${c.id}" class="glass-subcard p-2 rounded-2xl flex items-center justify-between gap-2 text-xs">
            <span class="font-medium pl-1">${esc(c.name)}</span>
            <div class="flex items-center gap-1.5">
              <button type="button" data-rename-cat="${c.id}" data-cur-cat="${esc(c.name)}" class="px-2 py-0.5 rounded-lg glass-btn-ghost text-[11px]">Rename</button>
              ${holdBtnHtml({
                label: 'Delete',
                holdLabel: 'Hold...',
                cls: 'px-2 py-0.5 rounded-lg glass-btn-rose text-[11px] font-semibold',
                minWidthCls: 'min-w-[52px]',
                attrs: `data-delete-cat="${c.id}"`,
              })}
            </div>
          </div>`
        )
        .join('');

    $('#settings-exp-cats').innerHTML = renderCatRows(state.meta.categories.expense);
    $('#settings-inc-cats').innerHTML = renderCatRows(state.meta.categories.income);
  }

  // Theme selector
  $$('.theme-opt-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const theme = btn.dataset.themeVal;
      applyTheme(theme);
      try {
        await api('/api/settings/preferences', { method: 'PATCH', body: { theme } });
      } catch (_) {}
    });
  });

  $('#settings-privacy-toggle').addEventListener('change', async (e) => {
    const privacy_blur = e.target.checked;
    applyPrivacyBlur(privacy_blur);
    try {
      await api('/api/settings/preferences', { method: 'PATCH', body: { privacy_blur } });
    } catch (_) {}
  });

  $('#settings-lock-toggle').addEventListener('change', async (e) => {
    const lock_enabled = e.target.checked;
    try {
      await api('/api/settings/preferences', { method: 'PATCH', body: { lock_enabled } });
      state.lockEnabled = lock_enabled;
      showToast(lock_enabled ? 'App lock enabled' : 'App lock disabled');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  $('#change-password-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const newUid = $('#cp-user-id').value.trim();
    const newPwd = $('#cp-new').value;
    try {
      const res = await api('/api/auth/change-password', {
        method: 'POST',
        body: {
          current_password: $('#cp-current').value,
          new_user_id: newUid || null,
          new_password: newPwd || null,
        },
      });
      if (res.user_id) state.userId = res.user_id;
      $('#cp-current').value = '';
      $('#cp-new').value = '';
      state.defaultPinChanged = true;
      $('#pin-warning-pill').classList.add('hidden');
      const railAv = $('#rail-avatar-char');
      if (railAv && state.userId) railAv.textContent = String(state.userId).charAt(0).toUpperCase();
      showToast('Login credentials updated');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Add Wallet
  $('#new-wallet-type').addEventListener('change', (e) => {
    $('#new-wallet-cc-fields').classList.toggle('hidden', e.target.value !== 'credit_card');
  });

  $('#settings-add-wallet-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const wtype = $('#new-wallet-type').value;
    try {
      await api('/api/wallets', {
        method: 'POST',
        body: {
          name: $('#new-wallet-name').value.trim(),
          wallet_type: wtype,
          description: $('#new-wallet-desc').value.trim(),
          opening_balance: round2(parseFloat($('#new-wallet-opening').value) || 0),
          credit_limit: wtype === 'credit_card' ? round2(parseFloat($('#new-wallet-limit').value) || 0) : 0,
          billing_day: wtype === 'credit_card' ? Number($('#new-wallet-bday').value || 16) : 16,
          due_days: wtype === 'credit_card' ? Number($('#new-wallet-ddays').value || 19) : 19,
        },
      });
      $('#new-wallet-name').value = '';
      $('#new-wallet-desc').value = '';
      $('#new-wallet-opening').value = '0';
      await refreshAll();
      showToast('Wallet added');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Add Person (Settings)
  $('#settings-add-person-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/people', {
        method: 'POST',
        body: {
          name: $('#new-person-name').value.trim(),
          note: $('#new-person-note').value.trim(),
        },
      });
      $('#new-person-name').value = '';
      $('#new-person-note').value = '';
      await refreshAll();
      showToast('Person added');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  function syncGroupFormMode() {
    const form = $('#settings-add-group-form');
    const submitBtn = $('button[type="submit"]', form);
    if (state.editingGroupId) {
      const grp = state.meta?.split_groups.find((g) => g.id === state.editingGroupId);
      if (grp) {
        $('#new-group-name').value = grp.name;
        const mset = new Set(grp.member_ids);
        $$('.new-grp-member-cb').forEach((cb) => {
          cb.checked = mset.has(Number(cb.value));
        });
        submitBtn.textContent = 'Save Group';
        return;
      }
      state.editingGroupId = null;
    }
    submitBtn.textContent = '+ Create Group';
  }

  // Add / Edit Split Group
  $('#settings-add-group-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const member_ids = $$('.new-grp-member-cb:checked').map((cb) => Number(cb.value));
    try {
      if (state.editingGroupId) {
        await api(`/api/groups/${state.editingGroupId}`, {
          method: 'PUT',
          body: { name: $('#new-group-name').value.trim(), member_ids },
        });
        state.editingGroupId = null;
        showToast('Quick-Split Group updated');
      } else {
        await api('/api/groups', {
          method: 'POST',
          body: { name: $('#new-group-name').value.trim(), member_ids },
        });
        showToast('Quick-Split Group created');
      }
      $('#new-group-name').value = '';
      await refreshAll();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Add Categories
  $('#add-exp-cat-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/categories', {
        method: 'POST',
        body: { name: $('#new-exp-cat-name').value.trim(), kind: 'expense' },
      });
      $('#new-exp-cat-name').value = '';
      await refreshAll();
      showToast('Expense category added');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  $('#add-inc-cat-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/categories', {
        method: 'POST',
        body: { name: $('#new-inc-cat-name').value.trim(), kind: 'income' },
      });
      $('#new-inc-cat-name').value = '';
      await refreshAll();
      showToast('Income category added');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Settings delegated clicks (wallets, people, groups, categories)
  document.addEventListener('click', async (e) => {
    const saveW = e.target.closest('[data-save-w-open]');
    if (saveW) {
      const wid = Number(saveW.dataset.saveWOpen);
      const inp = $(`[data-w-open="${wid}"]`);
      const limitInp = $(`[data-w-limit="${wid}"]`);
      const obilledInp = $(`[data-w-obilled="${wid}"]`);
      const ounbilledInp = $(`[data-w-ounbilled="${wid}"]`);
      const bdayInp = $(`[data-w-bday="${wid}"]`);
      const ddaysInp = $(`[data-w-ddays="${wid}"]`);
      const body = {};
      if (inp) body.opening_balance = round2(parseFloat(inp.value) || 0);
      if (limitInp) body.credit_limit = round2(parseFloat(limitInp.value) || 0);
      if (obilledInp) body.opening_billed = round2(parseFloat(obilledInp.value) || 0);
      if (ounbilledInp) body.opening_unbilled = round2(parseFloat(ounbilledInp.value) || 0);
      if (bdayInp) body.billing_day = Number(bdayInp.value || 16);
      if (ddaysInp) body.due_days = Number(ddaysInp.value || 19);
      try {
        await api(`/api/wallets/${wid}`, { method: 'PATCH', body });
        await refreshAll();
        if (state.meta?.storage?.mode === 'blob_suspended') {
          showToast('Wallet settings updated locally (Vercel Blob store suspended)');
        } else {
          showToast('Wallet settings updated');
        }
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }

    const archW = e.target.closest('[data-toggle-w-arch]');
    if (archW) {
      const wid = Number(archW.dataset.toggleWArch);
      const isArch = archW.dataset.archState === '1';
      try {
        await api(`/api/wallets/${wid}`, { method: 'PATCH', body: { is_archived: !isArch } });
        await refreshAll();
        showToast(isArch ? 'Wallet restored' : 'Wallet archived');
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }

    const renP = e.target.closest('[data-rename-person]');
    if (renP) {
      const pid = Number(renP.dataset.renamePerson);
      const next = prompt('Rename person:', renP.dataset.curName);
      if (!next || !next.trim()) return;
      try {
        await api(`/api/people/${pid}`, { method: 'PATCH', body: { name: next.trim() } });
        await refreshAll();
        showToast('Person renamed');
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }

    const archP = e.target.closest('[data-toggle-p-arch]');
    if (archP) {
      const pid = Number(archP.dataset.togglePArch);
      const isArch = archP.dataset.archState === '1';
      try {
        await api(`/api/people/${pid}`, { method: 'PATCH', body: { is_archived: !isArch } });
        await refreshAll();
        showToast(isArch ? 'Person restored' : 'Person archived');
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }

    const editG = e.target.closest('[data-edit-group]');
    if (editG) {
      state.editingGroupId = Number(editG.dataset.editGroup);
      syncGroupFormMode();
      $('#new-group-name').focus();
      return;
    }

    const renC = e.target.closest('[data-rename-cat]');
    if (renC) {
      const cid = Number(renC.dataset.renameCat);
      const next = prompt('Rename category:', renC.dataset.curCat);
      if (!next || !next.trim()) return;
      try {
        await api(`/api/categories/${cid}`, { method: 'PATCH', body: { name: next.trim() } });
        await refreshAll();
        showToast('Category renamed');
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }
  });

  // -------------------------------------------------------------------------
  // SCREEN 3D & TOP-BAR POPOVER: NOTIFICATIONS CENTER
  // -------------------------------------------------------------------------
  function _notifMatchesFilter(n, filterKey) {
    if (filterKey === 'bills_autopay') {
      return ['bill_due', 'bill_overdue', 'bill_paid', 'card_due', 'autopay_upcoming', 'autopay_executed', 'autopay_completed', 'autopay_paused'].includes(n.notif_type);
    }
    if (filterKey === 'income') {
      return ['rec_income_upcoming', 'rec_income_executed', 'rec_income_completed', 'credit'].includes(n.notif_type);
    }
    if (filterKey === 'collections') {
      return n.notif_type === 'cc_collection_reminder';
    }
    return true;
  }

  function _renderNotifListInto(listEl, filtered, compact = false) {
    if (!listEl) return;
    if (filtered.length === 0) {
      listEl.innerHTML = `<div class="${compact ? 'p-6' : 'glass-card p-8'} text-center text-xs sm:text-sm text-[var(--text-muted)]">No active reminders in this view.</div>`;
      return;
    }

    const typeMeta = {
      rec_income_upcoming: ['Income Upcoming', 'bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent-border)]'],
      rec_income_executed: ['Income Credited', 'bg-[var(--pos-soft)] text-[var(--pos-text)] border border-[var(--pos-border)]'],
      rec_income_completed: ['Income Completed', 'glass-pill-active'],
      credit: ['Recurring Income', 'bg-[var(--pos-soft)] text-[var(--pos-text)] border border-[var(--pos-border)]'],
      autopay_upcoming: ['Auto-Pay Reminder', 'bg-[var(--warn-soft)] text-[var(--warn-text)] border border-[var(--warn-border)]'],
      autopay_executed: ['Auto-Pay Debited', 'bg-[var(--pos-soft)] text-[var(--pos-text)] border border-[var(--pos-border)]'],
      autopay_completed: ['Auto-Pay Done', 'glass-pill-active'],
      autopay_paused: ['Auto-Pay Updated', 'bg-[var(--bg-well)] text-[var(--text-secondary)] border border-[var(--border-strong)]'],
      bill_due: ['Bill Due', 'bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent-border)]'],
      bill_overdue: ['Bill Overdue', 'bg-[var(--neg-soft)] text-[var(--neg-text)] border border-[var(--neg-border)]'],
      bill_paid: ['Bill Paid', 'bg-[var(--pos-soft)] text-[var(--pos-text)] border border-[var(--pos-border)]'],
      card_due: ['Credit Card Due', 'bg-[var(--warn-soft)] text-[var(--warn-text)] border border-[var(--warn-border)]'],
      cc_collection_reminder: ['Collection Reminder', 'bg-[var(--neg-soft)] text-[var(--neg-text)] border border-[var(--neg-border)]'],
    };

    listEl.innerHTML = filtered
      .map((n) => {
        let [lbl, bCls] = typeMeta[n.notif_type] || [n.notif_type, 'bg-[var(--bg-well)] text-[var(--text-muted)]'];
        if (n.notif_type === 'cc_collection_reminder' && n.severity !== 'danger') {
          bCls = 'bg-[var(--warn-soft)] text-[var(--warn-text)] border border-[var(--warn-border)]';
        }
        const unreadCls = !n.is_read
          ? (n.severity === 'danger' ? 'border border-[var(--neg-border)] bg-[var(--neg-soft)]' : 'border border-[var(--accent-border)] bg-[var(--accent-soft)]')
          : 'opacity-75';
        const rawMsg = String(n.message || '');
        const sfIdx = rawMsg.indexOf('Cash Shortfall:');
        const mainMsg = sfIdx >= 0 ? rawMsg.slice(0, sfIdx).trim() : rawMsg;
        const shortfallMsg = sfIdx >= 0 ? rawMsg.slice(sfIdx).trim() : '';

        return `
          <div class="glass-card glass-card-interactive ${compact ? 'rounded-2xl p-2' : 'rounded-[24px] p-3'} flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 ${unreadCls}">
            <div class="min-w-0">
              <div class="flex flex-wrap items-center gap-1.5">
                ${!n.is_read ? `<span class="w-2 h-2 rounded-full ${n.severity === 'danger' ? 'bg-[var(--neg)]' : 'bg-[var(--accent)]'}"></span>` : ''}
                <span class="text-[10px] font-bold px-2 py-0.5 rounded-full ${bCls}">${esc(lbl)}</span>
                <span class="text-[10px] font-mono text-[var(--text-muted)]">${esc(n.notify_at_ist)} IST</span>
              </div>
              <div class="${compact ? 'text-xs' : 'text-sm'} font-bold mt-1">${esc(n.title)}</div>
              <div class="text-xs text-[var(--text-secondary)] mt-0.5">${esc(mainMsg)}</div>
              ${shortfallMsg ? `<div class="mt-1.5 px-2.5 py-1.5 ${compact ? 'rounded-lg' : 'rounded-xl'} bg-[var(--neg-soft)] border border-[var(--neg-border)] text-[var(--neg-text)] text-[11px] font-semibold tabular-nums">${esc(shortfallMsg)}</div>` : ''}
            </div>
            <div class="flex flex-wrap items-center gap-1.5 shrink-0">
              ${n.notif_type === 'cc_collection_reminder' ? `<button type="button" data-open-people-tab="1" class="px-2.5 py-1 ${compact ? 'rounded-lg' : 'rounded-xl'} glass-btn-emerald text-[11px] font-semibold">Collect from Friends →</button>` : ''}
              ${n.bill_id || n.autopay_id || n.notif_type === 'card_due' ? `<button type="button" data-open-bills-tab="1" class="px-2.5 py-1 ${compact ? 'rounded-lg' : 'rounded-xl'} glass-btn-ghost text-[11px] font-semibold">View Bills →</button>` : ''}
              ${!n.is_read ? `<button type="button" data-notif-read="${n.id}" class="px-2.5 py-1 ${compact ? 'rounded-lg' : 'rounded-xl'} glass-btn-primary text-[11px] font-semibold">Mark Read</button>` : ''}
            </div>
          </div>`;
      })
      .join('');
  }

  function renderNotificationsScreen() {
    const data = state.notifications;
    if (!data) return;
    if ($('#notif-now-ist') && data.now_ist) $('#notif-now-ist').textContent = data.now_ist;
    if ($('#pop-notif-now-ist') && data.now_ist) $('#pop-notif-now-ist').textContent = data.now_ist;

    $$('.notif-filter-btn').forEach((btn) => {
      const active = btn.dataset.notifFilter === state.notifFilter;
      const inPop = Boolean(btn.closest('#pop-notif-filters'));
      const padCls = inPop ? 'px-2.5 py-1 text-[11px]' : 'px-3 py-1.5 text-xs';
      btn.className = active
        ? `notif-filter-btn ${padCls} rounded-full font-semibold glass-pill-active transition`
        : `notif-filter-btn ${padCls} rounded-full font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] transition`;
    });
    Motion.ElasticTabs?.syncAll(false);

    const all = data.notifications || [];
    const filtered = all.filter((n) => _notifMatchesFilter(n, state.notifFilter));

    _renderNotifListInto($('#notifications-list'), filtered, false);
    _renderNotifListInto($('#header-notif-popover-list'), filtered, true);
  }

  async function _markAllNotificationsRead() {
    try {
      await api('/api/notifications/read', { method: 'POST', body: { mark_all: true } });
      await refreshAll();
      showToast('All notifications marked read');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function queueClearReadNotifications() {
    const all = state.notifications?.notifications || [];
    const readItems = all.filter((n) => Boolean(n.is_read) && !undoQueue.isPendingKey(`notif_clear`));
    if (readItems.length === 0) {
      showToast('No read notifications to clear', 'info');
      return;
    }
    const snap = _cloneVal(readItems);
    const snapIds = new Set(snap.map((x) => Number(x.id)));
    const applyClear = () => {
      if (state.notifications?.notifications) {
        state.notifications.notifications = state.notifications.notifications.filter((n) => !snapIds.has(Number(n.id)));
      }
    };
    const doRestore = async () => {
      const cur = state.notifications?.notifications || [];
      const existingIds = new Set(cur.map((x) => Number(x.id)));
      const restored = [...cur, ...snap.filter((x) => !existingIds.has(Number(x.id)))].sort((a, b) => Number(b.id) - Number(a.id));
      state.notifications.notifications = restored;
      renderNotificationsScreen();
    };
    applyClear();
    renderNotificationsScreen();

    undoQueue.enqueueDelete({
      id: 'clear_read',
      itemKey: 'notif_clear',
      label: `${snap.length} read notification(s)`,
      snapshot: snap,
      originalIndex: 0,
      reapplyOnRefresh: applyClear,
      restoreFn: doRestore,
      onCommitError: async (err) => { await doRestore(); showToast(err?.message || 'Could not clear notifications', 'error'); },
      commitFn: async () => {
        await api('/api/notifications/clear-read', { method: 'DELETE' });
      },
      keepaliveCommitFn: () => {
        fetch('/api/notifications/clear-read', { method: 'DELETE', credentials: 'same-origin', keepalive: true }).catch(() => {});
      },
      onAfterCommit: async (empty) => {
        if (empty && !$('#app-shell').classList.contains('hidden')) {
          await refreshAll({ fresh: true }).catch(() => {});
        }
      },
    });
  }

  ['#notif-filters', '#pop-notif-filters'].forEach((sel) => {
    $(sel)?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-notif-filter]');
      if (!btn) return;
      state.notifFilter = btn.dataset.notifFilter;
      renderNotificationsScreen();
    });
  });

  $('#notif-mark-all-btn')?.addEventListener('click', _markAllNotificationsRead);
  $('#pop-notif-mark-all-btn')?.addEventListener('click', _markAllNotificationsRead);

  $('#settings-backup-menu-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    Motion.OriginPopover?.openMenu(e.currentTarget, [
      { labelHtml: 'Export Excel Workbook (.xlsx)', onClick: () => triggerDownload('/api/export/excel') },
      { labelHtml: 'Download SQLite Database (.db)', onClick: () => triggerDownload('/api/backup/download') },
    ]);
  });

  // Global HoldToConfirmButton completion dispatcher (1300ms hold -> 10s Undo queue)
  document.addEventListener('fl:hold-confirm', async (e) => {
    const btn = e.detail?.element || e.target;
    if (!btn) return;

    if (btn.id === 'notif-clear-read-btn' || btn.id === 'pop-notif-clear-read-btn') {
      await queueClearReadNotifications();
      return;
    }

    if (btn.id === 'settings-reset-btn') {
      const password = prompt('Enter your current PIN / password to RESET ALL DATA:');
      if (!password) return;
      try {
        await api('/api/settings/reset', { method: 'POST', body: { password } });
        undoQueue.resetAll?.();
        await refreshAll();
        showToast('All data reset to clean defaults');
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }

    const txBtn = btn.closest('[data-delete-tx]');
    if (txBtn) {
      await queueTransactionDelete(Number(txBtn.dataset.deleteTx), txBtn);
      return;
    }

    const resDelBtn = btn.closest('[data-res-delete]');
    if (resDelBtn) {
      const rid = Number(resDelBtn.dataset.resDelete);
      const key = `reserve:${rid}`;
      const list = state.reserves?.reserves || [];
      if (undoQueue.isPendingKey(key) || !list.some((x) => Number(x.id) === rid)) return;
      undoQueue.reserveKey?.(key);

      const rowEl = resDelBtn.closest('[data-undo-key]');
      if (rowEl) await undoQueue.animateItemExit(rowEl);

      const curList = state.reserves?.reserves || [];
      const origIdx = curList.findIndex((x) => Number(x.id) === rid);
      if (origIdx === -1) {
        undoQueue.releaseKey?.(key);
        return;
      }
      const snap = _cloneVal(curList[origIdx]);
      const snapEntries = _cloneVal((state.reserves?.entries || []).filter((en) => Number(en.reserve_id) === rid));
      const resData = { snap, snapEntries };

      const applyResDelete = () => {
        const l = state.reserves?.reserves || [];
        const i = l.findIndex((x) => Number(x.id) === rid);
        if (i >= 0) l.splice(i, 1);
        state.reserves.entries = (state.reserves.entries || []).filter((en) => Number(en.reserve_id) !== rid);
        resData.snapEntries.forEach((en) => {
          if (en.wallet_id) _adjustWalletOptimistic(en.wallet_id, en.entry_type === 'deposit' ? en.amount : -en.amount);
        });
        _recalcReservesSummaryOptimistic();
      };

      const doRestoreRes = async (data, idx) => {
        const entriesToRestore = [...(data.snapEntries || [])];
        const restoredGoal = _cloneVal(data.snap);
        state.reserves.reserves.splice(Math.min(idx, state.reserves.reserves.length), 0, restoredGoal);
        const existingEids = new Set((state.reserves.entries || []).map((x) => Number(x.id)));
        const freshEntries = entriesToRestore.filter((en) => !existingEids.has(Number(en.id))).map(_cloneVal);
        state.reserves.entries = [...freshEntries, ...(state.reserves.entries || [])];
        entriesToRestore.forEach((en) => {
          if (en.wallet_id) _adjustWalletOptimistic(en.wallet_id, en.entry_type === 'deposit' ? -en.amount : en.amount);
        });
        _recalcReservesSummaryOptimistic();
        _reRenderAfterQueueChange();
      };

      applyResDelete();
      _reRenderAfterQueueChange();

      undoQueue.enqueueDelete({
        id: rid,
        itemKey: key,
        label: `goal "${snap.name}"`,
        snapshot: resData,
        originalIndex: origIdx,
        reapplyOnRefresh: applyResDelete,
        restoreFn: doRestoreRes,
        onCommitError: async (err, d, idx) => {
          await doRestoreRes(d, idx);
          showToast(err?.message || 'Could not delete goal', 'error');
        },
        commitFn: async () => { await api(`/api/reserves/${rid}`, { method: 'DELETE' }); },
        keepaliveCommitFn: () => { fetch(`/api/reserves/${rid}`, { method: 'DELETE', credentials: 'same-origin', keepalive: true }).catch(() => {}); },
        onAfterCommit: async (empty) => { if (empty && !$('#app-shell').classList.contains('hidden')) await refreshAll({ fresh: true }).catch(() => {}); },
      });
      return;
    }

    const resEntryBtn = btn.closest('[data-del-res-entry]');
    if (resEntryBtn) {
      const eid = Number(resEntryBtn.dataset.delResEntry);
      const key = `res_entry:${eid}`;
      const list = state.reserves?.entries || [];
      if (undoQueue.isPendingKey(key) || !list.some((x) => Number(x.id) === eid)) return;
      undoQueue.reserveKey?.(key);

      const rowEl = resEntryBtn.closest('[data-undo-key]');
      if (rowEl) await undoQueue.animateItemExit(rowEl);

      const curList = state.reserves?.entries || [];
      const origIdx = curList.findIndex((x) => Number(x.id) === eid);
      if (origIdx === -1) {
        undoQueue.releaseKey?.(key);
        return;
      }
      const snap = _cloneVal(curList[origIdx]);
      const entryState = { snap, appliedDelta: 0 };

      const applyEntryDelete = () => {
        const l = state.reserves?.entries || [];
        const i = l.findIndex((x) => Number(x.id) === eid);
        if (i >= 0) l.splice(i, 1);
        const parent = (state.reserves.reserves || []).find((r) => Number(r.id) === Number(snap.reserve_id));
        if (parent) {
          const reqDelta = snap.entry_type === 'deposit' ? -Number(snap.amount || 0) : Number(snap.amount || 0);
          const beforeAmt = Number(parent.current_amount || 0);
          const nextAmt = round2(Math.max(0, beforeAmt + reqDelta));
          entryState.appliedDelta = round2(nextAmt - beforeAmt);
          parent.current_amount = nextAmt;
          parent.remaining_amount = parent.target_amount > 0 ? round2(Math.max(0, parent.target_amount - parent.current_amount)) : 0;
          parent.progress_pct = parent.target_amount > 0 ? round2((parent.current_amount / parent.target_amount) * 100) : 0;
        }
        if (snap.wallet_id) _adjustWalletOptimistic(snap.wallet_id, snap.entry_type === 'deposit' ? snap.amount : -snap.amount);
        _recalcReservesSummaryOptimistic();
      };

      const doRestoreEntry = async (d, idx) => {
        const s = d.snap;
        const deltaBack = round2(-Number(d.appliedDelta || 0));
        const p = (state.reserves.reserves || []).find((r) => Number(r.id) === Number(s.reserve_id));
        if (p) {
          state.reserves.entries.splice(Math.min(idx, state.reserves.entries.length), 0, _cloneVal(s));
          p.current_amount = round2(Math.max(0, Number(p.current_amount || 0) + deltaBack));
          p.remaining_amount = p.target_amount > 0 ? round2(Math.max(0, p.target_amount - p.current_amount)) : 0;
          p.progress_pct = p.target_amount > 0 ? round2((p.current_amount / p.target_amount) * 100) : 0;
          if (s.wallet_id) _adjustWalletOptimistic(s.wallet_id, s.entry_type === 'deposit' ? -s.amount : s.amount);
        } else if (undoQueue.isPendingKey(`reserve:${s.reserve_id}`)) {
          // Coordinate with pending parent Reserve Goal deletion snapshot
          undoQueue.updateEntry?.(`reserve:${s.reserve_id}`, (parentQueueEntry) => {
            const pData = parentQueueEntry.snapshot;
            if (!pData) return;
            pData.snapEntries = [_cloneVal(s), ...(pData.snapEntries || [])];
            if (pData.snap) {
              pData.snap.current_amount = round2(Math.max(0, Number(pData.snap.current_amount || 0) + deltaBack));
              pData.snap.remaining_amount = pData.snap.target_amount > 0 ? round2(Math.max(0, pData.snap.target_amount - pData.snap.current_amount)) : 0;
              pData.snap.progress_pct = pData.snap.target_amount > 0 ? round2((pData.snap.current_amount / pData.snap.target_amount) * 100) : 0;
            }
          });
        }
        _recalcReservesSummaryOptimistic();
        _reRenderAfterQueueChange();
      };

      applyEntryDelete();
      _reRenderAfterQueueChange();

      undoQueue.enqueueDelete({
        id: eid,
        itemKey: key,
        label: `${snap.reserve_name} (${fmtINR(snap.amount)})`,
        snapshot: entryState,
        originalIndex: origIdx,
        reapplyOnRefresh: applyEntryDelete,
        restoreFn: doRestoreEntry,
        onCommitError: async (err, d, idx) => {
          await doRestoreEntry(d, idx);
          showToast(err?.message || 'Could not delete reserve entry', 'error');
        },
        commitFn: async () => { await api(`/api/reserves/entries/${eid}`, { method: 'DELETE' }); },
        keepaliveCommitFn: () => { fetch(`/api/reserves/entries/${eid}`, { method: 'DELETE', credentials: 'same-origin', keepalive: true }).catch(() => {}); },
        onAfterCommit: async (empty) => { if (empty && !$('#app-shell').classList.contains('hidden')) await refreshAll({ fresh: true }).catch(() => {}); },
      });
      return;
    }

    const billBtn = btn.closest('[data-bill-delete]');
    if (billBtn) {
      const bid = Number(billBtn.dataset.billDelete);
      const key = `bill:${bid}`;
      const list = state.bills?.bills || [];
      if (undoQueue.isPendingKey(key) || !list.some((x) => Number(x.id) === bid)) return;
      undoQueue.reserveKey?.(key);

      const rowEl = billBtn.closest('[data-undo-key]');
      if (rowEl) await undoQueue.animateItemExit(rowEl);

      const curList = state.bills?.bills || [];
      const origIdx = curList.findIndex((x) => Number(x.id) === bid);
      if (origIdx === -1) {
        undoQueue.releaseKey?.(key);
        return;
      }
      const snap = _cloneVal(curList[origIdx]);
      const applyDel = () => {
        const l = state.bills?.bills || [];
        const i = l.findIndex((x) => Number(x.id) === bid);
        if (i >= 0) l.splice(i, 1);
      };
      const doRestore = async (s, idx) => {
        state.bills.bills.splice(Math.min(idx, state.bills.bills.length), 0, _cloneVal(s));
        _reRenderAfterQueueChange();
      };
      applyDel();
      _reRenderAfterQueueChange();

      undoQueue.enqueueDelete({
        id: bid,
        itemKey: key,
        label: `bill "${snap.name}"`,
        snapshot: snap,
        originalIndex: origIdx,
        reapplyOnRefresh: applyDel,
        restoreFn: doRestore,
        onCommitError: async (err, s, idx) => { await doRestore(s, idx); showToast(err?.message || 'Delete failed', 'error'); },
        commitFn: async () => { await api(`/api/bills/${bid}`, { method: 'DELETE' }); },
        keepaliveCommitFn: () => { fetch(`/api/bills/${bid}`, { method: 'DELETE', credentials: 'same-origin', keepalive: true }).catch(() => {}); },
        onAfterCommit: async (empty) => { if (empty && !$('#app-shell').classList.contains('hidden')) await refreshAll({ fresh: true }).catch(() => {}); },
      });
      return;
    }

    const apBtn = btn.closest('[data-autopay-delete]');
    if (apBtn) {
      const aid = Number(apBtn.dataset.autopayDelete);
      const key = `autopay:${aid}`;
      const list = state.autopays?.autopays || [];
      if (undoQueue.isPendingKey(key) || !list.some((x) => Number(x.id) === aid)) return;
      undoQueue.reserveKey?.(key);

      const rowEl = apBtn.closest('[data-undo-key]');
      if (rowEl) await undoQueue.animateItemExit(rowEl);

      const curList = state.autopays?.autopays || [];
      const origIdx = curList.findIndex((x) => Number(x.id) === aid);
      if (origIdx === -1) {
        undoQueue.releaseKey?.(key);
        return;
      }
      const snap = _cloneVal(curList[origIdx]);
      const applyDel = () => {
        const l = state.autopays?.autopays || [];
        const i = l.findIndex((x) => Number(x.id) === aid);
        if (i >= 0) l.splice(i, 1);
      };
      const doRestore = async (s, idx) => {
        state.autopays.autopays.splice(Math.min(idx, state.autopays.autopays.length), 0, _cloneVal(s));
        _reRenderAfterQueueChange();
      };
      applyDel();
      _reRenderAfterQueueChange();

      undoQueue.enqueueDelete({
        id: aid,
        itemKey: key,
        label: `Auto-Pay "${snap.name}"`,
        snapshot: snap,
        originalIndex: origIdx,
        reapplyOnRefresh: applyDel,
        restoreFn: doRestore,
        onCommitError: async (err, s, idx) => { await doRestore(s, idx); showToast(err?.message || 'Delete failed', 'error'); },
        commitFn: async () => { await api(`/api/autopays/${aid}`, { method: 'DELETE' }); },
        keepaliveCommitFn: () => { fetch(`/api/autopays/${aid}`, { method: 'DELETE', credentials: 'same-origin', keepalive: true }).catch(() => {}); },
        onAfterCommit: async (empty) => { if (empty && !$('#app-shell').classList.contains('hidden')) await refreshAll({ fresh: true }).catch(() => {}); },
      });
      return;
    }

    const riBtn = btn.closest('[data-ri-delete]');
    if (riBtn) {
      const rid = Number(riBtn.dataset.riDelete);
      const key = `ri:${rid}`;
      const list = state.recurringIncomes?.recurring_incomes || [];
      if (undoQueue.isPendingKey(key) || !list.some((x) => Number(x.id) === rid)) return;
      undoQueue.reserveKey?.(key);

      const rowEl = riBtn.closest('[data-undo-key]');
      if (rowEl) await undoQueue.animateItemExit(rowEl);

      const curList = state.recurringIncomes?.recurring_incomes || [];
      const origIdx = curList.findIndex((x) => Number(x.id) === rid);
      if (origIdx === -1) {
        undoQueue.releaseKey?.(key);
        return;
      }
      const snap = _cloneVal(curList[origIdx]);
      const applyDel = () => {
        const l = state.recurringIncomes?.recurring_incomes || [];
        const i = l.findIndex((x) => Number(x.id) === rid);
        if (i >= 0) l.splice(i, 1);
      };
      const doRestore = async (s, idx) => {
        state.recurringIncomes.recurring_incomes.splice(Math.min(idx, state.recurringIncomes.recurring_incomes.length), 0, _cloneVal(s));
        _reRenderAfterQueueChange();
      };
      applyDel();
      _reRenderAfterQueueChange();

      undoQueue.enqueueDelete({
        id: rid,
        itemKey: key,
        label: `income "${snap.name}"`,
        snapshot: snap,
        originalIndex: origIdx,
        reapplyOnRefresh: applyDel,
        restoreFn: doRestore,
        onCommitError: async (err, s, idx) => { await doRestore(s, idx); showToast(err?.message || 'Delete failed', 'error'); },
        commitFn: async () => { await api(`/api/recurring-incomes/${rid}`, { method: 'DELETE' }); },
        keepaliveCommitFn: () => { fetch(`/api/recurring-incomes/${rid}`, { method: 'DELETE', credentials: 'same-origin', keepalive: true }).catch(() => {}); },
        onAfterCommit: async (empty) => { if (empty && !$('#app-shell').classList.contains('hidden')) await refreshAll({ fresh: true }).catch(() => {}); },
      });
      return;
    }

    const grpBtn = btn.closest('[data-delete-group]');
    if (grpBtn) {
      const gid = Number(grpBtn.dataset.deleteGroup);
      const key = `group:${gid}`;
      const list = state.meta?.split_groups || [];
      if (undoQueue.isPendingKey(key) || !list.some((x) => Number(x.id) === gid)) return;
      undoQueue.reserveKey?.(key);
      if (state.editingGroupId === gid) state.editingGroupId = null;

      const rowEl = grpBtn.closest('[data-undo-key]');
      if (rowEl) await undoQueue.animateItemExit(rowEl);

      const curList = state.meta?.split_groups || [];
      const origIdx = curList.findIndex((x) => Number(x.id) === gid);
      if (origIdx === -1) {
        undoQueue.releaseKey?.(key);
        return;
      }
      const snap = _cloneVal(curList[origIdx]);
      const applyDel = () => {
        const l = state.meta?.split_groups || [];
        const i = l.findIndex((x) => Number(x.id) === gid);
        if (i >= 0) l.splice(i, 1);
      };
      const doRestore = async (s, idx) => {
        state.meta.split_groups.splice(Math.min(idx, state.meta.split_groups.length), 0, _cloneVal(s));
        _reRenderAfterQueueChange();
      };
      applyDel();
      _reRenderAfterQueueChange();

      undoQueue.enqueueDelete({
        id: gid,
        itemKey: key,
        label: `group "${snap.name}"`,
        snapshot: snap,
        originalIndex: origIdx,
        reapplyOnRefresh: applyDel,
        restoreFn: doRestore,
        onCommitError: async (err, s, idx) => { await doRestore(s, idx); showToast(err?.message || 'Delete failed', 'error'); },
        commitFn: async () => { await api(`/api/groups/${gid}`, { method: 'DELETE' }); },
        keepaliveCommitFn: () => { fetch(`/api/groups/${gid}`, { method: 'DELETE', credentials: 'same-origin', keepalive: true }).catch(() => {}); },
        onAfterCommit: async (empty) => { if (empty && !$('#app-shell').classList.contains('hidden')) await refreshAll({ fresh: true }).catch(() => {}); },
      });
      return;
    }

    const catBtn = btn.closest('[data-delete-cat]');
    if (catBtn) {
      const cid = Number(catBtn.dataset.deleteCat);
      const key = `cat:${cid}`;
      const expInit = state.meta?.categories?.expense || [];
      const incInit = state.meta?.categories?.income || [];
      let kind = expInit.some((x) => Number(x.id) === cid) ? 'expense' : incInit.some((x) => Number(x.id) === cid) ? 'income' : '';
      if (!kind || undoQueue.isPendingKey(key)) return;
      undoQueue.reserveKey?.(key);

      const rowEl = catBtn.closest('[data-undo-key]');
      if (rowEl) await undoQueue.animateItemExit(rowEl);

      const curList = state.meta?.categories?.[kind] || [];
      const origIdx = curList.findIndex((x) => Number(x.id) === cid);
      if (origIdx === -1) {
        undoQueue.releaseKey?.(key);
        return;
      }
      const snap = _cloneVal(curList[origIdx]);
      const applyDel = () => {
        const l = state.meta?.categories?.[kind] || [];
        const i = l.findIndex((x) => Number(x.id) === cid);
        if (i >= 0) l.splice(i, 1);
      };
      const doRestore = async (d, idx) => {
        const target = state.meta?.categories?.[d.kind];
        if (target) target.splice(Math.min(idx, target.length), 0, _cloneVal(d.snap));
        _reRenderAfterQueueChange();
      };
      applyDel();
      _reRenderAfterQueueChange();

      undoQueue.enqueueDelete({
        id: cid,
        itemKey: key,
        label: `category "${snap.name}"`,
        snapshot: { snap, kind },
        originalIndex: origIdx,
        reapplyOnRefresh: applyDel,
        restoreFn: doRestore,
        onCommitError: async (err, d, idx) => { await doRestore(d, idx); showToast(err?.message || 'Delete failed', 'error'); },
        commitFn: async () => { await api(`/api/categories/${cid}`, { method: 'DELETE' }); },
        keepaliveCommitFn: () => { fetch(`/api/categories/${cid}`, { method: 'DELETE', credentials: 'same-origin', keepalive: true }).catch(() => {}); },
        onAfterCommit: async (empty) => { if (empty && !$('#app-shell').classList.contains('hidden')) await refreshAll({ fresh: true }).catch(() => {}); },
      });
    }
  });

  document.addEventListener('click', async (e) => {
    const readBtn = e.target.closest('[data-notif-read]');
    if (!readBtn) return;
    try {
      await api('/api/notifications/read', {
        method: 'POST',
        body: { notification_id: Number(readBtn.dataset.notifRead), mark_all: false },
      });
      await refreshAll();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Export Excel & Backup / Restore / Reset
  function triggerDownload(url) {
    const a = document.createElement('a');
    a.href = url;
    a.download = '';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  $('#sidebar-export-btn').addEventListener('click', () => triggerDownload('/api/export/excel'));
  $('#settings-export-excel-btn').addEventListener('click', () => triggerDownload('/api/export/excel'));
  $('#settings-download-db-btn').addEventListener('click', () => triggerDownload('/api/backup/download'));

  $('#settings-restore-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    if (!confirm(`Restore database from "${file.name}"? Current data will be replaced.`)) {
      e.target.value = '';
      return;
    }
    const fd = new FormData();
    fd.append('file', file);
    try {
      await api('/api/backup/restore', { method: 'POST', body: fd });
      e.target.value = '';
      await refreshAll();
      showToast('Backup restored successfully');
    } catch (err) {
      showToast(err.message, 'error');
      e.target.value = '';
    }
  });

  // Settings Reset handled via 1.3s HoldToConfirmButton inside fl:hold-confirm above

  // Interlinked Navigation Helpers (KPI cards, Wallet cards, Pay Card, Invest quick link)
  document.addEventListener('click', (e) => {
    const payCardBtn = e.target.closest('[data-pay-card]');
    if (payCardBtn) {
      e.stopPropagation();
      const cardId = Number(payCardBtn.dataset.payCard);
      const payAmt = payCardBtn.dataset.payAmount;
      const payKind = payCardBtn.dataset.payKind || 'total';
      const card = state.dashboard?.wallets.find((w) => w.id === cardId);
      const defaultBank = state.meta?.wallets.find((w) => w.wallet_type === 'bank') || state.meta?.wallets[0];
      if (!card || !defaultBank) return;
      state.qaTab = 'transfer';
      renderQuickAddTabs();
      renderTransactionForm($('#qa-form-container'), {
        mode: 'create',
        initialTab: 'transfer',
        prefill: {
          fromVal: `wallet:${defaultBank.id}`,
          toVal: `wallet:${card.id}`,
          amount: payAmt || Math.max(0, -card.balance).toFixed(2),
          note: payKind === 'billed' ? `${card.name} Statement Bill Payment` : `${card.name} Bill Payment`,
        },
        onSuccess: () => refreshAll(),
      });
      $('#qa-form-container').scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }

    const walletCard = e.target.closest('.wallet-card');
    if (walletCard) {
      if (e.target.closest('.money-val') && state.privacyBlur) return;
      openAccountDrawer(Number(walletCard.dataset.walletCard));
      return;
    }

    const drawerTabBtn = e.target.closest('[data-drawer-tab]');
    if (drawerTabBtn) {
      state.drawerTab = drawerTabBtn.dataset.drawerTab || 'details';
      renderAccountDrawer();
      return;
    }

    const kpiNav = e.target.closest('[data-kpi-nav]');
    if (kpiNav) {
      if (e.target.closest('.money-val') && state.privacyBlur) return;
      navigateTo(kpiNav.dataset.kpiNav);
    }
  });

  // -------------------------------------------------------------------------
  // CREDITPROS ACCOUNT & CREDIT CARD SLIDE-OVER DETAIL DRAWER
  // -------------------------------------------------------------------------
  function _buildSparklineSvg(txs, isCard) {
    const pts = (Array.isArray(txs) ? txs : [])
      .slice(0, 12)
      .reverse()
      .map((t) => Number(t.amount || 0))
      .filter((n) => n > 0);
    const series = pts.length >= 2 ? pts : [18, 26, 22, 30, 25, 34];
    const minV = Math.min(...series);
    const maxV = Math.max(...series);
    const span = Math.max(1, maxV - minV);
    const coords = series.map((v, i) => {
      const x = Math.round((i / (series.length - 1)) * 108) + 6;
      const y = Math.round(30 - ((v - minV) / span) * 22);
      return [x, y];
    });
    const dPath = coords.map(([x, y], idx) => `${idx === 0 ? 'M' : 'L'}${x},${y}`).join(' ');
    const [lx, ly] = coords[coords.length - 1];
    const stroke = isCard ? '#98A9C4' : '#10B981';
    return `
      <svg viewBox="0 0 120 38" class="w-28 h-10 shrink-0" aria-hidden="true">
        <path d="${dPath}" fill="none" stroke="${stroke}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" opacity="0.9"/>
        <circle cx="${lx}" cy="${ly}" r="3.5" fill="${stroke}" />
      </svg>`;
  }

  function _drawerTxSignedAmount(t, wid) {
    const amt = Number(t.amount || 0);
    if (t.action_type === 'income' || t.action_type === 'invest_sell') return amt;
    if (t.action_type === 'expense' || t.action_type === 'invest_buy') return -amt;
    if (t.action_type === 'transfer') {
      if (t.to_type === 'wallet' && Number(t.to_id) === wid) return amt;
      if (t.from_type === 'wallet' && Number(t.from_id) === wid) return -amt;
    }
    return 0;
  }

  function _cancelDrawerAnims() {
    const backdrop = $('#account-detail-drawer');
    const panel = $('#acct-drawer-panel');
    try { backdrop?.getAnimations?.().forEach((a) => a.cancel()); } catch (_) {}
    try { panel?.getAnimations?.().forEach((a) => a.cancel()); } catch (_) {}
  }

  let _drawerSeq = 0;
  function closeAccountDrawer(opts = {}) {
    state.drawerWalletId = null;
    state.drawerReqSeq += 1;
    const backdrop = $('#account-detail-drawer');
    const panel = $('#acct-drawer-panel');
    if (!backdrop || backdrop.classList.contains('hidden')) return;

    const seq = ++_drawerSeq;
    const finish = () => {
      if (_drawerSeq !== seq) return;
      _cancelDrawerAnims();
      backdrop.classList.add('hidden');
      backdrop.style.opacity = '';
      if (panel) {
        panel.style.opacity = '';
        panel.style.transform = '';
      }
    };

    if (opts.immediate || Motion.prefersReducedMotion?.()) {
      finish();
      return;
    }
    _cancelDrawerAnims();
    const bAnim = Motion.safeAnimate?.(backdrop, [{ opacity: 1 }, { opacity: 0 }], { duration: 190, easing: 'ease-in', fill: 'forwards' });
    const pAnim = panel
      ? Motion.safeAnimate?.(
          panel,
          [
            { opacity: 1, transform: 'translateX(0)' },
            { opacity: 0, transform: 'translateX(100%)' },
          ],
          { duration: 210, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'forwards' }
        )
      : null;
    if (pAnim) pAnim.onfinish = finish;
    else if (bAnim) bAnim.onfinish = finish;
    else finish();
  }

  async function openAccountDrawer(walletId) {
    const wid = Number(walletId);
    const reqId = ++state.drawerReqSeq;
    const seq = ++_drawerSeq;
    state.drawerWalletId = wid;
    state.drawerTab = 'details';
    state.drawerTxs = [];
    const backdrop = $('#account-detail-drawer');
    const panel = $('#acct-drawer-panel');
    _cancelDrawerAnims();
    backdrop?.classList.remove('hidden');
    if (backdrop && !Motion.prefersReducedMotion?.()) {
      Motion.safeAnimate?.(backdrop, [{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' });
      if (panel) {
        Motion.safeAnimate?.(
          panel,
          [
            { opacity: 0, transform: 'translateX(100%)' },
            { opacity: 1, transform: 'translateX(0)' },
          ],
          { duration: 260, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
        );
      }
    }
    renderAccountDrawer();
    try {
      const txs = await api(`/api/transactions?wallet_id=${encodeURIComponent(wid)}&limit=1000`);
      if (state.drawerReqSeq === reqId && state.drawerWalletId === wid && _drawerSeq === seq) {
        state.drawerTxs = Array.isArray(txs) ? txs : [];
        renderAccountDrawer();
      }
    } catch (_) {}
  }

  function renderAccountDrawer() {
    const wid = Number(state.drawerWalletId);
    const wallets = state.dashboard?.wallets || [];
    const idx = wallets.findIndex((x) => Number(x.id) === wid);
    const w = idx >= 0 ? wallets[idx] : null;
    if (!w) {
      closeAccountDrawer();
      return;
    }
    const isCard = w.wallet_type === 'credit_card';
    const cc = w.credit_card;
    const txs = state.drawerTxs || [];
    const nm = String(w.name || '').toLowerCase();
    const heroGrad = isCard
      ? 'glass-aura-cc'
      : nm.includes('icici')
      ? 'glass-aura-sapphire'
      : nm.includes('sbi')
      ? 'glass-aura-indigo'
      : nm.includes('sbm')
      ? 'glass-aura-ice'
      : 'glass-aura-emerald';

    let heroPrimaryLabel = 'Available Balance';
    let heroPrimaryHtml = moneySpan(w.balance);
    let heroMetaRight = w.wallet_type === 'cash' ? 'Cash Wallet' : 'Bank Account';
    let leftCapLbl = 'Recent Inflow';
    let leftCapVal = round2(txs.reduce((s, t) => { const v = _drawerTxSignedAmount(t, wid); return v > 0 ? s + v : s; }, 0));
    let rightCapLbl = 'Recent Outflow';
    let rightCapVal = round2(txs.reduce((s, t) => { const v = _drawerTxSignedAmount(t, wid); return v < 0 ? s + (-v) : s; }, 0));
    let dateLeft = `${txs.length} recent entries`;
    let dateRight = esc(w.description || 'Active account');

    if (isCard && cc) {
      heroPrimaryLabel = cc.credit_surplus >= 0.01 ? 'Credit Surplus' : 'Total Outstanding';
      heroPrimaryHtml = cc.credit_surplus >= 0.01 ? moneySpan(cc.credit_surplus, 'text-[var(--pos-text)]', true) : moneySpan(cc.total_outstanding);
      heroMetaRight = cc.credit_limit > 0 ? `${cc.utilization_pct.toFixed(1)}% Used` : `Bill ${cc.billing_day}th`;
      leftCapLbl = 'Remaining Limit';
      leftCapVal = round2(cc.available_limit || 0);
      rightCapLbl = 'Billed Due';
      rightCapVal = round2(cc.billed_due || 0);
      dateLeft = cc.due_date ? `Due ${fmtShortDate(cc.due_date)}` : `Bill ${cc.billing_day}th`;
      dateRight = cc.next_bill_date ? `Next Bill ${fmtShortDate(cc.next_bill_date)}` : '';
    }

    const totalCap = Math.max(1, leftCapVal + rightCapVal);
    const leftPct = Math.round((leftCapVal / totalCap) * 100);
    const sparkSvg = _buildSparklineSvg(txs, isCard);

    $('#acct-drawer-hero').innerHTML = `
      <div class="optical-glass-surface wallet-glass-card ${heroGrad} rounded-[20px] p-4 space-y-4">
        <div class="flex items-center justify-between gap-3">
          <div class="flex items-center gap-2.5 min-w-0">
            <span class="w-8 h-8 rounded-full optical-glass-control flex items-center justify-center text-xs font-bold shrink-0">${isCard ? '💳' : '🏦'}</span>
            <div class="min-w-0">
              <div class="text-sm font-bold text-[var(--text-primary)] truncate">${esc(w.name)}</div>
              <div class="text-[11px] text-[var(--text-muted)] truncate">${esc(heroMetaRight)}</div>
            </div>
          </div>
          <button id="acct-drawer-close-btn" type="button" aria-label="Close drawer"
            class="w-8 h-8 rounded-full optical-glass-control hover:bg-[var(--bg-row-hover)] text-[var(--text-primary)] flex items-center justify-center text-xs font-bold shrink-0 transition">✕</button>
        </div>

        <div class="flex items-end justify-between gap-3">
          <div>
            <div class="text-[11px] text-[var(--text-muted)] font-medium">${esc(heroPrimaryLabel)}</div>
            <div class="kpi-figure text-2xl sm:text-3xl font-bold text-[var(--text-primary)] mt-0.5 tabular-nums">${heroPrimaryHtml}</div>
          </div>
          ${sparkSvg}
        </div>

        <div class="space-y-2">
          <div class="flex items-center justify-between text-[11px] text-[var(--text-secondary)] tabular-nums">
            <span>${esc(dateLeft)}</span>
            <span>${dateRight}</span>
          </div>
          <div class="grid grid-cols-2 gap-2">
            <div class="rounded-full optical-glass-control px-3 py-1.5 flex items-center justify-between text-[11px] tabular-nums">
              <span class="inline-flex items-center gap-1.5 text-[var(--text-secondary)]"><span class="w-2 h-2 rounded-full bg-[var(--pos)]"></span>${esc(leftCapLbl)}</span>
              <span class="font-bold text-[var(--text-primary)]">${moneySpan(leftCapVal)}</span>
            </div>
            <div class="rounded-full optical-glass-control px-3 py-1.5 flex items-center justify-between text-[11px] tabular-nums">
              <span class="text-[var(--text-muted)]">${esc(rightCapLbl)}</span>
              <span class="font-bold text-[var(--text-primary)]">${moneySpan(rightCapVal)}</span>
            </div>
          </div>
          <div class="w-full h-1.5 rounded-full bg-[var(--bg-well)] border border-[var(--border-hairline-color)] overflow-hidden">
            <div class="h-full rounded-full bg-[var(--accent)] transition-all duration-300" style="width:${leftPct}%"></div>
          </div>
        </div>
      </div>
    `;

    $('#acct-drawer-close-btn')?.addEventListener('click', closeAccountDrawer);

    const activeTab = state.drawerTab || 'details';
    $$('.drawer-tab-btn').forEach((btn) => {
      const act = btn.dataset.drawerTab === activeTab;
      btn.className = act
        ? 'drawer-tab-btn px-3.5 py-1.5 rounded-full text-xs font-semibold bg-[var(--pill-active-bg)] text-[var(--pill-active-text)] transition'
        : 'drawer-tab-btn px-3.5 py-1.5 rounded-full text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] transition';
    });
    Motion.ElasticTabs?.syncAll(false);

    const bodyEl = $('#acct-drawer-body');
    if (activeTab === 'details') {
      if (isCard && cc) {
        bodyEl.innerHTML = `
          <div class="space-y-2.5 text-xs tabular-nums">
            <div class="glass-subcard rounded-2xl p-3 flex items-center justify-between">
              <span class="text-[var(--text-muted)]">Total Credit Limit</span>
              <span class="font-bold">${cc.credit_limit > 0 ? moneySpan(cc.credit_limit) : 'Not set'}</span>
            </div>
            <div class="glass-subcard rounded-2xl p-3 flex items-center justify-between">
              <span class="text-[var(--text-muted)]">Remaining Available Limit</span>
              <span class="font-bold text-[var(--pos-text)]">${cc.credit_limit > 0 ? moneySpan(cc.available_limit, 'text-[var(--pos-text)]') : 'Not set'}</span>
            </div>
            <div class="glass-subcard rounded-2xl p-3 flex items-center justify-between">
              <span class="text-[var(--text-muted)]">Billed Amount (Statement Due)</span>
              <span class="font-bold ${cc.billed_due > 0 ? 'text-[var(--neg-text)]' : ''}">${moneySpan(cc.billed_due)}</span>
            </div>
            <div class="glass-subcard rounded-2xl p-3 flex items-center justify-between">
              <span class="text-[var(--text-muted)]">Unbilled Amount (Current Cycle)</span>
              <span class="font-bold">${moneySpan(cc.unbilled_amount)}</span>
            </div>
            <div class="glass-subcard rounded-2xl p-3 flex items-center justify-between">
              <span class="text-[var(--text-muted)]">Billing Day &amp; Payment Window</span>
              <span class="font-semibold">${ordinalDay(cc.billing_day)} &middot; ${cc.due_days}d due window</span>
            </div>
            <div class="glass-subcard rounded-2xl p-3 flex items-center justify-between">
              <span class="text-[var(--text-muted)]">Due Status</span>
              <span class="font-semibold ${cc.billed_due > 0 && cc.days_until_due <= 5 ? 'text-[var(--warn-text)]' : ''}">${esc(cc.reminder_text || `Next bill ${fmtShortDate(cc.next_bill_date)}`)}</span>
            </div>
          </div>`;
      } else {
        bodyEl.innerHTML = `
          <div class="space-y-2.5 text-xs tabular-nums">
            <div class="glass-subcard rounded-2xl p-3 flex items-center justify-between">
              <span class="text-[var(--text-muted)]">Current Balance</span>
              <span class="font-bold">${moneySpan(w.balance)}</span>
            </div>
            <div class="glass-subcard rounded-2xl p-3 flex items-center justify-between">
              <span class="text-[var(--text-muted)]">Account Type</span>
              <span class="font-semibold uppercase">${esc(w.wallet_type)}</span>
            </div>
            <div class="glass-subcard rounded-2xl p-3 flex items-center justify-between">
              <span class="text-[var(--text-muted)]">Opening Balance</span>
              <span class="font-semibold">${moneySpan(w.opening_balance || 0)}</span>
            </div>
            <div class="glass-subcard rounded-2xl p-3 flex items-center justify-between gap-3">
              <span class="text-[var(--text-muted)]">Notes</span>
              <span class="font-medium text-right">${esc(w.description || '—')}</span>
            </div>
          </div>`;
      }
    } else if (activeTab === 'timeline') {
      const refY = Number(String(todayISO()).slice(0, 4)) || 2026;
      const mSet = new Set();
      txs.forEach((t) => {
        const dStr = String(t.date || '');
        if (dStr.startsWith(`${refY}-`)) {
          if (!isCard || _drawerTxSignedAmount(t, w.id) > 0) {
            mSet.add(Number(dStr.slice(5, 7)));
          }
        }
      });
      const mNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      bodyEl.innerHTML = `
        <div class="space-y-3">
          <div class="flex items-center justify-between text-xs">
            <span class="font-semibold">${refY} ${isCard ? 'Statement &amp; Payment' : 'Monthly Activity'} Grid</span>
            <span class="text-[var(--text-muted)] tabular-nums">${mSet.size}/12 months${txs.length >= 1000 ? ' (latest 1,000)' : ''}</span>
          </div>
          <div class="grid grid-cols-4 gap-2">
            ${mNames.map((mn, i) => {
              const ok = mSet.has(i + 1);
              return `
                <div class="cp-month-tile">
                  <span class="text-[11px] font-semibold">${mn}</span>
                  <span class="${ok ? 'cp-month-check' : 'cp-month-x'}">${ok ? '✓' : '×'}</span>
                </div>`;
            }).join('')}
          </div>
        </div>`;
    } else {
      const visibleDrawerTxs = txs.filter((t) => !undoQueue.isPendingKey(`tx:${t.id}`));
      bodyEl.innerHTML = visibleDrawerTxs.length === 0
        ? `<div class="py-8 text-center text-xs text-[var(--text-muted)]">No recent transactions for ${esc(w.name)}.</div>`
        : `<div class="space-y-2">
            ${visibleDrawerTxs.slice(0, 15).map((t) => {
              const val = _drawerTxSignedAmount(t, w.id);
              const isCredit = val > 0;
              return `
                <div data-undo-key="tx:${t.id}" class="glass-subcard rounded-2xl p-2 flex items-center justify-between gap-2 text-xs">
                  <div class="min-w-0 pl-1">
                    <div class="font-semibold truncate">${esc(t.category_name || t.action_type)}</div>
                    <div class="text-[11px] text-[var(--text-muted)] truncate">${esc(fmtShortDate(t.date))}${t.note ? ` &middot; ${esc(t.note)}` : ''}</div>
                  </div>
                  <div class="flex items-center gap-2 shrink-0">
                    <div class="font-bold tabular-nums">${moneySpan(val, isCredit ? 'text-[var(--pos-text)]' : 'text-[var(--neg-text)]', true)}</div>
                    ${holdBtnHtml({
                      label: 'Delete',
                      holdLabel: 'Hold...',
                      cls: 'px-2 py-1 rounded-lg glass-btn-rose text-[10px] font-semibold',
                      minWidthCls: 'min-w-[54px]',
                      attrs: `data-delete-tx="${t.id}"`,
                    })}
                  </div>
                </div>`;
            }).join('')}
          </div>`;
    }

    const payAmt = isCard && cc ? (cc.billed_due >= 0.01 ? cc.billed_due : cc.total_outstanding) : 0;
    const payKind = isCard && cc && cc.billed_due >= 0.01 ? 'billed' : 'total';
    $('#acct-drawer-actions').innerHTML = `
      ${isCard && cc && cc.total_outstanding >= 0.01 ? `<button id="acct-drawer-pay-btn" type="button" class="flex-1 px-4 py-2 rounded-full glass-btn-primary text-xs font-semibold">Make a Payment</button>` : ''}
      <button id="acct-drawer-expense-btn" type="button" class="px-4 py-2 rounded-full glass-btn-ghost text-xs font-semibold">Quick Expense</button>
      <button id="acct-drawer-ledger-btn" type="button" class="px-4 py-2 rounded-full glass-btn-ghost text-xs font-semibold">Full Ledger &rarr;</button>
    `;

    $('#acct-drawer-pay-btn')?.addEventListener('click', () => {
      const defaultBank = state.meta?.wallets.find((x) => x.wallet_type === 'bank') || state.meta?.wallets[0];
      closeAccountDrawer();
      if (!defaultBank) return;
      navigateTo('home', { skipScroll: true });
      state.qaTab = 'transfer';
      renderQuickAddTabs();
      renderTransactionForm($('#qa-form-container'), {
        mode: 'create',
        initialTab: 'transfer',
        prefill: {
          fromVal: `wallet:${defaultBank.id}`,
          toVal: `wallet:${w.id}`,
          amount: payAmt.toFixed(2),
          note: payKind === 'billed' ? `${w.name} Statement Bill Payment` : `${w.name} Bill Payment`,
        },
        onSuccess: () => refreshAll(),
      });
      $('#qa-form-container')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });

    $('#acct-drawer-expense-btn')?.addEventListener('click', () => {
      closeAccountDrawer();
      navigateTo('home', { skipScroll: true });
      state.qaTab = 'expense';
      renderQuickAddTabs();
      const paidSel = $('#qa-form-container select[name="paid_by"]');
      if (paidSel) {
        paidSel.value = `wallet:${w.id}`;
        paidSel.dispatchEvent(new Event('change'));
      }
      $('#qa-form-container')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });

    $('#acct-drawer-ledger-btn')?.addEventListener('click', () => {
      const targetId = String(w.id);
      closeAccountDrawer();
      $('#hist-search').value = '';
      $('#hist-filter-wallet').value = targetId;
      $('#hist-filter-action').value = '';
      $('#hist-filter-person').value = '';
      $('#hist-filter-category').value = '';
      $('#hist-splits-only').checked = false;
      navigateTo('history');
    });
  }

  $('#account-detail-drawer')?.addEventListener('click', (e) => {
    if (e.target === $('#account-detail-drawer')) closeAccountDrawer();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('#account-detail-drawer')?.classList.contains('hidden')) {
      closeAccountDrawer();
    }
  });

  $('#rail-theme-btn')?.addEventListener('click', async () => {
    const nextTheme = document.documentElement.classList.contains('dark') ? 'light' : 'dark';
    applyTheme(nextTheme);
    try {
      await api('/api/settings/preferences', { method: 'PATCH', body: { theme: nextTheme } });
    } catch (_) {}
  });

  $('#inv-quick-add-btn')?.addEventListener('click', () => {
    navigateTo('home', { skipScroll: true });
    state.qaTab = 'invest';
    renderQuickAddTabs();
    $('#qa-form-container')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });

  // Periodic 5-min IST Auto-Pay & Notification Sync while app is unlocked & visible (protects Blob quota)
  setInterval(() => {
    if (document.hidden || $('#app-shell').classList.contains('hidden')) return;
    if (undoQueue.hasPending?.()) return;
    const activeEl = document.activeElement;
    const qaBox = $('#qa-form-container');
    const pwForm = $('#change-password-form');
    const hasOpenModal = Array.from(document.querySelectorAll('[id$="-modal"]')).some((m) => !m.classList.contains('hidden'));
    const editingQa = Boolean(qaBox && activeEl && qaBox.contains(activeEl));
    const editingPw = Boolean(pwForm && activeEl && pwForm.contains(activeEl));
    const dirtyQa = Boolean(
      qaBox?.querySelector('.split-toggle')?.checked ||
      (qaBox &&
        Array.from(qaBox.querySelectorAll('input[type="number"], input[type="text"]')).some(
          (el) => (el.value || '').trim() !== (el.defaultValue || '').trim()
        ))
    );
    if (hasOpenModal || editingQa || editingPw || dirtyQa) return;
    refreshAll().catch(() => {});
  }, 300000);

  // Prevent accidental mouse-wheel increments/decrements on focused number/amount inputs
  document.addEventListener(
    'wheel',
    (e) => {
      if (document.activeElement?.tagName === 'INPUT' && document.activeElement.type === 'number') {
        document.activeElement.blur();
      }
    },
    { passive: true }
  );

  // Boot
  initAuth();
})();
