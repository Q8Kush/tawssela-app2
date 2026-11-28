// Ahmed — rules-based executive orchestrator. He matches the owner's message against known intents (Sudanese and
// standard Arabic phrasings), delegates to the right employees, waits, verifies their results, and replies once.
// No generative AI is used: unknown requests get a clarification, never a guess. Chat can never approve anything.
import { arNorm } from '../db.js';
import { EMPLOYEES } from './employees.js';

const periodDays = (t, def) => (/(شهر|30 يوم)/.test(t) ? 30 : /(اسبوع|الاسبوع|7 ايام|سبعه ايام)/.test(t) ? 7 : /(اليوم|النهارده|الليله|يوم واحد)/.test(t) ? 1 : def);

/** Ordered intent table. Each match yields sub-tasks for one employee. */
export const INTENTS = [
  { key: 'daily', who: 'ahmed', ar: 'التقرير اليومي', re: /(تقرير (اليوم|يومي)|التقرير اليومي|ملخص (اليوم|تشغيلي|عام|كامل)|الوضع العام|ملخص العمليات)/, kind: 'ahmed.daily_report', refs: () => ({}) },
  { key: 'courier_perf', who: 'khalid', ar: 'أداء المناديب', re: /((اداء|تقييم|متابعه).{0,15}(مناديب|المناديب|مندوب|السواقين))|((مناديب|المناديب).{0,15}(اداء|تاخير|متاخرين))/, kind: 'khalid.performance', refs: (t) => ({ days: periodDays(t, 7) }) },
  { key: 'courier_pending', who: 'khalid', ar: 'طلبات المناديب', re: /((طلبات|تسجيل|انضمام).{0,12}(مناديب|المناديب|مندوب))/, kind: 'khalid.pending_overview', refs: () => ({}) },
  { key: 'delays', who: 'khalid', ar: 'الطلبات المتأخرة', re: /((طلبات|طلب|اوردرات).{0,12}(متاخر|اتاخر))|(التاخير الحاصل|في تاخير)/, kind: 'khalid.delays', refs: () => ({}) },
  { key: 'stores', who: 'noura', ar: 'طلبات انضمام المنشآت', re: /((طلبات|طلب).{0,12}انضمام)|(المنشات|منشات|منشآت|المطاعم الجديده|الصيدليات الجديده|السوبرماركت الجديد|متاجر جديده)/, kind: 'noura.pending_overview', refs: () => ({}) },
  { key: 'finance_issues', who: 'maryam', ar: 'الفروقات المالية', re: /((مشاكل|فروقات|اختلاف|اخطاء|مشكله).{0,15}(ماليه|المالي|الماليه|الحسابات|الدفع|الفلوس))|((مالي|ماليه).{0,10}(مشاكل|فروقات))/, kind: 'maryam.discrepancy_scan', refs: (t) => ({ days: periodDays(t, 14) }) },
  { key: 'finance', who: 'maryam', ar: 'التقرير المالي', re: /(تقرير مالي|التقرير المالي|الملخص المالي|الحسابات|الايرادات|الدخل|المبيعات|العمولات)/, kind: 'maryam.finance_report', refs: (t) => { const d = periodDays(t, 1); const to = new Date().toISOString().slice(0, 10); const from = new Date(Date.now() - (d - 1) * 86400e3).toISOString().slice(0, 10); return { from, to }; } },
  { key: 'disputes', who: 'omar', ar: 'النزاعات المفتوحة', re: /(نزاع|النزاعات|نزاعات)/, kind: 'omar.open_disputes', refs: () => ({}), fanout: 'complaints' },
  { key: 'complaints', who: 'sarah', ar: 'الشكاوى', re: /(شكاوي|الشكاوي|شكوي|شكاوى|الشكاوى|خدمه العملاء)/, kind: 'sarah.complaints_summary', refs: () => ({}) },
  { key: 'marketing', who: 'lian', ar: 'التسويق والنمو', re: /(تسويق|التسويق|حمله|حملات|نمو|العروض|اكواد الخصم|عملاء جدد)/, kind: 'lian.growth_report', refs: (t) => ({ days: periodDays(t, 30) }) },
  { key: 'audit', who: 'youssef', ar: 'تدقيق عمليات الموظفين', re: /((تدقيق|سجل|مراجعه).{0,15}(الموظفين|العمليات|التنفيذ))/, kind: 'youssef.audit_period', refs: (t) => ({ hours: periodDays(t, 1) * 24 }) },
];
const REVIEW_RE = /(يوسف.{0,25}(يراجع|راجع|يدقق|تدقيق))|((راجع|يراجع|دقق).{0,10}(النتائج|النتايج|الشغل))/;

export function parseCommand(text, onlyEmployee = null) {
  const t = arNorm(text).replace(/[،,.!؟?]/g, ' ');
  const matched = [];
  for (const it of INTENTS) {
    if (onlyEmployee && it.who !== onlyEmployee) continue;
    if (it.re.test(t)) matched.push({ ...it, args: it.refs(t) });
  }
  // Explicit mention of an employee narrows to that employee's intents when several matched.
  return { intents: matched, review: !onlyEmployee && REVIEW_RE.test(t) };
}

export function helpText(onlyEmployee = null) {
  const items = INTENTS.filter((i) => !onlyEmployee || i.who === onlyEmployee);
  if (!items.length) return 'المهام المتاحة لهذا الموظف تُسند من شاشة «إسناد مهمة».';
  return `أقدر أنفّذ الأوامر دي (بأي صياغة قريبة):\n${items.map((i) => `• ${i.ar} — ${EMPLOYEES[i.who].name}`).join('\n')}\nمثال: «أحمد، راجع أداء المناديب الأسبوع دا» أو «خلي عمر يراجع النزاعات المفتوحة، واطلب من يوسف يراجع النتائج».`;
}

const finished = (c) => ['completed', 'failed', 'escalated', 'cancelled', 'waiting_approval'].includes(c.status);
const STATUS_WORD = { completed: '✅', escalated: '⚠️ مُصعّد', failed: '❌ فشل', cancelled: 'ملغاة', waiting_approval: '⏳ بانتظار موافقتك' };

export const AHMED_PLAYBOOKS = {
  // A command from the owner, either to Ahmed (orchestrated) or directly to one employee.
  'ahmed.command': {
    title: (r) => `أمر المدير: ${String(r.text || '').slice(0, 60)}`,
    run(task, ctx) {
      const { text, thread } = task.refs;
      const kids = ctx.children();
      const stage = task.refs.stage || 'plan';
      if (stage === 'plan') {
        const { intents, review } = parseCommand(text);
        if (!intents.length) {
          const reply = `ما فهمت المطلوب بالضبط، فما نفّذت أي حاجة.\n${helpText()}`;
          ctx.say(reply, 'text', 'owner', thread);
          return { done: { summary: reply, understood: false, posted: true } };
        }
        const plan = [];
        for (const it of intents) {
          if (it.who === 'ahmed') {
            const id = ctx.spawnRoot('ahmed', it.kind, { thread }, 'التقرير التنفيذي اليومي');
            plan.push(`${it.ar}: بديت أجهّزه (مهمة #${id})، وبرسله هنا أول ما يكتمل`);
            continue;
          }
          const id = ctx.delegate(it.who, it.kind, it.args, `${it.ar}`);
          if (id) plan.push(`${it.ar} ← ${EMPLOYEES[it.who].name} (مهمة #${id})`);
          if (it.fanout === 'complaints') {
            // Open disputes: one investigation per active complaint without one (max 5 per command).
            for (const c of ctx.uninvestigatedComplaints(5)) {
              const cid = ctx.delegate('omar', 'omar.investigate_complaint', { complaintId: c.id }, `التحقيق في الشكوى ${c.code}`);
              if (cid) plan.push(`التحقيق في ${c.code} ← عمر (مهمة #${cid})`);
            }
          }
        }
        ctx.say(`تمام يا مدير. الخطة:\n• ${plan.join('\n• ')}${review ? '\n• بعد ما يخلصوا، يوسف حيراجع النتائج' : ''}`, 'plan', 'owner', thread);
        ctx.setRefs({ stage: review ? 'work_then_review' : 'work' });
        return ctx.children().length ? { wait: true } : { done: { summary: plan.join('\n'), posted: true } };
      }
      if (kids.some((k) => !finished(k))) return { wait: true };
      if (stage === 'work_then_review') {
        for (const k of kids.filter((x) => x.assignee !== 'youssef')) ctx.delegate('youssef', 'youssef.review_task', { taskId: k.id }, `مراجعة جودة مهمة #${k.id}`);
        ctx.setRefs({ stage: 'review' });
        return { wait: true };
      }
      // Consolidate: Ahmed checks that each result is backed by successful recorded operations before reporting it.
      const lines = [];
      for (const k of kids) {
        const v = ctx.verifyChild(k);
        const who = EMPLOYEES[k.assignee].name;
        const summary = k.result?.summary || k.error || '';
        lines.push(`${STATUS_WORD[k.status] || k.status} ${who} — ${k.title}${v.verified ? '' : ` (غير متحقق: ${v.reason})`}\n${summary}`);
      }
      const reply = `يا مدير، دي النتائج بعد ما راجعتها:\n\n${lines.join('\n\n')}`;
      ctx.say(reply, 'result', 'owner', thread);
      return { done: { summary: reply, posted: true, children: kids.map((k) => ({ id: k.id, status: k.status })) } };
    },
  },
};
