#include "NativeStemSeparator.h"
#include "AtomicFileWrite.h"

#include "StemArtifactPostprocessor.h"
#include <juce_audio_formats/juce_audio_formats.h>

#include <functional>
#include <string>

using namespace juce;

namespace {
DynamicObject::Ptr makeObj(std::initializer_list<std::pair<Identifier, var>> props) {
    auto obj = new DynamicObject();
    for (auto& p : props) obj->setProperty(p.first, p.second);
    return obj;
}

String safeName(String s) {
    s = s.trim();
    if (s.isEmpty()) s = "track";
    String out;
    for (auto c : s) {
        const bool ok = CharacterFunctions::isLetterOrDigit(c) || c == '-' || c == '_' || c == '.';
        out << (ok ? String::charToString(c) : "_");
    }
    while (out.contains("__")) out = out.replace("__", "_");
    return out.trimCharactersAtStart("_").trimCharactersAtEnd("_").substring(0, 80);
}

String quote(const String& value) {
    return "\"" + value.replace("\"", "\\\"") + "\"";
}

// The separator prints the folders it writes into. On Windows Python writes a pipe in the ANSI code page (cp1252), so
// a song folder with a character outside it (a full-width colon from a video title) ended the job with a
// UnicodeEncodeError; in UTF-8 mode it prints any path.
void addPythonUtf8Mode(StringArray& args) {
    args.add("-X");
    args.add("utf8");
}

String commandToken(const String& value) {
    const auto trimmed = value.trim();
    if (trimmed.isEmpty()) return {};
    if (trimmed.containsChar('/') || trimmed.containsChar('\\')) return quote(trimmed);
    return trimmed;
}

String compactProcessOutput(String output, int maxChars = 900) {
    output = output.trim();
    output = output.replace("\r", "\n");
    while (output.contains("\n\n")) output = output.replace("\n\n", "\n");
    if (output.length() <= maxChars) return output;
    return "..." + output.substring(output.length() - maxChars);
}

bool isAllowedPythonExecutable(const String& candidate) {
    const auto trimmed = candidate.trim();
    if (trimmed.isEmpty()) return false;
    auto name = File(trimmed).getFileName().toLowerCase();
    if (name.endsWith(".exe")) name = name.dropLastCharacters(4);
    if (name == "python" || name == "python3" || name == "py") return true;
    if (! name.startsWith("python3.")) return false;
    return name.substring(8).containsOnly("0123456789");
}

bool isSha256(const String& value) {
    if (value.length() != 64) return false;
    for (const auto character : value)
        if (! CharacterFunctions::isDigit(character)
            && (CharacterFunctions::toLowerCase(character) < 'a'
                || CharacterFunctions::toLowerCase(character) > 'f'))
            return false;
    return true;
}

// GPU STEMS [0.52.2]: the devices the engine check names and Demucs -d takes
bool isDemucsDevice(const String& device) {
    return device == "cuda" || device == "mps" || device == "cpu";
}

String deviceLabel(const String& device) {
    if (device == "cuda") return " on the GPU";
    if (device == "mps") return " on the Apple GPU";
    if (device == "cpu") return " on the CPU";
    return {};
}

bool runBoundedProbe(const StringArray& arguments, int timeoutMs, String& output) {
    ChildProcess process;
    if (arguments.isEmpty() || ! process.start(arguments, ChildProcess::wantStdOut | ChildProcess::wantStdErr))
        return false;
    std::thread reader([&process, &output] {
        char buffer[256] {};
        for (;;) {
            const auto bytes = process.readProcessOutput(buffer, static_cast<int>(sizeof(buffer)));
            if (bytes <= 0) break;
            output += String::fromUTF8(buffer, bytes);
            if (output.length() > 8192)
                output = output.substring(output.length() - 8192);
        }
    });
    const auto deadline = Time::currentTimeMillis() + jmax(1000, timeoutMs);
    while (process.isRunning() && Time::currentTimeMillis() <= deadline)
        Thread::sleep(25);
    const auto timedOut = process.isRunning();
    if (timedOut) process.kill();
    if (reader.joinable()) reader.join();
    return ! timedOut && static_cast<int>(process.getExitCode()) == 0;
}

struct ScopedModelRepoCleanup {
    File directory;
    ~ScopedModelRepoCleanup() {
        if (directory != File{} && directory.getFileName() == "model-repo")
            directory.deleteRecursively();
    }
};

String relativePathFrom(const File& file, const File& root) {
    const auto f = file.getFullPathName();
    auto r = root.getFullPathName();
    if (! r.endsWithChar(File::getSeparatorChar())) r << File::getSeparatorString();
    if (f.startsWith(r)) return f.substring(r.length()).replaceCharacter('\\', '/');
    return f;
}

File defaultStruKtureAssetsRoot() {
    return File::getSpecialLocation(File::userDocumentsDirectory)
        .getChildFile("StruKture")
        .getChildFile("Project Assets");
}

String songSlugFromName(String songName) {
    songName = songName.trim();
    if (songName.containsChar('/') || songName.containsChar('\\'))
        songName = File(songName).getFileName();
    const auto withoutExt = songName.upToLastOccurrenceOf(".", false, false).trim();
    return safeName(withoutExt.isNotEmpty() ? withoutExt : songName);
}

var makeAssetsManifest(const File& root, const String& error = {}) {
    const auto projects = root.getChildFile("Projects");
    const auto songs = root.getChildFile("Songs");
    const auto stems = root.getChildFile("Stems");
    const auto source = root.getChildFile("Source Audio");
    const auto waveforms = root.getChildFile("Waveforms");
    const auto exports = root.getChildFile("Exports");
    const auto cache = root.getChildFile("Cache");

    return var(makeObj({
        {"ok", var(error.isEmpty() && root.isDirectory())},
        {"error", var(error)},
        {"assetsRoot", var(root.getFullPathName())},
        {"projectsRoot", var(projects.getFullPathName())},
        {"songsRoot", var(songs.getFullPathName())},
        {"stemsRoot", var(stems.getFullPathName())},
        {"sourceRoot", var(source.getFullPathName())},
        {"waveformsRoot", var(waveforms.getFullPathName())},
        {"exportsRoot", var(exports.getFullPathName())},
        {"cacheRoot", var(cache.getFullPathName())}
    }).get());
}

var makeSongAssetsManifest(const File& root, const String& songName, const String& error = {}) {
    const auto songsRoot = root.getChildFile("Songs");
    const auto slug = songSlugFromName(songName);
    const auto songDir = songsRoot.getChildFile(slug);
    const auto sourceDir = songDir.getChildFile("Source Audio");
    const auto stemsDir = songDir.getChildFile("Stems");
    const auto waveformsDir = songDir.getChildFile("Waveforms");
    const auto analysisDir = songDir.getChildFile("Analysis");
    const auto exportsDir = songDir.getChildFile("Exports");

    return var(makeObj({
        {"ok", var(error.isEmpty() && songDir.isDirectory())},
        {"error", var(error)},
        {"assetsRoot", var(root.getFullPathName())},
        {"songsRoot", var(songsRoot.getFullPathName())},
        {"songName", var(songName)},
        {"songSlug", var(slug)},
        {"songDir", var(songDir.getFullPathName())},
        {"sourceDir", var(sourceDir.getFullPathName())},
        {"stemsDir", var(stemsDir.getFullPathName())},
        {"waveformsDir", var(waveformsDir.getFullPathName())},
        {"analysisDir", var(analysisDir.getFullPathName())},
        {"exportsDir", var(exportsDir.getFullPathName())}
    }).get());
}

var ensureAssetsManifest(const File& root) {
    root.createDirectory();
    const StringArray childDirs {
        "Projects",
        "Songs",
        "Stems",
        "Source Audio",
        "Waveforms",
        "Exports",
        "Cache"
    };
    for (const auto& child : childDirs)
        root.getChildFile(child).createDirectory();

    if (! root.isDirectory())
        return makeAssetsManifest(root, "Could not create StruKture asset folder");

    return makeAssetsManifest(root);
}

var ensureSongAssetsManifest(const File& root, const String& songName) {
    ensureAssetsManifest(root);
    const auto songsRoot = root.getChildFile("Songs");
    const auto songDir = songsRoot.getChildFile(songSlugFromName(songName));
    const StringArray childDirs {
        "Source Audio",
        "Stems",
        "Waveforms",
        "Analysis",
        "Exports"
    };

    songDir.createDirectory();
    for (const auto& child : childDirs)
        songDir.getChildFile(child).createDirectory();

    if (! songDir.isDirectory())
        return makeSongAssetsManifest(root, songName, "Could not create StruKture song asset folder");

    return makeSongAssetsManifest(root, songName);
}

using strukture::stems::stemKeyForFileName;

bool isSeparatedAudioFile(const File& file) {
    const auto ext = file.getFileExtension().toLowerCase();
    return ext == ".wav" || ext == ".flac" || ext == ".mp3" || ext == ".aif" || ext == ".aiff" || ext == ".m4a" || ext == ".ogg";
}

Array<var> fileArrayForStems(const File& stemsDir, const File& assetsRoot, const String& jobId) {
    Array<var> out;
    Array<File> candidates;
    stemsDir.findChildFiles(candidates, File::findFiles, true);
    StringArray seen;
    for (const auto& file : candidates) {
        if (! isSeparatedAudioFile(file)) continue;
        const auto stem = stemKeyForFileName(file.getFileName());
        if (stem.isEmpty() || seen.contains(stem)) continue;
        seen.add(stem);
        out.add(var(makeObj({
            {"stem", stem},
            {"path", file.getFullPathName()},
            {"relativePath", relativePathFrom(file, assetsRoot)},
            {"filename", file.getFileName()},
            {"audioUrl", "native-stem/" + jobId + "/" + stem}
        }).get()));
    }
    return out;
}

bool copyFileWithProgress(const File& source,
                          const File& destination,
                          std::atomic_bool& cancelRequested,
                          const std::function<void(double)>& onProgress,
                          String& error) {
    if (! source.existsAsFile()) {
        error = "source file does not exist";
        return false;
    }

    destination.getParentDirectory().createDirectory();
    if (destination.existsAsFile() && destination.getSize() == source.getSize()) {
        if (onProgress) onProgress(1.0);
        return true;
    }

    destination.deleteFile();
    auto in = source.createInputStream();
    if (! in) {
        error = "could not open source file";
        return false;
    }

    auto out = destination.createOutputStream();
    if (! out || out->failedToOpen()) {
        error = "could not open destination file";
        return false;
    }

    constexpr int bufferSize = 1024 * 1024;
    HeapBlock<char> buffer(bufferSize);
    const int64 totalBytes = std::max<int64>(1, source.getSize());
    int64 copiedBytes = 0;

    while (! cancelRequested && ! in->isExhausted()) {
        const auto bytesRead = in->read(buffer.getData(), bufferSize);
        if (bytesRead <= 0) break;
        if (! out->write(buffer.getData(), static_cast<size_t>(bytesRead))) {
            error = "write failed while packaging source audio";
            return false;
        }
        copiedBytes += bytesRead;
        if (onProgress) onProgress(jlimit(0.0, 1.0, static_cast<double>(copiedBytes) / static_cast<double>(totalBytes)));
    }

    out->flush();
    if (cancelRequested) {
        destination.deleteFile();
        error = "cancelled";
        return false;
    }

    if (! destination.existsAsFile() || destination.getSize() <= 0) {
        error = "destination file was not created";
        return false;
    }

    if (onProgress) onProgress(1.0);
    return true;
}
}

NativeStemSeparator::NativeStemSeparator(File helperSpoolRoot)
    : helperJobs(helperSpoolRoot)
{
    helperJobs.recoverStaleJobs(15 * 60 * 1000LL);
}

NativeStemSeparator::~NativeStemSeparator() {
    std::vector<Job*> toJoin;
    {
        const ScopedLock sl(jobsLock);
        for (auto* job : jobs) {
            job->cancelRequested = true;
            helperJobs.requestCancellation(job->id);
            const ScopedLock jobLock(job->lock);
            if (job->process) job->process->kill();
            toJoin.push_back(job);
        }
        jobs.clear(false);
    }
    for (auto* job : toJoin) {
        if (job->worker.joinable()) job->worker.join();
        delete job;
    }
}

void NativeStemSeparator::setProjectFile(const File& file) {
    const ScopedLock sl(projectLock);
    currentProjectFile = file;
}

File NativeStemSeparator::getProjectFile() const {
    const ScopedLock sl(projectLock);
    return currentProjectFile;
}

File NativeStemSeparator::getAssetsDir() const {
    const ScopedLock sl(projectLock);
    return resolveAssetsDir(currentProjectFile);
}

File NativeStemSeparator::getDefaultAssetsRoot() const {
    return defaultStruKtureAssetsRoot();
}

var NativeStemSeparator::ensureDefaultAssetsRoot() const {
    return ensureAssetsManifest(getDefaultAssetsRoot());
}

var NativeStemSeparator::ensureSongAssets(const String& songName) const {
    return ensureSongAssetsManifest(getDefaultAssetsRoot(), songName);
}

NativeStemSeparator::Job* NativeStemSeparator::findJob(const String& jobId) const {
    const ScopedLock sl(jobsLock);
    for (auto* job : jobs) {
        if (job && job->id == jobId) return job;
    }
    return nullptr;
}

void NativeStemSeparator::pruneFinishedJobs() {
    std::vector<Job*> finished;
    {
        const ScopedLock lock(jobsLock);
        for (int index = jobs.size() - 1; index >= 0; --index) {
            auto* job = jobs[index];
            bool terminal = false;
            {
                const ScopedLock jobLock(job->lock);
                terminal = job->state == "complete" || job->state == "error" || job->state == "cancelled";
            }
            if (terminal) {
                jobs.remove(index, false);
                finished.push_back(job);
            }
        }
    }
    for (auto* job : finished) {
        if (job->worker.joinable()) job->worker.join();
        delete job;
    }
}

String NativeStemSeparator::startSeparation(const File& audioFile,
                                            const String& trackId,
                                            const var& options) {
    const ScopedLock startGuard(startLock);
    pruneFinishedJobs();
    {
        const ScopedLock lock(jobsLock);
        if (! jobs.isEmpty()) {
            auto* busy = new Job();
            busy->id = "stem_busy_" + Uuid().toString().removeCharacters("-").substring(0, 20);
            busy->state = "error";
            busy->message = "Another stem separation job is already active";
            busy->progress01 = 1.0;
            jobs.add(busy);
            return busy->id;
        }
    }
    auto* job = new Job();
    const auto deadlineAfterMs = static_cast<int64>(jlimit(
        5.0,
        24.0 * 60.0,
        static_cast<double>(options.getProperty("deadlineMinutes", 360.0))) * 60.0 * 1000.0);
    job->id = helperJobs.createJob("stem_separation", audioFile, options,
                                   deadlineAfterMs, &job->requestedSourceSha256);
    if (job->id.isEmpty())
        job->id = "stem_failed_" + Uuid().toString().removeCharacters("-").substring(0, 20);
    job->audioFile = audioFile;
    job->trackId = trackId.isNotEmpty() ? trackId : "track";
    job->state = job->id.startsWith("stem_failed_") ? "error" : "queued";
    job->message = job->id.startsWith("stem_failed_")
        ? "Could not create the durable helper job"
        : "Stem split job queued";
    job->progress01 = 0.01;
    {
        const ScopedLock sl(projectLock);
        job->projectFile = currentProjectFile;
    }
    {
        const ScopedLock sl(jobsLock);
        jobs.add(job);
    }
    if (job->state == "error")
        return job->id;
    job->worker = std::thread([this, job, options] {
        runJob(*job, options);
    });
    return job->id;
}

var NativeStemSeparator::getStatus(const String& jobId) const {
    auto* job = findJob(jobId);
    if (job == nullptr) {
        const auto durable = helperJobs.getStatus(jobId);
        if (durable.getProperty("state", "missing").toString() != "missing")
            return durable;
        return var(makeObj({
            {"jobId", jobId},
            {"state", "missing"},
            {"progress01", 1.0},
            {"message", "Stem job not found"}
        }).get());
    }

    const ScopedLock sl(job->lock);
    auto obj = makeObj({
        {"jobId", job->id},
        {"trackId", job->trackId},
        {"state", job->state},
        {"progress01", job->progress01},
        {"message", job->message},
        {"output", job->processOutput},
        {"assetsDir", job->assetsDir.getFullPathName()},
        {"trackDir", job->trackDir.getFullPathName()},
        {"sourcePath", job->sourceFile.getFullPathName()},
        {"stemsDir", job->stemsDir.getFullPathName()}
    });
    if (! job->result.isVoid()) obj->setProperty("result", job->result);
    return var(obj.get());
}

var NativeStemSeparator::cancel(const String& jobId) {
    if (auto* job = findJob(jobId)) {
        if (! helperJobs.requestCancellation(jobId))
            return var(makeObj({ {"cancelled", false}, {"jobId", jobId} }).get());
        job->cancelRequested = true;
        {
            const ScopedLock sl(job->lock);
            if (job->process) job->process->kill();
        }
        setProgress(*job, "cancelled", 1.0, "Cancelled");
        return var(makeObj({ {"cancelled", true}, {"jobId", jobId} }).get());
    }
    return var(makeObj({ {"cancelled", false}, {"jobId", jobId} }).get());
}

File NativeStemSeparator::getStemFileForJob(const String& jobId, const String& stemKey) const {
    auto* job = findJob(jobId);
    if (job == nullptr) return {};
    const ScopedLock sl(job->lock);
    if (! job->stemsDir.exists()) return {};
    Array<File> candidates;
    const auto stem = stemKey.toLowerCase();
    job->stemsDir.findChildFiles(candidates, File::findFiles, true);
    for (const auto& file : candidates) {
        if (! isSeparatedAudioFile(file)) continue;
        if (stemKeyForFileName(file.getFileName()) == stem) return file;
    }
    return {};
}

var NativeStemSeparator::revealAssets() const {
    auto dir = getAssetsDir();
    ensureAssetsManifest(dir);
    if (! dir.exists()) {
        return var(makeObj({ {"ok", false}, {"message", "Project assets folder not found"} }).get());
    }
    dir.revealToUser();
    return var(makeObj({ {"ok", true}, {"assetsDir", dir.getFullPathName()} }).get());
}

File NativeStemSeparator::resolveAssetsDir(const File& projectFile) const {
    if (projectFile == File{}) return getDefaultAssetsRoot();
    const auto base = projectFile.getFileNameWithoutExtension() + " Assets";
    return projectFile.getParentDirectory().getChildFile(base);
}

String NativeStemSeparator::buildCommand(const String& pythonPath,
                                         const File& input,
                                         const File& outputDir,
                                         const File& cacheDir,
                                         const String& certFile,
                                         const String& model,
                                         const String& twoStems,
                                         const File& localModelRepo,
                                         const String& device) const {
    const auto args = buildArguments(pythonPath, input, outputDir, cacheDir, certFile, model, twoStems, localModelRepo, device);
    StringArray printable;
    for (const auto& arg : args) {
        printable.add(arg.containsChar(' ') ? quote(arg) : arg);
    }
    return printable.joinIntoString(" ");
}

StringArray NativeStemSeparator::buildArguments(const String& pythonPath,
                                                const File& input,
                                                const File& outputDir,
                                                const File& cacheDir,
                                                const String& certFile,
                                                const String& model,
                                                const String& twoStems,
                                                const File& localModelRepo,
                                                const String& device) const {
    auto python = pythonPath.trim();
    if (python.isEmpty())
#if JUCE_WINDOWS
        python = "python";
#else
        python = "python3";
#endif
    StringArray args;
#if JUCE_WINDOWS
    args.add(python);
#else
    args.add("/usr/bin/env");
    args.add("TORCH_HOME=" + cacheDir.getFullPathName());
    args.add("XDG_CACHE_HOME=" + cacheDir.getFullPathName());
    if (certFile.isNotEmpty()) {
        args.add("SSL_CERT_FILE=" + certFile);
        args.add("REQUESTS_CA_BUNDLE=" + certFile);
    }
    args.add(python);
#endif
    addPythonUtf8Mode(args);
    args.add("-m");
    args.add("demucs");
    args.add("-n");
    args.add(model.isNotEmpty() ? model : "htdemucs");
    if (localModelRepo != File{}) {
        args.add("--repo");
        args.add(localModelRepo.getFullPathName());
    }
    if (twoStems.trim().isNotEmpty()) {
        args.add("--two-stems");
        args.add(twoStems.trim());
    }
    if (isDemucsDevice(device)) {
        args.add("-d");
        args.add(device);
    }
    args.add("-o");
    args.add(outputDir.getFullPathName());
    args.add(input.getFullPathName());
    return args;
}

String NativeStemSeparator::buildMdxCommand(const String& pythonPath,
                                            const File& input,
                                            const File& outputDir,
                                            const File& modelsDir,
                                            const String& modelFilename) const {
    const auto args = buildMdxArguments(pythonPath, input, outputDir, modelsDir, modelFilename);
    StringArray printable;
    for (const auto& arg : args) {
        printable.add(arg.containsChar(' ') ? quote(arg) : arg);
    }
    return printable.joinIntoString(" ");
}

StringArray NativeStemSeparator::buildMdxArguments(const String& pythonPath,
                                                   const File& input,
                                                   const File& outputDir,
                                                   const File& modelsDir,
                                                   const String& modelFilename) const {
    auto python = pythonPath.trim();
    if (python.isEmpty())
#if JUCE_WINDOWS
        python = "python";
#else
        python = "python3";
#endif
    StringArray args;
    args.add(python);
    addPythonUtf8Mode(args);
    args.add("-m");
    args.add("audio_separator.utils.cli");
    args.add(input.getFullPathName());
    if (modelFilename.trim().isNotEmpty()) {
        args.add("--model_filename");
        args.add(modelFilename.trim());
    }
    if (modelsDir != File{}) {
        args.add("--model_file_dir");
        args.add(modelsDir.getFullPathName());
    }
    args.add("--output_dir");
    args.add(outputDir.getFullPathName());
    args.add("--output_format");
    args.add("WAV");
    return args;
}

StringArray NativeStemSeparator::buildDeformerArguments(const String& pythonPath,
                                                        const File& script,
                                                        const File& home,
                                                        const String& model,
                                                        const File& input,
                                                        const File& outputDir) const {
    StringArray args { pythonPath.trim() };
    addPythonUtf8Mode(args);
    args.addArray({ script.getFullPathName(),
                    "--home", home.getFullPathName(),
                    "--model", model,
                    "--device", "cuda",
                    "-o", outputDir.getFullPathName(),
                    input.getFullPathName() });
    return args;
}

bool NativeStemSeparator::deformerModel(const File& home, const String& model, String& fileName, String& sha256) {
    const auto marker = home.getChildFile("deformer.json");
    if (model.isEmpty() || ! marker.existsAsFile()) return false;
    const auto installed = JSON::parse(marker).getProperty("models", var()).getProperty(Identifier(model), var());
    fileName = installed.getProperty("file", "").toString();
    sha256 = installed.getProperty("sha256", "").toString().toLowerCase();
    return fileName.isNotEmpty() && File::createLegalFileName(fileName) == fileName && isSha256(sha256);
}

bool NativeStemSeparator::pythonCanImportDemucs(const String& pythonPath, String* output) const {
    if (! isAllowedPythonExecutable(pythonPath)) return false;
    StringArray arguments { pythonPath.trim(), "-c",
        "import sys, demucs, torch, torchaudio; from torchcodec.decoders import AudioDecoder; print(sys.executable)" };
    String text;
    if (! runBoundedProbe(arguments, 15000, text)) {
        if (output != nullptr) *output = "Could not start Python: " + pythonPath;
        return false;
    }
    if (output != nullptr) *output = compactProcessOutput(text, 500);
    return true;
}

String NativeStemSeparator::resolveDemucsPython(const String& requestedPython) const {
    StringArray candidates;
    const auto requested = requestedPython.trim();
    if (requested.isNotEmpty()) candidates.add(requested);

#if JUCE_MAC
    candidates.add("/Library/Frameworks/Python.framework/Versions/3.11/bin/python3");
    candidates.add("/opt/homebrew/bin/python3");
    candidates.add("/usr/local/bin/python3");
    candidates.add("/usr/bin/python3");
#elif JUCE_WINDOWS
    candidates.add("python");
    candidates.add("py");
#else
    candidates.add("python3");
    candidates.add("/usr/bin/python3");
    candidates.add("/usr/local/bin/python3");
#endif

    StringArray checked;
    for (const auto& candidate : candidates) {
        if (candidate.trim().isEmpty() || checked.contains(candidate)) continue;
        checked.add(candidate);
        if (pythonCanImportDemucs(candidate)) return candidate;
    }
    return {};
}

bool NativeStemSeparator::pythonCanImportAudioSeparator(const String& pythonPath, String* output) const {
    if (! isAllowedPythonExecutable(pythonPath)) return false;
    StringArray arguments { pythonPath.trim(), "-c",
        "import sys; from audio_separator.separator import Separator; print(sys.executable)" };
    String text;
    if (! runBoundedProbe(arguments, 15000, text)) {
        if (output != nullptr) *output = "Could not start Python: " + pythonPath;
        return false;
    }
    if (output != nullptr) *output = compactProcessOutput(text, 500);
    return true;
}

String NativeStemSeparator::resolveMdxPython(const String& requestedPython) const {
    StringArray candidates;
    const auto requested = requestedPython.trim();
    if (requested.isNotEmpty()) candidates.add(requested);

#if JUCE_MAC
    candidates.add("/Library/Frameworks/Python.framework/Versions/3.11/bin/python3");
    candidates.add("/opt/homebrew/bin/python3");
    candidates.add("/usr/local/bin/python3");
    candidates.add("/usr/bin/python3");
#elif JUCE_WINDOWS
    candidates.add("python");
    candidates.add("py");
#else
    candidates.add("python3");
    candidates.add("/usr/bin/python3");
    candidates.add("/usr/local/bin/python3");
#endif

    StringArray checked;
    for (const auto& candidate : candidates) {
        if (candidate.trim().isEmpty() || checked.contains(candidate)) continue;
        checked.add(candidate);
        if (pythonCanImportAudioSeparator(candidate)) return candidate;
    }
    return {};
}

File NativeStemSeparator::getMdxModelsDir() const {
    return getDefaultAssetsRoot().getChildFile("Models").getChildFile("mdx");
}

var NativeStemSeparator::listMdxModels() const {
    const auto dir = getMdxModelsDir();
    const auto demucsDir = getDefaultAssetsRoot().getChildFile("Models").getChildFile("demucs");
    dir.createDirectory();
    demucsDir.createDirectory();
    Array<var> models;
    Array<var> demucsModels;
    Array<File> files;
    dir.findChildFiles(files, File::findFiles, false);
    for (const auto& file : files) {
        const auto ext = file.getFileExtension().toLowerCase();
        if (ext != ".onnx") continue;
        const auto sha256 = strukture::helpers::NativeHelperJobService::sha256File(file);
        if (sha256.length() != 64) continue;
        models.add(var(makeObj({
            {"filename", file.getFileName()},
            {"path", file.getFullPathName()},
            {"sizeBytes", file.getSize()},
            {"sha256", sha256},
            {"reviewRequired", true}
        }).get()));
    }
    files.clear();
    demucsDir.findChildFiles(files, File::findFiles, false);
    for (const auto& file : files) {
        if (! file.hasFileExtension("th") || localDemucsModelKey(file.getFileName()).isEmpty()) continue;
        const auto sha256 = strukture::helpers::NativeHelperJobService::sha256File(file);
        if (! localDemucsModelChecksumMatches(file.getFileName(), sha256)) continue;
        demucsModels.add(var(makeObj({
            {"filename", file.getFileName()},
            {"path", file.getFullPathName()},
            {"sizeBytes", file.getSize()},
            {"sha256", sha256},
            {"reviewRequired", true}
        }).get()));
    }
    return var(makeObj({
        {"ok", true},
        {"modelsDir", dir.getFullPathName()},
        {"models", var(models)},
        {"demucsModelsDir", demucsDir.getFullPathName()},
        {"demucsModels", var(demucsModels)}
    }).get());
}

String NativeStemSeparator::resolvePythonCertFile(const String& pythonPath) const {
    if (! isAllowedPythonExecutable(pythonPath)) return {};
    StringArray arguments { pythonPath.trim(), "-c", "import certifi; print(certifi.where())" };
    String text;
    if (! runBoundedProbe(arguments, 10000, text)) return {};
    text = text.trim();
    const auto lines = StringArray::fromLines(text);
    if (lines.isEmpty()) return {};
    const auto firstLine = lines[0].trim();
    return File(firstLine).existsAsFile() ? firstLine : String();
}

void NativeStemSeparator::readProcessLines(ChildProcess& process,
                                           const std::function<void()>& onOutput,
                                           const std::function<void(const String&)>& onLine) {
    // One byte at a time: readProcessOutput comes back only when all it was asked for is there, so with a larger buffer
    // the progress came late, and in pieces cut in the middle of a line (or of a character).
    std::string line;
    const auto pass = [&line, &onLine] {
        if (! line.empty()) onLine(String::fromUTF8(line.data(), static_cast<int>(line.size())));
        line.clear();
    };
    char byte = 0;
    while (process.readProcessOutput(&byte, 1) > 0) {
        onOutput();
        line.push_back(byte);
        if (byte == '\n' || byte == '\r' || line.size() >= 8192) pass();   // (a progress bar ends its line with \r)
    }
    pass();
}

double NativeStemSeparator::progressFromProcessOutput(const String& output, double fallbackProgress01) {
    const auto lines = StringArray::fromLines(output.replace("\r", "\n"));
    for (int lineIndex = lines.size() - 1; lineIndex >= 0; --lineIndex) {
        const auto line = lines[lineIndex];
        const auto percentIndex = line.indexOfChar('%');
        if (percentIndex <= 0) continue;
        auto start = percentIndex - 1;
        while (start >= 0 && (CharacterFunctions::isDigit(line[start]) || line[start] == '.')) --start;
        const auto token = line.substring(start + 1, percentIndex).trim();
        if (token.isEmpty()) continue;
        const auto percent = token.getDoubleValue();
        if (percent >= 0.0 && percent <= 100.0)
            return jlimit(0.25, 0.88, 0.25 + percent * 0.0063);
    }
    return jlimit(0.25, 0.88, fallbackProgress01);
}

String NativeStemSeparator::stageFromProcessOutput(const String& output) {
    const auto lower = output.toLowerCase();
    if (lower.contains("download") || lower.contains("checkpoint")) return "model_setup";
    if (lower.contains("separat") || lower.contains("demucs") || lower.contains("mdx")) return "separating";
    if (lower.contains("writ") || lower.contains("sav")) return "writing_stems";
    if (lower.contains("load")) return "loading_model";
    return "separating";
}

String NativeStemSeparator::localDemucsModelKey(const String& filename) {
    const auto stem = File(filename).getFileNameWithoutExtension();
    const auto key = stem.substring(0, 8);
    const auto checksum = stem.substring(9);
    return stem.length() == 17 && stem[8] == '-'
        && key.containsOnly("0123456789abcdefABCDEF")
        && checksum.length() == 8
        && checksum.containsOnly("0123456789abcdefABCDEF")
        ? key
        : String();
}

bool NativeStemSeparator::localDemucsModelChecksumMatches(const String& filename,
                                                          const String& sha256) {
    if (localDemucsModelKey(filename).isEmpty()) return false;
    const auto normalizedSha = sha256.trim().toLowerCase();
    const auto checksum = File(filename).getFileNameWithoutExtension().substring(9).toLowerCase();
    return isSha256(normalizedSha) && normalizedSha.startsWith(checksum);
}

bool NativeStemSeparator::sourceIdentityMatches(const File& file,
                                                const String& expectedSha256) {
    const auto normalizedExpected = expectedSha256.trim().toLowerCase();
    return isSha256(normalizedExpected)
        && strukture::helpers::NativeHelperJobService::sha256File(file).toLowerCase() == normalizedExpected;
}

StringArray NativeStemSeparator::requiredStemKeys(const String& backend,
                                                  const String& model,
                                                  const String& twoStems) {
    if (twoStems.trim().isNotEmpty())
        return { twoStems.trim().toLowerCase(), "instrumental" };
    if (backend == "mdx")
        return { "vocals", "instrumental" };
    if (model.trim().toLowerCase().contains("6s"))
        return { "vocals", "drums", "bass", "other", "guitar", "piano" };
    return { "vocals", "drums", "bass", "other" };
}

bool NativeStemSeparator::cancellationRequested(const Job& job) const {
    return job.cancelRequested.load() || helperJobs.isCancellationRequested(job.id);
}

void NativeStemSeparator::setProgress(Job& job, const String& state, double progress01, const String& message) {
    File partialDirectory;
    {
        const ScopedLock sl(job.lock);
        job.state = state;
        job.progress01 = jlimit(0.0, 1.0, progress01);
        job.message = message;
        partialDirectory = job.workingStemsDir;
    }
    if (state == "error")
        helperJobs.failJob(job.id, message);
    else
    {
        const auto durableState = state == "queued" ? String("queued")
            : (state == "preparing" ? String("preparing")
            : (state == "complete" ? String("complete")
            : (state == "cancelled" ? String("cancelled") : String("running"))));
        helperJobs.updateStatus(job.id, durableState, progress01, message, state);
    }
    if ((state == "error" || state == "cancelled")
        && partialDirectory != File{}
        && partialDirectory.getFileName().startsWith(".partial-"))
        partialDirectory.deleteRecursively();
}

bool NativeStemSeparator::writeChannelAsMonoWav(const File& input, const File& output, int channel, String& error, int bitDepth) {
    AudioFormatManager formats;
    formats.registerBasicFormats();
    std::unique_ptr<AudioFormatReader> reader(formats.createReaderFor(input));
    if (reader == nullptr) { error = "unsupported audio format: " + input.getFileName(); return false; }
    if (reader->numChannels < 1 || reader->lengthInSamples <= 0) { error = "no audio in " + input.getFileName(); return false; }
    const int ch = jlimit(0, static_cast<int>(reader->numChannels) - 1, channel);
    output.deleteFile();
    output.getParentDirectory().createDirectory();
    std::unique_ptr<FileOutputStream> stream(output.createOutputStream());
    if (stream == nullptr || ! stream->openedOk()) { error = "cannot write " + output.getFullPathName(); return false; }
    WavAudioFormat wav;
    std::unique_ptr<AudioFormatWriter> writer(wav.createWriterFor(stream.get(), reader->sampleRate, 1, bitDepth == 16 ? 16 : 24, {}, 0));
    if (writer == nullptr) { error = "cannot create a WAV writer"; return false; }
    stream.release(); // owned by the writer now
    const int block = 1 << 16;
    AudioBuffer<float> in(static_cast<int>(reader->numChannels), block);
    AudioBuffer<float> mono(1, block);
    for (int64 pos = 0; pos < reader->lengthInSamples; pos += block) {
        const int n = static_cast<int>(jmin(static_cast<int64>(block), reader->lengthInSamples - pos));
        if (! reader->read(&in, 0, n, pos, true, true)) { error = "read failed at sample " + String(pos); return false; }
        mono.copyFrom(0, 0, in, ch, 0, n);
        if (! writer->writeFromAudioSampleBuffer(mono, 0, n)) { error = "write failed at sample " + String(pos); return false; }
    }
    writer->flush();
    return true;
}

void NativeStemSeparator::runJob(Job& job, var options) {
    try {
        if (! job.audioFile.existsAsFile()) {
            setProgress(job, "error", 1.0, "Audio file not found");
            return;
        }
        job.startedAtMs = Time::currentTimeMillis();
        job.lastOutputAtMs = job.startedAtMs;
        job.stallTimeoutMs = static_cast<int64>(jlimit(
            30.0,
            3600.0,
            static_cast<double>(options.getProperty("stallTimeoutSeconds", 600.0))) * 1000.0);
        job.deadlineAtMs = job.startedAtMs + static_cast<int64>(jlimit(
            5.0,
            24.0 * 60.0,
            static_cast<double>(options.getProperty("deadlineMinutes", 360.0))) * 60.0 * 1000.0);
        const String requestedOutputPath = options.getProperty("outputDir", "").toString().trim();
        const File requestedOutputDir = requestedOutputPath.isNotEmpty()
            ? File(requestedOutputPath)
            : File();
        const bool hasExplicitOutputDir = requestedOutputPath.isNotEmpty() && File::isAbsolutePath(requestedOutputPath);
        // The song library passes trackDir = Songs\<slug> and outputDir = Songs\<slug>\Stems so the
        // source copy and manifests land in the song's own folder instead of "<slug>_strukture".
        const String requestedTrackPath = options.getProperty("trackDir", "").toString().trim();
        const bool hasExplicitTrackDir = requestedTrackPath.isNotEmpty() && File::isAbsolutePath(requestedTrackPath);

        setProgress(job, "preparing", 0.05, hasExplicitOutputDir ? "Preparing selected stem folder..." : "Preparing project asset folders...");
        const auto trackSlug = safeName(job.trackId + "_" + job.audioFile.getFileNameWithoutExtension());
        if (hasExplicitOutputDir) {
            job.trackDir = hasExplicitTrackDir
                ? File(requestedTrackPath)
                : requestedOutputDir.getParentDirectory().getChildFile(trackSlug + "_strukture");
            job.assetsDir = hasExplicitTrackDir ? job.trackDir.getParentDirectory() : requestedOutputDir.getParentDirectory();
            job.stemsDir = requestedOutputDir.getChildFile(job.id);
            job.workingStemsDir = requestedOutputDir.getChildFile(".partial-" + job.id);
        } else {
            job.assetsDir = resolveAssetsDir(job.projectFile);
            job.trackDir = job.assetsDir.getChildFile("audio").getChildFile(trackSlug);
            job.stemsDir = job.trackDir.getChildFile("stems").getChildFile(job.id);
            job.workingStemsDir = job.trackDir.getChildFile("stems").getChildFile(".partial-" + job.id);
        }
        job.sourceFile = job.trackDir.getChildFile("source")
            .getChildFile(job.id + "_original" + job.audioFile.getFileExtension());
        job.trackDir.createDirectory();
        job.sourceFile.getParentDirectory().createDirectory();
        job.stemsDir.getParentDirectory().createDirectory();
        job.workingStemsDir.deleteRecursively();
        job.workingStemsDir.createDirectory();

        if (cancellationRequested(job)) {
            setProgress(job, "cancelled", 1.0, "Cancelled");
            return;
        }

        const String requestedBackend = options.getProperty("backend", "demucs").toString().trim().toLowerCase();
        const String backend = requestedBackend == "mdx" || requestedBackend == "deformer" ? requestedBackend : String("demucs");
        const String backendLabel = backend == "mdx" ? "MDXNet" : (backend == "deformer" ? "DeFormer" : "Demucs");
        const auto sourceHashBefore = strukture::helpers::NativeHelperJobService::sha256File(job.audioFile);
        if (sourceHashBefore.isEmpty()) {
            setProgress(job, "error", 1.0, "Could not fingerprint source audio");
            return;
        }
        if (sourceHashBefore != job.requestedSourceSha256) {
            setProgress(job, "error", 1.0, "Source audio changed after the durable request was created");
            return;
        }
        setProgress(job, "preparing", 0.08, "Creating immutable source staging copy...");
        String sourceCopyError;
        const auto sourcePackaged = copyFileWithProgress(
            job.audioFile,
            job.sourceFile,
            job.cancelRequested,
            [this, &job](double progress) {
                setProgress(job, "preparing", 0.08 + progress * 0.07,
                            "Creating immutable source staging copy... " + String(roundToInt(progress * 100.0)) + "%");
            },
            sourceCopyError);
        if (! sourcePackaged || cancellationRequested(job)) {
            setProgress(job, cancellationRequested(job) ? "cancelled" : "error", 1.0,
                        cancellationRequested(job) ? "Cancelled" : "Source staging failed: " + sourceCopyError);
            return;
        }
        const auto sourceHashAfter = strukture::helpers::NativeHelperJobService::sha256File(job.sourceFile);
        if (sourceHashAfter != sourceHashBefore || sourceHashAfter != job.requestedSourceSha256) {
            job.sourceFile.deleteFile();
            setProgress(job, "error", 1.0, "Source audio changed while the immutable staging copy was created");
            return;
        }
        setProgress(job, "preparing", 0.15, "Using SHA-bound source copy for " + backendLabel + " input...");
        File separationInputFile = job.sourceFile;
        // A song that plays one channel only (timecode on the other side) is separated from that channel alone:
        // Demucs would otherwise hear the LTC square wave and smear it into every stem.
        const String channelChoice = options.getProperty("channel", "").toString().trim().toLowerCase();
        if (channelChoice == "left" || channelChoice == "right") {
            setProgress(job, "preparing", 0.16, "Extracting the " + channelChoice + " channel for " + backendLabel + "...");
            const File channelFile = job.sourceFile.getSiblingFile(job.id + "_" + channelChoice + ".wav");
            String channelError;
            if (! writeChannelAsMonoWav(job.sourceFile, channelFile, channelChoice == "right" ? 1 : 0, channelError)) {
                setProgress(job, "error", 1.0, "Channel extraction failed: " + channelError);
                return;
            }
            separationInputFile = channelFile;
        }

        const String model = options.getProperty("model", "htdemucs").toString();
        const String twoStems = backend == "deformer" ? String() : options.getProperty("twoStems", "").toString();
        String modelFilename = options.getProperty("modelFilename", "").toString().trim();
        String expectedModelSha256 = options.getProperty("modelSha256", "").toString().trim().toLowerCase();
        // DeFormer: WebBridge names the two, beside the stem engine and in the app's Helpers
        const File deformerHome(options.getProperty("deformerHome", "").toString());
        const File deformerScript(options.getProperty("deformerScript", "").toString());
        const bool allowModelDownload = static_cast<bool>(options.getProperty("allowModelDownload", false));
        const auto mdxModelsDir = getMdxModelsDir();
        const auto demucsModelsDir = getDefaultAssetsRoot().getChildFile("Models").getChildFile("demucs");
        File pinnedModelFile;
        File executedModelFile;
        File localDemucsRepo;
        ScopedModelRepoCleanup modelRepoCleanup;
        auto demucsModelArgument = model;
        if (backend == "mdx") {
            mdxModelsDir.createDirectory();
            const File candidate = mdxModelsDir.getChildFile(modelFilename);
            if (modelFilename.isEmpty()
                || File(modelFilename).getFileName() != modelFilename
                || ! modelFilename.endsWithIgnoreCase(".onnx")
                || candidate.getParentDirectory() != mdxModelsDir
                || ! candidate.existsAsFile()) {
                setProgress(job, "error", 1.0,
                            "Select a direct .onnx model from " + mdxModelsDir.getFullPathName());
                return;
            }
            if (! isSha256(expectedModelSha256)
                || strukture::helpers::NativeHelperJobService::sha256File(candidate).toLowerCase() != expectedModelSha256) {
                setProgress(job, "error", 1.0, "MDX model SHA-256 does not match the reviewed selection");
                return;
            }
            pinnedModelFile = candidate;
            executedModelFile = candidate;
        } else if (backend == "deformer") {
            if (deformerModel(deformerHome, model, modelFilename, expectedModelSha256))
                executedModelFile = deformerHome.getChildFile(modelFilename);
            if (! deformerScript.existsAsFile() || ! executedModelFile.existsAsFile()) {
                setProgress(job, "error", 1.0, "DeFormer is not installed. Settings > MODELS > INSTALL DEFORMER");
                return;
            }
            setProgress(job, "preparing", 0.17, "Checking the DeFormer model...");
            if (strukture::helpers::NativeHelperJobService::sha256File(executedModelFile).toLowerCase() != expectedModelSha256) {
                setProgress(job, "error", 1.0, "The DeFormer model is damaged. Settings > MODELS > REINSTALL DEFORMER");
                return;
            }
        } else if (! allowModelDownload) {
            demucsModelsDir.createDirectory();
            const File candidate = demucsModelsDir.getChildFile(modelFilename);
            if (modelFilename.isEmpty()
                || File(modelFilename).getFileName() != modelFilename
                || ! modelFilename.endsWithIgnoreCase(".th")
                || candidate.getParentDirectory() != demucsModelsDir
                || ! candidate.existsAsFile()) {
                setProgress(job, "error", 1.0,
                            "A pinned local Demucs .th model is required in " + demucsModelsDir.getFullPathName()
                            + "; automatic model download is disabled by default");
                return;
            }
            const auto candidateSha256 = strukture::helpers::NativeHelperJobService::sha256File(candidate).toLowerCase();
            if (! isSha256(expectedModelSha256)
                || candidateSha256 != expectedModelSha256
                || ! localDemucsModelChecksumMatches(modelFilename, candidateSha256)) {
                setProgress(job, "error", 1.0,
                            "Demucs model filename checksum or SHA-256 does not match the reviewed selection");
                return;
            }
            pinnedModelFile = candidate;
            demucsModelArgument = localDemucsModelKey(modelFilename);
            if (demucsModelArgument.isEmpty()) {
                setProgress(job, "error", 1.0, "Pinned Demucs filename does not contain a safe local model signature");
                return;
            }
        }
        const String pythonPath = options.getProperty("pythonPath",
#if JUCE_WINDOWS
                                                      "python"
#else
                                                      "python3"
#endif
                                                      ).toString();
        String probeOutput;
        const auto resolvedPython = backend == "mdx" ? resolveMdxPython(pythonPath) : resolveDemucsPython(pythonPath);
        if (resolvedPython.isEmpty()) {
            if (backend == "mdx")
                pythonCanImportAudioSeparator(pythonPath, &probeOutput);
            else
                pythonCanImportDemucs(pythonPath, &probeOutput);
            {
                const ScopedLock sl(job.lock);
                job.processOutput = probeOutput;
            }
            setProgress(job, "error", 1.0,
                        backend == "mdx"
                            ? "MDXNet (audio-separator) is not available to the app. Install with: python3 -m pip install -U \"audio-separator[cpu]\""
                            : (backend == "deformer" ? "The stem engine DeFormer runs in is not available. Settings > MODELS > INSTALL STEM ENGINE"
                                                     : "Demucs is not available to the app. Install with: python3 -m pip install -U demucs"));
            return;
        }

        if (backend == "demucs" && ! allowModelDownload) {
            modelRepoCleanup.directory = helperJobs.getJobDirectory(job.id).getChildFile("model-repo");
            modelRepoCleanup.directory.deleteRecursively();
            if (! modelRepoCleanup.directory.createDirectory()) {
                setProgress(job, "error", 1.0, "Could not create the job-private Demucs model repository");
                return;
            }
            executedModelFile = modelRepoCleanup.directory.getChildFile(pinnedModelFile.getFileName());
            String modelCopyError;
            if (! copyFileWithProgress(
                    pinnedModelFile,
                    executedModelFile,
                    job.cancelRequested,
                    [this, &job](double progress) {
                        setProgress(job, "preparing", 0.16 + progress * 0.04,
                                    "Staging pinned Demucs model... " + String(roundToInt(progress * 100.0)) + "%");
                    },
                    modelCopyError)
                || cancellationRequested(job)
                || strukture::helpers::NativeHelperJobService::sha256File(executedModelFile).toLowerCase() != expectedModelSha256) {
                setProgress(job,
                            cancellationRequested(job) ? "cancelled" : "error",
                            1.0,
                            cancellationRequested(job) ? "Cancelled" : "Pinned Demucs model staging failed: " + modelCopyError);
                return;
            }
            localDemucsRepo = modelRepoCleanup.directory;
        }

        const auto demucsCacheDir = File::getSpecialLocation(File::userHomeDirectory)
            .getChildFile("Library")
            .getChildFile("Caches")
            .getChildFile("StruKture")
            .getChildFile("DemucsCache");
        demucsCacheDir.createDirectory();
        const auto certFile = resolvePythonCertFile(resolvedPython);
        // GPU STEMS [0.52.2]: the device the engine check named ("cuda" on an NVIDIA GPU that passed the installer's
        // test separation, "mps" on Apple silicon, "cpu"); none leaves Demucs to choose. A GPU run that fails is run
        // again on the CPU (not DeFormer's), and the manifests say which device made the stems.
        String device = backend == "mdx" ? String() : options.getProperty("device", "").toString().trim().toLowerCase();
        if (! isDemucsDevice(device)) device = {};
        if (backend == "deformer" && device != "cuda") {   // a CPU takes hours for one song
            setProgress(job, "error", 1.0, "DeFormer needs an NVIDIA GPU. Settings > MODELS > Stems made by > Demucs works without one");
            return;
        }
        String gpuFailure;
        const auto argumentsFor = [&](const String& onDevice) {
            if (backend == "deformer")
                return buildDeformerArguments(resolvedPython, deformerScript, deformerHome, model, separationInputFile, job.workingStemsDir);
            return backend == "mdx"
                ? buildMdxArguments(resolvedPython, separationInputFile, job.workingStemsDir, mdxModelsDir, modelFilename)
                : buildArguments(resolvedPython, separationInputFile, job.workingStemsDir, demucsCacheDir, certFile, demucsModelArgument, twoStems, localDemucsRepo, onDevice);
        };
        const auto commandFor = [&](const String& onDevice) {
            if (backend == "deformer") {
                auto printable = argumentsFor(onDevice);
                for (auto& arg : printable) if (arg.containsChar(' ')) arg = quote(arg);
                return printable.joinIntoString(" ");
            }
            return backend == "mdx"
                ? buildMdxCommand(resolvedPython, separationInputFile, job.workingStemsDir, mdxModelsDir, modelFilename)
                : buildCommand(resolvedPython, separationInputFile, job.workingStemsDir, demucsCacheDir, certFile, demucsModelArgument, twoStems, localDemucsRepo, onDevice);
        };
        auto command = commandFor(device);

        struct SeparatorRun {
            bool started = false;
            bool deadlineExceeded = false;
            bool stalled = false;
            int exitCode = 0;
            String output;
        };
        const auto runSeparator = [this, &job, &backendLabel](const StringArray& args) {
            SeparatorRun run;
            {
                const ScopedLock sl(job.lock);
                job.process = std::make_unique<ChildProcess>();
                run.started = job.process->start(args, ChildProcess::wantStdOut | ChildProcess::wantStdErr);
                if (! run.started)
                    job.process.reset();
            }
            if (! run.started) return run;
            job.lastOutputAtMs.store(Time::currentTimeMillis());

            ChildProcess* processForReader = nullptr;
            {
                const ScopedLock sl(job.lock);
                processForReader = job.process.get();
            }
            String& processOutput = run.output;
            std::thread outputReader([this, &job, processForReader, &processOutput] {
                double progress = 0.25;
                if (processForReader == nullptr) return;
                readProcessLines(*processForReader, [&job] { job.lastOutputAtMs.store(Time::currentTimeMillis()); },
                                 [this, &job, &processOutput, &progress](const String& line) {
                    processOutput << line;
                    if (processOutput.length() > 65536)
                        processOutput = processOutput.substring(processOutput.length() - 65536);
                    const auto detail = line.trim();
                    if (detail.isEmpty()) return;
                    progress = progressFromProcessOutput(detail, progress);
                    setProgress(job, stageFromProcessOutput(detail), progress, compactProcessOutput(detail, 240));
                    const ScopedLock sl(job.lock);
                    job.processOutput = compactProcessOutput(processOutput);
                });
            });

            while (! cancellationRequested(job)) {
                bool running = false;
                {
                    const ScopedLock sl(job.lock);
                    if (job.process != nullptr)
                        running = job.process->isRunning();
                }
                if (! running) break;
                const auto nowMs = Time::currentTimeMillis();
                if (nowMs > job.deadlineAtMs) {
                    run.deadlineExceeded = true;
                    {
                        const ScopedLock sl(job.lock);
                        if (job.process) job.process->kill();
                    }
                    break;
                }
                if (nowMs - job.lastOutputAtMs.load() > job.stallTimeoutMs) {
                    run.stalled = true;
                    {
                        const ScopedLock sl(job.lock);
                        if (job.process) job.process->kill();
                    }
                    break;
                }
                Thread::sleep(100);
            }

            if (cancellationRequested(job)) {
                const ScopedLock sl(job.lock);
                if (job.process) job.process->kill();
            }
            if (outputReader.joinable()) outputReader.join();

            {
                const ScopedLock sl(job.lock);
                if (job.process) {
                    job.processOutput = compactProcessOutput(processOutput);
                    run.exitCode = static_cast<int>(job.process->getExitCode());
                }
                job.process.reset();
            }
            return run;
        };

        setProgress(job, "separating", 0.25, "Launching local " + backendLabel + deviceLabel(device) + " with " + resolvedPython + "...");
        auto run = runSeparator(argumentsFor(device));
        // the run is over and this computer is still up: the file that says a DeFormer run took it down goes, unless the
        // run was refused over it (exit 8). A run that was cancelled or stalled was killed and could not remove it.
        if (backend == "deformer" && run.exitCode != 8) deformerHome.getChildFile("gpu-run.json").deleteFile();
        // a crash can read as exit 0 (a signal-killed child on macOS): a run that wrote no stems failed too
        const auto wroteStems = [&job] {
            Array<File> written;
            job.workingStemsDir.findChildFiles(written, File::findFiles, true, "*.wav");
            return ! written.isEmpty();
        };
        if (backend != "deformer" && run.started && (device == "cuda" || device == "mps") && (run.exitCode != 0 || ! wroteStems())
            && ! cancellationRequested(job) && ! run.deadlineExceeded && ! run.stalled) {
            gpuFailure = run.exitCode != 0 ? compactProcessOutput(run.output, 240)
                                           : "ended without writing stems: " + compactProcessOutput(run.output, 200);
            device = "cpu";
            job.workingStemsDir.deleteRecursively();
            job.workingStemsDir.createDirectory();
            command = commandFor(device);
            setProgress(job, "separating", 0.25, backendLabel + " failed on the GPU - separating on the CPU instead...");
            run = runSeparator(argumentsFor(device));
        }
        if (! run.started) {
            setProgress(job, "error", 1.0, "Could not start " + backendLabel + ". Check the Python path.");
            return;
        }
        const String processOutput = run.output;
        const int exitCode = run.exitCode;

        if (cancellationRequested(job)) {
            setProgress(job, "cancelled", 1.0, "Cancelled");
            return;
        }
        if (run.deadlineExceeded) {
            setProgress(job, "error", 1.0, backendLabel + " exceeded the configured job deadline");
            return;
        }
        if (run.stalled) {
            setProgress(job, "error", 1.0, backendLabel + " produced no output before the stall timeout");
            return;
        }

        if (exitCode != 0) {
            const auto tail = compactProcessOutput(processOutput, 420);
            const String installHint = backend == "mdx"
                ? ". Install with: python3 -m pip install -U \"audio-separator[cpu]\""
                : (backend == "deformer" ? ". Settings > MODELS > REINSTALL DEFORMER"
                                         : ". Install with: python3 -m pip install -U demucs");
            setProgress(job, "error", 1.0,
                        backendLabel + " exited with code " + String(exitCode) +
                        (tail.isNotEmpty() ? ": " + tail : installHint));
            return;
        }

        if (! sourceIdentityMatches(job.sourceFile, job.requestedSourceSha256)) {
            job.sourceFile.deleteFile();
            setProgress(job, "error", 1.0,
                        "SHA-bound staged source changed during stem separation");
            return;
        }

        if (cancellationRequested(job) || Time::currentTimeMillis() > job.deadlineAtMs) {
            job.workingStemsDir.deleteRecursively();
            setProgress(job,
                        cancellationRequested(job) ? "cancelled" : "error",
                        1.0,
                        cancellationRequested(job) ? "Cancelled" : backendLabel + " exceeded its deadline before output promotion");
            return;
        }

        const auto requiredStems = requiredStemKeys(backend, model, twoStems);
        setProgress(job, "validating", 0.89, "Normalizing job-private stem audio to the staged source format...");
        const auto normalization = strukture::stems::StemArtifactPostprocessor::normalizeSeparatedOutputs(
            job.sourceFile,
            job.workingStemsDir,
            requiredStems,
            [this, &job] {
                return cancellationRequested(job) || Time::currentTimeMillis() > job.deadlineAtMs;
            });
        if (! normalization.ok) {
            const auto cancelled = cancellationRequested(job);
            const auto expired = Time::currentTimeMillis() > job.deadlineAtMs;
            setProgress(job,
                        cancelled ? "cancelled" : "error",
                        1.0,
                        cancelled ? "Cancelled" : (expired ? backendLabel + " exceeded its deadline during stem normalization"
                                                        : normalization.error));
            return;
        }
        const auto normalizationProvenance = var(makeObj({
            {"applied", normalization.normalizedFileCount > 0},
            {"normalizedFileCount", normalization.normalizedFileCount},
            {"targetSampleRate", normalization.targetSampleRate},
            {"targetChannels", normalization.targetChannels},
            {"targetLengthSamples", normalization.targetLengthSamples}
        }).get());

        if (! sourceIdentityMatches(job.sourceFile, job.requestedSourceSha256)) {
            job.sourceFile.deleteFile();
            setProgress(job, "error", 1.0,
                        "SHA-bound staged source changed during stem normalization");
            return;
        }
        if (cancellationRequested(job) || Time::currentTimeMillis() > job.deadlineAtMs) {
            setProgress(job,
                        cancellationRequested(job) ? "cancelled" : "error",
                        1.0,
                        cancellationRequested(job) ? "Cancelled" : backendLabel + " exceeded its deadline before output promotion");
            return;
        }

        setProgress(job, "validating", 0.91, "Promoting normalized job-private stem outputs...");
        if (job.stemsDir.exists()) {
            setProgress(job, "error", 1.0,
                        "Refusing to replace an existing final stem directory for this job");
            return;
        }
        job.stemsDir.getParentDirectory().createDirectory();
        if (! job.workingStemsDir.moveFileTo(job.stemsDir)) {
            setProgress(job, "error", 1.0, "Could not atomically promote generated stems");
            return;
        }
        job.workingStemsDir = juce::File{};

        setProgress(job, "validating", 0.92, "Validating stem audio, hashes, duration, and required outputs...");
        const auto selectedModel = backend == "mdx" ? modelFilename : model;
        const auto selectedModelFile = executedModelFile;
        const auto modelSha256 = selectedModelFile.existsAsFile()
            ? strukture::helpers::NativeHelperJobService::sha256File(selectedModelFile)
            : String();
        const auto modelIdentityVerified = selectedModelFile.existsAsFile()
            && modelSha256.toLowerCase() == expectedModelSha256;
        if (selectedModelFile.existsAsFile() && ! modelIdentityVerified) {
            job.stemsDir.deleteRecursively();
            setProgress(job, "error", 1.0, backendLabel + " model changed during separation");
            return;
        }
        auto postprocess = strukture::stems::StemArtifactPostprocessor::process(
            job.sourceFile,
            job.stemsDir,
            job.trackDir,
            job.assetsDir,
            job.id,
            job.trackId,
            backendLabel,
            selectedModel,
            requiredStems,
            modelSha256,
            modelIdentityVerified,
            "unverified",
            [this, &job] {
                return cancellationRequested(job) || Time::currentTimeMillis() > job.deadlineAtMs;
            });
        const auto removePostprocessOutputs = [&postprocess] {
            for (const auto& output : postprocess.outputFiles)
                if (output.existsAsFile()) output.deleteFile();
        };
        if (! postprocess.ok) {
            removePostprocessOutputs();
            job.stemsDir.deleteRecursively();
            const auto cancelled = cancellationRequested(job);
            const auto expired = Time::currentTimeMillis() > job.deadlineAtMs;
            setProgress(job,
                        cancelled ? "cancelled" : "error",
                        1.0,
                        cancelled ? "Cancelled" : (expired ? backendLabel + " exceeded its deadline during stem validation" : postprocess.error));
            return;
        }

        if (cancellationRequested(job) || Time::currentTimeMillis() > job.deadlineAtMs) {
            removePostprocessOutputs();
            job.stemsDir.deleteRecursively();
            setProgress(job,
                        cancellationRequested(job) ? "cancelled" : "error",
                        1.0,
                        cancellationRequested(job) ? "Cancelled" : backendLabel + " exceeded its deadline after stem validation");
            return;
        }

        if (! sourceIdentityMatches(job.sourceFile, job.requestedSourceSha256)) {
            removePostprocessOutputs();
            job.stemsDir.deleteRecursively();
            job.sourceFile.deleteFile();
            setProgress(job, "error", 1.0,
                        "SHA-bound staged source changed during stem artifact validation");
            return;
        }

        setProgress(job, "indexing", 0.96, "Indexing validated stems and waveform caches...");
        auto files = fileArrayForStems(job.stemsDir, job.assetsDir, job.id);
        if (files.isEmpty()) {
            setProgress(job, "error", 1.0, "No stem files were generated");
            return;
        }

        auto metadata = makeObj({
            {"schema", "strukture.stem_track_index.v1"},
            {"jobId", job.id},
            {"trackId", job.trackId},
            {"originalPath", job.audioFile.getFullPathName()},
            {"sourcePath", job.sourceFile.getFullPathName()},
            {"sourceRelativePath", relativePathFrom(job.sourceFile, job.assetsDir)},
            {"sourcePackaged", true},
            {"sourceSha256", strukture::helpers::NativeHelperJobService::sha256File(job.sourceFile)},
            {"stemsDir", job.stemsDir.getFullPathName()},
            {"stemsRelativeDir", relativePathFrom(job.stemsDir, job.assetsDir)},
            {"backend", backendLabel},
            {"model", selectedModel},
            {"channel", channelChoice == "left" || channelChoice == "right" ? channelChoice : String()},
            {"modelFilename", modelFilename},
            {"modelExecutionName", backend == "mdx" ? modelFilename : demucsModelArgument},
            {"modelSha256", modelSha256},
            {"modelIdentityVerified", modelIdentityVerified},
            {"engineVersion", "unverified"},
            {"twoStems", twoStems},
            {"device", device.isNotEmpty() ? device : String("auto")},
            {"gpuFailure", gpuFailure},
            {"python", resolvedPython},
            {"modelCacheDir", demucsCacheDir.getFullPathName()},
            {"certFile", certFile},
            {"command", command},
            {"output", compactProcessOutput(processOutput)},
            {"status", "complete"},
            {"normalization", normalizationProvenance},
            {"stems", var(files)},
            {"manifestPath", postprocess.manifestFile.getFullPathName()},
            {"manifestSha256", strukture::helpers::NativeHelperJobService::sha256File(postprocess.manifestFile)},
            {"manifest", postprocess.manifest}
        });
        const auto trackIndex = job.trackDir.getChildFile("manifests").getChildFile(job.id + ".track.json");
        if (strukture::fs::replaceFileWithText(trackIndex, JSON::toString(var(metadata.get()), true) + "\n").failed()) {
            setProgress(job, "error", 1.0, "Could not write atomic stem track index");
            return;
        }
        const auto sourceChangedBeforeCompletion = ! sourceIdentityMatches(
            job.sourceFile, job.requestedSourceSha256);
        if (cancellationRequested(job)
            || Time::currentTimeMillis() > job.deadlineAtMs
            || sourceChangedBeforeCompletion) {
            trackIndex.deleteFile();
            removePostprocessOutputs();
            job.stemsDir.deleteRecursively();
            job.sourceFile.deleteFile();
            setProgress(job,
                         cancellationRequested(job) ? "cancelled" : "error",
                         1.0,
                         cancellationRequested(job) ? "Cancelled"
                             : (sourceChangedBeforeCompletion
                                    ? "SHA-bound staged source changed before durable result promotion"
                                    : backendLabel + " exceeded its deadline before result promotion"));
            return;
        }
        postprocess.outputFiles.add(trackIndex);
        postprocess.outputFiles.add(job.sourceFile);

        var typedResult;
        {
            const ScopedLock sl(job.lock);
            typedResult = var(makeObj({
                {"schema", "strukture.stem_separation_result.v1"},
                {"jobId", job.id},
                {"trackId", job.trackId},
                {"assetsDir", job.assetsDir.getFullPathName()},
                {"trackDir", job.trackDir.getFullPathName()},
                {"sourcePath", job.sourceFile.getFullPathName()},
                {"sourcePackaged", true},
                {"sourceSha256", strukture::helpers::NativeHelperJobService::sha256File(job.sourceFile)},
                {"stemsDir", job.stemsDir.getFullPathName()},
                {"backend", backendLabel},
                {"model", selectedModel},
                {"modelFilename", modelFilename},
                {"modelExecutionName", backend == "mdx" ? modelFilename : demucsModelArgument},
                {"modelSha256", modelSha256},
                {"modelIdentityVerified", modelIdentityVerified},
                {"engineVersion", "unverified"},
                {"twoStems", twoStems},
                {"device", device.isNotEmpty() ? device : String("auto")},
                {"gpuFailure", gpuFailure},
                {"python", resolvedPython},
                {"modelCacheDir", demucsCacheDir.getFullPathName()},
                {"certFile", certFile},
                {"output", compactProcessOutput(processOutput)},
                {"normalization", normalizationProvenance},
                {"stems", var(files)},
                {"manifestPath", postprocess.manifestFile.getFullPathName()},
                {"manifestSha256", strukture::helpers::NativeHelperJobService::sha256File(postprocess.manifestFile)},
                {"manifest", postprocess.manifest}
            }).get());
            job.result = typedResult;
        }
        if (! helperJobs.completeJob(job.id, typedResult, postprocess.outputFiles)) {
            const auto cancelled = cancellationRequested(job);
            const auto expired = Time::currentTimeMillis() > job.deadlineAtMs;
            if (cancelled || expired) {
                removePostprocessOutputs();
                job.stemsDir.deleteRecursively();
                job.sourceFile.deleteFile();
            }
            setProgress(job,
                        cancelled ? "cancelled" : "error",
                        1.0,
                        cancelled ? "Cancelled" : (expired ? backendLabel + " exceeded its deadline before durable completion"
                                                          : "Could not finalize durable stem job result"));
            return;
        }
        setProgress(job, "complete", 1.0, backendLabel + " stem separation complete");
    } catch (const std::exception& e) {
        setProgress(job, "error", 1.0, e.what());
    } catch (...) {
        setProgress(job, "error", 1.0, "Stem separation failed");
    }
}
