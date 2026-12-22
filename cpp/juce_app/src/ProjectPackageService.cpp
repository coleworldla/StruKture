// ProjectPackageService.cpp - see the header: the page plans a package, this zips and unzips it.

#include "ProjectPackageService.h"
#include "AtomicFileWrite.h"

namespace strukture::package {

using namespace juce;

namespace {

constexpr int maxEntries = 60000;
constexpr int maxEntryNameLength = 240;

// A FileOutputStream the job can stop: ZipFile::Builder has no cancel of its own, but it gives up when a write fails.
class StoppableOutput final : public OutputStream
{
public:
    StoppableOutput(FileOutputStream& target, const std::atomic_bool& stopFlag) : inner(target), stop(stopFlag) {}
    bool write(const void* data, size_t size) override { return !stop.load() && inner.write(data, size); }
    void flush() override { inner.flush(); }
    int64 getPosition() override { return inner.getPosition(); }
    bool setPosition(int64 position) override { return inner.setPosition(position); }

private:
    FileOutputStream& inner;
    const std::atomic_bool& stop;
};

struct PackEntry { String name; File src; String text; bool isText = false; int level = 0; };
struct UnpackEntry { String name; File dst; };

/** everything handed to `out` is on the disk: its last bytes wait in its buffer until now */
bool flushed(FileOutputStream& out)
{
    out.flush();
    return ! out.getStatus().failed() && out.getFile().getSize() == out.getPosition();
}

} // namespace

bool ProjectPackageService::isSafeEntryName(const String& name)
{
    if (name.isEmpty() || name.length() > maxEntryNameLength) return false;
    if (name.startsWithChar('/') || name.endsWithChar('/')) return false;
    if (name.containsAnyOf("\\:*?\"<>|") || name.containsChar(0)) return false;
    StringArray parts;
    parts.addTokens(name, "/", "");
    for (const auto& part : parts)
        if (part.isEmpty() || part == "." || part == ".." || part != part.trim() || part.endsWithChar('.')) return false;
    return true;
}

bool ProjectPackageService::isSafeAbsolutePath(const String& path)
{
    if (path.isEmpty() || path.length() > 1024 || path.containsChar(0) || ! File::isAbsolutePath(path)) return false;
    StringArray parts;
    parts.addTokens(path.replaceCharacter('\\', '/'), "/", "");
    for (const auto& part : parts)
        if (part == "." || part == "..") return false;
    return true;
}

var ProjectPackageService::failure(const String& error)
{
    auto* o = new DynamicObject();
    o->setProperty("ok", false);
    o->setProperty("error", error);
    return var(o);
}

ProjectPackageService::~ProjectPackageService()
{
    const ScopedLock sl(jobsLock);
    for (auto* job : jobs) job->cancelRequested = true;
    for (auto* job : jobs) if (job->worker.joinable()) job->worker.join();
}

ProjectPackageService::Job* ProjectPackageService::findJob(const String& jobId) const
{
    for (auto* job : jobs) if (job->id == jobId) return job;
    return nullptr;
}

void ProjectPackageService::pruneFinishedJobs()
{
    for (int i = jobs.size(); --i >= 0;)
    {
        auto* job = jobs.getUnchecked(i);
        if (job->finished.load() && jobs.size() > 6)
        {
            if (job->worker.joinable()) job->worker.join();
            jobs.remove(i);
        }
    }
}

ProjectPackageService::Job& ProjectPackageService::newJob()
{
    pruneFinishedJobs();
    auto* job = jobs.add(new Job());
    job->id = "pkg_" + Uuid().toString().removeCharacters("-").substring(0, 16);
    return *job;
}

var ProjectPackageService::createStart(const String& destPath, const var& entriesVar)
{
    // [0.48.0] or a Notch project: a .dfx is a zip too (LYRICS › CSV WORDS writes a song's Lyric Visualizer.dfx)
    if (! isSafeAbsolutePath(destPath) || ! (destPath.endsWithIgnoreCase(".strukpkg") || destPath.endsWithIgnoreCase(".dfx")))
        return failure("A package is written to an absolute path that ends in .strukpkg (or .dfx, a Notch project).");
    const auto* list = entriesVar.getArray();
    if (list == nullptr || list->isEmpty() || list->size() > maxEntries)
        return failure("A package needs between 1 and " + String(maxEntries) + " entries.");

    auto entries = std::make_shared<std::vector<PackEntry>>();
    StringArray seen;
    int64 total = 0;
    for (const auto& item : *list)
    {
        PackEntry e;
        e.name = item.getProperty("name", var()).toString();
        if (! isSafeEntryName(e.name)) return failure("Not a name a package may carry: " + e.name);
        if (seen.contains(e.name, true)) return failure("Two entries share the name " + e.name);
        seen.add(e.name);
        if (item.hasProperty("text"))
        {
            e.isText = true;
            e.text = item.getProperty("text", var()).toString();
            e.level = 6;
            total += (int64) e.text.getNumBytesAsUTF8();
        }
        else
        {
            const auto src = item.getProperty("src", var()).toString();
            if (! isSafeAbsolutePath(src)) return failure("Not an absolute file path: " + src);
            e.src = File(src);
            if (! e.src.existsAsFile()) return failure("This file is not there any more: " + src);
            total += e.src.getSize();
        }
        if (item.hasProperty("level")) e.level = jlimit(0, 9, (int) item.getProperty("level", 0));
        entries->push_back(std::move(e));
    }
    if (total > maxPackageBytes)
        return failure("This package would be " + String((double) total / (1024.0 * 1024.0 * 1024.0), 2) + " GB; one package file holds at most "
                       + String((double) maxPackageBytes / (1024.0 * 1024.0 * 1024.0), 1) + " GB. Leave the stems out, or package the show in two projects.");
    const File dest(destPath);
    if (! dest.getParentDirectory().isDirectory()) return failure("The folder for the package does not exist: " + dest.getParentDirectory().getFullPathName());

    const ScopedLock sl(jobsLock);
    auto& job = newJob();
    job.message = "writing " + dest.getFileName();
    job.worker = std::thread([&job, entries, dest, total]
    {
        const auto tmp = strukture::fs::temporaryBeside(dest);
        String error;
        {
            ZipFile::Builder builder;
            for (const auto& e : *entries)
            {
                if (e.isText)
                {
                    const auto utf8 = e.text.toRawUTF8();
                    builder.addEntry(new MemoryInputStream(utf8, std::strlen(utf8), true), e.level, e.name, Time::getCurrentTime());
                }
                else builder.addFile(e.src, e.level, e.name);
            }
            tmp.deleteFile();
            FileOutputStream file(tmp);
            if (file.failedToOpen()) error = "Could not write beside " + dest.getFullPathName() + ": " + file.getStatus().getErrorMessage();
            else
            {
                StoppableOutput out(file, job.cancelRequested);
                double progress = 0.0;
                std::atomic_bool writing { true };
                // the builder reports into a plain double while it blocks: a watcher copies it to the job
                std::thread watcher([&] { while (writing.load()) { job.progress = progress; Thread::sleep(100); } });
                const bool ok = builder.writeToStream(out, &progress);
                writing = false;
                watcher.join();
                if (! flushed(file) || ! ok) error = job.cancelRequested.load() ? "cancelled" : "The package could not be written - is the disk full?";
            }
        }
        if (error.isEmpty() && ! strukture::fs::putInPlace(tmp, dest)) error = (dest.existsAsFile() ? "Could not replace " : "Could not name the finished package ") + dest.getFullPathName();
        if (error.isNotEmpty()) tmp.deleteFile();

        const ScopedLock lock(job.lock);
        if (error.isEmpty())
        {
            job.state = "done"; job.progress = 1.0; job.files = (int) entries->size(); job.bytes = dest.getSize(); job.path = dest.getFullPathName();
            job.message = String((int) entries->size()) + " files, " + String((double) job.bytes / (1024.0 * 1024.0), 1) + " MB";
        }
        else { job.state = error == "cancelled" ? "cancelled" : "failed"; job.error = error == "cancelled" ? String() : error; }
        ignoreUnused(total);
        job.finished = true;
    });

    auto* o = new DynamicObject();
    o->setProperty("ok", true);
    o->setProperty("jobId", job.id);
    return var(o);
}

var ProjectPackageService::extractStart(const String& packagePath, const var& mappingVar)
{
    if (! isSafeAbsolutePath(packagePath)) return failure("Not an absolute path: " + packagePath);
    const File package(packagePath);
    if (! package.existsAsFile()) return failure("This package is not there: " + packagePath);
    const auto* list = mappingVar.getArray();
    if (list == nullptr || list->isEmpty() || list->size() > maxEntries) return failure("Nothing to take out of the package.");

    auto mapping = std::make_shared<std::vector<UnpackEntry>>();
    StringArray seen;
    for (const auto& item : *list)
    {
        UnpackEntry e;
        e.name = item.getProperty("name", var()).toString();
        const auto dst = item.getProperty("dst", var()).toString();
        if (! isSafeEntryName(e.name)) return failure("Not a name a package may carry: " + e.name);
        if (! isSafeAbsolutePath(dst)) return failure("Not an absolute destination: " + dst);
        if (seen.contains(dst, true)) return failure("Two entries would land on " + dst);
        seen.add(dst);
        e.dst = File(dst);
        mapping->push_back(std::move(e));
    }

    const ScopedLock sl(jobsLock);
    auto& job = newJob();
    job.message = "reading " + package.getFileName();
    job.worker = std::thread([&job, mapping, package]
    {
        String error;
        StringArray skipped;
        int files = 0;
        int64 done = 0, total = 0;
        {
            ZipFile zip(package);
            std::vector<int> indices;
            for (const auto& e : *mapping)
            {
                const int index = zip.getIndexOfFileName(e.name, false);
                const auto* entry = index >= 0 ? zip.getEntry(index) : nullptr;
                if (entry == nullptr) { error = "The package has no " + e.name + " - it is incomplete or not a StruKture package."; break; }
                if (entry->isSymbolicLink) { error = e.name + " is a link, not a file; the package is refused."; break; }
                indices.push_back(index);
                total += entry->uncompressedSize;
            }
            HeapBlock<char> block(1 << 16);
            for (size_t i = 0; error.isEmpty() && i < mapping->size(); ++i)
            {
                const auto& e = (*mapping)[i];
                const auto* entry = zip.getEntry(indices[i]);
                if (e.dst.exists()) { skipped.add(e.dst.getFullPathName()); done += entry->uncompressedSize; continue; }   // never overwritten
                if (! e.dst.getParentDirectory().createDirectory()) { error = "Could not make the folder " + e.dst.getParentDirectory().getFullPathName(); break; }
                const auto tmp = strukture::fs::temporaryBeside(e.dst);
                tmp.deleteFile();
                {
                    std::unique_ptr<InputStream> in(zip.createStreamForEntry(indices[i]));
                    FileOutputStream out(tmp);
                    if (in == nullptr || out.failedToOpen()) { error = "Could not write " + e.dst.getFullPathName(); break; }
                    int64 written = 0;
                    for (;;)
                    {
                        if (job.cancelRequested.load()) { error = "cancelled"; break; }
                        const int n = in->read(block.getData(), 1 << 16);
                        if (n <= 0) break;
                        if (! out.write(block.getData(), (size_t) n)) { error = "Could not write " + e.dst.getFullPathName() + " - is the disk full?"; break; }
                        written += n; done += n;
                        job.progress = total > 0 ? (double) done / (double) total : 0.0;
                    }
                    if (! flushed(out) && error.isEmpty()) error = "Could not write " + e.dst.getFullPathName() + " - is the disk full?";
                    if (error.isEmpty() && written != entry->uncompressedSize) error = e.name + " is damaged in this package (" + String(written) + " of " + String(entry->uncompressedSize) + " bytes).";
                }
                if (error.isEmpty() && ! tmp.moveFileTo(e.dst)) error = "Could not name " + e.dst.getFullPathName();
                if (error.isNotEmpty()) { tmp.deleteFile(); break; }
                ++files;
                const ScopedLock lock(job.lock);
                job.message = e.name;
            }
        }
        const ScopedLock lock(job.lock);
        job.skipped = skipped; job.files = files; job.bytes = done;
        if (error.isEmpty()) { job.state = "done"; job.progress = 1.0; job.message = String(files) + " files written, " + String(skipped.size()) + " already there"; }
        else { job.state = error == "cancelled" ? "cancelled" : "failed"; job.error = error == "cancelled" ? String() : error; }
        job.finished = true;
    });

    auto* o = new DynamicObject();
    o->setProperty("ok", true);
    o->setProperty("jobId", job.id);
    return var(o);
}

var ProjectPackageService::status(const String& jobId) const
{
    const ScopedLock sl(jobsLock);
    const auto* job = findJob(jobId);
    if (job == nullptr) return failure("No such package job.");
    const ScopedLock lock(job->lock);
    auto* o = new DynamicObject();
    o->setProperty("ok", true);
    o->setProperty("state", job->state);
    o->setProperty("progress", job->progress.load());
    o->setProperty("message", job->message);
    o->setProperty("error", job->error);
    o->setProperty("files", job->files);
    o->setProperty("bytes", (double) job->bytes);
    o->setProperty("path", job->path);
    Array<var> skipped;
    for (const auto& s : job->skipped) skipped.add(s);
    o->setProperty("skipped", skipped);
    return var(o);
}

var ProjectPackageService::cancel(const String& jobId)
{
    const ScopedLock sl(jobsLock);
    auto* job = findJob(jobId);
    if (job == nullptr) return failure("No such package job.");
    job->cancelRequested = true;
    auto* o = new DynamicObject();
    o->setProperty("ok", true);
    return var(o);
}

var ProjectPackageService::list(const String& packagePath) const
{
    if (! isSafeAbsolutePath(packagePath)) return failure("Not an absolute path: " + packagePath);
    const File package(packagePath);
    if (! package.existsAsFile()) return failure("This package is not there: " + packagePath);
    ZipFile zip(package);
    if (zip.getNumEntries() <= 0) return failure(package.getFileName() + " is not a StruKture package (it holds no files).");
    if (zip.getNumEntries() > maxEntries) return failure(package.getFileName() + " holds too many files.");
    Array<var> entries;
    for (int i = 0; i < zip.getNumEntries(); ++i)
    {
        const auto* entry = zip.getEntry(i);
        if (entry == nullptr || entry->filename.endsWithChar('/')) continue;                    // a folder marker
        auto* e = new DynamicObject();
        e->setProperty("name", entry->filename);
        e->setProperty("size", (double) entry->uncompressedSize);
        e->setProperty("safe", isSafeEntryName(entry->filename) && ! entry->isSymbolicLink);
        entries.add(var(e));
    }
    auto* o = new DynamicObject();
    o->setProperty("ok", true);
    o->setProperty("entries", entries);
    o->setProperty("bytes", (double) package.getSize());
    return var(o);
}

var ProjectPackageService::readText(const String& packagePath, const String& name, int maxBytes) const
{
    if (! isSafeAbsolutePath(packagePath) || ! isSafeEntryName(name)) return failure("Not a package path and entry name.");
    const File package(packagePath);
    if (! package.existsAsFile()) return failure("This package is not there: " + packagePath);
    ZipFile zip(package);
    const int index = zip.getIndexOfFileName(name, false);
    const auto* entry = index >= 0 ? zip.getEntry(index) : nullptr;
    if (entry == nullptr) return failure(package.getFileName() + " has no " + name + " - it is not a StruKture package.");
    if (entry->isSymbolicLink || entry->uncompressedSize > maxBytes) return failure(name + " is too large to read this way.");
    std::unique_ptr<InputStream> in(zip.createStreamForEntry(index));
    if (in == nullptr) return failure("Could not read " + name);
    auto* o = new DynamicObject();
    o->setProperty("ok", true);
    o->setProperty("text", in->readEntireStreamAsString());
    return var(o);
}

} // namespace strukture::package
