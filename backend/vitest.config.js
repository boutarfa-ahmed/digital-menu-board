const { defineConfig } = require('vitest/config');
const { testDatabaseUrl } = require('./tests/testDbUrl');

module.exports = defineConfig({
  test: {
    environment: 'node',
    // The rest of the codebase is CommonJS (no "type": "module"); requiring
    // the `vitest` package itself doesn't work from a CJS file, so expose
    // describe/it/expect as globals instead of importing them per test file.
    globals: true,
    globalSetup: './tests/globalSetup.js',
    // Set before any test file's imports run, so every module that reads
    // process.env.DATABASE_URL (src/db.js, prisma/seed.js as a child process,
    // ...) sees the test database, never the dev/prod one.
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: testDatabaseUrl(),
    },
    // Tous les fichiers de test tapent dans la *même* base Postgres et
    // vident des tables dans leur beforeEach. Vitest exécute les fichiers en
    // parallèle par défaut, donc un fichier effaçait les utilisateurs pendant
    // qu'un autre s'y connectait. Les faire passer l'un après l'autre coûte
    // quelques secondes et rend la suite déterministe ; le jour où c'est trop
    // lent, la vraie réponse est une base (ou un schéma) par worker, pas de
    // remettre le parallélisme.
    fileParallelism: false,
    testTimeout: 15000,
    hookTimeout: 15000,
  },
});
