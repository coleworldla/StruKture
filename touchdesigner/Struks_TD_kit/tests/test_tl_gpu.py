"""kit/strukture_timeline/tl_gpu.py: the GPU strip's figures. The NVIDIA library is a stand-in here (it fills the
same ctypes structures nvml.dll does); the fallback, the cell texts, the hot thresholds and the poll throttling are
checked without a card."""
import ctypes
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', 'kit', 'strukture_timeline'))
import tl_gpu as g  # noqa: E402

GB = 1073741824


class FakeNvml:
    """The functions of nvml.dll that tl_gpu calls, each writing through the ctypes pointer it is given."""

    def __init__(self, init=0, cards=1, name=b'NVIDIA GeForce RTX 5090 Laptop GPU', load=52, used=6.2, total=23.9,
                 mw=60400, temp=62, fail=()):
        self.calls = []
        fail = set(fail)

        def init_v2():
            self.calls.append('init')
            return init

        def handle(index, ref):
            self.calls.append(('handle', index))
            if index >= cards:
                return 2  # NVML_ERROR_INVALID_ARGUMENT
            ref._obj.value = 1000 + index
            return 0

        def get_name(dev, buf, n):
            buf.value = name
            return 0

        def util(dev, ref):
            if 'util' in fail:
                return 3
            ref._obj.gpu = load
            return 0

        def mem(dev, ref):
            if 'mem' in fail:
                return 3
            ref._obj.used, ref._obj.total = int(used * GB), int(total * GB)
            ref._obj.free = ref._obj.total - ref._obj.used
            return 0

        def power(dev, ref):
            if 'power' in fail:
                return 3
            ref._obj.value = mw
            return 0

        def temperature(dev, sensor, ref):
            if 'temp' in fail:
                return 3
            assert sensor == 0
            ref._obj.value = temp
            return 0

        self.nvmlInit_v2 = init_v2
        self.nvmlDeviceGetHandleByIndex_v2 = handle
        self.nvmlDeviceGetName = get_name
        self.nvmlDeviceGetUtilizationRates = util
        self.nvmlDeviceGetMemoryInfo = mem
        self.nvmlDeviceGetPowerUsage = power
        self.nvmlDeviceGetTemperature = temperature


def nvml(lib=None, index=0, present=True):
    loads = []

    def loader(path):
        loads.append(path)
        if lib is None:
            raise OSError('cannot load')
        return lib
    n = g.Nvml(index, paths=['X:/nvml.dll'], loader=loader, isfile=lambda p: present)
    n.loads = loads
    return n


PERF = {'msec': 16.4, 'fps': 60.0, 'ram_mb': 6873.8}


# ---- the library ----

def test_reads_the_card_in_process():
    lib = FakeNvml()
    n = nvml(lib)
    assert n.open() and n.why == '' and n.name == 'RTX 5090 Laptop GPU'
    r = n.read()
    assert r['load'] == 52 and abs(r['used'] - 6.2) < 1e-6 and abs(r['total'] - 23.9) < 1e-6
    assert r['power'] == 60.4 and r['temp'] == 62.0
    assert n.open() and n.loads == ['X:/nvml.dll'] and lib.calls.count('init') == 1  # opened once


def test_a_figure_the_card_refuses_is_none():
    n = nvml(FakeNvml(fail=('power', 'util')))
    assert n.open()
    r = n.read()
    assert r['power'] is None and r['load'] is None and r['temp'] == 62.0


def test_no_library_no_card_no_start():
    n = nvml(None, present=False)
    assert not n.open() and 'no NVIDIA library' in n.why and n.loads == []
    assert n.read() == {'load': None, 'used': None, 'total': None, 'temp': None, 'power': None}
    n = nvml(None)
    assert not n.open() and 'could not be used' in n.why
    n = nvml(FakeNvml(init=1))
    assert not n.open() and 'did not start' in n.why
    n = nvml(FakeNvml(cards=1), index=1)
    assert not n.open() and n.why == 'no NVIDIA card at GPU index 1'


def test_default_paths_are_the_drivers():
    p = g.nvml_paths()
    assert p[0].lower().endswith(os.path.join('system32', 'nvml.dll')) and p[1].endswith('nvml.dll')


# ---- the cells ----

def test_cell_texts():
    card = {'load': 52, 'used': 6.2, 'total': 23.9, 'temp': 62.0, 'power': 60.4}
    r = g.rows('RTX 5090 Laptop GPU', card, PERF, 60, 3, False)
    assert set(r) == set(g.KEYS)
    assert r['gpu'] == ('RTX 5090 Laptop GPU', 0.0, False)
    assert r['load'] == ('52 %', 0.52, False)
    assert r['vram'][0] == '6.2 / 23.9 GB' and abs(r['vram'][1] - 6.2 / 23.9) < 1e-9 and not r['vram'][2]
    assert r['temp'][0] == '62\u00b0C' and abs(r['temp'][1] - 32 / 60.0) < 1e-9
    assert r['power'] == ('60 W', 0.0, False)
    assert r['frame'][0] == '16.4 ms' and abs(r['frame'][1] - 16.4 / (1000 / 60.0)) < 1e-9 and not r['frame'][2]
    assert r['fps'] == ('60', 0.0, False) and r['ram'] == ('6.7 GB', 0.0, False) and r['drops'] == ('3', 0.0, False)


def test_without_a_reading_cells_say_na():
    r = g.rows('', {'load': None, 'used': None, 'total': None, 'temp': None, 'power': None}, {}, 60, 0, False)
    for k in ('gpu', 'load', 'vram', 'temp', 'power', 'frame', 'fps', 'ram'):
        assert r[k][0] == 'n/a' and r[k][1] == 0.0 and not r[k][2], (k, r[k])


def test_hot_thresholds():
    def hot(**kw):
        card = dict({'load': 10, 'used': 1.0, 'total': 10.0, 'temp': 50.0, 'power': 10.0}, **kw)
        return {k: v[2] for k, v in g.rows('x', card, PERF, 60, 0, False).items()}
    assert hot(load=90)['load'] and not hot(load=89)['load']
    assert hot(used=9.0)['vram'] and not hot(used=8.99)['vram']
    assert hot(temp=85.0)['temp'] and not hot(temp=84.0)['temp']
    assert g.rows('x', {'load': 120}, {}, 60, 0, False)['load'][1] == 1.0  # a bar never past full

    def perf_hot(msec, fps, rate=60):
        r = g.rows('x', {}, {'msec': msec, 'fps': fps}, rate, 0, False)
        return r['frame'][2], r['fps'][2], round(r['frame'][1], 9)
    assert perf_hot(16.6, 60) == (False, False, 0.996)
    assert perf_hot(17.0, 60)[0] and perf_hot(40.0, 60)[2] == 1.0
    assert not perf_hot(16.0, 54)[1] and perf_hot(16.0, 53)[1]  # under 90 % of the cook rate
    assert perf_hot(30.0, 30, rate=30) == (False, False, 0.9)  # the budget follows the cook rate
    assert g.rows('x', {}, {}, 60, 4, True)['drops'] == ('4', 0.0, True)


def test_mem_text():
    assert g.mem_text(None) == '' and g.mem_text(0.0) == '0 MB' and g.mem_text(412.4) == '412 MB'
    assert g.mem_text(1434.0) == '1.4 GB'


# ---- the monitor ----

def test_polls_twice_a_second_and_counts_drops():
    m = g.Monitor(nvml=nvml(FakeNvml()))
    assert m.tick(100, 0, 60)  # nothing polled yet
    m.poll(100, 60, lambda: PERF, lambda: None)
    assert not any(m.tick(f, 0, 60) for f in range(101, 130))
    assert m.tick(130, 0, 60)
    m.poll(130, 60, lambda: PERF, lambda: None)
    assert not m.tick(131, 0, 30) and m.tick(145, 0, 30)  # 30 fps: every 15 frames
    m.tick(131, 3, 60)
    assert m.drops == 3 and m.hot_until == 131 + 120
    m.poll(140, 60, lambda: PERF, lambda: None)
    assert m.rows['drops'] == ('3', 0.0, True)
    m.poll(260, 60, lambda: PERF, lambda: None)
    assert m.rows['drops'] == ('3', 0.0, False)  # highlighted for two seconds
    m.reset_drops(261)
    assert m.tick(262, 0, 60)  # shown at once
    m.poll(262, 60, lambda: PERF, lambda: None)
    assert m.rows['drops'] == ('0', 0.0, False)
    assert m.tick(10, 0, 60)  # absTime restarted: poll


def test_rev_moves_only_on_a_change():
    lib = FakeNvml()
    m = g.Monitor(nvml=nvml(lib))
    assert m.poll(0, 60, lambda: PERF, lambda: None) == list(g.KEYS) and m.rev == 1
    assert m.poll(30, 60, lambda: PERF, lambda: None) == [] and m.rev == 1
    assert m.poll(60, 60, lambda: dict(PERF, fps=59.0), lambda: None) == ['fps'] and m.rev == 2


def test_nvml_source_never_asks_the_slow_fallback():
    asked = []
    m = g.Monitor(nvml=nvml(FakeNvml()))
    m.poll(0, 60, lambda: PERF, lambda: asked.append(1))
    assert asked == [] and m.source == 'nvml'
    assert m.card == {'name': 'RTX 5090 Laptop GPU', 'source': 'nvml', 'loadPct': 52, 'vramUsedGb': 6.2,
                      'vramTotalGb': 23.9, 'tempC': 62.0, 'powerW': 60.4}


def test_fallback_without_nvml():
    asked = []

    def fallback():
        asked.append(1)
        return {'used_mb': 762.0, 'total_mb': 24504.2, 'temp': 61.0}
    m = g.Monitor(nvml=nvml(None, present=False))
    m.poll(0, 60, lambda: PERF, fallback)
    assert asked == [1] and m.source == 'td'
    r = m.rows
    assert r['gpu'][0] == 'GPU 0' and r['load'][0] == 'n/a' and r['power'][0] == 'n/a'
    assert r['vram'][0] == '0.7 / 23.9 GB' and r['temp'][0] == '61\u00b0C'
    assert m.card['source'] == 'td' and m.card['loadPct'] is None and m.card['powerW'] is None
    m.poll(30, 60, lambda: PERF, lambda: {'used_mb': None, 'total_mb': None, 'temp': -1.0})
    assert m.rows['vram'][0] == 'n/a'


def test_gpu_index_reopens():
    lib = FakeNvml(cards=2)
    m = g.Monitor(nvml=nvml(lib))
    m.poll(0, 60, lambda: PERF, lambda: None)
    m.set_index(1)
    assert m.nvml.index == 1 and m.tick(1, 0, 60)
    m.poll(1, 60, lambda: PERF, lambda: None)
    assert ('handle', 1) in lib.calls and m.source == 'nvml'
    m.set_index(1)
    assert not m.tick(2, 0, 60)  # the same index: nothing reopened


def test_structures_match_nvml():
    assert ctypes.sizeof(g._Util) == 8 and ctypes.sizeof(g._Mem) == 24
