/*
 * Casino Advantage Play Directory — public configuration.
 *
 * reportEndpoint: null keeps the send button off in this repository. A local
 * preview server may inject this file and replace the named reportEndpoint and
 * reportPublishableKey values with a local/project endpoint and a publishable
 * browser key. Never put a secret/service key in this file: it is public.
 *
 * reportEndpointProduction is the deployed project RPC endpoint. It is only
 * used when reportPublishableKey is non-empty. The publishable key is not a
 * secret, but it is intentionally left empty here so the static site never
 * submits to production on its own.
 *
 * reportEmail is the manual fallback address. It is only used when a person
 * clicks "Email report": the browser opens a mailto: link in the user's own
 * mail app. This page never sends the message, never posts it, and never
 * records a submission. Leave it as an empty string to hide the email
 * fallback.
 *
 * The directory never sends a report automatically. The send button only
 * appears when both an endpoint and a publishable key are configured, and it
 * only runs after a person explicitly clicks it.
 */
window.CASINO_DIRECTORY_CONFIG = {
  reportEndpoint: null,
  reportEndpointProduction: 'https://cbivieystulfykrwbygm.supabase.co/rest/v1/rpc/submit_directory_report',
  reportPublishableKey: 'sb_publishable_sIqXD2Qy7kcYSt78TcO47w_KqDfW-vK',
  reportMethod: 'POST',
  reportTimeoutMs: 12000,
  reportEmail: 'contact@iamthecasino.com',
  staleAfterDays: 180,
  dataUrl: '/data/casinos.json'
};
