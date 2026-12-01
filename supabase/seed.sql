-- Initial brands. Run once after the migration (Supabase SQL editor or `supabase db seed`).
insert into public.brands (slug, name, description, settings, daily_budget_cents, monthly_budget_cents)
values
  ('cfb-university', 'CFB University', 'College football. Wordmark: COLLEGE (silver) FOOTBALL (lime).',
   '{"min_photo_px": 2160, "canvas": [1080, 1440], "licensed_images_only": true}', 400, 7500),
  ('fb-universe',    'FB_Universe',    'NFL-focused content brand (@FB_UNIVERSE).',
   '{"min_photo_px": 1080, "licensed_images_only": true}', 200, 4000)
on conflict (slug) do nothing;

-- Then load Brand DNA v1 (draft, rules proposed):
--   DATABASE_URL=... npx tsx scripts/seed-brand-dna.ts src/brands/cfb-university/brand-dna.v2.json

-- After you sign in once (so your auth user exists), make yourself owner of both brands:
--   insert into public.brand_members (brand_id, user_id, role)
--   select b.id, u.id, 'owner' from public.brands b, auth.users u
--   where u.email = 'YOUR_EMAIL' on conflict do nothing;
--
-- Supabase Auth: invite yourself from the dashboard (Authentication -> Users -> Invite),
-- because the sign-in page does not allow self-signup.
--
-- Storage: create a PRIVATE bucket named "media". Files are served via short-lived signed URLs.
