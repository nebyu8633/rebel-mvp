-- LifeOS — read-only export of ONE user's personal data from Supabase (SQL Editor).
-- Produces a single JSON value in the same shape as the in-app backup ({version, exportedAt, db:{...}}),
-- with snake_case columns (tools/extract_from_backup.mjs accepts both shapes).
--
-- SELECT only: nothing is changed. Push subscriptions (device keys) and arena data are NOT exported.
--
-- 1) find your user id:      select id, created_at from auth.users order by created_at;
-- 2) paste it below instead of 00000000-0000-0000-0000-000000000000, run, and save the result as
--    lifeos-supabase-export.json

with me as (select '00000000-0000-0000-0000-000000000000'::uuid as uid),
t as (
  select 'settings' as c, to_jsonb(x) - 'user_id' as r from public.user_settings x, me where x.user_id = me.uid
  union all select 'goals', to_jsonb(x) - 'user_id' from public.goals x, me where x.user_id = me.uid
  union all select 'milestones', to_jsonb(x) - 'user_id' from public.milestones x, me where x.user_id = me.uid
  union all select 'objectives', to_jsonb(x) - 'user_id' from public.objectives x, me where x.user_id = me.uid
  union all select 'tasks', to_jsonb(x) - 'user_id' from public.tasks x, me where x.user_id = me.uid
  union all select 'occurrences', to_jsonb(x) - 'user_id' from public.task_occurrences x, me where x.user_id = me.uid
  union all select 'events', to_jsonb(x) - 'user_id' from public.calendar_events x, me where x.user_id = me.uid
  union all select 'habits', to_jsonb(x) - 'user_id' from public.habits x, me where x.user_id = me.uid
  union all select 'habitLogs', to_jsonb(x) - 'user_id' from public.habit_logs x, me where x.user_id = me.uid
  union all select 'meals', to_jsonb(x) - 'user_id' from public.meals x, me where x.user_id = me.uid
  union all select 'mealWeeks', to_jsonb(x) - 'user_id' from public.meal_weeks x, me where x.user_id = me.uid
  union all select 'mealPlan', to_jsonb(x) - 'user_id' from public.meal_plan_entries x, me where x.user_id = me.uid
  union all select 'groceries', to_jsonb(x) - 'user_id' from public.grocery_items x, me where x.user_id = me.uid
  union all select 'pantry', to_jsonb(x) - 'user_id' from public.pantry_items x, me where x.user_id = me.uid
  union all select 'financeAccounts', to_jsonb(x) - 'user_id' from public.finance_accounts x, me where x.user_id = me.uid
  union all select 'financeEntries', to_jsonb(x) - 'user_id' from public.finance_entries x, me where x.user_id = me.uid
  union all select 'weightLogs', to_jsonb(x) - 'user_id' from public.weight_logs x, me where x.user_id = me.uid
  union all select 'conversations', to_jsonb(x) - 'user_id' from public.goal_conversations x, me where x.user_id = me.uid
  union all select 'messages', to_jsonb(x) - 'user_id' from public.conversation_messages x, me where x.user_id = me.uid
  union all select 'profiles', to_jsonb(x) - 'user_id' from public.goal_profiles x, me where x.user_id = me.uid
  union all select 'planVersions', to_jsonb(x) - 'user_id' from public.goal_plan_versions x, me where x.user_id = me.uid
  union all select 'reminders', to_jsonb(x) - 'user_id' from public.reminders x, me where x.user_id = me.uid
  union all select 'progressRecords', to_jsonb(x) - 'user_id' from public.goal_progress_records x, me where x.user_id = me.uid
  union all select 'evidence', to_jsonb(x) - 'user_id' from public.task_evidence x, me where x.user_id = me.uid
  union all select 'xpEvents', to_jsonb(x) - 'user_id' from public.xp_events x, me where x.user_id = me.uid
  union all select 'rewards', to_jsonb(x) - 'user_id' from public.rewards x, me where x.user_id = me.uid
  union all select 'gameProfile', to_jsonb(x) - 'user_id' from public.game_profile x, me where x.user_id = me.uid
  union all select 'evaluations', to_jsonb(x) - 'user_id' from public.task_evaluations x, me where x.user_id = me.uid
)
select jsonb_pretty(jsonb_build_object(
  'version', 1,
  'source', 'supabase-sql-export',
  'exportedAt', now(),
  'db', coalesce((select jsonb_object_agg(c, recs) from (select c, jsonb_object_agg(r->>'id', r) as recs from t group by c) g), '{}'::jsonb)
)) as lifeos_export;
