# Phase 8A — Directory reports (staged, not enabled)

Scope: `/directory/` **Report Update** only. No sign-in, payments, camera, new cloud services, or recurring jobs. The committed configuration has no project key and leaves online submit disabled. The local preview substitutes an isolated endpoint and a test-only public key; it never contacts production.

- Migration: `supabase/migrations/20261205000000_phase8a_directory_reports.sql`. The single anonymous RPC validates and inserts a report, and returns `true` on success. Neither anonymous nor signed-in visitors receive table privileges. Site database admins can review reports in the dashboard.
- Spam controls: deduplication and hard quotas (5 per property per UTC day, 200 total per UTC day, 5,000 stored). These are not a CAPTCHA or per-person limits; a flood can exhaust the shared quota, so the email option remains available. No visitor IP/contact is stored in the report table. Reports are unverified and not published automatically.
- The browser only displays submission confirmation after the confirmed response. Copy/download and email remain available; email opens a draft and never sends automatically.

## Approval gates

1. Tim approves applying **this exact SQL migration** to project `iamthecasino-prod` (`cbivieystulfykrwbygm`) and inserting/removing a clearly labeled test report. If paused at that point, Tim resumes the project in the dashboard first. Then apply in the dashboard SQL Editor, verify RLS/grants, verify the anonymous RPC acknowledges an insert, read the exact row back as admin, and remove that test row with approval. Verify the deployed site's origin can call the RPC via CORS before enabling the form.
2. Tim reviews the exact website release (including the privacy wording) and explicitly approves publishing its pinned commit to `main`. Enable only the browser-safe publishable project key in the approved release config; keep the current staging tree key-free. Never use a secret or service-role key for submission. Verify the deployed site, service-worker refresh, and the fallback. If needed, roll back by reverting the website release with approval; preserve stored reports.

No production database writes, paid upgrade, keep-alive, or push are authorized by local stage approval.
