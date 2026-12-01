import {getCurrentProfile, isAuthAvailable} from '../core/auth-service.js';
import {CONFIG} from '../core/config.js';
import {$, clear, el, getQueryParam, safeImageUrl} from '../core/dom.js';
import {uploadQuizImage, validateAndCompressImage} from '../core/image-utils.js';
import {fetchCategories, fetchQuizForEditor, saveQuiz, setQuizStatus} from '../core/quiz-service.js';
import {canUserModifyQuiz, validateQuizInput} from '../core/quiz-validation.js';
import {getSupabaseClient} from '../core/supabase-client.js';
import {createAnswerTile, mountAppShell, showToast} from '../core/ui.js';
import {MOCK_CATEGORIES} from '../data/mock-data.js';

mountAppShell({activePage: 'create-quiz'});

const editQuizId = getQueryParam('edit');
let activeUser = null;
let activeProfile = null;
let currentQuizId = null;
let currentCoverUrl = '';
let loadedCategories = [...MOCK_CATEGORIES];

const categorySelect = $('#quiz-category');
const titleInput = $('#quiz-title');
const descInput = $('#quiz-description');
const langSelect = $('#quiz-language');
const visSelect = $('#quiz-visibility');
const listContainer = $('#questions-editor-list');
const alertBox = $('#creator-alert');
const coverInput = $('#quiz-cover-file');
const coverStatus = $('#cover-file-status');
const coverPreviewWrap = $('#cover-preview-wrap');
const previewModal = $('#preview-modal');
const previewContent = $('#preview-modal-content');
const saveDraftBtn = $('#save-draft-btn');
const publishBtn = $('#publish-quiz-btn');

const importJsonBtn = $('#import-json-btn');
const importModal = $('#import-json-modal');
const closeImportModalBtn = $('#close-import-modal');
const importSampleBtn = $('#import-sample-btn');
const importJsonInput = $('#import-json-input');
const importDirectSaveCheckbox = $('#import-direct-save-checkbox');
const importFormOnlyBtn = $('#import-form-only-btn');
const importSaveDbBtn = $('#import-save-db-btn');
const importAlertBox = $('#import-json-alert');
const importSuccessActions = $('#import-json-success-actions');

let questions = [
  {
    id: crypto.randomUUID ? crypto.randomUUID() : 'q-init-1',
    text: 'Which planet is known as the Red Planet?',
    imageUrl: '',
    timerSeconds: 20,
    points: 1000,
    explanation: 'Iron oxide dust on Mars gives its surface a distinctive reddish appearance.',
    correctIndex: 1,
    options: ['Venus', 'Mars', 'Jupiter', 'Mercury'],
  },
];

function showCreatorAlert(msg, type = 'info') {
  if (!alertBox) return;
  alertBox.className = `form-alert is-${type}`;
  alertBox.textContent = msg;
  alertBox.classList.remove('hidden');
}

function renderCoverPreview() {
  if (!coverPreviewWrap) return;
  clear(coverPreviewWrap);
  const safeCover = safeImageUrl(currentCoverUrl);
  if (!safeCover) {
    coverPreviewWrap.classList.add('hidden');
    return;
  }
  coverPreviewWrap.classList.remove('hidden');
  coverPreviewWrap.append(
    el('img', {
      src: safeCover,
      alt: 'Quiz cover preview',
      className: 'cover-preview-img',
      referrerPolicy: 'no-referrer',
    }),
    el('button', {
      type: 'button',
      className: 'btn btn-ghost btn-sm',
      text: 'Remove Cover',
      onClick: () => {
        currentCoverUrl = '';
        if (coverInput) coverInput.value = '';
        if (coverStatus) {
          coverStatus.className = 'field-hint';
          coverStatus.textContent = 'JPEG, PNG, or WebP. Automatically compressed to <= 300 KB.';
        }
        renderCoverPreview();
      },
    }),
  );
}

function populateCategories(categories, selectedId = '') {
  loadedCategories = Array.isArray(categories) && categories.length > 0 ? categories : [...MOCK_CATEGORIES];
  if (!categorySelect) return;
  clear(categorySelect);
  for (const cat of loadedCategories) {
    categorySelect.appendChild(
      el('option', {
        value: cat.id,
        text: cat.name,
        selected: selectedId && cat.id === selectedId,
      }),
    );
  }
}

function buildQuizPayload(status) {
  return {
    quizId: currentQuizId || null,
    title: (titleInput?.value || '').trim(),
    description: (descInput?.value || '').trim(),
    category_id: categorySelect?.value || null,
    language: langSelect?.value || 'en',
    cover_image_url: currentCoverUrl || null,
    visibility: visSelect?.value || 'public',
    status,
    questions: questions.map((q) => ({
      question_text: (q.text || '').trim(),
      image_url: q.imageUrl || null,
      timer_seconds: Number(q.timerSeconds),
      points: Number(q.points),
      options: q.options.map((text, idx) => ({
        id: String.fromCharCode(97 + idx),
        text: String(text || '').trim(),
      })),
      correct_option_id: String.fromCharCode(97 + q.correctIndex),
      explanation: (q.explanation || '').trim(),
    })),
  };
}

function renderQuestions() {
  if (!listContainer) return;
  clear(listContainer);

  questions.forEach((q, qIdx) => {
    const optionsWrap = el('div', {className: 'stack-sm'});
    q.options.forEach((optText, optIdx) => {
      const radio = el('input', {
        type: 'radio',
        name: `correct-${q.id}`,
        checked: q.correctIndex === optIdx,
        'aria-label': `Mark option ${String.fromCharCode(65 + optIdx)} as correct`,
        onChange: () => {
          q.correctIndex = optIdx;
        },
      });
      const input = el('input', {
        type: 'text',
        className: 'input',
        value: optText,
        maxlength: '140',
        placeholder: `Option ${String.fromCharCode(65 + optIdx)}`,
        onInput: (e) => {
          q.options[optIdx] = e.target.value;
        },
      });
      const removeOptBtn = el('button', {
        type: 'button',
        className: 'btn btn-ghost btn-sm',
        text: 'Remove',
        disabled: q.options.length <= 2,
        onClick: () => {
          if (q.options.length <= 2) return;
          q.options.splice(optIdx, 1);
          if (q.correctIndex >= q.options.length) q.correctIndex = 0;
          renderQuestions();
        },
      });
      optionsWrap.appendChild(el('div', {className: 'option-editor-row'}, [radio, input, removeOptBtn]));
    });

    const timerSelect = el(
      'select',
      {
        className: 'select',
        'aria-label': `Timer for question ${qIdx + 1}`,
        onChange: (e) => {
          q.timerSeconds = Number(e.target.value);
        },
      },
      CONFIG.TIMER_OPTIONS.map((sec) =>
        el('option', {value: String(sec), text: `${sec} seconds`, selected: q.timerSeconds === sec}),
      ),
    );

    const pointsSelect = el(
      'select',
      {
        className: 'select',
        'aria-label': `Points for question ${qIdx + 1}`,
        onChange: (e) => {
          q.points = Number(e.target.value);
        },
      },
      CONFIG.POINTS_OPTIONS.map((pts) =>
        el('option', {value: String(pts), text: `${pts} pts`, selected: q.points === pts}),
      ),
    );

    const qImageStatus = el('span', {
      className: 'field-hint',
      text: q.imageUrl ? 'Question image attached.' : 'Optional image (compressed <= 300 KB).',
    });

    const qImageInput = el('input', {
      type: 'file',
      className: 'input',
      accept: 'image/jpeg,image/png,image/webp',
      'aria-label': `Upload image for question ${qIdx + 1}`,
      onChange: async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        qImageStatus.textContent = 'Compressing image...';
        if (isAuthAvailable() && activeUser) {
          const uploaded = await uploadQuizImage(file, activeUser.id, 'questions');
          if (uploaded.error || !uploaded.url) {
            qImageStatus.textContent = uploaded.error || 'Upload failed.';
            qImageStatus.className = 'field-error';
            e.target.value = '';
            return;
          }
          q.imageUrl = uploaded.url;
          qImageStatus.className = 'field-hint';
          qImageStatus.textContent = `Uploaded (${Math.round((uploaded.sizeBytes || 0) / 1024)} KB).`;
          renderQuestions();
        } else {
          const check = await validateAndCompressImage(file);
          if (check.error) {
            qImageStatus.textContent = check.error;
            qImageStatus.className = 'field-error';
            e.target.value = '';
            return;
          }
          qImageStatus.className = 'field-hint';
          qImageStatus.textContent = `Compressed locally to ${Math.round((check.sizeBytes || 0) / 1024)} KB. Configure Supabase to upload.`;
        }
      },
    });

    const safeQImg = safeImageUrl(q.imageUrl);
    const qImgPreview = safeQImg
      ? el('div', {className: 'cluster'}, [
          el('img', {
            src: safeQImg,
            alt: `Question ${qIdx + 1} illustration`,
            referrerPolicy: 'no-referrer',
            style: 'height: 64px; width: 96px; object-fit: cover; border-radius: 6px; border: 1px solid var(--border-hairline);',
          }),
          el('button', {
            type: 'button',
            className: 'btn btn-ghost btn-sm',
            text: 'Remove Image',
            onClick: () => {
              q.imageUrl = '';
              renderQuestions();
            },
          }),
        ])
      : null;

    const card = el('article', {className: 'question-item-card'}, [
      el('div', {className: 'between'}, [
        el('h3', {text: `Question ${qIdx + 1}`}),
        el('div', {className: 'cluster'}, [
          el('button', {
            type: 'button',
            className: 'btn btn-ghost btn-sm',
            text: 'Move Up',
            disabled: qIdx === 0,
            onClick: () => {
              [questions[qIdx - 1], questions[qIdx]] = [questions[qIdx], questions[qIdx - 1]];
              renderQuestions();
            },
          }),
          el('button', {
            type: 'button',
            className: 'btn btn-ghost btn-sm',
            text: 'Move Down',
            disabled: qIdx === questions.length - 1,
            onClick: () => {
              [questions[qIdx + 1], questions[qIdx]] = [questions[qIdx], questions[qIdx + 1]];
              renderQuestions();
            },
          }),
          el('button', {
            type: 'button',
            className: 'btn btn-secondary btn-sm',
            text: 'Duplicate',
            onClick: () => {
              questions.splice(qIdx + 1, 0, {
                ...q,
                id: `q-${Date.now()}-${Math.random()}`,
                options: [...q.options],
              });
              renderQuestions();
              showToast('Question duplicated.');
            },
          }),
          el('button', {
            type: 'button',
            className: 'btn btn-ghost btn-sm',
            text: 'Delete',
            disabled: questions.length <= 1,
            onClick: () => {
              if (questions.length <= 1) return;
              questions.splice(qIdx, 1);
              renderQuestions();
            },
          }),
        ]),
      ]),
      el('div', {className: 'form-group'}, [
        el('label', {className: 'form-label', text: 'Question Text'}),
        el(
          'textarea',
          {
            className: 'textarea',
            maxlength: '500',
            placeholder: 'Write your question in English, Hindi, or Gujarati...',
            onInput: (e) => {
              q.text = e.target.value;
            },
          },
          q.text,
        ),
      ]),
      el('div', {className: 'form-group'}, [
        el('label', {className: 'form-label', text: 'Question Image (Optional)'}),
        qImageInput,
        qImageStatus,
        qImgPreview,
      ]),
      el('div', {className: 'grid-2'}, [
        el('div', {className: 'form-group'}, [el('label', {className: 'form-label', text: 'Timer Duration'}), timerSelect]),
        el('div', {className: 'form-group'}, [el('label', {className: 'form-label', text: 'Points'}), pointsSelect]),
      ]),
      el('div', {className: 'form-group'}, [
        el('div', {className: 'between'}, [
          el('span', {className: 'form-label', text: 'Answer Options (select radio for correct answer)'}),
          el('button', {
            type: 'button',
            className: 'btn btn-secondary btn-sm',
            text: 'Add Option',
            disabled: q.options.length >= 4,
            onClick: () => {
              if (q.options.length >= 4) return;
              q.options.push('');
              renderQuestions();
            },
          }),
        ]),
        optionsWrap,
      ]),
      el('div', {className: 'form-group'}, [
        el('label', {className: 'form-label', text: 'Explanation (stored securely in isolated answer keys)'}),
        el('input', {
          type: 'text',
          className: 'input',
          value: q.explanation,
          maxlength: '500',
          placeholder: 'Short educational explanation shown only after reveal...',
          onInput: (e) => {
            q.explanation = e.target.value;
          },
        }),
      ]),
    ]);
    listContainer.appendChild(card);
  });
}

async function handleSave(targetStatus) {
  const payload = buildQuizPayload(targetStatus);
  const check = validateQuizInput(payload);
  if (!check.valid) {
    showCreatorAlert(check.errors[0], 'error');
    return;
  }

  if (!isAuthAvailable()) {
    showCreatorAlert(
      'Quiz passed client validation. Configure VITE_SUPABASE_URL & VITE_SUPABASE_PUBLISHABLE_KEY and deploy the create-quiz & publish-quiz Edge Functions to persist to Supabase.',
      'info',
    );
    return;
  }

  if (!activeUser) {
    window.location.href = './login.html';
    return;
  }

  if (saveDraftBtn) saveDraftBtn.disabled = true;
  if (publishBtn) publishBtn.disabled = true;

  const {quiz: saved, error: saveErr} = await saveQuiz({
    ...payload,
    status: 'draft',
  });

  if (saveErr || !saved) {
    if (saveDraftBtn) saveDraftBtn.disabled = false;
    if (publishBtn) publishBtn.disabled = false;
    showCreatorAlert(saveErr || 'Could not save quiz.', 'error');
    return;
  }

  currentQuizId = saved.id;

  if (targetStatus === 'published') {
    const {error: pubErr} = await setQuizStatus(saved.id, 'publish');
    if (saveDraftBtn) saveDraftBtn.disabled = false;
    if (publishBtn) publishBtn.disabled = false;
    if (pubErr) {
      showCreatorAlert(`Draft saved, but publishing failed: ${pubErr}`, 'error');
      return;
    }
    showCreatorAlert('Quiz published! Answer keys are stored securely apart from player-readable questions.', 'success');
    showToast('Quiz published.', 'success');
    return;
  }

  if (saveDraftBtn) saveDraftBtn.disabled = false;
  if (publishBtn) publishBtn.disabled = false;
  showCreatorAlert('Draft saved securely to Supabase.', 'success');
  showToast('Draft saved.', 'success');
}

$('#add-question-btn')?.addEventListener('click', () => {
  if (questions.length >= 50) {
    showCreatorAlert('A quiz can contain at most 50 questions.', 'error');
    return;
  }
  questions.push({
    id: `q-${Date.now()}`,
    text: '',
    imageUrl: '',
    timerSeconds: 20,
    points: 1000,
    explanation: '',
    correctIndex: 0,
    options: ['', ''],
  });
  renderQuestions();
});

coverInput?.addEventListener('change', async (event) => {
  const file = event.target.files?.[0];
  if (!file || !coverStatus) return;

  coverStatus.className = 'field-hint';
  coverStatus.textContent = 'Validating and compressing cover image...';

  if (isAuthAvailable() && activeUser) {
    const uploaded = await uploadQuizImage(file, activeUser.id, 'covers');
    if (uploaded.error || !uploaded.url) {
      coverStatus.textContent = uploaded.error || 'Cover upload failed.';
      coverStatus.className = 'field-error';
      coverInput.value = '';
      return;
    }
    currentCoverUrl = uploaded.url;
    coverStatus.textContent = `Cover uploaded (${Math.round((uploaded.sizeBytes || 0) / 1024)} KB, <= 300 KB limit).`;
    renderCoverPreview();
    showToast('Cover image uploaded.', 'success');
    return;
  }

  const compressed = await validateAndCompressImage(file);
  if (compressed.error) {
    coverStatus.textContent = compressed.error;
    coverStatus.className = 'field-error';
    coverInput.value = '';
    return;
  }
  coverStatus.textContent = `Compressed locally to ${Math.round((compressed.sizeBytes || 0) / 1024)} KB. Configure Supabase to upload to quiz-media storage.`;
});

saveDraftBtn?.addEventListener('click', () => handleSave('draft'));
publishBtn?.addEventListener('click', () => handleSave('published'));

$('#preview-quiz-btn')?.addEventListener('click', () => {
  if (!previewModal || !previewContent) return;
  clear(previewContent);
  const title = (titleInput?.value || '').trim() || 'Untitled Quiz';
  const desc = (descInput?.value || '').trim();
  previewContent.append(
    el('div', {className: 'stack-sm'}, [
      el('h3', {text: title}),
      desc ? el('p', {className: 'text-secondary', text: desc}) : null,
      el('p', {className: 'meta-line', text: `${questions.length} question(s) · Answer keys hidden in player view`}),
    ]),
    ...questions.map((q, idx) =>
      el('div', {className: 'card stack-md'}, [
        el('div', {className: 'between'}, [
          el('strong', {text: `Q${idx + 1}. ${q.text || '(Empty question)'}`}),
          el('span', {className: 'font-mono text-muted', text: `${q.timerSeconds}s · ${q.points} pts`}),
        ]),
        el(
          'div',
          {className: 'answer-grid'},
          q.options.map((optText, optIdx) =>
            createAnswerTile({
              index: optIdx,
              text: optText || `(Option ${String.fromCharCode(65 + optIdx)})`,
              disabled: true,
              state: optIdx === q.correctIndex ? 'correct' : 'idle',
            }),
          ),
        ),
      ]),
    ),
  );
  previewModal.classList.remove('hidden');
});

$('#close-preview-modal')?.addEventListener('click', () => {
  previewModal?.classList.add('hidden');
});

/* ── Easy Quick Import (JSON) Modal ────────────────────────────────────────── */
const SAMPLE_IMPORT_JSON = {
  title: 'ગુજરાત વારસો અને સંસ્કૃતિ',
  description: 'ગુજરાતના પ્રખ્યાત સ્થળો, વાનગીઓ અને ઇતિહાસ પર આધારિત ઝડપી ક્વિઝ.',
  category: 'History & Culture',
  language: 'Gujarati',
  visibility: 'public',
  cover_image_url: '',
  questions: [
    {
      question_text: 'રાણીની વાવ ગુજરાતના કયા શહેરમાં આવેલી છે?',
      question_image_url: '',
      timer_seconds: 20,
      points: 1000,
      options: ['અમદાવાદ', 'પાટણ', 'વડોદરા', 'સુરત'],
      correct_option_index: 1,
      explanation: 'પાટણની રાણીની વાવ યુનેસ્કો વર્લ્ડ હેરિટેજ સાઈટ છે.',
    },
    {
      question_text: 'એશિયાટિક સિંહોનું એકમાત્ર નિવાસસ્થાન કયું છે?',
      question_image_url: '',
      timer_seconds: 20,
      points: 1000,
      options: ['ગીર રાષ્ટ્રીય ઉદ્યાન', 'વેળાવદર', 'વાંસદા', 'નળ સરોવર'],
      correct_option_index: 0,
      explanation: 'ગીર રાષ્ટ્રીય ઉદ્યાન (જૂનાગઢ) એશિયાટિક સિંહો માટે વિશ્વભરમાં પ્રખ્યાત છે.',
    },
  ],
};

function showImportAlert(msg, type = 'info') {
  if (!importAlertBox) return;
  importAlertBox.className = `form-alert is-${type}`;
  importAlertBox.textContent = msg;
  importAlertBox.classList.remove('hidden');
}

function resetImportFeedback() {
  importAlertBox?.classList.add('hidden');
  if (importSuccessActions) {
    clear(importSuccessActions);
    importSuccessActions.classList.add('hidden');
  }
}

function normalizeLanguageCode(raw) {
  const val = String(raw || '').trim().toLowerCase();
  if (val === 'gu' || val.includes('gujarati') || val.includes('ગુજરાતી')) return 'gu';
  if (val === 'hi' || val.includes('hindi') || val.includes('हिन्दी') || val.includes('हिंदी')) return 'hi';
  return 'en';
}

function snapToAllowedNumber(rawValue, allowedList, fallback) {
  const num = Number(rawValue);
  if (!Number.isFinite(num)) return fallback;
  if (allowedList.includes(num)) return num;
  return allowedList.reduce((best, candidate) =>
    Math.abs(candidate - num) < Math.abs(best - num) ? candidate : best,
  );
}

function matchCategoryId(rawCategory, rawCategoryId) {
  if (rawCategoryId && loadedCategories.some((c) => c.id === rawCategoryId)) {
    return rawCategoryId;
  }
  const needle = String(rawCategory || '').trim().toLowerCase();
  if (!needle) return loadedCategories[0]?.id || null;

  const exact = loadedCategories.find(
    (c) =>
      String(c.id).toLowerCase() === needle ||
      String(c.slug || '').toLowerCase() === needle ||
      String(c.name || '').toLowerCase() === needle,
  );
  if (exact) return exact.id;

  const tokens = needle.split(/[\s/&,-]+/).filter((t) => t.length >= 3);
  const partial = loadedCategories.find((c) => {
    const hay = `${c.name || ''} ${c.slug || ''}`.toLowerCase();
    return tokens.some((tok) => hay.includes(tok));
  });
  return partial ? partial.id : loadedCategories[0]?.id || null;
}

function cleanOptionalHttpsUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed || trimmed.includes('...') || trimmed.toLowerCase().includes('optional')) return '';
  return trimmed;
}

function parseImportedQuizJson(rawText) {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) {
    return {parsed: null, error: 'Please paste a Quiz JSON payload first.'};
  }

  let data;
  try {
    data = JSON.parse(trimmed);
  } catch (err) {
    return {parsed: null, error: `Invalid JSON syntax: ${err.message}`};
  }

  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return {parsed: null, error: 'JSON root must be an object containing title and questions.'};
  }

  const rawQuestions = Array.isArray(data.questions) ? data.questions : [];
  if (rawQuestions.length < 1) {
    return {parsed: null, error: 'JSON must include a "questions" array with at least 1 question.'};
  }

  const normalizedQuestions = [];
  for (let i = 0; i < rawQuestions.length; i += 1) {
    const item = rawQuestions[i] || {};
    const text = String(item.question_text ?? item.text ?? '').trim();
    const rawOptions = Array.isArray(item.options) ? item.options : [];
    const options = rawOptions
      .map((opt) => (typeof opt === 'string' ? opt.trim() : String(opt?.text || '').trim()))
      .filter((opt) => opt.length > 0)
      .slice(0, 4);

    if (options.length < 2) {
      return {parsed: null, error: `Question ${i + 1} must provide between 2 and 4 non-empty options.`};
    }

    let correctIndex = Number(item.correct_option_index);
    if (!Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex >= options.length) {
      const optId = String(item.correct_option_id || '').trim().toLowerCase();
      const letterIdx = optId.length === 1 ? optId.charCodeAt(0) - 97 : -1;
      if (letterIdx >= 0 && letterIdx < options.length) {
        correctIndex = letterIdx;
      } else {
        return {
          parsed: null,
          error: `Question ${i + 1} has an invalid "correct_option_index" (must be 0 to ${options.length - 1}).`,
        };
      }
    }

    normalizedQuestions.push({
      id: crypto.randomUUID ? crypto.randomUUID() : `q-imp-${Date.now()}-${i}`,
      text,
      imageUrl: cleanOptionalHttpsUrl(item.question_image_url ?? item.image_url),
      timerSeconds: snapToAllowedNumber(item.timer_seconds ?? item.timerSeconds, CONFIG.TIMER_OPTIONS, 20),
      points: snapToAllowedNumber(item.points, CONFIG.POINTS_OPTIONS, 1000),
      explanation: String(item.explanation || '').trim(),
      correctIndex,
      options,
    });
  }

  const visibility = String(data.visibility || 'public').trim().toLowerCase() === 'private' ? 'private' : 'public';
  const language = normalizeLanguageCode(data.language);
  const categoryId = matchCategoryId(data.category, data.category_id);
  const coverImageUrl = cleanOptionalHttpsUrl(data.cover_image_url);

  const editorQuiz = {
    title: String(data.title || '').trim(),
    description: String(data.description || '').trim(),
    categoryId,
    language,
    visibility,
    coverImageUrl,
    questions: normalizedQuestions,
  };

  const validationPayload = {
    title: editorQuiz.title,
    description: editorQuiz.description,
    category_id: editorQuiz.categoryId,
    language: editorQuiz.language,
    cover_image_url: editorQuiz.coverImageUrl || null,
    visibility: editorQuiz.visibility,
    status: 'published',
    questions: editorQuiz.questions.map((q) => ({
      question_text: q.text,
      image_url: q.imageUrl || null,
      timer_seconds: q.timerSeconds,
      points: q.points,
      options: q.options.map((text, idx) => ({id: String.fromCharCode(97 + idx), text})),
      correct_option_id: String.fromCharCode(97 + q.correctIndex),
      explanation: q.explanation,
    })),
  };

  const check = validateQuizInput(validationPayload);
  if (!check.valid) {
    return {parsed: null, error: check.errors[0]};
  }

  return {parsed: {editorQuiz, validationPayload}, error: null};
}

function applyImportedQuizToForm(editorQuiz) {
  currentQuizId = null;
  currentCoverUrl = editorQuiz.coverImageUrl || '';
  if (titleInput) titleInput.value = editorQuiz.title;
  if (descInput) descInput.value = editorQuiz.description;
  if (langSelect) langSelect.value = editorQuiz.language;
  if (visSelect) visSelect.value = editorQuiz.visibility;
  if (categorySelect && editorQuiz.categoryId) categorySelect.value = editorQuiz.categoryId;
  if (coverStatus) {
    coverStatus.className = 'field-hint';
    coverStatus.textContent = currentCoverUrl
      ? 'Cover image URL imported from JSON.'
      : 'JPEG, PNG, or WebP. Automatically compressed to <= 300 KB.';
  }
  renderCoverPreview();
  questions = editorQuiz.questions;
  renderQuestions();
}

function syncImportButtonsEmphasis() {
  const directChecked = Boolean(importDirectSaveCheckbox?.checked);
  if (importSaveDbBtn) {
    importSaveDbBtn.className = directChecked ? 'btn btn-primary' : 'btn btn-secondary';
  }
  if (importFormOnlyBtn) {
    importFormOnlyBtn.className = directChecked ? 'btn btn-secondary' : 'btn btn-primary';
  }
}

importDirectSaveCheckbox?.addEventListener('change', syncImportButtonsEmphasis);

importJsonBtn?.addEventListener('click', () => {
  resetImportFeedback();
  syncImportButtonsEmphasis();
  importModal?.classList.remove('hidden');
  importJsonInput?.focus();
});

closeImportModalBtn?.addEventListener('click', () => {
  importModal?.classList.add('hidden');
});

importModal?.addEventListener('click', (event) => {
  if (event.target === importModal) {
    importModal.classList.add('hidden');
  }
});

importSampleBtn?.addEventListener('click', () => {
  if (importJsonInput) {
    importJsonInput.value = JSON.stringify(SAMPLE_IMPORT_JSON, null, 2);
  }
  resetImportFeedback();
});

importFormOnlyBtn?.addEventListener('click', () => {
  resetImportFeedback();
  const {parsed, error} = parseImportedQuizJson(importJsonInput?.value || '');
  if (error || !parsed) {
    showImportAlert(error || 'Could not parse JSON.', 'error');
    return;
  }
  applyImportedQuizToForm(parsed.editorQuiz);
  importModal?.classList.add('hidden');
  showCreatorAlert(
    `Imported "${parsed.editorQuiz.title}" (${parsed.editorQuiz.questions.length} questions) into the editor. Review and click Save Draft or Publish Quiz.`,
    'success',
  );
  showToast('Quiz imported into form!', 'success');
});

importSaveDbBtn?.addEventListener('click', async () => {
  resetImportFeedback();
  const {parsed, error} = parseImportedQuizJson(importJsonInput?.value || '');
  if (error || !parsed) {
    showImportAlert(error || 'Could not parse JSON.', 'error');
    return;
  }

  const client = getSupabaseClient();
  if (!client) {
    showImportAlert('Supabase is not configured yet. Use "Import to Form Only" for local preview.', 'error');
    return;
  }

  const {data: userData, error: userErr} = await client.auth.getUser();
  const authedUser = userData?.user || null;
  if (userErr || !authedUser) {
    showImportAlert('Please login first before saving a quiz to Supabase.', 'error');
    showToast('Please login first.', 'error');
    return;
  }

  activeUser = authedUser;
  applyImportedQuizToForm(parsed.editorQuiz);

  if (importSaveDbBtn) importSaveDbBtn.disabled = true;
  if (importFormOnlyBtn) importFormOnlyBtn.disabled = true;
  showImportAlert('Saving quiz, questions, and isolated answer keys to Supabase...', 'info');

  const {quiz: saved, error: saveErr} = await saveQuiz({
    ...parsed.validationPayload,
    quizId: null,
    status: 'draft',
  });

  if (saveErr || !saved) {
    if (importSaveDbBtn) importSaveDbBtn.disabled = false;
    if (importFormOnlyBtn) importFormOnlyBtn.disabled = false;
    showImportAlert(saveErr || 'Could not save imported quiz to Supabase.', 'error');
    return;
  }

  currentQuizId = saved.id;
  const {error: pubErr} = await setQuizStatus(saved.id, 'publish');

  if (importSaveDbBtn) importSaveDbBtn.disabled = false;
  if (importFormOnlyBtn) importFormOnlyBtn.disabled = false;

  if (pubErr) {
    showImportAlert(`Quiz saved as draft (ID: ${saved.id}), but publishing failed: ${pubErr}`, 'error');
    return;
  }

  const playUrl = `./play.html?quiz=${encodeURIComponent(saved.id)}`;
  showImportAlert(
    `Success! Quiz "${saved.title}" saved & published to Supabase (Quiz ID: ${saved.id}).`,
    'success',
  );
  showCreatorAlert(`Imported & published "${saved.title}" (ID: ${saved.id}).`, 'success');
  showToast('Quiz imported & saved to Supabase!', 'success');

  if (importSuccessActions) {
    clear(importSuccessActions);
    importSuccessActions.append(
      el('a', {href: './dashboard.html', className: 'btn btn-secondary btn-sm', text: 'Go to Dashboard'}),
      el('a', {href: playUrl, className: 'btn btn-primary btn-sm', text: 'Open Play Link'}),
    );
    importSuccessActions.classList.remove('hidden');
  }
});

async function initCreator() {
  if (!isAuthAvailable()) {
    populateCategories(MOCK_CATEGORIES);
    renderQuestions();
    return;
  }

  const {user, profile, error} = await getCurrentProfile();
  if (error) {
    showCreatorAlert(error, 'error');
    return;
  }
  if (!user) {
    window.location.href = './login.html';
    return;
  }
  activeUser = user;
  activeProfile = profile;

  const {categories, error: catErr} = await fetchCategories();
  if (catErr) {
    showCreatorAlert(catErr, 'error');
    populateCategories(MOCK_CATEGORIES);
  } else {
    populateCategories(categories.length > 0 ? categories : MOCK_CATEGORIES);
  }

  if (editQuizId) {
    showCreatorAlert('Loading quiz for editing...', 'info');
    const {quiz, error: loadErr} = await fetchQuizForEditor(editQuizId);
    if (loadErr || !quiz) {
      showCreatorAlert(loadErr || 'Unable to load quiz.', 'error');
      renderQuestions();
      return;
    }

    if (
      !canUserModifyQuiz({
        actorUserId: activeUser.id,
        actorRole: activeProfile?.role || 'user',
        quizOwnerId: quiz.owner_id,
      })
    ) {
      showCreatorAlert('Access denied: only the quiz owner or an authorized Admin may edit this quiz.', 'error');
      if (saveDraftBtn) saveDraftBtn.disabled = true;
      if (publishBtn) publishBtn.disabled = true;
      return;
    }

    currentQuizId = quiz.id;
    currentCoverUrl = quiz.cover_image_url || '';
    if (titleInput) titleInput.value = quiz.title || '';
    if (descInput) descInput.value = quiz.description || '';
    if (langSelect) langSelect.value = quiz.language || 'en';
    if (visSelect) visSelect.value = quiz.visibility || 'public';
    if (categorySelect && quiz.category_id) categorySelect.value = quiz.category_id;
    renderCoverPreview();
    if (quiz.questions.length > 0) {
      questions = quiz.questions;
    }
    alertBox?.classList.add('hidden');
  }

  renderCoverPreview();
  renderQuestions();
}

initCreator();
