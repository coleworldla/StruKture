// The start-up splash [0.62.0] (direction A, Cole): a small borderless window, always DARK, that shows a song's
// waveform with a playhead moving through StruKture's start-up steps. It sits in front of the main window, which opens
// exactly when it always did; the splash never delays the start. A step that takes 8 s says so and offers RELOAD /
// COPY LOG / QUIT; a real error turns the playhead red and names the step and the reason. On boot-done it fades out in
// 250 ms. Cross-platform JUCE only (compiles on macOS; tested on Windows).
#pragma once

#include <juce_gui_basics/juce_gui_basics.h>

#include <functional>
#include <memory>
#include <vector>

#include "boot/BootListener.h"
#include "boot/BootProgress.h"
#include "boot/SplashWaveform.h"

namespace strukture::boot {

class SplashWindow : public juce::Component, public BootListener, private juce::Timer {
public:
    SplashWindow(juce::String versionLine, juce::Rectangle<int> mainWindowBounds);
    ~SplashWindow() override;

    /** RELOAD: the main window loads its page again (MainComponent::reloadHtml). */
    std::function<void()> onReload;
    /** COPY LOG: the diagnostics text (MainComponent::diagnosticText). */
    std::function<juce::String()> logText;

    /** STRUKTURE_SPLASH_PREVIEW: show only the splash, held in this state (CI screenshots). */
    void showPreview(Phase state);

    void bootStep(std::string_view id) override;
    void bootFailed(const juce::String& reason, bool recoverable) override;
    void bootDone() override;

    void paint(juce::Graphics& g) override;
    void resized() override;
    void userTriedToCloseWindow() override;

private:
    struct Look;

    void timerCallback() override;
    void retime();
    void syncButtons();
    static double nowMs();

    BootProgress progress;
    juce::String version;
    std::vector<SplashBar> bars;
    double shownShare = 0.0;
    double lastTickMs = 0.0;
    double fadeStartMs = -1.0;
    juce::Typeface::Ptr bold, medium, mono;
    std::unique_ptr<Look> look;
    juce::TextButton reloadButton { "RELOAD" }, copyButton { "COPY LOG" }, quitButton { "QUIT" };

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(SplashWindow)
};

} // namespace strukture::boot
