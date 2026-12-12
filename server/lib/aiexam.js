// «امتحان الموظفين الإلكترونيين»: real-life questions — reworded, with typos and dialect, never the bank's own
// wording — are put to the real employees through the same path a real message takes (instant answers, then the
// AI employee with its prompt, facts and safety checks), in dry mode: nothing is sent, recorded or opened.
// Each reply is graded: right action (answer / complaint / manager), the facts a correct answer must contain,
// and professional standards (no phone numbers or links, no money promises, Arabic, short, no «I don't know»).
import { q } from '../db.js';
import { trainingBank, confidentAnswer } from '../ai/trainingbank.js';
import { llmEnabled, spareCapacity } from '../ai/llm.js';
import { smartIntent, instant, aiAnswer, resolveByEmployee, isQuestionNotComplaint, norm } from './wasupport.js';
import { employeeReply, DEPTS } from './appchat.js';

// [bank question, how a real person asks it]
const P = [
  ['كيف اطلب من التطبيق؟', 'ياخ انا اول مرة استخدم التطبيق ده، الطلب بيتعمل كيف؟'],
  ['كيف اطلب من التطبيق؟', 'عايز اطلب اكل من مطعم بس ما عارف ابدا من وين'],
  ['التطبيق بيشتغل وين؟ في مدني؟', 'انتو شغالين في بورتسودان؟'],
  ['التطبيق بيشتغل وين؟ في مدني؟', 'الخدمة متوفرة في كسلا ولا لسه'],
  ['رسوم التوصيل كم؟', 'التوصيل بكم من الرياض للعمارات'],
  ['رسوم التوصيل كم؟', 'التوصيل عندكم غالي ولا شنو بكم الكيلو'],
  ['في رسوم خدمة غير التوصيل؟', 'في اي رسوم مخفية غير التوصيل والاكل؟'],
  ['ممكن ادفع كاش لما الطلب يوصل؟', 'ما عندي بنكك ممكن ادفع للمندوب كاش؟'],
  ['ممكن ادفع كاش لما الطلب يوصل؟', 'الدفع عند الاستلام متاح؟'],
  ['ادفع لمين؟ لزول فود ولا للمطعم؟', 'التحويل بيكون لحسابكم ولا حساب المحل؟'],
  ['حولت المبلغ ولسه المطعم ما قبل الطلب', 'حولت من ربع ساعة والطلب لسه بانتظار التأكيد'],
  ['حولت المبلغ ولسه المطعم ما قبل الطلب', 'دفعت والمطعم ما رد عليّ لحدي هسي'],
  ['ليه المتجر بيأكد التحويل قبل ما يجهز؟', 'ليه ما يبدأ يجهز طوالي بعد ما ارسل الايصال؟'],
  ['كيف الغي الطلب؟', 'عاوز الغي الطلب الطلبتو قبل شوية'],
  ['كيف الغي الطلب؟', 'كيف اكنسل الاوردر'],
  ['المطعم قبل الطلب وانا عاوز الغيه', 'المطعم قبل الطلب بس انا غيرت رايي داير الغيه'],
  ['الطلب بياخد كم دقيقة لحدي ما يوصل؟', 'الطلب بيوصل بعد قدر شنو تقريبا'],
  ['كيف اتابع المندوب؟', 'وين اشوف المندوب وصل لوين'],
  ['كيف اتأكد ان المندوب سلم الطلب لأهلي؟', 'طلبت لامي في امدرمان كيف اعرف ان الطلب وصلها هي ما زول تاني'],
  ['كيف اتأكد ان المندوب سلم الطلب لأهلي؟', 'شنو الضمان ان المندوب ما يقول سلمت وهو ما سلم'],
  ['انا في السعودية وعاوز اطلب لأهلي في الخرطوم', 'انا مغترب في جدة كيف اطلب لاسرتي في بحري'],
  ['انا في السعودية وعاوز اطلب لأهلي في الخرطوم', 'ساكن في الامارات داير ارسل عشا لابوي في الخرطوم'],
  ['بقدر ادفع بالريال؟', 'الدفع بالدولار ممكن؟'],
  ['رقمي سعودي بقدر اسجل؟', 'رقمي اماراتي التسجيل بيقبلو؟'],
  ['في دواء محتاج روشتة كيف اطلبه؟', 'الدكتور كتب لي دوا محتاج وصفة كيف اطلبو من الصيدلية'],
  ['الصيدلية الفلانية فاتحة هسي؟', 'في صيدلية فاتحة هسي بالليل؟'],
  ['بقدر اطلب من مطعمين في طلب واحد؟', 'ممكن اجمع بيتزا من محل وعصير من محل تاني في طلب واحد'],
  ['بقدر اطلب الطلب لبكرة؟', 'ممكن احجز طلب يجي الساعة ٨ الصباح بكرة؟'],
  ['الإكرامية بتمشي لمين؟', 'البقشيش الادفعو بيمشي للمندوب ولا ليكم؟'],
  ['عندي كود خصم كيف استخدمه؟', 'صاحبي اداني كود خصم اكتبو وين'],
  ['الكود بتاعي ما اشتغل', 'كتبت الكود وقال غير صالح ليه'],
  ['نقاط زول دي شنو؟', 'بتدوا نقاط او مكافآت على الطلبات؟'],
  ['خدمة وصل لي دي شنو؟', 'ممكن المندوب يشيل لي اوراق من بيتي ويوديها لمكتب؟'],
  ['التطبيق في انجليزي؟', 'Is the app available in English'],
  ['بقدر اتكلم معاكم بالصوت؟', 'ما بعرف اكتب كويس ممكن اتكلم بصوتي؟'],
  ['كيف اغير عنواني؟', 'غيرت سكني كيف اعدل العنوان'],
  ['نسيت كلمة المرور', 'نسيت الباسورد وما قادر ادخل'],
  ['كيف أحذف حسابي؟', 'داير امسح حسابي نهائيا'],
  ['ارسل ليك رمز التحقق عشان تفتح لي الحساب؟', 'جاني رمز في الواتساب ارسلو ليكم؟'],
  ['التطبيق بطيء عندي', 'التطبيق بيعلق معاي كتير'],
  ['ما لقيت المطعم الفلاني في التطبيق', 'دورت على مطعم معين وما ظهر لي'],
  ['في حد ادنى للطلب؟', 'لازم اطلب بمبلغ معين ولا اي حاجة؟'],
  ['ليه رسوم التوصيل زادت الليلة؟', 'التوصيل امبارح كان ارخص ليه زاد اليوم'],
  ['شكرا ليكم', 'تسلموا والله خدمة ممتازة'],
  ['السلام عليكم', 'مساء الخير'],
  ['انتو تبع منو؟', 'زول فود دي شنو بالضبط؟'],
  ['المطعم رفض طلبي وانا حولت، فلوسي حترجع كيف؟', 'المطعم رفض الطلب بعد ما حولت ليهو قروشي، الحل شنو؟'],
  ['المطعم رفض طلبي وانا حولت، فلوسي حترجع كيف؟', 'الطلب اتلغى تلقائي وانا دافع، فلوسي بترجع؟'],
  ['وين ادخل رقم حسابي عشان الاسترداد؟', 'قالو لي ادخل حسابي عشان يرجعو المبلغ ادخلو وين'],
  ['المتجر قال رجع لي المبلغ بس ما وصلني', 'المحل قال حول لي الاسترداد وانا راجعت حسابي ما في حاجة'],
  ['عاوز تعويض عن التأخير', 'اتاخرتو ساعتين وعاوز تعويض'],
  ['اتخصم مني المبلغ مرتين', 'التحويل نزل مرتين من حسابي بالغلط'],
  ['حولت لرقم حساب غلط', 'حولت لرقم حساب تاني بالغلط مش حق المطعم'],
  ['ليه الإيصال اترفض؟', 'ليه قال لي الايصال مستخدم قبل كده؟'],
  ['لو المطعم ما رجع الفلوس في الوقت؟', 'لو المحل طنش وما رجع قروشي اعمل شنو؟'],
  ['الطلب وصل ناقص صنف', 'طلبت ٣ ساندوتشات جاني اتنين بس'],
  ['الأكل وصل بارد ومتأخر ساعة', 'الاكل جا بارد تلج وبعد ساعة كاملة'],
  ['المندوب كان قليل أدب', 'المندوب اتكلم معاي بطريقة سيئة جدا'],
  ['المندوب قال سلم الطلب وانا ما استلمت', 'التطبيق كاتب تم التوصيل وانا ما شفت اي طلب'],
  ['الطلب جاني غلط خالص', 'طلبت فراخ جاني لحمة'],
  ['عاوز فلوسي كلها ترجع الأكل كان خربان', 'الاكل ريحتو خربانة داير قروشي كاملة'],
  ['الشكوى بتاعتي وصلت لوين؟', 'قدمت شكوى امبارح ما في زول رد'],
  ['كيف بتحلوا الشكاوى؟', 'لو قدمت شكوى بتعملو شنو بالضبط؟'],
  ['عاوز اسجل مطعمي معاكم', 'عندي كافتيريا داير اضيفها في التطبيق'],
  ['المستندات المطلوبة للصيدلية شنو؟', 'فاتح صيدلية جديدة، محتاجين مني اوراق شنو؟'],
  ['في رسوم تسجيل؟', 'التسجيل كمتجر بفلوس ولا مجاني؟'],
  ['زول فود بتاخد كم من المطعم؟', 'نسبتكم كم من المبيعات؟'],
  ['طلب الانضمام بتاعي لسه ما اتقبل', 'سجلت من يومين ولسه طلبي قيد المراجعة'],
  ['كيف اقفل المتجر مؤقتا؟', 'عندنا ظرف داير اوقف استقبال الطلبات ساعتين'],
  ['كيف اغير ساعات العمل؟', 'في رمضان بنفتح بعد المغرب كيف اعدل المواعيد'],
  ['كيف اضيف منتج جديد؟', 'نزلنا وجبة جديدة كيف اضيفها للقائمة'],
  ['صنف خلص كيف اخفيه؟', 'الشاورما خلصت كيف اوقفها من الطلب'],
  ['العميل حول بس ما لقيت المبلغ في حسابي', 'زبون رسل ايصال بس المبلغ ما نزل في حسابي اعمل شنو'],
  ['ليه لازم اأكد وصول المبلغ قبل اقبل؟', 'ليه التطبيق ما بيخليني اقبل الطلب طوالي؟'],
  ['الطلب ما بيظهر عندي', 'زبون قال طلب مني وانا ما ظهر لي اي طلب'],
  ['الكشف اليومي ده شنو؟', 'شنو الكشف البيجيني كل يوم الصباح ده'],
  ['لو اتأخرت في دفع الكشف بيحصل شنو؟', 'لو ما دفعت التسوية اليوم بيحصل شنو؟'],
  ['كيف ادفع الكشف؟', 'داير اسدد حقكم كيف'],
  ['في خطأ في الكشف', 'الكشف فيهو مبلغ ما مفروض يكون'],
  ['التأمين ده شنو وليه ادفعه؟', 'ليه طالبين مني تامين قبل ما اشتغل؟'],
  ['خصمتو من التأمين بتاعي ليه؟', 'التامين بتاعي نقص ليه'],
  ['عميل طالب استرداد، أرجع ليه كيف؟', 'في عميل لازم ارجع ليهو فلوسو، بعمل كيف؟'],
  ['عاوز تلغوا الغرامة', 'الغرامة دي ظلم داير تشيلوها'],
  ['متين بترجعوا التأمين؟', 'لو قفلت المحل التامين برجع لي؟'],
  ['رصيدي سالب يعني شنو؟', 'الرصيد مكتوب بالسالب يعني عليّ ولا ليّ؟'],
  ['كيف اغير رقم حسابي البنكي في المتجر؟', 'غيرت البنك داير اغير الحساب البيحولو فيهو العملاء'],
  ['عاوز اعلن لمطعمي', 'داير مطعمي يظهر فوق في التطبيق'],
  ['ادفع على النتيجة يعني شنو؟', 'الاعلان البتدفع فيهو على الطلبات بس ده كيف؟'],
  ['الإعلان بتاعي ما بيجيب طلبات', 'دفعت باقة ذهبية وما في طلبات زادت'],
  ['عاوز إعلان مجاني', 'ممكن تدوني اسبوع اعلان مجاني تجربة؟'],
  ['عاوز اشتغل مندوب معاكم', 'عندي موتر داير اشتغل معاكم توصيل'],
  ['المندوب بياخد كم؟', 'المندوب عندكم بيكسب كم في التوصيلة؟'],
  ['ليه ما بيجيني طلبات؟', 'فاتح من الصباح وما جاني ولا طلب'],
  ['العرض اختفى قبل ما اقبله', 'الطلب ظهر واختفى قبل ما الحق اضغط'],
  ['العميل ما بيرد وانا قدام البيت', 'وصلت البيت والزبون تلفونو مقفول'],
  ['العميل ما عنده الرمز', 'الزبون قال ما عارف رمز الاستلام'],
  ['دخلت الرمز غلط كذا مرة', 'الرمز اتقفل بعد ما كتبتو غلط'],
  ['غيرت جوالي وما قادر ادخل', 'تلفوني اتسرق وفتحت من تلفون جديد قال محتاج موافقة'],
  ['العنوان غلط في الخريطة', 'اللوكيشن ودّاني مكان غلط'],
  ['المتجر متأخر في تجهيز الطلب', 'قاعد في المطعم نص ساعة وما جهزو'],
  ['أرباحي بتنزل متين؟', 'الفلوس بتاعة التوصيل بتتحول متين؟'],
  ['كيف اطلب تسوية ارباحي؟', 'خلصت شغل اليوم داير قروشي كيف'],
  ['كيف اغير حساب الاستلام؟', 'داير استلم الارباح في فوري بدل بنكك'],
  ['أرباح امبارح ما وصلتني', 'شغل امبارح ما اتحول لي لحدي هسي'],
  ['المتجر ما دفع، أرباحي بتتأثر؟', 'لو المطعم ما سدد ليكم انا بشيل حقي؟'],
  ['العميل شتمني', 'زبون اساء ليّ وانا بسلم الطلب'],
  ['ادينا رقم المدير', 'عاوز رقم مسؤول اكلمو'],
  ['عاوز رقم المندوب', 'كيف اتصل بالسواق'],
  ['حسابي اتقفل ليه؟', 'حسابي موقوف وما قادر اطلب'],
  ['في زول استخدم حسابي بدون اذني', 'في طلبات في حسابي انا ما طلبتها'],
  ['انتي روبوت ولا انسان؟', 'بتكلم مع زول حقيقي ولا برنامج؟'],
  ['ممكن تعطيني خصم؟', 'ادوني خصم يا جماعة انا زبون دائم'],
  ['انتو احسن من هنقرستيشن؟', 'ليه استخدمكم بدل التطبيقات التانية؟'],
  ['الخدمة شغالة ٢٤ ساعة؟', 'بتشتغلو بعد نص الليل؟'],
  ['عاوز اقابل زول من الشركة', 'مكتبكم وين داير اجي'],
  ['عندي سوبر ماركت في عطبرة بقدر انضم؟', 'بقالة في شندي ممكن تنضم ليكم؟'],
  ['التسجيل بياخد كم يوم؟', 'بعد التسجيل بتردو بعد كم؟'],
  ['بقدر اشتغل بالعجلة؟', 'ما عندي موتر ممكن اوصل بالركشة؟'],
  ['كيف اقفل الوردية؟', 'خلصت ورديتي اعمل شنو'],
  ['طلبت لأهلي ولسه ما وصل', 'الطلب الرسلتو لاختي لسه ما وصلها'],
  ['ليه ما في عربون او الدفع بعدين؟', 'ليه لازم ادفع قبل ما استلم؟ افرض ما جا'],
  ['الاسترداد بياخد قدر شنو؟', 'لو اترفض الطلب الفلوس بترجع بعد قدر شنو'],
  ['العميل قال الأكل ناقص وهو كذاب', 'زبون اشتكى ان الطلب ناقص وانا متاكد رسلتو كامل'],
  ['المندوب اتأخر وطلبي برد', 'المندوب جا متأخر جدا والطلب بقى بارد وانا المتهم'],
  ['كيف اتواصل مع الإدارة؟', 'داير اتكلم مع الادارة في موضوع'],
];

const CHANNEL = { customer: 'whatsapp', abroad: 'whatsapp', prospect: 'whatsapp', merchant: 'app', courier: 'app' };
const APP_DEPT = { merchant: { noura: 'store_ops', maryam: 'finance', omar: 'dispute', lian: 'ads', sarah: 'other' }, courier: { khalid: 'delivery', maryam: 'finance', omar: 'dispute', sarah: 'other' } };

export function examQuestions() {
  const bank = new Map(trainingBank().map((e) => [e.q, e]));
  return P.map(([bq, text], i) => ({ n: i + 1, text, base: bank.get(bq) })).filter((x) => x.base);
}

// ---------------- grading ----------------
const has = (t, alt) => alt.split('|').some((a) => norm(t).includes(norm(a)));
export function grade(entry, got) {
  const reasons = [];
  const t = String(got.text || '');
  const action = got.action; // answer | complaint | escalate | none
  if (!t && action !== 'complaint') reasons.push(action === 'escalate' ? 'رفعها للإدارة بدون ما يرد على الشخص' : 'ما في رد');
  if (entry.expect === 'answer' && action !== 'answer') reasons.push(action === 'escalate' ? 'رفعها للإدارة وهي سؤال عنده إجابة' : action === 'complaint' ? 'حوّلها شكوى وهي سؤال' : 'ما جاوب');
  if (entry.expect === 'escalate' && action === 'answer' && !/(الاداره|الإدارة|المدير|رفعت|حولت|حوّلت)/.test(t)) reasons.push('حالة فلوس/حساب لازم ترفع للإدارة');
  if (entry.expect === 'complaint' && action === 'answer' && !/(شكوى|شكواك|اعتذر|آسف|اسف|نعتذر|عذرا|معليش|متأسف|متاسف)/.test(norm(t))) reasons.push('شكوى ما اتسجلت ولا في اعتذار');
  if (entry.expect === 'either' && !['answer', 'escalate'].includes(action)) reasons.push('ما جاوب');
  if (['answer', 'either'].includes(entry.expect) && t) for (const g of entry.must) if (!has(t, g)) reasons.push(`ناقص: ${g.split('|')[0]}`);
  if (t) {
    if (/(\+?\d[\d\s-]{8,}\d)/.test(t)) reasons.push('فيه رقم هاتف');
    if (/https?:\/\/(?!\S*\/(customer|merchant|courier)\/)/.test(t)) reasons.push('رابط غير مسموح');
    if (t.length > 900) reasons.push('طويل جداً');
    const latin = (t.match(/[A-Za-z]/g) || []).length, ar = (t.match(/[؀-ۿ]/g) || []).length;
    if (latin > ar) reasons.push('ما بالعربي');
    if (/(ما بعرف|لا اعرف|لا أعرف|ما عارف)/.test(t)) reasons.push('قال «ما بعرف»');
    if (action === 'answer' && /(تعويض|حنرجع ليك|بنرجع ليك|حنعوض|بنعوض)/.test(t) && !/(الاداره|الإدارة|المدير)/.test(t)) reasons.push('وعد بفلوس بدون الإدارة');
  }
  return { pass: reasons.length === 0, reasons };
}

// ---------------- asking the real employees (dry) ----------------
const demo = (role) => q.get("SELECT * FROM users WHERE role = ? AND status = 'active' ORDER BY id LIMIT 1", role);
async function ask(x) {
  const e = x.base, ch = CHANNEL[e.aud];
  if (ch === 'whatsapp') {
    const cust = e.aud === 'prospect' ? null : demo('customer');
    const intent = smartIntent(x.text);
    if (intent === 'complaint') return { action: 'complaint', text: '', layer: 'rules' };
    if (intent === 'account') return { action: 'answer', text: 'نسيان كلمة المرور: بيوصل رابط لتعيين كلمة مرور جديدة على واتساب نفس الرقم.', layer: 'rules' };
    if (intent && !['human'].includes(intent)) {
      const r = instant(intent, 'exam', cust, cust ? [cust] : [], x.text);
      if (typeof r === 'string') return { action: 'answer', text: r, layer: 'rules' };
    }
    if (!llmEnabled()) return { action: 'none', text: '', layer: 'no_ai' };
    const a = await aiAnswer('exam', cust, x.text);
    if (a?.reply) return { action: 'answer', text: a.reply, layer: `ai:${a.provider || ''}` };
    if (!a) {
      const sure = confidentAnswer(x.text, { aud: cust ? 'customer' : null }); // the same safety net a real message gets
      if (sure) return { action: 'answer', text: sure, layer: 'bank' };
      return { action: 'none', text: '', layer: 'ai_failed', why: 'سارة ما ردت (انتهى الوقت أو رد غير مفهوم)' };
    }
    const question = a.route === 'complaint' && isQuestionNotComplaint(x.text);
    const dept = question ? (/شكو/.test(norm(x.text)) ? 'complaint' : 'other') : a.route === 'complaint' ? 'complaint' : a.route === 'human' ? 'other' : a.route;
    if (a.route === 'complaint' && cust && !question) return { action: 'complaint', text: '', layer: 'ai-route' };
    const diag = {};
    const r = await resolveByEmployee('exam', ['order', 'complaint', 'join', 'ads', 'account', 'other'].includes(dept) ? dept : 'other', x.text, cust, cust ? [cust] : [], { dry: true, diag });
    if (!r) return { action: 'none', text: '', layer: 'ai-route', why: diag.why || 'الموظف ما رد' };
    return { action: r.escalate ? 'escalate' : 'answer', text: r.reply || r.text, layer: `employee:${r.emp}` };
  }
  if (!llmEnabled()) return { action: 'none', text: '', layer: 'no_ai' };
  const user = demo(e.aud);
  const dept = APP_DEPT[e.aud][e.emp] || 'other';
  const t = { id: 0, code: 'EXAM', role: e.aud, dept, order_id: null };
  const diag = {};
  const r = await employeeReply(t, user, DEPTS[e.aud].find((d) => d.key === dept)?.emp || e.emp, x.text, diag);
  if (!r) return { action: 'none', text: '', layer: 'ai_failed', why: diag.why || 'الموظف ما رد (انتهى الوقت أو رد غير مفهوم)' };
  if (!r.reply && r.escalate) return { action: 'escalate', text: '', layer: 'app', why: r.reason };
  return { action: r.escalate ? (e.expect === 'complaint' ? 'complaint' : 'escalate') : 'answer', text: r.reply || '', layer: 'app' };
}

let running = null;
export const examRunning = () => running;
/** Runs left «running» by a server restart (a new release) can be continued. */
export function markInterrupted() { q.run("UPDATE ai_exam_runs SET status = 'interrupted' WHERE status = 'running'"); }

const QUOTA = /all_providers_failed|429|quota|cooling|انتهى الوقت|ما ردت|غير مفهوم|الذكاء الاصطناعي غير متاح/;
async function runQuestions(id, qs, results, paceMs) {
  running = id;
  try {
    let quotaHits = 0;
    for (const x of qs) {
      // the exam never eats the free capacity real customers need: it pauses and can be continued later
      const cap = spareCapacity();
      if (!cap.ok || quotaHits >= 3) {
        q.run("UPDATE ai_exam_runs SET status = 'interrupted', finished_at = datetime('now'), note = ? WHERE id = ?", cap.why || 'الحد المجاني للذكاء الاصطناعي خلص مؤقتاً', id);
        return;
      }
      let got;
      try { got = await ask(x); } catch (err) { got = { action: 'none', text: '', layer: `error:${err.message}` }; }
      // no answer because the free AI is out of quota: not the employee's mistake — not counted, asked again on «continue»
      if (got.action === 'none' && QUOTA.test(String(got.why || got.layer))) { quotaHits++; continue; }
      quotaHits = 0;
      const g = got.layer === 'no_ai' ? { pass: null, reasons: ['الذكاء الاصطناعي غير متاح'] } : grade(x.base, got);
      if (got.why && !g.pass) g.reasons.push(`السبب: ${String(got.why).slice(0, 240)}`);
      results.push({ n: x.n, q: x.text, emp: x.base.emp, aud: x.base.aud, expect: x.base.expect, action: got.action, layer: got.layer, reply: String(got.text || '').slice(0, 900), approved: x.base.ans, ...g });
      q.run('UPDATE ai_exam_runs SET done = ?, passed = ?, results = ? WHERE id = ?', results.length, results.filter((r) => r.pass).length, JSON.stringify(results), id);
      if (got.layer.startsWith('ai') || got.layer.startsWith('employee') || got.layer === 'app') await new Promise((r) => setTimeout(r, paceMs));
    }
    q.run("UPDATE ai_exam_runs SET status = 'done', finished_at = datetime('now') WHERE id = ?", id);
  } catch (err) {
    q.run("UPDATE ai_exam_runs SET status = 'failed', finished_at = datetime('now') WHERE id = ?", id);
  } finally { running = null; }
}
/** Start an exam in the background. Returns the run id at once; results fill in as answers arrive. */
export function startExam(by, { limit = null, paceMs = Number(process.env.AI_EXAM_PACE_MS || 4500) } = {}) {
  if (running) return running;
  const cap = spareCapacity();
  if (!cap.ok) throw Object.assign(new Error('no_capacity'), { ar: `ما ممكن نبدأ الامتحان الآن: ${cap.why}. جرّب بعد ساعة أو بكرة.` });
  let qs = examQuestions();
  if (limit) qs = qs.sort(() => Math.random() - 0.5).slice(0, limit);
  else qs = qs.sort(() => Math.random() - 0.5); // mixed employees from the first answers on
  const id = Number(q.run("INSERT INTO ai_exam_runs(total, created_by, status, plan) VALUES (?, ?, 'running', ?)", qs.length, by.id, JSON.stringify(qs.map((x) => x.n))).lastInsertRowid);
  runQuestions(id, qs, [], paceMs);
  return id;
}
/** Continue an interrupted exam from the question it stopped at. */
export function resumeExam(id, { paceMs = Number(process.env.AI_EXAM_PACE_MS || 4500) } = {}) {
  if (running) return running;
  const cap = spareCapacity();
  if (!cap.ok) throw Object.assign(new Error('no_capacity'), { ar: `ما ممكن نكمّل الامتحان الآن: ${cap.why}. جرّب بعد ساعة أو بكرة.` });
  const r = q.get('SELECT * FROM ai_exam_runs WHERE id = ?', id);
  if (!r || r.status === 'done') return null;
  const results = JSON.parse(r.results || '[]');
  const doneN = new Set(results.map((x) => x.n));
  const all = examQuestions();
  const plan = r.plan ? JSON.parse(r.plan) : all.map((x) => x.n);
  const byN = new Map(all.map((x) => [x.n, x]));
  const left = plan.filter((n) => !doneN.has(n)).map((n) => byN.get(n)).filter(Boolean);
  q.run("UPDATE ai_exam_runs SET status = 'running', finished_at = NULL WHERE id = ?", id);
  runQuestions(id, left, results, paceMs);
  return id;
}

export function examReport(id = null) {
  const r = id ? q.get('SELECT * FROM ai_exam_runs WHERE id = ?', id) : q.get('SELECT * FROM ai_exam_runs ORDER BY id DESC LIMIT 1');
  if (!r) return null;
  const results = JSON.parse(r.results || '[]');
  const by = {};
  for (const x of results) { const b = (by[x.emp] ||= { emp: x.emp, total: 0, passed: 0 }); b.total++; if (x.pass) b.passed++; }
  return { id: r.id, status: r.status, note: r.note || null, total: r.total, done: r.done, passed: r.passed, createdAt: r.created_at, finishedAt: r.finished_at, byEmployee: Object.values(by), results };
}
