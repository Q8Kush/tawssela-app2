# توصيلة | Tawseela

منصة توصيل سودانية متعددة القطاعات (مطاعم · صيدليات · سوبر ماركت) لـ 29 مدينة سودانية.
تضم أربع واجهات عربية بالكامل (RTL) بهوية برتقالي `#FF5A00` / أسود `#0F0F11` / أبيض `#FFFFFF`:

| الواجهة | الرابط | حساب تجريبي |
|---|---|---|
| تطبيق العميل (PWA) | `/customer/` | `0912000001` / `Demo@1234` |
| بوابة التجار | `/merchant/` | `0922000004` (برجر هاوس) / `Demo@1234` |
| تطبيق المندوب | `/courier/` | `0933000001` / `Demo@1234` |
| لوحة تحكم الإدارة | `/admin/` | المالك: بريد + كلمة مرور + تحقق ثنائي (يُنشأ عبر الإعداد الآمن `/admin/#/setup`) |

موظفون تجريبيون للصلاحيات: مشرفة الخرطوم `0911000001`، المالية `0911000002` (كلمة المرور `Demo@1234`).

---

## التشغيل

المتطلبات: **Node.js 22.5 أو أحدث** (يُفضَّل 24.7+ لتفعيل Argon2id؛ وإلا يُستخدم scrypt) فقط. لا توجد أي حزم خارجية (لا `npm install`).

```bash
cp .env.example .env      # اختياري — اضبط JWT_SECRET و OWNER_SETUP_TOKEN وبيانات واتساب والبريد
npm start                 # http://localhost:8080
npm test                  # 43 اختبار تكامل: دورة الطلب، المالية، التحقق عبر واتساب، أمان حساب المالك
npm run seed              # إعادة إنشاء قاعدة البيانات بالبيانات التجريبية
npm run check             # فحص صياغة جميع ملفات JavaScript
```

عند أول تشغيل تُنشأ قاعدة البيانات في `data/` وتُعبأ تلقائياً. لتشغيل إنتاجي بدون بيانات تجريبية: `SEED_DEMO=false npm run seed` (تُنشأ المدن الـ 29 فقط؛ حساب المالك يُنشأ عبر الإعداد الآمن).

Docker:
```bash
docker build -t tawseela . && docker run -p 8080:8080 -v tawseela-data:/app/data -e OWNER_SETUP_TOKEN='...' -e JWT_SECRET='...' tawseela
```

---

## ما تم بناؤه

**العميل:** اختيار المدينة والعنوان (خريطة)، بحث موحّد للمتاجر والمنتجات، بانرات متحركة تلقائياً (أكل سوداني أصيل / وجبات سريعة / صيدليات / سوبر ماركت)، القطاعات الثلاثة، أقسام (الأسرع، الأعلى تقييماً، توصيل مجاني، الأقرب)، صفحة متجر بتبويبات ثابتة وبحث داخلي، نافذة تخصيص (أحجام، إضافات إلزامية/اختيارية، استثناءات، ملاحظات للمطبخ)، أزرار `+/−` مباشرة في السوبر ماركت، رفع الوصفة الطبية للأدوية التي تتطلبها، سلة متجر واحد مع تنبيه التبديل، كود خصم وإكرامية ودفع نقدي أو بنكك، تتبع مباشر (SSE) مع خريطة موقع المندوب، إلغاء قبل قبول المتجر، تقييم مزدوج (المتجر + المندوب)، فاتورة قابلة للطباعة، إعادة الطلب، الإشعارات، إدارة العناوين.

**التاجر:** طابور طلبات مباشر بتنبيه صوتي، قبول مع وقت التحضير أو رفض بسبب (مع استرداد المخزون والكود تلقائياً)، "جاهز للاستلام"، طباعة تذكرة المطبخ، إدارة كاملة للتصنيفات والمنتجات والصور ومجموعات الإضافات والمخزون، حالة المتجر (مفتوح/مزدحم/مغلق) وساعات العمل وموقع المتجر، تقارير المبيعات وصافي المستحقات، تسجيل الشركاء مع رفع المستندات الرسمية وإعادة الرفع عند الرفض.

**المندوب:** متصل/غير متصل، طلبات قريبة بالمسافة والأجرة والنقد المطلوب تحصيله، سير عمل خطوة بخطوة (التوجه للمتجر ← الوصول ← الاستلام ← التوجه للعميل ← التسليم)، إرسال الموقع، المحفظة (نقد محصّل، أرباح، الصافي، سقف النقد)، الرحلات والتسويات، التسجيل بالمستندات وحالة المراجعة.

**الإدارة:** مؤشرات (GMV، الإيراد، الطلبات النشطة، المناديب المتصلون، متوسط زمن التوصيل، الالتزام بـ SLA، نسبة الإكمال)، المدن الـ 29 (تفعيل/إيقاف، رسوم أساسية، سعر الكيلو، الحد الأدنى، العمولة، سقف النقد، إحصاءات)، اعتماد التجار مع عارض المستندات وقائمة تحقق لكل مستند (الاعتماد مستحيل قبل توثيق كل المستندات المطلوبة)، اعتماد المناديب، التسويات المالية بقيد مزدوج وإيصال مطبوع وتصدير CSV، مستحقات التجار، مراقبة الطلبات والتدخل (إلغاء/إعادة تعيين)، العملاء، البانرات (إضافة/تعديل/ترتيب/إخفاء مع معاينة)، إشراف على منتجات كل المتاجر، أكواد الخصم، الإعدادات، الموظفون بمصفوفة صلاحيات ونطاق مدن، وسجل النشاط.

---

## البنية

```
server/
  index.js            نقطة التشغيل
  app.js              الخادم، التوجيه، معالجة الأخطاء، تحديد المعدل، الملفات الثابتة
  db.js               SQLite (node:sqlite) + المخطط + المعاملات
  seed.js             29 مدينة، متاجر، منتجات، مناديب، موظفون، أكواد، بانرات، طلبات أسبوع
  lib/auth.js         scrypt، توكنات HMAC، RBAC، نطاق المدن، سجل النشاط
  lib/orders.js       التسعير، الأكواد، آلة حالات الطلب الذرية
  lib/ledger.js       القيد المزدوج، مركز المندوب، التسويات
  lib/events.js       الوقت الحقيقي (Server-Sent Events) والإشعارات
  lib/geo.js          المسافة، رسوم التوصيل، ساعات العمل
  lib/files.js        رفع الملفات مع التحقق من نوعها الفعلي (عامة/خاصة)
  lib/validate.js     التحقق من المدخلات
  routes/             public · auth · customer · merchant · courier · admin
web/
  shared/             نظام التصميم، أدوات الواجهة، عميل API، الخرائط
  customer/ merchant/ courier/ admin/
tests/e2e.test.js     اختبارات التكامل
```

### آلة حالات الطلب
`PLACED → PREPARING → READY_FOR_PICKUP → PICKED_UP → ON_THE_WAY → DELIVERED`، والفروع `REJECTED` (المتجر، قبل القبول) و`CANCELLED` (العميل قبل القبول؛ الإدارة قبل التسليم).
حالة المندوب منفصلة: `RIDER_ASSIGNED → ARRIVED_AT_STORE`، والاستلام يتطلب أن يكون الطلب جاهزاً والمندوب في المتجر.
كل انتقال تحديث ذري مشروط (`UPDATE … WHERE status IN (…)`) داخل معاملة، لذا لا يمكن لمندوبين قبول نفس الطلب أو تنفيذ إجراء مرتين. كل انتقال يُسجل في `order_events`.

### المالية (قيد مزدوج)
عند التسليم: مدين `COURIER_CASH` (نقداً) أو `PLATFORM_BANK` (بنكك) بالإجمالي؛ دائن `COURIER_PAYABLE` (رسوم المندوب + الإكرامية)، `MERCHANT_PAYABLE` (المنتجات − العمولة − دعم التوصيل المجاني)، `PLATFORM_REVENUE` (العمولة + رسوم الخدمة − الخصم). كل قيد مجموعه صفر.
صافي المندوب = النقد المحصّل − الأرباح المستحقة؛ موجب = المندوب مدين للمنصة. إذا تجاوز النقد سقف المدينة تُمنع عنه الطلبات النقدية حتى التسوية. التسوية: تسليم نقدي، تحويل بنكك (المرجع إلزامي)، أو مقاصة.

### الصلاحيات
`cities.view/manage`، `merchants.view/approve`، `couriers.view/approve`، `finance.view/settle`، `orders.view/intervene`، `content.view/manage`، و`staff.manage` للمدير العام فقط ولا يمكن منحها. تُفرض في الخادم على كل مسار، مع نطاق مدن لكل موظف، وتُخفى في الواجهة.

### الوقت الحقيقي
SSE على `/api/events` بقنوات: المستخدم، المتجر، مناديب المدينة، الإدارة. يعيد المتصفح الاتصال تلقائياً.

---

## ملاحظات قبل الإنتاج (تحتاج مفاتيح أو قرار منك)

- **OTP عبر SMS:** الدخول حالياً برقم الهاتف وكلمة المرور. ربط OTP يحتاج مزود رسائل ومفتاحه.
- **الدفع الإلكتروني:** "بنكك" حالياً يُسجّل برقم العملية الذي يدخله العميل دون تحقق آلي. التحقق يحتاج بوابة دفع ومفاتيحها.
- **الخرائط:** Leaflet + OpenStreetMap من CDN (بدون مفتاح). إذا تعذر التحميل تظهر الإحداثيات كبديل. يمكن استبدالها بخرائط Google عند توفر مفتاح.
- **الإشعارات:** داخل التطبيق ومباشرة عبر SSE. إشعارات الهاتف (FCM/APNs) تحتاج مفاتيح.
- **الصور:** البيانات التجريبية تستخدم رسومات إيموجي. يمكن رفع صور حقيقية من بوابة التاجر أو الإدارة.
- **التوسع:** SQLite وناقل أحداث في الذاكرة يناسبان خادماً واحداً. للتشغيل على عدة خوادم: PostgreSQL وRedis pub/sub لقنوات SSE وتخزين ملفات خارجي (S3).
- **الأنواع:** الكود JavaScript (ES modules) مع تحقق صارم من المدخلات في الخادم، وليس TypeScript، حتى لا يحتاج أي حزم.
- غيّر `ADMIN_PASSWORD` و`JWT_SECRET` قبل النشر، وشغّل الخادم خلف HTTPS (Nginx/Caddy).

---

## English summary

Zero-dependency Node 22 + SQLite delivery marketplace with four Arabic RTL web apps (customer PWA, merchant portal, courier app, super-admin), atomic order state machine, double-entry courier ledger with COD caps and settlements, granular staff RBAC with city scoping and audit log, SSE real-time updates, and 29 seeded Sudanese cities. Run `npm start`; run `npm test` for the end-to-end suite.


---

## الأمان والمصادقة

- **التحقق عبر واتساب (WhatsApp Business Cloud API الرسمي من Meta):** كل تسجيل جديد (عميل، مندوب، صاحب متجر) يتطلب رمزاً من 6 أرقام يُرسل عبر قالب مصادقة معتمد. صلاحية الرمز 5 دقائق، و5 محاولات خاطئة كحد أقصى، ومهلة 60 ثانية قبل إعادة الإرسال. حدود لكل رقم ولكل شبكة وحد عام بالساعة، مع حقل خفي لصد الروبوتات. الرمز يُستخدم مرة واحدة ويُخزَّن مشفّراً، ولا يُعلَّم أي رقم كمؤكَّد بدون تحقق ناجح. فشل التسليم يصل عبر Webhook موقَّع.
- **حساب المالك:** يُنشأ مرة واحدة عبر `/admin/#/setup` برمز `OWNER_SETUP_TOKEN`، ويستخدم البريد وكلمة المرور (Argon2id) مع تحقق ثنائي إلزامي (TOTP) و10 رموز استرداد. يُقفل مؤقتاً بعد 5 محاولات فاشلة. الاسترداد بالبريد يتطلب أيضاً العامل الثاني.
- **الجلسات:** جلسات خادم قابلة للإلغاء تنتهي بعد 30 دقيقة خمول أو 12 ساعة كحد أقصى. صفحة «الأمان والجلسات» تعرض الأجهزة وسجل الدخول، وتصل تنبيهات (داخل التطبيق وبالبريد) عند الدخول من جهاز جديد أو القفل أو فشل التحقق الثنائي. الإجراءات الحساسة تتطلب إعادة تأكيد الهوية.
- **الحماية العامة:**
  - سياسة أمان محتوى (CSP) صارمة بدون سكربتات مضمّنة، مع HSTS ومنع التأطير.
  - رفض الطلبات من مصادر أخرى، وحدود معدل للطلبات.
  - استعلامات SQL مُعاملة، وفحص الملكية في كل مسار.
  - إبطال الرموز عند تغيير كلمة المرور.
  - الأدوار والصلاحيات تُفرض في الخادم فقط، ولا يمكن لأي مستخدم إنشاء حساب مدير أو ترقية نفسه.

متغيرات البيئة: `OWNER_SETUP_TOKEN`, `PUBLIC_URL`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_TEMPLATE_NAME`, `WHATSAPP_TEMPLATE_LANG`, `WHATSAPP_APP_SECRET`, `WHATSAPP_WEBHOOK_VERIFY_TOKEN`, `RESEND_API_KEY`, `EMAIL_FROM` (انظر `.env.example`).

## AI Office – المكتب الإلكتروني (owner only: `/admin/#/ai`)

A coordinated workforce of eight employees (أحمد المدير التنفيذي، خالد، نورة، عمر، مريم، سارة، يوسف، ليان) that runs inside
Tawseela with **zero additional cost**:

- **Rules-based, honestly labelled.** Employees execute predefined workflows (`server/ai/playbooks.js`) on real data and
  label every result `تنفيذ آلي بقواعد`. Ahmed (`server/ai/ahmed.js`) matches Sudanese/standard Arabic commands to known
  intents, delegates, verifies sub-results against recorded tool calls and replies once; unknown requests get a
  clarification, never a guess.
- **Operations engine** (`server/ai/engine.js`, `server/ai/tools.js`): explicit per-employee allowlist of narrow tools,
  validation, rate limits, idempotency keys, audit of every call (`ai_tool_calls`). No SQL/code/API access for employees.
- **Approval levels:** 1 automatic (read / routine), 3 owner approval (store/courier decisions, complaint resolutions).
  Approvals are bound to an exact payload hash, executed once, through the same functions as the admin portal; money is
  never moved automatically.
- **Emergency controls:** monitoring-only mode, write stop, finance stop, per-employee suspension, cancel pending tasks.
  A fresh install starts in monitoring mode with automatic triggers off (staged rollout).
- **Triggers** (idempotent): new courier / store application, new complaint, finance scan every 6 h, daily report 23:30
  Khartoum. Retries with backoff, dead-letter to the owner, lease recovery, 90-day log retention (fits the 500 MB volume).
- **Generative AI (free tiers, with failover):** `server/ai/llm.js` chains `GEMINI_API_KEY` → `GROQ_API_KEY` → optional
  `AI_BASE_URL`/`AI_MODEL` (e.g. self-hosted Ollama) → rules engine. Models are auto-selected from each provider's live list
  (override with `GEMINI_MODEL` / `GROQ_MODEL`); rate-limited providers cool down and the next takes over; usage is metered
  and capped (`AI_DAILY_TOKEN_CAP`, `AI_MONTHLY_TOKEN_CAP`). `server/ai/agent.js` runs real conversations where the model can
  only call the employee's allowlisted engine tools plus delegate / consult a colleague / start a meeting. A provider
  self-test is logged at startup. Voice is deferred and disabled.
- **Meetings** (`server/ai/meetings.js`): owner + Ahmed + chosen employees in one room; each speaks from their own data,
  named participants answer, Ahmed writes the minutes on close.
- Also added: customer complaints (`/customer/#/complaints`), payment-receipt upload on orders (store still confirms),
  admin complaints page (`/admin/#/complaints`).

## Off-site backup (weekly, encrypted, emailed to the owner)

Owner → Security → «نسخة احتياطية أسبوعية في بريدك»: create the backup key (shown once — write it down), then a
compressed AES-256-GCM encrypted copy (`.twbk`) of the database (+ uploaded files when they fit) is emailed every week.
Restore: `node scripts/restore-backup.mjs tawseela-backup-YYYY-MM-DD.twbk "<key>" ./restored` then run the app with
`DATA_DIR=./restored` (or move it to a server with the migration tools).
