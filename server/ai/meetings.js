// Meetings: a shared room (thread "meeting:<id>") between the General Manager, Ahmed (moderator) and chosen employees.
// With AI available, each participant speaks from their own data and tools; otherwise each participant presents their
// rules-based department summary and Ahmed records the minutes. Every statement is stored in ai_messages.
import { bossName } from './names.js';
import { q } from '../db.js';
import { EMPLOYEES, EMPLOYEE_KEYS } from './employees.js';
import { postMessage, createTask, getTask, employee } from './engine.js';
import { llmEnabled } from './llm.js';
import { arNorm } from '../db.js';

const OVERVIEW = {
  khalid: 'khalid.performance', noura: 'noura.pending_overview', omar: 'omar.open_disputes', maryam: 'maryam.finance_report',
  sarah: 'sarah.complaints_summary', youssef: 'youssef.audit_period', lian: 'lian.growth_report',
  hind: 'hind.risk_scan', sami: 'sami.performance_report',
};
const queues = new Map(); // per-meeting promise chain keeps speakers in order
const enqueue = (id, fn) => { const p = (queues.get(id) || Promise.resolve()).then(fn).catch((e) => console.error('[ai] meeting', e.message)); queues.set(id, p); return p; };

export function getMeeting(id) {
  const m = q.get('SELECT * FROM ai_meetings WHERE id = ?', id);
  return m ? { ...m, participants: JSON.parse(m.participants) } : null;
}
const say = (m, sender, body, meta = {}) => postMessage({ thread: `meeting:${m.id}`, sender, recipient: null, kind: 'text', body, meta });

/** Run a participant's rules overview synchronously and return its summary. */
async function rulesUpdate(key) {
  const { tick } = await import('./worker.js');
  const kind = OVERVIEW[key];
  if (!kind) return null;
  const id = createTask({ title: `ملخص للاجتماع`, assignee: key, requestedBy: 'owner', kind, refs: {}, source: 'meeting' });
  for (let i = 0; i < 8; i++) if (!tick(10)) break;
  const t = getTask(id);
  return t.result?.summary || t.error || 'ما قدرت أجهز الملخص.';
}

async function speak(m, key, prompt) {
  if (employee(key)?.status !== 'active') { say(m, 'system', `${EMPLOYEES[key].name} موقوف ولم يشارك.`); return; }
  if (llmEnabled()) {
    try {
      const { runAgent } = await import('./agent.js');
      const r = await runAgent({ employeeKey: key, thread: `meeting:${m.id}`, prompt, depth: 1, meetingId: m.id, meetingParticipants: ['ahmed', ...m.participants], topic: m.topic, recipient: null });
      if (r.mode !== 'error') return;
    } catch { /* fall through to rules */ }
  }
  const s = key === 'ahmed' ? null : await rulesUpdate(key);
  if (s) say(m, key, s, { mode: 'rules' });
}

export function startMeeting({ topic, participants, by = 'owner' }) {
  const parts = [...new Set(participants)].filter((k) => EMPLOYEES[k] && k !== 'ahmed');
  const id = Number(q.run('INSERT INTO ai_meetings(topic, participants, created_by) VALUES (?,?,?)', topic, JSON.stringify(parts), by).lastInsertRowid);
  const m = getMeeting(id);
  postMessage({ thread: `meeting:${id}`, sender: 'system', kind: 'system', body: `بدأ الاجتماع: «${topic}» — الحضور: المدير العام، أحمد، ${parts.map((k) => EMPLOYEES[k].name).join('، ')}` });
  enqueue(id, async () => {
    let opened = false;
    if (llmEnabled()) {
      const { runAgent } = await import('./agent.js');
      const r = await runAgent({ employeeKey: 'ahmed', thread: `meeting:${id}`, prompt: `افتتح الاجتماع باختصار: رحّب بالمدير والحضور، واعرض جدول أعمال قصير حول «${topic}». لا تستدعِ الزملاء الآن — كل واحد حيتكلم بدوره.`, depth: 1, meetingId: id, meetingParticipants: ['ahmed', ...parts], topic, recipient: null }).catch(() => ({ mode: 'error' }));
      opened = r.mode !== 'error';
    }
    if (!opened) say(m, 'ahmed', `أهلاً يا ${bossName()}. بنبدأ الاجتماع حول «${topic}». كل زميل حيعرض ملخص قسمه من البيانات الحالية، وبعدها بلخّص النقاط.`, { mode: 'rules' });
    for (const k of parts) await speak(m, k, `اعرض في الاجتماع ملخص قسمك المتعلق بموضوع «${topic}» من البيانات الفعلية (استخدم أدواتك)، واقترح نقطة أو نقطتين للنقاش.`);
    await summarize(m, false);
  });
  return m;
}

async function summarize(m, final) {
  const rows = q.all("SELECT sender, body FROM ai_messages WHERE thread = ? AND kind <> 'system' ORDER BY id", `meeting:${m.id}`);
  if (llmEnabled()) {
    try {
      const { runAgent } = await import('./agent.js');
      const r = await runAgent({ employeeKey: 'ahmed', thread: `meeting:${m.id}`, prompt: final ? 'اختم الاجتماع: اكتب محضراً مختصراً (أهم النقاط، القرارات المطلوبة من المدير، والمهام المقترحة مع المسؤول). لا تقل إن شيئاً نُفّذ إلا إذا أكدته الأدوات.' : 'لخّص ما قيل في نقاط قصيرة واسأل المدير عن توجيهاته.', depth: 1, meetingId: m.id, meetingParticipants: ['ahmed', ...m.participants], topic: m.topic, recipient: null });
      if (r.mode !== 'error') { if (final) q.run('UPDATE ai_meetings SET summary = ? WHERE id = ?', r.text, m.id); return; }
    } catch { /* rules */ }
  }
  const points = rows.filter((r) => r.sender !== 'owner' && r.sender !== 'ahmed').map((r) => `• ${EMPLOYEES[r.sender]?.name || r.sender}: ${r.body.split('\n')[0].slice(0, 220)}`);
  const text = `${final ? '📝 محضر الاجتماع' : 'ملخص ما عُرض'} — «${m.topic}»:\n${points.join('\n') || '• لا توجد مداخلات.'}\n${final ? 'القرارات المطلوبة منك تجدها في «الموافقات» و«المهام المُصعّدة».' : `يا ${bossName()}، شنو توجيهاتك؟ اكتب سؤالك أو اذكر اسم الزميل اللي عاوزه يرد.`}\n(تنفيذ آلي بقواعد — الذكاء الاصطناعي غير متاح الآن)`;
  say(m, 'ahmed', text, { mode: 'rules' });
  if (final) q.run('UPDATE ai_meetings SET summary = ? WHERE id = ?', text, m.id);
}

/** The owner speaks in the meeting. Named participants answer; otherwise Ahmed moderates (and may consult others). */
export function meetingMessage(id, text, { voice = false } = {}) {
  const m = getMeeting(id);
  if (!m || m.status !== 'open') throw Object.assign(new Error('closed'), { status: 409, ar: 'الاجتماع مقفول' });
  postMessage({ thread: `meeting:${id}`, sender: 'owner', kind: voice ? 'voice' : 'text', body: text });
  const t = arNorm(text);
  const named = m.participants.filter((k) => t.includes(arNorm(EMPLOYEES[k].name)));
  return enqueue(id, async () => {
    if (llmEnabled()) {
      if (named.length) { for (const k of named) await speak(m, k, null); return; }
      await speak(m, 'ahmed', null);
      return;
    }
    // Rules: named employees re-present their data; otherwise Ahmed routes by topic or asks whom to involve.
    const { parseCommand } = await import('./ahmed.js');
    const targets = named.length ? named : [...new Set(parseCommand(text).intents.map((i) => i.who).filter((w) => m.participants.includes(w)))];
    if (!targets.length) { say(m, 'ahmed', `سجلت ملاحظتك يا ${bossName()}. حدد اسم الزميل اللي عاوزه يرد (${m.participants.map((k) => EMPLOYEES[k].name).join('، ')})، أو اطلب مني أقفل الاجتماع بالمحضر.\n(تنفيذ آلي بقواعد — الذكاء الاصطناعي غير متاح الآن)`, { mode: 'rules' }); return; }
    for (const k of targets) await speak(m, k, text);
  });
}

export function closeMeeting(id) {
  const m = getMeeting(id);
  if (!m || m.status !== 'open') throw Object.assign(new Error('closed'), { status: 409, ar: 'الاجتماع مقفول' });
  q.run("UPDATE ai_meetings SET status = 'closed', closed_at = datetime('now') WHERE id = ?", id);
  return enqueue(id, () => summarize(m, true));
}
/** Wait until queued speakers of a meeting are done (tests / API callers that want the result). */
export const settle = (id) => queues.get(id) || Promise.resolve();
export { EMPLOYEE_KEYS };
