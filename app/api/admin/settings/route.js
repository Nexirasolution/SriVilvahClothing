export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { revalidatePath } from 'next/cache';
import { dbConnect } from '@/lib/mongodb';
import Settings from '@/models/Settings';
import { requireAdmin } from '@/lib/apiAuth';
import { calculateShipping } from '@/lib/shipping';
import { getCartWeightGrams } from '@/lib/cartWeight';
import { INDIAN_STATES } from '@/lib/indianStates';
import { clampRate, getCartGst } from '@/lib/gst';

function cleanStateShipping(list) {
  if (!Array.isArray(list)) return [];
  const allowed = new Map(INDIAN_STATES.map((s) => [s.toLowerCase(), s]));
  const seen = new Set();
  const out = [];
  for (const r of list) {
    const canonical = allowed.get(String(r?.state || '').trim().toLowerCase());
    if (!canonical || seen.has(canonical)) continue;
    seen.add(canonical);
    out.push({
      state: canonical,
      pricePerKg: Math.max(0, Number(r.pricePerKg) || 0),
      freeShippingAbove: Math.max(0, Number(r.freeShippingAbove) || 0)
    });
  }
  return out;
}

function cleanQuickLinks(list) {
  if (!Array.isArray(list)) return [];
  return list
    .map((l) => ({
      label: String(l?.label || '').trim().slice(0, 40),
      href: String(l?.href || '').trim().slice(0, 300)
    }))
    .filter((l) => l.label && /^(\/|https?:\/\/|mailto:|tel:)/i.test(l.href))
    .slice(0, 12);
}

export async function GET() {
  await dbConnect();
  let settings = await Settings.findOne({ key: 'global' });
  if (!settings) settings = await Settings.create({ key: 'global' });
  return NextResponse.json({ settings });
}

export const PUT = requireAdmin(async (req) => {
  await dbConnect();
  const body = await req.json();
  const update = { ...body };
  if ('stateShipping' in body) update.stateShipping = cleanStateShipping(body.stateShipping);
  if ('quickLinks' in body) update.quickLinks = cleanQuickLinks(body.quickLinks);
  if ('defaultGstRate' in body) update.defaultGstRate = clampRate(body.defaultGstRate);
  const settings = await Settings.findOneAndUpdate({ key: 'global' }, update, { new: true, upsert: true });
  revalidatePath('/', 'layout'); // footer lives in the layout
  return NextResponse.json({ settings });
});

// POST /api/admin/settings — used by checkout to calculate shipping + GST.
// Body: { subtotal, totalQty, state, discount, items: [{ productId, variantId,
//         qty, isCombo, comboId, pantOption, shawlOption }] }
//   subtotal — cart subtotal in ₹ (after discount); only used for the
//              free-shipping threshold.
//   discount — coupon discount in ₹; GST is charged on the discounted amount.
//   items    — cart lines; the server looks up weights, prices and GST rates.
//
// Returns { shippingCost, freeShippingAbove, gstAmount, gstLines }.
// gstLines is index-aligned with `items` ({ gstRate, gstAmount } per line).
// Shipping/GST logic is shared with buildOrderItemsAndTotals, so the checkout
// page and the Razorpay amount always agree.
export async function POST(req) {
  try {
    const { subtotal, totalQty, items, state, discount } = await req.json();

    await dbConnect();
    const settings = await Settings.findOne({ key: 'global' }).lean();
    if (!settings) {
      return NextResponse.json({ error: 'Settings not configured' }, { status: 500 });
    }

    const totalWeightGrams = Array.isArray(items)
      ? await getCartWeightGrams(items, Number(settings.weightPerPiece) || 0)
      : undefined;

    const gst = Array.isArray(items)
      ? await getCartGst(items, clampRate(settings.defaultGstRate), Number(discount) || 0)
      : { gstAmount: 0, lines: [] };

    return NextResponse.json({
      ...calculateShipping(settings, { subtotal, totalQty, totalWeightGrams, state }),
      gstAmount: gst.gstAmount,
      gstLines: gst.lines
    });
  } catch (err) {
    console.error('Shipping calculate error:', err);
    return NextResponse.json({ error: 'Could not calculate shipping' }, { status: 500 });
  }
}