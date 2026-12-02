// AI Office background worker: runs queued tasks through their playbooks with leases, retries (exponential backoff),
// dead-letter handling (failed + owner notified), event triggers with de-duplication, the daily report, and log retention.
import { slaCheck } from '../lib/wasupport.js';
import { chatSla } from '../lib/appchat.js';
import { disputeSla } from '../lib/disputes.js';
import { q } from '../db.js';
import { notify } from '../lib/events.js';
import { EMPLOYEES, LIMITS } from './employees.js';
import { PLAYBOOKS } from './playbooks.js';
import { AHMED_PLAYBOOKS } from './ahmed.js';
import { applyGoLive, executeTool, createTask, getTask, setTaskStatus, postMessage, controls, ensureEmployees } from './engine.js';
import * as meetingsMod from './meetings.js';

export const ALL_PLAYBOOKS = { ...PLAYBOOKS, ...AHMED_PLAYBOOKS };
const now = (ms = 0) => new Date(Date.now() + ms).toISOString().replace('T', ' ').slice(0, 19);
const FINISHED = ['completed', 'failed', 'escalated', 'cancelled', 'waiting_approval'];
const owners = () => q.all("SELECT id FROM users WHERE role = 'super_admin' AND status = 'active'");

/** Is a delegated result backed by successful recorded operations (and none refused)? Used by Ahmed before reporting. */
export function verifyChild(t) {
  if (!['completed', 'waiting_approval'].includes(t.status)) return { verified: false, reason: `الحالة ${t.status}` };
  const c = q.get("SELECT SUM(status='ok') AS ok, SUM(status IN ('denied','invalid','error')) AS bad FROM ai_tool_calls WHERE task_id = ?", t.id);
  if (!c.ok) return { verified: false, reason: 'ما في عمليات ناجحة مسجلة' };
  if (c.bad) return { verified: false, reason: `${c.bad} عملية مرفوضة/فاشلة` };
  if (!t.result || !['rules', 'ai'].includes(t.result.mode)) return { verified: false, reason: 'نتيجة بدون مصدر' };
  return { verified: true };
}

function makeCtx(task) {
  const emp = task.assignee;
  const root = task.root_id || task.id;
  return {
    call: (tool, args, opts = {}) => executeTool(emp, tool, args, { taskId: task.id, idemKey: opts.idem ? `${task.id}:${opts.idem}` : null }),
    delegate: (assignee, kind, refs, title, opts = {}) => {
      try {
        return createTask({ title: title || ALL_PLAYBOOKS[kind]?.title(refs) || kind, assignee, requestedBy: emp, parentId: task.id, kind, refs, priority: opts.priority || task.priority, source: 'delegation' });
      } catch (e) {
        postMessage({ thread: `task:${root}`, taskId: task.id, sender: emp, kind: 'blocker', body: `ما قدرت أسند المهمة لـ ${EMPLOYEES[assignee]?.name || assignee}: ${e.ar || e.message}` });
        return null;
      }
    },
    spawnRoot: (assignee, kind, refs, title) => createTask({ title, assignee, requestedBy: 'owner', kind, refs, source: 'command' }),
    children: () => q.all('SELECT * FROM ai_tasks WHERE parent_id = ? ORDER BY id', task.id).map((c) => ({ ...c, refs: JSON.parse(c.refs || '{}'), result: c.result ? JSON.parse(c.result) : null })),
    say: (body, kind = 'text', recipient = null, thread = null) => postMessage({ thread: thread || `task:${root}`, taskId: task.id, sender: emp, recipient, kind, body }),
    setRefs: (patch) => { task.refs = { ...task.refs, ...patch }; q.run('UPDATE ai_tasks SET refs = ? WHERE id = ?', JSON.stringify(task.refs), task.id); },
    verifyChild,
    verify: (taskId, employeeKey, verdict, note) => {
      if (!q.get("SELECT 1 FROM ai_feedback WHERE task_id = ? AND by_user IS NULL", taskId)) q.run('INSERT INTO ai_feedback(task_id, employee, verdict, note) VALUES (?,?,?,?)', taskId, employeeKey, verdict === 'pass' ? 'correct' : 'incorrect', note || null);
    },
    pendingApprovals: () => q.all("SELECT id, action FROM ai_approvals WHERE status = 'pending'"),
    workforceToday: () => {
      const r = q.get("SELECT SUM(status='completed') AS completed, SUM(status='failed') AS failed, SUM(status='escalated') AS escalated, SUM(status IN ('assigned','in_progress','waiting_info','waiting_approval','under_review','pending')) AS open FROM ai_tasks WHERE date(created_at) = date('now')");
      const byEmployee = q.all("SELECT assignee, SUM(status='completed') AS completed, SUM(status='failed') AS failed, SUM(status NOT IN ('completed','failed','cancelled','escalated')) AS open FROM ai_tasks WHERE date(created_at) = date('now') GROUP BY assignee");
      return { completed: r.completed || 0, failed: r.failed || 0, escalated: r.escalated || 0, open: r.open || 0, byEmployee };
    },
    saveReport: (kind, date, data) => {
      q.run(`INSERT INTO ai_reports(kind, period_start, period_end, data, created_by) VALUES (?,?,?,?, 'ahmed')
        ON CONFLICT(kind, period_start) DO UPDATE SET data = excluded.data, created_at = datetime('now')`, kind, date, date, JSON.stringify(data));
    },
    briefing: () => {
      const ops = executeTool('ahmed', 'ops.snapshot', { days: 1 }, { taskId: task.id });
      const o = ops.ok ? ops.data.orders : null;
      const appr = q.get("SELECT COUNT(*) AS n FROM ai_approvals WHERE status = 'pending'").n;
      const esc = q.get("SELECT COUNT(*) AS n FROM ai_tasks WHERE status = 'escalated'").n;
      const cmp = q.get("SELECT COUNT(*) AS n FROM complaints WHERE status IN ('open','investigating','waiting_info')").n;
      const pc = q.get("SELECT COUNT(*) AS n FROM courier_profiles WHERE approval_status = 'pending'").n;
      const ps = q.get("SELECT COUNT(*) AS n FROM stores WHERE approval_status = 'pending'").n;
      return [o ? `• طلبات اليوم: ${o.total} (مسلّم ${o.delivered}، نشط ${o.active}، ملغي ${o.cancelled}، متأخر ${o.delivered_late})` : '• بيانات الطلبات غير متاحة',
        `• طلبات انضمام: ${ps} منشأة و${pc} مندوب`, `• شكاوى مفتوحة: ${cmp}`, `• بانتظار قرارك: ${appr} طلب موافقة و${esc} أمر مُصعّد`].join('\n');
    },
    followUp: (text) => {
      const id = createTask({ title: `طلب من المدير للمتابعة: ${String(text).slice(0, 80)}`, assignee: 'ahmed', requestedBy: 'owner', kind: 'ahmed.followup', refs: { text: String(text).slice(0, 1000) }, source: 'chat' });
      setTaskStatus(id, 'escalated', { result: { summary: `طلب حر من المدير لم تغطه القواعد وسُجل للمتابعة: «${String(text).slice(0, 300)}»`, mode: 'rules' } });
      return id;
    },
    startMeeting: (topic, participants) => { const r = meetingsMod.startMeeting({ topic, participants, by: 'ahmed' }); return r; },
    uninvestigatedComplaints: (max) => q.all(`SELECT c.id, c.code FROM complaints c WHERE c.status IN ('open','investigating','waiting_info')
      AND NOT EXISTS (SELECT 1 FROM ai_tasks t WHERE t.assignee = 'omar' AND t.refs LIKE '%"kind":"omar.investigate_complaint"%' AND t.refs LIKE '%"complaintId":' || c.id || '}%' AND t.status NOT IN ('failed','cancelled'))
      ORDER BY c.id LIMIT ?`, max),
  };
}

/** When a sub-task finishes, wake its parent if every sibling is finished. */
function wakeParent(task) {
  if (!task.parent_id) return;
  const p = q.get('SELECT * FROM ai_tasks WHERE id = ?', task.parent_id);
  if (!p || p.status !== 'waiting_info') return;
  const open = q.get(`SELECT COUNT(*) AS n FROM ai_tasks WHERE parent_id = ? AND status NOT IN (${FINISHED.map(() => '?').join(',')})`, p.id, ...FINISHED).n;
  if (!open) q.run("UPDATE ai_tasks SET status = 'assigned', run_after = NULL, updated_at = datetime('now') WHERE id = ? AND status = 'waiting_info'", p.id);
}

function replyToThread(task, result, sender) {
  if (task.parent_id || !task.refs.thread || result?.posted) return;
  postMessage({ thread: task.refs.thread, taskId: task.id, sender, recipient: 'owner', kind: 'result', body: result?.summary || '' });
}

/** Run one task (already claimed). Exceptions are retried with backoff, then dead-lettered. */
export function runTask(id) {
  const task = getTask(id);
  const pb = ALL_PLAYBOOKS[task.refs.kind];
  const root = task.root_id || task.id;
  if (!pb) {
    setTaskStatus(id, 'failed', { error: `لا يوجد إجراء معرّف لهذه المهمة (${task.refs.kind || 'بدون نوع'})`, lease_until: null });
    wakeParent(task);
    return;
  }
  const t0 = Date.now();
  try {
    const out = pb.run(task, makeCtx(task));
    if (Date.now() - t0 > LIMITS.runTimeoutMs) postMessage({ thread: `task:${root}`, taskId: id, sender: 'system', kind: 'system', body: `تنبيه: المهمة استغرقت ${Math.round((Date.now() - t0) / 1000)} ثانية` });
    const stamp = (r) => ({ ...r, mode: 'rules' });
    if (out.wait) {
      const open = q.get(`SELECT COUNT(*) AS n FROM ai_tasks WHERE parent_id = ? AND status NOT IN (${FINISHED.map(() => '?').join(',')})`, id, ...FINISHED).n;
      setTaskStatus(id, open ? 'waiting_info' : 'assigned', { lease_until: null, run_after: open ? null : now(2000) });
      return;
    }
    if (out.approval) {
      setTaskStatus(id, 'waiting_approval', { result: stamp(out.approval), lease_until: null, error: null });
      postMessage({ thread: `task:${root}`, taskId: id, sender: task.assignee, recipient: 'owner', kind: 'escalation', body: out.approval.summary });
      replyToThread(task, out.approval, task.assignee);
      wakeParent(task);
      return;
    }
    if (out.escalate) {
      setTaskStatus(id, 'escalated', { result: stamp(out.escalate), lease_until: null, error: null });
      postMessage({ thread: `task:${root}`, taskId: id, sender: task.assignee, recipient: 'owner', kind: 'escalation', body: out.escalate.summary });
      for (const u of owners()) notify(u.id, `${EMPLOYEES[task.assignee].name}: أمر يحتاج قرارك`, String(out.escalate.summary).slice(0, 160), '#/ai/tasks');
      replyToThread(task, out.escalate, task.assignee);
      wakeParent(task);
      return;
    }
    setTaskStatus(id, 'completed', { result: stamp(out.done || {}), lease_until: null, error: null });
    postMessage({ thread: `task:${root}`, taskId: id, sender: task.assignee, kind: 'result', body: out.done?.summary || 'اكتملت المهمة' });
    replyToThread(task, out.done, task.assignee);
    wakeParent(task);
  } catch (e) {
    const attempts = q.get('SELECT attempts FROM ai_tasks WHERE id = ?', id).attempts;
    const msg = e.ar ? `${e.ar} (${e.message})` : e.message;
    if (attempts < LIMITS.maxAttempts) {
      setTaskStatus(id, 'assigned', { error: msg, lease_until: null, run_after: now(30_000 * 2 ** (attempts - 1)) });
      return;
    }
    setTaskStatus(id, 'failed', { error: msg, lease_until: null });
    postMessage({ thread: `task:${root}`, taskId: id, sender: 'system', recipient: 'owner', kind: 'blocker', body: `فشلت المهمة #${id} بعد ${attempts} محاولات: ${msg}` });
    for (const u of owners()) notify(u.id, `فشل مهمة لـ ${EMPLOYEES[task.assignee]?.name || task.assignee}`, `#${id}: ${String(msg).slice(0, 140)}`, '#/ai/tasks');
    replyToThread(task, { summary: `❌ ما قدرت أكمل المهمة: ${msg}` }, task.assignee);
    wakeParent(task);
  }
}

/** Claim and run due tasks. Tasks of suspended employees stay queued. Returns number run. */
export function tick(max = 10) {
  // Recover tasks whose lease expired (process crashed mid-run).
  q.run("UPDATE ai_tasks SET status = 'assigned', lease_until = NULL WHERE status = 'in_progress' AND lease_until IS NOT NULL AND julianday(lease_until) < julianday('now')");
  let ran = 0;
  for (let i = 0; i < max; i++) {
    const t = q.get(`SELECT t.id FROM ai_tasks t JOIN ai_employees e ON e.key = t.assignee WHERE t.status = 'assigned' AND e.status = 'active'
      AND (t.run_after IS NULL OR julianday(t.run_after) <= julianday('now')) ORDER BY CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, t.id LIMIT 1`);
    if (!t) break;
    const claimed = q.run(`UPDATE ai_tasks SET status = 'in_progress', attempts = attempts + 1, lease_until = ?, started_at = COALESCE(started_at, datetime('now')), updated_at = datetime('now')
      WHERE id = ? AND status = 'assigned'`, now(120_000), t.id).changes;
    if (!claimed) continue;
    runTask(t.id);
    ran++;
  }
  return ran;
}

// ---------------- Event triggers ----------------
function trigger(eventKey, kind, task) {
  if (q.get('SELECT 1 FROM ai_events WHERE event_key = ?', eventKey)) return null;
  const id = createTask({ ...task, kind, eventKey, source: 'event', requestedBy: 'system' });
  q.run('INSERT OR IGNORE INTO ai_events(event_key, kind, task_id) VALUES (?,?,?)', eventKey, kind, id);
  return id;
}
/** Detect new platform events (idempotent: each event key produces at most one task). Returns tasks created. */
export function scanEvents() {
  const c = controls();
  if (!c.automation || c.readOnly) return 0;
  let n = 0;
  if (c.rules.courier_review) for (const r of q.all("SELECT user_id FROM courier_profiles WHERE approval_status = 'pending' ORDER BY user_id LIMIT 20")) {
    if (trigger(`courier.pending:${r.user_id}`, 'khalid.review_courier', { title: `مراجعة طلب تسجيل المندوب #${r.user_id}`, assignee: 'khalid', refs: { userId: r.user_id } })) n++;
  }
  if (c.rules.store_review) for (const r of q.all("SELECT id FROM stores WHERE approval_status = 'pending' ORDER BY id LIMIT 20")) {
    const docs = q.get('SELECT COUNT(*) AS n, MAX(uploaded_at) AS last FROM store_documents WHERE store_id = ?', r.id);
    // Re-review when the applicant uploads new documents.
    if (trigger(`store.pending:${r.id}:${docs.n}:${docs.last || ''}`, 'noura.review_store', { title: `مراجعة طلب انضمام المنشأة #${r.id}`, assignee: 'noura', refs: { storeId: r.id } })) n++;
  }
  if (c.rules.complaint_triage) for (const r of q.all("SELECT id, code FROM complaints WHERE status = 'open' ORDER BY id LIMIT 20")) {
    if (trigger(`complaint.new:${r.id}`, 'sarah.triage_complaint', { title: `تصنيف الشكوى ${r.code}`, assignee: 'sarah', refs: { complaintId: r.id } })) n++;
  }
  if (c.rules.finance_scan && !c.financeSuspended) {
    const hour = new Date().toISOString().slice(0, 13);
    if (trigger(`finance.scan:${hour.slice(0, 10)}:${Math.floor(Number(hour.slice(11)) / 6)}`, 'maryam.discrepancy_scan', { title: 'فحص الفروقات المالية الدوري', assignee: 'maryam', refs: { days: 7 } })) n++;
  }
  // Registration fees: remind stores that registered 2+ days ago and have not paid (Noura; every 3 days at most).
  if (c.rules.reg_fee_followup) for (const r of q.all("SELECT id FROM stores WHERE approval_status = 'pending' AND reg_fee_status IN ('pending_payment','rejected') AND julianday('now') - julianday(created_at) > 2 ORDER BY id LIMIT 20")) {
    if (trigger(`regfee.remind:${r.id}:${Math.floor(Date.now() / (3 * 864e5))}`, 'noura.reg_fee_reminder', { title: `تذكير رسوم تسجيل المنشأة #${r.id}`, assignee: 'noura', refs: { storeId: r.id } })) n++;
  }
  // Payments waiting for staff confirmation (registration-fee receipts, promotion payments): Maryam alerts every 6 hours.
  if (c.rules.payments_followup && !c.financeSuspended) {
    const waiting = q.get("SELECT (SELECT COUNT(*) FROM stores WHERE reg_fee_status = 'submitted') + (SELECT COUNT(*) FROM ad_campaigns WHERE status = 'submitted' AND kind <> 'performance') AS n").n;
    if (waiting && trigger(`payments.followup:${Math.floor(Date.now() / (6 * 3600e3))}`, 'maryam.payments_followup', { title: 'متابعة المدفوعات بانتظار التأكيد', assignee: 'maryam', refs: {} })) n++;
  }
  // Promotions: daily follow-up (tips to stores) and a weekly report to the owner on Mondays (Lian).
  if (c.rules.ads_followup) {
    const day = new Date().toISOString().slice(0, 10);
    if (q.get("SELECT 1 FROM ad_campaigns WHERE status IN ('active','expired') LIMIT 1") && trigger(`ads.followup:${day}`, 'lian.ads_followup', { title: 'متابعة حملات الترويج', assignee: 'lian', refs: {} })) n++;
    if (new Date().getUTCDay() === 1 && q.get('SELECT 1 FROM ad_campaigns LIMIT 1') && trigger(`ads.weekly:${day}`, 'lian.ads_report', { title: 'التقرير الأسبوعي للإعلانات والتميز', assignee: 'lian', refs: { days: 7 } })) n++;
  }
  // Risk: Hind scans every 12 hours and alerts the owner (fixed template, at most once per 12 hours).
  if (c.rules.risk_scan && q.get('SELECT 1 FROM orders LIMIT 1')) {
    if (trigger(`risk.scan:${Math.floor(Date.now() / (12 * 3600e3))}`, 'hind.risk_scan', { title: 'مسح المخاطر الدوري', assignee: 'hind', refs: { days: 7, alert: true } })) n++;
  }
  // Store performance: Sami's daily follow-up after 9:00 Khartoum (tips at most weekly per store) + Sunday weekly report.
  if (c.rules.store_performance && q.get("SELECT 1 FROM stores WHERE approval_status = 'approved' LIMIT 1")) {
    const now = new Date();
    const day = now.toISOString().slice(0, 10);
    if (now.getUTCHours() >= 7 && trigger(`stores.followup:${day}`, 'sami.store_followup', { title: 'متابعة أداء المنشآت ونصائح التحسين', assignee: 'sami', refs: {} })) n++;
    if (now.getUTCDay() === 0 && now.getUTCHours() >= 6 && trigger(`stores.weekly:${day}`, 'sami.performance_report', { title: 'التقرير الأسبوعي لأداء المنشآت', assignee: 'sami', refs: { days: 7 } })) n++;
  }
  if (c.rules.daily_report) {
    // End of the business day in Sudan (UTC+2): 21:30 UTC = 23:30 Khartoum.
    const d = new Date();
    if (d.getUTCHours() * 60 + d.getUTCMinutes() >= 21 * 60 + 30) {
      const date = d.toISOString().slice(0, 10);
      if (trigger(`daily.report:${date}`, 'ahmed.daily_report', { title: `التقرير التنفيذي اليومي ${date}`, assignee: 'ahmed', refs: { date } })) n++;
    }
  }
  return n;
}

/** Keep the AI tables inside the 500 MB volume: drop detailed logs older than the retention window. */
export function pruneAiLogs(days = 90) {
  const cut = `-${days} days`;
  const a = q.run("DELETE FROM ai_tool_calls WHERE created_at < datetime('now', ?)", cut).changes;
  const b = q.run("DELETE FROM ai_usage WHERE created_at < datetime('now', ?)", cut).changes;
  const m = q.run("DELETE FROM ai_messages WHERE created_at < datetime('now', ?) AND task_id IN (SELECT id FROM ai_tasks WHERE status IN ('completed','cancelled'))", cut).changes;
  const w = q.run("DELETE FROM wa_messages WHERE created_at < datetime('now', ?)", cut).changes; // WhatsApp support transcripts
  q.run("DELETE FROM wa_sessions WHERE updated_at < datetime('now', '-1 day')");
  return a + b + m + w;
}

let timer = null, scanTimer = null;
export function startAiWorker() {
  ensureEmployees();
  if (process.env.NODE_ENV !== 'test' && applyGoLive()) console.log('[ai] monitoring mode off — team running (owner decision)');
  if (timer) return;
  timer = setInterval(() => { try { tick(); } catch (e) { console.error('[ai] tick', e.message); } }, 2_000);
  // New complaints/applications are picked up within ~20 s; housekeeping runs once a minute.
  let n = 0;
  scanTimer = setInterval(() => { try { scanEvents(); slaCheck(); chatSla(); disputeSla(); if (++n % 3 === 0) pruneAiLogs(); } catch (e) { console.error('[ai] scan', e.message); } }, 20_000);
  timer.unref?.(); scanTimer.unref?.();
  if (process.env.NODE_ENV !== 'test') setTimeout(() => import('./llm.js').then((m) => m.selfTest()).catch(() => {}), 4000).unref?.();
}
export function stopAiWorker() { clearInterval(timer); clearInterval(scanTimer); timer = scanTimer = null; }
