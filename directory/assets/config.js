/*
 * Casino Advantage Play Directory — public configuration.
 *
 * reportEndpoint: null means the report dialog is local-only. Nothing is sent.
 * To wire a backend later, set this to a public HTTPS endpoint that accepts a
 * JSON POST. Do not put API keys, tokens, or secrets in this file: it is public.
 *
 * The directory never sends a report automatically. The send button only
 * appears when reportEndpoint is a non-empty string, and it only runs after a
 * person explicitly clicks it.
 */
window.CASINO_DIRECTORY_CONFIG = {
  reportEndpoint: null,
  reportMethod: 'POST',
  staleAfterDays: 180,
  dataUrl: '/data/casinos.json'
};
