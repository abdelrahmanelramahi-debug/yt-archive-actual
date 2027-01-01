"""Boots the search server the way Railway does and asks it a question: python -m unittest tests.test_server

Only the files the Dockerfile copies are used, in an empty folder, started by deploy/entrypoint.sh, so a file
or package missing from the image fails here. No network, no real keys and no Claude call."""
import json
import os
import shutil
import socket
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
import unittest
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock
from urllib.error import HTTPError

from tests.test_config import ROOT, dockerfile_sources

CHUNKS = [  # two minutes of one made-up lesson
    ("vid00000001_0000", "0:00", "ما حكم الصلاة بالحذاء في المسجد"),
    ("vid00000001_0001", "1:00", "لا بأس بذلك إن كان طاهرا"),
]
MAKE_DATA = """
import json, sys, app
ch = next(c for c in app.load_settings()["channels"] if c["search"] == "keyword")
data = app.cpaths(ch)["data"]
data.mkdir(parents=True)
with open(data / "chunks.jsonl", "w", encoding="utf-8") as f:
    for cid, ts, text in json.loads(sys.argv[1]):
        f.write(json.dumps({"chunk_id": cid, "video_id": cid[:11], "title": "درس", "date": "2026-01-01",
                            "timestamp": ts, "url": "https://youtu.be/" + cid[:11], "text": text}) + "\\n")
app.kw_index_channel(ch)
print("SLUG=" + ch["slug"])
"""


class PrivateGitHub(BaseHTTPRequestHandler):
    """Stands in for GitHub's API with one private release, whose archive is in two parts."""
    token, files, updated, cut, busy = "read-only", [], "1", True, True

    def do_GET(self):
        auth = self.headers.get("Authorization")
        if self.path.startswith("/storage/"):  # where GitHub keeps the files: elsewhere, and it gets no token
            data = self.files[int(self.path[-1])]
            start = int((self.headers.get("Range") or "bytes=0-")[6:-1])
            if auth:
                return self.send_error(400)
            self.send_response(206 if start else 200)
            self.send_header("Content-Length", str(len(data) - start))
            self.end_headers()
            if self.cut:  # the first download breaks off in the middle
                type(self).cut = False
                return self.wfile.write(data[:len(data) // 2])
            return self.wfile.write(data[start:])
        if auth != f"Bearer {self.token}":
            return self.send_error(404)  # what GitHub says about a private repository
        if self.busy:  # one hiccup on the first question
            type(self).busy = False
            return self.send_error(502)
        if self.path == "/repos/me/data/releases/tags/data-v1":
            names = ["archive-data.tar.gz.part2", "archive-data.tar.gz"]  # in no particular order
            body = json.dumps({"assets": [{"id": 1 - i, "name": n, "size": len(self.files[1 - i]), "state": "uploaded",
                                           "updated_at": self.updated} for i, n in enumerate(names)]}).encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            return self.wfile.write(body)
        self.send_response(302)
        self.send_header("Location", "/storage/" + self.path[-1])
        self.end_headers()

    def log_message(self, *a):
        pass


class Server(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        for src in dockerfile_sources():
            (self.dir / src).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy(ROOT / src, self.dir / src)
        # nothing from the machine's own setup (keys, DATA_ARCHIVE_URL) reaches the server
        self.env = {"PATH": f"{Path(sys.executable).parent}{os.pathsep}{os.environ['PATH']}", "HOME": str(self.dir),
                    "PYTHONUTF8": "1", "HF_HUB_OFFLINE": "1", "BRAIN_KEY": "test-key"}

    def make_data(self, chunks=CHUNKS):
        r = subprocess.run([sys.executable, "-c", MAKE_DATA, json.dumps(chunks)], cwd=self.dir, env=self.env,
                           capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(r.returncode, 0, r.stderr)
        return r.stdout.split("SLUG=")[1].strip()

    def stop(self):
        self.proc.terminate()
        self.proc.wait()
        return (self.dir / "server.log").read_text(encoding="utf-8")

    def boot(self, **env):
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            port = s.getsockname()[1]
        self.url = f"http://127.0.0.1:{port}"
        log = open(self.dir / "server.log", "w+", encoding="utf-8")
        self.addCleanup(log.close)
        proc = subprocess.Popen(["sh", "deploy/entrypoint.sh"], cwd=self.dir, stdout=log, stderr=log,
                                env={**self.env, "PORT": str(port), **env})
        self.proc = proc
        self.addCleanup(proc.wait)
        self.addCleanup(proc.terminate)
        for _ in range(120):
            try:
                return self.get("/health")
            except OSError:
                if proc.poll() is not None:
                    break
                time.sleep(0.5)
        log.seek(0)
        self.fail("the server didn't start:\n" + log.read()[-4000:])

    def get(self, path, body=None, **headers):
        req = urllib.request.Request(self.url + path, headers={"X-Brain-Key": "test-key", "Content-Type": "application/json",
                                                                   **{k.replace("_", "-"): v for k, v in headers.items()}},
                                     data=json.dumps(body).encode() if body is not None else None)
        with urllib.request.urlopen(req, timeout=20) as r:
            return json.load(r)

    def test_admins_have_no_limits(self):
        subprocess.run([sys.executable, "-c", MAKE_DATA, json.dumps(CHUNKS)], cwd=self.dir, env=self.env, check=True, capture_output=True)
        # nothing answers at that address, so no question here reaches Claude
        self.boot(ANTHROPIC_API_KEY="not-a-real-key", ANTHROPIC_BASE_URL="http://127.0.0.1:1", MAX_PER_IP_HOUR="1", MAX_PER_DAY="2",
                  MAX_MCP_PER_USER_HOUR="1", MAX_MCP_PER_DAY="1")

        def ask(**headers):  # through the connector: the reply is refused, or it is an answer job
            return "short time" in self.get("/mcp/research", {"question": "praying in shoes", "wait": 1}, X_User_Id="a", **headers).get("error", "")

        def stream(**headers):
            req = urllib.request.Request(self.url + "/ask/stream", json.dumps({"question": "praying in shoes"}).encode(),
                                         {"X-Brain-Key": "test-key", "Content-Type": "application/json", "X-Client-IP": "1.2.3.4", **headers})
            try:
                with urllib.request.urlopen(req, timeout=20) as r:
                    return r.status
            except HTTPError as e:
                return e.code

        self.assertEqual([ask(X_Admin="1"), ask(), ask(), ask(X_Admin="1")], [False, False, True, False])
        self.assertEqual([stream(), stream(), stream(**{"X-Admin": "1"})], [200, 429, 200])
        self.assertEqual([stream(**{"X-Client-IP": "5.6.7.8"}), stream(**{"X-Admin": "1"})], [429, 200])  # the day's total: not for admins either

        def search(**headers):
            return self.get("/mcp/call", {"tool": "list_channels", "arguments": {}}, X_User_Id="a", **headers).get("text", "")

        self.assertEqual(["short time" in search(**h) for h in ({"X_Admin": "1"}, {"X_Admin": "1"}, {})], [False] * 3)
        self.assertIn("today's limit", search())
        self.assertNotIn("today's limit", search(X_Admin="1"))

    def test_admin_header_needs_the_key(self):
        import server
        with mock.patch.object(server, "BRAIN_KEY", None):
            self.assertFalse(server._is_admin("1"))
        with mock.patch.object(server, "BRAIN_KEY", "k"):
            self.assertTrue(server._is_admin("1"))
            self.assertFalse(server._is_admin(None))

    def test_boots_without_data(self):
        health = self.boot()
        self.assertTrue(health["ok"])
        self.assertFalse(health["ready"])

    def test_searches_with_data(self):
        slug = self.make_data()
        health = self.boot(ANTHROPIC_API_KEY="not-a-real-key")
        self.assertTrue(health["ready"], health)
        self.assertEqual(health["moments"], 2)
        self.assertIn(slug, [c["slug"] for c in self.get("/channels")["channels"]])
        self.assertEqual([x["text"] for x in self.get(f"/transcript?video_id=vid00000001&slug={slug}")["lines"]],
                         [c[2] for c in CHUNKS])
        # asked without the ال and with ه for ة, as people type it
        found = self.get("/mcp/call", {"tool": "search_lectures",
                                       "arguments": {"query": "praying in shoes", "arabic_terms": ["صلاه بالحذاء"]}})
        self.assertFalse(found["is_error"], found)
        self.assertIn("vid00000001", found["text"])

    def test_a_hidden_video_is_not_found(self):
        slug = self.make_data([*CHUNKS, ("vid00000002_0000", "0:00", "تجوز الصلاة بالحذاء")])

        def boot(hidden):
            (self.dir / "deploy" / "hidden_videos.json").write_text(json.dumps(hidden), encoding="utf-8")
            moments = self.boot(ANTHROPIC_API_KEY="not-a-real-key")["moments"]
            texts = [self.get("/mcp/call", {"tool": tool, "arguments": args})["text"] for tool, args in (
                ("search_lectures", {"query": "praying in shoes", "arabic_terms": ["صلاه بالحذاء"]}),
                ("find_videos", {"titles": ["درس"]}))]
            return moments, [[v in text for v in ("vid00000001", "vid00000002")] for text in texts]

        self.assertEqual(boot({}), (3, [[True, True]] * 2))
        self.stop()
        self.assertEqual(boot({slug: ["vid00000001"]}), (1, [[False, True]] * 2))
        # nothing was deleted: its transcript still opens from an old answer, and off the list it is found again
        self.assertEqual(len(self.get(f"/transcript?video_id=vid00000001&slug={slug}")["lines"]), 2)
        self.stop()
        self.assertEqual(boot({}), (3, [[True, True]] * 2))

    def test_data_from_a_private_release(self):
        slug = self.make_data()
        with tarfile.open(self.dir / "a.tar.gz", "w:gz") as tar:
            tar.add(self.dir / "output" / slug, arcname=slug)
        shutil.rmtree(self.dir / "output")
        packed = (self.dir / "a.tar.gz").read_bytes()
        PrivateGitHub.files = [packed[:len(packed) // 2], packed[len(packed) // 2:]]
        hub = ThreadingHTTPServer(("127.0.0.1", 0), PrivateGitHub)
        threading.Thread(target=hub.serve_forever, daemon=True).start()
        self.addCleanup(hub.server_close)
        self.addCleanup(hub.shutdown)
        env = {"ANTHROPIC_API_KEY": "not-a-real-key", "DATA_GITHUB_API": f"http://127.0.0.1:{hub.server_port}",
               "DATA_ARCHIVE_URL": "https://github.com/me/data/releases/download/data-v1/archive-data.tar.gz"}

        self.assertEqual(self.boot(**env, DATA_ARCHIVE_TOKEN="read-only")["moments"], 2)
        self.assertIn("data refreshed", self.stop())
        self.boot(**env, DATA_ARCHIVE_TOKEN="read-only")
        self.assertIn("unchanged", self.stop())

        PrivateGitHub.updated = "2"  # new data, but the token has run out: what is there stays
        self.assertEqual(self.boot(**env, DATA_ARCHIVE_TOKEN="run-out")["moments"], 2)
        log = self.stop()
        self.assertIn("keeping existing data", log)
        self.assertNotIn("run-out", log)
        self.boot(**env, DATA_ARCHIVE_TOKEN="read-only")
        self.assertIn("data refreshed", self.stop())


class AnswerCache(unittest.TestCase):
    def test_meaningful_differences_miss_the_cache(self):
        import server
        pairs = [
            ("Can I shorten prayers if I travel <80 km?", "Can I shorten prayers if I travel >80 km?"),
            ("هل يجوز القصر لمسافة <80 كم؟", "هل يجوز القصر لمسافة >80 كم؟"),
            ("Does 1/2 day count?", "Does 1.2 day count?"),
            ("Can I give 2.5%?", "Can I give 2.5?"),
            ("ما معنى الدَّيْن؟", "ما معنى الدِّين؟"),
        ]
        with tempfile.TemporaryDirectory() as tmp, mock.patch.multiple(
            server, CACHE_PATH=Path(tmp) / "answers.db", _CACHE={"ver": "test"}
        ):
            for first, other in pairs:
                with self.subTest(first=first, other=other):
                    req = server.AskRequest(question=first)
                    server._cache_put({}, req, first, "first answer", [{"n": 1}], {})
                    self.assertIsNone(server._cache_get({}, server.AskRequest(question=other), other))
                    self.assertEqual(server._cache_get({}, req, first)["answer"], "first answer")

    def test_equivalent_text_hits_but_scholar_selection_must_match(self):
        import server
        q = "أين تغرب الشمس؟"
        req = server.AskRequest(question=q, speakers=["a"])
        self.assertEqual(server._cache_key(req, q), server._cache_key(req, " ا\u0654ين  تغرب\tالشمس؟ "))
        self.assertEqual(server._cache_key(req, "Can I pray sitting?"), server._cache_key(req, "can i pray sitting"))
        other = server.AskRequest(question=q, speakers=["b"])
        self.assertNotEqual(server._cache_key(req, q), server._cache_key(other, q))


class RepeatCounter(unittest.TestCase):
    def test_counts_near_questions_and_keeps_no_words(self):
        import numpy as np
        import server
        rng = np.random.RandomState(1)
        a, b = rng.standard_normal((2, 768))
        vecs = {"Can I pray sitting?": a, "can i pray  sitting": a + 0.01 * b, "May I sit to pray?": a + 0.1 * b, "Is cologne allowed?": b}
        with tempfile.TemporaryDirectory() as tmp, mock.patch.dict(os.environ, {"GEMINI_API_KEY": "k"}), \
                mock.patch.object(server, "REPEATS_PATH", Path(tmp) / "r.db"), \
                mock.patch.object(server.brain, "_ar_query_vecs", lambda qs: np.stack([vecs[q] for q in qs])):
            self.assertIsNone(server._count_repeat("Can I pray sitting?"))
            self.assertLess(server._count_repeat("can i pray  sitting"), 5)
            self.assertEqual(server._count_repeat("answered from the cache, so no vector is asked for", saved=True), 0)
            self.assertLess(server._count_repeat("May I sit to pray?"), 25)
            self.assertGreater(server._count_repeat("Is cologne allowed?"), 90)
            kept = (Path(tmp) / "r.db").read_bytes().lower()
            self.assertFalse(any(w in kept for w in (b"pray", b"cologne")))

    def test_only_visitors_are_counted_and_trouble_is_quiet(self):
        import server
        with mock.patch.object(server.brain, "answer_question_stream", lambda *a, **k: iter([("done", {"usd": 0, "coverage": {}})])), \
                mock.patch.object(server.brain, "add_spend"), mock.patch.object(server, "_cache_get", lambda *a: None), mock.patch.object(server, "_count_repeat") as count:
            for flag in (False, True):
                job = server._start_job({}, "q?", server.AskRequest(question="q?"), "u", count=flag)
                list(server._follow(job, 0))
                for _ in range(100):
                    if count.called or not flag:
                        break
                    time.sleep(0.02)
                self.assertEqual(count.called, flag)
        saved = {"answer": "a", "sources": [], "coverage": {}}
        for hit, stream, counted in ((saved, None, True), (None, lambda *a, **k: 1 / 0, False), (None, lambda *a, **k: iter([("empty", None)]), False)):  # from the cache: a repeat; failed or empty: not one
            with mock.patch.object(server, "_cache_get", lambda *a: hit), mock.patch.object(server.brain, "answer_question_stream", stream), \
                    mock.patch.object(server, "_count_repeat") as count:
                job = {"id": "j", "events": [], "done": False, "cond": server.threading.Condition(), "count": True}
                server._run_job(job, {}, "q?", server.AskRequest(question="q?"))
                self.assertEqual(count.called, counted)
        with mock.patch.dict(os.environ, {"GEMINI_API_KEY": "k"}), \
                mock.patch.object(server.brain, "_ar_query_vecs", lambda qs: None):
            self.assertIsNone(server._count_repeat("anything"))


class ArabicMatching(unittest.TestCase):
    """The keyword indexes on the server were built with norm_text as it is, and Update only rebuilds a channel
    whose transcripts changed. Changing norm_text without rebuilding them all makes searches quietly miss, so if
    this fails on purpose, rebuild and publish every keyword index with the change."""

    def test_norm_text(self):
        import app
        for text, want in {
            "الصَّلَاةُ": "صلاه", "والصلاة": "صلاه", "بالصلاة": "صلاه", "للصلاة": "صلاه",
            "أحمد إلى آدم": "احمد الي ادم", "مؤمن شيئا": "مومن شييا",
            "البيت": "بيت", "الحج": "الحج", "بالبيت": "بيت", "والحج": "والحج",  # on each side of the length limits
            "Riba, RIBA": "riba riba",
        }.items():
            self.assertEqual(app.norm_text(text), want, text)


if __name__ == "__main__":
    unittest.main()
