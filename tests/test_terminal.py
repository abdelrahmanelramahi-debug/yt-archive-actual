"""The terminal's Update and Publish, with YouTube and GitHub replaced by local stand-ins:
python -m unittest tests.test_terminal"""
import json
import os
import subprocess
import tempfile
import unittest
import urllib.error
from datetime import datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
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


class Meaning(Quiet):
    """Search by meaning, with a Google that remembers every text it was asked (and paid) for."""

    def setUp(self):
        super().setUp()
        self.paid, self.jobs, self.answers, self.stop_after = [], {}, [], None
        self.settings = {**app.DEFAULT_SETTINGS, "channels": [{**app.new_channel("@a", "ar"), "slug": "a", "name": "A"},
                                      {**app.new_channel("@b", "ar"), "slug": "b", "name": "B"},
                                      {**app.new_channel("@en"), "slug": "en", "name": "EN"}]}
        self.add("a", 30)
        self.add("b", 20)
        self.prompts = []

        def answer(prompt=""):
            self.prompts.append(prompt)
            return self.answers.pop(0)
        for where, name, new in ((app, "need_key", lambda n: "k"), (app, "MEANING_BIG", 40), (app, "MEANING_BULK_SIZE", 10),
                                 (app, "MEANING_BULK", self.dir / "bulk"), (app, "MEANING_LOG", self.dir / "log"),
                                 (app, "SPEND_PATH", self.dir / "spend.json"), (app, "_gemini_embed", self.embed),
                                 (app, "_google_job", self.job), (app.time, "sleep", lambda s: None),
                                 ("builtins", "input", answer)):
            p = mock.patch(f"{where}.{name}", new) if where == "builtins" else mock.patch.object(where, name, new)
            p.start()
            self.addCleanup(p.stop)

    def add(self, slug, n, start=0):
        con = app.kw_db({"slug": slug})
        con.executemany("INSERT INTO info(chunk_id, video_id, title, text) VALUES(?,?,?,?)",
                        [(f"{slug}v_{i}", f"{slug}v", "t", f"{slug}{i}") for i in range(start, start + n)])
        con.commit()
        con.close()

    def embed(self, texts, usage=None):
        self.paid += texts
        usage.append(210 * len(texts))
        return [[1.0] * app.AR_DIM for _ in texts]

    def job(self, path, body=None):
        if body:
            if self.stop_after is not None and len(self.jobs) >= self.stop_after:
                raise KeyboardInterrupt
            texts = [x["request"]["content"]["parts"][0]["text"] for x in body["batch"]["inputConfig"]["requests"]["requests"]]
            self.paid += texts
            self.jobs[f"batches/{len(self.jobs)}"] = texts
            return {"name": f"batches/{len(self.jobs) - 1}"}
        if self.jobs[path] is None:
            raise app.urllib.error.HTTPError(path, 404, "gone", {}, None)
        return {"response": {"inlinedResponses": [{"response": {"embedding": {"values": [1.0] * app.AR_DIM}}} for _ in self.jobs[path]]}}

    def left(self):
        return {k: len(v) for k, (_, v) in app.meaning_state(self.settings).items()}

    def test_every_arabic_channel_counts(self):
        self.assertEqual(self.left(), {"a": 30, "b": 20})

    def test_a_few_go_along_without_a_question(self):
        how, usd, cap = app.meaning_ask(39)
        self.assertEqual((how, self.prompts), ("now", []))
        app.meaning_step(self.settings, cap)
        self.assertGreaterEqual(cap, usd)

    def test_many_are_asked_about(self):
        self.answers = ["1", ""]
        how, usd, cap = app.meaning_ask(100_000)
        self.assertEqual((how, round(usd, 2), cap), ("bulk", 2.1, 2.21))
        self.answers = ["2", "1"]
        self.assertEqual(app.meaning_ask(100_000), ("now", 1.0, 1.0))
        self.answers = ["3"]
        self.assertEqual(app.meaning_ask(100_000), ("later", 0.0, None))
        self.answers = ["1", "0"]
        self.assertEqual(app.meaning_ask(100_000)[0], "later")

    def test_full_price_stops_at_the_limit_and_carries_on(self):
        app.meaning_step(self.settings, app.meaning_usd(12.5))
        self.assertEqual(self.left(), {"a": 18, "b": 20})
        app.meaning_step(self.settings, 1.0)
        self.assertEqual((sum(self.left().values()), len(self.paid), len(set(self.paid))), (0, 50, 50))

    def test_half_price_stopped_halfway(self):
        self.stop_after = 2
        with self.assertRaises(KeyboardInterrupt):
            app.meaning_bulk_step(self.settings, 1.0)
        self.assertEqual(self.left(), {"a": 10, "b": 20}, "what is at Google isn't offered again")
        app.meaning_step(self.settings, 1.0)  # an Update in between, at the full price
        self.stop_after = None
        app.meaning_bulk_step(self.settings, None)  # collects the two jobs, sends nothing
        self.assertEqual((sum(self.left().values()), len(self.paid), len(set(self.paid))), (0, 50, 50))
        for slug, n in (("a", 30), ("b", 20)):
            s = app.cpaths({"slug": slug})["search"]
            self.assertEqual(len(app.read_list(s / "meaning_ids.json")), n)
            import numpy as np
            self.assertEqual(np.load(s / "meaning.npy").shape, (n, app.AR_DIM))

    def test_half_price_stops_at_the_limit(self):
        app.meaning_bulk_step(self.settings, app.meaning_usd(25) / 2)
        self.assertEqual((len(self.paid), sum(self.left().values())), (20, 30))
        self.assertAlmostEqual(app.spent_since("2000", "google"), app.meaning_usd(20) / 2, places=6)

    def test_a_result_google_no_longer_has(self):
        self.stop_after = 1
        with self.assertRaises(KeyboardInterrupt):
            app.meaning_bulk_step(self.settings, 1.0)
        self.jobs["batches/0"] = None
        jobs = app.read_obj(app.MEANING_BULK / "jobs.json")
        jobs["batches/0"]["done"] = False  # stopped before it was fetched
        app.write_json(app.MEANING_BULK / "jobs.json", jobs)
        app.meaning_bulk_step(self.settings, None)
        self.assertEqual((len(self.paid), sum(self.left().values())), (10, 50), "offered again, not sent unasked")

    def run_update(self, unattended=False):
        """A whole Update in which only the search by meaning has something to do."""
        anthropic = mock.patch.object(app, "anthropic_client", lambda *a: None)
        quiet = [mock.patch.object(app, n, lambda *a, **k: None) for n in ("apify_client", "list_channels", "match_quotes", "run_summary", "gone_step")]
        ready = [mock.patch.object(app, "balance_line", lambda: ("", "", None)), mock.patch.object(app, "recover_batches", lambda *a: 0),
                 mock.patch.object(app, "build_all", lambda *a: []), mock.patch.object(app, "kw_index_channel", lambda *a: 0),
                 mock.patch.object(app, "index_channel", lambda *a: 0), mock.patch.object(app, "save_settings", lambda s: None),
                 mock.patch.dict("sys.modules", {"webapp": mock.Mock()})]
        for p in (anthropic, *quiet, *ready):
            p.start()
            self.addCleanup(p.stop)
        app.update(self.settings, unattended=unattended)

    def test_a_whole_update_at_half_price(self):
        self.answers = ["1", "1", "y"]
        self.run_update()
        self.assertEqual((sum(self.left().values()), len(self.paid), len(self.jobs)), (0, 50, 5))

    def test_a_refused_update_spends_nothing(self):
        for self.answers in (["1", "1", "n"], ["2", "1", "n"], ["3"]):
            self.run_update()
        self.assertEqual(self.paid, [])

    def test_overnight_keeps_to_its_google_limit(self):
        with mock.patch.object(app, "BUDGET", {"apify": 0, "claude": 0, "google": 0.0, "start": app.datetime.now().isoformat()}):
            self.run_update(True)
            self.assertEqual(self.paid, [])
            app.BUDGET["google"] = 1.0
            self.run_update(True)
        self.assertEqual((sum(self.left().values()), len(self.jobs)), (0, 5))


class PaidTags(Quiet):
    """A batch of tags is paid for before it is read back, so a dropped connection mustn't lose it."""
    def collect(self, *answers, days=0):
        """One batch of one video, whose results answer in turn: an error, or None for the tag itself."""
        ch = app.new_channel("@x", "ar")
        answers = iter(answers)

        def results(_id):
            e = next(answers)
            if e:
                raise e
            block = SimpleNamespace(type="tool_use", input={"topic": "prayer"})
            message = SimpleNamespace(content=[block], usage=None, stop_reason="end_turn")
            return [SimpleNamespace(custom_id="r0", result=SimpleNamespace(type="succeeded", message=message))]
        batches = SimpleNamespace(results=results, retrieve=lambda _id: SimpleNamespace(processing_status="ended"))
        for name, new in (("PENDING_TAG_BATCHES", self.dir / "pending.json"), ("claude_cost", lambda *a: 0.02),
                          ("_load_one_video", lambda *a: {"videoId": "v"}), ("add_spend", lambda *a: None),
                          ("_merge_parts", lambda anth, model, v, parts, n: (parts[0], 0.0)), ("make_chunks", lambda v: [1])):
            p = mock.patch.object(app, name, new)
            p.start()
            self.addCleanup(p.stop)
        app.write_json(app.cpaths(ch)["raw"] / "v.json", {})
        rec = {"batch_id": "b", "when": (datetime.now() - timedelta(days=days)).isoformat(), "videos": {"v": {"slug": ch["slug"], "nwin": 1, "nch": 1}}, "windows": {"r0": ["v", 0]}}
        app._save_pending_batch(rec)
        with mock.patch.object(app.time, "sleep", lambda s: None), mock.patch.object(app, "warn", self.said.append):
            done, _, _ = app.collect_tag_batches(SimpleNamespace(messages=SimpleNamespace(batches=batches)), "m", [ch], [rec])
        tag = app.cpaths(ch)["tags"] / "v.json"
        self.assertEqual(tag.exists(), bool(done))
        self.assertEqual(app.untagged_ids(ch), set() if done else {"v"})
        # what a later pass would send, a re-tag of everything included
        self.again = [app.ids_to_tag(ch), app.ids_to_tag(ch, {"mode": "all"} if not done else None)]
        return done, len(app.read_list(app.PENDING_TAG_BATCHES))

    def test_a_dropped_connection_is_tried_again(self):
        self.assertEqual(self.collect(OSError("cut"), OSError("cut"), None), (1, 0))

    def test_what_cannot_be_read_now_waits_for_the_next_update(self):
        self.assertEqual(self.collect(*[OSError("cut")] * 5), (0, 1))
        self.assertEqual(self.again, [set(), set()])  # paid for: not sent a second time

    def test_a_batch_that_stays_unreadable_is_let_go_in_the_end(self):
        self.assertEqual(self.collect(*[OSError("cut")] * 5, days=30), (0, 0))
        self.assertEqual(self.again, [{"v"}, {"v"}])

    def test_a_batch_claude_no_longer_has_is_let_go(self):
        gone = OSError("gone")
        gone.status_code = 404
        self.assertEqual(self.collect(gone), (0, 0))
        self.assertEqual(self.again, [{"v"}, {"v"}])


class IndexStops(Quiet):
    def test_after_the_step_it_is_on(self):
        ch = app.new_channel("@x", "en")
        ids, steps = [f"c{i}" for i in range(5)], []
        for name, new in (("INDEX_SLICE", 2), ("load_chunks", lambda c: [{"chunk_id": i} for i in ids]),
                          ("index_src", lambda *a: "src"), ("nested_clip_ids", set), ("get_embedder", lambda m: None),
                          ("embed_into", lambda m, n, chunks, vecs, tick: steps.append(len(chunks))),
                          ("save_index", lambda *a, **k: None)):
            p = mock.patch.object(app, name, new)
            p.start()
            self.addCleanup(p.stop)
        self.assertEqual(app.index_channel(ch, "m", quiet=True, stop=lambda: bool(steps)), 2)
        self.assertEqual(steps, [2])


class Gone(Quiet):
    """Videos taken off YouTube. `up` have a picture there, `page` is what YouTube's own page answers."""

    def setUp(self):
        super().setUp()
        self.ch = {**app.new_channel("@a", "ar"), "slug": "a", "name": "A"}
        self.up, self.page, self.asked, self.answer, self.offline = {"v1", "v2", "v3"}, {}, [], True, False
        app.save_listing(self.ch, {"fetched": {"video": True}}, [{"videoId": v, "type": "video"} for v in sorted(self.up)])
        for v in self.up:
            app.write_json(app.cpaths(self.ch)["raw"] / f"{v}.json", {"videoId": v, "title": f"title {v}", "date": "2026-01-01",
                           "segments": [{"start": 0, "dur": 5, "text": f"words {v}"}]})
            app.write_json(app.cpaths(self.ch)["tags"] / f"{v}.json", {})

        def web(host, method, path):
            if self.offline:
                return 0
            if host == "i.ytimg.com":
                return 200 if path.split("/")[2] in self.up else 404
            return self.page.get(path.rsplit("=", 1)[1], 200)

        def yes(q):
            self.asked.append(q)
            return self.answer
        for where, name, new in ((app, "GONE_PATH", self.dir / "output" / "gone.json"), (app, "yes", yes),
                                 (app, "_web_code", web)):
            p = mock.patch.object(where, name, new)
            p.start()
            self.addCleanup(p.stop)

    def check(self, days_later=0):
        """The step as it runs `days_later` days after the last one."""
        rec = app.read_obj(app.GONE_PATH)
        if days_later:
            app.write_json(app.GONE_PATH, {**rec, "checked": ago(days_later)})
        app.gone_step([self.ch])
        return app.raw_ids(self.ch)

    def test_set_aside_and_back(self):
        self.up, self.page = {"v1", "v3"}, {"v2": 404}
        self.assertEqual(self.check(), {"v1", "v3"})
        base = app.cpaths(self.ch)["base"]
        self.assertEqual(app.read_obj(base / "gone" / "raw" / "v2.json")["segments"][0]["text"], "words v2", "the original is kept")
        self.assertTrue((base / "gone" / "tags" / "v2.json").exists())
        self.assertEqual(app.pending_transcripts(self.ch), [], "it isn't downloaded again")
        self.assertRegex((app.OUTPUT / "gone_videos.txt").read_text(encoding="utf-8"), "deleted .*title v2")
        self.assertIn("1 deleted, 0 made private): A 1", "".join(self.said))
        self.assertEqual(self.check(400), {"v1", "v3"})
        self.assertTrue((base / "gone" / "raw" / "v2.json").exists(), "for good")
        self.assertEqual(len(self.asked), 1, "asked once")
        self.up, self.page = {"v1", "v2", "v3"}, {}
        self.assertEqual(self.check(8), {"v1", "v2", "v3"})
        self.assertTrue((app.cpaths(self.ch)["tags"] / "v2.json").exists())

    def test_doubt_is_not_a_deletion(self):
        self.up = {"v1"}
        self.page = {"v2": 429, "v3": 401}  # no picture, but YouTube doesn't say that they're gone
        self.check()
        self.offline, self.page = True, {"v2": 404, "v3": 404}
        self.assertEqual(self.check(8), {"v1", "v2", "v3"})
        self.assertEqual(self.asked, [])
        self.assertEqual(app.read_obj(app.GONE_PATH)["checked"], ago(8), "tried again at the next Update")

    def test_no_and_once_a_week(self):
        self.up, self.page, self.answer = {"v1", "v3"}, {"v2": 404}, False
        for days, asked in ((0, 1), (6, 1), (7, 2)):
            self.assertEqual(self.check(days), {"v1", "v2", "v3"})
            self.assertEqual(len(self.asked), asked)

    def test_it_leaves_the_search(self):
        def said():
            app.build_begin()
            app.build_channel(self.ch, {})
            app.kw_index_channel(self.ch)
            con = app.kw_db(self.ch)
            got = {r[0] for r in con.execute("SELECT video_id FROM info")}
            con.close()
            return got
        self.assertEqual(said(), {"v1", "v2", "v3"})
        db = app.cpaths(self.ch)["search"] / "keyword.db"
        self.assertIn(b"words v2", db.read_bytes())
        self.up, self.page = {"v1", "v3"}, {"v2": 404}
        self.check()
        self.assertEqual(said(), {"v1", "v3"})
        self.assertNotIn(b"words v2", db.read_bytes(), "nor is it left inside the published file")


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

    def publish(self, during=None, real=False):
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
        gh = app._gh_api if real else lambda *a, **k: {"private": True, "id": 7}
        with mock.patch.dict(os.environ, {"GITHUB_TOKEN": "token-for-test"}), mock.patch.object(app, "_gh_api", gh), mock.patch.object(app, "_upload_release_asset", upload), \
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

    def test_publish_to_a_private_repository(self):
        asked = []

        def github(private):
            def api(method, url, token, **k):
                asked.append((method, url))
                if "/releases/tags/" in url:
                    raise urllib.error.HTTPError(url, 404, "Not Found", {}, None)
                return {"private": private, "id": 7}
            return api
        with mock.patch.object(app, "_gh_api", github(False)):
            self.assertEqual(self.publish(real=True), 0)  # open to anyone: nothing goes there
        self.assertIn("Nothing was uploaded", self.said[-1])
        with mock.patch.object(app, "_gh_api", github(True)):
            self.assertEqual(self.publish(real=True), 1)
        self.assertEqual(asked[-1], ("POST", f"https://api.github.com/repos/{app.GH_DATA_REPO}/releases"))
        self.assertFalse([u for _, u in asked if app.GH_REPO in u])


if __name__ == "__main__":
    unittest.main()
