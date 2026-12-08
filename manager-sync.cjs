const { isDeepStrictEqual } = require('node:util');
const { fail } = require('./errors.cjs');

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const photo = /^\/assets\/manager-[a-f0-9]{40}\.webp$/;
const photoFields = ['image', 'secondaryImage', 'extraImages'];
const editableFields = [
  'name', 'category', 'color', 'hex', 'description', 'priceCents',
  'material', 'care', 'measurements', 'featured', 'look', 'sizeChart',
];

function updateVisibility(product) {
  product.active = product.managerBinding.enabled && product.managerBinding.siteVisible !== false &&
    Object.values(product.stock).some(count => count > 0);
}

function editListing(current, value, siteVisible) {
  if (siteVisible !== undefined && typeof siteVisible !== 'boolean') fail(400, 'Visibilidade inválida.');
  const overrides = { ...current.managerBinding.overrides };
  for (const field of editableFields) {
    if (!isDeepStrictEqual(current[field], value[field])) overrides[field] = value[field];
  }
  if (photoFields.some(field => !isDeepStrictEqual(current[field], value[field]))) {
    for (const field of photoFields) overrides[field] = value[field];
  }
  value.managerBinding = {
    ...current.managerBinding,
    overrides,
    siteVisible: siteVisible ?? current.managerBinding.siteVisible ?? true,
  };
  value.colorGroup = current.colorGroup;
  if (current.offeredSizes) value.offeredSizes = current.offeredSizes;
  updateVisibility(value);
  return value;
}

function available(binding, size) {
  return Math.max(0, (binding.physical[size] || 0) - (binding.online[size] || 0));
}

function moveOnlineStock(product, size, delta) {
  if (!product.managerBinding) {
    product.stock[size] += delta;
    return;
  }
  const binding = product.managerBinding;
  binding.online[size] = Math.max(0, (binding.online[size] || 0) - delta);
  product.stock[size] = available(binding, size);
  updateVisibility(product);
}

function parseSnapshot(input) {
  if (!input || !Number.isSafeInteger(input.revision) || input.revision < 1 ||
      !Array.isArray(input.listings) || input.listings.length > 40) {
    fail(400, 'Atualização do catálogo inválida.');
  }
  const colors = new Set();
  for (const listing of input.listings) {
    if (!listing || typeof listing.colorId !== 'string' || !uuid.test(listing.colorId) ||
        colors.has(listing.colorId) || !listing.product || typeof listing.product !== 'object') {
      fail(400, 'Cor ou anúncio inválido.');
    }
    colors.add(listing.colorId);
  }
  return input;
}

const photosOf = product => [product.image, product.secondaryImage, ...(product.extraImages || [])].filter(Boolean);

async function applySnapshot({ productKey, snapshot, products, catalog, getPhoto, validateProduct, saveProduct, record }) {
  const current = products.filter(product => product.managerBinding?.productKey === productKey);
  const latest = Math.max(0, ...current.map(product => product.managerBinding.revision));
  const fingerprint = require('node:crypto').createHash('sha256').update(JSON.stringify(snapshot.listings)).digest('hex');
  if (snapshot.revision < latest) fail(409, 'Já existe uma revisão mais recente do Manager.');
  if (snapshot.revision === latest) {
    if (current.some(item => item.managerBinding.fingerprint !== fingerprint)) fail(409, 'Revisão já usada.');
    return current;
  }
  const byColor = new Map(current.map(product => [product.managerBinding.colorId, product]));
  let nextId = Math.max(0, ...products.map(product => product.id)) + 1;
  const result = [];
  for (const listing of snapshot.listings) {
    const previous = byColor.get(listing.colorId);
    const item = validateProduct(listing.product, previous?.id ?? nextId++, catalog);
    const offeredSizes = listing.product.offeredSizes;
    if (offeredSizes !== undefined) {
      if (!Array.isArray(offeredSizes) || offeredSizes.length === 0 ||
          new Set(offeredSizes).size !== offeredSizes.length ||
          offeredSizes.some(size => !catalog.sizes.includes(size)) ||
          Object.entries(item.stock).some(([size, count]) => count > 0 && !offeredSizes.includes(size))) {
        fail(400, 'Tamanhos da variação inválidos.');
      }
      item.offeredSizes = catalog.sizes.filter(size => offeredSizes.includes(size));
    }
    for (const path of photosOf(item)) {
      if (!photo.test(path) || !await getPhoto(path.slice(8))) fail(400, 'Foto do Manager ainda não disponível.');
    }
    const managerBinding = {
      productKey, colorId: listing.colorId, revision: snapshot.revision, fingerprint, enabled: item.active,
      physical: item.stock, online: previous?.managerBinding.online ?? {},
    };
    if (previous?.managerBinding.siteVisible !== undefined) {
      managerBinding.siteVisible = previous.managerBinding.siteVisible;
    }
    if (previous?.managerBinding.overrides) {
      managerBinding.overrides = { ...previous.managerBinding.overrides };
      if (!catalog.categories.includes(managerBinding.overrides.category)) delete managerBinding.overrides.category;
      Object.assign(item, managerBinding.overrides);
    }
    item.managerBinding = managerBinding;
    item.stock = Object.fromEntries(catalog.sizes.map(size => [size, available(managerBinding, size)]));
    updateVisibility(item);
    item.version = previous?.version ?? 0;
    await saveProduct(item);
    await record('manager_sync', 'product', item.id);
    result.push(item);
    byColor.delete(listing.colorId);
  }
  for (const item of byColor.values()) {
    item.active = false;
    item.managerBinding.enabled = false;
    item.managerBinding.revision = snapshot.revision;
    item.managerBinding.fingerprint = fingerprint;
    await saveProduct(item);
    await record('manager_sync', 'product', item.id);
    result.push(item);
  }
  return result;
}

function publicProduct(product) {
  const { managerBinding, ...data } = product;
  return data;
}

module.exports = { applySnapshot, editListing, moveOnlineStock, parseSnapshot, publicProduct };
