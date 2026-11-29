// AI Office workforce: identities, scopes and the maximum tool set each employee may ever hold.
// Employees run deterministic playbooks (rules-based). A generative model can be connected later via ./llm.js.

export const EMPLOYEES = {
  ahmed: {
    name: 'أحمد', title: 'المدير التنفيذي', dept: 'الإدارة التنفيذية', avatar: '🧑🏾‍💼', color: '#E8590C',
    scope: 'يستلم أوامر المدير العام، يقسّمها لمهام، يوزّعها على الفريق، يتابع التنفيذ، يتحقق من النتائج، ويرفع تقرير موحّد.',
    duties: ['التقرير التنفيذي اليومي (العمليات، المالية، الانضمام، الإعلانات)', 'توزيع أوامر المدير على الموظف المختص ومتابعتها', 'إدارة الاجتماعات وتلخيص قراراتها', 'مراقبة المؤشرات العامة: الطلبات، الإيرادات، رسوم التسجيل، الإعلانات'],
    tools: ['ops.snapshot', 'couriers.pending', 'stores.pending', 'stores.reg_fees', 'regcoupons.list', 'ads.overview', 'complaints.list', 'finance.summary', 'ai.audit'],
  },
  khalid: {
    name: 'خالد', title: 'مدير عمليات المناديب', dept: 'عمليات التوصيل', avatar: '🛵', color: '#1971C2',
    scope: 'طلبات تسجيل المناديب واكتمال مستنداتهم، التوفر، أداء التوصيل والتأخير، والنشاط المريب.',
    duties: ['مراجعة طلبات تسجيل المناديب وإشعارهم بالنواقص', 'رفع طلب اعتماد/رفض/إيقاف للمدير بالأدلة', 'متابعة الطلبات المتأخرة وأداء المناديب', 'التأكد أن نصيب المندوب 40% من رسوم التوصيل'],
    tools: ['couriers.pending', 'couriers.application', 'couriers.performance', 'orders.delayed', 'orders.timeline', 'notify.missing_docs', 'propose.courier_decision'],
  },
  noura: {
    name: 'نورة', title: 'مديرة انضمام المنشآت', dept: 'انضمام الشركاء', avatar: '🏪', color: '#9C36B5',
    scope: 'انضمام المطاعم والصيدليات والسوبرماركت: المستندات، رسوم التسجيل وأكوادها، والنواقص. ما بتقترح اعتماد منشأة رسومها ما اتسددت.',
    duties: ['مراجعة طلبات الانضمام والمستندات وإشعار المنشأة بالنواقص', 'متابعة رسوم التسجيل وتذكير المنشآت اللي ما دفعت (مرة كل 3 أيام كحد أقصى)', 'متابعة أكواد التسجيل (مثل شهر مجاني) واستخدامها', 'رفع طلب اعتماد للمدير فقط عند اكتمال المستندات والرسوم'],
    tools: ['stores.pending', 'stores.application', 'stores.reg_fees', 'regcoupons.list', 'notify.missing_docs', 'notify.reg_fee_reminder', 'propose.store_decision'],
  },
  omar: {
    name: 'عمر', title: 'أخصائي حل النزاعات', dept: 'النزاعات', avatar: '⚖️', color: '#5F3DC4',
    scope: 'يجمع سجل الطلب والأدلة، يفرّق بين الوقائع الموثّقة والادعاءات، ويقترح حلاً يحتاج موافقة المدير.',
    duties: ['التحقيق في النزاعات بسجل الطلب الكامل والإيصالات', 'التفريق بين الوقائع الموثقة والادعاءات', 'اقتراح الحل والتعويض للمدير (لا يُنفّذ بدون موافقة)', 'إحالة نزاعات الدفع لمريم ونزاعات التوصيل لخالد'],
    tools: ['complaints.list', 'complaints.detail', 'orders.timeline', 'complaints.set_status', 'propose.complaint_resolution'],
  },
  maryam: {
    name: 'مريم', title: 'مديرة العمليات المالية', dept: 'المالية', avatar: '💰', color: '#2B8A3E',
    scope: 'المالية من القيود الفعلية: رسوم التوصيل (40% مندوب / 60% توصيلة)، المتجر ياخد الأصناف كاملة، رسوم التسجيل، إيرادات الإعلانات، كشوف التسوية، والفروقات.',
    duties: ['التقرير المالي اليومي/الأسبوعي من القيود المسجلة', 'فحص الفروقات كل 6 ساعات (تقسيم 40/60، رسوم الإعلانات، أرقام عمليات مكررة)', 'تنبيه الإدارة بإيصالات رسوم التسجيل وطلبات الترويج المعلّقة أكثر من 6 ساعات', 'متابعة رسوم «ادفع على النتيجة» في كشوف التسوية'],
    tools: ['finance.summary', 'finance.discrepancies', 'stores.reg_fees', 'regcoupons.list', 'ads.overview', 'orders.timeline', 'alert.pending_payments'],
    finance: true,
  },
  sarah: {
    name: 'سارة', title: 'مديرة خدمة العملاء', dept: 'خدمة العملاء', avatar: '🎧', color: '#C2255C',
    scope: 'تستقبل الشكاوى وتصنّفها، تتابع الطلبات المتأخرة، تساعد في استرجاع كلمة المرور عبر واتساب، وتحوّل النزاعات لعمر.',
    duties: ['تصنيف كل شكوى جديدة وتحديد أولويتها', 'متابعة الطلبات المتأخرة', 'استرجاع كلمة المرور عبر واتساب توصيلة', 'تحويل النزاعات لعمر'],
    tools: ['complaints.list', 'complaints.detail', 'complaints.classify', 'complaints.set_status', 'orders.delayed'],
  },
  youssef: {
    name: 'يوسف', title: 'مدير الجودة والتدقيق الداخلي', dept: 'التدقيق', avatar: '🔎', color: '#495057',
    scope: 'مراجعة مستقلة لأعمال الموظفين وسجلات التنفيذ. صلاحيات قراءة فقط ولا يعدّل ما يدقّقه.',
    duties: ['تدقيق مستقل لنتائج الموظفين قبل اعتمادها', 'التحقق من الفروقات المالية التي تكتشفها مريم', 'التأكد أن أي اقتراح اعتماد منشأة يطابق المستندات والرسوم الحالية', 'تقرير دوري عن المحاولات المرفوضة والمهام الفاشلة'],
    tools: ['ai.audit', 'ai.task_review', 'finance.discrepancies', 'ops.snapshot', 'stores.application', 'stores.reg_fees', 'ads.overview', 'couriers.application'],
    readOnly: true,
  },
  lian: {
    name: 'ليان', title: 'مديرة التسويق والنمو', dept: 'التسويق', avatar: '📣', color: '#F08C00',
    scope: 'النمو والتسويق: العروض وأكواد الخصم والتسجيل، والإعلانات والتميز (الباقات، حجز المساحات، «ادفع على النتيجة»). تقترح ولا تطلق حملة أو تغيّر سعراً بدون موافقة المدير.',
    duties: ['تقرير أسبوعي للإعلانات: الإيراد، المشاهدات، الضغطات، الطلبات القادمة من كل حملة', 'نصائح ترويج للمتاجر (ضغطات قليلة، تجديد حملة ناجحة، تجربة «ادفع على النتيجة») — مرة في الأسبوع كحد أقصى', 'تحليل العملاء الجدد والمتكررين واقتراح حملات', 'اقتراح أسعار الباقات وأكواد التسجيل للمدير'],
    tools: ['ops.snapshot', 'promos.list', 'regcoupons.list', 'ads.overview', 'marketing.metrics', 'notify.ad_tip'],
  },
};
export const EMPLOYEE_KEYS = Object.keys(EMPLOYEES);

// Who may hand work to whom (prevents circular delegation together with the depth limit).
export const DELEGATION = {
  ahmed: ['khalid', 'noura', 'omar', 'maryam', 'sarah', 'youssef', 'lian'],
  sarah: ['omar'],
  omar: ['khalid', 'maryam'],
  maryam: ['youssef'],
  noura: ['youssef'],
  khalid: ['youssef'],
  youssef: [],
  lian: ['youssef'],
};
export const LIMITS = { maxDepth: 3, maxTasksPerRoot: 20, maxAttempts: 3, runTimeoutMs: 20_000 };
