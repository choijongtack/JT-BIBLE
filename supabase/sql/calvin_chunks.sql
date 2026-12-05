-- Calvin Institutes PDF chunks and full-text search
create table if not exists public.calvin_chunks (
  id uuid primary key default gen_random_uuid(),
  source_pdf text not null,
  page_from int not null,
  page_to int not null,
  chunk_index int not null,
  content text not null,
  search_vector tsvector generated always as (to_tsvector('english', coalesce(content, ''))) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (source_pdf, page_from, page_to, chunk_index)
);

create index if not exists calvin_chunks_search_vector_idx
  on public.calvin_chunks using gin (search_vector);

create index if not exists calvin_chunks_page_idx
  on public.calvin_chunks (page_from, page_to);

create or replace function public.search_calvin_chunks(
  query_text text,
  match_count int default 5
)
returns table (
  id uuid,
  page_from int,
  page_to int,
  content text,
  rank real
)
language sql
stable
as $$
  with params as (
    select
      greatest(1, least(coalesce(match_count, 5), 20)) as lim,
      websearch_to_tsquery('english', coalesce(query_text, '')) as strict_tsq,
      plainto_tsquery('english', coalesce(query_text, '')) as ptq
  ),
  parsed as (
    select
      lim,
      strict_tsq,
      array_remove(string_to_array(ptq::text, ' & '), '') as tokens,
      case
        when ptq::text = '' then null::tsquery
        else replace(ptq::text, ' & ', ' | ')::tsquery
      end as or_tsq
    from params
  ),
  strict_hits as (
    select
      c.id,
      c.page_from,
      c.page_to,
      c.content,
      (100.0 + ts_rank_cd(c.search_vector, p.strict_tsq))::real as rank
    from public.calvin_chunks c, parsed p
    where p.strict_tsq <> ''::tsquery
      and c.search_vector @@ p.strict_tsq
    order by rank desc, c.page_from asc
    limit (select lim from parsed)
  ),
  relaxed_candidates as (
    select
      c.id,
      c.page_from,
      c.page_to,
      c.content,
      (
        (select count(*) from unnest(p.tokens) tok where c.search_vector @@ (tok::tsquery))::real
        + ts_rank_cd(c.search_vector, p.or_tsq)::real
      )::real as rank
    from public.calvin_chunks c, parsed p
    where (select count(*) from strict_hits) < (select lim from parsed)
      and p.or_tsq is not null
      and c.search_vector @@ p.or_tsq
      and not exists (select 1 from strict_hits s where s.id = c.id)
    order by rank desc, c.page_from asc
    limit (select lim from parsed)
  ),
  combined as (
    select * from strict_hits
    union all
    select * from relaxed_candidates
  )
  select id, page_from, page_to, content, rank
  from combined
  order by rank desc, page_from asc
  limit greatest(1, least(coalesce(match_count, 5), 20));
$$;

alter table public.calvin_chunks enable row level security;

drop policy if exists "read calvin chunks" on public.calvin_chunks;
create policy "read calvin chunks"
on public.calvin_chunks
for select
to authenticated
using (true);

