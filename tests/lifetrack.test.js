'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createGasSandbox } = require('./gas_mock');

test('1. Database initialization creates all 6 sheets idempotently and preserves custom settings', () => {
  const env = createGasSandbox();
  env.api.initializeDatabase();

  const ss = env.getSpreadsheet();
  assert.ok(ss, 'Spreadsheet should be created');
  const expectedSheets = ['Tasks', 'Daily_Log', 'Task_Progress', 'Weekly_Reports', 'Settings', 'Activity_Log'];
  assert.deepEqual(ss.getSheets().map(s => s.getName()), expectedSheets);

  // Customize a setting and re-run initializeDatabase
  env.api.setSettingValue_(ss, 'gemini_model', 'gemini-2.5-pro');
  env.api.initializeDatabase();
  assert.equal(env.api.getSettingValue_(ss, 'gemini_model'), 'gemini-2.5-pro');
  assert.equal(ss.getSheets().length, 6);
});

test('2. Task frequency calculations (daily, weekdays, weekly, monthly, once) and start/end dates', () => {
  const env = createGasSandbox({ initialNow: '2026-12-18T09:00:00+05:30' });

  const daily = { active: true, frequency: 'daily', schedule_param: '', start_date: '2026-12-18', end_date: '2026-12-20' };
  assert.equal(env.api.isTaskScheduledForDate(daily, '2026-12-17'), false);
  assert.equal(env.api.isTaskScheduledForDate(daily, '2026-12-18'), true);
  assert.equal(env.api.isTaskScheduledForDate(daily, '2026-12-20'), true);
  assert.equal(env.api.isTaskScheduledForDate(daily, '2026-12-21'), false);

  // Mon(1), Wed(3), Fri(5)
  const weekdays = { active: true, frequency: 'weekdays', schedule_param: '[1,3,5]', start_date: '2026-12-18', end_date: '' };
  assert.equal(env.api.isTaskScheduledForDate(weekdays, '2026-12-18'), true);  // Fri
  assert.equal(env.api.isTaskScheduledForDate(weekdays, '2026-12-19'), false); // Sat
  assert.equal(env.api.isTaskScheduledForDate(weekdays, '2026-12-21'), true);  // Mon

  // Weekly on Thursday (4)
  const weekly = { active: true, frequency: 'weekly', schedule_param: '4', start_date: '2026-12-18', end_date: '' };
  assert.equal(env.api.isTaskScheduledForDate(weekly, '2026-12-18'), false);
  assert.equal(env.api.isTaskScheduledForDate(weekly, '2026-12-24'), true);

  // Monthly on 31st clamps cleanly to Feb 28 in non-leap 2027
  const monthly31 = { active: true, frequency: 'monthly', schedule_param: '31', start_date: '2026-12-18', end_date: '' };
  assert.equal(env.api.isTaskScheduledForDate(monthly31, '2026-12-31'), true);
  assert.equal(env.api.isTaskScheduledForDate(monthly31, '2027-02-28'), true);
  assert.equal(env.api.isTaskScheduledForDate(monthly31, '2027-02-27'), false);

  // One-time task
  const once = { active: true, frequency: 'once', schedule_param: '2026-12-25', start_date: '2026-12-18', end_date: '' };
  assert.equal(env.api.isTaskScheduledForDate(once, '2026-12-24'), false);
  assert.equal(env.api.isTaskScheduledForDate(once, '2026-12-25'), true);
  assert.equal(env.api.isTaskScheduledForDate(once, '2026-12-26'), false);
});

test('3. New task activation date defaults to IST creation date and never triggers prior missed records', () => {
  // Dec 21 at 01:00 IST is still Dec 20 in UTC — verifies IST date is used!
  const env = createGasSandbox({ initialNow: '2026-12-21T01:00:00+05:30' });
  const created = env.api.createTasks({ name: 'Morning Run', frequency: 'daily' });
  assert.equal(created.createdTasks[0].start_date, '2026-12-21');

  // Run EOD for Dec 20 (before task start_date) -> must NOT create a missed record for Morning Run
  const eod = env.api.processEndOfDay('2026-12-20');
  assert.equal(eod.results[0].total_due, 0);
  assert.equal(eod.results[0].missed_count, 0);
});

test('4. Adding task(s) after submission activates immediately, preserves submission, and allows resubmit', () => {
  const env = createGasSandbox({ initialNow: '2026-12-18T10:00:00+05:30' });
  const initial = env.api.createTasks([
    { name: 'Read 20 pages', frequency: 'daily' },
    { name: 'DSA Practice', frequency: 'daily' }
  ]);
  const t1 = initial.createdTasks[0].task_id;
  const t2 = initial.createdTasks[1].task_id;

  // Initial submission
  const sub1 = env.api.submitDailyChecklist({
    date: '2026-12-18',
    completions: { [t1]: true, [t2]: true },
    reflection: 'Great start'
  });
  assert.equal(sub1.dailyLog.completed_count, 2);
  assert.equal(sub1.dailyLog.completion_pct, 100);
  const firstSubmittedAt = sub1.dailyLog.submitted_at;

  // Advance 2 hours and add another task due today
  env.setNow('2026-12-18T12:30:00+05:30');
  const added = env.api.createTasks([
    { name: 'Evening Walk', frequency: 'daily' },
    { name: 'Sunday Plan', frequency: 'weekly', schedule_param: 0 } // Sunday, not today (Fri)
  ]);
  assert.equal(added.todayHadSubmission, true);
  assert.equal(added.addedToTodayCount, 1);

  const state = env.api.apiGetAppState('2026-12-18');
  assert.equal(state.checklist.items.length, 3);
  assert.equal(state.checklist.completed_count, 2);
  assert.equal(state.checklist.hasUnsubmittedAdditions, true);
  assert.equal(state.checklist.reflection, 'Great start');

  // Resubmit checking the newly added task too
  const t3 = added.createdTasks[0].task_id;
  const sub2 = env.api.submitDailyChecklist({
    date: '2026-12-18',
    completions: { [t1]: true, [t2]: true, [t3]: true },
    reflection: 'Great start + evening walk'
  });
  assert.equal(sub2.isResubmission, true);
  assert.equal(sub2.dailyLog.submitted_at, firstSubmittedAt);
  assert.equal(sub2.dailyLog.submission_count, 2);
  assert.equal(sub2.dailyLog.completed_count, 3);
  assert.equal(sub2.dailyLog.completion_pct, 100);
  assert.equal(env.getSentEmails().length, 0, 'Submitting must never send daily reminder email');
});

test('5. Repeated submissions remain idempotent with zero duplicate Daily_Log or Task_Progress rows', () => {
  const env = createGasSandbox({ initialNow: '2026-12-18T18:00:00+05:30' });
  const t = env.api.createTasks({ name: 'Hydrate 3L', frequency: 'daily' }).createdTasks[0];

  env.api.submitDailyChecklist({ date: '2026-12-18', completions: { [t.task_id]: false }, reflection: 'v1' });
  env.api.submitDailyChecklist({ date: '2026-12-18', completions: { [t.task_id]: true }, reflection: 'v2' });
  env.api.submitDailyChecklist({ date: '2026-12-18', completions: { [t.task_id]: true }, reflection: 'v3' });

  const ss = env.getSpreadsheet();
  const dailyRows = env.api.readSheetRecords_(ss, 'Daily_Log');
  const progressRows = env.api.readSheetRecords_(ss, 'Task_Progress');
  assert.equal(dailyRows.length, 1);
  assert.equal(progressRows.length, 1);
  assert.equal(dailyRows[0].data.submission_count, 3);
  assert.equal(dailyRows[0].data.reflection, 'v3');
});

test('6. Missed-day detection marks unsubmitted days/tasks without overwriting existing submissions', () => {
  const env = createGasSandbox({ initialNow: '2026-12-18T09:00:00+05:30' });
  const t1 = env.api.createTasks({ name: 'Task A', frequency: 'daily' }).createdTasks[0].task_id;
  const t2 = env.api.createTasks({ name: 'Task B', frequency: 'daily' }).createdTasks[0].task_id;

  // Dec 18: submitted with Task A done, Task B pending
  env.api.submitDailyChecklist({ date: '2026-12-18', completions: { [t1]: true, [t2]: false }, reflection: 'Half done' });
  // Dec 19: completely unsubmitted!
  env.setNow('2026-12-19T23:35:00+05:30');
  const eod = env.api.processEndOfDay();
  assert.deepEqual([...eod.processedDates], ['2026-12-18', '2026-12-19']);

  const day18 = env.api.apiGetAppState('2026-12-18').checklist;
  assert.equal(day18.status, 'submitted');
  assert.equal(day18.reflection, 'Half done');
  assert.equal(day18.items.find(i => i.task_id === t1).status, 'completed');
  assert.equal(day18.items.find(i => i.task_id === t2).status, 'missed');

  const day19 = env.api.apiGetAppState('2026-12-19').checklist;
  assert.equal(day19.status, 'missed');
  assert.equal(day19.items.every(i => i.status === 'missed'), true);

  // Re-running EOD is idempotent
  const eod2 = env.api.processEndOfDay('2026-12-19');
  assert.equal(eod2.results[0].newlyMarkedMissed, 0);
});

test('7. Historical corrections and task deactivation preserve historical records', () => {
  const env = createGasSandbox({ initialNow: '2026-12-18T09:00:00+05:30' });
  const task = env.api.createTasks({ name: 'Meditation', frequency: 'daily' }).createdTasks[0];

  // Dec 18 missed
  env.setNow('2026-12-19T10:00:00+05:30');
  env.api.processEndOfDay('2026-12-18');

  // Late correction on Dec 19 for Dec 18
  const corr = env.api.submitDailyChecklist({
    date: '2026-12-18',
    completions: { [task.task_id]: true },
    reflection: 'Forgot to check yesterday'
  });
  assert.equal(corr.isLateCorrection, true);
  assert.equal(corr.dailyLog.status, 'corrected');
  assert.equal(corr.dailyLog.completed_count, 1);

  // Deactivate task on Dec 20
  env.setNow('2026-12-20T10:00:00+05:30');
  env.api.setTaskActiveStatus(task.task_id, false);

  // Historical Dec 18 record must remain intact!
  const dec18 = env.api.apiGetAppState('2026-12-18').checklist;
  assert.equal(dec18.items.length, 1);
  assert.equal(dec18.items[0].completed, true);

  // Dec 20 (new day) no longer shows deactivated task
  const dec20 = env.api.apiGetAppState('2026-12-20').checklist;
  assert.equal(dec20.items.length, 0);
});

test('8. Daily reminder email is sent at most once per IST day', () => {
  const env = createGasSandbox({ initialNow: '2026-12-18T09:00:00+05:30' });
  const res1 = env.api.triggerDailyReminder();
  assert.equal(res1.sent, true);
  assert.equal(env.getSentEmails().length, 1);

  const res2 = env.api.triggerDailyReminder();
  assert.equal(res2.sent, false);
  assert.equal(res2.reason, 'already_sent_today');
  assert.equal(env.getSentEmails().length, 1);

  // Next day sends again
  env.setNow('2026-12-19T09:00:00+05:30');
  const res3 = env.api.triggerDailyReminder();
  assert.equal(res3.sent, true);
  assert.equal(env.getSentEmails().length, 2);
});

test('9. Weekly reporting (Fri-Thu), Dec 31 combined 14-day challenge report, and 2027 continuity', () => {
  const env = createGasSandbox({ initialNow: '2026-12-18T09:00:00+05:30' });

  // Week 1 starts with empty task list on Dec 18; user adds a daily task on Dec 20
  env.setNow('2026-12-20T09:00:00+05:30');
  const t = env.api.createTasks({ name: 'Workout', frequency: 'daily' }).createdTasks[0];
  env.api.submitDailyChecklist({ date: '2026-12-20', completions: { [t.task_id]: true }, reflection: 'Day 1' });

  env.setNow('2026-12-21T20:00:00+05:30');
  env.api.submitDailyChecklist({ date: '2026-12-21', completions: { [t.task_id]: true }, reflection: 'Day 2' });
  // Dec 22 missed, Dec 23 done, Dec 24 done
  env.setNow('2026-12-23T20:00:00+05:30');
  env.api.submitDailyChecklist({ date: '2026-12-23', completions: { [t.task_id]: true } });
  env.setNow('2026-12-24T20:00:00+05:30');
  env.api.submitDailyChecklist({ date: '2026-12-24', completions: { [t.task_id]: true } });

  // Trigger Week 1 Thursday night report (2026-12-18 .. 2026-12-24)
  env.setNow('2026-12-24T23:40:00+05:30');
  const w1 = env.api.triggerWeeklyReport();
  assert.equal(w1.generated, true);
  assert.equal(w1.report.report_type, 'weekly');
  assert.equal(w1.report.week_start, '2026-12-18');
  assert.equal(w1.report.week_end, '2026-12-24');
  // Task started Dec 20 -> 5 scheduled days (Dec 20..24), 4 completed, 1 missed (Dec 22)
  assert.equal(w1.report.total_scheduled, 5);
  assert.equal(w1.report.completed_count, 4);
  assert.equal(w1.report.missed_count, 1);
  assert.equal(w1.report.completion_pct, 80);
  assert.equal(w1.analysis.source, 'statistical_fallback');

  // Week 2: Dec 25..31 — complete 5 days, miss 2 days
  ['2026-12-25', '2026-12-26', '2026-12-28', '2026-12-30', '2026-12-31'].forEach(d => {
    env.setNow(d + 'T21:00:00+05:30');
    env.api.submitDailyChecklist({ date: d, completions: { [t.task_id]: true } });
  });

  // Trigger Dec 31 Thursday night report: MUST combine weekly + 14-day challenge into ONE email!
  env.setNow('2026-12-31T23:40:00+05:30');
  const emailsBefore = env.getSentEmails().length;
  const w2 = env.api.triggerWeeklyReport();
  assert.equal(w2.generated, true);
  assert.equal(w2.report.report_type, 'weekly_plus_challenge');
  assert.equal(w2.report.week_start, '2026-12-25');
  assert.equal(w2.report.week_end, '2026-12-31');
  assert.equal(w2.challengeStats.start_date, '2026-12-18');
  assert.equal(w2.challengeStats.end_date, '2026-12-31');
  assert.equal(w2.challengeStats.total_scheduled, 12);
  assert.equal(w2.challengeStats.completed_count, 9);
  assert.equal(w2.challengeStats.missed_count, 3);
  assert.equal(env.getSentEmails().length, emailsBefore + 1, 'Dec 31 must send exactly 1 combined email');

  // Calling Dec 31 trigger again is idempotent
  const w2Dup = env.api.triggerWeeklyReport();
  assert.equal(w2Dup.generated, false);
  assert.equal(w2Dup.reason, 'already_generated');

  // 2027 Continuity: Jan 1, 2027 & Jan 7, 2027
  env.setNow('2027-01-01T09:00:00+05:30');
  const jan1State = env.api.apiGetAppState('2027-01-01');
  assert.equal(jan1State.checklist.items.length, 1);
  assert.equal(jan1State.checklist.items[0].name, 'Workout');
  env.api.submitDailyChecklist({ date: '2027-01-01', completions: { [t.task_id]: true } });

  env.setNow('2027-01-07T23:40:00+05:30');
  const w3 = env.api.triggerWeeklyReport();
  assert.equal(w3.generated, true);
  assert.equal(w3.report.week_start, '2027-01-01');
  assert.equal(w3.report.week_end, '2027-01-07');
  // Historical 2026 reports remain preserved
  assert.equal(env.api.apiGetAppState('2027-01-07').reports.length, 3);
});

test('10. Gemini API uses Script Properties key, handles quota fallback, and never exposes key', () => {
  const env = createGasSandbox({
    initialNow: '2026-12-24T23:40:00+05:30',
    scriptProperties: { GEMINI_API_KEY: 'SECRET_TEST_KEY_DO_NOT_LEAK' }
  });
  const t = env.api.createTasks({ name: 'Code', frequency: 'daily' }).createdTasks[0];
  env.api.submitDailyChecklist({ date: '2026-12-24', completions: { [t.task_id]: true } });

  // Simulate 429 quota error -> must fall back gracefully
  env.setFetchHandler((url, opts) => {
    assert.equal(opts.headers['x-goog-api-key'], 'SECRET_TEST_KEY_DO_NOT_LEAK');
    assert.equal(url.includes('SECRET_TEST_KEY'), false, 'API key must not be in URL query string');
    return { getResponseCode: () => 429, getContentText: () => '{"error":"quota exceeded"}' };
  });

  const fallbackRes = env.api.triggerWeeklyReport();
  assert.equal(fallbackRes.generated, true);
  assert.equal(fallbackRes.analysis.source, 'statistical_fallback');

  // Verify no HTML/JS file contains the secret or GEMINI_API_KEY
  ['Index.html', 'Client.html', 'Styles.html'].forEach(file => {
    const content = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    assert.equal(content.includes('GEMINI_API_KEY'), false);
    assert.equal(content.includes('SECRET_TEST_KEY'), false);
  });

  // Simulate successful Gemini 200 on Week 2
  env.setNow('2026-12-31T23:40:00+05:30');
  env.setFetchHandler(() => ({
    getResponseCode: () => 200,
    getContentText: () => JSON.stringify({
      candidates: [{ content: { parts: [{ text: 'AI Summary: Grounded observations.' }] } }]
    })
  }));
  const aiRes = env.api.triggerWeeklyReport();
  assert.equal(aiRes.generated, true);
  assert.equal(aiRes.analysis.source, 'gemini');
  assert.equal(aiRes.analysis.summary, 'AI Summary: Grounded observations.');
});

test('11. Duplicate trigger prevention maintains exactly 3 IST triggers across repeated setup calls', () => {
  const env = createGasSandbox();
  env.api.setupTriggers();
  env.api.setupTriggers();
  env.api.setupTriggers();

  const trigs = env.getTriggers();
  assert.equal(trigs.length, 3);
  assert.deepEqual(
    trigs.map(t => t.handler).sort(),
    ['triggerDailyReminder', 'triggerEndOfDay', 'triggerWeeklyReport']
  );
  assert.equal(trigs.every(t => t.timezone === 'Asia/Kolkata'), true);
});

test('14. Updating a task preserves historical records and handles Sheets Date coercion', () => {
  const env = createGasSandbox({ initialNow: '2026-12-18T10:00:00+05:30' });
  const t = env.api.createTasks({ name: 'Study Algo', frequency: 'daily' }).createdTasks[0];
  env.api.submitDailyChecklist({ date: '2026-12-18', completions: { [t.task_id]: true } });

  // Simulate Sheets auto-converting date cell into a JS Date object
  const ss = env.getSpreadsheet();
  const dailySheet = ss.getSheetByName('Daily_Log');
  dailySheet.getRange(2, 1, 1, 1).setValues([[new Date('2026-12-18T00:00:00+05:30')]]);

  env.setNow('2026-12-19T10:00:00+05:30');
  env.api.updateTask(t.task_id, { name: 'Study Algorithms & DS', frequency: 'weekdays', schedule_param: [1, 3, 5] });

  const dec18 = env.api.apiGetAppState('2026-12-18').checklist;
  assert.equal(dec18.items.length, 1);
  assert.equal(dec18.items[0].completed, true);
  assert.equal(dec18.items[0].name, 'Study Algorithms & DS');
});

test('12. Security & server-side input validation reject unauthorized users and invalid payloads', () => {
  const env = createGasSandbox({
    initialNow: '2026-12-18T10:00:00+05:30',
    effectiveEmail: 'owner@example.com',
    activeEmail: 'owner@example.com'
  });
  env.api.initializeDatabase();

  // Unauthorized active user
  env.setActiveEmail('intruder@example.com');
  assert.throws(() => env.api.apiGetAppState('2026-12-18'), /Unauthorized/);

  // Restore owner
  env.setActiveEmail('owner@example.com');
  assert.throws(() => env.api.createTasks({ name: '   ', frequency: 'daily' }), /Task name is required/);
  assert.throws(() => env.api.createTasks({ name: 'Bad', frequency: 'hourly' }), /Unsupported frequency/);
  assert.throws(() => env.api.createTasks({ name: 'Bad', frequency: 'weekdays', schedule_param: [] }), /at least one weekday/);
  assert.throws(() => env.api.createTasks({ name: 'Bad', frequency: 'daily', start_date: '2026-12-20', end_date: '2026-12-18' }), /cannot be earlier/);
  assert.throws(() => env.api.submitDailyChecklist({ date: '2026-12-25', completions: {} }), /future date/);
});

test('13. Client.html script syntax is valid JavaScript', () => {
  const raw = fs.readFileSync(path.join(__dirname, '..', 'Client.html'), 'utf8');
  const js = raw.replace(/^\s*<script>\s*/, '').replace(/\s*<\/script>\s*$/, '');
  assert.doesNotThrow(() => new vm.Script(js, { filename: 'Client.html' }));
});
