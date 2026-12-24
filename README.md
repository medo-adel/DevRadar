# DevRadar 📡

رادار بوستات تقنية حديثة في 5 تصنيفات: **.NET · Angular · Python · Computer Vision · Software Engineering**
من 5 مصادر: **LinkedIn · GitHub · DEV.to · Hacker News · RSS** — واجهة عربي RTL، فلاتر كاملة، من غير أي سيرفر.

Fresh tech posts/projects/articles in 5 categories from LinkedIn, GitHub, DEV.to, Hacker News and RSS feeds.
Pure static site (HTML/CSS/JS, no build step) — made for GitHub Pages.

## إزاي البيانات بتيجي؟ / How data works

| المصدر | الطريقة | التكلفة |
|---|---|---|
| GitHub | لقطة `data/github.json` بتتحدث **كل ساعة** بـ GitHub Actions: مشاريع جديدة آخر 30 يوم بالأعلى نجومًا + أحدث 3 أيام | مجاني |
| DEV.to | لقطة `data/devto.json` بتتحدث كل ساعة: الأحدث + الأعلى تفاعلًا آخر أسبوع لكل تاج | مجاني |
| Hacker News | لقطة `data/hackernews.json` بتتحدث كل ساعة، مع فلتر عنوان صارم | مجاني |
| LinkedIn | لقطة محفوظة في `data/linkedin.json` بتتحدث يوميًا: Apify أساسي (نص + تفاعل حقيقي) + طبقة Tavily مجانية من فهرس البحث بتزود التغطية | رصيد Apify المجاني + Tavily مجاني |
| RSS | لقطة `data/feeds.json` بتتحدث كل ساعة: مدونات رسمية لكل تصنيف (Microsoft .NET Blog، Angular Blog، Python Insider، PyImageSearch، Martin Fowler…) + Mastodon tag feeds | مجاني، من غير مفتاح |

ليه لقطات؟ لأن GitHub Search من غير توكن له حد **10 طلبات/دقيقة لكل IP**، والتحديث الواحد محتاج 10 طلبات —
وعلى شبكات الموبايل الـ IP مشترك بين ناس كتير فالحد بيخلص بسرعة وبيظهر HTTP 403.
الـ workflow `.github/workflows/refresh-data.yml` بيشتغل كل ساعة (الدقيقة 17) وبيستخدم `GITHUB_TOKEN`
التلقائي بتاع Actions (30 طلب بحث/دقيقة)، فالصفحة بتفتح فورًا من اللقطات من غير ما تضرب أي حد.
زرار «حدّث المصادر» لسه بيحاول يجيب لايف من متصفحك (طلبات GitHub متباعدة ومتسلسلة)،
ولو وصل للحد المؤقت بيعرض آخر لقطة محفوظة برسالة واضحة بدل ما يبوظ العرض.
تاريخ كل لقطة مكتوب في سطر حداثة كل مصدر بصراحة.

LinkedIn ماينفعش يتجاب لايف من صفحة عامة لأن ده محتاج توكن Apify، والتوكن **مش موجود في الكود أبدًا** —
بيتحط كـ GitHub Secret وبيتستخدم جوه الـ Action بس. تاريخ اللقطة مكتوب في الصفحة بصراحة.

«النهاردة» في فلتر التاريخ = يوم **القاهرة**، وعدّادات كل الفلاتر حية وبتعكس باقي اختياراتك قبل ما تدوس.

## تشغيل GitHub Pages / Enable GitHub Pages

الطريقة الأسهل: **Settings → Pages → Build and deployment → Source: Deploy from a branch → Branch: `main` / `(root)` → Save**.
بعد دقيقة الموقع هيبقى على `https://<username>.github.io/DevRadar/`.

أو سيب الـ workflow الجاهز `.github/workflows/pages.yml` ينشر تلقائيًا مع كل push
(في الحالة دي اختار Source: **GitHub Actions**).

## تحديث LinkedIn اليومي / Daily LinkedIn refresh

1. اعمل حساب مجاني على [Apify](https://apify.com) وخد التوكن من **Settings → API & Integrations**.
2. في الريبو: **Settings → Secrets and variables → Actions → New repository secret**
   الاسم: `APIFY_TOKEN` والقيمة: التوكن بتاعك.
3. الـ workflow `.github/workflows/refresh-linkedin.yml` هيشتغل يوميًا 7 الصبح بتوقيت القاهرة
   (أو يدويًا من تبويب **Actions → Refresh LinkedIn snapshot → Run workflow**)،
   يجيب أحدث بوستات آخر أسبوع للتصنيفات الخمسة بالتوازي ويحدّث `data/linkedin.json`.

من غير السر ده الـ workflow بيقف برسالة واضحة ومش بيلمس البيانات الموجودة.
تشغيلة واحدة ≈ 300 بوست، جوه الرصيد المجاني الشهري لـ Apify.

### طبقة Tavily المجانية (تغطية LinkedIn إضافية)

`scripts/fetch-tavily.mjs` بيبحث في فهرس Tavily عن بوستات `linkedin.com/posts`
(استعلامين لكل تصنيف، آخر أسبوع) ويدمج الجديد في `data/linkedin.json` تحت بوستات
Apify — عند التكرار نسخة Apify تكسب لأنها أكمل. التاريخ الدقيق بيتفك من رقم
الـ activity اللي في اللينك، وبوستات الوظائف والضوضاء بتتفلتر.

- التحديث اليومي بتاع Muse بيستخدم مفتاح Tavily بتاع محمد المحفوظ في الخزنة
  الآمنة (custom.tavily) — المفتاح مش في الكود ولا بيظهر. السكريبت كمان بيدعم
  `TAVILY_API_KEY` من البيئة (GitHub Secret) أو keyless mode من غير مفتاح.
  خطة Researcher المجانية 1000 كريديت/شهر من غير كارت، والتشغيلة 10 كريديت،
  فالتشغيل اليومي ≈ 300/شهر جوه المجاني.
- حدود صريحة: مقتطفات مش نص كامل، مفيش عدّادات لايكات/كومنتات (بتتعرض
  «من فهرس البحث»)، والفهرس ممكن يتأخر أيام عن النشر — فهي طبقة عمق لآخر
  أسبوع، مش بديل عن حداثة Apify.

## تشغيل محلي / Run locally

```bash
cd DevRadar
python -m http.server 8000
# افتح http://localhost:8000
```

لازم سيرفر محلي بسيط (فتح `index.html` مباشرة هيمنع قراءة `data/linkedin.json` بسبب CORS بتاع المتصفح).

## المميزات / Features

- فلاتر: مصدر، تصنيف، تاريخ (النهاردة/7/30 يوم بعدّادات حية)، نوع (مشروع، رابط GitHub، Demo، شرح، مقال، فيديو، وظيفة، عربي/English)، بحث نص/كاتب، أقل تفاعل
- إعلانات الوظائف مفلترة افتراضيًا مع زرار إظهار
- ترتيب بالنقاط (حداثة + تفاعل، مع شرح النقاط على كل كارت) أو الأحدث أو الأعلى تفاعلًا
- حفظ/مقروء/إخفاء مع تراجع/تاجات شخصية — بتتحفظ في متصفحك (localStorage)
- تصدير النتائج المفلترة Markdown أو JSON، نسخ الروابط
- سطر حداثة لكل مصدر: أحدث حاجة إمتى وعدد النهاردة كام، بصفر صريح لو مفيش

## حدود صريحة / Honest limits

- LinkedIn لقطة بتاريخها، مش لايف — حداثتها على قد آخر تحديث يومي. بوستات Tavily من فهرس بحث: مقتطفات، من غير تفاعل، وممكن تتأخر أيام.
- GitHub/DEV.to/Hacker News/RSS لقطات بتتحدث كل ساعة؛ التحديث اليدوي اللايف ممكن يصطدم بحد GitHub
  المؤقت (10 طلبات بحث/دقيقة من غير توكن) وساعتها بيتعرض آخر لقطة. النتائج اللايف بتتكاش 30 دقيقة في متصفحك.
- الترتيب heuristic (حداثة + تفاعل) مش ترتيب أي منصة الرسمي.
- تصنيف الأنواع (مشروع/Demo/وظيفة…) استنتاج من النص، وسببه ظاهر لما تقف على الشارة.
