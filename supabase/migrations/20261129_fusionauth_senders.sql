-- Add FusionAuth as a third brand.
--
-- Brands are senders.campaign. There is no brands table. These two
-- mailboxes have no SMTP credential yet, so they are inserted disabled,
-- unwarmed, and with a zero daily limit. Warmup only picks rows that are
-- active and already have warmup_started_at set, and the send gate refuses
-- a mailbox that is inactive, unwarmed, or missing a credential.
--
-- Additive and safe to re-run. on conflict does nothing, so a later run
-- will not overwrite a mailbox that has since been configured.
-- No credential is stored here.

insert into senders (
  email, name, campaign, signature, reply_to, daily_limit, active, host, port, warmed
) values
  (
    'cam@fusionauth.io',
    'Camilo',
    'fusionauth',
    'Camilo | FusionAuth',
    'cam@fusionauth.io',
    0,
    false,
    'unconfigured',
    465,
    false
  ),
  (
    'cam@meetfusionauth.io',
    'Camilo',
    'fusionauth',
    'Camilo | FusionAuth',
    'cam@meetfusionauth.io',
    0,
    false,
    'unconfigured',
    465,
    false
  )
on conflict (email) do nothing;
