#include "boot/SplashWindow.h"

#include <cmath>

#include "SplashFonts.h"

namespace strukture::boot {
namespace {

// the mockup's palette (always DARK: the skin lives in the WebView, which has not started yet)
const juce::Colour kBackground { 0xff0b0c0f };
const juce::Colour kBorder { 0xff262a35 };
const juce::Colour kPink { 0xffff4d8f };
const juce::Colour kText { 0xffe8eaf0 };
const juce::Colour kStatus { 0xffc4c8d4 };
const juce::Colour kDim { 0xff8a90a0 };
const juce::Colour kFine { 0xff5d6372 };
const juce::Colour kUnlit { 0xff3a3f4d };
const juce::Colour kFailed { 0xffff5c33 };
const juce::Colour kButton { 0xff1a1d25 };

constexpr int kWidth = 560;
constexpr int kHeight = 300;
// the waveform: bars from x 8 to 554, mirrored about y 118; the section bands under them
constexpr float kBarsLeft = 8.0f, kBarsRight = 552.0f, kBarWidth = 2.2f;
constexpr float kCentreY = 118.0f, kHalfHeight = 50.0f;
constexpr float kBandY = 176.0f, kBandHeight = 10.0f;
constexpr float kPlayheadTop = 60.0f, kPlayheadBottom = 190.0f;

const char* const kSplashLine = "Free software under the AGPL-3.0, with no warranty. You run your show at your own risk.";

juce::Typeface::Ptr loadTypeface(const char* data, int size) {
    auto typeface = juce::Typeface::createSystemTypefaceFor(data, static_cast<size_t>(size));
    jassert(typeface != nullptr);   // the embedded TTF did not load: the default typeface stands in
    return typeface;
}

juce::Font fontOf(const juce::Typeface::Ptr& typeface, float points, bool monospaced, float tracking = 0.0f) {
    auto options = typeface != nullptr
        ? juce::FontOptions(typeface)
        : juce::FontOptions(monospaced ? juce::Font::getDefaultMonospacedFontName() : juce::Font::getDefaultSansSerifFontName(),
                            points, juce::Font::plain);
    return juce::Font(options.withPointHeight(points).withKerningFactor(tracking));
}

juce::String utf8(const std::string& s) { return juce::String::fromUTF8(s.c_str(), static_cast<int>(s.size())); }

} // namespace

// the buttons as the mockup draws them: dark, rounded 5, 800 10 px Manrope; RELOAD pink
struct SplashWindow::Look : juce::LookAndFeel_V4 {
    explicit Look(juce::Typeface::Ptr boldFace) : face(std::move(boldFace)) {}
    juce::Font getTextButtonFont(juce::TextButton&, int) override { return fontOf(face, 10.0f, false, 0.1f); }
    void drawButtonBackground(juce::Graphics& g, juce::Button& b, const juce::Colour& fill, bool over, bool down) override {
        auto r = b.getLocalBounds().toFloat().reduced(0.5f);
        g.setColour(down ? fill.darker(0.15f) : over ? fill.brighter(0.08f) : fill);
        g.fillRoundedRectangle(r, 5.0f);
        g.setColour(fill == kPink ? kPink : kBorder);
        g.drawRoundedRectangle(r, 5.0f, 1.0f);
    }
    juce::Typeface::Ptr face;
};

SplashWindow::SplashWindow(juce::String versionLine, juce::Rectangle<int> mainWindowBounds)
    : progress(nowMs()), version(std::move(versionLine)), bars(splashBars()) {
    bold = loadTypeface(SplashFonts::ManropeExtraBold_ttf, SplashFonts::ManropeExtraBold_ttfSize);
    medium = loadTypeface(SplashFonts::ManropeMedium_ttf, SplashFonts::ManropeMedium_ttfSize);
    mono = loadTypeface(SplashFonts::RedHatMonoRegular_ttf, SplashFonts::RedHatMonoRegular_ttfSize);
    look = std::make_unique<Look>(bold);

    setName("StruKture");
    setOpaque(true);
    setSize(kWidth, kHeight);
    for (auto* b : { &reloadButton, &copyButton, &quitButton }) {
        b->setLookAndFeel(look.get());
        b->setColour(juce::TextButton::buttonColourId, kButton);
        b->setColour(juce::TextButton::textColourOffId, kText);
        b->setMouseCursor(juce::MouseCursor::PointingHandCursor);
        addChildComponent(*b);
    }
    reloadButton.setColour(juce::TextButton::buttonColourId, kPink);
    reloadButton.setColour(juce::TextButton::textColourOffId, kBackground);
    reloadButton.onClick = [this] {
        progress.reload(nowMs());
        if (onReload) onReload();
        syncButtons();
        retime();
        repaint();
    };
    copyButton.onClick = [this] { juce::SystemClipboard::copyTextToClipboard(logText ? logText() : juce::String()); };
    quitButton.onClick = [] { if (auto* app = juce::JUCEApplication::getInstance()) app->systemRequestedQuit(); };

    // centred on the display the main window opens on
    const auto& displays = juce::Desktop::getInstance().getDisplays();
    const auto* display = displays.getDisplayForRect(mainWindowBounds);
    if (display == nullptr) display = displays.getPrimaryDisplay();
    const auto area = display != nullptr ? display->userArea : mainWindowBounds;
    setCentrePosition(area.getCentre());
    addToDesktop(juce::ComponentPeer::windowAppearsOnTaskbar | juce::ComponentPeer::windowHasDropShadow);
    startTimerHz(60);
}

SplashWindow::~SplashWindow() {
    stopTimer();
    for (auto* b : { &reloadButton, &copyButton, &quitButton }) b->setLookAndFeel(nullptr);
}

double SplashWindow::nowMs() { return juce::Time::getMillisecondCounterHiRes(); }

void SplashWindow::showPreview(Phase state) {
    const auto t = nowMs();
    if (state == Phase::slow) {
        progress.begin("webview", t - 14000.0);
    } else if (state == Phase::failed) {
        progress.begin("page", t);
        progress.fail("no boot-ready signal", false, t);
    } else {
        progress.begin("page", t);
    }
    shownShare = progress.share();
    syncButtons();
    retime();
    repaint();
}

void SplashWindow::bootStep(std::string_view id) {
    progress.begin(id, nowMs());
    syncButtons();
    retime();
    repaint();
}

void SplashWindow::bootFailed(const juce::String& reason, bool recoverable) {
    progress.fail(reason.toStdString(), recoverable, nowMs());
    syncButtons();
    retime();
    repaint();
}

void SplashWindow::bootDone() {
    if (fadeStartMs >= 0.0) return;
    progress.finish(nowMs());
    syncButtons();
    fadeStartMs = nowMs();
    retime();
}

void SplashWindow::userTriedToCloseWindow() {
    // closing it from the taskbar quits, as the main window's close button does
    if (auto* app = juce::JUCEApplication::getInstance()) app->systemRequestedQuit();
}

void SplashWindow::timerCallback() {
    const auto t = nowMs();
    const auto dt = lastTickMs > 0.0 ? t - lastTickMs : 16.0;
    lastTickMs = t;
    // the playhead eases toward the share of finished steps (time constant about 200 ms)
    const auto target = progress.share();
    shownShare += (target - shownShare) * (1.0 - std::exp(-dt / 200.0));
    if (std::abs(target - shownShare) < 0.0005) shownShare = target;
    if (fadeStartMs >= 0.0) {
        const auto alpha = 1.0 - (t - fadeStartMs) / 250.0;
        if (alpha <= 0.0) {
            stopTimer();
            setVisible(false);
            removeFromDesktop();
            return;
        }
        setAlpha(static_cast<float>(alpha));
    }
    syncButtons();
    repaint();
    retime();
}

void SplashWindow::retime() {
    // 60 Hz while the playhead moves or the window fades; 2 Hz otherwise, so a slow step's seconds still tick
    const bool moving = fadeStartMs >= 0.0 || std::abs(progress.share() - shownShare) > 0.0005;
    const int interval = moving ? 16 : 500;
    if (getTimerInterval() != interval) startTimer(interval);
}

void SplashWindow::syncButtons() {
    const bool offer = progress.offersActions(nowMs());
    for (auto* b : { &reloadButton, &copyButton, &quitButton })
        if (b->isVisible() != offer) b->setVisible(offer);
}

void SplashWindow::resized() {
    int x = 20;
    const int y = 244, h = 24;
    for (auto [button, width] : { std::pair { &reloadButton, 76 }, std::pair { &copyButton, 88 }, std::pair { &quitButton, 60 } }) {
        button->setBounds(x, y, width, h);
        x += width + 8;
    }
}

void SplashWindow::paint(juce::Graphics& g) {
    const auto t = nowMs();
    const auto phase = progress.phase(t);
    g.fillAll(kBackground);
    g.setColour(kBorder);
    g.drawRect(getLocalBounds(), 1);

    // the pink S and STRUKTURE at the top left, the version and build at the top right
    const juce::Rectangle<float> logo(20.0f, 18.0f, 30.0f, 30.0f);
    g.setColour(kPink);
    g.fillRoundedRectangle(logo, 6.0f);
    g.setColour(kBackground);
    g.setFont(fontOf(bold, 18.0f, false));
    g.drawText("S", logo, juce::Justification::centred, false);
    g.setColour(kText);
    g.setFont(fontOf(bold, 19.0f, false, 0.22f));
    g.drawText("STRUKTURE", juce::Rectangle<float>(62.0f, 18.0f, 300.0f, 30.0f), juce::Justification::centredLeft, false);
    g.setColour(kDim);
    g.setFont(fontOf(mono, 10.5f, true));
    g.drawText(version, juce::Rectangle<float>(300.0f, 18.0f, 240.0f, 30.0f), juce::Justification::centredRight, false);

    // the waveform: lit to the playhead's left, grey to its right
    const auto n = static_cast<int>(bars.size());
    const float step = n > 1 ? (kBarsRight - kBarsLeft) / static_cast<float>(n - 1) : 0.0f;
    const float playheadX = kBarsLeft + static_cast<float>(shownShare) * (kBarsRight + kBarWidth - kBarsLeft);
    for (int i = 0; i < n; ++i) {
        const auto& bar = bars[static_cast<size_t>(i)];
        const float x = kBarsLeft + step * static_cast<float>(i);
        const float half = static_cast<float>(bar.height) * kHalfHeight;
        const bool lit = x + kBarWidth * 0.5f <= playheadX;
        const auto colour = lit ? juce::Colour(kSplashSections[static_cast<size_t>(bar.section)].argb).withAlpha(0.9f)
                                : kUnlit.withAlpha(0.55f);
        g.setColour(colour);
        g.fillRoundedRectangle(x, kCentreY - half, kBarWidth, half * 2.0f, 1.0f);
    }
    // the section bands, each under its own bars, with its name
    g.setFont(fontOf(bold, 7.0f, false, 0.08f));
    for (int s = 0; s < static_cast<int>(kSplashSections.size()); ++s) {
        int first = -1, last = -1;
        for (int i = 0; i < n; ++i)
            if (bars[static_cast<size_t>(i)].section == s) { if (first < 0) first = i; last = i; }
        if (first < 0) continue;
        const float x0 = kBarsLeft + step * static_cast<float>(first);
        const float x1 = kBarsLeft + step * static_cast<float>(last) + kBarWidth;
        const auto& section = kSplashSections[static_cast<size_t>(s)];
        const bool lit = x0 <= playheadX + 0.5f;
        g.setColour(juce::Colour(section.argb).withAlpha(lit ? 0.85f : 0.25f));
        g.fillRoundedRectangle(x0, kBandY, x1 - x0 - 2.0f, kBandHeight, 2.0f);
        g.setColour(kBackground);
        g.drawText(juce::String(std::string(section.name)), juce::Rectangle<float>(x0 + 5.0f, kBandY, x1 - x0 - 8.0f, kBandHeight),
                   juce::Justification::centredLeft, false);
    }
    // the playhead: white, red once a step failed
    g.setColour((phase == Phase::failed ? kFailed : juce::Colours::white).withAlpha(0.95f));
    g.fillRect(juce::Rectangle<float>(playheadX - 0.7f, kPlayheadTop, 1.4f, kPlayheadBottom - kPlayheadTop));

    // the step at the bottom left, n / N at the bottom right, the hint under them, the notice line last
    g.setFont(fontOf(mono, 11.0f, true));
    g.setColour(phase == Phase::failed ? kFailed : kStatus);
    g.drawText(utf8(progress.stepLine(t)), juce::Rectangle<float>(20.0f, 202.0f, 440.0f, 18.0f), juce::Justification::centredLeft, true);
    g.setColour(kDim);
    g.drawText(progress.counter(), juce::Rectangle<float>(460.0f, 202.0f, 80.0f, 18.0f), juce::Justification::centredRight, false);
    if (const auto hint = progress.hintLine(t); !hint.empty()) {
        g.setFont(fontOf(medium, 9.5f, false));
        g.setColour(kDim);
        g.drawText(utf8(hint), juce::Rectangle<float>(20.0f, 222.0f, 520.0f, 16.0f), juce::Justification::centredLeft, true);
    }
    g.setFont(fontOf(medium, 9.5f, false));
    g.setColour(kFine);
    g.drawText(kSplashLine, juce::Rectangle<float>(20.0f, 276.0f, 520.0f, 16.0f), juce::Justification::centredLeft, true);
}

} // namespace strukture::boot
