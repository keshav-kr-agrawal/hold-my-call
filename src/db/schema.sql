-- Section 7 of the build context, as tables. The rules listed there are enforced here,
-- in the database, so no code path can skip them.

create table if not exists users (
  id uuid primary key,
  phone_e164 text not null unique,
  display_name text,
  language text not null default 'en-US',
  created_at timestamptz not null,
  spend_cap_per_day integer,
  blocked_at timestamptz
);

create table if not exists briefs (
  id uuid primary key,
  user_id uuid not null references users(id),
  intent text not null check (intent in ('cancel','chase','book','complain','ask_status','other')),
  need text not null,
  target_number_e164 text not null,
  target_label text not null,
  account_identifiers text,               -- AES-256-GCM ciphertext of [{label, value}]
  forbidden_actions jsonb not null default '[]',
  preferred_outcome text,
  notes text,
  handoff_line text,                      -- the one sentence spoken to the representative
  created_at timestamptz not null,
  confirmed_at timestamptz
);

create table if not exists errands (
  id uuid primary key,
  brief_id uuid not null references briefs(id),
  user_id uuid not null references users(id),
  status text not null check (status in ('queued','dialing','in_menu','on_hold','human_detected','bridging','connected','completed','failed','abandoned')),
  attempts integer not null default 0,
  created_at timestamptz not null,
  started_at timestamptz,
  ended_at timestamptz,
  outcome_code text,
  outcome_note text,
  reference_number text,
  spend_cents numeric(12,4) not null default 0,
  report_token text not null unique,
  report_code text not null,
  disputed_at timestamptz,
  runtime jsonb not null default '{}',    -- enough to resume after a restart
  metrics jsonb not null default '{}',
  constraint finished_errands_have_an_outcome
    check (status not in ('completed','failed','abandoned') or outcome_code is not null)
);
create index if not exists errands_open on errands(status) where status not in ('completed','failed','abandoned');
create index if not exists errands_user on errands(user_id, created_at desc);

create table if not exists call_legs (
  id uuid primary key,
  errand_id uuid not null references errands(id),
  role text not null check (role in ('user','target','bridge')),
  call_sid text not null unique,
  from_e164 text not null,
  to_e164 text not null,
  direction text not null check (direction in ('inbound','outbound')),
  started_at timestamptz not null,
  answered_at timestamptz,
  ended_at timestamptz,
  status text not null,
  recording_sid text,
  recording_url text,
  transcript_url text,
  cost_cents numeric(12,4) not null default 0
);
create index if not exists call_legs_errand on call_legs(errand_id);

create table if not exists menu_nodes (
  id uuid primary key,
  errand_id uuid references errands(id),
  target_number_e164 text not null,
  intent text not null,
  captured_at timestamptz not null,
  expires_at timestamptz not null,
  transcript text not null,
  options jsonb not null,
  chosen_digit text,
  chosen_label text,
  confidence real not null,
  chosen_by text not null,                -- rules, model, learned, fallback
  worked boolean not null default false,  -- true once this path reached a person
  source_call_sid text
);
create index if not exists menu_nodes_number on menu_nodes(target_number_e164, intent, captured_at desc);

create table if not exists hold_periods (
  id uuid primary key,
  call_leg_id uuid not null references call_legs(id),
  started_at timestamptz not null,
  ended_at timestamptz,
  kind text not null check (kind in ('music','silence','announcement','survey','unknown')),
  human_confidence real not null default 0
);

create table if not exists handoffs (
  id uuid primary key,
  errand_id uuid not null references errands(id),
  detected_at timestamptz not null,
  first_words text not null,
  confidence real not null,
  bridge_started_at timestamptz,
  bridge_ended_at timestamptz,
  user_answered boolean not null default false,
  callback_number_taken text
);

create table if not exists reports (
  id uuid primary key,
  errand_id uuid not null unique references errands(id),
  summary text not null,
  menu_path jsonb not null,
  hold_seconds integer not null,
  outcome text not null,
  reference_number text,
  recording_url text,
  transcript_url text,
  created_at timestamptz not null,
  shared_with uuid[] not null default '{}'
);

create table if not exists transcript_lines (
  id bigint generated always as identity primary key,
  errand_id uuid not null references errands(id),
  at timestamptz not null,
  speaker text not null check (speaker in ('line','agent','user','event')),
  text text not null
);
create index if not exists transcript_errand on transcript_lines(errand_id, id);

create table if not exists spend_ledger (
  id uuid primary key,
  errand_id uuid references errands(id),
  leg_id uuid references call_legs(id),
  user_id uuid references users(id),
  kind text not null check (kind in ('voice','relay','recording','transcription','conference','stream','amd','sms','llm')),
  units numeric(14,4) not null,
  unit_price numeric(14,8) not null,      -- cents
  amount_cents numeric(12,4) not null,
  at timestamptz not null
);
create index if not exists spend_at on spend_ledger(at);

create table if not exists audit_events (
  id uuid primary key,
  actor text not null check (actor in ('user','operator','agent')),
  action text not null,
  object_type text not null,
  object_id text not null,
  payload_hash text not null,
  at timestamptz not null
);

create table if not exists reminders (
  id uuid primary key,
  errand_id uuid not null references errands(id),
  due_at timestamptz not null,
  sent_at timestamptz
);

-- An errand written on the website, waiting for its author to call in and confirm it.
create table if not exists drafts (
  id uuid primary key,
  code text not null,
  token text not null unique,
  body text not null,                     -- AES-256-GCM ciphertext of the form
  created_at timestamptz not null,
  expires_at timestamptz not null,
  errand_id uuid references errands(id)
);
create index if not exists drafts_code on drafts(code, expires_at);

-- What a business said it would do, in its own words, and whether it did.
create table if not exists promises (
  id uuid primary key,
  errand_id uuid not null references errands(id),
  quote text not null,
  who text,
  said_at timestamptz not null,
  due_at timestamptz not null,
  dated boolean not null,                 -- false: they gave no date, so due_at is only when to ask
  status text not null default 'waiting' check (status in ('waiting','kept','broken','dropped')),
  ask_at timestamptz,                     -- when to ring the customer next, null when settled or given up
  asks integer not null default 0,
  call_sid text,
  chased_by uuid references errands(id),  -- the call that quoted it back to them
  unique (errand_id, quote)
);
create index if not exists promises_due on promises(ask_at) where status = 'waiting';
create index if not exists promises_chased on promises(chased_by);

-- Moved forward by any pause, so said_at minus this is a position in the audio.
alter table call_legs add column if not exists recording_started_at timestamptz;

create table if not exists blocklist (
  number_e164 text primary key,
  reason text not null,
  created_at timestamptz not null
);

create or replace function require_confirmed_brief() returns trigger as $$
begin
  if new.status <> 'queued' and not exists (select 1 from briefs where id = new.brief_id and confirmed_at is not null) then
    raise exception 'errand % cannot start: its brief is not confirmed', new.id;
  end if;
  return new;
end $$ language plpgsql;
create or replace trigger errand_needs_confirmed_brief before insert or update on errands
  for each row execute function require_confirmed_brief();

create or replace function refuse_change() returns trigger as $$
begin
  raise exception '% is append only', tg_table_name;
end $$ language plpgsql;
create or replace trigger audit_is_append_only before update or delete on audit_events
  for each row execute function refuse_change();
create or replace trigger ledger_is_append_only before update or delete on spend_ledger
  for each row execute function refuse_change();

create or replace function keep_open_recordings() returns trigger as $$
begin
  if old.recording_sid is not null and new.recording_sid is null and exists (
    select 1 from errands where id = old.errand_id
      and (disputed_at is not null or status not in ('completed','failed','abandoned'))
  ) then
    raise exception 'recording kept: its errand is open or disputed';
  end if;
  return new;
end $$ language plpgsql;
create or replace trigger recordings_outlive_disputes before update on call_legs
  for each row execute function keep_open_recordings();
