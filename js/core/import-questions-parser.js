import * as XLSXNamespace from 'xlsx';

const XLSX = XLSXNamespace?.read ? XLSXNamespace : XLSXNamespace?.default || XLSXNamespace;

export const IMPORT_ALLOWED_POINTS = [500, 1000, 1500, 2000];
export const IMPORT_ALLOWED_TIMERS = [5, 10, 15, 20, 30, 60];
export const MAX_IMPORT_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_IMPORT_ROWS = 200;
export const ALLOWED_IMPORT_EXTENSIONS = ['.xlsx', '.xls', '.csv'];

export const TEMPLATE_COLUMNS = [
  'Question',
  'Option A',
  'Option B',
  'Option C',
  'Option D',
  'Correct Answer',
  'Points',
  'Time Limit',
  'Explanation',
];

let rowIdCounter = 0;
function nextRowId() {
  rowIdCounter += 1;
  return `imp_row_${Date.now()}_${rowIdCounter}`;
}

export function sanitizeCellText(value, maxLen = 500) {
  const cleaned = String(value ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, maxLen);
}

export function normalizeQuestionKey(text) {
  return sanitizeCellText(text, 500).toLowerCase();
}

export function validateImportFileMeta(fileMeta) {
  const name = String(fileMeta?.name || '').trim();
  const size = Number(fileMeta?.size || 0);
  const lower = name.toLowerCase();
  const hasAllowedExt = ALLOWED_IMPORT_EXTENSIONS.some((ext) => lower.endsWith(ext));

  if (!name || !hasAllowedExt) {
    return {
      valid: false,
      error: 'Unsupported file format. Upload a .xlsx, .xls, or .csv file.',
    };
  }
  if (!Number.isFinite(size) || size <= 0) {
    return {valid: false, error: 'The selected file is empty.'};
  }
  if (size > MAX_IMPORT_FILE_BYTES) {
    return {valid: false, error: 'File exceeds the 5 MB upload limit.'};
  }
  return {valid: true, error: null};
}

function normalizeHeaderKey(header) {
  return String(header ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function mapColumnIndices(headerRow) {
  const mapping = {
    question: -1,
    optionA: -1,
    optionB: -1,
    optionC: -1,
    optionD: -1,
    correctAnswer: -1,
    points: -1,
    timeLimit: -1,
    explanation: -1,
  };

  headerRow.forEach((rawCell, idx) => {
    const h = normalizeHeaderKey(rawCell);
    if (!h) return;
    if (mapping.question < 0 && (h === 'question' || h === 'question text' || h === 'q')) {
      mapping.question = idx;
    } else if (mapping.optionA < 0 && (h === 'option a' || h === 'a' || h === 'choice a')) {
      mapping.optionA = idx;
    } else if (mapping.optionB < 0 && (h === 'option b' || h === 'b' || h === 'choice b')) {
      mapping.optionB = idx;
    } else if (mapping.optionC < 0 && (h === 'option c' || h === 'c' || h === 'choice c')) {
      mapping.optionC = idx;
    } else if (mapping.optionD < 0 && (h === 'option d' || h === 'd' || h === 'choice d')) {
      mapping.optionD = idx;
    } else if (
      mapping.correctAnswer < 0 &&
      (h === 'correct answer' || h === 'correct' || h === 'answer' || h === 'correct option')
    ) {
      mapping.correctAnswer = idx;
    } else if (mapping.points < 0 && (h === 'points' || h === 'point' || h === 'score')) {
      mapping.points = idx;
    } else if (
      mapping.timeLimit < 0 &&
      (h === 'time limit' || h === 'timer' || h === 'time' || h === 'time seconds' || h === 'timer seconds' || h === 'seconds')
    ) {
      mapping.timeLimit = idx;
    } else if (mapping.explanation < 0 && (h === 'explanation' || h === 'notes' || h === 'rationale')) {
      mapping.explanation = idx;
    }
  });

  return mapping;
}

function parseAnswerLetter(raw) {
  const cleaned = sanitizeCellText(raw, 20).toUpperCase();
  if (/^[ABCD]$/.test(cleaned)) return cleaned;
  const optMatch = cleaned.match(/^OPTION\s*([ABCD])$/);
  if (optMatch) return optMatch[1];
  return cleaned;
}

function parseStrictNumber(raw) {
  if (raw === '' || raw === null || raw === undefined) return NaN;
  const cleaned = String(raw).replace(/s$/i, '').trim();
  if (!/^-?\d+$/.test(cleaned)) return NaN;
  return Number(cleaned);
}

export function parseSpreadsheetArrayBuffer(arrayBuffer, fileName = 'upload.xlsx') {
  const metaCheck = validateImportFileMeta({
    name: fileName,
    size: arrayBuffer?.byteLength ?? 0,
  });
  if (!metaCheck.valid) {
    return {rows: [], error: metaCheck.error};
  }

  try {
    const data = new Uint8Array(arrayBuffer);
    const workbook = XLSX.read(data, {
      type: 'array',
      cellFormula: false,
      cellHTML: false,
      sheetRows: MAX_IMPORT_ROWS + 10,
    });

    const firstSheetName = workbook.SheetNames?.[0];
    if (!firstSheetName) {
      return {rows: [], error: 'No worksheet found in the uploaded file.'};
    }

    const sheet = workbook.Sheets[firstSheetName];
    const matrix = XLSX.utils.sheet_to_json(sheet, {
      header: 1,
      defval: '',
      raw: false,
      blankrows: false,
    });

    if (!Array.isArray(matrix) || matrix.length < 2) {
      return {rows: [], error: 'The file must include a header row and at least one question row.'};
    }

    const headerRow = matrix[0];
    const colMap = mapColumnIndices(headerRow);
    const missingRequiredHeaders = [];
    if (colMap.question < 0) missingRequiredHeaders.push('Question');
    if (colMap.optionA < 0) missingRequiredHeaders.push('Option A');
    if (colMap.optionB < 0) missingRequiredHeaders.push('Option B');
    if (colMap.optionC < 0) missingRequiredHeaders.push('Option C');
    if (colMap.optionD < 0) missingRequiredHeaders.push('Option D');
    if (colMap.correctAnswer < 0) missingRequiredHeaders.push('Correct Answer');

    if (missingRequiredHeaders.length > 0) {
      return {
        rows: [],
        error: `Missing required columns: ${missingRequiredHeaders.join(', ')}. Download the sample Excel template to match the expected columns.`,
      };
    }

    const rows = [];
    let truncated = false;

    for (let i = 1; i < matrix.length; i += 1) {
      const cells = Array.isArray(matrix[i]) ? matrix[i] : [];
      const isBlank = cells.every((c) => sanitizeCellText(c, 50) === '');
      if (isBlank) continue;

      if (rows.length >= MAX_IMPORT_ROWS) {
        truncated = true;
        break;
      }

      const rawPoints = colMap.points >= 0 ? cells[colMap.points] : '';
      const rawTime = colMap.timeLimit >= 0 ? cells[colMap.timeLimit] : '';

      rows.push({
        id: nextRowId(),
        rowNumber: i + 1,
        question: sanitizeCellText(cells[colMap.question], 500),
        optionA: sanitizeCellText(cells[colMap.optionA], 140),
        optionB: sanitizeCellText(cells[colMap.optionB], 140),
        optionC: sanitizeCellText(cells[colMap.optionC], 140),
        optionD: sanitizeCellText(cells[colMap.optionD], 140),
        correctAnswer: parseAnswerLetter(cells[colMap.correctAnswer]),
        points: rawPoints === '' ? 1000 : parseStrictNumber(rawPoints),
        timeLimit: rawTime === '' ? 20 : parseStrictNumber(rawTime),
        explanation: colMap.explanation >= 0 ? sanitizeCellText(cells[colMap.explanation], 500) : '',
      });
    }

    if (rows.length === 0) {
      return {rows: [], error: 'No question rows were found below the header row.'};
    }

    return {rows, truncated, error: null};
  } catch {
    return {
      rows: [],
      error: 'Unable to parse the spreadsheet. Please ensure the file is a valid .xlsx, .xls, or .csv file.',
    };
  }
}

export function buildSampleTemplateWorkbookBytes() {
  const sampleRows = [
    TEMPLATE_COLUMNS,
    [
      'Which OSI layer is responsible for logical addressing and packet routing?',
      'Data Link Layer',
      'Network Layer',
      'Transport Layer',
      'Session Layer',
      'B',
      1000,
      20,
      'The Network Layer (Layer 3) handles IP addressing and routing across networks.',
    ],
    [
      'Which SQL clause filters aggregated rows after a GROUP BY operation?',
      'WHERE',
      'ORDER BY',
      'HAVING',
      'DISTINCT',
      'C',
      1000,
      20,
      'HAVING filters grouped records after aggregation, while WHERE filters individual rows first.',
    ],
    [
      'Which cryptographic property ensures that a message has not been altered in transit?',
      'Availability',
      'Confidentiality',
      'Integrity',
      'Non-repudiation',
      'C',
      1500,
      30,
      'Integrity verifies that data remains intact and unmodified during storage or transmission.',
    ],
  ];

  const worksheet = XLSX.utils.aoa_to_sheet(sampleRows);
  worksheet['!cols'] = [
    {wch: 52},
    {wch: 24},
    {wch: 24},
    {wch: 24},
    {wch: 24},
    {wch: 15},
    {wch: 10},
    {wch: 12},
    {wch: 48},
  ];
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Questions');
  const arrayOut = XLSX.write(workbook, {type: 'array', bookType: 'xlsx'});
  return new Uint8Array(arrayOut);
}

export const SAMPLE_STRUCTURED_TEXT = `Q: What port number does HTTPS use by default?
A) 21
B) 80
C) 443
D) 3306
Answer: C
Points: 1000
Time: 20
Explanation: HTTPS uses TCP port 443 for encrypted web traffic over TLS.

Q: Which command displays the current Git repository status?
A) git status
B) git push
C) git clone
D) git merge
Answer: A
Points: 500
Time: 15
Explanation: git status shows staged, unstaged, and untracked files in the working tree.`;

function parseDelimitedTextLines(lines, defaults) {
  const rows = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;
    const delimiter = line.includes('|') ? '|' : '\t';
    const parts = line.split(delimiter).map((p) => p.trim());
    if (parts.length < 6) continue;
    if (normalizeHeaderKey(parts[0]) === 'question') continue;

    rows.push({
      id: nextRowId(),
      rowNumber: rows.length + 1,
      question: sanitizeCellText(parts[0], 500),
      optionA: sanitizeCellText(parts[1], 140),
      optionB: sanitizeCellText(parts[2], 140),
      optionC: sanitizeCellText(parts[3], 140),
      optionD: sanitizeCellText(parts[4], 140),
      correctAnswer: parseAnswerLetter(parts[5]),
      points: parts[6] ? parseStrictNumber(parts[6]) : defaults.points,
      timeLimit: parts[7] ? parseStrictNumber(parts[7]) : defaults.timeLimit,
      explanation: parts[8] ? sanitizeCellText(parts[8], 500) : '',
    });
    if (rows.length >= MAX_IMPORT_ROWS) break;
  }
  return rows;
}

export function parseStructuredTextQuestions(rawText, defaults = {}) {
  const defaultPoints = IMPORT_ALLOWED_POINTS.includes(Number(defaults.points)) ? Number(defaults.points) : 1000;
  const defaultTime = IMPORT_ALLOWED_TIMERS.includes(Number(defaults.timeLimit)) ? Number(defaults.timeLimit) : 20;
  const normalizedText = String(rawText ?? '').replace(/\r\n/g, '\n').trim();

  if (!normalizedText) {
    return {rows: [], error: 'Paste at least one question before parsing.'};
  }

  const lines = normalizedText.split('\n');
  const pipeOrTabCount = lines.filter((l) => l.includes('|') || l.includes('\t')).length;
  if (pipeOrTabCount > 0 && !/^(?:Q\d*\s*[:.]|A[).:])/im.test(normalizedText)) {
    const delimitedRows = parseDelimitedTextLines(lines, {points: defaultPoints, timeLimit: defaultTime});
    if (delimitedRows.length > 0) {
      return {rows: delimitedRows, error: null};
    }
  }

  const rows = [];
  let current = null;

  const commitCurrent = () => {
    if (!current) return;
    if (current.question || current.optionA || current.optionB || current.optionC || current.optionD) {
      rows.push({
        id: nextRowId(),
        rowNumber: rows.length + 1,
        question: sanitizeCellText(current.question, 500),
        optionA: sanitizeCellText(current.optionA, 140),
        optionB: sanitizeCellText(current.optionB, 140),
        optionC: sanitizeCellText(current.optionC, 140),
        optionD: sanitizeCellText(current.optionD, 140),
        correctAnswer: parseAnswerLetter(current.correctAnswer),
        points: current.points === null ? defaultPoints : current.points,
        timeLimit: current.timeLimit === null ? defaultTime : current.timeLimit,
        explanation: sanitizeCellText(current.explanation, 500),
      });
    }
    current = null;
  };

  const ensureCurrent = () => {
    if (!current) {
      current = {
        question: '',
        optionA: '',
        optionB: '',
        optionC: '',
        optionD: '',
        correctAnswer: '',
        points: null,
        timeLimit: null,
        explanation: '',
      };
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      if (current && (current.optionA || current.correctAnswer)) {
        commitCurrent();
      }
      continue;
    }

    const qMatch = line.match(/^(?:Q(?:uestion)?\s*\d*\s*[:.)-]\s*|\d+[).]\s+)(.+)$/i);
    if (qMatch) {
      if (current && current.question) {
        commitCurrent();
      }
      if (rows.length >= MAX_IMPORT_ROWS) break;
      ensureCurrent();
      current.question = qMatch[1].trim();
      continue;
    }

    const optMatch = line.match(/^(?:Option\s*)?([ABCD])\s*[).:-]\s*(.+)$/i);
    if (optMatch) {
      ensureCurrent();
      const letter = optMatch[1].toUpperCase();
      current[`option${letter}`] = optMatch[2].trim();
      continue;
    }

    const ansMatch = line.match(/^(?:Correct(?:\s*Answer)?|Answer|Ans)\s*[:=-]\s*(.+)$/i);
    if (ansMatch) {
      ensureCurrent();
      current.correctAnswer = ansMatch[1].trim();
      continue;
    }

    const ptsMatch = line.match(/^(?:Points?|Score)\s*[:=-]\s*(.+)$/i);
    if (ptsMatch) {
      ensureCurrent();
      current.points = parseStrictNumber(ptsMatch[1]);
      continue;
    }

    const timeMatch = line.match(/^(?:Time(?:\s*Limit)?|Timer|Seconds?)\s*[:=-]\s*(.+)$/i);
    if (timeMatch) {
      ensureCurrent();
      current.timeLimit = parseStrictNumber(timeMatch[1]);
      continue;
    }

    const expMatch = line.match(/^(?:Explanation|Note|Rationale)\s*[:=-]\s*(.+)$/i);
    if (expMatch) {
      ensureCurrent();
      current.explanation = expMatch[1].trim();
      continue;
    }

    // Fallback: treat unlabeled first line of a block as question text
    if (!current || !current.question) {
      if (rows.length >= MAX_IMPORT_ROWS) break;
      ensureCurrent();
      current.question = line;
    } else if (!current.optionA && !current.correctAnswer) {
      current.question = `${current.question} ${line}`.trim();
    }
  }

  if (rows.length < MAX_IMPORT_ROWS) {
    commitCurrent();
  }

  if (rows.length === 0) {
    return {
      rows: [],
      error: 'Could not detect structured questions. Use Q:, A), B), C), D), Answer: format or click "Load Sample Text".',
    };
  }

  return {rows, error: null};
}

export function validateImportedRows(rows, existingQuestionTexts = []) {
  const existingKeys = new Set(
    (Array.isArray(existingQuestionTexts) ? existingQuestionTexts : [])
      .map((t) => normalizeQuestionKey(t))
      .filter(Boolean),
  );
  const seenInBatch = new Map();

  let validCount = 0;
  let invalidCount = 0;
  let duplicateCount = 0;
  let validNonDuplicateCount = 0;

  const validatedRows = (Array.isArray(rows) ? rows : []).map((raw, idx) => {
    const question = sanitizeCellText(raw.question, 500);
    const optionA = sanitizeCellText(raw.optionA, 140);
    const optionB = sanitizeCellText(raw.optionB, 140);
    const optionC = sanitizeCellText(raw.optionC, 140);
    const optionD = sanitizeCellText(raw.optionD, 140);
    const correctAnswer = parseAnswerLetter(raw.correctAnswer);
    const points = Number(raw.points);
    const timeLimit = Number(raw.timeLimit);
    const explanation = sanitizeCellText(raw.explanation, 500);

    const errors = [];
    if (question.length < 2) {
      errors.push('Question is required (minimum 2 characters).');
    } else if (question.length > 500) {
      errors.push('Question must be 500 characters or fewer.');
    }

    const missingOptions = [];
    if (!optionA) missingOptions.push('A');
    if (!optionB) missingOptions.push('B');
    if (!optionC) missingOptions.push('C');
    if (!optionD) missingOptions.push('D');
    if (missingOptions.length > 0) {
      errors.push(`All four options are mandatory (missing Option ${missingOptions.join(', ')}).`);
    }

    if (!['A', 'B', 'C', 'D'].includes(correctAnswer)) {
      errors.push('Correct Answer must be A, B, C, or D.');
    }

    if (!IMPORT_ALLOWED_POINTS.includes(points)) {
      errors.push(`Points must be one of ${IMPORT_ALLOWED_POINTS.join(', ')}.`);
    }

    if (!IMPORT_ALLOWED_TIMERS.includes(timeLimit)) {
      errors.push(`Time Limit must be one of ${IMPORT_ALLOWED_TIMERS.join(', ')} seconds.`);
    }

    if (explanation.length > 500) {
      errors.push('Explanation must be 500 characters or fewer.');
    }

    const key = normalizeQuestionKey(question);
    const duplicateInQuiz = Boolean(key && existingKeys.has(key));
    const duplicateInFile = Boolean(key && seenInBatch.has(key));
    if (key && !seenInBatch.has(key)) {
      seenInBatch.set(key, idx + 1);
    }

    const isDuplicate = duplicateInQuiz || duplicateInFile;
    const isValid = errors.length === 0;

    if (isValid) validCount += 1;
    else invalidCount += 1;
    if (isDuplicate) duplicateCount += 1;
    if (isValid && !isDuplicate) validNonDuplicateCount += 1;

    return {
      id: raw.id || nextRowId(),
      rowNumber: raw.rowNumber || idx + 1,
      question,
      optionA,
      optionB,
      optionC,
      optionD,
      correctAnswer,
      points,
      timeLimit,
      explanation,
      errors,
      isValid,
      duplicateInFile,
      duplicateInQuiz,
      isDuplicate,
    };
  });

  return {
    rows: validatedRows,
    summary: {
      total: validatedRows.length,
      validCount,
      invalidCount,
      duplicateCount,
      validNonDuplicateCount,
    },
  };
}

export function toRpcQuestionPayload(row) {
  return {
    question_text: sanitizeCellText(row.question, 500),
    option_a: sanitizeCellText(row.optionA, 140),
    option_b: sanitizeCellText(row.optionB, 140),
    option_c: sanitizeCellText(row.optionC, 140),
    option_d: sanitizeCellText(row.optionD, 140),
    correct_option_id: String(row.correctAnswer || 'A').toLowerCase(),
    points: Number(row.points),
    timer_seconds: Number(row.timeLimit),
    explanation: sanitizeCellText(row.explanation, 500),
  };
}
