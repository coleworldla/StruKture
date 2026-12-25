// NativeFileStore.h — small, dialog-free file operations the UI uses for the
// project folder system (Documents\StruKture\{Projects,Songs}): read / write
// text atomically, list and stat folders, hash audio files, resolve the
// user's special folders. Every function is pure and testable; WebBridge
// wraps them as fs* native functions.
//
// Paths must be absolute. Relative paths, empty paths and traversal segments
// are refused so JavaScript can never address a file relative to the exe.

#pragma once

#include <juce_core/juce_core.h>

namespace strukture::fs {

class NativeFileStore {
public:
    // Absolute path without "." / ".." segments.
    static bool isAcceptablePath(const juce::String& path);

    /** a data file the UI may fetch through registerDataFile: .json .bin .struk .jsonl .txt .csv .rpp .mid .midi [0.40.0] */
    static bool isServableDataFile(const juce::File& file);

    // { ok, path, text } or { ok: false, error }
    static juce::var readText(const juce::String& path);

    // Atomic write (AtomicFileWrite.h). With keepBackup the previous
    // content survives as "<file>.bak" (rolling, one copy).
    // { ok, path, bytes, backup? } or { ok: false, error }
    static juce::var writeText(const juce::String& path, const juce::String& text, bool keepBackup);

    // Atomic binary write from a base64 payload (MIDI files into Songs\<slug>\Midi, …).
    // { ok, path, bytes } or { ok: false, error }
    static juce::var writeBinary(const juce::String& path, const juce::String& base64);

    // The song library's copy of a song's audio [0.66.1]: `src` copied to `dst` (with its parents), which takes its name only
    // once its bytes have `sha256`. Never over a file that is there; refused when the drive would be left with less than
    // 1 GB. With `moveSrc` the source is a ".partial" file written by appendPartial, which is renamed instead of copied.
    // Slow for a long file: call it off the message thread. { ok, path, bytes } or { ok: false, error } — nothing left behind.
    static juce::var copyFile(const juce::String& src, const juce::String& dst, const juce::String& sha256, bool moveSrc);

    // One piece of a file the page sends in pieces, at `offset` of "<file>.partial" (0 starts it anew). { ok, path, bytes }
    static juce::var appendPartial(const juce::String& path, const juce::String& base64, juce::int64 offset);

    // { ok, path, entries: [{ name, path, isDir, size, mtimeMs }] } — entries sorted by name.
    static juce::var list(const juce::String& dir);

    // { ok, path, exists, isDir, isFile, size, mtimeMs }
    static juce::var stat(const juce::String& path);

    // Creates the folder and its parents. { ok, path, created }
    static juce::var mkdir(const juce::String& dir);

    // Moves a file or folder to the trash / deletes it. { ok, path }
    static juce::var remove(const juce::String& path);

    // Lower-case hex SHA-256 of the file's bytes, "" when unreadable.
    static juce::String sha256(const juce::String& path);

    // { documents, localAppData, home, defaultHome } — defaultHome is Documents\StruKture.
    static juce::var specialPaths();

    static juce::File defaultHome();

private:
    static juce::var fail(const juce::String& error, const juce::String& path);
};

} // namespace strukture::fs
