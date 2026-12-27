/* Eco Air Portal v2 - price rates (admins).
 * Edits meta/prices, the same price list the work order builder reads. New work orders use the new
 * prices; work orders already saved keep the prices they were made with. Every save keeps a copy of
 * the list in price_history, so a change can be looked up later. */

var PRICE_SECTIONS=[
  ['rough_ra','Rough-in · Return air'],['rough_du','Rough-in · Ductwork and stacks'],['rough_vl','Rough-in · Venting'],
  ['rough_vr','Rough-in · Vent extras'],['rough_o','Rough-in · Options'],
  ['bsmt_sa','Basement · Supply air'],['bsmt_ra','Basement · Return air'],['bsmt_el','Basement · Extras (left column)'],
  ['bsmt_er','Basement · Extras (right column)'],['bsmt_o','Basement · Options'],
  ['hiv_trunk','Hi-Velocity · Trunk'],['hiv_del','Hi-Velocity · Delivery'],['hiv_wall','Hi-Velocity · Wall boxes'],
  ['hiv_flex','Hi-Velocity · Flex'],['hiv_bsmt','Hi-Velocity · Basement'],['hiv_add','Hi-Velocity · Add-ons']
];
var TIER_LABELS={standard:'Standard',oneof:'One-off',custom:'Custom',hiv:'Hi-Velocity'};

App.prices=function(){
  if(!isAdm())return showToast('Only admins can change price rates.',true);
  var p=JSON.parse(JSON.stringify(S.prices||_DEFAULT_PRICES));
  push({type:'prices',p:p,orig:JSON.stringify(p),open:{}});
};
function priceChanges(e){
  var a=JSON.parse(e.orig),b=e.p,n=0;
  ['effectiveDate','vehPct','hivVehPct'].forEach(function(k){if(String(a[k])!==String(b[k]))n++;});
  Object.keys(TIER_LABELS).forEach(function(t){['rr','rb'].forEach(function(k){if(((a.rates||{})[t]||{})[k]!==((b.rates||{})[t]||{})[k])n++;});});
  PRICE_SECTIONS.forEach(function(s){var x=a[s[0]]||[],y=b[s[0]]||[];var len=Math.max(x.length,y.length);
    for(var i=0;i<len;i++)if(JSON.stringify(x[i])!==JSON.stringify(y[i]))n++;});
  return n;
}
function moneyIn(v,on){return '<input type="number" inputmode="decimal" step="0.01" min="0" value="'+h(v==null?'':v)+'" style="width:110px" onchange="'+on+'">';}
SHEETS.prices=function(e){
  var p=e.p,ch=priceChanges(e);
  var tiers='<div class="card"><div class="stat" style="font-weight:700"><div>Tier</div><div style="display:flex;gap:12px"><span style="width:110px">Rough-in rate</span><span style="width:110px">Basement rate</span></div></div>'
    +Object.keys(TIER_LABELS).filter(function(t){return p.rates&&p.rates[t];}).map(function(t){var r=p.rates[t];
      return '<div class="stat"><div>'+h(TIER_LABELS[t])+'</div><div style="display:flex;gap:12px">'+moneyIn(r.rr,"App.prTier('"+t+"','rr',this.value)")+moneyIn(r.rb,"App.prTier('"+t+"','rb',this.value)")+'</div></div>';}).join('')+'</div>'
    +'<p class="s">Lines marked "tier rate" are priced by these rates, not by their own price.</p>';
  var section=function(s){
    var key=s[0],items=p[key]||[];if(!items.length&&!e.open[key])return '';
    var open=!!e.open[key];
    var head='<button class="lrow" style="width:100%;background:none;border:0;text-align:left;cursor:pointer" aria-expanded="'+open+'" onclick="App.prOpen(\''+key+'\')"><span class="lmain"><span class="top"><b>'+h(s[1])+'</b></span><span class="s">'+pl(items.length,'line')+'</span></span><span class="chev">'+(open?'▾':'›')+'</span></button>';
    if(!open)return '<div class="card" style="margin-bottom:10px">'+head+'</div>';
    var rows=items.map(function(it,i){
      var price=it.r?'<span class="pill">tier rate</span>'
        :it.pct!=null?'<span style="display:flex;align-items:center;gap:6px"><input type="number" step="0.1" min="0" value="'+h(it.pct)+'" style="width:80px" onchange="App.prItem(\''+key+'\','+i+',\'pct\',this.value)">%</span>'
        :it.fl!=null?moneyIn(it.fl,"App.prItem('"+key+"',"+i+",'fl',this.value)")
        :moneyIn(it.p,"App.prItem('"+key+"',"+i+",'p',this.value)");
      return '<div class="stat" style="gap:10px"><div style="flex:1"><input value="'+h(it.n)+'" aria-label="Line name" style="width:100%" onchange="App.prItem(\''+key+'\','+i+',\'n\',this.value)"></div>'+price
        +(it.r||it.id||it.stk?'':'<button class="btn ghost mini" aria-label="Remove '+h(it.n)+'" onclick="App.prRemove(\''+key+'\','+i+')">✕</button>')+'</div>';
    }).join('');
    return '<div class="card" style="margin-bottom:10px">'+head+rows+'<div class="stat"><button class="btn ghost mini" onclick="App.prAdd(\''+key+'\')">+ Add a line</button></div></div>';
  };
  return {title:'Price rates',wide:true,
    body:'<div class="sec"><p class="s">New work orders use these prices as soon as you save. Work orders already saved keep the prices they were made with.</p>'
      +'<label class="field">Effective date<input value="'+h(p.effectiveDate||'')+'" onchange="App.prTop(\'effectiveDate\',this.value)"></label>'
      +'<div style="display:flex;gap:12px;flex-wrap:wrap"><label class="field">Vehicle allowance %<input type="number" step="0.1" min="0" value="'+h(p.vehPct)+'" style="width:120px" onchange="App.prTop(\'vehPct\',this.value)"></label>'
      +'<label class="field">Hi-Velocity vehicle %<input type="number" step="0.1" min="0" value="'+h(p.hivVehPct)+'" style="width:120px" onchange="App.prTop(\'hivVehPct\',this.value)"></label></div></div>'
      +'<div class="sec"><h3>Rate tiers</h3>'+tiers+'</div>'
      +'<div class="sec"><h3>Line prices</h3>'+PRICE_SECTIONS.map(section).join('')+'</div>',
    foot:'<button class="btn ghost" onclick="App.pop()">Cancel</button><button class="btn" '+(ch?'':'disabled')+' onclick="App.savePrices()">'+(ch?'Save '+pl(ch,'change'):'No changes')+'</button>'};
};
function prNum(v){var n=parseFloat(v);return isNaN(n)||n<0?null:Math.round(n*100)/100;}
App.prOpen=function(k){var e=curSheet();e.open[k]=!e.open[k];rerender();};
App.prTop=function(k,v){var e=curSheet();if(k==='effectiveDate')e.p[k]=String(v).trim();else{var n=prNum(v);if(n==null)return rerender('Enter a number.');e.p[k]=n;}rerender();};
App.prTier=function(t,k,v){var n=prNum(v);if(n==null)return rerender('Enter a price.');curSheet().p.rates[t][k]=n;rerender();};
App.prItem=function(sec,i,f,v){
  var it=curSheet().p[sec][i];
  if(f==='n'){var s=String(v).trim();if(!s)return rerender('A line needs a name.');it.n=s;}
  else{var n=prNum(v);if(n==null)return rerender('Enter a number.');it[f]=n;if(f==='pct')it.s=n+'%';if(f==='fl')it.s='$'+n.toFixed(2);}
  rerender();
};
App.prAdd=function(sec){var e=curSheet();e.p[sec]=e.p[sec]||[];e.p[sec].push({n:'New line',p:0});e.open[sec]=true;rerender();};
App.prRemove=async function(sec,i){
  var e=curSheet(),it=e.p[sec][i];
  var ok=await ask('Remove '+h(it.n)+'?','It won\'t show on new work orders. Work orders already saved keep it.',[{label:'Cancel',value:false,style:'ghost'},{label:'Remove',value:true,style:'danger'}]);
  if(!ok)return;e.p[sec].splice(i,1);rerender();
};
App.savePrices=async function(){
  var e=curSheet(),n=priceChanges(e);if(!n)return;
  var ok=await ask('Save '+pl(n,'price change')+'?','New work orders use the new prices straight away. Saved work orders don\'t change.',[{label:'Cancel',value:false,style:'ghost'},{label:'Save prices',value:true}]);
  if(!ok)return;
  var p=JSON.parse(JSON.stringify(e.p));
  if(await save(async function(){
    await DB.collection('meta').doc('prices').set(p);
    await DB.collection('price_history').add({at:new Date().toISOString(),by:meName(),byUser:meUser(),changes:n,prices:p}).catch(function(){});
  },'Prices saved')){
    S.prices=p;_logActivity('prices_changed',pl(n,'change')+(p.effectiveDate?' · effective '+p.effectiveDate:''));popSheet();
  }
};
