import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import {GoogleGenAI, Type} from '@google/genai';

const PORT = Number(process.env.PORT) || 3000;
const rootDir = import.meta.dirname;
const isProd = process.env.NODE_ENV === 'production';

const ALLOWED_POINTS = [500, 1000, 1500, 2000] as const;
const ALLOWED_TIMERS = [5, 10, 15, 20, 30, 60] as const;
const ALLOWED_DIFFICULTIES = new Set(['Easy', 'Medium', 'Hard', 'Mixed']);

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || !apiKey.trim()) {
    throw Object.assign(
      new Error('GEMINI_API_KEY is not configured on the server. Add GEMINI_API_KEY in Settings > Secrets.'),
      {statusCode: 503},
    );
  }
  return new GoogleGenAI({
    apiKey: apiKey.trim(),
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function getSupabaseServerEnv(): {url: string; publishableKey: string} | null {
  const url = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const publishableKey = (
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    ''
  ).trim();
  if (!url || !publishableKey || url.includes('YOUR_PROJECT_REF') || publishableKey.includes('YOUR_KEY')) {
    return null;
  }
  return {url, publishableKey};
}

/**
 * Verifies the caller's Supabase Bearer JWT and confirms active 'admin' role in public.profiles
 * using the caller's own RLS-scoped token (no service-role key required on this server).
 */
async function verifyAdminBearerToken(req: express.Request): Promise<{ok: boolean; status: number; error?: string}> {
  const sb = getSupabaseServerEnv();
  if (!sb) {
    // Preview mode (Supabase not configured yet): allow local testing without Supabase Auth
    return {ok: true, status: 200};
  }

  const authHeader = String(req.headers.authorization || '');
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  const accessToken = match ? match[1].trim() : '';
  if (!accessToken) {
    return {ok: false, status: 401, error: 'Authentication required. Please sign in as an Administrator.'};
  }

  try {
    const userRes = await fetch(`${sb.url}/auth/v1/user`, {
      method: 'GET',
      headers: {
        apikey: sb.publishableKey,
        Authorization: `Bearer ${accessToken}`,
      },
    });
    if (!userRes.ok) {
      return {ok: false, status: 401, error: 'Invalid or expired session. Please sign in again.'};
    }
    const userJson = (await userRes.json()) as {id?: string};
    const userId = String(userJson?.id || '').trim();
    if (!userId || !/^[0-9a-f-]{36}$/i.test(userId)) {
      return {ok: false, status: 401, error: 'Unable to verify authenticated user.'};
    }

    const profileRes = await fetch(
      `${sb.url}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&select=role,is_active&limit=1`,
      {
        method: 'GET',
        headers: {
          apikey: sb.publishableKey,
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
        },
      },
    );
    if (!profileRes.ok) {
      return {ok: false, status: 403, error: 'Could not verify Administrator role.'};
    }
    const profiles = (await profileRes.json()) as Array<{role?: string; is_active?: boolean}>;
    const profile = Array.isArray(profiles) ? profiles[0] : null;
    if (!profile || profile.role !== 'admin' || profile.is_active === false) {
      return {ok: false, status: 403, error: 'Forbidden: Only authorized Administrators can generate quiz questions.'};
    }

    return {ok: true, status: 200};
  } catch {
    return {ok: false, status: 502, error: 'Could not verify administrator session with Supabase.'};
  }
}

function normalizeLanguageName(raw: unknown): {code: 'en' | 'hi' | 'gu'; label: string} {
  const val = String(raw || 'en').trim().toLowerCase();
  if (val === 'gu' || val.includes('gujarati') || val.includes('ગુજરાતી')) {
    return {code: 'gu', label: 'Gujarati (ગુજરાતી)'};
  }
  if (val === 'hi' || val.includes('hindi') || val.includes('हिन्दी') || val.includes('हिंदी')) {
    return {code: 'hi', label: 'Hindi (हिन्दी)'};
  }
  return {code: 'en', label: 'English'};
}

function snapPoints(raw: unknown, fallback: number): number {
  const num = Number(raw);
  if ((ALLOWED_POINTS as readonly number[]).includes(num)) return num;
  return fallback;
}

function snapTimer(raw: unknown, fallback: number): number {
  const num = Number(raw);
  if ((ALLOWED_TIMERS as readonly number[]).includes(num)) return num;
  return fallback;
}

function cleanText(raw: unknown, maxLen: number): string {
  return String(raw ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

async function startServer() {
  const app = express();
  app.use(express.json({limit: '1mb'}));

  app.post('/api/admin/generate-questions', async (req, res) => {
    const authCheck = await verifyAdminBearerToken(req);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({error: authCheck.error});
      return;
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const topic = cleanText(body.topic, 120);
    const count = Math.min(25, Math.max(1, Math.round(Number(body.count) || 5)));
    const rawDifficulty = cleanText(body.difficulty || 'Mixed', 20);
    const difficulty = ALLOWED_DIFFICULTIES.has(rawDifficulty) ? rawDifficulty : 'Mixed';
    const lang = normalizeLanguageName(body.language);
    const pointsMode = String(body.points ?? 'auto').trim().toLowerCase();
    const fixedPoints = pointsMode === 'auto' ? null : snapPoints(pointsMode, 1000);
    const timeLimit = snapTimer(body.timeLimit, 20);

    if (topic.length < 2) {
      res.status(400).json({error: 'Please enter a valid topic (at least 2 characters).'});
      return;
    }

    const pointsGuidance = fixedPoints
      ? `Set points to exactly ${fixedPoints} for every question.`
      : 'Assign points strictly from [500, 1000, 1500, 2000] based on difficulty (Easy=500, Medium=1000, Hard=1500 or 2000).';

    const prompt = [
      `Generate exactly ${count} distinct, technically accurate multiple-choice quiz questions about: "${topic}".`,
      `Target difficulty: ${difficulty}.`,
      `Write all question text, all four options, and the short explanation in ${lang.label}.`,
      `Every question MUST have 4 unambiguous options (optionA, optionB, optionC, optionD) with exactly ONE objectively correct answer.`,
      `correctAnswer MUST be one of "A", "B", "C", or "D".`,
      pointsGuidance,
      `Set timeLimit to ${timeLimit} seconds.`,
      `Keep question text concise (under 240 chars), each option concise (under 100 chars), and explanation concise (under 240 chars).`,
      `Do NOT repeat or paraphrase duplicate questions.`,
    ].join('\n');

    try {
      const ai = getGeminiClient();
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          systemInstruction:
            'You are a senior IT & computer science educator creating verified, unambiguous multiple-choice questions. Never generate duplicate questions or trick wording. Always return strictly valid JSON matching the requested schema.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                question: {type: Type.STRING, description: 'Clear question stem'},
                optionA: {type: Type.STRING, description: 'Option A text'},
                optionB: {type: Type.STRING, description: 'Option B text'},
                optionC: {type: Type.STRING, description: 'Option C text'},
                optionD: {type: Type.STRING, description: 'Option D text'},
                correctAnswer: {
                  type: Type.STRING,
                  description: 'Single uppercase letter: A, B, C, or D',
                },
                points: {
                  type: Type.INTEGER,
                  description: 'Must be one of 500, 1000, 1500, or 2000',
                },
                timeLimit: {
                  type: Type.INTEGER,
                  description: 'Must be one of 5, 10, 15, 20, 30, or 60',
                },
                explanation: {
                  type: Type.STRING,
                  description: 'Short factual explanation of why the answer is correct',
                },
              },
              required: [
                'question',
                'optionA',
                'optionB',
                'optionC',
                'optionD',
                'correctAnswer',
                'points',
                'timeLimit',
                'explanation',
              ],
            },
          },
        },
      });

      const rawText = (response.text ?? '[]').trim();
      const parsed = JSON.parse(rawText);
      if (!Array.isArray(parsed) || parsed.length === 0) {
        res.status(502).json({error: 'AI did not return any questions. Please refine your topic and try again.'});
        return;
      }

      const seen = new Set<string>();
      const questions: Array<Record<string, unknown>> = [];

      for (const item of parsed) {
        const qText = cleanText(item?.question, 500);
        const norm = qText.toLowerCase();
        if (!qText || seen.has(norm)) continue;
        seen.add(norm);

        const letter = cleanText(item?.correctAnswer, 4).toUpperCase().slice(0, 1);
        const validLetter = ['A', 'B', 'C', 'D'].includes(letter) ? letter : 'A';
        questions.push({
          question: qText,
          optionA: cleanText(item?.optionA, 140),
          optionB: cleanText(item?.optionB, 140),
          optionC: cleanText(item?.optionC, 140),
          optionD: cleanText(item?.optionD, 140),
          correctAnswer: validLetter,
          points: fixedPoints ?? snapPoints(item?.points, 1000),
          timeLimit: snapTimer(item?.timeLimit, timeLimit),
          explanation: cleanText(item?.explanation, 500),
        });
      }

      res.json({questions, language: lang.code});
    } catch (err: unknown) {
      const errorObj = err as {status?: number; statusCode?: number; message?: string};
      const status = Number(errorObj?.statusCode || errorObj?.status) || 500;
      const msg = String(errorObj?.message || 'AI question generation failed.');
      if (status === 403 || status === 400) {
        res.status(status).json({
          error: `${msg} Please check your GEMINI_API_KEY in Settings > Secrets.`,
        });
        return;
      }
      if (status === 429) {
        res.status(429).json({
          error: 'AI quota or rate limit reached. Please wait a moment and try again.',
        });
        return;
      }
      res.status(status >= 400 && status < 600 ? status : 500).json({error: msg});
    }
  });

  if (!isProd) {
    const {createServer: createViteServer} = await import('vite');
    const vite = await createViteServer({
      server: {middlewareMode: true},
      appType: 'mpa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(rootDir, 'dist');
    app.use(express.static(distDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) return next();
      const target = path.resolve(distDir, req.path === '/' ? 'index.html' : req.path.replace(/^\/+/, ''));
      if (target.startsWith(distDir + path.sep) && fs.existsSync(target)) {
        res.sendFile(target);
        return;
      }
      const withHtml = `${target}.html`;
      if (withHtml.startsWith(distDir + path.sep) && fs.existsSync(withHtml)) {
        res.sendFile(withHtml);
        return;
      }
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
