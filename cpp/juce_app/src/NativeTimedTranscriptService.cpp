#include "NativeTimedTranscriptService.h"

#include <cmath>

using namespace juce;

namespace
{
DynamicObject::Ptr object(std::initializer_list<std::pair<Identifier, var>> properties)
{
    auto value = new DynamicObject();
    for (const auto& property : properties)
        value->setProperty(property.first, property.second);
    return value;
}

bool isSha256(const String& value)
{
    if (value.length() != 64)
        return false;
    for (const auto character : value)
        if (! CharacterFunctions::isDigit(character)
            && (CharacterFunctions::toLowerCase(character) < 'a'
                || CharacterFunctions::toLowerCase(character) > 'f'))
            return false;
    return true;
}

bool terminalState(const String& state)
{
    return state == "complete" || state == "failed" || state == "cancelled";
}

bool validTimedRows(const var& segments)
{
    const auto* rows = segments.getArray();
    if (rows == nullptr) return false;
    double priorSegmentStart = 0.0;
    for (const auto& row : *rows)
    {
        const auto* rowObject = row.getDynamicObject();
        if (rowObject == nullptr
            || ! rowObject->hasProperty("rawStartSec")
            || ! rowObject->hasProperty("rawEndSec")
            || ! rowObject->hasProperty("startSec")
            || ! rowObject->hasProperty("endSec"))
            return false;
        const auto start = static_cast<double>(row.getProperty("startSec", -1.0));
        const auto end = static_cast<double>(row.getProperty("endSec", -1.0));
        if (! std::isfinite(start) || ! std::isfinite(end)
            || start < 0.0 || end < start || start < priorSegmentStart)
            return false;
        priorSegmentStart = start;
        double priorWordStart = start;
        const auto words = row.getProperty("words", {});
        const auto* wordRows = words.getArray();
        if (wordRows == nullptr) return false;
        for (const auto& word : *wordRows)
        {
            const auto* wordObject = word.getDynamicObject();
            if (wordObject == nullptr
                || ! wordObject->hasProperty("rawStartSec")
                || ! wordObject->hasProperty("rawEndSec"))
                return false;
            const auto wordStart = static_cast<double>(word.getProperty("startSec", -1.0));
            const auto wordEnd = static_cast<double>(word.getProperty("endSec", -1.0));
            if (! std::isfinite(wordStart) || ! std::isfinite(wordEnd)
                || wordStart < priorWordStart || wordEnd < wordStart)
                return false;
            priorWordStart = wordStart;
        }
    }
    return true;
}

// [0.48.2] TIME TO VOICE (options.mode "align") answers with aligned words - strukture.aligned_words.v1 at alignedPath
// (scripts/strukture_helper_worker.py align_job) - not a timed transcript. The transcript check rejected every one about
// 0.4 s after it completed, and the page, catching "complete" only when a poll fell inside that window, waited 30 minutes
// on the rest. The same guards, for that artifact: under the job's artifacts, one of its outputs, this job's, this audio's.
bool validAlignedWords(const File& jobDirectory, const String& jobId, const var& request, const var& resultRecord, String& error)
{
    const auto typedResult = resultRecord.getProperty("result", {});
    const File alignedFile(typedResult.getProperty("alignedPath", {}).toString());
    auto artifactsRoot = jobDirectory.getChildFile("artifacts").getFullPathName();
    if (! artifactsRoot.endsWithChar(File::getSeparatorChar()))
        artifactsRoot << File::getSeparatorString();
    if (typedResult.getProperty("artifactType", {}).toString() != "strukture.aligned_words.v1"
        || ! alignedFile.getFullPathName().startsWith(artifactsRoot)
        || ! alignedFile.existsAsFile()
        || alignedFile.getSize() <= 0
        || alignedFile.getSize() > 64 * 1024 * 1024)
    {
        error = "Aligned words result points to an invalid artifact";
        return false;
    }
    bool outputIdentityFound = false;
    if (const auto* outputs = resultRecord.getProperty("outputs", {}).getArray())
        for (const auto& output : *outputs)
            outputIdentityFound = outputIdentityFound || File(output.getProperty("path", {}).toString()) == alignedFile;
    if (! outputIdentityFound)
    {
        error = "Aligned words artifact is not bound to the helper output identities";
        return false;
    }
    const auto aligned = JSON::parse(alignedFile.loadFileAsString());
    if (aligned.getProperty("schema", {}).toString() != "strukture.aligned_words.v1"
        || aligned.getProperty("jobId", {}).toString() != jobId
        || aligned.getProperty("source", {}).getProperty("sha256", {}).toString().toLowerCase()
            != request.getProperty("source", {}).getProperty("sha256", {}).toString().toLowerCase()
        || aligned.getProperty("words", {}).getArray() == nullptr)
    {
        error = "Aligned words schema, lineage or words are invalid";
        return false;
    }
    return true;
}
}

NativeTimedTranscriptService::NativeTimedTranscriptService()
{
    helperJobs.recoverStaleJobs(15 * 60 * 1000LL);
}

NativeTimedTranscriptService::~NativeTimedTranscriptService()
{
    std::vector<Job*> toJoin;
    {
        const ScopedLock lock(jobsLock);
        for (auto* job : jobs)
        {
            job->cancelRequested = true;
            helperJobs.requestCancellation(job->id);
            const ScopedLock jobLock(job->lock);
            if (job->process != nullptr)
                job->process->kill();
            toJoin.push_back(job);
        }
        jobs.clear(false);
    }
    for (auto* job : toJoin)
    {
        if (job->worker.joinable())
            job->worker.join();
        delete job;
    }
}

NativeTimedTranscriptService::Job* NativeTimedTranscriptService::findJob(const String& jobId) const
{
    const ScopedLock lock(jobsLock);
    for (auto* job : jobs)
        if (job != nullptr && job->id == jobId)
            return job;
    return nullptr;
}

void NativeTimedTranscriptService::pruneFinishedJobs()
{
    std::vector<Job*> finished;
    {
        const ScopedLock lock(jobsLock);
        for (int index = jobs.size() - 1; index >= 0; --index)
        {
            auto* job = jobs[index];
            const auto state = helperJobs.getStatus(job->id).getProperty("state", "missing").toString();
            if (terminalState(state))
            {
                jobs.remove(index, false);
                finished.push_back(job);
            }
        }
    }
    for (auto* job : finished)
    {
        if (job->worker.joinable()) job->worker.join();
        delete job;
    }
}

bool NativeTimedTranscriptService::isAllowedPythonCommand(const String& command)
{
    if (command.trim().isEmpty())
        return false;
    auto name = File(command).getFileName().toLowerCase();
    if (name.endsWith(".exe"))
        name = name.dropLastCharacters(4);
    if (name == "python" || name == "python3")
        return true;
    if (! name.startsWith("python3."))
        return false;
    return name.substring(8).containsOnly("0123456789");
}

StringArray NativeTimedTranscriptService::buildWorkerArguments(const String& pythonCommand,
                                                               const File& workerFile,
                                                               const File& jobDirectory)
{
    StringArray arguments;
    arguments.add(pythonCommand);
    arguments.add(workerFile.getFullPathName());
    arguments.add("--job-dir");
    arguments.add(jobDirectory.getFullPathName());
    return arguments;
}

bool NativeTimedTranscriptService::shouldInterruptForCancellation(bool durableCancellationAccepted)
{
    return durableCancellationAccepted;
}

// Forced-alignment spans from the LYRICS panel: the pasted words of one or more lines plus the audio
// window they belong to. Bounded (500 spans, 4000 chars each) and numeric-clamped before the worker sees them.
// "hold" [0.66.0]: per word the time the transcript heard it at, -1 when it did not (at most one per character pair).
static var sanitizedSpans(const var& spans)
{
    Array<var> out;
    if (auto* arr = spans.getArray())
    {
        for (const auto& item : *arr)
        {
            if (out.size() >= 500) break;
            auto* o = item.getDynamicObject();
            if (o == nullptr) continue;
            const auto text = o->getProperty("text").toString().substring(0, 4000);
            if (text.trim().isEmpty()) continue;
            const double start = jmax(0.0, static_cast<double>(o->getProperty("start")));
            const double end = jmax(start, static_cast<double>(o->getProperty("end")));
            Array<var> hold;
            if (auto* held = o->getProperty("hold").getArray())
                for (const auto& at : *held)
                {
                    if (hold.size() >= 2000) break;
                    const double seconds = static_cast<double>(at);
                    hold.add(std::isfinite(seconds) && seconds >= 0.0 ? seconds : -1.0);
                }
            auto span = object({ { "text", text }, { "start", start }, { "end", end } });
            if (! hold.isEmpty()) span->setProperty("hold", var(hold));
            out.add(var(span.get()));
        }
    }
    return var(out);
}

var NativeTimedTranscriptService::sanitizedOptions(const var& options, String& error)
{
    error.clear();
    const auto modelPath = options.getProperty("modelPath", {}).toString().trim();
    const auto modelHash = options.getProperty("modelSha256", {}).toString().trim().toLowerCase();
    const File model(modelPath);
    if (modelPath.isEmpty() || (! model.existsAsFile() && ! model.isDirectory()))
    {
        error = "A local transcription model file or directory is required";
        return {};
    }
    if (! isSha256(modelHash))
    {
        error = "modelSha256 must be the reviewed local model's SHA-256";
        return {};
    }
    if (options.getProperty("cloud", false) || options.getProperty("allowModelDownload", false))
    {
        error = "Cloud transcription and model downloads are disabled";
        return {};
    }

    // [0.66.0] a second local model that listens to the song as well. When its folder is gone or damaged the worker leaves it
    // out and says so (skippedPasses): the first model is enough for the song.
    const auto secondPath = options.getProperty("secondModelPath", {}).toString().trim();
    const auto secondHash = options.getProperty("secondModelSha256", {}).toString().trim().toLowerCase();
    const File second(secondPath.isEmpty() ? modelPath : secondPath);
    if (secondPath.isNotEmpty() && ! isSha256(secondHash))
    {
        error = "secondModelSha256 must be the reviewed local model's SHA-256";
        return {};
    }

    const auto device = options.getProperty("device", "auto").toString().toLowerCase();
    if (! StringArray { "auto", "cpu", "cuda" }.contains(device))
    {
        error = "Transcript device must be auto, cpu, or cuda";
        return {};
    }

    return var(object({
        { "modelPath", model.getFullPathName() },
        { "modelSha256", modelHash },
        { "secondModelPath", secondPath.isEmpty() ? String() : second.getFullPathName() },
        { "secondModelSha256", secondPath.isEmpty() ? String() : secondHash },
        { "engineVersion", options.getProperty("engineVersion", "unknown").toString().substring(0, 120) },
        { "sourceStem", options.getProperty("sourceStem", "vocals").toString().substring(0, 80) },
        { "parentTrackId", options.getProperty("parentTrackId", {}).toString().substring(0, 160) },
        { "sourceGroupId", options.getProperty("sourceGroupId", {}).toString().substring(0, 160) },
        { "language", options.getProperty("language", {}).toString().substring(0, 32) },
        { "device", device },
        { "computeType", options.getProperty("computeType", "default").toString().substring(0, 40) },
        { "vadFilter", static_cast<bool>(options.getProperty("vadFilter", true)) },
        { "beamSize", jlimit(1, 10, static_cast<int>(options.getProperty("beamSize", 5))) },
        // decoding hints from the LYRICS panel: a prompt (title / artist / known words), hot words, no-context decoding, VAD gap
        { "initialPrompt", options.getProperty("initialPrompt", {}).toString().substring(0, 600) },
        { "hotwords", options.getProperty("hotwords", {}).toString().substring(0, 240) },
        { "conditionOnPreviousText", static_cast<bool>(options.getProperty("conditionOnPreviousText", false)) },
        { "vadMinSilenceMs", jlimit(100, 5000, static_cast<int>(options.getProperty("vadMinSilenceMs", 500))) },
        // vocal-stem segmentation (energy gate on the stem, or speech VAD, or none) and the no-speech gate
        { "segmentation", StringArray { "energy", "vad", "none" }.contains(options.getProperty("segmentation", "energy").toString().toLowerCase())
                              ? options.getProperty("segmentation", "energy").toString().toLowerCase() : String("energy") },
        { "minRegionSec", jlimit(0.2, 5.0, static_cast<double>(options.getProperty("minRegionSec", 1.2))) },
        { "noSpeechThreshold", jlimit(0.1, 1.0, static_cast<double>(options.getProperty("noSpeechThreshold", 0.95))) },
        // "align": modelPath is the wav2vec2 aligner and spans carry the pasted words + windows to time
        { "mode", options.getProperty("mode", "transcribe").toString().toLowerCase() == "align" ? String("align") : String("transcribe") },
        { "spans", sanitizedSpans(options.getProperty("spans", var())) },
        { "cloud", false },
        { "allowModelDownload", false }
    }).get());
}

File NativeTimedTranscriptService::resolveWorkerFile()
{
#if JUCE_MAC
    const auto application = File::getSpecialLocation(File::currentApplicationFile);
    const auto worker = application.getChildFile(
        "Contents/Resources/Helpers/strukture_helper_worker.py");
#else
    const auto executableDirectory = File::getSpecialLocation(File::currentExecutableFile)
                                         .getParentDirectory();
    const auto worker = executableDirectory.getChildFile(
        "Helpers/strukture_helper_worker.py");
#endif
    return worker.existsAsFile() ? worker : File();
}

String NativeTimedTranscriptService::resolvePythonCommand(const var& options, String& error)
{
    error.clear();
    auto command = options.getProperty("pythonPath", {}).toString().trim();
    if (command.isEmpty())
        command = SystemStats::getEnvironmentVariable("STRUKTURE_HELPER_PYTHON", {}).trim();
    if (command.isEmpty())
    {
#if JUCE_WINDOWS
        command = "python";
#else
        command = "python3";
#endif
    }
    if (! isAllowedPythonCommand(command))
    {
        error = "Only a Python interpreter may launch the fixed StruKture helper worker";
        return {};
    }
    if (command.containsAnyOf("/\\") && ! File(command).existsAsFile())
    {
        error = "Configured helper Python interpreter was not found";
        return {};
    }
    return command;
}

String NativeTimedTranscriptService::start(const File& sourceAudio,
                                           const var& options,
                                           String& error)
{
    const ScopedLock startGuard(startLock);
    error.clear();
    if (! sourceAudio.existsAsFile())
    {
        error = "Transcript source audio was not found";
        return {};
    }
    const auto workerFile = resolveWorkerFile();
    if (! workerFile.existsAsFile())
    {
        error = "The fixed StruKture helper worker is not installed with the application";
        return {};
    }
    const auto pythonCommand = resolvePythonCommand(options, error);
    if (pythonCommand.isEmpty())
        return {};
    const auto requestOptions = sanitizedOptions(options, error);
    if (requestOptions.isVoid())
        return {};
    pruneFinishedJobs();
    {
        const ScopedLock lock(jobsLock);
        if (! jobs.isEmpty())
        {
            error = "Another timed transcript job is already active";
            return {};
        }
    }

    const auto timeoutMs = jlimit<int64_t>(
        60 * 1000LL,
        24 * 60 * 60 * 1000LL,
        static_cast<int64_t>(static_cast<double>(options.getProperty("timeoutMs", 6.0 * 60.0 * 60.0 * 1000.0))));
    const auto jobId = helperJobs.createJob("timed_transcript", sourceAudio, requestOptions, timeoutMs);
    if (jobId.isEmpty())
    {
        error = "Could not create the durable timed-transcript job";
        return {};
    }

    auto* job = new Job();
    job->id = jobId;
    job->deadlineAtMs = Time::currentTimeMillis() + timeoutMs;
    {
        const ScopedLock lock(jobsLock);
        jobs.add(job);
    }
    job->worker = std::thread([this, job, pythonCommand, workerFile] {
        run(*job, pythonCommand, workerFile);
    });
    return jobId;
}

bool NativeTimedTranscriptService::validateTranscriptResult(const String& jobId, String& error) const
{
    error.clear();
    const auto jobDirectory = helperJobs.getJobDirectory(jobId);
    const auto requestFile = jobDirectory.getChildFile("request.json");
    const auto resultFile = jobDirectory.getChildFile("result.json");
    if (! requestFile.existsAsFile() || ! resultFile.existsAsFile()
        || requestFile.getSize() > 1024 * 1024 || resultFile.getSize() > 1024 * 1024)
    {
        error = "Transcript request/result records are missing or oversized";
        return false;
    }
    const auto request = JSON::parse(requestFile.loadFileAsString());
    const auto resultRecord = JSON::parse(resultFile.loadFileAsString());
    if (request.getProperty("options", {}).getProperty("mode", {}).toString() == "align")
        return validAlignedWords(jobDirectory, jobId, request, resultRecord, error);
    const auto typedResult = resultRecord.getProperty("result", {});
    const auto transcriptPath = typedResult.getProperty("transcriptPath", {}).toString();
    const File transcriptFile(transcriptPath);
    auto artifactsRoot = jobDirectory.getChildFile("artifacts").getFullPathName();
    if (! artifactsRoot.endsWithChar(File::getSeparatorChar()))
        artifactsRoot << File::getSeparatorString();
    if (typedResult.getProperty("artifactType", {}).toString() != "strukture.timed_transcript.v1"
        || ! transcriptFile.getFullPathName().startsWith(artifactsRoot)
        || ! transcriptFile.existsAsFile()
        || transcriptFile.getSize() <= 0
        || transcriptFile.getSize() > 64 * 1024 * 1024)
    {
        error = "Timed transcript result points to an invalid artifact";
        return false;
    }

    bool outputIdentityFound = false;
    if (const auto* outputs = resultRecord.getProperty("outputs", {}).getArray())
        for (const auto& output : *outputs)
            outputIdentityFound = outputIdentityFound
                || File(output.getProperty("path", {}).toString()) == transcriptFile;
    if (! outputIdentityFound)
    {
        error = "Timed transcript artifact is not bound to the helper output identities";
        return false;
    }

    const auto transcript = JSON::parse(transcriptFile.loadFileAsString());
    const auto requestSource = request.getProperty("source", {});
    const auto requestOptions = request.getProperty("options", {});
    const auto transcriptSource = transcript.getProperty("source", {});
    const auto transcriptModel = transcript.getProperty("model", {});
    const auto segments = transcript.getProperty("segments", {});
    if (transcript.getProperty("schema", {}).toString() != "strukture.timed_transcript.v1"
        || transcript.getProperty("jobId", {}).toString() != jobId
        || transcriptSource.getProperty("sha256", {}).toString().toLowerCase()
            != requestSource.getProperty("sha256", {}).toString().toLowerCase()
        || transcriptModel.getProperty("sha256", {}).toString().toLowerCase()
            != requestOptions.getProperty("modelSha256", {}).toString().toLowerCase()
        || transcript.getProperty("reviewStatus", {}).toString() != "candidate"
        || static_cast<bool>(transcript.getProperty("trusted", true))
        || static_cast<bool>(transcript.getProperty("generatedLyrics", true))
        || ! validTimedRows(segments)
        || static_cast<int>(typedResult.getProperty("segmentCount", -1))
            != (segments.isArray() ? segments.getArray()->size() : -1))
    {
        error = "Timed transcript schema, lineage, timing, or review state is invalid";
        return false;
    }
    return true;
}

var NativeTimedTranscriptService::getStatus(const String& jobId) const
{
    auto status = helperJobs.getStatus(jobId);
    if (auto* job = findJob(jobId))
    {
        const ScopedLock lock(job->lock);
        if (auto* objectValue = status.getDynamicObject())
            objectValue->setProperty("processOutput", job->processOutput);
    }
    return status;
}

var NativeTimedTranscriptService::cancel(const String& jobId)
{
    const auto requested = helperJobs.requestCancellation(jobId);
    if (shouldInterruptForCancellation(requested))
    {
        if (auto* job = findJob(jobId))
        {
            job->cancelRequested = true;
            const ScopedLock lock(job->lock);
            if (job->process != nullptr)
                job->process->kill();
            helperJobs.updateStatus(jobId, "cancelled", 1.0, "Timed transcript cancelled", "cancelled");
        }
    }
    return var(object({ { "jobId", jobId }, { "cancelled", requested } }).get());
}

void NativeTimedTranscriptService::run(Job& job,
                                       const String& pythonCommand,
                                       const File& workerFile)
{
    helperJobs.updateStatus(job.id, "preparing", 0.02, "Starting local transcript helper", "starting_worker");
    const auto arguments = buildWorkerArguments(pythonCommand, workerFile, helperJobs.getJobDirectory(job.id));
    bool processStarted = false;
    {
        const ScopedLock lock(job.lock);
        job.process = std::make_unique<ChildProcess>();
        processStarted = job.process->start(arguments, ChildProcess::wantStdOut | ChildProcess::wantStdErr);
        if (! processStarted)
            job.process.reset();
    }
    if (! processStarted)
    {
        helperJobs.failJob(job.id, "Could not start the configured local Python helper", "worker_start_failed");
        return;
    }

    ChildProcess* processForReader = nullptr;
    {
        const ScopedLock lock(job.lock);
        processForReader = job.process.get();
    }
    std::thread outputReader([&job, processForReader]
    {
        char buffer[512] {};
        for (;;)
        {
            const auto bytes = processForReader->readProcessOutput(buffer, static_cast<int>(sizeof(buffer)));
            if (bytes <= 0)
                break;
            const ScopedLock lock(job.lock);
            job.processOutput += String::fromUTF8(buffer, bytes);
            if (job.processOutput.length() > 20000)
                job.processOutput = job.processOutput.substring(job.processOutput.length() - 20000);
        }
    });

    bool deadlineExceeded = false;
    for (;;)
    {
        bool running = false;
        {
            const ScopedLock lock(job.lock);
            running = job.process != nullptr && job.process->isRunning();
        }
        if (! running) break;
        if (job.cancelRequested.load() || Time::currentTimeMillis() > job.deadlineAtMs)
        {
            deadlineExceeded = ! job.cancelRequested.load();
            const ScopedLock lock(job.lock);
            if (job.process != nullptr) job.process->kill();
            break;
        }
        Thread::sleep(50);
    }
    if (outputReader.joinable()) outputReader.join();

    int exitCode = -1;
    {
        const ScopedLock lock(job.lock);
        if (job.process != nullptr)
        {
            exitCode = static_cast<int>(job.process->getExitCode());
            job.process.reset();
        }
    }

    if (job.cancelRequested.load())
    {
        const auto cancellationState = helperJobs.getStatus(job.id).getProperty("state", "missing").toString();
        if (cancellationState == "complete")
        {
            if (helperJobs.isCancellationRequested(job.id)
                && helperJobs.reconcileCompletedCancellation(job.id))
                return;
            // A terminal completion won the race without a durable cancellation
            // marker. Continue into normal result validation instead of letting
            // the in-memory cancellation flag bypass it.
        }
        else
        {
            helperJobs.updateStatus(job.id, "cancelled", 1.0, "Timed transcript cancelled", "cancelled");
            return;
        }
    }
    if (deadlineExceeded)
    {
        helperJobs.failJob(job.id, "Timed transcript exceeded its deadline", "deadline_exceeded");
        return;
    }

    const auto state = helperJobs.getStatus(job.id).getProperty("state", "missing").toString();
    if (state == "complete")
    {
        if (helperJobs.isCancellationRequested(job.id))
        {
            helperJobs.reconcileCompletedCancellation(job.id);
            return;
        }
        String validationError;
        const auto validResult = helperJobs.validateCompletedJob(job.id, validationError)
            && validateTranscriptResult(job.id, validationError);
        if (! validResult)
        {
            if (helperJobs.isCancellationRequested(job.id))
                helperJobs.reconcileCompletedCancellation(job.id);
            else
                helperJobs.rejectCompletedJob(job.id, validationError, "result_validation_failed");
        }
        return;
    }
    if (terminalState(state))
        return;
    helperJobs.failJob(job.id,
                       "Local transcript helper exited before producing a valid result (exit " + String(exitCode) + ")",
                       "worker_exit_failed");
}
