// NativeFileStore.cpp — see header.

#include "NativeFileStore.h"
#include "AtomicFileWrite.h"
#include "NativeHelperJobService.h"

using namespace juce;

namespace strukture::fs {

namespace {
    DynamicObject::Ptr obj(std::initializer_list<std::pair<Identifier, var>> props) {
        auto o = new DynamicObject();
        for (auto& p : props) o->setProperty(p.first, p.second);
        return o;
    }

    var ok(DynamicObject::Ptr o) {
        o->setProperty("ok", var(true));
        return var(o.get());
    }

    int64 mtimeMs(const File& f) {
        return f.getLastModificationTime().toMilliseconds();
    }
}

var NativeFileStore::fail(const String& error, const String& path) {
    return var(obj({ {"ok", var(false)}, {"error", var(error)}, {"path", var(path)} }).get());
}

bool NativeFileStore::isAcceptablePath(const String& path) {
    const auto p = path.trim();
    if (p.isEmpty() || ! File::isAbsolutePath(p)) return false;
    StringArray parts;
    parts.addTokens(p.replaceCharacter('\\', '/'), "/", "");
    for (const auto& seg : parts)
        if (seg == "." || seg == "..") return false;
    return true;
}

bool NativeFileStore::isServableDataFile(const File& file) {
    // song-folder caches, project files, captures, other text, REAPER's files (a project, MIDI) [0.40.0] and an
    // Ableton Live Set (compressed XML) [0.53.0]
    const auto ext = file.getFileExtension().toLowerCase();
    return ext == ".json" || ext == ".bin" || ext == ".struk" || ext == ".jsonl" || ext == ".txt" || ext == ".csv"
        || ext == ".rpp" || ext == ".mid" || ext == ".midi" || ext == ".als";
}

var NativeFileStore::readText(const String& path) {
    if (! isAcceptablePath(path)) return fail("absolute path required", path);
    const File f(path.trim());
    if (! f.existsAsFile()) return fail("not found", f.getFullPathName());
    FileInputStream in(f);
    if (in.failedToOpen()) return fail("cannot open", f.getFullPathName());
    return ok(obj({
        {"path", var(f.getFullPathName())},
        {"text", var(in.readEntireStreamAsString())},
        {"bytes", var(static_cast<int64>(f.getSize()))},
        {"mtimeMs", var(mtimeMs(f))}
    }));
}

var NativeFileStore::writeText(const String& path, const String& text, bool keepBackup) {
    if (! isAcceptablePath(path)) return fail("absolute path required", path);
    const File f(path.trim());
    if (f.isDirectory()) return fail("path is a folder", f.getFullPathName());
    if (! f.getParentDirectory().createDirectory()) return fail("cannot create the parent folder", f.getFullPathName());

    File backup;
    if (const auto written = replaceFileWithText(f, text, keepBackup ? &backup : nullptr); written.failed())
        return fail("write failed: " + written.getErrorMessage(), f.getFullPathName());
    auto o = obj({
        {"path", var(f.getFullPathName())},
        {"bytes", var(static_cast<int64>(f.getSize()))},
        {"mtimeMs", var(mtimeMs(f))}
    });
    if (backup != File()) o->setProperty("backup", var(backup.getFullPathName()));
    return ok(o);
}

var NativeFileStore::writeBinary(const String& path, const String& base64) {
    if (! isAcceptablePath(path)) return fail("absolute path required", path);
    MemoryOutputStream decoded;
    if (base64.isEmpty() || ! Base64::convertFromBase64(decoded, base64))
        return fail("invalid base64 payload", path);
    const File f(path.trim());
    if (f.isDirectory()) return fail("path is a folder", f.getFullPathName());
    if (! f.getParentDirectory().createDirectory()) return fail("cannot create the parent folder", f.getFullPathName());
    if (const auto written = replaceFileWithData(f, decoded.getData(), decoded.getDataSize()); written.failed())
        return fail("write failed: " + written.getErrorMessage(), f.getFullPathName());
    return ok(obj({
        {"path", var(f.getFullPathName())},
        {"bytes", var(static_cast<int64>(decoded.getDataSize()))},
        {"mtimeMs", var(mtimeMs(f))}
    }));
}

namespace {
    /** left free on the drive of the show's files after a copy: a show still has to save */
    constexpr int64 kKeepFreeBytes = 1024LL * 1024 * 1024;

    bool roomFor(const File& folder, int64 bytes) {
        const auto free = folder.getBytesFreeOnVolume();
        return free <= 0 || free - bytes >= kKeepFreeBytes; // 0: the drive does not say
    }
}

var NativeFileStore::copyFile(const String& src, const String& dst, const String& sha256Hex, bool moveSrc) {
    if (! isAcceptablePath(src) || ! isAcceptablePath(dst)) return fail("absolute path required", dst);
    const File from(src.trim()), to(dst.trim());
    if (! from.existsAsFile()) return fail("not found", from.getFullPathName());
    const auto wanted = sha256Hex.trim().toLowerCase();
    if (wanted.length() != 64 || ! wanted.containsOnly("0123456789abcdef")) return fail("a SHA-256 is required", to.getFullPathName());
    if (moveSrc && ! from.hasFileExtension("partial")) return fail("only a .partial file is moved", from.getFullPathName());
    if (to.exists()) return fail("a file with that name exists", to.getFullPathName());
    const auto folder = to.getParentDirectory();
    if (! folder.createDirectory()) return fail("cannot create the parent folder", to.getFullPathName());
    if (! moveSrc && ! roomFor(folder, from.getSize())) return fail("not enough room on the drive", to.getFullPathName());

    // a short name of its own (a long song name may leave the path no room for a longer one), the same for the same audio:
    // what a quit mid-copy left is what the next try writes over
    const File tmp = moveSrc ? from : folder.getChildFile("~" + wanted.substring(0, 8));
    if (! moveSrc) tmp.setReadOnly(false);
    const auto stop = [&](const String& why) { tmp.setReadOnly(false); tmp.deleteFile(); return fail(why, to.getFullPathName()); };
    if (! moveSrc && ! from.copyFileTo(tmp)) return stop("the file could not be copied");
    tmp.setReadOnly(false);
    if (sha256(tmp.getFullPathName()) != wanted)
        return stop("its audio is not the audio the song was made from");
    if (to.exists() || ! tmp.moveFileTo(to)) return stop("the copy could not take its name");
    return ok(obj({ {"path", var(to.getFullPathName())}, {"bytes", var(static_cast<int64>(to.getSize()))} }));
}

var NativeFileStore::appendPartial(const String& path, const String& base64, int64 offset) {
    if (! isAcceptablePath(path)) return fail("absolute path required", path);
    const File f(path.trim());
    if (! f.hasFileExtension("partial")) return fail("only a .partial file is written in pieces", f.getFullPathName());
    if (f.isDirectory()) return fail("path is a folder", f.getFullPathName());
    MemoryOutputStream piece;
    if (base64.isNotEmpty() && ! Base64::convertFromBase64(piece, base64)) return fail("invalid base64 payload", f.getFullPathName());
    if (! f.getParentDirectory().createDirectory()) return fail("cannot create the parent folder", f.getFullPathName());
    if (offset == 0) f.deleteFile();
    if ((f.existsAsFile() ? f.getSize() : 0) != offset) return fail("a piece is missing", f.getFullPathName());
    if (! roomFor(f.getParentDirectory(), static_cast<int64>(piece.getDataSize()))) return fail("not enough room on the drive", f.getFullPathName());
    FileOutputStream out(f);
    if (out.failedToOpen() || ! out.write(piece.getData(), piece.getDataSize())) return fail("write failed", f.getFullPathName());
    out.flush();
    if (out.getStatus().failed()) return fail("write failed: " + out.getStatus().getErrorMessage(), f.getFullPathName());
    return ok(obj({ {"path", var(f.getFullPathName())}, {"bytes", var(offset + static_cast<int64>(piece.getDataSize()))} }));
}

var NativeFileStore::list(const String& dir) {
    if (! isAcceptablePath(dir)) return fail("absolute path required", dir);
    const File d(dir.trim());
    if (! d.isDirectory()) return fail("not a folder", d.getFullPathName());
    Array<File> children;
    d.findChildFiles(children, File::findFilesAndDirectories, false);
    struct ByName { static int compareElements(const File& a, const File& b) { return a.getFileName().compareNatural(b.getFileName()); } };
    ByName sorter;
    children.sort(sorter);
    Array<var> entries;
    for (const auto& c : children) {
        if (c.isHidden()) continue;
        entries.add(var(obj({
            {"name", var(c.getFileName())},
            {"path", var(c.getFullPathName())},
            {"isDir", var(c.isDirectory())},
            {"size", var(c.isDirectory() ? static_cast<int64>(0) : static_cast<int64>(c.getSize()))},
            {"mtimeMs", var(mtimeMs(c))}
        }).get()));
    }
    return ok(obj({ {"path", var(d.getFullPathName())}, {"entries", var(entries)} }));
}

var NativeFileStore::stat(const String& path) {
    if (! isAcceptablePath(path)) return fail("absolute path required", path);
    const File f(path.trim());
    const bool exists = f.exists();
    return ok(obj({
        {"path", var(f.getFullPathName())},
        {"exists", var(exists)},
        {"isDir", var(f.isDirectory())},
        {"isFile", var(f.existsAsFile())},
        {"size", var(f.existsAsFile() ? static_cast<int64>(f.getSize()) : static_cast<int64>(0))},
        {"mtimeMs", var(exists ? mtimeMs(f) : static_cast<int64>(0))}
    }));
}

var NativeFileStore::mkdir(const String& dir) {
    if (! isAcceptablePath(dir)) return fail("absolute path required", dir);
    const File d(dir.trim());
    if (d.existsAsFile()) return fail("a file with that name exists", d.getFullPathName());
    const bool existed = d.isDirectory();
    if (! existed && ! d.createDirectory()) return fail("cannot create folder", d.getFullPathName());
    return ok(obj({ {"path", var(d.getFullPathName())}, {"created", var(! existed)} }));
}

var NativeFileStore::remove(const String& path) {
    if (! isAcceptablePath(path)) return fail("absolute path required", path);
    const File f(path.trim());
    if (! f.exists()) return ok(obj({ {"path", var(f.getFullPathName())}, {"removed", var(false)} }));
    const bool done = f.moveToTrash() || f.deleteRecursively();
    if (! done) return fail("cannot remove", f.getFullPathName());
    return ok(obj({ {"path", var(f.getFullPathName())}, {"removed", var(true)} }));
}

String NativeFileStore::sha256(const String& path) {
    if (! isAcceptablePath(path)) return {};
    return strukture::helpers::NativeHelperJobService::sha256File(File(path.trim())).toLowerCase();
}

File NativeFileStore::defaultHome() {
    return File::getSpecialLocation(File::userDocumentsDirectory).getChildFile("StruKture");
}

var NativeFileStore::specialPaths() {
   #if JUCE_WINDOWS
    const auto localAppData = File::getSpecialLocation(File::windowsLocalAppData);
   #else
    const auto localAppData = File::getSpecialLocation(File::userApplicationDataDirectory);
   #endif
    return ok(obj({
        {"documents", var(File::getSpecialLocation(File::userDocumentsDirectory).getFullPathName())},
        {"localAppData", var(localAppData.getFullPathName())},
        // [0.61.0] the roaming one (Windows %APPDATA%): where SHOTZ keeps its control link's settings
        {"appData", var(File::getSpecialLocation(File::userApplicationDataDirectory).getFullPathName())},
        {"home", var(File::getSpecialLocation(File::userHomeDirectory).getFullPathName())},
        {"defaultHome", var(defaultHome().getFullPathName())},
        {"separator", var(String::charToString(File::getSeparatorChar()))}
    }));
}

} // namespace strukture::fs
