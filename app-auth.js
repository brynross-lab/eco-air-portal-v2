/* Eco Air Portal v2 - sign-in with email, company accounts and the wall between companies.
 *
 * Every company's records live under companies/{cid}/... in Firestore and Storage.
 * After sign-in, DB and STORAGE point inside the signed-in company, so the rest of the app
 * (and the builders, which borrow DB) keep calling DB.collection('jobs') exactly as before.
 * The database rules (firestore.rules) make sure nobody can read or write outside their company.
 *
 * Member records (who is in a company, their roles) are only written by the server
 * (api/admin.js), never by the app. */

var FS = null, AUTH = null, RAW_STORAGE = null, COMPANY = null, MEMBER = null, MY_COMPANIES = [];
var CO_KEY = 'ea2_company';
var ROLE_LABELS = {installer:'Installer', foreman:'Foreman', ap:'Accounts payable', admin:'Admin'};
var TYPE_LABELS = {employee:'Employee', sub:'Sub'};

/* ───────────────────────── company-scoped database and files ───────────────────────── */
function companyDB(cid){
  var base='companies/'+cid, root=FS.doc(base);
  return {
    cid:cid,
    collection:function(n){return root.collection(n);},
    doc:function(p){return FS.doc(base+'/'+String(p).replace(/^\/+/,''));},
    batch:function(){return FS.batch();},
    runTransaction:function(fn){return FS.runTransaction(fn);}
  };
}
function companyStorage(cid){
  if(!RAW_STORAGE)return null;
  return {
    ref:function(p){return RAW_STORAGE.ref('companies/'+cid+'/'+String(p||'').replace(/^\/+/,''));},
    refFromURL:function(u){return RAW_STORAGE.refFromURL(u);}
  };
}
async function eaIdToken(force){var u=AUTH&&AUTH.currentUser;return u?u.getIdToken(!!force):'';}
window.eaIdToken=eaIdToken;
window.eaCompanyId=function(){return COMPANY?COMPANY.id:'';};
function aiHeaders(){return eaIdToken().then(function(t){return {authorization:'Bearer '+t,'x-ea-company':COMPANY?COMPANY.id:''};});}

async function api(action,data){
  var t=await eaIdToken();
  var r=await fetch('/api/admin',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+t},body:JSON.stringify(Object.assign({action:action},data||{}))});
  var j={};try{j=await r.json();}catch(e){}
  if(!r.ok||j.ok===false)throw new Error(j.error||('The server answered '+r.status+'.'));
  return j;
}

/* ───────────────────────── start ───────────────────────── */
App.start = async function(){
  document.body.classList.toggle('ro',READ_ONLY);
  document.getElementById('roBanner').hidden=!READ_ONLY;
  var setRoH=function(){var bn=document.getElementById('roBanner');document.documentElement.style.setProperty('--ro-h',(READ_ONLY&&bn?bn.offsetHeight:0)+'px');};
  setRoH();window.addEventListener('resize',setRoH);
  if(typeof firebase==='undefined'||!firebase.auth){bootMsg('Could not load Firebase. Check the internet connection and reload.');return;}
  try{
    if(!firebase.apps.length)firebase.initializeApp(EA.FIREBASE);
    // Bot protection (App Check): switched on once a reCAPTCHA site key is set in config.js.
    if(EA.APP_CHECK_SITE_KEY&&firebase.appCheck){try{firebase.appCheck().activate(new firebase.appCheck.ReCaptchaEnterpriseProvider(EA.APP_CHECK_SITE_KEY),true);}catch(e){console.warn('App Check',e&&e.message);}}
    FS=firebase.firestore();DB=FS;AUTH=firebase.auth();
    try{RAW_STORAGE=firebase.storage();STORAGE=RAW_STORAGE;}catch(e){RAW_STORAGE=null;STORAGE=null;}
    installWriteGuard();
  }catch(e){bootMsg('Could not connect: '+e.message);return;}
  window.addEventListener('message',portalMessage);
  clearSession();   // the old username session is no longer used
  AUTH.onAuthStateChanged(function(u){
    if(u&&idleTooLong()){AUTH.signOut();return;}
    if(typeof joinCode==='function'&&joinCode())return showJoin(u||null);   // opened from a free-member invite link
    if(u)enterAs(u);else showLogin();
  });
  ['click','keydown','touchstart'].forEach(function(ev){document.addEventListener(ev,markActive,{passive:true});});
};

// A device left signed in and unused for two weeks signs itself out.
var IDLE_KEY='ea2_last_active',IDLE_MS=14*24*3600*1000,_lastMark=0;
function markActive(){var n=Date.now();if(n-_lastMark<60000)return;_lastMark=n;try{localStorage.setItem(IDLE_KEY,String(n));}catch(e){}}
function idleTooLong(){try{var t=parseInt(localStorage.getItem(IDLE_KEY)||'0',10);return t>0&&Date.now()-t>IDLE_MS;}catch(e){return false;}}

function bootMsg(text,extra){
  showOnly('boot');
  var m=document.getElementById('bootMsg');
  m.innerHTML=h(text)+(extra||'');
}
function showLogin(mode){
  CURRENT_USER=null;COMPANY=null;MEMBER=null;
  showOnly('login');
  var reset=mode==='reset';
  document.getElementById('lgTitle').textContent=reset?'Set or reset your password':'Sign in';
  var sub=document.getElementById('lgSub');if(sub)sub.textContent=reset?'We\'ll email you a link to set a new password.':'Welcome back. Sign in with your work email.';
  document.getElementById('lgPassWrap').hidden=reset;
  document.getElementById('lgPass').required=!reset;
  document.getElementById('lgBtn').textContent=reset?'Email me a link':'Sign in';
  document.getElementById('lgSwitch').textContent=reset?'Back to sign in':'First time here, or forgot your password?';
  document.getElementById('lgSwitch').dataset.mode=reset?'login':'reset';
  document.getElementById('lgErr').hidden=true;
  document.getElementById('lgOk').hidden=true;
  setTimeout(function(){var u=document.getElementById('lgEmail');if(u)u.focus();},50);
}
App.loginSwitch=function(){showLogin(document.getElementById('lgSwitch').dataset.mode);};

App.login = async function(){
  if(document.getElementById('lgPassWrap').hidden)return App.sendReset();
  var email=String(document.getElementById('lgEmail').value||'').trim(),p=document.getElementById('lgPass').value;
  var err=document.getElementById('lgErr'),btn=document.getElementById('lgBtn');
  err.hidden=true;
  if(!email||!p){err.textContent='Enter your email and password.';err.hidden=false;return;}
  btn.disabled=true;btn.textContent='Signing in…';
  try{await AUTH.signInWithEmailAndPassword(email,p);}
  catch(e){
    var c=e&&e.code||'';
    err.textContent=/too-many-requests/.test(c)?'Too many tries. Wait a few minutes, or use "First time here, or forgot your password?" below.'
      :/network/.test(c)?'No connection. Check your internet and try again.'
      :/invalid-email/.test(c)?'That email address doesn\'t look right.'
      :'That email and password don\'t match. If you haven\'t set a password yet, use "First time here, or forgot your password?" below.';
    err.hidden=false;document.getElementById('lgPass').value='';
  }
  btn.disabled=false;btn.textContent='Sign in';
};
App.sendReset = async function(){
  var email=String(document.getElementById('lgEmail').value||'').trim().toLowerCase();
  var err=document.getElementById('lgErr'),ok=document.getElementById('lgOk'),btn=document.getElementById('lgBtn');
  err.hidden=true;ok.hidden=true;
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)){err.textContent='Enter the email address your company has for you.';err.hidden=false;return;}
  btn.disabled=true;btn.textContent='Sending…';
  try{await fetch('/api/admin',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'ensure',email:email})});}catch(e){}
  try{await AUTH.sendPasswordResetEmail(email);}catch(e){if(e&&/invalid-email/.test(e.code||'')){err.textContent='That email address doesn\'t look right.';err.hidden=false;btn.disabled=false;btn.textContent='Email me a link';return;}}
  ok.textContent='If '+email+' has an account, an email with a link to set your password is on its way. It can take a minute, and check your spam folder too.';
  ok.hidden=false;btn.disabled=false;btn.textContent='Email me a link';
};
App.logout = function(){
  _subs.forEach(function(u){try{u();}catch(e){}});_subs=[];
  while(STACK.length)popSheet();
  CURRENT_USER=null;D.loaded=false;DB=FS;STORAGE=RAW_STORAGE;
  document.getElementById('lgPass').value='';
  AUTH.signOut();
};
var _signOutBtn='<p style="margin-top:14px"><button class="btn ghost" style="background:#fff" onclick="App.logout()">Sign out</button></p>';

/* ───────────────────────── after sign-in: which company ───────────────────────── */
async function enterAs(u){
  markActive();
  bootMsg('Signing in…');
  try{
    var tok=await u.getIdTokenResult(true);
    var platform=tok.claims.platform===true;
    var prof=await FS.doc('users/'+u.uid).get();
    var cids=(prof.exists&&prof.data().companies)||[];
    var list=[];
    for(var i=0;i<cids.length;i++){
      try{
        var m=await FS.doc('companies/'+cids[i]+'/members/'+u.uid).get();
        if(!m.exists||m.data().active!==true)continue;
        var c=await FS.doc('companies/'+cids[i]).get();
        list.push({id:cids[i],company:c.exists?c.data():{name:cids[i]},member:m.data()});
      }catch(e){console.warn('company',cids[i],e&&e.message);}
    }
    MY_COMPANIES=list;
    if(!list.length){
      if(platform)return showSetup(u);
      return bootMsg('You\'re signed in as '+u.email+', but you aren\'t part of a company yet. Ask your company\'s admin to invite this email address.',_signOutBtn);
    }
    var want=null;try{want=localStorage.getItem(CO_KEY);}catch(e){}
    var pick=list.find(function(x){return x.id===want;})||(list.length===1?list[0]:null);
    if(!pick)return showCompanyPicker(u,platform);
    openCompany(pick,u,platform);
  }catch(e){
    console.error(e);
    bootMsg('Could not sign in: '+(e&&e.message||e),_signOutBtn);
  }
}
function showCompanyPicker(u,platform){
  window._pickU=u;window._pickP=platform;
  bootMsg('Which company are you working in?','<div style="display:flex;flex-direction:column;gap:10px;margin-top:14px">'+MY_COMPANIES.map(function(c,i){
    return '<button class="btn" style="background:#fff;color:var(--ink)" onclick="App.pickCompany('+i+')">'+h(c.company.name||c.id)+'</button>';
  }).join('')+'</div>'+_signOutBtn);
}
App.pickCompany=function(i){openCompany(MY_COMPANIES[i],window._pickU||AUTH.currentUser,window._pickP!=null?window._pickP:!!(CURRENT_USER&&CURRENT_USER.platform));};
App.switchCompany=function(cid){try{localStorage.setItem(CO_KEY,cid);}catch(e){}location.reload();};

function openCompany(c,u,platform){
  window._pickU=u;window._pickP=platform;
  _subs.forEach(function(x){try{x();}catch(e){}});_subs=[];
  COMPANY=Object.assign({id:c.id},c.company);MEMBER=c.member;
  try{localStorage.setItem(CO_KEY,c.id);}catch(e){}
  DB=companyDB(c.id);STORAGE=companyStorage(c.id);
  var roles=MEMBER.roles||[];
  CURRENT_USER={uid:u.uid,email:u.email,username:MEMBER.username,name:MEMBER.name,roles:roles,type:MEMBER.type,
    role:roles.indexOf('admin')>=0?'admin':'staff',platform:platform};
  loadBranding();
  boot();
  var b=brandOf(COMPANY);applyBrand(b);rememberBrand(b);
}
function boot(){
  showOnly('app');
  TAB='home';renderScreen();
  loadAll().then(function(){if(typeof loadLogbook==='function')return loadLogbook().then(function(){changed();lbAutoCheckIn();});}).catch(function(e){console.warn('log book',e&&e.message);});
  if(typeof preloadTools==='function')preloadTools();
  if(typeof checkEstimatorHash==='function')setTimeout(checkEstimatorHash,300);
}
function hasRole(r){return !!(CURRENT_USER&&(CURRENT_USER.roles||[]).indexOf(r)>=0);}


/* ───────────────────────── company branding ─────────────────────────
 * Inside the app every company sees its own name, logo and colour. Before sign-in the device
 * shows the last company that signed in on it, or Bield's own look on a device that's new. */
var BRAND_KEY='ea2_brand';
var BIELD_MARK='<svg width="46" height="42" viewBox="0 0 84 76" aria-hidden="true"><g class="cap"><rect x="4" y="6" width="76" height="20" rx="9" fill="#C9A227" transform="rotate(-6 42 16)"/></g><rect x="8" y="30" width="26" height="44" rx="11" fill="#FFFFFF"/><rect x="51" y="25" width="25" height="49" rx="11" fill="#FFFFFF"/></svg>';
// Bield keeps the v2 portal's own greens; the stone mark is what sets it apart from a company logo.
var BIELD_BRAND={id:'',name:'Bield',logoUrl:'',color:'#1b5e38',dark:'#033824',platform:true};
function shade(hex,f){var n=parseInt(hex.slice(1),16),r=n>>16,g=n>>8&255,b=n&255;var m=function(c){return Math.max(0,Math.min(255,Math.round(c*f)));};return '#'+[m(r),m(g),m(b)].map(function(c){return c.toString(16).padStart(2,'0');}).join('');}
function brandOf(co){
  if(!co)return BIELD_BRAND;
  if(co.kind==='solo')return Object.assign({},BIELD_BRAND,{id:co.id});   // free member workspaces look like Bield
  var eco=co.id==='ecoair',ok=/^#[0-9a-f]{6}$/i.test(co.color||'');
  var color=ok?co.color:(eco?'#1b5e38':BIELD_BRAND.color);
  return {id:co.id,name:co.name||co.id,logoUrl:co.logoUrl||(eco?'eco-air-logo.png':''),color:color,
    dark:eco&&(!ok||co.color.toLowerCase()==='#1b5e38')?'#033824':(ok?shade(color,0.55):BIELD_BRAND.dark)};
}
function cachedBrand(){try{var b=JSON.parse(localStorage.getItem(BRAND_KEY));if(b&&b.cairn)return BIELD_BRAND;return b&&b.name?b:null;}catch(e){return null;}}
function applyBrand(b){
  b=b||BIELD_BRAND;
  var root=document.documentElement.style;
  root.setProperty('--accent',b.color);root.setProperty('--accent-dark',b.dark);
  var logo=b.logoUrl?'<img src="'+h(b.logoUrl)+'" alt="'+h(b.name)+'">'
    :'<span class="wm">'+(b.platform?BIELD_MARK+'BIELD':h(b.name))+'</span>';
  document.querySelectorAll('.co-logo').forEach(function(el){el.innerHTML=logo;});
  var pw=document.getElementById('lgPowered');if(pw)pw.hidden=!!b.platform;
  var tag=document.getElementById('lgTag');if(tag)tag.textContent=b.platform?'Shelter for the trades.':'Staff portal';
  var tabs=document.querySelector('.tabs');
  if(tabs){
    if(b.logoUrl){tabs.removeAttribute('data-coname');root.setProperty('--co-logo','url("'+String(b.logoUrl).replace(/"/g,'%22')+'")');}
    else{tabs.setAttribute('data-coname',b.name);root.setProperty('--co-logo','none');}
  }
  document.title=(b.platform?'Bield':b.name)+' · Staff portal';
}
function rememberBrand(b){try{localStorage.setItem(BRAND_KEY,JSON.stringify(b));}catch(e){}}
applyBrand(cachedBrand());

// Name printed at the top of invoices. Eco Air keeps its existing header.
function coTitle(){return COMPANY&&COMPANY.name?String(COMPANY.name):'Eco Air';}
function coInvoiceName(){return COMPANY&&COMPANY.id!=='ecoair'&&COMPANY.name?String(COMPANY.name).toUpperCase():'ECO AIR';}

App.branding=function(){
  push({type:'branding',d:{name:COMPANY.name||'',color:brandOf(COMPANY).color,aiDailyCap:COMPANY.aiDailyCap||40,aiDailyCapAdmin:COMPANY.aiDailyCapAdmin||150},file:null,preview:COMPANY.logoUrl||(COMPANY.id==='ecoair'?'eco-air-logo.png':'')});
};
SHEETS.branding=function(e){
  var b={name:e.d.name||COMPANY.id,color:e.d.color,logoUrl:e.preview,platform:false};
  var prev=brandOf({id:COMPANY.id,name:b.name,color:b.color,logoUrl:e.preview});
  return {title:'Company settings',
    body:'<div class="sec"><p class="s">Your staff see this in the app and on the sign-in page of their phones and computers.</p>'
      +fld('Company name','name')
      +'<label class="field">Main colour<input type="color" value="'+h(e.d.color)+'" onchange="App.setD(\'color\',this.value);rerender()" style="height:48px;padding:4px"></label>'
      +'<label class="field">Logo (PNG or SVG, ideally white or light on a transparent background)<input type="file" accept="image/png,image/svg+xml,image/jpeg,image/webp" onchange="App.pickLogo(this)"></label>'
      +'<div class="brand-prev" style="background:'+h(prev.dark)+'">'+(prev.logoUrl?'<img src="'+h(prev.logoUrl)+'" alt="Logo preview" style="max-width:260px;max-height:90px">':'<span style="color:#fff;font-weight:800;font-size:28px;letter-spacing:.04em">'+h(b.name)+'</span>')+'</div>'
      +'<p class="s">Buttons and highlights use the main colour. The sign-in page uses a darker shade of it.</p></div>'
      +'<div class="sec"><h3>AI limits</h3><p class="s">How many times each person can use the AI tools per day. Stops a lost login or a stuck page running up the bill.</p>'
      +fld('Staff, uses per day','aiDailyCap','number')+fld('Admins, uses per day','aiDailyCapAdmin','number')+'</div>',
    foot:'<button class="btn ghost" onclick="App.pop()">Cancel</button><button class="btn" id="brBtn" onclick="App.saveBranding()">Save</button>'};
};
App.pickLogo=function(inp){
  var f=inp.files&&inp.files[0];if(!f)return;
  if(f.size>2*1024*1024){showToast('That logo is over 2 MB. Use a smaller file.',true);return;}
  var e=curSheet();e.file=f;var r=new FileReader();r.onload=function(ev){e.preview=ev.target.result;rerender();};r.readAsDataURL(f);
};
App.saveBranding=async function(){
  var e=curSheet(),d=e.d,btn=document.getElementById('brBtn');
  var name=String(d.name||'').trim();if(!name)return rerender('Enter the company name.');
  if(btn){btn.disabled=true;btn.textContent='Saving…';}
  try{
    var upd={name:name,color:d.color,aiDailyCap:Math.max(1,parseInt(d.aiDailyCap,10)||40),aiDailyCapAdmin:Math.max(1,parseInt(d.aiDailyCapAdmin,10)||150)};
    if(e.file){
      if(!STORAGE)throw new Error('File storage is not available.');
      var ext=(e.file.name.match(/\.[a-z0-9]+$/i)||['.png'])[0].toLowerCase();
      var ref=STORAGE.ref('branding/logo-'+Date.now()+ext);var up=await ref.put(e.file,{contentType:e.file.type});
      upd.logoUrl=await up.ref.getDownloadURL();
    }
    await FS.doc('companies/'+COMPANY.id).update(upd);
    Object.assign(COMPANY,upd);
    var b=brandOf(COMPANY);applyBrand(b);rememberBrand(b);
    _logActivity('branding_changed',name);
    showToast('Branding saved');popSheet();renderScreen();
  }catch(x){if(btn){btn.disabled=false;btn.textContent='Save';}rerender('Could not save: '+x.message);}
};

/* ───────────────────────── first company (platform admin) ───────────────────────── */
function showSetup(u){
  window._setupU=u;
  bootMsg('Signed in as '+u.email+'. There is no company set up yet.','<form onsubmit="event.preventDefault();App.createFirstCompany()" class="login-card" style="margin-top:16px;text-align:left">'
    +'<h1 style="font-size:22px">Add the first company</h1>'
    +'<label class="field">Company name<input id="suName" value="Eco Air" required></label>'
    +'<label class="field">Short id (lowercase, no spaces)<input id="suId" value="ecoair" required pattern="[a-z0-9][a-z0-9_-]{1,39}"></label>'
    +'<label class="field">Your name<input id="suMe" value="'+h(u.displayName||'')+'" required></label>'
    +'<label class="field">Your username in the old portal<input id="suUser" placeholder="e.g. bryn" autocapitalize="none"></label>'
    +'<p class="s muted">Your old username links you to the work orders and invoices you already have.</p>'
    +'<p class="err" id="suErr" hidden></p>'
    +'<button class="btn wide" id="suBtn" type="submit">Add company</button></form>'+_signOutBtn);
}
App.createFirstCompany=async function(){
  var btn=document.getElementById('suBtn'),err=document.getElementById('suErr');err.hidden=true;btn.disabled=true;btn.textContent='Adding…';
  try{
    await api('createCompany',{cid:document.getElementById('suId').value.trim(),name:document.getElementById('suName').value.trim(),
      adminName:document.getElementById('suMe').value.trim(),adminUsername:document.getElementById('suUser').value.trim().toLowerCase()||undefined});
    enterAs(window._setupU);
  }catch(e){err.textContent=e.message;err.hidden=false;btn.disabled=false;btn.textContent='Add company';}
};

/* ───────────────────────── members (replaces Staff accounts) ───────────────────────── */
D.members=[];
async function loadMembers(){
  var s=await getSafe(DB.collection('members').get(),'members');
  if(s)D.members=s.docs.map(function(d){return Object.assign({uid:d.id},d.data());});
}
function rolePills(m){return (m.roles||[]).map(function(r){return '<span class="pill '+(r==='admin'?'info':'')+'">'+h(ROLE_LABELS[r]||r)+'</span>';}).join(' ');}
App.staff=async function(){push({type:'staff',live:true});await Promise.all([loadMembers(),loadStaff()]);rerender();};
SHEETS.staff=function(){
  var linked={};D.members.forEach(function(m){linked[m.username]=1;});
  var act=D.members.filter(function(m){return m.active!==false;}),off=D.members.filter(function(m){return m.active===false;});
  var sorted=function(a){return a.slice().sort(function(x,y){return String(x.name).localeCompare(String(y.name));});};
  var row=function(m){return '<div class="lrow"><button class="lmain" onclick="App.memberDetail(\''+h(m.uid)+'\')"><span class="top"><b>'+h(m.name)+'</b>'+rolePills(m)+'</span><span class="s">'+h(m.email)+' · '+h(TYPE_LABELS[m.type]||'')+' · @'+h(m.username)+'</span></button><span class="chev">›</span></div>';};
  var old=D.staff.filter(function(s){return !s._uid&&!linked[s.id];});
  return {title:'People',body:'<div class="sec"><div class="card">'+(sorted(act).map(row).join('')||'<p class="empty">No one yet.</p>')+'</div></div>'
    +(old.length?'<div class="sec"><h3>From the old portal, not invited yet</h3><p class="s">Invite them with their email when they\'re ready. Their old work orders and invoices link to them automatically.</p><div class="card">'
      +old.map(function(s){return '<div class="lrow"><div class="lmain"><span class="top"><b>'+h(s.name||s.id)+'</b></span><span class="s">@'+h(s.id)+'</span></div><button class="btn ghost" style="flex:none" onclick="App.invite(\''+h(s.id)+'\')">Invite</button></div>';}).join('')+'</div></div>':'')
    +(off.length?'<div class="sec"><h3>Removed</h3><div class="card">'+sorted(off).map(row).join('')+'</div></div>':''),
    foot:'<button class="btn" onclick="App.invite()">Invite someone</button>'};
};
function roleChecks(e){
  return '<fieldset class="field" style="border:0;padding:0;margin:0"><legend>Role</legend>'+Object.keys(ROLE_LABELS).map(function(r){
    return '<label style="display:flex;gap:10px;align-items:center;padding:6px 0"><input type="checkbox" '+((e.d.roles||[]).indexOf(r)>=0?'checked':'')+' onchange="App.toggleRole(\''+r+'\',this.checked)"> '+ROLE_LABELS[r]+'</label>';
  }).join('')+'</fieldset>';
}
function typeSelect(e){
  return '<label class="field">Employee or sub<select onchange="App.setD(\'type\',this.value)">'+Object.keys(TYPE_LABELS).map(function(t){return '<option value="'+t+'" '+(e.d.type===t?'selected':'')+'>'+TYPE_LABELS[t]+'</option>';}).join('')+'</select></label>';
}
App.toggleRole=function(r,on){var d=curSheet().d;d.roles=(d.roles||[]).filter(function(x){return x!==r;});if(on)d.roles.push(r);};
App.invite=function(username){
  var s=username?D.staff.find(function(x){return x.id===username;}):null;
  push({type:'invite',d:{name:s?(s.name||''):'',email:'',roles:s&&s.role==='admin'?['admin']:['installer'],type:'employee',username:username||''}});
};
SHEETS.invite=function(e){
  return {title:e.d.username?'Invite '+(e.d.name||'@'+e.d.username):'Invite someone',
    body:'<div class="sec">'+fld('Full name','name')+fld('Email','email','email','They sign in with this')+roleChecks(e)+typeSelect(e)
      +(e.d.username?'<p class="s">Links to @'+h(e.d.username)+' from the old portal, so their existing work stays with them.</p>':'')
      +'<p class="s">They\'ll get an email with a link to set their own password.</p></div>',
    foot:'<button class="btn ghost" onclick="App.pop()">Cancel</button><button class="btn" id="invBtn" onclick="App.sendInvite()">Send invite</button>'};
};
App.sendInvite=async function(){
  var e=curSheet(),d=e.d;
  if(!String(d.name||'').trim()||!String(d.email||'').trim())return rerender('Fill in their name and email.');
  if(!(d.roles||[]).length)return rerender('Pick at least one role.');
  var b=document.getElementById('invBtn');if(b){b.disabled=true;b.textContent='Sending…';}
  try{
    var r=await api('invite',{cid:COMPANY.id,email:d.email,name:d.name,roles:d.roles,type:d.type,username:d.username||undefined});
    try{await AUTH.sendPasswordResetEmail(r.email);}catch(x){console.warn(x);}
    _logActivity('staff_added',d.name+' ('+r.email+')');
    showToast('Invited '+d.name+'. They\'ll get an email to set their password.');
    popSheet();await Promise.all([loadMembers(),loadStaff()]);rerender();
  }catch(x){if(b){b.disabled=false;b.textContent='Send invite';}rerender(x.message);}
};
App.memberDetail=function(uid){
  var m=D.members.find(function(x){return x.uid===uid;});if(!m)return;
  push({type:'memberDetail',uid:uid,d:{roles:(m.roles||[]).slice(),type:m.type||'employee'}});
};
SHEETS.memberDetail=function(e){
  var m=D.members.find(function(x){return x.uid===e.uid;})||{};
  var self=m.uid===CURRENT_USER.uid,on=m.active!==false;
  return {title:m.name,sub:m.email+' · @'+m.username,
    body:'<div class="sec">'+roleChecks(e)+typeSelect(e)+'<button class="btn" onclick="App.saveMember()">Save</button></div>'
      +'<div class="sec"><h3>Password</h3><p class="s">Sends them an email with a link to set a new password. You never see or choose their password.</p><button class="btn ghost" onclick="App.resendLink()">Email a set-password link</button></div>'
      +'<div class="sec"><h3>Lost phone or shared device?</h3><p class="s">Signs '+h(m.name)+' out of every phone and computer within the hour. They sign back in with their password.</p><button class="btn ghost" onclick="App.signOutEverywhere()">Sign out everywhere</button></div>'
      +(!self?'<div class="sec">'+(on?'<button class="btn danger wide" onclick="App.setActive(false)">Remove '+h(m.name)+'</button><p class="s">They can no longer sign in to this company. Their work stays.</p>'
        :'<button class="btn wide" onclick="App.setActive(true)">Give '+h(m.name)+' access again</button>')+'</div>':'')};
};
App.saveMember=async function(){
  var e=curSheet();if(!(e.d.roles||[]).length)return rerender('Pick at least one role.');
  try{await api('update',{cid:COMPANY.id,uid:e.uid,roles:e.d.roles,type:e.d.type});showToast('Saved');popSheet();await loadMembers();rerender();}
  catch(x){rerender(x.message);}
};
App.resendLink=async function(){
  var m=D.members.find(function(x){return x.uid===curSheet().uid;});if(!m)return;
  try{await AUTH.sendPasswordResetEmail(m.email);showToast('Sent a set-password link to '+m.email);}catch(x){showToast('Could not send: '+x.message,true);}
};
App.signOutEverywhere=async function(){
  var e=curSheet();
  try{await api('update',{cid:COMPANY.id,uid:e.uid,signOut:true});showToast('Signed out everywhere. It takes effect within the hour.');}
  catch(x){showToast('Could not do that: '+x.message,true);}
};
App.setActive=async function(on){
  var e=curSheet(),m=D.members.find(function(x){return x.uid===e.uid;});
  if(!on){var ok=await ask('Remove '+h(m.name)+'?','They can no longer sign in to '+h(COMPANY.name||'this company')+'. Their work orders and invoices stay.',[{label:'Cancel',value:false,style:'ghost'},{label:'Remove',value:true,style:'danger'}]);if(!ok)return;}
  try{await api('update',{cid:COMPANY.id,uid:e.uid,active:on});showToast(on?'Access restored':'Removed');popSheet();await Promise.all([loadMembers(),loadStaff()]);rerender();}
  catch(x){showToast('Could not save: '+x.message,true);}
};
// The old password screens are gone: passwords are set by email only.
App.staffDetail=function(){};App.addStaff=function(){App.invite();};

/* ───────────────────────── one-time move of the old data (platform admin) ───────────────────────── */
var OLD_COLLECTIONS=['activity_log','assignments','calendar_events','clients','estimates','invoices','jobs','lot_data','meta',
  'model_masters','pending_lots','pending_review','saved_masters','saved_measure','saved_workorder','site_docs','site_maps','staff'];
App.migrate=function(){push({type:'migrate',d:{extra:''},log:[],running:false});};
SHEETS.migrate=function(e){
  return {title:'Move old data into '+(COMPANY.name||COMPANY.id),
    body:'<div class="sec"><p>Copies every record from the old portal\'s collections into <b>'+h(COMPANY.name||COMPANY.id)+'</b>\'s own space. The originals are left exactly as they are.</p>'
      +'<p class="s">Run this on cut-over day, after the last person has saved in the old portal and <b>before</b> the new database rules are published. Running it again copies everything again, which is safe.</p>'
      +'<p class="s">Collections: '+OLD_COLLECTIONS.join(', ')+'.</p>'+fld('Any other collections (comma-separated)','extra')
      +(e.log.length?'<div class="card" style="padding:10px 14px;font-size:14px">'+e.log.map(function(l){return '<div>'+h(l)+'</div>';}).join('')+'</div>':'')+'</div>',
    foot:'<button class="btn ghost" onclick="App.pop()">Close</button><button class="btn" '+(e.running?'disabled':'')+' onclick="App.runMigrate()">'+(e.running?'Copying…':'Copy now')+'</button>'};
};
App.runMigrate=async function(){
  var e=curSheet();if(e.running)return;
  if(!CURRENT_USER.platform){showToast('Only a platform admin can do this.',true);return;}
  var names=OLD_COLLECTIONS.concat(String(e.d.extra||'').split(',').map(function(s){return s.trim();}).filter(Boolean));
  e.running=true;e.log=[];rerender();
  var cid=COMPANY.id,total=0,counts={};
  for(var i=0;i<names.length;i++){
    var n=names[i];
    try{
      var snap=await FS.collection(n).get();
      var docs=snap.docs;
      for(var k=0;k<docs.length;k+=400){
        var b=FS.batch();
        docs.slice(k,k+400).forEach(function(d){
          var data=Object.assign({},d.data());
          if(n==='staff'){delete data.passwordHash;b.set(FS.doc('companies/'+cid+'/staff/'+d.id),data,{merge:true});}
          else b.set(FS.doc('companies/'+cid+'/'+n+'/'+d.id),data);
        });
        await b.commit();
      }
      counts[n]=docs.length;total+=docs.length;e.log.push(n+': '+docs.length+' copied');
    }catch(x){e.log.push(n+': FAILED, '+x.message);counts[n]='failed';}
    rerender();
  }
  try{await FS.doc('companies/'+cid+'/meta/_migration').set({at:new Date().toISOString(),by:CURRENT_USER.email,counts:counts,total:total});}catch(x){}
  e.log.push('Done: '+total+' records. Check the counts above before publishing the rules.');
  e.running=false;rerender();
  // show the copied records straight away
  _subs.forEach(function(x){try{x();}catch(err){}});_subs=[];D.loaded=false;loadAll();
};
