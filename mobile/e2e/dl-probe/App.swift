import UIKit
import WebKit

@main final class AppDelegate: UIResponder, UIApplicationDelegate {
    var window: UIWindow?
    func application(_ a: UIApplication, didFinishLaunchingWithOptions o: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        window = UIWindow(frame: UIScreen.main.bounds)
        window?.rootViewController = VC()
        window?.makeKeyAndVisible()
        return true
    }
}

/// Capacitor 9.2 의 처리(WebViewDelegationHandler)와 같게 — 앱 주소가 아닌 것은 밖으로 열고 취소한다.
final class VC: UIViewController, WKNavigationDelegate, WKUIDelegate {
    var web: WKWebView!
    override func viewDidLoad() {
        super.viewDidLoad()
        web = WKWebView(frame: view.bounds, configuration: WKWebViewConfiguration())
        web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        web.navigationDelegate = self
        web.uiDelegate = self
        view.addSubview(web)
        web.loadHTMLString(page, baseURL: URL(string: "https://example.com/")!)
    }
    func webView(_ w: WKWebView, decidePolicyFor n: WKNavigationAction, decisionHandler d: @escaping (WKNavigationActionPolicy) -> Void) {
        if let u = n.request.url, u.scheme == "blob" { w.evaluateJavaScript("out('nav blob')"); UIApplication.shared.open(u); d(.cancel); return }
        d(.allow)
    }
}

let page = """
<!doctype html><meta name=viewport content="width=device-width"><style>body{font:16px sans-serif;padding:70px 12px}button{display:inline-block;margin:4px;padding:9px}</style>
<div id=info></div><div id=r>R:idle</div>
<script>
function out(s){document.getElementById('r').textContent='R:'+s;}
document.getElementById('info').textContent='I: share='+(typeof navigator.share)+' can='+(typeof navigator.canShare)+' sec='+isSecureContext+' ua='+(typeof navigator.userActivation);
const PNG=Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='),c=>c.charCodeAt(0));
const T={png:['image/png'],pdf:['application/pdf'],html:['text/html'],csv:['text/csv'],zip:['application/zip'],hwp:['application/octet-stream'],md:['text/markdown'],mp4:['video/mp4']};
function mk(k){const b=k==='png'?PNG:new TextEncoder().encode('hello '+k);return new File([b],'시험 '+k+'.'+k,{type:T[k][0]});}
async function go(kinds,wait,size){
  out('wait');
  const files=size?[new File([new Uint8Array(size)],'큰 파일.bin',{type:'application/octet-stream'})]:kinds.split(',').map(mk);
  if(wait)await new Promise(r=>setTimeout(r,wait));
  await share(files);
}
async function share(files){
  const act=navigator.userActivation?navigator.userActivation.isActive:'?';let can='?';try{can=navigator.canShare({files});}catch(e){can=e.name;}
  out('call act='+act+' can='+can);
  const t=Date.now();
  try{await navigator.share({files});out('shared act='+act+' can='+can+' ms='+(Date.now()-t));}catch(e){out('err '+e.name+' '+e.message+' act='+act+' can='+can);}
}
function blobA(){const a=document.createElement('a');a.href=URL.createObjectURL(new Blob(['x']));a.download='x.txt';document.body.append(a);out('clicked');a.click();a.remove();}
addEventListener('message',e=>{const d=e.data;if(!d||!d.k)return;const b=d.k==='blob'?d.b:new Blob([d.b]);share([new File([b],'액자.txt',{type:'text/plain'})]);});
const B=[['png0',()=>go('png',0)],['pdf0',()=>go('pdf',0)],['hwp0',()=>go('hwp',0)],['html0',()=>go('html',0)],['csv0',()=>go('csv',0)],['zip0',()=>go('zip',0)],['md0',()=>go('md',0)],['mp40',()=>go('mp4',0)],['many0',()=>go('pdf,csv,png',0)],['pdf3',()=>go('pdf',3000)],['pdf45',()=>go('pdf',4500)],['pdf7',()=>go('pdf',7000)],['pdf20',()=>go('pdf',20000)],['big',()=>go('',0,150*1048576)],['blobA',blobA]];
for(const [n,f] of B){const b=document.createElement('button');b.textContent=n;b.onclick=f;document.body.append(b);}
const fr=document.createElement('iframe');fr.setAttribute('sandbox','allow-scripts allow-downloads');fr.style.cssText='display:block;width:300px;height:80px;border:1px solid';
fr.srcdoc="<button onclick=\\"parent.postMessage({k:'blob',b:new Blob(['x'])},'*')\\">frBlob</button><button onclick=\\"new Blob(['x']).arrayBuffer().then(b=>parent.postMessage({k:'buf',b:b},'*',[b]))\\">frBuf</button>";
document.body.append(fr);
</script>
"""