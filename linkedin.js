// LinkedIn auto-post for the Parachar COMPANY PAGE only (owner 17 Nov: never the personal profile).
// Needs repo variable LI_ORG (the page's number from linkedin.com/company/<number>/admin/) and an LI_TOKEN made
// with w_organization_social by an app that has the Community Management API. Without LI_ORG nothing is posted.
// Usage: node linkedin.js post [YYYY-MM-DD]   -> posts linkedin/queue/<date>-*.json, moves it to linkedin/published/
//        node linkedin.js reel [YYYY-MM-DD]   -> if that day's file has a "reel" (LinkedIn video), writes its render spec
//                                                 and prints the path (the workflow renders it, then posts)
//        node linkedin.js check               -> verifies the token and prints the page URN it would post as
// Env: LI_TOKEN (secret, 60-day token from LinkedIn's OAuth token generator), LI_VERSION (YYYYMM, optional),
//      LI_TOKEN_DATE (YYYY-MM-DD the token was made; warns after 50 days), DRY_RUN=1 to only print.
// No connection requests, DMs or comments on other people's posts: those stay manual (LinkedIn bans bots).
const fs = require('fs'), path = require('path');
// LinkedIn retires each API version about a year after release. Default = 2 months ago; if LinkedIn says a version
// is not active (426 NONEXISTENT_VERSION), step back one month and retry, up to 9 times.
const ym = back => { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - back); return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}`; };
const RAW = process.env.LI_TOKEN || '', DRY = process.env.DRY_RUN === '1';
// Tolerate common paste slips: spaces/newlines, quotes, a leading "Bearer ".
const TOKEN = RAW.trim().replace(/^["']|["']$/g, '').replace(/^Bearer\s+/i, '').trim();
if (RAW) console.error(`LI_TOKEN shape: ${TOKEN.length} chars${RAW !== TOKEN ? ' (cleaned whitespace/quotes/Bearer)' : ''}, starts ${TOKEN.slice(0, 2)}…`);
let VER = process.env.LI_VERSION || ym(2);
const API = 'https://api.linkedin.com';
// MAKE_LI_HOOK (secret): a Make.com webhook whose scenario posts to the page with Make's own LinkedIn connection.
// When set, posts go through Make and LI_TOKEN is not needed (our own app's token kept getting 401 from LinkedIn).
const HOOK = (process.env.MAKE_LI_HOOK || '').trim();
const REPO = process.env.GITHUB_REPOSITORY || 'ny9813136114/parachar-social';
const H = (extra = {}) => ({ Authorization: `Bearer ${TOKEN}`, 'LinkedIn-Version': VER, 'X-Restli-Protocol-Version': '2.0.0', ...extra });

async function req(method, url, body, headers = {}, tries = 0) {
  const r = await fetch(url, { method, headers: H(headers), body });
  const t = await r.text();
  if (r.status === 426 && /NONEXISTENT_VERSION|not active/i.test(t) && tries < 9) {
    const n = Number(VER.slice(0, 4)) * 12 + Number(VER.slice(4, 6)) - 2; // one month earlier
    console.log(`LinkedIn-Version ${VER} not active, trying ${VER = `${Math.floor(n / 12)}${String(n % 12 + 1).padStart(2, '0')}`}`);
    return req(method, url, body, headers, tries + 1);
  }
  if (!r.ok) throw new Error(`${method} ${url} -> ${r.status} ${t.slice(0, 500)}`);
  return { r, json: t ? (() => { try { return JSON.parse(t); } catch { return t; } })() : null };
}
const ORG = (process.env.LI_ORG || '').trim();
const ORG_URN = ORG ? (ORG.startsWith('urn:') ? ORG : `urn:li:organization:${ORG.replace(/\D/g, '')}`) : '';
// The page the token can post as. Throws if LI_ORG is not set, so nothing ever goes to a personal profile.
async function me() {
  if (!ORG_URN) throw new Error('LI_ORG not set: company page not configured, nothing posted (see linkedin/README.md)');
  if (TOKEN) { // read check: the token must be able to see the page
    try { await req('GET', `${API}/rest/organizations/${ORG_URN.split(':').pop()}`); }
    catch (e) { console.log(`::warning::could not read page ${ORG_URN} with this token (${e.message.slice(0, 200)})`); }
  }
  return ORG_URN;
}

async function upload(kind, author, file) { // kind: images | documents
  const { json } = await req('POST', `${API}/rest/${kind}?action=initializeUpload`,
    JSON.stringify({ initializeUploadRequest: { owner: author } }), { 'Content-Type': 'application/json' });
  const { uploadUrl } = json.value; const urn = json.value.image || json.value.document;
  const r = await fetch(uploadUrl, { method: 'PUT', headers: { Authorization: `Bearer ${TOKEN}` }, body: fs.readFileSync(file) });
  if (!r.ok) throw new Error(`upload ${file} -> ${r.status}`);
  return urn;
}
// Video (Videos API): initialize, PUT each part, finalize with the part ETags, then wait until LinkedIn has processed it.
async function uploadVideo(author, file) {
  const size = fs.statSync(file).size;
  const { json } = await req('POST', `${API}/rest/videos?action=initializeUpload`,
    JSON.stringify({ initializeUploadRequest: { owner: author, fileSizeBytes: size, uploadCaptions: false, uploadThumbnail: false } }),
    { 'Content-Type': 'application/json' });
  const { video, uploadInstructions, uploadToken = '' } = json.value;
  const buf = fs.readFileSync(file), etags = [];
  for (const u of uploadInstructions) {
    const r = await fetch(u.uploadUrl, { method: 'PUT', headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/octet-stream' },
      body: buf.subarray(u.firstByte, u.lastByte + 1) });
    if (!r.ok) throw new Error(`video part upload -> ${r.status} ${(await r.text()).slice(0, 200)}`);
    etags.push(r.headers.get('etag'));
  }
  await req('POST', `${API}/rest/videos?action=finalizeUpload`,
    JSON.stringify({ finalizeUploadRequest: { video, uploadToken, uploadedPartIds: etags } }), { 'Content-Type': 'application/json' });
  for (let i = 0; i < 40; i++) { // usually under a minute
    const { json: v } = await req('GET', `${API}/rest/videos/${encodeURIComponent(video)}`);
    if (v.status === 'AVAILABLE') return video;
    if (v.status === 'PROCESSING_FAILED') throw new Error(`LinkedIn could not process the video: ${JSON.stringify(v).slice(0, 300)}`);
    await new Promise(s => setTimeout(s, 15000));
  }
  throw new Error('LinkedIn video processing took over 10 minutes');
}
// A queued file with "reel" is a LinkedIn video: the workflow renders it to out/<reel.id>/<reel.id>.mp4 first.
const videoFile = spec => path.join('out', spec.reel.id, `${spec.reel.id}.mp4`);
function todays(date) {
  const f = fs.readdirSync('linkedin/queue').filter(n => n.startsWith(date) && n.endsWith('.json')).sort()[0];
  return f ? { f, spec: JSON.parse(fs.readFileSync(path.join('linkedin/queue', f), 'utf8')) } : null;
}

// LinkedIn "little text" format: escape reserved characters in commentary.
const esc = s => s.replace(/[\\|{}@\[\]()<>#*_~]/g, c => '\\' + c);

function tokenAgeCheck() {
  const d = process.env.LI_TOKEN_DATE; if (!d) return;
  const days = Math.floor((Date.now() - Date.parse(d)) / 864e5);
  if (days >= 60) throw new Error(`LinkedIn token is ${days} days old and has expired. Make a new one (linkedin/README.md) and update LI_TOKEN + LI_TOKEN_DATE.`);
  if (days >= 50) console.log(`::warning::LinkedIn token is ${days} days old; renew before day 60 (linkedin/README.md).`);
}

async function post(date) {
  const files = fs.readdirSync('linkedin/queue').filter(f => f.startsWith(date) && f.endsWith('.json')).sort();
  if (!files.length) { console.log(`No LinkedIn post queued for ${date}.`); return; }
  const f = files[0], spec = JSON.parse(fs.readFileSync(path.join('linkedin/queue', f), 'utf8'));
  if (spec.needs_owner) { console.log(`::warning::${f} needs the owner's input (${spec.needs_owner}); skipped.`); return; }
  if (HOOK) return postViaMake(f, spec);
  tokenAgeCheck();
  const author = await me(); // read-only check, so a dry run also proves the token works
  if (DRY) console.log(TOKEN ? `Token OK (author ${author})` : '::warning::No LI_TOKEN: token not checked.');
  const body = { author, commentary: esc(spec.text.trim()), visibility: 'PUBLIC',
    distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] },
    lifecycleState: 'PUBLISHED', isReshareDisabledByAuthor: false };
  if (spec.reel) {
    const file = videoFile(spec);
    if (!fs.existsSync(file)) throw new Error(`missing rendered video ${file} (the workflow renders it before posting)`);
    const urn = DRY ? 'urn:li:video:DRY' : await uploadVideo(author, file);
    body.content = { media: { id: urn, title: (spec.media && spec.media.title) || spec.id } };
  } else if (spec.media) {
    const file = path.join('linkedin/media', spec.media.file);
    if (!fs.existsSync(file)) throw new Error(`missing media ${file}`);
    const kind = spec.media.type === 'document' ? 'documents' : 'images';
    const urn = DRY ? `urn:li:${kind}:DRY` : await upload(kind, author, file);
    body.content = { media: { id: urn, title: spec.media.title || spec.id } };
  }
  if (DRY) { console.log(JSON.stringify({ file: f, body, first_comment: spec.first_comment || null }, null, 2)); return; }
  const { r } = await req('POST', `${API}/rest/posts`, JSON.stringify(body), { 'Content-Type': 'application/json' });
  const postUrn = r.headers.get('x-restli-id');
  console.log(`Posted ${f} -> ${postUrn}`);
  if (spec.first_comment) {
    await new Promise(s => setTimeout(s, 8000));
    try {
      await req('POST', `${API}/rest/socialActions/${encodeURIComponent(postUrn)}/comments`,
        JSON.stringify({ actor: author, object: postUrn, message: { text: spec.first_comment } }), { 'Content-Type': 'application/json' });
      console.log('First comment added.');
    } catch (e) { console.log(`::warning::post is live but first comment failed: ${e.message}`); }
  }
  spec.posted = { at: new Date().toISOString(), urn: postUrn };
  fs.mkdirSync('linkedin/published', { recursive: true });
  fs.writeFileSync(path.join('linkedin/published', f), JSON.stringify(spec, null, 2));
  fs.unlinkSync(path.join('linkedin/queue', f));
}

// Post through Make. The scenario replies with {"id": "<post urn>"} once LinkedIn accepted the post.
async function postViaMake(f, spec) {
  if (!ORG_URN) throw new Error('LI_ORG not set: company page not configured, nothing posted');
  // Make can't add a first comment, and links in the post body cut LinkedIn reach (owner 4 Dec), so first_comment is not posted.
  if (spec.first_comment) console.log(`::notice::${f}: first_comment not posted (no comments through Make): ${spec.first_comment.slice(0, 80)}`);
  const body = spec.text.trim();
  const msg = { text: esc(body), media_type: 'none', media_url: '', title: (spec.media && spec.media.title) || spec.id };
  if (spec.reel) { // the workflow published the rendered video as release li-<reel.id>
    msg.media_type = 'video'; msg.media_url = `https://github.com/${REPO}/releases/download/li-${spec.reel.id}/${spec.reel.id}.mp4`;
  } else if (spec.media && spec.media.type !== 'document') {
    msg.media_type = 'image'; msg.media_url = `https://raw.githubusercontent.com/${REPO}/main/linkedin/media/${spec.media.file}`;
  } else if (spec.media) console.log(`::warning::${f}: Make has no company document post; posting the text only.`);
  if (DRY) { console.log(JSON.stringify({ file: f, via: 'make', ...msg }, null, 2)); return; }
  const r = await fetch(HOOK, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(msg) });
  const t = await r.text();
  if (!r.ok) throw new Error(`Make webhook -> ${r.status} ${t.slice(0, 300)}`);
  let id = ''; try { id = JSON.parse(t).id || ''; } catch { }
  if (!id) throw new Error(`Make did not confirm the post (reply: ${t.slice(0, 200)}). Check the scenario history in Make.`);
  console.log(`Posted ${f} via Make -> ${id}`);
  spec.posted = { at: new Date().toISOString(), urn: id, via: 'make' };
  fs.mkdirSync('linkedin/published', { recursive: true });
  fs.writeFileSync(path.join('linkedin/published', f), JSON.stringify(spec, null, 2));
  fs.unlinkSync(path.join('linkedin/queue', f));
}

(async () => {
  const [cmd, arg] = process.argv.slice(2);
  if (!TOKEN && !HOOK && !DRY && cmd !== 'reel') { console.log('::warning::LI_TOKEN secret not set; nothing posted.'); return; }
  if (cmd === 'reel') { // print the date's video spec path (written to out/) or nothing: the workflow renders it
    const t = todays(arg || new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10));
    if (t && t.spec.reel && !t.spec.needs_owner) {
      const reel = { style: 'services', format: 'li', ...t.spec.reel };
      fs.mkdirSync('out', { recursive: true }); fs.writeFileSync(`out/li-${reel.id}.json`, JSON.stringify(reel, null, 2));
      console.log(`out/li-${reel.id}.json`);
    }
    return;
  }
  if (cmd === 'probe') { // status codes only, for debugging auth; prints no secrets
    if (process.env.LI_CLIENT_ID && process.env.LI_CLIENT_SECRET) { // LinkedIn's own check of the exact token GitHub holds
      const r = await fetch('https://www.linkedin.com/oauth/v2/introspectToken', { method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: TOKEN, client_id: process.env.LI_CLIENT_ID.trim(), client_secret: process.env.LI_CLIENT_SECRET.trim() }) });
      const j = await r.json().catch(() => ({}));
      console.log('introspect', r.status, JSON.stringify({ active: j.active, status: j.status, scope: j.scope, auth_type: j.auth_type,
        created_at: j.created_at && new Date(j.created_at * 1000).toISOString(), expires_at: j.expires_at && new Date(j.expires_at * 1000).toISOString(),
        error: j.error, error_description: j.error_description }));
    } else console.log('introspect skipped: add secrets LI_CLIENT_ID and LI_CLIENT_SECRET (from the app Auth tab) to run it');
    const o = encodeURIComponent(ORG_URN), id = ORG_URN.split(':').pop();
    for (const [u, h] of [[`${API}/rest/organizations/${id}`, 1], [`${API}/v2/organizations/${id}`, 0],
      [`${API}/rest/posts?q=author&author=${o}&count=1`, 1], [`${API}/v2/me`, 0], [`${API}/v2/userinfo`, 0],
      [`${API}/rest/organizationAcls?q=roleAssignee`, 1]]) {
      const r = await fetch(u, { headers: h ? H() : { Authorization: `Bearer ${TOKEN}`, 'X-Restli-Protocol-Version': '2.0.0' } });
      console.log(r.status, u.replace(API, ''), (await r.text()).slice(0, 160));
    }
    return;
  }
  if (cmd === 'check') { tokenAgeCheck(); console.log('Token OK, author', await me()); return; }
  if (cmd === 'post') return post(arg || new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10));
  console.log('usage: node linkedin.js post [YYYY-MM-DD] | check');
})().catch(e => { console.error(e.message); process.exit(1); });
