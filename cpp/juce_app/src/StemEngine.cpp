#include "StemEngine.h"

using namespace juce;

namespace {
constexpr int kMaxLogLines = 400;

DynamicObject::Ptr obj(std::initializer_list<std::pair<Identifier, var>> props) {
    DynamicObject::Ptr o = new DynamicObject();
    for (const auto& p : props) o->setProperty(p.first, p.second);
    return o;
}
} // namespace

StemEngine::StemEngine() : Thread("StruKture stem engine") {}

StemEngine::~StemEngine() {
    cancel();
    stopThread(4000);
}

File StemEngine::root() const {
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
    if (code != 0) { setEarshot("error", "probe failed · " + last); return; }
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
            setEarshot("missing", "earshot " + installed.toString() + " · its models are not downloaded");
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
        logLines.add(t);
    }
    while (logLines.size() > kMaxLogLines) logLines.remove(0);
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
    }
    setState("checking", "verifying the stem engine…");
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
        progress01 = 0.0;
        stage = String();
    }
    root().getParentDirectory().createDirectory();
    setState("installing", "installing Python packages (about 300 MB, or about 3 GB with PyTorch for an NVIDIA GPU)…");
    startThread();
    return true;
}

bool StemEngine::startEarshotInstall(const File& helpersDir) {
    if (isThreadRunning()) return false;
    if (! pythonPath().existsAsFile()) { setEarshot("error", "install the stem engine first (Settings › MODELS)"); return true; }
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
        progress01 = 0.0;
        stage = String();
    }
    setEarshot("installing", "installing earshot (about 300 MB of packages and 1.1 GB of models)…");
    startThread();
    return true;
}

bool StemEngine::cancel() {
    std::unique_ptr<ChildProcess> p;
    {
        const ScopedLock sl(lock);
        p = std::move(process);
    }
    if (p != nullptr && p->isRunning()) { p->kill(); signalThreadShouldExit(); return true; }
    return false;
}

int StemEngine::runCommand(const StringArray& command, String& lastLine) {
    auto p = std::make_unique<ChildProcess>();
    if (! p->start(command, ChildProcess::wantStdOut | ChildProcess::wantStdErr)) {
        lastLine = "could not start: " + command.joinIntoString(" ");
        appendLog(lastLine);
        return -1;
    }
    {
        const ScopedLock sl(lock);
        process = std::move(p);
    }
    char buf[4096];
    String carry;
    for (;;) {
        ChildProcess* cp = nullptr;
        { const ScopedLock sl(lock); cp = process.get(); }
        if (cp == nullptr) return -2;
        const int n = cp->readProcessOutput(buf, sizeof(buf));
        if (n > 0) {
            carry += String::fromUTF8(buf, n);
            const int nl = carry.lastIndexOfChar('\n');
            if (nl >= 0) {
                appendLog(carry.substring(0, nl + 1));
                carry = carry.substring(nl + 1);
            }
        } else if (! cp->isRunning()) {
            break;
        } else {
            if (threadShouldExit()) { cp->kill(); return -2; }
            wait(120);
        }
    }
    if (carry.trim().isNotEmpty()) appendLog(carry);
    int code = 0;
    {
        const ScopedLock sl(lock);
        code = process != nullptr ? static_cast<int>(process->getExitCode()) : -2;
        process.reset();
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
        if (threadShouldExit()) { setEarshot("unknown", "install cancelled · RE-CHECK ENGINE to see what is installed"); return; }
        const String failed = last;
        probeEarshot();
        if (code != 0) setEarshot("error", "install failed · " + failed);
        { const ScopedLock sl(lock); progress01 = 1.0; stage = code == 0 ? "ready" : "failed"; }
        return;
    }
    if (kind == "install") {
        appendLog("== StruKture stem engine install ==");
        const int code = runCommand(cmd, last);
        if (threadShouldExit()) { setState("missing", "install cancelled"); return; }
        if (code != 0) { setState("error", "install failed · " + last); return; }
        if (! pythonPath().existsAsFile()) { setState("error", "install finished but no Python environment was created"); return; }
        setState("checking", "verifying the stem engine…");
        cmd = checkCommand();
    }
    const int code = runCommand(cmd, last);
    if (threadShouldExit()) { setState("missing", "check cancelled"); return; }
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
        setState(kind == "install" ? "error" : "missing", code == 0 ? "unexpected engine output" : ("python import failed · " + last));
    }
}
