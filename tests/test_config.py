"""Fast checks on the files a deploy depends on. Standard library only: python -m unittest tests.test_config"""
import json
import re
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def dockerfile_sources():
    """Every file the Dockerfile copies from the repo into the image."""
    text = re.sub(r"\\\r?\n", " ", (ROOT / "Dockerfile").read_text(encoding="utf-8"))
    out = []
    for args in re.findall(r"^\s*(?:COPY|ADD)\s+(.+)$", text, re.MULTILINE | re.IGNORECASE):
        if "--from=" in args:
            continue
        words = json.loads(args) if args.lstrip().startswith("[") else args.split()
        out += [w for w in words if not w.startswith("--")][:-1]
    return out


def watched(paths):
    """Which of these paths Railway's watch patterns match. The patterns are gitignore-style, so git does the matching."""
    lines = (ROOT / ".github" / "railway-watch-paths.txt").read_text(encoding="utf-8")
    with tempfile.TemporaryDirectory() as d:
        subprocess.run(["git", "init", "-q", d], check=True)
        Path(d, ".git", "info", "exclude").write_text(lines, encoding="utf-8")
        r = subprocess.run(["git", "check-ignore", "--no-index", "--stdin"], cwd=d, text=True,
                           input="\n".join(paths), stdout=subprocess.PIPE)
    return set(r.stdout.split("\n")) - {""}


class Deploy(unittest.TestCase):
    def test_dockerfile_sources_exist(self):
        self.assertIn("server.py", dockerfile_sources())  # the parser above still understands the Dockerfile
        for src in dockerfile_sources():
            self.assertTrue((ROOT / src).exists(), f"the Dockerfile copies {src}, which isn't in the repo")

    def test_watch_paths_cover_the_image(self):
        need = [*dockerfile_sources(), "Dockerfile", ".dockerignore"]
        self.assertEqual(set(need) - watched(need), set(), "in the image, but a change to it wouldn't redeploy Railway")

    def test_watch_paths_cover_a_publish(self):
        # app.py's _git_push_settings pushes these; if neither matched, new data would never go live
        self.assertEqual(watched(["settings.json", "deploy/data.version"]), {"settings.json", "deploy/data.version"})

    def test_watch_paths_skip_the_website_and_docs(self):
        self.assertEqual(watched(["web/package.json", "web/src/app/page.tsx", "README.md", "docs/plan.md",
                                  "tests/test_config.py", ".github/workflows/ci.yml"]), set())


class Settings(unittest.TestCase):
    """app.py reads a broken settings.json as an empty one and falls back to a single default channel, so
    the site would come up with nearly everything missing and no error."""

    def test_settings(self):
        s = json.loads((ROOT / "settings.json").read_text(encoding="utf-8"))
        self.assertTrue(s["channels"])
        for ch in s["channels"]:
            self.assertTrue(ch["handle"] and ch["slug"], ch)
            self.assertIn(ch["search"], ("keyword", "semantic"), ch["slug"])
        slugs = [ch["slug"] for ch in s["channels"]]
        self.assertEqual(len(slugs), len(set(slugs)), "two channels share a slug, so they'd share a data folder")

    def test_speakers(self):
        people = json.loads((ROOT / "speakers.json").read_text(encoding="utf-8"))["speakers"]
        self.assertTrue(people)
        for p in people:
            self.assertTrue(p["id"] and p["en"] and p["ar"], p)
        ids = [p["id"] for p in people]
        self.assertEqual(len(ids), len(set(ids)), "two speakers share an id")

    def test_hidden_videos(self):
        # an id with a typo, or under the wrong slug, would quietly hide nothing
        hidden = json.loads((ROOT / "deploy" / "hidden_videos.json").read_text(encoding="utf-8"))
        slugs = {ch["slug"] for ch in json.loads((ROOT / "settings.json").read_text(encoding="utf-8"))["channels"]}
        self.assertEqual(set(hidden) - slugs, set(), "no such channel")
        ids = [v for vids in hidden.values() for v in vids]
        self.assertEqual([v for v in ids if not re.fullmatch(r"[\w-]{11}", v)], [])
        self.assertEqual(len(ids), len(set(ids)), "a video is listed twice")


if __name__ == "__main__":
    unittest.main()
