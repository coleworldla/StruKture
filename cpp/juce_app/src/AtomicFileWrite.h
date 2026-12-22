// AtomicFileWrite.h — a file replaced whole, or left as it was [0.64.0]: a temporary beside it, written, flushed and
// checked, then renamed over it. JUCE's replaceWithText / replaceWithData do not check their write: on a full disk the
// part that fitted took the old file's place.

#pragma once

#include <juce_core/juce_core.h>

#include <functional>

namespace strukture::fs {

/** a free name beside `target`. 11 characters: a folder Windows could make (at most 247) leaves room for it within the 259 a
 *  path may have, however long the file's own name is */
inline juce::File temporaryBeside(const juce::File& target) {
    for (;;) {
        const auto file = target.getSiblingFile("t" + juce::Uuid().toString().substring(0, 6) + ".tmp");
        if (! file.exists()) return file;
    }
}

/** write the new file `file`; ok only when every byte is on the disk */
inline juce::Result writeWhole(const juce::File& file, const std::function<bool(juce::FileOutputStream&)>& write) {
    const auto failed = [](const juce::Result& status) {
        const auto why = status.getErrorMessage().trim();
        return juce::Result::fail(why.isNotEmpty() ? why : juce::String("the file could not be written whole - is the disk full?"));
    };
    juce::int64 bytes = 0;
    {
        juce::FileOutputStream out(file);
        if (out.failedToOpen() || ! write(out)) return failed(out.getStatus());
        out.flush();
        if (out.getStatus().failed()) return failed(out.getStatus());
        bytes = out.getPosition();
    }
    return file.getSize() == bytes ? juce::Result::ok() : failed(juce::Result::ok());
}

/** how often a write tries to take the name, 20 ms apart: a virus scanner or a sync client has the old file open for a moment.
 *  A save from a dialog waits longer than one the running show makes by itself */
constexpr int kTries = 5, kPatientTries = 25;

/** a file nobody is meant to write over: an archived or protected show */
inline bool isProtected(const juce::File& file) { return file.exists() && ! file.hasWriteAccess(); }

/** `temporary` takes `target`'s name; false leaves `target` as it was */
inline bool putInPlace(const juce::File& temporary, const juce::File& target, int tries = kTries) {
    if (isProtected(target)) return false;   // the way around below could: Windows renames a read-only file
    for (int i = 0; i < tries; ++i) {
        if (i > 0) juce::Thread::sleep(20);
        // (a replace that fails may have taken the old file away already: the next try finds the name free and takes it)
        if (temporary.replaceFileIn(target)) return true;
    }
    if (! target.existsAsFile()) return false;
    // some network shares cannot rename over a file: the old one steps aside, and comes back if the new one cannot take its name
    const auto aside = temporaryBeside(target);
    if (! target.moveFileTo(aside)) return false;
    if (temporary.moveFileTo(target)) {
        aside.deleteFile();
        return true;
    }
    aside.moveFileTo(target);
    return false;
}

/** keep `target`'s content as "<name>.bak". When that fails the .bak of before stays, and the result is File() */
inline juce::File keepBackup(const juce::File& target) {
    const auto backup = target.getSiblingFile(target.getFileName() + ".bak");
    const auto temporary = temporaryBeside(target);
    if (target.copyFileTo(temporary) && temporary.getSize() == target.getSize() && putInPlace(temporary, backup)) return backup;
    temporary.deleteFile();
    return {};
}

/** replace `target` (its folder exists) with what `write` writes. With `backup`, the old content is kept as its .bak and
 *  *backup says where (File() when it could not be: the write itself still counts) */
inline juce::Result replaceFile(const juce::File& target, const std::function<bool(juce::FileOutputStream&)>& write,
                                juce::File* backup = nullptr, int tries = kTries) {
    if (isProtected(target)) return juce::Result::fail("the old file is read-only");
    const bool replaces = target.existsAsFile();
    const auto temporary = temporaryBeside(target);
    auto result = writeWhole(temporary, write);
    if (result.wasOk()) {
        if (backup != nullptr && replaces) *backup = keepBackup(target);
        if (! putInPlace(temporary, target, tries)) {
            // never the only copy there is: the old file went and the new one could not take its name
            if (replaces && ! target.exists()) return juce::Result::fail("the file could not be given its name: it is " + temporary.getFullPathName());
            result = juce::Result::fail("the old file could not be replaced - is it open in another program?");
        }
    }
    if (result.failed()) temporary.deleteFile();
    return result;
}

/** as File::replaceWithText writes it (UTF-8, line ends CR LF unless told otherwise) */
inline juce::Result replaceFileWithText(const juce::File& target, const juce::String& text, juce::File* backup = nullptr,
                                        const char* lineFeed = "\r\n", int tries = kTries) {
    return replaceFile(target, [&](juce::FileOutputStream& out) { return out.writeText(text, false, false, lineFeed); }, backup, tries);
}

inline juce::Result replaceFileWithData(const juce::File& target, const void* data, size_t bytes, int tries = kTries) {
    return replaceFile(target, [&](juce::FileOutputStream& out) { return bytes == 0 || out.write(data, bytes); }, nullptr, tries);
}

} // namespace strukture::fs
