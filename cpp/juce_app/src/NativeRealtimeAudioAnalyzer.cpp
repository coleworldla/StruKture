#include "NativeRealtimeAudioAnalyzer.h"

#include <juce_cryptography/juce_cryptography.h>

#include <algorithm>
#include <array>
#include <charconv>
#include <cmath>
#include <cctype>
#include <cstdint>
#include <set>
#include <system_error>
#include <thread>
#include <utility>

using namespace juce;

#if defined(STRUKTURE_TEST_PULSENET_ARTIFACT)
void setInstalledModelFinalRevalidationTestHook(std::function<void()> hook);
#endif

namespace
{
constexpr double kSilenceDb = -100.0;
constexpr double kSignalThresholdDb = -60.0;
constexpr int64 kMaxPulseNetArtifactBytes = 16ll * 1024ll * 1024ll;
constexpr int64 kMaxPulseNetModelCardBytes = 4ll * 1024ll * 1024ll;
constexpr int64 kMaxPulseNetActiveDescriptorBytes = 256ll * 1024ll;
constexpr int64 kMaxPulseNetPromotionReceiptBytes = 16ll * 1024ll * 1024ll;

constexpr auto kLegacyActiveModelSchema = "strukture.pulsenet.active_model.v1";
constexpr auto kActiveModelSchema = "strukture.pulsenet.active_model.v2";
constexpr auto kDisabledModelStateSchema =
    "strukture.pulsenet.disabled_model_state.v1";
constexpr auto kPromotionReceiptSchema =
    "strukture.pulsenet.slakh_local_integration.v1";

var jsonInt64(std::int64_t value)
{
    return var(static_cast<juce::int64>(value));
}

bool validSha256(const String& value)
{
    return value.length() == 64 && value.containsOnly("0123456789abcdef");
}

bool exactJsonInteger(const var& value)
{
    return value.isInt() || value.isInt64();
}

bool hasExactProperties(const var& value,
                        std::initializer_list<const char*> expectedNames)
{
    auto* object = value.getDynamicObject();
    if (object == nullptr)
        return false;
    std::set<String> expected;
    for (const auto* name : expectedNames)
        expected.insert(name);
    const auto& properties = object->getProperties();
    if (properties.size() != static_cast<int>(expected.size()))
        return false;
    for (int index = 0; index < properties.size(); ++index)
        if (expected.count(properties.getName(index).toString()) == 0)
            return false;
    return true;
}

String canonicalJsonString(const String& value)
{
    String out("\"");
    for (const auto character : value)
    {
        const auto codepoint = static_cast<uint32_t>(character);
        if (character == '"') out << "\\\"";
        else if (character == '\\') out << "\\\\";
        else if (character == '\b') out << "\\b";
        else if (character == '\f') out << "\\f";
        else if (character == '\n') out << "\\n";
        else if (character == '\r') out << "\\r";
        else if (character == '\t') out << "\\t";
        else if (codepoint >= 0x20u && codepoint <= 0x7eu)
            out << String::charToString(character);
        else if (codepoint <= 0xffffu)
            out << "\\u" << String::toHexString(static_cast<int>(codepoint))
                                   .paddedLeft('0', 4).toLowerCase();
        else
        {
            const auto scalar = codepoint - 0x10000u;
            const auto high = 0xd800u + (scalar >> 10u);
            const auto low = 0xdc00u + (scalar & 0x3ffu);
            out << "\\u" << String::toHexString(static_cast<int>(high))
                                   .paddedLeft('0', 4).toLowerCase();
            out << "\\u" << String::toHexString(static_cast<int>(low))
                                   .paddedLeft('0', 4).toLowerCase();
        }
    }
    return out + "\"";
}

String canonicalJson(const var& value)
{
    if (value.isVoid() || value.isUndefined()) return "null";
    if (value.isBool()) return static_cast<bool>(value) ? "true" : "false";
    if (value.isInt()) return String(static_cast<int>(value));
    if (value.isInt64()) return String(static_cast<int64>(value));
    if (value.isDouble())
    {
        const auto number = static_cast<double>(value);
        if (! std::isfinite(number)) return {};
        std::array<char, 64> buffer {};
        const auto result = std::to_chars(buffer.data(), buffer.data() + buffer.size(),
                                          number, std::chars_format::general);
        if (result.ec != std::errc {}) return {};
        String out = String::fromUTF8(buffer.data(),
                                     static_cast<int>(result.ptr - buffer.data()));
        if (! out.containsAnyOf(".eE")) out << ".0";
        return out;
    }
    if (value.isString()) return canonicalJsonString(value.toString());
    if (auto* array = value.getArray())
    {
        String out("[");
        for (int index = 0; index < array->size(); ++index)
        {
            if (index != 0) out << ",";
            const auto child = canonicalJson(array->getReference(index));
            if (child.isEmpty()) return {};
            out << child;
        }
        return out + "]";
    }
    if (auto* object = value.getDynamicObject())
    {
        std::vector<String> keys;
        const auto& properties = object->getProperties();
        keys.reserve(static_cast<size_t>(properties.size()));
        for (int index = 0; index < properties.size(); ++index)
            keys.push_back(properties.getName(index).toString());
        std::sort(keys.begin(), keys.end());
        String out("{");
        for (size_t index = 0; index < keys.size(); ++index)
        {
            if (index != 0) out << ",";
            const auto child = canonicalJson(object->getProperty(Identifier(keys[index])));
            if (child.isEmpty()) return {};
            out << canonicalJsonString(keys[index]) << ":" << child;
        }
        return out + "}";
    }
    return {};
}

String canonicalDigestWithout(const var& value, const Identifier& excluded)
{
    auto* source = value.getDynamicObject();
    if (source == nullptr) return {};
    auto copy = new DynamicObject();
    const auto& properties = source->getProperties();
    for (int index = 0; index < properties.size(); ++index)
    {
        const auto name = properties.getName(index);
        if (name != excluded)
            copy->setProperty(name, properties.getValueAt(index));
    }
    const auto canonical = canonicalJson(var(copy));
    if (canonical.isEmpty()) return {};
    const auto utf8 = canonical.toUTF8();
    return SHA256(utf8.getAddress(), static_cast<size_t>(utf8.sizeInBytes() - 1))
        .toHexString().toLowerCase();
}

String canonicalDigest(const var& value)
{
    const auto canonical = canonicalJson(value);
    if (canonical.isEmpty()) return {};
    const auto utf8 = canonical.toUTF8();
    return SHA256(utf8.getAddress(), static_cast<size_t>(utf8.sizeInBytes() - 1))
        .toHexString().toLowerCase();
}

bool isSafeRelativeBundlePath(const String& value)
{
    if (value.isEmpty() || File::isAbsolutePath(value)
        || value.containsChar('\\') || value.contains("//"))
        return false;
    const StringArray components = StringArray::fromTokens(value, "/", "");
    if (components.isEmpty()) return false;
    for (const auto& component : components)
        if (component.isEmpty() || component == "." || component == "..")
            return false;
    return true;
}

bool hasSymlinkFromRoot(const File& root, const File& path)
{
    if (root == File{} || path == File{}) return true;
    if (root.isSymbolicLink()) return true;
    // getRelativePathFrom joins with the native separator: on Windows that is '\', which the bundle-path check (written
    // for the descriptor's '/' paths) refuses, so every installed bundle read as linked and never loaded. A Windows file
    // name cannot hold '\', so turning it into '/' changes nothing else.
    auto relative = path.getRelativePathFrom(root);
    if (File::getSeparatorChar() != '/') relative = relative.replaceCharacter(File::getSeparatorChar(), '/');
    if (! isSafeRelativeBundlePath(relative)) return true;
    auto cursor = root;
    const StringArray components = StringArray::fromTokens(relative, "/", "");
    for (const auto& component : components)
    {
        cursor = cursor.getChildFile(component);
        if (cursor.isSymbolicLink()) return true;
    }
    return false;
}

bool exactBundleInventory(const File& bundle)
{
    Array<File> entries;
    bundle.findChildFiles(entries, File::findFilesAndDirectories, false);
    std::set<String> names;
    for (const auto& entry : entries)
        names.insert(entry.getFileName());
    return names == std::set<String> {
        "model_card.json", "promotion_receipt.json", "realtime_values.native.json"
    };
}

struct InstalledArtifactBinding
{
    String relativePath;
    int64 byteCount = 0;
    String sha256;
};

Result parseInstalledArtifactBinding(const var& value,
                                     const String& expectedRelativePath,
                                     InstalledArtifactBinding& out)
{
    if (! hasExactProperties(value, { "relativePath", "byteCount", "sha256" }))
        return Result::fail("PulseNet active descriptor artifact binding has unexpected fields");
    auto* object = value.getDynamicObject();
    const auto relativePath = object->getProperty("relativePath").toString();
    const auto byteCountValue = object->getProperty("byteCount");
    const auto sha256Value = object->getProperty("sha256");
    const auto sha256 = sha256Value.toString();
    if (relativePath != expectedRelativePath || ! isSafeRelativeBundlePath(relativePath))
        return Result::fail("PulseNet active descriptor artifact path is not the fixed local bundle path");
    if (! exactJsonInteger(byteCountValue) || static_cast<int64>(byteCountValue) <= 0)
        return Result::fail("PulseNet active descriptor artifact byte count is invalid");
    if (! sha256Value.isString() || sha256 != sha256.toLowerCase()
        || ! validSha256(sha256))
        return Result::fail("PulseNet active descriptor artifact SHA-256 is invalid");
    out = { relativePath, static_cast<int64>(byteCountValue), sha256 };
    return Result::ok();
}

Result bindingMatchesSnapshot(const InstalledArtifactBinding& binding,
                              const MemoryBlock& snapshot,
                              const String& description)
{
    if (static_cast<int64>(snapshot.getSize()) != binding.byteCount)
        return Result::fail(description + " byte count does not match active_model.json");
    const auto digest = SHA256(snapshot).toHexString().toLowerCase();
    if (digest != binding.sha256)
        return Result::fail(description + " SHA-256 does not match active_model.json");
    return Result::ok();
}

Result validateDescriptorShape(const var& value, bool requireLocalFiles)
{
    if (! hasExactProperties(value, {
            "bundleId", "relativeDirectory", "receiptId", "modelId", "modelVersion",
            "thresholdProfileId", "modelCard", "nativeArtifact", "promotionReceipt"
        }))
        return Result::fail("PulseNet active descriptor has unexpected fields");
    auto* object = value.getDynamicObject();
    const auto bundleIdValue = object->getProperty("bundleId");
    const auto receiptIdValue = object->getProperty("receiptId");
    const auto profileIdValue = object->getProperty("thresholdProfileId");
    const auto modelIdValue = object->getProperty("modelId");
    const auto modelVersionValue = object->getProperty("modelVersion");
    const auto relativeDirectoryValue = object->getProperty("relativeDirectory");
    const auto bundleId = bundleIdValue.toString();
    const auto receiptId = receiptIdValue.toString();
    const auto profileId = profileIdValue.toString();
    const auto modelId = modelIdValue.toString();
    const auto modelVersion = modelVersionValue.toString();
    const auto relativeDirectory = relativeDirectoryValue.toString();
    if (! bundleIdValue.isString() || bundleId != bundleId.toLowerCase()
        || ! validSha256(bundleId)
        || ! receiptIdValue.isString() || receiptId != receiptId.toLowerCase()
        || ! validSha256(receiptId)
        || ! profileIdValue.isString() || profileId != profileId.toLowerCase()
        || ! validSha256(profileId)
        || ! modelIdValue.isString() || modelId.isEmpty()
        || ! modelVersionValue.isString() || modelVersion.isEmpty()
        || ! relativeDirectoryValue.isString())
        return Result::fail("PulseNet active descriptor identity is invalid");
    const auto expectedDirectory = "bundles/" + bundleId;
    if (relativeDirectory != expectedDirectory
        || ! isSafeRelativeBundlePath(relativeDirectory))
        return Result::fail("PulseNet active descriptor bundle directory is invalid");
    if (! requireLocalFiles)
        return Result::ok();
    InstalledArtifactBinding unused;
    for (const auto& item : std::initializer_list<std::pair<const char*, String>> {
            { "modelCard", expectedDirectory + "/model_card.json" },
            { "nativeArtifact", expectedDirectory + "/realtime_values.native.json" },
            { "promotionReceipt", expectedDirectory + "/promotion_receipt.json" },
        })
    {
        if (const auto result = parseInstalledArtifactBinding(
                object->getProperty(item.first), item.second, unused); result.failed())
            return result;
    }
    return Result::ok();
}

bool looksLikeDisabledModelState(const var& value)
{
    auto* object = value.getDynamicObject();
    return object != nullptr
        && (object->getProperty("schema").toString() == kDisabledModelStateSchema
            || object->hasProperty("state") || object->hasProperty("stateId"));
}

Result validateDisabledModelState(const var& value)
{
    if (! hasExactProperties(value, { "schema", "state", "stateId" }))
        return Result::fail("PulseNet disabled model state has unexpected fields");
    auto* object = value.getDynamicObject();
    const auto stateIdValue = object->getProperty("stateId");
    const auto rawStateId = stateIdValue.toString();
    const auto stateId = rawStateId.toLowerCase();
    if (object->getProperty("schema").toString() != kDisabledModelStateSchema
        || object->getProperty("state").toString() != "disabled"
        || ! stateIdValue.isString() || rawStateId != stateId
        || ! validSha256(stateId)
        || canonicalDigestWithout(value, "stateId") != stateId)
        return Result::fail("PulseNet disabled model state self-binding is invalid");
    return Result::ok();
}

bool receiptArtifactMatches(const var& value,
                            const String& expectedFileName,
                            const InstalledArtifactBinding& expected)
{
    auto* object = value.getDynamicObject();
    return hasExactProperties(value, { "fileName", "byteCount", "sha256" })
        && object->getProperty("fileName").toString() == expectedFileName
        && exactJsonInteger(object->getProperty("byteCount"))
        && static_cast<int64>(object->getProperty("byteCount")) == expected.byteCount
        && object->getProperty("sha256").toString().trim().toLowerCase() == expected.sha256;
}

bool exactBool(const var& value, bool expected)
{
    return value.isBool() && static_cast<bool>(value) == expected;
}

bool finiteJsonNumber(const var& value, double& out)
{
    if (! value.isInt() && ! value.isInt64() && ! value.isDouble())
        return false;
    out = static_cast<double>(value);
    return std::isfinite(out);
}

bool closeMetric(double observed, double expected)
{
    return std::abs(observed - expected)
        <= 1.0e-12 * std::max({ 1.0, std::abs(observed), std::abs(expected) });
}

bool validFlattenedFinalQualityHead(const var& value,
                                    const String& profileId,
                                    double expectedThreshold)
{
    if (! hasExactProperties(value, {
            "operatingThreshold", "thresholdProfileId", "truePositive",
            "falsePositive", "falseNegative", "candidateEventCount",
            "referenceEventCount", "precision", "recall", "f1",
            "minimumPrecision", "minimumRecall", "qualityPass"
        }))
        return false;
    auto* object = value.getDynamicObject();
    const auto readCount = [object] (const char* name, int64& out)
    {
        const auto item = object->getProperty(name);
        if (! exactJsonInteger(item)) return false;
        out = static_cast<int64>(item);
        return out >= 0;
    };
    int64 truePositive = 0;
    int64 falsePositive = 0;
    int64 falseNegative = 0;
    int64 candidateCount = 0;
    int64 referenceCount = 0;
    if (! readCount("truePositive", truePositive)
        || ! readCount("falsePositive", falsePositive)
        || ! readCount("falseNegative", falseNegative)
        || ! readCount("candidateEventCount", candidateCount)
        || ! readCount("referenceEventCount", referenceCount)
        || truePositive > candidateCount || falsePositive != candidateCount - truePositive
        || truePositive > referenceCount || falseNegative != referenceCount - truePositive)
        return false;
    double threshold = 0.0;
    double minimumPrecision = 0.0;
    double minimumRecall = 0.0;
    double precision = 0.0;
    double recall = 0.0;
    double f1 = 0.0;
    if (! finiteJsonNumber(object->getProperty("operatingThreshold"), threshold)
        || ! finiteJsonNumber(object->getProperty("minimumPrecision"), minimumPrecision)
        || ! finiteJsonNumber(object->getProperty("minimumRecall"), minimumRecall)
        || ! finiteJsonNumber(object->getProperty("precision"), precision)
        || ! finiteJsonNumber(object->getProperty("recall"), recall)
        || ! finiteJsonNumber(object->getProperty("f1"), f1))
        return false;
    const auto expectedPrecision = candidateCount != 0
        ? static_cast<double>(truePositive) / static_cast<double>(candidateCount) : 0.0;
    const auto expectedRecall = referenceCount != 0
        ? static_cast<double>(truePositive) / static_cast<double>(referenceCount) : 0.0;
    const auto expectedF1 = expectedPrecision + expectedRecall != 0.0
        ? 2.0 * expectedPrecision * expectedRecall / (expectedPrecision + expectedRecall)
        : 0.0;
    return object->getProperty("thresholdProfileId").toString() == profileId
        && closeMetric(threshold, expectedThreshold)
        && closeMetric(minimumPrecision, 0.8) && closeMetric(minimumRecall, 0.6)
        && closeMetric(precision, expectedPrecision)
        && closeMetric(recall, expectedRecall)
        && closeMetric(f1, expectedF1)
        && precision >= minimumPrecision && recall >= minimumRecall
        && exactBool(object->getProperty("qualityPass"), true);
}

bool validContentBinding(const var& value)
{
    auto* object = value.getDynamicObject();
    return hasExactProperties(value, { "byteCount", "sha256" })
        && exactJsonInteger(object->getProperty("byteCount"))
        && static_cast<int64>(object->getProperty("byteCount")) > 0
        && validSha256(object->getProperty("sha256").toString().trim().toLowerCase());
}

bool validReceiptRuntimePlatforms(const var& value)
{
    auto* platforms = value.getArray();
    if (platforms == nullptr || platforms->isEmpty()) return false;
    for (const auto& platform : *platforms)
    {
        if (! hasExactProperties(platform, {
                "platformId", "reportDigest", "appOwnedReportDigest",
                "appOwnedReceiptCanonicalSha256", "appExecutable", "auditExecutable",
                "sourceManifest"
            }))
            return false;
        auto* object = platform.getDynamicObject();
        if (object->getProperty("platformId").toString().isEmpty()
            || ! validSha256(object->getProperty("reportDigest").toString())
            || ! validSha256(object->getProperty("appOwnedReportDigest").toString())
            || ! validSha256(
                object->getProperty("appOwnedReceiptCanonicalSha256").toString())
            || ! validContentBinding(object->getProperty("appExecutable"))
            || ! validContentBinding(object->getProperty("auditExecutable"))
            || ! validContentBinding(object->getProperty("sourceManifest")))
            return false;
    }
    return true;
}

Result readBoundedSnapshot(const File& file,
                           int64 maxBytes,
                           const String& description,
                           MemoryBlock& snapshot)
{
    if (! file.existsAsFile())
        return Result::fail(description + " is missing: " + file.getFullPathName());
    auto input = file.createInputStream();
    if (input == nullptr || input->failedToOpen())
        return Result::fail(description + " could not be opened: " + file.getFullPathName());
    const auto length = input->getTotalLength();
    if (length <= 0 || length > maxBytes)
        return Result::fail(description + " exceeds its bounded size limit");

    snapshot.setSize(static_cast<size_t>(length), false);
    int64 offset = 0;
    while (offset < length)
    {
        const auto remaining = static_cast<int>(std::min<int64>(length - offset, 1024ll * 1024ll));
        const auto count = input->read(static_cast<char*>(snapshot.getData()) + offset, remaining);
        if (count <= 0)
            return Result::fail(description + " changed or truncated while reading");
        offset += count;
    }
    char extra = 0;
    if (input->read(&extra, 1) != 0)
        return Result::fail(description + " changed or grew while reading");
    return Result::ok();
}

var parseJsonSnapshot(const MemoryBlock& snapshot)
{
    MemoryInputStream input(snapshot, false);
    return JSON::parse(input);
}

bool sameJsonValue(const var& left, const var& right)
{
    // JUCE arrays also satisfy var::isObject(), so they must be handled before
    // DynamicObject values or getDynamicObject() will fail for equal arrays.
    if (left.isArray() || right.isArray())
    {
        auto* leftArray = left.getArray();
        auto* rightArray = right.getArray();
        if (leftArray == nullptr || rightArray == nullptr || leftArray->size() != rightArray->size())
            return false;
        for (int index = 0; index < leftArray->size(); ++index)
            if (! sameJsonValue(leftArray->getReference(index), rightArray->getReference(index)))
                return false;
        return true;
    }
    if (left.isObject() || right.isObject())
    {
        auto* leftObject = left.getDynamicObject();
        auto* rightObject = right.getDynamicObject();
        if (leftObject == nullptr || rightObject == nullptr)
            return false;
        const auto& leftProperties = leftObject->getProperties();
        const auto& rightProperties = rightObject->getProperties();
        if (leftProperties.size() != rightProperties.size())
            return false;
        for (int index = 0; index < leftProperties.size(); ++index)
        {
            const auto name = leftProperties.getName(index);
            if (! rightObject->hasProperty(name)
                || ! sameJsonValue(leftProperties.getValueAt(index), rightObject->getProperty(name)))
                return false;
        }
        return true;
    }
    if (left.isBool() || right.isBool())
        return left.isBool() && right.isBool()
            && static_cast<bool>(left) == static_cast<bool>(right);
    const bool leftNumeric = left.isInt() || left.isInt64() || left.isDouble();
    const bool rightNumeric = right.isInt() || right.isInt64() || right.isDouble();
    if (leftNumeric || rightNumeric)
    {
        if (! leftNumeric || ! rightNumeric)
            return false;
        const auto leftValue = static_cast<double>(left);
        const auto rightValue = static_cast<double>(right);
        return leftValue >= rightValue && leftValue <= rightValue;
    }
    if (left.isString() || right.isString())
        return left.isString() && right.isString() && left.toString() == right.toString();
    return left.isVoid() && right.isVoid();
}

var makeBoundObject(std::initializer_list<std::pair<Identifier, var>> properties)
{
    auto object = new DynamicObject();
    for (const auto& property : properties)
        object->setProperty(property.first, property.second);
    return var(object);
}

Result validateInstalledBundleSemantics(
    const var& card,
    const var& native,
    const var& receipt,
    const InstalledArtifactBinding& cardBinding,
    const InstalledArtifactBinding& nativeBinding,
    const String& modelId,
    const String& modelVersion,
    const String& profileId,
    const String& receiptId)
{
    auto* cardObject = card.getDynamicObject();
    auto* nativeObject = native.getDynamicObject();
    auto* receiptObject = receipt.getDynamicObject();
    if (cardObject == nullptr || nativeObject == nullptr || receiptObject == nullptr)
        return Result::fail("PulseNet installed bundle contains malformed JSON");
    if (! hasExactProperties(receipt, {
            "schema", "status", "localReleaseBundleSchema", "modelId", "modelVersion",
            "thresholdProfileId", "eventThresholdProfile", "artifacts",
            "artifactInventory", "artifactPreservation", "authorities", "finalQuality",
            "oneUsePublisherTest", "appRuntime", "rights", "localExternalIntegration",
            "publicDistribution", "promotionAuthorized", "promotionScope",
            "integrityBoundNotOriginSigned", "cryptographicAuthenticityClaimed",
            "localExternalIntegrationAuthorized", "trainingAuthorized", "trainingBlocked",
            "publicDistributionAuthorized", "weightsRedistributionAllowed",
            "derivedLabelsDistributionAllowed", "datasetSourceFilesDistributionAllowed",
            "appRuntimeCertified", "appIntegrationAttempted", "humanApprovalRequired",
            "humanVerificationRequired", "blockers", "receiptId"
        }))
        return Result::fail("PulseNet promotion receipt has unexpected fields");
    const auto measuredReceiptId = receiptObject->getProperty("receiptId")
        .toString().trim().toLowerCase();
    if (! validSha256(measuredReceiptId) || measuredReceiptId != receiptId
        || canonicalDigestWithout(receipt, "receiptId") != measuredReceiptId
        || receiptObject->getProperty("schema").toString() != kPromotionReceiptSchema
        || receiptObject->getProperty("status").toString()
            != "local_external_integration_passed"
        || receiptObject->getProperty("localReleaseBundleSchema").toString()
            != "strukture.pulsenet.slakh_local_release_bundle.v1"
        || receiptObject->getProperty("modelId").toString() != modelId
        || receiptObject->getProperty("modelVersion").toString() != modelVersion
        || receiptObject->getProperty("thresholdProfileId").toString().toLowerCase()
            != profileId
        || receiptObject->getProperty("promotionScope").toString()
            != "local_external_integration_only"
        || ! exactBool(receiptObject->getProperty("promotionAuthorized"), true)
        || ! exactBool(receiptObject->getProperty("integrityBoundNotOriginSigned"), true)
        || ! exactBool(receiptObject->getProperty("cryptographicAuthenticityClaimed"), false)
        || ! exactBool(receiptObject->getProperty("localExternalIntegrationAuthorized"), true)
        || ! exactBool(receiptObject->getProperty("appRuntimeCertified"), true)
        || ! exactBool(receiptObject->getProperty("appIntegrationAttempted"), true)
        || ! exactBool(receiptObject->getProperty("trainingAuthorized"), true)
        || ! exactBool(receiptObject->getProperty("trainingBlocked"), false)
        || ! exactBool(receiptObject->getProperty("publicDistributionAuthorized"), false)
        || ! exactBool(receiptObject->getProperty("weightsRedistributionAllowed"), false)
        || ! exactBool(receiptObject->getProperty("derivedLabelsDistributionAllowed"), false)
        || ! exactBool(
            receiptObject->getProperty("datasetSourceFilesDistributionAllowed"), false)
        || ! exactBool(receiptObject->getProperty("humanApprovalRequired"), false)
        || ! exactBool(receiptObject->getProperty("humanVerificationRequired"), false))
        return Result::fail("PulseNet promotion receipt identity or authority is invalid");
    auto* blockers = receiptObject->getProperty("blockers").getArray();
    if (blockers == nullptr || ! blockers->isEmpty())
        return Result::fail("PulseNet promotion receipt contains blockers");

    auto* receiptArtifacts = receiptObject->getProperty("artifacts").getDynamicObject();
    if (receiptArtifacts == nullptr
        || ! hasExactProperties(receiptObject->getProperty("artifacts"),
                               { "modelCard", "nativeArtifact" })
        || ! receiptArtifactMatches(receiptArtifacts->getProperty("modelCard"),
                                    "model_card.json", cardBinding)
        || ! receiptArtifactMatches(receiptArtifacts->getProperty("nativeArtifact"),
                                    "realtime_values.native.json", nativeBinding))
        return Result::fail("PulseNet promotion receipt artifact bindings are invalid");
    auto* inventory = receiptObject->getProperty("artifactInventory").getArray();
    if (inventory == nullptr || inventory->size() != 3
        || inventory->getReference(0).toString() != "model_card.json"
        || inventory->getReference(1).toString() != "realtime_values.native.json"
        || inventory->getReference(2).toString() != "promotion_receipt.json")
        return Result::fail("PulseNet promotion receipt artifact inventory is invalid");
    const auto preservation = receiptObject->getProperty("artifactPreservation");
    auto* preservationObject = preservation.getDynamicObject();
    if (! hasExactProperties(preservation, {
            "modelCardByteIdentical", "nativeArtifactByteIdentical", "modelCardRewritten",
            "nativeArtifactRepackaged"
        })
        || ! exactBool(preservationObject->getProperty("modelCardByteIdentical"), true)
        || ! exactBool(preservationObject->getProperty("nativeArtifactByteIdentical"), true)
        || ! exactBool(preservationObject->getProperty("modelCardRewritten"), false)
        || ! exactBool(preservationObject->getProperty("nativeArtifactRepackaged"), false))
        return Result::fail(
            "PulseNet promotion receipt byte-preservation authority is invalid");

    const auto authorities = receiptObject->getProperty("authorities");
    auto* authoritiesObject = authorities.getDynamicObject();
    auto* portable = authoritiesObject != nullptr
        ? authoritiesObject->getProperty("portableFinalSeal").getDynamicObject() : nullptr;
    auto* smoke = authoritiesObject != nullptr
        ? authoritiesObject->getProperty("appRuntimeStagingSmoke").getDynamicObject() : nullptr;
    if (! hasExactProperties(authorities,
                            { "portableFinalSeal", "appRuntimeStagingSmoke" })
        || portable == nullptr || smoke == nullptr
        || ! hasExactProperties(authoritiesObject->getProperty("portableFinalSeal"),
                                { "byteCount", "sha256", "sealId" })
        || ! validContentBinding(makeBoundObject({
            { "byteCount", portable->getProperty("byteCount") },
            { "sha256", portable->getProperty("sha256") },
        }))
        || ! validSha256(portable->getProperty("sealId").toString())
        || ! hasExactProperties(authoritiesObject->getProperty("appRuntimeStagingSmoke"),
                                { "byteCount", "sha256", "reportDigest", "sourceCommit",
                                  "sourceManifestDigest" })
        || ! validContentBinding(makeBoundObject({
            { "byteCount", smoke->getProperty("byteCount") },
            { "sha256", smoke->getProperty("sha256") },
        }))
        || ! validSha256(smoke->getProperty("reportDigest").toString())
        || smoke->getProperty("sourceCommit").toString().length() != 40
        || ! smoke->getProperty("sourceCommit").toString()
                .containsOnly("0123456789abcdef")
        || ! validSha256(smoke->getProperty("sourceManifestDigest").toString()))
        return Result::fail("PulseNet promotion receipt machine authorities are invalid");

    const auto quality = receiptObject->getProperty("finalQuality");
    const auto publisherTest = receiptObject->getProperty("oneUsePublisherTest");
    auto* qualityObject = quality.getDynamicObject();
    auto* publisherObject = publisherTest.getDynamicObject();
    const auto receiptProfileForQuality = receiptObject->getProperty("eventThresholdProfile");
    auto* profileForQuality = receiptProfileForQuality.getDynamicObject();
    auto* onsetProfile = profileForQuality != nullptr
        ? profileForQuality->getProperty("onset").getDynamicObject() : nullptr;
    auto* drumsProfile = profileForQuality != nullptr
        ? profileForQuality->getProperty("drumsLikelihood").getDynamicObject() : nullptr;
    double onsetThreshold = 0.0;
    double drumsThreshold = 0.0;
    double primaryTolerance = 0.0;
    if (qualityObject == nullptr || publisherObject == nullptr
        || onsetProfile == nullptr || drumsProfile == nullptr
        || ! hasExactProperties(quality, {
            "matchingScope", "fixedThresholdMatchingAlgorithm", "primaryToleranceMs",
            "onset", "drumsLikelihood"
        })
        || qualityObject->getProperty("matchingScope").toString() != "render_local"
        || qualityObject->getProperty("fixedThresholdMatchingAlgorithm").toString()
            != "render_local_maximum_cardinality_v1"
        || ! finiteJsonNumber(
            qualityObject->getProperty("primaryToleranceMs"), primaryTolerance)
        || primaryTolerance != 100.0
        || ! finiteJsonNumber(onsetProfile->getProperty("activationThreshold"), onsetThreshold)
        || ! finiteJsonNumber(drumsProfile->getProperty("activationThreshold"), drumsThreshold)
        || ! validFlattenedFinalQualityHead(
            qualityObject->getProperty("onset"), profileId, onsetThreshold)
        || ! validFlattenedFinalQualityHead(
            qualityObject->getProperty("drumsLikelihood"), profileId, drumsThreshold))
        return Result::fail("PulseNet promotion receipt final quality is invalid");
    for (const auto* name : {
            "logicalFinalSetId", "runId", "freezeId", "consumptionId", "reportDigest",
            "outcomeId"
        })
        if (! validSha256(publisherObject->getProperty(name).toString()))
            return Result::fail("PulseNet publisher-test one-use identity is invalid");
    if (! exactJsonInteger(publisherObject->getProperty("publisherTestTrackCount"))
        || static_cast<int64>(publisherObject->getProperty("publisherTestTrackCount")) != 151
        || ! exactBool(publisherObject->getProperty("allTracksEvaluatedExactlyOnce"), true)
        || ! exactBool(publisherObject->getProperty("retryAllowed"), false))
        return Result::fail("PulseNet publisher-test one-use authority is invalid");

    const auto appRuntime = receiptObject->getProperty("appRuntime");
    auto* appRuntimeObject = appRuntime.getDynamicObject();
    if (appRuntimeObject == nullptr
        || ! exactBool(appRuntimeObject->getProperty("certified"), true)
        || ! exactBool(appRuntimeObject->getProperty("integrationAttempted"), true)
        || appRuntimeObject->getProperty("buildConfiguration").toString() != "Release"
        || appRuntimeObject->getProperty("sourceCommit").toString()
            != smoke->getProperty("sourceCommit").toString()
        || appRuntimeObject->getProperty("sourceManifestDigest").toString()
            != smoke->getProperty("sourceManifestDigest").toString()
        || ! validReceiptRuntimePlatforms(appRuntimeObject->getProperty("platforms")))
        return Result::fail("PulseNet promotion receipt app-runtime authority is invalid");

    const auto local = receiptObject->getProperty("localExternalIntegration");
    auto* localObject = local.getDynamicObject();
    const auto publicDistribution = receiptObject->getProperty("publicDistribution");
    auto* publicObject = publicDistribution.getDynamicObject();
    if (! hasExactProperties(local, {
            "authorized", "scope", "trainingAuthorized", "trainingBlocked",
            "humanApprovalRequired", "humanVerificationRequired"
        })
        || ! exactBool(localObject->getProperty("authorized"), true)
        || localObject->getProperty("scope").toString()
            != "local_external_app_runtime_and_continuous_training"
        || ! exactBool(localObject->getProperty("trainingAuthorized"), true)
        || ! exactBool(localObject->getProperty("trainingBlocked"), false)
        || ! exactBool(localObject->getProperty("humanApprovalRequired"), false)
        || ! exactBool(localObject->getProperty("humanVerificationRequired"), false)
        || ! hasExactProperties(publicDistribution, {
            "authorized", "weightsRedistributionAllowed", "derivedLabelsDistributionAllowed",
            "datasetSourceFilesDistributionAllowed", "legalAuthorityClaimed"
        })
        || ! exactBool(publicObject->getProperty("authorized"), false)
        || ! exactBool(publicObject->getProperty("weightsRedistributionAllowed"), false)
        || ! exactBool(publicObject->getProperty("derivedLabelsDistributionAllowed"), false)
        || ! exactBool(
            publicObject->getProperty("datasetSourceFilesDistributionAllowed"), false)
        || ! exactBool(publicObject->getProperty("legalAuthorityClaimed"), false))
        return Result::fail("PulseNet promotion receipt local-only authorization is invalid");

    const auto rights = receiptObject->getProperty("rights");
    auto* rightsObject = rights.getDynamicObject();
    if (rightsObject == nullptr || ! sameJsonValue(rights, cardObject->getProperty("rights"))
        || rightsObject->getProperty("datasetLicenseId").toString() != "cc-by-4.0"
        || rightsObject->getProperty("datasetDoi").toString()
            != "10.5281/zenodo.4599666"
        || ! exactBool(rightsObject->getProperty("attributionRequired"), true)
        || ! exactBool(rightsObject->getProperty("localDataOnly"), true)
        || ! exactBool(rightsObject->getProperty("localLabelsOnly"), true)
        || ! exactBool(rightsObject->getProperty("localWeightsOnly"), true)
        || ! exactBool(rightsObject->getProperty("weightsRedistributionAllowed"), false)
        || ! exactBool(rightsObject->getProperty("derivedLabelsDistributionAllowed"), false)
        || ! exactBool(
            rightsObject->getProperty("publicModelRedistributionAuthorized"), false))
        return Result::fail("PulseNet promotion receipt rights authority is invalid");

    const auto cardProfile = cardObject->getProperty("eventThresholdProfile");
    const auto nativeProfile = nativeObject->getProperty("eventThresholdProfile");
    const auto receiptProfile = receiptObject->getProperty("eventThresholdProfile");
    if (cardObject->getProperty("schema").toString()
            != "strukture.pulsenet_v2.model_card.v1"
        || cardObject->getProperty("modelId").toString() != modelId
        || modelId != "strukture.pulsenet.realtime.v2"
        || cardObject->getProperty("modelVersion").toString() != modelVersion
        || cardObject->getProperty("thresholdProfileId").toString().toLowerCase()
            != profileId
        || cardObject->getProperty("nativeArtifactPath").toString()
            != "realtime_values.native.json"
        || cardObject->getProperty("nativeArtifactSha256").toString().toLowerCase()
            != nativeBinding.sha256
        || ! exactJsonInteger(cardObject->getProperty("nativeArtifactByteCount"))
        || static_cast<int64>(cardObject->getProperty("nativeArtifactByteCount"))
            != nativeBinding.byteCount
        || ! exactBool(cardObject->getProperty("promotionAuthorized"), false)
        || ! exactBool(cardObject->getProperty("promotionReady"), false)
        || ! exactBool(cardObject->getProperty("appIntegrationReady"), false)
        || ! exactBool(cardObject->getProperty("humanApprovalRequired"), false)
        || ! exactBool(cardObject->getProperty("humanVerificationRequired"), false)
        || nativeObject->getProperty("schema").toString()
            != "strukture.realtime.native_gru.v2"
        || nativeObject->getProperty("artifactFormat").toString() != "native_gru_json"
        || nativeObject->getProperty("featureSchemaVersion").toString()
            != "strukture.realtime.native_gru.v2"
        || ! exactJsonInteger(nativeObject->getProperty("inputDim"))
        || static_cast<int64>(nativeObject->getProperty("inputDim")) != 7
        || ! exactJsonInteger(nativeObject->getProperty("outputDim"))
        || static_cast<int64>(nativeObject->getProperty("outputDim")) != 10
        || nativeObject->hasProperty("outputCalibration")
        || nativeObject->getProperty("modelId").toString() != modelId
        || nativeObject->getProperty("modelVersion").toString() != modelVersion
        || ! cardProfile.isObject() || ! nativeProfile.isObject()
        || ! receiptProfile.isObject() || ! sameJsonValue(cardProfile, nativeProfile)
        || ! sameJsonValue(cardProfile, receiptProfile)
        || cardProfile.getDynamicObject()->getProperty("thresholdProfileId")
                .toString().toLowerCase() != profileId)
        return Result::fail(
            "PulseNet card/native/receipt identity or threshold profile mismatches");
    return Result::ok();
}

Result verifyInstalledDescriptorContent(const File& root, const var& descriptorValue)
{
    if (const auto result = validateDescriptorShape(descriptorValue, true); result.failed())
        return result;
    auto* descriptor = descriptorValue.getDynamicObject();
    const auto bundleId = descriptor->getProperty("bundleId").toString().toLowerCase();
    const auto receiptId = descriptor->getProperty("receiptId").toString().toLowerCase();
    const auto profileId = descriptor->getProperty("thresholdProfileId")
        .toString().toLowerCase();
    const auto modelId = descriptor->getProperty("modelId").toString();
    const auto modelVersion = descriptor->getProperty("modelVersion").toString();
    const auto relativeDirectory = descriptor->getProperty("relativeDirectory").toString();
    const auto bundlesRoot = root.getChildFile("bundles");
    const auto bundle = root.getChildFile(relativeDirectory);
    if (! bundlesRoot.isDirectory() || bundlesRoot.isSymbolicLink()
        || bundle.getParentDirectory() != bundlesRoot
        || ! bundle.isDirectory() || bundle.isSymbolicLink()
        || hasSymlinkFromRoot(root, bundle) || ! exactBundleInventory(bundle))
        return Result::fail(
            "PulseNet previous bundle is not the fixed regular three-file layout");

    InstalledArtifactBinding cardBinding;
    InstalledArtifactBinding nativeBinding;
    InstalledArtifactBinding receiptBinding;
    if (const auto result = parseInstalledArtifactBinding(
            descriptor->getProperty("modelCard"),
            relativeDirectory + "/model_card.json", cardBinding); result.failed())
        return result;
    if (const auto result = parseInstalledArtifactBinding(
            descriptor->getProperty("nativeArtifact"),
            relativeDirectory + "/realtime_values.native.json", nativeBinding);
        result.failed())
        return result;
    if (const auto result = parseInstalledArtifactBinding(
            descriptor->getProperty("promotionReceipt"),
            relativeDirectory + "/promotion_receipt.json", receiptBinding);
        result.failed())
        return result;

    const auto cardFile = bundle.getChildFile("model_card.json");
    const auto nativeFile = bundle.getChildFile("realtime_values.native.json");
    const auto receiptFile = bundle.getChildFile("promotion_receipt.json");
    for (const auto& file : std::initializer_list<File> { cardFile, nativeFile, receiptFile })
        if (! file.existsAsFile() || hasSymlinkFromRoot(root, file))
            return Result::fail(
                "PulseNet previous bundle contains a missing or symbolic-link artifact");

    MemoryBlock cardSnapshot;
    MemoryBlock nativeSnapshot;
    MemoryBlock receiptSnapshot;
    if (const auto result = readBoundedSnapshot(
            cardFile, kMaxPulseNetModelCardBytes, "previous PulseNet model card",
            cardSnapshot); result.failed())
        return result;
    if (const auto result = readBoundedSnapshot(
            nativeFile, kMaxPulseNetArtifactBytes, "previous PulseNet native artifact",
            nativeSnapshot); result.failed())
        return result;
    if (const auto result = readBoundedSnapshot(
            receiptFile, kMaxPulseNetPromotionReceiptBytes,
            "previous PulseNet promotion receipt", receiptSnapshot); result.failed())
        return result;
    if (const auto result = bindingMatchesSnapshot(
            cardBinding, cardSnapshot, "previous PulseNet model card"); result.failed())
        return result;
    if (const auto result = bindingMatchesSnapshot(
            nativeBinding, nativeSnapshot, "previous PulseNet native artifact");
        result.failed())
        return result;
    if (const auto result = bindingMatchesSnapshot(
            receiptBinding, receiptSnapshot, "previous PulseNet promotion receipt");
        result.failed())
        return result;

    const auto card = parseJsonSnapshot(cardSnapshot);
    const auto native = parseJsonSnapshot(nativeSnapshot);
    const auto receipt = parseJsonSnapshot(receiptSnapshot);
    auto* cardObject = card.getDynamicObject();
    auto* nativeObject = native.getDynamicObject();
    auto* receiptObject = receipt.getDynamicObject();
    if (cardObject == nullptr || nativeObject == nullptr || receiptObject == nullptr)
        return Result::fail("PulseNet previous bundle contains malformed JSON");
    const auto measuredReceiptId = receiptObject->getProperty("receiptId")
        .toString().trim().toLowerCase();
    const auto nativeProfile = nativeObject->getProperty("eventThresholdProfile");
    auto* nativeProfileObject = nativeProfile.getDynamicObject();
    auto* receiptArtifacts = receiptObject->getProperty("artifacts").getDynamicObject();
    if (! validSha256(measuredReceiptId) || measuredReceiptId != receiptId
        || canonicalDigestWithout(receipt, "receiptId") != measuredReceiptId
        || cardObject->getProperty("modelId").toString() != modelId
        || nativeObject->getProperty("modelId").toString() != modelId
        || receiptObject->getProperty("modelId").toString() != modelId
        || cardObject->getProperty("modelVersion").toString() != modelVersion
        || nativeObject->getProperty("modelVersion").toString() != modelVersion
        || receiptObject->getProperty("modelVersion").toString() != modelVersion
        || cardObject->getProperty("thresholdProfileId").toString().toLowerCase()
            != profileId
        || receiptObject->getProperty("thresholdProfileId").toString().toLowerCase()
            != profileId
        || nativeProfileObject == nullptr
        || nativeProfileObject->getProperty("thresholdProfileId").toString().toLowerCase()
            != profileId
        || cardObject->getProperty("nativeArtifactPath").toString()
            != "realtime_values.native.json"
        || cardObject->getProperty("nativeArtifactSha256").toString().toLowerCase()
            != nativeBinding.sha256
        || ! exactJsonInteger(cardObject->getProperty("nativeArtifactByteCount"))
        || static_cast<int64>(cardObject->getProperty("nativeArtifactByteCount"))
            != nativeBinding.byteCount
        || receiptArtifacts == nullptr
        || ! receiptArtifactMatches(receiptArtifacts->getProperty("modelCard"),
                                    "model_card.json", cardBinding)
        || ! receiptArtifactMatches(receiptArtifacts->getProperty("nativeArtifact"),
                                    "realtime_values.native.json", nativeBinding))
        return Result::fail(
            "PulseNet previous bundle identity or content bindings are invalid");
    if (const auto result = validateInstalledBundleSemantics(
            card, native, receipt, cardBinding, nativeBinding, modelId,
            modelVersion, profileId, receiptId); result.failed())
        return result;

    const auto bundleIdentity = makeBoundObject({
        { "schema", "strukture.pulsenet.local_bundle_identity.v1" },
        { "modelCard", makeBoundObject({
            { "byteCount", var(cardBinding.byteCount) },
            { "sha256", cardBinding.sha256 },
        }) },
        { "nativeArtifact", makeBoundObject({
            { "byteCount", var(nativeBinding.byteCount) },
            { "sha256", nativeBinding.sha256 },
        }) },
        { "promotionReceipt", makeBoundObject({
            { "byteCount", var(receiptBinding.byteCount) },
            { "sha256", receiptBinding.sha256 },
            { "receiptId", receiptId },
        }) },
    });
    if (canonicalDigest(bundleIdentity) != bundleId)
        return Result::fail("PulseNet previous bundleId is invalid");

    MemoryBlock cardAfter;
    MemoryBlock nativeAfter;
    MemoryBlock receiptAfter;
    if (readBoundedSnapshot(cardFile, kMaxPulseNetModelCardBytes,
                            "previous PulseNet model card", cardAfter).failed()
        || readBoundedSnapshot(nativeFile, kMaxPulseNetArtifactBytes,
                               "previous PulseNet native artifact", nativeAfter).failed()
        || readBoundedSnapshot(receiptFile, kMaxPulseNetPromotionReceiptBytes,
                               "previous PulseNet promotion receipt", receiptAfter).failed()
        || cardAfter != cardSnapshot || nativeAfter != nativeSnapshot
        || receiptAfter != receiptSnapshot
        || ! bundlesRoot.isDirectory() || bundlesRoot.isSymbolicLink()
        || bundle.getParentDirectory() != bundlesRoot
        || ! bundle.isDirectory() || bundle.isSymbolicLink()
        || ! exactBundleInventory(bundle) || hasSymlinkFromRoot(root, bundle)
        || hasSymlinkFromRoot(root, cardFile) || hasSymlinkFromRoot(root, nativeFile)
        || hasSymlinkFromRoot(root, receiptFile))
        return Result::fail("PulseNet previous bundle changed during verification");
    return Result::ok();
}

Array<var> namesToVarArray(const std::vector<String>& names)
{
    Array<var> out;
    for (const auto& name : names)
        out.add(name);
    return out;
}

#if defined(STRUKTURE_TEST_PULSENET_ARTIFACT)
std::function<void()> installedModelFinalRevalidationTestHook;

void runInstalledModelFinalRevalidationTestHook()
{
    auto hook = std::move(installedModelFinalRevalidationTestHook);
    installedModelFinalRevalidationTestHook = {};
    if (hook)
        hook();
}
#endif
} // namespace

#if defined(STRUKTURE_TEST_PULSENET_ARTIFACT)
void setInstalledModelFinalRevalidationTestHook(std::function<void()> hook)
{
    installedModelFinalRevalidationTestHook = std::move(hook);
}
#endif

void NativeRealtimeAudioAnalyzer::FeatureAccumulator::add(const FeatureAccumulator& other)
{
    sumSquares += other.sumSquares;
    lowSum += other.lowSum;
    midSum += other.midSum;
    highSum += other.highSum;
    derivativeSum += other.derivativeSum;
    peak = std::max(peak, other.peak);
    zeroCrossings += other.zeroCrossings;
    signalSamples += other.signalSamples;
    sampleCount += other.sampleCount;
    if (other.sampleRate > 0.0)
        sampleRate = other.sampleRate;
    for (size_t b = 0; b < spectrum.size(); ++b)
        spectrum[b] = std::max(spectrum[b], other.spectrum[b]);
    for (int i = 0; i < other.fluxCount; ++i)
        addFlux(other.fluxValues[static_cast<size_t>(i)]);
}

void NativeRealtimeAudioAnalyzer::FeatureAccumulator::addFlux(float value)
{
    if (fluxCount < kFluxSlots)
    {
        fluxValues[static_cast<size_t>(fluxCount++)] = value;
        return;
    }
    // Overflow: drop the oldest so the envelope stays in capture order.
    for (int i = 1; i < kFluxSlots; ++i)
        fluxValues[static_cast<size_t>(i - 1)] = fluxValues[static_cast<size_t>(i)];
    fluxValues[kFluxSlots - 1] = value;
}

void NativeRealtimeAudioAnalyzer::FeatureAccumulator::clear()
{
    *this = {};
}

NativeRealtimeAudioAnalyzer::NativeRealtimeAudioAnalyzer()
    : NativeRealtimeAudioAnalyzer(strukture::audio::createNativeSystemAudioCapture())
{
}

NativeRealtimeAudioAnalyzer::NativeRealtimeAudioAnalyzer(
    std::unique_ptr<strukture::audio::NativeSystemAudioCapture> systemAudioCapture)
    : nativeSystemAudioCapture(std::move(systemAudioCapture))
{
    if (nativeSystemAudioCapture == nullptr)
        nativeSystemAudioCapture = strukture::audio::createNativeSystemAudioCapture();
    fluxWindowTable.resize(kFluxFftSize);
    for (int i = 0; i < kFluxFftSize; ++i)
        fluxWindowTable[static_cast<size_t>(i)] = static_cast<float>(
            0.5 * (1.0 - std::cos(2.0 * MathConstants<double>::pi * static_cast<double>(i)
                                  / static_cast<double>(kFluxFftSize - 1))));
    fluxFillBuffer.resize(kFluxFftSize, 0.0f);
    fluxFftData.resize(static_cast<size_t>(kFluxFftSize) * 2, 0.0f);
    fluxPrevMagnitudes.resize(static_cast<size_t>(kFluxFftSize / 2) + 1, 0.0f);
}

NativeRealtimeAudioAnalyzer::~NativeRealtimeAudioAnalyzer()
{
    stop();
}

void NativeRealtimeAudioAnalyzer::setSnapshotEmitter(SnapshotEmitter cb)
{
    const ScopedLock lock(stateLock);
    emitter = std::move(cb);
}

void NativeRealtimeAudioAnalyzer::setInstalledPulseNetRoot(const File& root)
{
    jassert(! active.load(std::memory_order_acquire));
    installedPulseNetRoot = root;
}

void NativeRealtimeAudioAnalyzer::setBundledPulseNetModel(const File& artifact)
{
    jassert(! active.load(std::memory_order_acquire));
    bundledPulseNetModel = artifact;
}

File NativeRealtimeAudioAnalyzer::defaultBundledPulseNetModel()
{
    // where CMake copies it, the same place as Models/SectionNet: the bundle's Resources on macOS, next to the executable elsewhere
   #if JUCE_MAC
    return File::getSpecialLocation(File::currentApplicationFile)
        .getChildFile("Contents/Resources/Models/PulseNet/realtime_values.native.json");
   #else
    return File::getSpecialLocation(File::currentExecutableFile).getParentDirectory()
        .getChildFile("Models").getChildFile("PulseNet").getChildFile("realtime_values.native.json");
   #endif
}

File NativeRealtimeAudioAnalyzer::defaultInstalledPulseNetRoot()
{
    auto appData = File::getSpecialLocation(File::userApplicationDataDirectory);
#if JUCE_MAC
    // JUCE maps this special location to ~/Library on macOS, while the fleet
    // installer follows the platform convention under Application Support.
    appData = appData.getChildFile("Application Support");
#endif
    return appData.getChildFile("StruKture")
        .getChildFile("Models")
        .getChildFile("PulseNet");
}

var NativeRealtimeAudioAnalyzer::makeObj(std::initializer_list<std::pair<Identifier, var>> props)
{
    auto obj = new DynamicObject();
    for (const auto& prop : props)
        obj->setProperty(prop.first, prop.second);
    return var(obj);
}

var NativeRealtimeAudioAnalyzer::exactSampleClockFrameContract(double sampleRate,
                                                               bool includeFinalPartial)
{
    const auto integerSampleRate = std::isfinite(sampleRate)
        ? static_cast<int64>(std::llround(sampleRate))
        : int64 { 0 };
    return makeObj({
        { "schema", "strukture.audio.frame_contract.v1" },
        { "id", "exact_sample_clock_15hz_floor_v1" },
        { "sampleRate", var(integerSampleRate) },
        { "frameRateHz", 15 },
        { "boundaryRule", "start=floor(i*sampleRate/15), end=floor((i+1)*sampleRate/15)" },
        { "includeFinalPartial", includeFinalPartial },
        { "finalPartialRule", includeFinalPartial
            ? String("clip_end_to_total_samples")
            : String("omit_incomplete_frame") },
    });
}

uint64_t NativeRealtimeAudioAnalyzer::exactFrameQueueCapacityForTests() noexcept
{
    return kCompletedFrameQueueCapacity;
}

String NativeRealtimeAudioAnalyzer::routeTypeForDeviceName(const String& name)
{
    const auto lower = name.toLowerCase();
    if (lower.contains("blackhole") || lower.contains("loopback") ||
        lower.contains("soundflower") || lower.contains("wasapi") ||
        lower.contains("stereo mix"))
        return "system_loopback";
    return "hardware_input";
}

String NativeRealtimeAudioAnalyzer::loopbackHintForDeviceName(const String& name)
{
    const auto lower = name.toLowerCase();
    if (lower.contains("blackhole"))
        return "mac_loopback_blackhole";
    if (lower.contains("wasapi") || lower.contains("stereo mix"))
        return "windows_loopback";
    if (lower.contains("loopback"))
        return "mac_loopback_rogue_amoeba";
    if (lower.contains("soundflower"))
        return "mac_loopback_soundflower";
    return {};
}

var NativeRealtimeAudioAnalyzer::describeAudioInputDevice(const String& typeName, const String& deviceName)
{
    const auto routeType = routeTypeForDeviceName(deviceName);
    const auto loopbackHint = loopbackHintForDeviceName(deviceName);
    String userAction;
    if (routeType == "system_loopback")
        userAction = "Ready for system audio. Select this device, then start realtime analysis.";
    else
        userAction = "Hardware input only. Spotify/system audio needs BlackHole 2ch, Loopback, Soundflower, WASAPI loopback, or Stereo Mix.";

    return makeObj({
        { "type", typeName },
        { "name", deviceName },
        { "routeType", routeType },
        { "loopbackHint", loopbackHint },
        { "captureBackend", "juce_input" },
        { "endpointId", "" },
        { "nativeSystemAudio", false },
        { "isDefault", false },
        { "recommendedForSystemAudio", routeType == "system_loopback" },
        { "userAction", userAction },
    });
}

var NativeRealtimeAudioAnalyzer::describeNativeSystemAudioEndpoint(
    const strukture::audio::NativeSystemAudioEndpoint& endpoint,
    const String& backend)
{
    return makeObj({
        { "type", "Native System Audio" },
        { "name", String::fromUTF8(endpoint.name.c_str()) },
        { "routeType", "system_loopback" },
        { "loopbackHint", "native_system_audio" },
        { "captureBackend", backend },
        { "endpointId", String::fromUTF8(endpoint.id.c_str()) },
        { "nativeSystemAudio", true },
        { "isDefault", endpoint.isDefault },
        { "recommendedForSystemAudio", true },
        { "userAction", "Captures audio playing through this output directly; no virtual audio device is required." },
    });
}

var NativeRealtimeAudioAnalyzer::buildLoopbackStatus(const Array<var>& inputs)
{
    int systemLoopbackCount = 0;
    int nativeSystemAudioCount = 0;
    int legacyLoopbackCount = 0;
    int hardwareInputCount = 0;
    String recommendedType;
    String recommendedName;
    String recommendedHint;

    for (const auto& input : inputs)
    {
        auto* obj = input.getDynamicObject();
        if (obj == nullptr)
            continue;

        const bool nativeSystemAudio = static_cast<bool>(obj->getProperty("nativeSystemAudio"));
        const auto routeType = obj->getProperty("routeType").toString();
        if (nativeSystemAudio)
            ++nativeSystemAudioCount;
        else if (routeType == "system_loopback")
            ++legacyLoopbackCount;
        else
            ++hardwareInputCount;

        if (routeType != "system_loopback")
            continue;

        ++systemLoopbackCount;
        if (recommendedName.isEmpty())
        {
            recommendedType = obj->getProperty("type").toString();
            recommendedName = obj->getProperty("name").toString();
            recommendedHint = obj->getProperty("loopbackHint").toString();
        }
    }

    const int inputCount = hardwareInputCount + legacyLoopbackCount;
    const int sourceCount = inputCount + nativeSystemAudioCount;
    const bool available = systemLoopbackCount > 0;
    const bool hasInputs = inputCount > 0;
    const auto problem = available ? String()
        : (hasInputs ? String("no_system_loopback") : String("no_input_devices"));
    const auto macSetup = String("macOS 14.2+: select Native System Audio and grant the System Audio Recording prompt. BlackHole, Loopback, and Soundflower remain optional legacy inputs.");
    const auto windowsSetup = String("Windows: select a Native System Audio output captured with WASAPI. Stereo Mix remains an optional legacy input.");
    const auto message = available
        ? (String("System audio loopback ready: ") + recommendedName)
        : (hasInputs
            ? String("Audio inputs were found, but native system capture and legacy loopback are unavailable. Choose hardware input only for microphone analysis.")
            : String("No realtime audio sources were found. Check platform support and app audio permissions."));

    return makeObj({
        { "available", available },
        { "status", available ? "ready" : "setup_needed" },
        { "problem", problem },
        { "inputCount", inputCount },
        { "sourceCount", sourceCount },
        { "hasAnyInput", hasInputs },
        { "hardwareInputCount", hardwareInputCount },
        { "nativeSystemAudioCount", nativeSystemAudioCount },
        { "legacyLoopbackCount", legacyLoopbackCount },
        { "systemLoopbackCount", systemLoopbackCount },
        { "recommendedDeviceType", recommendedType },
        { "recommendedDeviceName", recommendedName },
        { "recommendedLoopbackHint", recommendedHint },
        { "spotifyReady", available },
        { "needsInputPermissionReview", ! hasInputs },
        { "canUseHardwareInput", hardwareInputCount > 0 },
        { "message", message },
        { "macSetup", macSetup },
        { "windowsSetup", windowsSetup },
    });
}

bool NativeRealtimeAudioAnalyzer::findSystemLoopbackInput(String& typeName, String& deviceName)
{
    OwnedArray<AudioIODeviceType> types;
    AudioDeviceManager manager;
    manager.createAudioDeviceTypes(types);

    for (auto* type : types)
    {
        if (type == nullptr)
            continue;

        type->scanForDevices();
        const auto inputs = type->getDeviceNames(true);
        for (const auto& name : inputs)
        {
            if (routeTypeForDeviceName(name) != "system_loopback")
                continue;

            typeName = type->getTypeName();
            deviceName = name;
            return true;
        }
    }

    return false;
}

var NativeRealtimeAudioAnalyzer::listDevices() const
{
    OwnedArray<AudioIODeviceType> types;
    AudioDeviceManager manager;
    manager.createAudioDeviceTypes(types);

    Array<var> outTypes;
    Array<var> outInputs;
    Array<var> nativeEndpoints;

    if (nativeSystemAudioCapture != nullptr)
    {
        const auto backend = String::fromUTF8(nativeSystemAudioCapture->backendId().c_str());
        for (const auto& endpoint : nativeSystemAudioCapture->listEndpoints())
        {
            const auto described = describeNativeSystemAudioEndpoint(endpoint, backend);
            nativeEndpoints.add(described);
            outInputs.add(described);
        }
    }
    for (auto* type : types)
    {
        if (type == nullptr)
            continue;

        type->scanForDevices();
        const auto inputs = type->getDeviceNames(true);
        Array<var> inputNames;
        for (const auto& name : inputs)
        {
            inputNames.add(name);
            outInputs.add(describeAudioInputDevice(type->getTypeName(), name));
        }

        outTypes.add(makeObj({
            { "type", type->getTypeName() },
            { "inputNames", inputNames },
        }));
    }

    return makeObj({
        { "ok", true },
        { "types", outTypes },
        { "inputs", outInputs },
        { "systemAudioEndpoints", nativeEndpoints },
        { "loopbackStatus", buildLoopbackStatus(outInputs) },
        { "loopbackGuidanceMac", "macOS 14.2+: select Native System Audio and grant System Audio Recording. Virtual loopback drivers are optional legacy sources." },
        { "loopbackGuidanceWindows", "Windows: select Native System Audio to capture the chosen output with WASAPI. Stereo Mix is optional legacy support." },
    });
}

File NativeRealtimeAudioAnalyzer::resolvePulseNetArtifact(const File& modelOrCardFile,
                                                           const var& parsedModelCard)
{
    if (modelOrCardFile == File{})
        return {};

    if (modelOrCardFile.isDirectory())
        return modelOrCardFile.getChildFile("realtime_values.native.json");

    if (! modelOrCardFile.getFileName().equalsIgnoreCase("model_card.json"))
        return modelOrCardFile;

    if (! parsedModelCard.isObject())
        return {};

    auto* obj = parsedModelCard.getDynamicObject();
    const String nativePath = obj != nullptr ? obj->getProperty("nativeArtifactPath").toString() : String();
    const String artifactPath = obj != nullptr ? obj->getProperty("artifactPath").toString() : String();
    const auto chosen = nativePath.isNotEmpty() ? nativePath : artifactPath;
    if (chosen.isEmpty())
        return {};

    if (File::isAbsolutePath(chosen))
        return File(chosen);
    return modelOrCardFile.getParentDirectory().getChildFile(chosen);
}

String NativeRealtimeAudioAnalyzer::isoNow()
{
    return Time::getCurrentTime().toISO8601(true);
}

String NativeRealtimeAudioAnalyzer::safeSessionId(String sessionId)
{
    sessionId = sessionId.trim();
    if (sessionId.isEmpty())
        sessionId = "capture_" + Time::getCurrentTime().formatted("%Y%m%d_%H%M%S");

    String out;
    for (auto ch : sessionId)
    {
        const auto c = static_cast<unsigned char>(ch);
        out << (std::isalnum(c) || ch == '-' || ch == '_' ? String::charToString(ch) : "_");
    }
    return out.substring(0, 96);
}

File NativeRealtimeAudioAnalyzer::defaultDatasetRoot()
{
    return File::getSpecialLocation(File::userDocumentsDirectory)
        .getChildFile("StruKtureTrainingCaptures");
}

void NativeRealtimeAudioAnalyzer::clearPulseNetModelState(const String& error)
{
    pulseNet = strukture::pulsenet::PulseNetNativeModel {};
    const ScopedLock lock(stateLock);
    snapshotState.modelLoaded = false;
    snapshotState.modelId = {};
    snapshotState.modelVersion = {};
    snapshotState.modelInputPath = {};
    snapshotState.modelInputSha256 = {};
    snapshotState.modelInputBytes = 0;
    snapshotState.modelArtifactPath = {};
    snapshotState.modelArtifactSha256 = {};
    snapshotState.modelArtifactBytes = 0;
    snapshotState.modelSelectionSource = "none";
    snapshotState.modelEventSource = "none";
    snapshotState.modelFrontEnd = false;
    snapshotState.bundleId = {};
    snapshotState.activationId = {};
    snapshotState.values = {};
    snapshotState.error = error;
}

Result NativeRealtimeAudioAnalyzer::loadPulseNetModel(const File& modelOrCardFile)
{
    const auto failClosed = [this] (const Result& failure)
    {
        clearPulseNetModelState(failure.getErrorMessage());
        return failure;
    };

    const bool isModelCard = modelOrCardFile.getFileName().equalsIgnoreCase("model_card.json");
    MemoryBlock modelInputSnapshot;
    var card;
    if (isModelCard)
    {
        if (const auto result = readBoundedSnapshot(modelOrCardFile,
                                                    kMaxPulseNetModelCardBytes,
                                                    "PulseNet model card",
                                                    modelInputSnapshot);
            result.failed())
            return failClosed(result);
        card = parseJsonSnapshot(modelInputSnapshot);
        auto* cardObject = card.getDynamicObject();
        if (cardObject == nullptr)
            return failClosed(Result::fail("PulseNet model card could not be parsed"));
        if (cardObject->getProperty("schema").toString() != "strukture.pulsenet_v2.model_card.v1")
            return failClosed(Result::fail("PulseNet model card schema mismatch"));
    }

    const auto artifact = resolvePulseNetArtifact(modelOrCardFile, card);
    if (artifact == File{})
        return failClosed(Result::fail("No PulseNet native artifact path was provided"));

    MemoryBlock artifactSnapshot;
    if (const auto result = readBoundedSnapshot(artifact,
                                                kMaxPulseNetArtifactBytes,
                                                "PulseNet native artifact",
                                                artifactSnapshot);
        result.failed())
        return failClosed(result);
    const auto artifactSha = SHA256(artifactSnapshot).toHexString().toLowerCase();
    if (! isModelCard)
        modelInputSnapshot = artifactSnapshot;
    const auto modelInputSha = SHA256(modelInputSnapshot).toHexString().toLowerCase();

    if (isModelCard)
    {
        auto* cardObject = card.getDynamicObject();
        const auto expectedSha = cardObject != nullptr
            ? cardObject->getProperty("nativeArtifactSha256").toString().trim().toLowerCase()
            : String();
        if (expectedSha.length() != 64 || expectedSha.containsOnly("0123456789abcdef") == false)
            return failClosed(Result::fail("PulseNet model card must provide a valid nativeArtifactSha256"));
        if (artifactSha != expectedSha)
            return failClosed(Result::fail("PulseNet native artifact SHA-256 does not match model card"));
    }

    auto parsedArtifact = parseJsonSnapshot(artifactSnapshot);
    strukture::pulsenet::PulseNetNativeModel candidate;
    auto result = candidate.loadFromJson(parsedArtifact);
    if (result.failed() || ! candidate.isLoaded())
        return failClosed(result.failed() ? result : Result::fail("PulseNet candidate did not reach loaded status"));
    if (isModelCard)
    {
        auto* cardObject = card.getDynamicObject();
        auto* artifactObject = parsedArtifact.getDynamicObject();
        const auto runtimeProfile = candidate.eventThresholdProfileToVar();
        const auto cardProfile = cardObject != nullptr
            ? cardObject->getProperty("eventThresholdProfile")
            : var {};
        const auto artifactProfile = artifactObject != nullptr
            ? artifactObject->getProperty("eventThresholdProfile")
            : var {};
        const auto declaresFrameV3 = [] (const var& profile)
        {
            auto* profileObject = profile.getDynamicObject();
            return profileObject != nullptr
                && (profileObject->getProperty("eventExtraction").toString()
                        == strukture::pulsenet::PulseNetNativeModel::kCausalFrameEventExtractionV3
                    || profileObject->getProperty("extractor").toString()
                        == strukture::pulsenet::PulseNetNativeModel::kCausalFrameEventExtractorV3);
        };
        const bool requiresFrameV3Binding = declaresFrameV3(runtimeProfile)
            || declaresFrameV3(cardProfile)
            || declaresFrameV3(artifactProfile);
        if (requiresFrameV3Binding)
        {
            if (! cardProfile.isObject()
                || ! artifactProfile.isObject()
                || ! sameJsonValue(cardProfile, artifactProfile))
                return failClosed(Result::fail(
                    "PulseNet causal-frame-v3 model-card threshold profile does not match the native artifact"));
        }
        const auto cardModelIdValue = cardObject->getProperty("modelId");
        const auto cardModelVersionValue = cardObject->getProperty("modelVersion");
        if (! cardModelIdValue.isString() || ! cardModelVersionValue.isString()
            || cardModelIdValue.toString().trim() != candidate.getModelId()
            || cardModelVersionValue.toString().trim() != candidate.getModelVersion())
            return failClosed(Result::fail("PulseNet model card identity does not match native artifact"));
    }

    pulseNet = std::move(candidate);
    {
        const ScopedLock lock(stateLock);
        snapshotState.modelLoaded = true;
        snapshotState.modelId = pulseNet.getModelId();
        snapshotState.modelVersion = pulseNet.getModelVersion();
        snapshotState.modelInputPath = modelOrCardFile.getFullPathName();
        snapshotState.modelInputSha256 = modelInputSha;
        snapshotState.modelInputBytes = static_cast<int64>(modelInputSnapshot.getSize());
        snapshotState.modelArtifactPath = artifact.getFullPathName();
        snapshotState.modelArtifactSha256 = artifactSha;
        snapshotState.modelArtifactBytes = static_cast<int64>(artifactSnapshot.getSize());
        snapshotState.error = {};
    }
    return Result::ok();
}

bool NativeRealtimeAudioAnalyzer::isPulseNetModelLoaded() const
{
    return pulseNet.isLoaded();
}

Result NativeRealtimeAudioAnalyzer::loadInstalledPulseNetModel()
{
    const auto failClosed = [this] (const String& message)
    {
        clearPulseNetModelState(message);
        return Result::fail(message);
    };

    const auto root = installedPulseNetRoot;
    if (root == File{})
        return Result::ok();
    if (! root.exists())
        return Result::ok();
    if (! root.isDirectory() || root.isSymbolicLink())
        return failClosed("PulseNet installed-model root is not a regular directory");

    const auto pointerFile = root.getChildFile("active_model.json");
    if (pointerFile.isSymbolicLink())
        return failClosed("PulseNet active_model.json must not be a symbolic link");
    if (! pointerFile.exists())
        return Result::ok();
    if (! pointerFile.existsAsFile())
        return failClosed("PulseNet active_model.json is not a regular file");

    MemoryBlock pointerSnapshot;
    if (const auto result = readBoundedSnapshot(pointerFile,
                                                kMaxPulseNetActiveDescriptorBytes,
                                                "PulseNet active-model pointer",
                                                pointerSnapshot);
        result.failed())
        return failClosed(result.getErrorMessage());
    const auto pointer = parseJsonSnapshot(pointerSnapshot);
    if (! hasExactProperties(pointer, {
            "schema", "generation", "activatedAt", "reason", "active", "previous",
            "activationId"
        }))
        return failClosed("PulseNet active_model.json has unexpected fields");
    auto* pointerObject = pointer.getDynamicObject();
    const auto activationIdValue = pointerObject->getProperty("activationId");
    const auto activationId = activationIdValue.toString();
    const auto pointerSchema = pointerObject->getProperty("schema").toString();
    const bool isLegacyPointer = pointerSchema == kLegacyActiveModelSchema;
    const bool isV2Pointer = pointerSchema == kActiveModelSchema;
    const auto generation = pointerObject->getProperty("generation");
    const auto reason = pointerObject->getProperty("reason").toString();
    const auto activatedAtValue = pointerObject->getProperty("activatedAt");
    const auto activatedAt = activatedAtValue.toString();
    if ((! isLegacyPointer && ! isV2Pointer)
        || ! exactJsonInteger(generation) || static_cast<int64>(generation) <= 0
        || ! activatedAtValue.isString() || activatedAt.isEmpty()
        || (reason != "activate" && reason != "rollback")
        || ! activationIdValue.isString() || activationId != activationId.toLowerCase()
        || ! validSha256(activationId)
        || canonicalDigestWithout(pointer, "activationId") != activationId)
        return failClosed("PulseNet active_model.json self-binding is invalid");

    const auto activeDescriptor = pointerObject->getProperty("active");
    const auto previousDescriptor = pointerObject->getProperty("previous");
    const bool hasPreviousDescriptor = ! previousDescriptor.isVoid()
        && ! previousDescriptor.isUndefined();
    bool activeDisabled = false;
    bool previousDisabled = false;
    if (isLegacyPointer)
    {
        if (const auto result = validateDescriptorShape(activeDescriptor, true); result.failed())
            return failClosed(result.getErrorMessage());
        if (hasPreviousDescriptor)
            if (const auto result = validateDescriptorShape(previousDescriptor, true);
                result.failed())
                return failClosed("PulseNet active_model.json previous descriptor is invalid: "
                                  + result.getErrorMessage());
    }
    else
    {
        activeDisabled = looksLikeDisabledModelState(activeDescriptor);
        if (activeDisabled)
        {
            if (const auto result = validateDisabledModelState(activeDescriptor);
                result.failed())
                return failClosed(result.getErrorMessage());
        }
        else if (const auto result = validateDescriptorShape(activeDescriptor, true);
                 result.failed())
            return failClosed(result.getErrorMessage());

        if (! hasPreviousDescriptor)
            return failClosed("PulseNet v2 active_model.json requires an explicit previous state");
        previousDisabled = looksLikeDisabledModelState(previousDescriptor);
        if (previousDisabled)
        {
            if (const auto result = validateDisabledModelState(previousDescriptor);
                result.failed())
                return failClosed("PulseNet active_model.json previous state is invalid: "
                                  + result.getErrorMessage());
        }
        else if (const auto result = validateDescriptorShape(previousDescriptor, true);
                 result.failed())
            return failClosed("PulseNet active_model.json previous descriptor is invalid: "
                              + result.getErrorMessage());

        if (reason == "activate" && activeDisabled)
            return failClosed("PulseNet activation cannot select the disabled model state");
    }
    if (hasPreviousDescriptor && activeDisabled == previousDisabled)
    {
        const auto identityProperty = activeDisabled ? Identifier("stateId")
                                                     : Identifier("bundleId");
        if (activeDescriptor.getDynamicObject()->getProperty(identityProperty).toString()
            == previousDescriptor.getDynamicObject()->getProperty(identityProperty).toString())
            return failClosed("PulseNet active and previous model states must differ");
    }

    if (hasPreviousDescriptor && ! previousDisabled)
        if (const auto result = verifyInstalledDescriptorContent(
                root, previousDescriptor); result.failed())
            return failClosed("PulseNet active_model.json previous bundle is invalid: "
                              + result.getErrorMessage());

    if (activeDisabled)
    {
        MemoryBlock pointerAfter;
        if (readBoundedSnapshot(pointerFile, kMaxPulseNetActiveDescriptorBytes,
                                "PulseNet active-model pointer", pointerAfter).failed()
            || pointerAfter != pointerSnapshot || pointerFile.isSymbolicLink())
            return failClosed("PulseNet disabled-model pointer changed while it was activated");
        clearPulseNetModelState();
        {
            const ScopedLock lock(stateLock);
            snapshotState.modelSelectionSource = "installed_disabled";
            snapshotState.activationId = activationId;
        }
        return Result::ok();
    }

    auto* descriptor = activeDescriptor.getDynamicObject();
    const auto bundleId = descriptor->getProperty("bundleId").toString().toLowerCase();
    const auto receiptId = descriptor->getProperty("receiptId").toString().toLowerCase();
    const auto profileId = descriptor->getProperty("thresholdProfileId").toString().toLowerCase();
    const auto modelId = descriptor->getProperty("modelId").toString();
    const auto modelVersion = descriptor->getProperty("modelVersion").toString();
    const auto relativeDirectory = descriptor->getProperty("relativeDirectory").toString();
    const auto bundle = root.getChildFile(relativeDirectory);
    const auto bundlesRoot = root.getChildFile("bundles");
    if (! bundlesRoot.isDirectory() || bundlesRoot.isSymbolicLink()
        || bundle.getParentDirectory() != bundlesRoot
        || ! bundle.isDirectory() || bundle.isSymbolicLink()
        || hasSymlinkFromRoot(root, bundle) || ! exactBundleInventory(bundle))
        return failClosed("PulseNet active bundle is not the fixed regular three-file layout");

    InstalledArtifactBinding cardBinding;
    InstalledArtifactBinding nativeBinding;
    InstalledArtifactBinding receiptBinding;
    if (const auto result = parseInstalledArtifactBinding(
            descriptor->getProperty("modelCard"), relativeDirectory + "/model_card.json",
            cardBinding); result.failed())
        return failClosed(result.getErrorMessage());
    if (const auto result = parseInstalledArtifactBinding(
            descriptor->getProperty("nativeArtifact"),
            relativeDirectory + "/realtime_values.native.json", nativeBinding);
        result.failed())
        return failClosed(result.getErrorMessage());
    if (const auto result = parseInstalledArtifactBinding(
            descriptor->getProperty("promotionReceipt"),
            relativeDirectory + "/promotion_receipt.json", receiptBinding);
        result.failed())
        return failClosed(result.getErrorMessage());

    const auto cardFile = bundle.getChildFile("model_card.json");
    const auto nativeFile = bundle.getChildFile("realtime_values.native.json");
    const auto receiptFile = bundle.getChildFile("promotion_receipt.json");
    for (const auto& file : std::initializer_list<File> { cardFile, nativeFile, receiptFile })
        if (! file.existsAsFile() || hasSymlinkFromRoot(root, file))
            return failClosed("PulseNet active bundle contains a missing or symbolic-link artifact");

    MemoryBlock cardSnapshot;
    MemoryBlock nativeSnapshot;
    MemoryBlock receiptSnapshot;
    if (const auto result = readBoundedSnapshot(cardFile, kMaxPulseNetModelCardBytes,
                                                "installed PulseNet model card",
                                                cardSnapshot); result.failed())
        return failClosed(result.getErrorMessage());
    if (const auto result = readBoundedSnapshot(nativeFile, kMaxPulseNetArtifactBytes,
                                                "installed PulseNet native artifact",
                                                nativeSnapshot); result.failed())
        return failClosed(result.getErrorMessage());
    if (const auto result = readBoundedSnapshot(receiptFile,
                                                kMaxPulseNetPromotionReceiptBytes,
                                                "installed PulseNet promotion receipt",
                                                receiptSnapshot); result.failed())
        return failClosed(result.getErrorMessage());
    if (const auto result = bindingMatchesSnapshot(cardBinding, cardSnapshot,
                                                   "installed PulseNet model card");
        result.failed())
        return failClosed(result.getErrorMessage());
    if (const auto result = bindingMatchesSnapshot(nativeBinding, nativeSnapshot,
                                                   "installed PulseNet native artifact");
        result.failed())
        return failClosed(result.getErrorMessage());
    if (const auto result = bindingMatchesSnapshot(receiptBinding, receiptSnapshot,
                                                   "installed PulseNet promotion receipt");
        result.failed())
        return failClosed(result.getErrorMessage());

    const auto card = parseJsonSnapshot(cardSnapshot);
    const auto native = parseJsonSnapshot(nativeSnapshot);
    const auto receipt = parseJsonSnapshot(receiptSnapshot);
    auto* cardObject = card.getDynamicObject();
    auto* nativeObject = native.getDynamicObject();
    auto* receiptObject = receipt.getDynamicObject();
    if (cardObject == nullptr || nativeObject == nullptr || receiptObject == nullptr)
        return failClosed("PulseNet installed bundle contains malformed JSON");
    if (const auto result = validateInstalledBundleSemantics(
            card, native, receipt, cardBinding, nativeBinding, modelId,
            modelVersion, profileId, receiptId); result.failed())
        return failClosed(result.getErrorMessage());
    if (! hasExactProperties(receipt, {
            "schema", "status", "localReleaseBundleSchema", "modelId", "modelVersion",
            "thresholdProfileId", "eventThresholdProfile", "artifacts",
            "artifactInventory", "artifactPreservation", "authorities", "finalQuality",
            "oneUsePublisherTest", "appRuntime", "rights", "localExternalIntegration",
            "publicDistribution", "promotionAuthorized", "promotionScope",
            "integrityBoundNotOriginSigned", "cryptographicAuthenticityClaimed",
            "localExternalIntegrationAuthorized", "trainingAuthorized", "trainingBlocked",
            "publicDistributionAuthorized", "weightsRedistributionAllowed",
            "derivedLabelsDistributionAllowed", "datasetSourceFilesDistributionAllowed",
            "appRuntimeCertified", "appIntegrationAttempted", "humanApprovalRequired",
            "humanVerificationRequired", "blockers", "receiptId"
        }))
        return failClosed("PulseNet promotion receipt has unexpected fields");
    const auto measuredReceiptId = receiptObject->getProperty("receiptId")
        .toString().trim().toLowerCase();
    if (! validSha256(measuredReceiptId) || measuredReceiptId != receiptId
        || canonicalDigestWithout(receipt, "receiptId") != measuredReceiptId
        || receiptObject->getProperty("schema").toString() != kPromotionReceiptSchema
        || receiptObject->getProperty("status").toString()
            != "local_external_integration_passed"
        || receiptObject->getProperty("localReleaseBundleSchema").toString()
            != "strukture.pulsenet.slakh_local_release_bundle.v1"
        || receiptObject->getProperty("modelId").toString() != modelId
        || receiptObject->getProperty("modelVersion").toString() != modelVersion
        || receiptObject->getProperty("thresholdProfileId").toString().toLowerCase()
            != profileId
        || receiptObject->getProperty("promotionScope").toString()
            != "local_external_integration_only"
        || ! exactBool(receiptObject->getProperty("promotionAuthorized"), true)
        || ! exactBool(
            receiptObject->getProperty("integrityBoundNotOriginSigned"), true)
        || ! exactBool(
            receiptObject->getProperty("cryptographicAuthenticityClaimed"), false)
        || ! exactBool(
            receiptObject->getProperty("localExternalIntegrationAuthorized"), true)
        || ! exactBool(receiptObject->getProperty("appRuntimeCertified"), true)
        || ! exactBool(receiptObject->getProperty("appIntegrationAttempted"), true)
        || ! exactBool(receiptObject->getProperty("trainingAuthorized"), true)
        || ! exactBool(receiptObject->getProperty("trainingBlocked"), false)
        || ! exactBool(receiptObject->getProperty("publicDistributionAuthorized"), false)
        || ! exactBool(receiptObject->getProperty("weightsRedistributionAllowed"), false)
        || ! exactBool(receiptObject->getProperty("derivedLabelsDistributionAllowed"), false)
        || ! exactBool(
            receiptObject->getProperty("datasetSourceFilesDistributionAllowed"), false)
        || ! exactBool(receiptObject->getProperty("humanApprovalRequired"), false)
        || ! exactBool(receiptObject->getProperty("humanVerificationRequired"), false))
        return failClosed("PulseNet promotion receipt identity or authority is invalid");
    auto* blockers = receiptObject->getProperty("blockers").getArray();
    if (blockers == nullptr || ! blockers->isEmpty())
        return failClosed("PulseNet promotion receipt contains blockers");
    auto* receiptArtifacts = receiptObject->getProperty("artifacts").getDynamicObject();
    if (receiptArtifacts == nullptr
        || ! hasExactProperties(receiptObject->getProperty("artifacts"),
                               { "modelCard", "nativeArtifact" })
        || ! receiptArtifactMatches(receiptArtifacts->getProperty("modelCard"),
                                    "model_card.json", cardBinding)
        || ! receiptArtifactMatches(receiptArtifacts->getProperty("nativeArtifact"),
                                    "realtime_values.native.json", nativeBinding))
        return failClosed("PulseNet promotion receipt artifact bindings are invalid");

    auto* inventory = receiptObject->getProperty("artifactInventory").getArray();
    if (inventory == nullptr || inventory->size() != 3
        || inventory->getReference(0).toString() != "model_card.json"
        || inventory->getReference(1).toString() != "realtime_values.native.json"
        || inventory->getReference(2).toString() != "promotion_receipt.json")
        return failClosed("PulseNet promotion receipt artifact inventory is invalid");

    const auto preservation = receiptObject->getProperty("artifactPreservation");
    auto* preservationObject = preservation.getDynamicObject();
    if (! hasExactProperties(preservation, {
            "modelCardByteIdentical", "nativeArtifactByteIdentical", "modelCardRewritten",
            "nativeArtifactRepackaged"
        })
        || ! exactBool(preservationObject->getProperty("modelCardByteIdentical"), true)
        || ! exactBool(preservationObject->getProperty("nativeArtifactByteIdentical"), true)
        || ! exactBool(preservationObject->getProperty("modelCardRewritten"), false)
        || ! exactBool(preservationObject->getProperty("nativeArtifactRepackaged"), false))
        return failClosed("PulseNet promotion receipt byte-preservation authority is invalid");

    const auto authorities = receiptObject->getProperty("authorities");
    auto* authoritiesObject = authorities.getDynamicObject();
    auto* portable = authoritiesObject != nullptr
        ? authoritiesObject->getProperty("portableFinalSeal").getDynamicObject() : nullptr;
    auto* smoke = authoritiesObject != nullptr
        ? authoritiesObject->getProperty("appRuntimeStagingSmoke").getDynamicObject() : nullptr;
    if (! hasExactProperties(authorities,
                            { "portableFinalSeal", "appRuntimeStagingSmoke" })
        || portable == nullptr || smoke == nullptr
        || ! hasExactProperties(authoritiesObject->getProperty("portableFinalSeal"),
                                { "byteCount", "sha256", "sealId" })
        || ! validContentBinding(makeObj({
            { "byteCount", portable->getProperty("byteCount") },
            { "sha256", portable->getProperty("sha256") },
        }))
        || ! validSha256(portable->getProperty("sealId").toString())
        || ! hasExactProperties(authoritiesObject->getProperty("appRuntimeStagingSmoke"),
                                { "byteCount", "sha256", "reportDigest", "sourceCommit",
                                  "sourceManifestDigest" })
        || ! validContentBinding(makeObj({
            { "byteCount", smoke->getProperty("byteCount") },
            { "sha256", smoke->getProperty("sha256") },
        }))
        || ! validSha256(smoke->getProperty("reportDigest").toString())
        || smoke->getProperty("sourceCommit").toString().length() != 40
        || ! smoke->getProperty("sourceCommit").toString()
                .containsOnly("0123456789abcdef")
        || ! validSha256(smoke->getProperty("sourceManifestDigest").toString()))
        return failClosed("PulseNet promotion receipt machine authorities are invalid");

    const auto quality = receiptObject->getProperty("finalQuality");
    const auto publisherTest = receiptObject->getProperty("oneUsePublisherTest");
    auto* qualityObject = quality.getDynamicObject();
    auto* publisherObject = publisherTest.getDynamicObject();
    const auto receiptProfileForQuality = receiptObject->getProperty("eventThresholdProfile");
    auto* profileForQuality = receiptProfileForQuality.getDynamicObject();
    auto* onsetProfile = profileForQuality != nullptr
        ? profileForQuality->getProperty("onset").getDynamicObject() : nullptr;
    auto* drumsProfile = profileForQuality != nullptr
        ? profileForQuality->getProperty("drumsLikelihood").getDynamicObject() : nullptr;
    double onsetThreshold = 0.0;
    double drumsThreshold = 0.0;
    double primaryTolerance = 0.0;
    if (qualityObject == nullptr || publisherObject == nullptr
        || onsetProfile == nullptr || drumsProfile == nullptr
        || ! hasExactProperties(quality, {
            "matchingScope", "fixedThresholdMatchingAlgorithm", "primaryToleranceMs",
            "onset", "drumsLikelihood"
        })
        || qualityObject->getProperty("matchingScope").toString() != "render_local"
        || qualityObject->getProperty("fixedThresholdMatchingAlgorithm").toString()
            != "render_local_maximum_cardinality_v1"
        || ! finiteJsonNumber(
            qualityObject->getProperty("primaryToleranceMs"), primaryTolerance)
        || primaryTolerance != 100.0
        || ! finiteJsonNumber(onsetProfile->getProperty("activationThreshold"), onsetThreshold)
        || ! finiteJsonNumber(drumsProfile->getProperty("activationThreshold"), drumsThreshold)
        || ! validFlattenedFinalQualityHead(
            qualityObject->getProperty("onset"), profileId, onsetThreshold)
        || ! validFlattenedFinalQualityHead(
            qualityObject->getProperty("drumsLikelihood"), profileId, drumsThreshold))
        return failClosed("PulseNet promotion receipt final quality is invalid");
    for (const auto* name : {
            "logicalFinalSetId", "runId", "freezeId", "consumptionId", "reportDigest",
            "outcomeId"
        })
        if (! validSha256(publisherObject->getProperty(name).toString()))
            return failClosed("PulseNet publisher-test one-use identity is invalid");
    if (! exactJsonInteger(publisherObject->getProperty("publisherTestTrackCount"))
        || static_cast<int64>(publisherObject->getProperty("publisherTestTrackCount")) != 151
        || ! exactBool(publisherObject->getProperty("allTracksEvaluatedExactlyOnce"), true)
        || ! exactBool(publisherObject->getProperty("retryAllowed"), false))
        return failClosed("PulseNet publisher-test one-use authority is invalid");

    const auto appRuntime = receiptObject->getProperty("appRuntime");
    auto* appRuntimeObject = appRuntime.getDynamicObject();
    if (appRuntimeObject == nullptr
        || ! exactBool(appRuntimeObject->getProperty("certified"), true)
        || ! exactBool(appRuntimeObject->getProperty("integrationAttempted"), true)
        || appRuntimeObject->getProperty("buildConfiguration").toString() != "Release"
        || appRuntimeObject->getProperty("sourceCommit").toString()
            != smoke->getProperty("sourceCommit").toString()
        || appRuntimeObject->getProperty("sourceManifestDigest").toString()
            != smoke->getProperty("sourceManifestDigest").toString()
        || ! validReceiptRuntimePlatforms(appRuntimeObject->getProperty("platforms")))
        return failClosed("PulseNet promotion receipt app-runtime authority is invalid");

    const auto local = receiptObject->getProperty("localExternalIntegration");
    auto* localObject = local.getDynamicObject();
    const auto publicDistribution = receiptObject->getProperty("publicDistribution");
    auto* publicObject = publicDistribution.getDynamicObject();
    if (! hasExactProperties(local, {
            "authorized", "scope", "trainingAuthorized", "trainingBlocked",
            "humanApprovalRequired", "humanVerificationRequired"
        })
        || ! exactBool(localObject->getProperty("authorized"), true)
        || localObject->getProperty("scope").toString()
            != "local_external_app_runtime_and_continuous_training"
        || ! exactBool(localObject->getProperty("trainingAuthorized"), true)
        || ! exactBool(localObject->getProperty("trainingBlocked"), false)
        || ! exactBool(localObject->getProperty("humanApprovalRequired"), false)
        || ! exactBool(localObject->getProperty("humanVerificationRequired"), false)
        || ! hasExactProperties(publicDistribution, {
            "authorized", "weightsRedistributionAllowed", "derivedLabelsDistributionAllowed",
            "datasetSourceFilesDistributionAllowed", "legalAuthorityClaimed"
        })
        || ! exactBool(publicObject->getProperty("authorized"), false)
        || ! exactBool(publicObject->getProperty("weightsRedistributionAllowed"), false)
        || ! exactBool(publicObject->getProperty("derivedLabelsDistributionAllowed"), false)
        || ! exactBool(
            publicObject->getProperty("datasetSourceFilesDistributionAllowed"), false)
        || ! exactBool(publicObject->getProperty("legalAuthorityClaimed"), false))
        return failClosed("PulseNet promotion receipt local-only authorization is invalid");

    const auto rights = receiptObject->getProperty("rights");
    auto* rightsObject = rights.getDynamicObject();
    if (rightsObject == nullptr || ! sameJsonValue(rights, cardObject->getProperty("rights"))
        || rightsObject->getProperty("datasetLicenseId").toString() != "cc-by-4.0"
        || rightsObject->getProperty("datasetDoi").toString()
            != "10.5281/zenodo.4599666"
        || ! exactBool(rightsObject->getProperty("attributionRequired"), true)
        || ! exactBool(rightsObject->getProperty("localDataOnly"), true)
        || ! exactBool(rightsObject->getProperty("localLabelsOnly"), true)
        || ! exactBool(rightsObject->getProperty("localWeightsOnly"), true)
        || ! exactBool(rightsObject->getProperty("weightsRedistributionAllowed"), false)
        || ! exactBool(rightsObject->getProperty("derivedLabelsDistributionAllowed"), false)
        || ! exactBool(
            rightsObject->getProperty("publicModelRedistributionAuthorized"), false))
        return failClosed("PulseNet promotion receipt rights authority is invalid");

    const auto cardProfile = cardObject->getProperty("eventThresholdProfile");
    const auto nativeProfile = nativeObject->getProperty("eventThresholdProfile");
    const auto receiptProfile = receiptObject->getProperty("eventThresholdProfile");
    if (cardObject->getProperty("schema").toString()
            != "strukture.pulsenet_v2.model_card.v1"
        || cardObject->getProperty("modelId").toString() != modelId
        || modelId != "strukture.pulsenet.realtime.v2"
        || cardObject->getProperty("modelVersion").toString() != modelVersion
        || cardObject->getProperty("thresholdProfileId").toString().toLowerCase()
            != profileId
        || cardObject->getProperty("nativeArtifactPath").toString()
            != "realtime_values.native.json"
        || cardObject->getProperty("nativeArtifactSha256").toString().toLowerCase()
            != nativeBinding.sha256
        || ! exactJsonInteger(cardObject->getProperty("nativeArtifactByteCount"))
        || static_cast<int64>(cardObject->getProperty("nativeArtifactByteCount"))
            != nativeBinding.byteCount
        || ! exactBool(cardObject->getProperty("promotionAuthorized"), false)
        || ! exactBool(cardObject->getProperty("promotionReady"), false)
        || ! exactBool(cardObject->getProperty("appIntegrationReady"), false)
        || ! exactBool(cardObject->getProperty("humanApprovalRequired"), false)
        || ! exactBool(cardObject->getProperty("humanVerificationRequired"), false)
        || nativeObject->getProperty("schema").toString()
            != "strukture.realtime.native_gru.v2"
        || nativeObject->getProperty("artifactFormat").toString() != "native_gru_json"
        || nativeObject->getProperty("featureSchemaVersion").toString()
            != "strukture.realtime.native_gru.v2"
        || ! exactJsonInteger(nativeObject->getProperty("inputDim"))
        || static_cast<int64>(nativeObject->getProperty("inputDim")) != 7
        || ! exactJsonInteger(nativeObject->getProperty("outputDim"))
        || static_cast<int64>(nativeObject->getProperty("outputDim")) != 10
        || nativeObject->hasProperty("outputCalibration")
        || nativeObject->getProperty("modelId").toString() != modelId
        || nativeObject->getProperty("modelVersion").toString() != modelVersion
        || ! cardProfile.isObject() || ! nativeProfile.isObject()
        || ! receiptProfile.isObject() || ! sameJsonValue(cardProfile, nativeProfile)
        || ! sameJsonValue(cardProfile, receiptProfile)
        || cardProfile.getDynamicObject()->getProperty("thresholdProfileId")
                .toString().toLowerCase() != profileId)
        return failClosed("PulseNet card/native/receipt identity or threshold profile mismatches");

    const auto bundleIdentity = makeObj({
        { "schema", "strukture.pulsenet.local_bundle_identity.v1" },
        { "modelCard", makeObj({
            { "byteCount", var(cardBinding.byteCount) },
            { "sha256", cardBinding.sha256 },
        }) },
        { "nativeArtifact", makeObj({
            { "byteCount", var(nativeBinding.byteCount) },
            { "sha256", nativeBinding.sha256 },
        }) },
        { "promotionReceipt", makeObj({
            { "byteCount", var(receiptBinding.byteCount) },
            { "sha256", receiptBinding.sha256 },
            { "receiptId", receiptId },
        }) },
    });
    if (canonicalDigest(bundleIdentity) != bundleId)
        return failClosed("PulseNet active descriptor bundleId is invalid");

    const auto loadResult = loadPulseNetModel(cardFile);
    if (loadResult.failed())
        return failClosed(loadResult.getErrorMessage());
    bool loadedBindingMismatch = false;
    {
        const ScopedLock lock(stateLock);
        loadedBindingMismatch = snapshotState.modelInputSha256 != cardBinding.sha256
            || snapshotState.modelInputBytes != cardBinding.byteCount
            || snapshotState.modelArtifactSha256 != nativeBinding.sha256
            || snapshotState.modelArtifactBytes != nativeBinding.byteCount;
        if (! loadedBindingMismatch)
        {
            snapshotState.modelSelectionSource = "installed_default";
            snapshotState.bundleId = bundleId;
            snapshotState.activationId = activationId;
        }
    }
    if (loadedBindingMismatch)
        return failClosed("PulseNet loaded bytes differ from active-model bindings");

#if defined(STRUKTURE_TEST_PULSENET_ARTIFACT)
    runInstalledModelFinalRevalidationTestHook();
#endif

    MemoryBlock pointerAfter;
    MemoryBlock cardAfter;
    MemoryBlock nativeAfter;
    MemoryBlock receiptAfter;
    if (readBoundedSnapshot(pointerFile, kMaxPulseNetActiveDescriptorBytes,
                            "PulseNet active-model pointer", pointerAfter).failed()
        || readBoundedSnapshot(cardFile, kMaxPulseNetModelCardBytes,
                               "installed PulseNet model card", cardAfter).failed()
        || readBoundedSnapshot(nativeFile, kMaxPulseNetArtifactBytes,
                               "installed PulseNet native artifact", nativeAfter).failed()
        || readBoundedSnapshot(receiptFile, kMaxPulseNetPromotionReceiptBytes,
                               "installed PulseNet promotion receipt", receiptAfter).failed()
        || pointerAfter != pointerSnapshot || cardAfter != cardSnapshot
        || nativeAfter != nativeSnapshot || receiptAfter != receiptSnapshot
        || pointerFile.isSymbolicLink()
        || ! bundlesRoot.isDirectory() || bundlesRoot.isSymbolicLink()
        || bundle.getParentDirectory() != bundlesRoot
        || ! bundle.isDirectory() || bundle.isSymbolicLink()
        || ! exactBundleInventory(bundle) || hasSymlinkFromRoot(root, bundle)
        || hasSymlinkFromRoot(root, cardFile)
        || hasSymlinkFromRoot(root, nativeFile) || hasSymlinkFromRoot(root, receiptFile))
        return failClosed("PulseNet installed bundle changed while it was being activated");
    return Result::ok();
}

var NativeRealtimeAudioAnalyzer::start(const var& options)
{
    stop();
    {
        const ScopedLock lock(stateLock);
        snapshotState = {};
    }
    {
        const ScopedLock lock(datasetLock);
        datasetCapture = {};
    }
    // Every session starts from an explicit no-model state. A caller must
    // provide and successfully validate a model path for this start; omitting
    // it must never retain identity or event decisions from a prior session.
    clearPulseNetModelState();

    String preferredDeviceName;
    String preferredTypeName;
    String modelPath;
    bool pulseNetOff = false;   // Settings > MODELS > PulseNet model OFF: no model at all, the DSP lanes (0.18.0)
    String captureSource = "system_loopback";
    String captureBackend;
    String endpointId;
    int requestedInputs = 1;
    bool captureToDataset = false;

    if (auto* obj = options.getDynamicObject())
    {
        preferredDeviceName = obj->getProperty("deviceName").toString();
        preferredTypeName = obj->getProperty("deviceType").toString();
        captureBackend = obj->getProperty("captureBackend").toString();
        endpointId = obj->getProperty("endpointId").toString();
        if (endpointId.isEmpty())
            endpointId = obj->getProperty("inputDeviceId").toString();
        captureSource = obj->getProperty("captureSource").toString();
        if (captureSource.isEmpty())
            captureSource = "system_loopback";
        modelPath = obj->getProperty("modelCardPath").toString();
        if (modelPath.isEmpty())
            modelPath = obj->getProperty("pulseNetModelPath").toString();
        if (modelPath.isEmpty())
            modelPath = obj->getProperty("nativeGruPath").toString();
        if (obj->hasProperty("inputChannels"))
            requestedInputs = jlimit(1, 32, static_cast<int>(obj->getProperty("inputChannels")));
        captureToDataset = static_cast<bool>(obj->getProperty("captureToDataset"))
            || static_cast<bool>(obj->getProperty("datasetCapture"));
        modelEventsExperimental = static_cast<bool>(obj->getProperty("experimentalModelEvents"));
        pulseNetOff = static_cast<bool>(obj->getProperty("pulseNetOff"));
    }

    if (captureToDataset && captureSource != "system_loopback")
    {
        const ScopedLock lock(stateLock);
        snapshotState.status = "dataset_capture_requires_loopback";
        snapshotState.error = "Dataset capture requires captureSource=system_loopback, so a hardware mic input is never recorded.";
        return makeObj({ { "ok", false }, { "error", snapshotState.error }, { "snapshot", snapshotToVar(snapshotState) } });
    }

    if (pulseNetOff)
    {
        // the project chose no model: neither an explicit path nor the installed or bundled one is
        // read, and the lanes come from the DSP heuristics exactly as before 0.17.48
        clearPulseNetModelState();
        const ScopedLock lock(stateLock);
        snapshotState.modelSelectionSource = "off_by_project";
    }
    else if (modelPath.isNotEmpty())
    {
        const auto modelResult = loadPulseNetModel(File(modelPath));
        if (modelResult.failed())
        {
            const ScopedLock lock(stateLock);
            snapshotState.active = false;
            snapshotState.status = "model_error";
            return makeObj({
                { "ok", false },
                { "error", modelResult.getErrorMessage() },
                { "snapshot", snapshotToVar(snapshotState) },
            });
        }
        const ScopedLock lock(stateLock);
        snapshotState.modelSelectionSource = "explicit_project_path";
        snapshotState.bundleId = {};
        snapshotState.activationId = {};
    }
    else
    {
        const auto modelResult = loadInstalledPulseNetModel();
        if (modelResult.failed())
        {
            const ScopedLock lock(stateLock);
            snapshotState.active = false;
            snapshotState.status = "model_error";
            return makeObj({
                { "ok", false },
                { "error", modelResult.getErrorMessage() },
                { "snapshot", snapshotToVar(snapshotState) },
            });
        }
        if (! pulseNet.isLoaded() && bundledPulseNetModel.existsAsFile())
        {
            // no project model and no installed bundle: the model shipped with the app. A broken copy
            // fails the start like any other model error rather than silently degrading to the heuristics.
            const auto bundledResult = loadPulseNetModel(bundledPulseNetModel);
            if (bundledResult.failed())
            {
                const ScopedLock lock(stateLock);
                snapshotState.active = false;
                snapshotState.status = "model_error";
                return makeObj({
                    { "ok", false },
                    { "error", "bundled PulseNet model: " + bundledResult.getErrorMessage() },
                    { "snapshot", snapshotToVar(snapshotState) },
                });
            }
            const ScopedLock lock(stateLock);
            snapshotState.modelSelectionSource = "bundled_default";
            snapshotState.bundleId = {};
            snapshotState.activationId = {};
        }
    }

    const bool systemAudioRequested = captureSource == "system_loopback";
    const bool explicitLegacyLoopback = captureBackend == "juce_input"
        || captureBackend == "legacy_loopback"
        || captureBackend == "legacy_virtual_input";
    const bool implicitLegacyLoopback = systemAudioRequested
        && captureBackend.isEmpty()
        && endpointId.isEmpty()
        && preferredDeviceName.isNotEmpty()
        && routeTypeForDeviceName(preferredDeviceName) == "system_loopback";
    const bool useNativeSystemAudio = systemAudioRequested
        && ! explicitLegacyLoopback
        && ! implicitLegacyLoopback;

    if (captureToDataset && ! useNativeSystemAudio)
    {
        const ScopedLock lock(stateLock);
        snapshotState.status = "dataset_capture_requires_native_system_audio";
        snapshotState.error = "Dataset capture requires a native system-audio endpoint; legacy name-matched inputs are never recorded.";
        return makeObj({ { "ok", false }, { "error", snapshotState.error }, { "snapshot", snapshotToVar(snapshotState) } });
    }

    if (useNativeSystemAudio)
    {
        if (nativeSystemAudioCapture == nullptr)
        {
            const ScopedLock lock(stateLock);
            snapshotState.active = false;
            snapshotState.status = "system_audio_unavailable";
            snapshotState.error = "Native system-audio capture backend is unavailable.";
            return makeObj({ { "ok", false }, { "error", snapshotState.error }, { "snapshot", snapshotToVar(snapshotState) } });
        }

        const auto nativeBackend = String::fromUTF8(nativeSystemAudioCapture->backendId().c_str());
        if (captureBackend.isNotEmpty() && captureBackend != "native_system_audio"
            && captureBackend != nativeBackend)
        {
            const ScopedLock lock(stateLock);
            snapshotState.active = false;
            snapshotState.status = "system_audio_backend_unavailable";
            snapshotState.captureBackend = nativeBackend;
            snapshotState.error = "Requested system-audio backend is unavailable on this platform: " + captureBackend;
            return makeObj({ { "ok", false }, { "error", snapshotState.error }, { "snapshot", snapshotToVar(snapshotState) } });
        }

        const auto openResult = nativeSystemAudioCapture->open(
            endpointId.toStdString(),
            &NativeRealtimeAudioAnalyzer::nativeSystemAudioCallback,
            this);
        if (! openResult.ok)
        {
            const auto info = nativeSystemAudioCapture->streamInfo();
            nativeSystemAudioCapture->stop();
            const ScopedLock lock(stateLock);
            snapshotState.active = false;
            snapshotState.nativeSystemAudio = true;
            snapshotState.routeType = "system_loopback";
            snapshotState.captureBackend = nativeBackend;
            snapshotState.endpointId = endpointId;
            snapshotState.permission = String::fromUTF8(info.permission.c_str());
            snapshotState.status = "system_audio_error";
            snapshotState.error = String::fromUTF8(openResult.error.c_str());
            return makeObj({ { "ok", false }, { "error", snapshotState.error }, { "snapshot", snapshotToVar(snapshotState) } });
        }

        const auto info = nativeSystemAudioCapture->streamInfo();
        if (info.sampleRate <= 1000.0 || info.channels <= 0)
        {
            nativeSystemAudioCapture->stop();
            const ScopedLock lock(stateLock);
            snapshotState.active = false;
            snapshotState.status = "system_audio_error";
            snapshotState.error = "Native system-audio backend returned an invalid stream format.";
            return makeObj({ { "ok", false }, { "error", snapshotState.error }, { "snapshot", snapshotToVar(snapshotState) } });
        }

        resetCaptureProcessingState(info.blockSize, info.sampleRate);
        {
            const ScopedLock lock(stateLock);
            snapshotState.deviceName = String::fromUTF8(info.endpointName.c_str());
            snapshotState.deviceType = "Native System Audio";
            snapshotState.routeType = "system_loopback";
            snapshotState.captureBackend = String::fromUTF8(info.backend.c_str());
            snapshotState.endpointId = String::fromUTF8(info.endpointId.c_str());
            snapshotState.permission = String::fromUTF8(info.permission.c_str());
            snapshotState.sampleRate = info.sampleRate;
            snapshotState.latencyMs = info.latencyMs;
            snapshotState.blockSize = info.blockSize;
            snapshotState.inputChannels = info.channels;
            snapshotState.nativeSystemAudio = true;
            snapshotState.status = "starting";
            snapshotState.error = {};
            snapshotState.active = false;
            snapshotState.framesProcessed = 0;
            if (pulseNet.isLoaded())
                pulseNet.reset();
        }

        if (captureToDataset)
        {
            Snapshot deviceSnapshot;
            {
                const ScopedLock lock(stateLock);
                deviceSnapshot = snapshotState;
            }
            const auto captureResult = beginDatasetCapture(options, deviceSnapshot);
            if (captureResult.failed())
            {
                nativeSystemAudioCapture->stop();
                const ScopedLock lock(stateLock);
                snapshotState.status = "dataset_capture_error";
                snapshotState.error = captureResult.getErrorMessage();
                syncDatasetSnapshotFields();
                return makeObj({ { "ok", false }, { "error", snapshotState.error }, { "snapshot", snapshotToVar(snapshotState) } });
            }
        }

        usingNativeSystemAudio.store(true, std::memory_order_release);
        active.store(true, std::memory_order_release);
        const auto startResult = nativeSystemAudioCapture->start();
        if (! startResult.ok)
        {
            const auto failureInfo = nativeSystemAudioCapture->streamInfo();
            active.store(false, std::memory_order_release);
            nativeSystemAudioCapture->stop();
            usingNativeSystemAudio.store(false, std::memory_order_release);
            finishDatasetCapture();
            const ScopedLock lock(stateLock);
            snapshotState.active = false;
            snapshotState.status = "system_audio_error";
            snapshotState.error = String::fromUTF8(startResult.error.c_str());
            snapshotState.captureBackend = String::fromUTF8(failureInfo.backend.c_str());
            snapshotState.endpointId = String::fromUTF8(failureInfo.endpointId.c_str());
            snapshotState.deviceName = String::fromUTF8(failureInfo.endpointName.c_str());
            snapshotState.permission = String::fromUTF8(failureInfo.permission.c_str());
            return makeObj({ { "ok", false }, { "error", snapshotState.error }, { "snapshot", snapshotToVar(snapshotState) } });
        }

        refreshNativeStreamInfo();
        startTimerHz(15);
        return makeObj({ { "ok", true }, { "snapshot", snapshot() } });
    }

    if (systemAudioRequested)
    {
        if (preferredDeviceName.isEmpty())
            findSystemLoopbackInput(preferredTypeName, preferredDeviceName);

        if (preferredDeviceName.isEmpty() || routeTypeForDeviceName(preferredDeviceName) != "system_loopback")
        {
            const auto devices = listDevices();
            var loopbackStatus;
            String startError = "Legacy system loopback was requested, but no virtual loopback input is selected.";
            if (auto* obj = devices.getDynamicObject())
            {
                loopbackStatus = obj->getProperty("loopbackStatus");
                if (auto* statusObj = loopbackStatus.getDynamicObject())
                {
                    const auto message = statusObj->getProperty("message").toString();
                    if (message.isNotEmpty())
                        startError = message;
                }
            }

            const ScopedLock lock(stateLock);
            snapshotState.active = false;
            snapshotState.status = "loopback_missing";
            snapshotState.error = startError;
            return makeObj({
                { "ok", false },
                { "error", snapshotState.error },
                { "loopbackStatus", loopbackStatus },
                { "snapshot", snapshotToVar(snapshotState) },
            });
        }
    }

    if (preferredTypeName.isNotEmpty())
        deviceManager.setCurrentAudioDeviceType(preferredTypeName, true);

    AudioDeviceManager::AudioDeviceSetup setup;
    if (preferredDeviceName.isNotEmpty())
        setup.inputDeviceName = preferredDeviceName;
    setup.useDefaultInputChannels = true;
    setup.useDefaultOutputChannels = false;

    const auto error = deviceManager.initialise(requestedInputs, 0, nullptr, true, {}, &setup);
    if (error.isNotEmpty())
    {
        const ScopedLock lock(stateLock);
        snapshotState.active = false;
        snapshotState.status = "error";
        snapshotState.error = error;
        return makeObj({
            { "ok", false },
            { "error", error },
            { "snapshot", snapshotToVar(snapshotState) },
        });
    }

    if (auto* device = deviceManager.getCurrentAudioDevice())
    {
        const ScopedLock lock(stateLock);
        snapshotState.deviceName = device->getName();
        snapshotState.deviceType = device->getTypeName();
        snapshotState.routeType = routeTypeForDeviceName(snapshotState.deviceName);
        snapshotState.captureBackend = "juce_input";
        snapshotState.endpointId = {};
        snapshotState.permission = "system_managed";
        snapshotState.nativeSystemAudio = false;
        snapshotState.sampleRate = device->getCurrentSampleRate();
        snapshotState.latencyMs = snapshotState.sampleRate > 0.0
            ? 1000.0 * static_cast<double>(device->getCurrentBufferSizeSamples()) / snapshotState.sampleRate
            : 0.0;
        snapshotState.blockSize = device->getCurrentBufferSizeSamples();
        snapshotState.inputChannels = device->getActiveInputChannels().countNumberOfSetBits();
        snapshotState.status = "running";
        snapshotState.error = {};
        snapshotState.active = true;
        snapshotState.framesProcessed = 0;
        if (pulseNet.isLoaded())
            pulseNet.reset();
    }

    auto* currentDevice = deviceManager.getCurrentAudioDevice();
    resetCaptureProcessingState(currentDevice != nullptr ? currentDevice->getCurrentBufferSizeSamples() : 0,
                                currentDevice != nullptr ? currentDevice->getCurrentSampleRate() : 0.0);

    if (captureToDataset)
    {
        Snapshot deviceSnapshot;
        {
            const ScopedLock lock(stateLock);
            deviceSnapshot = snapshotState;
        }
        const auto captureResult = beginDatasetCapture(options, deviceSnapshot);
        if (captureResult.failed())
        {
            deviceManager.closeAudioDevice();
            const ScopedLock lock(stateLock);
            snapshotState.active = false;
            snapshotState.status = "dataset_capture_error";
            snapshotState.error = captureResult.getErrorMessage();
            syncDatasetSnapshotFields();
            return makeObj({ { "ok", false }, { "error", snapshotState.error }, { "snapshot", snapshotToVar(snapshotState) } });
        }
    }

    usingNativeSystemAudio.store(false, std::memory_order_release);
    active.store(true, std::memory_order_release);
    deviceManager.addAudioCallback(this);
    startTimerHz(15);

    return makeObj({
        { "ok", true },
        { "snapshot", snapshot() },
    });
}

var NativeRealtimeAudioAnalyzer::stop()
{
    stopTimer();
    active.store(false, std::memory_order_release);
    if (usingNativeSystemAudio.exchange(false, std::memory_order_acq_rel))
    {
        if (nativeSystemAudioCapture != nullptr)
            nativeSystemAudioCapture->stop();
    }
    else
    {
        deviceManager.removeAudioCallback(this);
    }
    deviceManager.closeAudioDevice();

    // Every callback is synchronously stopped now. Consume all exact complete
    // frames, then flush the one allowed final partial frame.
    drainCompletedFrames();
    flushExactFinalPartial();
    finishDatasetCapture();

    {
        const ScopedLock lock(stateLock);
        snapshotState.active = false;
        snapshotState.status = "stopped";
    }

    return makeObj({ { "ok", true }, { "snapshot", snapshot() } });
}

var NativeRealtimeAudioAnalyzer::snapshot() const
{
    const ScopedLock lock(stateLock);
    return snapshotToVar(snapshotState);
}

var NativeRealtimeAudioAnalyzer::processTestFrame(const std::vector<float>& monoSamples, double sampleRate)
{
    return processTestBlocks({ monoSamples }, sampleRate);
}

var NativeRealtimeAudioAnalyzer::processTestBlocks(const std::vector<std::vector<float>>& blocks,
                                                   double sampleRate)
{
    // Drives the same accumulate-then-consume path the audio callback and
    // timer use, without needing a live device.
    FeatureAccumulator accum;
    accum.sampleRate = sampleRate;
    for (const auto& block : blocks)
    {
        accumulateFromMono(block.data(), block.size(), accum);
        framesProcessedTotal.fetch_add(static_cast<int64_t>(block.size()), std::memory_order_relaxed);
    }
    if (accum.sampleCount > 0)
    {
        auto frame = frameFromAccumulator(accum);
        {
            const ScopedLock lock(stateLock);
            frame.analysisFrameIndex = snapshotState.analysisFrameIndex + 1;
            frame.startSample = snapshotState.analysisFrameIndex >= 0
                ? snapshotState.analysisFrameStartSample + snapshotState.analysisFrameNumSamples
                : 0;
        }
        applyFeatureFrame(frame);
    }
    return snapshot();
}

var NativeRealtimeAudioAnalyzer::processTestCapturedChannels(const std::vector<std::vector<float>>& channels,
                                                             double sampleRate)
{
    if (channels.empty() || channels.front().empty())
        return snapshot();
    const int numSamples = static_cast<int>(channels.front().size());
    if (! testCapturePrepared)
    {
        resetCaptureProcessingState(numSamples, sampleRate);
        testCapturePrepared = true;
    }
    std::vector<const float*> pointers;
    pointers.reserve(channels.size());
    for (const auto& channel : channels)
        pointers.push_back(channel.data());
    active.store(true, std::memory_order_release);
    processCapturedBlock(pointers.data(), static_cast<int>(pointers.size()), numSamples, sampleRate);
    active.store(false, std::memory_order_release);
    drainCompletedFrames();
    return snapshot();
}

var NativeRealtimeAudioAnalyzer::processTestExactSampleClockBlocks(
    const std::vector<std::vector<float>>& blocks,
    double sampleRate,
    bool includeFinalPartial)
{
    size_t largestBlock = 0;
    for (const auto& block : blocks)
        largestBlock = std::max(largestBlock, block.size());
    resetCaptureProcessingState(static_cast<int>(std::min<size_t>(
                                    largestBlock,
                                    static_cast<size_t>(std::numeric_limits<int>::max()))),
                                sampleRate);
    Array<var> rows;
    const auto append = [&] (const CompletedFeatureFrame& completed)
    {
        const auto frame = frameFromCompleted(completed);
        applyFeatureFrame(frame);
        writeDatasetFeatureRecord(frame);
        Array<var> features;
        for (const auto value : frame.features)
            features.add(value);
        features.add(frame.spectralFlux);
        const auto currentSnapshot = snapshot();
        rows.add(makeObj({
            { "schema", "strukture.realtime.exact_feature_frame.v1" },
            { "windowIndex", jsonInt64(frame.analysisFrameIndex) },
            { "analysisFrameIndex", jsonInt64(frame.analysisFrameIndex) },
            { "startSample", jsonInt64(frame.startSample) },
            { "numSamples", jsonInt64(frame.numSamples) },
            { "sampleRate", var(static_cast<int64>(std::llround(frame.sampleRate))) },
            { "frameContract", exactSampleClockFrameContract(frame.sampleRate, includeFinalPartial) },
            { "features", var(features) },
            { "signalRatio", frame.signalRatio },
            { "discontinuityBeforeFrame", frame.discontinuityBeforeFrame },
            { "snapshot", currentSnapshot },
        }));
        emitCurrentSnapshot();
    };

    CompletedFeatureFrame completed;
    // Offline tools feed bounded, irregular callback-sized blocks through the
    // production accumulator. Drain after every input block so an arbitrarily
    // long WAV cannot fill the realtime SPSC queue merely because the tool is
    // faster than a 15 Hz message timer. A single oversized callback can still
    // overflow the bounded queue, preserving the true realtime failure path.
    for (const auto& block : blocks)
    {
        accumulateExactSampleClock(block.data(), block.size(), sampleRate);
        framesProcessedTotal.fetch_add(
            static_cast<int64_t>(block.size()), std::memory_order_relaxed);
        while (dequeueCompletedFrame(completed))
            append(completed);
    }
    if (includeFinalPartial && exactFrameAccumulator.sampleCount > 0)
    {
        CompletedFeatureFrame finalPartial;
        finalPartial.accumulator = exactFrameAccumulator;
        finalPartial.analysisFrameIndex = exactNextAnalysisFrameIndex++;
        finalPartial.startSample = exactStreamSampleOffset
            + (exactRateFrameIndex * exactFrameSampleRate) / 15;
        finalPartial.discontinuityBeforeFrame =
            exactDiscontinuityPending.exchange(false, std::memory_order_acq_rel);
        append(finalPartial);
        exactFrameAccumulator.clear();
    }
    return makeObj({
        { "frameContractId", "exact_sample_clock_15hz_floor_v1" },
        { "frameContract", exactSampleClockFrameContract(sampleRate, includeFinalPartial) },
        { "includeFinalPartial", includeFinalPartial },
        { "frames", var(rows) },
    });
}

void NativeRealtimeAudioAnalyzer::resetCaptureProcessingState(int blockSize, double sampleRate)
{
    // No callback is registered while this runs.
    featureState = {};
    for (auto& dec : ltcDecoders) dec.reset(0.0);
    framesProcessedTotal.store(0, std::memory_order_relaxed);
    exactFrameAccumulator.clear();
    const auto roundedRate = std::llround(sampleRate);
    exactFrameSampleRate = std::isfinite(sampleRate)
            && roundedRate >= 15
            && std::abs(sampleRate - static_cast<double>(roundedRate)) <= 1.0e-9
        ? roundedRate
        : 0;
    exactRateFrameIndex = 0;
    exactNextAnalysisFrameIndex = 0;
    exactSamplesSeen = 0;
    exactStreamSampleOffset = 0;
    completedFrameRead.store(0, std::memory_order_relaxed);
    completedFrameWrite.store(0, std::memory_order_relaxed);
    exactDiscontinuityPending.store(false, std::memory_order_relaxed);
    queueOverflowDroppedFramesTotal.store(0, std::memory_order_relaxed);
    fluxFillCount = 0;
    fluxHasPrev = false;
    std::fill(fluxPrevMagnitudes.begin(), fluxPrevMagnitudes.end(), 0.0f);
    fluxHistoryCount = 0;
    fluxHistoryHead = 0;
    smoothedBpm = 0.0;
    trackedTempoConfidence = 0.0;
    datasetWavSamplesTotal.store(0, std::memory_order_relaxed);
    datasetDroppedFramesTotal.store(0, std::memory_order_relaxed);
    deviceRate.store(sampleRate, std::memory_order_relaxed);
    mixFeatureTap.reset(sampleRate);
    monoScratch.assign(static_cast<size_t>(std::max(8192, std::max(64, blockSize) * 4)), 0.0f);
    pulseNet.reset();
    const auto streamGeneration = analysisStreamGenerationCounter.fetch_add(
        1, std::memory_order_relaxed) + 1;
    {
        const ScopedLock lock(stateLock);
        snapshotState.analysisStreamGeneration = streamGeneration;
        snapshotState.analysisFrameIndex = -1;
        snapshotState.analysisFrameStartSample = 0;
        snapshotState.analysisFrameNumSamples = 0;
        snapshotState.onsetEventCount = 0;
        snapshotState.drumsEventCount = 0;
        snapshotState.analysisDiscontinuityCount = 0;
        snapshotState.sequentialStateResetCount = 0;
        snapshotState.discontinuityBeforeFrame = false;
        snapshotState.values = {};
        snapshotState.modelLoaded = pulseNet.isLoaded();
    }
}

void NativeRealtimeAudioAnalyzer::nativeSystemAudioCallback(void* context,
                                                            const float* const* inputChannelData,
                                                            int numInputChannels,
                                                            int numSamples,
                                                            double sampleRate)
{
    if (context == nullptr)
        return;
    static_cast<NativeRealtimeAudioAnalyzer*>(context)->processCapturedBlock(
        inputChannelData, numInputChannels, numSamples, sampleRate);
}

void NativeRealtimeAudioAnalyzer::processCapturedBlock(const float* const* inputChannelData,
                                                       int numInputChannels,
                                                       int numSamples,
                                                       double sampleRate)
{
    if (! active.load(std::memory_order_acquire) || numSamples <= 0)
        return;

    const int capacity = static_cast<int>(monoScratch.size());
    if (capacity <= 0)
        return;

    const int channels = std::max(0, numInputChannels);
    const double effectiveRate = sampleRate > 1000.0
        ? sampleRate
        : deviceRate.load(std::memory_order_relaxed);
    // LTC rides on one input of the same capture (a client feed with timecode
    // on one side, a house LTC line on a spare input). The decoder is
    // allocation-free and only runs while a TIMECODE engine asks for it.
    {
        const int ltcCh = ltcChannelIndex.load(std::memory_order_relaxed);
        const double nowMs = Time::getMillisecondCounterHiRes();
        if (ltcCh == strukture::timecode::kLtcAutoChannel && inputChannelData != nullptr)
        {
            const int n = std::min(channels, strukture::timecode::kLtcMaxAutoChannels);
            ltcActiveChannels.store(n, std::memory_order_relaxed);
            for (int ch = 0; ch < n; ++ch)
                if (inputChannelData[ch] != nullptr)
                    ltcDecoders[static_cast<size_t>(ch)].process(inputChannelData[ch], numSamples, effectiveRate, nowMs);
        }
        else if (ltcCh >= 0 && ltcCh < channels && ltcCh < strukture::timecode::kLtcMaxAutoChannels
                 && inputChannelData != nullptr && inputChannelData[ltcCh] != nullptr)
        {
            ltcActiveChannels.store(1, std::memory_order_relaxed);
            ltcDecoders[static_cast<size_t>(ltcCh)].process(inputChannelData[ltcCh], numSamples, effectiveRate, nowMs);
        }
    }
    // DECK SYNC > MIX listens to the same capture (returns at once while it is off)
    mixFeatureTap.process(inputChannelData, channels, numSamples, effectiveRate);
    // ESSENTIA: the count goes up before the pointer is read, so setCaptureTap's wait sees this call
    captureTapCalls.fetch_add(1, std::memory_order_seq_cst);
    if (auto* tap = captureTap.load(std::memory_order_seq_cst))
        tap->captured(inputChannelData, channels, numSamples, effectiveRate);
    captureTapCalls.fetch_sub(1, std::memory_order_seq_cst);
    int offset = 0;
    while (offset < numSamples)
    {
        const int samplesToUse = std::min(numSamples - offset, capacity);
        for (int sample = 0; sample < samplesToUse; ++sample)
        {
            double sum = 0.0;
            int activeChannels = 0;
            for (int ch = 0; ch < channels; ++ch)
            {
                if (inputChannelData == nullptr || inputChannelData[ch] == nullptr)
                    continue;
                const auto value = inputChannelData[ch][offset + sample];
                sum += std::isfinite(static_cast<double>(value)) ? value : 0.0f;
                ++activeChannels;
            }
            monoScratch[static_cast<size_t>(sample)] = activeChannels > 0
                ? static_cast<float>(sum / static_cast<double>(activeChannels))
                : 0.0f;
        }

        if (auto* writer = activeDatasetWriter.load(std::memory_order_acquire))
        {
            const float* writerChannels[] = { monoScratch.data() };
            if (writer->write(writerChannels, samplesToUse))
                datasetWavSamplesTotal.fetch_add(samplesToUse, std::memory_order_relaxed);
            else
                datasetDroppedFramesTotal.fetch_add(samplesToUse, std::memory_order_relaxed);
        }
        accumulateExactSampleClock(
            monoScratch.data(), static_cast<size_t>(samplesToUse), effectiveRate);
        framesProcessedTotal.fetch_add(samplesToUse, std::memory_order_relaxed);
        offset += samplesToUse;
    }
}

void NativeRealtimeAudioAnalyzer::setCaptureTap(CaptureTap* tap) noexcept
{
    captureTap.store(tap, std::memory_order_seq_cst);
    while (captureTapCalls.load(std::memory_order_seq_cst) != 0)
        std::this_thread::yield();
}

var NativeRealtimeAudioAnalyzer::mixFeatures(const var& options)
{
    if (options.hasProperty("enable"))
        mixFeatureTap.setEnabled(static_cast<bool>(options["enable"]));
    if (options.hasProperty("channels"))
        mixFeatureTap.setChannelMask(static_cast<uint32_t>(std::max<int64>(0, static_cast<int64>(options["channels"]))));
    const int64 since = options.hasProperty("since") ? std::max<int64>(0, static_cast<int64>(options["since"])) : 0;
    const int maxFrames = options.hasProperty("maxFrames")
        ? std::clamp(static_cast<int>(options["maxFrames"]), 1, static_cast<int>(strukture::mix::MixFeatureTap::kCapacity))
        : 900;
    const auto r = mixFeatureTap.read(static_cast<uint64_t>(since), maxFrames);
    Array<var> frames;
    frames.ensureStorageAllocated(static_cast<int>(r.values.size()));
    for (const float v : r.values)
        frames.add(static_cast<double>(v));
    return makeObj({
        { "ok", true },
        { "active", active.load(std::memory_order_acquire) },
        { "enabled", mixFeatureTap.enabled() },
        { "channels", static_cast<int64>(mixFeatureTap.channelMaskValue()) },
        { "generation", static_cast<int64>(r.generation) },
        { "sampleRate", r.sampleRate },
        { "frameSamples", r.frameSamples },
        { "base", static_cast<int64>(r.base) },
        { "first", static_cast<int64>(r.first) },
        { "next", static_cast<int64>(r.next) },
        { "frames", var(frames) },
    });
}

void NativeRealtimeAudioAnalyzer::refreshNativeStreamInfo()
{
    if (! usingNativeSystemAudio.load(std::memory_order_acquire)
        || nativeSystemAudioCapture == nullptr)
        return;

    const auto info = nativeSystemAudioCapture->streamInfo();
    {
        const ScopedLock lock(stateLock);
        snapshotState.captureBackend = String::fromUTF8(info.backend.c_str());
        snapshotState.endpointId = String::fromUTF8(info.endpointId.c_str());
        snapshotState.deviceName = String::fromUTF8(info.endpointName.c_str());
        snapshotState.permission = String::fromUTF8(info.permission.c_str());
        snapshotState.sampleRate = info.sampleRate;
        snapshotState.latencyMs = info.latencyMs;
        snapshotState.blockSize = info.blockSize;
        snapshotState.inputChannels = info.channels;
        snapshotState.framesProcessed = framesProcessedTotal.load(std::memory_order_relaxed);
        snapshotState.silentFrames = static_cast<int64_t>(info.silentFrames);
        snapshotState.discontinuities = static_cast<int64_t>(info.discontinuities);
        snapshotState.active = info.active;
        if (! info.error.empty())
        {
            snapshotState.status = "system_audio_error";
            snapshotState.error = String::fromUTF8(info.error.c_str());
        }
        else if (info.active)
        {
            snapshotState.status = "running";
            snapshotState.error = {};
        }
    }
    {
        const ScopedLock lock(datasetLock);
        if (datasetCapture.active)
        {
            datasetCapture.permission = String::fromUTF8(info.permission.c_str());
            datasetCapture.latencyMs = info.latencyMs;
        }
    }
}

void NativeRealtimeAudioAnalyzer::audioDeviceAboutToStart(AudioIODevice* device)
{
    if (device == nullptr)
        return;

    deviceRate.store(device->getCurrentSampleRate(), std::memory_order_relaxed);

    // Preallocate the audio-thread scratch buffer here, before the stream
    // delivers callbacks, so the realtime path never allocates.
    const int blockSize = std::max(64, device->getCurrentBufferSizeSamples());
    monoScratch.assign(static_cast<size_t>(std::max(8192, blockSize * 4)), 0.0f);

    const ScopedLock lock(stateLock);
    snapshotState.sampleRate = device->getCurrentSampleRate();
    snapshotState.blockSize = device->getCurrentBufferSizeSamples();
    snapshotState.deviceName = device->getName();
    snapshotState.deviceType = device->getTypeName();
    snapshotState.routeType = routeTypeForDeviceName(snapshotState.deviceName);
    snapshotState.captureBackend = "juce_input";
    snapshotState.endpointId = {};
    snapshotState.nativeSystemAudio = false;
    snapshotState.latencyMs = snapshotState.sampleRate > 0.0
        ? 1000.0 * static_cast<double>(snapshotState.blockSize) / snapshotState.sampleRate
        : 0.0;
}

void NativeRealtimeAudioAnalyzer::audioDeviceStopped()
{
    const ScopedLock lock(stateLock);
    snapshotState.active = false;
    snapshotState.status = "stopped";
}

void NativeRealtimeAudioAnalyzer::audioDeviceIOCallbackWithContext(const float* const* inputChannelData,
                                                                   int numInputChannels,
                                                                   float* const* outputChannelData,
                                                                   int numOutputChannels,
                                                                   int numSamples,
                                                                   const AudioIODeviceCallbackContext&)
{
    for (int ch = 0; ch < numOutputChannels; ++ch)
        if (outputChannelData[ch] != nullptr)
            FloatVectorOperations::clear(outputChannelData[ch], numSamples);

    if (! active.load(std::memory_order_acquire))
        return;
    processCapturedBlock(inputChannelData,
                         numInputChannels,
                         numSamples,
                         deviceRate.load(std::memory_order_relaxed));
}

void NativeRealtimeAudioAnalyzer::timerCallback()
{
    refreshNativeStreamInfo();
    // Model inference runs on the message thread. Timer jitter only changes
    // how many already-complete exact frames are drained, never their bounds.
    // Every drained frame emits separately so a first-frame event cannot be
    // overwritten by the final frame in the same timer tick. With no new
    // frame, keep the existing heartbeat behavior.
    if (drainCompletedFrames() == 0)
        emitCurrentSnapshot();
}

Result NativeRealtimeAudioAnalyzer::beginDatasetCapture(const var& options, const Snapshot& deviceSnapshot)
{
    if (deviceSnapshot.routeType != "system_loopback")
        return Result::fail("Dataset capture requires a selected system-loopback input.");

    File root = defaultDatasetRoot();
    String sessionId;
    if (auto* obj = options.getDynamicObject())
    {
        const auto rootText = obj->getProperty("datasetDir").toString();
        if (rootText.isNotEmpty())
            root = File(rootText);
        sessionId = obj->getProperty("sessionId").toString();
    }
    sessionId = safeSessionId(sessionId);
    const auto sessionDir = root.getChildFile(sessionId);
    const auto wavFile = sessionDir.getChildFile(sessionId + ".wav");
    const auto featureFile = sessionDir.getChildFile("realtime_features.v2.jsonl");
    const auto manifestFile = sessionDir.getChildFile("realtime_features.v2.jsonl.manifest.json");

    if (! sessionDir.createDirectory())
        return Result::fail("Could not create dataset capture directory: " + sessionDir.getFullPathName());

    wavFile.deleteFile();
    featureFile.deleteFile();
    manifestFile.deleteFile();

    auto featureStream = featureFile.createOutputStream();
    if (featureStream == nullptr || ! featureStream->openedOk())
        return Result::fail("Could not open feature JSONL for dataset capture: " + featureFile.getFullPathName());

    auto wavStream = wavFile.createOutputStream();
    if (wavStream == nullptr || ! wavStream->openedOk())
        return Result::fail("Could not open WAV for dataset capture: " + wavFile.getFullPathName());

    WavAudioFormat wavFormat;
    StringPairArray metadata;
    std::unique_ptr<AudioFormatWriter> wavWriter(
        wavFormat.createWriterFor(wavStream.get(),
                                  deviceSnapshot.sampleRate > 1000.0 ? deviceSnapshot.sampleRate : 48000.0,
                                  1,
                                  24,
                                  metadata,
                                  0));
    if (wavWriter == nullptr)
        return Result::fail("Could not create WAV writer for dataset capture.");
    wavStream.release();

    auto writerThread = std::make_unique<TimeSliceThread>("StruKture dataset capture writer");
    writerThread->startThread();
    auto threadedWriter = std::make_unique<AudioFormatWriter::ThreadedWriter>(
        wavWriter.release(),
        *writerThread,
        static_cast<int>(std::max(32768.0, deviceSnapshot.sampleRate * 4.0)));

    {
        const ScopedLock lock(datasetLock);
        datasetFeatureStream = std::move(featureStream);
        datasetWriterThread = std::move(writerThread);
        datasetThreadedWriter = std::move(threadedWriter);
        datasetCapture = {};
        datasetCapture.requested = true;
        datasetCapture.active = true;
        datasetCapture.status = "recording";
        datasetCapture.sessionId = sessionId;
        datasetCapture.captureSource = "system_loopback";
        datasetCapture.routeType = deviceSnapshot.routeType;
        datasetCapture.loopbackHint = deviceSnapshot.nativeSystemAudio
            ? String("native_system_audio")
            : loopbackHintForDeviceName(deviceSnapshot.deviceName);
        datasetCapture.deviceName = deviceSnapshot.deviceName;
        datasetCapture.deviceType = deviceSnapshot.deviceType;
        datasetCapture.captureBackend = deviceSnapshot.captureBackend;
        datasetCapture.endpointId = deviceSnapshot.endpointId;
        datasetCapture.permission = deviceSnapshot.permission;
        datasetCapture.latencyMs = deviceSnapshot.latencyMs;
        datasetCapture.startWallClock = isoNow();
        datasetCapture.rootDir = root;
        datasetCapture.sessionDir = sessionDir;
        datasetCapture.wavFile = wavFile;
        datasetCapture.featureFile = featureFile;
        datasetCapture.manifestFile = manifestFile;
        datasetCapture.sampleRate = deviceSnapshot.sampleRate;
        datasetCapture.inputChannels = deviceSnapshot.inputChannels;
        datasetCapture.wavSamples = 0;
        datasetCapture.featureStartSample = 0;
        datasetCapture.featureRecords = 0;
        datasetStartHostMs = Time::getMillisecondCounterHiRes();
    }

    activeDatasetWriter.store(datasetThreadedWriter.get(), std::memory_order_release);

    const ScopedLock state(stateLock);
    syncDatasetSnapshotFields();
    return Result::ok();
}

void NativeRealtimeAudioAnalyzer::writeDatasetFeatureRecord(const FeatureFrame& frame)
{
    int64_t featureRecords = 0;
    {
        const ScopedLock lock(datasetLock);
        if (! datasetCapture.active || datasetFeatureStream == nullptr || ! datasetFeatureStream->openedOk())
            return;

        Array<var> featureNames;
        for (const auto& name : { "rms", "lowBand", "midBand", "highBand", "derivative", "zeroCrossing", "spectralFlux" })
            featureNames.add(name);

        Array<var> features;
        features.add(frame.features[0]);
        features.add(frame.features[1]);
        features.add(frame.features[2]);
        features.add(frame.features[3]);
        features.add(frame.features[4]);
        features.add(frame.features[5]);
        features.add(frame.spectralFlux);

        auto byName = new DynamicObject();
        for (int i = 0; i < featureNames.size(); ++i)
            byName->setProperty(featureNames[i].toString(), features[i]);

        const auto startSample = frame.startSample;
        const auto integerSampleRate = static_cast<int64>(std::llround(frame.sampleRate));
        auto row = makeObj({
            { "schema", "strukture.realtime.native_gru.v2" },
            { "source", "system_loopback" },
            { "sourcePath", datasetCapture.wavFile.getFullPathName() },
            { "captureSource", datasetCapture.captureSource },
            { "routeType", datasetCapture.routeType },
            { "loopbackHint", datasetCapture.loopbackHint },
            { "deviceName", datasetCapture.deviceName },
            { "deviceType", datasetCapture.deviceType },
            { "captureBackend", datasetCapture.captureBackend },
            { "endpointId", datasetCapture.endpointId },
            { "permission", datasetCapture.permission },
            { "latencyMs", datasetCapture.latencyMs },
            { "windowIndex", jsonInt64(frame.analysisFrameIndex) },
            { "analysisFrameIndex", jsonInt64(frame.analysisFrameIndex) },
            { "startSample", jsonInt64(startSample) },
            { "numSamples", jsonInt64(frame.numSamples) },
            { "timeSec", frame.sampleRate > 0.0 ? static_cast<double>(startSample) / frame.sampleRate : 0.0 },
            { "sampleRate", var(integerSampleRate) },
            { "frameContract", exactSampleClockFrameContract(frame.sampleRate, true) },
            { "featureNames", featureNames },
            { "features", features },
            { "featuresByName", var(byName) },
            { "levelDb", frame.levelDb },
            { "peakDb", frame.peakDb },
            { "signalRatio", frame.signalRatio },
            { "spectralFlux", frame.spectralFlux },
            { "tempoBpm", smoothedBpm },
            { "discontinuityBeforeFrame", frame.discontinuityBeforeFrame },
        });

        *datasetFeatureStream << JSON::toString(row, true) << "\n";
        datasetCapture.featureStartSample = frame.startSample + frame.numSamples;
        ++datasetCapture.featureRecords;
        featureRecords = datasetCapture.featureRecords;
    }

    {
        const ScopedLock state(stateLock);
        snapshotState.datasetFeatureRecords = featureRecords;
        snapshotState.datasetDroppedFrames = datasetDroppedFramesTotal.load(std::memory_order_relaxed);
    }
}

var NativeRealtimeAudioAnalyzer::buildDatasetManifest() const
{
    const ScopedLock lock(datasetLock);
    Array<var> featureNames;
    for (const auto& name : { "rms", "lowBand", "midBand", "highBand", "derivative", "zeroCrossing", "spectralFlux" })
        featureNames.add(name);
    Array<var> blockers;
    blockers.add("trusted_labels_required");
    const auto samples = datasetWavSamplesTotal.load(std::memory_order_relaxed);
    const auto droppedFrames = datasetDroppedFramesTotal.load(std::memory_order_relaxed);
    const auto featureExists = datasetCapture.featureFile.existsAsFile();
    const auto featureBinding = makeObj({
        { "schema", "strukture.file_binding.sha256.v1" },
        { "path", datasetCapture.featureFile.getFullPathName() },
        { "bytes", var(featureExists ? datasetCapture.featureFile.getSize() : int64 { 0 }) },
        { "sha256", featureExists
            ? SHA256(datasetCapture.featureFile).toHexString().toLowerCase()
            : String() },
        { "recordSchema", "strukture.realtime.native_gru.v2" },
        { "recordCount", jsonInt64(datasetCapture.featureRecords) },
        { "frameContract", exactSampleClockFrameContract(datasetCapture.sampleRate, true) },
    });
    if (droppedFrames > 0)
        blockers.add("dataset_audio_frames_dropped");
    return makeObj({
        { "schema", "strukture.realtime.dataset_capture_manifest.v1" },
        { "runId", datasetCapture.sessionId },
        { "source", "system_loopback" },
        { "captureSource", datasetCapture.captureSource },
        { "routeType", datasetCapture.routeType },
        { "loopbackHint", datasetCapture.loopbackHint },
        { "deviceName", datasetCapture.deviceName },
        { "deviceType", datasetCapture.deviceType },
        { "captureBackend", datasetCapture.captureBackend },
        { "endpointId", datasetCapture.endpointId },
        { "permission", datasetCapture.permission },
        { "latencyMs", datasetCapture.latencyMs },
        { "startWallClock", datasetCapture.startWallClock },
        { "stopWallClock", datasetCapture.stopWallClock },
        { "durationSec", datasetCapture.sampleRate > 0.0 ? static_cast<double>(samples) / datasetCapture.sampleRate : 0.0 },
        { "sampleRate", var(static_cast<int64>(std::llround(datasetCapture.sampleRate))) },
        { "inputChannels", datasetCapture.inputChannels },
        { "tempoBpm", smoothedBpm },
        { "tempoConfidence", trackedTempoConfidence },
        { "sourceWav", datasetCapture.wavFile.getFullPathName() },
        { "featureJsonl", datasetCapture.featureFile.getFullPathName() },
        { "featureJsonlBinding", featureBinding },
        { "featureSchema", "strukture.realtime.native_gru.v2" },
        { "frameContract", exactSampleClockFrameContract(datasetCapture.sampleRate, true) },
        { "featureNames", featureNames },
        { "recordCount", jsonInt64(datasetCapture.featureRecords) },
        { "wavSamples", jsonInt64(samples) },
        { "droppedFrames", jsonInt64(droppedFrames) },
        { "audioComplete", droppedFrames == 0 },
        { "captureStartHostMs", datasetStartHostMs },
        { "trainingUse", "capture_evidence_only" },
        { "blockedBy", blockers },
        { "status", datasetCapture.status },
    });
}

void NativeRealtimeAudioAnalyzer::finishDatasetCapture()
{
    activeDatasetWriter.store(nullptr, std::memory_order_release);
    datasetThreadedWriter.reset();
    if (datasetWriterThread != nullptr)
    {
        datasetWriterThread->stopThread(3000);
        datasetWriterThread.reset();
    }

    File manifestFile;
    var manifest;
    {
        const ScopedLock lock(datasetLock);
        if (! datasetCapture.requested || ! datasetCapture.active)
            return;
        datasetCapture.wavSamples = datasetWavSamplesTotal.load(std::memory_order_relaxed);
        datasetCapture.stopWallClock = isoNow();
        const auto droppedFrames = datasetDroppedFramesTotal.load(std::memory_order_relaxed);
        datasetCapture.status = droppedFrames > 0
            ? String("capture_incomplete")
            : (datasetCapture.featureRecords > 0 ? String("captured") : String("captured_empty"));
        datasetCapture.active = false;
        if (datasetFeatureStream != nullptr)
        {
            datasetFeatureStream->flush();
            datasetFeatureStream.reset();
        }
        manifestFile = datasetCapture.manifestFile;
    }

    manifest = buildDatasetManifest();
    if (manifestFile != File{})
        manifestFile.replaceWithText(JSON::toString(manifest, true) + "\n");

    const ScopedLock state(stateLock);
    syncDatasetSnapshotFields();
}

void NativeRealtimeAudioAnalyzer::syncDatasetSnapshotFields()
{
    const ScopedLock lock(datasetLock);
    snapshotState.datasetCaptureActive = datasetCapture.active;
    snapshotState.datasetStatus = datasetCapture.status;
    snapshotState.datasetSessionId = datasetCapture.sessionId;
    snapshotState.datasetDirectory = datasetCapture.sessionDir.getFullPathName();
    snapshotState.datasetWavPath = datasetCapture.wavFile.getFullPathName();
    snapshotState.datasetFeaturePath = datasetCapture.featureFile.getFullPathName();
    snapshotState.datasetManifestPath = datasetCapture.manifestFile.getFullPathName();
    snapshotState.datasetFeatureRecords = datasetCapture.featureRecords;
    snapshotState.datasetDroppedFrames = datasetDroppedFramesTotal.load(std::memory_order_relaxed);
}

double NativeRealtimeAudioAnalyzer::dbFor(double value)
{
    if (value <= 0.000001 || ! std::isfinite(value))
        return kSilenceDb;
    return jlimit(kSilenceDb, 12.0, Decibels::gainToDecibels(value));
}

float NativeRealtimeAudioAnalyzer::clamp01(double value)
{
    if (! std::isfinite(value))
        return 0.0f;
    return static_cast<float>(jlimit(0.0, 1.0, value));
}

void NativeRealtimeAudioAnalyzer::accumulateFromMono(const float* monoSamples,
                                                     size_t count,
                                                     FeatureAccumulator& accum)
{
    if (count == 0 || monoSamples == nullptr)
        return;

    const double rate = accum.sampleRate > 1000.0 ? accum.sampleRate : 48000.0;
    const double lowAlpha = 1.0 - std::exp(-2.0 * MathConstants<double>::pi * 220.0 / rate);
    const double midAlpha = 1.0 - std::exp(-2.0 * MathConstants<double>::pi * 2200.0 / rate);

    double sumSquares = 0.0;
    double peak = 0.0;
    double lowSum = 0.0;
    double midSum = 0.0;
    double highSum = 0.0;
    double derivativeSum = 0.0;
    int64_t zeroCrossings = 0;
    int64_t signalSamples = 0;
    const double signalThreshold = Decibels::decibelsToGain(kSignalThresholdDb);

    for (size_t sample = 0; sample < count; ++sample)
    {
        const auto raw = monoSamples[sample];
        const double x = std::isfinite(static_cast<double>(raw)) ? raw : 0.0;
        if (std::abs(x) > signalThreshold)
            ++signalSamples;
        featureState.low += lowAlpha * (x - featureState.low);
        featureState.midLow += midAlpha * (x - featureState.midLow);
        const double low = featureState.low;
        const double mid = featureState.midLow - featureState.low;
        const double high = x - featureState.midLow;

        if (featureState.hasPrevious)
        {
            derivativeSum += std::abs(x - featureState.previous);
            if ((x >= 0.0 && featureState.previous < 0.0) ||
                (x < 0.0 && featureState.previous >= 0.0))
                ++zeroCrossings;
        }
        featureState.previous = x;
        featureState.hasPrevious = true;

        sumSquares += x * x;
        peak = std::max(peak, std::abs(x));
        lowSum += std::abs(low);
        midSum += std::abs(mid);
        highSum += std::abs(high);
    }

    accum.sumSquares += sumSquares;
    accum.lowSum += lowSum;
    accum.midSum += midSum;
    accum.highSum += highSum;
    accum.derivativeSum += derivativeSum;
    accum.peak = std::max(accum.peak, peak);
    accum.zeroCrossings += zeroCrossings;
    accum.signalSamples += signalSamples;
    accum.sampleCount += static_cast<int64_t>(count);

    accumulateFlux(monoSamples, count, accum);
}

void NativeRealtimeAudioAnalyzer::accumulateFlux(const float* monoSamples,
                                                 size_t count,
                                                 FeatureAccumulator& accum)
{
    // Stream samples into the FFT fill buffer; every kFluxHop new samples a
    // windowed 2048-point spectrum is compared against the previous one.
    // Allocation-free: all buffers are sized at construction.
    size_t offset = 0;
    while (offset < count)
    {
        const size_t space = static_cast<size_t>(kFluxFftSize) - fluxFillCount;
        const size_t toCopy = std::min(space, count - offset);
        std::copy_n(monoSamples + offset, toCopy, fluxFillBuffer.data() + fluxFillCount);
        fluxFillCount += toCopy;
        offset += toCopy;

        if (fluxFillCount == static_cast<size_t>(kFluxFftSize))
        {
            accum.addFlux(computeFluxFrame(accum));
            std::copy_n(fluxFillBuffer.data() + kFluxHop, kFluxFftSize - kFluxHop, fluxFillBuffer.data());
            fluxFillCount = static_cast<size_t>(kFluxFftSize - kFluxHop);
        }
    }
}

float NativeRealtimeAudioAnalyzer::computeFluxFrame(FeatureAccumulator& accum)
{
    for (int i = 0; i < kFluxFftSize; ++i)
        fluxFftData[static_cast<size_t>(i)] = fluxFillBuffer[static_cast<size_t>(i)]
                                              * fluxWindowTable[static_cast<size_t>(i)];
    std::fill(fluxFftData.begin() + kFluxFftSize, fluxFftData.end(), 0.0f);
    fluxFft.performRealOnlyForwardTransform(fluxFftData.data(), true);

    // Half-wave-rectified magnitude difference vs the previous frame. DC is
    // skipped; magnitudes are normalised so a full-scale sine lands near 0.5.
    const int numBins = kFluxFftSize / 2;
    const float magScale = 2.0f / static_cast<float>(kFluxFftSize);
    double flux = 0.0;
    for (int bin = 1; bin <= numBins; ++bin)
    {
        const float re = fluxFftData[static_cast<size_t>(bin) * 2];
        const float im = fluxFftData[static_cast<size_t>(bin) * 2 + 1];
        const float magnitude = std::sqrt(re * re + im * im) * magScale;
        if (fluxHasPrev)
            flux += std::max(0.0f, magnitude - fluxPrevMagnitudes[static_cast<size_t>(bin)]);
        fluxPrevMagnitudes[static_cast<size_t>(bin)] = magnitude;
    }

    // Live spectrum for the UI: fold the bin magnitudes into kSpectrumBands
    // log-spaced bands (31 Hz – 16 kHz), dB-normalised over a 36 dB window and
    // peak-held across the hops of the current 15 Hz window.
    {
        const double sr = accum.sampleRate > 0.0 ? accum.sampleRate : 48000.0;
        constexpr double fMin = 31.0;
        constexpr double fMax = 16000.0;
        constexpr double dbWindow = 36.0;
        for (int b = 0; b < kSpectrumBands; ++b)
        {
            const double f0 = fMin * std::pow(fMax / fMin, static_cast<double>(b) / kSpectrumBands);
            const double f1 = fMin * std::pow(fMax / fMin, static_cast<double>(b + 1) / kSpectrumBands);
            const int k0 = juce::jlimit(1, numBins, static_cast<int>(std::floor(f0 * kFluxFftSize / sr)));
            const int k1 = juce::jlimit(k0, numBins, static_cast<int>(std::floor(f1 * kFluxFftSize / sr)));
            double sum = 0.0;
            for (int k = k0; k <= k1; ++k)
                sum += fluxPrevMagnitudes[static_cast<size_t>(k)];
            const double mag = sum / static_cast<double>(k1 - k0 + 1) * 4.0;
            const double db = 20.0 * std::log10(std::max(1e-6, mag));
            const float v = static_cast<float>(juce::jlimit(0.0, 1.0, (db + dbWindow) / dbWindow));
            auto& slot = accum.spectrum[static_cast<size_t>(b)];
            slot = std::max(slot, v);
        }
    }
    const bool hadPrev = fluxHasPrev;
    fluxHasPrev = true;
    return hadPrev && std::isfinite(flux) ? static_cast<float>(flux) : 0.0f;
}

NativeRealtimeAudioAnalyzer::FeatureFrame
NativeRealtimeAudioAnalyzer::frameFromAccumulator(const FeatureAccumulator& accum)
{
    FeatureFrame frame;
    frame.sampleRate = accum.sampleRate;
    frame.numSamples = accum.sampleCount;
    if (accum.sampleCount <= 0)
        return frame;

    const double inv = 1.0 / static_cast<double>(accum.sampleCount);
    const double rms = std::sqrt(accum.sumSquares * inv);
    frame.levelDb = dbFor(rms);
    frame.peakDb = dbFor(accum.peak);
    frame.signalRatio = accum.sampleCount > 0
        ? static_cast<double>(accum.signalSamples) / static_cast<double>(accum.sampleCount)
        : 0.0;
    frame.fluxValues = accum.fluxValues;
    frame.fluxCount = accum.fluxCount;
    frame.spectrum = accum.spectrum;
    if (accum.fluxCount > 0)
    {
        double fluxSum = 0.0;
        for (int i = 0; i < accum.fluxCount; ++i)
            fluxSum += accum.fluxValues[static_cast<size_t>(i)];
        frame.spectralFlux = clamp01(fluxSum / static_cast<double>(accum.fluxCount) * 1.5);
    }
    frame.features = {
        clamp01(rms * 2.2),
        clamp01(accum.lowSum * inv * 4.0),
        clamp01(accum.midSum * inv * 5.0),
        clamp01(accum.highSum * inv * 5.0),
        clamp01(accum.derivativeSum * inv * 6.0),
        clamp01(static_cast<double>(accum.zeroCrossings) * inv),
    };
    return frame;
}

NativeRealtimeAudioAnalyzer::FeatureFrame
NativeRealtimeAudioAnalyzer::frameFromCompleted(const CompletedFeatureFrame& completed)
{
    auto frame = frameFromAccumulator(completed.accumulator);
    frame.analysisFrameIndex = completed.analysisFrameIndex;
    frame.startSample = completed.startSample;
    frame.discontinuityBeforeFrame = completed.discontinuityBeforeFrame;
    return frame;
}

void NativeRealtimeAudioAnalyzer::accumulateExactSampleClock(
    const float* monoSamples,
    size_t count,
    double sampleRate)
{
    if (monoSamples == nullptr || count == 0 || ! std::isfinite(sampleRate))
        return;
    const auto roundedRate = std::llround(sampleRate);
    if (roundedRate < 15
        || std::abs(sampleRate - static_cast<double>(roundedRate)) > 1.0e-9)
        return;

    if (exactFrameSampleRate == 0)
        exactFrameSampleRate = roundedRate;
    if (exactFrameSampleRate != roundedRate)
    {
        if (exactFrameAccumulator.sampleCount > 0)
        {
            datasetDroppedFramesTotal.fetch_add(
                exactFrameAccumulator.sampleCount, std::memory_order_relaxed);
            markExactDiscontinuity(false);
        }
        else
        {
            // The feature cadence remains 15 Hz, but changing sample rate
            // changes the learned feature distribution. Reset sequential
            // inference before the first frame in the new rate epoch.
            markExactDiscontinuity(false);
        }
        exactFrameAccumulator.clear();
        exactStreamSampleOffset += exactSamplesSeen;
        exactFrameSampleRate = roundedRate;
        exactRateFrameIndex = 0;
        exactSamplesSeen = 0;
    }

    size_t offset = 0;
    while (offset < count)
    {
        const auto nextBoundary = ((exactRateFrameIndex + 1) * exactFrameSampleRate) / 15;
        const auto remaining = nextBoundary - exactSamplesSeen;
        if (remaining <= 0)
            break;
        const auto chunk = std::min<size_t>(
            count - offset, static_cast<size_t>(remaining));
        exactFrameAccumulator.sampleRate = static_cast<double>(exactFrameSampleRate);
        accumulateFromMono(monoSamples + offset, chunk, exactFrameAccumulator);
        exactSamplesSeen += static_cast<int64_t>(chunk);
        offset += chunk;
        if (exactSamplesSeen == nextBoundary)
        {
            CompletedFeatureFrame completed;
            completed.accumulator = exactFrameAccumulator;
            completed.analysisFrameIndex = exactNextAnalysisFrameIndex++;
            completed.startSample = exactStreamSampleOffset
                + (exactRateFrameIndex * exactFrameSampleRate) / 15;
            completed.discontinuityBeforeFrame =
                exactDiscontinuityPending.load(std::memory_order_acquire);
            if (! enqueueCompletedFrame(completed))
            {
                datasetDroppedFramesTotal.fetch_add(
                    exactFrameAccumulator.sampleCount, std::memory_order_relaxed);
                markExactDiscontinuity(true);
            }
            else if (completed.discontinuityBeforeFrame)
            {
                exactDiscontinuityPending.store(false, std::memory_order_release);
            }
            exactFrameAccumulator.clear();
            ++exactRateFrameIndex;
        }
    }
}

bool NativeRealtimeAudioAnalyzer::enqueueCompletedFrame(const CompletedFeatureFrame& frame)
{
    const auto write = completedFrameWrite.load(std::memory_order_relaxed);
    const auto read = completedFrameRead.load(std::memory_order_acquire);
    if (write - read >= kCompletedFrameQueueCapacity)
        return false;
    completedFrameQueue[static_cast<size_t>(write % kCompletedFrameQueueCapacity)] = frame;
    completedFrameWrite.store(write + 1, std::memory_order_release);
    return true;
}

bool NativeRealtimeAudioAnalyzer::dequeueCompletedFrame(CompletedFeatureFrame& frame)
{
    const auto read = completedFrameRead.load(std::memory_order_relaxed);
    const auto write = completedFrameWrite.load(std::memory_order_acquire);
    if (read == write)
        return false;
    frame = completedFrameQueue[static_cast<size_t>(read % kCompletedFrameQueueCapacity)];
    completedFrameRead.store(read + 1, std::memory_order_release);
    return true;
}

int NativeRealtimeAudioAnalyzer::drainCompletedFrames()
{
    int drained = 0;
    CompletedFeatureFrame completed;
    while (dequeueCompletedFrame(completed))
    {
        const auto frame = frameFromCompleted(completed);
        applyFeatureFrame(frame);
        writeDatasetFeatureRecord(frame);
        emitCurrentSnapshot();
        ++drained;
    }
    return drained;
}

bool NativeRealtimeAudioAnalyzer::flushExactFinalPartial()
{
    if (exactFrameAccumulator.sampleCount <= 0)
        return false;
    CompletedFeatureFrame completed;
    completed.accumulator = exactFrameAccumulator;
    completed.analysisFrameIndex = exactNextAnalysisFrameIndex++;
    completed.startSample = exactStreamSampleOffset
        + (exactRateFrameIndex * exactFrameSampleRate) / 15;
    completed.discontinuityBeforeFrame =
        exactDiscontinuityPending.exchange(false, std::memory_order_acq_rel);
    exactFrameAccumulator.clear();
    const auto frame = frameFromCompleted(completed);
    applyFeatureFrame(frame);
    writeDatasetFeatureRecord(frame);
    emitCurrentSnapshot();
    return true;
}

void NativeRealtimeAudioAnalyzer::markExactDiscontinuity(bool queueOverflow) noexcept
{
    exactDiscontinuityPending.store(true, std::memory_order_release);
    if (queueOverflow)
        queueOverflowDroppedFramesTotal.fetch_add(1, std::memory_order_relaxed);
}

void NativeRealtimeAudioAnalyzer::emitCurrentSnapshot()
{
    SnapshotEmitter cb;
    var snap;
    {
        const ScopedLock lock(stateLock);
        cb = emitter;
        snap = snapshotToVar(snapshotState);
    }
    if (cb)
        cb(snap);
}

void NativeRealtimeAudioAnalyzer::applyFeatureFrame(const FeatureFrame& frame)
{
    if (frame.discontinuityBeforeFrame)
    {
        pulseNet.reset();
        fluxHistory = {};
        fluxHistoryCount = 0;
        fluxHistoryHead = 0;
        tempoScratch.clear();
        smoothedBpm = 0.0;
        trackedTempoConfidence = 0.0;
    }
    updateTempoEstimate(frame);

    const auto& features = frame.features;
    const ScopedLock lock(stateLock);
    snapshotState.features = features;
    snapshotState.levelDb = frame.levelDb;
    snapshotState.peakDb = frame.peakDb;
    snapshotState.sampleRate = frame.sampleRate > 0.0 ? frame.sampleRate : snapshotState.sampleRate;
    snapshotState.framesProcessed = framesProcessedTotal.load(std::memory_order_relaxed);
    snapshotState.analysisFrameIndex = frame.analysisFrameIndex;
    snapshotState.analysisFrameStartSample = frame.startSample;
    snapshotState.analysisFrameNumSamples = frame.numSamples;
    snapshotState.discontinuityBeforeFrame = frame.discontinuityBeforeFrame;
    if (frame.discontinuityBeforeFrame)
    {
        ++snapshotState.analysisDiscontinuityCount;
        ++snapshotState.sequentialStateResetCount;
    }
    snapshotState.signalRatio = frame.signalRatio;
    snapshotState.spectralFlux = frame.spectralFlux;
    snapshotState.spectrum = frame.spectrum;
    snapshotState.tempoBpm = smoothedBpm;
    snapshotState.modelLoaded = pulseNet.isLoaded();
    if (pulseNet.isLoaded())
    {
        std::array<float, 7> pulseFeatures {};
        std::copy(features.begin(), features.end(), pulseFeatures.begin());
        pulseFeatures[6] = static_cast<float>(frame.spectralFlux);
        const auto featureCount = pulseNet.getInputDim() >= static_cast<int>(pulseFeatures.size())
            ? static_cast<int>(pulseFeatures.size())
            : static_cast<int>(features.size());
        snapshotState.values = pulseNet.processFrame(pulseFeatures.data(), featureCount);
        snapshotState.modelId = pulseNet.getModelId();
        snapshotState.modelVersion = pulseNet.getModelVersion();
        snapshotState.modelFrontEnd = pulseNet.usesCausalFrontEnd();
        if (pulseNet.usesCausalEventThresholdProfile() || modelEventsExperimental)
        {
            snapshotState.modelEventSource = "model";
        }
        else
        {
            // The shipped Seed 31 network's onset / drums lanes failed acceptance (its card keeps them
            // experimental), so without an accepted event profile the analyzer keeps its DSP onset /
            // drums — the same lanes as without a model — and no events fire. The model's raw scores
            // stay readable as onsetEnvelope / drumsEnvelope for review; Settings > MODELS opts in.
            snapshotState.modelEventSource = "dsp";
            snapshotState.values.onsetEnvelope = snapshotState.values.onset;
            snapshotState.values.drumsEnvelope = snapshotState.values.drumsLikelihood;
            snapshotState.values.onset = frame.fluxCount > 0
                ? static_cast<float>(frame.spectralFlux)
                : features[4];
            snapshotState.values.onsetEvent = false;
            snapshotState.values.drumsLikelihood = std::max(features[4], features[3] * 0.6f);
            snapshotState.values.drumsEvent = false;
        }
    }
    else
    {
        snapshotState.modelId = {};
        snapshotState.modelVersion = {};
        snapshotState.modelEventSource = "none";
        snapshotState.modelFrontEnd = false;
        snapshotState.values.low = features[1];
        snapshotState.values.mid = features[2];
        snapshotState.values.high = features[3];
        snapshotState.values.energy = features[0];
        snapshotState.values.onset = frame.fluxCount > 0
            ? static_cast<float>(frame.spectralFlux)
            : features[4];
        // Heuristic fallback values stay available as continuous diagnostics,
        // but event consumers are fail-closed without a loaded PulseNet GRU.
        snapshotState.values.onsetEvent = false;
        snapshotState.values.onsetEnvelope = snapshotState.values.onset;
        snapshotState.values.bassLikelihood = features[1];
        snapshotState.values.drumsLikelihood = std::max(features[4], features[3] * 0.6f);
        snapshotState.values.drumsEvent = false;
        snapshotState.values.drumsEnvelope = snapshotState.values.drumsLikelihood;
        snapshotState.values.vocalLikelihood = features[2];
        snapshotState.values.otherLikelihood = features[3];
    }
    // The autocorrelation tracker outranks both the fallback constant and the
    // model head: PulseNet's tempo output was trained on features with no
    // periodicity information, so it is vestigial.
    snapshotState.values.tempoConfidence = static_cast<float>(trackedTempoConfidence);
    if (snapshotState.values.onsetEvent)
        ++snapshotState.onsetEventCount;
    if (snapshotState.values.drumsEvent)
        ++snapshotState.drumsEventCount;
}

void NativeRealtimeAudioAnalyzer::updateTempoEstimate(const FeatureFrame& frame)
{
    for (int i = 0; i < frame.fluxCount; ++i)
    {
        fluxHistory[static_cast<size_t>(fluxHistoryHead)] = frame.fluxValues[static_cast<size_t>(i)];
        fluxHistoryHead = (fluxHistoryHead + 1) % kFluxHistorySize;
        fluxHistoryCount = std::min(fluxHistoryCount + 1, kFluxHistorySize);
    }

    const double rate = frame.sampleRate > 1000.0 ? frame.sampleRate : 48000.0;
    const double hopRate = rate / static_cast<double>(kFluxHop);

    // Need ~4 s of envelope before a periodicity estimate is meaningful.
    const int window = fluxHistoryCount;
    if (window < static_cast<int>(hopRate * 4.0))
        return;

    // Linearise the ring (oldest first) and mean-subtract.
    tempoScratch.resize(static_cast<size_t>(window));
    const int start = (fluxHistoryHead - window + kFluxHistorySize) % kFluxHistorySize;
    double mean = 0.0;
    for (int i = 0; i < window; ++i)
    {
        tempoScratch[static_cast<size_t>(i)] =
            fluxHistory[static_cast<size_t>((start + i) % kFluxHistorySize)];
        mean += tempoScratch[static_cast<size_t>(i)];
    }
    mean /= static_cast<double>(window);
    double energy = 0.0;
    for (int i = 0; i < window; ++i)
    {
        tempoScratch[static_cast<size_t>(i)] -= static_cast<float>(mean);
        energy += static_cast<double>(tempoScratch[static_cast<size_t>(i)])
                  * static_cast<double>(tempoScratch[static_cast<size_t>(i)]);
    }
    if (energy < 1.0e-9)
    {
        trackedTempoConfidence = 0.0;
        return;
    }

    // Normalised autocorrelation over the 55-200 BPM lag range.
    const int lagMin = std::max(2, static_cast<int>(std::round(hopRate * 60.0 / 200.0)));
    const int lagMax = std::min(window / 2, static_cast<int>(std::round(hopRate * 60.0 / 55.0)));
    if (lagMax <= lagMin + 1)
        return;

    int bestLag = 0;
    double bestScore = 0.0;
    auto acfAt = [&](int lag) {
        double sum = 0.0;
        for (int n = lag; n < window; ++n)
            sum += static_cast<double>(tempoScratch[static_cast<size_t>(n)])
                   * static_cast<double>(tempoScratch[static_cast<size_t>(n - lag)]);
        return sum / energy;
    };
    std::vector<double> acf(static_cast<size_t>(lagMax + 2), 0.0);
    for (int lag = lagMin; lag <= lagMax; ++lag)
    {
        acf[static_cast<size_t>(lag)] = acfAt(lag);
        if (acf[static_cast<size_t>(lag)] > bestScore)
        {
            bestScore = acf[static_cast<size_t>(lag)];
            bestLag = lag;
        }
    }
    if (bestLag <= lagMin || bestScore <= 0.0)
    {
        trackedTempoConfidence = std::max(0.0, trackedTempoConfidence * 0.9);
        return;
    }

    // Parabolic interpolation around the peak for sub-lag resolution.
    const double y0 = bestLag > lagMin ? acf[static_cast<size_t>(bestLag - 1)] : bestScore;
    const double y1 = bestScore;
    const double y2 = bestLag < lagMax ? acf[static_cast<size_t>(bestLag + 1)] : bestScore;
    const double denom = y0 - 2.0 * y1 + y2;
    const double shift = std::abs(denom) > 1.0e-12 ? jlimit(-0.5, 0.5, 0.5 * (y0 - y2) / denom) : 0.0;
    const double lagInterp = static_cast<double>(bestLag) + shift;

    double bpm = 60.0 * hopRate / lagInterp;
    while (bpm >= 180.0) bpm *= 0.5;
    while (bpm < 70.0) bpm *= 2.0;

    const double confidence = clamp01(bestScore);
    if (smoothedBpm <= 0.0)
    {
        smoothedBpm = bpm;
        trackedTempoConfidence = confidence;
        return;
    }
    if (std::abs(bpm - smoothedBpm) < smoothedBpm * 0.05)
    {
        smoothedBpm = smoothedBpm * 0.8 + bpm * 0.2;
        trackedTempoConfidence = trackedTempoConfidence * 0.7 + confidence * 0.3;
    }
    else if (confidence >= 0.3)
    {
        smoothedBpm = bpm;
        trackedTempoConfidence = confidence;
    }
    else
    {
        trackedTempoConfidence = std::max(0.0, trackedTempoConfidence * 0.9);
    }
}

var NativeRealtimeAudioAnalyzer::snapshotToVar(const Snapshot& source) const
{
    Array<var> spectrum;
    for (const auto value : source.spectrum)
        spectrum.add(var(value));
    Array<var> features;
    for (const auto value : source.features)
        features.add(value);
    // the capture device's callback load and dropouts (SHOW CHECK machine health) [0.40.0]: JUCE's own atomics, read here
    // on the message thread; -1 for the Windows system-audio tap and with no device open
    const bool juceDevice = ! usingNativeSystemAudio.load(std::memory_order_acquire)
        && deviceManager.getCurrentAudioDevice() != nullptr;

    return makeObj({
        { "active", source.active },
        { "status", source.status },
        { "error", source.error },
        { "modelLoaded", source.modelLoaded },
        { "modelId", source.modelId },
        { "modelVersion", source.modelVersion },
        { "modelInputPath", source.modelInputPath },
        { "modelInputSha256", source.modelInputSha256 },
        { "modelInputBytes", jsonInt64(source.modelInputBytes) },
        { "modelArtifactPath", source.modelArtifactPath },
        { "modelArtifactSha256", source.modelArtifactSha256 },
        { "modelArtifactBytes", jsonInt64(source.modelArtifactBytes) },
        { "modelSelectionSource", source.modelSelectionSource },
        { "modelEventSource", source.modelEventSource },
        { "modelFrontEnd", source.modelFrontEnd },
        { "bundleId", source.bundleId },
        { "activationId", source.activationId },
        { "deviceName", source.deviceName },
        { "deviceType", source.deviceType },
        { "routeType", source.routeType },
        { "captureBackend", source.captureBackend },
        { "endpointId", source.endpointId },
        { "permission", source.permission },
        { "nativeSystemAudio", source.nativeSystemAudio },
        { "sampleRate", source.sampleRate },
        { "latencyMs", source.latencyMs },
        { "blockSize", source.blockSize },
        { "inputChannels", source.inputChannels },
        { "framesProcessed", static_cast<double>(source.framesProcessed) },
        { "silentFrames", static_cast<double>(source.silentFrames) },
        { "discontinuities", static_cast<double>(source.discontinuities) },
        { "callbackLoad", juceDevice ? deviceManager.getCpuUsage() : -1.0 },
        { "xruns", juceDevice ? deviceManager.getXRunCount() : -1 },
        { "analysisStreamGeneration", jsonInt64(source.analysisStreamGeneration) },
        { "analysisFrameIndex", jsonInt64(source.analysisFrameIndex) },
        { "startSample", jsonInt64(source.analysisFrameStartSample) },
        { "numSamples", jsonInt64(source.analysisFrameNumSamples) },
        { "onsetEventCount", jsonInt64(source.onsetEventCount) },
        { "drumsEventCount", jsonInt64(source.drumsEventCount) },
        { "analysisDiscontinuityCount", jsonInt64(source.analysisDiscontinuityCount) },
        { "queueOverflowDroppedFrames", jsonInt64(
            queueOverflowDroppedFramesTotal.load(std::memory_order_relaxed)) },
        { "sequentialStateResetCount", jsonInt64(source.sequentialStateResetCount) },
        { "discontinuityBeforeFrame", source.discontinuityBeforeFrame },
        { "continuityResetPending", exactDiscontinuityPending.load(std::memory_order_acquire) },
        { "levelDb", source.levelDb },
        { "peakDb", source.peakDb },
        { "signalRatio", source.signalRatio },
        { "spectralFlux", source.spectralFlux },
        { "tempoBpm", source.tempoBpm },
        { "datasetCaptureActive", source.datasetCaptureActive },
        { "datasetStatus", source.datasetStatus },
        { "datasetSessionId", source.datasetSessionId },
        { "datasetDirectory", source.datasetDirectory },
        { "datasetWavPath", source.datasetWavPath },
        { "datasetFeaturePath", source.datasetFeaturePath },
        { "datasetManifestPath", source.datasetManifestPath },
        { "datasetFeatureRecords", static_cast<double>(source.datasetFeatureRecords) },
        { "datasetDroppedFrames", static_cast<double>(source.datasetDroppedFrames) },
        { "featureNames", namesToVarArray({ "rms", "lowBand", "midBand", "highBand", "derivative", "zeroCrossing" }) },
        { "features", features },
        { "eventThresholds", pulseNet.eventThresholdsToVar() },
        { "eventThresholdProfile", pulseNet.eventThresholdProfileToVar() },
        { "values", source.values.toVar() },
        { "spectrumBands", kSpectrumBands },
        { "spectrumFMin", 31.0 },
        { "spectrumFMax", 16000.0 },
        { "spectrum", var(spectrum) },
    });
}

// ─── LTC (audio in) ─────────────────────────────────────────────────────────

void NativeRealtimeAudioAnalyzer::setLtcChannel(int zeroBasedChannel)
{
    const int clamped = zeroBasedChannel == strukture::timecode::kLtcAutoChannel ? zeroBasedChannel
        : zeroBasedChannel < 0 ? -1 : std::min(zeroBasedChannel, strukture::timecode::kLtcMaxAutoChannels - 1);
    if (ltcChannelIndex.exchange(clamped, std::memory_order_acq_rel) != clamped)
        for (auto& dec : ltcDecoders) dec.reset(0.0); // a new choice starts from clean bit streams
}

// Auto mode: the input whose decoder produced the newest frame. Fixed mode: that input.
int NativeRealtimeAudioAnalyzer::ltcWinnerIndex() const
{
    const int sel = ltcChannelIndex.load(std::memory_order_relaxed);
    if (sel != strukture::timecode::kLtcAutoChannel) return sel;
    int best = -1;
    double bestAt = 0.0;
    const int n = std::min(ltcActiveChannels.load(std::memory_order_relaxed), strukture::timecode::kLtcMaxAutoChannels);
    for (int ch = 0; ch < n; ++ch)
    {
        const auto st = ltcDecoders[static_cast<size_t>(ch)].status();
        if (st.frameCount > 0 && st.lastFrameAtMs > bestAt) { bestAt = st.lastFrameAtMs; best = ch; }
    }
    return best;
}

std::optional<strukture::timecode::LtcDecoder::Frame> NativeRealtimeAudioAnalyzer::latestLtcFrame() const
{
    const int w = ltcWinnerIndex();
    if (w < 0 || w >= strukture::timecode::kLtcMaxAutoChannels) return std::nullopt;
    return ltcDecoders[static_cast<size_t>(w)].latestFrame();
}

strukture::timecode::LtcInputStatus NativeRealtimeAudioAnalyzer::ltcInputStatus() const
{
    strukture::timecode::LtcInputStatus status;
    status.captureActive = active.load(std::memory_order_acquire);
    const int sel = ltcChannelIndex.load(std::memory_order_relaxed);
    status.autoChannel = sel == strukture::timecode::kLtcAutoChannel;
    const int w = ltcWinnerIndex();
    status.channel = w;
    if (w >= 0 && w < strukture::timecode::kLtcMaxAutoChannels) status.decoder = ltcDecoders[static_cast<size_t>(w)].status();
    if (status.autoChannel)
    {
        const int n = std::min(ltcActiveChannels.load(std::memory_order_relaxed), strukture::timecode::kLtcMaxAutoChannels);
        for (int ch = 0; ch < n; ++ch) status.channelLevels.push_back(ltcDecoders[static_cast<size_t>(ch)].status().level);
        // no frames anywhere yet: report the loudest input's decoder so the level readout is meaningful
        if (w < 0 && n > 0)
        {
            int loud = 0;
            for (int ch = 1; ch < n; ++ch) if (status.channelLevels[static_cast<size_t>(ch)] > status.channelLevels[static_cast<size_t>(loud)]) loud = ch;
            status.decoder = ltcDecoders[static_cast<size_t>(loud)].status();
        }
    }
    else if (sel >= 0 && sel < strukture::timecode::kLtcMaxAutoChannels)
    {
        status.channelLevels.push_back(ltcDecoders[static_cast<size_t>(sel)].status().level);
    }
    const ScopedLock lock(stateLock);
    status.deviceName = snapshotState.deviceName.toStdString();
    status.inputChannels = snapshotState.inputChannels;
    return status;
}
