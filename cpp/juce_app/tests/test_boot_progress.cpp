// The splash's boot progress model and its waveform [0.62.0], tested without a window: the steps move forward only,
// a step is slow after 8 s and then offers RELOAD / COPY LOG / QUIT, a recoverable failure clears when a later step
// starts, a fatal one holds until RELOAD, and nothing changes once the boot is done.
#include "boot/BootProgress.h"
#include "boot/SplashWaveform.h"

#include <cstdio>
#include <string>

using namespace strukture::boot;

namespace {
int failures = 0;

void expect(bool ok, const std::string& what) {
    std::printf("%s %s\n", ok ? "ok  " : "FAIL", what.c_str());
    if (!ok) ++failures;
}
} // namespace

int main() {
    {
        BootProgress p(0.0);
        expect(p.index() == 0 && p.count() == 6, "a new boot is on the first of six steps");
        expect(p.share() == 0.0, "a new boot has no share yet");
        expect(p.counter() == "1 / 6", "the counter reads 1 / 6");
        expect(p.stepLine(0.0) == "Starting audio, timecode and network services", "the first step's line");
        expect(!p.offersActions(0.0) && p.phase(0.0) == Phase::running, "a new boot runs and offers nothing");

        p.begin("page", 100.0);
        expect(p.index() == 2 && p.share() == 2.0 / 6, "begin(page) moves to the third step");
        p.begin("native", 200.0);
        p.begin("bogus", 200.0);
        expect(p.index() == 2, "an earlier or unknown step is ignored");
    }
    {
        BootProgress p(0.0);
        p.begin("webview", 0.0);
        expect(p.phase(7999.0) == Phase::running, "7.999 s on a step is still running");
        expect(p.phase(8000.0) == Phase::slow, "8 s on a step is slow");
        expect(!p.offersActions(7999.0) && p.offersActions(8000.0), "the actions come with slow");
        expect(p.stepLine(12500.0) == "Still starting WebView2 \xE2\x80\x94 12 s", "the slow line counts whole seconds");
        expect(p.hintLine(12500.0) == "A StruKture that did not close properly can hold it up \xE2\x80\x94 the log has the details.",
               "a slow WebView2 gets the hint");
        expect(p.hintLine(100.0) == "", "no hint while not slow");
        p.begin("page", 20000.0);
        expect(p.phase(29000.0) == Phase::slow && p.hintLine(29000.0) == "", "a slow page gets no hint");
    }
    {
        BootProgress p(0.0);
        p.begin("page", 0.0);
        p.fail("script error", true, 500.0);
        expect(p.failed() && p.phase(600.0) == Phase::failed, "a recoverable failure fails the boot");
        expect(p.stepLine(600.0) == "Loading the interface failed \xE2\x80\x94 script error", "the failed line names the step and why");
        expect(p.offersActions(600.0), "a failure offers the actions at once");
        p.begin("engine", 900.0);
        expect(!p.failed() && p.index() == 3 && p.phase(900.0) == Phase::running, "a later step clears a recoverable failure");
    }
    {
        BootProgress p(0.0);
        p.begin("page", 0.0);
        p.fail("page load failed", false, 500.0);
        p.begin("engine", 900.0);
        expect(p.failed() && p.index() == 2, "a fatal failure ignores a later step");
        p.reload(1000.0);
        expect(p.index() == 2 && !p.failed() && p.phase(1000.0) == Phase::running, "RELOAD goes back to the page, the failure cleared");
        expect(p.phase(8999.0) == Phase::running && p.phase(9000.0) == Phase::slow, "RELOAD restarts the step's clock");
    }
    {
        BootProgress p(0.0);
        p.begin("projects", 100.0);
        p.finish(200.0);
        expect(p.done() && p.share() == 1.0 && p.counter() == "6 / 6", "finish: done, full, 6 / 6");
        expect(p.stepLine(200.0) == "Ready" && p.phase(99999.0) == Phase::done && !p.offersActions(99999.0), "finish: Ready, never slow");
        p.fail("late", false, 300.0);
        p.begin("page", 300.0);
        p.reload(300.0);
        expect(p.done() && !p.failed() && p.stepLine(300.0) == "Ready", "nothing changes once done");
    }
    {
        BootProgress p(0.0);
        p.finish(10.0);
        expect(p.done() && p.counter() == "6 / 6", "finish from the first step is done too");
    }
    {
        const auto bars = splashBars();
        expect(bars.size() == 150, "150 bars by default");
        expect(bars.front().section == 0, "bar 0 is INTRO");
        expect(bars.back().section == 4, "bar 149 is DROP");
        bool inRange = true;
        double drop = 0, brk = 0;
        int nDrop = 0, nBrk = 0;
        for (const auto& b : bars) {
            inRange = inRange && b.height >= 0.06 && b.height <= 1.0;
            if (b.section == 4) { drop += b.height; ++nDrop; }
            if (b.section == 3) { brk += b.height; ++nBrk; }
        }
        expect(inRange, "every bar is between 0.06 and 1 of the half-height");
        expect(nDrop > 0 && nBrk > 0 && drop / nDrop > brk / nBrk, "the DROP is louder than the BREAK");
        expect(kSplashSections[2].argb == 0xffff4d8fu && kSplashSections[2].name == "CHORUS", "the CHORUS is the brand pink");
        expect(splashBars(2).size() == 2 && splashBars(2).back().t == 1.0, "two bars span 0..1");
    }
    std::printf("%s (%d failed)\n", failures ? "FAILED" : "all passed", failures);
    return failures ? 1 : 0;
}
