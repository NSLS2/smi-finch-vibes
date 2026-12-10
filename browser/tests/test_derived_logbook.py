from types import SimpleNamespace

import numpy as np
import pytest

from derived_logbook import array_page, browse


def test_logbook_pages_read_only_the_requested_array_region():
    values = np.arange(600).reshape(2, 300)
    reads = []

    def read(slice):
        reads.append(slice)
        return values[slice]

    node = SimpleNamespace(shape=values.shape, dtype=values.dtype,
                           structure=lambda: SimpleNamespace(dims=('event', 'q')), read=read)
    assert array_page(node, 0)['more']
    last = array_page(node, 3)
    assert not last['more']
    assert reads == [(0, slice(0, 256)), (1, slice(256, 300))]
    np.testing.assert_array_equal(last['values'], values[1, 256:])


@pytest.mark.parametrize('path', [['..'], ['../migration'], ['entry/child'], 'smi/derived'])
def test_logbook_rejects_paths_outside_derived(path):
    with pytest.raises(ValueError):
        browse(None, path, 0)
