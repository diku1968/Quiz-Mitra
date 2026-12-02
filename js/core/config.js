export const CONFIG = Object.freeze({
  APP_NAME: 'Dhiren Pathak Present Quiz Mitra',
  BRAND_PRESENTER: 'Dhiren Pathak Present',
  BRAND_TITLE: 'Quiz Mitra',
  BRAND_LOGO_URL: './src/assets/images/brand_logo_dp.png',
  TAGLINE: 'Play. Learn. Compete.',
  DEFAULT_QUIZ_VISIBILITY: 'public',
  SUPERADMIN_EMAILS: Object.freeze(['dhirenpathak1970@gmail.com']),
  LANGUAGES: [
    {code: 'en', label: 'English'},
    {code: 'hi', label: 'हिन्दी (Hindi)'},
    {code: 'gu', label: 'ગુજરાતી (Gujarati)'},
  ],
  TIMER_OPTIONS: [5, 10, 20, 30, 60, 90],
  POINTS_OPTIONS: [500, 1000, 1500, 2000],
  GAME_STATES: Object.freeze({
    WAITING: 'WAITING',
    QUESTION_START: 'QUESTION_START',
    ANSWER_SUBMISSION: 'ANSWER_SUBMISSION',
    ANSWER_LOCKED: 'ANSWER_LOCKED',
    ANSWER_REVEAL: 'ANSWER_REVEAL',
    LEADERBOARD: 'LEADERBOARD',
    NEXT_QUESTION: 'NEXT_QUESTION',
    PAUSED: 'PAUSED',
    CANCELLED: 'CANCELLED',
    FINAL_RESULTS: 'FINAL_RESULTS',
  }),
  MAX_IMAGE_BYTES: 300 * 1024,
  ALLOWED_IMAGE_TYPES: ['image/jpeg', 'image/png', 'image/webp'],
  PAGE_SIZE: 6,
});

export function getLanguageLabel(code) {
  const found = CONFIG.LANGUAGES.find((item) => item.code === code);
  return found ? found.label : 'English';
}
