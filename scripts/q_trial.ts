// Trial batch of new questions, for a human to judge BEFORE anything is generated in bulk.
// Only Gemini's best free model (no fallback to weaker models). Real TNPSC past-paper questions on the same
// area are given as the pattern; a separate strict review rejects anything below TNPSC standard.
// Nothing is saved to the question bank: the result is printed as JSON (TRIAL_JSON line) for review.
import "./env";
import { supabaseAdmin } from "../lib/supabase/admin";
import { generateJSON } from "../lib/ai";

const admin = supabaseAdmin();
const AREA = process.env.TRIAL_AREA || "tamil-grammar";
const WANT = Number(process.env.TRIAL_COUNT || 20);
const L = ["அ", "ஆ", "இ", "ஈ"];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// Google's best free model is sometimes busy (503): wait and try again rather than fall back to a weaker model
async function ask<T>(o: Parameters<typeof generateJSON>[0]): Promise<{ data: T }> {
  for (let i = 1; ; i++) {
    try { return await generateJSON<T>(o); }
    catch (e) { if (i >= 8) throw e; console.log(`busy, retry ${i} in ${30 * i}s`); await sleep(30000 * i); }
  }
}

// real TNPSC questions on Tamil grammar, used as the pattern
const KW = /பிரித்|புணர்ச்சி|இலக்கணக் குறிப்பு|இலக்கணக்குறிப்பு|பகுபத|வினைமுற்று|பெயரெச்சம்|வினையெச்சம்|தொகை|எழுவாய்|பயனிலை|செயப்பாட்டு|வேர்ச்சொல்|எதிர்ச்சொல்|பிழை|மரபு|ஒலி வேறுபாடு|அளபெடை|மோனை|எதுகை|வல்லினம்|சந்திப்|விகுதி|இடைநிலை/;
const { data: pyq } = await admin.from("questions").select("stem,options,answer_index,pyq_year").eq("origin", "pyq").eq("status", "active").limit(1000);
const examples = (pyq ?? []).filter((q) => KW.test(q.stem)).slice(0, 40);
console.log(`pattern: ${examples.length} real TNPSC grammar questions`);
const exText = examples.map((q, i) => `${i + 1}. [TNPSC ${q.pyq_year}] ${q.stem}\n   (அ) ${q.options[0]}  (ஆ) ${q.options[1]}  (இ) ${q.options[2]}  (ஈ) ${q.options[3]}   விடை: (${L[q.answer_index]})`).join("\n");

type Q = { stem: string; options: string[]; answer_index: number; explanation: string; pattern: string };
const SYSTEM = `You are a senior TNPSC Group 4 question-paper setter for General Tamil (பொதுத்தமிழ்), with deep knowledge of Tamil grammar (நன்னூல், தொல்காப்பியம்) and the Tamil Nadu Samacheer textbooks (6th–10th). You write NEW questions of exactly the standard, style and difficulty of the real TNPSC questions shown — never trivia, never vague, never two possible answers.
Rules:
- Each question tests ONE real, standard grammar point that TNPSC asks (பிரித்து எழுதுதல், புணர்ச்சி விதி, இலக்கணக் குறிப்பு, பகுபத உறுப்பிலக்கணம், வேர்ச்சொல், எதிர்ச்சொல், பிழை திருத்தம், மரபுப் பிழை, ஒலி வேறுபாடு, தொடர் வகை, செய்வினை/செயப்பாட்டுவினை, எழுவாய்/பயனிலை, எதுகை/மோனை, அளபெடை, etc.).
- Use well-known textbook / standard examples whose answer is certain and agreed by all grammar books. If you are not 100% sure of the answer, do not write that question.
- Correct, standard Tamil spelling. Options must be the same kind of thing, plausible, and exactly one correct.
- Vary the patterns like the real paper; no two questions on the same word.
- explanation: 1–2 Tamil sentences giving the rule (e.g. "செம்மை + தமிழ் → ஈறுபோதல், முன்னின்ற மெய் திரிதல்").
Return JSON {"questions":[{"stem":"","options":["","","",""],"answer_index":0,"explanation":"","pattern":"short name of the pattern"}]}`;

const made: Q[] = [];
for (let round = 0; round < 3 && made.length < WANT + 8; round++) {
  const { data } = await ask<{ questions: Q[] }>({
    providers: ["gemini"],
    system: SYSTEM,
    user: `=== REAL TNPSC QUESTIONS (the standard to match) ===\n${exText}\n\n${made.length ? `=== ALREADY WRITTEN (do not repeat these words/points) ===\n${made.map((q) => q.stem).join("\n")}\n\n` : ""}Write 12 new questions.`,
    temperature: 0.7,
    maxTokens: 16000,
  });
  for (const q of data.questions ?? []) if (q?.stem && Array.isArray(q.options) && q.options.length === 4 && q.answer_index >= 0 && q.answer_index < 4) made.push(q);
  console.log(`round ${round + 1}: ${made.length} written`);
}

// strict review: answer blind first, then judge against the TNPSC standard
const kept: (Q & { review: string })[] = [], rejected: { stem: string; why: string }[] = [];
for (let b = 0; b < made.length; b += 8) {
  const batch = made.slice(b, b + 8);
  const { data } = await ask<{ reviews: { id: number; my_answer: number; standard: boolean; single_answer: boolean; spelling_ok: boolean; why: string }[] }>({
    providers: ["gemini"],
    system: `You are the chief examiner reviewing draft TNPSC General Tamil grammar questions. Be harsh. For each: first solve it yourself (my_answer, 0-3) without looking at any key; then judge: standard = true only if it matches real TNPSC quality and tests a standard grammar point (not trivia, not vague); single_answer = exactly one option is correct by standard grammar books; spelling_ok = Tamil spelling and options are correct. why: one short Tamil sentence. Return JSON {"reviews":[{"id":0,"my_answer":0,"standard":true,"single_answer":true,"spelling_ok":true,"why":""}]}`,
    user: batch.map((q, i) => `[${i}] ${q.stem}\n(0) ${q.options[0]}  (1) ${q.options[1]}  (2) ${q.options[2]}  (3) ${q.options[3]}`).join("\n\n"),
    temperature: 0,
    maxTokens: 12000,
  });
  for (const [i, q] of batch.entries()) {
    const r = (data.reviews ?? []).find((x) => Number(x.id) === i);
    const ok = r && r.standard && r.single_answer && r.spelling_ok && Number(r.my_answer) === q.answer_index;
    if (ok) kept.push({ ...q, review: r!.why ?? "" });
    else rejected.push({ stem: q.stem, why: !r ? "no review" : Number(r.my_answer) !== q.answer_index ? `reviewer answered (${L[Number(r.my_answer)] ?? "?"}), key (${L[q.answer_index]})` : r.why });
  }
}
console.log(`written ${made.length} · passed review ${kept.length} · rejected ${rejected.length}`);
for (const r of rejected) console.log(`REJECTED ${r.stem.slice(0, 80)} → ${r.why}`);
console.log("TRIAL_JSON " + JSON.stringify({ area: AREA, kept: kept.slice(0, WANT), rejected, examples: examples.length }));
