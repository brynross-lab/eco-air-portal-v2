/* Eco Air Portal v2 · site buildings
   Two faster ways to mark lots on a site plan:
   1. Building tool (Mark lots → Building): tap the two front corners of a row of townhomes and one
      point on the back, type the unit numbers ("54-61", or "127-133" behind "82-88" for back-to-back),
      and the row is split into equal lots, at any angle.
   2. Auto-detect (admins): Claude reads the plan, finds numbered buildings and single lots, and drafts
      them on the map in orange. Fix or remove any draft, then Save all.
   Lots are saved the same way as hand-marked ones: a box (x,y,w,h, 0-1 of the plan) plus the outline pts. */

// "54-61" → 54..61, "61-54" → 61..54, "7, 8, 9" → [7,8,9], "A1-A4" → A1..A4. Order is kept as typed.
function parseUnits(str){
  var out=[];
  String(str||'').split(/[,;\s]+/).filter(Boolean).forEach(function(tok){
    var m=tok.match(/^([A-Za-z]*)(\d+)\s*[-–]\s*([A-Za-z]*)(\d+)$/);
    if(m&&(!m[3]||m[3]===m[1])){
      var a=parseInt(m[2],10),b=parseInt(m[4],10),step=a<=b?1:-1;
      if(Math.abs(b-a)>200)return;
      for(var n=a;step>0?n<=b:n>=b;n+=step)out.push(m[1]+n);
    }else out.push(tok);
  });
  return out;
}

// geometry from three points in plan pixels: p1→p2 is the front edge (first unit at p1), p3 is on the back
function bldFrame(g){
  var dx=g.p2.x-g.p1.x,dy=g.p2.y-g.p1.y,L=Math.hypot(dx,dy)||1,ux=dx/L,uy=dy/L,nx=-uy,ny=ux;
  var D=(g.p3.x-g.p1.x)*nx+(g.p3.y-g.p1.y)*ny;if(D<0){nx=-nx;ny=-ny;D=-D;}
  return {L:L,D:D||1,ux:ux,uy:uy,nx:nx,ny:ny,ox:g.p1.x,oy:g.p1.y};
}
function bldPt(f,a,b){return {x:f.ox+f.ux*a+f.nx*b,y:f.oy+f.uy*a+f.ny*b};}
// one cell per unit: front row runs along the front edge, back row (if any) behind it
function bldCells(g,front,back){
  var f=bldFrame(g),rows=[[front,0,back&&back.length?f.D/2:f.D]];
  if(back&&back.length)rows.push([back,f.D/2,f.D]);
  var cells=[];
  rows.forEach(function(r){var units=r[0],n=units.length;if(!n)return;
    units.forEach(function(u,i){var a0=f.L*i/n,a1=f.L*(i+1)/n;
      cells.push({num:u,P:[bldPt(f,a0,r[1]),bldPt(f,a1,r[1]),bldPt(f,a1,r[2]),bldPt(f,a0,r[2])]});});
  });
  return cells;
}
function cellsToLots(cells,dw,dh,extra){
  var cl=function(v){return Math.round(Math.max(0,Math.min(1,v))*100000)/100000;};
  return cells.map(function(c){
    var pts=c.P.map(function(p){return {x:cl(p.x/dw),y:cl(p.y/dh)};});
    var xs=pts.map(function(p){return p.x;}),ys=pts.map(function(p){return p.y;});
    var x0=Math.min.apply(null,xs),y0=Math.min.apply(null,ys);
    var lot={x:x0,y:y0,w:Math.max.apply(null,xs)-x0,h:Math.max.apply(null,ys)-y0,pts:pts,num:String(c.num)};
    if(extra.block)lot.block=extra.block;if(extra.model)lot.model=extra.model;
    return lot;
  });
}

// what's drawn over the plan while marking: the building being tapped out, and AI drafts
function bldOverlaySVG(){
  var c=_mapCtx;if(!c)return '';var z=MAPV.z||1,sw=Math.max(.6,2/z),fs=Math.max(5,11/z),out='';
  (MAPV.drafts||[]).forEach(function(d,di){
    bldCells(d.g,d.front,d.back).forEach(function(cell){
      var mx=0,my=0;cell.P.forEach(function(p){mx+=p.x/4;my+=p.y/4;});
      var side=Math.min(Math.hypot(cell.P[1].x-cell.P[0].x,cell.P[1].y-cell.P[0].y),Math.hypot(cell.P[3].x-cell.P[0].x,cell.P[3].y-cell.P[0].y));
      var cfs=Math.min(fs,side*0.42);   // the number never spills out of its unit when zoomed out
      out+='<polygon points="'+cell.P.map(function(p){return p.x.toFixed(1)+','+p.y.toFixed(1);}).join(' ')+'" fill="rgba(249,115,22,.28)" stroke="#ea580c" stroke-width="'+sw+'" stroke-dasharray="'+(4/z)+' '+(2/z)+'" data-draft="'+di+'" style="pointer-events:all;cursor:pointer"/>'
        +'<text x="'+mx+'" y="'+my+'" font-size="'+cfs+'" text-anchor="middle" dominant-baseline="central" font-weight="800" fill="#7c2d12" stroke="#fff" stroke-width="'+(cfs/4)+'" paint-order="stroke" pointer-events="none">'+h(cell.num)+'</text>';
    });
  });
  var B=MAPV.bld||[];
  if(B.length){
    var r=Math.max(1.5,6/z);
    if(B.length>=2)out+='<line x1="'+B[0].x+'" y1="'+B[0].y+'" x2="'+B[1].x+'" y2="'+B[1].y+'" stroke="#2563eb" stroke-width="'+sw*1.5+'"/>';
    B.forEach(function(p,i){out+='<circle cx="'+p.x+'" cy="'+p.y+'" r="'+r+'" fill="'+(i===0?'#2563eb':'#fff')+'" stroke="#2563eb" stroke-width="'+sw+'"/>';});
  }
  return out;
}
function bldTip(){
  var n=(MAPV.bld||[]).length;
  return n===0?'Tap the front corner where the first unit is.':n===1?'Tap the other front corner, at the far end of the row.':'Tap anywhere along the back of the building.';
}
// a tap in Building mode: collect three points, then ask for the units
function bldTap(sp){
  MAPV.bld=MAPV.bld||[];MAPV.bld.push(sp);
  if(MAPV.bld.length<3){refreshDrawUI();return;}
  var g={p1:MAPV.bld[0],p2:MAPV.bld[1],p3:MAPV.bld[2]};MAPV.bld=[];refreshDrawUI();
  var f=bldFrame(g);if(f.L*MAPV.z<12||f.D*MAPV.z<6)return showToast('That building is too small. Zoom in and tap its corners again.',true);
  push({type:'newBuilding',mapId:_mapCtx.map._id,g:g,d:{front:'',back:'',block:'',model:''}});
}

SHEETS.newBuilding=function(e){
  var map=D.maps.find(function(m){return m._id===e.mapId;}),d=e.d;
  var front=parseUnits(d.front),back=parseUnits(d.back);
  var dup=existingNums(map,front.concat(back),e.draft!=null?null:null);
  return {title:e.draft!=null?'Check building':'New building',
    body:'<div class="sec"><p class="s">Type the unit numbers in the order they run from the first corner you tapped. Use a dash for a range.</p>'
      +'<label class="field">Units along the front<input value="'+h(d.front)+'" oninput="App.setD(\'front\',this.value);App.bldCount()" placeholder="e.g. 54-61" autocomplete="off"></label>'
      +'<label class="field">Units behind them (back-to-back only)<input value="'+h(d.back)+'" oninput="App.setD(\'back\',this.value);App.bldCount()" placeholder="e.g. 133-127, or leave empty" autocomplete="off"></label>'
      +'<div class="two">'+'<label class="field">Block (optional)<input value="'+h(d.block)+'" oninput="App.setD(\'block\',this.value)"></label>'
      +'<label class="field">Model (optional)<input list="modelList" value="'+h(d.model)+'" oninput="App.setD(\'model\',this.value)"></label></div>'+modelOptions(map)
      +'<p class="s" id="bldCount">'+bldCountText(front,back,dup)+'</p>'
      +(e.draft!=null?'<button class="btn danger" onclick="App.dropDraft('+e.draft+')">Remove this building</button>':'')+'</div>',
    foot:'<button class="btn ghost" onclick="App.pop()">Cancel</button><button class="btn" onclick="App.saveBuilding()">'+(e.draft!=null?'Keep':'Add lots')+'</button>'};
};
function existingNums(map,nums){
  var have=new Set((map&&map.lots||[]).map(function(l){return lc(String(l.num||''));}));
  return nums.filter(function(n){return have.has(lc(String(n)));});
}
function bldCountText(front,back,dup){
  var n=front.length+back.length;if(!n)return 'No units yet.';
  return pl(n,'lot')+(back.length?' · '+front.length+' front, '+back.length+' back':'')+(dup.length?' · already on the map: '+h(dup.slice(0,6).join(', '))+(dup.length>6?'…':'')+' (these are skipped)':'');
}
App.bldCount=function(){var e=curSheet(),map=D.maps.find(function(m){return m._id===e.mapId;}),f=parseUnits(e.d.front),b=parseUnits(e.d.back);
  var el=document.getElementById('bldCount');if(el)el.innerHTML=bldCountText(f,b,existingNums(map,f.concat(b)));};
App.saveBuilding=async function(){
  var e=curSheet(),d=e.d,front=parseUnits(d.front),back=parseUnits(d.back);
  if(!front.length)return rerender('Type the units along the front, e.g. 54-61.');
  if(e.draft!=null){var dr=MAPV.drafts[e.draft];if(dr){dr.front=front;dr.back=back;dr.block=String(d.block||'').trim();dr.model=String(d.model||'').trim();}popSheet();refreshDrawUI();return;}
  var map=D.maps.find(function(m){return m._id===e.mapId;}),c=_mapCtx;if(!map||!c)return;
  var dup=new Set(existingNums(map,front.concat(back)).map(function(x){return lc(String(x));}));
  var add=cellsToLots(bldCells(e.g,front,back),c.dw,c.dh,{block:String(d.block||'').trim(),model:String(d.model||'').trim()}).filter(function(l){return !dup.has(lc(l.num));});
  if(!add.length)return rerender('All of those units are already on the map.');
  var lots=(map.lots||[]).concat(add);
  if(await save(function(){return DB.collection('site_maps').doc(map._id).update({lots:lots,_updatedAt:new Date().toISOString()});},pl(add.length,'lot')+' added')){map.lots=lots;popSheet();}
};

/* ── AI auto-detect ─────────────────────────────────────────────────────── */
// The plan goes to Claude with a light percent grid drawn on it, so it can say where things are.
function planForAI(map){
  return new Promise(function(res,rej){
    var img=new Image();img.onload=function(){
      var W=img.naturalWidth,H=img.naturalHeight,k=Math.min(1,1568/Math.max(W,H)),cw=Math.round(W*k),ch=Math.round(H*k);
      var cv=document.createElement('canvas');cv.width=cw;cv.height=ch;var x=cv.getContext('2d');x.drawImage(img,0,0,cw,ch);
      x.font='bold '+Math.max(10,Math.round(cw/110))+'px sans-serif';
      for(var i=1;i<10;i++){
        x.strokeStyle='rgba(255,0,180,.45)';x.lineWidth=1;
        x.beginPath();x.moveTo(cw*i/10,0);x.lineTo(cw*i/10,ch);x.moveTo(0,ch*i/10);x.lineTo(cw,ch*i/10);x.stroke();
        x.fillStyle='rgba(255,0,180,.9)';x.fillText(String(i*10),cw*i/10+2,12);x.fillText(String(i*10),2,ch*i/10-3);
      }
      res(cv.toDataURL('image/jpeg',0.85).split(',')[1]);
    };img.onerror=function(){rej(new Error('Could not read the plan image.'));};img.src=map.imageData;
  });
}
var DETECT_PROMPT='This is a residential site plan (subdivision or townhome site). A magenta grid marks every 10% of the width (numbers along the top) and height (numbers down the left).\n'
 +'Find every lot or unit that has a visible number. Group attached units (townhomes) into buildings: one entry per straight row of attached units. Detached houses are a building with one unit.\n'
 +'For each building give three points as percent of the image width/height (0-100, one decimal):\n'
 +'  p1 = the corner of the building on its FRONT edge where the first unit in your front list is,\n'
 +'  p2 = the other end of that same front edge,\n'
 +'  p3 = any point on the back edge of the building.\n'
 +'"front" lists the unit numbers along that front edge in order from p1 to p2. If the building is back-to-back (two rows of units sharing a back wall), put the units of the row behind in "back", also in order from the p1 end; otherwise leave "back" empty.\n'
 +'Skip buildings with no numbers (e.g. "Future release"). Use the numbers exactly as printed. Include a block number only if the plan shows one for that building.\n'
 +'Reply with JSON only, no other text: {"buildings":[{"front":["54","55"],"back":[],"block":"","p1":[x,y],"p2":[x,y],"p3":[x,y]}]}';
App.aiDetectLots=async function(){
  var c=_mapCtx;if(!c||!isAdm())return;
  if(MAPV.detecting)return;MAPV.detecting=true;refreshDrawUI();
  try{
    var data=await planForAI(c.map);
    var r=await fetch('/api/claude-proxy',{method:'POST',headers:{'content-type':'application/json','x-ea-user':meUser(),'x-ea-key':(CURRENT_USER&&CURRENT_USER.passwordHash)||''},
      body:JSON.stringify({model:'claude-opus-5-5',max_tokens:8000,messages:[{role:'user',content:[{type:'image',source:{type:'base64',media_type:'image/jpeg',data:data}},{type:'text',text:DETECT_PROMPT}]}]})});
    var j=await r.json();
    if(!r.ok)throw new Error((j&&j.error&&j.error.message)||('The AI reader answered '+r.status));
    var txt=(j.content||[]).filter(function(p){return p.type==='text';}).map(function(p){return p.text;}).join('');
    var m=txt.match(/\{[\s\S]*\}/);if(!m)throw new Error('The AI reply had no lots in it.');
    var out=JSON.parse(m[0]),dw=c.dw,dh=c.dh,have=new Set((c.map.lots||[]).map(function(l){return lc(String(l.num||''));}));
    var P=function(a){return {x:Math.max(0,Math.min(100,+a[0]||0))/100*dw,y:Math.max(0,Math.min(100,+a[1]||0))/100*dh};};
    var drafts=(out.buildings||[]).filter(function(b){return b&&Array.isArray(b.p1)&&Array.isArray(b.p2)&&Array.isArray(b.p3)&&(b.front||[]).length;}).map(function(b){
      var keep=function(a){return (a||[]).map(String).filter(function(n){return n&&!have.has(lc(n));});};
      return {g:{p1:P(b.p1),p2:P(b.p2),p3:P(b.p3)},front:keep(b.front),back:keep(b.back),block:String(b.block||'').trim(),model:''};
    }).filter(function(d){return d.front.length||d.back.length;});
    drafts.forEach(function(d){if(!d.front.length){d.front=d.back;d.back=[];}});
    MAPV.drafts=drafts;
    var n=drafts.reduce(function(s,d){return s+d.front.length+d.back.length;},0);
    showToast(n?'Found '+pl(n,'lot')+' in '+pl(drafts.length,'building')+'. Check them, then Save all.':'No new numbered lots found on this plan.',!n);
  }catch(err){showToast('Auto-detect failed: '+(err.message||err),true);}
  finally{MAPV.detecting=false;refreshDrawUI();}
};
App.editDraft=function(i){var d=MAPV.drafts[i];if(!d)return;push({type:'newBuilding',mapId:_mapCtx.map._id,g:d.g,draft:i,d:{front:d.front.join(', '),back:d.back.join(', '),block:d.block||'',model:d.model||''}});};
App.dropDraft=function(i){MAPV.drafts.splice(i,1);popSheet();refreshDrawUI();};
App.clearDrafts=function(){MAPV.drafts=[];refreshDrawUI();};
App.saveDrafts=async function(){
  var c=_mapCtx;if(!c||!MAPV.drafts.length)return;
  var map=c.map,have=new Set((map.lots||[]).map(function(l){return lc(String(l.num||''));})),add=[];
  MAPV.drafts.forEach(function(d){cellsToLots(bldCells(d.g,d.front,d.back),c.dw,c.dh,{block:d.block,model:d.model}).forEach(function(l){if(!have.has(lc(l.num))){have.add(lc(l.num));add.push(l);}});});
  if(!add.length){MAPV.drafts=[];refreshDrawUI();return showToast('Those lots are already on the map.');}
  var lots=(map.lots||[]).concat(add);
  if(await save(function(){return DB.collection('site_maps').doc(map._id).update({lots:lots,_updatedAt:new Date().toISOString()});},pl(add.length,'lot')+' added')){map.lots=lots;MAPV.drafts=[];renderScreen();}
};
