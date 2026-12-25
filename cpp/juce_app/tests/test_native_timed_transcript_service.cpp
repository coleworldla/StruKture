#include "../src/NativeTimedTranscriptService.h"

#include <cmath>
#include <iostream>

using namespace juce;

namespace
{
bool expect(bool condition, const char* message)
{
    if (! condition)
        std::cerr << message << "\n";
    return condition;
}
}

int main()
{
    bool ok = true;
    ok = expect(NativeTimedTranscriptService::isAllowedPythonCommand("python"), "python command rejected") && ok;
    ok = expect(NativeTimedTranscriptService::isAllowedPythonCommand("python3"), "python3 command rejected") && ok;
    ok = expect(NativeTimedTranscriptService::isAllowedPythonCommand("python3.11"), "versioned python command rejected") && ok;
    ok = expect(NativeTimedTranscriptService::isAllowedPythonCommand("python.exe"), "python executable rejected") && ok;
    ok = expect(! NativeTimedTranscriptService::isAllowedPythonCommand("cmd.exe"), "non-Python executable accepted") && ok;
    ok = expect(! NativeTimedTranscriptService::isAllowedPythonCommand("python -c"), "Python command string accepted") && ok;

    const auto root = File::getSpecialLocation(File::tempDirectory).getChildFile("StruKture Helper Test");
    const File worker = root.getChildFile("Helpers").getChildFile("strukture_helper_worker.py");
    const File job = root.getChildFile("Helper Jobs").getChildFile("timed_transcript_test");
#if JUCE_WINDOWS
    const String defaultPythonCommand("python");
#else
    const String defaultPythonCommand("python3");
#endif
    const auto arguments = NativeTimedTranscriptService::buildWorkerArguments(
        defaultPythonCommand, worker, job);
    ok = expect(arguments.size() == 4, "worker argument count changed") && ok;
    ok = expect(arguments[0] == defaultPythonCommand, "platform Python command was not preserved") && ok;
    ok = expect(arguments[1] == worker.getFullPathName(), "worker path was not preserved as one argument") && ok;
    ok = expect(arguments[2] == "--job-dir", "fixed job-dir flag missing") && ok;
    ok = expect(arguments[3] == job.getFullPathName(), "job directory was not preserved as one argument") && ok;
    ok = expect(NativeTimedTranscriptService::shouldInterruptForCancellation(true),
                "accepted durable cancellation must interrupt the worker") && ok;
    ok = expect(! NativeTimedTranscriptService::shouldInterruptForCancellation(false),
                "rejected terminal cancellation must not bypass completed-result validation") && ok;

    // the options the page sends: [0.66.0] a second model, and where the words of a passage were heard
    const auto models = File::getSpecialLocation(File::tempDirectory).getNonexistentChildFile("StruKture Transcript Models", "");
    const File first = models.getChildFile("large-v3"), second = models.getChildFile("large-v2");
    ok = expect(first.createDirectory().wasOk() && second.createDirectory().wasOk(), "test model folders") && ok;
    const auto options = [&](const String& more)
    {
        const auto path = [](const File& file) { return JSON::toString(file.getFullPathName()); };
        return JSON::parse("{\"modelPath\": " + path(first) + ", \"modelSha256\": \"" + String::repeatedString("a", 64) + "\""
                           + more.replace("SECOND", path(second)).replace("HASH", String::repeatedString("B", 64)) + "}");
    };
    String error;
    auto plain = NativeTimedTranscriptService::sanitizedOptions(options({}), error);
    ok = expect(error.isEmpty() && plain.getProperty("secondModelPath", "x").toString().isEmpty(), "one model alone was refused or given a second") && ok;
    auto two = NativeTimedTranscriptService::sanitizedOptions(options(", \"secondModelPath\": SECOND, \"secondModelSha256\": \"HASH\""), error);
    ok = expect(error.isEmpty() && two.getProperty("secondModelPath", {}).toString() == second.getFullPathName()
                    && two.getProperty("secondModelSha256", {}).toString() == String::repeatedString("b", 64), "the second model did not reach the worker") && ok;
    NativeTimedTranscriptService::sanitizedOptions(options(", \"secondModelPath\": SECOND"), error);
    ok = expect(error.isNotEmpty(), "a second model without its hash was accepted") && ok;
    // one that is gone is the worker's to leave out, with a word about it: the first model is enough for the song
    NativeTimedTranscriptService::sanitizedOptions(options(", \"secondModelPath\": \"C:/no/such/model\", \"secondModelSha256\": \"HASH\""), error);
    ok = expect(error.isEmpty(), "a second model that is gone stopped the whole job") && ok;
    auto held = NativeTimedTranscriptService::sanitizedOptions(options(
        ", \"mode\": \"align\", \"spans\": [{\"text\": \"paper moons\", \"start\": 1, \"end\": 9, \"hold\": [2.5, -1]}, {\"text\": \"low tide\", \"start\": 9, \"end\": 12}]"), error);
    const auto spans = held.getProperty("spans", {});
    ok = expect(error.isEmpty() && spans.size() == 2, "spans were refused") && ok;
    const auto hold = spans[0].getProperty("hold", {});
    ok = expect(hold.size() == 2 && std::abs(static_cast<double>(hold[0]) - 2.5) < 1e-9 && static_cast<double>(hold[1]) < 0.0,
                "the times the words were heard at did not reach the worker") && ok;
    ok = expect(! spans[1].hasProperty("hold"), "a passage without heard times got some") && ok;
    models.deleteRecursively();

    if (! ok)
        return 1;
    std::cout << "test_native_timed_transcript_service passed\n";
    return 0;
}
