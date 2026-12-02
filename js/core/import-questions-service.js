import {getCurrentProfile, isAdminUser} from './auth-service.js';
import {
  normalizeQuestionKey,
  sanitizeCellText,
  toRpcQuestionPayload,
  validateImportedRows,
} from './import-questions-parser.js';
import {formatSupabaseError, getSupabaseClient, isSupabaseConfigured} from './supabase-client.js';

let importInFlight = false;

export function isImportInFlight() {
  return importInFlight;
}

export async function fetchExistingQuizQuestionTexts(quizId) {
  if (!quizId || !isSupabaseConfigured()) {
    return {texts: [], error: null};
  }
  const client = getSupabaseClient();
  if (!client) return {texts: [], error: 'Supabase client is unavailable.'};

  // Reads question_text only — never reads quiz_answer_keys.
  const {data, error} = await client
    .from('questions')
    .select('question_text')
    .eq('quiz_id', quizId)
    .order('position', {ascending: true});

  if (error) {
    return {texts: [], error: formatSupabaseError(error, 'Could not load existing quiz questions for duplicate check.')};
  }

  return {
    texts: (data || []).map((row) => String(row.question_text || '')),
    error: null,
  };
}

export async function requestAiGeneratedQuestions({topic, count, difficulty, language, points, timeLimit}) {
  const headers = {'Content-Type': 'application/json'};

  if (isSupabaseConfigured()) {
    const client = getSupabaseClient();
    if (!client) {
      return {rows: [], error: 'Supabase client is unavailable.'};
    }
    const {
      data: {session},
    } = await client.auth.getSession();
    if (!session?.access_token) {
      return {rows: [], error: 'Please sign in as an Administrator to generate questions with AI.'};
    }
    headers.Authorization = `Bearer ${session.access_token}`;
  }

  try {
    const response = await fetch('/api/admin/generate-questions', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        topic: sanitizeCellText(topic, 120),
        count: Number(count),
        difficulty,
        language,
        points,
        timeLimit: Number(timeLimit),
      }),
    });

    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      return {
        rows: [],
        error: payload?.error || `AI generation failed (HTTP ${response.status}).`,
      };
    }

    const generated = Array.isArray(payload?.questions) ? payload.questions : [];
    const rows = generated.map((item, index) => ({
      id: `ai_row_${Date.now()}_${index + 1}`,
      rowNumber: index + 1,
      question: sanitizeCellText(item.question, 500),
      optionA: sanitizeCellText(item.optionA, 140),
      optionB: sanitizeCellText(item.optionB, 140),
      optionC: sanitizeCellText(item.optionC, 140),
      optionD: sanitizeCellText(item.optionD, 140),
      correctAnswer: String(item.correctAnswer || '').toUpperCase(),
      points: Number(item.points),
      timeLimit: Number(item.timeLimit),
      explanation: sanitizeCellText(item.explanation, 500),
    }));

    return {
      rows,
      language: payload?.language || 'en',
      error: rows.length === 0 ? 'AI did not return any questions. Please try another topic.' : null,
    };
  } catch {
    return {
      rows: [],
      error: 'Unable to reach the AI generation server endpoint. Make sure the app server is running.',
    };
  }
}

async function fallbackRlsImport({
  client,
  userId,
  mode,
  quizId,
  newQuiz,
  questionsToInsert,
  onProgress,
}) {
  let targetQuizId = quizId;
  let createdQuizId = null;
  let insertedQuestionIds = [];

  try {
    let startPos = 0;

    if (mode === 'new') {
      onProgress?.(25, 'Creating new quiz record...');
      const {data: quizRow, error: quizErr} = await client
        .from('quizzes')
        .insert({
          owner_id: userId,
          category_id: newQuiz.categoryId || null,
          title: sanitizeCellText(newQuiz.title, 140),
          description: sanitizeCellText(newQuiz.description, 600),
          language: newQuiz.language || 'en',
          visibility: newQuiz.visibility || 'public',
          status: newQuiz.status || 'published',
        })
        .select('id')
        .single();

      if (quizErr || !quizRow?.id) {
        throw new Error(formatSupabaseError(quizErr, 'Failed to create new quiz.'));
      }
      targetQuizId = quizRow.id;
      createdQuizId = quizRow.id;
    } else {
      onProgress?.(20, 'Checking existing question positions...');
      const {data: existingPosRows, error: posErr} = await client
        .from('questions')
        .select('position')
        .eq('quiz_id', targetQuizId)
        .order('position', {ascending: false})
        .limit(1);

      if (posErr) {
        throw new Error(formatSupabaseError(posErr, 'Could not verify target quiz.'));
      }
      startPos = existingPosRows?.length ? Number(existingPosRows[0].position) + 1 : 0;
    }

    onProgress?.(55, `Inserting ${questionsToInsert.length} questions...`);
    const questionRows = questionsToInsert.map((q, idx) => ({
      quiz_id: targetQuizId,
      position: startPos + idx,
      question_text: q.question_text,
      options: [
        {id: 'a', text: q.option_a},
        {id: 'b', text: q.option_b},
        {id: 'c', text: q.option_c},
        {id: 'd', text: q.option_d},
      ],
      timer_seconds: q.timer_seconds,
      points: q.points,
    }));

    const {data: insertedQs, error: qErr} = await client
      .from('questions')
      .insert(questionRows)
      .select('id, position')
      .order('position', {ascending: true});

    if (qErr || !insertedQs || insertedQs.length !== questionRows.length) {
      throw new Error(formatSupabaseError(qErr, 'Failed to insert questions. Check if Time Limit 15s requires migration 0004.'));
    }

    insertedQuestionIds = insertedQs.map((q) => q.id);

    onProgress?.(82, 'Saving isolated answer keys...');
    const keyRows = insertedQs.map((q, idx) => ({
      question_id: q.id,
      quiz_id: targetQuizId,
      correct_option_id: questionsToInsert[idx].correct_option_id,
      explanation: questionsToInsert[idx].explanation || '',
    }));

    const {error: kErr} = await client.from('quiz_answer_keys').insert(keyRows);
    if (kErr) {
      throw new Error(formatSupabaseError(kErr, 'Failed to save quiz answer keys.'));
    }

    onProgress?.(100, 'Import completed.');
    return {quizId: targetQuizId, insertedCount: insertedQs.length, error: null};
  } catch (err) {
    // Explicit rollback on partial failure so no orphaned quiz or keyless questions remain.
    try {
      if (createdQuizId) {
        await client.from('quizzes').delete().eq('id', createdQuizId);
      } else if (insertedQuestionIds.length > 0) {
        await client.from('questions').delete().in('id', insertedQuestionIds);
      }
    } catch {
      // Best-effort cleanup.
    }
    return {
      quizId: null,
      insertedCount: 0,
      error: err?.message || 'Import failed and all partial changes were rolled back.',
    };
  }
}

export async function commitAdminQuestionImport({
  mode,
  quizId,
  newQuiz,
  rows,
  skipDuplicates = true,
  existingQuestionTexts = [],
  onProgress,
}) {
  if (importInFlight) {
    return {
      summary: null,
      error: 'An import is already in progress. Please wait for it to finish.',
    };
  }

  importInFlight = true;
  try {
    onProgress?.(5, 'Validating questions before import...');

    if (mode !== 'new' && mode !== 'existing') {
      return {summary: null, error: 'Select whether to create a new quiz or add to an existing quiz.'};
    }

    if (mode === 'new') {
      const title = sanitizeCellText(newQuiz?.title, 140);
      if (title.length < 3) {
        return {summary: null, error: 'New quiz title must be at least 3 characters.'};
      }
    } else if (!quizId) {
      return {summary: null, error: 'Please select an existing quiz to import questions into.'};
    }

    const validation = validateImportedRows(rows, existingQuestionTexts);
    const validRows = validation.rows.filter((r) => r.isValid);
    const excludedInvalid = validation.summary.invalidCount;

    if (validRows.length === 0) {
      return {
        summary: null,
        error: 'There are no valid questions to import. Fix validation errors in the preview table first.',
      };
    }

    let skippedDuplicates = 0;
    const rowsToImport = [];
    const seen = new Set(
      (Array.isArray(existingQuestionTexts) ? existingQuestionTexts : [])
        .map((t) => normalizeQuestionKey(t))
        .filter(Boolean),
    );

    for (const row of validRows) {
      const key = normalizeQuestionKey(row.question);
      const isDup = Boolean(key && seen.has(key));
      if (isDup && skipDuplicates) {
        skippedDuplicates += 1;
        continue;
      }
      if (key) seen.add(key);
      rowsToImport.push(row);
    }

    if (rowsToImport.length === 0) {
      return {
        summary: null,
        error: 'All valid questions were detected as duplicates. Uncheck "Skip duplicates" or edit the questions.',
      };
    }

    const rpcQuestions = rowsToImport.map(toRpcQuestionPayload);

    // Preview mode (Supabase not configured)
    if (!isSupabaseConfigured()) {
      onProgress?.(100, 'Preview mode import simulated.');
      return {
        summary: {
          quizId: mode === 'existing' ? quizId : `preview-quiz-${Date.now()}`,
          quizTitle: mode === 'new' ? sanitizeCellText(newQuiz.title, 140) : newQuiz?.existingTitle || 'Selected Quiz',
          importedCount: rpcQuestions.length,
          skippedDuplicates,
          excludedInvalid,
          usedRpc: false,
          previewMode: true,
        },
        error: null,
      };
    }

    onProgress?.(15, 'Verifying Administrator permissions...');
    const {user, profile, error: authErr} = await getCurrentProfile();
    if (authErr || !user) {
      return {summary: null, error: authErr || 'Please sign in as an Administrator to import questions.'};
    }
    if (!isAdminUser(user, profile)) {
      return {summary: null, error: 'Access Denied: Only Administrators can import questions.'};
    }

    const client = getSupabaseClient();
    if (!client) {
      return {summary: null, error: 'Supabase client is unavailable.'};
    }

    onProgress?.(40, `Saving ${rpcQuestions.length} validated questions atomically...`);

    const rpcParams = {
      p_mode: mode,
      p_quiz_id: mode === 'existing' ? quizId : null,
      p_new_quiz:
        mode === 'new'
          ? {
              title: sanitizeCellText(newQuiz.title, 140),
              description: sanitizeCellText(newQuiz.description, 600),
              category_id: newQuiz.categoryId || null,
              language: newQuiz.language || 'en',
              visibility: newQuiz.visibility || 'public',
              status: newQuiz.status || 'published',
            }
          : {},
      p_questions: rpcQuestions,
      p_skip_duplicates: Boolean(skipDuplicates),
    };

    const {data: rpcData, error: rpcErr} = await client.rpc('admin_import_questions_rpc', rpcParams);

    if (!rpcErr && rpcData) {
      const result = Array.isArray(rpcData) ? rpcData[0] : rpcData;
      onProgress?.(100, 'Import completed atomically.');
      return {
        summary: {
          quizId: result.quizId || result.quiz_id,
          quizTitle:
            result.quizTitle ||
            (mode === 'new' ? sanitizeCellText(newQuiz.title, 140) : newQuiz?.existingTitle || 'Existing Quiz'),
          importedCount: Number(result.importedCount ?? result.inserted_count ?? rpcQuestions.length),
          skippedDuplicates: skippedDuplicates + Number(result.skippedDuplicates ?? result.skipped_count ?? 0),
          excludedInvalid,
          usedRpc: true,
          previewMode: false,
        },
        error: null,
      };
    }

    const rpcMsg = String(rpcErr?.message || '').toLowerCase();
    const rpcMissing =
      rpcMsg.includes('could not find the function') ||
      rpcMsg.includes('admin_import_questions_rpc') && rpcMsg.includes('does not exist') ||
      String(rpcErr?.code || '') === '42883' ||
      String(rpcErr?.code || '') === 'PGRST202';

    if (!rpcMissing) {
      return {
        summary: null,
        error: formatSupabaseError(rpcErr, 'Atomic import failed. No partial changes were saved.'),
      };
    }

    // Safe authenticated admin fallback when SQL migration 0004 has not been applied yet.
    const fallbackResult = await fallbackRlsImport({
      client,
      userId: user.id,
      mode,
      quizId,
      newQuiz,
      questionsToInsert: rpcQuestions,
      onProgress,
    });

    if (fallbackResult.error) {
      return {summary: null, error: fallbackResult.error};
    }

    return {
      summary: {
        quizId: fallbackResult.quizId,
        quizTitle: mode === 'new' ? sanitizeCellText(newQuiz.title, 140) : newQuiz?.existingTitle || 'Existing Quiz',
        importedCount: fallbackResult.insertedCount,
        skippedDuplicates,
        excludedInvalid,
        usedRpc: false,
        migrationHint: true,
        previewMode: false,
      },
      error: null,
    };
  } finally {
    importInFlight = false;
  }
}
