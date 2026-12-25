const SESSION_COOKIE = "kb_admin";
const SESSION_SECONDS = 60 * 60 * 12;
const PLAY_SECONDS = 6 * 60 * 60;

const json = (body, status = 200, extra = {}) => new Response(JSON.stringify(body), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra },
});
const fail = (message, status = 400) => json({ error: message }, status);
const encoder = new TextEncoder();
const hex = bytes => [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, "0")).join("");
const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
const uuid = () => crypto.randomUUID();

async function hmac(secret, message) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", key, encoder.encode(message));
}
async function issueSession(secret) {
  const expiry = Math.floor(Date.now() / 1000) + SESSION_SECONDS;
  return `${expiry}.${b64url(await hmac(secret, String(expiry)))}`;
}
async function validSession(request, secret) {
  const cookie = request.headers.get("Cookie") || "";
  const raw = cookie.split(";").map(x => x.trim()).find(x => x.startsWith(`${SESSION_COOKIE}=`))?.slice(SESSION_COOKIE.length + 1);
  if (!raw || !secret) return false;
  const [expiryText, signature] = raw.split(".");
  const expiry = Number(expiryText);
  if (!Number.isFinite(expiry) || expiry < Date.now() / 1000 || !signature) return false;
  const expected = b64url(await hmac(secret, expiryText));
  if (signature.length !== expected.length) return false;
  let mismatch = 0;
  for (let i = 0; i < signature.length; i++) mismatch |= signature.charCodeAt(i) ^ expected.charCodeAt(i);
  return mismatch === 0;
}
const cookieHeader = value => `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_SECONDS}`;
const clearCookie = `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
async function readJson(request) {
  try { return await request.json(); } catch { return null; }
}
function safeText(value, max = 150) { return String(value ?? "").trim().slice(0, max); }

async function adminApi(request, env, path) {
  if (path === "/api/admin/login" && request.method === "POST") {
    const body = await readJson(request);
    if (!env.ADMIN_PASSWORD || !env.SESSION_SECRET) return fail("Admin login is not configured yet.", 503);
    const supplied = String(body?.password || "");
    if (supplied !== env.ADMIN_PASSWORD) return fail("Incorrect password.", 401);
    const session = await issueSession(env.SESSION_SECRET);
    return json({ ok: true }, 200, { "set-cookie": cookieHeader(session) });
  }
  if (path === "/api/admin/logout" && request.method === "POST") return json({ ok: true }, 200, { "set-cookie": clearCookie });
  if (!await validSession(request, env.SESSION_SECRET)) return fail("Sign in to the studio first.", 401);
  if (path === "/api/admin/me" && request.method === "GET") return json({ ok: true, studio: "KB CINEMATIC" });
  if (path === "/api/admin/films" && request.method === "GET") {
    const result = await env.DB.prepare("SELECT films.id,title,client_name,price_paise,share_token,free_view_used,replay_credits,view_count,created_at,EXISTS(SELECT 1 FROM film_payment_qrs q WHERE q.film_id=films.id) AS has_payment_qr FROM films ORDER BY created_at DESC").all();
    return json({ films: result.results || [] });
  }
  const priceRoute = path.match(/^\/api\/admin\/films\/([0-9a-f-]{36})\/price$/i);
  if (priceRoute && request.method === "PUT") {
    const body = await readJson(request);
    const pricePaise = Math.round(Number(body?.price) * 100);
    if (!Number.isSafeInteger(pricePaise) || pricePaise < 100) return fail("Enter a replay price of at least ₹1.");
    const updated = await env.DB.prepare("UPDATE films SET price_paise=? WHERE id=? RETURNING id,price_paise").bind(pricePaise, priceRoute[1]).first();
    if (!updated) return fail("Film entry not found.", 404);
    return json({ ok: true, film: updated });
  }
  const qrRoute = path.match(/^\/api\/admin\/films\/([0-9a-f-]{36})\/qr$/i);
  if (qrRoute && request.method === "POST") {
    const filmId = qrRoute[1];
    const film = await env.DB.prepare("SELECT id FROM films WHERE id=?").bind(filmId).first();
    if (!film) return fail("Film entry not found.", 404);
    const mime = (request.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    const ext = ({ "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" })[mime];
    const declaredBytes = Number(request.headers.get("content-length") || 0);
    if (!ext || declaredBytes > 5 * 1024 * 1024) return fail("Upload a PNG, JPG, or WebP payment QR image up to 5 MiB.");
    const image = await request.arrayBuffer();
    if (!image.byteLength || image.byteLength > 5 * 1024 * 1024) return fail("Upload a PNG, JPG, or WebP payment QR image up to 5 MiB.");
    const objectKey = `payment-qrs/${film.id}/${uuid()}.${ext}`;
    await env.VIDEOS.put(objectKey, image, { httpMetadata: { contentType: mime, cacheControl: "private, no-store" } });
    const previous = await env.DB.prepare("SELECT object_key FROM film_payment_qrs WHERE film_id=?").bind(film.id).first();
    await env.DB.prepare("INSERT INTO film_payment_qrs(film_id,object_key,mime_type) VALUES(?,?,?) ON CONFLICT(film_id) DO UPDATE SET object_key=excluded.object_key,mime_type=excluded.mime_type,updated_at=CURRENT_TIMESTAMP").bind(film.id, objectKey, mime).run();
    if (previous?.object_key) await env.VIDEOS.delete(previous.object_key);
    return json({ ok: true });
  }
  if (qrRoute && request.method === "DELETE") {
    const current = await env.DB.prepare("SELECT object_key FROM film_payment_qrs WHERE film_id=?").bind(qrRoute[1]).first();
    if (current?.object_key) await env.VIDEOS.delete(current.object_key);
    await env.DB.prepare("DELETE FROM film_payment_qrs WHERE film_id=?").bind(qrRoute[1]).run();
    return json({ ok: true });
  }
  const approveReplay = path.match(/^\/api\/admin\/films\/([0-9a-f-]{36})\/approve-replay$/i);
  if (approveReplay && request.method === "POST") {
    const result = await env.DB.prepare("UPDATE films SET replay_credits=1 WHERE id=? RETURNING id").bind(approveReplay[1]).first();
    if (!result) return fail("Film entry not found.", 404);
    return json({ ok: true });
  }
  const deleteFilm = path.match(/^\/api\/admin\/films\/([0-9a-f-]{36})$/i);
  if (deleteFilm && request.method === "DELETE") {
    const film = await env.DB.prepare("SELECT id,object_key FROM films WHERE id=?").bind(deleteFilm[1]).first();
    if (!film) return fail("Film entry not found.", 404);
    const qr = await env.DB.prepare("SELECT object_key FROM film_payment_qrs WHERE film_id=?").bind(film.id).first();
    await env.VIDEOS.delete(film.object_key);
    if (qr?.object_key) await env.VIDEOS.delete(qr.object_key);
    await env.DB.batch([
      env.DB.prepare("DELETE FROM payments WHERE film_id=?").bind(film.id),
      env.DB.prepare("DELETE FROM play_sessions WHERE film_id=?").bind(film.id),
      env.DB.prepare("DELETE FROM film_payment_qrs WHERE film_id=?").bind(film.id),
      env.DB.prepare("DELETE FROM films WHERE id=?").bind(film.id),
    ]);
    return json({ ok: true });
  }
  if (path === "/api/admin/upload-start" && request.method === "POST") {
    const body = await readJson(request);
    const title = safeText(body?.title, 120);
    const mime = safeText(body?.mime, 100);
    const bytes = Number(body?.size);
    const price = Math.round(Number(body?.price) * 100);
    if (!title || !mime.startsWith("video/") || !Number.isFinite(bytes) || bytes < 1 || bytes > 5 * 1024 ** 3 || !Number.isFinite(price) || price < 100) return fail("Enter a title, video file up to 5 GiB, and replay price of at least ₹1.");
    const id = uuid();
    const objectKey = `${id}.${mime === "video/quicktime" ? "mov" : mime === "video/webm" ? "webm" : "mp4"}`;
    const upload = await env.VIDEOS.createMultipartUpload(objectKey, { httpMetadata: { contentType: mime } });
    return json({ id, objectKey, uploadId: upload.uploadId, mime, title, client: safeText(body?.client, 120), price, size: bytes });
  }
  if (path === "/api/admin/upload-part" && request.method === "PUT") {
    const params = new URL(request.url).searchParams;
    const key = safeText(params.get("key"), 100), uploadId = safeText(params.get("uploadId"), 500);
    const partNumber = Number(params.get("partNumber"));
    if (!/^[0-9a-f-]{36}\.(mp4|mov|webm)$/.test(key) || !uploadId || !Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10000) return fail("Upload part details are invalid.");
    const upload = env.VIDEOS.resumeMultipartUpload(key, uploadId);
    const part = await upload.uploadPart(partNumber, request.body);
    return json({ partNumber, etag: part.etag });
  }
  if (path === "/api/admin/films/complete" && request.method === "POST") {
    const body = await readJson(request);
    const id = safeText(body?.id, 50);
    const title = safeText(body?.title, 120);
    const key = safeText(body?.objectKey, 100);
    const mime = safeText(body?.mime, 100);
    const client = safeText(body?.client, 120);
    const price = Math.round(Number(body?.price) * 100);
    if (!/^[0-9a-f-]{36}\.(mp4|mov|webm)$/.test(key) || !title || !Number.isFinite(price) || price < 100) return fail("Upload details are incomplete.");
    const uploadId = safeText(body?.uploadId, 500);
    const parts = Array.isArray(body?.parts) ? body.parts : [];
    if (!uploadId || !parts.length || parts.some(p => !Number.isInteger(Number(p.partNumber)) || !/^[a-f0-9-]+$/i.test(p.etag))) return fail("Upload parts are incomplete.");
    const upload = env.VIDEOS.resumeMultipartUpload(key, uploadId);
    await upload.complete(parts.map(p => ({ partNumber: Number(p.partNumber), etag: p.etag })));
    const existing = await env.VIDEOS.head(key);
    if (!existing) return fail("Video upload did not finish. Try uploading it again.", 409);
    const shareToken = b64url(crypto.getRandomValues(new Uint8Array(24)));
    await env.DB.prepare("INSERT INTO films (id,title,client_name,object_key,mime_type,price_paise,share_token) VALUES (?,?,?,?,?,?,?)").bind(id, title, client, key, mime, price, shareToken).run();
    return json({ ok: true, film: { id, title, client, shareToken, price } }, 201);
  }
  return fail("Not found.", 404);
}

async function publicApi(request, env, path) {
  const qrMatch = path.match(/^\/api\/watch\/([A-Za-z0-9_-]+)\/qr$/);
  if (qrMatch && request.method === "GET") {
    const qr = await env.DB.prepare("SELECT q.object_key,q.mime_type FROM film_payment_qrs q JOIN films f ON f.id=q.film_id WHERE f.share_token=?").bind(qrMatch[1]).first();
    if (!qr) return fail("Payment QR is not available for this film yet.", 404);
    const object = await env.VIDEOS.get(qr.object_key);
    if (!object) return fail("Payment QR is unavailable.", 404);
    const headers = new Headers({ "content-type": qr.mime_type, "cache-control": "private, no-store", "x-content-type-options": "nosniff" });
    return new Response(object.body, { headers });
  }
  const watchMatch = path.match(/^\/api\/watch\/([A-Za-z0-9_-]+)$/);
  if (watchMatch && request.method === "GET") {
    const film = await env.DB.prepare("SELECT title,client_name,price_paise,free_view_used,replay_credits,EXISTS(SELECT 1 FROM film_payment_qrs q WHERE q.film_id=films.id) AS has_payment_qr FROM films WHERE share_token=?").bind(watchMatch[1]).first();
    if (!film) return fail("This private film link is invalid or has expired.", 404);
    return json({ title: film.title, client: film.client_name, price: film.price_paise, freeAvailable: !film.free_view_used, replayCredits: film.replay_credits, paymentQrAvailable: !!film.has_payment_qr });
  }
  const startMatch = path.match(/^\/api\/watch\/([A-Za-z0-9_-]+)\/start$/);
  if (startMatch && request.method === "POST") {
    const token = startMatch[1];
    let used = await env.DB.prepare("UPDATE films SET free_view_used=1, view_count=view_count+1 WHERE share_token=? AND free_view_used=0 RETURNING id,object_key").bind(token).first();
    if (!used) used = await env.DB.prepare("UPDATE films SET view_count=view_count+1 WHERE share_token=? AND replay_credits>0 RETURNING id,object_key").bind(token).first();
    if (!used) return fail("Your free viewing has been used. Pay for a replay to watch again.", 402);
    const sessionId = b64url(crypto.getRandomValues(new Uint8Array(32)));
    const expiry = Math.floor(Date.now() / 1000) + PLAY_SECONDS;
    await env.DB.prepare("INSERT INTO play_sessions(id,film_id,expires_at) VALUES(?,?,?)").bind(sessionId, used.id, expiry).run();
    return json({ stream: `/api/stream/${sessionId}`, expiresAt: expiry });
  }
  const streamMatch = path.match(/^\/api\/stream\/([A-Za-z0-9_-]+)$/);
  if (streamMatch && (request.method === "GET" || request.method === "HEAD")) {
    const session = await env.DB.prepare("SELECT p.film_id,p.expires_at,f.object_key,f.mime_type FROM play_sessions p JOIN films f ON p.film_id=f.id WHERE p.id=?").bind(streamMatch[1]).first();
    const now = Math.floor(Date.now() / 1000);
    if (!session || session.expires_at < now) return fail("This viewing session has expired. Return to your film link.", 403);
    if (session.expires_at < now + PLAY_SECONDS / 2) {
      await env.DB.prepare("UPDATE play_sessions SET expires_at=? WHERE id=?").bind(now + PLAY_SECONDS, streamMatch[1]).run();
    }
    const rangeHeader = request.headers.get("Range");
    let object;
    if (rangeHeader) {
      const match = rangeHeader.trim().match(/^bytes=(\d*)-(\d*)$/);
      if (!match) return new Response(null, { status: 416, headers: { "content-range": "bytes */*" } });
      const head = await env.VIDEOS.head(session.object_key);
      if (!head || (!match[1] && !match[2])) return new Response(null, { status: 416, headers: { "content-range": `bytes */${head?.size ?? "*"}` } });
      const offset = match[1] ? Number(match[1]) : Math.max(0, head.size - Number(match[2]));
      if (offset >= head.size) return new Response(null, { status: 416, headers: { "content-range": `bytes */${head.size}` } });
      const end = Math.min(match[1] ? (match[2] ? Number(match[2]) : head.size - 1) : head.size - 1, head.size - 1);
      if (end < offset) return new Response(null, { status: 416, headers: { "content-range": `bytes */${head.size}` } });
      object = await env.VIDEOS.get(session.object_key, { range: { offset, length: end - offset + 1 } });
      if (!object) return fail("Video is unavailable.", 404);
      const actualEnd = Math.min(end, head.size - 1);
      const responseLength = actualEnd - offset + 1;
      const headers = new Headers({ "content-type": session.mime_type || "video/mp4", "accept-ranges": "bytes", "content-length": String(responseLength), "content-range": `bytes ${offset}-${actualEnd}/${head.size}`, "cache-control": "private, no-store" });
      object.writeHttpMetadata(headers);
      headers.set("content-range", `bytes ${offset}-${actualEnd}/${head.size}`);
      headers.set("content-length", String(responseLength));
      return new Response(request.method === "HEAD" ? null : object.body, { status: 206, headers });
    }
    object = await env.VIDEOS.get(session.object_key);
    if (!object) return fail("Video is unavailable.", 404);
    const headers = new Headers({ "content-type": session.mime_type || "video/mp4", "content-length": String(object.size), "accept-ranges": "bytes", "cache-control": "private, no-store" });
    object.writeHttpMetadata(headers);
    headers.set("cache-control", "private, no-store");
    headers.set("accept-ranges", "bytes");
    return new Response(request.method === "HEAD" ? null : object.body, { headers });
  }
  return null;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith("/api/admin/")) return await adminApi(request, env, url.pathname);
      const response = await publicApi(request, env, url.pathname);
      if (response) return response;
      if (/^\/watch\//.test(url.pathname)) {
        const asset = await env.ASSETS.fetch(new Request(new URL("/index.html", request.url), request));
        const headers = new Headers(asset.headers);
        headers.set("x-robots-tag", "noindex, nofollow, noarchive");
        headers.set("cache-control", "no-store");
        return new Response(asset.body, { status: asset.status, headers });
      }
      return env.ASSETS.fetch(request);
    } catch (error) {
      console.error("Request failed", error?.message || error);
      return fail("Something went wrong. Please try again.", 500);
    }
  },
};
