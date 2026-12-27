/* Eco Air Portal v2 - driving log book, one per person.
 *
 * Every workday gets a page: home → the sites (and supply stops) of the day → home, with the
 * road kilometres for each leg. The app suggests the day's sites from what the person did that day
 * (work orders, tasks, flags, measurements) and, if they switch it on, from where their phone was
 * when they opened the app. They confirm it with one tap. At year end they download the whole
 * year as a PDF or spreadsheet for their accountant.
 *
 * Private to the person: their home address and their days are readable by them alone. Admins see
 * only how many days each person has logged (companies/{cid}/logbook/{uid}).
 *
 *   companies/{cid}/site_info/{siteKey}             site address + map point (admins set it)
 *   companies/{cid}/logbook/{uid}                    summary: daysLogged, lastDay, km per year
 *   companies/{cid}/logbook/{uid}/private/me         home address, auto-site setting, odometer
 *   companies/{cid}/logbook/{uid}/days/{YYYY-MM-DD}  the day's stops and kilometres
 */

D.siteInfo={};
var LB={me:null,days:{},loaded:false};

function lbToday(){return new Date().toLocaleDateString('en-CA');}
function lbDateLabel(d){try{return new Date(d+'T12:00:00').toLocaleDateString('en-CA',{weekday:'short',month:'short',day:'numeric'});}catch(e){return d;}}
function lbRoot(){return DB.collection('logbook').doc(CURRENT_USER.uid);}
async function loadSiteInfo(){var s=await getSafe(DB.collection('site_info').get(),'site addresses');var o={};if(s)s.docs.forEach(function(d){o[d.id]=d.data();});D.siteInfo=o;}
async function loadLogbook(){
  var r=await Promise.all([getSafe(lbRoot().collection('private').doc('me').get(),'log book'),
    getSafe(lbRoot().collection('days').where('date','>=',new Date(new Date().getFullYear()-1,0,1).toLocaleDateString('en-CA')).get(),'log book days'),loadSiteInfo()]);
  LB.me=r[0]&&r[0].exists?r[0].data():{};
  LB.days={};if(r[1])r[1].docs.forEach(function(d){LB.days[d.id]=d.data();});
  LB.loaded=true;
}
function siteAddress(key){var i=D.siteInfo[key];return i&&i.address?i.address:'';}
function allSiteChoices(){
  var idx=typeof buildSites==='function'?buildSites():{};
  return Object.values(idx).filter(function(s){return s.builder!=='Unknown'&&s.site!=='Unknown Site';})
    .map(function(s){return {key:s.key,label:s.site+' · '+s.builder,address:siteAddress(s.key)};})
    .sort(function(a,b){return (!!b.address-!!a.address)||a.label.localeCompare(b.label);});
}
function siteKeyFor(builder,site){return siteKey(String(builder||'').trim()||'No builder',String(site||'').trim()||'General');}
function mapById(id){return (D.maps||[]).find(function(m){return m._id===id;});}

/* What the person did on a day, grouped by site: the suggested stops. */
function lbActivity(day){
  var me=meUser(),myName=lc(meName()),by={};
  var add=function(builder,site,what){if(!builder&&!site)return;var k=siteKeyFor(builder,site);var e=by[k]=by[k]||{key:k,builder:builder,site:site,what:[]};if(what&&e.what.indexOf(what)<0)e.what.push(what);};
  var dayOf=function(t){return t?new Date(t).toLocaleDateString('en-CA'):'';};
  (D.wos||[]).forEach(function(w){if(w._deleted)return;
    var mine=w.installerUser===me||lc(woInstaller(w))===myName;if(!mine)return;
    if(woDate(w)!==day&&dayOf(w._savedAt)!==day)return;
    var tl=String(WO_TYPE_LABELS[w.type]||w.type||'Work order');add(getB(w),getS(w),tl.charAt(0).toUpperCase()+tl.slice(1)+(woLot(w)?', lot '+woLot(w):''));});
  (D.measures||[]).forEach(function(m){if(lc(m._savedBy)!==myName||dayOf(m._savedAt)!==day)return;add(getB(m),getS(m),'Measured'+(m.lot?' lot '+m.lot:''));});
  Object.keys(D.lotData||{}).forEach(function(k){var ld=D.lotData[k],map=mapById(ld._mapId||String(k).split('__')[0]);if(!map)return;
    var lot=(String(k).split('_L')[1]||'').split('_')[0];
    (ld.tasks||[]).forEach(function(t){if(t.status==='complete'&&t.completedBy===me&&dayOf(t.completedAt)===day)add(map.builder,map.site||map.name,t.label+(lot?', lot '+lot:''));});
    (ld.flags||[]).forEach(function(f){
      if(f.resolved&&lc(f.resolvedBy)===myName&&dayOf(f.resolvedAt)===day)add(map.builder,map.site||map.name,'Closed a flag'+(lot?', lot '+lot:''));
      if(lc(f.createdBy)===myName&&dayOf(f.createdAt)===day)add(map.builder,map.site||map.name,'Flagged'+(lot?' lot '+lot:''));});
  });
  var d=LB.days[day];
  ((d&&d.checkins)||[]).forEach(function(c){var i=D.siteInfo[c.siteKey];if(i)add(i.builder,i.site,'On site (phone location)');});
  return Object.values(by);
}
function lbSuggestedStops(day){
  return lbActivity(day).map(function(a){return {kind:'site',siteKey:a.key,label:a.site+' · '+a.builder,address:siteAddress(a.key),purpose:a.what.join('; ')};});
}
// Workdays in the last two weeks with activity but no confirmed log yet.
function lbToConfirm(){
  var out=[],t=new Date();
  for(var i=0;i<14;i++){var d=new Date(t);d.setDate(t.getDate()-i);var k=d.toLocaleDateString('en-CA');
    var day=LB.days[k];if(day&&(day.confirmed||day.noDrive))continue;
    if(i===0&&t.getHours()<14&&!lbActivity(k).length)continue;
    if(lbActivity(k).length)out.push(k);}
  return out;
}

// Home screen nudge: days waiting to be logged.
function lbHomeCard(){
  if(!LB.loaded)return '';
  if(!(LB.me&&LB.me.homeAddress))return '<div class="blk"><div class="card" style="padding:14px"><b>Keep your driving log</b><p class="s">Add your home address once and the app builds your CRA log from the sites you work at.</p><button class="btn ghost" onclick="App.logbook()">Set up my log</button></div></div>';
  var n=lbToConfirm();if(!n.length)return '';
  return '<div class="blk"><div class="card" style="padding:14px"><b>Log your driving</b><p class="s">'+pl(n.length,'day')+' to confirm: '+h(n.slice(0,3).map(lbDateLabel).join(', '))+(n.length>3?'…':'')+'</p><button class="btn" onclick="App.lbDay(\''+n[0]+'\')">Confirm '+h(lbDateLabel(n[0]))+'</button></div></div>';
}

/* ───────────────────────── phone location (optional) ───────────────────────── */
function lbDistM(a,b){var R=6371000,r=Math.PI/180,dl=(b.lat-a.lat)*r,dn=(b.lng-a.lng)*r;var x=Math.sin(dl/2)*Math.sin(dl/2)+Math.cos(a.lat*r)*Math.cos(b.lat*r)*Math.sin(dn/2)*Math.sin(dn/2);return 2*R*Math.asin(Math.sqrt(x));}
function lbNearestSite(pos){
  var best=null;Object.keys(D.siteInfo).forEach(function(k){var i=D.siteInfo[k];if(i.lat==null)return;var m=lbDistM(pos,{lat:i.lat,lng:i.lng});if(!best||m<best.m)best={key:k,m:m,info:i};});
  return best&&best.m<=500?best:null;
}
function lbWhereAmI(){
  return new Promise(function(res,rej){
    if(!navigator.geolocation)return rej(new Error('This device can\'t share its location.'));
    navigator.geolocation.getCurrentPosition(function(p){res({lat:p.coords.latitude,lng:p.coords.longitude});},function(e){rej(new Error(e.code===1?'Location is turned off for this app. Allow it in your phone\'s settings.':'Couldn\'t get your location.'));},{enableHighAccuracy:true,timeout:15000,maximumAge:300000});
  });
}
async function lbCheckIn(silent){
  try{
    var pos=await lbWhereAmI();if(!Object.keys(D.siteInfo).length)await loadSiteInfo();
    var s=lbNearestSite(pos);
    if(!s){if(!silent)showToast('You\'re not at a site with an address set. Add the stop by hand.');return null;}
    var day=lbToday(),d=LB.days[day]||{date:day};
    if(!(d.checkins||[]).some(function(c){return c.siteKey===s.key;})){
      d.checkins=(d.checkins||[]).concat([{siteKey:s.key,at:new Date().toISOString()}]);d.date=day;LB.days[day]=d;
      await lbRoot().collection('days').doc(day).set({date:day,checkins:d.checkins},{merge:true});
    }
    if(!silent)showToast('Noted: you\'re at '+s.info.site+'.');
    return s;
  }catch(e){if(!silent)showToast(e.message,true);return null;}
}
var _lbLastAuto=0;
function lbAutoCheckIn(){
  if(!CURRENT_USER||!LB.loaded||!(LB.me&&LB.me.autoSite))return;
  var n=new Date();if(n.getDay()===0||n.getHours()<5||n.getHours()>20)return;
  if(Date.now()-_lbLastAuto<20*60000)return;_lbLastAuto=Date.now();
  lbCheckIn(true);
}
document.addEventListener('visibilitychange',function(){if(document.visibilityState==='visible')lbAutoCheckIn();});

/* ───────────────────────── My log book ───────────────────────── */
App.logbook=async function(){push({type:'logbook',live:true});await loadLogbook();rerender();lbAutoCheckIn();};
SHEETS.logbook=function(e){
  if(!LB.loaded)return {title:'My driving log',body:'<div class="sec"><p class="s">Loading…</p></div>'};
  var me=LB.me||{},year=String(new Date().getFullYear());
  var conf=Object.values(LB.days).filter(function(d){return d.confirmed&&String(d.date).slice(0,4)===year;});
  var km=conf.reduce(function(s,d){return s+(d.km||0);},0);
  var todo=lbToConfirm(),od=(me.odometer||{})[year]||{};
  var setup=!me.homeAddress?'<div class="sec"><div class="card" style="padding:14px"><b>Start here: add your home address</b><p class="s">Your drives start and end at home. Only you can see this address.</p><button class="btn" onclick="App.lbSetup()">Add home address</button></div></div>':'';
  var dayRow=function(k){var d=LB.days[k]||{};var act=lbActivity(k);
    var status=d.noDrive?'<span class="pill">No work driving</span>':d.confirmed?'<b class="amt">'+(d.km||0).toFixed(1)+' km</b>':'<span class="pill warn">To confirm</span>';
    var sub=d.confirmed?(d.stops||[]).filter(function(s){return s.kind!=='home';}).map(function(s){return s.label;}).join(' → '):act.map(function(a){return a.site;}).join(', ');
    return '<div class="lrow"><button class="lmain" onclick="App.lbDay(\''+k+'\')"><span class="top"><b>'+h(lbDateLabel(k))+'</b>'+status+'</span><span class="s">'+h(sub||'')+'</span></button><span class="chev">›</span></div>';};
  var recent=Object.keys(LB.days).filter(function(k){var d=LB.days[k];return d.confirmed||d.noDrive;}).sort().reverse().slice(0,20);
  return {title:'My driving log',
    body:setup
      +'<div class="sec"><div class="stats"><div class="stat"><div>'+year+' so far<span>'+pl(conf.length,'day')+' logged</span></div><b>'+km.toFixed(0)+' km</b></div></div></div>'
      +(todo.length?'<div class="sec"><h3>To confirm</h3><p class="s">Days you worked but haven\'t logged yet. Check the stops, then save.</p><div class="card">'+todo.map(dayRow).join('')+'</div></div>':'')
      +'<div class="sec"><div class="strip"><button class="btn" onclick="App.lbDay(\''+lbToday()+'\')">Log today</button><button class="btn ghost" onclick="App.lbPickDay()">Log another day</button>'
        +'<button class="btn ghost" onclick="lbCheckIn(false)">I\'m at a site now</button></div></div>'
      +(recent.length?'<div class="sec"><h3>Logged</h3><div class="card">'+recent.map(dayRow).join('')+'</div></div>':'')
      +'<div class="sec"><h3>Odometer '+year+'</h3><p class="s">CRA asks for the reading at the start and end of the year. Take a photo of the dash too and keep it.</p>'
        +'<div style="display:flex;gap:12px;flex-wrap:wrap"><label class="field">Jan 1 reading<input type="number" inputmode="numeric" value="'+h(od.start||'')+'" style="width:150px" onchange="App.lbOdo(\'start\',this.value)"></label>'
        +'<label class="field">Dec 31 reading<input type="number" inputmode="numeric" value="'+h(od.end||'')+'" style="width:150px" onchange="App.lbOdo(\'end\',this.value)"></label></div></div>'
      +'<div class="sec"><h3>Settings</h3><div class="card">'
        +'<div class="lrow"><button class="lmain" onclick="App.lbSetup()"><span class="top"><b>Home address</b></span><span class="s">'+h(me.homeAddress||'Not set')+'</span></button><span class="chev">›</span></div>'
        +'<div class="lrow"><label class="lmain" style="display:flex;gap:12px;align-items:center;cursor:pointer"><input type="checkbox" '+(me.autoSite?'checked':'')+' onchange="App.lbAuto(this.checked)"><span><b>Note the site I\'m at when I open the app</b><span class="s" style="display:block">Uses your phone\'s location only at that moment, only on workdays, and only to match a site. It never tracks you in the background or stores where you were otherwise.</span></span></label></div>'
      +'</div></div>',
    foot:'<button class="btn ghost" onclick="App.pop()">Close</button><button class="btn" onclick="App.lbReport()">Year-end log</button>'};
};
App.lbSetup=function(){push({type:'lbSetup',d:{homeAddress:(LB.me&&LB.me.homeAddress)||'',vehicle:(LB.me&&LB.me.vehicle)||''}});};
SHEETS.lbSetup=function(e){
  return {title:'Home address',body:'<div class="sec">'+fld('Home address','homeAddress','text','Street, city, postal code. Only you can see this.')+fld('Vehicle (optional)','vehicle','text','e.g. 2022 Ford F-150')+'</div>',
    foot:'<button class="btn ghost" onclick="App.pop()">Cancel</button><button class="btn" id="lbSetBtn" onclick="App.lbSaveSetup()">Save</button>'};
};
App.lbSaveSetup=async function(){
  var d=curSheet().d,a=String(d.homeAddress||'').trim();if(a.length<8)return rerender('Enter your full street address.');
  var b=document.getElementById('lbSetBtn');if(b){b.disabled=true;b.textContent='Checking the address…';}
  try{await lbApi('geocode',{address:a});}catch(x){if(b){b.disabled=false;b.textContent='Save';}return rerender(x.message);}
  LB.me=Object.assign({},LB.me,{homeAddress:a,vehicle:String(d.vehicle||'').trim()});
  if(await save(function(){return lbRoot().collection('private').doc('me').set(LB.me,{merge:true});},'Saved'))popSheet();
};
App.lbAuto=async function(on){
  if(on){try{await lbWhereAmI();}catch(x){showToast(x.message,true);rerender();return;}}
  LB.me=Object.assign({},LB.me,{autoSite:!!on});
  await save(function(){return lbRoot().collection('private').doc('me').set({autoSite:!!on},{merge:true});},on?'Your site is noted when you open the app':'Turned off');
  if(on)lbCheckIn(true);
};
App.lbOdo=async function(which,v){
  var y=String(new Date().getFullYear()),n=parseInt(v,10);if(v!==''&&!(n>=0))return showToast('Enter the number on the odometer.',true);
  var o=Object.assign({},LB.me.odometer||{});o[y]=Object.assign({},o[y]||{});o[y][which]=v===''?null:n;LB.me.odometer=o;
  await save(function(){return lbRoot().collection('private').doc('me').set({odometer:o},{merge:true});},'Saved');
};
App.lbPickDay=function(){push({type:'lbPick',d:{date:lbToday()}});};
SHEETS.lbPick=function(){return {title:'Log a day',body:'<div class="sec">'+fld('Date','date','date')+'</div>',foot:'<button class="btn ghost" onclick="App.pop()">Cancel</button><button class="btn" onclick="var d=curSheet().d.date;App.pop();App.lbDay(d)">Open</button>'};};

/* ───────────────────────── one day ───────────────────────── */
App.lbDay=function(day){
  if(!(LB.me&&LB.me.homeAddress))return App.lbSetup();
  var d=LB.days[day];
  var stops=d&&d.stops&&d.stops.length?JSON.parse(JSON.stringify(d.stops)):[{kind:'home',label:'Home'}].concat(lbSuggestedStops(day)).concat([{kind:'home',label:'Home'}]);
  push({type:'lbDay',day:day,stops:stops,legs:d&&d.legs||null,km:d&&d.km||null,busy:false,dirty:!(d&&d.confirmed),d:{}});
};
SHEETS.lbDay=function(e){
  var sites=allSiteChoices();
  var rows=e.stops.map(function(s,i){
    var leg=e.legs&&i>0&&e.legs[i-1]?'<div class="s" style="padding:2px 0 2px 28px;color:var(--muted)">↓ '+e.legs[i-1].km.toFixed(1)+' km</div>':(i>0?'<div class="s" style="padding:2px 0 2px 28px">↓</div>':'');
    var first=i===0,last=i===e.stops.length-1;
    var body=s.kind==='home'?'<b>Home</b>'
      :'<div style="flex:1;min-width:0"><b>'+h(s.label||'Stop')+'</b>'+(s.address?'':'<span class="pill warn" style="margin-left:6px">No address</span>')
        +'<input value="'+h(s.purpose||'')+'" placeholder="What you did there" aria-label="Purpose" style="width:100%;margin-top:6px" onchange="App.lbStop('+i+',\'purpose\',this.value)">'
        +(s.kind==='other'?'<input value="'+h(s.address||'')+'" placeholder="Address" aria-label="Address" style="width:100%;margin-top:6px" onchange="App.lbStop('+i+',\'address\',this.value)">':'')+'</div>';
    var tools=s.kind==='home'?'':'<div style="display:flex;flex-direction:column;gap:4px">'+(i>1?'<button class="btn ghost mini" aria-label="Move up" onclick="App.lbMove('+i+',-1)">↑</button>':'')+(i<e.stops.length-2?'<button class="btn ghost mini" aria-label="Move down" onclick="App.lbMove('+i+',1)">↓</button>':'')+'<button class="btn ghost mini" aria-label="Remove stop" onclick="App.lbDel('+i+')">✕</button></div>';
    return leg+'<div class="stat" style="gap:10px;align-items:flex-start">'+body+tools+'</div>';
  }).join('');
  var opts='<option value="">Add a stop…</option>'+sites.map(function(s){return '<option value="'+h(s.key)+'">'+h(s.label)+(s.address?'':' (no address yet)')+'</option>';}).join('')+'<option value="__other">Supply house or other place…</option>';
  var noAddr=e.stops.some(function(s){return s.kind!=='home'&&!s.address;});
  return {title:lbDateLabel(e.day),sub:e.km!=null&&!e.dirty?e.km.toFixed(1)+' km for work':'',
    body:'<div class="sec"><p class="s">Your drive for the day, in order. Suggested from what you did that day; fix anything that\'s off.</p><div class="card">'+rows+'</div>'
      +'<select style="margin-top:10px;width:100%" aria-label="Add a stop" onchange="App.lbAdd(this.value)">'+opts+'</select>'
      +(noAddr?'<p class="s">A site with no address can\'t be measured yet. Ask an admin to add it on the site page, or remove the stop.</p>':'')+'</div>',
    foot:'<button class="btn ghost" onclick="App.lbNoDrive()">No work driving</button><button class="btn" '+(e.busy?'disabled':'')+' onclick="App.lbSaveDay()">'+(e.busy?'Working out km…':'Save day')+'</button>'};
};
App.lbStop=function(i,f,v){var e=curSheet();e.stops[i][f]=String(v).trim();e.dirty=true;e.legs=null;};
App.lbMove=function(i,dir){var e=curSheet(),j=i+dir;if(j<1||j>e.stops.length-2)return;var t=e.stops[i];e.stops[i]=e.stops[j];e.stops[j]=t;e.legs=null;e.dirty=true;rerender();};
App.lbDel=function(i){var e=curSheet();e.stops.splice(i,1);e.legs=null;e.dirty=true;rerender();};
App.lbAdd=function(v){
  if(!v)return;var e=curSheet(),at=e.stops.length-1;
  if(v==='__other')e.stops.splice(at,0,{kind:'other',label:'Other stop',address:'',purpose:'Pick up material'});
  else{var s=allSiteChoices().find(function(x){return x.key===v;});if(s)e.stops.splice(at,0,{kind:'site',siteKey:s.key,label:s.label,address:s.address,purpose:''});}
  e.legs=null;e.dirty=true;rerender();
};
async function lbApi(action,data){
  var t=await eaIdToken();
  var r=await fetch('/api/distance',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+t},body:JSON.stringify(Object.assign({action:action,cid:COMPANY.id},data||{}))});
  var j={};try{j=await r.json();}catch(x){}
  if(!r.ok||j.ok===false)throw new Error(j.error||('The map service answered '+r.status+'.'));
  return j;
}
App.lbSaveDay=async function(){
  var e=curSheet();if(e.busy)return;
  var stops=e.stops.filter(function(s){return s.kind==='home'||s.address||s.kind==='other';});
  stops.forEach(function(s){if(s.kind==='other'&&s.address)s.label=s.label==='Other stop'?(s.purpose||'Other stop'):s.label;});
  var work=stops.filter(function(s){return s.kind!=='home';});
  if(!work.length)return rerender('Add at least one site or stop, or use "No work driving".');
  if(work.some(function(s){return !s.address;}))return rerender('Every stop needs an address.');
  var pts=stops.map(function(s){return s.kind==='home'?LB.me.homeAddress:s.address;});
  e.busy=true;rerender();
  try{
    var r=await lbApi('legs',{points:pts});
    var legs=r.legs.map(function(l,i){var a=stops[i],b=stops[i+1];return {km:l.km,from:a.kind==='home'?'Home':a.label,to:b.kind==='home'?'Home':b.label,
      kind:a.kind==='home'||b.kind==='home'?'home-site':'site-site'};});
    var rec={date:e.day,stops:stops,legs:legs,km:r.km,confirmed:true,noDrive:false,updatedAt:new Date().toISOString(),checkins:(LB.days[e.day]&&LB.days[e.day].checkins)||[]};
    await lbRoot().collection('days').doc(e.day).set(rec);
    LB.days[e.day]=rec;await lbSummary();
    e.busy=false;e.stops=stops;e.legs=legs;e.km=r.km;e.dirty=false;showToast('Saved: '+r.km.toFixed(1)+' km');rerender();
  }catch(x){e.busy=false;rerender(x.message);}
};
App.lbNoDrive=async function(){
  var e=curSheet();var rec={date:e.day,stops:[],legs:[],km:0,confirmed:false,noDrive:true,updatedAt:new Date().toISOString()};
  if(await save(function(){return lbRoot().collection('days').doc(e.day).set(rec);},'Marked: no work driving')){LB.days[e.day]=rec;await lbSummary();popSheet();}
};
async function lbSummary(){
  var y=String(new Date().getFullYear());
  var days=Object.values(LB.days).filter(function(d){return d.confirmed&&String(d.date).slice(0,4)===y;});
  var last=Object.keys(LB.days).filter(function(k){return LB.days[k].confirmed||LB.days[k].noDrive;}).sort().pop()||'';
  try{await lbRoot().set({uid:CURRENT_USER.uid,name:meName(),username:meUser(),year:y,daysLogged:days.length,lastDay:last,updatedAt:new Date().toISOString()},{merge:true});}catch(x){}
}

/* ───────────────────────── year-end log ───────────────────────── */
App.lbReport=function(){push({type:'lbReport',d:{year:String(new Date().getFullYear()),homeTrips:'yes'}});};
function lbYearRows(year){
  return Object.values(LB.days).filter(function(d){return d.confirmed&&String(d.date).slice(0,4)===year;}).sort(function(a,b){return a.date.localeCompare(b.date);})
    .reduce(function(out,d){(d.legs||[]).forEach(function(l,i){var to=d.stops[i+1]||{},from=d.stops[i]||{};var p=(to.kind!=='home'?to.purpose:from.purpose)||'';
      out.push({date:d.date,from:l.from,to:l.to,purpose:p,km:l.km,kind:l.kind});});return out;},[]);
}
SHEETS.lbReport=function(e){
  var rows=lbYearRows(e.d.year),tot=rows.reduce(function(s,r){return s+r.km;},0),ss=rows.filter(function(r){return r.kind==='site-site';}).reduce(function(s,r){return s+r.km;},0);
  var od=((LB.me||{}).odometer||{})[e.d.year]||{},total=od.start!=null&&od.end!=null?od.end-od.start:null;
  return {title:'Year-end log',
    body:'<div class="sec">'+fld('Year','year','number')
      +'<div class="stats"><div class="stat"><div>Work trips<span>'+pl(rows.length,'trip')+'</span></div><b>'+tot.toFixed(0)+' km</b></div>'
      +'<div class="stat"><div>Between sites only<span>No home legs</span></div><b>'+ss.toFixed(0)+' km</b></div>'
      +(total!=null?'<div class="stat"><div>Odometer for the year<span>'+od.start+' → '+od.end+'</span></div><b>'+total+' km</b></div>':'')+'</div>'
      +'<p class="s">Every trip is listed with its date, from, to, what you did and the km, plus totals by month and by site. Home-to-site and site-to-site trips are marked separately: whether driving between home and a site counts depends on your situation, so ask your accountant which ones to claim.</p></div>',
    foot:'<button class="btn ghost" onclick="App.lbCsv()">Spreadsheet (CSV)</button><button class="btn" onclick="App.lbPdf()">PDF</button>'};
};
App.lbCsv=function(){
  var y=curSheet().d.year,rows=lbYearRows(y);
  var q=function(v){v=String(v==null?'':v);return /[",\n]/.test(v)?'"'+v.replace(/"/g,'""')+'"':v;};
  var csv=['Date,From,To,Purpose,Km,Trip type'].concat(rows.map(function(r){return [r.date,r.from,r.to,r.purpose,r.km.toFixed(1),r.kind==='home-site'?'Home to/from site':'Between sites'].map(q).join(',');})).join('\n');
  var a=document.createElement('a');a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv'}));a.download='Driving log '+y+' - '+meName()+'.csv';document.body.appendChild(a);a.click();setTimeout(function(){a.remove();},500);
};
App.lbPdf=function(){
  if(!window.jspdf||!window.jspdf.jsPDF)return showToast('The PDF maker didn\'t load. Check your connection and try again.',true);
  var y=curSheet().d.year,rows=lbYearRows(y),me=LB.me||{},od=(me.odometer||{})[y]||{};
  var pdf=new window.jspdf.jsPDF({unit:'pt',format:'letter'}),W=612,M=40,Y=M;
  var t=function(s,x,yy,sz,b,al){pdf.setFont('helvetica',b?'bold':'normal');pdf.setFontSize(sz||9);pdf.text(String(s==null?'':s),x,yy,al?{align:al}:{});};
  var page=function(){pdf.addPage();Y=M;};
  t('Vehicle log '+y,M,Y+8,16,true);t(coTitle(),W-M,Y+8,10,true,'right');Y+=26;
  t('Driver: '+meName()+(me.vehicle?'   ·   Vehicle: '+me.vehicle:''),M,Y,10);Y+=14;
  t('Odometer: Jan 1 '+(od.start!=null?od.start:'—')+'   ·   Dec 31 '+(od.end!=null?od.end:'—')+(od.start!=null&&od.end!=null?'   ·   Total driven '+(od.end-od.start)+' km':''),M,Y,10);Y+=22;
  var tot=rows.reduce(function(s,r){return s+r.km;},0);
  t('Work trips: '+rows.length+'   ·   '+tot.toFixed(1)+' km',M,Y,10,true);Y+=18;
  var cols=[[M,'Date'],[M+62,'From'],[M+180,'To'],[M+298,'Purpose'],[W-M-46,'Km'],[W-M,'Type']];
  var head=function(){pdf.setFillColor(235,235,235);pdf.rect(M-4,Y-10,W-2*M+8,14,'F');cols.forEach(function(c,i){t(c[1],c[0],Y,8,true,i>=4?'right':null);});Y+=14;};
  head();
  var clip=function(s,w){s=String(s||'');while(s.length>3&&pdf.getTextWidth(s)>w)s=s.slice(0,-2);return s;};
  rows.forEach(function(r){if(Y>760){page();head();}pdf.setFontSize(8);pdf.setFont('helvetica','normal');
    t(r.date,cols[0][0],Y,8);t(clip(r.from,112),cols[1][0],Y,8);t(clip(r.to,112),cols[2][0],Y,8);t(clip(r.purpose,150),cols[3][0],Y,8);
    t(r.km.toFixed(1),cols[4][0],Y,8,false,'right');t(r.kind==='home-site'?'Home':'Sites',cols[5][0],Y,8,false,'right');Y+=12;});
  if(Y>640)page();else Y+=14;
  var byMonth={},bySite={};rows.forEach(function(r){var m=r.date.slice(0,7);byMonth[m]=(byMonth[m]||0)+r.km;var s=r.to==='Home'?r.from:r.to;bySite[s]=(bySite[s]||0)+r.km;});
  t('By month',M,Y,10,true);t('By site',W/2,Y,10,true);Y+=14;var y0=Y;
  Object.keys(byMonth).sort().forEach(function(m){t(new Date(m+'-15').toLocaleDateString('en-CA',{month:'long'}),M,Y,9);t(byMonth[m].toFixed(1)+' km',M+180,Y,9,false,'right');Y+=12;});
  var y1=Y;Y=y0;Object.keys(bySite).sort(function(a,b){return bySite[b]-bySite[a];}).slice(0,40).forEach(function(s){if(Y>770)return;t(clip(s,190),W/2,Y,9);t(bySite[s].toFixed(1)+' km',W-M,Y,9,false,'right');Y+=12;});
  Y=Math.max(Y,y1)+16;if(Y>740)page();
  pdf.setFontSize(7.5);pdf.setFont('helvetica','normal');
  pdf.text(pdf.splitTextToSize('Kilometres are road distances between the addresses for each stop. "Home" trips are drives between the driver\'s home and a site; "Sites" trips are drives between sites or supply stops. Whether home trips are deductible depends on the driver\'s situation; confirm with a tax professional.',W-2*M),M,Y);
  pdf.save('Driving log '+y+' - '+meName()+'.pdf');
};

/* ───────────────────────── admins: site addresses and who's keeping up ───────────────────────── */
App.siteAddress=function(builder,site){
  var k=siteKeyFor(builder,site),i=D.siteInfo[k]||{};
  push({type:'siteAddr',key:k,builder:builder,site:site,d:{address:i.address||''}});
};
SHEETS.siteAddr=function(e){
  return {title:'Site address',sub:e.site+' · '+e.builder,body:'<div class="sec">'+fld('Address','address','text','The site entrance or sales office: street, city, postal code')+'<p class="s">Used for everyone\'s driving log, and to recognise the site from a phone\'s location.</p></div>',
    foot:'<button class="btn ghost" onclick="App.pop()">Cancel</button><button class="btn" id="saBtn" onclick="App.saveSiteAddress()">Save</button>'};
};
App.saveSiteAddress=async function(){
  var e=curSheet(),a=String(e.d.address||'').trim();if(a.length<6)return rerender('Enter the full address.');
  var b=document.getElementById('saBtn');if(b){b.disabled=true;b.textContent='Finding it on the map…';}
  var p;try{p=await lbApi('geocode',{address:a});}catch(x){if(b){b.disabled=false;b.textContent='Save';}return rerender(x.message);}
  var rec={builder:e.builder,site:e.site,address:a,lat:p.lat,lng:p.lng,updatedAt:new Date().toISOString(),updatedBy:meName()};
  if(await save(function(){return DB.collection('site_info').doc(e.key).set(rec);},'Site address saved')){D.siteInfo[e.key]=rec;popSheet();renderScreen();}
};
App.logbooks=async function(){
  push({type:'logbooks',live:true,rows:null});
  var s=await getSafe(DB.collection('logbook').get(),'log books');
  var e=STACK.find(function(x){return x.type==='logbooks';});if(e){e.rows=s?s.docs.map(function(d){return d.data();}):[];}
  await loadSiteInfo();rerender();
};
SHEETS.logbooks=function(e){
  var y=String(new Date().getFullYear()),by={};(e.rows||[]).forEach(function(r){by[r.uid]=r;});
  var ms=activeMembers().slice().sort(function(a,b){return String(a.name).localeCompare(String(b.name));});
  var sites=allSiteChoices(),missing=sites.filter(function(s){return !s.address;});
  return {title:'Driving logs',
    body:'<div class="sec"><p class="s">Each person\'s log is private: you see how many days they\'ve logged, not where they went.</p><div class="card">'
      +ms.map(function(m){var r=by[m.uid];var n=r&&r.year===y?r.daysLogged:0;return '<div class="stat"><div>'+h(m.name)+'<span>'+(r&&r.lastDay?'Last logged '+h(lbDateLabel(r.lastDay)):'Not started')+'</span></div><b>'+pl(n,'day')+'</b></div>';}).join('')+'</div></div>'
      +'<div class="sec"><h3>Sites without an address</h3>'+(missing.length?'<p class="s">Logs can\'t measure drives to these yet.</p><div class="card">'+missing.slice(0,40).map(function(s){var p=s.key.split('|');var site=allSiteChoices().find(function(x){return x.key===s.key;});
        return '<div class="lrow"><div class="lmain"><b>'+h(s.label)+'</b></div><button class="btn ghost mini" onclick="App.siteAddressByKey(R('+reg(s.key)+'))">Add address</button></div>';}).join('')+'</div>':'<p class="s">Every site has an address.</p>')+'</div>'};
};
App.siteAddressByKey=function(k){var idx=buildSites(),s=idx[k];if(s)App.siteAddress(s.builder,s.site);};
