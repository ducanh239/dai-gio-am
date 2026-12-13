#!/usr/bin/env python3
"""Verify every live stream (including HLS sub-playlists & first segment) and playlist track in stations.json."""

import json
import pathlib
import sys
import urllib.error
import urllib.parse
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
STATIONS_PATH = ROOT / "stations.json"
ORIGIN = "https://dai-gio-am.pages.dev"


def fetch_bytes(url: str, byte_range: str | None = None) -> tuple[int, str, str, str, bytes]:
    headers = {
        "User-Agent": "Mozilla/5.0 (compatible; DaiGioAmHealthCheck/1.0)",
        "Origin": ORIGIN,
    }
    if byte_range:
        headers["Range"] = byte_range

    req = urllib.request.Request(url, headers=headers, method="GET")
    with urllib.request.urlopen(req, timeout=12) as resp:
        code = resp.getcode()
        ct = (resp.headers.get("Content-Type") or "").lower()
        cors = resp.headers.get("Access-Control-Allow-Origin") or "NONE"
        final_url = resp.geturl()
        body = resp.read(4096 if not byte_range else 2048)
        return code, final_url, ct, cors, body


def parse_playlist_refs(text: str) -> list[str]:
    lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
    return [ln for ln in lines if not ln.startswith("#")]


def check_hls_deep(url: str) -> tuple[bool, str]:
    try:
        code, final_url, ct, cors, body = fetch_bytes(url)
        if code not in (200, 206):
            return False, f"HTTP {code}"

        text = body.decode("utf-8", errors="ignore")
        if "#EXTM3U" not in text:
            return False, f"HTTP {code} thiếu #EXTM3U (CT={ct})"

        refs = parse_playlist_refs(text)
        if not refs or any(r.lower() == "null" for r in refs):
            return False, "Playlist HLS rỗng hoặc chứa segment 'null'"

        next_url = urllib.parse.urljoin(final_url, refs[0])

        # Follow variant sub-playlist if master playlist
        if ".m3u8" in next_url.lower() or "#EXT-X-STREAM-INF" in text:
            code2, final2, ct2, cors2, body2 = fetch_bytes(next_url)
            if code2 not in (200, 206):
                return False, f"Sub-playlist HTTP {code2}"
            text2 = body2.decode("utf-8", errors="ignore")
            if "#EXTM3U" not in text2:
                return False, f"Sub-playlist thiếu #EXTM3U (CT={ct2})"
            refs2 = parse_playlist_refs(text2)
            if not refs2 or any(r.lower() == "null" for r in refs2):
                return False, "Sub-playlist rỗng hoặc chứa segment 'null'"
            next_url = urllib.parse.urljoin(final2, refs2[0])
            cors = cors2 if cors2 != "NONE" else cors

        # Verify first actual media segment
        seg_code, _, seg_ct, seg_cors, seg_bytes = fetch_bytes(next_url, "bytes=0-1023")
        if seg_code not in (200, 206) or not seg_bytes:
            return False, f"Segment lỗi HTTP {seg_code}"
        if "text/html" in seg_ct:
            return False, f"Segment trả về HTML ({seg_ct})"

        return True, f"HTTP {code} HLS + Segment OK (CORS={seg_cors})"
    except urllib.error.HTTPError as err:
        return False, f"HTTP {err.code}"
    except Exception as err:
        return False, str(err)


def check_url(url: str, expected_format: str) -> tuple[bool, str]:
    if expected_format == "hls":
        return check_hls_deep(url)

    try:
        code, _, ct, cors, chunk = fetch_bytes(url, "bytes=0-1023")
        if code not in (200, 206):
            return False, f"HTTP {code}"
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
            for idx, track in enumerate(station.get("fallbackTracks", []), start=1):
                total_checks += 1
                ok, detail = check_url(track["url"], "audio")
                tag = "OK  " if ok else "FAIL"
                print(f"[{tag}] {sid} (fallback #{idx} - {track['title']}): {detail}")
                if not ok:
                    failures.append(f"{sid} fallback #{idx} ({track['title']}): {detail}")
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
