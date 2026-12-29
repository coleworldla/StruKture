#include "LightActExportService.h"

namespace strukture::lightact {

using juce::Array;
using juce::ChildProcess;
using juce::DynamicObject;
using juce::File;
using juce::JSON;
using juce::ScopedLock;
using juce::String;
using juce::StringArray;
using juce::Time;
using juce::var;

namespace {
    var object(std::initializer_list<std::pair<juce::Identifier, var>> props) {
        DynamicObject::Ptr o = new DynamicObject();
        for (const auto& p : props) o->setProperty(p.first, p.second);
        return var(o.get());
    }

    var fail(const String& error) { return object({ { "ok", false }, { "error", error } }); }

    constexpr int64_t kJobDeadlineMs = 30 * 60 * 1000LL;        // a dense export takes seconds; this is a hang guard
    constexpr int kMaxOutputChars = 40000;
    constexpr int kMaxFileNameChars = 96;
}

LightActExportService::LightActExportService()
    : root(File::getSpecialLocation(File::tempDirectory).getChildFile("StruKture").getChildFile("lightact")) {}

LightActExportService::~LightActExportService() {
    const ScopedLock lock(jobsLock);
    for (auto* job : jobs) {
        job->cancelRequested = true;
        {
            const ScopedLock jobLock(job->lock);
            if (job->process != nullptr) job->process->kill();
        }
        if (job->worker.joinable()) job->worker.join();
    }
}

bool LightActExportService::isSafeJobId(const String& jobId) {
    return jobId.length() >= 8 && jobId.length() <= 64
        && jobId.containsOnly("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_-")
        && ! jobId.startsWithChar('-') && ! jobId.startsWithChar('_');
}

bool LightActExportService::isAllowedCommand(const String& command) {
    // curve-keys [0.57.0]: KEYS FROM LIGHTACT reads a control's keys out of the saved project - never writes it
    // open-layer [0.70.0]: SEND TO OPEN LIGHTACT's layer file, written into the job folder
    return StringArray { "selftest", "catalog", "bindings", "notch-profile", "curve-keys", "validate", "export", "recover", "open-layer" }.contains(command);
}

// Same rule as the transcript helper: only something that is plainly a Python interpreter may run the fixed worker.
bool LightActExportService::isAllowedPythonCommand(const String& command) {
    if (command.trim().isEmpty()) return false;
    auto name = command.fromLastOccurrenceOf("/", false, false).fromLastOccurrenceOf("\\", false, false).toLowerCase();
    if (name.endsWith(".exe")) name = name.dropLastCharacters(4);
    if (name == "python" || name == "python3" || name == "pythonw") return true;
    if (! name.startsWith("python3.")) return false;
    return name.substring(8).isNotEmpty() && name.substring(8).containsOnly("0123456789");
}

String LightActExportService::resolvePythonCommand(const String& requested, String& error) {
    error.clear();
    auto command = requested.trim();
    if (command.isEmpty()) command = juce::SystemStats::getEnvironmentVariable("STRUKTURE_HELPER_PYTHON", {}).trim();
    if (command.isEmpty()) {
#if JUCE_WINDOWS
        command = "python";
#else
        command = "python3";
#endif
    }
    if (! isAllowedPythonCommand(command)) { error = "Only a Python interpreter may run the LightAct helper"; return {}; }
    if (command.containsAnyOf("/\\") && ! File(command).existsAsFile()) { error = "The configured Python interpreter was not found: " + command; return {}; }
    return command;
}

File LightActExportService::resolveWorkerFile() {
#if JUCE_MAC
    const auto worker = File::getSpecialLocation(File::currentApplicationFile)
                            .getChildFile("Contents/Resources/Helpers/lightact/strukture_lightact.py");
#else
    const auto worker = File::getSpecialLocation(File::currentExecutableFile).getParentDirectory()
                            .getChildFile("Helpers/lightact/strukture_lightact.py");
#endif
    return worker.existsAsFile() ? worker : File();
}

File LightActExportService::worker() const {
    return workerOverride.existsAsFile() ? workerOverride : resolveWorkerFile();
}

StringArray LightActExportService::buildArguments(const String& python, const File& worker, const File& jobDir) {
    StringArray a;
    a.add(python);
    a.add(worker.getFullPathName());
    a.add("--request");     a.add(jobDir.getChildFile("request.json").getFullPathName());
    a.add("--result");      a.add(jobDir.getChildFile("result.json").getFullPathName());
    a.add("--cancel-flag"); a.add(jobDir.getChildFile("cancel.flag").getFullPathName());
    return a;
}

var LightActExportService::resolveRequest(const var& request, const File& jobDir, String& error) {
    error.clear();
    auto* source = request.getDynamicObject();
    if (source == nullptr) { error = "The helper request must be an object"; return {}; }
    if (! isAllowedCommand(source->getProperty("command").toString())) { error = "Unknown LightAct helper command"; return {}; }
    DynamicObject::Ptr out = new DynamicObject();
    for (const auto& prop : source->getProperties()) {
        auto value = prop.value;
        if (auto* ref = value.getDynamicObject(); ref != nullptr && ref->hasProperty("$file")) {
            const auto name = ref->getProperty("$file").toString();
            // a plain file name inside the job folder - never a path
            if (name.isEmpty() || name.length() > kMaxFileNameChars || name != File::createLegalFileName(name)
                || name.containsAnyOf("/\\:") || name.startsWithChar('.')) { error = "Invalid job file reference"; return {}; }
            const auto file = jobDir.getChildFile(name);
            if (! file.existsAsFile()) { error = "The job file " + name + " has not been written"; return {}; }
            value = file.getFullPathName();
        }
        out->setProperty(prop.name, value);
    }
    return var(out.get());
}

var LightActExportService::lastProgress(const String& output) {
    auto lines = StringArray::fromLines(output);
    for (int i = lines.size(); --i >= 0;) {
        const auto line = lines[i].trim();
        if (! line.startsWithChar('{') || ! line.endsWithChar('}')) continue;
        const auto parsed = JSON::parse(line);
        if (parsed.isObject() && parsed.hasProperty("progress")) return parsed;
    }
    return {};
}

var LightActExportService::status(const String& requestedPython) const {
    String error;
    const auto worker = this->worker();
    const auto python = resolvePythonCommand(requestedPython, error);
    String reason;
    if (! worker.existsAsFile()) reason = "The LightAct helper is not installed with this build (Helpers/lightact)";
    else if (python.isEmpty()) reason = error;
    return object({ { "ok", true }, { "available", reason.isEmpty() }, { "workerPath", worker.getFullPathName() },
                    { "python", python }, { "reason", reason } });
}

LightActExportService::Job* LightActExportService::findJob(const String& jobId) const {
    const ScopedLock lock(jobsLock);
    for (auto* job : jobs) if (job->id == jobId) return job;
    return nullptr;
}

void LightActExportService::pruneFinishedJobs() {
    Array<Job*> done;
    {
        const ScopedLock lock(jobsLock);
        // oldest first: the most recent results stay readable. A job that was created and never started is scratch after an hour.
        const auto now = Time::currentTimeMillis();
        for (int i = 0; i < jobs.size() && jobs.size() > 8;) {
            auto* job = jobs[i];
            const bool abandoned = ! job->started.load() && now - job->createdAtMs > 60 * 60 * 1000LL;
            if (job->finished.load() || abandoned) { done.add(job); jobs.remove(i, false); } else ++i;
        }
    }
    for (auto* job : done) {
        if (job->worker.joinable()) job->worker.join();
        job->dir.deleteRecursively();                            // the job folder is scratch: the artefacts live beside the .la
        delete job;
    }
}

var LightActExportService::createJob() {
    pruneFinishedJobs();
    const auto id = Time::getCurrentTime().formatted("%Y%m%dT%H%M%S") + "_" + juce::Uuid().toString().substring(0, 8);
    auto dir = root.getChildFile(id);
    if (! dir.createDirectory().wasOk()) return fail("Could not create the job folder " + dir.getFullPathName());
    auto* job = new Job();
    job->id = id;
    job->dir = dir;
    job->createdAtMs = Time::currentTimeMillis();
    {
        const ScopedLock lock(jobsLock);
        jobs.add(job);
    }
    return object({ { "ok", true }, { "jobId", id }, { "dir", dir.getFullPathName() } });
}

var LightActExportService::start(const String& jobId, const var& request, const String& requestedPython) {
    if (! isSafeJobId(jobId)) return fail("Invalid job id");
    auto* job = findJob(jobId);
    if (job == nullptr) return fail("Unknown job");
    {
        const ScopedLock lock(job->lock);
        if (job->state != "created") return fail("This job was already started");
    }
    const auto worker = this->worker();
    if (! worker.existsAsFile()) return fail("The LightAct helper is not installed with this build (Helpers/lightact)");
    String error;
    const auto python = resolvePythonCommand(requestedPython, error);
    if (python.isEmpty()) return fail(error);
    const auto resolved = resolveRequest(request, job->dir, error);
    if (resolved.isVoid()) return fail(error);
    if (! job->dir.getChildFile("request.json").replaceWithText(JSON::toString(resolved, true)))
        return fail("Could not write the helper request");
    const auto arguments = buildArguments(python, worker, job->dir);
    {
        const ScopedLock lock(job->lock);
        job->state = "running";
        job->deadlineAtMs = Time::currentTimeMillis() + kJobDeadlineMs;
    }
    job->started = true;
    job->worker = std::thread([this, job, arguments] { run(*job, arguments); });
    return object({ { "ok", true }, { "jobId", jobId } });
}

void LightActExportService::run(Job& job, const StringArray& arguments) {
    const auto finish = [&job](const String& state, const String& failure, int exitCode) {
        const ScopedLock lock(job.lock);
        job.state = state;
        job.failure = failure;
        job.exitCode = exitCode;
        job.process.reset();
        job.finished = true;
    };
    bool started = false;
    {
        const ScopedLock lock(job.lock);
        job.process = std::make_unique<ChildProcess>();
        started = job.process->start(arguments, ChildProcess::wantStdOut | ChildProcess::wantStdErr);
    }
    if (! started) { finish("failed", "Could not start Python (" + arguments[0] + "). Install Python 3.9 or newer, or install the stem engine, whose interpreter is used when present.", -1); return; }

    ChildProcess* reader = nullptr;
    { const ScopedLock lock(job.lock); reader = job.process.get(); }
    std::thread output([&job, reader] {
        char buffer[1024] {};
        for (;;) {
            const auto n = reader->readProcessOutput(buffer, static_cast<int>(sizeof(buffer)));
            if (n <= 0) break;
            const ScopedLock lock(job.lock);
            job.output += String::fromUTF8(buffer, n);
            if (job.output.length() > kMaxOutputChars) job.output = job.output.substring(job.output.length() - kMaxOutputChars);
        }
    });

    bool timedOut = false, flagged = false;
    for (;;) {
        bool running = false;
        { const ScopedLock lock(job.lock); running = job.process != nullptr && job.process->isRunning(); }
        if (! running) break;
        if (job.cancelRequested.load() && ! flagged) {
            // ask first: the helper stops before its next publication and removes only its own temp files
            job.dir.getChildFile("cancel.flag").replaceWithText("cancel");
            flagged = true;
            const ScopedLock lock(job.lock);
            job.deadlineAtMs = juce::jmin(job.deadlineAtMs, Time::currentTimeMillis() + 15000);
        }
        if (Time::currentTimeMillis() > job.deadlineAtMs) {
            timedOut = ! job.cancelRequested.load();
            const ScopedLock lock(job.lock);
            if (job.process != nullptr) job.process->kill();
            break;
        }
        juce::Thread::sleep(40);
    }
    if (output.joinable()) output.join();
    int exitCode = -1;
    { const ScopedLock lock(job.lock); if (job.process != nullptr) exitCode = static_cast<int>(job.process->getExitCode()); }

    const auto result = job.dir.getChildFile("result.json");
    if (result.existsAsFile() && result.getSize() > 0) { finish("done", {}, exitCode); return; }     // the helper's own answer, errors included
    if (job.cancelRequested.load()) { finish("cancelled", "Cancelled", exitCode); return; }
    if (timedOut) { finish("failed", "The LightAct helper did not answer in time", exitCode); return; }
    finish("failed", "The LightAct helper exited without an answer (exit " + String(exitCode) + ")", exitCode);
}

var LightActExportService::getStatus(const String& jobId) const {
    auto* job = findJob(jobId);
    if (job == nullptr) return fail("Unknown job");
    const ScopedLock lock(job->lock);
    const auto progress = lastProgress(job->output);
    const auto result = job->dir.getChildFile("result.json");
    return object({
        { "ok", true }, { "jobId", job->id }, { "state", job->state },
        { "progress", progress.isObject() ? progress.getProperty("progress", 0.0) : var(0.0) },
        { "stage", progress.isObject() ? progress.getProperty("stage", "") : var("") },
        { "message", job->failure.isNotEmpty() ? var(job->failure) : (progress.isObject() ? progress.getProperty("message", "") : var("")) },
        { "resultPath", job->state == "done" ? result.getFullPathName() : String() },
        { "exitCode", job->exitCode },
        { "output", job->output.substring(juce::jmax(0, job->output.length() - 4000)) },
    });
}

var LightActExportService::cancel(const String& jobId) {
    auto* job = findJob(jobId);
    if (job == nullptr) return fail("Unknown job");
    job->cancelRequested = true;
    return object({ { "ok", true }, { "jobId", jobId } });
}

var LightActExportService::openProject(const String& lightactExe, const String& projectPath) const {
    const File project(projectPath);
    if (! File::isAbsolutePath(projectPath) || ! project.existsAsFile() || ! project.hasFileExtension("la"))
        return fail("Choose a LightAct project (.la) that exists");
    const File exe(lightactExe);
    if (! File::isAbsolutePath(lightactExe) || ! exe.existsAsFile())
        return fail("Choose the LightAct program first (it is not started from a guess)");
    // the documented form; a bare positional file name did not open the project in testing
    ChildProcess process;
    StringArray arguments { exe.getFullPathName(), "-project", project.getFullPathName() };
    if (! process.start(arguments, 0)) return fail("Could not start " + exe.getFileName());
    return object({ { "ok", true }, { "started", exe.getFullPathName() }, { "project", project.getFullPathName() } });
}

} // namespace strukture::lightact
