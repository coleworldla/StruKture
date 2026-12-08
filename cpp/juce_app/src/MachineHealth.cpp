// MachineHealth.cpp — see header.

#include "MachineHealth.h"
#include "NativeFileStore.h"

#include <algorithm>
#include <cmath>
#include <mutex>

#if JUCE_WINDOWS
 #ifndef NOMINMAX
  #define NOMINMAX
 #endif
 #include <windows.h>
 #include <winioctl.h>
 #include <cstring>
 #include <string>
#elif JUCE_MAC
 #include <CoreFoundation/CoreFoundation.h>
 #include <mach/mach.h>
 #include <sys/param.h>
 #include <sys/mount.h>
#endif

namespace strukture::machine {

#if JUCE_WINDOWS
namespace {
/** where a folder really is: through a junction or a symbolic link to its target ("E:\StruKture\", "\\server\share\x\"); the
    folder itself when that cannot be told */
juce::String finalFolderOf(const juce::String& folder) {
    const HANDLE h = CreateFileW(folder.toWideCharPointer(), 0, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr,
                                 OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, nullptr);
    if (h == INVALID_HANDLE_VALUE) return folder;
    std::vector<wchar_t> buffer(32768, 0);
    const DWORD n = GetFinalPathNameByHandleW(h, buffer.data(), static_cast<DWORD>(buffer.size()), FILE_NAME_NORMALIZED | VOLUME_NAME_DOS);
    CloseHandle(h);
    if (n == 0 || n >= buffer.size()) return folder;
    juce::String out(buffer.data());
    if (out.startsWith("\\\\?\\UNC\\")) out = "\\\\" + out.substring(8);
    else if (out.startsWith("\\\\?\\")) out = out.substring(4);
    if (!out.endsWithChar('\\')) out << "\\";
    return out;
}

/** a folder path without its trailing separators ("C:\" keeps its own) */
juce::String withoutTrailingSlash(const juce::String& folder) {
    juce::String path = folder;
    while (path.length() > 3 && path.endsWithChar('\\')) path = path.dropLastCharacters(1);
    return path;
}

/** the folder itself is a junction, a symbolic link or a mounted folder (its own attributes: the link is not followed) */
bool isReparseFolder(const juce::String& folder) {
    const DWORD attributes = GetFileAttributesW(withoutTrailingSlash(folder).toWideCharPointer());
    return attributes != INVALID_FILE_ATTRIBUTES && (attributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0;
}

/** the drive root a junction or an absolute symbolic link names ("E:\", "\\server\share\"), read from the link itself, so it
    is there when the drive it points to is not; "" when `folder` is no such link, or its target names no drive (a volume
    mounted in a folder points at a volume GUID, a relative link at a path beside it) */
juce::String linkTargetRootOf(const juce::String& folder) {
    const juce::String path = withoutTrailingSlash(folder);
    const HANDLE h = CreateFileW(path.toWideCharPointer(), 0, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr,
                                 OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
    if (h == INVALID_HANDLE_VALUE) return {};
    std::vector<uint8_t> data(MAXIMUM_REPARSE_DATA_BUFFER_SIZE, 0);
    DWORD got = 0;
    const BOOL read = DeviceIoControl(h, FSCTL_GET_REPARSE_POINT, nullptr, 0, data.data(), static_cast<DWORD>(data.size()), &got, nullptr);
    CloseHandle(h);
    // REPARSE_DATA_BUFFER (the driver kit's): tag, data length, reserved, then the substitute name's offset and length (bytes,
    // into the path buffer) — the path buffer at 16 for a junction, at 20 (after its flags) for a symbolic link
    if (!read || got < 20) return {};
    DWORD tag = 0;
    std::memcpy(&tag, data.data(), sizeof tag);
    const auto word = [&data](size_t at) { uint16_t v = 0; std::memcpy(&v, data.data() + at, sizeof v); return static_cast<size_t>(v); };
    size_t pathAt = 0;
    if (tag == IO_REPARSE_TAG_MOUNT_POINT) {
        pathAt = 16;
    } else if (tag == IO_REPARSE_TAG_SYMLINK) {
        uint32_t flags = 0;
        std::memcpy(&flags, data.data() + 16, sizeof flags);
        if ((flags & 1u) != 0) return {};   // SYMLINK_FLAG_RELATIVE
        pathAt = 20;
    } else {
        return {};
    }
    const size_t offset = word(8), length = word(10);
    if (pathAt + offset + length > got || length < 2) return {};
    std::wstring name(length / 2, L'\0');
    std::memcpy(name.data(), data.data() + pathAt + offset, length);
    juce::String target(name.c_str());
    // "\??\E:\StruKture" · "\??\UNC\server\share\x" · "\??\Volume{…}\" (no drive letter to name)
    if (target.startsWith("\\??\\")) target = target.substring(4);
    if (target.length() >= 2 && juce::CharacterFunctions::isLetter(target[0]) && target[1] == ':')
        return target.substring(0, 2).toUpperCase() + "\\";
    if (target.startsWithIgnoreCase("UNC\\")) {
        const juce::String rest = target.substring(4);
        const int serverEnd = rest.indexOfChar('\\');
        if (serverEnd <= 0) return {};
        const int shareEnd = rest.indexOfChar(serverEnd + 1, '\\');
        return "\\\\" + (shareEnd > serverEnd + 1 ? rest.substring(0, shareEnd) : rest) + "\\";
    }
    return {};
}
} // namespace
#endif

bool asksLinkTargetAgain(const juce::String& targetRoot, const std::function<bool(const juce::String&)>& isNetworkLetter) {
    const bool letter = targetRoot.length() == 3 && juce::CharacterFunctions::isLetter(targetRoot[0]) && targetRoot[1] == ':'
                        && targetRoot[2] == '\\';
    return letter && !(isNetworkLetter && isNetworkLetter(targetRoot));
}

bool sameMountPath(const juce::String& a, const juce::String& b) {
   #if JUCE_MAC
    // APFS / HFS+ volumes are case- and normalisation-insensitive by default: "/Volumes/showssd" and a composed "é" name the
    // same mount as "/Volumes/ShowSSD" and a decomposed one
    const auto cf = [](const juce::String& s) {
        return CFStringCreateWithCString(kCFAllocatorDefault, s.toRawUTF8(), kCFStringEncodingUTF8);
    };
    const CFStringRef x = cf(a), y = cf(b);
    bool same = false;
    if (x != nullptr && y != nullptr) same = CFStringCompare(x, y, kCFCompareCaseInsensitive | kCFCompareNonliteral) == kCFCompareEqualTo;
    if (x != nullptr) CFRelease(x);
    if (y != nullptr) CFRelease(y);
    return same;
   #else
    return a.equalsIgnoreCase(b);
   #endif
}

CpuTimes fromWindowsTimes(uint64_t idle, uint64_t kernel, uint64_t user) noexcept {
    // GetSystemTimes: the kernel time counts the idle time too
    const uint64_t total = kernel + user;
    return CpuTimes { total >= idle ? total - idle : 0, total };
}

void accumulateMacTicks(const MacTicks& now, MacTicks& last, CpuTimes& totals, bool& primed) noexcept {
    if (!primed) {
        last = now;
        primed = true;
        return;
    }
    // 32-bit counters: the modular difference is right across a wrap
    const uint64_t user = static_cast<uint32_t>(now.user - last.user);
    const uint64_t system = static_cast<uint32_t>(now.system - last.system);
    const uint64_t idle = static_cast<uint32_t>(now.idle - last.idle);
    const uint64_t nice = static_cast<uint32_t>(now.nice - last.nice);
    const uint64_t busy = user + system + nice;
    totals.busy += busy;
    totals.total += busy + idle;
    last = now;
}

double busyFraction(const CpuTimes& a, const CpuTimes& b) noexcept {
    if (b.total <= a.total || b.busy < a.busy) return 0.0;
    const double fraction = static_cast<double>(b.busy - a.busy) / static_cast<double>(b.total - a.total);
    return std::clamp(fraction, 0.0, 1.0);
}

bool readCpuTimes(CpuTimes& out) {
   #if JUCE_WINDOWS
    FILETIME idle {}, kernel {}, user {};
    if (!GetSystemTimes(&idle, &kernel, &user)) return false;
    const auto number = [](const FILETIME& f) { return (static_cast<uint64_t>(f.dwHighDateTime) << 32) | f.dwLowDateTime; };
    out = fromWindowsTimes(number(idle), number(kernel), number(user));
    return true;
   #elif JUCE_MAC
    // host_statistics (not host_statistics64: HOST_CPU_LOAD_INFO is the same either way); the host port is asked for once,
    // so a reading a second leaks no port
    static const mach_port_t host = mach_host_self();
    static std::mutex lock;
    static MacTicks last;
    static CpuTimes totals;
    static bool primed = false;
    host_cpu_load_info_data_t info {};
    mach_msg_type_number_t count = HOST_CPU_LOAD_INFO_COUNT;
    if (host_statistics(host, HOST_CPU_LOAD_INFO, reinterpret_cast<host_info_t>(&info), &count) != KERN_SUCCESS) return false;
    const MacTicks now { info.cpu_ticks[CPU_STATE_USER], info.cpu_ticks[CPU_STATE_SYSTEM], info.cpu_ticks[CPU_STATE_IDLE],
                         info.cpu_ticks[CPU_STATE_NICE] };
    std::lock_guard<std::mutex> guard(lock);
    accumulateMacTicks(now, last, totals, primed);
    out = totals;
    return true;
   #else
    juce::ignoreUnused(out);
    return false;
   #endif
}

// ---- CpuLoadRing

void CpuLoadRing::add(double atMs, const CpuTimes& times) {
    if (!samples.empty() && atMs - samples.back().atMs < 500.0) return;
    samples.push_back(Sample { atMs, times });
    if (samples.size() > kCapacity) samples.erase(samples.begin(), samples.begin() + static_cast<long>(samples.size() - kCapacity));
}

size_t CpuLoadRing::firstAtOrAfter(double fromMs) const noexcept {
    const size_t last = samples.size() - 1;
    for (size_t i = 0; i < samples.size(); ++i)
        if (samples[i].atMs >= fromMs) return i == last ? 0 : i;
    return 0;
}

juce::var CpuLoadRing::stats() const {
    auto* o = new juce::DynamicObject();
    double now = 0.0, avg10 = 0.0, avg60 = 0.0, peak60 = 0.0;
    int seconds = 0;
    if (samples.size() >= 2) {
        const auto& latest = samples.back();
        now = busyFraction(samples[samples.size() - 2].times, latest.times);
        // half a second of slack: one reading a second lands just inside its window
        avg10 = busyFraction(samples[firstAtOrAfter(latest.atMs - 10000.0 - 500.0)].times, latest.times);
        const size_t from60 = firstAtOrAfter(latest.atMs - 60000.0 - 500.0);
        avg60 = busyFraction(samples[from60].times, latest.times);
        for (size_t i = from60; i + 1 < samples.size(); ++i)
            peak60 = std::max(peak60, busyFraction(samples[i].times, samples[i + 1].times));
        seconds = static_cast<int>(std::lround((latest.atMs - samples[from60].atMs) / 1000.0));
    }
    o->setProperty("now", now);
    o->setProperty("avg10", avg10);
    o->setProperty("avg60", avg60);
    o->setProperty("peak60", peak60);
    o->setProperty("seconds", seconds);
    return juce::var(o);
}

// ---- drives

QuietDriveErrors::QuietDriveErrors() {
   #if JUCE_WINDOWS
    DWORD old = 0;
    active = SetThreadErrorMode(SEM_FAILCRITICALERRORS | SEM_NOOPENFILEERRORBOX, &old) != FALSE;
    previous = static_cast<unsigned int>(old);
   #else
    juce::ignoreUnused(previous, active);
   #endif
}

QuietDriveErrors::~QuietDriveErrors() {
   #if JUCE_WINDOWS
    if (active) SetThreadErrorMode(static_cast<DWORD>(previous), nullptr);
   #endif
}

VolumeInfo volumeOf(const juce::String& pathIn) {
    VolumeInfo v;
    v.path = pathIn;
    if (!strukture::fs::NativeFileStore::isAcceptablePath(pathIn)) {
        v.error = "absolute path required";
        return v;
    }
    const juce::String path = pathIn.trim();
   #if JUCE_WINDOWS
    // no "There is no disk in the drive" box over the show, whichever thread asks
    QuietDriveErrors quiet;
    const juce::String full = juce::File(path).getFullPathName();
    bool unc = false;
    if (full.length() >= 2 && full[1] == ':') {
        v.root = full.substring(0, 2).toUpperCase() + "\\";
    } else if (full.startsWith("\\\\")) {
        // \\server\share\ is the root of a network path
        const int serverEnd = full.indexOfChar(2, '\\');
        if (serverEnd > 2) {
            const int shareEnd = full.indexOfChar(serverEnd + 1, '\\');
            v.root = (shareEnd > serverEnd + 1 ? full.substring(0, shareEnd) : full) + "\\";
            unc = true;
        }
    }
    if (v.root.isEmpty()) {
        v.error = "no drive in this path";
        return v;
    }
    // the folder itself, or the nearest one that exists — not its letter's root: a junction or a mounted folder on the way puts
    // it on another drive (GetDiskFreeSpaceExW takes any folder and follows both) [0.40.0]
    juce::File dir(full);
    for (int up = 0; up < 128 && !dir.isDirectory(); ++up) {
        const auto parent = dir.getParentDirectory();
        if (parent.getFullPathName().length() >= dir.getFullPathName().length()) break;
        dir = parent;
    }
    juce::String probe = dir.isDirectory() ? dir.getFullPathName() : v.root;
    if (!probe.endsWithChar('\\')) probe << "\\";
    ULARGE_INTEGER avail {}, total {};
    if (!GetDiskFreeSpaceExW(probe.toWideCharPointer(), &avail, &total, nullptr)) {
        // an unplugged drive, a card reader with no card, a share that is not there, a junction to a drive that is gone
        v.error = "the drive is not there";
        // a junction, a link or a mounted folder that leads nowhere is never its own letter's drive — that one is here (the
        // system disk, most often): it is the drive the link names when that one is gone, else the folder itself (a volume
        // mounted there, a link to a folder gone from a drive that is here, a target that names no drive) [0.40.0]
        if (probe != v.root && isReparseFolder(probe)) {
            const juce::String target = linkTargetRootOf(probe);
            ULARGE_INTEGER a {}, t {};
            // a local letter is asked again (a quick answer, here or not); a share, or a letter mapped to one, is not — it has
            // just had its whole network timeout (GetDriveTypeW on a letter's root reads the drive map, never the network)
            const auto networkLetter = [](const juce::String& root) { return GetDriveTypeW(root.toWideCharPointer()) == DRIVE_REMOTE; };
            const bool targetHere = asksLinkTargetAgain(target, networkLetter)
                                    && GetDiskFreeSpaceExW(target.toWideCharPointer(), &a, &t, nullptr);
            v.root = target.isNotEmpty() && !targetHere ? target : probe;
            if (target.isNotEmpty() && targetHere) v.error = "the folder the link points to is not there";
        }
        return v;
    }
    // the drive it is really on: the target of a junction or link, then that volume's mount point ("E:\", "C:\Mounts\SSD\")
    wchar_t mountPoint[MAX_PATH + 1] {};
    if (GetVolumePathNameW(finalFolderOf(probe).toWideCharPointer(), mountPoint, MAX_PATH + 1) && mountPoint[0] != 0) {
        v.root = juce::String(mountPoint);
        unc = unc || v.root.startsWith("\\\\");
    }
    v.present = true;
    v.freeBytes = static_cast<juce::int64>(avail.QuadPart);
    v.totalBytes = static_cast<juce::int64>(total.QuadPart);
    // the label of that volume (JUCE's getVolumeLabel strips a path to its letter's root, which a mounted folder is not)
    wchar_t label[MAX_PATH + 1] {};
    if (GetVolumeInformationW(v.root.toWideCharPointer(), label, MAX_PATH + 1, nullptr, nullptr, nullptr, nullptr, 0)) v.label = juce::String(label);
    // JUCE's isOnRemovableDrive folds DRIVE_REMOTE into removable: the drive type itself tells them apart
    const UINT type = GetDriveTypeW(v.root.toWideCharPointer());
    if (unc || type == DRIVE_REMOTE) v.kind = "network";
    else if (type == DRIVE_FIXED || type == DRIVE_RAMDISK) v.kind = "fixed";
    else if (type == DRIVE_REMOVABLE) v.kind = "removable";
    else if (type == DRIVE_CDROM) v.kind = "optical";
    else v.kind = "unknown";
   #elif JUCE_MAC
    // statfs the nearest existing folder: a path need not exist yet
    juce::File dir(path);
    while (!dir.isDirectory()) {
        const auto parent = dir.getParentDirectory();
        if (parent == dir) break;
        dir = parent;
    }
    struct statfs st {};
    if (statfs(dir.getFullPathName().toRawUTF8(), &st) != 0) {
        v.error = "cannot read the drive";
        return v;
    }
    v.root = juce::String::fromUTF8(st.f_mntonname);
    // an unplugged drive: its /Volumes/<name> is gone (or left behind as a plain folder), and the walk up lands on the
    // system disk — JUCE's own walk-up would report the system disk's free space for it
    if (path.startsWith("/Volumes/")) {
        const juce::String name = path.substring(9).upToFirstOccurrenceOf("/", false, false);
        const juce::File mount("/Volumes/" + name);
        // compared as the volume compares names (case and Unicode normalisation folded): "/Volumes/showssd" typed for a volume
        // named ShowSSD is mounted, not gone [0.40.0]
        const bool gone = name.isNotEmpty() && (!mount.exists() || (!mount.isSymbolicLink() && !sameMountPath(v.root, mount.getFullPathName())));
        if (gone) {
            v.root = mount.getFullPathName();
            v.error = "the drive is not connected";
            return v;
        }
    }
    v.present = true;
    v.freeBytes = static_cast<juce::int64>(st.f_bavail) * static_cast<juce::int64>(st.f_bsize);
    v.totalBytes = static_cast<juce::int64>(st.f_blocks) * static_cast<juce::int64>(st.f_bsize);
    if ((st.f_flags & MNT_LOCAL) == 0) v.kind = "network";
    else v.kind = juce::File(v.root).isOnRemovableDrive() ? "removable" : "fixed";
    v.label = juce::File(v.root).getVolumeLabel();
   #else
    juce::File dir(path);
    while (!dir.isDirectory()) {
        const auto parent = dir.getParentDirectory();
        if (parent == dir) break;
        dir = parent;
    }
    v.root = "/";
    if (!dir.isDirectory()) {
        v.error = "the drive is not there";
        return v;
    }
    v.present = true;
    v.freeBytes = dir.getBytesFreeOnVolume();
    v.totalBytes = dir.getVolumeTotalSize();
    v.kind = dir.isOnRemovableDrive() ? "removable" : "fixed";
    v.label = dir.getVolumeLabel();
   #endif
    return v;
}

juce::var volumeToVar(const VolumeInfo& volume) {
    auto* o = new juce::DynamicObject();
    o->setProperty("path", volume.path);
    o->setProperty("present", volume.present);
    o->setProperty("root", volume.root);
    o->setProperty("label", volume.label);
    o->setProperty("kind", volume.kind);
    o->setProperty("freeBytes", volume.freeBytes);
    o->setProperty("totalBytes", volume.totalBytes);
    if (volume.error.isNotEmpty()) o->setProperty("error", volume.error);
    return juce::var(o);
}

} // namespace strukture::machine
