// WebBridge.cpp — see header for call contracts.

#include "WebBridge.h"
#include "AtomicFileWrite.h"
#include "AudioFormatSupport.h"
#include "LiveMixRender.h"
#include "NativeFileStore.h"
#include "backup/HostSupport.h"
#include "timecode/TimecodeProtocols.h"

#include <cmath>
#include <cstring>
#include <exception>
#include <memory>

#include <thread>

using namespace juce;

namespace {
    DynamicObject::Ptr makeObj(std::initializer_list<std::pair<Identifier, var>> props) {
        auto obj = new DynamicObject();
        for (auto& p : props) obj->setProperty(p.first, p.second);
        return obj;
    }

    String mimeForFile(const File& file) {
        auto ext = file.getFileExtension().toLowerCase();
        if      (ext == ".wav")                   return "audio/wav";
        else if (ext == ".mp3")                   return "audio/mpeg";
        else if (ext == ".flac")                  return "audio/flac";
        else if (ext == ".aif" || ext == ".aiff") return "audio/aiff";
        else if (ext == ".ogg")                   return "audio/ogg";
        else if (ext == ".m4a")                   return "audio/mp4";
        else if (ext == ".json")                  return "application/json";
        return "application/octet-stream";
    }

    Array<var> makeAudioPreviewWaveform(AudioFormatReader& reader, int previewSamples) {
        const int sampleCount = jlimit(64, 1024, previewSamples);
        const int channels = jmax(1, static_cast<int>(reader.numChannels));
        const int64 totalSamples = jmax(static_cast<int64>(1), static_cast<int64>(reader.lengthInSamples));
        Array<var> out;
        out.ensureStorageAllocated(sampleCount);

        AudioBuffer<float> buffer(channels, 4096);
        for (int i = 0; i < sampleCount; ++i) {
            const int64 start = static_cast<int64>((static_cast<double>(i) / sampleCount) * totalSamples);
            const int64 end = jmax(start + static_cast<int64>(1),
                                   static_cast<int64>((static_cast<double>(i + 1) / sampleCount) * totalSamples));
            const int numThis = jlimit(1, buffer.getNumSamples(), static_cast<int>(end - start));
            buffer.clear();
            reader.read(&buffer, 0, numThis, start, true, true);

            double peak = 0.0;
            for (int ch = 0; ch < channels; ++ch) {
                const auto* data = buffer.getReadPointer(ch);
                for (int s = 0; s < numThis; ++s)
                    peak = jmax(peak, static_cast<double>(std::abs(data[s])));
            }

            out.add(var(std::pow(jlimit(0.0, 1.0, peak), 0.85)));
        }
        return out;
    }

    /** where the UNREAL BRIDGE keeps this account's token [0.41.0]: beside mcp.json (the mcpDiscoveryFiles rule -
     *  %APPDATA% and %LOCALAPPDATA% on Windows, ~/Library/StruKture on the Mac) */
    Array<File> unrealBridgeTokenFiles() {
        Array<File> out;
        out.add(File::getSpecialLocation(File::userApplicationDataDirectory).getChildFile("StruKture").getChildFile("unreal-bridge.json"));
       #if JUCE_WINDOWS
        const auto local = File::getSpecialLocation(File::windowsLocalAppData).getChildFile("StruKture").getChildFile("unreal-bridge.json");
        if (local != out[0]) out.add(local);
       #endif
        return out;
    }

    /** where the BLENDER BRIDGE keeps this account's token [0.72.0]: blender-bridge.json beside unreal-bridge.json - the
     *  plugin in a Blender on this computer reads it and connects by itself */
    Array<File> blenderBridgeTokenFiles() {
        Array<File> out;
        for (const auto& f : unrealBridgeTokenFiles()) out.add(f.getSiblingFile("blender-bridge.json"));
        return out;
    }

    /** where the SHOTZ BRIDGE keeps this account's token and computerId [0.51.0]: shotz-bridge.json beside unreal-bridge.json */
    Array<File> shotzBridgeTokenFiles() {
        Array<File> out;
        for (const auto& f : unrealBridgeTokenFiles()) out.add(f.getSiblingFile("shotz-bridge.json"));
        return out;
    }

    /** a two-way call a STANDBY computer does not make (G5): {ok:false, held:"standby", error:"STANDBY - <what> runs on
     *  the LIVE computer"}, counted as refused [0.43.0] */
    var standbyRefusal(const strukture::backup::BackupRoles& roles, const strukture::backup::OutputGate& gate, const char* what) {
        gate.countHeld(strukture::backup::OutPath::roles);
        return var(makeObj({ { "ok", false }, { "held", "standby" }, { "error", roles.standbyError(what) } }).get());
    }
}

WebBridge::WebBridge() {
    stemSeparator.ensureDefaultAssetsRoot();
    // The installed default is native app state, never a JavaScript-supplied
    // directory. A project may still provide an explicit model path at start,
    // which the analyzer gives precedence over this fixed root.
    realtimeAnalyzer.setInstalledPulseNetRoot(
        NativeRealtimeAudioAnalyzer::defaultInstalledPulseNetRoot());
    // LTC (audio in) is decoded off the realtime capture; the timecode manager picks the channel.
    timecodeManager.setLtcInput(&realtimeAnalyzer);
    warmUpAudioDrivers();
    unrealBridge.server.setTokenFiles(unrealBridgeTokenFiles());
    unrealBridge.server.setAppInfo(JUCE_APPLICATION_VERSION_STRING, STRUKTURE_APP_BUILD_VERSION_STRING, SystemStats::getComputerName());
    blenderBridge.server.setTokenFiles(blenderBridgeTokenFiles());
    blenderBridge.server.setAppInfo(JUCE_APPLICATION_VERSION_STRING, STRUKTURE_APP_BUILD_VERSION_STRING, SystemStats::getComputerName());
    // SHOTZ BRIDGE [0.51.0]: the feeder's status becomes inbound OSC on the message thread - the hop a UDP datagram takes
    // after it is decoded, through deliverInbound and never noteInbound: SHOTZ is never a BACKUP witness
    shotzBridge.setTokenFiles(shotzBridgeTokenFiles());
    shotzBridge.setAppInfo(JUCE_APPLICATION_VERSION_STRING, STRUKTURE_APP_BUILD_VERSION_STRING, SystemStats::getComputerName());
    shotzBridge.onStatus = [this, alive = shotzAlive](std::vector<strukture::shotz::StatusEntry> entries, String host, int port) {
        MessageManager::callAsync([this, alive, entries = std::move(entries), host, port] {
            if (! *alive) return;
            for (const auto& e : entries) oscRouter.deliverInbound({ "shotz-bridge", e.address, e.args, host, port });
        });
    };
    // BACKUP [0.43.0] (WebBridgeBackup.cpp): the gate's listeners, the roles, the peer's seams; the peer starts only when
    // backup.json says BACKUP is on - otherwise no socket, no thread, nothing moves
    wireBackup();
}

/**
 * The first enumeration of the audio drivers in a process can take minutes on some rigs
 * (the user's LOG: listRealtimeAudioDevices and startRealtimeAudio timing out at 120 s),
 * and JUCE runs it on whichever thread first asks — the message thread, when the page
 * arms the capture. Scan once here on a throwaway thread with throwaway device-type
 * objects so the drivers are initialised by the time the real scan runs. Detached: the
 * thread touches nothing of the app and a scan cannot be interrupted; process exit ends it.
 */
void WebBridge::warmUpAudioDrivers() {
    std::thread([]() {
        Thread::setCurrentThreadName("StruKture audio driver warm-up");
        OwnedArray<AudioIODeviceType> types;
        AudioDeviceManager scratch;
        scratch.createAudioDeviceTypes(types);
        for (auto* type : types) {
            if (type != nullptr) type->scanForDevices();
        }
    }).detach();
}

WebBridge::~WebBridge() {
    prepareForShutdown();
}

void WebBridge::prepareForShutdown() {
    if (shutdownPrepared) return;
    shutdownPrepared = true;

    // BACKUP first [0.43.0]: a LIVE computer with an ARMED STANDBY holds every path and says bye (the STANDBY takes over
    // at once), so nothing below - the Resolume worker's exit above all - writes to the show after it. Without an armed
    // peer nothing is held and the quit is 0.42.0's [X15]. Then backup.json's running:false reaches the disk.
    backupPeer.stop("quit");
    backupConfig.flushForQuit();
    *backupAlive = false;
    backupInboxEmitter = {};
    if (backupGateListener != 0) outputGate.removeListener(backupGateListener);
    if (backupTcListener != 0) outputGate.removeListener(backupTcListener);
    backupGateListener = backupTcListener = 0;
    // SHOTZ BRIDGE [0.51.0]: BACKUP has stopped, so no role change reaches the bridge from here on
    if (shotzGateListener != 0) outputGate.removeListener(shotzGateListener);
    shotzGateListener = 0;
    *shotzAlive = false;
    backupRoles.detach();
    if (backupAwake) { strukture::backup::keepAwake(false); backupAwake = false; }

    // `stop()` drains complete frames and emits the final partial frame. Drop
    // UI-owned callbacks first, while MainComponent and its WebView are both
    // still alive, so neither that flush nor a later member destructor can
    // call through a dangling owner capture.
    setInboundOscEmitter({});
    setNativeEngineEmitter({});
    setNativeAudioTransportEmitter({});
    setNativeRealtimeAudioEmitter({});
    setTimecodeEventEmitter({});
    timecodeManager.setLtcInput(nullptr);
    // WEB REMOTE [0.44.0]: no phone's call reaches a page that is going away
    *webRemoteAlive = false;
    webRemote.stop();                 // no connection thread is left to read the callbacks below
    webRemote.onCall = nullptr;
    webRemote.onEvent = nullptr;
    webRemoteEmitter = {};
    unrealBridge.server.stop("closing");   // every Unreal is told (transport "stopping", bye closing); returns at once
    blenderBridge.server.stop("closing");  // and every Blender: it puts its own values back [0.72.0]
    shotzBridge.stop("closing");    // every SHOTZ is told (a last transport "stopping" where it serves one, bye closing) [0.51.0]
    resolumeTimeline.shutdown();
    lightactApi.shutdown();
    nativeEngine.stop();
    realtimeAnalyzer.stop();
    activeChooser.reset();
}

// ─── saveProject ────────────────────────────────────────────────────────────

void WebBridge::saveProject(const Array<var>& args,
                            WebBrowserComponent::NativeFunctionCompletion completion) {
    String json          = args.size() > 0 ? args[0].toString() : String();
    String suggestedName = args.size() > 1 ? args[1].toString() : String("project.struk");
    if (! suggestedName.endsWithIgnoreCase(".struk")) suggestedName << ".struk";

    // FileChooser must outlive the modal scope; store on the bridge.
    activeChooser = std::make_unique<FileChooser>(
        "Save StruKture Project",
        File::getSpecialLocation(File::userDocumentsDirectory).getChildFile(suggestedName),
        "*.struk");

    auto flags = FileBrowserComponent::saveMode
               | FileBrowserComponent::canSelectFiles
               | FileBrowserComponent::warnAboutOverwriting;

    // Capture json + completion by move into the async callback.
    activeChooser->launchAsync(flags,
        [this, json, completionCb = std::move(completion)](const FileChooser& fc) mutable {
            File chosen = fc.getResult();
            if (chosen == File{}) {
                completionCb(var(String{}));
                return;
            }
            if (! chosen.hasFileExtension("struk"))
                chosen = chosen.withFileExtension("struk");

            if (const auto written = strukture::fs::replaceFileWithText(chosen, json, nullptr, "\r\n", strukture::fs::kPatientTries); written.failed()) {
                completionCb(var("Write failed: " + chosen.getFullPathName() + " - " + written.getErrorMessage()));
                return;
            }
            stemSeparator.setProjectFile(chosen);
            const auto assetsDir = stemSeparator.getAssetsDir();
            if (assetsDir != File{}) assetsDir.createDirectory();
            completionCb(var(makeObj({
                {"filename", var(chosen.getFileName())},
                {"path", var(chosen.getFullPathName())},
                {"projectDir", var(chosen.getParentDirectory().getFullPathName())},
                {"assetsDir", var(assetsDir.getFullPathName())}
            }).get()));
        });
}

// ─── saveTextFile ───────────────────────────────────────────────────────────
// Generic export for label/text data (Song Structure exports, Audacity
// labels, etc). The JS blob-download trick (<a download> + blob: URL)
// isn't honored by JUCE's WebView the way a real browser honors it — the
// frame navigates to the blob: URL as a page load instead of downloading,
// which the app's boot watchdog then times out on. Route exports through
// a native save dialog instead.

void WebBridge::saveTextFile(const Array<var>& args,
                             WebBrowserComponent::NativeFunctionCompletion completion) {
    String suggestedName = args.size() > 0 && args[0].toString().isNotEmpty()
                                ? args[0].toString() : String("export.txt");
    String text = args.size() > 1 ? args[1].toString() : String();
    String filter = args.size() > 2 && args[2].toString().isNotEmpty()
                        ? args[2].toString() : String("*.txt;*.json;*.csv");

    activeChooser = std::make_unique<FileChooser>(
        "Save Export",
        File::getSpecialLocation(File::userDocumentsDirectory).getChildFile(suggestedName),
        filter);

    auto flags = FileBrowserComponent::saveMode
               | FileBrowserComponent::canSelectFiles
               | FileBrowserComponent::warnAboutOverwriting;

    activeChooser->launchAsync(flags,
        [text, completionCb = std::move(completion)](const FileChooser& fc) mutable {
            File chosen = fc.getResult();
            if (chosen == File{}) {
                completionCb(var(makeObj({ {"ok", var(false)}, {"canceled", var(true)} }).get()));
                return;
            }
            if (const auto written = strukture::fs::replaceFileWithText(chosen, text, nullptr, "\r\n", strukture::fs::kPatientTries); written.failed()) {
                completionCb(var(makeObj({
                    {"ok", var(false)},
                    {"error", var("Write failed: " + chosen.getFullPathName() + " - " + written.getErrorMessage())}
                }).get()));
                return;
            }
            completionCb(var(makeObj({
                {"ok", var(true)},
                {"path", var(chosen.getFullPathName())},
                {"filename", var(chosen.getFileName())}
            }).get()));
        });
}

// ─── saveBinaryFile ─────────────────────────────────────────────────────────

void WebBridge::saveBinaryFile(const Array<var>& args,
                               WebBrowserComponent::NativeFunctionCompletion completion) {
    String suggestedName = args.size() > 0 && args[0].toString().isNotEmpty()
                                ? args[0].toString() : String("export.bin");
    String base64 = args.size() > 1 ? args[1].toString() : String();
    String filter = args.size() > 2 && args[2].toString().isNotEmpty()
                        ? args[2].toString() : String("*");

    MemoryOutputStream decoded;
    if (base64.isEmpty() || ! Base64::convertFromBase64(decoded, base64)) {
        completion(var(makeObj({ {"ok", var(false)}, {"error", var("Invalid base64 payload")} }).get()));
        return;
    }

    activeChooser = std::make_unique<FileChooser>(
        "Save Export",
        File::getSpecialLocation(File::userDocumentsDirectory).getChildFile(suggestedName),
        filter);

    auto flags = FileBrowserComponent::saveMode
               | FileBrowserComponent::canSelectFiles
               | FileBrowserComponent::warnAboutOverwriting;

    auto bytes = std::make_shared<MemoryBlock>(decoded.getData(), decoded.getDataSize());
    activeChooser->launchAsync(flags,
        [bytes, completionCb = std::move(completion)](const FileChooser& fc) mutable {
            File chosen = fc.getResult();
            if (chosen == File{}) {
                completionCb(var(makeObj({ {"ok", var(false)}, {"canceled", var(true)} }).get()));
                return;
            }
            if (const auto written = strukture::fs::replaceFileWithData(chosen, bytes->getData(), bytes->getSize(), strukture::fs::kPatientTries); written.failed()) {
                completionCb(var(makeObj({
                    {"ok", var(false)},
                    {"error", var("Write failed: " + chosen.getFullPathName() + " - " + written.getErrorMessage())}
                }).get()));
                return;
            }
            completionCb(var(makeObj({
                {"ok", var(true)},
                {"path", var(chosen.getFullPathName())},
                {"filename", var(chosen.getFileName())},
                {"bytes", var(static_cast<int64>(bytes->getSize()))}
            }).get()));
        });
}

// ─── openProject ────────────────────────────────────────────────────────────

void WebBridge::openProject(const Array<var>& /*args*/,
                            WebBrowserComponent::NativeFunctionCompletion completion) {
    activeChooser = std::make_unique<FileChooser>(
        "Open StruKture Project",
        File::getSpecialLocation(File::userDocumentsDirectory),
        "*.struk");

    auto flags = FileBrowserComponent::openMode
               | FileBrowserComponent::canSelectFiles;

    activeChooser->launchAsync(flags,
        [this, completionCb = std::move(completion)](const FileChooser& fc) mutable {
            File chosen = fc.getResult();
            if (chosen == File{} || ! chosen.existsAsFile()) {
                completionCb(var(makeObj({ {"filename", var(String{})}, {"json", var(String{})} }).get()));
                return;
            }
            String json = chosen.loadFileAsString();
            stemSeparator.setProjectFile(chosen);
            completionCb(var(makeObj({
                {"filename", var(chosen.getFileName())},
                {"json",     var(json)},
                {"path",     var(chosen.getFullPathName())},
                {"projectDir", var(chosen.getParentDirectory().getFullPathName())},
                {"assetsDir", var(stemSeparator.getAssetsDir().getFullPathName())}
            }).get()));
        });
}

// ─── pickFolder ─────────────────────────────────────────────────────────────

void WebBridge::pickFolder(const Array<var>& args,
                           WebBrowserComponent::NativeFunctionCompletion completion) {
    String title       = args.size() > 0 && args[0].toString().isNotEmpty()
                             ? args[0].toString() : String("Choose a folder");
    String defaultPath = args.size() > 1 ? args[1].toString() : String();

    File startDir = defaultPath.isNotEmpty() && File::isAbsolutePath(defaultPath)
                        ? File(defaultPath)
                        : File::getSpecialLocation(File::userDocumentsDirectory);
    if (startDir.existsAsFile()) startDir = startDir.getParentDirectory();

    activeChooser = std::make_unique<FileChooser>(title, startDir, String{});

    auto flags = FileBrowserComponent::openMode
               | FileBrowserComponent::canSelectDirectories;

    activeChooser->launchAsync(flags,
        [completionCb = std::move(completion)](const FileChooser& fc) mutable {
            File chosen = fc.getResult();
            completionCb(var(chosen == File{} ? String{} : chosen.getFullPathName()));
        });
}

// ─── pickFile ───────────────────────────────────────────────────────────────

void WebBridge::pickFile(const Array<var>& args,
                         WebBrowserComponent::NativeFunctionCompletion completion) {
    String title       = args.size() > 0 && args[0].toString().isNotEmpty()
                             ? args[0].toString() : String("Choose a file");
    String filter      = args.size() > 1 ? args[1].toString() : String();
    String defaultPath = args.size() > 2 ? args[2].toString() : String();

    File startDir = defaultPath.isNotEmpty() && File::isAbsolutePath(defaultPath)
                        ? File(defaultPath)
                        : File::getSpecialLocation(File::userDocumentsDirectory);
    if (startDir.existsAsFile()) startDir = startDir.getParentDirectory();

    activeChooser = std::make_unique<FileChooser>(title, startDir, filter);

    auto flags = FileBrowserComponent::openMode
               | FileBrowserComponent::canSelectFiles;

    activeChooser->launchAsync(flags,
        [completionCb = std::move(completion)](const FileChooser& fc) mutable {
            File chosen = fc.getResult();
            completionCb(var(chosen == File{} || ! chosen.existsAsFile()
                                ? String{} : chosen.getFullPathName()));
        });
}

void WebBridge::pickFiles(const Array<var>& args,
                          WebBrowserComponent::NativeFunctionCompletion completion) {
    String title       = args.size() > 0 && args[0].toString().isNotEmpty()
                             ? args[0].toString() : String("Choose files");
    String filter      = args.size() > 1 ? args[1].toString() : String();
    String defaultPath = args.size() > 2 ? args[2].toString() : String();

    File startDir = defaultPath.isNotEmpty() && File::isAbsolutePath(defaultPath)
                        ? File(defaultPath)
                        : File::getSpecialLocation(File::userDocumentsDirectory);
    if (startDir.existsAsFile()) startDir = startDir.getParentDirectory();

    activeChooser = std::make_unique<FileChooser>(title, startDir, filter);

    auto flags = FileBrowserComponent::openMode
               | FileBrowserComponent::canSelectFiles
               | FileBrowserComponent::canSelectMultipleItems;

    activeChooser->launchAsync(flags,
        [completionCb = std::move(completion)](const FileChooser& fc) mutable {
            Array<var> paths;
            for (const auto& chosen : fc.getResults()) {
                if (chosen.existsAsFile())
                    paths.add(var(chosen.getFullPathName()));
            }
            completionCb(var(paths));
        });
}

void WebBridge::readAudioFileInfo(const Array<var>& args,
                                  WebBrowserComponent::NativeFunctionCompletion completion) {
    const String path = args.size() > 0 ? args[0].toString() : String();
    const int previewSamples = args.size() > 1 ? static_cast<int>(args[1]) : 320;
    const File audioFile(path);

    if (path.isEmpty() || ! audioFile.existsAsFile()) {
        completion(var(makeObj({
            {"ok", false},
            {"error", var("Audio file not found")},
            {"sourcePath", var(path)}
        }).get()));
        return;
    }

    AudioFormatManager formatManager;
    strukture::audio::registerSupportedAudioFormats(formatManager);
    auto reader = strukture::audio::createReaderFor(formatManager, audioFile);
    if (! reader) {
        completion(var(makeObj({
            {"ok", false},
            {"error", var("Unsupported audio format")},
            {"sourcePath", var(audioFile.getFullPathName())},
            {"name", var(audioFile.getFileName())}
        }).get()));
        return;
    }

    const double durationSec = reader->sampleRate > 0.0
        ? static_cast<double>(reader->lengthInSamples) / reader->sampleRate
        : 0.0;

    completion(var(makeObj({
        {"ok", true},
        {"name", var(audioFile.getFileName())},
        {"size", static_cast<double>(audioFile.getSize())},
        {"type", var(audioFile.getFileExtension().toLowerCase())},
        {"durationSec", durationSec},
        {"sampleRate", reader->sampleRate},
        {"channels", static_cast<int>(reader->numChannels)},
        {"sourcePath", var(audioFile.getFullPathName())},
        {"waveformPreview", makeAudioPreviewWaveform(*reader, previewSamples)}
    }).get()));
}

void WebBridge::writeStemSourceFile(const Array<var>& args,
                                    WebBrowserComponent::NativeFunctionCompletion completion) {
    const String filename = args.size() > 0 && args[0].toString().isNotEmpty()
                                ? args[0].toString()
                                : String("source_audio");
    const String base64 = args.size() > 1 ? args[1].toString() : String();
    const String outputDirPath = args.size() > 2 ? args[2].toString() : String();
    const String sourceDirPath = args.size() > 3 ? args[3].toString() : String();
    if (base64.isEmpty() || outputDirPath.isEmpty() || ! File::isAbsolutePath(outputDirPath)) {
        completion(var(makeObj({
            {"ok", var(false)},
            {"error", var("Missing audio data or output folder")}
        }).get()));
        return;
    }

    const File outputDir(outputDirPath);
    outputDir.createDirectory();
    if (! outputDir.isDirectory()) {
        completion(var(makeObj({
            {"ok", var(false)},
            {"error", var("Could not create output folder")}
        }).get()));
        return;
    }

    const auto safeName = File::createLegalFileName(filename);
    File sourceDir = File::isAbsolutePath(sourceDirPath)
        ? File(sourceDirPath)
        : outputDir.getSiblingFile("Source Audio");
    if (! sourceDir.exists())
        sourceDir.createDirectory();
    if (! sourceDir.isDirectory()) {
        sourceDir = outputDir.getChildFile("_strukture_source");
        sourceDir.createDirectory();
    }
    sourceDir.createDirectory();
    const File target = sourceDir.getChildFile(safeName.isNotEmpty() ? safeName : String("source_audio"));

    MemoryOutputStream decoded;
    if (! Base64::convertFromBase64(decoded, base64)) {
        completion(var(makeObj({
            {"ok", var(false)},
            {"error", var("Could not decode loaded audio")}
        }).get()));
        return;
    }
    if (strukture::fs::replaceFileWithData(target, decoded.getData(), decoded.getDataSize()).failed()) {
        completion(var(makeObj({
            {"ok", var(false)},
            {"error", var("Could not write loaded audio to selected folder")}
        }).get()));
        return;
    }

    completion(var(makeObj({
        {"ok", var(true)},
        {"path", var(target.getFullPathName())},
        {"sourceDir", var(sourceDir.getFullPathName())}
    }).get()));
}

// ─── Native audio analysis ─────────────────────────────────────────────────

void WebBridge::startAudioAnalysis(const Array<var>& args,
                                   WebBrowserComponent::NativeFunctionCompletion completion) {
    const String path = args.size() > 0 ? args[0].toString() : String();
    const var options = args.size() > 1 ? args[1] : var();
    const File audioFile(path);

    if (path.isEmpty() || ! audioFile.existsAsFile()) {
        completion(var(makeObj({
            {"jobId", var(String{})},
            {"error", var("Audio file not found")}
        }).get()));
        return;
    }

    const String jobId = analyzer.startAnalysis(audioFile, options);
    completion(var(makeObj({
        {"jobId", var(jobId)},
        {"filename", var(audioFile.getFileName())},
        {"path", var(audioFile.getFullPathName())}
    }).get()));
}

void WebBridge::getAudioAnalysisStatus(const Array<var>& args,
                                       WebBrowserComponent::NativeFunctionCompletion completion) {
    const String jobId = args.size() > 0 ? args[0].toString() : String();
    completion(analyzer.getStatus(jobId));
}

void WebBridge::cancelAudioAnalysis(const Array<var>& args,
                                    WebBrowserComponent::NativeFunctionCompletion completion) {
    const String jobId = args.size() > 0 ? args[0].toString() : String();
    completion(analyzer.cancel(jobId));
}

// ─── Native stem separation ────────────────────────────────────────────────

static File bundledHelpersDir();

void WebBridge::startStemSeparation(const Array<var>& args,
                                    WebBrowserComponent::NativeFunctionCompletion completion) {
    const String trackId = args.size() > 0 ? args[0].toString() : String("track");
    const String path = args.size() > 1 ? args[1].toString() : String();
    const var options = args.size() > 2 ? args[2] : var();
    const File audioFile(path);

    if (path.isEmpty() || ! audioFile.existsAsFile()) {
        completion(var(makeObj({
            {"jobId", var(String{})},
            {"error", var("Audio file not found")}
        }).get()));
        return;
    }

    // where DeFormer is, is the app's to say
    if (auto* o = options.getDynamicObject(); o != nullptr && o->getProperty("backend").toString().trim().equalsIgnoreCase("deformer")) {
        o->setProperty("deformerHome", stemEngine.deformerHome().getFullPathName());
        o->setProperty("deformerScript", bundledHelpersDir().getChildFile("strukture_deformer.py").getFullPathName());
    }
    const String jobId = stemSeparator.startSeparation(audioFile, trackId, options);
    completion(var(makeObj({
        {"jobId", var(jobId)},
        {"trackId", var(trackId)},
        {"filename", var(audioFile.getFileName())},
        {"path", var(audioFile.getFullPathName())}
    }).get()));
}

void WebBridge::startDemucsSeparation(const Array<var>& args,
                                      WebBrowserComponent::NativeFunctionCompletion completion) {
    startStemSeparation(args, std::move(completion));
}

void WebBridge::getStemSeparationStatus(const Array<var>& args,
                                        WebBrowserComponent::NativeFunctionCompletion completion) {
    const String jobId = args.size() > 0 ? args[0].toString() : String();
    completion(stemSeparator.getStatus(jobId));
}

void WebBridge::getDemucsSeparationStatus(const Array<var>& args,
                                          WebBrowserComponent::NativeFunctionCompletion completion) {
    getStemSeparationStatus(args, std::move(completion));
}

void WebBridge::listStemModels(const Array<var>& /*args*/,
                               WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(stemSeparator.listMdxModels());
}

void WebBridge::cancelStemSeparation(const Array<var>& args,
                                     WebBrowserComponent::NativeFunctionCompletion completion) {
    const String jobId = args.size() > 0 ? args[0].toString() : String();
    completion(stemSeparator.cancel(jobId));
}

void WebBridge::cancelDemucsSeparation(const Array<var>& args,
                                       WebBrowserComponent::NativeFunctionCompletion completion) {
    cancelStemSeparation(args, std::move(completion));
}

void WebBridge::startTimedTranscript(const Array<var>& args,
                                     WebBrowserComponent::NativeFunctionCompletion completion) {
    const auto path = args.size() > 0 ? args[0].toString() : String();
    const auto options = args.size() > 1 ? args[1] : var();
    String error;
    const auto jobId = timedTranscriptService.start(File(path), options, error);
    auto response = makeObj({
        {"jobId", var(jobId)},
        {"path", var(path)}
    });
    if (error.isNotEmpty()) response->setProperty("error", error);
    completion(var(response.get()));
}

void WebBridge::getTimedTranscriptStatus(const Array<var>& args,
                                         WebBrowserComponent::NativeFunctionCompletion completion) {
    const auto jobId = args.size() > 0 ? args[0].toString() : String();
    completion(timedTranscriptService.getStatus(jobId));
}

void WebBridge::cancelTimedTranscript(const Array<var>& args,
                                      WebBrowserComponent::NativeFunctionCompletion completion) {
    const auto jobId = args.size() > 0 ? args[0].toString() : String();
    completion(timedTranscriptService.cancel(jobId));
}

void WebBridge::revealProjectAssets(const Array<var>& /*args*/,
                                    WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(stemSeparator.revealAssets());
}

void WebBridge::ensureProjectAssets(const Array<var>& /*args*/,
                                    WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(stemSeparator.ensureDefaultAssetsRoot());
}

void WebBridge::ensureSongAssetFolder(const Array<var>& args,
                                      WebBrowserComponent::NativeFunctionCompletion completion) {
    const String songName = args.size() > 0 ? args[0].toString() : String("Untitled Song");
    completion(stemSeparator.ensureSongAssets(songName));
}

// ─── managed stem engine ────────────────────────────────────────────────────

static File bundledHelpersDir() {
#if JUCE_MAC
    return File::getSpecialLocation(File::currentApplicationFile).getChildFile("Contents/Resources/Helpers");
#else
    return File::getSpecialLocation(File::currentExecutableFile).getParentDirectory().getChildFile("Helpers");
#endif
}

void WebBridge::stemEngineStatus(const Array<var>& /*args*/,
                                 WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(stemEngine.status());
}

void WebBridge::stemEngineCheck(const Array<var>& /*args*/,
                                WebBrowserComponent::NativeFunctionCompletion completion) {
    const bool started = stemEngine.startCheck(bundledHelpersDir());
    auto s = stemEngine.status();
    if (auto* o = s.getDynamicObject()) o->setProperty("started", started);
    completion(s);
}

void WebBridge::stemEngineInstall(const Array<var>& /*args*/,
                                  WebBrowserComponent::NativeFunctionCompletion completion) {
    const bool started = stemEngine.startInstall(bundledHelpersDir());
    auto s = stemEngine.status();
    if (auto* o = s.getDynamicObject()) o->setProperty("started", started);
    completion(s);
}

void WebBridge::stemEngineInstallEarshot(const Array<var>& /*args*/,
                                         WebBrowserComponent::NativeFunctionCompletion completion) {
    const bool started = stemEngine.startEarshotInstall(bundledHelpersDir());
    auto s = stemEngine.status();
    if (auto* o = s.getDynamicObject()) o->setProperty("started", started);
    completion(s);
}

void WebBridge::stemEngineInstallDeformer(const Array<var>& /*args*/,
                                          WebBrowserComponent::NativeFunctionCompletion completion) {
    const bool started = stemEngine.startDeformerInstall(bundledHelpersDir());
    auto s = stemEngine.status();
    if (auto* o = s.getDynamicObject()) o->setProperty("started", started);
    completion(s);
}

void WebBridge::stemEngineCancel(const Array<var>& /*args*/,
                                 WebBrowserComponent::NativeFunctionCompletion completion) {
    const bool cancelled = stemEngine.cancel();
    auto s = stemEngine.status();
    if (auto* o = s.getDynamicObject()) o->setProperty("cancelled", cancelled);
    completion(s);
}

void WebBridge::revealPath(const Array<var>& args,
                           WebBrowserComponent::NativeFunctionCompletion completion) {
    const String path = args.size() > 0 ? args[0].toString().trim() : String();
    if (path.isEmpty() || ! File::isAbsolutePath(path)) {
        completion(var(makeObj({ {"ok", var(false)}, {"error", var("absolute path required")} }).get()));
        return;
    }
    const File f(path);
    if (! f.exists()) {
        completion(var(makeObj({ {"ok", var(false)}, {"error", var("not found: " + path)} }).get()));
        return;
    }
    f.revealToUser();
    completion(var(makeObj({ {"ok", var(true)}, {"path", var(f.getFullPathName())} }).get()));
}

// ─── project folder system ──────────────────────────────────────────────────

void WebBridge::fsReadText(const Array<var>& args,
                           WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(strukture::fs::NativeFileStore::readText(args.size() > 0 ? args[0].toString() : String()));
}

void WebBridge::fsWriteText(const Array<var>& args,
                            WebBrowserComponent::NativeFunctionCompletion completion) {
    const String path = args.size() > 0 ? args[0].toString() : String();
    const String text = args.size() > 1 ? args[1].toString() : String();
    const bool keepBackup = args.size() > 2 && static_cast<bool>(args[2]);
    completion(strukture::fs::NativeFileStore::writeText(path, text, keepBackup));
}

void WebBridge::fsWriteBinary(const Array<var>& args,
                              WebBrowserComponent::NativeFunctionCompletion completion) {
    const String path = args.size() > 0 ? args[0].toString() : String();
    const String base64 = args.size() > 1 ? args[1].toString() : String();
    completion(strukture::fs::NativeFileStore::writeBinary(path, base64));
}

void WebBridge::fsList(const Array<var>& args,
                       WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(strukture::fs::NativeFileStore::list(args.size() > 0 ? args[0].toString() : String()));
}

void WebBridge::fsStat(const Array<var>& args,
                       WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(strukture::fs::NativeFileStore::stat(args.size() > 0 ? args[0].toString() : String()));
}

void WebBridge::fsMkdir(const Array<var>& args,
                        WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(strukture::fs::NativeFileStore::mkdir(args.size() > 0 ? args[0].toString() : String()));
}

void WebBridge::fsRemove(const Array<var>& args,
                         WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(strukture::fs::NativeFileStore::remove(args.size() > 0 ? args[0].toString() : String()));
}

void WebBridge::fsSha256(const Array<var>& args,
                         WebBrowserComponent::NativeFunctionCompletion completion) {
    const String path = args.size() > 0 ? args[0].toString().trim() : String();
    if (! strukture::fs::NativeFileStore::isAcceptablePath(path)) {
        completion(var(makeObj({ {"ok", var(false)}, {"error", var("absolute path required")}, {"path", var(path)} }).get()));
        return;
    }
    // hashing a long WAV takes a few hundred ms — keep the message thread free
    auto completionPtr = std::make_shared<WebBrowserComponent::NativeFunctionCompletion>(std::move(completion));
    Thread::launch([path, completionPtr]() mutable {
        const File f(path);
        const String hash = strukture::fs::NativeFileStore::sha256(path);
        const int64 size = f.existsAsFile() ? static_cast<int64>(f.getSize()) : 0;
        MessageManager::callAsync([completionPtr, path, hash, size]() mutable {
            auto obj = makeObj({ {"ok", var(hash.isNotEmpty())}, {"path", var(path)}, {"sha256", var(hash)}, {"size", var(size)} });
            if (hash.isEmpty()) obj->setProperty("error", var("cannot read file"));
            (*completionPtr)(var(obj.get()));
        });
    });
}

void WebBridge::fsCopyFile(const Array<var>& args,
                           WebBrowserComponent::NativeFunctionCompletion completion) {
    const String src = args.size() > 0 ? args[0].toString() : String();
    const String dst = args.size() > 1 ? args[1].toString() : String();
    const String sha = args.size() > 2 ? args[2].toString() : String();
    const bool moveSrc = args.size() > 3 && static_cast<bool>(args[3]);
    // copying and hashing a song takes a second, off a slow drive much longer: keep the message thread free
    auto completionPtr = std::make_shared<WebBrowserComponent::NativeFunctionCompletion>(std::move(completion));
    Thread::launch([src, dst, sha, moveSrc, completionPtr]() mutable {
        const var result = strukture::fs::NativeFileStore::copyFile(src, dst, sha, moveSrc);
        MessageManager::callAsync([completionPtr, result]() mutable { (*completionPtr)(result); });
    });
}

void WebBridge::fsAppendPartial(const Array<var>& args,
                                WebBrowserComponent::NativeFunctionCompletion completion) {
    const String path = args.size() > 0 ? args[0].toString() : String();
    const String base64 = args.size() > 1 ? args[1].toString() : String();
    const int64 offset = args.size() > 2 ? static_cast<int64>(args[2]) : 0;
    // (each piece goes to the disk before the page sends the next: not on the message thread either)
    auto completionPtr = std::make_shared<WebBrowserComponent::NativeFunctionCompletion>(std::move(completion));
    Thread::launch([path, base64, offset, completionPtr]() mutable {
        const var result = strukture::fs::NativeFileStore::appendPartial(path, base64, offset);
        MessageManager::callAsync([completionPtr, result]() mutable { (*completionPtr)(result); });
    });
}

void WebBridge::cacheSongAudio(const Array<var>& args,
                               WebBrowserComponent::NativeFunctionCompletion completion) {
    const String src = args.size() > 0 ? args[0].toString().trim() : String();
    const String dst = args.size() > 1 ? args[1].toString().trim() : String();
    const int channel = args.size() > 2 ? static_cast<int>(args[2]) : 0;
    const int bits = args.size() > 3 ? static_cast<int>(args[3]) : 16;
    if (! File::isAbsolutePath(src) || ! File(src).existsAsFile() || ! strukture::fs::NativeFileStore::isAcceptablePath(dst)) {
        completion(var(makeObj({ {"ok", var(false)}, {"error", var("source must exist and the cache path must be absolute")}, {"path", var(dst)} }).get()));
        return;
    }
    // decoding a whole song and writing it back takes a second or two: keep the message thread free
    auto completionPtr = std::make_shared<WebBrowserComponent::NativeFunctionCompletion>(std::move(completion));
    Thread::launch([src, dst, channel, bits, completionPtr]() mutable {
        String error;
        const File target(dst);
        const File tmp = target.getSiblingFile(target.getFileName() + ".tmp");
        bool ok = NativeStemSeparator::writeChannelAsMonoWav(File(src), tmp, channel, error, bits);
        if (ok) {
            target.deleteFile();
            ok = tmp.moveFileTo(target);
            if (! ok) error = "cannot move the cache into place";
        }
        if (! ok) tmp.deleteFile();
        const int64 bytes = ok ? static_cast<int64>(target.getSize()) : 0;
        MessageManager::callAsync([completionPtr, dst, ok, error, bytes]() mutable {
            auto obj = makeObj({ {"ok", var(ok)}, {"path", var(dst)}, {"bytes", var(bytes)} });
            if (! ok) obj->setProperty("error", var(error));
            (*completionPtr)(var(obj.get()));
        });
    });
}

std::atomic<bool>& WebBridge::liveMixCancelled() {
    static std::atomic<bool> flag { false };
    return flag;
}

void WebBridge::cancelLiveMix(const Array<var>& /*args*/,
                              WebBrowserComponent::NativeFunctionCompletion completion) {
    liveMixCancelled().store(true);
    completion(var(makeObj({ {"ok", var(true)} }).get()));
}

void WebBridge::renderLiveMix(const Array<var>& args,
                              WebBrowserComponent::NativeFunctionCompletion completion) {
    const var plan = args.size() > 0 ? (args[0].isString() ? JSON::parse(args[0].toString()) : args[0]) : var();
    String error;
    auto parsed = std::make_shared<strukture::livemix::Plan>(strukture::livemix::planFromVar(plan, error));
    if (error.isEmpty() && ! strukture::fs::NativeFileStore::isAcceptablePath(parsed->out.getFullPathName())) error = "the render path must be absolute";
    if (error.isEmpty() && ! parsed->out.hasFileExtension("wav")) error = "the render must be a .wav";
    if (error.isNotEmpty()) {
        completion(var(makeObj({ {"ok", var(false)}, {"error", var(error)} }).get()));
        return;
    }
    // reading a song's worth of stems and writing the mix takes seconds: keep the message thread free
    auto completionPtr = std::make_shared<WebBrowserComponent::NativeFunctionCompletion>(std::move(completion));
    liveMixCancelled().store(false);
    Thread::launch([parsed, completionPtr]() mutable {
        const double t0 = Time::getMillisecondCounterHiRes();
        const auto r = strukture::livemix::render(*parsed, [] { return liveMixCancelled().load(); });
        const double ms = Time::getMillisecondCounterHiRes() - t0;
        MessageManager::callAsync([parsed, completionPtr, r, ms]() mutable {
            Array<var> missing;
            for (const auto& m : r.missing) missing.add(var(m));
            auto obj = makeObj({ {"ok", var(r.ok)}, {"path", var(parsed->out.getFullPathName())}, {"bytes", var(r.bytes)}, {"missing", var(missing)},
                                 {"sources", var(r.sourcesUsed)}, {"segments", var(r.segments)}, {"peak", var(r.peak)}, {"scaled", var(r.scaled)}, {"ms", var(ms)} });
            if (! r.ok) obj->setProperty("error", var(r.error));
            (*completionPtr)(var(obj.get()));
        });
    });
}

void WebBridge::fsSpecialPaths(const Array<var>& /*args*/,
                               WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(strukture::fs::NativeFileStore::specialPaths());
}

std::atomic<int> WebBridge::fsVolumesInFlight { 0 };

void WebBridge::fsVolumes(const Array<var>& args,
                          WebBrowserComponent::NativeFunctionCompletion completion) {
    // SHOW CHECK › machine health [0.40.0]: the drives a show's files are on — present, free, fixed / removable / network
    StringArray paths;
    if (args.size() > 0)
        if (const auto* list = args[0].getArray())
            for (const auto& item : *list)
                if (item.isString() && paths.size() < 16) paths.add(item.toString());
    if (fsVolumesInFlight.load() >= 2) {
        completion(var(makeObj({ {"ok", var(false)}, {"error", var("busy")} }).get()));
        return;
    }
    ++fsVolumesInFlight;
    // an unplugged drive or a network share that went away can take seconds to answer: never on the message thread
    auto completionPtr = std::make_shared<WebBrowserComponent::NativeFunctionCompletion>(std::move(completion));
    Thread::launch([paths, completionPtr]() mutable {
        Array<var> volumes;
        {
            // Windows: no "There is no disk in the drive" box over the show (restored before the thread ends)
            strukture::machine::QuietDriveErrors quiet;
            for (const auto& path : paths) volumes.add(strukture::machine::volumeToVar(strukture::machine::volumeOf(path)));
        }
        MessageManager::callAsync([completionPtr, volumes]() mutable {
            --fsVolumesInFlight;
            (*completionPtr)(var(makeObj({ {"ok", var(true)}, {"volumes", var(volumes)} }).get()));
        });
    });
}

void WebBridge::machineLoad(const Array<var>& /*args*/,
                            WebBrowserComponent::NativeFunctionCompletion completion) {
    if (! cpuReadable) {
        completion(var(makeObj({ {"ok", var(false)}, {"error", var("unsupported")} }).get()));
        return;
    }
    completion(var(makeObj({ {"ok", var(true)}, {"cpu", cpuRing.stats()}, {"cores", var(SystemStats::getNumCpus())} }).get()));
}

void WebBridge::sampleMachineLoad(double nowMs) {
    if (nowMs - lastCpuSampleMs < 1000.0) return;
    strukture::machine::CpuTimes times;
    if (! strukture::machine::readCpuTimes(times)) return;
    cpuRing.add(nowMs, times);
    cpuReadable = true;
    lastCpuSampleMs = nowMs;
}

void WebBridge::pickSaveFile(const Array<var>& args,
                             WebBrowserComponent::NativeFunctionCompletion completion) {
    String title         = args.size() > 0 && args[0].toString().isNotEmpty() ? args[0].toString() : String("Save");
    String filter        = args.size() > 1 ? args[1].toString() : String();
    String defaultPath   = args.size() > 2 ? args[2].toString() : String();
    String suggestedName = args.size() > 3 ? args[3].toString() : String();

    File startDir = defaultPath.isNotEmpty() && File::isAbsolutePath(defaultPath)
                        ? File(defaultPath)
                        : strukture::fs::NativeFileStore::defaultHome();
    if (startDir.existsAsFile()) startDir = startDir.getParentDirectory();
    if (! startDir.isDirectory()) startDir.createDirectory();
    const File start = suggestedName.isNotEmpty() ? startDir.getChildFile(suggestedName) : startDir;

    activeChooser = std::make_unique<FileChooser>(title, start, filter);
    auto flags = FileBrowserComponent::saveMode
               | FileBrowserComponent::canSelectFiles
               | FileBrowserComponent::warnAboutOverwriting;
    activeChooser->launchAsync(flags,
        [completionCb = std::move(completion)](const FileChooser& fc) mutable {
            File chosen = fc.getResult();
            completionCb(var(chosen == File{} ? String{} : chosen.getFullPathName()));
        });
}

void WebBridge::setCurrentProject(const Array<var>& args,
                                  WebBrowserComponent::NativeFunctionCompletion completion) {
    const String path = args.size() > 0 ? args[0].toString().trim() : String();
    if (path.isNotEmpty() && ! File::isAbsolutePath(path)) {
        completion(var(makeObj({ {"ok", var(false)}, {"error", var("absolute path required")} }).get()));
        return;
    }
    stemSeparator.setProjectFile(path.isEmpty() ? File{} : File(path));
    completion(var(makeObj({ {"ok", var(true)}, {"path", var(path)} }).get()));
}

void WebBridge::getCurrentProject(const Array<var>& /*args*/,
                                  WebBrowserComponent::NativeFunctionCompletion completion) {
    const auto f = stemSeparator.getProjectFile();
    completion(var(makeObj({ {"ok", var(true)}, {"path", var(f == File{} ? String{} : f.getFullPathName())} }).get()));
}

void WebBridge::httpGetText(const Array<var>& args,
                            WebBrowserComponent::NativeFunctionCompletion completion) {
    const String urlString = args.size() > 0 ? args[0].toString().trim() : String();
    const int timeoutMs = args.size() > 1
        ? jlimit(250, 30000, static_cast<int>(args[1]))
        : 2500;

    if (!urlString.startsWithIgnoreCase("http://") && !urlString.startsWithIgnoreCase("https://")) {
        completion(var(makeObj({
            {"ok",    var(false)},
            {"url",   var(urlString)},
            {"error", var("Only http:// and https:// URLs are supported")}
        }).get()));
        return;
    }

    auto completionPtr = std::make_shared<WebBrowserComponent::NativeFunctionCompletion>(std::move(completion));
    Thread::launch([urlString, timeoutMs, completionPtr]() mutable {
        int statusCode = 0;
        StringPairArray responseHeaders;
        String body;
        String error;

        try {
            URL url(urlString);
            auto options = URL::InputStreamOptions(URL::ParameterHandling::inAddress)
                .withConnectionTimeoutMs(timeoutMs)
                .withResponseHeaders(&responseHeaders)
                .withStatusCode(&statusCode);
            std::unique_ptr<InputStream> stream(url.createInputStream(options));
            if (stream) {
                body = stream->readEntireStreamAsString();
            } else {
                error = "Request failed";
            }
        } catch (const std::exception& e) {
            error = e.what();
        } catch (...) {
            error = "Request threw an unknown exception";
        }

        MessageManager::callAsync([completionPtr,
                                   urlString,
                                   statusCode,
                                   body,
                                   error]() mutable {
            auto obj = makeObj({
                {"ok",     var(error.isEmpty() && (statusCode == 0 || (statusCode >= 200 && statusCode < 300)))},
                {"url",    var(urlString)},
                {"status", var(statusCode)},
                {"body",   var(body)}
            });
            if (error.isNotEmpty()) obj->setProperty("error", var(error));
            (*completionPtr)(var(obj.get()));
        });
    });
}

void WebBridge::httpRequest(const Array<var>& args,
                            WebBrowserComponent::NativeFunctionCompletion completion) {
    auto* req = args.size() > 0 ? args[0].getDynamicObject() : nullptr;
    const String method    = req ? req->getProperty("method").toString().trim().toUpperCase() : String();
    const String urlString = req ? req->getProperty("url").toString().trim() : String();
    const String body      = req ? req->getProperty("body").toString() : String();
    const int timeoutMs    = req && req->hasProperty("timeoutMs")
        ? jlimit(250, 30000, static_cast<int>(req->getProperty("timeoutMs")))
        : 4000;

    // Extra headers as "Name: value" lines; a body defaults to JSON.
    String headerLines;
    bool hasContentType = false;
    if (req) {
        if (auto* headers = req->getProperty("headers").getDynamicObject()) {
            for (const auto& kv : headers->getProperties()) {
                const auto name = kv.name.toString().trim();
                if (name.isEmpty()) continue;
                if (name.equalsIgnoreCase("content-type")) hasContentType = true;
                headerLines << name << ": " << kv.value.toString() << "\r\n";
            }
        }
    }
    if (body.isNotEmpty() && ! hasContentType) headerLines << "Content-Type: application/json\r\n";

    if (!urlString.startsWithIgnoreCase("http://") && !urlString.startsWithIgnoreCase("https://")) {
        completion(var(makeObj({
            {"ok",    var(false)},
            {"url",   var(urlString)},
            {"error", var("Only http:// and https:// URLs are supported")}
        }).get()));
        return;
    }
    if (method.isEmpty() || ! method.containsOnly("ABCDEFGHIJKLMNOPQRSTUVWXYZ")) {
        completion(var(makeObj({
            {"ok",    var(false)},
            {"url",   var(urlString)},
            {"error", var("method must be an HTTP verb such as GET, POST, PUT, PATCH or DELETE")}
        }).get()));
        return;
    }
    // OUTPUT-GATE: G5 - a STANDBY computer reads (GET / HEAD) but writes nothing to other programs (AudioSlice setup) [0.43.0]
    if (method != "GET" && method != "HEAD" && ! backupRoles.jobsAllowed()) {
        completion(standbyRefusal(backupRoles, outputGate, "this"));
        return;
    }

    auto completionPtr = std::make_shared<WebBrowserComponent::NativeFunctionCompletion>(std::move(completion));
    Thread::launch([method, urlString, body, headerLines, timeoutMs, completionPtr]() mutable {
        int statusCode = 0;
        StringPairArray responseHeaders;
        String responseBody;
        String error;

        try {
            URL url(urlString);
            if (body.isNotEmpty()) url = url.withPOSTData(body);
            // InputStreamOptions is not assignable (const member), so the whole
            // chain is one expression; an empty header string is a no-op.
            const auto options = URL::InputStreamOptions(URL::ParameterHandling::inAddress)
                .withConnectionTimeoutMs(timeoutMs)
                .withResponseHeaders(&responseHeaders)
                .withStatusCode(&statusCode)
                .withHttpRequestCmd(method)
                .withExtraHeaders(headerLines);
            std::unique_ptr<InputStream> stream(url.createInputStream(options));
            if (stream) {
                responseBody = stream->readEntireStreamAsString();
            } else if (statusCode == 0) {
                error = "Request failed";
            }
        } catch (const std::exception& e) {
            error = e.what();
        } catch (...) {
            error = "Request threw an unknown exception";
        }

        MessageManager::callAsync([completionPtr, urlString, method, statusCode, responseBody, error]() mutable {
            auto obj = makeObj({
                {"ok",     var(error.isEmpty() && statusCode >= 200 && statusCode < 300)},
                {"url",    var(urlString)},
                {"method", var(method)},
                {"status", var(statusCode)},
                {"body",   var(responseBody)}
            });
            if (error.isNotEmpty()) obj->setProperty("error", var(error));
            (*completionPtr)(var(obj.get()));
        });
    });
}

// ─── MCP gateway ────────────────────────────────────────────────────────────

static File mcpDiscoveryFile() {
    return File::getSpecialLocation(File::userApplicationDataDirectory).getChildFile("StruKture").getChildFile("mcp.json");
}

/**
 * Every place a client may look (scripts/strukture_mcp.py checks APPDATA then LOCALAPPDATA).
 * Two copies: if one folder refuses the write, the other still carries the token.
 */
static Array<File> mcpDiscoveryFiles() {
    Array<File> out;
    out.add(mcpDiscoveryFile());
#if JUCE_WINDOWS
    const auto local = File::getSpecialLocation(File::windowsLocalAppData).getChildFile("StruKture").getChildFile("mcp.json");
    if (local != out[0]) out.add(local);
#endif
    return out;
}

static String mcpEnvToken() { return SystemStats::getEnvironmentVariable("STRUKTURE_MCP_TOKEN", "").trim(); }
static int mcpEnvPort() {
    const int p = SystemStats::getEnvironmentVariable("STRUKTURE_MCP_PORT", "").trim().getIntValue();
    return p >= 1024 && p <= 65535 ? p : 0;
}
static bool mcpEnvDev() {
    const auto v = SystemStats::getEnvironmentVariable("STRUKTURE_MCP_DEV", "").trim().toLowerCase();
    return v == "1" || v == "true" || v == "yes" || v == "on";
}

/** What a discovery file says [0.41.0]: the gateway's port and token, the app's version and build, and the UNREAL
 *  BRIDGE's port while it listens (0 = absent). The bridge token is never in it. */
struct McpDiscovery { int port = 0; String token; int bridgePort = 0; String version; String build; };

static McpDiscovery mcpDiscoveryRead(const File& file) {
    McpDiscovery d;
    if (! file.existsAsFile()) return d;
    const auto parsed = JSON::parse(file.loadFileAsString());
    auto* o = parsed.getDynamicObject();
    if (o == nullptr) return d;
    d.port = static_cast<int>(o->getProperty("port"));
    d.token = o->getProperty("token").toString().trim();
    d.bridgePort = static_cast<int>(o->getProperty("bridgePort"));
    d.version = o->getProperty("version").toString();
    d.build = o->getProperty("build").toString();
    return d;
}

static McpDiscovery mcpDiscoveryOurs(int port, const String& token, int bridgePort) {
    McpDiscovery d;
    d.port = port;
    d.token = token;
    d.bridgePort = bridgePort;
    d.version = JUCE_APPLICATION_VERSION_STRING;
    d.build = STRUKTURE_APP_BUILD_VERSION_STRING;
    return d;
}

static bool sameDiscovery(const McpDiscovery& a, const McpDiscovery& b) {
    return a.port == b.port && a.token == b.token && a.bridgePort == b.bridgePort && a.version == b.version && a.build == b.build;
}

/** The token the discovery file currently holds ('' when there is no readable file). */
static String mcpDiscoveryToken(const File& file, int& portOut) {
    const auto d = mcpDiscoveryRead(file);
    portOut = d.port;
    return d.token;
}

/**
 * True when the discovery file points at a gateway that answers a ping with
 * its token — another live StruKture (a second window, a build under test).
 * That instance keeps the file; this one must not overwrite it.
 */
static bool mcpFileOwnedByLiveInstance(const File& file, int& portOut) {
    const String token = mcpDiscoveryToken(file, portOut);
    if (token.isEmpty() || portOut <= 0) return false;
    StreamingSocket socket;
    if (! socket.connect("127.0.0.1", portOut, 300)) return false;
    auto* req = new DynamicObject();
    req->setProperty("id", "owner-probe");
    req->setProperty("token", token);
    req->setProperty("method", "ping");
    req->setProperty("params", var(new DynamicObject()));
    const String line = JSON::toString(var(req), true) + "\n";
    if (socket.write(line.toRawUTF8(), static_cast<int>(line.getNumBytesAsUTF8())) < 0) return false;
    String response;
    for (int i = 0; i < 20 && ! response.contains("\n"); ++i) {
        if (socket.waitUntilReady(true, 50) <= 0) continue;
        char buffer[1024];
        const int n = socket.read(buffer, static_cast<int>(sizeof(buffer)), false);
        if (n <= 0) break;
        response += String::fromUTF8(buffer, n);
    }
    const auto reply = JSON::parse(response.upToFirstOccurrenceOf("\n", false, false));
    auto* ro = reply.getDynamicObject();
    if (ro == nullptr) return false;
    auto* result = ro->getProperty("result").getDynamicObject();
    // Only a gateway that accepts the file's token owns the file. A 401 means the port is busy but the
    // file is stale — 0.11.4–0.16.0 treated that as "owned" and never rewrote it, so after a killed
    // instance every MCP client kept reading a dead token. A stale file is nobody's: overwrite it.
    return result != nullptr && static_cast<bool>(result->getProperty("ok"));
}

/**
 * Point the discovery file at this gateway. Atomic replace first; when ReplaceFile refuses (a
 * reader holding the file, attribute quirks) fall back to a plain rewrite. Verified by reading
 * the token back; the failure text lands in the Settings > MCP status.
 */
static bool mcpWriteDiscovery(const File& file, const McpDiscovery& ours, String& error) {
    auto* d = new DynamicObject();
    d->setProperty("port", ours.port);
    d->setProperty("token", ours.token);
    d->setProperty("app", "StruKture");
    d->setProperty("version", ours.version);
    d->setProperty("build", ours.build);
    if (ours.bridgePort > 0) d->setProperty("bridgePort", ours.bridgePort);   // only while the UNREAL BRIDGE listens
    const String text = JSON::toString(var(d), true) + "\n";
    file.getParentDirectory().createDirectory();
    String why;
    bool ok = file.replaceWithText(text);
    if (! ok) {
        why = "atomic replace refused";
        FileOutputStream out(file);
        if (out.openedOk()) {
            out.setPosition(0);
            ok = out.truncate().wasOk() && out.writeText(text, false, false, nullptr);
            out.flush();
            if (! ok) why += "; plain rewrite failed";
        } else {
            why += "; open for writing failed: " + out.getStatus().getErrorMessage();
        }
    }
    if (ok && ! sameDiscovery(mcpDiscoveryRead(file), ours)) { ok = false; why += "; read-back mismatch"; }
    error = ok ? String()
        : "could not write the discovery file " + file.getFullPathName() + " (" + why
            + "; write access " + (file.hasWriteAccess() ? "yes" : "no") + ", exists " + (file.existsAsFile() ? "yes" : "no")
            + ") - MCP clients will not find this server";
    return ok;
}

/** Delete the discovery file only when it is ours (never a live sibling's). */
static void mcpReleaseDiscovery(const File& file, const String& ourToken) {
    int port = 0;
    const String token = mcpDiscoveryToken(file, port);
    if (token.isNotEmpty() && token == ourToken) file.deleteFile();
}

/** Write every discovery location; true when at least one carries the token. Failures are described per file. */
static bool mcpWriteDiscoveryAll(const McpDiscovery& ours, String& error, StringArray& written) {
    StringArray failures;
    written.clear();
    for (const auto& file : mcpDiscoveryFiles()) {
        String why;
        if (mcpWriteDiscovery(file, ours, why)) written.add(file.getFullPathName());
        else failures.add(why);
    }
    error = failures.joinIntoString(" | ");
    return ! written.isEmpty();
}

var WebBridge::mcpStatusVar() {
    auto s = mcpGateway.status();
    // Self-heal: while this gateway runs, the discovery file must carry its token — unless a live
    // sibling that answers with the file's token owns it. Cheap: a file read, and a ping only when
    // the tokens differ.
    if (static_cast<bool>(s.getProperty("running", false))) {
        const String ourToken = s.getProperty("token", var()).toString();
        const int ourPort = static_cast<int>(s.getProperty("port", 0));
        const auto ours = mcpDiscoveryOurs(ourPort, ourToken, unrealBridgeDiscoveryPort());
        StringArray failures;
        for (const auto& file : mcpDiscoveryFiles()) {
            const auto onDisk = mcpDiscoveryRead(file);
            if (ourToken.isEmpty() || sameDiscovery(onDisk, ours)) continue;
            // only the extra fields differ (the bridge's port, the version): ours to rewrite, without the owner probe
            // (up to 1.3 s on the message thread)
            const bool oursAlready = onDisk.token == ourToken && onDisk.port == ourPort;
            int livePort = 0;
            if (! oursAlready && mcpFileOwnedByLiveInstance(file, livePort)) continue; // a live sibling owns this copy
            String why;
            if (mcpWriteDiscovery(file, ours, why)) mcpDiscoveryWritten.addIfNotAlreadyThere(file.getFullPathName());
            else failures.add(why);
        }
        if (! failures.isEmpty()) mcpDiscoveryError = failures.joinIntoString(" | ");
        else if (! mcpDiscoveryWritten.isEmpty()) mcpDiscoveryError.clear();
    }
    if (auto* o = s.getDynamicObject()) {
        o->setProperty("discoveryError", mcpDiscoveryError);
        Array<var> writtenVar, pathsVar;
        for (const auto& p : mcpDiscoveryWritten) writtenVar.add(p);
        for (const auto& f : mcpDiscoveryFiles()) pathsVar.add(f.getFullPathName());
        o->setProperty("discoveryWritten", writtenVar);
        o->setProperty("discoveryPaths", pathsVar);
        o->setProperty("envConfigured", mcpEnvToken().isNotEmpty());
        o->setProperty("envPort", mcpEnvPort());
        o->setProperty("envDev", mcpEnvDev());
        if (mcpDiscoveryError.isNotEmpty() && o->getProperty("error").toString().isEmpty())
            o->setProperty("error", mcpDiscoveryError);
        o->setProperty("scriptPath", bundledHelpersDir().getChildFile("strukture_mcp.py").getFullPathName());
        o->setProperty("pythonPath", stemEngine.status().getProperty("pythonPath", var()));
        o->setProperty("discoveryPath", mcpDiscoveryFile().getFullPathName());
    }
    return s;
}

void WebBridge::setMcpEmitter(std::function<bool(const var& payload)> emitter) {
    mcpEmitter = std::move(emitter);
    mcpGateway.onRequest = [this](const String& id, const String& method, const var& params, const McpGateway::Caller& caller) {
        if (! mcpEmitter) { mcpGateway.respond(id, {}, "the interface is not listening for MCP requests"); return; }
        auto* p = new DynamicObject();
        p->setProperty("id", id);
        p->setProperty("method", method);
        p->setProperty("params", params);
        auto* who = new DynamicObject();
        who->setProperty("serial", caller.serial);
        who->setProperty("name", caller.name);
        p->setProperty("client", var(who));
        if (! mcpEmitter(var(p))) {
            mcpGateway.note("hidden", "warn", String::fromUTF8("MCP \xe2\x80\x94 ") + (caller.name.isNotEmpty() ? caller.name : "connection " + String(caller.serial))
                                                  + " asked for " + method + String::fromUTF8(" while StruKture's interface was not showing \xe2\x80\x94 answered with an error; it did not run"));
            mcpGateway.respond(id, {}, String::fromUTF8("StruKture's interface is not showing yet (it is starting, or showing an error) \xe2\x80\x94 try again in a moment"));
        }
    };
    // what the gateway refused or gave up on goes to the LOG [0.41.0]: the page reads the gateway's status at once
    mcpGateway.onEvent = [this] {
        if (! mcpEmitter) return;
        auto* p = new DynamicObject();
        p->setProperty("event", true);
        mcpEmitter(var(p));
    };
}

void WebBridge::mcpRefreshDiscovery() {
    const auto s = mcpGateway.status();
    if (! static_cast<bool>(s.getProperty("running", false))) return;
    const String ourToken = s.getProperty("token", var()).toString();
    const int ourPort = static_cast<int>(s.getProperty("port", 0));
    if (ourToken.isEmpty()) return;
    const auto ours = mcpDiscoveryOurs(ourPort, ourToken, unrealBridgeDiscoveryPort());
    for (const auto& file : mcpDiscoveryFiles()) {
        const auto onDisk = mcpDiscoveryRead(file);
        if (sameDiscovery(onDisk, ours)) continue;
        if (onDisk.token.isNotEmpty() && onDisk.token != ourToken) continue;   // another StruKture's copy
        String why;
        if (mcpWriteDiscovery(file, ours, why)) mcpDiscoveryWritten.addIfNotAlreadyThere(file.getFullPathName());
    }
}

// ─── network OSC viewer ──────────────────────────────────────────────────────

var WebBridge::oscViewerStatusVar() {
    auto* o = new DynamicObject();
    const int port = oscViewer.port();
    o->setProperty("running", oscViewer.isRunning());
    o->setProperty("port", port);
    o->setProperty("error", oscViewer.lastError());
    o->setProperty("hits", static_cast<double>(oscViewer.hitCount()));
    o->setProperty("machine", SystemStats::getComputerName());
    Array<var> urls;
    if (oscViewer.isRunning())
        for (const auto& ip : OscViewerServer::localAddresses()) urls.add("http://" + ip + ":" + String(port) + "/");
    o->setProperty("urls", urls);
    return var(o);
}

void WebBridge::netAddresses(const Array<var>&, WebBrowserComponent::NativeFunctionCompletion completion) {
    Array<var> out;
    for (const auto& ip : OscViewerServer::localAddresses()) out.add(ip);
    completion(var(out));
}

void WebBridge::netInterfaces(const Array<var>&, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(OscViewerServer::networkInterfaces());
}

// ─── WEB REMOTE [0.44.0] ─────────────────────────────────────────────────────

void WebBridge::setWebRemoteEmitter(std::function<bool(const var& payload)> emitter) {
    webRemoteEmitter = std::move(emitter);
    auto alive = webRemoteAlive;
    // a phone's call arrives on its connection thread; the page runs it on the message thread and answers through
    // webRemoteRespond (the connection waits up to 8 s). A page that is not showing answers at once.
    webRemote.onCall = [this, alive](const var& payload) {
        MessageManager::callAsync([this, alive, payload] {
            if (! *alive) return;
            const auto id = payload.getProperty("id", var()).toString();
            // the phone was already answered (timed out, the remote stopped): a press it was told failed never runs late
            if (! webRemote.isPending(id)) return;
            auto* p = new DynamicObject();
            p->setProperty("call", payload);
            if (! webRemoteEmitter || ! webRemoteEmitter(var(p)))
                webRemote.respond(id, {}, String::fromUTF8("StruKture's interface is not showing yet \xe2\x80\x94 try again in a moment"));
        });
        return true;
    };
    webRemote.onEvent = [this, alive] {
        MessageManager::callAsync([this, alive] {
            if (! *alive || ! webRemoteEmitter) return;
            auto* p = new DynamicObject();
            p->setProperty("event", true);
            webRemoteEmitter(var(p));
        });
    };
}

var WebBridge::webRemoteStatusVar() {
    auto s = webRemote.status();
    auto* o = s.getDynamicObject();
    Array<var> urls;
    if (static_cast<bool>(o->getProperty("running"))) {
        const int port = static_cast<int>(o->getProperty("port"));
        const auto bound = o->getProperty("address").toString();
        if (bound == "0.0.0.0") {
            for (const auto& ip : OscViewerServer::localAddresses()) urls.add("http://" + ip + ":" + String(port) + "/");
        } else {
            urls.add("http://" + bound + ":" + String(port) + "/");
        }
    }
    o->setProperty("urls", urls);
    o->setProperty("pageMissing", ! webRemoteRoot.getChildFile("index.html").existsAsFile());
    return s;
}

void WebBridge::webRemoteStart(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    const auto cfg = args.size() > 0 ? args[0] : var();
    strukture::remote::Config c;
    const int port = static_cast<int>(cfg.getProperty("port", strukture::remote::kDefaultPort));
    c.port = port >= 1024 && port <= 65535 ? port : strukture::remote::kDefaultPort;
    c.address = cfg.getProperty("address", "all").toString().trim();
    c.allowRouted = static_cast<bool>(cfg.getProperty("routed", false));
    c.control = static_cast<bool>(cfg.getProperty("control", false));
    c.secret = cfg.getProperty("secret", var()).toString().trim();
    c.root = webRemoteRoot;
    webRemote.start(c);
    completion(webRemoteStatusVar());
}

void WebBridge::webRemoteStop(const Array<var>&, WebBrowserComponent::NativeFunctionCompletion completion) {
    webRemote.stop();
    completion(webRemoteStatusVar());
}

void WebBridge::webRemoteStatus(const Array<var>&, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(webRemoteStatusVar());
}

void WebBridge::webRemoteAccess(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    webRemote.setAccess(args.size() > 0 && static_cast<bool>(args[0]), args.size() > 1 && static_cast<bool>(args[1]));
    completion(webRemoteStatusVar());
}

void WebBridge::webRemoteNewPin(const Array<var>&, WebBrowserComponent::NativeFunctionCompletion completion) {
    webRemote.newPin();
    completion(webRemoteStatusVar());
}

void WebBridge::webRemotePublish(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    webRemote.publish(args.size() > 0 ? args[0].toString() : String());
    completion(var(true));
}

void WebBridge::webRemoteRespond(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    if (args.size() > 0) webRemote.respond(args[0].toString(), args.size() > 1 ? args[1] : var(), args.size() > 2 ? args[2].toString() : String());
    completion(var(true));
}

void WebBridge::phoneAlert(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    const auto a = args.size() > 0 ? args[0] : var();
    auto server = a.getProperty("server", var()).toString().trim();
    while (server.endsWithChar('/')) server = server.dropLastCharacters(1);
    const auto topic = a.getProperty("topic", var()).toString().trim();
    const auto token = a.getProperty("token", var()).toString().trim();
    const auto title = a.getProperty("title", var()).toString().substring(0, 80);
    const auto message = a.getProperty("message", var()).toString().substring(0, 240);
    const int priority = jlimit(1, 5, static_cast<int>(a.getProperty("priority", 3)));
    auto refuse = [&completion](const String& why) {
        completion(var(makeObj({ { "ok", var(false) }, { "status", var(0) }, { "error", var(why) } }).get()));
    };
    if (! server.startsWithIgnoreCase("https://") && ! server.startsWithIgnoreCase("http://")) return refuse("the alert server must start with https:// or http://");
    if (topic.isEmpty() || topic.length() > 64 || ! topic.containsOnly("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-"))
        return refuse("the topic is letters, digits, - and _ only (at most 64)");
    if (message.isEmpty()) return refuse("an alert needs a message");
    if (token.isNotEmpty() && ! token.containsOnly("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-.")) return refuse("the access token has characters a token never has");
    // ntfy's JSON publishing (POST to the server's root) carries UTF-8 titles that a header could not
    auto* body = new DynamicObject();
    body->setProperty("topic", topic);
    if (title.isNotEmpty()) body->setProperty("title", title);
    body->setProperty("message", message);
    body->setProperty("priority", priority);
    const auto text = JSON::toString(var(body), true);
    // not held on a STANDBY: an alert goes to the user's own phone, never to the show, and the STANDBY is often the
    // computer with the news (the LIVE one went quiet)
    String headers = "Content-Type: application/json\r\n";
    if (token.isNotEmpty()) headers << "Authorization: Bearer " << token << "\r\n";
    auto completionPtr = std::make_shared<WebBrowserComponent::NativeFunctionCompletion>(std::move(completion));
    Thread::launch([server, text, headers, completionPtr] {
        int status = 0;
        String error;
        try {
            const auto options = URL::InputStreamOptions(URL::ParameterHandling::inAddress)
                .withConnectionTimeoutMs(6000)
                .withStatusCode(&status)
                .withHttpRequestCmd("POST")
                .withExtraHeaders(headers);
            std::unique_ptr<InputStream> stream(URL(server + "/").withPOSTData(text).createInputStream(options));
            if (stream) stream->readEntireStreamAsString();
            else if (status == 0) error = "the alert server did not answer";
        } catch (...) {
            error = "the alert request failed";
        }
        MessageManager::callAsync([completionPtr, status, error] {
            auto obj = makeObj({ { "ok", var(error.isEmpty() && status >= 200 && status < 300) }, { "status", var(status) } });
            if (error.isNotEmpty()) obj->setProperty("error", var(error));
            (*completionPtr)(var(obj.get()));
        });
    });
}

// ─── NDI VIEWER ─────────────────────────────────────────────────

void WebBridge::ndiStatus(const Array<var>&, WebBrowserComponent::NativeFunctionCompletion completion) {
    if (! ndi.isStarted()) ndi.start();   // loads the runtime, starts the finder + frame server; fails softly without the runtime
    completion(ndi.statusVar());
}

void WebBridge::ndiConnect(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    ndi.connect(args.size() > 0 ? args[0].toString() : String());
    completion(ndi.statusVar());
}

void WebBridge::ndiDisconnect(const Array<var>&, WebBrowserComponent::NativeFunctionCompletion completion) {
    ndi.disconnect();
    completion(ndi.statusVar());
}

void WebBridge::ndiConfigure(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    const int maxWidth = args.size() > 0 ? static_cast<int>(args[0]) : 480;
    const int fps = args.size() > 1 ? static_cast<int>(args[1]) : 12;
    const float quality = args.size() > 2 && ! args[2].isVoid() ? static_cast<float>(static_cast<double>(args[2])) : 0.75f;
    ndi.configure(maxWidth, fps, quality);
    if (args.size() > 3 && ! args[3].isVoid())   // "full" | "proxy" — which NDI stream to receive
        ndi.setStream(args[3].toString() == "full" ? NdiReceiver::Stream::full : NdiReceiver::Stream::proxy);
    completion(ndi.statusVar());
}

void WebBridge::ndiStop(const Array<var>&, WebBrowserComponent::NativeFunctionCompletion completion) {
    ndi.stop();
    completion(ndi.statusVar());
}

// ─── Project packages: the page plans, the host zips and unzips (ProjectPackageService) ───
void WebBridge::packageCreateStart(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(projectPackages.createStart(args.size() > 0 ? args[0].toString() : String(), args.size() > 1 ? args[1] : var()));
}

void WebBridge::packageExtractStart(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(projectPackages.extractStart(args.size() > 0 ? args[0].toString() : String(), args.size() > 1 ? args[1] : var()));
}

void WebBridge::packageJobStatus(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(projectPackages.status(args.size() > 0 ? args[0].toString() : String()));
}

void WebBridge::packageJobCancel(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(projectPackages.cancel(args.size() > 0 ? args[0].toString() : String()));
}

void WebBridge::packageList(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(projectPackages.list(args.size() > 0 ? args[0].toString() : String()));
}

void WebBridge::packageReadText(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(projectPackages.readText(args.size() > 0 ? args[0].toString() : String(), args.size() > 1 ? args[1].toString() : String()));
}

// ─── Export to LightAct: the bundled helper as jobs (LightActExportService) ───
void WebBridge::lightactHelperStatus(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(lightactExport.status(args.size() > 0 ? args[0].toString() : String()));
}

void WebBridge::lightactJobCreate(const Array<var>&, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(lightactExport.createJob());
}

void WebBridge::lightactJobStart(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    // OUTPUT-GATE: G5 - a STANDBY computer writes nothing into LightAct (PUBLISH) [0.43.0]
    if (! backupRoles.jobsAllowed()) { completion(standbyRefusal(backupRoles, outputGate, "this")); return; }
    completion(lightactExport.start(args.size() > 0 ? args[0].toString() : String(),
                                    args.size() > 1 ? args[1] : var(),
                                    args.size() > 2 ? args[2].toString() : String()));
}

void WebBridge::lightactJobStatus(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(lightactExport.getStatus(args.size() > 0 ? args[0].toString() : String()));
}

void WebBridge::lightactJobCancel(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(lightactExport.cancel(args.size() > 0 ? args[0].toString() : String()));
}

void WebBridge::lightactOpenProject(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    // OUTPUT-GATE: G5 [0.43.0]
    if (! backupRoles.jobsAllowed()) { completion(standbyRefusal(backupRoles, outputGate, "this")); return; }
    completion(lightactExport.openProject(args.size() > 0 ? args[0].toString() : String(),
                                          args.size() > 1 ? args[1].toString() : String()));
}

// ─── TOUCHDESIGNER BRIDGE: OPEN IN TOUCHDESIGNER ───
namespace {
    /** TouchDesigner's program: the one Windows opens a .toe with (HKCR\.toe -> its ProgID -> shell\open\command), else
     *  the default install folder; an empty File when neither is there. */
    File findTouchDesigner() {
       #if JUCE_WINDOWS
        const String progId = WindowsRegistry::getValue("HKEY_CLASSES_ROOT\\.toe\\").trim();
        if (progId.isNotEmpty()) {
            const String command = WindowsRegistry::getValue("HKEY_CLASSES_ROOT\\" + progId + "\\shell\\open\\command\\").trim();
            const String exe = command.startsWithChar('"') ? command.substring(1).upToFirstOccurrenceOf("\"", false, false)
                                                           : command.upToFirstOccurrenceOf(" ", false, false);
            if (File::isAbsolutePath(exe) && File(exe).existsAsFile() && File(exe).getFileName().startsWithIgnoreCase("TouchDesigner"))
                return File(exe);
        }
        const File standard("C:\\Program Files\\Derivative\\TouchDesigner\\bin\\TouchDesigner.exe");
        if (standard.existsAsFile()) return standard;
       #endif
        return {};
    }
}

void WebBridge::tdOpenProject(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    // allowed on a STANDBY computer: nothing is written to TouchDesigner, and the backup's own TouchDesigner opens the show too
    const String projectPath = args.size() > 0 ? args[0].toString().trim() : String();
    const auto fail = [&completion](const char* code, const String& error) {
        completion(var(makeObj({ { "ok", false }, { "code", String(code) }, { "error", error } }).get()));
    };
    if (! File::isAbsolutePath(projectPath) || ! File(projectPath).hasFileExtension("toe")) { fail("BAD_PATH", "Choose a TouchDesigner project (.toe) by its full path"); return; }
    const File project(projectPath);
    if (! project.existsAsFile()) { fail("NOT_FOUND", "There is no " + project.getFileName() + " in " + project.getParentDirectory().getFullPathName()); return; }
    const File exe = findTouchDesigner();
    if (exe == File()) {
       #if JUCE_WINDOWS
        fail("NOT_INSTALLED", "TouchDesigner is not installed on this computer: no program opens .toe files and there is no C:\\Program Files\\Derivative\\TouchDesigner\\bin\\TouchDesigner.exe. Install TouchDesigner, or open the project in it yourself");
       #else
        fail("NOT_SUPPORTED", "StruKture starts TouchDesigner on Windows only: open the project in TouchDesigner yourself");
       #endif
        return;
    }
    // ShellExecute, not ChildProcess: TouchDesigner outlives StruKture and must not inherit its handles (its listening sockets)
    if (! exe.startAsProcess(project.getFullPathName().quoted())) { fail("START_FAILED", "Could not start " + exe.getFullPathName()); return; }
    completion(var(makeObj({ { "ok", true }, { "program", exe.getFullPathName() }, { "project", project.getFullPathName() } }).get()));
}

// ─── Settings › PLUGINS › YOUR PROGRAMS: OPEN ───
void WebBridge::openProgram(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    // allowed on a STANDBY computer: it is this computer's own program, and nothing is sent to it
    const String path = args.size() > 0 ? args[0].toString().trim() : String();
    const auto fail = [&completion](const char* code, const String& error) {
        completion(var(makeObj({ { "ok", false }, { "code", String(code) }, { "error", error } }).get()));
    };
    if (! File::isAbsolutePath(path) || ! File(path).hasFileExtension("lnk") || ! File(path).getParentDirectory().getFileName().equalsIgnoreCase("Plugins")) {
        fail("BAD_PATH", "Only a shortcut in the Plugins folder of your StruKture folder can be opened"); return;
    }
    const File link(path);
    if (! link.existsAsFile()) { fail("NOT_FOUND", link.getFileName() + " is not in " + link.getParentDirectory().getFullPathName() + " any more"); return; }
   #if JUCE_WINDOWS
    // ShellExecute, not ChildProcess: the program outlives StruKture and must not inherit its handles (its listening sockets)
    if (! link.startAsProcess()) { fail("START_FAILED", "Windows could not open " + link.getFileName() + " (is the program it points to still there?)"); return; }
    completion(var(makeObj({ { "ok", true }, { "path", link.getFullPathName() } }).get()));
   #else
    fail("NOT_SUPPORTED", "StruKture opens your own programs on Windows only");
   #endif
}

// ─── NOTCH BRIDGE: the live link (NotchLinkServer) and the helper jobs (NotchBridgeService) ───
namespace {
    var notchLinkStatusVar(const strukture::notch::NotchLinkServer& link, const String& startError) {
        auto status = link.status();
        if (auto* o = status.getDynamicObject())
            if (startError.isNotEmpty() && ! link.isRunning()) o->setProperty("error", startError);
        return status;
    }
}

void WebBridge::notchLinkStart(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    const bool live = args.size() > 0 && args[0].isBool() ? static_cast<bool>(args[0]) : true;
    if (! notchLink.isRunning()) {
        // the live code the node in Notch runs ships beside the helper, so every build serves its own copy
        const auto core = strukture::notch::NotchBridgeService::shippedFile("link_core.js");
        notchLinkError.clear();
        if (! core.existsAsFile()) {
            notchLinkError = "The Notch live-link code is not installed with this build (Helpers/notch/link_core.js)";
        } else {
            notchLink.setCode(core.loadFileAsString());
            notchLink.start(strukture::notch::NotchLinkServer::kDefaultPort, notchLinkError);
        }
    }
    // OUTPUT-GATE: G5 - TEST LIVE stays off on a STANDBY computer; the wish is remembered for a takeover [0.43.0]
    notchLink.setLive(backupRoles.notchLiveAllowed(live));
    completion(notchLinkStatusVar(notchLink, notchLinkError));
}

void WebBridge::notchLinkStop(const Array<var>&, WebBrowserComponent::NativeFunctionCompletion completion) {
    // TEST LIVE off: the node lets go of Notch. The port stays ours - a node reading a closed port stalls Notch.
    notchLink.setLive(false);
    completion(notchLinkStatusVar(notchLink, notchLinkError));
}

void WebBridge::notchLinkStatus(const Array<var>&, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(notchLinkStatusVar(notchLink, notchLinkError));
}

void WebBridge::notchLinkSetLanes(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    notchLink.setLanes(args.size() > 0 ? args[0].toString() : String(), args.size() > 1 ? args[1].toString() : String());
    completion(var(true));
}

void WebBridge::notchLinkTransport(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    if (args.size() > 0 && args[0].isObject()) notchLink.setTransport(args[0]);
    completion(var(true));
}

void WebBridge::notchHelperStatus(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(notchBridge.status(args.size() > 0 ? args[0].toString() : String()));
}

void WebBridge::notchJobCreate(const Array<var>&, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(notchBridge.createJob());
}

void WebBridge::notchJobStart(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    // OUTPUT-GATE: G5 - PREPARE / BAKE / RENDER run on the LIVE computer [0.43.0]
    if (! backupRoles.jobsAllowed()) { completion(standbyRefusal(backupRoles, outputGate, "this")); return; }
    completion(notchBridge.start(args.size() > 0 ? args[0].toString() : String(),
                                 args.size() > 1 ? args[1].toString() : String(),
                                 args.size() > 2 ? args[2].toString() : String()));
}

void WebBridge::notchJobStatus(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(notchBridge.getStatus(args.size() > 0 ? args[0].toString() : String()));
}

void WebBridge::notchJobCancel(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(notchBridge.cancel(args.size() > 0 ? args[0].toString() : String()));
}

void WebBridge::notchSaveAsset(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    const auto answer = [](bool ok, const char* key, const String& value) {
        DynamicObject::Ptr o = new DynamicObject();
        o->setProperty("ok", ok);
        o->setProperty(key, value);
        return var(o.get());
    };
    // OUTPUT-GATE: G5 [0.43.0]
    if (! backupRoles.jobsAllowed()) { completion(standbyRefusal(backupRoles, outputGate, "this")); return; }
    const auto source = strukture::notch::NotchBridgeService::shippedFile("StruKture Link.js");
    const String path = args.size() > 0 ? args[0].toString().trim() : String();
    if (! source.existsAsFile()) { completion(answer(false, "error", "The StruKture Link asset is not installed with this build (Helpers/notch)")); return; }
    if (path.isEmpty() || ! File::isAbsolutePath(path)) { completion(answer(false, "error", "Choose where to save StruKture Link.js")); return; }
    File dest(path);
    if (! dest.hasFileExtension(".js")) dest = dest.withFileExtension(".js");
    if (! dest.getParentDirectory().createDirectory().wasOk() || ! source.copyFileTo(dest)) {
        completion(answer(false, "error", "Could not write " + dest.getFullPathName()));
        return;
    }
    completion(answer(true, "path", dest.getFullPathName()));
}

// ─── UNREAL BRIDGE [0.41.0] and BLENDER BRIDGE [0.72.0]: the native glue (UnrealBridgeServer does the network, off this
// thread). One function an operation, on the bridge it is called for ───

var WebBridge::pluginBridgeStatusVar(PluginBridge& b, int64 since) {
    auto status = b.server.status(since);
    if (auto* o = status.getDynamicObject())
        if (! b.server.isRunning() && o->getProperty("error").toString().isEmpty() && b.error.isNotEmpty())
            o->setProperty("error", b.error);
    return status;
}

void WebBridge::pluginBridgeStart(PluginBridge& b, const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    const var in = args.size() > 0 ? args[0] : var();
    strukture::unreal::BridgeConfig cfg;
    const auto num = in.getProperty("port", var());
    cfg.port = num.isInt() || num.isInt64() || num.isDouble() ? static_cast<int>(num) : b.server.product.defaultPort;
    cfg.interfaceAddress = in.getProperty("interface", var()).toString().trim();
    cfg.interfaceName = in.getProperty("interfaceName", var()).toString();
    cfg.beacon = static_cast<bool>(in.getProperty("beacon", true));
    cfg.allowRouted = static_cast<bool>(in.getProperty("allowRouted", false));
    cfg.live = static_cast<bool>(in.getProperty("live", false));
    const auto cause = in.getProperty("cause", var()).toString();
    cfg.liveCause = cause.isNotEmpty() ? cause : (cfg.live ? String("operator") : String("startup"));
    cfg.project = in.getProperty("project", var()).toString();
    // OUTPUT-GATE: G5 - a STANDBY computer's bridge keeps TEST LIVE and its beacon off; the wish is kept for a takeover [0.43.0]
    cfg = b.blender ? backupRoles.effectiveBlender(cfg) : backupRoles.effectiveUnreal(cfg);
    const auto running = b.server.config();
    if (b.server.isRunning() && running.port == cfg.port && running.interfaceAddress == cfg.interfaceAddress) {
        b.server.reconfigure(cfg);
    } else {
        b.error.clear();
        // the take files of the last session go (they are copies of what the plugin sent)
        File::getSpecialLocation(File::tempDirectory).getChildFile("StruKture-" + b.server.product.key).deleteRecursively();
        b.takeFiles.clear();
        b.takeOrder.clear();
        String err;
        if (! b.server.start(cfg, err)) b.error = err;
    }
    mcpRefreshDiscovery();
    completion(pluginBridgeStatusVar(b, 0));
}

void WebBridge::pluginBridgeStop(PluginBridge& b, const Array<var>&, WebBrowserComponent::NativeFunctionCompletion completion) {
    b.server.stop("stopped");
    mcpRefreshDiscovery();
    completion(pluginBridgeStatusVar(b, 0));
}

void WebBridge::pluginBridgeStatus(PluginBridge& b, const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    b.server.setShowRunning(showSendingText());
    const auto since = args.size() > 0 && (args[0].isInt() || args[0].isInt64() || args[0].isDouble()) ? static_cast<int64>(args[0]) : static_cast<int64>(0);
    completion(pluginBridgeStatusVar(b, since));
}

void WebBridge::pluginBridgeSetLive(PluginBridge& b, const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    const bool wanted = args.size() > 0 && static_cast<bool>(args[0]);
    // OUTPUT-GATE: G5 - remembered, and refused while this computer stands by [0.43.0]
    const bool allowed = (b.blender ? backupRoles.blenderLiveAllowed(wanted) : backupRoles.unrealLiveAllowed(wanted));
    b.server.setLive(allowed, args.size() > 1 ? args[1].toString() : String("operator"));
    if (wanted && ! allowed) { completion(standbyRefusal(backupRoles, outputGate, "TEST LIVE")); return; }
    completion(var(true));
}

void WebBridge::pluginBridgeSetInfo(PluginBridge& b, const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    if (args.size() > 0 && args[0].isObject()) b.server.setProject(args[0].getProperty("project", var()).toString());
    completion(var(true));
}

void WebBridge::pluginBridgeTransport(PluginBridge& b, const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    b.server.setShowRunning(showSendingText());
    if (args.size() > 0 && args[0].isObject()) b.server.setTransport(args[0]);
    completion(var(true));
}

void WebBridge::pluginBridgeSetLanes(PluginBridge& b, const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(b.server.setLanes(args.size() > 0 ? args[0].toString() : String(), args.size() > 1 ? args[1].toString() : String(),
                                     args.size() > 2 ? args[2].toString() : String(), args.size() > 3 ? args[3].toString() : String("keys")));
}

void WebBridge::pluginBridgeSetMoods(PluginBridge& b, const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(b.server.setMoods(args.size() > 0 ? args[0].toString() : String(), args.size() > 1 ? args[1].toString() : String(),
                                     args.size() > 2 ? args[2].toString() : String(), args.size() > 3 ? args[3].toString() : String()));
}

void WebBridge::pluginBridgeOfferAudio(PluginBridge& b, const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    b.server.offerAudio(args.size() > 0 ? args[0] : var());
    completion(var(true));
}

void WebBridge::pluginBridgeRequest(PluginBridge& b, const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    // OUTPUT-GATE: G5 - inspect / bake write to the program: the LIVE computer's [0.43.0]
    if (! backupRoles.jobsAllowed()) { completion(standbyRefusal(backupRoles, outputGate, "this")); return; }
    completion(b.server.request(args.size() > 0 ? args[0].toString() : String(), args.size() > 1 ? args[1] : var()));
}

void WebBridge::pluginBridgeTake(PluginBridge& b, const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    const String kind = args.size() > 0 ? args[0].toString() : String();
    const String id = args.size() > 1 ? args[1].toString() : String("latest");
    const auto taken = b.server.take(kind, id.isNotEmpty() ? id : String("latest"));
    if (! static_cast<bool>(taken.getProperty("ok", false))) { completion(taken); return; }
    const String storedId = taken.getProperty("id", var()).toString();
    const String text = taken.getProperty("text", var()).toString();
    const auto bytes = static_cast<int64>(taken.getProperty("bytes", 0));
    auto out = makeObj({ { "ok", true }, { "kind", kind }, { "id", storedId }, { "origin", taken.getProperty("origin", var()) },
                         { "fake", taken.getProperty("fake", false) } });
    if (bytes <= static_cast<int64>(b.server.limits.takeInlineBytes)) {
        out->setProperty("data", JSON::parse(text));
        completion(var(out.get()));
        return;
    }
    // big answers go by the file route: a native-function result this size is slow to escape (registerDataFile)
    const String key = kind + "-" + storedId.retainCharacters("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-");
    File file;
    if (const auto it = b.takeFiles.find(key); it != b.takeFiles.end() && it->second.existsAsFile()) {
        file = it->second;
    } else {
        file = File::getSpecialLocation(File::tempDirectory).getChildFile("StruKture-" + b.server.product.key).getChildFile(key + ".json");
        file.getParentDirectory().createDirectory();
        if (! file.replaceWithText(text, false, false, nullptr)) {
            completion(var(makeObj({ { "ok", false }, { "error", var("could not write " + file.getFullPathName()) } }).get()));
            return;
        }
        b.takeFiles[key] = file;
        b.takeOrder.removeString(key);
        b.takeOrder.add(key);
        while (b.takeOrder.size() > 8) {
            const auto old = b.takeOrder[0];
            b.takeOrder.remove(0);
            if (const auto f = b.takeFiles.find(old); f != b.takeFiles.end()) { f->second.deleteFile(); b.takeFiles.erase(f); }
        }
    }
    String token;
    {
        const ScopedLock sl(servedFilesLock);
        token = String::toHexString(++servedFileCounter) + Uuid().toString().removeCharacters("-").substring(0, 8);
        servedFiles[token] = file;
    }
    out->setProperty("url", "native-file/" + token + "/" + URL::addEscapeChars(file.getFileName(), false));
    out->setProperty("bytes", bytes);
    completion(var(out.get()));
}

void WebBridge::pluginBridgeNewToken(PluginBridge& b, const Array<var>&, WebBrowserComponent::NativeFunctionCompletion completion) {
    b.server.newToken();
    completion(pluginBridgeStatusVar(b, 0));
}

void WebBridge::pluginBridgeSetToken(PluginBridge& b, const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    String err;
    if (! b.server.setToken(args.size() > 0 ? args[0].toString() : String(), err)) {
        completion(var(makeObj({ { "ok", false }, { "error", var(err) } }).get()));
        return;
    }
    completion(pluginBridgeStatusVar(b, 0));
}

void WebBridge::pluginBridgeInterfaces(PluginBridge&, const Array<var>&, WebBrowserComponent::NativeFunctionCompletion completion) {
    const auto list = strukture::timecode::listNetInterfaces();
    // one suggestion: a wired adapter with no gateway (the show switch), never Wi-Fi or a virtual one; a direct cable's
    // link-local address counts, after a configured one
    int best = -1, bestScore = 0;
    for (int i = 0; i < static_cast<int>(list.size()); ++i) {
        const auto& n = list[static_cast<size_t>(i)];
        if (n.loopback || n.kind == "virtual" || n.kind == "wifi") continue;
        const bool wired = n.kind == "ethernet";
       #if JUCE_MAC
        const bool usable = wired || n.kind == "other";
       #else
        const bool usable = wired;
       #endif
        const bool noGateway = ! n.gatewayKnown || n.gateway.isEmpty();
        if (! usable || ! noGateway) continue;
        const int score = 2 + (n.ip[0] == 169 && n.ip[1] == 254 ? 0 : 1);
        if (score > bestScore) { best = i; bestScore = score; }
    }
    Array<var> out;
    for (int i = 0; i < static_cast<int>(list.size()); ++i) {
        const auto& n = list[static_cast<size_t>(i)];
        if (n.loopback) continue;
        out.add(var(makeObj({ { "name", n.name }, { "address", strukture::unreal::wire::ipv4Text(n.ip) }, { "prefix", n.prefixLength },
                              { "broadcast", strukture::unreal::wire::ipv4Text(n.broadcast) }, { "kind", n.kind }, { "gateway", n.gateway },
                              { "linkLocal", n.ip[0] == 169 && n.ip[1] == 254 }, { "suggested", i == best } }).get()));
    }
    completion(var(out));
}

void WebBridge::pluginBridgeClock(PluginBridge& b, const Array<var>&, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(var(makeObj({ { "monoSec", b.server.clockNow() } }).get()));
}

void WebBridge::pluginBridgeClearLockouts(PluginBridge& b, const Array<var>&, WebBrowserComponent::NativeFunctionCompletion completion) {
    b.server.clearLockouts();
    completion(var(true));
}

void WebBridge::pluginBridgeTakeAsks(PluginBridge& b, const Array<var>&, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(b.server.takeAsks());
}

void WebBridge::pluginBridgeAnswer(PluginBridge& b, const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(var(args.size() > 1 && b.server.answerAsk(args[0].toString(), args[1])));
}

const std::vector<WebBridge::PluginBridgeOp>& WebBridge::pluginBridgeOps() {
    static const std::vector<PluginBridgeOp> ops {
        { "Start", &WebBridge::pluginBridgeStart },
        { "Stop", &WebBridge::pluginBridgeStop },
        { "Status", &WebBridge::pluginBridgeStatus },
        { "SetLive", &WebBridge::pluginBridgeSetLive },
        { "SetInfo", &WebBridge::pluginBridgeSetInfo },
        { "Transport", &WebBridge::pluginBridgeTransport },
        { "SetLanes", &WebBridge::pluginBridgeSetLanes },
        { "SetMoods", &WebBridge::pluginBridgeSetMoods },
        { "OfferAudio", &WebBridge::pluginBridgeOfferAudio },
        { "Request", &WebBridge::pluginBridgeRequest },
        { "Take", &WebBridge::pluginBridgeTake },
        { "NewToken", &WebBridge::pluginBridgeNewToken },
        { "SetToken", &WebBridge::pluginBridgeSetToken },
        { "Interfaces", &WebBridge::pluginBridgeInterfaces },
        { "Clock", &WebBridge::pluginBridgeClock },
        { "ClearLockouts", &WebBridge::pluginBridgeClearLockouts },
        { "TakeAsks", &WebBridge::pluginBridgeTakeAsks },
        { "Answer", &WebBridge::pluginBridgeAnswer },
    };
    return ops;
}

// ─── SHOTZ BRIDGE [0.51.0]: the native glue (ShotzBridgeServer does the network, off this thread) ───

var WebBridge::shotzBridgeStatusVar(int64 since) {
    auto status = shotzBridge.status(since);
    if (auto* o = status.getDynamicObject())
        if (! shotzBridge.isRunning() && o->getProperty("error").toString().isEmpty() && shotzBridgeError.isNotEmpty())
            o->setProperty("error", shotzBridgeError);
    return status;
}

void WebBridge::shotzBridgeStart(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    const var in = args.size() > 0 ? args[0] : var();
    strukture::shotz::BridgeConfig cfg;
    const auto num = in.getProperty("port", var());
    cfg.port = num.isInt() || num.isInt64() || num.isDouble() ? static_cast<int>(num) : strukture::shotz::ShotzBridgeServer::kDefaultPort;
    cfg.interfaceAddress = in.getProperty("interface", var()).toString().trim();
    cfg.interfaceName = in.getProperty("interfaceName", var()).toString();
    cfg.allowRouted = static_cast<bool>(in.getProperty("allowRouted", false));
    cfg.project = in.getProperty("project", var()).toString();
    // the ports the rest of StruKture is set to: refused as well (wire::portProblem, protocol 3)
    if (const auto* used = in.getProperty("inUse", var()).getArray())
        for (const auto& u : *used) {
            const auto p = u.getProperty("port", var());
            if (p.isInt() || p.isInt64() || p.isDouble()) cfg.inUse.push_back({ static_cast<int>(p), u.getProperty("owner", var()).toString() });
        }
    const auto running = shotzBridge.config();
    if (shotzBridge.isRunning() && running.port == cfg.port && running.interfaceAddress == cfg.interfaceAddress) {
        shotzBridge.reconfigure(cfg);
    } else {
        shotzBridgeError.clear();
        String err;
        if (! shotzBridge.start(cfg, err)) shotzBridgeError = err;
    }
    completion(shotzBridgeStatusVar(0));
}

void WebBridge::shotzBridgeStop(const Array<var>&, WebBrowserComponent::NativeFunctionCompletion completion) {
    shotzBridge.stop("stopped");
    completion(shotzBridgeStatusVar(0));
}

void WebBridge::shotzBridgeStatus(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    const auto since = args.size() > 0 && (args[0].isInt() || args[0].isInt64() || args[0].isDouble()) ? static_cast<int64>(args[0]) : static_cast<int64>(0);
    completion(shotzBridgeStatusVar(since));
}

void WebBridge::shotzBridgeTransport(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    if (args.size() > 0 && args[0].isObject()) shotzBridge.setTransport(args[0]);
    completion(var(true));
}

void WebBridge::shotzBridgeSetShow(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(shotzBridge.setShow(args.size() > 0 ? args[0] : var()));
}

void WebBridge::shotzBridgeSetInfo(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    if (args.size() > 0 && args[0].isObject()) {
        shotzBridge.setInfo(args[0]);
        const auto project = args[0].getProperty("project", var());
        if (project.isString()) shotzBridge.setProject(project.toString());
    }
    completion(var(true));
}

void WebBridge::shotzBridgeNewToken(const Array<var>&, WebBrowserComponent::NativeFunctionCompletion completion) {
    shotzBridge.newToken();
    completion(shotzBridgeStatusVar(0));
}

void WebBridge::shotzBridgeSetToken(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    String err;
    if (! shotzBridge.setToken(args.size() > 0 ? args[0].toString() : String(), err)) {
        completion(var(makeObj({ { "ok", false }, { "error", var(err) } }).get()));
        return;
    }
    completion(shotzBridgeStatusVar(0));
}

void WebBridge::shotzBridgeToken(const Array<var>&, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(var(makeObj({ { "token", shotzBridge.token() } }).get()));
}

void WebBridge::shotzBridgeClearLockouts(const Array<var>&, WebBrowserComponent::NativeFunctionCompletion completion) {
    shotzBridge.clearLockouts();
    completion(var(true));
}

void WebBridge::shotzBridgeClock(const Array<var>&, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(var(makeObj({ { "monoSec", shotzBridge.clockNow() } }).get()));
}

void WebBridge::oscViewerStart(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    const int want = args.size() > 0 ? jlimit(1024, 65535, static_cast<int>(args[0])) : 47420;
    int port = want;
    bool ok = oscViewer.start(port);
    for (int attempt = 1; ! ok && attempt < 10 && want + attempt <= 65535; ++attempt) {   // the preferred port may be taken
        port = want + attempt;
        ok = oscViewer.start(port);
    }
    completion(oscViewerStatusVar());
}

void WebBridge::oscViewerStop(const Array<var>&, WebBrowserComponent::NativeFunctionCompletion completion) {
    oscViewer.stop();
    completion(oscViewerStatusVar());
}

void WebBridge::oscViewerStatus(const Array<var>&, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(oscViewerStatusVar());
}

void WebBridge::oscViewerPublish(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    oscViewer.publish(args.size() > 0 ? args[0].toString() : String());
    completion(var(true));
}

void WebBridge::mcpStart(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    // STRUKTURE_MCP_PORT / STRUKTURE_MCP_TOKEN in the app's environment pin the server for scripted
    // setups and clients that cannot read the discovery file (the same variables configure the helper).
    const int envPort = mcpEnvPort();
    const int port = envPort > 0 ? envPort : (args.size() > 0 ? jlimit(1024, 65535, static_cast<int>(args[0])) : 47410);
    String token = args.size() > 1 ? args[1].toString().trim() : String();
    if (token.isEmpty()) token = mcpEnvToken();
    if (token.isEmpty()) token = Uuid().toString().removeCharacters("-") + Uuid().toString().removeCharacters("-").substring(0, 8);
    // A second live StruKture (another window, a build under test) must never take the discovery file
    // from the one MCP clients are already talking to: refuse, and say so in the Settings status.
    {
        int livePort = 0;
        const String ourToken = mcpGateway.status().getProperty("token", var()).toString();
        bool ownedElsewhere = false;
        for (const auto& file : mcpDiscoveryFiles()) {
            int filePort = 0;
            const String fileToken = mcpDiscoveryToken(file, filePort);
            if (fileToken.isNotEmpty() && fileToken != ourToken && mcpFileOwnedByLiveInstance(file, livePort)) { ownedElsewhere = true; break; }
        }
        if (ownedElsewhere) {
            auto status = mcpStatusVar();
            if (auto* o = status.getDynamicObject()) {
                o->setProperty("running", false);
                o->setProperty("error", "another StruKture window already serves MCP on 127.0.0.1:" + String(livePort) + String::fromUTF8(" \xE2\x80\x94 this one stays off"));
            }
            completion(status);
            return;
        }
    }
    // The preferred port may be held by a dead-but-not-yet-closed instance or another app: walk up to
    // nine ports; the discovery file tells clients which one answered.
    int listenPort = port;
    bool ok = mcpGateway.start(listenPort, token);
    for (int attempt = 1; ! ok && attempt < 10 && port + attempt <= 65535; ++attempt) {
        listenPort = port + attempt;
        ok = mcpGateway.start(listenPort, token);
    }
    if (ok) mcpWriteDiscoveryAll(mcpDiscoveryOurs(listenPort, token, unrealBridgeDiscoveryPort()), mcpDiscoveryError, mcpDiscoveryWritten);
    completion(mcpStatusVar());
}

void WebBridge::mcpStop(const Array<var>&, WebBrowserComponent::NativeFunctionCompletion completion) {
    const String ourToken = mcpGateway.status().getProperty("token", var()).toString();
    mcpGateway.stop();
    for (const auto& file : mcpDiscoveryFiles()) mcpReleaseDiscovery(file, ourToken);
    mcpDiscoveryWritten.clear();
    completion(mcpStatusVar());
}

void WebBridge::mcpStatus(const Array<var>&, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(mcpStatusVar());
}

void WebBridge::mcpRespond(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    const String id = args.size() > 0 ? args[0].toString() : String();
    const var result = args.size() > 1 ? args[1] : var();
    const String error = args.size() > 2 ? args[2].toString() : String();
    mcpGateway.respond(id, result, error);
    completion(var(true));
}

void WebBridge::registerAudioFile(const Array<var>& args,
                                  WebBrowserComponent::NativeFunctionCompletion completion) {
    const String path = args.size() > 0 ? args[0].toString() : String();
    const File audioFile(path);
    if (path.isEmpty() || ! File::isAbsolutePath(path) || ! audioFile.existsAsFile()) {
        completion(var(makeObj({ {"ok", false}, {"error", var("Audio file not found")}, {"sourcePath", var(path)} }).get()));
        return;
    }
    AudioFormatManager formatManager;
    strukture::audio::registerSupportedAudioFormats(formatManager);
    auto reader = strukture::audio::createReaderFor(formatManager, audioFile);
    if (! reader) {
        completion(var(makeObj({ {"ok", false}, {"error", var("Unsupported audio format")}, {"sourcePath", var(audioFile.getFullPathName())} }).get()));
        return;
    }
    const double durationSec = reader->sampleRate > 0.0
        ? static_cast<double>(reader->lengthInSamples) / reader->sampleRate : 0.0;
    String token;
    {
        const ScopedLock sl(servedFilesLock);
        token = String::toHexString(++servedFileCounter) + Uuid().toString().removeCharacters("-").substring(0, 8);
        servedFiles[token] = audioFile;
    }
    completion(var(makeObj({
        {"ok", true},
        {"url", var("native-file/" + token + "/" + URL::addEscapeChars(audioFile.getFileName(), false))},
        {"name", var(audioFile.getFileName())},
        {"size", static_cast<double>(audioFile.getSize())},
        {"durationSec", durationSec},
        {"sampleRate", reader->sampleRate},
        {"channels", static_cast<int>(reader->numChannels)},
        {"sourcePath", var(audioFile.getFullPathName())}
    }).get()));
}

void WebBridge::registerDataFile(const Array<var>& args,
                                 WebBrowserComponent::NativeFunctionCompletion completion) {
    const String path = args.size() > 0 ? args[0].toString() : String();
    const File file(path);
    if (path.isEmpty() || ! File::isAbsolutePath(path) || ! file.existsAsFile()) {
        completion(var(makeObj({ {"ok", false}, {"error", var("File not found")}, {"sourcePath", var(path)} }).get()));
        return;
    }
    // data files the UI decodes itself: song-folder caches, project files, captures and
    // other text. Large text must come this way: a native-function result is escaped
    // with String::replace, which copies the payload once per escaped character, so a
    // 0.9 MB project file took minutes to arrive (0.17.31).
    if (! strukture::fs::NativeFileStore::isServableDataFile(file)) {
        completion(var(makeObj({ {"ok", false}, {"error", var("Not a data file (.json / .bin / .struk / .jsonl / .txt / .csv / .rpp / .mid / .midi / .als)")}, {"sourcePath", var(file.getFullPathName())} }).get()));
        return;
    }
    String token;
    {
        const ScopedLock sl(servedFilesLock);
        token = String::toHexString(++servedFileCounter) + Uuid().toString().removeCharacters("-").substring(0, 8);
        servedFiles[token] = file;
    }
    completion(var(makeObj({
        {"ok", true},
        {"url", var("native-file/" + token + "/" + URL::addEscapeChars(file.getFileName(), false))},
        {"name", var(file.getFileName())},
        {"size", static_cast<double>(file.getSize())},
        {"sourcePath", var(file.getFullPathName())}
    }).get()));
}

std::optional<WebBrowserComponent::Resource> WebBridge::serveNativeAudio(const String& url) const {
    String rel = url;
    if (rel.startsWithChar('/')) rel = rel.substring(1);
    if (rel.startsWith("native-file/")) {
        const String rest = rel.fromFirstOccurrenceOf("native-file/", false, false);
        const String token = rest.upToFirstOccurrenceOf("/", false, false);
        File file;
        {
            const ScopedLock sl(servedFilesLock);
            const auto it = servedFiles.find(token);
            if (it == servedFiles.end()) return {};
            file = it->second;
        }
        if (! file.existsAsFile()) return {};

        MemoryBlock mb;
        if (! file.loadFileAsData(mb)) return {};

        WebBrowserComponent::Resource r;
        r.data = std::vector<std::byte>(
            static_cast<const std::byte*>(mb.getData()),
            static_cast<const std::byte*>(mb.getData()) + mb.getSize());
        r.mimeType = mimeForFile(file);
        return r;
    }
    if (rel.startsWith("native-stem/")) {
        const String rest = rel.fromFirstOccurrenceOf("native-stem/", false, false);
        const String jobId = rest.upToFirstOccurrenceOf("/", false, false);
        const String stemKey = rest.fromFirstOccurrenceOf("/", false, false);
        const File file = stemSeparator.getStemFileForJob(jobId, stemKey);
        if (! file.existsAsFile()) return {};

        MemoryBlock mb;
        if (! file.loadFileAsData(mb)) return {};

        WebBrowserComponent::Resource r;
        r.data = std::vector<std::byte>(
            static_cast<const std::byte*>(mb.getData()),
            static_cast<const std::byte*>(mb.getData()) + mb.getSize());
        r.mimeType = mimeForFile(file);
        return r;
    }

    if (! rel.startsWith("native-audio/")) return {};

    const String rest = rel.fromFirstOccurrenceOf("native-audio/", false, false);
    const String jobId = rest.upToFirstOccurrenceOf("/", false, false);
    if (jobId.isEmpty()) return {};

    const File file = analyzer.getAudioFileForJob(jobId);
    if (! file.existsAsFile()) return {};

    MemoryBlock mb;
    if (! file.loadFileAsData(mb)) return {};

    WebBrowserComponent::Resource r;
    r.data = std::vector<std::byte>(
        static_cast<const std::byte*>(mb.getData()),
        static_cast<const std::byte*>(mb.getData()) + mb.getSize());
    r.mimeType = mimeForFile(file);
    return r;
}

// ─── OSC bridge functions (Phase 1) ────────────────────────────────────────

void WebBridge::setInboundOscEmitter(InboundOscEmitter cb) {
    if (!cb) {
        oscRouter.setInboundCallback({});
        return;
    }
    oscRouter.setInboundCallback([emitter = std::move(cb)](const strukture::OscRouter::InboundMessage& m) {
        emitter(m);
    });
}

void WebBridge::setNativeEngineEmitter(NativeEngineEmitter cb) {
    nativeEngine.setSnapshotEmitter(std::move(cb));
}

void WebBridge::setNativeAudioTransportEmitter(NativeAudioTransportEmitter cb) {
    nativeAudio.setSnapshotEmitter(std::move(cb));
}

void WebBridge::setTimecodeEventEmitter(TimecodeEventEmitter cb) {
    if (cb) timecodeManager.setEventEmitter([cb](const var& payload) { cb(payload); });
    else timecodeManager.setEventEmitter({});
}

void WebBridge::setNativeRealtimeAudioEmitter(NativeRealtimeAudioEmitter cb) {
    realtimeAnalyzer.setSnapshotEmitter(std::move(cb));
}

void WebBridge::nativeAudioLoad(const Array<var>& args,
                                WebBrowserComponent::NativeFunctionCompletion completion) {
    const String path = args.size() > 0 ? args[0].toString() : String();
    completion(nativeAudio.loadFile(File(path)));
}

void WebBridge::nativeAudioTransport(const Array<var>& args,
                                     WebBrowserComponent::NativeFunctionCompletion completion) {
    // OUTPUT-GATE: G5 - native playback (dormant) plays nothing on a STANDBY computer [0.43.0]
    if (! backupRoles.jobsAllowed()) { completion(standbyRefusal(backupRoles, outputGate, "this")); return; }
    completion(nativeAudio.control(args.size() > 0 ? args[0] : var()));
}

void WebBridge::nativeAudioSnapshot(const Array<var>&,
                                    WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(nativeAudio.snapshot());
}

void WebBridge::oscSend(const Array<var>& args,
                        WebBrowserComponent::NativeFunctionCompletion completion) {
    const String host = args.size() > 0 ? args[0].toString() : String();
    const int    port = args.size() > 1 ? static_cast<int>(args[1]) : 0;
    const String addr = args.size() > 2 ? args[2].toString() : String();
    Array<var> msgArgs;
    if (args.size() > 3 && args[3].isArray()) msgArgs = *args[3].getArray();

    if (host.isEmpty() || port <= 0 || addr.isEmpty()) {
        completion(var(makeObj({ {"error", var("Missing host/port/address")} }).get()));
        return;
    }

    String err;
    // G1 is inside the router: a held message is counted and answered as sent, never as an error [0.43.0]
    const bool held = outputGate.holds(strukture::backup::OutPath::osc);
    const bool ok = oscRouter.send(host, port, addr, msgArgs, &err);
    if (ok && held) completion(var(makeObj({ {"ok", var(true)}, {"held", var("standby")} }).get()));
    else if (ok)    completion(var(makeObj({ {"ok", var(true)} }).get()));
    else            completion(var(makeObj({ {"error", var(err.isEmpty() ? String("send failed") : err)} }).get()));
}

void WebBridge::oscBatch(const Array<var>& args,
                         WebBrowserComponent::NativeFunctionCompletion completion) {
    Array<var> messages;
    if (args.size() > 0 && args[0].isArray()) messages = *args[0].getArray();
    String err;
    bool held = false;
    const int sent = oscRouter.sendBatch(messages, &err, &held);
    auto obj = makeObj({ {"ok", var(true)}, {"sent", var(sent)} });
    // held by the BACKUP gate (G1): {ok, sent:0, held:"standby"} and no firstError, so the page logs nothing [0.43.0]
    if (held) obj->setProperty("held", var("standby"));
    else if (err.isNotEmpty()) obj->setProperty("firstError", var(err));
    completion(var(obj.get()));
}

void WebBridge::artnetDmx(const Array<var>& args,
                          WebBrowserComponent::NativeFunctionCompletion completion) {
    Array<var> frames;
    if (args.size() > 0 && args[0].isArray()) frames = *args[0].getArray();
    // OUTPUT-GATE: G2 - a STANDBY computer sends no ArtDmx: the frames are counted as held, never an error [0.43.0]
    if (outputGate.holds(strukture::backup::OutPath::dmx)) {
        outputGate.countHeld(strukture::backup::OutPath::dmx, frames.size());
        completion(var(makeObj({ {"ok", var(true)}, {"sent", var(0)}, {"held", var("standby")} }).get()));
        return;
    }
    const double nowMono = strukture::backup::monoNow();
    int sent = 0;
    String firstError;
    for (const auto& frame : frames) {
        auto* obj = frame.getDynamicObject();
        if (obj == nullptr) continue;
        const String host = obj->getProperty("host").toString().trim();
        const int port = obj->hasProperty("port") ? static_cast<int>(obj->getProperty("port")) : 6454;
        const int universe = static_cast<int>(obj->getProperty("universe"));
        const var data = obj->getProperty("data");
        if (host.isEmpty() || port <= 0 || port > 65535 || universe < 0
            || universe > strukture::timecode::kArtNetMaxPortAddress || ! data.isArray()) {
            if (firstError.isEmpty()) firstError = "Art-Net frame needs a host, a port, a universe 0-32767 and data";
            continue;
        }
        String why;
        const auto address = artnetDmxHosts.addressOf(host, &why);
        if (address.isEmpty()) {
            if (firstError.isEmpty()) firstError = "Art-Net: " + why;
            continue;
        }
        // the whole universe goes out: channels StruKture does not route are 0
        std::array<uint8_t, 512> dmx {};
        const int channels = jmin(512, data.size());
        for (int i = 0; i < channels; ++i)
            dmx[static_cast<size_t>(i)] = static_cast<uint8_t>(jlimit(0, 255, static_cast<int>(data[i])));
        auto& sequence = artnetDmxSequence[universe];
        sequence = static_cast<uint8_t>(sequence >= 255 ? 1 : sequence + 1);
        const auto packet = strukture::timecode::encodeArtNetDmx(static_cast<uint16_t>(universe), sequence, dmx.data(), dmx.size());
        const int written = artnetDmxSocket.write(address, port, packet.data(), static_cast<int>(packet.size()));
        if (written == static_cast<int>(packet.size())) {
            ++sent;
            dmxRecent.note(address, port, universe, nowMono);   // what a demotion's zero frame clears [0.43.0]
        }
        else if (firstError.isEmpty()) firstError = "Art-Net send to " + host + ":" + String(port) + " failed";
    }
    auto obj = makeObj({ {"ok", var(true)}, {"sent", var(sent)} });
    if (firstError.isNotEmpty()) obj->setProperty("firstError", var(firstError));
    completion(var(obj.get()));
}

void WebBridge::sendDmxZeroFrames() {
    // message thread, like artnetDmx: the socket and the sequences are its state. Not gated (G2) on purpose - the
    // computer that stands down clears the universes it wrote, so an HTP node does not keep them as a floor [0.43.0]
    const auto targets = dmxRecent.take(strukture::backup::monoNow(), backupPeer.limits.dmxRecentMs);
    if (targets.empty()) return;
    std::array<uint8_t, 512> zeros {};
    Array<var> universes;
    for (const auto& [host, port, universe] : targets) {
        auto& sequence = artnetDmxSequence[universe];
        sequence = static_cast<uint8_t>(sequence >= 255 ? 1 : sequence + 1);
        const auto packet = strukture::timecode::encodeArtNetDmx(static_cast<uint16_t>(universe), sequence, zeros.data(), zeros.size());
        artnetDmxSocket.write(host, port, packet.data(), static_cast<int>(packet.size()));
        if (! universes.contains(var(universe))) universes.add(universe);
    }
    // one event for the LOG (the page's backupLog turns it into its line)
    postBackupInbox(JSON::toString(var(makeObj({ {"kind", "event"}, {"code", "dmx-zero"}, {"level", "info"},
                                                 {"universes", universes} }).get()), true));
}

void WebBridge::oscOpenReceiver(const Array<var>& args,
                                WebBrowserComponent::NativeFunctionCompletion completion) {
    const int    port  = args.size() > 0 ? static_cast<int>(args[0]) : 0;
    const String label = args.size() > 1 ? args[1].toString() : String();
    if (port <= 0) {
        completion(var(makeObj({ {"error", var("Invalid local port")} }).get()));
        return;
    }
    String err;
    if (oscRouter.openReceiver(port, label, &err))
        completion(var(makeObj({ {"ok", var(true)}, {"port", var(port)} }).get()));
    else
        completion(var(makeObj({ {"error", var(err.isEmpty() ? String("open failed") : err)} }).get()));
}

void WebBridge::oscCloseReceiver(const Array<var>& args,
                                 WebBrowserComponent::NativeFunctionCompletion completion) {
    const int port = args.size() > 0 ? static_cast<int>(args[0]) : 0;
    const bool ok = oscRouter.closeReceiver(port);
    completion(var(makeObj({ {"ok", var(ok)} }).get()));
}

void WebBridge::oscListSenders(const Array<var>& /*args*/,
                               WebBrowserComponent::NativeFunctionCompletion completion) {
    Array<var> out;
    for (const auto& s : oscRouter.listSenders()) {
        auto obj = new DynamicObject();
        obj->setProperty("host", var(s.host));
        obj->setProperty("port", var(s.port));
        obj->setProperty("msgsSent", var(s.msgsSent));
        obj->setProperty("lastError", var(s.lastError));
        obj->setProperty("lastErrorMs", var((double) s.lastErrorMs));
        out.add(var(obj));
    }
    completion(var(out));
}

void WebBridge::oscSyncDestinations(const Array<var>& args,
                                    WebBrowserComponent::NativeFunctionCompletion completion) {
    if (args.size() > 0) oscRouter.syncDestinations(args[0]);
    completion(var(makeObj({ {"ok", var(true)} }).get()));
}

// ─── OSC engine runtime (Phase 3) ──────────────────────────────────────────

void WebBridge::oscEngineConfigure(const Array<var>& args,
                                   WebBrowserComponent::NativeFunctionCompletion completion) {
    if (args.size() == 0 || ! args[0].isObject()) {
        completion(var(makeObj({ {"error", var("Missing config object")} }).get()));
        return;
    }
    auto* cfg = args[0].getDynamicObject();
    if (! cfg) {
        completion(var(makeObj({ {"error", var("Config is not an object")} }).get()));
        return;
    }

    const bool panic      = cfg->hasProperty("panic") ? (bool) cfg->getProperty("panic") : false;
    const bool enabled    = !panic && cfg->hasProperty("enabled") ? (bool) cfg->getProperty("enabled") : false;
    const int  intervalMs = cfg->hasProperty("intervalMs") ? (int) cfg->getProperty("intervalMs") : 33;
    const String rateKey  = cfg->getProperty("smpteRate").toString();
    const auto rate       = strukture::rateFromKey(rateKey.isEmpty() ? "30" : rateKey.toRawUTF8());

    // Build destId → {host, port, label} lookup from the optional second arg.
    struct DestInfo { String host; int port; String label; };
    std::map<String, DestInfo> destLookup;
    if (args.size() > 1 && args[1].isArray()) {
        for (const auto& d : *args[1].getArray()) {
            auto* dobj = d.getDynamicObject();
            if (! dobj) continue;
            const String id = dobj->getProperty("id").toString();
            if (id.isEmpty()) continue;
            destLookup[id] = {
                dobj->getProperty("host").toString(),
                (int) dobj->getProperty("port"),
                dobj->getProperty("label").toString()
            };
        }
    }

    std::vector<strukture::EngineRuntimeOsc::Route> routes;
    if (cfg->hasProperty("routes") && cfg->getProperty("routes").isArray()) {
        for (const auto& r : *cfg->getProperty("routes").getArray()) {
            auto* robj = r.getDynamicObject();
            if (! robj) continue;
            strukture::EngineRuntimeOsc::Route route;
            route.bpmAddress        = robj->getProperty("bpmAddress").toString();
            route.tcAddress         = robj->getProperty("tcAddress").toString();
            route.laneAddressPrefix = robj->getProperty("laneAddressPrefix").toString();
            // Inline host/port wins over destId lookup.
            const String host = robj->getProperty("host").toString();
            const int    port = (int) robj->getProperty("port");
            if (host.isNotEmpty() && port > 0) {
                route.host = host;
                route.port = port;
                route.destLabel = robj->getProperty("label").toString();
            } else {
                const String destId = robj->getProperty("destId").toString();
                auto it = destLookup.find(destId);
                if (it == destLookup.end() || it->second.host.isEmpty() || it->second.port <= 0) continue;
                route.host = it->second.host;
                route.port = it->second.port;
                route.destLabel = it->second.label;
            }
            routes.push_back(std::move(route));
        }
    }

    const int routeCount = static_cast<int>(routes.size());
    if (panic)
        engineRuntime.neutralizeAndStop();
    else
        engineRuntime.configure(enabled, intervalMs, rate, std::move(routes));
    completion(var(makeObj({
        {"ok",       var(true)},
        {"enabled",  var(enabled)},
        {"panic",    var(panic)},
        {"interval", var(intervalMs)},
        {"routes",   var(routeCount)},
    }).get()));
}

void WebBridge::oscEngineUpdate(const Array<var>& args,
                                WebBrowserComponent::NativeFunctionCompletion completion) {
    if (args.size() == 0 || ! args[0].isObject()) {
        completion(var(makeObj({ {"error", var("Missing state object")} }).get()));
        return;
    }
    auto* st = args[0].getDynamicObject();
    if (! st) {
        completion(var(makeObj({ {"error", var("State is not an object")} }).get()));
        return;
    }
    const double bpm = st->hasProperty("bpm")     ? (double) st->getProperty("bpm")     : 0.0;
    const double sec = st->hasProperty("seconds") ? (double) st->getProperty("seconds") : 0.0;
    engineRuntime.update(bpm, sec);

    if (st->hasProperty("animationLanesJson") || st->hasProperty("animationsJson")) {
        engineRuntime.updateLaneModel(
            st->getProperty("animationLanesJson").toString(),
            st->getProperty("animationsJson").toString());
    }

    // Pass 6: optional per-lane snapshot. JS pushes [{slug, value}, ...].
    // Rust builds now prefer animationLanesJson/animationsJson above so the
    // C++ timer can sample lanes without browser-side per-frame evaluation.
    if (st->hasProperty("lanes") && st->getProperty("lanes").isArray()) {
        std::vector<strukture::EngineRuntimeOsc::LaneValue> lanes;
        for (const auto& l : *st->getProperty("lanes").getArray()) {
            auto* lobj = l.getDynamicObject();
            if (! lobj) continue;
            strukture::EngineRuntimeOsc::LaneValue lv;
            lv.slug  = lobj->getProperty("slug").toString();
            lv.value = (double) lobj->getProperty("value");
            if (lv.slug.isNotEmpty()) lanes.push_back(std::move(lv));
        }
        engineRuntime.updateLanes(std::move(lanes));
    }

    completion(var(makeObj({ {"ok", var(true)} }).get()));
}

// ─── Native Rust/C++ engine runtime ────────────────────────────────────────

void WebBridge::nativeEngineConfigure(const Array<var>& args,
                                      WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(nativeEngine.configure(args.size() > 0 ? args[0] : var()));
}

void WebBridge::nativeEngineTransport(const Array<var>& args,
                                      WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(nativeEngine.setTransport(args.size() > 0 ? args[0] : var()));
}

void WebBridge::nativeEngineSnapshot(const Array<var>&,
                                     WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(nativeEngine.snapshot());
}

void WebBridge::resolumeTimelineConnect(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(resolumeTimeline.connect(args.size() > 0 ? args[0].toString() : String("127.0.0.1"),
                                        args.size() > 1 ? static_cast<int>(args[1]) : 8080));
}
void WebBridge::resolumeTimelineSnapshot(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(resolumeTimeline.snapshot(args.isEmpty() || static_cast<bool>(args[0])));
}
void WebBridge::resolumeTimelineProgram(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(resolumeTimeline.setProgram(args.size() > 0 ? args[0] : var()));
}
void WebBridge::resolumeTimelineTransport(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(resolumeTimeline.setTransport(args.size() > 0 ? args[0] : var()));
}
void WebBridge::resolumeTimelineArm(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    // OUTPUT-GATE: G5 - LIVE ON is refused on a STANDBY computer; [true, true] adopts what Arena plays at a takeover [0.43.0]
    const bool on = args.size() > 0 && static_cast<bool>(args[0]);
    const bool adopt = args.size() > 1 && args[1].isBool() && static_cast<bool>(args[1]);
    completion(backupRoles.resolumeArm(on, adopt));
}
void WebBridge::resolumeTimelineDisconnect(const Array<var>&, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(resolumeTimeline.disconnect());
}
void WebBridge::lightactApiStart(const Array<var>&, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(lightactApi.start());
}
void WebBridge::lightactApiStop(const Array<var>&, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(lightactApi.stop());
}
void WebBridge::lightactApiCommand(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    // OUTPUT-GATE: G5 - a STANDBY computer plays, pauses, stops and moves nothing in LightAct (the service looks again before it sends)
    if (! backupRoles.jobsAllowed()) { completion(standbyRefusal(backupRoles, outputGate, "LightAct playback")); return; }
    completion(lightactApi.command(args.size() > 0 ? args[0].toString() : String(), args.size() > 1 ? args[1] : var()));
}
void WebBridge::lightactApiTransfer(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    // OUTPUT-GATE: G5 - a STANDBY computer changes nothing in LightAct (the service looks again before each step)
    if (! backupRoles.jobsAllowed()) { completion(standbyRefusal(backupRoles, outputGate, "SEND TO OPEN LIGHTACT")); return; }
    completion(lightactApi.transfer(args.size() > 0 ? args[0] : var()));
}
void WebBridge::lightactApiStopPaused(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    // OUTPUT-GATE: G5 - a STANDBY computer stops nothing in LightAct (the service looks again before each stop)
    if (! backupRoles.jobsAllowed()) { completion(standbyRefusal(backupRoles, outputGate, "LightAct playback")); return; }
    completion(lightactApi.stopPaused(args.size() > 0 ? args[0].toString() : String(), args.size() > 1 ? args[1] : var()));
}
void WebBridge::lightactApiDrop(const Array<var>&, WebBrowserComponent::NativeFunctionCompletion completion) {
    lightactApi.drop();
    completion(var(makeObj({{"ok", true}}).get()));
}
void WebBridge::lightactApiStatus(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(lightactApi.snapshot(args.isEmpty() ? int64(-1) : static_cast<int64>(args[0]), args.size() > 1 && static_cast<bool>(args[1])));
}
void WebBridge::resolumeTimelineThumbnail(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    const String clipId = args.size() > 0 ? args[0].toString() : String();
    const auto urlString = resolumeTimeline.thumbnailUrl(clipId);
    if (urlString.isEmpty()) {
        completion(var(makeObj({{"ok", false}, {"clipId", clipId}, {"error", "Clip is not in the connected Resolume deck."}}).get()));
        return;
    }
    // A separate read-only request avoids blocking the native 60 Hz scheduler.
    // The worker captures no WebBridge/service pointers and follows the other
    // asynchronous HTTP bridge completions' lifetime convention.
    auto completionPtr = std::make_shared<WebBrowserComponent::NativeFunctionCompletion>(std::move(completion));
    Thread::launch([urlString, clipId, completionPtr]() mutable {
        String dataUrl, error;
        int status = 0;
        try {
            auto stream = URL(urlString).createInputStream(URL::InputStreamOptions(URL::ParameterHandling::inAddress)
                .withConnectionTimeoutMs(2000).withStatusCode(&status));
            MemoryBlock bytes;
            constexpr size_t maxBytes = 512 * 1024;
            if (! stream || status != 200) error = "Resolume thumbnail is unavailable.";
            else {
                char buffer[8192];
                while (! stream->isExhausted() && bytes.getSize() <= maxBytes) {
                    const auto count = stream->read(buffer, sizeof(buffer));
                    if (count <= 0) break;
                    bytes.append(buffer, static_cast<size_t>(count));
                }
                const uint8 pngMagic[] { 137, 80, 78, 71, 13, 10, 26, 10 };
                if (bytes.getSize() > maxBytes) error = "Resolume thumbnail exceeds 512 KiB.";
                else if (bytes.getSize() < sizeof(pngMagic) || std::memcmp(bytes.getData(), pngMagic, sizeof(pngMagic)) != 0)
                    error = "Resolume did not return a PNG thumbnail.";
                else dataUrl = "data:image/png;base64," + Base64::toBase64(bytes.getData(), bytes.getSize());
            }
        } catch (...) { error = "Resolume thumbnail request failed."; }
        MessageManager::callAsync([completionPtr, clipId, dataUrl, error]() mutable {
            (*completionPtr)(var(makeObj({{"ok", error.isEmpty()}, {"clipId", clipId}, {"dataUrl", dataUrl}, {"error", error}}).get()));
        });
    });
}

// ─── Native realtime audio analysis ─────────────────────────────────────────

void WebBridge::listRealtimeAudioDevices(const Array<var>&,
                                         WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(realtimeAnalyzer.listDevices());
}

void WebBridge::startRealtimeAudio(const Array<var>& args,
                                   WebBrowserComponent::NativeFunctionCompletion completion) {
    // captureToDataset (a recording of the machine's own audio, for the audit tools) keeps the analyzer's
    // own guards: system-output source only, native system-audio endpoint only.
    completion(realtimeAnalyzer.start(args.size() > 0 ? args[0] : var()));
}

void WebBridge::stopRealtimeAudio(const Array<var>&,
                                  WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(realtimeAnalyzer.stop());
}

void WebBridge::getRealtimeAudioSnapshot(const Array<var>&,
                                         WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(realtimeAnalyzer.snapshot());
}

void WebBridge::realtimeMixFeatures(const Array<var>& args,
                                    WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(realtimeAnalyzer.mixFeatures(args.size() > 0 ? args[0] : var()));
}

void WebBridge::essentiaLive(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(essentia.live(args.size() > 0 ? args[0] : var()));
}

void WebBridge::essentiaSongStart(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(essentia.songStart(args.size() > 0 ? args[0] : var()));
}

void WebBridge::essentiaSongStatus(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(essentia.songStatus(args.size() > 0 ? args[0].toString() : String()));
}

void WebBridge::essentiaSongCancel(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(essentia.songCancel(args.size() > 0 ? args[0].toString() : String()));
}

// ─── Native timecode routing ───────────────────────────────────────────────

void WebBridge::timecodeConfigure(const Array<var>& args,
                                  WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(timecodeManager.configure(args.size() > 0 ? args[0] : var()));
}

void WebBridge::timecodeSnapshot(const Array<var>&,
                                 WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(timecodeManager.snapshot());
}

void WebBridge::timecodeSetEngine(const Array<var>& args,
                                  WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(timecodeManager.setEngine(args.size() > 0 ? args[0] : var()));
}

void WebBridge::timecodeSetShowLock(const Array<var>& args,
                                    WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(timecodeManager.setShowLock(args.size() > 0 && static_cast<bool>(args[0])));
}

void WebBridge::timecodeBackupExport(const Array<var>&,
                                     WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(timecodeManager.exportBackup());
}

void WebBridge::timecodeBackupImport(const Array<var>& args,
                                     WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(timecodeManager.importBackup(args.size() > 0 ? args[0] : var()));
}

void WebBridge::timecodeGeneratorControl(const Array<var>& args,
                                         WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(timecodeManager.generatorControl(args.size() > 0 ? args[0] : var()));
}

void WebBridge::timecodeSeekEngine(const Array<var>& args,
                                   WebBrowserComponent::NativeFunctionCompletion completion) {
    const String engineId = args.size() > 0 ? args[0].toString() : String();
    const double seconds = args.size() > 1 ? static_cast<double>(args[1]) : 0.0;
    completion(timecodeManager.seekEngine(engineId, seconds));
}

void WebBridge::timecodeLtcOut(const Array<var>& args, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(timecodeManager.ltcOutConfigure(args.size() > 0 ? args[0] : var()));
}

void WebBridge::timecodeLtcOutStatus(const Array<var>&, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(timecodeManager.ltcOutStatus());
}

void WebBridge::timecodeLtcOutDevices(const Array<var>&, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(timecodeManager.ltcOutDevices());
}

namespace {
// "StruKture TC Out": the Core Audio plug-in StruKture.app carries in PlugIns, and where the HAL loads it from
File tcDeviceBundled() { return File::getSpecialLocation(File::currentApplicationFile).getChildFile("Contents/PlugIns/StruKtureTC.driver"); }
File tcDeviceInstalled() { return File("/Library/Audio/Plug-Ins/HAL/StruKtureTC.driver"); }
var tcDeviceStatusVar(const String& error = {}) {
    auto* o = new DynamicObject();
   #if JUCE_MAC
    o->setProperty("supported", true);
    o->setProperty("bundled", tcDeviceBundled().isDirectory());
    o->setProperty("installed", tcDeviceInstalled().isDirectory());
    o->setProperty("path", tcDeviceInstalled().getFullPathName());
   #else
    o->setProperty("supported", false);
    o->setProperty("installed", false);
   #endif
    if (error.isNotEmpty()) o->setProperty("error", error);
    return var(o);
}
} // namespace

void WebBridge::tcDeviceStatus(const Array<var>&, WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(tcDeviceStatusVar());
}

void WebBridge::tcDeviceInstall(const Array<var>&, WebBrowserComponent::NativeFunctionCompletion completion) {
   #if JUCE_MAC
    const File src = tcDeviceBundled();
    if (!src.isDirectory()) { completion(tcDeviceStatusVar("this StruKture carries no StruKtureTC.driver")); return; }
    // one administrator prompt: copy the plug-in into the HAL folder, unquarantine it, restart Core Audio (all sound
    // stops for a second while it reloads its devices)
    const auto q = [](const String& s) { return "'" + s.replace("'", "'\\''") + "'"; };
    const String dst = q(tcDeviceInstalled().getFullPathName());
    const String shell = "mkdir -p /Library/Audio/Plug-Ins/HAL && rm -rf " + dst + " && cp -R " + q(src.getFullPathName()) + " " + dst
        + " && (xattr -dr com.apple.quarantine " + dst + " 2>/dev/null; true) && (killall coreaudiod || true)";
    const String script = "do shell script \"" + shell.replace("\\", "\\\\").replace("\"", "\\\"") + "\" with administrator privileges";
    std::thread([script, completion = std::move(completion)]() mutable {
        ChildProcess p;
        String error;
        if (!p.start(StringArray { "/usr/bin/osascript", "-e", script })) error = "could not run osascript";
        else {
            const String out = p.readAllProcessOutput();
            if (p.getExitCode() != 0) error = out.contains("-128") ? "cancelled" : out.trim();
        }
        Thread::sleep(1500); // Core Audio comes back with the device
        MessageManager::callAsync([completion = std::move(completion), error]() mutable { completion(tcDeviceStatusVar(error)); });
    }).detach();
   #else
    completion(tcDeviceStatusVar("StruKture TC Out is the Mac's device; on Windows use VB-CABLE renamed \"Strukture TC Out\""));
   #endif
}

void WebBridge::timecodeListMtcDevices(const Array<var>&,
                                       WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(timecodeManager.listMtcDevices());
}

void WebBridge::timecodeScanProDJLink(const Array<var>&,
                                      WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(timecodeManager.scanProDJLink());
}

void WebBridge::djLinkConfigure(const Array<var>& args,
                                WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(timecodeManager.djLinkConfigure(args.size() > 0 ? args[0] : var()));
}

void WebBridge::djLinkSnapshot(const Array<var>& args,
                               WebBrowserComponent::NativeFunctionCompletion completion) {
    const auto* options = args.size() > 0 ? args[0].getDynamicObject() : nullptr;
    // DECK FADERS [0.59.11]: packets: true adds the mixer packets captured, "reset" adds them and starts the capture again
    int packets = 0;
    if (options != nullptr) {
        const var p = options->getProperty("packets");
        packets = p.isString() && p.toString() == "reset" ? 2 : static_cast<bool>(p) ? 1 : 0;
    }
    completion(timecodeManager.djLinkSnapshot(options != nullptr && static_cast<bool>(options->getProperty("interfaces")), packets));
}

void WebBridge::djLinkTrackVisual(const Array<var>& args,
                                  WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(timecodeManager.djLinkTrackVisual(args.size() > 0 ? static_cast<int>(args[0]) : 0));
}

void WebBridge::djLinkTrackArt(const Array<var>& args,
                               WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(timecodeManager.djLinkTrackArt(args.size() > 0 ? static_cast<int>(args[0]) : 0));
}

void WebBridge::djLinkTrackCues(const Array<var>& args,
                                WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(timecodeManager.djLinkTrackCues(args.size() > 0 ? static_cast<int>(args[0]) : 0));
}

void WebBridge::djLinkSaveTrack(const Array<var>& args,
                                WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(timecodeManager.djLinkSaveTrack(args.size() > 0 ? args[0] : var()));
}

void WebBridge::djLinkSaveStatus(const Array<var>&,
                                 WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(timecodeManager.djLinkSaveStatus());
}

void WebBridge::djLinkSaveCancel(const Array<var>& args,
                                 WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(timecodeManager.djLinkSaveCancel(args.size() > 0 ? static_cast<int>(args[0]) : 0));
}

void WebBridge::timecodeScanStageLinQ(const Array<var>&,
                                      WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(timecodeManager.scanStageLinQ());
}

// --- DECK SYNC > ABLETON LINK ----------------------------------------------

namespace {
var abletonLinkStateToVar(const strukture::timecode::AbletonLinkService::State& st) {
    auto* o = new DynamicObject();
    o->setProperty("ok", true);
    o->setProperty("built", st.built);
    o->setProperty("version", String(strukture::timecode::AbletonLinkService::linkVersion()));
    o->setProperty("enabled", st.enabled);
    o->setProperty("lead", st.lead);
    o->setProperty("startStopSync", st.startStopSync);
    o->setProperty("peers", st.peers);
    o->setProperty("tempo", st.tempo);
    o->setProperty("beat", st.beat);
    o->setProperty("phase", st.phase);
    o->setProperty("quantum", st.quantum);
    o->setProperty("playing", st.playing);
    o->setProperty("micros", static_cast<int64>(st.micros));
    o->setProperty("lastLead", String(st.lastLead));
    return var(o);
}

double numberOr(const var& o, const char* key, double fallback) {
    const auto v = o.getProperty(Identifier(key), var());
    if (v.isDouble() || v.isInt() || v.isInt64()) {
        const double d = static_cast<double>(v);
        if (std::isfinite(d)) return d;
    }
    return fallback;
}
} // namespace

void WebBridge::abletonLinkConfigure(const Array<var>& args,
                                     WebBrowserComponent::NativeFunctionCompletion completion) {
    const var o = args.size() > 0 ? args[0] : var();
    strukture::timecode::AbletonLinkService::Config cfg;
    cfg.enabled = static_cast<bool>(o.getProperty("enabled", false));
    cfg.lead = static_cast<bool>(o.getProperty("lead", false));
    cfg.startStopSync = static_cast<bool>(o.getProperty("startStopSync", false));
    cfg.quantum = numberOr(o, "quantum", 4.0);
    // OUTPUT-GATE: G5 - a STANDBY computer only follows the Link session; LEAD is remembered for a takeover [0.43.0]
    abletonLink.configure(backupRoles.effectiveLink(cfg));
    completion(abletonLinkStateToVar(abletonLink.state()));
}

void WebBridge::abletonLinkState(const Array<var>&,
                                 WebBrowserComponent::NativeFunctionCompletion completion) {
    completion(abletonLinkStateToVar(abletonLink.state()));
}

void WebBridge::abletonLinkLead(const Array<var>& args,
                                WebBrowserComponent::NativeFunctionCompletion completion) {
    const var o = args.size() > 0 ? args[0] : var();
    strukture::timecode::AbletonLinkService::Lead lead;
    lead.tempo = numberOr(o, "tempo", 0.0);
    lead.beat = numberOr(o, "beat", std::nan(""));
    lead.ageMs = numberOr(o, "ageMs", 0.0);
    lead.playing = static_cast<bool>(o.getProperty("playing", false));
    lead.alignBeat = static_cast<bool>(o.getProperty("alignBeat", true));
    lead.toleranceMs = numberOr(o, "toleranceMs", 8.0);
    // OUTPUT-GATE: G5 - never LEAD from a STANDBY computer: the state, marked held [0.43.0]
    if (! backupRoles.linkLeadAllowed()) {
        auto state = abletonLinkStateToVar(abletonLink.state());
        if (auto* d = state.getDynamicObject()) d->setProperty("held", "standby");
        completion(state);
        return;
    }
    completion(abletonLinkStateToVar(abletonLink.lead(lead)));
}
