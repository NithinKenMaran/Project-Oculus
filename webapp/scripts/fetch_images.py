#!/usr/bin/env python3
"""
Download openly licensed microscopy images from Wikimedia Commons into webapp/images/
and write images/manifest.json (with author + licence credits the app shows under each field).

Usage (from the webapp folder):
    python3 scripts/fetch_images.py            # up to 6 images per category
    python3 scripts/fetch_images.py --max 4
    python3 scripts/fetch_images.py --only afb malaria

Standard library only. If Python's SSL certificates are missing on a Mac, it falls back to `curl`.
Remove an image you don't like by deleting its entry from images/manifest.json.
"""
import argparse
import html
import json
import os
import re
import subprocess
import sys
import time
import urllib.parse
import urllib.request

API = "https://commons.wikimedia.org/w/api.php"
UA = "OculusHackathonDemo/1.0 (educational demo; python-urllib)"

# category -> Commons search queries (category names must match OC.PROTOCOLS[*].lib in js/data.js)
QUERIES = {
    "malaria": [
        "Plasmodium vivax thin blood film Giemsa",
        "Plasmodium falciparum ring forms thin blood smear",
        "malaria parasites blood smear Giemsa",
    ],
    "blood_normal": [
        "peripheral blood smear neutrophil Wright stain",
        "normal human blood smear",
        "lymphocyte blood smear",
    ],
    "afb": [
        "Mycobacterium tuberculosis Ziehl-Neelsen sputum",
        "acid-fast bacilli Ziehl-Neelsen stain",
    ],
    "fungi": [
        "Aspergillus fumigatus lactophenol cotton blue",
        "Aspergillus conidiophore microscopy",
        "Aspergillus niger microscopy",
    ],
}
EXCLUDE = re.compile(r"(diagram|life ?cycle|map|chart|logo|graph|drawing|illustration|scheme|schema|colon[iy]|culture plate|petri|agar|\.svg|\.gif|\.tif)", re.I)
OK_LICENSE = re.compile(r"(cc[- ]?by|cc0|public domain|pd)", re.I)


def get(url, binary=False):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    try:
        with urllib.request.urlopen(req, timeout=40) as r:
            data = r.read()
    except Exception as e:  # SSL cert problems on python.org Mac builds -> use curl
        if "CERTIFICATE" not in str(e).upper() and "SSL" not in str(e).upper():
            raise
        data = subprocess.run(["curl", "-sSL", "-A", UA, url], check=True, capture_output=True).stdout
    return data if binary else json.loads(data.decode("utf-8"))


def search(query, limit=20):
    params = {
        "action": "query", "format": "json", "generator": "search", "gsrnamespace": "6",
        "gsrsearch": query, "gsrlimit": str(limit), "prop": "imageinfo",
        "iiprop": "url|mime|size|extmetadata", "iiurlwidth": "1024",
    }
    data = get(API + "?" + urllib.parse.urlencode(params))
    pages = sorted((data.get("query") or {}).get("pages", {}).values(), key=lambda p: p.get("index", 0))
    return pages


def strip_html(s):
    return html.unescape(html.unescape(re.sub(r"<[^>]+>", "", s or ""))).strip()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--max", type=int, default=6, help="images per category")
    ap.add_argument("--only", nargs="*", help="categories to fetch (default: all)")
    args = ap.parse_args()

    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    img_dir = os.path.join(root, "images")
    os.makedirs(img_dir, exist_ok=True)
    man_path = os.path.join(img_dir, "manifest.json")
    manifest = {}
    if os.path.exists(man_path):
        try:
            manifest = json.load(open(man_path))
        except Exception:
            manifest = {}

    for cat, queries in QUERIES.items():
        if args.only and cat not in args.only:
            continue
        os.makedirs(os.path.join(img_dir, cat), exist_ok=True)
        entries, seen = [], set()
        for q in queries:
            if len(entries) >= args.max:
                break
            try:
                pages = search(q)
            except Exception as e:
                print(f"  ! search failed for '{q}': {e}")
                continue
            for p in pages:
                if len(entries) >= args.max:
                    break
                title = p.get("title", "")
                ii = (p.get("imageinfo") or [{}])[0]
                meta = ii.get("extmetadata") or {}
                lic = strip_html((meta.get("LicenseShortName") or {}).get("value", ""))
                if title in seen or EXCLUDE.search(title) or ii.get("mime") not in ("image/jpeg", "image/png"):
                    continue
                if not OK_LICENSE.search(lic) or min(ii.get("width", 0), ii.get("height", 0)) < 400:
                    continue
                seen.add(title)
                url = ii.get("thumburl") or ii.get("url")
                ext = ".png" if ii.get("mime") == "image/png" else ".jpg"
                fname = f"{cat}/{len(entries) + 1}{ext}"
                try:
                    blob = get(url, binary=True)
                except Exception as e:
                    print(f"  ! download failed {title}: {e}")
                    continue
                with open(os.path.join(img_dir, fname), "wb") as f:
                    f.write(blob)
                entries.append({
                    "file": fname,
                    "title": title.replace("File:", "").rsplit(".", 1)[0][:90],
                    "author": strip_html((meta.get("Artist") or {}).get("value", ""))[:80] or "Unknown author",
                    "license": lic,
                    "source": ii.get("descriptionurl", ""),
                })
                print(f"  + {cat:13s} {fname:18s} {lic:14s} {title}")
                time.sleep(0.3)  # be polite to the API
        manifest[cat] = entries
        print(f"{cat}: {len(entries)} images")

    with open(man_path, "w") as f:
        json.dump(manifest, f, indent=2)
    print(f"\nWrote {man_path}. Reload the app; each field shows its credit line.")


if __name__ == "__main__":
    sys.exit(main())
