/* Free member workspaces ("solo") and the union layer above them.
 *
 * A union member opens an invite link (…/#join=CODE), picks a password and gets their own
 * one-person workspace: companies/{s-…} with kind "solo". It looks like Bield, not like a company,
 * and only has the features switched on in companies/{cid}.features (set by the server):
 *   workorders, invoices, logbook, flags: on     measure, siteplans: off for now     ai: off
 *
 * The union's shared directory lives under unions/{union} and is run by platform admins for now:
 *   unions/{u}                      { name }
 *   unions/{u}/meta/lists           { builders:[], sites:[] }       what members pick from
 *   unions/{u}/meta/builder_registry{ builders:[], sites:{builder:[site]} }
 *   unions/{u}/meta/prices          the union price book
 *   unions/{u}/site_info/{siteKey}  site addresses for the driving log
 *   unions/{u}/member_sites/{id}    sites members added for themselves: name and address only, so
 *                                   a platform admin can see them and add them to the directory
 *   unions/{u}/members/{uid}        the roster (server only)
 *   invites/{code}                  { union, note, maxUses, uses, expiresAt, active }
 */

var UNION = null;   // the union a solo workspace belongs to, with its directory once loaded
function isSolo(){return !!(COMPANY&&COMPANY.kind==='solo');}
function feature(f){
  if(!isSolo())return true;
  var v=(COMPANY.features||{})[f];
  return v===true;
}
function canUploadPlans(){return isAdm()&&feature('siteplans');}

/* ───────────────────────── the union directory inside a solo workspace ───────────────────────── */
async function loadUnionDirectory(){
  if(!isSolo()||!COMPANY.union)return;
  var u=COMPANY.union,base='unions/'+u;
  var r=await Promise.all([
    getSafe(FS.doc(base).get(),'union'),
    getSafe(FS.doc(base+'/meta/lists').get(),'union lists'),
    getSafe(FS.doc(base+'/meta/builder_registry').get(),'union registry'),
    getSafe(FS.doc(base+'/meta/prices').get(),'union prices'),
    getSafe(FS.collection(base+'/site_info').get(),'union site addresses')
  ]);
  UNION={id:u,name:(r[0]&&r[0].exists&&r[0].data().name)||'Union',lists:{builders:[],sites:[]},registry:{builders:[],sites:{}},siteInfo:{}};
  if(r[1]&&r[1].exists)UNION.lists=Object.assign({builders:[],sites:[]},r[1].data());
  if(r[2]&&r[2].exists)UNION.registry=Object.assign({builders:[],sites:{}},r[2].data());
  if(r[4])r[4].docs.forEach(function(d){UNION.siteInfo[d.id]=d.data();});
  // Members pick from the union's lists plus the sites they added themselves, use the union's
  // price book and its site addresses (their own addresses win).
  var own=D.lists||{},ownReg=D.registry||{builders:[],sites:{}};
  D.lists={builders:uniqSorted((UNION.lists.builders||[]).concat(own.builders||[])),sites:uniqSorted((UNION.lists.sites||[]).concat(own.sites||[]))};
  D.registry=mergeRegistry(JSON.parse(JSON.stringify(UNION.registry)),ownReg);
  if(r[3]&&r[3].exists){try{S.prices=_migratePrices(r[3].data());}catch(e){}}
  if(typeof D.siteInfo==='object')D.siteInfo=Object.assign({},UNION.siteInfo,D.siteInfo);
  changed();
}
// The log book loads the workspace's own site addresses; keep the union's underneath them.
if(typeof loadSiteInfo==='function'){
  var _loadSiteInfoOwn=loadSiteInfo;
  loadSiteInfo=async function(){await _loadSiteInfoOwn();if(isSolo()&&UNION)D.siteInfo=Object.assign({},UNION.siteInfo,D.siteInfo);};
}
// The workspace's own lists and price book load after sign-in; the union's replace them.
var _loadMetaOwn=loadMeta;
loadMeta=async function(){await _loadMetaOwn();if(isSolo())await loadUnionDirectory();};

function mergeRegistry(a,b){
  a=a||{builders:[],sites:{}};a.sites=a.sites||{};b=b||{};
  a.builders=uniqSorted((a.builders||[]).concat(b.builders||[]));
  Object.keys(b.sites||{}).forEach(function(k){var key=Object.keys(a.sites).find(function(x){return lc(x)===lc(k);})||k;a.sites[key]=uniqSorted((a.sites[key]||[]).concat(b.sites[k]||[]));});
  return a;
}
function inDirectory(builder,site){
  if(!UNION)return true;
  var b=lc(builder),s=lc(site),L=UNION.lists;
  var hasB=!b||(L.builders||[]).some(function(x){return lc(x)===b;});
  var hasS=!s||(L.sites||[]).some(function(x){return lc(x)===s;});
  return hasB&&hasS;
}
// A site a member uses that isn't in the directory stays in their workspace. Its name and address
// (never their plans or records) are also listed for the platform admin, who can add it to the directory.
var _shared={};
function memberSiteId(builder,site){return (COMPANY.id+'__'+siteKey(builder,site)).replace(/\//g,'_').slice(0,600);}
function shareMemberSite(builder,site,address,hasPlan,auto){
  if(!isSolo()||!UNION||READ_ONLY)return Promise.resolve();
  builder=String(builder||'').trim();site=String(site||'').trim();
  if(!builder||!site||inDirectory(builder,site))return Promise.resolve();
  var k=lc(builder)+'|'+lc(site);if(auto&&_shared[k])return Promise.resolve();_shared[k]=1;
  var rec={uid:CURRENT_USER.uid,cid:COMPANY.id,name:meName(),builder:builder.slice(0,120),site:site.slice(0,120),at:new Date().toISOString(),auto:!!auto};
  if(address)rec.address=String(address).slice(0,200);if(hasPlan)rec.hasPlan=true;
  return FS.doc('unions/'+UNION.id+'/member_sites/'+memberSiteId(builder,site)).set(rec,{merge:true}).catch(function(e){console.warn('member site',e&&e.message);});
}
function autoRequestSite(builder,site){return shareMemberSite(builder,site,'',false,true);}
if(typeof linkWOToProfile==='function'){
  var _linkWO=linkWOToProfile;
  linkWOToProfile=function(wo){var r=_linkWO(wo);try{if(wo)autoRequestSite(wo.builder||(wo.snapshot&&wo.snapshot.fb),wo.site||(wo.snapshot&&wo.snapshot.fp));}catch(e){}return r;};
}

/* ───────────────────────── Add a site (members) ─────────────────────────
 * The site lives in the member's own workspace: their lists, their site address, their plans. */
App.addMySite=function(o){
  o=o||{};
  push({type:'addMySite',d:{builder:o.builder||'',site:o.site||'',address:'',plan:false},fromTool:!!o.fromTool});
};
SHEETS.addMySite=function(e){
  var builders=uniqSorted((D.lists.builders||[]).concat(D.registry.builders||[]));
  return {title:'Add a new site',
    body:'<div class="sec"><p class="s">The site is saved in your own workspace, so you can use it in your work orders right away.</p>'
      +'<label class="field">Builder<input list="msB" value="'+h(e.d.builder)+'" oninput="App.setD(\'builder\',this.value)" autocomplete="off"></label><datalist id="msB">'+builders.map(function(b){return '<option value="'+h(b)+'">';}).join('')+'</datalist>'
      +fld('Site or subdivision','site')+fld('Site address','address','text','For your driving log')
      +(canUploadPlans()?'<label style="display:flex;gap:10px;align-items:center;padding:8px 0"><input type="checkbox" '+(e.d.plan?'checked':'')+' onchange="App.setD(\'plan\',this.checked)"> I have a site plan to upload</label>':'')
      +'<p class="s">'+h(UNION?UNION.name:'The union')+' can see the builder, site name and address you add, so it can be added to the shared list for everyone. Your plans and work stay private.</p></div>',
    foot:'<button class="btn ghost" onclick="App.pop()">Cancel</button><button class="btn" id="msBtn" onclick="App.saveMySite()">Save site</button>'};
};
App.saveMySite=async function(){
  var e=curSheet(),d=e.d,b=String(d.builder||'').replace(/\s+/g,' ').trim(),st=String(d.site||'').replace(/\s+/g,' ').trim(),addr=String(d.address||'').trim();
  if(!b||!st)return rerender('Enter the builder and the site name.');
  var btn=document.getElementById('msBtn');if(btn){btn.disabled=true;btn.textContent='Saving…';}
  var ok=await save(async function(){
    var L=await DB.collection('meta').doc('lists').get(),lists=L.exists?L.data():{builders:[],sites:[]};
    var R0=await DB.collection('meta').doc('builder_registry').get(),reg=R0.exists?R0.data():{builders:[],sites:{}};
    var add={builders:[b],sites:{}};add.sites[b]=[st];reg=mergeRegistry(reg,add);
    var batch=DB.batch();
    batch.set(DB.collection('meta').doc('lists'),{builders:uniqSorted((lists.builders||[]).concat([b])),sites:uniqSorted((lists.sites||[]).concat([st]))},{merge:true});
    batch.set(DB.collection('meta').doc('builder_registry'),reg);
    if(addr)batch.set(DB.collection('site_info').doc(siteKeyFor(b,st)),{builder:b,site:st,address:addr.slice(0,200),updatedAt:new Date().toISOString(),by:meUser()},{merge:true});
    await batch.commit();
    D.lists={builders:uniqSorted((D.lists.builders||[]).concat([b])),sites:uniqSorted((D.lists.sites||[]).concat([st]))};
    D.registry=mergeRegistry(D.registry,add);
    if(addr&&D.siteInfo)D.siteInfo[siteKeyFor(b,st)]={builder:b,site:st,address:addr};
    await shareMemberSite(b,st,addr,!!d.plan,false);
  },'Site saved');
  if(!ok){if(btn){btn.disabled=false;btn.textContent='Save site';}return;}
  var fromTool=e.fromTool,plan=d.plan;
  popSheet();
  if(fromTool&&typeof postToTool==='function')postToTool({type:'SITE_ADDED',builder:b,site:st});
  if(plan&&canUploadPlans())App.uploadMap(b,st);
  changed();
};

/* ───────────────────────── what a solo workspace shows ───────────────────────── */
// Home: the member's own work, without the business dashboard.
var _homeScreen=SCREENS.home;
SCREENS.home=function(){
  if(!isSolo())return _homeScreen();
  var hr=new Date().getHours(),greet=hr<12?'Good morning':hr<17?'Good afternoon':'Good evening';
  var first=(meName()||'').split(' ')[0];
  var html='<p class="date">'+new Date().toLocaleDateString('en-CA',{weekday:'long',month:'long',day:'numeric'})+'</p><h1>'+h(greet+(first?', '+first:''))+'</h1>';
  html+=searchBar();
  if(!D.loaded&&!D.wos.length)return html+'<div class="blk"><div class="card"><p class="empty">Loading your work…</p></div></div>';
  var steps=soloSteps(),left=steps.filter(function(x){return !x.done;});
  if(left.length)html+=setupCard(steps);
  else if(feature('logbook')&&typeof lbHomeCard==='function')html+=lbHomeCard();
  if(D.wos.length||!left.length)html+='<div class="blk"><div class="card"><div class="lrow"><span class="ico-dot">'+svg('wo')+'</span><button class="lmain" onclick="openNewWO()"><b>New work order</b><span class="s">Pick the builder and site from the '+h(UNION?UNION.name:'union')+' list</span></button><span class="chev">›</span></div></div></div>';
  var body=staffHome({hideEmpty:true});
  if(!body.replace(/\s/g,'')&&!left.length)body='<div class="blk"><div class="hello-empty"><div class="he-art">'+BIELD_MARK+'</div><b>You\'re all caught up</b><p>Finished work shows up here, ready to bill. Tap <b>+ New</b> when you start the next job.</p></div></div>';
  return html+body;
};
// The three things that make a new workspace useful, in the order a member needs them.
function soloSteps(){
  var st=[];
  st.push({k:'wo',done:D.wos.length>0,title:'Write your first work order',sub:'Pick the builder and site, add what you did. It\'s ready to bill when you finish.',go:'openNewWO()',btn:'Start one',icon:'wo'});
  if(typeof TK!=='undefined')st.push({k:'tk',done:!!(TK.mine&&TK.mine.length),title:'Add your tickets',sub:'Working at heights, WHMIS, first aid. We warn you 60 days before they run out.',go:'App.myTickets()',btn:'Add tickets',icon:'ticket'});
  if(feature('logbook')&&typeof LB!=='undefined')st.push({k:'lb',done:!!(LB.me&&LB.me.homeAddress),title:'Set up your driving log',sub:'Add your home address once. Your km log for taxes builds itself from the sites you work at.',go:'App.logbook()',btn:'Set it up',icon:'car'});
  return st;
}
function setupCard(steps){
  var done=steps.filter(function(x){return x.done;}).length,next=steps.find(function(x){return !x.done;});
  return '<div class="blk"><div class="setup">'
    +'<div class="setup-h"><b>Get set up</b><span>'+done+' of '+steps.length+' done</span></div>'
    +'<div class="setup-bar"><i style="width:'+Math.round(100*done/steps.length)+'%"></i></div>'
    +steps.map(function(x){
      var cur=x===next;
      return '<div class="setup-step'+(x.done?' done':'')+(cur?' cur':'')+'">'
        +'<span class="ss-ico">'+(x.done?'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12l5 5 9-10"/></svg>':svg(x.icon))+'</span>'
        +'<div class="ss-txt"><b>'+h(x.title)+'</b>'+(cur?'<span>'+h(x.sub)+'</span>':'')+'</div>'
        +(x.done?'':cur?'<button class="btn mini" onclick="'+x.go+'">'+h(x.btn)+'</button>':'<button class="ss-go" aria-label="'+h(x.title)+'" onclick="'+x.go+'">›</button>')
        +'</div>';
    }).join('')
    +'</div></div>';
}

// Invoices tab: the member's bills, and what's finished but not billed yet.
SCREENS.invoices=function(){
  if(!D._invLoaded){D._invLoaded=true;loadInvoices().then(function(){if(TAB==='invoices')renderScreen();});}
  var ready=readyToInvoice(),sum=ready.reduce(function(s,w){return s+woTotal(w);},0);
  var list=D.invoices.slice().sort(function(a,b){return String(b._savedAt||'').localeCompare(String(a._savedAt||''));});
  var html='<div class="hd"><h1>Invoices</h1><button class="btn mini" onclick="App.openInvoice()">New invoice</button></div>';
  if(ready.length)html+='<div class="blk"><div class="ready-card"><div><b>'+money0(sum)+'</b><span>'+h(pl(ready.length,'work order'))+' finished, not billed yet</span></div><button class="btn" onclick="App.openInvoice()">Bill them</button></div></div>';
  if(!list.length)return html+'<div class="blk"><div class="hello-empty"><div class="he-art he-ico">'+svg('invoices')+'</div><b>No invoices yet</b><p>Finish a work order and it waits here. One tap turns it into a numbered invoice with HST, ready to send.</p>'+(ready.length?'':'<button class="btn" onclick="openNewWO()">Write a work order</button>')+'</div></div>';
  var tot=function(inv){return inv.lotTotal||(inv.lots||[]).reduce(function(s,l){return s+(l.total||0);},0);};
  return html+'<div class="blk"><div class="card">'+list.map(function(inv){
    var builders=Array.from(new Set((inv.lots||[]).map(function(l){return l.builder||'';}).filter(Boolean))).join(', ');
    return '<div class="lrow"><button class="lmain" onclick="App.invoiceDetail(R('+reg(inv)+'))"><span class="top"><b>'+h(inv.invoiceNum?'Invoice '+inv.invoiceNum:(builders||'Invoice'))+'</b><b class="amt">'+money(tot(inv))+'</b></span><span class="s">'+h([builders,pl((inv.lots||[]).length,'lot'),fmtDate(inv._savedAt)].filter(Boolean).join(' · '))+'</span></button><span class="chev">›</span></div>';
  }).join('')+'</div><p class="s" style="padding:8px 4px">Amounts are before HST.</p></div>';
};
var _moreScreen=SCREENS.more;
SCREENS.more=function(){
  if(!isSolo())return _moreScreen();
  var row=function(label,onclick,sub){return '<div class="lrow"><button class="lmain" onclick="'+onclick+'"><span class="top"><b>'+label+'</b></span>'+(sub?'<span class="s">'+sub+'</span>':'')+'</button><span class="chev">›</span></div>';};
  var html='<h1>More</h1><div class="blk"><div class="card">'
    +row('Search','App.search()','Every work order')
    +(feature('invoices')?row('Invoices','App.invoices()',pl(D.invoices.length,'saved invoice')):'')
    +(feature('flags')?row('Flags','App.flags()',pl(openFlags().length,'open flag')):'')
    +(feature('logbook')?row('My driving log','App.logbook()','Every workday\'s drive, for taxes'):'')
    +row('Sites','App.tab(\'sites\')','Builders, sites and site plans')
    +row('Add a site','App.addMySite()','A builder or site you work at that isn\'t on the list')
    +row('Download my records','App.backup()','Everything in your workspace, as one file')
    +(MY_COMPANIES.length>1?MY_COMPANIES.filter(function(c){return c.id!==COMPANY.id;}).map(function(c){return row('Switch to '+h(c.company.name||c.id),'App.switchCompany(\''+h(c.id)+'\')','');}).join(''):'')
    +(CURRENT_USER.platform?row('Free members','App.unionAdmin()','Invite links, members, the shared directory'):'')
    +'</div></div>';
  html+='<div class="blk"><h2>Account</h2><div class="card">'
    +'<div class="stat"><div>'+h(meName())+'<span>'+h(CURRENT_USER.email||'')+' · Free member'+(UNION?' · '+h(UNION.name):'')+'</span></div></div>'
    +(EA.TERMS_URL?'<div class="lrow"><a class="lmain" href="'+h(EA.TERMS_URL)+'" target="_blank" rel="noopener"><b>Terms of use</b></a><span class="chev">↗</span></div>':'')
    +(EA.PRIVACY_URL?'<div class="lrow"><a class="lmain" href="'+h(EA.PRIVACY_URL)+'" target="_blank" rel="noopener"><b>Privacy policy</b></a><span class="chev">↗</span></div>':'')
    +'<div class="lrow"><button class="lmain" onclick="App.logout()"><b style="color:var(--bad)">Sign out</b></button></div>'
    +'</div></div><p class="powered-in">Powered by Bield</p>';
  return html;
};
// Platform admins reach the union screen from any company's More screen too.
var _moreAll=SCREENS.more;
SCREENS.more=function(){
  var html=_moreAll();
  if(isSolo()||!CURRENT_USER||!CURRENT_USER.platform)return html;
  return html.replace('<div class="blk"><h2>Account</h2>','<div class="blk"><h2>Platform</h2><div class="card"><div class="lrow"><button class="lmain" onclick="App.unionAdmin()"><span class="top"><b>Free members</b></span><span class="s">Invite links, members, the shared directory</span></button><span class="chev">›</span></div>'+rulesRow()+'</div></div><div class="blk"><h2>Account</h2>');
};
function rulesRow(){return '<div class="lrow"><button class="lmain" onclick="App.rulesAdmin()"><span class="top"><b>Security rules</b></span><span class="s">Put this version\'s database and file rules live</span></button><span class="chev">›</span></div>';}

/* ───────────────────────── Security rules (platform admins) ─────────────────────────
 * The rules that ship with this version of the app go live from here (api/admin "rules"),
 * so nobody needs the Firebase console or a computer for it. */
var RU={st:null,busy:false,msg:'',err:''};
App.rulesAdmin=async function(){
  if(!CURRENT_USER.platform)return;
  RU.msg='';RU.err='';push({type:'rulesAdmin',live:false});
  try{RU.st=await api('rules',{op:'status'});}catch(e){RU.err=e.message;}
  rerender();
};
App.rulesPublish=async function(){
  if(RU.busy)return;RU.busy=true;RU.err='';RU.msg='';rerender();
  try{var r=await api('rules',{op:'publish'});RU.msg='Database rules: '+r.db+'. File rules: '+r.files+'.';RU.st=await api('rules',{op:'status'});}
  catch(e){RU.err=e.message;}
  RU.busy=false;rerender();
};
App.rulesUndo=async function(){
  if(RU.busy||!confirm('Put back the rules that were live before the last publish?'))return;
  RU.busy=true;RU.err='';RU.msg='';rerender();
  try{await api('rules',{op:'undo'});RU.msg='The earlier rules are live again.';RU.st=await api('rules',{op:'status'});}
  catch(e){RU.err=e.message;}
  RU.busy=false;rerender();
};
SHEETS.rulesAdmin=function(){
  var st=RU.st,line=function(label,ok){return '<div class="stat"><div>'+label+'<span>'+(st?(ok?'This version is live':'An older version is live'):'Checking…')+'</span></div>'+(st?'<span class="pill '+(ok?'ok':'warn')+'">'+(ok?'Up to date':'Needs publishing')+'</span>':'')+'</div>';};
  var un=typeof unmatchedCount==='function'&&!isSolo()?unmatchedCount():0;
  var body='<div class="sec"><p class="s">These rules decide who can see and change what: the walls between companies, staff changing only their own work, private tickets and driving logs, and free members\' workspaces. Google checks them first; if anything is wrong they\'re refused and nothing changes.</p>'
    +'<div class="card">'+line('Database rules',st&&st.db)+line('File rules',st&&st.files)+'</div>'
    +(un?'<div class="card" style="margin-top:12px"><div class="lrow"><span class="dot warn"></span><button class="lmain" onclick="App.matchNames()"><b>'+h(pl(un,'name'))+' not matched to a person yet</b><span class="s">Once these rules are live, staff can only change work filed under their own name. Match names first.</span></button><span class="chev">›</span></div></div>':'')
    +(RU.msg?'<p class="ok-msg" style="margin-top:12px">'+h(RU.msg)+'</p>':'')
    +(RU.err?'<p class="err" style="margin-top:12px">'+h(RU.err)+'</p>':'')
    +(st&&st.canUndo?'<p class="s" style="margin-top:12px">Last published '+h(fmtDate(st.publishedAt))+'. <button class="linkbtn" onclick="App.rulesUndo()">Undo it</button></p>':'')
    +'</div>';
  var need=st&&(!st.db||!st.files);
  return {title:'Security rules',body:body,foot:need?'<button class="btn" '+(RU.busy?'disabled':'')+' onclick="App.rulesPublish()">'+(RU.busy?'Publishing…':'Publish these rules')+'</button>':''};
};
// New menu: only what the workspace has.
var _newMenu=SHEETS.newMenu;
SHEETS.newMenu=function(e){
  var v=_newMenu(e);if(!isSolo())return v;
  var keep=[];
  if(feature('workorders'))keep.push(['wo','Work order','Pick the builder and site from the list','App.pop();openNewWO()']);
  if(canUploadPlans())keep.push(['upload','Site plan','Upload a plan for one of your sites','App.pop();App.uploadMap()']);
  if(feature('measure'))keep.push(['measure','Measure sheet','Take measurements and save a master','App.pop();openToolCore(\'measure\',\'Measure sheet\')']);
  if(feature('invoices'))keep.push(['invoice','Invoice','Bill the work orders you\'ve finished','App.pop();App.openInvoice()']);
  keep.push(['map','Add a site','A builder or site that isn\'t on the list','App.pop();App.addMySite()']);
  return {title:'New',plain:true,body:'<div class="menu">'+keep.map(function(i){return '<button onclick="'+i[3]+'"><i>'+svg(i[0])+'</i><div>'+i[1]+'<span>'+i[2]+'</span></div></button>';}).join('')+'</div>'};
};

/* ───────────────────────── joining from an invite link ───────────────────────── */
function joinCode(){var m=String(location.hash||'').match(/[#&]join=([A-Za-z0-9_-]{16,64})/);return m?m[1]:'';}
function clearJoin(){try{history.replaceState(null,'',location.pathname+location.search);}catch(e){location.hash='';}}
function legalLinks(){
  var t=EA.TERMS_URL?'<a href="'+h(EA.TERMS_URL)+'" target="_blank" rel="noopener">terms of use</a>':'terms of use';
  var p=EA.PRIVACY_URL?'<a href="'+h(EA.PRIVACY_URL)+'" target="_blank" rel="noopener">privacy policy</a>':'privacy policy';
  return t+' and '+p;
}
function showJoin(u){
  applyBrand(BIELD_BRAND);
  var signedIn=!!u;
  bootMsg('',
    '<form class="login-card join-card" style="text-align:left" onsubmit="event.preventDefault();App.claimJoin()">'
    +'<h1 style="font-size:22px">Your free workspace</h1>'
    +'<p class="s">Work orders, invoices, a driving log for taxes and flags for unfinished work. Only you can see what you put in it.</p>'
    +'<label class="field">Your full name<input id="jnName" autocomplete="name" required value="'+h(u&&u.displayName||'')+'"></label>'
    +(signedIn?'<p class="s">You\'re signed in as <b>'+h(u.email)+'</b>. Your free workspace will be added to this account.</p>'
      :'<label class="field">Email<input id="jnEmail" type="email" autocomplete="username" autocapitalize="none" spellcheck="false" required></label>'
      +'<label class="field">Pick a password (at least 8 characters)<input id="jnPass" type="password" autocomplete="new-password" minlength="8" required></label>')
    +'<label style="display:flex;gap:10px;align-items:flex-start;margin:12px 0;font-size:14px;line-height:1.4"><input type="checkbox" id="jnAgree" required style="margin-top:3px"> <span>I agree to the '+legalLinks()+'.</span></label>'
    +'<p class="err" id="jnErr" hidden></p>'
    +'<button class="btn wide big" id="jnBtn" type="submit">Create my workspace</button>'
    +(signedIn?'<button class="linkbtn" type="button" onclick="App.joinLater()">Not now</button>':'<button class="linkbtn" type="button" onclick="App.joinSignIn()">I already have an account</button>')
    +'</form>');
}
App.joinLater=function(){clearJoin();if(AUTH.currentUser)enterAs(AUTH.currentUser);else showLogin();};
App.joinSignIn=function(){showLogin();var t=document.getElementById('lgTitle');if(t)t.textContent='Sign in, then you\'ll join';};
App.claimJoin=async function(){
  var err=document.getElementById('jnErr'),btn=document.getElementById('jnBtn');err.hidden=true;
  if(!document.getElementById('jnAgree').checked){err.textContent='Tick the box to agree first.';err.hidden=false;return;}
  var u=AUTH.currentUser,name=document.getElementById('jnName').value.trim();
  var email=u?u.email:document.getElementById('jnEmail').value.trim().toLowerCase(),pw=u?'':document.getElementById('jnPass').value;
  btn.disabled=true;btn.textContent='Setting up…';
  try{
    var headers={'content-type':'application/json'};if(u)headers.authorization='Bearer '+(await u.getIdToken());
    var r=await fetch('/api/admin',{method:'POST',headers:headers,body:JSON.stringify({action:'claimInvite',code:joinCode(),name:name,email:email,password:pw,agreed:true})});
    var j={};try{j=await r.json();}catch(x){}
    if(!r.ok||j.ok===false)throw new Error(j.error||('The server answered '+r.status+'.'));
    try{localStorage.setItem(CO_KEY,j.cid);}catch(x){}
    clearJoin();
    if(u){await u.getIdToken(true);enterAs(u);}
    else await AUTH.signInWithEmailAndPassword(email,pw);   // onAuthStateChanged opens the new workspace
  }catch(x){err.textContent=x.message;err.hidden=false;btn.disabled=false;btn.textContent='Create my workspace';}
};

/* ───────────────────────── Free members: the platform admin's screen ───────────────────────── */
var UA={unions:[],union:'',invites:[],members:null,requests:[],dir:null,tab:'members'};
App.unionAdmin=async function(){
  if(!CURRENT_USER.platform)return;
  push({type:'unionAdmin',live:false});
  await uaLoadUnions();rerender();
};
async function uaLoadUnions(){
  var s=await getSafe(FS.collection('unions').get(),'unions');
  UA.unions=s?s.docs.map(function(d){return Object.assign({id:d.id},d.data());}):[];
  if(!UA.union&&UA.unions.length)UA.union=UA.unions[0].id;
  if(UA.union)await uaLoad();
}
async function uaLoad(){
  var u=UA.union,base='unions/'+u;
  var r=await Promise.all([
    getSafe(FS.collection('invites').where('union','==',u).get(),'invites'),
    getSafe(FS.collection(base+'/member_sites').get(),'member sites'),
    getSafe(FS.doc(base+'/meta/lists').get(),'lists'),
    getSafe(FS.doc(base+'/meta/prices').get(),'prices'),
    getSafe(FS.collection(base+'/site_info').get(),'site info'),
    api('unionMembers',{union:u}).catch(function(e){return {members:[],error:e.message};})
  ]);
  UA.invites=r[0]?r[0].docs.map(function(d){return Object.assign({code:d.id},d.data());}).sort(function(a,b){return String(b.createdAt).localeCompare(String(a.createdAt));}):[];
  UA.msites=r[1]?r[1].docs.map(function(d){return Object.assign({id:d.id},d.data());}):[];
  UA.requests=groupMemberSites(UA.msites);
  var L=r[2]&&r[2].exists?r[2].data():{};
  var RG=await getSafe(FS.doc(base+'/meta/builder_registry').get(),'registry');
  UA.dir={builders:L.builders||[],sites:L.sites||[],registry:RG&&RG.exists?RG.data():{builders:[],sites:{}},prices:!!(r[3]&&r[3].exists),pricesDate:r[3]&&r[3].exists?(r[3].data().effectiveDate||''):'',addresses:r[4]?r[4].size:0};
  UA.members=r[5].members||[];UA.membersErr=r[5].error||'';
}
// Members' own sites, one row per builder and site however many members added it.
function groupMemberSites(list){
  var by={};
  list.forEach(function(x){var k=lc(x.builder)+'|'+lc(x.site);var g=by[k]=by[k]||{key:k,builder:x.builder,site:x.site,ids:[],names:[],addresses:[],plans:0,status:x.status||'',at:x.at};
    g.ids.push(x.id);if(g.names.indexOf(x.name)<0)g.names.push(x.name);if(x.address&&g.addresses.indexOf(x.address)<0)g.addresses.push(x.address);if(x.hasPlan)g.plans++;
    if(!x.status)g.status='';if(String(x.at)>String(g.at))g.at=x.at;});
  return Object.values(by).filter(function(g){return !g.status;}).sort(function(a,b){return b.names.length-a.names.length||String(b.at).localeCompare(String(a.at));});
}
function inviteLink(code){return location.origin+location.pathname+'#join='+code;}
function seenRecently(m){return m.lastSeen&&Date.now()-new Date(m.lastSeen).getTime()<30*24*3600*1000;}
SHEETS.unionAdmin=function(e){
  if(!UA.unions.length)return {title:'Free members',body:'<div class="sec"><p>Set up the union that free members join. You can rename it later.</p>'
    +'<label class="field">Union name<input id="uaName" placeholder="e.g. SMART Local 285"></label>'
    +'<label class="field">Short id (lowercase, no spaces)<input id="uaId" placeholder="e.g. local285" pattern="[a-z0-9][a-z0-9_-]{1,39}"></label></div>',
    foot:'<button class="btn" onclick="App.uaCreateUnion()">Set up</button>'};
  var un=UA.unions.find(function(x){return x.id===UA.union;})||UA.unions[0];
  var tabs=[['members','Members'],['invites','Invite links'],['directory','Directory'],['requests','Members\' sites'+(UA.requests.length?' ('+UA.requests.length+')':'')]];
  var body='<div class="sec"><div class="strip">'+tabs.map(function(t){return '<button class="btn '+(UA.tab===t[0]?'':'ghost ')+'mini" onclick="App.uaTab(\''+t[0]+'\')">'+h(t[1])+'</button>';}).join('')+'</div></div>';
  if(UA.tab==='members'){
    var ms=UA.members||[],act=ms.filter(seenRecently).length;
    body+='<div class="sec"><div class="card"><div class="stat"><div>Members<span>Joined with an invite link</span></div><b>'+ms.length+'</b></div>'
      +'<div class="stat"><div>Active<span>Used the app in the last 30 days</span></div><b>'+act+'</b></div></div>'
      +(UA.membersErr?'<p class="err">'+h(UA.membersErr)+'</p>':'')
      +(ms.length?'<div class="card" style="margin-top:12px">'+ms.slice().sort(function(a,b){return String(b.joinedAt).localeCompare(String(a.joinedAt));}).map(function(m){
        return '<div class="stat"><div>'+h(m.name)+'<span>'+h(m.email)+' · joined '+h(fmtDate(m.joinedAt))+' · '+(m.lastSeen?'last in '+h(fmtDate(m.lastSeen)):'not signed in yet')+'</span></div>'+(seenRecently(m)?'<span class="pill ok">Active</span>':'')+'</div>';
      }).join('')+'</div>':'<p class="empty">No one has joined yet. Make an invite link to get started.</p>')+'</div>';
  }
  if(UA.tab==='invites'){
    body+='<div class="sec"><h3>New invite link</h3><p class="s">Send the link by text. Whoever opens it picks their own password, so you never handle it.</p>'
      +'<label class="field">Who it\'s for (only you see this)<input id="uaNote" placeholder="e.g. Mike R., or Thursday meeting"></label>'
      +'<label class="field">How many people can use it<input id="uaMax" type="number" min="1" max="200" value="1"></label>'
      +'<label class="field">Expires after (days)<input id="uaDays" type="number" min="1" max="90" value="14"></label>'
      +'<button class="btn" onclick="App.uaNewInvite()">Make the link</button></div>';
    body+='<div class="sec"><h3>Links</h3>'+(UA.invites.length?'<div class="card">'+UA.invites.map(function(i){
      var live=i.active!==false&&(!i.expiresAt||new Date(i.expiresAt).getTime()>Date.now())&&(i.uses||0)<(i.maxUses||1);
      return '<div class="lrow"><div class="lmain"><span class="top"><b>'+h(i.note||'Invite')+'</b><span class="pill '+(live?'ok':'')+'">'+(live?'Open':'Closed')+'</span></span><span class="s">'+(i.uses||0)+' of '+(i.maxUses||1)+' used · expires '+h(fmtDate(i.expiresAt))+'</span></div>'
        +(live?'<button class="btn ghost mini" onclick="App.uaCopy(\''+h(i.code)+'\')">Copy</button><button class="btn ghost mini" onclick="App.uaShare(\''+h(i.code)+'\')">Text</button><button class="btn ghost mini" onclick="App.uaClose(\''+h(i.code)+'\')">Switch off</button>':'')+'</div>';
    }).join('')+'</div>':'<p class="empty">No invite links yet.</p>')+'</div>';
  }
  if(UA.tab==='directory'){
    var d=UA.dir||{builders:[],sites:[]};
    body+='<div class="sec"><p class="s">Every free member picks builders and sites from this list, and uses this price book. Members can add their own sites too; those show up under Members\' sites for you to add here.</p>'
      +'<div class="card"><div class="stat"><div>Builders<span>'+h(d.builders.slice(0,6).join(', ')+(d.builders.length>6?'…':''))+'</span></div><b>'+d.builders.length+'</b></div>'
      +'<div class="stat"><div>Sites<span>'+h(d.sites.slice(0,6).join(', ')+(d.sites.length>6?'…':''))+'</span></div><b>'+d.sites.length+'</b></div>'
      +'<div class="stat"><div>Site addresses<span>For members\' driving logs</span></div><b>'+d.addresses+'</b></div>'
      +'<div class="stat"><div>Price book<span>'+(d.prices?'Set'+(d.pricesDate?', effective '+h(d.pricesDate):''):'Not set: members see the standard rates')+'</span></div></div></div></div>'
      +'<div class="sec"><h3>Fill it from '+h(COMPANY.name||COMPANY.id)+'</h3><p class="s">Copies from the company you\'re signed in to now. Adds to what\'s there; nothing is removed.</p>'
      +'<button class="btn ghost wide" onclick="App.uaCopyLists()">Copy builders and sites</button>'
      +'<button class="btn ghost wide" style="margin-top:8px" onclick="App.uaCopyAddresses()">Copy site addresses</button>'
      +'<button class="btn ghost wide" style="margin-top:8px" onclick="App.uaCopyPrices()">Copy price rates (replaces the union\'s)</button></div>'
      +'<div class="sec"><h3>Edit the list</h3><p class="s">One site per line, as <b>Builder / Site</b>. A builder on its own line has no sites yet.</p>'
      +'<label class="field">Builders and sites<textarea id="uaBS" rows="10" spellcheck="false">'+h(dirLines(d).join('\n'))+'</textarea></label>'
      +'<button class="btn" onclick="App.uaSaveLists()">Save the list</button></div>';
  }
  if(UA.tab==='requests'){
    body+='<div class="sec"><p class="s">Sites members added for themselves that aren\'t in the directory. You see the name and address only; their plans and work stay in their workspace.</p>'
      +(UA.requests.length?'<div class="card">'+UA.requests.map(function(g){
      return '<div class="lrow"><div class="lmain"><span class="top"><b>'+h(g.site)+'</b><span class="s">'+h(g.builder)+'</span>'+(g.names.length>1?'<span class="pill info">'+g.names.length+' members</span>':'')+'</span>'
        +'<span class="s">'+h(g.names.join(', '))+' · '+h(fmtDate(g.at))+'</span>'+(g.addresses.length?'<span class="s">'+h(g.addresses.join(' / '))+'</span>':'')+'</div>'
        +'<button class="btn mini" onclick="App.uaAnswer(\''+h(g.key)+'\',true)">Add to directory</button><button class="btn ghost mini" onclick="App.uaAnswer(\''+h(g.key)+'\',false)">Not now</button></div>';
    }).join('')+'</div>':'<p class="empty">Nothing new from members.</p>')+'</div>';
  }
  return {title:'Free members',sub:un.name||un.id,body:body};
};
App.uaTab=function(t){UA.tab=t;rerender();};
App.uaCreateUnion=async function(){
  var name=String(document.getElementById('uaName').value||'').trim(),id=String(document.getElementById('uaId').value||'').trim().toLowerCase();
  if(!name||!/^[a-z0-9][a-z0-9_-]{1,39}$/.test(id))return rerender('Enter a name and a short id (lowercase letters and numbers).');
  if(await save(function(){return FS.doc('unions/'+id).set({name:name,createdAt:new Date().toISOString(),createdBy:CURRENT_USER.uid});},'Union set up')){UA.union=id;await uaLoadUnions();rerender();}
};
function newCode(){var a=new Uint8Array(18);crypto.getRandomValues(a);return btoa(String.fromCharCode.apply(null,a)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');}
App.uaNewInvite=async function(){
  var note=String(document.getElementById('uaNote').value||'').trim().slice(0,80);
  var max=Math.max(1,Math.min(200,parseInt(document.getElementById('uaMax').value,10)||1));
  var days=Math.max(1,Math.min(90,parseInt(document.getElementById('uaDays').value,10)||14));
  var code=newCode(),inv={union:UA.union,note:note,maxUses:max,uses:0,active:true,createdAt:new Date().toISOString(),createdBy:CURRENT_USER.uid,expiresAt:new Date(Date.now()+days*864e5).toISOString()};
  if(await save(function(){return FS.doc('invites/'+code).set(inv);})){UA.invites.unshift(Object.assign({code:code},inv));rerender();App.uaCopy(code);}
};
App.uaCopy=function(code){
  var link=inviteLink(code);
  if(navigator.clipboard&&navigator.clipboard.writeText)navigator.clipboard.writeText(link).then(function(){showToast('Link copied');},function(){prompt('Copy this link',link);});
  else prompt('Copy this link',link);
};
App.uaShare=function(code){
  var link=inviteLink(code),text='Here\'s your invite to a free workspace for work orders, invoices and your driving log: '+link;
  if(navigator.share)navigator.share({text:text}).catch(function(){});
  else location.href='sms:?&body='+encodeURIComponent(text);
};
App.uaClose=async function(code){
  if(await save(function(){return FS.doc('invites/'+code).update({active:false});},'Link switched off')){var i=UA.invites.find(function(x){return x.code===code;});if(i)i.active=false;rerender();}
};
function uniqSorted(a){var seen={},out=[];a.forEach(function(x){x=String(x||'').replace(/\s+/g,' ').trim();if(x&&!seen[lc(x)]){seen[lc(x)]=1;out.push(x);}});return out.sort(function(x,y){return x.localeCompare(y);});}
async function uaWriteLists(builders,sites,registry){
  var base='unions/'+UA.union+'/meta/';
  var b=FS.batch();
  b.set(FS.doc(base+'lists'),{builders:builders,sites:sites,updatedAt:new Date().toISOString()});
  if(registry)b.set(FS.doc(base+'builder_registry'),registry);
  return b.commit();
}
// The directory as "Builder / Site" lines, and back.
function dirLines(d){
  var reg=d.registry||{sites:{}},out=[],placed={};
  Object.keys(reg.sites||{}).sort().forEach(function(b){(reg.sites[b]||[]).forEach(function(s){out.push(b+' / '+s);placed[lc(s)]=1;});if(!(reg.sites[b]||[]).length)out.push(b);});
  (d.builders||[]).forEach(function(b){if(!Object.keys(reg.sites||{}).some(function(k){return lc(k)===lc(b);}))out.push(b);});
  (d.sites||[]).forEach(function(s){if(!placed[lc(s)])out.push('/ '+s);});
  return out;
}
function parseDirLines(text){
  var reg={builders:[],sites:{}},B=[],S2=[];
  String(text||'').split('\n').forEach(function(line){
    var i=line.indexOf('/'),b=(i<0?line:line.slice(0,i)).replace(/\s+/g,' ').trim(),s=i<0?'':line.slice(i+1).replace(/\s+/g,' ').trim();
    if(b){B.push(b);var key=Object.keys(reg.sites).find(function(k){return lc(k)===lc(b);})||b;reg.sites[key]=reg.sites[key]||[];if(s)reg.sites[key].push(s);}
    if(s)S2.push(s);
  });
  B=uniqSorted(B);reg.builders=B.slice();Object.keys(reg.sites).forEach(function(k){reg.sites[k]=uniqSorted(reg.sites[k]);});
  return {builders:B,sites:uniqSorted(S2),registry:reg};
}
App.uaSaveLists=async function(){
  var p=parseDirLines(document.getElementById('uaBS').value);
  if(await save(function(){return uaWriteLists(p.builders,p.sites,p.registry);},'Saved: '+pl(p.builders.length,'builder')+', '+pl(p.sites.length,'site'))){await uaLoad();rerender();}
};
App.uaCopyLists=async function(){
  var d=UA.dir||{builders:[],sites:[]};
  var lists=D.lists||{},reg0=D.registry||{builders:[],sites:{}};
  var B=uniqSorted(d.builders.concat(lists.builders||[]).concat(reg0.builders||[])),S2=uniqSorted(d.sites.concat(lists.sites||[]));
  // the registry ties sites to builders, so a member's Sites screen groups them
  var cur=await getSafe(FS.doc('unions/'+UA.union+'/meta/builder_registry').get());
  var reg=cur&&cur.exists?cur.data():{builders:[],sites:{}};reg.builders=uniqSorted((reg.builders||[]).concat(B));reg.sites=reg.sites||{};
  Object.keys(reg0.sites||{}).forEach(function(k){reg.sites[k]=uniqSorted((reg.sites[k]||[]).concat(reg0.sites[k]||[]));});
  Object.keys(reg.sites).forEach(function(k){reg.sites[k].forEach(function(s){if(S2.map(lc).indexOf(lc(s))<0)S2.push(s);});});
  S2=uniqSorted(S2);
  if(await save(function(){return uaWriteLists(B,S2,reg);},'Copied '+pl(B.length,'builder')+' and '+pl(S2.length,'site'))){await uaLoad();rerender();}
};
App.uaCopyAddresses=async function(){
  var s=await getSafe(DB.collection('site_info').get(),'site addresses');
  if(!s||!s.size){showToast('No site addresses in '+(COMPANY.name||'this company')+' yet.',true);return;}
  var docs=s.docs;
  var ok=await save(async function(){for(var k=0;k<docs.length;k+=400){var b=FS.batch();docs.slice(k,k+400).forEach(function(d){b.set(FS.doc('unions/'+UA.union+'/site_info/'+d.id),d.data());});await b.commit();}},'Copied '+pl(docs.length,'site address','site addresses'));
  if(ok){await uaLoad();rerender();}
};
App.uaCopyPrices=async function(){
  if(!S.prices){showToast('No price rates to copy.',true);return;}
  var yes=await ask('Replace the union price book?','Every free member will use '+h(COMPANY.name||'this company')+'\'s price rates on new work orders.',[{label:'Cancel',value:false,style:'ghost'},{label:'Replace',value:true}]);
  if(!yes)return;
  if(await save(function(){return FS.doc('unions/'+UA.union+'/meta/prices').set(JSON.parse(JSON.stringify(S.prices)));},'Price book copied')){await uaLoad();rerender();}
};
App.uaAnswer=async function(key,add){
  var g=UA.requests.find(function(x){return x.key===key;});if(!g)return;
  var ok=await save(async function(){
    if(add){
      var base='unions/'+UA.union+'/meta/';
      var cur=await FS.doc(base+'lists').get(),L=cur.exists?cur.data():{builders:[],sites:[]};
      var rg=await FS.doc(base+'builder_registry').get(),reg=rg.exists?rg.data():{builders:[],sites:{}};
      var addR={builders:[g.builder],sites:{}};addR.sites[g.builder]=[g.site];
      await uaWriteLists(uniqSorted((L.builders||[]).concat([g.builder])),uniqSorted((L.sites||[]).concat([g.site])),mergeRegistry(reg,addR));
      if(g.addresses.length)await FS.doc('unions/'+UA.union+'/site_info/'+siteKey(g.builder,g.site).replace(/\//g,'_')).set({builder:g.builder,site:g.site,address:g.addresses[0],updatedAt:new Date().toISOString()},{merge:true});
    }
    var b=FS.batch();g.ids.forEach(function(id){b.update(FS.doc('unions/'+UA.union+'/member_sites/'+id),{status:add?'added':'hidden',answeredAt:new Date().toISOString()});});await b.commit();
  },add?'Added '+g.site+' to the directory':'Hidden');
  if(ok){await uaLoad();rerender();}
};
