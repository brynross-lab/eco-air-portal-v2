/* Tickets and permits on every person's profile: work permit and safety training, with expiry
 * dates and a photo of the card.
 *
 *   companies/{cid}/credentials/{uid}        { items:[{id,type,label,number,issued,expires,photoUrl,photoPath}], updatedAt }
 *   Storage credentials/{cid}/{uid}/…        photos of the cards
 *
 * Only the person and their company's admins can see them (firestore.rules, storage.rules).
 * In a free member workspace that's only the member. They never go on a work order or invoice. */

var TICKET_TYPES=[
  {id:'wah',label:'Working at heights',years:3,hint:'Valid 3 years in Ontario, then a refresher'},
  {id:'whmis',label:'WHMIS'},
  {id:'firstaid',label:'First aid and CPR'},
  {id:'chainsaw',label:'Chainsaw'},
  {id:'permit',label:'Work permit',privateNote:true},
  {id:'other',label:'Other ticket or licence'}
];
var SOON_DAYS=60;
var TK={mine:null,people:{}};   // people: uid -> items (admins only)

function ticketType(id){return TICKET_TYPES.find(function(t){return t.id===id;})||TICKET_TYPES[TICKET_TYPES.length-1];}
function ticketName(t){return t.type==='other'&&t.label?t.label:ticketType(t.type).label;}
function daysLeft(t){if(!t.expires)return null;return Math.round((parseISO(t.expires)-parseISO(todayISO()))/864e5);}
function ticketState(t){var d=daysLeft(t);if(d==null)return {k:'none',label:'No expiry',cls:''};if(d<0)return {k:'expired',label:'Expired',cls:'bad'};if(d<=SOON_DAYS)return {k:'soon',label:'Expires in '+pl(d,'day'),cls:'warn'};return {k:'ok',label:'Valid',cls:'ok'};}
function ticketsNeedingAttention(items){return (items||[]).filter(function(t){var s=ticketState(t).k;return s==='expired'||s==='soon';});}

async function loadMyTickets(){
  if(!CURRENT_USER)return;
  var d=await getSafe(DB.collection('credentials').doc(CURRENT_USER.uid).get(),'tickets');
  TK.mine=d&&d.exists?(d.data().items||[]):[];
}
async function loadPeopleTickets(){
  if(!isAdm()||isSolo())return;
  var s=await getSafe(DB.collection('credentials').get(),'tickets');
  TK.people={};if(s)s.docs.forEach(function(d){TK.people[d.id]=d.data().items||[];});
}
async function saveTickets(uid,items){
  await DB.collection('credentials').doc(uid).set({items:items,updatedAt:new Date().toISOString(),updatedBy:CURRENT_USER.uid});
  if(uid===CURRENT_USER.uid)TK.mine=items;
  if(TK.people)TK.people[uid]=items;
}

/* ───────────────────────── screens ───────────────────────── */
function ticketRows(items,uid){
  items=(items||[]).slice().sort(function(a,b){var x=daysLeft(a),y=daysLeft(b);return (x==null?1e9:x)-(y==null?1e9:y);});
  if(!items.length)return '<p class="empty">No tickets added yet.</p>';
  return items.map(function(t){
    var st=ticketState(t);
    return '<div class="lrow"><button class="lmain" onclick="App.editTicket(\''+h(uid)+'\',\''+h(t.id)+'\')"><span class="top"><b>'+h(ticketName(t))+'</b><span class="pill '+st.cls+'">'+h(st.label)+'</span></span>'
      +'<span class="s">'+h([t.expires?'Expires '+fmtDate(t.expires):'',t.issued?'Issued '+fmtDate(t.issued):'',t.photoUrl?'Card photo saved':''].filter(Boolean).join(' · '))+'</span></button><span class="chev">›</span></div>';
  }).join('');
}
App.myTickets=async function(){push({type:'tickets',uid:CURRENT_USER.uid,live:true});if(TK.mine==null)await loadMyTickets();rerender();};
App.personTickets=async function(uid){push({type:'tickets',uid:uid,live:true});await loadPeopleTickets();rerender();};
function ticketsFor(uid){return uid===CURRENT_USER.uid?(TK.mine||[]):(TK.people[uid]||[]);}
SHEETS.tickets=function(e){
  var mine=e.uid===CURRENT_USER.uid,m=mine?null:D.members.find(function(x){return x.uid===e.uid;});
  var items=ticketsFor(e.uid),loading=mine?TK.mine==null:false;
  return {title:mine?'My tickets':'Tickets · '+(m?m.name:''),
    body:'<div class="sec"><p class="s">'+(isSolo()?'Only you can see these.':mine?'Only you and '+h(COMPANY.name||'your company')+'\'s admins can see these.':'Only '+h(m?m.name:'they')+' and admins can see these.')+'</p>'
      +'<div class="card">'+(loading?'<p class="empty">Loading…</p>':ticketRows(items,e.uid))+'</div></div>',
    foot:'<button class="btn" onclick="App.editTicket(\''+h(e.uid)+'\')">Add a ticket</button>'};
};
App.editTicket=function(uid,id){
  var t=id?ticketsFor(uid).find(function(x){return x.id===id;}):null;
  push({type:'ticket',uid:uid,id:id||null,d:t?JSON.parse(JSON.stringify(t)):{type:'wah',label:'',number:'',issued:'',expires:''},file:null,preview:t&&t.photoUrl||''});
};
SHEETS.ticket=function(e){
  var d=e.d,tt=ticketType(d.type),isPermit=d.type==='permit';
  return {title:e.id?ticketName(d):'Add a ticket',
    body:'<div class="sec">'
      +'<label class="field">What it is<select onchange="App.ticketType(this.value)">'+TICKET_TYPES.map(function(x){return '<option value="'+x.id+'" '+(x.id===d.type?'selected':'')+'>'+h(x.label)+'</option>';}).join('')+'</select></label>'
      +(d.type==='other'?fld('Name of the ticket or licence','label'):'')
      +(isPermit?'':fld('Card or certificate number (optional)','number'))
      +'<label class="field">Date '+(isPermit?'issued':'completed')+'<input type="date" value="'+h(d.issued||'')+'" onchange="App.ticketIssued(this.value)"></label>'
      +'<label class="field">Expiry date<input type="date" value="'+h(d.expires||'')+'" onchange="App.setD(\'expires\',this.value)"></label>'
      +(tt.hint?'<p class="s">'+h(tt.hint)+'. The expiry fills in from the date you completed it.</p>':'')
      +(isPermit?'<p class="s">Only the expiry date and, if you want, a photo. No permit number is needed here, and it never appears on a work order or invoice.</p>':'')
      +'<label class="field">Photo of the card (optional)<input type="file" accept="image/*,application/pdf" capture="environment" onchange="App.ticketPhoto(this)"></label>'
      +(e.preview?(/^data:application\/pdf|\.pdf(\?|$)/i.test(e.preview)?'<p class="s"><a href="'+h(e.preview)+'" target="_blank" rel="noopener">Open the saved PDF</a></p>':'<img src="'+h(e.preview)+'" alt="Card photo" style="max-width:100%;border-radius:10px;margin-top:6px">'):'')
      +'</div>'
      +(e.id?'<div class="sec"><button class="btn danger wide" onclick="App.deleteTicket()">Remove this ticket</button></div>':''),
    foot:'<button class="btn ghost" onclick="App.pop()">Cancel</button><button class="btn" id="tkBtn" onclick="App.saveTicket()">Save</button>'};
};
App.ticketType=function(v){var d=curSheet().d;d.type=v;if(d.issued&&!d.expires)App.ticketIssued(d.issued,true);rerender();};
App.ticketIssued=function(v,quiet){
  var d=curSheet().d;d.issued=v;var tt=ticketType(d.type);
  if(v&&tt.years){var x=parseISO(v);x.setFullYear(x.getFullYear()+tt.years);d.expires=isoLocal(x);}
  if(!quiet)rerender();
};
App.ticketPhoto=function(inp){
  var f=inp.files&&inp.files[0];if(!f)return;
  if(f.size>10*1024*1024){showToast('That file is over 10 MB. Use a smaller photo.',true);return;}
  var e=curSheet();e.file=f;var r=new FileReader();r.onload=function(ev){e.preview=ev.target.result;rerender();};r.readAsDataURL(f);
};
App.saveTicket=async function(){
  var e=curSheet(),d=e.d;
  if(d.type==='other'&&!String(d.label||'').trim())return rerender('Enter the name of the ticket.');
  if(!d.expires&&!d.issued&&!e.file&&!e.preview)return rerender('Add a date or a photo of the card.');
  if(d.expires&&d.issued&&d.expires<d.issued)return rerender('The expiry date is before the date it was issued.');
  var btn=document.getElementById('tkBtn');if(btn){btn.disabled=true;btn.textContent='Saving…';}
  var ok=await save(async function(){
    var t={id:e.id||('t'+Date.now().toString(36)),type:d.type,label:d.type==='other'?String(d.label).trim().slice(0,80):'',
      number:d.type==='permit'?'':String(d.number||'').trim().slice(0,60),issued:normDate(d.issued),expires:normDate(d.expires),
      photoUrl:d.photoUrl||'',photoPath:d.photoPath||'',updatedAt:new Date().toISOString()};
    if(e.file){
      if(!RAW_STORAGE)throw new Error('File storage is not available.');
      var ext=(e.file.name.match(/\.[a-z0-9]+$/i)||['.jpg'])[0].toLowerCase();
      var path='credentials/'+COMPANY.id+'/'+e.uid+'/'+t.id+'-'+Date.now()+ext;
      var up=await RAW_STORAGE.ref(path).put(e.file,{contentType:e.file.type||'image/jpeg'});
      if(t.photoPath&&t.photoPath!==path)RAW_STORAGE.ref(t.photoPath).delete().catch(function(){});
      t.photoUrl=await up.ref.getDownloadURL();t.photoPath=path;
    }
    var items=ticketsFor(e.uid).filter(function(x){return x.id!==t.id;}).concat([t]);
    await saveTickets(e.uid,items);
  },'Ticket saved');
  if(ok){popSheet();changed();}else if(btn){btn.disabled=false;btn.textContent='Save';}
};
App.deleteTicket=async function(){
  var e=curSheet(),t=ticketsFor(e.uid).find(function(x){return x.id===e.id;});if(!t)return;
  var yes=await ask('Remove '+h(ticketName(t))+'?','The dates and the photo are deleted.',[{label:'Cancel',value:false,style:'ghost'},{label:'Remove',value:true,style:'danger'}]);
  if(!yes)return;
  var ok=await save(async function(){
    await saveTickets(e.uid,ticketsFor(e.uid).filter(function(x){return x.id!==t.id;}));
    if(t.photoPath&&RAW_STORAGE)RAW_STORAGE.ref(t.photoPath).delete().catch(function(){});
  },'Removed');
  if(ok){popSheet();changed();}
};

/* ───────────────────────── where they show up ───────────────────────── */
// Home: a nudge when one of your own tickets is expired or close.
function ticketHomeCard(){
  var need=ticketsNeedingAttention(TK.mine);if(!need.length)return '';
  var t=need.sort(function(a,b){return daysLeft(a)-daysLeft(b);})[0],st=ticketState(t);
  return '<div class="blk"><div class="card"><div class="lrow"><span class="dot '+(st.k==='expired'?'bad':'warn')+'"></span><button class="lmain" onclick="App.myTickets()"><b>'+h(ticketName(t)+(st.k==='expired'?' has expired':' expires '+fmtDate(t.expires)))+'</b><span class="s">'+(need.length>1?h(pl(need.length,'ticket'))+' need attention · ':'')+'Update it in My tickets</span></button><span class="chev">›</span></div></div></div>';
}
var _tkHome=SCREENS.home;
SCREENS.home=function(){
  var html=_tkHome();var card=ticketHomeCard();if(!card)return html;
  var i=html.indexOf('</h1>');return i<0?card+html:html.slice(0,i+5)+card+html.slice(i+5);
};
// More: everyone gets My tickets.
var _tkMore=SCREENS.more;
SCREENS.more=function(){
  var html=_tkMore();
  var need=ticketsNeedingAttention(TK.mine).length;
  var row='<div class="lrow"><button class="lmain" onclick="App.myTickets()"><span class="top"><b>My tickets</b>'+(need?'<span class="pill bad">'+need+'</span>':'')+'</span><span class="s">Work permit, working at heights, WHMIS, first aid</span></button><span class="chev">›</span></div>';
  var at=html.indexOf('<div class="lrow"><button class="lmain" onclick="App.logbook()">');
  if(at<0)at=html.indexOf('</div></div>');
  return html.slice(0,at)+row+html.slice(at);
};
// People: who has a ticket expired or expiring, and each person's tickets.
if(SHEETS.staff){
  var _tkStaff=SHEETS.staff;
  SHEETS.staff=function(e){
    var v=_tkStaff(e);if(!TK.peopleLoaded){TK.peopleLoaded=true;loadPeopleTickets().then(rerender);}
    var bad=D.members.filter(function(m){return m.active!==false&&ticketsNeedingAttention(TK.people[m.uid]).length;});
    if(bad.length)v.body='<div class="sec"><h3>Tickets to renew</h3><div class="card">'+bad.map(function(m){
      var n=ticketsNeedingAttention(TK.people[m.uid]);
      return '<div class="lrow"><span class="dot bad"></span><button class="lmain" onclick="App.personTickets(\''+h(m.uid)+'\')"><b>'+h(m.name)+'</b><span class="s">'+h(n.map(function(t){return ticketName(t)+' · '+ticketState(t).label.toLowerCase();}).join(', '))+'</span></button><span class="chev">›</span></div>';
    }).join('')+'</div></div>'+v.body;
    return v;
  };
}
if(SHEETS.memberDetail){
  var _tkMember=SHEETS.memberDetail;
  SHEETS.memberDetail=function(e){
    var v=_tkMember(e),items=TK.people[e.uid]||[],need=ticketsNeedingAttention(items).length;
    v.body='<div class="sec"><h3>Tickets and permits</h3><div class="card"><div class="lrow"><button class="lmain" onclick="App.personTickets(\''+h(e.uid)+'\')"><span class="top"><b>'+h(items.length?pl(items.length,'ticket'):'None added yet')+'</b>'+(need?'<span class="pill bad">'+need+' to renew</span>':'')+'</span><span class="s">See, add or update their tickets</span></button><span class="chev">›</span></div></div></div>'+v.body;
    return v;
  };
}
// Load your own tickets after sign-in, alongside everything else.
var _tkLoadAll=loadAll;
loadAll=function(){TK.mine=null;TK.people={};TK.peopleLoaded=false;var p=_tkLoadAll();loadMyTickets().then(changed);return p;};
