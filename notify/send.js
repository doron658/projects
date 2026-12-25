// Sends phone notifications for new items in teams/main/notes.
// Runs every ~10 minutes from GitHub Actions. Needs the secret FIREBASE_SERVICE_ACCOUNT.
const admin = require('firebase-admin');
const NK = {add:{task:'משימה חדשה',project:'פרויקט חדש'},done:{task:'משימה בוצעה',project:'פרויקט נמסר'},assign:{task:'משימה שויכה',project:'פרויקט שויך'}};
const line = n => `${(NK[n.k]||{})[n.type]||'עדכון'}: ${n.title}${n.pname?' · '+n.pname:''}${n.by?' · '+n.by:''}`;

// The key is pasted by hand, often from a phone: tolerate curly quotes and text around the JSON.
function parseKey(raw) {
  let t = String(raw).replace(/^\uFEFF/, '').replace(/[\u201C\u201D\u201E\u201F\u2033]/g, '"').replace(/[\u2018\u2019]/g, "'").replace(/\u00A0/g, ' ');
  t = t.trim();
  // copying on a phone often drops the opening brace
  if (!t.startsWith('{') && t.endsWith('}') && /^"type"\s*:/.test(t)) t = '{' + t;
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  const info = `length ${t.length}, first { at ${a}, last } at ${b}`;
  if (a < 0 || b <= a) throw new Error('The secret does not look like the key file (' + info + ')');
  try { const k = JSON.parse(t.slice(a, b + 1)); if (!k.private_key || !k.client_email) throw new Error('missing fields'); return k; }
  catch (e) { throw new Error('The secret is not the full key file (' + info + '): ' + e.message.replace(/".*"/g, '')); }
}

async function main(sendFn) {
  const sa = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (admin.apps.some(a => a && a.name === '[DEFAULT]')) {}
  else if (process.env.FIRESTORE_EMULATOR_HOST) admin.initializeApp({projectId: process.env.GCLOUD_PROJECT || 'demo-test'});
  else if (!sa) { console.log('The secret FIREBASE_SERVICE_ACCOUNT is not set yet, so nothing is sent.'); return; }
  else admin.initializeApp({credential: admin.credential.cert(parseKey(sa))});
  const db = admin.firestore(), T = db.collection('teams').doc('main');
  const team = (await T.get()).data() || {};
  if (!team.manager) { console.log('Team mode is not on.'); return; }
  const notes = (await T.collection('notes').where('sent', '==', false).get()).docs.map(d => ({id: d.id, ...d.data()}));
  const devs = (await T.collection('devices').get()).docs.map(d => ({id: d.id, ...d.data()}));
  console.log(`${notes.length} new notes, ${devs.length} devices`);
  let sent = 0;
  const workers = (await T.collection('workers').get()).docs.map(d => { try { return JSON.parse(d.data().v); } catch (e) { return {}; } });
  const mgrWid = (workers.find(w => w.kind === 'mgr') || {}).id || '';
  // who owns each device is taken from the server, never from the device record
  const owners = [];
  for (const dev of devs) {
    const uid = dev.id.split('_')[0];
    if (!dev.token) continue;
    if (uid === team.manager) { owners.push({dev, role: 'mgr', wid: mgrWid}); continue; }
    let u = null; try { u = await admin.auth().getUser(uid); } catch (e) {}
    if (!u || !u.email || !u.emailVerified) continue;
    const a = await T.collection('access').doc(u.email.toLowerCase()).get();
    if (!a.exists || !a.data().wid) continue;
    owners.push({dev, role: 'lead', wid: a.data().wid});
  }
  async function push(dev, title, body, tag) {
    const msg = {token: dev.token, webpush: {headers: {Urgency: 'high', TTL: '86400'}, data: {title, body, tag: tag || ('pt-' + Date.now()), url: process.env.APP_URL || './'}}};
    try { await sendFn(msg, dev); sent++; }
    catch (e) {
      const c = (e && (e.code || (e.errorInfo && e.errorInfo.code))) || '';
      console.log('send failed', dev.id, c);
      if (/registration-token-not-registered|invalid-registration-token|invalid-argument/.test(c)) await T.collection('devices').doc(dev.id).delete();
    }
  }
  if (notes.length) {
    for (const {dev, role, wid} of owners) {
      const mine = notes.filter(n => !(wid && n.byWid === wid) && (role === 'mgr' || n.lead === wid))
        .sort((a, b) => ((a.at && a.at.toMillis()) || 0) - ((b.at && b.at.toMillis()) || 0));
      if (!mine.length) continue;
      const title = mine.length === 1 ? ((NK[mine[0].k]||{})[mine[0].type] || 'עדכון') : `${mine.length} עדכונים חדשים`;
      const body = mine.length === 1 ? `${mine[0].title}${mine[0].pname?' · '+mine[0].pname:''}${mine[0].by?' · '+mine[0].by:''}`
        : mine.slice(-3).map(line).join('\n') + (mine.length > 3 ? `\nועוד ${mine.length - 3}` : '');
      await push(dev, title, body);
    }
    for (let i = 0; i < notes.length; i += 400) {
      const b = db.batch(); notes.slice(i, i + 400).forEach(n => b.update(T.collection('notes').doc(n.id), {sent: true})); await b.commit();
    }
  }
  // daily reminder to career staff, set by the manager in the app (Israel time)
  const rem = team.rem;
  if (rem && rem.on && rem.time && Array.isArray(rem.days)) {
    const now = process.env.NOW ? new Date(process.env.NOW) : new Date();
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false, weekday: 'short'}).formatToParts(now).map(x => [x.type, x.value]));
    const date = `${p.year}-${p.month}-${p.day}`, hm = `${p.hour === '24' ? '00' : p.hour}:${p.minute}`;
    const dow = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].indexOf(p.weekday);
    const mins = t => +t.slice(0, 2) * 60 + +t.slice(3, 5), late = mins(hm) - mins(rem.time);
    if (rem.days.includes(dow) && late >= 0 && late <= 180 && team.remSent !== date) {
      const leads = owners.filter(o => o.role === 'lead');
      for (const {dev} of leads) await push(dev, 'תזכורת', rem.text || 'להיכנס לאפליקציה ולעדכן את המשימות שלך', 'pt-rem-' + date);
      await T.update({remSent: date});
      console.log(`reminder sent to ${leads.length} career-staff devices`);
    }
  }
  // keep 30 days
  const old = admin.firestore.Timestamp.fromMillis(Date.now() - 30 * 864e5);
  const stale = (await T.collection('notes').where('at', '<', old).limit(400).get()).docs;
  if (stale.length) { const b = db.batch(); stale.forEach(d => b.delete(d.ref)); await b.commit(); }
  console.log(`sent ${sent} notifications, removed ${stale.length} old notes`);
}
module.exports = main;
if (require.main === module) main((msg) => admin.messaging().send(msg)).catch(e => { console.error(e); process.exit(1); });
