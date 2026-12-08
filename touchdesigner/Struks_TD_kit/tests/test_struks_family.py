"""kit/manifest.json + kit/tdfam/struks_config.json: the Struks TDFam family (TAB menu) stays in step with kit/."""
import json
from pathlib import Path

KIT = Path(__file__).resolve().parents[1] / 'kit'
MANIFEST = json.loads((KIT / 'manifest.json').read_text(encoding='utf-8'))
CONFIG = json.loads((KIT / 'tdfam' / 'struks_config.json').read_text(encoding='utf-8'))


def _scanned_toxes():
    """What TDFam's FileManager sees in Opfolder=kit: loose .tox files and .tox files one folder down."""
    found = {p.stem.lower(): p for p in KIT.glob('*.tox')}
    found.update({p.stem.lower(): p for p in KIT.glob('*/*.tox')})
    return found


def test_every_tox_in_the_kit_is_a_struks_operator_or_excluded():
    excluded = {k for k, v in CONFIG['tables']['os_incompatible'].items() if v.get('exclude')}
    unlisted = set(_scanned_toxes()) - set(MANIFEST) - excluded
    assert not unlisted, 'add these to kit/manifest.json or exclude them in the family config: %s' % unlisted


def test_every_manifest_entry_has_its_tox_and_a_complete_identity():
    toxes = _scanned_toxes()
    for key, entry in MANIFEST.items():
        info = entry['OpInfo']
        assert key in toxes, key
        assert info['op_type'] == info['op_name'] == key
        assert info['op_fam'] == 'Struks'
        assert info['op_label'] and info['op_group'] and info['summary']
        assert info['isFilter'] is False                     # every Struks node finds Link by parameter, not a wire


def test_group_mapping_matches_the_manifest_groups():
    groups = {op: g for g, ops in CONFIG['tables']['group_mapping'].items() for op in ops}
    assert groups == {k: v['OpInfo']['op_group'] for k, v in MANIFEST.items()}
