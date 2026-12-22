// The UDP senders that write on the timecode clock never wait for a name server [0.64.0].

#include "HostResolver.h"
#include "timecode/ArtnetTimecodeService.h"

#include <atomic>
#include <iostream>

using namespace juce;
using strukture::HostResolver;
using strukture::timecode::ArtnetTimecodeService;

namespace {
int failures = 0;
void check(bool ok, const char* what) {
    if (! ok) { ++failures; std::cerr << "FAIL: " << what << "\n"; }
}

/** as `resolver.addressOf`, asked again for up to 2 s until it has an answer */
String answerOf(HostResolver& resolver, const String& host) {
    String address;
    for (int i = 0; i < 200 && (address = resolver.addressOf(host)).isEmpty(); ++i) Thread::sleep(10);
    return address;
}
}

int main() {
    std::atomic<int> asked { 0 };
    const auto slow = [&asked](const String& name) {
        ++asked;
        Thread::sleep(400);
        return name == "media-server" ? String("127.0.0.1") : String();
    };
    {
        HostResolver resolver(slow, 100.0);
        String why;
        check(resolver.addressOf(" 192.168.1.50 ", &why) == "192.168.1.50" && asked == 0, "a number needs no look-up");
        check(resolver.addressOf("", &why).isEmpty() && why.isNotEmpty() && asked == 0, "no host, no look-up");
        const auto t = Time::getMillisecondCounterHiRes();
        check(resolver.addressOf("media-server", &why).isEmpty() && why.contains("looking up media-server"), "a name has no address yet, and it says so");
        for (int i = 0; i < 1000; ++i) resolver.addressOf("media-server");
        check(Time::getMillisecondCounterHiRes() - t < 200.0, "asking never waits for the look-up");
        check(answerOf(resolver, "media-server") == "127.0.0.1", "then it has its address");
        for (int i = 0; i < 100; ++i) resolver.addressOf("media-server");
        check(asked == 1, "looked up once, however often it is asked for");

        resolver.addressOf("typo-server");
        Thread::sleep(450);
        check(resolver.addressOf("typo-server", &why).isEmpty() && why == "host not found: typo-server" && asked == 2, "a name that is not found says so, and is not asked for with every packet");
        Thread::sleep(150);
        check(resolver.addressOf("typo-server", &why).isEmpty() && why == "host not found: typo-server", "looked up again later, it still says so");
        check(asked == 3 || (Thread::sleep(50), asked == 3), "and it is looked up again later");
        // a node that gets another address (DHCP) is found again by its name; what it had is used until then
        std::atomic<int> address { 1 };
        std::atomic<bool> known { true };
        HostResolver moving([&](const String&) { return known ? "10.0.0." + String(address.load()) : String(); }, 100.0, 80.0);
        check(answerOf(moving, "node") == "10.0.0.1", "a name's first address");
        address = 2;
        bool gap = false, moved = false;
        for (int i = 0; i < 100 && ! moved; ++i) { const auto a = moving.addressOf("node"); gap = gap || a.isEmpty(); moved = a == "10.0.0.2"; Thread::sleep(10); }
        check(moved && ! gap, "its new address is taken by itself, without a gap");
        known = false;
        Thread::sleep(120); moving.addressOf("node"); Thread::sleep(120);
        check(moving.addressOf("node") == "10.0.0.2", "a name server that is gone takes no address away");
        Thread::sleep(100);

        resolver.addressOf("late-server");   // a look-up that ends after the resolver is gone
    }
    check(HostResolver::lookUpIPv4("localhost") == "127.0.0.1", "the system's own look-up");

    // Art-Net timecode to a name that does not resolve: the send fails at once (the engines' clock waits for it), and
    // says why
    {
        ArtnetTimecodeService service;
        ArtnetTimecodeService::Settings settings;
        settings.outputHost = "typo-server.invalid";
        service.configure(settings, false, true);
        const auto t = Time::getMillisecondCounterHiRes();
        bool any = false;
        for (int i = 0; i < 30; ++i) any = service.sendTimecode(1.0, strukture::SmpteRate::Rate_30) || any;
        const auto took = Time::getMillisecondCounterHiRes() - t;
        std::cout << "30 sends to an unknown name: " << String(took, 1) << " ms\n";
        check(! any && took < 100.0, "Art-Net timecode never waits for a name server");
        check(service.status().outputState == "error" && service.status().outputError.contains("typo-server.invalid"), "and names the host it cannot send to");
        settings.outputHost = "localhost";
        service.configure(settings, false, true);
        bool sent = false;
        for (int i = 0; i < 200 && ! sent; ++i) { sent = service.sendTimecode(1.0, strukture::SmpteRate::Rate_30); if (! sent) Thread::sleep(10); }
        check(sent, "a name that resolves is sent to");
    }

    Thread::sleep(450);
    if (failures == 0) std::cout << "host resolver: all checks passed\n";
    return failures == 0 ? 0 : 1;
}
