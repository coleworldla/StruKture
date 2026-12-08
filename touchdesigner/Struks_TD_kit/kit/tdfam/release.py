"""Struks release helper: save a kit master as the family's portable .tox (TouchDesigner side).

A project's kit masters carry that project's setup. In POPtober, Link reads the rig's cue names and OSC, and the
Recorder renders kit_demo. The family's .tox files can't carry that setup: a node placed from the TAB menu in
another project would point at ops that aren't there. SavePortable copies the master and resets the
project-specific parameters to their defaults. It clears synced song data, saves the copy over
kit/<name>/<name>.tox (the family's Opfolder source) and deletes the copy, so the master itself is untouched.

    op('/poptober/kit/struks/release').module.SavePortable(op('/poptober/kit/strukture_link'))
"""
import os

PROJECT_PARS = {
    'strukture_link': ['Autosync', 'Followactive', 'Song', 'Songname', 'Bpm', 'Duration', 'Status', 'Inpattern',
                       'Outpattern', 'Rangestart', 'Rangeend', 'Rangesource', 'Gridcheck', 'Exporttime',
                       'Livesource', 'Livechop'],
    'strukture_recorder': ['Source', 'Outdir', 'Filename', 'Status', 'Progress', 'Lastfile', 'Lastcheck'],
}
SYNCED_DATS = {
    'strukture_link': ['song_json', 'keys_json', 'cues_json', 'grid_json'],
    'strukture_recorder': ['check'],
}


def tox_path(name):
    return os.path.join(project.folder, 'kit', name, name + '.tox')


def SavePortable(master):
    """Save `master` (a kit COMP) to its family .tox with project-specific settings reset. Returns the path."""
    name = master.name
    tmp = master.parent().create(baseCOMP, 'struks_release_tmp')
    try:
        copy = tmp.copy(master, name=name)
        for n in PROJECT_PARS.get(name, []):
            copy.par[n].reset()
        for n in SYNCED_DATS.get(name, []):
            copy.op(n).text = ''
        path = tox_path(name)
        copy.save(path)
        return path
    finally:
        tmp.destroy()
