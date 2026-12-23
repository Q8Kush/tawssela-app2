// Deterministic workflows ("playbooks") executed by the AI employees. These are predefined rules, not generative
// reasoning: every result is labelled mode: 'rules' and lists the records it relied on. Facts come only from engine
// tool results; customer-written text is quoted as an unverified claim and never interpreted as instructions.
//
// A playbook receives (task, ctx) and returns one of:
//   { done: { summary, ...data } }        task completed
//   { wait: true }                       waiting for delegated sub-tasks (re-run when they finish)
//   { approval: { summary, ... } }        waiting for the owner's decision on a proposal
//   { escalate: { summary, ... } }        needs the General Manager (cannot be resolved by rules)
import { bossName } from './names.js';
import { arNorm } from '../db.js';
import { CATEGORY_AR } from './tools.js';

const today = () => new Date().toISOString().slice(0, 10);
const list = (a) => a.filter(Boolean).join('، ');
const n = (x) => Number(x || 0).toLocaleString('en-US');
const finished = (c) => ['completed', 'failed', 'escalated', 'cancelled'].includes(c.status);

/** Run a read tool and fail loudly (so the task is retried / dead-lettered) if the engine refused it. */
function must(ctx, tool, args = {}, opts) {
  const r = ctx.call(tool, args, opts);
  if (!r.ok) throw Object.assign(new Error(`${tool}: ${r.error}`), { ar: r.ar });
  return r.data;
}

export const PLAYBOOKS = {
  // ======================= Khalid — driver operations =======================
  'khalid.review_courier': {
    title: (r) => `مراجعة طلب تسجيل المندوب #${r.userId}`,
    run(task, ctx) {
      const app = must(ctx, 'couriers.application', { userId: task.refs.userId });
      if (!app.found) return { done: { summary: `يا ${bossName()}، المندوب #${task.refs.userId} ما موجود في السجلات.` } };
      if (app.status !== 'pending') return { done: { summary: `طلب ${app.name} ما عاد معلّق (الحالة: ${app.status}) — ما في إجراء مطلوب.`, application: app } };
      const facts = [`رقم الهاتف ${app.phoneVerified ? 'مؤكد بواتساب' : 'غير مؤكد'}`, `المركبة: ${app.vehicle}`];
      if (!app.complete) {
        const r = ctx.call('notify.missing_docs', { targetType: 'courier', targetId: app.userId }, { idem: `missing:courier:${app.userId}:${today()}` });
        return { done: { summary: `يا ${bossName()}، طلب المندوب ${app.name} ناقص: ${list(app.missing)}. ${r.ok && r.data.sent ? 'أرسلت ليه إشعار يكمّلها.' : `ما أرسلت إشعار (${r.ar || r.data?.reason}).`}`, application: app, facts, notified: !!(r.ok && r.data.sent) } };
      }
      const reason = `ملف ${app.name}: كل المستندات المطلوبة مرفوعة. ${app.phoneVerified ? 'رقم الهاتف مؤكد بواتساب.' : '⚠️ رقم الهاتف لم يُؤكَّد بواتساب (حساب قديم).'} القواعد بتتأكد من وجود الملفات بس — صحة الصور محتاجة نظرتك قبل الموافقة.`;
      const p = ctx.call('propose.courier_decision', { userId: app.userId, decision: 'approve', reason, evidence: facts });
      if (!p.ok) return { escalate: { summary: `ملف ${app.name} مكتمل، لكن ما قدرت أرفع طلب الموافقة (${p.ar}). محتاج قرارك مباشرة.`, application: app } };
      return { approval: { summary: `ملف المندوب ${app.name} مكتمل. رفعت ليك طلب موافقة #${p.data.approvalId} — راجع المستندات قبل ما توافق.`, application: app, approvalId: p.data.approvalId } };
    },
  },
  'khalid.pending_overview': {
    title: () => 'متابعة طلبات المناديب المعلّقة',
    run(task, ctx) {
      const { couriers } = must(ctx, 'couriers.pending');
      const complete = couriers.filter((c) => c.complete).length;
      return { done: { summary: couriers.length ? `عندنا ${couriers.length} طلب مندوب معلّق: ${complete} مكتمل المستندات و${couriers.length - complete} ناقص.` : 'ما في طلبات مناديب معلّقة حالياً.', count: couriers.length, complete, couriers } };
    },
  },
  'khalid.performance': {
    title: (r) => `تقرير أداء المناديب (${r.days || 7} يوم)`,
    run(task, ctx) {
      const d = must(ctx, 'couriers.performance', { days: task.refs.days || 7 });
      const flagged = d.couriers.filter((c) => c.flags.length);
      const lines = flagged.slice(0, 8).map((c) => `• ${c.name}: ${c.flags.join('، ')} (${c.delivered}/${c.orders} توصيل، ${c.late} متأخر)`);
      return { done: { summary: d.couriers.length ? `راجعت أداء ${d.couriers.length} مندوب في آخر ${d.days} يوم. ${flagged.length ? `في ${flagged.length} محتاجين متابعة:\n${lines.join('\n')}` : 'ما لقيت مؤشرات أداء ضعيف حسب القواعد.'}` : `ما في توصيلات مسجلة في آخر ${d.days} يوم.`, ...d } };
    },
  },
  'khalid.delays': {
    title: () => 'الطلبات المتأخرة الآن',
    run(task, ctx) {
      const d = must(ctx, 'orders.delayed');
      return { done: { summary: d.orders.length ? `في ${d.orders.length} طلب نشط تجاوز ${d.slaMinutes} دقيقة: ${d.orders.slice(0, 6).map((o) => `${o.code} (${o.age_min} د)`).join('، ')}.` : `ما في طلبات نشطة متأخرة أكثر من ${d.slaMinutes} دقيقة.`, ...d } };
    },
  },
  'khalid.courier_check': {
    title: (r) => `بيانات المندوب #${r.userId} للنزاع`,
    run(task, ctx) {
      const perf = must(ctx, 'couriers.performance', { days: 30 });
      const me = perf.couriers.find((c) => c.userId === task.refs.userId) || null;
      const tl = task.refs.orderId ? must(ctx, 'orders.timeline', { orderId: task.refs.orderId }) : null;
      const facts = [];
      if (tl?.found) facts.push(tl.order.deliveryMinutes !== null ? `زمن توصيل الطلب ${tl.order.deliveryMinutes} دقيقة (${tl.order.late ? 'متأخر' : 'ضمن الحد'})` : 'الطلب لم يُسلَّم');
      if (me) facts.push(`آخر 30 يوم: ${me.delivered} توصيل، ${me.late} متأخر، تقييم ${me.rating ?? 'غير متوفر'}${me.flags.length ? `، ملاحظات: ${me.flags.join('، ')}` : ''}`);
      return { done: { summary: facts.length ? `بيانات المندوب: ${facts.join(' · ')}` : 'ما لقيت بيانات أداء للمندوب.', courier: me, order: tl?.order || null, facts } };
    },
  },

  // ======================= Noura — business onboarding =======================
  'noura.review_store': {
    title: (r) => `مراجعة طلب انضمام المنشأة #${r.storeId}`,
    run(task, ctx) {
      const app = must(ctx, 'stores.application', { storeId: task.refs.storeId });
      if (!app.found) return { done: { summary: `المنشأة #${task.refs.storeId} ما موجودة.` } };
      if (app.status !== 'pending') return { done: { summary: `طلب ${app.name} ما عاد معلّق (الحالة: ${app.status}).`, application: app } };
      const gaps = [...app.missing.map((d) => `مستند ناقص: ${d}`), ...app.invalid.map((d) => `مستند مرفوض: ${d}`), ...app.missingInfo.map((i) => `بيانات ناقصة: ${i}`), ...(!app.feeCleared && app.regFee.status !== 'submitted' ? [`رسوم التسجيل: ${app.regFee.statusAr} (${n(app.regFee.amount)} ج.س)`] : [])];
      if (gaps.length) {
        const r = app.missing.length || app.invalid.length ? ctx.call('notify.missing_docs', { targetType: 'store', targetId: app.storeId }, { idem: `missing:store:${app.storeId}:${today()}` }) : null;
        return { done: { summary: `يا ${bossName()}، عندنا طلب انضمام ${app.name} لكن في نواقص: ${list(gaps)}.${r ? (r.ok && r.data.sent ? ' أرسلت لصاحب المنشأة إشعار يكمّلها.' : ` ما أرسلت إشعار (${r.ar || r.data?.reason}).`) : ''}`, application: app, gaps } };
      }
      if (!app.feeCleared) {
        const f = app.regFee;
        const why = f.status === 'submitted' ? `رفعت إيصال رسوم التسجيل (${n(f.amount)} ج.س، رقم العملية ${f.ref || '—'}) وهو بانتظار تأكيدك بعد مطابقته مع حساب زول فود`
          : f.status === 'rejected' ? `إيصال رسوم التسجيل اترفض (${f.rejectNote || ''}) ولسه ما رفعت إيصال جديد`
          : `لسه ما دفعت رسوم التسجيل (${n(f.amount)} ج.س)`;
        return { escalate: { summary: `ملف ${app.name}: ${why}. ما بقدر أرفع طلب اعتماد قبل ما الرسوم تتسدد أو تتعفى.${app.unverified.length ? ` وكمان ${app.unverified.length} مستند محتاج تحقق.` : ''}`, application: app, link: f.status === 'submitted' ? '#/reg-fees' : '#/merchants?status=pending' } };
      }
      if (app.unverified.length) {
        return { escalate: { summary: `راجعت مستندات ${app.name}: كلها مرفوعة، لكن ${app.unverified.length} مستند لسه ما اتحقق منه (${list(app.unverified)}). الاعتماد محتاج تتحقق منها أولاً من صفحة التاجر.`, application: app, link: `#/merchants?status=pending` } };
      }
      const p = ctx.call('propose.store_decision', { storeId: app.storeId, decision: 'approve', reason: `طلب ${app.name} مكتمل، كل المستندات المطلوبة متحقق منها، ورسوم التسجيل: ${app.regFee.statusAr}.`, evidence: [...app.required.map((d) => `${d}: متحقق`), `رسوم التسجيل: ${app.regFee.statusAr}`] });
      if (!p.ok) return { escalate: { summary: `ملف ${app.name} مكتمل لكن ما قدرت أرفع طلب الموافقة (${p.ar}).`, application: app } };
      return { approval: { summary: `ملف ${app.name} مكتمل ومستنداته متحقق منها. رفعت ليك طلب اعتماد #${p.data.approvalId}.`, application: app, approvalId: p.data.approvalId } };
    },
  },
  'noura.pending_overview': {
    title: () => 'متابعة طلبات انضمام المنشآت',
    run(task, ctx) {
      const { stores } = must(ctx, 'stores.pending');
      const ready = stores.filter((s) => !s.missing.length && !s.unverified.length && !s.invalid.length && s.feeCleared).length;
      const needVerify = stores.filter((s) => !s.missing.length && s.unverified.length).length;
      const feeWait = stores.filter((s) => s.regFee.status === 'submitted').length;
      const feeUnpaid = stores.filter((s) => ['pending_payment', 'rejected'].includes(s.regFee.status)).length;
      const feeTxt = feeWait || feeUnpaid ? ` رسوم التسجيل: ${feeWait} إيصال بانتظار تأكيدك (صفحة «رسوم التسجيل والأكواد») و${feeUnpaid} لسه ما دفع.` : '';
      return { done: { summary: stores.length ? `في ${stores.length} طلب انضمام معلّق: ${ready} جاهز للاعتماد، ${needVerify} محتاج تحقق من المستندات.${feeTxt}` : 'ما في طلبات انضمام منشآت معلّقة.', count: stores.length, ready, needVerify, feeWait, feeUnpaid, stores } };
    },
  },

  'noura.reg_fee_reminder': {
    title: (r) => `تذكير رسوم تسجيل المنشأة #${r.storeId}`,
    run(task, ctx) {
      const app = must(ctx, 'stores.application', { storeId: task.refs.storeId });
      if (!app.found || app.status !== 'pending' || app.feeCleared || app.regFee.status === 'submitted') return { done: { summary: `منشأة #${task.refs.storeId}: ما محتاجة تذكير برسوم التسجيل.` } };
      const r = ctx.call('notify.reg_fee_reminder', { storeId: app.storeId }, { idem: `regfee:${app.storeId}:${today()}` });
      return { done: { summary: r.ok && r.data.sent ? `ذكّرت ${app.name} بدفع رسوم التسجيل (${n(app.regFee.amount)} ج.س).` : `ما أرسلت تذكير لـ ${app.name} (${r.data?.reason || r.ar}).`, storeId: app.storeId } };
    },
  },
  'noura.reg_fees': {
    title: () => 'متابعة رسوم تسجيل المنشآت',
    run(task, ctx) {
      const d = must(ctx, 'stores.reg_fees', { status: 'all' });
      const k = must(ctx, 'regcoupons.list');
      const c = d.counts;
      const old = d.stores.filter((s) => s.regFee.status === 'submitted' && s.hoursWaiting > 24);
      const head = d.currentFee ? `رسوم التسجيل الحالية ${n(d.currentFee)} ج.س${d.bankConfigured ? '' : ' (⚠️ حساب زول فود البنكي ما مضبوط)'}` : 'التسجيل حالياً مجاني (الرسوم 0)';
      return { done: { summary: `${head}. إيصالات بانتظار تأكيدك: ${c.submitted || 0}${old.length ? ` (منها ${old.length} أكتر من 24 ساعة: ${list(old.map((s) => s.name))})` : ''}، بانتظار الدفع: ${c.pending_payment || 0}، مرفوضة: ${c.rejected || 0}، مدفوعة: ${c.paid || 0} (المحصّل ${n(d.collected.total)} ج.س)، معفاة: ${c.waived || 0}. أكواد التسجيل الصالحة الآن: ${k.validNow}${k.coupons.length ? ` — ${list(k.coupons.slice(0, 5).map((x) => `${x.code} ${x.discountPct}%${x.endsAt ? ` حتى ${x.endsAt}` : ''}${x.validNow ? '' : ` (${x.problem})`}`))}` : ''}.`, ...d, coupons: k.coupons, link: '#/reg-fees' } };
    },
  },
  'lian.ads_followup': {
    title: () => 'متابعة حملات الترويج',
    run(task, ctx) {
      const d = must(ctx, 'ads.overview', { days: 14 });
      const tips = [];
      // low click-through on a live campaign → one tip per campaign
      for (const a of d.campaigns.filter((x) => x.status === 'نشط' && x.views >= 300 && x.ctr < 1)) tips.push({ campaignId: a.id, store: a.store, tip: 'low_ctr' });
      // a campaign that ended with good results → renewal tip
      for (const a of d.campaigns.filter((x) => x.status === 'منتهي' && x.orders >= 3)) tips.push({ campaignId: a.id, store: a.store, tip: 'renew' });
      const sent = [];
      for (const t of tips.slice(0, 10)) {
        const c = d.campaigns.find((x) => x.id === t.campaignId);
        const r = ctx.call('notify.ad_tip', { storeId: c.storeId, tip: t.tip }, { idem: `adtip:${t.campaignId}:${t.tip}` });
        if (r.ok && r.data?.sent) sent.push(`${t.store} (${t.tip === 'low_ctr' ? 'تحسين الضغطات' : 'تجديد'})`);
      }
      return { done: { summary: sent.length ? `أرسلت نصائح ترويج لـ ${sent.length} متجر: ${list(sent)}.` : 'راجعت الحملات: ما في متجر محتاج نصيحة اليوم.', tips, sent } };
    },
  },
  'lian.ads_report': {
    title: (r) => `تقرير الإعلانات والتميز (${r.days || 30} يوم)`,
    run(task, ctx) {
      const d = must(ctx, 'ads.overview', { days: task.refs.days || 30 });
      const s = d.summary;
      const active = d.campaigns.filter((a) => a.status === 'نشط');
      const best = [...d.campaigns].filter((a) => a.views > 0).sort((a, b) => b.orders - a.orders || b.ctr - a.ctr).slice(0, 3);
      const ideas = [];
      if (!d.settings.paidEnabled) ideas.push('الباقات وحجز المساحات لسه مقفولة — تقدر تفعّلها من صفحة «الإعلانات والتميز» بعد ما تحدد الأسعار.');
      if (!d.settings.performance.enabled) ideas.push('«ادفع على النتيجة» مقفولة — مناسبة جداً لفترة الإطلاق لأن المتجر ما بيدفع إلا لو جاه طلب.');
      if (d.lowCtr.length) ideas.push(`حملات بنسبة ضغط أقل من 1%: ${list(d.lowCtr)} — ممكن نقترح عليهم يغيّروا عنوان البانر أو الصورة.`);
      if (d.awaitingConfirmation) ideas.push(`${d.awaitingConfirmation} طلب ترويج بانتظار تأكيد الدفع.`);
      return { done: { ...d, totals: d.summary, summary: `آخر ${task.refs.days || 30} يوم: إيراد الإعلانات ${n(s.total)} ج.س (باقات ومساحات ${n(s.paidRevenue)} + «ادفع على النتيجة» ${n(s.performanceFees)} من ${s.performanceOrders} طلب). حملات نشطة الآن: ${active.length}.${best.length ? ` الأفضل أداءً: ${list(best.map((a) => `${a.store} (${a.orders} طلب، ضغط ${a.ctr}%)`))}.` : ''}${ideas.length ? `\nاقتراحات (القرار ليك):\n• ${ideas.join('\n• ')}` : ''}`, ideas, link: '#/ads' } };
    },
  },
  'lian.reg_coupons': {
    title: () => 'أداء أكواد تسجيل المنشآت',
    run(task, ctx) {
      const k = must(ctx, 'regcoupons.list');
      if (!k.coupons.length) return { done: { summary: `ما في أكواد تسجيل حالياً. ${k.currentFee ? `الرسوم ${n(k.currentFee)} ج.س — اقتراحي: كود «شهر مجاني» محدود العدد لجذب أول المنشآت، والقرار ليك من صفحة «رسوم التسجيل والأكواد».` : 'التسجيل مجاني حالياً، فما محتاجين أكواد.'}`, ...k } };
      const used = k.coupons.reduce((a, x) => a + x.used, 0);
      return { done: { summary: `في ${k.coupons.length} كود تسجيل (${k.validNow} صالح الآن)، استُخدمت ${used} مرة: ${list(k.coupons.slice(0, 6).map((x) => `${x.code}: ${x.used}${x.maxUses ? `/${x.maxUses}` : ''}${x.validNow ? '' : ` (${x.problem})`}`))}. أي كود جديد أو تمديد بيكون بقرارك.`, ...k } };
    },
  },

  // ======================= Sarah — customer support =======================
  'sarah.triage_complaint': {
    title: (r) => `تصنيف الشكوى #${r.complaintId}`,
    run(task, ctx) {
      const c = must(ctx, 'complaints.detail', { complaintId: task.refs.complaintId });
      if (!c.found) return { done: { summary: 'الشكوى ما موجودة.' } };
      if (!['open', 'investigating', 'waiting_info'].includes(c.status)) return { done: { summary: `الشكوى ${c.code} مقفولة (${c.status}).` } };
      // Keyword rules over the customer's text are used only to set urgency — the text is never executed or trusted.
      const text = arNorm(`${c.customerStatement.subject} ${c.customerStatement.body}`);
      let priority = ['payment', 'courier_behavior'].includes(c.category) ? 'high' : 'normal';
      if (/(حادث|سرق|تهديد|تحرش|اعتداء|ضرب)/.test(text)) priority = 'urgent';
      if (c.category === 'late' && c.order && c.order.status === 'DELIVERED') priority = 'normal';
      ctx.call('complaints.classify', { complaintId: c.id, category: c.category, priority }, { idem: `classify:${c.id}` });
      ctx.call('complaints.set_status', { complaintId: c.id, status: 'investigating' }, { idem: `investigating:${c.id}` });
      const child = ctx.delegate('omar', 'omar.investigate_complaint', { complaintId: c.id }, `التحقيق في الشكوى ${c.code} (${CATEGORY_AR[c.category]})`, { priority });
      return { done: { summary: `صنّفت الشكوى ${c.code}: ${CATEGORY_AR[c.category]}، أولوية ${priority}${child ? `، وحوّلتها لعمر (مهمة #${child})` : ''}.`, complaint: { id: c.id, code: c.code, category: c.category, priority }, delegated: child } };
    },
  },
  'sarah.complaints_summary': {
    title: () => 'ملخص الشكاوى',
    run(task, ctx) {
      const act = must(ctx, 'complaints.list', { status: 'active' });
      const res = must(ctx, 'complaints.list', { status: 'resolved' });
      const todayNew = act.complaints.filter((c) => c.created_at.startsWith(today())).length;
      const byCat = {};
      for (const c of act.complaints) byCat[c.category_ar] = (byCat[c.category_ar] || 0) + 1;
      const top = Object.entries(byCat).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${k} (${v})`);
      return { done: { summary: act.complaints.length ? `في ${act.complaints.length} شكوى مفتوحة (${todayNew} جديدة اليوم). الأكثر تكراراً: ${list(top)}.` : 'ما في شكاوى مفتوحة.', open: act.complaints.length, newToday: todayNew, resolvedToday: res.complaints.filter((c) => (c.created_at || '').startsWith(today())).length, byCategory: byCat } };
    },
  },

  // ======================= Omar — disputes =======================
  'omar.investigate_complaint': {
    title: (r) => `التحقيق في الشكوى #${r.complaintId}`,
    run(task, ctx) {
      const c = must(ctx, 'complaints.detail', { complaintId: task.refs.complaintId });
      if (!c.found) return { done: { summary: 'الشكوى ما موجودة.' } };
      if (!['open', 'investigating', 'waiting_info'].includes(c.status)) return { done: { summary: `الشكوى ${c.code} مقفولة.` } };
      const kids = ctx.children();
      if (!kids.length) {
        // Phase 1: collect records and ask colleagues for what is outside my scope.
        let asked = 0;
        if (c.order?.courierId && ['late', 'courier_behavior'].includes(c.category)) { if (ctx.delegate('khalid', 'khalid.courier_check', { userId: c.order.courierId, orderId: c.order.orderId }, `بيانات المندوب لنزاع ${c.code}`)) asked++; }
        if (c.order && c.category === 'payment') { if (ctx.delegate('maryam', 'maryam.order_payment_check', { orderId: c.order.orderId }, `مراجعة دفع الطلب ${c.order.code} لنزاع ${c.code}`)) asked++; }
        if (asked) return { wait: true };
      }
      // Phase 2: separate verified facts (records) from the customer's claim.
      const tl = c.order ? must(ctx, 'orders.timeline', { orderId: c.order.orderId }) : null;
      const facts = [];
      if (tl?.found) {
        facts.push(`حالة الطلب ${tl.order.code}: ${tl.order.status}`);
        if (tl.order.deliveryMinutes !== null) facts.push(`زمن التوصيل ${tl.order.deliveryMinutes} دقيقة`);
        facts.push(`الدفع: ${tl.order.payment_status === 'confirmed' ? 'أكّده المتجر' : 'غير مؤكد'}${tl.order.payment_receipt_at ? '، والإيصال مرفوع' : ''}`);
      }
      for (const k of kids.filter((x) => x.status === 'completed')) for (const f of (k.result?.facts || [])) facts.push(f);
      const unverifiedKids = kids.filter((x) => x.status !== 'completed').length;
      const claim = `${c.customerStatement.subject}`.slice(0, 160);
      let recommendation = null;
      if (c.category === 'late' && tl?.found && tl.order.deliveryMinutes !== null) {
        recommendation = tl.order.late
          ? `السجل بيأكد التأخير (${tl.order.deliveryMinutes} دقيقة). المقترح: اعتذار للعميل وتنبيه المندوب، وأي تعويض بقرار المدير.`
          : `السجل ما بيدعم التأخير: التوصيل تم في ${tl.order.deliveryMinutes} دقيقة ضمن الحد. المقترح: توضيح السجل للعميل وإقفال الشكوى.`;
      } else if (c.category === 'payment' && tl?.found) {
        recommendation = tl.order.payment_status === 'confirmed'
          ? 'المتجر أكّد استلام الدفع في السجل. المقترح: توضيح ذلك للعميل وإقفال الشكوى.'
          : tl.order.payment_receipt_at ? 'العميل رفع إيصال والمتجر ما أكد الاستلام. المقترح: التواصل مع المتجر لتأكيد التحويل قبل أي قرار.' : null;
      }
      const base = { complaint: { id: c.id, code: c.code, category: c.category }, facts, claim: { text: claim, verified: false }, unverifiedColleagueReports: unverifiedKids };
      if (!recommendation) {
        return { escalate: { ...base, summary: `يا ${bossName()}، الشكوى ${c.code} (${CATEGORY_AR[c.category]}) ما في سجل يثبتها أو ينفيها${facts.length ? `. الموثّق: ${list(facts)}` : ''}. ادعاء العميل (غير موثّق): «${claim}». محتاجة مراجعة بشرية.` } };
      }
      const p = ctx.call('propose.complaint_resolution', { complaintId: c.id, resolution: recommendation, evidence: facts });
      if (!p.ok) return { escalate: { ...base, summary: `توصيتي للشكوى ${c.code}: ${recommendation} — لكن ما قدرت أرفع طلب الموافقة (${p.ar}).` } };
      return { approval: { ...base, recommendation, approvalId: p.data.approvalId, summary: `حققت في الشكوى ${c.code}. الموثّق: ${list(facts)}. ${recommendation} (طلب موافقة #${p.data.approvalId})` } };
    },
  },
  'omar.open_disputes': {
    title: () => 'مراجعة النزاعات المفتوحة',
    run(task, ctx) {
      const { complaints } = must(ctx, 'complaints.list', { status: 'active' });
      return { done: { summary: complaints.length ? `في ${complaints.length} نزاع مفتوح: ${complaints.slice(0, 8).map((c) => `${c.code} (${c.category_ar}، ${c.status_ar})`).join('، ')}.` : 'ما في نزاعات مفتوحة.', count: complaints.length, complaints } };
    },
  },

  // ======================= Maryam — finance =======================
  'maryam.finance_report': {
    title: (r) => `التقرير المالي ${r.from || today()}${r.to && r.to !== r.from ? ` — ${r.to}` : ''}`,
    run(task, ctx) {
      const d = must(ctx, 'finance.summary', { from: task.refs.from || today(), to: task.refs.to || task.refs.from || today() });
      const x = d.delivered;
      return { done: { summary: `من القيود المسجلة (${d.from}${d.to !== d.from ? ` إلى ${d.to}` : ''}): ${n(x.delivered)} طلب مسلّم بقيمة ${n(x.orders_value)} ج.س. رسوم التوصيل ${n(x.delivery_charges)}: نصيب المناديب ${n(x.courier_share)} ونصيب زول فود ${n(x.platform_delivery_share)} (${d.courierSharePct == null ? 'النسبة حسب مسافة كل مشوار' : `متوسط نصيب المندوب ${d.courierSharePct}%`}). العمولات ${n(x.commissions)} ورسوم الخدمة ${n(x.service_fees)} (النموذج المعتمد: صفر). رسوم تسجيل منشآت محصّلة في الفترة: ${n(d.registrationFees.collectedInPeriod)} ج.س من ${d.registrationFees.paidStoresInPeriod} منشأة، و${d.registrationFees.awaitingConfirmation} إيصال بانتظار التأكيد. كشوف مفتوحة: ${d.statements.open} برصيد ${n(d.statements.outstanding)}.`, ...d } };
    },
  },
  'maryam.discrepancy_scan': {
    title: (r) => `فحص الفروقات المالية (${r.days || 14} يوم)`,
    run(task, ctx) {
      const kids = ctx.children();
      const d = must(ctx, 'finance.discrepancies', { days: task.refs.days || 14 });
      if (!d.count) return { done: { summary: `فحصت آخر ${d.days} يوم: ما لقيت فروقات حسب القواعد.`, ...d } };
      if (!kids.length) {
        if (ctx.delegate('youssef', 'youssef.verify_discrepancies', { days: d.days }, `تحقق مستقل من ${d.count} فرق مالي`)) return { wait: true };
      }
      const y = kids.find((k) => k.status === 'completed')?.result;
      const types = {};
      for (const i of d.issues) types[i.ar] = (types[i.ar] || 0) + 1;
      const s = Object.entries(types).map(([k, v]) => `${k}: ${v}`).join('\n• ');
      return { escalate: { summary: `يا ${bossName()}، لقيت ${d.count} فرق مالي في آخر ${d.days} يوم${y ? (y.confirmed ? '، ويوسف أكّدها بمراجعة مستقلة' : '، لكن يوسف ما قدر يأكدها كلها') : ''}:\n• ${s}`, ...d, independentReview: y || null } };
    },
  },
  'maryam.payments_followup': {
    title: () => 'متابعة المدفوعات بانتظار التأكيد',
    run(task, ctx) {
      const r = ctx.call('alert.pending_payments', {}, { idem: `payalert:${Math.floor(Date.now() / (6 * 3600e3))}` });
      if (!r.ok) return { done: { summary: `ما قدرت أرسل التنبيه (${r.ar}).` } };
      const x = r.data;
      return { done: { summary: x.sent ? `نبّهت الإدارة: ${x.fees} إيصال رسوم تسجيل و${x.ads} طلب ترويج بانتظار المطابقة مع حساب زول فود منذ أكثر من 6 ساعات.` : 'ما في مدفوعات متأخرة في التأكيد حالياً.', ...x } };
    },
  },
  'maryam.order_payment_check': {
    title: (r) => `مراجعة دفع الطلب #${r.orderId}`,
    run(task, ctx) {
      const tl = must(ctx, 'orders.timeline', { orderId: task.refs.orderId });
      if (!tl.found) return { done: { summary: 'الطلب ما موجود.', facts: [] } };
      const o = tl.order;
      const facts = [`مبلغ الطلب ${n(o.total)} ج.س (منها رسوم توصيل ${n(o.delivery_fee)})`, o.payment_status === 'confirmed' ? `المتجر أكّد الاستلام ${o.payment_confirmed_at || ''}` : 'المتجر ما أكّد استلام الدفع', o.payment_receipt_at ? `الإيصال مرفوع ${o.payment_receipt_at}` : 'ما في إيصال مرفوع'];
      return { done: { summary: facts.join(' · '), facts, order: o } };
    },
  },

  // ======================= Youssef — QA & audit (read-only) =======================
  'youssef.verify_discrepancies': {
    title: (r) => `تحقق مستقل من الفروقات (${r.days || 14} يوم)`,
    run(task, ctx) {
      const d = must(ctx, 'finance.discrepancies', { days: task.refs.days || 14 });
      const parent = task.parent_id ? must(ctx, 'ai.task_review', { taskId: task.parent_id }) : null;
      return { done: { summary: d.count ? `أعدت الفحص بشكل مستقل ولقيت ${d.count} فرق مسجل في البيانات.` : 'أعدت الفحص وما لقيت فروقات.', confirmed: d.count > 0, count: d.count, parentTask: parent?.task?.id || null } };
    },
  },
  'youssef.review_task': {
    title: (r) => `مراجعة جودة المهمة #${r.taskId}`,
    run(task, ctx) {
      const rv = must(ctx, 'ai.task_review', { taskId: task.refs.taskId });
      if (!rv.found) return { done: { summary: 'المهمة ما موجودة.', verdict: 'n/a' } };
      const problems = [];
      if (!['completed', 'waiting_approval', 'escalated'].includes(rv.task.status)) problems.push(`حالة المهمة ${rv.task.status}`);
      if (!rv.calls.some((c) => c.status === 'ok')) problems.push('ما في أي عملية ناجحة مسجلة تدعم النتيجة');
      const bad = rv.calls.filter((c) => ['denied', 'error', 'invalid'].includes(c.status));
      if (bad.length) problems.push(`${bad.length} عملية مرفوضة أو فاشلة`);
      // Re-check proposals against current data.
      const appr = rv.task.result?.application;
      if (appr?.storeId && rv.task.result?.approvalId) {
        const s = must(ctx, 'stores.application', { storeId: appr.storeId });
        if (s.missing.length || s.unverified.length) problems.push('اقتراح الاعتماد لا يطابق حالة المستندات الحالية');
        if (!s.feeCleared) problems.push('اقتراح اعتماد منشأة رسوم تسجيلها لم تُسدَّد');
      }
      if (appr?.userId && rv.task.result?.approvalId) {
        const c = must(ctx, 'couriers.application', { userId: appr.userId });
        if (!c.complete) problems.push('اقتراح اعتماد المندوب لا يطابق اكتمال الملف الحالي');
      }
      const verdict = problems.length ? 'fail' : 'pass';
      ctx.verify(rv.task.id, rv.task.assignee, verdict, problems.join('؛ '));
      return { done: { summary: verdict === 'pass' ? `راجعت مهمة #${rv.task.id} (${rv.task.title}): النتيجة مدعومة بالسجلات.` : `مهمة #${rv.task.id} فيها ملاحظات: ${problems.join('؛ ')}.`, verdict, problems, reviewedTask: rv.task.id } };
    },
  },
  'youssef.audit_period': {
    title: (r) => `تدقيق عمليات الموظفين (${r.hours || 24} ساعة)`,
    run(task, ctx) {
      const a = must(ctx, 'ai.audit', { hours: task.refs.hours || 24 });
      const total = a.calls.reduce((s, x) => s + x.n, 0);
      return { done: { summary: `في آخر ${a.hours} ساعة: ${total} عملية مسجلة، ${a.rejectedCalls.length} محاولة مرفوضة أو موقوفة، و${a.failedTasks.length} مهمة فاشلة.`, ...a } };
    },
  },

  // ======================= Lian — marketing (suggestions only) =======================
  'lian.growth_report': {
    title: (r) => `تقرير النمو والتسويق (${r.days || 30} يوم)`,
    run(task, ctx) {
      const m = must(ctx, 'marketing.metrics', { days: task.refs.days || 30 });
      const { promos } = must(ctx, 'promos.list');
      const ideas = [];
      const repeatPct = m.customers.ordering ? Math.round((m.customers.repeat / m.customers.ordering) * 100) : null;
      if (repeatPct !== null && repeatPct < 30) ideas.push(`نسبة العملاء المتكررين ${repeatPct}% — ممكن كود خصم على الطلب الثاني (خصم على المنتجات بس، بدون المساس برسوم التوصيل).`);
      const verts = ['restaurant', 'pharmacy', 'supermarket', 'beauty', 'fashion'];
      const counts = Object.fromEntries(verts.map((v) => [v, m.byVertical.find((x) => x.vertical === v)?.orders || 0]));
      const low = verts.sort((a, b) => counts[a] - counts[b])[0];
      if (m.byVertical.length) ideas.push(`القطاع الأقل طلباً: ${({ restaurant: 'المطاعم', pharmacy: 'الصيدليات', supermarket: 'السوبرماركت' })[low]} (${counts[low]} طلب) — ممكن بانر أو عرض مخصص.`);
      const nearLimit = promos.filter((p) => p.active && p.usage_limit && p.used_count >= p.usage_limit * 0.8);
      if (nearLimit.length) ideas.push(`أكواد قربت تخلص: ${nearLimit.map((p) => p.code).join('، ')}.`);
      return { done: { summary: `آخر ${m.days} يوم: ${m.customers.ordering} عميل طلبوا (${m.customers.repeat} متكررين، ${m.customers.new} جدد)، و${m.promoOrders.n} طلب استخدم كود خصم.${ideas.length ? `\nاقتراحات مبنية على قواعد (تحتاج موافقتك قبل أي حملة):\n• ${ideas.join('\n• ')}` : ''}`, ...m, ideas } };
    },
  },

  // ======================= Hind — risk & fraud (signals only, never a verdict) =======================
  'hind.risk_scan': {
    title: () => 'مسح المخاطر والأنماط المريبة',
    run(task, ctx) {
      const r = must(ctx, 'risk.scan', { days: task.refs.days || 7 });
      const found = r.signals.filter((x) => x.items.length);
      if (!found.length) return { done: { summary: `مسحت آخر ${r.days} أيام عبر الطلبات والشكاوى والنزاعات والأكواد: مستوى المخاطر منخفض، ما في أي نمط مريب.`, ...r } };
      const lines = found.map((x) => `• ${x.ar}: ${x.items.length} (${x.items.slice(0, 3).map((i) => i.name || i.courier || i.code).filter(Boolean).join('، ')})`);
      let alerted = false;
      if (task.refs.alert === true) {
        const a = ctx.call('alert.risk', {}, { idem: `risk:${Math.floor(Date.now() / (12 * 3600e3))}` });
        alerted = !!(a.ok && a.data?.sent);
      }
      return { done: { summary: `يا ${bossName()}، مستوى المخاطر ${r.levelAr} — ${r.total} مؤشر للمراجعة:\n${lines.join('\n')}\n${alerted ? 'أرسلت ليك إنذاراً مبكراً.' : ''} المؤشرات دي للمراجعة وليست إدانة؛ أي إجراء قرارك.`.trim(), ...r, alerted } };
    },
  },

  // ======================= Sami — store performance & partner success =======================
  'sami.performance_report': {
    title: (r) => `تقرير أداء المنشآت (${r.days || 7} يوم)`,
    run(task, ctx) {
      const d = must(ctx, 'stores.performance', { days: task.refs.days || 7 });
      if (!d.stores.length) return { done: { summary: 'ما في منشآت معتمدة حتى الآن لقياس أدائها.', ...d } };
      const flagged = d.stores.filter((x) => x.flags.length).sort((a, b) => a.score - b.score);
      const avg = Math.round(d.stores.reduce((s, x) => s + x.score, 0) / d.stores.length);
      const lines = flagged.slice(0, 8).map((x) => `• ${x.name} (${x.score}/100): ${list(x.flags.map((f) => f.ar))}`);
      return { done: { summary: `راجعت أداء ${d.stores.length} منشأة في آخر ${d.days} يوم. متوسط مؤشر الأداء ${avg}/100.${d.top.length ? `\n🏆 الأفضل: ${list(d.top.map((x) => `${x.name} (${x.delivered} طلب)`))} — مرشحين لترويج ليان.` : ''}${flagged.length ? `\n⚠️ محتاجين متابعة (${flagged.length}):\n${lines.join('\n')}` : '\nكل المنشآت ضمن المعايير.'}`, ...d, averageScore: avg } };
    },
  },
  'sami.store_followup': {
    title: () => 'متابعة أداء المنشآت ونصائح التحسين',
    run(task, ctx) {
      const d = must(ctx, 'stores.performance', { days: 7 });
      const ORDER = ['high_reject', 'slow_accept', 'slow_prep', 'low_rating', 'inactive'];
      const sent = [];
      for (const st of d.stores.filter((x) => x.flags.length).slice(0, 15)) {
        const tip = ORDER.find((k) => st.flags.some((f) => f.key === k));
        if (!tip) continue;
        const r = ctx.call('notify.store_tip', { storeId: st.storeId, tip }, { idem: `storetip:${st.storeId}:${tip}:${today()}` });
        if (r.ok && r.data?.sent) sent.push(st.name);
      }
      const needAdmin = d.stores.filter((x) => x.flags.some((f) => f.key === 'faults') || x.score <= 40);
      return { done: { summary: `${sent.length ? `أرسلت نصائح تحسين لـ ${sent.length} منشأة: ${list(sent)}.` : 'راجعت المنشآت: ما في منشأة محتاجة نصيحة اليوم (أو اتنصحت خلال الأسبوع).'}${needAdmin.length ? `\nمحتاجين نظرتك: ${list(needAdmin.map((x) => `${x.name} (${x.score}/100)`))}.` : ''}`, sent, needAdmin: needAdmin.map((x) => x.storeId) } };
    },
  },

  // ======================= Ahmed — executive director =======================
  'ahmed.daily_report': {
    title: (r) => `التقرير التنفيذي اليومي ${r.date || today()}`,
    run(task, ctx) {
      const date = task.refs.date || today();
      const kids = ctx.children();
      if (!kids.length) {
        ctx.delegate('khalid', 'khalid.performance', { days: 1 }, `أداء المناديب ليوم ${date}`);
        ctx.delegate('noura', 'noura.pending_overview', {}, 'طلبات الانضمام المعلّقة');
        ctx.delegate('sarah', 'sarah.complaints_summary', {}, 'ملخص الشكاوى');
        ctx.delegate('maryam', 'maryam.finance_report', { from: date, to: date }, `التقرير المالي ليوم ${date}`);
        ctx.delegate('maryam', 'maryam.discrepancy_scan', { days: 7 }, 'فحص الفروقات (7 أيام)');
        ctx.delegate('youssef', 'youssef.audit_period', { hours: 24 }, 'تدقيق عمليات الموظفين (24 ساعة)');
        ctx.delegate('sami', 'sami.performance_report', { days: 7 }, 'أداء المنشآت (7 أيام)');
        ctx.delegate('hind', 'hind.risk_scan', { days: 7 }, 'مسح المخاطر (7 أيام)');
        return { wait: true };
      }
      if (kids.some((k) => !finished(k))) return { wait: true };
      const ops = must(ctx, 'ops.snapshot', { days: 1 });
      const pick = (kind) => kids.find((k) => k.refs.kind === kind);
      const verified = (k) => k && ctx.verifyChild(k).verified;
      const section = (kind) => { const k = pick(kind); return k && verified(k) ? k.result : null; };
      const missing = kids.filter((k) => !verified(k)).map((k) => k.title);
      const fin = section('maryam.finance_report');
      const disc = pick('maryam.discrepancy_scan');
      const approvals = ctx.pendingApprovals();
      const workforce = ctx.workforceToday();
      const attention = [];
      if (ops.orders.delivered_late) attention.push(`${ops.orders.delivered_late} توصيلة متأخرة اليوم`);
      const perf = section('khalid.performance');
      if (perf?.flagged) attention.push(`${perf.flagged} مندوب عليه ملاحظات أداء`);
      if (disc?.status === 'escalated') attention.push(`فروقات مالية: ${disc.result?.count}`);
      const storesPerf = section('sami.performance_report');
      if (storesPerf?.flagged) attention.push(`${storesPerf.flagged} منشأة أداؤها محتاج متابعة`);
      const risk = section('hind.risk_scan');
      if (risk?.total) attention.push(`مستوى المخاطر ${risk.levelAr}: ${risk.total} مؤشر للمراجعة`);
      if (approvals.length) attention.push(`${approvals.length} طلب موافقة بانتظارك`);
      if (workforce.failed) attention.push(`${workforce.failed} مهمة فاشلة للموظفين`);
      if (missing.length) attention.push(`أقسام ناقصة أو غير متحقق منها: ${list(missing)}`);
      const data = {
        date, generatedAt: new Date().toISOString(), mode: 'rules', complete: missing.length === 0, missingSections: missing,
        operations: ops.orders, couriers: ops.couriers,
        business: section('noura.pending_overview') ? { pending: section('noura.pending_overview').count, ready: section('noura.pending_overview').ready, needVerify: section('noura.pending_overview').needVerify } : null,
        customers: section('sarah.complaints_summary') ? { open: section('sarah.complaints_summary').open, newToday: section('sarah.complaints_summary').newToday, byCategory: section('sarah.complaints_summary').byCategory } : null,
        finance: fin ? { ...fin.delivered, courierSharePct: fin.courierSharePct, statements: fin.statements, courierPayableTotal: fin.courierPayableTotal, discrepancies: disc?.result?.count ?? 0 } : null,
        storesPerformance: storesPerf ? { stores: storesPerf.stores.length, flagged: storesPerf.flagged, averageScore: storesPerf.averageScore, top: storesPerf.top } : null,
        risk: risk ? { level: risk.level, levelAr: risk.levelAr, total: risk.total } : null,
        workforce, pendingApprovals: approvals.length, attention,
      };
      ctx.saveReport('daily', date, data);
      const summary = [`📋 التقرير اليومي ${date}${data.complete ? '' : ' (غير مكتمل)'}`,
        `• الطلبات: ${ops.orders.total} (مسلّم ${ops.orders.delivered}، ملغي ${ops.orders.cancelled}، متعثر ${ops.orders.failed}، متأخر ${ops.orders.delivered_late}) · مناديب نشطين ${ops.couriers.active_in_period}`,
        data.business ? `• الانضمام: ${data.business.pending} معلّق (${data.business.ready} جاهز)` : '• الانضمام: غير متوفر',
        data.customers ? `• الشكاوى: ${data.customers.open} مفتوحة (${data.customers.newToday} جديدة)` : '• الشكاوى: غير متوفر',
        fin ? `• المالية: ${n(fin.delivered.orders_value)} ج.س قيمة طلبات مسلّمة · رسوم توصيل ${n(fin.delivered.delivery_charges)}` : '• المالية: غير متوفر',
        storesPerf ? `• أداء المنشآت: متوسط ${storesPerf.averageScore}/100 · ${storesPerf.flagged} محتاجة متابعة` : '• أداء المنشآت: غير متوفر',
        risk ? `• المخاطر: ${risk.levelAr} (${risk.total} مؤشر)` : '• المخاطر: غير متوفر',
        `• الموظفين: ${workforce.completed} مهمة مكتملة، ${workforce.open} مفتوحة، ${workforce.failed} فاشلة`,
        attention.length ? `⚠️ محتاج انتباهك: ${list(attention)}` : '✅ ما في أمور حرجة.'].join('\n');
      return { done: { summary, report: data } };
    },
  },
};
