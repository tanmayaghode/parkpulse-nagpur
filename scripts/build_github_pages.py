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
    "$('modelSelect').addEventListener('change', async (e) => {",
    "$('modelSelect').addEventListener('change', async (e) => {\n    if (IS_STATIC) { state.data.meta.model_id = e.target.value; $('calcModel').value = e.target.value; updateCostCalc(); showToast(`Preview accuracy level: ${tierLabelFor(e.target.value)}`); return; }",
)
js = js.replace(
    "function handleUploadFile(file) {",
    "function handleUploadFile(file) {\n    if (IS_STATIC) { $('uploadStatus').innerHTML = `<span class=\"badge badge-blue\">Custom photo upload runs in the local app (./start.sh) — this hosted demo shows all 17 verified real snapshots across Sitabuldi, Dharampeth &amp; Sadar.</span>`; return; }",
)
open(os.path.join(DOCS, "static", "js", "app.js"), "w", encoding="utf-8").write(js)

print("Built clean GitHub Pages docs/ folder successfully!")
