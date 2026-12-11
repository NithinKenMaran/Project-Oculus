# Oculus web app (final-round demo)

The hospital staff app from the round-2 deck: doctor sign-in → worklist → tests ordered →
slide viewer with AI overlay → confirm/reject → report draft → sign & release, plus a
**Live unit** page for the ESP32-CAM and an **Audit log** (every sign-in/view/signature).

Plain HTML/CSS/JS, no build step, no dependencies. Same folder runs on the laptop and on Vercel.

## Logins
| Username      | Password     | Who                         |
|---------------|--------------|-----------------------------|
| `judge`       | `oculus2026` | Judges (shown on the login page) |
| `priya.raman` | `oculus`     | Dr. Priya Raman, as in the deck |
| `demo`        | `demo`       | Spare                       |

Demo-grade auth (checked in the browser). Results, signatures and the audit log live in the
browser's localStorage, so each judge's phone has its own copy. "Reset demo data" is on the Audit log page.

## 1. Run on the laptop
```bash
cd "Final Demo/webapp"
python3 -m http.server 8000
```
Open http://localhost:8000. Use the laptop copy for the live camera: the ESP32-CAM serves plain
http, which browsers block on an https page (Vercel).

## 2. Real microscopy images (Wikimedia Commons)
```bash
cd "Final Demo/webapp"
python3 scripts/fetch_images.py          # ~6 openly licensed images per category
```
This fills `images/<category>/` and `images/manifest.json` (title, author, licence, source link;
the app prints the credit under each field). Categories: `malaria`, `blood_normal`, `afb`, `fungi`.
`images/annotations.json` holds a pre-recorded reference analysis for each library image
(boxes + labels, and a slide-level summary per category). The worklist cases show those, since
the prototype has no lenses yet; camera captures and uploads are analysed live by `js/analyze.js`.
If you re-download images, the file names may change: re-check `annotations.json` (an image
without an entry is analysed live instead). "Images → Synthetic" under the viewer switches a case
to generated fields with live analysis.
Without the download, the app generates its own fields (`js/synth.js`) so it always works offline.

## 3. Deploy to Vercel (so judges can log in from their phones)
Option A, CLI:
```bash
npm i -g vercel
cd "Final Demo/webapp"
vercel            # first time: log in, accept defaults (framework: Other, no build command)
vercel --prod
```
Option B, no CLI: push `webapp/` to a GitHub repo → vercel.com → Add New Project → import it →
Framework preset "Other", build command empty, output directory `.` → Deploy.

Run step 2 **before** deploying so the images ship with the site.

## 4. Live unit (ESP32-CAM)
On the laptop copy: Live unit → enter `http://oculus-cam.local` (or the IP the CAM prints on
serial / Windows) → Connect. Uses the firmware's endpoints (see `../firmware/README.md`):
`:81/stream` (MJPEG), `/capture` (JPEG), `/status`, `/light?level=0..255`, all with CORS `*`.
"Capture from camera" grabs a still, runs the selected protocol's analysis on it and draws boxes;
"Attach as field" adds it to a patient's slide so it shows up in the viewer and report.
"Upload image" does the same with any picture (handy on Vercel or if the camera misbehaves).

## How the "AI" works (say this honestly if asked)
`js/analyze.js` is a classical vision pipeline that runs in the browser on any image:
stain-colour thresholding → connected components → shape features (area, fill ratio,
elongation) → rule-based look-up table.
- Giemsa/Leishman: RBC count from pink area, intracellular purple objects → ring (hollow) vs
  trophozoite (solid), host-cell enlargement → *P. vivax* vs *P. falciparum*, WBC nuclei →
  neutrophil/lymphocyte/monocyte/eosinophil, extracellular specks → platelet estimate (×15,000/field).
- Ziehl–Neelsen: red elongated objects → bacilli and clumps → WHO/IUATLD grade.
- KOH/LPCB: elongated blue objects → septate hyphae; conidial colour → *A. fumigatus* (blue-green) vs *A. niger* (dark).

It stands in for the trained models in "What's next". It is a demonstrator, not a diagnostic device.

## Files
- `index.html`, `css/styles.css`
- `js/data.js` patients, tests, users, units (all fictional; edit freely)
- `js/synth.js` procedural micrographs (deterministic per test/field)
- `js/analyze.js` vision pipeline + slide-level summary
- `js/app.js` screens and routing
- `scripts/fetch_images.py` Wikimedia downloader
