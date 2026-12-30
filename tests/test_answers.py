"""How Topical and Verbatim answers are built and checked, with a stand-in for Claude."""
import json
import sys
import re
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import app  # noqa: E402


def moment(vid, i, who, text):
    return {"chunk_id": f"{vid}_{i:04d}", "n": i, "video_id": vid, "_slug": "ch", "channel": who, "title": "Lesson",
            "date": "2024-01-01", "timestamp": f"{i}:00", "text": text}


LINES = [moment("aaaaaaaaaaa", i, "Sheikh One", t) for i, t in enumerate([
    "a caller asks about tight trousers in prayer", "scholars differ on this and some say it is void",
    "but the stronger view is that the prayer is valid", "the next caller asks about zakat on gold"])]
OTHER = moment("bbbbbbbbbbb", 0, "Sheikh Two", "صلاته صحيحة ان شاء الله ولا يعيد الصلاة")
CTX = {"scope": [], "kw_scope": [], "by_id": {c["chunk_id"]: c for c in LINES + [OTHER]}, "anth": None, "lang": "Answer in English.",
       "settings": {"tag_model": "reader", "answer_model": "writer"}}


class Opening(unittest.TestCase):
    def test_ratings(self):
        notes = "3 | (Sheikh One) valid [2]\n1 | (Sheikh Two) other [1, 3]\n- 2 | (Sheikh Two) near [3]\n(no rating) x [4]"
        self.assertEqual(app._ratings(notes, 4), {2: 3, 1: 1, 3: 2, 4: 1})

    def test_most_direct_first_and_scholars_in_turn(self):
        c = [{"channel": x} for x in "AAABB"]
        self.assertEqual(app._open_order(c, {1: 3, 2: 3, 3: 2, 4: 3, 5: 1}), [1, 4, 2, 3, 5])

    def test_minutes_around_are_read_once(self):
        opened = app._open_passages(CTX, [LINES[1], LINES[2], OTHER], {1: 3, 2: 3, 3: 3})
        self.assertEqual(list(opened), [1, 3])  # the second is already inside the first
        self.assertIn("(before) a caller asks about tight trousers", opened[1])
        self.assertIn("(after) but the stronger view", opened[1])

    def test_other_uploads_are_skipped(self):
        copy = {**moment("ccccccccccc", 0, "Sheikh Two", OTHER["text"] + " نعم")}
        ctx = {**CTX, "by_id": {**CTX["by_id"], copy["chunk_id"]: copy}}
        self.assertEqual(list(app._open_passages(ctx, [OTHER, copy], {1: 3, 2: 3})), [1])


class Checking(unittest.TestCase):
    def check(self, answer, style="topical", reply="WHOLE"):
        cands = [LINES[1], OTHER]
        opened = app._open_passages(CTX, cands, {1: 3, 2: 3})

        def stream(*_a, **_k):
            for i in range(0, len(answer), 7):  # numbers and quotes arrive in pieces
                yield "delta", answer[i:i + 7]
            yield "done", (answer, 0.01)
        with mock.patch.object(app, "call_claude_stream", stream), \
             mock.patch.object(app, "call_claude", reply if callable(reply) else lambda *_a, **_k: (reply, 0.001)):
            events = list(app._write_checked(None, CTX["settings"], "", 100, cands, opened, style))
        self.assertEqual("".join(x for k, x in events if k == "delta"), events[-1][1][0])
        return events[-1][1][0]

    def test_wrong_scholar(self):
        out = self.check("It is valid.\n\n## Sheikh One\n- Valid [1, 2]\n- From someone else [2]\n\n## Sheikh Two\n- Nothing of his [1]\n\n"
                         "## Also\n- **Sheikh Two:** valid [2]\n- **Sheikh One:** not his [2]\n")
        self.assertEqual(out, "It is valid.\n\n## Sheikh One\n- Valid [1]\n\n## Also\n- **Sheikh Two:** valid [2]\n")

    def test_passage_shared_by_two_scholars(self):
        both = {**LINES[1], "channel": "Sheikh One & Sheikh Two"}
        check = app._LineCheck([both, OTHER], {1: "x\n" + both["text"], 2: "x\n" + OTHER["text"]}, "topical")
        self.assertEqual(check.line("## Sheikh Two\n") + check.line("- Valid [1, 2]\n"), "## Sheikh Two\n- Valid [1, 2]\n")

    def test_verbatim_words_must_be_there(self):
        out = self.check("## Sheikh Two\n- “صلاته صحيحة إن شاء الله” [2]\n- “صلاته باطلة ويجب أن يعيد” [2]\n- a note\n\n"
                         "## Sheikh One\n- on trousers: “the stronger view is that the prayer is valid” [2]", "verbatim")
        self.assertEqual(out, "## Sheikh Two\n- “صلاته صحيحة إن شاء الله” [2]\n\n"
                              "## Sheikh One\n- on trousers: “the stronger view is that the prayer is valid” [1]")

    def test_quote_cut_short_is_made_whole(self):
        cut = "## Sheikh One\n- “the stronger view is that the prayer” [1]\n"
        whole = "## Sheikh One\n- “%s” [1]\n"
        for reply, quote in (
                ("AFTER: is valid", "the stronger view is that the prayer is valid"),
                ("BEFORE: scholars differ on this\nAFTER: is valid", "scholars differ on this and some say it is void but the stronger view is that the prayer is valid"),
                ("AFTER: is void by consensus of everyone", "the stronger view is that the prayer"),  # not his words
                ("WHOLE", "the stronger view is that the prayer")):
            self.assertEqual(self.check(cut, "verbatim", reply), whole % quote)

    def test_quote_stands_when_the_check_fails(self):
        def broken(*_a, **_k):
            raise RuntimeError("busy")
        cut = "## Sheikh One\n- “the stronger view is that the prayer” [1]\n"
        self.assertEqual(self.check(cut, "verbatim", broken), cut)

    def test_quotes_keep_their_order_and_dont_repeat(self):
        import time

        def slow_first(_c, _m, prompt, *_a, **_k):
            first = "“" not in prompt and "Quotation:\nsome say it is void" in prompt
            time.sleep(0.05 if first else 0)
            return ("AFTER: but the stronger view is that the prayer is valid" if first else "WHOLE"), 0.001
        out = self.check("## Sheikh One\n- “some say it is void” [1]\n- “the prayer is valid” [1]\n\n## Sheikh Two\n- “ولا يعيد الصلاة” [2]\n",
                         "verbatim", slow_first)
        self.assertEqual(out, "## Sheikh One\n- “some say it is void but the stronger view is that the prayer is valid” [1]\n\n"
                              "## Sheikh Two\n- “ولا يعيد الصلاة” [2]\n")

    def test_topical_loses_marks_on_words_he_did_not_say(self):
        self.assertEqual(self.check("## Sheikh Two\n- He says “الصلاة باطلة قطعا” [2]\n"), "## Sheikh Two\n- He says الصلاة باطلة قطعا [2]\n")

    def test_no_verdict_without_a_source(self):
        self.assertEqual(self.check("It is void.\n\n## Sheikh One\n- Void [2]\n"), app.NOTHING_LEFT[0])
        self.assertEqual(self.check("## Sheikh Two\n- “الصلاة باطلة قطعا بلا خلاف” [2]\n", "verbatim"), app.NOTHING_LEFT[0])

    def test_no_answer_is_left_alone(self):
        text = "I couldn't find an answer to this in the videos searched this time."
        self.assertEqual(self.check(text), text)
        self.assertEqual(self.check(text, "verbatim"), text)


class WholeAnswer(unittest.TestCase):
    def test_written_from_the_minutes_around(self):
        seen = {}

        def stream(_c, _m, prompt, *_a, **_k):
            seen["prompt"] = prompt
            yield "delta", "Valid.\n\n## Sheikh One\n- Valid [1]\n"
            yield "done", ("", 0.02)
        for style in ("topical", "verbatim"):
            with mock.patch.object(app, "call_claude_stream", stream), \
                 mock.patch.object(app, "call_claude", lambda *_a, **_k: ("3 | (Sheikh One) valid [1]", 0.01)):
                res = app.synthesize(CTX, "q", [LINES[1], OTHER], style)
            self.assertIn("the stronger view is that the prayer is valid", seen["prompt"])
            self.assertNotIn("{", seen["prompt"])
            self.assertAlmostEqual(res["usd"], 0.03)
        self.assertEqual(res["cited"], [])  # Verbatim: a line under a name with no quote in it


class ByScholar(unittest.TestCase):
    OWN = "No one rules on it here.\n\nOn that basis it could be allowed. These are my applications of their rules.\n\n## Sheikh One\nHe says harm is forbidden.\n\n> words [1]\n"

    def stream(self, answer, q="is a chip allowed"):
        """The answer as the page gets it, from a writer that sends it a few letters at a time."""
        whole = f"working\n{app.AGENT_MARK}\n{answer}"
        msg = mock.Mock(stop_reason="end_turn", content=[], usage=mock.Mock(output_tokens=1))

        def turn(*_a):
            for i in range(0, len(whole), 7):
                yield "delta", whole[i:i + 7]
            yield "done", msg

        def head(desk, _found):
            desk.shown = [LINES[0]]
            return "head"
        desk = mock.Mock(people={"1": "Sheikh One"}, shown=[LINES[0]], number={}, prefer=[])
        with mock.patch.object(app, "_ArchiveDesk", lambda *_a: desk), mock.patch.object(app, "_agent_turn", turn), \
             mock.patch.object(app, "_head_find", lambda *_a, **_k: ({"named": True}, 0.0)), mock.patch.object(app, "_head_clips", lambda *_a: []), \
             mock.patch.object(app, "_head_text", head), mock.patch.object(app, "claude_cost", lambda *_a: 0.0), \
             mock.patch.object(app, "source_json", lambda *_a: {}), mock.patch.object(app, "relevant_refs", lambda *_a: []), mock.patch.object(app, "_favourites_note", lambda *_a: ""):
            return "".join(p for k, p in app._agent_answer_stream({**CTX, "lang": "in the question's language"}, q, mode="standard") if k == "delta")

    def test_a_verdict_of_its_own_is_not_shown(self):
        out = self.stream(self.OWN)
        self.assertTrue(out.startswith("I couldn't find an answer to this exact question this time."), out)
        self.assertNotIn("could be allowed", out)
        self.assertTrue(out.endswith(self.OWN[self.OWN.index("## "):].strip()) or out.endswith(self.OWN[self.OWN.index("## "):]))
        self.assertIn("لم أجد", self.stream("هذا تطبيق مني لقواعدهم.\n\n## الشيخ\nقال\n\n> نص [1]\n", "هل تجوز الشريحة"))

    def test_a_scholars_verdict_is_untouched(self):
        for text in ("It is allowed, says Sheikh One, who applied the rule on harm [1].\n\n## Sheikh One\nAllowed.\n\n> words [1]\n",
                     "I couldn't bring up an answer this time. Asking in other words may help."):
            self.assertEqual(self.stream(text).strip(), text.strip())

    def checked(self, text, reply, pieces=None):
        """`text` after a second reader who answers `reply`, and what he was asked."""
        asked = []

        def ask(_ctx, prompt, *_a):
            asked.append(prompt)
            if isinstance(reply, Exception):
                raise reply
            return (reply if "Sheikh One says valid" in prompt or not pieces else self.said()), 0.01
        desk = mock.Mock(shown=[LINES[2], OTHER])
        with mock.patch.object(app, "_panel_ask", ask):
            c = app._SourceCheck(CTX, "q", desk)
            out = "".join(c.feed(text[:i]) for i in range(0, len(text), 9)) if pieces else ""
            return out + c.feed(text, last=True), asked, c

    @staticmethod
    def said(*lines):
        """The second reader's reply: (line, do, text) each."""
        return json.dumps({"lines": [{"line": n, "why": "Line 1 is faithful, so it stays.", "do": do, "text": text} for n, do, text in lines]})

    PART = "Sheikh One says valid, as do most scholars [1]. Dr. Two agrees [2].\n\n"

    def test_a_sentence_is_put_right_against_the_minutes_around(self):
        out, asked, c = self.checked(self.PART, self.said((1, "change", "Sheikh One says valid, the stronger view to him [1, 7].")))
        self.assertEqual(out, "Sheikh One says valid, the stronger view to him [1]. Dr. Two agrees [2].\n\n")
        self.assertIn("scholars differ on this", asked[0])  # the minute before
        self.assertIn("[1] but the stronger view", asked[0])
        self.assertIn("2: Dr. Two agrees [2].", asked[0])
        self.assertEqual((c.changed, round(c.usd, 2)), (1, 0.01))

    def test_quotes_are_never_touched(self):
        part = "## Sheikh One\nHe forbids it.\n\n> the stronger view [1]\n\n- A reason “stronger view” [1]\n"
        out, asked, _ = self.checked(part, self.said((1, "cut", ""), (2, "change", "other words"), (3, "change", "He prefers it “stronger view” and “made up” [1]")))
        self.assertEqual(out, "## Sheikh One\n\n> the stronger view [1]\n\n- He prefers it “stronger view” and made up [1]\n")
        self.assertIn("(this part is about Sheikh One)", asked[0])

    def test_right_or_failed_checks_change_nothing(self):
        for reply in (self.said(), self.said((1, "leave", "Valid [1].")), "", "RIGHT", self.said((9, "change", "x")), self.said((1, "change", "")),
                      self.said((1, "change", "long " * 200)), RuntimeError("busy")):
            self.assertEqual(self.checked(self.PART, reply)[0], self.PART)

    def test_a_callers_words_are_not_his_ruling(self):
        part = "## Sheikh One\nHe forbids it.\n\n> the stronger view [1]\n> a translation\n\n- A reason “stronger view” [1]\n"
        self.assertEqual(self.checked(part, self.said((2, "cut", "")))[0], "")
        two = part + "\n> scholars differ on this\n"
        self.assertEqual(self.checked(two, self.said((2, "cut", "")))[0],
                         "## Sheikh One\nHe forbids it.\n\n- A reason “stronger view” [1]\n\n> scholars differ on this\n")

    def test_words_said_by_a_caller_are_cut_whatever_the_reader_decides(self):
        part = "## Sheikh One\nHe forbids it.\n\n> the stronger view [1]\n"
        for who, out in (("caller", ""), ("host", ""), ("scholar", part)):
            reply = json.dumps({"lines": [{"line": 2, "words": "", "speaker": who, "limit": "", "do": "leave", "text": ""}]})
            self.assertEqual(self.checked(part, reply)[0], out)

    def test_an_opening_without_numbers_is_checked_against_the_sections(self):
        text = "Sheikh One says valid.\n\n## Sheikh One\nValid.\n\n> the stronger view [1]\n\n## Sheikh Two\nValid.\n\n> صلاته صحيحة [2]"
        out, asked, c = self.checked(text, self.said((1, "change", "Sheikh One leans to valid.")), pieces=True)
        self.assertEqual(out, text.replace("One says valid", "One leans to valid"))
        opening = next(x for x in asked if "Sheikh One says valid" in x)
        self.assertIn("[1] but the stronger view", opening)
        self.assertIn("[2]", opening)
        self.assertEqual(len(asked), 3)

    def test_a_quote_without_its_number_gets_it(self):
        part = "## Sheikh One\nValid.\n\n> but the stronger view\n> a translation\n\n> not said anywhere at all\n"
        self.assertEqual(self.checked(part, self.said())[0], part.replace("stronger view\n", "stronger view [1]\n"))

    def also(self, answer, fits=(3, 3, 2)):
        """What is handed to the searching writer, and what is added after his `answer`, for three scholars he wasn't given."""
        names = ["Read"] * app.HEAD_PICKS + ["Two", "Three", "Four"]
        pool = [{**OTHER, "chunk_id": f"v_{i}", "video_id": f"v{i}", "channel": name} for i, name in enumerate(names)]
        desk = mock.Mock(shown=pool)
        ctx = {**CTX, "by_video": {(c["_slug"], c["video_id"]): [c] for c in pool}}
        write = lambda _c, _q, job, *_a: ({"fit": fits[job], "name": names[job + app.HEAD_PICKS], "position": "Valid.", "quote": "words",
                                           "n": job + app.HEAD_PICKS + 1, "points": []}, 0.02)
        with mock.patch.object(app, "_panel_jobs", lambda _c, _d, _f, given, _o: list(range(len(given)))), mock.patch.object(app, "_panel_write", write):
            also = app._AlsoRule(ctx, "q", desk, {"pool": pool, "picks": {i: "words" for i in range(1, len(pool) + 1)}})
            for j in also.jobs:
                j.result()
            told = also.note()
            self.assertEqual(also.note(), "")  # said once
            return told, also.missing(answer, mock.Mock(part=lambda text: (text, 0.0)))

    TEXT = ('One | "Lesson" (uploaded 2020-01-01, said then or years before)\n[1] 0:01 a caller asks\n[2] 1:00 no sin on him\n[3] 2:00 as the scholars said\n'
            '[4] 3:00 other talk\n[5] 4:00 more talk\n[6] 5:00 except the father\n(End of the transcript.)\n\nSingle passages from his other talks:\n\n'
            '[7] One | "Another" at 9:00 | video_id: x\nit is not allowed\n')

    def job(self, name="One"):
        return (name, [self.TEXT], {1: "a caller asks", 2: "no sin on him", 3: "as the scholars said", 6: "except the father", 7: "it is not allowed"}, '[2] ("no sin on him")', True)

    def test_the_answer_model_sees_the_marked_lines_and_their_neighbours(self):
        few = app._panel_few(self.TEXT, [2, 6, 7, 99])
        self.assertEqual(re.findall(r"^\[(\d)\]", few, re.M), ["1", "2", "3", "5", "6", "7"])
        self.assertIn("(...)\n[5]", few)
        self.assertIn("it is not allowed", few)
        self.assertEqual(few.count('"Lesson"'), 1)
        self.assertEqual(re.findall(r"^\[(\d)\]", app._panel_few(self.TEXT, [7, 2], 2), re.M), ["2", "7"])  # the first marked are kept when there is room for a few only

    def test_a_draft_is_changed_only_where_the_reply_says(self):
        draft = "WHO [2]: no sin | his\nFIT: 3\nPOSITION: Allowed.\nQUOTE [2]: no sin on him\nMEANING: old\nPOINT [3]: a | as the scholars\nPOINT [6]: b | except the father"
        self.assertEqual(app._panel_settled(draft, "\nFIT: 1\nKEEP\n"), draft.replace("WHO [2]: no sin | his\nFIT: 3\n", "WHO [2]: no sin | his\n").replace("POINT [3]", "FIT: 1\nPOINT [3]"))
        self.assertEqual(app._panel_settled(draft, "FIT: 0"), "FIT: 0")
        self.assertEqual(app._panel_settled(draft, ""), "")
        self.assertEqual(app._panel_settled(draft, "KEEP"), "")  # not rated
        new = app._panel_settled(draft, "FIT: 3\n- POSITION: Allowed, except the father.\nQUOTE [7]: it is not allowed\nCUT POINT [3]")
        self.assertNotIn("old", new)  # the translation of the quote that went
        self.assertNotIn("POINT [3]", new)
        part = app._panel_part(new, self.job())
        self.assertEqual((part["fit"], part["position"], part["n"], part["points"]), (3, "Allowed, except the father.", 7, [("b", "except the father", 6)]))

    def parts(self, drafts, settled, names, sure=0):
        """Each scholar's part, with the quick model's replies by scholar as (draft, marks) and the answer model's one reply."""
        ctx, wrote, asked = {"settings": {"tag_model": "m"}, "anth": mock.Mock()}, [], []

        def quick(_c, _m, prompt, _n):
            name = next(n for n in names if f"what one speaker, {n}," in prompt or f"most likely {n}." in prompt)
            reply = drafts[name]["what one speaker, " in prompt]
            if isinstance(reply, Exception):
                raise reply
            return reply, 0.001

        def ask(_c, prompt, *_a, **_k):
            asked.append(prompt)
            return settled, 0.02

        def write(_c, _q, job, *_a):
            wrote.append(job[0])
            return {"fit": 3, "alone": True, "points": []}, 0.05
        with mock.patch.object(app, "call_claude", quick), mock.patch.object(app, "_panel_ask", ask), mock.patch.object(app, "_panel_write", write):
            parts, usd = app._panel_parts(ctx, "q", [self.job(n) for n in names], sure, "", {}, [])
        return parts, usd, wrote, asked

    DRAFT = "FIT: 3\nPOSITION: Allowed.\nQUOTE [2]: no sin on him\nMEANING: -"

    def test_who_has_no_ruling_is_left_out_before_the_answer_model(self):
        parts, usd, wrote, asked = self.parts({"Aa": (self.DRAFT, "[2] D no sin"), "Bb": ("FIT: 0", "NONE")}, "SPEAKER 1\nFIT: 3\nKEEP", ["Aa", "Bb"])
        self.assertEqual(([p["fit"] for p in parts], wrote, len(asked)), ([3, 0], [], 1))
        self.assertNotIn("Bb", asked[0])
        self.assertNotIn("FIT: 3", asked[0])  # the quick model's rating isn't shown: the answer model took it over
        self.assertAlmostEqual(usd, 0.026)

    def test_one_reading_that_saw_something_is_enough_to_be_read(self):
        parts, _, wrote, asked = self.parts({"Aa": ("FIT: 0", "[7] D it is not")}, "SPEAKER 1\nFIT: 3\nPOSITION: Not allowed.\nQUOTE [7]: it is not allowed\nMEANING: -", ["Aa"])
        self.assertEqual((parts[0]["fit"], parts[0]["n"], wrote), (3, 7, []))
        self.assertIn("it is not allowed", asked[0])

    def test_a_scholar_whose_draft_or_settling_fails_gets_a_writer(self):
        good = (self.DRAFT, "[2] D no sin")
        parts, _, wrote, _ = self.parts({"Aa": good, "Bb": (RuntimeError("busy"), "[2] D no sin"), "Cc": good}, "SPEAKER 1\nFIT: 3\nKEEP\n", ["Aa", "Bb", "Cc"])
        self.assertEqual((sorted(wrote), [bool(p.get("alone")) for p in parts]), (["Bb", "Cc"], [False, True, True]))
        self.assertEqual(self.parts({"Aa": good}, "", ["Aa"])[2], ["Aa"])
        self.assertEqual(self.parts({"Aa": ("FIT: 0", "NONE")}, "", ["Aa"], sure=1)[2], ["Aa"])  # a starred one is never left to the quick model

    def test_the_parts_become_an_answer(self):
        names = ["Near", "Starred", "Lost", "None", "Direct"]
        pool = [{**OTHER, "chunk_id": f"v_{i}", "video_id": f"v{i}", "channel": name} for i, name in enumerate(names)]
        ctx = {**CTX, "settings": {**CTX["settings"], "tag_model": "m"}, "by_video": {(c["_slug"], c["video_id"]): [c] for c in pool}}
        who = [app._head_who(ctx, c) for c in pool]
        found = {"pool": pool, "picks": {i: "words" for i in range(1, 6)}, "close": {1, 3, 5}, "theirs": {k: [i] for i, k in enumerate(who, 1)}, "first": [who[1]]}
        fits, order = {"Near": 2, "Starred": 3, "None": 0, "Direct": 3}, []

        def parts(_c, _q, jobs, sure, *_a):
            order.extend([sure, *(j[0] for j in jobs)])
            return [None if j[0] == "Lost" else {"fit": fits[j[0]], "name": j[0], "position": f"{j[0]} allows it.", "whole": "x", "quote": "words", "n": names.index(j[0]) + 1, "points": []} for j in jobs], 0.1
        with mock.patch.object(app, "_panel_jobs", lambda _c, _d, _f, given, _o: [(names[ns[0] - 1], [], {}, f"[{ns[0]}]", True) for ns in given]), \
                mock.patch.object(app, "_panel_parts", parts), mock.patch.object(app, "_panel_ask", lambda *_a, **_k: ("VERDICT: It is allowed [2][5].\nKIND: practical\nMAIN: 2, 3", 0.01)), \
                mock.patch.object(app._SourceCheck, "part", lambda _s, text, also=(): (text, 0.0)):
            timing = []
            text, usd = app._panel_answer(ctx, "q", mock.Mock(shown=pool, number={}), found, timing)
        self.assertEqual(order[:2], [1, "Starred"])  # the starred first, so that he always reaches the answer model
        self.assertTrue(text.startswith("It is allowed [2] [5]."), text)
        self.assertEqual(set(re.findall(r"^## (\w+)", text, re.M)), {"Near", "Starred", "Direct"})
        self.assertLess(text.index("## Starred"), text.index("## Direct"))
        self.assertAlmostEqual(usd, 0.11)
        self.assertEqual(found["off"], {4})
        self.assertIn("1 lost", timing[0][0])

    def test_every_place_his_reader_picked_reaches_the_writer(self):
        pool = [{**OTHER, "chunk_id": f"v_{i}", "video_id": f"v{i}"} for i in range(9)]
        desk = mock.Mock(number={c["chunk_id"]: i for i, c in enumerate(pool, 1)}, show=lambda _k, what: str([c["chunk_id"] for c in (what[0] if isinstance(what, tuple) else what)]))
        desk.run = lambda _n, a: (None, ([next(c for c in pool if c["video_id"] == a["video_id"])], False))
        job = app._panel_jobs({"by_video": {}}, desk, {"pool": pool, "picks": {}}, [[1, 2, 3, 4, 5]], [pool[5:]])[0]
        self.assertEqual(set(job[2]), {1, 2, 3, 4, 5, 6, 7, 8})

    def test_scholars_the_writer_was_not_given_are_added(self):
        n = app.HEAD_PICKS
        told, added = self.also(f"Valid [1].\n\n## Two\nValid.\n\n> words [{n + 1}]")
        self.assertTrue(all(f"{x}: Valid." in told for x in ("Two", "Three", "Four")), told)
        self.assertNotIn("Read:", told)
        self.assertEqual(added, f"\n\n---\n\n## Three\nValid.\n\n> words [{n + 2}]")  # Four rules on a near case only
        self.assertFalse(self.also("Valid [1].\n\n---\n\n## Read\nValid.\n")[1].count("---"))
        self.assertEqual(self.also("Valid [1].", fits=(0, 0, 0)), ("", ""))

    def test_the_checkers_own_notes_are_never_shown(self):
        for note in ("Line 1 matches the passage.", "The line is faithful, so it stays [1].", "This line says he only advises it. He forbids it [1].",
                     "The passages bear it out."):
            self.assertEqual(self.checked(self.PART, self.said((1, "change", note)))[0], self.PART)
        arabic = "قال الشيخ: صحيحة [1].\n\n"
        self.assertEqual(self.checked(arabic, self.said((1, "change", "السطر صحيح كما هو [1].")))[0], arabic)

    def test_parts_are_sent_in_order_while_it_is_written(self):
        text = self.PART + "## Sheikh One\nValid.\n\n> the stronger view [1]\n\n---\n\n## Sheikh Two\nValid.\n\n> صلاته صحيحة [2]"
        out, asked, _ = self.checked(text, self.said((2, "cut", "")), pieces=True)
        self.assertEqual(out, text.replace(" Dr. Two agrees [2].", ""))
        self.assertEqual(len(asked), 3)

    def test_no_leave_given_on_another_case_is_only_silence(self):
        text = "Asked about an old vow, he says it must be fulfilled, and he gave no permission to stop."
        self.assertEqual(app._panel_position({"position": text, "fit": 2}), "Asked about an old vow, he says it must be fulfilled.")
        self.assertEqual(app._panel_position({"position": text, "fit": 3}), text)


if __name__ == "__main__":
    unittest.main()
