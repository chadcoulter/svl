"""Type-directed lowering: the type layer must change the emitted WASM.

Every test here is a regression for a defect that produced *silently wrong* output:
an un-annotated `let x = 1.5` used to emit an i32 local holding an f64 literal (the text
parsed, the module failed validation), and `x + y` on two floats emitted `i32.add`.
"""
import pytest

from svl.compiler_wasm import compile_file_to_wasm
from svl.lexer import tokenize
from svl.parser_rd import parse
from svl.type_lowering import infer_types, type_to_valtype
from tests.conftest import run_main


def test_unannotated_float_local_lowers_to_f64(wasmtime_module):
    wat = compile_file_to_wasm(
        "module m { func main() type float { let x = 1.5 return x } }")
    # `let` bindings are scope-renamed (svl/scope.py), so the local is `$x__vN`; the
    # regression being tested is that its TYPE is f64, not its name.
    assert " f64)" in wat
    assert "f64.const 1.5" in wat
    from tests.conftest import run_main
    assert run_main(wasmtime_module, wat) == 1.5


def test_float_arithmetic_uses_f64_ops(wasmtime_module):
    wat = compile_file_to_wasm(
        "module m { func main() type float {"
        " let x: float = 1.5 let y: float = 2.5 return x + y } }")
    assert "f64.add" in wat
    assert "i32.add" not in wat
    from tests.conftest import run_main
    assert run_main(wasmtime_module, wat) == 4.0


def test_float_comparison_uses_f64_ops(wasmtime_module):
    wat = compile_file_to_wasm(
        "module m { func main() type int {"
        " let x: float = 1.5 let y: float = 2.5"
        " if x < y then { return 1 } else { return 0 } } }")
    assert "f64.lt" in wat
    from tests.conftest import run_main
    assert run_main(wasmtime_module, wat) == 1


def test_float_negation_uses_f64_neg(wasmtime_module):
    wat = compile_file_to_wasm(
        "module m { func main() type float { let x: float = 1.5 return -x } }")
    assert "f64.neg" in wat
    from tests.conftest import run_main
    assert run_main(wasmtime_module, wat) == -1.5


def test_mixed_int_float_is_a_compile_error():
    with pytest.raises(SyntaxError, match="mixed int and float"):
        compile_file_to_wasm(
            "module m { func main() type float {"
            " let x: float = 1.5 let y: int = 2 return x + y } }")


def test_unannotated_parameter_is_in_the_signature(wasmtime_module):
    """Un-annotated params used to be dropped from the function type entirely."""
    wat = compile_file_to_wasm(
        "module m { func f(x) type int { return x }"
        " func main() type int { return f(7) } }")
    assert "(param $x i32)" in wat
    from tests.conftest import run_main
    assert run_main(wasmtime_module, wat) == 7


def test_struct_copy_resolves_through_inference(wasmtime_module):
    """`let q = p` must carry p's struct type with no annotation and no literal."""
    wat = compile_file_to_wasm(
        "module m { struct P { x: int  y: int }"
        " func main() type int { let p: P = P{x: 1, y: 2} let q = p return q.y } }")
    from tests.conftest import run_main
    assert run_main(wasmtime_module, wat) == 2


def test_inferred_types_are_recorded():
    src = ("module m { func main() type float {"
           " let x = 1.5 let y: float = 2.5 let z = x + y return z } }")
    result = infer_types(parse(tokenize(src)))
    assert result.ok, result.errors
    assert type_to_valtype(result.local_type("main", "x")) == "f64"
    assert type_to_valtype(result.local_type("main", "z")) == "f64"


def test_unknown_type_falls_back_to_previous_behaviour():
    """A type the checker cannot classify must not change codegen."""
    assert type_to_valtype(None) is None
    src = "module m { func f(a) type int { return a } func main() type int { return f(1) } }"
    result = infer_types(parse(tokenize(src)))
    # `a` is an un-annotated parameter: it gets a type variable, which lowers to i32
    assert type_to_valtype(result.local_type("f", "a")) is None


def test_compilation_is_deterministic():
    src = ("module m { func main() type float {"
           " let x = 1.5 let y: float = 2.5 return x + y } }")
    assert compile_file_to_wasm(src) == compile_file_to_wasm(src)


def test_struct_int_field_holding_an_array_pointer(wasmtime_module):
    """Regression: an `int` field holding an array must be used as a raw data
    pointer, not as the handle's length word.  The struct initializer stores the
    payload (`handle + 4`), so indexing a field declared `int` is zero-based; the
    old code added the 4-byte header again and every element shifted by one word,
    so sums were wrong and `p.data[i] = x` wrote into the length slot.  `int` is
    a linear-memory pointer, so the base is the field value.
    """
    src = ("module m { struct B { data: int  tag: int }"
           " func main() type int {"
           " let a = [1, 2, 3]"
           " let b = B{data: a, tag: 100}"
           " let s = 0"
           " s += b.data[0]"
           " s += b.data[1] * 10"
           " s += b.data[2] * 100"
           " s += b.tag"
           " b.data[0] = 7"
           " b.tag = 999"
           " s += b.data[0]"
           " s += b.tag"
           " return s } }")
    # reads are 1, 2, 3 and tag 100 before the stores; after writing
    # data[0] = 7 and tag = 999 the reads back must see 7 and 999, and the
    # array field must not have been shifted by its header.
    assert run_main(wasmtime_module, compile_file_to_wasm(src)) == 1 + 20 + 300 + 100 + 7 + 999


def test_nested_struct_field_access_with_inner_array(wasmtime_module):
    """Regression: `x.b.data[i]` on a nested struct must resolve the intermediate
    struct type so the offset is looked up in B, not rejected."""
    src = ("module m { struct B { data: int } struct A { b: B  n: int }"
           " func main() type int {"
           " let a = [1,2,3]"
           " let x = A{b: B{data: a}, n: 7}"
           " let s = 0"
           " s += x.b.data[0]"
           " s += x.b.data[2] * 100"
           " s += x.n"
           " x.b.data[1] = 9"
           " s += x.b.data[1]"
           " return s } }")
    wat = compile_file_to_wasm(src)
    assert run_main(wasmtime_module, wat) == 317


def test_array_of_struct_index_then_field(wasmtime_module):
    """Regression: `arr.items[1].v` must resolve the element struct of an
    array-of-struct field so the offset can be computed."""
    src = ("module m { struct B { v: int } struct A { items: [B] }"
           " func main() type int {"
           " let b = [B{v: 5}, B{v: 6}]"
           " let arr = A{items: b}"
           " arr.items[1].v = 9"
           " return arr.items[1].v + arr.items[0].v } }")
    wat = compile_file_to_wasm(src)
    assert run_main(wasmtime_module, wat) == 14


def test_struct_float_fields_store_and_read_back(wasmtime_module):
    """Regression: storing through a float field must emit f64.store (not i32.store)
    and reading it back must load with f64.load; an i32 store would truncate 3.25."""
    src = ("module m { struct S { x: float  y: float }"
           " func main() type float {"
           " let s = S{x: 1.5, y: 2.5}"
           " s.x = 3.25"
           " s.y = 4.5"
           " return s.x + s.y } }")
    wat = compile_file_to_wasm(src)
    # The allocator helpers legitimately use i32.store, so scope the check to
    # the caller that holds the struct fields.
    main_wat = wat.split("(func $m$main", 1)[1].split("\n  )", 1)[0]
    assert "f64.store" in main_wat
    assert "f64.load" in main_wat
    assert "i32.store" not in main_wat
    assert abs(run_main(wasmtime_module, wat) - 7.75) < 1e-9


def test_struct_float_fields_read_through_a_parameter(wasmtime_module):
    """Regression: reading `p.x`/`p.y` on a parameter-typed struct must not fall
    back to a name-based layout guess; f64 fields must be loaded with f64.load.
    """
    src = ("module m { struct S { x: float y: float }"
           " func f(a: S) type float { return a.x * 2.0 + a.y }"
           " func main() type float {"
           " let s = S{x: 1.5, y: 2.5}"
           " return f(s) } }")
    wat = compile_file_to_wasm(src)
    assert "f64.load" in wat
    assert abs(run_main(wasmtime_module, wat) - 5.5) < 1e-9
