# 🔐 Maxfiy Kalkulyator-Chat (PWA)

Tashqi ko'rinishi oddiy **Kalkulyator**, ichki qismi esa faqat taklif qilingan va tasdiqlangan insonlar uchun **shifrlangan maxfiy chat**.

## ✨ Imkoniyatlar
- **Kalkulyator niqobi**: Oddiy arifmetik amallarni bajaradi. Maxsus PIN-kod (boshlang'ich: `1234`, keyin `=`) terilganda maxfiy chat ochiladi.
- **Private Chat**: Umumiy maxfiy guruh va 1-ga-1 shaxsiy chatlar.
- **Voice Message**: Mikrofon orqali ovozli xabar yozish va yuborish.
- **Photo & Video**: Rasm va video yuborish.
- **Online Status & Typing...**: Kim onlayn ekanligi va yozayotganini real-time ko'rish.
- **Invite & Approval**: Birinchi kirgan foydalanuvchi **Admin** bo'ladi. Yangi odamlar faqat **Taklif kodi (Invite Code)** orqali kirib, Admin tasdiqlaganidan keyingina yozisha oladi.
- **E2EE**: Matnli xabarlar brauzerning o'zida AES-GCM bilan shifrlanadi.

---

## 🚀 1-qadam: Firebase ulash (Bepul)
1. [Firebase Console](https://console.firebase.google.com/) ga kiring va **Create a project** tugmasini bosing.
2. Loyiha ichida **Build → Realtime Database** ga kiring, **Create Database** bosing (test mode'da boshlash mumkin).
3. **Build → Storage** ga kiring va **Get started** bosing (rasm, video va ovozli xabarlar uchun).
4. **Project Settings (⚙️) → Your apps → Web (`</>`)** ni tanlang, ilova nomini yozing va chiqqan `firebaseConfig` obyektini nusxalang.
5. `firebase-config.js` faylini ochib, o'sha `firebaseConfig` ma'lumotlarini joylashtiring.

---

## 🌐 2-qadam: GitHub Pages orqali ishga tushirish
1. GitHub'da yangi repository yarating (masalan, `calc-app`).
2. Ushbu papkadagi barcha fayllarni (`index.html`, `styles.css`, `app.js`, `firebase-config.js`, `manifest.json`, `sw.js`) repository'ga yuklang.
3. Repository'da **Settings → Pages → Source** bo'limidan `main` branch'ni tanlab **Save** bosing.
4. Tayyor havolani telefoningiz brauzerida oching va **"Add to Home Screen" (Bosh ekranga qo'shish)** tugmasini bosing — ilova telefoningizda xuddi oddiy kalkulyator ilovasidek o'rnatiladi!

---

## 🔑 Boshlang'ich kirish
- Kalkulyatorda `1234` terib `=` tugmasini bosing.
- Birinchi bo'lib kirganingizda siz **Admin** bo'lasiz.
- Chat ichidagi **⚙️ (Sozlamalar)** tugmasi orqali **PIN kodni o'zgartirishingiz**, **Taklif kodini** olishingiz va yangi foydalanuvchilarni **tasdiqlashingiz** mumkin.
