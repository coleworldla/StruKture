// Main.cpp — JUCEApplication entry point for the StruKture standalone shell.
//
// Boots a single document window that hosts MainComponent (the
// WebBrowserComponent + native bridge). All audio/timecode work happens in
// the shared core (SmpteEngine); JUCE is purely the host + UI transport.

#include <juce_gui_extra/juce_gui_extra.h>

#include "MainComponent.h"
#include "PulseNetAppSmoke.h"
#include "QuitHandshake.h"
#include "backup/BackupConfig.h"
#include "backup/HostSupport.h"
#include "boot/SplashWindow.h"

#if JUCE_MAC
 #include "MacHost.h"
 #include <csignal>
#endif

class StruKtureApplication : public juce::JUCEApplication,
                             private juce::Timer {
public:
    StruKtureApplication() = default;

    const juce::String getApplicationName() override       { return JUCE_APPLICATION_NAME_STRING; }
    const juce::String getApplicationVersion() override    { return JUCE_APPLICATION_VERSION_STRING; }
    bool moreThanOneInstanceAllowed() override
    {
        // The hidden offline smoke worker must remain runnable while the
        // interactive app is open; it never creates a window or touches live audio.
        return strukture::isPulseNetAppSmokeInvocation();
    }

    void initialise(const juce::String& /*cmd*/) override {
       #if JUCE_MAC
        // [0.41.0] the MCP gateway, the UNREAL BRIDGE, the OSC viewer and the Notch link all write to peers that can
        // vanish: a write to a closed socket must fail, not kill the app (SO_NOSIGPIPE covers only the first two)
        std::signal(SIGPIPE, SIG_IGN);
       #endif
        if (strukture::isPulseNetAppSmokeInvocation()) {
            setApplicationReturnValue(strukture::runPulseNetAppSmoke());
            quit();
            return;
        }
       #if JUCE_MAC
        strukture::mac::keepRunning();   // [0.65.0] never slowed behind another program, no sleep in the middle of a show
       #endif
        // BACKUP [0.43.0]: a computer that may have to take over keeps its page at full speed while hidden - set before
        // the first WebView exists (it applies to WebViews made after it)
        if (strukture::backup::BackupConfig::bootHeldNow())
            strukture::backup::applyWebViewBackgroundArgs();
        using strukture::boot::Phase;
        using strukture::boot::SplashWindow;
        // [0.62.0] STRUKTURE_SPLASH_PREVIEW=running|slow|failed shows only the splash, held in that state (CI screenshots)
        const auto preview = juce::SystemStats::getEnvironmentVariable("STRUKTURE_SPLASH_PREVIEW", {}).trim().toLowerCase();
        if (preview.isNotEmpty()) {
            splash = std::make_unique<SplashWindow>(splashVersionLine(), MainWindow::plannedBounds());
            splash->showPreview(preview == "failed" ? Phase::failed : preview == "slow" ? Phase::slow : Phase::running);
            splash->setVisible(true);
            return;
        }
        // the splash [0.62.0] comes up first and stays in front; the main window opens exactly when and as it always did,
        // and nothing waits on the splash
        splash = std::make_unique<SplashWindow>(splashVersionLine(), MainWindow::plannedBounds());
        splash->setVisible(true);
        if (auto* peer = splash->getPeer()) peer->performAnyPendingRepaintsNow();
        mainWindow = std::make_unique<MainWindow>(getApplicationName(), splash.get());
        mainWindow->onClose = [this] { requestQuit(true); };
        mainWindow->onQuitAnswer([this](int token, const juce::String& state, const juce::var& info) {
            quitStep(quitHandshake.answered(token, state, info, juce::Time::getMillisecondCounterHiRes()));
        });
        splash->setAlwaysOnTop(true);
        splash->toFront(false);
        splash->bootStep("webview");
        splash->onReload = [this] { if (mainWindow != nullptr) mainWindow->reloadHtml(); };
        splash->logText = [this] { return mainWindow != nullptr ? mainWindow->diagnosticText() : juce::String(); };
    }

    void shutdown() override {
        stopTimer();
        mainWindow = nullptr;
        splash = nullptr;
    }

    // the system asks (a log-off, a shutdown) or the splash's QUIT: Windows takes the app for one that blocks the shutdown
    // unless it quits within this call, so the page is not asked here
    void systemRequestedQuit() override { requestQuit(false); }

private:
    /** the window's close button, and the system: the questions about a running show first, then - `askPage` - the page [0.64.0] */
    void requestQuit(bool askPage) {
        if (askPage && quitHandshake.busy()) return;
        // BACKUP on [0.43.0]: the quit says what happens to the show - a LIVE computer with an ARMED STANDBY hands it
        // over (bye), a STANDBY leaves the show without one
        using Kind = WebBridge::BackupQuitWarning::Kind;
        if (mainWindow != nullptr) {
            const auto w = mainWindow->backupQuitWarning();
            if (w.kind == Kind::liveArmed || w.kind == Kind::standby
                || (w.kind == Kind::liveUnarmed && mainWindow->hasLiveOutputs())) {
                confirmQuit(w.title, w.text, w.quitLabel, w.keepLabel, [this] { askPageThenQuit(); });
                return;
            }
        }
        // A stray Cmd+Q must not silently kill a live show: confirm whenever
        // OSC or a native timecode protocol output is active.
        if (mainWindow != nullptr && mainWindow->hasLiveOutputs()) {
            confirmQuit("Live outputs are armed",
                        "StruKture is currently streaming OSC or timecode output.\n"
                        "Quitting will stop all routes immediately.",
                        "Quit Anyway", "Keep Running", [this] { askPageThenQuit(); });
            return;
        }
        if (askPage) askPageThenQuit(); else quit();
    }

    void askPageThenQuit() {
        quitStep(quitHandshake.requested(mainWindow != nullptr && mainWindow->pageCanAnswer(), juce::Time::getMillisecondCounterHiRes()));
    }

    void quitStep(strukture::QuitHandshake::Action action) {
        using Action = strukture::QuitHandshake::Action;
        if (action == Action::ask) { mainWindow->askPageToQuit(quitHandshake.token()); startTimer(100); }
        if (! quitHandshake.waiting()) stopTimer();
        if (action == Action::quit) quit();
        if (action == Action::confirm)
            confirmQuit(strukture::QuitHandshake::title, quitHandshake.text(), strukture::QuitHandshake::quitLabel,
                        strukture::QuitHandshake::keepLabel, [this] { quit(); });
    }

    void timerCallback() override { quitStep(quitHandshake.tick(juce::Time::getMillisecondCounterHiRes())); }

    void confirmQuit(const juce::String& title, const juce::String& text, const juce::String& quitLabel, const juce::String& keepLabel,
                     std::function<void()> onQuit) {
        if (! quitHandshake.openBox()) return;
        juce::AlertWindow::showOkCancelBox(
            juce::MessageBoxIconType::WarningIcon, title, text, quitLabel, keepLabel, nullptr,
            juce::ModalCallbackFunction::create([this, onQuit = std::move(onQuit)](int result) {
                quitHandshake.boxAnswered(result == 1);
                if (result == 1) onQuit();
            }));
    }

    strukture::QuitHandshake quitHandshake;

    // "0.62.0 · build 207", the splash's top right
    static juce::String splashVersionLine() {
        auto line = juce::String(JUCE_APPLICATION_VERSION_STRING);
       #ifdef STRUKTURE_APP_BUILD_VERSION_STRING
        line << juce::String::fromUTF8(" \xC2\xB7 build ") << STRUKTURE_APP_BUILD_VERSION_STRING;
       #endif
        return line;
    }

    class MainWindow : public juce::DocumentWindow {
    public:
        MainWindow(const juce::String& name, strukture::boot::BootListener* boot)
            : juce::DocumentWindow(name,
                                   juce::Desktop::getInstance().getDefaultLookAndFeel()
                                       .findColour(juce::ResizableWindow::backgroundColourId),
                                   DocumentWindow::allButtons) {
            setUsingNativeTitleBar(true);
            content = new MainComponent(boot);
            setContentOwned(content, true);
            setResizable(true, true);
            setResizeLimits(880, 540, 20000, 20000);
            placeOnScreen();
            setVisible(true);
            fitToDisplay();   // the native frame only exists (and can be measured) once the window is shown
        }

        ~MainWindow() override { rememberBounds(); }

        bool hasLiveOutputs() const { return content != nullptr && content->hasLiveOutputs(); }
        WebBridge::BackupQuitWarning backupQuitWarning() const {
            return content != nullptr ? content->backupQuitWarning() : WebBridge::BackupQuitWarning {};
        }

        std::function<void()> onClose;
        void closeButtonPressed() override {
            rememberBounds();
            if (onClose) onClose();
        }

        // the quit handshake with the page [0.64.0]
        bool pageCanAnswer() const { return content != nullptr && content->pageCanAnswer(); }
        void askPageToQuit(int token) { if (content != nullptr) content->askPageToQuit(token); }
        void onQuitAnswer(std::function<void(int, const juce::String&, const juce::var&)> answer) { if (content != nullptr) content->onQuitAnswer = std::move(answer); }

        // the splash's RELOAD and COPY LOG
        void reloadHtml() { if (content != nullptr) content->reloadHtml(); }
        juce::String diagnosticText() const { return content != nullptr ? content->diagnosticText() : juce::String(); }

        // where placeOnScreen() will put the window, worked out before it exists, so the splash opens on that display:
        // the saved position when there is one, else the primary display's usable area
        static juce::Rectangle<int> plannedBounds() {
            const auto& displays = juce::Desktop::getInstance().getDisplays();
            const auto* primary = displays.getPrimaryDisplay();
            const auto area = primary != nullptr ? primary->userArea : juce::Rectangle<int>(0, 0, 1280, 720);
            const auto saved = boundsFile();
            if (saved.existsAsFile()) {
                juce::StringArray tokens;
                tokens.addTokens(saved.loadFileAsString(), false);
                tokens.removeEmptyStrings();
                const int first = tokens[0].startsWithIgnoreCase("fs") ? 1 : 0;   // as restoreWindowStateFromString reads it
                if (tokens.size() >= first + 4) {
                    const juce::Rectangle<int> r(tokens[first].getIntValue(), tokens[first + 1].getIntValue(),
                                                 tokens[first + 2].getIntValue(), tokens[first + 3].getIntValue());
                    if (!r.isEmpty()) return r;
                }
            }
            return area;
        }

    private:
        // Fit the window to the display it opens on (never larger than the usable
        // area, always fully on screen), restoring the last position when it still
        // fits; a 1600×1000 default cropped the title bar on smaller laptops.
        void placeOnScreen() {
            const auto& displays = juce::Desktop::getInstance().getDisplays();
            const auto* primary = displays.getPrimaryDisplay();
            const auto area = primary != nullptr ? primary->userArea : juce::Rectangle<int>(0, 0, 1280, 720);
            const int w = juce::jlimit(880, juce::jmax(880, area.getWidth() - 24), 1600);
            const int h = juce::jlimit(540, juce::jmax(540, area.getHeight() - 24), 1000);
            centreWithSize(w, h);
            const auto saved = boundsFile();
            if (saved.existsAsFile()) {
                const auto state = saved.loadFileAsString().trim();
                if (state.isNotEmpty()) restoreWindowStateFromString(state);
                // whatever was restored, keep it inside the current display
                auto b = getBounds();
                const auto* d = displays.getDisplayForRect(b);
                const auto ua = d != nullptr ? d->userArea : area;
                b.setSize(juce::jmin(b.getWidth(), ua.getWidth()), juce::jmin(b.getHeight(), ua.getHeight()));
                b.setPosition(juce::jlimit(ua.getX(), juce::jmax(ua.getX(), ua.getRight() - b.getWidth()), b.getX()),
                              juce::jlimit(ua.getY(), juce::jmax(ua.getY(), ua.getBottom() - b.getHeight()), b.getY()));
                setBounds(b);
            }
        }

        // JUCE bounds describe the client area; the OS title bar and borders sit
        // outside it. Shrink / move so the whole frame stays inside the display.
        void fitToDisplay() {
            auto* peer = getPeer();
            if (peer == nullptr) return;
            const auto frame = peer->getFrameSize();
            const auto& displays = juce::Desktop::getInstance().getDisplays();
            const auto* d = displays.getDisplayForRect(getBounds());
            if (d == nullptr) d = displays.getPrimaryDisplay();
            if (d == nullptr) return;
            const auto ua = d->userArea;
            auto b = getBounds();
            const int maxW = juce::jmax(880, ua.getWidth() - frame.getLeftAndRight());
            const int maxH = juce::jmax(540, ua.getHeight() - frame.getTopAndBottom());
            b.setSize(juce::jmin(b.getWidth(), maxW), juce::jmin(b.getHeight(), maxH));
            const int minX = ua.getX() + frame.getLeft();
            const int minY = ua.getY() + frame.getTop();
            const int maxX = ua.getRight() - frame.getRight() - b.getWidth();
            const int maxY = ua.getBottom() - frame.getBottom() - b.getHeight();
            b.setPosition(juce::jlimit(minX, juce::jmax(minX, maxX), b.getX()),
                          juce::jlimit(minY, juce::jmax(minY, maxY), b.getY()));
            if (b != getBounds()) setBounds(b);
        }

        static juce::File boundsFile() {
#if JUCE_WINDOWS
            auto dir = juce::File::getSpecialLocation(juce::File::windowsLocalAppData);
#else
            auto dir = juce::File::getSpecialLocation(juce::File::userApplicationDataDirectory);
#endif
            dir = dir.getChildFile("StruKture");
            dir.createDirectory();
            return dir.getChildFile("window.txt");
        }

        void rememberBounds() {
            if (isMinimised()) return;
            boundsFile().replaceWithText(getWindowStateAsString());
        }

    private:
        MainComponent* content = nullptr;   // owned via setContentOwned

        JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(MainWindow)
    };

    std::unique_ptr<MainWindow> mainWindow;
    std::unique_ptr<strukture::boot::SplashWindow> splash;
};

START_JUCE_APPLICATION(StruKtureApplication)
