#include "NotchBridgeService.h"

namespace strukture::notch {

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

    constexpr int kMaxOutputChars = 40000;
}

NotchBridgeService::NotchBridgeService()
    : root(File::getSpecialLocation(File::tempDirectory).getChildFile("StruKture").getChildFile("notch")) {}

NotchBridgeService::~NotchBridgeService() {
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

bool NotchBridgeService::isSafeJobId(const String& jobId) {
    return jobId.length() >= 8 && jobId.length() <= 64
        && jobId.containsOnly("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_-")
        && ! jobId.startsWithChar('-') && ! jobId.startsWithChar('_');
}

bool NotchBridgeService::isAllowedCommand(const String& command) {
    return StringArray { "inspect", "prepare", "bake", "render" }.contains(command);
}

// the same rule as the LightAct and transcript helpers: only something that is plainly a Python interpreter
bool NotchBridgeService::isAllowedPythonCommand(const String& command) {
    if (command.trim().isEmpty()) return false;
    auto name = command.fromLastOccurrenceOf("/", false, false).fromLastOccurrenceOf("\\", false, false).toLowerCase();
    if (name.endsWith(".exe")) name = name.dropLastCharacters(4);
    if (name == "python" || name == "python3" || name == "pythonw") return true;
    if (! name.startsWith("python3.")) return false;
    return name.substring(8).isNotEmpty() && name.substring(8).containsOnly("0123456789");
}

String NotchBridgeService::resolvePythonCommand(const String& requested, String& error) {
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
    if (! isAllowedPythonCommand(command)) { error = "Only a Python interpreter may run the Notch helper"; return {}; }
    if (command.containsAnyOf("/\\") && ! File(command).existsAsFile()) { error = "The configured Python interpreter was not found: " + command; return {}; }
    return command;
}

File NotchBridgeService::resolveWorkerFile() {
#if JUCE_MAC
    const auto w = File::getSpecialLocation(File::currentApplicationFile).getChildFile("Contents/Resources/Helpers/notch/notch_bridge.py");
#else
    const auto w = File::getSpecialLocation(File::currentExecutableFile).getParentDirectory().getChildFile("Helpers/notch/notch_bridge.py");
#endif
    return w.existsAsFile() ? w : File();
}

File NotchBridgeService::shippedFile(const String& name) {
#if JUCE_MAC
    const auto folder = File::getSpecialLocation(File::currentApplicationFile).getChildFile("Contents/Resources/Helpers/notch");
#else
    const auto folder = File::getSpecialLocation(File::currentExecutableFile).getParentDirectory().getChildFile("Helpers/notch");
#endif
    return folder.getChildFile(name);
}

File NotchBridgeService::worker() const {
    return workerOverride.existsAsFile() ? workerOverride : resolveWorkerFile();
}

StringArray NotchBridgeService::buildArguments(const String& python, const File& w, const String& command, const File& jobDir) {
    return StringArray { python, w.getFullPathName(), command, jobDir.getFullPathName() };
}

juce::int64 NotchBridgeService::deadlineFor(const String& command) {
    return command == "render" ? 12 * 60 * 60 * 1000LL : 15 * 60 * 1000LL;
}

var NotchBridgeService::lastProgress(const String& output) {
    auto lines = StringArray::fromLines(output);
    for (int i = lines.size(); --i >= 0;) {
        const auto line = lines[i].trim();
        if (! line.startsWithChar('{') || ! line.endsWithChar('}')) continue;
        const auto parsed = JSON::parse(line);
        if (parsed.isObject() && parsed.hasProperty("progress")) return parsed;
    }
    return {};
}

var NotchBridgeService::status(const String& requestedPython) const {
    String error;
    const auto w = worker();
    const auto python = resolvePythonCommand(requestedPython, error);
    String reason;
    if (! w.existsAsFile()) reason = "The Notch helper is not installed with this build (Helpers/notch)";
    else if (python.isEmpty()) reason = error;
    return object({ { "ok", true }, { "available", reason.isEmpty() }, { "workerPath", w.getFullPathName() },
                    { "python", python }, { "reason", reason } });
}

NotchBridgeService::Job* NotchBridgeService::findJob(const String& jobId) const {
    const ScopedLock lock(jobsLock);
    for (auto* job : jobs) if (job->id == jobId) return job;
    return nullptr;
}

void NotchBridgeService::pruneFinishedJobs() {
    Array<Job*> done;
    {
        const ScopedLock lock(jobsLock);
        const auto now = Time::currentTimeMillis();
        for (int i = 0; i < jobs.size() && jobs.size() > 8;) {
            auto* job = jobs[i];
            const bool abandoned = ! job->started.load() && now - job->createdAtMs > 60 * 60 * 1000LL;
            if (job->finished.load() || abandoned) { done.add(job); jobs.remove(i, false); } else ++i;
        }
    }
    for (auto* job : done) {
        if (job->worker.joinable()) job->worker.join();
        job->dir.deleteRecursively();           // scratch: the outputs live beside the user's project
        delete job;
    }
}

var NotchBridgeService::createJob() {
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

var NotchBridgeService::start(const String& jobId, const String& command, const String& requestedPython) {
    if (! isSafeJobId(jobId)) return fail("Invalid job id");
    if (! isAllowedCommand(command)) return fail("Unknown Notch helper command");
    auto* job = findJob(jobId);
    if (job == nullptr) return fail("Unknown job");
    {
        const ScopedLock lock(job->lock);
        if (job->state != "created") return fail("This job was already started");
    }
    const auto w = worker();
    if (! w.existsAsFile()) return fail("The Notch helper is not installed with this build (Helpers/notch)");
    if (! job->dir.getChildFile("job.json").existsAsFile()) return fail("The job has no job.json yet");
    String error;
    const auto python = resolvePythonCommand(requestedPython, error);
    if (python.isEmpty()) return fail(error);
    const auto arguments = buildArguments(python, w, command, job->dir);
    {
        const ScopedLock lock(job->lock);
        job->state = "running";
        job->deadlineAtMs = Time::currentTimeMillis() + deadlineFor(command);
    }
    job->started = true;
    job->worker = std::thread([this, job, arguments] { run(*job, arguments); });
    return object({ { "ok", true }, { "jobId", jobId } });
}

void NotchBridgeService::run(Job& job, const StringArray& arguments) {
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
    if (! started) { finish("failed", "Could not start Python (" + arguments[0] + "). Install the stem engine (Settings > MODELS): its interpreter runs the Notch helper.", -1); return; }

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
            // ask first: a render stops NotchRenderNodeCLI itself and writes its report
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
    if (timedOut) { finish("failed", "The Notch helper did not answer in time", exitCode); return; }
    finish("failed", "The Notch helper exited without an answer (exit " + String(exitCode) + ")", exitCode);
}

var NotchBridgeService::getStatus(const String& jobId) const {
    auto* job = findJob(jobId);
    if (job == nullptr) return fail("Unknown job");
    const ScopedLock lock(job->lock);
    const auto progress = lastProgress(job->output);
    const auto result = job->dir.getChildFile("result.json");
    DynamicObject::Ptr o = new DynamicObject();
    o->setProperty("ok", true);
    o->setProperty("jobId", job->id);
    o->setProperty("state", job->state);
    o->setProperty("progress", progress.isObject() ? progress.getProperty("progress", 0.0) : var(0.0));
    o->setProperty("stage", progress.isObject() ? progress.getProperty("stage", "") : var(""));
    if (progress.isObject() && progress.hasProperty("frame")) { o->setProperty("frame", progress["frame"]); o->setProperty("frames", progress["frames"]); }
    o->setProperty("message", job->failure);
    o->setProperty("resultPath", job->state == "done" ? result.getFullPathName() : String());
    o->setProperty("exitCode", job->exitCode);
    o->setProperty("output", job->output.substring(juce::jmax(0, job->output.length() - 4000)));
    return var(o.get());
}

var NotchBridgeService::cancel(const String& jobId) {
    auto* job = findJob(jobId);
    if (job == nullptr) return fail("Unknown job");
    job->cancelRequested = true;
    return object({ { "ok", true }, { "jobId", jobId } });
}

} // namespace strukture::notch
