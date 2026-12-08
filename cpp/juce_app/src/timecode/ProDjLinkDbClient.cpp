#include "timecode/ProDjLinkDbClient.h"

#include "timecode/ProDjLinkPackets.h"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <memory>

using namespace juce;

namespace strukture::timecode::djlink::db {
namespace {
constexpr uint8_t kNum1 = 0x0f;
constexpr uint8_t kNum2 = 0x10;
constexpr uint8_t kNum4 = 0x11;
constexpr uint8_t kBlob = 0x14;
constexpr uint8_t kText = 0x26;
/** the largest blob / string accepted from a player (a beat grid of a three-hour track is ~170 kB) */
constexpr uint32_t kMaxPayload = 8u * 1024u * 1024u;
/** the most cues one track's list is read to (rekordbox keeps 8 hot cues and a few dozen memory points) */
constexpr size_t kMaxCues = 256;

void putU32(std::vector<uint8_t>& out, uint32_t value) {
    out.push_back(static_cast<uint8_t>((value >> 24) & 0xff));
    out.push_back(static_cast<uint8_t>((value >> 16) & 0xff));
    out.push_back(static_cast<uint8_t>((value >> 8) & 0xff));
    out.push_back(static_cast<uint8_t>(value & 0xff));
}

uint8_t argTag(const Field& field) {
    switch (field.kind) {
        case Field::Kind::text: return 0x02;
        case Field::Kind::blob: return 0x03;
        case Field::Kind::number: break;
    }
    return 0x06;
}

uint16_t le16(const uint8_t* data) { return static_cast<uint16_t>(data[0] | (data[1] << 8)); }
uint32_t le32(const uint8_t* data) {
    return static_cast<uint32_t>(data[0]) | (static_cast<uint32_t>(data[1]) << 8)
         | (static_cast<uint32_t>(data[2]) << 16) | (static_cast<uint32_t>(data[3]) << 24);
}

/** UTF-16 text of `bytes` bytes (little or big endian), up to its first NUL */
String utf16Text(const uint8_t* p, size_t bytes, bool bigEndian) {
    std::vector<CharPointer_UTF16::CharType> units;
    units.reserve(bytes / 2 + 1);
    for (size_t i = 0; i + 1 < bytes; i += 2) {
        const auto unit = bigEndian ? static_cast<uint16_t>((p[i] << 8) | p[i + 1]) : static_cast<uint16_t>(p[i] | (p[i + 1] << 8));
        if (unit == 0) break;
        units.push_back(static_cast<CharPointer_UTF16::CharType>(unit));
    }
    units.push_back(0);
    return String(CharPointer_UTF16(units.data()));
}

/** cues in the order they play, at most kMaxCues */
void sortCues(std::vector<CuePoint>& cues) {
    std::stable_sort(cues.begin(), cues.end(), [](const CuePoint& a, const CuePoint& b) { return a.startMs < b.startMs; });
    if (cues.size() > kMaxCues) cues.resize(kMaxCues);
}

/** A socket plus the bytes received but not yet decoded: one network read may hold several messages (rekordbox), or half of one. */
class MessageReader {
public:
    explicit MessageReader(StreamingSocket& s) : socket(s) {}

    bool read(Message& out, double deadlineMs, String& error) {
        for (;;) {
            if (!buffer.empty()) {
                const int used = decodeMessage(buffer.data(), buffer.size(), out, error);
                if (used < 0) return false;
                if (used > 0) {
                    buffer.erase(buffer.begin(), buffer.begin() + used);
                    return true;
                }
            }
            if (!fill(deadlineMs, error)) return false;
        }
    }

    bool readExactly(size_t count, std::vector<uint8_t>& out, double deadlineMs, String& error) {
        while (buffer.size() < count)
            if (!fill(deadlineMs, error)) return false;
        out.assign(buffer.begin(), buffer.begin() + static_cast<long>(count));
        buffer.erase(buffer.begin(), buffer.begin() + static_cast<long>(count));
        return true;
    }

    /** the last read ran out of time with the connection still up (a real timeout, not a lost connection) [0.40.0] */
    bool timedOut = false;
    /** the connection went: lost, or closed by the player */
    bool lost = false;
    /** a reply came back with another type than the one asked for (exchange): the player does not have what was asked */
    bool otherReply = false;
    /** every byte received so far: an ask that got part of its answer was slow, not silent */
    size_t received = 0;
    /** asked between slices of every wait: true stops the read (gaveWay) — a cue read lets a deck's details go first */
    std::function<bool()> giveWay;
    bool gaveWay = false;

private:
    bool fill(double deadlineMs, String& error) {
        for (;;) {
            const double left = deadlineMs - Time::getMillisecondCounterHiRes();
            if (left <= 0.0) { error = "the player did not answer in time"; timedOut = true; return false; }
            if (gaveWay || (giveWay && giveWay())) { error = "stopped to let a track's details go first"; gaveWay = true; return false; }
            const int ready = socket.waitUntilReady(true, static_cast<int>(std::ceil(giveWay ? std::min(left, kGiveWaySliceMs) : left)));
            if (ready < 0) { error = "connection lost"; lost = true; return false; }
            if (ready == 0) continue;   // a slice ended, or the deadline: the top of the loop tells them apart
            uint8_t chunk[4096];
            const int got = socket.read(chunk, sizeof(chunk), false);
            if (got <= 0) { error = "the player closed the connection"; lost = true; return false; }
            received += static_cast<size_t>(got);
            buffer.insert(buffer.end(), chunk, chunk + got);
            return true;
        }
    }

    StreamingSocket& socket;
    std::vector<uint8_t> buffer;
};

bool send(StreamingSocket& socket, const std::vector<uint8_t>& bytes, String& error) {
    if (socket.write(bytes.data(), static_cast<int>(bytes.size())) != static_cast<int>(bytes.size())) {
        error = "could not send to the player";
        return false;
    }
    return true;
}

bool exchange(StreamingSocket& socket, MessageReader& reader, const Message& request, uint16_t expectType,
              Message& response, double deadlineMs, String& error) {
    if (!send(socket, encodeMessage(request), error)) return false;
    // skip anything left over from an earlier transaction
    for (;;) {
        if (!reader.read(response, deadlineMs, error)) return false;
        if (response.txId == request.txId) break;
    }
    if (response.type != expectType) {
        reader.otherReply = true;
        error = "player answered " + String::toHexString(static_cast<int>(response.type)) + " to "
              + String::toHexString(static_cast<int>(request.type));
        return false;
    }
    return true;
}

/** A dbserver session up to its setup: the port query on 12523, the connection, the greeting, the setup naming our device.
    `giveWay` (a cue read) is asked between slices of each wait. */
bool openSession(const TrackRequest& request, double deadline, StreamingSocket& socket, std::unique_ptr<MessageReader>& reader,
                 String& error, const std::function<bool()>& giveWay = {}) {
    if (request.ourDevice < 1 || request.ourDevice > 0x7f) {
        error = "no player number to ask with";
        return false;
    }
    StreamingSocket query;
    const int queryMs = static_cast<int>(std::max(1.0, deadline - Time::getMillisecondCounterHiRes()));
    if (!query.connect(request.playerIp, kDbQueryPort, queryMs)) {
        error = "could not reach " + request.playerIp + ":" + String(kDbQueryPort);
        return false;
    }
    if (!send(query, portQuery(), error)) return false;
    MessageReader portReader(query);
    portReader.giveWay = giveWay;
    std::vector<uint8_t> portBytes;
    if (!portReader.readExactly(2, portBytes, deadline, error)) return false;
    query.close();
    const int port = (portBytes[0] << 8) | portBytes[1];
    if (port <= 0) { error = "the player offers no database server"; return false; }

    // the whole exchange shares one deadline: a slow first connect leaves less for the second
    const int left = static_cast<int>(deadline - Time::getMillisecondCounterHiRes());
    if (left <= 0 || !socket.connect(request.playerIp, port, left)) {
        error = "could not reach the database server on " + request.playerIp + ":" + String(port);
        return false;
    }
    reader = std::make_unique<MessageReader>(socket);
    reader->giveWay = giveWay;
    if (!send(socket, encodeField(Field::num(1)), error)) return false;
    std::vector<uint8_t> greeting;
    if (!reader->readExactly(5, greeting, deadline, error)) return false;

    Message response;
    if (!exchange(socket, *reader, Message { kSetupTxId, 0x0000, { Field::num(static_cast<uint32_t>(request.ourDevice)) } },
                  0x4000, response, deadline, error)) {
        error = "database setup refused (" + error + ")";
        return false;
    }
    return true;
}

/** An analysis tag (a waveform, the phrases, the file path, the cues) from one of the track's analysis files: its blob, or empty.
    `answered` (when given): whether the player answered at all — an empty blob is an answer (no such tag), a failed ask is not. */
std::vector<uint8_t> requestTag(StreamingSocket& socket, MessageReader& reader, uint32_t& txId, const TrackRequest& request,
                                int trackType, const char* tag, const char* extension, double until, bool* answered = nullptr) {
    ++txId;
    Message reply;
    String ignored;
    if (answered) *answered = false;
    if (!exchange(socket, reader, Message { txId, 0x2c04, {
            Field::num(dmst(request.ourDevice, 1, request.slot, trackType)), Field::num(request.rekordboxId),
            Field::num(fourccNumber(tag)), Field::num(fourccNumber(extension)) } },
            0x4f02, reply, until, ignored))
        return {};
    if (answered) *answered = true;
    if (reply.args.size() < 4 || reply.args[3].kind != Field::Kind::blob) return {};
    return std::move(reply.args[3].bytes);
}
} // namespace

Field Field::num(uint32_t value, int width) {
    Field field;
    field.kind = Kind::number;
    field.width = width == 1 || width == 2 ? width : 4;
    field.number = value;
    return field;
}

Field Field::str(const String& value) {
    Field field;
    field.kind = Kind::text;
    field.text = value;
    return field;
}

Field Field::blob(std::vector<uint8_t> value) {
    Field field;
    field.kind = Kind::blob;
    field.bytes = std::move(value);
    return field;
}

uint32_t dmst(int device, int menu, int slot, int trackType) {
    return (static_cast<uint32_t>(device & 0xff) << 24) | (static_cast<uint32_t>(menu & 0xff) << 16)
         | (static_cast<uint32_t>(slot & 0xff) << 8) | static_cast<uint32_t>(trackType & 0xff);
}

std::vector<uint8_t> encodeField(const Field& field) {
    std::vector<uint8_t> out;
    switch (field.kind) {
        case Field::Kind::number:
            if (field.width == 1) {
                out.push_back(kNum1);
                out.push_back(static_cast<uint8_t>(field.number & 0xff));
            } else if (field.width == 2) {
                out.push_back(kNum2);
                out.push_back(static_cast<uint8_t>((field.number >> 8) & 0xff));
                out.push_back(static_cast<uint8_t>(field.number & 0xff));
            } else {
                out.push_back(kNum4);
                putU32(out, field.number);
            }
            break;
        case Field::Kind::blob:
            out.push_back(kBlob);
            putU32(out, static_cast<uint32_t>(field.bytes.size()));
            out.insert(out.end(), field.bytes.begin(), field.bytes.end());
            break;
        case Field::Kind::text: {
            out.push_back(kText);
            std::vector<uint16_t> units;
            // raw UTF-16 code units, surrogate pairs included, then the NUL every dbserver string ends with
            for (const auto* p = field.text.toUTF16().getAddress(); *p != 0; ++p) units.push_back(static_cast<uint16_t>(*p));
            units.push_back(0);
            putU32(out, static_cast<uint32_t>(units.size()));
            for (auto unit : units) {
                out.push_back(static_cast<uint8_t>((unit >> 8) & 0xff));
                out.push_back(static_cast<uint8_t>(unit & 0xff));
            }
            break;
        }
    }
    return out;
}

std::vector<uint8_t> encodeMessage(const Message& message) {
    std::vector<uint8_t> out;
    auto append = [&out](const Field& field) {
        const auto bytes = encodeField(field);
        out.insert(out.end(), bytes.begin(), bytes.end());
    };
    append(Field::num(kMessageMagic));
    append(Field::num(message.txId));
    append(Field::num(message.type, 2));
    append(Field::num(static_cast<uint32_t>(message.args.size()), 1));
    std::vector<uint8_t> tags(12, 0);
    for (size_t i = 0; i < message.args.size() && i < tags.size(); ++i) tags[i] = argTag(message.args[i]);
    append(Field::blob(tags));
    for (const auto& arg : message.args) append(arg);
    return out;
}

std::vector<uint8_t> portQuery() {
    std::vector<uint8_t> out { 0x00, 0x00, 0x00, 0x0f };
    const char* name = "RemoteDBServer";
    out.insert(out.end(), name, name + std::strlen(name));
    out.push_back(0x00);
    return out;
}

int decodeField(const uint8_t* data, size_t size, Field& out) {
    if (size < 1) return 0;
    const uint8_t tag = data[0];
    out = Field {};
    switch (tag) {
        case kNum1:
            if (size < 2) return 0;
            out = Field::num(data[1], 1);
            return 2;
        case kNum2:
            if (size < 3) return 0;
            out = Field::num(readU16(data + 1), 2);
            return 3;
        case kNum4:
            if (size < 5) return 0;
            out = Field::num(readU32(data + 1), 4);
            return 5;
        case kBlob: {
            if (size < 5) return 0;
            const uint32_t length = readU32(data + 1);
            if (length > kMaxPayload) return -1;
            if (size < 5 + static_cast<size_t>(length)) return 0;
            out = Field::blob(std::vector<uint8_t>(data + 5, data + 5 + length));
            return static_cast<int>(5 + length);
        }
        case kText: {
            if (size < 5) return 0;
            const uint32_t chars = readU32(data + 1);
            if (chars > kMaxPayload / 2) return -1;
            const size_t bytes = static_cast<size_t>(chars) * 2;
            if (size < 5 + bytes) return 0;
            std::vector<CharPointer_UTF16::CharType> units;
            units.reserve(chars + 1);
            for (size_t i = 0; i < chars; ++i) {
                const auto unit = static_cast<uint16_t>((data[5 + i * 2] << 8) | data[5 + i * 2 + 1]);
                if (unit == 0) break;
                units.push_back(static_cast<CharPointer_UTF16::CharType>(unit));
            }
            units.push_back(0);
            out = Field::str(String(CharPointer_UTF16(units.data())));
            return static_cast<int>(5 + bytes);
        }
        default:
            return -1;
    }
}

int decodeMessage(const uint8_t* data, size_t size, Message& out, String& error) {
    size_t at = 0;
    Field field;
    auto next = [&](Field& into) -> int {
        const int used = decodeField(data + at, size - at, into);
        if (used > 0) at += static_cast<size_t>(used);
        return used;
    };
    int used = next(field);
    if (used <= 0) { if (used < 0) error = "malformed dbserver field"; return used; }
    if (field.kind != Field::Kind::number || field.number != kMessageMagic) {
        error = "dbserver message without its magic";
        return -1;
    }
    Message message;
    if ((used = next(field)) <= 0) return used < 0 ? (error = "malformed transaction id", -1) : 0;
    message.txId = field.number;
    if ((used = next(field)) <= 0) return used < 0 ? (error = "malformed message type", -1) : 0;
    message.type = static_cast<uint16_t>(field.number);
    if ((used = next(field)) <= 0) return used < 0 ? (error = "malformed argument count", -1) : 0;
    const uint32_t count = field.number;
    if (count > 12) { error = "too many dbserver arguments"; return -1; }
    if ((used = next(field)) <= 0) return used < 0 ? (error = "malformed argument tags", -1) : 0;
    if (field.kind != Field::Kind::blob) { error = "dbserver tags are not a blob"; return -1; }
    const std::vector<uint8_t> tags = field.bytes;
    for (uint32_t i = 0; i < count; ++i) {
        // a blob always follows a number holding its length; when that is 0 the blob is left out of the
        // message entirely (the tags still list it) — reading on would take the next message's first field
        const bool blobTag = i < tags.size() && tags[i] == 0x03;
        if (blobTag && !message.args.empty() && message.args.back().kind == Field::Kind::number && message.args.back().number == 0) {
            message.args.push_back(Field::blob({}));
            continue;
        }
        Field arg;
        if ((used = next(arg)) <= 0) return used < 0 ? (error = "malformed dbserver argument", -1) : 0;
        message.args.push_back(std::move(arg));
    }
    out = std::move(message);
    error.clear();
    return static_cast<int>(at);
}

void applyMenuItems(const std::vector<Message>& items, TrackMetadata& out) {
    for (const auto& item : items) {
        if (item.type != 0x4101 || item.args.size() < 7) continue;
        // CDJ-3000s put more in the two high bytes of the item type
        const uint32_t type = item.args[6].number & 0xffff;
        const uint32_t id = item.args[1].number;
        const String label = item.args[3].kind == Field::Kind::text ? item.args[3].text.trim() : String();
        switch (type) {
            case 0x0004:
                out.title = label;
                // the title item carries the album art's id in its ninth argument
                if (item.args.size() > 8 && item.args[8].kind == Field::Kind::number) out.artworkId = item.args[8].number;
                break;
            case 0x0007: out.artist = label; break;
            case 0x0002: out.album = label; break;
            case 0x000b: out.durationSec = static_cast<int>(id); break;
            case 0x000d: out.bpm = static_cast<double>(id) / 100.0; break;
            case 0x000f: out.key = label; break;
            case 0x0006: out.genre = label; break;
            case 0x0023: out.comment = label; break;
            default: break;
        }
    }
}

bool applyBeatGrid(const std::vector<uint8_t>& blob, TrackMetadata& out) {
    out.beatSec.clear();
    out.beatInBar.clear();
    if (blob.size() < 0x14 + 16) return false;
    const size_t entries = std::min<size_t>((blob.size() - 0x14) / 16, 50000);
    double previous = -1.0;
    for (size_t i = 0; i < entries; ++i) {
        const uint8_t* entry = blob.data() + 0x14 + i * 16;
        const uint16_t inBar = le16(entry);
        const double seconds = static_cast<double>(le32(entry + 4)) / 1000.0;
        if (inBar < 1 || inBar > 16 || seconds < previous) break;
        out.beatSec.push_back(seconds);
        out.beatInBar.push_back(static_cast<uint8_t>(inBar));
        previous = seconds;
    }
    return !out.beatSec.empty();
}

uint32_t fourccNumber(const char* text) {
    uint32_t value = 0;
    for (int i = 3; i >= 0; --i) {
        const auto c = static_cast<uint8_t>(i < static_cast<int>(std::strlen(text)) ? text[i] : 0);
        value = (value << 8) | c;
    }
    return value;
}

bool parseWaveformTag(const std::vector<uint8_t>& blob, const char* fourcc, int entryBytes, Waveform& out) {
    const size_t n = blob.size();
    // the tag as rekordbox's analysis file holds it: four-character code, header length, tag length,
    // bytes per entry, entry count, one unknown word — the entries start where the header ends
    for (size_t p = 0; p + 24 <= n; ++p) {
        if (std::memcmp(blob.data() + p, fourcc, 4) != 0) continue;
        const uint32_t headerLength = readU32(blob.data() + p + 4);
        const uint32_t bytesPerEntry = readU32(blob.data() + p + 12);
        const uint32_t entries = readU32(blob.data() + p + 16);
        if (static_cast<int>(bytesPerEntry) != entryBytes || headerLength < 20 || headerLength > 64 || entries == 0) continue;
        const size_t start = p + headerLength;
        const size_t bytes = static_cast<size_t>(entries) * bytesPerEntry;
        if (start + bytes > n) continue;
        out.data.assign(blob.begin() + static_cast<long>(start), blob.begin() + static_cast<long>(start + bytes));
        out.entryBytes = entryBytes;
        out.perSecond = 150;
        return true;
    }
    // no code in the blob: the documented layout — bytes per entry at 34, the count at 38, entries from 40
    if (n >= 0x40) {
        const uint32_t bytesPerEntry = readU32(blob.data() + 0x34);
        const uint32_t entries = readU32(blob.data() + 0x38);
        const size_t bytes = static_cast<size_t>(entries) * bytesPerEntry;
        if (static_cast<int>(bytesPerEntry) == entryBytes && entries > 0 && 0x40 + bytes <= n) {
            out.data.assign(blob.begin() + 0x40, blob.begin() + static_cast<long>(0x40 + bytes));
            out.entryBytes = entryBytes;
            out.perSecond = 150;
            return true;
        }
    }
    return false;
}

bool parseMonoDetail(const std::vector<uint8_t>& blob, double durationSec, Waveform& out) {
    if (parseWaveformTag(blob, "PWV3", 1, out)) return true;
    if (blob.empty()) return false;
    // a bare column list, perhaps behind a short header: 150 columns a second say where it begins
    size_t start = 0;
    if (durationSec > 0.0) {
        const auto expected = static_cast<long>(std::lround(durationSec * 150.0));
        const long spare = static_cast<long>(blob.size()) - expected;
        if (spare > 0 && spare <= 64) start = static_cast<size_t>(spare);
    }
    out.data.assign(blob.begin() + static_cast<long>(start), blob.end());
    out.entryBytes = 1;
    out.perSecond = 150;
    return !out.data.empty();
}

bool parseSongStructure(const std::vector<uint8_t>& blob, SongStructure& out) {
    // the 19 bytes rekordbox 6 masks a PSSI tag with, each plus the phrase count (DJ Link Ecosystem Analysis, "Song Structure")
    static constexpr uint8_t kMask[19] = { 0xcb, 0xe1, 0xee, 0xfa, 0xe5, 0xee, 0xad, 0xee, 0xe9, 0xd2, 0xe9, 0xeb, 0xe1, 0xe9, 0xf3, 0xe8, 0xe9, 0xf4, 0xe1 };
    const size_t n = blob.size();
    for (size_t p = 0; p + 0x20 <= n; ++p) {
        if (std::memcmp(blob.data() + p, "PSSI", 4) != 0) continue;
        const uint32_t headerLength = readU32(blob.data() + p + 4);
        const uint32_t entryBytes = readU32(blob.data() + p + 12);
        const uint16_t count = readU16(blob.data() + p + 16);
        if (headerLength < 0x20 || headerLength > 64 || entryBytes < 24 || entryBytes > 64 || count == 0 || count > 4096) continue;
        const size_t length = headerLength + static_cast<size_t>(count) * entryBytes;
        if (p + length > n) continue;
        std::vector<uint8_t> tag(blob.begin() + static_cast<long>(p), blob.begin() + static_cast<long>(p + length));
        // masked: the mood (1 – 3 in the clear) reads far higher; every byte after the count is masked, the key repeating
        if (readU16(tag.data() + 0x12) > 20)
            for (size_t i = 0x12; i < tag.size(); ++i) tag[i] ^= static_cast<uint8_t>(kMask[(i - 0x12) % 19] + count);
        SongStructure s;
        s.mood = readU16(tag.data() + 0x12);
        if (s.mood < 1 || s.mood > 3) continue;
        s.endBeat = readU16(tag.data() + 0x1a);
        s.bank = tag[0x1e];
        for (uint16_t i = 0; i < count; ++i) {
            const uint8_t* e = tag.data() + headerLength + static_cast<size_t>(i) * entryBytes;
            Phrase phrase;
            phrase.index = readU16(e);
            phrase.beat = readU16(e + 2);
            phrase.kind = readU16(e + 4);
            phrase.k1 = e[7];
            phrase.k2 = e[9];
            phrase.k3 = e[0x13];
            phrase.fill = e[0x15];
            phrase.beatFill = readU16(e + 0x16);
            if (phrase.beat < 1) break;
            s.phrases.push_back(phrase);
        }
        if (s.phrases.empty()) continue;
        out = std::move(s);
        return true;
    }
    return false;
}

String phraseLabel(int mood, const Phrase& p) {
    if (mood == 1) {
        switch (p.kind) {
            case 1: return p.k1 == 1 ? "Intro 1" : "Intro 2";
            case 2: return p.k2 == 1 ? "Up 3" : p.k3 == 1 ? "Up 2" : "Up 1";
            case 3: return "Down";
            case 5: return p.k1 == 1 ? "Chorus 1" : "Chorus 2";
            case 6: return p.k1 == 1 ? "Outro 1" : "Outro 2";
            default: return "Phrase";
        }
    }
    // mid and low: the same names, low's 1b / 1c and 2b / 2c shown as rekordbox shows them
    static const char* mid[] = { "", "Intro", "Verse 1", "Verse 2", "Verse 3", "Verse 4", "Verse 5", "Verse 6", "Bridge", "Chorus", "Outro" };
    static const char* low[] = { "", "Intro", "Verse 1", "Verse 1", "Verse 1", "Verse 2", "Verse 2", "Verse 2", "Bridge", "Chorus", "Outro" };
    if (p.kind < 1 || p.kind > 10) return "Phrase";
    return mood == 3 ? low[p.kind] : mid[p.kind];
}

bool parsePathTag(const std::vector<uint8_t>& blob, String& out) {
    const size_t n = blob.size();
    for (size_t p = 0; p + 0x10 <= n; ++p) {
        if (std::memcmp(blob.data() + p, "PPTH", 4) != 0) continue;
        const uint32_t headerLength = readU32(blob.data() + p + 4);
        const uint32_t pathBytes = readU32(blob.data() + p + 12);
        if (headerLength < 0x10 || headerLength > 64 || pathBytes < 2 || pathBytes > 8192 || p + headerLength + pathBytes > n) continue;
        // UTF-16 big endian, ending in a NUL
        std::vector<CharPointer_UTF16::CharType> units;
        for (size_t i = 0; i + 1 < pathBytes; i += 2) {
            const auto unit = static_cast<uint16_t>((blob[p + headerLength + i] << 8) | blob[p + headerLength + i + 1]);
            if (unit == 0) break;
            units.push_back(static_cast<CharPointer_UTF16::CharType>(unit));
        }
        units.push_back(0);
        out = String(CharPointer_UTF16(units.data()));
        return out.isNotEmpty();
    }
    return false;
}

bool fetchTrack(const TrackRequest& request, TrackMetadata& out, String& error, int timeoutMs) {
    const double deadline = Time::getMillisecondCounterHiRes() + timeoutMs;
    StreamingSocket socket;
    std::unique_ptr<MessageReader> readerPtr;
    if (!openSession(request, deadline, socket, readerPtr, error)) return false;
    MessageReader& reader = *readerPtr;
    Message response;

    const int trackType = request.trackType > 0 ? request.trackType : 1;
    uint32_t txId = 1;
    auto requestTag = [&](const char* tag, const char* extension) -> std::vector<uint8_t> {
        return db::requestTag(socket, reader, txId, request, trackType, tag, extension, deadline);
    };
    auto readPath = [&]() {
        if (request.wantPath) parsePathTag(requestTag("PPTH", "DAT"), out.filePath);
    };
    auto finish = [&]() {
        String ignored;
        send(socket, encodeMessage(Message { kSetupTxId, 0x0100, {} }), ignored);
        socket.close();
    };
    if (request.pathOnly) {
        readPath();
        finish();
        if (out.filePath.isEmpty()) { error = "the player has no file path for this track"; return false; }
        error.clear();
        return true;
    }

    const uint16_t metadataType = trackType == 1 ? 0x2002 : 0x2202;
    if (!exchange(socket, reader,
                  Message { txId, metadataType, { Field::num(dmst(request.ourDevice, 1, request.slot, trackType)), Field::num(request.rekordboxId) } },
                  0x4000, response, deadline, error))
        return false;
    const uint32_t available = response.args.size() >= 2 ? response.args[1].number : 0;
    if (available == 0 || available == 0xffffffffu) { error = "the player has no such track"; return false; }

    ++txId;
    const uint32_t limit = std::min<uint32_t>(available, 64);
    if (!send(socket, encodeMessage(Message { txId, 0x3000, {
            Field::num(dmst(request.ourDevice, 1, request.slot, trackType)), Field::num(0), Field::num(limit),
            Field::num(0), Field::num(limit), Field::num(0) } }), error))
        return false;
    std::vector<Message> items;
    for (;;) {
        Message item;
        if (!reader.read(item, deadline, error)) return false;
        if (item.txId != txId) continue;
        if (item.type == 0x4201) break;
        if (item.type == 0x4101) items.push_back(std::move(item));
        else if (item.type != 0x4001) { error = "unexpected menu message " + String::toHexString(static_cast<int>(item.type)); return false; }
    }
    applyMenuItems(items, out);

    if (request.wantBeatGrid) {
        ++txId;
        Message grid;
        String gridError;
        if (exchange(socket, reader,
                     Message { txId, 0x2204, { Field::num(dmst(request.ourDevice, 8, request.slot, trackType)), Field::num(request.rekordboxId) } },
                     0x4602, grid, deadline, gridError)) {
            // a zero length means no grid, and the blob is then left out of the message entirely
            if (grid.args.size() >= 4 && grid.args[3].kind == Field::Kind::blob) applyBeatGrid(grid.args[3].bytes, out);
        }
    }

    if (request.wantWaveform) {
        // the richest waveform the player has: CDJ-3000 3-band, NXS2 colour, then the mono one every player keeps
        auto tagWave = [&](const char* tag, const char* extension, int entryBytes, const char* style) {
            const auto blob = requestTag(tag, extension);
            if (blob.empty()) return false;
            Waveform wave;
            wave.style = style;
            if (!parseWaveformTag(blob, tag, entryBytes, wave)) return false;
            out.waveform = std::move(wave);
            return true;
        };
        bool got = request.preferThreeBand && tagWave("PWV7", "2EX", 3, "3band");
        if (!got) got = tagWave("PWV5", "EXT", 2, "color");
        // the mono detail request names menu 1 in captures, 8 in the diagram: ask with 1, then 8
        for (int menu : { 1, 8 }) {
            if (got) break;
            ++txId;
            Message reply;
            String ignored;
            if (!exchange(socket, reader, Message { txId, 0x2904, {
                    Field::num(dmst(request.ourDevice, menu, request.slot, trackType)), Field::num(request.rekordboxId), Field::num(0) } },
                    0x4a02, reply, deadline, ignored))
                continue;
            if (reply.args.size() < 4 || reply.args[3].kind != Field::Kind::blob) continue;
            Waveform wave;
            wave.style = "mono";
            if (parseMonoDetail(reply.args[3].bytes, out.durationSec, wave)) {
                out.waveform = std::move(wave);
                got = true;
            }
        }
    }

    // rekordbox's phrase analysis, in the EXT file (a track analysed without it has none)
    if (request.wantPhrases) parseSongStructure(requestTag("PSSI", "EXT"), out.structure);
    readPath();

    // the album art: 240 × 240 where rekordbox made it (an extra argument 1), else the 80 × 80 every export has
    if (request.wantArtwork && out.artworkId != 0) {
        for (const bool large : { true, false }) {
            ++txId;
            Message reply;
            String ignored;
            Message ask { txId, 0x2003, { Field::num(dmst(request.ourDevice, 8, request.slot, trackType)), Field::num(out.artworkId) } };
            if (large) ask.args.push_back(Field::num(1));
            if (!exchange(socket, reader, ask, 0x4002, reply, deadline, ignored)) continue;
            // a zero length leaves the blob out of the message
            if (reply.args.size() >= 4 && reply.args[3].kind == Field::Kind::blob && !reply.args[3].bytes.empty()) {
                out.artwork = std::move(reply.args[3].bytes);
                break;
            }
        }
    }

    finish();
    error.clear();
    return out.title.isNotEmpty() || out.durationSec > 0;
}

// ---- rekordbox cues [0.40.0] (ADOPT CUES)
//
// The layouts follow the public DJ Link Ecosystem Analysis, "Track Metadata › Cue Lists" (Deep Symmetry,
// https://djl-analysis.deepsymmetry.org/djl-analysis/track_metadata.html), Beat Link's CueList.java (parseNexusEntries,
// parseNxs2Entries: https://github.com/Deep-Symmetry/beat-link) and Crate Digger's rekordbox_anlz.ksy (cue_extended_tag,
// cue_extended_entry: https://github.com/Deep-Symmetry/crate-digger), all read 2026-10-20. No capture of a real player's
// reply has been checked against them here: the colour bytes after a named hot cue in particular are as documented, not seen.

bool parseExtendedCueList(const std::vector<uint8_t>& blob, uint32_t count, std::vector<CuePoint>& out) {
    // 4e02: variable-length little-endian entries, each starting with its own length (Beat Link parseNxs2Entries)
    out.clear();
    const size_t n = blob.size();
    size_t at = 0;
    uint32_t read = 0;
    while (at + 0x14 <= n && (count == 0 || read < count) && out.size() < kMaxCues) {
        const uint8_t* e = blob.data() + at;
        const uint32_t len = le32(e);
        if (len < 0x14 || at + len > n) break;
        at += len;
        ++read;
        const int hot = e[4];
        // H 00 and Fl 00: an unused entry (the analysis: "ignore the entry"); a hot cue past H is none rekordbox makes
        if (hot > 8 || (hot == 0 && e[6] == 0)) continue;
        CuePoint cue;
        cue.hot = hot;
        cue.loop = e[6] == 2;
        // milliseconds (Beat Link converts these with timeToHalfFrame)
        cue.startMs = le32(e + 12);
        if (cue.loop) {
            cue.endMs = le32(e + 16);
            if (cue.endMs <= cue.startMs) { cue.loop = false; cue.endMs = 0; }
        }
        cue.colorId = len > 0x22 ? e[0x22] : 0;
        // the comment: its byte length at 48 (read only when the entry reaches past 49), UTF-16LE from 4a with a NUL
        size_t lenc = 0;
        if (len > 0x49) {
            lenc = le16(e + 0x48);
            if (lenc >= 2 && 0x4a + lenc <= len) cue.name = utf16Text(e + 0x4a, lenc - 2, false);
            else lenc = 0;
        }
        // a hot cue's colour: the colour code at 4e + lenc, then red, green, blue (all 00 = no colour set)
        if (hot > 0 && 0x52 + lenc <= len) {
            cue.r = e[0x4f + lenc];
            cue.g = e[0x50 + lenc];
            cue.b = e[0x51 + lenc];
            cue.hasRgb = (cue.r | cue.g | cue.b) != 0;
        }
        out.push_back(std::move(cue));
    }
    sortCues(out);
    return count == 0 || read > 0;
}

bool parseCueList(const std::vector<uint8_t>& blob, std::vector<CuePoint>& out) {
    // 4702: 36-byte little-endian entries — Fl (loop) at 0, Fc (cue present) at 1, H (hot cue A-C) at 2, the cue at 12 and the
    // loop's end at 16, in half-frames (Beat Link parseNexusEntries keeps them as half-frames: 150 a second)
    out.clear();
    const size_t n = blob.size();
    for (size_t at = 0; at + 36 <= n && out.size() < kMaxCues; at += 36) {
        const uint8_t* e = blob.data() + at;
        if (e[1] == 0 && e[2] == 0) continue;
        if (e[2] > 8) continue;
        CuePoint cue;
        cue.hot = e[2];
        cue.loop = e[0] != 0;
        cue.startMs = static_cast<uint32_t>(std::lround(le32(e + 12) * 1000.0 / 150.0));
        if (cue.loop) {
            cue.endMs = static_cast<uint32_t>(std::lround(le32(e + 16) * 1000.0 / 150.0));
            if (cue.endMs <= cue.startMs) { cue.loop = false; cue.endMs = 0; }
        }
        out.push_back(std::move(cue));
    }
    sortCues(out);
    return true;
}

bool parseCueTags(const std::vector<uint8_t>& blob, std::vector<CuePoint>& out, bool& sawMemory, bool& sawHot) {
    // PCO2 (rekordbox_anlz.ksy cue_extended_tag): code, header length, tag length, type (0 memory · 1 hot), count; then PCP2
    // entries: code, header length, entry length, hot cue at 0c, type at 10 (2 = loop), time at 14 and loop end at 18 (ms),
    // colour id at 1c, the comment's byte length at 28 and the comment from 2c (UTF-16BE), then colour code, red, green, blue
    out.clear();
    sawMemory = false;
    sawHot = false;
    bool found = false;
    const size_t n = blob.size();
    size_t p = 0;
    while (p + 0x14 <= n) {
        const uint8_t* t = blob.data() + p;
        if (std::memcmp(t, "PCO2", 4) != 0) { ++p; continue; }
        const uint32_t hdr = readU32(t + 4);
        const uint32_t tagLen = readU32(t + 8);
        const uint32_t type = readU32(t + 12);
        const uint16_t count = readU16(t + 16);
        if (hdr < 0x14 || hdr > 64 || tagLen < hdr || static_cast<uint64_t>(p) + tagLen > n || type > 1 || count > 1024) { ++p; continue; }
        found = true;
        sawMemory = sawMemory || type == 0;
        sawHot = sawHot || type == 1;
        const size_t end = p + tagLen;
        size_t q = p + hdr;
        for (uint16_t i = 0; i < count && q + 0x1d <= end && out.size() < kMaxCues; ++i) {
            const uint8_t* e = blob.data() + q;
            if (std::memcmp(e, "PCP2", 4) != 0) break;
            const uint32_t entryLen = readU32(e + 8);
            if (entryLen < 0x1d || static_cast<uint64_t>(q) + entryLen > end) break;
            q += entryLen;
            const uint32_t hot = type == 1 ? readU32(e + 0x0c) : 0;
            if (type == 1 && (hot == 0 || hot > 8)) continue;
            CuePoint cue;
            cue.hot = static_cast<int>(hot);
            const uint32_t startMs = readU32(e + 0x14);
            const uint32_t endMs = readU32(e + 0x18);
            cue.loop = e[0x10] == 2 && endMs > startMs;
            cue.startMs = startMs;
            cue.endMs = cue.loop ? endMs : 0;
            cue.colorId = e[0x1c];
            const uint64_t lenc = entryLen > 0x2b ? readU32(e + 0x28) : 0;
            if (lenc >= 2 && 0x2c + lenc <= entryLen) cue.name = utf16Text(e + 0x2c, static_cast<size_t>(lenc), true);
            if (hot > 0 && 0x30 + lenc <= entryLen) {
                cue.r = e[0x2d + lenc];
                cue.g = e[0x2e + lenc];
                cue.b = e[0x2f + lenc];
                cue.hasRgb = (cue.r | cue.g | cue.b) != 0;
            }
            out.push_back(std::move(cue));
        }
        p = end;
    }
    sortCues(out);
    return found;
}

var cuesToVar(const std::vector<CuePoint>& cues) {
    Array<var> list;
    for (const auto& cue : cues) {
        auto* o = new DynamicObject();
        o->setProperty("hot", cue.hot);
        o->setProperty("loop", cue.loop);
        o->setProperty("startMs", static_cast<double>(cue.startMs));
        o->setProperty("endMs", cue.loop ? var(static_cast<double>(cue.endMs)) : var());
        o->setProperty("name", cue.name);
        o->setProperty("rgb", cue.hasRgb ? String::formatted("#%02x%02x%02x", cue.r, cue.g, cue.b) : String());
        o->setProperty("colorId", cue.colorId);
        list.add(var(o));
    }
    return var(list);
}

bool fetchCues(const TrackRequest& request, uint8_t skipTiers, CueList& out, String& error, int askMs, int timeoutMs,
               const std::function<bool()>& giveWay) {
    out = CueList {};
    const double deadline = Time::getMillisecondCounterHiRes() + timeoutMs;
    StreamingSocket socket;
    std::unique_ptr<MessageReader> readerPtr;
    if (giveWay && giveWay()) { out.gaveWay = true; error = "stopped to let a track's details go first"; return false; }
    if (!openSession(request, deadline, socket, readerPtr, error, giveWay)) {
        out.gaveWay = giveWay && giveWay();
        return false;
    }
    MessageReader& reader = *readerPtr;
    const int trackType = request.trackType > 0 ? request.trackType : 1;
    // menu 8, the data requests' location (Beat Link: buildRMST(MenuIdentifier.DATA, slot))
    const uint32_t dm = dmst(request.ourDevice, 8, request.slot, trackType);
    uint32_t txId = 1;

    // every ask has its own budget inside the session's: a player that never answers one costs that ask, not the session [0.40.0]
    struct Ask { double until = 0.0; bool whole = false; size_t before = 0; };
    // a tier still to ask: no list yet, not stopped, not skipped (a skip is noted)
    const auto wanted = [&](uint8_t bit) {
        if (!out.source.isEmpty() || reader.gaveWay) return false;
        if (giveWay && giveWay()) { reader.gaveWay = true; return false; }
        if ((skipTiers & bit) != 0) { out.skippedTiers |= bit; return false; }
        return true;
    };
    const auto begin = [&](uint8_t bit) {
        Ask ask;
        const double at = Time::getMillisecondCounterHiRes();
        ask.until = std::min(deadline, at + askMs);
        // a whole budget: not cut short by the session's deadline (a slow port query or an earlier slow tier)
        ask.whole = ask.until - at >= askMs - 1.0;
        ask.before = reader.received;
        reader.timedOut = reader.otherReply = false;
        out.askedTiers |= bit;
        return ask;
    };
    // an ask that got no list: another reply type is "not for this track"; nothing back in a whole budget, the
    // connection up, is silence; anything else (part of an answer, a short budget, a lost connection) is only "not now"
    const auto missed = [&](uint8_t bit, const Ask& ask) {
        if (reader.gaveWay) return;
        if (reader.otherReply) { out.refusedTiers |= bit; return; }
        out.unansweredTiers |= bit;
        if (reader.timedOut && !reader.lost && ask.whole && reader.received == ask.before) out.silentTiers |= bit;
    };

    // 1. the extended list (nxs2 and later): 2b04 {DMST, id, 0} → 4e02 {2b04, 0, length, blob, entries}
    if (wanted(kCueTierExt)) {
        const auto ask = begin(kCueTierExt);
        ++txId;
        Message reply;
        String ignored;
        if (exchange(socket, reader, Message { txId, 0x2b04, { Field::num(dm), Field::num(request.rekordboxId), Field::num(0) } },
                     0x4e02, reply, ask.until, ignored)) {
            if (reply.args.size() >= 4 && reply.args[3].kind == Field::Kind::blob) {
                const uint32_t count = reply.args.size() >= 5 && reply.args[4].kind == Field::Kind::number ? reply.args[4].number : 0;
                std::vector<CuePoint> cues;
                if (parseExtendedCueList(reply.args[3].bytes, count, cues)) {
                    out.source = "ext";
                    out.cues = std::move(cues);
                    out.hotMax = 8;
                    out.memory = out.names = out.colours = true;
                }
            }
        } else {
            missed(kCueTierExt, ask);
        }
    }

    // 2. the original list (hot cues A-C and memory points, no names or colours): 2104 {DMST, id} → 4702 {2104, 0, length, blob, 24, ...}
    if (wanted(kCueTierStd)) {
        const auto ask = begin(kCueTierStd);
        ++txId;
        Message reply;
        String ignored;
        if (exchange(socket, reader, Message { txId, 0x2104, { Field::num(dm), Field::num(request.rekordboxId) } },
                     0x4702, reply, ask.until, ignored)) {
            if (reply.args.size() >= 4 && reply.args[3].kind == Field::Kind::blob) {
                std::vector<CuePoint> cues;
                if (parseCueList(reply.args[3].bytes, cues)) {
                    out.source = "std";
                    out.cues = std::move(cues);
                    out.hotMax = 3;
                    // the 4702 entries carry memory points too (Fc set, H 0: Beat Link CueList.parseNexusEntries)
                    out.memory = true;
                    out.names = out.colours = false;
                }
            }
        } else {
            missed(kCueTierStd, ask);
        }
    }

    // 3. the PCO2 tags of the track's EXT analysis file (memory points and hot cues, with names and colours)
    if (wanted(kCueTierAnlz)) {
        const auto ask = begin(kCueTierAnlz);
        bool answered = false;
        const auto blob = requestTag(socket, reader, txId, request, trackType, "PCO2", "EXT", ask.until, &answered);
        std::vector<CuePoint> cues;
        bool sawMemory = false, sawHot = false;
        if (!blob.empty() && parseCueTags(blob, cues, sawMemory, sawHot)) {
            out.source = "anlz";
            out.cues = std::move(cues);
            out.hotMax = sawHot ? 8 : 0;
            out.memory = sawMemory;
            out.names = out.colours = true;
        } else if (!answered) {
            missed(kCueTierAnlz, ask);
        }
    }

    String ignored;
    send(socket, encodeMessage(Message { kSetupTxId, 0x0100, {} }), ignored);
    socket.close();
    if (reader.gaveWay) {
        // a track's details wait: nothing of this read is kept, it is asked again after them
        out = CueList {};
        out.gaveWay = true;
        error = "stopped to let a track's details go first";
        return false;
    }
    error.clear();
    return true;
}

} // namespace strukture::timecode::djlink::db
