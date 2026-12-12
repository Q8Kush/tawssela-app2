// Ahmed — rules-based executive orchestrator. He matches the owner's message against known intents (Sudanese and
// standard Arabic phrasings), delegates to the right employees, waits, verifies their results, and replies once.
// No generative AI is used: unknown requests get a clarification, never a guess. Chat can never approve anything.
import { bossName } from './names.js';
import { arNorm } from '../db.js';
import { EMPLOYEES } from './employees.js';

const periodDays = (t, def) => (/(شهر|30 يوم)/.test(t) ? 30 : /(اسبوع|الاسبوع|7 ايام|سبعه ايام)/.test(t) ? 7 : /(اليوم|النهارده|الليله|يوم واحد)/.test(t) ? 1 : def);

/** Ordered intent table. Each match yields sub-tasks for one employee. */
export const INTENTS = [
  { key: 'daily', who: 'ahmed', ar: 'التقرير اليومي', re: /(تقرير (اليوم|يومي)|التقرير اليومي|ملخص (اليوم|تشغيلي|عام|كامل)|الوضع العام|ملخص العمليات)/, kind: 'ahmed.daily_report', refs: () => ({}) },
  { key: 'courier_perf', who: 'khalid', ar: 'أداء المناديب', re: /((اداء|تقييم|متابعه).{0,15}(مناديب|المناديب|مندوب|السواقين))|((مناديب|المناديب).{0,15}(اداء|تاخير|متاخرين))/, kind: 'khalid.performance', refs: (t) => ({ days: periodDays(t, 7) }) },
  { key: 'courier_pending', who: 'khalid', ar: 'طلبات المناديب', re: /((طلبات|تسجيل|انضمام).{0,12}(مناديب|المناديب|مندوب))/, kind: 'khalid.pending_overview', refs: () => ({}) },
  { key: 'delays', who: 'khalid', ar: 'الطلبات المتأخرة', re: /((طلبات|طلب|اوردرات).{0,12}(متاخر|اتاخر))|(التاخير الحاصل|في تاخير)/, kind: 'khalid.delays', refs: () => ({}) },
  { key: 'ads', who: 'lian', ar: 'الإعلانات والتميز', re: /(اعلان|اعلانات|الاعلانات|التميز|المميزين|بانرات|البانرات|الباقات|باقات|ادفع علي النتيجه|ترويج)/, kind: 'lian.ads_report', refs: (t) => ({ days: periodDays(t, 30) }) },
  { key: 'reg_coupons', who: 'lian', ar: 'أكواد تسجيل المنشآت', re: /((كود|اكواد|كوبون|كوبونات).{0,12}(تسجيل|التسجيل))|(شهر مجاني|تسجيل مجاني)/, kind: 'lian.reg_coupons', refs: () => ({}) },
  { key: 'reg_fees', who: 'noura', ar: 'رسوم تسجيل المنشآت', re: /((رسوم|رسم|ايصالات|ايصال).{0,12}(تسجيل|التسجيل|الانضمام))/, kind: 'noura.reg_fees', refs: () => ({}) },
  { key: 'stores', who: 'noura', ar: 'طلبات انضمام المنشآت', re: /((طلبات|طلب).{0,12}انضمام)|(المنشات|منشات|منشآت|المطاعم الجديده|الصيدليات الجديده|السوبرماركت الجديد|متاجر جديده)/, kind: 'noura.pending_overview', refs: () => ({}) },
  { key: 'finance_issues', who: 'maryam', ar: 'الفروقات المالية', re: /((مشاكل|فروقات|اختلاف|اخطاء|مشكله).{0,15}(ماليه|المالي|الماليه|الحسابات|الدفع|الفلوس))|((مالي|ماليه).{0,10}(مشاكل|فروقات))/, kind: 'maryam.discrepancy_scan', refs: (t) => ({ days: periodDays(t, 14) }) },
  { key: 'finance', who: 'maryam', ar: 'التقرير المالي', re: /(تقرير مالي|التقرير المالي|الملخص المالي|الحسابات|الايرادات|الدخل|المبيعات|العمولات)/, kind: 'maryam.finance_report', refs: (t) => { const d = periodDays(t, 1); const to = new Date().toISOString().slice(0, 10); const from = new Date(Date.now() - (d - 1) * 86400e3).toISOString().slice(0, 10); return { from, to }; } },
  { key: 'disputes', who: 'omar', ar: 'النزاعات المفتوحة', re: /(نزاع|النزاعات|نزاعات)/, kind: 'omar.open_disputes', refs: () => ({}), fanout: 'complaints' },
  { key: 'complaints', who: 'sarah', ar: 'الشكاوى', re: /(شكاوي|الشكاوي|شكوي|شكاوى|الشكاوى|خدمه العملاء)/, kind: 'sarah.complaints_summary', refs: () => ({}) },
  { key: 'marketing', who: 'lian', ar: 'التسويق والنمو', re: /(تسويق|التسويق|حمله|حملات|نمو|العروض|اكواد الخصم|عملاء جدد)/, kind: 'lian.growth_report', refs: (t) => ({ days: periodDays(t, 30) }) },
  { key: 'risk', who: 'hind', ar: 'المخاطر والاحتيال', re: /(مخاطر|المخاطر|احتيال|الاحتيال|تلاعب|مريب|مشبوه|نصب)/, kind: 'hind.risk_scan', refs: (t) => ({ days: Math.min(30, periodDays(t, 7)) }) },
  { key: 'store_perf', who: 'sami', ar: 'أداء المنشآت', re: /((اداء|تقييم|ترتيب|متابعه).{0,15}(المنشات|منشات|المطاعم|المتاجر|الصيدليات|السوبرماركت|الشركاء))|((المطاعم|المتاجر|المنشات).{0,15}(اداء|رفض|بطء|متاخره في التحضير))/, kind: 'sami.performance_report', refs: (t) => ({ days: periodDays(t, 7) }) },
  { key: 'audit', who: 'youssef', ar: 'تدقيق عمليات الموظفين', re: /((تدقيق|سجل|مراجعه).{0,15}(الموظفين|العمليات|التنفيذ))/, kind: 'youssef.audit_period', refs: (t) => ({ hours: periodDays(t, 1) * 24 }) },
];
export const OVERVIEW_KIND = { khalid: 'khalid.performance', noura: 'noura.pending_overview', omar: 'omar.open_disputes', maryam: 'maryam.finance_report', sarah: 'sarah.complaints_summary', youssef: 'youssef.audit_period', lian: 'lian.growth_report', hind: 'hind.risk_scan', sami: 'sami.performance_report' };
const REVIEW_RE = /(يوسف.{0,25}(يراجع|راجع|يدقق|تدقيق))|((راجع|يراجع|دقق).{0,10}(النتائج|النتايج|الشغل))/;

const GREET_RE = /^(\s*(السلام عليكم|سلام|مرحبا|اهلا|اهلين|صباح الخير|مساء الخير|صباحك|مساك|كيفك|كيف الحال|كيف حالك|ازيك|ازيكم|عامل شنو|يا هلا)[\s،,!.]*)+$/;
const THANKS_RE = /(شكرا|مشكور|تسلم|يعطيك العافيه|جزاك الله)/;
const WHO_RE = /(منو انت|من انت|انت منو|شنو شغلك|بتعمل شنو|تقدر تعمل شنو|شنو بتقدر|مهامك|عرفني بنفسك|الفريق منو|منو الفريق)/;
const MEETING_RE = /(اجتماع|اجتمع|نجتمع|ميتنق|ميتنج|meeting|جلسه نقاش|نقعد مع)/;
const ALL_RE = /(الكل|كل الفريق|كل الموظفين|جميع|الجميع|كلكم|كل الناس)/;
export function namedEmployees(text) {
  const t = arNorm(text);
  return Object.keys(EMPLOYEES).filter((k) => k !== 'ahmed' && new RegExp(`(^|[^\\p{L}])(و|ل|ب)?${arNorm(EMPLOYEES[k].name)}([^\\p{L}]|$)`, 'u').test(t));
}
export function smallTalk(text) {
  const t = arNorm(text).trim();
  if (GREET_RE.test(t)) return 'greet';
  if (WHO_RE.test(t)) return 'who';
  if (THANKS_RE.test(t) && t.length < 40) return 'thanks';
  return null;
}
export function meetingRequest(text) {
  const t = arNorm(text);
  if (!MEETING_RE.test(t)) return null;
  const named = namedEmployees(text);
  const participants = named.length && !ALL_RE.test(t) ? named : Object.keys(EMPLOYEES).filter((k) => k !== 'ahmed');
  const about = /(?:عن|حول|بخصوص|بشان|بشأن|لمناقشه|لمناقشة)\s+(.{3,140})$/.exec(String(text).replace(/\s+/g, ' '));
  return { participants, topic: about ? about[1].replace(/[.؟?!]+$/, '') : `اجتماع عام مع ${participants.map((k) => EMPLOYEES[k].name).join(' و')}` };
}

export function parseCommand(text, onlyEmployee = null) {
  const t = arNorm(text).replace(/[،,.!؟?]/g, ' ');
  const matched = [];
  for (const it of INTENTS) {
    if (onlyEmployee && it.who !== onlyEmployee) continue;
    if (it.re.test(t)) matched.push({ ...it, args: it.refs(t) });
  }
  // «أداء المنشآت» is Sami's; it is not a request for onboarding applications unless those are named too.
  if (matched.some((m) => m.key === 'store_perf') && !/(انضمام|جديد)/.test(t)) matched.splice(0, matched.length, ...matched.filter((m) => m.key !== 'stores'));
  // Explicit mention of an employee narrows to that employee's intents when several matched.
  return { intents: matched, review: !onlyEmployee && REVIEW_RE.test(t) };
}

export function helpText(onlyEmployee = null) {
  const items = INTENTS.filter((i) => !onlyEmployee || i.who === onlyEmployee);
  if (!items.length) return 'المهام المتاحة لهذا الموظف تُسند من شاشة «إسناد مهمة».';
  return `بدون الذكاء الاصطناعي أقدر أنفّذ الأوامر دي (بأي صياغة قريبة)، زائد الاجتماعات والسؤال عن أي زميل بالاسم:\n${items.map((i) => `• ${i.ar} — ${EMPLOYEES[i.who].name}`).join('\n')}\nمثال: «أحمد، راجع أداء المناديب الأسبوع دا» أو «خلي عمر يراجع النزاعات المفتوحة، واطلب من يوسف يراجع النتائج».`;
}

const finished = (c) => ['completed', 'failed', 'escalated', 'cancelled', 'waiting_approval'].includes(c.status);
const STATUS_WORD = { completed: '✅', escalated: '⚠️ مُصعّد', failed: '❌ فشل', cancelled: 'ملغاة', waiting_approval: '⏳ بانتظار موافقتك' };

export const AHMED_PLAYBOOKS = {
  // Rules fallback for a chat turn (used when no AI provider answered, or to recover an interrupted AI turn).
  'agent.chat': {
    title: (r) => `محادثة: ${String(r.text || '').slice(0, 60)}`,
    run(task, ctx) {
      if (task.assignee === 'ahmed') return AHMED_PLAYBOOKS['ahmed.command'].run(task, ctx);
      const who = task.assignee;
      const { text, thread } = task.refs;
      const talk = smallTalk(text || '');
      if (talk) {
        const reply = talk === 'thanks' ? `العفو يا ${bossName()}.` : `مرحب يا ${bossName()}، أنا ${EMPLOYEES[who].name} — ${EMPLOYEES[who].title}. ${EMPLOYEES[who].scope}`;
        ctx.say(reply, 'text', 'owner', thread);
        return { done: { summary: reply, posted: true } };
      }
      const { intents } = parseCommand(text || '', who);
      const list = intents.length ? intents : [{ who, ar: `ملخص ${EMPLOYEES[who].name}`, kind: OVERVIEW_KIND[who], args: {} }];
      const ids = list.filter((i) => i.kind).map((i) => ctx.spawnRoot(who, i.kind, { ...i.args, thread }, i.ar));
      const reply = intents.length ? `حاضر يا ${bossName()}، بديت في: ${list.map((i) => i.ar).join('، ')}.` : `يا ${bossName()}، الطلب دا محتاج الذكاء الاصطناعي وهو غير متاح الآن، فسجلته وبرسل ليك ملخص قسمي الحالي من البيانات.`;
      ctx.say(`${reply} (مهمة ${ids.map((i) => `#${i}`).join('، ')})`, 'plan', 'owner', thread);
      return { done: { summary: reply, posted: true } };
    },
  },
  // A command from the owner, either to Ahmed (orchestrated) or directly to one employee.
  'ahmed.command': {
    title: (r) => `أمر المدير: ${String(r.text || '').slice(0, 60)}`,
    run(task, ctx) {
      const { text, thread } = task.refs;
      const kids = ctx.children();
      const stage = task.refs.stage || 'plan';
      if (stage === 'plan') {
        const talk = smallTalk(text);
        if (talk) {
          const brief = ctx.briefing();
          const reply = talk === 'who'
            ? `أنا أحمد، المدير التنفيذي للمكتب الإلكتروني. بستلم أوامرك، بوزّعها على الفريق، بتابع التنفيذ وبراجع النتائج قبل ما أرفعها ليك. الفريق:\n${Object.entries(EMPLOYEES).filter(([k]) => k !== 'ahmed').map(([, e]) => `• ${e.name} — ${e.title}`).join('\n')}\n\n${helpText()}`
            : talk === 'thanks' ? `العفو يا ${bossName()}، تحت أمرك في أي وقت.` : `وعليكم السلام ومرحب يا ${bossName()} 🌷 دا الوضع الآن:\n${brief}`;
          ctx.say(reply, 'text', 'owner', thread);
          return { done: { summary: reply, posted: true } };
        }
        const meet = meetingRequest(text);
        if (meet) {
          const m = ctx.startMeeting(meet.topic, meet.participants);
          const reply = `تمام يا ${bossName()}، بديت الاجتماع رقم ${m.id} مع ${meet.participants.map((k) => EMPLOYEES[k].name).join('، ')}. ادخل تبويب «الاجتماعات» عشان تتابع وتشارك — كل زميل حيعرض ملخص قسمه.`;
          ctx.say(reply, 'plan', 'owner', thread);
          return { done: { summary: reply, posted: true, meetingId: m.id } };
        }
        let { intents, review } = parseCommand(text);
        if (!intents.length) {
          const named = namedEmployees(text);
          intents = named.map((k) => ({ who: k, ar: `ملخص ${EMPLOYEES[k].name}`, kind: OVERVIEW_KIND[k], args: {} })).filter((i) => i.kind);
        }
        if (!intents.length) {
          // Not matched by any rule: never drop the request — record it for follow-up and give the current picture.
          const followId = ctx.followUp(text);
          const reply = `يا ${bossName()}، سجلت طلبك «${String(text).slice(0, 120)}» كمهمة متابعة رقم #${followId} عشان ما يضيع، وحتشوفه في «المهام المُصعّدة». الطلبات الحرة دي محتاجة الذكاء الاصطناعي، وهو غير متاح في اللحظة دي (بيرجع تلقائياً أول ما يتوفر مزوّد).\nفي الأثناء، دا آخر وضع:\n${ctx.briefing()}\n\n${helpText()}`;
          ctx.say(reply, 'text', 'owner', thread);
          return { done: { summary: reply, posted: true, followUp: followId } };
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
        ctx.say(`تمام يا ${bossName()}. الخطة:\n• ${plan.join('\n• ')}${review ? '\n• بعد ما يخلصوا، يوسف حيراجع النتائج' : ''}`, 'plan', 'owner', thread);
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
      const reply = `يا ${bossName()}، دي النتائج بعد ما راجعتها:\n\n${lines.join('\n\n')}`;
      ctx.say(reply, 'result', 'owner', thread);
      return { done: { summary: reply, posted: true, children: kids.map((k) => ({ id: k.id, status: k.status })) } };
    },
  },
};
