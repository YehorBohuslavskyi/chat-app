SIDEBY - PHASE 2 SUBMISSION

Full documentation: docs/documentation.pdf
Editable documentation: docs/documentation.html
Repository: see repo.txt

LOCAL START (Node.js 24 LTS)

1. From this folder: npm run install:all
2. Copy backend/.env.example to backend/.env.
3. From backend: node ace generate:key
4. From backend: node ace migration:run
5. From this folder: npm run dev
6. Open http://localhost:9000 and register an account.
7. Type /join general in the composer, or use Create channel.

The default SQLite database needs no server, credentials or seeders.
The backend runs at http://localhost:3333. Use a second private browser
window and another account to try live messages, mentions and drafts.

PRODUCTION PWA PREVIEW

Keep the backend running. Stop the frontend development server.
Run npm run build --prefix frontend, then npm run preview.
Open http://localhost:9000. The service worker is enabled in this build.

CHECKS AND PACKAGING

npm test
npm run check
npm run build
npm run package

The ZIP is created at submission/sideby-phase-2.zip. It excludes local
secrets, databases, dependency folders, builds and temporary files.
The PDF contains optional PostgreSQL instructions, verification details,
manual acceptance checks and the AIS submission checklist.
