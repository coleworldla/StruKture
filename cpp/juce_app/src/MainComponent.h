// MainComponent.h — window content: WebBrowserComponent + native bridge.
//
// Serves UI/*.html through JUCE's resource-provider mechanism (so the
// page is same-origin with the `juce://` scheme and can call bridge
// functions via window.__JUCE__.backend.invoke("name", [args])).

#pragma once

#include <juce_gui_extra/juce_gui_extra.h>
#include <deque>
#include <functional>

#include "WebBridge.h"
#include "InboundOscBatch.h"
#include "boot/BootListener.h"

class MainComponent : public juce::Component,
                      private juce::Timer,
                      private juce::MenuBarModel {
public:
    // `boot` is the start-up splash [0.62.0]: it hears the start-up steps until boot-done, and real errors go to it instead
    // of the in-window overlay. Without one (or after boot-done) everything behaves as before.
    explicit MainComponent(strukture::boot::BootListener* boot = nullptr);
    ~MainComponent() override;

    void resized() override;
    void paint(juce::Graphics& g) override;

    void handlePageAboutToLoad(const juce::String& url);
    void handlePageFinishedLoading(const juce::String& url);
    bool handlePageLoadHadNetworkError(const juce::String& errorInfo);
    void handleFrontendDiagnostic(juce::var payload);
    void reloadHtml();
    // the diagnostics log, as the overlay's Copy Log and the splash's COPY LOG copy it
    juce::String diagnosticText() const;

    // True while OSC or a native timecode protocol output is armed. The app
    // shell uses this to confirm before quitting mid-show.
    bool hasLiveOutputs() const { return bridge.hasLiveOutputs(); }
    // BACKUP [0.43.0]: the quit guard's words when BACKUP is on (asked before hasLiveOutputs)
    WebBridge::BackupQuitWarning backupQuitWarning() const { return bridge.backupQuitWarning(); }

    // The window is closing [0.64.0], QuitHandshake.h: the page gets `app.quit` {token} and answers through appQuitAnswer.
    // pageCanAnswer: it has started and is on screen (an event to a hidden view is dropped)
    bool pageCanAnswer() const { return frontendBootReady && webView != nullptr && webView->isVisible(); }
    void askPageToQuit(int token);
    std::function<void(int token, const juce::String& state, const juce::var& info)> onQuitAnswer;

private:
    // HTML file discovery. STRUKTURE_HTML may point to either a UI directory or a
    // specific HTML file, which lets splinter previews run in the native shell
    // without replacing the studio preview entry file.
    juce::File locateHtmlRoot();
    juce::String getStartUrl() const;

    WebBridge                                     bridge;
    std::unique_ptr<juce::WebBrowserComponent>    webView;
    std::unique_ptr<juce::MenuBarComponent>       menuBar;
    juce::File                                    htmlDir;
    juce::String                                  htmlEntryFile { "index.html" };
    juce::Component                               diagnosticOverlay;
    juce::Label                                   diagnosticTitle;
    juce::Label                                   diagnosticStatus;
    juce::TextEditor                              diagnosticLog;
    juce::TextButton                              diagnosticReloadButton { "Reload UI" };
    juce::TextButton                              diagnosticCopyButton { "Copy Log" };
    bool                                          frontendBootReady = false;
    bool                                          frontendBootReadyOnce = false;   // BACKUP's `pg.hid`: hidden after it booted
    bool                                          pageFinished = false;
    double                                        pageFinishedAtMs = 0.0;
    std::deque<juce::String>                      diagnosticEntries;
    strukture::boot::BootListener*                boot = nullptr;   // the splash until boot-done, then null

    void timerCallback() override;
    juce::StringArray getMenuBarNames() override;
    juce::PopupMenu getMenuForIndex(int topLevelMenuIndex,
                                    const juce::String& menuName) override;
    void menuItemSelected(int menuItemId, int topLevelMenuIndex) override;
    void emitNativeCommand(const juce::String& command, juce::var extra = {});
    // "<project> — StruKture" from the UI (setWindowTitle native function)
    void setWindowTitle(const juce::String& title);
    // the page's title with BACKUP's "STANDBY · " prefix in front while this computer is not LIVE [0.43.0]
    void applyWindowTitle();
    juce::String                                  pageTitle;
    juce::String                                  appliedTitlePrefix;
    // File › Open Recent entries pushed by the UI (setRecentProjects native function)
    juce::StringArray                             recentProjects;
    // View › the workspace tabs the page reports (setWorkspaces native function) and the active one
    juce::StringArray                             workspaces;
    juce::String                                  currentWorkspace;
    juce::var appInfoVar();
    void appendDiagnostic(const juce::String& line);
    /** an error of a page that is up: one line a second at most, with the number left out since the last one [0.64.0] */
    void noteFrontendError(const juce::String& line);
    double                                        frontendErrorNotedAtMs = 0.0;
    int                                           frontendErrorsLeftOut = 0;
    void updateDiagnosticOverlay(bool visible, const juce::String& title, const juce::String& status);
    void refreshDiagnosticText();

    // Inbound OSC -> one strukture_osc batch per tick (docs/OSC.md Phase 4).
    // Declared last: it is destroyed first, so no flush can reach a dead web view.
    strukture::InboundOscBatch oscInbound { [this](const juce::var& payload) {
        if (webView) webView->emitEventIfBrowserIsVisible("strukture_osc", payload);
    } };

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(MainComponent)
};
