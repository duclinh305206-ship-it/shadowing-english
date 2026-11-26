import json
import os
import sys
import urllib.parse
from http.server import BaseHTTPRequestHandler

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import server


class handler(BaseHTTPRequestHandler):
    def send_json(self, status_code: int, payload: dict):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(parsed.query)

        if parsed.path.endswith("/youtube-transcript"):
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

        if parsed.path.endswith("/dict"):
            word = qs.get("word", [""])[0]
            self.send_json(200, server.lookup_word(word))
            return

        if parsed.path.endswith("/sentence-ipa"):
            text = qs.get("text", [""])[0]
            self.send_json(200, server.sentence_to_ipa_words(text))
            return

        self.send_json(404, {"ok": False, "error": "Not found"})
