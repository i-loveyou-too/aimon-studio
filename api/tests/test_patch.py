import pytest

from studio.spec.patch import PatchError, apply_patch


def test_add_replace_remove_move_copy_test():
    doc = {"a": [1, 2], "b": {"c": 1}}
    out = apply_patch(doc, [
        {"op": "add", "path": "/a/-", "value": 3},
        {"op": "add", "path": "/a/0", "value": 0},
        {"op": "replace", "path": "/b/c", "value": 2},
        {"op": "copy", "from": "/b", "path": "/d"},
        {"op": "move", "from": "/a/0", "path": "/z"},
        {"op": "remove", "path": "/b"},
        {"op": "test", "path": "/d/c", "value": 2},
    ])
    assert out == {"a": [1, 2, 3], "d": {"c": 2}, "z": 0}
    assert doc == {"a": [1, 2], "b": {"c": 1}}  # input untouched


def test_escapes_and_errors():
    assert apply_patch({"a/b": 1, "m~n": 2}, [{"op": "replace", "path": "/a~1b", "value": 5},
                                              {"op": "remove", "path": "/m~0n"}]) == {"a/b": 5}
    for ops in ([{"op": "remove", "path": "/x"}], [{"op": "add", "path": "/a/9", "value": 1}],
                [{"op": "test", "path": "/a/0", "value": 9}], [{"op": "nope", "path": "/a"}],
                [{"op": "move", "from": "/a", "path": "/a/0"}], [{"op": "add", "path": "a", "value": 1}]):
        with pytest.raises(PatchError):
            apply_patch({"a": [1]}, ops)
