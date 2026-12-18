-- Private label workspace. No anon/authenticated access to the data APIs.
create table public.label_studio_workspaces (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  version integer not null default 0,
  data jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.label_studio_workspaces enable row level security;
revoke all on public.label_studio_workspaces from public, anon, authenticated;
grant select, insert, update on public.label_studio_workspaces to service_role;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('label-studio-private','label-studio-private',false,47185920,
 array['image/jpeg','image/png','image/webp','audio/mpeg','audio/wav','audio/x-wav','video/mp4']);
-- A restrictive policy rejects access even if broader application policies
-- grant files in other buckets. The server issues short-lived signed links.
create policy label_studio_server_only on storage.objects as restrictive
  for all to anon, authenticated
  using (bucket_id <> 'label-studio-private')
  with check (bucket_id <> 'label-studio-private');
