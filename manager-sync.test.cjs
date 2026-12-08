const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { fixture, testStore } = require('./testing.cjs');

const token = 'a'.repeat(64);
const auth = { authorization: 'Bearer ' + token };
const product = '/api/integration/manager/products/01900000-0000-7000-8000-000000000001';
const colorId = '01900000-0000-7000-8000-000000000002';

test('publica uma peça uma única vez e não devolve reserva de checkout ao saldo livre', async t => {
  const f = fixture(t, { paymentEnv: { ...testStore.paymentEnv, MAEVI_MANAGER_SYNC_TOKEN: token } });
  assert.equal((await f.request('/api/integration/manager/catalog')).status, 401);
  const image = Buffer.from('UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=', 'base64');
  const digest = createHash('sha256').update(image).digest('hex');
  const upload = await f.request('/api/integration/manager/images/' + digest, {
    method: 'PUT', raw: image, headers: { ...auth, 'content-type': 'image/webp' },
  });
  assert.equal(upload.status, 200, upload.text);
  const photo = await f.request(upload.data.image);
  assert.deepEqual(photo.bytes, image);

  const body = { name: 'Peça do teste de integração', description: 'Descrição de teste', category: 'Blusas',
    color: 'Preta', hex: '#000000', priceCents: 1000, active: true,
    image: upload.data.image, stock: { P: 0, M: 1, G: 0, GG: 0 }, offeredSizes: ['M'] };
  const sync = (revision, stock) => f.request(product, {
    method: 'PUT', headers: auth, data: { revision, listings: [{ colorId, product: { ...body, stock } }] },
  });
  const first = await sync(1, body.stock);
  assert.equal(first.status, 200, first.text);
  const [{ id }] = first.data.listings;
  assert.deepEqual((await sync(1, body.stock)).data, first.data);

  const visible = async () => (await f.request('/api/products')).data.products.find(p => p.id === id);
  assert.equal((await visible()).stock.M, 1);
  assert.deepEqual((await visible()).offeredSizes, ['M']);
  assert.equal((await visible()).managerBinding, undefined);
  assert.equal((await sync(2, { ...body.stock, G: 1 })).status, 400);

  const order = await f.createOrder({ items: [{ id, size: 'M', quantity: 1 }] }, 'manager-share-test-order');
  assert.equal(order.status, 201, order.text);
  assert.equal(await visible(), undefined);
  const zero = { ...body.stock, M: 0 };
  assert.equal((await sync(2, zero)).status, 200);
  assert.equal((await sync(1, body.stock)).status, 409);
  assert.equal((await sync(2, body.stock)).status, 409);
  const cancelled = await f.post('/api/orders/' + order.data.order.id + '/cancel', {}, {
    'x-order-token': order.data.token,
  });
  assert.equal(cancelled.status, 200, cancelled.text);
  assert.equal(await visible(), undefined);
  assert.equal((await sync(3, body.stock)).status, 200);
  assert.equal((await visible()).stock.M, 1);

  const cookie = await f.login();
  const adminProducts = () => f.request('/api/admin/products', { headers: { cookie } });
  const adminListing = async () => (await adminProducts()).data.products.find(p => p.id === id);
  const edit = async changes => f.request('/api/admin/products/' + id, {
    method: 'PUT', headers: { cookie }, data: { ...await adminListing(), ...changes },
  });
  const edited = await edit({ name: 'Peça editada no site', priceCents: 2490, image: '/assets/capa.webp',
    stock: { ...body.stock, M: 100 }, colorGroup: 'outro-grupo' });
  assert.equal(edited.status, 200, edited.text);
  assert.equal(edited.data.product.stock.M, 1);
  assert.equal(edited.data.product.managerBinding.colorId, colorId);
  assert.equal(edited.data.product.colorGroup, '');
  body.description = 'Descrição atualizada no Manager';
  assert.equal((await sync(4, { ...body.stock, M: 2 })).status, 200);
  const synced = await visible();
  assert.equal(synced.name, 'Peça editada no site');
  assert.equal(synced.priceCents, 2490);
  assert.equal(synced.image, '/assets/capa.webp');
  assert.equal(synced.description, body.description);
  assert.equal(synced.stock.M, 2);
  assert.deepEqual(synced.offeredSizes, ['M']);
  assert.equal((await edit({ siteVisible: false })).status, 200);
  assert.equal((await sync(5, body.stock)).status, 200);
  assert.equal(await visible(), undefined);
  assert.equal((await edit({ siteVisible: true })).status, 200);
  assert.equal((await visible()).stock.M, 1);
});
