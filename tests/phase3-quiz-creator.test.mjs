import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  canUserModifyQuiz,
  partitionQuestionsAndAnswerKeys,
  validateQuizInput,
} from '../js/core/quiz-validation.js';

function makeValidQuiz(overrides = {}) {
  return {
    title: 'Solar System & Space Exploration',
    description: 'Multilingual science quiz.',
    language: 'en',
    visibility: 'public',
    cover_image_url: 'https://example.supabase.co/storage/v1/object/public/quiz-media/u1/cover.webp',
    questions: [
      {
        question_text: 'Which planet has the most confirmed moons?',
        image_url: null,
        timer_seconds: 20,
        points: 1000,
        options: [
          {id: 'a', text: 'Jupiter'},
          {id: 'b', text: 'Saturn'},
          {id: 'c', text: 'Uranus'},
        ],
        correct_option_id: 'b',
        explanation: 'Saturn leads with over 140 confirmed moons.',
      },
    ],
    ...overrides,
  };
}

test('accepts valid quizzes in English, Hindi, and Gujarati', () => {
  for (const lang of ['en', 'hi', 'gu']) {
    const res = validateQuizInput(
      makeValidQuiz({
        language: lang,
        title: lang === 'hi' ? 'भारतीय विरासत प्रश्नोत्तरी' : lang === 'gu' ? 'ગણિત અને તર્ક' : 'Science Quiz',
      }),
    );
    assert.equal(res.valid, true, `Expected language ${lang} to pass: ${res.errors.join(', ')}`);
  }
});

test('rejects invalid timers, points, option counts, and missing correct answer', () => {
  const badTimer = validateQuizInput(
    makeValidQuiz({
      questions: [{...makeValidQuiz().questions[0], timer_seconds: 45}],
    }),
  );
  assert.equal(badTimer.valid, false);

  const badPoints = validateQuizInput(
    makeValidQuiz({
      questions: [{...makeValidQuiz().questions[0], points: 9999}],
    }),
  );
  assert.equal(badPoints.valid, false);

  const tooFewOptions = validateQuizInput(
    makeValidQuiz({
      questions: [{...makeValidQuiz().questions[0], options: [{id: 'a', text: 'Only One'}], correct_option_id: 'a'}],
    }),
  );
  assert.equal(tooFewOptions.valid, false);

  const badCorrect = validateQuizInput(
    makeValidQuiz({
      questions: [{...makeValidQuiz().questions[0], correct_option_id: 'd'}],
    }),
  );
  assert.equal(badCorrect.valid, false);
});

test('rejects non-HTTPS or javascript: image URLs', () => {
  const jsCover = validateQuizInput(makeValidQuiz({cover_image_url: 'javascript:alert(1)'}));
  assert.equal(jsCover.valid, false);

  const dataImg = validateQuizInput(
    makeValidQuiz({
      questions: [{...makeValidQuiz().questions[0], image_url: 'data:text/html,<script>alert(1)</script>'}],
    }),
  );
  assert.equal(dataImg.valid, false);
});

test('partitions player-readable questions strictly apart from isolated answer keys', () => {
  const {publicQuestions, answerKeys} = partitionQuestionsAndAnswerKeys(makeValidQuiz().questions);
  assert.equal(publicQuestions.length, 1);
  assert.equal(answerKeys.length, 1);
  assert.equal('correct_option_id' in publicQuestions[0], false);
  assert.equal('explanation' in publicQuestions[0], false);
  assert.equal(answerKeys[0].correct_option_id, 'b');
});

test('enforces owner-or-admin edit permissions and blocks non-owners', () => {
  assert.equal(canUserModifyQuiz({actorUserId: 'u-1', actorRole: 'user', quizOwnerId: 'u-1'}), true);
  assert.equal(canUserModifyQuiz({actorUserId: 'u-2', actorRole: 'user', quizOwnerId: 'u-1'}), false);
  assert.equal(canUserModifyQuiz({actorUserId: 'admin-1', actorRole: 'admin', quizOwnerId: 'u-1'}), true);
  assert.equal(canUserModifyQuiz({actorUserId: '', actorRole: 'user', quizOwnerId: 'u-1'}), false);
});

test('verifies RLS policy and Edge Functions enforce answer-key isolation and owner/admin checks', () => {
  const rlsSql = fs.readFileSync('supabase/migrations/202611290002_rls_and_storage.sql', 'utf8');
  assert.match(rlsSql, /alter table public\.quiz_answer_keys enable row level security/i);
  assert.match(rlsSql, /answer_keys_select_owner_or_admin[^;]*to authenticated/i);
  assert.doesNotMatch(rlsSql, /on public\.quiz_answer_keys[^;]*to anon/i);

  const createFn = fs.readFileSync('supabase/functions/create-quiz/index.ts', 'utf8');
  assert.match(createFn, /existing\.owner_id !== auth\.userId && auth\.role !== 'admin'/);
  assert.match(createFn, /from\('quiz_answer_keys'\)\.insert/);

  const publishFn = fs.readFileSync('supabase/functions/publish-quiz/index.ts', 'utf8');
  assert.match(publishFn, /quiz\.owner_id !== auth\.userId && auth\.role !== 'admin'/);
  assert.match(publishFn, /from\('quiz_answer_keys'\)/);
});
