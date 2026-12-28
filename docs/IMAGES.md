# Product photos on GitHub

Product photos, and pictures inside product descriptions, are uploaded to a **public GitHub repository**.
The database keeps only the end of each link, so photos take no database space.

## The link: fixed part in code, the rest in the database

```
https://raw.githubusercontent.com/mwg2016/pet-store-images/main/products/  6345/my1mb7ts-ega3gt.webp
└──────────── PHOTO_BASE_URL, in code (src/shared/photos.ts) ──────────┘  └── in the database ──┘
```

- **Fixed, in code:** `PHOTO_REPO` in `src/shared/photos.ts`: the repository `mwg2016/pet-store-images`, branch `main`,
  folder `products`. Uploads go there and links are built from it.
- **In the database:** `<product id>/<upload time>-<6 random letters>.<ext>`, in `products.images[].url`,
  `products.primary_image_url` and the `<img src>` of description pictures (those names start with `d-`).
  Category photos are stored the same way in `categories.image_url`, as `categories/<upload time>-<random>.<ext>`.
- **Sent out whole:** the Worker adds the fixed part to every link it sends to the storefront, the admin, MCP clients
  and the CSV export. When a description comes back from the editor, the fixed part is cut off again before saving.
- **Other links stay whole:** the Shopify photos (`https://cdn.shopify.com/…`) and older `/media/…` uploads are
  stored and sent exactly as they are.
- **Moving the photos:** changing `PHOTO_REPO` changes the link of every stored photo at once. Copy the repository's
  files to the new place first. Visitors load them straight from `raw.githubusercontent.com`: no database reads and no
Worker requests.

## Prescriptions: same repository, encrypted

Prescriptions are private medical documents, and this repository is **public**: anyone can open any folder of it.
So a prescription is **encrypted before it leaves the Worker** (`src/worker/services/prescriptions.ts`,
`sealFile` in `src/worker/lib/crypto.ts`), then stored in the folder `prescriptions/` of the same repository:

- The repository holds only unreadable bytes under a random name, `prescriptions/<random>.bin`. There is no order
  number, customer name or file type in the name, and the commit message is just "Add file".
- Each file has its own key, made from a random secret kept in the database (`prescriptions.file_secret`) and
  `APP_SECRET` (AES-256-GCM). Opening a file needs all three: the repository file, the database row and
  `APP_SECRET`. The file name (`prescriptions.file_key`) is the part after `prescriptions/`.
- Staff open it in the admin as before (`GET /api/admin/prescriptions/:id`, needs prescription-review access, every
  view is logged): the Worker reads the file through the GitHub API and decrypts it.
- **Never change `APP_SECRET`** once prescriptions are stored this way: older files could no longer be opened.
- Git keeps every file in its history, even after a delete. Clearing a row's `file_secret` makes that file
  unreadable for good.
- What anyone can still see in the public repository: how many prescription files there are, their sizes and
  upload times.
- If GitHub is not set up (no `GITHUB_TOKEN`) or the upload fails, the file is kept in the database
  (`stored_files`, private area) as before, so a customer's upload never fails because of GitHub. The order's
  audit entry says which place was used.

## How an upload works

1. Admin → product → add photos (and pictures in the description) → **Save**. The browser compresses each photo
   (WebP, usually 60–150 KB) and sends them one by one to the Worker (`POST /api/admin/products/:id/photo-files`,
   max 1.5 MB each; the page shows "Uploading 2 of 5…"). Each is stored on GitHub as a blob
   (`src/worker/lib/github.ts`, Git Data API): the repository does not change yet. Names are
   `products/<product id>/<time>-<random>.<ext>` (description pictures `d-<time>-<random>.<ext>`), never reused,
   so a link never shows a different picture.
2. The browser then calls `commit_product_photos` once with all of them: the Worker adds every file in **one
   commit**, and the photos to `products.images` in one database batch:
   `{ id, url: "6345/my1mb7ts-ega3gt.webp", alt, github_sha, sort_order, created_at }`. The file's place in the
   repository is `products/` + `url`. If saving fails, one more commit takes the files out again.
3. The new photo tiles stay on the page until then, and are swapped for the saved photos together.
4. **Remove photo** deletes the entry first, then the file on GitHub (using `github_sha`). If the GitHub delete fails,
   an unused file stays in the repository; nothing breaks.

The token stays in the Worker (secret `GITHUB_TOKEN`); the browser never sees it.

### Category photos

Admin → Store → Categories → Edit → **Choose photo** → **Save**. The photo is shown on the home page's
"Shop by category" tile (without one, the tile shows the category's best seller).

- Nothing is uploaded when a photo is picked. On **Save** the browser compresses it (WebP, at most 800 px), sends it
  to `POST /api/admin/categories/images`, and then saves the category with the returned link.
- The file goes to `products/categories/<time>-<random>.<ext>`; `categories.image_url` stores
  `categories/<time>-<random>.<ext>` and the Worker sends the full link, like product photos.
- **Remove photo** + **Save** clears the link. The old file stays in the repository (unused, harmless).

## Setup (once)

1. On github.com create a new repository, for example `pet-store-images`, **Public**, with a README (so the `main`
   branch exists). Keep only photos in it: everything in a public repository can be seen by anyone.
2. GitHub → Settings → Developer settings → Personal access tokens → **Fine-grained tokens** → Generate:
   - Repository access: **Only select repositories** → the images repository.
   - Permissions → Repository → **Contents: Read and write**. Nothing else.
   - Pick an expiry and note it: uploads stop when the token expires (the admin shows "GitHub rejected the token").
3. The repository and branch are set in code: `PHOTO_REPO` in `src/shared/photos.ts`.
4. Local development: add the token to `.dev.vars` (never commit it, never paste it in chat), then restart
   `npm run dev:worker`:
   ```
   GITHUB_TOKEN=github_pat_…
   ```
   `GITHUB_IMAGES_REPO` and `GITHUB_IMAGES_BRANCH` are no longer read.
5. Production: `npx wrangler secret put GITHUB_TOKEN --env production`.

Without the token, photo uploads fail with "Photo uploads need GitHub …"; everything else works.

## Limits (GitHub's documentation, read 24 Dec 2026)

| Limit | Value | Source |
|---|---|---|
| Uploads (content-creating API requests) | 80 per minute, 500 per hour | [REST API rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api) |
| All API requests with a personal token | 5,000 per hour | same |
| Repository size | "ideally less than 1 GB, and less than 5 GB is strongly recommended" | [About large files](https://docs.github.com/en/repositories/working-with-files/managing-large-files/about-large-files-on-github) |
| One file | warning above 50 MiB, blocked above 100 MiB (ours: max 1.5 MB) | same |
| Heavy use | GitHub may "throttle your file hosting" for bandwidth use that is excessive compared with similar users | [Acceptable Use Policies §9](https://docs.github.com/en/site-policy/acceptable-use-policies/github-acceptable-use-policies) |

What this means here:

- At ~100 KB a photo, 1 GB is roughly 10,000 photos. A deleted photo still counts, because git keeps history.
- Adding photos one product at a time stays far below 500 an hour. A bulk upload of thousands would take hours.
- `raw.githubusercontent.com` sends photos with `Cache-Control: max-age=300` and `Cross-Origin-Resource-Policy:
  cross-origin` (checked 24 Dec 2026). GitHub does not publish a request limit for it; it is not a CDN product.
  If the store gets busy and photos start failing to load, move the photos to an image host and rewrite the links
  (they are stored per photo, so one script can do it).
- GitHub Pages is a different product and is **not** used: its limits page says it may not be used to run an
  e-commerce site.

## Older photos

- Photos imported from Shopify are links to Shopify's CDN; they are not copied to GitHub.
- Photos uploaded before this change are in `stored_files` (public area) and served at `/media/<key>` until they are
  moved.
