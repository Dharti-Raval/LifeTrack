# LifeTrack — Personal Progress Tracker (2026–27)

LifeTrack is a cloud-based, private personal daily progress tracking system built with **Google Apps Script**, **Google Sheets**, **Apps Script HTML Service**, **MailApp**, and optional **Gemini API** analysis. Your laptop does not need to remain switched on once deployed.

## Features

- **Daily 9:00 AM IST Email Reminder**: Sends at most one daily email per IST calendar day with your due tasks and direct link to your private web checklist.
- **Mobile-Friendly Web Checklist**: Shows today's IST date, due tasks, interactive checkboxes, live progress bar, optional daily reflection, and submission confirmation with saved timestamps.
- **Post-Submission Task Additions**: Asks whether you want to add one or multiple tasks after submitting. Newly added tasks due today activate immediately, appear on today's checklist while preserving prior completions/timestamps, and can be updated and resubmitted without triggering duplicate emails.
- **Dynamic Task Frequencies**: Supports `daily`, `weekdays` (selected weekdays), `weekly`, `monthly` (clamped cleanly on shorter months), and `once`, with optional end dates and default `start_date` set to the IST creation date.
- **Missed-Day Management**: End-of-day sweep marks unsubmitted days and incomplete due tasks as `missed` without overwriting submitted records or creating missed entries before a task's `start_date`. Supports historical / late corrections.
- **Thursday Night Weekly Reports (Fri–Thu)**: Computes total scheduled, completed, missed, completion percentage, day-wise performance, task-wise consistency, best/weakest day, and practical recommendations.
- **Dec 18–31, 2026 14-Day Challenge & 2027 Continuity**: Starts with an empty task list on Dec 18, 2026; combines the Dec 25–31 weekly report and the full 14-day challenge retrospective into a single Dec 31 email; and continues seamlessly into January 1, 2027+ without resetting history or stats.
- **Optional Gemini AI + Statistical Fallback**: Stores `GEMINI_API_KEY` solely in Apps Script Script Properties (never in HTML/client JS) and automatically falls back to deterministic statistical analysis if the key is absent, quota is exceeded, or the API fails.

## Project Structure

- `Code.gs` — Backend engine, Google Sheets DB initialization, scheduling, missed-day sweep, reporting, Gemini + fallback analysis, and time-based trigger handlers.
- `Index.html` — Responsive web app shell (Checklist, Manage Tasks, History & Reports tabs, Edit Task modal).
- `Styles.html` — Mobile-first CSS styles included via `include('Styles')`.
- `Client.html` — Client-side state management and `google.script.run` bridge included via `include('Client')`.
- `appsscript.json` — Apps Script manifest configured for `Asia/Kolkata`, V8 runtime, and `MYSELF` private web app access.
- `SETUP_GUIDE.md` — Exact step-by-step instructions to deploy as a standalone Google Apps Script web app.
- `TEST_PLAN.md` — Automated local tests and manual cloud verification checklist.
- `tests/` — Local Node.js unit & integration tests running `Code.gs` against an in-memory Apps Script mock.

## Database Schema (Auto-Initialized Sheets)

1. `Tasks` — Task definitions (`task_id`, `name`, `description`, `frequency`, `schedule_param`, `start_date`, `end_date`, `active`, `created_at`, `updated_at`)
2. `Daily_Log` — One row per date (`date`, `status`, `total_due`, `completed_count`, `missed_count`, `completion_pct`, `reflection`, `submitted_at`, `last_updated_at`, `submission_count`, `is_late_correction`)
3. `Task_Progress` — Composite `date__task_id` completion rows
4. `Weekly_Reports` — Stored Fri–Thu reports and Dec 31 combined challenge retrospective
5. `Settings` — Key-value configuration and idempotency guards (`last_daily_email_date`, `last_eod_processed_date`, `last_weekly_report_week`, etc.)
6. `Activity_Log` — Audit trail of submissions, edits, emails, fallbacks, and trigger runs
