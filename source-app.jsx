import React, { useState, useMemo, useEffect, useRef, useCallback } from "react";
import { createRoot } from "react-dom/client";
import { buildOverpassQuery, parseOverpassSpots, nearGreatLakeKm, isRiverSpot, searchWords, nameMatches } from "./lib/discovery.js";
import { coldWaterIndex, surveyedTroutSalmon } from "./lib/cold-water.js";
import { RUN_SPOTS, RUN_STATES, RUN_LABEL } from "./lib/run-spots.js";
import { scoreAccuracy } from "./lib/score-accuracy.js";
import { freezingDegreeDays, freezeStage, iceOutlook, iceSpeciesName } from "./lib/ice.js";
import { elevations } from "./lib/terrain.js";
import { inferSpecies } from "./lib/species-inference.js";
import { deriveHabitat } from "./lib/habitat-proxy.js";
import { fetchWithFallback } from "./lib/http.js";
import { applySourcePenalty, sourceBadge } from "./lib/scoring-extra.js";
import { gmapsDirections, directionsUrl, gmapsPin, gImages } from "./lib/deeplinks.js";
import { PRICES, entitlementLabel, isPremiumMe, planPrice, planMonthly, annualSavingPct, TRIAL_DAYS } from "./lib/entitlement-ui.js";
import { Crest, Icon, iconPath } from "./lib/brand.jsx";
import { RADIUS_PRESETS, radiusLabel } from "./lib/radius.js";
import { newNote, hasPin, gmapsPinUrl } from "./lib/notes-model.js";
import { syncNotes } from "./lib/notes-sync.js";
import { mergeFeed } from "./lib/feed-merge.js";
import { statusFor } from "./lib/regs-status.js";
import { REGS_BASE } from "./lib/regs-parse.js";
import { applyBlocks } from "./lib/blocks.js";
import { holdingWater } from "./lib/holding-water.js";
import { estimateFish } from "./lib/fish-estimate.js";
import { catchNudge } from "./lib/catch-nudge.js";
import { emailProblem, suggestEmail } from "./lib/email-validate.js";
import { rankTechniques, reasonText, TECHNIQUES } from "./lib/strategy.js";

/* When a backend proxy is configured (window.MUDDY_API_BASE), discovery,
   parking and routing flow through it (cached + rate-limit-hardened). With no
   API base set, the app calls the public APIs directly, exactly as before. */
const API_BASE = (typeof window !== "undefined" && window.MUDDY_API_BASE) || "";
// Wake the backend the instant the bundle loads (Render free tier sleeps when
// idle and takes ~30s to cold-start), so it's warming while React mounts.
if (API_BASE && typeof window !== "undefined") { try { fetch(API_BASE + "/health", { cache: "no-store" }).catch(() => {}); } catch {} }
async function proxyJSON(path, opts){ const o = opts||{};
  const init = { credentials:"include", headers:{} };
  if(o.method) init.method = o.method;
  if(o.body!=null){ init.headers["Content-Type"]="application/json"; init.body = JSON.stringify(o.body); }
  const r = await fetch(API_BASE + path, init);
  if(!r.ok){ let info=null; try{ info=await r.json(); }catch{} const e=new Error("proxy "+r.status); e.status=r.status; e.info=info; throw e; }
  return r.json(); }

/* ---- Usage telemetry: batch interaction events and flush to the backend ----
   visitorId (this browser) and sessionId (this visit, renewed after 30 idle
   minutes) are shared with the website's tracker, so a person's path from a
   web page into the app reads as one journey in the admin. */
const evQueue=[]; let evTimer=null;
// Bots, and the owner's own browsers (marked when an admin signs in), aren't counted.
const isBot=()=>{ try{ return localStorage.getItem("mkNoTrack")==="1"||navigator.webdriver||/bot|crawl|spider|headless|lighthouse/i.test(navigator.userAgent||""); }catch{ return false; } };
const lsGet=(k)=>{ try{ return localStorage.getItem(k); }catch{ return null; } };
const lsSet=(k,v)=>{ try{ localStorage.setItem(k,v); }catch{} };
const randId=()=>(Date.now().toString(36)+Math.random().toString(36).slice(2,12)).slice(0,22);
let sessionFresh=false;
function trackIds(){
  let vid=lsGet("mkVid"); if(!vid){ vid=randId(); lsSet("mkVid",vid); }
  const now=Date.now(), last=+(lsGet("mkSeen")||0); let sid=lsGet("mkSid");
  if(!sid||now-last>1800000){ sid=randId(); lsSet("mkSid",sid); sessionFresh=true; }
  lsSet("mkSeen",String(now));
  return {visitorId:vid,sessionId:sid};
}
function flushEvents(){
  if(evTimer){ clearTimeout(evTimer); evTimer=null; }
  if(!API_BASE || !evQueue.length || isBot()) return;
  const events=evQueue.splice(0,50);
  try{ fetch(API_BASE+"/api/events",{method:"POST",credentials:"include",headers:{"Content-Type":"application/json"},body:JSON.stringify({...trackIds(),events}),keepalive:true}).catch(()=>{}); }catch{}
}
function logEvent(type,ref,meta){
  if(!API_BASE||!type) return;
  evQueue.push({type,ref:ref||null,meta:meta||undefined});
  if(evQueue.length>=20) flushEvents();
  else if(!evTimer) evTimer=setTimeout(flushEvents,10000);
}
if(typeof window!=="undefined"){
  window.addEventListener("pagehide",flushEvents);
  document.addEventListener("visibilitychange",()=>{ if(document.visibilityState==="hidden") flushEvents(); });
  // Every tap on a button or link: its label, never anything typed.
  document.addEventListener("click",(e)=>{ try{
    const a=e.target.closest&&e.target.closest("a,button,summary,[role=button]"); if(!a) return;
    const label=(a.getAttribute("aria-label")||a.textContent||"").replace(/\s+/g," ").trim().slice(0,60)||"(icon)";
    const href=a.getAttribute("href")||"";
    logEvent("click",label,{app:1,href:href?href.slice(0,160):undefined});
  }catch{} },true);
  // Errors people hit, so broken screens show up in the admin.
  // A bare "Script error." with no file is code the browser won't let us read:
  // a browser add-on or an in-app browser (Instagram, Facebook, Chrome on
  // iPhone) injecting its own scripts. Our own files always report a file/line.
  window.addEventListener("error",(e)=>{ try{
    const stack=e.error&&e.error.stack?String(e.error.stack).split("\n").slice(0,3).join(" | ").slice(0,200):undefined;
    logEvent("js_error",String(e.message||"error").slice(0,120),{src:String(e.filename||"").split("/").pop().slice(0,40),line:e.lineno,col:e.colno,stack,external:!e.filename||undefined});
  }catch{} });
}

// How the admin describes an error event: where it came from, so real app
// bugs stand out from browser noise.
function errorLabel(ref,m){ m=m||{};
  if(!m.src) return `${ref||"Error"} (outside the app's code: a browser add-on or in-app browser, no details given)`;
  return `${ref} (${m.src}${m.line?`:${m.line}`:""})`; }

/* ---- Google Analytics (through Google Tag Manager): conversions go on the
   dataLayer with the page that first brought the visitor in, so GA4 can say
   which pages earn sign-ups. Trials and payments are sent by the server. ---- */
function gaEvent(name,params){ try{
  let a=null; try{ a=JSON.parse(localStorage.getItem("mkAttr")||"null"); }catch{}
  window.dataLayer=window.dataLayer||[];
  window.dataLayer.push({event:name,landing_page:a&&a.landing?String(a.landing).slice(0,100):undefined,referrer_source:a&&a.source?String(a.source).slice(0,60):undefined,...params});
}catch{} }
const gaCookie=()=>{ try{ const m=document.cookie.match(/(?:^|;\s*)_ga=([^;]+)/); return m?decodeURIComponent(m[1]):undefined; }catch{ return undefined; } };

/* ---- Acquisition: record where a visitor came from and the first page they hit,
   once per session (a matching beacon on the marketing pages shares this flag, so
   whichever page is the true entry point is the one recorded). ---- */
function classifySource(){
  try{
    const p=new URLSearchParams(location.search);
    const utm=(p.get("utm_source")||"").trim().toLowerCase();
    if(utm) return utm.slice(0,60);
    const r=document.referrer;
    if(!r) return "direct";
    const h=new URL(r).hostname.replace(/^www\./,"");
    if(h===location.hostname) return "direct";
    if(/google\./.test(h)) return "google";
    if(/(bing\.|duckduckgo|yahoo)/.test(h)) return "search:"+h.split(".")[0];
    if(/(facebook|fb\.|instagram|t\.co|twitter|x\.com|reddit|youtube|tiktok|linkedin|pinterest)/.test(h)) return h.split(".")[0];
    return h.slice(0,60);
  }catch{ return "direct"; }
}
function deviceInfo(){
  try{
    const ua=navigator.userAgent||"";
    const os=/iphone|ipad|ipod/i.test(ua)?"iOS":/android/i.test(ua)?"Android":/mac os/i.test(ua)?"macOS":/windows/i.test(ua)?"Windows":/linux/i.test(ua)?"Linux":"Other";
    const browser=/crios/i.test(ua)?"Chrome":/fxios|firefox/i.test(ua)?"Firefox":/edg/i.test(ua)?"Edge":/chrome/i.test(ua)?"Chrome":/safari/i.test(ua)?"Safari":"Browser";
    const type=/mobile|iphone|android/i.test(ua)?"Mobile":"Desktop";
    return { os, browser, type, standalone:isStandalonePWA(), ua:ua.slice(0,300) };
  }catch{ return {}; }
}
function trackFirstVisit(){
  if(!API_BASE) return;
  const p=new URLSearchParams(location.search);
  const landing=(location.pathname||"/").slice(0,60);
  const attr={ source:classifySource(), referrer:(document.referrer||"").slice(0,200), landing,
    utmSource:p.get("utm_source")||null, utmMedium:p.get("utm_medium")||null, utmCampaign:p.get("utm_campaign")||null };
  // First-touch attribution, kept for the eventual per-user acquisition record.
  try{ if(!localStorage.getItem("mkAttr")) localStorage.setItem("mkAttr",JSON.stringify(attr)); }catch{}
  trackIds();
  if(sessionFresh) logEvent("session_start",attr.source,{source:attr.source,referrer:attr.referrer,landing,utmCampaign:attr.utmCampaign,
    ...(()=>{ const d=deviceInfo(); return {type:d.type,os:d.os,browser:d.browser,standalone:d.standalone}; })(),w:window.innerWidth,lang:(navigator.language||"").slice(0,10)});
  try{ if(sessionStorage.getItem("mkVisit")!=="1"){ sessionStorage.setItem("mkVisit","1"); logEvent("visit",attr.source,attr); logEvent("landing",landing); } }catch{}
  flushEvents();
}
// Once a visitor is signed in, tie their first-touch attribution + device to the
// account (one user-linked event, so the admin can see how each customer arrived).
function sendAcquisitionOnce(userId){
  if(!API_BASE||!userId) return;
  try{ if(localStorage.getItem("mkAttrSent")===userId) return; }catch{}
  let attr=null; try{ attr=JSON.parse(localStorage.getItem("mkAttr")||"null"); }catch{}
  const meta={ ...(attr||{source:"direct"}), device:deviceInfo() };
  logEvent("acquisition", meta.source||"direct", meta); flushEvents();
  try{ localStorage.setItem("mkAttrSent",userId); }catch{}
}

/* ---- PWA install: capture Android/Chrome's install event before React mounts,
   so the "Add to Home Screen" button can trigger the native prompt on demand. */
let _deferredInstall=null;
if(typeof window!=="undefined"){
  window.addEventListener("beforeinstallprompt",(e)=>{ e.preventDefault(); _deferredInstall=e; window.dispatchEvent(new Event("mk-installable")); });
  window.addEventListener("appinstalled",()=>{ _deferredInstall=null; try{localStorage.setItem("mkInstalled","1");}catch{} });
}
const isStandalonePWA=()=> typeof window!=="undefined" && (window.matchMedia&&window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone===true);
// Record the visit once the helpers it uses are defined.
if(typeof window!=="undefined") trackFirstVisit();
const isIOSDevice=()=> typeof navigator!=="undefined" && /iphone|ipad|ipod/i.test(navigator.userAgent) && !/crios|fxios|edgios/i.test(navigator.userAgent);

/* ---- Web Push (prime-condition alerts) ---- */
function pushSupported(){ return typeof navigator!=="undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window; }
function urlB64ToU8(base64){
  const pad="=".repeat((4-base64.length%4)%4);
  const b64=(base64+pad).replace(/-/g,"+").replace(/_/g,"/");
  const raw=atob(b64); const out=new Uint8Array(raw.length);
  for(let i=0;i<raw.length;i++) out[i]=raw.charCodeAt(i);
  return out;
}
async function enablePush(){
  if(!pushSupported()) throw new Error("unsupported");
  const {publicKey,configured}=await proxyJSON("/push/config");
  if(!configured||!publicKey) throw new Error("unconfigured");
  const perm=await Notification.requestPermission();
  if(perm!=="granted") throw new Error("denied");
  const reg=await navigator.serviceWorker.ready;
  let sub=await reg.pushManager.getSubscription();
  if(!sub) sub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:urlB64ToU8(publicKey)});
  await proxyJSON("/push/subscribe",{method:"POST",body:sub.toJSON()});
  return true;
}
async function disablePush(){
  if(!pushSupported()) return;
  const reg=await navigator.serviceWorker.ready;
  const sub=await reg.pushManager.getSubscription();
  if(sub){ try{ await proxyJSON("/push/unsubscribe",{method:"POST",body:{endpoint:sub.endpoint}}); }catch{} try{ await sub.unsubscribe(); }catch{} }
}

/* =============================================================================
   ONTARIO TROUT & SALMON RIVER INTELLIGENCE SYSTEM  —  LIVE EDITION
   Coverage: trout, steelhead and salmon rivers across Southern Ontario

   DATA  /  ENGINE  /  LIVE LAYER  /  UI  are kept separate.

   LIVE LAYER (what's actually fetched vs modeled):
     • Air temp + rainfall : LIVE per-river from Open-Meteo (free, keyless, CORS-ok)
     • Current time/season  : LIVE from device, recomputed on a timer
     • Water temperature    : MODELED from live multi-day air temp damped by each
                              section's cold-water retention (no public real-time
                              temp gauge exists for these reaches)
     • Flow / clarity       : ESTIMATED from recent live rainfall (true Water
                              Survey of Canada gauge data needs a backend proxy —
                              browsers block it via CORS)
   Auto-refreshes weather every 30 min and the clock every minute. Falls back to
   a seasonal climate model if the network is unavailable.
   ============================================================================= */

/* ------------------------------- PALETTE ---------------------------------- */
/* ------- PALETTE — Muddy York Fishing (heritage / Canvas Bone) -------- */
const C = {
  ink:"#F4EFE6",   ink2:"#2C4C3B",  panel:"#FBF8F0", panelHi:"#F1E8D6",
  line:"#D8CBB3",  lineSoft:"#E5DAC4", text:"#2A2A2A", textDim:"#6E6253",
  textFaint:"#9C8E78",
  // signal tokens keep their roles: good=Pine, medium=Brass, low=Brick
  cyan:"#2C4C3B",  cyanDeep:"#1F3A2C", amber:"#D4AF37", amberDeep:"#A8862A",
  red:"#8B3A3A",   white:"#22311F",
  // explicit brand tokens
  pine:"#2C4C3B",  brick:"#8B3A3A", brass:"#D4AF37", bone:"#F4EFE6", iron:"#2A2A2A",
  brickDeep:"#6F2E2E", headText:"#EFE9DB", headDim:"#AEBCA8", headFaint:"#7C8E78",
};
const MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
const CLIMO  = [-5,-4,1,8,15,20,23,22,17,10,4,-2]; // S. Ontario monthly mean air °C (fallback)

/* --------------------------- ON-DEVICE STORAGE ---------------------------- */
/* Stores the seed database, last weather pull, saved location and an analysis
   log in the device's own IndexedDB. Everything stays local to the phone. */
const DB_NAME="river-intel-db", STORE="kv";
function openDB(){ return new Promise((res,rej)=>{ try{ const r=indexedDB.open(DB_NAME,1);
  r.onupgradeneeded=()=>r.result.createObjectStore(STORE);
  r.onsuccess=()=>res(r.result); r.onerror=()=>rej(r.error); }catch(e){ rej(e); } }); }
async function dbGet(k){ try{ const db=await openDB(); return await new Promise((res,rej)=>{
  const q=db.transaction(STORE,"readonly").objectStore(STORE).get(k); q.onsuccess=()=>res(q.result); q.onerror=()=>rej(q.error); }); }catch(e){ return undefined; } }
async function dbSet(k,v){ try{ const db=await openDB(); return await new Promise((res,rej)=>{
  const q=db.transaction(STORE,"readwrite").objectStore(STORE).put(v,k); q.onsuccess=()=>res(true); q.onerror=()=>rej(q.error); }); }catch(e){ return false; } }
function haversineKm(a,b,c,d){ const R=6371,toR=x=>x*Math.PI/180; const dLa=toR(c-a),dLo=toR(d-b);
  const s=Math.sin(dLa/2)**2+Math.cos(toR(a))*Math.cos(toR(c))*Math.sin(dLo/2)**2;
  return Math.round(R*2*Math.atan2(Math.sqrt(s),Math.sqrt(1-s))); }

/* ------------------------------- SPECIES ---------------------------------- */
const SPECIES = {
  STL:{name:"Steelhead",short:"STL",mode:"run",color:C.cyan,
    a:[0.50,0.55,0.85,1.00,0.55,0.10,0.05,0.05,0.35,0.70,0.85,0.60]},
  CHN:{name:"Chinook salmon",short:"CHN",mode:"run",color:C.amber,
    a:[0.00,0.00,0.00,0.00,0.00,0.00,0.05,0.55,1.00,0.70,0.15,0.00]},
  COH:{name:"Coho salmon",short:"COH",mode:"run",color:C.amber,
    a:[0.00,0.00,0.00,0.00,0.00,0.00,0.00,0.10,0.30,0.90,0.70,0.10]},
  BNTr:{name:"Brown trout (lake-run)",short:"BNT-run",mode:"run",color:C.amber,
    a:[0.15,0.15,0.20,0.25,0.15,0.05,0.05,0.10,0.40,0.90,0.80,0.30]},
  BNT:{name:"Brown trout (resident)",short:"BNT",mode:"resident",color:C.amber,
    a:[0.40,0.40,0.60,0.80,0.90,0.85,0.70,0.65,0.85,0.90,0.60,0.45]},
  RBT:{name:"Rainbow trout (resident)",short:"RBT",mode:"resident",color:C.cyan,
    a:[0.30,0.30,0.55,0.80,0.85,0.75,0.60,0.55,0.80,0.85,0.55,0.35]},
  BKT:{name:"Brook trout",short:"BKT",mode:"resident",color:C.cyan,
    a:[0.10,0.10,0.10,0.70,0.95,0.90,0.75,0.70,0.85,0.15,0.10,0.10]},
  ATS:{name:"Atlantic salmon (restoration)",short:"ATS",mode:"run",color:C.cyan,
    a:[0.05,0.05,0.05,0.05,0.20,0.40,0.50,0.55,0.60,0.40,0.10,0.05]},
  LAT:{name:"Lake trout",short:"LAT",mode:"resident",color:C.cyan,
    a:[0.70,0.65,0.70,0.60,0.30,0.15,0.10,0.10,0.25,0.55,0.75,0.75]},
  SMB:{name:"Smallmouth bass",short:"SMB",mode:"resident",color:C.amber,
    a:[0.05,0.05,0.10,0.35,0.75,0.95,0.90,0.85,0.75,0.55,0.20,0.08]},
  NP:{name:"Northern pike",short:"NP",mode:"resident",color:C.cyan,
    a:[0.35,0.35,0.55,0.85,0.80,0.60,0.50,0.50,0.65,0.80,0.70,0.45]},
  WAL:{name:"Walleye",short:"WAL",mode:"resident",color:C.amber,
    a:[0.30,0.30,0.55,0.80,0.70,0.60,0.55,0.55,0.70,0.80,0.60,0.40]},
  PAN:{name:"Panfish",short:"PAN",mode:"resident",color:C.cyan,
    a:[0.15,0.15,0.30,0.60,0.85,0.95,0.90,0.85,0.75,0.55,0.30,0.18]},
};

/* ------------------------------ DATA LAYER -------------------------------- */
/* lat/lon = representative point used for the live weather query             */
const RIVERS = [
  { id:"grand-tw", river:"Grand River", section:"Tailwater — Shand Dam to West Montrose",
    region:"Grand / inland tailwater", zone:"FMZ 16", water:"Bottom-draw tailwater",
    species:["BNT","RBT"], lat:43.71, lon:-80.37,
    h:{hold:88,struct:80,spawn:70,cold:95,ox:86,gw:60}, history:90, report:80, reportAge:2, conf:88,
    note:"Cold bottom-draw release from Belwood keeps this reach trout-cold through summer. Ontario's premier resident brown-trout water and effectively a year-round fishery." },
  { id:"grand-lower", river:"Grand River", section:"Lower — Caledonia to Lake Erie (Dunnville)",
    region:"Lake Erie tributary", zone:"FMZ 16", water:"Large warm-tempered river",
    species:["STL","BNTr"], lat:43.00, lon:-79.95,
    h:{hold:80,struct:74,spawn:66,cold:40,ox:74,gw:35}, history:78, report:70, reportAge:3, conf:78,
    note:"Lake Erie steelhead push in fall and again early spring. Warms hard in summer — a cold-season fishery only." },
  { id:"credit-lower", river:"Credit River", section:"Lower — mouth to Streetsville",
    region:"Lake Ontario tributary", zone:"FMZ 16", water:"Mid-size tributary",
    species:["STL","CHN","BNTr","ATS"], lat:43.58, lon:-79.71,
    h:{hold:76,struct:72,spawn:72,cold:46,ox:76,gw:45}, history:84, report:82, reportAge:1, conf:84,
    note:"Heavy chinook run late Aug–Sep, strong spring steelhead, and an active Atlantic-salmon restoration. Lower reach warms and thins out in mid-summer." },
  { id:"credit-upper", river:"Credit River", section:"Upper — Forks of the Credit / Belfountain",
    region:"Inland cold-water", zone:"FMZ 16", water:"Forested freestone + spring input",
    species:["BKT","BNT"], lat:43.78, lon:-80.00,
    h:{hold:70,struct:80,spawn:80,cold:80,ox:86,gw:75}, history:74, report:55, reportAge:4, conf:78,
    note:"Shaded, spring-influenced headwaters holding wild brook and brown trout. A genuine summer cold-water option while the lower river sleeps." },
  { id:"ganaraska", river:"Ganaraska River", section:"Lower — Port Hope below the fishway",
    region:"Lake Ontario tributary", zone:"FMZ 17", water:"Classic steelhead tributary",
    species:["STL","CHN"], lat:43.95, lon:-78.29,
    h:{hold:80,struct:70,spawn:86,cold:50,ox:78,gw:50}, history:92, report:85, reportAge:1, conf:86,
    note:"One of Ontario's great steelhead factories — exceptional spring and late-fall runs. Migratory-driven, so out of season it goes quiet." },
  { id:"notty-main", river:"Nottawasaga River", section:"Main stem — Angus to Wasaga",
    region:"Georgian Bay tributary", zone:"FMZ 16", water:"Large tributary, soft bottom",
    species:["STL","CHN"], lat:44.32, lon:-79.88,
    h:{hold:78,struct:70,spawn:72,cold:42,ox:72,gw:40}, history:86, report:78, reportAge:2, conf:82,
    note:"Big spring steelhead push and a notable fall chinook run. Lower-gradient and warm in summer." },
  { id:"notty-tribs", river:"Nottawasaga tributaries", section:"Mad / Boyne / Pine Rivers (cold tribs)",
    region:"Inland cold-water", zone:"FMZ 16", water:"Spring-fed cold creeks",
    species:["BKT","BNT"], lat:44.32, lon:-80.10,
    h:{hold:68,struct:82,spawn:84,cold:86,ox:88,gw:82}, history:76, report:48, reportAge:6, conf:74,
    note:"Spring-fed feeders that stay cold through July. Strong wild brook-trout habitat that almost never appears in public spot reports." },
  { id:"beaver-lower", river:"Beaver River", section:"Lower — Thornbury below the dam/fishway",
    region:"Georgian Bay tributary", zone:"FMZ 16", water:"Tributary with fishway",
    species:["STL","CHN"], lat:44.56, lon:-80.45,
    h:{hold:82,struct:78,spawn:76,cold:60,ox:80,gw:55}, history:85, report:72, reportAge:3, conf:80,
    note:"Famous Georgian Bay steelhead water with a concentrated run at the Thornbury fishway. Spring and fall are the windows." },
  { id:"twelve-mile", river:"Twelve Mile Creek", section:"St. Catharines / Short Hills cold reach",
    region:"Niagara / inland", zone:"FMZ 16", water:"Spring-fed wild trout stream",
    species:["BKT","BNT"], lat:43.13, lon:-79.25,
    h:{hold:78,struct:82,spawn:78,cold:92,ox:88,gw:90}, history:80, report:50, reportAge:5, conf:76,
    note:"Niagara's only cold-water stream — self-sustaining wild brook trout plus naturalized brown trout. Cold, spring-fed, holds through summer. Heavily protected; special regulations and sanctuary closures apply." },
  { id:"bronte", river:"Bronte Creek", section:"Lower — Oakville to the lake",
    region:"Lake Ontario tributary", zone:"FMZ 16", water:"Small-mid tributary",
    species:["STL","CHN","BNTr"], lat:43.39, lon:-79.71,
    h:{hold:72,struct:72,spawn:74,cold:48,ox:74,gw:45}, history:78, report:74, reportAge:2, conf:80,
    note:"Reliable fall chinook and brown run plus spring steelhead. Low summer flows; cold-season fishery." },
  { id:"sixteen", river:"Sixteen Mile Creek", section:"Lower — Oakville to the lake",
    region:"Lake Ontario tributary", zone:"FMZ 16", water:"Small-mid tributary",
    species:["STL","CHN","BNTr"], lat:43.45, lon:-79.70,
    h:{hold:72,struct:70,spawn:72,cold:46,ox:72,gw:42}, history:76, report:72, reportAge:2, conf:78,
    note:"Sister system to Bronte with a similar fall salmon / spring steelhead rhythm." },
  { id:"duffins", river:"Duffins Creek", section:"Lower — Ajax / Pickering",
    region:"Lake Ontario tributary", zone:"FMZ 17", water:"Small-mid tributary",
    species:["STL","CHN","ATS"], lat:43.85, lon:-79.04,
    h:{hold:74,struct:72,spawn:76,cold:50,ox:76,gw:48}, history:80, report:76, reportAge:1, conf:80,
    note:"Strong, accessible run-fishery and an Atlantic-salmon restoration stream. Spring and fall carry it." },
  { id:"wilmot", river:"Wilmot Creek", section:"Lower — Newcastle",
    region:"Lake Ontario tributary", zone:"FMZ 17", water:"Small cold-leaning tributary",
    species:["STL","CHN","ATS","BNTr"], lat:43.91, lon:-78.59,
    h:{hold:74,struct:74,spawn:80,cold:58,ox:80,gw:60}, history:82, report:68, reportAge:3, conf:80,
    note:"Historic native Atlantic-salmon stream and a key restoration site, with quality steelhead and salmon runs. Holds cold better than most lakeshore creeks." },
  { id:"niagara-lower", river:"Niagara River", section:"Lower — Whirlpool / Devil's Hole drifts",
    region:"Niagara", zone:"FMZ 20", water:"Massive cold tailrace from Lake Erie",
    species:["STL","BNT","LAT"], lat:43.15, lon:-79.05,
    h:{hold:90,struct:86,spawn:58,cold:70,ox:90,gw:40}, history:88, report:80, reportAge:1, conf:84,
    note:"Enormous, oxygen-rich cold river holding steelhead, big browns and lake trout. Peaks late fall through spring; deep and fishable but slower in high summer." },
  { id:"saugeen-denny", river:"Saugeen River", section:"Lower — Denny's Dam to the mouth (Southampton)",
    region:"Lake Huron tributary", zone:"FMZ 16", water:"Large tributary below a dam/fishway",
    species:["STL","CHN","BNTr"], lat:44.48, lon:-81.35,
    h:{hold:84,struct:78,spawn:78,cold:52,ox:80,gw:48}, history:88, report:78, reportAge:2, conf:82,
    note:"One of Lake Huron's premier steelhead rivers. Big spring and fall runs stack below Denny's Dam and the fishway; large, deep holding pools." },
  { id:"maitland-lower", river:"Maitland River", section:"Lower — Benmiller to Goderich",
    region:"Lake Huron tributary", zone:"FMZ 16", water:"Mid-large tributary",
    species:["STL","CHN","RBT"], lat:43.72, lon:-81.65,
    h:{hold:78,struct:76,spawn:74,cold:56,ox:78,gw:52}, history:80, report:66, reportAge:4, conf:78,
    note:"Strong Lake Huron steelhead plus fall chinook and coho runs, with resident rainbow and long, deep holding water; browns are an incidental catch. Fishes best spring and fall; warms in mid-summer." },
  { id:"beaver-upper", river:"Beaver River", section:"Upper — Kimberley to below Eugenia",
    region:"Inland cold-water", zone:"FMZ 16", water:"Spring-fed valley river",
    species:["BNT","BKT","RBT"], lat:44.42, lon:-80.55,
    h:{hold:74,struct:80,spawn:80,cold:82,ox:86,gw:78}, history:76, report:52, reportAge:6, conf:76,
    note:"Cold, spring-fed upper Beaver holds wild brook and brown trout through summer — a genuine warm-season option well above the Thornbury runs." },
  { id:"boyne", river:"Boyne River", section:"Primrose / Boyne valley cold headwaters",
    region:"Inland cold-water", zone:"FMZ 16", water:"Small spring-fed brook-trout stream",
    species:["BKT","BNT"], lat:44.15, lon:-80.05,
    h:{hold:66,struct:82,spawn:84,cold:88,ox:88,gw:84}, history:72, report:44, reportAge:7, conf:72,
    note:"Tiny, cold, spring-fed Nottawasaga feeder holding wild brook trout that stays fishable through July. Rarely appears in public spot reports." },
  { id:"credit-mid", river:"Credit River", section:"Middle — Norval to Glen Williams",
    region:"Lake Ontario tributary", zone:"FMZ 16", water:"Mid-size tributary with deeper runs",
    species:["BNT","RBT","STL"], lat:43.65, lon:-79.92,
    h:{hold:76,struct:78,spawn:72,cold:62,ox:78,gw:58}, history:80, report:70, reportAge:2, conf:80,
    note:"A deeper middle stretch that holds resident browns year-round and stages migratory fish spring and fall; good pool-and-run water between the lower and upper reaches." },
  { id:"humber-lower", river:"Humber River", section:"Lower — Old Mill to the mouth (Toronto)",
    region:"Lake Ontario tributary", zone:"FMZ 16", water:"Large urban tributary",
    species:["STL","CHN","ATS"], lat:43.650, lon:-79.494,
    h:{hold:74,struct:70,spawn:74,cold:46,ox:74,gw:44}, history:82, report:78, reportAge:2, conf:80,
    note:"Toronto's own salmon-and-steelhead river — a strong fall chinook run and spring/fall steelhead, plus a small stocked Atlantic-salmon component. Warms in summer; a cold-season fishery in the lower reaches." },
  { id:"conestogo-tw", river:"Conestogo River", section:"Tailwater — below Conestogo Dam",
    region:"Grand / inland tailwater", zone:"FMZ 16", water:"Bottom-draw tailwater",
    species:["BNT","RBT"], lat:43.66, lon:-80.66,
    h:{hold:82,struct:76,spawn:66,cold:92,ox:84,gw:58}, history:80, report:58, reportAge:3, conf:82,
    note:"Cold bottom-draw release below Conestogo Dam, stocked heavily with brown trout — a Grand-system sister to the Belwood tailwater that stays trout-cold roughly 15 km downstream through summer." },
  { id:"bighead", river:"Bighead River", section:"Lower — Meaford to Georgian Bay",
    region:"Georgian Bay tributary", zone:"FMZ 16", water:"Clear limestone tributary",
    species:["STL","CHN"], lat:44.605, lon:-80.593,
    h:{hold:78,struct:74,spawn:80,cold:56,ox:80,gw:55}, history:84, report:70, reportAge:3, conf:80,
    note:"Clear limestone Georgian Bay steelhead river at Meaford with naturalized, self-sustaining runs — spring and fall lake-run rainbows plus a fall chinook push. No stocking; wild fish." },
  { id:"sydenham-os", river:"Sydenham River", section:"Lower — Owen Sound below the dam",
    region:"Georgian Bay tributary", zone:"FMZ 16", water:"Tributary with a dam/year-round reach",
    species:["STL","CHN"], lat:44.567, lon:-80.943,
    h:{hold:76,struct:72,spawn:74,cold:52,ox:78,gw:50}, history:80, report:66, reportAge:3, conf:78,
    note:"Georgian Bay river through Owen Sound with a year-round section below the dam — spring and fall steelhead and a fall chinook run, plus resident smallmouth." },
  { id:"rouge-lower", river:"Rouge River", section:"Lower — Twyn Rivers to the mouth (Toronto)",
    region:"Lake Ontario tributary", zone:"FMZ 16", water:"Mid-size urban tributary",
    species:["STL","CHN","BNTr"], lat:43.803, lon:-79.140,
    h:{hold:72,struct:70,spawn:74,cold:46,ox:74,gw:44}, history:78, report:74, reportAge:2, conf:78,
    note:"East-GTA Lake Ontario tributary with spring and fall steelhead, a strong fall chinook run, and lake-run browns. Fishes best a day or two after rain; warms and thins in high summer." },
  { id:"bowmanville", river:"Bowmanville Creek", section:"Lower — Bowmanville to the lake",
    region:"Lake Ontario tributary", zone:"FMZ 17", water:"Small-mid tributary",
    species:["STL","CHN"], lat:43.905, lon:-78.688,
    h:{hold:74,struct:72,spawn:78,cold:54,ox:78,gw:52}, history:80, report:70, reportAge:3, conf:78,
    note:"Accessible east-Durham steelhead-and-salmon creek — strong spring steelhead and a fall chinook run. Low summer flows; a cold-season fishery." },
  { id:"sauble", river:"Sauble River", section:"Sauble Falls to the mouth",
    region:"Lake Huron tributary", zone:"FMZ 16", water:"Tributary with a falls barrier",
    species:["STL","CHN"], lat:44.660, lon:-81.253,
    h:{hold:76,struct:74,spawn:80,cold:54,ox:78,gw:50}, history:82, report:72, reportAge:3, conf:80,
    note:"Lake Huron steelhead river centred on Sauble Falls — strong spring and fall lake-run rainbows and a smaller fall chinook run, with pike and bass through summer." },
];

const W = { habitat:0.25, seasonal:0.20, current:0.20, history:0.15, report:0.10, water:0.10 };

/* ============================ ENGINE (pure) ================================ */
function seasonOf(m){ if(m<=1||m===11) return "Winter"; if(m<=4) return "Spring"; if(m<=7) return "Summer"; return "Fall"; }
function habitatComposite(h){ return Math.round(0.26*h.cold+0.22*h.hold+0.16*h.struct+0.14*h.ox+0.12*h.spawn+0.10*h.gw); }
function bestSpecies(sec,m){ let best=null,val=-1; sec.species.forEach(k=>{const v=SPECIES[k].a[m]; if(v>val){val=v;best=k;}}); return {key:best,activity:val}; }
function seasonalComponent(sec,m){ return Math.round(100*bestSpecies(sec,m).activity); }

/* water-temperature model: live multi-day air mean, damped toward a
   groundwater base by the reach's cold-water retention */
function modelStreamTemp(sec, airMean){
  const cold = sec.h.cold;
  const gwBase = 8 + (1 - cold/100)*4.5;     // 8.0 (very cold) .. 12.5 (warm)
  const track  = 0.34 + 0.56*(1 - cold/100); // 0.37 .. 0.79
  const t = gwBase + track*(airMean - gwBase);
  return Math.max(2, Math.min(27, t));
}
function thermalFactor(t){
  if(t<=15) return 1.0;
  if(t<=18) return 1 - (t-15)*0.10;
  if(t<=21) return 0.70 - (t-18)*0.16;
  return Math.max(0.08, 0.22 - (t-21)*0.05);
}
function flowFit(flow,mode){
  const tb={ "Low / clear":{resident:0.85,run:0.55}, "Normal":{resident:1.00,run:0.85},
    "High / stained":{resident:0.70,run:1.00}, "Blown out":{resident:0.25,run:0.30} };
  return tb[flow][mode];
}
function freshnessFactor(days,mode){ if(mode!=="run") return 1; if(days<=1) return 0.7; if(days<=4) return 1.0; if(days<=8) return 0.8; return 0.55; }
function waterComponent(flow){ return ({ "Low / clear":68,"Normal":90,"High / stained":80,"Blown out":24 })[flow]; }
function reportComponent(sec){ return Math.round(sec.report*Math.max(0.35,1-sec.reportAge/24)); }
function confidence(sec,live){ const recency=Math.max(0.6,1-sec.reportAge/30); return Math.round(sec.conf*recency*(live?1:0.9)); }
function overallRiverScore(sec){ const hab=habitatComposite(sec.h); let peak=0; for(let m=0;m<12;m++) peak=Math.max(peak,seasonalComponent(sec,m)); return Math.round(0.60*hab+0.25*sec.history+0.15*peak); }

const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const clamp100=v=>clamp(v,0,100);

function windFactor(w,g){ if(w==null) return 1; let f= w<12?1.0 : w<25?0.92 : w<40?0.70 : 0.45; if(g!=null&&g>45) f*=0.85; return clamp(f,0.4,1.0); }
function pressureFactor(p,tr){ if(tr==null) return 1; const a=Math.abs(tr); if(a<1.5) return 1.0; if(tr<0) return tr>-4?1.08:0.95; return tr<4?0.90:0.80; }
function cloudFactor(c,flow){ if(c==null) return 1; if(c>70) return 1.08; if(c<30) return flow==="Low / clear"?0.85:0.95; return 1.0; }
function feedingWindow(now,sr,ss,season){
  if(!sr||!ss){ const h=now.getHours(); if((h>=5&&h<8)||(h>=19&&h<22)) return 1.10; if(season==="Summer"&&h>=11&&h<16) return 0.80; return 0.95; }
  const t=now.getTime(), R=new Date(sr).getTime(), S=new Date(ss).getTime(), W=75*60000;
  if(Math.abs(t-R)<=W || Math.abs(t-S)<=W) return 1.12;          // dawn / dusk feeding window
  if(t<R-W || t>S+W) return 0.55;                                 // night
  const noon=(R+S)/2; if(Math.abs(t-noon)<=2*3600000) return 0.80;// midday lull
  return 0.92;
}
function confidence2(sec,cond){
  let c=confidence(sec,cond.live);
  if(cond.live && cond.wind!=null && cond.pressure!=null && cond.sunrise) c=Math.min(98,c+5);
  return c;
}

function evaluate(sec,m,cond,now){
  const habitat=habitatComposite(sec.h);
  const seasonal=seasonalComponent(sec,m);
  const bs=bestSpecies(sec,m), key=bs.key, mode=SPECIES[key].mode;
  const thermal=thermalFactor(cond.temp);
  const flow=flowFit(cond.flow,mode);
  const fresh=freshnessFactor(cond.days,mode);
  const wind=windFactor(cond.wind,cond.gust);
  const press=pressureFactor(cond.pressure,cond.pressureTrend);
  const sky=cloudFactor(cond.cloud,cond.flow);
  const feed=feedingWindow(now,cond.sunrise,cond.sunset,seasonOf(m));
  const water=clamp100(100*thermal*flow*fresh);
  const weather=clamp100(100*wind*press*sky);
  const time=clamp100(100*feed);
  const report=reportComponent(sec);
  let opp = 0.20*habitat + 0.20*seasonal + 0.22*water + 0.18*weather + 0.08*time + 0.07*sec.history + 0.05*report;
  const warmStress = cond.temp>=20;
  if(warmStress) opp*=0.5;
  opp=Math.round(clamp100(opp));
  const detail={thermal,flow,fresh,wind,press,sky,feed,mode};
  const parts={weather:Math.round(weather),water:Math.round(water),seasonal,time:Math.round(time),habitat};
  return {
    sec, cond, target:key, targetActivity:SPECIES[key].a[m],
    opportunity:opp, overall:overallRiverScore(sec), confidence:confidence2(sec,cond),
    warmStress, parts, detail,
  };
}

// One-word read of today's opportunity, shown as "Condition" in the conditions box.
function conditionLabel(opp){ return opp>=80?"Excellent":opp>=65?"Good":opp>=50?"Fair":opp>=35?"Tough":"Poor"; }

/* ============================== LIVE LAYER ================================= */
function buildWeatherURL(){
  const lats=RIVERS.map(r=>r.lat).join(",");
  const lons=RIVERS.map(r=>r.lon).join(",");
  return `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}`
    +`&current=temperature_2m,precipitation,weather_code,wind_speed_10m,wind_gusts_10m,wind_direction_10m,pressure_msl,cloud_cover`
    +`&hourly=pressure_msl`
    +`&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,sunrise,sunset`
    +`&past_days=5&forecast_days=3&timezone=America%2FToronto`;
}
function deriveFlow(p48,days){ if(p48>=35) return "Blown out"; if(p48>=12) return "High / stained"; if(days>=6) return "Low / clear"; return "Normal"; }
function parseStation(st){
  const d=st.daily; if(!d||!d.time) return null;
  const cur=st.current||{};
  const times=d.time, todayStr=(cur.time||"").slice(0,10);
  let ti=times.indexOf(todayStr); if(ti<0) ti=Math.min(5,times.length-1);
  const mid=i=>((d.temperature_2m_max[i]+d.temperature_2m_min[i])/2);
  let sum=0,n=0; for(let i=Math.max(0,ti-2);i<=ti;i++){ if(d.temperature_2m_max[i]!=null){sum+=mid(i);n++;} }
  const airMean = n? sum/n : (cur.temperature_2m!=null? cur.temperature_2m : 15);
  let days=null; for(let i=ti;i>=0;i--){ if((d.precipitation_sum[i]||0)>2){ days=ti-i; break; } }
  if(days==null) days=ti+2;
  const p48=(d.precipitation_sum[ti]||0)+(ti-1>=0?(d.precipitation_sum[ti-1]||0):0);
  // pressure trend: now vs ~6h ago from hourly series
  let pressureTrend=null;
  const h=st.hourly;
  if(h&&h.time&&h.pressure_msl){
    const hk=(cur.time||"").slice(0,13);
    let hi=h.time.findIndex(x=>x.slice(0,13)===hk);
    if(hi<0) hi=h.time.length-1;
    if(hi-6>=0 && h.pressure_msl[hi]!=null && h.pressure_msl[hi-6]!=null) pressureTrend=+(h.pressure_msl[hi]-h.pressure_msl[hi-6]).toFixed(1);
  }
  const forecast=[]; for(let i=ti+1;i<=ti+2 && i<times.length;i++) forecast.push({date:times[i],max:d.temperature_2m_max[i],precip:d.precipitation_sum[i]});
  return {
    airNow: cur.temperature_2m!=null?cur.temperature_2m:airMean, code: cur.weather_code!=null?cur.weather_code:0,
    airMean, days, flow:deriveFlow(p48,days), p48, forecast,
    wind: cur.wind_speed_10m!=null?cur.wind_speed_10m:null,
    gust: cur.wind_gusts_10m!=null?cur.wind_gusts_10m:null,
    windDir: cur.wind_direction_10m!=null?cur.wind_direction_10m:null,
    pressure: cur.pressure_msl!=null?cur.pressure_msl:null, pressureTrend,
    cloud: cur.cloud_cover!=null?cur.cloud_cover:null,
    sunrise: d.sunrise?d.sunrise[ti]:null, sunset: d.sunset?d.sunset[ti]:null,
  };
}
const WX_CODE = c => c==null?"" : c===0?"Clear" : c<=3?"Cloud" : c<=48?"Fog" : c<=67?"Rain" : c<=77?"Snow" : c<=82?"Showers" : c<=99?"Storm":"";

/* ---- parking (Overpass / OpenStreetMap) + routing (OSRM), client-side ---- */
function distM(a,b,c,d){ const R=6371000,toR=x=>x*Math.PI/180; const dLa=toR(c-a),dLo=toR(d-b);
  const s=Math.sin(dLa/2)**2+Math.cos(toR(a))*Math.cos(toR(c))*Math.sin(dLo/2)**2; return R*2*Math.atan2(Math.sqrt(s),Math.sqrt(1-s)); }
function walkEst(a){ const min=Math.max(1,Math.round(a/83.3)); return {m:Math.round(a), km:+(a/1000).toFixed(2), min}; } // ~5 km/h

async function fetchParking(lat,lon){
  const key=`parking:${lat.toFixed(3)},${lon.toFixed(3)}`;
  try{ const c=await dbGet(key); if(c&&Date.now()-c.ts<7*864e5) return c.list; }catch(e){}
  const q=`[out:json][timeout:20];(node["amenity"="parking"](around:1500,${lat},${lon});way["amenity"="parking"](around:1500,${lat},${lon});node["leisure"="slipway"](around:1500,${lat},${lon}););out center 25;`;
  // Query Overpass straight from the browser. The user's IP isn't rate-limited the
  // way Render's shared server IP is (which 502s), so this is the reliable path;
  // try a couple of mirrors with a timeout.
  const directParking=async()=>{
    for(const h of ["https://overpass-api.de/api/interpreter","https://overpass.kumi.systems/api/interpreter"]){
      try{ const ctrl=new AbortController(); const t=setTimeout(()=>ctrl.abort(),15000);
        const r=await fetch(h,{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:"data="+encodeURIComponent(q),signal:ctrl.signal});
        clearTimeout(t); if(r.ok) return r.json();
      }catch(e){}
    }
    throw new Error("overpass unavailable");
  };
  try{
    let d;
    // Browser-direct first; fall back to the backend proxy only if that fails.
    try{ d = await directParking(); }
    catch(e){ if(!API_BASE) throw e; d = await proxyJSON(`/api/parking?lat=${lat}&lon=${lon}`); }
    const list=(d.elements||[]).map(e=>{
      const la=e.lat!=null?e.lat:(e.center&&e.center.lat), lo=e.lon!=null?e.lon:(e.center&&e.center.lon);
      if(la==null) return null; const tg=e.tags||{};
      const type = tg.leisure==="slipway"?"Boat launch":(tg.parking?tg.parking.replace(/_/g," "):"parking");
      return {id:""+e.type+e.id, lat:la, lon:lo, name:tg.name||null, type, fee:tg.fee||null, access:tg.access||null};
    }).filter(Boolean);
    try{ await dbSet(key,{ts:Date.now(),list}); }catch(e){}
    return list;
  }catch(e){ return null; }
}
async function osrmRoute(profile,from,to,decimals){
  const directOSRM=async()=>{ const u=`https://router.project-osrm.org/route/v1/${profile}/${from.lon},${from.lat};${to.lon},${to.lat}?overview=full&geometries=geojson`; const r=await fetch(u); if(!r.ok) throw 0; return r.json(); };
  let d;
  try{ d = API_BASE ? await proxyJSON(`/api/route?profile=${profile}&from=${from.lon},${from.lat}&to=${to.lon},${to.lat}`) : await directOSRM(); }
  catch(e){ try{ d=await directOSRM(); }catch(e2){ return null; } }
  const rt=d.routes&&d.routes[0]; if(!rt) return null;
  return { coords: rt.geometry.coordinates.map(c=>[c[1],c[0]]), distKm:+(rt.distance/1000).toFixed(decimals), durMin:Math.round(rt.duration/60) };
}
async function fetchDriveRoute(from,to){ return osrmRoute("driving",from,to,1); }
async function fetchFootRoute(from,to){ return osrmRoute("foot",from,to,2); }

/* --------- dynamic spot discovery: OSM water -> curated-shaped secs -------- */
const OVERPASS_HOSTS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];
function sectionLabel(s){
  const base=s.kind==="access"?"Fishing access":s.isTailwater?"Tailwater reach":s.waterType==="stream"?"Creek reach":"River reach";
  return s.near?`${base} near ${s.near}`:base; }
function waterLabel(s){ return s.waterType==="lake"?"Lake / launch":s.waterType==="stream"?"Named stream":"Named river"; }
function discoveredNote(s, t){ return `Auto-discovered from OpenStreetMap${t.isTailwater?" below a dam (likely cold tailwater)":""}. Habitat and species are estimated from terrain — confirm access, regulations and seasons before fishing.`; }

// Ontario's stream records for scouted spots: the thermal class and the trout
// and salmon its surveys found, which join the species we inferred. Runs after
// the spots are on screen, and only for spots that don't have it yet.
async function enrichStream(list){
  const need=list.filter(s=>s.thermal===undefined);
  if(!API_BASE||!need.length) return null;
  try{ const d=await proxyJSON("/api/stream-info",{method:"POST",body:{points:need.map(s=>({lat:s.lat,lon:s.lon,name:s.river}))}});
    const by={};
    (d.points||[]).forEach((p,i)=>{ if(!p) return; const sec=need[i];
      const surveyed=surveyedTroutSalmon(p.species,{nearGreatLakeKm:nearGreatLakeKm(sec.lat,sec.lon)});
      by[sec.id]={thermal:p.thermal||null,surveyed}; });
    return by;
  }catch(e){ return null; }
}
// A scouted or searched spot, shaped like a curated stretch.
function spotToSec(s, elevationM){
  const traits={waterType:s.waterType, elevationM, nearGreatLakeKm:nearGreatLakeKm(s.lat,s.lon), isTailwater:s.isTailwater};
  return { id:"auto-"+s.id, river:s.river||s.name, section:sectionLabel(s), region:"Discovered",
    zone:"Check regs", water:waterLabel(s), species:inferSpecies(traits), lat:s.lat, lon:s.lon, h:deriveHabitat(traits),
    history:55, report:0, reportAge:24, conf:60, note:discoveredNote(s,traits), source:"auto" };
}
// A search result tapped: elevation (for species and habitat) and its
// fisheries zone (for the season tag), the same as a scout gets.
async function searchedSec(s){
  let elev=[null]; try{ elev=await elevations([{lat:s.lat,lon:s.lon}]); }catch(e){}
  const sec=spotToSec(s,elev[0]);
  if(API_BASE){ try{ const z=await proxyJSON("/api/regs/zones-at",{method:"POST",body:{points:[{lat:sec.lat,lon:sec.lon,name:sec.river}]}});
    const pt=z.points&&z.points[0]; if(pt&&pt.zone!=null){ sec.fmz=pt.zone; sec.zone=`FMZ ${pt.zone}`; sec.regNamed=pt.named||0; } }catch(e){} }
  return sec;
}
async function discoverSecs(loc, radiusM){
  const key=`disco4:${loc.lat.toFixed(2)},${loc.lon.toFixed(2)}:${radiusM}`; // v4: + official thermal class and survey species
  try{ const c=await dbGet(key); if(c&&Date.now()-c.ts<(c.partial?3600e3:7*864e5)) return {list:c.list,zoneB:c.zoneB||{}}; }catch(e){}
  const body="data="+encodeURIComponent(buildOverpassQuery(loc.lat,loc.lon,radiusM));
  const directOverpass=async()=>{ const res=await fetchWithFallback(OVERPASS_HOSTS,
      {method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body},{retries:1}); return res.json(); };
  // Normally the backend answers from shared, pre-scouted tiles (fast, and the
  // same spots for everyone nearby). Straight to Overpass only as a fallback.
  let spots=null, partial=false;
  if(API_BASE){
    try{ const d=await proxyJSON(`/api/discover-spots?lat=${loc.lat}&lon=${loc.lon}&radiusM=${radiusM}`);
      if(d&&Array.isArray(d.spots)){ spots=d.spots; partial=!!d.partial; } }catch(e){}
  }
  if(!spots){
    try{ spots=parseOverpassSpots(await directOverpass(),loc,radiusM); }catch(e){ return null; }
  }
  const elev=await elevations(spots.map(s=>({lat:s.lat,lon:s.lon})));
  const list=spots.map((s,i)=>spotToSec(s,elev[i]));
  // Which fisheries management zone each spot is in (official boundaries), and
  // whether any rule names the water. One request for the whole scout.
  let zoneB={};
  if(API_BASE && list.length){
    try{ const z=await proxyJSON("/api/regs/zones-at",{method:"POST",body:{points:list.map(s=>({lat:s.lat,lon:s.lon,name:s.river}))}});
      (z.points||[]).forEach((p,i)=>{ if(p&&p.zone!=null&&list[i]){ list[i].fmz=p.zone; list[i].zone=`FMZ ${p.zone}`; list[i].regNamed=p.named||0; } });
      for(const [zn,info] of Object.entries(z.zones||{})) if(info&&info.bundle) zoneB[zn]={...info.bundle,page:info.page};
    }catch(e){}
  }
  try{ await dbSet(key,{ts:Date.now(),list,zoneB,partial}); }catch(e){}
  return { list, zoneB };
}
// Live weather for any set of spots, in batches so a big scout never builds an
// over-long URL. Returns {id: parsedStation}.
function wxUrlFor(list){
  return "https://api.open-meteo.com/v1/forecast?latitude="+
    list.map(s=>s.lat).join(",")+"&longitude="+list.map(s=>s.lon).join(",")+
    "&current=temperature_2m,precipitation,weather_code,wind_speed_10m,wind_gusts_10m,wind_direction_10m,pressure_msl,cloud_cover"+
    "&hourly=pressure_msl&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,sunrise,sunset&past_days=5&forecast_days=3&timezone=America%2FToronto";
}
async function fetchWxFor(list){
  const add={};
  for(let i=0;i<list.length;i+=50){
    const chunk=list.slice(i,i+50);
    try{ const res=await fetch(wxUrlFor(chunk)); if(!res.ok) continue;
      const data=await res.json(); const arr=Array.isArray(data)?data:[data];
      chunk.forEach((s,j)=>{ const p=arr[j]?parseStation(arr[j]):null; if(p) add[s.id]=p; });
    }catch(e){}
  }
  return add;
}

/* ============================== UI HELPERS ================================= */
/* ===================== FLY & SPECIES STRATEGY ADVISOR =====================
   Pure rules engine: turns the live read (water temp, flow/clarity, season,
   target species) into techniques, a recommended fly box, and species tactics. */
function clarityOf(flow){ return ({"Blown out":"very murky","High / stained":"stained","Normal":"moderate clarity","Low / clear":"clear, low water"})[flow]||"moderate clarity"; }
// Pick ONE technique for the conditions, then a matched fly box and how-to.
function advise(ev,m){
  const t=ev.cond.temp, flow=ev.cond.flow, key=ev.target, sp=SPECIES[key];
  const run=sp.mode==="run", season=seasonOf(m), clarity=clarityOf(flow);
  const cold=t<8, cool=t>=8&&t<14, prime=t>=14&&t<=18, warm=t>18;
  const lowClear=flow==="Low / clear", highStained=flow==="High / stained", blown=flow==="Blown out";
  const runFish = run && season!=="Summer";

  // --- score every technique against the live read, best one wins ---
  const c=ev.cond||{};
  const ranked=rankTechniques({temp:t,flow,cloud:c.cloud,wind:c.wind,pressureTrend:c.pressureTrend,sunrise:c.sunrise,sunset:c.sunset,
    now:new Date(),species:key,run:runFish,season,water:ev.sec&&ev.sec.water});
  const tech=ranked[0].tech, alt=ranked[1];
  const why=reasonText(ranked[0])||`${TECHNIQUES[tech]} suits today's read on this water.`;
  const flies=[]; const add=(name,size,color,role,reason)=>flies.push({name,size,color,role,reason});
  const strat=[]; const row=(label,text)=>strat.push({label,text});
  const eggColor = lowClear ? "pale / natural" : "chartreuse / orange";

  if(tech==="streamer"||tech==="swing"){
    const swing=tech==="swing";
    add(highStained||blown?"Woolly Bugger":"Sculpin / Muddler", highStained?"#2–6":"#4–8", highStained||blown?"black / white":"olive / brown","streamer","Big, findable profile that pushes water.");
    add(swing?"Intruder / Sparkle Leech":"Zonker / Baitfish","#4–8", lowClear?"natural / olive":"black / blue","streamer",swing?"Classic swing pattern with lots of movement.":"Baitfish profile to strip and jerk.");
    add(lowClear?"Clouser / Slim Minnow":"Complex Twist Bugger","#6–10", lowClear?"white / grey":"black / red","streamer","Change-up when fish follow but won't commit.");
    row("Rig / leader", swing?"Floating line with a sink-tip in cold or high water; a short, stout 4–6 ft leader of 0X–2X (8–12 lb) to turn the fly over.":"Short 6–7½ ft leader of 0X–2X (8–12 lb). Add a sink-tip or a weighted fly to get down in fast or cold water.");
    row(swing?"The swing":"The retrieve", swing?"Cast across and slightly downstream, mend to control the speed, and let the fly swing through the lie on a tight line. Most takes come at the hang-down — let it sit before recasting.":"Cast across/down and strip in short 6–12″ pulls with pauses. Slow and jerky when it's cold; faster and steadier as the water warms. Expect the eat on the pause or the drop.");
    row("Where & when","Work current seams, drop-offs, undercut banks, log-jams and pool tails. Streamers shine at first/last light, under cloud, and right after rain colours the water.");
  }
  else if(tech==="dry-dropper"){
    add(season==="Summer"?"Elk Hair Caddis":"Parachute Adams","#12–16","tan / grey","dry","Buoyant dry that doubles as your strike indicator.");
    add("Foam Hopper / Chubby","#8–12","tan / gold","dry","In summer a hopper draws big eats and floats a heavy dropper.");
    add(lowClear?"Zebra Midge":"Pheasant Tail","#16–18", lowClear?"black / silver":"natural","nymph","Anchor nymph hung below the dry.");
    add(lowClear?"Frenchie":"Hare's Ear","#14–16", lowClear?"pink / natural":"natural / olive","nymph","Second dropper or a change-up if the first goes untouched.");
    row("Rig / leader","9 ft leader to 4–5X for the dry; tie 18–30″ of 5–6X off the dry's hook bend down to the top nymph (add a second nymph 10–12″ below where legal). Only pinch on a tiny shot if you're not ticking bottom.");
    row("The drift","Cast up and across, land the dry softly, and mend to get a drag-free dead-drift. Set on any pause, twitch or sink of the dry — that's a fish on the dropper.");
    row("Where & when","Riffles, seams, pockets and any working fish. Best mid-day in cool water and only early/late in the heat.");
  }
  else if(tech==="dry"){
    add(season==="Summer"?"Elk Hair Caddis":"Parachute Adams","#14–18","tan / grey","dry","Searching dry for surface-active fish.");
    add("Blue-Winged Olive","#16–20","olive / dun","dry","Overcast, cool spells bring BWOs up — match them.");
    add("Terrestrial — ant / beetle / hopper","#12–18","black / tan","dry","When nothing's hatching, a terrestrial near the bank searches well.");
    row("Rig / leader","9–12 ft leader tapered to 5–6X (6–7X on flat, clear water) so the fly lands soft and drifts drag-free.");
    row("Presentation","Cast upstream or up-and-across to a specific riser, landing the fly a couple of feet above it. Mend for a drag-free drift and set gently. Match the size and silhouette of what's hatching before you fuss over the exact pattern.");
    row("Where & when","Target the rise. Best from late morning through evening in prime temps — the evening rise is often the day's best window.");
  }
  else { // nymphing or drifting eggs
    if(tech==="eggs"){
      add("Egg / Sucker Spawn","#8–14",eggColor,"nymph","Migratory fish key on eggs through the run.");
      add(highStained?"Pat's Rubber Legs / Stonefly":"Hare's Ear",highStained?"#6–10":"#12–16",highStained?"black / coffee":"natural","nymph","A bug to trail behind the egg.");
      add(lowClear?"Zebra Midge":"Prince / Copper John","#14–18", lowClear?"black / red":"natural / copper","nymph","Small trailer for clear water or picky fish.");
    } else {
      add("Pheasant Tail","#14–18","natural","nymph","Everyday mayfly nymph that works in "+clarity+".");
      add(lowClear?"Zebra Midge":"Hare's Ear",lowClear?"#16–20":"#12–16",lowClear?"black / silver":"natural / olive","nymph","Anchor nymph sized to the water.");
      add(lowClear?"Perdigon":"Frenchie","#14–16", lowClear?"natural":"pink hot-spot","nymph","Heavier bead to get down fast in the seams.");
    }
    row("Rig / leader","Tight-line/euro: ~10 ft leader, 2–3 ft of 4–6X to a heavy point fly with a lighter dropper 16–20″ up. Indicator: set it ~1.5–2× the water's depth above the flies and add shot until you tick bottom.");
    row("Depth & drift","The flies must be dead-on-the-bottom, drifting at the current's pace — add weight until you occasionally tick gravel (most anglers fish too shallow). Lead the flies through the seam drag-free and set on any hesitation.");
    row("Where & when","Cover seams, riffle tails and the slots beside faster water where fish hold. Fishes all day; prime in cool and cold water.");
  }

  if(runFish && key==="STL" && season==="Spring") row("Ethics","Spawn-run steelhead hold below the redds — fish the tailouts and slots, never the redds themselves.");
  if(key==="ATS") row("Ethics","Atlantic salmon are a restoration fishery — strictly catch-and-release, barbless, and handle them minimally.");

  let note=null;
  if(warm) note="Water's warm — if you do fish, keep them wet, land them fast and release quickly. Often the right call is to rest the trout.";
  else if(blown) note="Most water is unfishable until it drops — give it a day, then fish the drop.";

  const altWhy=alt&&alt.score>=ranked[0].score-15?reasonText(alt,1):null;
  return {clarity, technique:{name:TECHNIQUES[tech], why}, alt:altWhy?{name:TECHNIQUES[alt.tech],why:altWhy}:null, flies:flies.slice(0,4), strategy:strat, note};
}

/* ===================== HYPERLOCAL FEED (client-side) =====================
   Generates a ranked, personalized feed from live conditions + forecasts +
   scoring + the angler's saved water and location. No backend needed. */
// Turn river names into one readable phrase: single → "Credit River",
// multiple → "Credit, Nottawasaga & Grand rivers".
function joinRivers(rivers){
  if(rivers.length===1) return rivers[0];
  // Only collapse to "… rivers" when every name is a "… River"; otherwise (Creek,
  // tributaries, mixed) keep the full names to avoid "… Creek rivers".
  const allRiver=rivers.every(r=>/\bRiver$/i.test(r));
  const names=allRiver?rivers.map(r=>r.replace(/\s+River$/i,"")):rivers.slice();
  const last=names.pop();
  const joined=`${names.join(", ")} & ${last}`;
  return allRiver?`${joined} rivers`:joined;
}
function buildFeed(ranked, userLoc, savedIds, now){
  const todayStr=now.toISOString().slice(0,10);
  // 1) Collect per-reach candidates, each tagged with a grouping `kind`.
  const cands=[];
  ranked.forEach(ev=>{
    const sec=ev.sec, c=ev.cond;
    const isSaved=savedIds.includes(sec.id);
    const dist=userLoc?haversineKm(userLoc.lat,userLoc.lon,sec.lat,sec.lon):null;
    const rel = ev.opportunity/6 + (isSaved?40:0) + (dist!=null?Math.max(0,22-dist/6):0);
    const add=(kind,cat,u,extra={})=>cands.push({kind,cat,u,river:sec.river,secId:sec.id,isSaved,rel,...extra});
    if(Array.isArray(c.forecast)){
      const wet=c.forecast.find(f=>f&&f.precip>=5);
      if(wet){ const dd=(new Date(wet.date)-new Date(todayStr))/864e5;
        const when = wet.date===todayStr?"today": dd<=1.5?"tomorrow":"in a couple of days";
        add("rain-"+when,"Weather",15,{when,precip:Math.round(wet.precip)}); }
    }
    if(c.flow==="Blown out") add("blown","Water",11);
    else if(c.flow==="High / stained") add("stained","Water",8);
    else if(c.flow==="Low / clear"&&c.days>=6) add("low","Water",5,{days:c.days});
    if(ev.warmStress) add("warm","Water",13,{temp:c.temp});
    if(ev.opportunity>=78) add("prime","Window",10,{opp:ev.opportunity});
  });
  // 2) Group same-kind candidates across rivers into a single combined post.
  const groups={};
  cands.forEach(x=>{ (groups[x.kind]=groups[x.kind]||[]).push(x); });
  const items=[];
  Object.keys(groups).forEach(kind=>{
    const g=groups[kind].sort((a,b)=>b.rel-a.rel);
    const rivers=[...new Set(g.map(x=>x.river))].slice(0,4);
    const phrase=joinRivers(rivers);
    const anySaved=g.some(x=>x.isSaved);
    const top=g[0];
    const relevance=Math.max(...g.map(x=>x.rel))+top.u+(rivers.length>1?5:0);
    let cat=top.cat,title="",body="";
    if(kind.startsWith("rain-")){ const mm=Math.max(...g.map(x=>x.precip||0));
      title=`Rain ${top.when} on the ${phrase}`;
      body=`Up to ${mm} mm forecast${anySaved?", including your saved water":""} — flows will bump and colour up. Time a trip to the back of the rise.`; }
    else if(kind==="prime"){ const mo=Math.max(...g.map(x=>x.opp||0));
      title=`Prime window on the ${phrase}`;
      body=`Conditions are lining up${rivers.length>1?` across ${rivers.length} rivers`:""} — up to ${mo}/100. Fish are active; time your session to the best light.`; }
    else if(kind==="warm"){ const t=Math.max(...g.map(x=>x.temp||0));
      title=`Warm water on the ${phrase}`;
      body=`Water is pushing ${t.toFixed(0)}°C on these reaches — trout are heat-stressed. Rest them, or fish the coldest water at first light and release fast.`; }
    else if(kind==="blown"){ title=`Blown out: the ${phrase}`; body=`High, dirty water — likely unfishable until it drops and clears.`; }
    else if(kind==="stained"){ title=`High, stained flows on the ${phrase}`; body=`Good streamer and run water right now — work the soft edges and seams.`; }
    else if(kind==="low"){ const d=Math.max(...g.map(x=>x.days||0));
      title=`Low, clear water on the ${phrase}`; body=`${d}+ days since meaningful rain — downsize, lengthen the leader, and fish first and last light.`; }
    items.push({ id:"grp-"+kind, category:cat, title, body, river:rivers.join(", "), secId:top.secId, ts:now.toISOString(), relevance, saved:anySaved });
  });

  // --- Region-level cards anglers care about (independent of any one reach) ---
  const m=now.getMonth(), ts=now.toISOString();
  const listPhrase=(a)=> a.length<=1 ? (a[0]||"") : `${a.slice(0,-1).join(", ")} & ${a[a.length-1]}`;
  // What's in season now: species at/near peak activity this month.
  const peaking=[...new Set(ranked.length
    ? Object.keys(SPECIES).filter(k=>SPECIES[k].a[m]>=0.8).map(k=>SPECIES[k].name.replace(/\s*\([^)]*\)\s*$/,""))
    : [])].slice(0,3);
  if(peaking.length) items.push({ id:"season-peak", category:"Window",
    title:`In season now: ${listPhrase(peaking)}`,
    body:`${listPhrase(peaking)} ${peaking.length>1?"are":"is"} at or near peak across Southern Ontario this month — target them while the window's open.`,
    ts, relevance:9, saved:false });
  // Seasonal tactical tip.
  const tip={Spring:["Spring tactics","Runoff is prime streamer and egg time — fish are aggressive as water warms into the 40s–50s°F. Swing soft edges and target the first slower water off the main push."],
    Summer:["Beat the heat","When water pushes past ~19°C, trout stress fast. Fish spring-fed and tailwater reaches at first and last light, keep fish wet, and release quickly."],
    Fall:["Fall run is on","Chinook and then steelhead stage in the tributaries. Watch for the first cool rains to pull fresh fish in, and drift the tailouts of holding pools."],
    Winter:["Winter steelhead","Slow, deep and low — dead-drift small nymphs and beads through the softest water. A few degrees of warming midday can turn fish on."]}[seasonOf(m)];
  if(tip) items.push({ id:"season-tip", category:"Water", title:tip[0], body:tip[1], ts, relevance:6, saved:false });
  // Regulations reminder — always worth surfacing; also populates the Regs filter.
  items.push({ id:"regs-reminder", category:"Regs",
    title:"Check the season before you go",
    body:"Open seasons, size and catch limits, and sanctuary closures vary by zone and by waterbody. Confirm the current Ontario fishing regulations for your zone before fishing.",
    ts, relevance:4, saved:false });

  items.sort((a,b)=>b.relevance-a.relevance);
  // Stagger the auto-items over the last ~8 hours (most relevant = most recent)
  // instead of all sharing "now" — so the feed reads like a natural timeline and
  // older items drift down and off rather than piling up together.
  const kept=items.slice(0,16);
  const nowMs=now.getTime();
  kept.forEach((it,i)=>{ it.ts=new Date(nowMs - i*31*60000).toISOString(); });
  return kept;
}

function scoreColor(v){ return v>=70?C.cyan:v>=45?C.amber:C.red; }
function confLabel(v){ return v>=80?"High":v>=62?"Moderate":"Building"; }
const serif='"Playfair Display",Besley,Georgia,"Times New Roman",serif';
const sans='"Public Sans","Trade Gothic","Helvetica Neue",Helvetica,Arial,system-ui,sans-serif';
const mono=sans; // heritage brand uses clean industrial-signage sans for labels, not monospace

function HeaderCrest({size=48}){
  return (<svg width={size} height={size} viewBox="0 0 200 200" style={{flexShrink:0}} aria-hidden="true">
    <circle cx="100" cy="100" r="95" fill="#1F3A2C" stroke="#D4AF37" strokeWidth="5"/>
    <circle cx="100" cy="100" r="80" fill="none" stroke="#D4AF37" strokeWidth="2"/>
    <g fill="#F4EFE6" stroke="#D4AF37" strokeWidth="2" strokeLinejoin="round">
      <path d="M64 116 Q116 78 162 88 Q112 126 64 116 Z"/>
      <path d="M64 116 L40 100 L52 116 L40 132 Z"/>
      <path d="M104 88 L116 74 L126 92 Z"/>
    </g>
    <circle cx="150" cy="98" r="3" fill="#1F3A2C"/>
  </svg>);
}
function Gauge({value,size=72,label,stroke=7}){
  const r=(size-stroke)/2, circ=2*Math.PI*r, col=scoreColor(value);
  return (<div style={{display:"inline-flex",flexDirection:"column",alignItems:"center",gap:4}}>
    <div style={{position:"relative",width:size,height:size}}>
      <svg width={size} height={size} style={{transform:"rotate(-90deg)"}}>
        <circle cx={size/2} cy={size/2} r={r} fill="none" stroke={C.line} strokeWidth={stroke}/>
        <circle cx={size/2} cy={size/2} r={r} fill="none" stroke={col} strokeWidth={stroke}
          strokeDasharray={circ} strokeDashoffset={circ*(1-value/100)} strokeLinecap="round"
          style={{transition:"stroke-dashoffset .5s ease, stroke .4s ease"}}/>
      </svg>
      <div style={{position:"absolute",inset:0,display:"flex",alignItems:"center",justifyContent:"center",
        fontFamily:serif,fontSize:size*0.32,fontWeight:700,color:col,fontVariantNumeric:"tabular-nums"}}>{value}</div>
    </div>
    {label&&<div style={{fontFamily:mono,fontSize:10,letterSpacing:1.2,textTransform:"uppercase",color:C.textDim}}>{label}</div>}
  </div>);
}
function Bar({label,value}){
  return (<div style={{width:"100%"}}>
    <div style={{display:"flex",justifyContent:"space-between",alignItems:"baseline",marginBottom:3}}>
      <span style={{fontFamily:mono,fontSize:9,letterSpacing:0.8,textTransform:"uppercase",color:C.textDim}}>{label}</span>
      <span style={{fontFamily:mono,fontSize:10,color:C.text,fontVariantNumeric:"tabular-nums"}}>{value}</span>
    </div>
    <div style={{width:"100%",height:6,background:C.line,borderRadius:3,overflow:"hidden"}}>
      <div style={{width:`${value}%`,height:"100%",background:scoreColor(value),borderRadius:3,transition:"width .5s ease"}}/>
    </div>
  </div>);
}
function Pill({k,dim}){
  const sp=SPECIES[k];
  return (<span style={{display:"inline-flex",alignItems:"center",gap:5,padding:"2px 8px",borderRadius:20,
    border:`1px solid ${sp.color}55`,background:`${sp.color}14`,fontFamily:mono,fontSize:11,letterSpacing:0.5,color:dim?C.textDim:sp.color}}>
    <span style={{width:5,height:5,borderRadius:5,background:sp.color}}/>{sp.short}</span>);
}
const REG_TONE={green:{bg:`${C.pine}14`,bd:C.pine,fg:C.pine,ic:"check"},
                red:{bg:`${C.brick}14`,bd:C.brick,fg:C.brick,ic:"lock"},
                amber:{bg:`${C.brass}26`,bd:C.brass,fg:C.brickDeep,ic:"alert"}};
const regColor=(tone)=> tone==="green"?C.pine : tone==="red"?C.brick : C.brass;
// Free Ontario open-season tag. Tapping opens the in-app detail sheet (no leaving
// the app); that sheet carries the official-regs link for authoritative confirmation.
function RegTag({reg,sec,size="sm"}){
  if(!reg) return null;
  const t=REG_TONE[reg.tone]||REG_TONE.amber;
  const pad=size==="lg"?"4px 10px":"3px 8px", fs=size==="lg"?12:11;
  const open=(e)=>{ e.preventDefault(); e.stopPropagation(); if(sec) window.dispatchEvent(new CustomEvent("mk-reg",{detail:{sec}})); };
  return (<button onClick={open} title={reg.detail}
    style={{display:"inline-flex",alignItems:"center",gap:4,cursor:"pointer",fontFamily:sans,fontSize:fs,fontWeight:700,letterSpacing:0.2,padding:pad,borderRadius:20,border:`1px solid ${t.bd}`,background:t.bg,color:t.fg,whiteSpace:"nowrap"}}>
    <Icon name={t.ic} size={size==="lg"?13:12}/>{reg.label}</button>);
}
// Season tag for a section: official status when we have the synced entries for
// it, otherwise "Check regs" (scouted spots, or before the first load).
function regStatus(sec,regs,now){
  const bundle=regs&&regs.reaches&&regs.reaches[sec.id];
  const s=bundle?statusFor(bundle,sec.species,now):null;
  if(s) return {...s,detail:s.stretches.map(st=>`${st.label}: ${st.stateLabel}`).join(" · ")};
  return {state:"check",label:"Check regs",tone:"amber",detail:"Confirm this water in the official Ontario regulations."};
}
function fmtChecked(iso){ const d=new Date(iso); return isNaN(d)?"":d.toLocaleString([], {month:"short",day:"numeric",hour:"numeric",minute:"2-digit"}); }
const RegPill=({tone,label,big})=>{ const t=REG_TONE[tone]||REG_TONE.amber;
  return (<span style={{display:"inline-flex",alignItems:"center",gap:5,padding:big?"6px 12px":"3px 9px",borderRadius:20,border:`1px solid ${t.bd}`,background:t.bg,color:t.fg,fontFamily:sans,fontSize:big?13.5:11.5,fontWeight:700,whiteSpace:"nowrap"}}><Icon name={t.ic} size={big?15:12}/>{label}</span>); };
const extLink={display:"inline-flex",alignItems:"center",gap:4,fontFamily:sans,fontSize:12,fontWeight:700,color:C.pine,textDecoration:"underline",textUnderlineOffset:2};
// Species whose rules read the same (state, season, closures, notes) share one card.
function groupSpecies(list){ const m=new Map();
  list.forEach(sp=>{ const k=[sp.state,sp.season,sp.closures.map(c=>c.text).join("|"),sp.notes.join("|"),sp.sources[0]&&sp.sources[0].link].join("~");
    if(!m.has(k)) m.set(k,[]); m.get(k).push(sp); });
  return [...m.values()]; }
const listNames=(n)=> n.length<2 ? (n[0]||"") : `${n.slice(0,-1).join(", ")} & ${n[n.length-1]}`;
const KIND_LABEL={spx:"Species exception",wb:"Waterbody exception",sanct:"Fish sanctuary"};
// One official entry, quoted verbatim with a link to its exact place on ontario.ca.
function OfficialEntry({e}){
  return (<div style={{padding:"9px 11px",background:"#fff",border:`1px solid ${C.line}`,borderRadius:8}}>
    <div style={{fontFamily:sans,fontSize:9.5,letterSpacing:0.8,textTransform:"uppercase",fontWeight:700,color:C.brass}}>{KIND_LABEL[e.kind]||"Official rule"}{e.zone?` · Zone ${e.zone}`:""}</div>
    <div style={{fontSize:12.5,color:C.text,lineHeight:1.5,marginTop:3}}>{e.text}</div>
    {e.season && <div style={{fontSize:12,color:C.text,marginTop:4}}><b>Season:</b> {e.season}{e.species?<span style={{color:C.textDim}}> ({e.species})</span>:null}</div>}
    {e.period && <div style={{fontSize:12,color:C.text,marginTop:4}}><b>{e.period}</b></div>}
    {Array.isArray(e.rules)&&e.rules.length>0 && <ul style={{margin:"5px 0 0",paddingLeft:18,fontSize:12,color:C.text,lineHeight:1.5}}>{e.rules.map((r,i)=><li key={i}>{r}</li>)}</ul>}
    <a href={e.link} target="_blank" rel="noopener noreferrer" style={{...extLink,marginTop:6}}>Open this rule on ontario.ca<Icon name="external" size={12}/></a>
  </div>);
}
// In-app regulation detail, built from the official Ontario summary: status per
// legal stretch and species, the verbatim official text, and deep links that
// open ontario.ca at the exact entry for this water.
function RegSheet({sec,regs,now,onClose}){
  useScrollLock();
  const bundle=regs&&regs.reaches&&regs.reaches[sec.id];
  const st=useMemo(()=>bundle?statusFor(bundle,sec.species,now):null,[bundle,sec,now]);
  const [lookup,setLookup]=useState(undefined); // scouted spots: official entries naming this water
  useEffect(()=>{ if(bundle||!API_BASE) return; let live=true;
    proxyJSON(`/api/regs/lookup?name=${encodeURIComponent(sec.river)}`).then(r=>{ if(live) setLookup(r.entries||[]); }).catch(()=>{ if(live) setLookup([]); });
    return ()=>{ live=false; }; },[bundle,sec.river]);
  const allEntries=st?st.stretches.flatMap(x=>x.entries):(lookup||[]);
  const firstSp=st&&st.stretches[0]&&st.stretches[0].species[0];
  const primary=allEntries[0]?allEntries[0].link
    : (firstSp&&firstSp.sources[0]?firstSp.sources[0].link : (st?st.url:(sec.fmz!=null?`${REGS_BASE}/fisheries-management-zone-${sec.fmz}`:REGS_BASE)));
  const head={fontFamily:sans,fontSize:10,letterSpacing:0.8,textTransform:"uppercase",fontWeight:700,color:C.brass};
  return (<div onClick={onClose} style={sheetOverlay}>
    <div onClick={e=>e.stopPropagation()} style={sheetPanel} role="dialog" aria-label={`${sec.river} fishing regulations`}>
      <div style={{width:38,height:4,borderRadius:4,background:"#D5CCB8",margin:"0 auto 14px"}}/>
      <div style={{fontFamily:serif,fontSize:18,fontWeight:700,color:C.pine}}>{sec.river}</div>
      <div style={{fontSize:12.5,color:C.textDim,marginBottom:12}}>{sec.section}{st?` · Fisheries Management Zone ${st.zone}`:sec.fmz!=null?` · Fisheries Management Zone ${sec.fmz}`:""}</div>
      {st ? <RegPill big tone={st.tone} label={st.label}/> : <RegPill big tone="amber" label="Check regs"/>}

      {st && st.stretches.map((x,i)=>(<div key={i} style={{marginTop:16}}>
        <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:10}}>
          <div style={{fontFamily:serif,fontSize:15,fontWeight:700,color:C.pine}}>{x.label}</div>
          <RegPill tone={x.tone} label={x.stateLabel}/>
        </div>
        {x.note && <div style={{fontSize:12,color:C.textDim,lineHeight:1.5,marginTop:4}}>{x.note}</div>}
        {(x.review||x.unmatched>0) && <div style={{fontSize:12,color:C.brickDeep,lineHeight:1.5,marginTop:4}}>{x.unmatched>0?"Ontario has changed the wording for this stretch — we're reviewing it. Use the official entry below.":"The rule for this stretch isn't listed by name in the summary — confirm it on ontario.ca."}</div>}
        {!x.review && !x.unmatched && x.species.length>0 && <div style={{display:"flex",flexDirection:"column",gap:6,marginTop:8}}>
          {groupSpecies(x.species).map(g=>{ const sp=g[0]; return (<div key={sp.official} style={{padding:"8px 11px",background:C.bone,border:`1px solid ${C.lineSoft}`,borderRadius:9}}>
            <div style={{display:"flex",alignItems:"flex-start",gap:8}}>
              <div style={{flex:1,minWidth:0,fontSize:13.5,fontWeight:700,color:C.text}}>{listNames(g.map(z=>z.official))}</div>
              <RegPill tone={sp.state==="open"?"green":sp.state==="closed"?"red":"amber"} label={sp.state==="open"?"Open":sp.state==="closed"?"Closed":"Check"}/>
            </div>
            {sp.season && <div style={{fontSize:12,color:C.text,marginTop:3}}>Season: {sp.season}{sp.seasonLabel&&!/all year/i.test(sp.season)?<span style={{color:C.textDim}}> ({sp.seasonLabel} this year)</span>:null}</div>}
            {sp.closures.map((c,j)=><div key={j} style={{fontSize:12,color:C.brick,marginTop:2}}>{c.text}</div>)}
            {g.some(z=>z.limits) && <div style={{fontSize:12,color:C.textDim,marginTop:2}}>Limits: {g.length===1?sp.limits:g.filter(z=>z.limits).map(z=>`${z.official} ${z.limits}`).join(" · ")}</div>}
            {sp.notes.map((n,j)=><div key={j} style={{fontSize:12,color:C.textDim,marginTop:2}}>{n}</div>)}
            {sp.sources[0] && <a href={sp.sources[0].link} target="_blank" rel="noopener noreferrer" style={{...extLink,fontSize:11.5,marginTop:4}}>{sp.sources[0].label} on ontario.ca<Icon name="external" size={11}/></a>}
          </div>); })}
        </div>}
        {x.entries.length>0 && <div style={{display:"flex",flexDirection:"column",gap:6,marginTop:8}}>
          <div style={head}>Official text</div>
          {x.entries.map((e,j)=><OfficialEntry key={j} e={e}/>)}
        </div>}
      </div>))}

      {!st && (<div style={{marginTop:14}}>
        {lookup===undefined && API_BASE && <div style={{fontSize:12.5,color:C.textDim}}>Looking up the official rules for {sec.river}…</div>}
        {Array.isArray(lookup) && lookup.length>0 && (<div style={{display:"flex",flexDirection:"column",gap:6}}>
          <div style={head}>Official rules that name {sec.river}</div>
          <div style={{fontSize:12,color:C.textDim,lineHeight:1.5}}>Pick the one that covers where you'll fish. Anywhere not listed follows the zone-wide seasons.</div>
          {lookup.map((e,j)=><OfficialEntry key={j} e={e}/>)}
        </div>)}
        {Array.isArray(lookup) && lookup.length===0 && <div style={{fontSize:12.5,color:C.text,lineHeight:1.55}}>No water-specific rules name {sec.river}, so the zone-wide seasons for {sec.fmz!=null?`Zone ${sec.fmz}`:"its Fisheries Management Zone"} apply.</div>}
      </div>)}
      {(()=>{ const z=st?st.zone:sec.fmz; if(z==null) return null;
        return (<a href={`/regulations/zone-${z}/`} target="_blank" rel="noopener noreferrer" style={{...extLink,marginTop:14}}>All Zone {z} seasons and exceptions<Icon name="external" size={12}/></a>); })()}

      <div style={{fontSize:11.5,color:C.textDim,lineHeight:1.5,margin:"16px 0 12px"}}>
        From the Ontario Fishing Regulations Summary{regs&&regs.checkedAt?`, last checked ${fmtChecked(regs.checkedAt)}`:""}. The Summary is Ontario's guide to the regulations made under the Fisheries Act.
      </div>
      <a href={primary} target="_blank" rel="noopener noreferrer" style={{...btnBig,width:"100%",justifyContent:"center",textDecoration:"none",background:C.pine,borderColor:C.pine,color:C.headText}}><Icon name="search" size={15}/>Open the {sec.river} rules on ontario.ca</a>
      <button onClick={onClose} style={{...btn,borderColor:C.line,color:C.textDim,width:"100%",padding:"11px",marginTop:8}}>Close</button>
    </div>
  </div>);
}
function SeasonStrip({sec,m}){
  return (<div style={{display:"flex",gap:2,marginTop:6}}>
    {MONTHS.map((mo,i)=>{ const v=bestSpecies(sec,i).activity, here=i===m;
      return (<div key={i} style={{flex:1,textAlign:"center"}}>
        <div style={{height:18,display:"flex",alignItems:"flex-end"}}>
          <div style={{width:"100%",height:`${20+v*80}%`,background:here?C.cyan:`${C.cyanDeep}${v>0.4?"cc":"55"}`,borderRadius:1,opacity:v<0.08?0.25:1}}/>
        </div>
        <div style={{fontFamily:mono,fontSize:9,marginTop:2,color:here?C.cyan:C.textFaint}}>{mo[0]}</div>
      </div>); })}
  </div>);
}

/* ============================== MAIN APP =================================== */
/* ============================== MAP VIEW ================================== */
/* Leaflet + markercluster are loaded from CDN in index.html (window.L). The map
   is an online feature; offline it shows a graceful note and the other tabs work. */
// A river's full report: header, actions, conditions, gauge, likely fish,
// parking and the strategy. Shared by the map sheet and the saved-rivers sheet.
function RiverReportBody({ev,m,premium,onUpgrade,signedIn,activity={},distOf=()=>null,isSaved=()=>false,onToggleSave,onClose,parking:parkingIn}){
  const sec=ev.sec;
  const [own,setOwn]=useState(undefined);
  useEffect(()=>{ if(parkingIn!==undefined) return; let live=true; setOwn("loading");
    fetchParking(sec.lat,sec.lon).then(r=>{ if(live) setOwn(r===null?"error":r); }); return ()=>{ live=false; }; },[sec.id,parkingIn===undefined]); // eslint-disable-line react-hooks/exhaustive-deps
  const parking=parkingIn!==undefined?parkingIn:own;
  const nearestP = (Array.isArray(parking)&&parking.length) ? parking.reduce((b,p)=>{ const d=distM(sec.lat,sec.lon,p.lat,p.lon); return (!b||d<b.d)?{p,d}:b; },null) : null;
  const walk = nearestP? walkEst(nearestP.d) : null;
  const small={fontSize:12,color:C.textDim,lineHeight:1.45,marginBottom:8};
  return (<>
      <div style={{display:"flex",gap:12,alignItems:"flex-start"}}>
        <div style={{flex:1,minWidth:0}}>
          <div style={{display:"flex",alignItems:"center",gap:8}}>
            <div style={{fontFamily:serif,fontSize:18,fontWeight:700,color:C.pine,minWidth:0}}>{ev.sec.river}</div>
            {onToggleSave && <StarButton saved={isSaved(ev.sec.id)} onClick={()=>onToggleSave(ev.sec)}/>}
          </div>
          <div style={{fontSize:12,color:C.textDim}}>{ev.sec.section}</div>
          {distOf(ev.sec)!=null && <div style={{display:"flex",alignItems:"center",gap:5,fontFamily:sans,fontSize:14,fontWeight:700,color:C.pine,marginTop:4}}><Icon name="pin" size={14}/>{distOf(ev.sec)} km away</div>}
        </div>
        <Gauge value={ev.opportunity} size={58} stroke={6} label="Opp."/>
        <button onClick={onClose} aria-label="Close" style={{background:"none",border:"none",cursor:"pointer",color:C.textDim,padding:2,display:"flex"}}><Icon name="close" size={19}/></button>
      </div>
      <ActionBar ev={ev} signedIn={signedIn}/>
      <ConditionsStrip cond={ev.cond} opp={ev.opportunity} warm={ev.warmStress}/>
      <MeasuredGauge id={ev.sec.id} lat={ev.sec.lat} lon={ev.sec.lon}/>
      <DepthFish sec={ev.sec} logged={activity[ev.sec.id]}/>
      <RiverIntel sec={ev.sec} cond={ev.cond}/>
      <div style={{marginTop:12,paddingTop:10,borderTop:`2px dotted ${C.line}`}}>
        <AdvHead t="Parking & directions"/>
        <Locked premium={premium} onUpgrade={onUpgrade} label="Upgrade for parking & directions">
        {parking==="loading" && <div style={small}>Looking for parking nearby…</div>}
        {parking==="error" && <div style={small}>Couldn't load parking just now — try again shortly.</div>}
        {Array.isArray(parking)&&parking.length===0 && <div style={small}>No mapped parking within 1.5 km. Check access at the spot itself.</div>}
        {Array.isArray(parking)&&parking.length>0 && (<>
          <div style={small}>{parking.length} parking option{parking.length>1?"s":""} nearby. Nearest: <b style={{color:C.text}}>{nearestP.p.name||nearestP.p.type}</b> — about <b style={{color:C.text}}>{walk.min} min walk</b> ({walk.km} km) to the water.</div>
          <div style={{display:"flex",gap:8,flexWrap:"wrap",marginTop:6}}>
            <a href={directionsUrl(nearestP.p.lat,nearestP.p.lon)} target="_blank" rel="noopener noreferrer" style={{...btnBig,borderColor:C.pine,color:C.pine,textDecoration:"none",fontSize:12.5,padding:"8px 12px"}}><Icon name="map" size={15}/>Directions</a>
            <a href={gmapsPin(sec.lat,sec.lon)} target="_blank" rel="noopener noreferrer" style={{...btnBig,borderColor:C.line,color:C.textDim,textDecoration:"none",fontSize:12.5,padding:"8px 12px"}}><Icon name="pin" size={15}/>Access</a>
          </div>
        </>)}
        </Locked>
        <div style={{fontFamily:sans,fontSize:9.5,color:C.textFaint,marginTop:8,lineHeight:1.4}}>Parking from OpenStreetMap · driving via OSRM · the walk is a straight-line estimate. Confirm access and legality on site.</div>
      </div>
      <Advisor ev={ev} m={m} premium={premium} onUpgrade={onUpgrade}/>
  </>);
}

// The saved-river report as a bottom sheet that slides up over the page.
function ReportSheet({ev,onClose,...rest}){
  useScrollLock();
  const [closing,setClosing]=useState(false);
  const close=useCallback(()=>{ setClosing(true); setTimeout(onClose,230); },[onClose]);
  useEffect(()=>{ const h=e=>{ if(e.key==="Escape") close(); }; window.addEventListener("keydown",h); return ()=>window.removeEventListener("keydown",h); },[close]);
  return (<div onClick={close} className={"mk-rs"+(closing?" mk-closing":"")} style={{...sheetOverlay,zIndex:2400}}>
    <style>{`.mk-rs{animation:mkRsFade .22s ease-out both}.mk-rs .mk-rs-panel{animation:mkRsUp .34s cubic-bezier(.22,.9,.3,1) both}
.mk-rs.mk-closing{animation:mkRsFadeOut .23s ease-in both}.mk-rs.mk-closing .mk-rs-panel{animation:mkRsDown .23s ease-in both}
@keyframes mkRsFade{from{opacity:0}to{opacity:1}}@keyframes mkRsFadeOut{from{opacity:1}to{opacity:0}}
@keyframes mkRsUp{from{transform:translateY(100%)}to{transform:none}}@keyframes mkRsDown{from{transform:none}to{transform:translateY(100%)}}
@media (prefers-reduced-motion:reduce){.mk-rs,.mk-rs .mk-rs-panel{animation:none!important}}`}</style>
    <div onClick={e=>e.stopPropagation()} className="mk-rs-panel" role="dialog" aria-label={`${ev.sec.river} report`}
      style={{...sheetPanel,maxWidth:560,height:"86vh",maxHeight:"86vh",padding:"10px 16px calc(18px + env(safe-area-inset-bottom))"}}>
      <div style={{width:38,height:4,borderRadius:4,background:"#D5CCB8",margin:"0 auto 12px"}}/>
      <RiverReportBody ev={ev} onClose={close} {...rest}/>
    </div>
  </div>);
}
function MapView({ranked,userLoc,radiusM,m,distOf,isSaved,onToggleSave,premium=true,onUpgrade,signedIn,activity={}}){
  const elRef=useRef(null), mapRef=useRef(null), clusterRef=useRef(null), userRef=useRef(null);
  const overlayRef=useRef(null), rankedRef=useRef(ranked);
  const [sel,setSel]=useState(null);
  const [tick,setTick]=useState(0);
  const [parking,setParking]=useState(undefined);   // undefined | "loading" | "error" | [ ]
  const [full,setFull]=useState(false);              // full-screen map mode
  const phone=usePhone();
  rankedRef.current=ranked;
  // Leaflet needs a size recalc when the container resizes (fullscreen toggle).
  useEffect(()=>{ const map=mapRef.current; if(!map) return; const id=setTimeout(()=>{ try{map.invalidateSize();}catch(e){} },240); return ()=>clearTimeout(id); },[full]);
  // Lock body scroll behind the fullscreen map so only the map moves.
  useEffect(()=>{ if(!full) return; const prev=document.body.style.overflow; document.body.style.overflow="hidden"; return ()=>{ document.body.style.overflow=prev; }; },[full]);
  const sig=ranked.map(e=>e.sec.id+":"+e.opportunity).join(",");
  const ev = sel? ranked.find(e=>e.sec.id===sel) : null;
  const sec = ev?ev.sec:null;
  // Phones: a tapped river opens as a sheet over the bottom 70% of a locked,
  // full-screen map; the top 30% keeps the spot in view. Nothing behind it
  // scrolls or pans, and the map controls step aside until it closes.
  const inspect=phone&&!!ev;
  const [closing,setClosing]=useState(false);
  // Slide the sheet away before unmounting it, so closing is as smooth as opening.
  const closeSel=useCallback(()=>{ if(!inspect){ setSel(null); return; }
    setClosing(true); setTimeout(()=>{ setSel(null); setClosing(false); },230); },[inspect]);
  // While the map goes full screen it leaves the page layout; this spacer keeps
  // the page the same height so the scroll position doesn't jump on close.
  const holdRef=useRef(null), holdH=useRef(0);
  useEffect(()=>{ if(!(full||inspect)&&holdRef.current) holdH.current=holdRef.current.offsetHeight; });
  useScrollLock(full||inspect);
  const viewRef=useRef(null);
  useEffect(()=>{
    const map=mapRef.current; if(!map||!inspect||!sec) return;
    if(!viewRef.current) viewRef.current={c:map.getCenter(),z:map.getZoom()};
    const H=["dragging","touchZoom","doubleClickZoom","scrollWheelZoom","boxZoom","keyboard"];
    H.forEach(h=>{ try{ map[h]&&map[h].disable(); }catch(e){} });
    const id=setTimeout(()=>{ try{
      map.invalidateSize();
      map.setView([sec.lat,sec.lon],Math.max(map.getZoom(),13),{animate:false});
      map.panBy([0,Math.round(map.getSize().y*0.35)],{animate:false}); // spot sits in the middle of the top 30%
    }catch(e){} },60);
    return ()=>{ clearTimeout(id); H.forEach(h=>{ try{ map[h]&&map[h].enable(); }catch(e){} }); };
  },[inspect,sel]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(()=>{ // back to the view the angler had before tapping
    const map=mapRef.current; if(inspect||!map||!viewRef.current) return;
    const v=viewRef.current; viewRef.current=null;
    setTimeout(()=>{ try{ map.invalidateSize(); map.setView(v.c,v.z,{animate:false}); }catch(e){} },60);
  },[inspect]);

  useEffect(()=>{
    const L=window.L;
    if(mapRef.current) return;
    if(!L){ const id=setInterval(()=>{ if(window.L){clearInterval(id);setTick(t=>t+1);} },300);
      const to=setTimeout(()=>clearInterval(id),6000); return ()=>{clearInterval(id);clearTimeout(to);}; }
    const map=L.map(elRef.current,{zoomControl:true,attributionControl:true}).setView([43.9,-79.4],8);
    // Esri World Topo — crisp, readable labels with terrain shading, rivers and
    // lakes. Keyless and reliable; detectRetina keeps it sharp on retina screens
    // (OpenTopoMap looked pixelated with tiny, unreadable labels).
    L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}",
      {maxZoom:19,detectRetina:true,attribution:"Tiles © Esri — USGS, NOAA"}).addTo(map);
    // Tapping empty map (not a marker — marker clicks don't propagate) closes the
    // open location panel, so users don't have to hunt for the ✕.
    map.on("click",()=>setSel(null));
    mapRef.current=map;
    setTimeout(()=>{ try{map.invalidateSize();}catch(e){} },220);
    return ()=>{ try{map.remove();}catch(e){} mapRef.current=null; clusterRef.current=null; userRef.current=null; overlayRef.current=null; };
  },[tick]);

  useEffect(()=>{
    const L=window.L, map=mapRef.current; if(!L||!map) return;
    if(clusterRef.current){ try{map.removeLayer(clusterRef.current);}catch(e){} }
    const grp = L.markerClusterGroup? L.markerClusterGroup({maxClusterRadius:45,showCoverageOnHover:false}) : L.layerGroup();
    const pts=[];
    rankedRef.current.forEach(e=>{
      const lat=e.sec.lat, lon=e.sec.lon; if(lat==null) return;
      const col=scoreColor(e.opportunity);
      const ring=regColor(e.reg&&e.reg.tone); // border marks fishability: green=in season, red=closed, amber=check
      const icon=L.divIcon({className:"",iconSize:[34,34],iconAnchor:[17,17],
        html:`<div style="width:30px;height:30px;border-radius:50%;background:${C.bone};border:3px solid ${ring};display:flex;align-items:center;justify-content:center;font-family:${serif};font-weight:700;font-size:12.5px;color:${col};box-shadow:0 1px 4px rgba(0,0,0,.35)">${e.opportunity}</div>`});
      const mk=L.marker([lat,lon],{icon}); mk.on("click",()=>{ setSel(e.sec.id); logEvent("view_reach",e.sec.id,{via:"map"}); }); grp.addLayer(mk); pts.push([lat,lon]);
    });
    map.addLayer(grp); clusterRef.current=grp;
    // When we have a location, the radius ring frames the view instead (below).
    if(pts.length && !userLoc){ try{ map.fitBounds(pts,{padding:[45,45],maxZoom:10}); }catch(e){} }
  },[sig,tick,userLoc]);

  useEffect(()=>{
    const L=window.L, map=mapRef.current; if(!L||!map) return;
    if(userRef.current){ try{map.removeLayer(userRef.current);}catch(e){} userRef.current=null; }
    if(!userLoc) return;
    const g=L.layerGroup();
    // Search-radius ring — makes "only within your radius" visible on the map.
    let ring=null;
    if(radiusM){ ring=L.circle([userLoc.lat,userLoc.lon],{radius:radiusM,color:C.pine,weight:1.5,opacity:.55,fillColor:C.pine,fillOpacity:.06,dashArray:"4,6",interactive:false}); ring.addTo(g); }
    // "You are here" dot with a soft halo.
    L.circleMarker([userLoc.lat,userLoc.lon],{radius:12,weight:0,color:C.brick,fillColor:C.brick,fillOpacity:.15,interactive:false}).addTo(g);
    L.circleMarker([userLoc.lat,userLoc.lon],{radius:6,weight:3,color:"#fff",fillColor:C.brick,fillOpacity:1}).addTo(g);
    g.addTo(map); userRef.current=g;
    // Frame the search area so the map opens on the user's radius, not all of Ontario.
    if(ring){ try{ map.fitBounds(ring.getBounds(),{padding:[30,30]}); }catch(e){} }
  },[userLoc,radiusM,tick]);

  // fetch parking when a section is selected
  useEffect(()=>{
    if(!sec){ setParking(undefined); return; }
    let live=true; setParking("loading");
    fetchParking(sec.lat,sec.lon).then(r=>{ if(live) setParking(r===null?"error":r); });
    return ()=>{ live=false; };
  },[sel]);

  // draw access point + parking markers
  useEffect(()=>{
    const L=window.L, map=mapRef.current; if(!L||!map) return;
    if(overlayRef.current){ try{map.removeLayer(overlayRef.current);}catch(e){} overlayRef.current=null; }
    if(!sec) return;
    const g=L.layerGroup();
    const access=L.divIcon({className:"",iconSize:[30,30],iconAnchor:[15,15],
      html:`<div style="width:26px;height:26px;border-radius:50%;background:${C.brass};border:2px solid ${C.pine};display:flex;align-items:center;justify-content:center"><div style="width:8px;height:8px;background:${C.pine};transform:rotate(45deg)"></div></div>`});
    L.marker([sec.lat,sec.lon],{icon:access,zIndexOffset:500}).addTo(g);
    if(Array.isArray(parking)) parking.forEach(p=>{
      const pic=L.divIcon({className:"",iconSize:[24,24],iconAnchor:[12,12],
        html:`<div style="width:22px;height:22px;border-radius:4px;background:${C.pine};color:${C.bone};display:flex;align-items:center;justify-content:center;font-family:${serif};font-weight:700;font-size:13px;border:1px solid ${C.bone}">P</div>`});
      L.marker([p.lat,p.lon],{icon:pic}).addTo(g).bindPopup((p.name||p.type||"Parking"));
    });
    g.addTo(map); overlayRef.current=g;
  },[sel,parking,tick]);

  const nearestP = (Array.isArray(parking)&&parking.length&&sec) ? parking.reduce((b,p)=>{ const d=distM(sec.lat,sec.lon,p.lat,p.lon); return (!b||d<b.d)?{p,d}:b; },null) : null;
  const walk = nearestP? walkEst(nearestP.d) : null;

  const hasL = typeof window!=="undefined" && !!window.L;
  const small={fontSize:12,color:C.textDim,lineHeight:1.45,marginBottom:8};

  const cover=full||inspect;
  return (<div ref={holdRef} style={{minHeight:cover?holdH.current:undefined,marginBottom:8}}>
    <div className={inspect?("mk-map-inspect"+(closing?" mk-closing":"")):undefined} style={cover
      ? {position:"fixed",inset:0,zIndex:2200,background:C.panel,display:"flex",flexDirection:"column",overscrollBehavior:"none"}
      : {position:"relative",zIndex:0,isolation:"isolate"}}>
    <style>{`.mk-map-inspect .leaflet-control-container{display:none}
.mk-map-inspect{animation:mkFadeIn .22s ease-out both}
.mk-map-inspect .mk-sheet{animation:mkSheetUp .34s cubic-bezier(.22,.9,.3,1) both}
.mk-map-inspect.mk-closing{animation:mkFadeOut .23s ease-in both}
.mk-map-inspect.mk-closing .mk-sheet{animation:mkSheetDown .23s ease-in both}
@keyframes mkFadeIn{from{opacity:0}to{opacity:1}}
@keyframes mkFadeOut{from{opacity:1}to{opacity:0}}
@keyframes mkSheetUp{from{transform:translateY(100%)}to{transform:none}}
@keyframes mkSheetDown{from{transform:none}to{transform:translateY(100%)}}
@media (prefers-reduced-motion:reduce){.mk-map-inspect,.mk-map-inspect .mk-sheet{animation:none!important}}`}</style>
    <div ref={elRef} style={cover
      ? {flex:1,width:"100%",background:C.panelHi}
      : {height:"66vh",minHeight:380,width:"100%",borderRadius:12,overflow:"hidden",border:`1px solid ${C.line}`,background:C.panelHi}}/>
    {inspect && <div onClick={closeSel} aria-hidden="true" style={{position:"absolute",left:0,right:0,top:0,height:"30%",zIndex:1250,cursor:"pointer"}}/>}
    {hasL && !inspect && <button onClick={()=>setFull(f=>!f)} aria-label={full?"Exit full screen":"Full screen map"}
      style={{position:"absolute",top:full?"calc(10px + env(safe-area-inset-top))":10,right:10,zIndex:1400,display:"inline-flex",alignItems:"center",gap:6,padding:"8px 12px",borderRadius:9,cursor:"pointer",fontFamily:sans,fontSize:12.5,fontWeight:700,background:C.panel,border:`1px solid ${C.line}`,color:C.pine,boxShadow:"0 2px 8px rgba(0,0,0,.2)"}}>
      <Icon name={full?"close":"map"} size={15}/>{full?"Close map":"Full screen"}</button>}
    {!hasL && <div style={{position:"absolute",inset:0,display:"flex",alignItems:"center",justifyContent:"center",textAlign:"center",padding:24,fontFamily:serif,fontStyle:"italic",fontSize:15,color:C.pine}}>Loading the map — this part needs a connection.</div>}
    {!full && (<div style={{marginTop:6,textAlign:"center"}}>
      <div style={{display:"inline-flex",gap:12,flexWrap:"wrap",justifyContent:"center",alignItems:"center",fontFamily:sans,fontSize:10.5,color:C.textDim}}>
        <span style={{display:"inline-flex",alignItems:"center",gap:4}}><span style={{width:11,height:11,borderRadius:11,border:`3px solid ${C.pine}`,background:C.bone}}/>In season</span>
        <span style={{display:"inline-flex",alignItems:"center",gap:4}}><span style={{width:11,height:11,borderRadius:11,border:`3px solid ${C.brick}`,background:C.bone}}/>Closed</span>
        <span style={{display:"inline-flex",alignItems:"center",gap:4}}><span style={{width:11,height:11,borderRadius:11,border:`3px solid ${C.brass}`,background:C.bone}}/>Check regs</span>
      </div>
      <div style={{fontFamily:sans,fontSize:10,color:C.textFaint,marginTop:4}}>Ring = Ontario season · number = today's opportunity · tap a marker for the report</div>
    </div>)}
    {ev && (<div role="dialog" className={inspect?"mk-sheet":undefined} aria-label={`${ev.sec.river} report`} style={inspect
      ? {position:"absolute",left:0,right:0,bottom:0,height:"70%",overflowY:"auto",overscrollBehavior:"contain",WebkitOverflowScrolling:"touch",touchAction:"pan-y",
         background:C.panel,borderRadius:"18px 18px 0 0",padding:"10px 16px calc(18px + env(safe-area-inset-bottom))",boxShadow:"0 -10px 30px rgba(0,0,0,.28)",zIndex:1300}
      : {position:"absolute",left:8,right:8,bottom:full?"calc(14px + env(safe-area-inset-bottom))":30,maxHeight:full?"72%":"66%",overflowY:"auto",overscrollBehavior:"contain",background:C.panel,border:`1px solid ${C.line}`,borderRadius:12,padding:14,boxShadow:"0 8px 28px rgba(0,0,0,.28)",zIndex:1300}}>
      {inspect && <div style={{width:38,height:4,borderRadius:4,background:"#D5CCB8",margin:"0 auto 12px"}}/>}
      <RiverReportBody ev={ev} m={m} premium={premium} onUpgrade={onUpgrade} signedIn={signedIn} activity={activity}
        distOf={distOf} isSaved={isSaved} onToggleSave={onToggleSave} onClose={closeSel} parking={parking}/>
    </div>)}
  </div></div>);
}

function SavedView({saved,visits,ranked,m,onUnsave,onLog,onRemoveVisit,goMap}){
  const [logFor,setLogFor]=useState(null); // section id being logged
  const [species,setSpecies]=useState(""), [flies,setFlies]=useState(""), [notes,setNotes]=useState("");
  const evOf=id=>ranked.find(e=>e.sec.id===id);
  const submit=(s)=>{
    const ev=evOf(s.id);
    onLog({ secId:s.id, river:s.label, section:s.section, date:new Date().toISOString(),
      opp:ev?ev.opportunity:null, target:ev?ev.target:null, flow:ev?ev.cond.flow:null, temp:ev?+ev.cond.temp.toFixed(0):null,
      species:species.trim(), flies:flies.trim(), notes:notes.trim() });
    setLogFor(null); setSpecies(""); setFlies(""); setNotes("");
  };
  const inp={width:"100%",padding:"8px 10px",borderRadius:6,border:`1px solid ${C.line}`,background:C.bone,color:C.text,fontFamily:sans,fontSize:13,marginTop:6};
  return (<div>
    <SectionTitle t="Saved Water"/>
    {saved.length===0 ? (
      <div style={{background:C.panel,border:`1px solid ${C.lineSoft}`,borderRadius:10,padding:16,fontSize:13,color:C.textDim,lineHeight:1.5}}>
        Your tackle box is empty. Tap <b style={{color:C.pine}}>☆ Save</b> on any river — in the Report or on the Map — and it'll wait for you here. <button onClick={goMap} style={{background:"none",border:"none",color:C.brick,cursor:"pointer",textDecoration:"underline",fontSize:13,padding:0}}>Open the map</button>
      </div>
    ) : saved.map(s=>{ const ev=evOf(s.id); return (
      <div key={s.id} style={{background:C.panel,border:`1px solid ${C.line}`,borderRadius:10,padding:14,marginBottom:8}}>
        <div style={{display:"flex",alignItems:"center",gap:10}}>
          <div style={{flex:1,minWidth:0}}>
            <div style={{fontFamily:serif,fontSize:16,fontWeight:700,color:C.pine}}>{s.label}</div>
            <div style={{fontSize:11.5,color:C.textDim}}>{s.section}</div>
          </div>
          {ev && <div style={{fontFamily:serif,fontSize:20,fontWeight:700,color:scoreColor(ev.opportunity)}}>{ev.opportunity}</div>}
        </div>
        <div style={{display:"flex",gap:8,marginTop:10,flexWrap:"wrap"}}>
          <button onClick={()=>setLogFor(logFor===s.id?null:s.id)} style={{...btn,borderColor:C.brass,color:C.pine}}>＋ Log a visit</button>
          <button onClick={()=>onUnsave({id:s.id,river:s.label,section:s.section,lat:s.lat,lon:s.lon})} style={{...btn,borderColor:C.line,color:C.textDim}}>Remove</button>
        </div>
        {logFor===s.id && (<div style={{marginTop:12,paddingTop:10,borderTop:`2px dotted ${C.line}`}}>
          {ev && <div style={{fontSize:11,color:C.textFaint,marginBottom:4}}>Conditions today auto-saved: {ev.cond.temp.toFixed(0)}°C · {ev.cond.flow} · opp {ev.opportunity}</div>}
          <input style={inp} placeholder="Species caught (e.g. 2 browns)" value={species} onChange={e=>setSpecies(e.target.value)}/>
          <input style={inp} placeholder="Flies that worked" value={flies} onChange={e=>setFlies(e.target.value)}/>
          <input style={inp} placeholder="Notes" value={notes} onChange={e=>setNotes(e.target.value)}/>
          <button onClick={()=>submit(s)} style={{...btn,marginTop:10,borderColor:C.brick,background:C.brick,color:C.bone}}>Save to logbook</button>
        </div>)}
      </div>); })}

    <div style={{height:18}}/>
    <SectionTitle t="The Logbook"/>
    {visits.length===0 ? (
      <div style={{fontSize:13,color:C.textDim,lineHeight:1.5}}>No entries yet. Log a visit above and it'll keep the date, conditions, fish and flies — your own record, stored on this phone.</div>
    ) : visits.map(v=>(
      <div key={v.id} style={{background:C.panel,border:`1px solid ${C.lineSoft}`,borderRadius:10,padding:"11px 13px",marginBottom:8}}>
        <div style={{display:"flex",alignItems:"baseline",gap:8}}>
          <span style={{fontFamily:serif,fontSize:14.5,fontWeight:700,color:C.pine,flex:1,minWidth:0}}>{v.river} <span style={{color:C.textDim,fontWeight:400,fontSize:12}}>· {v.section}</span></span>
          <span style={{fontFamily:sans,fontSize:11,color:C.textFaint}}>{new Date(v.date).toLocaleDateString([], {month:"short",day:"numeric",year:"numeric"})}</span>
        </div>
        <div style={{fontSize:11.5,color:C.textFaint,marginTop:2}}>{v.temp!=null?`${v.temp}°C · `:""}{v.flow||""}{v.opp!=null?` · opp ${v.opp}`:""}</div>
        {v.species && <div style={{fontSize:12.5,color:C.text,marginTop:5}}><b style={{color:C.brickDeep}}>Caught:</b> {v.species}</div>}
        {v.flies && <div style={{fontSize:12.5,color:C.text,marginTop:2}}><b style={{color:C.brickDeep}}>Flies:</b> {v.flies}</div>}
        {v.notes && <div style={{fontSize:12.5,color:C.textDim,marginTop:2,lineHeight:1.45}}>{v.notes}</div>}
        <button onClick={()=>onRemoveVisit(v.id)} style={{background:"none",border:"none",color:C.textFaint,cursor:"pointer",fontSize:11,textDecoration:"underline",padding:0,marginTop:6}}>delete</button>
      </div>
    ))}
  </div>);
}

function catColor(cat){ return /weather/i.test(cat)?C.pine : /water/i.test(cat)?C.amberDeep : /window/i.test(cat)?C.brick : /regulat|regs|closure|licen/i.test(cat)?C.brick : C.pine; }
function FeedCard({it}){
  const col=catColor(it.category);
  const handle=it.external?(it.source||"Reports"):"Muddy York";
  return (<div style={{background:C.panel,border:`1px solid ${it.savedPin?C.brass:C.lineSoft}`,borderRadius:14,padding:15,marginBottom:12,boxShadow:"0 2px 8px rgba(30,40,30,.05)"}}>
    {it.savedPin && <div style={{display:"inline-flex",alignItems:"center",gap:5,fontFamily:sans,fontSize:11,fontWeight:700,letterSpacing:0.3,color:C.brickDeep,marginBottom:8}}>
      <svg width={13} height={13} viewBox="0 0 24 24" fill={C.brass} stroke={C.brass} strokeWidth={1.9} dangerouslySetInnerHTML={{__html:iconPath("save")}}/>Your saved river</div>}
    <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:10}}>
      <div style={{width:38,height:38,borderRadius:"50%",overflow:"hidden",flexShrink:0,border:`1px solid ${C.line}`}}><Crest size={38}/></div>
      <div style={{flex:1,minWidth:0}}>
        <div style={{fontFamily:sans,fontSize:13.5,fontWeight:700,color:C.pine}}>{handle}</div>
        <div style={{fontFamily:sans,fontSize:11,color:C.textFaint}}>{it.category}{it.ts?` · ${new Date(it.ts).toLocaleDateString([], {month:"short",day:"numeric"})}`:""}</div>
      </div>
      <span style={{fontFamily:sans,fontSize:9,letterSpacing:1,textTransform:"uppercase",fontWeight:800,color:col,border:`1px solid ${col}44`,borderRadius:5,padding:"2px 7px"}}>{it.category}</span>
    </div>
    <div style={{fontFamily:serif,fontSize:16,fontWeight:700,color:C.pine,lineHeight:1.3}}>{it.title}</div>
    {it.body && <div style={{fontSize:13.5,color:C.text,lineHeight:1.55,marginTop:6}}>{it.body}</div>}
    {it.url && <a href={it.url} target="_blank" rel="noopener noreferrer" style={{fontFamily:sans,fontSize:12,fontWeight:600,color:C.brick,marginTop:8,display:"inline-block"}}>Read more</a>}
    <div style={{display:"flex",gap:20,alignItems:"center",marginTop:12,paddingTop:11,borderTop:`1px solid ${C.lineSoft}`,color:C.textDim}}>
      <span style={{display:"inline-flex",alignItems:"center",gap:6,fontSize:12.5,fontWeight:600}}><Icon name="like" size={17}/>Like</span>
      <span style={{display:"inline-flex",alignItems:"center",gap:6,fontSize:12.5,fontWeight:600}}><Icon name="comment" size={17}/>Comment</span>
    </div>
  </div>);
}
function PostCard({p,me,onToggleLike,onDelete,onReport,onBlock,onCommentDelta,onSetName,onSignIn,onOpenProfile}){
  const signedIn=!!(me&&me.user);
  const admin=!!(me&&me.isAdmin);
  const [menu,setMenu]=useState(false);
  const [open,setOpen]=useState(false); // comments panel
  const when=new Date(p.createdAt).toLocaleDateString([], {month:"short",day:"numeric"});
  const like=()=>{ if(!signedIn) return onSignIn&&onSignIn(); onToggleLike(p.id,p.likedByMe); };
  const report=()=>{ setMenu(false); if(!signedIn) return onSignIn&&onSignIn(); if(confirm("Report this post to the moderators?")) onReport(p.id); };
  const block=()=>{ setMenu(false); if(!signedIn) return onSignIn&&onSignIn(); if(confirm(`Block ${p.author.displayName}? You'll no longer see each other's posts or comments.`)) onBlock(p.authorId); };
  const del=()=>{ setMenu(false); if(confirm("Delete this post?")) onDelete(p.id); };
  const modRemove=()=>{ setMenu(false); if(confirm("Remove this post as moderator?")) onDelete(p.id); };
  const menuItem={display:"block",width:"100%",textAlign:"left",padding:"9px 13px",background:"none",border:"none",cursor:"pointer",fontFamily:sans,fontSize:13};
  return (<div style={{background:C.panel,border:`1px solid ${C.lineSoft}`,borderRadius:14,padding:15,marginBottom:12,boxShadow:"0 2px 8px rgba(30,40,30,.05)"}}>
    <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:10}}>
      <button onClick={()=>onOpenProfile&&onOpenProfile(p.authorId)} style={{background:"none",border:"none",padding:0,cursor:onOpenProfile?"pointer":"default",display:"flex",alignItems:"center",gap:10,flex:1,minWidth:0,textAlign:"left"}}>
        <Avatar src={p.author.avatarUrl} size={38}/>
        <div style={{flex:1,minWidth:0}}>
          <div style={{fontFamily:sans,fontSize:13.5,fontWeight:700,color:C.pine}}>{p.author.displayName}</div>
          <div style={{fontFamily:sans,fontSize:11,color:C.textFaint}}>{p.river?`${p.river} · `:""}{when}</div>
        </div>
      </button>
      <div style={{position:"relative"}}>
        <button onClick={()=>setMenu(m=>!m)} aria-label="More" style={{background:"none",border:"none",cursor:"pointer",color:C.textFaint,padding:4,fontSize:18,lineHeight:1}}>⋯</button>
        {menu && <div style={{position:"absolute",right:0,top:26,background:"#fff",border:`1px solid ${C.line}`,borderRadius:9,boxShadow:"0 6px 20px rgba(0,0,0,.18)",zIndex:50,overflow:"hidden",minWidth:150}}>
          {p.mine
            ? <button onClick={del} style={{...menuItem,color:C.brick}}>Delete</button>
            : (<>
                <button onClick={report} style={{...menuItem,color:C.textDim}}>Report</button>
                <button onClick={block} style={{...menuItem,color:C.textDim}}>Block angler</button>
                {admin && <button onClick={modRemove} style={{...menuItem,color:C.brick,borderTop:`1px solid ${C.lineSoft}`}}>Remove (admin)</button>}
              </>)}
        </div>}
      </div>
    </div>
    {p.body && <div style={{fontSize:14,color:C.text,lineHeight:1.55,whiteSpace:"pre-wrap"}}>{p.body}</div>}
    {p.photoUrl && <div style={{marginTop:10,borderRadius:11,overflow:"hidden",border:`1px solid ${C.lineSoft}`,background:C.bone}}>
      <img src={p.photoUrl} alt="" loading="lazy" style={{display:"block",width:"100%",height:"auto"}}
        {...(p.photoW&&p.photoH?{width:p.photoW,height:p.photoH}:{})}/></div>}
    <div style={{display:"flex",gap:18,alignItems:"center",marginTop:12,paddingTop:11,borderTop:`1px solid ${C.lineSoft}`,color:C.textDim}}>
      <button onClick={like} style={{display:"inline-flex",alignItems:"center",gap:6,fontFamily:sans,fontSize:12.5,fontWeight:700,background:"none",border:"none",cursor:"pointer",color:p.likedByMe?C.brick:C.textDim,padding:0}}>
        <Icon name="like" size={17}/>{p.likeCount>0?p.likeCount:""} {p.likedByMe?"Liked":"Like"}</button>
      <button onClick={()=>setOpen(o=>!o)} style={{display:"inline-flex",alignItems:"center",gap:6,fontFamily:sans,fontSize:12.5,fontWeight:700,background:"none",border:"none",cursor:"pointer",color:C.textDim,padding:0}}>
        <Icon name="comment" size={17}/>{p.commentCount>0?p.commentCount:""} Comment{p.commentCount===1?"":"s"}</button>
    </div>
    {open && <CommentsPanel postId={p.id} me={me} admin={admin} onCommentDelta={onCommentDelta} onSetName={onSetName} onSignIn={onSignIn}/>}
  </div>);
}
function CommentsPanel({postId,me,admin,onCommentDelta,onSetName,onSignIn}){
  const signedIn=!!(me&&me.user);
  const [list,setList]=useState(null);
  const [text,setText]=useState(""),[name,setName]=useState(""),[busy,setBusy]=useState(false),[err,setErr]=useState("");
  const needsName=signedIn&&!me.user.displayName;
  useEffect(()=>{ let live=true; proxyJSON(`/posts/${encodeURIComponent(postId)}/comments`).then(d=>{ if(live) setList(d.comments||[]); }).catch(()=>{ if(live) setList([]); }); return ()=>{live=false;}; },[postId]);
  const inp={width:"100%",padding:"8px 11px",borderRadius:7,border:`1px solid ${C.line}`,background:C.bone,color:C.text,fontFamily:sans,fontSize:13};
  const submit=async()=>{ setErr(""); if(!signedIn) return onSignIn&&onSignIn();
    if(needsName&&!name.trim()){ setErr("Pick a display name first."); return; }
    if(!text.trim()) return; setBusy(true);
    try{ if(needsName) await onSetName(name.trim());
      const { comment }=await proxyJSON(`/posts/${encodeURIComponent(postId)}/comments`,{method:"POST",body:{body:text.trim()}});
      setList(prev=>[...(prev||[]),comment]); setText(""); onCommentDelta&&onCommentDelta(postId,1);
    }catch(e){ setErr(e&&e.info&&e.info.error==="username taken"?"That username is taken — try another.":"Couldn't post your comment — try again."); } finally{ setBusy(false); } };
  const del=async(id)=>{ setList(prev=>prev.filter(c=>c.id!==id)); onCommentDelta&&onCommentDelta(postId,-1);
    try{ await proxyJSON(`/comments/${encodeURIComponent(id)}`,{method:"DELETE"}); }catch{} };
  return (<div style={{marginTop:12,paddingTop:12,borderTop:`1px solid ${C.lineSoft}`}}>
    {list===null ? <div style={{fontSize:12.5,color:C.textFaint}}>Loading comments…</div>
      : list.length===0 ? <div style={{fontSize:12.5,color:C.textFaint,marginBottom:10}}>No comments yet. Be the first.</div>
      : <div style={{display:"flex",flexDirection:"column",gap:9,marginBottom:10}}>
          {list.map(c=>(<div key={c.id} style={{display:"flex",gap:8,alignItems:"baseline"}}>
            <span style={{fontFamily:sans,fontSize:12.5,fontWeight:700,color:C.pine,flexShrink:0}}>{c.author.displayName}</span>
            <span style={{fontSize:13,color:C.text,lineHeight:1.5,flex:1,minWidth:0,whiteSpace:"pre-wrap"}}>{c.body}</span>
            {(c.mine||admin) && <button onClick={()=>del(c.id)} style={{background:"none",border:"none",cursor:"pointer",color:C.textFaint,fontSize:11,textDecoration:"underline",flexShrink:0}}>delete</button>}
          </div>))}
        </div>}
    {signedIn ? (<div>
      {needsName && <input style={{...inp,marginBottom:6}} placeholder="Choose a display name" value={name} maxLength={40} onChange={e=>setName(e.target.value)}/>}
      {err && <div style={{fontSize:11.5,color:C.brick,marginBottom:6}}>{err}</div>}
      <div style={{display:"flex",gap:8}}>
        <input style={inp} placeholder="Add a comment…" value={text} maxLength={1000} onChange={e=>setText(e.target.value)} onKeyDown={e=>{ if(e.key==="Enter"&&!e.shiftKey){ e.preventDefault(); submit(); } }}/>
        <button disabled={busy} onClick={submit} style={{...btnBig,padding:"8px 13px",opacity:busy?0.6:1}}>Post</button>
      </div>
    </div>) : <button onClick={onSignIn} style={{...btn,borderColor:C.line,color:C.pine}}>Sign in to comment</button>}
  </div>);
}
function Composer({me,onCreatePost,onSetName,onSignIn}){
  const signedIn=!!(me&&me.user);
  const [name,setName]=useState("");
  const [body,setBody]=useState(""),[river,setRiver]=useState("");
  const [photo,setPhoto]=useState(null); // {file,preview,w,h}
  const [busy,setBusy]=useState(false),[err,setErr]=useState(""),[phDisabled,setPhDisabled]=useState(false);
  const fileRef=useRef(null);
  const rivers=useMemo(()=>[...new Set(RIVERS.map(r=>r.river))].sort(),[]);
  const inp={width:"100%",padding:"10px 12px",borderRadius:8,border:`1px solid ${C.line}`,background:C.bone,color:C.text,fontFamily:sans,fontSize:14};
  if(!signedIn) return (<div style={{display:"flex",alignItems:"center",gap:10,background:C.panel,border:`1px solid ${C.line}`,borderRadius:14,padding:12,marginBottom:14}}>
    <div style={{width:38,height:38,borderRadius:"50%",overflow:"hidden",border:`1px solid ${C.line}`,flexShrink:0}}><Crest size={38}/></div>
    <div style={{flex:1,fontSize:13.5,color:C.textDim}}>Sign in to share a catch, a technique, or a report.</div>
    <button onClick={onSignIn} style={{...btn,borderColor:C.brick,background:C.brick,color:C.bone}}>Sign in</button>
  </div>);
  const needsName=!me.user.displayName;
  const pickPhoto=e=>{ const f=e.target.files&&e.target.files[0]; if(!f) return; setErr("");
    const img=new Image(); const url=URL.createObjectURL(f);
    img.onload=()=>setPhoto({file:f,preview:url,w:img.naturalWidth,h:img.naturalHeight});
    img.onerror=()=>setErr("That image couldn't be read."); img.src=url; };
  const uploadPhoto=()=>cloudinaryUpload(photo.file).catch(e=>{ if(/configured|4\d\d/i.test(e.message||"")) setPhDisabled(true); throw e; });
  const submit=async()=>{ setErr("");
    if(needsName && !name.trim()){ setErr("Pick a display name first."); return; }
    if(!body.trim() && !photo){ setErr("Write something or add a photo."); return; }
    setBusy(true);
    try{ if(needsName) await onSetName(name.trim());
      let ph=null; if(photo) ph=await uploadPhoto();
      await onCreatePost({ body:body.trim(), river:river||null, photo:ph });
      setBody(""); setRiver(""); if(photo){ URL.revokeObjectURL(photo.preview); setPhoto(null); }
    }catch(e){ setErr(e&&e.info&&e.info.error==="username taken"?"That username is taken — try another.":(e.message&&!/^proxy /.test(e.message)?e.message:"Couldn't post — try again.")); }
    finally{ setBusy(false); } };
  return (<div style={{background:C.panel,border:`1px solid ${C.line}`,borderRadius:14,padding:14,marginBottom:16}}>
    {needsName && <input style={{...inp,marginBottom:8}} placeholder="Choose a display name (public)" value={name} onChange={e=>setName(e.target.value)} maxLength={40}/>}
    <textarea style={{...inp,minHeight:64,resize:"vertical"}} placeholder="Share a catch, a technique, a report…" value={body} onChange={e=>setBody(e.target.value)} maxLength={2000}/>
    {photo && <div style={{position:"relative",marginTop:10}}>
      <img src={photo.preview} alt="" style={{display:"block",width:"100%",height:"auto",borderRadius:10,border:`1px solid ${C.lineSoft}`}}/>
      <button onClick={()=>{ URL.revokeObjectURL(photo.preview); setPhoto(null); }} aria-label="Remove photo" style={{position:"absolute",top:8,right:8,background:"rgba(0,0,0,.6)",color:"#fff",border:"none",borderRadius:"50%",width:28,height:28,cursor:"pointer",fontSize:15}}>×</button>
    </div>}
    <input ref={fileRef} type="file" accept="image/*" onChange={pickPhoto} style={{display:"none"}}/>
    {err && <div style={{fontSize:12,color:C.brick,marginTop:9,lineHeight:1.4}}>{err}</div>}
    <div style={{display:"flex",gap:8,marginTop:11,flexWrap:"wrap",alignItems:"center"}}>
      <select value={river} onChange={e=>setRiver(e.target.value)} style={{...inp,width:"auto",padding:"8px 10px",fontSize:13}}>
        <option value="">Tag a river (optional)</option>
        {rivers.map(r=><option key={r} value={r}>{r}</option>)}
      </select>
      {!phDisabled && <button onClick={()=>fileRef.current&&fileRef.current.click()} style={{...btnBig,padding:"8px 12px"}}><Icon name="pin" size={15}/>{photo?"Change photo":"Photo"}</button>}
    </div>
    <div style={{marginTop:10}}>
      <button disabled={busy} onClick={submit} style={{...btnBig,background:C.pine,color:C.headText,borderColor:C.pine,opacity:busy?0.6:1}}><Icon name="plus" size={15}/>{busy?"Posting…":"Post"}</button>
    </div>
    <div style={{fontSize:11,color:C.textFaint,marginTop:9,lineHeight:1.5}}>Posts are public. Your exact GPS is never shared — tag a river if you want to add context.</div>
  </div>);
}
function NewsView({derived, savedRivers=[], stockNews=[], flowNews=[], newsUrl, onSaveUrl, personalized, me, premium=false, onUpgrade, posts=[], postsCursor, onLoadMore, onCreatePost, onDeletePost, onToggleLike, onReport, onBlock, onCommentDelta, onSetName, onSignIn, onOpenProfile}){
  const [openPanel,setOpenPanel]=useState(null); // "run" | "post" | null
  const [cat,setCat]=useState("All");
  const [url,setUrl]=useState(newsUrl||"");
  const [ext,setExt]=useState(null);
  const [extStatus,setExtStatus]=useState(newsUrl?"loading":"none");
  const [showCfg,setShowCfg]=useState(false);
  useEffect(()=>{
    if(!newsUrl){ setExtStatus("none"); setExt(null); return; }
    let live=true; setExtStatus("loading");
    fetch(newsUrl).then(r=>r.ok?r.json():Promise.reject()).then(d=>{ if(!live) return;
      const arr=Array.isArray(d)?d:(d.items||[]);
      setExt(arr.map((x,i)=>({id:"ext"+i,category:x.category||"Reports",title:x.title||"",body:x.summary||x.body||"",
        source:x.source||"",url:x.url||x.link||"",ts:x.published||x.date||"",relevance:60-i,external:true})));
      setExtStatus("ok");
    }).catch(()=>{ if(live){ setExt(null); setExtStatus("error"); } });
    return ()=>{ live=false; };
  },[newsUrl]);

  // Real, official stocking events as "Reports" news.
  const stockItems=(stockNews||[]).map((s,i)=>({
    id:s.id||"stock"+i, category:"Reports",
    title:`Stocking: ${s.species} in ${s.water}`,
    body:`${s.count?s.count.toLocaleString()+" ":""}${s.species.toLowerCase()} stocked in ${s.water}${s.year?` (${s.year})`:""}. Fresh fish can mean fast action in the weeks after — mind local regulations.`,
    relevance:20-i, external:true, source:"Ontario stocking data"}));
  // Live flow-trend from official Water Survey of Canada gauges.
  const titleCase=s=>String(s).toLowerCase().replace(/\b\w/g,c=>c.toUpperCase());
  const flowItems=(flowNews||[]).map((fl,i)=>{ const rising=fl.pct>0;
    return { id:"flow-"+fl.river.replace(/\s+/g,"_"), category:"Water",
      title:`Flow ${rising?"rising":"dropping"} on the ${fl.river}`,
      body:`The ${titleCase(fl.station)} gauge is ${rising?"up":"down"} ${Math.abs(fl.pct)}% over the last day (now ~${fl.discharge} m³/s). ${rising?"Expect higher, coloured water — fish the softer edges and seams.":"Dropping and clearing — it should be coming into shape."}`,
      relevance:24-i, external:true, source:"Water Survey of Canada" }; });
  const derivedAll=[...(ext||[]),...flowItems,...stockItems,...derived].sort((a,b)=>(b.relevance||0)-(a.relevance||0));
  // Real user posts (newest-first, real timestamps) sit above the auto-intel feed.
  // De-dupe defensively so no repeated news slips through (posts by id, derived
  // items by normalized title).
  // News about the user's saved rivers is pinned to the top of the feed.
  const savedKeys=savedRivers.map(n=>String(n).toLowerCase().replace(/\s+(river|creek)$/,"")).filter(k=>k.length>2);
  const aboutSaved=it=>it.saved||savedKeys.some(k=>`${it.river||""} ${it.title||""}`.toLowerCase().includes(k));
  const pinned=derivedAll.filter(aboutSaved).slice(0,5).map(it=>({...it,kind:"derived",savedPin:true}));
  const pinnedIds=new Set(pinned.map(it=>it.id));
  const seenFeed=new Set();
  const all=[...pinned,...mergeFeed(posts,derivedAll.filter(it=>!pinnedIds.has(it.id)))].filter(it=>{
    const key=it.kind==="post"?("p:"+it.id):("d:"+String(it.title||"").toLowerCase().trim());
    if(seenFeed.has(key)) return false; seenFeed.add(key); return true;
  });
  const signedIn=!!(me&&me.user);
  const cats=signedIn?["All","Following","Posts","Weather","Water","Window"]:["All","Posts","Weather","Water","Window"];
  const match=it=>{ if(cat==="All") return true;
    if(cat==="Posts") return it.kind==="post";
    return it.kind!=="post"&&it.category===cat; };
  const shown=all.filter(match);
  // "Following" pulls a separate followed-only feed on demand.
  const [followFeed,setFollowFeed]=useState(null);
  useEffect(()=>{ if(cat!=="Following"||!signedIn){ return; } let live=true; setFollowFeed(null);
    proxyJSON("/posts?following=1").then(d=>{ if(live) setFollowFeed(d.posts||[]); }).catch(()=>{ if(live) setFollowFeed([]); });
    return ()=>{live=false;}; },[cat,signedIn]);
  const inp={width:"100%",padding:"9px 11px",borderRadius:6,border:`1px solid ${C.line}`,background:C.bone,color:C.text,fontFamily:sans,fontSize:12.5};
  const postProps={me,onToggleLike,onDelete:onDeletePost,onReport,onBlock,onCommentDelta,onSetName,onSignIn,onOpenProfile};

  return (<div>
    <SectionTitle t="The Feed"/>
    {(()=>{ const tab=(key,icon,label)=>{ const on=openPanel===key;
        return (<button onClick={()=>setOpenPanel(on?null:key)} aria-expanded={on} style={{flex:1,display:"inline-flex",alignItems:"center",justifyContent:"center",gap:7,padding:"11px 10px",borderRadius:10,cursor:"pointer",
          fontFamily:sans,fontSize:13.5,fontWeight:700,border:`1px solid ${on?C.pine:C.line}`,background:on?C.pine:C.panel,color:on?C.headText:C.pine}}><Icon name={icon} size={16}/>{label}</button>); };
      return (<div style={{display:"flex",gap:8,marginBottom:14}}>{tab("run","rivers","Run tracker")}{tab("post","plus","Post")}</div>); })()}
    {openPanel==="run" && <RunTracker premium={premium} signedIn={!!(me&&me.user)} onUpgrade={onUpgrade}/>}
    {openPanel==="post" && <Composer me={me} onCreatePost={async(f)=>{ const r=await onCreatePost(f); setOpenPanel(null); return r; }} onSetName={onSetName} onSignIn={onSignIn}/>}
    <div style={{display:"flex",gap:6,flexWrap:"wrap",marginBottom:14}}>
      {cats.map(x=><span key={x} className={"seg"+(cat===x?" on":"")} onClick={()=>setCat(x)}>{x}</span>)}
    </div>
    {cat==="Following"
      ? (followFeed===null ? <div style={{fontSize:13,color:C.textFaint,marginBottom:12}}>Loading…</div>
         : followFeed.length===0 ? <div style={{fontSize:13,color:C.textDim,lineHeight:1.5,marginBottom:12}}>You're not following anyone yet, or they haven't posted. Tap an angler's name to view their profile and follow them.</div>
         : followFeed.map(p=><PostCard key={p.id} p={p} {...postProps}/>))
      : shown.length===0
        ? <div style={{fontSize:13,color:C.textDim,lineHeight:1.5,marginBottom:12}}>Nothing in this category right now. Conditions are quiet — try “All”.</div>
        : shown.map(it=> it.kind==="post"
            ? <PostCard key={it.id} p={it} {...postProps}/>
            : <FeedCard key={it.id} it={it}/>)}
    {cat!=="Following" && postsCursor && <LoadMoreSentinel onLoadMore={onLoadMore}/>}
  </div>);
}
// Instagram-style feed: when the end of the list scrolls near, pull the next
// page automatically. The button stays as a fallback for old browsers.
function LoadMoreSentinel({onLoadMore}){
  const ref=useRef(null); const [busy,setBusy]=useState(false);
  const fire=useCallback(async()=>{ if(busy) return; setBusy(true); try{ await onLoadMore(); } finally { setBusy(false); } },[busy,onLoadMore]);
  useEffect(()=>{
    const el=ref.current; if(!el||typeof IntersectionObserver==="undefined") return;
    const io=new IntersectionObserver(es=>{ if(es.some(e=>e.isIntersecting)) fire(); },{rootMargin:"600px 0px"});
    io.observe(el); return ()=>io.disconnect();
  },[fire]);
  return (<div ref={ref} style={{padding:"14px 0 18px",textAlign:"center"}}>
    {busy ? <span style={{fontFamily:sans,fontSize:12.5,color:C.textFaint}}>Loading more posts…</span>
      : typeof IntersectionObserver==="undefined" && <button onClick={fire} style={{...btn,borderColor:C.line,color:C.pine,width:"100%",padding:"10px"}}>Load more posts</button>}
  </div>);
}

/* First-visit "Add to Home Screen" banner. Android/Chrome fires the native
   prompt; iOS Safari gets step-by-step instructions (no native prompt exists). */
// First-time guide, shown once per device after sign-in: save a river, get the
// app on your phone, turn on alerts. Phones get install steps for their own
// browser; desktops get "email me the link" for their phone.
const isPhoneUA=()=>typeof navigator!=="undefined"&&/iphone|ipod|android.+mobile|android/i.test(navigator.userAgent);
const isIOSSafari=()=>isIOSDevice()&&/safari/i.test(navigator.userAgent)&&!/crios|fxios|edgios|gsa\//i.test(navigator.userAgent);
const ShareGlyph=()=>(<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{verticalAlign:"-3px"}}><path d="M12 3v12M8 7l4-4 4 4"/><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/></svg>);
function FirstRunTour({onDone}){
  useScrollLock();
  const phone=isPhoneUA(), standalone=isStandalonePWA();
  const canPush=pushSupported()&&typeof Notification!=="undefined"&&Notification.permission==="default"&&(!isIOSDevice()||standalone);
  const steps=["save"]; if(!standalone) steps.push(phone?"install":"phone"); if(canPush) steps.push("alerts");
  const [i,setI]=useState(0), [note,setNote]=useState(""), [busy,setBusy]=useState(false), [canPrompt,setCanPrompt]=useState(!!_deferredInstall);
  useEffect(()=>{ const h=()=>setCanPrompt(true); window.addEventListener("mk-installable",h); return ()=>window.removeEventListener("mk-installable",h); },[]);
  const step=steps[i], last=i===steps.length-1;
  const finish=()=>{ try{ localStorage.setItem("mkTour","1"); localStorage.setItem("mkInstallDismiss","1"); }catch{} logEvent("tour_done",null,{steps:steps.join(",")}); onDone(); };
  const next=()=>{ setNote(""); last?finish():setI(i+1); };
  const install=async()=>{ if(!_deferredInstall) return; try{ _deferredInstall.prompt(); const c=await _deferredInstall.userChoice; if(c&&c.outcome==="accepted"){ setNote("Installed. Open it from your home screen."); logEvent("install",null,{via:"tour"}); } }catch{} _deferredInstall=null; setCanPrompt(false); };
  const emailLink=async()=>{ setBusy(true); try{ await proxyJSON("/me/send-app-link",{method:"POST"}); setNote("Sent. Open the email on your phone."); }catch{ setNote("Couldn't send just now. Open muddyyorkfishing.ca on your phone instead."); } finally{ setBusy(false); } };
  const alerts=async()=>{ setBusy(true); try{ await enablePush(); setNote("Alerts are on."); logEvent("push_on",null,{via:"tour"}); setTimeout(next,700); }catch(e){ setNote(e&&e.message==="denied"?"Alerts are blocked in your settings. You can turn them on later in Profile.":"Couldn't turn on alerts here. Try again from Profile."); } finally{ setBusy(false); } };
  const big={fontFamily:serif,fontSize:21,fontWeight:700,color:C.pine,lineHeight:1.2};
  const p={fontSize:14.5,color:C.text,lineHeight:1.55,marginTop:8};
  const tip={marginTop:12,padding:"10px 12px",background:C.bone,border:`1px solid ${C.lineSoft}`,borderRadius:10,fontSize:13.5,lineHeight:1.55,color:C.text};
  return (<div style={{...sheetOverlay,zIndex:7000,alignItems:"center",padding:16}}>
    <div role="dialog" aria-modal="true" aria-label="Getting started" style={{width:"100%",maxWidth:420,background:C.panel,borderRadius:16,padding:"20px 20px 16px",boxShadow:"0 20px 60px rgba(0,0,0,.35)"}}>
      <div style={{display:"flex",gap:6,marginBottom:14}}>{steps.map((_,k)=><span key={k} style={{flex:1,height:4,borderRadius:4,background:k<=i?C.brass:C.lineSoft}}/>)}</div>
      {step==="save" && (<>
        <div style={big}>Save the rivers you fish</div>
        <div style={p}>Tap the star next to any river. We'll send one heads-up when it turns prime, and your saved rivers are always in Profile.</div>
        <div style={{...tip,display:"flex",alignItems:"center",gap:10}}>
          <span style={{fontFamily:serif,fontSize:16,fontWeight:700,color:C.pine,flex:1}}>Credit River</span>
          <svg width="24" height="24" viewBox="0 0 24 24" fill={C.brass} stroke={C.brass} strokeWidth="1.9" strokeLinejoin="round" dangerouslySetInnerHTML={{__html:iconPath("save")}}/>
          <span style={{fontSize:12.5,color:C.textDim}}>Saved</span>
        </div>
      </>)}
      {step==="install" && (<>
        <div style={big}>Put it on your home screen</div>
        <div style={p}>It opens full screen like an app, loads faster, and can send river alerts. No app store needed.</div>
        {isIOSSafari() ? (<div style={tip}>1. Tap <b>Share</b> <ShareGlyph/> at the bottom of Safari.<br/>2. Scroll and tap <b>Add to Home Screen</b>.<br/>3. Tap <b>Add</b>.</div>)
         : isIOSDevice() ? (<div style={tip}>On iPhone, apps are added from <b>Safari</b>. Open <b>muddyyorkfishing.ca</b> in Safari, tap Share <ShareGlyph/>, then <b>Add to Home Screen</b>.</div>)
         : canPrompt ? (<button onClick={install} style={{...btnBig,width:"100%",justifyContent:"center",marginTop:12,background:C.pine,borderColor:C.pine,color:C.headText}}>Install the app</button>)
         : (<div style={tip}>Tap the browser menu <b>⋮</b>, then <b>Install app</b> or <b>Add to Home screen</b>.</div>)}
      </>)}
      {step==="phone" && (<>
        <div style={big}>Take it on the water</div>
        <div style={p}>Muddy York works best on your phone, beside the river. Open <b>muddyyorkfishing.ca</b> on your phone and add it to your home screen. Sign in with this account and your saved rivers come with you.</div>
        <button disabled={busy} onClick={emailLink} style={{...btnBig,width:"100%",justifyContent:"center",marginTop:12,background:C.pine,borderColor:C.pine,color:C.headText,opacity:busy?0.6:1}}>Email me the link</button>
      </>)}
      {step==="alerts" && (<>
        <div style={big}>Get alerts when your rivers turn prime</div>
        <div style={p}>One notification when a saved river lines up, and a quick question the morning after a trip. Never a flood.</div>
        <button disabled={busy} onClick={alerts} style={{...btnBig,width:"100%",justifyContent:"center",marginTop:12,background:C.pine,borderColor:C.pine,color:C.headText,opacity:busy?0.6:1}}>Turn on alerts</button>
      </>)}
      {note && <div role="status" style={{fontSize:13,color:C.pine,fontWeight:600,marginTop:10,lineHeight:1.45}}>{note}</div>}
      <div style={{display:"flex",alignItems:"center",gap:8,marginTop:18}}>
        <button onClick={finish} style={{background:"none",border:"none",color:C.textDim,fontFamily:sans,fontSize:13,cursor:"pointer",padding:"8px 4px"}}>Skip</button>
        <span style={{flex:1}}/>
        {i>0 && <button onClick={()=>{ setNote(""); setI(i-1); }} style={{...btn,borderColor:C.line,color:C.textDim}}>Back</button>}
        <button onClick={next} style={{...btn,borderColor:C.brick,background:C.brick,color:"#fff",padding:"9px 18px"}}>{last?"Done":"Next"}</button>
      </div>
    </div>
  </div>);
}
// The first time the installed app opens, ask once (one tap) for alerts.
function PushAsk({onDone}){
  const [busy,setBusy]=useState(false), [note,setNote]=useState("");
  const close=()=>{ try{ localStorage.setItem("mkPushAsked","1"); }catch{} onDone(); };
  const on=async()=>{ setBusy(true); try{ await enablePush(); logEvent("push_on",null,{via:"installed"}); close(); }catch(e){ setNote(e&&e.message==="denied"?"Alerts are blocked in settings. You can change that any time.":"Couldn't turn on alerts. Try again from Profile."); } finally{ setBusy(false); } };
  return (<div style={{position:"fixed",left:12,right:12,bottom:"calc(70px + env(safe-area-inset-bottom))",zIndex:4100,maxWidth:440,margin:"0 auto",background:C.ink2,border:`1.5px solid ${C.brass}`,borderRadius:14,padding:"14px 15px",boxShadow:"0 10px 34px rgba(0,0,0,.4)"}}>
    <div style={{fontFamily:serif,fontSize:16,fontWeight:700,color:C.bone}}>Turn on river alerts?</div>
    <div style={{fontSize:13,color:C.headDim,lineHeight:1.5,marginTop:4}}>One heads-up when a saved river turns prime, and a quick trip question the morning after. Nothing else.</div>
    {note && <div style={{fontSize:12.5,color:C.bone,marginTop:6}}>{note}</div>}
    <div style={{display:"flex",gap:8,marginTop:10}}>
      <button disabled={busy} onClick={on} style={{...btn,flex:1,background:C.brass,borderColor:C.brass,color:"#2f2507",fontWeight:800}}>Turn on alerts</button>
      <button onClick={close} style={{...btn,borderColor:"rgba(239,233,219,.35)",color:C.bone}}>Not now</button>
    </div>
  </div>);
}
function InstallPrompt(){
  const [show,setShow]=useState(false);
  const [ios,setIos]=useState(isIOSDevice());
  const [canPrompt,setCanPrompt]=useState(!!_deferredInstall);
  // Always-on: let the drawer's "Install app" item force the prompt open, even
  // after it's been auto-dismissed.
  useEffect(()=>{
    const onOpen=()=>{ setIos(isIOSDevice()); setShow(true); };
    window.addEventListener("mk-open-install",onOpen);
    return ()=>window.removeEventListener("mk-open-install",onOpen);
  },[]);
  // First-visit auto prompt (skipped once installed or dismissed).
  useEffect(()=>{
    if(isStandalonePWA()) return;                                  // already installed
    try{ if(localStorage.getItem("mkTour")!=="1") return; }catch{}   // the first-run guide covers it
    try{ if(localStorage.getItem("mkInstalled")==="1") return; }catch{}
    try{ if(localStorage.getItem("mkInstallDismiss")==="1") return; }catch{}
    const onInstallable=()=>setCanPrompt(true);
    window.addEventListener("mk-installable",onInstallable);
    // Show once the visitor has had a moment with the app.
    const t=setTimeout(()=>{ if(isIOSDevice() || _deferredInstall) setShow(true); },3500);
    return ()=>{ clearTimeout(t); window.removeEventListener("mk-installable",onInstallable); };
  },[]);
  const dismiss=()=>{ setShow(false); try{localStorage.setItem("mkInstallDismiss","1");}catch{} };
  const install=async()=>{
    if(!_deferredInstall) return;
    try{ _deferredInstall.prompt(); await _deferredInstall.userChoice; }catch{}
    _deferredInstall=null; dismiss();
  };
  if(!show) return null;
  return (<div style={{position:"fixed",left:12,right:12,bottom:"calc(64px + env(safe-area-inset-bottom))",zIndex:4000,
    background:C.ink2,border:`1.5px solid ${C.brass}`,borderRadius:14,boxShadow:"0 10px 34px rgba(0,0,0,.4)",padding:"14px 15px",
    display:"flex",gap:12,alignItems:"flex-start",maxWidth:460,margin:"0 auto"}}>
    <img src="icons/crest.png" alt="" width={40} height={40} style={{borderRadius:9,flexShrink:0}}/>
    <div style={{flex:1,minWidth:0}}>
      <div style={{fontFamily:serif,fontSize:15,fontWeight:700,color:C.bone,marginBottom:3}}>Add Muddy York to your home screen</div>
      {ios ? (
        <div style={{fontSize:12.5,color:C.headDim,lineHeight:1.5}}>
          Tap the <b style={{color:C.bone}}>Share</b> icon <span style={{fontFamily:sans}}>⬆️</span> in Safari, then <b style={{color:C.bone}}>Add to Home Screen</b> — it opens full-screen like an app, no App Store needed.
        </div>
      ) : (
        <>
          <div style={{fontSize:12.5,color:C.headDim,lineHeight:1.5,marginBottom:10}}>Install it for one-tap access and a full-screen, app-like experience.</div>
          <button onClick={install} style={{fontFamily:sans,fontSize:12.5,fontWeight:700,letterSpacing:0.3,padding:"8px 16px",borderRadius:8,cursor:"pointer",background:C.brass,border:"none",color:C.pine}}>Add to Home Screen</button>
        </>
      )}
    </div>
    <button onClick={dismiss} aria-label="Dismiss" style={{background:"none",border:"none",cursor:"pointer",color:C.headDim,fontSize:20,lineHeight:1,padding:2,flexShrink:0}}>×</button>
  </div>);
}

export default function App(){
  const [now,setNow]=useState(new Date());
  const [wx,setWx]=useState({});                 // id -> parsed station
  const [status,setStatus]=useState("loading");  // loading | live | fallback
  const [updated,setUpdated]=useState(null);
  const [manual,setManual]=useState(false);      // planning / what-if override
  const [mMonth,setMMonth]=useState(new Date().getMonth());
  const [mTemp,setMTemp]=useState(15);
  const [mFlow,setMFlow]=useState("Normal");
  const [mDays,setMDays]=useState(4);
  const [tab,setTab]=useState("rivers");
  useEffect(()=>{ logEvent("screen",tab); },[tab]);
  const [drawerOpen,setDrawerOpen]=useState(false);
  const [riversView,setRiversView]=useState("list");
  const [radiusOpen,setRadiusOpen]=useState(false);
  const [methodOpen,setMethodOpen]=useState(false);
  const [helpOpen,setHelpOpen]=useState(false);
  const [boardOpen,setBoardOpen]=useState(false);
  const [adminOpen,setAdminOpen]=useState(false);
  const [notes,setNotes]=useState([]);
  const [me,setMe]=useState(null);
  const [bootReady,setBootReady]=useState(false); // hold the brand splash for a beat on every open
  const [bootSlow,setBootSlow]=useState(false);   // show a "waking the server" note during a cold start
  const [regs,setRegs]=useState(null);            // official Ontario regs per section (synced from ontario.ca by the backend)
  const [zoneB,setZoneB]=useState({});            // zone-wide bundles for scouted spots, by zone number
  const [regDetail,setRegDetail]=useState(null);  // reach whose in-app regulation sheet is open
  useEffect(()=>{ const h=(e)=>setRegDetail(e.detail&&e.detail.sec); window.addEventListener("mk-reg",h); return ()=>window.removeEventListener("mk-reg",h); },[]);
  const [checkoutPlan,setCheckoutPlan]=useState(null);   // plan string when embedded checkout is open
  const [resetToken,setResetToken]=useState(()=>{ try{ return new URLSearchParams(window.location.search).get("reset"); }catch{ return null; } });
  const [flash,setFlash]=useState("");
  const [catchActivity,setCatchActivity]=useState({});
  const [trending,setTrending]=useState({});
  const [stockNews,setStockNews]=useState([]);
  const [flowNewsItems,setFlowNewsItems]=useState([]);
  const [noteSync,setNoteSync]=useState("off");   // off | syncing | synced
  const [posts,setPosts]=useState([]);            // server social posts (newest first)
  const [postsCursor,setPostsCursor]=useState(null);
  const [postsLoaded,setPostsLoaded]=useState(false);
  const [notifs,setNotifs]=useState({notifications:[],unread:0});
  const [notifOpen,setNotifOpen]=useState(false);
  const [profileId,setProfileId]=useState(null);
  const signedInRef=useRef(false);
  const noteSinceRef=useRef(null), noteSyncedRef=useRef([]);
  const [providers,setProviders]=useState({google:true,apple:false});
  const gateArmedRef=useRef(false);
  const refreshMe=useCallback(async()=>{ if(!API_BASE) return; try{ const m=await proxyJSON("/auth/me"); setMe(m); dbSet("me:last",m);
    if(m&&m.user){ try{ localStorage.setItem("mkMember","1"); if(m.isAdmin) localStorage.setItem("mkNoTrack","1"); }catch{} } }catch{ setMe(prev=>prev&&prev.user?prev:{user:null,entitlement:"free"}); } },[]);
  useEffect(()=>{ if(API_BASE) proxyJSON("/auth/providers").then(setProviders).catch(()=>{}); },[]);
  const isPremium = !API_BASE || isPremiumMe(me);
  // A free user tapping a locked feature goes straight to the subscription page;
  // a signed-out user (edge case) gets the account/sign-in screen.
  const openUpgrade=useCallback(()=>setCheckoutPlan("annual"),[]);
  const openCheckout=useCallback((plan="annual")=>setCheckoutPlan(plan),[]);
  // Mandatory sign-in gate: arm while signed out, so that once the user signs in
  // (here or via OAuth redirect) we show the subscription option once. They can
  // cancel it and continue on the free plan.
  useEffect(()=>{ if(API_BASE && me && !me.user) gateArmedRef.current=true; },[me&&!!(me&&me.user)]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(()=>{
    if(!(API_BASE && me && me.user)) return;
    let armed=gateArmedRef.current;
    try{ if(sessionStorage.getItem("mkGate")==="1"){ armed=true; sessionStorage.removeItem("mkGate"); } }catch{}
    // OAuth returns with ?signedin=1 (sessionStorage doesn't survive the round-trip).
    try{ const sp=new URLSearchParams(window.location.search);
      if(sp.get("joined")){ gaEvent("sign_up",{method:sp.get("joined")==="apple"?"apple":"google"}); sp.delete("joined"); }
      if(sp.get("signedin")==="1"){ armed=true; sp.delete("signedin"); const q=sp.toString();
        window.history.replaceState({},"",window.location.pathname+(q?"?"+q:"")); } }catch{}
    gateArmedRef.current=false;
    if(armed && !isPremiumMe(me)) openCheckout("annual");
  },[me&&me.user&&me.user.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(()=>{ refreshMe(); },[refreshMe]);
  // Bulletproof sign-out: clear the server session AND the local optimistic cache,
  // then force the UI to signed-out even if the network call fails.
  const signOut=useCallback(async()=>{
    try{ await proxyJSON("/auth/logout",{method:"POST"}); }catch{}
    try{ dbSet("me:last",{user:null,entitlement:"free"}); }catch{}
    try{ localStorage.removeItem("mkAttrSent"); }catch{}
    // Saved rivers belong to the account: clear this device's copy so the next
    // person to sign in here doesn't inherit (or upload) them.
    setSaved([]); try{ dbSet("saved",[]); dbSet("saved:synced",true); }catch{}
    setMe({user:null,entitlement:"free"}); setTab("rivers");
  },[]);
  // Link first-touch attribution + device to the account once signed in.
  useEffect(()=>{ if(API_BASE && me && me.user && me.user.id) sendAcquisitionOnce(me.user.id); },[me&&me.user&&me.user.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // Hold the splash while auth resolves — but NEVER flip a possibly-signed-in
  // user to the sign-in gate just because the backend is slow (a cold server can
  // take ~30s). Show a reassuring note after 8s; only a very long hard fallback
  // (30s) defaults to signed-out to avoid an infinite hang. The gate otherwise
  // appears only when /auth/me actually returns signed-out.
  useEffect(()=>{ if(!API_BASE) return;
    const t1=setTimeout(()=>setBootSlow(true),8000);
    const t2=setTimeout(()=>setMe(prev=>prev||{user:null,entitlement:"free"}),30000);
    return ()=>{ clearTimeout(t1); clearTimeout(t2); }; },[]);
  // Always show the brand splash for ~3s on open (even when auth resolves instantly
  // from cache), so first paint feels intentional rather than a flash.
  useEffect(()=>{ const t=setTimeout(()=>setBootReady(true),3000); return ()=>clearTimeout(t); },[]);
  // Returning from Stripe embedded checkout (return_url = /?checkout=complete).
  useEffect(()=>{
    const p=new URLSearchParams(window.location.search);
    if(p.get("checkout")==="complete"){
      setCheckoutPlan(null); refreshMe(); setFlash("Trial started — welcome aboard.");
      p.delete("checkout"); const q=p.toString();
      window.history.replaceState({},"",window.location.pathname+(q?"?"+q:""));
      setTimeout(()=>setFlash(""),6000);
    }
  },[refreshMe]);
  const [open,setOpen]=useState(null);
  const [userLoc,setUserLoc]=useState(null);        // {lat,lon} where you are
  const [userWx,setUserWx]=useState(null);          // weather where you are
  const [locStatus,setLocStatus]=useState("idle");  // idle|locating|on|denied|error|unsupported
  const [logCount,setLogCount]=useState(0);
  const [saved,setSaved]=useState([]);   // [{id,label,section,lat,lon,savedAt}]
  const [visits,setVisits]=useState([]); // logbook entries
  const [newsUrl,setNewsUrl]=useState("");
  const [sortBy,setSortBy]=useState("overall");     // overall|distance
  const [discovered,setDiscovered]=useState([]);    // sec-shaped auto spots (filtered to radiusM)
  const discoSuperRef=useRef({radius:0,list:[]});   // biggest fetched set, for instant shrink-to-radius
  const [discoStatus,setDiscoStatus]=useState("idle"); // idle|loading|done|error
  const [radiusM,setRadiusM]=useState(30000);
  const liveRef=useRef();

  const maybeLog=useCallback(async(map)=>{
    const last=await dbGet("log:lastTs"); const nowMs=Date.now();
    if(last && nowMs-last < 6*3600*1000) return;            // throttle: at most once / 6h
    const m=new Date().getMonth(), hr=new Date().getHours();
    const evs=RIVERS.map(s=>{ const w=map[s.id];
      const cond=w?{temp:modelStreamTemp(s,w.airMean),flow:w.flow,days:w.days,live:true}
                  :{temp:modelStreamTemp(s,CLIMO[m]),flow:"Normal",days:4,live:false};
      return evaluate(s,m,cond,new Date()); }).sort((a,b)=>b.opportunity-a.opportunity);
    const entry={ts:new Date().toISOString(),month:m,season:seasonOf(m),
      top:evs.slice(0,3).map(e=>({id:e.sec.id,river:e.sec.river,section:e.sec.section,opp:e.opportunity,target:e.target}))};
    const log=(await dbGet("log:entries"))||[]; log.push(entry); while(log.length>90) log.shift();
    await dbSet("log:entries",log); await dbSet("log:lastTs",nowMs); setLogCount(log.length);
  },[]);

  const loadWeather=useCallback(async()=>{
    setStatus(s=>s==="live"?"live":"loading");
    try{
      const res=await fetch(buildWeatherURL());
      if(!res.ok) throw new Error("net");
      const data=await res.json();
      const arr=Array.isArray(data)?data:[data];
      const map={};
      RIVERS.forEach((r,i)=>{ const p=arr[i]?parseStation(arr[i]):null; if(p) map[r.id]=p; });
      if(Object.keys(map).length===0) throw new Error("empty");
      const ts=new Date();
      setWx(prev=>({...prev,...map})); setStatus("live"); setUpdated(ts);
      dbSet("wx:last",{map,ts:ts.toISOString()});
      maybeLog(map);
    }catch(e){ setStatus(f=>f==="live"?"live":"fallback"); setUpdated(new Date()); }
  },[maybeLog]);
  liveRef.current=loadWeather;

  const fetchUserWx=useCallback(async(lat,lon)=>{
    try{ const u=`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}`
      +`&current=temperature_2m,precipitation,weather_code&timezone=America%2FToronto`;
      const r=await fetch(u); if(!r.ok) return; const d=await r.json();
      if(d&&d.current) setUserWx({air:d.current.temperature_2m,code:d.current.weather_code,precip:d.current.precipitation});
    }catch(e){}
  },[]);
  // Promise-based geolocation: resolves the fix (and updates state), or null on
  // denial/unsupported (surfaced via locStatus).
  const getPosition=useCallback(()=> new Promise((resolve)=>{
    if(!navigator.geolocation){ setLocStatus("unsupported"); resolve(null); return; }
    setLocStatus("locating");
    navigator.geolocation.getCurrentPosition(
      p=>{ const loc={lat:+p.coords.latitude.toFixed(4),lon:+p.coords.longitude.toFixed(4)};
        discoSuperRef.current={radius:0,list:[]}; // new fix: invalidate the cached radius superset
        setUserLoc(loc); setLocStatus("on"); dbSet("loc:last",loc); fetchUserWx(loc.lat,loc.lon); resolve(loc); },
      e=>{ setLocStatus(e&&e.code===1?"denied":"error"); resolve(null); },
      {enableHighAccuracy:false,timeout:10000,maximumAge:600000});
  }),[fetchUserWx]);
  const requestLocation=useCallback(()=>{ getPosition(); },[getPosition]);

  // Scouted spots' weather is kept on device like the curated rivers', so a
  // revisit shows every condition straight away, then refreshes in place.
  const refreshDiscoWx=useCallback(async(list)=>{
    if(!list||!list.length) return;
    const add=await fetchWxFor(list);
    if(!Object.keys(add).length) return;
    setWx(prev=>({...prev,...add}));
    dbSet("wxd:last",{map:add,ts:Date.now()});
  },[]);
  const discoListRef=useRef([]);
  useEffect(()=>{ discoListRef.current=discovered; },[discovered]);
  const discoverNearby=useCallback(async(r,locArg)=>{
    const loc=locArg||userLoc;
    if(!loc){ requestLocation(); return; }
    const want=r||radiusM;
    logEvent("discover",null,{radiusM:want});
    // Shrinking within an already-fetched set: filter locally, no network wait.
    const sup=discoSuperRef.current;
    if(want<=sup.radius && sup.list.length){
      const list=sup.list.filter(s=>haversineKm(loc.lat,loc.lon,s.lat,s.lon)*1000<=want);
      setDiscovered(list); setDiscoStatus("done");
      dbSet("discovered:last",{lat:loc.lat,lon:loc.lon,radius:want,list,ts:Date.now()});
      return;
    }
    setDiscovered([]); // drop stale spots from the previous radius immediately
    setDiscoStatus("loading");
    const out=await discoverSecs(loc, want);
    if(out==null){ setDiscoStatus("error"); return; }
    discoSuperRef.current={radius:want,list:out.list};
    setDiscovered(out.list);
    if(out.zoneB&&Object.keys(out.zoneB).length){ setZoneB(prev=>{ const n={...prev,...out.zoneB}; dbSet("zoneb:last",n); return n; }); }
    // Persist the scouted set so it survives reloads — until the next scout.
    dbSet("discovered:last",{lat:loc.lat,lon:loc.lon,radius:want,list:out.list,ts:Date.now()});
    await refreshDiscoWx(out.list);
    setDiscoStatus("done");
    enrichStream(out.list).then(by=>{ if(!by||!Object.keys(by).length) return;
      const merge=l=>l.map(x=>by[x.id]?{...x,...by[x.id],species:[...new Set([...by[x.id].surveyed,...(x.species||[])])]}:x);
      setDiscovered(prev=>{ const next=merge(prev); dbSet("discovered:last",{lat:loc.lat,lon:loc.lon,radius:want,list:next,ts:Date.now()}); return next; });
      discoSuperRef.current={...discoSuperRef.current,list:merge(discoSuperRef.current.list||[])};
    });
  },[userLoc,radiusM,requestLocation,refreshDiscoWx]);

  // The one Scout action: refresh location, then scout at the current radius.
  // Replaces the separate "use my location" step.
  // While scouting, the list and map make way for a "Scouting new rivers" panel;
  // it stays up at least a moment so a quick (cached) scout still reads as one.
  const [scouting,setScouting]=useState(false);
  const scout=useCallback(async(r)=>{
    if(!isPremium){ openUpgrade(); return; }
    setScouting(true); const t0=Date.now();
    try{
      const loc=await getPosition();
      if(loc) await discoverNearby(r||radiusM, loc); // denial/unsupported shows via locStatus
    } finally {
      const wait=1200-(Date.now()-t0); if(wait>0) await new Promise(res=>setTimeout(res,wait));
      setScouting(false);
    }
  },[isPremium,getPosition,discoverNearby,radiusM,openUpgrade]);
  const isScouting=scouting||discoStatus==="loading";

  useEffect(()=>{
    if(navigator.storage&&navigator.storage.persist) navigator.storage.persist().catch(()=>{});
    (async()=>{
      // Optimistic auth from cache so a returning signed-in user sees the app
      // instantly instead of waiting on a cold backend; refreshMe revalidates.
      if(API_BASE){ try{ const cm=await dbGet("me:last"); if(cm&&cm.user) setMe(prev=>prev||cm); }catch{} }
      const cached=await dbGet("wx:last");
      if(cached&&cached.map){ setWx(prev=>({...cached.map,...prev})); setUpdated(new Date(cached.ts)); }
      const rr=await dbGet("radius:last"); if(typeof rr==="number") setRadiusM(rr);
      const loc=await dbGet("loc:last"); if(loc){ setUserLoc(loc); setLocStatus("on"); fetchUserWx(loc.lat,loc.lon); }
      // Restore the last scouted spots so they persist until the next scout.
      const disc=await dbGet("discovered:last");
      if(disc&&Array.isArray(disc.list)) disc.list=disc.list.filter(isRiverSpot);
      if(disc&&Array.isArray(disc.list)&&disc.list.length){
        setDiscovered(disc.list); setDiscoStatus("done");
        discoSuperRef.current={radius:disc.radius||0,list:disc.list};
        const zb=await dbGet("zoneb:last"); if(zb&&typeof zb==="object") setZoneB(zb);
        const dw=await dbGet("wxd:last");
        if(dw&&dw.map) setWx(prev=>({...dw.map,...prev}));
        if(!dw||Date.now()-dw.ts>20*60*1000) refreshDiscoWx(disc.list);
      }
      const log=await dbGet("log:entries"); if(log) setLogCount(log.length);
      const sv=await dbGet("saved"); if(Array.isArray(sv)){ setSaved(sv);
        if(API_BASE && !(await dbGet("saved:synced"))){
          for(const s of sv){ if(s.habitat) proxyJSON("/saved-spots",{method:"POST",body:{ref:s.id,river:s.label,section:s.section,lat:s.lat,lon:s.lon,source:s.source||"verified",habitat:s.habitat,species:s.species||[],history:s.history??60}}).catch(()=>{}); }
          dbSet("saved:synced",true);
        }
      }
      const vs=await dbGet("visits"); if(Array.isArray(vs)) setVisits(vs);
      const nt=await dbGet("notes"); if(Array.isArray(nt)) setNotes(nt);
      const nsi=await dbGet("notesSince"); if(nsi) noteSinceRef.current=nsi;
      const nsy=await dbGet("notesSynced"); if(Array.isArray(nsy)) noteSyncedRef.current=nsy;
      if(API_BASE){ const rc=await dbGet("regs2:last"); if(rc&&rc.reaches) setRegs(rc); proxyJSON("/api/regs/reaches").then(r=>{ if(r&&r.reaches){ setRegs(r); dbSet("regs2:last",r); } }).catch(()=>{}); }
      if(API_BASE) proxyJSON("/api/reach-activity").then(d=>setCatchActivity(d.activity||{})).catch(()=>{});
      if(API_BASE) proxyJSON("/api/reach-trending").then(d=>setTrending(d.trending||{})).catch(()=>{});
      if(API_BASE) proxyJSON("/api/stocking-news").then(d=>setStockNews(Array.isArray(d.items)?d.items:[])).catch(()=>{});
      if(API_BASE) proxyJSON("/api/flow-news").then(d=>setFlowNewsItems(Array.isArray(d.items)?d.items:[])).catch(()=>{});
      const nu=await dbGet("newsEndpoint"); if(typeof nu==="string") setNewsUrl(nu);
    })();
    loadWeather();
    const t1=setInterval(()=>{ liveRef.current&&liveRef.current(); refreshDiscoWx(discoListRef.current); },30*60*1000);
    // Coming back to the app after a while refreshes conditions on its own.
    let lastLive=Date.now();
    const onVis=()=>{ if(document.visibilityState==="visible" && Date.now()-lastLive>10*60*1000){ lastLive=Date.now(); liveRef.current&&liveRef.current(); refreshDiscoWx(discoListRef.current); } };
    document.addEventListener("visibilitychange",onVis);
    const t2=setInterval(()=>setNow(new Date()),60*1000);
    return ()=>{clearInterval(t1);clearInterval(t2);document.removeEventListener("visibilitychange",onVis);};
  },[loadWeather,fetchUserWx,refreshDiscoWx]);

  const hasData = Object.keys(wx).length>0;
  const liveMode = !manual && status==="live";
  const cached = !manual && status!=="live" && hasData;
  const month = manual ? mMonth : now.getMonth();
  const hour  = now.getHours();
  const season= seasonOf(month);

  // per-section conditions resolver (uses cached weather when offline)
  const condFor=useCallback((sec,fresh)=>{
    if(manual) return {temp:mTemp,flow:mFlow,days:mDays,live:false,cached:false,air:null,code:null};
    const w=fresh||wx[sec.id];
    if(w) return {temp:modelStreamTemp(sec,w.airMean),flow:w.flow,days:w.days,live:!!fresh||status==="live",cached:!fresh&&status!=="live",air:w.airNow,code:w.code,p48:w.p48,forecast:w.forecast,
      wind:w.wind,gust:w.gust,windDir:w.windDir,pressure:w.pressure,pressureTrend:w.pressureTrend,cloud:w.cloud,sunrise:w.sunrise,sunset:w.sunset};
    return {temp:modelStreamTemp(sec,CLIMO[month]),flow:"Normal",days:4,live:false,cached:false,air:CLIMO[month],code:null};
  },[manual,mTemp,mFlow,mDays,wx,status,month]);

  const distOf=useCallback(sec=>userLoc?haversineKm(userLoc.lat,userLoc.lon,sec.lat,sec.lon):null,[userLoc]);
  const isSaved=useCallback(id=>saved.some(s=>s.id===id),[saved]);
  // Saved rivers belong to the account: on sign-in, pull the server's list and
  // merge it with this device's (and upload anything only saved here).
  const meId=me&&me.user&&me.user.id;
  useEffect(()=>{ if(!(API_BASE&&meId)) return; let live=true;
    proxyJSON("/saved-spots").then(r=>{ if(!live) return; const server=(r&&r.spots)||[];
      setSaved(prev=>{
        const byId=new Map(prev.map(x=>[x.id,x]));
        server.forEach(sp=>{ if(!byId.has(sp.ref)) byId.set(sp.ref,{id:sp.ref,label:sp.river,section:sp.section,lat:sp.lat,lon:sp.lon,habitat:sp.habitat,species:sp.species,history:sp.history,source:sp.source,savedAt:sp.createdAt}); });
        const onServer=new Set(server.map(sp=>sp.ref));
        prev.filter(x=>!onServer.has(x.id)&&x.habitat).forEach(x=>proxyJSON("/saved-spots",{method:"POST",body:{ref:x.id,river:x.label,section:x.section,lat:x.lat,lon:x.lon,source:x.source||"verified",habitat:x.habitat,species:x.species,history:x.history}}).catch(()=>{}));
        const next=[...byId.values()]; dbSet("saved",next); return next; });
    }).catch(()=>{});
    return ()=>{ live=false; }; },[meId]);
  const toggleSave=useCallback((sec)=>{
    setSaved(prev=>{ const ex=prev.some(s=>s.id===sec.id);
      const rec={id:sec.id,label:sec.river,section:sec.section,lat:sec.lat,lon:sec.lon,
        habitat:sec.h,species:sec.species,history:sec.history,source:sec.source||"verified",savedAt:new Date().toISOString()};
      const next= ex? prev.filter(s=>s.id!==sec.id) : [...prev,rec];
      dbSet("saved",next);
      if(API_BASE){
        if(ex) proxyJSON(`/saved-spots/${encodeURIComponent(sec.id)}`,{method:"DELETE"}).catch(()=>{});
        else { proxyJSON("/saved-spots",{method:"POST",body:{ref:sec.id,river:sec.river,section:sec.section,lat:sec.lat,lon:sec.lon,source:rec.source,habitat:sec.h,species:sec.species,history:sec.history}}).catch(()=>{}); logEvent("save",sec.id); }
      }
      return next; });
  },[]);
  const addVisit=useCallback((entry)=>{
    setVisits(prev=>{ const next=[{...entry,id:"v"+Date.now()},...prev].slice(0,200); dbSet("visits",next); return next; });
  },[]);
  const removeVisit=useCallback((id)=>{ setVisits(prev=>{ const next=prev.filter(v=>v.id!==id); dbSet("visits",next); return next; }); },[]);
  const addNote=useCallback((fields)=>{ setNotes(prev=>{
    // Attribute a pinned note to the nearest reach (≤20 km) so it feeds the
    // per-reach intel that tunes recommendations.
    let ref=fields.ref||null;
    if(!ref && typeof fields.lat==="number" && typeof fields.lon==="number"){
      let best=null; RIVERS.forEach(s=>{ const d=haversineKm(fields.lat,fields.lon,s.lat,s.lon); if(!best||d<best.d) best={id:s.id,d}; });
      if(best && best.d<=20) ref=best.id;
    }
    const n=newNote({...fields,ref}); const next=[n,...prev].slice(0,300); dbSet("notes",next);
    if(API_BASE&&signedInRef.current){ setNoteSync("syncing");
      proxyJSON("/notes",{method:"POST",body:n}).then(()=>{ noteSyncedRef.current=[...noteSyncedRef.current,n.id]; dbSet("notesSynced",noteSyncedRef.current); setNoteSync("synced"); }).catch(()=>setNoteSync("off")); }
    return next; }); },[]);
  const removeNote=useCallback((id)=>{ setNotes(prev=>{ const next=prev.filter(n=>n.id!==id); dbSet("notes",next);
    if(API_BASE&&signedInRef.current){ setNoteSync("syncing");
      proxyJSON(`/notes/${encodeURIComponent(id)}`,{method:"DELETE"}).then(()=>setNoteSync("synced")).catch(()=>setNoteSync("off")); }
    return next; }); },[]);
  // Full reconcile with the server (pull-since, merge, push local-only). Runs on
  // sign-in and app open; local-first and network-failure tolerant.
  const runNoteSync=useCallback(async()=>{
    if(!API_BASE||!(me&&me.user)) return;
    setNoteSync("syncing");
    const local=(await dbGet("notes"))||[];
    const api={ pull:(since)=>proxyJSON("/notes"+(since?`?since=${encodeURIComponent(since)}`:"")),
                push:(n)=>proxyJSON("/notes",{method:"POST",body:n}) };
    const { notes, since, syncedIds }=await syncNotes({ local, since:noteSinceRef.current, syncedIds:noteSyncedRef.current, api });
    noteSinceRef.current=since; noteSyncedRef.current=syncedIds;
    dbSet("notes",notes); dbSet("notesSince",since); dbSet("notesSynced",syncedIds);
    setNotes(notes); setNoteSync("synced");
  },[me]);
  useEffect(()=>{ signedInRef.current=!!(me&&me.user); if(API_BASE&&me&&me.user) runNoteSync(); },[me&&me.user&&me.user.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- Social feed (Phase C slice 1) ----
  const postsBusy=useRef(null);
  const loadPosts=useCallback(async(cursor)=>{
    if(!API_BASE) return;
    if(cursor && postsBusy.current===cursor) return; // same page already on its way
    postsBusy.current=cursor||null;
    try{ const { posts:pg=[], nextBefore }=await proxyJSON("/posts"+(cursor?`?before=${encodeURIComponent(cursor)}`:""));
      setPosts(prev=>{ if(!cursor) return pg; const have=new Set(prev.map(x=>x.id)); return [...prev,...pg.filter(x=>!have.has(x.id))]; });
      setPostsCursor(nextBefore); setPostsLoaded(true);
    }catch{ setPostsLoaded(true); }
    finally{ if(postsBusy.current===(cursor||null)) postsBusy.current=null; }
  },[]);
  useEffect(()=>{ if(API_BASE) loadPosts(); },[loadPosts]);
  // Re-shape likedByMe when auth changes (a fresh sign-in should reflect my likes).
  useEffect(()=>{ if(API_BASE&&postsLoaded) loadPosts(); },[me&&me.user&&me.user.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const createPost=useCallback(async(fields)=>{ // {body,river,photo:{url,w,h}?}
    const body={ body:fields.body||"", river:fields.river||null };
    if(fields.photo){ body.photoUrl=fields.photo.url; body.photoW=fields.photo.w; body.photoH=fields.photo.h; }
    const { post }=await proxyJSON("/posts",{method:"POST",body});
    setPosts(prev=>[post,...prev]); return post;
  },[]);
  const deletePost=useCallback(async(id)=>{ setPosts(prev=>prev.filter(p=>p.id!==id));
    try{ await proxyJSON(`/posts/${encodeURIComponent(id)}`,{method:"DELETE"}); }catch{} },[]);
  const toggleLike=useCallback(async(id,liked)=>{
    setPosts(prev=>prev.map(p=>p.id===id?{...p,likedByMe:!liked,likeCount:p.likeCount+(liked?-1:1)}:p));
    try{ const r=await proxyJSON(`/posts/${encodeURIComponent(id)}/like`,{method:liked?"DELETE":"POST"});
      setPosts(prev=>prev.map(p=>p.id===id?{...p,likedByMe:r.likedByMe,likeCount:r.likeCount}:p));
    }catch{ setPosts(prev=>prev.map(p=>p.id===id?{...p,likedByMe:liked,likeCount:p.likeCount+(liked?1:-1)}:p)); } },[]);
  const reportPost=useCallback(async(id,reason)=>{ try{ await proxyJSON(`/posts/${encodeURIComponent(id)}/report`,{method:"POST",body:{reason:reason||""}}); }catch{} },[]);
  const blockAuthor=useCallback(async(authorId)=>{ setPosts(prev=>applyBlocks(prev,[authorId]));
    try{ await proxyJSON(`/users/${encodeURIComponent(authorId)}/block`,{method:"POST"}); }catch{} },[]);
  const bumpComments=useCallback((id,delta)=>{ setPosts(prev=>prev.map(p=>p.id===id?{...p,commentCount:Math.max(0,(p.commentCount||0)+delta)}:p)); },[]);
  const setDisplayName=useCallback(async(name)=>{ const { user }=await proxyJSON("/me",{method:"PATCH",body:{displayName:name}});
    setMe(prev=>prev?{...prev,user:{...prev.user,...user}}:prev); return user; },[]);
  // ---- Notifications (likes/comments on your posts) ----
  const loadNotifs=useCallback(async()=>{ if(!API_BASE||!(me&&me.user)) return; try{ setNotifs(await proxyJSON("/notifications")); }catch{} },[me]);
  useEffect(()=>{ if(!(API_BASE&&me&&me.user)) return; loadNotifs(); const id=setInterval(loadNotifs,60000); return ()=>clearInterval(id); },[me&&me.user&&me.user.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const openNotifs=useCallback(async()=>{ setNotifOpen(true); try{ await proxyJSON("/notifications/read",{method:"POST"}); setNotifs(n=>({...n,unread:0})); }catch{} },[]);
  const onSaveUrl=useCallback((u)=>{ setNewsUrl(u); dbSet("newsEndpoint",u); },[]);
  const nearest=useMemo(()=>{ if(!userLoc) return null; let best=null;
    RIVERS.forEach(s=>{ const d=haversineKm(userLoc.lat,userLoc.lon,s.lat,s.lon); if(!best||d<best.d) best={s,d}; });
    return best; },[userLoc]);

  // Scores and season tags move slowly, so re-rank every 15 minutes rather than
  // on every one-minute clock tick (re-ranking dozens of cards mid-scroll janks).
  const scoreSlot=Math.floor(now.getTime()/9e5);
  const scoreNow=useMemo(()=>new Date(),[scoreSlot]); // eslint-disable-line react-hooks/exhaustive-deps
  // Scouted spots join the official regs too: where no rule names the water,
  // the zone-wide seasons for its zone apply. Near the lake, lower tributary
  // stretches often have longer seasons, so those stay "Check regs".
  const regsAll=useMemo(()=>{
    const extra={};
    for(const s of discovered){
      const b=s.fmz!=null&&zoneB[s.fmz]; if(!b||s.regNamed) continue;
      const nearLake=nearGreatLakeKm(s.lat,s.lon)<12;
      extra[s.id]={...b,id:s.id,stretches:b.stretches.map(st=>({...st,review:nearLake,
        note:nearLake?"Stretches close to the lake often have longer seasons for trout and salmon. Confirm this spot in the zone's exceptions."
          :"No rule in the summary names this water, so the zone-wide seasons apply."}))};
    }
    if(!Object.keys(extra).length) return regs;
    return {...(regs||{}),reaches:{...extra,...((regs&&regs.reaches)||{})}};
  },[regs,discovered,zoneB]);
  const ranked=useMemo(()=>{
    const now=scoreNow;
    const nudge=(ref)=>catchNudge((catchActivity[ref]||{}).momentum);
    const reg=(s)=>regStatus(s,regsAll,now);
    const curated=RIVERS.map(s=>{ const ev={...evaluate(s,month,condFor(s),now),source:"verified",reg:reg(s)}; const n=nudge(s.id);
      return {...ev,opportunity:Math.min(100,ev.opportunity+n),confidence:Math.min(98,ev.confidence+Math.round(n/2))}; });
    const auto=discovered.map(s=>{ const ev={...evaluate(s,month,condFor(s),now),source:"auto",reg:reg(s)}; const n=nudge(s.id);
      return {...ev,confidence:Math.min(70,applySourcePenalty(ev.confidence,"auto")+Math.round(n/2)),opportunity:Math.min(100,ev.opportunity+n)}; });
    // Fishable water first: open now, then "check" (uncertain or partly open),
    // then closed (still shown, marked "Closed"); score breaks ties.
    const openRank=(e)=> !e.reg ? 1 : e.reg.state==="open" ? 2 : e.reg.state==="closed" ? 0 : 1;
    return [...curated,...auto].sort((a,b)=> (openRank(b)-openRank(a)) || (b.opportunity-a.opportunity) || String(a.sec.id).localeCompare(String(b.sec.id)));
  },[month,scoreNow,condFor,discovered,catchActivity,regsAll]);
  const feed=useMemo(()=>buildFeed(ranked,userLoc,saved.map(s=>s.id),now),[ranked,userLoc,saved,now]);
  // Official stream data (cold-water index, surveyed species) for the built-in
  // rivers, and members' river totals. Both change slowly, so they're cached.
  const [streamInfo,setStreamInfo]=useState({});
  const [riverReports,setRiverReports]=useState({});
  useEffect(()=>{ if(!API_BASE) return; let live=true;
    (async()=>{
      const c=await dbGet("stream:v1"); if(c&&c.map&&live) setStreamInfo(c.map);
      if(!c||Date.now()-c.ts>30*864e5||Object.keys(c.map||{}).length<RIVERS.length*0.8){
        try{ const d=await proxyJSON("/api/stream-info",{method:"POST",body:{points:RIVERS.map(r=>({lat:r.lat,lon:r.lon,name:r.river}))}});
          const map={}; (d.points||[]).forEach((p,i)=>{ if(p) map[RIVERS[i].id]={thermal:p.thermal,surveyed:surveyedTroutSalmon(p.species,{nearGreatLakeKm:nearGreatLakeKm(RIVERS[i].lat,RIVERS[i].lon)})}; });
          if(live&&Object.keys(map).length){ setStreamInfo(prev=>({...prev,...map})); dbSet("stream:v1",{map,ts:Date.now()}); }
        }catch{}
      }
      proxyJSON("/api/river-reports").then(d=>{ if(live&&d&&d.byRef) setRiverReports(d.byRef); }).catch(()=>{});
    })();
    return ()=>{ live=false; };
  },[]);
  const intel=useMemo(()=>({streamInfo,riverReports}),[streamInfo,riverReports]);

  // Gift links (/?redeem=CODE): keep the code through sign-in, then redeem it.
  useEffect(()=>{ try{ const c=new URLSearchParams(location.search).get("redeem"); if(c) sessionStorage.setItem("mkRedeem",c); }catch{} },[]);
  useEffect(()=>{ if(!API_BASE||!(me&&me.user)) return; let code=null; try{ code=sessionStorage.getItem("mkRedeem"); }catch{} if(!code) return;
    try{ sessionStorage.removeItem("mkRedeem"); history.replaceState({},"",location.pathname); }catch{}
    proxyJSON("/gift/redeem",{method:"POST",body:{code}}).then(()=>{ refreshMe(); setFlash("Gift redeemed. Your year of Muddy York starts now."); logEvent("gift_redeem"); })
      .catch(e=>setFlash((e&&e.info&&e.info.error)||"Couldn't redeem that gift code."))
      .finally(()=>setTimeout(()=>setFlash(""),7000));
  },[me&&me.user&&me.user.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Seasonal modes. The admin switches the ice season on; anglers then choose
  // Rivers or Ice fishing on the Rivers tab.
  const [iceSeason,setIceSeason]=useState(false);
  const [mode,setMode]=useState(()=>{ try{ return localStorage.getItem("mkMode")==="ice"?"ice":"rivers"; }catch{ return "rivers"; } });
  useEffect(()=>{ if(!API_BASE) return; proxyJSON("/api/season").then(d=>setIceSeason(!!(d&&d.ice))).catch(()=>{}); },[]);
  const setModeSaved=(m)=>{ setMode(m); try{ localStorage.setItem("mkMode",m); }catch{} logEvent("mode",m); };
  const iceMode=iceSeason&&mode==="ice";

  // First-run guide once per device, after sign-in and username; then, inside
  // the installed app, a one-tap alerts prompt.
  const [showTour,setShowTour]=useState(false), [showPushAsk,setShowPushAsk]=useState(false);
  const readyForTour=!!(me&&me.user&&me.user.displayName&&me.user.usernameChosen!==false&&!resetToken);
  useEffect(()=>{ if(!API_BASE||!readyForTour) return;
    let done=false; try{ done=localStorage.getItem("mkTour")==="1"; }catch{}
    if(!done){ const t=setTimeout(()=>setShowTour(true),900); return ()=>clearTimeout(t); }
    let asked=false; try{ asked=localStorage.getItem("mkPushAsked")==="1"; }catch{}
    if(!asked&&isStandalonePWA()&&pushSupported()&&typeof Notification!=="undefined"&&Notification.permission==="default"){ const t=setTimeout(()=>setShowPushAsk(true),2500); return ()=>clearTimeout(t); }
  },[readyForTour]);

  // The one trip we'd like to hear about (the last river someone tapped
  // Directions on, yesterday or the day before). The card shows once: it stays
  // up for this visit and isn't shown again on the next app open. The morning
  // reminder push opens /?report=<id>, which brings that trip back.
  const [pendingTrips,setPendingTrips]=useState([]);
  const signedInNow=!!(me&&me.user);
  useEffect(()=>{ if(!API_BASE||!signedInNow) { setPendingTrips([]); return; }
    let want=null; try{ want=new URLSearchParams(location.search).get("report"); }catch{}
    proxyJSON(`/trip-intents/pending${want?`?report=${encodeURIComponent(want)}`:""}`).then(d=>{ const list=d.pending||[];
      if(want){ try{ history.replaceState({},"",location.pathname); }catch{} setTab("rivers"); }
      list.forEach(t=>proxyJSON(`/trip-intents/${t.id}/shown`,{method:"POST"}).catch(()=>{}));
      setPendingTrips(list); }).catch(()=>{});
  },[signedInNow]); // eslint-disable-line react-hooks/exhaustive-deps
  const secForRef=useCallback((ref,river,section)=>RIVERS.find(r=>r.id===ref)||discovered.find(r=>r.id===ref)||{id:ref,river,section,species:[]},[discovered]);
  const dropTrip=useCallback((id,dismiss)=>{ if(dismiss) proxyJSON(`/trip-intents/${id}/dismiss`,{method:"POST"}).catch(()=>{});
    setTimeout(()=>setPendingTrips(l=>l.filter(x=>x.id!==id)),dismiss?0:2500); },[]);

  // Saved river tapped in Profile: open its full report, like a map tap. A
  // saved spot that isn't in today's list is scored on the spot.
  const [reportFor,setReportFor]=useState(null);
  // Open any stretch's full report, like a map tap. One that isn't in today's
  // list is scored on the spot, with its own live weather when we can get it.
  const openSec=useCallback(async(sec,via)=>{
    let ev=ranked.find(e=>e.sec.id===sec.id);
    if(!ev){
      let fresh=null;
      if(!manual&&!wx[sec.id]){ try{ const add=await fetchWxFor([sec]); if(add&&add[sec.id]){ fresh=add[sec.id]; setWx(p=>({...p,...add})); } }catch(e){} }
      try{ const now=new Date(); ev={...evaluate(sec,month,condFor(sec,fresh),now),source:sec.source,reg:regStatus(sec,regsAll,now)}; }catch(e){ return; }
    }
    logEvent("view_reach",sec.id,{via});
    setReportFor(ev);
  },[ranked,month,condFor,regsAll,manual,wx]);
  const openSavedReport=useCallback((s)=>{
    const sec=RIVERS.find(r=>r.id===s.id)||{id:s.id,river:s.label,section:s.section,lat:s.lat,lon:s.lon,h:s.habitat||{},species:s.species||[],history:s.history??60,
      region:"Saved",water:"",zone:"Check regs",report:0,reportAge:24,conf:60,note:"",source:s.source||"auto"};
    openSec(sec,"saved");
  },[openSec]);
  // River search (the magnifier by the bell). A river page on the website
  // sends people in with ?find=<river>; that search opens once they're signed
  // in and past checkout, so they land on that river's stretches.
  const [searchQ,setSearchQ]=useState(null); // null = closed
  useEffect(()=>{ try{ const sp=new URLSearchParams(location.search), f=(sp.get("find")||"").trim().slice(0,60);
    if(f){ localStorage.setItem("mkFind",JSON.stringify({q:f,at:Date.now()})); sp.delete("find"); const q=sp.toString();
      history.replaceState({},"",location.pathname+(q?"?"+q:"")); } }catch{} },[]);
  // "Subscribe" on a river page (/?subscribe): a signed-in free member goes
  // straight to checkout. Someone signed out signs up first, and checkout
  // follows on its own (the sign-in gate above).
  const subscribeDone=useRef(false);
  useEffect(()=>{
    if(subscribeDone.current||!(me&&me.user)) return;
    subscribeDone.current=true;
    let want=false; try{ const sp=new URLSearchParams(location.search); want=sp.has("subscribe"); if(want){ sp.delete("subscribe"); const q=sp.toString(); history.replaceState({},"",location.pathname+(q?"?"+q:"")); } }catch{}
    if(want&&!isPremiumMe(me)) openCheckout("annual");
  },[me&&me.user&&me.user.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const needName=!!(me&&me.user&&(!me.user.displayName||me.user.usernameChosen===false));
  useEffect(()=>{
    if(!(me&&me.user)||!bootReady||checkoutPlan||needName) return;
    let f=null; try{ f=JSON.parse(localStorage.getItem("mkFind")||"null"); localStorage.removeItem("mkFind"); }catch{}
    if(f&&f.q&&Date.now()-f.at<6*3600e3){ setTab("rivers"); setSearchQ(f.q); logEvent("search_from_page",f.q); }
  },[me&&me.user&&me.user.id,bootReady,checkoutPlan,needName]); // eslint-disable-line react-hooks/exhaustive-deps
  // A prime-conditions alert opens /?river=<id>: show that river's report.
  const riverLinkDone=useRef(false);
  useEffect(()=>{
    if(riverLinkDone.current) return;
    let want=null; try{ want=new URLSearchParams(location.search).get("river"); }catch{}
    if(!want){ riverLinkDone.current=true; return; }
    const s=saved.find(x=>x.id===want);
    // Wait for live conditions, so the report shows the real score.
    if(!s||!ranked.length||status!=="live") return;
    riverLinkDone.current=true;
    try{ history.replaceState({},"",location.pathname); }catch{}
    setTab("rivers"); openSavedReport(s);
  },[saved,ranked,status,openSavedReport]);
  // When a location is set, only show water within the chosen radius.
  const rankedNear=useMemo(()=> userLoc ? ranked.filter(e=>{ const d=distOf(e.sec); return d==null || d<=radiusM/1000; }) : ranked, [ranked,userLoc,radiusM,distOf]);
  const top3=rankedNear.slice(0,3), honourable=rankedNear.slice(3,6);
  const warmAny=ranked.some(r=>r.warmStress);

  const fmtTime=d=>d?d.toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"}):"—";
  const fmtDate=d=>d.toLocaleDateString([], {weekday:"short",month:"short",day:"numeric"});

  const tabBtn=(id,label)=>(<button onClick={()=>setTab(id)} style={{flex:1,padding:"11px 2px",background:"none",border:"none",cursor:"pointer",
    fontFamily:sans,fontSize:10,letterSpacing:0.3,textTransform:"uppercase",fontWeight:tab===id?700:500,color:tab===id?C.brass:C.headDim,
    borderBottom:tab===id?`2px solid ${C.brass}`:`2px solid transparent`}}>{label}</button>);

  const statusDot = status==="live"?C.brass:status==="loading"?C.brass:(hasData?C.bone:C.brick);
  const statusTxt = manual?"Planning mode"
    : status==="live"?"Live"
    : status==="loading"?(hasData?"Refreshing…":"Updating…")
    : hasData?"Last-known (offline)":"Offline · seasonal model";

  // Hold the brand splash until the 3s timer AND auth have both settled. It waits
  // out a slow/cold backend rather than showing the sign-in gate prematurely.
  if(API_BASE && (!bootReady || me===null)) return (
    <div style={{position:"fixed",inset:0,background:C.cyanDeep,display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",gap:14,padding:24,textAlign:"center"}}>
      <Avatar src="icons/crest.png" size={96}/>
      <div style={{fontFamily:serif,fontSize:20,fontWeight:700,color:"#EFE9DB"}}>Muddy York Fishing</div>
      {bootSlow && me===null && <div style={{fontFamily:sans,fontSize:12.5,color:"#B7C7B7",maxWidth:260,lineHeight:1.5,marginTop:2}}>Waking the server. One moment…</div>}
    </div>
  );

  return (<IntelContext.Provider value={intel}>
    <div style={{minHeight:"100vh",background:C.ink,color:C.text,fontFamily:sans}}>
      <style>{`
        *{box-sizing:border-box;}
        html,body{margin:0;padding:0;background:${C.ink};-webkit-text-size-adjust:100%;}
        #root{min-height:100vh;background:${C.ink} url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='140' height='140'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='2'/%3E%3CfeColorMatrix type='saturate' values='0'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)' opacity='0.05'/%3E%3C/svg%3E");}
        ::selection{background:${C.brass}55;}
        input[type=range]{-webkit-appearance:none;appearance:none;height:4px;border-radius:3px;background:${C.line};outline:none;}
        input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:16px;height:16px;border-radius:50%;background:${C.brick};border:2px solid ${C.bone};cursor:pointer;}
        input[type=range]::-moz-range-thumb{width:16px;height:16px;border-radius:50%;background:${C.brick};border:2px solid ${C.bone};cursor:pointer;}
        .seg{font-family:${sans};font-size:10px;letter-spacing:.5px;padding:6px 9px;border-radius:4px;cursor:pointer;border:1px solid ${C.line};background:${C.bone};color:${C.textDim};}
        .seg.on{background:${C.brick};border-color:${C.brick};color:${C.bone};}
        .mk-actions{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;}
        .tabs::-webkit-scrollbar{display:none;} .tabs{scrollbar-width:none;-ms-overflow-style:none;}
        @keyframes pulse{0%,100%{opacity:1;}50%{opacity:.35;}}
        @media (prefers-reduced-motion: reduce){*{transition:none !important;animation:none !important;}}
      `}</style>

      {/* TopBar */}
      <div style={{position:"sticky",top:0,zIndex:1100,borderBottom:`3px solid ${C.brass}`,background:C.ink2}}>
        {iceSeason && <Snowfall/>}
        <div style={{maxWidth:820,margin:"0 auto",padding:"calc(9px + env(safe-area-inset-top)) 16px 9px",display:"flex",alignItems:"center",gap:11}}>
          <Crest size={38}/>
          <div style={{flex:1,minWidth:0}}>
            <div style={{fontFamily:serif,fontSize:18,fontWeight:700,color:C.headText,letterSpacing:0.3,lineHeight:1}}>Muddy York</div>
            <div style={{fontFamily:sans,fontSize:9,letterSpacing:2.6,textTransform:"uppercase",color:C.brass,marginTop:3}}>Fishing</div>
          </div>
          {(!API_BASE || (me && me.user)) && <button aria-label="Search rivers" onClick={()=>{ setSearchQ(""); logEvent("search_open"); }} style={{background:"none",border:"none",cursor:"pointer",color:C.headText,padding:6,display:"flex"}}>
            <Icon name="search" size={22}/>
          </button>}
          {API_BASE && me && me.user && <button aria-label="Notifications" onClick={openNotifs} style={{position:"relative",background:"none",border:"none",cursor:"pointer",color:C.headText,padding:6,display:"flex"}}>
            <Icon name="alert" size={22}/>
            {notifs.unread>0 && <span style={{position:"absolute",top:1,right:1,minWidth:16,height:16,padding:"0 4px",borderRadius:9,background:C.brick,color:"#fff",fontFamily:sans,fontSize:10,fontWeight:800,display:"flex",alignItems:"center",justifyContent:"center",boxSizing:"border-box"}}>{notifs.unread>9?"9+":notifs.unread}</span>}
          </button>}
          <button aria-label="Menu" onClick={()=>setDrawerOpen(true)} style={{background:"none",border:"none",cursor:"pointer",color:C.headText,padding:6,display:"flex"}}><Icon name="menu" size={23}/></button>
        </div>
      </div>

      <div style={{maxWidth:820,margin:"0 auto",padding:"14px 16px calc(86px + env(safe-area-inset-bottom))"}}>

        {/* Compact meta strip — scrolls away */}
        <div style={{display:"flex",background:C.panel,border:`1px solid ${C.lineSoft}`,borderRadius:12,overflow:"hidden",marginBottom:14}}>
          <div style={metaCell}><div style={metaK}>{fmtDate(now)}</div><div style={metaV}>{fmtTime(now)}</div></div>
          <div style={metaCell}><div style={metaK}>Now</div><div style={metaV}>{userWx?`${Math.round(userWx.air)}°`:status==="live"?"Live":"—"}<span style={metaEm}>{userWx&&WX_CODE(userWx.code)?" "+WX_CODE(userWx.code):""}</span></div></div>
          <div style={metaCell}><div style={metaK}>Season</div><div style={metaV}>{season}</div></div>
          <div style={{...metaCell,borderRight:"none",cursor:"pointer"}} onClick={()=>setRadiusOpen(true)}><div style={metaK}>Radius</div><div style={{...metaV,color:C.amberDeep}}>{radiusLabel(radiusM)}</div></div>
        </div>

        {/* ===================== RIVERS TAB ===================== */}
        {tab==="rivers" && pendingTrips[0] && (()=>{ const t=pendingTrips[0]; const when=new Date(`${t.dayKey}T12:00:00`).toLocaleDateString("en-CA",{weekday:"long"});
          return (<div style={{marginBottom:14}}><TripReportForm key={t.id} sec={secForRef(t.ref,t.river,t.section)} score={t.score} dayKey={t.dayKey} signedIn={signedInNow}
            title={`How was the ${t.river||"river"} on ${when}?`} onDone={()=>dropTrip(t.id,false)} onCancel={()=>dropTrip(t.id,true)}/></div>); })()}
        {tab==="rivers" && iceSeason && (<div role="tablist" aria-label="Fishing mode" style={{display:"flex",gap:6,padding:4,background:C.panelHi,borderRadius:12,marginBottom:12}}>
          {[["rivers","Rivers"],["ice","Ice fishing"]].map(([k,l])=><button key={k} role="tab" aria-selected={mode===k} onClick={()=>setModeSaved(k)}
            style={{flex:1,padding:"9px",borderRadius:9,border:"none",cursor:"pointer",fontFamily:sans,fontSize:13.5,fontWeight:700,background:mode===k?C.pine:"transparent",color:mode===k?C.headText:C.pine}}>{l}</button>)}
        </div>)}
        {tab==="rivers" && iceMode && <IceView userLoc={userLoc} radiusM={radiusM} premium={isPremium} onUpgrade={openUpgrade} distOf={distOf}/>}
        {tab==="rivers" && !iceMode && (<>
          <div style={{fontFamily:serif,fontStyle:"italic",fontSize:15,color:C.pine,marginBottom:12}}>Find the right water, morning by morning.</div>
          <div style={{display:"flex",gap:7,flexWrap:"wrap",alignItems:"center",marginBottom:12}}>
            <button onClick={()=>scout()} disabled={isScouting} style={{...btnBig,padding:"6px 10px",fontSize:12,borderColor:C.brass,color:C.pine,opacity:isScouting?0.75:1}}>
              <Icon name={isPremium?"search":"lock"} size={13}/>{isScouting?"Scouting…":!isPremium?"Scout rivers near me":discovered.length?`${discovered.length} nearby · Re-scout`:"Scout rivers near me"}</button>
          </div>
          {discoStatus==="error" && <div style={hint}>Couldn't scout new water just now — try again shortly.</div>}
          {locStatus==="denied" && <div style={hint}>Location is blocked — enable it in Settings ▸ Safari ▸ Location.</div>}

          <div style={{display:"flex",gap:5,background:C.panelHi,padding:4,borderRadius:11,marginBottom:10}}>
            <button onClick={()=>setRiversView("list")} style={segBtn(riversView==="list")}><Icon name="list" size={16}/>List</button>
            <button onClick={()=>{ setRiversView("map"); logEvent(isPremium?"open_map":"map_preview"); }} style={segBtn(riversView==="map")}><Icon name="map" size={16}/>Map</button>
          </div>
          <div style={{fontSize:11.5,color:C.textDim,lineHeight:1.5,marginBottom:14,display:"flex",gap:6,alignItems:"flex-start"}}>
            <Icon name="alert" size={13} style={{marginTop:1,flexShrink:0,color:C.brass}}/>
            <span>Season tags come from the official <a href={REGS_BASE} target="_blank" rel="noopener noreferrer" style={{color:C.pine,fontWeight:700}}>Ontario Fishing Regulations Summary</a>, checked twice a day.{regs&&regs.checkedAt?` Last checked ${fmtChecked(regs.checkedAt)}.`:""} Tap a tag for the exact rules for that water.</span>
          </div>

          {isScouting && isPremium && (<div style={{display:"flex",flexDirection:"column",alignItems:"center",textAlign:"center",gap:10,padding:"40px 16px",marginBottom:14,background:C.panel,border:`1px solid ${C.lineSoft}`,borderRadius:14}}>
            <div style={{animation:"pulse 1.4s ease-in-out infinite"}}><Avatar src="icons/crest.png" size={72}/></div>
            <div style={{fontFamily:serif,fontSize:18,fontWeight:700,color:C.pine}}>Scouting new rivers</div>
            <div style={{fontSize:13,color:C.textDim,maxWidth:280,lineHeight:1.5}}>Checking live conditions on the water within {radiusLabel(radiusM)} of you.</div>
          </div>)}
          {!isScouting && riversView==="map" && !isPremium && <MapPreview ranked={ranked} onUpgrade={openUpgrade}/>}
          {riversView==="map" && isPremium && !isScouting
            ? <MapView ranked={rankedNear} userLoc={userLoc} radiusM={radiusM} m={month} distOf={distOf} isSaved={isSaved} onToggleSave={toggleSave} premium={isPremium} onUpgrade={openUpgrade} signedIn={!!(me&&me.user)} activity={catchActivity}/>
            : (riversView==="map" || (isScouting && isPremium)) ? null : (<>
              {/* First run: no location + nothing scouted yet — ask for radius, then scout. */}
              {isPremium && !userLoc && discovered.length===0 && (
                <div style={{display:"flex",flexDirection:"column",alignItems:"center",textAlign:"center",gap:12,padding:"24px 18px",marginBottom:14,background:C.panel,border:`1px solid ${C.brass}66`,borderRadius:14}}>
                  <Avatar src="icons/crest.png" size={60}/>
                  <div style={{fontFamily:serif,fontSize:18,fontWeight:700,color:C.pine}}>Find the best rivers near you</div>
                  <div style={{fontSize:13,color:C.textDim,maxWidth:300,lineHeight:1.5}}>We'll use your location and scout live conditions within your search radius.</div>
                  <button onClick={()=>setRadiusOpen(true)} style={{...btnBig,padding:"7px 12px",fontSize:12.5,borderColor:C.line,color:C.pine}}><Icon name="radius" size={14}/>Radius: {radiusLabel(radiusM)}</button>
                  <button onClick={()=>scout()} disabled={locStatus==="locating"} style={{...btnBig,padding:"11px 20px",fontSize:14,background:C.brass,borderColor:C.brass,color:C.pine,fontWeight:700}}><Icon name="search" size={16}/>{locStatus==="locating"?"Locating…":"Scout rivers near me"}</button>
                </div>)}
              {warmAny && (top3[0]?.cond.temp>=19) && (<div style={{display:"flex",gap:10,padding:"11px 13px",marginBottom:14,background:`${C.red}12`,border:`1px solid ${C.red}44`,borderRadius:11,fontSize:13,color:C.text,lineHeight:1.5}}>
                <span style={{color:C.red,fontWeight:800}}>!</span><span>Warm-water caution: hooked trout rarely survive release at these temperatures. Favour cold tailwater and spring creeks, or rest the trout today.</span></div>)}
              {userLoc && rankedNear.length===0 && <div style={{fontSize:13.5,color:C.textDim,lineHeight:1.6,marginBottom:14,padding:"13px 14px",background:C.panel,border:`1px solid ${C.lineSoft}`,borderRadius:11}}>No mapped water within {radiusLabel(radiusM)} of you. Widen your search radius from the menu to see more.</div>}
              {/* Only show water once we can anchor to a location + radius. Premium
                  users without a fix see the scout prompt above instead of far rivers;
                  free users keep the curated teaser. */}
              {(!isPremium || userLoc) && (<>
                {/* Free tier: the top 3 ranked reaches are open; deeper water is locked. */}
                {top3.map((ev,i)=><RecCard key={ev.sec.id} ev={ev} rank={i+1} m={month} dist={distOf(ev.sec)} isSaved={isSaved} onToggleSave={toggleSave} premium={isPremium} onUpgrade={openUpgrade} signedIn={!!(me&&me.user)} logged={catchActivity[ev.sec.id]} trend={trending[ev.sec.id]}/>)}
                {honourable.length>0 && (<><SectionTitle t="More water nearby"/>
                <Locked premium={isPremium} onUpgrade={openUpgrade} label="Upgrade to see more water">
                  <div style={{display:"flex",flexDirection:"column",gap:8,marginBottom:8}}>
                    {honourable.map(ev=>(<div key={ev.sec.id} style={{display:"flex",alignItems:"center",gap:12,padding:"12px 13px",background:C.panel,border:`1px solid ${C.lineSoft}`,borderRadius:11}}>
                      <span title={conditionLabel(ev.opportunity)} style={{fontFamily:serif,fontSize:19,fontWeight:700,color:scoreColor(ev.opportunity),width:28}}>{ev.opportunity}</span>
                      <div style={{flex:1,minWidth:0}}><div style={{fontSize:14,color:C.text,fontWeight:600}}>{ev.sec.river}</div><div style={{fontSize:12.5,color:C.textDim}}>{ev.sec.section}{distOf(ev.sec)!=null?` · ${distOf(ev.sec)} km`:""}</div></div>
                      <RegTag reg={ev.reg} sec={ev.sec}/></div>))}
                  </div>
                </Locked></>)}
              </>)}
            </>)}
        </>)}

        {/* ===================== NEWS TAB ===================== */}
        {tab==="news" && <NewsView premium={isPremium} onUpgrade={openUpgrade} derived={feed} savedRivers={[...new Set(saved.map(s=>s.label))]} stockNews={stockNews} flowNews={flowNewsItems} newsUrl={newsUrl} onSaveUrl={onSaveUrl} personalized={saved.length>0||!!userLoc}
          me={me} posts={posts} postsCursor={postsCursor} onLoadMore={()=>loadPosts(postsCursor)}
          onCreatePost={createPost} onDeletePost={deletePost} onToggleLike={toggleLike} onReport={reportPost}
          onBlock={blockAuthor} onCommentDelta={bumpComments} onSetName={setDisplayName} onSignIn={openUpgrade} onOpenProfile={setProfileId}/>}

        {/* ===================== NOTES TAB ===================== */}
        {tab==="notes" && <NotesView notes={notes} onAddNote={addNote} onRemoveNote={removeNote} userLoc={userLoc} requestLocation={requestLocation} top={top3[0]} signedIn={!!(me&&me.user)} syncState={noteSync}/>}
        {tab==="account" && API_BASE && <AccountView me={me} onAuth={refreshMe} onLogout={signOut} onCheckout={openCheckout} saved={saved} ranked={ranked} distOf={distOf} onUnsave={toggleSave} onOpen={openSavedReport} goRivers={()=>setTab("rivers")}/>}
      </div>

      {/* Bottom tab bar */}
      <div style={{position:"fixed",bottom:0,left:0,right:0,zIndex:1100,background:C.ink2,borderTop:`2px solid ${C.brass}`,display:"flex",padding:"3px 4px calc(4px + env(safe-area-inset-bottom))"}}>
        {[["rivers","Rivers","rivers"],["news","News","news"],["notes","Notes","notes"]].map(([id,label,icon])=>(
          <button key={id} onClick={()=>setTab(id)} style={{flex:1,background:"none",border:"none",cursor:"pointer",color:tab===id?C.brass:C.headDim,display:"flex",flexDirection:"column",alignItems:"center",gap:1,padding:"4px 2px"}}>
            <Icon name={icon} size={19}/><span style={{fontSize:10,fontWeight:700}}>{label}</span></button>))}
      </div>

      {drawerOpen && <Drawer tab={tab} me={me} onNav={(t)=>{setTab(t);setDrawerOpen(false);}} onClose={()=>setDrawerOpen(false)}
        onAccount={()=>{setDrawerOpen(false); if(API_BASE) setTab("account");}} onRadius={()=>{setDrawerOpen(false);setRadiusOpen(true);}} onMethod={()=>{setDrawerOpen(false);setMethodOpen(true);}}
        onBoard={API_BASE?()=>{setDrawerOpen(false);setBoardOpen(true);}:null}
        onHelp={(API_BASE&&me&&me.user)?()=>{setDrawerOpen(false);setHelpOpen(true);}:null}
        onAdmin={(me&&me.isAdmin)?()=>{setDrawerOpen(false);setAdminOpen(true);}:null}/>}
      {boardOpen && <LeaderboardSheet onClose={()=>setBoardOpen(false)}/>}
      {adminOpen && <AdminSheet onClose={()=>setAdminOpen(false)}/>}
      {helpOpen && <HelpSheet me={me} onClose={()=>setHelpOpen(false)}/>}
      {radiusOpen && <RadiusSheet current={radiusM} onPick={(m)=>{setRadiusM(m); dbSet("radius:last",m); setRadiusOpen(false); if(isPremium) scout(m);}} onClose={()=>setRadiusOpen(false)}/>}
      {searchQ!==null && <SearchSheet initial={searchQ} ranked={ranked} discovered={discovered} saved={saved} distOf={distOf}
        onClose={()=>setSearchQ(null)} onOpen={(sec,q)=>{ logEvent("search_pick",sec.id,{q:q.slice(0,60)}); openSec(sec,"search"); }}/>}
      {reportFor && <ReportSheet ev={reportFor} onClose={()=>setReportFor(null)} m={month} premium={isPremium} onUpgrade={openUpgrade}
        signedIn={!!(me&&me.user)} activity={catchActivity} distOf={distOf} isSaved={isSaved} onToggleSave={toggleSave}/>}
      {regDetail && <RegSheet sec={regDetail} regs={regsAll} now={now} onClose={()=>setRegDetail(null)}/>}
      {methodOpen && <div onClick={()=>setMethodOpen(false)} style={sheetOverlay}><ScrollLock/><div onClick={e=>e.stopPropagation()} style={sheetPanel}><Method logCount={logCount}/><button onClick={()=>setMethodOpen(false)} style={{...btnBig,width:"100%",justifyContent:"center",marginTop:14}}>Close</button></div></div>}
      {resetToken && <ResetModal token={resetToken} onDone={()=>{ setResetToken(null); refreshMe(); try{ window.history.replaceState({},"",window.location.pathname); }catch{} }}/>}
      {API_BASE && me && !me.user && !resetToken && <SignInGate onAuth={refreshMe} providers={providers}/>}
      {API_BASE && me && me.user && (!me.user.displayName || me.user.usernameChosen===false) && !resetToken && <UsernameGate current={me.user.usernameChosen===false?me.user.displayName:null} onDone={refreshMe} onSignOut={signOut}/>}
      {notifOpen && <NotifPanel data={notifs} onClose={()=>setNotifOpen(false)} onOpenProfile={(id)=>{ setNotifOpen(false); setProfileId(id); }} onGoNews={()=>{ setNotifOpen(false); setTab("news"); }}/>}
      {profileId && <ProfileModal userId={profileId} me={me} onClose={()=>setProfileId(null)} onToggleLike={toggleLike} onDelete={deletePost} onReport={reportPost} onBlock={blockAuthor} onCommentDelta={bumpComments} onSetName={setDisplayName} onSignIn={openUpgrade} onOpenProfile={setProfileId}/>}
      {checkoutPlan && <CheckoutModal plan={checkoutPlan} onClose={()=>setCheckoutPlan(null)}/>}
      {flash && <div style={{position:"fixed",left:"50%",bottom:82,transform:"translateX(-50%)",zIndex:5000,background:C.pine,color:C.bone,fontFamily:sans,fontSize:13,fontWeight:600,padding:"10px 18px",borderRadius:24,boxShadow:"0 6px 20px rgba(0,0,0,.3)"}}>{flash}</div>}
      {!(API_BASE && me && !me.user) && !resetToken && <InstallPrompt/>}
      {showTour && <FirstRunTour onDone={()=>setShowTour(false)}/>}
      {!showTour && showPushAsk && <PushAsk onDone={()=>setShowPushAsk(false)}/>}
    </div>
  </IntelContext.Provider>);
}

const btn={fontFamily:mono,fontSize:10,letterSpacing:0.5,padding:"6px 11px",borderRadius:6,cursor:"pointer",background:C.panel,border:`1px solid ${C.line}`};

/* ---- redesign shared styles + shell components ---- */
const btnBig={display:"inline-flex",alignItems:"center",gap:7,fontFamily:sans,fontSize:13,fontWeight:600,padding:"9px 13px",borderRadius:9,cursor:"pointer",background:"#fff",border:`1px solid ${C.line}`,color:C.pine};
const metaCell={flex:1,padding:"7px 9px",borderRight:`1px solid ${C.lineSoft}`};
const metaK={fontFamily:sans,fontSize:8.5,letterSpacing:1.1,textTransform:"uppercase",color:C.textFaint,fontWeight:700};
const metaV={fontFamily:sans,fontSize:12.5,color:C.text,marginTop:2,fontWeight:700,whiteSpace:"nowrap"};
const metaEm={fontWeight:500,color:C.textDim};
const hint={fontFamily:sans,fontSize:11.5,color:C.amberDeep,marginBottom:10};
const notePill={fontFamily:sans,fontSize:11.5,fontWeight:600,padding:"3px 9px",borderRadius:20,border:`1px solid ${C.line}`,background:C.bone,color:C.textDim};
const sheetOverlay={position:"fixed",inset:0,background:"rgba(20,26,20,.5)",zIndex:2600,display:"flex",alignItems:"flex-end",justifyContent:"center"};
const sheetPanel={width:"100%",maxWidth:520,maxHeight:"84vh",overflowY:"auto",overscrollBehavior:"contain",WebkitOverflowScrolling:"touch",background:C.panel,borderRadius:"18px 18px 0 0",padding:"14px 18px calc(20px + env(safe-area-inset-bottom))",boxShadow:"0 -8px 30px rgba(0,0,0,.25)"};
function segBtn(on){ return {flex:1,display:"flex",alignItems:"center",justifyContent:"center",gap:7,padding:"9px",borderRadius:8,border:"none",cursor:"pointer",fontFamily:sans,fontSize:13.5,fontWeight:600,background:on?C.pine:"transparent",color:on?C.headText:C.textDim}; }

function LeaderboardSheet({onClose}){
  useScrollLock();
  const [rows,setRows]=useState(null);
  useEffect(()=>{ let live=true; proxyJSON("/api/catch-leaderboard").then(d=>{ if(live) setRows(d.catches||[]); }).catch(()=>{ if(live) setRows([]); }); return ()=>{live=false;}; },[]);
  const when=d=>d<=0?"today":d===1?"yesterday":`${d}d ago`;
  return (<div onClick={onClose} style={sheetOverlay}>
    <div onClick={e=>e.stopPropagation()} style={sheetPanel}>
      <div style={{width:38,height:4,borderRadius:4,background:"#D5CCB8",margin:"0 auto 14px"}}/>
      <div style={{fontFamily:serif,fontSize:19,fontWeight:700,color:C.pine,marginBottom:4}}>Recent catches</div>
      <div style={{fontSize:12.5,color:C.textDim,marginBottom:14,lineHeight:1.5}}>The biggest catches logged across the network over the last 60 days. Anonymous and reach-level — exact spots stay private.</div>
      {rows===null ? <div style={{fontSize:13,color:C.textFaint}}>Loading…</div>
        : rows.length===0 ? <div style={{fontSize:13,color:C.textDim,lineHeight:1.5}}>No catches logged yet. Be the first — log a catch from any river card.</div>
        : <div style={{display:"flex",flexDirection:"column",gap:8}}>
            {rows.map((r,i)=>(<div key={i} style={{display:"flex",alignItems:"center",gap:11,padding:"10px 12px",background:C.panel,border:`1px solid ${C.lineSoft}`,borderRadius:11}}>
              <div style={{fontFamily:serif,fontSize:16,fontWeight:700,color:i<3?C.brick:C.textFaint,width:22,textAlign:"center",flexShrink:0}}>{i+1}</div>
              <div style={{flex:1,minWidth:0}}>
                <div style={{fontFamily:sans,fontSize:14,fontWeight:700,color:C.pine}}>{r.species}{r.sizeInches?` · ${r.sizeInches}"`:""}</div>
                <div style={{fontSize:12,color:C.textDim,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{r.river} · {when(r.daysAgo)}</div>
              </div>
            </div>))}
          </div>}
      <button onClick={onClose} style={{...btnBig,width:"100%",justifyContent:"center",marginTop:16}}>Close</button>
    </div>
  </div>);
}
function HelpSheet({me,onClose}){
  useScrollLock();
  const [msg,setMsg]=useState(""),[busy,setBusy]=useState(false),[sent,setSent]=useState(false),[err,setErr]=useState("");
  const send=async()=>{ const m=msg.trim(); if(m.length<3){ setErr("Please write a message."); return; } setErr(""); setBusy(true);
    try{ await proxyJSON("/support",{method:"POST",body:{message:m}}); setSent(true); }
    catch(e){ setErr((e&&e.info&&e.info.error)||"Couldn't send just now — please try again."); } finally{ setBusy(false); } };
  return (<div onClick={onClose} style={sheetOverlay}>
    <div onClick={e=>e.stopPropagation()} style={sheetPanel}>
      <div style={{width:38,height:4,borderRadius:4,background:"#D5CCB8",margin:"0 auto 14px"}}/>
      <div style={{fontFamily:serif,fontSize:19,fontWeight:700,color:C.pine,marginBottom:2}}>Help &amp; support</div>
      {sent
        ? <div style={{fontSize:14,color:C.text,lineHeight:1.55,padding:"10px 0"}}>Thanks — your message is on its way. We'll reply to <b>{me&&me.user&&me.user.email}</b>.</div>
        : (<>
          <div style={{fontSize:12.5,color:C.textDim,lineHeight:1.5,marginBottom:12}}>Have a question or hit a problem? Send us a note and we'll get back to you by email at {me&&me.user&&me.user.email}.</div>
          <textarea value={msg} onChange={e=>setMsg(e.target.value)} maxLength={4000} placeholder="How can we help?" style={{width:"100%",minHeight:120,boxSizing:"border-box",padding:"11px 12px",borderRadius:10,border:`1px solid ${C.line}`,background:C.bone,color:C.text,fontFamily:sans,fontSize:15,resize:"vertical"}}/>
          {err && <div style={{fontSize:12.5,color:C.brick,marginTop:6}}>{err}</div>}
          <button disabled={busy} onClick={send} style={{...btnBig,width:"100%",justifyContent:"center",marginTop:12,opacity:busy?0.6:1}}><Icon name="comment" size={16}/>{busy?"Sending…":"Send to support"}</button>
        </>)}
      <button onClick={onClose} style={{...btn,borderColor:C.line,color:C.textDim,width:"100%",padding:"11px",marginTop:8}}>Close</button>
    </div>
  </div>);
}
// Salmon and steelhead run tracker. Everyone sees each spot's status and our
// weekly note; members can report what they saw and see two weeks of
// sightings day by day.
function RunTracker({premium,signedIn,onUpgrade}){
  const [spots,setSpots]=useState(null), [open,setOpen]=useState(null), [timeline,setTimeline]=useState(null), [busy,setBusy]=useState(false), [all,setAll]=useState(false);
  useEffect(()=>{ if(!API_BASE) return; let live=true;
    proxyJSON("/api/run-status").then(d=>{ if(live) setSpots(d.spots||[]); }).catch(()=>{ if(live) setSpots([]); }); return ()=>{ live=false; }; },[]);
  useEffect(()=>{ if(!open||!premium) { setTimeline(null); return; } let live=true;
    proxyJSON(`/api/run-status/${open}/timeline`).then(d=>{ if(live) setTimeline(d.days||[]); }).catch(()=>{ if(live) setTimeline([]); }); return ()=>{ live=false; }; },[open,premium]);
  if(!API_BASE||!spots) return null;
  const bySlug=Object.fromEntries(spots.map(x=>[x.spot,x]));
  // Busiest spots first (sightings, then a note); the rest behind "Show all".
  const activity=sp=>{ const x=bySlug[sp.slug]||{}; return (x.reports7||0)*10+(x.note?5:0); };
  const ordered=[...RUN_SPOTS].sort((a,b)=>activity(b)-activity(a));
  const visible=all?ordered:ordered.slice(0,4);
  const report=async(spot,status)=>{ setBusy(true);
    try{ const d=await proxyJSON("/run-checkins",{method:"POST",body:{spot,status}}); setSpots(l=>l.map(x=>x.spot===spot?d:x));
      const t=await proxyJSON(`/api/run-status/${spot}/timeline`).catch(()=>null); if(t) setTimeline(t.days||[]); logEvent("run_checkin",spot,{status}); }
    catch(e){} finally{ setBusy(false); } };
  const fmt=iso=>new Date(iso).toLocaleDateString("en-CA",{month:"short",day:"numeric"});
  return (<div style={{marginBottom:18,background:C.panel,border:`1px solid ${C.line}`,borderRadius:12,overflow:"hidden"}}>
    <div style={{padding:"12px 14px",background:C.pine,color:C.headText}}>
      <div style={{fontFamily:serif,fontSize:17,fontWeight:700}}>Run tracker</div>
      <div style={{fontSize:12.5,color:C.headDim,marginTop:2}}>Salmon and steelhead at Ontario's run spots, from members' sightings and our weekly notes.</div>
    </div>
    {visible.map(sp=>{ const st=bySlug[sp.slug]||{}; const isOpen=open===sp.slug;
      return (<div key={sp.slug} style={{borderTop:`1px solid ${C.lineSoft}`}}>
        <button onClick={()=>setOpen(isOpen?null:sp.slug)} aria-expanded={isOpen} style={{display:"flex",width:"100%",gap:10,alignItems:"center",padding:"11px 14px",background:"none",border:"none",cursor:"pointer",textAlign:"left"}}>
          <span style={{flex:1,minWidth:0}}>
            <span style={{display:"block",fontFamily:serif,fontSize:15,fontWeight:700,color:C.pine}}>{sp.place}</span>
            <span style={{display:"block",fontSize:12.5,color:C.textDim,marginTop:1}}>{st.state?RUN_LABEL[st.state]:"No sightings this week"}{st.reports7?` · ${st.reports7} this week`:""}{st.note?` · ${st.note}`:""}</span>
          </span>
          <Icon name="chevron" size={15} style={{transform:isOpen?"rotate(180deg)":"none",transition:"transform .2s",color:C.textDim}}/>
        </button>
        {isOpen && (<div style={{padding:"0 14px 14px"}}>
          {!premium ? (<div style={{fontSize:13,color:C.textDim,lineHeight:1.5}}>Members can report what they see here and get the day-by-day sightings.
            <button onClick={onUpgrade} style={{...btn,display:"block",marginTop:8,borderColor:C.brick,color:C.brick}}>Start 7 free days</button></div>)
          : (<>
            <div style={{fontSize:12.5,color:C.textDim,marginBottom:7}}>What did you see today?</div>
            <div style={{display:"flex",flexWrap:"wrap",gap:6}}>{RUN_STATES.map(k=><button key={k} disabled={busy} onClick={()=>report(sp.slug,k)} style={{fontFamily:sans,fontSize:12,fontWeight:700,padding:"6px 10px",borderRadius:16,cursor:"pointer",border:`1px solid ${st.state===k?C.pine:C.line}`,background:st.state===k?`${C.pine}14`:C.bone,color:C.pine,opacity:busy?0.6:1}}>{RUN_LABEL[k]}</button>)}</div>
            <div style={{marginTop:12,fontSize:12.5}}>
              {timeline===null ? <span style={{color:C.textFaint}}>Loading sightings…</span>
               : timeline.length===0 ? <span style={{color:C.textDim}}>No sightings in the last two weeks. Be the first.</span>
               : timeline.map(d=>(<div key={d.day} style={{display:"flex",gap:10,padding:"5px 0",borderBottom:`1px dotted ${C.lineSoft}`}}>
                  <span style={{width:58,color:C.textDim,fontVariantNumeric:"tabular-nums"}}>{fmt(`${d.day}T12:00:00`)}</span>
                  <span style={{flex:1,color:C.text}}>{Object.entries(d.counts).map(([k,n])=>`${RUN_LABEL[k]||k} ${n}`).join(", ")}</span></div>))}
            </div>
          </>)}
          <a href={`/salmon-run/${sp.slug}/`} target="_blank" rel="noopener noreferrer" style={{display:"inline-block",marginTop:10,fontSize:12.5,color:C.brick,fontWeight:700}}>Where to watch and what's legal</a>
        </div>)}
      </div>); })}
    {!all && ordered.length>visible.length && <button onClick={()=>setAll(true)} style={{display:"block",width:"100%",padding:"11px",background:C.bone,border:"none",borderTop:`1px solid ${C.lineSoft}`,cursor:"pointer",fontFamily:sans,fontSize:13,fontWeight:700,color:C.pine}}>Show all {ordered.length} run spots</button>}
  </div>);
}
// The admin's weekly one-line note for each run spot.
function RunNotesAdmin(){
  const [spots,setSpots]=useState(null), [draft,setDraft]=useState({}), [saved,setSaved]=useState("");
  useEffect(()=>{ proxyJSON("/api/run-status").then(d=>{ setSpots(d.spots||[]); setDraft(Object.fromEntries((d.spots||[]).map(x=>[x.spot,x.note||""]))); }).catch(()=>setSpots([])); },[]);
  if(!spots) return <div style={{fontSize:12,color:C.textFaint}}>Loading…</div>;
  const save=async(spot)=>{ try{ await proxyJSON(`/api/admin/run-notes/${spot}`,{method:"PUT",body:{note:draft[spot]||""}}); setSaved(spot); setTimeout(()=>setSaved(""),1800); }catch(e){} };
  return (<div style={{display:"flex",flexDirection:"column",gap:8}}>
    <div style={{fontSize:12,color:C.textDim,lineHeight:1.5}}>One line per spot, shown in the app and on the public salmon run pages. Leave empty to remove.</div>
    {RUN_SPOTS.map(sp=>(<div key={sp.slug} style={{display:"flex",gap:6,alignItems:"center",flexWrap:"wrap"}}>
      <span style={{width:130,fontSize:12.5,fontWeight:700,color:C.pine}}>{sp.place}</span>
      <input value={draft[sp.slug]||""} maxLength={220} onChange={e=>setDraft(d=>({...d,[sp.slug]:e.target.value}))} placeholder="e.g. Fish moving after Friday's rain"
        style={{flex:"1 1 180px",minWidth:0,padding:"8px 10px",borderRadius:8,border:`1px solid ${C.line}`,background:"#fff",fontFamily:sans,fontSize:13}}/>
      <button onClick={()=>save(sp.slug)} style={{...btn,borderColor:C.pine,color:C.pine,padding:"7px 11px"}}>{saved===sp.slug?"Saved":"Save"}</button>
    </div>))}
  </div>);
}
// How often members caught fish on days we scored high versus low.
function ScoreAccuracy(){
  const [d,setD]=useState(null);
  useEffect(()=>{ if(!API_BASE) return; proxyJSON("/api/score-accuracy").then(setD).catch(()=>{}); },[]);
  if(!d) return null;
  return (<div style={{marginTop:14,padding:"12px 13px",background:C.bone,border:`1px solid ${C.lineSoft}`,borderRadius:10,fontSize:13,lineHeight:1.5}}>
    <div style={{fontFamily:serif,fontSize:16,fontWeight:700,color:C.pine}}>How accurate is the score?</div>
    {d.ready ? d.bands.map(b=>(<div key={b.label}>On days we scored <b>{b.label}</b>, members caught fish on <b>{b.caughtRate}%</b> of {b.trips} trips.</div>))
     : (<div style={{color:C.textDim}}>We're measuring it with members' trip reports, blank days included. {d.trips} of {d.target} trips reported so far. Every report brings the answer closer.</div>)}
  </div>);
}
// ── Ice fishing (seasonal) ──
// Light snowfall in the header while the ice season is on.
function Snowfall(){
  const flakes=useMemo(()=>Array.from({length:18},(_,i)=>({left:(i*53)%100,delay:(i*0.73)%6,dur:6+(i*1.7)%5,size:2+(i%3)})),[]);
  return (<div aria-hidden="true" style={{position:"absolute",inset:0,overflow:"hidden",pointerEvents:"none"}}>
    <style>{`@keyframes mkSnow{from{transform:translateY(-10px)}to{transform:translateY(90px)}}@media (prefers-reduced-motion:reduce){.mk-flake{animation:none!important;opacity:.35}}`}</style>
    {flakes.map((f,i)=><span key={i} className="mk-flake" style={{position:"absolute",top:-6,left:`${f.left}%`,width:f.size,height:f.size,borderRadius:"50%",background:"rgba(255,255,255,.75)",
      animation:`mkSnow ${f.dur}s linear ${f.delay}s infinite`}}/>)}
  </div>);
}
// Weather for ice lakes: daily mean temperatures for the last ~90 days (for
// freezing degree-days) and today's wind, gusts, air and pressure trend.
async function fetchIceWx(lakes){
  const out={};
  for(let i=0;i<lakes.length;i+=40){
    const chunk=lakes.slice(i,i+40);
    const u="https://api.open-meteo.com/v1/forecast?latitude="+chunk.map(l=>l.lat).join(",")+"&longitude="+chunk.map(l=>l.lon).join(",")+
      "&current=temperature_2m,wind_speed_10m,wind_gusts_10m,pressure_msl&hourly=pressure_msl&daily=temperature_2m_mean&past_days=92&forecast_days=1&timezone=America%2FToronto";
    try{ const r=await fetch(u); if(!r.ok) continue; const d=await r.json(); const arr=Array.isArray(d)?d:[d];
      chunk.forEach((l,j)=>{ const x=arr[j]; if(!x||!x.daily) return;
        const h=x.hourly&&x.hourly.pressure_msl||[]; const n=h.length; const now=n-24>=0?h[n-24]:null, ago=n-30>=0?h[n-30]:null;
        out[l.id]={fdd:freezingDegreeDays(x.daily.temperature_2m_mean.slice(0,-1)),air:x.current&&x.current.temperature_2m,wind:x.current&&x.current.wind_speed_10m,
          gust:x.current&&x.current.wind_gusts_10m,pressureTrend:now!=null&&ago!=null?+(now-ago).toFixed(1):null}; });
    }catch(e){}
  }
  return out;
}
function IceView({userLoc,radiusM,premium,onUpgrade,distOf}){
  const [lakes,setLakes]=useState(null), [wx,setWx]=useState({}), [busy,setBusy]=useState(false), [near,setNear]=useState(false);
  const load=useCallback(async(useLoc)=>{ setBusy(true);
    try{ const q=useLoc&&userLoc?`?lat=${userLoc.lat}&lon=${userLoc.lon}&radiusM=${radiusM}`:"";
      const d=await proxyJSON(`/api/ice/lakes${q}`); const list=d.lakes||[]; setLakes(list); setNear(!!(useLoc&&userLoc));
      setWx(await fetchIceWx(list)); logEvent("ice_scout",null,{near:!!(useLoc&&userLoc),count:list.length});
    }catch(e){ setLakes(l=>l||[]); } finally{ setBusy(false); } },[userLoc,radiusM]);
  useEffect(()=>{ load(false); },[]); // eslint-disable-line react-hooks/exhaustive-deps
  const now=new Date();
  const rows=(lakes||[]).map(l=>{ const w=wx[l.id];
    const st=l.bundle&&l.species.length?statusFor(l.bundle,l.species,now):null;
    const sp=st?st.stretches[0].species:[];
    const open=sp.filter(x=>x.state==="open"), closed=sp.filter(x=>x.state==="closed");
    const stage=w?freezeStage(w.fdd):null;
    const out=w?iceOutlook({fdd:w.fdd,openCount:open.length,presentCount:l.species.length,wind:w.wind,gust:w.gust,air:w.air,pressureTrend:w.pressureTrend}):null;
    return {l,w,sp,open,closed,stage,out,st}; }).sort((a,b)=>((b.out?b.out.score:-1)-(a.out?a.out.score:-1))||((a.l.distKm??999)-(b.l.distKm??999)));
  const tone={early:C.brick,building:C.amberDeep,established:C.pine};
  const scoutNear=()=>{ if(!premium) return onUpgrade(); load(true); };
  return (<div>
    <div style={{padding:"11px 13px",background:`${C.brick}10`,border:`1px solid ${C.brick}44`,borderRadius:10,fontSize:13,lineHeight:1.55,color:C.text,marginBottom:12}}>
      <b style={{color:C.brick}}>We can't see the ice.</b> Freeze progress below is weather, not an ice report. Check thickness yourself as you go, ask the hut operators and locals, and follow Canadian Red Cross and Lifesaving Society ice safety guidance.
    </div>
    <div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center",marginBottom:12}}>
      <button onClick={scoutNear} disabled={busy} style={{...btnBig,padding:"7px 11px",fontSize:12.5,borderColor:C.brass,color:C.pine,opacity:busy?0.7:1}}><Icon name={premium?"search":"lock"} size={13}/>{busy?"Checking lakes…":near?"Lakes near you · Refresh":"Scout lakes near me"}</button>
      {near && <button onClick={()=>load(false)} style={{...btn,borderColor:C.line,color:C.textDim}}>Show the main lakes</button>}
    </div>
    {lakes===null && <div style={{fontSize:13,color:C.textDim}}>Loading lakes…</div>}
    {lakes && rows.length===0 && <div style={{fontSize:13,color:C.textDim}}>No lakes found within your radius. Try a wider radius.</div>}
    {rows.map(({l,w,sp,open,closed,stage,out,st})=>{ const d=l.distKm!=null?l.distKm:(distOf?distOf(l):null);
      return (<div key={l.id} style={{background:C.panel,border:`1px solid ${C.line}`,borderRadius:12,padding:14,marginBottom:12}}>
        <div style={{display:"flex",gap:12,alignItems:"flex-start"}}>
          <div style={{flex:1,minWidth:0}}>
            <div style={{fontFamily:serif,fontSize:18,fontWeight:700,color:C.pine}}>{l.name}</div>
            <div style={{fontSize:12.5,color:C.textDim}}>{l.zone?`Zone ${l.zone}`:"Zone unknown"}{l.maxDepth?` · deepest ${l.maxDepth} m`:""}{d!=null?` · ${d} km away`:""}</div>
          </div>
          {out ? <Gauge value={out.score} size={56} stroke={6} label="Outlook"/> : <div style={{fontFamily:sans,fontSize:11,fontWeight:700,color:C.textFaint,textAlign:"center",width:64}}>{w?"No outlook yet":"…"}</div>}
        </div>
        {stage && (<div style={{marginTop:10,padding:"8px 11px",borderRadius:9,background:C.bone,border:`1px solid ${C.lineSoft}`,fontSize:12.5,lineHeight:1.5}}>
          <b style={{color:tone[stage.stage]}}>{stage.label}</b> <span style={{color:C.textDim}}>· {w.fdd} freezing degree-days this winter.</span> {stage.note}
        </div>)}
        {w && (<div style={{display:"grid",gridTemplateColumns:"repeat(3,minmax(0,1fr))",gap:6,marginTop:10,fontSize:12.5}}>
          {[["Air",w.air!=null?`${Math.round(w.air)}°C`:"–"],["Wind",w.wind!=null?`${Math.round(w.wind)} km/h`:"–"],["Gusts",w.gust!=null?`${Math.round(w.gust)} km/h`:"–"]].map(([k,v])=>(<div key={k}><div style={{fontSize:9.5,letterSpacing:0.6,textTransform:"uppercase",color:C.textFaint}}>{k}</div><b>{v}</b></div>))}
        </div>)}
        <div style={{marginTop:10,fontSize:12.5,lineHeight:1.6}}>
          {sp.length===0 ? <span style={{color:C.textDim}}>No ice species on record for this lake in Ontario's surveys, or its zone couldn't be read. Check the rules before fishing.</span> : (<>
            <span style={{color:C.textDim}}>Open today: </span>{open.length?open.map(x=><span key={x.code} style={{display:"inline-block",margin:"2px 4px 2px 0",padding:"2px 9px",borderRadius:12,fontSize:12,fontWeight:700,border:`1px solid ${C.pine}`,color:C.pine,background:`${C.pine}12`}}>{iceSpeciesName(x.code)}</span>):<b style={{color:C.brick}}>none of this lake's ice species</b>}
            {closed.length>0 && <div style={{color:C.textDim,marginTop:2}}>Closed now: {closed.map(x=>iceSpeciesName(x.code)).join(", ")}</div>}
            {sp.some(x=>x.state==="check") && <div style={{color:C.amberDeep,marginTop:2}}>Check the rules for: {sp.filter(x=>x.state==="check").map(x=>iceSpeciesName(x.code)).join(", ")}</div>}
          </>)}
        </div>
        {st&&st.stretches[0].note && <div style={{fontSize:11.5,color:C.textDim,marginTop:6,lineHeight:1.45}}>{st.stretches[0].note}</div>}
        <div style={{display:"flex",gap:12,flexWrap:"wrap",marginTop:10}}>
          {l.zone && <a href={l.bundle&&l.bundle.stretches[0].entries[0]?l.bundle.stretches[0].entries[0].link:`/regulations/zone-${l.zone}/`} target="_blank" rel="noopener noreferrer" style={{fontSize:12.5,fontWeight:700,color:C.brick}}>Official rules for this lake</a>}
          {l.page && <a href={l.page} target="_blank" rel="noopener noreferrer" style={{fontSize:12.5,fontWeight:700,color:C.pine}}>Lake guide</a>}
          <a href={directionsUrl(l.lat,l.lon)} target="_blank" rel="noopener noreferrer" style={{fontSize:12.5,fontWeight:700,color:C.pine}}>Directions</a>
        </div>
      </div>); })}
    <div style={{fontSize:11.5,color:C.textFaint,lineHeight:1.5,margin:"6px 2px 16px"}}>Species and depth from Ontario's lake records. Seasons from the Ontario Fishing Regulations Summary. Freezing degree-days add up how far below 0°C each day's average temperature was this winter. The outlook rates the fishing weather and what's open, never the ice.</div>
  </div>);
}
function CspAdmin(){
  const [d,setD]=useState(null);
  useEffect(()=>{ proxyJSON("/api/admin/csp").then(setD).catch(()=>setD({total:0,top:[]})); },[]);
  if(!d) return <div style={{fontSize:12,color:C.textFaint}}>Loading…</div>;
  return (<div style={adminCard}><div style={{fontSize:12,color:C.textDim,marginBottom:7}}>{d.total} reports</div><AdminBars rows={d.top} empty="No reports yet."/></div>);
}
function SeasonAdmin(){
  const [ice,setIce]=useState(null);
  useEffect(()=>{ proxyJSON("/api/season").then(d=>setIce(!!d.ice)).catch(()=>setIce(false)); },[]);
  const flip=async()=>{ const v=!ice; try{ const d=await proxyJSON("/api/admin/season",{method:"PUT",body:{ice:v}}); setIce(!!d.ice); }catch(e){} };
  if(ice===null) return <div style={{fontSize:12,color:C.textFaint}}>Loading…</div>;
  return (<div style={{display:"flex",alignItems:"center",gap:10}}>
    <div style={{flex:1,fontSize:12.5,color:C.textDim,lineHeight:1.5}}>Ice season adds an Ice fishing mode to Rivers and light snow in the header for everyone. Turn it on when local lakes start to freeze.</div>
    <button onClick={flip} role="switch" aria-checked={ice} style={{...btn,borderColor:ice?C.pine:C.line,background:ice?C.pine:C.bone,color:ice?C.headText:C.pine,minWidth:96}}>{ice?"Ice season on":"Ice season off"}</button>
  </div>);
}
// Website + app analytics from our own event log: who visits, from where,
// what they read and tap, where they drop off, and each visit's full journey.
// Admin dashboard, in four tabs: Members (opens first), Traffic, Integrations, Blog.
const adminHead=(t,sub)=>(<div style={{margin:"20px 0 9px"}}>
  <div style={{fontFamily:sans,fontSize:10.5,letterSpacing:1,textTransform:"uppercase",fontWeight:700,color:C.brass}}>{t}</div>
  {sub && <div style={{fontSize:11.5,color:C.textFaint,marginTop:3,lineHeight:1.45}}>{sub}</div>}</div>);
const adminCard={background:C.panel,border:`1px solid ${C.lineSoft}`,borderRadius:12,padding:"12px 13px"};
const adminStat=(label,val,sub)=>(<div key={label} style={{flex:"1 1 22%",minWidth:72,...adminCard,padding:"10px 11px"}}>
  <div style={{fontFamily:serif,fontSize:21,fontWeight:700,color:C.pine,lineHeight:1}}>{val}</div>
  <div style={{fontFamily:sans,fontSize:9.5,letterSpacing:0.6,textTransform:"uppercase",color:C.textFaint,fontWeight:700,marginTop:5}}>{label}</div>
  {sub!=null && <div style={{fontSize:11,color:C.textDim,marginTop:3}}>{sub}</div>}</div>);
// Horizontal bars: label, bar, count, and an optional note after the count.
function AdminBars({rows,note,empty="Nothing yet.",limit}){
  const list=(rows||[]).slice(0,limit||rows?.length||0);
  if(!list.length) return <div style={{fontSize:12,color:C.textFaint}}>{empty}</div>;
  const max=Math.max(1,...list.map(r=>r.count));
  return (<div style={{display:"flex",flexDirection:"column",gap:6}}>{list.map((r,i)=>(<div key={i} style={{display:"flex",alignItems:"center",gap:8}}>
    <span title={r.label} style={{flex:"0 0 44%",minWidth:0,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap",fontSize:12,color:C.text}}>{r.label}</span>
    <span style={{flex:1,height:8,borderRadius:6,background:C.panelHi,overflow:"hidden"}}><span style={{display:"block",height:"100%",width:`${Math.round(r.count/max*100)}%`,background:C.brass}}/></span>
    <span style={{flex:"0 0 auto",fontSize:11.5,color:C.textDim,fontVariantNumeric:"tabular-nums",textAlign:"right"}}>{r.count}{note?note(r):""}</span>
  </div>))}</div>);
}
const adminSub=(t)=>(<div style={{fontFamily:sans,fontSize:12,fontWeight:700,color:C.pine,margin:"14px 0 7px"}}>{t}</div>);

function TrafficAdmin(){
  const [days,setDays]=useState(7),[d,setD]=useState(null),[open,setOpen]=useState(null),[journey,setJourney]=useState(null),[allTaps,setAllTaps]=useState(false);
  useEffect(()=>{ let live=true; setD(null);
    proxyJSON(`/api/admin/analytics?days=${days}`).then(x=>{ if(live) setD(x); }).catch(()=>{ if(live) setD({error:true}); });
    return ()=>{live=false;}; },[days]);
  const showSession=async(id)=>{ if(open===id){ setOpen(null); return; } setOpen(id); setJourney(null);
    try{ setJourney((await proxyJSON(`/api/admin/analytics/session/${id}`)).events||[]); }catch{ setJourney([]); } };
  const tm=(iso)=>new Date(iso).toLocaleString([], {month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});
  const clock=(iso)=>new Date(iso).toLocaleTimeString([], {hour:"numeric",minute:"2-digit",second:"2-digit"});
  const dt=(iso)=>new Date(iso).toLocaleDateString([], {month:"short",day:"numeric"});
  const evText=(e)=>{ const m=e.meta||{};
    if(e.type==="pageview") return `Viewed page ${e.ref}`;
    if(e.type==="screen") return `Opened app screen: ${e.ref}`;
    if(e.type==="click") return `Tapped "${e.ref}"${m.href?` → ${m.href}`:""}`;
    if(e.type==="page_leave") return `Left ${e.ref} after ${m.secs}s, scrolled ${m.scroll}%`;
    if(e.type==="session_start") return `Arrived from ${m.source||"direct"} on ${m.type||""} ${m.os||""}${m.referrer?` (${m.referrer})`:""}`;
    if(e.type==="view_reach") return `Opened river report ${e.ref}`;
    if(e.type==="js_error") return `Error: ${errorLabel(e.ref,m)}`;
    return `${e.type}${e.ref?`: ${e.ref}`:""}`; };
  const period=days===1?"the last 24 hours":`the last ${days} days`;
  return (<div>
    <div style={{display:"flex",gap:6,alignItems:"center",flexWrap:"wrap",margin:"4px 0 2px"}}>
      {[1,7,30,90].map(n=>(<button key={n} onClick={()=>setDays(n)} style={{...btn,padding:"6px 11px",borderColor:days===n?C.pine:C.line,color:days===n?C.pine:C.textDim,fontWeight:days===n?700:500}}>{n===1?"24 hours":`${n} days`}</button>))}
      {d&&!d.error && <span style={{marginLeft:"auto",fontSize:12,color:C.pine,fontWeight:700,display:"inline-flex",alignItems:"center",gap:6}}><span style={{width:8,height:8,borderRadius:8,background:d.liveNow?"#3a9a5b":C.textFaint}}/>{d.liveNow} on now</span>}
    </div>
    <div style={{fontSize:11.5,color:C.textFaint,marginTop:4}}>Everything on this page covers {period}.</div>
    {!d ? <div style={{fontSize:13,color:C.textFaint,padding:"14px 0"}}>Loading…</div> : d.error ? <div style={{fontSize:13,color:C.brick,padding:"14px 0"}}>Couldn't load traffic.</div> : (<div>

      {adminHead("At a glance","People on the website and in the app together. A visit ends after 30 quiet minutes.")}
      <div style={{display:"flex",gap:7,flexWrap:"wrap"}}>
        {adminStat("Visitors",d.totals.visitors)}{adminStat("Visits",d.totals.sessions)}{adminStat("Page views",d.totals.pageviews)}{adminStat("App screens",d.totals.screens)}
      </div>
      <div style={{fontSize:11.5,color:C.textDim,marginTop:7}}>{d.totals.viewsPerSession} pages or screens per visit · {d.totals.members} signed-in people</div>
      {d.daily.length>1 && (()=>{ const max=Math.max(1,...d.daily.map(x=>x.visitors)); return (<div style={{...adminCard,marginTop:10}}>
        <div style={{fontSize:11.5,fontWeight:700,color:C.pine,marginBottom:8}}>Visitors per day</div>
        <div style={{display:"flex",alignItems:"flex-end",gap:2,height:70,borderBottom:`1px solid ${C.lineSoft}`}}>
          {d.daily.map(x=>(<div key={x.day} title={`${x.day}: ${x.visitors} visitors, ${x.pageviews} page views`} style={{flex:1,background:C.brass,borderRadius:"3px 3px 0 0",height:`${Math.max(4,Math.round(x.visitors/max*100))}%`}}/>))}
        </div>
        <div style={{display:"flex",justifyContent:"space-between",fontSize:10.5,color:C.textFaint,marginTop:3}}><span>{d.daily[0].day}</span><span>{d.daily[d.daily.length-1].day}</span></div>
      </div>); })()}

      {adminHead("From visitor to member","How many people reached each step.")}
      <div style={adminCard}>
        {(()=>{ const top=Math.max(1,d.funnel[0].count); return d.funnel.map((f,i)=>(<div key={f.step} style={{display:"flex",alignItems:"center",gap:8,marginBottom:i<d.funnel.length-1?6:0}}>
          <span style={{flex:"0 0 44%",fontSize:12,color:C.text}}>{f.step}</span>
          <span style={{flex:1,height:10,borderRadius:6,background:C.panelHi,overflow:"hidden"}}><span style={{display:"block",height:"100%",width:`${Math.min(100,Math.round(f.count/top*100))}%`,background:i>=4?C.pine:C.brass}}/></span>
          <span style={{fontSize:11.5,color:C.textDim,fontVariantNumeric:"tabular-nums"}}>{f.count}</span></div>)); })()}
      </div>

      {adminHead("How they find us","Where visits come from, the first page they see, and what they use.")}
      <div style={adminCard}>
        <div style={{fontSize:11.5,fontWeight:700,color:C.pine,marginBottom:7}}>Where they came from</div>
        <AdminBars rows={d.sources}/>
        {adminSub("First page they land on")}
        <AdminBars rows={d.landings}/>
        {adminSub("Devices")}
        <AdminBars rows={d.devices}/>
      </div>

      {adminHead("What they look at","Rivers combine every section of a river.")}
      <div style={adminCard}>
        <div style={{fontSize:11.5,fontWeight:700,color:C.pine,marginBottom:7}}>Rivers <span style={{fontWeight:500,color:C.textFaint}}>· report opens · people</span></div>
        <AdminBars rows={d.rivers} note={r=>` · ${r.visitors} ppl`}/>
        {adminSub(<>Website pages <span style={{fontWeight:500,color:C.textFaint}}>· views · time on page · scrolled</span></>)}
        <AdminBars rows={d.pages} limit={12} note={r=>r.secs!=null?` · ${r.secs}s · ${r.scroll}%`:""}/>
        {adminSub(<>App screens <span style={{fontWeight:500,color:C.textFaint}}>· opens · people</span></>)}
        <AdminBars rows={d.screens} note={r=>` · ${r.visitors} ppl`}/>
      </div>

      {adminHead("What they do","Actions in the app and on the site, then the buttons and links they tap.")}
      <div style={adminCard}>
        <div style={{fontSize:11.5,fontWeight:700,color:C.pine,marginBottom:7}}>Actions <span style={{fontWeight:500,color:C.textFaint}}>· times · people</span></div>
        <AdminBars rows={d.actions} note={r=>` · ${r.visitors} ppl`}/>
        {(d.riverCta||[]).length>0 && <>{adminSub("Subscribe taps on river pages, by river")}<AdminBars rows={d.riverCta} note={r=>` · ${r.visitors} ppl`}/></>}
        {(d.searches||[]).length>0 && <>{adminSub("What people search for in the app")}<AdminBars rows={d.searches} note={r=>` · ${r.visitors} ppl`}/></>}
        {adminSub("Most-tapped buttons and links")}
        <AdminBars rows={d.clicks} limit={allTaps?25:8}/>
        {(d.clicks||[]).length>8 && <button onClick={()=>setAllTaps(v=>!v)} style={{...btn,marginTop:8}}>{allTaps?"Show fewer":"Show all taps"}</button>}
      </div>

      {adminHead("What members log","Created in this period.")}
      <div style={{display:"flex",gap:7,flexWrap:"wrap"}}>
        {adminStat("Catches",d.made.catches)}{adminStat("Trip reports",d.made.trips)}{adminStat("Notes",d.made.notes)}{adminStat("Posts",d.made.posts)}{adminStat("Comments",d.made.comments)}
      </div>
      {(d.recentCatches||[]).length>0 && <div style={{...adminCard,marginTop:10}}>
        <div style={{fontSize:11.5,fontWeight:700,color:C.pine,marginBottom:7}}>Recent catches</div>
        {d.recentCatches.map((c,i)=>(<div key={i} style={{display:"flex",justifyContent:"space-between",gap:8,fontSize:12.5,color:C.text,padding:"2px 0"}}>
          <span>{c.species}{c.sizeInches?` · ${c.sizeInches}"`:""} · {c.river}</span><span style={{color:C.textFaint,flexShrink:0}}>{dt(c.caughtAt)}</span></div>))}
      </div>}

      {adminHead("Recent visits","Tap a visit to see everything they did, in order.")}
      <div style={{display:"flex",flexDirection:"column"}}>{d.sessions.map(v=>(<div key={v.id} style={{borderBottom:`1px solid ${C.lineSoft}`}}>
        <button onClick={()=>showSession(v.id)} style={{display:"flex",justifyContent:"space-between",gap:8,width:"100%",background:"none",border:"none",padding:"8px 2px",cursor:"pointer",textAlign:"left",fontSize:12.5,color:C.text}}>
          <span style={{minWidth:0,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}><b style={{color:C.pine}}>{v.email||"Visitor"}</b> · {v.source||"direct"} · {v.entry||"?"}</span>
          <span style={{flexShrink:0,color:C.textFaint}}>{v.views} views · {tm(v.ended)}</span>
        </button>
        {open===v.id && <div style={{padding:"2px 4px 10px 10px",borderLeft:`2px solid ${C.brass}`,margin:"0 0 8px 4px"}}>
          <div style={{fontSize:11,color:C.textFaint,marginBottom:4}}>{v.device||""}</div>
          {journey===null ? <div style={{fontSize:12,color:C.textFaint}}>Loading…</div>
            : journey.filter(e=>!["visit","landing"].includes(e.type)).map((e,i)=>(<div key={i} style={{display:"flex",gap:8,fontSize:12,lineHeight:1.45,color:C.text,padding:"2px 0"}}>
              <span style={{flex:"0 0 auto",color:C.textFaint,fontVariantNumeric:"tabular-nums"}}>{clock(e.at)}</span><span style={{minWidth:0,wordBreak:"break-word"}}>{evText(e)}</span></div>))}
        </div>}
      </div>))}</div>
    </div>)}
  </div>);
}

// Every customer, 25 at a time, with search, plan filters and the Excel export.
function CustomerList({onOpen,reloadKey}){
  const [q,setQ]=useState(""),[plan,setPlan]=useState(""),[rows,setRows]=useState(null),[total,setTotal]=useState(0),[busy,setBusy]=useState(false);
  const load=async(offset=0)=>{ setBusy(true);
    try{ const d=await proxyJSON(`/api/admin/customers?limit=25&offset=${offset}${q.trim()?`&q=${encodeURIComponent(q.trim())}`:""}${plan?`&plan=${plan}`:""}`);
      setTotal(d.total); setRows(r=>offset?[...(r||[]),...d.rows]:d.rows); }
    catch{ if(!offset) setRows("error"); }
    finally{ setBusy(false); } };
  useEffect(()=>{ const t=setTimeout(()=>load(0),q?300:0); return ()=>clearTimeout(t); },[q,plan,reloadKey]);
  const dt=(iso)=>iso?new Date(iso).toLocaleDateString([], {year:"numeric",month:"short",day:"numeric"}):"";
  const tone={free:C.textFaint,trial:C.brass,monthly:C.pine,yearly:C.pine,gift:C.pine};
  const filters=[["","All"],["free","Free"],["trial","Trial"],["monthly","Monthly"],["yearly","Yearly"],["gift","Gift"]];
  return (<div>
    <div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center",marginBottom:8}}>
      <input value={q} onChange={e=>setQ(e.target.value)} placeholder="Search email or username" style={{flex:"1 1 200px",minWidth:0,padding:"9px 11px",borderRadius:8,border:`1px solid ${C.line}`,background:C.bone,color:C.text,fontFamily:sans,fontSize:14}}/>
      <ExportCustomersButton q={q.trim()} plan={plan}/>
    </div>
    <div style={{display:"flex",gap:6,flexWrap:"wrap",alignItems:"center",marginBottom:6}}>
      {filters.map(([k,l])=>(<button key={k} onClick={()=>setPlan(k)} style={{...notePill,cursor:"pointer",background:plan===k?C.pine:C.bone,color:plan===k?"#fff":C.textDim,borderColor:plan===k?C.pine:C.line}}>{l}</button>))}
      {rows&&rows!=="error" && <span style={{marginLeft:"auto",fontSize:12,color:C.textDim}}>{total} {total===1?"person":"people"}</span>}
    </div>
    {rows==null ? <div style={{fontSize:13,color:C.textFaint,padding:"12px 0"}}>Loading…</div>
      : rows==="error" ? <div style={{fontSize:13,color:C.brick,padding:"12px 0"}}>Couldn't load customers.</div>
      : !rows.length ? <div style={{fontSize:13,color:C.textFaint,padding:"12px 0"}}>No one matches.</div>
      : (<div style={{display:"flex",flexDirection:"column"}}>
        {rows.map(u=>(<button key={u.id} onClick={()=>onOpen(u.email)} style={{display:"block",textAlign:"left",width:"100%",background:"none",border:"none",borderBottom:`1px solid ${C.lineSoft}`,padding:"9px 2px",cursor:"pointer",color:C.text}}>
          <div style={{display:"flex",justifyContent:"space-between",gap:8,alignItems:"baseline"}}>
            <span style={{minWidth:0,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap",fontSize:13,fontWeight:600}}>{u.email}{u.username?<span style={{fontWeight:400,color:C.textDim}}> · {u.username}</span>:null}</span>
            <span style={{flexShrink:0,fontSize:11.5,fontWeight:700,color:tone[u.plan]||C.textDim}}>{u.planLabel}</span>
          </div>
          <div style={{fontSize:11.5,color:C.textDim,marginTop:3,lineHeight:1.45}}>
            {[`Joined ${dt(u.registered)}`, u.source&&`from ${u.source}`, u.device||u.lastDevice, u.topRiver&&`likes ${u.topRiver}`, u.emailOptOut&&"unsubscribed"].filter(Boolean).join(" · ")}
          </div>
        </button>))}
        {rows.length<total && <button disabled={busy} onClick={()=>load(rows.length)} style={{...btnBig,justifyContent:"center",marginTop:10}}>{busy?"Loading…":`See more (${total-rows.length} more)`}</button>}
      </div>)}
  </div>);
}

function BillingToolsAdmin(){
  const [recEmail,setRecEmail]=useState(""),[recBusy,setRecBusy]=useState(false),[recOut,setRecOut]=useState(null);
  const reconcile=async(all)=>{ setRecBusy(true); setRecOut(null);
    try{ const body = all ? {} : { email: recEmail.trim() };
      setRecOut(await proxyJSON("/api/admin/reconcile",{method:"POST",body})); }
    catch(e){ setRecOut({error: (e&&e.info&&e.info.error)||"Failed. Are you signed in as the admin?"}); }
    finally{ setRecBusy(false); } };
  return (<div>
    <div style={{fontSize:12,color:C.textDim,lineHeight:1.5,marginBottom:8}}>Re-sync members from live Stripe. This repairs anyone whose access drifted. Enter an email to fix one, or sweep everyone.</div>
    <div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center"}}>
      <input value={recEmail} onChange={e=>setRecEmail(e.target.value)} placeholder="member@email.com" style={{flex:"1 1 160px",minWidth:0,padding:"9px 11px",borderRadius:8,border:`1px solid ${C.line}`,background:C.bone,color:C.text,fontFamily:sans,fontSize:14}}/>
      <button disabled={recBusy||!recEmail.trim()} onClick={()=>reconcile(false)} style={{...btn,borderColor:C.pine,color:C.pine,padding:"9px 13px",opacity:(recBusy||!recEmail.trim())?0.5:1}}>Fix member</button>
      <button disabled={recBusy} onClick={()=>{ if(window.confirm("Re-sync ALL members from Stripe?")) reconcile(true); }} style={{...btn,borderColor:C.brass,color:C.brickDeep,padding:"9px 13px",opacity:recBusy?0.5:1}}>Sweep all</button>
    </div>
    {recBusy && <div style={{fontSize:12.5,color:C.textDim,marginTop:8}}>Syncing with Stripe…</div>}
    {recOut && (recOut.error
      ? <div style={{fontSize:12.5,color:C.brick,marginTop:8}}>{recOut.error}</div>
      : <div style={{marginTop:8,padding:"9px 11px",background:C.panel,border:`1px solid ${C.lineSoft}`,borderRadius:9}}>
          <div style={{fontSize:12,fontWeight:700,color:C.pine,marginBottom:4}}>Reconciled {recOut.reconciled}</div>
          {(recOut.results||[]).map((r,i)=>(<div key={i} style={{display:"flex",justifyContent:"space-between",gap:8,fontSize:12,color:C.text}}>
            <span style={{minWidth:0,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{r.email}</span>
            <span style={{flexShrink:0,color:r.action==="error"?C.brick:r.entitlement==="free"?C.textFaint:C.pine,fontWeight:700}}>{r.action==="error"?r.error:`${r.action} · ${r.entitlement||r.status||"none"}`}</span>
          </div>))}
        </div>)}
  </div>);
}

const ADMIN_TABS=[["members","Members"],["traffic","Traffic"],["integrations","Integrations"],["blog","Blog"]];
function AdminSheet({onClose}){
  useScrollLock();
  const [tab,setTab]=useState("members");
  const [d,setD]=useState(null);
  const [profileEmail,setProfileEmail]=useState(null),[reloadKey,setReloadKey]=useState(0);
  const loadOverview=()=>proxyJSON("/api/admin/overview").then(setD).catch(()=>setD({error:true}));
  useEffect(()=>{ loadOverview(); },[]);
  const panelRef=useRef(null);
  const pick=(k)=>{ setTab(k); if(panelRef.current) panelRef.current.scrollTop=0; };
  return (<div onClick={onClose} style={sheetOverlay}>
    <div ref={panelRef} onClick={e=>e.stopPropagation()} style={{...sheetPanel,maxWidth:640,maxHeight:"90vh",paddingTop:0}}>
      <div style={{position:"sticky",top:0,zIndex:2,background:C.panel,margin:"0 -18px",padding:"12px 18px 0",borderBottom:`1px solid ${C.lineSoft}`}}>
        <div style={{width:38,height:4,borderRadius:4,background:"#D5CCB8",margin:"0 auto 10px"}}/>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"baseline",gap:8}}>
          <div style={{fontFamily:serif,fontSize:19,fontWeight:700,color:C.pine}}>Admin dashboard</div>
          <button onClick={onClose} aria-label="Close" style={{background:"none",border:"none",cursor:"pointer",color:C.textDim,padding:4}}><Icon name="close" size={18}/></button>
        </div>
        <div role="tablist" style={{display:"flex",gap:4,overflowX:"auto",marginTop:8,scrollbarWidth:"none"}}>
          {ADMIN_TABS.map(([k,l])=>(<button key={k} role="tab" aria-selected={tab===k} onClick={()=>pick(k)} style={{flex:"0 0 auto",background:"none",border:"none",borderBottom:`3px solid ${tab===k?C.brass:"transparent"}`,padding:"8px 10px 9px",cursor:"pointer",fontFamily:sans,fontSize:13.5,fontWeight:tab===k?700:500,color:tab===k?C.pine:C.textDim}}>{l}</button>))}
        </div>
      </div>

      {tab==="members" && <div>
        {adminHead("Members and sign-ups")}
        {!d ? <div style={{fontSize:13,color:C.textFaint}}>Loading…</div>
          : d.error ? <div style={{fontSize:13,color:C.brick}}>Couldn't load. Are you signed in as the admin?</div>
          : <div style={{display:"flex",gap:7,flexWrap:"wrap"}}>
              {adminStat("Users",d.users.total,`+${d.users.new7d} this week`)}
              {adminStat("Members",d.members.active)}
              {adminStat("On trial",d.members.trialing)}
              {adminStat("New (30 days)",d.users.new30d)}
            </div>}
        <div style={{...adminCard,marginTop:12}}><MailerLiteAdmin/></div>
        {adminHead("All customers","Newest first. Tap someone to see their full profile.")}
        <CustomerList onOpen={setProfileEmail} reloadKey={reloadKey}/>
      </div>}

      {tab==="traffic" && <div style={{paddingTop:12}}><TrafficAdmin/></div>}

      {tab==="integrations" && <div>
        {adminHead("Seasons")}<SeasonAdmin/>
        {adminHead("Run tracker notes")}<RunNotesAdmin/>
        {adminHead("Ontario regulations sync")}<RegsAdmin/>
        {adminHead("Billing tools (Stripe)")}<BillingToolsAdmin/>
        {adminHead("Security policy reports","Report-only: nothing is blocked. This is what an enforced policy would have blocked in the last 7 days. Enforce it once this list is only noise.")}<CspAdmin/>
      </div>}

      {tab==="blog" && <div>{adminHead("Blog")}<BlogAdmin/></div>}

      <button onClick={onClose} style={{...btnBig,width:"100%",justifyContent:"center",marginTop:20}}>Close</button>
    </div>
    {profileEmail && <UserProfileSheet email={profileEmail} onClose={()=>setProfileEmail(null)} onDeleted={()=>{ setProfileEmail(null); loadOverview(); setReloadKey(k=>k+1); }}/>}
  </div>);
}

// Excel file of every customer: email, username, plan, sign-up date, device,
// how they found us and the rivers they care about.
function ExportCustomersButton({q,plan}){
  const [busy,setBusy]=useState(false),[err,setErr]=useState("");
  const run=async()=>{ setBusy(true); setErr("");
    try{ const qs=new URLSearchParams(); if(q) qs.set("q",q); if(plan) qs.set("plan",plan);
      const r=await fetch(`${API_BASE}/api/admin/customers/export.xlsx${qs.toString()?`?${qs}`:""}`,{credentials:"include"});
      if(!r.ok) throw new Error(String(r.status));
      const name=((r.headers.get("Content-Disposition")||"").match(/filename="([^"]+)"/)||[])[1]||"muddy-york-customers.xlsx";
      const url=URL.createObjectURL(await r.blob()); const a=document.createElement("a"); a.href=url; a.download=name;
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(url),4000);
      logEvent("admin_export","customers"); }
    catch{ setErr("Couldn't export. Try again."); }
    finally{ setBusy(false); } };
  return (<span style={{display:"inline-flex",alignItems:"center",gap:8}}>
    <button disabled={busy} onClick={run} style={{...btnBig,padding:"8px 12px",opacity:busy?0.6:1}}><Icon name="download" size={14}/>{busy?"Preparing…":(q||plan)?"Export these to Excel":"Export all to Excel"}</button>
    {err && <span style={{fontSize:12,color:C.brick}}>{err}</span>}
  </span>);
}

function MailerLiteAdmin(){
  const [st,setSt]=useState(null),[busy,setBusy]=useState(false),[out,setOut]=useState(null);
  useEffect(()=>{ proxyJSON("/api/admin/mailerlite").then(setSt).catch(()=>setSt({error:true})); },[]);
  const sync=async()=>{ setBusy(true); setOut(null);
    try{ setOut(await proxyJSON("/api/admin/mailerlite/sync",{method:"POST"})); }
    catch(e){ setOut({error:(e&&e.info&&e.info.error)||"Sync failed. Try again."}); }
    finally{ setBusy(false); } };
  if(!st) return <div style={{fontSize:12.5,color:C.textFaint}}>Checking…</div>;
  if(!st.connected) return <div style={{fontSize:12.5,color:C.textDim,lineHeight:1.5}}><b style={{color:C.pine}}>MailerLite not connected.</b> Add <b>MAILERLITE_API_KEY</b> in Render's environment settings and every user who hasn't unsubscribed is copied to the "{st.group||"Muddy York app users"}" group, and kept up to date every 6 hours.</div>;
  return (<div>
    <div style={{display:"flex",gap:10,alignItems:"center",flexWrap:"wrap"}}>
      <span style={{flex:"1 1 220px",fontSize:12.5,color:C.textDim,lineHeight:1.5}}><b style={{color:C.pine}}>MailerLite connected.</b> New sign-ups go to the "{st.group}" group straight away, and the whole list refreshes every 6 hours. Unsubscribes stay in step both ways.</span>
      <button disabled={busy} onClick={sync} style={{...btnBig,padding:"8px 12px",opacity:busy?0.6:1}}>{busy?"Syncing…":"Sync now"}</button>
    </div>
    {out && (out.error ? <div style={{fontSize:12.5,color:C.brick,marginTop:8}}>{out.error}</div>
      : <div style={{fontSize:12.5,color:C.pine,marginTop:8}}>Synced {out.synced} subscribed, {out.unsubscribed} marked unsubscribed{out.optedOutFromMailerLite?`, ${out.optedOutFromMailerLite} unsubscribed in MailerLite`:""}{out.failed?`, ${out.failed} failed`:""}.</div>)}
  </div>);
}
// Blog posts for muddyyorkfishing.ca/blog: list, write, edit, publish, delete.
function BlogAdmin(){
  const [posts,setPosts]=useState(null),[editing,setEditing]=useState(null); // editing: post object | {} for new
  const load=()=>proxyJSON("/api/admin/blog").then(r=>setPosts(r.posts||[])).catch(()=>setPosts("error"));
  useEffect(()=>{ load(); },[]);
  if(editing) return <BlogEditor post={editing} onDone={()=>{ setEditing(null); load(); }}/>;
  if(posts===null) return <div style={{fontSize:12.5,color:C.textFaint}}>Loading…</div>;
  if(posts==="error") return <div style={{fontSize:12.5,color:C.brick}}>Couldn't load posts.</div>;
  return (<div>
    <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:10,marginBottom:8}}>
      <div style={{fontSize:12.5,color:C.textDim}}>{posts.filter(p=>p.status==="published").length} published · {posts.filter(p=>p.status!=="published").length} drafts · <a href="/blog/" target="_blank" rel="noopener noreferrer" style={{color:C.pine,fontWeight:700}}>View blog</a></div>
      <button onClick={()=>setEditing({})} style={{...btn,background:C.pine,borderColor:C.pine,color:C.headText,padding:"8px 12px",display:"inline-flex",alignItems:"center",gap:5}}><Icon name="plus" size={14}/>New post</button>
    </div>
    {posts.length===0 ? <div style={{fontSize:12.5,color:C.textDim}}>No posts yet — write your first one.</div>
      : <div style={{display:"flex",flexDirection:"column",gap:6}}>{posts.map(p=>(
        <button key={p.id} onClick={()=>setEditing(p)} style={{display:"flex",alignItems:"center",gap:10,width:"100%",textAlign:"left",padding:"9px 11px",background:C.panel,border:`1px solid ${C.lineSoft}`,borderRadius:9,cursor:"pointer"}}>
          {p.coverUrl ? <img src={p.coverUrl} alt="" style={{width:52,height:36,objectFit:"cover",borderRadius:5,flexShrink:0}}/> : <div style={{width:52,height:36,borderRadius:5,background:C.bone,flexShrink:0}}/>}
          <div style={{flex:1,minWidth:0}}>
            <div style={{fontSize:13.5,fontWeight:700,color:C.text,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{p.title}</div>
            <div style={{fontSize:11.5,color:C.textDim}}>/blog/{p.slug}/ · edited {fmtChecked(p.updatedAt)}</div>
          </div>
          <RegPill tone={p.status==="published"?"green":"amber"} label={p.status==="published"?"Published":"Draft"}/>
        </button>))}</div>}
  </div>);
}
const slugOf=(s)=>String(s||"").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g,"").replace(/[^a-z0-9]+/g,"-").replace(/^-+|-+$/g,"").slice(0,80);
function BlogEditor({post,onDone}){
  const isNew=!post.id;
  const [f,setF]=useState({title:post.title||"",slug:post.slug||"",excerpt:post.excerpt||"",body:post.body||"",coverUrl:post.coverUrl||"",coverAlt:post.coverAlt||""});
  const [slugTouched,setSlugTouched]=useState(!isNew);
  const [status,setStatus]=useState(post.status||"draft");
  const [id,setId]=useState(post.id||null);
  const [busy,setBusy]=useState(""),[err,setErr]=useState(""),[msg,setMsg]=useState("");
  const bodyRef=useRef(null);
  const set=(k,v)=>setF(p=>({...p,[k]:v,...(k==="title"&&!slugTouched?{slug:slugOf(v)}:{})}));
  const inp={width:"100%",padding:"9px 11px",borderRadius:8,border:`1px solid ${C.line}`,background:"#fff",color:C.text,fontFamily:sans,fontSize:14,boxSizing:"border-box"};
  const label=(t,hint)=>(<div style={{margin:"12px 0 5px"}}>
    <div style={{fontFamily:sans,fontSize:11,fontWeight:700,letterSpacing:0.4,textTransform:"uppercase",color:C.textDim}}>{t}</div>
    {hint&&<div style={{fontFamily:sans,fontSize:11.5,color:C.textFaint,marginTop:2,overflowWrap:"anywhere"}}>{hint}</div>}</div>);
  const upload=async(file,then)=>{ if(!file) return; setBusy("upload"); setErr("");
    try{ const r=await cloudinaryUpload(file,"/api/admin/blog/image-sign"); then(r.url); }
    catch(e){ setErr((e&&e.message)||"Upload failed."); } finally{ setBusy(""); } };
  const insertImage=(url)=>{ const el=bodyRef.current, md=`\n\n![Describe the photo](${url})\n\n`;
    const at=el?el.selectionStart:f.body.length; set("body",f.body.slice(0,at)+md+f.body.slice(at)); };
  const save=async(nextStatus)=>{ setBusy("save"); setErr(""); setMsg("");
    const body={...f,status:nextStatus};
    try{ const r=id ? await proxyJSON(`/api/admin/blog/${id}`,{method:"PATCH",body}) : await proxyJSON("/api/admin/blog",{method:"POST",body});
      setId(r.post.id); setStatus(r.post.status); setF(p=>({...p,slug:r.post.slug})); setSlugTouched(true);
      setMsg(nextStatus==="published"?"Published.":"Saved as draft."); }
    catch(e){ setErr((e&&e.info&&e.info.error)||"Couldn't save — try again."); } finally{ setBusy(""); } };
  const del=async()=>{ if(!id||!window.confirm(`Delete "${f.title}"? This can't be undone.`)) return;
    setBusy("delete"); try{ await proxyJSON(`/api/admin/blog/${id}`,{method:"DELETE"}); onDone(); }catch{ setErr("Couldn't delete — try again."); setBusy(""); } };
  const live=status==="published";
  return (<div style={{padding:"12px 12px 14px",background:C.panel,border:`1px solid ${C.line}`,borderRadius:11}}>
    <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:8}}>
      <button onClick={onDone} style={{background:"none",border:"none",color:C.pine,fontWeight:700,cursor:"pointer",padding:0,fontSize:13}}>← All posts</button>
      <RegPill tone={live?"green":"amber"} label={live?"Published":"Draft"}/>
    </div>
    {label("Title")}
    <input style={{...inp,fontSize:16,fontWeight:700}} value={f.title} maxLength={140} placeholder="e.g. Fall steelhead on the Credit: where to start" onChange={e=>set("title",e.target.value)}/>
    {label("Web address", `muddyyorkfishing.ca/blog/${f.slug||"…"}/`)}
    <input style={inp} value={f.slug} placeholder="auto from the title" onChange={e=>{ setSlugTouched(true); setF(p=>({...p,slug:slugOf(e.target.value)})); }}/>
    {label("Summary", `${f.excerpt.length}/158 — shown in Google and on the blog page`)}
    <textarea style={{...inp,minHeight:58,resize:"vertical"}} value={f.excerpt} maxLength={300} placeholder="One or two sentences on what readers will learn." onChange={e=>set("excerpt",e.target.value)}/>
    {label("Featured image")}
    {f.coverUrl && <img src={f.coverUrl} alt="" style={{width:"100%",maxHeight:200,objectFit:"cover",borderRadius:8,display:"block",marginBottom:6}}/>}
    <div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center"}}>
      <label style={{...btn,borderColor:C.pine,color:C.pine,padding:"8px 12px",cursor:"pointer",display:"inline-flex",alignItems:"center",gap:5}}>
        <Icon name="download" size={14} style={{transform:"rotate(180deg)"}}/>{busy==="upload"?"Uploading…":f.coverUrl?"Replace image":"Upload image"}
        <input type="file" accept="image/*" style={{display:"none"}} onChange={e=>upload(e.target.files&&e.target.files[0],u=>set("coverUrl",u))}/>
      </label>
      {f.coverUrl && <button onClick={()=>set("coverUrl","")} style={{...btn,borderColor:C.line,color:C.textDim,padding:"8px 12px"}}>Remove</button>}
    </div>
    <input style={{...inp,marginTop:6}} value={f.coverUrl} placeholder="…or paste an https:// image link" onChange={e=>set("coverUrl",e.target.value.trim())}/>
    <input style={{...inp,marginTop:6}} value={f.coverAlt} maxLength={200} placeholder="Describe the image (for Google and screen readers)" onChange={e=>set("coverAlt",e.target.value)}/>
    {label("Post", "## Heading · **bold** · *italic* · [link](https://…) · - list")}
    <textarea ref={bodyRef} style={{...inp,minHeight:240,resize:"vertical",fontFamily:mono,fontSize:13,lineHeight:1.55}} value={f.body} placeholder={"Write the post here.\n\n## A heading\n\nA paragraph with **bold** words and a [link](https://muddyyorkfishing.ca/rivers/)."} onChange={e=>set("body",e.target.value)}/>
    <label style={{display:"inline-flex",alignItems:"center",gap:5,fontSize:12.5,color:C.pine,fontWeight:700,cursor:"pointer",marginTop:6}}>
      <Icon name="plus" size={13}/>{busy==="upload"?"Uploading…":"Add a photo into the post"}
      <input type="file" accept="image/*" style={{display:"none"}} onChange={e=>upload(e.target.files&&e.target.files[0],insertImage)}/>
    </label>
    {err && <div role="alert" style={{fontSize:12.5,color:C.brick,marginTop:10}}>{err}</div>}
    {msg && <div style={{fontSize:12.5,color:C.pine,marginTop:10,fontWeight:700}}>{msg} {id && <a href={`/blog/${f.slug}/${live?"":"?preview=1"}`} target="_blank" rel="noopener noreferrer" style={{color:C.pine}}>{live?"View post":"Preview"}</a>}</div>}
    <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8,marginTop:12}}>
      <button disabled={!!busy} onClick={()=>save("draft")} style={{...btn,borderColor:C.line,color:C.pine,padding:"10px",opacity:busy?0.6:1}}>{busy==="save"?"Saving…":live?"Unpublish":"Save draft"}</button>
      <button disabled={!!busy} onClick={()=>save("published")} style={{...btn,background:C.pine,borderColor:C.pine,color:C.headText,padding:"10px",opacity:busy?0.6:1}}>{busy==="save"?"Saving…":live?"Update post":"Publish"}</button>
    </div>
    {id && <button disabled={!!busy} onClick={del} style={{background:"none",border:"none",color:C.brick,cursor:"pointer",fontSize:12.5,fontWeight:700,marginTop:10,padding:0}}>Delete post</button>}
  </div>);
}
// Health of the ontario.ca regulations sync: last check per zone, recent
// official changes, and app sections whose official entry no longer matches.
function RegsAdmin(){
  const [d,setD]=useState(null),[busy,setBusy]=useState(false),[out,setOut]=useState(null);
  const load=()=>proxyJSON("/api/admin/regs").then(setD).catch(()=>setD({error:true}));
  useEffect(()=>{ load(); },[]);
  const run=async()=>{ setBusy(true); setOut(null);
    try{ setOut(await proxyJSON("/api/admin/regs/sync",{method:"POST"})); await load(); }
    catch{ setOut({error:true}); } finally{ setBusy(false); } };
  if(!d) return <div style={{fontSize:12.5,color:C.textFaint}}>Loading…</div>;
  if(d.error) return <div style={{fontSize:12.5,color:C.brick}}>Couldn't load the sync status.</div>;
  const ok=d.zones.filter(z=>!z.missing&&!z.lastError);
  const lastCheck=ok.length?new Date(Math.min(...ok.map(z=>+new Date(z.checkedAt)))):null;
  const failing=d.zones.filter(z=>z.missing||z.lastError);
  const row={fontSize:12,color:C.text,lineHeight:1.5};
  return (<div>
    <div style={{fontSize:12.5,color:C.text,lineHeight:1.5}}>
      {ok.length}/20 zone pages current{lastCheck?` · oldest check ${fmtChecked(lastCheck.toISOString())}`:""}. Checked automatically twice a day; you're emailed when Ontario changes anything.
    </div>
    {failing.length>0 && <div style={{...row,color:C.brick,marginTop:6}}>{failing.map(z=>`Zone ${z.zone}: ${z.missing?"not loaded yet":z.lastError}`).join(" · ")}</div>}
    {d.unmatched.length>0 && (<div style={{marginTop:8,padding:"9px 11px",background:`${C.brick}10`,border:`1px solid ${C.brick}44`,borderRadius:9}}>
      <div style={{fontSize:12,fontWeight:700,color:C.brick,marginBottom:4}}>Needs review — showing "Check regs" until fixed</div>
      {d.unmatched.map((u,i)=><div key={i} style={row}>{u.id} · {u.stretch}: {u.spec}</div>)}
    </div>)}
    {d.changes.length>0 && (<div style={{marginTop:8}}>
      <div style={{fontSize:12,fontWeight:700,color:C.pine,marginBottom:4}}>Recent official changes</div>
      {d.changes.slice(0,6).map(c=>(<details key={c.id} style={{marginBottom:4}}>
        <summary style={{...row,cursor:"pointer"}}>Zone {c.zone} · {fmtChecked(c.detectedAt)} · +{c.added.length} / −{c.removed.length}</summary>
        {c.added.map((x,i)=><div key={"a"+i} style={{...row,color:C.pine}}>+ {x}</div>)}
        {c.removed.map((x,i)=><div key={"r"+i} style={{...row,color:C.brick}}>− {x}</div>)}
      </details>))}
    </div>)}
    <button disabled={busy} onClick={run} style={{...btn,borderColor:C.pine,color:C.pine,padding:"9px 13px",marginTop:10,opacity:busy?0.5:1}}>{busy?"Checking ontario.ca…":"Check now"}</button>
    {out && (out.error ? <div style={{...row,color:C.brick,marginTop:6}}>Check failed — try again.</div>
      : <div style={{...row,marginTop:6}}>Checked {out.checked}/20 · {out.changed.length?`changed: ${out.changed.map(c=>"Zone "+c.zone).join(", ")}`:"no changes"}{out.failed.length?` · ${out.failed.length} couldn't be read`:""}.</div>)}
  </div>);
}
function UserProfileSheet({email,onClose,onDeleted}){
  const [p,setP]=useState(null),[busy,setBusy]=useState(false),[err,setErr]=useState("");
  useEffect(()=>{ let live=true; proxyJSON(`/api/admin/user?email=${encodeURIComponent(email)}`).then(x=>{ if(live) setP(x); }).catch(()=>{ if(live) setP({error:true}); }); return ()=>{live=false;}; },[email]);
  const head=(t)=>(<div style={{fontFamily:sans,fontSize:10,letterSpacing:1,textTransform:"uppercase",fontWeight:700,color:C.brass,margin:"16px 0 7px"}}>{t}</div>);
  const kv=(k,v)=>v!=null&&v!==""?(<div style={{display:"flex",gap:8,justifyContent:"space-between",fontSize:12.5,color:C.text,padding:"3px 0"}}><span style={{color:C.textDim,flexShrink:0}}>{k}</span><span style={{minWidth:0,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap",textAlign:"right"}}>{v}</span></div>):null;
  const when=(iso)=>{ try{ return new Date(iso).toLocaleString([], {month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"}); }catch{ return iso; } };
  const del=async()=>{ if(!window.confirm(`Permanently delete ${email} and ALL their data? This cannot be undone.`)) return;
    setBusy(true); setErr("");
    try{ await proxyJSON(`/api/admin/user?email=${encodeURIComponent(email)}`,{method:"DELETE"}); onDeleted&&onDeleted(); }
    catch(e){ setErr((e&&e.info&&e.info.error)||"Couldn't delete — try again."); setBusy(false); } };
  return (<div onClick={onClose} style={{...sheetOverlay,zIndex:9200}}>
    <div onClick={e=>e.stopPropagation()} style={{...sheetPanel,maxWidth:560}}>
      <div style={{width:38,height:4,borderRadius:4,background:"#D5CCB8",margin:"0 auto 12px"}}/>
      {!p ? <div style={{fontSize:13,color:C.textFaint,padding:"14px 0"}}>Loading…</div>
       : p.error ? <div style={{fontSize:13,color:C.brick,padding:"14px 0"}}>Couldn't load this profile.</div>
       : (<div>
        <div style={{display:"flex",gap:12,alignItems:"center"}}>
          <Avatar src={p.user.avatarUrl} size={48}/>
          <div style={{minWidth:0}}>
            <div style={{fontFamily:serif,fontSize:18,fontWeight:700,color:C.pine}}>{p.user.displayName||"(no name)"}</div>
            <div style={{fontSize:12.5,color:C.textDim,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{p.user.email}</div>
          </div>
        </div>
        {head("Account")}
        {kv("Joined",when(p.user.createdAt))}
        {kv("Sign-in",p.user.provider)}
        {kv("Email verified",p.user.emailVerified?"Yes":"No")}
        {head("Membership")}
        {kv("Access",p.membership.entitlement)}
        {kv("Stripe status",p.membership.status||"—")}
        {kv("Renews / ends",p.membership.currentPeriodEnd?when(p.membership.currentPeriodEnd):"—")}
        {head("How they arrived")}
        {p.acquisition ? (<>
          {kv("Source",p.acquisition.source)}
          {kv("Campaign",p.acquisition.utmCampaign)}
          {kv("UTM medium",p.acquisition.utmMedium)}
          {kv("First page",p.acquisition.landing)}
          {kv("Referrer",p.acquisition.referrer)}
          {kv("Device",p.acquisition.device?`${p.acquisition.device.type} · ${p.acquisition.device.os} · ${p.acquisition.device.browser}${p.acquisition.device.standalone?" · installed":""}`:null)}
          {kv("First seen",when(p.acquisition.firstSeen))}
        </>) : <div style={{fontSize:12.5,color:C.textFaint}}>No acquisition data (signed up before tracking, or blocked).</div>}
        {head("Content")}
        <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
          {["catches","notes","posts","comments","saved"].map(k=><span key={k} style={notePill}>{k}: {p.content[k]}</span>)}
        </div>
        {p.behaviour.topReaches.length>0 && <>{head("Rivers they check most")}
          <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>{p.behaviour.topReaches.map((r,i)=><span key={i} style={notePill}>{r.ref} · {r.count}</span>)}</div></>}
        {head("Recent activity")}
        <div style={{display:"flex",flexDirection:"column",gap:3,maxHeight:220,overflowY:"auto"}}>
          {p.recentActivity.length===0 ? <div style={{fontSize:12.5,color:C.textFaint}}>No activity yet.</div>
            : p.recentActivity.map((e,i)=>(<div key={i} style={{display:"flex",justifyContent:"space-between",gap:8,fontSize:12,color:C.text,padding:"2px 0"}}>
                <span title={e.type==="js_error"&&e.meta&&e.meta.stack?e.meta.stack:undefined} style={{minWidth:0,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:e.type==="js_error"?"normal":"nowrap"}}>{e.type}{e.type==="js_error"?` · ${errorLabel(e.ref,e.meta)}`:e.ref?` · ${e.ref}`:""}</span>
                <span style={{color:C.textFaint,flexShrink:0}}>{when(e.createdAt)}</span>
              </div>))}
        </div>
        {err && <div style={{fontSize:12.5,color:C.brick,marginTop:10}}>{err}</div>}
        <button disabled={busy} onClick={del} style={{...btn,width:"100%",padding:"11px",marginTop:16,borderColor:C.brick,color:"#fff",background:C.brick,opacity:busy?0.6:1}}>{busy?"Deleting…":"Delete this customer & all their data"}</button>
      </div>)}
      <button onClick={onClose} style={{...btn,borderColor:C.line,color:C.textDim,width:"100%",padding:"11px",marginTop:8}}>Close</button>
    </div>
  </div>);
}
function Drawer({tab,me,onNav,onClose,onAccount,onRadius,onMethod,onBoard,onHelp,onAdmin}){
  useScrollLock();
  useEffect(()=>{ const h=e=>{ if(e.key==="Escape") onClose(); }; window.addEventListener("keydown",h); return ()=>window.removeEventListener("keydown",h); },[onClose]);
  const link=(icon,label,active,onClick)=>(<button onClick={onClick} style={{display:"flex",alignItems:"center",gap:12,width:"100%",textAlign:"left",padding:"11px 12px",borderRadius:9,border:"none",cursor:"pointer",fontFamily:sans,fontSize:14.5,fontWeight:600,background:active?"rgba(212,175,55,.16)":"transparent",color:active?C.brass:"#D6E0D4"}}><Icon name={icon} size={19}/>{label}</button>);
  return (<div onClick={onClose} style={{position:"fixed",inset:0,background:"rgba(15,22,16,.5)",zIndex:2500,display:"flex",justifyContent:"flex-end"}}>
    <div onClick={e=>e.stopPropagation()} style={{width:280,maxWidth:"82%",background:C.cyanDeep,padding:"calc(16px + env(safe-area-inset-top)) 12px calc(20px + env(safe-area-inset-bottom))",display:"flex",flexDirection:"column",gap:2,overflowY:"auto"}}>
      <div style={{display:"flex",gap:11,alignItems:"center",padding:"4px 8px 14px"}}><Crest size={44}/><div><div style={{fontFamily:serif,fontSize:16,fontWeight:700,color:"#EFE9DB"}}>Muddy York</div><div style={{fontFamily:sans,fontSize:9,letterSpacing:2.6,textTransform:"uppercase",color:C.brass,marginTop:3}}>Fishing</div></div></div>
      {link("rivers","Rivers",tab==="rivers",()=>onNav("rivers"))}
      {link("news","News & catches",tab==="news",()=>onNav("news"))}
      {link("notes","My notes",tab==="notes",()=>onNav("notes"))}
      {onBoard && link("save","Recent catches",false,onBoard)}
      <div style={{height:1,background:"rgba(255,255,255,.13)",margin:"9px 2px"}}/>
      {API_BASE && link("account","Profile",tab==="account",onAccount)}
      {onAdmin && link("account","Admin dashboard",false,onAdmin)}
      {link("radius","Search radius",false,onRadius)}
      {link("method","Method & sources",false,onMethod)}
      {onHelp && link("comment","Help & support",false,onHelp)}
      {!isStandalonePWA() && link("download","Install app",false,()=>{ onClose(); window.dispatchEvent(new Event("mk-open-install")); })}
      <div style={{height:1,background:"rgba(255,255,255,.13)",margin:"9px 2px"}}/>
      <div style={{fontFamily:sans,fontSize:12,color:"#8FA394",padding:"8px 12px",lineHeight:1.5}}>Before you fish, confirm open seasons, limits and sanctuary closures in the current Ontario regulations.</div>
      <div style={{fontFamily:sans,fontSize:12,padding:"4px 12px",display:"flex",gap:14}}>
        {[["Contact","/contact/"],["Privacy","/privacy/"],["Terms","/terms/"]].map(([t,h])=><a key={h} href={h} target="_blank" rel="noopener noreferrer" style={{color:"#B7C7B7"}}>{t}</a>)}
      </div>
    </div>
  </div>);
}
// Search every river and creek: the main stretches (with today's score), then
// every other spot we've mapped on that water across Southern Ontario.
function SearchSheet({initial="",ranked,discovered,saved,distOf,onClose,onOpen}){
  useScrollLock();
  const [q,setQ]=useState(initial);
  const [remote,setRemote]=useState({q:"",waters:[],loading:false,error:false});
  const [opening,setOpening]=useState(null);
  const words=useMemo(()=>searchWords(q),[q]);
  useEffect(()=>{
    const t=q.trim();
    if(!API_BASE||!words.length){ setRemote({q:t,waters:[],loading:false,error:false}); return; }
    setRemote(r=>({...r,loading:true}));
    let live=true;
    const h=setTimeout(()=>{ proxyJSON(`/api/search-spots?q=${encodeURIComponent(t)}`)
      .then(d=>{ if(live){ setRemote({q:t,waters:d.waters||[],loading:false,error:false}); logEvent("search",t.slice(0,60),{waters:(d.waters||[]).length}); } })
      .catch(()=>{ if(live) setRemote({q:t,waters:[],loading:false,error:true}); }); },280);
    return ()=>{ live=false; clearTimeout(h); };
  },[q,words.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const scoreOf=useMemo(()=>{ const m={}; ranked.forEach(e=>{ m[e.sec.id]=e.opportunity; }); return m; },[ranked]);
  // Main stretches and spots already on this phone, grouped by river.
  const groups=useMemo(()=>{
    if(!words.length) return [];
    const out=new Map(), add=(name,row)=>{ const g=out.get(name)||{name,rows:[],ids:new Set()}; if(g.ids.has(row.id)) return; g.ids.add(row.id); g.rows.push(row); out.set(name,g); };
    RIVERS.filter(r=>nameMatches(r.river,words)).forEach(r=>add(r.river,{id:r.id,title:r.section,main:true,sec:r}));
    (discovered||[]).filter(r=>nameMatches(r.river,words)).forEach(r=>add(r.river,{id:r.id,title:r.section,sec:r}));
    for(const w of remote.waters){
      const name=out.has(w.name)||!remote.waters.some(x=>x!==w&&x.name===w.name)?w.name:`${w.name} (near ${w.near||"Ontario"})`;
      for(const s of w.spots){ const id="auto-"+s.id; add(name,{id,title:sectionLabel(s),spot:s,sec:{id,river:s.river||s.name,lat:s.lat,lon:s.lon}}); }
    }
    return [...out.values()];
  },[words,discovered,remote.waters]);
  const savedIds=useMemo(()=>new Set((saved||[]).map(s=>s.id)),[saved]);
  const pick=async(row)=>{
    if(opening) return;
    setOpening(row.id);
    const sec=row.spot?await searchedSec(row.spot):row.sec;
    setOpening(null); onClose(); onOpen(sec,q.trim());
  };
  const km=(sec)=>{ const d=distOf&&sec.lat!=null?distOf(sec):null; return d==null?null:`${d<10?d.toFixed(1):Math.round(d)} km`; };
  return (<div onClick={onClose} style={{...sheetOverlay,alignItems:"flex-start"}}>
    <div onClick={e=>e.stopPropagation()} style={{...sheetPanel,maxHeight:"92vh",borderRadius:"0 0 18px 18px",paddingTop:"calc(14px + env(safe-area-inset-top))"}}>
      <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:12}}>
        <div style={{flex:1,display:"flex",alignItems:"center",gap:8,padding:"0 12px",borderRadius:11,border:`1px solid ${C.line}`,background:C.bone,color:C.textDim}}>
          <Icon name="search" size={18}/>
          <input autoFocus value={q} onChange={e=>setQ(e.target.value)} placeholder="Search a river or creek" aria-label="Search a river or creek" enterKeyHint="search"
            style={{flex:1,minWidth:0,padding:"12px 0",border:"none",outline:"none",background:"transparent",color:C.text,fontFamily:sans,fontSize:16}}/>
          {q && <button aria-label="Clear search" onClick={()=>setQ("")} style={{background:"none",border:"none",cursor:"pointer",color:C.textFaint,padding:4,display:"flex"}}><Icon name="close" size={16}/></button>}
        </div>
        <button onClick={onClose} style={{background:"none",border:"none",cursor:"pointer",color:C.pine,fontFamily:sans,fontSize:14.5,fontWeight:700,padding:"8px 2px"}}>Cancel</button>
      </div>
      {!words.length && <div style={{fontSize:13.5,color:C.textDim,lineHeight:1.55,padding:"4px 2px 8px"}}>
        Search any river or creek in Southern Ontario, like <b>Credit River</b> or <b>Bronte Creek</b>. You'll see every stretch on it.
        {(saved||[]).length>0 && <><SectionTitle t="Your saved rivers"/>
          {saved.slice(0,8).map(s=>(<button key={s.id} onClick={()=>{ onClose(); onOpen(RIVERS.find(r=>r.id===s.id)||{id:s.id,river:s.label,section:s.section,lat:s.lat,lon:s.lon,h:s.habitat||{},species:s.species||[],history:s.history??60,region:"Saved",water:"",zone:"Check regs",report:0,reportAge:24,conf:60,note:"",source:s.source||"auto"},"saved"); }} style={searchRow}>
            <span style={{minWidth:0}}><span style={{display:"block",fontFamily:serif,fontSize:15,fontWeight:700,color:C.pine}}>{s.label}</span><span style={{display:"block",fontSize:12.5,color:C.textDim}}>{s.section}</span></span>
            <span style={{display:"flex",transform:"rotate(-90deg)"}}><Icon name="chevron" size={16}/></span></button>))}</>}
      </div>}
      {groups.map(g=>(<div key={g.name} style={{marginBottom:14}}>
        <div style={{display:"flex",alignItems:"baseline",justifyContent:"space-between",gap:8,margin:"4px 2px 6px"}}>
          <span style={{fontFamily:serif,fontSize:18,fontWeight:700,color:C.pine}}>{g.name}</span>
          <span style={{fontSize:12,color:C.textFaint,flexShrink:0}}>{g.rows.length} {g.rows.length===1?"stretch":"stretches"}</span>
        </div>
        {g.rows.map(r=>{ const sc=scoreOf[r.id], d=km(r.sec); return (<button key={r.id} onClick={()=>pick(r)} style={searchRow}>
          <span style={{minWidth:0}}>
            <span style={{display:"block",fontSize:14.5,fontWeight:600,color:C.text}}>{r.title}</span>
            <span style={{display:"block",fontSize:12,color:C.textDim,marginTop:2}}>{[r.main?"Main stretch":null,savedIds.has(r.id)?"Saved":null,d?`${d} away`:null].filter(Boolean).join(" · ")||"Mapped spot"}</span>
          </span>
          {opening===r.id ? <span style={{fontSize:12,color:C.textFaint}}>Opening…</span>
            : sc!=null ? <span style={{fontFamily:serif,fontSize:17,fontWeight:700,color:C.pine,flexShrink:0}}>{sc}</span> : <span style={{display:"flex",transform:"rotate(-90deg)"}}><Icon name="chevron" size={16}/></span>}
        </button>); })}
      </div>))}
      {words.length>0 && remote.loading && <div style={{fontSize:13,color:C.textFaint,padding:"6px 2px"}}>Finding every stretch…</div>}
      {words.length>0 && !remote.loading && !groups.length && <div style={{fontSize:13.5,color:C.textDim,padding:"6px 2px",lineHeight:1.5}}>
        {remote.error?"Search isn't reachable right now. Check your connection and try again.":`No river or creek matches "${q.trim()}". Try part of the name, like "credit".`}</div>}
    </div>
  </div>);
}
const searchRow={width:"100%",display:"flex",alignItems:"center",justifyContent:"space-between",gap:10,padding:"11px 12px",marginBottom:6,borderRadius:11,border:`1px solid ${C.lineSoft}`,background:C.bone,cursor:"pointer",textAlign:"left",fontFamily:sans,color:C.textDim};
function RadiusSheet({current,onPick,onClose}){
  useScrollLock();
  return (<div onClick={onClose} style={sheetOverlay}>
    <div onClick={e=>e.stopPropagation()} style={sheetPanel}>
      <div style={{width:38,height:4,borderRadius:4,background:"#D5CCB8",margin:"0 auto 14px"}}/>
      <div style={{fontFamily:serif,fontSize:18,fontWeight:700,color:C.pine,marginBottom:4}}>Search radius</div>
      <div style={{fontSize:13,color:C.textDim,marginBottom:14,lineHeight:1.5}}>How far around you to look for water. Wider searches take a little longer.</div>
      <div style={{display:"flex",flexDirection:"column",gap:8}}>
        {RADIUS_PRESETS.map(p=>{ const on=radiusLabel(current)===p.label; return (
          <button key={p.m} onClick={()=>onPick(p.m)} style={{display:"flex",alignItems:"center",justifyContent:"space-between",padding:"13px 15px",borderRadius:11,cursor:"pointer",fontFamily:sans,fontSize:15,fontWeight:600,border:`1px solid ${on?C.pine:C.line}`,background:on?"rgba(44,76,59,.08)":"#fff",color:C.pine}}>
            {p.label}{on && <Icon name="check" size={18}/>}</button>); })}
      </div>
    </div>
  </div>);
}
function NotesView({notes,onAddNote,onRemoveNote,userLoc,requestLocation,top,signedIn,syncState}){
  const [f,setF]=useState({title:"",body:"",technique:"",flies:"",species:"",size:""});
  const [pin,setPin]=useState(false);
  const inp={width:"100%",padding:"10px 12px",borderRadius:8,border:`1px solid ${C.line}`,background:C.bone,color:C.text,fontFamily:sans,fontSize:14,marginTop:8};
  const set=(k,v)=>setF(p=>({...p,[k]:v}));
  const submit=()=>{ if(!f.title.trim()&&!f.body.trim()) return;
    const fields={...f}; if(pin&&userLoc){ fields.lat=userLoc.lat; fields.lon=userLoc.lon; }
    onAddNote(fields); setF({title:"",body:"",technique:"",flies:"",species:"",size:""}); setPin(false); };
  const dropPin=()=>{ if(!userLoc) requestLocation(); setPin(true); };
  return (<div>
    <SectionTitle t="Drop a note"/>
    <div style={{background:C.panel,border:`1px solid ${C.line}`,borderRadius:12,padding:14,marginBottom:18}}>
      <input style={inp} placeholder="Title (e.g. Forks pool)" value={f.title} onChange={e=>set("title",e.target.value)}/>
      <textarea style={{...inp,minHeight:70,resize:"vertical"}} placeholder="What happened, water read, conditions…" value={f.body} onChange={e=>set("body",e.target.value)}/>
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8}}>
        <input style={inp} placeholder="Technique" value={f.technique} onChange={e=>set("technique",e.target.value)}/>
        <input style={inp} placeholder="Flies / patterns" value={f.flies} onChange={e=>set("flies",e.target.value)}/>
        <input style={inp} placeholder="Species caught" value={f.species} onChange={e=>set("species",e.target.value)}/>
        <input style={inp} placeholder="Approx size" value={f.size} onChange={e=>set("size",e.target.value)}/>
      </div>
      <div style={{display:"flex",gap:8,marginTop:12,flexWrap:"wrap"}}>
        <button onClick={dropPin} style={{...btnBig,borderColor:pin?C.pine:C.line,color:pin?C.pine:C.textDim}}><Icon name="pin" size={15}/>{pin?(userLoc?"Pinned to here":"Getting GPS…"):"Drop a pin here"}</button>
        <button onClick={submit} style={{...btnBig,background:C.pine,color:C.headText,borderColor:C.pine}}><Icon name="plus" size={15}/>Save note</button>
      </div>
      <div style={{fontSize:11.5,color:C.textFaint,marginTop:9,lineHeight:1.5}}>{signedIn?"Backed up to your account and synced across your devices":"Saved to this device"}. A pin saves your current GPS spot so you can return to the exact place — and helps sharpen the app's spot suggestions.</div>
    </div>


    <div style={{display:"flex",alignItems:"center",justifyContent:"space-between"}}>
      <SectionTitle t="Your notes"/>
      {signedIn && syncState!=="off" && <span style={{fontFamily:sans,fontSize:11,fontWeight:700,letterSpacing:0.3,color:syncState==="synced"?C.pine:C.textDim,display:"inline-flex",alignItems:"center",gap:5}}>
        {syncState==="synced" ? <><Icon name="check" size={13}/>Synced</> : "Backing up…"}</span>}
    </div>
    {notes.length===0
      ? <div style={{fontSize:13.5,color:C.textDim,lineHeight:1.6,marginBottom:18}}>No notes yet. Jot down what worked — technique, flies, the water read — and drop a pin at spots worth returning to. Your logs help tune the app's recommendations.</div>
      : <div style={{display:"flex",flexDirection:"column",gap:10,marginBottom:18}}>
          {notes.map(n=>(<div key={n.id} style={{background:C.panel,border:`1px solid ${C.lineSoft}`,borderRadius:11,padding:14}}>
            <div style={{display:"flex",alignItems:"baseline",gap:8}}><div style={{flex:1,fontFamily:serif,fontSize:16,fontWeight:700,color:C.pine}}>{n.title||"Untitled"}</div><span style={{fontSize:11.5,color:C.textFaint}}>{new Date(n.createdAt).toLocaleDateString([], {month:"short",day:"numeric"})}</span></div>
            {n.body && <div style={{fontSize:13.5,color:C.text,lineHeight:1.55,marginTop:6}}>{n.body}</div>}
            {(n.technique||n.flies||n.species||n.size) && <div style={{display:"flex",gap:6,flexWrap:"wrap",marginTop:9}}>
              {n.technique && <span style={notePill}>{n.technique}</span>}{n.flies && <span style={notePill}>{n.flies}</span>}
              {n.species && <span style={notePill}>{n.species}</span>}{n.size && <span style={notePill}>{n.size}</span>}</div>}
            <div style={{display:"flex",gap:12,alignItems:"center",marginTop:11}}>
              {hasPin(n) && <a href={gmapsPinUrl(n)} target="_blank" rel="noopener noreferrer" style={{display:"inline-flex",alignItems:"center",gap:6,fontSize:12.5,fontWeight:600,color:C.pine,textDecoration:"none"}}><Icon name="pin" size={15}/>Open in Google Maps</a>}
              <div style={{flex:1}}/>
              <button onClick={()=>onRemoveNote(n.id)} style={{background:"none",border:"none",cursor:"pointer",color:C.textFaint,fontSize:12,textDecoration:"underline"}}>delete</button>
            </div>
          </div>))}
        </div>}

    {top && <div style={{background:`${C.cyanDeep}12`,border:`1px solid ${C.cyanDeep}33`,borderRadius:11,padding:13,marginBottom:12}}>
      <div style={{fontFamily:sans,fontSize:9.5,letterSpacing:1,textTransform:"uppercase",fontWeight:700,color:C.pine}}>Today's best read</div>
      <div style={{fontSize:14,color:C.text,marginTop:5}}><b style={{fontFamily:serif,fontSize:16,color:C.pine}}>{top.sec.river}</b> — opportunity {top.opportunity}/100 ({conditionLabel(top.opportunity)}).</div></div>}
    <div style={{background:`${C.amber}14`,border:`1px solid ${C.amber}55`,borderRadius:11,padding:13}}>
      <div style={{fontFamily:sans,fontSize:9.5,letterSpacing:1,textTransform:"uppercase",fontWeight:700,color:C.amberDeep,marginBottom:6}}>Before you fish</div>
      <div style={{fontSize:13,color:C.text,lineHeight:1.55}}>Confirm open seasons, gear and limits in the current Ontario Fishing Regulations for the zone, plus waterbody exceptions and sanctuary closures. When water is warm, the kindest call is often not to target trout at all.</div>
    </div>
  </div>);
}

/* ============================ AUTH / PAYWALL UI =========================== */
function AvatarEditor({me,onAuth}){
  const [busy,setBusy]=useState(false),[err,setErr]=useState("");
  const fileRef=useRef(null);
  const cur=me&&me.user&&me.user.avatarUrl;
  const pick=async(e)=>{ const f=e.target.files&&e.target.files[0]; if(!f) return; setErr(""); setBusy(true);
    try{ const { url }=await cloudinaryUpload(f); await proxyJSON("/me",{method:"PATCH",body:{avatarUrl:url}}); await onAuth(); }
    catch(ex){ setErr(ex.message||"Couldn't upload — try again."); } finally{ setBusy(false); if(fileRef.current) fileRef.current.value=""; } };
  const remove=async()=>{ setBusy(true); try{ await proxyJSON("/me",{method:"PATCH",body:{avatarUrl:""}}); await onAuth(); }catch{} finally{ setBusy(false); } };
  return (<div style={{marginTop:16,paddingTop:14,borderTop:`2px dotted ${C.line}`}}>
    <div style={{fontFamily:sans,fontSize:10,letterSpacing:1,textTransform:"uppercase",fontWeight:700,color:C.brass,marginBottom:8}}>Profile picture</div>
    <div style={{display:"flex",alignItems:"center",gap:12}}>
      <Avatar src={cur} size={52}/>
      <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
        <input ref={fileRef} type="file" accept="image/*" onChange={pick} style={{display:"none"}}/>
        <button disabled={busy} onClick={()=>fileRef.current&&fileRef.current.click()} style={{...btn,borderColor:C.pine,color:C.pine,padding:"8px 12px",opacity:busy?0.6:1}}>{busy?"Uploading…":cur?"Change":"Upload"}</button>
        {cur && <button disabled={busy} onClick={remove} style={{...btn,borderColor:C.line,color:C.textDim,padding:"8px 12px"}}>Remove</button>}
      </div>
    </div>
    {err && <div style={{fontSize:12,color:C.brick,marginTop:8,lineHeight:1.4}}>{err}</div>}
  </div>);
}
// Every account needs a public username (Google sign-ins arrive without one).
// Shown until one is saved; it can't be dismissed, only completed or signed out of.
function UsernameGate({current,onDone,onSignOut}){
  useScrollLock();
  const [name,setName]=useState(""),[busy,setBusy]=useState(false),[err,setErr]=useState("");
  const n=name.trim(), ok=n.length>=2&&n.length<=40;
  const save=async()=>{ if(!ok||busy) return; setErr(""); setBusy(true);
    try{ await proxyJSON("/me",{method:"PATCH",body:{displayName:n}}); await onDone(); }
    catch(e){ setErr(e&&e.info&&e.info.error==="username taken"?"That username is taken. Try another.":"Couldn't save your username. Try again."); }
    finally{ setBusy(false); } };
  const inp={width:"100%",padding:"12px 14px",borderRadius:8,border:`1px solid ${C.line}`,background:"#fff",color:C.text,fontFamily:sans,fontSize:16,marginTop:14,boxSizing:"border-box"};
  return (<div role="dialog" aria-modal="true" aria-label="Choose a username" style={{position:"fixed",inset:0,zIndex:8100,background:C.cyanDeep,display:"flex",flexDirection:"column",alignItems:"center",padding:"calc(24px + env(safe-area-inset-top)) 22px calc(24px + env(safe-area-inset-bottom))",overflowY:"auto",overscrollBehavior:"contain"}}>
    <div style={{margin:"auto 0",width:"100%",maxWidth:380,textAlign:"center"}}>
      <Crest size={64}/>
      <div style={{fontFamily:serif,fontSize:24,fontWeight:700,color:"#EFE9DB",marginTop:12}}>Choose your username</div>
      <div style={{fontSize:13.5,color:"#B7C7B7",lineHeight:1.5,marginTop:6}}>It's shown on your posts and catches. Your email is never shown.</div>
      <input style={inp} autoFocus placeholder="username" value={name} maxLength={40} autoCapitalize="none" autoCorrect="off"
        onChange={e=>setName(e.target.value)} onKeyDown={e=>{ if(e.key==="Enter") save(); }}/>
      {err && <div role="alert" style={{fontSize:12.5,color:"#F3C0B5",marginTop:8,lineHeight:1.4}}>{err}</div>}
      <button disabled={!ok||busy} onClick={save} style={{...gateBtn,background:C.brick,color:"#fff",marginTop:12,opacity:(!ok||busy)?0.6:1}}>{busy?"Saving…":"Continue"}</button>
      {current && <button disabled={busy} onClick={async()=>{ setBusy(true); try{ await proxyJSON("/me",{method:"PATCH",body:{displayName:current}}); await onDone(); }catch(e){ setErr("Couldn't save. Try again."); } finally{ setBusy(false); } }}
        style={{...gateBtn,background:"transparent",border:"1px solid rgba(239,233,219,.4)",color:"#EFE9DB",marginTop:10}}>Keep {current}</button>}
      <button onClick={onSignOut} style={{background:"none",border:"none",color:"#B7C7B7",fontFamily:sans,fontSize:12.5,textDecoration:"underline",cursor:"pointer",marginTop:14}}>Sign out</button>
    </div>
  </div>);
}
function DisplayNameEditor({me,onAuth}){
  const [name,setName]=useState((me&&me.user&&me.user.displayName)||"");
  const [saved,setSaved]=useState(false),[busy,setBusy]=useState(false),[err,setErr]=useState("");
  const inp={width:"100%",padding:"9px 11px",borderRadius:6,border:`1px solid ${C.line}`,background:C.bone,color:C.text,fontFamily:sans,fontSize:13.5,marginTop:8};
  const save=async()=>{ const n=name.trim(); if(!n) return; setErr(""); setBusy(true);
    try{ await proxyJSON("/me",{method:"PATCH",body:{displayName:n}}); setSaved(true); await onAuth(); setTimeout(()=>setSaved(false),2000); }
    catch(e){ setErr(e&&e.info&&e.info.error==="username taken"?"That username is taken — try another.":"Couldn't save your name — try again."); } finally{ setBusy(false); } };
  return (<div style={{marginTop:16,paddingTop:14,borderTop:`2px dotted ${C.line}`}}>
    <div style={{fontFamily:sans,fontSize:10,letterSpacing:1,textTransform:"uppercase",fontWeight:700,color:C.brass,marginBottom:2}}>Display name</div>
    <div style={{fontSize:11,color:C.textDim}}>Shown publicly on your posts. Your email is never shown.</div>
    <input style={inp} placeholder="e.g. Riverdog" value={name} maxLength={40} onChange={e=>setName(e.target.value)}/>
    {err && <div style={{fontSize:12,color:C.brick,marginTop:6}}>{err}</div>}
    <button disabled={busy} onClick={save} style={{...btn,borderColor:C.pine,color:C.pine,width:"100%",padding:"9px",marginTop:8,opacity:busy?0.6:1}}>{saved?"Saved ✓":busy?"Saving…":"Save name"}</button>
  </div>);
}
function BlockedAnglers(){
  const [list,setList]=useState(null);
  useEffect(()=>{ let live=true; proxyJSON("/users/blocked").then(d=>{ if(live) setList(d.blocked||[]); }).catch(()=>{ if(live) setList([]); }); return ()=>{live=false;}; },[]);
  if(!list||list.length===0) return null;
  const unblock=async(id)=>{ setList(prev=>prev.filter(b=>b.id!==id)); try{ await proxyJSON(`/users/${encodeURIComponent(id)}/block`,{method:"DELETE"}); }catch{} };
  return (<div style={{marginTop:16,paddingTop:14,borderTop:`2px dotted ${C.line}`}}>
    <div style={{fontFamily:sans,fontSize:10,letterSpacing:1,textTransform:"uppercase",fontWeight:700,color:C.brass,marginBottom:8}}>Blocked anglers</div>
    <div style={{display:"flex",flexDirection:"column",gap:6}}>
      {list.map(b=>(<div key={b.id} style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:8,fontSize:13,color:C.text}}>
        <span>{b.displayName}</span>
        <button onClick={()=>unblock(b.id)} style={{background:"none",border:"none",cursor:"pointer",color:C.brick,fontSize:12,textDecoration:"underline"}}>Unblock</button>
      </div>))}
    </div>
  </div>);
}
function AlertPrefs(){
  const [p,setP]=useState(null);
  const [push,setPush]=useState("idle"); // idle|on|off|busy|denied|unsupported|unconfigured
  useEffect(()=>{ let live=true; proxyJSON("/alert-prefs").then(d=>{ if(live) setP(d); }).catch(()=>{}); return ()=>{live=false;}; },[]);
  useEffect(()=>{ let live=true; (async()=>{
    if(!pushSupported()){ if(live) setPush("unsupported"); return; }
    try{ const reg=await navigator.serviceWorker.ready; const sub=await reg.pushManager.getSubscription(); if(live) setPush(sub?"on":"off"); }
    catch{ if(live) setPush("off"); }
  })(); return ()=>{live=false;}; },[]);
  if(!p) return null;
  const save=(next)=>{ setP(next); proxyJSON("/alert-prefs",{method:"PUT",body:next}).catch(()=>{}); };
  const togglePush=async()=>{
    if(push==="on"){ setPush("busy"); await disablePush().catch(()=>{}); setPush("off"); return; }
    setPush("busy");
    try{ await enablePush(); setPush("on"); }
    catch(e){ const m=e&&e.message; setPush(m==="denied"?"denied":m==="unconfigured"?"unconfigured":m==="unsupported"?"unsupported":"off"); }
  };
  const note={fontSize:11,color:C.textDim,marginTop:6,lineHeight:1.45};
  return (<div style={{marginTop:12,padding:"12px 13px",background:C.panel,border:`1px solid ${C.lineSoft}`,borderRadius:11}}>
    <div style={{fontFamily:sans,fontSize:10,letterSpacing:1,textTransform:"uppercase",fontWeight:700,color:C.brass,marginBottom:4}}>Alerts for your saved rivers</div>
    <div style={{fontSize:13,color:C.text,display:"flex",justifyContent:"space-between",alignItems:"baseline",marginTop:4}}><span>Alert me when a saved river reaches</span><span style={{fontFamily:serif,fontSize:18,fontWeight:700,color:scoreColor(p.alertThreshold)}}>{p.alertThreshold}</span></div>
    <input type="range" min="50" max="95" step="5" value={p.alertThreshold} aria-label="Alert level" style={{width:"100%",marginTop:8}} onChange={e=>save({...p,alertThreshold:+e.target.value})}/>
    <div style={{...{fontSize:11,color:C.textDim,lineHeight:1.45},display:"flex",justifyContent:"space-between",marginBottom:10}}><span>50 · more alerts</span><span>95 · only the best days</span></div>
    <label style={{display:"flex",alignItems:"center",gap:8,fontSize:13,color:C.text,cursor:"pointer"}}>
      <input type="checkbox" checked={p.alertEmail} onChange={e=>save({...p,alertEmail:e.target.checked})}/> Email me
    </label>
    <label style={{display:"flex",alignItems:"center",gap:8,fontSize:13,color:C.text,cursor:push==="busy"||push==="unsupported"||push==="unconfigured"?"default":"pointer",marginTop:10,opacity:push==="unsupported"||push==="unconfigured"?0.6:1}}>
      <input type="checkbox" checked={push==="on"} disabled={push==="busy"||push==="unsupported"||push==="unconfigured"} onChange={togglePush}/> Push notifications on this device
    </label>
    {push!=="unsupported"&&push!=="unconfigured" && <div style={note}>We check your saved rivers every hour and alert you when one reaches your level: at most twice a week per river, and one message every 12 hours at most. Push also covers likes and comments on your posts.</div>}
    {push==="denied" && <div style={note}>Notifications are blocked. Turn them on for this site in your browser settings.</div>}
    {push==="unsupported" && <div style={note}>This browser can't do push. On iPhone, add the app to your Home Screen first, then enable it here.</div>}
    {push==="unconfigured" && <div style={note}>Push isn't switched on for the server yet.</div>}
  </div>);
}
// Account is a normal in-frame page (top bar + bottom nav stay visible), reached
// from the account button or drawer — not a pop-up.
// Saved rivers on the Profile screen, with today's read for each.
// Redeem a gift membership code from Profile.
function RedeemGift({onAuth}){
  const [code,setCode]=useState(""), [msg,setMsg]=useState(""), [busy,setBusy]=useState(false);
  const go=async()=>{ const c=code.trim(); if(!c) return; setBusy(true); setMsg("");
    try{ await proxyJSON("/gift/redeem",{method:"POST",body:{code:c}}); setMsg("Redeemed. Enjoy your year on the water."); setCode(""); onAuth&&onAuth(); logEvent("gift_redeem"); }
    catch(e){ setMsg((e&&e.info&&e.info.error)||"Couldn't redeem that code."); } finally{ setBusy(false); } };
  return (<div style={{marginTop:22}}>
    <SectionTitle t="Redeem a gift"/>
    <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
      <input value={code} onChange={e=>setCode(e.target.value.toUpperCase())} placeholder="MY-XXXX-XXXX" aria-label="Gift code" autoCapitalize="characters"
        style={{flex:"1 1 180px",minWidth:0,padding:"10px 12px",borderRadius:8,border:`1px solid ${C.line}`,background:"#fff",fontFamily:sans,fontSize:16,letterSpacing:1}}/>
      <button disabled={busy||!code.trim()} onClick={go} style={{...btn,borderColor:C.pine,color:C.pine,opacity:(busy||!code.trim())?0.5:1}}>{busy?"Checking…":"Redeem"}</button>
    </div>
    {msg && <div role="status" style={{fontSize:12.5,color:C.pine,marginTop:8}}>{msg}</div>}
  </div>);
}
function SavedRivers({saved,ranked,distOf,onUnsave,onOpen,goRivers}){
  const evOf=id=>ranked&&ranked.find(e=>e.sec.id===id);
  return (<div style={{marginTop:22}}>
    <SectionTitle t="Saved rivers"/>
    {saved.length===0 ? (
      <div style={{background:C.panel,border:`1px solid ${C.lineSoft}`,borderRadius:10,padding:14,fontSize:13,color:C.textDim,lineHeight:1.5}}>
        No saved rivers yet. Tap <b style={{color:C.pine}}>Save</b> on any river in the list or on the map and it'll show up here. <button onClick={goRivers} style={{background:"none",border:"none",color:C.brick,cursor:"pointer",textDecoration:"underline",fontSize:13,padding:0}}>Browse rivers</button>
      </div>
    ) : (<div style={{display:"flex",flexDirection:"column",gap:8}}>
      {saved.map(s=>{ const ev=evOf(s.id); const d=ev&&distOf?distOf(ev.sec):null;
        return (<div key={s.id} role="button" tabIndex={0} aria-label={`Open today's report for ${s.label}`}
          onClick={()=>onOpen&&onOpen(s)} onKeyDown={e=>{ if((e.key==="Enter"||e.key===" ")&&onOpen){ e.preventDefault(); onOpen(s); } }}
          style={{display:"flex",alignItems:"center",gap:12,padding:"12px 13px",background:C.panel,border:`1px solid ${C.lineSoft}`,borderRadius:11,cursor:onOpen?"pointer":"default"}}>
          {ev ? <span title={conditionLabel(ev.opportunity)} style={{fontFamily:serif,fontSize:19,fontWeight:700,color:scoreColor(ev.opportunity),width:28,textAlign:"center"}}>{ev.opportunity}</span>
              : <span style={{width:28,textAlign:"center",color:C.textFaint}}>–</span>}
          <div style={{flex:1,minWidth:0}}>
            <div style={{fontFamily:serif,fontSize:15,fontWeight:700,color:C.pine}}>{s.label}</div>
            <div style={{fontSize:12.5,color:C.textDim}}>{s.section}{d!=null?` · ${d} km`:""}{ev?` · ${conditionLabel(ev.opportunity)}`:""}</div>
          </div>
          <a href={directionsUrl(s.lat,s.lon)} onClick={e=>e.stopPropagation()} target="_blank" rel="noopener noreferrer" aria-label={`Directions to ${s.label}`} style={{color:C.pine,padding:6,display:"flex"}}><Icon name="map" size={18}/></a>
          <button onClick={e=>{ e.stopPropagation(); onUnsave({id:s.id,river:s.label,section:s.section,lat:s.lat,lon:s.lon}); }} aria-label={`Remove ${s.label}`} style={{background:"none",border:"none",cursor:"pointer",color:C.textFaint,padding:6,display:"flex"}}><Icon name="close" size={16}/></button>
        </div>); })}
    </div>)}
    {saved.length>0 && <AlertPrefs/>}
  </div>);
}
function AccountView({me,onAuth,onLogout,onCheckout,saved=[],ranked,distOf,onUnsave,onOpen,goRivers}){
  const premium=isPremiumMe(me);
  const [err,setErr]=useState("");
  const logout=async()=>{ if(onLogout) return onLogout(); try{ await proxyJSON("/auth/logout",{method:"POST"}); }catch{} await onAuth(); };
  const startCheckout=(plan)=> onCheckout&&onCheckout(plan);
  const portal=async()=>{ setErr(""); try{ const {url}=await proxyJSON("/billing/portal",{method:"POST"}); if(url) window.location=url; }catch{ setErr("Couldn't open billing. Try again."); } };
  if(!(me&&me.user)) return null;
  return (<div>
    <SectionTitle t="Your account"/>
    {me.user.displayName && <div style={{fontFamily:serif,fontSize:18,fontWeight:700,color:C.pine}}>{me.user.displayName}</div>}
    <div style={{fontSize:13.5,color:C.text,marginTop:2}}>{me.user.email}</div>
    <div style={{fontFamily:sans,fontSize:10,letterSpacing:1,textTransform:"uppercase",fontWeight:700,color:C.brass,marginTop:4}}>{entitlementLabel(me)}</div>
    {!premium && <UpgradeCard onPick={startCheckout}/>}
    <AvatarEditor me={me} onAuth={onAuth}/>
    {/* Usernames are set at sign-up and shown above; only an account without one
        (e.g. signed in with Google) gets to pick it here. */}
    {!me.user.displayName && <DisplayNameEditor me={me} onAuth={onAuth}/>}
    <SavedRivers saved={saved} ranked={ranked} distOf={distOf} onUnsave={onUnsave} onOpen={onOpen} goRivers={goRivers}/>
    <RedeemGift onAuth={onAuth}/>
    <BlockedAnglers/>
    {premium && (<div style={{marginTop:16,paddingTop:14,borderTop:`2px dotted ${C.line}`}}>
      <div style={{fontFamily:sans,fontSize:10,letterSpacing:1,textTransform:"uppercase",fontWeight:700,color:C.brass,marginBottom:6}}>Membership</div>
      <div style={{fontSize:12.5,color:C.textDim,lineHeight:1.5,marginBottom:8}}>Change your plan, update your card or cancel. Your access continues to the end of the period you've paid for.</div>
      <button onClick={portal} style={{...btn,borderColor:C.line,color:C.pine,width:"100%",padding:"10px"}}>Manage subscription</button>
      {err&&<div style={{marginTop:8,fontSize:12,color:C.brick,lineHeight:1.4}}>{err}</div>}
    </div>)}
    <button onClick={logout} style={{...btn,borderColor:C.line,color:C.textDim,width:"100%",padding:"10px",marginTop:16,marginBottom:8}}>Sign out</button>
  </div>);
}
const MEMBER_POINTS=["Live map and daily river rankings","Official season status for every stretch","Fly strategies for today's water","Alerts when your saved rivers hit prime"];
const PITCH="30+ rivers and hundreds of spots Ontario-wide with regulations.";
// Free accounts: the membership offer, priced per month so the plans compare.
function UpgradeCard({onPick}){
  return (<div style={{marginTop:14,padding:"14px 14px 12px",background:`${C.brass}14`,border:`1px solid ${C.brass}66`,borderRadius:12}}>
    <div style={{fontFamily:serif,fontSize:16,fontWeight:700,color:C.pine,lineHeight:1.35}}>{PITCH}</div>
    <ul style={{listStyle:"none",padding:0,margin:"10px 0 12px"}}>{MEMBER_POINTS.map(t=>(<li key={t} style={{display:"flex",gap:7,alignItems:"flex-start",fontSize:13,color:C.text,lineHeight:1.45,marginBottom:4}}>
      <span style={{color:C.pine,display:"flex",marginTop:2}}><Icon name="check" size={14}/></span>{t}</li>))}</ul>
    <button onClick={()=>onPick("annual")} style={{...btn,borderColor:C.brick,background:C.brick,color:C.bone,width:"100%",padding:"11px",fontSize:13.5}}>Yearly · {planMonthly("annual")} <span style={{fontWeight:500,opacity:0.85}}>billed {planPrice("annual").replace("/yr"," a year")}</span></button>
    <button onClick={()=>onPick("monthly")} style={{...btn,borderColor:C.line,color:C.pine,width:"100%",padding:"10px",marginTop:8,fontSize:13.5}}>Monthly · {planMonthly("monthly")}</button>
    <div style={{fontSize:11.5,color:C.textDim,marginTop:8,textAlign:"center"}}>{TRIAL_DAYS} days free on either plan. Cancel anytime.</div>
  </div>);
}
function ProfileModal({userId,me,onClose,onOpenProfile,...postProps}){
  useScrollLock();
  const [data,setData]=useState(null),[busy,setBusy]=useState(false);
  const load=useCallback(()=>{ setData(null); proxyJSON(`/users/${encodeURIComponent(userId)}/profile`).then(setData).catch(()=>setData({error:true})); },[userId]);
  useEffect(()=>{ load(); },[load]);
  const prof=data&&data.profile;
  const signedIn=!!(me&&me.user);
  const toggleFollow=async()=>{ if(!signedIn) return postProps.onSignIn&&postProps.onSignIn(); if(!prof) return; setBusy(true);
    try{ await proxyJSON(`/users/${encodeURIComponent(userId)}/follow`,{method:prof.isFollowing?"DELETE":"POST"});
      setData(d=>({...d,profile:{...d.profile,isFollowing:!d.profile.isFollowing,followerCount:d.profile.followerCount+(d.profile.isFollowing?-1:1)}}));
    }catch{} finally{ setBusy(false); } };
  const stat=(n,l)=>(<div style={{textAlign:"center"}}><div style={{fontFamily:serif,fontSize:18,fontWeight:700,color:C.pine}}>{n}</div><div style={{fontFamily:sans,fontSize:10,letterSpacing:0.5,textTransform:"uppercase",color:C.textFaint,fontWeight:700}}>{l}</div></div>);
  return (<div onClick={onClose} style={{position:"fixed",inset:0,background:"rgba(20,26,20,.55)",zIndex:3400,display:"flex",alignItems:"flex-start",justifyContent:"center",padding:"calc(20px + env(safe-area-inset-top)) 12px 12px",overflowY:"auto"}}>
    <div onClick={e=>e.stopPropagation()} style={{width:"100%",maxWidth:520,background:C.bg||C.bone,borderRadius:16,overflow:"hidden",boxShadow:"0 12px 40px rgba(0,0,0,.35)"}}>
      <div style={{background:C.panel,padding:"16px 16px 18px",borderBottom:`1px solid ${C.lineSoft}`}}>
        <div style={{display:"flex",justifyContent:"flex-end"}}><button onClick={onClose} aria-label="Close" style={{background:"none",border:"none",cursor:"pointer",color:C.textDim,padding:2,display:"flex"}}><Icon name="close" size={20}/></button></div>
        {!prof ? <div style={{padding:"10px 0",fontSize:13,color:C.textFaint,textAlign:"center"}}>{data&&data.error?"Couldn't load this angler.":"Loading…"}</div>
          : (<div>
            <div style={{display:"flex",alignItems:"center",gap:14}}>
              <Avatar src={prof.avatarUrl} size={64}/>
              <div style={{flex:1,minWidth:0}}>
                <div style={{fontFamily:serif,fontSize:20,fontWeight:700,color:C.pine}}>{prof.displayName}</div>
                <div style={{display:"flex",gap:18,marginTop:8,flexWrap:"wrap"}}>{stat(prof.postCount,"Posts")}{stat(prof.followerCount,"Followers")}{stat(prof.followingCount,"Following")}</div>
              </div>
            </div>
            {!prof.isMe && <button disabled={busy} onClick={toggleFollow} style={{...btn,width:"100%",padding:"11px",marginTop:14,borderColor:prof.isFollowing?C.line:C.brick,background:prof.isFollowing?"#fff":C.brick,color:prof.isFollowing?C.pine:C.bone,opacity:busy?0.6:1}}>{prof.isFollowing?"Following":"Follow"}</button>}
          </div>)}
      </div>
      <div style={{padding:"14px 14px 20px",maxHeight:"60vh",overflowY:"auto"}}>
        {data&&data.posts&&data.posts.length===0 && <div style={{fontSize:13,color:C.textDim,textAlign:"center",padding:"16px 0"}}>No posts yet.</div>}
        {data&&data.posts&&data.posts.map(p=><PostCard key={p.id} p={p} me={me} {...postProps} onOpenProfile={onOpenProfile}/>)}
      </div>
    </div>
  </div>);
}
const gateBtn={width:"100%",padding:"13px",borderRadius:10,border:"none",cursor:"pointer",fontFamily:sans,fontSize:15,fontWeight:700,display:"block",boxSizing:"border-box"};
function ResetModal({token,onDone}){
  useScrollLock();
  const [pw,setPw]=useState(""),[pw2,setPw2]=useState(""),[err,setErr]=useState(""),[busy,setBusy]=useState(false);
  const inp={width:"100%",padding:"12px 14px",borderRadius:8,border:`1px solid ${C.line}`,background:"#fff",color:C.text,fontFamily:sans,fontSize:16,marginTop:10,boxSizing:"border-box"};
  const submit=async()=>{ setErr("");
    if(pw.length<8){ setErr("Use at least 8 characters."); return; }
    if(pw!==pw2){ setErr("Those passwords don't match."); return; }
    setBusy(true);
    try{ await proxyJSON("/auth/reset",{method:"POST",body:{token,password:pw}}); onDone(); }
    catch{ setErr("This reset link is invalid or has expired — request a new one."); setBusy(false); } };
  return (<div style={{position:"fixed",inset:0,zIndex:8100,background:C.cyanDeep,display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",padding:"calc(24px + env(safe-area-inset-top)) 22px calc(24px + env(safe-area-inset-bottom))",overflowY:"auto"}}>
    <div style={{width:"100%",maxWidth:380}}>
      <div style={{display:"flex",flexDirection:"column",alignItems:"center",textAlign:"center",marginBottom:18}}>
        <Avatar src="icons/crest.png" size={72}/>
        <div style={{fontFamily:serif,fontSize:21,fontWeight:700,color:"#EFE9DB",marginTop:12}}>Set a new password</div>
      </div>
      {err&&<div style={{fontSize:12.5,color:"#F3C0B5",marginBottom:6,lineHeight:1.4,textAlign:"center"}}>{err}</div>}
      <input style={inp} type="password" placeholder="new password (8+ characters)" value={pw} onChange={e=>setPw(e.target.value)}/>
      <input style={inp} type="password" placeholder="confirm password" value={pw2} onChange={e=>setPw2(e.target.value)} onKeyDown={e=>{ if(e.key==="Enter") submit(); }}/>
      <button disabled={busy} onClick={submit} style={{...gateBtn,background:C.brick,color:"#fff",marginTop:14,opacity:busy?0.6:1}}>{busy?"…":"Save & sign in"}</button>
    </div>
  </div>);
}
function SignInGate({onAuth,providers={}}){
  useScrollLock();
  const [mode,setMode]=useState(()=>{ try{ return /[?&]signin/.test(location.search)?"signin":"signup"; }catch{ return "signup"; } }); // signup | signin | forgot
  const [email,setEmail]=useState(""),[pw,setPw]=useState(""),[username,setUsername]=useState(""),[err,setErr]=useState(""),[busy,setBusy]=useState(false),[showEmail,setShowEmail]=useState(false),[sent,setSent]=useState(false);
  const inp={width:"100%",padding:"12px 14px",borderRadius:8,border:`1px solid ${C.line}`,background:"#fff",color:C.text,fontFamily:sans,fontSize:16,marginTop:10,boxSizing:"border-box"};
  const oauth=(p)=>{ try{ sessionStorage.setItem("mkGate","1"); }catch{} window.location=`${API_BASE}/auth/${p}`; };
  const [touched,setTouched]=useState(false);
  // Signup checks the email before it can reach the server (and Stripe later).
  const emailErr=mode==="signup"?emailProblem(email):null;
  const emailFix=mode==="signup"?suggestEmail(email):null;
  const submit=async()=>{ setErr("");
    if(mode==="signup" && username.trim().length<2){ setErr("Choose a username (2+ characters)."); return; }
    if(emailErr){ setTouched(true); return; }
    setBusy(true);
    try{ await proxyJSON(mode==="signup"?"/auth/signup":"/auth/login",
        {method:"POST",body:mode==="signup"?{email:email.trim(),password:pw,displayName:username.trim()}:{email:email.trim(),password:pw}});
      if(mode==="signup") gaEvent("sign_up",{method:"email"});
      await onAuth(); }
    catch(e){ const m=e&&e.info&&e.info.error;
      if(mode==="signup"){
        setErr(m==="username taken"?"That username is taken — try another.":
               m==="email already registered"?"That email is already registered.":
               m==="invalid email"?(e.info.message||"Enter a valid email address."):
               m&&m.includes("username")?"Username must be 2–40 characters.":
               "Couldn't create the account — check your email and use an 8+ character password.");
      } else setErr("Email or password incorrect.");
      setBusy(false); } };
  const sendReset=async()=>{ setErr(""); setBusy(true);
    try{ await proxyJSON("/auth/forgot",{method:"POST",body:{email:email.trim()}}); }catch{} finally{ setSent(true); setBusy(false); } };
  const link={background:"none",border:"none",color:"#EFE9DB",textDecoration:"underline",cursor:"pointer",fontSize:12.5};
  return (<div style={{position:"fixed",inset:0,zIndex:8000,background:`linear-gradient(180deg,rgba(22,36,27,.80),rgba(22,36,27,.94)),url('/img/site/elora-gorge-sm.jpg') center/cover ${C.cyanDeep}`,display:"flex",flexDirection:"column",alignItems:"center",padding:"calc(24px + env(safe-area-inset-top)) 22px calc(24px + env(safe-area-inset-bottom))",overflowY:"auto",overscrollBehavior:"contain",WebkitOverflowScrolling:"touch"}}>
    <div style={{margin:"auto 0",width:"100%",display:"flex",flexDirection:"column",alignItems:"center"}}>
    <div style={{width:"100%",maxWidth:380}}>
      <div style={{display:"flex",flexDirection:"column",alignItems:"center",textAlign:"center",marginBottom:22}}>
        <Avatar src="icons/crest.png" size={84}/>
        <div style={{fontFamily:serif,fontSize:23,fontWeight:700,color:"#EFE9DB",marginTop:12}}>Muddy York Fishing</div>
        <div style={{fontFamily:sans,fontSize:13,color:"#B7C7B7",marginTop:6,lineHeight:1.5}}>Sign in to find the right water, morning by morning.</div>
      </div>
      {providers.google!==false && <button onClick={()=>oauth("google")} style={{...gateBtn,background:"#fff",color:"#2A2A2A"}}>Continue with Google</button>}
      {providers.apple && <button onClick={()=>oauth("apple")} style={{...gateBtn,background:"#000",color:"#fff",marginTop:10}}> Continue with Apple</button>}
      {!showEmail
        ? <button onClick={()=>setShowEmail(true)} style={{...gateBtn,background:"transparent",color:"#EFE9DB",border:"1px solid rgba(255,255,255,.3)",marginTop:10}}>Continue with email</button>
        : mode==="forgot"
          ? (<div style={{marginTop:14}}>
              {sent
                ? <div style={{fontSize:13,color:"#B7C7B7",lineHeight:1.5,textAlign:"center"}}>If an account exists for that email, we've sent a reset link. Check your inbox (and spam).</div>
                : (<>
                    <input style={inp} type="email" placeholder="you@example.com" value={email} onChange={e=>setEmail(e.target.value)}/>
                    <button disabled={busy} onClick={sendReset} style={{...gateBtn,background:C.brick,color:"#fff",marginTop:12,opacity:busy?0.6:1}}>{busy?"…":"Send reset link"}</button>
                  </>)}
              <div style={{textAlign:"center",marginTop:12,fontSize:12.5,color:"#B7C7B7"}}><button onClick={()=>{setMode("signin");setErr("");setSent(false);}} style={link}>Back to sign in</button></div>
            </div>)
          : (<div style={{marginTop:14}}>
            {err&&<div style={{fontSize:12.5,color:"#F3C0B5",marginBottom:6,lineHeight:1.4}}>{err}</div>}
            {mode==="signup" && <input style={inp} type="text" placeholder="Username (required, shown on your posts)" required aria-required="true" value={username} maxLength={40} autoCapitalize="none" autoCorrect="off" onChange={e=>setUsername(e.target.value)}/>}
            <input style={{...inp,...(touched&&emailErr?{borderColor:"#F3C0B5",boxShadow:"0 0 0 2px rgba(243,192,181,.35)"}:{})}} type="email" inputMode="email" autoComplete="email" autoCapitalize="none" autoCorrect="off" spellCheck={false}
              placeholder="you@example.com" value={email} aria-invalid={!!(touched&&emailErr)} onBlur={()=>{ if(email) setTouched(true); }} onChange={e=>setEmail(e.target.value)}/>
            {touched && emailErr && <div role="alert" style={{fontSize:12.5,color:"#F3C0B5",marginTop:6,lineHeight:1.4}}>
              {emailFix ? <>Did you mean <button onClick={()=>setEmail(emailFix)} style={{background:"none",border:"none",padding:0,color:"#fff",fontWeight:700,textDecoration:"underline",cursor:"pointer",fontSize:12.5}}>{emailFix}</button>?</> : emailErr}</div>}
            <input style={inp} type="password" placeholder="password (8+ characters)" value={pw} onChange={e=>setPw(e.target.value)} onKeyDown={e=>{ if(e.key==="Enter") submit(); }}/>
            <button disabled={busy||(touched&&!!emailErr)} onClick={submit} style={{...gateBtn,background:C.brick,color:"#fff",marginTop:12,opacity:(busy||(touched&&emailErr))?0.6:1}}>{busy?"…":mode==="signup"?"Create account":"Sign in"}</button>
            {mode==="signin" && <div style={{textAlign:"center",marginTop:10}}><button onClick={()=>{setMode("forgot");setErr("");}} style={link}>Forgot password?</button></div>}
            {mode==="signup" && <div style={{textAlign:"center",marginTop:10,fontSize:11.5,color:"#B7C7B7",lineHeight:1.5}}>By creating an account you agree to the <a href="/terms/" target="_blank" rel="noopener noreferrer" style={{color:"#EFE9DB"}}>Terms</a> and <a href="/privacy/" target="_blank" rel="noopener noreferrer" style={{color:"#EFE9DB"}}>Privacy policy</a>, including our emails and newsletter. Unsubscribe anytime.</div>}
            <div style={{textAlign:"center",marginTop:12,fontSize:12.5,color:"#B7C7B7"}}>{mode==="signup"?"Already have an account? ":"New here? "}<button onClick={()=>{setMode(mode==="signup"?"signin":"signup");setErr("");}} style={link}>{mode==="signup"?"Sign in":"Create one"}</button></div>
          </div>)}
      <div style={{textAlign:"center",fontSize:11.5,color:"#B7C7B7",marginTop:18,lineHeight:1.55}}>{PITCH} Free to start.</div>
    </div>
    </div>
  </div>);
}
function NotifPanel({data,onClose,onGoNews,onOpenProfile}){
  useScrollLock();
  const list=(data&&data.notifications)||[];
  const when=(iso)=>{ const s=Math.max(0,(Date.now()-new Date(iso).getTime())/1000);
    if(s<60) return "just now"; if(s<3600) return Math.floor(s/60)+"m ago"; if(s<86400) return Math.floor(s/3600)+"h ago"; return Math.floor(s/86400)+"d ago"; };
  const act=(n)=>{ if(n.actorId&&onOpenProfile) onOpenProfile(n.actorId); else onGoNews&&onGoNews(); };
  return (<div onClick={onClose} style={{position:"fixed",inset:0,background:"rgba(20,26,20,.5)",zIndex:3200,display:"flex",justifyContent:"flex-end",alignItems:"flex-start"}}>
    <div onClick={e=>e.stopPropagation()} style={{width:"100%",maxWidth:380,maxHeight:"84vh",marginTop:"calc(8px + env(safe-area-inset-top))",marginRight:8,overflowY:"auto",background:C.panel,border:`1px solid ${C.line}`,borderRadius:14,boxShadow:"0 12px 40px rgba(0,0,0,.35)"}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"14px 16px",borderBottom:`1px solid ${C.lineSoft}`}}>
        <div style={{fontFamily:serif,fontSize:18,fontWeight:700,color:C.pine}}>Notifications</div>
        <button onClick={onClose} aria-label="Close" style={{background:"none",border:"none",cursor:"pointer",color:C.textDim,padding:2,display:"flex"}}><Icon name="close" size={20}/></button>
      </div>
      {list.length===0
        ? <div style={{padding:"22px 16px",fontSize:13.5,color:C.textDim,lineHeight:1.5}}>No notifications yet. When someone likes or comments on your posts, you'll see it here.</div>
        : list.map(n=>(<button key={n.id} onClick={()=>act(n)} style={{display:"flex",gap:11,alignItems:"flex-start",width:"100%",textAlign:"left",padding:"12px 16px",background:n.read?"transparent":`${C.brass}12`,border:"none",borderBottom:`1px solid ${C.lineSoft}`,cursor:"pointer"}}>
            <div style={{marginTop:1,color:n.type==="like"?C.brick:C.pine,display:"flex"}}><Icon name={n.type==="like"?"like":n.type==="follow"?"account":"comment"} size={18}/></div>
            <div style={{flex:1,minWidth:0}}>
              <div style={{fontSize:13.5,color:C.text,lineHeight:1.45}}><b style={{color:C.pine}}>{n.actorName}</b> {n.type==="like"?"liked your post":n.type==="follow"?"started following you":"commented on your post"}{n.type==="comment"&&n.preview?`: "${n.preview}"`:""}</div>
              <div style={{fontFamily:sans,fontSize:11,color:C.textFaint,marginTop:2}}>{when(n.createdAt)}</div>
            </div>
          </button>))}
    </div>
  </div>);
}
// Shared Cloudinary signed direct-upload → returns { url, w, h }.
async function cloudinaryUpload(file,signPath="/posts/photo-sign"){
  const sign=await proxyJSON(signPath,{method:"POST"});
  const fd=new FormData(); fd.append("file",file); fd.append("api_key",sign.apiKey);
  fd.append("timestamp",sign.timestamp); fd.append("folder",sign.folder); fd.append("signature",sign.signature);
  const r=await fetch(`https://api.cloudinary.com/v1_1/${sign.cloudName}/image/upload`,{method:"POST",body:fd});
  const j=await r.json().catch(()=>({}));
  if(!r.ok) throw new Error((j&&j.error&&j.error.message)?`Photo upload failed: ${j.error.message}`:"Photo upload failed.");
  return { url:j.secure_url, w:j.width, h:j.height };
}
function Avatar({src,size=38}){
  return (<div style={{width:size,height:size,borderRadius:"50%",overflow:"hidden",flexShrink:0,border:`1px solid ${C.line}`,background:C.bone}}>
    {src ? <img src={src} alt="" loading="lazy" style={{width:"100%",height:"100%",objectFit:"cover",display:"block"}}/> : <Crest size={size}/>}
  </div>);
}
function loadStripeJs(){
  return new Promise((resolve,reject)=>{
    if(window.Stripe) return resolve(window.Stripe);
    const done=()=>window.Stripe?resolve(window.Stripe):reject(new Error("stripe unavailable"));
    const existing=document.querySelector("script[data-stripe-js]");
    if(existing){ existing.addEventListener("load",done); existing.addEventListener("error",()=>reject(new Error("stripe load failed"))); return; }
    const s=document.createElement("script");
    s.src="https://js.stripe.com/v3/"; s.async=true; s.setAttribute("data-stripe-js","1");
    s.onload=done; s.onerror=()=>reject(new Error("stripe load failed"));
    document.head.appendChild(s);
  });
}
// The terms version a buyer agrees to; saved on the Stripe session as a record.
const TERMS_VERSION="2026-10-14b";
function CheckoutModal({plan:initialPlan,onClose}){
  useScrollLock();
  const [plan,setPlan]=useState(initialPlan||"annual");
  const [err,setErr]=useState(""),[loading,setLoading]=useState(false);
  const [promo,setPromo]=useState(null);   // the current deal, when its code is live in Stripe
  const mountRef=useRef(null), ecRef=useRef(null), planRef=useRef(plan);
  planRef.current=plan;
  const trialDate=useMemo(()=>new Date(Date.now()+TRIAL_DAYS*86400000).toLocaleDateString(undefined,{month:"long",day:"numeric"}),[]);
  const mount=useCallback(async()=>{
    setErr(""); setLoading(true);
    try{ ecRef.current&&ecRef.current.destroy(); }catch{} ecRef.current=null;
    if(mountRef.current) mountRef.current.innerHTML="";
    try{
      const Stripe=await loadStripeJs();
      const {publishableKey,promo:deal}=await proxyJSON("/billing/config");
      setPromo(deal||null);
      if(!publishableKey) throw new Error("no key");
      const stripe=Stripe(publishableKey);
      const ec=await stripe.initEmbeddedCheckout({ fetchClientSecret: async()=>{
        const {clientSecret}=await proxyJSON("/billing/checkout",{method:"POST",body:{plan:planRef.current,termsVersion:TERMS_VERSION,gaCookie:gaCookie()}});
        return clientSecret;
      }});
      ecRef.current=ec;
      if(mountRef.current){ ec.mount(mountRef.current); setLoading(false); }
    }catch(e){ const why=e&&e.info&&e.info.error;
      setErr(why==="invalid email"?((e.info&&e.info.message)||"Your account email looks invalid."):why?`Checkout error: ${why}`:"Checkout isn't available right now. Try again in a moment."); setLoading(false); }
  },[]);
  // Checkout opens straight away. The Terms and refund policy are accepted with
  // Stripe's own tick box beside the Start trial button (Ontario wants express
  // acceptance before an online purchase of $50 or more).
  useEffect(()=>{ logEvent("checkout_open",planRef.current); mount(); return ()=>{ try{ ecRef.current&&ecRef.current.destroy(); }catch{} }; },[mount]);
  const changePlan=(p)=>{ if(p===plan) return; setPlan(p); planRef.current=p; logEvent("checkout_plan",p); mount(); };
  const planCard=(p)=>{ const on=plan===p, yearly=p==="annual";
    return (<button onClick={()=>changePlan(p)} aria-pressed={on} style={{flex:1,textAlign:"left",padding:"11px 12px",borderRadius:10,cursor:"pointer",position:"relative",
      border:`2px solid ${on?C.brick:C.line}`,background:on?`${C.brick}0d`:"#fff"}}>
      {yearly && <span style={{position:"absolute",top:-9,right:10,background:C.brass,color:C.pine,fontFamily:sans,fontSize:10,fontWeight:800,letterSpacing:0.4,padding:"2px 7px",borderRadius:10}}>SAVE {annualSavingPct()}%</span>}
      <div style={{fontFamily:sans,fontSize:12,fontWeight:700,color:C.textDim,textTransform:"uppercase",letterSpacing:0.6}}>{yearly?"Yearly":"Monthly"}</div>
      <div style={{fontFamily:serif,fontSize:22,fontWeight:700,color:C.pine,marginTop:2}}>{planMonthly(p).replace("/mo","")}<span style={{fontFamily:sans,fontSize:13,fontWeight:600,color:C.textDim}}>/mo</span></div>
      <div style={{fontFamily:sans,fontSize:11.5,color:C.textDim,marginTop:2}}>{yearly?`Billed ${planPrice("annual").replace("/yr","")} a year`:"Billed monthly"}</div>
    </button>); };
  return (<div style={{position:"fixed",inset:0,background:"rgba(20,26,20,.72)",zIndex:9000,overflowY:"auto",overscrollBehavior:"contain",WebkitOverflowScrolling:"touch"}}>
    <div style={{width:"100%",maxWidth:520,margin:"0 auto",minHeight:"100%",boxSizing:"border-box",background:C.panel,padding:"calc(18px + env(safe-area-inset-top)) 18px calc(40px + env(safe-area-inset-bottom))"}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:10}}>
        <div style={{fontFamily:serif,fontSize:21,fontWeight:700,color:C.pine}}>Start your {TRIAL_DAYS}-day free trial</div>
        <button onClick={onClose} aria-label="Close" style={{background:"none",border:"none",cursor:"pointer",color:C.textDim,padding:2,display:"flex"}}><Icon name="close" size={22}/></button>
      </div>
      <div style={{fontFamily:serif,fontSize:16,fontWeight:700,color:C.pine,lineHeight:1.35,marginBottom:8}}>{PITCH}</div>
      <ul style={{listStyle:"none",padding:0,margin:"0 0 14px"}}>{MEMBER_POINTS.map(t=>(<li key={t} style={{display:"flex",gap:7,alignItems:"flex-start",fontSize:13.5,color:C.text,lineHeight:1.45,marginBottom:5}}>
        <span style={{color:C.pine,display:"flex",marginTop:2}}><Icon name="check" size={15}/></span>{t}</li>))}</ul>
      <div style={{display:"flex",gap:10,marginBottom:12}}>{planCard("annual")}{planCard("monthly")}</div>
      <div style={{fontFamily:sans,fontSize:13,color:C.text,lineHeight:1.5,marginBottom:14,padding:"10px 12px",background:"#fff",border:`1px solid ${C.lineSoft}`,borderRadius:9}}>
        <b>$0 today.</b> Your trial ends {trialDate}. Cancel before then and you pay nothing.
      </div>
      {promo&&<div style={{fontFamily:sans,fontSize:13,color:C.headText,lineHeight:1.5,marginBottom:14,padding:"12px 13px",background:C.pine,border:`1px solid ${C.brass}`,borderRadius:9}}>
        <div style={{fontFamily:serif,fontSize:16,fontWeight:700,marginBottom:3}}>{promo.percentOff}% off your first year</div>
        {plan==="annual"
          ? <>Tap <b>Add promotion code</b> below and enter <b style={{color:C.brass,letterSpacing:0.6}}>{promo.code}</b>. Your first year is about ${Math.round(PRICES.annual*(1-promo.percentOff/100))}, then it renews at {planPrice("annual")}.</>
          : <>This deal is for the yearly plan. <button onClick={()=>changePlan("annual")} style={{background:"none",border:"none",padding:0,cursor:"pointer",color:C.brass,fontFamily:sans,fontSize:13,fontWeight:700,textDecoration:"underline"}}>Switch to yearly</button></>}
        {promo.expiresAt&&<> Ends {new Date(promo.expiresAt).toLocaleDateString("en-CA",{month:"long",day:"numeric",timeZone:"America/Toronto"})}.</>}
      </div>}
      {err&&<div style={{fontSize:12.5,color:C.brick,lineHeight:1.45,marginBottom:12}}>{err}<button onClick={mount} style={{...btn,borderColor:C.brick,color:C.brick,marginLeft:8}}>Retry</button></div>}
      {loading&&!err&&<div style={{fontFamily:sans,fontSize:13,color:C.textDim,padding:"24px 0",textAlign:"center"}}>Loading secure checkout…</div>}
      <div ref={mountRef}/>
      <div style={{fontFamily:sans,fontSize:12,color:C.textDim,textAlign:"center",lineHeight:1.5,marginTop:12}}>Cancel anytime. <a href="/terms/#refunds" target="_blank" rel="noopener noreferrer" style={{color:C.textDim}}>Terms and refund policy</a></div>
      <button onClick={onClose} style={{...btn,borderColor:C.line,color:C.textDim,width:"100%",padding:"12px",marginTop:16}}>Not now</button>
    </div>
  </div>);
}
// Freeze the page behind an open sheet or modal so scrolling inside it never
// drags the page underneath (iOS especially). Nested sheets share one lock.
// Stop the page behind a sheet, drawer or gate from scrolling. Only overflow is
// locked: pinning the body with position:fixed made iOS jump the page and show
// a blank strip at the bottom when the toolbars resized. iOS also scrolls the
// page to reveal a focused input and can leave it there when the keyboard
// closes, so the scroll position is put back on blur.
let scrollLocks=0, lockedY=0;
function restoreLockedScroll(){ setTimeout(()=>{ const a=document.activeElement;
  if(scrollLocks>0 && !(a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) && window.scrollY!==lockedY) window.scrollTo(0,lockedY); },60); }
function useScrollLock(active=true){
  useEffect(()=>{
    if(!active) return;
    const h=document.documentElement, b=document.body;
    if(scrollLocks++===0){ lockedY=window.scrollY;
      h.style.overflow="hidden"; b.style.overflow="hidden"; h.style.overscrollBehavior="none";
      window.addEventListener("focusout",restoreLockedScroll); }
    return ()=>{ if(--scrollLocks===0){ h.style.overflow=""; b.style.overflow=""; h.style.overscrollBehavior="";
      window.removeEventListener("focusout",restoreLockedScroll); if(window.scrollY!==lockedY) window.scrollTo(0,lockedY); } };
  },[active]);
}
function ScrollLock(){ useScrollLock(); return null; }
function usePhone(q="(max-width: 767px)"){
  const get=()=>typeof window!=="undefined"&&!!window.matchMedia&&window.matchMedia(q).matches;
  const [on,setOn]=useState(get);
  useEffect(()=>{ if(!window.matchMedia) return; const mq=window.matchMedia(q); const h=()=>setOn(mq.matches);
    mq.addEventListener?mq.addEventListener("change",h):mq.addListener(h); return ()=>{ mq.removeEventListener?mq.removeEventListener("change",h):mq.removeListener(h); }; },[q]);
  return on;
}
// Save toggle shown as a star beside a river's name.
function StarButton({saved,onClick,size=22}){
  return (<button onClick={(e)=>{ e.stopPropagation(); onClick(); }} aria-pressed={saved} aria-label={saved?"Saved. Tap to remove":"Save this river"} title={saved?"Saved":"Save"}
    style={{background:"none",border:"none",padding:4,margin:-4,cursor:"pointer",display:"inline-flex",color:saved?C.brass:C.textFaint,flexShrink:0}}>
    <svg width={size} height={size} viewBox="0 0 24 24" fill={saved?C.brass:"none"} stroke="currentColor" strokeWidth={1.9} strokeLinejoin="round" dangerouslySetInnerHTML={{__html:iconPath("save")}}/>
  </button>);
}
// ── Free-account previews: show members' view on a good day, then offer the trial.
const previewCta=(onUpgrade,label)=>(<button onClick={onUpgrade} style={{...btnBig,width:"100%",justifyContent:"center",marginTop:12,background:C.brick,borderColor:C.brick,color:C.bone,fontWeight:700}}><Icon name="lock" size={15}/>{label}</button>);
const SampleTag=({t="Sample"})=>(<span style={{fontFamily:sans,fontSize:10,fontWeight:800,letterSpacing:0.8,textTransform:"uppercase",padding:"2px 8px",borderRadius:10,background:C.pine,color:C.headText}}>{t}</span>);
// The member map, drawn for real but frozen, with a sample river card on top.
function MapPreview({ranked,onUpgrade}){
  const elRef=useRef(null);
  const [ready,setReady]=useState(!!window.L);
  useEffect(()=>{ if(ready) return; const id=setInterval(()=>{ if(window.L){ clearInterval(id); setReady(true); } },300); return ()=>clearInterval(id); },[ready]);
  const pins=useMemo(()=>ranked.filter(e=>e.source==="verified"),[ranked]);
  const best=pins.find(e=>!(e.reg&&e.reg.state==="closed"))||pins[0];
  useEffect(()=>{
    const L=window.L; if(!ready||!L||!elRef.current) return;
    const map=L.map(elRef.current,{zoomControl:false,attributionControl:false,dragging:false,scrollWheelZoom:false,doubleClickZoom:false,boxZoom:false,keyboard:false,touchZoom:false,tap:false})
      .setView([43.45,-79.75],8);
    L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}",{maxZoom:19,detectRetina:true,attribution:"Tiles © Esri"}).addTo(map);
    pins.forEach(e=>{ const col=scoreColor(e.opportunity), ring=regColor(e.reg&&e.reg.tone);
      L.marker([e.sec.lat,e.sec.lon],{interactive:false,icon:L.divIcon({className:"",iconSize:[30,30],iconAnchor:[15,15],
        html:`<div style="width:26px;height:26px;border-radius:50%;background:${C.bone};border:3px solid ${ring};display:flex;align-items:center;justify-content:center;font-family:${serif};font-weight:700;font-size:11.5px;color:${col}">${e.opportunity}</div>`})}).addTo(map); });
    setTimeout(()=>{ try{ map.invalidateSize(); }catch{} },200);
    return ()=>{ try{ map.remove(); }catch{} };
  },[ready,pins]);
  const feat=(icon,title,text)=>(<div style={{display:"flex",gap:10,alignItems:"flex-start",padding:"10px 0",borderTop:`1px solid ${C.lineSoft}`}}>
    <span style={{color:C.pine,display:"flex",marginTop:1}}><Icon name={icon} size={18}/></span>
    <div><div style={{fontSize:13.5,fontWeight:700,color:C.text}}>{title}</div><div style={{fontSize:12.5,color:C.textDim,lineHeight:1.45,marginTop:1}}>{text}</div></div></div>);
  return (<div style={{background:C.panel,border:`1px solid ${C.line}`,borderRadius:14,overflow:"hidden",marginBottom:16}}>
    <div style={{position:"relative",height:300,background:C.bone}}>
      <div ref={elRef} style={{position:"absolute",inset:0}} aria-hidden="true"/>
      <div style={{position:"absolute",top:10,left:10,zIndex:500}}><SampleTag t="Member map"/></div>
      {best && <div style={{position:"absolute",left:10,right:10,bottom:10,zIndex:500,background:C.panel,border:`1px solid ${C.line}`,borderRadius:11,padding:"10px 12px",display:"flex",alignItems:"center",gap:12,boxShadow:"0 6px 20px rgba(0,0,0,.22)"}}>
        <div style={{flex:1,minWidth:0}}>
          <div style={{fontFamily:serif,fontSize:16,fontWeight:700,color:C.pine}}>{best.sec.river}</div>
          <div style={{fontSize:12,color:C.textDim}}>{best.sec.section}</div>
          <div style={{display:"flex",gap:6,marginTop:6,flexWrap:"wrap"}}>{best.reg && <RegPill tone={best.reg.tone} label={best.reg.label}/>}<RegPill tone="green" label="Parking 6 min walk"/></div>
        </div>
        <Gauge value={best.opportunity} size={54} stroke={6}/>
      </div>}
    </div>
    <div style={{padding:"12px 14px 14px"}}>
      <div style={{fontFamily:serif,fontSize:17,fontWeight:700,color:C.pine,marginBottom:4}}>Every river on one live map</div>
      <div style={{fontSize:13,color:C.textDim,lineHeight:1.5,marginBottom:6}}>{PITCH}</div>
      {feat("map","Live scores on every pin","See which rivers are fishing best right now, ranked every morning.")}
      {feat("check","Season status at a glance","Green is open, red is closed, straight from the Ontario regulations.")}
      {feat("drive","Parking and the walk in","Nearest parking, the drive and the walk to the water for each spot.")}
      {feat("search","Scout new water","Find hundreds of spots within your radius, not just the famous ones.")}
      {previewCta(onUpgrade,`Unlock the map. ${TRIAL_DAYS} days free`)}
      <div style={{fontSize:10,color:C.textFaint,marginTop:8,textAlign:"center"}}>Map tiles © Esri</div>
    </div>
  </div>);
}
// The member strategy for this river on a prime morning, shown as a sample.
function StrategyPreview({ev,m,onUpgrade}){
  const sample=useMemo(()=>{
    const run=SPECIES[ev.target]&&SPECIES[ev.target].mode==="run";
    const t=Date.now(), iso=(d)=>new Date(t+d*60000).toISOString();
    const cond=run ? {...ev.cond,temp:9,flow:"Normal",cloud:85,wind:8,pressureTrend:-2,sunrise:iso(-30),sunset:iso(600)}
                   : {...ev.cond,temp:15,flow:"Low / clear",cloud:20,wind:5,pressureTrend:0,sunrise:iso(-700),sunset:iso(30)};
    return {...ev,cond};
  },[ev]);
  return (<div style={{marginTop:12,padding:"12px 12px 14px",background:C.bone,border:`1px solid ${C.brass}66`,borderRadius:11}}>
    <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:4}}><SampleTag/><span style={{fontSize:12.5,color:C.textDim}}>{ev.sec.river} on a prime {SPECIES[ev.target]&&SPECIES[ev.target].mode==="run"?"morning":"evening"}</span></div>
    <div style={{position:"relative",maxHeight:330,overflow:"hidden"}}>
      <AdvisorPanel ev={sample} m={m} sample/>
      <div style={{position:"absolute",left:0,right:0,bottom:0,height:90,background:`linear-gradient(to bottom, ${C.bone}00, ${C.bone})`}}/>
    </div>
    <div style={{fontSize:13,color:C.text,lineHeight:1.5,marginTop:4}}>Members get this for every river, worked out from today's water, light and weather: the technique, the exact flies and how to fish them.</div>
    {previewCta(onUpgrade,`Unlock strategies. ${TRIAL_DAYS} days free`)}
  </div>);
}
function Locked({premium,onUpgrade,children,label="Upgrade to unlock"}){
  if(premium) return children;
  return (<div style={{position:"relative"}}>
    <div style={{filter:"blur(4px)",pointerEvents:"none",userSelect:"none",opacity:0.7}} aria-hidden="true">{children}</div>
    <div style={{position:"absolute",inset:0,display:"flex",alignItems:"center",justifyContent:"center"}}>
      <button onClick={onUpgrade} style={{display:"inline-flex",alignItems:"center",gap:7,fontFamily:sans,fontSize:13,fontWeight:700,borderRadius:9,cursor:"pointer",borderStyle:"solid",borderWidth:1,borderColor:C.brick,background:C.brick,color:C.bone,padding:"10px 16px",boxShadow:"0 3px 12px rgba(0,0,0,.25)"}}><Icon name="lock" size={15}/>{label}</button>
    </div>
  </div>);
}

/* ============================ SUB-COMPONENTS =============================== */
function SectionTitle({n,t}){
  return (<div style={{display:"flex",alignItems:"center",gap:10,margin:"6px 0 14px"}}>
    <span style={{width:6,height:6,borderRadius:2,background:C.brass,transform:"rotate(45deg)",flexShrink:0}}/>
    <span style={{fontFamily:serif,fontSize:18,fontWeight:700,color:C.pine,letterSpacing:0.2}}>{t}</span>
    <span style={{flex:1,borderTop:`2px dotted ${C.line}`,height:0}}/></div>);
}
function MiniStat({label,value,sub}){
  return (<div>
    <div style={{fontFamily:serif,fontSize:22,fontWeight:700,color:scoreColor(value),fontVariantNumeric:"tabular-nums",lineHeight:1}}>{value}</div>
    <div style={{fontFamily:mono,fontSize:9,letterSpacing:0.8,textTransform:"uppercase",color:C.textDim,marginTop:3}}>{label}{sub&&<span style={{color:C.textFaint}}> · {sub}</span>}</div>
  </div>);
}
// Our own layer on each river: Ontario's official thermal class and survey
// species, the cold-water index built on them, and members' trip totals.
const IntelContext=React.createContext({streamInfo:{},riverReports:{}});
const SP_NAME=k=>(SPECIES[k]&&SPECIES[k].name.replace(/\s*\(.*\)/,""))||k;
function RiverIntel({sec,cond}){
  const {streamInfo,riverReports}=React.useContext(IntelContext);
  const info=streamInfo[sec.id]||(sec.thermal!==undefined?{thermal:sec.thermal,surveyed:sec.surveyed||[]}:null);
  const rep=riverReports[sec.id];
  const cw=coldWaterIndex({thermal:info&&info.thermal,habitatCold:sec.h&&Number.isFinite(sec.h.cold)?sec.h.cold:null,
    memberTemps:rep&&rep.temps||[],month:new Date().getMonth()});
  const surveyed=info&&info.surveyed&&info.surveyed.length?info.surveyed:null;
  if(!cw&&!rep) return null;
  const tone=cw?(cw.index>=75?C.pine:cw.index>=55?C.amberDeep:C.brick):C.textDim;
  return (<div style={{marginTop:10,padding:"9px 11px",background:C.bone,border:`1px solid ${C.lineSoft}`,borderRadius:8,display:"flex",flexDirection:"column",gap:5,fontSize:12.5,lineHeight:1.45}}>
    {cw && <div><span style={{fontFamily:sans,fontWeight:800,color:tone}}>Cold-water index {cw.index}</span> <span style={{color:C.textDim}}>· {cw.label}. {cw.source==="official"?`Ontario classifies this stretch as ${String(info.thermal).toLowerCase()} water.`:"Estimated from the river's habitat."}</span></div>}
    {rep && <div style={{color:C.text}}><b style={{color:C.pine}}>Members, last 30 days:</b> {rep.trips} trips, fish caught on {rep.withFish}.</div>}
  </div>);
}
// Conditions in the original compact box, laid out in three fixed columns so
// every label lines up. Missing readings are left out rather than shown blank.
function ConditionsStrip({cond,opp,warm}){
  if(cond.temp==null) return null;
  const DIRS=["N","NE","E","SE","S","SW","W","NW"];
  const dir=cond.windDir!=null?DIRS[Math.round(cond.windDir/45)%8]:"";
  const pt=cond.pressureTrend;
  const press=pt==null?null:(pt>1.5?"↑ rising":pt<-1.5?"↓ falling":"→ steady");
  const sky=cond.cloud==null?null:(cond.cloud>70?"Overcast":cond.cloud<30?"Clear":"Cloudy");
  const cells=[
    ["Condition", opp!=null?conditionLabel(opp):null, opp!=null?scoreColor(opp):null],
    ["Water", `${cond.temp.toFixed(0)}°C`],
    ["Air", cond.air!=null?`${Math.round(cond.air)}°C`:null],
    ["Flow", cond.flow||null],
    ["Wind", cond.wind!=null?`${Math.round(cond.wind)} km/h${dir?" "+dir:""}`:null],
    ["Pressure", press],
    ["Sky", sky],
    ["Rain 48h", cond.p48!=null?`${Math.round(cond.p48)} mm`:null],
    ["Gusts", cond.gust!=null?`${Math.round(cond.gust)} km/h`:null],
  ].filter(c=>c[1]!=null);
  return (<div style={{marginTop:12,padding:"9px 11px",background:C.bone,border:`1px solid ${C.lineSoft}`,borderRadius:8}}>
    <div style={{display:"grid",gridTemplateColumns:"repeat(3,minmax(0,1fr))",columnGap:10,rowGap:6}}>
      {cells.map(([label,val,color])=>(<div key={label} style={{minWidth:0}}>
        <div style={{fontFamily:sans,fontSize:9.5,letterSpacing:0.6,textTransform:"uppercase",color:C.textFaint,lineHeight:1.3}}>{label}</div>
        <div style={{fontFamily:sans,fontSize:12.5,color:color||C.text,fontWeight:color?800:600,lineHeight:1.3,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{val}</div>
      </div>))}
    </div>
    {warm && <div style={{marginTop:7,fontFamily:sans,fontSize:12,fontWeight:800,color:C.brick}}>Heads-up: warm water. Rest the trout.</div>}
  </div>);
}
// Water Survey of Canada gauge on each curated stretch's own river. The nearest
// gauge is often on a neighbouring creek (Mimico for the Humber), so named
// stretches use these; scouted water falls back to the nearest one.
// The website's river pages read this same list.
const GAUGE_STATIONS = { "grand-tw": "02GA016", "grand-lower": "02GB001", "credit-lower": "02HB029", "credit-mid": "02HB025", "credit-upper": "02HB001",
  "ganaraska": "02HD012", "notty-main": "02ED003", "notty-tribs": "02ED015", "beaver-lower": "02FB009", "beaver-upper": "02FB013", "twelve-mile": "02HA031",
  "bronte": "02HB011", "sixteen": "02HB005", "duffins": "02HC049", "wilmot": "02HD009", "saugeen-denny": "02FC001", "maitland-lower": "02FE015",
  "boyne": "02ED102", "humber-lower": "02HC003", "conestogo-tw": "02GA028", "bighead": "02FB010", "sydenham-os": "02FB007", "rouge-lower": "02HC022",
  "bowmanville": "02HD006", "sauble": "02FA001"
};
function MeasuredGauge({id,lat,lon}){
  const [g,setG]=useState(undefined); // undefined=loading | null=none | object
  const station=GAUGE_STATIONS[id];
  useEffect(()=>{
    if(!API_BASE){ setG(null); return; }
    let live=true; setG(undefined);
    proxyJSON(station?`/api/gauge/${station}`:`/api/conditions?lat=${lat}&lon=${lon}`)
      .then(d=>{ if(live) setG(d.gauge||null); })
      .catch(()=>{ if(live) setG(null); });
    return ()=>{ live=false; };
  },[station,lat,lon]);
  if(!g) return null;
  const ago=Math.max(0,Math.round((Date.now()-new Date(g.observedAt).getTime())/3600000));
  return (<div style={{marginTop:10,padding:"8px 11px",background:`${C.cyanDeep}12`,border:`1px solid ${C.cyanDeep}33`,borderRadius:8,fontSize:12,color:C.text,lineHeight:1.45}}>
    <span style={{fontFamily:sans,fontSize:9,letterSpacing:1,textTransform:"uppercase",fontWeight:700,color:C.pine}}>Measured · {station?"river gauge":"nearest gauge"}</span>
    <div style={{marginTop:3}}><b>{g.name}</b>{g.distanceKm!=null?` · ${g.distanceKm} km`:""}{g.trend?` · ${g.trend==="falling"?"dropping":g.trend} over 24 h`:""}</div>
    <div style={{marginTop:2}}>{[g.discharge!=null?<>Flow <b>{g.discharge} m³/s</b></>:null, g.level!=null?<>Level <b>{g.level} m</b></>:null].filter(Boolean).map((x,i)=><React.Fragment key={i}>{i?" · ":""}{x}</React.Fragment>)} <span style={{color:C.textFaint}}>· {ago===0?"just now":`${ago} h ago`}</span></div>
    <div style={{fontFamily:sans,fontSize:9.5,color:C.textFaint,marginTop:3}}>Live reading from Water Survey of Canada. Water temperature remains modeled.</div>
  </div>);
}
function DepthFish({sec,logged}){
  const [d,setD]=useState(undefined);
  const {streamInfo}=React.useContext(IntelContext);
  const surveyed=((streamInfo[sec.id]&&streamInfo[sec.id].surveyed)||sec.surveyed||[]).map(k=>SP_NAME(k).replace(/\s*\(.*\)/,"").toLowerCase());
  useEffect(()=>{ let live=true; setD(undefined);
    const jobs=[ API_BASE?proxyJSON(`/api/bathymetry?lat=${sec.lat}&lon=${sec.lon}`).catch(()=>({bathy:null})):Promise.resolve({bathy:null}),
      API_BASE?proxyJSON(`/api/stocking?lat=${sec.lat}&lon=${sec.lon}`).catch(()=>({stocking:null})):Promise.resolve({stocking:null}) ];
    Promise.all(jobs).then(([b,s])=>{ if(!live) return;
      const sounded=b.bathy?b.bathy.maxDepthM:null;
      const w=(sec.water||"").toLowerCase();
      const hw=holdingWater({ isTailwater:/tailwater|below the dam|below a dam|fishway/i.test((sec.section||"")+" "+(sec.water||"")), waterType:w.includes("lake")?"lake":w.includes("stream")?"stream":"river", gradientPct:1, sinuosity:1.15, nearConfluence:false, belowLake:false, soundedMaxDepthM:sounded });
      const stock=s.stocking&&s.stocking.events&&s.stocking.events[0];
      const fish=estimateFish({ species:sec.species||[], holding:hw, stocking:stock?{species:stock.species,yearsAgo:stock.yearsAgo}:null, coldRetention:sec.h?sec.h.cold:60, month:new Date().getMonth(), logged });
      setD({hw,bathy:b.bathy,fish,stock}); });
    return ()=>{live=false;};
  },[sec.lat,sec.lon,logged]);
  if(d===undefined) return (<div style={{marginTop:10,padding:"10px 12px",background:`${C.cyanDeep}12`,border:`1px solid ${C.cyanDeep}33`,borderRadius:10,fontFamily:sans,fontSize:12.5,color:C.textDim}}>Reading depth &amp; likely fish…</div>);
  const {hw,bathy,fish,stock}=d;
  // Collapse to base common name (drop "(resident)"/"(lake-run)"/…) and de-dupe
  // case-insensitively — stocking data gives "Brown Trout" while reach species
  // give "Brown trout", which must count as the same fish.
  const spSeen=new Set(); const spNames=[];
  for(const s of fish.species){
    const base=(SPECIES[s.key]?SPECIES[s.key].name:String(s.key)).replace(/\s*\([^)]*\)\s*$/,"").trim();
    const norm=base.toLowerCase();
    if(!base||spSeen.has(norm)) continue; spSeen.add(norm);
    spNames.push(norm.charAt(0).toUpperCase()+norm.slice(1)); // consistent sentence case
  }
  return (<div style={{marginTop:10,padding:"10px 12px",background:`${C.cyanDeep}12`,border:`1px solid ${C.cyanDeep}33`,borderRadius:10}}>
    <div style={{fontFamily:sans,fontSize:9.5,letterSpacing:1,textTransform:"uppercase",fontWeight:700,color:C.pine,marginBottom:5}}>Depth &amp; likely fish · estimate</div>
    <div style={{fontSize:13.5,color:C.text,lineHeight:1.5}}>
      {bathy&&bathy.maxDepthM!=null ? <><b>{bathy.maxDepthM} m</b> deepest here (surveyed)</> : <>Holding water: <b>{hw.class.replace("-"," ")}</b> ({hw.poolScore}/100)</>}
      {hw.drivers.length>0 && <> — {hw.drivers.slice(0,2).join(", ")}</>}.
    </div>
    <div style={{fontSize:13.5,color:C.text,lineHeight:1.5,marginTop:4}}>
      {(()=>{ // our estimate plus Ontario's survey records, one list; surveyed fish are marked
        const all=[...spNames.map(n=>n.toLowerCase())]; for(const n of surveyed) if(!all.includes(n)) all.push(n);
        const shown=all.slice(0,5);
        return (<>Likely fish: {shown.map((n,i)=>(<React.Fragment key={n}>{i>0?", ":""}<b>{n.charAt(0).toUpperCase()+n.slice(1)}</b>{surveyed.includes(n)?<span style={{color:C.pine}}> ✓</span>:null}</React.Fragment>))}.</>); })()}
      {" "}Fish size: <b>{fish.sizeClass}</b> · {fish.ageEstimate}.
      {stock && <span style={{color:C.textDim}}> Stocked {stock.species} ~{stock.yearsAgo} yr ago ({stock.distanceKm} km).</span>}
    </div>
    {logged && Array.isArray(logged.topSpecies) && logged.topSpecies.length>0 && (()=>{
      const parts=logged.topSpecies.map(t=>{ const sz=logged.sizeBySpecies&&logged.sizeBySpecies[t.species]; return sz?`${t.species} to ${sz.max}"`:t.species; });
      return (<div style={{fontSize:12.5,color:C.pine,fontWeight:600,marginTop:6,lineHeight:1.45}}>
        <Icon name="save" size={12}/> Anglers logging here: {parts.slice(0,3).join(", ")}{logged.count30d>0?` · ${logged.count30d} recent`:""}.</div>); })()}
    <div style={{fontSize:9.5,color:C.textFaint,marginTop:5,lineHeight:1.4}}>{surveyed.length?"✓ = recorded in Ontario's fish surveys for this stream. ":""}Depth from Ontario surveys where available, else modelled from river shape. Species and size sharpen as anglers log catches and notes.</div>
  </div>);
}
function CatchForm({sec, signedIn, compact, startOpen, onCancel}){
  const [open,setOpen]=useState(!!startOpen); const [sp,setSp]=useState((sec.species&&sec.species[0])||"BNT");
  const [size,setSize]=useState(""); const [done,setDone]=useState(false); const [busy,setBusy]=useState(false);
  if(!API_BASE) return null;
  if(!signedIn) return (<div style={{marginTop:10,fontSize:12.5,color:C.textDim,lineHeight:1.5}}>Sign in to log a catch — it's free and helps everyone.</div>);
  if(done) return (<div style={{marginTop:10,fontSize:13,color:C.pine,fontWeight:600}}>Logged — thanks, it helps everyone.</div>);
  const submit=async()=>{ setBusy(true);
    try{ await proxyJSON("/catches",{method:"POST",body:{ref:sec.id,river:sec.river,section:sec.section,species:SPECIES[sp]?SPECIES[sp].name:sp,sizeInches:size?+size:null}}); setDone(true); }
    catch{ setBusy(false); } };
  const inp={padding:"9px 11px",borderRadius:8,border:`1px solid ${C.line}`,background:C.bone,color:C.text,fontFamily:sans,fontSize:14};
  const pillBtn={display:"inline-flex",alignItems:"center",gap:5,fontFamily:sans,fontSize:12,fontWeight:700,color:C.pine,border:`1px solid ${C.line}`,borderRadius:20,padding:"5px 11px",background:C.bone,cursor:"pointer",whiteSpace:"nowrap"};
  if(!open) return (<button onClick={()=>setOpen(true)} style={compact?pillBtn:{...btnBig,marginTop:10,borderColor:C.brass,color:C.pine}}><Icon name="plus" size={compact?13:15}/>Log a catch</button>);
  return (<div style={{marginTop:10,padding:12,background:C.panel,border:`1px solid ${C.line}`,borderRadius:10,...(compact?{width:"100%",boxSizing:"border-box"}:{})}}>
    <div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center"}}>
      <select value={sp} onChange={e=>setSp(e.target.value)} style={inp}>{
        // Offer every species (you can catch anything), with this reach's likely
        // fish listed first. De-duplicated so the full list is always available.
        [...new Set([...(sec.species||[]),...Object.keys(SPECIES)])].map(k=><option key={k} value={k}>{SPECIES[k]?SPECIES[k].name:k}</option>)
      }</select>
      <input style={{...inp,width:110}} type="number" placeholder="size (in)" value={size} onChange={e=>setSize(e.target.value)}/>
      <button disabled={busy} onClick={submit} style={{...btnBig,background:C.pine,color:C.headText,borderColor:C.pine}}>{busy?"…":"Submit"}</button>
      <button onClick={()=>{ setOpen(false); if(onCancel) onCancel(); }} style={{...btnBig,borderColor:C.line,color:C.textDim,background:"#fff"}}>Cancel</button>
    </div>
    <div style={{fontSize:11,color:C.textFaint,marginTop:8,lineHeight:1.4}}>Attached to this reach only — never your exact location.</div>
  </div>);
}
function AdvHead({t}){ return <div style={{fontFamily:sans,fontSize:10,letterSpacing:1.2,textTransform:"uppercase",color:C.brass,fontWeight:700,marginBottom:6}}>{t}</div>; }
// The expanded fly/strategy content, shared by the card and the map panel.
function AdvisorPanel({ev,m,sample}){
  const noScroll=sample; // the free sample: no auto-scroll, nothing clickable
  const ref=useRef(null);
  const a=useMemo(()=>advise(ev,m),[ev,m]);
  useEffect(()=>{ if(!noScroll&&ref.current) ref.current.scrollIntoView({behavior:"smooth",block:"nearest"}); },[]);
  const tag=(txt,strong)=>(<span style={{fontFamily:sans,fontSize:10,letterSpacing:0.5,padding:"1px 7px",borderRadius:3,
    border:`1px solid ${strong?C.brass:C.line}`,background:strong?`${C.brass}22`:C.bone,color:strong?C.brickDeep:C.textDim}}>{txt}</span>);
  const roleTag={dry:"Dry",nymph:"Nymph / dropper",streamer:"Streamer"};
  return (<div ref={ref} style={{marginTop:12}}>
    <AdvHead t="Recommended approach"/>
    <div style={{marginBottom:14,padding:"11px 12px",background:C.bone,border:`1px solid ${C.brass}66`,borderRadius:8}}>
      <div style={{fontFamily:serif,fontSize:16,fontWeight:700,color:C.pine,marginBottom:3}}>{a.technique.name}</div>
      <div style={{fontSize:12.5,color:C.text,lineHeight:1.5}}>{a.technique.why}</div>
      {a.alt && <div style={{fontSize:12,color:C.textDim,lineHeight:1.5,marginTop:6}}><b style={{color:C.pine}}>Change-up: {a.alt.name}.</b> {a.alt.why}</div>}
    </div>
    <AdvHead t={"Flies to tie on ("+SPECIES[ev.target].name+")"}/>
    <div style={{display:"flex",flexDirection:"column",gap:9,marginBottom:14}}>
      {a.flies.map((f,i)=>(<div key={i}>
        <div style={{display:"flex",alignItems:"baseline",gap:7,flexWrap:"wrap"}}>
          <span style={{fontFamily:serif,fontSize:14.5,fontWeight:700,color:C.pine}}>{f.name}</span>
          {f.role&&tag(roleTag[f.role]||f.role)}{tag(f.size,true)}{tag(f.color)}
          {noScroll
            ? <span style={{display:"inline-flex",alignItems:"center",gap:4,fontFamily:sans,fontSize:11,fontWeight:700,letterSpacing:0.3,color:C.brick,whiteSpace:"nowrap",cursor:"default"}}><Icon name="search" size={13}/>See it</span>
            : <a href={gImages(f.name.split(" / ")[0]+" fly")} target="_blank" rel="noopener noreferrer"
            style={{display:"inline-flex",alignItems:"center",gap:4,fontFamily:sans,fontSize:11,fontWeight:700,letterSpacing:0.3,color:C.brick,textDecoration:"none",whiteSpace:"nowrap"}}><Icon name="search" size={13}/>See it</a>}
        </div>
        <div style={{fontSize:12,color:C.textDim,marginTop:3,lineHeight:1.45}}>{f.reason}</div>
      </div>))}
    </div>
    {a.strategy.length>0 && (<><AdvHead t="How to fish it"/>
      <div style={{marginBottom:a.note?12:0}}>
        {a.strategy.map((s,i)=>(<div key={i} style={{marginBottom:9}}>
          <div style={{fontFamily:sans,fontSize:10,letterSpacing:0.8,textTransform:"uppercase",fontWeight:700,color:C.brick,marginBottom:1}}>{s.label}</div>
          <div style={{fontSize:12.5,color:C.text,lineHeight:1.45}}>{s.text}</div>
        </div>))}
      </div></>)}
    {a.note && <div style={{padding:"9px 11px",background:`${C.brass}1f`,border:`1px solid ${C.brass}66`,borderRadius:8,fontSize:12,color:C.text,lineHeight:1.45}}>{a.note}</div>}
  </div>);
}
function Advisor({ev,m,premium=true,onUpgrade}){
  const [open,setOpen]=useState(false);
  return (<div style={{marginTop:14,paddingTop:12,borderTop:`2px dotted ${C.line}`}}>
    <button onClick={()=> setOpen(o=>{ if(!o&&premium) logEvent("view_reach",ev.sec.id,{via:"advisor"}); return !o; })} style={{display:"inline-flex",alignItems:"center",gap:7,fontFamily:sans,fontSize:12.5,letterSpacing:0.3,fontWeight:700,padding:"8px 12px",borderRadius:8,
      cursor:"pointer",background:C.bone,border:`1px solid ${C.brass}`,color:C.pine}}><Icon name={premium?"fly":"lock"} size={15}/>Strategy &amp; flies<Icon name="chevron" size={14} style={{transform:open?"rotate(180deg)":"none",transition:"transform .2s"}}/></button>
    {open && (premium ? <AdvisorPanel ev={ev} m={m}/> : <StrategyPreview ev={ev} m={m} onUpgrade={onUpgrade}/>)}
  </div>);
}
// The four reach actions as one aligned grid (2×2 on phones, one row when wide).
// The catch form opens full-width underneath instead of squeezing into the row.
// A Directions tap usually means a trip. Remember it so we can ask tomorrow
// morning how it went (and what score we showed today).
function noteTripIntent(ev,signedIn){
  if(!API_BASE||!signedIn) return;
  proxyJSON("/trip-intents",{method:"POST",body:{ref:ev.sec.id,river:ev.sec.river,section:ev.sec.section,score:ev.opportunity}}).catch(()=>{});
}
const TRIP_SPECIES=["STL","CHN","COH","BNT","BKT","RBT","ATS"];
const torontoDayKey=(d=new Date())=>{ try{ return d.toLocaleDateString("en-CA",{timeZone:"America/Toronto"}); }catch{ return d.toISOString().slice(0,10); } };
// Ten-second trip report: did you fish, did you catch, what, and the water
// temperature if you took it. Blank days are the point: they let us measure
// whether the score was right.
function TripReportForm({sec,score=null,dayKey,signedIn,onDone,onCancel,intentId,title}){
  const [fished,setFished]=useState(true), [caught,setCaught]=useState(null), [sp,setSp]=useState([]);
  const [temp,setTemp]=useState(""), [note,setNote]=useState(""), [busy,setBusy]=useState(false), [done,setDone]=useState(false), [err,setErr]=useState("");
  if(!API_BASE) return null;
  if(!signedIn) return (<div style={{marginTop:10,fontSize:12.5,color:C.textDim,lineHeight:1.5}}>Sign in to report a trip. It takes ten seconds and makes the scores better for everyone.</div>);
  const day=dayKey||torontoDayKey();
  const opts=[...new Set([...(sec.species||[]).filter(k=>TRIP_SPECIES.includes(k)),...TRIP_SPECIES])].slice(0,6);
  const chip=(on)=>({fontFamily:sans,fontSize:12.5,fontWeight:700,padding:"7px 11px",borderRadius:18,cursor:"pointer",border:`1px solid ${on?C.pine:C.line}`,background:on?C.pine:C.bone,color:on?C.headText:C.pine});
  const label={fontFamily:sans,fontSize:10.5,letterSpacing:0.6,textTransform:"uppercase",fontWeight:700,color:C.brassDeep||C.amberDeep,margin:"12px 0 6px"};
  const counts=[["0",0],["1",1],["2 to 3",2],["4+",4]];
  const submit=async()=>{ if(fished&&caught==null){ setErr("Tap how many you caught (0 counts)."); return; }
    setErr(""); setBusy(true);
    try{ await proxyJSON("/trip-reports",{method:"POST",body:{ref:sec.id,river:sec.river,section:sec.section,dayKey:day,fished,caught:fished?caught:0,species:fished&&caught>0?sp:[],waterTempC:temp===""?null:+temp,note,scoreAtTrip:score}});
      setDone(true); logEvent("trip_report",sec.id,{fished,caught}); onDone&&onDone();
    }catch(e){ setErr("Couldn't save just now. Try again."); } finally{ setBusy(false); } };
  if(done) return (<div style={{marginTop:10,padding:"10px 12px",borderRadius:9,background:`${C.pine}12`,fontSize:13,color:C.pine,fontWeight:600,lineHeight:1.5}}>
    Thanks. {fished&&caught>0?"Nice work. ":""}Every report, blank days included, makes the morning scores sharper.</div>);
  return (<div style={{marginTop:10,padding:"12px 13px",border:`1px solid ${C.line}`,borderRadius:11,background:C.bone}}>
    {title && <div style={{fontFamily:serif,fontSize:16,fontWeight:700,color:C.pine,marginBottom:2}}>{title}</div>}
    <div style={label}>Did you fish?</div>
    <div style={{display:"flex",gap:7,flexWrap:"wrap"}}>
      <button style={chip(fished)} onClick={()=>setFished(true)}>Yes</button>
      <button style={chip(!fished)} onClick={()=>setFished(false)}>No, didn't go</button>
    </div>
    {fished && (<>
      <div style={label}>How many did you catch?</div>
      <div style={{display:"flex",gap:7,flexWrap:"wrap"}}>{counts.map(([t,v])=><button key={t} style={chip(caught===v)} onClick={()=>setCaught(v)}>{t}</button>)}</div>
      {caught>0 && (<><div style={label}>What were they?</div>
        <div style={{display:"flex",gap:7,flexWrap:"wrap"}}>{opts.map(k=><button key={k} style={chip(sp.includes(k))} onClick={()=>setSp(x=>x.includes(k)?x.filter(y=>y!==k):[...x,k])}>{(SPECIES[k]&&SPECIES[k].name)||k}</button>)}</div></>)}
      <div style={label}>Water temperature (optional)</div>
      <div style={{display:"flex",alignItems:"center",gap:8}}>
        <input inputMode="decimal" value={temp} onChange={e=>setTemp(e.target.value.replace(/[^0-9.\-]/g,""))} placeholder="e.g. 9" aria-label="Water temperature in degrees Celsius"
          style={{width:90,padding:"8px 10px",borderRadius:8,border:`1px solid ${C.line}`,background:"#fff",fontFamily:sans,fontSize:16}}/>
        <span style={{fontSize:13,color:C.textDim}}>°C</span>
      </div>
    </>)}
    <input value={note} onChange={e=>setNote(e.target.value)} maxLength={300} placeholder="Anything worth noting? (optional, private)"
      style={{width:"100%",marginTop:12,padding:"9px 11px",borderRadius:8,border:`1px solid ${C.line}`,background:"#fff",fontFamily:sans,fontSize:16,boxSizing:"border-box"}}/>
    {err && <div role="alert" style={{fontSize:12.5,color:C.brick,marginTop:8}}>{err}</div>}
    <div style={{display:"flex",gap:8,marginTop:12}}>
      <button disabled={busy} onClick={submit} style={{...btnBig,flex:1,justifyContent:"center",background:C.pine,borderColor:C.pine,color:C.headText,opacity:busy?0.6:1}}>{busy?"Saving…":"Save report"}</button>
      {onCancel && <button onClick={onCancel} style={{...btn,borderColor:C.line,color:C.textDim}}>Not now</button>}
    </div>
    <div style={{fontSize:11,color:C.textFaint,marginTop:8,lineHeight:1.4}}>We keep the river, never your spot. River totals show only after a few reports, two days later.</div>
  </div>);
}
function ActionBar({ev,signedIn}){
  const sec=ev.sec;
  const [logOpen,setLogOpen]=useState(false);
  const t=ev.reg?(REG_TONE[ev.reg.tone]||REG_TONE.amber):null;
  const cell={display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",gap:3,minHeight:50,padding:"7px 4px",borderRadius:9,
    fontFamily:sans,fontSize:11.5,fontWeight:700,lineHeight:1.15,textAlign:"center",whiteSpace:"nowrap",cursor:"pointer",textDecoration:"none",
    border:`1px solid ${C.line}`,background:C.bone,color:C.pine};
  const openRegs=()=>window.dispatchEvent(new CustomEvent("mk-reg",{detail:{sec}}));
  return (<div style={{marginTop:12}}>
    <div className="mk-actions">
      {t && <button onClick={openRegs} title={ev.reg.detail} style={{...cell,borderColor:t.bd,background:t.bg,color:t.fg}}><Icon name={t.ic} size={16}/>{ev.reg.label}</button>}
      <a href={directionsUrl(sec.lat,sec.lon)} target="_blank" rel="noopener noreferrer" onClick={()=>{ logEvent("directions",sec.id); noteTripIntent(ev,signedIn); }} style={cell}><Icon name="map" size={16}/>Directions</a>
      {API_BASE && <button onClick={()=>setLogOpen(o=>!o)} style={{...cell,...(logOpen?{borderColor:C.brass,background:`${C.brass}18`}:{})}}><Icon name="plus" size={16}/>Report a trip</button>}
    </div>
    {logOpen && <TripReportForm sec={sec} score={ev.opportunity} signedIn={signedIn} onDone={()=>{}} onCancel={()=>setLogOpen(false)}/>}
  </div>);
}
function RecCard({ev,rank,m,dist,isSaved,onToggleSave,premium=true,onUpgrade,signedIn,logged,trend}){
  const sec=ev.sec, cd=ev.cond;
  const [panel,setPanel]=useState(null); // "adv" | "depth" | null
  const toggle=(p)=>setPanel(cur=>cur===p?null:p);
  const bottomBtn=(active)=>({display:"flex",alignItems:"center",justifyContent:"center",gap:6,flex:1,fontFamily:sans,fontSize:12.5,fontWeight:700,padding:"10px",borderRadius:9,cursor:"pointer",border:`1px solid ${active?C.brass:C.line}`,background:active?`${C.brass}18`:C.bone,color:C.pine});
  return (<div style={{background:C.panel,border:`1px solid ${C.line}`,borderRadius:12,padding:16,marginBottom:18,position:"relative",overflow:"hidden"}}>
    <div style={{position:"absolute",top:0,left:0,width:4,height:"100%",background:scoreColor(ev.opportunity)}}/>
    {/* Header: river, section, actions right under the title; gauge on the right */}
    <div style={{display:"flex",gap:14,alignItems:"flex-start"}}>
      <div style={{flex:1,minWidth:0}}>
        {rank<=3 && <div style={{fontFamily:serif,fontSize:13,fontWeight:700,color:C.brass,marginBottom:1}}>No.{rank}</div>}
        <div style={{display:"flex",alignItems:"center",gap:8}}>
          <div style={{fontFamily:serif,fontSize:18,fontWeight:700,color:C.pine,minWidth:0}}>{sec.river}</div>
          {onToggleSave && <StarButton saved={isSaved(sec.id)} onClick={()=>onToggleSave(sec)}/>}
        </div>
        <div style={{fontSize:12.5,color:C.textDim,marginTop:2}}>{sec.section}</div>
        {dist!=null && <div style={{display:"flex",alignItems:"center",gap:5,fontFamily:sans,fontSize:14.5,fontWeight:700,color:C.pine,marginTop:5}}><Icon name="pin" size={15}/>{dist} km away</div>}
      </div>
      <Gauge value={ev.opportunity} label="Opportunity"/>
    </div>
    <ActionBar ev={ev} signedIn={signedIn}/>
    <ConditionsStrip cond={cd} opp={ev.opportunity} warm={ev.warmStress}/>
    {/* Score breakdown — full-width bars under the conditions box */}
    <div style={{width:"100%",marginTop:12,paddingTop:12,borderTop:`1px solid ${C.lineSoft}`,display:"flex",flexDirection:"column",gap:9}}>
      <Bar label="Weather" value={ev.parts.weather}/><Bar label="Water" value={ev.parts.water}/>
      <Bar label="Seasonal" value={ev.parts.seasonal}/><Bar label="Time" value={ev.parts.time}/>
      <Bar label="Habitat" value={ev.parts.habitat}/>
    </div>
    {/* Two expandable sections */}
    <div style={{display:"flex",gap:8,marginTop:12}}>
      <button onClick={()=>toggle("adv")} style={bottomBtn(panel==="adv")}>
        <Icon name={premium?"fly":"lock"} size={15}/>Strategy &amp; flies<Icon name="chevron" size={13} style={{transform:panel==="adv"?"rotate(180deg)":"none",transition:"transform .2s"}}/></button>
      <button onClick={()=>toggle("depth")} style={bottomBtn(panel==="depth")}>
        <Icon name="pin" size={15}/>Depth &amp; fish<Icon name="chevron" size={13} style={{transform:panel==="depth"?"rotate(180deg)":"none",transition:"transform .2s"}}/></button>
    </div>
    {panel==="adv" && (premium ? <AdvisorPanel ev={ev} m={m}/> : <StrategyPreview ev={ev} m={m} onUpgrade={onUpgrade}/>)}
    {panel==="depth" && <><DepthFish sec={sec} logged={logged}/><RiverIntel sec={sec} cond={cd}/></>}
  </div>);
}
function NotesBlock({month,season,top,live,cached,manual,status,now}){
  const notes=[];
  const h=now.getHours();
  notes.push(`Reading for ${now.toLocaleDateString([], {weekday:"long",month:"long",day:"numeric"})}, ${now.toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"})} · ${season.toLowerCase()}.`);
  if(manual) notes.push("Planning mode: scenario values are applied to every river for what-if comparison.");
  else if(live) notes.push("Conditions are live per river: air temperature and rainfall pulled from current weather, water temperature modeled from those readings.");
  else if(cached) notes.push("Showing your last saved live readings while offline — reconnect and refresh for current numbers.");
  else notes.push("Live weather is unavailable, so the engine is running on seasonal climate norms — treat exact temperatures as estimates and refresh when back online.");
  if(season==="Summer") notes.push("Migratory steelhead and salmon are out of the tributaries; productive water is cold-holding resident trout in tailwater and spring-fed reaches.");
  if(season==="Fall") notes.push("Chinook lead the fall push (late Aug–Sep), then coho, lake-run browns and staging steelhead. A fresh rain that bumps and stains flows is the trigger.");
  if(season==="Spring") notes.push("Peak steelhead window — fish move on rising, dropping water. Time outings to the back of a high-water event.");
  if(season==="Winter") notes.push("Overwintering steelhead hold in deeper, slower, oxygen-rich water; larger tailrace-fed systems stay fishable when small creeks lock up.");
  if(live && (h>=5&&h<8 || h>=19&&h<22)) notes.push("Low-light window right now — the most productive feeding period of the day.");
  if(live && season==="Summer" && h>=11 && h<16) notes.push("Midday summer sun: fish are deep, shaded or holding in faster oxygenated water until evening.");
  if(top) notes.push(`Strongest read right now: ${top.sec.river} — ${top.sec.section}.`);
  return (<div style={{background:C.panel,border:`1px solid ${C.lineSoft}`,borderRadius:10,padding:14,marginBottom:24}}>
    {notes.map((n,i)=>(<p key={i} style={{margin:i?"10px 0 0":0,fontSize:12.5,color:C.text,lineHeight:1.55,paddingLeft:14,position:"relative"}}>
      <span style={{position:"absolute",left:0,color:C.brass}}>›</span>{n}</p>))}
  </div>);
}
function Outlook({month}){
  const rows=[];
  for(let k=0;k<4;k++){ const mm=(month+k)%12; let label;
    const s=seasonOf(mm);
    if(s==="Fall") label="chinook → coho → lake-run brown → staging steelhead";
    else if(s==="Spring") label="steelhead run (peak) + early resident trout";
    else if(s==="Winter") label="overwintering steelhead in larger systems";
    else label="resident brook & brown trout in cold water";
    rows.push({mo:MONTHS[mm],label,here:k===0}); }
  return (<div style={{marginBottom:24}}>
    {rows.map((r,i)=>(<div key={i} style={{display:"flex",gap:12,alignItems:"baseline",padding:"10px 0",borderBottom:i<3?`1px dotted ${C.line}`:"none"}}>
      <span style={{fontFamily:mono,fontSize:11,width:34,color:r.here?C.cyan:C.textDim}}>{r.mo}</span>
      <span style={{fontSize:12.5,color:r.here?C.text:C.textDim}}>{r.label}</span></div>))}
  </div>);
}
function Method({logCount}){
  const rows=[
    ["Habitat quality","25%","Cold-water retention, holding water, structure, oxygen, spawning gravel, groundwater."],
    ["Seasonal suitability","20%","How in-season the best available species is, from monthly run-timing curves."],
    ["Current conditions","20%","Live air temp → modeled water temp, flow fit, post-rain freshness, time of day."],
    ["Historical success","15%","Encoded long-run productivity of the reach."],
    ["Recent reports","10%","Public-report signal, decayed by age (24-month ceiling)."],
    ["Water conditions","10%","Level and clarity suitability."],
  ];
  return (<div>
    <p style={{fontSize:13,color:C.text,lineHeight:1.6,margin:"0 0 16px"}}>
      Each section gets an <b>Overall Score</b> (season-independent quality), a <b>Current Opportunity Score</b> (recomputed live for the moment you open the app), and a <b>Confidence</b> rating. Opportunity is the weighted sum below; habitat + history + conditions make up <b>70%</b>, public reports only <b>10%</b>.</p>
    {rows.map(([a,b,c])=>(<div key={a} style={{display:"flex",gap:12,padding:"11px 0",borderBottom:`1px dotted ${C.line}`}}>
      <span style={{fontFamily:mono,fontSize:13,color:C.cyan,width:42}}>{b}</span>
      <div><div style={{fontSize:13,color:C.text,fontWeight:500}}>{a}</div>
        <div style={{fontSize:12,color:C.textDim,marginTop:2,lineHeight:1.5}}>{c}</div></div></div>))}
    <ScoreAccuracy/>
    <div style={{marginTop:12,fontSize:12.5,color:C.textDim,lineHeight:1.55}}>
      <b style={{color:C.pine}}>Cold-water index.</b> How well a stretch stays cold enough for trout, from Ontario's official thermal classification of the stream, our habitat model, and water temperatures members report in summer.
    </div>
    <div style={{marginTop:20,padding:14,background:C.panel,border:`1px solid ${C.line}`,borderRadius:10}}>
      <div style={{fontFamily:mono,fontSize:10,letterSpacing:1,textTransform:"uppercase",color:C.cyan,marginBottom:8}}>On this device</div>
      <p style={{fontSize:12.5,color:C.text,lineHeight:1.55,margin:0}}>
        The river database, your last weather pull, your saved location and an analysis log are stored on this iPhone in the app's own on-device database — nothing leaves the phone except the weather request itself. The app keeps showing your last-known readings even with no signal, and logs a snapshot of its top picks over time (currently <b style={{color:C.cyan}}>{logCount}</b> {logCount===1?"entry":"entries"}) — the seed of a learning record that grows the more you use it. Storage is requested as persistent so iOS keeps it between sessions; installing the app to your Home Screen is what protects it from being cleared.</p>
    </div>
    <div style={{marginTop:14,padding:14,background:`${C.cyanDeep}1a`,border:`1px solid ${C.cyanDeep}55`,borderRadius:10}}>
      <div style={{fontFamily:mono,fontSize:10,letterSpacing:1,textTransform:"uppercase",color:C.cyan,marginBottom:8}}>How the report is read</div>
      <p style={{fontSize:12.5,color:C.text,lineHeight:1.55,margin:0}}>
        Air temperature and rainfall are fetched live per river from Open-Meteo and refresh every 30 minutes. Water temperature is <b>modeled</b> from a multi-day air-temp average damped by each reach's cold-water retention — there's no public real-time temperature gauge on most of these rivers. Flow is <b>estimated</b> from recent rainfall; wiring in true Water Survey of Canada gauge data needs a small backend proxy because browsers block those endpoints directly. Persistent learning (storing analyses, tuning confidence over time) also needs a database. The DATA / ENGINE / LIVE / UI split means each of those upgrades drops in without touching the scoring logic.</p>
    </div>
    <div style={{marginTop:14,padding:14,background:`${C.amber}14`,border:`1px solid ${C.amber}55`,borderRadius:10}}>
      <div style={{fontFamily:mono,fontSize:10,letterSpacing:1,textTransform:"uppercase",color:C.amber,marginBottom:8}}>Before you fish</div>
      <p style={{fontSize:12.5,color:C.text,lineHeight:1.55,margin:0}}>
        Always confirm open seasons, gear and limits in the current Ontario Fishing Regulations Summary for the relevant zone — FMZ 16 and 17 around Toronto, FMZ 13/14 for Georgian Bay tributaries — plus waterbody exceptions and seasonal sanctuary (spawning) closures. Several reaches here, including Twelve Mile Creek and the upper Credit, carry special rules. When water is warm, the kindest call is often not to target trout at all.</p>
    </div>
  </div>);
}
function Footer(){
  return (<div style={{marginTop:28,paddingTop:16,borderTop:`2px dotted ${C.line}`,fontSize:11,color:C.textFaint,lineHeight:1.6}}>
    Habitat and run-timing records are researched estimates for planning, not a substitute for on-the-water judgement or official regulations. Parking, driving and walking routes are drawn from OpenStreetMap and OSRM as a convenience — always confirm access and legality on site.</div>);
}

/* ------------------------------- PWA MOUNT -------------------------------- */
const _root=document.getElementById("root");
if(_root) createRoot(_root).render(<App/>);
if("serviceWorker" in navigator){
  window.addEventListener("load",()=>{ navigator.serviceWorker.register("./sw.js").catch(()=>{}); });
}
