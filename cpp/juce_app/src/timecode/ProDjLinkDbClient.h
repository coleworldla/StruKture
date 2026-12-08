#pragma once

// The players' remote database server ("dbserver"), as documented in the public DJ Link
// Ecosystem Analysis, "Track Metadata" (Deep Symmetry). StruKture asks the player a track
// was loaded from for that track's title, artist, duration, tempo and beat grid — the
// rekordbox analysis the DJ prepared — so a deck can be matched to a set-list song and its
// position read to the millisecond on players that only report beat numbers.

#include <juce_core/juce_core.h>

#include <cstdint>
#include <functional>
#include <vector>

namespace strukture::timecode::djlink::db {

constexpr uint32_t kMessageMagic = 0x872349ae;
constexpr uint32_t kSetupTxId = 0xfffffffe;

struct Field {
    enum class Kind { number, blob, text };
    Kind kind = Kind::number;
    /** byte width of a number field: 1, 2 or 4 */
    int width = 4;
    uint32_t number = 0;
    std::vector<uint8_t> bytes;
    juce::String text;

    static Field num(uint32_t value, int width = 4);
    static Field str(const juce::String& value);
    static Field blob(std::vector<uint8_t> value);
};

struct Message {
    uint32_t txId = 0;
    uint16_t type = 0;
    std::vector<Field> args;
};

/** the four bytes D · M · S_r · T_r carried in one number field */
uint32_t dmst(int device, int menu, int slot, int trackType);

std::vector<uint8_t> encodeField(const Field& field);
std::vector<uint8_t> encodeMessage(const Message& message);
/** the RemoteDBServer port query sent to TCP 12523 */
std::vector<uint8_t> portQuery();

/** One field from `data`: bytes consumed, 0 = incomplete, -1 = malformed. */
int decodeField(const uint8_t* data, size_t size, Field& out);
/** One message from `data`: bytes consumed, 0 = incomplete, -1 = malformed (error says why). */
int decodeMessage(const uint8_t* data, size_t size, Message& out, juce::String& error);

/** A player's scrolling waveform: 150 columns a second, as the player draws it. */
struct Waveform {
    /** "3band" (CDJ-3000: low, mid, high a column - measured on real tracks, frontend/src/engine/deckVisual.ts) · "color" (NXS2: 2 bytes, rgb + height) · "mono" (1 byte, whiteness + height) */
    juce::String style;
    int perSecond = 150;
    int entryBytes = 0;
    std::vector<uint8_t> data;
};

/** "PWV7" → the four ASCII bytes in reverse order as one number, which is how tag requests name a tag or a file extension. */
uint32_t fourccNumber(const char* text);
/** The entries of an analysis tag inside a tag reply's blob (found by its four-character code); false when it is not there. */
bool parseWaveformTag(const std::vector<uint8_t>& blob, const char* fourcc, int entryBytes, Waveform& out);
/** The mono detail waveform (one byte a column) from a 4a02 reply's blob; `durationSec` helps find where the columns start. */
bool parseMonoDetail(const std::vector<uint8_t>& blob, double durationSec, Waveform& out);

/** One phrase of rekordbox's phrase analysis ("song structure", PSSI): where it starts, what it is. */
struct Phrase {
    int index = 0;
    /** the beat it starts on, counted from 1 along the track's beat grid */
    int beat = 0;
    /** the phrase's kind, read by the track's mood (see phraseLabel) */
    int kind = 0;
    int k1 = 0, k2 = 0, k3 = 0;
    /** a fill-in leads into the next phrase, from beatFill */
    int fill = 0;
    int beatFill = 0;
};

struct SongStructure {
    /** 1 high · 2 mid · 3 low (0: none) */
    int mood = 0;
    /** the beat the last phrase ends on */
    int endBeat = 0;
    /** the lighting bank rekordbox's phrase colours come from (0 default · 1 cool … 8 club 2) */
    int bank = 0;
    std::vector<Phrase> phrases;
};

/**
 * The PSSI tag of an EXT analysis file, found by its code in a tag reply's blob. rekordbox 6 masks every byte after the
 * phrase count with a 19-byte key, each byte plus that count; the mood says which (a masked mood reads far above 3).
 */
bool parseSongStructure(const std::vector<uint8_t>& blob, SongStructure& out);
/** rekordbox's name for a phrase — "Intro 1", "Up 2", "Chorus", "Verse 3" … — from its kind, flags and the track's mood. */
juce::String phraseLabel(int mood, const Phrase& phrase);

/** The PPTH tag of a DAT analysis file: where the track's audio file is on the player's media ("/Contents/…"). */
bool parsePathTag(const std::vector<uint8_t>& blob, juce::String& out);

/** One rekordbox cue of a track [0.40.0]: a hot cue (A–H) or a memory point, a point or a loop. */
struct CuePoint {
    /** 0 = a memory point · 1-8 = hot cue A-H */
    int hot = 0;
    bool loop = false;
    /** the track's time at 100 % tempo from the start of its audio file (ms); endMs only for a loop */
    uint32_t startMs = 0;
    uint32_t endMs = 0;
    /** the name the DJ gave it in rekordbox ("" = none) */
    juce::String name;
    /** the colour rekordbox shows a hot cue in (hasRgb); colorId = rekordbox's colour index of a memory point (0 = none, not mapped) */
    bool hasRgb = false;
    uint8_t r = 0, g = 0, b = 0;
    int colorId = 0;
};
/** a cue tier's bit: 1 the extended list (ext) · 2 the original one (std) · 4 the EXT file's PCO2 tags (anlz) */
constexpr uint8_t kCueTierExt = 1, kCueTierStd = 2, kCueTierAnlz = 4;
struct CueList {
    /** "ext" the extended list (2b04 → 4e02: names, colours, A–H and memory points) · "std" the original one (2104 → 4702: hot cues
        A–C and memory points, no names or colours — Beat Link's CueList.parseNexusEntries reads memory points from it too) ·
        "anlz" the EXT file's PCO2 tags · "" none read */
    juce::String source;
    std::vector<CuePoint> cues;
    /** what this source can carry — ADOPT CUES never pairs, removes or recolours a cue outside it:
        hot cues up to this many letters (8 = A–H, 3 = A–C, 0 = none), memory points, names, colours */
    int hotMax = 0;
    bool memory = false, names = false, colours = false;
    /** what became of each tier (kCueTier* bits) [0.40.0]. askedTiers: asked this time. refusedTiers: answered with another reply
        type — no such list for this track (an answer: the next track is asked for it again). silentTiers: nothing at all came
        back within the ask's whole budget, the connection still up (the service skips a tier only once it was silent on several
        tracks in a row). unansweredTiers: no
        usable answer — silent, slow (part of an answer, or a budget the session's deadline had cut short) or a lost connection;
        a slow answer is never remembered as "never answers". skippedTiers: not asked, because skipTiers said so. */
    uint8_t askedTiers = 0, refusedTiers = 0, silentTiers = 0, unansweredTiers = 0, skippedTiers = 0;
    /** the read stopped early because giveWay asked it to (a track's details wait): nothing was read — ask again */
    bool gaveWay = false;
};
/** A 4e02 reply's blob: variable-length little-endian entries; `count` = the reply's last argument (0 = walk the blob).
    False only when count > 0 and no entry could be read. */
bool parseExtendedCueList(const std::vector<uint8_t>& blob, uint32_t count, std::vector<CuePoint>& out);
/** A 4702 reply's blob: 36-byte little-endian entries, times in half-frames (1/150 s). */
bool parseCueList(const std::vector<uint8_t>& blob, std::vector<CuePoint>& out);
/** Every PCO2 tag in a tag reply's blob (EXT file; type 0 memory, 1 hot), big-endian, comments UTF-16BE; says which types it
    found. False when there is none. */
bool parseCueTags(const std::vector<uint8_t>& blob, std::vector<CuePoint>& out, bool& sawMemory, bool& sawHot);
/** The bridge's cue array: [{hot, loop, startMs, endMs (void unless a loop), name, rgb "#rrggbb" or "", colorId}] */
juce::var cuesToVar(const std::vector<CuePoint>& cues);

struct TrackMetadata {
    juce::String title;
    juce::String artist;
    juce::String album;
    juce::String key;
    juce::String genre;
    juce::String comment;
    int durationSec = 0;
    double bpm = 0.0;
    /** every beat's time at 100 % tempo (seconds) and its beat-in-bar number */
    std::vector<double> beatSec;
    std::vector<uint8_t> beatInBar;
    Waveform waveform;
    /** the album art's id (0: none) and the art itself (JPEG, 240 × 240 where rekordbox has it) */
    uint32_t artworkId = 0;
    std::vector<uint8_t> artwork;
    SongStructure structure;
    /** the audio file on the player's media, from the track's analysis */
    juce::String filePath;
};

/** Fill title / artist / … from the menu items (type 4101) of a rendered metadata menu. */
void applyMenuItems(const std::vector<Message>& items, TrackMetadata& out);
/** Fill the beat grid from the blob of a beat grid response (type 4602). */
bool applyBeatGrid(const std::vector<uint8_t>& blob, TrackMetadata& out);

struct TrackRequest {
    juce::String playerIp;
    /** our device number: the dbserver only answers a player number that is present on the network */
    int ourDevice = 0;
    int slot = 0;
    int trackType = 1;
    uint32_t rekordboxId = 0;
    bool wantBeatGrid = true;
    bool wantWaveform = true;
    /** a CDJ-3000 serves the 3-band waveform its screen shows; others the NXS2 colour one, then mono */
    bool preferThreeBand = false;
    bool wantPhrases = true;
    bool wantArtwork = true;
    bool wantPath = true;
    /** only the file path (DECK HISTORY's SAVE of a track no longer on a deck): no menu, grid, waveform or art */
    bool pathOnly = false;
};

/** Blocking: port query, setup, metadata menu, beat grid, waveform, phrases, art, file path, teardown. Call from a worker thread. */
bool fetchTrack(const TrackRequest& request, TrackMetadata& out, juce::String& error, int timeoutMs = 6000);

/** Blocking, its own dbserver session (port query, setup, the tiers, teardown): the track's cues — the extended list, else the
    original one, else the PCO2 tags — skipping the tiers in `skipTiers`. Each ask has its own `askMs` budget; the session `timeoutMs`.
    True once a session was opened (out.source may still be ""); false (error says why) when none could be. Call from a worker.
    `giveWay` is asked between slices of every wait (at most kGiveWaySliceMs apart): true stops the read at once — the session
    is closed, nothing is kept and out.gaveWay is set (false is returned), so a deck's details never wait behind a cue read. */
bool fetchCues(const TrackRequest& request, uint8_t skipTiers, CueList& out, juce::String& error, int askMs = 1500, int timeoutMs = 6000,
               const std::function<bool()>& giveWay = {});
/** how often a cue read asks giveWay while it waits for the player (ms) */
constexpr double kGiveWaySliceMs = 50.0;

} // namespace strukture::timecode::djlink::db
