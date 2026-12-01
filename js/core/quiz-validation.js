import {CONFIG} from './config.js';

const ALLOWED_LANGUAGES = new Set(CONFIG.LANGUAGES.map((l) => l.code));
const ALLOWED_TIMERS = new Set(CONFIG.TIMER_OPTIONS);
const ALLOWED_POINTS = new Set(CONFIG.POINTS_OPTIONS);
const ALLOWED_VISIBILITIES = new Set(['public', 'private']);

export function isSafeHttpsUrl(value) {
  if (!value) return true;
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function validateQuizInput(quiz) {
  const errors = [];
  if (!quiz || typeof quiz !== 'object') {
    return {valid: false, errors: ['Quiz payload is missing.']};
  }

  const title = String(quiz.title || '').trim();
  if (title.length < 3 || title.length > 140) {
    errors.push('Quiz title must be between 3 and 140 characters.');
  }

  const description = String(quiz.description || '').trim();
  if (description.length > 600) {
    errors.push('Quiz description must be 600 characters or fewer.');
  }

  if (!ALLOWED_LANGUAGES.has(quiz.language)) {
    errors.push('Select a supported language: English, Hindi, or Gujarati.');
  }

  if (!ALLOWED_VISIBILITIES.has(quiz.visibility)) {
    errors.push('Visibility must be Public or Private.');
  }

  if (!isSafeHttpsUrl(quiz.cover_image_url)) {
    errors.push('Cover image URL must use HTTPS.');
  }

  const questions = Array.isArray(quiz.questions) ? quiz.questions : [];
  if (questions.length < 1) {
    errors.push('Add at least 1 question before saving.');
  } else if (questions.length > 50) {
    errors.push('A quiz can contain at most 50 questions.');
  }

  questions.forEach((q, idx) => {
    const num = idx + 1;
    const text = String(q.question_text || '').trim();
    if (text.length < 2 || text.length > 500) {
      errors.push(`Question ${num} text must be between 2 and 500 characters.`);
    }
    if (!ALLOWED_TIMERS.has(Number(q.timer_seconds))) {
      errors.push(`Question ${num} timer must be one of 5, 10, 20, 30, 60, or 90 seconds.`);
    }
    if (!ALLOWED_POINTS.has(Number(q.points))) {
      errors.push(`Question ${num} points must be 500, 1000, 1500, or 2000.`);
    }
    if (!isSafeHttpsUrl(q.image_url)) {
      errors.push(`Question ${num} image URL must use HTTPS.`);
    }

    const options = Array.isArray(q.options) ? q.options : [];
    if (options.length < 2 || options.length > 4) {
      errors.push(`Question ${num} must have between 2 and 4 answer options.`);
    }
    const ids = new Set();
    options.forEach((opt, optIdx) => {
      const optText = typeof opt === 'string' ? opt.trim() : String(opt?.text || '').trim();
      const optId = typeof opt === 'object' && opt?.id ? String(opt.id) : String.fromCharCode(97 + optIdx);
      ids.add(optId);
      if (optText.length < 1 || optText.length > 140) {
        errors.push(`Question ${num}, Option ${String.fromCharCode(65 + optIdx)} must be 1–140 characters.`);
      }
    });

    if (!ids.has(String(q.correct_option_id || ''))) {
      errors.push(`Question ${num} must have a valid correct answer selected.`);
    }

    const explanation = String(q.explanation || '').trim();
    if (explanation.length > 500) {
      errors.push(`Question ${num} explanation must be 500 characters or fewer.`);
    }
  });

  return {valid: errors.length === 0, errors};
}

/**
 * Splits a validated quiz into player-safe question records and isolated answer keys,
 * ensuring answer keys never mix into player-readable question tables.
 */
export function partitionQuestionsAndAnswerKeys(questions) {
  const publicQuestions = [];
  const answerKeys = [];

  questions.forEach((q, position) => {
    const options = q.options.map((opt, idx) => ({
      id: typeof opt === 'object' && opt.id ? opt.id : String.fromCharCode(97 + idx),
      text: (typeof opt === 'string' ? opt : opt.text).trim(),
    }));
    publicQuestions.push({
      position,
      question_text: q.question_text.trim(),
      image_url: q.image_url || null,
      options,
      timer_seconds: Number(q.timer_seconds),
      points: Number(q.points),
    });
    answerKeys.push({
      position,
      correct_option_id: q.correct_option_id,
      explanation: (q.explanation || '').trim(),
    });
  });

  return {publicQuestions, answerKeys};
}

export function canUserModifyQuiz({actorUserId, actorRole, quizOwnerId}) {
  if (!actorUserId || !quizOwnerId) return false;
  return actorRole === 'admin' || actorUserId === quizOwnerId;
}
