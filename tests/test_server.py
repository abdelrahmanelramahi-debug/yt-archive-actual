"""Boots the search server the way Railway does and asks it a question: python -m unittest tests.test_server

Only the files the Dockerfile copies are used, in an empty folder, started by deploy/entrypoint.sh, so a file
or package missing from the image fails here. No network, no real keys and no Claude call."""
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.request
from pathlib import Path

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
        f.write(json.dumps({"chunk_id": cid, "video_id": "vid00000001", "title": "درس", "date": "2026-01-01",
                            "timestamp": ts, "url": "https://youtu.be/vid00000001", "text": text}) + "\\n")
app.kw_index_channel(ch)
print("SLUG=" + ch["slug"])
"""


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

    def boot(self, **env):
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            port = s.getsockname()[1]
        self.url = f"http://127.0.0.1:{port}"
        log = open(self.dir / "server.log", "w+", encoding="utf-8")
        self.addCleanup(log.close)
        proc = subprocess.Popen(["sh", "deploy/entrypoint.sh"], cwd=self.dir, stdout=log, stderr=log,
                                env={**self.env, "PORT": str(port), **env})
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

    def get(self, path, body=None):
        req = urllib.request.Request(self.url + path, headers={"X-Brain-Key": "test-key", "Content-Type": "application/json"},
                                     data=json.dumps(body).encode() if body is not None else None)
        with urllib.request.urlopen(req, timeout=20) as r:
            return json.load(r)

    def test_boots_without_data(self):
        health = self.boot()
        self.assertTrue(health["ok"])
        self.assertFalse(health["ready"])

    def test_searches_with_data(self):
        r = subprocess.run([sys.executable, "-c", MAKE_DATA, json.dumps(CHUNKS)], cwd=self.dir, env=self.env,
                           capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(r.returncode, 0, r.stderr)
        slug = r.stdout.split("SLUG=")[1].strip()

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
