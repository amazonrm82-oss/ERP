-- ECM-03: validate the two check constraints 021931 added NOT VALID (a separate file, so the scan does not run under the
-- add's ACCESS EXCLUSIVE lock; RVW-136). Safe to run twice.
alter table public.messages validate constraint messages_channel;
alter table public.conversation_states validate constraint conversation_states_channels;
