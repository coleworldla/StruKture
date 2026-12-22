// HelperProcess.cpp — see header.

#include "HelperProcess.h"

#if JUCE_WINDOWS

#ifndef NOMINMAX
 #define NOMINMAX
#endif
#include <windows.h>

#include <vector>

using namespace juce;

namespace strukture {

struct HelperProcess::Handles {
    HANDLE job = nullptr, process = nullptr, output = nullptr;
    ~Handles() {
        if (job != nullptr) CloseHandle(job);   // the last handle to it: KILL_ON_JOB_CLOSE ends what is left
        if (process != nullptr) CloseHandle(process);
        if (output != nullptr) CloseHandle(output);
    }
};

HelperProcess::HelperProcess() = default;
HelperProcess::~HelperProcess() = default;

bool HelperProcess::start(const StringArray& arguments) {
    handles.reset();
    auto h = std::make_unique<Handles>();

    h->job = CreateJobObjectW(nullptr, nullptr);
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits {};
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    if (h->job == nullptr || ! SetInformationJobObject(h->job, JobObjectExtendedLimitInformation, &limits, sizeof limits)) return false;

    SECURITY_ATTRIBUTES inherited {};
    inherited.nLength = sizeof inherited;
    inherited.bInheritHandle = TRUE;
    HANDLE writeEnd = nullptr;
    if (! CreatePipe(&h->output, &writeEnd, &inherited, 0)) return false;
    SetHandleInformation(h->output, HANDLE_FLAG_INHERIT, 0);

    STARTUPINFOW startup {};
    startup.cb = sizeof startup;
    startup.dwFlags = STARTF_USESTDHANDLES;
    startup.hStdOutput = startup.hStdError = writeEnd;

    String line;
    for (auto argument : arguments) {
        if (argument.containsAnyOf("\" ")) argument = argument.replace("\"", "\\\"").quoted();
        line << argument << ' ';
    }
    const std::wstring text = line.trim().toWideCharPointer();
    std::vector<wchar_t> command(text.begin(), text.end());   // CreateProcess may write into it
    command.push_back(0);

    // suspended until it is in the job: whatever it starts is then in it too
    PROCESS_INFORMATION started {};
    const bool ok = CreateProcessW(nullptr, command.data(), nullptr, nullptr, TRUE,
                                   CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT | CREATE_SUSPENDED, nullptr, nullptr, &startup, &started) != FALSE;
    CloseHandle(writeEnd);
    if (! ok) return false;
    h->process = started.hProcess;
    const bool inJob = AssignProcessToJobObject(h->job, started.hProcess) != FALSE;
    if (inJob) ResumeThread(started.hThread);
    else TerminateProcess(started.hProcess, 1);
    CloseHandle(started.hThread);
    if (! inJob) return false;
    handles = std::move(h);
    return true;
}

bool HelperProcess::isRunning() const {
    return handles != nullptr && WaitForSingleObject(handles->process, 0) != WAIT_OBJECT_0;
}

int HelperProcess::readProcessOutput(void* dest, int bytes) {
    DWORD waiting = 0, got = 0;
    if (handles == nullptr || bytes <= 0 || ! PeekNamedPipe(handles->output, nullptr, 0, nullptr, &waiting, nullptr) || waiting == 0) return 0;
    return ReadFile(handles->output, dest, jmin(waiting, static_cast<DWORD>(bytes)), &got, nullptr) ? static_cast<int>(got) : 0;
}

bool HelperProcess::kill() {
    return handles != nullptr && TerminateJobObject(handles->job, 1) != FALSE;
}

bool HelperProcess::leaveChildren() {
    if (handles == nullptr) return false;
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION none {};
    return SetInformationJobObject(handles->job, JobObjectExtendedLimitInformation, &none, sizeof none) != FALSE
        && TerminateProcess(handles->process, 1) != FALSE;
}

uint32 HelperProcess::getExitCode() const {
    DWORD code = 0;
    if (handles != nullptr) GetExitCodeProcess(handles->process, &code);
    return static_cast<uint32>(code);
}

} // namespace strukture

#endif
