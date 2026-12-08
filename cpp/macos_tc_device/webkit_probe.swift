// Does this Mac's WebKit let a page send Web Audio to a chosen output device (AudioContext.setSinkId)? StruKture's
// LTC output picks its device that way; without it, a Mac's LTC can only reach a device natively. Prints the answer.
import AppKit
import WebKit

final class Probe: NSObject, WKNavigationDelegate {
    let view = WKWebView(frame: .zero, configuration: WKWebViewConfiguration())
    func run() {
        view.navigationDelegate = self
        view.loadHTMLString("<html><body>probe</body></html>", baseURL: URL(string: "https://localhost/"))
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        let js = "JSON.stringify({ secure: window.isSecureContext, audioContextSetSinkId: typeof (new AudioContext()).setSinkId, mediaElementSetSinkId: typeof HTMLMediaElement.prototype.setSinkId, audioWorklet: typeof (new AudioContext()).audioWorklet, userAgent: navigator.userAgent })"
        webView.evaluateJavaScript(js) { result, error in
            print("WebKit probe: \(result ?? error ?? "nothing")")
            exit(0)
        }
    }
}

let app = NSApplication.shared
let probe = Probe()
probe.run()
DispatchQueue.main.asyncAfter(deadline: .now() + 20) { print("WebKit probe: timed out"); exit(1) }
app.run()
