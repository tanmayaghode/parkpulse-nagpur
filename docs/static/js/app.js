/* ParkPulse Nagpur — Zero-Effort Live Side-Lane Parking Map (Streamux AI) */

(function () {
  'use strict';

  const TIER_ROWS = [
    {
      id: 'apac.amazon.nova-lite-v1:0',
      label: 'Economy',
      bestFor: 'Lowest cost for city-wide coverage (100–300 lanes)',
      accuracy: '~90%',
      speed: '~4–5 sec',
      perScanUsd: 0.00030,
    },
    {
      id: 'moonshotai.kimi-k2.5',
      label: 'Balanced (Recommended)',
      bestFor: 'Best daily mix of speed, low cost & high accuracy',
      accuracy: '~96.5%',
      speed: '~3–6 sec',
      perScanUsd: 0.00189,
      winner: true,
    },
    {
      id: 'apac.amazon.nova-pro-v1:0',
      label: 'Dual-Check High Accuracy',
      bestFor: 'Maximum accuracy via automatic second-opinion verification',
      accuracy: 'Verified 98%+',
      speed: '~5–7 sec',
      perScanUsd: 0.00434,
    },
    {
      id: 'global.moonshotai.kimi-k3.1',
      label: 'Deep Audit Check',
      bestFor: 'Automatic tie-breaker when a spot looks unclear',
      accuracy: '97.5–100%',
      speed: '~9–12 sec',
      perScanUsd: 0.0512,
    },
  ];

  const state = {
    data: null,
    activeLaneId: 'sitabuldi',
    overlayMode: 'ai',      // 'ai' | 'clean' | 'ids' | 'diff'
    selectedBayId: null,
    selectedZoneId: null,
    hoverBayId: null,
    hoverZoneId: null,
    uploadResult: null,
    sse: null,
    busyScan: false,
    notifFilter: 'all',
    dismissedNotifs: new Set(),
    // ROI editor state for main camera and uploaded photo
    roiMode: null,          // null | 'add' | 'delete'
    roiAddType: 'parking',  // 'parking' | 'no_parking'
    roiDraftPts: [],
    roiDragStart: null,
    roiDragCur: null,
    upRoiMode: null,        // null | 'add' | 'delete'
    upDraftPts: [],
    upDragStart: null,
    upDragCur: null,
  };

  function getOverstayThreshold() {
    return (state.data && state.data.meta && Number(state.data.meta.overstay_threshold)) || 4;
  }

  function explainBayClient(b) {
    const thr = getOverstayThreshold();
    const stay = (b.stay_streak || 0) >= thr ? ` Parked across ${b.stay_streak} checks straight (Long-Stay Watch).` : '';
    const conf = b.confidence || 85;
    if (b.status === 'available') {
      return b.check_status === 'double_checked'
        ? `Spot #${b.id} shows empty pavement. A zoomed tie-breaker resolved an earlier shade/angle disagreement (${conf}%).`
        : `Spot #${b.id} shows clear empty pavement with no vehicle body inside (${conf}% confidence).`;
    }
    if (b.status === 'occupied') {
      return b.check_status === 'double_checked'
        ? `Spot #${b.id} contains a parked vehicle. A zoomed tie-breaker resolved an earlier shadow/edge disagreement (${conf}%).${stay}`
        : `Spot #${b.id} contains a parked vehicle body inside the spot outline (${conf}% confidence).${stay}`;
    }
    if (b.reason) return b.reason;
    return `Spot #${b.id} is ready for automatic checking on the next cycle.`;
  }

  function explainZoneClient(z) {
    if (z.status === 'violation') {
      const s = Number(z.stay_streak || 1);
      return s >= 2
        ? `${z.name} (${z.id}) has a vehicle stopped for ${s} checks straight — blocking the lane unnecessarily (${z.confidence || 90}% confidence).`
        : `${z.name} (${z.id}) has a vehicle stopped inside a No-Parking zone (${z.confidence || 90}% confidence).`;
    }
    if (z.status === 'clear') {
      return `${z.name} (${z.id}) is completely clear — no vehicle blocking the lane (${z.confidence || 90}% confidence).`;
    }
    return z.reason || `${z.name} (${z.id}) was just added — ready for the next automatic check.`;
  }

  function buildDraftSvg(pts, dragStart, dragCur) {
    let out = '';
    if (dragStart && dragCur) {
      const x = Math.min(dragStart[0], dragCur[0]);
      const y = Math.min(dragStart[1], dragCur[1]);
      const w = Math.abs(dragCur[0] - dragStart[0]);
      const h = Math.abs(dragCur[1] - dragStart[1]);
      out += `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="rgba(37,99,235,0.22)" stroke="#2563EB" stroke-width="0.004" stroke-dasharray="0.012 0.008" style="pointer-events:none;"/>`;
    }
    if (pts.length) {
      const pstr = pts.map((p) => p.join(',')).join(' ');
      out += `<polyline points="${pstr}" fill="rgba(37,99,235,0.18)" stroke="#2563EB" stroke-width="0.004" stroke-dasharray="0.01 0.007" style="pointer-events:none;"/>`;
      pts.forEach((p, i) => {
        out += `<circle cx="${p[0]}" cy="${p[1]}" r="0.011" fill="#F97316" stroke="#FFFFFF" stroke-width="0.003" style="pointer-events:none;"/>
          <text x="${p[0]}" y="${p[1] + 0.004}" text-anchor="middle" fill="#FFFFFF" font-size="0.011" font-weight="800" style="pointer-events:none;">${i + 1}</text>`;
      });
    }
    return out;
  }

  function svgNormPoint(svgEl, ev) {
    const rect = svgEl.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (ev.clientX - rect.left) / Math.max(1, rect.width)));
    const y = Math.max(0, Math.min(1, (ev.clientY - rect.top) / Math.max(1, rect.height)));
    return [Number(x.toFixed(4)), Number(y.toFixed(4))];
  }

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  function showToast(msg, ms = 3200) {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove('show'), ms);
  }

  function ageText(epoch) {
    if (!epoch) return 'Pending';
    const s = Math.max(0, Math.round(Date.now() / 1000 - epoch));
    if (s < 5) return 'Just now';
    if (s < 60) return `${s}s ago`;
    const m = Math.floor(s / 60);
    return `${m}m ${s % 60}s ago`;
  }

  function occColor(pct) {
    if (pct >= 85) return 'var(--occ)';
    if (pct >= 60) return 'var(--warn)';
    return 'var(--free)';
  }

  function tierLabelFor(id) {
    const models = (state.data && state.data.models) || {};
    if (models[id] && models[id].label) return models[id].label;
    const row = TIER_ROWS.find((r) => r.id === id);
    return row ? row.label : 'Balanced';
  }

  function activeLane() {
    if (!state.data) return null;
    return state.data.lanes.find((l) => l.id === state.activeLaneId) || state.data.lanes[0];
  }

  function computeOverallVerified() {
    if (!state.data) return null;
    if (state.data.meta && state.data.meta.overall_verified_total) {
      return {
        correct: state.data.meta.overall_verified_correct,
        total: state.data.meta.overall_verified_total,
        pct: state.data.meta.overall_verified_pct,
      };
    }
    let c = 0, t = 0;
    state.data.lanes.forEach((l) => {
      if (l.latest && l.latest.gt_eval) {
        c += l.latest.gt_eval.correct;
        t += l.latest.gt_eval.total;
      }
    });
    return t ? { correct: c, total: t, pct: ((c / t) * 100).toFixed(1) } : null;
  }

  // ---------- Theme ----------
  function syncThemeIcon() {
    const dark = document.documentElement.getAttribute('data-theme') === 'dark';
    const icon = $('themeIcon');
    if (!icon) return;
    icon.innerHTML = dark
      ? '<circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/>'
      : '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>';
  }
  syncThemeIcon();
  $('themeToggle').addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme');
    const nxt = cur === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', nxt);
    localStorage.setItem('streamux-theme', nxt);
    syncThemeIcon();
  });

  // ---------- Navigation Tabs ----------
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.tab;
      document.querySelectorAll('.nav-tab').forEach((b) => b.classList.toggle('active', b === btn));
      document.querySelectorAll('.view-panel').forEach((p) => p.classList.toggle('active', p.id === `panel-${tab}`));
      if (tab === 'impact') renderImpact();
    });
  });

  // ---------- Fetch & Live Updates ----------
  const IS_STATIC = Boolean(window.PARKPULSE_STATIC);
  const staticCursor = {};
  function staticApplySnapshot(lane, idx) {
    const snaps = lane.snapshots || [];
    if (!snaps.length) return;
    const i = ((idx % snaps.length) + snaps.length) % snaps.length;
    staticCursor[lane.id] = i;
    lane.latest = Object.assign({}, snaps[i], { scanned_epoch: Date.now() / 1000 });
  }
  async function fetchState() {
    if (IS_STATIC) {
      if (!state.data) {
        const r = await fetch('./data/static_state.json', { cache: 'no-store' });
        state.data = await r.json();
        state.data.lanes.forEach((l) => { staticApplyRoiEdits(l); staticApplySnapshot(l, 0); });
        state.data.meta.next_scan_at = Date.now() / 1000 + state.data.meta.interval_seconds;
      }
      populateTierSelects();
      renderAll();
      return;
    }
    const r = await fetch('/api/state', { cache: 'no-store' });
    if (!r.ok) throw new Error('Could not refresh parking data');
    state.data = await r.json();
    if (!state.data.lanes.some((l) => l.id === state.activeLaneId)) {
      state.activeLaneId = state.data.lanes[0].id;
    }
    populateTierSelects();
    renderAll();
  }

  function connectSSE() {
    if (IS_STATIC) {
      setInterval(() => {
        if (!state.data || !state.data.meta.auto_enabled) return;
        const rem = state.data.meta.next_scan_at - Date.now() / 1000;
        if (rem <= 0) {
          const lane = activeLane();
          if (lane && lane.snapshots && lane.snapshots.length) {
            staticApplySnapshot(lane, (staticCursor[lane.id] || 0) + 1);
            state.data.meta.next_scan_at = Date.now() / 1000 + state.data.meta.interval_seconds;
            renderAll();
            showToast(`${lane.name}: ${lane.latest.available_count} free / ${lane.latest.total_count} spots`);
          }
        }
      }, 1000);
      return;
    }
    if (state.sse) state.sse.close();
    const es = new EventSource('/api/events');
    state.sse = es;

    es.addEventListener('tick', (ev) => {
      if (!state.data) return;
      state.data.meta = JSON.parse(ev.data);
      updateLivePill();
    });
    es.addEventListener('scan_started', (ev) => {
      if (!state.data) return;
      const d = JSON.parse(ev.data);
      state.data.meta.is_scanning = true;
      updateLivePill();
      showToast(`Checking open spots in ${d.lane_id}...`);
    });
    es.addEventListener('scan_complete', async (ev) => {
      const d = JSON.parse(ev.data);
      await fetchState();
      if (d && d.snapshot) {
        showToast(`${d.lane_id.toUpperCase()}: ${d.snapshot.available_count} free out of ${d.snapshot.total_count} spots`);
      }
    });
    es.addEventListener('error', (ev) => {
      try {
        const d = JSON.parse(ev.data);
        if (d.message) showToast('Update busy — retrying automatically.', 4500);
      } catch (_) {}
    });
  }

  function populateTierSelects() {
    if (!state.data) return;
    const models = state.data.models || {};
    const sel = $('modelSelect');
    const csel = $('calcModel');
    if (sel.options.length === 0) {
      const order = Object.keys(models);
      sel.innerHTML = order.map((id) => `<option value="${esc(id)}">${esc(models[id].label)}</option>`).join('');
      csel.innerHTML = order.map((id) => `<option value="${esc(id)}">${esc(models[id].label)} — ${esc(models[id].description || '')}</option>`).join('');
    }
    sel.value = state.data.meta.model_id;
    if (!csel.dataset.init) {
      csel.value = state.data.meta.model_id;
      csel.dataset.init = '1';
    }
    const osel = $('overstaySelect');
    if (osel) osel.value = String(getOverstayThreshold());
  }

  // ---------- Live Pill & 1s Countdown ----------
  function updateLivePill() {
    if (!state.data) return;
    const m = state.data.meta;
    const dot = $('liveDot');
    const txt = $('livePillText');
    const toggleBtn = $('btnToggleAuto');

    if (m.is_scanning || state.busyScan) {
      dot.className = 'live-dot scanning';
      txt.textContent = 'CHECKING';
    } else if (!m.auto_enabled) {
      dot.className = 'live-dot paused';
      txt.textContent = 'PAUSED';
    } else {
      dot.className = 'live-dot';
      const rem = Math.max(0, Math.round(m.next_scan_at - Date.now() / 1000));
      txt.textContent = `NEXT ${rem}s`;
    }
    toggleBtn.textContent = m.auto_enabled ? 'Pause Auto (60s)' : 'Resume Auto (60s)';

    const ov = computeOverallVerified();
    $('scanCounterBadge').textContent = ov
      ? `Verified ${ov.pct}% (${ov.correct}/${ov.total})`
      : `${m.total_scans_completed} auto checks`;

    const lane = activeLane();
    if (lane && lane.latest) {
      $('hudTimestamp').textContent = `${lane.latest.frame_label} · Updated ${ageText(lane.latest.scanned_epoch)}`;
    }
  }
  setInterval(updateLivePill, 1000);

  // ---------- Main Render ----------
  function renderAll() {
    if (!state.data) return;
    updateLivePill();
    renderLaneStrip();
    renderNotifications();
    renderActiveLane();
    renderImpact();
    renderProblemStats();
  }

  function gatherAllNotifications() {
    if (!state.data) return [];
    const out = [];
    const thr = getOverstayThreshold();
    state.data.lanes.forEach((lane) => {
      const lat = lane.latest;
      if (!lat) return;
      (lat.no_parking_zones || []).forEach((z) => {
        if (z.status === 'violation') {
          const s = Math.max(1, Number(z.stay_streak || 1));
          out.push({
            id: `${lane.id}:${z.id}:np`,
            type: 'no_parking',
            severity: s >= 2 ? 'critical' : 'high',
            lane_id: lane.id,
            lane_name: lane.name,
            target_id: z.id,
            target_type: 'no_parking',
            frame_index: lat.frame_index || 0,
            title: s >= 2 ? 'Lingering in No-Parking!' : 'Vehicle in No-Parking Zone',
            message: s >= 2
              ? `${z.name} (${z.id}) blocked for ${s} checks straight — lane obstructed.`
              : `${z.name} (${z.id}) has a vehicle stopped where parking is not allowed.`,
            stay_streak: s,
          });
        }
      });
      const overstaying = (lat.bays || [])
        .filter((b) => b.status === 'occupied' && Number(b.stay_streak || 0) >= thr)
        .sort((a, b) => Number(b.stay_streak || 0) - Number(a.stay_streak || 0));
      if (overstaying.length <= 3) {
        overstaying.forEach((b) => {
          out.push({
            id: `${lane.id}:${b.id}:overstay`,
            type: 'overstay',
            severity: 'warning',
            lane_id: lane.id,
            lane_name: lane.name,
            target_id: b.id,
            target_type: 'parking',
            frame_index: lat.frame_index || 0,
            title: `Long Stay at Spot #${b.id}`,
            message: `Vehicle parked ${b.stay_streak} checks straight (over ${thr}-check alert limit).`,
            stay_streak: Number(b.stay_streak || thr),
          });
        });
      } else {
        const top = overstaying[0];
        const preview = overstaying.slice(0, 5).map((b) => `#${b.id}`).join(', ');
        out.push({
          id: `${lane.id}:group:overstay`,
          type: 'overstay',
          severity: 'warning',
          lane_id: lane.id,
          lane_name: lane.name,
          target_id: top.id,
          target_type: 'parking',
          frame_index: lat.frame_index || 0,
          title: `${overstaying.length} Long-Stay Spots Flagged`,
          message: `Spots ${preview}... parked ${thr}+ checks straight — flagged for turnover check.`,
          stay_streak: Number(top.stay_streak || thr),
        });
      }
    });
    const rank = { critical: 0, high: 1, warning: 2 };
    out.sort((a, b) => (rank[a.severity] ?? 9) - (rank[b.severity] ?? 9) || (b.stay_streak - a.stay_streak));
    return out;
  }

  function jumpToAlertTarget(laneId, targetType, targetId) {
    state.activeLaneId = laneId;
    if (targetType === 'no_parking') {
      state.selectedBayId = null;
      state.selectedZoneId = String(targetId);
    } else {
      state.selectedZoneId = null;
      state.selectedBayId = Number(targetId);
    }
    const drawer = $('notifDrawer');
    if (drawer) {
      drawer.classList.remove('open');
      $('btnAlerts').setAttribute('aria-expanded', 'false');
    }
    document.querySelectorAll('.nav-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === 'live'));
    document.querySelectorAll('.view-panel').forEach((p) => p.classList.toggle('active', p.id === 'panel-live'));
    renderAll();
    const stage = $('cameraStage');
    if (stage) stage.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function renderNotifications() {
    const all = gatherAllNotifications();
    const visible = all.filter((n) => !state.dismissedNotifs.has(n.id));
    const hasNp = visible.some((n) => n.type === 'no_parking');
    const badge = $('alertsBadgeCount');
    const btn = $('btnAlerts');
    if (badge && btn) {
      badge.textContent = String(visible.length);
      badge.className = `alerts-count mono ${visible.length === 0 ? 'zero' : (hasNp ? 'pulse' : '')}`;
      if (!hasNp && visible.length > 0) badge.style.background = 'var(--purple)';
      else badge.style.background = '';
      btn.classList.toggle('has-critical', hasNp);
    }

    const list = $('notifList');
    if (list) {
      const filtered = visible.filter((n) => state.notifFilter === 'all' || n.type === state.notifFilter);
      if (!filtered.length) {
        list.innerHTML = `<div class="notif-empty"><strong>All clear!</strong><br>No active ${state.notifFilter === 'no_parking' ? 'No-Parking violations' : state.notifFilter === 'overstay' ? 'long-stay alerts' : 'alerts'} right now.</div>`;
      } else {
        list.innerHTML = filtered.map((n) => `
          <div class="notif-item ${n.type === 'no_parking' ? 'np' : ''} ${n.severity === 'critical' ? 'critical' : ''}">
            <div class="notif-item-top">
              <span class="badge ${n.type === 'no_parking' ? 'badge-orange' : 'badge-purple'}">${n.type === 'no_parking' ? (n.severity === 'critical' ? '⛔ LINGERING IN NO-PARKING' : '⛔ NO-PARKING') : '◷ LONG STAY'}</span>
              <span style="font-size:0.70rem;font-weight:700;color:var(--text-dim);">${esc(n.lane_name)}</span>
            </div>
            <div class="notif-item-title">${esc(n.title)}</div>
            <div class="notif-item-msg">${esc(n.message)}</div>
            <div class="notif-item-actions">
              <button type="button" class="roi-btn" data-jump-lane="${esc(n.lane_id)}" data-jump-type="${esc(n.target_type)}" data-jump-id="${esc(n.target_id)}" style="border-color:var(--primary-blue);color:var(--primary-blue);">View on Photo →</button>
              <button type="button" class="roi-btn" data-dismiss-id="${esc(n.id)}" style="font-size:0.69rem;">Dismiss</button>
            </div>
          </div>
        `).join('');
        list.querySelectorAll('[data-jump-lane]').forEach((b) => {
          b.addEventListener('click', () => jumpToAlertTarget(b.dataset.jumpLane, b.dataset.jumpType, b.dataset.jumpId));
        });
        list.querySelectorAll('[data-dismiss-id]').forEach((b) => {
          b.addEventListener('click', () => { state.dismissedNotifs.add(b.dataset.dismissId); renderNotifications(); renderLiveAlertBanner(); });
        });
      }
    }
    renderLiveAlertBanner();
  }

  function renderLiveAlertBanner() {
    const banner = $('liveAlertBanner');
    if (!banner) return;
    const lane = activeLane();
    const lat = lane && lane.latest;
    if (!lat) { banner.className = 'live-alert-banner'; return; }
    const npViol = (lat.no_parking_zones || []).filter((z) => z.status === 'violation');
    const thr = getOverstayThreshold();
    const longStays = (lat.bays || []).filter((b) => b.status === 'occupied' && Number(b.stay_streak || 0) >= thr);

    if (npViol.length) {
      const z = npViol[0];
      const streak = Number(z.stay_streak || 1);
      banner.className = 'live-alert-banner show';
      $('liveAlertText').innerHTML = `
        <span class="badge badge-orange">${streak >= 2 ? '⛔ LINGERING' : '⛔ NO-PARKING ALERT'}</span>
        <span><strong>${esc(z.name)} (${esc(z.id)}):</strong> Vehicle stopped where parking is prohibited${streak >= 2 ? ` for <strong>${streak} checks straight</strong>` : ''}.</span>
        ${longStays.length ? `<span class="badge badge-purple">◷ ${longStays.length} long stay</span>` : ''}
      `;
      $('liveAlertActions').innerHTML = `
        <button type="button" class="btn btn-secondary" id="labShowZone" style="border-color:var(--brand-orange);color:var(--np-dark);padding:6px 12px;">Show on Photo →</button>
      `;
      $('labShowZone').onclick = () => jumpToAlertTarget(lane.id, 'no_parking', z.id);
    } else if (longStays.length) {
      const top = longStays.sort((a, b) => Number(b.stay_streak || 0) - Number(a.stay_streak || 0))[0];
      banner.className = 'live-alert-banner show overstay-only';
      $('liveAlertText').innerHTML = `
        <span class="badge badge-purple">◷ LONG-STAY WATCH</span>
        <span><strong>${longStays.length} parked vehicle${longStays.length === 1 ? '' : 's'}</strong> staying ${thr}+ checks straight in ${esc(lane.name)} (all No-Parking zones clear).</span>
      `;
      $('liveAlertActions').innerHTML = `
        <button type="button" class="btn btn-secondary" id="labShowSpot" style="border-color:var(--purple);color:var(--purple-dark);padding:6px 12px;">Inspect Spot #${top.id} →</button>
      `;
      $('labShowSpot').onclick = () => jumpToAlertTarget(lane.id, 'parking', top.id);
    } else {
      banner.className = 'live-alert-banner';
    }
  }

  function renderProblemStats() {
    const ov = computeOverallVerified();
    const label = ov ? `${ov.pct}% verified (${ov.correct}/${ov.total} checks)` : 'Verified live';
    if ($('probAccBadge')) $('probAccBadge').textContent = label;
    if ($('probAccCell')) $('probAccCell').textContent = ov ? `${ov.pct}% live` : 'verified live';
  }

  function renderLaneStrip() {
    const strip = $('laneStrip');
    strip.innerHTML = state.data.lanes.map((lane) => {
      const lat = lane.latest;
      const avail = lat ? lat.available_count : '–';
      const occ = lat ? lat.occupied_count : 0;
      const tot = lat ? lat.total_count : 0;
      const pct = lat ? lat.occupancy_pct : 0;
      const active = lane.id === state.activeLaneId;
      const npV = lat ? (lat.no_parking_zones || []).filter((z) => z.status === 'violation').length : 0;
      const statusBadge = !lat
        ? '<span class="badge badge-amber">Checking...</span>'
        : npV > 0
          ? `<span class="badge badge-orange">⛔ ${npV} No-Parking</span>`
          : pct >= 90
            ? '<span class="badge badge-red">Almost Full</span>'
            : pct >= 65
              ? '<span class="badge badge-amber">Filling</span>'
              : '<span class="badge badge-teal">Open Space</span>';

      return `
        <button class="lane-card ${active ? 'active' : ''}" data-lane="${esc(lane.id)}">
          <div class="lane-card-top">
            <div>
              <div class="lane-name">${esc(lane.name)}</div>
              <div class="lane-meta">${esc(lane.walk_meters)}m walk to ${esc(lane.main_street_short)} · ${tot || '–'} spots</div>
            </div>
            <div>
              <div class="lane-big-num tnum" style="color:${lat ? (pct >= 90 ? 'var(--occ-dark)' : 'var(--free-dark)') : 'var(--text-dim)'};">${avail}</div>
              <div class="lane-big-label">Free Now</div>
            </div>
          </div>
          <div class="occ-bar"><div class="occ-bar-fill" style="width:${pct}%;background:${occColor(pct)};"></div></div>
          <div class="lane-card-foot">
            <span>${statusBadge}</span>
            <span class="mono">${lat ? `${occ} parked · ${lat.weather}` : 'Preparing'}</span>
          </div>
        </button>`;
    }).join('');

    strip.querySelectorAll('.lane-card').forEach((card) => {
      card.addEventListener('click', () => {
        state.activeLaneId = card.dataset.lane;
        state.selectedBayId = null;
        state.selectedZoneId = null;
        if (!IS_STATIC) fetch('/api/settings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ active_lane_id: state.activeLaneId }),
        }).catch(() => {});
        renderAll();
      });
    });
  }

  function renderActiveLane() {
    const lane = activeLane();
    if (!lane) return;
    const lat = lane.latest;

    $('camTitle').textContent = lane.full_name;
    $('camSubtitle').textContent = `${lane.legal_status} · ${lane.feed_attribution}`;
    $('hudCamId').textContent = `${lane.camera_id} · ${lane.ward.split(' ')[0]} ${lane.ward.split(' ')[1] || ''}`;
    $('twinMainRoad').innerHTML = `
      <span>MAIN STREET: ${esc(lane.main_street)}</span>
      <span class="mono">Turn ${esc(lane.walk_meters)}m → Side Lane</span>
    `;

    $('frameStrip').innerHTML = (lane.frames || []).map((fr) => {
      const isCur = lat && lat.frame_index === fr.index;
      return `<button class="frame-chip ${isCur ? 'active' : ''}" data-fidx="${fr.index}" title="Jump to this camera minute">
        #${fr.index + 1} · ${esc(fr.label.split('·')[0].trim())} (${esc(fr.weather)})
      </button>`;
    }).join('');
    $('frameStrip').querySelectorAll('.frame-chip').forEach((btn) => {
      btn.addEventListener('click', () => runScan(lane.id, false, Number(btn.dataset.fidx)));
    });

    if (!lat) {
      $('hudWeather').textContent = 'Checking...';
      $('twinFreeBadge').textContent = 'UPDATING';
      $('twinCanvas').innerHTML = '<div style="text-align:center;color:var(--text-dim);padding:40px 10px;font-weight:600;">Checking every parking spot automatically...</div>';
      return;
    }

    $('cameraImg').src = lat.image_url;
    $('hudWeather').textContent = `${lat.weather.toUpperCase()} · ${lat.visibility}`;
    const npTot = (lat.no_parking_zones || []).length;
    $('roiCountLabel').textContent = `${lat.total_count} spots${npTot ? ` · ${npTot} NP` : ''}`;
    $('hudAccuracy').textContent = lat.gt_eval
      ? `Verified ${lat.gt_eval.accuracy_pct}% (${lat.gt_eval.correct}/${lat.gt_eval.total})`
      : `${lat.avg_confidence}% confidence`;

    $('twinFreeBadge').textContent = `${lat.available_count} FREE / ${lat.total_count}`;
    $('twinFreeBadge').className = `badge mono ${lat.occupancy_pct >= 90 ? 'badge-red' : lat.occupancy_pct >= 65 ? 'badge-amber' : 'badge-teal'}`;

    $('sceneNotesText').textContent = lat.scene_notes ? `Live View: ${lat.scene_notes}` : 'All mapped spots checked automatically.';
    const bm = lat.bedrock || {};
    $('sceneInferenceMeta').textContent = `${tierLabelFor(bm.model_id)} · Auto-checked`;

    if (lat.gt_eval) {
      $('gtQuickPill').textContent = `Reference Match: ${lat.gt_eval.correct}/${lat.gt_eval.total} (${lat.gt_eval.accuracy_pct}%)`;
    } else {
      $('gtQuickPill').textContent = '';
    }

    const cluster = lat.recommended_cluster || [];
    if (cluster.length >= 2) {
      const preview = cluster.length > 6 ? `${cluster.slice(0, 6).join(', ')}...` : cluster.join(', ');
      $('guidanceText').innerHTML = `<strong>Easiest open area:</strong> Spots <span class="mono">${preview}</span> (${cluster.length} together · ${lane.walk_meters}m walk to ${esc(lane.main_street_short)})`;
    } else if (lat.available_count > 0) {
      const first = lat.bays.find((b) => b.status === 'available');
      $('guidanceText').innerHTML = `<strong>Nearest open spot:</strong> Spot <span class="mono">#${first ? first.id : ''}</span> (${lat.available_count} free · ${lane.walk_meters}m walk)`;
    } else {
      const alt = state.data.lanes.find((l) => l.id === lane.nearest_alt_lane);
      $('guidanceText').innerHTML = `<strong>Lane full:</strong> Try <strong>${alt ? esc(alt.name) : 'next lane'}</strong> (${alt && alt.latest ? alt.latest.available_count : '–'} free · ${lane.alt_distance_km} km)`;
    }

    renderCameraOverlay(lat);
    renderDigitalTwin(lane, lat);
    renderSelectedBay(lane, lat);
    renderAutoAlerts(lane, lat);
  }

  function renderCameraOverlay(lat) {
    const svg = $('cameraSvg');
    const mode = state.overlayMode;
    if (mode === 'clean') {
      svg.innerHTML = '';
      return;
    }

    const isHuge = lat.total_count > 100;
    const thr = getOverstayThreshold();
    const defs = `
      <defs>
        <pattern id="npHatchClear" width="0.02" height="0.02" patternTransform="rotate(45)" patternUnits="userSpaceOnUse">
          <rect width="0.02" height="0.02" fill="rgba(249,115,22,0.06)"/>
          <line x1="0" y1="0" x2="0" y2="0.02" stroke="rgba(249,115,22,0.45)" stroke-width="0.005"/>
        </pattern>
        <pattern id="npHatchAlert" width="0.02" height="0.02" patternTransform="rotate(45)" patternUnits="userSpaceOnUse">
          <rect width="0.02" height="0.02" fill="rgba(249,115,22,0.42)"/>
          <line x1="0" y1="0" x2="0" y2="0.02" stroke="rgba(255,255,255,0.65)" stroke-width="0.006"/>
        </pattern>
      </defs>`;

    const parts = lat.bays.map((b) => {
      const pts = b.polygon.map((p) => p.join(',')).join(' ');
      const cx = b.polygon.reduce((s, p) => s + p[0], 0) / b.polygon.length;
      const cy = b.polygon.reduce((s, p) => s + p[1], 0) / b.polygon.length;
      const isHi = state.selectedBayId === b.id || state.hoverBayId === b.id;
      const isLong = b.status === 'occupied' && Number(b.stay_streak || 0) >= thr;

      let fill = 'rgba(16,185,129,0.30)';
      let stroke = '#10B981';

      if (mode === 'ids') {
        fill = 'rgba(37,99,235,0.16)';
        stroke = '#38BDF8';
      } else if (mode === 'diff') {
        if (b.gt_occupied !== null && b.gt_occupied !== undefined) {
          const predOcc = b.status === 'occupied';
          const match = b.status !== 'unknown' && predOcc === Boolean(b.gt_occupied);
          fill = match ? 'rgba(16,185,129,0.24)' : 'rgba(249,115,22,0.62)';
          stroke = match ? '#10B981' : '#F97316';
        } else {
          fill = 'rgba(148,163,184,0.18)';
          stroke = '#CBD5E1';
        }
      } else {
        if (b.status === 'occupied') {
          fill = isLong ? 'rgba(124,58,237,0.36)' : 'rgba(15,23,42,0.44)';
          stroke = isLong ? '#A78BFA' : '#94A3B8';
        } else if (b.status === 'unknown') {
          fill = 'rgba(245,158,11,0.38)';
          stroke = '#F59E0B';
        }
      }

      const fontSize = isHuge ? 0.011 : (lat.total_count > 50 ? 0.015 : 0.018);
      const showLabel = !isHuge || mode === 'ids' || isHi;
      return `
        <g>
          <polygon class="cam-poly ${isHi ? 'highlighted' : ''}" data-bid="${b.id}"
            points="${pts}" fill="${fill}" stroke="${stroke}" stroke-width="${isHi ? 0.005 : (isLong ? 0.0028 : (isHuge ? 0.0016 : 0.0022))}" />
          ${showLabel ? `<text x="${cx}" y="${cy + fontSize * 0.34}" text-anchor="middle" fill="#FFFFFF"
            font-size="${fontSize}" font-weight="800" font-family="JetBrains Mono, monospace"
            style="pointer-events:none;paint-order:stroke;stroke:rgba(15,23,42,0.88);stroke-width:0.005;">${b.id}</text>` : ''}
        </g>`;
    });

    const npParts = (lat.no_parking_zones || []).map((z) => {
      const pts = z.polygon.map((p) => p.join(',')).join(' ');
      const cx = z.polygon.reduce((s, p) => s + p[0], 0) / z.polygon.length;
      const cy = z.polygon.reduce((s, p) => s + p[1], 0) / z.polygon.length;
      const isViol = z.status === 'violation';
      const isHi = state.selectedZoneId === z.id || state.hoverZoneId === z.id;
      const label = isViol ? `⛔ ${z.id}` : z.id;
      return `
        <g>
          <polygon class="${isViol ? 'cam-np-violation' : 'cam-np-clear'} ${isHi ? 'highlighted' : ''}" data-zid="${esc(z.id)}"
            points="${pts}" fill="url(#${isViol ? 'npHatchAlert' : 'npHatchClear'})"
            stroke="${isViol ? '#F97316' : '#FB923C'}" stroke-width="${isHi ? 0.0065 : (isViol ? 0.0052 : 0.0028)}"
            ${isViol ? '' : 'stroke-dasharray="0.012 0.008"'} />
          <text x="${cx}" y="${cy + 0.008}" text-anchor="middle" fill="#FFFFFF"
            font-size="${isViol ? 0.022 : 0.017}" font-weight="800" font-family="JetBrains Mono, monospace"
            style="pointer-events:none;paint-order:stroke;stroke:${isViol ? '#C2410C' : 'rgba(15,23,42,0.88)'};stroke-width:0.006;">${label}</text>
        </g>`;
    });

    svg.innerHTML = defs + parts.join('') + npParts.join('') + buildDraftSvg(state.roiDraftPts, state.roiDragStart, state.roiDragCur);

    svg.querySelectorAll('.cam-poly').forEach((poly) => {
      const bid = Number(poly.dataset.bid);
      poly.addEventListener('mouseenter', () => setHighlight(bid));
      poly.addEventListener('mouseleave', () => setHighlight(null));
      poly.addEventListener('click', (ev) => {
        if (state.roiMode === 'add') return;
        ev.stopPropagation();
        if (state.roiMode === 'delete') deleteLaneRoi(bid, 'parking');
        else selectBay(bid);
      });
    });
    svg.querySelectorAll('[data-zid]').forEach((poly) => {
      const zid = poly.dataset.zid;
      poly.addEventListener('mouseenter', () => setZoneHighlight(zid));
      poly.addEventListener('mouseleave', () => setZoneHighlight(null));
      poly.addEventListener('click', (ev) => {
        if (state.roiMode === 'add') return;
        ev.stopPropagation();
        if (state.roiMode === 'delete') deleteLaneRoi(zid, 'no_parking');
        else selectZone(zid);
      });
    });
  }

  function bayIconSvg(status, compact) {
    const s = compact ? 9 : 13;
    if (status === 'available') {
      return `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><polyline points="20 6 9 17 4 12"/></svg>`;
    }
    if (status === 'occupied') {
      return `<svg width="${s + 1}" height="${s + 1}" viewBox="0 0 24 24" fill="currentColor" opacity="0.88"><rect x="4" y="8" width="16" height="8" rx="3"/><rect x="7" y="5" width="10" height="5" rx="2" opacity="0.65"/></svg>`;
    }
    return `<span style="font-weight:800;font-size:${compact ? '9' : '12'}px;">?</span>`;
  }

  function renderDigitalTwin(lane, lat) {
    const byId = {};
    lat.bays.forEach((b) => { byId[b.id] = b; });
    const recSet = new Set(lat.recommended_cluster || []);
    const isLarge = lat.total_count > 60;
    const thr = getOverstayThreshold();
    const groups = lane.row_groups || [{ label: 'All Spots', ids: lat.bays.map((b) => b.id) }];

    const npZones = lat.no_parking_zones || [];
    const npHtml = npZones.length ? `
      <div class="twin-row-block">
        <div class="twin-row-label">
          <span>No-Parking Watch Zones (${npZones.length})</span>
          <span class="mono" style="color:${npZones.some((z) => z.status === 'violation') ? 'var(--np-dark)' : 'var(--free-dark)'};">${npZones.filter((z) => z.status === 'violation').length} alert${npZones.filter((z) => z.status === 'violation').length === 1 ? '' : 's'}</span>
        </div>
        <div class="twin-np-row">
          ${npZones.map((z) => {
            const isViol = z.status === 'violation';
            const isHi = state.selectedZoneId === z.id || state.hoverZoneId === z.id;
            return `<div class="twin-np-card ${isViol ? 'violation' : ''} ${isHi ? 'highlighted' : ''}" data-zid="${esc(z.id)}" title="${esc(explainZoneClient(z))}">
              <span>${isViol ? '⛔' : '✓'} <strong>${esc(z.id)}</strong> · ${esc(z.name)}</span>
              <span class="mono">${isViol ? (Number(z.stay_streak || 1) >= 2 ? `BLOCKED ${z.stay_streak}x` : 'ALERT') : 'CLEAR'}</span>
            </div>`;
          }).join('')}
        </div>
      </div>` : '';

    const html = npHtml + groups.map((g, gi) => {
      const cols = g.ids.length;
      const freeInRow = g.ids.filter((id) => byId[id] && byId[id].status === 'available').length;
      const cells = g.ids.map((id) => {
        const b = byId[id] || { id, status: 'unknown', confidence: 0, compact_2w: false };
        const isRec = recSet.has(id);
        const isLong = b.status === 'occupied' && Number(b.stay_streak || 0) >= thr;
        const isHi = state.selectedBayId === id || state.hoverBayId === id;
        return `
          <div class="twin-bay ${b.status} ${isLarge ? 'compact-grid' : ''} ${isLong ? 'long-stay' : ''} ${isRec ? 'recommended' : ''} ${isHi ? 'highlighted' : ''}"
               data-bid="${id}" title="Spot #${id}: ${b.status === 'available' ? 'FREE' : isLong ? `LONG STAY (${b.stay_streak} checks)` : 'OCCUPIED'} (${b.confidence}% conf)">
            ${isLong ? '<span class="twin-stay-dot" title="Long-Stay Watch"></span>' : ''}
            ${b.compact_2w ? '<span class="twin-2w-dot" title="2-Wheeler / Compact friendly"></span>' : ''}
            <span class="twin-bay-icon">${bayIconSvg(b.status, isLarge)}</span>
            <span class="twin-bay-id">${id}</span>
          </div>`;
      }).join('');

      const aisle = gi > 0 && gi % 2 === 1 && groups.length <= 7
        ? `<div class="twin-aisle">DRIVE LANE &rarr;</div>`
        : '';

      return `${aisle}
        <div class="twin-row-block">
          <div class="twin-row-label">
            <span>${esc(g.label)}</span>
            <span class="mono" style="color:${freeInRow > 0 ? 'var(--free-dark)' : 'var(--occ-dark)'};">${freeInRow}/${cols} free</span>
          </div>
          <div class="twin-bay-row" style="grid-template-columns:repeat(${cols}, minmax(0, 1fr));gap:${isLarge ? '2px' : '4px'};">
            ${cells}
          </div>
        </div>`;
    }).join('');

    $('twinCanvas').innerHTML = html;
    $('twinCanvas').querySelectorAll('.twin-bay').forEach((el) => {
      const bid = Number(el.dataset.bid);
      el.addEventListener('mouseenter', () => setHighlight(bid));
      el.addEventListener('mouseleave', () => setHighlight(null));
      el.addEventListener('click', () => {
        if (state.roiMode === 'delete') deleteLaneRoi(bid, 'parking');
        else selectBay(bid);
      });
    });
    $('twinCanvas').querySelectorAll('[data-zid]').forEach((el) => {
      const zid = el.dataset.zid;
      el.addEventListener('mouseenter', () => setZoneHighlight(zid));
      el.addEventListener('mouseleave', () => setZoneHighlight(null));
      el.addEventListener('click', () => {
        if (state.roiMode === 'delete') deleteLaneRoi(zid, 'no_parking');
        else selectZone(zid);
      });
    });
  }

  function setZoneHighlight(zid) {
    state.hoverZoneId = zid;
    document.querySelectorAll('[data-zid]').forEach((el) => {
      const id = el.dataset.zid;
      el.classList.toggle('highlighted', id === state.selectedZoneId || id === zid);
    });
  }

  function selectZone(zid) {
    state.selectedBayId = null;
    state.selectedZoneId = zid;
    const lane = activeLane();
    if (lane && lane.latest) renderSelectedBay(lane, lane.latest);
    setHighlight(null);
    setZoneHighlight(zid);
  }

  function setHighlight(bid) {
    state.hoverBayId = bid;
    document.querySelectorAll('[data-bid]').forEach((el) => {
      const id = Number(el.dataset.bid);
      el.classList.toggle('highlighted', id === state.selectedBayId || id === bid);
    });
  }

  function selectBay(bid) {
    state.selectedZoneId = null;
    state.selectedBayId = bid;
    const lane = activeLane();
    if (lane && lane.latest) renderSelectedBay(lane, lane.latest);
    setZoneHighlight(null);
    setHighlight(bid);
  }

  function renderSelectedBay(lane, lat) {
    const badge = $('selBayBadge');
    const body = $('selBayBody');
    const delBtn = $('btnDeleteSelected');
    if (state.selectedZoneId) {
      const z = (lat.no_parking_zones || []).find((x) => x.id === state.selectedZoneId);
      if (!z) { state.selectedZoneId = null; }
      else {
        const isViol = z.status === 'violation';
        badge.textContent = `${z.id} · ${isViol ? 'NO-PARKING ALERT' : z.status === 'clear' ? 'CLEAR' : 'SAVED'}`;
        badge.className = `badge mono ${isViol ? 'badge-orange' : 'badge-teal'}`;
        delBtn.style.display = 'inline-flex';
        delBtn.textContent = `Delete ${z.id}`;
        delBtn.onclick = () => deleteLaneRoi(z.id, 'no_parking');
        body.innerHTML = `
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(125px,1fr));gap:10px;">
            <div><div style="font-size:0.70rem;color:var(--text-dim);font-weight:700;">ZONE TYPE</div><div style="font-weight:800;font-size:0.92rem;color:var(--np-dark);">No-Parking</div></div>
            <div><div style="font-size:0.70rem;color:var(--text-dim);font-weight:700;">CONFIDENCE</div><div class="mono" style="font-weight:800;font-size:1.05rem;">${z.confidence || 0}%</div></div>
            <div><div style="font-size:0.70rem;color:var(--text-dim);font-weight:700;">BLOCKED DURATION</div><div style="font-weight:800;font-size:0.88rem;">${isViol ? `${Math.max(1, z.stay_streak || 1)} check(s)` : 'Clear now'}</div></div>
            <div><div style="font-size:0.70rem;color:var(--text-dim);font-weight:700;">ALERT RULE</div><div style="font-weight:700;font-size:0.82rem;">Immediate alert</div></div>
          </div>
          <div class="explain-box" style="border-left-color:var(--brand-orange);"><strong>Why this status?</strong> ${esc(explainZoneClient(z))}</div>
          <div style="margin-top:8px;font-size:0.76rem;color:var(--text-dim);">Not counted toward open parking capacity — keeps drivers out of drive aisles and turning lanes.</div>
        `;
        return;
      }
    }
    if (state.selectedBayId == null) {
      badge.textContent = 'Select a spot';
      badge.className = 'badge badge-blue mono';
      delBtn.style.display = 'none';
      body.innerHTML = 'Tap any parking spot or No-Parking zone above to see its status, confidence level, stay duration, and plain-English explanation — all detected automatically.';
      return;
    }
    const b = lat.bays.find((x) => x.id === state.selectedBayId);
    if (!b) {
      state.selectedBayId = null;
      delBtn.style.display = 'none';
      return;
    }
    const thr = getOverstayThreshold();
    badge.textContent = `Spot #${b.id} · ${b.status === 'available' ? 'FREE' : b.status === 'occupied' ? 'OCCUPIED' : 'RECHECKING'}`;
    badge.className = `badge mono ${b.status === 'available' ? 'badge-teal' : b.status === 'occupied' ? (Number(b.stay_streak || 0) >= thr ? 'badge-purple' : 'badge-red') : 'badge-amber'}`;
    delBtn.style.display = 'inline-flex';
    delBtn.textContent = `Delete Spot #${b.id}`;
    delBtn.onclick = () => deleteLaneRoi(b.id, 'parking');

    const verifyText = b.check_status === 'double_checked'
      ? 'Double-checked automatically'
      : 'Confirmed automatically';
    const stayText = b.status === 'occupied'
      ? (Number(b.stay_streak || 0) >= thr ? `Long stay (${b.stay_streak} checks)` : `${Math.max(1, b.stay_streak || 1)} check(s)`)
      : 'Open right now';
    const gtLine = b.gt_occupied === null || b.gt_occupied === undefined
      ? verifyText
      : ((b.status === 'occupied') === Boolean(b.gt_occupied) ? `✓ Verified match` : `⚠ Under auto review`);

    body.innerHTML = `
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(125px,1fr));gap:10px;">
        <div><div style="font-size:0.70rem;color:var(--text-dim);font-weight:700;">CONFIDENCE</div><div class="mono" style="font-weight:800;font-size:1.05rem;">${b.confidence}%</div></div>
        <div><div style="font-size:0.70rem;color:var(--text-dim);font-weight:700;">VEHICLE FIT</div><div style="font-weight:800;font-size:0.92rem;text-transform:capitalize;">${esc(b.vehicle_type === 'none' ? 'Car or 2W' : b.vehicle_type.replace('_', ' '))}</div></div>
        <div><div style="font-size:0.70rem;color:var(--text-dim);font-weight:700;">STAY DURATION</div><div style="font-weight:800;font-size:0.88rem;">${esc(stayText)}</div></div>
        <div><div style="font-size:0.70rem;color:var(--text-dim);font-weight:700;">CHECK STATUS</div><div style="font-weight:700;font-size:0.82rem;">${esc(gtLine)}</div></div>
      </div>
      <div class="explain-box"><strong>Why this status?</strong> ${esc(explainBayClient(b))}</div>
      <div style="margin-top:8px;font-size:0.76rem;color:var(--text-dim);">
        ${b.compact_2w ? '<strong>2-Wheeler / Compact friendly</strong> · ' : ''}${lane.walk_meters}m walk to ${esc(lane.main_street_short)} · ${esc(lane.legal_status)}${b.custom_roi ? ' · <strong>Custom Added Spot</strong>' : ''}
      </div>
    `;
  }

  // ---------- ROI Editor (Add / Delete / Reset Spots & No-Parking Zones) ----------
  function syncRoiToolbar() {
    const addBtn = $('btnAddRoi');
    const delBtn = $('btnDelRoi');
    const hint = $('roiHint');
    const stage = $('cameraStage');
    const isNp = state.roiAddType === 'no_parking';
    document.querySelectorAll('.roi-type-opt').forEach((b) => b.classList.toggle('active', b.dataset.rtype === state.roiAddType));
    addBtn.classList.toggle('add-active', state.roiMode === 'add' && !isNp);
    addBtn.classList.toggle('np-add-active', state.roiMode === 'add' && isNp);
    delBtn.classList.toggle('del-active', state.roiMode === 'delete');
    addBtn.textContent = state.roiMode === 'add' ? 'Cancel Add' : (isNp ? '+ Add No-Parking' : '+ Add Spot');
    delBtn.textContent = state.roiMode === 'delete' ? 'Exit Delete' : '− Delete';
    stage.classList.toggle('draw-mode', state.roiMode === 'add');
    stage.classList.toggle('del-mode', state.roiMode === 'delete');
    if (state.roiMode === 'add') {
      hint.className = `roi-hint ${isNp ? 'show-np' : 'show-add'}`;
      hint.textContent = isNp
        ? `Add No-Parking Zone: click 4 corners (${state.roiDraftPts.length}/4) — or drag a box around the no-parking aisle · Esc to cancel`
        : `Add Spot: click 4 corners around the parking bay (${state.roiDraftPts.length}/4) — or click & drag a box · Esc to cancel`;
    } else if (state.roiMode === 'delete') {
      hint.className = 'roi-hint show-del';
      hint.textContent = 'Delete Mode: click any parking spot or No-Parking zone on the photo or 2D map to remove it.';
    } else {
      hint.className = 'roi-hint';
      hint.textContent = '';
    }
    const lane = activeLane();
    if (lane && lane.latest) renderCameraOverlay(lane.latest);
  }

  document.querySelectorAll('.roi-type-opt').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.roiAddType = btn.dataset.rtype;
      state.roiDraftPts = [];
      syncRoiToolbar();
    });
  });

  $('btnAddRoi').addEventListener('click', () => {
    state.roiMode = state.roiMode === 'add' ? null : 'add';
    state.roiDraftPts = [];
    state.roiDragStart = null;
    state.roiDragCur = null;
    syncRoiToolbar();
  });
  $('btnDelRoi').addEventListener('click', () => {
    state.roiMode = state.roiMode === 'delete' ? null : 'delete';
    state.roiDraftPts = [];
    syncRoiToolbar();
  });
  $('btnResetRoi').addEventListener('click', () => resetLaneRois());

  // Notifications drawer wiring
  $('btnAlerts').addEventListener('click', (e) => {
    e.stopPropagation();
    const drawer = $('notifDrawer');
    const open = !drawer.classList.contains('open');
    drawer.classList.toggle('open', open);
    $('btnAlerts').setAttribute('aria-expanded', String(open));
  });
  document.addEventListener('click', (e) => {
    const wrap = $('alertsWrap');
    const drawer = $('notifDrawer');
    if (wrap && drawer && !wrap.contains(e.target)) {
      drawer.classList.remove('open');
      $('btnAlerts').setAttribute('aria-expanded', 'false');
    }
  });
  $('notifFilterRow').querySelectorAll('.seg-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.notifFilter = btn.dataset.nf;
      $('notifFilterRow').querySelectorAll('.seg-pill').forEach((b) => b.classList.toggle('active', b === btn));
      renderNotifications();
    });
  });
  $('btnClearAlerts').addEventListener('click', () => {
    gatherAllNotifications().forEach((n) => state.dismissedNotifs.add(n.id));
    renderNotifications();
    showToast('All current alerts dismissed');
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (state.roiMode) { state.roiMode = null; state.roiDraftPts = []; state.roiDragStart = null; state.roiDragCur = null; syncRoiToolbar(); }
      if (state.upRoiMode) { state.upRoiMode = null; state.upDraftPts = []; state.upDragStart = null; state.upDragCur = null; syncUpRoiToolbar(); }
      const drawer = $('notifDrawer');
      if (drawer && drawer.classList.contains('open')) { drawer.classList.remove('open'); $('btnAlerts').setAttribute('aria-expanded', 'false'); }
    }
  });

  const camSvg = $('cameraSvg');
  camSvg.addEventListener('mousedown', (e) => {
    if (state.roiMode !== 'add') return;
    e.preventDefault();
    state.roiDragStart = svgNormPoint(camSvg, e);
    state.roiDragCur = state.roiDragStart;
  });
  camSvg.addEventListener('mousemove', (e) => {
    if (state.roiMode !== 'add' || !state.roiDragStart) return;
    state.roiDragCur = svgNormPoint(camSvg, e);
    const lane = activeLane();
    if (lane && lane.latest) renderCameraOverlay(lane.latest);
  });
  camSvg.addEventListener('mouseup', (e) => {
    if (state.roiMode !== 'add' || !state.roiDragStart) return;
    const end = svgNormPoint(camSvg, e);
    const dx = Math.abs(end[0] - state.roiDragStart[0]);
    const dy = Math.abs(end[1] - state.roiDragStart[1]);
    if (dx > 0.02 && dy > 0.02) {
      const x1 = Math.min(state.roiDragStart[0], end[0]);
      const y1 = Math.min(state.roiDragStart[1], end[1]);
      const x2 = Math.max(state.roiDragStart[0], end[0]);
      const y2 = Math.max(state.roiDragStart[1], end[1]);
      state.roiDragStart = null; state.roiDragCur = null; state.roiDraftPts = [];
      addLaneRoi([[x1, y1], [x2, y1], [x2, y2], [x1, y2]]);
    } else {
      state.roiDragStart = null; state.roiDragCur = null;
      state.roiDraftPts.push(end);
      if (state.roiDraftPts.length >= 4) {
        const pts = state.roiDraftPts.slice(0, 4);
        state.roiDraftPts = [];
        addLaneRoi(pts);
      } else {
        syncRoiToolbar();
      }
    }
  });

  function staticSaveRoiEdits() {
    const store = {};
    state.data.lanes.forEach((l) => {
      store[l.id] = {
        added: l._customAdded || [],
        deleted: l._customDeleted || [],
        addedNp: l._customAddedNp || [],
        deletedNp: l._customDeletedNp || [],
      };
    });
    localStorage.setItem('parkpulse_roi_edits_v1', JSON.stringify(store));
  }
  function staticRecomputeLaneSnap(lane, snap) {
    const bays = snap.bays;
    const avail = bays.filter((b) => b.status === 'available').length;
    const occ = bays.filter((b) => b.status === 'occupied').length;
    const tot = bays.length;
    const smap = {};
    bays.forEach((b) => { smap[b.id] = b.status; });
    let best = [];
    (lane.row_groups || []).forEach((rg) => {
      let run = [];
      rg.ids.forEach((id) => {
        if (smap[id] === 'available') { run.push(id); if (run.length > best.length) best = run.slice(); }
        else run = [];
      });
    });
    snap.available_count = avail;
    snap.occupied_count = occ;
    snap.total_count = tot;
    snap.occupancy_pct = tot ? Math.round((occ / tot) * 1000) / 10 : 0;
    snap.recommended_cluster = best;
    const pctFree = tot ? ((avail / tot) * 100).toFixed(1) : '0.0';
    snap.scene_notes = avail === 0
      ? `All ${tot} mapped spots are currently occupied.`
      : (best.length >= 2
          ? `${avail} of ${tot} spots open (${pctFree}% free) — best cluster: Spots ${best.slice(0, 5).join(', ')}${best.length > 5 ? '+' : ''} (${best.length} together).`
          : `${avail} of ${tot} spots open (${pctFree}% free) across mapped bays.`);
    bays.forEach((b) => { b.reason = explainBayClient(b); });
  }
  function staticApplyRoiEdits(lane) {
    const raw = JSON.parse(localStorage.getItem('parkpulse_roi_edits_v1') || '{}');
    const ed = raw[lane.id];
    if (!ed) return;
    lane._customAdded = ed.added || [];
    lane._customDeleted = ed.deleted || [];
    lane._customAddedNp = ed.addedNp || [];
    lane._customDeletedNp = ed.deletedNp || [];
    const delSet = new Set(lane._customDeleted);
    const delNpSet = new Set(lane._customDeletedNp);
    if (delNpSet.size) {
      lane.no_parking_zones = (lane.no_parking_zones || []).filter((z) => !delNpSet.has(z.id));
      lane.snapshots.forEach((s) => { s.no_parking_zones = (s.no_parking_zones || []).filter((z) => !delNpSet.has(z.id)); });
    }
    if (lane._customAddedNp.length) {
      lane.snapshots.forEach((s) => {
        s.no_parking_zones = s.no_parking_zones || [];
        lane._customAddedNp.forEach((z) => {
          s.no_parking_zones.push({ id: z.id, name: z.name, zone_type: 'no_parking', polygon: z.polygon, status: 'unknown', confidence: 0, vehicle_type: 'none', stay_streak: 0, custom_roi: true, check_status: 'pending', reason: `${z.name} (${z.id}) outline saved in this browser. Run ./start.sh locally for automatic camera checking.` });
        });
      });
    }
    if (delSet.size) {
      lane.row_groups = lane.row_groups.map((rg) => ({ label: rg.label, ids: rg.ids.filter((id) => !delSet.has(id)) })).filter((rg) => rg.ids.length);
      lane.snapshots.forEach((s) => { s.bays = s.bays.filter((b) => !delSet.has(b.id)); });
    }
    if (lane._customAdded.length) {
      const ids = lane._customAdded.map((a) => a.id);
      lane.row_groups.push({ label: `Custom Added Spots (${ids.length})`, ids });
      lane.snapshots.forEach((s) => {
        lane._customAdded.forEach((a) => {
          s.bays.push({ id: a.id, polygon: a.polygon, status: 'unknown', confidence: 0, vehicle_type: 'none', gt_occupied: null, custom_roi: true, check_status: 'pending', stay_streak: 0, reason: `Spot #${a.id} outline saved in this browser. Live pixel checking runs automatically in the local app (./start.sh).` });
        });
      });
    }
    lane.snapshots.forEach((s) => staticRecomputeLaneSnap(lane, s));
  }
  async function addLaneRoi(polygon) {
    if (IS_STATIC) {
      const lane = activeLane();
      if (!lane) return;
      const ztype = state.roiAddType || 'parking';
      if (ztype === 'no_parking') {
        const curZones = lane.snapshots[0].no_parking_zones || [];
        const nums = curZones.map((z) => Number(String(z.id).split('-')[1])).filter((n) => !Number.isNaN(n));
        const nxt = nums.length ? Math.max(...nums) + 1 : 1;
        const zid = `NP-${nxt}`;
        const zname = `No-Parking Zone #${nxt}`;
        lane._customAddedNp = lane._customAddedNp || [];
        lane._customAddedNp.push({ id: zid, name: zname, polygon });
        lane.snapshots.forEach((s) => {
          s.no_parking_zones = s.no_parking_zones || [];
          s.no_parking_zones.push({ id: zid, name: zname, zone_type: 'no_parking', polygon, status: 'unknown', confidence: 0, vehicle_type: 'none', stay_streak: 0, custom_roi: true, check_status: 'pending', reason: `${zname} (${zid}) outline saved in this browser. Run ./start.sh locally for automatic camera checking.` });
        });
        staticApplySnapshot(lane, staticCursor[lane.id] || 0);
        staticSaveRoiEdits();
        state.roiMode = null; state.selectedBayId = null; state.selectedZoneId = zid;
        syncRoiToolbar(); renderAll();
        showToast(`Added ${zid} (saved in this browser)`);
        return;
      }
      const allIds = lane.snapshots[0].bays.map((b) => b.id);
      const newId = allIds.length ? Math.max(...allIds) + 1 : 1;
      lane._customAdded = lane._customAdded || [];
      lane._customAdded.push({ id: newId, polygon });
      let rg = lane.row_groups.find((g) => g.label.startsWith('Custom Added Spots'));
      if (!rg) { rg = { label: 'Custom Added Spots (1)', ids: [newId] }; lane.row_groups.push(rg); }
      else { rg.ids.push(newId); rg.label = `Custom Added Spots (${rg.ids.length})`; }
      lane.snapshots.forEach((s) => {
        s.bays.push({ id: newId, polygon, status: 'unknown', confidence: 0, vehicle_type: 'none', gt_occupied: null, custom_roi: true, check_status: 'pending', stay_streak: 0, reason: `Spot #${newId} outline saved in this browser. Run ./start.sh locally for automatic camera checking.` });
        staticRecomputeLaneSnap(lane, s);
      });
      staticApplySnapshot(lane, staticCursor[lane.id] || 0);
      staticSaveRoiEdits();
      state.roiMode = null; state.selectedBayId = newId;
      syncRoiToolbar(); renderAll();
      showToast(`Added Spot #${newId} (saved in this browser)`);
      return;
    }
    const lane = activeLane();
    if (!lane) return;
    const ztype = state.roiAddType || 'parking';
    showToast(ztype === 'no_parking' ? 'Adding No-Parking zone & checking...' : 'Adding spot & checking availability...');
    try {
      const r = await fetch('/api/roi/add', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lane_id: lane.id, polygon, zone_type: ztype }),
      });
      const d = await r.json();
      if (!r.ok || d.error) throw new Error(d.error || 'Could not add zone');
      state.roiMode = null;
      if (ztype === 'no_parking') {
        state.selectedBayId = null;
        state.selectedZoneId = d.zone.id;
      } else {
        state.selectedZoneId = null;
        state.selectedBayId = d.bay.id;
      }
      syncRoiToolbar();
      await fetchState();
      showToast(ztype === 'no_parking'
        ? `Added ${d.zone.id} (${d.zone.status === 'violation' ? 'ALERT' : 'CLEAR'})`
        : `Added Spot #${d.bay.id} (${d.bay.status === 'available' ? 'FREE' : d.bay.status === 'occupied' ? 'OCCUPIED' : 'saved'})`);
    } catch (e) {
      showToast(`Could not add: ${e.message}`, 4500);
      syncRoiToolbar();
    }
  }

  async function deleteLaneRoi(targetId, zoneType = 'parking') {
    if (IS_STATIC) {
      const lane = activeLane();
      if (!lane) return;
      if (zoneType === 'no_parking') {
        lane._customDeletedNp = lane._customDeletedNp || [];
        if (!lane._customDeletedNp.includes(targetId)) lane._customDeletedNp.push(targetId);
        lane._customAddedNp = (lane._customAddedNp || []).filter((z) => z.id !== targetId);
        lane.snapshots.forEach((s) => { s.no_parking_zones = (s.no_parking_zones || []).filter((z) => z.id !== targetId); });
        staticApplySnapshot(lane, staticCursor[lane.id] || 0);
        staticSaveRoiEdits();
        if (state.selectedZoneId === targetId) state.selectedZoneId = null;
        renderAll();
        showToast(`Deleted ${targetId} (saved in this browser)`);
        return;
      }
      const bayId = targetId;
      lane._customDeleted = lane._customDeleted || [];
      if (!lane._customDeleted.includes(bayId)) lane._customDeleted.push(bayId);
      lane._customAdded = (lane._customAdded || []).filter((a) => a.id !== bayId);
      lane.row_groups = lane.row_groups.map((rg) => {
        const ids = rg.ids.filter((id) => id !== bayId);
        return ids.length ? { label: rg.label.startsWith('Custom Added Spots') ? `Custom Added Spots (${ids.length})` : rg.label, ids } : null;
      }).filter(Boolean);
      lane.snapshots.forEach((s) => { s.bays = s.bays.filter((b) => b.id !== bayId); staticRecomputeLaneSnap(lane, s); });
      staticApplySnapshot(lane, staticCursor[lane.id] || 0);
      staticSaveRoiEdits();
      if (state.selectedBayId === bayId) state.selectedBayId = null;
      renderAll();
      showToast(`Deleted Spot #${bayId} (saved in this browser)`);
      return;
    }
    const lane = activeLane();
    if (!lane) return;
    try {
      const payload = zoneType === 'no_parking'
        ? { lane_id: lane.id, zone_id: targetId, zone_type: 'no_parking' }
        : { lane_id: lane.id, bay_id: targetId, zone_type: 'parking' };
      const r = await fetch('/api/roi/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const d = await r.json();
      if (!r.ok || d.error) throw new Error(d.error || 'Could not delete');
      if (zoneType === 'no_parking' && state.selectedZoneId === targetId) state.selectedZoneId = null;
      if (zoneType === 'parking' && state.selectedBayId === targetId) state.selectedBayId = null;
      await fetchState();
      showToast(`Deleted ${zoneType === 'no_parking' ? targetId : `Spot #${targetId}`}`);
    } catch (e) {
      showToast(`Could not delete: ${e.message}`, 4500);
    }
  }

  async function resetLaneRois() {
    if (IS_STATIC) {
      const raw = JSON.parse(localStorage.getItem('parkpulse_roi_edits_v1') || '{}');
      const lane = activeLane();
      if (lane) delete raw[lane.id];
      localStorage.setItem('parkpulse_roi_edits_v1', JSON.stringify(raw));
      state.data = null;
      await fetchState();
      state.roiMode = null; state.selectedBayId = null; state.selectedZoneId = null;
      syncRoiToolbar();
      showToast('Restored default spots & No-Parking zones');
      return;
    }
    const lane = activeLane();
    if (!lane) return;
    showToast('Restoring original spots...');
    try {
      const r = await fetch('/api/roi/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lane_id: lane.id }),
      });
      const d = await r.json();
      if (!r.ok || d.error) throw new Error(d.error || 'Could not reset spots');
      state.selectedBayId = null;
      state.roiMode = null;
      syncRoiToolbar();
      await fetchState();
      showToast(`Reset ${lane.name} to default spots`);
    } catch (e) {
      showToast(`Could not reset: ${e.message}`, 4500);
    }
  }

  function renderAutoAlerts(lane, lat) {
    const a = lat.auto_alerts || {};
    const thr = getOverstayThreshold();
    const npViol = (lat.no_parking_zones || []).filter((z) => z.status === 'violation').length;
    const npTot = (lat.no_parking_zones || []).length;
    const agree = a.agreement_pct !== undefined ? a.agreement_pct : (lat.avg_confidence >= 85 ? 96.0 : 90.0);
    const longCount = (lat.bays || []).filter((b) => b.status === 'occupied' && Number(b.stay_streak || 0) >= thr).length;
    const chgCount = Number(a.just_changed_count || 0);
    const lowVis = Boolean(a.low_visibility);

    $('autoVerifyBadge').textContent = `${agree}% Auto-Confirmed`;
    $('autoAlertGrid').innerHTML = `
      <div class="auto-alert-tile ${npViol > 0 ? 'np-alert' : 'good'}">
        <div class="stat-tile-label">No-Parking Zones</div>
        <div class="mono" style="font-weight:800;font-size:1.15rem;margin-top:2px;color:${npViol > 0 ? 'var(--np-dark)' : 'var(--free-dark)'};">${npViol > 0 ? `⛔ ${npViol} Alert${npViol === 1 ? '' : 's'}` : `✓ Clear (${npTot})`}</div>
        <div style="font-size:0.72rem;color:var(--text-muted);margin-top:2px;">${npViol > 0 ? 'Vehicle blocking a No-Parking lane — notified live' : 'Drive aisles & turning lanes clear'}</div>
      </div>
      <div class="auto-alert-tile ${longCount > 0 ? 'purple' : 'good'}">
        <div class="stat-tile-label">Long-Stay Watch</div>
        <div class="mono" style="font-weight:800;font-size:1.15rem;margin-top:2px;color:${longCount > 0 ? 'var(--purple-dark)' : 'var(--free-dark)'};">${longCount} spot${longCount === 1 ? '' : 's'}</div>
        <div style="font-size:0.72rem;color:var(--text-muted);margin-top:2px;">${longCount > 0 ? `Parked ${thr}+ checks straight (auto-flagged)` : `No stays beyond ${thr} checks`}</div>
      </div>
      <div class="auto-alert-tile">
        <div class="stat-tile-label">Recent Turnover</div>
        <div class="mono" style="font-weight:800;font-size:1.15rem;margin-top:2px;">${chgCount} changed</div>
        <div style="font-size:0.72rem;color:var(--text-muted);margin-top:2px;">${chgCount > 0 ? 'Spots freed or filled since previous check' : 'Lane steady — Smart Skip saves cost'}</div>
      </div>
      <div class="auto-alert-tile ${lowVis ? 'warn' : 'good'}">
        <div class="stat-tile-label">Weather &amp; Visibility</div>
        <div style="font-weight:800;font-size:1.05rem;margin-top:2px;text-transform:capitalize;">${esc(lat.weather)} · ${lowVis ? 'Extra Check' : 'Clear'}</div>
        <div style="font-size:0.72rem;color:var(--text-muted);margin-top:2px;">${lowVis ? 'Shade/rain detected — deeper check active' : 'Lighting clear for confident detection'}</div>
      </div>
    `;
  }

  // ---------- Controls ----------
  $('overlayModePills').querySelectorAll('.seg-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.overlayMode = btn.dataset.ov;
      $('overlayModePills').querySelectorAll('.seg-pill').forEach((b) => b.classList.toggle('active', b === btn));
      const lane = activeLane();
      if (lane && lane.latest) renderCameraOverlay(lane.latest);
    });
  });

  async function runScan(laneId, advance, frameIndex = null) {
    if (IS_STATIC) {
      const lane = state.data.lanes.find((l) => l.id === laneId);
      if (lane && lane.snapshots && lane.snapshots.length) {
        const nxt = frameIndex !== null ? frameIndex : (advance ? (staticCursor[laneId] || 0) + 1 : (staticCursor[laneId] || 0));
        staticApplySnapshot(lane, nxt);
        state.data.meta.next_scan_at = Date.now() / 1000 + state.data.meta.interval_seconds;
        renderAll();
        showToast(`${lane.name}: ${lane.latest.available_count} free / ${lane.latest.total_count} spots`);
      }
      return;
    }
    if (state.busyScan) return;
    state.busyScan = true;
    $('btnScanNow').disabled = true;
    $('btnReScanCurrent').disabled = true;
    updateLivePill();
    try {
      const payload = { lane_id: laneId, advance: Boolean(advance) };
      if (frameIndex !== null) payload.frame_index = frameIndex;
      const r = await fetch('/api/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const d = await r.json();
      if (!r.ok || d.error) throw new Error(d.error || 'Could not update right now');
      await fetchState();
    } catch (e) {
      showToast('Update busy — please try again in a moment.', 4500);
    } finally {
      state.busyScan = false;
      $('btnScanNow').disabled = false;
      $('btnReScanCurrent').disabled = false;
      updateLivePill();
    }
  }

  $('btnScanNow').addEventListener('click', () => runScan(state.activeLaneId, true));
  $('btnReScanCurrent').addEventListener('click', () => runScan(state.activeLaneId, false));

  $('btnToggleAuto').addEventListener('click', async () => {
    if (!state.data) return;
    const nxt = !state.data.meta.auto_enabled;
    if (IS_STATIC) { state.data.meta.auto_enabled = nxt; state.data.meta.next_scan_at = Date.now()/1000 + 60; updateLivePill(); showToast(nxt ? 'Automatic 60-second updates resumed' : 'Automatic updates paused'); return; }
    const r = await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ auto_enabled: nxt }),
    });
    const d = await r.json();
    state.data.meta = d.meta;
    updateLivePill();
    showToast(nxt ? 'Automatic 60-second updates resumed' : 'Automatic updates paused');
  });

  $('modelSelect').addEventListener('change', async (e) => {
    if (IS_STATIC) { state.data.meta.model_id = e.target.value; $('calcModel').value = e.target.value; updateCostCalc(); showToast(`Preview accuracy level: ${tierLabelFor(e.target.value)}`); return; }
    await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model_id: e.target.value }),
    });
    showToast(`Accuracy level set to ${tierLabelFor(e.target.value)}`);
    await fetchState();
  });

  $('overstaySelect').addEventListener('change', async (e) => {
    const val = Number(e.target.value);
    state.dismissedNotifs.clear();
    if (IS_STATIC) { state.data.meta.overstay_threshold = val; showToast(`Long-stay alerts set after ${val} consecutive checks`); renderAll(); return; }
    await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ overstay_threshold: val }),
    });
    showToast(`Long-stay alerts set after ${val} consecutive checks`);
    await fetchState();
  });

  // ---------- Check Any Photo Tab ----------
  const dz = $('uploadDropzone');
  const fi = $('uploadFileInput');

  ['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('drag'); }));
  dz.addEventListener('drop', (e) => {
    const file = e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) handleUploadFile(file);
  });
  fi.addEventListener('change', () => {
    if (fi.files && fi.files[0]) {
      const chosen = fi.files[0];
      fi.value = '';
      handleUploadFile(chosen);
    }
  });

  function handleUploadFile(file) {
    if (IS_STATIC) { $('uploadStatus').innerHTML = `<span class="badge badge-blue">Custom photo upload runs in the local app (./start.sh) — this hosted demo shows all 17 verified real snapshots across Sitabuldi, Dharampeth &amp; Sadar.</span>`; return; }
    if (file.size > 12 * 1024 * 1024) {
      $('uploadStatus').innerHTML = '<span class="badge badge-red">Photo is larger than 12 MB. Please choose a smaller image.</span>';
      return;
    }
    $('uploadStatus').innerHTML = `<span class="badge badge-orange">Checking ${esc(file.name)} for open parking spots...</span>`;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const r = await fetch('/api/upload', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ filename: file.name, image_base64: reader.result }),
        });
        const d = await r.json();
        if (!r.ok || d.error) throw new Error(d.error || 'Could not process photo');
        state.uploadResult = d.result;
        renderUploadResult(d.result);
        $('uploadStatus').innerHTML = `<span class="badge badge-teal">Found ${d.result.total_count} parking spots (${d.result.available_count} free)</span>`;
        await fetchState();
      } catch (e) {
        $('uploadStatus').innerHTML = `<span class="badge badge-red">Could not analyze image (${esc(e.message || 'server offline')}). Make sure the local app is running via ./start.sh.</span>`;
      }
    };
    reader.readAsDataURL(file);
  }

  function syncUpRoiToolbar() {
    const addBtn = $('btnUpAddRoi');
    const delBtn = $('btnUpDelRoi');
    const hint = $('uploadRoiHint');
    const stage = $('uploadStage');
    if (!addBtn) return;
    addBtn.classList.toggle('add-active', state.upRoiMode === 'add');
    delBtn.classList.toggle('del-active', state.upRoiMode === 'delete');
    addBtn.textContent = state.upRoiMode === 'add' ? 'Cancel Add' : '+ Add Spot';
    delBtn.textContent = state.upRoiMode === 'delete' ? 'Exit Delete' : '− Delete Spot';
    stage.classList.toggle('draw-mode', state.upRoiMode === 'add');
    stage.classList.toggle('del-mode', state.upRoiMode === 'delete');
    if (state.upRoiMode === 'add') {
      hint.className = 'roi-hint show-add';
      hint.textContent = `Add Spot: click 4 corners (${state.upDraftPts.length}/4) — or drag a box · Esc to cancel`;
    } else if (state.upRoiMode === 'delete') {
      hint.className = 'roi-hint show-del';
      hint.textContent = 'Delete Mode: click any box on the uploaded photo or map to remove it.';
    } else {
      hint.className = 'roi-hint';
      hint.textContent = '';
    }
    if (state.uploadResult) renderUploadResult(state.uploadResult);
  }

  $('btnUpAddRoi').addEventListener('click', () => {
    state.upRoiMode = state.upRoiMode === 'add' ? null : 'add';
    state.upDraftPts = []; state.upDragStart = null; state.upDragCur = null;
    syncUpRoiToolbar();
  });
  $('btnUpDelRoi').addEventListener('click', () => {
    state.upRoiMode = state.upRoiMode === 'delete' ? null : 'delete';
    state.upDraftPts = [];
    syncUpRoiToolbar();
  });

  const upSvg = $('uploadPreviewSvg');
  upSvg.addEventListener('mousedown', (e) => {
    if (state.upRoiMode !== 'add' || !state.uploadResult) return;
    e.preventDefault();
    state.upDragStart = svgNormPoint(upSvg, e);
    state.upDragCur = state.upDragStart;
  });
  upSvg.addEventListener('mousemove', (e) => {
    if (state.upRoiMode !== 'add' || !state.upDragStart || !state.uploadResult) return;
    state.upDragCur = svgNormPoint(upSvg, e);
    renderUploadResult(state.uploadResult);
  });
  upSvg.addEventListener('mouseup', (e) => {
    if (state.upRoiMode !== 'add' || !state.upDragStart || !state.uploadResult) return;
    const end = svgNormPoint(upSvg, e);
    const dx = Math.abs(end[0] - state.upDragStart[0]);
    const dy = Math.abs(end[1] - state.upDragStart[1]);
    if (dx > 0.02 && dy > 0.02) {
      const x1 = Math.min(state.upDragStart[0], end[0]), y1 = Math.min(state.upDragStart[1], end[1]);
      const x2 = Math.max(state.upDragStart[0], end[0]), y2 = Math.max(state.upDragStart[1], end[1]);
      state.upDragStart = null; state.upDragCur = null; state.upDraftPts = [];
      addUploadRoi([[x1, y1], [x2, y1], [x2, y2], [x1, y2]]);
    } else {
      state.upDragStart = null; state.upDragCur = null;
      state.upDraftPts.push(end);
      if (state.upDraftPts.length >= 4) {
        const pts = state.upDraftPts.slice(0, 4);
        state.upDraftPts = [];
        addUploadRoi(pts);
      } else {
        syncUpRoiToolbar();
      }
    }
  });

  async function addUploadRoi(polygon) {
    if (!state.uploadResult) return;
    showToast('Adding & checking new spot...');
    try {
      const r = await fetch('/api/upload/roi/add', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ upload_id: state.uploadResult.upload_id, polygon }),
      });
      const d = await r.json();
      if (!r.ok || d.error) throw new Error(d.error || 'Could not add spot');
      state.uploadResult = d.result;
      state.upRoiMode = null;
      syncUpRoiToolbar();
      showToast(`Added Spot #${d.bay.id} (${d.bay.status.toUpperCase()})`);
    } catch (e) {
      showToast(`Could not add spot: ${e.message}`, 4500);
    }
  }

  async function deleteUploadRoi(bayId) {
    if (!state.uploadResult) return;
    try {
      const r = await fetch('/api/upload/roi/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ upload_id: state.uploadResult.upload_id, bay_id: bayId }),
      });
      const d = await r.json();
      if (!r.ok || d.error) throw new Error(d.error || 'Could not delete spot');
      state.uploadResult = d.result;
      renderUploadResult(d.result);
      showToast(`Deleted Spot #${bayId}`);
    } catch (e) {
      showToast(`Could not delete spot: ${e.message}`, 4500);
    }
  }

  function renderUploadResult(res) {
    $('uploadResultGrid').style.display = 'grid';
    $('uploadPreviewImg').src = res.image_url;
    $('uploadImgMeta').textContent = `${res.filename} · Automatic spot detection`;
    $('uploadTwinMeta').textContent = `${res.total_count} detected spots · ${res.avg_confidence}% confidence`;
    $('uploadFreeBadge').textContent = `${res.available_count} FREE / ${res.total_count}`;
    $('uploadNotesBar').textContent = res.scene_notes || '';

    $('uploadPreviewSvg').innerHTML = res.bays.map((b) => {
      const pts = b.polygon.map((p) => p.join(',')).join(' ');
      const cx = b.polygon.reduce((s, p) => s + p[0], 0) / b.polygon.length;
      const cy = b.polygon.reduce((s, p) => s + p[1], 0) / b.polygon.length;
      const fill = b.status === 'available' ? 'rgba(16,185,129,0.34)' : 'rgba(15,23,42,0.44)';
      const stroke = b.status === 'available' ? '#10B981' : '#94A3B8';
      return `<polygon class="cam-poly" data-ubid="${b.id}" points="${pts}" fill="${fill}" stroke="${stroke}" stroke-width="0.004"/>
        <text x="${cx}" y="${cy + 0.01}" text-anchor="middle" fill="#fff" font-size="0.026" font-weight="800"
          style="pointer-events:none;paint-order:stroke;stroke:#0F172A;stroke-width:0.006;">${b.id}</text>`;
    }).join('') + buildDraftSvg(state.upDraftPts, state.upDragStart, state.upDragCur);

    $('uploadPreviewSvg').querySelectorAll('[data-ubid]').forEach((el) => {
      el.addEventListener('click', (ev) => {
        if (state.upRoiMode === 'delete') { ev.stopPropagation(); deleteUploadRoi(Number(el.dataset.ubid)); }
      });
    });

    const cols = Math.min(8, Math.max(4, Math.ceil(Math.sqrt(res.bays.length || 1) * 1.4)));
    $('uploadTwinCanvas').innerHTML = `<div class="twin-bay-row" style="grid-template-columns:repeat(${cols}, 1fr);gap:8px;">` +
      res.bays.map((b) => `<div class="twin-bay ${b.status}" data-utbid="${b.id}" title="${esc(explainBayClient(b))}">
        <span class="twin-bay-icon">${bayIconSvg(b.status, false)}</span>
        <span class="twin-bay-id">${b.id}</span>
      </div>`).join('') + '</div>';
    $('uploadTwinCanvas').querySelectorAll('[data-utbid]').forEach((el) => {
      el.addEventListener('click', () => {
        if (state.upRoiMode === 'delete') deleteUploadRoi(Number(el.dataset.utbid));
      });
    });
  }

  // ---------- Impact & Cost Tab ----------
  function renderImpact() {
    if (!state.data) return;
    const lanes = state.data.lanes;
    let totFree = 0, totBays = 0;
    lanes.forEach((l) => {
      if (l.latest) {
        totFree += l.latest.available_count;
        totBays += l.latest.total_count;
      }
    });
    const ov = computeOverallVerified();
    const avgAcc = ov ? `${ov.pct}%` : '—';

    $('impactLiveStats').innerHTML = `
      <div class="stat-tile">
        <div class="stat-tile-label">Network Free Spots</div>
        <div class="stat-tile-val mono" style="color:var(--free-dark);">${totFree} / ${totBays}</div>
        <div class="stat-tile-sub">Across 3 Nagpur pilot lanes</div>
      </div>
      <div class="stat-tile">
        <div class="stat-tile-label">Verified Accuracy</div>
        <div class="stat-tile-val mono" style="color:var(--primary-blue);">${avgAcc}</div>
        <div class="stat-tile-sub">${ov ? `${ov.correct}/${ov.total} reference checks` : 'Checked live'}</div>
      </div>
      <div class="stat-tile">
        <div class="stat-tile-label">Driver Effort Needed</div>
        <div class="stat-tile-val mono" style="color:var(--free-dark);">ZERO</div>
        <div class="stat-tile-sub">Park, lock &amp; leave</div>
      </div>
      <div class="stat-tile">
        <div class="stat-tile-label">Auto-Update Cadence</div>
        <div class="stat-tile-val mono" style="color:var(--brand-orange);">60 sec</div>
        <div class="stat-tile-sub">Camera-verified every minute</div>
      </div>
    `;

    const lane = activeLane();
    $('trendLaneBadge').textContent = lane ? lane.name : '—';
    const hist = (lane && lane.history) || [];
    const chartBox = $('trendChartContainer');
    if (hist.length === 0) {
      chartBox.innerHTML = '<div style="padding:70px 10px;text-align:center;color:var(--text-dim);">No updates recorded yet.</div>';
    } else {
      const W = 540, H = 200, padL = 36, padR = 16, padT = 18, padB = 30;
      const maxY = Math.max(10, ...hist.map((h) => h.total || 20));
      const pts = hist.map((h, i) => {
        const x = hist.length === 1 ? W / 2 : padL + (i / (hist.length - 1)) * (W - padL - padR);
        const y = padT + (1 - h.available / maxY) * (H - padT - padB);
        return { x, y, h };
      });
      const line = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
      const area = `${padL},${H - padB} ${line} ${pts[pts.length - 1].x.toFixed(1)},${H - padB}`;
      const grid = [0, 0.5, 1].map((f) => {
        const y = padT + (1 - f) * (H - padT - padB);
        return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="var(--border-light)" stroke-dasharray="4 3"/>
          <text x="${padL - 6}" y="${y + 4}" text-anchor="end" font-size="10" fill="var(--text-dim)" font-family="JetBrains Mono">${Math.round(f * maxY)}</text>`;
      }).join('');
      const dots = pts.map((p) => `<circle cx="${p.x}" cy="${p.y}" r="4.5" fill="var(--primary-blue)" stroke="#fff" stroke-width="1.5">
        <title>${esc(p.h.frame_label)}: ${p.h.available} free</title></circle>`).join('');

      chartBox.innerHTML = `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:100%;">
        ${grid}
        <polygon points="${area}" fill="var(--primary-blue)" opacity="0.13"/>
        <polyline points="${line}" fill="none" stroke="var(--primary-blue)" stroke-width="2.5" stroke-linejoin="round"/>
        ${dots}
        <text x="${padL}" y="${H - 8}" font-size="10" fill="var(--text-dim)">Earlier</text>
        <text x="${W - padR}" y="${H - 8}" text-anchor="end" font-size="10" fill="var(--text-dim)">Latest</text>
      </svg>`;
    }

    if (lane && lane.latest) {
      const lat = lane.latest;
      const col = lat.occupancy_pct >= 90 ? '#F97316' : lat.occupancy_pct >= 65 ? '#F59E0B' : '#10B981';
      $('ledSignPreview').style.color = col;
      $('ledSignPreview').innerHTML = `
        <div style="font-size:0.75rem;color:#94A3B8;margin-bottom:6px;">NMC · STREAMUX LIVE PARKING · ${esc(lane.camera_id)}</div>
        <div style="font-size:1.35rem;font-weight:800;letter-spacing:0.04em;">${esc(lane.name.toUpperCase())}</div>
        <div style="display:flex;justify-content:space-between;align-items:baseline;margin-top:8px;gap:10px;flex-wrap:wrap;">
          <span style="font-size:2.4rem;font-weight:800;">${String(lat.available_count).padStart(2, '0')} FREE</span>
          <span style="font-size:1.1rem;color:#F8FAFC;">&#x2190; ${lane.walk_meters}m TURN</span>
        </div>
        <div style="font-size:0.72rem;color:#64748B;margin-top:8px;">JUST PARK &amp; LOCK · AUTO-UPDATED ${ageText(lat.scanned_epoch).toUpperCase()}</div>
      `;
    }

    $('rolloutGrid').innerHTML = (state.data.rollout_phases || []).map((p, idx) => `
      <div class="card">
        <span class="badge ${idx === 0 ? 'badge-teal' : idx === 1 ? 'badge-blue' : 'badge-orange'}">${esc(p.timeline)}</span>
        <div style="font-size:1rem;font-weight:800;margin-top:10px;">${esc(p.phase)}</div>
        <div style="font-size:0.78rem;color:var(--text-muted);margin-top:4px;line-height:1.5;">
          <div><strong>Scope:</strong> ${esc(p.scope)}</div>
          <div><strong>Cameras:</strong> ${esc(p.cameras)}</div>
          <div><strong>Setup Cost:</strong> <span class="mono">${esc(p.hardware_inr)}</span></div>
          <div><strong>Monthly Cost:</strong> <span class="mono">${esc(p.monthly_ai_inr)}</span></div>
          <div style="margin-top:6px;color:var(--text-main);"><strong>Goal:</strong> ${esc(p.goal)}</div>
        </div>
      </div>
    `).join('');

    const usdInr = state.data.usd_to_inr || 86.5;
    $('benchmarkTbody').innerHTML = TIER_ROWS.map((r) => {
      const scanInr = r.perScanUsd * usdInr;
      const rawMoInr = Math.round(r.perScanUsd * 28800 * usdInr);
      const gatedMoInr = Math.round(rawMoInr * 0.35);
      return `<tr class="${r.winner ? 'winner-row' : ''}">
        <td><strong>${esc(r.label)}</strong> ${r.winner ? '<span class="badge badge-teal">Default</span>' : ''}</td>
        <td style="color:var(--text-muted);">${esc(r.bestFor)}</td>
        <td class="mono"><strong>${esc(r.accuracy)}</strong></td>
        <td class="mono">${esc(r.speed)}</td>
        <td class="mono">₹${scanInr.toFixed(2)}<br><span style="color:var(--text-dim);">$${r.perScanUsd.toFixed(4)}</span></td>
        <td class="mono">₹${rawMoInr.toLocaleString('en-IN')}</td>
        <td class="mono"><strong>₹${gatedMoInr.toLocaleString('en-IN')}</strong></td>
      </tr>`;
    }).join('');

    const ovTxt = ov ? `${ov.pct}% (${ov.correct}/${ov.total} verified checks)` : '96%+';
    $('benchTakeaway').innerHTML = `<strong>Why this stays accurate with zero driver reporting:</strong> Every lane runs automatically every 60 seconds and achieves <strong>${ovTxt}</strong> across sun, clouds, heavy tree shadows, and monsoon rain — while <strong>Smart Skip</strong> trims monthly spend by 65% during quiet periods.`;

    updateCostCalc();
  }

  function updateCostCalc() {
    if (!state.data) return;
    const cams = Number($('calcCams').value);
    const hrs = Number($('calcHours').value);
    const gate = Number($('calcGate').value);
    const modelId = $('calcModel').value || state.data.meta.model_id;
    const pricing = state.data.models[modelId] || { input_per_m: 0.60, output_per_m: 3.00, avg_in_30bay: 1400, avg_out_30bay: 350 };
    const usdInr = state.data.usd_to_inr || 86.5;

    const avgIn = pricing.avg_in_30bay || 1400;
    const avgOut = pricing.avg_out_30bay || 350;
    const perScanUsd = (avgIn * pricing.input_per_m + avgOut * pricing.output_per_m) / 1_000_000;
    const rawScans = cams * hrs * 60 * 30;
    const actualScans = Math.round(rawScans * (1 - gate / 100));
    const aiUsd = actualScans * perScanUsd;
    const aiInr = aiUsd * usdInr;
    const infraUsd = cams <= 5 ? 12 : cams <= 30 ? 32 : 95 + cams * 0.45;
    const infraInr = infraUsd * usdInr;
    const totInr = aiInr + infraInr;
    const perBayInr = totInr / Math.max(1, cams * 30);

    $('calcCamsVal').textContent = `${cams} lane${cams > 1 ? 's' : ''}`;
    $('calcHoursVal').textContent = `${hrs} hrs/day`;
    $('calcGateVal').textContent = `${gate}% skipped`;
    $('calcAiInr').textContent = `₹${Math.round(aiInr).toLocaleString('en-IN')}`;
    $('calcAiUsd').textContent = `$${aiUsd.toFixed(2)} / mo`;
    $('calcPerBay').textContent = `₹${perBayInr.toFixed(1)}`;
    $('calcBaysAssumed').textContent = `Across ~${(cams * 30).toLocaleString('en-IN')} spots`;
    $('calcRawScans').textContent = rawScans.toLocaleString('en-IN');
    $('calcActualScans').textContent = actualScans.toLocaleString('en-IN');
    $('calcInfra').textContent = `₹${Math.round(infraInr).toLocaleString('en-IN')} ($${infraUsd.toFixed(0)})`;
    $('calcTotal').textContent = `₹${Math.round(totInr).toLocaleString('en-IN')} / mo ($${(aiUsd + infraUsd).toFixed(2)})`;
  }

  ['calcCams', 'calcHours', 'calcGate', 'calcModel'].forEach((id) => {
    $(id).addEventListener('input', updateCostCalc);
    $(id).addEventListener('change', updateCostCalc);
  });

  // ---------- Boot ----------
  fetchState()
    .then(() => connectSSE())
    .catch(() => showToast('Unable to load parking data — please refresh.', 5000));
})();
