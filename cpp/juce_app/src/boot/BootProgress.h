// The splash's boot progress [0.62.0] (header-only C++17, no JUCE: tests/test_boot_progress.cpp runs it without a
// window). The host reports native, webview and page; the interface reports engine, home and projects through
// window.__STRUKTURE_DIAG__.step, and done when the start screen is up. Steps move forward only. A step that takes
// 8 s is slow, and slow or failed offers RELOAD / COPY LOG / QUIT. A recoverable failure clears when a later step
// starts; a fatal one holds until RELOAD. Once done, nothing changes.
#pragma once

#include <array>
#include <cmath>
#include <string>
#include <string_view>

namespace strukture::boot {

struct StepDef { std::string_view id; std::string_view label; };

inline constexpr std::array<StepDef, 6> kBootSteps{{
    {"native", "Starting audio, timecode and network services"},
    {"webview", "Starting WebView2"},
    {"page", "Loading the interface"},
    {"engine", "Starting the show engine"},
    {"home", "Opening the StruKture folder"},
    {"projects", "Listing projects"}}};

inline constexpr double kSlowAfterMs = 8000.0;

enum class Phase { running, slow, failed, done };

class BootProgress {
public:
    explicit BootProgress(double nowMs) : stepStartMs_(nowMs) {}

    /** The step `stepId` starts. Forward only: an unknown or earlier id, or any step after a fatal failure, is ignored. */
    void begin(std::string_view stepId, double nowMs) {
        if (done_ || (failed_ && !recoverable_)) return;
        const int i = indexOf(stepId);
        if (i <= index_) return;
        index_ = i;
        stepStartMs_ = nowMs;
        failed_ = false;
        reason_.clear();
    }

    void fail(std::string_view reason, bool recoverable, double /*nowMs*/) {
        if (done_) return;
        failed_ = true;
        recoverable_ = recoverable;
        reason_ = std::string(reason);
    }

    /** The interface is ready: the start screen is up, or a project opened by itself. */
    void finish(double /*nowMs*/) {
        if (done_) return;
        done_ = true;
        failed_ = false;
        reason_.clear();
        index_ = count() - 1;
    }

    /** RELOAD: the page loads again, the failure cleared. */
    void reload(double nowMs) {
        if (done_) return;
        index_ = indexOf("page");
        stepStartMs_ = nowMs;
        failed_ = false;
        reason_.clear();
    }

    int index() const noexcept { return index_; }
    int count() const noexcept { return static_cast<int>(kBootSteps.size()); }
    double share() const noexcept { return done_ ? 1.0 : static_cast<double>(index_) / count(); }
    bool done() const noexcept { return done_; }
    bool failed() const noexcept { return failed_; }

    Phase phase(double nowMs) const noexcept {
        if (done_) return Phase::done;
        if (failed_) return Phase::failed;
        return nowMs - stepStartMs_ >= kSlowAfterMs ? Phase::slow : Phase::running;
    }

    /** RELOAD / COPY LOG / QUIT: shown while a step is slow, or after a failure. */
    bool offersActions(double nowMs) const noexcept {
        const auto p = phase(nowMs);
        return p == Phase::slow || p == Phase::failed;
    }

    /** The splash's bottom-left line. */
    std::string stepLine(double nowMs) const {
        if (done_) return "Ready";
        const auto label = std::string(kBootSteps[static_cast<size_t>(index_)].label);
        if (failed_) return label + " failed \xE2\x80\x94 " + reason_;
        if (phase(nowMs) == Phase::slow) {
            std::string lower = label;
            if (!lower.empty() && lower[0] >= 'A' && lower[0] <= 'Z') lower[0] = static_cast<char>(lower[0] - 'A' + 'a');
            const auto seconds = static_cast<long long>(std::floor((nowMs - stepStartMs_) / 1000.0));
            return "Still " + lower + " \xE2\x80\x94 " + std::to_string(seconds) + " s";
        }
        return label;
    }

    /** A slow WebView2 is most often a StruKture that did not close properly holding its folder. */
    std::string hintLine(double nowMs) const {
        if (phase(nowMs) == Phase::slow && kBootSteps[static_cast<size_t>(index_)].id == "webview")
            return "A StruKture that did not close properly can hold it up \xE2\x80\x94 the log has the details.";
        return "";
    }

    /** "3 / 6" */
    std::string counter() const { return std::to_string(index_ + 1) + " / " + std::to_string(count()); }

private:
    static int indexOf(std::string_view id) noexcept {
        for (size_t i = 0; i < kBootSteps.size(); ++i)
            if (kBootSteps[i].id == id) return static_cast<int>(i);
        return -1;
    }

    int index_ = 0;
    double stepStartMs_ = 0.0;
    bool failed_ = false;
    bool recoverable_ = true;
    bool done_ = false;
    std::string reason_;
};

} // namespace strukture::boot
