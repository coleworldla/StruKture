// test_osc_router.cpp — Phase 1 runtime smoke test for OscRouter.
//
// Sends a single OSC message to 127.0.0.1:<port> via OscRouter and exits.
// Pair with osc_smoke_listener.py to confirm round-trip on localhost.
//
//   ./test_osc_router 7000

#include "OscRouter.h"

#include <cstdlib>
#include <iostream>

int main(int argc, char** argv) {
    const int port = (argc > 1) ? std::atoi(argv[1]) : 7000;

    strukture::OscRouter router;

    juce::Array<juce::var> args;
    args.add(juce::var(42));            // i
    args.add(juce::var(1.5));           // f (juce treats double as float32 in toOscArgument)
    args.add(juce::var(juce::String("hello-osc")));   // s

    juce::String err;
    const bool ok = router.send("127.0.0.1", port, "/test/router", args, &err);
    std::cout << "send ok=" << (ok ? "true" : "false")
              << " err='" << err.toStdString() << "'\n";
    return ok ? 0 : 1;
}
