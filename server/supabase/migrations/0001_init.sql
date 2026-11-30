-- CallPilot cloud schema (Supabase Postgres). Apply with the Supabase CLI
-- (`supabase db push`) or paste into the SQL editor.
--
-- The server writes with the service-role key (bypasses RLS). Users may read only their
-- own rows (if a client ever queries Supabase directly); nobody but the server writes.

create table if not exists public.accounts (
  user_id uuid primary key references auth.users (id) on delete cascade,
  email text not null default '',
  plan text not null default 'trial' check (plan in ('none', 'trial', 'monthly', 'yearly', 'credits')),
  plan_status text not null default 'active' check (plan_status in ('active', 'past_due', 'canceled', 'none')),
  credits integer not null default 0 check (credits >= 0),
  trial_sessions_used integer not null default 0,
  period_minutes_used double precision not null default 0,
  period_ends_at timestamptz,
  auto_extend boolean not null default false,
  stripe_customer_id text unique,
  stripe_subscription_id text unique,
  razorpay_subscription_id text unique,
  version integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.cloud_sessions (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  source text not null check (source in ('trial', 'subscription', 'credit')),
  started_at timestamptz not null,
  ends_at timestamptz,
  minutes_used double precision not null default 0,
  last_heartbeat_at timestamptz not null,
  ended boolean not null default false
);
create index if not exists cloud_sessions_active on public.cloud_sessions (user_id) where not ended;

create table if not exists public.usage_events (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in ('audio_minutes', 'llm_tokens', 'embedding_tokens')),
  amount double precision not null,
  meta jsonb,
  created_at timestamptz not null default now()
);
create index if not exists usage_events_user_time on public.usage_events (user_id, created_at);

create table if not exists public.payments (
  event_id text primary key,
  gateway text not null check (gateway in ('stripe', 'razorpay')),
  user_id uuid not null references auth.users (id) on delete cascade,
  product text not null,
  amount bigint,
  currency text,
  reference text,
  created_at timestamptz not null default now()
);

-- One-time codes that hand a browser login to the desktop app (60 s, single use).
create table if not exists public.auth_handoffs (
  code_hash text primary key,
  payload text not null,
  expires_at timestamptz not null
);

alter table public.accounts enable row level security;
alter table public.cloud_sessions enable row level security;
alter table public.usage_events enable row level security;
alter table public.payments enable row level security;
alter table public.auth_handoffs enable row level security;

create policy "own account" on public.accounts for select using (auth.uid() = user_id);
create policy "own sessions" on public.cloud_sessions for select using (auth.uid() = user_id);
create policy "own usage" on public.usage_events for select using (auth.uid() = user_id);
create policy "own payments" on public.payments for select using (auth.uid() = user_id);
-- auth_handoffs: no policies, so only the service role can touch it.
