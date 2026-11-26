import json
import mimetypes
import os
import sys
import urllib.parse
from http.server import BaseHTTPRequestHandler

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, BASE_DIR)
import server

STATIC_FILES = {"index.html", "styles.css", "data.js", "app.js", "robots.txt"}


class handler(BaseHTTPRequestHandler):
    def send_json(self, status_code: int, payload: dict):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(body)

    def send_static(self, filename: str):
        fpath = os.path.join(BASE_DIR, filename)
        if not os.path.isfile(fpath):
            self.send_json(404, {"ok": False, "error": f"File not found: {filename}"})
            return
        ctype, _ = mimetypes.guess_type(fpath)
        if not ctype:
            ctype = "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript", "text/javascript"):
            ctype += "; charset=utf-8"
        with open(fpath, "rb") as f:
            data = f.read()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(parsed.query)
        route = (qs.get("route", [""])[0] or parsed.path).lstrip("/")

        if route in ("youtube-transcript", "api/youtube-transcript"):
            raw_url = qs.get("url", qs.get("v", [""]))[0]
            vid = server.extract_youtube_id(raw_url)
            if not vid:
                self.send_json(400, {"ok": False, "error": "Link hoặc ID YouTube không hợp lệ."})
                return
            try:
                data = server.fetch_youtube_lesson(vid)
                self.send_json(200, data)
            except Exception as exc:
                self.send_json(500, {"ok": False, "error": f"Không thể lấy phụ đề từ YouTube: {exc}"})
            return

        if route in ("dict", "api/dict"):
            word = qs.get("word", [""])[0]
            self.send_json(200, server.lookup_word(word))
            return

        if route in ("sentence-ipa", "api/sentence-ipa"):
            text = qs.get("text", [""])[0]
            self.send_json(200, server.sentence_to_ipa_words(text))
            return

        if route in ("", "api/index"):
            self.send_static("index.html")
            return

        if route in STATIC_FILES:
            self.send_static(route)
            return

        self.send_json(404, {"ok": False, "error": "Not found", "route": route})
