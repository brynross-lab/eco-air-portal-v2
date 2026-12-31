/* Eco Air Portal v2 - "Created with Bield" on paperwork.
 * Free member workspaces put a small Bield mark and line at the bottom right of every page of
 * every PDF they make (work orders, invoices, driving log, site flags). Company workspaces keep
 * their paperwork as it is. It hooks jsPDF's save and output, so no PDF maker needs its own copy.
 * The portal decides with isSolo(); the tools in iframes are told by the portal (BIELD_STAMP). */
(function(){
  var FOREST=[3,56,36],BRASS=[201,162,39],GREY=[120,130,125];
  function wanted(){
    if(window.BIELD_STAMP===true)return true;
    try{return typeof isSolo==='function'&&isSolo();}catch(e){return false;}
  }
  function draw(pdf){
    var n=pdf.internal.getNumberOfPages(),W=pdf.internal.pageSize.getWidth(),H=pdf.internal.pageSize.getHeight();
    var label='Created with Bield',fs=6.5,mh=8,s=mh/76,mw=84*s,gap=3;
    for(var p=1;p<=n;p++){
      pdf.setPage(p);
      pdf.setFont('helvetica','normal');pdf.setFontSize(fs);
      var tw=pdf.getTextWidth(label),x=W-24-tw-gap-mw,y=H-10-mh;
      var R=function(rx,ry,rw,rh,rr,c){pdf.setFillColor(c[0],c[1],c[2]);pdf.roundedRect(x+rx*s,y+ry*s,rw*s,rh*s,rr*s,rr*s,'F');};
      R(4,6,76,20,9,BRASS);R(8,30,26,44,11,FOREST);R(51,25,25,49,11,FOREST);
      pdf.setTextColor(GREY[0],GREY[1],GREY[2]);
      pdf.text(label,x+mw+gap,y+mh-1.2);
    }
  }
  // jsPDF puts save and output on each new document, so the hook wraps the constructor.
  function hook(pdf){
    var stamp=function(){if(!pdf.__bieldDone&&wanted()){pdf.__bieldDone=true;try{draw(pdf);}catch(e){}}};
    ['save','output'].forEach(function(k){var f=pdf[k];if(typeof f!=='function')return;pdf[k]=function(){stamp();return f.apply(pdf,arguments);};});
    return pdf;
  }
  function install(){
    var ns=window.jspdf,J=ns&&ns.jsPDF;if(!J)return false;if(J.__bield)return true;
    function BieldPDF(){var a=[null].concat(Array.prototype.slice.call(arguments));return hook(new (Function.prototype.bind.apply(J,a))());}
    Object.keys(J).forEach(function(k){BieldPDF[k]=J[k];});
    BieldPDF.API=J.API;BieldPDF.prototype=J.prototype;BieldPDF.__bield=true;
    ns.jsPDF=BieldPDF;
    return true;
  }
  if(!install()){var tries=0,t=setInterval(function(){if(install()||++tries>100)clearInterval(t);},100);}
})();
