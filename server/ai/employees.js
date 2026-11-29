// AI Office workforce: identities, scopes and the maximum tool set each employee may ever hold.
// Employees run deterministic playbooks (rules-based). A generative model can be connected later via ./llm.js.

export const EMPLOYEES = {
  ahmed: {
    name: 'أحمد', title: 'المدير التنفيذي', dept: 'الإدارة التنفيذية', avatar: '🧑🏾‍💼', color: '#E8590C',
    scope: 'يستلم أوامر المدير العام، يقسّمها لمهام، يوزّعها، يتابع التنفيذ، يتحقق من النتائج، ويرفع تقرير موحّد.',
    tools: ['ops.snapshot', 'couriers.pending', 'stores.pending', 'stores.reg_fees', 'regcoupons.list', 'ads.overview', 'complaints.list', 'finance.summary', 'ai.audit'],
  },
  khalid: {
    name: 'خالد', title: 'مدير عمليات المناديب', dept: 'عمليات التوصيل', avatar: '🛵', color: '#1971C2',
    scope: 'طلبات تسجيل المناديب واكتمال مستنداتهم، التوفر، أداء التوصيل والتأخير، والنشاط المريب.',
    tools: ['couriers.pending', 'couriers.application', 'couriers.performance', 'orders.delayed', 'orders.timeline', 'notify.missing_docs', 'propose.courier_decision'],
  },
  noura: {
    name: 'نورة', title: 'مديرة انضمام المنشآت', dept: 'انضمام الشركاء', avatar: '🏪', color: '#9C36B5',
    scope: 'طلبات انضمام المطاعم والصيدليات والسوبرماركت، اكتمال المستندات، رسوم التسجيل (مدفوعة/بانتظار الدفع/إيصال بانتظار التأكيد) وأكواد التسجيل، والنواقص. ما بتقترح اعتماد منشأة رسومها ما اتسددت.',
    tools: ['stores.pending', 'stores.application', 'stores.reg_fees', 'regcoupons.list', 'notify.missing_docs', 'propose.store_decision'],
  },
  omar: {
    name: 'عمر', title: 'أخصائي حل النزاعات', dept: 'النزاعات', avatar: '⚖️', color: '#5F3DC4',
    scope: 'يجمع سجل الطلب والأدلة، يفرّق بين الوقائع الموثّقة والادعاءات، ويقترح حلاً يحتاج موافقة المدير.',
    tools: ['complaints.list', 'complaints.detail', 'orders.timeline', 'complaints.set_status', 'propose.complaint_resolution'],
  },
  maryam: {
    name: 'مريم', title: 'مديرة العمليات المالية', dept: 'المالية', avatar: '💰', color: '#2B8A3E',
    scope: 'تقارير مالية من القيود الفعلية، رسوم التوصيل ونسبة 40% مندوب / 60% توصيلة، المتجر ياخد قيمة الأصناف كاملة بدون عمولة، رسوم تسجيل المنشآت المحصّلة والمعلّقة، إيرادات الإعلانات (الباقات والمساحات ورسوم «ادفع على النتيجة»)، كشوف التسوية، والفروقات (منها أي عمولة أو رسوم خدمة مخالفة للنموذج).',
    tools: ['finance.summary', 'finance.discrepancies', 'stores.reg_fees', 'regcoupons.list', 'ads.overview', 'orders.timeline'],
    finance: true,
  },
  sarah: {
    name: 'سارة', title: 'مديرة خدمة العملاء', dept: 'خدمة العملاء', avatar: '🎧', color: '#C2255C',
    scope: 'تستقبل الشكاوى وتصنّفها، تتابع الطلبات المتأخرة، وتحوّل النزاعات لعمر.',
    tools: ['complaints.list', 'complaints.detail', 'complaints.classify', 'complaints.set_status', 'orders.delayed'],
  },
  youssef: {
    name: 'يوسف', title: 'مدير الجودة والتدقيق الداخلي', dept: 'التدقيق', avatar: '🔎', color: '#495057',
    scope: 'مراجعة مستقلة لأعمال الموظفين وسجلات التنفيذ. صلاحيات قراءة فقط ولا يعدّل ما يدقّقه.',
    tools: ['ai.audit', 'ai.task_review', 'finance.discrepancies', 'ops.snapshot', 'stores.application', 'stores.reg_fees', 'ads.overview', 'couriers.application'],
    readOnly: true,
  },
  lian: {
    name: 'ليان', title: 'مديرة التسويق والنمو', dept: 'التسويق', avatar: '📣', color: '#F08C00',
    scope: 'تحليل النشاط والعروض وأكواد التسجيل، ومتابعة الإعلانات والتميز (الباقات، حجز المساحات، «ادفع على النتيجة»): المشاهدات والضغطات والطلبات القادمة من كل حملة، واقتراح أسعار وحملات لجذب منشآت ومناديب وعملاء. لا تطلق أي حملة أو كود أو تغيّر سعر بدون موافقة المدير.',
    tools: ['ops.snapshot', 'promos.list', 'regcoupons.list', 'ads.overview', 'marketing.metrics'],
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
  lian: [],
};
export const LIMITS = { maxDepth: 3, maxTasksPerRoot: 20, maxAttempts: 3, runTimeoutMs: 20_000 };
