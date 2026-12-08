#include "../src/NativeHelperJobService.h"

#include <iostream>

using namespace juce;
using strukture::helpers::NativeHelperJobService;

namespace
{
bool expect(bool condition, const char* message)
{
    if (! condition)
        std::cerr << message << "\n";
    return condition;
}

bool writeJobStatus(const File& spool,
                    const String& jobId,
                    const String& state,
                    int64_t heartbeatAtMs,
                    bool validContract = true)
{
    const auto directory = spool.getChildFile(jobId);
    if (! directory.createDirectory())
        return false;
    var status(new DynamicObject());
    auto* object = status.getDynamicObject();
    object->setProperty("schema", validContract
        ? "strukture.helper_job_status.v1"
        : "foreign.status.v1");
    object->setProperty("jobId", jobId);
    object->setProperty("state", state);
    object->setProperty("heartbeatAtMs", static_cast<double>(heartbeatAtMs));
    const auto statusWritten = directory.getChildFile("status.json")
        .replaceWithText(JSON::toString(status, true) + "\n");
    if (! validContract)
        return statusWritten;

    var request(new DynamicObject());
    request.getDynamicObject()->setProperty("schema", "strukture.helper_job_request.v1");
    request.getDynamicObject()->setProperty("jobId", jobId);
    request.getDynamicObject()->setProperty("type", "capacity_fixture");
    request.getDynamicObject()->setProperty("createdAtMs", static_cast<double>(heartbeatAtMs - 1));
    return statusWritten
        && directory.getChildFile("request.json")
            .replaceWithText(JSON::toString(request, true) + "\n");
}

bool writeJobLocalArtifactResult(const File& spool, const String& jobId)
{
    const auto directory = spool.getChildFile(jobId);
    const auto artifact = directory.getChildFile("artifacts").getChildFile("timed-transcript.json");
    artifact.getParentDirectory().createDirectory();
    if (! artifact.replaceWithText("{\"schema\":\"strukture.timed_transcript.v1\"}\n"))
        return false;

    var output(new DynamicObject());
    output.getDynamicObject()->setProperty("path", artifact.getFullPathName());
    output.getDynamicObject()->setProperty("bytes", static_cast<double>(artifact.getSize()));
    output.getDynamicObject()->setProperty("sha256", String::repeatedString("0", 64));
    Array<var> outputs { output };
    var result(new DynamicObject());
    result.getDynamicObject()->setProperty("schema", "strukture.helper_job_result.v1");
    result.getDynamicObject()->setProperty("jobId", jobId);
    result.getDynamicObject()->setProperty("state", "complete");
    result.getDynamicObject()->setProperty("finishedAtMs", 1.0);
    result.getDynamicObject()->setProperty("outputs", var(outputs));
    return directory.getChildFile("result.json")
        .replaceWithText(JSON::toString(result, true) + "\n");
}
}

int main()
{
    const auto root = File::getSpecialLocation(File::tempDirectory)
        .getChildFile("strukture_helper_job_test_" + Uuid().toString());
    root.createDirectory();
    const auto source = root.getChildFile("source.wav");
    source.replaceWithText("source-bytes");
    NativeHelperJobService jobs(root.getChildFile("spool"));

    bool ok = true;
    ok = expect(! NativeHelperJobService::isSafeIdentifier("../escape"), "unsafe identifiers must fail") && ok;
    ok = expect(jobs.getJobDirectory("../escape") == File{}, "unsafe job path must not resolve") && ok;

    var options(new DynamicObject());
    options.getDynamicObject()->setProperty("model", "test-model");
    const auto jobId = jobs.createJob("stem_separation", source, options, 60 * 1000);
    ok = expect(jobId.isNotEmpty(), "job creation failed") && ok;
    ok = expect(jobs.getJobDirectory(jobId).isAChildOf(jobs.getSpoolRoot()), "job escaped spool root") && ok;
    auto status = jobs.getStatus(jobId);
    ok = expect(status.getProperty("state", "") == "queued", "new job must be queued") && ok;

    ok = expect(jobs.updateStatus(jobId, "running", 0.5, "working", "separating"), "status update failed") && ok;
    status = jobs.getStatus(jobId);
    ok = expect(status.getProperty("state", "") == "running", "running state not persisted") && ok;
    ok = expect(status.getProperty("stage", "") == "separating", "stage not persisted") && ok;
    ok = expect(static_cast<double>(status.getProperty("progress01", 0.0)) == 0.5, "progress not persisted") && ok;
    ok = expect(! jobs.updateStatus(jobId, "queued", 0.1, "illegal rewind"), "illegal state rewind must fail") && ok;

    const auto output = jobs.getJobDirectory(jobId).getChildFile("artifacts").getChildFile("output.wav");
    output.getParentDirectory().createDirectory();
    output.replaceWithText("output-bytes");
    Array<File> outputs { output };
    var typedResult(new DynamicObject());
    typedResult.getDynamicObject()->setProperty("artifactType", "test");
    ok = expect(jobs.completeJob(jobId, typedResult, outputs), "completion failed") && ok;
    status = jobs.getStatus(jobId);
    ok = expect(status.getProperty("state", "") == "complete", "completed state not persisted") && ok;
    const auto result = status.getProperty("result", var());
    const auto resultOutputs = result.getProperty("outputs", var());
    ok = expect(resultOutputs.isArray() && resultOutputs.getArray()->size() == 1, "output identity missing") && ok;
    if (resultOutputs.isArray() && ! resultOutputs.getArray()->isEmpty())
    {
        const auto hash = resultOutputs.getArray()->getReference(0).getProperty("sha256", "").toString();
        ok = expect(hash.length() == 64, "output SHA-256 missing") && ok;
    }
    String validationError;
    ok = expect(jobs.validateCompletedJob(jobId, validationError), "completed helper outputs did not validate") && ok;
    output.replaceWithText("tampered-output");
    ok = expect(! jobs.validateCompletedJob(jobId, validationError), "tampered helper output must fail validation") && ok;
    ok = expect(jobs.rejectCompletedJob(jobId, validationError), "invalid completed output was not rejected") && ok;
    status = jobs.getStatus(jobId);
    ok = expect(status.getProperty("state", "") == "failed", "rejected output must become failed") && ok;
    ok = expect(! jobs.requestCancellation(jobId), "terminal jobs must not receive cancellation markers") && ok;
    ok = expect(! jobs.isCancellationRequested(jobId), "completed job gained a cancellation marker") && ok;

    const auto cancelJobId = jobs.createJob("timed_transcript", source, options, 60 * 1000);
    ok = expect(cancelJobId.isNotEmpty(), "cancel test job creation failed") && ok;
    ok = expect(jobs.requestCancellation(cancelJobId), "cancellation request failed") && ok;
    ok = expect(jobs.isCancellationRequested(cancelJobId), "cancellation marker not observed") && ok;
    ok = expect(! jobs.completeJob(cancelJobId, typedResult, outputs), "cancelled job must not complete") && ok;

    const auto racedJobId = jobs.createJob("timed_transcript", source, options, 60 * 1000);
    const auto racedOutput = jobs.getJobDirectory(racedJobId).getChildFile("artifacts").getChildFile("result.json");
    racedOutput.getParentDirectory().createDirectory();
    racedOutput.replaceWithText("valid-before-race");
    ok = expect(jobs.updateStatus(racedJobId, "running", 0.5, "working"), "race test did not start") && ok;
    ok = expect(jobs.completeJob(racedJobId, typedResult, Array<File> { racedOutput }), "race test did not complete") && ok;
    jobs.getJobDirectory(racedJobId).getChildFile("cancel.json").replaceWithText("{}");
    ok = expect(! jobs.validateCompletedJob(racedJobId, validationError), "completed job with cancel marker validated") && ok;
    ok = expect(jobs.reconcileCompletedCancellation(racedJobId), "completed cancellation race was not reconciled") && ok;
    ok = expect(jobs.getStatus(racedJobId).getProperty("state", "") == "cancelled", "reconciled race is not cancelled") && ok;

    const auto capacitySpool = root.getChildFile("capacity-spool");
    NativeHelperJobService capacityJobs(capacitySpool);
    for (int index = 0; index < 299; ++index)
    {
        const auto id = "terminal_" + String(index).paddedLeft('0', 3);
        ok = expect(writeJobStatus(capacitySpool, id, "complete", 1000 + index),
                    "could not create terminal capacity fixture") && ok;
    }
    ok = expect(writeJobStatus(capacitySpool, "artifact_terminal", "complete", 1)
                    && writeJobLocalArtifactResult(capacitySpool, "artifact_terminal"),
                "could not create artifact-owning terminal fixture") && ok;
    for (int index = 0; index < 211; ++index)
    {
        const auto id = "active_" + String(index).paddedLeft('0', 3);
        ok = expect(writeJobStatus(capacitySpool, id, "running", 5000 + index),
                    "could not create active capacity fixture") && ok;
    }
    ok = expect(writeJobStatus(capacitySpool, "foreign_record", "complete", 1, false),
                "could not create foreign capacity fixture") && ok;

    const auto invalidCapacityJobId = capacityJobs.createJob(
        "stem_separation", root.getChildFile("missing-source.wav"), options, 60 * 1000);
    ok = expect(invalidCapacityJobId.isEmpty(), "invalid capacity request unexpectedly created a job") && ok;
    ok = expect(capacitySpool.getChildFile("terminal_000").isDirectory(),
                "invalid capacity request pruned terminal history") && ok;

    const auto capacityJobId = capacityJobs.createJob("stem_separation", source, options, 60 * 1000);
    ok = expect(capacityJobId.isNotEmpty(), "old terminal records were not pruned at capacity") && ok;
    for (int index = 0; index < 43; ++index)
    {
        const auto id = "terminal_" + String(index).paddedLeft('0', 3);
        ok = expect(! capacitySpool.getChildFile(id).exists(), "an oldest terminal record was retained") && ok;
    }
    for (int index = 43; index < 299; ++index)
    {
        const auto id = "terminal_" + String(index).paddedLeft('0', 3);
        ok = expect(capacitySpool.getChildFile(id).isDirectory(), "a recent terminal record was pruned") && ok;
    }
    for (int index = 0; index < 211; ++index)
    {
        const auto id = "active_" + String(index).paddedLeft('0', 3);
        ok = expect(capacitySpool.getChildFile(id).isDirectory(), "an active job was pruned") && ok;
    }
    ok = expect(capacitySpool.getChildFile("foreign_record").isDirectory(),
                "an unknown spool directory was pruned") && ok;
    ok = expect(capacitySpool.getChildFile("artifact_terminal").isDirectory(),
                "a terminal job owning its canonical artifact was pruned") && ok;

    // Fill the remaining headroom with active records. With exactly the
    // retained 256 prunable terminal records plus one artifact-owning terminal,
    // capacity must fail closed instead of deleting recent, active, artifact,
    // or unknown records.
    for (int index = 211; index < 253; ++index)
    {
        const auto id = "active_" + String(index).paddedLeft('0', 3);
        ok = expect(writeJobStatus(capacitySpool, id, "processing", 6000 + index),
                    "could not fill active capacity fixture") && ok;
    }
    const auto blockedJobId = capacityJobs.createJob("timed_transcript", source, options, 60 * 1000);
    ok = expect(blockedJobId.isEmpty(), "capacity gate deleted the retained terminal window") && ok;
    ok = expect(capacitySpool.getChildFile("terminal_043").isDirectory(),
                "capacity gate pruned inside the recent terminal window") && ok;
    ok = expect(capacitySpool.getChildFile("active_252").isDirectory(),
                "capacity gate pruned an active record") && ok;
    ok = expect(capacitySpool.getChildFile("foreign_record").isDirectory(),
                "capacity gate pruned an unknown record") && ok;
    ok = expect(capacitySpool.getChildFile("artifact_terminal").isDirectory(),
                "capacity gate pruned a job-local canonical artifact") && ok;

    root.deleteRecursively();
    if (! ok)
        return 1;
    std::cout << "test_native_helper_job_service passed\n";
    return 0;
}
