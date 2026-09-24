Create a separate page for Etsy integration: /projects/[id]/etsy

Goal:
Allow the user to update an existing Etsy draft listing using generated data from the SaaS.

Page requirements:

1. Layout:
- Title: "Etsy Listing Integration"
- Section for Etsy connection status (assume already connected)
- Input field:
  - "Etsy Listing ID"
- Optional:
  - Allow pasting full Etsy listing URL and extract listing_id

2. Data source:
Use existing project data:
- generated listings (title, description, tags)
- mockup_outputs (images)
- generated PNG file

3. UI Components:
- Input: listing_id
- Preview section:
  - show title
  - show tags
  - show mockup images
- Button:
  - "Update Etsy Listing"

4. On submit:
Call a backend endpoint:
POST /api/etsy/update-listing

Body:
- project_id
- listing_id

5. Backend logic:

Implement /api/etsy/update-listing:

Steps:
1. Verify authentication
2. Verify project ownership
3. Fetch:
   - latest listing data (title, description, tags)
   - mockup images
   - PNG file

4. Call Etsy API:

Step A — Update listing:
PATCH /shops/{shop_id}/listings/{listing_id}
- title
- description
- tags

Step B — Upload images:
POST /shops/{shop_id}/listings/{listing_id}/images
- upload all mockup images (multipart/form-data)

Step C — Upload digital file:
POST /shops/{shop_id}/listings/{listing_id}/files
- upload PNG file

6. Return:
- success message
- Etsy listing URL

6. UX behavior:
- show loading state
- show success or error
- display Etsy link after success

7. Rules:
- do NOT create new listings
- do NOT change listing state (keep draft)
- assume listing already has category, price, and quantity

8. Error handling:
- handle partial failures (e.g. image upload fails)
- log errors per step

9. Security:
- require auth
- validate listing_id
- do not expose tokens to frontend
- use server-side calls for Etsy API

Keep the implementation simple and modular.