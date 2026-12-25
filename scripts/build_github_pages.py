"""Build static GitHub Pages site in docs/ from app/static/ cleanly."""
import os
import shutil

ROOT = "/media/tanmay/56d3e75e-ba4c-4011-b5cb-8ceea0317f7528/tanmay/projects/play_ground_submission"
APP_STATIC = os.path.join(ROOT, "app", "static")
DOCS = os.path.join(ROOT, "docs")

os.makedirs(os.path.join(DOCS, "static", "js"), exist_ok=True)
for folder in ["brand", "css", "samples"]:
    src = os.path.join(APP_STATIC, folder)
    dst = os.path.join(DOCS, "static", folder)
    if os.path.exists(dst):
        shutil.rmtree(dst)
    shutil.copytree(src, dst)

open(os.path.join(DOCS, ".nojekyll"), "w").close()

# docs/index.html
idx = open(os.path.join(APP_STATIC, "index.html"), encoding="utf-8").read()
idx = idx.replace('href="/static/', 'href="./static/').replace('src="/static/', 'src="./static/').replace('href="/driver"', 'href="./driver.html"')
idx = idx.replace(
    '<button class="nav-tab" data-tab="impact" role="tab">Impact &amp; Cost</button>',
    '<button class="nav-tab" data-tab="impact" role="tab">Impact &amp; Cost</button>\n        <button class="nav-tab" data-tab="video" role="tab">Watch Video</button>',
)
video_panel = """
    <!-- ==================== TAB 5: EXPLAINER VIDEO ==================== -->
    <section class="view-panel" id="panel-video">
      <div class="card">
        <div class="card-header">
          <div>
            <div class="card-title">ParkPulse Nagpur — 2.5 Minute Explainer Video</div>
            <div class="card-subtitle">Walkthrough of the problem, live 2D parking map, zero-login Driver View, cost analysis &amp; rollout plan</div>
          </div>
          <a href="./ParkPulse_Nagpur_Explainer.mp4" download class="btn btn-secondary">Download MP4 (5.2 MB)</a>
        </div>
        <div style="border-radius:14px;overflow:hidden;background:#0B1120;border:1px solid var(--border-light);">
          <video controls preload="metadata" style="width:100%;max-height:70vh;display:block;">
            <source src="./ParkPulse_Nagpur_Explainer.mp4" type="video/mp4" />
          </video>
        </div>
      </div>
    </section>
  </main>"""
idx = idx.replace("  </main>", video_panel)
idx = idx.replace(
    '<script src="./static/js/app.js"></script>',
    '<script>window.PARKPULSE_STATIC = true;</script>\n  <script src="./static/js/app.js"></script>',
)
open(os.path.join(DOCS, "index.html"), "w", encoding="utf-8").write(idx)

# docs/driver.html
drv = open(os.path.join(APP_STATIC, "driver.html"), encoding="utf-8").read()
drv = drv.replace('href="/static/', 'href="./static/').replace('src="/static/', 'src="./static/').replace('href="/"', 'href="./index.html"')
drv = drv.replace(
    "const r = await fetch('/api/state');\n      state = await r.json();",
    "const r = await fetch('./data/static_state.json');\n      state = await r.json();\n      state.lanes.forEach(l => { if (l.snapshots && l.snapshots.length) { const i = Math.floor(Date.now()/60000) % l.snapshots.length; l.latest = Object.assign({}, l.snapshots[i], { scanned_epoch: Date.now()/1000 }); } });",
)
open(os.path.join(DOCS, "driver.html"), "w", encoding="utf-8").write(drv)

# docs/static/js/app.js (static mode wrapper, zero manual reporting!)
js = open(os.path.join(APP_STATIC, "js", "app.js"), encoding="utf-8").read()
js = js.replace(
    "async function fetchState() {",
    """const IS_STATIC = Boolean(window.PARKPULSE_STATIC);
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
        state.data.lanes.forEach((l) => staticApplySnapshot(l, 0));
        state.data.meta.next_scan_at = Date.now() / 1000 + state.data.meta.interval_seconds;
      }
      populateTierSelects();
      renderAll();
      return;
    }""",
)
js = js.replace(
    "function connectSSE() {",
    """function connectSSE() {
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
    }""",
)
js = js.replace(
    "async function runScan(laneId, advance, frameIndex = null) {",
    """async function runScan(laneId, advance, frameIndex = null) {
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
    }""",
)
js = js.replace(
    "$('btnToggleAuto').addEventListener('click', async () => {\n    if (!state.data) return;\n    const nxt = !state.data.meta.auto_enabled;",
    "$('btnToggleAuto').addEventListener('click', async () => {\n    if (!state.data) return;\n    const nxt = !state.data.meta.auto_enabled;\n    if (IS_STATIC) { state.data.meta.auto_enabled = nxt; state.data.meta.next_scan_at = Date.now()/1000 + 60; updateLivePill(); showToast(nxt ? 'Automatic 60-second updates resumed' : 'Automatic updates paused'); return; }",
)
js = js.replace(
    "fetch('/api/settings', {\n          method: 'POST',\n          headers: { 'Content-Type': 'application/json' },\n          body: JSON.stringify({ active_lane_id: state.activeLaneId }),\n        }).catch(() => {});",
    "if (!IS_STATIC) fetch('/api/settings', {\n          method: 'POST',\n          headers: { 'Content-Type': 'application/json' },\n          body: JSON.stringify({ active_lane_id: state.activeLaneId }),\n        }).catch(() => {});",
)
js = js.replace(
    "$('modelSelect').addEventListener('change', async (e) => {",
    "$('modelSelect').addEventListener('change', async (e) => {\n    if (IS_STATIC) { state.data.meta.model_id = e.target.value; $('calcModel').value = e.target.value; updateCostCalc(); showToast(`Preview accuracy level: ${tierLabelFor(e.target.value)}`); return; }",
)
js = js.replace(
    "$('overstaySelect').addEventListener('change', async (e) => {\n    const val = Number(e.target.value);\n    state.dismissedNotifs.clear();",
    "$('overstaySelect').addEventListener('change', async (e) => {\n    const val = Number(e.target.value);\n    state.dismissedNotifs.clear();\n    if (IS_STATIC) { state.data.meta.overstay_threshold = val; showToast(`Long-stay alerts set after ${val} consecutive checks`); renderAll(); return; }",
)
js = js.replace(
    "async function addLaneRoi(polygon) {",
    """function staticSaveRoiEdits() {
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
    }""",
)
js = js.replace(
    "async function deleteLaneRoi(targetId, zoneType = 'parking') {",
    """async function deleteLaneRoi(targetId, zoneType = 'parking') {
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
    }""",
)
js = js.replace(
    "async function resetLaneRois() {",
    """async function resetLaneRois() {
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
    }""",
)
js = js.replace(
    "state.data.lanes.forEach((l) => staticApplySnapshot(l, 0));",
    "state.data.lanes.forEach((l) => { staticApplyRoiEdits(l); staticApplySnapshot(l, 0); });",
)
js = js.replace(
    "function handleUploadFile(file) {",
    "function handleUploadFile(file) {\n    if (IS_STATIC) { $('uploadStatus').innerHTML = `<span class=\"badge badge-blue\">Custom photo upload runs in the local app (./start.sh) — this hosted demo shows all 17 verified real snapshots across Sitabuldi, Dharampeth &amp; Sadar.</span>`; return; }",
)
open(os.path.join(DOCS, "static", "js", "app.js"), "w", encoding="utf-8").write(js)

print("Built clean GitHub Pages docs/ folder successfully!")
