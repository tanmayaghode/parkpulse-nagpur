/* ParkPulse Nagpur — Interactive Dashboard & Synced 2D Parking Map (Streamux AI) */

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
      bestFor: 'Best daily balance of high accuracy, speed & low cost',
      accuracy: '96.4%',
      speed: '~3–6 sec',
      perScanUsd: 0.00189,
      winner: true,
    },
    {
      id: 'apac.amazon.nova-pro-v1:0',
      label: 'High Accuracy',
      bestFor: 'Reliable during heavy rain, shadows & wide lots',
      accuracy: '~91–96%',
      speed: '~5–7 sec',
      perScanUsd: 0.00434,
    },
    {
      id: 'global.moonshotai.kimi-k3.1',
      label: 'Ultra Precision',
      bestFor: 'Deep audit verification on complex shadowed lanes',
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
    hoverBayId: null,
    uploadResult: null,
    sse: null,
    busyScan: false,
  };

  // ---------- Helpers ----------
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
      if (tab === 'benchmark') renderBenchmarkAndCalc();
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
        const r = await fetch("./data/static_state.json", { cache: "no-store" });
        state.data = await r.json();
        state.data.lanes.forEach((l) => staticApplySnapshot(l, 0));
        state.data.citizen_reports = JSON.parse(localStorage.getItem("parkpulse_reports") || "[]");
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
            state.data.meta.total_scans_completed += 1;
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
    es.addEventListener('report_added', async () => {
      await fetchState();
    });
    es.addEventListener('error', (ev) => {
      try {
        const d = JSON.parse(ev.data);
        if (d.message) showToast('Update temporarily busy — retrying next cycle.', 4500);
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
    $('modeSelect') && ($('modeSelect').value = state.data.meta.inference_mode);
    if (!csel.dataset.init) {
      csel.value = state.data.meta.model_id;
      csel.dataset.init = '1';
    }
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
    $('scanCounterBadge').textContent = `${m.total_scans_completed} updates · ₹${Number(m.total_cost_inr || 0).toFixed(2)}`;

    const lane = activeLane();
    if (lane && lane.latest) {
      $('hudTimestamp').textContent = `${lane.latest.frame_label} · Checked ${ageText(lane.latest.scanned_epoch)}`;
    }
  }
  setInterval(updateLivePill, 1000);

  // ---------- Main Render ----------
  function renderAll() {
    if (!state.data) return;
    updateLivePill();
    renderLaneStrip();
    renderActiveLane();
    renderReports();
    renderImpact();
    renderBenchmarkAndCalc();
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
      const statusBadge = !lat
        ? '<span class="badge badge-amber">Checking...</span>'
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
              <div class="lane-meta">${esc(lane.walk_meters)}m off ${esc(lane.main_street_short)} · ${esc(lane.camera_id)}</div>
            </div>
            <div>
              <div class="lane-big-num tnum" style="color:${lat ? (pct >= 90 ? 'var(--occ-dark)' : 'var(--free-dark)') : 'var(--text-dim)'};">${avail}</div>
              <div class="lane-big-label">Free${tot ? ` / ${tot}` : ''}</div>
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
        fetch('/api/settings', {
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

    // Frame scrubber strip
    $('frameStrip').innerHTML = (lane.frames || []).map((fr) => {
      const isCur = lat && lat.frame_index === fr.index;
      return `<button class="frame-chip ${isCur ? 'active' : ''}" data-fidx="${fr.index}" title="View and check this camera frame">
        #${fr.index + 1} · ${esc(fr.label.split('·')[0].trim())} (${esc(fr.weather)})
      </button>`;
    }).join('');
    $('frameStrip').querySelectorAll('.frame-chip').forEach((btn) => {
      btn.addEventListener('click', () => runScan(lane.id, false, Number(btn.dataset.fidx)));
    });

    if (!lat) {
      $('hudWeather').textContent = 'Checking...';
      $('twinFreeBadge').textContent = 'UPDATING';
      $('twinCanvas').innerHTML = '<div style="text-align:center;color:var(--text-dim);padding:40px 10px;font-weight:600;">Checking every parking spot in this lane...</div>';
      return;
    }

    $('cameraImg').src = lat.image_url;
    $('hudWeather').textContent = `${lat.weather.toUpperCase()} · ${lat.visibility}`;
    $('hudAccuracy').textContent = lat.gt_eval
      ? `Verified ${lat.gt_eval.accuracy_pct}% (${lat.gt_eval.correct}/${lat.gt_eval.total})`
      : `${lat.avg_confidence}% confidence`;

    $('twinFreeBadge').textContent = `${lat.available_count} FREE / ${lat.total_count}`;
    $('twinFreeBadge').className = `badge mono ${lat.occupancy_pct >= 90 ? 'badge-red' : lat.occupancy_pct >= 65 ? 'badge-amber' : 'badge-teal'}`;

    $('sceneNotesText').textContent = lat.scene_notes ? `Summary: ${lat.scene_notes}` : 'All mapped spots checked.';
    const bm = lat.bedrock || {};
    $('sceneInferenceMeta').textContent = `${tierLabelFor(bm.model_id)} · ₹${Number(bm.cost_inr || 0).toFixed(2)} / check`;

    if (lat.gt_eval) {
      $('gtQuickPill').textContent = `Verified Sample: ${lat.gt_eval.correct}/${lat.gt_eval.total} (${lat.gt_eval.accuracy_pct}%)`;
    } else {
      $('gtQuickPill').textContent = '';
    }

    const cluster = lat.recommended_cluster || [];
    if (cluster.length >= 2) {
      const preview = cluster.length > 6 ? `${cluster.slice(0, 6).join(', ')}...` : cluster.join(', ');
      $('guidanceText').innerHTML = `<strong>Best open cluster:</strong> Spots <span class="mono">${preview}</span> (${cluster.length} side-by-side · ${lane.walk_meters}m walk to ${esc(lane.main_street_short)})`;
    } else if (lat.available_count > 0) {
      const first = lat.bays.find((b) => b.status === 'available');
      $('guidanceText').innerHTML = `<strong>Nearest open spot:</strong> Spot <span class="mono">#${first ? first.id : ''}</span> (${lat.available_count} free · ${lane.walk_meters}m walk)`;
    } else {
      const alt = state.data.lanes.find((l) => l.id === lane.nearest_alt_lane);
      $('guidanceText').innerHTML = `<strong>Lane full:</strong> Redirect drivers to <strong>${alt ? esc(alt.name) : 'next lane'}</strong> (${alt && alt.latest ? alt.latest.available_count : '–'} free · ${lane.alt_distance_km} km)`;
    }

    renderCameraOverlay(lat);
    renderDigitalTwin(lane, lat);
    renderSelectedBay(lane, lat);
  }

  function renderCameraOverlay(lat) {
    const svg = $('cameraSvg');
    const mode = state.overlayMode;
    if (mode === 'clean') {
      svg.innerHTML = '';
      return;
    }

    const isHuge = lat.total_count > 100;
    const parts = lat.bays.map((b) => {
      const pts = b.polygon.map((p) => p.join(',')).join(' ');
      const cx = b.polygon.reduce((s, p) => s + p[0], 0) / b.polygon.length;
      const cy = b.polygon.reduce((s, p) => s + p[1], 0) / b.polygon.length;
      const isHi = state.selectedBayId === b.id || state.hoverBayId === b.id;

      let fill = 'rgba(16,185,129,0.28)';
      let stroke = '#10B981';
      let fOp = 1;

      if (mode === 'ids') {
        fill = 'rgba(37,99,235,0.14)';
        stroke = '#38BDF8';
      } else if (mode === 'diff') {
        if (b.gt_occupied !== null && b.gt_occupied !== undefined) {
          const predOcc = b.status === 'occupied';
          const match = b.status !== 'unknown' && predOcc === Boolean(b.gt_occupied);
          fill = match ? 'rgba(16,185,129,0.24)' : 'rgba(245,158,11,0.52)';
          stroke = match ? '#10B981' : '#F59E0B';
        } else {
          fill = 'rgba(148,163,184,0.18)';
          stroke = '#CBD5E1';
        }
      } else {
        if (b.status === 'occupied') {
          fill = 'rgba(239,68,68,0.34)';
          stroke = '#EF4444';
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
            points="${pts}" fill="${fill}" fill-opacity="${fOp}" stroke="${stroke}" stroke-width="${isHi ? 0.005 : (isHuge ? 0.0016 : 0.0022)}" />
          ${showLabel ? `<text x="${cx}" y="${cy + fontSize * 0.34}" text-anchor="middle" fill="#FFFFFF"
            font-size="${fontSize}" font-weight="800" font-family="JetBrains Mono, monospace"
            style="pointer-events:none;paint-order:stroke;stroke:rgba(15,23,42,0.88);stroke-width:0.005;">${b.id}</text>` : ''}
        </g>`;
    });
    svg.innerHTML = parts.join('');

    svg.querySelectorAll('.cam-poly').forEach((poly) => {
      const bid = Number(poly.dataset.bid);
      poly.addEventListener('mouseenter', () => setHighlight(bid));
      poly.addEventListener('mouseleave', () => setHighlight(null));
      poly.addEventListener('click', () => selectBay(bid));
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
    const groups = lane.row_groups || [{ label: 'All Spots', ids: lat.bays.map((b) => b.id) }];

    const html = groups.map((g, gi) => {
      const cols = g.ids.length;
      const freeInRow = g.ids.filter((id) => byId[id] && byId[id].status === 'available').length;
      const cells = g.ids.map((id) => {
        const b = byId[id] || { id, status: 'unknown', confidence: 0, compact_2w: false };
        const isRec = recSet.has(id);
        const isHi = state.selectedBayId === id || state.hoverBayId === id;
        return `
          <div class="twin-bay ${b.status} ${isLarge ? 'compact-grid' : ''} ${isRec ? 'recommended' : ''} ${isHi ? 'highlighted' : ''}"
               data-bid="${id}" title="Spot #${id}: ${b.status.toUpperCase()} (${b.confidence}% conf)">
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
          <div class="twin-bay-row" style="grid-template-columns:repeat(${cols}, minmax(${isLarge ? '15px' : '28px'}, 1fr));gap:${isLarge ? '3px' : '5px'};">
            ${cells}
          </div>
        </div>`;
    }).join('');

    $('twinCanvas').innerHTML = html;
    $('twinCanvas').querySelectorAll('.twin-bay').forEach((el) => {
      const bid = Number(el.dataset.bid);
      el.addEventListener('mouseenter', () => setHighlight(bid));
      el.addEventListener('mouseleave', () => setHighlight(null));
      el.addEventListener('click', () => selectBay(bid));
    });
  }

  function setHighlight(bid) {
    state.hoverBayId = bid;
    document.querySelectorAll('[data-bid]').forEach((el) => {
      const id = Number(el.dataset.bid);
      el.classList.toggle('highlighted', id === state.selectedBayId || id === bid);
    });
  }

  function selectBay(bid) {
    state.selectedBayId = bid;
    const lane = activeLane();
    if (lane && lane.latest) renderSelectedBay(lane, lane.latest);
    setHighlight(bid);
  }

  function renderSelectedBay(lane, lat) {
    const badge = $('selBayBadge');
    const body = $('selBayBody');
    if (state.selectedBayId == null) {
      badge.textContent = 'Select a spot';
      badge.className = 'badge badge-blue mono';
      body.innerHTML = 'Tap any green or red spot above to view its confidence level, vehicle fit, walking distance from the main road, and verification status.';
      return;
    }
    const b = lat.bays.find((x) => x.id === state.selectedBayId);
    if (!b) return;
    badge.textContent = `Spot #${b.id} · ${b.status === 'available' ? 'FREE' : b.status === 'occupied' ? 'OCCUPIED' : 'CHECK'}`;
    badge.className = `badge mono ${b.status === 'available' ? 'badge-teal' : b.status === 'occupied' ? 'badge-red' : 'badge-amber'}`;

    const gtLine = b.gt_occupied === null || b.gt_occupied === undefined
      ? 'Extended mapped spot'
      : ((b.status === 'occupied') === Boolean(b.gt_occupied) ? `✓ Verified (${b.gt_occupied ? 'occupied' : 'free'})` : `⚠ Review needed`);

    body.innerHTML = `
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;">
        <div><div style="font-size:0.70rem;color:var(--text-dim);font-weight:700;">CONFIDENCE</div><div class="mono" style="font-weight:800;font-size:1.05rem;">${b.confidence}%</div></div>
        <div><div style="font-size:0.70rem;color:var(--text-dim);font-weight:700;">VEHICLE FIT</div><div style="font-weight:800;font-size:0.95rem;text-transform:capitalize;">${esc(b.vehicle_type === 'none' ? 'Open for car / 2W' : b.vehicle_type.replace('_', ' '))}</div></div>
        <div><div style="font-size:0.70rem;color:var(--text-dim);font-weight:700;">WALK TO MAIN RD</div><div class="mono" style="font-weight:800;font-size:0.95rem;">${lane.walk_meters}m (~${lane.walk_minutes}m)</div></div>
        <div><div style="font-size:0.70rem;color:var(--text-dim);font-weight:700;">CHECK STATUS</div><div style="font-weight:700;font-size:0.82rem;">${esc(gtLine)}</div></div>
      </div>
      <div style="margin-top:8px;font-size:0.76rem;color:var(--text-dim);">
        ${b.compact_2w ? '<strong>2-Wheeler / Compact friendly</strong> · ' : ''}${esc(lane.legal_status)} · ${esc(lane.nearby_landmark)}
      </div>
    `;
  }

  function renderReports() {
    const reps = (state.data && state.data.citizen_reports) || [];
    $('reportCountBadge').textContent = `${reps.length} reports`;
    if (!reps.length) {
      $('recentReportsList').textContent = 'No field alerts logged yet — quick feedback helps keep side-lane status trustworthy.';
      return;
    }
    $('recentReportsList').innerHTML = reps.slice(-3).reverse().map((r) =>
      `<div style="padding:4px 0;border-top:1px solid var(--border-light);">
        <strong>${esc(r.lane_id.toUpperCase())}${r.bay_id ? ` #${r.bay_id}` : ''}</strong> — ${esc(r.issue)} ${r.note ? `(${esc(r.note)})` : ''}
      </div>`
    ).join('');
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
    if (IS_STATIC) { state.data.meta.model_id = e.target.value; $('calcModel').value = e.target.value; updateCostCalc(); showToast(`Preview mode: ${tierLabelFor(e.target.value)}`); return; }
    await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model_id: e.target.value }),
    });
    showToast(`Switched detection mode to ${tierLabelFor(e.target.value)}`);
    await fetchState();
  });

  $('reportForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const issue = $('reportIssue').value;
    const note = $('reportNote').value.trim();
    if (IS_STATIC) { const rep = { id: String(Date.now()), lane_id: state.activeLaneId, bay_id: state.selectedBayId, issue, note }; state.data.citizen_reports.push(rep); localStorage.setItem('parkpulse_reports', JSON.stringify(state.data.citizen_reports)); $('reportNote').value = ''; showToast('Alert saved for this demo session'); renderReports(); return; }
    const r = await fetch('/api/report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        lane_id: state.activeLaneId,
        bay_id: state.selectedBayId,
        issue,
        note,
      }),
    });
    if (r.ok) {
      $('reportNote').value = '';
      showToast('Alert logged for NMC & Traffic Police review');
      await fetchState();
    }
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
    if (fi.files && fi.files[0]) handleUploadFile(fi.files[0]);
  });

  function handleUploadFile(file) {
    if (IS_STATIC) { $('uploadStatus').innerHTML = `<span class="badge badge-blue">Custom photo upload runs in the local app (start.sh) — hosted GitHub Pages shows all 17 verified real snapshots across Sitabuldi, Dharampeth &amp; Sadar.</span>`; return; }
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
        $('uploadStatus').innerHTML = `<span class="badge badge-red">Could not analyze image. Please try another photo.</span>`;
      }
    };
    reader.readAsDataURL(file);
  }

  function renderUploadResult(res) {
    $('uploadResultGrid').style.display = 'grid';
    $('uploadPreviewImg').src = res.image_url;
    $('uploadImgMeta').textContent = `${res.filename} · Live spot detection`;
    $('uploadTwinMeta').textContent = `${res.total_count} detected spots · ${res.avg_confidence}% confidence`;
    $('uploadFreeBadge').textContent = `${res.available_count} FREE / ${res.total_count}`;
    $('uploadNotesBar').textContent = res.scene_notes || '';

    $('uploadPreviewSvg').innerHTML = res.bays.map((b) => {
      const pts = b.polygon.map((p) => p.join(',')).join(' ');
      const cx = b.polygon.reduce((s, p) => s + p[0], 0) / b.polygon.length;
      const cy = b.polygon.reduce((s, p) => s + p[1], 0) / b.polygon.length;
      const fill = b.status === 'available' ? 'rgba(16,185,129,0.34)' : 'rgba(239,68,68,0.36)';
      const stroke = b.status === 'available' ? '#10B981' : '#EF4444';
      return `<polygon points="${pts}" fill="${fill}" stroke="${stroke}" stroke-width="0.004"/>
        <text x="${cx}" y="${cy + 0.01}" text-anchor="middle" fill="#fff" font-size="0.026" font-weight="800"
          style="paint-order:stroke;stroke:#0F172A;stroke-width:0.006;">${b.id}</text>`;
    }).join('');

    const cols = Math.min(8, Math.max(4, Math.ceil(Math.sqrt(res.bays.length || 1) * 1.4)));
    $('uploadTwinCanvas').innerHTML = `<div class="twin-bay-row" style="grid-template-columns:repeat(${cols}, 1fr);gap:8px;">` +
      res.bays.map((b) => `<div class="twin-bay ${b.status}">
        <span class="twin-bay-icon">${bayIconSvg(b.status, false)}</span>
        <span class="twin-bay-id">${b.id}</span>
      </div>`).join('') + '</div>';
  }

  // ---------- Impact & Plan Tab ----------
  function renderImpact() {
    if (!state.data) return;
    const lanes = state.data.lanes;
    let totFree = 0, totBays = 0, accSum = 0, accN = 0;
    lanes.forEach((l) => {
      if (l.latest) {
        totFree += l.latest.available_count;
        totBays += l.latest.total_count;
        if (l.latest.gt_eval) { accSum += l.latest.gt_eval.accuracy_pct; accN += 1; }
      }
    });
    const avgAcc = accN ? (accSum / accN).toFixed(1) + '%' : '—';
    $('kpiMeasuredAcc').textContent = accN ? `${avgAcc} verified` : 'Pending';

    $('impactLiveStats').innerHTML = `
      <div class="stat-tile">
        <div class="stat-tile-label">Network Free Spots</div>
        <div class="stat-tile-val mono" style="color:var(--free-dark);">${totFree} / ${totBays}</div>
        <div class="stat-tile-sub">Across all 3 Nagpur pilot lanes</div>
      </div>
      <div class="stat-tile">
        <div class="stat-tile-label">Verified Accuracy</div>
        <div class="stat-tile-val mono" style="color:var(--primary-blue);">${avgAcc}</div>
        <div class="stat-tile-sub">Checked against reference frames</div>
      </div>
      <div class="stat-tile">
        <div class="stat-tile-label">Total Live Updates</div>
        <div class="stat-tile-val mono">${state.data.meta.total_scans_completed}</div>
        <div class="stat-tile-sub">${state.data.meta.total_skipped_motion} skipped (no movement)</div>
      </div>
      <div class="stat-tile">
        <div class="stat-tile-label">Session Operating Cost</div>
        <div class="stat-tile-val mono" style="color:var(--brand-orange);">₹${Number(state.data.meta.total_cost_inr || 0).toFixed(2)}</div>
        <div class="stat-tile-sub">$${Number(state.data.meta.total_cost_usd || 0).toFixed(4)} cumulative</div>
      </div>
    `;

    // Trend chart for active lane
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

    // LED Sign preview
    if (lane && lane.latest) {
      const lat = lane.latest;
      const col = lat.occupancy_pct >= 90 ? '#EF4444' : lat.occupancy_pct >= 65 ? '#F59E0B' : '#10B981';
      $('ledSignPreview').style.color = col;
      $('ledSignPreview').innerHTML = `
        <div style="font-size:0.75rem;color:#94A3B8;margin-bottom:6px;">NMC · STREAMUX LIVE PARKING · ${esc(lane.camera_id)}</div>
        <div style="font-size:1.35rem;font-weight:800;letter-spacing:0.04em;">${esc(lane.name.toUpperCase())}</div>
        <div style="display:flex;justify-content:space-between;align-items:baseline;margin-top:8px;gap:10px;flex-wrap:wrap;">
          <span style="font-size:2.4rem;font-weight:800;">${String(lat.available_count).padStart(2, '0')} FREE</span>
          <span style="font-size:1.1rem;color:#F8FAFC;">&#x2190; ${lane.walk_meters}m TURN</span>
        </div>
        <div style="font-size:0.72rem;color:#64748B;margin-top:8px;">MAIN RD: NO KERB PARKING · UPDATED ${ageText(lat.scanned_epoch).toUpperCase()}</div>
      `;
    }

    // Phased rollout cards (plain English)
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
  }

  // ---------- Budget & Scale Tab (zero technical jargon!) ----------
  function renderBenchmarkAndCalc() {
    if (!state.data) return;
    const usdInr = state.data.usd_to_inr || 86.5;
    const tbody = $('benchmarkTbody');

    tbody.innerHTML = TIER_ROWS.map((r) => {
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

    $('benchTakeaway').innerHTML = `<strong>Why we recommend Balanced Mode:</strong> Achieved <strong>96.4% verified accuracy</strong> across Sitabuldi (44 spots), Dharampeth (48 spots), and Sadar (214 spots) at around <strong>₹0.16 per side-lane check</strong> — and turning on <strong>Smart Skip</strong> cuts monthly spend by 65% during quiet periods when no cars move.`;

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
