# واجهات API

كل الاستجابات JSON. أخطاء الإدخال 400، الجلسة 401، الصلاحيات/CSRF/Origin 403، التعارض 409، كثرة الطلبات 429. لا تعيد الأخطاء المفاتيح أو كلمات المرور أو تفاصيل SQL.

| الطريقة والمسار              | الوظيفة                                                                                                |
| ---------------------------- | ------------------------------------------------------------------------------------------------------ |
| GET /api/health              | تحقق اتصال قاعدة البيانات دون كشف إعداداتها                                                            |
| GET /api/jobs                | q, city, mode, contract, education, experience, minSalary, includeUnknown, sort, page, pageSize, saved |
| GET /api/jobs/:id            | إعلان منشور وغير منتهٍ                                                                                  |
| POST /api/auth/register      | name, email, password؛ الدور user فقط                                                                  |
| POST /api/auth/login         | email, password                                                                                        |
| GET /api/auth/me             | الحساب الحالي ورمز CSRF وحالة MFA                                                                      |
| POST /api/auth/logout        | إبطال الجلسة الحالية                                                                                   |
| POST /api/auth/mfa/setup     | توليد مفتاح إعداد مؤقت مشفر                                                                            |
| POST /api/auth/mfa/confirm   | code لتأكيد المفتاح الجديد                                                                             |
| POST /api/auth/mfa/verify    | code لاستكمال تسجيل الدخول                                                                             |
| GET /api/me/saved            | معرّفات مفضلة صاحب الجلسة                                                                               |
| PUT /api/me/saved/:id        | حفظ وظيفة                                                                                              |
| DELETE /api/me/saved/:id     | إلغاء حفظ وظيفة                                                                                        |
| GET /api/admin/jobs          | status, page؛ مشرف/مدير                                                                                |
| POST /api/admin/jobs         | إنشاء/تحديث إعلان يدوي بعقد المصدر أدناه                                                               |
| PATCH /api/admin/jobs/:id    | status؛ نشر/إخفاء/إغلاق؛ مشرف/مدير                                                                     |
| GET /api/admin/sources       | المصادر وآخر عمليات المزامنة؛ مدير                                                                     |
| PATCH /api/admin/sources/:id | enabled؛ مدير                                                                                          |
| GET /api/admin/users         | الحسابات دون أسرار؛ مدير                                                                               |
| PATCH /api/admin/users/:id   | role, active؛ مدير؛ يبطل جلسات الحساب المعدل                                                           |
| GET /api/admin/audit         | آخر 100 عملية تدقيق؛ مدير                                                                              |

الطلبات المعدلة تحتاج Origin مطابقًا لـAPP_ORIGIN وContent-Type: application/json، وجلسة Cookie وX-CSRF-Token باستثناء التسجيل والدخول. رمز CSRF يأتي من `/api/auth/me` أو رد تسجيل الدخول. دور الإدارة يتطلب MFA، حتى بعد تسجيل الدخول الصحيح بكلمة المرور.

## ربط مصدر وظائف

متغير `JOB_PROVIDERS` قائمة JSON ثابتة من مسؤول النشر. مثال **غير مفعل**:

```json
[
  {
    "id": "licensed-feed",
    "name": "مزود معتمد",
    "url": "https://provider.example/jobs",
    "tokenEnv": "JOB_PROVIDER_TOKEN"
  }
]
```

ضع المفتاح في `JOB_PROVIDER_TOKEN` بمخزن الأسرار. لا تضع قيمة المفتاح في URL أو ملف المستودع. العامل يرسل Bearer عند وجود tokenEnv. endpoint لا يؤخذ من المستخدم أو من حقول الإعلان. لا يتبع redirects ولا يجلب شعارات أو ملفات من روابط الإعلانات.

المزود أو محوّله يعيد `{ "jobs": [...] }`، بحد 500 إعلان و1 MiB. كل إعلان بهذا الشكل:

```json
{
  "externalId": "provider-job-123",
  "title": "مطور واجهات",
  "company": "شركة مثال",
  "country": "SA",
  "city": "الرياض",
  "mode": "هجين",
  "contract": "دائم",
  "education": "بكالوريوس",
  "experience": 2,
  "salaryMin": 10000,
  "salaryMax": 14000,
  "description": "وصف نصي واضح للوظيفة دون HTML أو سكربتات.",
  "skills": ["TypeScript"],
  "category": "تقنية",
  "applyUrl": "https://employer.example/jobs/123",
  "publishedAt": "2026-11-25T09:00:00.000Z",
  "expiresAt": null
}
```

الرواتب ريال سعودي شهري؛ على المحوّل توحيد العملة والدورية قبل الإرسال. الحقول غير المعلنة `null`، ولا نستنتج الراتب أو سنوات الخبرة من فراغ. mode/contract/education تدعم «غير محدد». لا تزعم هذه الطبقة توافقًا مع مزود معين؛ يلزم تنفيذ محوّل حسب عقد المزود الذي يختاره صاحب المشروع.
