// backup/BackupFiles.cpp - see the header. [0.43.0]

#include "backup/BackupFiles.h"

#include <algorithm>
#include <cstring>
#include <vector>

namespace strukture::backup::files {

using juce::File;
using juce::String;
using juce::var;
using juce::int64;

// ---- SHA-256 ------------------------------------------------------------------------------------------------------------

namespace {
    const uint32_t kK[64] = {
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2 };
    inline uint32_t rotr(uint32_t x, int n) { return (x >> n) | (x << (32 - n)); }
    const char* const kHexDigits = "0123456789abcdef";
    const char* const kB64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
}

Sha256::Sha256() {
    const uint32_t init[8] = { 0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19 };
    std::memcpy(h, init, sizeof(h));
}

void Sha256::block(const uint8_t* p) {
    uint32_t w[64];
    for (int i = 0; i < 16; ++i)
        w[i] = (static_cast<uint32_t>(p[4 * i]) << 24) | (static_cast<uint32_t>(p[4 * i + 1]) << 16) | (static_cast<uint32_t>(p[4 * i + 2]) << 8) | p[4 * i + 3];
    for (int i = 16; i < 64; ++i) {
        const uint32_t s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >> 3);
        const uint32_t s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >> 10);
        w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }
    uint32_t a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], k = h[7];
    for (int i = 0; i < 64; ++i) {
        const uint32_t s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        const uint32_t ch = (e & f) ^ (~e & g);
        const uint32_t t1 = k + s1 + ch + kK[i] + w[i];
        const uint32_t s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        const uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
        const uint32_t t2 = s0 + maj;
        k = g; g = f; f = e; e = d + t1; d = c; c = b; b = a; a = t1 + t2;
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += k;
}

void Sha256::update(const void* data, size_t n) {
    const auto* p = static_cast<const uint8_t*>(data);
    total += n;
    while (n > 0) {
        const size_t take = std::min(n, static_cast<size_t>(64) - used);
        std::memcpy(buf + used, p, take);
        used += take;
        p += take;
        n -= take;
        if (used == 64) { block(buf); used = 0; }
    }
}

std::string Sha256::hex() {
    const uint64_t bits = total * 8;
    const uint8_t one = 0x80;
    update(&one, 1);
    const uint8_t zero = 0;
    while (used != 56) update(&zero, 1);
    uint8_t len[8];
    for (int i = 0; i < 8; ++i) len[i] = static_cast<uint8_t>(bits >> (56 - 8 * i));
    update(len, 8);
    std::string out;
    out.reserve(64);
    for (int i = 0; i < 8; ++i)
        for (int s = 28; s >= 0; s -= 4) out += kHexDigits[(h[i] >> s) & 15];
    return out;
}

String hashFile(const File& f, const std::function<bool(int64)>& more) {
    juce::FileInputStream in(f);
    if (! in.openedOk()) return {};
    Sha256 hash;
    std::vector<char> buf(1u << 20);
    int64 done = 0;
    for (;;) {
        if (more && ! more(done)) return {};
        const int n = in.read(buf.data(), static_cast<int>(buf.size()));
        if (n <= 0) break;
        hash.update(buf.data(), static_cast<size_t>(n));
        done += n;
    }
    return String(hash.hex());
}

// ---- base64 -------------------------------------------------------------------------------------------------------------

std::string base64Encode(const void* data, size_t n) {
    const auto* p = static_cast<const uint8_t*>(data);
    std::string out;
    out.reserve((n + 2) / 3 * 4);
    size_t i = 0;
    for (; i + 2 < n; i += 3) {
        const uint32_t v = (static_cast<uint32_t>(p[i]) << 16) | (static_cast<uint32_t>(p[i + 1]) << 8) | p[i + 2];
        out += kB64[(v >> 18) & 63]; out += kB64[(v >> 12) & 63]; out += kB64[(v >> 6) & 63]; out += kB64[v & 63];
    }
    if (i + 1 == n) {
        const uint32_t v = static_cast<uint32_t>(p[i]) << 16;
        out += kB64[(v >> 18) & 63]; out += kB64[(v >> 12) & 63]; out += "==";
    } else if (i + 2 == n) {
        const uint32_t v = (static_cast<uint32_t>(p[i]) << 16) | (static_cast<uint32_t>(p[i + 1]) << 8);
        out += kB64[(v >> 18) & 63]; out += kB64[(v >> 12) & 63]; out += kB64[(v >> 6) & 63]; out += '=';
    }
    return out;
}

bool base64Decode(const std::string& text, std::string& out) {
    out.clear();
    out.reserve(text.size() / 4 * 3);
    uint32_t acc = 0;
    int bits = 0, pad = 0;
    for (const char c : text) {
        int v;
        if (c >= 'A' && c <= 'Z') v = c - 'A';
        else if (c >= 'a' && c <= 'z') v = c - 'a' + 26;
        else if (c >= '0' && c <= '9') v = c - '0' + 52;
        else if (c == '+') v = 62;
        else if (c == '/') v = 63;
        else if (c == '=') { ++pad; continue; }
        else return false;
        if (pad > 0) return false;                  // data after padding
        acc = (acc << 6) | static_cast<uint32_t>(v);
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            out += static_cast<char>((acc >> bits) & 0xff);
        }
    }
    return pad <= 2;
}

// ---- the hash cache -----------------------------------------------------------------------------------------------------

void HashCache::setFile(const File& f) {
    where = f;
    entries.clear();
    dirty = false;
    if (where == File() || ! where.existsAsFile()) return;
    var v;
    if (! juce::JSON::parse(where.loadFileAsString(), v).wasOk()) return;
    if (auto* files = v.getProperty("files", var()).getDynamicObject())
        for (const auto& p : files->getProperties()) {
            Entry e;
            e.size = static_cast<int64>(p.value.getProperty("size", 0));
            e.mtime = static_cast<int64>(p.value.getProperty("mtime", 0));
            e.sha = p.value.getProperty("sha256", var()).toString();
            if (e.sha.length() == 64) entries[p.name.toString()] = e;
        }
}

bool HashCache::lookup(const File& f, String& sha) const {
    const auto it = entries.find(f.getFullPathName());
    if (it == entries.end()) return false;
    if (it->second.size != f.getSize() || it->second.mtime != f.getLastModificationTime().toMilliseconds()) return false;
    sha = it->second.sha;
    return true;
}

void HashCache::store(const File& f, const String& sha) {
    if (sha.length() != 64) return;
    entries[f.getFullPathName()] = { f.getSize(), f.getLastModificationTime().toMilliseconds(), sha };
    dirty = true;
}

void HashCache::save() {
    if (! dirty || where == File()) return;
    auto* files = new juce::DynamicObject();
    for (const auto& [path, e] : entries) {
        if (! File(path).existsAsFile()) continue;   // a file that went is forgotten
        auto* o = new juce::DynamicObject();
        o->setProperty("size", e.size);
        o->setProperty("mtime", e.mtime);
        o->setProperty("sha256", e.sha);
        files->setProperty(path, var(o));
    }
    auto* root = new juce::DynamicObject();
    root->setProperty("v", 1);
    root->setProperty("files", var(files));
    where.getParentDirectory().createDirectory();
    if (where.replaceWithText(juce::JSON::toString(var(root), true) + "\n")) dirty = false;
}

// ---- destinations and pacing --------------------------------------------------------------------------------------------

bool dstAllowed(const File& dst, const File& home) {
    if (home == File() || dst == File()) return false;
    if (! File::isAbsolutePath(dst.getFullPathName()) || ! File::isAbsolutePath(home.getFullPathName())) return false;
    return dst.isAChildOf(home);
}

int64 Pacer::allowance(double nowSec, double bps, int64 burst) const {
    const double budget = juce::jmax(0.0, nowSec - startedAt) * bps + static_cast<double>(burst) - static_cast<double>(sent);
    return budget > 0.0 ? static_cast<int64>(budget) : 0;
}

String checkDestination(const File& dst, const File& home, const String& sha256) {
    if (! dstAllowed(dst, home)) return "dst";
    if (dst.isDirectory()) return "exists";
    if (! dst.existsAsFile()) return {};
    return hashFile(dst) == sha256 ? "have" : "exists";
}

// ---- an incoming file ---------------------------------------------------------------------------------------------------

Incoming::~Incoming() { abort(); }

bool Incoming::begin(const File& destination, const String& tag, int64 size, const String& sha256) {
    abort();
    dst = destination;
    part = dst.getSiblingFile(dst.getFileName() + ".part-" + tag);
    want = size;
    got = 0;
    sha = sha256;
    hash = Sha256();
    if (! dst.getParentDirectory().createDirectory()) return false;
    part.deleteFile();
    out = std::make_unique<juce::FileOutputStream>(part);
    if (! out->openedOk()) { out.reset(); return false; }
    return true;
}

bool Incoming::write(const void* data, size_t n) {
    if (out == nullptr) return false;
    if (got + static_cast<int64>(n) > want) return false;
    if (! out->write(data, n)) return false;
    hash.update(data, n);
    got += static_cast<int64>(n);
    return true;
}

Incoming::Result Incoming::finish(const String& sha256End) {
    if (out == nullptr) return Result::io;
    out->flush();
    const bool ok = ! out->getStatus().failed();
    out.reset();
    if (! ok) { part.deleteFile(); return Result::io; }
    if (got != want) { part.deleteFile(); return Result::size; }
    const String hex(hash.hex());
    if (hex != sha || (sha256End.isNotEmpty() && sha256End != sha)) { part.deleteFile(); return Result::mismatch; }
    if (dst.exists()) { part.deleteFile(); return Result::exists; }   // never over a file that is there
    if (! part.moveFileTo(dst)) { part.deleteFile(); return Result::io; }
    part = File();
    return Result::ok;
}

void Incoming::abort() {
    out.reset();
    if (part != File() && part.existsAsFile()) part.deleteFile();
    part = File();
}

const char* Incoming::reason(Result r) {
    switch (r) {
        case Result::ok: return "";
        case Result::exists: return "exists";
        case Result::mismatch: return "sha-mismatch";
        case Result::size: return "size";
        case Result::io: return "io";
    }
    return "io";
}

} // namespace strukture::backup::files
