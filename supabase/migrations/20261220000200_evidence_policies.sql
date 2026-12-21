-- Kebijakan penolak eksplisit (pola yang sama dengan tabel lain; tk_lockdown_report mewajibkannya).
create policy "hanya server" on public.evidence_file as restrictive for all to anon, authenticated using (false) with check (false);
create policy "hanya server" on public.evidence_day as restrictive for all to anon, authenticated using (false) with check (false);
