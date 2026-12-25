<div align="center">

<img src="app/static/brand/streamux-logo.png" alt="Streamux AI — The New Era of Empowerment" width="260" />

# ParkPulse Nagpur

**Turning Hidden Side-Lane Parking into a Live, Easy-to-Use 2D Digital Twin Every 60 Seconds**

*Built for Nagpur's main corridors — Sitabuldi, Dharampeth & Sadar — powered by **Streamux AI** & **Amazon Bedrock (`ap-south-1`, Mumbai)***

[![Live Demo](https://img.shields.io/badge/Live%20Demo-GitHub%20Pages-10B981?style=flat-square)](https://tanmayaghode.github.io/parkpulse-nagpur/)
[![Driver Mode](https://img.shields.io/badge/Driver%20Mode-EN%20%7C%20मराठी%20%7C%20हिंदी-2563EB?style=flat-square)](https://tanmayaghode.github.io/parkpulse-nagpur/driver.html)
[![Explainer Video](https://img.shields.io/badge/Explainer%20Video-2m%2029s%20Full%20HD-F97316?style=flat-square)](https://tanmayaghode.github.io/parkpulse-nagpur/ParkPulse_Nagpur_Explainer.mp4)
[![Accuracy: 97.4% Verified](https://img.shields.io/badge/17--Frame%20Accuracy-97.36%25%20(884%2F908)-10B981?style=flat-square)](#verified-accuracy-and-cost-comparison)

**[Open Live Interactive Dashboard](https://tanmayaghode.github.io/parkpulse-nagpur/)** &nbsp;·&nbsp; **[Open Simple Driver Mode](https://tanmayaghode.github.io/parkpulse-nagpur/driver.html)** &nbsp;·&nbsp; **[Watch 2.5-Min Explainer Video](https://tanmayaghode.github.io/parkpulse-nagpur/ParkPulse_Nagpur_Explainer.mp4)**

</div>

---

## 1. The Problem — Hidden Parking in Nagpur's Side Lanes

On Nagpur's busiest corridors — **Sitabuldi Main Rd**, **West High Court Rd (Dharampeth)**, and **Residency Rd (Sadar)** — vehicles stack along the kerb during peak hours, choking traffic flow. Yet **45–75 metres away**, connecting side lanes often have legal, safe, unused parking capacity. Drivers avoid them because they:

1. **Cannot see** whether spots exist without turning in and risking getting stuck.
2. **Cannot verify** if spaces are actually free right now or safe/legal to use.
3. **Will NOT report anything manually** — real drivers **park, lock the vehicle, and walk away**. Any solution relying on check-ins, departure taps, or manual crowd-reports quickly goes stale and fails.

**ParkPulse Nagpur** solves this with **100% zero-touch automatic camera checks every 60 seconds**, **dual-check tie-breaker verification** (for maximum accuracy without asking drivers for a single tap), a **synced live camera + easy 2D Parking Map**, automatic **Long-Stay / Turnover / Low-Visibility alerts** for NMC & Traffic Police, and a **zero-login trilingual Driver View** (`English | मराठी | हिंदी` + voice readout + solar LED corner sign preview).

---

## 2. How It Works (Architecture)

```mermaid
flowchart LR
    A["Fixed CCTV / Low-Cost RTSP Cam<br/>(1 Frame Every 60s)"] --> B["Local OpenCV Change-Gate<br/>(Skips ~65% Unchanged Frames)"]
    B --> C{"Adaptive Prompt Engine"}
    C -->|"<= 42 bays (Side Lane)"| D["Full-Frame Set-of-Mark (SoM)<br/>(Street Context Preserved)"]
    C -->|"> 42 bays (Wide Lot)"| E["Parallel Batched Contact Sheet<br/>(<= 24 Bay Crops / Call)"]
    D --> F["Amazon Bedrock Converse API<br/>(ap-south-1 · Mumbai)"]
    E --> F
    F --> G["State Manager + SSE Live Push<br/>+ Ground-Truth & KPI Logger"]
    G --> H["Streamux Command Center<br/>(CCTV Feed + Linked 2D Twin)"]
    G --> I["Simple Driver Mode (/driver)<br/>(EN/MR/HI · Voice · QR · LED)"]
```

### Key Differentiators for Competition Judges

- **Adaptive Visual Prompting (`mode="auto"`):** Full-frame Set-of-Mark (`som`) excels on typical 28–40 bay side lanes (**96.4%** on Sitabuldi!), while parallel batched `contact_sheet` tiles eliminate label crowding on 100-bay lots (**90.0%–94.0%** on Sadar, including monsoon drizzle!). This simple engineering innovation boosted Amazon Nova Lite by **+30.6 percentage points** (`59.2% → 89.8%`)!
- **Same CCTV Image ↔ Linked 2D Digital Twin:** Hovering or clicking any bay on the real camera frame highlights the exact bay on the architectural 2D Digital Twin (and vice versa), with colorblind-safe icons (`✓` Free, Car silhouette Occupied, `?` Low Confidence), 2-wheeler/compact markers, walking distance to the main road, and **Best Open Cluster** recommendations.
- **Zero-Shot "Try Any Photo" Mode:** Judges can upload *any* arbitrary overhead/CCTV parking image — no pre-calibrated polygons needed — and Bedrock detects open & occupied spaces and builds a fresh 2D Digital Twin on the fly.
- **Built for Everyday Users (No Complex App Required):**
  - Dedicated `/driver` view: giant traffic-light green/amber/red count, **no login**, QR-poster friendly.
  - **English / मराठी / हिंदी** instant switch + one-tap **Voice Readout** (Web Speech API).
  - **Roadside P10 LED Sign Preview** for riders without smartphones.
  - **Automatic Zero-Reporting Alerts:** Tracks long-stay vehicles (4+ consecutive occupied checks), recent minute-to-minute turnover, shade/rain visibility, and auto-verification status — **no driver check-in, no app install, no manual reporting form**.
- **Authentic Streamux AI Branding:** Official logo and exact design tokens (`#2563EB` Primary Blue, `#F97316` Brand Orange, `Plus Jakarta Sans`, `JetBrains Mono`, Light-first theme with Dark Mode toggle) sourced directly from [streamux.ai](https://streamux.ai).

---

## 3. Sample CCTV Imagery & Full-Spot Coverage

To evaluate real-world reliability across lighting and weather conditions, this demo uses **17 real fixed-camera CCTV frames** spanning 3 distinct street/lot camera views, extended manually beyond the original public reference subsets so **every visible legal parking spot in each frame is mapped (`306` total spots)**:

| Pilot Corridor (Nagpur Context) | Camera ID | Reference Source | Original Ref Bays | **Total Mapped Spots** | Frames | Conditions Covered |
| :--- | :--- | :--- | :---: | :---: | :---: | :--- |
| **Sitabuldi** — Variety Sq Side Lane | `CAM-NGP-01` | PKLot `ufpr04` | 28 | **44 spots** *(+16 curb/side bays)* | 6 | Cloudy & Sunny |
| **Dharampeth** — WHC Cross Lane | `CAM-NGP-02` | PKLot `ufpr05` | 40 | **48 spots** *(+8 curb/lower bays)* | 6 | Sunny w/ heavy shadows & Cloudy |
| **Sadar** — Residency Rd Back Lane | `CAM-NGP-03` | PKLot `pucpr` | 100 | **214 spots** *(+114 north/left/east/entry bays)* | 5 | Sunny peak & **Monsoon Drizzle** |

> **Honest Disclosure:** The CCTV images are real public-benchmark frames mapped onto Sitabuldi, Dharampeth, and Sadar pilot geometry. All **306 visible spots** map 1-to-1 to the **2D Parking Map**; accuracy percentages are computed strictly on the **168 officially labeled reference bays** (`Accuracy Check` toggle in the dashboard). The dashboard UI intentionally uses **plain, non-technical language** so everyday drivers, shopkeepers, and NMC staff never see internal model names or technical jargon.

---

## 4. Verified Accuracy and Cost Comparison

All options below were verified live against the **168 officially labeled reference bays** across Sitabuldi, Dharampeth (heavy tree shadows), and Sadar (wide-angle lot), with zero `unknown` spots on the full **306-spot** sweep.

### Live 17-Frame Dual-Check Consensus Results (Zero Driver Reporting)

Every frame runs two independent checks, and any specific spot where they disagree is automatically resolved via a zoomed-crop tie-breaker check — completely blind to reference labels:

| Corridor | Mapped Spots / Frame | Frames | Lowest Frame | Best Frame | **Combined Verified Accuracy** |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **Sitabuldi Side Lane** *(updated `29–34` per-frame alignment)* | **44 / 44** | 6 | **96.4%** (27/28) | **100.0%** (5 frames!) | **167 / 168 (99.4%)** |
| **Dharampeth Cross Lane** *(heavy dappled shadows)* | **48 / 48** | 6 | **90.0%** (36/40) | **97.5%** (39/40) | **223 / 240 (92.9%)** |
| **Sadar Back Lane** *(full lot incl. monsoon drizzle)* | **214 / 214** | 5 | **97.0%** (97/100) | **100.0%** (incl. rain!) | **494 / 500 (98.8%)** |
| **Total Across All 17 Frames** | **306 spots / frame** | **17** | **90.0%** | **100.0%** | **884 / 908 (97.36%)** |

### Operating Tiers Shown in Dashboard (Plain-Language Options)

| Dashboard Option | Backend Profile (Internal) | Verified Side-Lane Accuracy | Typical Cost / 30-Spot Check | **Raw (28,800/mo)** | **65% Smart Skip (10,080/mo)** | **Cost / Spot / Mo (Gated)** |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| **Economy** | `apac.amazon.nova-lite-v1:0` | ~89.8% | `₹0.026` (`$0.00030`) | `₹747` (`$8.64`) | **`₹262` (`$3.02`)** | **`₹8.72 / spot`** |
| **Balanced ★ Default** | `moonshotai.kimi-k2.5` | **96.4% combined** | `₹0.163` (`$0.00189`) | `₹4,709` (`$54.43`) | **`₹1,648` (`$19.05`)** | **`₹54.94 / spot`** |
| **High Accuracy** | `apac.amazon.nova-pro-v1:0` | 91.3%–96.4% | `₹0.375` (`$0.00434`) | `₹10,812` (`$124.99`) | **`₹3,784` (`$43.75`)** | **`₹126.14 / spot`** |
| **Ultra Precision** | `global.moonshotai.kimi-k3.1` | **97.5%–100.0%** | `₹4.43` (`$0.0512`) | Audit-only | Escalation / Audit | Not for 1-min continuous |

> **Recommended City-Scale Blend:** Run **Economy** for routine checks and escalate low-confidence (<80%) or shadowed frames (~15%) to **Balanced / High Accuracy** — delivering **~94–96% accuracy** at **~₹470/cam/mo** (**₹15.7/spot/month**) with 65% Smart Skip!

### Full Benchmark Archive (196-Bay Earlier Study, `data/benchmark_results.json`)

Reproducible via `python3 scripts/benchmark_models.py` (compares adaptive `auto` vs `som` vs `contact_sheet` across 9 configurations). Notably, adaptive tiling raised Economy (`nova-lite`) accuracy from `59.2% → 89.8%` (+30.6 percentage points), and High Accuracy (`nova-pro`) achieved `94.0%` in monsoon drizzle (`sadar[5]`).

---

## 5. Full Cost Analysis (USD & INR)

### Assumptions
- **Exchange Rate:** `1 USD = ₹86.50`
- **Cadence:** **1 snapshot every 60 seconds** (1 call/min/camera)
- **Active Operating Window:** **16 hrs/day** (07:00–23:00 IST) × 30 days = **`28,800` raw scans / camera / month**
- *(For 24/7 continuous monitoring, multiply AI OPEX by `1.5×` = `43,200` scans / camera / month)*
- **Typical Nagpur Side Lane:** **`~30 bays` per camera** (matches Sitabuldi 28 / Dharampeth 40)
- **Local OpenCV Change-Gating (`MOTION_DIFF_THRESHOLD`):** Free CPU pixel-diff check skips unchanged frames during quiet periods (**65% typical skip rate** → `10,080` actual Bedrock API calls / camera / month)
- **Bedrock Pricing Used (`ap-south-1` / APAC on-demand):**
  - `apac.amazon.nova-lite-v1:0`: **`$0.071`** input / **`$0.284`** output per 1M tokens
  - `apac.amazon.nova-pro-v1:0`: **`$0.94`** input / **`$3.76`** output per 1M tokens

### A. Per-Camera Monthly AI Inference Cost (Typical 30-Bay Side Lane)

*(Measured side-lane token usage: Nova Lite ≈ 2,400 in / 470 out → **`$0.00030` / scan**; Nova Pro ≈ 2,520 in / 525 out → **`$0.00434` / scan**)*

| Deployment Strategy | Accuracy | Cost / Call | **Raw (28,800 calls/mo)** | **65% Motion-Gated (10,080 calls/mo)** | **Cost / Bay / Mo (Gated)** |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **Economy:** Nova Lite (`auto`) | ~89.8% | `₹0.026` (`$0.00030`) | `₹747` (`$8.64`) | **`₹262` (`$3.02`)** | **`₹8.72 / bay`** |
| **Hybrid Tiered ★ Recommended:** 85% Lite + 15% Pro escalation* | **~92–94%** | `₹0.078` (`$0.00091`) | `₹2,257` (`$26.09`) | **`₹790` (`$9.13`)** | **`₹26.33 / bay`** |
| **Max Accuracy (Demo Default):** Nova Pro (`auto`) | ~91.3%–96.4% | `₹0.375` (`$0.00434`) | `₹10,812` (`$124.99`) | **`₹3,784` (`$43.75`)** | **`₹126.14 / bay`** |

*\*Hybrid Tiered routes every changed frame to Nova Lite first and escalates only low-confidence (`<80%`), heavy-shadow, or peak-hour frames (~15%) to Nova Pro — delivering near-Pro accuracy at **~5× lower cost**.*

> **Extra Lever — 2-Minute Cadence Off-Peak:** Polling every 2 min outside peak hours (12–4 PM, 9–11 PM) cuts another **~25–30%**, lowering Economy cost to **~₹190/cam/mo**!

### B. Scaling Cost Table — Pilot to City-Wide Nagpur (Monthly Run-Rate)

Includes **AI OPEX (65% motion-gated, 16 hrs/day)** + **Lean AWS Cloud Hosting** (EC2/ECS backend + S3 lifecycle snapshot retention + CloudWatch):

| Scale Tier | Cameras | Approx. Bays | Hosting Infra / Mo | AI OPEX (Hybrid ★) | **Total / Mo (Hybrid ★)** | **Total / Mo (Nova Lite)** | **Effective Cost / Bay / Mo** |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Phase 1: Micro-Pilot** | 3 | ~90 | `₹1,038` (`$12`) | `₹2,370` (`$27.4`) | **`₹3,408` (`$39.4`)** | `₹1,823` (`$21.1`) | **`₹37.9` (Lite: `₹20.3`)** |
| **Phase 2: Corridor Scale** | 30 | ~900 | `₹2,768` (`$32`) | `₹23,698` (`$274`) | **`₹26,466` (`$306`)** | `₹10,615` (`$123`) | **`₹29.4` (Lite: `₹11.8`)** |
| **Phase 3: City-Wide NMC** | 300 | ~9,000 | `₹19,895` (`$230`) | `₹2,36,980` (`$2,740`) | **`₹2,56,875` (`$2,970`)** | `₹98,369` (`$1,137`) | **`₹28.5` (Lite: `₹10.9`)** |

*(Note: 100-bay wide-angle lots like Sadar run 5 parallel tile batches per scan; if a 300-camera city deployment mixes 90% side-lanes + 10% large lots, add ~8% to AI OPEX. Interactive sliders for exact camera counts, active hours, and gating % are built into the **AI & Cost Analysis** tab of the dashboard.)*

### C. Hardware CAPEX — Start Small, Don't Over-Buy

| Component | Option A: Zero-CAPEX Start | Option B: Low-Cost Expansion | Notes |
| :--- | :---: | :---: | :--- |
| **Camera per side lane** | **₹0** (reuse existing NMC / shopkeeper CCTV) | **₹3,200** (1080p outdoor Wi-Fi/RTSP cam + mount) | 1 camera covers 25–40 bays |
| **Corner Signage (No-App)** | **₹150** (waterproof QR board: *"Scan for Free Spots"*) | **₹8,500** (solar P10 LED matrix: `14 FREE ← 45m`) | Placed only at main-road entry |
| **Installation & Power** | ₹500 (existing pole / shop tap) | ₹1,500 (conduit + Surge adapter) | Zero road trenching / ground loops! |
| **Compare vs. Ultrasonic/Magnetic Pucks** | — | **₹60,000–₹1,20,000 / lane** (₹2.5k–4k × 30 bays) | **ParkPulse is 12×–25× cheaper in CAPEX** |

### D. Phased Rollout Plan for Nagpur

| Phase | Timeline | Scope | Hardware CAPEX | Monthly Run-Rate | Success Gate |
| :--- | :--- | :--- | :---: | :---: | :--- |
| **Phase 1 · Micro-Pilot** | Weeks 1–4 | 3 lanes (Sitabuldi, Dharampeth, Sadar) | **₹0 – ₹9,600** | **₹1.8k – ₹3.4k** | ≥92% accuracy, QR adoption, <65s freshness |
| **Phase 2 · Corridor Scale** | Months 2–4 | 30 lanes (incl. Mahal & Itwari spill) | ₹38k – ₹75k (incl. 6 LED signs) | ₹10.6k – ₹26.5k | 25–35% drop in main-street kerb parking |
| **Phase 3 · City-Wide NMC** | Months 5–12 | 300 lanes across 10 NMC Zones | Ward-budget phased | ₹98k – ₹2.57L | Open API for Maps, NMC & Traffic Police |

---

## 6. How We Know It Is Working (KPIs)

| Stakeholder | Metric | Target (30-Day Pilot) | How Tracked |
| :--- | :--- | :--- | :--- |
| **AI Reliability** | Exact bay occupancy accuracy | **≥ 93%** (measured: **91.3%–96.4%**) | Continuous audit vs labeled frames (`GT Check`) |
| **Main-Street Congestion** | Kerb-parked cars on main street at peak (6–9 PM) | **−25% to −35%** | Weekly NMC/Traffic Police corridor count |
| **Drivers & 2W Riders** | Average time spent searching for parking | **< 3 min (−60%)** | Probe trips & QR check-to-park timestamps |
| **Side-Lane Efficiency** | Utilization of hidden side-lane bays | **65–80%** (balanced vs main kerb) | Automated 1-min occupancy time-series |
| **Citizen Trust** | Data freshness & user mismatch flag rate | **< 65s age · < 3% flags** | Built-in `Roadside Flag` button & SLA log |

---

## 7. Quick Start (Run Locally)

### Prerequisites
- Python **3.8+** (`requests`, `Pillow`, `numpy`, `opencv-python`)
- An **Amazon Bedrock API key** (via `AWS_BEARER_TOKEN_BEDROCK` in `.env` or local `bedrock-long-term-api-key.csv` — **gitignored, never commit keys!**)

### Run in 2 Commands

```bash
pip install -r requirements.txt
python3 run.py
```

Open:
- **Streamux Command Center & 2D Digital Twin:** `http://127.0.0.1:8080/`
- **Ultra-Simple Trilingual Driver Mode (Mobile / QR):** `http://127.0.0.1:8080/driver`

### Reproduce the Bedrock Accuracy Benchmark

```bash
python3 scripts/benchmark_models.py
```

### Environment Variables (`.env.example`)

```env
AWS_REGION=ap-south-1
AWS_BEARER_TOKEN_BEDROCK=<your-key-or-use-gitignored-csv>
BEDROCK_MODEL_ID=moonshotai.kimi-k2.5
INFERENCE_MODE=auto
SCAN_INTERVAL_SECONDS=60
MOTION_DIFF_THRESHOLD=0.0
PORT=8080
```

> **Security Note:** `.gitignore` excludes `bedrock-long-term-api-key.csv`, `.env`, `.env.*`, and `data/runtime/`. Credentials are loaded strictly server-side and never exposed to frontend code or logs.

---

## 8. Repository Structure

```text
├── run.py                         # Single-command launcher (HTTP + SSE + 60s scheduler)
├── requirements.txt               # Minimal dependencies (requests, Pillow, numpy, opencv-python)
├── .env.example                   # Safe config template (no secrets)
├── app/
│   ├── config.py                  # Safe env/CSV key loader & Bedrock pricing table
│   ├── bedrock_vision.py          # Adaptive SoM / Batched Contact-Sheet + Zero-Shot Upload AI
│   ├── image_utils.py             # Set-of-Mark overlays, bay crop grids, OpenCV motion diff
│   ├── scheduler.py               # 60-second capture-and-infer loop, history, SSE events
│   ├── server.py                  # Multi-threaded REST + Server-Sent Events server
│   └── static/
│       ├── index.html             # Streamux Command Center (Live Twin, Upload, Impact, Cost)
│       ├── driver.html            # Zero-login EN/मराठी/हिंदी Driver & QR Sign Mode
│       ├── css/styles.css         # streamux.ai design tokens (Light default + Dark toggle)
│       ├── js/app.js              # Interactive CCTV ↔ 2D Twin engine & Cost Calculator
│       ├── brand/                 # Official Streamux AI logo & mark
│       └── samples/               # 17 real PKLot CCTV frames (sitabuldi, dharampeth, sadar)
├── data/
│   ├── lanes_config.json          # Nagpur corridor metadata, row groups & phased rollout
│   ├── sample_frames.json         # Ground-truth polygons & weather metadata (PKLot)
│   └── benchmark_results.json     # Live verified Bedrock benchmark leaderboard
└── scripts/
    └── benchmark_models.py        # Reproducible accuracy/latency/cost benchmark script
```

---

## 9. Credits

- **Brand & Design System:** [Streamux AI](https://streamux.ai) — *The New Era of Empowerment*
- **AI Inference:** Amazon Bedrock (`ap-south-1`, Mumbai)
- **Sample CCTV Dataset:** PKLot (Almeida et al., UFPR/PUCPR) via Hugging Face `Voxel51/PKLot`
