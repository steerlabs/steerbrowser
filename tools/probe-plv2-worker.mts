/**
 * Run the EXACT plv2 worker code (recovered from the TextEncoder
 * capture) inside our Worker implementation. plv2 expects 3 postMessage
 * callbacks to fire (factors 2, 1, 0). If any is missing or times out,
 * plv2 builds an incomplete payload → server emits IR code.
 */
import { renderPage } from "../src/renderer/engine.js";
import { selectProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

// The exact plv2 worker code as captured
const PLV2_WORKER = `function t(t,e){return function(){var n=Array.prototype.slice.call(arguments),r=[e];return new Promise(function(e,r){try{var a=t.apply(null,n);a&&"function"==typeof a.then?a.then(e).catch(r):e(a)}catch(t){r(t)}}).then(function(t){r[1]=t}).catch(function(t){r[2]="Err: "+t}).then(function(){self.postMessage(r)})}}function e(){var t={};t.ua=navigator.userAgent,t.hc=navigator.hardwareConcurrency,t.pf=navigator.platform,t.mob=navigator.userAgentData?navigator.userAgentData.mobile:"NA",t.lgs=JSON.stringify(navigator.languages),t.onL=navigator.onLine;var e,n,r=new OffscreenCanvas(1,1).getContext("webgl"),a=/Firefox\\/(\\d+)/.exec(navigator.userAgent);if(a&&a[1]>91)e=r.VENDOR,n=r.RENDERER;else{var i=r.getExtension("WEBGL_debug_renderer_info");e=i.UNMASKED_VENDOR_WEBGL,n=i.UNMASKED_RENDERER_WEBGL}return t.glvd=r.getParameter(e),t.glrd=r.getParameter(n),t}function n(t){return crypto.subtle.digest("SHA-256",t).then(function(t){return Array.from(new Uint8Array(t))})}function r(t){return t.map(function(t){return t.toString(16).padStart(2,"0")}).join("")}Promise.all([t(function(t){var e=performance.now(),a=[];return new Promise(function(e){for(var r=0,i=0;i<t.length;i++)r+=t.charCodeAt(i);var o,h;0==(r%=10)&&r++,a[0]=7,a[1]=r,e((o=r,h={area:{width:300,height:300},offsetParameter:2001000001,fontSizeFactor:1.5,multiplier:15e3,maxShadowBlur:50},new Promise(function(t){var e=h.area,r=h.offsetParameter,a=h.multiplier,i=h.fontSizeFactor,g=h.maxShadowBlur;function f(t){this.currentNumber=t%r,this.currentNumber<=0&&(this.currentNumber+=r)}function u(t,e,n){return t=(t-1)/r,n?t*e:Math.floor(t*e)}f.prototype.getNext=function(){return this.currentNumber=Math.max(a*this.currentNumber%r,2),this.currentNumber};var l=["#FF6633","#FFB399","#FF33FF","#FFFF99","#00B3E6","#E6B333","#3366E6","#999966","#99FF99","#B34D4D","#80B300","#809900","#E6B3B3","#6680B3","#66991A","#FF99E6","#CCFF1A","#FF1A66","#E6331A","#33FFCC","#66994D","#B366CC","#4D8000","#B33300","#CC80CC","#66664D","#991AFF","#E666FF","#4DB3FF","#1AB399","#E666B3","#33991A","#CC9999","#B3B31A","#00E680","#4D8066","#809980","#E6FF80","#1AFF33","#999933","#FF3380","#CCCC00","#66E64D","#4D80CC","#9900B3","#E64D66","#4DB380","#FF4D4D","#99E6E6","#6666FF"],c=[function(t,e,n){e.beginPath(),e.arc(u(t.getNext(),n.width/2),u(t.getNext(),n.height/2),u(t.getNext(),Math.min(n.width/4,n.height/4)),u(t.getNext(),2*Math.PI,!0),u(t.getNext(),2*Math.PI,!0)),e.stroke()},function(t,e,n){var r=Math.max(1,u(t.getNext(),5)),a=function(t,e){for(var n=[],r=0;r<e;r++){var a=65+t.getNext()%61;n.push(String.fromCharCode(a))}return n.join("")}(t,r);e.font=n.height/i+"px aafakefontaa",e.fillText(a,u(t.getNext(),n.width),u(t.getNext(),n.height),u(t.getNext(),n.width))},function(t,e,n){e.beginPath(),e.moveTo(u(t.getNext(),n.width),u(t.getNext(),n.height)),e.bezierCurveTo(u(t.getNext(),n.width),u(t.getNext(),n.height),u(t.getNext(),n.width),u(t.getNext(),n.height),u(t.getNext(),n.width),u(t.getNext(),n.height)),e.stroke()},function(t,e,n){e.beginPath(),e.moveTo(u(t.getNext(),n.width),u(t.getNext(),n.height)),e.quadraticCurveTo(u(t.getNext(),n.width),u(t.getNext(),n.height),u(t.getNext(),n.width),u(t.getNext(),n.height)),e.stroke()}];function x(t,e,n){var r=Math.max(1,u(t.getNext(),5)),a=String.fromCharCode(9654,65039);e.font=n.height/i+"px aafakefontaa",e.fillText(a+r,u(t.getNext(),n.width),u(t.getNext(),n.height),u(t.getNext(),n.width))}var d=new f(o),N=new OffscreenCanvas(e.width,e.height),s=N.getContext("2d");function m(t){var n;!function(t,e,n){var r=e.createRadialGradient(u(t.getNext(),n.width),u(t.getNext(),n.height),u(t.getNext(),n.width),u(t.getNext(),n.width),u(t.getNext(),n.height),u(t.getNext(),n.width));r.addColorStop(0,l[u(t.getNext(),l.length)]),r.addColorStop(1,l[u(t.getNext(),l.length)]),e.fillStyle=r}(d,s,e),s.shadowBlur=u(d.getNext(),g),s.shadowColor=l[u(d.getNext(),l.length)],0==t?(n=c[1])(d,s,e):n=1==t?x:c[u(d.getNext(),c.length)],n(d,s,e),s.fill()}for(var v=[],w=0;w<=7;w++){m(7-w);var F=s.getImageData(0,0,N.width,N.height);v.push(n(F.data))}t(Promise.all(v).then(function(t){for(var e=t[0].length,r=e*t.length,a=new Uint8Array(r),i=0;i<t.length;i++){var o=i*e;a.set(t[i],o)}return n(a)}))})))}).then(function(t){a[2]=r(t)}).then(function(){return a[3]=performance.now()-e,a})},2)(self.name),t(function(){return new Promise(function(t,e){var a=[],i=new OffscreenCanvas(1,1),o=i.getContext("2d");!function(t,e){t.width=380,t.height=55,e.textBaseline="alphabetic",e.fillStyle="#F0A",e.fillRect(49,1,73,25);var n="Quartz glyph job vexd cwm finks"+String.fromCharCode(55357,56898);e.fillStyle="#3A1",e.font='13pt "Times New Roman"',e.fillText(n,5,17),e.fillStyle="rgba(49, 40, 223, 0.33)",e.font="17pt Arial",e.fillText(n,7,25)}(i,o);var h=o.getImageData(0,0,i.width,i.height);a.push(n(h.data));var g=o.getImageData(0,0,i.width,i.height);a.push(n(g.data)),function(t,e){t.width=131,t.height=115,e.globalCompositeOperation="multiply";for(var n=[["#E3E",55,55],["#3EE",95,55],["#EE3",70,90]],r=0;r<n.length;r++)e.fillStyle=n[r][0],e.beginPath(),e.arc(n[r][1],n[r][2],45,0,2*Math.PI,!0),e.closePath(),e.fill();e.fillStyle="#EA3",e.arc(65,65,65,0,2*Math.PI,!0),e.arc(65,65,30,0,2*Math.PI,!0),e.fill("evenodd")}(i,o);var f=o.getImageData(0,0,i.width,i.height);a.push(n(f.data)),Promise.all(a).then(function(e){var n=r(e[0])!=r(e[1]),a=e[0].map(function(t,n){return t^e[2][n]});n&&t("UNST"),t(r(a))}).catch(e)})},1)()]).then(function(){t(e,0)()});`;

const result = await renderPage({
  html: "<!doctype html><html><body></body></html>",
  url: "https://geo.captcha-delivery.com/interstitial/",
  profile: selectProfile(1),
  cookieJar: new CookieJar(),
  timeout: 30_000,
  scriptTimeout: 20_000,
  skipExtraction: true,
  evaluation: {
    expression: `
      return new Promise((resolve) => {
        const src = ${JSON.stringify(PLV2_WORKER)};
        const blob = new Blob([src], { type: "application/javascript" });
        const url = URL.createObjectURL(blob);
        const worker = new Worker(url, { name: "bd4b6e6d05ec3efe-session-id-example" });
        const messages = [];
        const t0 = Date.now();
        worker.onmessage = (ev) => {
          messages.push({ at_ms: Date.now() - t0, data: ev.data });
        };
        worker.onerror = (err) => {
          messages.push({ at_ms: Date.now() - t0, error: String(err?.message || err) });
        };
        setTimeout(() => {
          try { worker.terminate(); } catch {}
          URL.revokeObjectURL(url);
          resolve({
            totalMessages: messages.length,
            factors: messages.map(m => m.data && m.data[0]),
            messages: messages.map(m => ({
              at_ms: m.at_ms,
              factor: m.data && m.data[0],
              hasResult: m.data && m.data[1] !== undefined,
              resultType: typeof (m.data && m.data[1]),
              resultPreview: JSON.stringify(m.data && m.data[1])?.slice(0, 300),
              err: m.data && m.data[2],
              error: m.error,
            })),
          });
        }, 15_000);
      });
    `,
    timeout: 25_000,
  },
});
console.log(JSON.stringify((result as any).evaluationResult, null, 2));
process.exit(0);
