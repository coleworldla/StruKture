// net/NetCategory.cpp - see the header.

#ifdef _WIN32
 #ifndef NOMINMAX
  #define NOMINMAX
 #endif
 #include <winsock2.h>
 #include <ws2tcpip.h>
 #include <windows.h>
 #include <objbase.h>
 #include <netlistmgr.h>
 #pragma comment(lib, "ole32.lib")
#endif

#include "net/NetCategory.h"

namespace strukture::net {

using juce::String;

String networkCategory(const String& adapterId) {
#ifdef _WIN32
    if (adapterId.isEmpty()) return {};
    const HRESULT init = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    String out;
    INetworkListManager* nlm = nullptr;
    if (SUCCEEDED(CoCreateInstance(__uuidof(NetworkListManager), nullptr, CLSCTX_ALL, __uuidof(INetworkListManager),
                                   reinterpret_cast<void**>(&nlm))) && nlm != nullptr) {
        IEnumNetworkConnections* connections = nullptr;
        if (SUCCEEDED(nlm->GetNetworkConnections(&connections)) && connections != nullptr) {
            INetworkConnection* c = nullptr;
            ULONG fetched = 0;
            while (out.isEmpty() && connections->Next(1, &c, &fetched) == S_OK && fetched == 1 && c != nullptr) {
                GUID id {};
                if (SUCCEEDED(c->GetAdapterId(&id))) {
                    wchar_t text[64] = {};
                    StringFromGUID2(id, text, 64);
                    if (String(text).equalsIgnoreCase(adapterId)) {
                        INetwork* network = nullptr;
                        if (SUCCEEDED(c->GetNetwork(&network)) && network != nullptr) {
                            NLM_NETWORK_CATEGORY category {};
                            if (SUCCEEDED(network->GetCategory(&category)))
                                out = category == NLM_NETWORK_CATEGORY_PUBLIC ? "public"
                                    : category == NLM_NETWORK_CATEGORY_PRIVATE ? "private" : "domain";
                            network->Release();
                        }
                    }
                }
                c->Release();
                c = nullptr;
            }
            connections->Release();
        }
        nlm->Release();
    }
    if (SUCCEEDED(init)) CoUninitialize();
    return out;
#else
    juce::ignoreUnused(adapterId);
    return {};
#endif
}

} // namespace strukture::net
