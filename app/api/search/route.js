export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { dbConnect } from '@/lib/mongodb';
import Product from '@/models/Product';

// Escape user input so characters like ( ) [ + * ? don't break the regex
// (an unescaped "(" would otherwise throw and return a 500).
function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export async function GET(req) {
  try {
    await dbConnect();
    const { searchParams } = new URL(req.url);
    const q = (searchParams.get('q') || '').trim();
    if (!q) return NextResponse.json({ products: [] });

    const safe = escapeRegex(q);

    // Loose SKU pattern: ignores spaces/hyphens the customer may add or omit,
    // so "mt001", "MT 001" and "MT-001" all match, and "silk sarees 12"
    // can match "SILK-SAREES-0012".
    const compact = q.replace(/[^a-zA-Z0-9]/g, '');

    const conditions = [
      { name: { $regex: safe, $options: 'i' } },
      { tags: { $regex: safe, $options: 'i' } },
      { description: { $regex: safe, $options: 'i' } },
      { sku: { $regex: safe, $options: 'i' } },
      { 'variants.sizes.sku': { $regex: safe, $options: 'i' } },
    ];

    if (compact.length >= 2) {
      const loose = compact.split('').map(escapeRegex).join('[-\\s]*');
      conditions.push({ sku: { $regex: loose, $options: 'i' } });
    }

    const products = await Product.find({ isActive: true, $or: conditions })
      .limit(20)
      .select('name slug sku basePrice variants');

    return NextResponse.json({ products });
  } catch (err) {
    console.error('GET /api/search error:', err);
    return NextResponse.json({ products: [], error: 'Search failed' }, { status: 500 });
  }
}