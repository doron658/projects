const C='pt-v2';
self.addEventListener('install',e=>{self.skipWaiting();e.waitUntil(caches.open(C).then(c=>c.addAll(['./','index.html'])).catch(()=>{}))});
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==C).map(x=>caches.delete(x)))).then(()=>clients.claim())));
self.addEventListener('fetch',e=>{
  const r=e.request;if(r.method!=='GET')return;
  const h=new URL(r.url).hostname;
  if(![self.location.hostname,'fonts.googleapis.com','fonts.gstatic.com','www.gstatic.com'].includes(h))return;
  e.respondWith(fetch(r).then(res=>{if(res.ok||res.type==='opaque'){const cp=res.clone();caches.open(C).then(c=>c.put(r,cp))}return res})
    .catch(()=>caches.match(r,{ignoreSearch:true}).then(m=>m||caches.match('index.html'))));
});
/* phone notifications */
self.addEventListener('push',e=>{
  let j={};try{j=e.data?e.data.json():{}}catch(_){}
  const d=j.data||j,n=j.notification||{};
  e.waitUntil(self.registration.showNotification(d.title||n.title||'מעקב פרויקטים',{body:d.body||n.body||'',tag:d.tag||'pt',lang:'he',dir:'rtl',data:{url:d.url||'./'}}));
});
self.addEventListener('notificationclick',e=>{
  e.notification.close();
  const u=(e.notification.data&&e.notification.data.url)||'./';
  e.waitUntil(clients.matchAll({type:'window',includeUncontrolled:true}).then(cs=>{for(const c of cs){if('focus' in c)return c.focus()}return clients.openWindow(u)}));
});
