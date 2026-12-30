"""表示されたページを基準に囲める範囲。"""

import pytest

from quri_chat_core.domain.value_objects.message_focus import PageBox


@pytest.mark.parametrize(
    "values", [(0.1, 0, 0.91, 1), (0, 0.5, 1, 0.51), (0, 0, 0, 1), (0, 0, 1, 0), (-0.1, 0, 1, 1)]
)
def test_ページをはみ出す範囲や面積のない範囲は作れない(values):
    with pytest.raises(ValueError):
        PageBox(*values)


def test_右下の端で丸め誤差を許す():
    PageBox(0.3, 0.3, 0.7000000000000002, 0.7000000000000002)
