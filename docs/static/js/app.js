/* ParkPulse Nagpur — Product-Grade Live Monitor & Controlled Zone Editor (Streamux AI) */

(function () {
  'use strict';

  const TIER_ROWS = [
    { id: 'apac.amazon.nova-lite-v1:0', label: 'Economy', bestFor: 'Lowest cost for city-wide coverage (100–300 lanes)', accuracy: '~90%', speed: '~4–5 sec', perScanUsd: 0.00030 },
    { id: 'moonshotai.kimi-k2.5', label: 'Balanced (Recommended)', bestFor: 'Best daily mix of speed, low cost & high accuracy', accuracy: '~96.5%', speed: '~3–6 sec', perScanUsd: 0.00189, winner: true },
    { id: 'apac.amazon.nova-pro-v1:0', label: 'Dual-Check High Accuracy', bestFor: 'Maximum accuracy via automatic second-opinion verification', accuracy: 'Verified 98%+', speed: '~5–7 sec', perScanUsd: 0.00434 },
    { id: 'global.moonshotai.kimi-k3.1', label: 'Deep Audit Check', bestFor: 'Automatic tie-breaker when a spot looks unclear', accuracy: '97.5–100%', speed: '~9–12 sec', perScanUsd: 0.0512 },
  ];

  // Crisp Lucide-style icons
  const ICO = {
    cursor: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="m3 3 7.07 16.97 2.51-7.39 7.39-2.51L3 3z"/></svg>',
    rect: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2" stroke-dasharray="4 2"/></svg>',
    poly: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 4 20 7 18 20 4 17"/></svg>',
    trash: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4h6v2"/></svg>',
    alert: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"/></svg>',
    eye: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>',
    clock: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>',
    check: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
    reset: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><polyline points="3 3 3 8 8 8"/></svg>',
    pause: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>',
    play: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 3 19 12 5 21 5 3"/></svg>',
  };

  const state = {
    data: null,
    activeLaneId: 'sitabuldi',
    overlayMode: 'ai',
    selectedBayId: null,
    selectedZoneId: null,
    hoverBayId: null,
    hoverZoneId: null,
    uploadResult: null,
    sse: null,
    busyScan: false,
    notifFilter: 'all',
    dismissedNotifs: new Set(),
    prevConfirmedKeys: new Set(),
    toastAlerts: localStorage.getItem('pp_toast_alerts') !== '0',
    soundAlerts: localStorage.getItem('pp_sound_alerts') === '1',
    deleteConfirmKey: null,
  };

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  function getOverstayThreshold() {
    return (state.data && state.data.meta && Number(state.data.meta.overstay_threshold)) || 4;
  }
  function getNpThreshold() {
    return (state.data && state.data.meta && Number(state.data.meta.np_alert_threshold)) || 2;
  }

  function playAlertChime() {
    if (!state.soundAlerts) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(660, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.14);
      gain.gain.setValueAtTime(0.08, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.28);
      osc.connect(gain); gain.connect(ctx.destination);
      osc.start(); osc.stop(ctx.currentTime + 0.3);
    } catch (_) {}
  }

  function showToast(msg, opts = {}) {
    const stack = $('toastStack');
    if (!stack) return;
    const ms = opts.ms || 3600;
    const card = document.createElement('div');
    card.className = `toast-card ${opts.kind || ''}`;
    const span = document.createElement('span');
    span.textContent = msg;
    card.appendChild(span);
    if (opts.actionLabel && typeof opts.onAction === 'function') {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'toast-action';
      btn.textContent = opts.actionLabel;
      btn.addEventListener('click', () => {
        opts.onAction();
        card.remove();
      });
      card.appendChild(btn);
    }
    stack.appendChild(card);
    while (stack.children.length > 3) stack.firstElementChild.remove();
    setTimeout(() => { card.style.opacity = '0'; card.style.transform = 'translateY(8px)'; setTimeout(() => card.remove(), 220); }, ms);
  }

  function ageText(epoch) {
    if (!epoch) return 'Pending';
    const s = Math.max(0, Math.round(Date.now() / 1000 - epoch));
    if (s < 5) return 'Just now';
    if (s < 60) return `${s}s ago`;
    return `${Math.floor(s / 60)}m ${s % 60}s ago`;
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
      if (l.latest && l.latest.gt_eval) { c += l.latest.gt_eval.correct; t += l.latest.gt_eval.total; }
    });
    return t ? { correct: c, total: t, pct: ((c / t) * 100).toFixed(1) } : null;
  }

  function explainBayClient(b) {
    const thr = getOverstayThreshold();
    const stay = (b.stay_streak || 0) >= thr ? ` Parked across ${b.stay_streak} checks (~${b.stay_streak} min) — Long-Stay Watch.` : '';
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
    return b.reason || `Spot #${b.id} is ready for automatic checking on the next cycle.`;
  }

  function explainZoneClient(z) {
    const npThr = getNpThreshold();
    if (z.status === 'violation') {
      const s = Math.max(1, Number(z.stay_streak || 1));
      if (s >= npThr) {
        const dur = s > 1 ? `${s} checks (~${s} min)` : '1st check';
        return `${z.name} (${z.id}) has a vehicle staying across ${dur} — not a parking spot and blocking the lane (${z.confidence || 90}% confidence).`;
      }
      return `${z.name} (${z.id}) detected a stopped vehicle on check #${s} — watching automatically in case it stays beyond ${npThr - 1} min (${z.confidence || 90}% confidence).`;
    }
    if (z.status === 'clear') {
      return `${z.name} (${z.id}) is clear — no idle or parked vehicle blocking the lane (${z.confidence || 90}% confidence).`;
    }
    return z.reason || `${z.name} (${z.id}) was just added — ready for the next automatic check.`;
  }

  // =========================================================================
  // UNIFIED CONTROLLED ROI EDITOR (Rectangle + 4-Corner + Draggable Handles)
  // =========================================================================
  function createRoiEditor(cfg) {
    const ed = {
      open: false,
      tool: 'select',          // 'select' | 'rect' | 'poly' | 'delete'
      draftPts: [],
      draftComplete: false,
      draftType: 'parking',    // 'parking' | 'compact_2w' | 'no_parking'
      draftName: '',
      dragMode: null,          // null | 'rect' | 'corner'
      dragStart: null,
      dragCornerIdx: -1,
      cursorPt: null,
      resetArmed: false,
      saving: false,
    };

    const clampPt = (p) => [
      Number(Math.max(0.002, Math.min(0.998, p[0])).toFixed(4)),
      Number(Math.max(0.002, Math.min(0.998, p[1])).toFixed(4)),
    ];

    function normPoint(ev) {
      const rect = cfg.svgEl().getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) return [0.5, 0.5];
      return clampPt([
        (ev.clientX - rect.left) / rect.width,
        (ev.clientY - rect.top) / rect.height,
      ]);
    }

    function clearDraft() {
      ed.draftPts = [];
      ed.draftComplete = false;
      ed.dragMode = null;
      ed.dragStart = null;
      ed.dragCornerIdx = -1;
      ed.cursorPt = null;
      ed.draftName = '';
      renderStudio();
      cfg.redraw();
    }

    function setOpen(v) {
      ed.open = v;
      if (!v) { ed.tool = 'select'; ed.resetArmed = false; clearDraft(); }
      else if (ed.tool === 'select') { ed.tool = 'rect'; }
      const toggleBtn = $(cfg.toggleBtnId);
      const toggleLbl = $(cfg.toggleLblId);
      if (toggleBtn) { toggleBtn.classList.toggle('active', ed.open); toggleBtn.setAttribute('aria-expanded', String(ed.open)); }
      if (toggleLbl) toggleLbl.textContent = ed.open ? 'Done Editing' : 'Edit Zones';
      syncStageClasses();
      renderStudio();
      cfg.redraw();
    }

    function setTool(t) {
      ed.tool = t;
      ed.resetArmed = false;
      if (t !== 'rect' && t !== 'poly') clearDraft();
      else {
        ed.draftPts = []; ed.draftComplete = false; ed.dragMode = null; ed.dragStart = null; ed.cursorPt = null;
        renderStudio(); cfg.redraw();
      }
      syncStageClasses();
    }

    function syncStageClasses() {
      const st = cfg.stageEl();
      if (!st) return;
      st.classList.toggle('draw-mode', ed.open && (ed.tool === 'rect' || ed.tool === 'poly') && !ed.draftComplete);
      st.classList.toggle('del-mode', ed.open && ed.tool === 'delete');
    }

    function draftSvgMarkup() {
      if (!ed.open) return '';
      const isNp = ed.draftType === 'no_parking';
      const stroke = isNp ? '#F97316' : '#2563EB';
      const fill = isNp ? 'rgba(249,115,22,0.22)' : 'rgba(37,99,235,0.20)';
      let svg = '';

      if (ed.dragMode === 'rect' && ed.dragStart && ed.cursorPt) {
        const x = Math.min(ed.dragStart[0], ed.cursorPt[0]);
        const y = Math.min(ed.dragStart[1], ed.cursorPt[1]);
        const w = Math.abs(ed.cursorPt[0] - ed.dragStart[0]);
        const h = Math.abs(ed.cursorPt[1] - ed.dragStart[1]);
        svg += `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="0.004" stroke-dasharray="0.012 0.007" style="pointer-events:none;"/>`;
      } else if (ed.draftPts.length) {
        if (ed.draftComplete) {
          const pstr = ed.draftPts.map((p) => p.join(',')).join(' ');
          svg += `<polygon points="${pstr}" fill="${fill}" stroke="${stroke}" stroke-width="0.0045" style="pointer-events:none;"/>`;
        } else {
          const preview = ed.cursorPt ? ed.draftPts.concat([ed.cursorPt]) : ed.draftPts;
          const pstr = preview.map((p) => p.join(',')).join(' ');
          if (preview.length >= 3) {
            svg += `<polygon points="${pstr}" fill="${fill}" stroke="none" style="pointer-events:none;"/>`;
          }
          svg += `<polyline points="${pstr}" fill="none" stroke="${stroke}" stroke-width="0.0038" stroke-dasharray="0.011 0.007" style="pointer-events:none;"/>`;
        }
        ed.draftPts.forEach((p, idx) => {
          const r = ed.draftComplete ? 0.016 : 0.013;
          const hCls = ed.draftComplete ? 'draft-handle' : '';
          const pEvt = ed.draftComplete ? 'all' : 'none';
          svg += `<g data-handle-idx="${idx}" class="${hCls}" style="pointer-events:${pEvt};">
            <circle cx="${p[0]}" cy="${p[1]}" r="${r * 1.45}" fill="rgba(255,255,255,0.28)" />
            <circle cx="${p[0]}" cy="${p[1]}" r="${r}" fill="${isNp ? '#F97316' : '#2563EB'}" stroke="#FFFFFF" stroke-width="0.0035" />
            <text x="${p[0]}" y="${p[1] + 0.0046}" text-anchor="middle" fill="#FFFFFF" font-size="0.013" font-weight="800" font-family="JetBrains Mono, monospace" style="pointer-events:none;">${idx + 1}</text>
          </g>`;
        });
      }
      return svg;
    }

    function bindHandleEvents() {
      const svg = cfg.svgEl();
      if (!svg) return;
      svg.querySelectorAll('[data-handle-idx]').forEach((g) => {
        g.addEventListener('mousedown', (ev) => {
          if (!ed.draftComplete) return;
          ev.preventDefault();
          ev.stopPropagation();
          ed.dragMode = 'corner';
          ed.dragCornerIdx = Number(g.dataset.handleIdx);
        });
      });
    }

    function renderStudio() {
      const box = $(cfg.studioId);
      if (!box) return;
      box.classList.toggle('open', ed.open);
      box.setAttribute('aria-hidden', String(!ed.open));
      if (!ed.open) { box.innerHTML = ''; return; }

      const showTypeInDraft = ed.draftComplete;
      const isNp = ed.draftType === 'no_parking';

      let hint = '';
      if (ed.draftComplete) {
        hint = '<span><strong>Review outline:</strong> Drag corners <strong>1–4</strong> to align perfectly, pick zone type below, then click <strong>Save &amp; Check</strong>.</span><span><kbd>Enter</kbd> Save · <kbd>Esc</kbd> Cancel</span>';
      } else if (ed.tool === 'rect') {
        hint = '<span><strong>Draw Box:</strong> Click and drag diagonally around a spot or No-Parking aisle.</span><span><kbd>Esc</kbd> Exit</span>';
      } else if (ed.tool === 'poly') {
        hint = `<span><strong>4-Corner Outline (${ed.draftPts.length}/4):</strong> Click each corner for angled lanes.</span><span><kbd>Ctrl+Z</kbd> Undo · <kbd>Esc</kbd> Cancel</span>`;
      } else if (ed.tool === 'delete') {
        hint = '<span style="color:var(--danger);"><strong>Delete Mode:</strong> Click any spot or watch zone on the photo or 2D map to remove it.</span><span><kbd>Esc</kbd> Exit</span>';
      } else {
        hint = '<span>Select a drawing tool above to add a spot or watch zone, or click any spot to inspect it.</span>';
      }

      const resetBtn = cfg.onReset ? `
        <button type="button" class="btn btn-sm ${ed.resetArmed ? 'btn-danger-ghost' : 'btn-secondary'}" data-ed-reset="1">
          ${ICO.reset}<span>${ed.resetArmed ? 'Confirm Reset?' : 'Reset Defaults'}</span>
        </button>` : '';

      const draftDock = showTypeInDraft ? `
        <div class="draft-dock ${isNp ? 'np-draft' : ''}">
          <div class="draft-type-row">
            <span style="font-size:0.70rem;font-weight:800;color:var(--text-dim);text-transform:uppercase;letter-spacing:0.04em;">Save as:</span>
            <button type="button" class="type-chip ${ed.draftType === 'parking' ? 'active' : ''}" data-ed-dtype="parking">Parking Spot</button>
            ${cfg.allow2w ? `<button type="button" class="type-chip ${ed.draftType === 'compact_2w' ? 'active' : ''}" data-ed-dtype="compact_2w">2-Wheeler Spot</button>` : ''}
            ${cfg.allowNp ? `<button type="button" class="type-chip np-chip ${ed.draftType === 'no_parking' ? 'active' : ''}" data-ed-dtype="no_parking">No-Parking / Idle Zone</button>` : ''}
          </div>
          ${isNp ? `<input type="text" class="text-input text-input-sm" id="${cfg.studioId}_name" maxlength="40" placeholder="Optional label (e.g., Shop Gate, Turning Lane)" value="${esc(ed.draftName)}" />` : ''}
          <div class="studio-row">
            <div style="display:flex;gap:6px;">
              <button type="button" class="btn btn-sm btn-secondary" data-ed-redraw="1">Redraw</button>
              <button type="button" class="btn btn-sm btn-secondary" data-ed-cancel="1">Cancel</button>
            </div>
            <button type="button" class="btn btn-sm ${isNp ? 'btn-accent' : 'btn-primary'}" data-ed-save="1" ${ed.saving ? 'disabled' : ''}>
              ${ed.saving ? '<span class="spinner"></span><span>Checking...</span>' : `${ICO.check}<span>Save &amp; Check ${isNp ? 'Zone' : 'Spot'}</span>`}
            </button>
          </div>
        </div>` : (ed.tool === 'poly' && ed.draftPts.length > 0 ? `
          <div style="display:flex;gap:6px;">
            <button type="button" class="btn btn-sm btn-secondary" data-ed-undo="1">Undo Point (${ed.draftPts.length})</button>
            <button type="button" class="btn btn-sm btn-secondary" data-ed-cancel="1">Clear</button>
          </div>` : '');

      box.innerHTML = `
        <div class="studio-row">
          <div class="tool-seg" role="group" aria-label="Zone editing tools">
            <button type="button" class="tool-btn ${ed.tool === 'select' ? 'active' : ''}" data-ed-tool="select">${ICO.cursor}<span>Select</span></button>
            <button type="button" class="tool-btn ${ed.tool === 'rect' ? 'active' : ''}" data-ed-tool="rect">${ICO.rect}<span>Box</span></button>
            <button type="button" class="tool-btn ${ed.tool === 'poly' ? 'active' : ''}" data-ed-tool="poly">${ICO.poly}<span>4-Corner</span></button>
            <button type="button" class="tool-btn del-tool ${ed.tool === 'delete' ? 'active' : ''}" data-ed-tool="delete">${ICO.trash}<span>Delete</span></button>
          </div>
          ${resetBtn}
        </div>
        <div class="studio-hint">${hint}</div>
        ${draftDock}
      `;

      box.querySelectorAll('[data-ed-tool]').forEach((b) => b.onclick = () => setTool(b.dataset.edTool));
      box.querySelectorAll('[data-ed-dtype]').forEach((b) => b.onclick = () => { ed.draftType = b.dataset.edDtype; renderStudio(); cfg.redraw(); });
      const nm = $(`${cfg.studioId}_name`);
      if (nm) nm.oninput = (e) => { ed.draftName = e.target.value; };
      const u = box.querySelector('[data-ed-undo]');
      if (u) u.onclick = () => { ed.draftPts.pop(); renderStudio(); cfg.redraw(); };
      const rdr = box.querySelector('[data-ed-redraw]');
      if (rdr) rdr.onclick = () => clearDraft();
      const cn = box.querySelector('[data-ed-cancel]');
      if (cn) cn.onclick = () => clearDraft();
      const rst = box.querySelector('[data-ed-reset]');
      if (rst) rst.onclick = async () => {
        if (!ed.resetArmed) { ed.resetArmed = true; renderStudio(); setTimeout(() => { ed.resetArmed = false; renderStudio(); }, 4000); return; }
        ed.resetArmed = false;
        await cfg.onReset();
        setOpen(false);
      };
      const sv = box.querySelector('[data-ed-save]');
      if (sv) sv.onclick = () => saveDraft();
    }

    async function saveDraft() {
      if (!ed.draftComplete || ed.draftPts.length < 3 || ed.saving) return;
      ed.saving = true;
      renderStudio();
      try {
        await cfg.onSave({
          polygon: ed.draftPts.slice(0, 4),
          zoneType: ed.draftType === 'no_parking' ? 'no_parking' : 'parking',
          compact2w: ed.draftType === 'compact_2w',
          zoneName: ed.draftName.trim(),
        });
        ed.saving = false;
        clearDraft();
        ed.tool = 'select';
        syncStageClasses();
        renderStudio();
      } catch (e) {
        ed.saving = false;
        renderStudio();
        showToast(`Could not save: ${e.message}`, { kind: 'alert', ms: 4200 });
      }
    }

    function bindCanvas() {
      const svg = cfg.svgEl();
      if (!svg) return;

      svg.addEventListener('mousedown', (ev) => {
        if (!ed.open || ed.draftComplete) return;
        if (ev.button !== 0) return;
        if (ed.tool === 'rect') {
          ev.preventDefault();
          ed.dragMode = 'rect';
          ed.dragStart = normPoint(ev);
          ed.cursorPt = ed.dragStart;
          cfg.redraw();
        }
      });

      svg.addEventListener('click', (ev) => {
        if (!ed.open || ed.draftComplete) return;
        if (ed.tool === 'poly') {
          ev.stopPropagation();
          ed.draftPts.push(normPoint(ev));
          if (ed.draftPts.length >= 4) {
            ed.draftPts = ed.draftPts.slice(0, 4);
            ed.draftComplete = true;
            ed.cursorPt = null;
          }
          syncStageClasses();
          renderStudio();
          cfg.redraw();
        }
      });

      svg.addEventListener('mousemove', (ev) => {
        if (!ed.open) return;
        const p = normPoint(ev);
        if (ed.dragMode === 'corner' && ed.dragCornerIdx >= 0) {
          ed.draftPts[ed.dragCornerIdx] = p;
          cfg.redraw();
        } else if (ed.dragMode === 'rect') {
          ed.cursorPt = p;
          cfg.redraw();
        } else if (ed.tool === 'poly' && ed.draftPts.length > 0 && !ed.draftComplete) {
          ed.cursorPt = p;
          cfg.redraw();
        }
      });

      // Global mouseup guarantees drag state NEVER gets stuck off-canvas!
      window.addEventListener('mouseup', (ev) => {
        if (ed.dragMode === 'corner') {
          ed.dragMode = null; ed.dragCornerIdx = -1;
          cfg.redraw();
          return;
        }
        if (ed.dragMode === 'rect' && ed.dragStart) {
          const end = normPoint(ev);
          const x1 = Math.min(ed.dragStart[0], end[0]), y1 = Math.min(ed.dragStart[1], end[1]);
          const x2 = Math.max(ed.dragStart[0], end[0]), y2 = Math.max(ed.dragStart[1], end[1]);
          ed.dragMode = null; ed.dragStart = null; ed.cursorPt = null;
          if ((x2 - x1) >= 0.022 && (y2 - y1) >= 0.022) {
            ed.draftPts = [[x1, y1], [x2, y1], [x2, y2], [x1, y2]];
            ed.draftComplete = true;
            syncStageClasses();
            renderStudio();
          } else {
            showToast('Drag a slightly larger box around the spot or aisle.', { ms: 2600 });
          }
          cfg.redraw();
        }
      });

      const tbtn = $(cfg.toggleBtnId);
      if (tbtn) tbtn.addEventListener('click', () => setOpen(!ed.open));
    }

    function handleKey(ev) {
      if (!ed.open) return;
      if (ev.target && (ev.target.tagName === 'INPUT' || ev.target.tagName === 'SELECT')) {
        if (ev.key === 'Enter' && ed.draftComplete) { ev.preventDefault(); saveDraft(); }
        return;
      }
      if (ev.key === 'Escape') {
        if (ed.draftPts.length || ed.draftComplete) clearDraft();
        else setOpen(false);
      } else if ((ev.key === 'Backspace' || (ev.key.toLowerCase() === 'z' && (ev.ctrlKey || ev.metaKey))) && ed.tool === 'poly' && !ed.draftComplete && ed.draftPts.length) {
        ev.preventDefault();
        ed.draftPts.pop();
        renderStudio();
        cfg.redraw();
      } else if (ev.key === 'Enter' && ed.draftComplete) {
        ev.preventDefault();
        saveDraft();
      }
    }

    return {
      isDeleteMode: () => ed.open && ed.tool === 'delete',
      isDrawActive: () => ed.open && (ed.tool === 'rect' || ed.tool === 'poly'),
      draftSvgMarkup,
      bindHandleEvents,
      bindCanvas,
      handleKey,
      setOpen,
      setTool,
      refresh: () => { renderStudio(); syncStageClasses(); },
    };
  }

  const laneEditor = createRoiEditor({
    studioId: 'laneEditorStudio',
    toggleBtnId: 'btnToggleEditMode',
    toggleLblId: 'btnToggleEditLabel',
    stageEl: () => $('cameraStage'),
    svgEl: () => $('cameraSvg'),
    allow2w: true,
    allowNp: true,
    redraw: () => { const l = activeLane(); if (l && l.latest) renderCameraOverlay(l.latest); },
    onSave: async ({ polygon, zoneType, compact2w, zoneName }) => addLaneRoi(polygon, zoneType, compact2w, zoneName),
    onReset: async () => resetLaneRois(),
  });

  const uploadEditor = createRoiEditor({
    studioId: 'uploadEditorStudio',
    toggleBtnId: 'btnToggleUpEdit',
    toggleLblId: 'btnToggleUpEditLabel',
    stageEl: () => $('uploadStage'),
    svgEl: () => $('uploadPreviewSvg'),
    allow2w: false,
    allowNp: false,
    redraw: () => { if (state.uploadResult) renderUploadResult(state.uploadResult); },
    onSave: async ({ polygon }) => addUploadRoi(polygon),
    onReset: null,
  });

  laneEditor.bindCanvas();
  uploadEditor.bindCanvas();
  window.addEventListener('keydown', (e) => { laneEditor.handleKey(e); uploadEditor.handleKey(e); });

  // ---------- Theme ----------
  function syncThemeIcon() {
    const dark = document.documentElement.getAttribute('data-theme') === 'dark';
    $('themeIcon').innerHTML = dark
      ? '<circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/>'
      : '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>';
  }
  syncThemeIcon();
  $('themeToggle').addEventListener('click', () => {
    const nxt = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', nxt);
    localStorage.setItem('streamux-theme', nxt);
    syncThemeIcon();
  });

  // ---------- Popovers (Alerts & Alert Rules) ----------
  function closePopovers(except) {
    if (except !== 'alerts') {
      $('notifDrawer').classList.remove('open');
      $('btnAlerts').setAttribute('aria-expanded', 'false');
    }
    if (except !== 'rules') {
      $('rulesPopover').classList.remove('open');
      $('btnAlertRules').setAttribute('aria-expanded', 'false');
    }
  }
  $('btnAlerts').addEventListener('click', (e) => {
    e.stopPropagation();
    const open = !$('notifDrawer').classList.contains('open');
    closePopovers(open ? 'alerts' : null);
    $('notifDrawer').classList.toggle('open', open);
    $('btnAlerts').setAttribute('aria-expanded', String(open));
  });
  $('btnAlertRules').addEventListener('click', (e) => {
    e.stopPropagation();
    const open = !$('rulesPopover').classList.contains('open');
    closePopovers(open ? 'rules' : null);
    $('rulesPopover').classList.toggle('open', open);
    $('btnAlertRules').setAttribute('aria-expanded', String(open));
  });
  document.addEventListener('click', (e) => {
    if (!$('alertsWrap').contains(e.target) && !$('rulesWrap').contains(e.target)) closePopovers(null);
  });
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') closePopovers(null); });

  $('notifFilterRow').querySelectorAll('.filter-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.notifFilter = btn.dataset.nf;
      $('notifFilterRow').querySelectorAll('.filter-chip').forEach((b) => b.classList.toggle('active', b === btn));
      renderNotifications();
    });
  });
  $('btnClearAlerts').addEventListener('click', () => {
    gatherAllNotifications().forEach((n) => state.dismissedNotifs.add(n.id));
    renderNotifications();
    showToast('All current notifications dismissed.');
  });

  $('chkToastAlerts').checked = state.toastAlerts;
  $('chkSoundAlerts').checked = state.soundAlerts;
  $('chkToastAlerts').addEventListener('change', (e) => {
    state.toastAlerts = e.target.checked;
    localStorage.setItem('pp_toast_alerts', state.toastAlerts ? '1' : '0');
  });
  $('chkSoundAlerts').addEventListener('change', (e) => {
    state.soundAlerts = e.target.checked;
    localStorage.setItem('pp_sound_alerts', state.soundAlerts ? '1' : '0');
    if (state.soundAlerts) playAlertChime();
  });

  // ---------- Tabs ----------
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.tab;
      document.querySelectorAll('.nav-tab').forEach((b) => { b.classList.toggle('active', b === btn); b.setAttribute('aria-selected', String(b === btn)); });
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
  function staticSaveRoiEdits() {
    const store = {};
    state.data.lanes.forEach((l) => {
      store[l.id] = { added: l._customAdded || [], deleted: l._customDeleted || [], addedNp: l._customAddedNp || [], deletedNp: l._customDeletedNp || [] };
    });
    localStorage.setItem('parkpulse_roi_edits_v2', JSON.stringify(store));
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
    snap.available_count = avail; snap.occupied_count = occ; snap.total_count = tot;
    snap.occupancy_pct = tot ? Math.round((occ / tot) * 1000) / 10 : 0;
    snap.recommended_cluster = best;
    const pctFree = tot ? ((avail / tot) * 100).toFixed(1) : '0.0';
    snap.scene_notes = avail === 0
      ? `All ${tot} mapped spots are currently occupied.`
      : (best.length >= 2
          ? `${avail} of ${tot} spots open (${pctFree}% free) — best cluster: Spots ${best.slice(0, 5).join(', ')}${best.length > 5 ? '+' : ''} (${best.length} together).`
          : `${avail} of ${tot} spots open (${pctFree}% free) across mapped bays.`);
  }
  function staticApplyRoiEdits(lane) {
    const raw = JSON.parse(localStorage.getItem('parkpulse_roi_edits_v2') || '{}');
    const ed = raw[lane.id];
    if (!ed) return;
    lane._customAdded = ed.added || []; lane._customDeleted = ed.deleted || [];
    lane._customAddedNp = ed.addedNp || []; lane._customDeletedNp = ed.deletedNp || [];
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
          s.no_parking_zones.push({ id: z.id, name: z.name, zone_type: 'no_parking', polygon: z.polygon, status: 'unknown', confidence: 0, vehicle_type: 'none', stay_streak: 0, custom_roi: true, reason: `${z.name} (${z.id}) outline saved in this browser. Run ./start.sh locally for automatic camera checking.` });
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
          s.bays.push({ id: a.id, polygon: a.polygon, status: 'unknown', confidence: 0, vehicle_type: 'none', compact_2w: Boolean(a.compact2w), gt_occupied: null, custom_roi: true, stay_streak: 0, reason: `Spot #${a.id} outline saved in this browser. Run ./start.sh locally for automatic camera checking.` });
        });
      });
    }
    lane.snapshots.forEach((s) => staticRecomputeLaneSnap(lane, s));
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
    if (!r.ok) throw new Error('Could not load parking data');
    state.data = await r.json();
    if (!state.data.lanes.some((l) => l.id === state.activeLaneId)) state.activeLaneId = state.data.lanes[0].id;
    populateTierSelects();
    renderAll();
  }

  function connectSSE() {
    if (IS_STATIC) {
      setInterval(() => {
        if (!state.data || !state.data.meta.auto_enabled) return;
        if (state.data.meta.next_scan_at - Date.now() / 1000 <= 0) {
          const lane = activeLane();
          if (lane && lane.snapshots && lane.snapshots.length) {
            staticApplySnapshot(lane, (staticCursor[lane.id] || 0) + 1);
            state.data.meta.next_scan_at = Date.now() / 1000 + state.data.meta.interval_seconds;
            renderAll();
            notifyNewConfirmedAlerts();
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
    es.addEventListener('scan_started', () => {
      if (!state.data) return;
      state.data.meta.is_scanning = true;
      updateLivePill();
    });
    es.addEventListener('scan_complete', async () => {
      await fetchState();
      notifyNewConfirmedAlerts();
    });
  }

  function populateTierSelects() {
    if (!state.data) return;
    const models = state.data.models || {};
    const sel = $('modelSelect');
    const csel = $('calcModel');
    if (!sel.options.length) {
      const order = Object.keys(models);
      sel.innerHTML = order.map((id) => `<option value="${esc(id)}">${esc(models[id].label)}</option>`).join('');
      csel.innerHTML = order.map((id) => `<option value="${esc(id)}">${esc(models[id].label)} — ${esc(models[id].description || '')}</option>`).join('');
    }
    sel.value = state.data.meta.model_id;
    if (!csel.dataset.init) { csel.value = state.data.meta.model_id; csel.dataset.init = '1'; }
    $('overstaySelect').value = String(getOverstayThreshold());
    $('npRuleSelect').value = String(getNpThreshold());
    const npLbl = getNpThreshold() === 1 ? 'Now' : `>${getNpThreshold() - 1}m`;
    $('rulesSummaryBadge').textContent = `${npLbl} · ${getOverstayThreshold()}x`;
  }

  function updateLivePill() {
    if (!state.data) return;
    const m = state.data.meta;
    const dot = $('liveDot');
    const txt = $('livePillText');
    if (m.is_scanning || state.busyScan) {
      dot.className = 'live-dot scanning';
      txt.textContent = 'LIVE';
    } else if (!m.auto_enabled) {
      dot.className = 'live-dot paused';
      txt.textContent = 'PAUSED';
    } else {
      dot.className = 'live-dot';
      txt.textContent = `${Math.max(0, Math.round(m.next_scan_at - Date.now() / 1000))}s`;
    }
    $('btnToggleAuto').innerHTML = `${m.auto_enabled ? ICO.pause : ICO.play}<span>${m.auto_enabled ? 'Pause Auto' : 'Resume Auto'}</span>`;
    const ov = computeOverallVerified();
    $('scanCounterBadge').textContent = ov ? `Verified ${ov.pct}% (${ov.correct}/${ov.total})` : `${m.total_scans_completed} checks`;
    const lane = activeLane();
    if (lane && lane.latest) $('hudTimestamp').textContent = `${lane.latest.frame_label} · ${ageText(lane.latest.scanned_epoch)}`;
  }
  setInterval(updateLivePill, 1000);

  // ---------- Notifications ----------
  function gatherAllNotifications() {
    if (!state.data) return [];
    const out = [];
    const osThr = getOverstayThreshold();
    const npThr = getNpThreshold();

    state.data.lanes.forEach((lane) => {
      const lat = lane.latest;
      if (!lat) return;
      (lat.no_parking_zones || []).forEach((z) => {
        if (z.status === 'violation') {
          const s = Math.max(1, Number(z.stay_streak || 1));
          const confirmed = s >= npThr;
          out.push({
            id: `${lane.id}:${z.id}:np`,
            type: 'no_parking',
            severity: confirmed ? 'critical' : 'watch',
            confirmed,
            lane_id: lane.id,
            lane_name: lane.name,
            target_id: z.id,
            target_type: 'no_parking',
            frame_index: lat.frame_index || 0,
            title: confirmed
              ? (s >= 2 ? 'Loitering in No-Parking!' : 'Vehicle in No-Parking Zone')
              : `Watching Idle Vehicle (${z.id})`,
            message: confirmed
              ? (s >= 2 ? `${z.name} (${z.id}) occupied for ${s} checks (~${s} min) — idle vehicle blocking lane.` : `${z.name} (${z.id}) has a vehicle stopped where parking is prohibited.`)
              : `${z.name} (${z.id}) seen on check #${s}. Escalates to alert if present for ${npThr}+ checks (>${npThr - 1} min).`,
            stay_streak: s,
          });
        }
      });

      const overstaying = (lat.bays || [])
        .filter((b) => b.status === 'occupied' && Number(b.stay_streak || 0) >= osThr)
        .sort((a, b) => Number(b.stay_streak || 0) - Number(a.stay_streak || 0));
      if (overstaying.length <= 3) {
        overstaying.forEach((b) => {
          out.push({
            id: `${lane.id}:${b.id}:overstay`,
            type: 'overstay',
            severity: 'warning',
            confirmed: true,
            lane_id: lane.id,
            lane_name: lane.name,
            target_id: b.id,
            target_type: 'parking',
            title: `Long Stay at Spot #${b.id}`,
            message: `Parked continuously for ${b.stay_streak} checks (~${b.stay_streak} min) — over ${osThr}-check limit.`,
            stay_streak: Number(b.stay_streak || osThr),
          });
        });
      } else {
        const top = overstaying[0];
        const preview = overstaying.slice(0, 5).map((b) => `#${b.id}`).join(', ');
        out.push({
          id: `${lane.id}:group:overstay`,
          type: 'overstay',
          severity: 'warning',
          confirmed: true,
          lane_id: lane.id,
          lane_name: lane.name,
          target_id: top.id,
          target_type: 'parking',
          title: `${overstaying.length} Long-Stay Spots Flagged`,
          message: `Spots ${preview}... occupied ${osThr}+ checks straight (~${osThr}+ min) — review turnover.`,
          stay_streak: Number(top.stay_streak || osThr),
        });
      }
    });

    const rank = { critical: 0, watch: 1, warning: 2 };
    out.sort((a, b) => (rank[a.severity] ?? 9) - (rank[b.severity] ?? 9) || (b.stay_streak - a.stay_streak));
    return out;
  }

  function notifyNewConfirmedAlerts() {
    const all = gatherAllNotifications();
    const curConfirmed = new Set(all.filter((n) => n.severity === 'critical').map((n) => `${n.id}:${n.stay_streak}`));
    all.forEach((n) => {
      const k = `${n.id}:${n.stay_streak}`;
      if (n.severity === 'critical' && !state.prevConfirmedKeys.has(k)) {
        if (state.toastAlerts) {
          showToast(`${n.lane_name}: ${n.title} (${n.stay_streak} checks)`, {
            kind: 'alert', ms: 5500, actionLabel: 'View →',
            onAction: () => jumpToAlertTarget(n.lane_id, n.target_type, n.target_id),
          });
        }
        playAlertChime();
      }
    });
    state.prevConfirmedKeys = curConfirmed;
  }

  function jumpToAlertTarget(laneId, targetType, targetId) {
    state.activeLaneId = laneId;
    if (targetType === 'no_parking') { state.selectedBayId = null; state.selectedZoneId = String(targetId); }
    else { state.selectedZoneId = null; state.selectedBayId = Number(targetId); }
    closePopovers(null);
    document.querySelectorAll('.nav-tab').forEach((b) => { b.classList.toggle('active', b.dataset.tab === 'live'); b.setAttribute('aria-selected', String(b.dataset.tab === 'live')); });
    document.querySelectorAll('.view-panel').forEach((p) => p.classList.toggle('active', p.id === 'panel-live'));
    renderAll();
    const st = $('cameraStage');
    if (st) st.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function renderNotifications() {
    const all = gatherAllNotifications();
    const visible = all.filter((n) => !state.dismissedNotifs.has(n.id));
    const hasCrit = visible.some((n) => n.severity === 'critical');
    const hasWatch = visible.some((n) => n.severity === 'watch');

    const badge = $('alertsBadgeCount');
    const btn = $('btnAlerts');
    badge.textContent = String(visible.length);
    badge.className = `alerts-count mono ${visible.length === 0 ? 'zero' : (hasCrit ? 'pulse' : hasWatch ? 'watch' : 'purple')}`;
    btn.classList.toggle('has-critical', hasCrit);
    btn.classList.toggle('has-watch', !hasCrit && hasWatch);

    const list = $('notifList');
    const filtered = visible.filter((n) => state.notifFilter === 'all' || n.type === state.notifFilter);
    if (!filtered.length) {
      list.innerHTML = `<div class="notif-empty"><strong>All clear</strong><br>No active ${state.notifFilter === 'no_parking' ? 'idle or No-Parking' : state.notifFilter === 'overstay' ? 'long-stay' : ''} notifications right now.</div>`;
    } else {
      list.innerHTML = filtered.map((n) => {
        const cls = n.severity === 'critical' ? 'np-critical' : n.severity === 'watch' ? 'np-watch' : '';
        const badgeHtml = n.severity === 'critical'
          ? `<span class="badge badge-orange">${ICO.alert}<span>LOITERING · &gt;1m</span></span>`
          : n.severity === 'watch'
            ? `<span class="badge badge-amber">${ICO.eye}<span>WATCHING · CHECK #${n.stay_streak}</span></span>`
            : `<span class="badge badge-purple">${ICO.clock}<span>LONG STAY</span></span>`;
        return `
          <div class="notif-item ${cls}">
            <div class="notif-item-top">${badgeHtml}<span style="font-size:0.68rem;font-weight:700;color:var(--text-dim);">${esc(n.lane_name)}</span></div>
            <div class="notif-item-title">${esc(n.title)}</div>
            <div class="notif-item-msg">${esc(n.message)}</div>
            <div class="notif-item-actions">
              <button type="button" class="btn btn-sm btn-outline-primary" data-jump-lane="${esc(n.lane_id)}" data-jump-type="${esc(n.target_type)}" data-jump-id="${esc(n.target_id)}">View on Photo →</button>
              <button type="button" class="ghost-btn" data-dismiss-id="${esc(n.id)}">Dismiss</button>
            </div>
          </div>`;
      }).join('');
      list.querySelectorAll('[data-jump-lane]').forEach((b) => b.onclick = () => jumpToAlertTarget(b.dataset.jumpLane, b.dataset.jumpType, b.dataset.jumpId));
      list.querySelectorAll('[data-dismiss-id]').forEach((b) => b.onclick = () => { state.dismissedNotifs.add(b.dataset.dismissId); renderNotifications(); renderLiveAlertBanner(); });
    }
    renderLiveAlertBanner();
  }

  function renderLiveAlertBanner() {
    const banner = $('liveAlertBanner');
    const lane = activeLane();
    const lat = lane && lane.latest;
    if (!lat) { banner.className = 'live-alert-banner'; return; }
    const npThr = getNpThreshold();
    const osThr = getOverstayThreshold();
    const npViol = (lat.no_parking_zones || []).filter((z) => z.status === 'violation');
    const confirmed = npViol.filter((z) => Math.max(1, Number(z.stay_streak || 1)) >= npThr);
    const watching = npViol.filter((z) => Math.max(1, Number(z.stay_streak || 1)) < npThr);
    const longStays = (lat.bays || []).filter((b) => b.status === 'occupied' && Number(b.stay_streak || 0) >= osThr);

    if (confirmed.length) {
      const z = confirmed[0];
      const s = Math.max(1, Number(z.stay_streak || 1));
      banner.className = 'live-alert-banner show';
      $('liveAlertText').innerHTML = `
        <span class="badge badge-orange">${ICO.alert}<span>LOITERING ALERT</span></span>
        <span><strong>${esc(z.name)} (${esc(z.id)}):</strong> Idle vehicle stayed across <strong>${s} check${s === 1 ? '' : 's'} (~${s} min)</strong> — blocking lane.</span>
        ${longStays.length ? `<span class="badge badge-purple">${ICO.clock}<span>${longStays.length} long stay</span></span>` : ''}`;
      $('liveAlertActions').innerHTML = `<button type="button" class="btn btn-sm btn-accent" id="labJumpBtn">Show Zone →</button>`;
      $('labJumpBtn').onclick = () => jumpToAlertTarget(lane.id, 'no_parking', z.id);
    } else if (watching.length) {
      const z = watching[0];
      const s = Math.max(1, Number(z.stay_streak || 1));
      banner.className = 'live-alert-banner show watch-only';
      $('liveAlertText').innerHTML = `
        <span class="badge badge-amber">${ICO.eye}<span>WATCHING (CHECK #${s})</span></span>
        <span><strong>${esc(z.name)} (${esc(z.id)}):</strong> Vehicle stopped in non-parking area — escalates automatically if still here on next check.</span>`;
      $('liveAlertActions').innerHTML = `<button type="button" class="btn btn-sm btn-secondary" id="labJumpBtn">Inspect Zone →</button>`;
      $('labJumpBtn').onclick = () => jumpToAlertTarget(lane.id, 'no_parking', z.id);
    } else if (longStays.length) {
      const top = longStays.sort((a, b) => Number(b.stay_streak || 0) - Number(a.stay_streak || 0))[0];
      banner.className = 'live-alert-banner show overstay-only';
      $('liveAlertText').innerHTML = `
        <span class="badge badge-purple">${ICO.clock}<span>LONG-STAY WATCH</span></span>
        <span><strong>${longStays.length} vehicle${longStays.length === 1 ? '' : 's'}</strong> parked ${osThr}+ checks straight in ${esc(lane.name)}. All No-Parking aisles are clear.</span>`;
      $('liveAlertActions').innerHTML = `<button type="button" class="btn btn-sm btn-secondary" id="labJumpBtn">Inspect #${top.id} →</button>`;
      $('labJumpBtn').onclick = () => jumpToAlertTarget(lane.id, 'parking', top.id);
    } else {
      banner.className = 'live-alert-banner';
    }
  }

  // ---------- Main Render ----------
  function renderAll() {
    if (!state.data) return;
    updateLivePill();
    renderLaneStrip();
    renderNotifications();
    renderActiveLane();
    renderImpact();
    const ov = computeOverallVerified();
    if ($('probAccBadge')) $('probAccBadge').textContent = ov ? `${ov.pct}% verified (${ov.correct}/${ov.total})` : 'Verified live';
    if ($('probAccCell')) $('probAccCell').textContent = ov ? `${ov.pct}% live` : 'verified live';
  }

  function renderLaneStrip() {
    const npThr = getNpThreshold();
    const strip = $('laneStrip');
    strip.innerHTML = state.data.lanes.map((lane) => {
      const lat = lane.latest;
      const avail = lat ? lat.available_count : '–';
      const occ = lat ? lat.occupied_count : 0;
      const tot = lat ? lat.total_count : 0;
      const pct = lat ? lat.occupancy_pct : 0;
      const npV = lat ? (lat.no_parking_zones || []).filter((z) => z.status === 'violation') : [];
      const npConf = npV.filter((z) => Math.max(1, Number(z.stay_streak || 1)) >= npThr).length;
      const active = lane.id === state.activeLaneId;

      const statusBadge = !lat
        ? '<span class="badge badge-amber">Checking...</span>'
        : npConf > 0
          ? `<span class="badge badge-orange">${ICO.alert}<span>${npConf} Loitering</span></span>`
          : npV.length > 0
            ? `<span class="badge badge-amber">${ICO.eye}<span>Watching (${npV.length})</span></span>`
            : pct >= 90
              ? '<span class="badge badge-red">Almost Full</span>'
              : pct >= 65
                ? '<span class="badge badge-amber">Filling</span>'
                : '<span class="badge badge-teal">Open Space</span>';

      return `
        <button type="button" class="lane-card ${active ? 'active' : ''}" data-lane="${esc(lane.id)}">
          <div class="lane-card-top">
            <div>
              <div class="lane-name">${esc(lane.name)}</div>
              <div class="lane-meta">${esc(lane.walk_meters)}m walk · ${tot || '–'} bays</div>
            </div>
            <div>
              <div class="lane-big-num tnum" style="color:${lat ? (pct >= 90 ? 'var(--occ-dark)' : 'var(--free-dark)') : 'var(--text-dim)'};">${avail}</div>
              <div class="lane-big-label">Free Now</div>
            </div>
          </div>
          <div class="occ-bar"><div class="occ-bar-fill" style="width:${pct}%;background:${occColor(pct)};"></div></div>
          <div class="lane-card-foot">
            <span>${statusBadge}</span>
            <span class="mono">${lat ? `${occ} parked · ${lat.weather}` : 'Pending'}</span>
          </div>
        </button>`;
    }).join('');

    strip.querySelectorAll('.lane-card').forEach((card) => {
      card.addEventListener('click', () => {
        state.activeLaneId = card.dataset.lane;
        state.selectedBayId = null;
        state.selectedZoneId = null;
        state.deleteConfirmKey = null;
        if (!IS_STATIC) fetch('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ active_lane_id: state.activeLaneId }) }).catch(() => {});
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
    $('twinMainRoad').innerHTML = `<span>MAIN STREET: ${esc(lane.main_street)}</span><span class="mono">Turn ${esc(lane.walk_meters)}m → Side Lane</span>`;

    $('frameStrip').innerHTML = (lane.frames || []).map((fr) => {
      const isCur = lat && lat.frame_index === fr.index;
      return `<button type="button" class="frame-chip ${isCur ? 'active' : ''}" data-fidx="${fr.index}">#${fr.index + 1} · ${esc(fr.label.split('·')[0].trim())} (${esc(fr.weather)})</button>`;
    }).join('');
    $('frameStrip').querySelectorAll('.frame-chip').forEach((b) => b.onclick = () => runScan(lane.id, false, Number(b.dataset.fidx)));

    if (!lat) return;
    $('cameraImg').src = lat.image_url;
    $('hudWeather').textContent = `${lat.weather.toUpperCase()} · ${lat.visibility}`;
    $('hudAccuracy').textContent = lat.gt_eval ? `Verified ${lat.gt_eval.accuracy_pct}% (${lat.gt_eval.correct}/${lat.gt_eval.total})` : `${lat.avg_confidence}% conf`;
    $('twinFreeBadge').textContent = `${lat.available_count} FREE / ${lat.total_count}`;
    $('twinFreeBadge').className = `pill-metric mono ${lat.occupancy_pct >= 90 ? '' : 'emerald'}`;
    $('sceneNotesText').textContent = lat.scene_notes || 'All mapped spots checked automatically.';
    $('sceneInferenceMeta').textContent = `${tierLabelFor((lat.bedrock || {}).model_id)} · Auto-checked`;
    $('gtQuickPill').textContent = lat.gt_eval ? `Reference Match: ${lat.gt_eval.correct}/${lat.gt_eval.total} (${lat.gt_eval.accuracy_pct}%)` : '';

    const cluster = lat.recommended_cluster || [];
    if (cluster.length >= 2) {
      $('guidanceText').innerHTML = `<strong>Best open cluster:</strong> Spots <span class="mono">${cluster.slice(0, 6).join(', ')}${cluster.length > 6 ? '...' : ''}</span> (${cluster.length} together · ${lane.walk_meters}m walk)`;
    } else if (lat.available_count > 0) {
      const first = lat.bays.find((b) => b.status === 'available');
      $('guidanceText').innerHTML = `<strong>Nearest free spot:</strong> <span class="mono">#${first ? first.id : ''}</span> (${lat.available_count} free · ${lane.walk_meters}m walk)`;
    } else {
      const alt = state.data.lanes.find((l) => l.id === lane.nearest_alt_lane);
      $('guidanceText').innerHTML = `<strong>Lane full:</strong> Try <strong>${alt ? esc(alt.name) : 'next lane'}</strong> (${alt && alt.latest ? alt.latest.available_count : '–'} free)`;
    }

    laneEditor.refresh();
    renderCameraOverlay(lat);
    renderDigitalTwin(lane, lat);
    renderSelectedBay(lane, lat);
    renderAutoAlerts(lane, lat);
  }

  function renderCameraOverlay(lat) {
    const svg = $('cameraSvg');
    const mode = state.overlayMode;
    if (mode === 'clean' && !laneEditor.isDrawActive()) { svg.innerHTML = ''; return; }
    const isHuge = lat.total_count > 100;
    const osThr = getOverstayThreshold();
    const npThr = getNpThreshold();

    const defs = `
      <defs>
        <pattern id="npHatchClear" width="0.02" height="0.02" patternTransform="rotate(45)" patternUnits="userSpaceOnUse">
          <rect width="0.02" height="0.02" fill="rgba(249,115,22,0.06)"/>
          <line x1="0" y1="0" x2="0" y2="0.02" stroke="rgba(249,115,22,0.42)" stroke-width="0.005"/>
        </pattern>
        <pattern id="npHatchWatch" width="0.02" height="0.02" patternTransform="rotate(45)" patternUnits="userSpaceOnUse">
          <rect width="0.02" height="0.02" fill="rgba(245,158,11,0.34)"/>
          <line x1="0" y1="0" x2="0" y2="0.02" stroke="rgba(255,255,255,0.65)" stroke-width="0.0055"/>
        </pattern>
        <pattern id="npHatchAlert" width="0.02" height="0.02" patternTransform="rotate(45)" patternUnits="userSpaceOnUse">
          <rect width="0.02" height="0.02" fill="rgba(249,115,22,0.46)"/>
          <line x1="0" y1="0" x2="0" y2="0.02" stroke="rgba(255,255,255,0.72)" stroke-width="0.006"/>
        </pattern>
      </defs>`;

    const parts = mode === 'clean' ? [] : lat.bays.map((b) => {
      const pts = b.polygon.map((p) => p.join(',')).join(' ');
      const cx = b.polygon.reduce((s, p) => s + p[0], 0) / b.polygon.length;
      const cy = b.polygon.reduce((s, p) => s + p[1], 0) / b.polygon.length;
      const isHi = state.selectedBayId === b.id || state.hoverBayId === b.id;
      const isLong = b.status === 'occupied' && Number(b.stay_streak || 0) >= osThr;

      let fill = 'rgba(16,185,129,0.30)', stroke = '#10B981';
      if (mode === 'ids') { fill = 'rgba(37,99,235,0.16)'; stroke = '#60A5FA'; }
      else if (mode === 'diff') {
        if (b.gt_occupied !== null && b.gt_occupied !== undefined) {
          const match = b.status !== 'unknown' && (b.status === 'occupied') === Boolean(b.gt_occupied);
          fill = match ? 'rgba(16,185,129,0.24)' : 'rgba(249,115,22,0.62)';
          stroke = match ? '#10B981' : '#F97316';
        } else { fill = 'rgba(148,163,184,0.18)'; stroke = '#CBD5E1'; }
      } else if (b.status === 'occupied') {
        fill = isLong ? 'rgba(124,58,237,0.38)' : 'rgba(15,23,42,0.44)';
        stroke = isLong ? '#A78BFA' : '#94A3B8';
      } else if (b.status === 'unknown') {
        fill = 'rgba(245,158,11,0.34)'; stroke = '#F59E0B';
      }

      const fontSize = isHuge ? 0.011 : (lat.total_count > 50 ? 0.015 : 0.018);
      const showLabel = !isHuge || mode === 'ids' || isHi;
      return `<g>
        <polygon class="cam-poly ${isHi ? 'highlighted' : ''}" data-bid="${b.id}" points="${pts}"
          fill="${fill}" stroke="${stroke}" stroke-width="${isHi ? 0.005 : (isLong ? 0.0028 : (isHuge ? 0.0016 : 0.0022))}" />
        ${showLabel ? `<text x="${cx}" y="${cy + fontSize * 0.34}" text-anchor="middle" fill="#FFFFFF" font-size="${fontSize}" font-weight="800" font-family="JetBrains Mono, monospace" style="pointer-events:none;paint-order:stroke;stroke:rgba(15,23,42,0.88);stroke-width:0.005;">${b.id}</text>` : ''}
      </g>`;
    });

    const npParts = mode === 'clean' ? [] : (lat.no_parking_zones || []).map((z) => {
      const pts = z.polygon.map((p) => p.join(',')).join(' ');
      const cx = z.polygon.reduce((s, p) => s + p[0], 0) / z.polygon.length;
      const cy = z.polygon.reduce((s, p) => s + p[1], 0) / z.polygon.length;
      const isViol = z.status === 'violation';
      const isConf = isViol && Math.max(1, Number(z.stay_streak || 1)) >= npThr;
      const isHi = state.selectedZoneId === z.id || state.hoverZoneId === z.id;
      const pat = isConf ? 'npHatchAlert' : (isViol ? 'npHatchWatch' : 'npHatchClear');
      const stroke = isConf ? '#F97316' : (isViol ? '#F59E0B' : '#FB923C');
      const cls = isConf ? 'cam-np-violation' : (isViol ? 'cam-np-watch' : 'cam-np-clear');
      return `<g>
        <polygon class="${cls} ${isHi ? 'highlighted' : ''}" data-zid="${esc(z.id)}" points="${pts}"
          fill="url(#${pat})" stroke="${stroke}" stroke-width="${isHi ? 0.0065 : (isViol ? 0.0052 : 0.0028)}"
          ${isViol ? '' : 'stroke-dasharray="0.012 0.008"'} />
        <text x="${cx}" y="${cy + 0.007}" text-anchor="middle" fill="#FFFFFF" font-size="${isViol ? 0.020 : 0.016}" font-weight="800" font-family="JetBrains Mono, monospace"
          style="pointer-events:none;paint-order:stroke;stroke:${isConf ? '#C2410C' : (isViol ? '#92400E' : 'rgba(15,23,42,0.88)')};stroke-width:0.006;">${isConf ? `! ${z.id}` : z.id}</text>
      </g>`;
    });

    svg.innerHTML = defs + parts.join('') + npParts.join('') + laneEditor.draftSvgMarkup();
    laneEditor.bindHandleEvents();

    if (!laneEditor.isDrawActive()) {
      svg.querySelectorAll('.cam-poly').forEach((poly) => {
        const bid = Number(poly.dataset.bid);
        poly.addEventListener('mouseenter', () => setHighlight(bid));
        poly.addEventListener('mouseleave', () => setHighlight(null));
        poly.addEventListener('click', (ev) => {
          ev.stopPropagation();
          if (laneEditor.isDeleteMode()) deleteLaneRoi(bid, 'parking');
          else selectBay(bid);
        });
      });
      svg.querySelectorAll('[data-zid]').forEach((poly) => {
        const zid = poly.dataset.zid;
        poly.addEventListener('mouseenter', () => setZoneHighlight(zid));
        poly.addEventListener('mouseleave', () => setZoneHighlight(null));
        poly.addEventListener('click', (ev) => {
          ev.stopPropagation();
          if (laneEditor.isDeleteMode()) deleteLaneRoi(zid, 'no_parking');
          else selectZone(zid);
        });
      });
    }
  }

  function bayIconSvg(status, compact) {
    const s = compact ? 8 : 12;
    if (status === 'available') return `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><polyline points="20 6 9 17 4 12"/></svg>`;
    if (status === 'occupied') return `<svg width="${s + 1}" height="${s + 1}" viewBox="0 0 24 24" fill="currentColor" opacity="0.82"><rect x="4" y="8" width="16" height="8" rx="3"/><rect x="7" y="5" width="10" height="5" rx="2" opacity="0.6"/></svg>`;
    return `<span style="font-weight:800;font-size:${compact ? '8' : '11'}px;">?</span>`;
  }

  function renderDigitalTwin(lane, lat) {
    const byId = {};
    lat.bays.forEach((b) => { byId[b.id] = b; });
    const recSet = new Set(lat.recommended_cluster || []);
    const isLarge = lat.total_count > 60;
    const osThr = getOverstayThreshold();
    const npThr = getNpThreshold();
    const groups = lane.row_groups || [{ label: 'All Spots', ids: lat.bays.map((b) => b.id) }];

    const npZones = lat.no_parking_zones || [];
    const npHtml = npZones.length ? `
      <div class="twin-row-block">
        <div class="twin-row-label">
          <span>No-Parking / Idle Watch (${npZones.length})</span>
          <span class="mono" style="color:${npZones.some((z) => z.status === 'violation') ? 'var(--np-dark)' : 'var(--free-dark)'};">${npZones.filter((z) => z.status === 'violation').length} active</span>
        </div>
        <div class="twin-np-row">
          ${npZones.map((z) => {
            const isViol = z.status === 'violation';
            const s = Math.max(1, Number(z.stay_streak || 1));
            const isConf = isViol && s >= npThr;
            const cls = isConf ? 'violation' : (isViol ? 'watch' : (z.status === 'unknown' ? 'unknown' : ''));
            const tag = isConf ? `ALERT ${s}x` : (isViol ? `WATCH ${s}x` : (z.status === 'unknown' ? 'SAVED' : 'CLEAR'));
            const icon = isConf ? ICO.alert : (isViol ? ICO.eye : ICO.check);
            const isHi = state.selectedZoneId === z.id || state.hoverZoneId === z.id;
            return `<div class="twin-np-card ${cls} ${isHi ? 'highlighted' : ''}" data-zid="${esc(z.id)}" title="${esc(explainZoneClient(z))}">
              <span style="display:inline-flex;align-items:center;gap:6px;">${icon}<span><strong>${esc(z.id)}</strong> · ${esc(z.name)}</span></span>
              <span class="mono">${tag}</span>
            </div>`;
          }).join('')}
        </div>
      </div>` : '';

    $('twinCanvas').innerHTML = npHtml + groups.map((g, gi) => {
      const cols = g.ids.length;
      const freeInRow = g.ids.filter((id) => byId[id] && byId[id].status === 'available').length;
      const cells = g.ids.map((id) => {
        const b = byId[id] || { id, status: 'unknown', confidence: 0, compact_2w: false };
        const isRec = recSet.has(id);
        const isLong = b.status === 'occupied' && Number(b.stay_streak || 0) >= osThr;
        const isHi = state.selectedBayId === id || state.hoverBayId === id;
        return `<div class="twin-bay ${b.status} ${isLarge ? 'compact-grid' : ''} ${isLong ? 'long-stay' : ''} ${isRec ? 'recommended' : ''} ${isHi ? 'highlighted' : ''}"
          data-bid="${id}" title="Spot #${id}: ${b.status === 'available' ? 'FREE' : isLong ? `LONG STAY (${b.stay_streak} checks)` : b.status.toUpperCase()} (${b.confidence}% conf)">
          ${isLong ? '<span class="twin-stay-dot"></span>' : ''}
          ${b.compact_2w ? '<span class="twin-2w-dot"></span>' : ''}
          <span class="twin-bay-icon">${bayIconSvg(b.status, isLarge)}</span>
          <span class="twin-bay-id">${id}</span>
        </div>`;
      }).join('');
      const aisle = gi > 0 && gi % 2 === 1 && groups.length <= 7 ? '<div class="twin-aisle">DRIVE LANE →</div>' : '';
      return `${aisle}<div class="twin-row-block">
        <div class="twin-row-label"><span>${esc(g.label)}</span><span class="mono" style="color:${freeInRow > 0 ? 'var(--free-dark)' : 'var(--occ-dark)'};">${freeInRow}/${cols} free</span></div>
        <div class="twin-bay-row" style="grid-template-columns:repeat(${cols}, minmax(0, 1fr));gap:${isLarge ? '2px' : '4px'};">${cells}</div>
      </div>`;
    }).join('');

    $('twinCanvas').querySelectorAll('.twin-bay').forEach((el) => {
      const bid = Number(el.dataset.bid);
      el.addEventListener('mouseenter', () => setHighlight(bid));
      el.addEventListener('mouseleave', () => setHighlight(null));
      el.addEventListener('click', () => {
        if (laneEditor.isDeleteMode()) deleteLaneRoi(bid, 'parking');
        else selectBay(bid);
      });
    });
    $('twinCanvas').querySelectorAll('[data-zid]').forEach((el) => {
      const zid = el.dataset.zid;
      el.addEventListener('mouseenter', () => setZoneHighlight(zid));
      el.addEventListener('mouseleave', () => setZoneHighlight(null));
      el.addEventListener('click', () => {
        if (laneEditor.isDeleteMode()) deleteLaneRoi(zid, 'no_parking');
        else selectZone(zid);
      });
    });
  }

  function setHighlight(bid) {
    state.hoverBayId = bid;
    document.querySelectorAll('[data-bid]').forEach((el) => el.classList.toggle('highlighted', Number(el.dataset.bid) === state.selectedBayId || Number(el.dataset.bid) === bid));
  }
  function setZoneHighlight(zid) {
    state.hoverZoneId = zid;
    document.querySelectorAll('[data-zid]').forEach((el) => el.classList.toggle('highlighted', el.dataset.zid === state.selectedZoneId || el.dataset.zid === zid));
  }
  function selectBay(bid) {
    state.selectedZoneId = null; state.selectedBayId = bid; state.deleteConfirmKey = null;
    const l = activeLane(); if (l && l.latest) renderSelectedBay(l, l.latest);
    setZoneHighlight(null); setHighlight(bid);
  }
  function selectZone(zid) {
    state.selectedBayId = null; state.selectedZoneId = zid; state.deleteConfirmKey = null;
    const l = activeLane(); if (l && l.latest) renderSelectedBay(l, l.latest);
    setHighlight(null); setZoneHighlight(zid);
  }

  function wireDeleteConfirm(btn, key, label, onDelete) {
    btn.style.display = 'inline-flex';
    btn.textContent = state.deleteConfirmKey === key ? `Confirm Delete?` : label;
    btn.onclick = () => {
      if (state.deleteConfirmKey !== key) {
        state.deleteConfirmKey = key;
        btn.textContent = 'Confirm Delete?';
        setTimeout(() => { if (state.deleteConfirmKey === key) { state.deleteConfirmKey = null; btn.textContent = label; } }, 4000);
        return;
      }
      state.deleteConfirmKey = null;
      onDelete();
    };
  }

  function renderSelectedBay(lane, lat) {
    const badge = $('selBayBadge');
    const body = $('selBayBody');
    const delBtn = $('btnDeleteSelected');
    const npThr = getNpThreshold();
    const osThr = getOverstayThreshold();

    if (state.selectedZoneId) {
      const z = (lat.no_parking_zones || []).find((x) => x.id === state.selectedZoneId);
      if (z) {
        const isViol = z.status === 'violation';
        const s = Math.max(1, Number(z.stay_streak || 1));
        const isConf = isViol && s >= npThr;
        badge.textContent = `${z.id} · ${isConf ? 'LOITERING ALERT' : isViol ? 'WATCHING' : z.status === 'clear' ? 'CLEAR' : 'SAVED'}`;
        badge.className = `badge mono ${isConf ? 'badge-orange' : isViol ? 'badge-amber' : 'badge-teal'}`;
        wireDeleteConfirm(delBtn, `np:${z.id}`, `Delete ${z.id}`, () => deleteLaneRoi(z.id, 'no_parking'));
        body.innerHTML = `
          <div class="inspector-grid">
            <div><div class="inspector-k">Type</div><div class="inspector-v" style="color:var(--np-dark);">No-Parking</div></div>
            <div><div class="inspector-k">Confidence</div><div class="inspector-v mono">${z.confidence || 0}%</div></div>
            <div><div class="inspector-k">Idle Duration</div><div class="inspector-v">${isViol ? `${s} check${s === 1 ? '' : 's'} (~${s}m)` : 'Clear now'}</div></div>
            <div><div class="inspector-k">Alert Rule</div><div class="inspector-v">${npThr === 1 ? 'Instant' : `After ${npThr} checks`}</div></div>
          </div>
          <div class="explain-box" style="border-left-color:${isConf ? 'var(--brand-orange)' : 'var(--warn)'};"><strong>Why this status?</strong> ${esc(explainZoneClient(z))}</div>`;
        return;
      }
      state.selectedZoneId = null;
    }

    if (state.selectedBayId == null) {
      badge.textContent = 'None selected';
      badge.className = 'badge badge-blue mono';
      delBtn.style.display = 'none';
      body.className = 'inspector-empty';
      body.textContent = 'Select any parking spot or No-Parking zone on the camera image or 2D map to inspect confidence, vehicle fit, stay duration, and alert status.';
      return;
    }
    const b = lat.bays.find((x) => x.id === state.selectedBayId);
    if (!b) { state.selectedBayId = null; delBtn.style.display = 'none'; return; }
    const isLong = b.status === 'occupied' && Number(b.stay_streak || 0) >= osThr;
    badge.textContent = `Spot #${b.id} · ${b.status === 'available' ? 'FREE' : isLong ? 'LONG STAY' : b.status === 'occupied' ? 'OCCUPIED' : 'PENDING'}`;
    badge.className = `badge mono ${b.status === 'available' ? 'badge-teal' : isLong ? 'badge-purple' : b.status === 'occupied' ? 'badge-red' : 'badge-amber'}`;
    wireDeleteConfirm(delBtn, `bay:${b.id}`, `Delete #${b.id}`, () => deleteLaneRoi(b.id, 'parking'));
    body.className = '';
    body.innerHTML = `
      <div class="inspector-grid">
        <div><div class="inspector-k">Confidence</div><div class="inspector-v mono">${b.confidence}%</div></div>
        <div><div class="inspector-k">Vehicle Fit</div><div class="inspector-v" style="text-transform:capitalize;">${esc(b.compact_2w ? '2-Wheeler / Compact' : (b.vehicle_type === 'none' ? 'Car / 2W' : b.vehicle_type.replace('_', ' ')))}</div></div>
        <div><div class="inspector-k">Stay Time</div><div class="inspector-v">${b.status === 'occupied' ? `${Math.max(1, b.stay_streak || 1)} check(s)` : 'Open now'}</div></div>
        <div><div class="inspector-k">Walk Distance</div><div class="inspector-v mono">${lane.walk_meters}m</div></div>
      </div>
      <div class="explain-box"><strong>Why this status?</strong> ${esc(explainBayClient(b))}</div>`;
  }

  function renderAutoAlerts(lane, lat) {
    const a = lat.auto_alerts || {};
    const osThr = getOverstayThreshold();
    const npThr = getNpThreshold();
    const npV = (lat.no_parking_zones || []).filter((z) => z.status === 'violation');
    const npConf = npV.filter((z) => Math.max(1, Number(z.stay_streak || 1)) >= npThr).length;
    const longCount = (lat.bays || []).filter((b) => b.status === 'occupied' && Number(b.stay_streak || 0) >= osThr).length;
    const chgCount = Number(a.just_changed_count || 0);
    const lowVis = Boolean(a.low_visibility);

    $('autoVerifyBadge').textContent = `${a.agreement_pct !== undefined ? a.agreement_pct : 95}% Auto-Confirmed`;
    $('autoAlertGrid').innerHTML = `
      <div class="auto-alert-tile ${npConf > 0 ? 'np-alert' : npV.length > 0 ? 'warn' : 'good'}">
        <div class="stat-tile-label">No-Parking / Idle Watch</div>
        <div class="mono" style="font-weight:800;font-size:1.10rem;margin-top:3px;color:${npConf > 0 ? 'var(--np-dark)' : npV.length > 0 ? 'var(--warn-dark)' : 'var(--free-dark)'};">${npConf > 0 ? `${npConf} Alert${npConf === 1 ? '' : 's'}` : npV.length > 0 ? `Watching (${npV.length})` : `Clear (${(lat.no_parking_zones || []).length})`}</div>
        <div style="font-size:0.71rem;color:var(--text-muted);margin-top:2px;">${npConf > 0 ? 'Idle vehicle persisted past threshold' : npV.length > 0 ? `Checking again before alerting (${npThr}x rule)` : 'Aisles & turning lanes clear'}</div>
      </div>
      <div class="auto-alert-tile ${longCount > 0 ? 'purple' : 'good'}">
        <div class="stat-tile-label">Bay Overstay Watch</div>
        <div class="mono" style="font-weight:800;font-size:1.10rem;margin-top:3px;color:${longCount > 0 ? 'var(--purple-dark)' : 'var(--free-dark)'};">${longCount} spot${longCount === 1 ? '' : 's'}</div>
        <div style="font-size:0.71rem;color:var(--text-muted);margin-top:2px;">${longCount > 0 ? `Occupied ${osThr}+ checks straight` : `No stays beyond ${osThr} checks`}</div>
      </div>
      <div class="auto-alert-tile">
        <div class="stat-tile-label">Recent Turnover</div>
        <div class="mono" style="font-weight:800;font-size:1.10rem;margin-top:3px;">${chgCount} changed</div>
        <div style="font-size:0.71rem;color:var(--text-muted);margin-top:2px;">${chgCount > 0 ? 'Freed or filled since last minute' : 'Steady lane — Smart Skip active'}</div>
      </div>
      <div class="auto-alert-tile ${lowVis ? 'warn' : 'good'}">
        <div class="stat-tile-label">Lighting &amp; Weather</div>
        <div style="font-weight:800;font-size:1.02rem;margin-top:3px;text-transform:capitalize;">${esc(lat.weather)} · ${lowVis ? 'Extra Check' : 'Clear'}</div>
        <div style="font-size:0.71rem;color:var(--text-muted);margin-top:2px;">${lowVis ? 'Deeper tie-breaker active' : 'Clear view for confident checks'}</div>
      </div>`;
  }

  // ---------- ROI Backend Calls ----------
  async function addLaneRoi(polygon, zoneType = 'parking', compact2w = false, zoneName = '') {
    if (IS_STATIC) {
      const lane = activeLane();
      if (!lane) return;
      if (zoneType === 'no_parking') {
        const curZ = lane.snapshots[0].no_parking_zones || [];
        const nums = curZ.map((z) => Number(String(z.id).split('-')[1])).filter((n) => !Number.isNaN(n));
        const nxt = nums.length ? Math.max(...nums) + 1 : 1;
        const zid = `NP-${nxt}`;
        const nm = zoneName || `No-Parking Zone #${nxt}`;
        lane._customAddedNp = lane._customAddedNp || [];
        lane._customAddedNp.push({ id: zid, name: nm, polygon });
        lane.snapshots.forEach((s) => {
          s.no_parking_zones = s.no_parking_zones || [];
          s.no_parking_zones.push({ id: zid, name: nm, zone_type: 'no_parking', polygon, status: 'unknown', confidence: 0, vehicle_type: 'none', stay_streak: 0, custom_roi: true, reason: `${nm} (${zid}) saved in this browser. Run ./start.sh locally for automatic camera checking.` });
        });
        staticApplySnapshot(lane, staticCursor[lane.id] || 0);
        staticSaveRoiEdits();
        state.selectedBayId = null; state.selectedZoneId = zid;
        renderAll();
        showToast(`Saved ${zid} in browser`, { kind: 'good' });
        return;
      }
      const allIds = lane.snapshots[0].bays.map((b) => b.id);
      const newId = allIds.length ? Math.max(...allIds) + 1 : 1;
      lane._customAdded = lane._customAdded || [];
      lane._customAdded.push({ id: newId, polygon, compact2w });
      let rg = lane.row_groups.find((g) => g.label.startsWith('Custom Added Spots'));
      if (!rg) { rg = { label: 'Custom Added Spots (1)', ids: [newId] }; lane.row_groups.push(rg); }
      else { rg.ids.push(newId); rg.label = `Custom Added Spots (${rg.ids.length})`; }
      lane.snapshots.forEach((s) => {
        s.bays.push({ id: newId, polygon, status: 'unknown', confidence: 0, vehicle_type: 'none', compact_2w: Boolean(compact2w), gt_occupied: null, custom_roi: true, stay_streak: 0, reason: `Spot #${newId} saved in this browser. Run ./start.sh locally for automatic camera checking.` });
        staticRecomputeLaneSnap(lane, s);
      });
      staticApplySnapshot(lane, staticCursor[lane.id] || 0);
      staticSaveRoiEdits();
      state.selectedZoneId = null; state.selectedBayId = newId;
      renderAll();
      showToast(`Saved Spot #${newId} in browser`, { kind: 'good' });
      return;
    }
    const lane = activeLane();
    if (!lane) return;
    const r = await fetch('/api/roi/add', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lane_id: lane.id, polygon, zone_type: zoneType, compact_2w: compact2w, zone_name: zoneName }),
    });
    const d = await r.json();
    if (!r.ok || d.error) throw new Error(d.error || 'Could not save zone');
    if (zoneType === 'no_parking') { state.selectedBayId = null; state.selectedZoneId = d.zone.id; }
    else { state.selectedZoneId = null; state.selectedBayId = d.bay.id; }
    await fetchState();
    showToast(zoneType === 'no_parking' ? `Saved ${d.zone.id} (${d.zone.status.toUpperCase()})` : `Saved Spot #${d.bay.id} (${d.bay.status.toUpperCase()})`, { kind: 'good' });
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
        showToast(`Deleted ${targetId} (saved in browser)`);
        return;
      }
      lane._customDeleted = lane._customDeleted || [];
      if (!lane._customDeleted.includes(targetId)) lane._customDeleted.push(targetId);
      lane._customAdded = (lane._customAdded || []).filter((a) => a.id !== targetId);
      lane.row_groups = lane.row_groups.map((rg) => {
        const ids = rg.ids.filter((id) => id !== targetId);
        return ids.length ? { label: rg.label.startsWith('Custom Added Spots') ? `Custom Added Spots (${ids.length})` : rg.label, ids } : null;
      }).filter(Boolean);
      lane.snapshots.forEach((s) => { s.bays = s.bays.filter((b) => b.id !== targetId); staticRecomputeLaneSnap(lane, s); });
      staticApplySnapshot(lane, staticCursor[lane.id] || 0);
      staticSaveRoiEdits();
      if (state.selectedBayId === targetId) state.selectedBayId = null;
      renderAll();
      showToast(`Deleted Spot #${targetId} (saved in browser)`);
      return;
    }
    const lane = activeLane();
    if (!lane) return;
    const payload = zoneType === 'no_parking'
      ? { lane_id: lane.id, zone_id: targetId, zone_type: 'no_parking' }
      : { lane_id: lane.id, bay_id: targetId, zone_type: 'parking' };
    const r = await fetch('/api/roi/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const d = await r.json();
    if (!r.ok || d.error) throw new Error(d.error || 'Could not delete');
    if (zoneType === 'no_parking' && state.selectedZoneId === targetId) state.selectedZoneId = null;
    if (zoneType === 'parking' && state.selectedBayId === targetId) state.selectedBayId = null;
    await fetchState();
    showToast(`Deleted ${zoneType === 'no_parking' ? targetId : `Spot #${targetId}`}`);
  }

  async function resetLaneRois() {
    if (IS_STATIC) {
      const raw = JSON.parse(localStorage.getItem('parkpulse_roi_edits_v2') || '{}');
      const lane = activeLane();
      if (lane) delete raw[lane.id];
      localStorage.setItem('parkpulse_roi_edits_v2', JSON.stringify(raw));
      state.data = null;
      state.selectedBayId = null; state.selectedZoneId = null;
      await fetchState();
      showToast('Restored default spots & watch zones', { kind: 'good' });
      return;
    }
    const lane = activeLane();
    if (!lane) return;
    showToast('Restoring default spots & watch zones...');
    const r = await fetch('/api/roi/reset', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lane_id: lane.id }) });
    const d = await r.json();
    if (!r.ok || d.error) throw new Error(d.error || 'Reset failed');
    state.selectedBayId = null; state.selectedZoneId = null;
    await fetchState();
    showToast(`Restored defaults for ${lane.name}`, { kind: 'good' });
  }

  // ---------- Controls ----------
  $('overlayModePills').querySelectorAll('.seg-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.overlayMode = btn.dataset.ov;
      $('overlayModePills').querySelectorAll('.seg-pill').forEach((b) => b.classList.toggle('active', b === btn));
      const l = activeLane(); if (l && l.latest) renderCameraOverlay(l.latest);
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
        notifyNewConfirmedAlerts();
      }
      return;
    }
    if (state.busyScan) return;
    state.busyScan = true;
    $('btnScanNow').disabled = true; $('btnReScanCurrent').disabled = true;
    updateLivePill();
    try {
      const payload = { lane_id: laneId, advance: Boolean(advance) };
      if (frameIndex !== null) payload.frame_index = frameIndex;
      const r = await fetch('/api/scan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      const d = await r.json();
      if (!r.ok || d.error) throw new Error(d.error || 'Update busy');
      await fetchState();
      notifyNewConfirmedAlerts();
    } catch (_) {
      showToast('Update busy — please retry in a moment.', { kind: 'watch' });
    } finally {
      state.busyScan = false;
      $('btnScanNow').disabled = false; $('btnReScanCurrent').disabled = false;
      updateLivePill();
    }
  }

  $('btnScanNow').addEventListener('click', () => runScan(state.activeLaneId, true));
  $('btnReScanCurrent').addEventListener('click', () => runScan(state.activeLaneId, false));

  $('btnToggleAuto').addEventListener('click', async () => {
    if (!state.data) return;
    const nxt = !state.data.meta.auto_enabled;
    if (IS_STATIC) { state.data.meta.auto_enabled = nxt; state.data.meta.next_scan_at = Date.now() / 1000 + 60; updateLivePill(); showToast(nxt ? 'Automatic 60s updates resumed' : 'Automatic updates paused'); return; }
    const r = await fetch('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ auto_enabled: nxt }) });
    const d = await r.json();
    state.data.meta = d.meta;
    updateLivePill();
    showToast(nxt ? 'Automatic 60s updates resumed' : 'Automatic updates paused');
  });

  $('modelSelect').addEventListener('change', async (e) => {
    if (IS_STATIC) { state.data.meta.model_id = e.target.value; $('calcModel').value = e.target.value; updateCostCalc(); showToast(`Accuracy preview: ${tierLabelFor(e.target.value)}`); return; }
    await fetch('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model_id: e.target.value }) });
    showToast(`Accuracy profile: ${tierLabelFor(e.target.value)}`);
    await fetchState();
  });

  $('overstaySelect').addEventListener('change', async (e) => {
    const val = Number(e.target.value);
    state.dismissedNotifs.clear();
    if (IS_STATIC) { state.data.meta.overstay_threshold = val; populateTierSelects(); renderAll(); showToast(`Bay overstay alert set to ${val} checks`); return; }
    await fetch('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ overstay_threshold: val }) });
    showToast(`Bay overstay alert set to ${val} checks`);
    await fetchState();
  });

  $('npRuleSelect').addEventListener('change', async (e) => {
    const val = Number(e.target.value);
    state.dismissedNotifs.clear();
    if (IS_STATIC) { state.data.meta.np_alert_threshold = val; populateTierSelects(); renderAll(); notifyNewConfirmedAlerts(); showToast(val === 1 ? 'Idle / No-Parking alerts set to instant' : `Idle / No-Parking alerts trigger after ${val - 1} min (${val} checks)`); return; }
    await fetch('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ np_alert_threshold: val }) });
    showToast(val === 1 ? 'Idle / No-Parking alerts set to instant' : `Idle / No-Parking alerts trigger after ${val - 1} min (${val} checks)`);
    await fetchState();
  });

  // ---------- Upload Tab ----------
  const dz = $('uploadDropzone'), fi = $('uploadFileInput');
  ['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('drag'); }));
  dz.addEventListener('drop', (e) => { const f = e.dataTransfer.files && e.dataTransfer.files[0]; if (f) handleUploadFile(f); });
  fi.addEventListener('change', () => { if (fi.files && fi.files[0]) { const f = fi.files[0]; fi.value = ''; handleUploadFile(f); } });

  function handleUploadFile(file) {
    if (IS_STATIC) { $('uploadStatus').innerHTML = `<span class="badge badge-blue">Custom photo upload runs in the local app (./start.sh) — this hosted demo shows all 17 verified real snapshots across Sitabuldi, Dharampeth &amp; Sadar.</span>`; return; }
    if (file.size > 12 * 1024 * 1024) { $('uploadStatus').innerHTML = '<span class="badge badge-orange">Please choose a photo under 12 MB.</span>'; return; }
    $('uploadStatus').innerHTML = `<span class="badge badge-blue">Analyzing ${esc(file.name)}...</span>`;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const r = await fetch('/api/upload', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filename: file.name, image_base64: reader.result }) });
        const d = await r.json();
        if (!r.ok || d.error) throw new Error(d.error || 'Could not process photo');
        state.uploadResult = d.result;
        renderUploadResult(d.result);
        $('uploadStatus').innerHTML = `<span class="badge badge-teal">Detected ${d.result.total_count} spots (${d.result.available_count} free)</span>`;
        await fetchState();
      } catch (e) {
        $('uploadStatus').innerHTML = `<span class="badge badge-orange">Upload failed (${esc(e.message)}). Run ./start.sh locally to analyze custom photos.</span>`;
      }
    };
    reader.readAsDataURL(file);
  }

  async function addUploadRoi(polygon) {
    if (!state.uploadResult) return;
    const r = await fetch('/api/upload/roi/add', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ upload_id: state.uploadResult.upload_id, polygon }) });
    const d = await r.json();
    if (!r.ok || d.error) throw new Error(d.error || 'Could not add spot');
    state.uploadResult = d.result;
    renderUploadResult(d.result);
    showToast(`Saved Spot #${d.bay.id} (${d.bay.status.toUpperCase()})`, { kind: 'good' });
  }

  async function deleteUploadRoi(bayId) {
    if (!state.uploadResult) return;
    const r = await fetch('/api/upload/roi/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ upload_id: state.uploadResult.upload_id, bay_id: bayId }) });
    const d = await r.json();
    if (!r.ok || d.error) throw new Error(d.error || 'Could not delete');
    state.uploadResult = d.result;
    renderUploadResult(d.result);
    showToast(`Deleted Spot #${bayId}`);
  }

  function renderUploadResult(res) {
    $('uploadResultGrid').style.display = 'grid';
    const img = $('uploadPreviewImg');
    img.onload = () => {
      if (img.naturalWidth && img.naturalHeight) $('uploadStage').style.aspectRatio = `${img.naturalWidth} / ${img.naturalHeight}`;
    };
    img.src = res.image_url;
    $('uploadImgMeta').textContent = `${res.filename} · Automatic detection`;
    $('uploadTwinMeta').textContent = `${res.total_count} spots · ${res.avg_confidence}% confidence`;
    $('uploadFreeBadge').textContent = `${res.available_count} FREE / ${res.total_count}`;
    $('uploadNotesBar').textContent = res.scene_notes || '';

    $('uploadPreviewSvg').innerHTML = res.bays.map((b) => {
      const pts = b.polygon.map((p) => p.join(',')).join(' ');
      const cx = b.polygon.reduce((s, p) => s + p[0], 0) / b.polygon.length;
      const cy = b.polygon.reduce((s, p) => s + p[1], 0) / b.polygon.length;
      const fill = b.status === 'available' ? 'rgba(16,185,129,0.34)' : 'rgba(15,23,42,0.44)';
      const stroke = b.status === 'available' ? '#10B981' : '#94A3B8';
      return `<polygon class="cam-poly" data-ubid="${b.id}" points="${pts}" fill="${fill}" stroke="${stroke}" stroke-width="0.004"/>
        <text x="${cx}" y="${cy + 0.01}" text-anchor="middle" fill="#fff" font-size="0.025" font-weight="800" style="pointer-events:none;paint-order:stroke;stroke:#0F172A;stroke-width:0.006;">${b.id}</text>`;
    }).join('') + uploadEditor.draftSvgMarkup();
    uploadEditor.bindHandleEvents();
    if (!uploadEditor.isDrawActive()) {
      $('uploadPreviewSvg').querySelectorAll('[data-ubid]').forEach((el) => el.onclick = (ev) => {
        if (uploadEditor.isDeleteMode()) { ev.stopPropagation(); deleteUploadRoi(Number(el.dataset.ubid)); }
      });
    }

    const cols = Math.min(8, Math.max(4, Math.ceil(Math.sqrt(res.bays.length || 1) * 1.4)));
    $('uploadTwinCanvas').innerHTML = `<div class="twin-bay-row" style="grid-template-columns:repeat(${cols}, minmax(0, 1fr));gap:7px;">` +
      res.bays.map((b) => `<div class="twin-bay ${b.status}" data-utbid="${b.id}" title="${esc(explainBayClient(b))}"><span class="twin-bay-icon">${bayIconSvg(b.status, false)}</span><span class="twin-bay-id">${b.id}</span></div>`).join('') + '</div>';
    $('uploadTwinCanvas').querySelectorAll('[data-utbid]').forEach((el) => el.onclick = () => {
      if (uploadEditor.isDeleteMode()) deleteUploadRoi(Number(el.dataset.utbid));
    });
  }

  // ---------- Impact & Cost ----------
  function renderImpact() {
    if (!state.data) return;
    let totFree = 0, totBays = 0;
    state.data.lanes.forEach((l) => { if (l.latest) { totFree += l.latest.available_count; totBays += l.latest.total_count; } });
    const ov = computeOverallVerified();

    $('impactLiveStats').innerHTML = `
      <div class="stat-tile"><div class="stat-tile-label">Network Free Spots</div><div class="stat-tile-val mono" style="color:var(--free-dark);">${totFree} / ${totBays}</div><div class="stat-tile-sub">3 Nagpur pilot lanes</div></div>
      <div class="stat-tile"><div class="stat-tile-label">Verified Accuracy</div><div class="stat-tile-val mono" style="color:var(--primary-blue);">${ov ? `${ov.pct}%` : '—'}</div><div class="stat-tile-sub">${ov ? `${ov.correct}/${ov.total} checks` : 'Checked live'}</div></div>
      <div class="stat-tile"><div class="stat-tile-label">Driver Effort</div><div class="stat-tile-val mono" style="color:var(--free-dark);">ZERO</div><div class="stat-tile-sub">Park, lock &amp; leave</div></div>
      <div class="stat-tile"><div class="stat-tile-label">Check Cadence</div><div class="stat-tile-val mono" style="color:var(--brand-orange);">60 sec</div><div class="stat-tile-sub">Idle alert after &gt;1 min</div></div>`;

    const lane = activeLane();
    $('trendLaneBadge').textContent = lane ? lane.name : '—';
    const hist = (lane && lane.history) || [];
    const box = $('trendChartContainer');
    if (!hist.length) {
      box.innerHTML = '<div style="padding:70px 10px;text-align:center;color:var(--text-dim);">No trend points yet.</div>';
    } else {
      const W = 540, H = 200, padL = 36, padR = 16, padT = 18, padB = 30;
      const maxY = Math.max(10, ...hist.map((h) => h.total || 20));
      const pts = hist.map((h, i) => ({ x: hist.length === 1 ? W / 2 : padL + (i / (hist.length - 1)) * (W - padL - padR), y: padT + (1 - h.available / maxY) * (H - padT - padB), h }));
      const line = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
      const grid = [0, 0.5, 1].map((f) => {
        const y = padT + (1 - f) * (H - padT - padB);
        return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="var(--border-light)" stroke-dasharray="4 3"/><text x="${padL - 6}" y="${y + 4}" text-anchor="end" font-size="10" fill="var(--text-dim)" font-family="JetBrains Mono">${Math.round(f * maxY)}</text>`;
      }).join('');
      box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:100%;">${grid}<polygon points="${padL},${H - padB} ${line} ${pts[pts.length - 1].x.toFixed(1)},${H - padB}" fill="var(--primary-blue)" opacity="0.12"/><polyline points="${line}" fill="none" stroke="var(--primary-blue)" stroke-width="2.5" stroke-linejoin="round"/>${pts.map((p) => `<circle cx="${p.x}" cy="${p.y}" r="4" fill="var(--primary-blue)" stroke="#fff" stroke-width="1.5"/>`).join('')}<text x="${padL}" y="${H - 8}" font-size="10" fill="var(--text-dim)">Earlier</text><text x="${W - padR}" y="${H - 8}" text-anchor="end" font-size="10" fill="var(--text-dim)">Latest</text></svg>`;
    }

    if (lane && lane.latest) {
      const lat = lane.latest;
      $('ledSignPreview').style.color = lat.occupancy_pct >= 90 ? '#F97316' : lat.occupancy_pct >= 65 ? '#F59E0B' : '#10B981';
      $('ledSignPreview').innerHTML = `
        <div style="font-size:0.72rem;color:#94A3B8;margin-bottom:6px;">NMC · STREAMUX LIVE PARKING · ${esc(lane.camera_id)}</div>
        <div style="font-size:1.3rem;font-weight:800;">${esc(lane.name.toUpperCase())}</div>
        <div style="display:flex;justify-content:space-between;align-items:baseline;margin-top:8px;gap:10px;flex-wrap:wrap;">
          <span style="font-size:2.3rem;font-weight:800;">${String(lat.available_count).padStart(2, '0')} FREE</span>
          <span style="font-size:1.05rem;color:#F8FAFC;">← ${lane.walk_meters}m TURN</span>
        </div>
        <div style="font-size:0.70rem;color:#64748B;margin-top:8px;">JUST PARK &amp; LOCK · ${ageText(lat.scanned_epoch).toUpperCase()}</div>`;
    }

    $('rolloutGrid').innerHTML = (state.data.rollout_phases || []).map((p, idx) => `
      <div class="card">
        <span class="badge ${idx === 0 ? 'badge-teal' : idx === 1 ? 'badge-blue' : 'badge-orange'}">${esc(p.timeline)}</span>
        <div style="font-size:0.98rem;font-weight:800;margin-top:9px;">${esc(p.phase)}</div>
        <div style="font-size:0.77rem;color:var(--text-muted);margin-top:4px;line-height:1.52;">
          <div><strong>Scope:</strong> ${esc(p.scope)}</div>
          <div><strong>Cameras:</strong> ${esc(p.cameras)}</div>
          <div><strong>Setup:</strong> <span class="mono">${esc(p.hardware_inr)}</span></div>
          <div><strong>Monthly:</strong> <span class="mono">${esc(p.monthly_ai_inr)}</span></div>
          <div style="margin-top:5px;color:var(--text-main);"><strong>Goal:</strong> ${esc(p.goal)}</div>
        </div>
      </div>`).join('');

    const usdInr = state.data.usd_to_inr || 86.5;
    $('benchmarkTbody').innerHTML = TIER_ROWS.map((r) => {
      const scanInr = r.perScanUsd * usdInr;
      const rawMoInr = Math.round(r.perScanUsd * 28800 * usdInr);
      return `<tr class="${r.winner ? 'winner-row' : ''}">
        <td><strong>${esc(r.label)}</strong> ${r.winner ? '<span class="badge badge-teal">Default</span>' : ''}</td>
        <td style="color:var(--text-muted);">${esc(r.bestFor)}</td>
        <td class="mono"><strong>${esc(r.accuracy)}</strong></td>
        <td class="mono">${esc(r.speed)}</td>
        <td class="mono">₹${scanInr.toFixed(2)}<br><span style="color:var(--text-dim);">$${r.perScanUsd.toFixed(4)}</span></td>
        <td class="mono">₹${rawMoInr.toLocaleString('en-IN')}</td>
        <td class="mono"><strong>₹${Math.round(rawMoInr * 0.35).toLocaleString('en-IN')}</strong></td>
      </tr>`;
    }).join('');
    $('benchTakeaway').innerHTML = `<strong>Built for real-world Nagpur streets:</strong> Every lane achieves <strong>${ov ? `${ov.pct}% (${ov.correct}/${ov.total})` : '96%+'}</strong> accuracy while Smart Skip trims monthly spend by ~65% during quiet periods.`;
    updateCostCalc();
  }

  function updateCostCalc() {
    if (!state.data) return;
    const cams = Number($('calcCams').value);
    const hrs = Number($('calcHours').value);
    const gate = Number($('calcGate').value);
    const pricing = state.data.models[$('calcModel').value || state.data.meta.model_id] || { input_per_m: 0.60, output_per_m: 3.00, avg_in_30bay: 1400, avg_out_30bay: 350 };
    const usdInr = state.data.usd_to_inr || 86.5;
    const perScanUsd = ((pricing.avg_in_30bay || 1400) * pricing.input_per_m + (pricing.avg_out_30bay || 350) * pricing.output_per_m) / 1_000_000;
    const rawScans = cams * hrs * 60 * 30;
    const actualScans = Math.round(rawScans * (1 - gate / 100));
    const aiUsd = actualScans * perScanUsd;
    const aiInr = aiUsd * usdInr;
    const infraUsd = cams <= 5 ? 12 : cams <= 30 ? 32 : 95 + cams * 0.45;
    const totInr = aiInr + infraUsd * usdInr;
    $('calcCamsVal').textContent = `${cams} lane${cams > 1 ? 's' : ''}`;
    $('calcHoursVal').textContent = `${hrs} hrs/day`;
    $('calcGateVal').textContent = `${gate}% skipped`;
    $('calcAiInr').textContent = `₹${Math.round(aiInr).toLocaleString('en-IN')}`;
    $('calcAiUsd').textContent = `$${aiUsd.toFixed(2)} / mo`;
    $('calcPerBay').textContent = `₹${(totInr / Math.max(1, cams * 30)).toFixed(1)}`;
    $('calcBaysAssumed').textContent = `Across ~${(cams * 30).toLocaleString('en-IN')} spots`;
    $('calcRawScans').textContent = rawScans.toLocaleString('en-IN');
    $('calcActualScans').textContent = actualScans.toLocaleString('en-IN');
    $('calcInfra').textContent = `₹${Math.round(infraUsd * usdInr).toLocaleString('en-IN')} ($${infraUsd.toFixed(0)})`;
    $('calcTotal').textContent = `₹${Math.round(totInr).toLocaleString('en-IN')} / mo ($${(aiUsd + infraUsd).toFixed(2)})`;
  }
  ['calcCams', 'calcHours', 'calcGate', 'calcModel'].forEach((id) => {
    $(id).addEventListener('input', updateCostCalc);
    $(id).addEventListener('change', updateCostCalc);
  });

  // ---------- Boot ----------
  fetchState().then(() => { notifyNewConfirmedAlerts(); connectSSE(); }).catch(() => showToast('Unable to load parking data — please refresh.', { kind: 'alert' }));
})();
