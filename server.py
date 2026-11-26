import html
import json
import os
import re
import urllib.parse
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

import requests
from youtube_transcript_api import YouTubeTranscriptApi

try:
    import eng_to_ipa as ipa_lib
except Exception:
    ipa_lib = None

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
YT_API = YouTubeTranscriptApi()


def extract_youtube_id(url_or_id: str):
    if not url_or_id:
        return None
    s = url_or_id.strip()
    if re.fullmatch(r"[A-Za-z0-9_-]{11}", s):
        return s
    m = re.search(
        r"(?:youtube\.com/(?:watch\?v=|embed/|shorts/|live/)|youtu\.be/|v=)([A-Za-z0-9_-]{11})",
        s,
    )
    if m:
        return m.group(1)
    parsed = urllib.parse.urlparse(s)
    qs = urllib.parse.parse_qs(parsed.query)
    if "v" in qs and re.fullmatch(r"[A-Za-z0-9_-]{11}", qs["v"][0]):
        return qs["v"][0]
    return None


def clean_caption_text(text: str) -> str:
    t = html.unescape(text or "")
    t = t.replace("\n", " ").replace("\r", " ")
    t = re.sub(r"\[[^\]]*\]", "", t)  # [Music], [Applause], etc.
    t = re.sub(r"<[^>]+>", "", t)
    t = re.sub(r"\s+", " ", t).strip()
    return t


DANGLING_WORDS = {
    "the", "a", "an", "in", "on", "at", "to", "for", "of", "with", "from", "by", "into", "onto",
    "about", "as", "my", "your", "his", "her", "its", "our", "their", "this", "that", "these", "those",
    "is", "are", "was", "were", "am", "be", "been", "being", "have", "has", "had", "do", "does", "did",
    "can", "could", "will", "would", "shall", "should", "may", "might", "must",
    "and", "or", "but", "so", "if", "when", "while", "because", "although", "though", "until", "unless",
    "after", "before", "during", "between", "through", "without", "under", "over",
    "i", "you", "he", "she", "it", "we", "they", "who", "which", "what", "where", "how", "very", "really",
    "also", "just", "only", "still", "already", "even", "not", "no", "all", "some", "any", "every", "each",
}

SENTENCE_STARTERS_RE = re.compile(
    r"\s+(?=(?:good morning|good afternoon|good evening|hello|hi everyone|thank you|thanks for|"
    r"every morning|every day|every evening|first,|first |then |and then |after that|after breakfast|after lunch|after dinner|after work|"
    r"at \d{1,2}(?::\d{2})?\b|usually i|sometimes i|right now|"
    r"i wake|i get|i do|i take|i make|i have|i start|i finish|i go|i work|i study|i like|i love|i live|"
    r"my name|my day|my morning|my favorite|finally|first of all|next i|later i)\b)",
    re.IGNORECASE,
)


def _is_dangling_end(text: str) -> bool:
    words = re.findall(r"[A-Za-z0-9']+", text.strip())
    if not words:
        return False
    return words[-1].lower() in DANGLING_WORDS


def _ends_sentence_punct(text: str) -> bool:
    t = text.strip()
    if not re.search(r"[.!?][\"')\]]*$", t):
        return False
    # Ignore common abbreviations like p.m., a.m., Mr., Mrs., Dr., U.S.
    if re.search(r"\b(?:Mr|Mrs|Ms|Dr|Prof|St|p\.m|a\.m|U\.S|e\.g|i\.e)\.$", t, re.IGNORECASE):
        return False
    return True


def _finalize_sentence(text: str) -> str:
    t = re.sub(r"\s+", " ", text).strip()
    if not t:
        return ""
    if t[0].islower():
        t = t[0].upper() + t[1:]
    return t


def merge_snippets_to_sentences(snippets):
    """Merge YouTube captions into complete, natural sentences without cutting mid-phrase."""
    # Step 1: Build clean non-overlapping timed tokens/chunks
    cleaned = []
    for item in snippets:
        raw_text = item.text if hasattr(item, "text") else item.get("text", "")
        start = float(item.start if hasattr(item, "start") else item.get("start", 0.0))
        dur = float(item.duration if hasattr(item, "duration") else item.get("duration", 2.0))
        txt = clean_caption_text(raw_text)
        if not txt:
            cleaned.append({"start": start, "raw_end": start + dur, "text": "", "is_break": True})
        else:
            cleaned.append({"start": start, "raw_end": start + max(dur, 0.5), "text": txt, "is_break": False})

    # Compute effective non-overlapping end for each speech snippet
    speech_items = []
    for i, cur in enumerate(cleaned):
        if cur["is_break"]:
            continue
        next_start = None
        has_break_after = False
        for j in range(i + 1, len(cleaned)):
            if cleaned[j]["is_break"]:
                has_break_after = True
                continue
            next_start = cleaned[j]["start"]
            break
        eff_end = cur["raw_end"]
        if next_start is not None and next_start > cur["start"]:
            eff_end = min(cur["raw_end"], next_start)
        if eff_end <= cur["start"]:
            eff_end = cur["start"] + 0.8
        speech_items.append({
            "start": cur["start"],
            "end": eff_end,
            "text": cur["text"],
            "gap_after": (next_start - eff_end) if next_start is not None else 9.9,
            "has_break_after": has_break_after,
        })

    if not speech_items:
        return []

    has_punct = sum(1 for s in speech_items if _ends_sentence_punct(s["text"])) >= max(2, len(speech_items) * 0.25)

    # Step 2: Build timed word stream for exact sentence-level splitting
    timed_words = []
    for item in speech_items:
        words = item["text"].split()
        if not words:
            continue
        dur = max(0.3, item["end"] - item["start"])
        step = dur / len(words)
        for wi, w in enumerate(words):
            w_start = item["start"] + wi * step
            w_end = item["start"] + (wi + 1) * step
            is_last_in_item = (wi == len(words) - 1)
            timed_words.append({
                "w": w,
                "start": w_start,
                "end": w_end,
                "gap_after": item["gap_after"] if is_last_in_item else 0.0,
                "break_after": item["has_break_after"] if is_last_in_item else False,
            })

    # Step 3: Split word stream ONLY at complete sentence boundaries
    merged = []
    buf = []

    def flush_buf():
        if not buf:
            return
        sent_text = _finalize_sentence(" ".join(x["w"] for x in buf))
        if sent_text:
            merged.append({
                "start": round(buf[0]["start"], 2),
                "end": round(buf[-1]["end"], 2),
                "en": sent_text,
            })
        buf.clear()

    for idx, tok in enumerate(timed_words):
        buf.append(tok)
        joined = " ".join(x["w"] for x in buf)

        # 1. Explicit sentence punctuation (. ? !)
        if _ends_sentence_punct(tok["w"]):
            flush_buf()
            continue

        # 2. If unpunctuated auto-captions, split on natural pause/music break ONLY if not dangling
        if not has_punct:
            dangling = tok["w"].rstrip(",;:\"'").lower() in DANGLING_WORDS
            if (tok["break_after"] or tok["gap_after"] >= 0.85) and not dangling and len(buf) >= 3:
                flush_buf()
                continue

            # Look ahead: if next word starts a clear new sentence AND current buffer >= 4 words and not dangling
            if idx + 1 < len(timed_words) and len(buf) >= 4 and not dangling:
                upcoming = " ".join(x["w"] for x in timed_words[idx + 1 : idx + 4])
                if SENTENCE_STARTERS_RE.match(" " + upcoming):
                    flush_buf()
                    continue

        # 3. Hard safety cap only at a non-dangling word
        if len(joined) >= 135 and tok["w"].rstrip(",;:\"'").lower() not in DANGLING_WORDS:
            flush_buf()

    flush_buf()

    for i in range(len(merged) - 1):
        if merged[i]["end"] > merged[i + 1]["start"]:
            merged[i]["end"] = round(merged[i + 1]["start"], 2)
        if merged[i]["end"] <= merged[i]["start"]:
            merged[i]["end"] = round(merged[i]["start"] + 1.2, 2)

    return merged


def _translate_single_mymemory(text: str) -> str:
    try:
        r = requests.get(
            "https://api.mymemory.translated.net/get",
            params={"q": text[:450], "langpair": "en|vi"},
            timeout=6,
        )
        if r.status_code == 200:
            tr = (r.json().get("responseData") or {}).get("translatedText") or ""
            if tr and tr.strip().upper() != "QUERY LENGTH LIMIT EXCEEDED":
                return html.unescape(tr).strip()
    except Exception:
        pass
    return ""


def _translate_batch_clients5(chunk):
    payload = "\n".join(chunk)
    try:
        r = requests.get(
            "https://clients5.google.com/translate_a/t",
            params={"client": "dict-chrome-ex", "sl": "en", "tl": "vi", "q": payload},
            headers={"User-Agent": "Mozilla/5.0"},
            timeout=8,
        )
        if r.status_code == 200:
            data = r.json()
            if isinstance(data, list) and data:
                translated_full = data[0] if isinstance(data[0], str) else "".join(str(x) for x in data)
                lines = [ln.strip() for ln in translated_full.split("\n")]
                if len(lines) == len(chunk):
                    return lines
    except Exception:
        pass
    return None


def translate_batch_to_vi(texts):
    """Translate English sentences to Vietnamese (clients5 -> gtx -> MyMemory fallback)."""
    if not texts:
        return []
    results = [""] * len(texts)
    batch_size = 18
    gtx_blocked = False

    for i in range(0, len(texts), batch_size):
        chunk = texts[i : i + batch_size]

        c5 = _translate_batch_clients5(chunk)
        if c5:
            for j, ln in enumerate(c5):
                results[i + j] = ln
            continue

        if not gtx_blocked:
            payload = "\n".join(chunk)
            try:
                resp = requests.get(
                    "https://translate.googleapis.com/translate_a/single",
                    params={
                        "client": "gtx",
                        "sl": "en",
                        "tl": "vi",
                        "dt": "t",
                        "q": payload,
                    },
                    timeout=8,
                )
                if resp.status_code == 200:
                    data = resp.json()
                    translated_full = "".join(seg[0] for seg in data[0] if seg and seg[0])
                    lines = [ln.strip() for ln in translated_full.split("\n")]
                    if len(lines) == len(chunk):
                        for j, ln in enumerate(lines):
                            results[i + j] = ln
                        continue
                elif resp.status_code == 429:
                    gtx_blocked = True
            except Exception:
                pass

        # Fallback: translate chunk concurrently with MyMemory
        from concurrent.futures import ThreadPoolExecutor

        with ThreadPoolExecutor(max_workers=6) as pool:
            futs = [pool.submit(_translate_single_mymemory, s) for s in chunk]
            for j, fut in enumerate(futs):
                results[i + j] = fut.result()

    return results


def fetch_youtube_lesson(video_id: str):
    # 1. Fetch metadata from oEmbed
    title = f"YouTube Video ({video_id})"
    channel = "YouTube"
    try:
        oembed = requests.get(
            f"https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v={video_id}&format=json",
            timeout=6,
        )
        if oembed.status_code == 200:
            meta = oembed.json()
            title = meta.get("title") or title
            channel = meta.get("author_name") or channel
    except Exception:
        pass

    # 2. Fetch real transcript from YouTube
    transcript_list = YT_API.list(video_id)
    selected = None
    for langs in (["en"], ["en-US", "en-GB", "en-AU", "en-CA"]):
        try:
            selected = transcript_list.find_manually_created_transcript(langs)
            break
        except Exception:
            pass

    if selected is None:
        try:
            selected = transcript_list.find_generated_transcript(["en", "en-US", "en-GB"])
        except Exception:
            # Fallback to any transcript and translate to en
            for tr in transcript_list:
                selected = tr.translate("en") if tr.is_translatable else tr
                break

    if selected is None:
        raise ValueError("Video này không có phụ đề (CC) để trích xuất.")

    raw_snippets = selected.fetch()
    merged = merge_snippets_to_sentences(raw_snippets)
    if not merged:
        raise ValueError("Phụ đề video trống hoặc không đọc được.")

    # 3. Translate English sentences to Vietnamese
    vi_list = translate_batch_to_vi([item["en"] for item in merged])
    for idx, item in enumerate(merged):
        item["vi"] = vi_list[idx] if idx < len(vi_list) and vi_list[idx] else "(Nhấn vào từng từ để tra nghĩa nhanh)"

    return {
        "ok": True,
        "youtubeId": video_id,
        "title": title,
        "channel": channel,
        "isAutoGenerated": getattr(selected, "is_generated", False),
        "transcript": merged,
    }


DICT_CACHE = {}


def lookup_word(word: str):
    clean = re.sub(r"^[^a-zA-Z0-9']+|[^a-zA-Z0-9']+$", "", word or "").lower()
    if not clean:
        return {"ok": False}

    if clean in DICT_CACHE:
        return DICT_CACHE[clean]

    ipa_str = ""
    if ipa_lib:
        try:
            res = ipa_lib.convert(clean)
            if res and "*" not in res:
                ipa_str = f"/{res}/"
        except Exception:
            pass

    meaning = ""
    c5 = _translate_batch_clients5([clean])
    if c5 and c5[0]:
        meaning = c5[0]

    if not meaning:
        try:
            r = requests.get(
                "https://translate.googleapis.com/translate_a/single",
                params={"client": "gtx", "sl": "en", "tl": "vi", "dt": "t", "q": clean},
                timeout=3,
            )
            if r.status_code == 200:
                d = r.json()
                meaning = "".join(seg[0] for seg in d[0] if seg and seg[0]).strip()
        except Exception:
            pass

    if not meaning:
        meaning = _translate_single_mymemory(clean)

    res_obj = {"ok": True, "word": clean, "ipa": ipa_str, "meaning": meaning}
    if meaning:
        DICT_CACHE[clean] = res_obj
    return res_obj


def sentence_to_ipa_words(text: str):
    tokens = [t for t in re.split(r"\s+", (text or "").strip()) if t]
    out = []
    for tok in tokens:
        clean = re.sub(r"^[^a-zA-Z0-9']+|[^a-zA-Z0-9']+$", "", tok)
        ipa_val = clean.lower()
        if clean and ipa_lib:
            try:
                res = ipa_lib.convert(clean.lower())
                if res:
                    res = res.replace("ˈ", "").replace("ˌ", "").replace("*", "")
                    if res.strip():
                        ipa_val = res.strip()
            except Exception:
                pass
        out.append({"word": tok, "clean": clean.lower(), "ipa": ipa_val})
    return {"ok": True, "words": out}


class ShadowingHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=BASE_DIR, **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        super().end_headers()

    def send_json(self, status_code: int, payload: dict):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/youtube-transcript":
            qs = urllib.parse.parse_qs(parsed.query)
            raw_url = qs.get("url", qs.get("v", [""]))[0]
            vid = extract_youtube_id(raw_url)
            if not vid:
                self.send_json(400, {"ok": False, "error": "Link hoặc ID YouTube không hợp lệ."})
                return
            try:
                data = fetch_youtube_lesson(vid)
                self.send_json(200, data)
            except Exception as exc:
                self.send_json(500, {"ok": False, "error": f"Không thể lấy phụ đề từ YouTube: {exc}"})
            return

        if parsed.path == "/api/dict":
            qs = urllib.parse.parse_qs(parsed.query)
            word = qs.get("word", [""])[0]
            self.send_json(200, lookup_word(word))
            return

        if parsed.path == "/api/sentence-ipa":
            qs = urllib.parse.parse_qs(parsed.query)
            text = qs.get("text", [""])[0]
            self.send_json(200, sentence_to_ipa_words(text))
            return

        super().do_GET()


def main():
    port = int(os.environ.get("PORT", "8765"))
    server = ThreadingHTTPServer(("0.0.0.0", port), ShadowingHandler)
    print(f"ShadowingEnglish server running at http://localhost:{port}/")
    server.serve_forever()


if __name__ == "__main__":
    main()
