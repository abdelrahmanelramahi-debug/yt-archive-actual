"""The same talk uploaded twice: told by its words at one distance in time, and shown once in a search.
python -m unittest tests.test_copies  (made-up data, no network, no keys)"""
import json
import random
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import app

LETTERS = "بتثجحخدرزسشصضطعغفقكلمنهي"


def talk(seed, minutes):
    """A made-up talk: 120 words a minute."""
    r = random.Random(seed)
    return [["".join(r.choices(LETTERS, k=5)) for _ in range(120)] for _ in range(minutes)]


def recaption(minutes, seed, wrong=0.1):
    """The same talk captioned apart: one word in ten comes out differently."""
    r = random.Random(seed)
    return [["".join(r.choices(LETTERS, k=5)) if r.random() < wrong else w for w in m] for m in minutes]


class Copies(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.out = Path(tmp.name)
        for name, value in (("OUTPUT", self.out), ("COPIES_PATH", self.out / "library" / "copies.json")):
            p = mock.patch.object(app, name, value)
            p.start()
            self.addCleanup(p.stop)
        self.ch = next(c for c in app.load_settings()["channels"] if c["search"] == "keyword")

    def write(self, **videos):
        data = app.cpaths(self.ch)["data"]
        data.mkdir(parents=True, exist_ok=True)
        with open(data / "chunks.jsonl", "w", encoding="utf-8") as f:
            for vid, minutes in videos.items():
                for i, words in enumerate(minutes):
                    f.write(json.dumps({"chunk_id": f"{vid}_{i:04d}", "video_id": vid, "title": "درس", "date": "2026-01-01",
                                        "timestamp": f"{i}:00", "url": f"https://youtu.be/{vid}?t={i * 60}",
                                        "text": " ".join(words)}, ensure_ascii=False) + "\n")

    def test_reupload_with_a_new_intro_is_found(self):
        t = talk(1, 20)
        self.write(first=t, again=talk(2, 3) + recaption(t, 3), other=talk(4, 20))
        found = app.find_copies([self.ch])
        self.assertEqual({(a, b) for a, b, *_ in found}, {("first", "again")})
        _, _, start, end, far = found[0]
        self.assertLessEqual(abs(far - 180), 3)
        self.assertGreaterEqual(end - start, 18 * 60)

    def test_edited_copy_gives_a_stretch_for_each_part(self):
        t = talk(1, 24)
        self.write(first=t, cut=t[:10] + t[14:])
        self.assertEqual(sorted(round(x[4] / 60) for x in app.find_copies([self.ch])), [-4, 0])

    def test_same_text_at_another_pace_is_no_copy(self):
        t = talk(1, 20)  # read out half as fast in the other video, so the distance in time keeps growing
        slow = [m[i:i + 60] for m in t for i in (0, 60)]
        self.write(first=t, slow=slow)
        self.assertEqual(app.find_copies([self.ch]), [])

    def test_only_a_changed_channel_is_read_again(self):
        self.write(first=talk(1, 10))
        app.find_copies([self.ch])
        prints = app.cpaths(self.ch)["base"] / "copyfp.npz"
        before = prints.stat().st_mtime_ns
        app.find_copies([self.ch])
        self.assertEqual(prints.stat().st_mtime_ns, before)
        self.write(first=talk(1, 10), again=recaption(talk(1, 10), 5))
        self.assertEqual(len(app.find_copies([self.ch])), 1)

    def test_taking_videos_out_never_switches_which_copy_is_shown(self):
        raw = app.cpaths(self.ch)["raw"]
        raw.mkdir(parents=True)

        def save(vid, minutes):
            app.write_json(raw / f"{vid}.json", {"title": vid, "date": "2026-01-01", "durationSeconds": 60 * len(minutes),
                                                 "segments": [{"start": i * 60, "text": " ".join(m)} for i, m in enumerate(minutes)]})

        for i in range(9):
            save(f"a{i}", talk(100 + i, 6))  # these come first in the list
        for i in range(8):  # the same talk twice, just as long: only its place in the list told them apart
            save(f"t{i}x", talk(i, 10))
            save(f"t{i}y", talk(i, 10))
        with mock.patch.object(app, "NESTS_PATH", self.out / "nests.json"):
            app.auto_nest({"channels": [self.ch]})
            hidden = app.nested_clip_ids()
            self.assertEqual(len(hidden), 8)
            for i in range(9):
                (raw / f"a{i}.json").unlink()
                app.auto_nest({"channels": [self.ch]})
                self.assertEqual(app.nested_clip_ids(), hidden, f"after taking out a{i}")
            # the copy shown is kept even where the other would win on a fresh start
            app.apply_nests([{"primary": {"vid": f"t{i}y"}, "members": [{"vid": f"t{i}x"}]} for i in range(8)])
            app.auto_nest({"channels": [self.ch]})
            self.assertEqual(app.nested_clip_ids(), {f"t{i}x" for i in range(8)})
            save("t0x", talk(0, 12))  # a fuller copy still takes over
            app.auto_nest({"channels": [self.ch]})
            self.assertIn("t0y", app.nested_clip_ids())

    def test_a_missing_or_broken_file_means_no_copies(self):
        self.assertEqual(app._load_copies({}, {}), {})
        app.COPIES_PATH.parent.mkdir()
        for text in ("not json", "[]", "{}", '{"version": 1}', '{"version": 1, "pairs": [["a"]]}', '{"version": 1, "pairs": 5}',
                     '{"version": 0, "pairs": [["a", "b", 0, 600, 0]]}'):
            app.COPIES_PATH.write_text(text, encoding="utf-8")
            self.assertEqual(app._load_copies({}, {}), {}, text)

    def test_a_failure_never_stops_an_update(self):
        with mock.patch.object(app, "find_copies", side_effect=MemoryError("full")):
            app.copies_step({"channels": [self.ch]})
        self.assertFalse(app.COPIES_PATH.exists())

    def test_different_people_reading_one_text_are_no_copies(self):
        app.COPIES_PATH.parent.mkdir()
        app.write_json(app.COPIES_PATH, {"version": app.COPIES_VERSION, "pairs": [["a", "b", 0, 600, 0], ["a", "c", 0, 600, 0]]})
        people = {"x": {"person": True}, "y": {"person": True}, "show": {"person": False}}
        got = app._load_copies(people, {("s", "a"): ["x"], ("s", "b"): ["y"], ("t", "c"): ["show"]})
        self.assertEqual(sorted(got), ["a", "c"])

    def test_a_search_leaves_out_only_what_was_given(self):
        at = lambda v, ts: {"video_id": v, "timestamp": ts}
        r = app._Repeats({"a": [(0, 600, 5, "b")], "b": [(5, 605, -5, "a")]})
        r.add(at("a", "2:00"))
        self.assertTrue(r.has(at("b", "2:00")))    # 55 of its 60 seconds were given
        self.assertFalse(r.has(at("b", "3:00")))   # another minute of the same talk
        self.assertFalse(r.has(at("a", "2:00")))   # its own video is the caller's to check
        self.assertFalse(r.has(at("c", "2:00")))
        half = app._Repeats({"a": [(0, 600, 30, "b")], "b": [(30, 630, -30, "a")]})
        half.add(at("a", "2:00"))
        self.assertFalse(half.has(at("b", "2:00")))  # half of it is new, and the ruling could be there
        half.add(at("a", "1:00"))
        self.assertTrue(half.has(at("b", "2:00")))   # now both halves were given

    def search(self, cand_max=20, starred=(), **how):
        ctx = {"settings": {"tag_model": ""}, "anth": None, "mat": None, "chunks": [], "lowered": [], "embedder": None,
               "model_name": "", "slug_to_cid": {}, "kw_scope": [self.ch], "kw_rows": {self.ch["slug"]: None}, "meaning": {}, "speakers": {},
               "by_video": {(self.ch["slug"], v): ["him"] for v in starred}, "copies": app._load_copies({}, {})}
        found, _ = app.retrieve(ctx, "سؤال", angles=False, given_terms=["السواك"], cand_max=cand_max,
                                prefer=["him"] if starred else (), **how)
        return {x for c in found for x in c.get("_merged") or [c["chunk_id"]]}

    def test_a_search_shows_the_talk_once(self):
        t = talk(1, 12)
        t[7][50] = "السواك"
        self.write(first=t, again=recaption(t, 3, wrong=0.05), other=[["السواك"] + m[1:] for m in talk(9, 1)])
        app.kw_index_channel(self.ch)
        both = {"first_0007", "again_0007", "other_0000"}
        for how in ({}, {"best_first": True}):
            app.COPIES_PATH.unlink(missing_ok=True)
            self.assertEqual(self.search(**how), both)
            app.copies_step({"channels": [self.ch]})
            got = self.search(**how)
            self.assertIn("other_0000", got)
            self.assertEqual(len(got), 2, got)

    def test_a_repeat_takes_none_of_a_starred_scholars_places(self):
        videos = {}
        for i in range(8):
            t = talk(100 + i, 8)
            t[4][50] = "السواك"
            videos[f"talk{i}"], videos[f"copy{i}"] = t, recaption(t, 200 + i, wrong=0.05)
            videos[f"copy{i}"][4][50] = "السواك"
        self.write(**videos)
        app.kw_index_channel(self.ch)
        app.copies_step({"channels": [self.ch]})
        got = self.search(cand_max=1, starred=videos)  # one ordinary place, and five for him
        self.assertEqual(len(got), 6, got)
        self.assertEqual(len({x[4] for x in got}), 6, got)  # six different talks


if __name__ == "__main__":
    unittest.main()
