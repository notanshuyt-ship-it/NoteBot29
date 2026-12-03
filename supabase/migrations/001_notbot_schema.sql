-- Notebot Supabase Schema & Row-Level Security (RLS)
-- Run this in your Supabase SQL Editor or via `supabase db push`.

create extension if not exists pgcrypto;

-- 1. Collections / Folders (e.g., "Biology", "History")
create table if not exists public.collections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  created_at timestamptz not null default now()
);

alter table public.collections enable row level security;

create policy "Users manage own collections"
  on public.collections
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- 2. Documents (Personal Library)
create table if not exists public.documents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  collection_id uuid references public.collections(id) on delete set null,
  name text not null,
  kind text not null check (kind in ('pdf', 'docx', 'txt', 'image', 'note')),
  mime_type text not null,
  size_bytes bigint not null default 0,
  status text not null check (status in ('reading', 'ready', 'partial', 'error')),
  status_message text not null default '',
  warning text,
  storage_path text,
  page_count int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_documents_user_id on public.documents(user_id, created_at desc);
alter table public.documents enable row level security;

create policy "Users manage own documents"
  on public.documents
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- 3. Extracted Document Pages & Search Index
create table if not exists public.document_pages (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.documents(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  page_number int not null,
  page_label text not null,
  text text not null default '',
  spans jsonb,
  has_exact_positions boolean not null default false,
  is_scanned_or_empty boolean not null default false,
  legibility_note text
);

create index if not exists idx_document_pages_doc on public.document_pages(document_id, page_number);
create index if not exists idx_document_pages_fts on public.document_pages using gin (to_tsvector('english', text));
alter table public.document_pages enable row level security;

create policy "Users manage own document pages"
  on public.document_pages
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- 4. Chats
create table if not exists public.chats (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null default 'New chat',
  selected_document_ids uuid[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_chats_user_id on public.chats(user_id, updated_at desc);
alter table public.chats enable row level security;

create policy "Users manage own chats"
  on public.chats
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- 5. Chat Messages
create table if not exists public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  chat_id uuid not null references public.chats(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content text not null,
  insufficient_evidence boolean not null default false,
  uncertainty_note text,
  citations jsonb,
  study_note jsonb,
  source_ids_used uuid[],
  created_at timestamptz not null default now()
);

create index if not exists idx_chat_messages_chat on public.chat_messages(chat_id, created_at asc);
alter table public.chat_messages enable row level security;

create policy "Users manage own chat messages"
  on public.chat_messages
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- 6. Daily Usage Counters (rate-limit / budget protection)
create table if not exists public.usage_counters (
  user_id uuid not null references auth.users(id) on delete cascade,
  date_key text not null,
  question_count int not null default 0,
  upload_count int not null default 0,
  updated_at timestamptz not null default now(),
  primary key (user_id, date_key)
);

alter table public.usage_counters enable row level security;

create policy "Users read own usage"
  on public.usage_counters
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- 7. Private Storage Bucket for Uploaded Files
insert into storage.buckets (id, name, public)
values ('notbot-files', 'notbot-files', false)
on conflict (id) do nothing;

create policy "Users access own storage folder"
  on storage.objects
  for all
  using (
    bucket_id = 'notbot-files'
    and auth.uid()::text = (storage.foldername(name))[1]
  )
  with check (
    bucket_id = 'notbot-files'
    and auth.uid()::text = (storage.foldername(name))[1]
  );
