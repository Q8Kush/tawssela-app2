// TAWSEELA AI Operations Engine: the only door between AI employees and the platform.
// Identity comes from the task record (never from model or user text); every call is permission-checked, validated,
// rate-limited, idempotent, and written to ai_tool_calls. Level-3 tools only create owner approval requests.
import crypto from 'node:crypto';
import { q, tx, getSetting, setSetting } from '../db.js';
import { parse } from '../lib/validate.js';
import { audit } from '../lib/auth.js';
import { notify, publish } from '../lib/events.js';
import { approveStore, decideStore, decideCourier } from '../lib/partners.js';
import { EMPLOYEES, EMPLOYEE_KEYS, DELEGATION, LIMITS } from './employees.js';
import { TOOLS } from './tools.js';

// ---------------- Controls (emergency switches) ----------------
// Staged rollout: a fresh install starts in read-only monitoring with automatic triggers off; the owner enables more.
const DEFAULT_CONTROLS = {
  readOnly: true, // whole workforce in monitoring mode: no writes, no proposals
  writesSuspended: false, // block every write tool
  financeSuspended: false, // block finance-related tools and money-bearing proposals
  automation: false, // event-driven tasks
  rules: { courier_review: true, store_review: true, complaint_triage: true, finance_scan: true, daily_report: true, reg_fee_followup: true, payments_followup: true, ads_followup: true, risk_scan: true, store_performance: true },
};
export function controls() {
  const c = getSetting('ai_controls', null);
  const v = typeof c === 'string' ? JSON.parse(c) : c;
  return { ...DEFAULT_CONTROLS, ...(v || {}), rules: { ...DEFAULT_CONTROLS.rules, ...(v?.rules || {}) } };
}
export function setControls(patch, actor) {
  const next = { ...controls(), ...patch, rules: { ...controls().rules, ...(patch.rules || {}) } };
  setSetting('ai_controls', next);
  audit(actor, 'ai.controls_changed', 'ai', null, patch);
  publish('admin', 'ai', { type: 'controls' });
  return next;
}

/**
 * Owner decision (Nov 2026): leave monitoring mode so the team works — event automation on; routine actions
 * (fixed-template notices, triage) run within each employee's tools; every sensitive decision is still only a
 * proposal the owner approves. Applied once; the owner can switch monitoring back on from «صحة النظام والطوارئ».
 */
export function applyGoLive() {
  if (getSetting('ai_go_live_v1', false)) return false;
  const next = { ...controls(), readOnly: false, automation: true };
  setSetting('ai_controls', next);
  setSetting('ai_go_live_v1', true);
  q.run("INSERT INTO audit_logs(actor_id, actor_name, action, entity, entity_id, details) VALUES (NULL, 'النظام', 'ai.controls_changed', 'ai', NULL, ?)", JSON.stringify({ readOnly: false, automation: true, reason: 'طلب المدير العام: إيقاف وضع المراقبة وتشغيل الفريق' }));
  return true;
}

// ---------------- Employees ----------------
export function ensureEmployees() {
  for (const key of EMPLOYEE_KEYS) {
    q.run('INSERT OR IGNORE INTO ai_employees(key, tools) VALUES (?, ?)', key, JSON.stringify(EMPLOYEES[key].tools));
  }
  // One-time grant of tools added after an employee already existed (the owner can still remove them afterwards).
  const GRANTS = { reg_fee_tools_v1: { ahmed: ['stores.reg_fees', 'regcoupons.list'], noura: ['stores.reg_fees', 'regcoupons.list'], maryam: ['stores.reg_fees', 'regcoupons.list'], youssef: ['stores.reg_fees'], lian: ['regcoupons.list'] },
    ads_tools_v1: { ahmed: ['ads.overview'], maryam: ['ads.overview'], lian: ['ads.overview'], youssef: ['ads.overview'] },
    roles_v2: { noura: ['notify.reg_fee_reminder'], maryam: ['alert.pending_payments'], lian: ['notify.ad_tip'] },
    team10_v1: { ahmed: ['stores.performance', 'risk.scan'], omar: ['risk.scan'], youssef: ['risk.scan', 'stores.performance'] } };
  for (const [flag, grant] of Object.entries(GRANTS)) {
    if (getSetting(`ai_grant_${flag}`, false)) continue;
    for (const [key, add] of Object.entries(grant)) {
      const row = q.get('SELECT tools FROM ai_employees WHERE key = ?', key);
      if (!row) continue;
      const cur = JSON.parse(row.tools || '[]');
      q.run('UPDATE ai_employees SET tools = ? WHERE key = ?', JSON.stringify([...new Set([...cur, ...add.filter((t) => TOOLS[t])])]), key);
    }
    setSetting(`ai_grant_${flag}`, true);
  }
}
export function employee(key) {
  const def = EMPLOYEES[key];
  const row = q.get('SELECT * FROM ai_employees WHERE key = ?', key);
  if (!def || !row) return null;
  return { key, ...def, status: row.status, allowed: JSON.parse(row.tools || '[]'), instructions: row.instructions, instructionsVersion: row.instructions_version, lastActivityAt: row.last_activity_at };
}
/** Owner changes an employee's tool permissions. Read-only employees (the auditor) can never receive write or proposal tools. */
export function setEmployeeTools(key, tools, actor) {
  const def = EMPLOYEES[key];
  if (!def) throw Object.assign(new Error('unknown employee'), { status: 404 });
  const clean = [...new Set(tools)].filter((t) => TOOLS[t]);
  if (def.readOnly && clean.some((t) => TOOLS[t].write || TOOLS[t].level === 3)) {
    throw Object.assign(new Error('auditor_read_only'), { status: 400, ar: 'يوسف مدقق مستقل بصلاحية قراءة فقط ولا يمكن منحه أدوات تعديل أو اقتراح' });
  }
  q.run("UPDATE ai_employees SET tools = ?, updated_at = datetime('now') WHERE key = ?", JSON.stringify(clean), key);
  audit(actor, 'ai.permissions_changed', 'ai_employee', null, { employee: key, tools: clean });
  return employee(key);
}

// ---------------- Messages ----------------
export function postMessage({ thread, taskId = null, sender, recipient = null, kind = 'text', body, meta = {} }) {
  const id = Number(q.run('INSERT INTO ai_messages(thread, task_id, sender, recipient, kind, body, meta) VALUES (?,?,?,?,?,?,?)', thread, taskId, sender, recipient, kind, String(body).slice(0, 8000), JSON.stringify(meta)).lastInsertRowid);
  publish('admin', 'ai', { type: 'message', thread, taskId });
  return id;
}

// ---------------- Tasks ----------------
export const TASK_STATUS_AR = {
  pending: 'معلّقة', assigned: 'مُسندة', in_progress: 'قيد التنفيذ', waiting_info: 'بانتظار معلومات', waiting_approval: 'بانتظار موافقة',
  under_review: 'قيد المراجعة', completed: 'مكتملة', failed: 'فشلت', escalated: 'مُصعّدة', cancelled: 'ملغاة',
};
const OPEN = ['pending', 'assigned', 'in_progress', 'waiting_info', 'waiting_approval', 'under_review'];

/**
 * Create a task. requestedBy: 'owner' | employee key | 'system'. When an employee delegates, the delegation map,
 * depth limit, per-root budget and duplicate check apply (prevents loops).
 */
export function createTask({ title, description = '', assignee, requestedBy, parentId = null, priority = 'normal', kind, refs = {}, source = 'manual', eventKey = null, verification = '', dueAt = null, runAfter = null }) {
  if (!EMPLOYEES[assignee]) throw Object.assign(new Error('unknown assignee'), { status: 400, ar: 'موظف غير معروف' });
  let depth = 0, rootId = null;
  if (parentId) {
    const p = q.get('SELECT * FROM ai_tasks WHERE id = ?', parentId);
    if (!p) throw new Error('parent not found');
    if (EMPLOYEES[requestedBy] && !(DELEGATION[requestedBy] || []).includes(assignee)) {
      throw Object.assign(new Error('delegation_denied'), { status: 403, ar: `${EMPLOYEES[requestedBy].name} لا يملك صلاحية إسناد مهام إلى ${EMPLOYEES[assignee].name}` });
    }
    depth = p.depth + 1;
    rootId = p.root_id || p.id;
    if (depth > LIMITS.maxDepth) throw Object.assign(new Error('max_depth'), { status: 400, ar: 'تجاوز الحد الأقصى لعمق تفويض المهام' });
    const count = q.get('SELECT COUNT(*) AS n FROM ai_tasks WHERE root_id = ? OR id = ?', rootId, rootId).n;
    if (count >= LIMITS.maxTasksPerRoot) throw Object.assign(new Error('max_tasks'), { status: 400, ar: 'تجاوز الحد الأقصى للمهام الفرعية' });
    const refsJson = JSON.stringify({ kind, ...refs });
    const dup = q.get(`SELECT id FROM ai_tasks WHERE (root_id = ? OR id = ?) AND assignee = ? AND refs = ? AND status IN (${OPEN.map(() => '?').join(',')})`, rootId, rootId, assignee, refsJson, ...OPEN);
    if (dup) return dup.id; // same work already open in this chain: reuse instead of looping
  }
  try {
    const id = Number(q.run(`INSERT INTO ai_tasks(title, description, assignee, requested_by, parent_id, root_id, depth, priority, status, source, event_key, refs, verification, due_at, run_after)
      VALUES (?,?,?,?,?,?,?,?, 'assigned', ?,?,?,?,?,?)`, title, description, assignee, requestedBy, parentId, rootId, depth, priority, source, eventKey,
    JSON.stringify({ kind, ...refs }), verification, dueAt, runAfter).lastInsertRowid);
    postMessage({ thread: `task:${rootId || id}`, taskId: id, sender: EMPLOYEES[requestedBy] ? requestedBy : requestedBy === 'owner' ? 'owner' : 'system', recipient: assignee, kind: 'system', body: `أُسندت المهمة #${id}: ${title}` });
    publish('admin', 'ai', { type: 'task', id });
    return id;
  } catch (e) {
    if (eventKey && /UNIQUE/.test(e.message)) return q.get('SELECT id FROM ai_tasks WHERE event_key = ?', eventKey)?.id; // duplicate event
    throw e;
  }
}
export function getTask(id) {
  const t = q.get('SELECT * FROM ai_tasks WHERE id = ?', id);
  if (!t) return null;
  return { ...t, refs: JSON.parse(t.refs || '{}'), result: t.result ? JSON.parse(t.result) : null };
}
export function setTaskStatus(id, status, patch = {}) {
  const cols = { status, ...patch };
  if (['completed', 'failed', 'cancelled', 'escalated'].includes(status)) cols.finished_at = new Date().toISOString().replace('T', ' ').slice(0, 19);
  const keys = Object.keys(cols);
  q.run(`UPDATE ai_tasks SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`, ...keys.map((k) => (k === 'result' && cols[k] && typeof cols[k] !== 'string' ? JSON.stringify(cols[k]) : cols[k])), id);
  publish('admin', 'ai', { type: 'task', id });
}
export function cancelOpenTasks(actor, { employeeKey = null } = {}) {
  const r = q.run(`UPDATE ai_tasks SET status = 'cancelled', error = 'ألغاها المدير العام', finished_at = datetime('now'), updated_at = datetime('now')
    WHERE status IN ('pending','assigned','waiting_info','under_review') ${employeeKey ? 'AND assignee = ?' : ''}`, ...(employeeKey ? [employeeKey] : []));
  audit(actor, 'ai.tasks_cancelled', 'ai', null, { count: r.changes, employee: employeeKey });
  return r.changes;
}

// ---------------- Tool execution ----------------
const rate = new Map();
function rateLimited(emp) {
  const now = Date.now(), win = 60_000, max = 120;
  const arr = (rate.get(emp) || []).filter((t) => now - t < win);
  arr.push(now);
  rate.set(emp, arr);
  return arr.length > max;
}
const hash = (o) => crypto.createHash('sha256').update(JSON.stringify(o)).digest('hex');

function logCall(row) {
  try {
    q.run('INSERT INTO ai_tool_calls(task_id, employee, tool, level, args, idem_key, status, result, error, ms) VALUES (?,?,?,?,?,?,?,?,?,?)',
      row.taskId, row.employee, row.tool, row.level, JSON.stringify(row.args || {}), row.idemKey || null, row.status, row.result ? JSON.stringify(row.result).slice(0, 20000) : null, row.error || null, row.ms ?? null);
  } catch (e) {
    if (!/UNIQUE/.test(e.message)) throw e;
  }
}

/**
 * Execute one tool for an employee within a task. Returns { ok, status, data?, error?, approvalId? }.
 * idemKey makes writes/proposals safe to retry: the first successful result is returned on repeat.
 */
export function executeTool(employeeKey, toolName, rawArgs = {}, { taskId = null, idemKey = null } = {}) {
  const t0 = Date.now();
  const emp = employee(employeeKey);
  const tool = TOOLS[toolName];
  const level = tool?.level ?? 0;
  const deny = (status, error, ar) => { logCall({ taskId, employee: employeeKey, tool: toolName, level, args: rawArgs, status, error }); return { ok: false, status, error, ar }; };
  if (!emp) return deny('denied', 'unknown_employee', 'هوية موظف غير معروفة');
  if (emp.status !== 'active') return deny('blocked', 'employee_suspended', 'الموظف موقوف');
  if (!tool) return deny('denied', 'unknown_tool', 'أداة غير معروفة');
  if (!emp.allowed.includes(toolName)) return deny('denied', 'not_permitted', `${emp.name} لا يملك صلاحية «${tool.ar}»`);
  if (emp.readOnly && (tool.write || level === 3)) return deny('denied', 'auditor_read_only', 'المدقق لا يعدّل السجلات');
  const c = controls();
  const mutating = tool.write || level === 3;
  if (mutating && (c.readOnly || c.writesSuspended)) return deny('blocked', 'writes_suspended', 'وضع المراقبة فقط مفعّل — الإجراءات موقوفة');
  if (tool.finance && c.financeSuspended) return deny('blocked', 'finance_suspended', 'العمليات المالية موقوفة بقرار المدير');
  if (rateLimited(employeeKey)) return deny('blocked', 'rate_limited', 'تجاوز الحد المسموح من العمليات في الدقيقة');
  let args;
  try { args = parse(tool.shape, rawArgs || {}); } catch (e) { return deny('invalid', e.message, 'مدخلات غير صالحة'); }
  // Optional inputs that were not given come back as null; drop them so each tool's defaults (e.g. "last 14 days") apply.
  args = Object.fromEntries(Object.entries(args).filter(([, x]) => x !== null && x !== undefined));

  if (idemKey) {
    const prev = q.get("SELECT result FROM ai_tool_calls WHERE idem_key = ? AND status = 'ok'", idemKey);
    if (prev) return { ok: true, status: 'ok', data: JSON.parse(prev.result || 'null'), replay: true };
  }
  try {
    let data;
    if (level === 3) {
      const a = tool.approval(args);
      if (a.finance && c.financeSuspended) return deny('blocked', 'finance_suspended', 'العمليات المالية موقوفة بقرار المدير');
      data = { approvalId: requestApproval({ taskId, employee: employeeKey, ...a, evidence: rawArgs.evidence, payload: { tool: toolName, args } }) };
    } else {
      data = tool.run(args);
    }
    logCall({ taskId, employee: employeeKey, tool: toolName, level, args, idemKey, status: 'ok', result: data, ms: Date.now() - t0 });
    q.run("UPDATE ai_employees SET last_activity_at = datetime('now') WHERE key = ?", employeeKey);
    return { ok: true, status: 'ok', data };
  } catch (e) {
    logCall({ taskId, employee: employeeKey, tool: toolName, level, args, status: 'error', error: String(e.message).slice(0, 500), ms: Date.now() - t0 });
    return { ok: false, status: 'error', error: e.message, ar: e.ar || 'خطأ أثناء التنفيذ' };
  }
}

// ---------------- Approvals (level 3) ----------------
export const APPROVAL_ACTION_AR = {
  'store.approve': 'اعتماد منشأة', 'store.reject': 'رفض طلب منشأة', 'courier.approve': 'اعتماد مندوب', 'courier.reject': 'رفض طلب مندوب',
  'courier.suspend': 'إيقاف مندوب', 'complaint.resolve': 'حل شكوى',
};
function requestApproval({ taskId, employee: emp, action, targetType, targetId, amount = null, reason, evidence = [], payload }) {
  const payloadHash = hash({ action, targetType, targetId, amount, payload });
  const dup = q.get("SELECT id FROM ai_approvals WHERE payload_hash = ? AND status = 'pending'", payloadHash);
  if (dup) return dup.id;
  const id = Number(q.run('INSERT INTO ai_approvals(task_id, employee, action, target_type, target_id, amount, reason, evidence, payload, payload_hash) VALUES (?,?,?,?,?,?,?,?,?,?)',
    taskId, emp, action, targetType, targetId, amount, reason, JSON.stringify(Array.isArray(evidence) ? evidence.slice(0, 20) : []), JSON.stringify(payload), payloadHash).lastInsertRowid);
  for (const u of q.all("SELECT id FROM users WHERE role = 'super_admin' AND status = 'active'")) notify(u.id, `طلب موافقة: ${APPROVAL_ACTION_AR[action] || action}`, `${EMPLOYEES[emp]?.name || emp} يطلب موافقتك — ${String(reason).slice(0, 120)}`, '#/ai/approvals');
  publish('admin', 'ai', { type: 'approval', id });
  return id;
}

/**
 * Owner decision on one approval. The approval is bound to its exact payload (hash re-checked) and can be executed
 * only once (atomic status transition). Money is never moved by the system: approvals with an amount are recorded
 * as "manual" for the owner to carry out through the normal finance screens.
 */
export function decideApproval(id, decision, actor, note = '') {
  const a = q.get('SELECT * FROM ai_approvals WHERE id = ?', id);
  if (!a) throw Object.assign(new Error('not found'), { status: 404, ar: 'طلب الموافقة غير موجود' });
  if (a.status !== 'pending') throw Object.assign(new Error('decided'), { status: 409, ar: 'تم البت في هذا الطلب مسبقاً' });
  const payload = JSON.parse(a.payload);
  if (hash({ action: a.action, targetType: a.target_type, targetId: a.target_id, amount: a.amount, payload }) !== a.payload_hash) {
    throw Object.assign(new Error('tampered'), { status: 409, ar: 'بيانات الطلب تغيّرت — لا يمكن تنفيذه' });
  }
  if (decision === 'reject') {
    q.run("UPDATE ai_approvals SET status = 'rejected', decided_by = ?, decision_note = ?, decided_at = datetime('now') WHERE id = ? AND status = 'pending'", actor.id, note || null, id);
    audit(actor, 'ai.approval_rejected', 'ai_approval', id, { action: a.action, target: `${a.target_type}:${a.target_id}` });
    afterDecision(a, 'rejected', note);
    return { status: 'rejected' };
  }
  const c = controls();
  if (c.readOnly || c.writesSuspended) throw Object.assign(new Error('suspended'), { status: 409, ar: 'الإجراءات موقوفة (وضع الطوارئ). ألغِ الإيقاف أولاً.' });
  const claimed = q.run("UPDATE ai_approvals SET status = 'approved', decided_by = ?, decision_note = ?, decided_at = datetime('now') WHERE id = ? AND status = 'pending'", actor.id, note || null, id).changes;
  if (!claimed) throw Object.assign(new Error('decided'), { status: 409, ar: 'تم البت في هذا الطلب مسبقاً' });
  audit(actor, 'ai.approval_approved', 'ai_approval', id, { action: a.action, target: `${a.target_type}:${a.target_id}`, amount: a.amount });
  let status = 'executed', result;
  try {
    result = executeApproved(a, payload, actor);
    if (result?.manual) status = 'manual';
  } catch (e) {
    status = 'failed';
    result = { error: e.message, ar: e.message };
  }
  q.run("UPDATE ai_approvals SET status = ?, executed_at = datetime('now'), exec_result = ? WHERE id = ?", status, JSON.stringify(result), id);
  afterDecision(a, status, note, result);
  return { status, result };
}

function executeApproved(a, payload, actor) {
  const args = payload.args;
  const by = { id: actor.id, role: actor.role, name: actor.name };
  switch (a.action) {
    case 'store.approve': approveStore(by, a.target_id); return { done: 'store approved' };
    case 'store.reject': decideStore(by, a.target_id, 'rejected', args.reason); return { done: 'store rejected' };
    case 'courier.approve': decideCourier(by, a.target_id, 'approved', args.reason); return { done: 'courier approved' };
    case 'courier.reject': decideCourier(by, a.target_id, 'rejected', args.reason); return { done: 'courier rejected' };
    case 'courier.suspend': decideCourier(by, a.target_id, 'suspended', args.reason); return { done: 'courier suspended' };
    case 'complaint.resolve': {
      const r = q.run("UPDATE complaints SET status = 'resolved', resolution = ?, resolved_by = ?, resolved_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND status <> 'resolved'", args.resolution, actor.id, a.target_id);
      if (!r.changes) throw new Error('الشكوى محلولة مسبقاً أو غير موجودة');
      const c = q.get('SELECT customer_id, code FROM complaints WHERE id = ?', a.target_id);
      notify(c.customer_id, `تم حل شكواك ${c.code}`, args.resolution.slice(0, 200), '#/complaints');
      import('../lib/wasupport.js').then((m) => m.whatsappComplaintUpdate(a.target_id, `✅ تم حل شكواك:\n${args.resolution}`)).catch(() => {});
      if (a.amount) return { done: 'complaint resolved', manual: true, ar: `التعويض ${a.amount} ج.س لا يُنفَّذ آلياً — نفّذه يدوياً عبر شاشة التعديلات المالية` };
      return { done: 'complaint resolved' };
    }
    default: throw new Error('unsupported action');
  }
}

function afterDecision(a, status, note, result) {
  const empName = EMPLOYEES[a.employee]?.name || a.employee;
  const label = { rejected: 'رفض المدير', executed: 'وافق المدير وتم التنفيذ', manual: 'وافق المدير — يتطلب تنفيذاً يدوياً', failed: 'وافق المدير لكن فشل التنفيذ' }[status];
  if (a.task_id) {
    const t = getTask(a.task_id);
    postMessage({ thread: `task:${t?.root_id || a.task_id}`, taskId: a.task_id, sender: 'owner', recipient: a.employee, kind: 'system', body: `${label}: ${APPROVAL_ACTION_AR[a.action] || a.action} (طلب #${a.id})${note ? ` — ${note}` : ''}${result?.error ? ` — ${result.error}` : ''}` });
    if (t && t.status === 'waiting_approval') {
      const pending = q.get("SELECT COUNT(*) AS n FROM ai_approvals WHERE task_id = ? AND status = 'pending'", a.task_id).n;
      if (!pending) setTaskStatus(a.task_id, 'completed', { result: { ...(t.result || {}), approvals: q.all('SELECT id, action, status FROM ai_approvals WHERE task_id = ?', a.task_id) } });
    }
  }
  publish('admin', 'ai', { type: 'approval', id: a.id });
  void empName;
}

// ---------------- Performance (from recorded activity only) ----------------
export function performance(key, days = 30) {
  const since = `-${days} days`;
  const t = q.get(`SELECT COUNT(*) AS received, SUM(status='completed') AS completed, SUM(status='failed') AS failed, SUM(status='escalated') AS escalated,
      SUM(status IN ('assigned','in_progress','waiting_info','waiting_approval','under_review','pending')) AS open,
      SUM(due_at IS NOT NULL AND finished_at IS NULL AND julianday(due_at) < julianday('now')) AS overdue,
      ROUND(AVG(CASE WHEN status='completed' AND started_at IS NOT NULL THEN (julianday(finished_at) - julianday(started_at)) * 86400 END), 1) AS avg_seconds
    FROM ai_tasks WHERE assignee = ? AND created_at >= datetime('now', ?)`, key, since);
  const calls = q.get(`SELECT COUNT(*) AS total, SUM(status='ok') AS ok, SUM(status IN ('denied')) AS unauthorized, SUM(status='error') AS errors FROM ai_tool_calls WHERE employee = ? AND created_at >= datetime('now', ?)`, key, since);
  const fb = q.get(`SELECT SUM(verdict='incorrect') AS incorrect, SUM(verdict='corrected') AS corrected, SUM(verdict='correct') AS correct FROM ai_feedback WHERE employee = ? AND created_at >= datetime('now', ?)`, key, since);
  const verifyFail = q.get(`SELECT COUNT(*) AS n FROM ai_feedback WHERE employee = ? AND by_user IS NULL AND verdict = 'incorrect' AND created_at >= datetime('now', ?)`, key, since).n;
  const finished = (t.completed || 0) + (t.failed || 0);
  const wrong = (fb.incorrect || 0) + (fb.corrected || 0);
  // Reliability rewards verified correct outcomes: failures, corrections and unauthorized attempts all lower it. Speed is not a factor.
  const reliability = finished ? Math.max(0, Math.round(((t.completed || 0) - wrong - (calls.unauthorized || 0) * 0.5) / finished * 100)) : null;
  return { days, tasks: { ...t, completed: t.completed || 0, failed: t.failed || 0, escalated: t.escalated || 0, open: t.open || 0, overdue: t.overdue || 0 }, calls: { total: calls.total || 0, ok: calls.ok || 0, unauthorized: calls.unauthorized || 0, errors: calls.errors || 0 },
    feedback: { correct: fb.correct || 0, incorrect: fb.incorrect || 0, corrected: fb.corrected || 0 }, verificationFailures: verifyFail, humanCorrectionRate: finished ? Math.round((wrong / finished) * 100) : null, reliability };
}

export function liveState(key) {
  const emp = employee(key);
  if (!emp) return null;
  const working = q.get("SELECT id, title FROM ai_tasks WHERE assignee = ? AND status = 'in_progress' ORDER BY id DESC LIMIT 1", key);
  const waiting = q.get("SELECT COUNT(*) AS n FROM ai_tasks WHERE assignee = ? AND status IN ('waiting_info','waiting_approval')", key).n;
  const review = q.get("SELECT COUNT(*) AS n FROM ai_tasks WHERE assignee = ? AND status = 'under_review'", key).n;
  const recentError = q.get("SELECT COUNT(*) AS n FROM ai_tasks WHERE assignee = ? AND status = 'failed' AND updated_at >= datetime('now','-1 hour')", key).n;
  const status = emp.status === 'suspended' ? 'suspended' : recentError ? 'error' : working ? 'working' : review ? 'under_review' : waiting ? 'waiting' : 'active';
  return { status, currentTask: working || null };
}
export const STATE_AR = { active: 'جاهز', working: 'يعمل الآن', waiting: 'بانتظار', under_review: 'قيد المراجعة', offline: 'غير متصل', suspended: 'موقوف', error: 'خطأ' };
export { tx };
