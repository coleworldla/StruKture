// WebBridge.h — native bridge callbacks invoked from JS via
// window.__JUCE__.backend.invoke("<name>", [args]).
//
// Each handler receives the JS arguments as a juce::Array<var> and must
// eventually fire the completion callback with the return value (or an
// empty var). FileChooser is asynchronous on modern JUCE, so callbacks may
// complete out-of-band.

#pragma once

#include <juce_gui_extra/juce_gui_extra.h>

#include "HostResolver.h"
#include "EngineRuntimeOsc.h"
#include "NativeEngineRuntime.h"
#include "NativeAudioAnalyzer.h"
#include "NativeAudioTransport.h"
#include "ResolumeTimelineService.h"
#include "NativeRealtimeAudioAnalyzer.h"
#include "EssentiaService.h"
#include "NativeStemSeparator.h"
#include "StemEngine.h"
#include "NativeTimedTranscriptService.h"
#include "McpGateway.h"
#include "NdiReceiver.h"
#include "LightActApiService.h"
#include "LightActExportService.h"
#include "NotchBridgeService.h"
#include "NotchLinkServer.h"
#include "UnrealBridgeServer.h"
#include "ShotzBridgeServer.h"
#include "ProjectPackageService.h"
#include "OscViewerServer.h"
#include "WebRemoteServer.h"
#include "OscRouter.h"
#include "timecode/TimecodeEngineManager.h"
#include "timecode/AbletonLinkService.h"
#include "MachineHealth.h"
#include "backup/BackupConfig.h"
#include "backup/BackupInbox.h"
#include "backup/BackupPeer.h"
#include "backup/BackupRoles.h"
#include "backup/OutputGate.h"

#include <atomic>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <vector>

struct BackupNetCache;   // WebBridgeBackup.cpp

class WebBridge {
public:
    WebBridge();
    ~WebBridge();

    // Detach every UI-owned callback before stopping realtime analysis. This
    // is idempotent so MainComponent can run it while its WebView/owner are
    // still alive and the bridge destructor can enforce the same invariant.
    void prepareForShutdown();

    // Inbound OSC forwarder — set by MainComponent so the bridge can emit
    // strukture_osc events back to the JS UI. Called on the JUCE message thread.
    using InboundOscEmitter = std::function<void(const strukture::OscRouter::InboundMessage&)>;
    using NativeEngineEmitter = std::function<void(juce::var)>;
    using NativeAudioTransportEmitter = std::function<void(juce::var)>;
    using NativeRealtimeAudioEmitter = std::function<void(juce::var)>;
    using TimecodeEventEmitter = std::function<void(juce::var)>;
    void setInboundOscEmitter(InboundOscEmitter cb);
    void setNativeEngineEmitter(NativeEngineEmitter cb);
    void setNativeAudioTransportEmitter(NativeAudioTransportEmitter cb);
    void setNativeRealtimeAudioEmitter(NativeRealtimeAudioEmitter cb);
    void setTimecodeEventEmitter(TimecodeEventEmitter cb);
    // Enumerate the audio drivers once on a background thread so the first capture start is quick.
    static void warmUpAudioDrivers();

    /** a STANDBY computer's outputs are held at the gate, so it never trips the "Live outputs are armed" box [0.43.0] */
    bool hasLiveOutputs() const {
        if (outputGate.held()) return false;
        return engineRuntime.isStreaming() || timecodeManager.hasActiveOutputs() || resolumeTimeline.isArmed();
    }
    /** what of the show the host sends now, named ("" = nothing) - the UNREAL BRIDGE's audio waits for it. A timecode
     *  output counts only while its clock runs: a stopped frame held under HOLD is no show [0.41.0]; nothing while the
     *  BACKUP gate holds this computer [0.43.0] */
    juce::String showSendingText() const {
        if (outputGate.held()) return {};
        juce::StringArray why;
        if (engineRuntime.isStreaming()) why.add("ROUTING streams");
        for (const auto& name : timecodeManager.sendingOutputs()) why.add(name + " is sending");
        if (resolumeTimeline.isArmed()) why.add("a Resolume arm is live");
        return why.joinIntoString(", ");
    }

    // Direct accessor — engine code (Phase 3) can call router().send(...)
    // from its own threads without going through the JS bridge.
    strukture::OscRouter& router() { return oscRouter; }

    // JS: await window.__JUCE__.backend.invoke("saveProject", [jsonString, suggestedName])
    //   suggestedName optional; .struk extension appended if missing.
    //   Resolves to the chosen filename (without path) or "" on cancel.
    void saveProject(const juce::Array<juce::var>& args,
                     juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // JS: await window.__JUCE__.backend.invoke("saveTextFile", [suggestedName, text, filterOpt])
    //   Opens a native Save dialog and writes text. Resolves to
    //   { ok, path, filename } or { ok: false, canceled: true } / { ok: false, error }.
    //   Use this instead of the <a download> blob trick — JUCE's WebView
    //   navigates the frame to blob: URLs rather than downloading them.
    void saveTextFile(const juce::Array<juce::var>& args,
                      juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // JS: await window.__JUCE__.backend.invoke("saveBinaryFile", [suggestedName, base64, filterOpt])
    //   Same dialog as saveTextFile but writes the base64-decoded bytes
    //   (Standard MIDI Files from "Extract MIDI", etc.).
    void saveBinaryFile(const juce::Array<juce::var>& args,
                        juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // JS: const { filename, json } = await window.__JUCE__.backend.invoke("openProject", [])
    //   Resolves to { filename: string, json: string } or { filename: "", json: "" } on cancel.
    void openProject(const juce::Array<juce::var>& args,
                     juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // JS: const path = await window.__JUCE__.backend.invoke("pickFolder", [titleOpt, defaultPathOpt])
    //   Resolves to the absolute folder path, or "" on cancel.
    void pickFolder(const juce::Array<juce::var>& args,
                    juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // JS: const path = await window.__JUCE__.backend.invoke("pickFile", [titleOpt, filterOpt, defaultPathOpt])
    //   filter is a JUCE wildcard string ("*.wav;*.aif" or "*.exe"); empty allows any file.
    //   Resolves to the absolute file path, or "" on cancel.
    void pickFile(const juce::Array<juce::var>& args,
                  juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // JS: const paths = await window.__JUCE__.backend.invoke("pickFiles", [titleOpt, filterOpt, defaultPathOpt])
    //   Resolves to an array of absolute file paths, or [] on cancel.
    void pickFiles(const juce::Array<juce::var>& args,
                   juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // MCP gateway (Settings › MCP): local TCP JSON-lines server the Helpers/strukture_mcp.py MCP server talks to.
    // JS: await invoke("mcpStart", [port?]) → status · invoke("mcpStop") · invoke("mcpStatus") → { running, port,
    // token, clients, requests, error, scriptPath, pythonPath, discoveryPath } · invoke("mcpRespond", [id, result, error?])
    void mcpStart(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void mcpStop(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void mcpStatus(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void mcpRespond(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    juce::var mcpStatusVar();

    // Network OSC viewer (Settings › OSC & NETWORK › NETWORK VIEWER): a small HTTP server on every interface
    // serving a page that lists the OSC StruKture sends, for the operators of the other machines.
    // JS: invoke("oscViewerStart", [port?]) · invoke("oscViewerStop") · invoke("oscViewerStatus") →
    // { running, port, urls, machine, hits, error } · invoke("oscViewerPublish", [snapshotJson])
    void oscViewerStart(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void oscViewerStop(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void oscViewerStatus(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void oscViewerPublish(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    juce::var oscViewerStatusVar();
    // WEB REMOTE [0.44.0] (Settings › WEB REMOTE): the phone page's server (WebRemoteServer.h). A phone's button arrives
    // as strukture_webremote {call:{id, tool, args, device, name, address}}; the page runs it through the MCP command
    // layer and answers with webRemoteRespond. {event:true} when status().events grew.
    // JS: invoke("webRemoteStart", [{ port, address, routed, control, secret }]) · invoke("webRemoteStop") ·
    // invoke("webRemoteStatus") · invoke("webRemoteAccess", [control, routed]) · invoke("webRemoteNewPin") ·
    // invoke("webRemotePublish", [snapshotJson]) · invoke("webRemoteRespond", [id, result, error])
    void webRemoteStart(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void webRemoteStop(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void webRemoteStatus(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void webRemoteAccess(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void webRemoteNewPin(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void webRemotePublish(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void webRemoteRespond(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    juce::var webRemoteStatusVar();
    /** the UI folder the app loads; the phone page is its remote/ */
    void setWebRemoteRoot(const juce::File& uiRoot) { webRemoteRoot = uiRoot == juce::File() ? juce::File() : uiRoot.getChildFile("remote"); }
    void setWebRemoteEmitter(std::function<bool(const juce::var& payload)> emitter);
    /** PHONE ALERTS [0.44.0]: JS: invoke("phoneAlert", [{ server, topic, token?, title, message, priority }]) → { ok, status, error }.
     *  One short message to the user's own ntfy topic, published as JSON. */
    void phoneAlert(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    /** JS: invoke("netAddresses") → ["192.168.2.99", …] — this machine's IPv4 addresses other than loopback (what another device sends OSC to). */
    void netAddresses(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    /** JS: invoke("netInterfaces") → [{ name, description, address, prefix, gateway, up, kind, linkLocal }] — DETECT NETWORKS in Settings. */
    void netInterfaces(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // NDI VIEWER (0.18.1): the proxy receiver + loopback frame server (NdiReceiver.h).
    // JS: invoke("ndiStatus") → { started, runtimeLoaded, error, sources: [{ name, url }], wanted, connected,
    //     receiving, sourceWidth/Height, frameWidth/Height, fps, frameSeq, port, frameUrl, statusUrl, … }
    //     (starts the finder and the frame server on first call) · invoke("ndiConnect", [name]) ·
    //     invoke("ndiDisconnect") · invoke("ndiConfigure", [maxWidth, fpsCap, jpegQuality?, "proxy" | "full"]) · invoke("ndiStop")
    void ndiStatus(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void ndiConnect(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void ndiDisconnect(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void ndiConfigure(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void ndiStop(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    // EXPORT TO LIGHTACT: the bundled helper (Helpers/lightact) as jobs - LightActExportService.h, docs/LIGHTACT_EXPORT.md.
    // JS: const { available, python, reason } = await invoke("lightactHelperStatus", [pythonPath?])
    //     const { jobId, dir } = await invoke("lightactJobCreate")        // the page writes package.json / provenance.json into dir (fsWriteText)
    //     invoke("lightactJobStart", [jobId, request, pythonPath?])       // request = { command, ... }, { "$file": "package.json" } -> the job file's path
    //     const { state, progress, stage, message, resultPath } = await invoke("lightactJobStatus", [jobId]) · invoke("lightactJobCancel", [jobId])
    //     invoke("lightactOpenProject", [lightactExePath, projectPath])   // -project "<path>"; never restarts a running LightAct, never plays
    void lightactHelperStatus(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void lightactJobCreate(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void lightactJobStart(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void lightactJobStatus(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void lightactJobCancel(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void lightactOpenProject(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    // TOUCHDESIGNER BRIDGE › OPEN IN TOUCHDESIGNER: TouchDesigner (what opens a .toe, else Program Files\Derivative) with the project
    // JS: const { ok, program, project, code, error } = await invoke("tdOpenProject", [toePath])   // code: BAD_PATH NOT_FOUND NOT_INSTALLED START_FAILED
    void tdOpenProject(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    // Settings > PLUGINS > YOUR PROGRAMS: a shortcut of the user's own, opened as a double-click would. Only a .lnk that lies in a folder named Plugins.
    // JS: const { ok, path, code, error } = await invoke("openProgram", [lnkPath])   // code: BAD_PATH NOT_FOUND NOT_SUPPORTED START_FAILED
    void openProgram(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // NOTCH BRIDGE: the live link on 127.0.0.1:47910 (NotchLinkServer.h) and the bundled helper (Helpers/notch) as jobs
    // (NotchBridgeService.h).
    // JS: const status = await invoke("notchLinkStart", [live?])     // listens (serving Helpers/notch/link_core.js), TEST LIVE = live (default true)
    //     invoke("notchLinkStop") · invoke("notchLinkStatus")        // stop = TEST LIVE off, the port kept; { running, live, port, error, notch: { connected, paused, ... } }
    //     invoke("notchLinkSetLanes", [bodyJson, version])           // the whole /notch/lanes answer and its version
    //     invoke("notchLinkTransport", [{ positionSec, playing, rate, loopEnabled, loopStartSec, loopEndSec, durationSec, song }])
    //     const { available, python, reason } = await invoke("notchHelperStatus", [pythonPath?])
    //     const { jobId, dir } = await invoke("notchJobCreate")      // the page writes job.json into dir (fsWriteText)
    //     invoke("notchJobStart", [jobId, "inspect" | "prepare" | "bake" | "render", pythonPath?])
    //     const { state, progress, stage, frame, frames, message, resultPath } = await invoke("notchJobStatus", [jobId]) · invoke("notchJobCancel", [jobId])
    //     const { ok, path } = await invoke("notchSaveAsset", [destPath])   // copies the StruKture Link node's loader there
    void notchLinkStart(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void notchLinkStop(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void notchLinkStatus(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void notchLinkSetLanes(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void notchLinkTransport(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void notchHelperStatus(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void notchJobCreate(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void notchJobStart(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void notchJobStatus(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void notchJobCancel(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void notchSaveAsset(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // UNREAL BRIDGE [0.41.0]: StruKture listens on the show network (UnrealBridgeServer.h, docs/UNREAL_BRIDGE_PROTOCOL.md)
    // and the StruKture Link plugin in Unreal connects, pairs with the bridge token, follows the playhead and bakes.
    // JS: const status = await invoke("unrealBridgeStart", [{ port, interface, interfaceName, beacon, allowRouted, project, live }])
    //         // interface "all" | "127.0.0.1" | an IPv4 of this computer; the same port + interface while running reconfigures only
    //     invoke("unrealBridgeStop") -> status · invoke("unrealBridgeStatus", [sinceEventSeq]) -> status (events after it)
    //     invoke("unrealBridgeSetLive", [on, "operator" | "startup" | "bridge"]) · invoke("unrealBridgeSetInfo", [{ project }])
    //     invoke("unrealBridgeTransport", [{ positionSec, holdSec?, playing, rate, durationSec, loopEnabled, loopStartSec, loopEndSec,
    //                                        song, pageMonoSec?, pageWallMs, streaming, cause }])
    //         // holdSec (0..1, playing): positionSec is heard only that long after the reading - the anchor holds there
    //     invoke("unrealBridgeSetLanes", [bodyJson, version, songId, "keys" | "baked"]) -> { ok, bytes, error? }
    //     invoke("unrealBridgeSetMoods", [moodsArrayJson, moodsVersion, songId, keysVersion]) -> { ok, bytes, error? }
    //         // a new moods line whenever the version, the keys version or the song changes; too-big over 1 MiB as one line
    //     invoke("unrealBridgeOfferAudio", [[{ song, path, sha256, size, name }]])
    //     invoke("unrealBridgeRequest", [type, body]) -> { ok, id } | { ok: false, code, error }
    //     invoke("unrealBridgeTake", ["inspect" | "bindings" | "bake", id | "latest"]) -> { ok, kind, id, data } | { ok, kind, id, url, bytes }
    //     invoke("unrealBridgeNewToken") -> status · invoke("unrealBridgeSetToken", [text]) -> status | { ok: false, error }
    //     invoke("unrealBridgeInterfaces") -> [{ name, address, prefix, broadcast, kind, gateway, linkLocal, suggested }]
    //     invoke("unrealBridgeClock", [pageMs]) -> { monoSec } · invoke("unrealBridgeClearLockouts")
    // BLENDER BRIDGE [0.72.0]: the same functions as "blenderBridge<Op>" on a server of its own (port 47980, its own token
    // file and connections; docs/BLENDER_BRIDGE_PROTOCOL.md), and what the plugin asks of StruKture:
    //     invoke("blenderBridgeTakeAsks") -> [{ key, what, body }] (each once) · invoke("blenderBridgeAnswer", [key, { ok, ... }]) -> bool
    /** one program's bridge: its server, why it did not start, the temp files of its big answers ("<kind>-<id>", the newest 8) */
    struct PluginBridge {
        explicit PluginBridge(bool forBlender) : blender(forBlender), server(forBlender ? strukture::unreal::BridgeProduct::blender() : strukture::unreal::BridgeProduct {}) {}
        const bool blender;
        strukture::unreal::UnrealBridgeServer server;
        juce::String error;
        std::map<juce::String, juce::File> takeFiles;
        juce::StringArray takeOrder;
    };
    /** "Start", "Stop", ... and the function behind "unrealBridgeStart" / "blenderBridgeStart" (MainComponent registers both) */
    struct PluginBridgeOp {
        const char* name;
        void (WebBridge::*run)(PluginBridge&, const juce::Array<juce::var>&, juce::WebBrowserComponent::NativeFunctionCompletion);
    };
    static const std::vector<PluginBridgeOp>& pluginBridgeOps();
    PluginBridge unrealBridge { false }, blenderBridge { true };

    // SHOTZ BRIDGE [0.51.0] - ShotzBridgeServer (TCP 47970, docs/SHOTZ_BRIDGE_PROTOCOL.md): SHOTZ follows the heard playhead
    // and the BACKUP role, and sends its status for the SHOTZ plugin (into the inbound OSC batch, never a BACKUP witness)
    // JS: const status = await invoke("shotzBridgeStart", [{ port, interface, interfaceName, allowRouted, project, inUse: [{ port, owner }] }])
    //     invoke("shotzBridgeStop") -> status · invoke("shotzBridgeStatus", [sinceEventSeq]) -> status (events after it)
    //     invoke("shotzBridgeTransport", [{ pushSeq, feedId, positionSec, holdSec?, playing, rate, rateV, durationSec, loopEnabled,
    //            loopStartSec, loopEndSec, song: { id, name, sha256, setIndex } | null, incoming: { id, name, sha256, failed } | null,
    //            switching, pageMonoSec?, pageWallMs, outputLatencyMs, cause }])
    //     invoke("shotzBridgeSetShow", [show]) -> { ok, bytes, error? } · invoke("shotzBridgeSetInfo", [{ pluginPresent, pluginOn }])
    //     invoke("shotzBridgeNewToken") -> status · invoke("shotzBridgeSetToken", [text]) -> status | { ok: false, error }
    //     invoke("shotzBridgeToken") -> { token } (COPY and SHOW: the status never carries it) · invoke("shotzBridgeClearLockouts")
    //     invoke("shotzBridgeClock") -> { monoSec }. The adapter list is unrealBridgeInterfaces.
    void shotzBridgeStart(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void shotzBridgeStop(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void shotzBridgeStatus(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void shotzBridgeTransport(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void shotzBridgeSetShow(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void shotzBridgeSetInfo(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void shotzBridgeNewToken(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void shotzBridgeSetToken(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void shotzBridgeToken(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void shotzBridgeClearLockouts(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void shotzBridgeClock(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // PROJECT PACKAGES (<Show>.strukpkg): the page plans, the host zips and unzips - ProjectPackageService.h.
    // JS: const { jobId } = await invoke("packageCreateStart", [destPath, [{ name, src } | { name, text }]])
    //     const { jobId } = await invoke("packageExtractStart", [packagePath, [{ name, dst }]])      // never overwrites: see skipped
    //     const { state, progress, message, error, files, bytes, skipped, path } = await invoke("packageJobStatus", [jobId]) · invoke("packageJobCancel", [jobId])
    //     const { entries:[{ name, size, safe }], bytes } = await invoke("packageList", [packagePath])
    //     const { text } = await invoke("packageReadText", [packagePath, name])                       // the manifest; large entries are extracted instead
    void packageCreateStart(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void packageExtractStart(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void packageJobStatus(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void packageJobCancel(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void packageList(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void packageReadText(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    /** The host wires forwarded requests to a `strukture_mcp` WebView event; false = the interface is not showing
     *  (the request is answered at once with an error instead of waiting 300 s) [0.41.0]. */
    void setMcpEmitter(std::function<bool(const juce::var& payload)> emitter);
    /** rewrite our mcp.json copies while the gateway runs (the UNREAL BRIDGE's port rides in them) [0.41.0] */
    void mcpRefreshDiscovery();

    // JS: const f = await invoke("registerAudioFile", [absolutePath])
    //   -> { ok, url: "native-file/<token>/<name>", name, size, durationSec, sampleRate, channels }
    // Serves the file's bytes through the resource provider without an analysis job: project open
    // decodes songs in the WebView (the old path ran a full native analysis per song just for the bytes).
    void registerAudioFile(const juce::Array<juce::var>& args,
                           juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // JS: const f = await invoke("registerDataFile", [absolutePath])  -> { ok, url, name, size }
    // The same byte route for the song-folder caches (analysis.json, spectro.bin): fetch() + res.json()
    // / arrayBuffer() in the WebView instead of a megabyte string through a bridge completion,
    // which took seconds. registerAudioFile refuses them (it needs an audio reader).
    void registerDataFile(const juce::Array<juce::var>& args,
                          juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // JS: const info = await invoke("readAudioFileInfo", [absolutePath, previewSampleCount?])
    //   Resolves lightweight metadata plus a downsampled waveformPreview array.
    void readAudioFileInfo(const juce::Array<juce::var>& args,
                           juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // JS: const { ok, path } = await invoke("writeStemSourceFile", [filename, base64, outputDir])
    //   Writes an already-loaded browser audio file to disk so native Demucs can consume it.
    void writeStemSourceFile(const juce::Array<juce::var>& args,
                             juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // JS: const { jobId } = await invoke("startAudioAnalysis", [absolutePath, options?])
    void startAudioAnalysis(const juce::Array<juce::var>& args,
                            juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // JS: const status = await invoke("getAudioAnalysisStatus", [jobId])
    void getAudioAnalysisStatus(const juce::Array<juce::var>& args,
                                juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // JS: const { cancelled } = await invoke("cancelAudioAnalysis", [jobId])
    void cancelAudioAnalysis(const juce::Array<juce::var>& args,
                             juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // JS: const { jobId } = await invoke("startStemSeparation", [trackId, audioPath, options?])
    void startStemSeparation(const juce::Array<juce::var>& args,
                             juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void startDemucsSeparation(const juce::Array<juce::var>& args,
                               juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // JS: const status = await invoke("getStemSeparationStatus", [jobId])
    void getStemSeparationStatus(const juce::Array<juce::var>& args,
                                 juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void getDemucsSeparationStatus(const juce::Array<juce::var>& args,
                                   juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // JS: const { cancelled } = await invoke("cancelStemSeparation", [jobId])
    void cancelStemSeparation(const juce::Array<juce::var>& args,
                              juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void cancelDemucsSeparation(const juce::Array<juce::var>& args,
                                juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // Optional local-only timed transcription. The caller supplies a reviewed
    // model path/hash; the fixed helper never downloads models or uploads audio.
    // JS: const { jobId, error? } = await invoke("startTimedTranscript", [audioPath, options])
    void startTimedTranscript(const juce::Array<juce::var>& args,
                              juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void getTimedTranscriptStatus(const juce::Array<juce::var>& args,
                                  juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void cancelTimedTranscript(const juce::Array<juce::var>& args,
                               juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // JS: const { ok, modelsDir, models } = await invoke("listStemModels", [])
    // Lists MDX/audio-separator model files placed under the assets Models/mdx folder.
    void listStemModels(const juce::Array<juce::var>& args,
                        juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // JS: const result = await invoke("revealProjectAssets", [])
    void revealProjectAssets(const juce::Array<juce::var>& args,
                             juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // JS: const result = await invoke("ensureProjectAssets", [])
    // Creates the first-run local StruKture asset home and returns its paths.
    void ensureProjectAssets(const juce::Array<juce::var>& args,
                             juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // JS: const result = await invoke("ensureSongAssetFolder", [songName])
    // Creates/returns the per-song asset folder beneath the StruKture asset home.
    void ensureSongAssetFolder(const juce::Array<juce::var>& args,
                               juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // ─── managed stem engine (Demucs in a private Python venv) ──────────────
    // JS: const { state, message, version, pythonPath, root, log, busy } = await invoke("stemEngineStatus", [])
    void stemEngineStatus(const juce::Array<juce::var>& args,
                          juce::WebBrowserComponent::NativeFunctionCompletion completion);
    // JS: await invoke("stemEngineCheck", [])  → verifies imports on a background thread; poll stemEngineStatus
    void stemEngineCheck(const juce::Array<juce::var>& args,
                         juce::WebBrowserComponent::NativeFunctionCompletion completion);
    // JS: await invoke("stemEngineInstall", []) → runs Helpers/install_stem_engine.(ps1|sh); poll stemEngineStatus
    void stemEngineInstall(const juce::Array<juce::var>& args,
                           juce::WebBrowserComponent::NativeFunctionCompletion completion);
    // JS: await invoke("stemEngineInstallEarshot", []) → runs Helpers/install_earshot.(ps1|sh) into the stem engine
    //     [0.46.0]; poll stemEngineStatus (earshotState, earshot)
    void stemEngineInstallEarshot(const juce::Array<juce::var>& args,
                                  juce::WebBrowserComponent::NativeFunctionCompletion completion);
    // JS: await invoke("stemEngineInstallDeformer", []) → runs Helpers/install_deformer.(ps1|sh) beside the stem engine;
    //     poll stemEngineStatus (deformerState)
    void stemEngineInstallDeformer(const juce::Array<juce::var>& args,
                                   juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void stemEngineCancel(const juce::Array<juce::var>& args,
                          juce::WebBrowserComponent::NativeFunctionCompletion completion);
    // JS: const { ok } = await invoke("revealPath", [absolutePath]) → shows the file/folder in Explorer / Finder
    void revealPath(const juce::Array<juce::var>& args,
                    juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // ─── project folder system (dialog-free file store, NativeFileStore) ────
    // Every path must be absolute; results are { ok, ... } or { ok: false, error }.
    // JS: const { ok, text } = await invoke("fsReadText", [path])
    void fsReadText(const juce::Array<juce::var>& args,
                    juce::WebBrowserComponent::NativeFunctionCompletion completion);
    // JS: const { ok, backup } = await invoke("fsWriteText", [path, text, keepBackup?])  → atomic tmp + rename
    void fsWriteText(const juce::Array<juce::var>& args,
                     juce::WebBrowserComponent::NativeFunctionCompletion completion);
    // JS: const { ok, bytes } = await invoke("fsWriteBinary", [path, base64])  → atomic; used for .mid exports into the song folder
    void fsWriteBinary(const juce::Array<juce::var>& args,
                       juce::WebBrowserComponent::NativeFunctionCompletion completion);
    // JS: const { ok, entries: [{ name, path, isDir, size, mtimeMs }] } = await invoke("fsList", [dir])
    void fsList(const juce::Array<juce::var>& args,
                juce::WebBrowserComponent::NativeFunctionCompletion completion);
    // JS: const { ok, exists, isDir, isFile, size, mtimeMs } = await invoke("fsStat", [path])
    void fsStat(const juce::Array<juce::var>& args,
                juce::WebBrowserComponent::NativeFunctionCompletion completion);
    // JS: const { ok, created } = await invoke("fsMkdir", [dir])  → creates parents
    void fsMkdir(const juce::Array<juce::var>& args,
                 juce::WebBrowserComponent::NativeFunctionCompletion completion);
    // JS: const { ok, removed } = await invoke("fsRemove", [path])  → trash when possible
    void fsRemove(const juce::Array<juce::var>& args,
                  juce::WebBrowserComponent::NativeFunctionCompletion completion);
    // JS: const { ok, sha256 } = await invoke("fsSha256", [path])  → hashed on a background thread
    void fsSha256(const juce::Array<juce::var>& args,
                  juce::WebBrowserComponent::NativeFunctionCompletion completion);
    // JS: const { ok, path, bytes } = await invoke("fsCopyFile", [src, dst, sha256, moveSrc?])  → checked against the hash before
    //     it takes its name, never over a file that is there; on a background thread [0.68.0]
    void fsCopyFile(const juce::Array<juce::var>& args,
                    juce::WebBrowserComponent::NativeFunctionCompletion completion);
    // JS: const { ok, bytes } = await invoke("fsAppendPartial", ["<file>.partial", base64, offset])  → one piece of a file the page
    //     holds; on a background thread too, one piece after another
    void fsAppendPartial(const juce::Array<juce::var>& args,
                         juce::WebBrowserComponent::NativeFunctionCompletion completion);
    // JS: const { ok, path, bytes } = await invoke("cacheSongAudio", [src, dst, channel, bits])
    //     → one channel of src written as a mono WAV (16 or 24 bit) on a background thread
    void cacheSongAudio(const juce::Array<juce::var>& args,
                        juce::WebBrowserComponent::NativeFunctionCompletion completion);
    // JS: const { ok, path, bytes, missing, peak, scaled } = await invoke("renderLiveMix", [planJson])
    //     → IMPORT A LIVE SET [0.54.0]: one song of a Live Set mixed from its audio files into a stereo WAV, on a
    //       background thread (LiveMixRender.h)
    void renderLiveMix(const juce::Array<juce::var>& args,
                       juce::WebBrowserComponent::NativeFunctionCompletion completion);
    // JS: await invoke("cancelLiveMix", []) → the render under way stops at its next piece (STOP)
    void cancelLiveMix(const juce::Array<juce::var>& args,
                       juce::WebBrowserComponent::NativeFunctionCompletion completion);
    static std::atomic<bool>& liveMixCancelled();
    // JS: const { documents, localAppData, home, defaultHome } = await invoke("fsSpecialPaths", [])
    void fsSpecialPaths(const juce::Array<juce::var>& args,
                        juce::WebBrowserComponent::NativeFunctionCompletion completion);
    // SHOW CHECK › machine health [0.40.0]
    // JS: const { ok, volumes: [{ path, present, root, label, kind, freeBytes, totalBytes, error? }] } = await invoke("fsVolumes", [[path, ...]])
    //     → on a worker thread (never the message thread: an unplugged drive can take a while); at most 16 paths, two calls
    //       in flight ({ ok: false, error: "busy" } past that)
    void fsVolumes(const juce::Array<juce::var>& args,
                   juce::WebBrowserComponent::NativeFunctionCompletion completion);
    // JS: const { ok, cpu: { now, avg10, avg60, peak60, seconds }, cores } = await invoke("machineLoad", [])  (or { ok: false, error })
    void machineLoad(const juce::Array<juce::var>& args,
                     juce::WebBrowserComponent::NativeFunctionCompletion completion);
    /** one CPU reading a second into the ring machineLoad answers from; the 4 Hz UI timer calls it (message thread only) */
    void sampleMachineLoad(double nowMs);
    // JS: const path = await invoke("pickSaveFile", [title, filter, defaultPath, suggestedName])
    //   Save dialog that only returns the chosen path ("" on cancel) — the UI writes through fsWriteText.
    void pickSaveFile(const juce::Array<juce::var>& args,
                      juce::WebBrowserComponent::NativeFunctionCompletion completion);
    // JS: await invoke("setCurrentProject", [pathOrEmpty]) / const { path } = await invoke("getCurrentProject", [])
    //   Tells the stem separator which project owns new jobs (legacy "<Project> Assets" layout fallback).
    void setCurrentProject(const juce::Array<juce::var>& args,
                           juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void getCurrentProject(const juce::Array<juce::var>& args,
                           juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // JS: const { ok, status, body, url, error } = await invoke("httpGetText", [url, timeoutMs?])
    // Used for local app integrations such as Resolume's REST/Webserver API.
    void httpGetText(const juce::Array<juce::var>& args,
                     juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // JS: const { ok, status, body, error } = await invoke("httpRequest",
    //        [{ method, url, body?, headers?, timeoutMs? }])
    //   Any HTTP verb with an optional string body and extra headers: the
    //   generic counterpart of httpGetText for local control APIs (an external
    //   analyzer's REST surface, a media server). http:// and https:// only;
    //   a JSON content type is assumed for a body unless headers say otherwise.
    void httpRequest(const juce::Array<juce::var>& args,
                     juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // ─── OSC (Phase 1 of docs/OSC.md) ───────────────────────────────────────

    // JS: await invoke("oscSend", [host, port, address, args])
    //   args is a JS array; numbers are sent as int32 / float32 by value type,
    //   strings as OSC string, booleans as int 0/1, null as empty string.
    //   Resolves to { ok: true } or { error: "..." }.
    void oscSend(const juce::Array<juce::var>& args,
                 juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // JS: await invoke("oscBatch", [[{host, port, address, args}, ...]])
    //   Resolves to { ok: true, sent: N, firstError? } where N is the count successfully sent and
    //   firstError the batch's first failure. Nothing is logged here: the page's engine/oscSend.ts
    //   turns a firstError into a LOG line per destination (oscListSenders says whose).
    void oscBatch(const juce::Array<juce::var>& args,
                  juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // JS: await invoke("artnetDmx", [[{host, port, universe, data}, ...]])
    //   One ArtDmx packet per frame: universe = the 15-bit Port-Address, data = up to
    //   512 channel values 0..255 (the rest of the universe goes out as 0). Resolves to
    //   { ok: true, sent: N, firstError? }.
    void artnetDmx(const juce::Array<juce::var>& args,
                   juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // JS: await invoke("oscOpenReceiver", [localPort, label?])
    //   Inbound messages on this port emit a strukture_osc event back to JS.
    void oscOpenReceiver(const juce::Array<juce::var>& args,
                         juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // JS: await invoke("oscCloseReceiver", [localPort])
    void oscCloseReceiver(const juce::Array<juce::var>& args,
                          juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // JS: const list = await invoke("oscListSenders", [])
    //   [{ host, port, msgsSent, lastError, lastErrorMs }, ...] — lastError stays after the
    //   destination sends fine again; lastErrorMs is wall-clock ms.
    void oscListSenders(const juce::Array<juce::var>& args,
                        juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // JS: await invoke("oscSyncDestinations", [destinationsJson])
    //   Pre-warms sender sockets for every enabled destination so first-tick
    //   emission in EngineRuntimeOsc has zero connect latency.
    void oscSyncDestinations(const juce::Array<juce::var>& args,
                             juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // JS: await invoke("oscEngineConfigure", [{
    //       enabled: bool, intervalMs: int, smpteRate: "29.97DF"|...,
    //       routes: [{ destId, bpmAddress, tcAddress, label?, host?, port? }, ...]
    //     }, destinationsJson?])
    //   destinationsJson is optional — callers can pass the same array used by
    //   oscSyncDestinations so the bridge can resolve destId → host/port even
    //   when the route entry omits them.
    void oscEngineConfigure(const juce::Array<juce::var>& args,
                            juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // JS: await invoke("oscEngineUpdate", [{ bpm: number, seconds: number }])
    //   Pushes the latest playhead state. Cadence is owned by C++ via a
    //   juce::Timer; this call only updates the snapshot.
    void oscEngineUpdate(const juce::Array<juce::var>& args,
                         juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // JS configures the native Rust/C++ engine; the native timer owns runtime
    // time and emits strukture_native_engine snapshots back to the WebView.
    void nativeEngineConfigure(const juce::Array<juce::var>& args,
                               juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void nativeEngineTransport(const juce::Array<juce::var>& args,
                               juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void nativeEngineSnapshot(const juce::Array<juce::var>& args,
                              juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // RESOLUME: read-only connection/catalog until the user explicitly turns LIVE ON.
    // Program/transport carry baked samples and a native clock anchor, not network frames.
    void resolumeTimelineConnect(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void resolumeTimelineSnapshot(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void resolumeTimelineProgram(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void resolumeTimelineTransport(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void resolumeTimelineArm(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void resolumeTimelineDisconnect(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void resolumeTimelineThumbnail(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    // LIGHTACT API: the link to the LightAct on this computer. lightactApiCommand([projectPath, steps]) is play, pause, stop and seek of its timelines and the trigger of a section,
    // lightactApiDrop() takes back those not sent yet; lightactApiStatus([revision, watch]) leaves the lists out while they are that revision's; watch: with where the timelines stand
    void lightactApiStart(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void lightactApiStop(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void lightactApiCommand(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void lightactApiDrop(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    // lightactApiStopPaused([projectPath, ids]) stops those of the timelines that stand on Pause, which LightAct goes on drawing (LightActApiService::stopPaused)
    void lightactApiStopPaused(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    // SEND TO OPEN LIGHTACT: lightactApiTransfer([request]) has LightAct save a copy of its open project, or open another one (LightActApiService::transfer)
    void lightactApiTransfer(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void lightactApiStatus(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // JUCE-owned local-file playback. The browser audio element remains a
    // fallback for object URLs and stem previews.
    void nativeAudioLoad(const juce::Array<juce::var>& args,
                         juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void nativeAudioTransport(const juce::Array<juce::var>& args,
                              juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void nativeAudioSnapshot(const juce::Array<juce::var>& args,
                             juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // JS: native realtime audio device analysis. startRealtimeAudio accepts
    // { deviceName?, deviceType?, inputChannels?, modelCardPath? | pulseNetModelPath? | nativeGruPath? }.
    // An explicit project path wins. If all path fields are blank, native code
    // resolves the app-owned active PulseNet descriptor; JS never supplies its root.
    void listRealtimeAudioDevices(const juce::Array<juce::var>& args,
                                  juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void startRealtimeAudio(const juce::Array<juce::var>& args,
                            juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void stopRealtimeAudio(const juce::Array<juce::var>& args,
                           juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void getRealtimeAudioSnapshot(const juce::Array<juce::var>& args,
                                  juce::WebBrowserComponent::NativeFunctionCompletion completion);
    // JS: DECK SYNC > MIX - the capture's band levels, 30 frames a second, since a frame index.
    void realtimeMixFeatures(const juce::Array<juce::var>& args,
                             juce::WebBrowserComponent::NativeFunctionCompletion completion);
    // JS: ESSENTIA - Essentia's features of the capture, live, and of a song file (EssentiaService.h).
    void essentiaLive(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void essentiaSongStart(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void essentiaSongStatus(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void essentiaSongCancel(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // Native four-engine timecode router and protocol services.
    void timecodeConfigure(const juce::Array<juce::var>& args,
                           juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void timecodeSnapshot(const juce::Array<juce::var>& args,
                          juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void timecodeSetEngine(const juce::Array<juce::var>& args,
                           juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void timecodeSetShowLock(const juce::Array<juce::var>& args,
                             juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void timecodeBackupExport(const juce::Array<juce::var>& args,
                              juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void timecodeBackupImport(const juce::Array<juce::var>& args,
                              juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void timecodeGeneratorControl(const juce::Array<juce::var>& args,
                                  juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void timecodeSeekEngine(const juce::Array<juce::var>& args,
                            juce::WebBrowserComponent::NativeFunctionCompletion completion);
    /** native LTC out [0.38.1]: {enabled, device, channel, levelDb} → status; status; output devices */
    void timecodeLtcOut(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void timecodeLtcOutStatus(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void timecodeLtcOutDevices(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    /** "StruKture TC Out" on a Mac [0.38.1]: {installed, bundled, path}; install with an administrator prompt */
    void tcDeviceStatus(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void tcDeviceInstall(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void timecodeListMtcDevices(const juce::Array<juce::var>& args,
                                juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void timecodeScanProDJLink(const juce::Array<juce::var>& args,
                               juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void timecodeScanStageLinQ(const juce::Array<juce::var>& args,
                               juce::WebBrowserComponent::NativeFunctionCompletion completion);
    // DECK SYNC: the Pro DJ Link network and every player's deck
    void djLinkConfigure(const juce::Array<juce::var>& args,
                         juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void djLinkSnapshot(const juce::Array<juce::var>& args,
                        juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void djLinkTrackVisual(const juce::Array<juce::var>& args,
                           juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void djLinkTrackArt(const juce::Array<juce::var>& args,
                           juce::WebBrowserComponent::NativeFunctionCompletion completion);
    // ADOPT CUES [0.40.0]: invoke("djLinkTrackCues", [player]) → { ok, player, key, state, cueState, source, scope, cues: [...],
    // skipped, unanswered, error }
    void djLinkTrackCues(const juce::Array<juce::var>& args,
                           juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void djLinkSaveTrack(const juce::Array<juce::var>& args,
                           juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void djLinkSaveStatus(const juce::Array<juce::var>& args,
                           juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void djLinkSaveCancel(const juce::Array<juce::var>& args,
                           juce::WebBrowserComponent::NativeFunctionCompletion completion);
    // DECK SYNC > ABLETON LINK: { enabled, lead, startStopSync, quantum } -> the session state
    void abletonLinkConfigure(const juce::Array<juce::var>& args,
                              juce::WebBrowserComponent::NativeFunctionCompletion completion);
    // the session now: tempo, beat, phase, peers, playing
    void abletonLinkState(const juce::Array<juce::var>& args,
                          juce::WebBrowserComponent::NativeFunctionCompletion completion);
    // LEAD: { tempo, beat, ageMs, playing, alignBeat, toleranceMs } -> the session state
    void abletonLinkLead(const juce::Array<juce::var>& args,
                         juce::WebBrowserComponent::NativeFunctionCompletion completion);

    // BACKUP STRUKTURE [0.43.0]: a second computer mirrors the show and takes over (backup/BackupPeer.h). The bodies are
    // in WebBridgeBackup.cpp. None is named timecodeBackup* (those are the TIMECODE panel's export / import).
    // JS: invoke("backupStatus", [sinceEventSeq]) -> BackupStatus (scripts/tests/backup_status.json) with the inbox
    //         messages after it in `events`
    //     invoke("backupConfigure", [{ enabled?, designation?, iface?, ifaceName?, peerAddress?, tcpPort?, udpPort?,
    //                                  allowRouted?, standbyAudio? }]) -> status | { ok: false, code, error }
    //     invoke("backupNewToken") / invoke("backupSetToken", [text]) -> status | { ok: false, code?, error }
    //     invoke("backupTakeOver", [{ force }]) -> { ok: true, phase, atMono? } | { ok: false, code, reason }
    //     invoke("backupInterfaces") -> [{ name, address, prefix, broadcast, kind, gateway, linkLocal, suggested, category }]
    //     invoke("backupClock", [pageMs]) -> { monoSec } · invoke("backupServe", [path]) -> { ok, url } (under <home>\Backup only)
    // Page -> native: the event strukture_backup_out (backupPageMessage); native -> page: the inbox (setBackupInbox).
    void backupStatus(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void backupConfigure(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void backupNewToken(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void backupSetToken(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void backupTakeOver(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void backupInterfaces(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void backupClock(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void backupServe(const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    /** strukture_backup_out (message thread): stamped with the receipt time and handed to the peer; a `versions` message
     *  (a new page) re-posts the role and the holds [X1] */
    void backupPageMessage(juce::var message);
    /** the host's evaluateJavascript: run the script, then call done (also when there is no web view) */
    using BackupInboxEmitter = std::function<void(const juce::String& script, std::function<void()> done)>;
    void setBackupInbox(BackupInboxEmitter emitter);
    /** any thread: one inbox message ({kind, ...} as JSON) for the page (spec 1.6.3) */
    void postBackupInbox(const juce::String& json);
    /** the user script that runs before the page's first module: BACKUP on or off, and the page's holds from the gate */
    juce::String backupBootScript() const;
    /** "STANDBY · " while BACKUP is on and this computer is not LIVE, else "" - the window title's prefix (UTF-8) */
    juce::String backupTitlePrefix() const;
    /** the quit guard's BACKUP words (spec 3.7); kind none = the 0.42.0 box rules */
    struct BackupQuitWarning {
        enum class Kind { none, liveArmed, liveUnarmed, standby } kind = Kind::none;
        juce::String title, text, quitLabel, keepLabel;
    };
    BackupQuitWarning backupQuitWarning() const;
    /** the WebView hidden after a js-error or a boot timeout (MainComponent, message thread): `pg.hid` in the heartbeat */
    void setBackupPageHidden(bool hidden);
    /** message thread: one ArtDmx frame of zeros to every target written in the last 5 s, then dmxRecent cleared
     *  (bypasses G2 by design: a demoted computer clears what it sent, spec 1.2.4) */
    void sendDmxZeroFrames();

    std::optional<juce::WebBrowserComponent::Resource> serveNativeAudio(const juce::String& url) const;

private:
    // BACKUP [0.43.0]: built first and destroyed last, so every output path below is held from its first instant when
    // backup.json says BACKUP is on (I1) - before any page, project or service call
    strukture::backup::BackupConfig backupConfig { strukture::backup::BackupConfig::defaultFiles() };   // loads in its ctor
    strukture::backup::OutputGate  outputGate   { backupConfig.bootHeld() };

    // files the WebView may fetch as native-file/<token>/<name> (registered through registerAudioFile)
    mutable juce::CriticalSection servedFilesLock;
    std::map<juce::String, juce::File> servedFiles;
    juce::int64 servedFileCounter = 0;
    bool shutdownPrepared = false;
    // FileChooser lives longer than the bridge call because launchAsync is async.
    std::unique_ptr<juce::FileChooser> activeChooser;
    NativeAudioAnalyzer    analyzer;
    NativeStemSeparator    stemSeparator;
    StemEngine             stemEngine;
    McpGateway             mcpGateway;
    OscViewerServer        oscViewer;
    strukture::remote::WebRemoteServer webRemote;
    juce::File webRemoteRoot;
    std::function<bool(const juce::var&)> webRemoteEmitter;
    std::shared_ptr<std::atomic<bool>> webRemoteAlive = std::make_shared<std::atomic<bool>>(true);
    NdiReceiver            ndi;
    strukture::lightact::LightActExportService lightactExport;
    strukture::notch::NotchBridgeService notchBridge;
    strukture::notch::NotchLinkServer notchLink;
    juce::String notchLinkError;
    int unrealBridgeDiscoveryPort() const { return unrealBridge.server.isRunning() ? unrealBridge.server.port() : 0; }
    juce::var pluginBridgeStatusVar(PluginBridge& b, juce::int64 since);
    void pluginBridgeStart(PluginBridge& b, const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void pluginBridgeStop(PluginBridge& b, const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void pluginBridgeStatus(PluginBridge& b, const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void pluginBridgeSetLive(PluginBridge& b, const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void pluginBridgeSetInfo(PluginBridge& b, const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void pluginBridgeTransport(PluginBridge& b, const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void pluginBridgeSetLanes(PluginBridge& b, const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void pluginBridgeSetMoods(PluginBridge& b, const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void pluginBridgeOfferAudio(PluginBridge& b, const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void pluginBridgeRequest(PluginBridge& b, const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void pluginBridgeTake(PluginBridge& b, const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void pluginBridgeNewToken(PluginBridge& b, const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void pluginBridgeSetToken(PluginBridge& b, const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void pluginBridgeInterfaces(PluginBridge& b, const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void pluginBridgeClock(PluginBridge& b, const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void pluginBridgeClearLockouts(PluginBridge& b, const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void pluginBridgeTakeAsks(PluginBridge& b, const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    void pluginBridgeAnswer(PluginBridge& b, const juce::Array<juce::var>& args, juce::WebBrowserComponent::NativeFunctionCompletion completion);
    // SHOTZ BRIDGE [0.51.0]: here, before backupPeer (members go in reverse order: the peer, whose threads call the bridge,
    // goes first). Its own gate listener; its status posts go through shotzAlive (false from prepareForShutdown on)
    strukture::shotz::ShotzBridgeServer shotzBridge;
    juce::String shotzBridgeError;
    int shotzGateListener = 0;
    std::shared_ptr<std::atomic<bool>> shotzAlive = std::make_shared<std::atomic<bool>>(true);
    juce::var shotzBridgeStatusVar(juce::int64 since);
    strukture::package::ProjectPackageService projectPackages;
    std::function<bool(const juce::var&)> mcpEmitter;
    juce::String mcpDiscoveryError;
    juce::StringArray mcpDiscoveryWritten;
    NativeTimedTranscriptService timedTranscriptService;
    NativeRealtimeAudioAnalyzer realtimeAnalyzer;
    // after the capture it listens to, so it goes first
    strukture::ess::EssentiaService essentia { realtimeAnalyzer };
    strukture::OscRouter      oscRouter { &outputGate };                // G1
    strukture::EngineRuntimeOsc engineRuntime { oscRouter };
    strukture::NativeEngineRuntime nativeEngine { engineRuntime };
    strukture::NativeAudioTransport nativeAudio;
    strukture::ResolumeTimelineService resolumeTimeline;
    strukture::LightActApiService lightactApi;                          // its commands stop at the OutputGate (wireBackup)
    // G3 / G4 / G5: its ctor applies the held DJ Link config before any service starts and hands the LTC out its hold [X24]
    strukture::timecode::TimecodeEngineManager timecodeManager { &outputGate };
    strukture::timecode::AbletonLinkService abletonLink;
    strukture::backup::BackupRoles backupRoles;                          // G5, after every service it drives
    // ROUTING's DMX routes as ArtDmx: one broadcast-capable socket, a sequence per Port-Address
    juce::DatagramSocket artnetDmxSocket { true };
    strukture::HostResolver artnetDmxHosts;
    std::map<int, uint8_t> artnetDmxSequence;
    // the DMX targets of the last seconds (G2): what a demoted computer's zero frame clears, the peer's show adapters
    strukture::backup::DmxRecent dmxRecent;
    // machine health [0.40.0]: the CPU ring (message thread only) and the drive lookups still running
    strukture::machine::CpuLoadRing cpuRing;
    double lastCpuSampleMs = 0.0;
    bool cpuReadable = false;
    static std::atomic<int> fsVolumesInFlight;

    // BACKUP [0.43.0] - WebBridgeBackup.cpp
    void wireBackup();
    void onBackupGate(bool held, juce::int64 generation);
    void onBackupRole(const strukture::backup::RoleChange& change);
    void postBackupInboxMessage(juce::var message);
    void flushBackupInbox();
    void scheduleBackupInboxFlush(double delayMs);
    juce::String serveDataFile(const juce::File& file);
    strukture::backup::WitnessReading backupWitness();
    std::vector<juce::String> backupShowTargets();
    bool backupRecentShowOutput();
    strukture::backup::BackupInbox backupInbox;
    BackupInboxEmitter backupInboxEmitter;                               // message thread
    bool backupInboxTimerPending = false;                                // message thread
    bool backupAwake = false;                                            // message thread: keepAwake is on
    std::atomic<bool> backupInboxPostPending { false };
    std::shared_ptr<std::atomic<bool>> backupAlive = std::make_shared<std::atomic<bool>>(true);
    std::atomic<bool> backupPageHidden { false };
    juce::String backupHome;                                              // the page's StruKture home (its versions message)
    mutable std::mutex backupHomeLock;
    // the witness seam's adapters and Windows categories, refreshed off the peer thread (it never waits on COM)
    std::shared_ptr<BackupNetCache> backupNet;
    int backupGateListener = 0, backupTcListener = 0;
    // the peer: built after every service it watches, destroyed first (stop("closing"))
    strukture::backup::BackupPeer backupPeer { outputGate, backupConfig };
};
