-- supabase/migrations/001_initial_schema.sql

create extension if not exists "uuid-ossp";

-- Auto-update updated_at on row modification
create or replace function set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- projects
create table projects (
  id uuid primary key default uuid_generate_v4(),
  user_id uuid references auth.users(id) on delete cascade not null,
  name text not null,
  source_type text not null check (source_type in ('excel', 'png')),
  status text not null default 'draft' check (status in ('draft','processing','ready','failed','completed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table projects enable row level security;
create policy "projects: owner only" on projects
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- designs
create table designs (
  id uuid primary key default uuid_generate_v4(),
  project_id uuid references projects(id) on delete cascade not null,
  source_type text not null check (source_type in ('excel', 'png')),
  original_url text,
  cloudinary_public_id text,
  preview_url text,
  status text not null default 'pending' check (status in ('pending','loaded','failed','selected','generated')),
  is_selected boolean not null default false,
  error_message text,
  created_at timestamptz not null default now()
);
alter table designs enable row level security;
create policy "designs: owner via project" on designs
  using (exists (select 1 from projects where projects.id = designs.project_id and projects.user_id = auth.uid()))
  with check (exists (select 1 from projects where projects.id = designs.project_id and projects.user_id = auth.uid()));

-- design_generation_jobs
create table design_generation_jobs (
  id uuid primary key default uuid_generate_v4(),
  project_id uuid references projects(id) on delete cascade not null,
  size integer not null check (size in (512, 1024, 2048)),
  background text not null check (background in ('transparent', 'white')),
  padding integer not null default 0 check (padding >= 0 and padding <= 20),
  status text not null default 'queued' check (status in ('queued','processing','completed','failed','partial_failed')),
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table design_generation_jobs enable row level security;
create policy "design_generation_jobs: owner via project" on design_generation_jobs
  using (exists (select 1 from projects where projects.id = design_generation_jobs.project_id and projects.user_id = auth.uid()))
  with check (exists (select 1 from projects where projects.id = design_generation_jobs.project_id and projects.user_id = auth.uid()));

-- generated_pngs
create table generated_pngs (
  id uuid primary key default uuid_generate_v4(),
  project_id uuid references projects(id) on delete cascade not null,
  design_id uuid references designs(id) on delete cascade not null,
  output_url text,
  width integer,
  height integer,
  background text,
  padding integer,
  status text not null default 'processing' check (status in ('processing','success','failed')),
  error_message text,
  created_at timestamptz not null default now()
);
alter table generated_pngs enable row level security;
create policy "generated_pngs: owner via project" on generated_pngs
  using (exists (select 1 from projects where projects.id = generated_pngs.project_id and projects.user_id = auth.uid()))
  with check (exists (select 1 from projects where projects.id = generated_pngs.project_id and projects.user_id = auth.uid()));

-- mockups
create table mockups (
  id uuid primary key default uuid_generate_v4(),
  project_id uuid references projects(id) on delete cascade not null,
  storage_path text not null,
  preview_url text,
  status text not null default 'uploaded' check (status in ('uploaded','ready','failed')),
  created_at timestamptz not null default now()
);
alter table mockups enable row level security;
create policy "mockups: owner via project" on mockups
  using (exists (select 1 from projects where projects.id = mockups.project_id and projects.user_id = auth.uid()))
  with check (exists (select 1 from projects where projects.id = mockups.project_id and projects.user_id = auth.uid()));

-- mockup_placements
create table mockup_placements (
  id uuid primary key default uuid_generate_v4(),
  project_id uuid references projects(id) on delete cascade not null,
  mockup_id uuid references mockups(id) on delete cascade not null,
  reference_design_id uuid references generated_pngs(id) on delete set null,
  x numeric not null default 0,
  y numeric not null default 0,
  scale numeric not null default 1,
  rotation numeric,
  is_saved boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table mockup_placements enable row level security;
create policy "mockup_placements: owner via project" on mockup_placements
  using (exists (select 1 from projects where projects.id = mockup_placements.project_id and projects.user_id = auth.uid()))
  with check (exists (select 1 from projects where projects.id = mockup_placements.project_id and projects.user_id = auth.uid()));

-- mockup_generation_jobs
create table mockup_generation_jobs (
  id uuid primary key default uuid_generate_v4(),
  project_id uuid references projects(id) on delete cascade not null,
  status text not null default 'queued' check (status in ('queued','processing','completed','failed','partial_failed')),
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table mockup_generation_jobs enable row level security;
create policy "mockup_generation_jobs: owner via project" on mockup_generation_jobs
  using (exists (select 1 from projects where projects.id = mockup_generation_jobs.project_id and projects.user_id = auth.uid()))
  with check (exists (select 1 from projects where projects.id = mockup_generation_jobs.project_id and projects.user_id = auth.uid()));

-- mockup_outputs
create table mockup_outputs (
  id uuid primary key default uuid_generate_v4(),
  project_id uuid references projects(id) on delete cascade not null,
  mockup_id uuid references mockups(id) on delete cascade not null,
  design_id uuid references generated_pngs(id) on delete cascade not null,
  output_url text,
  status text not null default 'processing' check (status in ('processing','success','failed')),
  error_message text,
  created_at timestamptz not null default now()
);
alter table mockup_outputs enable row level security;
create policy "mockup_outputs: owner via project" on mockup_outputs
  using (exists (select 1 from projects where projects.id = mockup_outputs.project_id and projects.user_id = auth.uid()))
  with check (exists (select 1 from projects where projects.id = mockup_outputs.project_id and projects.user_id = auth.uid()));

-- listing_jobs
create table listing_jobs (
  id uuid primary key default uuid_generate_v4(),
  project_id uuid references projects(id) on delete cascade not null,
  prompt text not null,
  status text not null default 'queued' check (status in ('queued','processing','completed','failed','partial_failed')),
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table listing_jobs enable row level security;
create policy "listing_jobs: owner via project" on listing_jobs
  using (exists (select 1 from projects where projects.id = listing_jobs.project_id and projects.user_id = auth.uid()))
  with check (exists (select 1 from projects where projects.id = listing_jobs.project_id and projects.user_id = auth.uid()));

-- listings
create table listings (
  id uuid primary key default uuid_generate_v4(),
  project_id uuid references projects(id) on delete cascade not null,
  mockup_output_id uuid references mockup_outputs(id) on delete cascade not null,
  prompt text not null,
  title text,
  description text,
  tags_json jsonb,
  status text not null default 'failed' check (status in ('success','failed')),
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table listings enable row level security;
create policy "listings: owner via project" on listings
  using (exists (select 1 from projects where projects.id = listings.project_id and projects.user_id = auth.uid()))
  with check (exists (select 1 from projects where projects.id = listings.project_id and projects.user_id = auth.uid()));

-- Indexes
create index on projects (user_id);
create index on projects (status);

create index on designs (project_id);
create index on designs (project_id, is_selected);
create index on designs (status);

create index on design_generation_jobs (project_id);
create index on design_generation_jobs (status);

create index on generated_pngs (project_id);
create index on generated_pngs (design_id);
create index on generated_pngs (status);

create index on mockups (project_id);

create index on mockup_placements (project_id);
create index on mockup_placements (mockup_id);

create index on mockup_generation_jobs (project_id);
create index on mockup_generation_jobs (status);

create index on mockup_outputs (project_id);
create index on mockup_outputs (mockup_id);
create index on mockup_outputs (design_id);
create index on mockup_outputs (status);

create index on listing_jobs (project_id);
create index on listing_jobs (status);

create index on listings (project_id);
create index on listings (mockup_output_id);
create index on listings (status);

-- updated_at triggers
create trigger set_projects_updated_at before update on projects
  for each row execute function set_updated_at();

create trigger set_design_generation_jobs_updated_at before update on design_generation_jobs
  for each row execute function set_updated_at();

create trigger set_mockup_placements_updated_at before update on mockup_placements
  for each row execute function set_updated_at();

create trigger set_mockup_generation_jobs_updated_at before update on mockup_generation_jobs
  for each row execute function set_updated_at();

create trigger set_listing_jobs_updated_at before update on listing_jobs
  for each row execute function set_updated_at();

create trigger set_listings_updated_at before update on listings
  for each row execute function set_updated_at();
