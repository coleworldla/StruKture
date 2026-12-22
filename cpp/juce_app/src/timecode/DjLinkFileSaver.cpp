#include "timecode/DjLinkFileSaver.h"

using namespace juce;

namespace strukture::timecode::djlink {

FileSaver::FileSaver(PathLookup pathLookup, Fetch fetcher)
    : Thread("StruKture DJ Link file saver"), lookup(std::move(pathLookup)), fetch(std::move(fetcher)) {
    if (!fetch)
        fetch = [](const String& ip, const String& mountPath, const String& filePath, const File& destination,
                   const nfs::Progress& progress, String& error) {
            return nfs::fetchFile(ip, mountPath, filePath, destination, progress, error);
        };
}

FileSaver::~FileSaver() {
    signalThreadShouldExit();
    wake.signal();
    stopThread(-1);   // a fetch asks for its stop with every packet, and a player that is gone times out
}

String FileSaver::safeName(const String& name) {
    String out = name.trim().replaceCharacters("\\/:*?\"<>|", "---------").removeCharacters("\r\n\t");
    while (out.endsWithChar('.') || out.endsWithChar(' ')) out = out.dropLastCharacters(1);
    return out.isEmpty() ? String("track") : out.substring(0, 120);
}

File FileSaver::freeFile(const File& folder, const String& name, const String& extension) {
    const String ext = extension.startsWithChar('.') || extension.isEmpty() ? extension : "." + extension;
    File f = folder.getChildFile(name + ext);
    for (int n = 2; f.exists() && n < 1000; ++n) f = folder.getChildFile(name + " (" + String(n) + ")" + ext);
    return f;
}

int FileSaver::start(Request request, String& error) {
    if (request.ip.isEmpty()) { error = "the player the track came from is not on the network"; return 0; }
    if (nfs::mountPathForSlot(request.slot).isEmpty()) { error = "only a track on a USB stick or SD card can be saved"; return 0; }
    if (request.filePath.isEmpty() && request.rekordboxId == 0) { error = "no track to save"; return 0; }
    std::lock_guard<std::mutex> lock(mutex);
    const int id = nextId++;
    Job job;
    job.id = id;
    job.title = request.title.isNotEmpty() ? request.title : request.name;
    job.filePath = request.filePath;
    history.push_back(job);
    if (history.size() > 200) history.erase(history.begin());
    queue.emplace_back(id, std::move(request));
    if (!isThreadRunning()) startThread(Priority::low);
    wake.signal();
    return id;
}

std::vector<FileSaver::Job> FileSaver::jobs() const {
    std::lock_guard<std::mutex> lock(mutex);
    return history;
}

FileSaver::Job* FileSaver::findLocked(int id) {
    for (auto& job : history)
        if (job.id == id) return &job;
    return nullptr;
}

bool FileSaver::cancel(int id) {
    std::lock_guard<std::mutex> lock(mutex);
    for (auto it = queue.begin(); it != queue.end(); ++it)
        if (it->first == id) {
            queue.erase(it);
            if (auto* job = findLocked(id)) { job->state = "stopped"; job->error = "stopped"; }
            return true;
        }
    if (auto* job = findLocked(id); job && job->state == "running") { stopId = id; return true; }
    return false;
}

void FileSaver::run() {
    while (!threadShouldExit()) {
        std::pair<int, Request> next;
        {
            std::lock_guard<std::mutex> lock(mutex);
            if (!queue.empty()) { next = std::move(queue.front()); queue.pop_front(); }
        }
        if (next.first == 0) { wake.wait(500); continue; }
        const int id = next.first;
        Request& request = next.second;
        auto update = [&](const std::function<void(Job&)>& fn) {
            std::lock_guard<std::mutex> lock(mutex);
            if (auto* job = findLocked(id)) fn(*job);
        };
        update([](Job& j) { j.state = "running"; });

        String error;
        String filePath = request.filePath;
        if (filePath.isEmpty() && !(lookup && lookup(request, filePath, error))) {
            update([&](Job& j) { j.state = "failed"; j.error = error.isNotEmpty() ? error : "the player has no file path for this track"; });
            continue;
        }
        // (the player's path is not a path on this computer: its extension is read off the text)
        const String leaf = filePath.fromLastOccurrenceOf("/", false, false);
        const String extension = leaf.containsChar('.') ? leaf.fromLastOccurrenceOf(".", true, false) : String();
        request.folder.createDirectory();
        const File destination = freeFile(request.folder, safeName(request.name), extension);
        update([&](Job& j) { j.filePath = filePath; j.path = destination.getFullPathName(); });
        const bool ok = fetch(request.ip, nfs::mountPathForSlot(request.slot), filePath, destination,
                              [&](int64 done, int64 total) {
                                  update([&](Job& j) { j.done = done; j.total = total; });
                                  return !threadShouldExit() && stopId.load() != id;
                              },
                              error);
        const bool stopped = stopId.load() == id;
        if (stopped) stopId = 0;
        update([&](Job& j) {
            j.state = ok ? "done" : stopped ? "stopped" : "failed";
            j.error = ok ? String() : stopped ? String("stopped") : error;
            if (!ok) j.path.clear();
        });
    }
}

} // namespace strukture::timecode::djlink
