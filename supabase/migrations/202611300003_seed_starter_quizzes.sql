-- Dhiren Pathak Present Quiz Mitra Seed Migration: 3 Multilingual Starter Quizzes
-- Safe to run multiple times (idempotent via deterministic UUIDs).
-- Run in Supabase Dashboard -> SQL Editor -> New query -> Run.

do $$
declare
  v_owner_id uuid;
  v_cat_science uuid;
  v_cat_history uuid;
  v_cat_math uuid;
  v_qz_solar constant uuid := '11111111-1111-4111-8111-000000000201';
  v_qz_heritage constant uuid := '11111111-1111-4111-8111-000000000202';
  v_qz_math constant uuid := '11111111-1111-4111-8111-000000000203';
begin
  select id into v_owner_id
  from public.profiles
  order by (role = 'admin') desc, created_at asc
  limit 1;

  if v_owner_id is null then
    raise exception 'No user found in public.profiles. Please sign up first.';
  end if;

  select id into v_cat_science from public.categories where slug = 'science' limit 1;
  select id into v_cat_history from public.categories where slug = 'history-culture' limit 1;
  select id into v_cat_math from public.categories where slug = 'math-logic' limit 1;

  -- ── 1. Solar System & Space Exploration (English) ──────────────────────────
  insert into public.quizzes (id, owner_id, category_id, title, description, language, cover_image_url, visibility, status)
  values (
    v_qz_solar, v_owner_id, v_cat_science,
    'Solar System & Space Exploration',
    'Test your knowledge of planets, orbital mechanics, and iconic missions from ISRO and global space agencies.',
    'en',
    '/src/assets/images/cover_science_cosmos_1796012008923.jpg',
    'public', 'published'
  )
  on conflict (id) do update set
    category_id = excluded.category_id,
    title = excluded.title,
    description = excluded.description,
    language = excluded.language,
    cover_image_url = excluded.cover_image_url,
    visibility = 'public',
    status = 'published';

  delete from public.questions where quiz_id = v_qz_solar;

  insert into public.questions (id, quiz_id, position, question_text, options, timer_seconds, points) values
    ('22222222-2222-4222-8222-000000000201', v_qz_solar, 0,
      'Which planet in our solar system has the largest number of confirmed moons?',
      '[{"id":"a","text":"Jupiter"},{"id":"b","text":"Saturn"},{"id":"c","text":"Uranus"},{"id":"d","text":"Neptune"}]'::jsonb,
      20, 1000),
    ('22222222-2222-4222-8222-000000000202', v_qz_solar, 1,
      'Which lunar region did Chandrayaan-3 successfully land near in August 2023?',
      '[{"id":"a","text":"Sea of Tranquility"},{"id":"b","text":"North Polar Basin"},{"id":"c","text":"South Polar Region"},{"id":"d","text":"Ocean of Storms"}]'::jsonb,
      20, 1000),
    ('22222222-2222-4222-8222-000000000203', v_qz_solar, 2,
      'Approximately how long does sunlight take to travel from the Sun to Earth?',
      '[{"id":"a","text":"8 seconds"},{"id":"b","text":"8 minutes 20 seconds"},{"id":"c","text":"42 minutes"},{"id":"d","text":"2 hours"}]'::jsonb,
      10, 1500),
    ('22222222-2222-4222-8222-000000000204', v_qz_solar, 3,
      'Which gas makes up roughly 78% of Earth''s atmosphere?',
      '[{"id":"a","text":"Oxygen"},{"id":"b","text":"Carbon Dioxide"},{"id":"c","text":"Argon"},{"id":"d","text":"Nitrogen"}]'::jsonb,
      10, 500);

  insert into public.quiz_answer_keys (question_id, quiz_id, correct_option_id, explanation) values
    ('22222222-2222-4222-8222-000000000201', v_qz_solar, 'b', 'Saturn leads the solar system with over 140 confirmed moons, including Titan and Enceladus.'),
    ('22222222-2222-4222-8222-000000000202', v_qz_solar, 'c', 'Chandrayaan-3 made India the first country to achieve a soft landing near the Moon''s south polar region.'),
    ('22222222-2222-4222-8222-000000000203', v_qz_solar, 'b', 'Light travels roughly 150 million km from the Sun to Earth in about 500 seconds (8 minutes 20 seconds).'),
    ('22222222-2222-4222-8222-000000000204', v_qz_solar, 'd', 'Dry air on Earth consists of approximately 78% nitrogen and 21% oxygen.');

  -- ── 2. Indian Heritage & Architecture (Hindi) ──────────────────────────────
  insert into public.quizzes (id, owner_id, category_id, title, description, language, cover_image_url, visibility, status)
  values (
    v_qz_heritage, v_owner_id, v_cat_history,
    'भारतीय विरासत और स्थापत्य कला',
    'भारत की ऐतिहासिक बावड़ियों, शास्त्रीय कला और यूनेस्को विश्व धरोहर स्थलों पर आधारित रोचक प्रश्नोत्तरी।',
    'hi',
    '/src/assets/images/cover_india_heritage_1796012008448.jpg',
    'public', 'published'
  )
  on conflict (id) do update set
    category_id = excluded.category_id,
    title = excluded.title,
    description = excluded.description,
    language = excluded.language,
    cover_image_url = excluded.cover_image_url,
    visibility = 'public',
    status = 'published';

  delete from public.questions where quiz_id = v_qz_heritage;

  insert into public.questions (id, quiz_id, position, question_text, options, timer_seconds, points) values
    ('22222222-2222-4222-8222-000000000301', v_qz_heritage, 0,
      'रानी की वाव (Rani ki Vav) भारत के किस राज्य में स्थित है?',
      '[{"id":"a","text":"राजस्थान"},{"id":"b","text":"गुजरात"},{"id":"c","text":"मध्य प्रदेश"},{"id":"d","text":"महाराष्ट्र"}]'::jsonb,
      20, 1000),
    ('22222222-2222-4222-8222-000000000302', v_qz_heritage, 1,
      'कोणार्क का प्रसिद्ध सूर्य मंदिर किस राज्य में है?',
      '[{"id":"a","text":"ओडिशा"},{"id":"b","text":"तमिलनाडु"},{"id":"c","text":"कर्नाटक"},{"id":"d","text":"असम"}]'::jsonb,
      20, 1000),
    ('22222222-2222-4222-8222-000000000303', v_qz_heritage, 2,
      'अजंता की गुफाएँ मुख्य रूप से किस कला परंपरा से जुड़ी हैं?',
      '[{"id":"a","text":"बौद्ध भित्ति चित्र और शिल्प"},{"id":"b","text":"यूनानी स्थापत्य"},{"id":"c","text":"रोमन मोज़ेक"},{"id":"d","text":"आधुनिक कांच कला"}]'::jsonb,
      30, 1500);

  insert into public.quiz_answer_keys (question_id, quiz_id, correct_option_id, explanation) values
    ('22222222-2222-4222-8222-000000000301', v_qz_heritage, 'b', 'रानी की वाव गुजरात के पाटण शहर में स्थित एक प्रसिद्ध यूनेस्को विश्व धरोहर स्थल है।'),
    ('22222222-2222-4222-8222-000000000302', v_qz_heritage, 'a', 'कोणार्क सूर्य मंदिर ओडिशा में स्थित है और इसे 13वीं शताब्दी में बनवाया गया था।'),
    ('22222222-2222-4222-8222-000000000303', v_qz_heritage, 'a', 'अजंता की गुफाएँ प्राचीन बौद्ध भित्ति चित्रों और पत्थर की नक्काशी के लिए विश्व प्रसिद्ध हैं।');

  -- ── 3. Math & Logic Challenge (Gujarati) ───────────────────────────────────
  insert into public.quizzes (id, owner_id, category_id, title, description, language, cover_image_url, visibility, status)
  values (
    v_qz_math, v_owner_id, v_cat_math,
    'ગણિત અને તર્કશાસ્ત્ર ચેલેન્જ',
    'ઝડપી ગણતરી, ભૂમિતિ અને તાર્કિક શ્રેણીઓ માટે ગુજરાતીમાં મજેદાર પ્રશ્નોત્તરી.',
    'gu',
    '/src/assets/images/cover_math_logic_1796012009734.jpg',
    'public', 'published'
  )
  on conflict (id) do update set
    category_id = excluded.category_id,
    title = excluded.title,
    description = excluded.description,
    language = excluded.language,
    cover_image_url = excluded.cover_image_url,
    visibility = 'public',
    status = 'published';

  delete from public.questions where quiz_id = v_qz_math;

  insert into public.questions (id, quiz_id, position, question_text, options, timer_seconds, points) values
    ('22222222-2222-4222-8222-000000000401', v_qz_math, 0,
      'ત્રિકોણના ત્રણેય આંતરિક ખૂણાઓનો સરવાળો કેટલા અંશ થાય છે?',
      '[{"id":"a","text":"90°"},{"id":"b","text":"180°"},{"id":"c","text":"270°"},{"id":"d","text":"360°"}]'::jsonb,
      10, 1000),
    ('22222222-2222-4222-8222-000000000402', v_qz_math, 1,
      'શ્રેણી 2, 6, 12, 20, 30, ... માં આગળની સંખ્યા કઈ આવશે?',
      '[{"id":"a","text":"40"},{"id":"b","text":"42"},{"id":"c","text":"44"},{"id":"d","text":"48"}]'::jsonb,
      20, 1500),
    ('22222222-2222-4222-8222-000000000403', v_qz_math, 2,
      'સૌથી નાની અવિભાજ્ય (Prime) સંખ્યા કઈ છે?',
      '[{"id":"a","text":"0"},{"id":"b","text":"1"},{"id":"c","text":"2"},{"id":"d","text":"3"}]'::jsonb,
      10, 500);

  insert into public.quiz_answer_keys (question_id, quiz_id, correct_option_id, explanation) values
    ('22222222-2222-4222-8222-000000000401', v_qz_math, 'b', 'યુક્લિડિયન ભૂમિતિમાં કોઈપણ ત્રિકોણના ત્રણ ખૂણાઓનો સરવાળો હંમેશા 180° હોય છે.'),
    ('22222222-2222-4222-8222-000000000402', v_qz_math, 'b', 'તફાવત +4, +6, +8, +10, +12 પ્રમાણે વધે છે, તેથી 30 + 12 = 42.'),
    ('22222222-2222-4222-8222-000000000403', v_qz_math, 'c', '2 એ સૌથી નાની અને એકમાત્ર બેકી અવિભાજ્ય સંખ્યા છે.');
end $$;
