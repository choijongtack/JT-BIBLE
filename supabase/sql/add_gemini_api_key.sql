alter table public.profiles
  add column if not exists gemini_api_key text;
