// test_lightact_export_service.cpp - the host side of Export to LightAct: what may be started, with
// which arguments, which files a request may name - and one real helper job when a Python is around.

#include "LightActExportService.h"

#include <iostream>

using strukture::lightact::LightActExportService;
using juce::File;
using juce::String;
using juce::var;

namespace {
int failures = 0;
void check(bool ok, const char* what) {
    if (! ok) { ++failures; std::cerr << "FAIL: " << what << "\n"; }
}

var request(std::initializer_list<std::pair<juce::Identifier, var>> props) {
    juce::DynamicObject::Ptr o = new juce::DynamicObject();
    for (const auto& p : props) o->setProperty(p.first, p.second);
    return var(o.get());
}

var fileRef(const String& name) { return request({ { "$file", name } }); }
}

int main() {
    // 1. job ids and commands
    check(LightActExportService::isSafeJobId("20260918T120000_ab12cd34"), "a generated job id is safe");
    check(! LightActExportService::isSafeJobId("../../evil"), "a path is not a job id");
    check(! LightActExportService::isSafeJobId("short"), "too short is not a job id");
    check(! LightActExportService::isSafeJobId("-rf_something_long"), "a leading dash is refused (it would read as an option)");
    check(! LightActExportService::isSafeJobId("job id with spaces"), "spaces are refused");
    for (const auto* c : { "selftest", "catalog", "bindings", "notch-profile", "curve-keys", "validate", "export", "recover" })
        check(LightActExportService::isAllowedCommand(c), "the helper's commands are allowed");
    check(! LightActExportService::isAllowedCommand("apply"), "anything else is not");
    check(! LightActExportService::isAllowedCommand(""), "an empty command is not");

    // 2. only a Python interpreter may run the fixed worker
    check(LightActExportService::isAllowedPythonCommand("python"), "python");
    check(LightActExportService::isAllowedPythonCommand("python3"), "python3");
    check(LightActExportService::isAllowedPythonCommand("C:\\Users\\Show User\\venv\\Scripts\\python.exe"), "a venv interpreter with spaces in its path");
    check(LightActExportService::isAllowedPythonCommand("/usr/bin/python3.12"), "python3.12");
    check(! LightActExportService::isAllowedPythonCommand("cmd.exe"), "not cmd");
    check(! LightActExportService::isAllowedPythonCommand("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"), "not powershell");
    check(! LightActExportService::isAllowedPythonCommand("python3.evil"), "not python3.<letters>");
    check(! LightActExportService::isAllowedPythonCommand("python -c import os"), "not an interpreter with arguments smuggled in");
    check(! LightActExportService::isAllowedPythonCommand(""), "not empty");
    {
        String error;
        check(LightActExportService::resolvePythonCommand("C:\\nowhere\\python.exe", error).isEmpty() && error.isNotEmpty(), "a configured interpreter that does not exist is an error, not a fallback");
    }

    // 3. the argument array: no shell, fixed worker, files inside the job folder
    const auto scratch = File::getSpecialLocation(File::tempDirectory).getChildFile("strukture-lightact-test-" + String(juce::Random::getSystemRandom().nextInt(1000000)));
    scratch.createDirectory();
    {
        const auto args = LightActExportService::buildArguments("python", scratch.getChildFile("strukture_lightact.py"), scratch);
        check(args.size() == 8 && args[0] == "python" && args[2] == "--request" && args[4] == "--result" && args[6] == "--cancel-flag", "python worker --request --result --cancel-flag");
        check(File(args[3]).getParentDirectory() == scratch && File(args[5]).getFileName() == "result.json", "request and result live in the job folder");
    }

    // 4. $file references never leave the job folder and must exist
    {
        String error;
        scratch.getChildFile("package.json").replaceWithText("{}");
        const auto ok = LightActExportService::resolveRequest(request({ { "command", "export" }, { "project", "C:/Show/Show.la" }, { "package", fileRef("package.json") } }), scratch, error);
        check(ok.isObject() && error.isEmpty(), "a job file reference resolves");
        check(File(ok.getProperty("package", {}).toString()) == scratch.getChildFile("package.json"), "... to the file inside the job folder");
        check(ok.getProperty("project", {}).toString() == "C:/Show/Show.la", "plain values pass through");
        for (const auto* bad : { "../package.json", "..\\package.json", "C:/Windows/win.ini", "sub/package.json", ".hidden", "" }) {
            const auto r = LightActExportService::resolveRequest(request({ { "command", "export" }, { "package", fileRef(bad) } }), scratch, error);
            check(r.isVoid() && error.isNotEmpty(), "a reference that is not a plain file name is refused");
        }
        check(LightActExportService::resolveRequest(request({ { "command", "export" }, { "package", fileRef("missing.json") } }), scratch, error).isVoid(), "a file that was not written is refused");
        check(LightActExportService::resolveRequest(request({ { "command", "rm -rf" } }), scratch, error).isVoid(), "an unknown command is refused before anything starts");
        check(LightActExportService::resolveRequest(var("export"), scratch, error).isVoid(), "a request that is not an object is refused");
    }

    // 5. progress is the last complete JSON line; anything else on stdout is ignored
    {
        const auto p = LightActExportService::lastProgress("warming up\n{\"progress\": 0.2, \"stage\": \"validating\", \"message\": \"a\"}\nnoise\n{\"progress\": 0.5, \"stage\": \"backing_up\", \"message\": \"writing the verified backup\"}\n{\"progress\": 0.9, \"stage\": \"wri");
        check(p.isObject() && static_cast<double>(p.getProperty("progress", 0.0)) == 0.5 && p.getProperty("stage", {}).toString() == "backing_up", "the last COMPLETE progress line wins over a torn one");
        check(LightActExportService::lastProgress("no json here").isVoid(), "no progress yet is void");
    }

    // 6. jobs: unknown ids, a job cannot start twice, a job that was never started reports 'created'
    {
        LightActExportService service;
        check(! static_cast<bool>(service.getStatus("20260918T120000_deadbeef").getProperty("ok", true)), "an unknown job is an error");
        check(! static_cast<bool>(service.start("../x", request({ { "command", "selftest" } }), {}).getProperty("ok", true)), "a bad job id is refused");
        const auto job = service.createJob();
        check(static_cast<bool>(job.getProperty("ok", false)) && File(job.getProperty("dir", {}).toString()).isDirectory(), "a job gets its own folder");
        check(service.getStatus(job.getProperty("jobId", {}).toString()).getProperty("state", {}).toString() == "created", "... and starts as created");
        check(! static_cast<bool>(service.openProject("C:/nowhere/LightAct.exe", "C:/nowhere/Show.la").getProperty("ok", true)), "LightAct is never started from a path that does not exist");
        File(job.getProperty("dir", {}).toString()).deleteRecursively();
    }

    // 7. a real helper job, when this machine has the helper sources and a Python
    {
        const File sources(STRUKTURE_LIGHTACT_HELPER_SOURCE_DIR);
        const auto helpers = File::getSpecialLocation(File::currentExecutableFile).getParentDirectory().getChildFile("Helpers/lightact");
        juce::ChildProcess probe;
#if JUCE_WINDOWS
        const juce::StringArray version { "python", "--version" };
#else
        const juce::StringArray version { "python3", "--version" };
#endif
        const bool havePython = probe.start(version) && probe.waitForProcessToFinish(10000) && probe.getExitCode() == 0;
        if (havePython && sources.getChildFile("strukture_lightact.py").existsAsFile()) {
            helpers.getChildFile("lightact_adapter").createDirectory();
            for (const auto* name : { "strukture_lightact.py", "la_transaction.py", "la_bindings.py", "la_reference.py", "la_timelines.py", "la_timeline_format.py", "la_open_layer.py", "notch_profile.py" })
                sources.getChildFile(name).copyFileTo(helpers.getChildFile(name));
            for (const auto* name : { "__init__.py", "curve_import.py", "strukture_native.py", "lightact.curve-import.v1.schema.json", "LICENSE" })
                sources.getChildFile("lightact_adapter").getChildFile(name).copyFileTo(helpers.getChildFile("lightact_adapter").getChildFile(name));
            LightActExportService service;
#if JUCE_MAC
            // the app looks inside its bundle; this test executable has none
            service.workerOverride = helpers.getChildFile("strukture_lightact.py");
#endif
            check(static_cast<bool>(service.status({}).getProperty("available", false)), "the helper is available once it sits beside the executable");
            const auto job = service.createJob();
            const auto id = job.getProperty("jobId", {}).toString();
            check(static_cast<bool>(service.start(id, request({ { "command", "selftest" } }), {}).getProperty("ok", false)), "the job starts");
            check(! static_cast<bool>(service.start(id, request({ { "command", "selftest" } }), {}).getProperty("ok", true)), "... and cannot be started twice");
            String state;
            for (int i = 0; i < 600; ++i) { state = service.getStatus(id).getProperty("state", {}).toString(); if (state != "running") break; juce::Thread::sleep(50); }
            check(state == "done", "the helper answered");
            const auto result = juce::JSON::parse(File(service.getStatus(id).getProperty("resultPath", {}).toString()).loadFileAsString());
            check(static_cast<bool>(result.getProperty("ok", false)), "selftest is ok");
            check(static_cast<bool>(result.getProperty("result", {}).getProperty("vendored_intact", false)), "the vendored adapter beside the executable is byte-identical to what was measured");
            std::cout << "  helper: python " << result.getProperty("result", {}).getProperty("python", {}).toString() << " · writer " << result.getProperty("result", {}).getProperty("adapter_writer_version", {}).toString() << "\n";

            // a helper-level refusal is still a finished job with the helper's own code
            const auto bad = service.createJob();
            const auto badId = bad.getProperty("jobId", {}).toString();
            service.start(badId, request({ { "command", "catalog" }, { "project", scratch.getChildFile("missing.la").getFullPathName() } }), {});
            for (int i = 0; i < 600; ++i) { state = service.getStatus(badId).getProperty("state", {}).toString(); if (state != "running") break; juce::Thread::sleep(50); }
            const auto refusal = juce::JSON::parse(File(service.getStatus(badId).getProperty("resultPath", {}).toString()).loadFileAsString());
            check(state == "done" && ! static_cast<bool>(refusal.getProperty("ok", true)) && refusal.getProperty("error", {}).getProperty("code", {}).toString() == "INVALID_REQUEST", "a refusal arrives as a result with a code, not as a crash");
            helpers.deleteRecursively();                                 // only what this test put there
        } else {
            std::cout << "  (no python or no helper sources here: the real-helper part is skipped)\n";
        }
    }

    scratch.deleteRecursively();
    if (failures == 0) std::cout << "lightact_export_service: ok\n";
    return failures == 0 ? 0 : 1;
}
