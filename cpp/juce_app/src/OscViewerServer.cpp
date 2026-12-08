// OscViewerServer.cpp — see the header.

#ifdef _WIN32
 // winsock / iphlpapi before the JUCE header (the JUCE core header does not pull the native headers in)
 #include <winsock2.h>
 #include <ws2tcpip.h>
 #include <iphlpapi.h>
 #pragma comment(lib, "iphlpapi.lib")
#endif

#include "OscViewerServer.h"

#include <algorithm>
#include <vector>

using juce::CriticalSection;
using juce::MemoryBlock;
using juce::ScopedLock;
using juce::StreamingSocket;
using juce::String;
using juce::StringArray;
using juce::Thread;

// ─── accept loop ─────────────────────────────────────────────────────────────

class OscViewerServer::Listener : public Thread {
public:
    Listener(OscViewerServer& s, int port) : Thread("StruKture OSC viewer"), server(s), wantPort(port) {}
    ~Listener() override { close(); stopThread(3000); }

    bool open() {
        if (! socket.createListener(wantPort, String())) return false;   // every interface
        boundPort = wantPort > 0 ? wantPort : socket.getBoundPort();
        return boundPort > 0;
    }
    void close() { signalThreadShouldExit(); socket.close(); }
    int port() const { return boundPort; }

    void run() override {
        while (! threadShouldExit()) {
            std::unique_ptr<StreamingSocket> c(socket.waitForNextConnection());
            if (c == nullptr) {
                if (threadShouldExit()) break;
                Thread::sleep(50);
                continue;
            }
            server.serve(*c);
            c->close();
        }
    }

private:
    OscViewerServer& server;
    StreamingSocket socket;
    int wantPort = 0;
    int boundPort = 0;
};

// ─── server ──────────────────────────────────────────────────────────────────

OscViewerServer::OscViewerServer() = default;
OscViewerServer::~OscViewerServer() { stop(); }

bool OscViewerServer::start(int port) {
    stop();
    auto l = std::make_unique<Listener>(*this, port);
    if (! l->open()) {
        const ScopedLock sl(lock);
        error = "could not listen on port " + String(port) + " (in use?)";
        return false;
    }
    {
        const ScopedLock sl(lock);
        listenPort = l->port();
        error.clear();
        hits = 0;
    }
    listener = std::move(l);
    listener->startThread();
    return true;
}

void OscViewerServer::stop() {
    if (listener != nullptr) {
        listener->close();
        listener.reset();
    }
    const ScopedLock sl(lock);
    listenPort = 0;
}

bool OscViewerServer::isRunning() const { return listener != nullptr && listener->isThreadRunning(); }
int OscViewerServer::port() const { const ScopedLock sl(lock); return listenPort; }
String OscViewerServer::lastError() const { const ScopedLock sl(lock); return error; }
juce::int64 OscViewerServer::hitCount() const { const ScopedLock sl(lock); return hits; }

void OscViewerServer::publish(const String& snapshotJson) {
    const ScopedLock sl(lock);
    snap = snapshotJson;
}

String OscViewerServer::snapshot() const {
    const ScopedLock sl(lock);
    return snap;
}

StringArray OscViewerServer::localAddresses() {
    // the addresses another device can send to: no loopback, no multicast groups (224–239.x, which
    // getAllAddresses lists on Windows), no link-local 169.254.x; the LAN ranges first
    StringArray lan, other;
    for (const auto& a : juce::IPAddress::getAllAddresses(false)) {
        const auto s = a.toString();
        if (s.startsWith("127.") || s == "0.0.0.0" || s.startsWith("169.254.")) continue;
        const int first = s.upToFirstOccurrenceOf(".", false, false).getIntValue();
        if (first >= 224) continue;
        const bool isLan = s.startsWith("192.168.") || s.startsWith("10.") || (first == 172 && s.fromFirstOccurrenceOf(".", false, false).upToFirstOccurrenceOf(".", false, false).getIntValue() >= 16
                                                                              && s.fromFirstOccurrenceOf(".", false, false).upToFirstOccurrenceOf(".", false, false).getIntValue() <= 31);
        (isLan ? lan : other).addIfNotAlreadyThere(s);
    }
    lan.addArray(other);
    return lan;
}

namespace {
juce::var interfaceEntry(const String& name, const String& description, const String& address, int prefix, const String& gateway, bool up, const char* kind) {
    auto* o = new juce::DynamicObject();
    o->setProperty("name", name);
    o->setProperty("description", description);
    o->setProperty("address", address);
    o->setProperty("prefix", prefix);
    o->setProperty("gateway", gateway);
    o->setProperty("up", up);
    o->setProperty("kind", kind);
    o->setProperty("linkLocal", address.startsWith("169.254."));
    return juce::var(o);
}

int interfaceScore(const juce::var& v) {
    auto* o = v.getDynamicObject();
    if (o == nullptr) return 0;
    const auto kind = o->getProperty("kind").toString();
    int s = 0;
    if (static_cast<bool>(o->getProperty("up"))) s += 8;
    if (o->getProperty("gateway").toString().isNotEmpty()) s += 4;
    if (kind == "ethernet" || kind == "wifi") s += 2;
    if (! static_cast<bool>(o->getProperty("linkLocal"))) s += 1;
    return s;
}
} // namespace

juce::var OscViewerServer::networkInterfaces() {
    juce::Array<juce::var> out;
#ifdef _WIN32
    ULONG size = 16 * 1024;
    std::vector<unsigned char> buffer(size);
    const ULONG flags = GAA_FLAG_INCLUDE_GATEWAYS | GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST | GAA_FLAG_SKIP_DNS_SERVER;
    ULONG rc = GetAdaptersAddresses(AF_INET, flags, nullptr, reinterpret_cast<IP_ADAPTER_ADDRESSES*>(buffer.data()), &size);
    if (rc == ERROR_BUFFER_OVERFLOW) {
        buffer.resize(size);
        rc = GetAdaptersAddresses(AF_INET, flags, nullptr, reinterpret_cast<IP_ADAPTER_ADDRESSES*>(buffer.data()), &size);
    }
    if (rc == NO_ERROR) {
        for (auto* a = reinterpret_cast<IP_ADAPTER_ADDRESSES*>(buffer.data()); a != nullptr; a = a->Next) {
            if (a->IfType == IF_TYPE_SOFTWARE_LOOPBACK) continue;
            const String name (a->FriendlyName);
            const String description (a->Description);
            const bool up = a->OperStatus == IfOperStatusUp;
            String gateway;
            if (a->FirstGatewayAddress != nullptr && a->FirstGatewayAddress->Address.lpSockaddr != nullptr
                && a->FirstGatewayAddress->Address.lpSockaddr->sa_family == AF_INET) {
                char text[INET_ADDRSTRLEN] = {};
                auto* sin = reinterpret_cast<sockaddr_in*>(a->FirstGatewayAddress->Address.lpSockaddr);
                if (inet_ntop(AF_INET, &sin->sin_addr, text, sizeof(text)) != nullptr) gateway = text;
            }
            const String lower = (description + " " + name).toLowerCase();
            const bool virt = lower.contains("virtual") || lower.contains("vmware") || lower.contains("hyper-v") || lower.contains("vethernet")
                           || lower.contains("tailscale") || lower.contains("wsl") || lower.contains("bluetooth") || lower.contains("vpn")
                           || lower.contains("wintun") || lower.contains("zerotier") || lower.contains("hamachi") || lower.contains("npcap") || lower.contains("loopback");
            const char* kind = virt ? "virtual" : a->IfType == IF_TYPE_IEEE80211 ? "wifi" : a->IfType == IF_TYPE_ETHERNET_CSMACD ? "ethernet" : "other";
            for (auto* u = a->FirstUnicastAddress; u != nullptr; u = u->Next) {
                if (u->Address.lpSockaddr == nullptr || u->Address.lpSockaddr->sa_family != AF_INET) continue;
                char text[INET_ADDRSTRLEN] = {};
                auto* sin = reinterpret_cast<sockaddr_in*>(u->Address.lpSockaddr);
                if (inet_ntop(AF_INET, &sin->sin_addr, text, sizeof(text)) == nullptr) continue;
                out.add(interfaceEntry(name, description, String(text), static_cast<int>(u->OnLinkPrefixLength), gateway, up, kind));
            }
        }
    }
#else
    for (const auto& ip : localAddresses()) out.add(interfaceEntry({}, {}, ip, 0, {}, true, "other"));
#endif
    std::stable_sort(out.begin(), out.end(), [](const juce::var& a, const juce::var& b) { return interfaceScore(a) > interfaceScore(b); });
    return juce::var(out);
}

// ─── HTTP ────────────────────────────────────────────────────────────────────

namespace {
    MemoryBlock httpResponse(const String& status, const String& contentType, const String& body) {
        const auto bytes = body.toRawUTF8();
        const int len = static_cast<int>(strlen(bytes));
        String head;
        head << "HTTP/1.1 " << status << "\r\n"
             << "Content-Type: " << contentType << "\r\n"
             << "Content-Length: " << len << "\r\n"
             << "Cache-Control: no-store\r\n"
             << "Access-Control-Allow-Origin: *\r\n"
             << "Connection: close\r\n\r\n";
        MemoryBlock out;
        out.append(head.toRawUTF8(), strlen(head.toRawUTF8()));
        out.append(bytes, static_cast<size_t>(len));
        return out;
    }
}

MemoryBlock OscViewerServer::respond(const String& requestHead) const {
    const auto firstLine = requestHead.upToFirstOccurrenceOf("\r\n", false, false).upToFirstOccurrenceOf("\n", false, false);
    StringArray parts;
    parts.addTokens(firstLine, " ", "");
    const String method = parts.size() > 0 ? parts[0] : String();
    String path = parts.size() > 1 ? parts[1] : "/";
    path = path.upToFirstOccurrenceOf("?", false, false);
    if (method != "GET" && method != "HEAD")
        return httpResponse("405 Method Not Allowed", "text/plain; charset=utf-8", "GET only");
    if (path == "/" || path == "/index.html")
        return httpResponse("200 OK", "text/html; charset=utf-8", String(pageHtml()));
    if (path == "/snapshot.json") {
        const auto s = snapshot();
        return httpResponse("200 OK", "application/json; charset=utf-8", s.isNotEmpty() ? s : String("{}"));
    }
    return httpResponse("404 Not Found", "text/plain; charset=utf-8", "not here — try / or /snapshot.json");
}

void OscViewerServer::serve(StreamingSocket& connection) {
    // read the request head (a browser sends it in one go); 8 KB / 1.5 s is plenty for GET
    String head;
    char buf[2048];
    const auto deadline = juce::Time::getMillisecondCounter() + 1500;
    while (juce::Time::getMillisecondCounter() < deadline && head.length() < 8192) {
        if (connection.waitUntilReady(true, 200) != 1) continue;
        const int n = connection.read(buf, static_cast<int>(sizeof(buf)) - 1, false);
        if (n <= 0) break;
        buf[n] = 0;
        head << String::fromUTF8(buf, n);
        if (head.contains("\r\n\r\n") || head.contains("\n\n")) break;
    }
    if (head.isEmpty()) return;
    const auto response = respond(head);
    connection.write(response.getData(), static_cast<int>(response.getSize()));
    const ScopedLock sl(lock);
    ++hits;
}

// ─── the page ────────────────────────────────────────────────────────────────

const char* OscViewerServer::pageHtml() {
    return R"HTML(<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>StruKture · OSC out</title>
<style>
:root{color-scheme:dark}
body{margin:0;background:#0b0c0f;color:#e8eaf0;font:13px/1.45 -apple-system,Segoe UI,Roboto,sans-serif}
header{display:flex;align-items:center;gap:14px;padding:12px 18px;border-bottom:1px solid #1c1f27;background:#0e0f13;position:sticky;top:0;flex-wrap:wrap}
.logo{background:#ff4d8f;color:#0b0c0f;font-weight:900;border-radius:6px;padding:3px 8px}
h1{font-size:14px;margin:0;letter-spacing:.08em}
.meta{color:#8a90a0;font-family:ui-monospace,Consolas,monospace;font-size:11px}
.meta b{color:#6ee7b7;font-weight:600}
input.q{margin-left:auto;background:#14161c;border:1px solid #262a35;border-radius:6px;color:#e8eaf0;padding:6px 10px;min-width:220px;font:inherit}
main{padding:14px 18px 40px;max-width:1200px}
h2{font-size:11px;letter-spacing:.14em;color:#8a90a0;margin:22px 0 8px}
table{width:100%;border-collapse:collapse}
th{font-size:10px;letter-spacing:.1em;color:#575d6d;text-align:left;padding:4px 8px;font-weight:600}
td{padding:6px 8px;border-top:1px solid #1c1f27;vertical-align:middle}
td.addr{font-family:ui-monospace,Consolas,monospace;font-size:12.5px;color:#e8eaf0;word-break:break-all}
td.dest,td.src{font-family:ui-monospace,Consolas,monospace;font-size:11px;color:#8a90a0;white-space:nowrap}
.bar{height:6px;background:#1c1f27;border-radius:3px;min-width:90px;position:relative;overflow:hidden}
.bar i{position:absolute;left:0;top:0;bottom:0;background:#ff4d8f;border-radius:3px;transition:width .12s linear}
.v{font-family:ui-monospace,Consolas,monospace;font-size:11px;color:#6ee7b7;min-width:44px;display:inline-block;text-align:right}
button{background:#14161c;color:#e8eaf0;border:1px solid #262a35;border-radius:6px;padding:5px 10px;font:inherit;font-size:11px;cursor:pointer;white-space:nowrap}
button:hover{border-color:#ff4d8f}
button.ok{border-color:#6ee7b7;color:#6ee7b7}
.empty{color:#575d6d;padding:10px 8px}
.foot{margin-top:28px;color:#575d6d;font-size:11px}
textarea{width:100%;min-height:120px;background:#0e0f13;color:#e8eaf0;border:1px solid #262a35;border-radius:6px;padding:8px;font:11.5px ui-monospace,Consolas,monospace}
.pill{border:1px solid #262a35;border-radius:10px;padding:1px 7px;font-size:10px;color:#8a90a0;margin-left:6px}
</style></head><body>
<header><span class="logo">S</span><h1>STRUKTURE · OSC OUT</h1>
<span class="meta" id="meta">connecting…</span>
<input class="q" id="q" placeholder="filter addresses…" autocomplete="off"></header>
<main>
<h2>ROUTES <span class="pill" id="nroutes">0</span></h2>
<table><thead><tr><th>address</th><th>value</th><th>source</th><th>sent to</th><th></th></tr></thead><tbody id="routes"></tbody></table>
<h2>TRANSPORT <span class="pill" id="ntransport">0</span></h2>
<table><thead><tr><th>address</th><th>last arguments</th><th>app</th><th>sent to</th><th></th></tr></thead><tbody id="transport"></tbody></table>
<h2>REALTIME LANES <span class="pill" id="nrealtime">0</span></h2>
<table><thead><tr><th>address</th><th>value</th><th></th><th>sent to</th><th></th></tr></thead><tbody id="realtime"></tbody></table>
<h2>ALL ADDRESSES — copy the list</h2>
<textarea id="all" readonly></textarea>
<p><button id="copyall">COPY ALL</button> <span class="meta" id="copied"></span></p>
<p class="foot">This page is served by StruKture on the machine named above. Every row is an OSC message StruKture sends to the host:port shown; point your app's OSC input at that port on this device. Values update live while StruKture runs.</p>
<p class="foot">StruKture &mdash; free software (AGPL-3.0) &middot; <a href="https://github.com/coleworldla/StruKture">source</a></p>
</main>
<script>
(function(){
var q=document.getElementById('q'), meta=document.getElementById('meta'), last=null, lastAt=0;
function esc(s){return String(s==null?'':s).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c];});}
function copy(text,btn){
  var done=function(){ if(btn){var t=btn.textContent;btn.textContent='COPIED';btn.className='ok';setTimeout(function(){btn.textContent=t;btn.className='';},900);} };
  if(navigator.clipboard&&window.isSecureContext){navigator.clipboard.writeText(text).then(done,function(){fallback();});}else{fallback();}
  function fallback(){var ta=document.createElement('textarea');ta.value=text;ta.style.position='fixed';ta.style.opacity='0';document.body.appendChild(ta);ta.select();try{document.execCommand('copy');done();}catch(e){}document.body.removeChild(ta);}
}
document.addEventListener('click',function(e){var b=e.target.closest('button[data-copy]');if(b){copy(b.getAttribute('data-copy'),b);}});
document.getElementById('copyall').onclick=function(){copy(document.getElementById('all').value,this);};
function fmtArgs(a){
  if(!a.length)return 'no arguments';
  return a.map(function(x){
    if(x&&typeof x==='object'){if('f' in x)return 'f '+Number(x.f).toFixed(3);if('i' in x)return 'i '+Math.trunc(Number(x.i));return 's '+JSON.stringify(x);}
    if(typeof x==='number')return x%1===0?'i '+x:'f '+x.toFixed(3);
    if(typeof x==='boolean')return x?'T':'F';
    return 's "'+x+'"';
  }).join(' ');
}
function row(r,kind){
  var dest=r.host?esc(r.host)+':'+esc(r.port):'—';
  var mid='';
  if(kind==='transport'){mid='<td class="src">'+esc(fmtArgs(r.args||[]))+'</td><td class="src">'+esc(r.app||'')+'</td>';}
  else{var v=Math.max(0,Math.min(1,Number(r.value)||0));var tv=r.type==='i'?'i '+Math.round(v):(r.type==='f'?'f ':'')+v.toFixed(2);mid='<td><div class="bar" style="display:inline-block;vertical-align:middle;width:110px"><i style="width:'+(v*100).toFixed(1)+'%"></i></div> <span class="v" title="the OSC type tag, then the value: f = float32, i = int32">'+tv+'</span></td><td class="src">'+esc(r.source||'')+(r.song&&r.song!=='all'?' <span class="pill">'+esc(r.song)+'</span>':'')+'</td>';}
  return '<tr><td class="addr">'+esc(r.address)+'</td>'+mid+'<td class="dest">'+dest+'</td><td><button data-copy="'+esc(r.address)+'">COPY</button></td></tr>';
}
function render(){
  if(!last)return;
  var f=q.value.trim().toLowerCase();
  var keep=function(r){return !f||String(r.address||'').toLowerCase().indexOf(f)>=0||String(r.source||'').toLowerCase().indexOf(f)>=0||String(r.app||'').toLowerCase().indexOf(f)>=0;};
  var groups=[['routes','routes'],['transport','transport'],['realtime','realtime']];
  var all=[];
  groups.forEach(function(g){
    var rows=(last[g[0]]||[]).filter(keep);
    document.getElementById('n'+g[1]).textContent=rows.length;
    document.getElementById(g[1]).innerHTML=rows.length?rows.map(function(r){return row(r,g[1]);}).join(''):'<tr><td class="empty" colspan="5">nothing here'+(f?' matching the filter':'')+'</td></tr>';
    rows.forEach(function(r){if(all.indexOf(r.address)<0)all.push(r.address);});
  });
  document.getElementById('all').value=all.join('\n');
  var age=Math.max(0,(Date.now()-lastAt)/1000);
  meta.innerHTML='<b>'+esc(last.machine||'StruKture')+'</b> · '+esc(last.song||'no song')+(last.playing?' · <b>PLAYING</b>':' · stopped')+' · updated '+age.toFixed(1)+'s ago';
}
function poll(){
  fetch('/snapshot.json',{cache:'no-store'}).then(function(r){return r.json();}).then(function(j){last=j;lastAt=Date.now();render();}).catch(function(){meta.textContent='StruKture is not answering — is it still running?';});
}
q.addEventListener('input',render);
poll();setInterval(poll,300);
})();
</script></body></html>)HTML";
}
