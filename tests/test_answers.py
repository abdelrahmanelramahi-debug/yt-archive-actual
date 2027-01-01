"""How the terminal's and the website's answers are built and checked, with a stand-in for Claude."""
import io
import json
import sys
import threading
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


class _Job(int):
    """A writer's job that knows only its place in the pool; the timing note asks for a name."""
    def __getitem__(self, _):
        return str(int(self))


def setUpModule():
    app.PANEL_ONE = False  # the writer each, which steps in when the one writer fails; OneWriter turns it on


class Near(unittest.TestCase):
    """The shorter way: every scholar's closest places by meaning, marked pieces, one writer for several."""

    def setUp(self):
        import numpy as np
        said = {"One": ("aaaaaaaaaaa", ["a caller asks about it", "if he can he must pray standing " + "and so on " * 9, "the next caller asks about gold"]),
                "Two": ("bbbbbbbbbbb", ["he asks if it is valid", "his prayer is valid he need not repeat it", "but he must cover next time"]),
                "Three": ("ccccccccccc", ["nothing on it", "it is valid with dislike", "that is all"])}
        lines = [moment(v, i, "", t) for v, ts in said.values() for i, t in enumerate(ts)]
        people = {n.lower(): {"en": f"Sheikh {n}", "ar": f"الشيخ {n}", "person": True, "channels": []} for n in said}
        rows = [(1.0 if c["n"] == 1 else .1, c) for c in lines]
        self.ctx = {**CTX, "by_id": {c["chunk_id"]: c for c in lines}, "by_video": {("ch", v): [n.lower()] for n, (v, _) in said.items()},
                    "speakers": people, "speakers_meta": [{"id": i, **p, "main": None, "covers": {"ch": [3, 1]}} for i, p in people.items()], "catalog": [],
                    "meaning": {"ch": (np.array([[x, 0] for x, _ in rows], dtype=np.float32), [c["chunk_id"] for _, c in rows], np.array([c["video_id"] for _, c in rows]))}}
        self.desk = app._ArchiveDesk(self.ctx, "q", None, None, None)
        self.vec = mock.patch.object(app, "_ar_query_vecs", return_value=np.array([[1, 0]], dtype=np.float32))
        self.vec.start()
        self.addCleanup(self.vec.stop)
        alone = mock.patch.object(app, "NEAR_WRITER", "")  # Sonnet for all of them; test_one_ruling_from_one_place has the cheap writer
        alone.start()
        self.addCleanup(alone.stop)

    def test_an_opening_sentence_names_its_scholar(self):
        for said, name, shown in (
            ("He says it is allowed.", "Shaykh Salih al-Fawzan", "Shaykh Salih al-Fawzan says it is allowed."),
            ("يقول إنه جائز.", "الشيخ صالح الفوزان", "الشيخ صالح الفوزان: يقول إنه جائز."),
            ("يقول الشيخ ابن باز: يجوز.", "الشيخ ابن باز", "يقول الشيخ ابن باز: يجوز."),
            ("Of a debt, Shaykh al-Fawzan says it is due.", "Shaykh Salih al-Fawzan", "Of a debt, Shaykh al-Fawzan says it is due."),
            ("He who forgets makes it up.", "Shaykh Salih al-Fawzan", "He who forgets makes it up."),
        ):
            self.assertEqual(app._near_named(said, name), shown)

    def picks(self, reply):
        create = mock.Mock(side_effect=lambda **k: mock.Mock(content=[mock.Mock(type="text", text=reply(k["messages"][0]["content"]) if callable(reply) else reply)], usage=None, stop_reason="end_turn"))
        self.ctx["anth"] = mock.Mock()
        self.ctx["anth"].with_options.return_value.messages.create = create
        return create

    @staticmethod
    def mark(prompt):  # the piece with the word "valid", or the one on standing; or a quote
        if "RULING: " in prompt:
            return "\n".join(f"{b.split()[0]} | [{(m := app.re.search(r'(?m)^.(\d+). .*(if he can he must|his prayer is valid|it is valid with)', b))[1]}] | {m[2]} | what he says" for b in prompt.split("\n## ")[1:])
        if "SENTENCE 1: " in prompt:  # where each thing the opening says can be heard: here, all of it in one place
            return "\n".join(f"{i} | {s} | [{app.re.search(r'(?m)^.(\d+). .ruling.', rest)[1]}]" for i, s, rest in app.re.findall(r"(?s)SENTENCE (\d+): ([^\n]+)\n(.*?)(?=\nSENTENCE|\Z)", prompt))
        n = [m[1] for m in app.re.finditer(r"(?m)^\[(\d+)\] (.*)", prompt.split("QUESTION: ")[-1]) if "valid" in m[2] and "asks" not in m[2] or "standing" in m[2]][0]
        return json.dumps({"case": 3, "asked": [], "ruling": [f"[{n}]"], "ruling2": [], "limits": [], "against": [], "sure": True})

    @staticmethod
    def write(_ctx, prompt, *_, **k):
        """A reply on every scholar in the prompt, the forms of its numbers as odd as the real ones."""
        out = []
        for b in app.re.split(r"(?m)^## ", prompt.split("QUESTION: ")[-1])[1:]:
            h, n, words = b.split(" |")[0], *app.re.search(r"\[(\d+)\] \(ruling\) (.*)", b).groups()
            assert words
            out.append(f"## {h} | x\nFIT 3\n**POSITION** It is valid. [{n}, {n}]\nQUOTE [{n}]-[{n}] | {' '.join(words.split()[2:6])}\n"
                       f"SHORT {h} | Sheikh {h} says it is valid [{n}]")
        return "\n".join(out), 0.03

    def answer(self, pick=None, write=None, q="q"):
        self.picks(pick or self.mark)
        self.ask = mock.Mock(side_effect=write or self.write)
        self.timing = []
        with mock.patch.object(app, "claude_cost", return_value=0.001), mock.patch.object(app, "_panel_ask", self.ask), mock.patch("builtins.print"):
            return app._near_answer(self.ctx, q, self.desk, self.timing)

    def test_the_whole_answer(self):
        text, usd = self.answer()
        self.assertAlmostEqual(usd, 0.036)  # three readers, a writer, the links, the quotes, once more as they are short
        self.assertEqual(text.count("\n## Sheikh "), 3)
        self.assertIn("## Sheikh Two\nHis answer: It is valid. [2]\n\n> his prayer is valid [2]", text)
        self.assertIn("quotes, 3 of 3", self.timing[-1][0])
        self.assertRegex(self.timing[0][0], r"^closest in meaning, 3 scholars \(Google [\d.]+, ranking [\d.]+, reading the talks [\d.]+\)$")
        self.assertTrue(text.startswith("Sheikh 1 says it is valid. [1] Sheikh 2 says it is valid. [2]"), text[:200])
        self.assertEqual({c["text"].split()[0] for c in self.desk.shown}, {"if", "his", "it"})
        said = [c.kwargs["messages"][0]["content"] for c in self.ctx["anth"].with_options.return_value.messages.create.call_args_list if "RULING: " in c.kwargs["messages"][0]["content"]][-1]
        self.assertIn("] he asks if it is valid <<his prayer is valid he need not repeat it>> but he must cover next time\n", said)  # a quote can start before its line, and end after it
        self.assertIn("] he asks if it is valid\n", self.ask.call_args[0][1])  # the words before a ruling go with it

    def test_the_asked_case_comes_first(self):
        """The quick model's order counts for the parts and the opening, and one who rules otherwise is in the opening."""
        def pick(order):
            return lambda prompt: order if prompt.startswith("Below are a question and what") else self.mark(prompt)
        text, _ = self.answer(pick('{"order": [3, "1"], "others": []}'))
        self.assertEqual(app.re.findall(r"(?m)^## (.*)", text), ["Sheikh Three", "Sheikh One", "Sheikh Two"])
        self.assertTrue(text.startswith("Sheikh 3 says it is valid."), text[:200])
        for bad in ("no order", '{"order": 5}', '{"order": [9], "others": [12]}'):  # then as they were
            self.assertEqual(app.re.findall(r"(?m)^## (.*)", self.answer(pick(bad))[0]), ["Sheikh One", "Sheikh Two", "Sheikh Three"], bad)
        self.assertEqual(app._near_vote([([2, 0, 1], {0}), ([2, 1, 0], {1}), ([0, 2, 1], {2, 1})], [0, 1, 2]), ([2, 0, 1], 0))  # the third began from the other side
        self.assertEqual(app._near_vote([([2, 0, 1], {0}), ([2, 1, 0], set())], [0, 1, 2])[1], None)
        side = lambda *x: [{"fit": f, "verdict": v} for f, v in x]
        for rules, differs in ((((3, "forbidden"), (3, "forbidden"), (3, "depends"), (2, "allowed"), (3, "disliked")), 4),  # only who rules on the very case counts
                               (((3, "must"), (3, "needn't"), (3, "must"), (3, "needn't")), None), (((3, "must"), (3, "allowed"), (3, "must"), (3, "allowed")), None),
                               (((3, "steps"), (3, ""), (1, "valid"), (3, "invalid")), None),
                               (((3, "valid"), (3, "valid"), (3, "invalid")), 2), (((3, "valid"), (3, "invalid"), (3, "valid")), None)):  # the third alone on his side stays when the opening is cut short
            self.assertEqual(app._near_otherwise(side(*rules), list(range(len(rules)))), differs, rules)
        said = [(0, "a."), (1, "b."), (2, "c."), (4, "e."), (0, "a again")]
        self.assertEqual(app._near_opening(said, [2, 3, 1, 0, 4], None), [(2, "c."), (1, "b."), (0, "a.")])
        for fits, kept in (((3, 2, 1, 2, 3), [0, 1, 3, 4]), ((3, 1, 1, 2), [0, 1, 2, 3]), ((3, 1, 1, 1, 2, 2), [0, 1, 4, 5]), ((2, *[3] * 16, 1), list(range(1, 17))), ((2, 2, *[3] * 15), [0, *range(2, 17)])):
            self.assertEqual(app._near_kept(list(fits)), kept)
        self.assertIn("elsewhere", app._near_opening([(0, "Dr. One says it is allowed. [3] Elsewhere he says it is disliked. [4]")], [0], None)[0][1])
        cut = app._near_opening([(0, "Dr. One says it is allowed. [3] Elsewhere he says " + "word " * 110 + ". [4]"), (1, "Dr. Two says it is not. [5]")], [0, 1], None)
        self.assertEqual(cut, [(0, "Dr. One says it is allowed. [3]"), (1, "Dr. Two says it is not. [5]")])
        two = app._near_opening([(0, "Dr. Two: If he was able, his heirs pay. Do yours first.")], [0], None)[0][1]
        self.assertEqual((two, app._own_voice(two)), ("Dr. Two: If he was able, his heirs pay; do yours first.", False))
        long = [(i, f"Dr. {i} says " + "word " * 40 + f"[{i}]") for i in range(4)]
        self.assertEqual([i for i, _ in app._near_opening(long, [0, 1, 2, 3], None)], [0, 1])
        self.assertEqual([i for i, _ in app._near_opening(long, [0, 1, 2, 3], 3)], [0, 3])
        self.assertEqual(app._near_opening(said, [2, 3, 1, 0, 4], 4), [(2, "c."), (1, "b."), (4, "e.")])
        self.assertEqual(app._near_opening(said, [2, 3, 1, 0, 4], 3), [(2, "c."), (1, "b."), (0, "a.")])  # nobody wrote a short sentence for him
        for text, one in (("A says it is valid. [5] Elsewhere he says it is better not to. [6]", "A says it is valid [5]; elsewhere he says it is better not to. [6]"),
                          ("يقول فلان: تصح. [5] وفي موضع آخر يقول: تركها أولى. [6] [7]", "يقول فلان: تصح [5]؛ وفي موضع آخر يقول: تركها أولى. [6] [7]")):
            self.assertEqual(app._near_joined(text), one)

    def test_each_thing_the_opening_says_has_its_own_link(self):
        """A sentence joined from two talks used to have the link of the first only."""
        sentence = "Sheikh Two: it is valid, if he must; better left."
        self.picks("1 | Sheikh Two: it is valid, | [4]\n1 | if he must; | 7, 4\n1 | better left. | 0")
        with mock.patch.object(app, "claude_cost", return_value=0.001):
            (parts,), usd = app._near_links(self.ctx, "q", [(sentence, "## 2 | Two\n[4] x\n[7] y", {4: 1, 7: 1})])
        self.assertEqual((parts, usd), ([("Sheikh Two: it is valid,", [4]), ("if he must;", [7, 4]), ("better left.", [])], 0.001))
        self.assertEqual(app._near_linked(sentence, parts, {4: 1, 7: 2}.get, 1), "Sheikh Two: it is valid [1], if he must [2] [1]; better left. [1]")
        self.assertEqual(app._near_linked(sentence, parts, lambda n: 1, 1), sentence + " [1]")  # one place for it all: one link

    def test_a_reply_on_links_that_changes_the_sentence_is_not_used(self):
        for reply in ("1 | Sheikh Two: it is not valid. | 4", "1 | Sheikh Two: it is | 4", "1 | Sheikh Two: it is valid. | 9", "nothing"):
            self.picks(reply)
            with mock.patch.object(app, "claude_cost", return_value=0.001):
                self.assertEqual(app._near_links(self.ctx, "q", [("Sheikh Two: it is valid.", "## 2 | Two\n[4] x", {4: 1})])[0], [None], reply)
        text, _ = self.answer(lambda p: "nothing" if "SENTENCE 1: " in p else self.mark(p))  # the link it had before
        self.assertTrue(text.startswith("Sheikh 1 says it is valid. [1] Sheikh 2 says it is valid. [2]"), text[:200])

    def test_the_writer_gets_the_words_after_the_last_minute_read(self):
        """A condition can be the first words of a minute the quick model wasn't given."""
        with mock.patch.object(app, "NEAR_WIDE", 0), mock.patch.object(app, "NEAR_PLACES", 1), mock.patch.object(app, "_near_find", wraps=app._near_find):
            who = [x for x in app._near_find(self.ctx, "q", self.desk) if x["id"] == "two"][0]
            for c, _ in who["pieces"]:
                c["_seen"] = c["n"] == 1
            create = self.picks(self.mark)
            with mock.patch.object(app, "claude_cost", return_value=0.001):
                marks, _ = app._near_pick(self.ctx, "q", who)
        self.assertNotIn("cover next time", create.call_args[1]["messages"][0]["content"])
        self.assertEqual(marks["ruling"], [2])  # its place among all his pieces, the unread ones too
        card = app._near_cards([(who, marks)])[0][0][2]
        self.assertIn("] he asks if it is valid", card)
        self.assertIn("(ruling) his prayer is valid", card)
        self.assertIn("] but he must cover next time", card)

    def test_his_verdict_beside_the_book_s_rule_reaches_the_writer(self):
        """Explaining a book, he told its conditions at length and said two minutes on which of them he holds."""
        piece = lambda at, words, vid="aaaaaaaaaaa": ({"video_id": vid, "_at": at, "_seen": at == 5, "title": "شرح الكتاب", "channel": "Sheikh One"}, words)
        pieces = [piece(1, "والراجح في مسألة أخرى بعيدة"), piece(5, "ويشترط في الخف أن يثبت بنفسه"), piece(6, "ثم كذلك أن يلبس على طهارة"), piece(6, "وأن يغطي محل الفرض"),
                  piece(7, "وأما الشروط الأخرى"), piece(7, "ففيها خلاف والأظهر والعلم عند الله"), piece(7, "أنها لا تشترط"), piece(7, "ننتقل إلى المدة"),
                  piece(6, "والصحيح من حديث عثمان", "bbbbbbbbbbb")]
        kind = {1: "ruling", 2: ""}
        app._near_verdicts(pieces, kind)
        self.assertEqual(kind, {1: "ruling", 2: "", 4: "", 5: "verdict", 6: ""})
        for words, is_one in (("وهذا القول ليس بصحيح", False), ("ثبت في الصحيح من حديث عثمان", False), ("الصحيح أن التسمية", True), ("ترجح مذهب الجمهور", True),
                              ("the stronger opinion is", True), ("a stronger man", False)):
            self.assertEqual(bool(app._NEAR_VERDICT.search(words)), is_one, words)

    def ranked_minutes(self, texts, ranked, places=2):
        """A fixed ranking of minutes from one speaker, without a model call."""
        import numpy as np
        lines = [moment(v, i, "", t) for v, ts in texts.items() for i, t in enumerate(ts)]
        ids = [f"{v}_{i:04d}" for v, i in ranked]
        mat = np.array([[len(ids) - i, 0] for i in range(len(ids))], dtype=np.float32)
        ctx = {**self.ctx, "by_id": {c["chunk_id"]: c for c in lines}, "by_video": {("ch", v): ["one"] for v in texts},
               "meaning": {"ch": (mat, ids, np.array([v for v, _ in ranked]))}}
        with mock.patch.object(app, "NEAR_PLACES", places), mock.patch.object(app, "NEAR_WIDE", 0):
            who, = app._near_find(ctx, "q", self.desk)
        return {(c["video_id"], c["n"]) for c, _ in who["pieces"] if c["_seen"]}

    def test_a_distant_explanation_does_not_displace_another_place(self):
        a, b = "aaaaaaaaaaa", "bbbbbbbbbbb"
        rule = "يجوز للزائر أن يستعير ثلاثة كتب في الأسبوع الواحد"
        for later in ("لا " + rule, rule.replace("ثلاثة", "خمسة")):
            texts = {a: [rule, "next", "", "", "", later, "another minute"], b: ["independent evidence"]}
            for first, second in ((0, 5), (5, 0)):
                got = self.ranked_minutes(texts, [(a, first), (a, second), (b, 0)])
                self.assertEqual(got, {(a, first), (a, first + 1), (a, second), (b, 0)})

    def test_one_extra_minute_only_and_no_other_upload(self):
        a, b, c = "aaaaaaaaaaa", "bbbbbbbbbbb", "ccccccccccc"
        rule = "the reader can borrow three books each week"
        texts = {a: [rule, "next", "", rule, "", rule + " except here", "", rule + " if registered"],
                 b: [rule + " again"], c: ["independent evidence"]}
        got = self.ranked_minutes(texts, [(a, 0), (b, 0), (a, 3), (a, 5), (a, 7), (c, 0)])
        self.assertEqual(got, {(a, 0), (a, 1), (a, 5), (c, 0)})

    def test_a_starred_scholar_comes_first(self):
        self.desk.prefer = ["three"]
        text, _ = self.answer()
        self.assertLess(text.index("## Sheikh Three"), text.index("## Sheikh One"))

    def test_nothing_is_written_when_few_rule_on_it(self):
        self.assertEqual(self.answer('{"case": 0, "ruling": [], "sure": false}'), ("", 0.003))
        self.assertEqual(self.answer("no JSON")[0], "")
        self.assertEqual(self.ask.call_count, 0)

    def test_an_unnamed_ruling_is_asked_for_again(self):
        create = self.picks('{"case": 2, "ruling": [], "sure": true}')
        who = app._near_find(self.ctx, "q", self.desk)[0]
        with mock.patch.object(app, "claude_cost", return_value=0.001):
            self.assertEqual(app._near_pick(self.ctx, "q", who), (None, 0.003))
        self.assertEqual(create.call_count, 3)

    def test_a_number_where_a_list_belongs(self):
        self.picks('{"case": 2, "ruling": 1, "sure": true}')
        who = app._near_find(self.ctx, "q", self.desk)[0]
        with mock.patch.object(app, "claude_cost", return_value=0.001):
            self.assertEqual(len(app._near_pick(self.ctx, "q", who)[0]["ruling"]), 1)

    def test_a_missing_scholar_is_asked_for_again(self):
        def first_only(ctx, prompt, *a, **k):
            text, usd = self.write(ctx, prompt)
            return ("## " + text.split("## ")[1] if prompt.count("(ruling)") > 1 and self.ask.call_count == 1 else text), usd
        text, usd = self.answer(write=first_only)
        self.assertEqual((text.count("\n## "), self.ask.call_count), (3, 2))
        self.assertAlmostEqual(usd, 0.066)

    def test_one_ruling_from_one_place(self):
        """The cheap writer has a call for each scholar; one it leaves out is asked for once more, one it gets out of shape is Sonnet's."""
        good = "PLACE {n}-{n}\nWHOSE his own\nFIT 3\nCASE SAME\nSENTENCE Asked about it, he says it holds.\nQUOTE his prayer is valid he need not repeat it\nTRANSLATION His prayer is valid, he need not repeat it."
        asked = []

        def answer(*two):
            asked.clear()

            def say(ctx, prompt, *_):
                h, n = app.re.search(r"(?m)^## (\d+) \|", prompt)[1], app.re.search(r"\[(\d+)\] \(ruling\)", prompt)[1]
                asked.append(h)
                return (two[min(asked.count("2"), len(two)) - 1] if h == "2" and two else good).replace("{n}", n), .01
            with mock.patch.object(app, "NEAR_WRITER", "quick"), mock.patch.object(app, "NEAR_CHECKER", ""), mock.patch.object(app, "_near_say", side_effect=say):
                return self.answer(self.mark)[0]
        text = answer()
        self.assertEqual((text.count("\n## "), sorted(asked), self.ask.call_count), (3, ["1", "2", "3"], 0))
        self.assertTrue(text.startswith("Asked about it, Sheikh One says it holds. [1]"), text[:200])
        self.assertIn("## Sheikh Two\nAsked about it, he says it holds. [2]\n\n> his prayer is valid he need not repeat it", text)
        self.assertEqual((answer("DROP", good).count("\n## "), sorted(asked), self.ask.call_count), (3, ["1", "2", "2", "3"], 0))
        self.assertEqual((answer("DROP").count("\n## "), self.ask.call_count), (2, 0))  # twice unsure of him: not shown
        self.assertEqual((answer(good.replace("his own", "a caller's"), good).count("\n## "), sorted(asked)), (2, ["1", "2", "3"]))  # not his words, and not asked again
        for bad in ("no form", good.replace("he says it holds", "it holds"), good.replace("Asked about it, he says it holds", "يقول إن صلاته صحيحة")):
            self.assertEqual((answer(bad).count("\n## "), self.ask.call_count), (3, 1), bad)  # Sonnet's then
            self.assertIn("Sheikh Two", self.ask.call_args[0][1])

    def test_the_cheap_writers_reply(self):
        numbers = {4: ({"video_id": "a"}, "he asks if it is valid"), 5: ({"video_id": "a"}, "it is valid if he could not find water"), 6: ({"video_id": "b"}, "it is valid")}
        reply = "PLACE 4-6 (both)\nFIT 2\nSENTENCE {}\nQUOTE «it is valid if he could not find water»\nTRANSLATION T"
        one = lambda said, arabic=False, person=True: app._near_one(reply.format(said) + ("" if person else "\nNAME Sheikh B"), (1, {"person": person, "name": "Sheikh A"}, "", numbers), arabic)
        part, short = one("Of travel, he says it is valid.")
        self.assertEqual((part["fit"], part["quote"], part["position"], short), (2, [4, 5], "Of travel, he says it is valid. [5]", "Of travel, Sheikh A says it is valid. [5]"))
        self.assertEqual(one("He says it is valid.", person=False)[1], "Sheikh B says it is valid. [5]")
        self.assertEqual(one("شارحا «الزاد»، يقول: تصح صلاته.", True)[1], "شارحا «الزاد»، يقول Sheikh A: تصح صلاته. [5]")
        more = lambda said, mark="same", arabic=False, number=6: one(f"{'يقول إنها تصح.' if arabic else 'He says it is valid.'}\nELSEWHERE {number} | of what | {mark} | {said}\n7 | same | no such form\nVERDICT valid", arabic)
        part, short = more("Elsewhere he says it is better not to.")
        self.assertEqual((part["position"], short), ("He says it is valid. [5] Elsewhere he says it is better not to. [6]", "Sheikh A says it is valid. [5] Elsewhere he says it is better not to. [6]"))
        self.assertEqual(more("وفي موضع آخر يقول إن تركها أولى.", "same", True)[0]["position"], "يقول إنها تصح. [5] وفي موضع آخر يقول إن تركها أولى. [6]")
        for left_out in (more("Elsewhere he says it is better not to.", "other"), more("Elsewhere he says it is better not to.", number=99), more("It is better not to."), more("وفي موضع آخر يقول إن تركها أولى.")):
            self.assertEqual(left_out[0]["position"], "He says it is valid. [5]")
        self.assertEqual(one("He says it is valid.\nELSEWHERE -\nVERDICT valid")[0]["position"], "He says it is valid. [5]")
        self.assertIsNone(one("It is valid."))
        lines = {"lines": {9: "so it is valid if he could not find water and then"}, "on": {}, "n": 9, "told": "It is valid if he found none"}
        self.assertEqual(app._near_said({**lines, "said": "it is valid if he could not find water"}, False), (9, "it is valid if he could not find water", "It is valid if he found none"))
        self.assertIsNone(app._near_said({**lines, "said": "it is valid ... could not find the sea or a well there at all"}, False))
        self.assertIsNone(app._near_said({**lines, "said": ""}, False))
        line = "من سافر الى بلد واقام فيها لا يجوز له ان يقصر الصلاه ما دام مقيما"
        turned = {"lines": {9: line}, "on": {}, "n": 9, "told": "Whoever travels there and stays may shorten the prayer"}
        self.assertEqual(app._near_said({**turned, "said": line}, False)[1], line)
        without = {**turned, "said": line.replace("لا ", "")}  # "لا" comes back from the captions, and the translation lacks it
        self.assertEqual((app._near_said(without, False), app._near_said(without, True)[1]), (None, line))
        cut = {**turned, "said": line.split("لا ")[1]}  # it starts just after his "لا"
        self.assertEqual((app._near_said(cut, False), app._near_said(cut, True)), (None, None))
        turned = app._panel_turned
        self.assertTrue(turned("يجوز له", "يجوز له", "لَا يجوز له", True) and turned("يجوز له", "يجوز له", "يجوز له", True, "قال لا") and turned("يجوز له", "يجوز له", "يجوز له الا اذا", True) and turned("هذا يجوز له", "هذا لايجوز له", "هذا لايجوز له", False))
        self.assertFalse(turned("لا يجوز له", "لَا يجوز له", "قال لَا يجوز له الان", False))
        for whose, kept in (("another's", False), ("a caller's", False), ("the book's", True), ("his own", True)):
            self.assertEqual(bool(one(f"He says it is valid.\nWHOSE {whose}")[0]), kept, whose)

    def test_a_second_look_at_a_part(self):
        numbers = {n: ({"video_id": v}, w) for n, v, w in ((4, "a", "he asks if it is valid"), (5, "a", "it is valid if he could not find water"), (8, "b", "it is valid and he is asked about a flat"), (12, "c", "it is better not to"))}
        card = (1, {"person": True, "name": "Sheikh A"}, "## 1 | Sheikh A", numbers)
        got = app._near_one("PLACE 4-5\nFIT 2\nSENTENCE Of travel, he says it is valid.\nVERDICT valid\nQUOTE it is valid if he could not find water\nTRANSLATION T", card, False)
        reply = "TELLS 5\nLIMITS\n12 | better not to | missing\nMENDED {}\nQUOTE {}\nTRANSLATION {}\nPIECES {}\nFIT {}\nVERDICT {}"
        def look(*fields):
            with mock.patch.object(app, "_near_say", return_value=(reply.format(*fields), .01)) as say:
                out, usd = app._near_checked(self.ctx, "q", card, "English", False, got)
            self.assertEqual(usd, .01)
            self.assertTrue(say.call_args[0][4].endswith("PART\nOf travel, he says it is valid.\nQuote: it is valid if he could not find water\nTranslation: T"), say.call_args[0][4][-200:])
            return out
        self.assertEqual(look("-", "-", "-", "-", "-", "-"), got)
        part, short = look("Of travel, he says it is valid if he finds no water. Elsewhere, of travel, he says it is better not to.", "-", "-", "5, 12", "-", "-")
        self.assertEqual((part["position"], part["said"], part["verdict"], part["fit"]), ("Of travel, he says it is valid if he finds no water. [5] Elsewhere, of travel, he says it is better not to. [12]", got[0]["said"], "valid", 2))
        self.assertEqual(short, "Of travel, Sheikh A says it is valid if he finds no water. [5] Elsewhere, of travel, he says it is better not to. [12]")
        part, _ = look("Asked about a flat, he says it is valid.", "it is valid and he is asked about a flat", "N", "8", "3", "allowed")  # a nearer ruling, with its own words
        self.assertEqual((part["position"], part["said"], part["meaning"], part["quote"], part["fit"], part["verdict"]), ("Asked about a flat, he says it is valid. [8]", "it is valid and he is asked about a flat", "N", [8], 3, "allowed"))
        part, _ = look("He says it is valid. Elsewhere, he says it is better not to.", "-", "-", "5, 5", "-", "-")
        self.assertEqual(part["position"], "He says it is valid. [5] Elsewhere, he says it is better not to. [5]")
        for pieces, links in (("4-5, 12-13", (" [5]", " [12]")), ("5, 12; 8", (" [5] [12]", " [8]")), ("5; 8, 12", (" [5]", " [8] [12]")), ("5, 8, 12", (" [5]", " [8] [12]"))):  # a range is one place, and each sentence has its own
            part, short = look("He says it is valid. Elsewhere, he says it is better not to.", "-", "-", pieces, "-", "-")
            self.assertEqual((part["position"], short), tuple(f"{who}{links[0]} Elsewhere, he says it is better not to.{links[1]}" for who in ("He says it is valid.", "Sheikh A says it is valid.")), pieces)
        self.assertEqual(look("He says it is valid, but better not.", "-", "-", "5, 12", "-", "-")[0]["position"], "He says it is valid, but better not. [5] [12]")
        text, quoted = "it is valid if he could not find water", reply.format("-", "it is better not to", "N", "-", "-", "-")  # right as it stands, but its quote proves something else
        with mock.patch.object(app, "_near_say", return_value=(quoted, .01)):
            part, short = app._near_checked(self.ctx, "q", card, "English", False, got)[0]
        self.assertEqual((part["position"], part["said"], part["meaning"], short), ("Of travel, he says it is valid. [12] [5]", "it is better not to", "N", "Of travel, Sheikh A says it is valid. [12] [5]"))
        for kept in (text, "if he could not find", "words that stand in none of them"):
            self.assertEqual(look("-", kept, "N", "-", "-", "-"), got)
        far = {**numbers, **{n: ({"video_id": "a"}, f"piece{n} says so{n} indeed{n}") for n in range(20, 42)}}  # a ruling told over several minutes has a link to each
        def heard(*claims, position="He says it is valid. [22] Elsewhere, he says no. [12]"):
            rows = "".join(f"{n} | piece{at} says so{at} | a flat | his | {what}\n" for n, at, what in claims)
            return app._near_heard(f"TELLS 22\nCLAIMS\n{rows}MISSING -\nMENDED -", (*card[:3], far), ({"position": position}, "S" + position))
        self.assertEqual(heard((22, 22, "keep"), (30, 30, "keep"))[1], "SHe says it is valid. [22] [30] Elsewhere, he says no. [12]")
        self.assertEqual(heard((28, 30, "name"))[0]["position"], "He says it is valid. [22] [30] Elsewhere, he says no. [12]")  # the piece his words stand in, not the one it names
        self.assertEqual(heard((25, 25, "keep"), (30, 30, "drop"), (21, 21, "keep"))[0]["position"], "He says it is valid. [22] Elsewhere, he says no. [12]")
        self.assertEqual(heard((26, 26, "keep"), (35, 35, "keep"), position="He says it is valid. [22] [24] [41]")[0]["position"], "He says it is valid. [22] [24] [35] [41]")
        self.assertEqual(heard((99, 99, "keep"))[0]["position"], "He says it is valid. [22] Elsewhere, he says no. [12]")
        for unusable in (("It is valid.", "-", "-", "5"), ("He says it is valid. Elsewhere, he says no.", "-", "-", "5"), ("He says it is valid.", "-", "-", "99"), ("He says it is valid. Elsewhere, he says no.", "-", "-", "5, 99"), ("He says it is valid.", "-", "-", "-"), ("He says it is valid; he says nothing about a flat.", "-", "-", "5")):
            with mock.patch.object(app, "_near_say", return_value=(reply.format(*unusable, "-", "-"), .01)) as say:  # a fault was found, and never mended: he is left out
                self.assertEqual((app._near_checked(self.ctx, "q", card, "English", False, got), say.call_count), (((None, ""), .02), 2), unusable)
        with mock.patch.object(app, "_near_say", side_effect=[TimeoutError(), (reply.format("Of travel, he says it is valid there.", "-", "-", "5", "-", "-"), .01)]):  # asked once more
            self.assertIn("valid there", app._near_checked(self.ctx, "q", card, "English", False, got)[0][0]["position"])
        with mock.patch.object(app, "_near_say", side_effect=TimeoutError()):
            self.assertEqual(app._near_checked(self.ctx, "q", card, "English", False, got), ((None, ""), 0.0))  # never read a second time: not shown
        own_line = reply.replace("MENDED ", "MENDED\n").replace("PIECES ", "PIECES\n")  # a label on a line of its own
        with mock.patch.object(app, "_near_say", return_value=(own_line.format("Of travel, he says it is valid there.", "-", "-", "5", "-", "-"), .01)):
            self.assertEqual(app._near_checked(self.ctx, "q", card, "English", False, got)[0][0]["position"], "Of travel, he says it is valid there. [5]")
        with mock.patch.object(app, "_near_say", return_value=(own_line.format("-", "-", "-", "-", "-", "-"), .01)):
            self.assertEqual(app._near_checked(self.ctx, "q", card, "English", False, got), (got, .01))
        sides = {2: ({"video_id": "a"}, "it is valid"), 3: ({"video_id": "b"}, "it is better not to")}  # the first piece of the next talk isn't heard from the last one of this
        self.assertEqual(app._near_heard("MENDED -", (*card[:3], sides), ({"position": "He says it is valid. [2] [3]"}, ""))[0]["position"], "He says it is valid. [2] [3]")
        draft = "PLACE 4-5\nFIT 2\nSENTENCE Of travel, he says it is valid.\nVERDICT valid\nQUOTE it is valid if he could not find water\nTRANSLATION T"
        with mock.patch.object(app, "NEAR_CHECKER", "quick"), mock.patch.object(app, "_near_say", side_effect=[(draft, .01), TimeoutError(), TimeoutError()]):
            self.assertEqual(app._near_alone(self.ctx, "q", card, "English", False), ({1: False}, [], .01))  # lost, not left out as unsure
        for blank in ("", "MENDED\nQUOTE -", "CLAIMS\n5 | it is valid | a flat | his | drop\nMISSING -\nMENDED -\nQUOTE -"):  # nothing said, or a fault named and not mended
            with mock.patch.object(app, "_near_say", return_value=(blank, .01)):
                self.assertEqual(app._near_checked(self.ctx, "q", card, "English", False, got), ((None, ""), .02))

    def test_a_quote_has_one_voice(self):
        part = lambda line, said: {"said": said, "told": "a translation of it", "n": 1, "on": {}, "lines": {1: line}}
        said = "the book may be kept for two weeks by a member"
        self.assertEqual(app._near_said(part(f"he says >> {said} >> thank you", said), False)[1], said)
        self.assertIsNone(app._near_said(part("the book may be kept >> for two weeks by a member", said), False))
        self.assertIsNone(app._near_said(part("the book may be kept >> for two weeks by a member", "the book may be kept >> for two weeks by a member"), False))

    def test_a_word_that_stands_otherwise_in_the_captions(self):
        line = "يجوز للزائر ان يستعير اكثر من ثلاثة كتب في الاسبوع ، إلا المخطوطات"
        turned = lambda copied, stands: app._panel_turned(copied, stands, line, True)
        self.assertFalse(turned("يجوز للزائر أن يستعير أكثر من", "يجوز للزائر ان يستعير اكثر من"))  # only spelled otherwise
        self.assertTrue(turned("يستعير أكثر من خمسة كتب", "يستعير اكثر من ثلاثة كتب"))
        for a, b in (("100 درهم", "1000 درهم"), ("١٠٠ درهم", "١٥٠ درهم"), ("ثلاثة أيام", "ثلاثين يوما"), ("ثلاثة أيام", "ثلاثة عشر يوما"), ("10% of it", "10 of it"), ("three books", "thirty books")):
            self.assertTrue(app._panel_other(a, b), (a, b))
        for a, b in (("وثلاثة أيام", "ثلاثه ايام"), ("1,000 درهم", "1000 درهم"), ("أربعة أشهر وعشرا", "اربعه اشهر وعشرا")):
            self.assertFalse(app._panel_other(a, b), (a, b))
        self.assertTrue(turned("يستعير أقل من ثلاثة كتب", "يستعير اكثر من ثلاثة كتب"))
        self.assertTrue(turned("يستعير اكثر من ثلاثة كتب في الاسبوع", "يستعير اكثر من ثلاثة كتب في الاسبوع"))  # the exception after it is left out

    def test_another_makers_writer(self):
        said = lambda text, end="stop": mock.MagicMock(**{"__enter__.return_value": io.BytesIO(app.json.dumps(
            {"usage": {"prompt_tokens": 1000, "completion_tokens": 200}, "choices": [{"finish_reason": end, "message": {"content": text}}]}).encode())})
        busy = app.urllib.error.HTTPError("u", 429, "busy", {}, None)
        with mock.patch.dict(app.os.environ, {"AI_GATEWAY_API_KEY": "k"}), mock.patch.object(app, "NEAR_WRITER", "openai/gpt-6.1-terra"), mock.patch.object(app.time, "sleep"), \
                mock.patch.object(app.urllib.request, "urlopen", side_effect=[busy, said("DROP"), said("half a", "length"), app.urllib.error.HTTPError("u", 402, "no credit", {}, None)]) as ask:
            self.assertEqual(app._near_say(self.ctx, "p"), ("DROP", 0.002))
            self.assertEqual(app._near_say(self.ctx, "p")[0], "")
            with self.assertRaises(app.urllib.error.HTTPError):  # Sonnet writes then
                app._near_say(self.ctx, "p")
            self.assertEqual(app.json.loads(ask.call_args[0][0].data)["providerOptions"]["gateway"], {"zeroDataRetention": True, "disallowPromptTraining": True})
            ask.side_effect = [said("a"), said("")]
            app._near_say(self.ctx, "the rules\n\nQUESTION: q")
            app._near_warm(self.ctx, "English")
            one, warm = [app.json.loads(c[0][0].data) for c in ask.call_args_list[-2:]]
            self.assertEqual([x["text"] for x in one["messages"][0]["content"]], ["the rules", "\n\nQUESTION: q"])
            self.assertTrue(all("prompt_cache_breakpoint" in x for x in one["messages"][0]["content"]))  # the second look reads both from the store
            ask.side_effect = [said("a")]
            app._near_say(self.ctx, "the rules\n\nQUESTION: q", then="\n\ncheck it")
            self.assertEqual(app.json.loads(ask.call_args[0][0].data)["messages"][0]["content"], one["messages"][0]["content"] + [{"type": "text", "text": "\n\ncheck it"}])
            self.assertTrue("prewarm" not in one["prompt_cache_options"] and warm["prompt_cache_options"]["prewarm"])
            self.assertTrue(app.NEAR_WRITE_ONE.format(language="English", q="q", cards="c").startswith(warm["messages"][0]["content"][0]["text"] + "\n\nQUESTION: q"))

    def test_quotes(self):
        words = "he said yes it is valid if he can not stand and then he went on " + "word " * 80
        parts = [{"whole": f"He rules {i}. [{i}]", "lines": {7: "nothing here at all", 9: words}, "marked": {7: "nothing here at all", 9: f"<<{words}>>"}, "on": {}} for i in range(6)]
        good = "it is valid if he can not stand"
        create = self.picks("\n".join(["RULINGS", f"1 | 9 | {good} | T1", f"[2] | [7] | {good} | T2", "3 | 9 | it is valld if he can not stand | T3", f"77 | 9 | {good} | x"]))
        with mock.patch.object(app, "claude_cost", return_value=0.001):
            said, usd = app._near_quotes(self.ctx, "q", parts, "English")
            self.assertEqual(said, {i: (9, good, f"T{i // 2 + 1}") for i in range(6)})  # his own words, in the line they stand in, numbered from 1 in each request
            self.assertEqual((create.call_count, round(usd, 3)), (2, .002))  # two askers
            for bad in ("1 | 9 | they must all repeat it later | T", f"1 | 9 | {words} | T", "1 | 9", "none"):
                create = self.picks(bad)
                self.assertEqual((app._near_quotes(self.ctx, "q", parts[:1], "English")[0], create.call_count), ({}, 2))
            create = self.picks(f"1 | 9 | {good} | T1")
            self.assertEqual(app._near_quotes(self.ctx, "q", parts, "Arabic")[0][0], (9, good, "-"))

    def test_another_makers_quotes(self):
        good = "it is valid if he can not stand"
        parts = [{"whole": "He rules. [9]", "lines": {9: f"he said {good} and went on"}, "marked": {9: good}, "on": {}}]
        with mock.patch.dict(app.os.environ, {"AI_GATEWAY_API_KEY": "k"}), mock.patch.object(app, "claude_cost", return_value=0.001):
            with mock.patch.object(app, "_near_say", return_value=(f"1 | 9 | {good} | T", .01)) as say:
                self.assertEqual(app._near_quotes(self.ctx, "q", parts, "English")[0][0][2], "T")
                self.assertEqual(say.call_args[0][3], app.NEAR_QUOTE_MODEL)
            create = self.picks(f"1 | 9 | {good} | S")
            with mock.patch.object(app, "_near_say", side_effect=app.urllib.error.HTTPError("u", 402, "no credit", {}, None)):  # Sonnet then
                self.assertEqual(app._near_quotes(self.ctx, "q", parts, "English")[0][0][2], "S")
            self.assertTrue(create.called)

    def quoted(self, line, *replies, key=""):
        """One ruling's quote when the models reply with these, one after the other: (quote, the prompts)."""
        parts = [{"whole": "He allows it. [3]", "lines": {3: line}, "marked": {3: line}, "on": {}, "key": key}]
        create = self.picks("")
        create.side_effect = [mock.Mock(content=[mock.Mock(type="text", text=x)]) for x in replies]
        with mock.patch.object(app, "claude_cost", return_value=0.001):
            said = app._near_quotes(self.ctx, "q", parts, "Arabic")[0]
        self.assertEqual(create.call_count, len(replies))
        return said.get(0, (0, ""))[1], [c.kwargs["messages"][0]["content"] for c in create.call_args_list]

    def test_a_part_without_a_quote_keeps_its_links(self):
        part = {"name": "Shaykh A", "position": "He says it is allowed. [3]", "fit": 3, "quote": "", "n": 3, "meaning": "-", "points": []}
        self.assertEqual(app._panel_section({"lang": "Answer in English."}, "May I?", part, False), "## Shaykh A\nHe says it is allowed. [3]")

    def test_a_quote_without_the_ruling_is_chosen_again(self):
        line = "they ask me about this very often and my answer to them is that it is allowed for the traveller"
        first, second = "they ask me about this very often", "my answer to them is that it is allowed for the traveller"
        first += " and my"
        key = "it is allowed for the traveler"  # one word not as in the captions
        said, prompts = self.quoted(line, f"1 | 3 | {first}", f"1 | 3 | {second}", key=key)
        self.assertEqual(said, second)
        self.assertIn("DECIDED IN: it is allowed for the", prompts[0])
        self.assertIn("without the words that decide it", prompts[1])
        self.assertEqual(self.quoted(line, f"1 | 3 | {first}", "1 | 3 | made up words that he never said there", key=key)[0], first)
        self.assertEqual(self.quoted(line, f"1 | 3 | {second}", key=key)[0], second)
        self.assertEqual(self.quoted(line, f"1 | 3 | {first}", key="words that he never said")[0], first)  # not his: no matter

    def test_a_quote_that_starts_just_after_a_negation_is_looked_at_again(self):
        line = "هذه العباده ما وردت عن النبي ولا عن الصحابه ولا عن السلف الصالح من بعدهم"
        whole, cut = line.split(" ", 2)[2], line.split(" ", 3)[3]
        said, prompts = self.quoted(line, f"1 | 3 | {cut}", f"1 | 3 | {whole}")
        self.assertEqual(said, whole)
        self.assertIn('the word just before it is "ما"', prompts[1])
        self.assertEqual(self.quoted(line, f"1 | 3 | {cut}", f"1 | 3 | {cut}")[0], cut)  # it didn't belong
        self.assertEqual(len(self.quoted(line, f"1 | 3 | {whole}")[1]), 1)

    def test_a_long_quote_only_when_a_second_try_is_long_too(self):
        long, short = " ".join(f"word{i}" for i in range(80)), " ".join(f"word{i}" for i in range(20))
        said, prompts = self.quoted(long, f"1 | 3 | {long}", f"1 | 3 | {short}")
        self.assertEqual(said, short)
        self.assertIn("it had 80 words", prompts[1])
        self.assertEqual(self.quoted(long, f"1 | 3 | {long}", f"1 | 3 | {long}")[0], long)

    def test_a_quote_may_run_on_into_the_next_line(self):
        parts = [{"whole": "He allows it. [3]", "lines": {3: "about the traveller he shortens as long as his stay is not", 4: "more than twenty prayers and he who knows it is more prays in full"}, "on": {3: 4}}]
        parts[0]["marked"] = parts[0]["lines"]
        for said, line in (("he shortens as long as <<his stay is not [4] more than>> twenty prayers", 3), ("he who knows it is more prays in full", 4)):
            create = self.picks(f"1 | 3 | {said} | T")
            with mock.patch.object(app, "claude_cost", return_value=0.001):
                self.assertEqual(app._near_quotes(self.ctx, "q", parts, "English")[0], {0: (line, app.re.sub(r"<<|>>|\[4\] ", "", said), "T")})
            self.assertIn("stay is not [4] more than", create.call_args_list[0].kwargs["messages"][0]["content"])

    def test_a_dropped_scholar_stays_out(self):
        text, _ = self.answer(write=lambda c, p, *a, **k: (self.write(c, p)[0].split("## 2")[0] + "## 2\nDROP\n## 3" + self.write(c, p)[0].split("## 3")[1], .03))
        self.assertNotIn("Sheikh Two", text)
        self.assertEqual(text.count("\n## "), 2)

    def test_the_same_talk_posted_twice_is_read_once(self):
        c = self.ctx["by_id"]
        self.ctx["by_id"] = {**{k: x for k, x in c.items() if x["n"] == 1}, "bbbbbbbbbbb_0001": {**c["bbbbbbbbbbb_0001"], "text": c["aaaaaaaaaaa_0001"]["text"]}}
        self.ctx["by_video"]["ch", "bbbbbbbbbbb"] = ["one"]
        one = [x for x in app._near_find(self.ctx, "q", self.desk) if x["id"] == "one"][0]
        same = c["aaaaaaaaaaa_0001"]["text"]
        self.assertEqual(len({p["video_id"] for p, _ in one["pieces"] if p["text"] == same}), 1)

    def test_questions_that_go_the_old_way(self):
        for q, fits in (("is it valid to pray sitting", True), ("what does Shaykh One say", False), ("ما قول الشيخ في هذا", False)):
            self.assertEqual(app._near_fits(self.ctx, q, self.desk), fits, q)
        self.assertFalse(app._near_fits({**self.ctx, "meaning": {}}, "is it valid", self.desk))

    def test_a_visitor_with_hidden_channels_gets_it_too(self):
        """Visitors' questions list every channel but the hidden ones. That list is no reason for the slow way, and nothing hidden is read."""
        import numpy as np
        secret = {**moment("ddddddddddd", 1, "", "a hidden talk where it is valid"), "_slug": "hidden"}
        self.ctx["by_id"][secret["chunk_id"]] = secret
        self.ctx["meaning"]["hidden"] = np.array([[1, 0]], dtype=np.float32), [secret["chunk_id"]], np.array(["ddddddddddd"])
        self.ctx["by_video"]["hidden", "ddddddddddd"] = ["one"]
        visitor, few = (app._ArchiveDesk(self.ctx, "q", x, None, None) for x in (["ch"], ["hidden"]))
        talks = lambda desk: {c["video_id"] for who in app._near_find(self.ctx, "q", desk) for c, _ in who["pieces"]}
        self.assertIn("ddddddddddd", talks(self.desk))
        self.assertEqual(talks(visitor), {"aaaaaaaaaaa", "bbbbbbbbbbb", "ccccccccccc"})
        with mock.patch.object(app, "NEAR_SCHOLARS", 3):
            self.assertTrue(app._near_fits(self.ctx, "is it valid", visitor))
            self.assertFalse(app._near_fits(self.ctx, "is it valid", few))  # hardly anyone to choose from

    def test_the_switch(self):
        """Off, nothing of it runs; on, its answer goes out with its sources; when it fails, today's way answers."""
        def run(on, near):
            with mock.patch.object(app, "PANEL_NEAR", on), mock.patch.object(app, "_near_answer", near), mock.patch("builtins.print"), \
                    mock.patch.object(app, "_head_find", return_value=({"named": [], "pool": []}, 0.1)) as head, mock.patch.object(app, "_head_clips", return_value=[]), \
                    mock.patch.object(app, "_panel_answer", return_value=("Today's answer.", 0.2)), mock.patch.object(app, "source_json", side_effect=lambda c, x, n: {"n": n}):
                got = list(app._agent_answer_stream(self.ctx, "is it valid", mode="standard"))
            kept.append(not got[-1][1].get("fell_back"))
            return "".join(p for k, p in got if k == "delta"), [p["n"] for k, p in got if k == "source"], got[-1][1]["usd"], head.call_count
        kept = []  # whether the server may keep each answer for the next asker

        def near(_ctx, _q, desk, _timing):
            desk.line(LINES[0])
            return "Sheikh One says so. [1]", 0.01
        never = mock.Mock(side_effect=AssertionError)
        self.assertEqual(run(False, never)[0], "Today's answer.")
        never.assert_not_called()
        text, sources, usd, heads = run(True, near)
        self.assertEqual((text, sources, usd, heads), ("Sheikh One says so. [1]", [1], 0.01, 0))
        for bad in (mock.Mock(side_effect=TimeoutError()), mock.Mock(return_value=("", 0.05))):
            text, sources, usd, heads = run(True, bad)
            self.assertEqual((text, heads), ("Today's answer.", 1))
        self.assertAlmostEqual(usd, 0.35)
        run(True, mock.Mock(return_value=("يقول الشيخ إن الصلاة صحيحة ولا شيء عليه. " * 8, 0.05)))  # in the wrong language
        self.assertEqual(kept, [True, True, False, True, False])  # too few scholars for the first way isn't a failure

    def test_an_answer_that_lost_a_scholar_is_not_kept(self):
        """A call that failed leaves a scholar out, with or without enough others to answer. One who rules on nothing is no failure."""
        def kept(pick=None, write=None, people=3):
            self.desk = app._ArchiveDesk(self.ctx, "q", None, None, None, None)
            self.desk.people = dict(list(self.desk.people.items())[:people])
            self.picks(pick or self.mark)
            with mock.patch.object(app, "_ArchiveDesk", return_value=self.desk), mock.patch.object(app, "_near_fits", return_value=True), \
                    mock.patch.object(app, "claude_cost", return_value=0.001), mock.patch.object(app, "_panel_ask", side_effect=write or self.write), mock.patch("builtins.print"), \
                    mock.patch.object(app, "_head_find", return_value=({"named": [], "pool": []}, 0.1)), mock.patch.object(app, "_head_clips", return_value=[]), \
                    mock.patch.object(app, "_panel_answer", return_value=("Today's answer.", 0.2)), mock.patch.object(app, "source_json", side_effect=lambda c, x, n: {"n": n}):
                got = list(app._agent_answer_stream(self.ctx, "is it valid", mode="standard"))
            return not got[-1][1].get("fell_back")

        def unread(prompt):
            return "no marks" if "## Sheikh Two" in prompt else self.mark(prompt)

        def silent(prompt):
            return json.dumps({"case": 0, "asked": [], "ruling": [], "ruling2": [], "limits": [], "against": [], "sure": True}) if "## Sheikh Two" in prompt else self.mark(prompt)

        def unwritten(ctx, prompt, *a, **k):
            text, usd = self.write(ctx, prompt)
            return app.re.sub(r"(?s)## 2 \|.*?(?=## |\Z)", "", text), usd

        def unquoted(prompt):
            return "nothing" if "RULING: " in prompt else self.mark(prompt)
        self.assertFalse(kept(pick=unquoted))
        text, _ = self.answer(pick=unquoted)
        self.assertNotIn("\n> ", text)  # raw lines may be another's words: the links stand alone
        self.assertIn("## Sheikh Two\nHis answer: It is valid. [2]", text)
        for people in (3, 2):
            self.assertTrue(kept(people=people))
            self.assertTrue(kept(pick=silent, people=people))
            self.assertFalse(kept(pick=unread, people=people))
            self.assertFalse(kept(write=unwritten, people=people))

    def test_a_number_is_matched_whole(self):
        for quote, line, stands in (("pay 100", "you pay 1000 for it", False), ("pay 100", "you pay 100.5 for it", False), ("pay 100", "you pay 100% of it", False),
                                    ("pay 1", "you pay 1/2 of it", False), ("100 is due", "1,100 is due", False), ("ادفع ١٠٠", "ادفع ١٠٠٠ درهم", False),
                                    ("he said pay 100", "he said pay 100 % of it", False), ("your share is 1", "your share is 1 / 2 of it", False),
                                    ("2 of the estate", "take 1 / 2 of the estate", False), ("يصوم ثلاثة", "يصوم ثلاثة عشر يوما", False),
                                    ("a b c d e f g he owes 100", "a b c d e f g he owes 100 % now and then more words come here", False),
                                    ("2 of the estate", "take 1/ 2 of the estate", False), ("2 of the estate", "take 1⁄2 of the estate", False),
                                    ("صام اربعة", "صام اربعة عشر يوما", False), ("عشر نسخ من الكتاب", "اشترى ثلاث عشر نسخ من الكتاب", False),
                                    ("يسمح لكل زائر في مكتبة الحي بحجز القاعة مرة واحدة لمدة 1", "يسمح لكل زائر في مكتبة الحي بحجز القاعة مرة واحدة لمدة 1/2 ساعة", False),
                                    ("he said you must pay 200 in the end", "he said you must pay 300 in the end", False),
                                    ("يصوم ثلاثة", "يصوم ثلاثة أيام", True), ("in the year 2020", "in the year 2020, 5 people came", True), ("pray 2", "pray 2 3 times", True),
                                    ("pay 100", "you pay 100. Then go", True), ("ادفع ١٠٠", "ادفع ١٠٠ درهم", True), ("the prayer is valid", "so the prayer is valid", True)):
            self.assertEqual(app._panel_place(quote, 1, {1: line})[0], 1 if stands else None, (quote, line))

    def test_minutes_that_were_not_read_are_a_gap(self):
        c = lambda at: {"video_id": "a", "_at": at, "title": "T"}
        for second, joined in ((5, True), (6, True), (9, False)):
            kind, pieces = {0: "ruling"}, [(c(5), "he said the stronger"), (c(second), "view is this")]
            app._near_verdicts(pieces, kind)
            self.assertEqual(1 in kind, joined)
            marks = {"case": 3, "sure": True, "ruling": [1], "ruling2": [], "asked": [], "limits": [2], "against": []}
            (_, _, text, _), = app._near_cards([({"name": "N", "person": True, "pieces": pieces}, marks)])[0]
            self.assertEqual("(...)" in text, not joined)


class OneWriter(unittest.TestCase):
    """The one writer for all scholars: what is marked, what it is given, and how its answer is taken apart."""

    def setUp(self):
        two = [moment("bbbbbbbbbbb", i, "Sheikh Two", t) for i, t in enumerate(["someone asks if it is valid", "his prayer is valid he need not repeat it", "but he must cover next time", "next question"])]
        self.pool = [LINES[2], two[1]]
        lines = LINES + two
        self.ctx = {**CTX, "by_id": {c["chunk_id"]: c for c in lines}, "by_video": {("ch", v): ["x"] for v in ("aaaaaaaaaaa", "bbbbbbbbbbb")},
                    "catalog": [(0, 0, "ch", 0, 0, v) for v in ("aaaaaaaaaaa", "bbbbbbbbbbb")], "speakers_meta": [], "speakers": {}}
        self.desk = app._ArchiveDesk(self.ctx, "q", None, None, None)
        self.found = {"pool": self.pool, "picks": {1: "", 2: ""}, "close": {1, 2}, "theirs": {}, "first": []}

    def marks(self, *replies):
        create = mock.Mock(side_effect=[mock.Mock(content=[mock.Mock(type="text", text=r)], usage=None) for r in replies])
        self.ctx["anth"] = mock.Mock()
        self.ctx["anth"].with_options.return_value.messages.create = create
        return create

    def answer(self, reply, ask=None):
        """The answer when the reader marks one ruling and one limit for each scholar and the writer replies `reply`."""
        def one(_ctx, _q, name, lines):
            return ({1: ["ruling"]} if name == "Sheikh One" else {1: ["ruling"], 2: ["limit"]}), 0.001
        self.ask, timing = ask or mock.Mock(return_value=(reply, 0.1)), []
        with mock.patch.object(app, "PANEL_ONE", True), mock.patch.object(app, "_one_marks", one), mock.patch.object(app, "_panel_ask", self.ask), \
                mock.patch.object(app, "_panel_jobs", side_effect=RuntimeError("a writer each")):
            text, usd = app._panel_answer(self.ctx, "q", self.desk, self.found, timing)
        self.timing = timing
        return text, usd

    GOOD = ("Sheikh One says it is valid [2], and Sheikh Two agrees [5].\n\n## 1 | Sheikh One\nFIT 3\nHe says the prayer is valid. [2]\n"
            "QUOTE 2 | but the stronger ... prayer is valid\nMEANING -\nPOINT He says scholars differ on it. [1]\nPOINT Not his line. [5]\n\n"
            "## 2 | Sheikh Two\nFIT 3\nHe says it is valid, and he must cover next time. [5, 6, 2]\nQUOTE [5] | his prayer is ... need not repeat it\nMEANING -\nKIND practical")

    def test_the_whole_answer(self):
        text, usd = self.answer(self.GOOD)
        self.assertEqual(text, "Sheikh One says it is valid [2], and Sheikh Two agrees [5].\n\n"
                         "## Sheikh One\nHe says the prayer is valid. [2]\n\n> but the stronger view is that the prayer is valid [2]\n\n- He says scholars differ on it. [1]\n\n"
                         "## Sheikh Two\nHe says it is valid, and he must cover next time. [5] [6]\n\n> his prayer is valid he need not repeat it [5]")
        self.assertAlmostEqual(usd, 0.102)

    def test_the_writer_gets_the_lines_before_and_after(self):
        self.answer(self.GOOD)
        prompt = self.ask.call_args[0][1]
        for x in ("## 1 | Sheikh One\n", "] scholars differ", "] (ruling) but the stronger", "] the next caller", "] someone asks if", "] (ruling) his prayer", "] (limit) but he must", "] next question"):
            self.assertIn(x, prompt)

    def test_a_writer_each_when_it_fails(self):
        for reply in ("", "nothing of use", self.GOOD.split("## 2")[0]):
            with self.assertRaisesRegex(RuntimeError, "a writer each"):
                self.answer(reply)
            self.assertEqual(self.desk.shown, [])
        with mock.patch("builtins.print"), self.assertRaisesRegex(RuntimeError, "a writer each"):
            self.answer("", mock.Mock(side_effect=TimeoutError()))

    def test_a_starred_scholar_left_out_is_named(self):
        self.found["first"] = [app._head_who(self.ctx, self.pool[0])]
        self.found["theirs"] = {self.found["first"][0]: [1]}
        with mock.patch.object(app, "PANEL_MIN", 1):
            text, _ = self.answer("Sheikh Two says it is valid [5].\n\n## 2 | " + self.GOOD.split("## 2 | ")[1])
        self.assertIn("\n\nSheikh One speaks about this too, but his words couldn't be summed up this time: listen to him here [2].\n\n## Sheikh Two", text)

    def test_short_quotes_are_shown_whole(self):
        line = {5: "one two three four five six and four five six seven eight"}
        for words, said in (("one two three four ... three four five six", "one two three four five six"),
                            ("two three four five ... five six seven eight", "two three four five six and four five six seven eight"),
                            ("one two three four ... not in it", line[5]), ("not in it ... nor this", "")):
            self.assertEqual(app._one_quote(words, 5, line)[1], said)

    def test_miscounted_marks_are_asked_for_again(self):
        good = '{"ruling": [3], "limit": [4], "against": [], "evidence": [3]}'
        with mock.patch.object(app, "claude_cost", return_value=0.001), mock.patch("builtins.print"):
            create = self.marks('{"ruling": [30]}', good)
            self.assertEqual(app._one_marks(self.ctx, "q", "One", LINES), ({2: ["ruling", "evidence"], 3: ["limit"]}, 0.002))
            self.assertEqual(create.call_count, 2)
            self.assertIn("[w4] the next caller", create.call_args[1]["messages"][0]["content"])
            self.marks("no", "no")
            self.assertEqual(app._one_marks(self.ctx, "q", "One", LINES), (None, 0.002))

    def test_the_picked_places_stand_in_for_lost_marks(self):
        with mock.patch.object(app, "_one_marks", return_value=(None, 0.0)):
            text, who, _ = app._one_packet(self.ctx, "q", self.desk, self.found, [[1], [2]])
        self.assertIn("(ruling) but the stronger view", text)
        self.assertEqual([bool(x[2]) for x in who], [True, True])

    def test_a_channels_name_is_not_the_speakers(self):
        who = [("Some Channel", False, {2: "but the stronger view is that the prayer is valid"})]
        for head, name in (("Some Channel", "Some Channel (speaker not named)"), ("Some Channel" + app.ONE_CHANNEL, "Some Channel (speaker not named)"),
                           ("Some Channel (speaker not named)", "Some Channel (speaker not named)"), ("Sheikh Three", "Sheikh Three")):
            _, parts, _ = app._one_parts(self.GOOD.split("## 2")[0].replace("1 | Sheikh One", "1 | " + head), who)
            self.assertEqual(parts[0]["name"], name)
        self.ctx["by_video"] = {}
        with mock.patch.object(app, "_one_marks", return_value=({0: ["ruling"]}, 0.0)):
            self.assertIn("(a channel, not the speaker", app._one_packet(self.ctx, "q", self.desk, self.found, [[1]])[0])

    def test_an_opening_in_our_own_voice_is_reworded(self):
        own = self.GOOD.replace("Sheikh One says it is valid [2], and Sheikh Two agrees [5].", "Yes, it is valid, says Sheikh One [2].", 1)
        for fixed, start in (("Sheikh One says it is valid [2].", "Sheikh One says it is valid [2]."), ("It is valid.", "Yes, it is valid, says Sheikh One [2].")):
            self.setUp()
            text, _ = self.answer(None, mock.Mock(side_effect=[(own, 0.1), (fixed, 0.01)]))
            self.assertTrue(text.startswith(start), text[:80])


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
    def check(self, answer):
        cands = [LINES[1], OTHER]
        opened = app._open_passages(CTX, cands, {1: 3, 2: 3})

        def stream(*_a, **_k):
            for i in range(0, len(answer), 7):  # numbers and quotes arrive in pieces
                yield "delta", answer[i:i + 7]
            yield "done", (answer, 0.01)
        with mock.patch.object(app, "call_claude_stream", stream):
            events = list(app._write_checked(None, CTX["settings"], "", 100, cands, opened))
        self.assertEqual("".join(x for k, x in events if k == "delta"), events[-1][1][0])
        return events[-1][1][0]

    def test_wrong_scholar(self):
        out = self.check("It is valid.\n\n## Sheikh One\n- Valid [1, 2]\n- From someone else [2]\n\n## Sheikh Two\n- Nothing of his [1]\n\n"
                         "## Also\n- **Sheikh Two:** valid [2]\n- **Sheikh One:** not his [2]\n")
        self.assertEqual(out, "It is valid.\n\n## Sheikh One\n- Valid [1]\n\n## Also\n- **Sheikh Two:** valid [2]\n")

    def test_passage_shared_by_two_scholars(self):
        both = {**LINES[1], "channel": "Sheikh One & Sheikh Two"}
        check = app._LineCheck([both, OTHER], {1: "x\n" + both["text"], 2: "x\n" + OTHER["text"]})
        self.assertEqual(check.line("## Sheikh Two\n") + check.line("- Valid [1, 2]\n"), "## Sheikh Two\n- Valid [1, 2]\n")

    def test_loses_marks_on_words_he_did_not_say(self):
        self.assertEqual(self.check("## Sheikh Two\n- He says “الصلاة باطلة قطعا” [2]\n"), "## Sheikh Two\n- He says الصلاة باطلة قطعا [2]\n")

    def test_no_verdict_without_a_source(self):
        self.assertEqual(self.check("It is void.\n\n## Sheikh One\n- Void [2]\n"), app.NOTHING_LEFT[0])

    def test_no_answer_is_left_alone(self):
        text = "I couldn't find an answer to this in the videos searched this time."
        self.assertEqual(self.check(text), text)


class WholeAnswer(unittest.TestCase):
    def test_written_from_the_minutes_around(self):
        seen = {}

        def stream(_c, _m, prompt, *_a, **_k):
            seen["prompt"] = prompt
            yield "delta", "Valid.\n\n## Sheikh One\n- Valid [1]\n"
            yield "done", ("", 0.02)
        with mock.patch.object(app, "call_claude_stream", stream), \
             mock.patch.object(app, "call_claude", lambda *_a, **_k: ("3 | (Sheikh One) valid [1]", 0.01)):
            res = app.synthesize(CTX, "q", [LINES[1], OTHER])
        self.assertIn("the stronger view is that the prayer is valid", seen["prompt"])
        self.assertNotIn("{", seen["prompt"])
        self.assertAlmostEqual(res["usd"], 0.03)
        self.assertEqual(res["cited"], [1])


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

    def test_a_check_that_runs_out_of_time_is_tried_with_less_thinking(self):
        efforts = []

        def ask(_ctx, _prompt, effort, *_a):
            efforts.append(effort)
            if effort == "medium" or not works:
                raise TimeoutError("slow")
            return self.said((1, "cut", "")), 0.01
        for works, missed in ((True, 0), (False, 1)):
            efforts.clear()
            with mock.patch.object(app, "_panel_ask", ask):
                c = app._SourceCheck(CTX, "q", mock.Mock(shown=[LINES[2], OTHER]))
                out = c.feed(self.PART, last=True)
            self.assertEqual((efforts, c.missed, "Sheikh One" in out), (["medium", "low"], missed, not works))

    def test_a_slow_check_gets_a_second_try_beside_it(self):
        for first_works in (True, False):  # the first, more careful one is used whenever it gives something
            low = threading.Event()

            def ask(_ctx, _prompt, effort, *_a):
                if effort == "low":
                    low.set()
                    return self.said((1, "cut", "")), 0.01
                self.assertTrue(low.wait(5))  # started while the first was still running
                if not first_works:
                    raise TimeoutError("slow")
                return self.said((1, "leave", "")), 0.01
            with mock.patch.object(app, "_panel_ask", ask), mock.patch.object(app, "CHECK_AGAIN", 0.05), mock.patch("builtins.print"):
                c = app._SourceCheck(CTX, "q", mock.Mock(shown=[LINES[2], OTHER]))
                out = c.feed(self.PART, last=True)
            self.assertEqual((c.missed, "Sheikh One" in out), (0, first_works))
            self.assertAlmostEqual(c.usd, 0.02 if first_works else 0.01)

    def test_searches_are_made_of_the_things_when_the_plan_has_none(self):
        things = [["جورب", "جوارب"], ["مسح", "يمسح"]]
        for given, count in ((None, 2), ("not a list", 2), (json.dumps([{"query": "socks", "arabic_terms": ["جورب"]}]), 1)):
            run, timing = [], []
            desk = mock.Mock(people={"1": "Sheikh One"}, prefer=[])
            desk.run = lambda _tool, s, _n, run=run: (run.append(s), ("", []))[1]
            with mock.patch.object(app, "call_claude_tool", lambda *_a, **_k: ({"searches": given, "things": things, "scholars": []}, 0.0)):
                found, _ = app._head_find({"anth": mock.Mock(), "settings": {"tag_model": "m"}}, "may I wipe over socks", desk, timing)
            self.assertIsNone(found)  # nothing in this archive
            self.assertEqual(len(run), count)
            self.assertTrue(all(s["arabic_terms"] for s in run))
            self.assertEqual("no searches" in timing[0][0], count == 2)

    def test_a_plan_with_english_words_only_is_asked_for_again(self):
        english, arabic = [["mask"], ["prayer"]], [["كمامة", "mask"], ["صلاة"]]
        searches = [{"query": "mask in prayer", "arabic_terms": ["كمامة"]}]
        for first, second, calls, used in ((arabic, None, 1, "كمامة"), (english, arabic, 2, "كمامة"), (english, english, 2, "(mask)"), (english, TimeoutError("slow"), 2, "(mask)")):
            asked, timing = [], []
            desk = mock.Mock(people={}, prefer=[])
            desk.run = lambda *_a: ("", [])

            def plan(*_a, first=first, second=second, asked=asked, **_k):
                asked.append(1)
                things = first if len(asked) == 1 else second
                if isinstance(things, Exception):
                    raise things
                return {"searches": searches, "things": things, "scholars": []}, 0.001
            with mock.patch.object(app, "call_claude_tool", plan):
                app._head_find({"anth": mock.Mock(), "settings": {"tag_model": "m"}}, "mask in prayer", desk, timing)
            self.assertEqual(len(asked), calls)
            self.assertIn(used, timing[0][0])
            self.assertEqual("asked twice" in timing[0][0], calls == 2)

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

    def test_a_writer_is_paid_for_a_doubtful_scholar_only_after_a_first_look(self):
        names = ["Clear", "Doubt", "Empty", "Starred"]
        pool = [{**OTHER, "chunk_id": f"v_{i}", "video_id": f"v{i}", "channel": name} for i, name in enumerate(names)]
        ctx = {**CTX, "by_video": {(c["_slug"], c["video_id"]): [c] for c in pool}}
        who = [app._head_who(ctx, c) for c in pool]
        found = {"pool": pool, "picks": {1: "words", 2: "", 3: "", 4: ""}, "close": {1}, "theirs": {k: [i] for i, k in enumerate(who, 1)}, "first": [who[3]]}
        looked, wrote = [], []

        def look(_c, _q, job, _l):
            looked.append(names[job - 1])
            return names[job - 1] != "Empty", 0.001

        def write(_c, _q, job, *_a):
            wrote.append(names[job - 1])
            return {"fit": 0, "points": []}, 0.01

        with mock.patch.object(app, "_panel_jobs", lambda _c, _d, _f, given, _o: [_Job(ns[0]) for ns in given]), \
                mock.patch.object(app, "_panel_rules", look), mock.patch.object(app, "_panel_write", write):
            text, usd = app._panel_answer(ctx, "q", mock.Mock(shown=pool), found, [])
        self.assertEqual((sorted(looked), sorted(wrote)), (["Doubt", "Empty"], ["Clear", "Doubt", "Starred"]))
        self.assertAlmostEqual(usd, 0.032)
        self.assertEqual(text, "")
        self.assertEqual(found["off"], {1, 2, 3, 4})

    def test_a_first_look_that_fails_or_is_unclear_counts_as_a_yes(self):
        job = ("One", ["lines"], {}, "[1]", True)
        ctx = {"settings": {"tag_model": "m"}, "anth": mock.Mock()}
        for reply, rules in (("WHO [1]: words | his\nFIT: 0", False), ("FIT: 2", True), ("", True), (RuntimeError("busy"), True)):
            with mock.patch.object(app, "call_claude", side_effect=[reply if isinstance(reply, Exception) else (reply, 0.001)]):
                self.assertEqual(app._panel_rules(ctx, "q", job, "")[0], rules, reply)

    def test_every_place_his_reader_picked_reaches_the_writer(self):
        pool = [{**OTHER, "chunk_id": f"v_{i}", "video_id": f"v{i}"} for i in range(9)]
        desk = mock.Mock(number={c["chunk_id"]: i for i, c in enumerate(pool, 1)}, show=lambda _k, what: str([c["chunk_id"] for c in (what[0] if isinstance(what, tuple) else what)]))
        desk.run = lambda _n, a: (None, ([next(c for c in pool if c["video_id"] == a["video_id"])], False))
        job = app._panel_jobs({"by_video": {}}, desk, {"pool": pool, "picks": {}}, [[1, 2, 3, 4, 5]], [pool[5:]])[0]
        self.assertEqual(set(job[2]), {1, 2, 3, 4, 5, 6, 7, 8})

    def test_a_starred_scholars_writer_gets_all_that_his_readers_picked(self):
        pool = [{**OTHER, "chunk_id": f"v_{i}", "video_id": f"v{i}"} for i in range(18)]
        desk = mock.Mock(number={c["chunk_id"]: i for i, c in enumerate(pool, 1)}, show=lambda *_a: "")
        desk.run = lambda _n, a: (None, ([next(c for c in pool if c["video_id"] == a["video_id"])], False))
        for first, got in ((["One"], 18), ([], 8)):
            job = app._panel_jobs({"by_video": {}}, desk, {"pool": pool, "picks": {}, "first": first}, [list(range(1, 19))], [[]])[0]
            self.assertEqual(len(job[2]), got)

    def test_a_picked_place_comes_with_the_minute_after_it(self):
        talk = {v: [{**OTHER, "chunk_id": f"{v}_{i}", "video_id": v, "timestamp": f"{i}:00", "text": f"{v} minute {i}"} for i in range(8)] for v in "abc"}
        pool = [talk[v][3] for v in "abc"]
        desk = mock.Mock(number={c["chunk_id"]: i for i, c in enumerate((c for cs in talk.values() for c in cs), 1)}, show=lambda _k, what: str([c["chunk_id"] for c in what[0]]))
        desk.run = lambda _n, a: ("read", (talk[a["video_id"]][2:8], False))
        with mock.patch.object(app, "PANEL_READS", 1):
            job = app._panel_jobs({"by_video": {}}, desk, {"pool": pool, "picks": {}}, [[1, 2, 3]], [[]])[0]
        self.assertEqual([t for t in job[2].values() if t[0] != "a"], ["b minute 3", "b minute 4", "c minute 3", "c minute 4"])

    def test_a_ruling_in_the_position_keeps_the_number_of_a_line_he_was_given(self):
        job = ("One", [], {4: "it is not allowed for you", 7: "out of need there is no harm"}, "[4]", True)
        reply = "FIT: 3\nPOSITION: Not allowed, but out of need it may be written [7, 99].\nQUOTE [4]: it is not allowed for you\nMEANING: -"
        with mock.patch.object(app, "_panel_ask", return_value=(reply, 0.01)):
            part, _ = app._panel_write(CTX, "q", job, "", {})
        self.assertEqual(part["position"], "Not allowed, but out of need it may be written [7].")
        self.assertEqual(app._panel_numbers(part), [4, 7])

    def test_the_timing_note_says_which_places_were_picked(self):
        pool = [{**OTHER, "chunk_id": f"v_{i}", "video_id": f"v{i}", "channel": name, "timestamp": "1:05"} for i, name in enumerate(("One", "Two"))]
        ctx, timing = {**CTX, "by_video": {(c["_slug"], c["video_id"]): [c] for c in pool}}, []
        found = {"pool": pool, "picks": {1: "words", 2: "words"}, "close": {1, 2}, "theirs": {}, "first": []}
        with mock.patch.object(app, "_panel_jobs", lambda _c, _d, _f, given, _o: [_Job(ns[0]) for ns in given]), \
                mock.patch.object(app, "_panel_write", return_value=({"fit": 0, "points": []}, 0.0)):
            app._panel_answer(ctx, "q", mock.Mock(shown=pool), found, timing)
        self.assertRegex(timing[-1][0], r"^picked \(.*v0@65; .*v1@65\)$")

    def seats(self, answer, first=()):
        who = [f"s{i}" for i in range(1, 21)]
        pool = [{**OTHER, "chunk_id": f"v_{i}", "video_id": f"v{i}", "channel": k} for i, k in enumerate(who)]
        desk = mock.Mock(run=lambda _n, a: (None, ([next(c for c in pool if c["video_id"] == a["video_id"])], False)))
        ctx = {"anth": mock.Mock(), "settings": {"tag_model": "claude-haiku-5-5"}}
        with mock.patch.object(app, "call_claude_tool", side_effect=answer):
            return app._panel_seats(ctx, "q", desk, {"pool": pool, "close": set(range(1, 21))}, {k: [i] for i, k in enumerate(who, 1)}, who, list(first), 12)

    def test_places_go_to_the_most_direct_and_the_starred_keep_theirs(self):
        got, usd = self.seats([({"n": [19, 17, 17, 99, 18]}, 0.01)], first=["s20"])
        self.assertEqual((got[:5], len(got), usd), (["s20", "s19", "s17", "s18", "s1"], 12, 0.01))

    def test_places_go_by_the_old_order_when_they_cant_be_chosen(self):
        with mock.patch("builtins.print"):
            self.assertEqual(self.seats(RuntimeError("busy")), ([f"s{i}" for i in range(1, 13)], 0.0))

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

    def test_an_opening_in_our_own_voice_is_told_apart_from_a_scholars(self):
        for own in ("Yes, you may, says Dr. One [1].", "Dr. One says you may [1]. It is valid, says Two [2].", "لا، هذا الكلام غير صحيح.", "يجوز لك ذلك عند الشيخ [1].", "Don't go, say One and Two [1]."):
            self.assertTrue(app._own_voice(own), own)
        for his in ("Dr. One says your prayer is valid [1].", "Scholars differ: One allows it [1], Two forbids it [2].", "يقول الشيخ ابن باز إنه لا يجوز [1].", "لابن باز في هذا قولان [1]."):
            self.assertFalse(app._own_voice(his), his)

    def test_a_ruling_in_our_own_voice_becomes_his_answer(self):
        job = ("One", [], {4: "it is not allowed for you"}, "[4]", True)
        for said, shown in (("No, it is not allowed.", "His answer: No, it is not allowed."), ("لا يجوز.", "جوابه: لا يجوز."), ("He says it is not allowed.",) * 2):
            with mock.patch.object(app, "_panel_ask", return_value=(f"FIT: 3\nPOSITION: {said}\nQUOTE [4]: it is not allowed for you\nMEANING: -", 0.01)):
                self.assertEqual(app._panel_write(CTX, "q", job, "", {})[0]["position"], shown)

    def test_an_opening_in_our_own_voice_is_asked_for_again(self):
        pool = [{**OTHER, "chunk_id": f"v_{i}", "video_id": f"v{i}", "channel": name, "timestamp": "1:05"} for i, name in enumerate(("One", "Two"))]
        ctx = {**CTX, "by_video": {(c["_slug"], c["video_id"]): [c] for c in pool}}
        found = {"pool": pool, "picks": {1: "words", 2: "words"}, "close": {1, 2}, "theirs": {}, "first": []}
        part = lambda n: {"fit": 3, "points": [], "name": f"S{n}", "position": "He says so.", "whole": "He says so.", "quote": "words", "n": n, "meaning": "-"}
        for second, opening in (("VERDICT: One says it is valid [1].\nMAIN: 1", "One says it is valid [1]."), (RuntimeError("busy"), "Yes, it is valid, says One [1].")):
            ask = mock.Mock(side_effect=[("VERDICT: Yes, it is valid, says One [1].\nMAIN: 1", 0.01), second if isinstance(second, Exception) else (second, 0.01)])
            with mock.patch.object(app, "_panel_jobs", lambda _c, _d, _f, given, _o: [_Job(ns[0]) for ns in given]), mock.patch("builtins.print"), \
                    mock.patch.object(app, "_panel_write", side_effect=[(part(1), 0.0), (part(2), 0.0)]), mock.patch.object(app, "_panel_ask", ask), \
                    mock.patch.object(app._SourceCheck, "part", lambda _s, text, also=(): (text, 0.0)):
                answer, _ = app._panel_answer(ctx, "q", mock.Mock(shown=pool), found, [])
            self.assertTrue(answer.startswith(opening), answer[:200])
            self.assertEqual(ask.call_count, 2)

    def test_no_leave_given_on_another_case_is_only_silence(self):
        text = "Asked about an old vow, he says it must be fulfilled, and he gave no permission to stop."
        self.assertEqual(app._panel_position({"position": text, "fit": 2}), "Asked about an old vow, he says it must be fulfilled.")
        self.assertEqual(app._panel_position({"position": text, "fit": 3}), text)


class Quotes(unittest.TestCase):
    """check_quotes also returns the minutes around each quote, so an assistant reads them once more."""
    ROWS = [{"ts": f"{i // 60}:{i % 60:02d}:00", "text": f"minute {i} says word{i} here"} for i in range(90)]

    def ask(self, *quotes, vid="aaaaaaaaaaa"):
        ctx = {"catalog": [("k", "Lesson", "ch", "Sheikh One", "2024", vid)]}
        with mock.patch.object(app, "full_transcript", lambda *_: self.ROWS), \
                mock.patch.object(app, "_channel_name_map", lambda *_: {}):
            return app._mcp_quotes(ctx, {"quotes": [{"video_id": vid, "quote": q} for q in quotes]}, None, None)

    def test_minutes_around_come_with_it(self):
        text, err = self.ask("minute 30 says word30")
        self.assertFalse(err)
        self.assertIn("[1] EXACT", text)
        for i in (28, 30, 32):
            self.assertIn(f"word{i} ", text)
        self.assertNotIn("word26 ", text)
        self.assertNotIn("word34 ", text)

    def test_near_quotes_share_one_stretch(self):
        text, _ = self.ask("minute 30 says word30", "minute 33 says word33", "minute 80 says word80")
        self.assertIn("Around [1], [2]:", text)
        self.assertIn("Around [3]:", text)
        self.assertEqual(text.count("word32 "), 1)

    def test_nothing_around_a_quote_that_is_not_there(self):
        text, _ = self.ask("completely different words altogether")
        self.assertIn("NOT FOUND", text)
        self.assertNotIn("Around", text)


class CopyClashes(unittest.TestCase):
    """Where two uploads of one talk are captioned with opposite rulings, check_quotes says to leave the line out."""
    ONE = "نعم اذا اراد الحاج ان يدخل في النسك فانه يجوز له ان يقول هذا اللفظ عند الاحرام ثم يلبي بعد ذلك مع الناس"
    TWO = ONE.replace("فانه يجوز", "فانه لا يجوز")
    QUOTE = "فانه يجوز له ان يقول هذا اللفظ"

    def ask(self, two=TWO, channels=None, quote=QUOTE):
        rows = {"aaaaaaaaaaa": self.ONE, "bbbbbbbbbbb": two}
        ctx = {"catalog": [("k", "Lesson", s, "Sheikh", "2024", v) for s, v in (("ch", "aaaaaaaaaaa"), ("ch2", "bbbbbbbbbbb"))],
               "copies": {"aaaaaaaaaaa": [(0, 600, 5, "bbbbbbbbbbb")]}}
        lines = lambda _c, v, *_: [{"ts": "0:01:00", "text": rows[v]}, {"ts": "0:02:00", "text": "ثم انتقل الى باب اخر"}]
        with mock.patch.object(app, "full_transcript", lines), \
                mock.patch.object(app, "_channel_name_map", lambda *_: {}):
            text, err = app._mcp_quotes(ctx, {"quotes": [{"video_id": "aaaaaaaaaaa", "quote": quote}]}, channels, None)
        self.assertFalse(err)
        return text.split("The minutes around")[0]

    def test_a_clash_is_unclear(self):
        self.assertEqual(self.ask().count("UNCLEAR"), 1)
        self.assertEqual(self.ask(quote=self.QUOTE + " ... عند الاحرام ثم يلبي").count("UNCLEAR"), 1)

    def test_silent_without_a_clash(self):
        for case in ({"two": self.ONE}, {"two": self.ONE.replace("الناس", "القوم")}, {"channels": ["ch"]}, {"quote": "ثم يلبي بعد ذلك مع الناس"}):
            self.assertNotIn("UNCLEAR", self.ask(**case), case)

    def test_which_differences_turn_a_ruling_round(self):
        turned = lambda x, y, *d: app._ruling_turned(x.split(), y.split(), *(w.split() for w in d))
        for x, y in (("المسموعه هل يجوز للانسان", "المسموعه لا يجوز للانسان"), ("فانه يلزمه القضاء", "فانه لايلزمه القضاء"),
                     ("والحديث بمجموعه ما صحيح وقد", "والحديث بمجموعهما صحيح وقد"), ("والا فلا والا فهو صحيح", "والا فلا ولا هو صحيح"), ("ينبغي له ان يحمل نفسه", "ينبغي له الا يحمل نفسه")):
            self.assertTrue(turned(x, y) and turned(y, x), x)
        for x, y in (("فانه ما يجوز له", "فانه لا يجوز له"), ("يعني لا يلزم ذلك ان", "يعني لا يلزم ذلك لا يلزم ان"),
                     ("اكثر م ما يشترط في", "اكثر مما يشترط في"), ("يجب عليه ان لا يدخلها", "يجب عليه الا يدخلها"),
                     ("تلبس بنسك انلا يحل من", "تلبس بنسك الا يحل من"), ("من الاسيله مالا ينبغي ان", "من الاسيله ما لا ينبغي ان"),
                     ("فامر مستحب لم وجود الدليل", "فامر مستحب بعدم وجود الدليل")):
            self.assertFalse(turned(x, y) or turned(y, x), x)
        self.assertTrue(turned("هذا حلال", "هذا حرام", "حلال", "حرام"))


if __name__ == "__main__":
    unittest.main()
