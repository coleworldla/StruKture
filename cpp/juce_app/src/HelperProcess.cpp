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

#else

#include <cerrno>
#include <csignal>
#include <fcntl.h>
#include <mutex>
#include <spawn.h>
#include <sys/wait.h>
#include <unistd.h>
#include <vector>

extern char** environ;

using namespace juce;

namespace strukture {

struct HelperProcess::Handles {
    pid_t pid = -1;                 // also its process group
    int output = -1;
    bool keepChildren = false;
    mutable std::mutex lock;        // kill() comes from any thread, and a pid that was waited for may be another program's
    mutable bool ended = false;
    mutable int status = 0;

    /** whether it still runs; the first time it does not, its exit status is kept */
    bool alive() const {
        if (ended) return false;
        const auto r = ::waitpid(pid, &status, WNOHANG);
        if (r == 0 || (r < 0 && errno == EINTR)) return true;
        ended = true;
        if (r < 0) status = 1 << 8;
        return false;
    }
    ~Handles() {
        if (pid > 0 && ! keepChildren) ::killpg(pid, SIGKILL);
        if (output >= 0) ::close(output);
        if (pid > 0 && ! ended) while (::waitpid(pid, &status, 0) < 0 && errno == EINTR) {}   // killed: at once
    }
};

HelperProcess::HelperProcess() = default;
HelperProcess::~HelperProcess() = default;

bool HelperProcess::start(const StringArray& arguments) {
    handles.reset();
    if (arguments.isEmpty()) return false;
    int ends[2] { -1, -1 };
    if (::pipe(ends) != 0) return false;
    for (const int end : ends) ::fcntl(end, F_SETFD, FD_CLOEXEC);
    ::fcntl(ends[0], F_SETFL, O_NONBLOCK);

    posix_spawn_file_actions_t files;
    posix_spawn_file_actions_init(&files);
    posix_spawn_file_actions_addopen(&files, STDIN_FILENO, "/dev/null", O_RDONLY, 0);
    posix_spawn_file_actions_adddup2(&files, ends[1], STDOUT_FILENO);
    posix_spawn_file_actions_adddup2(&files, ends[1], STDERR_FILENO);

    posix_spawnattr_t how;
    posix_spawnattr_init(&how);
    short flags = POSIX_SPAWN_SETPGROUP | POSIX_SPAWN_SETSIGDEF | POSIX_SPAWN_SETSIGMASK;
   #ifdef POSIX_SPAWN_CLOEXEC_DEFAULT
    flags |= POSIX_SPAWN_CLOEXEC_DEFAULT;   // none of StruKture's sockets and files goes to it
   #endif
    posix_spawnattr_setpgroup(&how, 0);
    sigset_t normal, none;
    sigemptyset(&normal);
    sigaddset(&normal, SIGPIPE);            // Main.cpp ignores it for StruKture itself; a program it starts must not inherit that
    sigemptyset(&none);
    posix_spawnattr_setsigdefault(&how, &normal);
    posix_spawnattr_setsigmask(&how, &none);
    posix_spawnattr_setflags(&how, flags);

    std::vector<char*> argv;
    for (const auto& argument : arguments) argv.push_back(const_cast<char*>(argument.toRawUTF8()));
    argv.push_back(nullptr);
    pid_t pid = -1;
    const bool ok = ::posix_spawnp(&pid, argv[0], &files, &how, argv.data(), environ) == 0;
    posix_spawn_file_actions_destroy(&files);
    posix_spawnattr_destroy(&how);
    ::close(ends[1]);
    if (! ok) { ::close(ends[0]); return false; }

    handles = std::make_unique<Handles>();
    handles->pid = pid;
    handles->output = ends[0];
    return true;
}

bool HelperProcess::isRunning() const {
    if (handles == nullptr) return false;
    const std::lock_guard<std::mutex> sl(handles->lock);
    return handles->alive();
}

int HelperProcess::readProcessOutput(void* dest, int bytes) {
    if (handles == nullptr || bytes <= 0) return 0;
    const auto n = ::read(handles->output, dest, static_cast<size_t>(bytes));
    return n > 0 ? static_cast<int>(n) : 0;
}

bool HelperProcess::kill() {
    if (handles == nullptr) return false;
    const std::lock_guard<std::mutex> sl(handles->lock);
    return ::killpg(handles->pid, SIGKILL) == 0;
}

bool HelperProcess::leaveChildren() {
    if (handles == nullptr) return false;
    const std::lock_guard<std::mutex> sl(handles->lock);
    handles->keepChildren = true;
    return handles->alive() && ::kill(handles->pid, SIGKILL) == 0;
}

uint32 HelperProcess::getExitCode() const {
    if (handles == nullptr) return 0;
    const std::lock_guard<std::mutex> sl(handles->lock);
    if (handles->alive()) return 0;
    return static_cast<uint32>(WIFEXITED(handles->status) ? WEXITSTATUS(handles->status) : 128 + WTERMSIG(handles->status));
}

} // namespace strukture

#endif
