#include "StemEngine.h"

using namespace juce;

namespace {
/** text written as UTF-8: a plain literal is read byte by byte, and a middle dot comes out as two characters [0.64.0] */
String T(const char* utf8) { return String::fromUTF8(utf8); }
constexpr int kMaxLogLines = 400;

DynamicObject::Ptr obj(std::initializer_list<std::pair<Identifier, var>> props) {
    DynamicObject::Ptr o = new DynamicObject();
    for (const auto& p : props) o->setProperty(p.first, p.second);
    return o;
}
} // namespace

StemEngine::StemEngine(const File& engineRoot) : Thread("StruKture stem engine"), ownRoot(engineRoot) {}

StemEngine::~StemEngine() {
    signalThreadShouldExit();   // first: a cancelled install is checked, one that ends with the app is not
   #if JUCE_WINDOWS
    {
        // pip exchanging a package is left to finish, or to put the old one back: it does either without StruKture
        const ScopedLock sl(lock);
        if (process != nullptr && exchanging) process->leaveChildren();
    }
   #endif
    cancel();
    stopThread(-1);   // its loop asks stopped() every 60 ms
}

File StemEngine::root() const {
    if (ownRoot != File()) return ownRoot;
#if JUCE_WINDOWS
    return File::getSpecialLocation(File::windowsLocalAppData).getChildFile("StruKture").getChildFile("stem-engine");
#else
    return File::getSpecialLocation(File::userApplicationDataDirectory).getChildFile("StruKture").getChildFile("stem-engine");
#endif
}

File StemEngine::pythonPath() const {
#if JUCE_WINDOWS
    return root().getChildFile("Scripts").getChildFile("python.exe");
#else
    return root().getChildFile("bin").getChildFile("python3");
#endif
}

File StemEngine::lyricsModelDir() const {
    return root().getChildFile("models").getChildFile("faster-whisper-base");
}

File StemEngine::lyricsModelHashFile() const {
    return root().getChildFile("models").getChildFile("faster-whisper-base.sha256");
}

File StemEngine::earshotHome() const {
    return root().getChildFile("earshot");
}

File StemEngine::deformerHome() const {
    return root().getChildFile("deformer");
}

bool StemEngine::isReady() const {
    const ScopedLock sl(lock);
    return state == "ready";
}

var StemEngine::status() const {
    const ScopedLock sl(lock);
    String tail;
    const int from = jmax(0, logLines.size() - 40);
    for (int i = from; i < logLines.size(); ++i) tail << logLines[i] << "\n";
    String modelHash;
    if (lyricsModelHashFile().existsAsFile() && lyricsModelDir().isDirectory())
        modelHash = lyricsModelHashFile().loadFileAsString().trim().toLowerCase();
    if (modelHash.length() != 64) modelHash = String();
    // the installer writes deformer.json last, so it stands for a whole install
    String deformer = deformerState, deformerText = deformerMessage;
    if (deformer.isEmpty()) {
        const auto marker = deformerHome().getChildFile("deformer.json");
        const auto installed = marker.existsAsFile() ? JSON::parse(marker).getProperty("version", "").toString() : String();
        deformer = installed.isNotEmpty() ? "ready" : "missing";
        // (a REINSTALL that failed or was cancelled before it changed anything leaves the one there: its message says so)
        if (installed.isNotEmpty()) deformerText = "DeFormer " + installed + (deformerText.isEmpty() ? String() : T(" \xC2\xB7 ") + deformerText);
        else if (deformerText.isEmpty()) deformerText = "not installed";
    }
    return var(obj({
        { "root", root().getFullPathName() },
        { "pythonPath", pythonPath().getFullPathName() },
        { "exists", pythonPath().existsAsFile() },
        { "state", state },
        { "message", message },
        { "version", version },
        { "stemsDevice", stemsDevice },
        { "stemsGpu", stemsGpu },
        { "stemsCuda", stemsCuda },
        { "stemsNote", stemsNote },
        { "log", tail },
        { "busy", isThreadRunning() },
        { "lyricsVersion", lyricsVersion },
        { "lyricsModelPath", lyricsModelDir().getFullPathName() },
        { "lyricsModelSha256", modelHash },
        { "lyricsCuda", lyricsCuda },
        { "lyricsModels", lyricsModels.isArray() ? lyricsModels : var(Array<var>()) },
        { "progress", progress01 },
        { "stage", stage },
        { "earshotState", earshotState },
        { "earshotMessage", earshotMessage },
        { "earshot", earshotProbe },
        { "earshotHome", earshotHome().getFullPathName() },
        { "deformerState", deformer },
        { "deformerMessage", deformerText },
    }).get());
}

StringArray StemEngine::lyricsProbeCommand() const {
    return { pythonPath().getFullPathName(), helpers.getChildFile("strukture_lyrics_probe.py").getFullPathName(), root().getChildFile("models").getFullPathName() };
}

// Runs the bundled probe: {"version", "cuda", "models": [{name, path, sha256}]} on one JSON line.
void StemEngine::probeLyrics() {
    String last;
    String versionOut;
    int cuda = 0;
    var models { Array<var>() };
    if (helpers.getChildFile("strukture_lyrics_probe.py").existsAsFile()) {
        const int code = runCommand(lyricsProbeCommand(), last);
        if (stopped()) return;   // what the last check found stands
        if (code == 0) {
            // the probe prints exactly one JSON object; take the last line that parses
            StringArray lines;
            { const ScopedLock sl(lock); lines = logLines; }
            for (int i = lines.size() - 1; i >= 0; --i) {
                const auto parsed = JSON::parse(lines[i]);
                if (auto* o = parsed.getDynamicObject()) {
                    if (o->hasProperty("version")) {
                        const auto v = o->getProperty("version").toString();
                        versionOut = v.isNotEmpty() ? "faster-whisper " + v : String();
                        cuda = static_cast<int>(o->getProperty("cuda"));
                        if (o->getProperty("models").isArray()) models = o->getProperty("models");
                    }
                    break;
                }
            }
        }
    }
    const ScopedLock sl(lock);
    lyricsVersion = versionOut;
    lyricsCuda = cuda;
    lyricsModels = models;
}

// EARSHOT [0.46.0]: the bundled probe prints {"earshot": true, "version", "models", "missing", "home", "decoder"} on one
// line (package metadata and the model cache only: no torch import).
void StemEngine::probeEarshot() {
    const auto probeScript = helpers.getChildFile("strukture_earshot.py");
    if (! probeScript.existsAsFile() || ! pythonPath().existsAsFile()) { setEarshot("missing", "not installed"); return; }
    String last;
    const int code = runCommand({ pythonPath().getFullPathName(), probeScript.getFullPathName(), "--probe" }, last);
    if (stopped()) return;
    if (code != 0) { setEarshot("error", T("probe failed \xC2\xB7 ") + last); return; }
    StringArray lines;
    { const ScopedLock sl(lock); lines = logLines; }
    for (int i = lines.size() - 1; i >= 0; --i) {
        const auto parsed = JSON::parse(lines[i]);
        auto* o = parsed.getDynamicObject();
        if (o == nullptr || ! o->hasProperty("earshot")) continue;
        { const ScopedLock sl(lock); earshotProbe = parsed; }
        const auto installed = o->getProperty("version");
        if (installed.isVoid() || installed.toString().isEmpty())
            setEarshot("missing", "not installed");
        else if (! static_cast<bool>(o->getProperty("models")))
            setEarshot("missing", "earshot " + installed.toString() + T(" \xC2\xB7 its models are not downloaded"));
        else
            setEarshot("ready", "earshot " + installed.toString());
        return;
    }
    setEarshot("error", "unexpected probe output");
}

void StemEngine::setEarshot(const String& newState, const String& newMessage) {
    const ScopedLock sl(lock);
    earshotState = newState;
    earshotMessage = newMessage;
}

void StemEngine::setDeformer(const String& newState, const String& newMessage) {
    const ScopedLock sl(lock);
    deformerState = newState;
    deformerMessage = newMessage;
}

void StemEngine::setState(const String& newState, const String& newMessage) {
    const ScopedLock sl(lock);
    state = newState;
    message = newMessage;
}

bool StemEngine::parseProgressLine(const String& line, double& progress01, String& stage) {
    if (! line.startsWith("::progress ")) return false;
    const String rest = line.substring(11).trim();
    const int sp = rest.indexOfChar(' ');
    const String num = sp < 0 ? rest : rest.substring(0, sp);
    if (num.isEmpty() || ! num.containsOnly("0123456789.")) return false;
    const double pct = num.getDoubleValue();
    if (pct < 0.0 || pct > 100.0) return false;
    progress01 = pct / 100.0;
    stage = sp < 0 ? String() : rest.substring(sp + 1).trim();
    return true;
}

void StemEngine::appendLog(const String& text) {
    StringArray lines;
    lines.addLines(text);
    const ScopedLock sl(lock);
    for (const auto& l : lines) {
        const auto t = l.trimEnd();
        if (t.isEmpty()) continue;
        double p = 0.0;
        String st;
        if (parseProgressLine(t.trimStart(), p, st)) { progress01 = p; stage = st; continue; }
        notePip(t.trimStart());
        if (! t.startsWith("::swap ")) logLines.add(t);
    }
    while (logLines.size() > kMaxLogLines) logLines.remove(0);
}

void StemEngine::notePip(const String& line) {
    if (process == nullptr) return;
    if (line == "::swap begin") swapping = true;
    else if (line.startsWith("Installing collected packages:")) exchanging = true;
    else if (line == "::swap end") swapping = exchanging = false;
    else if (! swapping && (line.startsWith("Successfully installed") || line.startsWith("ERROR:"))) exchanging = false;
    if (! exchanging && stopped()) process->kill();   // the cancel that waited for it
}

bool StemEngine::parseStemsProbeLine(const String& line, String& device, String& gpu, String& cudaBuild, String& note) {
    const auto parsed = JSON::parse(line.trim());
    auto* o = parsed.getDynamicObject();
    if (o == nullptr || ! static_cast<bool>(o->getProperty("stems"))) return false;
    device = o->getProperty("device").toString().trim().toLowerCase();
    if (device != "cuda" && device != "mps") device = "cpu";
    gpu = o->getProperty("gpu").toString().trim();
    cudaBuild = o->getProperty("cuda").toString().trim();
    note = o->getProperty("note").toString().trim();
    return true;
}

StringArray StemEngine::checkCommand() const {
    // GPU STEMS [0.52.2]: the bundled probe also names the device ({"stems": true, "device", …}), then the version line
    const auto probe = helpers.getChildFile("strukture_stems_probe.py");
    if (probe.existsAsFile())
        return { pythonPath().getFullPathName(), probe.getFullPathName() };
    return { pythonPath().getFullPathName(), "-c",
             "import numpy, demucs, torch, torchaudio; from torchcodec.decoders import AudioDecoder; "
             "print('demucs', demucs.__version__, 'torch', torch.__version__)" };
}

bool StemEngine::startCheck(const File& helpersDir) {
    if (isThreadRunning()) return false;
    if (! pythonPath().existsAsFile()) {
        setState("missing", "stem engine not installed");
        return true;
    }
    {
        const ScopedLock sl(lock);
        helpers = helpersDir;
        pendingKind = "check";
        pendingCommand = checkCommand();
        logLines.clear();
        cancelRequested = false;
        stateBefore = state;
        messageBefore = message;
    }
    setState("checking", T("verifying the stem engine\xE2\x80\xA6"));
    startThread();
    return true;
}

bool StemEngine::startInstall(const File& helpersDir) {
    if (isThreadRunning()) return false;
#if JUCE_WINDOWS
    const auto script = helpersDir.getChildFile("install_stem_engine.ps1");
    if (! script.existsAsFile()) { setState("error", "installer script missing: " + script.getFullPathName()); return true; }
    StringArray cmd { "powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script.getFullPathName(), "-Root", root().getFullPathName() };
#else
    const auto script = helpersDir.getChildFile("install_stem_engine.sh");
    if (! script.existsAsFile()) { setState("error", "installer script missing: " + script.getFullPathName()); return true; }
    StringArray cmd { "/bin/bash", script.getFullPathName(), root().getFullPathName() };
#endif
    {
        const ScopedLock sl(lock);
        helpers = helpersDir;
        pendingKind = "install";
        pendingCommand = cmd;
        logLines.clear();
        cancelRequested = false;
        progress01 = 0.0;
        stage = String();
    }
    root().getParentDirectory().createDirectory();
    setState("installing", T("installing Python packages (about 300 MB, or about 3 GB with PyTorch for an NVIDIA GPU)\xE2\x80\xA6"));
    startThread();
    return true;
}

bool StemEngine::startEarshotInstall(const File& helpersDir) {
    if (isThreadRunning()) return false;
    if (! pythonPath().existsAsFile()) { setEarshot("error", T("install the stem engine first (Settings \xE2\x80\xBA MODELS)")); return true; }
#if JUCE_WINDOWS
    const auto script = helpersDir.getChildFile("install_earshot.ps1");
    if (! script.existsAsFile()) { setEarshot("error", "installer script missing: " + script.getFullPathName()); return true; }
    StringArray cmd { "powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script.getFullPathName(), "-Root", root().getFullPathName() };
#else
    const auto script = helpersDir.getChildFile("install_earshot.sh");
    if (! script.existsAsFile()) { setEarshot("error", "installer script missing: " + script.getFullPathName()); return true; }
    StringArray cmd { "/bin/bash", script.getFullPathName(), root().getFullPathName() };
#endif
    {
        const ScopedLock sl(lock);
        helpers = helpersDir;
        pendingKind = "earshot";
        pendingCommand = cmd;
        logLines.clear();
        cancelRequested = false;
        progress01 = 0.0;
        stage = String();
    }
    setEarshot("installing", T("installing earshot (about 300 MB of packages and 1.1 GB of models)\xE2\x80\xA6"));
    startThread();
    return true;
}

bool StemEngine::startDeformerInstall(const File& helpersDir) {
    if (isThreadRunning()) return false;
    if (! pythonPath().existsAsFile()) { setDeformer("error", T("install the stem engine first (Settings \xE2\x80\xBA MODELS)")); return true; }
#if JUCE_WINDOWS
    const auto script = helpersDir.getChildFile("install_deformer.ps1");
    StringArray cmd { "powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script.getFullPathName(), "-Root", root().getFullPathName() };
#else
    const auto script = helpersDir.getChildFile("install_deformer.sh");
    StringArray cmd { "/bin/bash", script.getFullPathName(), root().getFullPathName() };
#endif
    if (! script.existsAsFile()) { setDeformer("error", "installer script missing: " + script.getFullPathName()); return true; }
    {
        const ScopedLock sl(lock);
        helpers = helpersDir;
        pendingKind = "deformer";
        pendingCommand = cmd;
        logLines.clear();
        cancelRequested = false;
        progress01 = 0.0;
        stage = String();
    }
    setDeformer("installing", T("downloading DeFormer from Meta (about 800 MB)\xE2\x80\xA6"));
    startThread();
    return true;
}

bool StemEngine::cancel() {
    const ScopedLock sl(lock);
    if (! isThreadRunning()) return false;
    cancelRequested = true;
    if (process == nullptr) return true;
    if (! exchanging) process->kill();
    else stage = "cancelling: pip finishes the package it is exchanging";
    return true;
}

int StemEngine::runCommand(const StringArray& command, String& lastLine) {
    if (stopped()) return -2;
    // outside the lock: a virus scanner can hold the start of a new program for seconds, and the page asks for status() meanwhile
    auto starting = std::make_unique<strukture::HelperProcess>();
    const bool runs = starting->start(command);
    strukture::HelperProcess* program = nullptr;
    {
        const ScopedLock sl(lock);
        if (runs && stopped()) { starting->kill(); return -2; }   // cancelled as it started
        if (! runs) {
            lastLine = "could not start: " + command.joinIntoString(" ");
            appendLog(lastLine);
            return -1;
        }
        process = std::move(starting);
        exchanging = swapping = false;
        program = process.get();
    }
    char buf[4096];
    MemoryOutputStream carry;   // a line's bytes until its end: a character may come in two reads
    for (;;) {
        const bool running = program->isRunning();   // asked before the read, so its last words are read too
        const int n = program->readProcessOutput(buf, sizeof(buf));
        if (n > 0) {
            int from = 0;
            for (int i = 0; i < n; ++i) {
                if (buf[i] != '\n') continue;
                carry.write(buf + from, static_cast<size_t>(i - from));
                appendLog(carry.toUTF8());
                carry.reset();
                from = i + 1;
            }
            carry.write(buf + from, static_cast<size_t>(n - from));
        } else if (! running) {
            break;
        } else {
            wait(60);
        }
    }
    appendLog(carry.toUTF8());
    int code = 0;
    {
        const ScopedLock sl(lock);
        code = stopped() ? -2 : static_cast<int>(program->getExitCode());
        process.reset();
        exchanging = swapping = false;
        for (int i = logLines.size() - 1; i >= 0; --i) { if (logLines[i].isNotEmpty()) { lastLine = logLines[i]; break; } }
    }
    return code;
}

void StemEngine::run() {
    String kind;
    StringArray cmd;
    {
        const ScopedLock sl(lock);
        kind = pendingKind;
        cmd = pendingCommand;
    }
    String last;
    if (kind == "earshot") {
        appendLog("== StruKture EARSHOT install ==");
        const int code = runCommand(cmd, last);
        // cancelled: what is installed now is not known (pip may have stopped part way) — "unknown" keeps a working earshot
        // listening, and the next check probes it again
        if (stopped()) { setEarshot("unknown", T("install cancelled \xC2\xB7 RE-CHECK ENGINE to see what is installed")); return; }
        const String failed = last;
        probeEarshot();
        if (code != 0) setEarshot("error", T("install failed \xC2\xB7 ") + failed);
        { const ScopedLock sl(lock); progress01 = 1.0; stage = code == 0 ? "ready" : "failed"; }
        return;
    }
    if (kind == "deformer") {
        appendLog("== StruKture DeFormer install ==");
        const int code = runCommand(cmd, last);
        if (stopped()) { setDeformer({}, "install cancelled"); return; }
        if (code == 0) setDeformer({}, {});
        else setDeformer(deformerHome().getChildFile("deformer.json").existsAsFile() ? "" : "error", T("install failed \xC2\xB7 ") + last);
        { const ScopedLock sl(lock); progress01 = 1.0; stage = code == 0 ? "ready" : "failed"; }
        return;
    }
    if (kind == "install") {
        appendLog("== StruKture stem engine install ==");
        const int code = runCommand(cmd, last);
        if (threadShouldExit()) return;
        const bool cancelled = cancelRequested.exchange(false);
        if (! cancelled && code != 0) { setState("error", T("install failed \xC2\xB7 ") + last); return; }
        if (! pythonPath().existsAsFile()) {
            if (cancelled) setState("missing", "install cancelled");
            else setState("error", "install finished but no Python environment was created");
            return;
        }
        if (cancelled) {
            // what was there before may still work: ask it, as after an install
            appendLog("install cancelled");
            kind = "check";
            const ScopedLock sl(lock);
            stateBefore = "idle";
            messageBefore = "install cancelled";
        }
        setState("checking", T("verifying the stem engine\xE2\x80\xA6"));
        cmd = checkCommand();
    }
    const int code = runCommand(cmd, last);
    if (stopped()) {
        const ScopedLock sl(lock);
        state = stateBefore;
        message = state == "ready" ? messageBefore : T("check cancelled \xC2\xB7 RE-CHECK ENGINE to see what is installed");
        return;
    }
    if (code == 0 && last.startsWith("demucs ")) {
        {
            const ScopedLock sl(lock);
            version = last;
            // the probe's device line comes just before the version line ("" when an older check printed none)
            stemsDevice = stemsGpu = stemsCuda = stemsNote = String();
            for (int i = logLines.size() - 1; i >= 0; --i)
                if (parseStemsProbeLine(logLines[i], stemsDevice, stemsGpu, stemsCuda, stemsNote)) break;
        }
        // optional lyrics engine in the same environment (installed by the same script)
        probeLyrics();
        // optional EARSHOT in the same environment (INSTALL EARSHOT) [0.46.0]
        probeEarshot();
        { const ScopedLock sl(lock); progress01 = 1.0; stage = "ready"; }
        setState("ready", last);
    } else {
        setState(kind == "install" ? "error" : "missing", code == 0 ? "unexpected engine output" : (T("python import failed \xC2\xB7 ") + last));
    }
}
