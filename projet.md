Project Name

ETSYcrach

Product Goal

Build a SaaS web application that allows users to:

Upload designs from an Excel file containing image URLs, or upload PNG designs directly
Normalize and generate clean PNG outputs
Upload mockups and place designs manually on each mockup
Generate final mockup images for all designs
Generate AI-based product listings from the resulting final mockup images using a user prompt

The product should be built as a clean MVP first, with a simple but scalable architecture.

1. Core Product Flow
Flow A: Excel Design Import
User uploads an Excel file containing image links
System parses the file and extracts image URLs
System fetches the images
System displays:
a table with URLs, thumbnails, and fetch status
preview cards for all valid images
User selects multiple designs with checkboxes
User continues to the generation step
Flow B: Direct PNG Upload
User uploads a PNG directly via drag and drop
System previews the uploaded file
User continues to the same generation step
Generation Step
Show selected designs in a preview grid
Provide global generation options:
size
background
padding
User clicks generate
System creates normalized PNG outputs
Mockups Step
User lands on a separate mockups page after designs are ready
User uploads multiple mockup images
User selects one generated design as the placement reference
For each mockup:
show the mockup background
overlay the selected design
allow drag and scale
allow saving the placement for that specific mockup
When all desired mockups are configured, user clicks Generate
System applies each saved placement to all generated designs for that mockup
System generates final mockup outputs
Listing Step
User lands on a separate listing page
User enters a prompt for listing generation
System analyzes the final mockup image together with the prompt
System generates:
title
description
tags
User can copy each listing or all listings

Important clarification: for MVP, listing generation should run on final mockup outputs only. It should not run on raw uploaded designs or intermediate generated PNGs unless no mockup stage has been used and this fallback is explicitly implemented later.

2. MVP Scope
Must Include
Excel upload and parsing
Direct PNG upload
Image fetching from Excel links
Table + preview cards UI
Multi-select design workflow
PNG generation with basic options
Mockup upload
Per-mockup placement editor
Drag and scale controls
Save placement per mockup
Generate final mockups
AI listing generation from prompt
Basic project-based data storage
Auth and ownership checks
Private asset handling
Must Exclude for MVP
Advanced layer tools
Smart object handling
Automatic placement detection
Advanced masking
Per-design custom generation settings
Team collaboration
Billing/subscriptions
Full analytics dashboard
Marketplace direct publishing
Multi-language SEO optimization
3. Recommended Tech Stack
Frontend
Next.js
React
TypeScript
Tailwind CSS
shadcn/ui
Backend
Next.js Route Handlers / Server Actions
Supabase for database and auth
Supabase Storage only for mockup-related storage
Cloudinary for design image handling and transformations
OpenAI API for listing generation
Utilities / Libraries
xlsx for Excel parsing
react-dropzone for uploads
@tanstack/react-table for table rendering
react-hook-form for forms
zod for validation
a canvas/image manipulation library as needed for placement preview
Cloudinary SDK for image transformation and delivery
Supabase JS client
4. Storage Rules
Supabase Storage should store only:
uploaded mockups
final mockup output images
Do not store in Supabase Storage:
Excel files
original uploaded PNG designs
generated intermediate PNG design outputs
Cloudinary should handle:
original design images
normalized generated PNG design outputs
image previews
image delivery/transformation
Excel files
process them temporarily
keep only extracted metadata if needed
do not permanently store the original Excel file in MVP unless explicitly needed later

Important clarification:

mockups.image_url and mockup_outputs.output_url should point to Supabase Storage private assets, accessed via signed URLs or backend-controlled access.
designs.cloudinary_public_id, designs.preview_url, and generated_pngs.output_url should use Cloudinary.
5. Application Pages
Page 1: Excel Import Page
Features
Upload Excel file
Parse image links
Fetch images
Show a table with:
row number
image URL
thumbnail
status
Show preview cards
Multi-select via checkboxes
Continue button to generation step
UX Rules
Continue button disabled if nothing is selected
Failed links should not block valid ones
Clear error states should be shown
Page 2: Direct PNG Upload Page
Features
Drag-and-drop upload area
PNG preview
Replace/remove option
Continue to generation step
Page 3: Generation Page
Features
Preview selected designs
Global options:
Size:
Small (512x512)
Medium (1024x1024)
Large (2048x2048)
Background:
Transparent
White
Padding:
0 to 20 percent
Generate button
Loading state
Result previews
Download individual PNGs
Download all as ZIP if available
Page 4: Mockups Page
Features
Upload multiple mockups
Top bar showing all ready generated PNG designs
Ability to choose one design as reference for placement
For each mockup:
display mockup image
overlay the selected design
allow drag and scale
save placement
Generate button at top
Generate final mockup compositions
Important Rule

Placement is per mockup, not global.

That means:

mockup 1 has its own placement settings
mockup 2 has different placement settings
each saved placement is reused across all generated designs for that mockup
Page 5: Listing Page
Features
Textarea for prompt input
Grid/list of generated final mockup outputs
Generate Listings button
Output cards containing:
title
description
tags
Copy buttons for each field
Optional copy-all action
6. Data Model

Use a relational structure in Supabase.

users
id
email
created_at
projects
id
user_id
name
source_type (excel or png)
status (draft, processing, ready, failed, completed)
created_at
updated_at
designs
id
project_id
source_type (excel or png)
original_url
cloudinary_public_id
preview_url
status (pending, loaded, failed, selected, generated)
is_selected
error_message_nullable
created_at
design_generation_jobs
id
project_id
size
background
padding
status (queued, processing, completed, failed, partial_failed)
error_message_nullable
created_at
updated_at
generated_pngs
id
project_id
design_id
output_url
width
height
background
padding
status (processing, success, failed)
error_message_nullable
created_at
mockups
id
project_id
storage_path
preview_url
status (uploaded, ready, failed)
created_at
mockup_placements
id
project_id
mockup_id
reference_design_id
x
y
scale
rotation_nullable
is_saved
created_at
updated_at
mockup_generation_jobs
id
project_id
status (queued, processing, completed, failed, partial_failed)
error_message_nullable
created_at
updated_at
mockup_outputs
id
project_id
mockup_id
design_id
output_url
status (processing, success, failed)
error_message_nullable
created_at
listing_jobs
id
project_id
prompt
status (queued, processing, completed, failed, partial_failed)
error_message_nullable
created_at
updated_at
listings
id
project_id
mockup_output_id
prompt
title
description
tags_json
status (success, failed)
error_message_nullable
created_at
updated_at

Important clarification:

listings should belong to mockup_output_id for MVP.
design_id_nullable is not needed in listings for the MVP if listings are always based on final mockup outputs.
Selection state should be persisted in designs.is_selected so refresh does not lose user progress.
7. Security Requirements
Authentication

Use Supabase Auth.

Authorization

Every project-owned resource must belong to a user through user_id and/or project_id.

Database Protection

Enable Row Level Security on all core tables.

Policies should ensure:

users can read only their own records
users can insert only their own records
users can update/delete only their own records
Storage Security

Supabase buckets must be private.

Access to files should use:

signed URLs
or backend-controlled file access
API Security

All mutation routes must:

require auth
verify project ownership
validate input using zod
reject unauthorized access
File Upload Security

Validate:

file extension
MIME type
file size
image type
Excel row limits
Excel URL Security

Protect against SSRF:

allow only http/https
block localhost
block 127.0.0.1
block private IP ranges
set strict timeouts
limit redirects
limit response size
Secrets

Keep all secrets in environment variables only:

Supabase service role key
Cloudinary secret
OpenAI API key

Never expose secrets in frontend code.

Rate Limiting

Apply rate limits to:

uploads
generation endpoints
listing generation endpoints
Error Handling

Do not expose internal stack traces or infrastructure details to users.

8. Functional Requirements
Excel Import
Accept .xlsx
Extract links from one or more columns
Detect valid image URLs
Fetch remote images
Mark failed items clearly
Convert successful items into design records
Direct PNG Upload
Accept PNG only for this page
Preview image immediately
Replace/remove before continue
PNG Generation
Process selected designs
Apply global options
Generate normalized PNG outputs
Return previews and download URLs
Mockup Upload
Accept PNG/JPG/JPEG
Store mockups in Supabase Storage
Create mockup records in DB
Placement Editor

For each mockup:

overlay selected design
drag design
scale design
save placement values
Mockup Generation

For each mockup and for each generated design:

apply saved placement
generate final composed output
save output reference
Listing Generation

For each final mockup output:

combine user prompt with image context
generate product listing fields
return structured text output
9. UX / UI Expectations
General
Clean dashboard-style UI
Minimal, modern layout
Strong card-based previews
Clear progress indicators
Good empty states
Good error states
Page-Level UX
Upload areas should support drag-and-drop
Tables should be readable and compact
Preview cards should be visually clear
Selection states should be obvious
Placement editor should feel responsive
Generation states should show loading feedback
Listing results should be easy to copy
10. Background Processing Strategy

Use async processing for heavier tasks:

remote image fetching
PNG normalization
mockup generation
listing generation

For MVP, use a simple job model.

Each job should have:

id
user/project relation through project_id
status (queued, processing, completed, failed, partial_failed)
timestamps
error message if failed

Clarification:
Use dedicated job tables for each major async domain already listed in the data model:

design_generation_jobs
mockup_generation_jobs
listing_jobs

Do not introduce a more abstract generalized workflow engine in the MVP.

11. Suggested API / Server Endpoints
Upload / Import
POST /api/excel/upload
POST /api/designs/upload-png
POST /api/mockups/upload
Design Processing
POST /api/designs/generate-pngs
Placement
POST /api/mockups/save-placement
Mockup Generation
POST /api/mockups/generate
Listing
POST /api/listings/generate
Read Endpoints
GET /api/projects/:id
GET /api/projects/:id/designs
GET /api/projects/:id/generated-pngs
GET /api/projects/:id/mockups
GET /api/projects/:id/mockup-outputs
GET /api/projects/:id/listings
12. Suggested Project Structure
/app
  /(dashboard)
    /projects
    /designs
    /generation
    /mockups
    /listings
  /api
    /excel
    /designs
    /mockups
    /listings

/components
  /ui
  /designs
  /mockups
  /listing

/lib
  /auth
  /db
  /cloudinary
  /supabase
  /validation
  /jobs
  /ai

/types

/hooks

13. Build Priorities
Phase 1
auth
project creation
Excel upload
PNG upload
design previews
selection flow
Phase 2
generation page
PNG output pipeline
result handling
Phase 3
mockup upload
per-mockup editor
save placement
generate mockups
Phase 4
listing prompt page
AI listing generation
copy/export basics
Phase 5
polish
validation hardening
rate limits
better error handling
14. Non-Goals for MVP

Do not overbuild:

no subscriptions
no organization/team model
no advanced editor tooling
no automated placement intelligence
no complex workflow automation builder
no marketplace publishing integration yet
15. Output Expectation for Claude Code

Please generate a production-minded MVP codebase that includes:

Next.js app structure
TypeScript types
clean reusable components
route handlers
Supabase integration
Cloudinary integration
secure validation flow
clear separation of concerns
project-based ownership model
basic loading/error UI states

Prefer clean, modular architecture over overengineering.

16. Final Product Summary

This SaaS is a pipeline:

Import designs → normalize PNGs → apply to mockups → generate AI listings

The system must be:

simple
secure
modular
MVP-first
scalable enough for later extension