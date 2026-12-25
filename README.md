# Vision board

Tələb: PHP 8.1+ (pdo_sqlite, curl, gd, mbstring). Build addımı yoxdur.

## Öz kompüterində aç
    php -S localhost:8000
Sonra brauzerdə http://localhost:8000

## Google Şəkillər nəticələrini panelə bağla
1. https://serper.dev saytında hesab aç, API açarını götür.
2. Açarı `config.local.php` faylına yaz: `<?php return 'AÇAR';` (bu fayl GitHub-a getmir).
Açar yalnız serverdə qalır, brauzerə getmir. Açar boşdursa axtarış Openverse ilə işləyir.

## Vercel
`api/index.js` eyni API-ni Node.js ilə verir: lövhələr Neon Postgres-də, şəkillər Vercel Blob-da saxlanır.
Layihəyə Blob mağazası və Neon inteqrasiyasını qoş (`BLOB_READ_WRITE_TOKEN`, `DATABASE_URL`), Google axtarışı üçün `SERPER_KEY` əlavə et, sonra `vercel --prod`.

## PHP hostinqinə qoy
Qovluğu bütövlükdə yüklə, `data` və `uploads` qovluqlarına yazma icazəsi ver.
Nginx istifadə edirsənsə `.htaccess` oxunmur, bunu əlavə et:

    location ^~ /data/ { deny all; }
    location ^~ /uploads/ { location ~ \.php$ { deny all; } }

## İcazələr
- Hər kəs öz lövhəsini yarada bilər və bütün lövhələri görür.
- Lövhəni yalnız yaradan adam dəyişir. «Başqaları da əlavə edə bilsin» seçilibsə, qonaqlar kart əlavə edir və yalnız öz kartlarını dəyişir.
- Sahiblik brauzerdə saxlanan açarla tanınır: brauzer yaddaşı silinsə, həmin lövhəni redaktə etmək olmur.
