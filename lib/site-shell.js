// Shared page shell for the public site (SEO pages built by marketing/build.mjs
// and the blog rendered by the backend), so every public page has the same
// header, styles, footer and first-touch analytics beacon.

export const SITE_URL = "https://muddyyorkfishing.ca";  // root domain (app + these pages)
export const APP_URL = "/?join";                        // the app lives at the root; "?join" opens sign-up
export const SIGNIN_URL = "/?signin";                    // opens the app's sign-in form
// River pages pass their river to the app (?find=), which opens a search for
// it once the visitor is signed in and past checkout.
export const RIVER_CTA_SLOT = "<!--river-cta-->";
export const riverCta = (river) => `<div class="river-cta" data-river-cta>
  <h3>Get alerts when the ${esc(river)} turns prime</h3>
  <p>Subscribe and we'll tell you when the ${esc(river)}'s conditions turn prime, and which other rivers near you are fishing well, with today's fly and where to park.</p>
  <a class="btn primary" href="/?join&subscribe&find=${encodeURIComponent(river)}" data-track="river_cta" data-track-ref="${esc(river)}">Subscribe for river alerts</a>
  <span>7 days free, then $5.00/mo yearly. Cancel anytime.</span>
</div>`;
// The limited-time offer, above the menu on every page. Its end matches the
// Stripe code's expiry, and the bar hides itself then without a rebuild. It
// starts hidden and an inline script shows it before first paint, so nothing
// jumps. Signed-in people see it only once we know they aren't paying members.
// No utm tags: on an internal link they'd overwrite how the visitor found us.
export const DEAL = { code: "FISH2027", percent: 50, ends: "2027-01-01T04:59:00Z", endsText: "December 31" };
export const dealBar = (find = "", now = Date.now()) => now >= Date.parse(DEAL.ends) ? "" : `<div class="deal-bar" id="deal-bar" role="region" aria-label="Limited-time offer" data-nosnippet hidden>
  <p><b>Limited time: ${DEAL.percent}% off your first year.</b> Yearly plan, code <b class="deal-code">${DEAL.code}</b>. Ends ${DEAL.endsText}.</p>
  <a href="/?join&subscribe${find ? `&find=${encodeURIComponent(find)}` : ""}" data-track="deal_bar" data-track-ref="${DEAL.code}">Get the deal</a>
  <button type="button" aria-label="Close the offer">×</button></div>
<script>(function(){var b=document.getElementById("deal-bar"),k="mkDeal-${DEAL.code}",get=function(x){try{return localStorage.getItem(x)}catch(e){return null}};
if(Date.now()>=Date.parse("${DEAL.ends}")||get(k)==="x")return;
b.querySelector("button").onclick=function(){b.hidden=true;try{localStorage.setItem(k,"x")}catch(e){}};
if(get("mkMember")!=="1"){b.hidden=false;return;}
fetch("/bk/auth/me",{credentials:"include"}).then(function(r){return r.ok?r.json():null}).then(function(m){if(m&&m.entitlement!=="active"&&m.entitlement!=="trialing")b.hidden=false;}).catch(function(){});})();</script>
`;
// Paying members already get the alerts, so the section hides for them.
const RIVER_CTA_SCRIPT = `<script>(function(){var el=document.querySelectorAll("[data-river-cta]");if(!el.length)return;try{if(localStorage.getItem("mkMember")!=="1")return;}catch(e){return;}
fetch("/bk/auth/me",{credentials:"include"}).then(function(r){return r.ok?r.json():null}).then(function(m){if(m&&(m.entitlement==="active"||m.entitlement==="trialing"))el.forEach(function(x){x.style.display="none";});}).catch(function(){});})();</script>`;
// Google Tag Manager (the owner's container), for Google Analytics page views
// and conversion tags such as sign_up. One container only: a second one that
// also loaded the same GA4 ID (GTM-WTM4V65P, removed 27 Nov 2026) stopped the
// sign_up tag from sending. Also in the app's index.html.
export const GTM_IDS = ["GTM-NMKQRJDM"];
// Loaded once the page has finished loading, so the containers (about 360 KB
// of script) don't compete with the first screen on a phone. Events pushed
// before then wait on the dataLayer and are sent when GTM starts.
export const GTM_HEAD = `<script>(function(w,d){w.dataLayer=w.dataLayer||[];var go=function(){${GTM_IDS.map((id) => `w.dataLayer.push({'gtm.start':new Date().getTime(),event:'gtm.js'});var j=d.createElement('script');j.async=true;j.src='https://www.googletagmanager.com/gtm.js?id=${id}';d.head.appendChild(j);`).join("")}};
if(d.readyState==='complete')setTimeout(go,0);else w.addEventListener('load',function(){setTimeout(go,0);});})(window,document);</script>`;
export const GTM_BODY = GTM_IDS.map((id) => `<noscript><iframe src="https://www.googletagmanager.com/ns.html?id=${id}" height="0" width="0" style="display:none;visibility:hidden"></iframe></noscript>`).join("");
// Social profiles shown in the footer and in the site's Organization data.
export const SOCIAL = [
  { name: "Instagram", url: "https://www.instagram.com/muddyyorkfishing/",
    svg: '<rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none"/>' },
  { name: "Facebook", url: "https://www.facebook.com/share/1K8TkgPzcF/?mibextid=wwXIfr",
    svg: '<path d="M14 8h3V4h-3a4 4 0 0 0-4 4v3H7v4h3v6h4v-6h3l1-4h-4V8z"/>' },
  { name: "Substack", url: "https://muddyyorkfishing.substack.com/",
    svg: '<path d="M5 4h14M5 8h14M5 12h14v8l-7-4-7 4z"/>' },
];
export const HOME = "/fishing/";                        // marketing landing (root is the app)
export const BRAND = "Muddy York Fishing";
export const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// A photo band under the nav for inner pages: { src, alt, pos }.
const photoBand = (ph) => ph ? `<div class="page-photo" role="img" aria-label="${esc(ph.alt || "")}" style="background-image:url('${ph.src}');background-position:${ph.pos || "center"}"></div>` : "";
// The last thing on every page before the footer: one clear way into the app.
const joinBand = () => `<section class="join" data-lazy-bg aria-label="Join ${BRAND}"><div class="wrap join-inner">
  <div><h2>Fish the right river tomorrow morning.</h2>
  <p>Live conditions, today's official season status and the fly to tie on, for 30+ Southern Ontario rivers. Try every feature free for 7 days.</p></div>
  <div class="join-cta"><a class="btn primary" href="${APP_URL}">Start your 7 free days</a><a class="join-signin" href="${SIGNIN_URL}">Already a member? Sign in</a></div>
</div></section>`;

export function page(opts) {
  const { find } = opts;
  let html = pageHtml(opts);
  if (find) {
    const f = encodeURIComponent(find);
    html = html.split(RIVER_CTA_SLOT).join(riverCta(find))
      .replaceAll(`href="${APP_URL}"`, `href="${APP_URL}&find=${f}"`).replaceAll(`href="${SIGNIN_URL}"`, `href="${SIGNIN_URL}&find=${f}"`)
      .replace("</body>", `${RIVER_CTA_SCRIPT}\n</body>`);
  }
  return html.split(RIVER_CTA_SLOT).join("");
}
function pageHtml({ title, description, canonical, body, schema, ogImage, ogType = "website", extraHead = "", stickyCta = "", tail = "", photo = null, join = true, find = "" }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
${GTM_HEAD}
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}"/>
<link rel="canonical" href="${canonical}"/>
<meta property="og:type" content="${ogType}"/>
<meta property="og:title" content="${esc(title)}"/>
<meta property="og:description" content="${esc(description)}"/>
<meta property="og:url" content="${canonical}"/>
<meta property="og:image" content="${esc(ogImage || SITE_URL + "/crest.png")}"/>
<meta name="twitter:card" content="summary_large_image"/>
<meta name="theme-color" content="#2C4C3B"/>
<link rel="icon" type="image/png" href="/crest-96.png"/>
${extraHead ? extraHead + "\n" : ""}<link rel="preconnect" href="https://fonts.googleapis.com"/>
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin/>
<link href="https://fonts.googleapis.com/css2?family=Playfair+Display:wght@600;700;800&family=Public+Sans:wght@400;600;700&display=swap" rel="stylesheet"/>
<style>
.join.bg-on{background-image:linear-gradient(90deg,rgba(22,36,27,.94),rgba(22,36,27,.78)),url('/img/site/wading-anglers.jpg');}
@media(max-width:820px){.join.bg-on{background-image:linear-gradient(90deg,rgba(22,36,27,.94),rgba(22,36,27,.78)),url('/img/site/wading-anglers-sm.jpg');}}
.river-cta{margin:22px 0;padding:20px 20px 18px;border:2px solid var(--gold);border-radius:14px;background:var(--panel);}
.river-cta h3{margin:0 0 6px;font-size:21px;}.river-cta p{margin:0 0 14px;color:var(--dim);}
.river-cta span{display:block;margin-top:9px;font-size:13px;color:var(--dim);}
:root{--pine:#2C4C3B;--ink:#1B2A20;--gold:#D4AF37;--brass:#A8862A;--brick:#8C3B2E;--cream:#F4EFE6;--panel:#FBF7EF;--line:#DED6C4;--text:#2A2A2A;--dim:#5C5A4E;}
*{box-sizing:border-box;margin:0;padding:0;}
html{background:var(--ink);}
body{font-family:"Public Sans",system-ui,Arial,sans-serif;color:var(--text);background:var(--cream);line-height:1.6;-webkit-font-smoothing:antialiased;
  min-height:100vh;min-height:100dvh;display:flex;flex-direction:column;}
body>*{flex-shrink:0;width:100%;min-width:0;}
h1,h2,h3{font-family:"Playfair Display",Georgia,serif;color:var(--pine);line-height:1.2;}
a{color:var(--brick);}
img{max-width:100%;}
.wrap{max-width:1080px;margin:0 auto;padding:0 20px;}
header.nav{position:sticky;top:0;z-index:20;background:var(--pine);border-bottom:3px solid var(--gold);}
.nav .wrap{display:flex;align-items:center;gap:12px;padding:12px 20px;}
.nav a.brand{display:flex;align-items:center;gap:10px;text-decoration:none;}
.nav .brand img{width:38px;height:38px;}
.nav .brand b{font-family:"Playfair Display",serif;font-size:19px;color:#EFE9DB;}
.nav .links{margin-left:auto;display:flex;gap:18px;align-items:center;}
.nav .links a{color:#CBD8C9;text-decoration:none;font-weight:600;font-size:14px;}
.nav .cta{background:var(--brick);color:#fff!important;padding:8px 16px;border-radius:8px;}
.btn{display:inline-block;font-weight:700;text-decoration:none;padding:13px 22px;border-radius:10px;border:1px solid var(--pine);}
.btn.primary{background:var(--brick);border-color:var(--brick);color:#fff;}
.btn.ghost{background:transparent;color:var(--pine);}
.hero{background:var(--pine);color:#EFE9DB;padding:64px 0;}
.hero .wrap{display:grid;grid-template-columns:1.2fr .8fr;gap:32px;align-items:center;}
.hero h1{color:#fff;font-size:42px;font-weight:800;}
.hero p{color:#CBD8C9;font-size:18px;margin:16px 0 24px;}
.hero .art{display:flex;justify-content:center;}
.hero .art img{width:230px;filter:drop-shadow(0 12px 30px rgba(0,0,0,.35));}
.section{padding:56px 0;}
.section.alt{background:var(--panel);}
.section h2{font-size:30px;text-align:center;}
.section .sub{text-align:center;color:var(--dim);max-width:640px;margin:10px auto 0;}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:18px;margin-top:34px;}
.card{background:#fff;border:1px solid var(--line);border-radius:14px;padding:22px;}
.card h3{font-size:18px;margin-bottom:8px;}
.card p{color:var(--dim);font-size:14.5px;}
.price{display:grid;grid-template-columns:1fr 1fr;gap:18px;max-width:640px;margin:34px auto 0;}
.plan{background:#fff;border:1px solid var(--line);border-radius:16px;padding:26px;text-align:center;}
.plan.best{border:2px solid var(--gold);position:relative;}
.plan .tag{position:absolute;top:-12px;left:50%;transform:translateX(-50%);background:var(--gold);color:#3a2f0a;font-size:11px;font-weight:800;letter-spacing:.5px;text-transform:uppercase;padding:3px 12px;border-radius:20px;}
.plan .amt{font-family:"Playfair Display",serif;font-size:36px;color:var(--pine);font-weight:800;}
.plan .per{color:var(--dim);font-size:14px;}
.rivers-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:12px;margin-top:28px;}
.river-link{display:block;background:#fff;border:1px solid var(--line);border-radius:12px;padding:15px 16px;text-decoration:none;color:var(--text);}
.river-link b{color:var(--pine);font-family:"Playfair Display",serif;font-size:16px;}
.river-link span{display:block;color:var(--dim);font-size:13px;margin-top:2px;}
.faq{max-width:760px;margin:30px auto 0;}
.faq details{background:#fff;border:1px solid var(--line);border-radius:12px;padding:14px 18px;margin-bottom:10px;}
.faq summary{font-weight:700;color:var(--pine);cursor:pointer;}
.faq p{margin-top:8px;color:var(--dim);}
.crumbs{font-size:13px;color:var(--dim);padding:18px 0 0;}
.crumbs a{color:var(--brass);text-decoration:none;}
.prose{max-width:760px;margin:0 auto;}
.prose h1{font-size:34px;margin:14px 0 6px;}
.prose .meta{color:var(--dim);margin-bottom:20px;}
.prose h2{font-size:23px;margin:28px 0 10px;text-align:left;}
.prose p{margin:10px 0;}
.prose ul{margin:10px 0 10px 22px;}
.prose li{margin:6px 0;}
.pill{display:inline-block;background:#fff;border:1px solid var(--line);border-radius:20px;padding:4px 12px;font-size:13px;font-weight:700;color:var(--pine);margin:3px 6px 3px 0;}
.callout{background:var(--panel);border:1px solid var(--gold);border-radius:14px;padding:22px;margin:26px 0;text-align:center;}
.callout h3{font-size:20px;margin-bottom:8px;}
footer{background:var(--ink);color:#9FB0A0;padding:40px 0 28px;font-size:14px;margin-top:auto;}
footer a{color:#CBD8C9;text-decoration:none;}
footer a:hover{color:#fff;}
.foot-grid{display:grid;grid-template-columns:1.3fr 1fr 1fr 1fr;gap:28px;}
.foot-brand p{margin:10px 0 16px;max-width:260px;line-height:1.5;}
.foot-brand .fb-name{font-family:'Playfair Display',Georgia,serif;font-weight:700;font-size:18px;color:#EFE9DB;}
.foot-col h4{color:#EFE9DB;font-size:12px;letter-spacing:1.4px;text-transform:uppercase;margin:0 0 10px;font-family:inherit;}
.foot-col ul{list-style:none;margin:0;padding:0;}
.foot-col li{margin:0;}
.foot-col a{display:block;padding:6px 0;}
.foot-legal{border-top:1px solid rgba(239,233,219,.12);margin-top:28px;padding-top:16px;font-size:13px;display:flex;flex-wrap:wrap;gap:8px 18px;justify-content:space-between;}
@media(max-width:820px){.foot-grid{grid-template-columns:1fr 1fr;gap:22px 18px;}.foot-brand{grid-column:1/-1;}.foot-col a{padding:9px 0;}}
.deal-bar{display:flex;align-items:center;justify-content:center;gap:14px;padding:9px 14px;background:var(--brick);color:#fff;font:15px/1.35 system-ui,-apple-system,Arial,sans-serif;}/* no web font: its late swap re-wrapped the bar and shifted the page */
.deal-bar[hidden]{display:none;}.deal-bar p{margin:0;}.deal-bar .deal-code{letter-spacing:.06em;color:#FFE7A3;}
.deal-bar a{flex-shrink:0;background:#fff;color:var(--brick);font-weight:700;text-decoration:none;padding:7px 13px;border-radius:8px;}
.deal-bar button{flex-shrink:0;background:none;border:0;color:#fff;font-size:22px;line-height:1;padding:6px;cursor:pointer;}
@media(max-width:600px){.deal-bar{gap:9px;padding:8px 10px;font-size:13.5px;}}
.now-block{margin:12px 0 10px;padding:12px 15px;border-left:4px solid var(--gold);background:var(--panel);border-radius:0 10px 10px 0;}
.now-block .now-line{margin:0 0 4px;font-size:16px;}.now-block .now-score{font-family:"Playfair Display",Georgia,serif;font-weight:800;color:var(--pine);font-size:19px;}
.now-block .now-foot{margin:6px 0 0;font-size:13px;color:var(--dim);}
.live-status{margin:10px 0 14px;font-size:13px;color:var(--dim);display:flex;flex-wrap:wrap;gap:8px;align-items:center;}
.st{display:inline-block;font-size:12.5px;font-weight:700;padding:3px 10px;border-radius:14px;white-space:nowrap;}
.st.open{background:#2C4C3B1a;color:var(--pine);border:1px solid var(--pine);}
.st.closed{background:#8C3B2E14;color:var(--brick);border:1px solid var(--brick);}
.run-status{margin:12px 0 16px;padding:12px 14px;border-radius:10px;background:var(--panel);border:1px solid var(--gold);font-size:15px;line-height:1.5}
.run-status b{color:var(--pine);margin-right:4px}
.run-status .rs-cta{display:inline-block;margin-left:6px;font-weight:700;font-size:14px}
.st.check{background:#D4AF3726;color:#6b4f12;border:1px solid var(--gold);}
.cta-row{display:flex;flex-wrap:wrap;gap:12px;align-items:center;margin:18px 0 6px;}
.cta-row span{color:var(--dim);font-size:14px;}
.src{font-size:13px;color:var(--dim);}
.tbl-wrap{overflow-x:auto;}
table.months{border-collapse:collapse;width:100%;min-width:480px;margin:10px 0 4px;font-size:14px;}
table.months th,table.months td{text-align:center;padding:6px 3px;border-bottom:1px solid var(--line);}
table.months td:first-child{text-align:left;white-space:nowrap;padding-right:10px;}
table.months td.m3{color:var(--pine);font-weight:700;}table.months td.m2{color:var(--brass);}table.months td.m1{color:var(--dim);}
.prose h3{font-size:18px;margin:20px 0 6px;}
.gauge{background:#fff;border:1px solid var(--line);border-radius:12px;padding:14px 16px;margin:10px 0 6px;}
.g-row{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;}
.g-row>div{min-width:0;}
.g-row b{display:block;font-family:"Playfair Display",serif;font-size:24px;color:var(--pine);line-height:1.1;overflow-wrap:anywhere;}
.g-row b[data-k="trend"]{font-size:18px;line-height:1.35;}
.g-row span{display:block;font-size:11px;color:var(--dim);text-transform:uppercase;letter-spacing:.4px;line-height:1.35;margin-top:3px;}
.g-label{margin:0 0 8px !important;font-size:14px;}
.g-note{font-size:13px;color:var(--dim);margin:10px 0 0 !important;}
.fly-list{list-style:none;margin:10px 0 !important;padding:0;}
.fly-list li{padding:10px 0;border-bottom:1px solid var(--line);margin:0 !important;}
.live-status.mini{display:inline-flex;margin:0 0 0 6px;vertical-align:middle;}
table.temps td,table.temps th{text-align:left !important;padding:7px 8px;}
.sticky-cta{display:none;}
@media(max-width:820px){.sticky-cta{display:flex;position:fixed;left:0;right:0;bottom:0;z-index:30;padding:10px 14px calc(10px + env(safe-area-inset-bottom));background:var(--pine);border-top:2px solid var(--gold);gap:10px;align-items:center;justify-content:space-between;}
.sticky-cta span{color:#EFE9DB;font-size:13px;}.sticky-cta a{background:var(--brick);color:#fff;text-decoration:none;font-weight:700;padding:10px 14px;border-radius:9px;font-size:14px;white-space:nowrap;}
body.has-sticky{padding-bottom:70px;}}
.nav .links a.signin{color:#EFE9DB;border:1px solid rgba(239,233,219,.35);padding:7px 14px;border-radius:8px;}
.page-photo{height:clamp(150px,24vw,280px);background-size:cover;background-color:var(--pine);position:relative;}
.page-photo::after{content:"";position:absolute;inset:0;background:linear-gradient(180deg,rgba(22,36,27,.05),rgba(22,36,27,.35));}
.join{background:rgb(22,36,27) center 40%/cover;color:#EFE9DB;padding:56px 0;border-top:3px solid var(--gold);}
.join-inner{display:grid;grid-template-columns:1.4fr 1fr;gap:28px;align-items:center;}
.join h2{color:#fff;font-size:30px;text-align:left;}
.join p{color:#CBD8C9;margin-top:10px;max-width:560px;}
.join-cta{display:flex;flex-direction:column;align-items:flex-start;gap:12px;}
.join-signin{color:#EFE9DB;font-weight:600;}
.btn{transition:transform .15s ease,background .15s ease;}
.btn.primary:hover{background:#7a3328;}
.btn:focus-visible,a:focus-visible,summary:focus-visible{outline:3px solid var(--gold);outline-offset:3px;}
@media(max-width:820px){.join-inner{grid-template-columns:1fr;}.join h2{font-size:25px;}.nav .links a.signin{display:none;}}
.mnav{display:none;margin-left:auto;position:static;}
.mnav summary{list-style:none;cursor:pointer;width:44px;height:44px;display:flex;flex-direction:column;justify-content:center;gap:5px;padding:0 10px;border-radius:8px;border:1px solid rgba(239,233,219,.35);}
.mnav summary::-webkit-details-marker{display:none;}
.mnav summary span{display:block;height:2px;background:#EFE9DB;border-radius:2px;transition:transform .2s ease,opacity .2s ease;}
.mnav[open] summary span:nth-child(1){transform:translateY(7px) rotate(45deg);}
.mnav[open] summary span:nth-child(2){opacity:0;}
.mnav[open] summary span:nth-child(3){transform:translateY(-7px) rotate(-45deg);}
.mnav-panel{position:absolute;left:0;right:0;top:100%;background:var(--pine);border-bottom:3px solid var(--gold);padding:8px 20px 20px;display:flex;flex-direction:column;box-shadow:0 18px 30px rgba(0,0,0,.25);max-height:calc(100vh - 70px);overflow-y:auto;}
.mnav-panel>a{color:#EFE9DB;text-decoration:none;font-weight:600;font-size:17px;padding:12px 2px;border-bottom:1px solid rgba(239,233,219,.14);}
.mnav-cta{display:flex;flex-direction:column;gap:10px;margin-top:16px;}
.mnav-cta .btn{text-align:center;}
.btn.ghost-light{color:#EFE9DB;border-color:rgba(239,233,219,.5);background:transparent;}
.social{display:flex;gap:10px;flex-wrap:wrap;}
.social a{display:inline-flex;align-items:center;justify-content:center;width:44px;height:44px;border-radius:50%;border:1px solid rgba(239,233,219,.28);transition:background .15s ease,border-color .15s ease;}
.social a:hover{background:rgba(239,233,219,.1);border-color:var(--gold);}
@media(max-width:820px){.nav .links{display:none;}.mnav{display:block;}}
@media(max-width:820px){.hero .wrap{grid-template-columns:1fr;}.hero .art{order:-1;}.grid{grid-template-columns:1fr;}.price{grid-template-columns:1fr;}.nav .links a:not(.cta){display:none;}}
</style>
${schema ? `<script type="application/ld+json">${JSON.stringify(schema).replace(/</g, "\\u003c")}</script>` : ""}
</head>
<body${stickyCta ? ' class="has-sticky"' : ""}>
${GTM_BODY}
${dealBar(find)}<header class="nav"><div class="wrap">
  <a class="brand" href="${HOME}"><img src="/crest-96.png" width="38" height="38" alt="${BRAND} crest"/><b>Muddy York <span style="color:var(--gold)">Fishing</span></b></a>
  <nav class="links" aria-label="Main">
    <a href="/rivers/">Rivers</a><a href="/fly-fishing/">Fly fishing</a><a href="/steelhead/">Steelhead</a><a href="/blog/">Blog</a><a href="${HOME}#pricing">Pricing</a>
    <a class="signin" href="${SIGNIN_URL}">Sign in</a><a class="cta" href="${APP_URL}">Start free</a>
  </nav>
  <details class="mnav">
    <summary aria-label="Menu"><span></span><span></span><span></span></summary>
    <nav class="mnav-panel" aria-label="Menu">
      <a href="${HOME}">Home</a><a href="/rivers/">Rivers</a><a href="/fly-fishing/">Fly fishing</a><a href="/fishing-spots/near-me/">Spots near me</a><a href="/salmon-run/">Salmon run</a><a href="/steelhead/">Steelhead</a>
      <a href="/fishing-spots/">Fishing spots by town</a><a href="/ice-fishing/">Ice fishing</a><a href="/regulations/">Regulations</a><a href="/guides/ontario-fishing-licence/">Fishing licence</a><a href="/gifts/">Gifts</a><a href="/guides/">Guides</a><a href="/blog/">Blog</a><a href="${HOME}#pricing">Pricing</a>
      <div class="mnav-cta"><a class="btn primary" href="${APP_URL}">Start your 7 free days</a><a class="btn ghost-light" href="${SIGNIN_URL}">Sign in</a></div>
    </nav>
  </details>
</div></header>
${photoBand(photo)}
${body}
${join ? joinBand() : ""}
<footer><div class="wrap">
  <div class="foot-grid">
    <div class="foot-brand">
      <div class="fb-name">Muddy York <span style="color:var(--gold)">Fishing</span></div>
      <p>Live conditions, official seasons and what to tie on for Southern Ontario trout, steelhead and salmon rivers.</p>
      <div class="social" aria-label="Follow us">${SOCIAL.map((x) => `<a href="${x.url}" rel="noopener" target="_blank" aria-label="${x.name}" title="${x.name}"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${x.svg}</svg></a>`).join("")}</div>
    </div>
    <nav class="foot-col" aria-label="Fishing"><h4>Fishing</h4><ul>
      <li><a href="/rivers/">Rivers</a></li><li><a href="/fly-fishing/">Fly fishing</a></li><li><a href="/fishing-spots/near-me/">Spots near me</a></li><li><a href="/salmon-run/">Salmon run</a></li><li><a href="/steelhead/">Steelhead</a></li><li><a href="/ice-fishing/">Ice fishing</a></li><li><a href="/regions/">Regions</a></li><li><a href="/fishing-spots/">Spots by town</a></li>
    </ul></nav>
    <nav class="foot-col" aria-label="Learn"><h4>Learn</h4><ul>
      <li><a href="/guides/">Guides</a></li><li><a href="/regulations/">Regulations</a></li><li><a href="/guides/ontario-fishing-licence/">Fishing licence</a></li><li><a href="/blog/">Blog</a></li>
    </ul></nav>
    <nav class="foot-col" aria-label="Muddy York"><h4>Muddy York</h4><ul>
      <li><a href="/fly-fishing-app/">The app</a></li><li><a href="${HOME}#pricing">Pricing</a></li><li><a href="/gifts/">Gifts</a></li><li><a href="/contact/">Contact</a></li>
    </ul></nav>
  </div>
  <div class="foot-legal"><span>© ${new Date().getFullYear()} ${BRAND}</span><span style="display:flex;gap:18px;flex-wrap:wrap"><a href="/privacy/">Privacy</a><a href="/terms/">Terms</a><a href="/photo-credits/">Photo credits</a></span></div>
</div></footer>
${stickyCta ? `<div class="sticky-cta"><span>7 days free</span><a href="${APP_URL}">${esc(stickyCta)}</a></div>` : ""}
${tail}
<script>/* Photos below the fold load as they come near the screen, so they
   don't compete with the first screen for bandwidth on a phone. */
(function(){var els=document.querySelectorAll("[data-lazy-bg]");var on=function(e){e.classList.add("bg-on");};
if(!("IntersectionObserver" in window)){els.forEach(on);return;}
var io=new IntersectionObserver(function(es){es.forEach(function(x){if(x.isIntersecting){on(x.target);io.unobserve(x.target);}});},{rootMargin:"600px 0px"});
els.forEach(function(e){io.observe(e);});})();</script>
<script>
/* Site analytics (first-party, no third parties). Every page view, link and
   button click, how far down the page people scroll and how long they stay.
   visitorId (this browser) and sessionId (this visit, renewed after 30 idle
   minutes) are shared with the app, so one person's path from a search result
   to membership reads as one journey. Nothing typed into forms is recorded. */
(function(){try{
  try{if(localStorage.getItem("mkNoTrack")==="1")return;}catch(e){}
  if(navigator.webdriver||/bot|crawl|spider|headless|lighthouse/i.test(navigator.userAgent))return;
  var rid=function(){return (Date.now().toString(36)+Math.random().toString(36).slice(2,12)).slice(0,22);};
  var ls=function(k,v){try{if(v===undefined)return localStorage.getItem(k);localStorage.setItem(k,v);}catch(e){}};
  var vid=ls("mkVid");if(!vid){vid=rid();ls("mkVid",vid);}
  var now=Date.now(),last=+(ls("mkSeen")||0),sid=ls("mkSid"),fresh=!sid||now-last>1800000;
  if(fresh){sid=rid();ls("mkSid",sid);}ls("mkSeen",String(now));
  var q=[],path=(location.pathname||"/").slice(0,120);
  var send=function(){if(!q.length)return;var b=JSON.stringify({visitorId:vid,sessionId:sid,events:q.splice(0,50)});
    try{fetch("/bk/api/events",{method:"POST",credentials:"include",headers:{"Content-Type":"application/json"},keepalive:true,body:b}).catch(function(){});}catch(e){}};
  var ev=function(type,ref,meta){q.push({type:type,ref:ref||null,meta:meta||undefined});};

  /* Where they came from: utm_source, else the referring site. */
  var p=new URLSearchParams(location.search),u=(p.get("utm_source")||"").trim().toLowerCase(),src;
  if(u){src=u.slice(0,60);}else{var r=document.referrer;if(!r){src="direct";}else{try{var h=new URL(r).hostname.replace(/^www\\./,"");
    if(h===location.hostname)src="direct";else if(/google\\./.test(h))src="google";else if(/(bing\\.|duckduckgo|yahoo)/.test(h))src="search:"+h.split(".")[0];
    else if(/(facebook|fb\\.|instagram|t\\.co|twitter|x\\.com|reddit|youtube|tiktok|linkedin|pinterest)/.test(h))src=h.split(".")[0];else src=h.slice(0,60);}catch(e){src="direct";}}}
  var meta={source:src,referrer:(document.referrer||"").slice(0,200),landing:path,utmSource:p.get("utm_source")||null,utmMedium:p.get("utm_medium")||null,utmCampaign:p.get("utm_campaign")||null};
  try{if(!localStorage.getItem("mkAttr"))localStorage.setItem("mkAttr",JSON.stringify(meta));}catch(e){}
  if(fresh){var ua=navigator.userAgent||"";
    ev("session_start",src,{source:src,referrer:meta.referrer,landing:path,utmCampaign:meta.utmCampaign,
      type:/mobile|iphone|android/i.test(ua)?"Mobile":"Desktop",
      os:/iphone|ipad|ipod/i.test(ua)?"iOS":/android/i.test(ua)?"Android":/mac os/i.test(ua)?"macOS":/windows/i.test(ua)?"Windows":"Other",
      w:window.innerWidth,lang:(navigator.language||"").slice(0,10)});}
  /* First-touch acquisition, once per browser session (the app shares the flag). */
  try{if(sessionStorage.getItem("mkVisit")!=="1"){sessionStorage.setItem("mkVisit","1");ev("visit",src,meta);ev("landing",path);}}catch(e){}
  ev("pageview",path,{title:document.title.slice(0,90),referrer:fresh?meta.referrer:undefined});
  /* Members reading a river page: note which river, for their updates. */
  try{var el=document.querySelector("[data-reach]");if(el&&ls("mkMember")==="1")ev("page_view",el.getAttribute("data-reach"),{path:path});}catch(e){}
  send();

  /* Clicks on links and buttons: what they tapped and where it goes. */
  document.addEventListener("click",function(e){try{
    var a=e.target.closest&&e.target.closest("a,button,summary");if(!a)return;
    var label=(a.getAttribute("aria-label")||a.textContent||"").replace(/\\s+/g," ").trim().slice(0,60)||"(icon)";
    var href=a.getAttribute("href")||"";
    ev("click",label,{path:path,href:href.slice(0,160),out:/^https?:/.test(href)&&href.indexOf(location.host)<0||undefined});
    var tr=a.getAttribute("data-track");if(tr)ev(tr,a.getAttribute("data-track-ref"),{path:path});
    send();
  }catch(x){}},true);
  document.addEventListener("submit",function(e){try{ev("form_submit",(e.target.id||e.target.getAttribute("name")||"form").slice(0,40),{path:path});send();}catch(x){}},true);

  /* Scroll depth and time on page, sent when they leave. */
  var maxS=0,t0=Date.now();
  var onS=function(){var d=document.documentElement,h=d.scrollHeight-window.innerHeight;var pc=h>0?Math.round((window.scrollY||d.scrollTop)/h*100):100;if(pc>maxS)maxS=Math.min(100,pc);};
  window.addEventListener("scroll",onS,{passive:true});onS();
  var left=false;var leave=function(){if(left)return;left=true;
    ev("page_leave",path,{secs:Math.round((Date.now()-t0)/1000),scroll:maxS});ls("mkSeen",String(Date.now()));send();};
  document.addEventListener("visibilitychange",function(){if(document.visibilityState==="hidden")leave();});
  window.addEventListener("pagehide",leave);
}catch(e){}})();
</script>
</body></html>`;
}

