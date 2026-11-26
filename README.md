# جسور (Josour) — منصة البيانات الحية والاستوديو التفاعلي

منصة ويب عربية تفاعلية لعرض البيانات الحية مع استوديو تصدير يومي لصور الستوري وفيديوهات الريلز المتحركة (9:16 - 10 ثوانٍ)، بالإضافة إلى صفحة البث المباشر للحرم المكي متعددة الجودات.

## الأقسام المتضمنة
- **أسعار الدولار في البنوك المصرية** (شراء وبيع لحظي).
- **توقعات الأرصاد ومستقبل الطاقة النظيفة في مصر**.
- **أسعار العملات مقابل الجنيه المصري**.
- **أسعار الذهب في مصر بجميع العيارات**.
- **التعداد السكاني في مصر لايف**.
- **إحصائيات الحرم المكي لايف** + صفحة بث مباشر (`/haram-live`) بجودات متعددة (`Auto / 720p / 480p / 360p`).

---

## طريقة الرفع على GitHub مجاناً

### الطريقة الأولى: عبر الموقع مباشرة (بدون أوامر)
1. فك الضغط عن الملف المضغوط `josour-github-ready.zip`.
2. أنشئ مستودعاً جديداً (New Repository) على حسابك في [GitHub](https://github.com/new) واختر **Public** (مجاني بالكامل).
3. اضغط على **uploading an existing file** ثم اسحب جميع الملفات والمجلدات المستخرجة إلى الصفحة، ثم اضغط **Commit changes**.

### الطريقة الثانية: عبر Git في سطر الأوامر
```bash
git init
git add .
git commit -m "Initial commit - Josour Live Portal"
git branch -M main
git remote add origin https://github.com/USERNAME/REPO_NAME.git
git push -u origin main
```

---

## النشر والاستضافة المجانية من GitHub

لأن الموقع يحتوي على خادم خلفي (`server.ts`) لجلب المصادر الحية وتمرير البث المباشر بأمان، فإن استضافة **GitHub Pages** وحدها لا تكفي لتشغيل الخادم الخلفي. يمكنك ربط مستودع GitHub بأي منصة استضافة Node.js مجانية مثل **Render** أو **Koyeb**:

1. سجّل دخول بحساب GitHub على [Render.com](https://render.com) (الخطة المجانية Free).
2. اختر **New + -> Blueprint** أو **Web Service** وحدد المستودع الخاص بك (ملف `render.yaml` مرفق وجاهز تلقائياً):
   - **Runtime**: Node 22+
   - **Build Command**: `npm install --include=dev && npm run build`
   - **Start Command**: `node server.ts`
   - **Environment Variable**: `NODE_ENV=production`
3. بعد ظهور الرابط المجاني للموقع، أضف نطاق الموقع الجديد إلى **Authorized Domains** داخل إعدادات Firebase Authentication إذا كنت تستخدم تسجيل الدخول بحساب Google.

---

## التشغيل المحلي (Local Development)

يتطلب **Node.js 22.18** أو أحدث:

```bash
npm install
npm run dev
```

ثم افتح المتصفح على: `http://localhost:3000`
