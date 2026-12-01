-- QuizMitra Seed Migration: Bhuj & Kutch Gujarati Heritage Quiz (10 Questions)
-- Safe to run multiple times (idempotent via deterministic UUIDs).
-- Run in Supabase Dashboard -> SQL Editor -> New query -> Run.

do $$
declare
  v_owner_id uuid;
  v_category_id uuid;
  v_quiz_id constant uuid := '11111111-1111-4111-8111-000000000101';
begin
  -- Pick the admin profile first, otherwise the earliest registered user profile
  select id
  into v_owner_id
  from public.profiles
  order by (role = 'admin') desc, created_at asc
  limit 1;

  if v_owner_id is null then
    raise exception 'No user found in public.profiles. Please sign up and run migration 0001 first.';
  end if;

  -- Link to History & Culture category
  select id
  into v_category_id
  from public.categories
  where slug = 'history-culture'
  limit 1;

  -- 1. Upsert Quiz Header
  insert into public.quizzes (
    id,
    owner_id,
    category_id,
    title,
    description,
    language,
    cover_image_url,
    visibility,
    status
  )
  values (
    v_quiz_id,
    v_owner_id,
    v_category_id,
    'ભુજ અને કચ્છ — વારસો, સ્વાદ અને પ્રવાસન',
    'ભુજના ઐતિહાસિક મહેલો, મંદિરો, સ્મૃતિવન, હમીરસર તળાવ અને પ્રખ્યાત કચ્છી વાનગીઓ પર આધારિત 10 પ્રશ્નોની રસપ્રદ ક્વિઝ.',
    'gu',
    '/src/assets/images/cover_india_heritage_1796012008448.jpg',
    'public',
    'published'
  )
  on conflict (id) do update
  set
    category_id = excluded.category_id,
    title = excluded.title,
    description = excluded.description,
    language = excluded.language,
    cover_image_url = excluded.cover_image_url,
    visibility = excluded.visibility,
    status = excluded.status;

  -- 2. Upsert all 10 Player-Readable Questions (no answer hints in options)
  insert into public.questions (id, quiz_id, position, question_text, options, timer_seconds, points)
  values
    (
      '11111111-1111-4111-8111-000000000201',
      v_quiz_id,
      0,
      'ભુજમાં આવેલો કયો પ્રસિદ્ધ મહેલ યુરોપિયન આર્કિટેક્ચર અને અરીસાના અદભુત કારીગરી વાળા ‘હોલ ઓફ મિરર્સ’ માટે ઓળખાય છે?',
      '[{"id":"a","text":"પ્રાગ મહેલ"},{"id":"b","text":"આયના મહેલ"},{"id":"c","text":"શરદ બાગ પેલેસ"},{"id":"d","text":"રાવ લખપતજીની છત્રી"}]'::jsonb,
      20,
      1000
    ),
    (
      '11111111-1111-4111-8111-000000000202',
      v_quiz_id,
      1,
      'ભુજ શહેરની મધ્યમાં આવેલી ટેકરી પર બિરાજમાન કયા મંદિર પરથી ભુજ શહેરનું નામ પડ્યું હોવાનું માનવામાં આવે છે?',
      '[{"id":"a","text":"ભુજિયા કિલ્લો - ભુજંગ નાગ મંદિર"},{"id":"b","text":"હમીરસરી માતા મંદિર"},{"id":"c","text":"ત્રિકમ સાહેબ મંદિર"},{"id":"d","text":"આશાપુરા માતાજી મંદિર"}]'::jsonb,
      20,
      1000
    ),
    (
      '11111111-1111-4111-8111-000000000203',
      v_quiz_id,
      2,
      'ભુજ અને સમગ્ર કચ્છની સૌથી લોકપ્રિય સ્ટ્રીટ ફૂડ વાનગી કઈ છે, જે દાડમના દાણા, મસાલા અને તીખી-મીઠી ચટણી સાથે પીરસાય છે?',
      '[{"id":"a","text":"સેવ ઉસળ"},{"id":"b","text":"કચ્છી દાબેલી (ડબલ રોટી)"},{"id":"c","text":"દાળ પકવાન"},{"id":"d","text":"લોચો"}]'::jsonb,
      20,
      1000
    ),
    (
      '11111111-1111-4111-8111-000000000204',
      v_quiz_id,
      3,
      'ભુજ શહેરના હૃદય સમાન ઐતિહાસિક તળાવ કયું છે, જે ઓગણવાથી શહેરમાં લાડુ વહેંચવાની પરંપરા છે?',
      '[{"id":"a","text":"હમીરસર તળાવ"},{"id":"b","text":"રણમલ તળાવ"},{"id":"c","text":"નળ સરોવર"},{"id":"d","text":"પ્રાગસર તળાવ"}]'::jsonb,
      20,
      1000
    ),
    (
      '11111111-1111-4111-8111-000000000205',
      v_quiz_id,
      4,
      '2001ના ભૂકંપના દિવંગતોની યાદમાં ભુજિયો ડુંગરની તળેટીમાં કયું વિશાળ સ્મારક અને અત્યાધુનિક મ્યુઝિયમ બનાવવામાં આવ્યું છે?',
      '[{"id":"a","text":"વંદે માતરમ મેમોરિયલ"},{"id":"b","text":"સ્મૃતિવન અર્થક્વેક મેમોરિયલ"},{"id":"c","text":"કચ્છ મ્યુઝિયમ"},{"id":"d","text":"શહીદ સ્મારક"}]'::jsonb,
      20,
      1000
    ),
    (
      '11111111-1111-4111-8111-000000000206',
      v_quiz_id,
      5,
      'ભુજમાં મીઠાઈના શોખીનો માટે કંદોઈ વેલજી કારાની કઈ પરંપરાગત મીઠાઈ સૌથી વધુ વખણાય છે?',
      '[{"id":"a","text":"ગુલાબ પાક અને પેંડા"},{"id":"b","text":"કાજુ કતરી"},{"id":"c","text":"ઘેવર"},{"id":"d","text":"બુંદીના લાડુ"}]'::jsonb,
      20,
      1000
    ),
    (
      '11111111-1111-4111-8111-000000000207',
      v_quiz_id,
      6,
      'ગુજરાતનું સૌથી જૂનું મ્યુઝિયમ (સ્થાપના 1877) ભુજમાં હમીરસર તળાવ પાસે આવેલું છે, તેનું નામ શું છે?',
      '[{"id":"a","text":"કચ્છ મ્યુઝિયમ (Kutch Museum)"},{"id":"b","text":"બાર્ટોન મ્યુઝિયમ"},{"id":"c","text":"કલ્યાણેશ્વર મ્યુઝિયમ"},{"id":"d","text":"દરબાર હોલ મ્યુઝિયમ"}]'::jsonb,
      30,
      1500
    ),
    (
      '11111111-1111-4111-8111-000000000208',
      v_quiz_id,
      7,
      'ભુજમાં સુવર્ણ અને આરસપહાણની અદ્ભુત કોતરણી સાથે બનેલું ભવ્ય વિશાળ નવનિર્મિત મંદિર કયું છે?',
      '[{"id":"a","text":"શ્રી સ્વામિનારાયણ મંદિર (નવું)"},{"id":"b","text":"મહાદેવ મંદિર"},{"id":"c","text":"સૂર્ય મંદિર"},{"id":"d","text":"અંબાજી મંદિર"}]'::jsonb,
      20,
      1000
    ),
    (
      '11111111-1111-4111-8111-000000000209',
      v_quiz_id,
      8,
      'ભુજ પાસે ભુજોડીમાં ભારતીય સ્વતંત્રતા સંગ્રામ અને સંસદ ભવન જેવી પ્રતિકૃતિ ધરાવતું કયું પ્રખ્યાત પ્રવાસન સ્થળ આવેલું છે?',
      '[{"id":"a","text":"હીરા લક્ષ્મી ક્રાફ્ટ પાર્ક"},{"id":"b","text":"વંદે માતરમ્ મેમોરિયલ"},{"id":"c","text":"શ્યામજી કૃષ્ણ વર્મા મેમોરિયલ"},{"id":"d","text":"કચ્છી કલા કેન્દ્ર"}]'::jsonb,
      30,
      1500
    ),
    (
      '11111111-1111-4111-8111-000000000210',
      v_quiz_id,
      9,
      'ભુજના કયા પેલેસમાં 45 મીટર ઊંચો ઘડિયાળનો ટાવર (Clock Tower) આવેલો છે, જેના પરથી સમગ્ર ભુજ શહેરનો નજારો જોઈ શકાય છે?',
      '[{"id":"a","text":"પ્રાગ મહેલ (Prag Mahal)"},{"id":"b","text":"આયના મહેલ"},{"id":"c","text":"વિજય વિલાસ પેલેસ"},{"id":"d","text":"શરદ બાગ"}]'::jsonb,
      30,
      1500
    )
  on conflict (id) do update
  set
    position = excluded.position,
    question_text = excluded.question_text,
    options = excluded.options,
    timer_seconds = excluded.timer_seconds,
    points = excluded.points;

  -- 3. Upsert Isolated Answer Keys & Explanations (strictly protected by RLS)
  insert into public.quiz_answer_keys (question_id, quiz_id, correct_option_id, explanation)
  values
    (
      '11111111-1111-4111-8111-000000000201',
      v_quiz_id,
      'b',
      'આયના મહેલ (18મી સદીમાં મહારાઓ લખપતજી દ્વારા નિર્મિત) તેની અદભુત અરીસાની કારીગરી અને ‘હોલ ઓફ મિરર્સ’ માટે પ્રસિદ્ધ છે.'
    ),
    (
      '11111111-1111-4111-8111-000000000202',
      v_quiz_id,
      'a',
      'ભુજિયા ડુંગર પર આવેલા ભુજંગ નાગ મંદિર પરથી ભુજ શહેરનું નામ પડ્યું હોવાનું માનવામાં આવે છે.'
    ),
    (
      '11111111-1111-4111-8111-000000000203',
      v_quiz_id,
      'b',
      'કચ્છી દાબેલી (ડબલ રોટી) મસાલા બટાકા, દાડમના દાણા, મસાલા શીંગ અને તીખી-મીઠી ચટણી સાથે કચ્છની ઓળખ સમાન વાનગી છે.'
    ),
    (
      '11111111-1111-4111-8111-000000000204',
      v_quiz_id,
      'a',
      'હમીરસર તળાવ ભુજનું હૃદય ગણાય છે; વરસાદમાં તે છલકાય (ઓગણે) ત્યારે ભુજમાં લાડુ વહેંચી ઉજવણી કરવાની પરંપરા છે.'
    ),
    (
      '11111111-1111-4111-8111-000000000205',
      v_quiz_id,
      'b',
      'સ્મૃતિવન અર્થક્વેક મેમોરિયલ 2001ના કચ્છ ભૂકંપના દિવંગતોની યાદમાં ભુજિયા ડુંગર પર બનાવવામાં આવેલું અત્યાધુનિક સ્મારક છે.'
    ),
    (
      '11111111-1111-4111-8111-000000000206',
      v_quiz_id,
      'a',
      'ભુજમાં કંદોઈ વેલજી કારાનો પરંપરાગત ગુલાબ પાક અને પેંડા મીઠાઈના શોખીનોમાં અત્યંત વખણાય છે.'
    ),
    (
      '11111111-1111-4111-8111-000000000207',
      v_quiz_id,
      'a',
      '1877માં સ્થપાયેલું કચ્છ મ્યુઝિયમ ગુજરાતનું સૌથી જૂનું સંગ્રહાલય છે, જે હમીરસર તળાવ પાસે આવેલું છે.'
    ),
    (
      '11111111-1111-4111-8111-000000000208',
      v_quiz_id,
      'a',
      'ભુજનું નવનિર્મિત શ્રી સ્વામિનારાયણ મંદિર સુવર્ણ અને આરસપહાણની ભવ્ય કોતરણી માટે પ્રખ્યાત છે.'
    ),
    (
      '11111111-1111-4111-8111-000000000209',
      v_quiz_id,
      'b',
      'ભુજોડીમાં આવેલું વંદે માતરમ્ મેમોરિયલ સંસદ ભવનની પ્રતિકૃતિ અને ભારતીય સ્વતંત્રતા સંગ્રામની પ્રસ્તુતિ માટે પ્રસિદ્ધ છે.'
    ),
    (
      '11111111-1111-4111-8111-000000000210',
      v_quiz_id,
      'a',
      'પ્રાગ મહેલમાં 45 મીટર ઊંચો ઘડિયાળનો ટાવર (Clock Tower) આવેલો છે, જ્યાંથી સમગ્ર ભુજ શહેરનો નજારો જોઈ શકાય છે.'
    )
  on conflict (question_id) do update
  set
    correct_option_id = excluded.correct_option_id,
    explanation = excluded.explanation;

  -- Ensure question_count reflects all 10 questions
  update public.quizzes
  set question_count = (select count(*)::integer from public.questions where quiz_id = v_quiz_id)
  where id = v_quiz_id;
end;
$$;
