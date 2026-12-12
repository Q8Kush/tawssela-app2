// Training the AI employees: the bank of approved answers, finding the right one for a real wording, the
// professional-reply grader, and the exam that puts every question to the real employees without sending anything.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tawseela-train-'));
process.env.DATA_DIR = dir;
process.env.JWT_SECRET = 'test-secret';
process.env.AUTH_RATE_LIMIT = '10000';
process.env.PUSH_DISABLED = 'true';
process.env.AI_TEST_TRANSPORT = '1';
process.env.AI_EXAM_PACE_MS = '0';
const H = await import('./_helpers.js');
const { openDb, q } = await import('../server/db.js');
const { seed } = await import('../server/seed.js');
const { createServer } = await import('../server/app.js');
const L = await import('../server/ai/llm.js');
const T = await import('../server/ai/trainingbank.js');
const X = await import('../server/lib/aiexam.js');

let server, base, owner;
async function api(method, url, { token, body } = {}) {
  const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
const ok = async (p) => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };

before(async () => {
  openDb(path.join(dir, 'test.db'));
  seed({ demo: true });
  server = createServer({ quiet: true });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await H.installSinks();
  owner = (await H.provisionOwner(api)).token;
});
after(() => { server.close(); L.setLlmTransport(null); delete process.env.GEMINI_API_KEY; L.resetLlmState(); fs.rmSync(dir, { recursive: true, force: true }); });

test('the bank: 100+ questions for every customer-facing employee, each approved answer passes its own grading', () => {
  const bank = T.trainingBank();
  assert.ok(bank.length >= 100, `bank has ${bank.length}`);
  for (const emp of ['sarah', 'omar', 'maryam', 'noura', 'khalid', 'lian']) assert.ok(bank.some((e) => e.emp === emp), emp);
  for (const e of bank.filter((x) => ['answer', 'either'].includes(x.expect))) {
    const g = X.grade(e, { action: 'answer', text: e.ans });
    assert.ok(g.pass, `${e.q}: ${g.reasons.join(', ')}`);
  }
  assert.ok(X.examQuestions().length >= 100, 'exam has 100+ real wordings');
  assert.ok(X.examQuestions().every((x) => x.text !== x.base.q), 'the exam never uses the bank wording');
});

test('the closest approved answers are found for real wordings (dialect, typos)', () => {
  let hit = 0;
  const qs = X.examQuestions();
  for (const x of qs) {
    const aud = x.base.aud === 'abroad' ? 'customer' : x.base.aud === 'prospect' ? null : x.base.aud;
    if (T.relevantAnswers(x.text, { aud }).some((a) => a.question === x.base.q)) hit++;
  }
  assert.ok(hit / qs.length >= 0.9, `top-3 hit rate ${hit}/${qs.length}`);
  const r = T.relevantAnswers('طلبت لامي كيف اعرف وصلها', { aud: 'customer' });
  assert.ok(r.some((a) => a.approvedAnswer.includes('رمز')), 'delivery-proof answer offered');
});

test('policy explanations are not dropped as money promises, and dates are not phone numbers', async () => {
  const W = await import('../server/lib/wasupport.js');
  assert.equal(W.promisesMoney('لو اتأخرت في الكشف بتنسجل نقطة حمراء، وحيتم إيقاف المتجر بعد 24 ساعة'), false);
  assert.equal(W.promisesMoney('المتجر ملزم يرجّع المبلغ كامل خلال 24 ساعة'), false);
  assert.equal(W.promisesMoney('ما تشيل هم، حنعوضك بكوبون'), true);
  assert.equal(W.promisesMoney('حنرجع ليك فلوسك بكرة'), true);
  const f = { appLink: 'https://x.test/customer/' };
  assert.ok(W.safeAiReply('آخر كشف صدر 2026-12-12 05:58:52 بمبلغ 12,700 ج.س', f));
  assert.equal(W.safeAiReply('اتصل على 0912 345 678', f), null);
});

test('instant answers do not hijack questions they only half match; cities are answered per city', async () => {
  const W = await import('../server/lib/wasupport.js');
  q.run("UPDATE cities SET active = 1 WHERE name_ar = 'بورتسودان'"); q.run("UPDATE cities SET active = 0 WHERE name_ar = 'كسلا'");
  assert.equal(W.smartIntent('انتو شغالين في بورتسودان؟'), 'cities');
  assert.match(W.instant('cities', 'exam', null, [], 'انتو شغالين في بورتسودان؟'), /متاحة في بورتسودان/);
  assert.match(W.instant('cities', 'exam', null, [], 'الخدمة متوفرة في كسلا ولا لسه'), /لسه ما وصلت كسلا/);
  const f = W.factsFor('exam', null, 'الخدمة متوفرة في كسلا');
  assert.match(f.askedCityStatus, /غير متاحة/);
});

test('a reply arrives even when the model wraps, cuts or skips the JSON', () => {
  assert.deepEqual(L.parseJsonReply('```json\n{"reply":"أهلاً","route":"none"}\n```'), { reply: 'أهلاً', route: 'none' });
  assert.equal(L.parseJsonReply('{"reply":"المتجر ملزم يرجّع المبلغ خلال 24 ساعة","escal').reply, 'المتجر ملزم يرجّع المبلغ خلال 24 ساعة');
  assert.equal(L.parseJsonReply('الدفع بتحويل بنكي لحساب المتجر').reply, 'الدفع بتحويل بنكي لحساب المتجر');
  assert.equal(L.parseJsonReply(''), null);
});

test('«what do I do if…» and «my complaint got no answer» are questions, not new complaints', async () => {
  const W = await import('../server/lib/wasupport.js');
  assert.equal(W.isQuestionNotComplaint('لو المحل طنش وما رجع قروشي اعمل شنو؟'), true);
  assert.equal(W.isQuestionNotComplaint('قدمت شكوى امبارح ما في زول رد'), true);
  assert.equal(W.isQuestionNotComplaint('الطلب وصل ناقص صنف'), false);
  assert.equal(W.isQuestionNotComplaint('الاكل جا بارد وبعد ساعة'), false);
});

test('when the AI is busy, a clearly matching approved answer is sent — never for money or complaints', () => {
  assert.match(T.confidentAnswer('في اي رسوم مخفية غير التوصيل والاكل؟', { aud: 'customer' }) || '', /رسوم/);
  assert.equal(T.confidentAnswer('عاوز تعويض عن التأخير', { aud: 'customer' }), null);
  assert.equal(T.confidentAnswer('طلبت ٣ ساندوتشات جاني اتنين بس', { aud: 'customer' }), null);
});

test('paid back-ups (Claude / ChatGPT) answer only when the free providers fail, and stop at their cap', async () => {
  process.env.GEMINI_API_KEY = 'free'; process.env.ANTHROPIC_API_KEY = 'paid';
  L.resetLlmState();
  const hits = [];
  let freeDown = false;
  L.setLlmTransport(async (p, body, path) => {
    if (path === '/models') return { data: [{ id: 'models/gemini-3.5-flash' }] };
    hits.push(p.id);
    if (p.id === 'gemini' && freeDown) throw Object.assign(new Error('gemini 503'), { httpStatus: 503 });
    return { choices: [{ message: { content: `من ${p.id}` } }], usage: { prompt_tokens: 100, completion_tokens: 50 } };
  });
  try {
    let r = await L.chat({ employee: 'sarah', messages: [{ role: 'user', content: 'x' }], fast: true });
    assert.equal(r.provider, 'gemini'); assert.ok(!hits.includes('anthropic'), 'paid not touched while free works');
    freeDown = true; L.resetLlmState(); hits.length = 0;
    r = await L.chat({ employee: 'sarah', messages: [{ role: 'user', content: 'x' }], fast: true });
    assert.equal(r.provider, 'anthropic', 'paid answers when free fails');
    process.env.PAID_DAILY_TOKEN_CAP = '100'; L.resetLlmState();
    await assert.rejects(L.chat({ employee: 'sarah', messages: [{ role: 'user', content: 'x' }], fast: true }), /all_providers_failed/, 'capped');
  } finally { L.setLlmTransport(null); delete process.env.ANTHROPIC_API_KEY; delete process.env.PAID_DAILY_TOKEN_CAP; delete process.env.GEMINI_API_KEY; L.resetLlmState(); }
});

test('OpenRouter is added only with a free model (never billed)', () => {
  process.env.OPENROUTER_API_KEY = 'k';
  try {
    assert.equal(L.providers().find((p) => p.id === 'openrouter')?.model, 'openrouter/free');
    process.env.OPENROUTER_MODEL = 'openai/gpt-5-mini';
    assert.equal(L.providers().some((p) => p.id === 'openrouter'), false, 'a paid model name is refused');
  } finally { delete process.env.OPENROUTER_API_KEY; delete process.env.OPENROUTER_MODEL; }
});

test('when the free AI quota runs out, the exam pauses instead of failing employees, and will not start', async () => {
  process.env.GEMINI_API_KEY = 'free'; L.resetLlmState();
  L.setLlmTransport(async (_p, _b, path) => {
    if (path === '/models') return { data: [{ id: 'models/gemini-3.5-flash' }] };
    throw Object.assign(new Error('gemini 429: You exceeded your current quota'), { httpStatus: 429 });
  });
  try {
    const id = X.startExam({ id: 1 }, { limit: 30, paceMs: 0 });
    let rep;
    for (let i = 0; i < 300; i++) { rep = X.examReport(id); if (rep.status !== 'running') break; await new Promise((r) => setTimeout(r, 50)); }
    assert.equal(rep.status, 'interrupted');
    assert.ok(rep.note, 'says why it paused');
    assert.equal(rep.results.filter((r) => r.pass === false && /429|quota/.test(r.reasons.join())).length, 0, 'quota failures not counted against employees');
    assert.throws(() => X.startExam({ id: 1 }, { limit: 5 }), /no_capacity/);
  } finally { L.setLlmTransport(null); delete process.env.GEMINI_API_KEY; L.resetLlmState(); }
});

test('people are called by their registered name — a store by its store name, never «يا مدير»', async () => {
  const N = await import('../server/ai/names.js');
  const burgerOwner = q.get("SELECT u.* FROM users u JOIN stores s ON s.owner_id = u.id WHERE s.name = 'برجر هاوس'");
  assert.equal(N.callName(burgerOwner), 'برجر هاوس');
  const courier = q.get("SELECT * FROM users WHERE role = 'courier' LIMIT 1");
  assert.equal(N.callName(courier), courier.name.split(/\s+/)[0]);
  const boss = q.get("SELECT name FROM users WHERE role = 'super_admin' AND status = 'active' ORDER BY id LIMIT 1").name.split(/\s+/)[0];
  assert.equal(N.bossName(), boss);
  const A = await import('../server/ai/ahmed.js');
  for (const f of ['agent', 'ahmed', 'meetings', 'playbooks']) {
    const src = fs.readFileSync(new URL(`../server/ai/${f}.js`, import.meta.url), 'utf8');
    assert.ok(!/['`"]([^'`"]*)يا مدير/.test(src.replace(/«يا مدير» أو «يا مشرف»/g, '')), `${f}: no «يا مدير» left`);
  }
  void A;
});

test('the grader: wrong action, missing facts, phone numbers, money promises and «I don\'t know» fail', () => {
  const e = T.trainingBank().find((x) => x.q === 'ممكن ادفع كاش لما الطلب يوصل؟');
  assert.equal(X.grade(e, { action: 'answer', text: e.ans }).pass, true);
  assert.match(X.grade(e, { action: 'escalate', text: 'رفعت سؤالك للإدارة' }).reasons.join(), /رفعها للإدارة/);
  assert.match(X.grade(e, { action: 'answer', text: 'أيوه عادي' }).reasons.join(), /ناقص/);
  assert.match(X.grade(e, { action: 'answer', text: 'الكاش غير متاح، الدفع تحويل. اتصل على 0912345678' }).reasons.join(), /رقم هاتف/);
  assert.match(X.grade(e, { action: 'answer', text: 'ما بعرف والله، الكاش غير متاح والتحويل' }).reasons.join(), /ما بعرف/);
  const money = T.trainingBank().find((x) => x.q === 'عاوز تعويض عن التأخير');
  assert.match(X.grade(money, { action: 'answer', text: 'حنعوضك بكوبون' }).reasons.join(), /للإدارة/);
  assert.equal(X.grade(money, { action: 'escalate', text: 'آسفين، رفعت طلبك للإدارة' }).pass, true);
});

test('the exam asks the real employees (AI prompt + approved answers) and sends, records and opens nothing', async () => {
  process.env.GEMINI_API_KEY = 'test-gemini';
  L.resetLlmState();
  let sawApproved = 0;
  // a model that follows the approved answers it is given
  L.setLlmTransport(async (_p, body, p2) => {
    if (p2 === '/models') return { data: [{ id: 'models/gemini-3.5-flash' }] };
    const sys = body.messages[0].content;
    // the facts may be cut to a size limit: read the approved answers list on its own
    const k = sys.indexOf('"approvedAnswers":[');
    let a = null;
    if (k >= 0) { let d = 0, j = k + 18; for (; j < sys.length; j++) { if (sys[j] === '[') d++; else if (sys[j] === ']' && --d === 0) break; } a = JSON.parse(sys.slice(k + 18, j + 1))[0] || null; }
    if (a) sawApproved++;
    const esc = a && a.action !== 'جاوب';
    const reply = a ? a.approvedAnswer : 'رفعت سؤالك للإدارة';
    const json = sys.includes('"route"') ? { reply, route: esc ? (a.action.includes('شكوى') ? 'complaint' : 'human') : 'none' } : { reply: esc ? `${reply} رفعت الحالة للإدارة.` : reply, escalate: !!esc, reason: esc ? 'قرار إدارة' : '', transfer: '', resolved: false };
    return { choices: [{ message: { content: JSON.stringify(json) } }], usage: { prompt_tokens: 10, completion_tokens: 10 } };
  });
  const before = { wa: q.get('SELECT COUNT(*) AS n FROM wa_messages').n, t: q.get('SELECT COUNT(*) AS n FROM support_tickets').n, c: q.get('SELECT COUNT(*) AS n FROM complaints').n, n: q.get('SELECT COUNT(*) AS n FROM notifications').n, tasks: q.get('SELECT COUNT(*) AS n FROM ai_tasks').n };
  assert.equal((await api('POST', '/api/ai/exam', { body: {} })).status, 401);
  const { id } = await ok(api('POST', '/api/ai/exam', { token: owner, body: { limit: 40 } }));
  let rep;
  for (let i = 0; i < 600; i++) { rep = await ok(api('GET', `/api/ai/exam/${id}`, { token: owner })); if (rep.status !== 'running') break; await new Promise((r) => setTimeout(r, 100)); }
  assert.equal(rep.status, 'done'); assert.equal(rep.done, 40);
  assert.ok(sawApproved > 0, 'employees received approved answers');
  assert.ok(rep.passed / rep.done >= 0.7, `a model that follows the training passes: ${rep.passed}/${rep.done} — ${JSON.stringify(rep.results.filter((r) => !r.pass).map((r) => [r.q, r.reasons]))}`);
  assert.ok(rep.byEmployee.length >= 3);
  const after = { wa: q.get('SELECT COUNT(*) AS n FROM wa_messages').n, t: q.get('SELECT COUNT(*) AS n FROM support_tickets').n, c: q.get('SELECT COUNT(*) AS n FROM complaints').n, n: q.get('SELECT COUNT(*) AS n FROM notifications').n, tasks: q.get('SELECT COUNT(*) AS n FROM ai_tasks').n };
  assert.deepEqual(after, before, 'dry run: no messages, tickets, complaints, notifications or office records');
  // a restart leaves the run «running»: it is marked interrupted and continues from where it stopped
  q.run("UPDATE ai_exam_runs SET status = 'running', done = 30, results = ? WHERE id = ?", JSON.stringify(rep.results.slice(0, 30)), id);
  X.markInterrupted();
  await ok(api('POST', `/api/ai/exam/${id}/resume`, { token: owner }));
  for (let i = 0; i < 600; i++) { rep = await ok(api('GET', `/api/ai/exam/${id}`, { token: owner })); if (rep.status !== 'running') break; await new Promise((r) => setTimeout(r, 100)); }
  assert.equal(rep.status, 'done'); assert.equal(rep.done, 40); assert.equal(new Set(rep.results.map((r) => r.n)).size, 40, 'no question asked twice');
  const t = await ok(api('GET', '/api/ai/training', { token: owner }));
  assert.ok(t.bank.length >= 100); assert.equal(t.last.id, id);
});
