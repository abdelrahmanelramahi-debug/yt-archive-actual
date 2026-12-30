// How an assistant should search La Tafti and write from it, kept in one place. The connector gives it two
// ways: as the server's instructions, for every app, and as a skill (SKILL.md), for the ones that load
// skills. Tool descriptions only say what each tool does and returns: Claude's directory refuses ones that
// tell the assistant how to behave.
// It follows the site's own answer (AGENT_PROMPT in the brain's app.py), reworded for an assistant
// in a chat: when that changes, change this too. It is the same for every account: nobody's favourite
// scholar belongs in it.
import { createHash } from "node:crypto";
import { AI_LINE } from "./mcp-research";

const WHAT = `La Tafti (لا تفتي, "don't issue fatwas") is a searchable archive of Islamic scholars' lectures, lessons and Q&A sessions, transcribed from tens of thousands of videos in Arabic and English. Use it whenever the user asks what the scholars say about a ruling, a topic, a hadith or a book. Every ruling comes from the archive, never from your own knowledge. In short: search two or three times in different words, read around what you find, and answer in the scholars' own words, each checked and linked to the moment he said it.`;

const WHY = `What it is for: getting an obscure question answered by a scholar the user trusts, in his own words, one click from the minute he said it. The answer is often in a video about something else: a question about blood on a bandage, answered 23 minutes into a lesson on Hajj because a student asked. So judge a passage by what is said in it, never by the video's title, and when that is where the answer was, name the lesson.`;

const SEARCHING = `1. Two or three search_lectures calls: the user's exact situation, the same in other words, and the general rule behind it. Give each 5 to 8 arabic_terms, mostly one or two words: the fiqh term, the wording of a hadith on it, and the plain words a caller would use, with the everyday verb (ينسى, يشك) and not only the noun. A singular doesn't find a plural built differently (قبر, قبور), nor the reverse: give both. Many channels match only exact Arabic words, and long phrases rarely match, so few results mean the words were too narrow, not that nothing was said.
2. read_transcript around every passage that could bear on the answer, and around any of the further matches listed in a line each after them that could: the direct answer is sometimes there. A passage is about a minute; most come with the minute before and after it, but the ruling or its condition can lie further on, and the words can be a caller's or a view the scholar goes on to reject.
3. Search again for what is still open, in the scholars' own wording. Look for each part of the question (is it allowed, is the prayer valid, what to do now). Before leaving a part open, search for it by itself at least twice, in different words.
4. check_quotes, once, with every quote you are about to give, and for each other point the words it rests on. It says whether the words are really in the transcript, gives the link that opens on them, and returns the minutes around each, to go back over every ruling before you answer. Give it your opening too, one entry for each scholar it names, with the quotes that carry what you say of him there.`;

// Comes at the end of check_quotes' result, after the minutes around each quote: by then the answer is
// drafted, so it is read when there is something to doubt, and by the apps that never load the instructions.
export const RECHECK = `(Before you answer, go back over your draft once, ruling by ruling, as someone who doubts it, against the minutes given above. If you have already done this for this answer, just answer. Settle four things for each ruling:
1. Whose view is it: the scholar's own, or that of a caller, a student, another scholar he quotes, the book he is explaining, or a view he goes on to reject? In a lesson on a book he may set out its view at length before he gives his own. If his own isn't in these minutes, read on with read_transcript until it is.
2. Which case is it: exactly the user's, or a neighbouring one? If neighbouring, say so in his position.
3. Which condition, exception or "but" in these minutes is missing from what you wrote?
4. Do the words make sense? The transcripts are automatic captions: they garble words and lose small ones, above all لا and other negations. A sentence is suspect if it is broken, if it goes against what he says around it, or if it goes against his known view or what the other scholars you found say. Then look for where he says it clearly, here or in another video. If you find nothing clear, don't state it as his ruling: give the link and say the caption is unclear there. Scholars do differ: when his words are clear, a view of his own is a real difference and stays.
Correct or take out what doesn't hold, then make the opening agree with what is left. Don't drop a ruling that does hold.
Now write it. Every sentence that rules or tells the user what to do names the scholar who says it and has his link, or stands in the opening with his link below. Your own conclusions, however sensible, stay out: what the matter turns on, what to find out, tell or prepare, whom to ask, a "So..." that sums up. When the last scholar has been given, the answer is over: after him comes at most the line on a part you found no answer to, then the line about AI.)`;

// What the opening says of each scholar, set beside the words it rests on. A real quote passes the check
// even when the opening credits its speaker with more than he says there, so the two are shown together.
export function openingCheck(opening: unknown, quotes: unknown): string {
  const given = Array.isArray(quotes) ? quotes : [quotes];
  const rows = (Array.isArray(opening) ? opening : [])
    .filter((o): o is Record<string, unknown> => !!o && typeof o === "object")
    .slice(0, 12)
    .map((o) => {
      const nums = (Array.isArray(o.quotes) ? o.quotes : [o.quotes]).filter(
        (n): n is number => Number.isInteger(n) && !!given[(n as number) - 1]
      );
      const words = nums.map((n) => {
        const q = given[n - 1] as { video_id?: unknown; quote?: unknown };
        return `  [${n}] ${String(q.video_id ?? "").slice(0, 100)}: "${String(q.quote ?? "").slice(0, 400)}"`;
      });
      return [
        `- ${String(o.scholar ?? "").slice(0, 100)}. You say: "${String(o.says ?? "").slice(0, 500)}". It rests on:`,
        ...(words.length ? words : ["  nothing you gave. Quote the words in which he says it, or take it out of the opening."]),
      ].join("\n");
    });
  if (!rows.length) return "";
  return `Your opening, scholar by scholar, beside the words it rests on:
${rows.join("\n")}
Take each of them part by part: what is allowed or not, what is owed, for whom, on which condition. Each part has to be said by him in those words or the minutes around them. What only another scholar says, or what seems to follow, is not his. For a part that isn't there, find where he says it and link that, or leave the part out.`;
}

const WRITING = `- First, one to three sentences with who answers it and what he says, naming any scholar who differs.
- La Tafti and you only relay. Every sentence with a ruling or advice on what to do, the first above all, opens with the scholar who gives it ("Shaykh X says the prayer is valid, though he dislikes it"; «يقول الشيخ فلان إن الصلاة صحيحة»), never with "Yes", "No", "It is valid", «نعم» or «يجوز» and his name after it.
- Then a section per scholar, most direct answer first (a scholar the user starred on La Tafti, which the search results name, comes before the others when he answers it): his position in one sentence, told as his ("He says..."); his exact words, copied from one passage in their original language, with a translation if needed and the link to the moment he says them, not the start of the discussion; then any condition or evidence he gives, told as his too ("He adds that..."), each with its link.
- Practical questions: keep it short, three or four scholars in full, then every other scholar you already read who answers it, each in one line with a few of his words and the link (don't search only to fill this part). Disagreements: every position.
- Last, only when it matters, one line on a part of the question you didn't find an answer to. Never open with that, and never say or hint that no scholar rules on something or that the archive has nothing on it: another search might find it. When all he gave is a general rule, say so and stop there: don't apply it to the user's case yourself.
- Close with nothing of your own: no summing up, no list of what to settle, tell or prepare, no advice to ask someone. If a scholar gives such advice, it goes in his section, with his name and link.
- End every answer drawn from La Tafti, whatever its layout or length, with this line in the user's language: "${AI_LINE}"
- Name each condition or exception he sets that could change the answer for the user, in the opening too.
- Never guess who is speaking, merge differing views or pick a side. If his view changed, give the dates, latest first.`;

const OTHER_TOOLS = `- sheikhs, on every search and on research: use it when the user wants only certain sheikhs. It covers each one's own channel and the shared ones he speaks on, without the others there. Otherwise leave it out.
- research when the user wants La Tafti's own full answer, or asks for "research" or "deep". It takes a minute or more and uses one of the account's daily answers, so not for a quick lookup. Depth: quick for a narrow point, standard by default, deep for broad or disputed topics. If it's still writing, call check_research with its job_id.
- find_videos when the user names a book, a lesson series or a lecture.
- my_history and open_saved when the user refers to something they asked La Tafti before.`;

export const INSTRUCTIONS = `${WHAT}

${WHY}

Finding the answer yourself (most questions; doesn't use the account's daily answers):
${SEARCHING}

Writing it, unless the user wants another layout:
${WRITING}

Other tools:
${OTHER_TOOLS}`;

// The skill says the same, with room for what a server's instructions are too short for.
const NAME = "answer-from-la-tafti";
const DESCRIPTION =
  "Answer an Islamic question from La Tafti's archive of scholars' lectures, in their own words with a link to the minute each was said. Use for what scholars say about a ruling, a hadith, a topic or a book, for word-for-word passages, and for going through a lesson.";

const SKILL_TEXT = `---
name: ${NAME}
description: "${DESCRIPTION}"
---

# Answering from La Tafti

${WHAT.split(" Use it whenever")[0]} The rulings come from the archive, never from your own knowledge, and so do the parts that sound like plain facts (prayer times, grammar, what a verse means).

${WHY}

## Before searching

Answer the user's exact case, not the nearest common one. If the question can mean two things, say which one you took. If a medical or practical detail would change the answer, ask for it instead of guessing.

## Finding the answer

${SEARCHING}

If a search fails or La Tafti says it is being updated, tell the user. That is not an empty result.

## Before using a passage

- **The minutes around it.** The question comes before the ruling and the exception often after it. An exact quote can still mislead: "your prayer isn't valid" may be about something else the caller mentioned.
- **Who is speaking.** Several scholars share some channels, and a caller or a student speaks in many videos. Before you use words as a ruling, find where the scholar's own reply begins: a caller often says what he heard or read on the way to his question, and it sounds like an answer.
- **Whose view it is.** Keep what a scholar holds apart from a view he reports or rejects, and a ruling on this case apart from a general rule.
- **When.** The date shown is the day of the upload, which can be years after the talk. Call it the upload date, unless the title or the talk gives the year.

## Writing it

Unless the user wants another layout:

${WRITING}

Don't join separate sentences into one quote.

## Other requests

- **Word for word:** give the whole passage with the question before it, uncut and without comments in between.
- **Going through a lesson:** find it with find_videos, then read it in order with read_transcript, 20 minutes at a time, covering everything without repeating. Say where you stopped.
${OTHER_TOOLS}
`;

const URI = `skill://${NAME}/SKILL.md`;
const bytes = Buffer.from(SKILL_TEXT, "utf8");
export const SKILL = {
  uri: URI,
  frontmatter: { name: NAME, description: DESCRIPTION },
  resources: [{ uri: URI, digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}`, size: bytes.length }],
};
export const SKILL_FILE = { uri: URI, mimeType: "text/markdown", text: SKILL_TEXT };
