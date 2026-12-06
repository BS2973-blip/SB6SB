# RegTools License Server

خادم مستقل لمساري ترخيص RegTools فقط:

- `POST /v1/license/activate`
- `POST /v1/license/status`
- `GET /v1/license/status`

لا يحتوي المشروع على وظائف Pool أو Regatta ولا يمررها إلى أي خادم آخر.

## النشر على Render

1. اربط مستودع GitHub بخدمة **Web Service**.
2. استخدم `npm ci` كأمر البناء و`npm start` كأمر التشغيل، أو اختر ملف `render.yaml`.
3. أضف متغيري البيئة `SIGNING_SECRET` و`ADMIN_SECRET` من لوحة Render. لا تضعهما في GitHub.
4. اختبر `https://SERVICE.onrender.com/health` حتى يعيد `{"ok":true}`.
5. بعد تشغيل الخدمة أرسل رابط Render لتحديث APK.

## إدارة مفتاح

أنشئ مفتاحًا عبر طلب محمي:

```bash
curl -X POST "$SERVICE/admin/licenses" \
  -H "Authorization: Bearer $ADMIN_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"key":"CLIENT-001","plan":"standard","expiresAt":"2030-01-01T00:00:00Z","maxDevices":1}'
```

ثم يرسل التطبيق `license_key` و`device_id` إلى مساري التفعيل والتحقق. يقبل الخادم أيضًا الأسماء البديلة `licenseKey` و`deviceId`.

## ملاحظة مهمة عن التخزين

الخطة المجانية في Render لا تضمن بقاء الملفات المحلية بعد إعادة التشغيل. استخدم `LICENSE_KEYS_JSON` للمفاتيح الأولية أو اربط قاعدة بيانات/قرصًا دائمًا قبل الاستخدام الإنتاجي.

هذا المشروع يوفّر واجهة ترخيص عامة قابلة للتشغيل، لكن توافقه الحرفي مع APK الحالي يعتمد على شكل JSON الذي يرسله التطبيق ويقرأه. بعد نشر Render يجب اختبار التفعيل قبل تعديل النسخة النهائية من APK.
