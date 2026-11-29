/*
 * Casino Advantage Play Directory — public configuration.
 *
 * reportEndpoint: null means the report dialog is local-only. Nothing is sent.
 * To wire a backend later, set this to a public HTTPS endpoint that accepts a
 * JSON POST. Do not put API keys, tokens, or secrets in this file: it is public.
 *
 * reportEmail is the manual fallback address. It is only used when a person
 * clicks "Email report": the browser opens a mailto: link in the user's own mail
 * app. This page never sends the message, never posts it, and never records a
 * submission. Leave it as an empty string to hide the email fallback.
 *
 * The directory never sends a report automatically. The send button only
 * appears when reportEndpoint is a non-empty string, and it only runs after a
 * person explicitly clicks it.
 */
window.CASINO_DIRECTORY_CONFIG = {
  reportEndpoint: null,
  reportMethod: 'POST',
  reportEmail: 'contact@iamthecasino.com',
  staleAfterDays: 180,
  dataUrl: '/data/casinos.json'
};
