// backup/BackupFiles.h - BACKUP STRUKTURE [0.43.0]: the file sync's native half (1.4.17): the streamed SHA-256, the hash
// cache (<home>\Backup\sha-cache.json, by path + size + mtime), the pacing of a transfer, the destination rule and the
// incoming file written beside its destination and renamed into place - never over a file that is there (I10). The
// peer (BackupPeer.cpp) drives these from its files thread; the page plans what to fetch and where (backupFiles.ts).

#pragma once

#include <juce_core/juce_core.h>

#include "backup/BackupTypes.h"

#include <cstdint>
#include <functional>
#include <map>
#include <memory>
#include <string>

namespace strukture::backup::files {

/** SHA-256 (FIPS 180-4) fed a piece at a time, so a file is hashed as it is read or written */
class Sha256 {
public:
    Sha256();
    void update(const void* data, size_t n);
    /** the digest as 64 lowercase hex; the object is spent after it */
    std::string hex();

private:
    void block(const uint8_t* p);
    uint32_t h[8];
    uint8_t buf[64];
    size_t used = 0;
    uint64_t total = 0;
};

/** the SHA-256 of a file, read in 1 MiB pieces; `more(bytesSoFar)` is asked before each piece (false: cancelled, "") and
 *  may wait there to pace the read */
juce::String hashFile(const juce::File& f, const std::function<bool(juce::int64 bytesSoFar)>& more = {});

/** standard base64 (RFC 4648, padded) - the `fd` chunks' encoding */
std::string base64Encode(const void* data, size_t n);
/** false on a character that is not base64 */
bool base64Decode(const std::string& text, std::string& out);

/** sha256 by path, valid while the file's size and modification time are what they were */
class HashCache {
public:
    /** where it lives (loads it); an empty File keeps it in memory only */
    void setFile(const juce::File& f);
    bool lookup(const juce::File& f, juce::String& sha) const;
    void store(const juce::File& f, const juce::String& sha);
    /** writes the file when something changed */
    void save();

private:
    struct Entry { juce::int64 size = 0, mtime = 0; juce::String sha; };
    juce::File where;
    std::map<juce::String, Entry> entries;
    bool dirty = false;
};

/** a destination the STANDBY may write: an absolute path strictly under the StruKture home the page reported */
bool dstAllowed(const juce::File& dst, const juce::File& home);

/** Bytes per second: how many may go now, from a start and what has gone. The clock is the caller's (tests step it). */
class Pacer {
public:
    void start(double nowSec) { startedAt = nowSec; sent = 0; }
    /** bytes that may go now at `bps` (0 once ahead of the budget) */
    juce::int64 allowance(double nowSec, double bps, juce::int64 burst) const;
    void spent(juce::int64 n) { sent += n; }
    juce::int64 total() const { return sent; }
    double since() const { return startedAt; }

private:
    double startedAt = 0.0;
    juce::int64 sent = 0;
};

/** One incoming file: written to <dst>.part-<tag>, hashed as it is written, renamed onto `dst` only when every byte is
 *  there, the hash is the one announced, and `dst` still does not exist. Any failure deletes the part file. */
class Incoming {
public:
    enum class Result { ok, exists, mismatch, size, io };
    ~Incoming();
    bool begin(const juce::File& dst, const juce::String& tag, juce::int64 size, const juce::String& sha256);
    bool write(const void* data, size_t n);
    /** the stream ended: check and rename */
    Result finish(const juce::String& sha256End);
    void abort();
    juce::int64 written() const { return got; }
    juce::int64 size() const { return want; }
    const juce::File& destination() const { return dst; }
    static const char* reason(Result r);

private:
    juce::File dst, part;
    std::unique_ptr<juce::FileOutputStream> out;
    Sha256 hash;
    juce::String sha;
    juce::int64 want = 0, got = 0;
};

/** what a destination holds now: "" nothing (it may be written), "have" the same bytes, "exists" other bytes, "dst" a
 *  place the STANDBY never writes */
juce::String checkDestination(const juce::File& dst, const juce::File& home, const juce::String& sha256);

} // namespace strukture::backup::files
