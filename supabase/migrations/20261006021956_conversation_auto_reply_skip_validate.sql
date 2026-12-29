-- WA-07 follow-up (owner (1039) ב): validates whatsapp_sends_automatic_shape, re-added not valid in the previous file
-- (an 'auto_reply' row's copy of the text may be emptied once the message is recorded or ended, recorded_at set). Safe to run twice.
alter table app.whatsapp_sends validate constraint whatsapp_sends_automatic_shape;
