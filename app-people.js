/* Eco Air Portal v2 - every work order and invoice belongs to a profile.
 *
 * A typed name ("Jignesh", "Jignesh Lad", "ECOP AIR") is resolved to a person in People, or to the
 * company itself, through:
 *   1. the person's own name or @username, then
 *   2. the company's name map (meta/name_map), which admins fill in on the Match names screen.
 * Saving a work order or an invoice stamps installerUser and writes the person's proper name,
 * so the rest of the app, which matches on names, sees one name per person.
 * Matching old records rewrites their names the same way. */

D.nameMap={};
var COMPANY_KEY='_company',NOPERSON_KEY='_none';
function normName(n){return String(n||'').toLowerCase().replace(/\s+/g,' ').trim();}
async function loadNameMap(){var s=await getSafe(DB.collection('meta').doc('name_map').get(),'name map');D.nameMap=(s&&s.exists&&s.data().map)||{};}
function activeMembers(){return (D.members||[]).filter(function(m){return m.active!==false;});}

// The person (or the company) a typed name stands for, or null when nobody has matched it yet.
function personOf(name){
  var k=normName(name);if(!k||k==='—')return null;
  var ms=D.members||[];
  var m=ms.find(function(x){return normName(x.name)===k||normName(x.username)===k||normName('@'+x.username)===k;});
  if(m)return {username:m.username,name:m.name};
  var to=D.nameMap[k];
  if(to===COMPANY_KEY)return {username:COMPANY_KEY,name:coInvoiceName()};
  if(to===NOPERSON_KEY)return {username:NOPERSON_KEY,name:String(name).trim()};
  if(to){m=ms.find(function(x){return x.username===to;});if(m)return {username:m.username,name:m.name};}
  return null;
}
// A stable key for grouping: the profile when known, otherwise the typed name.
function personKey(name){var p=personOf(name);return p?'@'+p.username:'?'+normName(name);}
function personLabel(name){var p=personOf(name);return p?p.name:String(name||'').trim();}

// Work orders: staff always file under themselves; admins file under whoever they typed.
function linkWOToProfile(wo){
  if(!wo)return wo;
  if(!isAdm()){wo.installer=meName();wo.installerUser=meUser();return wo;}
  var p=personOf(wo.installer||(wo.formData&&wo.formData.fi));
  if(p&&p.username!==NOPERSON_KEY){wo.installer=p.name;wo.installerUser=p.username;}
  return wo;
}
// Invoices: the "from" person, each lot's installer and each payee.
function linkInvoiceToProfile(inv){
  if(!inv)return inv;
  var fix=function(n){var p=personOf(n);return p&&p.username!==NOPERSON_KEY?p:null;};
  var p=fix(inv.installer);
  if(p){inv.installer=p.name;inv.installerUser=p.username;}
  else if(!isAdm()){inv.installer=meName();inv.installerUser=meUser();}
  (inv.lots||[]).forEach(function(l){var q=fix(l.installer);if(q){l.installer=q.name;l.installerUser=q.username;}});
  (inv.payees||[]).forEach(function(x){var q=fix(x.name);if(q){x.name=q.name;x.user=q.username;}});
  return inv;
}

/* ───────────────────────── Match names (admin) ───────────────────────── */
function collectNames(){
  var seen={};
  var add=function(n,where){var k=normName(n);if(!k||k==='—')return;var s=seen[k]=seen[k]||{key:k,label:String(n).trim(),wos:0,invoices:0};s[where]++;};
  (D.wos||[]).filter(function(w){return !w._deleted;}).forEach(function(w){add(woInstaller(w),'wos');});
  (D.invoices||[]).forEach(function(i){add(getInvInstaller(i),'invoices');(i.lots||[]).forEach(function(l){if(normName(l.installer)!==normName(getInvInstaller(i)))add(l.installer,'invoices');});(i.payees||[]).forEach(function(p){add(p.name,'invoices');});});
  return Object.values(seen).sort(function(a,b){return (b.wos+b.invoices)-(a.wos+a.invoices);});
}
function unmatchedCount(){return collectNames().filter(function(n){return !personOf(n.label);}).length;}

App.matchNames=async function(){
  push({type:'matchNames',live:true,d:{},running:false});
  await Promise.all([loadMembers(),loadNameMap(),loadInvoices()]);
  var e=STACK.find(function(x){return x.type==='matchNames';});
  if(e){collectNames().forEach(function(n){var exact=(D.members||[]).find(function(m){return normName(m.name)===n.key||normName(m.username)===n.key;});
    e.d[n.key]=exact?'@'+exact.username:(D.nameMap[n.key]===COMPANY_KEY?COMPANY_KEY:D.nameMap[n.key]===NOPERSON_KEY?NOPERSON_KEY:D.nameMap[n.key]?'@'+D.nameMap[n.key]:'');});}
  rerender();
};
SHEETS.matchNames=function(e){
  var names=collectNames().sort(function(a,b){return (!!e.d[a.key])-(!!e.d[b.key]);}),mem=activeMembers().slice().sort(function(a,b){return String(a.name).localeCompare(String(b.name));});
  var open=names.filter(function(n){return !e.d[n.key];}).length;
  var row=function(n){
    var exact=(D.members||[]).some(function(m){return normName(m.name)===n.key||normName(m.username)===n.key;});
    var v=e.d[n.key]||'';
    var opts='<option value="">Pick who this is…</option>'+mem.map(function(m){return '<option value="@'+h(m.username)+'" '+(v==='@'+m.username?'selected':'')+'>'+h(m.name)+'</option>';}).join('')
      +'<option value="'+COMPANY_KEY+'" '+(v===COMPANY_KEY?'selected':'')+'>The company ('+h(coInvoiceName())+')</option>'
      +'<option value="'+NOPERSON_KEY+'" '+(v===NOPERSON_KEY?'selected':'')+'>Not a person here, leave as typed</option>';
    return '<div class="lrow" style="align-items:center;gap:12px"><div class="lmain" style="flex:1"><span class="top"><b>'+h(n.label)+'</b>'+(v?'':'<span class="pill warn">Not matched</span>')+'</span><span class="s">'+[n.wos?pl(n.wos,'work order'):'',n.invoices?pl(n.invoices,'invoice'):''].filter(Boolean).join(' · ')+'</span></div>'
      +(exact?'<span class="s">→ '+h(personLabel(n.label))+'</span>':'<select aria-label="Who is '+h(n.label)+'" style="max-width:52%" onchange="App.matchPick(R('+reg(n.key)+'),this.value)">'+opts+'</select>')+'</div>';
  };
  return {title:'Match names to people',
    body:'<div class="sec"><p class="s">Every name typed on a work order or invoice, with how often it appears. Point each one at the person it means. Saving rewrites those records under that person\'s profile, so each person shows once. Someone missing? Invite them in People first.</p>'
      +(open?'<p class="s"><b>'+pl(open,'name')+' still to match.</b></p>':'')+'</div>'
      +'<div class="sec"><div class="card">'+(names.map(row).join('')||'<p class="empty">No names yet.</p>')+'</div></div>',
    foot:'<button class="btn ghost" onclick="App.pop()">Close</button><button class="btn" '+(e.running?'disabled':'')+' onclick="App.saveMatches()">'+(e.running?'Saving…':'Save and update records')+'</button>'};
};
App.matchPick=function(k,v){curSheet().d[k]=v;rerender();};
App.saveMatches=async function(){
  var e=curSheet();if(e.running)return;e.running=true;rerender();
  try{
    var map=Object.assign({},D.nameMap);
    Object.keys(e.d).forEach(function(k){var v=e.d[k];if(!v)return;
      var exact=(D.members||[]).some(function(m){return normName(m.name)===k||normName(m.username)===k;});if(exact)return;
      map[k]=v.charAt(0)==='@'?v.slice(1):v;});
    await DB.collection('meta').doc('name_map').set({map:map,updatedAt:new Date().toISOString(),updatedBy:meName()});
    D.nameMap=map;
    var n=await relinkRecords();
    _logActivity('names_matched',n+' records');
    showToast('Saved. '+pl(n,'record')+' now filed under the right person.');
    e.running=false;popSheet();loadInvoices().then(changed);
  }catch(x){e.running=false;rerender('Could not save: '+x.message);}
};
// Rewrite names on old records to the person's profile. Returns how many records changed.
async function relinkRecords(){
  var writes=[];
  var wo=function(coll,list){list.forEach(function(w){var p=personOf(woInstaller(w));if(!p||p.username===NOPERSON_KEY)return;
    if(w.installer===p.name&&w.installerUser===p.username)return;
    writes.push({ref:DB.collection(coll).doc(w._id),data:{installer:p.name,installerUser:p.username}});});};
  wo('saved_workorder',D.wos||[]);
  var pl2=await getSafe(DB.collection('pending_lots').get(),'pending lots');
  if(pl2)wo('pending_lots',snapList(pl2,'_id'));
  var invs=await getSafe(DB.collection('invoices').get(),'invoices');
  (invs?snapList(invs,'_id'):[]).forEach(function(i){
    var before=JSON.stringify([i.installer,i.installerUser,i.lots,i.payees]);
    var c=JSON.parse(JSON.stringify({installer:i.installer||getInvInstaller(i)||'',installerUser:i.installerUser||null,lots:i.lots||[],payees:i.payees||[]}));
    var p=personOf(c.installer);if(p&&p.username!==NOPERSON_KEY){c.installer=p.name;c.installerUser=p.username;}
    c.lots.forEach(function(l){var q=personOf(l.installer);if(q&&q.username!==NOPERSON_KEY){l.installer=q.name;l.installerUser=q.username;}});
    c.payees.forEach(function(x){var q=personOf(x.name);if(q&&q.username!==NOPERSON_KEY){x.name=q.name;x.user=q.username;}});
    if(JSON.stringify([c.installer,c.installerUser,c.lots,c.payees])!==before){if(c.installerUser==null)delete c.installerUser;writes.push({ref:DB.collection('invoices').doc(i._id),data:c});}
  });
  for(var k=0;k<writes.length;k+=400){var b=DB.batch();writes.slice(k,k+400).forEach(function(w){b.update(w.ref,w.data);});await b.commit();}
  return writes.length;
}
