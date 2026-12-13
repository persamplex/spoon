# Hello World
Run: docker compose up -d
Edit main/code/app.py for backend or main/web/ for frontend; All source file changes reload automatically; cache, logs, temporary files and common database files are excluded.
Local endpoint: http://127.0.0.1:19501
Nginx hostname: hello.saow.dpdns.org (requires DNS).

## Website design
Spoon uses Spatial UI with the owner-approved Ocean palette (deep navy, blue and teal lighting, ice-blue accents). Shared design tokens and base styles live in main/web/shared/theme/theme.css. All pages should load this stylesheet before the shared component stylesheet. Home lives in main/web/pages/home. Palette previews and switching have been removed.

Every page uses the shared components/components.css after theme/theme.css. Use spoon-page, spoon-grid, spoon-card, spoon-button and spoon-ambient from shared/components/components.js. Set --span (1–12) / --span-mobile (1–4) for column widths. Pages contain composition and content only; keep all visual styles shared.

Each reusable component owns its CSS and JavaScript in shared/components/<name>/. Load only components.css and components.js (type=module) as the shared entrypoints. Notifications retain window.notify.

Database: SQLite, managed by main/code/database.py. Persistent data lives in main/database/spoon.db; do not commit runtime database files.

Database migrations are ordered in Database.MIGRATIONS. Append new numbered migrations; never modify applied migrations. Startup initializes and migrates atomically using SQLite user_version, rejects newer schemas and checks integrity. Use Database.connect(write=True) for writes and Database.connect() for reads. Back up persistent data before schema changes.

Backend modules: app.py (composition), config.py (paths), server.py (HTTP), routes.py (routing), extension_package.py (ZIP), database.py (persistence), reload.py (development reload).
