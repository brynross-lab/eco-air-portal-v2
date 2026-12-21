/* Eco Air Portal v2 - site flags list, charging and PDF.
 * Every flag raised on a lot (and flags for the whole site) shows in one list on the site.
 * Admins can mark each flag Charged (with an amount) or No charge, and print the list as a PDF.
 * Flags still live on their lot (lot_data/{lotKey}.flags), same record shape as before, so the
 * current portal keeps working. Whole-site flags live in lot_data/site__{site} with _siteKey set.
 */
var FLAG_TYPES=[['unfinished','Unfinished work'],['missing_material','Missing material'],['site_change','Site change']];
function flagTypeLabel(t){var r=FLAG_TYPES.find(function(x){return x[0]===t;});return r?r[1]:'Unfinished work';}
function siteFlagKey(site){return 'site__'+String(site.key||'').replace(/[^a-zA-Z0-9_-]+/g,'_');}
function hrsLabel(n){n=parseFloat(n)||0;return n===1?'1 hr':(Math.round(n*100)/100)+' hrs';}
function chargeOf(f){var c=f.charge||{};return c.status==='charged'?'charged':c.status==='no_charge'?'nocharge':'review';}

/* All flags for a site: every lot on its plans (open and closed plans) plus whole-site flags */
function siteFlagList(site){
  var out=[],seen={};
  site.maps.forEach(function(m){(m.lots||[]).forEach(function(l){
    var k=smLotKey(m._id,l);if(seen[k])return;seen[k]=1;
    ((D.lotData[k]||{}).flags||[]).forEach(function(f){out.push({f:f,key:k,label:smJobLabel(l),sortB:String(l.block||''),sortN:parseFloat(l.num)||0,map:m});});
  });});
  var sk=siteFlagKey(site);
  ((D.lotData[sk]||{}).flags||[]).forEach(function(f){out.push({f:f,key:sk,label:'Whole site',sortB:'',sortN:-1});});
  return out.sort(function(a,b){return String(b.f.createdAt||'').localeCompare(String(a.f.createdAt||''));});
}
function flagFilters(){return [['all','All'],['open','Open'],['site_change','Site changes']].concat(isAdm()?[['review','To review'],['charged','Charged'],['nocharge','No charge']]:[]);}
function filterFlags(list,k){
  return list.filter(function(x){var f=x.f;
    if(k==='open')return !f.resolved;if(k==='site_change')return f.type==='site_change';
    if(k==='review'||k==='charged'||k==='nocharge')return chargeOf(f)===k;return true;});
}
function flagTotals(list){
  var t={n:list.length,open:0,charged:0,amount:0,nocharge:0,review:0};
  t.hours=0;list.forEach(function(x){var c=chargeOf(x.f);t.hours+=parseFloat(x.f.hoursSpent)||0;if(!x.f.resolved)t.open++;t[c]++;if(c==='charged')t.amount+=parseFloat(x.f.charge.amount)||0;});
  return t;
}

/* ── the site's Flags tab ── */
function siteFlagsTab(site){
  var all=siteFlagList(site),k=SV.flagF||'all';
  if(!flagFilters().some(function(o){return o[0]===k;}))k='all';
  var list=filterFlags(all,k),t=flagTotals(all),admin=isAdm();
  var cnt=function(key){return filterFlags(all,key).length;};
  var html='<div class="strip" style="justify-content:space-between;align-items:center;margin-bottom:10px">'
    +'<p class="s" style="margin:0">'+pl(t.n,'flag')+' · '+t.open+' open'+(t.hours?' · '+hrsLabel(t.hours)+' spent':'')+(admin?' · <b>'+t.charged+' charged ('+money(t.amount)+')</b> · '+t.nocharge+' no charge · '+t.review+' to review':'')+'</p>'
    +'<span class="strip"><button class="btn ghost mini" onclick="App.siteFlagAdd(R('+reg(site.key)+'))">Add flag</button>'
    +(admin&&all.length?'<button class="btn mini" onclick="App.flagsPDF(R('+reg(site.key)+'))">Print PDF</button>':'')+'</span></div>'
    +'<div class="chips" role="group" aria-label="Show flags" style="margin-bottom:12px">'+flagFilters().map(function(o){return '<button aria-pressed="'+(k===o[0])+'" onclick="App.flagFilter(\''+o[0]+'\')">'+o[1]+' ('+cnt(o[0])+')</button>';}).join('')+'</div>';
  if(!list.length)return html+'<div class="card"><p class="empty">'+(all.length?'No flags match this filter.':'No flags on this site yet. Add one from a lot, or with Add flag above.')+'</p></div>';
  return html+'<div class="flaglist">'+list.map(function(x){
    var f=x.f,c=chargeOf(f),ch=f.charge||{};
    var chPill=c==='charged'?'<span class="pill ok">Charged '+money(ch.amount)+'</span>':c==='nocharge'?'<span class="pill">No charge</span>':'<span class="pill warn">To review</span>';
    return '<div class="flag-row '+h(f.type||'unfinished')+(f.resolved?' done':'')+'">'
      +'<div class="fr-top"><span class="k">'+h(flagTypeLabel(f.type))+'</span><span class="s">'+h(fmtDate(f.createdAt))+'</span></div>'
      +'<div class="fr-main"><b>'+h(x.label)+'</b><p>'+h(f.text)+'</p>'
      +(f.materials?'<p class="s" style="white-space:pre-wrap">Materials: '+h(f.materials)+'</p>':'')
      +(f.photoUrl?'<a href="'+h(f.photoUrl)+'" target="_blank" rel="noopener"><img src="'+h(f.photoUrl)+'" alt="Flag photo" class="fr-photo"></a>':'')
      +'<p class="s">'+h([f.createdBy?'By '+f.createdBy:'',f.resolved?'Done'+(f.resolvedBy?' by '+f.resolvedBy:'')+(f.resolvedAt?' '+fmtDate(f.resolvedAt):''):'Open'].filter(Boolean).join(' · '))+'</p>'
      +(f.resolved&&(f.hoursSpent||f.materialsUsed)?'<p class="s fr-closed">'+(f.hoursSpent?'<b>'+h(hrsLabel(f.hoursSpent))+'</b>':'')+(f.hoursSpent&&f.materialsUsed?' · ':'')+(f.materialsUsed?'Material used: '+h(f.materialsUsed):'')+'</p>':'')
      +(admin&&(ch.note||c!=='review')?'<p class="s">'+(c==='charged'?'Charged':c==='nocharge'?'No charge':'')+(ch.by?' by '+h(ch.by):'')+(ch.at?' '+h(fmtDate(ch.at)):'')+(ch.note?' · '+h(ch.note):'')+'</p>':'')+'</div>'
      +flagAssignHTML(x.key,f)
      +'<div class="strip fr-acts">'+(admin?chPill+'<button class="btn ghost mini" onclick="App.flagCharge(R('+reg({key:x.key,id:f.id,label:x.label})+'))">'+(c==='review'?'Charge or not':'Change')+'</button>':'')
      +(!f.resolved?'<button class="btn mini" onclick="App.resolveFlag(\''+h(x.key)+'\',\''+h(f.id)+'\')">Mark done</button>':'')
      +(x.map?'<button class="btn ghost mini" onclick="App.openLot(\''+h(x.map._id)+'\',\''+h(x.key)+'\')">Open lot</button>':'')+'</div></div>';
  }).join('')+'</div>';
}
App.flagFilter=function(k){SV.flagF=k;renderScreen();};

/* ── add a flag from the site list: pick the lot (or the whole site) ── */
App.siteFlagAdd=function(siteKey){
  var site=buildSites()[siteKey];if(!site)return;
  var opts=[[siteFlagKey(site),'Whole site']];
  site.maps.filter(function(m){return !m._closed;}).forEach(function(m){
    (m.lots||[]).slice().sort(function(a,b){return String(a.block||'').localeCompare(String(b.block||''),undefined,{numeric:true})||(parseFloat(a.num)||0)-(parseFloat(b.num)||0);})
      .forEach(function(l){opts.push([smLotKey(m._id,l),smJobLabel(l)+(site.maps.length>1&&m.name?' ('+m.name+')':'')]);});
  });
  push({type:'addFlag',key:'',pick:opts,site:{key:site.key,builder:site.builder,site:site.site},d:{type:'site_change',text:'',materials:''}});
};

/* ── charge / no charge (admins) ── */
function findFlag(key,id){var ld=D.lotData[key]||{};return (ld.flags||[]).find(function(f){return f.id===id;});}
App.flagCharge=function(ref){
  var f=findFlag(ref.key,ref.id);if(!f)return showToast('That flag is no longer there.',true);
  var c=f.charge||{};
  push({type:'flagCharge',ref:ref,f:f,d:{status:c.status||'charged',amount:c.amount!=null?String(c.amount):'',note:c.note||''}});
};
SHEETS.flagCharge=function(e){
  var opt=function(k,l,sub){return '<button class="lrow choice" aria-pressed="'+(e.d.status===k)+'" onclick="curSheet().d.status=\''+k+'\';rerender()"><span class="lmain"><b>'+l+'</b>'+(sub?'<span class="s">'+sub+'</span>':'')+'</span><span class="chev">'+(e.d.status===k?'✓':'')+'</span></button>';};
  return {title:'Charge for this flag?',sub:e.ref.label+' · '+flagTypeLabel(e.f.type),body:'<div class="sec"><div class="card" style="padding:10px 12px"><p style="margin:0;font-weight:600">'+h(e.f.text)+'</p>'+(e.f.materials?'<p class="s" style="white-space:pre-wrap">Materials: '+h(e.f.materials)+'</p>':'')
      +(e.f.hoursSpent?'<p class="s">Took '+h(hrsLabel(e.f.hoursSpent))+(e.f.resolvedBy?' ('+h(e.f.resolvedBy)+')':'')+'</p>':'')+(e.f.materialsUsed?'<p class="s" style="white-space:pre-wrap">Material used: '+h(e.f.materialsUsed)+'</p>':'')+'</div></div>'
    +'<div class="sec"><div class="card">'+opt('charged','Charge')+opt('no_charge','No charge')+opt('','Not decided yet','Shows as To review')+'</div>'
    +(e.d.status==='charged'?'<div style="margin-top:12px">'+fld('Amount ($, before HST)','amount','text','e.g. 250')+'</div>':'')
    +'<div style="margin-top:12px">'+fld('Note (optional)','note','text',e.d.status==='charged'?'e.g. invoice number, who approved it':'e.g. builder\'s mistake, warranty')+'</div></div>',
    foot:'<button class="btn ghost" onclick="App.pop()">Cancel</button><button class="btn" onclick="App.saveFlagCharge()">Save</button>'};
};
App.saveFlagCharge=async function(){
  var e=curSheet(),d=e.d,amt=parseFloat(String(d.amount||'').replace(/[$,\s]/g,''));
  if(d.status==='charged'&&!(amt>0))return rerender('Enter the amount to charge.');
  var charge=d.status?{status:d.status,amount:d.status==='charged'?Math.round(amt*100)/100:0,note:String(d.note||'').trim(),at:new Date().toISOString(),by:meName()||meUser()}:null;
  var key=e.ref.key,id=e.ref.id;
  var ok=await save(async function(){
    var ref=DB.collection('lot_data').doc(key),snap=await ref.get();if(!snap.exists)throw new Error('That flag is no longer there.');
    var list=(snap.data().flags||[]).map(function(f){if(f.id!==id)return f;var n=Object.assign({},f);if(charge)n.charge=charge;else delete n.charge;return n;});
    await ref.update({flags:list});D.lotData[key]=Object.assign({},snap.data(),{flags:list});
  },charge?(charge.status==='charged'?'Charged '+money(charge.amount):'Marked no charge'):'Back to To review');
  if(ok){popSheet();changed();}
};

/* ── printable PDF of the list as it's filtered on screen ── */
var _logoData=null;
function logoDataURL(){
  if(_logoData)return Promise.resolve(_logoData);
  return fetch('eco-air-logo.png').then(function(r){return r.blob();}).then(function(b){return new Promise(function(ok){var fr=new FileReader();fr.onload=function(){_logoData=fr.result;ok(_logoData);};fr.readAsDataURL(b);});}).catch(function(){return null;});
}
App.flagsPDF=async function(siteKey){
  var site=buildSites()[siteKey];if(!site)return;
  if(!window.jspdf||!window.jspdf.jsPDF)return showToast('The PDF maker didn\'t load. Check your connection and try again.',true);
  var k=SV.flagF||'all',filt=flagFilters().find(function(o){return o[0]===k;})||['all','All'];
  var list=filterFlags(siteFlagList(site),k).slice().sort(function(a,b){return String(a.f.createdAt||'').localeCompare(String(b.f.createdAt||''));});
  var t=flagTotals(list),logo=await logoDataURL();
  var pdf=new window.jspdf.jsPDF({orientation:'landscape',unit:'pt',format:'letter'});
  var W=pdf.internal.pageSize.getWidth(),H=pdf.internal.pageSize.getHeight(),M=36,y=0;
  var GD=[3,56,36],INK=[17,24,39],MUT=[95,107,100],LINE=[210,216,212];
  var header=function(first){
    pdf.setFillColor.apply(pdf,GD);pdf.rect(0,0,W,first?70:40,'F');
    if(logo)try{pdf.addImage(logo,'PNG',M,first?14:8,first?140:84,first?41.5:25);}catch(x){}
    pdf.setTextColor(255,255,255);pdf.setFont('helvetica','bold');pdf.setFontSize(first?18:11);
    pdf.text('Site flags'+(k!=='all'?' - '+filt[1]:''),W-M,first?32:25,{align:'right'});
    if(first){pdf.setFont('helvetica','normal');pdf.setFontSize(10);pdf.text(site.builder+' - '+site.site+'   |   Printed '+new Date().toLocaleDateString('en-CA',{year:'numeric',month:'short',day:'numeric'}),W-M,50,{align:'right'});}
    y=first?92:58;
  };
  var cols=[['Date',62],['Lot',84],['Type',78],['Description',250],['Raised by',70],['Status',64],['Time',46],['Charge',W-2*M-654]];
  var colX=[];var cx=M;cols.forEach(function(c){colX.push(cx);cx+=c[1];});
  var thead=function(){pdf.setFillColor(238,242,239);pdf.rect(M,y-12,W-2*M,18,'F');pdf.setFont('helvetica','bold');pdf.setFontSize(8.5);pdf.setTextColor.apply(pdf,MUT);
    cols.forEach(function(c,i){pdf.text(c[0].toUpperCase(),colX[i]+4,y);});y+=16;};
  header(true);
  // summary
  pdf.setTextColor.apply(pdf,INK);pdf.setFont('helvetica','bold');pdf.setFontSize(11);
  pdf.text(list.length+' flag'+(list.length===1?'':'s')+'   |   '+t.charged+' charged: '+money(t.amount)+'   |   '+t.nocharge+' no charge   |   '+t.review+' to review   |   '+t.open+' still open',M,y);y+=20;
  thead();
  pdf.setFontSize(9);
  list.forEach(function(x,ri){
    var f=x.f,c=chargeOf(f),ch=f.charge||{};
    var desc=String(f.text||'')+(f.materials?'\nMaterials: '+f.materials:'')+(f.materialsUsed?'\nMaterial used: '+f.materialsUsed:'')+(ch.note?'\nNote: '+ch.note:'')+(f.photoUrl?'\n(photo in portal)':'');
    var cells=[fmtDate(f.createdAt),x.label,flagTypeLabel(f.type),desc,f.createdBy||'',f.resolved?'Done'+(f.resolvedBy?'\n'+f.resolvedBy:''):'Open',f.hoursSpent?hrsLabel(f.hoursSpent):'',c==='charged'?money(ch.amount):c==='nocharge'?'No charge':'To review'];
    pdf.setFont('helvetica','normal');
    var lines=cells.map(function(v,i){return pdf.splitTextToSize(String(v||''),cols[i][1]-8);});
    var rh=Math.max.apply(null,lines.map(function(l){return l.length;}))*11+8;
    if(y+rh>H-40){pdf.addPage();header(false);thead();pdf.setFontSize(9);}
    if(ri%2)pdf.setFillColor(248,250,248),pdf.rect(M,y-10,W-2*M,rh,'F');
    lines.forEach(function(l,i){
      pdf.setFont('helvetica',i===7&&c==='charged'||i===1?'bold':'normal');
      pdf.setTextColor.apply(pdf,i===7?(c==='charged'?[22,101,52]:c==='review'?[146,64,14]:MUT):INK);
      pdf.text(l,colX[i]+4,y);
    });
    y+=rh;pdf.setDrawColor.apply(pdf,LINE);pdf.line(M,y-10,W-M,y-10);
  });
  if(!list.length){pdf.setFont('helvetica','normal');pdf.setTextColor.apply(pdf,MUT);pdf.text('No flags match this filter.',M,y+4);y+=20;}
  // total
  if(y+30>H-40){pdf.addPage();header(false);}
  pdf.setFont('helvetica','bold');pdf.setFontSize(12);pdf.setTextColor.apply(pdf,INK);
  pdf.text((t.hours?'Time spent: '+hrsLabel(t.hours)+'      ':'')+'Total charged: '+money(t.amount)+' (before HST)',W-M,y+10,{align:'right'});
  var n=pdf.internal.getNumberOfPages();for(var p=1;p<=n;p++){pdf.setPage(p);pdf.setFont('helvetica','normal');pdf.setFontSize(8);pdf.setTextColor.apply(pdf,MUT);pdf.text('Eco Air Mechanical  |  '+site.site+' site flags  |  Page '+p+' of '+n,W/2,H-18,{align:'center'});}
  var name=('Site flags - '+site.builder+' - '+site.site+(k!=='all'?' - '+filt[1]:'')).replace(/[\\\/:*?"<>|]+/g,' ')+'.pdf';
  pdf.save(name);showToast('Downloaded '+name);
};
