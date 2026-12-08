"""The measured LightAct 4.16 curve adapter, vendored unchanged.

`curve_import.py`, `strukture_native.py` and the package schema are byte-for-byte
copies from the LightAct MCP repository (MIT, see LICENSE). They are the ONE
native writer StruKture ships: validation, native key encoding and the project
re-encode all happen in here, so what was measured against a real LightAct Save
is what runs. Do not edit them in place - change them upstream, re-run the
upstream tests, copy again and update VENDORED_SHA256 (tests/test_vendored.py
fails on any drift).

Everything StruKture adds - structured errors, the hardened publication
transaction, graph binding evidence, the static Notch parser - lives beside this
package, never inside it.
"""

VENDORED_FROM = "lightact-mcp 0.1.0 + WRITER_BUILDS 2026-10-05 (src/lightact_mcp, docs/schemas)"

VENDORED_SHA256 = {
    "curve_import.py": "e703c588807bc7353de070d6516dde954e6187ce1f5a42c5c960518b2903086c",
    "strukture_native.py": "6dfd7ce56d6959b4c0dc66c9576574679a97dd25f6cda8756e525698d3cbc8c9",
    "lightact.curve-import.v1.schema.json": "1eb31278e068b2c881c4036a679adf58b18b644eed66068ec468d116b21c43e7",
}
