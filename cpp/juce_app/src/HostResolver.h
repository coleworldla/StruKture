// HostResolver.h — the address a UDP sender on a clock or on the message thread may use now [0.64.0]. A number is used as it
// is; a name is looked up on a thread of its own (one that is not found can take seconds). Its good answer is used until a newer one.

#pragma once

#include <juce_core/juce_core.h>

#include <functional>
#include <map>
#include <memory>
#include <mutex>

namespace strukture {

/** an address that needs no look-up. An address typed halfway ("192.168.1") is none */
inline bool isNumericHost(const juce::String& hostIn) {
    const auto host = hostIn.trim();
    if (host.isEmpty()) return false;
    // IPv6 literal (a zone index or a dotted IPv4 tail are fine)
    if (host.containsChar(':')) return host.containsOnly("0123456789abcdefABCDEF:.%");
    juce::StringArray parts;
    parts.addTokens(host, ".", "");
    if (parts.size() != 4) return false;
    for (const auto& p : parts)
        if (p.isEmpty() || p.length() > 3 || ! p.containsOnly("0123456789") || p.getIntValue() > 255) return false;
    return true;
}

class HostResolver {
public:
    /** a name's numeric address, "" when it has none. Blocks: only ever called on a look-up thread */
    using LookUp = std::function<juce::String(const juce::String& name)>;
    static juce::String lookUpIPv4(const juce::String& name);

    explicit HostResolver(LookUp lookUp = lookUpIPv4, double retryAfterMs = 30000.0, double refreshAfterMs = 60000.0);

    /** never blocks. "" while `host` is looked up, and when it has no address (tried again every retryAfterMs); `why` says which.
     *  An address in use is asked for again every refreshAfterMs - a node may get another from its DHCP server */
    juce::String addressOf(const juce::String& host, juce::String* why = nullptr);

private:
    struct Name { juce::String address; bool looking = false; double askedAtMs = 0.0; };   // askedAtMs: the last look-up's end
    /** shared with the look-up threads, which may outlive the resolver */
    struct Names { std::mutex mutex; std::map<juce::String, Name> known; };

    LookUp lookUp;
    double retryAfterMs, refreshAfterMs;
    std::shared_ptr<Names> names = std::make_shared<Names>();
};

} // namespace strukture
