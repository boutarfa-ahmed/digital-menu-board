// Migration ponctuelle — à lancer une fois après le déploiement de
// `publishedSnapshot`, puis à supprimer.
//
//   node scripts/backfill-published-snapshots.js
//
// Pourquoi : avant cette colonne, la TV lisait directement les tables
// Zone/ZoneItem. Les layouts déjà en place n'ont donc aucun instantané, et la
// route TV répond 404 tant qu'on n'a pas republié — c'est-à-dire écran noir sur
// tous les murs jusqu'à ce que quelqu'un rouvre le builder.
//
// Ce script fige l'état actuel des zones de chaque layout comme instantané.
//
// Une limite honnête : pour un layout repassé en "draft" depuis sa dernière
// publication, ce qui avait réellement été publié n'existe plus nulle part —
// l'ancienne architecture l'écrasait à la première édition. On fige donc le
// brouillon courant, ce qui remet l'écran en marche, et `status` reste à
// "draft" pour que le builder affiche toujours « Brouillon » et que l'admin
// sache qu'il lui reste à relire puis publier.
const prisma = require('../src/db');
const { buildPublishSnapshot } = require('../src/services/zone.service');

async function main() {
  const layouts = await prisma.screenLayout.findMany({
    where: { publishedSnapshot: null },
    include: {
      zones: {
        orderBy: [{ order: 'asc' }, { id: 'asc' }],
        include: { items: { orderBy: [{ order: 'asc' }, { id: 'asc' }] } },
      },
    },
  });

  if (layouts.length === 0) {
    console.log('[backfill] Rien à faire : tous les layouts ont déjà un instantané.');
    return;
  }

  let written = 0;
  let skipped = 0;

  for (const layout of layouts) {
    if (layout.zones.length === 0) {
      // Un layout sans zone n'aurait de toute façon rien à afficher, et
      // validatePublishableLayout() refuserait de le publier.
      console.log(`[backfill] écran #${layout.screenId} — aucune zone, ignoré`);
      skipped += 1;
      continue;
    }

    await prisma.screenLayout.update({
      where: { id: layout.id },
      data: {
        publishedSnapshot: JSON.stringify(buildPublishSnapshot(layout)),
        // `publishedAt` reste null : personne n'a cliqué « Publier », on ne va
        // pas inventer une date. `status` n'est pas touché non plus.
      },
    });

    const note = layout.status === 'published' ? '' : '  ← était en brouillon, à relire puis republier';
    console.log(
      `[backfill] écran #${layout.screenId} — ${layout.zones.length} zone(s) figées${note}`
    );
    written += 1;
  }

  console.log(`\n[backfill] ${written} layout(s) traité(s), ${skipped} ignoré(s).`);
}

main()
  .catch((err) => {
    console.error('[backfill] échec :', err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
