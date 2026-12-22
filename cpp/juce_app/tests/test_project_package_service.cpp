// test_project_package_service.cpp - project packages (<Show>.strukpkg): which names and destinations are taken,
// a package written, listed, read and taken out again byte for byte, nothing overwritten, a non-package refused.

#include "ProjectPackageService.h"

#include <iostream>

#if JUCE_WINDOWS
 #ifndef NOMINMAX
  #define NOMINMAX
 #endif
 #include <windows.h>
#endif

using strukture::package::ProjectPackageService;
using juce::File;
using juce::String;
using juce::var;

namespace {
int failures = 0;
void check(bool ok, const char* what) {
    if (! ok) { ++failures; std::cerr << "FAIL: " << what << "\n"; }
}

var object(std::initializer_list<std::pair<juce::Identifier, var>> props) {
    juce::DynamicObject::Ptr o = new juce::DynamicObject();
    for (const auto& p : props) o->setProperty(p.first, p.second);
    return var(o.get());
}

var waitFor(ProjectPackageService& service, const var& started) {
    check((bool) started.getProperty("ok", false), "the job starts");
    const auto id = started.getProperty("jobId", var()).toString();
    for (int i = 0; i < 600; ++i) {
        const auto st = service.status(id);
        if (st.getProperty("state", var()).toString() != "running") return st;
        juce::Thread::sleep(20);
    }
    check(false, "the job finishes");
    return var();
}

#if JUCE_WINDOWS
/** holds byte `at` of the one *.tmp the running job writes in `folder`, so the write that reaches it fails: a disk that fills
 *  up at the last bytes, which wait in the stream's buffer until its flush. Null when the job was faster */
HANDLE lockStagedByte(const File& folder, juce::int64 at) {
    for (const auto until = juce::Time::getMillisecondCounter() + 2000; juce::Time::getMillisecondCounter() < until;) {
        for (const auto& f : folder.findChildFiles(File::findFiles, false, "*.tmp")) {
            const auto h = CreateFileW(f.getFullPathName().toWideCharPointer(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                                       nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
            if (h == INVALID_HANDLE_VALUE) continue;
            if (f.getSize() <= at && LockFile(h, (DWORD) (at & 0xffffffff), (DWORD) (at >> 32), 1, 0)) return h;
            CloseHandle(h);
            return nullptr;
        }
    }
    return nullptr;
}
#endif
}

// A real package, by hand: STRUKTURE_PACKAGE_PROBE=<file.strukpkg> [STRUKTURE_PACKAGE_PROBE_OUT=<empty folder>] lists it, reads its
// manifest and (with an output folder) takes every entry out, timing each step - the import's native half on a show-sized file.
int probePackage(const String& probe) {
    const auto now = [] { return juce::Time::getMillisecondCounterHiRes(); };
    ProjectPackageService service;
    auto t0 = now();
    const auto listed = service.list(probe);
    std::cout << "list: ok " << (int) (bool) listed.getProperty("ok", false) << " entries " << listed.getProperty("entries", var()).size()
              << " error '" << listed.getProperty("error", var()).toString() << "' in " << (now() - t0) << " ms" << std::endl;
    t0 = now();
    const auto manifest = service.readText(probe, "package.json");
    std::cout << "manifest: ok " << (int) (bool) manifest.getProperty("ok", false) << " chars " << manifest.getProperty("text", var()).toString().length()
              << " error '" << manifest.getProperty("error", var()).toString() << "' in " << (now() - t0) << " ms" << std::endl;
    const auto outDir = juce::SystemStats::getEnvironmentVariable("STRUKTURE_PACKAGE_PROBE_OUT", {});
    if (outDir.isEmpty() || ! (bool) listed.getProperty("ok", false)) return 0;
    juce::Array<var> all;
    for (const auto& e : *listed.getProperty("entries", var()).getArray())
        all.add(object({ { "name", e.getProperty("name", var()) }, { "dst", File(outDir).getChildFile(e.getProperty("name", var()).toString()).getFullPathName() } }));
    t0 = now();
    const auto started = service.extractStart(probe, all);
    std::cout << "extract: started " << (int) (bool) started.getProperty("ok", false) << " error '" << started.getProperty("error", var()).toString() << "'" << std::endl;
    const auto id = started.getProperty("jobId", var()).toString();
    for (int i = 0; id.isNotEmpty(); ++i) {
        const auto st = service.status(id);
        const auto state = st.getProperty("state", var()).toString();
        if (i % 10 == 0 || state != "running")
            std::cout << "  " << (int) (now() - t0) << " ms  " << state << "  " << (int) (100.0 * (double) st.getProperty("progress", 0.0)) << "%  "
                      << st.getProperty("message", var()).toString().substring(0, 70) << "  " << st.getProperty("error", var()).toString() << std::endl;
        if (state != "running") {
            std::cout << "files " << (int) st.getProperty("files", 0) << " bytes " << (juce::int64) (double) st.getProperty("bytes", 0.0) << " skipped " << st.getProperty("skipped", var()).size() << std::endl;
            return state == "done" ? 0 : 1;
        }
        juce::Thread::sleep(500);
    }
    return 1;
}

int main() {
    if (const auto probe = juce::SystemStats::getEnvironmentVariable("STRUKTURE_PACKAGE_PROBE", {}); probe.isNotEmpty()) return probePackage(probe);

    // 1. names and destinations
    for (const auto* good : { "package.json", "project.struk", "Songs/Fathom_ab12/Source/FATHOM_TC_01450000.wav", "Songs/A B/Stems/job 1/drums.wav" })
        check(ProjectPackageService::isSafeEntryName(good), "an ordinary relative name is taken");
    for (const auto* bad : { "", "/etc/passwd", "../outside.txt", "Songs/../../x", "Songs/./x", "C:/Windows/x", "Songs\\x", "Songs//x", "Songs/x/", "Songs/ x", "Songs/x.", "a:b", "what?.json" })
        check(! ProjectPackageService::isSafeEntryName(bad), "a name that could leave the package's folder is refused");
    const auto temp = File::getSpecialLocation(File::tempDirectory).getChildFile("strukture_pkg_test_" + juce::Uuid().toString().substring(0, 8));
    check(temp.createDirectory().wasOk(), "a scratch folder");
    check(ProjectPackageService::isSafeAbsolutePath(temp.getChildFile("x.strukpkg").getFullPathName()), "an absolute path is a destination");
    check(! ProjectPackageService::isSafeAbsolutePath("relative/x.strukpkg"), "a relative path is not");
    check(! ProjectPackageService::isSafeAbsolutePath(temp.getFullPathName() + "/../x.strukpkg"), "a path with .. is not");

    // 2. a package: one text, one "audio" file of noise (so nothing about it depends on compression)
    juce::MemoryBlock noise(1536 * 1024 + 7);
    juce::Random random(42);
    for (size_t i = 0; i < noise.getSize(); ++i) noise[i] = (char) random.nextInt(256);
    const auto audio = temp.getChildFile("source audio.wav");
    check(audio.replaceWithData(noise.getData(), noise.getSize()), "the audio file is written");
    const String manifest = String::fromUTF8("{\"schema\":\"strukture.package.v1\",\"name\":\"Fath\xc3\xb6m\"}");
    const auto packagePath = temp.getChildFile("Show.strukpkg");

    ProjectPackageService service;
    juce::Array<var> entries;
    entries.add(object({ { "name", "package.json" }, { "text", manifest } }));
    entries.add(object({ { "name", "Songs/Fathom_ab12/Source/source audio.wav" }, { "src", audio.getFullPathName() } }));
    check(! (bool) service.createStart(temp.getChildFile("Show.zip").getFullPathName(), entries).getProperty("ok", true), "a package is a .strukpkg");
    {
        juce::Array<var> twice = entries;
        twice.add(object({ { "name", "PACKAGE.json" }, { "text", "x" } }));
        check(! (bool) service.createStart(packagePath.getFullPathName(), twice).getProperty("ok", true), "two entries of one name (whatever the case) are refused");
        juce::Array<var> escaping;
        escaping.add(object({ { "name", "../evil.json" }, { "text", "x" } }));
        check(! (bool) service.createStart(packagePath.getFullPathName(), escaping).getProperty("ok", true), "a name that leaves the package is refused");
        juce::Array<var> gone;
        gone.add(object({ { "name", "a.wav" }, { "src", temp.getChildFile("not there.wav").getFullPathName() } }));
        check(! (bool) service.createStart(packagePath.getFullPathName(), gone).getProperty("ok", true), "a file that is gone is refused before anything is written");
        check(! packagePath.exists(), "and none of those wrote a package");
    }
    const auto made = waitFor(service, service.createStart(packagePath.getFullPathName(), entries));
    check(made.getProperty("state", var()).toString() == "done", "the package is written");
    check((int) made.getProperty("files", 0) == 2 && packagePath.existsAsFile(), "with both entries, under its final name");
    check(temp.findChildFiles(File::findFiles, false, "*.tmp").isEmpty(), "and no staged file is left");

    // 3. listed and read
    const auto listed = service.list(packagePath.getFullPathName());
    check((bool) listed.getProperty("ok", false) && listed.getProperty("entries", var()).size() == 2, "the package lists its two files");
    bool sawAudio = false;
    for (const auto& e : *listed.getProperty("entries", var()).getArray())
        if (e.getProperty("name", var()).toString() == "Songs/Fathom_ab12/Source/source audio.wav")
            sawAudio = (juce::int64) (double) e.getProperty("size", 0) == (juce::int64) noise.getSize() && (bool) e.getProperty("safe", false);
    check(sawAudio, "the audio with its size");
    const auto read = service.readText(packagePath.getFullPathName(), "package.json");
    check(read.getProperty("text", var()).toString() == manifest, "the manifest reads back, accents and all");
    check(! (bool) service.readText(packagePath.getFullPathName(), "nothing.json").getProperty("ok", true), "an entry that is not there is an error, not an empty text");
    check(! (bool) service.readText(packagePath.getFullPathName(), "Songs/Fathom_ab12/Source/source audio.wav", 1024).getProperty("ok", true), "a large entry is not read over the bridge");
    check(! (bool) service.list(audio.getFullPathName()).getProperty("ok", true), "a file that is not a package is refused");

    // 4. taken out: only to the destinations given, byte for byte, never over a file that is there
    const auto library = temp.getChildFile("other machine").getChildFile("Songs").getChildFile("Fathom");
    const auto landed = library.getChildFile("Source").getChildFile("source audio.wav");
    const auto kept = temp.getChildFile("other machine").getChildFile("package.json");
    check(kept.getParentDirectory().createDirectory().wasOk() && kept.replaceWithText("mine"), "a file that is already there");
    juce::Array<var> mapping;
    mapping.add(object({ { "name", "Songs/Fathom_ab12/Source/source audio.wav" }, { "dst", landed.getFullPathName() } }));
    mapping.add(object({ { "name", "package.json" }, { "dst", kept.getFullPathName() } }));
    const auto out = waitFor(service, service.extractStart(packagePath.getFullPathName(), mapping));
    check(out.getProperty("state", var()).toString() == "done", "the entries are taken out");
    juce::MemoryBlock back;
    check(landed.loadFileAsData(back) && back == noise, "the audio arrives byte for byte, its folders made");
    check(kept.loadFileAsString() == "mine" && out.getProperty("skipped", var()).size() == 1, "the file that was there is left alone and reported");
    check((int) out.getProperty("files", 0) == 1, "one file written");
    check(library.findChildFiles(File::findFiles, true, "*.tmp").isEmpty(), "no staged file is left");
    {
        juce::Array<var> missing;
        missing.add(object({ { "name", "Songs/none.wav" }, { "dst", temp.getChildFile("none.wav").getFullPathName() } }));
        const auto st = waitFor(service, service.extractStart(packagePath.getFullPathName(), missing));
        check(st.getProperty("state", var()).toString() == "failed" && st.getProperty("error", var()).toString().contains("incomplete"), "an entry the package does not have fails the import, by name");
        juce::Array<var> relative;
        relative.add(object({ { "name", "package.json" }, { "dst", "relative/place.json" } }));
        check(! (bool) service.extractStart(packagePath.getFullPathName(), relative).getProperty("ok", true), "a destination is absolute");
    }

   #if JUCE_WINDOWS
    // 5. the disk fills up at the very end [0.64.0]: a package (or a file out of one) without its last bytes is never "done"
    {
        juce::MemoryBlock large(96 * 1024 * 1024 + 7, true);
        const auto big = temp.getChildFile("big.wav"), folder = temp.getChildFile("full disk"), whole = folder.getChildFile("Whole.strukpkg");
        check(folder.createDirectory().wasOk() && big.replaceWithData(large.getData(), large.getSize()), "a large file");
        juce::Array<var> one;
        one.add(object({ { "name", "big.wav" }, { "src", big.getFullPathName() } }));
        check(waitFor(service, service.createStart(whole.getFullPathName(), one)).getProperty("state", var()).toString() == "done", "a large package is written");
        const auto old = whole.getLastModificationTime();

        const auto writing = service.createStart(whole.getFullPathName(), one);
        const auto full = lockStagedByte(folder, whole.getSize() - 1);
        check(full != nullptr, "the package being written can be held");
        const auto failed = waitFor(service, writing);
        if (full != nullptr) CloseHandle(full);
        check(failed.getProperty("state", var()).toString() == "failed" && failed.getProperty("error", var()).toString().contains("disk full"), "a package whose last bytes were not written has failed");
        check(whole.getLastModificationTime() == old && service.list(whole.getFullPathName()).getProperty("entries", var()).size() == 1, "and the package of before is still there");
        check(folder.findChildFiles(File::findFiles, false, "*.tmp").isEmpty(), "with no staged file beside it");

        const auto outFolder = temp.getChildFile("full disk out");
        check(outFolder.createDirectory().wasOk(), "a folder to take it out to");
        juce::Array<var> take;
        take.add(object({ { "name", "big.wav" }, { "dst", outFolder.getChildFile("big.wav").getFullPathName() } }));
        const auto reading = service.extractStart(whole.getFullPathName(), take);
        const auto held = lockStagedByte(outFolder, (juce::int64) large.getSize() - 1);
        check(held != nullptr, "the file being taken out can be held");
        const auto lost = waitFor(service, reading);
        if (held != nullptr) CloseHandle(held);
        check(lost.getProperty("state", var()).toString() == "failed", "a file whose last bytes were not written has failed too");
        check(outFolder.getNumberOfChildFiles(File::findFiles) == 0, "and is not left behind");
    }
   #endif

    temp.deleteRecursively();
    if (failures == 0) std::cout << "project package service: all checks passed\n";
    return failures == 0 ? 0 : 1;
}
