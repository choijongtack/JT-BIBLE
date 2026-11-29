alter table public.profiles
  drop column if exists perplexity_api_key;

update public.study_sessions
  set ai_model = 'gemini'
  where ai_model = 'perplexity';

alter table public.study_sessions
  drop constraint if exists study_sessions_ai_model_check;

alter table public.study_sessions
  add constraint study_sessions_ai_model_check
  check (ai_model in ('gemini', 'chatgpt'));
