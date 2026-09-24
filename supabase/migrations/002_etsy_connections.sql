-- supabase/migrations/002_etsy_connections.sql
-- Stores Etsy OAuth tokens per user (one connection per user)

create table etsy_connections (
  id               uuid primary key default uuid_generate_v4(),
  user_id          uuid references auth.users(id) on delete cascade not null unique,
  access_token     text not null,
  refresh_token    text not null,
  etsy_user_id     text not null,
  shop_id          text,
  shop_name        text,
  token_expires_at timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

alter table etsy_connections enable row level security;

create policy "etsy_connections: owner only" on etsy_connections
  using  (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create index on etsy_connections (user_id);

create trigger set_etsy_connections_updated_at
  before update on etsy_connections
  for each row execute function set_updated_at();
