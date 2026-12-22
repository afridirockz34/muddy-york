import { getStripe } from "./stripe.js";

// The current public deal, read from Stripe so the app never advertises a code
// that isn't live: the offer appears once the promotion code exists and is
// active, and disappears when it expires or is switched off.
export const promoCode = () => process.env.PROMO_CODE || "FISH2027";
const TTL = 5 * 60e3;
let cache = { at: 0, v: null };
export const resetPromoCache = () => { cache = { at: 0, v: null }; };

export async function activePromo({ now = Date.now(), timeoutMs = 2500 } = {}) {
  if (cache.at && now - cache.at < TTL) return cache.v;
  let timer;
  try {
    const list = await Promise.race([
      getStripe().promotionCodes.list({ code: promoCode(), active: true, limit: 1 }),
      new Promise((_, no) => { timer = setTimeout(() => no(new Error("stripe slow")), timeoutMs); }),
    ]);
    const p = list.data[0], c = p && p.coupon;
    const live = p && c && c.valid !== false && c.percent_off && (!p.expires_at || p.expires_at * 1000 > now);
    cache = { at: now, v: live ? { code: p.code, percentOff: c.percent_off, expiresAt: p.expires_at ? new Date(p.expires_at * 1000).toISOString() : null,
      duration: c.duration, durationMonths: c.duration_in_months || null } : null };
  } catch { return null; } // never hold up or break checkout over a banner
  finally { clearTimeout(timer); }
  return cache.v;
}
