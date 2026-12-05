-- Web searches (/search) and audio relayed through the speech-to-text proxy are metered too.
-- Listening time is still billed by the heartbeat (audio_minutes); stt_audio_seconds records
-- the audio actually relayed, for cost tracking only.
alter table public.usage_events drop constraint if exists usage_events_kind_check;
alter table public.usage_events add constraint usage_events_kind_check check (
  kind in ('audio_minutes', 'llm_tokens', 'embedding_tokens', 'search_requests', 'stt_audio_seconds')
);

-- The per-user daily limit checks sum one kind since midnight.
create index if not exists usage_events_user_kind_time
  on public.usage_events (user_id, kind, created_at);
