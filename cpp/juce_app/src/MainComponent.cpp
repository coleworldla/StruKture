// MainComponent.cpp — see header for architecture notes.

#include "MainComponent.h"

#include "SmpteEngine.h"
#include "backup/WebView2Mute.h"

#if STRUKTURE_USE_RUST_CORE
#include "strukture_rust_ffi.h"
#endif

#include <cstdlib>

using namespace juce;

namespace {
enum NativeMenuItem {
    menuNewProject = 1001,
    menuOpenProject,
    menuSaveProject,
    menuSaveProjectAs,
    menuExportPackage,
    menuImportPackage,
    menuPreferences,
    menuUndo = 1101,
    menuRedo,
    menuCut,
    menuCopy,
    menuPaste,
    menuSelectAll,
    menuKeyboardShortcuts,
    menuViewLibrary = 1201,
    menuViewStudio,
    menuViewMapper,
    menuViewPerform,
    menuViewRealtime,
    menuViewSettings,
    menuPlayPause = 1301,
    menuStop,
    menuGoToStart,
    menuTroubleshooting = 1401,
    menuAbout,
    menuHelpReleases,
    menuHelpGuide,
    // File › Open Recent: one id per remembered project path (menuOpenRecentBase + index)
    menuOpenRecentBase = 1501,
    menuOpenRecentEnd = 1520,
    // View: one id per workspace tab the page reports (setWorkspaces), presets and the user's own alike
    menuViewWorkspaceBase = 1601,
    menuViewWorkspaceEnd = 1640,
};

static constexpr const char* kReleasesUrl = "https://github.com/coleworldla/StruKture/releases";

class DiagnosticWebView : public WebBrowserComponent {
public:
    DiagnosticWebView(MainComponent& ownerIn, const Options& options)
        : WebBrowserComponent(options), owner(ownerIn) {}

    bool pageAboutToLoad(const String& newURL) override {
        owner.handlePageAboutToLoad(newURL);
        return WebBrowserComponent::pageAboutToLoad(newURL);
    }

    void pageFinishedLoading(const String& url) override {
        owner.handlePageFinishedLoading(url);
        WebBrowserComponent::pageFinishedLoading(url);
    }

    bool pageLoadHadNetworkError(const String& errorInfo) override {
        return owner.handlePageLoadHadNetworkError(errorInfo);
    }

   #if JUCE_MAC
    // JUCE loads the URL last asked for again the first time the browser is shown (WebBrowserComponent::
    // reloadLastURL from checkWindowAssociation). The UI is asked for before the window shows, so on macOS it loaded,
    // booted, and loaded again - the first page's lazy modules failing as it was torn down. The page stays loaded
    // whether the browser is shown or hidden (withKeepPageLoadedWhenBrowserIsHidden), so there is nothing to do here;
    // the WKWebView's own view follows the window by itself.
    void visibilityChanged() override {}
    void parentHierarchyChanged() override {}
   #endif

private:
    MainComponent& owner;
};

// Per-user, always-writable home for the WebView2 profile (cache, localStorage with the
// MIDI map / layouts / log). Keeps the install folder read-only friendly.
File webView2UserDataFolder() {
#if JUCE_WINDOWS
    auto dir = File::getSpecialLocation(File::windowsLocalAppData);
#else
    auto dir = File::getSpecialLocation(File::userApplicationDataDirectory);
#endif
    dir = dir.getChildFile("StruKture").getChildFile("WebView2");
    dir.createDirectory();
    return dir;
}

String makeDiagnosticUserScript() {
    return R"JS(
(() => {
  const emit = (type, payload = {}) => {
    try {
      window.__JUCE__?.backend?.emitEvent('strukture_diag', {
        type,
        href: String(location.href || ''),
        ...payload
      });
    } catch (e) {}
  };

  window.__STRUKTURE_DIAG__ = {
    ready(note) {
      window.__STRUKTURE_BOOT_READY__ = true;
      emit('boot-ready', { note: String(note || '') });
    },
    log(message) {
      emit('frontend-log', { message: String(message || '') });
    },
    step(id) {
      emit('boot-step', { id: String(id || '') });
    },
    done() {
      emit('boot-done', {});
    }
  };

  emit('user-script-ready', { userAgent: navigator.userAgent || '' });
  document.addEventListener('DOMContentLoaded', () => emit('dom-content-loaded', { title: document.title || '' }));
  window.addEventListener('load', () => emit('window-load', { title: document.title || '' }));
  // an error while a panel draws can take the whole interface off the page: looked at once React is done with it
  let looking = false;
  const lookForInterface = (message) => {
    if (looking || !window.__STRUKTURE_BOOT_READY__) return;
    looking = true;
    setTimeout(() => {
      looking = false;
      const root = document.getElementById('root');
      if (root && !root.hasChildNodes()) emit('ui-gone', { message });
    }, 250);
  };
  window.addEventListener('error', (event) => {
    const message = String(event.message || '');
    emit('js-error', {
      message,
      source: String(event.filename || ''),
      line: Number(event.lineno || 0),
      column: Number(event.colno || 0)
    });
    lookForInterface(message);
  });
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    const message = reason && (reason.stack || reason.message || String(reason)) || 'Unknown rejection';
    emit('unhandled-rejection', { message: String(message) });
  });
  setTimeout(() => {
    if (!window.__STRUKTURE_BOOT_READY__) {
      emit('boot-timeout', { title: document.title || '', bodyChildCount: document.body ? document.body.children.length : -1 });
    }
  }, 2500);
})();
)JS";
}

String describeVar(const var& value) {
    if (auto* obj = value.getDynamicObject()) {
        StringArray parts;
        for (const auto& property : obj->getProperties()) {
            parts.add(property.name.toString() + "=" + property.value.toString());
        }
        return parts.joinIntoString(", ");
    }
    return value.toString();
}

String formatSmpteForBridge(double seconds, strukture::SmpteRate rate) {
#if STRUKTURE_USE_RUST_CORE
    char buf[32] = {};
    if (strukture_format_timecode(seconds, static_cast<int32_t>(rate), buf, sizeof(buf)) >= 0) {
        return String(buf);
    }
#endif
    return String(strukture::secToTC(seconds, rate));
}
} // namespace

// ─── HTML resource resolution ───────────────────────────────────────────────

// The Vite-built desktop UI (frontend/dist) ships as index.html.
static juce::File pickUiEntry(const juce::File& dir) {
    auto f = dir.getChildFile("index.html");
    return f.existsAsFile() ? f : juce::File();
}

File MainComponent::locateHtmlRoot() {
    htmlEntryFile = "index.html";

    const bool allowHtmlOverride = [] {
        if (const char* allow = std::getenv("STRUKTURE_ALLOW_HTML_OVERRIDE")) {
            const String value(String::fromUTF8(allow).trim().toLowerCase());
            return value == "1" || value == "true" || value == "yes";
        }
        return false;
    }();

    // 1) Bundled alongside this exact binary. This keeps sibling worktrees from
    // stealing the UI through a globally exported STRUKTURE_HTML value.
   #if JUCE_MAC
    auto bundle = File::getSpecialLocation(File::currentApplicationFile);     // .app bundle
    auto bundled = pickUiEntry(bundle.getChildFile("Contents/Resources/UI"));
   #else
    auto exeDir  = File::getSpecialLocation(File::currentExecutableFile).getParentDirectory();
    auto bundled = pickUiEntry(exeDir.getChildFile("UI"));
   #endif
    if (bundled.existsAsFile()) {
        htmlEntryFile = bundled.getFileName();
        return bundled.getParentDirectory();
    }

    // 2) Explicit opt-in override for source-tree product UI development.
    // Standalone developer tools are opened independently rather than hosted
    // inside the product shell. Normal app launches ignore STRUKTURE_HTML.
    if (allowHtmlOverride) {
        if (const char* env = std::getenv("STRUKTURE_HTML")) {
            File f(String::fromUTF8(env));
            if (f.existsAsFile()) {
                htmlEntryFile = f.getFileName();
                return f.getParentDirectory();
            }
            if (f.isDirectory()) {
                auto preview = pickUiEntry(f);
                if (preview.existsAsFile())
                    htmlEntryFile = preview.getFileName();
                return f;
            }
        }
    }

    return {};
}

String MainComponent::getStartUrl() const {
    return WebBrowserComponent::getResourceProviderRoot() + htmlEntryFile;
}

// ─── Resource provider: serves UI/ files to the WebBrowserComponent ─────────

static std::optional<WebBrowserComponent::Resource>
serveFile(const String& url, const File& root, const String& entryFile) {
    // url is the path part of the request (e.g. "/index.html" or "/assets/index-abc.js").
    String rel = url;
    if (rel.startsWithChar('/')) rel = rel.substring(1);
    if (rel.isEmpty())           rel = entryFile;
    // Vite emits hashed file names for cache busting, so a query string is
    // never needed; strip one anyway so "index.html?x" cannot 404.
    if (rel.containsChar('?'))   rel = rel.upToFirstOccurrenceOf("?", false, false);

    File target = root.getChildFile(rel);
    if (! target.existsAsFile()) return {};

    MemoryBlock mb;
    if (! target.loadFileAsData(mb)) return {};

    String mime = "application/octet-stream";
    auto ext = target.getFileExtension().toLowerCase();
    if      (ext == ".html" || ext == ".htm") mime = "text/html";
    else if (ext == ".js" || ext == ".mjs")   mime = "application/javascript";
    else if (ext == ".css")                   mime = "text/css";
    else if (ext == ".json" || ext == ".map") mime = "application/json";
    else if (ext == ".svg")                   mime = "image/svg+xml";
    else if (ext == ".png")                   mime = "image/png";
    else if (ext == ".jpg" || ext == ".jpeg") mime = "image/jpeg";
    else if (ext == ".webp")                  mime = "image/webp";
    else if (ext == ".ico")                   mime = "image/x-icon";
    else if (ext == ".wav")                   mime = "audio/wav";
    else if (ext == ".mp3")                   mime = "audio/mpeg";
    else if (ext == ".aif" || ext == ".aiff") mime = "audio/aiff";
    else if (ext == ".flac")                  mime = "audio/flac";
    else if (ext == ".ogg")                   mime = "audio/ogg";
    else if (ext == ".m4a")                   mime = "audio/mp4";
    else if (ext == ".woff2")                 mime = "font/woff2";
    else if (ext == ".woff")                  mime = "font/woff";
    else if (ext == ".ttf")                   mime = "font/ttf";
    else if (ext == ".wasm")                  mime = "application/wasm";

    WebBrowserComponent::Resource r;
    r.data = std::vector<std::byte>(
        static_cast<const std::byte*>(mb.getData()),
        static_cast<const std::byte*>(mb.getData()) + mb.getSize());
    r.mimeType = mime;
    return r;
}

// ─── MainComponent ──────────────────────────────────────────────────────────

MainComponent::MainComponent(strukture::boot::BootListener* bootListener) : boot(bootListener) {
    // BACKUP [0.43.0]: the hook JUCE calls with the core webview, so a STANDBY computer can mute its window
    strukture::backup::installWebViewHook();
    htmlDir = locateHtmlRoot();
    bridge.setWebRemoteRoot(htmlDir);   // WEB REMOTE [0.44.0]: the phone page is UI/remote

    auto options = WebBrowserComponent::Options{}
        .withBackend(WebBrowserComponent::Options::Backend::webview2)   // Win; no-op elsewhere
        .withWinWebView2Options(
            WebBrowserComponent::Options::WinWebView2{}
                .withBuiltInErrorPageDisabled()
                // WebView2 would otherwise create "<exe>.WebView2" next to the executable, which
                // fails silently (stuck on "Loading UI…") when the app lives in Program Files.
                .withUserDataFolder(webView2UserDataFolder())
                .withBackgroundColour(Colours::black))
        .withNativeIntegrationEnabled()
        .withKeepPageLoadedWhenBrowserIsHidden()
        .withUserScript(makeDiagnosticUserScript())
        // BACKUP [0.43.0]: on or off and the page's holds, before the page's first module (WebBridge::backupBootScript)
        .withUserScript(bridge.backupBootScript())
        .withEventListener("strukture_diag", [this](var payload) {
            handleFrontendDiagnostic(std::move(payload));
        })
        // BACKUP: the page's pushes, publishes and file plans - an event, never a completion (those drop while hidden)
        .withEventListener("strukture_backup_out", [this](var payload) {
            bridge.backupPageMessage(std::move(payload));
        })
        .withResourceProvider(
            [this, root = htmlDir, entry = htmlEntryFile](const String& url) {
                if (auto nativeAudio = bridge.serveNativeAudio(url))
                    return nativeAudio;
                return serveFile(url, root, entry);
            })
        .withNativeFunction("saveProject",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.saveProject(args, std::move(done));
            })
        .withNativeFunction("saveTextFile",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.saveTextFile(args, std::move(done));
            })
        .withNativeFunction("saveBinaryFile",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.saveBinaryFile(args, std::move(done));
            })
        .withNativeFunction("openProject",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.openProject(args, std::move(done));
            })
        .withNativeFunction("smpteFormat",
            [](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                // args: [seconds:number, rateKey:string]
                double seconds = args.size() > 0 ? (double) args[0] : 0.0;
                String key     = args.size() > 1 ? args[1].toString() : String("30");
                auto rate      = strukture::rateFromKey(key.toRawUTF8());
                done(var(formatSmpteForBridge(seconds, rate)));
            })
        .withNativeFunction("pickFolder",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.pickFolder(args, std::move(done));
            })
        .withNativeFunction("pickFile",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.pickFile(args, std::move(done));
            })
        .withNativeFunction("pickFiles",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.pickFiles(args, std::move(done));
            })
        .withNativeFunction("readAudioFileInfo",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.readAudioFileInfo(args, std::move(done));
            })
        .withNativeFunction("registerAudioFile",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.registerAudioFile(args, std::move(done));
            })
        .withNativeFunction("registerDataFile",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.registerDataFile(args, std::move(done));
            })
        .withNativeFunction("mcpStart",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.mcpStart(args, std::move(done));
            })
        .withNativeFunction("mcpStop",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.mcpStop(args, std::move(done));
            })
        .withNativeFunction("mcpStatus",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.mcpStatus(args, std::move(done));
            })
        .withNativeFunction("netAddresses",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.netAddresses(args, std::move(done));
            })
        .withNativeFunction("netInterfaces",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.netInterfaces(args, std::move(done));
            })
        .withNativeFunction("ndiStatus",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.ndiStatus(args, std::move(done));
            })
        .withNativeFunction("ndiConnect",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.ndiConnect(args, std::move(done));
            })
        .withNativeFunction("ndiDisconnect",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.ndiDisconnect(args, std::move(done));
            })
        .withNativeFunction("ndiConfigure",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.ndiConfigure(args, std::move(done));
            })
        .withNativeFunction("ndiStop",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.ndiStop(args, std::move(done));
            })
        .withNativeFunction("lightactHelperStatus",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.lightactHelperStatus(args, std::move(done));
            })
        .withNativeFunction("lightactJobCreate",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.lightactJobCreate(args, std::move(done));
            })
        .withNativeFunction("lightactJobStart",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.lightactJobStart(args, std::move(done));
            })
        .withNativeFunction("lightactJobStatus",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.lightactJobStatus(args, std::move(done));
            })
        .withNativeFunction("lightactJobCancel",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.lightactJobCancel(args, std::move(done));
            })
        .withNativeFunction("lightactOpenProject",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.lightactOpenProject(args, std::move(done));
            })
        .withNativeFunction("tdOpenProject",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.tdOpenProject(args, std::move(done));
            })
        .withNativeFunction("openProgram",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.openProgram(args, std::move(done));
            })
        .withNativeFunction("notchLinkStart",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.notchLinkStart(args, std::move(done));
            })
        .withNativeFunction("notchLinkStop",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.notchLinkStop(args, std::move(done));
            })
        .withNativeFunction("notchLinkStatus",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.notchLinkStatus(args, std::move(done));
            })
        .withNativeFunction("notchLinkSetLanes",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.notchLinkSetLanes(args, std::move(done));
            })
        .withNativeFunction("notchLinkTransport",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.notchLinkTransport(args, std::move(done));
            })
        .withNativeFunction("notchHelperStatus",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.notchHelperStatus(args, std::move(done));
            })
        .withNativeFunction("notchJobCreate",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.notchJobCreate(args, std::move(done));
            })
        .withNativeFunction("notchJobStart",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.notchJobStart(args, std::move(done));
            })
        .withNativeFunction("notchJobStatus",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.notchJobStatus(args, std::move(done));
            })
        .withNativeFunction("notchJobCancel",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.notchJobCancel(args, std::move(done));
            })
        .withNativeFunction("notchSaveAsset",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.notchSaveAsset(args, std::move(done));
            })
        // UNREAL BRIDGE [0.41.0] (WebBridge.h)
        .withNativeFunction("unrealBridgeStart",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.unrealBridgeStart(args, std::move(done));
            })
        .withNativeFunction("unrealBridgeStop",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.unrealBridgeStop(args, std::move(done));
            })
        .withNativeFunction("unrealBridgeStatus",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.unrealBridgeStatus(args, std::move(done));
            })
        .withNativeFunction("unrealBridgeSetLive",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.unrealBridgeSetLive(args, std::move(done));
            })
        .withNativeFunction("unrealBridgeSetInfo",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.unrealBridgeSetInfo(args, std::move(done));
            })
        .withNativeFunction("unrealBridgeTransport",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.unrealBridgeTransport(args, std::move(done));
            })
        .withNativeFunction("unrealBridgeSetLanes",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.unrealBridgeSetLanes(args, std::move(done));
            })
        .withNativeFunction("unrealBridgeSetMoods",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.unrealBridgeSetMoods(args, std::move(done));
            })
        .withNativeFunction("unrealBridgeOfferAudio",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.unrealBridgeOfferAudio(args, std::move(done));
            })
        .withNativeFunction("unrealBridgeRequest",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.unrealBridgeRequest(args, std::move(done));
            })
        .withNativeFunction("unrealBridgeTake",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.unrealBridgeTake(args, std::move(done));
            })
        .withNativeFunction("unrealBridgeNewToken",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.unrealBridgeNewToken(args, std::move(done));
            })
        .withNativeFunction("unrealBridgeSetToken",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.unrealBridgeSetToken(args, std::move(done));
            })
        .withNativeFunction("unrealBridgeInterfaces",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.unrealBridgeInterfaces(args, std::move(done));
            })
        .withNativeFunction("unrealBridgeClock",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.unrealBridgeClock(args, std::move(done));
            })
        .withNativeFunction("unrealBridgeClearLockouts",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.unrealBridgeClearLockouts(args, std::move(done));
            })
        // SHOTZ BRIDGE [0.51.0] (WebBridge.h)
        .withNativeFunction("shotzBridgeStart",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.shotzBridgeStart(args, std::move(done));
            })
        .withNativeFunction("shotzBridgeStop",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.shotzBridgeStop(args, std::move(done));
            })
        .withNativeFunction("shotzBridgeStatus",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.shotzBridgeStatus(args, std::move(done));
            })
        .withNativeFunction("shotzBridgeTransport",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.shotzBridgeTransport(args, std::move(done));
            })
        .withNativeFunction("shotzBridgeSetShow",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.shotzBridgeSetShow(args, std::move(done));
            })
        .withNativeFunction("shotzBridgeSetInfo",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.shotzBridgeSetInfo(args, std::move(done));
            })
        .withNativeFunction("shotzBridgeNewToken",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.shotzBridgeNewToken(args, std::move(done));
            })
        .withNativeFunction("shotzBridgeSetToken",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.shotzBridgeSetToken(args, std::move(done));
            })
        .withNativeFunction("shotzBridgeToken",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.shotzBridgeToken(args, std::move(done));
            })
        .withNativeFunction("shotzBridgeClearLockouts",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.shotzBridgeClearLockouts(args, std::move(done));
            })
        .withNativeFunction("shotzBridgeClock",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.shotzBridgeClock(args, std::move(done));
            })
        // BACKUP STRUKTURE [0.43.0] (WebBridge.h, WebBridgeBackup.cpp)
        .withNativeFunction("backupStatus",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.backupStatus(args, std::move(done));
            })
        .withNativeFunction("backupConfigure",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.backupConfigure(args, std::move(done));
            })
        .withNativeFunction("backupNewToken",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.backupNewToken(args, std::move(done));
            })
        .withNativeFunction("backupSetToken",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.backupSetToken(args, std::move(done));
            })
        .withNativeFunction("backupTakeOver",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.backupTakeOver(args, std::move(done));
            })
        .withNativeFunction("backupInterfaces",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.backupInterfaces(args, std::move(done));
            })
        .withNativeFunction("backupClock",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.backupClock(args, std::move(done));
            })
        .withNativeFunction("backupServe",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.backupServe(args, std::move(done));
            })
        .withNativeFunction("packageCreateStart",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.packageCreateStart(args, std::move(done));
            })
        .withNativeFunction("packageExtractStart",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.packageExtractStart(args, std::move(done));
            })
        .withNativeFunction("packageJobStatus",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.packageJobStatus(args, std::move(done));
            })
        .withNativeFunction("packageJobCancel",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.packageJobCancel(args, std::move(done));
            })
        .withNativeFunction("packageList",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.packageList(args, std::move(done));
            })
        .withNativeFunction("packageReadText",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.packageReadText(args, std::move(done));
            })
        .withNativeFunction("oscViewerStart",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.oscViewerStart(args, std::move(done));
            })
        .withNativeFunction("oscViewerStop",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.oscViewerStop(args, std::move(done));
            })
        .withNativeFunction("oscViewerStatus",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.oscViewerStatus(args, std::move(done));
            })
        .withNativeFunction("oscViewerPublish",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.oscViewerPublish(args, std::move(done));
            })
        .withNativeFunction("webRemoteStart",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.webRemoteStart(args, std::move(done));
            })
        .withNativeFunction("webRemoteStop",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.webRemoteStop(args, std::move(done));
            })
        .withNativeFunction("webRemoteStatus",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.webRemoteStatus(args, std::move(done));
            })
        .withNativeFunction("webRemoteAccess",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.webRemoteAccess(args, std::move(done));
            })
        .withNativeFunction("webRemoteNewPin",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.webRemoteNewPin(args, std::move(done));
            })
        .withNativeFunction("webRemotePublish",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.webRemotePublish(args, std::move(done));
            })
        .withNativeFunction("webRemoteRespond",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.webRemoteRespond(args, std::move(done));
            })
        .withNativeFunction("phoneAlert",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.phoneAlert(args, std::move(done));
            })
        .withNativeFunction("mcpRespond",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.mcpRespond(args, std::move(done));
            })
        .withNativeFunction("writeStemSourceFile",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.writeStemSourceFile(args, std::move(done));
            })
        .withNativeFunction("startAudioAnalysis",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.startAudioAnalysis(args, std::move(done));
            })
        .withNativeFunction("getAudioAnalysisStatus",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.getAudioAnalysisStatus(args, std::move(done));
            })
        .withNativeFunction("cancelAudioAnalysis",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.cancelAudioAnalysis(args, std::move(done));
            })
        .withNativeFunction("startStemSeparation",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.startStemSeparation(args, std::move(done));
            })
        .withNativeFunction("startDemucsSeparation",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.startDemucsSeparation(args, std::move(done));
            })
        .withNativeFunction("getStemSeparationStatus",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.getStemSeparationStatus(args, std::move(done));
            })
        .withNativeFunction("getDemucsSeparationStatus",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.getDemucsSeparationStatus(args, std::move(done));
            })
        .withNativeFunction("cancelStemSeparation",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.cancelStemSeparation(args, std::move(done));
            })
        .withNativeFunction("cancelDemucsSeparation",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.cancelDemucsSeparation(args, std::move(done));
            })
        .withNativeFunction("startTimedTranscript",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.startTimedTranscript(args, std::move(done));
            })
        .withNativeFunction("getTimedTranscriptStatus",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.getTimedTranscriptStatus(args, std::move(done));
            })
        .withNativeFunction("cancelTimedTranscript",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.cancelTimedTranscript(args, std::move(done));
            })
        .withNativeFunction("listStemModels",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.listStemModels(args, std::move(done));
            })
        .withNativeFunction("revealProjectAssets",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.revealProjectAssets(args, std::move(done));
            })
        .withNativeFunction("ensureProjectAssets",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.ensureProjectAssets(args, std::move(done));
            })
        .withNativeFunction("ensureSongAssetFolder",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.ensureSongAssetFolder(args, std::move(done));
            })
        .withNativeFunction("stemEngineStatus",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.stemEngineStatus(args, std::move(done));
            })
        .withNativeFunction("stemEngineCheck",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.stemEngineCheck(args, std::move(done));
            })
        .withNativeFunction("stemEngineInstall",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.stemEngineInstall(args, std::move(done));
            })
        .withNativeFunction("stemEngineInstallEarshot",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.stemEngineInstallEarshot(args, std::move(done));
            })
        .withNativeFunction("stemEngineInstallDeformer",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.stemEngineInstallDeformer(args, std::move(done));
            })
        .withNativeFunction("stemEngineCancel",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.stemEngineCancel(args, std::move(done));
            })
        .withNativeFunction("revealPath",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.revealPath(args, std::move(done));
            })
        // project folder system (Documents\StruKture): dialog-free file store + window / menu state
        .withNativeFunction("fsReadText",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.fsReadText(args, std::move(done));
            })
        .withNativeFunction("fsWriteText",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.fsWriteText(args, std::move(done));
            })
        .withNativeFunction("fsWriteBinary",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.fsWriteBinary(args, std::move(done));
            })
        .withNativeFunction("fsList",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.fsList(args, std::move(done));
            })
        .withNativeFunction("fsStat",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.fsStat(args, std::move(done));
            })
        .withNativeFunction("fsMkdir",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.fsMkdir(args, std::move(done));
            })
        .withNativeFunction("fsRemove",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.fsRemove(args, std::move(done));
            })
        .withNativeFunction("fsSha256",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.fsSha256(args, std::move(done));
            })
        .withNativeFunction("fsCopyFile",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.fsCopyFile(args, std::move(done));
            })
        .withNativeFunction("fsAppendPartial",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.fsAppendPartial(args, std::move(done));
            })
        .withNativeFunction("cacheSongAudio",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.cacheSongAudio(args, std::move(done));
            })
        .withNativeFunction("renderLiveMix",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.renderLiveMix(args, std::move(done));
            })
        .withNativeFunction("cancelLiveMix",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.cancelLiveMix(args, std::move(done));
            })
        .withNativeFunction("fsSpecialPaths",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.fsSpecialPaths(args, std::move(done));
            })
        // SHOW CHECK › machine health [0.40.0]: the drives under the show's paths
        .withNativeFunction("fsVolumes",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.fsVolumes(args, std::move(done));
            })
        .withNativeFunction("pickSaveFile",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.pickSaveFile(args, std::move(done));
            })
        .withNativeFunction("setCurrentProject",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.setCurrentProject(args, std::move(done));
            })
        .withNativeFunction("getCurrentProject",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.getCurrentProject(args, std::move(done));
            })
        .withNativeFunction("setWindowTitle",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                setWindowTitle(args.size() > 0 ? args[0].toString() : String());
                done(var(true));
            })
        // the window is closing [0.64.0]: appQuitAnswer(token, "working" | "clean" | "dirty", {name, error?}) (askPageToQuit)
        .withNativeFunction("appQuitAnswer",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                done(var(true));
                if (onQuitAnswer && args.size() > 1) onQuitAnswer(static_cast<int>(args[0]), args[1].toString(), args.size() > 2 ? args[2] : var());
            })
        // View › the workspace tabs (presets + the user's saved layouts) and the active one — the page reports them
        .withNativeFunction("setWorkspaces",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                workspaces.clear();
                if (args.size() > 0)
                    if (auto* arr = args[0].getArray())
                        for (const auto& v : *arr)
                            if (v.toString().isNotEmpty() && workspaces.size() < (menuViewWorkspaceEnd - menuViewWorkspaceBase))
                                workspaces.add(v.toString());
                currentWorkspace = args.size() > 1 ? args[1].toString() : String();
                menuItemsChanged();
                done(var(workspaces.size()));
            })
        // { name, version, build, platform } for About and Settings
        .withNativeFunction("appInfo",
            [this](const Array<var>&, WebBrowserComponent::NativeFunctionCompletion done) { done(appInfoVar()); })
        // SHOW CHECK › machine health [0.40.0]: the computer's CPU load over the last minute
        .withNativeFunction("machineLoad",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.machineLoad(args, std::move(done));
            })
        // the default browser, http(s) only (release notes, the user guide)
        .withNativeFunction("openUrl",
            [](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                const auto url = args.size() > 0 ? args[0].toString().trim() : String();
                const bool ok = (url.startsWithIgnoreCase("https://") || url.startsWithIgnoreCase("http://")) && juce::URL(url).launchInDefaultBrowser();
                done(var(ok));
            })
        .withNativeFunction("setRecentProjects",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                recentProjects.clear();
                if (args.size() > 0)
                    if (auto* arr = args[0].getArray())
                        for (const auto& v : *arr)
                            if (v.toString().isNotEmpty() && recentProjects.size() < (menuOpenRecentEnd - menuOpenRecentBase))
                                recentProjects.add(v.toString());
                menuItemsChanged();
                done(var(recentProjects.size()));
            })
        .withNativeFunction("httpGetText",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.httpGetText(args, std::move(done));
            })
        .withNativeFunction("httpRequest",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.httpRequest(args, std::move(done));
            })
        .withNativeFunction("oscSend",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.oscSend(args, std::move(done));
            })
        .withNativeFunction("oscBatch",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.oscBatch(args, std::move(done));
            })
        .withNativeFunction("artnetDmx",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.artnetDmx(args, std::move(done));
            })
        .withNativeFunction("oscOpenReceiver",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.oscOpenReceiver(args, std::move(done));
            })
        .withNativeFunction("oscCloseReceiver",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.oscCloseReceiver(args, std::move(done));
            })
        .withNativeFunction("oscListSenders",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.oscListSenders(args, std::move(done));
            })
        .withNativeFunction("oscSyncDestinations",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.oscSyncDestinations(args, std::move(done));
            })
        .withNativeFunction("oscEngineConfigure",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.oscEngineConfigure(args, std::move(done));
            })
        .withNativeFunction("oscEngineUpdate",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.oscEngineUpdate(args, std::move(done));
            })
        .withNativeFunction("nativeEngineConfigure",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.nativeEngineConfigure(args, std::move(done));
            })
        .withNativeFunction("nativeEngineTransport",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.nativeEngineTransport(args, std::move(done));
            })
        .withNativeFunction("nativeEngineSnapshot",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.nativeEngineSnapshot(args, std::move(done));
            })
        .withNativeFunction("resolumeTimelineConnect",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.resolumeTimelineConnect(args, std::move(done));
            })
        .withNativeFunction("resolumeTimelineSnapshot",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.resolumeTimelineSnapshot(args, std::move(done));
            })
        .withNativeFunction("resolumeTimelineProgram",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.resolumeTimelineProgram(args, std::move(done));
            })
        .withNativeFunction("resolumeTimelineTransport",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.resolumeTimelineTransport(args, std::move(done));
            })
        .withNativeFunction("resolumeTimelineArm",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.resolumeTimelineArm(args, std::move(done));
            })
        .withNativeFunction("resolumeTimelineDisconnect",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.resolumeTimelineDisconnect(args, std::move(done));
            })
        .withNativeFunction("resolumeTimelineThumbnail",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.resolumeTimelineThumbnail(args, std::move(done));
            })
        .withNativeFunction("lightactApiStart",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.lightactApiStart(args, std::move(done));
            })
        .withNativeFunction("lightactApiStop",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.lightactApiStop(args, std::move(done));
            })
        .withNativeFunction("lightactApiCommand",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.lightactApiCommand(args, std::move(done));
            })
        .withNativeFunction("lightactApiTransfer",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.lightactApiTransfer(args, std::move(done));
            })
        .withNativeFunction("lightactApiDrop",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.lightactApiDrop(args, std::move(done));
            })
        .withNativeFunction("lightactApiStatus",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.lightactApiStatus(args, std::move(done));
            })
        .withNativeFunction("nativeAudioLoad",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.nativeAudioLoad(args, std::move(done));
            })
        .withNativeFunction("nativeAudioTransport",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.nativeAudioTransport(args, std::move(done));
            })
        .withNativeFunction("nativeAudioSnapshot",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.nativeAudioSnapshot(args, std::move(done));
            })
        .withNativeFunction("listRealtimeAudioDevices",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.listRealtimeAudioDevices(args, std::move(done));
            })
        .withNativeFunction("startRealtimeAudio",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.startRealtimeAudio(args, std::move(done));
            })
        .withNativeFunction("stopRealtimeAudio",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.stopRealtimeAudio(args, std::move(done));
            })
        .withNativeFunction("getRealtimeAudioSnapshot",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.getRealtimeAudioSnapshot(args, std::move(done));
            })
        .withNativeFunction("realtimeMixFeatures",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.realtimeMixFeatures(args, std::move(done));
            })
        .withNativeFunction("essentiaLive",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.essentiaLive(args, std::move(done));
            })
        .withNativeFunction("essentiaSongStart",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.essentiaSongStart(args, std::move(done));
            })
        .withNativeFunction("essentiaSongStatus",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.essentiaSongStatus(args, std::move(done));
            })
        .withNativeFunction("essentiaSongCancel",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.essentiaSongCancel(args, std::move(done));
            })
        .withNativeFunction("timecodeConfigure",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.timecodeConfigure(args, std::move(done));
            })
        .withNativeFunction("timecodeSnapshot",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.timecodeSnapshot(args, std::move(done));
            })
        .withNativeFunction("timecodeSetEngine",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.timecodeSetEngine(args, std::move(done));
            })
        .withNativeFunction("timecodeSetShowLock",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.timecodeSetShowLock(args, std::move(done));
            })
        .withNativeFunction("timecodeBackupExport",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.timecodeBackupExport(args, std::move(done));
            })
        .withNativeFunction("timecodeBackupImport",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.timecodeBackupImport(args, std::move(done));
            })
        .withNativeFunction("timecodeGeneratorControl",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.timecodeGeneratorControl(args, std::move(done));
            })
        .withNativeFunction("timecodeSeekEngine",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.timecodeSeekEngine(args, std::move(done));
            })
        .withNativeFunction("timecodeLtcOut",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.timecodeLtcOut(args, std::move(done));
            })
        .withNativeFunction("timecodeLtcOutStatus",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.timecodeLtcOutStatus(args, std::move(done));
            })
        .withNativeFunction("timecodeLtcOutDevices",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.timecodeLtcOutDevices(args, std::move(done));
            })
        .withNativeFunction("tcDeviceStatus",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.tcDeviceStatus(args, std::move(done));
            })
        .withNativeFunction("tcDeviceInstall",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.tcDeviceInstall(args, std::move(done));
            })
        .withNativeFunction("timecodeListMtcDevices",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.timecodeListMtcDevices(args, std::move(done));
            })
        .withNativeFunction("timecodeScanProDJLink",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.timecodeScanProDJLink(args, std::move(done));
            })
        .withNativeFunction("timecodeScanStageLinQ",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.timecodeScanStageLinQ(args, std::move(done));
            })
        .withNativeFunction("djLinkConfigure",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.djLinkConfigure(args, std::move(done));
            })
        .withNativeFunction("djLinkSnapshot",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.djLinkSnapshot(args, std::move(done));
            })
        .withNativeFunction("djLinkTrackVisual",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.djLinkTrackVisual(args, std::move(done));
            })
        .withNativeFunction("djLinkTrackArt",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.djLinkTrackArt(args, std::move(done));
            })
        // ADOPT CUES [0.40.0]: a player's track's rekordbox cues
        .withNativeFunction("djLinkTrackCues",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.djLinkTrackCues(args, std::move(done));
            })
        .withNativeFunction("djLinkSaveTrack",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.djLinkSaveTrack(args, std::move(done));
            })
        .withNativeFunction("djLinkSaveStatus",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.djLinkSaveStatus(args, std::move(done));
            })
        .withNativeFunction("djLinkSaveCancel",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.djLinkSaveCancel(args, std::move(done));
            })
        .withNativeFunction("abletonLinkConfigure",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.abletonLinkConfigure(args, std::move(done));
            })
        .withNativeFunction("abletonLinkState",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.abletonLinkState(args, std::move(done));
            })
        .withNativeFunction("abletonLinkLead",
            [this](const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion done) {
                bridge.abletonLinkLead(args, std::move(done));
            });

    webView = std::make_unique<DiagnosticWebView>(*this, options);
    addAndMakeVisible(*webView);
    webView->setVisible(false);

    // Forward inbound OSC to JS via the strukture_osc event channel. Already on
    // the message thread (OscRouter uses MessageLoopCallback) so no marshalling.
    // false while the interface is not showing (emitEventIfBrowserIsVisible would drop it): the gateway answers at
    // once instead of leaving the MCP client waiting 300 s [0.41.0]
    bridge.setMcpEmitter([this](const var& payload) {
        if (! webView || ! webView->isVisible()) return false;
        webView->emitEventIfBrowserIsVisible("strukture_mcp", payload);
        return true;
    });
    // WEB REMOTE [0.44.0]: a phone's button for the page; false while the interface is not showing (answered at once)
    bridge.setWebRemoteEmitter([this](const var& payload) {
        if (! webView || ! webView->isVisible()) return false;
        webView->emitEventIfBrowserIsVisible("strukture_webremote", payload);
        return true;
    });
    // Batched: an external analyzer can send thousands of messages a second, so
    // the page gets one { t, dropped, msgs: [{ src, address, args, t }] } event
    // per tick (InboundOscBatch.h) instead of one event per message.
    bridge.setInboundOscEmitter([this](const strukture::OscRouter::InboundMessage& m) {
        oscInbound.push(m);
    });

    bridge.setNativeEngineEmitter([this](var payload) {
        if (! webView) return;
        webView->emitEventIfBrowserIsVisible("strukture_native_engine", payload);
    });

    bridge.setNativeAudioTransportEmitter([this](var payload) {
        if (! webView) return;
        webView->emitEventIfBrowserIsVisible("strukture_native_audio_transport", payload);
    });

    bridge.setNativeRealtimeAudioEmitter([this](var payload) {
        if (! webView) return;
        webView->emitEventIfBrowserIsVisible("strukture_realtime_audio", payload);
    });

    // Timecode lock / stop transitions: the page re-polls at once instead of on its next tick.
    bridge.setTimecodeEventEmitter([this](var payload) {
        if (! webView) return;
        webView->emitEventIfBrowserIsVisible("strukture_timecode", payload);
    });

    // BACKUP [0.43.0]: native -> page through evaluateJavascript, which JUCE does not gate on visibility (its events and
    // completions are dropped while the view is hidden after a js-error); `done` lets the inbox send the next batch
    bridge.setBackupInbox([this](const String& script, std::function<void()> done) {
        if (! webView) { if (done) done(); return; }
        webView->evaluateJavascript(script, [done](WebBrowserComponent::EvaluationResult) { if (done) done(); });
    });

    diagnosticOverlay.setAlwaysOnTop(true);
    diagnosticOverlay.setInterceptsMouseClicks(true, true);
    addAndMakeVisible(diagnosticOverlay);

    diagnosticTitle.setText("StruKture Diagnostics", dontSendNotification);
    diagnosticTitle.setFont(Font(FontOptions(18.0f).withStyle("Bold")));
    diagnosticTitle.setColour(Label::textColourId, Colours::white);
    diagnosticOverlay.addAndMakeVisible(diagnosticTitle);

    diagnosticStatus.setJustificationType(Justification::centredLeft);
    diagnosticStatus.setColour(Label::textColourId, Colour(0xffa8b0c0));
    diagnosticOverlay.addAndMakeVisible(diagnosticStatus);

    diagnosticLog.setMultiLine(true);
    diagnosticLog.setReadOnly(true);
    diagnosticLog.setScrollbarsShown(true);
    diagnosticLog.setColour(TextEditor::backgroundColourId, Colour(0xff0c0c10));
    diagnosticLog.setColour(TextEditor::textColourId, Colour(0xffd6dbe6));
    diagnosticLog.setColour(TextEditor::outlineColourId, Colour(0xff272730));
    diagnosticLog.setFont(Font(FontOptions(13.0f)));
    diagnosticOverlay.addAndMakeVisible(diagnosticLog);

    diagnosticReloadButton.onClick = [this] { reloadHtml(); };
    diagnosticCopyButton.onClick = [this] { SystemClipboard::copyTextToClipboard(diagnosticLog.getText()); };
    diagnosticOverlay.addAndMakeVisible(diagnosticReloadButton);
    diagnosticOverlay.addAndMakeVisible(diagnosticCopyButton);

    if (boot == nullptr) updateDiagnosticOverlay(true, "StruKture Diagnostics", "Loading UI...");
    appendDiagnostic("Resolved HTML root: " + (htmlDir == File{} ? String("<missing>") : htmlDir.getFullPathName()));
    appendDiagnostic("HTML entry: " + htmlEntryFile);

    if (htmlDir == File{}) {
        // Surface the misconfigured state in the window so the user sees it (on the splash while it is up).
        appendDiagnostic("UI folder not found");
        if (boot != nullptr) boot->bootFailed("UI folder not found", false);
        else updateDiagnosticOverlay(true, "UI folder not found", "Set STRUKTURE_HTML or bundle Resources/UI.");
        webView->goToURL("data:text/html,<h2 style='font-family:sans-serif;padding:2em'>"
                         "StruKture: UI folder not found.</h2>"
                         "<p style='font-family:sans-serif;padding:0 2em'>"
                         "Build the UI (<code>npm run build</code> in <code>frontend/</code>) so the build"
                         " bundles <code>UI/index.html</code> next to the executable.</p>");
    } else {
        // The resource provider serves any URL under the allowed origin, so
        // the initial nav goes there. "/" maps to the studio preview by default.
        const auto startUrl = getStartUrl();
        appendDiagnostic("Loading " + startUrl);
        webView->goToURL(startUrl);
    }

   #if JUCE_MAC
    MenuBarModel::setMacMainMenu(this);
   #else
    menuBar = std::make_unique<MenuBarComponent>(static_cast<MenuBarModel*>(this));
    addAndMakeVisible(*menuBar);
   #endif

    startTimerHz(4);
    setSize(1600, 1000);
}

MainComponent::~MainComponent() {
    stopTimer();
    bridge.prepareForShutdown();
    strukture::backup::releaseWebViewHook();   // BACKUP: before the webview goes
    // DiagnosticWebView keeps a reference to this owner. Destroy it explicitly
    // inside the destructor body, after bridge callbacks are detached, instead
    // of waiting for member teardown after the owner lifetime has ended.
    webView.reset();
   #if JUCE_MAC
    MenuBarModel::setMacMainMenu(nullptr);
   #endif
}

void MainComponent::resized() {
    auto contentBounds = getLocalBounds();
    if (menuBar)
        menuBar->setBounds(contentBounds.removeFromTop(LookAndFeel::getDefaultLookAndFeel()
            .getDefaultMenuBarHeight()));
    if (webView) webView->setBounds(contentBounds);
    diagnosticOverlay.setBounds(getLocalBounds().reduced(24));
    auto area = diagnosticOverlay.getLocalBounds().reduced(20);
    diagnosticTitle.setBounds(area.removeFromTop(28));
    diagnosticStatus.setBounds(area.removeFromTop(22));
    area.removeFromTop(10);
    auto buttons = area.removeFromBottom(36);
    diagnosticReloadButton.setBounds(buttons.removeFromLeft(120));
    buttons.removeFromLeft(8);
    diagnosticCopyButton.setBounds(buttons.removeFromLeft(120));
    area.removeFromBottom(8);
    diagnosticLog.setBounds(area);
}

StringArray MainComponent::getMenuBarNames() {
    return { "File", "Edit", "View", "Transport", "Help" };
}

PopupMenu MainComponent::getMenuForIndex(int topLevelMenuIndex, const String&) {
    PopupMenu menu;
    switch (topLevelMenuIndex) {
        case 0:
            menu.addItem(menuNewProject, "New Project");
            menu.addItem(menuOpenProject, "Open Project...");
            {
                PopupMenu recent;
                for (int i = 0; i < recentProjects.size(); ++i)
                    recent.addItem(menuOpenRecentBase + i, recentProjects[i]);
                if (recentProjects.isEmpty())
                    recent.addItem(menuOpenRecentEnd, "(no recent projects)", false);
                menu.addSubMenu("Open Recent", recent);
            }
            menu.addItem(menuSaveProject, "Save Project");
            menu.addItem(menuSaveProjectAs, "Save Project As...");
            menu.addSeparator();
            menu.addItem(menuExportPackage, "Export Package...");
            menu.addItem(menuImportPackage, "Import Package...");
            menu.addSeparator();
            menu.addItem(menuPreferences, "Preferences...");
            break;
        case 1:
            menu.addItem(menuUndo, "Undo");
            menu.addItem(menuRedo, "Redo");
            menu.addSeparator();
            menu.addItem(menuCut, "Cut");
            menu.addItem(menuCopy, "Copy");
            menu.addItem(menuPaste, "Paste");
            menu.addItem(menuSelectAll, "Select All");
            menu.addSeparator();
            menu.addItem(menuKeyboardShortcuts, "Keyboard Shortcuts...");
            break;
        case 2:
            // the workspace tabs as the page has them right now (presets + the user's saved layouts); the active one ticked
            if (workspaces.isEmpty()) {
                menu.addItem(menuViewStudio, "STUDIO");
                menu.addItem(menuViewRealtime, "REALTIME");
                menu.addItem(menuViewPerform, "PERFORM");
            }
            for (int i = 0; i < workspaces.size() && i < (menuViewWorkspaceEnd - menuViewWorkspaceBase); ++i)
                menu.addItem(menuViewWorkspaceBase + i, workspaces[i], true, workspaces[i] == currentWorkspace);
            menu.addSeparator();
            menu.addItem(menuViewLibrary, "Set List");
            menu.addItem(menuViewSettings, "Settings...");
            break;
        case 3:
            menu.addItem(menuPlayPause, "Play / Pause");
            menu.addItem(menuStop, "Stop");
            menu.addItem(menuGoToStart, "Go to Start");
            break;
        case 4:
            menu.addItem(menuHelpGuide, "User Guide");
            menu.addItem(menuHelpReleases, "Release Notes");
            menu.addItem(menuKeyboardShortcuts, "Keyboard Shortcuts...");
            menu.addItem(menuTroubleshooting, "Troubleshooting Log...");
            menu.addSeparator();
            menu.addItem(menuAbout, "About StruKture");
            break;
        default:
            break;
    }
    return menu;
}

/** An on/off switch from the environment, read as STRUKTURE_MCP_DEV is: 1, true, yes or on. */
static bool envSwitchOn(const char* name) {
    const auto v = juce::SystemStats::getEnvironmentVariable(name, "").trim().toLowerCase();
    return v == "1" || v == "true" || v == "yes" || v == "on";
}

/** { name, version, build } for the About dialog and Settings. */
var MainComponent::appInfoVar() {
    auto* o = new DynamicObject();
    o->setProperty("name", "StruKture");
    o->setProperty("version", JUCE_APPLICATION_VERSION_STRING);
   #ifdef STRUKTURE_APP_BUILD_VERSION_STRING
    o->setProperty("build", STRUKTURE_APP_BUILD_VERSION_STRING);
   #else
    o->setProperty("build", "");
   #endif
    o->setProperty("platform", juce::SystemStats::getOperatingSystemName());
    // [0.62.0] the public builds carry no trained PulseNet model: BUNDLED shows disabled and runs OFF there
    o->setProperty("bundledPulseNet", NativeRealtimeAudioAnalyzer::defaultBundledPulseNetModel().existsAsFile());
    // [0.62.0] STRUKTURE_ACCEPT_NOTICE=1 skips the once-per-computer USE AT YOUR OWN RISK notice (a test rig, CI)
    o->setProperty("acceptNotice", envSwitchOn("STRUKTURE_ACCEPT_NOTICE"));
    return var(o);
}

void MainComponent::emitNativeCommand(const String& command, var extra) {
    if (!webView) return;
    auto payload = new DynamicObject();
    payload->setProperty("command", command);
    if (auto* more = extra.getDynamicObject())
        for (const auto& p : more->getProperties())
            payload->setProperty(p.name, p.value);
    webView->emitEventIfBrowserIsVisible("strukture_native_command", var(payload));
}

void MainComponent::askPageToQuit(int token) {
    auto* extra = new DynamicObject();
    extra->setProperty("token", token);
    emitNativeCommand("app.quit", var(extra));
}

void MainComponent::setWindowTitle(const String& title) {
    pageTitle = title;
    applyWindowTitle();
}

void MainComponent::applyWindowTitle() {
    // BACKUP [0.43.0]: "STANDBY · " while this computer is not LIVE, set natively - the taskbar and Alt-Tab say it,
    // and a frozen page cannot hide it (the 4 Hz timer re-applies it)
    appliedTitlePrefix = bridge.backupTitlePrefix();
    if (auto* w = dynamic_cast<DocumentWindow*>(getTopLevelComponent()))
        w->setName(appliedTitlePrefix + (pageTitle.isNotEmpty() ? pageTitle : String("StruKture")));
}

void MainComponent::menuItemSelected(int menuItemId, int) {
    if (menuItemId >= menuOpenRecentBase && menuItemId < menuOpenRecentBase + recentProjects.size()) {
        auto extra = new DynamicObject();
        extra->setProperty("path", recentProjects[menuItemId - menuOpenRecentBase]);
        emitNativeCommand("file.open_recent", var(extra));
        return;
    }
    if (menuItemId >= menuViewWorkspaceBase && menuItemId < menuViewWorkspaceBase + workspaces.size()) {
        auto extra = new DynamicObject();
        extra->setProperty("name", workspaces[menuItemId - menuViewWorkspaceBase]);
        emitNativeCommand("view.workspace", var(extra));
        return;
    }
    switch (menuItemId) {
        case menuNewProject: emitNativeCommand("file.new"); break;
        case menuOpenProject: emitNativeCommand("file.open"); break;
        case menuSaveProject: emitNativeCommand("file.save"); break;
        case menuSaveProjectAs: emitNativeCommand("file.save_as"); break;
        case menuExportPackage: emitNativeCommand("file.export_package"); break;
        case menuImportPackage: emitNativeCommand("file.import_package"); break;
        case menuPreferences: emitNativeCommand("file.preferences"); break;
        case menuUndo: emitNativeCommand("undo"); break;
        case menuRedo: emitNativeCommand("redo"); break;
        case menuCut: emitNativeCommand("cut"); break;
        case menuCopy: emitNativeCommand("copy"); break;
        case menuPaste: emitNativeCommand("paste"); break;
        case menuSelectAll: emitNativeCommand("select_all"); break;
        case menuKeyboardShortcuts: emitNativeCommand("keyboard_shortcuts"); break;
        case menuViewLibrary: emitNativeCommand("view.library"); break;
        case menuViewStudio: emitNativeCommand("view.studio"); break;
        case menuViewMapper: emitNativeCommand("view.mapper"); break;
        case menuViewPerform: emitNativeCommand("view.perform"); break;
        case menuViewRealtime: emitNativeCommand("view.realtime"); break;
        case menuViewSettings: emitNativeCommand("view.settings"); break;
        case menuPlayPause: emitNativeCommand("transport.play_pause"); break;
        case menuStop: emitNativeCommand("transport.stop"); break;
        case menuGoToStart: emitNativeCommand("transport.start"); break;
        case menuTroubleshooting: emitNativeCommand("file.troubleshooting_log"); break;
        case menuAbout: emitNativeCommand("app.about", appInfoVar()); break;
        case menuHelpReleases: juce::URL(kReleasesUrl).launchInDefaultBrowser(); break;
        // the guide of this version, offline, in the USER GUIDE panel (ONLINE there opens the newest one)
        case menuHelpGuide: emitNativeCommand("help.guide", {}); break;
        default: break;
    }
}

void MainComponent::paint(Graphics& g) {
    g.fillAll(Colour(0xff07070a));      // matches the HTML void palette
}

void MainComponent::handlePageAboutToLoad(const String& url) {
    frontendBootReady = false;
    pageFinished = false;
    pageFinishedAtMs = 0.0;
    if (webView) webView->setVisible(false);
    if (boot != nullptr) boot->bootStep("page");
    else updateDiagnosticOverlay(true, "StruKture Diagnostics", "Loading UI...");
    appendDiagnostic("pageAboutToLoad: " + url);
}

void MainComponent::handlePageFinishedLoading(const String& url) {
    pageFinished = true;
    pageFinishedAtMs = Time::getMillisecondCounterHiRes();
    if (frontendBootReady) {
        if (webView) webView->setVisible(true);
        updateDiagnosticOverlay(false, "StruKture Diagnostics", "UI booted successfully.");
    } else {
        if (webView) webView->setVisible(false);
        if (boot == nullptr) updateDiagnosticOverlay(true, "StruKture Diagnostics", "Page finished loading, waiting for UI boot.");
    }
    appendDiagnostic("pageFinishedLoading: " + url);
}

bool MainComponent::handlePageLoadHadNetworkError(const String& errorInfo) {
    appendDiagnostic("pageLoadHadNetworkError: " + errorInfo);
    if (webView) webView->setVisible(false);
    if (boot != nullptr) boot->bootFailed(errorInfo, false);
    else updateDiagnosticOverlay(true, "Page load failed", errorInfo);
    return false;
}

void MainComponent::handleFrontendDiagnostic(var payload) {
    auto* obj = payload.getDynamicObject();
    if (obj == nullptr) {
        appendDiagnostic("frontend: " + describeVar(payload));
        return;
    }

    const auto type = obj->getProperty("type").toString();
    const auto href = obj->getProperty("href").toString();

    // the splash [0.62.0]: the interface's start-up steps, then done once the start screen is up (or a project opened by
    // itself); from then on the splash is gone and the overlay below handles everything, as before
    if (type == "boot-step") {
        const auto id = obj->getProperty("id").toString();
        appendDiagnostic("frontend boot-step: " + id);
        if (boot != nullptr) boot->bootStep(id.toStdString());
        return;
    }
    if (type == "boot-done") {
        appendDiagnostic("frontend boot-done");
        if (boot != nullptr) boot->bootDone();
        boot = nullptr;
        return;
    }

    if (type == "boot-ready") {
        frontendBootReady = true;
        frontendBootReadyOnce = true;
        if (webView) webView->setVisible(true);
        updateDiagnosticOverlay(false, "StruKture Diagnostics", "UI booted successfully.");
        appendDiagnostic("frontend boot-ready: " + obj->getProperty("note").toString());
        return;
    }

    if (type == "js-error" || type == "unhandled-rejection") {
        const auto message = obj->getProperty("message").toString();
        // Chromium reports "ResizeObserver loop completed with undelivered notifications." (or "... loop limit exceeded")
        // as a window error, though nothing threw: the sizes it held back arrive on the next frame. Hiding the UI for it
        // left 0.59.0 on this overlay at boot whenever CURVE LAB was open [0.59.1] - note it, keep the page
        if (type == "js-error" && message.startsWith("ResizeObserver loop")) {
            appendDiagnostic("frontend layout notice (UI kept): " + message);
            return;
        }
        if (boot != nullptr) {   // still starting: the splash names it, and a later step clears it
            appendDiagnostic("frontend " + type + ": " + message);
            boot->bootFailed(message, true);
            return;
        }
        if (frontendBootReady) {
            // the page is up: one handler failed and the rest runs on, the show with it. It is in the page's LOG and noted
            // here; hiding the whole interface for it took the show from the operator [0.64.0]
            noteFrontendError("frontend " + type + " (UI kept): " + message);
            return;
        }
        appendDiagnostic("frontend " + type + ": " + message);
        if (webView) webView->setVisible(false);
        updateDiagnosticOverlay(true, "Frontend runtime error", message);
        return;
    }

    if (type == "ui-gone") {   // an error took the interface off the page: nothing is left to look at, and Reload UI brings it back
        const auto message = obj->getProperty("message").toString();
        appendDiagnostic("frontend ui-gone: " + message);
        if (boot != nullptr) {
            boot->bootFailed(message, true);
            return;
        }
        if (webView) webView->setVisible(false);
        updateDiagnosticOverlay(true, "Frontend runtime error", message);
        return;
    }

    if (type == "boot-timeout") {
        const auto detail = "href=" + href + " title=" + obj->getProperty("title").toString();
        appendDiagnostic("frontend boot-timeout: " + detail);
        if (boot != nullptr) return;   // a slow start is not an error: the splash says so itself at 8 s
        if (webView) webView->setVisible(false);
        updateDiagnosticOverlay(true, "Frontend boot timeout", detail);
        return;
    }

    appendDiagnostic("frontend " + type + ": " + describeVar(payload));
}

void MainComponent::reloadHtml() {
    frontendBootReady = false;
    pageFinished = false;
    pageFinishedAtMs = 0.0;
    appendDiagnostic("Reload requested");
    if (webView) {
        webView->setVisible(false);
        webView->goToURL(getStartUrl());
    }
    if (boot == nullptr) updateDiagnosticOverlay(true, "StruKture Diagnostics", "Reloading UI...");
}

String MainComponent::diagnosticText() const {
    StringArray lines;
    for (const auto& entry : diagnosticEntries)
        lines.add(entry);
    return lines.joinIntoString("\n");
}

void MainComponent::timerCallback() {
    // one whole-machine CPU reading a second for SHOW CHECK's machine health [0.40.0]
    bridge.sampleMachineLoad(Time::getMillisecondCounterHiRes());
    // BACKUP [0.43.0]: the title's STANDBY prefix follows the role even while the page is frozen; a view hidden after a
    // js-error or a boot timeout is `pg.hid` in the heartbeat (it still pushes, so it still follows)
    if (bridge.backupTitlePrefix() != appliedTitlePrefix) applyWindowTitle();
    bridge.setBackupPageHidden(frontendBootReadyOnce && webView != nullptr && ! webView->isVisible());
    if (boot == nullptr && pageFinished && ! frontendBootReady && pageFinishedAtMs > 0) {
        const auto elapsedMs = Time::getMillisecondCounterHiRes() - pageFinishedAtMs;
        if (elapsedMs > 3500.0) {
            if (webView) webView->setVisible(false);
            updateDiagnosticOverlay(true,
                                    "UI did not finish booting",
                                    "The page loaded, but no boot-ready signal arrived.");
        }
    }
}

void MainComponent::appendDiagnostic(const String& line) {
    Logger::writeToLog("[StruKture] " + line);
    diagnosticEntries.push_back(Time::getCurrentTime().formatted("%H:%M:%S") + "  " + line);
    while (diagnosticEntries.size() > 80)
        diagnosticEntries.pop_front();
    refreshDiagnosticText();
}

void MainComponent::noteFrontendError(const String& line) {
    // an error in something that runs every frame comes back every frame
    const auto now = Time::getMillisecondCounterHiRes();
    if (frontendErrorNotedAtMs > 0.0 && now - frontendErrorNotedAtMs < 1000.0) { ++frontendErrorsLeftOut; return; }
    frontendErrorNotedAtMs = now;
    appendDiagnostic(line + (frontendErrorsLeftOut > 0 ? " (" + String(frontendErrorsLeftOut) + " more since the last line)" : String()));
    frontendErrorsLeftOut = 0;
}

void MainComponent::updateDiagnosticOverlay(bool visible, const String& title, const String& status) {
    diagnosticTitle.setText(title, dontSendNotification);
    diagnosticStatus.setText(status, dontSendNotification);
    diagnosticOverlay.setVisible(visible);
    if (visible)
        diagnosticOverlay.toFront(true);
}

void MainComponent::refreshDiagnosticText() {
    diagnosticLog.setText(diagnosticText(), dontSendNotification);
}
