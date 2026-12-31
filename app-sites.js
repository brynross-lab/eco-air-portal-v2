/* Eco Air Portal v2 - Sites: one place per site for the map, lots, work orders, masters and files. */

/* Lot colours on the site plan. A lot shows the furthest step it has reached. */
var STAGES=[
  {k:'none',label:'Nothing done',c:'var(--st-none)',fill:'rgba(107,114,128,0.45)',stroke:'#4b5563'},
  {k:'measure',label:'Measure done',c:'var(--st-measure)',fill:'rgba(249,115,22,0.62)',stroke:'#c2410c'},
  {k:'rough',label:'Rough-in done',c:'var(--st-rough)',fill:'rgba(37,99,235,0.58)',stroke:'#1d4ed8'},
  {k:'bsmt',label:'Basement done',c:'var(--st-bsmt)',fill:'rgba(22,163,74,0.62)',stroke:'#15803d'}
];
var MASTER_FILL={fill:'rgba(234,179,8,0.38)',stroke:'#ca8a04'};
var SV={tab:null,mapId:null,stage:null,q:'',sel:null,mine:false};   // site view state (sel = lot key shown in the quick card)
var MAPV={mapId:null,z:1,x:0,y:0,edit:false,fit:true,shape:'box',poly:[],reshape:null,bld:[],drafts:[]};
try{var _ls=localStorage.getItem('ea_lotshape');MAPV.shape=_ls==='corners'||_ls==='building'?_ls:'box';}catch(e){}  // map viewer state

/* ───────────────────────── site index ───────────────────────── */
function siteKey(b,s){return lc(b)+'|'+lc(s);}
function buildSites(){
  var idx={};
  function add(b,s){
    b=String(b||'').trim()||'No builder';s=String(s||'').trim()||'General';
    var k=siteKey(b,s);
    if(!idx[k])idx[k]={key:k,builder:b,site:s,maps:[],wos:[],masters:[],docs:[]};
    return idx[k];
  }
  D.maps.forEach(function(m){add(m.builder,m.site||m.name).maps.push(m);});
  visibleWOs().forEach(function(w){add(getB(w)||'Unknown',getS(w)||'Unknown Site').wos.push(w);});
  allMasters().filter(canSee).forEach(function(m){add(getB(m)||'Unknown',getS(m)||'Unknown Site').masters.push(m);});
  Object.keys(D.registry.sites||{}).forEach(function(b){(D.registry.sites[b]||[]).forEach(function(s){if(s)add(b,s);});});
  D.docs.forEach(function(d){add(d.builder,d.site).docs.push(d);});
  return idx;
}
function buildersFrom(idx){
  var by={};
  Object.values(idx).forEach(function(s){var k=lc(s.builder);if(!by[k])by[k]={name:s.builder,sites:[]};by[k].sites.push(s);});
  return Object.values(by).sort(function(a,b){return a.name.localeCompare(b.name);});
}
function siteReady(site){return site.wos.filter(function(w){return !w._pendingEdit&&w.status!=='invoiced'&&w.status!=='deleted';});}
function siteFlags(site){
  return siteFlagList(site).filter(function(x){return !x.f.resolved;}).length;
}

/* ───────────────────────── map work orders and lot stage (same rules as the current site map) ───────────────────────── */
function mapWOs(map){
  var mb=lc(map.builder),ms=lc(map.site),byLot={};
  D.wos.forEach(function(w){
    if(w._deleted)return;
    if(mb&&ms){var wb=lc(getB(w)),wsite=lc(getS(w));if(wb&&wsite&&(wb!==mb||wsite!==ms))return;}
    var n=woLot(w);if(!n)return;
    (byLot[n]=byLot[n]||[]).push(w);
  });
  return byLot;
}
function lotWOsFrom(byLot,lot){
  var num=String(lot.num==null?'':lot.num).trim(),b=String(lot.block||'').trim(),u=String(lot.unit||'').trim();
  var all=[];Object.values(byLot).forEach(function(a){all=all.concat(a);});
  return all.filter(function(w){
    var wl=woLot(w),s=woSnap(w);
    if(num&&wl!==num)return false;if(!num&&wl!=='')return false;
    var wb=String(s.fblock||'').trim(),wu=String(s.funit||'').trim();
    if(b&&u&&wb&&wu)return wb===b&&wu===u;
    if(u&&wu)return wu===u;
    return true;
  });
}
/* What's done on a lot. A step counts as done when its box is ticked, or automatically when:
     - a work order of that kind is saved for the lot (rough-in, basement, tie-in, HRV, mount boots), or
     - for Measure: a master exists for the lot's model, or Measure is ticked on another lot with the same model.
   Returns {measure,rough,bsmt,tie, auto:{taskId:'why'}} — `auto` only lists steps not already ticked by hand. */
var _measIdx=null;
function measureIndex(){
  if(_measIdx)return _measIdx;
  var idx={};   // "builder|model" -> why
  var put=function(b,model,why){if(!model)return;var k=lc(b)+'|'+lc(model);if(!idx[k])idx[k]=why;};
  allMasters().forEach(function(m){var b=getB(m);put(b==='Unknown Builder'?'*':b,masterModel(m),'Master '+(m.masterNum||m.num||masterKey(m))+' is saved for this model');});
  (D.maps||[]).forEach(function(map){(map.lots||[]).forEach(function(l){
    if(!l.model)return;var ld=D.lotData[smLotKey(map._id,l)];
    if(ld&&(ld.tasks||[]).some(function(t){return t.id==='measure'&&t.status==='complete';}))put(map.builder||'*',l.model,'Measured on '+smJobLabel(l));
  });});
  _measIdx=idx;setTimeout(function(){_measIdx=null;},0);   // rebuilt on the next redraw
  return idx;
}
var WO_TASK={rough:'rough_in','rough-hiv':'rough_in',bsmt:'basement','bsmt-hiv':'basement',tie_in:'tie_ins',hrv:'hrv',mount:'completion'};
function lotProgress(byLot,lot,map){
  var wos=lotWOsFrom(byLot,lot).filter(function(w){return !w._pendingEdit&&w.status!=='deleted';});
  var ld=(map&&D.lotData[smLotKey(map._id,lot)])||{},ticked={},auto={};
  (ld.tasks||[]).forEach(function(t){if(t.status==='complete')ticked[t.id]=true;});
  wos.forEach(function(w){var id=WO_TASK[woTypeKey(w)]||WO_TASK[woTypeRaw(w)];if(id&&!ticked[id]&&!auto[id])auto[id]=woTypeLabel(w)+' work order saved'+(woInstaller(w)?' by '+woInstaller(w):'');});
  if(!ticked.measure&&lot.model){
    var idx=measureIndex(),why=idx[lc(map&&map.builder)+'|'+lc(lot.model)]||idx['*|'+lc(lot.model)];
    if(!why&&!(map&&map.builder)){var hit=Object.keys(idx).find(function(k){return k.split('|')[1]===lc(lot.model);});if(hit)why=idx[hit];}
    if(why)auto.measure=why;
  }
  var has=function(id){return !!(ticked[id]||auto[id]);};
  return {measure:has('measure'),rough:has('rough_in'),bsmt:has('basement'),tie:has('tie_ins')||has('hrv'),auto:auto,ticked:ticked};
}
function lotStage(byLot,lot,map){
  var p=lotProgress(byLot,lot,map);
  if(p.bsmt||p.tie)return 'bsmt';
  if(p.rough)return 'rough';
  if(p.measure)return 'measure';
  return 'none';
}
function isMasterLot(map,lot){
  if(!lot.model)return false;var mm=D.modelMasters[smModelMasterKey(lot.model)];
  return !!(mm&&mm.masterLotKey&&mm.masterLotKey===smLotKey(map._id,lot));
}
function stageOf(k){return STAGES.find(function(s){return s.k===k;})||STAGES[0];}
function sortLots(lots){return lots.slice().sort(function(a,b){return String(a.block||'').localeCompare(String(b.block||''),undefined,{numeric:true})||(parseInt(a.num)||0)-(parseInt(b.num)||0)||String(a.num).localeCompare(String(b.num))||String(a.unit||'').localeCompare(String(b.unit||''));});}

/* ───────────────────────── Sites tab ───────────────────────── */
App._sitesTabTap=function(){};
SCREENS.sites=function(){
  var idx=buildSites(),nav=NAV.sites[NAV.sites.length-1];
  if(nav&&nav.key){var site=idx[nav.key];if(site)return siteScreen(site);NAV.sites.pop();nav=NAV.sites[NAV.sites.length-1];}
  if(nav&&nav.builder)return builderScreen(nav.builder,idx);
  return sitesRoot(idx);
};
function sitesRoot(idx){
  var q=lc(SV.q);
  var sites=Object.values(idx);
  var active=sites.filter(function(s){return s.maps.some(function(m){return !m._closed;});});
  var match=function(s){return !q||lc(s.builder).indexOf(q)>=0||lc(s.site).indexOf(q)>=0;};
  var html='<div class="hd"><h1>Sites</h1>'+(canUploadPlans()?'<button class="btn ghost mini" onclick="App.uploadMap()">Upload site map</button>':'')+'</div>'
    +'<div style="margin-top:14px"><input type="search" placeholder="Search builders or sites" aria-label="Search sites" value="'+h(SV.q)+'" oninput="App.siteSearch(this.value)"></div>'
    +'<div style="margin-top:10px">'+searchBar()+'</div>';
  var act=active.filter(match);
  html+='<div class="blk"><h2>Active sites</h2><div class="card">'+(act.length?act.map(siteRow).join(''):'<p class="empty">'+(q?'No active sites match.':'No site maps yet.'+(canUploadPlans()?' Upload one to start tracking lots.':''))+'</p>')+'</div></div>';
  var builders=buildersFrom(idx).filter(function(b){return !q||lc(b.name).indexOf(q)>=0||b.sites.some(match);});
  html+='<div class="blk"><h2>All builders</h2><div class="card">'+(builders.length?builders.map(function(b){
    var ready=b.sites.reduce(function(s,x){return s+siteReady(x).length;},0);
    return '<div class="lrow"><button class="lmain" onclick="App.openBuilder(R('+reg(b.name)+'))"><span class="top"><b>'+h(b.name)+'</b>'+(ready?'<span class="pill warn">'+ready+' to invoice</span>':'')+'</span><span class="s">'+pl(b.sites.length,'site')+'</span></button><span class="chev">›</span></div>';
  }).join(''):'<p class="empty">Nothing matches.</p>')+'</div></div>';
  return html;
}
function siteRow(s){
  var m=s.maps.find(function(x){return !x._closed;})||s.maps[0];
  var openMaps=s.maps.filter(function(x){return !x._closed;});
  var lots=(openMaps.length?openMaps:s.maps).reduce(function(n,x){return n+(x.lots||[]).length;},0);
  var ready=siteReady(s).length,fl=siteFlags(s);
  var thumb=m&&m.imageData?'<img class="thumb" src="'+m.imageData+'" alt="">':'<span class="thumb">'+svg('map')+'</span>';
  return '<button class="site-card" onclick="App.openSite(R('+reg(s.key)+'),R('+reg(s.builder)+'))">'+thumb
    +'<span style="flex:1;min-width:0;display:flex;flex-direction:column;gap:2px"><b>'+h(s.site)+'</b><span class="s">'+h(s.builder)+(lots?' · '+pl(lots,'lot'):'')+'</span>'
    +'<span class="strip">'+(ready?'<span class="pill warn">'+ready+' to invoice</span>':'')+(fl?'<span class="pill bad">'+pl(fl,'flag')+'</span>':'')+'</span></span><span class="chev">›</span></button>';
}
function builderScreen(name,idx){
  var b=buildersFrom(idx).find(function(x){return lc(x.name)===lc(name);});
  var html='<button class="crumb" onclick="App.siteBack()">‹ Sites</button><h1>'+h(name)+'</h1>';
  if(!b)return html+'<div class="blk"><p class="empty">No sites for this builder.</p></div>';
  var sites=b.sites.slice().sort(function(x,y){var ax=x.maps.some(function(m){return !m._closed;})?0:1,ay=y.maps.some(function(m){return !m._closed;})?0:1;return ax-ay||x.site.localeCompare(y.site);});
  return html+'<p class="muted">'+pl(sites.length,'site')+'</p><div class="blk"><div class="card">'+sites.map(siteRow).join('')+'</div></div>'
    +(canUploadPlans()?'<div class="blk"><button class="btn ghost wide" onclick="App.uploadMap(R('+reg(name)+'))">Upload a site map for '+h(name)+'</button></div>':'');
}
App.siteSearch=function(v){SV.q=v;renderScreen();var i=document.querySelector('#screen input[type=search]');if(i){i.focus();i.setSelectionRange(v.length,v.length);}};
App.openBuilder=function(name){NAV.sites.push({builder:name});window.scrollTo(0,0);renderScreen(false);};
App.openSite=function(key,builder){
  if(TAB!=='sites')TAB='sites';
  NAV.sites=[{builder:builder},{builder:builder,key:key}];
  SV.tab=null;SV.mapId=null;SV.stage=null;SV.sel=null;SV.mine=false;MAPV.edit=false;MAPV.fit=true;
  try{localStorage.setItem('ea_lastSite',JSON.stringify({key:key,builder:builder}));}catch(e){}
  while(STACK.length)popSheet();
  window.scrollTo(0,0);renderScreen(false);
};
App.siteBack=function(){NAV.sites.pop();MAPV.edit=false;window.scrollTo(0,0);renderScreen(false);};
App.siteTab=function(t){SV.tab=t;SV.sel=null;MAPV.edit=false;renderScreen();};
App.siteMap=function(id){SV.mapId=id;SV.sel=null;MAPV.fit=true;renderScreen();};
App.siteStage=function(k){SV.stage=SV.stage===k?null:k;renderScreen();};

function siteScreen(site){
  var maps=site.maps.slice().sort(function(a,b){return (a._closed?1:0)-(b._closed?1:0)||String(a.name||'').localeCompare(String(b.name||''));});
  var map=maps.find(function(m){return m._id===SV.mapId;})||maps.find(function(m){return !m._closed;})||maps[0]||null;
  if(map)SV.mapId=map._id;
  var tabs=[];if(map){tabs.push(['map','Map']);tabs.push(['lots','Lots']);}
  tabs.push(['wos','Work orders']);tabs.push(['masters','Masters']);tabs.push(['files','Files']);
  var nOpen=siteFlagList(site).filter(function(x){return !x.f.resolved;}).length;tabs.push(['flags','Flags'+(nOpen?' ('+nOpen+')':'')]);
  if(!SV.tab||!tabs.some(function(t){return t[0]===SV.tab;}))SV.tab=tabs[0][0];
  var html='<button class="crumb" onclick="App.siteBack()">‹ '+h(site.builder)+'</button>'
    +'<div class="hd site-hd"><h1>'+h(site.site)+(map&&map._closed?' <span class="pill">closed</span>':'')+'</h1>'
    +'<button class="btn ghost mini" onclick="openNewWO(R('+reg({builder:site.builder,site:site.site})+'))">+ Work order</button></div>';
  if(maps.length>1)html+='<div class="chips small" style="margin-top:8px" role="group" aria-label="Site plan">'+maps.map(function(m){return '<button aria-pressed="'+(m._id===SV.mapId)+'" onclick="App.siteMap(\''+h(m._id)+'\')">'+h(m.name||'Plan')+(m._closed?' (closed)':'')+'</button>';}).join('')+'</div>';
  html+='<div class="seg" style="margin-top:10px" role="group" aria-label="Site section">'+tabs.map(function(t){return '<button aria-pressed="'+(SV.tab===t[0])+'" onclick="App.siteTab(\''+t[0]+'\')">'+t[1]+'</button>';}).join('')+'</div>';
  if(SV.tab!=='map'&&SV.tab!=='lots'){
    var ready=siteReady(site),readySum=ready.reduce(function(s,w){return s+woTotal(w);},0);
    if(ready.length)html+='<p class="s" style="margin-top:10px">'+pl(ready.length,'work order')+' ready to invoice, '+money0(readySum)+' before HST.</p>';
  }
  html+='<div class="blk" style="margin-top:12px">'+({map:siteMapTab,lots:siteLotsTab,wos:siteWOsTab,masters:siteMastersTab,files:siteFilesTab,flags:siteFlagsTab})[SV.tab](site,map)+'</div>';
  return html;
}
/* Lots assigned to the signed-in person (any task) on this map */
function myLotKeys(map){
  var me=lc(meName()),o={};if(!me)return o;
  (map.lots||[]).forEach(function(l){var k=smLotKey(map._id,l),ld=D.lotData[k];
    if(ld&&(ld.tasks||[]).some(function(t){return lc(t.assignedTo)===me&&t.status!=='complete';}))o[k]=true;});
  return o;
}
/* Coloured counts that filter the map and lot list; plus "My lots" for whoever has lots assigned */
function stageLegend(site,map){
  var byLot=mapWOs(map),lots=map.lots||[],cnt={},tied=0;STAGES.forEach(function(s){cnt[s.k]=0;});
  lots.forEach(function(l){cnt[lotStage(byLot,l,map)]++;if(lotProgress(byLot,l,map).tie)tied++;});
  var mine=Object.keys(myLotKeys(map)).length;
  var ready=siteReady(site),readySum=ready.reduce(function(s,w){return s+woTotal(w);},0);
  return '<div class="legend-chips" role="group" aria-label="Show lots by progress">'
    +STAGES.map(function(s){return '<button aria-pressed="'+(SV.stage===s.k)+'" onclick="App.siteStage(\''+s.k+'\')"><span class="sw" style="background:'+s.c+'"></span><b>'+cnt[s.k]+'</b> '+s.label.replace(' done','')+'</button>';}).join('')
    +(mine?'<button class="mine" aria-pressed="'+!!SV.mine+'" onclick="App.siteMine()"><span class="sw ring"></span><b>'+mine+'</b> My lots</button>':'')+'</div>'
    +'<p class="s site-sum">'+tied+' of '+lots.length+' lots tied in'+(ready.length?' · <button class="link" onclick="App.siteTab(\'wos\')">'+pl(ready.length,'work order')+' ready to invoice ('+money0(readySum)+')</button>':'')+'</p>';
}
App.siteMine=function(){SV.mine=!SV.mine;renderScreen();};

/* map tab: the viewer is mounted after render */
function siteMapTab(site,map){
  if(!map)return '';
  var admin=isAdm(),firstTime=false;try{firstTime=!localStorage.getItem('ea_maphint');}catch(e){}
  return '<div class="mapwrap big'+(MAPV.edit?' drawing':'')+'" id="mapMount" data-map="'+h(map._id)+'">'
    +(map.imageData?'':'<p class="empty">This site map has no image.</p>')
    +(MAPV.edit?'<div class="drawbar" id="drawBar">'+drawBarHTML()+'</div>'
      :'<form class="mapfind" onsubmit="event.preventDefault();App.findLot(this.q.value)"><input name="q" type="search" inputmode="numeric" enterkeyhint="go" placeholder="Find lot #" aria-label="Find a lot by number" autocomplete="off"></form>'
       +(firstTime?'<span class="maphint small" id="mapHint">Tap a lot for quick actions</span>':''))
    +'<div class="zoom"><button aria-label="Zoom in" onclick="mapZoom(1.5)">+</button><button aria-label="Zoom out" onclick="mapZoom(1/1.5)">−</button><button aria-label="Fit the whole plan" onclick="mapFit()">⤢</button></div>'
    +'<div class="maplegend">'+stageLegend(site,map).split('<p class="s site-sum">')[0]+'</div>'
    +'<div class="lotcard" id="lotCard" hidden></div></div>'
    +'<p class="s site-sum">'+stageLegend(site,map).split('<p class="s site-sum">')[1]
    +(admin?'<div class="strip" style="margin-top:12px"><button class="btn '+(MAPV.edit?'':'ghost ')+'mini" onclick="App.toggleEdit()">'+(MAPV.edit?'Done marking lots':'Mark lots')+'</button>'
      +(!map._closed?'<button class="btn ghost mini" onclick="App.closeSite(\''+h(map._id)+'\')">Close site</button>':'')
      +'<button class="btn ghost mini" onclick="App.uploadMap(R('+reg(site.builder)+'),R('+reg(site.site)+'))">Add another plan</button>'
      +'<button class="btn ghost mini" onclick="App.siteAddress(R('+reg(site.builder)+'),R('+reg(site.site)+'))">'+(typeof siteAddress==='function'&&siteAddress(siteKey(site.builder,site.site))?'Site address':'Add site address')+'</button></div>':'');
}
App.toggleEdit=function(){MAPV.edit=!MAPV.edit;MAPV.poly=[];MAPV.bld=[];MAPV.drafts=[];MAPV.reshape=null;SV.sel=null;renderScreen();};
function siteLotsTab(site,map){
  if(map)return stageLegend(site,map).replace('class="s site-sum"','class="s site-sum" style="margin-bottom:12px"')+siteLotsTabList(site,map);
  return siteLotsTabList(site,map);
}
function siteLotsTabList(site,map){
  var byLot=mapWOs(map),lots=sortLots(map.lots||[]);
  if(SV.stage)lots=lots.filter(function(l){return lotStage(byLot,l,map)===SV.stage;});
  if(SV.mine){var my=myLotKeys(map);lots=lots.filter(function(l){return my[smLotKey(map._id,l)];});}
  if(!lots.length)return '<div class="card"><p class="empty">'+(SV.mine?'No lots assigned to you here.':SV.stage?'No lots at this stage.':'No lots marked on this plan yet.')+'</p></div>';
  return '<div class="card">'+lots.map(function(l){
    var prog=lotProgress(byLot,l,map),st=stageOf(lotStage(byLot,l,map)),key=smLotKey(map._id,l),ld=D.lotData[key]||{};
    var tasks=fullTasks(ld.tasks),done=tasks.filter(function(t){return t.status==='complete'||prog.auto[t.id];}).length;
    var fl=(ld.flags||[]).filter(function(f){return !f.resolved;}).length;
    return '<div class="lrow"><button class="lmain" onclick="App.openLot(\''+h(map._id)+'\',\''+h(key)+'\')"><span class="top"><b>'+h(smJobLabel(l))+(isMasterLot(map,l)?' ★':'')+'</b>'+(fl?'<span class="pill bad">'+pl(fl,'flag')+'</span>':'')+'</span>'
      +'<span class="strip"><span class="pill"><span class="sw" style="background:'+st.c+'"></span>'+st.label+'</span>'+(l.model?'<span class="s">'+h(l.model)+'</span>':'')+(tasks.length?'<span class="s">'+done+'/'+tasks.length+' tasks</span>':'')+'</span></button><span class="chev">›</span></div>';
  }).join('')+'</div>';
}
function siteWOsTab(site){
  var wos=site.wos.slice().sort(function(a,b){return String(b._savedAt||b.date||'').localeCompare(String(a._savedAt||a.date||''));});
  if(!wos.length)return '<div class="card"><p class="empty">No work orders for this site yet.</p></div>';
  var groups=[['Edits waiting for approval',wos.filter(function(w){return w._pendingEdit;})],['Ready to invoice',wos.filter(function(w){return !w._pendingEdit&&w.status!=='invoiced';})],['Invoiced',wos.filter(function(w){return !w._pendingEdit&&w.status==='invoiced';})]];
  return groups.filter(function(g){return g[1].length;}).map(function(g){
    var list=g[0]==='Invoiced'?g[1].slice(0,40):g[1];
    return '<h3 style="margin:14px 0 8px">'+g[0]+' <span class="muted">('+g[1].length+')</span></h3><div class="card">'+list.map(woRow).join('')+'</div>'+(list.length<g[1].length?'<p class="s" style="margin-top:6px">Showing the 40 most recent.</p>':'');
  }).join('');
}
function siteMastersTab(site){
  if(!site.masters.length)return '<div class="card"><p class="empty">No masters saved for this site.</p></div>';
  var f=SV.mtype||'',list=site.masters.filter(function(m){var t=masterType(m);return !f||(f==='none'?!t:t&&t.key===f);});
  var count=function(k){return site.masters.filter(function(m){var t=masterType(m);return k==='none'?!t:t&&t.key===k;}).length;};
  var opts=[['','All'],['basement','Basement'],['rough','Rough-in'],['custom','Custom'],['none','No type']].filter(function(o){return !o[0]||count(o[0]);});
  return (opts.length>2?'<div class="chips" role="group" aria-label="Master type" style="margin-bottom:12px">'+opts.map(function(o){return '<button aria-pressed="'+(o[0]===f)+'" onclick="App.mtypeFilter(\''+o[0]+'\')">'+o[1]+(o[0]?' ('+count(o[0])+')':'')+'</button>';}).join('')+'</div>':'')
    +(list.length?'<div class="card">'+list.map(function(m){
    var mdl=masterModel(m),canShare=!isAdm()&&!m._shared&&m._owner===meUser(),canLabel=isAdm()||m._owner===meUser();
    return '<div class="lrow"><button class="lmain" onclick="editMasterTemplate(R('+reg(m)+'))"><span class="top"><b>'+h(m.label||masterKey(m))+'</b>'+masterTypePill(m)+'</span><span class="s">'+h([mdl?'Model '+mdl:'',masterLot(m)?'Lot '+masterLot(m):'',m._savedAt?'Saved '+fmtDate(m._savedAt):''].filter(Boolean).join(' · '))+'</span></button>'
      +(canLabel?'<button class="btn ghost mini" onclick="App.labelMaster(R('+reg(m)+'))">'+(masterType(m)?'Change type':'Set type')+'</button>':'')
      +'<button class="btn ghost mini" title="Download on Kirin Air\'s form" onclick="App.kirinPDF(R('+reg(m)+'))">Kirin PDF</button>'
      +(canShare?'<button class="btn ghost mini" onclick="App.shareDoc(\'saved_masters\',\''+h(masterKey(m))+'\',\'master\')">Share</button>':'')
      +(isAdm()?'<button class="btn ghost mini" aria-label="Remove master" onclick="App.removeMaster(\''+h(m.id||masterKey(m))+'\')">Remove</button>':'')+'</div>';
  }).join('')+'</div>':'<div class="card"><p class="empty">No masters of this type.</p></div>');
}
App.mtypeFilter=function(k){SV.mtype=k||'';changed();};
App.labelMaster=function(m){var t=masterType(m);push({type:'masterType',m:m,d:{key:t?t.key:'',custom:t&&t.key==='custom'?t.label:''}});};
SHEETS.masterType=function(e){
  var opt=function(k,l,s2){return '<button class="lrow choice" aria-pressed="'+(e.d.key===k)+'" onclick="curSheet().d.key=\''+k+'\';rerender()"><span class="lmain"><b>'+l+'</b>'+(s2?'<span class="s">'+s2+'</span>':'')+'</span><span class="chev">'+(e.d.key===k?'✓':'')+'</span></button>';};
  return {title:'Master type',sub:masterKey(e.m),body:'<div class="sec"><div class="card">'
    +opt('basement','Basement')+opt('rough','Rough-in')+opt('custom','Custom','Name it yourself')+opt('','No type')+'</div>'
    +(e.d.key==='custom'?'<div style="margin-top:12px">'+fld('Custom type name','custom','text','e.g. Garage, Addition')+'</div>':'')+'</div>',
    foot:'<button class="btn ghost" onclick="App.pop()">Cancel</button><button class="btn" onclick="App.saveMasterType()">Save</button>'};
};
App.saveMasterType=async function(){
  var e=curSheet(),m=e.m,k=e.d.key||'',label=k==='custom'?(String(e.d.custom||'').trim()||'Custom'):(MASTER_TYPES[k]||'');
  var inMasters=D.masters.indexOf(m)>=0,coll=inMasters?'saved_masters':'saved_measure';
  var id=m.id?String(m.id):String(masterKey(m)).replace(/[\/.]/g,'_');   // the record's real document id
  var upd={masterType:k,masterTypeLabel:label};
  var fd=m.snapshot&&m.snapshot._formData;
  if(fd&&fd.fields){upd['snapshot._formData.fields.fmtype']=k;upd['snapshot._formData.fields.fmtypec']=k==='custom'?label:'';}
  var ok=await save(function(){return DB.collection(coll).doc(id).update(upd);},k?'Labelled '+label:'Type cleared');
  if(ok){Object.assign(m,{masterType:k,masterTypeLabel:label});if(fd&&fd.fields){fd.fields.fmtype=k;fd.fields.fmtypec=k==='custom'?label:'';}popSheet();changed();}
};
function siteFilesTab(site){
  var docs=D.docs.filter(function(d){return d.builder===site.builder&&d.site===site.site;});
  var by={};docs.forEach(function(d){var l=d.lot||'General';(by[l]=by[l]||[]).push(d);});
  var keys=Object.keys(by).sort(function(a,b){return (parseInt(a)||0)-(parseInt(b)||0)||a.localeCompare(b);});
  var fctx=reg({builder:site.builder,site:site.site,lot:'',mapId:(site.maps&&site.maps.length===1)?site.maps[0]._id:''});
  return (isAdm()?'<div class="dropzone slim" role="button" tabindex="0" onclick="App.uploadDoc(R('+fctx+'))" onkeydown="if(event.key===\'Enter\')this.click()"'+dropAttrs('App.dropToLot(event,R('+fctx+'))')+'><b>Upload documents</b><span>Tap, or drag files here</span></div>':'')
    +(keys.length?keys.map(function(k){return '<h3 style="margin:12px 0 8px">'+(k==='General'?'Whole site':'Lot '+h(k))+'</h3><div class="card">'+by[k].map(docRow).join('')+'</div>';}).join(''):'<div class="card"><p class="empty">No heating plans, site maps or drawings uploaded yet.</p></div>');
}
function docRow(d){
  return '<div class="lrow"><a class="lmain" href="'+h(d.url)+'" target="_blank" rel="noopener"><b>'+h(d.label||d.fileName)+'</b><span class="s">'+h([d.type,fmtDate(d.uploadedAt),d.uploadedBy].filter(Boolean).join(' · '))+'</span></a>'
    +(isAdm()?'<button class="btn ghost mini" onclick="App.removeDoc(\''+h(d._id)+'\')">Remove</button>':'<span class="chev">↗</span>')+'</div>';
}
App.closeSite=async function(id){
  var ok=await ask('Close this site?','It moves out of Active sites. You can still find it under its builder.',[{label:'Cancel',value:false,style:'ghost'},{label:'Close site',value:true}]);if(!ok)return;
  if(await save(function(){return DB.collection('site_maps').doc(id).update({_closed:true,_closedAt:new Date().toISOString()});},'Site closed')){var m=D.maps.find(function(x){return x._id===id;});if(m)m._closed=true;changed();}
};
App.masterActions=function(x){push({type:'masterActions',m:x.m,k:x.k});};
SHEETS.masterActions=function(e){
  var m=e.m,t=masterType(m),ml=String(masterLot(m)).trim();
  return {title:(t?t.label:'Master')+' master',sub:[masterKey(m)||(ml?'Lot '+ml:''),m._savedAt?'Saved '+fmtDate(m._savedAt):''].filter(Boolean).join(' · '),
    body:'<div class="sec acts-list">'
      +'<button class="btn wide" onclick="App.pop();App.openMasterForLot(R('+reg(m)+'))">Open master</button>'
      +'<button class="btn ghost wide" onclick="App.pop();App.kirinPDF(R('+reg(m)+'),R('+reg(e.k)+'))">Download Kirin Air PDF</button>'
      +(isAdm()?'<button class="btn danger wide" onclick="App.pop();App.removeMaster(\''+h(m.id||masterKey(m))+'\')">Remove master</button>':'')+'</div>'};
};
App.docActions=function(d){push({type:'docActions',d:d});};
SHEETS.docActions=function(e){
  var d=e.d;
  return {title:d.label||d.fileName||'Document',sub:[d.type,fmtDate(d.uploadedAt),d.uploadedBy].filter(Boolean).join(' · '),
    body:'<div class="sec acts-list"><a class="btn wide" href="'+h(d.url)+'" target="_blank" rel="noopener">Open document</a>'
      +'<button class="btn danger wide" onclick="App.pop();App.removeDoc(\''+h(d._id)+'\')">Remove document</button></div>'};
};
App.removeMaster=async function(id){
  var ok=await ask('Remove this master?','It\'s marked deleted and stops appearing for everyone.',[{label:'Cancel',value:false,style:'ghost'},{label:'Remove',value:true,style:'danger'}]);if(!ok)return;
  await save(function(){return DB.collection('saved_masters').doc(String(id).replace(/[/.]/g,'_')).update({_deleted:true,_deletedAt:new Date().toISOString()});},'Master removed');
};
App.removeDoc=async function(id){
  var ok=await ask('Remove this document?','It moves to trash in the current portal.',[{label:'Cancel',value:false,style:'ghost'},{label:'Remove',value:true,style:'danger'}]);if(!ok)return;
  if(await save(function(){return DB.collection('site_docs').doc(id).update({_deleted:true,_deletedAt:new Date().toISOString()});},'Document removed')){await loadDocs();changed();}
};

/* ───────────────────────── map viewer ───────────────────────── */
function afterScreenRender(){
  var wrap=document.getElementById('mapMount');document.body.classList.toggle('on-map',!!wrap);if(!wrap)return;
  var map=D.maps.find(function(m){return m._id===wrap.dataset.map;});if(!map||!map.imageData)return;
  mountMap(wrap,map);
  if(SV.sel&&!MAPV.edit)renderLotCard(map);
}
var _mapCtx=null;
/* lot shapes: a lot is a box (x,y,w,h) or, when it sits on an angle, a free-form outline pts:[{x,y},...]
   (all 0-1 of the plan). The box is always kept as the outline's bounds so older screens still work. */
function lotPoly(l,dw,dh){
  if(!l||!Array.isArray(l.pts)||l.pts.length<3)return null;
  return l.pts.map(function(p){return [(+p.x||0)*dw,(+p.y||0)*dh];});
}
function polyInfo(P){
  var a=0,cx=0,cy=0;
  for(var i=0;i<P.length;i++){var p=P[i],q=P[(i+1)%P.length],c=p[0]*q[1]-q[0]*p[1];a+=c;cx+=(p[0]+q[0])*c;cy+=(p[1]+q[1])*c;}
  a/=2;
  if(Math.abs(a)<1e-6){cx=0;cy=0;P.forEach(function(p){cx+=p[0];cy+=p[1];});return {cx:cx/P.length,cy:cy/P.length,area:0};}
  return {cx:cx/(6*a),cy:cy/(6*a),area:Math.abs(a)};
}
function ptsAttr(P){return P.map(function(p){return (+p[0]).toFixed(1)+','+(+p[1]).toFixed(1);}).join(' ');}
// the shape element for a lot, as an SVG rect or polygon with the given attributes
function lotShapeSVG(l,dw,dh,attrs,inset){
  var P=lotPoly(l,dw,dh);
  if(P){
    if(inset){var c=polyInfo(P),sz=Math.sqrt(c.area)||1,k=Math.max(0,1-inset*2/sz);P=P.map(function(p){return [c.cx+(p[0]-c.cx)*k,c.cy+(p[1]-c.cy)*k];});}
    return '<polygon points="'+ptsAttr(P)+'" stroke-linejoin="round" '+attrs+'>';
  }
  var x=l.x*dw,y=l.y*dh,w=l.w*dw,hh=l.h*dh;inset=inset||0;
  return '<rect x="'+(x+inset)+'" y="'+(y+inset)+'" width="'+Math.max(0,w-2*inset)+'" height="'+Math.max(0,hh-2*inset)+'" rx="2" '+attrs+'>';
}
function closeTag(l){return lotPoly(l,1,1)?'</polygon>':'</rect>';}
// where the label, star and flag go on a lot, and how big
function lotLabelBox(l,dw,dh){
  var P=lotPoly(l,dw,dh);
  if(P){var c=polyInfo(P),s=Math.sqrt(c.area)*0.8;return {cx:c.cx,cy:c.cy,w:s,h:s};}
  return {cx:(l.x+l.w/2)*dw,cy:(l.y+l.h/2)*dh,w:l.w*dw,h:l.h*dh};
}
// the outline being drawn corner by corner (stage pixels)
function drawPolySVG(){
  var P=MAPV.poly||[];if(!P.length)return '';
  var z=MAPV.z||1,r=Math.max(1.5,6/z),sw=Math.max(0.6,2.2/z);
  var out='<polyline points="'+ptsAttr(P.map(function(p){return [p.x,p.y];}))+'" fill="'+(P.length>=3?'rgba(34,197,94,0.18)':'none')+'" stroke="#16a34a" stroke-width="'+sw+'" stroke-dasharray="'+(5/z)+' '+(3/z)+'"/>';
  if(P.length>=3)out+='<line x1="'+P[P.length-1].x+'" y1="'+P[P.length-1].y+'" x2="'+P[0].x+'" y2="'+P[0].y+'" stroke="#16a34a" stroke-width="'+sw*0.6+'" stroke-dasharray="'+(2/z)+' '+(3/z)+'" opacity="0.7"/>';
  P.forEach(function(p,i){out+='<circle cx="'+p.x+'" cy="'+p.y+'" r="'+(i===0&&P.length>=3?r*1.6:r)+'" fill="'+(i===0?'#16a34a':'#fff')+'" stroke="#16a34a" stroke-width="'+sw+'"/>';});
  return out;
}
function refreshDrawUI(){
  var g=document.getElementById('drawG');if(g)g.innerHTML=drawPolySVG()+(typeof bldOverlaySVG==='function'?bldOverlaySVG():'');
  var b=document.getElementById('drawBar');if(b)b.innerHTML=drawBarHTML();
}
function drawBarHTML(){
  var n=(MAPV.poly||[]).length,sh=MAPV.shape,corners=sh==='corners',bld=sh==='building'&&!MAPV.reshape,nb=(MAPV.bld||[]).length;
  var lot=MAPV.reshape&&_mapCtx?findLot(_mapCtx.map._id,MAPV.reshape):null;
  var what=lot?'Redrawing '+h(smJobLabel(lot.lot))+'. ':'';
  var dr=MAPV.drafts||[],nd=dr.reduce(function(s,d){return s+d.front.length+d.back.length;},0);
  if(nd)return '<span class="drawtip"><b>'+pl(nd,'lot')+' found</b> in '+pl(dr.length,'building')+'. Tap an orange building to fix or remove it.</span>'
    +'<button class="btn ghost mini" onclick="App.clearDrafts()">Discard</button><button class="btn mini" onclick="App.saveDrafts()">Save all</button>';
  var tip=bld?bldTip():corners?(n===0?'Tap each corner of the lot.':n<3?'Keep tapping corners ('+n+' so far).':'Tap the first corner (big dot) or Finish.')
    :'Drag a box over the lot.'+(MAPV.reshape?'':' Tap a lot to edit it.');
  var opt=function(k,label){return '<button class="'+(sh===k?'on':'')+'" aria-pressed="'+(sh===k)+'" onclick="App.lotShape(\''+k+'\')">'+label+'</button>';};
  return '<div class="seg" role="group" aria-label="Lot shape">'+opt('box','Box')+opt('corners','Corners')+(MAPV.reshape?'':opt('building','Building'))+'</div>'
    +'<span class="drawtip">'+what+(MAPV.detecting?'Reading the plan… this takes up to a minute.':tip)+'</span>'
    +(n?'<button class="btn ghost mini" onclick="App.polyUndo()">Undo</button>':'')
    +(n>=3?'<button class="btn mini" onclick="App.polyFinish()">Finish</button>':'')
    +(nb?'<button class="btn ghost mini" onclick="MAPV.bld.pop();refreshDrawUI()">Undo</button>':'')
    +(n||MAPV.reshape?'<button class="btn ghost mini" onclick="App.polyCancel()">Cancel</button>':'')
    +(isAdm()&&!MAPV.reshape&&!n&&!nb?'<button class="btn ghost mini" onclick="App.aiDetectLots()"'+(MAPV.detecting?' disabled':'')+'>'+(MAPV.detecting?'Reading…':'Auto-detect (AI)')+'</button>':'');
}
App.lotShape=function(s){MAPV.shape=s==='corners'||s==='building'?s:'box';MAPV.poly=[];MAPV.bld=[];try{localStorage.setItem('ea_lotshape',MAPV.shape);}catch(e){}refreshDrawUI();};
App.polyUndo=function(){MAPV.poly.pop();refreshDrawUI();};
App.polyCancel=function(){MAPV.poly=[];var was=MAPV.reshape;MAPV.reshape=null;refreshDrawUI();if(was&&_mapCtx){App.openLot(_mapCtx.map._id,was);}};
App.polyFinish=function(){
  var c=_mapCtx,P=MAPV.poly||[];if(!c||P.length<3)return;
  var cl=function(v){return Math.round(Math.max(0,Math.min(1,v))*100000)/100000;};
  var pts=P.map(function(p){return {x:cl(p.x/c.dw),y:cl(p.y/c.dh)};});
  var xs=pts.map(function(p){return p.x;}),ys=pts.map(function(p){return p.y;});
  var x0=Math.min.apply(null,xs),y0=Math.min.apply(null,ys),x1=Math.max.apply(null,xs),y1=Math.max.apply(null,ys);
  if((x1-x0)*c.dw*MAPV.z<8||(y1-y0)*c.dh*MAPV.z<8)return showToast('That shape is too small. Zoom in and tap the corners again.',true);
  MAPV.poly=[];refreshDrawUI();
  placeLotShape(c.map,{x:x0,y:y0,w:x1-x0,h:y1-y0,pts:pts});
};
// a drawn shape either becomes a new lot or replaces the border of the lot being redrawn
async function placeLotShape(map,shape){
  if(!MAPV.reshape)return App.newLot(map._id,shape);
  var key=MAPV.reshape,f=findLot(map._id,key);MAPV.reshape=null;
  if(!f){refreshDrawUI();return;}
  var nl=Object.assign({},f.lot,{x:shape.x,y:shape.y,w:shape.w,h:shape.h});
  if(shape.pts)nl.pts=shape.pts;else delete nl.pts;
  var lots=f.map.lots.slice();lots[f.i]=nl;
  if(await save(function(){return DB.collection('site_maps').doc(f.map._id).update({lots:lots,_updatedAt:new Date().toISOString()});},'Lot border saved')){f.map.lots=lots;}
  renderScreen();
}
App.reshapeLot=function(){
  var c=lotCtx();if(!c)return;var key=c.e.key;
  popSheet(STACK.length);
  MAPV.edit=true;MAPV.reshape=key;MAPV.poly=[];MAPV.bld=[];if(MAPV.shape!=='corners'){MAPV.shape='corners';}
  SV.sel=null;renderScreen();
  // zoom to the lot being redrawn
  var m=_mapCtx,l=c.lot;if(m){var z=Math.max(MAPV.z,Math.min(6,140/Math.max(1,l.w*m.dw)));MAPV.z=z;MAPV.x=m.wrap.clientWidth/2-(l.x+l.w/2)*m.dw*z;MAPV.y=m.wrap.clientHeight/2-(l.y+l.h/2)*m.dh*z;applyMapTransform();}
};
function mountMap(wrap,map){
  var W=map.imageWidth||1200,H=map.imageHeight||800;
  var cw=wrap.clientWidth||600;
  if(wrap.classList.contains('big')){
    // fill the screen from the top of the map to just above the tab bar, so the plan is the page
    var top=wrap.getBoundingClientRect().top+window.scrollY,nav=window.innerWidth>=1100?0:(document.getElementById('tabs')||{}).offsetHeight||0;  // the side bar on desktop takes no height
    var avail=window.innerHeight-Math.min(top,window.innerHeight*0.45)-nav-16;
    wrap.style.height=Math.round(Math.max(320,Math.min(avail,window.innerWidth>=900?Math.max(520,window.innerHeight*0.78):9999)))+'px';
  }else wrap.style.height=Math.max(240,Math.min(Math.round(cw*H/W)+2,Math.round(window.innerHeight*0.64)))+'px';
  var ch=wrap.clientHeight||400;
  var s0=Math.min(cw/W,ch/H);var dw=Math.round(W*s0),dh=Math.round(H*s0);
  if(MAPV.mapId!==map._id){MAPV.mapId=map._id;MAPV.fit=true;}
  if(MAPV.fit){
    MAPV.z=1;MAPV.x=Math.round((cw-dw)/2);MAPV.y=Math.round((ch-dh)/2);
    var L=map.lots||[];
    if(L.length&&MAPV.fit!=='all'&&!MAPV.edit){   // frame the marked lots, with a margin
      var x0=Math.min.apply(null,L.map(function(l){return l.x;})),y0=Math.min.apply(null,L.map(function(l){return l.y;}));
      var x1=Math.max.apply(null,L.map(function(l){return l.x+l.w;})),y1=Math.max.apply(null,L.map(function(l){return l.y+l.h;}));
      var bw=(x1-x0)*dw,bh=(y1-y0)*dh,pad=0.86,bottomRoom=wrap.classList.contains('big')?70:0;
      var z=Math.max(1,Math.min(6,Math.min(cw*pad/bw,(ch-bottomRoom-60)*pad/bh)));
      // on a phone, zoom in until lot numbers are readable (typical lot about 34px wide), then centre on
      // the lots assigned to you if you have any, otherwise on all the lots
      var ws=L.map(function(l){return l.w*dw;}).sort(function(a,b){return a-b;}),med=ws[Math.floor(ws.length/2)]||1;
      var cx=(x0+x1)/2,cy=(y0+y1)/2,my=myLotKeys(map),ml=L.filter(function(l){return my[smLotKey(map._id,l)];});
      if(med*z<34){
        z=Math.min(4,34/med);
        if(ml.length){cx=ml.reduce(function(a,l){return a+l.x+l.w/2;},0)/ml.length;cy=ml.reduce(function(a,l){return a+l.y+l.h/2;},0)/ml.length;}
      }
      MAPV.z=z;MAPV.x=cw/2-cx*dw*z;MAPV.y=(ch-bottomRoom+50)/2-cy*dh*z;
    }
    MAPV.fit=false;
  }
  var byLot=mapWOs(map);
  var stage=document.createElement('div');stage.className='mapstage';stage.style.width=dw+'px';stage.style.height=dh+'px';
  var mine=myLotKeys(map);
  var rects=(map.lots||[]).map(function(l,i){
    var key=smLotKey(map._id,l),st=lotStage(byLot,l,map),ms=isMasterLot(map,l),my=!!mine[key],sel=SV.sel===key&&!MAPV.edit;
    var dim=(SV.stage&&st!==SV.stage)||(SV.mine&&!my);
    var c=MAPV.edit?{fill:'rgba(59,130,246,0.3)',stroke:'#2563eb'}:stageOf(st);   // the master lot keeps its progress colour and gets a gold outline and star
    var ld=D.lotData[key]||{},flags=(ld.flags||[]).filter(function(f){return !f.resolved;}).length;
    var lb=lotLabelBox(l,dw,dh),poly=!!lotPoly(l,1,1),w=lb.w,hh=lb.h,fs=Math.max(6,Math.min(14,Math.min(w,hh)*0.38));
    var x=poly?lb.cx-w/2:l.x*dw,y=poly?lb.cy-hh/2:l.y*dh;   // for an outline, badges sit on a box centred in the lot
    var label=String(l.num==null?'':l.num)+(l.unit?'-'+l.unit:'');
    var resh=MAPV.reshape===key;
    var out=lotShapeSVG(l,dw,dh,'class="lot'+(sel?' sel':'')+'" data-i="'+i+'" fill="'+(resh?'rgba(250,204,21,0.35)':c.fill)+'" stroke="'+(resh?'#ca8a04':sel?'#111827':ms&&!MAPV.edit?MASTER_FILL.stroke:c.stroke)+'" stroke-width="'+(sel?3.5:ms&&!MAPV.edit?3:2)+'" opacity="'+(dim?0.18:1)+'"')+'<title>'+h(smJobLabel(l)+' · '+stageOf(st).label)+'</title>'+closeTag(l);
    if(my&&!MAPV.edit)out+=lotShapeSVG(l,dw,dh,'fill="none" stroke="#111827" stroke-width="1.1" stroke-dasharray="3 2" opacity="'+(dim?0.18:1)+'" pointer-events="none"',2.5)+closeTag(l);
    if(w>=10&&hh>=9&&label)out+='<text class="lotnum" x="'+lb.cx+'" y="'+lb.cy+'" font-size="'+fs+'" opacity="'+(dim?0.35:1)+'" pointer-events="none">'+h(label)+'</text>';
    if(ms&&w>14&&hh>10)out+='<text x="'+(x+w-3)+'" y="'+(y+10)+'" text-anchor="end" font-size="'+Math.min(10,hh*0.3)+'" font-weight="900" fill="#fde047" stroke="#713f12" stroke-width="0.6" pointer-events="none">★</text>';
    if(flags&&!MAPV.edit){var r=Math.max(3.5,Math.min(6,Math.min(w,hh)*0.16));out+='<g pointer-events="none" opacity="'+(dim?0.35:1)+'"><circle cx="'+(x+r+1)+'" cy="'+(y+r+1)+'" r="'+r+'" fill="#dc2626" stroke="#fff" stroke-width="1.2"/><text x="'+(x+r+1)+'" y="'+(y+r+1)+'" font-size="'+(r*1.5)+'" class="flagmark">!</text></g>';}
    return out;
  }).join('');
  stage.innerHTML='<img src="'+map.imageData+'" alt="Site plan for '+h(map.name||map.site||'')+'" width="'+dw+'" height="'+dh+'" draggable="false">'
    +'<svg width="'+dw+'" height="'+dh+'" viewBox="0 0 '+dw+' '+dh+'"><g id="lotsG">'+rects+'</g><rect id="drawRect" x="0" y="0" width="0" height="0" fill="rgba(34,197,94,0.15)" stroke="#16a34a" stroke-width="2" stroke-dasharray="5 3" display="none"/><g id="drawG" pointer-events="none">'+(MAPV.edit?drawPolySVG()+(typeof bldOverlaySVG==='function'?bldOverlaySVG():''):'')+'</g></svg>';
  wrap.insertBefore(stage,wrap.firstChild);
  _mapCtx={wrap:wrap,stage:stage,map:map,dw:dw,dh:dh};
  applyMapTransform();
  bindMapGestures(wrap);
}
function applyMapTransform(){if(!_mapCtx)return;_mapCtx.stage.style.transform='translate('+MAPV.x+'px,'+MAPV.y+'px) scale('+MAPV.z+')';if(MAPV.edit&&((MAPV.poly&&MAPV.poly.length)||(MAPV.bld&&MAPV.bld.length)||(MAPV.drafts&&MAPV.drafts.length))){var g=document.getElementById('drawG');if(g)g.innerHTML=drawPolySVG()+bldOverlaySVG();}}
function mapZoom(f,cx,cy){
  if(!_mapCtx)return;var r=_mapCtx.wrap.getBoundingClientRect();
  if(cx==null){cx=r.width/2;cy=r.height/2;}
  var nz=Math.max(0.5,Math.min(8,MAPV.z*f));
  MAPV.x=cx-(cx-MAPV.x)*(nz/MAPV.z);MAPV.y=cy-(cy-MAPV.y)*(nz/MAPV.z);MAPV.z=nz;applyMapTransform();
}
function mapFit(){MAPV.fit=(MAPV._lastFit==='lots')?'all':true;MAPV._lastFit=MAPV.fit===true?'lots':'all';renderScreen();}
function bindMapGestures(wrap){
  if(wrap._bound)return;wrap._bound=true;
  var pts={},start=null,pinch=null,moved=false,draw=null;
  function local(ev){var r=wrap.getBoundingClientRect();return {x:ev.clientX-r.left,y:ev.clientY-r.top};}
  function toStage(p){return {x:(p.x-MAPV.x)/MAPV.z,y:(p.y-MAPV.y)/MAPV.z};}
  wrap.addEventListener('pointerdown',function(ev){
    if(ev.target.closest('.zoom'))return;
    if(ev.target.closest('.lotcard')||ev.target.closest('.mapfind')||ev.target.closest('.maplegend button')||ev.target.closest('.drawbar'))return;
    var hint=document.getElementById('mapHint');if(hint){hint.remove();try{localStorage.setItem('ea_maphint','1');}catch(e){}}
    wrap.setPointerCapture(ev.pointerId);pts[ev.pointerId]=local(ev);
    var ids=Object.keys(pts);moved=false;
    if(ids.length===1){
      start={p:pts[ev.pointerId],x:MAPV.x,y:MAPV.y,target:ev.target};
      if(MAPV.edit&&MAPV.shape==='box'&&!(MAPV.drafts&&MAPV.drafts.length)&&(MAPV.reshape||!ev.target.closest('.lot'))){var sp=toStage(pts[ev.pointerId]);draw={x0:sp.x,y0:sp.y,x1:sp.x,y1:sp.y};}
    }else if(ids.length===2){
      draw=null;var a=pts[ids[0]],b=pts[ids[1]];
      pinch={d:Math.hypot(a.x-b.x,a.y-b.y),z:MAPV.z,mx:(a.x+b.x)/2,my:(a.y+b.y)/2,x:MAPV.x,y:MAPV.y};
    }
  });
  wrap.addEventListener('pointermove',function(ev){
    if(!pts[ev.pointerId])return;pts[ev.pointerId]=local(ev);
    var ids=Object.keys(pts);
    if(ids.length===2&&pinch){
      var a=pts[ids[0]],b=pts[ids[1]],d=Math.hypot(a.x-b.x,a.y-b.y);
      var nz=Math.max(0.5,Math.min(8,pinch.z*d/pinch.d)),mx=(a.x+b.x)/2,my=(a.y+b.y)/2;
      MAPV.x=mx-(pinch.mx-pinch.x)*(nz/pinch.z);MAPV.y=my-(pinch.my-pinch.y)*(nz/pinch.z);MAPV.z=nz;moved=true;applyMapTransform();return;
    }
    if(ids.length===1&&start){
      var p=pts[ids[0]],dx=p.x-start.p.x,dy=p.y-start.p.y;
      if(Math.abs(dx)+Math.abs(dy)>6)moved=true;
      if(draw){var sp=toStage(p);draw.x1=sp.x;draw.y1=sp.y;var r=document.getElementById('drawRect');if(r){r.setAttribute('display','');r.setAttribute('x',Math.min(draw.x0,draw.x1));r.setAttribute('y',Math.min(draw.y0,draw.y1));r.setAttribute('width',Math.abs(draw.x1-draw.x0));r.setAttribute('height',Math.abs(draw.y1-draw.y0));}return;}
      if(moved){MAPV.x=start.x+dx;MAPV.y=start.y+dy;applyMapTransform();}
    }
  });
  function end(ev){
    var had=!!pts[ev.pointerId];delete pts[ev.pointerId];
    if(Object.keys(pts).length===0){
      if(had&&draw&&moved&&_mapCtx){
        var w=Math.abs(draw.x1-draw.x0),hh=Math.abs(draw.y1-draw.y0);
        var r=document.getElementById('drawRect');if(r)r.setAttribute('display','none');
        if(w*MAPV.z>=8&&hh*MAPV.z>=8){
          var c=_mapCtx;placeLotShape(c.map,{x:Math.max(0,Math.min(draw.x0,draw.x1))/c.dw,y:Math.max(0,Math.min(draw.y0,draw.y1))/c.dh,w:w/c.dw,h:hh/c.dh});
        }
      }else if(had&&!moved&&start&&start.target&&start.target.closest){
        var rect=start.target.closest('.lot'),dft=start.target.closest('[data-draft]');
        if(MAPV.edit&&dft&&_mapCtx){App.editDraft(+dft.getAttribute('data-draft'));}
        else if(MAPV.edit&&MAPV.shape==='building'&&!MAPV.reshape&&_mapCtx&&!(MAPV.drafts&&MAPV.drafts.length)){var bp=toStage(start.p);bldTap({x:Math.max(0,Math.min(_mapCtx.dw,bp.x)),y:Math.max(0,Math.min(_mapCtx.dh,bp.y))});}
        else if(MAPV.edit&&MAPV.shape==='corners'&&_mapCtx&&(MAPV.reshape||MAPV.poly.length||!rect)){
          // corner mode: each tap adds a corner; tapping the first corner again closes the shape
          var sp=toStage(start.p),P=MAPV.poly;
          if(P.length>=3&&Math.hypot(sp.x-P[0].x,sp.y-P[0].y)*MAPV.z<16)App.polyFinish();
          else{P.push({x:Math.max(0,Math.min(_mapCtx.dw,sp.x)),y:Math.max(0,Math.min(_mapCtx.dh,sp.y))});refreshDrawUI();}
        }
        else if(rect&&_mapCtx){var lot=(_mapCtx.map.lots||[])[+rect.dataset.i];if(lot){if(MAPV.edit)App.openLot(_mapCtx.map._id,smLotKey(_mapCtx.map._id,lot));else App.selLot(smLotKey(_mapCtx.map._id,lot));}}
        else if(!rect&&SV.sel&&!MAPV.edit)App.selLot(null);
      }
      start=null;pinch=null;draw=null;
    }else if(Object.keys(pts).length===1){var id=Object.keys(pts)[0];start={p:pts[id],x:MAPV.x,y:MAPV.y,target:null};pinch=null;moved=true;}
  }
  wrap.addEventListener('pointerup',end);wrap.addEventListener('pointercancel',end);
  wrap.addEventListener('wheel',function(ev){if(ev.target.closest('.lotcard'))return;ev.preventDefault();var p=local(ev);mapZoom(ev.deltaY<0?1.15:1/1.15,p.x,p.y);},{passive:false});
}
window.addEventListener('resize',function(){if(document.getElementById('mapMount')){MAPV.fit=true;renderScreen();}});

/* ───────────────────────── quick lot card (tap a lot on the map) ───────────────────────── */
App.selLot=function(key){
  SV.sel=key||null;
  if(!_mapCtx)return renderScreen();
  // redraw just the lot outlines so the selected one stands out, then the card
  var map=_mapCtx.map;_mapCtx.stage.remove();_mapCtx=null;
  var wrap=document.getElementById('mapMount');if(wrap){mountMap(wrap,map);renderLotCard(map);}
};
function lotNextStep(p){
  if(!p.measure)return {act:'measure',label:'Start measure sheet'};
  if(!p.rough)return {act:'wo:rough',label:'Rough-in work order'};
  if(!p.bsmt)return {act:'wo:bsmt',label:'Basement work order'};
  return null;
}
function renderLotCard(map){
  var el=document.getElementById('lotCard');if(!el)return;
  var f=SV.sel&&findLot(map._id,SV.sel);
  var wrapEl=document.getElementById('mapMount');if(wrapEl)wrapEl.classList.toggle('carded',!!f);
  if(!f){el.hidden=true;el.innerHTML='';return;}
  var lot=f.lot,byLot=mapWOs(map),p=lotProgress(byLot,lot,map),st=stageOf(lotStage(byLot,lot,map));
  var ld=D.lotData[SV.sel]||{},flags=(ld.flags||[]).filter(function(x){return !x.resolved;});
  var step=function(done,label,why){return '<span class="step'+(done?' done':'')+'" title="'+h(why||'')+'"><i>'+(done?'✓':'')+'</i>'+label+'</span>';};
  var next=lotNextStep(p),wos=lotWOsFrom(byLot,lot).filter(function(w){return !w._pendingEdit;});
  el.innerHTML='<div class="lc-top"><div class="lc-title"><span class="sw" style="background:'+st.c+'"></span><b>'+h(smJobLabel(lot))+'</b>'+(lot.model?'<span class="s">'+h(lot.model)+'</span>':'')+'</div>'
      +'<button class="lc-x" aria-label="Close" onclick="App.selLot(null)">×</button></div>'
    +'<div class="lc-steps">'+step(p.measure,'Measure',p.auto.measure)+step(p.rough,'Rough-in',p.auto.rough_in)+step(p.bsmt,'Basement',p.auto.basement)+step(p.tie,'Tie-in',p.auto.tie_ins)+'</div>'
    +(flags.length?'<button class="lc-flag" onclick="App.lotAct(\'open\')">⚑ '+h(flags[0].text||'Open flag')+(flags.length>1?' (+'+(flags.length-1)+' more)':'')+'</button>':'')
    +(next?'<button class="btn wide" onclick="App.lotAct(\''+next.act+'\')">'+h(next.label)+'</button>':'<p class="s lc-done">All main steps are done on this lot.</p>')
    +'<div class="lc-acts">'
      +(next&&next.act!=='wo:rough'&&next.act!=='wo:bsmt'||!next?'<button onclick="App.lotAct(\'wo\')">Work order</button>':'')
      +'<button onclick="App.lotAct(\'flag\')">Add flag</button>'
      +(isAdm()?'<button onclick="App.lotAct(\'upload\')">Upload</button>':'')
      +'<button onclick="App.lotAct(\'open\')">Lot details ›</button></div>';
  el.hidden=false;
}
App.lotAct=function(act){
  var map=_mapCtx&&_mapCtx.map||D.maps.find(function(m){return m._id===SV.mapId;});var f=map&&SV.sel&&findLot(map._id,SV.sel);if(!f)return;
  var lot=f.lot,key=SV.sel;
  if(act==='open')return App.openLot(map._id,key);
  if(act==='wo')return openNewWOForLot(map,lot);
  if(act.indexOf('wo:')===0)return openNewWOForLot(map,lot,act.slice(3));
  if(act==='measure')return openMeasureForLot(map,lot);
  if(act==='flag')return push({type:'addFlag',key:key,d:{type:'unfinished',text:'',materials:''}});
  if(act==='upload')return App.uploadDoc({builder:map.builder||'',site:map.site||'',lot:String(lot.num||''),mapId:map._id});
};
/* Find a lot by number ("24", "3-24" for block 3 lot 24, "24-2" for unit 2) and zoom to it */
App.findLot=function(q){
  q=String(q||'').trim().toLowerCase().replace(/^lot\s*/,'');if(!q||!_mapCtx)return;
  var map=_mapCtx.map,lots=map.lots||[];
  var norm=function(v){return String(v==null?'':v).trim().toLowerCase();};
  var hits=lots.filter(function(l){return norm(l.num)===q;});
  if(!hits.length){var m=q.match(/^([a-z0-9]+)\s*[-\s]\s*([a-z0-9]+)$/);if(m)hits=lots.filter(function(l){return (norm(l.block)===m[1]&&norm(l.num)===m[2])||(norm(l.num)===m[1]&&norm(l.unit)===m[2]);});}
  if(!hits.length){showToast('No lot '+q+' on this plan.',true);return;}
  var l=hits[0],c=_mapCtx,cw=c.wrap.clientWidth,ch=c.wrap.clientHeight;
  var z=Math.max(MAPV.z,Math.min(5,60/(l.w*c.dw)));   // zoom in until the lot is about 60px wide (never zooms out)
  MAPV.z=z;MAPV.x=cw/2-(l.x+l.w/2)*c.dw*z;MAPV.y=ch*0.38-(l.y+l.h/2)*c.dh*z;
  if(hits.length>1)showToast(hits.length+' lots numbered '+q+'. Showing '+smJobLabel(l)+'. Type block-lot, like 3-'+q+'.');
  var inp=document.querySelector('.mapfind input');if(inp)inp.blur();
  App.selLot(smLotKey(map._id,l));
};

/* ───────────────────────── mark a new lot (admin) ───────────────────────── */
App.newLot=function(mapId,rect){push({type:'newLot',mapId:mapId,rect:rect,d:{block:'',num:'',unit:'',model:''}});};
function modelOptions(map){
  var s=new Set();allMasters().forEach(function(m){var x=masterModel(m);if(x)s.add(x);});
  D.wos.forEach(function(w){var x=woSnap(w).fm||woSnap(w).fmodel||w.model;if(x)s.add(x);});
  if(map)(map.lots||[]).forEach(function(l){if(l.model)s.add(l.model);});
  return '<datalist id="modelList">'+Array.from(s).sort().map(function(m){return '<option value="'+h(m)+'">';}).join('')+'</datalist>';
}
SHEETS.newLot=function(e){
  var map=D.maps.find(function(m){return m._id===e.mapId;});
  return {title:'New lot',body:'<div class="sec"><p class="s">Block, lot and unit together make the lot\'s label. Fill in any of them. The model links the lot to matching masters and work orders.</p>'
    +'<div class="three">'+fld('Block #','block')+fld('Lot #','num')+fld('Unit #','unit')+'</div>'
    +'<label class="field">Model<input list="modelList" value="'+h(e.d.model)+'" oninput="App.setD(\'model\',this.value)" placeholder="e.g. Bungalow 1200"></label>'+modelOptions(map)+'</div>',
    foot:'<button class="btn ghost" onclick="App.pop()">Cancel</button><button class="btn" onclick="App.saveNewLot()">Add lot</button>'};
};
App.saveNewLot=async function(){
  var e=curSheet(),d=e.d,block=String(d.block||'').trim(),num=String(d.num||'').trim(),unit=String(d.unit||'').trim(),model=String(d.model||'').trim();
  if(!block&&!num&&!unit)return rerender('Fill in a block, lot or unit number.');
  var map=D.maps.find(function(m){return m._id===e.mapId;});if(!map)return;
  var lot={x:e.rect.x,y:e.rect.y,w:e.rect.w,h:e.rect.h};if(e.rect.pts)lot.pts=e.rect.pts;if(block)lot.block=block;lot.num=num||'';if(unit)lot.unit=unit;if(model)lot.model=model;
  var lots=(map.lots||[]).concat([lot]);
  if(await save(function(){return DB.collection('site_maps').doc(map._id).update({lots:lots,_updatedAt:new Date().toISOString()});},'Lot added')){map.lots=lots;popSheet();}
};

/* ───────────────────────── lot sheet ───────────────────────── */
function findLot(mapId,key){
  var map=D.maps.find(function(m){return m._id===mapId;});if(!map)return null;
  var i=(map.lots||[]).findIndex(function(l){return smLotKey(map._id,l)===key;});
  return i<0?null:{map:map,lot:map.lots[i],i:i};
}
App.openLot=function(mapId,key){push({type:'lot',mapId:mapId,key:key,live:true});};
App.openLotByKey=function(key){var hit=lotIndex()[key];if(!hit){showToast('That lot is no longer on a site map.',true);return;}App.openLot(hit.map._id,key);};
function modelMastersFor(model){if(!model)return [];return allMasters().filter(function(m){return lc(masterModel(m))===lc(model);});}
SHEETS.lot=function(e){
  var f=findLot(e.mapId,e.key);
  if(!f)return {title:'Lot',body:'<div class="sec"><p class="empty">This lot was removed from the map.</p></div>'};
  var map=f.map,lot=f.lot,admin=isAdm(),byLot=mapWOs(map),wos=lotWOsFrom(byLot,lot);
  var ld=D.lotData[e.key]||{},flags=(ld.flags||[]).filter(function(x){return !x.resolved;});
  var tasks=fullTasks(ld.tasks);
  var s0=wos[0]?woSnap(wos[0]):{};
  var builder=map.builder||s0.fb||s0.fbuilder||map.name||'',site=map.site||s0.fp||s0.fsite||'';
  var model=lot.model||s0.fm||s0.fmodel||'';
  var prog=lotProgress(byLot,lot,map),st=stageOf(lotStage(byLot,lot,map));
  var masters=modelMastersFor(model).filter(canSee);
  var mm=model?D.modelMasters[smModelMasterKey(model)]:null,isMaster=!!(mm&&mm.masterLotKey===e.key);
  // templates from the model's master lot (same rules as the current portal)
  var tplWOs=[],tplDocs=[];
  if(mm&&mm.masterLotKey&&!isMaster){
    var allSite=[];Object.values(byLot).forEach(function(a){allSite=allSite.concat(a);});
    if(mm.masterWOIds&&mm.masterWOIds.length){var ids=new Set(mm.masterWOIds);tplWOs=D.wos.filter(function(w){return ids.has(w._id)&&!w._deleted;});}
    else{var mLot=map.lots.find(function(l){return smLotKey(map._id,l)===mm.masterLotKey;});var mNum=String(mm.masterLotNum||(mLot&&mLot.num)||'').trim();if(mNum)tplWOs=allSite.filter(function(w){return woLot(w)===mNum;});}
    var mNum2=String(mm.masterLotNum||'').trim();
    if(mNum2)tplDocs=D.docs.filter(function(d){return (!d._mapId||d._mapId===map._id)&&d.builder===builder&&d.site===site&&String(d.lot||'').trim()===mNum2;});
  }
  var haveTypes={};wos.forEach(function(w){var t=woTypeRaw(w);if(t)haveTypes[t]=1;});
  tplWOs=tplWOs.filter(function(w){return !haveTypes[woTypeRaw(w)];});
  var docs=D.docs.filter(function(d){return (!d._mapId||d._mapId===map._id)&&(d._mapId===map._id||(d.builder===builder&&d.site===site))&&(String(d.lot)===String(lot.num)||((!d.lot||d.lot==='General')&&['Heating Plan','Extra','Architectural'].indexOf(d.type)>=0));});
  var docNames=new Set(docs.map(function(d){return lc(d.label||d.fileName);}));tplDocs=tplDocs.filter(function(d){return !docNames.has(lc(d.label||d.fileName));});
  var ownMasters=masters.filter(function(m){return String(masterLot(m)).trim()===String(lot.num||'').trim()&&masterLot(m)!=='';});
  var html='';
  // status
  html+='<div class="sec"><div class="strip"><span class="pill"><span class="sw" style="background:'+st.c+'"></span>'+st.label+'</span>'+(isMaster?'<span class="pill warn">★ Master lot for '+h(model)+'</span>':'')+'</div>'
    +'<div class="card">'+[['Model',model],['Builder',builder],['Site',site]].filter(function(r){return r[1];}).map(function(r){return '<div class="stat"><div><span>'+r[0]+'</span>'+h(r[1])+'</div></div>';}).join('')+'</div>'
    +(admin&&model?'<button class="btn ghost mini" style="align-self:flex-start" onclick="App.toggleMasterLot()">'+(isMaster?'Stop using as master lot':'Use as master lot for '+h(model))+'</button>':'')+'</div>';
  // flags
  html+='<div class="sec"><div class="sec-h"><h3>Flags</h3><button class="link" onclick="App.addFlag()">Add flag</button></div>'
    +(flags.length?flags.map(function(x){return '<div class="flag '+h(x.type)+'"><div class="sec-h"><span class="k">'+flagTypeLabel(x.type)+'</span><button class="btn mini" onclick="App.resolveFlag(\''+h(e.key)+'\',\''+h(x.id)+'\')">Done</button></div><p style="margin-top:4px;font-weight:600">'+h(x.text)+'</p>'
      +(x.materials?'<p class="s" style="white-space:pre-wrap">Materials: '+h(x.materials)+'</p>':'')+(x.photoUrl?'<a href="'+h(x.photoUrl)+'" target="_blank" rel="noopener"><img src="'+h(x.photoUrl)+'" alt="Flag photo" style="max-width:100%;max-height:160px;border-radius:8px;margin-top:6px;display:block"></a>':'')
      +'<p class="s">'+h([x.createdBy,String(x.createdAt||'').slice(0,10)].filter(Boolean).join(' · '))+'</p>'+flagAssignHTML(e.key,x)+'</div>';}).join(''):'<p class="s">No open flags.</p>')+'</div>';
  // work orders
  html+='<div class="sec"><div class="sec-h"><h3>Work orders</h3><button class="link" onclick="App.newWOForLot()">New work order</button></div>'
    +tplWOs.map(function(w){return '<div class="card tpl" style="padding:10px 12px"><div class="sec-h"><b>'+h(woTypeLabel(w))+'</b><span class="pill ok">From master lot</span></div><p class="s">'+h([woInstaller(w),fmtDay(woDate(w)),woTotal(w)?money(woTotal(w)):''].filter(Boolean).join(' · '))+'</p>'
      +'<button class="btn mini" style="margin-top:8px" onclick="App.copyFromMaster(R('+reg(w)+'))">Copy to this lot</button></div>';}).join('')
    +(wos.length?'<div class="card">'+wos.map(function(w){var ws=woStatus(w);return '<div class="lrow"><button class="lmain" onclick="openWOInTool(R('+reg(w)+'))"><span class="top"><b>'+h(woTypeLabel(w))+'</b>'+(woTotal(w)?'<b class="amt">'+money(woTotal(w))+'</b>':'')+'</span><span class="s">'+h([w.masterNum||w.jobNum,woInstaller(w),fmtDay(woDate(w))].filter(Boolean).join(' · '))+'</span><span class="pill '+ws[0]+'">'+ws[1]+'</span></button>'
      +(admin?'<button class="btn ghost mini" onclick="App.unlinkWO(\''+h(docId(w))+'\')">Unlink</button>':'<span class="chev">›</span>')+'</div>';}).join('')+'</div>':(tplWOs.length?'':'<p class="s">No work order for this lot yet.</p>'))+'</div>';
  // masters: the newest one of each kind (basement, rough-in, each custom), this lot's own first,
  // then the master lot's; everything else for the model sits behind "Show all"
  if(model){
    var curLot=String(lot.num||'').trim();
    var mKind=function(m){var t=masterType(m);return !t?'none':(t.key==='basement'||t.key==='rough')?t.key:'custom:'+lc(t.label);};
    var mRank=function(m){var ml=String(masterLot(m)).trim();return ml&&ml===curLot?0:(mm&&mm.masterKey===masterKey(m))?1:2;};
    var mSorted=masters.slice().sort(function(a,b){return mRank(a)-mRank(b)||String(b._savedAt||'').localeCompare(String(a._savedAt||''));});
    var topM={},order=[];mSorted.forEach(function(m){var k=mKind(m);if(!topM[k]){topM[k]=m;order.push(k);}});
    var kOrder=function(k){return k==='basement'?0:k==='rough'?1:k==='none'?3:2;};
    var primary=order.sort(function(a,b){return kOrder(a)-kOrder(b);}).map(function(k){return topM[k];});
    var restM=masters.filter(function(m){return primary.indexOf(m)<0;}).sort(function(a,b){return String(b._savedAt||'').localeCompare(String(a._savedAt||''));});
    var kctx={flot:curLot,fsite:site,fname:builder};
    var mRow=function(m){
      var t=masterType(m),ml=String(masterLot(m)).trim(),r=mRank(m);
      var where=r===0?'This lot':r===1?'Master lot'+(ml?' · Lot '+ml:''):(ml?'Lot '+ml:'');
      return '<div class="lrow"><button class="lmain" onclick="App.openMasterForLot(R('+reg(m)+'))"><span class="top"><b>'+h(t?t.label:'Master')+'</b>'+(r<2?'<span class="pill '+(r===0?'info':'ok')+'">'+h(r===0?'This lot':'Master lot')+'</span>':'')+'</span>'
        +'<span class="s">'+h([r===1&&ml?'Lot '+ml:r===2?where:'',m._savedAt?'Saved '+fmtDate(m._savedAt):''].filter(Boolean).join(' · '))+'</span></button>'
        +'<button class="btn ghost mini more" aria-label="More for this master" onclick="App.masterActions(R('+reg({m:m,k:kctx})+'))">⋯</button></div>';
    };
    html+='<div class="sec"><div class="sec-h"><h3>Masters</h3><span class="s">'+h(model)+'</span></div>'+(masters.length?'<div class="card">'+primary.map(mRow).join('')
      +(restM.length?(e.allMasters?restM.map(mRow).join(''):'')+'<div class="lrow"><button class="lmain showmore" onclick="curSheet().allMasters=!curSheet().allMasters;rerender()"><b>'+(e.allMasters?'Show fewer':'Show all '+masters.length+' masters')+'</b></button></div>':'')
      +'</div>':'<p class="s">No masters saved for model '+h(model)+' yet.</p>')+'</div>';
  }
  // documents: the newest of each document type first, older ones behind "Show older"
  var dctx=reg({builder:builder,site:site,lot:String(lot.num||''),mapId:map._id});
  var dTime=function(d){return String(d.uploadedAt&&d.uploadedAt.toDate?d.uploadedAt.toDate().toISOString():d.uploadedAt||d._savedAt||'');};
  var allDocs=docs.concat(tplDocs.map(function(d){return Object.assign({},d,{_fromMaster:true});})).sort(function(a,b){return dTime(b).localeCompare(dTime(a));});
  var topD={},primD=[];allDocs.forEach(function(d){var k=lc(d.type||'Other');if(!topD[k]){topD[k]=1;primD.push(d);}});
  var restD=allDocs.filter(function(d){return primD.indexOf(d)<0;});
  var dRow=function(d){
    return '<div class="lrow"><a class="lmain" href="'+h(d.url)+'" target="_blank" rel="noopener"><span class="top"><b>'+h(d.label||d.fileName)+'</b>'+(d._fromMaster?'<span class="pill ok">Master lot</span>':'')+'</span>'
      +'<span class="s">'+h([d.type,fmtDate(d.uploadedAt)].filter(Boolean).join(' · '))+'</span></a>'
      +(admin&&!d._fromMaster?'<button class="btn ghost mini more" aria-label="More for this document" onclick="App.docActions(R('+reg(d)+'))">⋯</button>':'<span class="chev">↗</span>')+'</div>';};
  html+='<div class="sec droppable"'+(admin?dropAttrs('App.dropToLot(event,R('+dctx+'))'):'')+'><div class="sec-h"><h3>Documents</h3>'+(admin?'<button class="link" onclick="App.uploadDoc(R('+dctx+'))">Upload</button>':'')+'</div>'+(admin?'<p class="s drophint">Drag files here to upload them to this lot.</p>':'')
    +(allDocs.length?'<div class="card">'+primD.map(dRow).join('')
      +(restD.length?(e.allDocs?restD.map(dRow).join(''):'')+'<div class="lrow"><button class="lmain showmore" onclick="curSheet().allDocs=!curSheet().allDocs;rerender()"><b>'+(e.allDocs?'Show fewer':'Show '+pl(restD.length,'older document'))+'</b></button></div>':'')
      +'</div>':'<p class="s">No documents for this lot.</p>')+'</div>';
  // tasks
  var done=tasks.filter(function(t){return t.status==='complete'||prog.auto[t.id];}).length;
  var me=meName(),names=staffNamesForPicker();
  html+='<div class="sec"><div class="sec-h"><h3>Tasks</h3><span class="s">'+done+' of '+tasks.length+' done</span></div><div class="prog"><span style="width:'+(tasks.length?done/tasks.length*100:0)+'%"></span></div><div>'
    +tasks.map(function(t,ti){
      var mine=t.assignedTo&&t.assignedTo===me,canTick=admin||mine,auto=t.status!=='complete'&&prog.auto[t.id];
      return '<div class="task"><input type="checkbox" aria-label="'+h(t.label)+' done" '+(t.status==='complete'||auto?'checked':'')+(canTick&&!auto?'':' disabled')+' onchange="App.taskDone('+ti+',this.checked)"><span class="nm">'+h(t.label)+(auto?'<span class="auto">Done automatically: '+h(auto)+'</span>':'')+'</span>'
        +(admin?'<select aria-label="Assign '+h(t.label)+'" onchange="App.assignTask('+ti+',this.value)"><option value="">'+(t.assignedTo?'Unassign':'Assign…')+'</option>'+(t.assignedTo?'<option value="'+h(t.assignedTo)+'" selected>'+h(t.assignedTo)+'</option>':'')+names.filter(function(n){return n!==t.assignedTo;}).map(function(n){return '<option value="'+h(n)+'">'+h(n===me?n+' (me)':n)+'</option>';}).join('')+'</select>'
          :(t.assignedTo?'<span class="pill'+(mine?' info':'')+'">'+h(t.assignedTo)+'</span>':''))+'</div>';
    }).join('')+'</div></div>';
  if(admin){
    html+='<div class="sec"><h3>Lot details</h3><p class="s">Change the block, lot, unit or model. Tasks and flags move with the lot.</p><button class="btn ghost" onclick="App.editLot()">Edit lot details</button><button class="btn ghost" onclick="App.reshapeLot()">Redraw border on map</button>'
      +(MAPV.edit?'<button class="btn danger" onclick="App.removeLot()">Remove this lot from the map</button>':'')+'</div>';
  }
  return {title:smJobLabel(lot),sub:[map.builder,map.site||map.name].filter(Boolean).join(' · '),body:html};
};
function lotCtx(){var e=curSheet();var f=findLot(e.mapId,e.key);return f?Object.assign({e:e},f):null;}
App.newWOForLot=function(){var c=lotCtx();if(!c)return;openNewWOForLot(c.map,c.lot);};
App.openMasterForLot=function(m){var c=lotCtx();if(!c)return;openMasterForLot(m,c.map,c.lot);};

/* lot tasks — same writes as the current portal (lot_data + assignments) */
function lotDataFor(key,mapId){var ld=D.lotData[key];if(!ld){ld={_mapId:mapId,_jobKey:key,tasks:defaultTasks()};}ld=Object.assign({},ld,{tasks:fullTasks(ld.tasks)});return JSON.parse(JSON.stringify(ld));}
App.assignTask=async function(ti,name){
  var c=lotCtx();if(!c)return;var key=c.e.key,ld=lotDataFor(key,c.map._id),task=ld.tasks[ti];if(!task)return;
  task.assignedTo=name;task.status=name?'assigned':'unassigned';task.assignedBy=meUser();task.assignedAt=name?new Date().toISOString():'';
  ld._updatedAt=new Date().toISOString();
  var ok=await save(async function(){
    await DB.collection('lot_data').doc(key).set(ld);
    if(name)await DB.collection('assignments').doc(key+'__'+task.id).set({_mapId:c.map._id,_jobKey:key,_taskId:task.id,_taskLabel:task.label,assignedTo:name,assignedBy:meUser(),mapName:c.map.name||'',builder:c.map.builder||'',site:c.map.site||'',status:'active',_createdAt:new Date().toISOString()});
    else await DB.collection('assignments').doc(key+'__'+task.id).delete().catch(function(){});
  },name?task.label+' assigned to '+name:task.label+' unassigned');
  if(ok)D.lotData[key]=ld;changed();
};
App.taskDone=async function(ti,done){
  var c=lotCtx();if(!c)return;var key=c.e.key,ld=lotDataFor(key,c.map._id),task=ld.tasks[ti];if(!task)return;
  task.status=done?'complete':(task.assignedTo?'assigned':'unassigned');task.completedAt=done?new Date().toISOString():'';task.completedBy=done?meUser():'';ld._updatedAt=new Date().toISOString();
  if(await save(function(){return DB.collection('lot_data').doc(key).set(ld);}))D.lotData[key]=ld;changed();
};

/* flags */
App.addFlag=function(){var e=curSheet();push({type:'addFlag',key:e.key,d:{type:'unfinished',text:'',materials:''}});};
SHEETS.addFlag=function(e){
  var sc=e.d.type==='site_change';
  return {title:sc?'Add site change':'Add flag',body:'<div class="sec">'
    +(e.pick?'<label class="field">Lot<select onchange="curSheet().key=this.value">'+'<option value="">Choose a lot…</option>'+e.pick.map(function(o){return '<option value="'+h(o[0])+'"'+(e.key===o[0]?' selected':'')+'>'+h(o[1])+'</option>';}).join('')+'</select></label>':'')
    +'<label class="field">Type<select onchange="App.setD(\'type\',this.value);rerender()">'+FLAG_TYPES.map(function(t){return '<option value="'+t[0]+'"'+(e.d.type===t[0]?' selected':'')+'>'+t[1]+'</option>';}).join('')+'</select></label>'
    +'<label class="field">'+(sc?'What changed?':'Note')+'<textarea placeholder="'+(sc?'e.g. Builder moved the furnace to the other side of the basement':'What needs doing?')+'" oninput="App.setD(\'text\',this.value)">'+h(e.d.text)+'</textarea></label>'
    +'<label class="field">Material list (optional)<textarea placeholder="e.g. 6&quot; flex duct x2, filter 16x25" oninput="App.setD(\'materials\',this.value)">'+h(e.d.materials)+'</textarea></label>'
    +(isAdm()?'<label class="field">Assign to (optional)<select onchange="App.setD(\'assignedTo\',this.value)"><option value="">Nobody yet</option>'+staffNamesForPicker().map(function(n){return '<option'+(e.d.assignedTo===n?' selected':'')+'>'+h(n)+'</option>';}).join('')+'</select></label>':'')
    +'<label class="field">Photo (optional)<input type="file" id="flagPhoto" accept="image/*" capture="environment"></label></div>',
    foot:'<button class="btn ghost" onclick="App.pop()">Cancel</button><button class="btn" onclick="App.saveFlag()">Save '+(sc?'site change':'flag')+'</button>'};
};
App.saveFlag=async function(){
  var e=curSheet(),d=e.d;if(!String(d.text||'').trim())return rerender('Add a note describing the problem.');
  if(READ_ONLY){notifyReadOnly();return;}
  if(!e.key)return rerender(e.pick?'Choose the lot, or Whole site.':'This flag isn\'t linked to a lot. Close it and add the flag from the lot.');
  if(e.busy)return;e.busy=true;
  var btn=document.querySelector('.sheet:last-child .sh-foot .btn:not(.ghost)');if(btn){btn.disabled=true;btn.textContent='Saving…';}
  var file=(document.getElementById('flagPhoto')||{}).files;file=file&&file[0];
  var ok=await save(async function(){
    var photoUrl='';
    if(file&&STORAGE){try{var ref=STORAGE.ref('flag_photos/'+e.key+'_'+Date.now()+'_'+file.name.replace(/[^a-zA-Z0-9._-]/g,'_'));var up=await ref.put(file);photoUrl=await up.ref.getDownloadURL();}catch(x){showToast('Photo upload failed. Saving the flag without it.',true);}}
    var flag={id:'flag_'+Date.now(),type:d.type||'unfinished',text:String(d.text).trim(),materials:String(d.materials||'').trim(),photoUrl:photoUrl||'',createdAt:new Date().toISOString(),createdBy:meName()||'',resolved:false};if(d.assignedTo){flag.assignedTo=d.assignedTo;flag.assignedBy=meName();flag.assignedAt=flag.createdAt;}
    // Add to the lot's flag list in one write (no read first), same record shape as the current portal
    var extra=(e.site&&e.key===siteFlagKey(e.site))?{_siteKey:e.site.key,builder:e.site.builder,site:e.site.site}:{};   // whole-site flags say which site they belong to
    await DB.collection('lot_data').doc(e.key).set(Object.assign({flags:firebase.firestore.FieldValue.arrayUnion(flag)},extra),{merge:true});
    var cur=D.lotData[e.key]||{};D.lotData[e.key]=Object.assign({},cur,extra,{flags:(cur.flags||[]).concat([flag])});
  },d.type==='site_change'?'Site change added':'Flag added');
  e.busy=false;
  if(ok){popSheet();changed();}
  else rerender('Couldn\'t save the flag: '+(LAST_SAVE_ERR||'unknown error')+(/permission/i.test(LAST_SAVE_ERR)?'':' Your note is still here, so you can try again.'));
};
/* Closing a flag asks how long it took and what material was used (both saved on the flag) */
// who a flag is for: admins pick from staff, everyone else just sees the name
function flagAssignHTML(key,f){
  if(f.resolved)return '';
  if(!isAdm())return f.assignedTo?'<p class="s" style="margin-top:6px"><span class="pill'+(lc(f.assignedTo)===lc(meName())?' info':'')+'">For '+h(f.assignedTo)+'</span></p>':'';
  return '<label class="field" style="margin-top:8px">Assigned to<select onchange="App.assignFlag(R('+reg({key:key,id:f.id})+'),this.value)"><option value="">Nobody</option>'
    +staffNamesForPicker().map(function(n){return '<option'+(f.assignedTo===n?' selected':'')+'>'+h(n)+'</option>';}).join('')+'</select></label>';
}
App.assignFlag=async function(t,name){
  if(READ_ONLY){notifyReadOnly();return;}
  var ok=await save(async function(){
    var ref=DB.collection('lot_data').doc(t.key),snap=await ref.get();if(!snap.exists)throw new Error('That flag is no longer there.');
    var list=(snap.data().flags||[]).map(function(f){if(f.id!==t.id)return f;var n=Object.assign({},f,{assignedTo:name||'',assignedBy:meName(),assignedAt:new Date().toISOString()});return n;});
    await ref.update({flags:list});D.lotData[t.key]=Object.assign({},snap.data(),{flags:list});
  },name?'Flag assigned to '+name:'Flag unassigned');
  if(ok)changed();
};
App.resolveFlag=function(key,id){
  var f=((D.lotData[key]||{}).flags||[]).find(function(x){return x.id===id;});
  if(!f)return showToast('That flag is no longer there.',true);
  var hit=lotIndex()[key],label=hit?smJobLabel(hit.lot):(D.lotData[key]||{})._siteKey?'Whole site':keyToLabel(key);
  push({type:'closeFlag',key:key,id:id,f:f,label:label,d:{hours:'',materialsUsed:''}});
};
SHEETS.closeFlag=function(e){
  var quick=['0.5','1','2','4'];
  return {title:'Close flag',sub:e.label+' · '+flagTypeLabel(e.f.type),body:'<div class="sec"><div class="card" style="padding:10px 12px"><p style="margin:0;font-weight:600">'+h(e.f.text)+'</p>'
      +(e.f.materials?'<p class="s" style="white-space:pre-wrap">Material listed: '+h(e.f.materials)+'</p>':'')+'</div></div>'
    +'<div class="sec"><h3>How long did this take you?</h3>'
      +'<div class="chips" role="group" aria-label="Time" style="margin:8px 0">'+quick.map(function(q){return '<button aria-pressed="'+(e.d.hours===q)+'" onclick="curSheet().d.hours=\''+q+'\';rerender()">'+(q==='0.5'?'½ hr':q+' hr'+(q==='1'?'':'s'))+'</button>';}).join('')+'</div>'
      +fld('Hours','hours','text','e.g. 1.5')
    +'</div><div class="sec"><h3>What material did you need?</h3>'
      +'<label class="field"><textarea placeholder="e.g. 10 ft 6&quot; pipe, 2x 6&quot; elbows, tape. Write None if nothing." oninput="App.setD(\'materialsUsed\',this.value)">'+h(e.d.materialsUsed)+'</textarea></label>'
      +(e.f.materials&&!e.d.materialsUsed?'<button class="btn ghost mini" onclick="curSheet().d.materialsUsed=curSheet().f.materials;rerender()">Same as listed on the flag</button>':'')
    +'</div>',
    foot:'<button class="btn ghost" onclick="App.pop()">Cancel</button><button class="btn" onclick="App.saveCloseFlag()">Close flag</button>'};
};
App.saveCloseFlag=async function(){
  var e=curSheet(),d=e.d,hrs=parseFloat(String(d.hours||'').replace(/[^\d.]/g,''));
  if(!(hrs>0))return rerender('Enter how long it took, in hours.');
  var mat=String(d.materialsUsed||'').trim();
  if(!mat)return rerender('Write the material you used, or None.');
  if(e.busy)return;e.busy=true;
  var key=e.key,id=e.id;
  var ok=await save(async function(){
    var ref=DB.collection('lot_data').doc(key),snap=await ref.get();if(!snap.exists)throw new Error('That flag is no longer there.');
    var list=(snap.data().flags||[]).map(function(f){return f.id===id?Object.assign({},f,{resolved:true,resolvedAt:new Date().toISOString(),resolvedBy:meName(),hoursSpent:Math.round(hrs*100)/100,materialsUsed:mat}):f;});
    await ref.update({flags:list});D.lotData[key]=Object.assign({},snap.data(),{flags:list});
  },'Flag closed');
  e.busy=false;
  if(ok){popSheet();changed();}
};

/* lot details, master lot, unlink, copy from master (admin) */
App.editLot=function(){var c=lotCtx();if(!c)return;push({type:'editLot',mapId:c.map._id,key:c.e.key,d:{block:c.lot.block||'',num:String(c.lot.num==null?'':c.lot.num),unit:c.lot.unit||'',model:c.lot.model||''}});};
SHEETS.editLot=function(e){
  var map=D.maps.find(function(m){return m._id===e.mapId;});
  return {title:'Edit lot details',body:'<div class="sec"><div class="three">'+fld('Block #','block')+fld('Lot #','num')+fld('Unit #','unit')+'</div><label class="field">Model<input list="modelList" value="'+h(e.d.model)+'" oninput="App.setD(\'model\',this.value)"></label>'+modelOptions(map)+'</div>',
    foot:'<button class="btn ghost" onclick="App.pop()">Cancel</button><button class="btn" onclick="App.saveLot()">Save</button>'};
};
App.saveLot=async function(){
  var e=curSheet(),d=e.d,f=findLot(e.mapId,e.key);if(!f)return;
  var b=String(d.block||'').trim(),n=String(d.num||'').trim(),u=String(d.unit||'').trim(),m=String(d.model||'').trim();
  if(!b&&!n&&!u)return rerender('Fill in a block, lot or unit number.');
  var nl=Object.assign({},f.lot,{num:n||f.lot.num});if(b)nl.block=b;else delete nl.block;if(u)nl.unit=u;else delete nl.unit;if(m)nl.model=m;else delete nl.model;
  var oldKey=e.key,newKey=smLotKey(f.map._id,nl),lots=f.map.lots.slice();lots[f.i]=nl;
  var ok=await save(async function(){
    if(oldKey!==newKey){var ld=lotDataFor(oldKey,f.map._id);await DB.collection('lot_data').doc(newKey).set(ld);await DB.collection('lot_data').doc(oldKey).delete();D.lotData[newKey]=ld;delete D.lotData[oldKey];}
    await DB.collection('site_maps').doc(f.map._id).update({lots:lots,_updatedAt:new Date().toISOString()});
  },'Lot saved');
  if(ok){f.map.lots=lots;popSheet();var parent=STACK.find(function(x){return x.type==='lot'&&x.key===oldKey;});if(parent){parent.key=newKey;}changed();}
};
App.removeLot=async function(){
  var c=lotCtx();if(!c)return;
  var ok=await ask('Remove this lot from the map?','Only the marking is removed. Work orders, masters, tasks and flags stay.',[{label:'Cancel',value:false,style:'ghost'},{label:'Remove lot',value:true,style:'danger'}]);if(!ok)return;
  var lots=c.map.lots.slice();lots.splice(c.i,1);
  if(await save(function(){return DB.collection('site_maps').doc(c.map._id).update({lots:lots,_updatedAt:new Date().toISOString()});},'Lot removed')){c.map.lots=lots;popSheet();}
};
App.toggleMasterLot=async function(){
  var c=lotCtx();if(!c)return;var model=c.lot.model||'';if(!model)return;
  var key=smModelMasterKey(model),mm=D.modelMasters[key],isMaster=!!(mm&&mm.masterLotKey===c.e.key);
  if(isMaster){
    var ok=await ask('Stop using this as the master lot?','Other '+h(model)+' lots stop showing its work orders and documents as templates.',[{label:'Cancel',value:false,style:'ghost'},{label:'Stop',value:true}]);if(!ok)return;
    if(await save(function(){return DB.collection('model_masters').doc(key).update({masterLotKey:null,masterMapId:null,_updatedAt:new Date().toISOString(),_updatedBy:meName()});},'Master lot removed for '+model)){mm.masterLotKey=null;mm.masterMapId=null;changed();}
    return;
  }
  var wos=lotWOsFrom(mapWOs(c.map),c.lot),masters=modelMastersFor(model);
  var mk=masters[0]?masterKey(masters[0]):'';var best=wos.find(function(w){return w.status==='invoiced';})||wos[0];var wk=best?(best.masterNum||best._id||''):'';
  if(!mk&&!wk){showToast('Save a master or work order for this lot first.',true);return;}
  var doc={fmodel:model,masterKey:mk||null,woKey:wk||null,masterLotKey:c.e.key,masterMapId:c.map._id,masterLotNum:String(c.lot.num==null?'':c.lot.num),masterBlock:String(c.lot.block||''),masterUnit:String(c.lot.unit||''),masterWOIds:wos.map(function(w){return w._id;}).filter(Boolean),_jobLabel:smJobLabel(c.lot),_updatedAt:new Date().toISOString(),_updatedBy:meName()};
  if(await save(function(){return DB.collection('model_masters').doc(key).set(doc);},'This lot is now the master for '+model)){D.modelMasters[key]=Object.assign({_id:key},doc);changed();}
};
App.unlinkWO=async function(id){
  var ok=await ask('Unlink this work order?','It\'s removed from this lot but not deleted.',[{label:'Cancel',value:false,style:'ghost'},{label:'Unlink',value:true}]);if(!ok)return;
  await save(function(){return DB.collection('saved_workorder').doc(id).update({lot:'',_unlinkedAt:new Date().toISOString()});},'Work order unlinked');
};
App.copyFromMaster=function(w){var c=lotCtx();if(!c)return;push({type:'copyWO',w:w,mapId:c.map._id,key:c.e.key,d:{installer:''}});};
SHEETS.copyWO=function(e){
  return {title:'Copy work order',body:'<div class="sec"><p>Copies the '+h(woTypeLabel(e.w))+' work order from the master lot to this lot, with today\'s date.</p>'
    +'<label class="field">Who did this job?<input list="instList" value="'+h(e.d.installer)+'" oninput="App.setD(\'installer\',this.value)" placeholder="Installer name"></label>'
    +'<datalist id="instList">'+staffNamesForPicker().map(function(n){return '<option value="'+h(n)+'">';}).join('')+'</datalist></div>',
    foot:'<button class="btn ghost" onclick="App.pop()">Cancel</button><button class="btn" onclick="App.doCopyWO()">Copy to this lot</button>'};
};
App.doCopyWO=async function(){
  var e=curSheet(),f=findLot(e.mapId,e.key);if(!f)return;var inst=String(e.d.installer||'').trim();
  var ok=await save(async function(){
    var src=await DB.collection('saved_workorder').doc(docId(e.w)).get();if(!src.exists)throw new Error('Could not find the template work order.');
    var wd=src.data(),snap=Object.assign({},wd.snapshot||{});
    snap.fl=String(f.lot.num||'');snap.fblock=f.lot.block||'';snap.funit=f.lot.unit||'';if(inst)snap.fi=inst;snap.fdate=todayISO();
    var nw=Object.assign({},wd,{lot:String(f.lot.num||''),block:f.lot.block||'',unit:f.lot.unit||'',installer:inst||wd.installer||'',status:'pending',snapshot:snap,_savedAt:new Date().toISOString(),_copiedFromMaster:e.w._id,builder:wd.builder||f.map.builder||'',site:wd.site||f.map.site||''});
    delete nw._id;
    await DB.collection('saved_workorder').add(nw);
  },'Work order copied to this lot');
  if(ok)popSheet();
};

/* ───────────────────────── upload a site map (admin) ───────────────────────── */
App.uploadMap=function(builder,site){push({type:'uploadMap',d:{builder:builder||'',site:site||'',name:''},img:null});};
SHEETS.uploadMap=function(e){
  var builders=buildersFrom(buildSites()).map(function(b){return b.name;});
  (D.registry.builders||[]).forEach(function(b){if(b&&builders.indexOf(b)<0)builders.push(b);});
  var sitesFor=Object.values(buildSites()).filter(function(s){return lc(s.builder)===lc(e.d.builder);}).map(function(s){return s.site;});
  return {title:'Upload site map',body:'<div class="sec">'
    +'<label class="field">Builder<input list="bList" value="'+h(e.d.builder)+'" oninput="App.setD(\'builder\',this.value)"></label><datalist id="bList">'+builders.sort().map(function(b){return '<option value="'+h(b)+'">';}).join('')+'</datalist>'
    +'<label class="field">Site or community<input list="sList" value="'+h(e.d.site)+'" oninput="App.setD(\'site\',this.value)"></label><datalist id="sList">'+sitesFor.map(function(s){return '<option value="'+h(s)+'">';}).join('')+'</datalist>'
    +fld('Plan label','name','text','e.g. Phase 2')
    +'<label class="field">Site plan (PDF or image)<input type="file" accept=".pdf,image/*" onchange="App.mapFile(this)"></label>'
    +(e.busy?'<p class="s">Preparing the plan…</p>':'')+(e.img?'<img src="'+e.img.imageData+'" alt="Plan preview" style="max-width:100%;border-radius:8px;border:1px solid var(--line)">':'')+'</div>',
    foot:'<button class="btn ghost" onclick="App.pop()">Cancel</button><button class="btn" '+(e.img?'':'disabled')+' onclick="App.saveMap()">Upload and mark lots</button>'};
};
App.mapFile=function(input){
  var e=curSheet(),file=input.files&&input.files[0];if(!file)return;e.busy=true;e.img=null;rerender();
  var done=function(img){e.busy=false;e.img=img;rerender();};
  var fail=function(m){e.busy=false;rerender(m);};
  if(file.type==='application/pdf'||/\.pdf$/i.test(file.name)){
    if(typeof pdfjsLib==='undefined')return fail('The PDF reader didn\'t load. Reload the page and try again.');
    var r=new FileReader();r.onload=function(ev){
      pdfjsLib.getDocument({data:new Uint8Array(ev.target.result)}).promise.then(function(pdf){return pdf.getPage(1);}).then(function(page){
        var vp=page.getViewport({scale:1.5}),cv=document.createElement('canvas');cv.width=vp.width;cv.height=vp.height;
        return page.render({canvasContext:cv.getContext('2d'),viewport:vp}).promise.then(function(){return {imageData:cv.toDataURL('image/jpeg',0.86),imageWidth:vp.width,imageHeight:vp.height};});
      }).then(done).catch(function(err){fail('Could not read that PDF: '+err.message);});
    };r.readAsArrayBuffer(file);
  }else{
    var r2=new FileReader();r2.onload=function(ev){var img=new Image();img.onload=function(){
      var maxW=1800,s=img.width>maxW?maxW/img.width:1,cv=document.createElement('canvas');cv.width=Math.round(img.width*s);cv.height=Math.round(img.height*s);
      cv.getContext('2d').drawImage(img,0,0,cv.width,cv.height);done({imageData:cv.toDataURL('image/jpeg',0.88),imageWidth:cv.width,imageHeight:cv.height});
    };img.onerror=function(){fail('Could not read that image.');};img.src=ev.target.result;};r2.readAsDataURL(file);
  }
};
App.saveMap=async function(){
  var e=curSheet(),d=e.d;
  if(!String(d.name||'').trim())return rerender('Add a plan label, for example "Phase 2".');
  if(!e.img)return rerender('Choose the site plan file.');
  var doc=Object.assign({name:d.name.trim(),builder:String(d.builder||'').trim(),site:String(d.site||'').trim(),lots:[],_createdAt:new Date().toISOString(),_createdBy:meUser()},e.img);
  var ref=null;
  var ok=await save(async function(){ref=await DB.collection('site_maps').add(doc);},'Site map uploaded');
  if(ok&&ref){doc._id=ref.id;D.maps.unshift(doc);popSheet();App.openSite(siteKey(doc.builder||'No builder',doc.site||doc.name),doc.builder||'No builder');SV.mapId=ref.id;SV.tab='map';MAPV.edit=true;renderScreen();}
};

/* ───────────────────────── upload a document (admin) ───────────────────────── */
App.uploadDoc=function(ctx,files){push({type:'uploadDoc',ctx:ctx,files:[],d:{lot:ctx.lot||'',type:'Heating Plan',label:''}});if(files&&files.length)App.addDocFiles(files);};
// Add files to the open upload sheet (from the picker or a drop). Keeps them across redraws.
App.addDocFiles=function(list){
  var e=curSheet();if(!e||e.type!=='uploadDoc')return;
  Array.prototype.forEach.call(list||[],function(f){if(!e.files.some(function(x){return x.name===f.name&&x.size===f.size;}))e.files.push(f);});
  rerender();
};
App.removeDocFile=function(i){var e=curSheet();e.files.splice(i,1);rerender();};
// Drop zone helpers, used on the upload sheet and on a lot's Documents section.
function dropAttrs(onDrop){
  return ' ondragover="event.preventDefault();this.classList.add(\'over\')" ondragleave="if(!this.contains(event.relatedTarget))this.classList.remove(\'over\')"'
    +' ondrop="event.preventDefault();this.classList.remove(\'over\');'+onDrop+'"';
}
App.dropToLot=function(ev,ctx){
  var f=ev.dataTransfer&&ev.dataTransfer.files;if(!f||!f.length)return;
  if(!isAdm())return showToast('Only admins can upload documents.',true);
  App.uploadDoc(ctx,f);
};
function fmtSize(n){return n>1048576?(n/1048576).toFixed(1)+' MB':Math.max(1,Math.round(n/1024))+' KB';}
SHEETS.uploadDoc=function(e){
  var many=e.files.length>1,busy=e.busy;
  return {title:'Upload documents',sub:[e.ctx.builder,e.ctx.site].filter(Boolean).join(' · '),body:'<div class="sec">'
    +fld('Lot number','lot','text','Use "General" for the whole site')
    +'<label class="field">Type'+(many?' (for all files)':'')+'<select onchange="App.setD(\'type\',this.value)">'+['Heating Plan','Site Map','Architectural','Extra'].map(function(t){return '<option '+(t===e.d.type?'selected':'')+'>'+t+'</option>';}).join('')+'</select></label>'
    +(many?'':fld('Label (optional)','label'))
    +'<div class="dropzone" role="button" tabindex="0" onclick="document.getElementById(\'docFile\').click()" onkeydown="if(event.key===\'Enter\'||event.key===\' \'){event.preventDefault();this.click()}"'+dropAttrs('App.addDocFiles(event.dataTransfer.files)')+'>'
      +'<b>Drop files here</b><span>or tap to choose. You can pick several at once.</span>'
      +'<input type="file" id="docFile" multiple hidden onchange="App.addDocFiles(this.files);this.value=\'\'"></div>'
    +(e.files.length?'<div class="card filelist">'+e.files.map(function(f,i){
        var st=e.status&&e.status[i];
        return '<div class="lrow"><div class="lmain"><b>'+h(f.name)+'</b><span class="s">'+fmtSize(f.size)+(st?' · '+h(st):'')+'</span></div>'
          +(busy?'':'<button class="btn ghost mini" aria-label="Remove '+h(f.name)+'" onclick="App.removeDocFile('+i+')">Remove</button>')+'</div>';
      }).join('')+'</div>':'')
    +'<div class="prog" id="docProg"'+(busy?'':' hidden')+'><span style="width:'+(e.pct||0)+'%"></span></div>'
    +'</div>',
    foot:'<button class="btn ghost" onclick="App.pop()"'+(busy?' disabled':'')+'>Cancel</button><button class="btn" onclick="App.saveDoc()"'+(busy?' disabled':'')+'>'
      +(busy?'Uploading…':'Upload'+(e.files.length>1?' '+e.files.length+' files':''))+'</button>'};
};
App.saveDoc=async function(){
  var e=curSheet(),d=e.d,lot=String(d.lot||'').trim(),files=e.files.slice();
  if(!lot)return rerender('Enter a lot number, or "General" for the whole site.');
  if(!files.length)return rerender('Choose or drop at least one file.');
  if(READ_ONLY){notifyReadOnly();return;}
  if(!STORAGE)return rerender('File storage isn\'t connected.');
  var sb=e.ctx.builder.replace(/[^a-zA-Z0-9_-]/g,'_'),ss=e.ctx.site.replace(/[^a-zA-Z0-9_-]/g,'_'),sl=lot.replace(/[^a-zA-Z0-9_-]/g,'_');
  var total=files.reduce(function(a,f){return a+f.size;},0)||1,doneBytes=0,failed=[];
  e.busy=true;e.status={};e.pct=0;rerender();
  var setPct=function(p){e.pct=p;var b=document.querySelector('#docProg span');if(b)b.style.width=p+'%';};
  var ok=await save(async function(){
    // Jobs for this lot and builder get each document too (same rule as the live portal)
    var jobs=[];
    try{
      var ub=lc(e.ctx.builder),js=await DB.collection('jobs').get();
      js.docs.forEach(function(x){var jd=x.data();if(jd._deleted||jd.status==='deleted')return;var jb=lc(jd.clientName);
        if(String(jd.lotNum||'').trim()===lot&&(!ub||!jb||jb===ub||jb.indexOf(ub)>=0||ub.indexOf(jb)>=0))jobs.push(x.id);});
    }catch(x){}
    for(var i=0;i<files.length;i++){
      var file=files[i],id='doc_'+Date.now()+'_'+i,path='site_docs/'+sb+'/'+ss+'/'+sl+'/'+id+'_'+file.name;
      e.status[i]='Uploading…';rerender();setPct(Math.round(doneBytes/total*100));
      try{
        var ref=STORAGE.ref(path),task=ref.put(file);
        await new Promise(function(res,rej){task.on('state_changed',function(s){setPct(Math.round((doneBytes+s.bytesTransferred)/total*100));},rej,res);});
        var url=await ref.getDownloadURL(),label=(files.length===1&&d.label)||file.name,now=new Date().toISOString();
        await DB.collection('site_docs').doc(id).set({_id:id,builder:e.ctx.builder,site:e.ctx.site,lot:lot,type:d.type,label:label,fileName:file.name,storagePath:path,url:url,uploadedBy:meName()||'admin',uploadedAt:now,_deleted:false,_mapId:e.ctx.mapId||''});
        var entry={id:id,type:d.type,label:label,date:now,by:meName()||'',pdfUrl:url,fileName:file.name,fromSiteDocs:true};
        for(var j=0;j<jobs.length;j++)await DB.collection('jobs').doc(jobs[j]).update({documents:firebase.firestore.FieldValue.arrayUnion(entry)}).catch(function(){});
        e.status[i]='Uploaded';
      }catch(err){e.status[i]='Failed: '+(err&&err.message||err);failed.push(file.name);}
      doneBytes+=file.size;
    }
    setPct(100);
    if(failed.length===files.length)throw new Error('No files uploaded');
  },files.length>1?files.length-failed.length+' documents uploaded':'Document uploaded');
  e.busy=false;
  await loadDocs();changed();
  if(ok&&!failed.length)popSheet();
  else{e.files=files.filter(function(f){return failed.indexOf(f.name)>=0;});e.status={};rerender(failed.length?failed.length+' file'+(failed.length>1?'s':'')+' didn\'t upload. Try them again.':'');}
};
// Stop a file dropped outside a drop zone from opening in the browser and leaving the portal.
document.addEventListener('dragover',function(ev){if(ev.dataTransfer&&Array.prototype.indexOf.call(ev.dataTransfer.types||[],'Files')>=0)ev.preventDefault();});
document.addEventListener('drop',function(ev){if(ev.dataTransfer&&ev.dataTransfer.files&&ev.dataTransfer.files.length)ev.preventDefault();});


/* ───────────────────────── Home: your sites, as small live maps ───────────────────────── */
function miniMap(map){
  var L=map.lots||[],W=map.imageWidth||1200,H=map.imageHeight||800;
  if(!map.imageData||!L.length)return '<span class="minimap empty">'+svg('map')+'</span>';
  var x0=Math.min.apply(null,L.map(function(l){return l.x;})),y0=Math.min.apply(null,L.map(function(l){return l.y;}));
  var x1=Math.max.apply(null,L.map(function(l){return l.x+l.w;})),y1=Math.max.apply(null,L.map(function(l){return l.y+l.h;}));
  var px=(x1-x0)*0.08,py=(y1-y0)*0.12;x0=Math.max(0,x0-px);y0=Math.max(0,y0-py);x1=Math.min(1,x1+px);y1=Math.min(1,y1+py);
  var byLot=mapWOs(map),mine=myLotKeys(map);
  var rects=L.map(function(l){var st=stageOf(lotStage(byLot,l,map)),my=mine[smLotKey(map._id,l)];
    return lotShapeSVG(l,W,H,'fill="'+st.fill+'" stroke="'+(my?'#111827':st.stroke)+'" stroke-width="'+(my?W/220:W/500)+'"')+closeTag(l);}).join('');
  return '<svg class="minimap" viewBox="'+[x0*W,y0*H,(x1-x0)*W,(y1-y0)*H].join(' ')+'" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><image href="'+map.imageData+'" x="0" y="0" width="'+W+'" height="'+H+'"/>'+rects+'</svg>';
}
function homeSites(){
  var idx=buildSites(),last=null;try{last=JSON.parse(localStorage.getItem('ea_lastSite')||'null');}catch(e){}
  var list=Object.values(idx).filter(function(s){return s.maps.some(function(m){return !m._closed&&(m.lots||[]).length;});});
  if(!list.length)return '';
  var info=list.map(function(s){
    var map=s.maps.find(function(m){return !m._closed&&(m.lots||[]).length;}),byLot=mapWOs(map),lots=map.lots||[],cnt={};
    STAGES.forEach(function(x){cnt[x.k]=0;});lots.forEach(function(l){cnt[lotStage(byLot,l,map)]++;});
    var mine=Object.keys(myLotKeys(map)).length,flags=siteFlags(s),ready=siteReady(s).length;
    var score=(last&&last.key===s.key?1000:0)+mine*10+flags+ready;
    return {s:s,map:map,cnt:cnt,n:lots.length,mine:mine,flags:flags,ready:ready,score:score};
  }).sort(function(a,b){return b.score-a.score||a.s.site.localeCompare(b.s.site);});
  var show=info.slice(0,isAdm()?4:3);
  return '<div class="blk"><div class="blk-h"><h2>Sites</h2>'+(info.length>show.length?'<button class="link" onclick="App.tab(\'sites\')">All '+info.length+'</button>':'')+'</div><div class="site-tiles">'
    +show.map(function(x){
      var bar=STAGES.map(function(st){return x.n?'<span style="width:'+(x.cnt[st.k]/x.n*100)+'%;background:'+st.c+'"></span>':'';}).join('');
      var tags=(x.mine?'<span class="pill info">'+pl(x.mine,'lot')+' for you</span>':'')+(x.flags?'<span class="pill bad">'+pl(x.flags,'flag')+'</span>':'')+(isAdm()&&x.ready?'<span class="pill warn">'+x.ready+' to invoice</span>':'');
      return '<button class="site-tile" onclick="App.openSite(R('+reg(x.s.key)+'),R('+reg(x.s.builder)+'))">'+miniMap(x.map)
        +'<span class="st-body"><b>'+h(x.s.site)+'</b><span class="s">'+h(x.s.builder)+' · '+pl(x.n,'lot')+'</span><span class="bar">'+bar+'</span>'+(tags?'<span class="strip">'+tags+'</span>':'')+'</span></button>';
    }).join('')+'</div></div>';
}
