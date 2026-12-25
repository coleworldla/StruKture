#include "../src/AtomicFileWrite.h"
#include "../src/NativeFileStore.h"
#include "../src/MachineHealth.h"

#include <cmath>
#include <iostream>
#include <thread>

#if JUCE_WINDOWS
 #ifndef NOMINMAX
  #define NOMINMAX
 #endif
 #include <windows.h>
 #include <winioctl.h>
 #include <cstring>
 #include <string>
 #include <vector>
#endif

using namespace juce;
using strukture::fs::NativeFileStore;

namespace
{
bool expect(bool condition, const char* message)
{
    if (! condition)
        std::cerr << message << "\n";
    return condition;
}

#if JUCE_WINDOWS
/** a junction at `link` (a new empty folder) to `target`, there or not — written as mklink /J writes one, without its check
    that the target's drive is here, so a junction to an unplugged drive can be made on a machine that has no such drive */
bool makeJunction(const File& link, const String& target)
{
    if (! link.createDirectory())
        return false;
    const HANDLE h = CreateFileW(link.getFullPathName().toWideCharPointer(), GENERIC_WRITE, 0, nullptr, OPEN_EXISTING,
                                 FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
    if (h == INVALID_HANDLE_VALUE)
        return false;
    const std::wstring substitute = std::wstring (L"\\??\\") + target.toWideCharPointer();
    const std::wstring print = target.toWideCharPointer();
    const auto subBytes = static_cast<WORD> (substitute.size() * sizeof (wchar_t));
    const auto printBytes = static_cast<WORD> (print.size() * sizeof (wchar_t));
    // REPARSE_DATA_BUFFER's mount point form: tag, data length, reserved, the two names' offsets and lengths, the names
    const auto dataLength = static_cast<WORD> (8 + subBytes + 2 + printBytes + 2);
    std::vector<uint8_t> data (8 + dataLength, 0);
    const DWORD tag = IO_REPARSE_TAG_MOUNT_POINT;
    const WORD fields[6] = { dataLength, 0, 0, subBytes, static_cast<WORD> (subBytes + 2), printBytes };
    std::memcpy (data.data(), &tag, sizeof tag);
    std::memcpy (data.data() + 4, fields, sizeof fields);
    std::memcpy (data.data() + 16, substitute.data(), subBytes);
    std::memcpy (data.data() + 16 + subBytes + 2, print.data(), printBytes);
    DWORD returned = 0;
    const BOOL made = DeviceIoControl(h, FSCTL_SET_REPARSE_POINT, data.data(), static_cast<DWORD> (data.size()), nullptr, 0, &returned, nullptr);
    CloseHandle(h);
    if (! made)
        link.deleteFile();
    return made != FALSE;
}
#endif

#if JUCE_WINDOWS
/** a stretch of a file no other handle may read or write while this lives: the way to a write that fails without a full disk */
struct LockedRange
{
    LockedRange(const File& f, int64 from, int64 bytes)
        : handle(CreateFileW(f.getFullPathName().toWideCharPointer(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                             nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr))
    {
        OVERLAPPED at {};
        at.Offset = static_cast<DWORD> (from & 0xffffffff);
        at.OffsetHigh = static_cast<DWORD> (from >> 32);
        locked = handle != INVALID_HANDLE_VALUE
                 && LockFileEx(handle, LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY, 0, static_cast<DWORD> (bytes), 0, &at) != FALSE;
    }
    ~LockedRange() { if (handle != INVALID_HANDLE_VALUE) CloseHandle(handle); }
    HANDLE handle;
    bool locked = false;
};
#endif

int temporariesIn(const File& folder)
{
    return folder.getNumberOfChildFiles(File::findFiles, "*.tmp*");
}

// a save that fails leaves what was there, and says so [0.64.0]
bool testSavesWholeOrNotAtAll(const File& root)
{
    bool ok = true;
    const auto wrote = [](const var& r) { return static_cast<bool> (r.getProperty("ok", false)); };

    // a write that stops half way (a full disk): the show file and its .bak stay, the failure is told
    using namespace strukture::fs;
    const auto show = root.getChildFile("show.struk"), showBak = root.getChildFile("show.struk.bak");
    NativeFileStore::writeText(show.getFullPathName(), "one", true);
    NativeFileStore::writeText(show.getFullPathName(), "two", true);
    const auto whole = [&](const char* what) {
        return expect(show.loadFileAsString() == "two" && showBak.loadFileAsString() == "one" && temporariesIn(root) == 0, what);
    };
    File backup;
    auto half = replaceFile(show, [](FileOutputStream& out) { out.write("thr", 3); return false; }, &backup);
    ok = expect(half.failed() && half.getErrorMessage().isNotEmpty() && backup == File(), "a write that stops half way fails, with a reason") && ok;
    ok = whole("and leaves the file and its .bak as they were") && ok;
   #if JUCE_WINDOWS
    // the last bytes sit in the stream's buffer: only the flush meets the full disk
    std::unique_ptr<LockedRange> full;
    half = replaceFile(show, [&full](FileOutputStream& out) {
        full = std::make_unique<LockedRange>(out.getFile(), 0, 16);
        return full->locked && out.write("three", 5);
    }, &backup);
    ok = expect(half.failed() && half.getErrorMessage().isNotEmpty() && backup == File(), "a flush that fails is a failed write, with a reason") && ok;
    full.reset();
    ok = whole("and it too leaves the file and its .bak as they were") && ok;
   #endif
    // the new file cannot take the name: the old one is still there
    ok = expect(! putInPlace(root.getChildFile("not-written.tmp"), show), "a file that is not there cannot take the name") && ok;
    ok = whole("and the old one keeps it") && ok;
    ok = expect(replaceFileWithText(show, "a\nb").wasOk() && show.loadFileAsString() == "a\r\nb", "text lines end as they always did") && ok;

    // a protected (read-only) show file is never written over, by any way in, and the failure says why
    const auto archive = root.getChildFile("archive.struk"), archiveBak = root.getChildFile("archive.struk.bak");
    NativeFileStore::writeText(archive.getFullPathName(), "kept", true);
    archive.setReadOnly(true);
    for (const bool keepBackup : { true, false }) {
        const auto r = NativeFileStore::writeText(archive.getFullPathName(), "autosaved", keepBackup);
        ok = expect(! wrote(r) && r.getProperty("error", "").toString().contains("read-only"), "a read-only file is not saved over, and the failure says so") && ok;
    }
    ok = expect(! putInPlace(show, archive) && show.existsAsFile(), "nor does another file take its name") && ok;
    ok = expect(archive.loadFileAsString() == "kept" && ! archive.hasWriteAccess() && ! archiveBak.exists() && temporariesIn(root) == 0, "it is as it was, and still read-only") && ok;
    archive.setReadOnly(false);

   #if JUCE_WINDOWS
    // a scanner or a sync client holds the old file for a moment: a save from a dialog waits for it
    {
        const auto f = root.getChildFile("held.struk");
        f.replaceWithText("old");
        const HANDLE held = CreateFileW(f.getFullPathName().toWideCharPointer(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
        ok = expect(held != INVALID_HANDLE_VALUE, "the file can be held") && ok;
        std::thread letGo([held] { Thread::sleep(250); CloseHandle(held); });
        ok = expect(replaceFileWithText(f, "new", nullptr, "\r\n", kPatientTries).wasOk() && f.loadFileAsString() == "new", "a save from a dialog waits up to half a second for a held file") && ok;
        letGo.join();
    }

    // every path Windows takes (259 characters) can be saved over, with its .bak while that still fits
    auto folder = root.getChildFile("long");
    while (folder.getFullPathName().length() < 190)
        folder = folder.getChildFile(String::repeatedString("n", jlimit(1, 60, 194 - folder.getFullPathName().length())));
    ok = expect(folder.createDirectory().wasOk(), "a long folder") && ok;
    for (const int length : { 208, 209, 240, 255, 259 })
    {
        const auto f = folder.getChildFile(String::repeatedString("s", length - folder.getFullPathName().length() - 7) + ".struk");
        ok = expect(f.getFullPathName().length() == length, "the path is as long as meant") && ok;
        ok = expect(wrote(NativeFileStore::writeText(f.getFullPathName(), "one", true))
                        && wrote(NativeFileStore::writeText(f.getFullPathName(), "two", true)) && f.loadFileAsString() == "two",
                    ("a path of " + String(length) + " characters is saved").toRawUTF8()) && ok;
        const auto bak = f.getSiblingFile(f.getFileName() + ".bak");
        ok = expect(length > 255 || bak.loadFileAsString() == "one", ("and has its .bak at " + String(length)).toRawUTF8()) && ok;
    }
    ok = expect(temporariesIn(folder) == 0, "no temporary stays beside a long path") && ok;

    // the .bak could not be made: the one of before stays, and the save itself counts
    {
        const auto f = root.getChildFile("kept.struk"), bak = root.getChildFile("kept.struk.bak");
        NativeFileStore::writeText(f.getFullPathName(), "first", true);
        NativeFileStore::writeText(f.getFullPathName(), "second", true);
        const LockedRange unreadable(f, 0, 6);
        const auto r = NativeFileStore::writeText(f.getFullPathName(), "third", true);
        ok = expect(unreadable.locked, "the show file can be locked") && ok;
        ok = expect(wrote(r) && ! r.hasProperty("backup") && f.loadFileAsString() == "third", "a save without its .bak still counts") && ok;
        ok = expect(bak.loadFileAsString() == "first", "a .bak that cannot be renewed keeps the one of before") && ok;
    }
   #endif
    return ok;
}

// the song library's copy of a song's audio [0.66.1]: whole and checked, or not there at all
bool testCopiesASong(const File& root)
{
    bool ok = true;
    const auto did = [](const var& r) { return static_cast<bool> (r.getProperty("ok", false)); };
    const auto why = [](const var& r) { return r.getProperty("error", "").toString(); };
    MemoryBlock bytes;
    for (int i = 0; i < 3000000; ++i) { const auto b = static_cast<uint8> (i * 31 + (i >> 9)); bytes.append(&b, 1); }
    const auto original = root.getChildFile("delivery").getChildFile("Glass Harbor (Master 03).wav");
    original.getParentDirectory().createDirectory();
    original.replaceWithData(bytes.getData(), bytes.getSize());
    const auto sha = NativeFileStore::sha256(original.getFullPathName());
    const auto folder = root.getChildFile("Songs").getChildFile("Glass Harbor").getChildFile("Source");
    const auto copy = folder.getChildFile(original.getFileName());
    const auto holds = [&](const File& f) { MemoryBlock got; return f.loadFileAsData(got) && got == bytes; };

    // a read-only original (a delivery off a disc) gives an ordinary copy
    original.setReadOnly(true);
    auto r = NativeFileStore::copyFile(original.getFullPathName(), copy.getFullPathName(), sha.toUpperCase(), false);
    ok = expect(did(r) && static_cast<int64> (r.getProperty("bytes", 0)) == 3000000 && holds(copy), "a song is copied, its folder made, its name kept") && ok;
    ok = expect(copy.hasWriteAccess() && original.existsAsFile() && ! original.hasWriteAccess(), "the original stays as it is") && ok;
    original.setReadOnly(false);
    ok = expect(folder.getNumberOfChildFiles(File::findFiles) == 1, "nothing else is left in the folder") && ok;

    // a copy a quit cut short leaves its half under a name of its own: the next try takes that name, and leaves nothing
    copy.deleteFile();
    const auto half = folder.getChildFile("~" + sha.substring(0, 8));
    half.replaceWithText("half a song");
    half.setReadOnly(true);
    r = NativeFileStore::copyFile(original.getFullPathName(), copy.getFullPathName(), sha, false);
    ok = expect(did(r) && holds(copy) && ! half.exists(), "a copy that was cut short is made again, and its half is gone") && ok;
    ok = expect(! did(NativeFileStore::copyFile(original.getFullPathName(), folder.getChildFile("x.wav").getFullPathName(), "../../x", false)), "what is not a SHA-256 is refused") && ok;

    // never over a file that is there
    copy.replaceWithText("another take");
    r = NativeFileStore::copyFile(original.getFullPathName(), copy.getFullPathName(), sha, false);
    ok = expect(! did(r) && why(r).contains("exists") && copy.loadFileAsString() == "another take", "a file that is there is never written over") && ok;

    // a file of other audio than the song's
    const auto other = folder.getChildFile("other.wav");
    r = NativeFileStore::copyFile(original.getFullPathName(), other.getFullPathName(), String::repeatedString("0", 64), false);
    ok = expect(! did(r) && ! other.exists() && folder.getNumberOfChildFiles(File::findFiles) == 1, "a file whose bytes are not the song's is not kept, and leaves nothing") && ok;
    r = NativeFileStore::copyFile(root.getChildFile("gone.wav").getFullPathName(), other.getFullPathName(), sha, false);
    ok = expect(! did(r) && ! other.exists(), "a file that is not there is not copied") && ok;
    ok = expect(! did(NativeFileStore::copyFile("gone.wav", other.getFullPathName(), sha, false)), "a relative path is refused") && ok;

    // a dropped song comes in pieces, then takes its name
    const auto dropped = folder.getChildFile("Low Tide.wav");
    const auto part = folder.getChildFile("Low Tide.wav.partial");
    const auto send = [&](int64 at, size_t n) {
        return NativeFileStore::appendPartial(part.getFullPathName(), Base64::toBase64(static_cast<const char*> (bytes.getData()) + at, n), at);
    };
    ok = expect(did(send(0, 1000)) && did(send(0, 1048576)) && did(send(1048576, 1048576)), "pieces are written, the first one anew") && ok;
    ok = expect(! did(send(2500000, 1000)) && part.getSize() == 2097152, "a piece out of its place is refused") && ok;
    ok = expect(did(send(2097152, 3000000 - 2097152)), "and the last one") && ok;
    r = NativeFileStore::copyFile(part.getFullPathName(), dropped.getFullPathName(), sha, true);
    ok = expect(did(r) && holds(dropped) && ! part.exists(), "the pieces become the song's file") && ok;
    ok = expect(! did(NativeFileStore::appendPartial(dropped.getFullPathName(), "AAAA", 0)) && holds(dropped), "only a .partial file is written in pieces") && ok;
    ok = expect(! did(NativeFileStore::copyFile(original.getFullPathName(), other.getFullPathName(), sha, true)) && holds(original), "and only a .partial file is moved") && ok;
    send(0, 1000);
    r = NativeFileStore::copyFile(part.getFullPathName(), other.getFullPathName(), sha, true);
    ok = expect(! did(r) && ! part.exists() && ! other.exists(), "pieces that are not the whole song are thrown away") && ok;

    // a name as long as Windows takes still copies
    const auto longName = folder.getChildFile(String::repeatedString("n", 250 - folder.getFullPathName().length() - 5) + ".wav");
    r = NativeFileStore::copyFile(original.getFullPathName(), longName.getFullPathName(), sha, false);
    ok = expect(longName.getFullPathName().length() == 250 && did(r) && holds(longName), "a path of 250 characters is copied to") && ok;
    return ok;
}

// SHOW CHECK › machine health [0.40.0]: the CPU arithmetic, the minute's ring and the drives under a path
bool testMachineHealth(const File& tempRoot)
{
    using namespace strukture::machine;
    bool ok = true;
    const auto w = fromWindowsTimes(600, 1000, 200);
    ok = expect(w.busy == 600 && w.total == 1200, "Windows times: kernel includes idle, busy = kernel + user - idle") && ok;
    ok = expect(std::abs(busyFraction(CpuTimes { 100, 1000 }, CpuTimes { 600, 2000 }) - 0.5) < 1.0e-9, "busyFraction is Δbusy / Δtotal") && ok;
    ok = expect(busyFraction(CpuTimes { 100, 1000 }, CpuTimes { 100, 1000 }) == 0.0, "no time passed: 0") && ok;

    MacTicks last;
    CpuTimes totals;
    bool primed = false;
    accumulateMacTicks(MacTicks { 0xFFFFFF00u, 0, 0, 0 }, last, totals, primed);
    ok = expect(primed && totals.busy == 0 && totals.total == 0, "the first Mac reading only primes") && ok;
    accumulateMacTicks(MacTicks { 0x00000100u, 0, 0, 0 }, last, totals, primed);
    ok = expect(totals.busy == 0x200 && totals.total == 0x200, "a 32-bit tick counter that wraps still adds its difference") && ok;

    // a minute at one reading a second: 20 % busy, then the last eleven readings at 90 %
    CpuLoadRing ring;
    CpuTimes t;
    for (int i = 0; i <= 60; ++i)
    {
        if (i > 0)
        {
            t.busy += i >= 50 ? 900 : 200;
            t.total += 1000;
        }
        ring.add(i * 1000.0, t);
    }
    const auto s = ring.stats();
    const auto num = [&s](const char* key) { return static_cast<double>(s.getProperty(key, var())); };
    ok = expect(std::abs(num("avg60") - 0.33) < 0.01, "avg60 is the minute's share") && ok;
    ok = expect(std::abs(num("avg10") - 0.9) < 1.0e-9, "avg10 the last ten seconds'") && ok;
    ok = expect(std::abs(num("peak60") - 0.9) < 1.0e-9 && std::abs(num("now") - 0.9) < 1.0e-9, "peak60 and now") && ok;
    ok = expect(static_cast<int>(s.getProperty("seconds", var())) == 60, "the ring covers 60 s") && ok;
    CpuLoadRing one;
    one.add(0.0, CpuTimes { 10, 100 });
    ok = expect(static_cast<double>(one.stats().getProperty("avg60", var(1))) == 0.0
                    && static_cast<int>(one.stats().getProperty("seconds", var(1))) == 0, "one reading: zeros") && ok;
    one.add(300.0, CpuTimes { 20, 200 });
    ok = expect(one.size() == 1, "a reading 300 ms after another is dropped") && ok;

    // the drives
    const auto temp = volumeOf(tempRoot.getFullPathName());
    ok = expect(temp.present && temp.freeBytes > 0 && temp.totalBytes >= temp.freeBytes && temp.kind == "fixed" && temp.root.isNotEmpty(),
                "the temp folder's drive is present, fixed, with its free and total bytes") && ok;
    const auto missing = volumeOf(tempRoot.getChildFile("not-there-yet").getChildFile("x.json").getFullPathName());
    ok = expect(missing.present && missing.root == temp.root, "a path that does not exist yet is on its parent's drive") && ok;
    const auto relative = volumeOf("relative/x");
    ok = expect(! relative.present && relative.error.isNotEmpty(), "a relative path has no drive") && ok;
    const auto asVar = volumeToVar(temp);
    ok = expect(static_cast<bool>(asVar.getProperty("present", var())) && asVar.getProperty("root", var()).toString() == temp.root
                    && ! asVar.hasProperty("error"), "volumeToVar") && ok;
   #if JUCE_WINDOWS
    // a drive letter that is not there: not present, and no "There is no disk in the drive" box
    Array<File> roots;
    File::findFileSystemRoots(roots);
    String freeRoot;
    for (juce_wchar letter = 'Z'; letter >= 'D'; --letter)
    {
        const String root = String::charToString(letter) + ":\\";
        bool used = false;
        for (const auto& r : roots)
            used = used || r.getFullPathName().substring(0, 1).equalsIgnoreCase(String::charToString(letter));
        if (used) continue;
        const auto gone = volumeOf(root + "StruKture\\show.struk");
        ok = expect(! gone.present && gone.error.isNotEmpty(), "a drive letter with no drive is not present") && ok;
        freeRoot = root;
        break;
    }

    // the StruKture home is a junction to E:\StruKture and E: is unplugged [0.40.0]: not present, and on E: — never on the
    // junction's own letter, the system disk that is here
    if (freeRoot.isNotEmpty())
    {
        const auto toGone = tempRoot.getChildFile("junction-to-gone-drive");
        if (! makeJunction(toGone, freeRoot + "StruKture"))
        {
            std::cout << "SKIP: could not make a junction to a missing drive, that drive check not exercised\n";
        }
        else
        {
            const auto home = volumeOf(toGone.getFullPathName());
            ok = expect(! home.present && home.root == freeRoot,
                        "a junction to an unplugged drive is that drive, not present — not its own letter's") && ok;
            const auto song = volumeOf(toGone.getChildFile("Songs").getChildFile("x").getFullPathName());
            ok = expect(! song.present && song.root == freeRoot && song.root != temp.root, "and so is a folder inside it") && ok;
            toGone.deleteFile();   // the junction itself (RemoveDirectory)
        }
    }

    // a StruKture folder that is a junction to another drive [0.40.0]: the drive it points to is measured, not its letter's —
    // a junction whose drive is gone (unplugged) is not present (mklink /J needs no admin rights)
    const auto target = tempRoot.getChildFile("junction-target");
    const auto link = tempRoot.getChildFile("junction-link");
    target.createDirectory();
    ChildProcess mklink;
    const bool made = mklink.start(StringArray { "cmd.exe", "/c", "mklink", "/J", link.getFullPathName(), target.getFullPathName() })
                      && mklink.waitForProcessToFinish(10000) && mklink.getExitCode() == 0 && link.isDirectory();
    if (! made)
    {
        std::cout << "SKIP: could not make a junction, the junction drive check not exercised\n";
    }
    else
    {
        const auto through = volumeOf(link.getChildFile("show.struk").getFullPathName());
        ok = expect(through.present && through.root == temp.root, "a junction to a folder on a drive that is there: present, on that drive") && ok;
        target.deleteRecursively();
        const auto dangling = volumeOf(link.getChildFile("StruKture").getChildFile("show.struk").getFullPathName());
        ok = expect(! dangling.present && dangling.error.isNotEmpty(),
                    "a junction to a folder that is gone is not present, though its own drive letter is there") && ok;
        // the drive it points to is here, only the folder is gone: named by the junction itself, never "C: is not connected"
        ok = expect(dangling.root == link.getFullPathName() + "\\" && dangling.root != temp.root,
                    "a junction to a folder gone from a drive that is here is named by the junction, not by its drive") && ok;
        link.deleteFile();   // the junction itself (RemoveDirectory), never what it pointed to
    }
   #endif

    // a mount path is compared as the drive compares names [0.40.0]: the Mac's /Volumes/<name> typed in another case is mounted
    ok = expect(sameMountPath("/Volumes/ShowSSD", "/Volumes/showssd") && ! sameMountPath("/Volumes/ShowSSD", "/Volumes/ShowSSD 1"),
                "mount paths compare without case") && ok;
   #if JUCE_MAC
    ok = expect(sameMountPath(String::fromUTF8("/Volumes/Caf\xc3\xa9"), String::fromUTF8("/Volumes/Cafe\xcc\x81")),
                "and with a composed and a decomposed accent as one name") && ok;
   #endif

    // a link whose folder did not answer [0.40.0]: the drive its target names is asked again only when that is a local letter —
    // never a share or a letter mapped to one (C:\StruKture a link to Z:\StruKture, Z: the NAS that stopped answering), which
    // would wait out a second network timeout
    int typeAsks = 0;
    const auto mappedZ = [&typeAsks](const String& root) { ++typeAsks; return root == "Z:\\"; };
    ok = expect(asksLinkTargetAgain("E:\\", mappedZ), "a link to a local letter: its drive is asked again (a quick answer)") && ok;
    ok = expect(! asksLinkTargetAgain("Z:\\", mappedZ), "a link to a letter mapped to a share: not asked again") && ok;
    typeAsks = 0;
    ok = expect(! asksLinkTargetAgain("\\\\nas\\show\\", mappedZ) && typeAsks == 0, "a link to a share: not asked again, its type never asked") && ok;
    ok = expect(! asksLinkTargetAgain("", mappedZ) && typeAsks == 0, "a link that names no drive: nothing to ask") && ok;
    return ok;
}
}

int main()
{
    bool ok = true;
    const auto root = File::getSpecialLocation(File::tempDirectory)
        .getChildFile("strukture_file_store_" + Uuid().toString().removeCharacters("-").substring(0, 10));
    root.createDirectory();

    // path policy
    ok = expect(! NativeFileStore::isAcceptablePath(""), "empty path accepted") && ok;
    ok = expect(! NativeFileStore::isAcceptablePath("Songs/x/song.json"), "relative path accepted") && ok;
    ok = expect(! NativeFileStore::isAcceptablePath(root.getFullPathName() + "/../escape.txt"), "traversal accepted") && ok;
    ok = expect(NativeFileStore::isAcceptablePath(root.getFullPathName()), "absolute path refused") && ok;
    ok = expect(! static_cast<bool>(NativeFileStore::readText("relative.txt").getProperty("ok", false)), "readText accepted a relative path") && ok;

    // mkdir + write (creates parents) + read
    const auto songDir = root.getChildFile("Songs").getChildFile("My Song");
    auto mk = NativeFileStore::mkdir(songDir.getFullPathName());
    ok = expect(static_cast<bool>(mk.getProperty("ok", false)) && static_cast<bool>(mk.getProperty("created", false)), "mkdir failed") && ok;
    mk = NativeFileStore::mkdir(songDir.getFullPathName());
    ok = expect(! static_cast<bool>(mk.getProperty("created", true)), "mkdir reported an existing folder as created") && ok;

    const auto record = songDir.getChildFile("song.json");
    auto w = NativeFileStore::writeText(record.getFullPathName(), "{\"v\":1}", true);
    ok = expect(static_cast<bool>(w.getProperty("ok", false)), "first write failed") && ok;
    ok = expect(! w.hasProperty("backup"), "first write produced a backup") && ok;
    ok = expect(record.loadFileAsString() == "{\"v\":1}", "written text differs") && ok;

    w = NativeFileStore::writeText(record.getFullPathName(), "{\"v\":2}", true);
    ok = expect(static_cast<bool>(w.getProperty("ok", false)), "second write failed") && ok;
    const auto bak = songDir.getChildFile("song.json.bak");
    ok = expect(bak.existsAsFile() && bak.loadFileAsString() == "{\"v\":1}", "rolling .bak missing or stale") && ok;
    ok = expect(record.loadFileAsString() == "{\"v\":2}", "second write not applied") && ok;

    // no stray temp files after an atomic write
    Array<File> leftovers;
    songDir.findChildFiles(leftovers, File::findFiles, false, "*.tmp-*");
    ok = expect(leftovers.isEmpty(), "temporary write file left behind") && ok;

    auto r = NativeFileStore::readText(record.getFullPathName());
    ok = expect(static_cast<bool>(r.getProperty("ok", false)) && r.getProperty("text", "").toString() == "{\"v\":2}", "readText mismatch") && ok;
    r = NativeFileStore::readText(songDir.getChildFile("missing.json").getFullPathName());
    ok = expect(! static_cast<bool>(r.getProperty("ok", true)), "readText of a missing file reported ok") && ok;

    // binary write from base64 ("MThd" MIDI header) into a new Midi folder
    {
        MemoryOutputStream mo;
        const juce::uint8 hdr[] = { 0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6 };
        mo.write(hdr, sizeof(hdr));
        const auto b64 = Base64::toBase64(mo.getData(), mo.getDataSize());
        const auto mid = songDir.getChildFile("Midi").getChildFile("song.mid");
        auto wb = NativeFileStore::writeBinary(mid.getFullPathName(), b64);
        ok = expect(static_cast<bool>(wb.getProperty("ok", false)) && static_cast<int>(wb.getProperty("bytes", 0)) == 8, "writeBinary failed") && ok;
        MemoryBlock back;
        mid.loadFileAsData(back);
        ok = expect(back.getSize() == 8 && back[0] == 0x4d && back[3] == 0x64, "writeBinary content differs") && ok;
        ok = expect(! static_cast<bool>(NativeFileStore::writeBinary(mid.getFullPathName(), "***not base64***").getProperty("ok", true)), "writeBinary accepted bad base64") && ok;
    }

    // nested write creates parents
    const auto deep = root.getChildFile("Projects").getChildFile("Show").getChildFile("Show.struk");
    w = NativeFileStore::writeText(deep.getFullPathName(), "{}", false);
    ok = expect(static_cast<bool>(w.getProperty("ok", false)) && deep.existsAsFile(), "nested write did not create parents") && ok;

    // list + stat
    auto ls = NativeFileStore::list(root.getChildFile("Songs").getFullPathName());
    ok = expect(static_cast<bool>(ls.getProperty("ok", false)), "list failed") && ok;
    const auto* entries = ls.getProperty("entries", var()).getArray();
    ok = expect(entries != nullptr && entries->size() == 1, "list returned the wrong number of entries") && ok;
    if (entries != nullptr && entries->size() == 1)
    {
        const auto& e = entries->getReference(0);
        ok = expect(e.getProperty("name", "").toString() == "My Song" && static_cast<bool>(e.getProperty("isDir", false)), "list entry wrong") && ok;
    }
    auto st = NativeFileStore::stat(record.getFullPathName());
    ok = expect(static_cast<bool>(st.getProperty("isFile", false)) && static_cast<int>(st.getProperty("size", 0)) == 7, "stat wrong") && ok;
    st = NativeFileStore::stat(root.getChildFile("nope").getFullPathName());
    ok = expect(static_cast<bool>(st.getProperty("ok", false)) && ! static_cast<bool>(st.getProperty("exists", true)), "stat of a missing path wrong") && ok;
    ok = expect(! static_cast<bool>(NativeFileStore::list(record.getFullPathName()).getProperty("ok", true)), "list of a file reported ok") && ok;

    // sha256 of known bytes
    const auto bytes = root.getChildFile("abc.bin");
    bytes.replaceWithText("abc");
    ok = expect(NativeFileStore::sha256(bytes.getFullPathName()) == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", "sha256 mismatch") && ok;
    ok = expect(NativeFileStore::sha256(root.getChildFile("missing.bin").getFullPathName()).isEmpty(), "sha256 of a missing file not empty") && ok;

    // special paths
    const auto sp = NativeFileStore::specialPaths();
    ok = expect(sp.getProperty("defaultHome", "").toString().endsWith("StruKture"), "defaultHome is not Documents/StruKture") && ok;
    ok = expect(File::isAbsolutePath(sp.getProperty("documents", "").toString()), "documents path not absolute") && ok;
    // [0.61.0] the roaming app data (Windows %APPDATA%), where SHOTZ keeps its control link's settings
    ok = expect(File::isAbsolutePath(sp.getProperty("appData", "").toString()), "appData path not absolute") && ok;

    // remove
    auto rm = NativeFileStore::remove(bytes.getFullPathName());
    ok = expect(static_cast<bool>(rm.getProperty("ok", false)) && ! bytes.exists(), "remove failed") && ok;

    // the files the UI may fetch through registerDataFile [0.40.0]: REAPER's projects and MIDI join the data files,
    // and an Ableton Live Set [0.53.0]
    for (const char* name : { "show.rpp", "song.mid", "SONG.MIDI", "markers.csv", "song.json", "notes.txt", "Northline Tour.als", "set.ALS" })
        ok = expect(NativeFileStore::isServableDataFile(root.getChildFile(name)), "a data file was refused") && ok;
    for (const char* name : { "song.wav", "tool.exe", "markers.tsv", "README" })
        ok = expect(! NativeFileStore::isServableDataFile(root.getChildFile(name)), "a file that is not data was accepted") && ok;

    ok = testSavesWholeOrNotAtAll(root) && ok;
    ok = testCopiesASong(root) && ok;
    ok = testMachineHealth(root) && ok;

    root.deleteRecursively();
    if (! ok)
        return 1;
    std::cout << "test_native_file_store passed\n";
    return 0;
}
