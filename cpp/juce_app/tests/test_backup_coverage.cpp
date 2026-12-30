// test_backup_coverage.cpp - BACKUP STRUKTURE [0.43.0]: nothing reaches the show around the gate (spec 6.1).
//
// (1) Every .withNativeFunction("...") and .withEventListener("...") cpp/juce_app/src/MainComponent.cpp registers, the UNREAL
//     and BLENDER bridges' it registers in a loop over WebBridge::pluginBridgeOps() included, is in
//     tests/backup_native_functions.txt with what it is to a STANDBY computer (read, local, output-held,
//     refused-when-held, two-way, backup, file), and no entry there is stale - a new native has to be classed.
// (2) Every file under cpp/juce_app/src that can put bytes on a wire or a device (it holds DatagramSocket,
//     StreamingSocket, OSCSender, MidiOutput, WinHttpSendRequest, addAudioCallback, sendSome( or InputStreamOptions) is in
//     tests/backup_egress_files.txt with its class (G1-G5, peer, input, local, exempt), and the file named as its gate
//     site carries the literal comment "OUTPUT-GATE: G<n>" - a new egress file fails here until it is held.
//
// Reads the sources through STRUKTURE_SRC_DIR and the tables through STRUKTURE_TESTS_DIR (CMake definitions).

#include <juce_core/juce_core.h>

#include <iostream>
#include <map>
#include <set>

using juce::File;
using juce::String;
using juce::StringArray;

namespace {
int failures = 0;
int checks = 0;
void check(bool ok, const String& what) {
    ++checks;
    if (! ok) { ++failures; std::cerr << "FAIL: " << what.toStdString() << std::endl; }
    else std::cout << "ok   " << what.toStdString() << std::endl;
}

/** ": a, b" for the names a failed check is about, "" when there are none */
String named(const StringArray& items, const String& separator = ", ") {
    return items.isEmpty() ? String() : ": " + items.joinIntoString(separator);
}

/** a table's rows: tab-separated, '#' lines and blank lines skipped */
std::vector<StringArray> readTable(const File& file) {
    std::vector<StringArray> rows;
    StringArray lines;
    lines.addLines(file.loadFileAsString());
    for (auto line : lines) {
        line = line.trimEnd();
        if (line.isEmpty() || line.startsWithChar('#')) continue;
        rows.push_back(StringArray::fromTokens(line, "\t", ""));
    }
    return rows;
}

/** the names registered by `call("name"` in `source`, in order (whitespace allowed around the parenthesis) */
StringArray registeredNames(const String& source, const String& call) {
    StringArray names;
    int at = 0;
    while ((at = source.indexOf(at, call)) >= 0) {
        at += call.length();
        auto p = source.getCharPointer() + at;
        while (p.isWhitespace()) ++p;
        if (*p != '(') continue;
        ++p;
        while (p.isWhitespace()) ++p;
        if (*p != '"') continue;
        ++p;
        String name;
        while (! p.isEmpty() && *p != '"') name += *p++;
        names.add(name);
    }
    return names;
}

/** the natives MainComponent registers in a loop [0.72.0]: each operation of WebBridge::pluginBridgeOps() on each bridge the loop
 *  names ("unrealBridgeStart", "blenderBridgeStart"); TakeAsks and Answer only where the product takes asks, as in the loop */
StringArray pluginBridgeNames(const File& src, const String& mainComponent) {
    const auto loop = mainComponent.fromFirstOccurrenceOf("WebBridge::pluginBridgeOps()", false, false).upToFirstOccurrenceOf("withNativeFunction", false, false);
    auto bridges = loop.fromFirstOccurrenceOf("auto* target : {", false, false).upToFirstOccurrenceOf("}", false, false);
    const auto table = src.getChildFile("WebBridge.cpp").loadFileAsString()
                           .fromFirstOccurrenceOf("std::vector<PluginBridgeOp> ops {", false, false).upToFirstOccurrenceOf("};", false, false);
    StringArray names;
    for (const auto& item : StringArray::fromTokens(bridges, ",", "")) {
        const auto key = item.fromFirstOccurrenceOf("&bridge.", false, false).upToFirstOccurrenceOf("Bridge", false, false).trim();
        if (key.isEmpty()) continue;
        for (auto rest = table; rest.contains("{ \""); ) {
            rest = rest.fromFirstOccurrenceOf("{ \"", false, false);
            const auto op = rest.upToFirstOccurrenceOf("\"", false, false);
            if (key == "unreal" && (op == "TakeAsks" || op == "Answer")) continue;
            names.add(key + "Bridge" + op);
        }
    }
    return names;
}

const char* const kEgressTokens[] = { "DatagramSocket", "StreamingSocket", "OSCSender", "MidiOutput", "WinHttpSendRequest",
                                      "addAudioCallback", "sendSome(", "InputStreamOptions" };

void nativeFunctions(const File& src, const File& tests) {
    const auto mainComponent = src.getChildFile("MainComponent.cpp");
    const auto table = tests.getChildFile("backup_native_functions.txt");
    check(mainComponent.existsAsFile() && table.existsAsFile(), "natives: MainComponent.cpp and backup_native_functions.txt are there");
    const auto source = mainComponent.loadFileAsString();
    StringArray registered = registeredNames(source, ".withNativeFunction");
    registered.addArray(registeredNames(source, ".withEventListener"));
    const auto bridges = pluginBridgeNames(src, source);
    check(bridges.contains("unrealBridgeStart") && bridges.contains("blenderBridgeStart") && bridges.contains("blenderBridgeAnswer") && bridges.size() >= 34,
          "natives: the plugin bridges' operations are read from WebBridge::pluginBridgeOps (" + String(bridges.size()) + " found)");
    registered.addArray(bridges);
    check(registered.size() > 100, "natives: MainComponent registers its natives (" + String(registered.size()) + " found)");

    const std::set<String> classes { "read", "local", "output-held", "refused-when-held", "two-way", "backup", "file" };
    std::map<String, String> classed;
    StringArray badRows, duplicates;
    for (const auto& row : readTable(table)) {
        if (row.size() < 3 || classes.count(row[1]) == 0 || row[2].trim().isEmpty()) { badRows.add(row.joinIntoString(" | ")); continue; }
        if (classed.count(row[0]) != 0) duplicates.add(row[0]);
        classed[row[0]] = row[1];
    }
    check(badRows.isEmpty(), "natives: every row is name, a known class and a note" + named(badRows, "; "));
    check(duplicates.isEmpty(), "natives: no name is classed twice" + named(duplicates));

    StringArray unclassed, twice;
    std::set<String> seen;
    for (const auto& name : registered) {
        if (! seen.insert(name).second) twice.add(name);
        if (classed.count(name) == 0) unclassed.add(name);
    }
    check(unclassed.isEmpty(), "natives: every registration is classed in backup_native_functions.txt" + named(unclassed));
    check(twice.isEmpty(), "natives: no name is registered twice" + named(twice));
    StringArray stale;
    for (const auto& [name, kind] : classed)
        if (seen.count(name) == 0) stale.add(name);
    check(stale.isEmpty(), "natives: no stale entry in backup_native_functions.txt" + named(stale));

    // the BACKUP natives are the BACKUP class, and only they; the model reaches none of them (they are not two-way)
    StringArray misclassed;
    for (const auto& [name, kind] : classed)
        if ((name.startsWith("backup") || name == "strukture_backup_out") != (kind == "backup")) misclassed.add(name + " (" + kind + ")");
    check(misclassed.isEmpty(), "natives: backup* and strukture_backup_out, and nothing else, are class backup" + named(misclassed));
}

void egressFiles(const File& src, const File& tests) {
    const auto table = tests.getChildFile("backup_egress_files.txt");
    check(table.existsAsFile(), "egress: backup_egress_files.txt is there");
    const std::set<String> classes { "G1", "G2", "G3", "G4", "G5", "peer", "input", "local", "exempt" };
    std::map<String, StringArray> listed;   // path -> {class, gate site}
    StringArray badRows;
    for (const auto& row : readTable(table)) {
        if (row.size() < 4 || classes.count(row[1]) == 0) { badRows.add(row.joinIntoString(" | ")); continue; }
        listed[row[0]] = StringArray { row[1], row[2] };
    }
    check(badRows.isEmpty(), "egress: every row is path, a known class, a gate site and a note" + named(badRows, "; "));

    // every source file that holds an egress token is listed
    StringArray unlisted;
    int scanned = 0, egress = 0;
    for (const auto& entry : juce::RangedDirectoryIterator(src, true, "*.cpp;*.h;*.mm", File::findFiles)) {
        const auto file = entry.getFile();
        const auto rel = file.getRelativePathFrom(src).replaceCharacter('\\', '/');
        ++scanned;
        const auto text = file.loadFileAsString();
        bool holds = false;
        for (const auto* token : kEgressTokens) holds = holds || text.contains(token);
        if (! holds) continue;
        ++egress;
        if (listed.count(rel) == 0) unlisted.add(rel);
    }
    check(scanned > 100 && egress > 20, "egress: the sources were scanned (" + String(scanned) + " files, " + String(egress) + " with an egress token)");
    check(unlisted.isEmpty(), "egress: every file that can send is in backup_egress_files.txt" + named(unlisted));

    // no stale path; a gate class names its gate site and that file carries its OUTPUT-GATE tag; the others name none
    StringArray stale, untagged, siteless;
    std::map<String, String> sources;
    for (const auto& [path, row] : listed) {
        if (! src.getChildFile(path).existsAsFile()) { stale.add(path); continue; }
        const auto& kind = row[0];
        const auto& site = row[1];
        if (! kind.startsWithChar('G')) {
            if (site != "-") siteless.add(path + " (" + kind + " names a gate site)");
            continue;
        }
        const auto siteFile = src.getChildFile(site);
        if (! siteFile.existsAsFile()) { siteless.add(path + " (no gate site " + site + ")"); continue; }
        if (sources.count(site) == 0) sources[site] = siteFile.loadFileAsString();
        if (! sources[site].contains("OUTPUT-GATE: " + kind)) untagged.add(site + " lacks OUTPUT-GATE: " + kind + " (for " + path + ")");
    }
    check(stale.isEmpty(), "egress: no stale path" + named(stale));
    check(siteless.isEmpty(), "egress: gate classes name a gate site, the others '-'" + named(siteless));
    check(untagged.isEmpty(), "egress: every gate site carries its OUTPUT-GATE tag" + named(untagged, "; "));

    // the five holds are all there (spec 1.2.2)
    std::set<String> gates;
    for (const auto& [path, row] : listed) if (row[0].startsWithChar('G')) gates.insert(row[0]);
    check(gates.size() == 5, "egress: G1-G5 each hold at least one file");
}
} // namespace

int main() {
    const File src(STRUKTURE_SRC_DIR);
    const File tests(STRUKTURE_TESTS_DIR);
    check(src.isDirectory() && tests.isDirectory(), "the source and test folders are there");
    nativeFunctions(src, tests);
    egressFiles(src, tests);
    std::cout << checks << " checks, " << failures << " failed" << std::endl;
    return failures == 0 ? 0 : 1;
}
