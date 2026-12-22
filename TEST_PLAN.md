# LifeTrack Test Plan

## 1. Local Automated Test Suite (Node.js + GAS Mock Sandbox)

Local tests run directly against `Code.gs` inside an isolated `vm` sandbox (`tests/gas_mock.js`) that simulates `SpreadsheetApp`, `PropertiesService`, `ScriptApp`, `LockService`, `MailApp`, `Session`, `HtmlService`, `UrlFetchApp`, and `Asia/Kolkata` `Utilities.formatDate` behavior.

Run locally:

```powershell
node --test tests/lifetrack.test.js
```

### Automated Test Coverage

1. **Database Initialization & Idempotency**: Verifies auto-creation of all 6 sheets and preservation of customized `Settings` across repeated `initializeDatabase()` calls.
2. **Task Frequency Calculations**: Verifies `daily`, `weekdays`, `weekly`, `monthly` (including clamping day `31` to Feb `28` in 2027), `once`, and `start_date`/`end_date` bounds.
3. **New Task Activation Dates**: Verifies IST midnight boundary (`01:00 IST` vs prior UTC day), default `start_date`, and that no missed records are created prior to `start_date`.
4. **Adding Tasks After Submission**: Verifies adding single or multiple tasks after today's submission immediately activates due tasks on today's checklist, preserves `submitted_at` and existing completions/reflection, allows resubmission, and sends zero reminder emails.
5. **Repeated Submissions**: Verifies idempotency (1 row in `Daily_Log`, 1 row per task in `Task_Progress`, incrementing `submission_count`).
6. **Missed-Day Detection**: Verifies `processEndOfDay()` marks unsubmitted days and incomplete due tasks as `missed`, preserves submitted days and completed tasks, and stays idempotent on re-run.
7. **Historical Corrections & Deactivation**: Verifies late corrections flip `missed` -> `corrected` and task deactivation stops future scheduling while preserving historical `Task_Progress` records.
8. **Daily Reminder Idempotency**: Verifies `triggerDailyReminder()` sends at most once per IST day.
9. **Weekly Reporting, Dec 31 Combined Retrospective & 2027 Continuity**: Verifies Friday–Thursday week bounds, Week 1 (`2026-12-18..2026-12-24`), Dec 31 combined `weekly_plus_challenge` single email (`2026-12-18..2026-12-31`), idempotency, and seamless rollover to `2027-01-01` and `2027-01-07`.
10. **Gemini API & Statistical Fallback**: Verifies `GEMINI_API_KEY` is read from Script Properties, sent via `x-goog-api-key` header (not URL), falls back cleanly on HTTP 429 quota errors, and never leaks into HTML/JS files.
11. **Duplicate Trigger Prevention**: Verifies repeated `setupTriggers()` calls maintain exactly 3 `Asia/Kolkata` triggers.
12. **Security & Input Validation**: Verifies owner-account restriction and rejection of empty names, unsupported frequencies, empty weekday lists, reversed date ranges, and future submission dates.
13. **Client JS Syntax**: Verifies `Client.html` script parses without syntax errors.
14. **Task Updates & Sheets Date Coercion**: Verifies `updateTask()` preserves history and `normalizeCellYMD_` handles Google Sheets `Date` cell auto-conversion.

## 2. Cloud Verification Checklist (After Manual Deployment)

> Local mock execution verifies application logic, not Google Cloud IAM, OAuth scopes, or Apps Script trigger execution.

After following `SETUP_GUIDE.md`, verify in the live Apps Script environment:

1. **Private Access**: Web app URL opens for the owner account and blocks a different Google account / incognito session.
2. **Real Sheets Persistence**: Submitting on mobile updates `Daily_Log` and `Task_Progress` in `LifeTrack 2026-27 Database` with IST timestamps.
3. **MailApp Delivery**: Running `sendDailyReminder()` once delivers an email to `owner_email` with a working web app link, and running it a second time the same IST day skips sending.
4. **Gemini Optional Key**: With `GEMINI_API_KEY` unset, `Weekly_Reports` records `statistical_fallback`; with a valid key set in Script Properties, it records `gemini`.
5. **Triggers Window**: Apps Script **Executions** log shows `triggerDailyReminder`, `triggerEndOfDay`, and `triggerWeeklyReport` executing cleanly in `Asia/Kolkata`.
