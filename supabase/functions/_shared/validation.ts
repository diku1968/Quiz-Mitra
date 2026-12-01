export const ALLOWED_LANGUAGES = new Set(['en', 'hi', 'gu']);
export const ALLOWED_VISIBILITIES = new Set(['public', 'private']);
export const ALLOWED_TIMERS = new Set([5, 10, 20, 30, 60, 90]);
export const ALLOWED_POINTS = new Set([500, 1000, 1500, 2000]);
export const MAX_QUESTIONS_PER_QUIZ = 50;

export interface SanitizedOption {
  id: string;
  text: string;
}

export interface SanitizedQuestion {
  position: number;
  question_text: string;
  image_url: string | null;
  options: SanitizedOption[];
  timer_seconds: number;
  points: number;
  correct_option_id: string;
  explanation: string;
}

export interface SanitizedQuizPayload {
  quizId: string | null;
  title: string;
  description: string;
  category_id: string | null;
  language: 'en' | 'hi' | 'gu';
  cover_image_url: string | null;
  visibility: 'public' | 'private';
  status: 'draft' | 'published';
  questions: SanitizedQuestion[];
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isValidUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_REGEX.test(value.trim());
}

export function sanitizeImageUrl(raw: unknown): {valid: boolean; value: string | null} {
  if (raw === null || raw === undefined || raw === '') {
    return {valid: true, value: null};
  }
  if (typeof raw !== 'string') {
    return {valid: false, value: null};
  }
  const trimmed = raw.trim();
  if (!trimmed) return {valid: true, value: null};
  if (trimmed.length > 500) return {valid: false, value: null};
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') {
      return {valid: false, value: null};
    }
    return {valid: true, value: parsed.toString()};
  } catch {
    return {valid: false, value: null};
  }
}

export function validateQuizPayload(
  input: unknown,
): {data: SanitizedQuizPayload | null; errors: string[]} {
  const errors: string[] = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return {data: null, errors: ['Request payload must be a JSON object.']};
  }

  const raw = input as Record<string, unknown>;
  const quizId = raw.quizId ? String(raw.quizId).trim() : null;
  if (quizId && !isValidUuid(quizId)) {
    errors.push('Invalid quizId format.');
  }

  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  if (title.length < 3 || title.length > 140) {
    errors.push('Quiz title must be between 3 and 140 characters.');
  }

  const description = typeof raw.description === 'string' ? raw.description.trim() : '';
  if (description.length > 600) {
    errors.push('Description must be 600 characters or fewer.');
  }

  const categoryId = raw.category_id ? String(raw.category_id).trim() : null;
  if (categoryId && !isValidUuid(categoryId)) {
    errors.push('Invalid category identifier.');
  }

  const language = typeof raw.language === 'string' ? raw.language.trim() : 'en';
  if (!ALLOWED_LANGUAGES.has(language)) {
    errors.push('Language must be English (en), Hindi (hi), or Gujarati (gu).');
  }

  const visibility = typeof raw.visibility === 'string' ? raw.visibility.trim() : 'public';
  if (!ALLOWED_VISIBILITIES.has(visibility)) {
    errors.push('Visibility must be public or private.');
  }

  const status = raw.status === 'published' ? 'published' : 'draft';

  const coverCheck = sanitizeImageUrl(raw.cover_image_url);
  if (!coverCheck.valid) {
    errors.push('Cover image must be a valid HTTPS URL.');
  }

  if (!Array.isArray(raw.questions) || raw.questions.length < 1) {
    errors.push('A quiz must include at least 1 question.');
  } else if (raw.questions.length > MAX_QUESTIONS_PER_QUIZ) {
    errors.push(`A quiz may include at most ${MAX_QUESTIONS_PER_QUIZ} questions.`);
  }

  const sanitizedQuestions: SanitizedQuestion[] = [];
  if (Array.isArray(raw.questions)) {
    raw.questions.forEach((item, index) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        errors.push(`Question ${index + 1} is invalid.`);
        return;
      }
      const q = item as Record<string, unknown>;
      const qText = typeof q.question_text === 'string' ? q.question_text.trim() : '';
      if (qText.length < 2 || qText.length > 500) {
        errors.push(`Question ${index + 1} text must be between 2 and 500 characters.`);
      }

      const timer = Number(q.timer_seconds);
      if (!ALLOWED_TIMERS.has(timer)) {
        errors.push(`Question ${index + 1} timer must be 5, 10, 20, 30, 60, or 90 seconds.`);
      }

      const points = Number(q.points);
      if (!ALLOWED_POINTS.has(points)) {
        errors.push(`Question ${index + 1} points must be 500, 1000, 1500, or 2000.`);
      }

      const imgCheck = sanitizeImageUrl(q.image_url);
      if (!imgCheck.valid) {
        errors.push(`Question ${index + 1} image must be a valid HTTPS URL.`);
      }

      const rawOptions = Array.isArray(q.options) ? q.options : [];
      if (rawOptions.length < 2 || rawOptions.length > 4) {
        errors.push(`Question ${index + 1} must have between 2 and 4 answer options.`);
      }

      const options: SanitizedOption[] = [];
      const optionIds = new Set<string>();
      rawOptions.forEach((opt, optIndex) => {
        const expectedId = String.fromCharCode(97 + optIndex);
        let text = '';
        let optId = expectedId;
        if (typeof opt === 'string') {
          text = opt.trim();
        } else if (opt && typeof opt === 'object') {
          const obj = opt as Record<string, unknown>;
          text = typeof obj.text === 'string' ? obj.text.trim() : '';
          if (typeof obj.id === 'string' && /^[a-d]$/.test(obj.id.trim())) {
            optId = obj.id.trim();
          }
        }
        if (text.length < 1 || text.length > 140) {
          errors.push(`Question ${index + 1}, Option ${optIndex + 1} must be 1–140 characters.`);
        }
        if (optionIds.has(optId)) {
          optId = expectedId;
        }
        optionIds.add(optId);
        options.push({id: optId, text});
      });

      const correctId = typeof q.correct_option_id === 'string' ? q.correct_option_id.trim() : '';
      if (!optionIds.has(correctId)) {
        errors.push(`Question ${index + 1} must select a valid correct answer option.`);
      }

      const explanation = typeof q.explanation === 'string' ? q.explanation.trim() : '';
      if (explanation.length > 500) {
        errors.push(`Question ${index + 1} explanation must be 500 characters or fewer.`);
      }

      sanitizedQuestions.push({
        position: index,
        question_text: qText,
        image_url: imgCheck.value,
        options,
        timer_seconds: timer,
        points,
        correct_option_id: correctId,
        explanation,
      });
    });
  }

  if (errors.length > 0) {
    return {data: null, errors};
  }

  return {
    data: {
      quizId,
      title,
      description,
      category_id: categoryId,
      language: language as 'en' | 'hi' | 'gu',
      cover_image_url: coverCheck.value,
      visibility: visibility as 'public' | 'private',
      status,
      questions: sanitizedQuestions,
    },
    errors: [],
  };
}
