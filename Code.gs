/**
 * LifeTrack — Personal Progress Tracker (2026–27)
 * Google Apps Script Backend & Automation Engine
 *
 * Security & Reliability Principles:
 * - Strict Asia/Kolkata (IST) calendar arithmetic and formatting.
 * - Owner-only web app access enforced via appsscript.json and server checks.
 * - Gemini API key stored only in Script Properties, never exposed to HTML/JS.
 * - ScriptLock around all mutations; idempotent database, email, and report ops.
 */

var LIFETRACK_CONFIG = {
  APP_NAME: 'LifeTrack 2026–27',
  TIMEZONE: 'Asia/Kolkata',
  SPREADSHEET_NAME: 'LifeTrack 2026-27 Database',
  CHALLENGE_START: '2026-12-18',
  CHALLENGE_END: '2026-12-31',
  DEFAULT_GEMINI_MODEL: 'gemini-2.5-flash',
  FREQUENCIES: ['daily', 'weekdays', 'weekly', 'monthly', 'once'],
  TRIGGER_HANDLERS: ['triggerDailyReminder', 'triggerEndOfDay', 'triggerWeeklyReport'],
  LIMITS: {
    MAX_TASK_NAME: 120,
    MAX_TASK_DESC: 500,
    MAX_REFLECTION: 4000,
    MAX_BATCH_TASKS: 20,
    LOCK_TIMEOUT_MS: 15000
  },
  SHEETS: {
    Tasks: [
      'task_id', 'name', 'description', 'frequency', 'schedule_param',
      'start_date', 'end_date', 'active', 'created_at', 'updated_at'
    ],
    Daily_Log: [
      'date', 'status', 'total_due', 'completed_count', 'missed_count',
      'completion_pct', 'reflection', 'submitted_at', 'last_updated_at',
      'submission_count', 'is_late_correction'
    ],
    Task_Progress: [
      'record_id', 'date', 'task_id', 'task_name', 'due',
      'completed', 'status', 'updated_at', 'notes'
    ],
    Weekly_Reports: [
      'report_id', 'report_type', 'week_start', 'week_end',
      'total_scheduled', 'completed_count', 'missed_count', 'completion_pct',
      'best_day', 'weakest_day', 'stats_json', 'analysis_source',
      'ai_summary', 'email_sent', 'created_at'
    ],
    Settings: ['key', 'value', 'updated_at', 'description'],
    Activity_Log: ['log_id', 'timestamp', 'event_type', 'actor', 'details']
  }
};

var DEFAULT_SETTINGS = [
  { key: 'owner_email', value: '', description: 'Owner Google email allowed to access web app and receive emails' },
  { key: 'timezone', value: 'Asia/Kolkata', description: 'Canonical timezone for dates and triggers' },
  { key: 'challenge_start', value: '2026-12-18', description: 'Initial 14-day challenge start date (YYYY-MM-DD)' },
  { key: 'challenge_end', value: '2026-12-31', description: 'Initial 14-day challenge end date (YYYY-MM-DD)' },
  { key: 'daily_reminder_hour', value: '9', description: 'Daily reminder hour in IST (0-23)' },
  { key: 'end_of_day_hour', value: '23', description: 'End-of-day missed check hour in IST (0-23)' },
  { key: 'weekly_report_hour', value: '23', description: 'Thursday weekly report hour in IST (0-23)' },
  { key: 'web_app_url', value: '', description: 'Deployed Web App URL included in reminder emails' },
  { key: 'gemini_model', value: 'gemini-2.5-flash', description: 'Gemini model ID used when GEMINI_API_KEY is set' },
  { key: 'last_daily_email_date', value: '', description: 'Last IST date when the 9 AM reminder email was sent' },
  { key: 'last_eod_processed_date', value: '', description: 'Last IST date processed by end-of-day sweep' },
  { key: 'last_weekly_report_week', value: '', description: 'Last weekStart..weekEnd reported via weekly email' },
  { key: 'last_challenge_report_sent', value: '', description: 'Challenge end date if final retrospective email was sent' }
];

// ============================================================================
// Web App Entrypoints & HTML Service
// ============================================================================

/**
 * Serves the private LifeTrack web checklist application.
 * @param {Object} e Apps Script event object
 * @return {HtmlOutput}
 */
function doGet(e) {
  initializeDatabase();
  assertAuthorizedUser_();

  var template = HtmlService.createTemplateFromFile('Index');
  var requestedDate = (e && e.parameter && e.parameter.date) ? String(e.parameter.date).trim() : '';
  template.initialDate = isValidYMD(requestedDate) ? requestedDate : getTodayYMD_();
  template.appName = LIFETRACK_CONFIG.APP_NAME;

  return template
    .evaluate()
    .setTitle(LIFETRACK_CONFIG.APP_NAME)
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DENY)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, maximum-scale=1');
}

/**
 * Includes HTML partials (Styles.html, Client.html) inside Index.html.
 * @param {string} filename
 * @return {string}
 */
function include(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}

// ============================================================================
// Client-Callable Web App APIs
// ============================================================================

/**
 * Loads checklist state, tasks, and recent reports for the UI.
 * @param {string=} targetDateOpt YYYY-MM-DD in IST
 * @return {Object}
 */
function apiGetAppState(targetDateOpt) {
  initializeDatabase();
  assertAuthorizedUser_();

  var ss = getSpreadsheet_();
  var todayYMD = getTodayYMD_();
  var targetYMD = (targetDateOpt && String(targetDateOpt).trim()) ? String(targetDateOpt).trim() : todayYMD;
  if (!isValidYMD(targetYMD)) {
    throw new Error('Invalid date format. Expected YYYY-MM-DD.');
  }
  if (targetYMD > todayYMD) {
    throw new Error('Cannot open checklist for a future date (' + targetYMD + ').');
  }

  var checklist = buildChecklistState_(ss, targetYMD, todayYMD);
  var allTasks = getAllTasks_(ss);
  var recentLogs = getRecentDailyLogs_(ss, 14);
  var reports = getWeeklyReports_(ss, 10);

  return {
    todayYMD: todayYMD,
    targetYMD: targetYMD,
    isPastDate: targetYMD < todayYMD,
    challengeStart: getSettingValue_(ss, 'challenge_start') || LIFETRACK_CONFIG.CHALLENGE_START,
    challengeEnd: getSettingValue_(ss, 'challenge_end') || LIFETRACK_CONFIG.CHALLENGE_END,
    checklist: checklist,
    tasks: allTasks,
    recentLogs: recentLogs,
    reports: reports
  };
}

/**
 * Submits or updates the checklist for today or a historical correction date.
 * Never sends reminder emails. Preserves original submission timestamp on resubmits.
 * @param {Object} payload { date, completions: {taskId: boolean}, reflection: string }
 * @return {Object}
 */
function apiSubmitChecklist(payload) {
  assertAuthorizedUser_();
  return submitDailyChecklist(payload);
}

/**
 * Creates one or more new tasks from the web app.
 * @param {Object|Array<Object>} taskOrList
 * @return {Object}
 */
function apiCreateTasks(taskOrList) {
  assertAuthorizedUser_();
  return createTasks(taskOrList);
}

/**
 * Updates an existing task's metadata/schedule without deleting historical records.
 * @param {string} taskId
 * @param {Object} patch
 * @return {Object}
 */
function apiUpdateTask(taskId, patch) {
  assertAuthorizedUser_();
  return updateTask(taskId, patch);
}

/**
 * Activates or deactivates a task without deleting historical records.
 * @param {string} taskId
 * @param {boolean} active
 * @return {Object}
 */
function apiSetTaskActive(taskId, active) {
  assertAuthorizedUser_();
  return setTaskActiveStatus(taskId, active);
}

// ============================================================================
// Core Business Logic (Testable Independently of Web UI)
// ============================================================================

/**
 * Submits or updates daily progress for a given non-future IST date.
 * @param {Object} payload
 * @return {Object}
 */
function submitDailyChecklist(payload) {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Submission payload is required.');
  }

  return withScriptLock_(function () {
    initializeDatabase();
    var ss = getSpreadsheet_();
    var todayYMD = getTodayYMD_();
    var targetYMD = payload.date ? String(payload.date).trim() : todayYMD;

    if (!isValidYMD(targetYMD)) {
      throw new Error('Invalid submission date. Expected YYYY-MM-DD.');
    }
    if (targetYMD > todayYMD) {
      throw new Error('Cannot submit checklist for a future date (' + targetYMD + ').');
    }

    var reflection = payload.reflection !== undefined && payload.reflection !== null
      ? String(payload.reflection).trim()
      : '';
    if (reflection.length > LIFETRACK_CONFIG.LIMITS.MAX_REFLECTION) {
      throw new Error('Reflection exceeds maximum length of ' + LIFETRACK_CONFIG.LIMITS.MAX_REFLECTION + ' characters.');
    }

    var completionsInput = payload.completions && typeof payload.completions === 'object'
      ? payload.completions
      : {};

    var nowTS = getTimestampIST_();
    var dueItems = getAuthoritativeDueItemsForDate_(ss, targetYMD);
    var existingProgressMap = getProgressMapForDate_(ss, targetYMD);
    var existingLogRow = findDailyLogRow_(ss, targetYMD);
    var isPastDate = targetYMD < todayYMD;

    // Validate that client didn't submit fabricated task IDs not due on targetYMD.
    var dueIdSet = {};
    for (var i = 0; i < dueItems.length; i++) {
      dueIdSet[dueItems[i].task_id] = true;
    }
    var submittedKeys = Object.keys(completionsInput);
    for (var k = 0; k < submittedKeys.length; k++) {
      if (!dueIdSet[submittedKeys[k]]) {
        throw new Error('Task "' + submittedKeys[k] + '" is not due on ' + targetYMD + '.');
      }
    }

    var completedCount = 0;
    var missedCount = 0;

    for (var j = 0; j < dueItems.length; j++) {
      var item = dueItems[j];
      var existingRec = existingProgressMap[item.task_id];
      var hasExplicitVal = Object.prototype.hasOwnProperty.call(completionsInput, item.task_id);
      var isCompleted = hasExplicitVal
        ? Boolean(completionsInput[item.task_id])
        : (existingRec ? Boolean(existingRec.data.completed) : false);

      var taskStatus;
      if (isCompleted) {
        taskStatus = 'completed';
        completedCount++;
      } else if (isPastDate || previousStatus === 'missed') {
        taskStatus = 'missed';
        missedCount++;
      } else {
        taskStatus = 'pending';
      }

      var note = existingRec && existingRec.data.notes ? String(existingRec.data.notes) : '';
      if (isPastDate && existingLogRow && existingLogRow.data.status === 'missed' && isCompleted) {
        note = appendNote_(note, 'late correction');
      }

      upsertTaskProgress_(ss, {
        record_id: buildProgressRecordId_(targetYMD, item.task_id),
        date: targetYMD,
        task_id: item.task_id,
        task_name: item.name,
        due: true,
        completed: isCompleted,
        status: taskStatus,
        updated_at: nowTS,
        notes: note
      }, existingRec ? existingRec.rowIndex : null);
    }

    var totalDue = dueItems.length;
    var completionPct = computePct_(completedCount, totalDue);

    var previousStatus = existingLogRow ? String(existingLogRow.data.status) : '';
    var previousSubmittedAt = existingLogRow ? String(existingLogRow.data.submitted_at || '') : '';
    var previousCount = existingLogRow ? (Number(existingLogRow.data.submission_count) || 0) : 0;

    var newStatus;
    var isLateCorrection = existingLogRow ? Boolean(existingLogRow.data.is_late_correction) : false;
    if (isPastDate || previousStatus === 'missed' || previousStatus === 'corrected') {
      newStatus = 'corrected';
      isLateCorrection = true;
    } else {
      newStatus = 'submitted';
    }

    var logRecord = {
      date: targetYMD,
      status: newStatus,
      total_due: totalDue,
      completed_count: completedCount,
      missed_count: missedCount,
      completion_pct: completionPct,
      reflection: reflection,
      submitted_at: previousSubmittedAt || nowTS,
      last_updated_at: nowTS,
      submission_count: previousCount + 1,
      is_late_correction: isLateCorrection
    };

    upsertDailyLog_(ss, logRecord, existingLogRow ? existingLogRow.rowIndex : null);

    var eventType = isLateCorrection
      ? 'LATE_CORRECTION'
      : (previousCount > 0 ? 'DAILY_RESUBMIT' : 'DAILY_SUBMIT');
    logActivity_(ss, eventType, getActorEmail_(), {
      date: targetYMD,
      total_due: totalDue,
      completed_count: completedCount,
      completion_pct: completionPct,
      submission_count: logRecord.submission_count
    });

    return {
      ok: true,
      date: targetYMD,
      isResubmission: previousCount > 0,
      isLateCorrection: isLateCorrection,
      dailyLog: logRecord,
      checklist: buildChecklistState_(ss, targetYMD, todayYMD)
    };
  });
}

/**
 * Creates one or multiple tasks, defaulting start_date to today in IST.
 * If today's checklist was already submitted, immediately adds newly due tasks
 * to today's checklist while preserving the prior submission.
 * @param {Object|Array<Object>} taskOrList
 * @return {Object}
 */
function createTasks(taskOrList) {
  var inputList = Array.isArray(taskOrList) ? taskOrList : [taskOrList];
  if (inputList.length === 0) {
    throw new Error('At least one task must be provided.');
  }
  if (inputList.length > LIFETRACK_CONFIG.LIMITS.MAX_BATCH_TASKS) {
    throw new Error('Cannot create more than ' + LIFETRACK_CONFIG.LIMITS.MAX_BATCH_TASKS + ' tasks at once.');
  }

  return withScriptLock_(function () {
    initializeDatabase();
    var ss = getSpreadsheet_();
    var todayYMD = getTodayYMD_();
    var nowTS = getTimestampIST_();

    // Validate all items first so batch creation is all-or-nothing.
    var preparedTasks = [];
    for (var i = 0; i < inputList.length; i++) {
      var normalized = validateAndNormalizeTaskInput_(inputList[i], todayYMD, null);
      normalized.task_id = generateId_('TSK');
      normalized.created_at = nowTS;
      normalized.updated_at = nowTS;
      preparedTasks.push(normalized);
    }

    var tasksHeaders = LIFETRACK_CONFIG.SHEETS.Tasks;
    for (var j = 0; j < preparedTasks.length; j++) {
      appendSheetRow_(ss, 'Tasks', tasksHeaders, preparedTasks[j]);
    }

    // Check if today already has a Daily_Log record (submitted, corrected, or missed).
    var todayLogRow = findDailyLogRow_(ss, todayYMD);
    var addedToTodayCount = 0;
    if (todayLogRow) {
      var progressMap = getProgressMapForDate_(ss, todayYMD);
      for (var k = 0; k < preparedTasks.length; k++) {
        var task = preparedTasks[k];
        if (isTaskScheduledForDate(task, todayYMD) && !progressMap[task.task_id]) {
          upsertTaskProgress_(ss, {
            record_id: buildProgressRecordId_(todayYMD, task.task_id),
            date: todayYMD,
            task_id: task.task_id,
            task_name: task.name,
            due: true,
            completed: false,
            status: 'pending',
            updated_at: nowTS,
            notes: 'added after initial submission'
          }, null);
          addedToTodayCount++;
        }
      }
      if (addedToTodayCount > 0) {
        recomputeDailyLogCountsPreservingSubmission_(ss, todayYMD, nowTS);
      }
    }

    logActivity_(ss, 'TASK_CREATED', getActorEmail_(), {
      count: preparedTasks.length,
      addedToTodayCount: addedToTodayCount,
      taskIds: preparedTasks.map(function (t) { return t.task_id; })
    });

    return {
      ok: true,
      createdTasks: preparedTasks,
      addedToTodayCount: addedToTodayCount,
      todayHadSubmission: Boolean(todayLogRow && (todayLogRow.data.status === 'submitted' || todayLogRow.data.status === 'corrected'))
    };
  });
}

/**
 * Updates an existing task without deleting historical progress records.
 * @param {string} taskId
 * @param {Object} patch
 * @return {Object}
 */
function updateTask(taskId, patch) {
  if (!taskId || !String(taskId).trim()) {
    throw new Error('taskId is required.');
  }
  if (!patch || typeof patch !== 'object') {
    throw new Error('Update patch object is required.');
  }

  return withScriptLock_(function () {
    initializeDatabase();
    var ss = getSpreadsheet_();
    var todayYMD = getTodayYMD_();
    var nowTS = getTimestampIST_();

    var rows = readSheetRecords_(ss, 'Tasks');
    var targetRow = null;
    for (var i = 0; i < rows.length; i++) {
      if (String(rows[i].data.task_id) === String(taskId).trim()) {
        targetRow = rows[i];
        break;
      }
    }
    if (!targetRow) {
      throw new Error('Task not found: ' + taskId);
    }

    var existingTask = hydrateTask_(targetRow.data);
    var mergedInput = {
      name: patch.name !== undefined ? patch.name : existingTask.name,
      description: patch.description !== undefined ? patch.description : existingTask.description,
      frequency: patch.frequency !== undefined ? patch.frequency : existingTask.frequency,
      schedule_param: patch.schedule_param !== undefined ? patch.schedule_param : parseScheduleParamForInput_(existingTask),
      start_date: patch.start_date !== undefined ? patch.start_date : existingTask.start_date,
      end_date: patch.end_date !== undefined ? patch.end_date : existingTask.end_date,
      active: patch.active !== undefined ? patch.active : existingTask.active
    };

    var updated = validateAndNormalizeTaskInput_(mergedInput, todayYMD, existingTask);
    updated.task_id = existingTask.task_id;
    updated.created_at = existingTask.created_at;
    updated.updated_at = nowTS;

    updateSheetRow_(ss, 'Tasks', LIFETRACK_CONFIG.SHEETS.Tasks, targetRow.rowIndex, updated);

    // If today already has a submission and the updated task is newly due today,
    // ensure a pending Task_Progress row exists without altering completed rows.
    var todayLogRow = findDailyLogRow_(ss, todayYMD);
    if (todayLogRow) {
      var progressMap = getProgressMapForDate_(ss, todayYMD);
      if (isTaskScheduledForDate(updated, todayYMD) && !progressMap[updated.task_id]) {
        upsertTaskProgress_(ss, {
          record_id: buildProgressRecordId_(todayYMD, updated.task_id),
          date: todayYMD,
          task_id: updated.task_id,
          task_name: updated.name,
          due: true,
          completed: false,
          status: 'pending',
          updated_at: nowTS,
          notes: 'activated by task update'
        }, null);
        recomputeDailyLogCountsPreservingSubmission_(ss, todayYMD, nowTS);
      }
    }

    logActivity_(ss, 'TASK_UPDATED', getActorEmail_(), {
      task_id: updated.task_id,
      name: updated.name,
      frequency: updated.frequency,
      active: updated.active
    });

    return { ok: true, task: updated };
  });
}

/**
 * Activates or deactivates a task while keeping all historical records intact.
 * @param {string} taskId
 * @param {boolean} active
 * @return {Object}
 */
function setTaskActiveStatus(taskId, active) {
  if (!taskId || !String(taskId).trim()) {
    throw new Error('taskId is required.');
  }
  return withScriptLock_(function () {
    initializeDatabase();
    var ss = getSpreadsheet_();
    var nowTS = getTimestampIST_();

    var rows = readSheetRecords_(ss, 'Tasks');
    var targetRow = null;
    for (var i = 0; i < rows.length; i++) {
      if (String(rows[i].data.task_id) === String(taskId).trim()) {
        targetRow = rows[i];
        break;
      }
    }
    if (!targetRow) {
      throw new Error('Task not found: ' + taskId);
    }

    var task = hydrateTask_(targetRow.data);
    task.active = Boolean(active);
    task.updated_at = nowTS;

    updateSheetRow_(ss, 'Tasks', LIFETRACK_CONFIG.SHEETS.Tasks, targetRow.rowIndex, task);
    logActivity_(ss, task.active ? 'TASK_REACTIVATED' : 'TASK_DEACTIVATED', getActorEmail_(), {
      task_id: task.task_id,
      name: task.name
    });

    return { ok: true, task: task };
  });
}

/**
 * Determines whether a task is scheduled for a given YYYY-MM-DD date.
 * Strictly enforces active === true, date >= start_date, and date <= end_date.
 * @param {Object} task
 * @param {string} targetYMD
 * @return {boolean}
 */
function isTaskScheduledForDate(task, targetYMD) {
  if (!task || !task.active) {
    return false;
  }
  if (!isValidYMD(targetYMD) || !isValidYMD(task.start_date)) {
    return false;
  }
  if (targetYMD < task.start_date) {
    return false;
  }
  if (task.end_date && isValidYMD(task.end_date) && targetYMD > task.end_date) {
    return false;
  }

  var freq = String(task.frequency || '').toLowerCase();
  switch (freq) {
    case 'daily':
      return true;

    case 'weekdays': {
      var days = parseWeekdaysParam_(task.schedule_param);
      var dow = getDayOfWeekYMD(targetYMD);
      return days.indexOf(dow) !== -1;
    }

    case 'weekly': {
      var targetDow = Number(task.schedule_param);
      if (isNaN(targetDow)) {
        targetDow = getDayOfWeekYMD(task.start_date);
      }
      return getDayOfWeekYMD(targetYMD) === targetDow;
    }

    case 'monthly': {
      var targetDom = Number(task.schedule_param);
      if (isNaN(targetDom)) {
        targetDom = parseYMD_(task.start_date).day;
      }
      var effectiveDom = Math.min(targetDom, getDaysInMonthYMD(targetYMD));
      return parseYMD_(targetYMD).day === effectiveDom;
    }

    case 'once': {
      var onceDate = String(task.schedule_param || task.start_date);
      return targetYMD === onceDate;
    }

    default:
      return false;
  }
}

// ============================================================================
// Missed-Day Management (End-of-Day Sweep)
// ============================================================================

/**
 * Marks unsubmitted days and incomplete due tasks as missed.
 * Preserves all existing submissions, reflections, and completed tasks.
 * Never creates missed records before a task's start_date or before challenge_start.
 * @param {string=} targetDateOpt Optional single YYYY-MM-DD date to evaluate
 * @return {Object}
 */
function processEndOfDay(targetDateOpt) {
  return withScriptLock_(function () {
    initializeDatabase();
    var ss = getSpreadsheet_();
    var todayYMD = getTodayYMD_();
    var challengeStart = getSettingValue_(ss, 'challenge_start') || LIFETRACK_CONFIG.CHALLENGE_START;

    var datesToProcess = [];
    var updateCursor = false;
    var cursorDate = '';

    if (targetDateOpt) {
      var explicitYMD = String(targetDateOpt).trim();
      if (!isValidYMD(explicitYMD)) {
        throw new Error('Invalid date for processEndOfDay: ' + explicitYMD);
      }
      if (explicitYMD > todayYMD) {
        throw new Error('Cannot process end-of-day for a future date: ' + explicitYMD);
      }
      datesToProcess.push(explicitYMD);
    } else {
      var hourIST = getHourIST_();
      var eodThresholdHour = Number(getSettingValue_(ss, 'end_of_day_hour'));
      if (isNaN(eodThresholdHour)) {
        eodThresholdHour = 23;
      }
      var endYMD = hourIST >= eodThresholdHour ? todayYMD : addDaysYMD(todayYMD, -1);
      var lastProcessed = getSettingValue_(ss, 'last_eod_processed_date');
      var startYMD = lastProcessed ? addDaysYMD(lastProcessed, 1) : challengeStart;
      if (startYMD < challengeStart) {
        startYMD = challengeStart;
      }
      if (startYMD <= endYMD) {
        var cur = startYMD;
        while (cur <= endYMD) {
          datesToProcess.push(cur);
          cur = addDaysYMD(cur, 1);
        }
        updateCursor = true;
        cursorDate = endYMD;
      }
    }

    var results = [];
    for (var i = 0; i < datesToProcess.length; i++) {
      results.push(processSingleEndOfDay_(ss, datesToProcess[i]));
    }

    if (updateCursor && cursorDate) {
      setSettingValue_(ss, 'last_eod_processed_date', cursorDate);
    }

    logActivity_(ss, 'EOD_MISSED_CHECK', 'SYSTEM', {
      processedDates: datesToProcess,
      results: results
    });

    return {
      ok: true,
      processedDates: datesToProcess,
      results: results
    };
  });
}

function processSingleEndOfDay_(ss, dateYMD) {
  var nowTS = getTimestampIST_();
  var dueItems = getAuthoritativeDueItemsForDate_(ss, dateYMD);
  var progressMap = getProgressMapForDate_(ss, dateYMD);
  var existingLog = findDailyLogRow_(ss, dateYMD);

  var existingStatus = existingLog ? String(existingLog.data.status) : '';
  var hasSubmission = existingStatus === 'submitted' || existingStatus === 'corrected';

  var completedCount = 0;
  var missedCount = 0;
  var newlyMarkedMissed = 0;

  for (var i = 0; i < dueItems.length; i++) {
    var item = dueItems[i];
    var existingRec = progressMap[item.task_id];

    if (existingRec && existingRec.data.completed) {
      // Never overwrite completed task records.
      completedCount++;
      continue;
    }

    if (!existingRec || existingRec.data.status !== 'missed') {
      upsertTaskProgress_(ss, {
        record_id: buildProgressRecordId_(dateYMD, item.task_id),
        date: dateYMD,
        task_id: item.task_id,
        task_name: item.name,
        due: true,
        completed: false,
        status: 'missed',
        updated_at: nowTS,
        notes: existingRec && existingRec.data.notes
          ? appendNote_(existingRec.data.notes, 'marked missed at EOD')
          : 'auto-marked missed at end of day'
      }, existingRec ? existingRec.rowIndex : null);
      newlyMarkedMissed++;
    }
    missedCount++;
  }

  var totalDue = dueItems.length;
  var completionPct = computePct_(completedCount, totalDue);

  var logRecord = {
    date: dateYMD,
    status: hasSubmission ? existingStatus : 'missed',
    total_due: totalDue,
    completed_count: completedCount,
    missed_count: missedCount,
    completion_pct: completionPct,
    reflection: existingLog ? String(existingLog.data.reflection || '') : '',
    submitted_at: existingLog ? String(existingLog.data.submitted_at || '') : '',
    last_updated_at: nowTS,
    submission_count: existingLog ? (Number(existingLog.data.submission_count) || 0) : 0,
    is_late_correction: existingLog ? Boolean(existingLog.data.is_late_correction) : false
  };

  upsertDailyLog_(ss, logRecord, existingLog ? existingLog.rowIndex : null);

  return {
    date: dateYMD,
    status: logRecord.status,
    total_due: totalDue,
    completed_count: completedCount,
    missed_count: missedCount,
    newlyMarkedMissed: newlyMarkedMissed
  };
}

// ============================================================================
// Daily Reminder Email (9:00 AM IST)
// ============================================================================

/**
 * Sends the daily 9:00 AM IST checklist email idempotently (at most once per IST day).
 * @param {Object=} optionsOpt { dryRun?: boolean }
 * @return {Object}
 */
function sendDailyReminder(optionsOpt) {
  var opts = optionsOpt || {};
  return withScriptLock_(function () {
    initializeDatabase();
    var ss = getSpreadsheet_();
    var todayYMD = getTodayYMD_();

    var lastSentDate = getSettingValue_(ss, 'last_daily_email_date');
    if (lastSentDate === todayYMD) {
      return { sent: false, reason: 'already_sent_today', date: todayYMD };
    }

    var checklist = buildChecklistState_(ss, todayYMD, todayYMD);
    var webAppUrl = resolveWebAppUrl_(ss);
    var recipient = resolveOwnerEmail_(ss);

    if (!recipient && !opts.dryRun) {
      throw new Error('Owner email is not configured in Settings and Session email is unavailable.');
    }

    var dayName = getDayName_(getDayOfWeekYMD(todayYMD));
    var subject = '[LifeTrack] Daily Checklist for ' + dayName + ', ' + todayYMD;
    var emailContent = buildDailyReminderEmailContent_(todayYMD, dayName, checklist, webAppUrl);

    if (!opts.dryRun) {
      MailApp.sendEmail({
        to: recipient,
        subject: subject,
        body: emailContent.text,
        htmlBody: emailContent.html
      });
    }

    setSettingValue_(ss, 'last_daily_email_date', todayYMD);
    logActivity_(ss, 'DAILY_EMAIL_SENT', 'SYSTEM', {
      date: todayYMD,
      dueCount: checklist.items.length,
      dryRun: Boolean(opts.dryRun)
    });

    return {
      sent: true,
      date: todayYMD,
      recipient: recipient,
      dueCount: checklist.items.length,
      dryRun: Boolean(opts.dryRun),
      subject: subject,
      body: emailContent.text
    };
  });
}

// ============================================================================
// Weekly Reporting & Dec 31 14-Day Challenge Retrospective
// ============================================================================

/**
 * Computes the Friday–Thursday week bounds containing the given YYYY-MM-DD date.
 * @param {string} ymd
 * @return {{weekStart: string, weekEnd: string}}
 */
function getWeekBoundsForDate(ymd) {
  if (!isValidYMD(ymd)) {
    throw new Error('Invalid date for week bounds: ' + ymd);
  }
  var dow = getDayOfWeekYMD(ymd); // 0=Sun .. 4=Thu, 5=Fri, 6=Sat
  var daysSinceFriday = (dow - 5 + 7) % 7;
  var weekStart = addDaysYMD(ymd, -daysSinceFriday);
  var weekEnd = addDaysYMD(weekStart, 6);
  return { weekStart: weekStart, weekEnd: weekEnd };
}

/**
 * Computes measured statistics for a closed or active date range [startYMD, endYMD].
 * @param {string} startYMD
 * @param {string} endYMD
 * @return {Object}
 */
function computePeriodStats(startYMD, endYMD) {
  var ss = getSpreadsheet_();
  return computePeriodStatsFromSpreadsheet_(ss, startYMD, endYMD);
}

function computePeriodStatsFromSpreadsheet_(ss, startYMD, endYMD) {
  if (!isValidYMD(startYMD) || !isValidYMD(endYMD) || startYMD > endYMD) {
    throw new Error('Invalid date range: ' + startYMD + ' .. ' + endYMD);
  }

  var allTasks = getAllTasks_(ss);
  var dailyLogsByDate = getDailyLogMap_(ss);
  var progressByDate = getAllProgressGroupedByDate_(ss);
  var todayYMD = getTodayYMD_();

  var dayWise = [];
  var taskStatsMap = {};
  var totalScheduled = 0;
  var totalCompleted = 0;
  var totalMissed = 0;
  var totalPending = 0;
  var submittedDays = 0;
  var missedDays = 0;
  var correctedDays = 0;
  var reflections = [];

  var cur = startYMD;
  while (cur <= endYMD) {
    var log = dailyLogsByDate[cur] || null;
    if (log) {
      if (log.status === 'submitted') submittedDays++;
      else if (log.status === 'corrected') correctedDays++;
      else if (log.status === 'missed') missedDays++;

      if (log.reflection) {
        reflections.push({ date: cur, text: log.reflection });
      }
    }

    var itemsForDay = resolveItemsForStats_(allTasks, progressByDate[cur] || {}, cur);
    var dayScheduled = itemsForDay.length;
    var dayCompleted = 0;
    var dayMissed = 0;
    var dayPending = 0;

    for (var i = 0; i < itemsForDay.length; i++) {
      var item = itemsForDay[i];
      if (!taskStatsMap[item.task_id]) {
        taskStatsMap[item.task_id] = {
          task_id: item.task_id,
          task_name: item.name,
          frequency: item.frequency,
          scheduled_days: 0,
          completed_days: 0,
          missed_days: 0,
          pending_days: 0,
          consistency_pct: 0
        };
      }
      var ts = taskStatsMap[item.task_id];
      ts.scheduled_days++;

      if (item.completed) {
        dayCompleted++;
        ts.completed_days++;
      } else if (item.status === 'missed' || cur < todayYMD || (log && log.status === 'missed')) {
        dayMissed++;
        ts.missed_days++;
      } else {
        dayPending++;
        ts.pending_days++;
      }
    }

    totalScheduled += dayScheduled;
    totalCompleted += dayCompleted;
    totalMissed += dayMissed;
    totalPending += dayPending;

    dayWise.push({
      date: cur,
      day_name: getDayName_(getDayOfWeekYMD(cur)),
      scheduled: dayScheduled,
      completed: dayCompleted,
      missed: dayMissed,
      pending: dayPending,
      completion_pct: computePct_(dayCompleted, dayScheduled),
      log_status: log ? log.status : (cur < todayYMD ? 'unrecorded' : 'pending')
    });

    cur = addDaysYMD(cur, 1);
  }

  var taskWise = Object.keys(taskStatsMap).map(function (id) {
    var t = taskStatsMap[id];
    t.consistency_pct = computePct_(t.completed_days, t.scheduled_days);
    return t;
  }).sort(function (a, b) {
    if (b.consistency_pct !== a.consistency_pct) return b.consistency_pct - a.consistency_pct;
    return a.task_name.localeCompare(b.task_name);
  });

  var daysWithTasks = dayWise.filter(function (d) { return d.scheduled > 0; });
  var bestDay = null;
  var weakestDay = null;
  for (var dIdx = 0; dIdx < daysWithTasks.length; dIdx++) {
    var d = daysWithTasks[dIdx];
    if (!bestDay || d.completion_pct > bestDay.completion_pct ||
        (d.completion_pct === bestDay.completion_pct && d.completed > bestDay.completed)) {
      bestDay = d;
    }
    if (!weakestDay || d.completion_pct < weakestDay.completion_pct ||
        (d.completion_pct === weakestDay.completion_pct && d.missed > weakestDay.missed)) {
      weakestDay = d;
    }
  }

  return {
    start_date: startYMD,
    end_date: endYMD,
    total_days: dayWise.length,
    total_scheduled: totalScheduled,
    completed_count: totalCompleted,
    missed_count: totalMissed,
    pending_count: totalPending,
    completion_pct: computePct_(totalCompleted, totalScheduled),
    submitted_days: submittedDays,
    corrected_days: correctedDays,
    missed_days: missedDays,
    day_wise: dayWise,
    task_wise: taskWise,
    best_day: bestDay,
    weakest_day: weakestDay,
    reflections: reflections
  };
}

/**
 * Generates and emails the Thursday weekly progress report (Fri–Thu).
 * On December 31, 2026, combines the regular weekly report with the complete
 * 14-day challenge retrospective in a single email and database record.
 * @param {string=} targetDateOpt Optional YYYY-MM-DD inside target week
 * @param {Object=} optionsOpt { dryRun?: boolean, forceOnNonThursday?: boolean }
 * @return {Object}
 */
function generateWeeklyReport(targetDateOpt, optionsOpt) {
  var opts = optionsOpt || {};
  return withScriptLock_(function () {
    initializeDatabase();
    var ss = getSpreadsheet_();
    var todayYMD = getTodayYMD_();
    var refYMD = targetDateOpt ? String(targetDateOpt).trim() : todayYMD;
    if (!isValidYMD(refYMD)) {
      throw new Error('Invalid date for weekly report: ' + refYMD);
    }

    if (!opts.forceOnNonThursday && getDayOfWeekYMD(refYMD) !== 4) {
      return { generated: false, reason: 'not_thursday', date: refYMD };
    }

    var bounds = getWeekBoundsForDate(refYMD);
    var weekKey = bounds.weekStart + '..' + bounds.weekEnd;
    var challengeStart = getSettingValue_(ss, 'challenge_start') || LIFETRACK_CONFIG.CHALLENGE_START;
    var challengeEnd = getSettingValue_(ss, 'challenge_end') || LIFETRACK_CONFIG.CHALLENGE_END;
    var isChallengeFinal = bounds.weekEnd === challengeEnd;

    var reportId = (isChallengeFinal ? 'WR_CHALLENGE_' : 'WR_') + bounds.weekStart + '_' + bounds.weekEnd;
    if (getSettingValue_(ss, 'last_weekly_report_week') === weekKey || findWeeklyReportRow_(ss, reportId)) {
      return { generated: false, reason: 'already_generated', reportId: reportId, weekKey: weekKey };
    }

    // Finalize any unsubmitted days within the week up to today/weekEnd before computing stats.
    var finalizeLimit = bounds.weekEnd <= todayYMD ? bounds.weekEnd : todayYMD;
    var sweepDay = bounds.weekStart;
    while (sweepDay <= finalizeLimit) {
      if (sweepDay >= challengeStart) {
        processSingleEndOfDay_(ss, sweepDay);
      }
      sweepDay = addDaysYMD(sweepDay, 1);
    }

    var weeklyStats = computePeriodStatsFromSpreadsheet_(ss, bounds.weekStart, bounds.weekEnd);
    var priorWeekEnd = addDaysYMD(bounds.weekStart, -1);
    var priorWeekStart = addDaysYMD(bounds.weekStart, -7);
    var priorStats = priorWeekEnd >= challengeStart
      ? computePeriodStatsFromSpreadsheet_(ss, priorWeekStart, priorWeekEnd)
      : null;

    var challengeStats = isChallengeFinal
      ? computePeriodStatsFromSpreadsheet_(ss, challengeStart, challengeEnd)
      : null;

    var analysis = generateAnalysisWithFallback_(ss, weeklyStats, priorStats, challengeStats);
    var nowTS = getTimestampIST_();

    var statsPayload = {
      weekly: weeklyStats,
      prior_week_pct: priorStats ? priorStats.completion_pct : null,
      challenge_14_day: challengeStats
    };

    var reportRecord = {
      report_id: reportId,
      report_type: isChallengeFinal ? 'weekly_plus_challenge' : 'weekly',
      week_start: bounds.weekStart,
      week_end: bounds.weekEnd,
      total_scheduled: weeklyStats.total_scheduled,
      completed_count: weeklyStats.completed_count,
      missed_count: weeklyStats.missed_count,
      completion_pct: weeklyStats.completion_pct,
      best_day: weeklyStats.best_day ? (weeklyStats.best_day.date + ' (' + weeklyStats.best_day.day_name + ', ' + weeklyStats.best_day.completion_pct + '%)') : 'N/A',
      weakest_day: weeklyStats.weakest_day ? (weeklyStats.weakest_day.date + ' (' + weeklyStats.weakest_day.day_name + ', ' + weeklyStats.weakest_day.completion_pct + '%)') : 'N/A',
      stats_json: JSON.stringify(statsPayload),
      analysis_source: analysis.source,
      ai_summary: analysis.summary,
      email_sent: false,
      created_at: nowTS
    };

    appendSheetRow_(ss, 'Weekly_Reports', LIFETRACK_CONFIG.SHEETS.Weekly_Reports, reportRecord);

    var recipient = resolveOwnerEmail_(ss);
    if (!recipient && !opts.dryRun) {
      throw new Error('Owner email is not configured in Settings and Session email is unavailable.');
    }

    var webAppUrl = resolveWebAppUrl_(ss);
    var emailContent = buildWeeklyReportEmailContent_(reportRecord, weeklyStats, priorStats, challengeStats, analysis, webAppUrl);

    if (!opts.dryRun) {
      MailApp.sendEmail({
        to: recipient,
        subject: emailContent.subject,
        body: emailContent.text,
        htmlBody: emailContent.html
      });
    }

    reportRecord.email_sent = true;
    var savedRow = findWeeklyReportRow_(ss, reportId);
    if (savedRow) {
      updateSheetRow_(ss, 'Weekly_Reports', LIFETRACK_CONFIG.SHEETS.Weekly_Reports, savedRow.rowIndex, reportRecord);
    }

    setSettingValue_(ss, 'last_weekly_report_week', weekKey);
    if (isChallengeFinal) {
      setSettingValue_(ss, 'last_challenge_report_sent', challengeEnd);
    }

    logActivity_(ss, isChallengeFinal ? 'CHALLENGE_REPORT_GENERATED' : 'WEEKLY_REPORT_GENERATED', 'SYSTEM', {
      report_id: reportId,
      week: weekKey,
      analysis_source: analysis.source,
      completion_pct: weeklyStats.completion_pct,
      dryRun: Boolean(opts.dryRun)
    });

    return {
      generated: true,
      report: reportRecord,
      weeklyStats: weeklyStats,
      challengeStats: challengeStats,
      analysis: analysis,
      emailSubject: emailContent.subject,
      emailBody: emailContent.text,
      dryRun: Boolean(opts.dryRun)
    };
  });
}

// ============================================================================
// Optional Gemini AI Integration & Deterministic Statistical Fallback
// ============================================================================

function generateAnalysisWithFallback_(ss, weeklyStats, priorStats, challengeStats) {
  var apiKey = '';
  try {
    apiKey = String(PropertiesService.getScriptProperties().getProperty('GEMINI_API_KEY') || '').trim();
  } catch (e) {
    apiKey = '';
  }

  if (!apiKey) {
    return {
      source: 'statistical_fallback',
      summary: buildStatisticalFallbackAnalysis(weeklyStats, priorStats, challengeStats)
    };
  }

  var model = getSettingValue_(ss, 'gemini_model') || LIFETRACK_CONFIG.DEFAULT_GEMINI_MODEL;
  try {
    var prompt = buildGeminiPrompt_(weeklyStats, priorStats, challengeStats);
    var url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent';
    var response = UrlFetchApp.fetch(url, {
      method: 'post',
      contentType: 'application/json',
      headers: { 'x-goog-api-key': apiKey },
      payload: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.35,
          maxOutputTokens: 900
        }
      }),
      muteHttpExceptions: true
    });

    var code = response.getResponseCode();
    if (code < 200 || code >= 300) {
      throw new Error('Gemini HTTP ' + code);
    }

    var parsed = JSON.parse(response.getContentText());
    var candidateText = parsed && parsed.candidates && parsed.candidates[0] &&
      parsed.candidates[0].content && parsed.candidates[0].content.parts &&
      parsed.candidates[0].content.parts[0] && parsed.candidates[0].content.parts[0].text;

    if (!candidateText || !String(candidateText).trim()) {
      throw new Error('Empty Gemini candidate text');
    }

    return {
      source: 'gemini',
      summary: String(candidateText).trim()
    };
  } catch (err) {
    logActivity_(ss, 'GEMINI_FALLBACK', 'SYSTEM', {
      reason: err && err.message ? err.message : String(err),
      model: model
    });
    return {
      source: 'statistical_fallback',
      summary: buildStatisticalFallbackAnalysis(weeklyStats, priorStats, challengeStats)
    };
  }
}

function buildGeminiPrompt_(weeklyStats, priorStats, challengeStats) {
  var groundedData = {
    weekly_period: {
      start: weeklyStats.start_date,
      end: weeklyStats.end_date,
      total_scheduled: weeklyStats.total_scheduled,
      completed_count: weeklyStats.completed_count,
      missed_count: weeklyStats.missed_count,
      completion_pct: weeklyStats.completion_pct,
      best_day: weeklyStats.best_day,
      weakest_day: weeklyStats.weakest_day,
      day_wise: weeklyStats.day_wise,
      task_wise: weeklyStats.task_wise,
      reflections: weeklyStats.reflections
    },
    prior_week_completion_pct: priorStats ? priorStats.completion_pct : null,
    challenge_14_day: challengeStats ? {
      start: challengeStats.start_date,
      end: challengeStats.end_date,
      total_scheduled: challengeStats.total_scheduled,
      completed_count: challengeStats.completed_count,
      missed_count: challengeStats.missed_count,
      completion_pct: challengeStats.completion_pct,
      best_day: challengeStats.best_day,
      weakest_day: challengeStats.weakest_day,
      task_wise: challengeStats.task_wise,
      submitted_days: challengeStats.submitted_days,
      corrected_days: challengeStats.corrected_days,
      missed_days: challengeStats.missed_days
    } : null
  };

  return [
    'You are an honest, concise personal productivity analyst reviewing verified LifeTrack data.',
    'STRICT RULE: Rely ONLY on the JSON metrics provided below. NEVER invent tasks, dates, streaks, or achievements that are not in the data.',
    'If total_scheduled is 0, explicitly state that no tasks were scheduled yet.',
    'Write plain text with clear headings:',
    '1) Improvements & Strengths',
    '2) Concerns & Weaknesses',
    '3) Practical Recommendations (2-3 concrete actions)',
    challengeStats
      ? '4) 14-Day Challenge Assessment & Personal Motivating Message (grounded strictly in the 14-day numbers)'
      : '',
    '',
    'MEASURED DATA (JSON):',
    JSON.stringify(groundedData)
  ].filter(Boolean).join('\n');
}

/**
 * Deterministic statistical analysis used when Gemini API key is absent or fails.
 * @param {Object} weeklyStats
 * @param {Object|null} priorStats
 * @param {Object|null} challengeStats
 * @return {string}
 */
function buildStatisticalFallbackAnalysis(weeklyStats, priorStats, challengeStats) {
  var lines = [];

  lines.push('Improvements & Strengths:');
  if (weeklyStats.total_scheduled === 0) {
    lines.push('- No tasks were scheduled during ' + weeklyStats.start_date + ' to ' + weeklyStats.end_date + '. Add core daily tasks to establish a baseline.');
  } else {
    lines.push('- Completed ' + weeklyStats.completed_count + ' of ' + weeklyStats.total_scheduled + ' scheduled task occurrences (' + weeklyStats.completion_pct + '%).');
    if (priorStats && priorStats.total_scheduled > 0) {
      var delta = Math.round((weeklyStats.completion_pct - priorStats.completion_pct) * 10) / 10;
      if (delta > 0) {
        lines.push('- Completion improved by +' + delta + ' percentage points compared to the prior week (' + priorStats.completion_pct + '%).');
      } else if (delta < 0) {
        lines.push('- Completion changed by ' + delta + ' percentage points compared to the prior week (' + priorStats.completion_pct + '%).');
      } else {
        lines.push('- Completion held steady at ' + weeklyStats.completion_pct + '% compared to the prior week.');
      }
    }
    if (weeklyStats.best_day) {
      lines.push('- Strongest day: ' + weeklyStats.best_day.day_name + ' (' + weeklyStats.best_day.date + ') at ' + weeklyStats.best_day.completion_pct + '%.');
    }
    var strongTasks = weeklyStats.task_wise.filter(function (t) { return t.consistency_pct >= 75; });
    if (strongTasks.length > 0) {
      lines.push('- High-consistency tasks (>=75%): ' + strongTasks.map(function (t) {
        return t.task_name + ' (' + t.consistency_pct + '%)';
      }).join(', ') + '.');
    }
  }

  lines.push('');
  lines.push('Concerns & Weaknesses:');
  if (weeklyStats.total_scheduled === 0) {
    lines.push('- Zero scheduled tasks recorded this week.');
  } else {
    if (weeklyStats.missed_count > 0) {
      lines.push('- Missed ' + weeklyStats.missed_count + ' scheduled task occurrence(s) this week.');
    } else {
      lines.push('- Zero missed tasks recorded this week.');
    }
    if (weeklyStats.weakest_day && weeklyStats.weakest_day.completion_pct < 100) {
      lines.push('- Weakest day: ' + weeklyStats.weakest_day.day_name + ' (' + weeklyStats.weakest_day.date + ') at ' + weeklyStats.weakest_day.completion_pct + '%.');
    }
    var weakTasks = weeklyStats.task_wise.filter(function (t) { return t.consistency_pct < 60; });
    if (weakTasks.length > 0) {
      lines.push('- Low-consistency tasks (<60%): ' + weakTasks.map(function (t) {
        return t.task_name + ' (' + t.consistency_pct + '%)';
      }).join(', ') + '.');
    }
  }

  lines.push('');
  lines.push('Practical Recommendations:');
  if (weeklyStats.total_scheduled === 0) {
    lines.push('- Start with 2-3 small, concrete daily tasks so every day has a clear minimum win.');
  } else {
    if (weeklyStats.weakest_day && weeklyStats.weakest_day.completion_pct < 70) {
      lines.push('- Review what caused friction on ' + weeklyStats.weakest_day.day_name + ' and lighten or reschedule non-essential load on that day.');
    }
    var lowestTask = weeklyStats.task_wise.length > 0 ? weeklyStats.task_wise[weeklyStats.task_wise.length - 1] : null;
    if (lowestTask && lowestTask.consistency_pct < 60) {
      lines.push('- Simplify or adjust the cadence of "' + lowestTask.task_name + '" (' + lowestTask.consistency_pct + '%) so it fits your realistic daily bandwidth.');
    }
    lines.push('- Submit the checklist right after your main work block (before 10 PM IST) to avoid end-of-day missed marks.');
  }

  if (challengeStats) {
    lines.push('');
    lines.push('14-Day Challenge Assessment (' + challengeStats.start_date + ' to ' + challengeStats.end_date + '):');
    lines.push('- Overall 14-day completion: ' + challengeStats.completed_count + '/' + challengeStats.total_scheduled + ' (' + challengeStats.completion_pct + '%).');
    lines.push('- Check-in record: ' + challengeStats.submitted_days + ' on-time day(s), ' + challengeStats.corrected_days + ' late/corrected day(s), ' + challengeStats.missed_days + ' missed day(s).');
    if (challengeStats.best_day && challengeStats.weakest_day) {
      lines.push('- Pattern across 14 days: peaked on ' + challengeStats.best_day.day_name + ' (' + challengeStats.best_day.date + ', ' + challengeStats.best_day.completion_pct + '%) and dipped on ' + challengeStats.weakest_day.day_name + ' (' + challengeStats.weakest_day.date + ', ' + challengeStats.weakest_day.completion_pct + '%).');
    }
    lines.push('');
    lines.push('Personal Message for 2027:');
    if (challengeStats.total_scheduled === 0) {
      lines.push('You set up the system for 2027. Tomorrow, January 1, add your first small daily commitments and let consistency compound one day at a time.');
    } else if (challengeStats.completion_pct >= 80) {
      lines.push('Strong finish to 2026: completing ' + challengeStats.completion_pct + '% over 14 days shows real follow-through. Carry these exact habits straight into January 1, 2027.');
    } else if (challengeStats.completion_pct >= 50) {
      lines.push('You built real momentum over these 14 days (' + challengeStats.completed_count + ' completed tasks at ' + challengeStats.completion_pct + '%). Keep what worked, trim the friction, and step into 2027 with steady daily check-ins.');
    } else {
      lines.push('These 14 days gave you honest baseline data (' + challengeStats.completion_pct + '% completion). Use what you learned about your bottlenecks, start 2027 with fewer, clearer priorities, and rebuild consistency one check-in at a time.');
    }
  }

  return lines.join('\n');
}

// ============================================================================
// Triggers Setup & Handlers (Idempotent, Asia/Kolkata)
// ============================================================================

/**
 * Installs or refreshes all LifeTrack time-based triggers without duplicates.
 * @return {Object}
 */
function setupTriggers() {
  initializeDatabase();
  var ss = getSpreadsheet_();
  var existing = ScriptApp.getProjectTriggers();
  var removed = 0;

  for (var i = 0; i < existing.length; i++) {
    var handler = existing[i].getHandlerFunction();
    if (LIFETRACK_CONFIG.TRIGGER_HANDLERS.indexOf(handler) !== -1) {
      ScriptApp.deleteTrigger(existing[i]);
      removed++;
    }
  }

  // 1. Daily checklist reminder at 9:00 AM IST
  ScriptApp.newTrigger('triggerDailyReminder')
    .timeBased()
    .everyDays(1)
    .atHour(9)
    .nearMinute(0)
    .inTimezone(LIFETRACK_CONFIG.TIMEZONE)
    .create();

  // 2. End-of-day missed-day sweep at 23:30 IST
  ScriptApp.newTrigger('triggerEndOfDay')
    .timeBased()
    .everyDays(1)
    .atHour(23)
    .nearMinute(30)
    .inTimezone(LIFETRACK_CONFIG.TIMEZONE)
    .create();

  // 3. Weekly progress report on Thursday night at 23:40 IST
  ScriptApp.newTrigger('triggerWeeklyReport')
    .timeBased()
    .onWeekDay(ScriptApp.WeekDay.THURSDAY)
    .atHour(23)
    .nearMinute(40)
    .inTimezone(LIFETRACK_CONFIG.TIMEZONE)
    .create();

  logActivity_(ss, 'TRIGGER_SETUP', getActorEmail_(), {
    removedDuplicates: removed,
    installed: LIFETRACK_CONFIG.TRIGGER_HANDLERS
  });

  return { ok: true, removedDuplicates: removed, installed: LIFETRACK_CONFIG.TRIGGER_HANDLERS.slice() };
}

/**
 * Trigger handler: 9:00 AM IST daily reminder email.
 */
function triggerDailyReminder() {
  return sendDailyReminder();
}

/**
 * Trigger handler: end-of-day missed-day sweep.
 */
function triggerEndOfDay() {
  return processEndOfDay();
}

/**
 * Trigger handler: Thursday night weekly progress report (+ Dec 31 challenge summary).
 */
function triggerWeeklyReport() {
  return generateWeeklyReport();
}

// ============================================================================
// Database Initialization & Spreadsheet Helpers
// ============================================================================

/**
 * Automatically creates and initializes all 6 required LifeTrack sheets.
 * Safe and idempotent to call repeatedly.
 * @return {Spreadsheet}
 */
function initializeDatabase() {
  var ss = getSpreadsheet_();
  var sheetNames = Object.keys(LIFETRACK_CONFIG.SHEETS);
  var createdSheets = [];

  for (var i = 0; i < sheetNames.length; i++) {
    var name = sheetNames[i];
    var headers = LIFETRACK_CONFIG.SHEETS[name];
    var sheet = ss.getSheetByName(name);
    if (!sheet) {
      sheet = ss.insertSheet(name);
      createdSheets.push(name);
    }

    var lastRow = sheet.getLastRow();
    if (lastRow === 0) {
      sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
      sheet.setFrozenRows(1);
      sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold');
    } else {
      // Ensure headers match expected columns if row 1 is empty.
      var existingHeaders = sheet.getRange(1, 1, 1, headers.length).getValues()[0];
      if (!existingHeaders[0]) {
        sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
        sheet.setFrozenRows(1);
      }
    }
  }

  // Remove default empty "Sheet1" if LifeTrack sheets are present.
  var defaultSheet = ss.getSheetByName('Sheet1');
  if (defaultSheet && ss.getSheets().length > 1 && defaultSheet.getLastRow() === 0) {
    ss.deleteSheet(defaultSheet);
  }

  // Initialize Settings defaults without overwriting existing user values.
  var addedSettings = ensureDefaultSettings_(ss);
  if (createdSheets.length > 0 || addedSettings > 0) {
    logActivity_(ss, 'DB_INIT', 'SYSTEM', {
      createdSheets: createdSheets,
      addedSettings: addedSettings
    });
  }

  return ss;
}

function getSpreadsheet_() {
  var props = PropertiesService.getScriptProperties();
  var savedId = props.getProperty('SPREADSHEET_ID');
  if (savedId) {
    try {
      return SpreadsheetApp.openById(savedId);
    } catch (e) {
      throw new Error('Configured SPREADSHEET_ID ("' + savedId + '") could not be opened: ' + e.message);
    }
  }

  var active = SpreadsheetApp.getActiveSpreadsheet();
  if (active) {
    props.setProperty('SPREADSHEET_ID', active.getId());
    return active;
  }

  var created = SpreadsheetApp.create(LIFETRACK_CONFIG.SPREADSHEET_NAME);
  props.setProperty('SPREADSHEET_ID', created.getId());
  return created;
}

function ensureDefaultSettings_(ss) {
  var rows = readSheetRecords_(ss, 'Settings');
  var existingKeys = {};
  for (var i = 0; i < rows.length; i++) {
    existingKeys[String(rows[i].data.key)] = true;
  }

  var nowTS = getTimestampIST_();
  var added = 0;
  var ownerGuess = '';
  try {
    ownerGuess = String(Session.getEffectiveUser().getEmail() || '').trim();
  } catch (e) {
    ownerGuess = '';
  }

  for (var j = 0; j < DEFAULT_SETTINGS.length; j++) {
    var def = DEFAULT_SETTINGS[j];
    if (!existingKeys[def.key]) {
      var val = def.key === 'owner_email' && ownerGuess ? ownerGuess : def.value;
      appendSheetRow_(ss, 'Settings', LIFETRACK_CONFIG.SHEETS.Settings, {
        key: def.key,
        value: val,
        updated_at: nowTS,
        description: def.description
      });
      added++;
    }
  }
  return added;
}

function getSettingValue_(ss, key) {
  var rows = readSheetRecords_(ss, 'Settings');
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].data.key) === String(key)) {
      var raw = rows[i].data.value;
      if (raw instanceof Date) {
        return Utilities.formatDate(raw, LIFETRACK_CONFIG.TIMEZONE, 'yyyy-MM-dd');
      }
      return raw === undefined || raw === null ? '' : String(raw).trim();
    }
  }
  return '';
}

function setSettingValue_(ss, key, value) {
  var rows = readSheetRecords_(ss, 'Settings');
  var nowTS = getTimestampIST_();
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].data.key) === String(key)) {
      var rec = rows[i].data;
      rec.value = String(value);
      rec.updated_at = nowTS;
      updateSheetRow_(ss, 'Settings', LIFETRACK_CONFIG.SHEETS.Settings, rows[i].rowIndex, rec);
      return;
    }
  }
  appendSheetRow_(ss, 'Settings', LIFETRACK_CONFIG.SHEETS.Settings, {
    key: key,
    value: String(value),
    updated_at: nowTS,
    description: ''
  });
}

function readSheetRecords_(ss, sheetName) {
  var sheet = ss.getSheetByName(sheetName);
  if (!sheet) return [];
  var lastRow = sheet.getLastRow();
  var headers = LIFETRACK_CONFIG.SHEETS[sheetName];
  if (lastRow <= 1) return [];

  var values = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
  var out = [];
  for (var r = 0; r < values.length; r++) {
    var rowObj = {};
    var empty = true;
    for (var c = 0; c < headers.length; c++) {
      var v = values[r][c];
      if (v !== '' && v !== null && v !== undefined) {
        empty = false;
      }
      rowObj[headers[c]] = v;
    }
    if (!empty) {
      out.push({ rowIndex: r + 2, data: rowObj });
    }
  }
  return out;
}

function appendSheetRow_(ss, sheetName, headers, obj) {
  var sheet = ss.getSheetByName(sheetName);
  var rowValues = headers.map(function (h) {
    return obj[h] !== undefined && obj[h] !== null ? obj[h] : '';
  });
  var nextRow = Math.max(2, sheet.getLastRow() + 1);
  var range = sheet.getRange(nextRow, 1, 1, headers.length);
  formatTextDateCells_(range, headers);
  range.setValues([rowValues]);
}

function updateSheetRow_(ss, sheetName, headers, rowIndex, obj) {
  var sheet = ss.getSheetByName(sheetName);
  var rowValues = headers.map(function (h) {
    return obj[h] !== undefined && obj[h] !== null ? obj[h] : '';
  });
  var range = sheet.getRange(rowIndex, 1, 1, headers.length);
  formatTextDateCells_(range, headers);
  range.setValues([rowValues]);
}

function formatTextDateCells_(range, headers) {
  // Prevent Sheets from coercing YYYY-MM-DD strings into Date objects where possible.
  var formats = headers.map(function (h) {
    if (h === 'date' || h === 'start_date' || h === 'end_date' || h === 'week_start' || h === 'week_end') {
      return '@';
    }
    return null;
  });
  if (typeof range.setNumberFormats === 'function') {
    var curFormats = range.getNumberFormats()[0];
    var merged = curFormats.map(function (f, idx) {
      return formats[idx] || f || 'General';
    });
    range.setNumberFormats([merged]);
  }
}

// ============================================================================
// Domain Query & Hydration Helpers
// ============================================================================

function getAllTasks_(ss) {
  var rows = readSheetRecords_(ss, 'Tasks');
  return rows.map(function (r) { return hydrateTask_(r.data); });
}

function hydrateTask_(raw) {
  return {
    task_id: String(raw.task_id || ''),
    name: String(raw.name || ''),
    description: String(raw.description || ''),
    frequency: String(raw.frequency || 'daily').toLowerCase(),
    schedule_param: normalizeCellScheduleParam_(raw.schedule_param),
    start_date: normalizeCellYMD_(raw.start_date),
    end_date: normalizeCellYMD_(raw.end_date),
    active: normalizeCellBool_(raw.active),
    created_at: normalizeCellString_(raw.created_at),
    updated_at: normalizeCellString_(raw.updated_at)
  };
}

function getProgressMapForDate_(ss, dateYMD) {
  var rows = readSheetRecords_(ss, 'Task_Progress');
  var map = {};
  for (var i = 0; i < rows.length; i++) {
    var rowDate = normalizeCellYMD_(rows[i].data.date);
    if (rowDate === dateYMD) {
      var hydrated = hydrateProgress_(rows[i].data);
      map[hydrated.task_id] = { rowIndex: rows[i].rowIndex, data: hydrated };
    }
  }
  return map;
}

function getAllProgressGroupedByDate_(ss) {
  var rows = readSheetRecords_(ss, 'Task_Progress');
  var grouped = {};
  for (var i = 0; i < rows.length; i++) {
    var hydrated = hydrateProgress_(rows[i].data);
    if (!grouped[hydrated.date]) {
      grouped[hydrated.date] = {};
    }
    grouped[hydrated.date][hydrated.task_id] = hydrated;
  }
  return grouped;
}

function hydrateProgress_(raw) {
  return {
    record_id: String(raw.record_id || ''),
    date: normalizeCellYMD_(raw.date),
    task_id: String(raw.task_id || ''),
    task_name: String(raw.task_name || ''),
    due: normalizeCellBool_(raw.due),
    completed: normalizeCellBool_(raw.completed),
    status: String(raw.status || 'pending'),
    updated_at: normalizeCellString_(raw.updated_at),
    notes: String(raw.notes || '')
  };
}

function findDailyLogRow_(ss, dateYMD) {
  var rows = readSheetRecords_(ss, 'Daily_Log');
  for (var i = 0; i < rows.length; i++) {
    if (normalizeCellYMD_(rows[i].data.date) === dateYMD) {
      return { rowIndex: rows[i].rowIndex, data: hydrateDailyLog_(rows[i].data) };
    }
  }
  return null;
}

function getDailyLogMap_(ss) {
  var rows = readSheetRecords_(ss, 'Daily_Log');
  var map = {};
  for (var i = 0; i < rows.length; i++) {
    var hydrated = hydrateDailyLog_(rows[i].data);
    map[hydrated.date] = hydrated;
  }
  return map;
}

function getRecentDailyLogs_(ss, limit) {
  var rows = readSheetRecords_(ss, 'Daily_Log');
  var logs = rows.map(function (r) { return hydrateDailyLog_(r.data); });
  logs.sort(function (a, b) { return b.date.localeCompare(a.date); });
  return logs.slice(0, limit || 14);
}

function hydrateDailyLog_(raw) {
  return {
    date: normalizeCellYMD_(raw.date),
    status: String(raw.status || 'pending'),
    total_due: Number(raw.total_due) || 0,
    completed_count: Number(raw.completed_count) || 0,
    missed_count: Number(raw.missed_count) || 0,
    completion_pct: Number(raw.completion_pct) || 0,
    reflection: String(raw.reflection || ''),
    submitted_at: normalizeCellString_(raw.submitted_at),
    last_updated_at: normalizeCellString_(raw.last_updated_at),
    submission_count: Number(raw.submission_count) || 0,
    is_late_correction: normalizeCellBool_(raw.is_late_correction)
  };
}

function findWeeklyReportRow_(ss, reportId) {
  var rows = readSheetRecords_(ss, 'Weekly_Reports');
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].data.report_id) === String(reportId)) {
      return rows[i];
    }
  }
  return null;
}

function getWeeklyReports_(ss, limit) {
  var rows = readSheetRecords_(ss, 'Weekly_Reports');
  var reports = rows.map(function (r) {
    var d = r.data;
    return {
      report_id: String(d.report_id || ''),
      report_type: String(d.report_type || 'weekly'),
      week_start: normalizeCellYMD_(d.week_start),
      week_end: normalizeCellYMD_(d.week_end),
      total_scheduled: Number(d.total_scheduled) || 0,
      completed_count: Number(d.completed_count) || 0,
      missed_count: Number(d.missed_count) || 0,
      completion_pct: Number(d.completion_pct) || 0,
      best_day: String(d.best_day || 'N/A'),
      weakest_day: String(d.weakest_day || 'N/A'),
      stats_json: String(d.stats_json || '{}'),
      analysis_source: String(d.analysis_source || ''),
      ai_summary: String(d.ai_summary || ''),
      email_sent: normalizeCellBool_(d.email_sent),
      created_at: normalizeCellString_(d.created_at)
    };
  });
  reports.sort(function (a, b) { return b.week_end.localeCompare(a.week_end); });
  return reports.slice(0, limit || 10);
}

function getAuthoritativeDueItemsForDate_(ss, targetYMD) {
  var allTasks = getAllTasks_(ss);
  var progressMap = getProgressMapForDate_(ss, targetYMD);
  var byId = {};
  var list = [];

  // 1. Preserve any existing Task_Progress due records (even if task later deactivated).
  var existingIds = Object.keys(progressMap);
  for (var i = 0; i < existingIds.length; i++) {
    var rec = progressMap[existingIds[i]].data;
    if (rec.due) {
      var taskMeta = findTaskByIdInList_(allTasks, rec.task_id);
      var item = {
        task_id: rec.task_id,
        name: taskMeta ? taskMeta.name : rec.task_name,
        description: taskMeta ? taskMeta.description : '',
        frequency: taskMeta ? taskMeta.frequency : 'daily',
        active: taskMeta ? taskMeta.active : false
      };
      byId[item.task_id] = true;
      list.push(item);
    }
  }

  // 2. Include active tasks scheduled for targetYMD that don't yet have a progress row.
  for (var j = 0; j < allTasks.length; j++) {
    var task = allTasks[j];
    if (!byId[task.task_id] && isTaskScheduledForDate(task, targetYMD)) {
      byId[task.task_id] = true;
      list.push({
        task_id: task.task_id,
        name: task.name,
        description: task.description,
        frequency: task.frequency,
        active: task.active
      });
    }
  }

  return list;
}

function resolveItemsForStats_(allTasks, progressMapForDate, dateYMD) {
  var byId = {};
  var list = [];

  var recIds = Object.keys(progressMapForDate);
  for (var i = 0; i < recIds.length; i++) {
    var rec = progressMapForDate[recIds[i]];
    if (rec.due) {
      var taskMeta = findTaskByIdInList_(allTasks, rec.task_id);
      byId[rec.task_id] = true;
      list.push({
        task_id: rec.task_id,
        name: taskMeta ? taskMeta.name : rec.task_name,
        frequency: taskMeta ? taskMeta.frequency : 'daily',
        completed: rec.completed,
        status: rec.status
      });
    }
  }

  for (var j = 0; j < allTasks.length; j++) {
    var t = allTasks[j];
    if (!byId[t.task_id] && isTaskScheduledForDate(t, dateYMD)) {
      byId[t.task_id] = true;
      list.push({
        task_id: t.task_id,
        name: t.name,
        frequency: t.frequency,
        completed: false,
        status: 'pending'
      });
    }
  }
  return list;
}

function buildChecklistState_(ss, targetYMD, todayYMD) {
  var dueItems = getAuthoritativeDueItemsForDate_(ss, targetYMD);
  var progressMap = getProgressMapForDate_(ss, targetYMD);
  var dailyLogRow = findDailyLogRow_(ss, targetYMD);
  var dailyLog = dailyLogRow ? dailyLogRow.data : null;

  var completedCount = 0;
  var pendingNewCount = 0;
  var items = dueItems.map(function (item) {
    var rec = progressMap[item.task_id] ? progressMap[item.task_id].data : null;
    var completed = rec ? Boolean(rec.completed) : false;
    var status = rec ? rec.status : (dailyLog && dailyLog.status === 'missed' ? 'missed' : 'pending');
    if (completed) completedCount++;
    if (!completed && dailyLog && (dailyLog.status === 'submitted' || dailyLog.status === 'corrected')) {
      pendingNewCount++;
    }
    return {
      task_id: item.task_id,
      name: item.name,
      description: item.description,
      frequency: item.frequency,
      active: item.active,
      completed: completed,
      status: status,
      notes: rec ? rec.notes : ''
    };
  });

  return {
    date: targetYMD,
    isToday: targetYMD === todayYMD,
    status: dailyLog ? dailyLog.status : 'pending',
    submitted_at: dailyLog ? dailyLog.submitted_at : '',
    last_updated_at: dailyLog ? dailyLog.last_updated_at : '',
    submission_count: dailyLog ? dailyLog.submission_count : 0,
    is_late_correction: dailyLog ? dailyLog.is_late_correction : false,
    reflection: dailyLog ? dailyLog.reflection : '',
    total_due: items.length,
    completed_count: completedCount,
    completion_pct: computePct_(completedCount, items.length),
    hasUnsubmittedAdditions: pendingNewCount > 0,
    items: items
  };
}

function recomputeDailyLogCountsPreservingSubmission_(ss, dateYMD, nowTS) {
  var existingLog = findDailyLogRow_(ss, dateYMD);
  if (!existingLog) return;

  var dueItems = getAuthoritativeDueItemsForDate_(ss, dateYMD);
  var progressMap = getProgressMapForDate_(ss, dateYMD);
  var completedCount = 0;
  var missedCount = 0;

  for (var i = 0; i < dueItems.length; i++) {
    var rec = progressMap[dueItems[i].task_id];
    if (rec && rec.data.completed) {
      completedCount++;
    } else if (rec && rec.data.status === 'missed') {
      missedCount++;
    }
  }

  var updated = existingLog.data;
  updated.total_due = dueItems.length;
  updated.completed_count = completedCount;
  updated.missed_count = missedCount;
  updated.completion_pct = computePct_(completedCount, dueItems.length);
  updated.last_updated_at = nowTS;

  upsertDailyLog_(ss, updated, existingLog.rowIndex);
}

function upsertTaskProgress_(ss, record, rowIndexOpt) {
  var headers = LIFETRACK_CONFIG.SHEETS.Task_Progress;
  if (rowIndexOpt) {
    updateSheetRow_(ss, 'Task_Progress', headers, rowIndexOpt, record);
    return;
  }
  var rows = readSheetRecords_(ss, 'Task_Progress');
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].data.record_id) === String(record.record_id)) {
      updateSheetRow_(ss, 'Task_Progress', headers, rows[i].rowIndex, record);
      return;
    }
  }
  appendSheetRow_(ss, 'Task_Progress', headers, record);
}

function upsertDailyLog_(ss, record, rowIndexOpt) {
  var headers = LIFETRACK_CONFIG.SHEETS.Daily_Log;
  if (rowIndexOpt) {
    updateSheetRow_(ss, 'Daily_Log', headers, rowIndexOpt, record);
    return;
  }
  var existing = findDailyLogRow_(ss, record.date);
  if (existing) {
    updateSheetRow_(ss, 'Daily_Log', headers, existing.rowIndex, record);
    return;
  }
  appendSheetRow_(ss, 'Daily_Log', headers, record);
}

function logActivity_(ss, eventType, actor, detailsObj) {
  appendSheetRow_(ss, 'Activity_Log', LIFETRACK_CONFIG.SHEETS.Activity_Log, {
    log_id: generateId_('LOG'),
    timestamp: getTimestampIST_(),
    event_type: eventType,
    actor: actor || 'SYSTEM',
    details: typeof detailsObj === 'string' ? detailsObj : JSON.stringify(detailsObj || {})
  });
}

// ============================================================================
// Validation & Normalization
// ============================================================================

function validateAndNormalizeTaskInput_(input, todayYMD, existingTask) {
  if (!input || typeof input !== 'object') {
    throw new Error('Task input must be an object.');
  }
  var name = input.name !== undefined && input.name !== null ? String(input.name).trim() : '';
  if (!name) {
    throw new Error('Task name is required.');
  }
  if (name.length > LIFETRACK_CONFIG.LIMITS.MAX_TASK_NAME) {
    throw new Error('Task name exceeds ' + LIFETRACK_CONFIG.LIMITS.MAX_TASK_NAME + ' characters.');
  }

  var description = input.description !== undefined && input.description !== null
    ? String(input.description).trim()
    : '';
  if (description.length > LIFETRACK_CONFIG.LIMITS.MAX_TASK_DESC) {
    throw new Error('Task description exceeds ' + LIFETRACK_CONFIG.LIMITS.MAX_TASK_DESC + ' characters.');
  }

  var frequency = String(input.frequency || 'daily').trim().toLowerCase();
  if (LIFETRACK_CONFIG.FREQUENCIES.indexOf(frequency) === -1) {
    throw new Error('Unsupported frequency "' + frequency + '".');
  }

  var startDate = input.start_date !== undefined && input.start_date !== null && String(input.start_date).trim() !== ''
    ? String(input.start_date).trim()
    : (existingTask ? existingTask.start_date : todayYMD);
  if (!isValidYMD(startDate)) {
    throw new Error('Invalid start_date "' + startDate + '". Expected YYYY-MM-DD.');
  }

  var endDate = input.end_date !== undefined && input.end_date !== null && String(input.end_date).trim() !== ''
    ? String(input.end_date).trim()
    : '';
  if (endDate) {
    if (!isValidYMD(endDate)) {
      throw new Error('Invalid end_date "' + endDate + '". Expected YYYY-MM-DD.');
    }
    if (endDate < startDate) {
      throw new Error('end_date (' + endDate + ') cannot be earlier than start_date (' + startDate + ').');
    }
  }

  var scheduleParam = normalizeScheduleParam_(frequency, input.schedule_param, startDate, endDate);
  var active = input.active !== undefined ? normalizeCellBool_(input.active) : true;

  return {
    name: name,
    description: description,
    frequency: frequency,
    schedule_param: scheduleParam,
    start_date: startDate,
    end_date: endDate,
    active: active
  };
}

function normalizeScheduleParam_(frequency, rawParam, startDate, endDate) {
  switch (frequency) {
    case 'daily':
      return '';

    case 'weekdays': {
      var days = parseWeekdaysParam_(rawParam);
      if (days.length === 0) {
        throw new Error('Selected weekdays frequency requires at least one weekday (0-6).');
      }
      return JSON.stringify(days);
    }

    case 'weekly': {
      var dow = (rawParam === undefined || rawParam === null || String(rawParam).trim() === '')
        ? getDayOfWeekYMD(startDate)
        : Number(rawParam);
      if (!Number.isInteger(dow) || dow < 0 || dow > 6) {
        throw new Error('Weekly frequency requires a weekday integer 0 (Sun) to 6 (Sat).');
      }
      return String(dow);
    }

    case 'monthly': {
      var dom = (rawParam === undefined || rawParam === null || String(rawParam).trim() === '')
        ? parseYMD_(startDate).day
        : Number(rawParam);
      if (!Number.isInteger(dom) || dom < 1 || dom > 31) {
        throw new Error('Monthly frequency requires a day of month between 1 and 31.');
      }
      return String(dom);
    }

    case 'once': {
      var onceDate = (rawParam === undefined || rawParam === null || String(rawParam).trim() === '')
        ? startDate
        : String(rawParam).trim();
      if (!isValidYMD(onceDate)) {
        throw new Error('One-time frequency requires a valid date (YYYY-MM-DD).');
      }
      if (onceDate < startDate) {
        throw new Error('One-time target date (' + onceDate + ') cannot be before start_date (' + startDate + ').');
      }
      if (endDate && onceDate > endDate) {
        throw new Error('One-time target date (' + onceDate + ') cannot be after end_date (' + endDate + ').');
      }
      return onceDate;
    }

    default:
      throw new Error('Unsupported frequency: ' + frequency);
  }
}

function parseWeekdaysParam_(rawParam) {
  var list = [];
  if (Array.isArray(rawParam)) {
    list = rawParam;
  } else if (typeof rawParam === 'string' && rawParam.trim()) {
    var trimmed = rawParam.trim();
    if (trimmed.charAt(0) === '[') {
      list = JSON.parse(trimmed);
    } else {
      list = trimmed.split(',');
    }
  } else if (typeof rawParam === 'number') {
    list = [rawParam];
  }

  var seen = {};
  var normalized = [];
  for (var i = 0; i < list.length; i++) {
    var n = Number(list[i]);
    if (!Number.isInteger(n) || n < 0 || n > 6) {
      throw new Error('Invalid weekday value "' + list[i] + '". Expected integer 0-6.');
    }
    if (!seen[n]) {
      seen[n] = true;
      normalized.push(n);
    }
  }
  normalized.sort(function (a, b) { return a - b; });
  return normalized;
}

function parseScheduleParamForInput_(task) {
  if (task.frequency === 'weekdays') {
    return parseWeekdaysParam_(task.schedule_param);
  }
  return task.schedule_param;
}

// ============================================================================
// Security, Locking & Email Formatters
// ============================================================================

function assertAuthorizedUser_() {
  var ss = getSpreadsheet_();
  var ownerEmail = getSettingValue_(ss, 'owner_email');
  var effectiveEmail = '';
  var activeEmail = '';

  try {
    effectiveEmail = String(Session.getEffectiveUser().getEmail() || '').trim();
  } catch (e) {
    effectiveEmail = '';
  }
  try {
    activeEmail = String(Session.getActiveUser().getEmail() || '').trim();
  } catch (e2) {
    activeEmail = '';
  }

  var expectedOwner = (ownerEmail || effectiveEmail).toLowerCase();
  if (expectedOwner && activeEmail && activeEmail.toLowerCase() !== expectedOwner) {
    logActivity_(ss, 'AUTH_REJECTED', activeEmail, { expectedOwner: expectedOwner });
    throw new Error('Unauthorized: LifeTrack is restricted to the owner Google account.');
  }
}

function withScriptLock_(fn) {
  var lock = LockService.getScriptLock();
  var acquired = false;
  try {
    lock.waitLock(LIFETRACK_CONFIG.LIMITS.LOCK_TIMEOUT_MS);
    acquired = true;
    return fn();
  } finally {
    if (acquired) {
      lock.releaseLock();
    }
  }
}

function resolveOwnerEmail_(ss) {
  var configured = getSettingValue_(ss, 'owner_email');
  if (configured) return configured;
  try {
    return String(Session.getEffectiveUser().getEmail() || '').trim();
  } catch (e) {
    return '';
  }
}

function resolveWebAppUrl_(ss) {
  var configured = getSettingValue_(ss, 'web_app_url');
  if (configured) return configured;
  try {
    return String(ScriptApp.getService().getUrl() || '').trim();
  } catch (e) {
    return '';
  }
}

function getActorEmail_() {
  try {
    return String(Session.getActiveUser().getEmail() || Session.getEffectiveUser().getEmail() || 'OWNER').trim();
  } catch (e) {
    return 'OWNER';
  }
}

function buildDailyReminderEmailContent_(dateYMD, dayName, checklist, webAppUrl) {
  var linkLine = webAppUrl ? ('Open your checklist: ' + webAppUrl) : 'Open your deployed LifeTrack web app URL.';
  var textLines = [
    'Good morning!',
    '',
    'LifeTrack Daily Checklist — ' + dayName + ', ' + dateYMD + ' (IST)',
    'Tasks due today: ' + checklist.items.length,
    ''
  ];

  if (checklist.items.length === 0) {
    textLines.push('No tasks are scheduled for today yet. Open the checklist to add your first task.');
  } else {
    for (var i = 0; i < checklist.items.length; i++) {
      textLines.push((i + 1) + '. ' + checklist.items[i].name + ' [' + checklist.items[i].frequency + ']');
    }
  }
  textLines.push('');
  textLines.push(linkLine);

  var listHtml = checklist.items.length === 0
    ? '<p>No tasks scheduled for today yet. Open LifeTrack to add tasks anytime.</p>'
    : '<ol>' + checklist.items.map(function (it) {
        return '<li><strong>' + escapeHtml_(it.name) + '</strong> <span style="color:#64748b">(' + escapeHtml_(it.frequency) + ')</span></li>';
      }).join('') + '</ol>';

  var buttonHtml = webAppUrl
    ? '<p style="margin:20px 0;"><a href="' + escapeHtml_(webAppUrl) + '" style="background:#0f766e;color:#ffffff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:600;display:inline-block;">Open Today\'s Checklist</a></p>'
    : '<p><em>Set web_app_url in Settings or redeploy to include a direct link.</em></p>';

  var html = [
    '<div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;color:#0f172a;line-height:1.5;">',
    '<h2 style="color:#0f766e;margin-bottom:4px;">LifeTrack Daily Reminder</h2>',
    '<p style="color:#475569;margin-top:0;">' + escapeHtml_(dayName + ', ' + dateYMD + ' (IST)') + '</p>',
    '<p><strong>Tasks due today:</strong> ' + checklist.items.length + '</p>',
    listHtml,
    buttonHtml,
    '</div>'
  ].join('');

  return { text: textLines.join('\n'), html: html };
}

function buildWeeklyReportEmailContent_(reportRecord, weeklyStats, priorStats, challengeStats, analysis, webAppUrl) {
  var isChallenge = Boolean(challengeStats);
  var subject = isChallenge
    ? '[LifeTrack] Weekly Report (' + weeklyStats.start_date + ' to ' + weeklyStats.end_date + ') + 14-Day Challenge Retrospective'
    : '[LifeTrack] Weekly Progress Report (' + weeklyStats.start_date + ' to ' + weeklyStats.end_date + ')';

  var text = [];
  text.push(subject);
  text.push('====================================================');
  text.push('');
  text.push('SECTION 1: MEASURED WEEKLY STATISTICS (Fri–Thu)');
  text.push('- Period: ' + weeklyStats.start_date + ' to ' + weeklyStats.end_date);
  text.push('- Total scheduled tasks: ' + weeklyStats.total_scheduled);
  text.push('- Completed tasks: ' + weeklyStats.completed_count);
  text.push('- Missed tasks: ' + weeklyStats.missed_count);
  text.push('- Completion percentage: ' + weeklyStats.completion_pct + '%');
  text.push('- Best-performing day: ' + reportRecord.best_day);
  text.push('- Weakest-performing day: ' + reportRecord.weakest_day);
  if (priorStats) {
    text.push('- Prior week completion: ' + priorStats.completion_pct + '%');
  }
  text.push('');
  text.push('Day-wise Performance:');
  weeklyStats.day_wise.forEach(function (d) {
    text.push('  * ' + d.date + ' (' + d.day_name + '): ' + d.completed + '/' + d.scheduled + ' (' + d.completion_pct + '%), missed=' + d.missed + ', status=' + d.log_status);
  });
  text.push('');
  text.push('Task-wise Consistency:');
  if (weeklyStats.task_wise.length === 0) {
    text.push('  * No tasks scheduled this week.');
  } else {
    weeklyStats.task_wise.forEach(function (t) {
      text.push('  * ' + t.task_name + ': ' + t.completed_days + '/' + t.scheduled_days + ' (' + t.consistency_pct + '%)');
    });
  }

  if (challengeStats) {
    text.push('');
    text.push('SECTION 2: MEASURED 14-DAY CHALLENGE SUMMARY (' + challengeStats.start_date + ' to ' + challengeStats.end_date + ')');
    text.push('- Total scheduled tasks: ' + challengeStats.total_scheduled);
    text.push('- Completed tasks: ' + challengeStats.completed_count);
    text.push('- Missed tasks: ' + challengeStats.missed_count);
    text.push('- Overall completion percentage: ' + challengeStats.completion_pct + '%');
    text.push('- Submitted on time: ' + challengeStats.submitted_days + ' day(s), Corrected: ' + challengeStats.corrected_days + ' day(s), Missed: ' + challengeStats.missed_days + ' day(s)');
    text.push('- Best 14-day performance: ' + (challengeStats.best_day ? (challengeStats.best_day.date + ' (' + challengeStats.best_day.completion_pct + '%)') : 'N/A'));
    text.push('- Weakest 14-day performance: ' + (challengeStats.weakest_day ? (challengeStats.weakest_day.date + ' (' + challengeStats.weakest_day.completion_pct + '%)') : 'N/A'));
  }

  text.push('');
  text.push(analysis.source === 'gemini'
    ? 'SECTION ' + (challengeStats ? '3' : '2') + ': AI-GENERATED OBSERVATIONS (Gemini)'
    : 'SECTION ' + (challengeStats ? '3' : '2') + ': STATISTICAL FALLBACK OBSERVATIONS (Automated)');
  text.push(analysis.summary);
  if (webAppUrl) {
    text.push('');
    text.push('Open LifeTrack: ' + webAppUrl);
  }

  var html = [
    '<div style="font-family:Arial,sans-serif;max-width:680px;margin:0 auto;color:#0f172a;line-height:1.5;">',
    '<h2 style="color:#0f766e;">' + escapeHtml_(subject) + '</h2>',
    '<h3>Measured Weekly Statistics (' + escapeHtml_(weeklyStats.start_date + ' to ' + weeklyStats.end_date) + ')</h3>',
    '<ul>',
    '<li><strong>Total scheduled:</strong> ' + weeklyStats.total_scheduled + '</li>',
    '<li><strong>Completed:</strong> ' + weeklyStats.completed_count + '</li>',
    '<li><strong>Missed:</strong> ' + weeklyStats.missed_count + '</li>',
    '<li><strong>Completion rate:</strong> ' + weeklyStats.completion_pct + '%</li>',
    '<li><strong>Best day:</strong> ' + escapeHtml_(reportRecord.best_day) + '</li>',
    '<li><strong>Weakest day:</strong> ' + escapeHtml_(reportRecord.weakest_day) + '</li>',
    '</ul>',
    challengeStats ? (
      '<h3>Measured 14-Day Challenge Summary (' + escapeHtml_(challengeStats.start_date + ' to ' + challengeStats.end_date) + ')</h3>' +
      '<ul>' +
      '<li><strong>Total scheduled:</strong> ' + challengeStats.total_scheduled + '</li>' +
      '<li><strong>Completed:</strong> ' + challengeStats.completed_count + ' (' + challengeStats.completion_pct + '%)</li>' +
      '<li><strong>Missed:</strong> ' + challengeStats.missed_count + '</li>' +
      '</ul>'
    ) : '',
    '<h3>' + (analysis.source === 'gemini' ? 'AI-Generated Observations (Gemini)' : 'Statistical Fallback Observations (Automated)') + '</h3>',
    '<pre style="white-space:pre-wrap;font-family:inherit;background:#f8fafc;padding:12px;border-radius:8px;border:1px solid #e2e8f0;">' + escapeHtml_(analysis.summary) + '</pre>',
    webAppUrl ? '<p><a href="' + escapeHtml_(webAppUrl) + '">Open LifeTrack Web App</a></p>' : '',
    '</div>'
  ].join('');

  return { subject: subject, text: text.join('\n'), html: html };
}

// ============================================================================
// Pure Calendar & Value Utilities
// ============================================================================

function getTodayYMD_(nowOpt) {
  return Utilities.formatDate(nowOpt || new Date(), LIFETRACK_CONFIG.TIMEZONE, 'yyyy-MM-dd');
}

function getTimestampIST_(nowOpt) {
  return Utilities.formatDate(nowOpt || new Date(), LIFETRACK_CONFIG.TIMEZONE, "yyyy-MM-dd'T'HH:mm:ssXXX");
}

function getHourIST_(nowOpt) {
  return Number(Utilities.formatDate(nowOpt || new Date(), LIFETRACK_CONFIG.TIMEZONE, 'H'));
}

function isValidYMD(str) {
  if (typeof str !== 'string') return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) return false;
  var p = parseYMD_(str);
  var dt = new Date(Date.UTC(p.year, p.month - 1, p.day));
  return dt.getUTCFullYear() === p.year &&
    (dt.getUTCMonth() + 1) === p.month &&
    dt.getUTCDate() === p.day;
}

function parseYMD_(ymd) {
  var parts = ymd.split('-');
  return {
    year: Number(parts[0]),
    month: Number(parts[1]),
    day: Number(parts[2])
  };
}

function addDaysYMD(ymd, deltaDays) {
  var p = parseYMD_(ymd);
  var dt = new Date(Date.UTC(p.year, p.month - 1, p.day + deltaDays));
  var y = dt.getUTCFullYear();
  var m = String(dt.getUTCMonth() + 1);
  var d = String(dt.getUTCDate());
  return y + '-' + (m.length < 2 ? '0' + m : m) + '-' + (d.length < 2 ? '0' + d : d);
}

function getDayOfWeekYMD(ymd) {
  var p = parseYMD_(ymd);
  return new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
}

function getDaysInMonthYMD(ymd) {
  var p = parseYMD_(ymd);
  return new Date(Date.UTC(p.year, p.month, 0)).getUTCDate();
}

function getDayName_(dow) {
  var names = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  return names[dow] || '';
}

function computePct_(numerator, denominator) {
  if (!denominator || denominator <= 0) return 0;
  return Math.round((numerator / denominator) * 1000) / 10;
}

function buildProgressRecordId_(dateYMD, taskId) {
  return dateYMD + '__' + taskId;
}

function generateId_(prefix) {
  var rand = Math.random().toString(36).slice(2, 8).toUpperCase();
  return prefix + '_' + Date.now().toString(36).toUpperCase() + '_' + rand;
}

function findTaskByIdInList_(tasks, taskId) {
  for (var i = 0; i < tasks.length; i++) {
    if (tasks[i].task_id === taskId) return tasks[i];
  }
  return null;
}

function normalizeCellYMD_(val) {
  if (!val && val !== 0) return '';
  if (val instanceof Date) {
    return Utilities.formatDate(val, LIFETRACK_CONFIG.TIMEZONE, 'yyyy-MM-dd');
  }
  return String(val).trim();
}

function normalizeCellString_(val) {
  if (val === undefined || val === null) return '';
  if (val instanceof Date) {
    return getTimestampIST_(val);
  }
  return String(val);
}

function normalizeCellScheduleParam_(val) {
  if (val === undefined || val === null) return '';
  if (val instanceof Date) {
    return Utilities.formatDate(val, LIFETRACK_CONFIG.TIMEZONE, 'yyyy-MM-dd');
  }
  return String(val).trim();
}

function normalizeCellBool_(val) {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return val !== 0;
  var s = String(val || '').trim().toLowerCase();
  return s === 'true' || s === '1' || s === 'yes';
}

function appendNote_(existing, addition) {
  if (!existing) return addition;
  if (existing.indexOf(addition) !== -1) return existing;
  return existing + '; ' + addition;
}

function escapeHtml_(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
