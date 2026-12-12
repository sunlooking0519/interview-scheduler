-- Run only against a new, disposable PostgreSQL database using psql -X -v ON_ERROR_STOP=1 -f tests/transfer-scenarios.sql
\ir work-transfer-fixture.sql
\ir sales-transfer-fixture.sql
\ir ../supabase/sales-management-migration.sql
\ir ../supabase/migrations/20261025022333_sales_workflow.sql
\ir ../supabase/migrations/20261025031207_sales_follow_up_queue.sql
\ir ../supabase/sales-card-visit-details-migration.sql
\ir ../supabase/sales-activity-edit-migration.sql
\ir ../supabase/sales-follow-up-update-date-migration.sql
\ir ../supabase/sales-manager-workspaces-migration.sql
\ir ../supabase/sales-safe-delete-migration.sql
\ir ../supabase/sales-excel-import-migration.sql
\ir ../supabase/school-management-migration.sql
\ir ../supabase/school-follow-up-migration.sql
\ir ../supabase/work-transfer-history-migration.sql
\ir ../supabase/school-work-transfer-migration.sql
\ir ../supabase/sales-work-transfer-migration.sql
\ir ../supabase/sales-merge-migration.sql
\ir ../supabase/transfer-verification-migration.sql
\ir ../supabase/transfer-verification-migration.sql
\ir school-work-transfer.sql
update auth.users set raw_app_meta_data='{"role":"instructor"}' where id='00000000-0000-4000-8000-000000000002';
\ir sales-work-transfer.sql
\ir sales-merge.sql
\ir interview-transfer-fixture.sql
\ir ../supabase/instructor-private-interviews-migration.sql
\ir ../supabase/interview-work-transfer-migration.sql
\ir ../supabase/interview-work-transfer-migration.sql
\ir transfer-verification.sql
\ir interview-work-transfer.sql
\ir instructor-performance-fixture.sql
\ir ../supabase/instructor-performance-migration.sql
\ir ../supabase/instructor-performance-migration.sql
\ir instructor-performance.sql
\ir ../supabase/work-admin-migration.sql
\ir ../supabase/work-admin-migration.sql
\ir work-admin.sql
\ir ../supabase/proposal-library.sql
\ir ../supabase/proposal-library.sql
\ir proposal-library.sql
\ir ../supabase/proposal-recipients.sql
\ir proposal-recipients.sql
alter table scheduler.schools add column if not exists excluded_at timestamptz;
\ir ../supabase/proposal-dispatch.sql
\ir ../supabase/proposal-approval-status.sql
\ir proposal-dispatch.sql
\ir ../supabase/proposal-templates.sql
\ir ../supabase/proposal-templates.sql
\ir proposal-templates.sql
alter table scheduler.schools add column if not exists contact_phone text;
alter table scheduler.school_contact_history add column if not exists contact_phone text;
\ir ../supabase/proposal-history.sql
\ir ../supabase/proposal-history.sql
\ir proposal-history.sql
\ir ../supabase/proposal-batch.sql
\ir proposal-batch.sql
\ir ../supabase/proposal-follow-up.sql
\ir proposal-follow-up.sql
