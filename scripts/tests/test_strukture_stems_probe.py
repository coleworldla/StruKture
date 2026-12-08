from __future__ import annotations

from types import SimpleNamespace

from scripts.strukture_stems_probe import pick_device


class FakeTensor:
    def __init__(self, fail: Exception | None) -> None:
        self.fail = fail

    def sum(self) -> "FakeTensor":
        return self

    def item(self) -> float:
        if self.fail is not None:
            raise self.fail
        return 8.0


def fake_torch(*, cuda: bool = True, cap=(12, 0), arch=("sm_80", "sm_90", "sm_120"), kernel_error: Exception | None = None,
               mps: bool = False):
    return SimpleNamespace(
        cuda=SimpleNamespace(
            is_available=lambda: cuda,
            get_device_capability=lambda index: cap,
            get_device_name=lambda index: "NVIDIA GeForce RTX 5090 Laptop GPU",
            get_arch_list=lambda: list(arch),
        ),
        ones=lambda n, device: FakeTensor(kernel_error),
        backends=SimpleNamespace(mps=SimpleNamespace(is_available=lambda: mps)),
    )


def test_a_card_with_kernels_in_the_build_runs_on_cuda() -> None:
    assert pick_device(fake_torch()) == ("cuda", "NVIDIA GeForce RTX 5090 Laptop GPU", "")


def test_a_card_of_a_generation_the_build_carries_runs_on_cuda() -> None:
    # an RTX 40 (sm_89) runs the build's sm_86 code: the arch list alone must not turn it away (review 0.52.2)
    assert pick_device(fake_torch(cap=(8, 9), arch=("sm_75", "sm_80", "sm_86", "sm_90", "sm_120")))[0] == "cuda"


def test_a_kernel_that_does_not_run_stays_on_the_cpu_with_the_reason() -> None:
    device, _, note = pick_device(fake_torch(kernel_error=RuntimeError("CUDA error: no kernel image is available\nmore")))
    assert device == "cpu"
    assert note == "the GPU did not run: CUDA error: no kernel image is available"


def test_no_cuda_reads_as_the_cpu_without_a_note() -> None:
    assert pick_device(fake_torch(cuda=False)) == ("cpu", "", "")


def test_apple_silicon_runs_on_mps() -> None:
    assert pick_device(fake_torch(cuda=False, mps=True)) == ("mps", "Apple GPU", "")


def test_a_torch_without_cuda_or_backends_reads_as_the_cpu() -> None:
    assert pick_device(SimpleNamespace()) == ("cpu", "", "")
