import {clear, el} from '../core/dom.js';
import {
  buildSampleTemplateWorkbookBytes,
  IMPORT_ALLOWED_POINTS,
  IMPORT_ALLOWED_TIMERS,
  parseSpreadsheetArrayBuffer,
  parseStructuredTextQuestions,
  SAMPLE_STRUCTURED_TEXT,
  validateImportedRows,
  validateImportFileMeta,
} from '../core/import-questions-parser.js';
import {
  commitAdminQuestionImport,
  fetchExistingQuizQuestionTexts,
  requestAiGeneratedQuestions,
} from '../core/import-questions-service.js';
import {showToast} from '../core/ui.js';

const WORKFLOW_STEPS = [
  {id: 1, label: '1. Method'},
  {id: 2, label: '2. Source'},
  {id: 3, label: '3. Target Quiz'},
  {id: 4, label: '4. Preview & Validate'},
  {id: 5, label: '5. Confirm Import'},
  {id: 6, label: '6. Summary'},
];

const METHOD_OPTIONS = [
  {
    id: 'excel',
    title: 'Excel / CSV Import',
    desc: 'Upload .xlsx, .xls, or .csv files using our downloadable template with full row validation.',
  },
  {
    id: 'ai',
    title: 'AI Question Generator',
    desc: 'Generate technically accurate IT multiple-choice questions by topic, difficulty, and language.',
  },
  {
    id: 'text',
    title: 'Import from Text',
    desc: 'Paste structured Q/A/B/C/D/Answer blocks or pipe-delimited rows for instant conversion.',
  },
];

export function createInitialImportState() {
  return {
    step: 1,
    method: 'excel',
    rawRows: [],
    validatedRows: [],
    validationSummary: {total: 0, validCount: 0, invalidCount: 0, duplicateCount: 0, validNonDuplicateCount: 0},
    sourceStatus: '',
    sourceError: '',
    aiLoading: false,
    aiForm: {
      topic: '',
      count: 5,
      difficulty: 'Medium',
      language: 'English',
      points: 'auto',
      timeLimit: 20,
    },
    textInput: '',
    textDefaultPoints: 1000,
    textDefaultTime: 20,
    quizMode: 'new',
    selectedQuizId: '',
    existingQuestionTexts: [],
    loadingExistingQuiz: false,
    newQuiz: {
      title: '',
      description: '',
      categoryId: '',
      language: 'en',
      visibility: 'public',
      status: 'published',
    },
    skipDuplicates: true,
    rowFilter: 'all',
    importing: false,
    importProgress: 0,
    importProgressLabel: '',
    importError: '',
    importSummary: null,
  };
}

export function renderAdminImportPanel({container, state, quizzes, categories, onImportComplete}) {
  if (!container) return;
  const s = state;

  function recomputeValidation() {
    const result = validateImportedRows(s.rawRows, s.quizMode === 'existing' ? s.existingQuestionTexts : []);
    s.validatedRows = result.rows;
    s.validationSummary = result.summary;
  }

  function triggerDownloadSampleTemplate() {
    try {
      const bytes = buildSampleTemplateWorkbookBytes();
      const blob = new Blob([bytes], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'quiz_mitra_import_template.xlsx';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast('Sample Excel template downloaded.', 'success');
    } catch {
      showToast('Could not generate the sample Excel template.', 'error');
    }
  }

  async function loadExistingQuestions(quizId) {
    s.selectedQuizId = quizId;
    s.existingQuestionTexts = [];
    if (!quizId) {
      recomputeValidation();
      render();
      return;
    }
    s.loadingExistingQuiz = true;
    render();
    const {texts, error} = await fetchExistingQuizQuestionTexts(quizId);
    s.loadingExistingQuiz = false;
    if (error) {
      showToast(error, 'error');
    } else {
      s.existingQuestionTexts = texts;
    }
    recomputeValidation();
    render();
  }

  function renderStepper() {
    return el(
      'div',
      {className: 'import-stepper', role: 'navigation', 'aria-label': 'Import Questions workflow steps'},
      WORKFLOW_STEPS.map((st) => {
        const isCurrent = s.step === st.id;
        const isDone = s.step > st.id;
        const canJump = st.id < s.step && !s.importing && s.step !== 6;
        return el('button', {
          type: 'button',
          className: `import-step-pill ${isCurrent ? 'is-current' : ''} ${isDone ? 'is-done' : ''}`,
          text: st.label,
          disabled: !canJump,
          onClick: () => {
            if (!canJump) return;
            s.step = st.id;
            render();
          },
        });
      }),
    );
  }

  function renderStep1Method() {
    const cards = METHOD_OPTIONS.map((opt) =>
      el(
        'button',
        {
          type: 'button',
          className: `import-method-card ${s.method === opt.id ? 'is-selected' : ''}`,
          onClick: () => {
            s.method = opt.id;
            s.sourceError = '';
            render();
          },
        },
        [
          el('strong', {text: opt.title}),
          el('p', {className: 'text-muted', text: opt.desc}),
        ],
      ),
    );

    return el('div', {className: 'card stack-md'}, [
      el('div', {className: 'stack-sm'}, [
        el('h2', {text: 'Step 1: Select Import Method'}),
        el('p', {
          className: 'text-muted',
          text: 'Choose how you want to bring questions into Dhiren Pathak Present Quiz Mitra. Every question is validated and previewed before saving.',
        }),
      ]),
      el('div', {className: 'import-method-grid'}, cards),
      el('div', {className: 'cluster'}, [
        el('button', {
          type: 'button',
          className: 'btn btn-primary',
          text: 'Continue to Step 2',
          onClick: () => {
            s.step = 2;
            render();
          },
        }),
      ]),
    ]);
  }

  function renderStep2Source() {
    const content = [];

    if (s.method === 'excel') {
      const fileInput = el('input', {
        type: 'file',
        className: 'input',
        accept: '.xlsx,.xls,.csv',
        onChange: async (e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          s.sourceError = '';
          s.sourceStatus = '';
          const meta = validateImportFileMeta(file);
          if (!meta.valid) {
            s.sourceError = meta.error;
            render();
            return;
          }
          try {
            const buffer = await file.arrayBuffer();
            const parsed = parseSpreadsheetArrayBuffer(buffer, file.name);
            if (parsed.error) {
              s.sourceError = parsed.error;
              render();
              return;
            }
            s.rawRows = parsed.rows;
            s.sourceStatus = `Loaded ${parsed.rows.length} row(s) from ${file.name}.${parsed.truncated ? ' Extra rows beyond 200 were omitted.' : ''}`;
            recomputeValidation();
            s.step = 3;
            render();
          } catch {
            s.sourceError = 'Failed to read the uploaded file.';
            render();
          }
        },
      });

      content.push(
        el('h2', {text: 'Step 2: Upload Excel / CSV File'}),
        el('p', {
          className: 'text-muted',
          text: 'Supported formats: .xlsx, .xls, .csv (max 5 MB, up to 200 rows per import). Required columns: Question, Option A, Option B, Option C, Option D, Correct Answer, Points, Time Limit, Explanation.',
        }),
        el('div', {className: 'cluster'}, [
          el('button', {
            type: 'button',
            className: 'btn btn-secondary btn-sm',
            text: 'Download Sample Excel Template (.xlsx)',
            onClick: triggerDownloadSampleTemplate,
          }),
        ]),
        el('div', {className: 'field'}, [
          el('label', {className: 'field-label', text: 'Select Excel or CSV file'}),
          fileInput,
          el('span', {
            className: 'field-help',
            text: 'Rules: Correct Answer must be A/B/C/D · Points: 500, 1000, 1500, or 2000 · Time Limit: 5, 10, 15, 20, 30, or 60s · Explanation is optional.',
          }),
        ]),
      );
    } else if (s.method === 'ai') {
      const topicInput = el('input', {
        type: 'text',
        className: 'input',
        maxlength: '120',
        placeholder: 'e.g. Computer Networking, Cybersecurity, SQL, Firebase, Artificial Intelligence',
        value: s.aiForm.topic,
        onInput: (e) => {
          s.aiForm.topic = e.target.value;
        },
      });

      const countInput = el('input', {
        type: 'number',
        className: 'input',
        min: '1',
        max: '20',
        value: String(s.aiForm.count),
        onInput: (e) => {
          s.aiForm.count = Number(e.target.value || 5);
        },
      });

      const diffSelect = el(
        'select',
        {
          className: 'select',
          onChange: (e) => {
            s.aiForm.difficulty = e.target.value;
          },
        },
        ['Easy', 'Medium', 'Hard', 'Mixed'].map((d) =>
          el('option', {value: d, text: d, selected: s.aiForm.difficulty === d}),
        ),
      );

      const langSelect = el(
        'select',
        {
          className: 'select',
          onChange: (e) => {
            s.aiForm.language = e.target.value;
          },
        },
        ['English', 'Gujarati', 'Hindi'].map((l) =>
          el('option', {value: l, text: l, selected: s.aiForm.language === l}),
        ),
      );

      const pointsSelect = el(
        'select',
        {
          className: 'select',
          onChange: (e) => {
            s.aiForm.points = e.target.value;
          },
        },
        [
          el('option', {value: 'auto', text: 'Auto by Difficulty', selected: String(s.aiForm.points) === 'auto'}),
          ...IMPORT_ALLOWED_POINTS.map((p) =>
            el('option', {value: String(p), text: `${p} pts`, selected: String(s.aiForm.points) === String(p)}),
          ),
        ],
      );

      const timeSelect = el(
        'select',
        {
          className: 'select',
          onChange: (e) => {
            s.aiForm.timeLimit = Number(e.target.value);
          },
        },
        IMPORT_ALLOWED_TIMERS.map((t) =>
          el('option', {value: String(t), text: `${t} seconds`, selected: Number(s.aiForm.timeLimit) === t}),
        ),
      );

      const form = el(
        'form',
        {
          className: 'stack-md',
          onSubmit: async (e) => {
            e.preventDefault();
            if (s.aiLoading) return;
            const topic = s.aiForm.topic.trim();
            if (topic.length < 2) {
              s.sourceError = 'Enter a topic (at least 2 characters) to generate questions.';
              render();
              return;
            }
            s.sourceError = '';
            s.aiLoading = true;
            render();

            const result = await requestAiGeneratedQuestions(s.aiForm);
            s.aiLoading = false;
            if (result.error) {
              s.sourceError = result.error;
              render();
              return;
            }

            s.rawRows = result.rows;
            if (!s.newQuiz.title) {
              s.newQuiz.title = `${topic} — IT Quiz`;
            }
            if (result.language) {
              s.newQuiz.language = result.language;
            }
            s.sourceStatus = `AI generated ${result.rows.length} question(s) on "${topic}".`;
            recomputeValidation();
            s.step = 3;
            render();
          },
        },
        [
          el('div', {className: 'field'}, [
            el('label', {className: 'field-label', text: 'Topic'}),
            topicInput,
          ]),
          el('div', {className: 'grid-3'}, [
            el('div', {className: 'field'}, [el('label', {className: 'field-label', text: 'Number of Questions (1–20)'}), countInput]),
            el('div', {className: 'field'}, [el('label', {className: 'field-label', text: 'Difficulty'}), diffSelect]),
            el('div', {className: 'field'}, [el('label', {className: 'field-label', text: 'Language'}), langSelect]),
          ]),
          el('div', {className: 'grid-2'}, [
            el('div', {className: 'field'}, [el('label', {className: 'field-label', text: 'Points Configuration'}), pointsSelect]),
            el('div', {className: 'field'}, [el('label', {className: 'field-label', text: 'Time Limit'}), timeSelect]),
          ]),
          el('div', {className: 'cluster'}, [
            el('button', {
              type: 'submit',
              className: 'btn btn-primary',
              text: s.aiLoading ? 'Generating Questions...' : 'Generate Questions with AI',
              disabled: s.aiLoading,
            }),
          ]),
        ],
      );

      content.push(
        el('h2', {text: 'Step 2: AI Question Generator'}),
        el('p', {
          className: 'text-muted',
          text: 'Generate deduplicated, technically accurate multiple-choice questions on any IT subject. All AI output is editable in Step 4 before saving.',
        }),
        form,
      );
    } else {
      const textarea = el('textarea', {
        className: 'textarea json-import-textarea',
        placeholder: SAMPLE_STRUCTURED_TEXT,
        onInput: (e) => {
          s.textInput = e.target.value;
        },
      });
      textarea.value = s.textInput;

      const defaultPtsSelect = el(
        'select',
        {
          className: 'select',
          onChange: (e) => {
            s.textDefaultPoints = Number(e.target.value);
          },
        },
        IMPORT_ALLOWED_POINTS.map((p) =>
          el('option', {value: String(p), text: `${p} pts`, selected: Number(s.textDefaultPoints) === p}),
        ),
      );

      const defaultTimeSelect = el(
        'select',
        {
          className: 'select',
          onChange: (e) => {
            s.textDefaultTime = Number(e.target.value);
          },
        },
        IMPORT_ALLOWED_TIMERS.map((t) =>
          el('option', {value: String(t), text: `${t}s`, selected: Number(s.textDefaultTime) === t}),
        ),
      );

      content.push(
        el('h2', {text: 'Step 2: Import from Structured Text'}),
        el('p', {
          className: 'text-muted',
          text: 'Paste labeled Q / A) / B) / C) / D) / Answer blocks or pipe-delimited rows (Question | A | B | C | D | Answer | Points | Time | Explanation).',
        }),
        el('div', {className: 'cluster'}, [
          el('button', {
            type: 'button',
            className: 'btn btn-secondary btn-sm',
            text: 'Load Sample Text',
            onClick: () => {
              s.textInput = SAMPLE_STRUCTURED_TEXT;
              s.sourceError = '';
              render();
            },
          }),
        ]),
        el('div', {className: 'grid-2'}, [
          el('div', {className: 'field'}, [el('label', {className: 'field-label', text: 'Default Points (if omitted)'}), defaultPtsSelect]),
          el('div', {className: 'field'}, [el('label', {className: 'field-label', text: 'Default Time Limit (if omitted)'}), defaultTimeSelect]),
        ]),
        el('div', {className: 'field'}, [
          el('label', {className: 'field-label', text: 'Structured Questions Text'}),
          textarea,
        ]),
        el('div', {className: 'cluster'}, [
          el('button', {
            type: 'button',
            className: 'btn btn-primary',
            text: 'Parse Questions & Continue',
            onClick: () => {
              s.sourceError = '';
              const parsed = parseStructuredTextQuestions(s.textInput, {
                points: s.textDefaultPoints,
                timeLimit: s.textDefaultTime,
              });
              if (parsed.error) {
                s.sourceError = parsed.error;
                render();
                return;
              }
              s.rawRows = parsed.rows;
              s.sourceStatus = `Parsed ${parsed.rows.length} question(s) from pasted text.`;
              recomputeValidation();
              s.step = 3;
              render();
            },
          }),
        ]),
      );
    }

    if (s.sourceError) {
      content.push(el('div', {className: 'form-alert is-error', role: 'alert', text: s.sourceError}));
    }

    content.push(
      el('div', {className: 'between'}, [
        el('button', {
          type: 'button',
          className: 'btn btn-ghost btn-sm',
          text: 'Back to Step 1',
          disabled: s.aiLoading,
          onClick: () => {
            s.step = 1;
            render();
          },
        }),
        s.rawRows.length > 0
          ? el('button', {
              type: 'button',
              className: 'btn btn-secondary btn-sm',
              text: `Use Loaded Questions (${s.rawRows.length})`,
              onClick: () => {
                recomputeValidation();
                s.step = 3;
                render();
              },
            })
          : null,
      ]),
    );

    return el('div', {className: 'card stack-md'}, content);
  }

  function renderStep3TargetQuiz() {
    const modeToggle = el('div', {className: 'cluster'}, [
      el('button', {
        type: 'button',
        className: `filter-tab ${s.quizMode === 'new' ? 'is-active' : ''}`,
        text: 'Create New Quiz',
        onClick: () => {
          s.quizMode = 'new';
          recomputeValidation();
          render();
        },
      }),
      el('button', {
        type: 'button',
        className: `filter-tab ${s.quizMode === 'existing' ? 'is-active' : ''}`,
        text: 'Add to Existing Quiz',
        onClick: () => {
          s.quizMode = 'existing';
          if (s.selectedQuizId) {
            loadExistingQuestions(s.selectedQuizId);
          } else {
            recomputeValidation();
            render();
          }
        },
      }),
    ]);

    const bodyNodes = [];

    if (s.quizMode === 'new') {
      const titleInput = el('input', {
        type: 'text',
        className: 'input',
        maxlength: '140',
        placeholder: 'e.g. Computer Networks Fundamentals',
        value: s.newQuiz.title,
        onInput: (e) => {
          s.newQuiz.title = e.target.value;
        },
      });

      const descInput = el('textarea', {
        className: 'textarea',
        maxlength: '600',
        placeholder: 'Short overview of this quiz...',
        onInput: (e) => {
          s.newQuiz.description = e.target.value;
        },
      });
      descInput.value = s.newQuiz.description;

      const catSelect = el(
        'select',
        {
          className: 'select',
          onChange: (e) => {
            s.newQuiz.categoryId = e.target.value;
          },
        },
        [
          el('option', {value: '', text: 'Select category (optional)', selected: !s.newQuiz.categoryId}),
          ...(categories || []).map((c) =>
            el('option', {value: String(c.id), text: c.name, selected: String(s.newQuiz.categoryId) === String(c.id)}),
          ),
        ],
      );

      const langSelect = el(
        'select',
        {
          className: 'select',
          onChange: (e) => {
            s.newQuiz.language = e.target.value;
          },
        },
        [
          el('option', {value: 'en', text: 'English', selected: s.newQuiz.language === 'en'}),
          el('option', {value: 'gu', text: 'Gujarati', selected: s.newQuiz.language === 'gu'}),
          el('option', {value: 'hi', text: 'Hindi', selected: s.newQuiz.language === 'hi'}),
        ],
      );

      const visSelect = el(
        'select',
        {
          className: 'select',
          onChange: (e) => {
            s.newQuiz.visibility = e.target.value;
          },
        },
        [
          el('option', {value: 'public', text: 'Public', selected: s.newQuiz.visibility === 'public'}),
          el('option', {value: 'private', text: 'Private', selected: s.newQuiz.visibility === 'private'}),
        ],
      );

      const statusSelect = el(
        'select',
        {
          className: 'select',
          onChange: (e) => {
            s.newQuiz.status = e.target.value;
          },
        },
        [
          el('option', {value: 'published', text: 'Published', selected: s.newQuiz.status === 'published'}),
          el('option', {value: 'draft', text: 'Draft', selected: s.newQuiz.status === 'draft'}),
        ],
      );

      bodyNodes.push(
        el('div', {className: 'field'}, [el('label', {className: 'field-label', text: 'Quiz Title'}), titleInput]),
        el('div', {className: 'field'}, [el('label', {className: 'field-label', text: 'Description'}), descInput]),
        el('div', {className: 'grid-2'}, [
          el('div', {className: 'field'}, [el('label', {className: 'field-label', text: 'Category'}), catSelect]),
          el('div', {className: 'field'}, [el('label', {className: 'field-label', text: 'Language'}), langSelect]),
        ]),
        el('div', {className: 'grid-2'}, [
          el('div', {className: 'field'}, [el('label', {className: 'field-label', text: 'Visibility'}), visSelect]),
          el('div', {className: 'field'}, [el('label', {className: 'field-label', text: 'Status'}), statusSelect]),
        ]),
      );
    } else {
      const quizSelect = el(
        'select',
        {
          className: 'select',
          onChange: (e) => {
            loadExistingQuestions(e.target.value);
          },
        },
        [
          el('option', {value: '', text: '-- Choose an existing quiz --', selected: !s.selectedQuizId}),
          ...(quizzes || []).map((q) =>
            el('option', {
              value: String(q.id),
              text: `${q.title} (${q.status} · ${q.language || 'en'})`,
              selected: String(s.selectedQuizId) === String(q.id),
            }),
          ),
        ],
      );

      bodyNodes.push(
        el('div', {className: 'field'}, [
          el('label', {className: 'field-label', text: 'Target Existing Quiz'}),
          quizSelect,
          el('span', {
            className: 'field-help',
            text: s.loadingExistingQuiz
              ? 'Loading existing questions to check for duplicates...'
              : s.selectedQuizId
                ? `Existing questions will be preserved. Loaded ${s.existingQuestionTexts.length} existing question(s) for duplicate checking.`
                : 'Imported questions will be appended after existing questions without overwriting any existing data.',
          }),
        ]),
      );
    }

    return el('div', {className: 'card stack-md'}, [
      el('div', {className: 'stack-sm'}, [
        el('h2', {text: 'Step 3: Select or Create Target Quiz'}),
        s.sourceStatus ? el('div', {className: 'form-alert is-info', text: s.sourceStatus}) : null,
      ]),
      modeToggle,
      ...bodyNodes,
      el('div', {className: 'between'}, [
        el('button', {
          type: 'button',
          className: 'btn btn-ghost btn-sm',
          text: 'Back to Step 2',
          onClick: () => {
            s.step = 2;
            render();
          },
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-primary',
          text: 'Continue to Preview & Validation',
          disabled: s.loadingExistingQuiz,
          onClick: () => {
            if (s.quizMode === 'new' && s.newQuiz.title.trim().length < 3) {
              showToast('Enter a quiz title (at least 3 characters).', 'error');
              return;
            }
            if (s.quizMode === 'existing' && !s.selectedQuizId) {
              showToast('Select an existing quiz first.', 'error');
              return;
            }
            recomputeValidation();
            s.step = 4;
            render();
          },
        }),
      ]),
    ]);
  }

  function updateRowField(rowId, field, value) {
    const idx = s.rawRows.findIndex((r) => r.id === rowId);
    if (idx < 0) return;
    s.rawRows[idx] = {...s.rawRows[idx], [field]: value};
    recomputeValidation();
    render();
  }

  function deleteRow(rowId) {
    s.rawRows = s.rawRows.filter((r) => r.id !== rowId);
    recomputeValidation();
    render();
  }

  function renderStep4Preview() {
    recomputeValidation();
    const {total, validCount, invalidCount, duplicateCount} = s.validationSummary;
    const importableCount = s.validatedRows.filter((r) => r.isValid && (!s.skipDuplicates || !r.isDuplicate)).length;

    const filteredRows = s.validatedRows.filter((r) => {
      if (s.rowFilter === 'valid') return r.isValid;
      if (s.rowFilter === 'invalid') return !r.isValid;
      if (s.rowFilter === 'duplicates') return r.isDuplicate;
      return true;
    });

    const summaryBar = el('div', {className: 'grid-4'}, [
      el('div', {className: 'kpi-card'}, [
        el('span', {className: 'kpi-label', text: 'Total Rows'}),
        el('span', {className: 'kpi-value', text: String(total)}),
      ]),
      el('div', {className: 'kpi-card'}, [
        el('span', {className: 'kpi-label', text: 'Valid Questions'}),
        el('span', {className: 'kpi-value text-success', text: String(validCount)}),
      ]),
      el('div', {className: 'kpi-card'}, [
        el('span', {className: 'kpi-label', text: 'Invalid (Excluded)'}),
        el('span', {className: 'kpi-value text-danger', text: String(invalidCount)}),
      ]),
      el('div', {className: 'kpi-card'}, [
        el('span', {className: 'kpi-label', text: 'Duplicates Found'}),
        el('span', {className: 'kpi-value', text: String(duplicateCount)}),
      ]),
    ]);

    const skipCheckbox = el('input', {
      type: 'checkbox',
      checked: s.skipDuplicates,
      onChange: (e) => {
        s.skipDuplicates = Boolean(e.target.checked);
        render();
      },
    });

    const filterTabs = el(
      'div',
      {className: 'cluster'},
      [
        {id: 'all', label: `All (${total})`},
        {id: 'valid', label: `Valid (${validCount})`},
        {id: 'invalid', label: `Errors (${invalidCount})`},
        {id: 'duplicates', label: `Duplicates (${duplicateCount})`},
      ].map((f) =>
        el('button', {
          type: 'button',
          className: `filter-tab ${s.rowFilter === f.id ? 'is-active' : ''}`,
          text: f.label,
          onClick: () => {
            s.rowFilter = f.id;
            render();
          },
        }),
      ),
    );

    const tbody = el(
      'tbody',
      {},
      filteredRows.map((row, idx) => {
        const qInput = el('textarea', {
          className: 'textarea import-cell-textarea',
          rows: '2',
          onChange: (e) => updateRowField(row.id, 'question', e.target.value),
        });
        qInput.value = row.question;

        const makeOptInput = (field, label) => {
          const input = el('input', {
            type: 'text',
            className: 'input import-cell-input',
            placeholder: `Option ${label}`,
            value: row[field],
            onChange: (e) => updateRowField(row.id, field, e.target.value),
          });
          return input;
        };

        const ansSelect = el(
          'select',
          {
            className: 'select import-cell-select',
            onChange: (e) => updateRowField(row.id, 'correctAnswer', e.target.value),
          },
          [
            ...(!['A', 'B', 'C', 'D'].includes(row.correctAnswer)
              ? [el('option', {value: row.correctAnswer, text: row.correctAnswer || 'Invalid', selected: true})]
              : []),
            ...['A', 'B', 'C', 'D'].map((letter) =>
              el('option', {value: letter, text: letter, selected: row.correctAnswer === letter}),
            ),
          ],
        );

        const ptsSelect = el(
          'select',
          {
            className: 'select import-cell-select',
            onChange: (e) => updateRowField(row.id, 'points', Number(e.target.value)),
          },
          [
            ...(!IMPORT_ALLOWED_POINTS.includes(row.points)
              ? [el('option', {value: String(row.points), text: Number.isNaN(row.points) ? 'Invalid' : `${row.points} (Invalid)`, selected: true})]
              : []),
            ...IMPORT_ALLOWED_POINTS.map((p) =>
              el('option', {value: String(p), text: String(p), selected: row.points === p}),
            ),
          ],
        );

        const timeSelect = el(
          'select',
          {
            className: 'select import-cell-select',
            onChange: (e) => updateRowField(row.id, 'timeLimit', Number(e.target.value)),
          },
          [
            ...(!IMPORT_ALLOWED_TIMERS.includes(row.timeLimit)
              ? [el('option', {value: String(row.timeLimit), text: Number.isNaN(row.timeLimit) ? 'Invalid' : `${row.timeLimit}s (Invalid)`, selected: true})]
              : []),
            ...IMPORT_ALLOWED_TIMERS.map((t) =>
              el('option', {value: String(t), text: `${t}s`, selected: row.timeLimit === t}),
            ),
          ],
        );

        const expInput = el('input', {
          type: 'text',
          className: 'input import-cell-input',
          placeholder: 'Optional explanation...',
          value: row.explanation,
          onChange: (e) => updateRowField(row.id, 'explanation', e.target.value),
        });

        const statusNodes = [];
        if (row.isValid) {
          statusNodes.push(el('span', {className: 'import-badge is-valid', text: 'Valid'}));
        } else {
          statusNodes.push(el('span', {className: 'import-badge is-error', text: 'Invalid'}));
        }
        if (row.duplicateInQuiz) {
          statusNodes.push(el('span', {className: 'import-badge is-dup', text: 'Exists in Quiz'}));
        }
        if (row.duplicateInFile) {
          statusNodes.push(el('span', {className: 'import-badge is-dup', text: 'Duplicate Row'}));
        }
        if (row.errors.length > 0) {
          statusNodes.push(
            el(
              'ul',
              {className: 'inline-error-list'},
              row.errors.map((errText) => el('li', {text: errText})),
            ),
          );
        }

        return el(
          'tr',
          {
            className: !row.isValid ? 'import-row-error' : row.isDuplicate ? 'import-row-dup' : '',
          },
          [
            el('td', {className: 'font-mono', text: String(idx + 1)}),
            el('td', {}, [qInput, el('div', {className: 'stack-xs'}, statusNodes)]),
            el('td', {}, [
              el('div', {className: 'stack-xs'}, [
                makeOptInput('optionA', 'A'),
                makeOptInput('optionB', 'B'),
                makeOptInput('optionC', 'C'),
                makeOptInput('optionD', 'D'),
              ]),
            ]),
            el('td', {}, [ansSelect]),
            el('td', {}, [ptsSelect]),
            el('td', {}, [timeSelect]),
            el('td', {}, [expInput]),
            el('td', {}, [
              el('button', {
                type: 'button',
                className: 'btn btn-ghost btn-sm',
                text: 'Delete',
                onClick: () => deleteRow(row.id),
              }),
            ]),
          ],
        );
      }),
    );

    return el('div', {className: 'card stack-md'}, [
      el('div', {className: 'between'}, [
        el('div', {className: 'stack-xs'}, [
          el('h2', {text: 'Step 4: Preview, Edit & Validate Questions'}),
          el('p', {
            className: 'text-muted',
            text: 'Edit any cell directly to fix errors. Invalid rows are automatically excluded and will never be imported.',
          }),
        ]),
        el('label', {className: 'checkbox-row'}, [skipCheckbox, 'Skip duplicate questions automatically']),
      ]),
      summaryBar,
      duplicateCount > 0
        ? el('div', {
            className: 'form-alert is-info',
            text: `Detected ${duplicateCount} duplicate question(s) (within this batch or already in the selected quiz). ${s.skipDuplicates ? 'Duplicates will be skipped on import.' : 'Unchecked: duplicates will be reviewed/included.'}`,
          })
        : null,
      filterTabs,
      el('div', {className: 'table-wrap'}, [
        el('table', {className: 'data-table import-preview-table'}, [
          el('thead', {}, [
            el('tr', {}, [
              el('th', {text: '#'}),
              el('th', {text: 'Question & Validation'}),
              el('th', {text: 'Options (A–D)'}),
              el('th', {text: 'Correct'}),
              el('th', {text: 'Points'}),
              el('th', {text: 'Time'}),
              el('th', {text: 'Explanation'}),
              el('th', {text: 'Action'}),
            ]),
          ]),
          tbody,
        ]),
      ]),
      el('div', {className: 'between'}, [
        el('button', {
          type: 'button',
          className: 'btn btn-ghost btn-sm',
          text: 'Back to Step 3',
          onClick: () => {
            s.step = 3;
            render();
          },
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-primary',
          text: `Proceed to Confirm (${importableCount} ready)`,
          disabled: importableCount === 0,
          onClick: () => {
            s.importError = '';
            s.step = 5;
            render();
          },
        }),
      ]),
    ]);
  }

  function renderStep5Confirm() {
    recomputeValidation();
    const {validCount, invalidCount, duplicateCount} = s.validationSummary;
    const importableCount = s.validatedRows.filter((r) => r.isValid && (!s.skipDuplicates || !r.isDuplicate)).length;
    const skippedDuplicateCount = s.skipDuplicates ? Math.max(0, validCount - importableCount) : 0;
    const existingQuizObj = (quizzes || []).find((q) => String(q.id) === String(s.selectedQuizId));
    const targetTitle = s.quizMode === 'new' ? s.newQuiz.title.trim() : existingQuizObj?.title || 'Selected Quiz';

    const progressSection = s.importing
      ? el('div', {className: 'stack-xs'}, [
          el('div', {className: 'between'}, [
            el('span', {className: 'text-muted', text: s.importProgressLabel || 'Importing questions...'}),
            el('span', {className: 'font-mono', text: `${s.importProgress}%`}),
          ]),
          el('div', {className: 'import-progress-track'}, [
            el('div', {
              className: 'import-progress-fill',
              style: `width:${Math.max(4, Math.min(100, s.importProgress))}%`,
            }),
          ]),
        ])
      : null;

    return el('div', {className: 'card stack-md'}, [
      el('h2', {text: 'Step 5: Confirm Import'}),
      el('p', {
        className: 'text-muted',
        text: 'Review the final import summary below. Questions and isolated answer keys will be saved atomically to Supabase.',
      }),
      el('div', {className: 'grid-2'}, [
        el('div', {className: 'kpi-card'}, [
          el('span', {className: 'kpi-label', text: 'Target Quiz'}),
          el('strong', {text: `${s.quizMode === 'new' ? 'New Quiz' : 'Append to Existing'}: ${targetTitle}`}),
        ]),
        el('div', {className: 'kpi-card'}, [
          el('span', {className: 'kpi-label', text: 'Questions to Import'}),
          el('strong', {text: `${importableCount} valid question(s)`}),
          el('span', {
            className: 'field-help',
            text: `${skippedDuplicateCount} duplicate(s) skipped · ${invalidCount} invalid row(s) excluded${duplicateCount > 0 && !s.skipDuplicates ? ` · ${duplicateCount} duplicate(s) included` : ''}`,
          }),
        ]),
      ]),
      progressSection,
      s.importError ? el('div', {className: 'form-alert is-error', role: 'alert', text: s.importError}) : null,
      el('div', {className: 'between'}, [
        el('button', {
          type: 'button',
          className: 'btn btn-ghost btn-sm',
          text: 'Back to Preview',
          disabled: s.importing,
          onClick: () => {
            s.step = 4;
            render();
          },
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-accent',
          text: s.importing ? 'Importing...' : `Confirm & Import ${importableCount} Question(s)`,
          disabled: s.importing || importableCount === 0,
          onClick: async () => {
            if (s.importing) return;
            s.importing = true;
            s.importError = '';
            s.importProgress = 10;
            s.importProgressLabel = 'Starting import...';
            render();

            const result = await commitAdminQuestionImport({
              mode: s.quizMode,
              quizId: s.selectedQuizId,
              newQuiz: {
                ...s.newQuiz,
                existingTitle: targetTitle,
              },
              rows: s.rawRows,
              skipDuplicates: s.skipDuplicates,
              existingQuestionTexts: s.existingQuestionTexts,
              onProgress: (pct, label) => {
                s.importProgress = pct;
                s.importProgressLabel = label;
                render();
              },
            });

            s.importing = false;
            if (result.error) {
              s.importError = result.error;
              showToast(result.error, 'error');
              render();
              return;
            }

            s.importSummary = result.summary;
            s.step = 6;
            showToast(`Successfully imported ${result.summary.importedCount} question(s).`, 'success');
            if (typeof onImportComplete === 'function') {
              await onImportComplete(result.summary);
            }
            render();
          },
        }),
      ]),
    ]);
  }

  function renderStep6Summary() {
    const sum = s.importSummary;
    if (!sum) {
      s.step = 1;
      return renderStep1Method();
    }

    return el('div', {className: 'card stack-md'}, [
      el('h2', {text: 'Step 6: Import Summary'}),
      el('div', {
        className: 'form-alert is-success',
        text: sum.previewMode
          ? `Preview Mode: Simulated importing ${sum.importedCount} validated question(s) into "${sum.quizTitle}".`
          : `Successfully imported ${sum.importedCount} question(s) into "${sum.quizTitle}" with isolated answer keys.`,
      }),
      sum.migrationHint
        ? el('div', {
            className: 'form-alert is-info',
            text: 'Tip: Run supabase/migrations/202611300004_admin_import_questions_rpc.sql in your Supabase SQL Editor to enable single-transaction server RPC imports and 15-second timers.',
          })
        : null,
      el('div', {className: 'grid-4'}, [
        el('div', {className: 'kpi-card'}, [
          el('span', {className: 'kpi-label', text: 'Imported'}),
          el('span', {className: 'kpi-value text-success', text: String(sum.importedCount)}),
        ]),
        el('div', {className: 'kpi-card'}, [
          el('span', {className: 'kpi-label', text: 'Skipped Duplicates'}),
          el('span', {className: 'kpi-value', text: String(sum.skippedDuplicates)}),
        ]),
        el('div', {className: 'kpi-card'}, [
          el('span', {className: 'kpi-label', text: 'Excluded Invalid'}),
          el('span', {className: 'kpi-value', text: String(sum.excludedInvalid)}),
        ]),
        el('div', {className: 'kpi-card'}, [
          el('span', {className: 'kpi-label', text: 'Quiz ID'}),
          el('span', {className: 'font-mono text-muted', text: String(sum.quizId || '—').slice(0, 12)}),
        ]),
      ]),
      el('div', {className: 'cluster'}, [
        !sum.previewMode && sum.quizId
          ? el('a', {
              href: `./create-quiz.html?id=${encodeURIComponent(sum.quizId)}`,
              className: 'btn btn-secondary btn-sm',
              text: 'Open in Quiz Creator',
            })
          : null,
        !sum.previewMode && sum.quizId
          ? el('a', {
              href: `./play.html?quiz=${encodeURIComponent(sum.quizId)}`,
              className: 'btn btn-accent btn-sm',
              text: 'Play Quiz',
            })
          : null,
        el('button', {
          type: 'button',
          className: 'btn btn-primary btn-sm',
          text: 'Start Another Import',
          onClick: () => {
            Object.assign(s, createInitialImportState());
            render();
          },
        }),
      ]),
    ]);
  }

  function render() {
    clear(container);
    const wrap = el('div', {className: 'stack-md'}, [renderStepper()]);

    if (s.step === 1) wrap.appendChild(renderStep1Method());
    else if (s.step === 2) wrap.appendChild(renderStep2Source());
    else if (s.step === 3) wrap.appendChild(renderStep3TargetQuiz());
    else if (s.step === 4) wrap.appendChild(renderStep4Preview());
    else if (s.step === 5) wrap.appendChild(renderStep5Confirm());
    else wrap.appendChild(renderStep6Summary());

    container.appendChild(wrap);
  }

  render();
}
