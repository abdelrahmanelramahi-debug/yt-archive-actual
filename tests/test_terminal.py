"""The terminal's Update and Publish, with YouTube and GitHub replaced by local stand-ins:
python -m unittest tests.test_terminal"""
import json
import os
import subprocess
import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from unittest import mock

import app

GIT = {**os.environ, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@t"}


def ago(days):
    return (datetime.now() - timedelta(days=days)).strftime("%Y-%m-%d")


class Quiet(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.dir = Path(d.name)
        self.said = []
        for name, new in (("OUTPUT", self.dir / "output"), ("say", lambda m="": self.said.append(str(m))),
                          ("status", lambda *a: None), ("status_done", lambda: None)):
            p = mock.patch.object(app, name, new)
            p.start()
            self.addCleanup(p.stop)


class Captions(Quiet):
    def pending(self, age, failed):
        ch = app.new_channel("@x", "ar")
        app.save_listing(ch, {"fetched": {"video": True}}, [{"videoId": "v", "type": "video", "date": ago(age)}])
        app.write_json(app.cpaths(ch)["failed"], {"v": failed} if failed else {})
        return bool(app.pending_transcripts(ch))

    def test_no_captions_yet(self):
        no = {"reason": "NO_CAPTIONS: No native captions", "attempts": 3}
        self.assertTrue(self.pending(2, None))
        self.assertTrue(self.pending(2, {**no, "tried": ago(1)}))
        self.assertFalse(self.pending(2, {**no, "tried": ago(0)}), "once a day is enough")
        self.assertFalse(self.pending(40, {**no, "tried": ago(35)}))
        self.assertTrue(self.pending(80, no), "dropped by the old version: one more try")
        self.assertFalse(self.pending(200, no))
        self.assertFalse(self.pending(2, {"reason": "blocked", "attempts": 3}))

    def test_the_day_is_kept(self):
        ch, failed = app.new_channel("@x", "ar"), {}
        app.save_batch_items(ch, [{"video_id": "v", "error": "No native captions"}], {}, ["v"], failed)
        self.assertEqual(failed["v"]["tried"], ago(0))


class Listing(Quiet):
    """A channel whose newest 130 uploads are Shorts, then a new lesson, then what the list already has."""

    def setUp(self):
        super().setUp()
        self.ids = [f"short{i}" for i in range(130)] + ["lesson"] + [f"old{i}" for i in range(300)]
        self.pages = 0

    def api(self, path, params, key):
        if path == "channels":
            return {"items": [{"contentDetails": {"relatedPlaylists": {"uploads": "UU"}}}]}
        if path == "playlistItems":
            self.pages += 1
            a = int(params.get("pageToken") or 0)
            more = {"nextPageToken": str(a + 50)} if a + 50 < len(self.ids) else {}
            return {"items": [{"contentDetails": {"videoId": i}} for i in self.ids[a:a + 50]], **more}
        return {"items": [{"id": i, "snippet": {"title": i, "publishedAt": ago(1)},
                           "contentDetails": {"duration": "PT30S" if i.startswith("short") else "PT40M"}}
                          for i in params["id"].split(",")]}

    def listed(self, ch, known):
        app.save_listing(ch, {"fetched": {"video": True}}, [{"videoId": i, "type": "video"} for i in known])
        with mock.patch.object(app, "_yt_api", self.api), mock.patch.object(app, "need_key", lambda n: "k"):
            app.fetch_listing(None, ch, {"video": "recent"})
        meta, videos = app.load_listing(ch)
        return meta, {v["videoId"] for v in videos}

    def test_reads_back_to_a_known_video(self):
        _, got = self.listed(app.new_channel("@x"), self.ids[131:])
        self.assertIn("lesson", got)
        self.assertEqual(self.pages, 3, "and no further than that")

    def test_playlist_with_new_videos_last(self):
        self.ids = [f"old{i}" for i in range(200)] + ["new"]
        _, got = self.listed({**app.new_channel("@x"), "playlist": "PL"}, self.ids[:200])
        self.assertIn("new", got)

    def test_a_cut_listing_is_scanned_again(self):
        ch = app.new_channel("@x")
        app.save_listing(ch, {"fetched": {"video": True}}, [{"videoId": "old1", "type": "video"}])
        rec = {"videoId": "a", "type": "video", "title": "a"}
        with mock.patch.object(app, "need_key", lambda n: None), mock.patch.object(app, "ensure_ytdlp", lambda: True), \
                mock.patch.object(app, "free_list_tab", lambda *a: ([rec], "x", False)):
            app.fetch_listing(None, ch, {"video": "recent"})
        self.assertFalse(app.load_listing(ch)[0]["fetched"]["video"])

    def test_the_free_backup_reads_back_too(self):
        import yt_dlp
        entries = [{"id": i} for i in self.ids]

        class Fake:
            def __init__(self, opts): pass
            def __enter__(self): return self
            def __exit__(self, *a): pass
            def extract_info(self, *a, **k): return {"entries": iter(entries)}
        with mock.patch.object(yt_dlp, "YoutubeDL", Fake):
            got, _, _ = app.free_list_tab(app.new_channel("@x"), "videos", 60, "", frozenset(self.ids[131:]))
        self.assertEqual(got[-1]["videoId"], "old0")


class Latest(Quiet):
    """`here` is the laptop, `other` pushes to the same GitHub."""

    def setUp(self):
        super().setUp()
        p = mock.patch.dict(os.environ, GIT)
        p.start()
        self.addCleanup(p.stop)
        self.here, self.other = self.dir / "here", self.dir / "other"
        self.git(self.dir, "init", "-q", "--bare", "-b", "master", "hub")
        self.git(self.dir, "clone", "-q", "hub", "other")
        self.base = {"channels": [{"handle": f"@{i}", "slug": f"c{i}", "name": f"n{i}"} for i in range(4)],
                     "tag_mode": "auto", "live_data_gb": 1.0}
        self.push({"settings.json": json.dumps(self.base, indent=2), "app.py": "1", "deploy/data.version": "1"})
        self.git(self.dir, "clone", "-q", "hub", "here")
        for name, new in (("ROOT", self.here), ("SETTINGS_PATH", self.here / "settings.json")):
            p = mock.patch.object(app, name, new)
            p.start()
            self.addCleanup(p.stop)

    def git(self, where, *args):
        return subprocess.run(["git", *args], cwd=where, check=True, capture_output=True, text=True).stdout.strip()

    def push(self, files):
        for name, text in files.items():
            (self.other / name).parent.mkdir(exist_ok=True)
            (self.other / name).write_text(text)
        self.git(self.other, "add", ".")
        self.git(self.other, "commit", "-qm", "x")
        self.git(self.other, "push", "-q", "origin", "HEAD:master")

    def edited(self, **changes):
        return json.dumps({**json.loads(json.dumps(self.base)), **changes}, indent=2)

    def settings(self):
        return json.loads((self.here / "settings.json").read_text())

    def test_both_sides_changed_settings(self):
        added = self.edited(channels=[*self.base["channels"], {"handle": "@new", "slug": "new", "name": None}])
        (self.here / "settings.json").write_bytes(added.replace("\n", "\r\n").encode())
        renamed = json.loads(json.dumps(self.base))
        renamed["channels"][0]["name"] = "renamed"
        self.push({"settings.json": json.dumps(renamed, indent=2), "app.py": "2"})
        self.assertEqual(sorted(app.get_latest()), ["app.py", "settings.json"])
        s = self.settings()
        self.assertEqual((s["channels"][0]["name"], s["channels"][-1]["slug"]), ("renamed", "new"))
        self.assertEqual(app.get_latest(), [])

    def test_channels_removed_and_moved(self):
        a, b, c = ({"slug": x, "name": x} for x in "abc")
        merge = lambda *x: [ch["slug"] for ch in app._merge_settings(*({"channels": list(y)} for y in x))["channels"]]
        self.assertEqual(merge((a, b), (a,), (a, b, c)), ["a", "c"])
        self.assertEqual(merge((a, b), (b, a), (a, b, c)), ["b", "a", "c"])
        with self.assertRaises(RuntimeError):
            merge((a, b), (a,), (a, {**b, "name": "changed"}))

    def test_a_real_clash_changes_nothing(self):
        mine = self.edited(tag_mode="live").encode()
        (self.here / "settings.json").write_bytes(mine)
        self.push({"settings.json": self.edited(tag_mode="batch"), "app.py": "2"})
        with self.assertRaises(RuntimeError):
            app.get_latest()
        self.assertEqual((self.here / "settings.json").read_bytes(), mine)
        self.assertEqual((self.here / "app.py").read_text(), "1")

    def test_a_refused_publish_goes_on_top(self):
        (self.here / "deploy" / "data.version").write_text("mine")
        self.git(self.here, "commit", "-qam", "data: publish")
        self.push({"app.py": "2"})
        self.assertEqual(app.get_latest(), ["app.py"])
        self.assertEqual((self.here / "deploy" / "data.version").read_text(), "mine")
        self.git(self.here, "push", "--dry-run")

    def test_offline_still_opens(self):
        self.git(self.here, "remote", "set-url", "origin", str(self.dir / "gone"))
        app.get_latest_cli()
        self.assertIn("Couldn't get the latest", self.said[-1])

    def publish(self, during=None):
        """Publish with a stand-in upload; `during` runs while it uploads. Returns how many uploads began."""
        uploads = []

        def upload(*a):
            uploads.append(1)
            if during:
                during()
        settings = app.load_settings()
        s = app.cpaths(settings["channels"][0])
        s["search"].mkdir(parents=True, exist_ok=True)
        s["data"].mkdir(parents=True, exist_ok=True)
        (s["data"] / "chunks.jsonl").write_text("{}\n")
        with mock.patch.dict(os.environ, {"GITHUB_TOKEN": "token-for-test"}), mock.patch.object(app, "_upload_release_asset", upload), \
                mock.patch.object(app, "_storage_ok", lambda *a: True), mock.patch.object(app, "QUOTE_DB", self.dir / "none"), \
                mock.patch.object(app.time, "sleep", lambda s: None):
            app.publish_data(settings)
        return len(uploads)

    def hub(self, name):
        return self.git(self.dir / "hub", "show", f"master:{name}")

    def test_publish_when_something_goes_live_during_the_upload(self):
        self.push({"web/page": "1"})  # and it was behind when it began
        self.assertEqual(self.publish(lambda: self.push({"settings.json": self.edited(tag_mode="batch"), "app.py": "2"})), 1)
        self.assertEqual(self.hub("app.py"), "2")
        self.assertNotEqual(self.hub("deploy/data.version"), "1")
        s = json.loads(self.hub("settings.json"))
        self.assertEqual(s["tag_mode"], "batch")
        self.assertNotEqual(s["live_data_gb"], 1.0, "the published size goes along")

    def test_publish_with_new_code_waits_for_a_restart(self):
        self.push({"app.py": "2"})
        self.assertEqual(self.publish(), 0)
        self.assertEqual(self.publish(), 1)

    def test_publish_that_cannot_finish_uploads_nothing(self):
        self.git(self.here, "remote", "set-url", "--push", "origin", str(self.dir / "gone"))
        self.assertEqual(self.publish(), 0)
        self.assertIn("Nothing was uploaded", self.said[-1])


if __name__ == "__main__":
    unittest.main()
