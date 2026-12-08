// MachineHealth.h — the machine readings SHOW CHECK's machine checks ask the host for [0.40.0]: how busy the computer's CPUs
// are (a ring of whole-machine CPU times, sampled once a second by the 4 Hz UI timer) and the drives a show's files live on
// (present, free and total bytes, fixed / removable / network). juce_core only; the platform calls are in the .cpp.
//
// WebBridge wraps them as "machineLoad" (synchronous) and "fsVolumes" (a worker thread: an unplugged drive can take a while
// to answer, and on Windows it must never raise "There is no disk in the drive" over the show).

#pragma once

#include <juce_core/juce_core.h>

#include <cstdint>
#include <functional>
#include <vector>

namespace strukture::machine {

/** whole-machine CPU time since some fixed instant, in the platform's own units: busy and busy + idle */
struct CpuTimes {
    uint64_t busy = 0, total = 0;
};

/** GetSystemTimes' three counters (each a FILETIME as one number): its kernel time includes the idle time */
CpuTimes fromWindowsTimes(uint64_t idle, uint64_t kernel, uint64_t user) noexcept;

/** host_statistics' tick counters (32-bit, they wrap) */
struct MacTicks {
    uint32_t user = 0, system = 0, idle = 0, nice = 0;
};
/** each counter's modular delta since `last` added into the 64-bit totals (busy = user + system + nice; total = busy + idle);
    the first call only primes `last` */
void accumulateMacTicks(const MacTicks& now, MacTicks& last, CpuTimes& totals, bool& primed) noexcept;

/** Δbusy / Δtotal between two readings, clamped 0..1; 0 when no time passed */
double busyFraction(const CpuTimes& a, const CpuTimes& b) noexcept;

/** the machine's CPU times now; false where the platform has no reading */
bool readCpuTimes(CpuTimes& out);

/** The last minute of CPU readings, one a second or slower. */
class CpuLoadRing {
public:
    static constexpr size_t kCapacity = 62;

    /** a reading taken at `atMs`; one less than 500 ms after the previous is dropped */
    void add(double atMs, const CpuTimes& times);
    /** { now, avg10, avg60, peak60, seconds } — fractions 0..1; seconds = how much of the last minute the ring covers.
        Fewer than two readings: all zeros. */
    juce::var stats() const;
    size_t size() const noexcept { return samples.size(); }

private:
    struct Sample { double atMs = 0.0; CpuTimes times; };
    /** the oldest kept reading at or after `fromMs`, else the oldest kept (index into samples) */
    size_t firstAtOrAfter(double fromMs) const noexcept;
    std::vector<Sample> samples;
};

/** The drive a path lives on. */
struct VolumeInfo {
    juce::String path, root, label, kind, error;
    bool present = false;
    juce::int64 freeBytes = 0, totalBytes = 0;
};

/** The drive under `path` (which need not exist yet): present, its root, label, kind ("fixed" | "removable" | "network" |
    "optical" | "unknown"), the bytes free to this user and its size. An unplugged drive is present: false. Never raises a
    system dialog on Windows. */
VolumeInfo volumeOf(const juce::String& path);
/** { path, present, root, label, kind, freeBytes, totalBytes, error? } */
juce::var volumeToVar(const VolumeInfo& volume);

/** two mount paths name the same place, compared as the drive compares names: case-insensitively, and on the Mac with Unicode
    normalisation folded too (a composed and a decomposed "é" are one name) [0.40.0] */
bool sameMountPath(const juce::String& a, const juce::String& b);

/** Windows [0.40.0]: a junction or link whose folder could not be reached — is the drive root its target names asked again
    ("E:\", "\\server\share\", "" none)? A local letter is (a quick answer, here or not); a share, or a letter mapped to one
    (`isNetworkLetter`, asked of letters only), never is — the folder's own ask has just waited out its network timeout. */
bool asksLinkTargetAgain(const juce::String& targetRoot, const std::function<bool(const juce::String&)>& isNetworkLetter);

/** Windows: while it lives, a drive with no disk in it fails quietly on this thread instead of raising a system dialog
    (SetThreadErrorMode); elsewhere nothing. */
class QuietDriveErrors {
public:
    QuietDriveErrors();
    ~QuietDriveErrors();
    QuietDriveErrors(const QuietDriveErrors&) = delete;
    QuietDriveErrors& operator=(const QuietDriveErrors&) = delete;

private:
    unsigned int previous = 0;
    bool active = false;
};

} // namespace strukture::machine
