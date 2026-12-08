#include "NativeHelperJobService.h"

#include <juce_cryptography/juce_cryptography.h>

#include <algorithm>
#include <vector>

using namespace juce;

namespace strukture::helpers
{
namespace
{
constexpr auto requestSchema = "strukture.helper_job_request.v1";
constexpr auto statusSchema = "strukture.helper_job_status.v1";
constexpr auto resultSchema = "strukture.helper_job_result.v1";
constexpr int maxSpoolRecords = 512;
constexpr int retainedRecentTerminalRecords = 256;

File defaultSpoolRoot()
{
    return File::getSpecialLocation(File::userApplicationDataDirectory)
        .getChildFile("StruKture")
        .getChildFile("Helper Jobs");
}

bool ownsJobLocalOutputIdentity(const File& directory,
                                const String& jobId,
                                const var& result)
{
    if (result.getProperty("schema", {}).toString() != resultSchema
        || result.getProperty("jobId", {}).toString() != jobId)
        return false;
    const auto* outputs = result.getProperty("outputs", {}).getArray();
    if (outputs == nullptr)
        return false;
    for (const auto& output : *outputs)
    {
        const auto path = output.getProperty("path", {}).toString().trim();
        if (path.isEmpty())
            continue;
        const File outputFile(path);
        if (outputFile == directory || outputFile.isAChildOf(directory))
            return true;
    }
    return false;
}

String normalizedState(String state)
{
    state = state.trim().toLowerCase();
    static const StringArray allowed { "queued", "preparing", "running", "processing", "complete", "failed", "cancelled" };
    return allowed.contains(state) ? state : String();
}

bool transitionAllowed(const String& from, const String& to)
{
    if (from.isEmpty() || from == to)
        return true;
    if (from == "complete" || from == "failed" || from == "cancelled")
        return false;
    if (to == "failed" || to == "cancelled")
        return true;
    if (from == "queued")
        return StringArray { "preparing", "running", "processing", "complete" }.contains(to);
    if (from == "preparing")
        return StringArray { "running", "processing", "complete" }.contains(to);
    if (from == "running")
        return StringArray { "processing", "complete" }.contains(to);
    if (from == "processing")
        return StringArray { "running", "complete" }.contains(to);
    return false;
}
} // namespace

NativeHelperJobService::NativeHelperJobService(File root)
    : spoolRoot(root == File{} ? defaultSpoolRoot() : root)
{
    spoolRoot.createDirectory();
}

DynamicObject::Ptr NativeHelperJobService::object(std::initializer_list<std::pair<Identifier, var>> props)
{
    auto result = new DynamicObject();
    for (const auto& property : props)
        result->setProperty(property.first, property.second);
    return result;
}

bool NativeHelperJobService::isSafeIdentifier(const String& value)
{
    if (value.isEmpty() || value.length() > 120)
        return false;
    for (const auto character : value)
        if (! CharacterFunctions::isLetterOrDigit(character) && character != '-' && character != '_')
            return false;
    return true;
}

File NativeHelperJobService::confinedJobDirectory(const String& jobId) const
{
    if (! isSafeIdentifier(jobId))
        return {};
    const auto candidate = spoolRoot.getChildFile(jobId);
    auto rootPath = spoolRoot.getFullPathName();
    if (! rootPath.endsWithChar(File::getSeparatorChar()))
        rootPath << File::getSeparatorString();
    return candidate.getFullPathName().startsWith(rootPath) ? candidate : File{};
}

File NativeHelperJobService::getSpoolRoot() const
{
    return spoolRoot;
}

File NativeHelperJobService::getJobDirectory(const String& jobId) const
{
    return confinedJobDirectory(jobId);
}

String NativeHelperJobService::sha256Text(const String& text)
{
    const auto utf8 = text.toUTF8();
    return SHA256(utf8.getAddress(), static_cast<size_t>(utf8.sizeInBytes() - 1)).toHexString();
}

String NativeHelperJobService::sha256File(const File& file)
{
    if (! file.existsAsFile())
        return {};
    FileInputStream stream(file);
    if (stream.failedToOpen())
        return {};
    return SHA256(stream).toHexString();
}

var NativeHelperJobService::readJson(const File& file)
{
    if (! file.existsAsFile())
        return {};
    return JSON::parse(file.loadFileAsString());
}

bool NativeHelperJobService::writeJsonAtomic(const File& file, const var& value)
{
    if (! file.getParentDirectory().createDirectory())
        return false;
    const auto temporary = file.getSiblingFile(file.getFileName() + ".tmp-" + Uuid().toString().removeCharacters("-"));
    if (! temporary.replaceWithText(JSON::toString(value, true) + "\n"))
        return false;
    if (! temporary.replaceFileIn(file))
    {
        temporary.deleteFile();
        return false;
    }
    return true;
}

String NativeHelperJobService::createJob(const String& rawType,
                                         const File& sourceFile,
                                         const var& options,
                                         int64_t deadlineAfterMs,
                                         String* boundSourceSha256)
{
    const ScopedLock lock(ioLock);
    auto type = rawType.trim().toLowerCase().replaceCharacters(" ./:\\", "_____");
    if (! isSafeIdentifier(type) || ! sourceFile.existsAsFile())
        return {};
    deadlineAfterMs = jlimit<int64_t>(60 * 1000LL, 7 * 24 * 60 * 60 * 1000LL, deadlineAfterMs);
    const auto nowMs = Time::currentTimeMillis();
    const auto jobId = type + "_" + Uuid().toString().removeCharacters("-").substring(0, 20);
    const auto sourceHash = sha256File(sourceFile);
    if (sourceHash.isEmpty())
        return {};
    if (boundSourceSha256 != nullptr)
        *boundSourceSha256 = sourceHash;
    const auto optionsJson = JSON::toString(options, false);
    if (optionsJson.getNumBytesAsUTF8() > 256 * 1024)
        return {};
    const auto cacheKey = sha256Text(type + "\n" + sourceHash + "\n" + optionsJson);

    // Validate the complete request before retention cleanup, so malformed or
    // unreadable requests can never evict valid terminal history.
    Array<File> existingJobs;
    spoolRoot.findChildFiles(existingJobs, File::findDirectories, false);
    if (existingJobs.size() >= maxSpoolRecords)
    {
        pruneOldestTerminalJobsForCapacityLocked();
        existingJobs.clear();
        spoolRoot.findChildFiles(existingJobs, File::findDirectories, false);
        if (existingJobs.size() >= maxSpoolRecords)
            return {};
    }

    const auto directory = confinedJobDirectory(jobId);
    if (directory == File{} || ! directory.createDirectory())
        return {};
    const auto request = var(object({
        { "schema", requestSchema },
        { "jobId", jobId },
        { "type", type },
        { "createdAt", Time::getCurrentTime().toISO8601(true) },
        { "createdAtMs", static_cast<double>(nowMs) },
        { "deadlineAtMs", static_cast<double>(nowMs + deadlineAfterMs) },
        { "cacheKey", cacheKey },
        { "source", var(object({
            { "path", sourceFile.getFullPathName() },
            { "bytes", static_cast<double>(sourceFile.getSize()) },
            { "sha256", sourceHash }
        }).get()) },
        { "options", options }
    }).get());
    const auto status = var(object({
        { "schema", statusSchema },
        { "jobId", jobId },
        { "state", "queued" },
        { "stage", "queued" },
        { "progress01", 0.0 },
        { "message", "Job queued" },
        { "heartbeatAt", Time::getCurrentTime().toISO8601(true) },
        { "heartbeatAtMs", static_cast<double>(nowMs) },
        { "restartRecoverable", true }
    }).get());
    if (! writeJsonAtomic(directory.getChildFile("request.json"), request)
        || ! writeJsonAtomic(directory.getChildFile("status.json"), status))
    {
        directory.deleteRecursively();
        return {};
    }
    return jobId;
}

int NativeHelperJobService::pruneOldestTerminalJobsForCapacityLocked() const
{
    struct TerminalRecord
    {
        File directory;
        int64_t timestampMs = 0;
    };

    Array<File> directories;
    spoolRoot.findChildFiles(directories, File::findDirectories, false);
    if (directories.size() < maxSpoolRecords)
        return 0;

    std::vector<TerminalRecord> terminalRecords;
    terminalRecords.reserve(static_cast<size_t>(directories.size()));
    for (const auto& directory : directories)
    {
        const auto jobId = directory.getFileName();
        if (directory.isSymbolicLink()
            || ! isSafeIdentifier(jobId)
            || confinedJobDirectory(jobId) != directory)
            continue;

        const auto status = readJson(directory.getChildFile("status.json"));
        const auto request = readJson(directory.getChildFile("request.json"));
        if (request.getProperty("schema", {}).toString() != requestSchema
            || request.getProperty("jobId", {}).toString() != jobId
            || status.getProperty("schema", {}).toString() != statusSchema
            || status.getProperty("jobId", {}).toString() != jobId
            || ! isTerminalState(status.getProperty("state", {}).toString()))
            continue;

        const auto result = readJson(directory.getChildFile("result.json"));
        if (ownsJobLocalOutputIdentity(directory, jobId, result))
            continue;

        auto timestampMs = static_cast<int64_t>(static_cast<double>(
            status.getProperty("heartbeatAtMs", 0.0)));
        if (timestampMs <= 0)
        {
            timestampMs = static_cast<int64_t>(static_cast<double>(
                result.getProperty("finishedAtMs", 0.0)));
        }
        if (timestampMs <= 0)
        {
            timestampMs = static_cast<int64_t>(static_cast<double>(
                request.getProperty("createdAtMs", 0.0)));
        }
        if (timestampMs <= 0)
            timestampMs = directory.getLastModificationTime().toMilliseconds();
        terminalRecords.push_back({ directory, timestampMs });
    }

    if (terminalRecords.size() <= static_cast<size_t>(retainedRecentTerminalRecords))
        return 0;

    std::sort(terminalRecords.begin(), terminalRecords.end(), [](const auto& left, const auto& right)
    {
        if (left.timestampMs != right.timestampMs)
            return left.timestampMs < right.timestampMs;
        return left.directory.getFullPathName() < right.directory.getFullPathName();
    });

    const auto removalCount = terminalRecords.size()
        - static_cast<size_t>(retainedRecentTerminalRecords);
    int removed = 0;
    for (size_t index = 0; index < removalCount; ++index)
    {
        const auto& directory = terminalRecords[index].directory;
        const auto jobId = directory.getFileName();

        // Re-read immediately before deletion. Another helper process may have
        // updated the record after the initial capacity scan.
        const auto request = readJson(directory.getChildFile("request.json"));
        const auto status = readJson(directory.getChildFile("status.json"));
        const auto result = readJson(directory.getChildFile("result.json"));
        if (directory.isSymbolicLink()
            || confinedJobDirectory(jobId) != directory
            || request.getProperty("schema", {}).toString() != requestSchema
            || request.getProperty("jobId", {}).toString() != jobId
            || status.getProperty("schema", {}).toString() != statusSchema
            || status.getProperty("jobId", {}).toString() != jobId
            || ! isTerminalState(status.getProperty("state", {}).toString())
            || ownsJobLocalOutputIdentity(directory, jobId, result))
            continue;

        if (directory.deleteRecursively() && ! directory.exists())
            ++removed;
    }
    return removed;
}

var NativeHelperJobService::getStatus(const String& jobId) const
{
    const ScopedLock lock(ioLock);
    const auto directory = confinedJobDirectory(jobId);
    if (directory == File{} || ! directory.isDirectory())
        return var(object({ { "jobId", jobId }, { "state", "missing" } }).get());
    auto status = readJson(directory.getChildFile("status.json"));
    if (auto* statusObject = status.getDynamicObject())
    {
        const auto result = readJson(directory.getChildFile("result.json"));
        if (! result.isVoid())
            statusObject->setProperty("result", result);
        statusObject->setProperty("cancelRequested", directory.getChildFile("cancel.json").existsAsFile());
        statusObject->setProperty("jobDirectory", directory.getFullPathName());
    }
    return status;
}

bool NativeHelperJobService::updateStatus(const String& jobId,
                                          const String& requestedState,
                                          double progress01,
                                          const String& message,
                                          const String& stage) const
{
    const ScopedLock lock(ioLock);
    const auto directory = confinedJobDirectory(jobId);
    if (directory == File{} || ! directory.isDirectory())
        return false;
    const auto state = normalizedState(requestedState);
    if (state.isEmpty())
        return false;
    const auto existing = readJson(directory.getChildFile("status.json"));
    const auto existingState = existing.getProperty("state", {}).toString();
    if (! transitionAllowed(existingState, state))
        return false;
    if (directory.getChildFile("cancel.json").existsAsFile()
        && state != "cancelled" && state != "failed")
        return false;
    const auto nowMs = Time::currentTimeMillis();
    const auto status = var(object({
        { "schema", statusSchema },
        { "jobId", jobId },
        { "state", state },
        { "stage", stage.isNotEmpty() ? stage : state },
        { "progress01", jlimit(0.0, 1.0, progress01) },
        { "message", message.substring(0, 1000) },
        { "heartbeatAt", Time::getCurrentTime().toISO8601(true) },
        { "heartbeatAtMs", static_cast<double>(nowMs) },
        { "restartRecoverable", ! isTerminalState(state) }
    }).get());
    return writeJsonAtomic(directory.getChildFile("status.json"), status);
}

bool NativeHelperJobService::completeJob(const String& jobId,
                                         const var& typedResult,
                                         const Array<File>& outputFiles) const
{
    const ScopedLock lock(ioLock);
    const auto directory = confinedJobDirectory(jobId);
    if (directory == File{} || ! directory.isDirectory())
        return false;
    const auto currentState = readJson(directory.getChildFile("status.json")).getProperty("state", {}).toString();
    if (isTerminalState(currentState) || directory.getChildFile("cancel.json").existsAsFile())
        return false;
    const auto deadlineAtMs = static_cast<int64_t>(static_cast<double>(
        readJson(directory.getChildFile("request.json")).getProperty("deadlineAtMs", 0.0)));
    if (deadlineAtMs > 0 && Time::currentTimeMillis() > deadlineAtMs)
    {
        failJob(jobId, "Helper job exceeded its deadline before completion", "deadline_exceeded");
        return false;
    }
    Array<var> outputs;
    for (const auto& output : outputFiles)
    {
        if (! output.existsAsFile())
            return failJob(jobId, "Required helper output is missing: " + output.getFullPathName(), "output_missing");
        const auto hash = sha256File(output);
        if (hash.isEmpty())
            return failJob(jobId, "Could not hash helper output: " + output.getFullPathName(), "output_hash_failed");
        outputs.add(var(object({
            { "path", output.getFullPathName() },
            { "bytes", static_cast<double>(output.getSize()) },
            { "sha256", hash }
        }).get()));
    }
    const auto result = var(object({
        { "schema", resultSchema },
        { "jobId", jobId },
        { "state", "complete" },
        { "finishedAt", Time::getCurrentTime().toISO8601(true) },
        { "finishedAtMs", static_cast<double>(Time::currentTimeMillis()) },
        { "result", typedResult },
        { "outputs", var(outputs) }
    }).get());
    const auto resultFile = directory.getChildFile("result.json");
    if (! writeJsonAtomic(resultFile, result))
        return false;
    if (! updateStatus(jobId, "complete", 1.0, "Job complete", "complete"))
    {
        resultFile.deleteFile();
        return false;
    }
    if (directory.getChildFile("cancel.json").existsAsFile())
    {
        reconcileCompletedCancellation(jobId);
        return false;
    }
    return true;
}

bool NativeHelperJobService::failJob(const String& jobId, const String& message, const String& code) const
{
    const ScopedLock lock(ioLock);
    const auto directory = confinedJobDirectory(jobId);
    if (directory == File{} || ! directory.isDirectory())
        return false;
    const auto currentState = readJson(directory.getChildFile("status.json")).getProperty("state", {}).toString();
    if (isTerminalState(currentState))
        return false;
    const auto result = var(object({
        { "schema", resultSchema },
        { "jobId", jobId },
        { "state", "failed" },
        { "finishedAt", Time::getCurrentTime().toISO8601(true) },
        { "error", var(object({ { "code", code }, { "message", message.substring(0, 2000) } }).get()) }
    }).get());
    writeJsonAtomic(directory.getChildFile("result.json"), result);
    return updateStatus(jobId, "failed", 1.0, message, "failed");
}

bool NativeHelperJobService::requestCancellation(const String& jobId) const
{
    const ScopedLock lock(ioLock);
    const auto directory = confinedJobDirectory(jobId);
    if (directory == File{} || ! directory.isDirectory())
        return false;
    const auto state = readJson(directory.getChildFile("status.json")).getProperty("state", {}).toString();
    if (isTerminalState(state))
        return false;
    return writeJsonAtomic(directory.getChildFile("cancel.json"), var(object({
        { "schema", "strukture.helper_job_cancel.v1" },
        { "jobId", jobId },
        { "requestedAt", Time::getCurrentTime().toISO8601(true) }
    }).get()));
}

bool NativeHelperJobService::isCancellationRequested(const String& jobId) const
{
    const auto directory = confinedJobDirectory(jobId);
    return directory != File{} && directory.getChildFile("cancel.json").existsAsFile();
}

bool NativeHelperJobService::validateCompletedJob(const String& jobId, String& error) const
{
    const ScopedLock lock(ioLock);
    error.clear();
    const auto directory = confinedJobDirectory(jobId);
    if (directory == File{} || ! directory.isDirectory())
    {
        error = "Helper job directory is missing";
        return false;
    }
    if (directory.getChildFile("cancel.json").existsAsFile())
    {
        error = "Completed helper job has a pending cancellation marker";
        return false;
    }

    const auto result = readJson(directory.getChildFile("result.json"));
    if (result.isVoid()
        || result.getProperty("schema", {}).toString() != resultSchema
        || result.getProperty("jobId", {}).toString() != jobId
        || result.getProperty("state", {}).toString() != "complete")
    {
        error = "Helper result does not match the completed-result contract";
        return false;
    }

    const auto* outputs = result.getProperty("outputs", {}).getArray();
    if (outputs == nullptr || outputs->isEmpty())
    {
        error = "Helper result contains no output identities";
        return false;
    }

    auto rootPath = directory.getFullPathName();
    if (! rootPath.endsWithChar(File::getSeparatorChar()))
        rootPath << File::getSeparatorString();

    for (const auto& output : *outputs)
    {
        const auto path = output.getProperty("path", {}).toString();
        const auto expectedHash = output.getProperty("sha256", {}).toString().toLowerCase();
        const auto expectedBytes = static_cast<int64_t>(static_cast<double>(output.getProperty("bytes", -1.0)));
        const File file(path);
        if (path.isEmpty() || ! file.getFullPathName().startsWith(rootPath))
        {
            error = "Helper output escapes the confined job directory";
            return false;
        }
        if (! file.existsAsFile() || expectedBytes < 0 || file.getSize() != expectedBytes)
        {
            error = "Helper output is missing or has an unexpected size";
            return false;
        }
        if (expectedHash.length() != 64 || sha256File(file).toLowerCase() != expectedHash)
        {
            error = "Helper output SHA-256 does not match the result record";
            return false;
        }
    }
    return true;
}

bool NativeHelperJobService::rejectCompletedJob(const String& jobId,
                                                const String& message,
                                                const String& code) const
{
    const ScopedLock lock(ioLock);
    const auto directory = confinedJobDirectory(jobId);
    if (directory == File{} || ! directory.isDirectory())
        return false;
    const auto currentState = readJson(directory.getChildFile("status.json")).getProperty("state", {}).toString();
    if (currentState != "complete")
        return false;
    const auto nowMs = Time::currentTimeMillis();
    const auto result = var(object({
        { "schema", resultSchema },
        { "jobId", jobId },
        { "state", "failed" },
        { "finishedAt", Time::getCurrentTime().toISO8601(true) },
        { "finishedAtMs", static_cast<double>(nowMs) },
        { "error", var(object({ { "code", code }, { "message", message.substring(0, 2000) } }).get()) }
    }).get());
    const auto status = var(object({
        { "schema", statusSchema },
        { "jobId", jobId },
        { "state", "failed" },
        { "stage", "result_validation" },
        { "progress01", 1.0 },
        { "message", message.substring(0, 1000) },
        { "heartbeatAt", Time::getCurrentTime().toISO8601(true) },
        { "heartbeatAtMs", static_cast<double>(nowMs) },
        { "restartRecoverable", false }
    }).get());
    const auto resultFile = directory.getChildFile("result.json");
    const auto statusFile = directory.getChildFile("status.json");
    const auto originalResult = readJson(resultFile);
    if (! writeJsonAtomic(resultFile, result))
        return false;
    if (! writeJsonAtomic(statusFile, status))
    {
        writeJsonAtomic(resultFile, originalResult);
        return false;
    }
    return true;
}

bool NativeHelperJobService::reconcileCompletedCancellation(const String& jobId,
                                                            const String& message) const
{
    const ScopedLock lock(ioLock);
    const auto directory = confinedJobDirectory(jobId);
    if (directory == File{} || ! directory.isDirectory()
        || ! directory.getChildFile("cancel.json").existsAsFile())
        return false;
    const auto statusFile = directory.getChildFile("status.json");
    const auto resultFile = directory.getChildFile("result.json");
    const auto originalStatus = readJson(statusFile);
    const auto originalResult = readJson(resultFile);
    if (originalStatus.getProperty("state", {}).toString() != "complete")
        return false;
    const auto nowMs = Time::currentTimeMillis();
    const auto cancelledResult = var(object({
        { "schema", resultSchema },
        { "jobId", jobId },
        { "state", "cancelled" },
        { "finishedAt", Time::getCurrentTime().toISO8601(true) },
        { "finishedAtMs", static_cast<double>(nowMs) },
        { "error", var(object({ { "code", "cancelled" }, { "message", message.substring(0, 2000) } }).get()) }
    }).get());
    const auto cancelledStatus = var(object({
        { "schema", statusSchema },
        { "jobId", jobId },
        { "state", "cancelled" },
        { "stage", "cancelled" },
        { "progress01", 1.0 },
        { "message", message.substring(0, 1000) },
        { "heartbeatAt", Time::getCurrentTime().toISO8601(true) },
        { "heartbeatAtMs", static_cast<double>(nowMs) },
        { "restartRecoverable", false }
    }).get());
    if (! writeJsonAtomic(resultFile, cancelledResult))
        return false;
    if (! writeJsonAtomic(statusFile, cancelledStatus))
    {
        writeJsonAtomic(resultFile, originalResult);
        writeJsonAtomic(statusFile, originalStatus);
        return false;
    }
    return true;
}

bool NativeHelperJobService::isTerminalState(const String& state)
{
    return state == "complete" || state == "failed" || state == "cancelled";
}

int NativeHelperJobService::recoverStaleJobs(int64_t staleAfterMs) const
{
    const ScopedLock lock(ioLock);
    staleAfterMs = jmax<int64_t>(1000, staleAfterMs);
    Array<File> directories;
    spoolRoot.findChildFiles(directories, File::findDirectories, false);
    int recovered = 0;
    const auto nowMs = Time::currentTimeMillis();
    for (const auto& directory : directories)
    {
        if (! isSafeIdentifier(directory.getFileName()))
            continue;
        const auto status = readJson(directory.getChildFile("status.json"));
        if (status.isVoid())
            continue;
        const auto state = status.getProperty("state", "missing").toString();
        if (isTerminalState(state))
            continue;
        const auto heartbeatMs = static_cast<int64_t>(static_cast<double>(status.getProperty("heartbeatAtMs", 0.0)));
        const auto request = readJson(directory.getChildFile("request.json"));
        const auto deadlineMs = static_cast<int64_t>(static_cast<double>(request.getProperty("deadlineAtMs", 0.0)));
        if ((heartbeatMs > 0 && nowMs - heartbeatMs > staleAfterMs)
            || (deadlineMs > 0 && nowMs > deadlineMs))
        {
            failJob(directory.getFileName(), "Recovered stale helper job after restart", "stale_job_recovered");
            ++recovered;
        }
    }
    return recovered;
}

} // namespace strukture::helpers
