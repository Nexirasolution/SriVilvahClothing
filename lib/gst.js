import mongoose from 'mongoose';
import Product from '@/models/Product';
import Combo from '@/models/Combo';

export const GST_TYPES = ['default', 'custom', 'none'];

export function clampRate(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.min(100, Math.max(0, n));
}

// Sanitises gstType / gstRate coming from any admin form or API body.
export function cleanGstInput({ gstType, gstRate } = {}) {
  const type = GST_TYPES.includes(gstType) ? gstType : 'default';
  return { gstType: type, gstRate: type === 'custom' ? clampRate(gstRate) : 0 };
}

// default -> store-wide rate, custom -> product's own rate, none -> 0
export function resolveGstRate(product, defaultRate = 0) {
  const type = product?.gstType || 'default';
  if (type === 'none') return 0;
  if (type === 'custom') return clampRate(product.gstRate);
  return clampRate(defaultRate);
}

// A combo is taxed according to its products: each product's rate is
// weighted by its share of the combo's regular variant prices.
// subs: [{ product, variant }]
export function weightedComboRate(subs, defaultRate = 0) {
  if (!subs.length) return clampRate(defaultRate);
  const prices = subs.map((s) => Number(s.variant?.price) || 0);
  const sum = prices.reduce((a, b) => a + b, 0);
  let rate = 0;
  subs.forEach((s, i) => {
    const share = sum > 0 ? prices[i] / sum : 1 / subs.length;
    rate += share * resolveGstRate(s.product, defaultRate);
  });
  return Math.round(rate * 100) / 100;
}

// lines: [{ amount, rate }]  (amount = unit price × qty, before discount)
// The coupon discount is spread across lines proportionally, and GST is
// charged on the discounted amount. Returns per-line + total GST (₹, 2 dp).
export function allocateGst(lines, discount = 0) {
  const subtotal = lines.reduce((s, l) => s + l.amount, 0);
  const d = subtotal > 0 ? Math.min(Math.max(Number(discount) || 0, 0), subtotal) : 0;
  let total = 0;
  const out = lines.map((l) => {
    const share = subtotal > 0 ? d * (l.amount / subtotal) : 0;
    const taxable = l.amount - share;
    const gstAmount = Math.round(taxable * l.rate) / 100; // paise-accurate
    total += gstAmount;
    return { gstRate: l.rate, gstAmount };
  });
  return { lines: out, gstAmount: Math.round(total * 100) / 100 };
}

const isId = (v) => mongoose.Types.ObjectId.isValid(v);

// Read-only GST estimate for the checkout page. Looks prices/rates up in the
// DB (never trusts client prices). Result lines are index-aligned with `items`.
export async function getCartGst(items, defaultRate = 0, discount = 0) {
  const lines = [];

  for (const item of items || []) {
    const qty = Number(item.qty) || 0;
    let amount = 0;
    let rate = 0;

    try {
      if (item.isCombo === true && item.comboId && isId(item.comboId)) {
        const combo = await Combo.findById(item.comboId).lean();
        if (combo) {
          const subs = [];
          for (const sub of combo.products || []) {
            const product = await Product.findById(sub.product).lean();
            const variant = product?.variants?.find((v) => String(v._id) === String(sub.variantId));
            if (product) subs.push({ product, variant });
          }
          amount = combo.comboPrice * qty;
          rate = weightedComboRate(subs, defaultRate);
        }
      } else if (isId(item.productId) && isId(item.variantId)) {
        const product = await Product.findById(item.productId).lean();
        const variant = product?.variants?.find((v) => String(v._id) === String(item.variantId));
        if (product && variant) {
          const pant = item.pantOption?.id
            ? product.pantOptions?.find((o) => String(o._id) === String(item.pantOption.id))
            : null;
          const shawl = item.shawlOption?.id
            ? product.shawlOptions?.find((o) => String(o._id) === String(item.shawlOption.id))
            : null;
          const unit = variant.price + (pant?.price || 0) + (shawl?.price || 0);
          amount = unit * qty;
          rate = resolveGstRate(product, defaultRate);
        }
      }
    } catch {
      // fall through with amount 0 so indexes stay aligned
    }

    lines.push({ amount, rate });
  }

  return allocateGst(lines, discount);
}