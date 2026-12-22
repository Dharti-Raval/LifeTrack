# LifeTrack Setup & Deployment Guide (Standalone Google Apps Script)

Follow these steps in order when you are ready to deploy LifeTrack to your Google account.

## 1. Create a Standalone Apps Script Project

1. Open [script.google.com](https://script.google.com) signed into **your personal Google account** (the same account that should own the data and receive emails).
2. Click **New project** and rename it to **LifeTrack 2026–27**.

## 2. Enable Manifest Editing & Copy Project Files

1. In the Apps Script editor, click **Project Settings** (gear icon on the left) and check **Show "appsscript.json" manifest file in editor**.
2. Return to **Editor** (`</>`):
   - Replace `appsscript.json` with the contents of local `appsscript.json`.
   - Replace `Code.gs` with the contents of local `Code.gs`.
   - Click **+** next to Files -> **HTML**, create `Index` (Apps Script saves it as `Index.html`), and paste local `Index.html`.
   - Create HTML file `Styles` and paste local `Styles.html`.
   - Create HTML file `Client` and paste local `Client.html`.
3. Click **Save project** (`Ctrl+S`).

> **Note:** Do not upload the `tests/` folder into Apps Script; it is only for local verification.

## 3. Initialize the Google Sheets Database

1. In the top toolbar of the Apps Script editor, select the function `initializeDatabase` and click **Run**.
2. When prompted for permissions, click **Review permissions** -> choose your Google account -> **Advanced** -> **Go to LifeTrack 2026–27 (unsafe)** -> **Allow**.
3. Open Google Drive and verify a new spreadsheet named **`LifeTrack 2026-27 Database`** was created containing 6 tabs:
   - `Tasks`
   - `Daily_Log`
   - `Task_Progress`
   - `Weekly_Reports`
   - `Settings`
   - `Activity_Log`
4. Open the `Settings` tab and verify `owner_email` contains your Google email address. (If blank, enter your email address in the `value` column next to `owner_email`.)

## 4. Deploy as a Private Web Application

1. In the Apps Script editor, click **Deploy** -> **New deployment**.
2. Click the gear icon next to **Select type** and choose **Web app**.
3. Configure:
   - **Description**: `LifeTrack v1`
   - **Execute as**: `Me (<your email>)`
   - **Who has access**: `Only myself`
4. Click **Deploy** and copy the generated **Web app URL** (`https://script.google.com/macros/s/.../exec`).
5. Open your **`LifeTrack 2026-27 Database`** spreadsheet -> `Settings` tab -> paste that Web app URL into the `value` cell for `web_app_url`.

## 5. Configure Optional Gemini API Key (Recommended, Optional)

LifeTrack works without an API key using built-in statistical analysis. To enable optional Gemini-generated weekly & challenge observations:

1. In the Apps Script editor, open **Project Settings** -> scroll to **Script Properties** -> click **Add script property**.
2. Set:
   - **Property**: `GEMINI_API_KEY`
   - **Value**: your Gemini API key
3. Click **Save script properties**.
4. Optionally change `gemini_model` in the `Settings` sheet (defaults to `gemini-2.5-flash`).

> Never paste your `GEMINI_API_KEY` into `Code.gs`, `Index.html`, `Client.html`, or any sheet cell.

## 6. Install Time-Driven Triggers (No Laptop Needed)

1. In the Apps Script editor toolbar, select `setupTriggers` and click **Run**.
2. Open **Triggers** (alarm clock icon on the left) and confirm exactly **3** triggers exist:
   - `triggerDailyReminder` — Daily around 9:00–10:00 AM IST
   - `triggerEndOfDay` — Daily around 11:00 PM–12:00 AM IST (processes 23:30 IST window)
   - `triggerWeeklyReport` — Weekly on Thursday night around 11:40 PM IST

## 7. Smoke Test in the Cloud

1. Open your deployed Web App URL on desktop and mobile while signed into your Google account.
2. Verify the checklist loads with today's IST date and an empty task list.
3. Try opening the same URL in an incognito window or secondary Google account to confirm access is blocked (`Only myself`).
4. Add 1 test task (or keep empty until you are ready), test submitting, and inspect `Daily_Log` and `Task_Progress` in your Google Sheet.
