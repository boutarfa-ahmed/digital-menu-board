// Le comportement que cette architecture existe pour garantir : ce que voit la
// TV ne change que quand quelqu'un clique « Publier ».
//
// Avant `publishedSnapshot`, `ScreenLayout` était l'unique copie : le builder
// écrivait dedans, `setLayoutDraft()` repassait status à "draft" au premier
// glissement de zone, et la route TV répondait 404. Une TV qui redémarrait
// pendant une séance d'édition n'affichait plus rien. Le premier test ci-dessous
// est exactement ce scénario.
const request = require('supertest');
const bcrypt = require('bcrypt');
const app = require('../src/app');
const prisma = require('../src/db');

const PASSWORD = 'correct-horse-battery';

async function adminToken() {
  await prisma.user.create({
    data: {
      name: 'Snapshot Admin',
      email: 'snapshot-admin@galaxy.test',
      password: await bcrypt.hash(PASSWORD, 10),
      role: 'admin',
    },
  });
  const res = await request(app)
    .post('/api/auth/login')
    .send({ email: 'snapshot-admin@galaxy.test', password: PASSWORD });
  return res.body.token;
}

// Un écran avec une zone grille 1x2 et deux produits dedans — le plus petit
// montage qui soit publiable (validatePublishableLayout refuse une zone vide).
async function seedScreen() {
  const category = await prisma.category.create({
    data: { name: 'Pizzas de test', order: 1 },
  });
  const pizza = await prisma.menuItem.create({
    data: { name: 'Margherita', price: 12.5, categoryId: category.id, images: '["https://cdn.test/m.webp"]' },
  });
  const calzone = await prisma.menuItem.create({
    data: { name: 'Calzone', price: 14, categoryId: category.id },
  });
  const screen = await prisma.screen.create({ data: { name: 'TV de test' } });
  const layout = await prisma.screenLayout.create({
    data: { screenId: screen.id, name: 'Layout de test', settings: '{"showPrices":true}' },
  });
  const zone = await prisma.zone.create({
    data: {
      layoutId: layout.id,
      name: 'Nos pizzas',
      zoneType: 'grid',
      gridConfig: '{"rows":1,"cols":2}',
      x: 0,
      y: 0,
      w: 6,
      h: 6,
    },
  });
  await prisma.zoneItem.createMany({
    data: [
      { zoneId: zone.id, itemId: pizza.id, row: 0, col: 0, index: 0, order: 0 },
      { zoneId: zone.id, itemId: calzone.id, row: 0, col: 1, index: 1, order: 1 },
    ],
  });
  return { screen, layout, zone, pizza, calzone };
}

describe('TV: instantané publié', () => {
  let token;

  beforeEach(async () => {
    await prisma.zoneItem.deleteMany();
    await prisma.zone.deleteMany();
    await prisma.screenLayout.deleteMany();
    await prisma.screen.deleteMany();
    await prisma.menuItem.deleteMany();
    await prisma.category.deleteMany();
    await prisma.refreshToken.deleteMany();
    await prisma.user.deleteMany();
    token = await adminToken();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('répond 404 tant que rien n’a jamais été publié', async () => {
    const { screen } = await seedScreen();
    const res = await request(app).get(`/api/screens/${screen.id}/layout`);
    expect(res.status).toBe(404);
  });

  it('sert le layout publié, produits recollés', async () => {
    const { screen, zone } = await seedScreen();

    await request(app)
      .post(`/api/screens/${screen.id}/layout/publish`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    const res = await request(app).get(`/api/screens/${screen.id}/layout`).expect(200);
    expect(res.body.zones).toHaveLength(1);
    expect(res.body.zones[0].id).toBe(zone.id);
    expect(res.body.zones[0].name).toBe('Nos pizzas');
    // gridConfig et settings ressortent décodés, pas en texte JSON
    expect(res.body.zones[0].gridConfig).toEqual({ rows: 1, cols: 2 });
    expect(res.body.settings).toEqual({ showPrices: true });
    expect(res.body.zones[0].items.map((zi) => zi.item.name)).toEqual(['Margherita', 'Calzone']);
    expect(res.body.theme).toBeTruthy();
  });

  // Le bug d'origine, en un test.
  it('continue de servir la version publiée pendant que le brouillon est édité', async () => {
    const { screen, zone } = await seedScreen();

    await request(app)
      .post(`/api/screens/${screen.id}/layout/publish`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    // L'admin déplace et renomme la zone : le layout repasse en "draft".
    await request(app)
      .put(`/api/zones/${zone.id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Brouillon en cours', x: 6 })
      .expect(200);

    const layout = await prisma.screenLayout.findUnique({ where: { screenId: screen.id } });
    expect(layout.status).toBe('draft');

    // La TV, elle, ne bouge pas.
    const res = await request(app).get(`/api/screens/${screen.id}/layout`).expect(200);
    expect(res.body.zones[0].name).toBe('Nos pizzas');
    expect(res.body.zones[0].x).toBe(0);

    // ...jusqu'à la republication.
    await request(app)
      .post(`/api/screens/${screen.id}/layout/publish`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    const after = await request(app).get(`/api/screens/${screen.id}/layout`).expect(200);
    expect(after.body.zones[0].name).toBe('Brouillon en cours');
    expect(after.body.zones[0].x).toBe(6);
  });

  it('retire un produit passé en rupture de stock sans republication', async () => {
    const { screen, calzone } = await seedScreen();

    await request(app)
      .post(`/api/screens/${screen.id}/layout/publish`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    await request(app)
      .patch(`/api/menu/${calzone.id}/status`)
      .set('Authorization', `Bearer ${token}`)
      .send({ status: 'out_of_stock' })
      .expect(200);

    const res = await request(app).get(`/api/screens/${screen.id}/layout`).expect(200);
    expect(res.body.zones[0].items.map((zi) => zi.item.name)).toEqual(['Margherita']);
  });

  it('répercute un changement de prix sans republication', async () => {
    const { screen, pizza } = await seedScreen();

    await request(app)
      .post(`/api/screens/${screen.id}/layout/publish`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    await request(app)
      .put(`/api/menu/${pizza.id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ price: 15 })
      .expect(200);

    const res = await request(app).get(`/api/screens/${screen.id}/layout`).expect(200);
    expect(res.body.zones[0].items[0].item.price).toBe(15);
  });

  // cardFields() côté TV fait `Array.isArray(item.images)` : tant que le backend
  // renvoyait la colonne brute (du texte JSON), la première image d'un produit
  // sans imageUrl de couverture n'était jamais affichée.
  it('décode images/tags en tableaux, comme /api/menu', async () => {
    const { screen } = await seedScreen();

    await request(app)
      .post(`/api/screens/${screen.id}/layout/publish`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    const res = await request(app).get(`/api/screens/${screen.id}/layout`).expect(200);
    const margherita = res.body.zones[0].items.find((zi) => zi.item.name === 'Margherita');
    expect(margherita.item.images).toEqual(['https://cdn.test/m.webp']);
    expect(margherita.item.tags).toEqual([]);
  });

  it('?preview=1 rend le brouillon, et exige un token admin', async () => {
    const { screen, zone } = await seedScreen();

    await request(app).get(`/api/screens/${screen.id}/layout?preview=1`).expect(401);

    await request(app)
      .put(`/api/zones/${zone.id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Brouillon en cours' })
      .expect(200);

    const res = await request(app)
      .get(`/api/screens/${screen.id}/layout?preview=1`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(res.body.zones[0].name).toBe('Brouillon en cours');
  });
});
