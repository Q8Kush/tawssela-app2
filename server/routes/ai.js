// AI Office API — owner (General Manager) only. Sensitive changes (permissions, controls, approvals, AI provider)
// require a fresh re-authentication. Every list here is read from recorded activity; nothing is simulated.
import { deskStats } from '../lib/wasupport.js';
import { startExam, resumeExam, markInterrupted, examReport, examRunning, examQuestions } from '../lib/aiexam.js';
import { trainingBank } from '../ai/trainingbank.js';
import { q, arNorm } from '../db.js';
import { HttpError, notFound, bad } from '../lib/http.js';
import { v, parse } from '../lib/validate.js';
import { requireRole, requireFreshAuth, audit } from '../lib/auth.js';
import { SECTIONS } from '../lib/sections.js';
import { limit } from '../lib/security.js';
import { EMPLOYEES, EMPLOYEE_KEYS } from '../ai/employees.js';
import { TOOLS } from '../ai/tools.js';
import { ALL_PLAYBOOKS, tick } from '../ai/worker.js';
import { parseCommand, helpText } from '../ai/ahmed.js';
import { employee, setEmployeeTools, controls, setControls, createTask, getTask, setTaskStatus, postMessage, decideApproval, cancelOpenTasks,
  performance, liveState, STATE_AR, TASK_STATUS_AR, APPROVAL_ACTION_AR, ensureEmployees } from '../ai/engine.js';
import { usage as llmUsage, setLlmEnabled, llmEnabled } from '../ai/llm.js';
import { runAgent } from '../ai/agent.js';
import { startMeeting, meetingMessage, closeMeeting, getMeeting, settle as settleMeeting } from '../ai/meetings.js';

// One conversational turn: AI first (provider chain), rules engine if no provider answers. Turns of one thread run in order.
const turnQueues = new Map();
export function chatTurn(to, text, thread) {
  const run = async () => {
    if (llmEnabled()) {
      try { const r = await runAgent({ employeeKey: to, thread, prompt: text, fast: true }); return { mode: 'ai', provider: r.provider, taskId: r.taskId }; } catch (e) {
        console.error('[ai] chat fell back to rules:', String(e.message).slice(0, 300)); // details stay in logs + «صحة النظام»
        postMessage({ thread, sender: 'system', kind: 'system', body: /all_providers_failed/.test(e.message) && /429|quota|rate/i.test(e.message)
          ? 'خدمة الذكاء الاصطناعي المجانية وصلت حدها المؤقت — ردّيت بالقواعد الآن، والذكاء يرجع تلقائياً خلال دقائق.'
          : 'الذكاء الاصطناعي ما ردّ في الوقت المحدد — ردّيت بالقواعد، والتفاصيل في «صحة النظام والطوارئ».' });
      }
    }
    const id = createTask({ title: ALL_PLAYBOOKS['agent.chat'].title({ text }), assignee: to, requestedBy: 'owner', kind: 'agent.chat', refs: { text, thread }, priority: 'high', source: 'chat' });
    for (let i = 0; i < 10; i++) if (!tick(10)) break;
    return { mode: 'rules', taskId: id };
  };
  const p = (turnQueues.get(thread) || Promise.resolve()).then(run, run);
  turnQueues.set(thread, p.catch(() => {}));
  return p;
}

const owner = requireRole('super_admin');
const J = (s, d = null) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
const toHttp = (e) => { if (e instanceof HttpError) return e; if (e.status) return new HttpError(e.status, e.ar || e.message); return e; };
const asHttp = (fn) => (ctx) => {
  try {
    const r = fn(ctx);
    return r && typeof r.then === 'function' ? r.catch((e) => { throw toHttp(e); }) : r;
  } catch (e) { throw toHttp(e); }
};
const toolInfo = (t) => ({ name: t, ar: TOOLS[t].ar, level: TOOLS[t].level, write: !!TOOLS[t].write, finance: !!TOOLS[t].finance });
const kindsFor = (key) => Object.entries(ALL_PLAYBOOKS).filter(([k]) => k.startsWith(`${key}.`) && k !== 'ahmed.command').map(([k, pb]) => ({ kind: k, title: pb.title({}) }));

function employeeCard(key) {
  const e = employee(key);
  const s = liveState(key);
  const p = performance(key, 30);
  return { key, name: e.name, title: e.title, dept: e.dept, avatar: e.avatar, color: e.color, scope: e.scope, duties: e.duties || [], status: e.status, state: s.status, stateAr: STATE_AR[s.status],
    currentTask: s.currentTask, lastActivityAt: e.lastActivityAt, tools: e.allowed.map(toolInfo), readOnly: !!e.readOnly, performance: p,
    pending: p.tasks.open, completed: p.tasks.completed, kpis: e.kpis || [], standards: e.standards || [],
    today: q.get("SELECT COUNT(*) AS n FROM ai_tasks WHERE assignee = ? AND status = 'completed' AND date(finished_at) = date('now')", key).n,
    lastDone: q.get("SELECT id, title, finished_at AS at FROM ai_tasks WHERE assignee = ? AND status = 'completed' ORDER BY finished_at DESC, id DESC LIMIT 1", key) || null };
}
const taskRow = (t) => ({ ...t, refs: J(t.refs, {}), result: J(t.result), statusAr: TASK_STATUS_AR[t.status], assigneeName: EMPLOYEES[t.assignee]?.name,
  requesterName: t.requested_by === 'owner' ? 'المدير العام' : t.requested_by === 'system' ? 'تشغيل آلي' : EMPLOYEES[t.requested_by]?.name || t.requested_by });

export function registerAi(r) {
  ensureEmployees();

  // ---------- A staff member's own AI colleague (same field as their section). Read-only: answers, never acts. ----------
  const staffAi = (ctx, to) => {
    const u = ctx.user;
    if (!u || u.role !== 'staff') throw new HttpError(403, 'المساعد الإلكتروني للموظفين — المدير العام يستعمل المكتب الإلكتروني');
    const sec = SECTIONS[u.section];
    if (!sec) throw new HttpError(403, 'حسابك ما مربوط بقسم — المدير العام يحدد قسمك من «الموظفون والصلاحيات»');
    const key = to && sec.ai.includes(to) ? to : sec.ai[0];
    return { sec, key, thread: `staff:${u.id}:${key}` };
  };
  r.get('/api/staff/assistant', requireRole('staff'), (ctx) => {
    const { sec, key, thread } = staffAi(ctx, ctx.query.to);
    return {
      section: ctx.user.section, sectionTitle: sec.title, to: key, ai: llmEnabled(),
      colleagues: sec.ai.map((k) => ({ key: k, name: EMPLOYEES[k].name, title: EMPLOYEES[k].title, avatar: EMPLOYEES[k].avatar, active: employee(k).status === 'active' })),
      messages: q.all('SELECT id, sender, kind, body, created_at FROM ai_messages WHERE thread = ? ORDER BY id DESC LIMIT 60', thread).reverse(),
    };
  });
  r.post('/api/staff/assistant', requireRole('staff'), asHttp(async (ctx) => {
    const b = parse({ to: v.str({ max: 20, optional: true }), text: v.str({ min: 1, max: 1500 }) }, ctx.body);
    const { sec, key, thread } = staffAi(ctx, b.to);
    limit(`staff-ai:${ctx.user.id}`, 40, 3600e3, 'رسائل كثيرة للمساعد خلال ساعة، حاول بعد قليل', 'Too many messages. Try later.');
    postMessage({ thread, sender: 'staff', recipient: key, body: b.text, meta: { userId: ctx.user.id } });
    if (employee(key).status !== 'active') { postMessage({ thread, sender: 'system', kind: 'system', body: `${EMPLOYEES[key].name} موقوف حالياً من المكتب الإلكتروني.` }); return { ok: true }; }
    if (!llmEnabled()) { postMessage({ thread, sender: 'system', kind: 'system', body: 'الذكاء الاصطناعي غير مفعّل الآن — المدير العام يفعّله من المكتب الإلكتروني.' }); return { ok: true }; }
    try {
      await runAgent({ staff: { name: ctx.user.name, section: sec.title }, employeeKey: key, thread, prompt: b.text, fast: true, recipient: 'staff' });
    } catch (e) {
      postMessage({ thread, sender: 'system', kind: 'system', body: /429|quota|rate/i.test(String(e.message)) ? 'خدمة الذكاء الاصطناعي وصلت حدها المؤقت — جرّب بعد دقائق.' : 'المساعد ما ردّ في الوقت المحدد — جرّب تاني.' });
    }
    return { ok: true };
  }));
  markInterrupted(); // an exam cut by a restart can be continued

  // ---------- training & exam («التدريب والامتحان») ----------
  r.get('/api/ai/training', owner, () => {
    const bank = trainingBank();
    return { bank: bank.map((e) => ({ id: e.id, emp: e.emp, empName: EMPLOYEES[e.emp]?.name, aud: e.aud, expect: e.expect, q: e.q, ans: e.ans })), examSize: examQuestions().length, running: examRunning(), last: examReport() };
  });
  r.post('/api/ai/exam', owner, asHttp(({ user, body }) => {
    const b = parse({ limit: v.int({ min: 5, max: 500, optional: true }) }, body || {});
    if (!llmEnabled()) throw bad('الذكاء الاصطناعي غير مفعّل — شغّله من «صحة النظام والطوارئ» قبل الامتحان');
    let id;
    try { id = startExam(user, { limit: b.limit || null }); } catch (e) { if (e.ar) throw bad(e.ar); throw e; }
    audit(user, 'ai.exam_started', 'ai', id, { limit: b.limit || null });
    return { id };
  }));
  r.post('/api/ai/exam/:id/resume', owner, asHttp(({ user, params }) => {
    if (!llmEnabled()) throw bad('الذكاء الاصطناعي غير مفعّل');
    let id;
    try { id = resumeExam(Number(params.id)); } catch (e) { if (e.ar) throw bad(e.ar); throw e; }
    if (!id) throw bad('الامتحان ده انتهى أو غير موجود');
    audit(user, 'ai.exam_resumed', 'ai', id, {});
    return { id };
  }));
  r.get('/api/ai/exam/:id', owner, ({ params }) => {
    const rep = examReport(Number(params.id));
    if (!rep) throw notFound('الامتحان غير موجود');
    return rep;
  });

  r.get('/api/ai/overview', owner, () => {
    const counts = q.get(`SELECT SUM(status IN ('assigned','in_progress','pending')) AS queued, SUM(status = 'waiting_info') AS waiting, SUM(status = 'waiting_approval') AS waiting_approval,
      SUM(status = 'escalated') AS escalated, SUM(status = 'failed') AS failed, SUM(status = 'completed' AND date(finished_at) = date('now')) AS completed_today FROM ai_tasks`);
    const lastReport = q.get("SELECT id, period_start, created_at FROM ai_reports WHERE kind = 'daily' ORDER BY period_start DESC LIMIT 1");
    const lastCall = q.get('SELECT MAX(created_at) AS t FROM ai_tool_calls').t;
    return {
      employees: EMPLOYEE_KEYS.map(employeeCard), counts, pendingApprovals: q.get("SELECT COUNT(*) AS n FROM ai_approvals WHERE status = 'pending'").n,
      controls: controls(), llm: llmUsage(), lastReport, mode: 'rules', desk: deskStats(7),
      health: { lastActivityAt: lastCall, deadLetters: counts.failed || 0, dbBytes: q.get('SELECT page_count * page_size AS b FROM pragma_page_count(), pragma_page_size()').b, voice: 'disabled' },
    };
  });

  // ---------- Employees ----------
  r.get('/api/ai/employees/:key', owner, ({ params }) => {
    if (!EMPLOYEES[params.key]) throw notFound('الموظف غير موجود');
    const key = params.key;
    return {
      employee: employeeCard(key), allTools: Object.keys(TOOLS).map(toolInfo), kinds: kindsFor(key),
      tasks: q.all('SELECT * FROM ai_tasks WHERE assignee = ? ORDER BY id DESC LIMIT 30', key).map(taskRow),
      calls: q.all('SELECT id, task_id, tool, level, status, error, ms, created_at FROM ai_tool_calls WHERE employee = ? ORDER BY id DESC LIMIT 40', key),
      instructions: q.all("SELECT id, version, status, body, created_at, approved_at FROM ai_knowledge WHERE doc_key = ? ORDER BY version DESC LIMIT 20", `instructions:${key}`),
    };
  });
  r.put('/api/ai/employees/:key/tools', owner, requireFreshAuth, asHttp(({ user, params, body }) => {
    const tools = body?.tools;
    if (!Array.isArray(tools) || tools.length > 40 || tools.some((t) => typeof t !== 'string' || !TOOLS[t])) throw bad('قائمة الأدوات غير صالحة');
    return { employee: employeeCard(setEmployeeTools(params.key, tools, user).key) };
  }));
  r.post('/api/ai/employees/:key/status', owner, asHttp(({ user, params, body }) => {
    if (!EMPLOYEES[params.key]) throw notFound('الموظف غير موجود');
    const b = parse({ status: v.oneOf(['active', 'suspended']) }, body);
    q.run("UPDATE ai_employees SET status = ?, updated_at = datetime('now') WHERE key = ?", b.status, params.key);
    audit(user, `ai.employee_${b.status}`, 'ai_employee', null, { employee: params.key });
    return { employee: employeeCard(params.key) };
  }));
  r.put('/api/ai/employees/:key/instructions', owner, asHttp(({ user, params, body }) => {
    if (!EMPLOYEES[params.key]) throw notFound('الموظف غير موجود');
    const b = parse({ body: v.str({ min: 1, max: 6000 }) }, body);
    const docKey = `instructions:${params.key}`;
    const ver = (q.get('SELECT MAX(version) AS v FROM ai_knowledge WHERE doc_key = ?', docKey).v || 0) + 1;
    q.run("UPDATE ai_knowledge SET status = 'archived' WHERE doc_key = ? AND status = 'approved'", docKey);
    q.run("INSERT INTO ai_knowledge(scope, title, body, version, doc_key, status, proposed_by, approved_by, approved_at) VALUES (?,?,?,?,?, 'approved', 'owner', ?, datetime('now'))", `employee:${params.key}`, `تعليمات ${EMPLOYEES[params.key].name}`, b.body, ver, docKey, user.id);
    q.run("UPDATE ai_employees SET instructions = ?, instructions_version = ? WHERE key = ?", b.body, ver, params.key);
    audit(user, 'ai.instructions_changed', 'ai_employee', null, { employee: params.key, version: ver });
    return { version: ver };
  }));

  // ---------- Tasks ----------
  r.get('/api/ai/task-kinds', owner, () => ({ kinds: Object.fromEntries(EMPLOYEE_KEYS.map((k) => [k, kindsFor(k)])) }));
  r.get('/api/ai/tasks', owner, ({ query }) => {
    const where = ['1=1'], p = [];
    if (query.status === 'open') where.push("status IN ('pending','assigned','in_progress','waiting_info','waiting_approval','under_review')");
    else if (query.status) { where.push('status = ?'); p.push(query.status); }
    if (query.assignee) { where.push('assignee = ?'); p.push(query.assignee); }
    if (query.root === '1') where.push('parent_id IS NULL');
    return { tasks: q.all(`SELECT * FROM ai_tasks WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT 200`, ...p).map(taskRow) };
  });
  r.get('/api/ai/tasks/:id', owner, ({ params }) => {
    const t = q.get('SELECT * FROM ai_tasks WHERE id = ?', Number(params.id));
    if (!t) throw notFound('المهمة غير موجودة');
    const root = t.root_id || t.id;
    return {
      task: taskRow(t), children: q.all('SELECT * FROM ai_tasks WHERE parent_id = ? ORDER BY id', t.id).map(taskRow),
      parent: t.parent_id ? taskRow(q.get('SELECT * FROM ai_tasks WHERE id = ?', t.parent_id)) : null,
      messages: q.all('SELECT * FROM ai_messages WHERE thread = ? OR task_id = ? ORDER BY id LIMIT 300', `task:${root}`, t.id),
      calls: q.all('SELECT id, employee, tool, level, args, status, error, ms, created_at FROM ai_tool_calls WHERE task_id = ? ORDER BY id', t.id),
      approvals: q.all('SELECT * FROM ai_approvals WHERE task_id = ? ORDER BY id', t.id),
      feedback: q.all('SELECT * FROM ai_feedback WHERE task_id = ? ORDER BY id', t.id),
    };
  });
  r.post('/api/ai/tasks', owner, asHttp(({ user, body }) => {
    const b = parse({ assignee: v.oneOf(EMPLOYEE_KEYS), kind: v.str({ max: 60 }), title: v.str({ max: 160, optional: true }), description: v.str({ max: 1000, optional: true }),
      priority: v.oneOf(['low', 'normal', 'high', 'urgent'], { optional: true }), refs: v.obj({}, { optional: true }), dueAt: v.str({ max: 30, optional: true }) }, body);
    if (!b.kind.startsWith(`${b.assignee}.`) || !ALL_PLAYBOOKS[b.kind] || b.kind === 'ahmed.command') throw bad('هذه المهمة ليست من اختصاص الموظف المختار');
    const refs = {};
    for (const [k, val] of Object.entries(body.refs || {})) if (/^(userId|storeId|complaintId|orderId|taskId|days|hours)$/.test(k) && Number.isInteger(Number(val)) && Number(val) > 0) refs[k] = Number(val);
    for (const k of ['from', 'to', 'date']) if (typeof body.refs?.[k] === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.refs[k])) refs[k] = body.refs[k];
    const id = createTask({ title: b.title || ALL_PLAYBOOKS[b.kind].title(refs), description: b.description || '', assignee: b.assignee, requestedBy: 'owner', kind: b.kind, refs, priority: b.priority || 'normal', dueAt: b.dueAt || null });
    audit(user, 'ai.task_assigned', 'ai_task', id, { assignee: b.assignee, kind: b.kind, refs });
    return { task: taskRow(q.get('SELECT * FROM ai_tasks WHERE id = ?', id)) };
  }));
  r.post('/api/ai/tasks/:id/cancel', owner, asHttp(({ user, params }) => {
    const t = getTask(Number(params.id));
    if (!t) throw notFound('المهمة غير موجودة');
    if (['completed', 'failed', 'cancelled'].includes(t.status)) throw bad('المهمة منتهية');
    if (t.status === 'in_progress') throw bad('المهمة قيد التنفيذ الآن، حاول بعد ثوانٍ');
    setTaskStatus(t.id, 'cancelled', { error: 'ألغاها المدير العام' });
    q.run("UPDATE ai_approvals SET status = 'expired' WHERE task_id = ? AND status = 'pending'", t.id);
    audit(user, 'ai.task_cancelled', 'ai_task', t.id, {});
    return { ok: true };
  }));
  r.post('/api/ai/tasks/:id/acknowledge', owner, asHttp(({ user, params, body }) => {
    const t = getTask(Number(params.id));
    if (!t || t.status !== 'escalated') throw bad('يمكن إقفال الأمور المُصعّدة فقط');
    const b = parse({ note: v.str({ max: 300, optional: true }) }, body || {});
    setTaskStatus(t.id, 'completed', { result: { ...(t.result || {}), ownerNote: b.note || 'اطلع المدير وتعامل معها' } });
    postMessage({ thread: `task:${t.root_id || t.id}`, taskId: t.id, sender: 'owner', kind: 'system', body: `أقفل المدير الأمر المُصعّد${b.note ? `: ${b.note}` : ''}` });
    audit(user, 'ai.escalation_closed', 'ai_task', t.id, { note: b.note });
    return { ok: true };
  }));
  r.post('/api/ai/tasks/:id/priority', owner, asHttp(({ user, params, body }) => {
    const b = parse({ priority: v.oneOf(['low', 'normal', 'high', 'urgent']) }, body);
    q.run("UPDATE ai_tasks SET priority = ?, updated_at = datetime('now') WHERE id = ?", b.priority, Number(params.id));
    audit(user, 'ai.task_priority', 'ai_task', Number(params.id), b);
    return { ok: true };
  }));
  r.post('/api/ai/tasks/:id/retry', owner, asHttp(({ user, params }) => {
    const t = getTask(Number(params.id));
    if (!t || t.status !== 'failed') throw bad('يمكن إعادة المهام الفاشلة فقط');
    q.run("UPDATE ai_tasks SET status = 'assigned', attempts = 0, error = NULL, run_after = NULL, finished_at = NULL, updated_at = datetime('now') WHERE id = ?", t.id);
    audit(user, 'ai.task_retried', 'ai_task', t.id, {});
    return { ok: true };
  }));
  r.post('/api/ai/tasks/:id/feedback', owner, asHttp(({ user, params, body }) => {
    const t = getTask(Number(params.id));
    if (!t) throw notFound('المهمة غير موجودة');
    const b = parse({ verdict: v.oneOf(['correct', 'incorrect', 'corrected']), note: v.str({ max: 500, optional: true }) }, body);
    q.run('INSERT INTO ai_feedback(task_id, employee, verdict, note, by_user) VALUES (?,?,?,?,?)', t.id, t.assignee, b.verdict, b.note || null, user.id);
    return { ok: true };
  }));

  // ---------- Chat (owner ↔ Ahmed or any employee) ----------
  r.get('/api/ai/chat', owner, ({ query }) => {
    const to = EMPLOYEES[query.to] ? query.to : 'ahmed';
    return { to, mode: 'rules', help: helpText(to === 'ahmed' ? null : to), messages: q.all('SELECT * FROM ai_messages WHERE thread = ? ORDER BY id DESC LIMIT 100', `chat:${to}`).reverse() };
  });
  r.post('/api/ai/chat', owner, asHttp(async ({ user, body, query }) => {
    const b = parse({ to: v.oneOf(EMPLOYEE_KEYS), text: v.str({ min: 1, max: 2000 }), voice: v.bool({ optional: true }) }, body);
    const thread = `chat:${b.to}`;
    if (employee(b.to).status !== 'active') throw bad(`${EMPLOYEES[b.to].name} موقوف حالياً — فعّله من صفحة الموظف`);
    postMessage({ thread, sender: 'owner', recipient: b.to, kind: b.voice ? 'voice' : 'text', body: b.text });
    audit(user, 'ai.chat', 'ai', null, { to: b.to, text: b.text.slice(0, 200) });
    const p = chatTurn(b.to, b.text, thread);
    if (query.wait === '1') { const r = await p; return { thread, ...r }; }
    return { thread, mode: llmEnabled() ? 'ai' : 'rules', pending: true };
  }));
  r.get('/api/ai/messages', owner, ({ query }) => {
    const where = ["thread LIKE 'task:%'"], p = [];
    if (query.employee) { where.push('(sender = ? OR recipient = ?)'); p.push(query.employee, query.employee); }
    return { messages: q.all(`SELECT * FROM ai_messages WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT 150`, ...p) };
  });

  // ---------- Meetings ----------
  r.get('/api/ai/meetings', owner, () => ({ meetings: q.all('SELECT * FROM ai_meetings ORDER BY id DESC LIMIT 50').map((m) => ({ ...m, participants: J(m.participants, []) })) }));
  r.post('/api/ai/meetings', owner, asHttp(async ({ user, body, query }) => {
    const b = parse({ topic: v.str({ min: 2, max: 160 }), participants: v.arr(v.oneOf(EMPLOYEE_KEYS.filter((k) => k !== 'ahmed')), { min: 1, max: 7 }) }, body);
    const m = startMeeting({ topic: b.topic, participants: b.participants, by: 'owner' });
    audit(user, 'ai.meeting_started', 'ai_meeting', m.id, { participants: b.participants });
    if (query.wait === '1') await settleMeeting(m.id);
    return { meeting: m };
  }));
  r.get('/api/ai/meetings/:id', owner, ({ params }) => {
    const m = getMeeting(Number(params.id));
    if (!m) throw notFound('الاجتماع غير موجود');
    return { meeting: m, messages: q.all('SELECT * FROM ai_messages WHERE thread = ? ORDER BY id LIMIT 500', `meeting:${m.id}`) };
  });
  r.post('/api/ai/meetings/:id/message', owner, asHttp(async ({ params, body, query }) => {
    const b = parse({ text: v.str({ min: 1, max: 2000 }), voice: v.bool({ optional: true }) }, body);
    const p = meetingMessage(Number(params.id), b.text, { voice: !!b.voice });
    if (query.wait === '1') await p;
    return { ok: true };
  }));
  r.post('/api/ai/meetings/:id/close', owner, asHttp(async ({ user, params, query }) => {
    const p = closeMeeting(Number(params.id));
    audit(user, 'ai.meeting_closed', 'ai_meeting', Number(params.id), {});
    if (query.wait === '1') await p;
    return { ok: true };
  }));

  // ---------- Approvals ----------
  r.get('/api/ai/approvals', owner, ({ query }) => ({
    approvals: q.all(`SELECT * FROM ai_approvals ${query.status ? 'WHERE status = ?' : ''} ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, id DESC LIMIT 100`, ...(query.status ? [query.status] : []))
      .map((a) => ({ ...a, evidence: J(a.evidence, []), payload: J(a.payload, {}), exec_result: J(a.exec_result), actionAr: APPROVAL_ACTION_AR[a.action] || a.action, employeeName: EMPLOYEES[a.employee]?.name })),
  }));
  r.post('/api/ai/approvals/:id/decide', owner, requireFreshAuth, asHttp(({ user, params, body }) => {
    const b = parse({ decision: v.oneOf(['approve', 'reject']), note: v.str({ max: 300, optional: true }) }, body);
    return decideApproval(Number(params.id), b.decision, user, b.note || '');
  }));

  // ---------- Reports ----------
  r.get('/api/ai/reports', owner, ({ query }) => ({
    reports: q.all(`SELECT id, kind, period_start, period_end, created_at, data FROM ai_reports ${query.kind ? 'WHERE kind = ?' : ''} ORDER BY period_start DESC LIMIT 60`, ...(query.kind ? [query.kind] : []))
      .map((x) => ({ ...x, data: J(x.data, {}) })),
  }));
  r.post('/api/ai/reports/daily', owner, asHttp(({ user }) => {
    const date = new Date().toISOString().slice(0, 10);
    const open = q.get("SELECT id FROM ai_tasks WHERE assignee = 'ahmed' AND refs LIKE '%\"kind\":\"ahmed.daily_report\"%' AND status IN ('assigned','in_progress','waiting_info')");
    if (open) return { taskId: open.id, existing: true };
    const id = createTask({ title: `التقرير التنفيذي اليومي ${date} (طلب المدير)`, assignee: 'ahmed', requestedBy: 'owner', kind: 'ahmed.daily_report', refs: { date, thread: 'chat:ahmed' }, priority: 'high' });
    audit(user, 'ai.report_requested', 'ai_task', id, {});
    tick(10);
    return { taskId: id };
  }));
  r.get('/api/ai/weekly', owner, () => {
    const rows = q.all("SELECT period_start, data FROM ai_reports WHERE kind = 'daily' AND period_start >= date('now', '-6 days') ORDER BY period_start");
    const days = rows.map((x) => ({ date: x.period_start, ...J(x.data, {}) }));
    const sum = (f) => days.reduce((s, d) => s + (f(d) || 0), 0);
    return { from: days[0]?.date || null, to: days.at(-1)?.date || null, daysCovered: days.length, missingDays: 7 - days.length,
      totals: { orders: sum((d) => d.operations?.total), delivered: sum((d) => d.operations?.delivered), late: sum((d) => d.operations?.delivered_late), ordersValue: sum((d) => d.finance?.orders_value), deliveryCharges: sum((d) => d.finance?.delivery_charges), tasksCompleted: sum((d) => d.workforce?.completed), tasksFailed: sum((d) => d.workforce?.failed) }, days };
  });

  // ---------- Audit & internal communication ----------
  r.get('/api/ai/audit', owner, ({ query }) => {
    const where = ['1=1'], p = [];
    if (query.employee) { where.push('employee = ?'); p.push(query.employee); }
    if (query.status) { where.push('status = ?'); p.push(query.status); }
    if (query.q) { where.push('tool LIKE ?'); p.push(`%${arNorm(query.q)}%`); }
    return { calls: q.all(`SELECT * FROM ai_tool_calls WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT 300`, ...p).map((c) => ({ ...c, args: J(c.args, {}), toolAr: TOOLS[c.tool]?.ar || c.tool })) };
  });

  // ---------- Knowledge base (versioned; only owner-approved entries are official) ----------
  r.get('/api/ai/knowledge', owner, () => ({ docs: q.all("SELECT * FROM ai_knowledge WHERE doc_key NOT LIKE 'instructions:%' ORDER BY doc_key, version DESC LIMIT 300") }));
  r.post('/api/ai/knowledge', owner, asHttp(({ user, body }) => {
    const b = parse({ title: v.str({ min: 2, max: 120 }), body: v.str({ min: 2, max: 8000 }), scope: v.oneOf(['all', ...EMPLOYEE_KEYS.map((k) => `employee:${k}`)], { optional: true }), docKey: v.str({ max: 80, optional: true }) }, body);
    const docKey = b.docKey && /^kb:[a-z0-9-]+$/.test(b.docKey) ? b.docKey : `kb:${Date.now().toString(36)}`;
    const ver = (q.get('SELECT MAX(version) AS v FROM ai_knowledge WHERE doc_key = ?', docKey).v || 0) + 1;
    q.run("UPDATE ai_knowledge SET status = 'archived' WHERE doc_key = ? AND status = 'approved'", docKey);
    const id = Number(q.run("INSERT INTO ai_knowledge(scope, title, body, version, doc_key, status, proposed_by, approved_by, approved_at) VALUES (?,?,?,?,?, 'approved', 'owner', ?, datetime('now'))", b.scope || 'all', b.title, b.body, ver, docKey, user.id).lastInsertRowid);
    audit(user, 'ai.knowledge_saved', 'ai_knowledge', id, { docKey, version: ver });
    return { id, docKey, version: ver };
  }));
  r.post('/api/ai/knowledge/:id/restore', owner, asHttp(({ user, params }) => {
    const k = q.get('SELECT * FROM ai_knowledge WHERE id = ?', Number(params.id));
    if (!k) throw notFound('غير موجود');
    q.run("UPDATE ai_knowledge SET status = 'archived' WHERE doc_key = ? AND status = 'approved'", k.doc_key);
    q.run("UPDATE ai_knowledge SET status = 'approved', approved_by = ?, approved_at = datetime('now') WHERE id = ?", user.id, k.id);
    if (k.doc_key.startsWith('instructions:')) q.run('UPDATE ai_employees SET instructions = ?, instructions_version = ? WHERE key = ?', k.body, k.version, k.doc_key.slice(13));
    audit(user, 'ai.knowledge_restored', 'ai_knowledge', k.id, { docKey: k.doc_key, version: k.version });
    return { ok: true };
  }));

  // ---------- Controls & emergency ----------
  r.get('/api/ai/controls', owner, () => ({ controls: controls(), llm: llmUsage() }));
  r.put('/api/ai/controls', owner, requireFreshAuth, asHttp(({ user, body }) => {
    const b = parse({ readOnly: v.bool({ optional: true }), writesSuspended: v.bool({ optional: true }), financeSuspended: v.bool({ optional: true }), automation: v.bool({ optional: true }),
      rules: v.obj({ courier_review: v.bool({ optional: true }), store_review: v.bool({ optional: true }), complaint_triage: v.bool({ optional: true }), finance_scan: v.bool({ optional: true }), daily_report: v.bool({ optional: true }), reg_fee_followup: v.bool({ optional: true }), payments_followup: v.bool({ optional: true }), ads_followup: v.bool({ optional: true }), risk_scan: v.bool({ optional: true }), store_performance: v.bool({ optional: true }) }, { optional: true }) }, body);
    const patch = Object.fromEntries(Object.entries(b).filter(([, x]) => x !== null && x !== undefined));
    if (patch.rules) patch.rules = Object.fromEntries(Object.entries(patch.rules).filter(([, x]) => x !== null && x !== undefined));
    return { controls: setControls(patch, user) };
  }));
  // Emergency stop is deliberately one tap without re-authentication: stopping must never be slower than acting.
  r.post('/api/ai/emergency', owner, asHttp(({ user, body }) => {
    const b = parse({ action: v.oneOf(['readonly', 'stop_finance', 'cancel_pending']) }, body);
    if (b.action === 'readonly') return { controls: setControls({ readOnly: true, automation: false }, user) };
    if (b.action === 'stop_finance') return { controls: setControls({ financeSuspended: true }, user) };
    return { cancelled: cancelOpenTasks(user), controls: controls() };
  }));
  r.post('/api/ai/llm', owner, requireFreshAuth, asHttp(({ user, body }) => {
    const b = parse({ enabled: v.bool() }, body);
    setLlmEnabled(b.enabled);
    audit(user, b.enabled ? 'ai.llm_enabled' : 'ai.llm_disabled', 'ai', null, {});
    return { llm: llmUsage() };
  }));
}
