# Синхронизация с Google Drive

Нов обект, качен в Drive, сам излиза на сайта: всеки ден в 04:00 UTC (и при ръчно пускане) GitHub Action `.github/workflows/sync-drive.yml` пуска `scripts/sync-drive.mjs`. Ако има нещо ново, сайтът се строи за проверка, промените се записват в `main` и се качват във Vercel. Падне ли build-ът, нищо не се записва.

## Как се подреждат папките

- Папка в Drive: `1pXALH0lKNeaUr8oyx1DFjbLex8E7ZYO1` (собственик office@artstroyltd.com).
- Всяка подпапка е един проект, напр. „София, Бояна“. Файлове в самия корен (напр. самотна снимка) се пропускат.
- Снимки: HEIC, JPG или PNG. Стават WebP (дълга страна до 2400 px, без метаданни) с малки копия 640 и 1024 px. Корица е файлът с име „корица…“ или „cover…“; без такъв е първата снимка по име при първия пуск и остава същата, когато после се добавят снимки (нова корица се сменя само с файл „корица“). Проект излиза при поне 2 снимки.
- Описание (по желание): попълненият шаблон `Шаблон-нов-проект-АРТСТРОЙ.docx`, Google Doc по същия шаблон или `.txt` с редове „Етикет: стойност“ (напр. `Заглавие: …`, `Категория: Хотели и туризъм`, `Описание: …`).
  - Без описание или без заглавие: заглавието и локацията са името на папката.
  - Категория: една от петте (Жилищни сгради, Хотели и туризъм, Обществени сгради, Инфраструктура, Паркове и детски площадки), с малки или главни букви. Без нея категорията се избира от Jev (OpenRouter) по името на папката и корицата; без ключ е „Жилищни сгради“ с предупреждение в лога. Веднъж дадена, категорията остава, докато описанието не я смени.
  - Техническите показатели и документите от шаблона излизат в „Протокол“ на страницата, само ако са попълнени.

## Какво прави и какво не прави

- Нов проект получава номер след старите 55 (56, 57, …) и адрес `/proekti/<slug>/`; номерът и адресът не се сменят после.
- Нова снимка в стара папка се добавя в галерията. Вече свалена снимка не се тегли пак (по id и md5 на файла в Drive).
- Нищо не се трие: папка или снимка, махната от Drive, остава на сайта и в лога излиза предупреждение. Махането става ръчно в `src/data/drive-projects.json` и `public/projects/drive/`.
- Без промени в Drive не се пипа нито един файл и няма комит.
- Пускът спира сам след 35 минути, между два проекта; готовото се записва и качва, а следващият ден продължава. Първото сваляне (~390 снимки, ~1,6 GB) отнема един-два пуска.
- Снимките от iPhone (HEIC в Display P3) се преобразуват в sRGB, за да не избледнеят.
- **Графикът не заспива.** GitHub спира графика в публично репо след 60 дни без активност. Затова workflow-ът при всеки пуск се включва отново през API (`gh api -X PUT …/actions/workflows/sync-drive.yml/enable`, с `permissions: actions: write`), без празни комити. Ако все пак в Actions пише „This scheduled workflow is disabled“, натиснете „Enable workflow“.
- Всички снимки (с малките копия) влизат в git; репото расте с всеки обект (първият пуск добавя стотици MB).

Ръчно пускане локално: `GOOGLE_SERVICE_ACCOUNT_JSON="$(cat ключ.json)" node scripts/sync-drive.mjs`. Проба без Drive: `node scripts/sync-drive.mjs --source tests/fixtures/drive --out /tmp/proba`. Тестове: `npm test`.

## Настройка (еднократно)

1. **Google Cloud проект.** https://console.cloud.google.com → горе „Select a project“ → „New project“ (напр. `artstroi-sait`) → Create.
2. **Drive API.** В проекта: „APIs & Services“ → „Library“ → „Google Drive API“ → Enable.
3. **Service account.** „IAM & Admin“ → „Service Accounts“ → „Create service account“ (име `drive-sync`), без роли → Done. Запишете имейла му (`drive-sync@<проект>.iam.gserviceaccount.com`).
4. **JSON ключ.** Отворете service account-а → „Keys“ → „Add key“ → „Create new key“ → JSON. Файлът се сваля веднъж; пазете го, не го слагайте в репото и не го пращайте по имейл.
   - Ако излезе „Service account key creation is disabled“, в организацията е включена политиката `iam.disableServiceAccountKeyCreation`; изключва я администратор в „IAM & Admin“ → „Organization Policies“.
5. **Споделяне на папката.** От office@artstroyltd.com: десен бутон на папката с проектите → „Share“ → имейлът на service account-а → роля **Viewer** → без известие → Share.
6. **GitHub secrets.** Репото в GitHub → Settings → Secrets and variables → Actions → „New repository secret“:
   - `GOOGLE_SERVICE_ACCOUNT_JSON`: цялото съдържание на JSON файла;
   - `OPENROUTER_API_KEY`: ключ от https://openrouter.ai/settings/keys (по желание; без него категорията по подразбиране е „Жилищни сгради“);
   - `VERCEL_TOKEN`: https://vercel.com/account/tokens → Create (обхват: екипа на проекта);
   - `VERCEL_ORG_ID` и `VERCEL_PROJECT_ID`: от `.vercel/project.json` след `vercel link` в папката на проекта (полетата `orgId` и `projectId`), или от Vercel → проекта → Settings → General.
7. **Проба.** GitHub → Actions → „Синхронизация с Google Drive“ → „Run workflow“. В лога: „нищо ново“ или списък с новите проекти; предупрежденията са жълти.

Ако `main` е защитен клон, на бота трябва разрешение да пише в него (Settings → Branches), иначе записът пада и нищо не се качва.
