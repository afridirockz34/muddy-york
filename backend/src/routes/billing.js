import { prisma } from "../db.js";
import { config } from "../config.js";
import { getStripe } from "../billing/stripe.js";
import { getCurrentUser } from "../auth/current-user.js";
import { emailProblem } from "../../../lib/email-validate.js";
import { clientIdFromCookie } from "../analytics/ga4.js";
import { activePromo, promoCode } from "../billing/promo.js";

const TERMS_URL = "https://muddyyorkfishing.ca/terms/#refunds";

async function ensureCustomer(user) {
  // Reuse the stored customer only if it still exists in the CURRENT Stripe mode.
  // A test→live key switch leaves a stale test id that fails checkout, so we
  // verify it and transparently recreate when it's gone/deleted.
  if (user.stripeCustomerId) {
    try {
      const c = await getStripe().customers.retrieve(user.stripeCustomerId);
      if (c && !c.deleted) return user.stripeCustomerId;
    } catch { /* not found in this mode — fall through and make a fresh one */ }
  }
  const customer = await getStripe().customers.create({ email: user.email, metadata: { userId: user.id } });
  await prisma.user.update({ where: { id: user.id }, data: { stripeCustomerId: customer.id } });
  return customer.id;
}

export default async function billingRoutes(app) {
  // Public: the frontend needs the publishable key to mount embedded checkout.
  // Also the current deal, if its promotion code is live in Stripe.
  app.get("/billing/config", async () => {
    const p = await activePromo();
    return { publishableKey: config.stripe.publishableKey, promo: p ? { code: p.code, percentOff: p.percentOff, expiresAt: p.expiresAt } : null };
  });

  // Safe diagnostics: reveals only the MODE of each Stripe setting (test/live/
  // unset) and whether ids are present — never the secret values. Used to catch
  // a partial live migration (e.g. live publishable key but test secret/prices),
  // which makes embedded checkout fail with "Something went wrong".
  app.get("/billing/diagnostics", async () => {
    const modeOf = (k, live, test) => (typeof k === "string" && k.startsWith(live) ? "live" : typeof k === "string" && k.startsWith(test) ? "test" : "unset");
    const publishable = modeOf(config.stripe.publishableKey, "pk_live", "pk_test");
    const secret = modeOf(config.stripe.secretKey, "sk_live", "sk_test");
    // Actually fetch each configured price from Stripe (using the secret key) so
    // we can see whether it exists in THIS mode, is active, and its amount — the
    // usual cause of "Something went wrong" is a test-mode price with a live key.
    const priceInfo = async (id) => {
      if (!id) return { set: false };
      try {
        const p = await getStripe().prices.retrieve(id);
        return { set: true, exists: true, active: p.active, mode: p.livemode ? "live" : "test",
          currency: p.currency, amount: p.unit_amount, interval: p.recurring ? p.recurring.interval : null };
      } catch (e) {
        return { set: true, exists: false, error: e?.raw?.message || e?.message || "not found" };
      }
    };
    const [priceMonthly, priceAnnual] = await Promise.all([
      priceInfo(config.stripe.priceMonthly),
      priceInfo(config.stripe.priceAnnual),
    ]);
    const priceOk = (p) => p.set && p.exists && p.active && p.mode === secret;
    // "once" can be used up by the $0 trial invoice, before the first charge.
    const deal = await activePromo();
    const promo = deal ? { ...deal, survivesTrial: deal.duration !== "once" } : { code: promoCode(), live: false };
    return {
      publishable,
      secret,
      keysAligned: publishable !== "unset" && publishable === secret,
      webhookSecretSet: !!config.stripe.webhookSecret,
      priceMonthly,
      priceAnnual,
      promo,
      // The single field to check: true only when both prices exist, are active,
      // and are in the SAME mode as the secret key. false ⇒ that's the problem.
      pricesReady: priceOk(priceMonthly) && priceOk(priceAnnual),
    };
  });

  app.post("/billing/checkout", async (req, reply) => {
    const user = await getCurrentUser(req);
    if (!user) return reply.code(401).send({ error: "not authenticated" });
    const plan = req.body?.plan === "annual" ? "annual" : "monthly";
    const price = plan === "annual" ? config.stripe.priceAnnual : config.stripe.priceMonthly;
    // Stripe rejects malformed customer emails; stop here with a clear message
    // instead of a failed checkout (affects accounts made before validation).
    if (emailProblem(user.email))
      return reply.code(400).send({ error: "invalid email", message: "Your account email looks invalid. Contact info@muddyyorkfishing.ca and we'll fix it." });
    // The visitor's Google Analytics id, so the trial and later payments can be
    // joined to the visit that brought them (src/analytics/ga4.js).
    const gaClientId = clientIdFromCookie(req.body?.gaCookie);
    if (gaClientId && gaClientId !== user.gaClientId) await prisma.user.update({ where: { id: user.id }, data: { gaClientId } }).catch(() => {});
    try {
      const customerId = await ensureCustomer(user);
      const params = {
        ui_mode: "embedded",
        mode: "subscription",
        customer: customerId,
        line_items: [{ price, quantity: 1 }],
        // Record which terms (including the refund policy) the buyer accepted.
        metadata: { termsVersion: String(req.body?.termsVersion || "").slice(0, 20) || "unspecified" },
        client_reference_id: user.id,
        // New trials are 7 days. Trials already running keep the end date
        // Stripe set when they started.
        subscription_data: { trial_period_days: 7 },
        // The "Add promotion code" field, on the yearly plan only. Stripe limits
        // a coupon by product, not price, so the plan rule is enforced here.
        allow_promotion_codes: plan === "annual",
        return_url: `${config.frontendOrigin}/?checkout=complete`,
        // Express acceptance of the Terms (including refunds) with Stripe's tick
        // box next to the Start trial button. Needs a Terms of service URL in
        // Stripe Settings > Public details.
        consent_collection: { terms_of_service: "required" },
        custom_text: { terms_of_service_acceptance: { message: `I agree to the [Terms and refund policy](${TERMS_URL}), including emails and the newsletter from Muddy York Fishing (unsubscribe anytime).` } },
      };
      let session;
      try {
        session = await getStripe().checkout.sessions.create(params);
      } catch (e) {
        // No Terms URL set in Stripe yet: fall back to a plain line by the
        // button so checkout never breaks over it.
        if (!/terms of service/i.test(e?.raw?.message || e?.message || "")) throw e;
        req.log?.warn?.("stripe terms URL not set; using submit text for terms acceptance");
        delete params.consent_collection;
        params.custom_text = { submit: { message: `By starting your trial you agree to the [Terms and refund policy](${TERMS_URL}), including emails and the newsletter from Muddy York Fishing (unsubscribe anytime).` } };
        session = await getStripe().checkout.sessions.create(params);
      }
      return { clientSecret: session.client_secret };
    } catch (e) {
      // Surface the real Stripe reason (bad price id, wrong mode, etc.) instead of a blank 500.
      req.log?.error?.({ err: e?.raw || e }, "stripe checkout create failed");
      return reply.code(502).send({ error: e?.raw?.message || e?.message || "checkout unavailable" });
    }
  });

  app.post("/billing/portal", async (req, reply) => {
    const user = await getCurrentUser(req);
    if (!user) return reply.code(401).send({ error: "not authenticated" });
    if (!user.stripeCustomerId) return reply.code(400).send({ error: "no billing account yet" });
    try {
      const session = await getStripe().billingPortal.sessions.create({
        customer: user.stripeCustomerId,
        return_url: config.frontendOrigin,
      });
      return { url: session.url };
    } catch (e) {
      req.log?.error?.({ err: e?.raw || e }, "stripe portal create failed");
      return reply.code(502).send({ error: e?.raw?.message || e?.message || "billing portal unavailable" });
    }
  });
}
