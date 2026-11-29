export function buildProductIndex(products) {
  const byId = new Map();
  const bySku = new Map();   // only SKUs that are unique
  const dupSkus = new Set();
  const byName = new Map();  // only names that are unique
  const dupNames = new Set();

  const addSku = (sku, val) => {
    if (!sku || dupSkus.has(sku)) return;
    if (bySku.has(sku)) { bySku.delete(sku); dupSkus.add(sku); return; }
    bySku.set(sku, val);
  };

  products.forEach((p) => {
    byId.set(String(p._id), p);
    const n = p.name?.toLowerCase();
    if (n) {
      if (byName.has(n)) { byName.delete(n); dupNames.add(n); }
      else if (!dupNames.has(n)) byName.set(n, p);
    }
    addSku(p.sku, { product: p });
    (p.variants || []).forEach((v) =>
      (v.sizes || []).forEach((s) => addSku(s.sku, { product: p, variant: v }))
    );
  });

  return { byId, bySku, byName };
}

export function resolveOrderItem(item, index) {
  const pid = String(item.product?._id || item.product || '');
  let product = pid ? index.byId.get(pid) : null;
  let variant = null;

  if (!product && item.sku) {
    const hit = index.bySku.get(item.sku);
    if (hit) { product = hit.product; variant = hit.variant || null; }
  }
  if (!product && item.name) product = index.byName.get(item.name.toLowerCase()) || null;

  if (product && !variant) {
    variant = product.variants?.find(
      (v) => v.color?.trim().toLowerCase() === item.color?.trim().toLowerCase()
    ) || null; // no variants[0] guess
  }

  // The saved snapshot wins: it is exactly what the customer bought.
  const image = item.image || variant?.images?.find(Boolean) || '';
  return { product, variant, image, category: product?.category || null };
}