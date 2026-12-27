// The stem engine's installer and check: cancelled, they end with everything they started, and an engine that works stays
// "ready" [0.64.0]. The engine's Python here is this program itself, under a folder of its own: nothing is installed.

#include "../src/StemEngine.h"
#include "KillWatch.h"

#include <iostream>

#if JUCE_WINDOWS
 #ifndef NOMINMAX
  #define NOMINMAX
 #endif
 #include <windows.h>
#endif

using namespace juce;

namespace {
int failures = 0;
void check(bool ok, const char* what) {
    if (! ok) { ++failures; std::cerr << "FAIL: " << what << "\n"; }
}

/** what the bundled scripts would print, and `--sleep <file>`: the installer's pip, which says who it is and works for a minute */
int runAsHelper(const StringArray& args) {
    const auto script = args[1];
    if (script == "--sleep") {
       #if JUCE_WINDOWS
        File(args[2]).replaceWithText(String(static_cast<int64> (GetCurrentProcessId())));
       #else
        File(args[2]).replaceWithText("0");
       #endif
        Thread::sleep(60000);
        return 0;
    }
    // pip exchanging a package: the old one is gone until the new one is written, a second later. Its output closed, it goes on
    if (script == "--exchange") {
        const File package(args[2]);
        std::cout << "Downloading torch\nInstalling collected packages: torch\n  Attempting uninstall: torch" << std::endl;
        package.deleteFile();
        Thread::sleep(1000);
        package.replaceWithText("new");
        std::cout << "Successfully installed torch-2.9.0" << std::endl;
        return 0;
    }
    if (File(script).getSiblingFile("slow").existsAsFile()) Thread::sleep(60000);
    if (script.endsWith("strukture_stems_probe.py")) std::cout << "{\"stems\": true, \"device\": \"cpu\"}\ndemucs 4.0.1 torch 2.9.0\n";
    if (script.endsWith("strukture_lyrics_probe.py")) std::cout << "{\"version\": \"1.2.0\", \"cuda\": 0, \"models\": []}\n";
    if (script.endsWith("strukture_earshot.py")) std::cout << "{\"earshot\": true, \"version\": null}\n";
    return 0;
}

template <typename Condition>
bool within(int ms, Condition&& condition) {
    for (const auto until = Time::getMillisecondCounterHiRes() + ms; Time::getMillisecondCounterHiRes() < until; Thread::sleep(10))
        if (condition()) return true;
    return condition();
}

bool runs(const File& pidFile) {
   #if JUCE_WINDOWS
    const auto handle = OpenProcess(SYNCHRONIZE, FALSE, static_cast<DWORD> (pidFile.loadFileAsString().getLargeIntValue()));
    if (handle == nullptr) return false;
    const bool alive = WaitForSingleObject(handle, 0) == WAIT_TIMEOUT;
    CloseHandle(handle);
    return alive;
   #else
    ignoreUnused(pidFile);
    return false;
   #endif
}

String state(const StemEngine& engine) { return engine.status().getProperty("state", var()).toString(); }
bool idle(const StemEngine& engine) { return ! static_cast<bool> (engine.status().getProperty("busy", true)); }
}

int main(int argc, char** argv) {
    StringArray args;
    for (int i = 0; i < argc; ++i) args.add(String::fromUTF8(argv[i]));
    if (argc > 1) return runAsHelper(args);
    const KillWatch killWatch;

    const auto self = File::getSpecialLocation(File::currentExecutableFile);
    const auto folder = File::getSpecialLocation(File::tempDirectory).getChildFile("strukture stem engine test " + Uuid().toString().substring(0, 6));
    const auto helpers = folder.getChildFile("Helpers"), pid = folder.getChildFile("pip.pid"), slow = helpers.getChildFile("slow");
    check(helpers.createDirectory().wasOk(), "a scratch folder");
    for (const char* script : { "strukture_stems_probe.py", "strukture_lyrics_probe.py", "strukture_earshot.py" }) helpers.getChildFile(script).replaceWithText("#");
    helpers.getChildFile("install_stem_engine.ps1").replaceWithText("param([string]$Root)\n[Console]::Out.WriteLine('::progress 10 downloading')\n& '"
                                                                    + self.getFullPathName() + "' --sleep '" + pid.getFullPathName() + "'\n");
    helpers.getChildFile("install_stem_engine.sh").replaceWithText("echo '::progress 10 downloading'\n'" + self.getFullPathName() + "' --sleep '" + pid.getFullPathName() + "'\n", false, false, "\n");

    {
        // nothing installed yet: a cancelled install leaves nothing, and says so
        StemEngine engine(folder.getChildFile("none").getChildFile("stem-engine"));
        check(engine.startInstall(helpers) && within(15000, [&] { return pid.existsAsFile() && pid.getSize() > 0; }), "the installer starts its pip");
        check(within(1000, [&] { return static_cast<double> (engine.status().getProperty("progress", 0.0)) > 0.09; }), "its progress is seen while it runs");
        check(engine.cancel(), "an install can be cancelled");
        check(within(4000, [&] { return idle(engine); }) && state(engine) == "missing", "with no Python there the engine is missing");
        check(within(2000, [&] { return ! runs(pid); }), "the installer's pip ends with it");
        check(! engine.cancel(), "nothing left to cancel");
    }

    const auto root = folder.getChildFile("stem-engine");
   #if JUCE_WINDOWS
    const auto python = root.getChildFile("Scripts").getChildFile("python.exe");
   #else
    const auto python = root.getChildFile("bin").getChildFile("python3");
   #endif
    check(python.getParentDirectory().createDirectory().wasOk() && self.copyFileTo(python), "an engine to install over");
    python.setExecutePermission(true);
    {
        StemEngine engine(root);
        check(engine.startCheck(helpers) && within(15000, [&] { return idle(engine); }) && state(engine) == "ready", "the engine is ready");

        // an install over it, cancelled: asked again, it is still ready
        pid.deleteFile();
        check(engine.startInstall(helpers) && within(15000, [&] { return pid.existsAsFile() && pid.getSize() > 0; }), "an install over it starts");
        engine.cancel();
        check(within(15000, [&] { return idle(engine); }) && state(engine) == "ready", "a cancelled install does not take a working engine away");
        check(within(2000, [&] { return ! runs(pid); }), "and its pip ends too");

        // a check, cancelled: nothing is known that was not known before
        slow.replaceWithText("");
        check(engine.startCheck(helpers) && state(engine) == "checking", "a check starts");
        check(engine.status().getProperty("message", var()).toString() == String::fromUTF8("verifying the stem engine\xE2\x80\xA6"),
              "its message reads as written [0.64.0]");
        Thread::sleep(200);
        engine.cancel();
        check(within(4000, [&] { return idle(engine); }) && state(engine) == "ready", "a cancelled check leaves the engine ready");
        slow.deleteFile();

        // at any moment: before the program starts, while it runs, as it ends
        for (int i = 0; i < 40; ++i) {
            engine.startCheck(helpers);
            Thread::sleep(i * 3);
            engine.cancel();
            if (! within(15000, [&] { return idle(engine); })) { check(false, "a cancelled check ends"); break; }
        }
        check(state(engine) == "ready", "whenever it is cancelled, the engine stays ready");

        // DeFormer beside it: there when its installer has written deformer.json, and only then
        const auto deformer = [&] { return engine.status().getProperty("deformerState", var()).toString(); };
        const auto deformerText = [&] { return engine.status().getProperty("deformerMessage", var()).toString(); };
        const auto marker = engine.deformerHome().getChildFile("deformer.json");
        const auto installer = [&](const String& windows, const String& others) {
            helpers.getChildFile("install_deformer.ps1").replaceWithText("param([string]$Root)\n[Console]::Out.WriteLine('::progress 40 downloading deformer-m')\n" + windows + "\n");
            helpers.getChildFile("install_deformer.sh").replaceWithText("echo '::progress 40 downloading deformer-m'\n" + others + "\n", false, false, "\n");
        };
        check(deformer() == "missing" && deformerText() == "not installed", "DeFormer is not there before it is installed");
        installer("[Console]::Out.WriteLine('ERROR: no network'); exit 3", "echo 'ERROR: no network'; exit 3");
        check(engine.startDeformerInstall(helpers) && within(15000, [&] { return idle(engine); }) && deformer() == "error"
              && deformerText().contains("no network"), "an install that fails says why");
        pid.deleteFile();
        installer("& '" + self.getFullPathName() + "' --sleep '" + pid.getFullPathName() + "'", "'" + self.getFullPathName() + "' --sleep '" + pid.getFullPathName() + "'");
        check(engine.startDeformerInstall(helpers) && within(15000, [&] { return pid.existsAsFile() && pid.getSize() > 0; }) && deformer() == "installing",
              "a second try runs");
        check(within(1000, [&] { return static_cast<double> (engine.status().getProperty("progress", 0.0)) > 0.39; }), "with its progress");
        engine.cancel();
        check(within(4000, [&] { return idle(engine); }) && deformer() == "missing" && deformerText() == "install cancelled", "cancelled, there is none");
        check(within(2000, [&] { return ! runs(pid); }) && state(engine) == "ready", "its download ends, and the engine is as it was");
        engine.deformerHome().createDirectory();
        const auto json = folder.getChildFile("marker.json");
        json.replaceWithText("{\"version\": \"1.0.0\"}");
        installer("Copy-Item -LiteralPath '" + json.getFullPathName() + "' '" + marker.getFullPathName() + "'; exit 0",
                  "cp '" + json.getFullPathName() + "' '" + marker.getFullPathName() + "'");
        check(engine.startDeformerInstall(helpers) && within(15000, [&] { return idle(engine); }) && deformer() == "ready"
              && deformerText() == "DeFormer 1.0.0", "installed, it is ready with its version");
        check(StemEngine(root).status().getProperty("deformerState", var()).toString() == "ready", "and still is when the app starts again");
        installer("[Console]::Out.WriteLine('ERROR: no network'); exit 3", "echo 'ERROR: no network'; exit 3");
        check(engine.startDeformerInstall(helpers) && within(15000, [&] { return idle(engine); }) && deformer() == "ready"
              && deformerText().startsWith("DeFormer 1.0.0") && deformerText().contains("no network"), "a reinstall that fails before it changes anything leaves it ready, and says so");
    }
    {
        // the app closes while it installs
        pid.deleteFile();
        auto engine = std::make_unique<StemEngine>(root);
        check(engine->startInstall(helpers) && within(15000, [&] { return pid.existsAsFile() && pid.getSize() > 0; }), "an install is running");
        const auto t = Time::getMillisecondCounterHiRes();
        engine.reset();
        check(Time::getMillisecondCounterHiRes() - t < 3000.0, "closing does not wait for it");
        check(within(2000, [&] { return ! runs(pid); }), "and leaves no pip behind");
    }
   #if JUCE_WINDOWS
    {
        // pip exchanges packages: a cancel, or the app closing, never leaves the engine between two of them
        const auto package = folder.getChildFile("package"), after = folder.getChildFile("after");
        const auto exchange = "& '" + self.getFullPathName() + "' --exchange '" + package.getFullPathName() + "' | Out-Host\n";
        const auto then = "Set-Content -LiteralPath '" + after.getFullPathName() + "' -Value 1\n";
        const auto script = helpers.getChildFile("install_stem_engine.ps1");
        const auto install = [&](StemEngine& engine, const String& body) {
            script.replaceWithText("param([string]$Root)\n" + body + "Start-Sleep 60\n");
            package.replaceWithText("old");
            after.deleteFile();
            return engine.startInstall(helpers) && within(15000, [&] { return engine.status().getProperty("log", "").toString().contains("Attempting uninstall") && ! package.exists(); });
        };
        StemEngine engine(root);
        check(install(engine, exchange + "Start-Sleep 5\n" + then), "pip has taken the old package away");
        check(engine.cancel() && engine.status().getProperty("stage", "").toString().contains("package"), "a cancel now says that it waits for pip");
        check(within(8000, [&] { return idle(engine); }) && state(engine) == "ready", "and the install ends");
        check(package.loadFileAsString() == "new" && ! after.exists(), "with the new package in place, and nothing after it");

        // PyTorch and what goes with it are exchanged one after the other: "::swap" holds them together
        check(install(engine, "[Console]::Out.WriteLine('::swap begin')\n" + exchange + exchange + then + "[Console]::Out.WriteLine('::swap end')\n"), "the first of two");
        engine.cancel();
        check(within(12000, [&] { return idle(engine); }) && after.existsAsFile() && package.loadFileAsString() == "new", "a cancel waits for both");

        auto closing = std::make_unique<StemEngine>(root);
        check(install(*closing, exchange), "pip is exchanging as the app closes");
        const auto t = Time::getMillisecondCounterHiRes();
        closing.reset();
        check(Time::getMillisecondCounterHiRes() - t < 900.0, "closing does not wait for pip");
        check(within(4000, [&] { return package.loadFileAsString() == "new"; }), "which ends what it began");
    }
   #endif

    Thread::sleep(200);
    folder.deleteRecursively();
    if (failures == 0) std::cout << "stem engine: all checks passed\n";
    return failures == 0 ? 0 : 1;
}
