#!/usr/bin/env python3
"""Verify every live stream and playlist track in stations.json."""

import json
import pathlib
import sys
import urllib.error
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
STATIONS_PATH = ROOT / "stations.json"
ORIGIN = "https://dai-gio-am.pages.dev"


def check_url(url: str, expected_format: str) -> tuple[bool, str]:
    headers = {
        "User-Agent": "Mozilla/5.0 (compatible; DaiGioAmHealthCheck/1.0)",
        "Origin": ORIGIN,
    }
    if expected_format != "hls":
        headers["Range"] = "bytes=0-1023"

    req = urllib.request.Request(url, headers=headers, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=12) as resp:
            code = resp.getcode()
            ct = (resp.headers.get("Content-Type") or "").lower()
            cors = resp.headers.get("Access-Control-Allow-Origin") or "NONE"
            chunk = resp.read(2048)

            if code not in (200, 206):
                return False, f"HTTP {code}"

            if expected_format == "hls":
                text = chunk.decode("utf-8", errors="ignore")
                if "#EXTM3U" not in text:
                    return False, f"HTTP {code} thiếu #EXTM3U (CT={ct})"
                return True, f"HTTP {code} HLS OK (CORS={cors})"

            if not chunk:
                return False, f"HTTP {code} rỗng"
            if "text/html" in ct:
                return False, f"HTTP {code} trả về HTML thay vì audio"
            return True, f"HTTP {code} Audio OK (CT={ct}, CORS={cors})"
    except urllib.error.HTTPError as err:
        return False, f"HTTP {err.code}"
    except Exception as err:
        return False, str(err)


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")

    data = json.loads(STATIONS_PATH.read_text(encoding="utf-8"))
    stations = data.get("stations", [])
    total_checks = 0
    failures: list[str] = []

    for station in stations:
        sid = station["id"]
        name = station["name"]
        mode = station.get("mode", "live")

        if mode == "live":
            for idx, stream in enumerate(station.get("streams", []), start=1):
                total_checks += 1
                ok, detail = check_url(stream["url"], stream.get("format", "audio"))
                tag = "OK  " if ok else "FAIL"
                print(f"[{tag}] {sid} (stream #{idx} - {name}): {detail}")
                if not ok:
                    failures.append(f"{sid} stream #{idx}: {detail} ({stream['url']})")
        else:
            for idx, track in enumerate(station.get("tracks", []), start=1):
                total_checks += 1
                ok, detail = check_url(track["url"], "audio")
                tag = "OK  " if ok else "FAIL"
                print(f"[{tag}] {sid} (track #{idx} - {track['title']}): {detail}")
                if not ok:
                    failures.append(f"{sid} track #{idx} ({track['title']}): {detail}")

    print(f"\nTổng kết: {total_checks - len(failures)}/{total_checks} nguồn hoạt động tốt.")
    if failures:
        print("\nDanh sách nguồn lỗi:")
        for item in failures:
            print(f" - {item}")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
