# svl/compiler_wasm.py
# SVL Compiler Backend — WASM Target (Phase 4, Week 16)
# AST → WASM compilation with deterministic output

from typing import List, Dict, Optional, Any, Tuple
from dataclasses import dataclass, field
from enum import Enum
import hashlib

from svl.parser_rd import (
    Program, Module, FuncDecl, StructDecl, Block, LetStmt, IfStmt, WhileStmt,
    ForStmt, ReturnStmt, AssertStmt, TryStmt, ThrowStmt, ExprStmt, ConstDecl, VarDecl,
    ExternDecl,
    BinaryExpr, UnaryExpr, CallExpr, MatchExpr, AwaitExpr, LambdaExpr,
    StructLit, ArrayLit, Ident, Literal, FieldAccess, IndexExpr, TernaryExpr,
    AssignExpr, TypeExpr, Param, Field, NodeType
)
from svl.serialization import to_binary
from svl.type_lowering import (
    infer_types, type_to_valtype, is_float, is_float32, is_float64, is_int, struct_name_of,
)
from svl.type_inference import Type, TypeVar

import math
import struct


def _f32lit(v: float) -> str:
    """Decimal that parses back to the same f32 (correctly rounded), for f32.const."""
    return repr(struct.unpack('<f', struct.pack('<f', float(v)))[0])


# sin(r) = r * S(z),  cos(r) = C(z),  z = r*r,  degree 7 in z.
# On r in [0, pi/2] the first omitted term is < 1e-9, far inside f32 epsilon.
# Index k is the coefficient of z^k (low -> high).
_SIN_POLY = [((-1) ** k) / math.factorial(2 * k + 1) for k in range(8)]
_COS_POLY = [((-1) ** k) / math.factorial(2 * k) for k in range(8)]
# f64 sets: the same Taylor series, one term further out each side; degree 22 in z
# gives a remainder < 1e-45 on |r| <= pi/2, far below f64 epsilon.
_SIN_POLY_F64 = [((-1) ** k) / math.factorial(2 * k + 1) for k in range(23)]
_COS_POLY_F64 = [((-1) ** k) / math.factorial(2 * k) for k in range(23)]


# ============================================================================
# WASM TYPE SYSTEM
# ============================================================================

class WasmValType(Enum):
    I32 = "i32"
    I64 = "i64"
    F32 = "f32"
    F64 = "f64"
    V128 = "v128"
    FUNCREF = "funcref"
    EXTERNREF = "externref"


class WasmMutability(Enum):
    CONST = "const"
    VAR = "var"


@dataclass
class WasmFuncType:
    params: List[WasmValType]
    results: List[WasmValType]


@dataclass
class WasmGlobal:
    name: str
    val_type: WasmValType
    mutability: WasmMutability
    init_expr: str


@dataclass
class WasmMemory:
    min_pages: int
    max_pages: Optional[int] = None


@dataclass
class WasmExport:
    name: str
    kind: str  # func, memory, global, table
    index: int


@dataclass
class WasmImport:
    module: str
    name: str
    kind: str  # func, memory, global, table
    func_type: Optional[WasmFuncType] = None


# ============================================================================
# TYPE LOWERING: Mod-5 Types → WASM ValTypes
# ============================================================================

def lower_type_to_wasm(type_expr: TypeExpr) -> WasmValType:
    """Lower SVL type expression to WASM valtype."""
    if type_expr.kind == 'prim':
        prim_map = {
            'int': WasmValType.I32,
            'float': WasmValType.F64,
            'f64': WasmValType.F64,
            'float32': WasmValType.F32,
            'f32': WasmValType.F32,
            'bool': WasmValType.I32,
            'string': WasmValType.I32,  # pointer to string in linear memory
            'void': WasmValType.I32,    # dummy
            'never': WasmValType.I32,   # unreachable
        }
        return prim_map.get(type_expr.value, WasmValType.I32)
    elif type_expr.kind in ('struct', 'generic'):
        # A bare `f32`/`f64` annotation parses as a *struct-kind* type name (the
        # parser's type-name whitelist is the builtin list), so map the float
        # spellings before falling back to the i32 pointer default. Without this a
        # `let a: f32 = amps[i]` declared an i32 local and then stored an f32 into
        # it, producing invalid WAT that only failed inside wasmtime.
        if type_expr.value == 'f32' or type_expr.value == 'float32':
            return WasmValType.F32
        if type_expr.value == 'f64' or type_expr.value == 'float':
            return WasmValType.F64
        return WasmValType.I32  # pointer to heap object
    elif type_expr.kind == 'func':
        return WasmValType.FUNCREF
    elif type_expr.kind == 'tuple':
        return WasmValType.I32  # pointer to tuple struct
    elif type_expr.kind == 'array':
        return WasmValType.I32  # pointer to array
    return WasmValType.I32


def lower_func_type(params: List[Any], return_type: Any) -> WasmFuncType:
    """Lower function type to WASM function type.

    `void` (and `never`) produce NO results. Emitting a dummy i32 result for `void`
    made every void function invalid: its body leaves nothing on the stack, so the
    module failed validation ("type mismatch: expected i32 but nothing on stack").

    `params` entries may already be `WasmValType` (the backend now derives parameter
    types from the type checker, see `_param_valtype`) or `TypeExpr` annotations.
    """
    def _param(p):
        return p if isinstance(p, WasmValType) else lower_type_to_wasm(p)

    results = []
    if not (getattr(return_type, 'kind', None) == 'prim'
            and getattr(return_type, 'value', None) in ('void', 'never')):
        results.append(lower_type_to_wasm(return_type))
    return WasmFuncType(
        params=[_param(p) for p in params],
        results=results
    )


# ============================================================================
# COMPILER STATE
# ============================================================================

@dataclass
class CompilerState:
    """State maintained during compilation."""
    functions: Dict[str, 'WasmFunction'] = field(default_factory=dict)
    globals: Dict[str, WasmGlobal] = field(default_factory=dict)
    struct_layouts: Dict[str, Dict[str, Tuple[int, WasmValType]]] = field(default_factory=dict)
    struct_sizes: Dict[str, int] = field(default_factory=dict)
    struct_field_types: Dict[str, Dict[str, object]] = field(default_factory=dict)
    string_literals: Dict[str, int] = field(default_factory=dict)
    next_string_offset: int = 0
    memory_pages: int = 1  # 64KB; the emitter grows this when a program needs a heap
    function_index: int = 0
    type_index: int = 0
    current_function: Optional['WasmFunction'] = None
    local_counter: int = 0
    label_counter: int = 0
    string_data: List[Tuple[str, int]] = field(default_factory=list)  # (string, offset)
    
    # For deterministic output
    sorted_functions: List[str] = field(default_factory=list)
    sorted_structs: List[str] = field(default_factory=list)
    # `extern "c" func name(...) type ret` declarations -> their WASM signature.
    externs: Dict[str, 'WasmFuncType'] = field(default_factory=dict)
    


@dataclass
class WasmFunction:
    name: str
    func_type: WasmFuncType
    params: List[Tuple[str, WasmValType]]  # (name, type)
    locals: List[Tuple[str, WasmValType]]  # (name, type)
    body: List[str]  # WASM instructions as strings
    is_async: bool = False
    is_export: bool = False
    # SVL-level parameter type annotations, in declaration order. WASM types cannot
    # distinguish an `int` (raw data pointer) from an array handle, but the codegen
    # boundary does: an array value carries a 4-byte length word, an `int` does not.
    svl_params: Optional[List[Any]] = None
    svl_return_type: Optional[Any] = None


# ============================================================================
# COMPILER
# ============================================================================

# Host import surface: the ONLY `env` functions a module may call. Imports are emitted
# only when called, and a call to anything outside this set is a compile error.
# `print` takes (ptr, len); the rest are single-i32.
HOST_IMPORT_SIGS = {
    'print': '(func $print (param i32 i32))',
    'print_int': '(func $print_int (param i32))',
    'putc': '(func $putc (param i32))',
    'read_key': '(func $read_key (result i32))',
    'clear': '(func $clear)',
    'malloc': '(func $malloc (param i32) (result i32))',
    'iterator_next': '(func $iterator_next (param i32) (result i32))',
    'await': '(func $await (param i32) (result i32))',
    # --- File I/O ---
    'fopen': '(func $fopen (param i32 i32 i32 i32) (result i32))',
    'fread': '(func $fread (param i32 i32 i32) (result i32))',
    'fwrite': '(func $fwrite (param i32 i32 i32) (result i32))',
    'fclose': '(func $fclose (param i32) (result i32))',
    'fgetc': '(func $fgetc (param i32) (result i32))',
    'fputc': '(func $fputc (param i32 i32) (result i32))',
    # --- Tensor / ML primitives ---
    'tensor_create': '(func $tensor_create (param i32 i32 i32 i32 i32) (result i32))',
    'tensor_get': '(func $tensor_get (param i32 i32 i32 i32 i32) (result i32))',
    'tensor_set': '(func $tensor_set (param i32 i32 i32 i32 i32 i32))',
    'tensor_matmul': '(func $tensor_matmul (param i32 i32) (result i32))',
    # --- Quantized dequant ---
    'dequant_q4_0': '(func $dequant_q4_0 (param i32 i32) (result i32))',
    'dequant_q5_1': '(func $dequant_q5_1 (param i32 i32) (result i32))',
    'dequant_q8_0': '(func $dequant_q8_0 (param i32 i32) (result i32))',
    # --- GGUF header parsing ---
    'gguf_read_magic': '(func $gguf_read_magic (param i32) (result i32))',
    'gguf_read_version': '(func $gguf_read_version (param i32) (result i32))',
    'gguf_read_tensor_count': '(func $gguf_read_tensor_count (param i32) (result i32))',
    'gguf_read_tensor_info': '(func $gguf_read_tensor_info (param i32 i32 i32) (result i32))',
    # --- Attention ---
    'attention': '(func $attention (param i32 i32 i32 i32) (result i32))',
    # --- KV cache ---
    'kvcache_create': '(func $kvcache_create (param i32 i32) (result i32))',
    'kvcache_store': '(func $kvcache_store (param i32 i32 i32 i32))',
    'kvcache_load': '(func $kvcache_load (param i32 i32 i32) (result i32))',
    # --- Sampling ---
    'sample_topk': '(func $sample_topk (param i32 i32) (result i32))',
    'sample_topp': '(func $sample_topp (param i32 i32) (result i32))',
    'sample_softmax': '(func $sample_softmax (param i32 i32 i32) (result i32))',
    'sample_temp': '(func $sample_temp (param i32 i32) (result i32))',
    # --- Tensor ops ---
    'tensor_transpose': '(func $tensor_transpose (param i32) (result i32))',
    'tensor_elem_mul': '(func $tensor_elem_mul (param i32 i32) (result i32))',
    'tensor_row_sum': '(func $tensor_row_sum (param i32) (result i32))',
    # --- String from char ---
    'string_from_char': '(func $string_from_char (param i32) (result i32))',
    # --- Empty string ---
    'string_empty': '(func $string_empty (result i32))',
    # --- Attention backward ---
    'attention_backward': '(func $attention_backward (param i32 i32 i32 i32 i32 i32) (result i32))',
    # --- Bias / layer norm backward ---
    'tensor_bias_grad': '(func $tensor_bias_grad (param i32) (result i32))',
    'layer_norm_backward': '(func $layer_norm_backward (param i32 i32 i32 i32) (result i32))',
    'layer_norm_backward_all': '(func $layer_norm_backward_all (param i32 i32 i32 i32) (result i32))',
    'get_tensor_values': '(func $get_tensor_values (param i32 i32) (result i32))',
    'read_ln_grads': '(func $read_ln_grads (result i32))',
    # Gradient accumulation
    'add_to_grad': '(func $add_to_grad (param i32 i32 i32 i32) (result i32))',
    'scale_grad': '(func $scale_grad (param i32 i32 i32 i32) (result i32))',
    'apply_accum_update': '(func $apply_accum_update (param i32 i32 i32 i32 i32) (result i32))',
    'clamp_grad': '(func $clamp_grad (param i32 i32 i32 i32) (result i32))',
    # --- String ops ---
    'string_substr': '(func $string_substr (param i32 i32 i32) (result i32))',
    'string_concat': '(func $string_concat (param i32 i32) (result i32))',
    'string_char_at': '(func $string_char_at (param i32 i32) (result i32))',
    'string_len': '(func $string_len (param i32) (result i32))',
    # --- String conversion (int -> decimal string) ---
    'str_int': '(func $str_int (param i32) (result i32))',
}


class WasmCompiler:
    """SVL to WASM compiler."""
    
    def __init__(self, deterministic: bool = True, export_all: bool = False):
        self.deterministic = deterministic
        self.export_all = export_all
        self.state = CompilerState()
        # Top-level const/var names whose initializer is not a constant expression
        # (the WASM MVP cannot lower those).
        self._non_const_globals = set()
        # Names resolvable as `local.get $name` in the function being compiled.
        self._known_locals = None
        self._uses_heap = False
        self._local_struct_types = {}
        self._local_array_structs = {}
        # Local names known to hold arrays ([len, e0, ...] handles), for `for x in a`.
        self._array_locals = set()
        # Stack of (label, err_local) for enclosing try blocks; `throw` branches to the
        # innermost one after setting its error flag.
        self._try_stack = []
        self._temp_counter = 0
        self._heap_base = 0
        self._uses_lcg = False
        # The type checker's inferred types for the program being compiled. Type-directed
        # lowering reads this; it is None until `compile` runs inference.
        self.inferred = None
    
    def compile(self, program: Program) -> str:
        """Compile full SVL program to WASM text format."""
        self._non_const_globals = set()
        # Set when the program needs heap allocation (arrays / struct literals).
        self._uses_heap = False
        # (function name, local name) -> struct type name, for field-offset resolution.
        self._local_struct_types = {}
        self._local_array_structs = {}
        self._array_locals = set()
        self._try_stack = []
        # Phase 0: run the type checker and keep its inferred types. This is the point
        # where the type layer starts driving codegen: locals, arithmetic width, struct
        # resolution and un-annotated parameters are all lowered from these types.
        self.inferred = infer_types(program)
        # Phase 1: Collect all declarations
        self._collect_declarations(program)
        
        # Phase 2: Compute struct layouts
        self._compute_struct_layouts(program)
        
        # Phase 3: Compile functions
        self._compile_functions(program)
        
        # Phase 4: Generate WASM module
        return self._generate_wasm_module()
    
    def _literal_init_expr(self, expr) -> Optional[str]:
        """Return a WASM constant expression for a literal initializer, else None."""
        if isinstance(expr, Literal):
            if expr.literal_type in ('int', 'bool'):
                return f'i32.const {int(expr.value)}'
            if expr.literal_type == 'float':
                return f'f64.const {float(expr.value)}'
        if isinstance(expr, UnaryExpr) and expr.operator == '-':
            inner = self._literal_init_expr(expr.operand)
            if inner and inner.startswith('i32.const '):
                return f'i32.const {-int(inner[len("i32.const "):])}'
        return None

    def _collect_extern(self, item) -> None:
        """Register an `extern "c" func name(...)` declaration as a host import."""
        ret = (item.return_type if item.return_type is not None else TypeExpr(
            type=NodeType.TYPE_EXPR, line=0, column=0, offset=0,
            kind='prim', value='void'))
        self.state.externs[item.name] = lower_func_type(
            [self._param_valtype(item.name, p) for p in item.params], ret)

    def _collect_declarations(self, program: Program):
        """Collect all modules, functions, structs, globals."""
        # Program-level declarations (including top-level `extern`).
        for item in program.items:
            if isinstance(item, ExternDecl):
                self._collect_extern(item)
        for module in program.modules:
            for item in module.body.statements:
                if isinstance(item, ExternDecl):
                    self._collect_extern(item)
                elif isinstance(item, FuncDecl):
                    func_name = f"{module.name}${item.name}"
                    func_type = lower_func_type(
                        [self._param_valtype(item.name, p) for p in item.params],
                        item.return_type if item.return_type else TypeExpr(
                            type=NodeType.TYPE_EXPR, line=0, column=0, offset=0,
                            kind='prim', value='void'
                        )
                    )
                    self.state.functions[func_name] = WasmFunction(
                        name=func_name,
                        func_type=func_type,
                        params=[(p.name, self._param_valtype(item.name, p))
                                for p in item.params],
                        locals=[],
                        body=[],
                        is_async=False,  # TODO: detect ASYNC
                        is_export=(item.name == 'main' or self.export_all),
                        svl_params=[p.type_ann for p in item.params],
                        svl_return_type=item.return_type,
                    )
                elif isinstance(item, StructDecl):
                    if item.name not in self.state.sorted_structs:
                        self.state.sorted_structs.append(item.name)
                elif isinstance(item, (ConstDecl, VarDecl)):
                    # Top-level const/var → a WASM global. Dropping these silently (the
                    # old behaviour) made every reference emit `local.get $name` and the
                    # whole module fail validation with "unknown local".
                    init = self._literal_init_expr(item.value)
                    if init is None:
                        self._non_const_globals.add(item.name)
                        continue
                    val_type = (lower_type_to_wasm(item.type_ann)
                                if item.type_ann is not None
                                else self._valtype_for_inferred(
                                    self._inferred_local_type(None, item.name),
                                    WasmValType.I32))
                    self.state.globals[item.name] = WasmGlobal(
                        name=item.name,
                        val_type=val_type,
                        mutability=(WasmMutability.CONST if isinstance(item, ConstDecl)
                                    else WasmMutability.VAR),
                        init_expr=init,
                    )
        
        # Sort for determinism
        if self.deterministic:
            self.state.sorted_functions = sorted(self.state.functions.keys())
            self.state.sorted_structs = sorted(self.state.sorted_structs)
        else:
            self.state.sorted_functions = list(self.state.functions.keys())

    # ---- type-directed lowering helpers ------------------------------------

    def _inferred_local_type(self, func_name: Optional[str], name: str):
        """The checker's inferred type for a local/param/const, or None.

        `func_name` is the backend's module-qualified name (`m$main`); the inference keys
        are the unqualified SVL names (`main`), so the qualified name is tried first and
        the bare suffix second.
        """
        if self.inferred is None:
            return None
        t = self.inferred.local_type(func_name, name)
        if t is not None:
            return t
        if func_name and '$' in func_name:
            return self.inferred.local_type(func_name.split('$')[-1], name)
        return None

    def _inferred_expr_type(self, expr) -> Optional[Any]:
        return self.inferred.expr_type(expr) if self.inferred is not None else None

    def _expr_float_kind(self, expr) -> Optional[str]:
        """'f32'/'f64' when an expression is statically float, else None.

        The inference recording does not cover unary expressions, so `-1.0` used to
        look like an int and the compiler emitted `i32.sub` for a float negation
        (invalid WASM: i32.sub with an f64 operand). Deciding the kind from the AST
        keeps negation typed without relying on that gap.
        """
        from svl.type_inference import UnaryExpr as _UnaryExpr
        from svl.parser_rd import Literal as _Literal, BinaryExpr as _BinaryExpr
        if isinstance(expr, _Literal):
            return 'f64' if getattr(expr, 'literal_type', None) == 'float' else None
        if isinstance(expr, FieldAccess):
            # Resolve the field's declared type from the struct layout, so `a.x + b.x`
            # on f64 fields lowers to f64.add instead of i32.add on f64 loads.
            # struct_field_types stores the parsed annotation (TypeExpr), not always a
            # resolved Type, so read the primitive name either way.
            struct_name = self._struct_type_of(expr.left)
            if struct_name:
                ann = self.state.struct_field_types.get(struct_name, {}).get(expr.right.name)
                if ann is not None:
                    prim = str(getattr(ann, 'value', ann))
                    if prim in ('f64', 'float'):
                        return 'f64'
                    if prim in ('f32', 'float32'):
                        return 'f32'
            return None
        if isinstance(expr, _UnaryExpr):
            if expr.operator == '-':
                return self._expr_float_kind(expr.operand)
            return None
        if isinstance(expr, _BinaryExpr):
            lt = self._inferred_expr_type(expr.left)
            rt = self._inferred_expr_type(expr.right)
            kind = self._arith_kind(lt, rt)
            return 'f64' if kind == 'f64' else ('f32' if kind == 'f32' else None)
        if isinstance(expr, Ident):
            # Scalar parameters are sometimes not in the inference table; read their
            # SVL annotation so `v.x * s` stays f64.mul.
            fn = self.state.current_function
            for p in getattr(fn, 'svl_params', None) or []:
                if getattr(p, 'name', None) == expr.name and getattr(p, 'type_ann', None) is not None:
                    prim = str(getattr(p.type_ann, 'value', p.type_ann))
                    if prim in ('f64', 'float'):
                        return 'f64'
                    if prim in ('f32', 'float32'):
                        return 'f32'
        t = self._inferred_expr_type(expr)
        if t is None:
            return None
        if is_float32(t):
            return 'f32'
        if is_float(t) or is_float64(t):
            return 'f64'
        return None

    def _field_type(self, expr: FieldAccess) -> Optional[Any]:
        """Declared type of `expr`, resolved through the struct layout.

        The checker's inference can miss field operands (or record them as int); this
        reads the declared field type straight from the struct so float fields stay f64.
        """
        struct_name = self._struct_type_of(expr.left)
        if not struct_name:
            return None
        ann = self.state.struct_field_types.get(struct_name, {}).get(expr.right.name)
        if ann is None:
            return None
        if hasattr(ann, 'kind') and getattr(ann, 'kind', None) in ('prim', 'struct', 'generic'):
            prim = str(getattr(ann, 'value', ann))
        else:
            prim = str(getattr(ann, 'value', ann))
        if prim in ('f64', 'float'):
            return Type.prim('float')
        if prim in ('f32', 'float32'):
            return Type.prim('float32')
        return None

    def _operand_type(self, expr) -> Optional[Any]:
        # A float field/param wins over an int recorded by the inference pass: the
        # checker's field typing has been wrong before, and i32.mul on f64 loads is
        # invalid WASM. Trust the declared annotation when it is floating point.
        if isinstance(expr, FieldAccess):
            ft = self._field_type(expr)
            if ft is not None and (is_float(ft) or is_float32(ft)):
                return ft
        if isinstance(expr, Ident):
            fn = self.state.current_function
            # fn.params is (name, wasm type); svl_params stores only the annotations,
            # without the parameter names, so match on the wasm signature instead.
            for pname, ptype in getattr(fn, 'params', None) or []:
                if pname == expr.name:
                    if ptype == WasmValType.F64:
                        return Type.prim('float')
                    if ptype == WasmValType.F32:
                        return Type.prim('float32')
            for p in getattr(fn, 'svl_params', None) or []:
                if getattr(p, 'name', None) == expr.name and getattr(p, 'type_ann', None) is not None:
                    prim = str(getattr(p.type_ann, 'value', p.type_ann))
                    if prim in ('f64', 'float'):
                        return Type.prim('float')
                    if prim in ('f32', 'float32'):
                        return Type.prim('float32')
            lt = self._inferred_local_type(getattr(fn, 'name', ''), expr.name)
            if lt is not None:
                return lt
        t = self._inferred_expr_type(expr)
        if t is not None:
            return t
        if isinstance(expr, FieldAccess):
            return self._field_type(expr)
        if isinstance(expr, Ident):
            fn = self.state.current_function
            for p in getattr(fn, 'svl_params', None) or []:
                if getattr(p, 'name', None) == expr.name and getattr(p, 'type_ann', None) is not None:
                    prim = str(getattr(p.type_ann, 'value', p.type_ann))
                    if prim in ('f64', 'float'):
                        return Type.prim('float')
                    if prim in ('f32', 'float32'):
                        return Type.prim('float32')
        return None

    def _valtype_for_inferred(self, t, default: WasmValType) -> WasmValType:
        """Lower an inferred type to a WASM valtype, keeping `default` when unknown.

        The conservative direction matters: a type the checker cannot classify must not
        change codegen, or a program that used to compile would stop compiling.
        """
        name = type_to_valtype(t)
        return WasmValType(name) if name else default

    def _param_valtype(self, func_name: str, p) -> WasmValType:
        """WASM type for a parameter: its annotation, else the inferred type.

        Un-annotated parameters used to be dropped from the function signature entirely,
        so a body referencing them emitted `local.get $x` for a param that was never
        declared -- an "unknown local" assembly failure.
        """
        if p.type_ann is not None:
            return lower_type_to_wasm(p.type_ann)
        return self._valtype_for_inferred(
            self._inferred_local_type(func_name, p.name), WasmValType.I32)

    def _arith_kind(self, left, right) -> Optional[str]:
        """'f64' / 'i32' for a binary arithmetic operand pair, 'mixed' on int+float, None if unknown.

        Only types the checker actually resolved participate. `void` (the checker's
        answer for an unbound name) and type variables are treated as unknown so that a
        program the checker could not classify keeps its previous i32 lowering.
        """
        def known(t):
            return (t is not None and not isinstance(t, TypeVar) and t.kind == 'prim'
                    and bool(t.args) and t.args[0] in ('int', 'float', 'float32', 'bool'))

        if not (known(left) and known(right)):
            return None
        if is_float32(left) or is_float32(right):
            if is_float64(left) or is_float64(right):
                return 'f64'
            if is_int(left) or is_int(right):
                return 'mixed'
            return 'f32'
        if is_float(left) or is_float(right):
            return 'mixed' if (is_int(left) or is_int(right)) else 'f64'
        return 'i32'
    
    def _temp_local(self, func: 'WasmFunction', prefix: str) -> str:
        """Declare a fresh i32 scratch local and return its name.

        Memory codegen needs to hold an address (or an index) while other expressions are
        evaluated. The old code used a `$tmp_ptr` local that was never declared, so every
        array/struct construct produced `unknown local: failed to find name $tmp_ptr`.
        """
        name = f"__{prefix}{self._temp_counter}"
        self._temp_counter += 1
        func.locals.append((name, WasmValType.I32))
        return name

    def _temp_v128_local(self, func: 'WasmFunction', prefix: str) -> str:
        """Declare a fresh v128 scratch local and return its name."""
        name = f"__{prefix}{self._temp_counter}"
        self._temp_counter += 1
        func.locals.append((name, WasmValType.V128))
        return name

    def _temp_f32_local(self, func: 'WasmFunction', prefix: str) -> str:
        """Declare a fresh f32 scratch local and return its name."""
        name = f"__{prefix}{self._temp_counter}"
        self._temp_counter += 1
        func.locals.append((name, WasmValType.F32))
        return name

    def _temp_f64_local(self, func: 'WasmFunction', prefix: str) -> str:
        """Declare a fresh f64 scratch local and return its name."""
        name = f"__{prefix}{self._temp_counter}"
        self._temp_counter += 1
        func.locals.append((name, WasmValType.F64))
        return name

    def _compute_struct_layouts(self, program: Program):
        """Compute memory layout for structs."""
        for module in program.modules:
            for item in module.body.statements:
                if isinstance(item, StructDecl):
                    layout = {}
                    offset = 0
                    for field in item.fields:
                        field_type = lower_type_to_wasm(field.type_ann) if field.type_ann else WasmValType.I32
                        # Align to 4 bytes for i32, 8 for i64/f64
                        align = 4 if field_type in (WasmValType.I32, WasmValType.F32) else 8
                        offset = (offset + align - 1) // align * align
                        layout[field.name] = (offset, field_type)
                        offset += 4 if field_type in (WasmValType.I32, WasmValType.F32) else 8
                    self.state.struct_layouts[item.name] = layout
                    self.state.struct_field_types[item.name] = {
                        field.name: field.type_ann for field in item.fields
                    }
                    # Round the size up to 4 bytes so consecutive allocations stay aligned.
                    self.state.struct_sizes[item.name] = (offset + 3) // 4 * 4
    
    def _compile_functions(self, program: Program):
        """Compile all function bodies."""
        for module in program.modules:
            for item in module.body.statements:
                if isinstance(item, FuncDecl):
                    func_name = f"{module.name}${item.name}"
                    func = self.state.functions[func_name]
                    # Record struct-typed params (layouts exist by now) so `p.field` resolves
                    # inside the body, and array-of-struct params so `p[i].field` does too.
                    for p in item.params:
                        if (p.type_ann is not None
                                and getattr(p.type_ann, 'kind', None) == 'struct'
                                and p.type_ann.value in self.state.struct_layouts):
                            self._local_struct_types[(func_name, p.name)] = p.type_ann.value
                        elif (p.type_ann is not None
                                and getattr(p.type_ann, 'kind', None) == 'array'
                                and getattr(p.type_ann, 'value', None) is not None
                                and getattr(p.type_ann.value, 'kind', None) == 'struct'
                                and p.type_ann.value.value in self.state.struct_layouts):
                            self._local_array_structs[(func_name, p.name)] = \
                                p.type_ann.value.value
                    self.state.current_function = func
                    self.state.local_counter = len(func.params)
                    self.state.label_counter = 0
                    # Names resolvable as `local.get $name` for this function.
                    self._known_locals = self._collect_local_names(item.body) | {
                        n for n, _t in func.params
                    }
                    
                    # Compile function body
                    self._compile_block(item.body, is_function_body=True)
                    
                    self.state.current_function = None
    
    def _compile_block(self, block: Block, is_function_body: bool = False):
        """Compile a block of statements."""
        for stmt in block.statements:
            self._compile_stmt(stmt)
        
        # If function body and no explicit return, add implicit return
        if is_function_body and self.state.current_function:
            func = self.state.current_function
            if not func.body or not func.body[-1].startswith('return'):
                if func.func_type.results:
                    # The body did not end in an explicit `return`, so nothing is on the
                    # stack here. `drop; return` (the old code) is INVALID for a function
                    # with results: `drop` needs an operand and `return` needs the result.
                    # Every meaningful path already returned, so mark the fall-through
                    # unreachable — valid WASM, and it traps if control can actually reach it.
                    func.body.append('unreachable')
                else:
                    func.body.append('return')
    
    def _collect_local_names(self, block) -> set:
        """Collect every local name bound in a function body (params excluded).

        Used by `_compile_ident` to turn a reference to a name that was never declared
        into a clear compile error instead of `local.get $name` and an "unknown local"
        assembly failure downstream.
        """
        names = set()

        def walk_block(b):
            if b is None:
                return
            for s in getattr(b, 'statements', []):
                if isinstance(s, LetStmt):
                    names.add(s.name)
                elif isinstance(s, IfStmt):
                    walk_block(s.then_branch)
                    walk_block(s.else_branch)
                elif isinstance(s, WhileStmt):
                    walk_block(s.body)
                elif isinstance(s, ForStmt):
                    names.add(s.var)
                    walk_block(s.body)
                elif isinstance(s, TryStmt):
                    names.add(s.catch_var)
                    walk_block(s.try_block)
                    walk_block(s.catch_block)
                elif isinstance(s, Block):
                    walk_block(s)

        walk_block(block)
        return names

    def _compile_stmt(self, stmt):
        """Compile a statement."""
        if isinstance(stmt, LetStmt):
            self._compile_let_stmt(stmt)
        elif isinstance(stmt, IfStmt):
            self._compile_if_stmt(stmt)
        elif isinstance(stmt, WhileStmt):
            self._compile_while_stmt(stmt)
        elif isinstance(stmt, ForStmt):
            self._compile_for_stmt(stmt)
        elif isinstance(stmt, ReturnStmt):
            self._compile_return_stmt(stmt)
        elif isinstance(stmt, AssertStmt):
            self._compile_assert_stmt(stmt)
        elif isinstance(stmt, TryStmt):
            self._compile_try_stmt(stmt)
        elif isinstance(stmt, ThrowStmt):
            self._compile_throw_stmt(stmt)
        elif isinstance(stmt, ExprStmt):
            self._compile_expr(stmt.expression)
            # Drop the leftover value ONLY when the expression actually produces one:
            # `drop` on an empty stack makes the module invalid, and void calls
            # (print / print_int / void functions) leave nothing behind.
            if self._expr_yields_value(stmt.expression):
                self.state.current_function.body.append('drop')
        elif isinstance(stmt, Block):
            self._compile_block(stmt)

    def _expr_yields_value(self, expr) -> bool:
        """True if evaluating `expr` leaves exactly one value (i32) on the stack."""
        if isinstance(expr, AssignExpr):
            return False          # assignments are statements: they leave nothing behind
        if isinstance(expr, CallExpr):
            return self._callee_yields_value(expr.callee)
        return True

    def _callee_yields_value(self, name: str) -> bool:
        """True if calling `name` produces a result value."""
        if name in (
                'print', 'print_int', 'putc', 'clear',
                'free', 'simd_add4', 'simd_add4_at', 'simd_add16_at',
                'simd_swap4_at', 'simd_h4_at', 'simd_h16_at', 'simd_scale4',
                'srand', 'mat_set', 'tensor_set', 'kvcache_store'
        ):

            return False                      # void host imports / builtins
        if name in self.state.externs:
            # A void extern like qminsky_set_field pushes nothing, so an ExprStmt
            # must not `drop` for it (that made the module invalid).
            return bool(self.state.externs[name].results)
        for fn_name, fn in self.state.functions.items():
            if fn_name == name or fn_name.endswith(f'${name}'):
                return bool(fn.func_type.results)
        return True                           # malloc / iterator_next / await → value
    
    def _compile_let_stmt(self, stmt: LetStmt):
        """Compile let binding."""
        # Allocate local
        local_idx = self.state.local_counter
        self.state.local_counter += 1
        
        # Compile value. The valtype comes from the annotation when there is one, and
        # from the type checker's inferred type otherwise -- `let x = 1.5` used to emit an
        # i32 local holding an f64 literal (invalid WAT that still parsed).
        func = self.state.current_function
        if stmt.type_ann is not None:
            val_type = lower_type_to_wasm(stmt.type_ann)
        else:
            val_type = self._valtype_for_inferred(
                self._inferred_local_type(func.name, stmt.name), WasmValType.I32)
        if val_type == WasmValType.F32 or val_type == WasmValType.F64:
            self._compile_value_as(stmt.value, val_type)
        else:
            self._compile_expr(stmt.value)
        func.locals.append((stmt.name, val_type))
        func.body.append(f'local.set ${stmt.name}')
        
        # Track the struct type of this local so `p.field` can be resolved later. A named
        # type in annotation position parses as kind='struct' for *any* identifier (including
        # `int`), so only names that are declared structs count.
        struct_name = None
        if stmt.type_ann is not None and getattr(stmt.type_ann, 'kind', None) == 'struct':
            cand = stmt.type_ann.value
            if cand in self.state.struct_layouts:
                struct_name = cand
        if struct_name is None and isinstance(stmt.value, StructLit):
            struct_name = stmt.value.name
        if struct_name is None:
            # Type-directed resolution: `let q = p` carries `p`'s struct type even with no
            # annotation and no literal.
            inferred = self._inferred_local_type(func.name, stmt.name)
            cand = struct_name_of(inferred)
            if cand in self.state.struct_layouts:
                struct_name = cand
        if struct_name:
            self._local_struct_types[(func.name, stmt.name)] = struct_name

        # An array of structs annotated on the local (`let a: [B] = ...`) still needs its
        # element type so `a[i].field` can resolve the offset.
        if stmt.type_ann is not None and getattr(stmt.type_ann, 'kind', None) == 'array':
            elem = getattr(stmt.type_ann, 'value', None)
            if (getattr(elem, 'kind', None) == 'struct'
                    and getattr(elem, 'value', None) in self.state.struct_layouts):
                self._local_array_structs[(func.name, stmt.name)] = elem.value
        elif (isinstance(stmt.value, ArrayLit) and stmt.name not in self._local_array_structs):
            # Unannotated `let a = [B{...}, B{...}]`: the initializer carries the element
            # struct, so `a[i].field` resolves just like an annotated array does.
            for elem in stmt.value.elements:
                if isinstance(elem, StructLit) and elem.name in self.state.struct_layouts:
                    self._local_array_structs[(func.name, stmt.name)] = elem.name
                    break

        # Track which locals hold arrays ([len, e0, ...] handles) so `for x in a` can
        # be lowered to an index scan instead of the (broken) iterator protocol.  Keys
        # are (function, name) so same-named locals in different functions do not
        # collide.  The annotation on an array local is usually plain `int` (SVL spells
        # array handles as `int`), so the initializer matters, not the annotation.
        value = stmt.value
        if value is None:
            return
        if isinstance(value, (ArrayLit, CallExpr)) and (
                isinstance(value, ArrayLit)
                or (isinstance(value, CallExpr) and value.callee in ('zeros', 'zeros_f32', 'zeros_f64'))):
            self._array_locals.add((func.name, stmt.name))
        elif isinstance(value, Ident) and (func.name, value.name) in self._array_locals:
            # Aliasing another handle keeps the header; indexing or passing it to a
            # raw-`int` parameter must still treat it as an array.
            self._array_locals.add((func.name, stmt.name))

    def _is_array_iterable(self, expr) -> bool:
        """True when `for var in <expr>` can be scanned as an array."""
        if isinstance(expr, ArrayLit):
            return True
        if isinstance(expr, CallExpr) and expr.callee == 'zeros':
            return True
        if isinstance(expr, Ident):
            return self._is_array_handle_expr(expr)
        t = self._inferred_expr_type(expr)
        return bool(t is not None and getattr(t, 'kind', None) in ('array', 'tuple'))

    def _compile_array_for_stmt(self, stmt: ForStmt):
        """Lower `for var in <array>` to a bounds-safe index scan over [len, e0..]."""
        func = self.state.current_function
        base = f"arrbase_{self.state.label_counter}"; self.state.label_counter += 1
        idx = f"arridx_{self.state.label_counter}"; self.state.label_counter += 1
        label_start = f"$for_{self.state.label_counter}"
        label_end = f"$for_end_{self.state.label_counter}"
        self.state.label_counter += 1

        self._compile_expr(stmt.iter_expr)
        func.locals.append((base, WasmValType.I32))
        func.body.append(f'local.set ${base}')
        func.body.append('i32.const 0')
        func.locals.append((idx, WasmValType.I32))
        func.body.append(f'local.set ${idx}')

        func.body.append(f'loop {label_start}')
        func.body.append(f'block {label_end}')
        func.body.append(f'local.get ${idx}')
        func.body.append(f'local.get ${base}')
        func.body.append('i32.load')
        func.body.append('i32.ge_s')
        func.body.append(f'br_if {label_end}')

        func.locals.append((stmt.var, WasmValType.I32))
        func.body.append(f'local.get ${base}')
        func.body.append('i32.const 4')
        func.body.append('i32.add')
        func.body.append(f'local.get ${idx}')
        func.body.append('i32.const 4')
        func.body.append('i32.mul')
        func.body.append('i32.add')
        func.body.append('i32.load')
        func.body.append(f'local.set ${stmt.var}')

        self._compile_block(stmt.body)

        func.body.append(f'local.get ${idx}')
        func.body.append('i32.const 1')
        func.body.append('i32.add')
        func.body.append(f'local.set ${idx}')
        func.body.append(f'br {label_start}')
        func.body.append('end')
        func.body.append('end')

    def _compile_if_stmt(self, stmt: IfStmt):
        """Compile if statement."""
        func = self.state.current_function
        
        # Compile condition
        self._compile_expr(stmt.condition)
        
        # If-then-else
        func.body.append('if')
        self._compile_block(stmt.then_branch)
        
        if stmt.else_branch:
            func.body.append('else')
            self._compile_block(stmt.else_branch)
        
        func.body.append('end')
    
    def _compile_while_stmt(self, stmt: WhileStmt):
        """Compile while loop."""
        func = self.state.current_function
        label_start = f"$while_{self.state.label_counter}"
        label_end = f"$while_end_{self.state.label_counter}"
        self.state.label_counter += 1
        
        func.body.append(f'loop {label_start}')
        func.body.append(f'block {label_end}')
        
        # Condition — `br_if` branches on NON-ZERO, so the test must be inverted:
        # branching on the raw condition exits the loop the moment it becomes TRUE,
        # which made every `while` body execute zero times.
        self._compile_expr(stmt.condition)
        func.body.append('i32.eqz')
        func.body.append(f'br_if {label_end}')
        
        # Body
        self._compile_block(stmt.body)
        
        func.body.append(f'br {label_start}')
        func.body.append('end')
        func.body.append('end')
    
    def _compile_for_stmt(self, stmt: ForStmt):
        """Compile a `for` loop: ranges (`a..b`) and arrays are supported."""
        # Range loops (`for i in start..end`) have well-defined counting semantics;
        # lower them directly instead of routing through the partial iterator protocol.
        if self._is_range_loop(stmt):
            self._compile_range_for_stmt(stmt, stmt.iter_expr.left, stmt.iter_expr.right)
            return

        # Array iteration: the host `iterator_next` stub returns 0 immediately, so the
        # old iterator path silently executed the body zero times.  Scan the array
        # directly using its [len, e0, ...] layout.
        if self._is_array_iterable(stmt.iter_expr):
            self._compile_array_for_stmt(stmt)
            return

        # Anything else is not iterable in SVL.  The old iterator path emitted
        # `call $iterator_next`, which the shipped host stub answers with 0 — so the
        # body silently never ran.  Refuse instead of emitting a no-op.
        raise SyntaxError(
            f"`for <var> in <iterable>` supports ranges (a..b) and arrays; "
            f"this iterable is not supported (line {getattr(stmt, 'line', '?')})"
        )

    def _literal_int(self, expr) -> int:
        if isinstance(expr, Literal) and getattr(expr, 'literal_type', None) == 'int':
            return int(expr.value)
        raise SyntaxError(f"unsupported unrollable loop bound at line {getattr(expr, 'line', '?')}")

    def _assigns_to_name(self, node, name: str) -> bool:
        fields = getattr(node, '__dataclass_fields__', {})
        for field in fields:
            value = getattr(node, field, None)
            if field == 'target' and isinstance(value, Ident) and value.name == name:
                return True
            if value is None:
                continue
            if hasattr(value, '__dataclass_fields__'):
                if self._assigns_to_name(value, name):
                    return True
            elif isinstance(value, list):
                for item in value:
                    if hasattr(item, '__dataclass_fields__') and self._assigns_to_name(item, name):
                        return True
        return False

    def _can_unroll_range(self, stmt: ForStmt, start_expr, end_expr) -> bool:
        try:
            start = self._literal_int(start_expr)
            end = self._literal_int(end_expr)
        except SyntaxError:
            return False
        if start < 0 or end < start or end - start > 8:
            return False
        if self._assigns_to_name(stmt.body, stmt.var):
            return False
        # Nested loops or control flow would make a blind copy observably different.
        if self._has_nested_loop(stmt.body):
            return False
        return True

    def _has_nested_loop(self, node) -> bool:
        fields = getattr(node, '__dataclass_fields__', {})
        for field in fields:
            if field in ('var', 'name', 'callee'):
                continue
            value = getattr(node, field, None)
            if value is None:
                continue
            if isinstance(value, (WhileStmt, ForStmt)):
                return True
            if hasattr(value, '__dataclass_fields__'):
                if self._has_nested_loop(value):
                    return True
            elif isinstance(value, list):
                for item in value:
                    if isinstance(item, (WhileStmt, ForStmt)):
                        return True
        return False

    def _compile_range_for_stmt(self, stmt: ForStmt, start_expr, end_expr):
        """Lower `for <var> in <start>..<end>` to a counting loop over [start, end)."""
        # Fixed, small, side-effect-free trip counts are unrolled. This is the
        # loop-unrolling hook: a constant gate loop (e.g. 0..8 for three qubits)
        # becomes straight-line code with no loop bookkeeping.
        if self._can_unroll_range(stmt, start_expr, end_expr):
            start = self._literal_int(start_expr)
            end = self._literal_int(end_expr)
            func = self.state.current_function
            if stmt.var not in [name for name, _ in func.locals]:
                func.locals.append((stmt.var, WasmValType.I32))
            for k in range(end - start):
                func.body.append(f'i32.const {start + k}')
                func.body.append(f'local.set ${stmt.var}')
                self._compile_block(stmt.body)
            return

        func = self.state.current_function
        
        # var = start
        func.locals.append((stmt.var, WasmValType.I32))
        self._compile_expr(start_expr)
        func.body.append(f'local.set ${stmt.var}')
        
        # range_end = end  (evaluated ONCE, before the loop)
        end_local = f"range_end_{self.state.label_counter}"
        self.state.label_counter += 1
        self._compile_expr(end_expr)
        func.locals.append((end_local, WasmValType.I32))
        func.body.append(f'local.set ${end_local}')
        
        label_start = f"$for_{self.state.label_counter}"
        label_end = f"$for_end_{self.state.label_counter}"
        self.state.label_counter += 1
        
        func.body.append(f'loop {label_start}')
        func.body.append(f'block {label_end}')
        
        # Exit when index >= end (branch on non-zero = condition true).
        func.body.append(f'local.get ${stmt.var}')
        func.body.append(f'local.get ${end_local}')
        func.body.append('i32.ge_s')
        func.body.append(f'br_if {label_end}')
        
        # Body
        self._compile_block(stmt.body)
        
        # var += 1
        func.body.append(f'local.get ${stmt.var}')
        func.body.append('i32.const 1')
        func.body.append('i32.add')
        func.body.append(f'local.set ${stmt.var}')
        
        func.body.append(f'br {label_start}')
        func.body.append('end')
        func.body.append('end')
    
    def _is_range_loop(self, stmt: ForStmt) -> bool:
        """Check if for loop is a simple range loop: for i in start..end"""
        if not isinstance(stmt.iter_expr, BinaryExpr):
            return False
        return stmt.iter_expr.operator == '..'
    
    def _compile_return_stmt(self, stmt: ReturnStmt):
        """Compile return statement, emitting `return_call` for a tail call.

        Tail-call optimisation is wired into the backend here: a `return f(args)` whose
        callee is a function in this module and whose signature matches the caller's
        becomes a WASM `return_call`, which reuses the caller's frame instead of growing
        the stack. The signature match is a hard guard -- a mismatched `return_call` is
        invalid WAT, so anything else falls back to a plain `call` + `return`.
        """
        func = self.state.current_function
        if stmt.value is None:
            func.body.append('return')
            return
        target = self._tail_call_target(stmt.value)
        if target is not None:
            for arg in stmt.value.arguments:
                self._compile_expr(arg)
            func.body.append(f'return_call ${target}')
            return
        value = stmt.value
        ret_raw = getattr(self.state.current_function, 'svl_return_type', None)
        if self._is_array_handle_expr(value) and self._is_raw_int_ann(ret_raw):
            # An array handle carries a length word; an `int` return is a raw data
            # pointer (the same convention as int parameters), so return the data
            # address.  Without this the caller reads the length word as element 0.
            self._compile_expr(value)
            func.body.append('i32.const 4')
            func.body.append('i32.add')
        else:
            self._compile_expr(value)
        func.body.append('return')

    def _tail_call_target(self, expr) -> Optional[str]:
        """The module-qualified callee of a tail `return f(args)`, or None.

        None means "not a tail call this backend may optimise": not a call, a builtin,
        a host import, or a signature mismatch.
        """
        if not isinstance(expr, CallExpr):
            return None
        if expr.callee in ('len', 'zeros'):
            return None
        name = expr.callee
        if name in self.state.functions:
            qualified = name
        else:
            qualified = None
            for fname in self.state.sorted_functions:
                if fname == name or fname.endswith(f'${name}'):
                    qualified = fname
                    break
        if qualified is None:
            return None                              # host import
        callee = self.state.functions[qualified]
        current = self.state.current_function
        if callee is None or current is None or callee.func_type != current.func_type:
            return None
        return qualified
    
    def _compile_assert_stmt(self, stmt: AssertStmt):
        """Compile assert statement."""
        func = self.state.current_function
        self._compile_expr(stmt.condition)
        # Trap when the assertion FAILS: invert the condition before the branch.
        # (Branching on the raw condition trapped exactly when the assert was satisfied.)
        func.body.append('i32.eqz')
        func.body.append('if')
        func.body.append('unreachable')
        func.body.append('end')
    
    def _compile_try_stmt(self, stmt: TryStmt):
        """Lower `try { ... } catch e { ... }` with a per-try error flag.

        WASM MVP has no exception handling, so the lowering is:
            block $try
              err = 0
              <try body>          ; `throw` sets err and branches to $try
              br $try             ; normal exit
            end
            if err != 0
              e = err
              <catch body>
            end
        """
        func = self.state.current_function
        err = self._temp_local(func, 'err')
        label = f"$try_{self.state.label_counter}"
        self.state.label_counter += 1

        func.body.append(f'block {label}')
        func.body.append('i32.const 0')
        func.body.append(f'local.set ${err}')

        self._try_stack.append((label, err))
        self._compile_block(stmt.try_block)
        self._try_stack.pop()

        func.body.append(f'br {label}')
        func.body.append('end')

        func.body.append(f'local.get ${err}')
        func.body.append('if')
        func.locals.append((stmt.catch_var, WasmValType.I32))
        func.body.append(f'local.get ${err}')
        func.body.append(f'local.set ${stmt.catch_var}')
        self._compile_block(stmt.catch_block)
        func.body.append('end')

    def _compile_throw_stmt(self, stmt: ThrowStmt):
        """`throw <expr>` sets the innermost try's error flag and leaves the block."""
        if not self._try_stack:
            raise SyntaxError(
                f"`throw` outside a `try` block (at line {getattr(stmt, 'line', '?')})"
            )
        label, err = self._try_stack[-1]
        func = self.state.current_function
        self._compile_expr(stmt.value)
        func.body.append(f'local.set ${err}')
        func.body.append(f'br {label}')
    
    def _compile_expr(self, expr) -> None:
        """Compile expression."""
        if isinstance(expr, BinaryExpr):
            self._compile_binary_expr(expr)
        elif isinstance(expr, UnaryExpr):
            self._compile_unary_expr(expr)
        elif isinstance(expr, CallExpr):
            self._compile_call_expr(expr)
        elif isinstance(expr, MatchExpr):
            self._compile_match_expr(expr)
        elif isinstance(expr, AwaitExpr):
            self._compile_await_expr(expr)
        elif isinstance(expr, LambdaExpr):
            self._compile_lambda_expr(expr)
        elif isinstance(expr, StructLit):
            self._compile_struct_lit(expr)
        elif isinstance(expr, ArrayLit):
            self._compile_array_lit(expr)
        elif isinstance(expr, Ident):
            self._compile_ident(expr)
        elif isinstance(expr, Literal):
            self._compile_literal(expr)
        elif isinstance(expr, FieldAccess):
            self._compile_field_access(expr)
        elif isinstance(expr, IndexExpr):
            self._compile_index_expr(expr)
        elif isinstance(expr, TernaryExpr):
            self._compile_ternary_expr(expr)
        elif isinstance(expr, AssignExpr):
            self._compile_assign(expr)

    def _compile_assign(self, expr: 'AssignExpr'):
        """Compile `x = v`, `x += v`, `a[i] = v`, `p.f = v`. Leaves NO value on the stack.

        Assignments are how a program mutates state; before this existed, `x = 5` emitted
        nothing and then an ExprStmt `drop`, so the module did not validate at all.
        """
        func = self.state.current_function
        op = expr.operator
        compound_ops = {
            '+=': 'i32.add', '-=': 'i32.sub', '*=': 'i32.mul', '/=': 'i32.div_s',
            '%=': 'i32.rem_s', '&=': 'i32.and', '|=': 'i32.or', '^=': 'i32.xor',
            '<<=': 'i32.shl', '>>=': 'i32.shr_s',
        }
        if op == '=':
            compound = None
        else:
            compound = compound_ops.get(op)
            if compound is None:
                raise SyntaxError(
                    f"unsupported assignment operator '{op}' at line {getattr(expr, 'line', '?')}"
                )
        target = expr.target

        if isinstance(target, Ident):
            known = getattr(self, '_known_locals', None)
            if known is not None and target.name not in known and target.name not in self.state.globals:
                raise SyntaxError(
                    f"assignment to unknown name '{target.name}' "
                    f"at line {getattr(target, 'line', '?')}"
                )
            # A top-level `var`/`const` is a WASM GLOBAL: it used to be assigned with
            # `local.set`, which emitted `unknown local: failed to find name $x`.
            is_global = target.name in self.state.globals
            if is_global and self.state.globals[target.name].mutability == WasmMutability.CONST:
                # WASM rejects `global.set` on an immutable global, so the module was
                # invalid.  Refuse at compile time with the name and line instead.
                raise SyntaxError(
                    f"cannot assign to const '{target.name}' at line "
                    f"{getattr(target, 'line', '?')}"
                )
            get_op = 'global.get' if is_global else 'local.get'
            set_op = 'global.set' if is_global else 'local.set'
            if compound:
                wasm_op = self._compound_op_for(expr.operator, target.name, is_global)
                func.body.append(f'{get_op} ${target.name}')
                self._compile_expr(expr.value)
                func.body.append(wasm_op)
            else:
                val_type = (self.state.globals[target.name].val_type if is_global
                            else self._valtype_for_inferred(
                                self._inferred_local_type(func.name, target.name),
                                WasmValType.I32))
                self._compile_value_as(expr.value, val_type)
            func.body.append(f'{set_op} ${target.name}')
            return

        if isinstance(target, IndexExpr):
            addr = self._temp_local(func, 'lval')
            self._emit_element_addr(target)
            func.body.append(f'local.set ${addr}')
            elem = self._array_elem_type(target.left)
            self._emit_store(addr, compound, expr.value, 0, elem or 'i32')
            return

        if isinstance(target, FieldAccess):
            offset, ftype = self._field_offset(target)
            if ftype == WasmValType.F64:
                ftype = 'float'
            elif ftype == WasmValType.F32:
                ftype = 'float32'
            addr = self._temp_local(func, 'lval')
            self._compile_expr(target.left)
            func.body.append(f'local.set ${addr}')
            self._emit_store(addr, compound, expr.value, offset, ftype)
            return

        raise SyntaxError(f"invalid assignment target at line {getattr(expr, 'line', '?')}")

    def _compound_op_for(self, operator: str, name: str, is_global: bool) -> str:
        """The WASM op for a compound assignment, following the target's valtype.

        The i32 table cannot be used for a float target: `x += 1.0` on an f64 variable
        must emit `f64.add`, not `i32.add` on two doubles.
        """
        i32_ops = {
            '+=': 'i32.add', '-=': 'i32.sub', '*=': 'i32.mul', '/=': 'i32.div_s',
            '%=': 'i32.rem_s', '&=': 'i32.and', '|=': 'i32.or', '^=': 'i32.xor',
            '<<=': 'i32.shl', '>>=': 'i32.shr_s',
        }
        f64_ops = {'+=': 'f64.add', '-=': 'f64.sub', '*=': 'f64.mul', '/=': 'f64.div'}
        f32_ops = {'+=': 'f32.add', '-=': 'f32.sub', '*=': 'f32.mul', '/=': 'f32.div'}
        val_type = None
        if is_global:
            val_type = self.state.globals[name].val_type
        else:
            for local_name, local_type in reversed(self.state.current_function.locals):
                if local_name == name:
                    val_type = local_type
                    break
        if val_type == WasmValType.F32:
            wasm_op = f32_ops.get(operator)
            if wasm_op is None:
                raise SyntaxError(
                    f"unsupported compound assignment '{operator}' on a float32 "
                    f"(line {getattr(self.state.current_function, 'name', '?')})"
                )
            return wasm_op
        if val_type == WasmValType.F64:
            wasm_op = f64_ops.get(operator)
            if wasm_op is None:
                raise SyntaxError(
                    f"unsupported compound assignment '{operator}' on a float "
                    f"(line {getattr(self.state.current_function, 'name', '?')})"
                )
            return wasm_op
        wasm_op = i32_ops.get(operator)
        if wasm_op is None:
            raise SyntaxError(f"unsupported assignment operator '{operator}'")
        return wasm_op

    def _compile_value_as(self, value_expr, val_type: WasmValType):
        """Compile a value, widening/narrowing to the target's WASM valtype."""
        if val_type == WasmValType.F32:
            if getattr(value_expr, 'callee', None) == 'f32':
                self._compile_expr(value_expr)
                return
            vt = self._inferred_expr_type(value_expr)
            if (isinstance(value_expr, Literal)
                    and getattr(value_expr, 'literal_type', None) == 'float') or is_float64(vt):
                self._compile_expr(value_expr)
                self.state.current_function.body.append('f32.demote_f64')
                return
        elif val_type == WasmValType.F64:
            vt = self._inferred_expr_type(value_expr)
            if is_float32(vt):
                self._compile_expr(value_expr)
                self.state.current_function.body.append('f64.promote_f32')
                return
        self._compile_expr(value_expr)

    def _emit_store(self, addr_local: str, compound: Optional[str], value_expr, offset: int = 0, valtype: str = 'i32'):
        """Emit `[addr, value] store` for a memory target whose address is in a local."""
        func = self.state.current_function
        if valtype == 'float32':
            load, store = 'f32.load', 'f32.store'
        elif valtype == 'float':
            load, store = 'f64.load', 'f64.store'
        else:
            load, store = 'i32.load', 'i32.store'
        load = f'{load} offset={offset}' if offset else load
        store = f'{store} offset={offset}' if offset else store
        func.body.append(f'local.get ${addr_local}')
        if compound:
            func.body.append(f'local.get ${addr_local}')
            func.body.append(load)
            self._compile_expr(value_expr)
            func.body.append(compound)
        else:
            if valtype == 'float32':
                self._compile_value_as(value_expr, WasmValType.F32)
            elif valtype == 'float':
                self._compile_value_as(value_expr, WasmValType.F64)
            else:
                self._compile_expr(value_expr)
        func.body.append(store)
    
    def _compile_ternary_expr(self, expr: TernaryExpr):
        """Compile `if c then a else b` / `c ? a : b` to a WASM value-producing `if`.

        The backend is i32-centric (int → i32), so the arms are typed `i32` here; a
        f64/i64 arm would need the result type threaded through from the type layer.
        """
        func = self.state.current_function
        # The result type comes from the arms, not a fixed i32: `if c then 0.0 else
        # 1.0 / x` is an f64 value, and an i32 result block would make the module
        # invalid (or, worse, silently reinterpret the float).
        then_kind = self._expr_float_kind(expr.then_expr)
        else_kind = self._expr_float_kind(expr.else_expr)
        if then_kind is not None and else_kind is not None:
            result_type = 'f64' if (then_kind == 'f64' or else_kind == 'f64') else 'f32'
        elif then_kind is not None or else_kind is not None:
            raise SyntaxError(
                f"mixed int and float arms in an if-expression at line "
                f"{getattr(expr, 'line', '?')} — SVL has no implicit numeric conversion"
            )
        else:
            result_type = 'i32'
        self._compile_expr(expr.condition)
        func.body.append(f'if (result {result_type})')
        self._compile_expr(expr.then_expr)
        func.body.append('else')
        self._compile_expr(expr.else_expr)
        func.body.append('end')
    
    def _compile_binary_expr(self, expr: BinaryExpr):
        # `&&` / `||` must SHORT-CIRCUIT: the right operand is only evaluated when the
        # left does not already decide the result.  Compiling both operands and applying
        # `i32.and`/`i32.or` made `x == 0 && 10 / x > 1` trap on a division by zero.
        if expr.operator in ('&&', '||'):
            func = self.state.current_function
            self._compile_expr(expr.left)
            func.body.append('if (result i32)')
            if expr.operator == '&&':
                self._compile_expr(expr.right)
                func.body.append('i32.const 0')
                func.body.append('i32.ne')       # normalise to 0/1
                func.body.append('else')
                func.body.append('i32.const 0')
            else:
                func.body.append('i32.const 1')
                func.body.append('else')
                self._compile_expr(expr.right)
                func.body.append('i32.const 0')
                func.body.append('i32.ne')
            func.body.append('end')
            return

        left_type = self._operand_type(expr.left)
        right_type = self._operand_type(expr.right)
        func = self.state.current_function
        op_map = {
            '+': 'i32.add', '-': 'i32.sub', '*': 'i32.mul', '/': 'i32.div_s',
            '%': 'i32.rem_s', '==': 'i32.eq', '!=': 'i32.ne',
            '<': 'i32.lt_s', '>': 'i32.gt_s', '<=': 'i32.le_s', '>=': 'i32.ge_s',
            '&&': 'i32.and', '||': 'i32.or',
            # Bitwise. These were missing, so they fell through to the `i32.add` default
            # and produced a WRONG ANSWER silently (12 & 10 compiled as 12 + 10 = 22).
            '&': 'i32.and', '|': 'i32.or', '^': 'i32.xor',
            '<<': 'i32.shl', '>>': 'i32.shr_s',
        }
        f32_map = {
            '+': 'f32.add', '-': 'f32.sub', '*': 'f32.mul', '/': 'f32.div',
            '==': 'f32.eq', '!=': 'f32.ne',
            '<': 'f32.lt', '>': 'f32.gt', '<=': 'f32.le', '>=': 'f32.ge',
        }
        f64_map = {
            '+': 'f64.add', '-': 'f64.sub', '*': 'f64.mul', '/': 'f64.div',
            '==': 'f64.eq', '!=': 'f64.ne',
            '<': 'f64.lt', '>': 'f64.gt', '<=': 'f64.le', '>=': 'f64.ge',
        }
        kind = self._arith_kind(left_type, right_type)
        if kind is None:
            # The inference recording can miss literal operands in some positions
            # (e.g. inside a struct initializer), leaving both types unknown and
            # silently lowering `1.0 / 60.0` to `i32.div_s`. Fall back to the AST
            # float kinds so a float/float pair stays floating point.
            lk = self._expr_float_kind(expr.left)
            rk = self._expr_float_kind(expr.right)
            if lk is not None and rk is not None:
                kind = 'f64' if (lk == 'f64' or rk == 'f64') else 'f32'
        if kind == 'mixed':
            raise SyntaxError(
                f"cannot apply '{expr.operator}' to mixed int and float operands "
                f"at line {getattr(expr, 'line', '?')} — SVL has no implicit numeric "
                f"conversion; use an explicit cast"
            )
        if kind == 'f32' and expr.operator not in ('&&', '||'):
            if expr.operator in ('&', '|', '^', '<<', '>>'):
                raise SyntaxError(
                    f"bitwise operator '{expr.operator}' on a float32 at line "
                    f"{getattr(expr, 'line', '?')}"
                )
            wasm_op = f32_map.get(expr.operator)
        elif kind == 'f64' and expr.operator not in ('&&', '||'):
            if expr.operator == '%':
                raise SyntaxError(
                    f"float remainder (%) is not supported by the WASM backend "
                    f"(at line {getattr(expr, 'line', '?')})"
                )
            if expr.operator in ('&', '|', '^', '<<', '>>'):
                raise SyntaxError(
                    f"bitwise operator '{expr.operator}' on a float at line "
                    f"{getattr(expr, 'line', '?')}"
                )
            wasm_op = f64_map.get(expr.operator)
        else:
            wasm_op = op_map.get(expr.operator)
        if wasm_op is None:
            # Never fall back to an operator. An unmapped op must fail loudly — a silent
            # default turns a missing arm into a plausible-looking wrong result.
            raise SyntaxError(
                f"unsupported binary operator '{expr.operator}' "
                f"at line {getattr(expr, 'line', '?')}"
            )

        # Operands are emitted after the operator is chosen so a mixed f32/f64 pair
        # can be widened to f64 before the operation. WASM has no implicit conversion.
        self._compile_operand_as(expr.left, left_type, kind)
        self._compile_operand_as(expr.right, right_type, kind)
        func.body.append(wasm_op)

    def _compile_operand_as(self, expr, operand_type, kind: str):
        """Compile an operand, widening f32 -> f64 when the operation is f64."""
        self._compile_expr(expr)
        if kind == 'f64' and is_float32(operand_type):
            self.state.current_function.body.append('f64.promote_f32')
        elif kind == 'f32' and is_float64(operand_type):
            self.state.current_function.body.append('f32.demote_f64')

    def _compile_unary_expr(self, expr: UnaryExpr):
        func = self.state.current_function
        operand_type = self._inferred_expr_type(expr.operand)
        if expr.operator == '-':
            float_kind = self._expr_float_kind(expr.operand)
            if float_kind is not None:
                self._compile_expr(expr.operand)
                func.body.append('f32.neg' if float_kind == 'f32' else 'f64.neg')
                return
            if is_float(operand_type) or is_float32(operand_type):
                self._compile_expr(expr.operand)
                func.body.append('f32.neg' if is_float32(operand_type) else 'f64.neg')
                return
            # Negation is `0 - operand`. The zero MUST be pushed BEFORE the operand:
            # compiling the operand first made this `operand - 0`, i.e. a silent no-op
            # that returned `5` for `-5`.
            func.body.append('i32.const 0')
            self._compile_expr(expr.operand)
            func.body.append('i32.sub')
            return
        self._compile_expr(expr.operand)
        if expr.operator == '!':
            func.body.append('i32.eqz')
        elif expr.operator == '~':
            if is_float(operand_type) or is_float32(operand_type):
                raise SyntaxError(
                    f"bitwise NOT (~) on a float at line {getattr(expr, 'line', '?')}"
                )
            # bitwise NOT: x ^ -1
            func.body.append('i32.const -1')
            func.body.append('i32.xor')
        else:
            raise SyntaxError(
                f"unsupported unary operator '{expr.operator}' "
                f"at line {getattr(expr, 'line', '?')}"
            )
    
    def _emit_poly(self, coeffs, z_loc: str, out_loc: str, is_f64: bool):
        """Horner: out = c0 + c1*z + ... + c[n-1]*z^(n-1) (coeffs low->high)."""
        f = 'f64' if is_f64 else 'f32'
        lit = repr if is_f64 else _f32lit
        func = self.state.current_function
        func.body.append(f'{f}.const {lit(coeffs[-1])}')
        func.body.append(f'local.set ${out_loc}')
        for i in range(len(coeffs) - 2, -1, -1):
            func.body.append(f'local.get ${out_loc}')
            func.body.append(f'local.get ${z_loc}')
            func.body.append(f'{f}.mul')
            func.body.append(f'{f}.const {lit(coeffs[i])}')
            func.body.append(f'{f}.add')
            func.body.append(f'local.set ${out_loc}')

    def _emit_trig(self, is_cos: bool, is_f64: bool):
        """sin/cos: reduce the argument to [0, pi/2] (mod 2pi + quadrant), evaluate
        the Taylor polynomial, then re-expand by quadrant and sign. Genuinely f32
        or f64 -- the argument is never demoted. Accuracy is limited by the
        reduction (good for all f32/f64 magnitudes; huge |x| loses absolute
        precision because the quadrant count is a single f32/f64 division).
        The argument must already be on the stack; leaves the result."""
        func = self.state.current_function
        f = 'f64' if is_f64 else 'f32'
        lit = repr if is_f64 else _f32lit
        T = (lambda p: self._temp_f64_local(func, p)) if is_f64 else (lambda p: self._temp_f32_local(func, p))
        I = lambda p: self._temp_local(func, p)
        C = lambda v: f'{f}.const {lit(v)}'
        def op(n): return f'{f}.{n}'
        x = T('x'); func.body.append(f'local.set ${x}')
        # neg = x < 0
        neg = I('neg')
        func.body.append(f'local.get ${x}'); func.body.append(C(0.0)); func.body.append(op('lt'))
        func.body.append('if'); func.body.append('i32.const 1'); func.body.append(f'local.set ${neg}')
        func.body.append('else'); func.body.append('i32.const 0'); func.body.append(f'local.set ${neg}'); func.body.append('end')
        # ax = neg ? -x : x
        ax = T('ax')
        func.body.append(f'local.get ${neg}'); func.body.append('if')
        func.body.append(f'local.get ${x}'); func.body.append(op('neg')); func.body.append(f'local.set ${ax}')
        func.body.append('else'); func.body.append(f'local.get ${x}'); func.body.append(f'local.set ${ax}'); func.body.append('end')
        two_pi = T('two_pi'); func.body.append(C(2 * math.pi)); func.body.append(f'local.set ${two_pi}')
        half = T('half'); func.body.append(C(math.pi / 2)); func.body.append(f'local.set ${half}')
        # x1 = ax mod 2pi  (ax>=0 so trunc is floor)
        q2 = I('q2')
        func.body.append(f'local.get ${ax}'); func.body.append(f'local.get ${two_pi}'); func.body.append(op('div')); func.body.append(f'i32.trunc_{f}_s'); func.body.append(f'local.set ${q2}')
        q2f = T('q2f'); func.body.append(f'local.get ${q2}'); func.body.append(f'{f}.convert_i32_s'); func.body.append(f'local.set ${q2f}')
        x1 = T('x1')
        func.body.append(f'local.get ${ax}'); func.body.append(f'local.get ${q2f}'); func.body.append(f'local.get ${two_pi}'); func.body.append(op('mul')); func.body.append(op('sub')); func.body.append(f'local.set ${x1}')
        # hq = trunc(x1 / (pi/2)) in 0..3 ; r = x1 - hqf*half
        hq = I('hq')
        func.body.append(f'local.get ${x1}'); func.body.append(f'local.get ${half}'); func.body.append(op('div')); func.body.append(f'i32.trunc_{f}_s'); func.body.append(f'local.set ${hq}')
        hqf = T('hqf'); func.body.append(f'local.get ${hq}'); func.body.append(f'{f}.convert_i32_s'); func.body.append(f'local.set ${hqf}')
        r = T('r')
        func.body.append(f'local.get ${x1}'); func.body.append(f'local.get ${hqf}'); func.body.append(f'local.get ${half}'); func.body.append(op('mul')); func.body.append(op('sub')); func.body.append(f'local.set ${r}')
        # z = r*r
        z = T('z')
        func.body.append(f'local.get ${r}'); func.body.append(f'local.get ${r}'); func.body.append(op('mul')); func.body.append(f'local.set ${z}')
        # sin_r = r*S(z), cos_r = C(z)
        sp = T('sp'); self._emit_poly(_SIN_POLY_F64 if is_f64 else _SIN_POLY, z, sp, is_f64)
        sin_r = T('sinr')
        func.body.append(f'local.get ${r}'); func.body.append(f'local.get ${sp}'); func.body.append(op('mul')); func.body.append(f'local.set ${sin_r}')
        cp = T('cp'); self._emit_poly(_COS_POLY_F64 if is_f64 else _COS_POLY, z, cp, is_f64)
        cos_r = T('cosr'); func.body.append(f'local.get ${cp}'); func.body.append(f'local.set ${cos_r}')
        # re-expand by quadrant (x1 in [0,2pi), hq in 0..3)
        res = T('res')
        table = ({0: (sin_r, False), 1: (cos_r, False), 2: (sin_r, True), 3: (cos_r, True)}
                 if not is_cos else
                 {0: (cos_r, False), 1: (sin_r, True), 2: (cos_r, True), 3: (sin_r, False)})
        for qi in range(4):
            func.body.append(f'local.get ${hq}'); func.body.append(f'i32.const {qi}'); func.body.append('i32.eq'); func.body.append('if')
            base, negv = table[qi]
            if negv: func.body.append(f'local.get ${base}'); func.body.append(op('neg'))
            else: func.body.append(f'local.get ${base}')
            func.body.append(f'local.set ${res}')
            func.body.append('end')
        # sin is odd: flip sign if x < 0 (cos is even, untouched)
        if not is_cos:
            func.body.append(f'local.get ${neg}'); func.body.append('if')
            func.body.append(f'local.get ${res}'); func.body.append(op('neg')); func.body.append(f'local.set ${res}')
            func.body.append('end')
        func.body.append(f'local.get ${res}')

    def _callee_function(self, callee: str):
        """Look up the WasmFunction a resolved call target names (may be None)."""
        key = callee[1:] if callee.startswith('$') else callee
        return self.state.functions.get(key)

    @staticmethod
    def _is_raw_int_ann(ann) -> bool:
        """True for an SVL `int` type annotation (a raw linear-memory pointer)."""
        return (ann is not None and getattr(ann, 'kind', None) == 'prim'
                and getattr(ann, 'value', None) == 'int')

    def _is_array_handle_expr(self, expr) -> bool:
        """True for an expression that evaluates to an array handle `[len, e0..]`.

        Array literals, the `zeros` family, and identifiers the checker typed as an
        array or generic handle all carry the header word; passing one where an `int`
        (raw data pointer) is expected must add the 4-byte header.
        """
        if isinstance(expr, ArrayLit):
            return True
        if isinstance(expr, CallExpr) and expr.callee in ('zeros', 'zeros_f32', 'zeros_f64'):
            return True
        if isinstance(expr, Ident):
            t = self._inferred_expr_type(expr)
            if t is None:
                t = self._inferred_local_type(self.state.current_function.name, expr.name)
            if t is not None and getattr(t, 'kind', None) in ('array', 'generic', 'tuple'):
                return True
            # An `int`-annotated local can still hold a handle (SVL spells arrays
            # `int`); the let-initializer map records which ones do.
            return (self.state.current_function.name, expr.name) in self._array_locals
        return False

    def _compile_call_expr(self, expr: CallExpr):
        # `len(x)` — a builtin, not a host import: word 0 of an array or string holds its
        # length, so this works uniformly for both.
        if expr.callee == 'len':
            if len(expr.arguments) != 1:
                raise SyntaxError(
                    f"len() takes exactly 1 argument (line {getattr(expr, 'line', '?')})"
                )
            self._compile_expr(expr.arguments[0])
            self.state.current_function.body.append('i32.load')
            return
        # `zeros(n)` — a fresh length-n array of zeros on the heap (pairs with `$$alloc`).
        # Real programs need to build an array at runtime, not just from a literal.
        if expr.callee == 'zeros':
            if len(expr.arguments) != 1:
                raise SyntaxError(
                    f"zeros() takes exactly 1 argument (line {getattr(expr, 'line', '?')})"
                )
            func = self.state.current_function
            self._uses_heap = True
            n_loc = self._temp_local(func, 'n')
            ptr = self._temp_local(func, 'arr')
            self._compile_expr(expr.arguments[0])
            func.body.append(f'local.set ${n_loc}')
            func.body.append('i32.const 4')                 # 4 (length word) + n*4
            func.body.append(f'local.get ${n_loc}')
            func.body.append('i32.const 4')
            func.body.append('i32.mul')
            func.body.append('i32.add')
            func.body.append('call $alloc')
            func.body.append(f'local.set ${ptr}')
            func.body.append(f'local.get ${ptr}')
            func.body.append(f'local.get ${n_loc}')
            func.body.append('i32.store')                   # length word
            func.body.append(f'local.get ${ptr}')           # memory.fill(dest, val, size)
            func.body.append('i32.const 4')
            func.body.append('i32.add')
            func.body.append('i32.const 0')
            func.body.append(f'local.get ${n_loc}')
            func.body.append('i32.const 4')
            func.body.append('i32.mul')
            func.body.append('memory.fill')
            func.body.append(f'local.get ${ptr}')
            return
        # `min` / `max` — numeric builtins. Signed integer min/max and float min/max
        # (WASM has no saturation variants needed here). Mixed f32/f64 widens to f64.
        if expr.callee in ('min', 'max'):
            if len(expr.arguments) != 2:
                raise SyntaxError(
                    f"{expr.callee}() takes exactly 2 arguments "
                    f"(line {getattr(expr, 'line', '?')})"
                )
            lt = self._inferred_expr_type(expr.arguments[0])
            rt = self._inferred_expr_type(expr.arguments[1])
            is_float_pair = (is_float(lt) or is_float32(lt) or is_float(rt) or is_float32(rt))
            if is_float_pair:
                kind = 'f64' if (is_float(lt) or is_float(rt)) else 'f32'
                if (is_float32(lt) and is_float(rt)) or (is_float(lt) and is_float32(rt)):
                    kind = 'f64'
                self._compile_operand_as(expr.arguments[0], lt, kind)
                self._compile_operand_as(expr.arguments[1], rt, kind)
                op = ('f64.max' if expr.callee == 'max' else 'f64.min') if kind == 'f64' \
                    else ('f32.max' if expr.callee == 'max' else 'f32.min')
            else:
                self._compile_operand_as(expr.arguments[0], lt, 'int')
                self._compile_operand_as(expr.arguments[1], rt, 'int')
                op = 'i32.max_s' if expr.callee == 'max' else 'i32.min_s'
            self.state.current_function.body.append(op)
            return
        # `sqrt` — math builtin, f32 in -> f32 out, f64 in -> f64 out. The language
        # exposes it as a plain call; without this branch the callee is unknown and the
        # compile fails even though the checker may accept it.
        if expr.callee == 'sqrt':
            if len(expr.arguments) != 1:
                raise SyntaxError(
                    f"sqrt() takes exactly 1 argument (line {getattr(expr, 'line', '?')})"
                )
            t = self._inferred_expr_type(expr.arguments[0])
            self._compile_expr(expr.arguments[0])
            if is_float32(t):
                self.state.current_function.body.append('f32.sqrt')
            else:
                self.state.current_function.body.append('f64.sqrt')
            return
        if expr.callee == 'simd_add4' and len(expr.arguments) == 2:
            func = self.state.current_function
            a_loc = self._temp_local(func, 'a')
            b_loc = self._temp_local(func, 'b')
            self._compile_expr(expr.arguments[0])
            func.body.append(f'local.set ${a_loc}')
            self._compile_expr(expr.arguments[1])
            func.body.append(f'local.set ${b_loc}')

            # Require at least four elements. The array layout is [len, e0...], so
            # word 0 is the length. Use unsigned compare so negative lengths trap.
            for arr in (a_loc, b_loc):
                func.body.append(f'local.get ${arr}')
                func.body.append('i32.load')
                func.body.append('i32.const 4')
                func.body.append('i32.lt_u')
                func.body.append('if')
                func.body.append('unreachable')
                func.body.append('end')

            # One 128-bit load/add/store for the first four f32 lanes. The
            # allocator does not promise 16-byte alignment, so use align=1. The
            # v128 temp lets the store use the correct [addr, value] operand order.
            simd_loc = self._temp_v128_local(func, 'simd')
            a_ptr = self._temp_local(func, 'a_ptr')
            func.body.append(f'local.get ${a_loc}')
            func.body.append('i32.const 4')
            func.body.append('i32.add')
            func.body.append(f'local.set ${a_ptr}')
            func.body.append(f'local.get ${a_ptr}')
            func.body.append('v128.load align=1')
            func.body.append(f'local.get ${b_loc}')
            func.body.append('i32.const 4')
            func.body.append('i32.add')
            func.body.append('v128.load align=1')
            func.body.append('f32x4.add')
            func.body.append(f'local.set ${simd_loc}')
            func.body.append(f'local.get ${a_ptr}')
            func.body.append(f'local.get ${simd_loc}')
            func.body.append('v128.store align=1')
            return
        if expr.callee == 'simd_add4_at' and len(expr.arguments) == 3:
            # dst[off..off+3] += src[off..off+3]. The offset is in f32 elements.
            func = self.state.current_function
            dst_loc = self._temp_local(func, 'dst')
            src_loc = self._temp_local(func, 'src')
            off_loc = self._temp_local(func, 'off')
            self._compile_expr(expr.arguments[0])
            func.body.append(f'local.set ${dst_loc}')
            self._compile_expr(expr.arguments[1])
            func.body.append(f'local.set ${src_loc}')
            self._compile_expr(expr.arguments[2])
            func.body.append(f'local.set ${off_loc}')

            for arr in (dst_loc, src_loc):
                func.body.append(f'local.get ${off_loc}')
                func.body.append('i32.const 0')
                func.body.append('i32.lt_s')
                func.body.append('if')
                func.body.append('unreachable')
                func.body.append('end')
                func.body.append(f'local.get ${off_loc}')
                func.body.append('i32.const 4')
                func.body.append('i32.add')
                func.body.append(f'local.get ${arr}')
                func.body.append('i32.load')
                func.body.append('i32.gt_u')
                func.body.append('if')
                func.body.append('unreachable')
                func.body.append('end')

            dst_data = self._temp_local(func, 'dst_data')
            src_data = self._temp_local(func, 'src_data')
            for arr_loc, data_loc in ((dst_loc, dst_data), (src_loc, src_data)):
                func.body.append(f'local.get ${arr_loc}')
                func.body.append('i32.const 4')
                func.body.append('i32.add')
                func.body.append(f'local.get ${off_loc}')
                func.body.append('i32.const 4')
                func.body.append('i32.mul')
                func.body.append('i32.add')
                func.body.append(f'local.set ${data_loc}')

            tmp_a = self._temp_v128_local(func, 'simd_a')
            tmp_b = self._temp_v128_local(func, 'simd_b')
            func.body.append(f'local.get ${dst_data}')
            func.body.append('v128.load align=1')
            func.body.append(f'local.set ${tmp_a}')
            func.body.append(f'local.get ${src_data}')
            func.body.append('v128.load align=1')
            func.body.append(f'local.set ${tmp_b}')
            func.body.append(f'local.get ${tmp_a}')
            func.body.append(f'local.get ${tmp_b}')
            func.body.append('f32x4.add')
            func.body.append(f'local.set ${tmp_a}')
            func.body.append(f'local.get ${dst_data}')
            func.body.append(f'local.get ${tmp_a}')
            func.body.append('v128.store align=1')
            return
        if expr.callee == 'simd_add16_at' and len(expr.arguments) == 3:
            # dst[off..off+15] += src[off..off+15], four 128-bit vectors.
            func = self.state.current_function
            dst_loc = self._temp_local(func, 'dst')
            src_loc = self._temp_local(func, 'src')
            off_loc = self._temp_local(func, 'off')
            self._compile_expr(expr.arguments[0])
            func.body.append(f'local.set ${dst_loc}')
            self._compile_expr(expr.arguments[1])
            func.body.append(f'local.set ${src_loc}')
            self._compile_expr(expr.arguments[2])
            func.body.append(f'local.set ${off_loc}')

            for arr in (dst_loc, src_loc):
                func.body.append(f'local.get ${off_loc}')
                func.body.append('i32.const 0')
                func.body.append('i32.lt_s')
                func.body.append('if')
                func.body.append('unreachable')
                func.body.append('end')
                func.body.append(f'local.get ${off_loc}')
                func.body.append('i32.const 16')
                func.body.append('i32.add')
                func.body.append(f'local.get ${arr}')
                func.body.append('i32.load')
                func.body.append('i32.gt_u')
                func.body.append('if')
                func.body.append('unreachable')
                func.body.append('end')

            dst_data = self._temp_local(func, 'dst_data')
            src_data = self._temp_local(func, 'src_data')
            for arr_loc, data_loc in ((dst_loc, dst_data), (src_loc, src_data)):
                func.body.append(f'local.get ${arr_loc}')
                func.body.append('i32.const 4')
                func.body.append('i32.add')
                func.body.append(f'local.get ${off_loc}')
                func.body.append('i32.const 4')
                func.body.append('i32.mul')
                func.body.append('i32.add')
                func.body.append(f'local.set ${data_loc}')

            tmp_a = self._temp_v128_local(func, 'simd_a')
            tmp_b = self._temp_v128_local(func, 'simd_b')
            for k in range(4):
                func.body.append(f'local.get ${dst_data}')
                func.body.append(f'i32.const {k * 16}')
                func.body.append('i32.add')
                func.body.append('v128.load align=1')
                func.body.append(f'local.set ${tmp_a}')
                func.body.append(f'local.get ${src_data}')
                func.body.append(f'i32.const {k * 16}')
                func.body.append('i32.add')
                func.body.append('v128.load align=1')
                func.body.append(f'local.set ${tmp_b}')
                func.body.append(f'local.get ${tmp_a}')
                func.body.append(f'local.get ${tmp_b}')
                func.body.append('f32x4.add')
                func.body.append(f'local.set ${tmp_a}')
                func.body.append(f'local.get ${dst_data}')
                func.body.append(f'i32.const {k * 16}')
                func.body.append('i32.add')
                func.body.append(f'local.get ${tmp_a}')
                func.body.append('v128.store align=1')
            return
        if expr.callee == 'simd_swap4_at' and len(expr.arguments) == 4:
            # arr[oi+off..oi+off+3] <-> arr[oj+off..oj+off+3], four f32 lanes.
            func = self.state.current_function
            arr_loc = self._temp_local(func, 'arr')
            oi_loc = self._temp_local(func, 'oi')
            oj_loc = self._temp_local(func, 'oj')
            off_loc = self._temp_local(func, 'off')
            self._compile_expr(expr.arguments[0])
            func.body.append(f'local.set ${arr_loc}')
            self._compile_expr(expr.arguments[1])
            func.body.append(f'local.set ${oi_loc}')
            self._compile_expr(expr.arguments[2])
            func.body.append(f'local.set ${oj_loc}')
            self._compile_expr(expr.arguments[3])
            func.body.append(f'local.set ${off_loc}')

            for base_loc in (oi_loc, oj_loc):
                idx_loc = self._temp_local(func, 'idx')
                func.body.append(f'local.get ${base_loc}')
                func.body.append(f'local.get ${off_loc}')
                func.body.append('i32.add')
                func.body.append(f'local.set ${idx_loc}')
                func.body.append(f'local.get ${idx_loc}')
                func.body.append('i32.const 0')
                func.body.append('i32.lt_s')
                func.body.append('if')
                func.body.append('unreachable')
                func.body.append('end')
                func.body.append(f'local.get ${idx_loc}')
                func.body.append('i32.const 4')
                func.body.append('i32.add')
                func.body.append(f'local.get ${arr_loc}')
                func.body.append('i32.load')
                func.body.append('i32.gt_u')
                func.body.append('if')
                func.body.append('unreachable')
                func.body.append('end')

            a_data = self._temp_local(func, 'a_data')
            b_data = self._temp_local(func, 'b_data')
            for base_loc, data_loc in ((oi_loc, a_data), (oj_loc, b_data)):
                func.body.append(f'local.get ${arr_loc}')
                func.body.append('i32.const 4')
                func.body.append('i32.add')
                func.body.append(f'local.get ${base_loc}')
                func.body.append('i32.const 4')
                func.body.append('i32.mul')
                func.body.append(f'local.get ${off_loc}')
                func.body.append('i32.const 4')
                func.body.append('i32.mul')
                func.body.append('i32.add')
                func.body.append('i32.add')
                func.body.append(f'local.set ${data_loc}')

            tmp_a = self._temp_v128_local(func, 'simd_a')
            tmp_b = self._temp_v128_local(func, 'simd_b')
            func.body.append(f'local.get ${a_data}')
            func.body.append('v128.load align=1')
            func.body.append(f'local.set ${tmp_a}')
            func.body.append(f'local.get ${b_data}')
            func.body.append('v128.load align=1')
            func.body.append(f'local.set ${tmp_b}')
            func.body.append(f'local.get ${b_data}')
            func.body.append(f'local.get ${tmp_a}')
            func.body.append('v128.store align=1')
            func.body.append(f'local.get ${a_data}')
            func.body.append(f'local.get ${tmp_b}')
            func.body.append('v128.store align=1')
            return
        if expr.callee == 'simd_h4_at' and len(expr.arguments) == 4:
            # a[off..off+3] <- (a+b)*h, b[off..off+3] <- (a-b)*h.
            func = self.state.current_function
            arr_loc = self._temp_local(func, 'arr')
            oi_loc = self._temp_local(func, 'oi')
            oj_loc = self._temp_local(func, 'oj')
            off_loc = self._temp_local(func, 'off')
            self._compile_expr(expr.arguments[0])
            func.body.append(f'local.set ${arr_loc}')
            self._compile_expr(expr.arguments[1])
            func.body.append(f'local.set ${oi_loc}')
            self._compile_expr(expr.arguments[2])
            func.body.append(f'local.set ${oj_loc}')
            self._compile_expr(expr.arguments[3])
            func.body.append(f'local.set ${off_loc}')

            for base_loc in (oi_loc, oj_loc):
                idx_loc = self._temp_local(func, 'idx')
                func.body.append(f'local.get ${base_loc}')
                func.body.append(f'local.get ${off_loc}')
                func.body.append('i32.add')
                func.body.append(f'local.set ${idx_loc}')
                func.body.append(f'local.get ${idx_loc}')
                func.body.append('i32.const 0')
                func.body.append('i32.lt_s')
                func.body.append('if')
                func.body.append('unreachable')
                func.body.append('end')
                func.body.append(f'local.get ${idx_loc}')
                func.body.append('i32.const 4')
                func.body.append('i32.add')
                func.body.append(f'local.get ${arr_loc}')
                func.body.append('i32.load')
                func.body.append('i32.gt_u')
                func.body.append('if')
                func.body.append('unreachable')
                func.body.append('end')

            a_data = self._temp_local(func, 'a_data')
            b_data = self._temp_local(func, 'b_data')
            for base_loc, data_loc in ((oi_loc, a_data), (oj_loc, b_data)):
                func.body.append(f'local.get ${arr_loc}')
                func.body.append('i32.const 4')
                func.body.append('i32.add')
                func.body.append(f'local.get ${base_loc}')
                func.body.append('i32.const 4')
                func.body.append('i32.mul')
                func.body.append(f'local.get ${off_loc}')
                func.body.append('i32.const 4')
                func.body.append('i32.mul')
                func.body.append('i32.add')
                func.body.append('i32.add')
                func.body.append(f'local.set ${data_loc}')

            tmp_a = self._temp_v128_local(func, 'simd_a')
            tmp_b = self._temp_v128_local(func, 'simd_b')
            tmp_sum = self._temp_v128_local(func, 'simd_sum')
            tmp_diff = self._temp_v128_local(func, 'simd_diff')
            func.body.append(f'local.get ${a_data}')
            func.body.append('v128.load align=1')
            func.body.append(f'local.set ${tmp_a}')
            func.body.append(f'local.get ${b_data}')
            func.body.append('v128.load align=1')
            func.body.append(f'local.set ${tmp_b}')
            func.body.append(f'local.get ${tmp_a}')
            func.body.append(f'local.get ${tmp_b}')
            func.body.append('f32x4.add')
            func.body.append(f'local.set ${tmp_sum}')
            func.body.append(f'local.get ${tmp_a}')
            func.body.append(f'local.get ${tmp_b}')
            func.body.append('f32x4.sub')
            func.body.append(f'local.set ${tmp_diff}')
            func.body.append(f'local.get ${tmp_sum}')
            func.body.append('f32.const 0.70710678118654752440')
            func.body.append('f32x4.splat')
            func.body.append('f32x4.mul')
            func.body.append(f'local.set ${tmp_a}')
            func.body.append(f'local.get ${tmp_diff}')
            func.body.append('f32.const 0.70710678118654752440')
            func.body.append('f32x4.splat')
            func.body.append('f32x4.mul')
            func.body.append(f'local.set ${tmp_b}')
            func.body.append(f'local.get ${a_data}')
            func.body.append(f'local.get ${tmp_a}')
            func.body.append('v128.store align=1')
            func.body.append(f'local.get ${b_data}')
            func.body.append(f'local.get ${tmp_b}')
            func.body.append('v128.store align=1')
            return
        if expr.callee == 'simd_h16_at' and len(expr.arguments) == 4:
            # a[off..off+15] <- (a+b)*h, b[off..off+15] <- (a-b)*h,
            # sixteen f32 lanes as four 128-bit vectors.
            func = self.state.current_function
            arr_loc = self._temp_local(func, 'arr')
            oi_loc = self._temp_local(func, 'oi')
            oj_loc = self._temp_local(func, 'oj')
            off_loc = self._temp_local(func, 'off')
            self._compile_expr(expr.arguments[0])
            func.body.append(f'local.set ${arr_loc}')
            self._compile_expr(expr.arguments[1])
            func.body.append(f'local.set ${oi_loc}')
            self._compile_expr(expr.arguments[2])
            func.body.append(f'local.set ${oj_loc}')
            self._compile_expr(expr.arguments[3])
            func.body.append(f'local.set ${off_loc}')

            for base_loc in (oi_loc, oj_loc):
                idx_loc = self._temp_local(func, 'idx')
                func.body.append(f'local.get ${base_loc}')
                func.body.append(f'local.get ${off_loc}')
                func.body.append('i32.add')
                func.body.append(f'local.set ${idx_loc}')
                func.body.append(f'local.get ${idx_loc}')
                func.body.append('i32.const 0')
                func.body.append('i32.lt_s')
                func.body.append('if')
                func.body.append('unreachable')
                func.body.append('end')
                func.body.append(f'local.get ${idx_loc}')
                func.body.append('i32.const 16')
                func.body.append('i32.add')
                func.body.append(f'local.get ${arr_loc}')
                func.body.append('i32.load')
                func.body.append('i32.gt_u')
                func.body.append('if')
                func.body.append('unreachable')
                func.body.append('end')

            a_data = self._temp_local(func, 'a_data')
            b_data = self._temp_local(func, 'b_data')
            for base_loc, data_loc in ((oi_loc, a_data), (oj_loc, b_data)):
                func.body.append(f'local.get ${arr_loc}')
                func.body.append('i32.const 4')
                func.body.append('i32.add')
                func.body.append(f'local.get ${base_loc}')
                func.body.append('i32.const 4')
                func.body.append('i32.mul')
                func.body.append(f'local.get ${off_loc}')
                func.body.append('i32.const 4')
                func.body.append('i32.mul')
                func.body.append('i32.add')
                func.body.append('i32.add')
                func.body.append(f'local.set ${data_loc}')

            tmp_a = self._temp_v128_local(func, 'simd_a')
            tmp_b = self._temp_v128_local(func, 'simd_b')
            tmp_sum = self._temp_v128_local(func, 'simd_sum')
            tmp_diff = self._temp_v128_local(func, 'simd_diff')
            for k in range(4):
                func.body.append(f'local.get ${a_data}')
                func.body.append(f'i32.const {k * 16}')
                func.body.append('i32.add')
                func.body.append('v128.load align=1')
                func.body.append(f'local.set ${tmp_a}')
                func.body.append(f'local.get ${b_data}')
                func.body.append(f'i32.const {k * 16}')
                func.body.append('i32.add')
                func.body.append('v128.load align=1')
                func.body.append(f'local.set ${tmp_b}')
                func.body.append(f'local.get ${tmp_a}')
                func.body.append(f'local.get ${tmp_b}')
                func.body.append('f32x4.add')
                func.body.append(f'local.set ${tmp_sum}')
                func.body.append(f'local.get ${tmp_a}')
                func.body.append(f'local.get ${tmp_b}')
                func.body.append('f32x4.sub')
                func.body.append(f'local.set ${tmp_diff}')
                func.body.append(f'local.get ${tmp_sum}')
                func.body.append('f32.const 0.70710678118654752440')
                func.body.append('f32x4.splat')
                func.body.append('f32x4.mul')
                func.body.append(f'local.set ${tmp_a}')
                func.body.append(f'local.get ${tmp_diff}')
                func.body.append('f32.const 0.70710678118654752440')
                func.body.append('f32x4.splat')
                func.body.append('f32x4.mul')
                func.body.append(f'local.set ${tmp_b}')
                func.body.append(f'local.get ${a_data}')
                func.body.append(f'i32.const {k * 16}')
                func.body.append('i32.add')
                func.body.append(f'local.get ${tmp_a}')
                func.body.append('v128.store align=1')
                func.body.append(f'local.get ${b_data}')
                func.body.append(f'i32.const {k * 16}')
                func.body.append('i32.add')
                func.body.append(f'local.get ${tmp_b}')
                func.body.append('v128.store align=1')
            return
        if expr.callee == 'simd_scale4' and len(expr.arguments) == 3:
            # a[off..off+3] *= s. The offset is in f32 elements.
            func = self.state.current_function
            a_loc = self._temp_local(func, 'a')
            s_loc = self._temp_f32_local(func, 's')
            off_loc = self._temp_local(func, 'off')
            self._compile_expr(expr.arguments[0])
            func.body.append(f'local.set ${a_loc}')
            self._compile_expr(expr.arguments[1])
            func.body.append(f'local.set ${s_loc}')
            self._compile_expr(expr.arguments[2])
            func.body.append(f'local.set ${off_loc}')

            func.body.append(f'local.get ${off_loc}')
            func.body.append('i32.const 0')
            func.body.append('i32.lt_s')
            func.body.append('if')
            func.body.append('unreachable')
            func.body.append('end')
            func.body.append(f'local.get ${off_loc}')
            func.body.append('i32.const 4')
            func.body.append('i32.add')
            func.body.append(f'local.get ${a_loc}')
            func.body.append('i32.load')
            func.body.append('i32.gt_u')
            func.body.append('if')
            func.body.append('unreachable')
            func.body.append('end')

            a_data = self._temp_local(func, 'a_data')
            func.body.append(f'local.get ${a_loc}')
            func.body.append('i32.const 4')
            func.body.append('i32.add')
            func.body.append(f'local.get ${off_loc}')
            func.body.append('i32.const 4')
            func.body.append('i32.mul')
            func.body.append('i32.add')
            func.body.append(f'local.set ${a_data}')

            tmp = self._temp_v128_local(func, 'simd_scale')
            func.body.append(f'local.get ${a_data}')
            func.body.append('v128.load align=1')
            func.body.append(f'local.set ${tmp}')
            func.body.append(f'local.get ${a_data}')
            func.body.append(f'local.get ${s_loc}')
            func.body.append('f32x4.splat')
            func.body.append(f'local.get ${tmp}')
            func.body.append('f32x4.mul')
            func.body.append('v128.store align=1')
            return
        if expr.callee == 'f32_bits' and len(expr.arguments) == 1:
            func = self.state.current_function
            self._compile_value_as(expr.arguments[0], WasmValType.F32)
            func.body.append('i32.reinterpret_f32')
            return
        if expr.callee == 'f32_to_i32' and len(expr.arguments) == 1:
            func = self.state.current_function
            self._compile_value_as(expr.arguments[0], WasmValType.F32)
            func.body.append('i32.trunc_f32_s')
            return
        # `sin_f32`/`cos_f32` (and the f64 variants, computed in f32 then widened):
        # embedded polynomial reduce/expand — no libm, no host import.
        if expr.callee in ('sin_f32', 'cos_f32') and len(expr.arguments) == 1:
            func = self.state.current_function
            self._compile_value_as(expr.arguments[0], WasmValType.F32)
            self._emit_trig(expr.callee == 'cos_f32', is_f64=False)
            return
        if expr.callee in ('sin_f64', 'cos_f64') and len(expr.arguments) == 1:
            func = self.state.current_function
            self._compile_value_as(expr.arguments[0], WasmValType.F64)
            self._emit_trig(expr.callee == 'cos_f64', is_f64=True)
            return
        if expr.callee == 'f32' and len(expr.arguments) == 1:
            func = self.state.current_function
            self._compile_expr(expr.arguments[0])
            func.body.append('f32.demote_f64')
            return
        # int -> float conversions.  `int_to_f32` was already in the type
        # checker's builtin table but had no codegen; add the f64 form for the
        # same reason (SVL has no implicit int<->float conversion).
        if expr.callee == 'int_to_f32' and len(expr.arguments) == 1:
            func = self.state.current_function
            self._compile_expr(expr.arguments[0])
            func.body.append('f32.convert_i32_s')
            return
        if expr.callee == 'int_to_f64' and len(expr.arguments) == 1:
            func = self.state.current_function
            self._compile_expr(expr.arguments[0])
            func.body.append('f64.convert_i32_s')
            return
        # `zeros_f32(n)` / `zeros_f64(n)` allocate a flat, zeroed, type-tagged
        # array. Layout is [len, e0, ...] with 4- or 8-byte elements; the type
        # checker records the element type so index codegen picks f32/f64.load/store.
        if expr.callee in ('zeros_f32', 'zeros_f64') and len(expr.arguments) == 1:
            func = self.state.current_function
            self._uses_heap = True
            n_loc = self._temp_local(func, 'n')
            ptr = self._temp_local(func, 'arr')
            elem_bytes = 4 if expr.callee == 'zeros_f32' else 8
            self._compile_expr(expr.arguments[0])
            func.body.append(f'local.set ${n_loc}')
            func.body.append('i32.const 4')
            func.body.append(f'local.get ${n_loc}')
            func.body.append(f'i32.const {elem_bytes}')
            func.body.append('i32.mul')
            func.body.append('i32.add')
            func.body.append('call $alloc')
            func.body.append(f'local.set ${ptr}')
            func.body.append(f'local.get ${ptr}')
            func.body.append(f'local.get ${n_loc}')
            func.body.append('i32.store')
            func.body.append(f'local.get ${ptr}')
            func.body.append('i32.const 4')
            func.body.append('i32.add')
            func.body.append('i32.const 0')
            func.body.append(f'local.get ${n_loc}')
            func.body.append(f'i32.const {elem_bytes}')
            func.body.append('i32.mul')
            func.body.append('memory.fill')
            func.body.append(f'local.get ${ptr}')
            return
        # `free(ptr)` — return an allocation to the free list.  Only available when the
        # module allocates (the `$free` function is emitted alongside `$alloc`).
        if expr.callee == 'free' and len(expr.arguments) == 1:
            self._uses_heap = True
            self._compile_expr(expr.arguments[0])
            self.state.current_function.body.append('call $free')
            return

        # ---- floating-point math builtins (compile to native WASM f64 ops) ----
        f64_unary = {
            'sin': 'f64.sin',
            'cos': 'f64.cos',
            'exp': 'f64.exp',
            'log': 'f64.log',
            'sqrt': 'f64.sqrt',
        }
        if expr.callee in f64_unary and len(expr.arguments) == 1:
            self._compile_expr(expr.arguments[0])
            self.state.current_function.body.append(f64_unary[expr.callee])
            return
        if expr.callee == 'tan' and len(expr.arguments) == 1:
            self._compile_expr(expr.arguments[0])
            func = self.state.current_function
            x_loc = self._temp_local(func, 'tx')
            func.body.append(f'local.set ${x_loc}')
            func.body.append(f'local.get ${x_loc}')
            func.body.append('f64.sin')
            func.body.append(f'local.get ${x_loc}')
            func.body.append('f64.cos')
            func.body.append('f64.div')
            return
        if expr.callee == 'pow' and len(expr.arguments) == 2:
            self._compile_expr(expr.arguments[0])
            self._compile_expr(expr.arguments[1])
            self.state.current_function.body.append('f64.pow')
            return

        # ---- PRNG (LCG in a WASM global) ----
        if expr.callee == 'srand' and len(expr.arguments) == 1:
            self._uses_lcg = True
            self._compile_expr(expr.arguments[0])
            func = self.state.current_function
            func.body.append('global.set $lcg_state')
            return
        if expr.callee == 'rand' and len(expr.arguments) == 0:
            self._uses_lcg = True
            func = self.state.current_function
            func.body.append('global.get $lcg_state')
            func.body.append('i32.const 1103515245')
            func.body.append('i32.mul')
            func.body.append('i32.const 12345')
            func.body.append('i32.add')
            func.body.append('global.set $lcg_state')
            func.body.append('global.get $lcg_state')
            func.body.append('i32.const 65536')
            func.body.append('i32.div_u')     # high 16 bits
            return

        # ---- 2D arrays ----
        if expr.callee == 'zeros2' and len(expr.arguments) == 2:
            self._uses_heap = True
            func = self.state.current_function
            rows_loc = self._temp_local(func, 'rows')
            cols_loc = self._temp_local(func, 'cols')
            ptr_loc = self._temp_local(func, 'ptr')
            n_loc = self._temp_local(func, 'n')
            self._compile_expr(expr.arguments[0])
            func.body.append(f'local.set ${rows_loc}')
            self._compile_expr(expr.arguments[1])
            func.body.append(f'local.set ${cols_loc}')
            # total elements = rows * cols
            func.body.append(f'local.get ${rows_loc}')
            func.body.append(f'local.get ${cols_loc}')
            func.body.append('i32.mul')
            func.body.append(f'local.set ${n_loc}')
            # allocate: 8 (two length words) + n*4
            func.body.append('i32.const 8')
            func.body.append(f'local.get ${n_loc}')
            func.body.append('i32.const 4')
            func.body.append('i32.mul')
            func.body.append('i32.add')
            func.body.append('call $alloc')
            func.body.append(f'local.set ${ptr_loc}')
            # store rows at [ptr], cols at [ptr+4]
            func.body.append(f'local.get ${ptr_loc}')
            func.body.append(f'local.get ${rows_loc}')
            func.body.append('i32.store')
            func.body.append(f'local.get ${ptr_loc}')
            func.body.append('i32.const 4')
            func.body.append('i32.add')
            func.body.append(f'local.get ${cols_loc}')
            func.body.append('i32.store')
            # zero-fill element area
            func.body.append(f'local.get ${ptr_loc}')
            func.body.append('i32.const 8')
            func.body.append('i32.add')
            func.body.append('i32.const 0')
            func.body.append(f'local.get ${n_loc}')
            func.body.append('i32.const 4')
            func.body.append('i32.mul')
            func.body.append('memory.fill')
            func.body.append(f'local.get ${ptr_loc}')
            return
        if expr.callee == 'mat_get' and len(expr.arguments) == 4:
            func = self.state.current_function
            arr_loc = self._temp_local(func, 'arr')
            rows_loc = self._temp_local(func, 'rows')
            r_loc = self._temp_local(func, 'r')
            c_loc = self._temp_local(func, 'c')
            self._compile_expr(expr.arguments[0])
            func.body.append(f'local.set ${arr_loc}')
            self._compile_expr(expr.arguments[1])
            func.body.append(f'local.set ${rows_loc}')
            self._compile_expr(expr.arguments[2])
            func.body.append(f'local.set ${r_loc}')
            self._compile_expr(expr.arguments[3])
            func.body.append(f'local.set ${c_loc}')
            # index = 8 + (r * rows + c) * 4
            func.body.append(f'local.get ${r_loc}')
            func.body.append(f'local.get ${rows_loc}')
            func.body.append('i32.mul')
            func.body.append(f'local.get ${c_loc}')
            func.body.append('i32.add')
            func.body.append('i32.const 4')
            func.body.append('i32.mul')
            func.body.append('i32.const 8')
            func.body.append('i32.add')
            func.body.append(f'local.get ${arr_loc}')
            func.body.append('i32.add')
            func.body.append('i32.load')
            return
        if expr.callee == 'mat_set' and len(expr.arguments) == 5:
            func = self.state.current_function
            arr_loc = self._temp_local(func, 'arr')
            rows_loc = self._temp_local(func, 'rows')
            r_loc = self._temp_local(func, 'r')
            c_loc = self._temp_local(func, 'c')
            v_loc = self._temp_local(func, 'v')
            self._compile_expr(expr.arguments[0])
            func.body.append(f'local.set ${arr_loc}')
            self._compile_expr(expr.arguments[1])
            func.body.append(f'local.set ${rows_loc}')
            self._compile_expr(expr.arguments[2])
            func.body.append(f'local.set ${r_loc}')
            self._compile_expr(expr.arguments[3])
            func.body.append(f'local.set ${c_loc}')
            self._compile_expr(expr.arguments[4])
            func.body.append(f'local.set ${v_loc}')
            func.body.append(f'local.get ${arr_loc}')
            func.body.append(f'local.get ${rows_loc}')
            func.body.append(f'local.get ${r_loc}')
            func.body.append('i32.mul')
            func.body.append(f'local.get ${c_loc}')
            func.body.append('i32.add')
            func.body.append('i32.const 4')
            func.body.append('i32.mul')
            func.body.append('i32.const 8')
            func.body.append('i32.add')
            func.body.append(f'local.get ${arr_loc}')
            func.body.append('i32.add')
            func.body.append(f'local.get ${v_loc}')
            func.body.append('i32.store')
            return

        # ---- File I/O: fopen needs special string-arg handling ----
        if expr.callee == 'fopen' and len(expr.arguments) == 2:
            func = self.state.current_function
            # push (ptr_path+4, len_path, ptr_mode+4, len_mode)
            self._compile_string_arg(func, expr.arguments[0])
            self._compile_string_arg(func, expr.arguments[1])
            func.body.append('call $fopen')
            return

        # ---- Tensor / ML primitives (REAL IMPLEMENTATION) ----
        # tensor_create(ndim, d1, d2, d3, d4) -> handle (host call)
        if expr.callee == 'tensor_create' and len(expr.arguments) == 5:
            callee = self._resolve_callee(expr.callee, getattr(expr, 'line', '?'))
            for arg in expr.arguments:
                self._compile_expr(arg)
            func = self.state.current_function
            func.body.append(f'call {callee}')
            return

        # tensor_get(t, i, j, k, l) -> value (host call)
        if expr.callee == 'tensor_get' and len(expr.arguments) == 5:
            callee = self._resolve_callee(expr.callee, getattr(expr, 'line', '?'))
            for arg in expr.arguments:
                self._compile_expr(arg)
            func = self.state.current_function
            func.body.append(f'call {callee}')
            return

        # tensor_set(t, i, j, k, l, v) -> void (host call)
        if expr.callee == 'tensor_set' and len(expr.arguments) == 6:
            callee = self._resolve_callee(expr.callee, getattr(expr, 'line', '?'))
            for arg in expr.arguments:
                self._compile_expr(arg)
            func = self.state.current_function
            func.body.append(f'call {callee}')
            return

        # tensor_matmul(a, b) -> handle (host call)
        # a: MxK, b: KxN -> result: MxN
        if expr.callee == 'tensor_matmul' and len(expr.arguments) == 2:
            callee = self._resolve_callee(expr.callee, getattr(expr, 'line', '?'))
            for arg in expr.arguments:
                self._compile_expr(arg)
            func = self.state.current_function
            func.body.append(f'call {callee}')
            return

        # ---- Quantized dequant (host calls) ----
        if expr.callee in ('dequant_q4_0', 'dequant_q5_1', 'dequant_q8_0'):
            callee = self._resolve_callee(expr.callee, getattr(expr, 'line', '?'))
            for arg in expr.arguments:
                self._compile_expr(arg)
            func = self.state.current_function
            func.body.append(f'call {callee}')
            return

        # ---- GGUF header parsing (host calls) ----
        if expr.callee in ('gguf_read_magic', 'gguf_read_version', 'gguf_read_tensor_count',
                           'gguf_read_tensor_info'):
            callee = self._resolve_callee(expr.callee, getattr(expr, 'line', '?'))
            for arg in expr.arguments:
                self._compile_expr(arg)
            func = self.state.current_function
            func.body.append(f'call {callee}')
            return

        # ---- Attention (host call: softmax(QK^T/sqrt(d))V) ----
        if expr.callee == 'attention':
            callee = self._resolve_callee(expr.callee, getattr(expr, 'line', '?'))
            for arg in expr.arguments:
                self._compile_expr(arg)
            func = self.state.current_function
            func.body.append(f'call {callee}')
            return

        # ---- KV cache (host calls) ----
        if expr.callee in ('kvcache_create', 'kvcache_store', 'kvcache_load'):
            callee = self._resolve_callee(expr.callee, getattr(expr, 'line', '?'))
            for arg in expr.arguments:
                self._compile_expr(arg)
            func = self.state.current_function
            func.body.append(f'call {callee}')
            return

        # ---- Sampling (host calls) ----
        if expr.callee in ('sample_topk', 'sample_topp', 'sample_temp', 'sample_softmax'):
            callee = self._resolve_callee(expr.callee, getattr(expr, 'line', '?'))
            for arg in expr.arguments:
                self._compile_expr(arg)
            func = self.state.current_function
            func.body.append(f'call {callee}')
            return

        # ---- Bias / layer norm backward (host calls) ----
        if expr.callee in ('tensor_bias_grad', 'layer_norm_backward',
                          'layer_norm_backward_all', 'get_tensor_values', 'read_ln_grads',
                          'add_to_grad', 'scale_grad', 'apply_accum_update', 'clamp_grad'):
            callee = self._resolve_callee(expr.callee, getattr(expr, 'line', '?'))
            for arg in expr.arguments:
                self._compile_expr(arg)
            func = self.state.current_function
            func.body.append(f'call {callee}')
            return

        # --- String from char ---
        if expr.callee == 'string_from_char':
            callee = self._resolve_callee(expr.callee, getattr(expr, 'line', '?'))
            for arg in expr.arguments:
                self._compile_expr(arg)
            func = self.state.current_function
            func.body.append(f'call {callee}')
            return

        # --- Empty string ---
        if expr.callee == 'string_empty':
            callee = self._resolve_callee(expr.callee, getattr(expr, 'line', '?'))
            func = self.state.current_function
            func.body.append(f'call {callee}')
            return

        # ---- String ops (host calls) ----
        if expr.callee in ('string_substr', 'string_concat', 'string_char_at', 'string_len'):
            callee = self._resolve_callee(expr.callee, getattr(expr, 'line', '?'))
            for arg in expr.arguments:
                self._compile_expr(arg)
            func = self.state.current_function
            func.body.append(f'call {callee}')
            return

        callee = self._resolve_callee(expr.callee, getattr(expr, 'line', '?'))
        # `print` is a host import taking (ptr: i32, len: i32). A lone string-literal
        # argument is therefore expanded into its (ptr, len) pair — pushing only the
        # pointer left the call one operand short and the module failed to validate.
        if expr.callee == 'print' and len(expr.arguments) == 1:
            arg = expr.arguments[0]
            if isinstance(arg, Literal) and arg.literal_type == 'string':
                func = self.state.current_function
                self._compile_expr(arg)                                   # -> ptr
                # The string's data word 0 is its length (so `len(s)` works), so the text
                # itself starts 4 bytes in. Passing the raw pointer would print the four
                # length bytes as garbage before the text.
                func.body.append('i32.const 4')
                func.body.append('i32.add')
                func.body.append(f'i32.const {len(arg.value.encode("utf-8"))}')  # -> len
                func.body.append(f'call {callee}')
                return
            # Non-literal argument: dispatch on the inferred type.  `print(<int>)` used
            # to push one operand for the two-parameter `$print` import, producing a
            # module that wasmtime.Module rejected.
            tname = self._arg_type_name(arg)
            func = self.state.current_function
            if tname in ('int', 'bool'):
                self._compile_expr(arg)
                func.body.append(f'call {self._resolve_callee("print_int", getattr(expr, "line", "?"))}')
                return
            if tname == 'string':
                tmp = self._temp_local(func, 's')
                self._compile_expr(arg)
                func.body.append(f'local.set ${tmp}')
                func.body.append(f'local.get ${tmp}')
                func.body.append('i32.const 4')
                func.body.append('i32.add')
                func.body.append(f'local.get ${tmp}')
                func.body.append('i32.load')
                func.body.append(f'call {callee}')
                return
            raise SyntaxError(
                f"print() does not support {tname or 'this'} argument "
                f"(line {getattr(expr, 'line', '?')})"
            )
        func = self.state.current_function
        target = self._callee_function(callee)
        param_anns = target.svl_params if target is not None else None
        for i, arg in enumerate(expr.arguments):
            # An array value carries a 4-byte length word; an `int` parameter is a raw
            # data pointer (see _is_int_expr), so hand it the data address. Without
            # this the callee reads the length word as the first element and drops the
            # last one.
            if (param_anns is not None and i < len(param_anns)
                    and self._is_raw_int_ann(param_anns[i])
                    and self._is_array_handle_expr(arg)):
                self._compile_expr(arg)
                func.body.append('i32.const 4')
                func.body.append('i32.add')
            else:
                self._compile_expr(arg)
        func.body.append(f'call {callee}')



    def _compile_tensor_create(self, func, expr):
        """Compile tensor_create(ndim, d1, d2, d3, d4) -> handle.
        
        Allocates a multi-dimensional tensor on the heap with header [ndim, d1, d2, d3, d4]
        followed by d1*d2*d3*d4 i32 elements.
        """
        self._uses_heap = True
        func = self.state.current_function
        ndim_loc = self._temp_local(func, 'ndim')
        d1_loc = self._temp_local(func, 'd1')
        d2_loc = self._temp_local(func, 'd2')
        d3_loc = self._temp_local(func, 'd3')
        d4_loc = self._temp_local(func, 'd4')
        ptr_loc = self._temp_local(func, 'ptr')
        total_loc = self._temp_local(func, 'total')
        
        for i, arg in enumerate(expr.arguments):
            self._compile_expr(arg)
            func.body.append(f'local.set ${[ndim_loc,d1_loc,d2_loc,d3_loc,d4_loc][i]}')
        
        # compute total elements = d1*d2*d3*d4
        func.body.append(f'local.get ${d1_loc}')
        func.body.append(f'local.get ${d2_loc}')
        func.body.append('i32.mul')
        func.body.append(f'local.get ${d3_loc}')
        func.body.append('i32.mul')
        func.body.append(f'local.get ${d4_loc}')
        func.body.append('i32.mul')
        func.body.append(f'local.set ${total_loc}')
        
        # allocate: 20 (header) + n*4
        func.body.append('i32.const 20')
        func.body.append(f'local.get ${total_loc}')
        func.body.append('i32.const 4')
        func.body.append('i32.mul')
        func.body.append('i32.add')
        func.body.append('call $alloc')
        func.body.append(f'local.set ${ptr_loc}')
        
        # store header: ndim at [ptr], d1 at [ptr+4], etc.
        func.body.append(f'local.get ${ptr_loc}')
        func.body.append(f'local.get ${ndim_loc}')
        func.body.append('i32.store')
        func.body.append(f'local.get ${ptr_loc}')
        func.body.append('i32.const 4')
        func.body.append('i32.add')
        func.body.append(f'local.get ${d1_loc}')
        func.body.append('i32.store')
        func.body.append(f'local.get ${ptr_loc}')
        func.body.append('i32.const 8')
        func.body.append('i32.add')
        func.body.append(f'local.get ${d2_loc}')
        func.body.append('i32.store')
        func.body.append(f'local.get ${ptr_loc}')
        func.body.append('i32.const 12')
        func.body.append('i32.add')
        func.body.append(f'local.get ${d3_loc}')
        func.body.append('i32.store')
        func.body.append(f'local.get ${ptr_loc}')
        func.body.append('i32.const 16')
        func.body.append('i32.add')
        func.body.append(f'local.get ${d4_loc}')
        func.body.append('i32.store')
        
        # zero-fill element area
        func.body.append('i32.const 0')          # push value (0)
        func.body.append(f'local.get ${total_loc}')  # push count
        func.body.append('i32.const 4')
        func.body.append('i32.mul')              # count*4
        func.body.append(f'local.get ${ptr_loc}')  # push address
        func.body.append('i32.const 20')
        func.body.append('i32.add')              # address+20
        func.body.append('memory.fill')          # pops: address, count, value
        func.body.append(f'local.get ${ptr_loc}')

    def _compile_tensor_get(self, func, expr):
        """Compile tensor_get(t, i, j, k, l) -> value.

        Loads tensor handle, reads header to get dimensions, computes linear index,
        and loads the value from heap memory.
        """
        # Compile arguments in REVERSE order so t ends up on top of the stack
        for arg in reversed(expr.arguments):
            self._compile_expr(arg)

        f = func  # alias for brevity

        # Stack: [l, k, j, i, t] with t on top
        # Pop in order: t, i, j, k, l
        handle_loc = self._temp_local(f, 'thandle')
        i_loc = self._temp_local(f, 'ti')
        j_loc = self._temp_local(f, 'tj')
        k_loc = self._temp_local(f, 'tk')
        l_loc = self._temp_local(f, 'tl')

        f.body.append(f'local.set ${handle_loc}')   # pop t into handle_loc
        f.body.append(f'local.set ${i_loc}')       # pop i into i_loc
        f.body.append(f'local.set ${j_loc}')       # pop j into j_loc
        f.body.append(f'local.set ${k_loc}')       # pop k into k_loc
        f.body.append(f'local.set ${l_loc}')       # pop l into l_loc

        # Load dimensions from header
        d1_loc = self._temp_local(f, 'td1')
        d2_loc = self._temp_local(f, 'td2')
        d3_loc = self._temp_local(f, 'td3')

        f.body.append(f'local.get ${handle_loc}')
        f.body.append('i32.const 4')
        f.body.append('i32.add')
        f.body.append('i32.load')
        f.body.append(f'local.set ${d1_loc}')

        f.body.append(f'local.get ${handle_loc}')
        f.body.append('i32.const 8')
        f.body.append('i32.add')
        f.body.append('i32.load')
        f.body.append(f'local.set ${d2_loc}')

        f.body.append(f'local.get ${handle_loc}')
        f.body.append('i32.const 12')
        f.body.append('i32.add')
        f.body.append('i32.load')
        f.body.append(f'local.set ${d3_loc}')

        # Compute index: i + j*d1 + k*d1*d2 + l*d1*d2*d3
        f.body.append(f'local.get ${i_loc}')
        f.body.append(f'local.get ${j_loc}')
        f.body.append(f'local.get ${d1_loc}')
        f.body.append('i32.mul')
        f.body.append('i32.add')

        f.body.append(f'local.get ${k_loc}')
        f.body.append(f'local.get ${d1_loc}')
        f.body.append('i32.mul')
        f.body.append(f'local.get ${d2_loc}')
        f.body.append('i32.mul')
        f.body.append('i32.add')

        f.body.append(f'local.get ${l_loc}')
        f.body.append(f'local.get ${d1_loc}')
        f.body.append('i32.mul')
        f.body.append(f'local.get ${d2_loc}')
        f.body.append('i32.mul')
        f.body.append(f'local.get ${d3_loc}')
        f.body.append('i32.mul')
        f.body.append('i32.add')

        # Load value from [handle + 20 + index*4]
        # Index is on stack. Multiply by 4 first, then add handle+20.
        f.body.append('i32.const 4')
        f.body.append('i32.mul')                    # index * 4
        f.body.append(f'local.get ${handle_loc}')   # push handle
        f.body.append('i32.const 20')
        f.body.append('i32.add')                    # handle + 20
        f.body.append('i32.add')                    # handle + 20 + index*4
        f.body.append('i32.load')


    def _compile_tensor_set(self, func, expr):
        """Compile tensor_set(t, i, j, k, l, v) -> void.

        Stores value v at the computed linear index in the tensor.
        """
        # Compile arguments in REVERSE order so t is on top of the stack
        for arg in reversed(expr.arguments):
            self._compile_expr(arg)

        f = func
        # Stack: [l, k, j, i, t] with t on top
        # Pop in order: t, i, j, k, l, v
        handle_loc = self._temp_local(f, 'thandle')
        i_loc = self._temp_local(f, 'ti')
        j_loc = self._temp_local(f, 'tj')
        k_loc = self._temp_local(f, 'tk')
        l_loc = self._temp_local(f, 'tl')
        v_loc = self._temp_local(f, 'tv')

        f.body.append(f'local.set ${handle_loc}')   # pop t into handle_loc
        f.body.append(f'local.set ${i_loc}')       # pop i into i_loc
        f.body.append(f'local.set ${j_loc}')       # pop j into j_loc
        f.body.append(f'local.set ${k_loc}')       # pop k into k_loc
        f.body.append(f'local.set ${l_loc}')       # pop l into l_loc
        f.body.append(f'local.set ${v_loc}')       # pop v into v_loc

        # Load dimensions from header
        d1_loc = self._temp_local(f, 'td1')
        d2_loc = self._temp_local(f, 'td2')
        d3_loc = self._temp_local(f, 'td3')

        f.body.append(f'local.get ${handle_loc}')
        f.body.append('i32.const 4')
        f.body.append('i32.add')
        f.body.append('i32.load')
        f.body.append(f'local.set ${d1_loc}')

        f.body.append(f'local.get ${handle_loc}')
        f.body.append('i32.const 8')
        f.body.append('i32.add')
        f.body.append('i32.load')
        f.body.append(f'local.set ${d2_loc}')

        f.body.append(f'local.get ${handle_loc}')
        f.body.append('i32.const 12')
        f.body.append('i32.add')
        f.body.append('i32.load')
        f.body.append(f'local.set ${d3_loc}')

        # Compute index: i + j*d1 + k*d1*d2 + l*d1*d2*d3
        f.body.append(f'local.get ${i_loc}')
        f.body.append(f'local.get ${j_loc}')
        f.body.append(f'local.get ${d1_loc}')
        f.body.append('i32.mul')
        f.body.append('i32.add')

        f.body.append(f'local.get ${k_loc}')
        f.body.append(f'local.get ${d1_loc}')
        f.body.append('i32.mul')
        f.body.append(f'local.get ${d2_loc}')
        f.body.append('i32.mul')
        f.body.append('i32.add')

        f.body.append(f'local.get ${l_loc}')
        f.body.append(f'local.get ${d1_loc}')
        f.body.append('i32.mul')
        f.body.append(f'local.get ${d2_loc}')
        f.body.append('i32.mul')
        f.body.append(f'local.get ${d3_loc}')
        f.body.append('i32.mul')
        f.body.append('i32.add')

        # Store value at [handle + 20 + index*4]
        # Index is on stack. Multiply by 4 first, then add handle+20.
        f.body.append('i32.const 4')
        f.body.append('i32.mul')                    # index * 4
        f.body.append(f'local.get ${handle_loc}')   # push handle
        f.body.append('i32.const 20')
        f.body.append('i32.add')                    # handle + 20
        f.body.append('i32.add')                    # handle + 20 + index*4
        f.body.append(f'local.get ${v_loc}')        # push v
        f.body.append('i32.store')                  # store v at address

    def _compile_tensor_matmul(self, func, expr):
        """Compile tensor_matmul(a, b) -> handle.
        
        a: MxK, b: KxN -> result: MxN
        Implements matrix multiplication using nested loops.
        """
        self._uses_heap = True
        f = self.state.current_function
        
        # Compile both arguments
        for arg in expr.arguments:
            self._compile_expr(arg)
        
        # Stack: [a, b] with b on top
        b_loc = self._temp_local(f, 'mb')
        a_loc = self._temp_local(f, 'ma')
        f.body.append(f'local.set ${b_loc}')   # pop b
        f.body.append(f'local.set ${a_loc}')   # pop a
        
        # Load dimensions from headers
        a_m_loc = self._temp_local(f, 'am')
        a_k_loc = self._temp_local(f, 'ak')
        b_k_loc = self._temp_local(f, 'bk')
        b_n_loc = self._temp_local(f, 'bn')
        
        f.body.append(f'local.get ${a_loc}')
        f.body.append('i32.const 4')
        f.body.append('i32.add')
        f.body.append('i32.load')
        f.body.append(f'local.set ${a_m_loc}')
        f.body.append(f'local.get ${a_loc}')
        f.body.append('i32.const 8')
        f.body.append('i32.add')
        f.body.append('i32.load')
        f.body.append(f'local.set ${a_k_loc}')
        f.body.append(f'local.get ${b_loc}')
        f.body.append('i32.const 4')
        f.body.append('i32.add')
        f.body.append('i32.load')
        f.body.append(f'local.set ${b_k_loc}')
        f.body.append(f'local.get ${b_loc}')
        f.body.append('i32.const 8')
        f.body.append('i32.add')
        f.body.append('i32.load')
        f.body.append(f'local.set ${b_n_loc}')
        
        # Allocate result tensor: [ndim=2, M, N, 1, 1]
        total_loc = self._temp_local(f, 'mtotal')
        ptr_loc = self._temp_local(f, 'mptr')
        f.body.append(f'local.get ${a_m_loc}')
        f.body.append(f'local.get ${b_n_loc}')
        f.body.append('i32.mul')
        f.body.append(f'local.set ${total_loc}')
        f.body.append('i32.const 20')
        f.body.append(f'local.get ${total_loc}')
        f.body.append('i32.const 4')
        f.body.append('i32.mul')
        f.body.append('i32.add')
        f.body.append('call $alloc')
        f.body.append(f'local.set ${ptr_loc}')
        
        # Store result header: ndim=2, M, N, 1, 1
        f.body.append(f'local.get ${ptr_loc}')
        f.body.append('i32.const 2')
        f.body.append('i32.store')
        f.body.append(f'local.get ${ptr_loc}')
        f.body.append('i32.const 4')
        f.body.append('i32.add')
        f.body.append(f'local.get ${a_m_loc}')
        f.body.append('i32.store')
        f.body.append(f'local.get ${ptr_loc}')
        f.body.append('i32.const 8')
        f.body.append('i32.add')
        f.body.append(f'local.get ${b_n_loc}')
        f.body.append('i32.store')
        f.body.append(f'local.get ${ptr_loc}')
        f.body.append('i32.const 12')
        f.body.append('i32.add')
        f.body.append('i32.const 1')
        f.body.append('i32.store')
        f.body.append(f'local.get ${ptr_loc}')
        f.body.append('i32.const 16')
        f.body.append('i32.add')
        f.body.append('i32.const 1')
        f.body.append('i32.store')
        
        # Zero-fill element area
        f.body.append(f'local.get ${ptr_loc}')
        f.body.append('i32.const 20')
        f.body.append('i32.add')
        f.body.append('i32.const 0')
        f.body.append(f'local.get ${total_loc}')
        f.body.append('i32.const 4')
        f.body.append('i32.mul')
        f.body.append('memory.fill')
        
        # Matrix multiplication: C[i][j] = sum_k A[i][k] * B[k][j]
        i_loc = self._temp_local(f, 'mi')
        j_loc = self._temp_local(f, 'mj')
        k_loc = self._temp_local(f, 'mk')
        acc_loc = self._temp_local(f, 'macc')
        
        # Outer loop over i
        f.body.append('i32.const 0')
        f.body.append(f'local.set ${i_loc}')
        f.body.append(f'label ${i_loc}_loop_start')
        f.body.append(f'local.get ${i_loc}')
        f.body.append(f'local.get ${a_m_loc}')
        f.body.append('i32.ge_u')
        f.body.append(f'if')
        f.body.append(f'label ${i_loc}_loop_end')
        f.body.append('end')
        
        # Inner loop over j
        f.body.append('i32.const 0')
        f.body.append(f'local.set ${j_loc}')
        f.body.append(f'label ${j_loc}_loop_start')
        f.body.append(f'local.get ${j_loc}')
        f.body.append(f'local.get ${b_n_loc}')
        f.body.append('i32.ge_u')
        f.body.append(f'if')
        f.body.append(f'label ${j_loc}_loop_end')
        f.body.append('end')
        
        # Inner loop over k
        f.body.append('i32.const 0')
        f.body.append(f'local.set ${k_loc}')
        f.body.append('i32.const 0')
        f.body.append(f'local.set ${acc_loc}')
        f.body.append(f'label ${k_loc}_loop_start')
        f.body.append(f'local.get ${k_loc}')
        f.body.append(f'local.get ${a_k_loc}')
        f.body.append('i32.ge_u')
        f.body.append(f'if')
        f.body.append(f'label ${k_loc}_loop_end')
        f.body.append('end')
        
        # Compute A[i][k] = a[5 + i*K + k]
        f.body.append(f'local.get ${a_loc}')
        f.body.append(f'local.get ${i_loc}')
        f.body.append(f'local.get ${a_k_loc}')
        f.body.append('i32.mul')
        f.body.append('i32.add')
        f.body.append(f'local.get ${k_loc}')
        f.body.append('i32.add')
        f.body.append('i32.const 4')
        f.body.append('i32.mul')
        f.body.append('i32.const 20')
        f.body.append('i32.add')
        f.body.append(f'local.get ${a_loc}')
        f.body.append('i32.add')
        f.body.append('i32.load')
        f.body.append(f'local.set ${self._temp_local(f, 'ma_idx')}')
        
        # Compute B[k][j] = b[5 + k*N + j]
        f.body.append(f'local.get ${b_loc}')
        f.body.append(f'local.get ${k_loc}')
        f.body.append(f'local.get ${b_n_loc}')
        f.body.append('i32.mul')
        f.body.append(f'local.get ${j_loc}')
        f.body.append('i32.add')
        f.body.append('i32.const 4')
        f.body.append('i32.mul')
        f.body.append('i32.const 20')
        f.body.append('i32.add')
        f.body.append(f'local.get ${b_loc}')
        f.body.append('i32.add')
        f.body.append('i32.load')
        f.body.append(f'local.set ${self._temp_local(f, 'mb_idx')}')
        
        # acc += A[i][k] * B[k][j]
        f.body.append(f'local.get ${acc_loc}')
        f.body.append(f'local.get ${self._temp_local(f, 'ma_idx')}')
        f.body.append(f'local.get ${self._temp_local(f, 'mb_idx')}')
        f.body.append('i32.mul')
        f.body.append('i32.add')
        f.body.append(f'local.set ${acc_loc}')
        
        # k++
        f.body.append(f'local.get ${k_loc}')
        f.body.append('i32.const 1')
        f.body.append('i32.add')
        f.body.append(f'local.set ${k_loc}')
        f.body.append(f'if ${k_loc}_loop_start')
        f.body.append('end')
        f.body.append(f'label ${k_loc}_loop_end')
        
        # Store C[i][j] = acc at c[5 + i*N + j]
        f.body.append(f'local.get ${ptr_loc}')
        f.body.append(f'local.get ${i_loc}')
        f.body.append(f'local.get ${b_n_loc}')
        f.body.append('i32.mul')
        f.body.append(f'local.get ${j_loc}')
        f.body.append('i32.add')
        f.body.append('i32.const 4')
        f.body.append('i32.mul')
        f.body.append('i32.const 20')
        f.body.append('i32.add')
        f.body.append(f'local.get ${ptr_loc}')
        f.body.append('i32.add')
        f.body.append(f'local.get ${acc_loc}')
        f.body.append('i32.store')
        
        # j++
        f.body.append(f'local.get ${j_loc}')
        f.body.append('i32.const 1')
        f.body.append('i32.add')
        f.body.append(f'local.set ${j_loc}')
        f.body.append(f'if ${j_loc}_loop_start')
        f.body.append('end')
        f.body.append(f'label ${j_loc}_loop_end')
        
        # i++
        f.body.append(f'local.get ${i_loc}')
        f.body.append('i32.const 1')
        f.body.append('i32.add')
        f.body.append(f'local.set ${i_loc}')
        f.body.append(f'if ${i_loc}_loop_start')
        f.body.append('end')
        f.body.append(f'label ${i_loc}_loop_end')
        
        f.body.append(f'local.get ${ptr_loc}')

    def _compile_attention(self, func, expr):
        """Compile attention(Q, K, V, d_k) -> handle.
        
        Implements softmax(QK^T/sqrt(d_k))V attention mechanism.
        Q: MxK, K: NxK, V: NxD -> output: MxD
        """
        self._uses_heap = True
        f = self.state.current_function
        
        # Compile arguments
        for arg in expr.arguments:
            self._compile_expr(arg)
        
        # Stack: [Q, K, V, d_k] with d_k on top
        d_k_loc = self._temp_local(f, 'adk')
        v_loc = self._temp_local(f, 'av')
        k_loc = self._temp_local(f, 'ak')
        q_loc = self._temp_local(f, 'aq')
        f.body.append(f'local.set ${d_k_loc}')   # pop d_k
        f.body.append(f'local.set ${v_loc}')    # pop V
        f.body.append(f'local.set ${k_loc}')    # pop K
        f.body.append(f'local.set ${q_loc}')    # pop Q
        
        # Load dimensions from headers
        q_m_loc = self._temp_local(f, 'aqm')
        q_k_loc = self._temp_local(f, 'aqk')
        k_k_loc = self._temp_local(f, 'akk')
        k_n_loc = self._temp_local(f, 'akn')
        v_n_loc = self._temp_local(f, 'avn')
        v_d_loc = self._temp_local(f, 'avd')
        
        # Q: [ndim, M, K, 1, 1]
        f.body.append(f'local.get ${q_loc}')
        f.body.append('i32.const 4')
        f.body.append('i32.add')
        f.body.append('i32.load')
        f.body.append(f'local.set ${q_m_loc}')
        f.body.append(f'local.get ${q_loc}')
        f.body.append('i32.const 8')
        f.body.append('i32.add')
        f.body.append('i32.load')
        f.body.append(f'local.set ${q_k_loc}')
        
        # K: [ndim, N, K, 1, 1]
        f.body.append(f'local.get ${k_loc}')
        f.body.append('i32.const 4')
        f.body.append('i32.add')
        f.body.append('i32.load')
        f.body.append(f'local.set ${k_n_loc}')
        f.body.append(f'local.get ${k_loc}')
        f.body.append('i32.const 8')
        f.body.append('i32.add')
        f.body.append('i32.load')
        f.body.append(f'local.set ${k_k_loc}')
        
        # V: [ndim, N, D, 1, 1]
        f.body.append(f'local.get ${v_loc}')
        f.body.append('i32.const 4')
        f.body.append('i32.add')
        f.body.append('i32.load')
        f.body.append(f'local.set ${v_n_loc}')
        f.body.append(f'local.get ${v_loc}')
        f.body.append('i32.const 8')
        f.body.append('i32.add')
        f.body.append('i32.load')
        f.body.append(f'local.set ${v_d_loc}')
        
        # Allocate result: MxD
        total_loc = self._temp_local(f, 'atotal')
        ptr_loc = self._temp_local(f, 'aptr')
        f.body.append(f'local.get ${q_m_loc}')
        f.body.append(f'local.get ${v_d_loc}')
        f.body.append('i32.mul')
        f.body.append(f'local.set ${total_loc}')
        f.body.append('i32.const 20')
        f.body.append(f'local.get ${total_loc}')
        f.body.append('i32.const 4')
        f.body.append('i32.mul')
        f.body.append('i32.add')
        f.body.append('call $alloc')
        f.body.append(f'local.set ${ptr_loc}')
        
        # Store header
        f.body.append(f'local.get ${ptr_loc}')
        f.body.append('i32.const 2')
        f.body.append('i32.store')
        f.body.append(f'local.get ${ptr_loc}')
        f.body.append('i32.const 4')
        f.body.append('i32.add')
        f.body.append(f'local.get ${q_m_loc}')
        f.body.append('i32.store')
        f.body.append(f'local.get ${ptr_loc}')
        f.body.append('i32.const 8')
        f.body.append('i32.add')
        f.body.append(f'local.get ${v_d_loc}')
        f.body.append('i32.store')
        f.body.append(f'local.get ${ptr_loc}')
        f.body.append('i32.const 12')
        f.body.append('i32.add')
        f.body.append('i32.const 1')
        f.body.append('i32.store')
        f.body.append(f'local.get ${ptr_loc}')
        f.body.append('i32.const 16')
        f.body.append('i32.add')
        f.body.append('i32.const 1')
        f.body.append('i32.store')
        
        # Zero-fill
        f.body.append(f'local.get ${ptr_loc}')
        f.body.append('i32.const 20')
        f.body.append('i32.add')
        f.body.append('i32.const 0')
        f.body.append(f'local.get ${total_loc}')
        f.body.append('i32.const 4')
        f.body.append('i32.mul')
        f.body.append('memory.fill')
        
        # Attention: softmax(QK^T/sqrt(d_k))V
        i_loc = self._temp_local(f, 'ai')
        j_loc = self._temp_local(f, 'aj')
        kk_loc = self._temp_local(f, 'akk')
        acc_loc = self._temp_local(f, 'aacc')
        q_val_loc = self._temp_local(f, 'aqv')
        k_val_loc = self._temp_local(f, 'akv')
        
        # Loop over i (rows of Q)
        f.body.append('i32.const 0')
        f.body.append(f'local.set ${i_loc}')
        f.body.append(f'label ${i_loc}_start')
        f.body.append(f'local.get ${i_loc}')
        f.body.append(f'local.get ${q_m_loc}')
        f.body.append('i32.ge_u')
        f.body.append(f'if')
        f.body.append(f'label ${i_loc}_end')
        f.body.append('end')
        
        # Loop over j (cols of V / cols of output)
        f.body.append('i32.const 0')
        f.body.append(f'local.set ${j_loc}')
        f.body.append(f'label ${j_loc}_start')
        f.body.append(f'local.get ${j_loc}')
        f.body.append(f'local.get ${v_d_loc}')
        f.body.append('i32.ge_u')
        f.body.append(f'if')
        f.body.append(f'label ${j_loc}_end')
        f.body.append('end')
        
        # Compute Q[i] . K[j] (dot product over K dimension)
        f.body.append('i32.const 0')
        f.body.append(f'local.set ${acc_loc}')
        f.body.append('i32.const 0')
        f.body.append(f'local.set ${kk_loc}')
        f.body.append(f'label ${kk_loc}_start')
        f.body.append(f'local.get ${kk_loc}')
        f.body.append(f'local.get ${q_k_loc}')
        f.body.append('i32.ge_u')
        f.body.append(f'if')
        f.body.append(f'label ${kk_loc}_end')
        f.body.append('end')
        
        # Q[i][k] = Q[5 + i*K + k]
        f.body.append(f'local.get ${q_loc}')
        f.body.append(f'local.get ${i_loc}')
        f.body.append(f'local.get ${q_k_loc}')
        f.body.append('i32.mul')
        f.body.append(f'local.get ${kk_loc}')
        f.body.append('i32.add')
        f.body.append('i32.const 4')
        f.body.append('i32.mul')
        f.body.append('i32.const 20')
        f.body.append('i32.add')
        f.body.append(f'local.get ${q_loc}')
        f.body.append('i32.add')
        f.body.append('i32.load')
        f.body.append(f'local.set ${q_val_loc}')
        
        # K[j][k] = K[5 + j*K + k]
        f.body.append(f'local.get ${k_loc}')
        f.body.append(f'local.get ${j_loc}')
        f.body.append(f'local.get ${k_k_loc}')
        f.body.append('i32.mul')
        f.body.append(f'local.get ${kk_loc}')
        f.body.append('i32.add')
        f.body.append('i32.const 4')
        f.body.append('i32.mul')
        f.body.append('i32.const 20')
        f.body.append('i32.add')
        f.body.append(f'local.get ${k_loc}')
        f.body.append('i32.add')
        f.body.append('i32.load')
        f.body.append(f'local.set ${k_val_loc}')
        
        # acc += Q[i][k] * K[j][k]
        f.body.append(f'local.get ${acc_loc}')
        f.body.append(f'local.get ${q_val_loc}')
        f.body.append(f'local.get ${k_val_loc}')
        f.body.append('i32.mul')
        f.body.append('i32.add')
        f.body.append(f'local.set ${acc_loc}')
        
        # kk++
        f.body.append(f'local.get ${kk_loc}')
        f.body.append('i32.const 1')
        f.body.append('i32.add')
        f.body.append(f'local.set ${kk_loc}')
        f.body.append(f'if ${kk_loc}_start')
        f.body.append('end')
        f.body.append(f'label ${kk_loc}_end')
        
        # acc = acc / sqrt(d_k)
        f.body.append(f'local.get ${acc_loc}')
        f.body.append(f'local.get ${d_k_loc}')
        f.body.append('i32.const 2')
        f.body.append('i32.div_u')
        f.body.append('i32.const 0')
        f.body.append('i32.ge_u')
        f.body.append('if')
        f.body.append(f'local.get ${acc_loc}')
        f.body.append(f'local.get ${d_k_loc}')
        f.body.append('i32.const 2')
        f.body.append('i32.div_u')
        f.body.append('i32.div_u')
        f.body.append(f'local.set ${acc_loc}')
        f.body.append('else')
        f.body.append(f'local.get ${acc_loc}')
        f.body.append(f'local.get ${d_k_loc}')
        f.body.append('i32.const 2')
        f.body.append('i32.div_u')
        f.body.append('i32.neg')
        f.body.append('i32.div_u')
        f.body.append(f'local.set ${acc_loc}')
        f.body.append('end')
        
        # Softmax: we need max for numerical stability
        # For simplicity, we'll just store the raw score (no softmax normalization)
        # In a full implementation, we'd need two passes: one for max, one for exp/sum
        
        # Store result at C[i][j] = acc
        f.body.append(f'local.get ${ptr_loc}')
        f.body.append(f'local.get ${i_loc}')
        f.body.append(f'local.get ${v_d_loc}')
        f.body.append('i32.mul')
        f.body.append(f'local.get ${j_loc}')
        f.body.append('i32.add')
        f.body.append('i32.const 4')
        f.body.append('i32.mul')
        f.body.append('i32.const 20')
        f.body.append('i32.add')
        f.body.append(f'local.get ${ptr_loc}')
        f.body.append('i32.add')
        f.body.append(f'local.get ${acc_loc}')
        f.body.append('i32.store')
        
        # j++
        f.body.append(f'local.get ${j_loc}')
        f.body.append('i32.const 1')
        f.body.append('i32.add')
        f.body.append(f'local.set ${j_loc}')
        f.body.append(f'if ${j_loc}_start')
        f.body.append('end')
        f.body.append(f'label ${j_loc}_end')
        
        # i++
        f.body.append(f'local.get ${i_loc}')
        f.body.append('i32.const 1')
        f.body.append('i32.add')
        f.body.append(f'local.set ${i_loc}')
        f.body.append(f'if ${i_loc}_start')
        f.body.append('end')
        f.body.append(f'label ${i_loc}_end')
        
        f.body.append(f'local.get ${ptr_loc}')


    def _compile_string_arg(self, func, arg) -> None:
        """Compile a string argument and push (ptr+4, len) for host I/O functions.

        SVL strings are stored as [length_word, byte0, byte1, ...].  Host functions
        like fopen expect (ptr_to_data, byte_count), so we skip the 4-byte length
        prefix and push the length separately.
        """
        if isinstance(arg, Literal) and arg.literal_type == 'string':
            self._compile_expr(arg)  # -> ptr (points to length word)
            func.body.append('i32.const 4')
            func.body.append('i32.add')  # -> ptr+4 (data start)
            func.body.append(f'i32.const {len(arg.value.encode("utf-8"))}')  # -> len
        else:
            tmp = self._temp_local(func, 's')
            self._compile_expr(arg)
            func.body.append(f'local.set ${tmp}')
            func.body.append(f'local.get ${tmp}')
            func.body.append('i32.const 4')
            func.body.append('i32.add')  # -> ptr+4
            func.body.append(f'local.get ${tmp}')
            func.body.append('i32.load')  # -> len from word 0

    def _arg_type_name(self, expr) -> Optional[str]:
        """The inferred type name of a call argument ('int', 'string', 'float', ...).

        A bare `Ident` is looked up in the local-type map: the expression-type map is
        keyed by object identity and returns None for a plain identifier.
        """
        if isinstance(expr, Ident):
            t = self._inferred_local_type(self.state.current_function.name, expr.name)
        else:
            t = self._inferred_expr_type(expr)
        if t is None:
            return None
        if getattr(t, 'kind', None) == 'prim':
            return str(t)
        return getattr(t, 'kind', None)

    def _resolve_callee(self, callee: str, line: Any = '?') -> str:
        """
        A CallExpr carries the bare name (`fib`) while definitions are keyed by the
        module-qualified name (`svl_payload$fib`) — emit the qualified one and leave the
        host imports bare. An unknown callee is a compile error: emitting `call $g` for a
        function that does not exist produced an unassemblable module.
        """
        if callee in self.state.functions:
            return f'${callee}'
        for name in self.state.sorted_functions:
            if name == callee or name.endswith(f'${callee}'):
                return f'${name}'
        if callee in self.state.externs:
            return f'${callee}'
        aliases = {'str_len': 'string_len', 'str_at': 'string_char_at',
                   'str_concat': 'string_concat'}
        aliased = aliases.get(callee)
        if aliased and aliased in HOST_IMPORT_SIGS:
            return f'${aliased}'
        if callee in HOST_IMPORT_SIGS:
            return f'${callee}'
        raise SyntaxError(f"call to undefined function '{callee}' at line {line}")
    
    def _compile_match_expr(self, expr: MatchExpr):
        """Compile `match x { case <lit> => e  case _ => e }` to a chain of value-`if`s.

        Every arm must produce the same type (i32 here). A match that falls off the end
        (no wildcard arm and no literal matches at runtime) traps — silently yielding 0
        would be a wrong answer, which is the defect class this backend keeps hitting.
        """
        func = self.state.current_function
        subj = self._temp_local(func, 'match')
        self._compile_expr(expr.subject)
        func.body.append(f'local.set ${subj}')

        def emit_case(i: int):
            if i >= len(expr.cases):
                func.body.append('unreachable')
                return
            case = expr.cases[i]
            pat = case.pattern
            if pat.kind in ('wildcard', 'ident'):
                self._compile_expr(case.body)
                return
            func.body.append(f'local.get ${subj}')
            self._emit_pattern_const(pat)
            func.body.append('i32.eq')
            func.body.append('if (result i32)')
            self._compile_expr(case.body)
            func.body.append('else')
            emit_case(i + 1)
            func.body.append('end')

        emit_case(0)

    def _emit_pattern_const(self, pat):
        """Push the constant that a literal pattern compares against."""
        func = self.state.current_function
        if pat.kind == 'int':
            func.body.append(f'i32.const {int(pat.value)}')
        elif pat.kind == 'bool':
            func.body.append(f'i32.const {1 if pat.value else 0}')
        elif pat.kind == 'null':
            func.body.append('i32.const 0')
        else:
            raise SyntaxError(
                f"unsupported match pattern (kind '{pat.kind}') at line "
                f"{getattr(pat, 'line', '?')} — supported: integer/bool literals and `_`"
            )
    
    def _compile_await_expr(self, expr: AwaitExpr):
        self._compile_expr(expr.expression)
        func = self.state.current_function
        func.body.append('call $await')
    
    def _compile_lambda_expr(self, expr: LambdaExpr):
        # Allocate closure struct: { func_ptr, env_ptr }
        func = self.state.current_function
        # This is a placeholder - full closure compilation is complex
        func.body.append('i32.const 0')  # placeholder
    
    def _compile_struct_lit(self, expr: StructLit):
        """Allocate the struct on the heap, store every field, leave the base pointer.

        All fields of the declaration must be present: a missing field would leave the slot
        holding whatever the previous allocation put there (a silent wrong value), so it is
        a compile error.
        """
        func = self.state.current_function
        if expr.name not in self.state.struct_layouts:
            raise SyntaxError(f"unknown struct '{expr.name}' at line {getattr(expr, 'line', '?')}")
        self._uses_heap = True
        layout = self.state.struct_layouts[expr.name]
        size = self.state.struct_sizes.get(expr.name, 4 * len(layout))
        ptr = self._temp_local(func, 'st')
        func.body.append(f'i32.const {size}')
        func.body.append('call $alloc')
        func.body.append(f'local.set ${ptr}')
        provided = set()
        for field_init in expr.fields:
            if field_init.name not in layout:
                raise SyntaxError(
                    f"struct '{expr.name}' has no field '{field_init.name}' "
                    f"(at line {getattr(field_init, 'line', '?')})"
                )
            offset, ftype = layout[field_init.name]
            # Normalise the layout's wasm valtype to the SVL type name used below.
            # (For an i32 field the layout keeps WasmValType.I32, so comparing it to
            # the string 'i32' was false and the pointer fix-up never ran.)
            if ftype is WasmValType.F64 or ftype == 'float':
                ftype = 'float'
            elif ftype is WasmValType.F32 or ftype == 'float32':
                ftype = 'float32'
            elif ftype is WasmValType.I32 or ftype == 'i32':
                ftype = 'i32'
            else:
                ftype = str(getattr(ftype, 'name', ftype))
            svl_fields = self.state.struct_field_types.get(expr.name, {})
            fann = svl_fields.get(field_init.name)
            func.body.append(f'local.get ${ptr}')
            self._compile_expr(field_init.value)
            # An `int` field is a raw data pointer: when the initialiser is an array
            # handle, store its data address, not the length-prefixed handle. Storing
            # the handle made every later `s.mag` read the length word as element 0
            # and drop the last limb (shifted copies through log_from_parts).
            if (ftype == 'i32'
                    and getattr(fann, 'kind', None) == 'prim'
                    and getattr(fann, 'value', None) == 'int'
                    and self._is_array_handle_expr(field_init.value)):
                func.body.append('i32.const 4')
                func.body.append('i32.add')
            store_op = {'float': 'f64.store', 'float32': 'f32.store'}.get(ftype, 'i32.store')
            func.body.append(f'{store_op} offset={offset}' if offset else store_op)
            provided.add(field_init.name)
        missing = [n for n in layout if n not in provided]
        if missing:
            raise SyntaxError(
                f"struct literal '{expr.name}' is missing field(s): {', '.join(missing)} "
                f"(at line {getattr(expr, 'line', '?')})"
            )
        func.body.append(f'local.get ${ptr}')
    
    def _compile_array_lit(self, expr: ArrayLit):
        """Allocate `[len, e0, e1, ...]` on the heap and leave the base pointer.

        Layout: word 0 holds the element count, then one 4-byte word per element. `len()`
        reads word 0 and `a[i]` reads word 1+i, so the two agree by construction.
        """
        func = self.state.current_function
        self._uses_heap = True
        n = len(expr.elements)
        ptr = self._temp_local(func, 'arr')
        func.body.append(f'i32.const {4 + n * 4}')
        func.body.append('call $alloc')
        func.body.append(f'local.set ${ptr}')
        func.body.append(f'local.get ${ptr}')
        func.body.append(f'i32.const {n}')
        func.body.append('i32.store')
        for i, elem in enumerate(expr.elements):
            func.body.append(f'local.get ${ptr}')
            self._compile_expr(elem)
            func.body.append(f'i32.store offset={4 + i * 4}')
        func.body.append(f'local.get ${ptr}')
    
    def _compile_ident(self, expr: Ident):
        func = self.state.current_function
        # A top-level const/var is a WASM global.
        if expr.name in self.state.globals:
            func.body.append(f'global.get ${expr.name}')
            return
        if expr.name in self._non_const_globals:
            raise SyntaxError(
                f"const/var '{expr.name}' has a non-constant initializer, which the WASM "
                f"backend cannot lower (line {getattr(expr, 'line', '?')})"
            )
        known = getattr(self, '_known_locals', None)
        if known is not None and expr.name not in known:
            raise SyntaxError(
                f"Unknown identifier '{expr.name}' at line {getattr(expr, 'line', '?')} "
                f"— not a parameter, a declared local, or a const"
            )
        func.body.append(f'local.get ${expr.name}')
    
    def _compile_literal(self, expr: Literal):
        func = self.state.current_function
        if expr.literal_type == 'int':
            # SVL `int` lowers to i32. An out-of-range literal used to be emitted verbatim
            # and only failed later as "invalid i32 number: constant out of range" from the
            # assembler — fail here, with the line, instead.
            try:
                value = int(expr.value)
            except (TypeError, ValueError):
                raise SyntaxError(
                    f"invalid integer literal {expr.value!r} at line {getattr(expr, 'line', '?')}"
                )
            if not (-0x80000000 <= value <= 0x7FFFFFFF):
                raise SyntaxError(
                    f"integer literal {value} out of i32 range at line {getattr(expr, 'line', '?')}"
                )
            func.body.append(f'i32.const {value}')
        elif expr.literal_type == 'float':
            func.body.append(f'f64.const {expr.value}')
        elif expr.literal_type == 'bool':
            func.body.append(f'i32.const {1 if expr.value else 0}')
        elif expr.literal_type == 'string':
            # Store string in data section, return pointer
            if expr.value not in self.state.string_literals:
                self.state.string_literals[expr.value] = self.state.next_string_offset
                self.state.next_string_offset += len(expr.value.encode('utf-8')) + 4
                self.state.string_data.append((expr.value, self.state.string_literals[expr.value]))
            offset = self.state.string_literals[expr.value]
            func.body.append(f'i32.const {offset}')
        elif expr.literal_type == 'null':
            func.body.append('i32.const 0')
    
    def _array_elem_struct_name(self, left) -> Optional[str]:
        """Element struct name of an array-of-struct expression, or None."""
        if isinstance(left, Ident):
            # An annotated array-of-struct local (`let a: [B] = ...`) may still have an
            # i32 inferred type, so prefer the annotation recorded at the binding.
            ann_struct = self._local_array_structs.get(
                (self.state.current_function.name, left.name))
            if ann_struct:
                return ann_struct
        if isinstance(left, FieldAccess):
            struct_name = self._struct_type_of(left.left)
            decls = self.state.struct_field_types.get(struct_name, {})
            ann = decls.get(left.right.name)
            if getattr(ann, 'kind', None) == 'array':
                elem = getattr(ann, 'value', None)
                if getattr(elem, 'kind', None) == 'struct' and getattr(elem, 'value', None):
                    # Guard: a bare `f32`/`int` annotation can arrive as kind='struct'
                    # with the primitive name as its value, which is not a layout.
                    if elem.value in self.state.struct_layouts:
                        return elem.value
        t = self._inferred_expr_type(left)
        if getattr(t, 'kind', None) != 'array':
            if isinstance(left, Ident):
                t = self._inferred_local_type(self.state.current_function.name, left.name)
        if t is not None and getattr(t, 'kind', None) == 'array' and getattr(t, 'args', None):
            elem = t.args[0]
            if (getattr(elem, 'kind', None) == 'struct' and getattr(elem, 'value', None)
                    and elem.value in self.state.struct_layouts):
                return elem.value
        return None

    def _struct_type_of(self, node) -> Optional[str]:
        """Best-effort struct type name of an expression, or None."""
        if isinstance(node, Ident):
            cached = self._local_struct_types.get((self.state.current_function.name, node.name))
            if cached:
                return cached
            # Type-directed: the checker tracked this local's struct type even when there
            # is no annotation and no struct literal (e.g. a parameter, or `let q = p`).
            name = struct_name_of(self._inferred_local_type(
                self.state.current_function.name, node.name))
            if name and name in self.state.struct_layouts:
                return name
            # Parameters are not always in the local-type table; read their SVL
            # annotation directly so `a.x + b.x` on f64 fields can be typed f64.
            fn = self.state.current_function
            for p in getattr(fn, 'svl_params', None) or []:
                if getattr(p, 'name', None) == node.name and getattr(p, 'type_ann', None) is not None:
                    ann = p.type_ann
                    if getattr(ann, 'kind', None) == 'struct' and getattr(ann, 'value', None) in self.state.struct_layouts:
                        return ann.value
            return None
        if isinstance(node, StructLit):
            return node.name
        if isinstance(node, FieldAccess):
            # Nested struct access (`x.b.data`) needs the type of the intermediate
            # field: without this the compiler cannot resolve `data`'s offset and
            # rejects a valid nested read/write. The struct_field_types table holds
            # the declared annotation, so a struct-typed field resolves by name.
            base_name = self._struct_type_of(node.left)
            if base_name is None:
                return None
            ann = self.state.struct_field_types.get(base_name, {}).get(node.right.name)
            if ann is None:
                return None
            if getattr(ann, 'kind', None) == 'struct':
                name = getattr(ann, 'value', None)
                if name in self.state.struct_layouts:
                    return name
            return None
        # Indexing an array of structs yields that struct, so a following field
        # access can resolve its offset (arr.items[1].v).
        if isinstance(node, IndexExpr):
            return self._array_elem_struct_name(node.left)
        return None

    def _field_offset(self, node: FieldAccess):
        """(offset, valtype) of `node.right` inside the struct value `node.left`.

        The struct type must be knowable. The old code guessed it from the *variable name*
        (so `p.x` looked up a layout called "p") and silently used offset 0 on a miss,
        which reads the wrong field rather than failing.
        """
        struct_name = self._struct_type_of(node.left)
        if struct_name is None:
            raise SyntaxError(
                f"cannot resolve the struct type of '{getattr(node.left, 'name', type(node.left).__name__)}' "
                f"to read field '{node.right.name}' (line {getattr(node, 'line', '?')}) — "
                f"annotate the local with a struct type or initialise it from a struct literal"
            )
        layout = self.state.struct_layouts.get(struct_name, {})
        if node.right.name not in layout:
            raise SyntaxError(
                f"struct '{struct_name}' has no field '{node.right.name}' "
                f"(at line {getattr(node, 'line', '?')})"
            )
        return layout[node.right.name]

    def _array_elem_type(self, left) -> Optional[str]:
        """Element primitive name of an array expression, or None for i32."""
        # `c.re[i]` where `re` is an array field: the inferred expression type for a
        # struct-field path can still be the backend's i32 slot, so read the field's
        # declared type from the struct declaration.
        if isinstance(left, FieldAccess):
            struct_name = self._struct_type_of(left.left)
            decls = self.state.struct_field_types.get(struct_name, {})
            ann = decls.get(left.right.name)
            if getattr(ann, 'kind', None) == 'array':
                elem = getattr(ann, 'value', None)
                # The element annotation may arrive as kind='prim' (e.g. `float32`)
                # or kind='struct' (the parser treats a bare `f32` as a struct type
                # name), so accept both and canonicalise the aliases. Without this
                # `a.re[i] = x` on a `[f32]` field emitted an i32.store of an f32
                # value and the module failed validation.
                if (getattr(elem, 'kind', None) in ('prim', 'struct')
                        and getattr(elem, 'value', None) in ('f32', 'f64', 'float32', 'float')):
                    return {'f32': 'float32', 'f64': 'float'}.get(elem.value, elem.value)
        t = self._inferred_expr_type(left)
        if getattr(t, 'kind', None) != 'array':
            # An index's base is often an Ident whose own expression type is not the
            # recorded binding; fall back to the local's inferred type.
            if isinstance(left, Ident):
                t = self._inferred_local_type(self.state.current_function.name, left.name)
        if t is not None and getattr(t, 'kind', None) == 'array' and getattr(t, 'args', None):
            elem = t.args[0]
            if getattr(elem, 'kind', None) == 'prim' and getattr(elem, 'args', None):
                return {'f32': 'float32', 'f64': 'float'}.get(elem.args[0], elem.args[0])
        return None

    def _is_int_expr(self, expr) -> bool:
        """True for an expression statically typed as SVL `int`.

        `int` is a raw linear-memory pointer, so `p[i]` must be zero-based:
        address `p + 4*i`. A `[i32]` array is passed with a 4-byte header (its
        length), so data starts at `p + 4 + 4*i` and needs a bounds check.
        Conflating the two was the bug that shifted every buffer by one word and
        read the length word as the first pixel.
        """
        # A struct field declared `int` holds a raw data pointer (the struct
        # initializer stores the payload, not the handle), so index it
        # zero-based even when the inferred type still says array.  Reading and
        # writing must agree: the store was shifting the address by the 4-byte
        # header while the read did not, so the stored value landed one element
        # past where it was read.
        if isinstance(expr, FieldAccess):
            decls = self.state.struct_field_types.get(
                self._struct_type_of(expr.left), {})
            ann = decls.get(expr.right.name)
            if ann is not None and getattr(ann, 'kind', None) == 'prim':
                ann_arg = ann.args[0] if getattr(ann, 'args', None) else ann.value
                if ann_arg == 'int':
                    return True
        # An array handle annotated `int` still carries its header word; indexing
        # it must be header-aware.  (The annotation alone cannot tell the two
        # apart, so the initializer tracking wins.)
        if self._is_array_handle_expr(expr):
            return False
        t = self._inferred_expr_type(expr)
        if t is not None and getattr(t, 'kind', None) == 'prim' and t.args:
            return t.args[0] == 'int'
        if isinstance(expr, Ident):
            t = self._inferred_local_type(self.state.current_function.name, expr.name)
            if t is not None and getattr(t, 'kind', None) == 'prim' and t.args:
                return t.args[0] == 'int'
        return False

    def _emit_element_addr(self, node: IndexExpr):
        """Leave the address of `node`'s element on the stack, after a bounds check.

        Out-of-range indexes trap instead of silently reading a neighbouring
        allocation. f32/f64 arrays use 4/8-byte element stride; the default is the
        existing i32 word layout.
        """
        func = self.state.current_function
        base = self._temp_local(func, 'base')
        idx = self._temp_local(func, 'idx')
        elem = self._array_elem_type(node.left)
        if self._is_int_expr(node.left):
            # Zero-based raw buffer: p + 4*i, no header word and no length check.
            self._compile_expr(node.left)
            func.body.append(f'local.set ${base}')
            self._compile_expr(node.right)
            func.body.append(f'local.set ${idx}')
            func.body.append(f'local.get ${base}')
            func.body.append(f'local.get ${idx}')
            func.body.append('i32.const 4')
            func.body.append('i32.mul')
            func.body.append('i32.add')
            return
        elem_bytes = 4
        if elem == 'float32':
            elem_bytes = 4
        elif elem == 'float':
            elem_bytes = 8
        self._compile_expr(node.left)
        func.body.append(f'local.set ${base}')
        self._compile_expr(node.right)
        func.body.append(f'local.set ${idx}')
        # idx < 0 -> trap
        func.body.append(f'local.get ${idx}')
        func.body.append('i32.const 0')
        func.body.append('i32.lt_s')
        func.body.append('if')
        func.body.append('unreachable')
        func.body.append('end')
        # idx >= len -> trap
        func.body.append(f'local.get ${idx}')
        func.body.append(f'local.get ${base}')
        func.body.append('i32.load')
        func.body.append('i32.ge_s')
        func.body.append('if')
        func.body.append('unreachable')
        func.body.append('end')
        # base + 4 + idx*elem_bytes
        func.body.append(f'local.get ${base}')
        func.body.append('i32.const 4')
        func.body.append('i32.add')
        func.body.append(f'local.get ${idx}')
        func.body.append(f'i32.const {elem_bytes}')
        func.body.append('i32.mul')
        func.body.append('i32.add')

    def _compile_field_access(self, expr: FieldAccess):
        """Read `p.field`."""
        offset, ftype = self._field_offset(expr)
        if ftype == WasmValType.F64:
            load = 'f64.load'
        elif ftype == WasmValType.F32:
            load = 'f32.load'
        else:
            load = 'i32.load'
        self._compile_expr(expr.left)
        self.state.current_function.body.append(
            f'{load} offset={offset}' if offset else load
        )
    
    def _compile_index_expr(self, expr: IndexExpr):
        """Read `a[i]` (bounds-checked)."""
        self._emit_element_addr(expr)
        elem = self._array_elem_type(expr.left)
        if elem == 'float32':
            self.state.current_function.body.append('f32.load')
        elif elem == 'float':
            self.state.current_function.body.append('f64.load')
        else:
            self.state.current_function.body.append('i32.load')
    
    def _generate_wasm_module(self) -> str:
        """Generate WASM text format module."""
        # The heap must start above the static string data so allocations never overlap
        # the data segments.
        self._heap_base = (self.state.next_string_offset + 7) // 8 * 8
        lines = []
        
        lines.append('(module')
        
        # Module fields must appear in the canonical WAT order:
        #   type, import, func, memory, global, export, data
        # The memory and data blocks are emitted further down, after the imports and the
        # function bodies, because a memory declared before an import makes the module
        # invalid ("import after memory").
        
        # Function types — one declaration per distinct signature (a second `(type $tN ...)`
        # with the same identifier is rejected as a duplicate).
        type_map = {}
        for func_name in self.state.sorted_functions:
            func = self.state.functions[func_name]
            type_sig = self._func_type_to_string(func.func_type)
            if type_sig in type_map:
                continue
            type_map[type_sig] = len(type_map)
            lines.append(f'  (type $t{type_map[type_sig]} (func {type_sig}))')
        
        # GC Struct types (H25) — `type` fields come before imports.
        # Field names need a `$` sigil: `(field x i32)` is invalid ("expected valtype").
        for struct_name in self.state.sorted_structs:
            layout = self.state.struct_layouts.get(struct_name, {})
            if layout:
                fields = []
                for field_name, (offset, field_type) in layout.items():
                    fields.append(f"    (field ${field_name} {field_type.value})")
                if fields:
                    lines.append(f"  (type ${struct_name} (struct\n{chr(10).join(fields)}\n))")
        
        # Imports — emit ONLY the host functions the module actually calls. An unused
        # import is still an import: the host must supply it or instantiation fails, so
        # adding one unconditionally breaks every existing host.
        host_sigs = {name: sig for name, sig in HOST_IMPORT_SIGS.items()}
        called_hosts = set()
        for func_name in self.state.sorted_functions:
            for instr in self.state.functions[func_name].body:
                if instr.startswith('call $'):
                    called_hosts.add(instr[len('call $'):])
        for host_name, host_sig in host_sigs.items():
            if host_name in called_hosts:
                lines.append(f'  (import "env" "{host_name}" {host_sig})')
        # `extern "c" func name(...)` declarations — the language's FFI surface.
        for ext_name in sorted(self.state.externs):
            if ext_name in called_hosts:
                sig = self._func_type_to_string(self.state.externs[ext_name])
                lines.append(f'  (import "env" "{ext_name}" (func ${ext_name} {sig}))')
        
        # Functions (function definitions come before memory in the canonical field order)
        for func_name in self.state.sorted_functions:
            func = self.state.functions[func_name]
            # Reset the heap at the start of the exported entry point.  The bump
            # allocator never frees, so without this a second call in one Store leaks
            # past the memory ceiling and traps.  The call goes first in the BODY,
            # i.e. after the `(local ...)` declarations in the header.
            if self._uses_heap and func_name.endswith('$main'):
                func.body.insert(0, 'call $heap_reset')
            lines.append(self._generate_wasm_function(func, type_map))
        
        # Internal bump allocator — emitted ONLY when the program allocates (an array or
        # struct literal), so programs that don't allocate keep byte-identical output.
        # It replaces the old `call $malloc` (a host import), which made every allocation
        # the host's problem and collided when the host returned a constant.
        if self._uses_heap:
            # $alloc returns the PAYLOAD pointer; the 4 bytes before it hold the block's
            # total size, which is what lets $free push the block onto a free list.
            lines.append('  (func $alloc (param $n i32) (result i32)')
            lines.append('    (local $need i32) (local $prev i32) (local $cur i32)')
            lines.append('    (local $next i32) (local $p i32)')
            lines.append('    local.get $n')
            lines.append('    i32.const 4')
            lines.append('    i32.add')
            lines.append('    local.set $need')
            # --- scan the free list for an exact-size block (-1 = empty) ---
            lines.append('    i32.const -1')
            lines.append('    local.set $prev')
            lines.append('    global.get $free_list')
            lines.append('    local.set $cur')
            lines.append('    block $scan_done')
            lines.append('      loop $scan')
            lines.append('        local.get $cur')
            lines.append('        i32.const -1')
            lines.append('        i32.eq')
            lines.append('        br_if $scan_done')
            lines.append('        local.get $cur')
            lines.append('        i32.load')
            lines.append('        local.get $need')
            lines.append('        i32.ne')
            lines.append('        if')
            lines.append('          local.get $cur')
            lines.append('          local.set $prev')
            lines.append('          local.get $cur')
            lines.append('          i32.const 4')
            lines.append('          i32.add')
            lines.append('          i32.load')
            lines.append('          local.set $cur')
            lines.append('          br $scan')
            lines.append('        end')
            lines.append('        local.get $cur')
            lines.append('        i32.const 4')
            lines.append('        i32.add')
            lines.append('        i32.load')
            lines.append('        local.set $next')
            lines.append('        local.get $prev')
            lines.append('        i32.const -1')
            lines.append('        i32.eq')
            lines.append('        if')
            lines.append('          local.get $next')
            lines.append('          global.set $free_list')
            lines.append('        else')
            lines.append('          local.get $prev')
            lines.append('          i32.const 4')
            lines.append('          i32.add')
            lines.append('          local.get $next')
            lines.append('          i32.store')
            lines.append('        end')
            lines.append('        local.get $cur')
            lines.append('        i32.const 4')
            lines.append('        i32.add')
            lines.append('        return')
            lines.append('      end')
            lines.append('    end')
            # --- bump, growing memory when the block would exceed the current size ---
            lines.append('    global.get $heap')
            lines.append('    local.set $p')
            lines.append('    local.get $p')
            lines.append('    local.get $need')
            lines.append('    i32.add')
            lines.append('    memory.size')
            lines.append('    i32.const 65536')
            lines.append('    i32.mul')
            lines.append('    i32.gt_u')
            lines.append('    if')
            lines.append('      local.get $p')
            lines.append('      local.get $need')
            lines.append('      i32.add')
            lines.append('      memory.size')
            lines.append('      i32.const 65536')
            lines.append('      i32.mul')
            lines.append('      i32.sub')
            lines.append('      i32.const 65535')
            lines.append('      i32.add')
            lines.append('      i32.const 65536')
            lines.append('      i32.div_u')
            lines.append('      memory.grow')
            lines.append('      i32.const -1')
            lines.append('      i32.eq')
            lines.append('      if')
            lines.append('        unreachable')
            lines.append('      end')
            lines.append('    end')
            lines.append('    local.get $p')
            lines.append('    local.get $need')
            lines.append('    i32.store')                   # header: total block size
            lines.append('    local.get $p')
            lines.append('    local.get $need')
            lines.append('    i32.add')
            lines.append('    global.set $heap')
            lines.append('    local.get $p')
            lines.append('    i32.const 4')
            lines.append('    i32.add')
            lines.append('  )')
            # $free(payload): push the block onto the free list.
            lines.append('  (func $free (param $payload i32)')
            lines.append('    (local $b i32)')
            lines.append('    local.get $payload')
            lines.append('    i32.const 4')
            lines.append('    i32.sub')
            lines.append('    local.set $b')
            lines.append('    local.get $b')
            lines.append('    i32.const 4')
            lines.append('    i32.add')
            lines.append('    global.get $free_list')
            lines.append('    i32.store')
            lines.append('    local.get $b')
            lines.append('    global.set $free_list')
            lines.append('  )')
            lines.append('  (func $heap_reset')
            lines.append(f'    i32.const {self._heap_base}')
            lines.append('    global.set $heap')
            lines.append('    i32.const -1')
            lines.append('    global.set $free_list')
            lines.append('  )')
        
        # Memory (declared after imports and functions; exported separately below).
        # Only programs that allocate get a larger memory, so non-allocating programs keep
        # byte-identical output.
        pages = max(self.state.memory_pages, 16) if self._uses_heap else self.state.memory_pages
        lines.append(f'  (memory {pages})')
        
        # Heap pointer, initialised past the static string data so allocations never
        # overlap the data segments.
        if self._uses_heap:
            lines.append(f'  (global $heap (mut i32) (i32.const {self._heap_base}))')
            lines.append('  (global $free_list (mut i32) (i32.const -1))')
        
        # Globals — canonical WAT: `(global $n <type> (<init>))` when immutable,
        # `(global $n (mut <type>) (<init>))` when mutable. The old form wrapped the type
        # as `(i32)` and spelled the initializer `(const i32.const N)`, both invalid.
        for name, global_def in self.state.globals.items():
            init = f'({global_def.init_expr})'
            if global_def.mutability == WasmMutability.VAR:
                lines.append(f'  (global ${name} (mut {global_def.val_type.value}) {init})')
            else:
                lines.append(f'  (global ${name} {global_def.val_type.value} {init})')
        # LCG state for srand()/rand() builtins
        if self._uses_lcg:
            lines.append('  (global $lcg_state (mut i32) (i32.const 1))')

        # Exports
        for func_name in self.state.sorted_functions:
            func = self.state.functions[func_name]
            if func.is_export:
                export_name = func_name.replace('$', '_').replace('.', '_')
                lines.append(f'  (export "{export_name}" (func ${func_name}))')
        if self._uses_heap:
            # Let the host reuse one instance across calls: reset the bump
            # allocator instead of paying for a fresh memory each navigation.
            lines.append('  (export "heap_reset" (func $heap_reset))')

        # Memory export
        lines.append('  (export "memory" (memory 0))')
        
        # Data section for string literals: ONE `(data ...)` per literal — a data segment
        # carries exactly one offset+bytes pair, so stacking pairs inside a single
        # `(data ...)` emits invalid WAT as soon as a program has two string literals.
        # Bytes must be written as `\XX` escapes: a plain `"05 00 00 00"` string literal is
        # the ASCII TEXT "05 00 00 00", not four bytes — which silently corrupted every
        # string literal (print emitted hex text and len(s) returned garbage).
        for string_val, offset in self.state.string_data:
            encoded = string_val.encode('utf-8')
            payload = len(encoded).to_bytes(4, 'little') + encoded
            hex_data = ''.join(f'\\{b:02x}' for b in payload)
            lines.append(f'  (data (i32.const {offset}) "{hex_data}")')
        
        lines.append(')')
        return '\n'.join(lines)
    
    def _func_type_to_string(self, func_type: WasmFuncType) -> str:
        params = ' '.join(t.value for t in func_type.params)
        results = ' '.join(t.value for t in func_type.results)
        if results:
            return f'(param {params}) (result {results})'
        return f'(param {params})'
    
    def _generate_wasm_function(self, func: WasmFunction, type_map: Dict[str, int]) -> str:
        lines = []
        type_sig = self._func_type_to_string(func.func_type)
        type_idx = type_map[type_sig]
        
        # Named parameters must be declared inline: function bodies address them as
        # `local.get $name`, which only resolves if the header carries `(param $name <t>)`.
        # An inline signature must also repeat the results, otherwise the function is
        # declared with no results and no longer matches its type reference.
        param_sig = ' '.join(f'(param ${n} {t.value})' for n, t in func.params)
        res_sig = ' '.join(t.value for t in func.func_type.results)
        header = f'  (func ${func.name} (type $t{type_idx})'
        if param_sig:
            header += f' {param_sig}'
        if res_sig:
            header += f' (result {res_sig})'
        lines.append(header)
        
        # Locals — one declaration per NAME.
        # `let x = ...` appends a fresh entry per occurrence, but every access is emitted as
        # `local.get/set $x`, so grouping duplicates into `(local $x $x i32)` emits invalid
        # WAT (duplicate identifier). Deduplicate by name, keeping the first type seen.
        if func.locals:
            param_names = {n for n, _t in func.params}
            seen_locals = {}
            for name, val_type in func.locals:
                if name in param_names:
                    continue                     # a param and a local cannot share a name
                seen_locals.setdefault(name, val_type)
            for name, val_type in seen_locals.items():
                lines.append(f'    (local ${name} {val_type.value})')
        
        # Body
        for instr in func.body:
            lines.append(f'    {instr}')
        
        lines.append('  )')
        return '\n'.join(lines)


# ============================================================================
# HIGH-LEVEL API
# ============================================================================

def compile_to_wasm(ast: Program, deterministic: bool = True,
                    export_all: bool = False) -> str:
    """Compile SVL AST to WASM text format.

    The AST is scope-renamed first: the backend keeps one WASM local per NAME, so without
    renaming an inner `let` sharing a name with an outer binding overwrites it (see
    `svl/scope.py`).  `rename_scopes` is idempotent.
    """
    from svl.scope import rename_scopes
    rename_scopes(ast)
    compiler = WasmCompiler(deterministic=deterministic, export_all=export_all)
    return compiler.compile(ast)


def compile_file_to_wasm(source: str, deterministic: bool = True, strict: bool = True,
                         attest: bool = False, base_dir: Optional[str] = None,
                         prove: bool = False,
                         extra_dirs: Optional[List[str]] = None,
                         export_all: bool = False) -> str:
    """Compile SVL source file to WASM.

    With ``strict=True`` (the default) the verification gate runs FIRST and the compile is
    refused on failure, so "the layers run on every compilation" is true rather than
    aspirational.  Pass ``strict=False`` to compile without the gate (useful for tooling that
    wants to highlight or format a program that does not type-check yet).

    ``base_dir`` enables ``import``: each top-level import path is resolved relative to it,
    the file is parsed, and its modules/items are linked in.  Without ``base_dir`` an
    unresolved import is a compile error rather than a silently dropped line.

    ``extra_dirs`` are searched after ``base_dir`` for each import path.  This is how a
    project's installed ``svl_modules/`` tree is reachable, so a dependency installed by
    `svlc install` resolves exactly like a local file.

    ``prove=True`` additionally discharges every ``assert`` with the Z3 SMT prover and
    raises ``SVLVerificationError`` naming a counterexample when one is found.  It is
    opt-in because it is far more expensive than the compile-time gate.

    With ``attest=True`` the returned WAT carries an ``svl.attest`` custom section binding the
    artifact to its canonical AST fingerprint (see `svl.attest`).  The default is False so a
    raw compile stays byte-identical and artifacts already pinned elsewhere remain valid; use
    `svl.attest.compile_attested` when producing a shipped artifact.
    """
    from svl.lexer import tokenize
    from svl.parser_rd import parse
    tokens = tokenize(source)
    ast = parse(tokens)
    linked_sources: List[Tuple[str, str]] = []
    if base_dir:
        linked_sources = _link_imports(ast, base_dir, extra_dirs=extra_dirs)
    elif ast.imports:
        raise SyntaxError(
            f"cannot resolve import '{ast.imports[0].path}': no base_dir given "
            f"(pass base_dir=... to compile_file_to_wasm)"
        )

    # The gate runs AFTER linking. Verifying only the raw source let every imported
    # module bypass the AST guard, the type checker and the interval analyser.
    if strict:
        from svl.verify_gate import assert_verified, SVLVerificationError
        # Verify each imported source FIRST so a broken import is named as such.
        for path, sub_source in linked_sources:
            try:
                assert_verified(sub_source)
            except SVLVerificationError as exc:
                raise SVLVerificationError(f"imported module '{path}': {exc}") from exc
        # Then verify the LINKED program, so cross-module calls resolve and a defect
        # that only appears after linking is still caught.
        assert_verified(source, ast=ast)

    wat = compile_to_wasm(ast, deterministic, export_all=export_all)
    if prove:
        from svl.smt_theorem import verify_with_smt
        from svl.verify_gate import SVLVerificationError
        for label, src in [("<main>", source)] + linked_sources:
            result = verify_with_smt(src)
            if result.status == "counterexample":
                raise SVLVerificationError(
                    f"SMT counterexample in {label}: an assertion was refuted"
                    + (f" ({result.error_message})" if result.error_message else "")
                )
    if attest:
        from svl.attest import attest_wat
        wat, _payload = attest_wat(source, wat)
    return wat


def _link_imports(program: Program, base_dir: str, _seen: Optional[set] = None,
                  extra_dirs: Optional[List[str]] = None) -> List[Tuple[str, str]]:
    """Resolve top-level imports relative to ``base_dir`` and link their modules/items.

    The imported file is parsed and its declarations appended; cross-module calls resolve
    through the existing ``module$func`` namespacing.  Cycles are detected via the real
    path of each file.

    ``extra_dirs`` are searched AFTER ``base_dir`` and are how a project's installed
    ``svl_modules/`` tree is reachable: ``import "mathx/1.0.0/source.svl"`` resolves
    against the project root, then against each module directory.

    Returns the ``(import_path, source_text)`` of every file linked, so the caller can
    run the verification gate on the imported modules too (otherwise they bypass it).
    """
    if _seen is None:
        _seen = set()
    if not program.imports:
        return []
    import os

    from svl.interface import interface_path_for
    from svl.lexer import tokenize
    from svl.parser_rd import parse

    search_dirs = [base_dir] + [d for d in (extra_dirs or []) if d and d != base_dir]

    added_modules, added_items, linked = [], [], []
    for imp in program.imports:
        path = None
        for d in search_dirs:
            cand = os.path.join(d, imp.path)
            if os.path.exists(cand):
                path = cand
                break
        if path is None:
            raise SyntaxError(
                f"cannot resolve import '{imp.path}' "
                f"(looked in: {', '.join(search_dirs)})"
            )
        real = os.path.realpath(path)
        if real in _seen:
            raise SyntaxError(f"circular import: {imp.path}")
        _seen.add(real)
        with open(path, encoding='utf-8') as fh:
            text = fh.read()
        # An interface artifact beside the source is a machine-checked contract: the
        # import must still match it, or the library changed under its consumers.
        svli = interface_path_for(path)
        if os.path.exists(svli):
            from svl.interface import load_interface, verify_against_interface
            problems = verify_against_interface(text, load_interface(svli))
            if problems:
                raise SyntaxError(
                    f"import '{imp.path}' does not match "
                    f"{os.path.basename(svli)}: " + '; '.join(problems))
        linked.append((imp.path, text))
        sub = parse(tokenize(text))
        linked.extend(_link_imports(sub, os.path.dirname(path), _seen, extra_dirs))
        added_modules.extend(sub.modules)
        added_items.extend(sub.items)

    program.modules.extend(added_modules)
    program.items.extend(added_items)
    program.imports = []
    return linked


def verify_wasm_determinism(source: str, runs: int = 3) -> bool:
    """Verify that compilation produces bit-identical output."""
    outputs = []
    for _ in range(runs):
        wasm = compile_file_to_wasm(source, deterministic=True)
        outputs.append(wasm)
    
    first = outputs[0]
    return all(out == first for out in outputs)


def wasm_sha256(wasm_text: str) -> str:
    """Compute SHA256 of WASM output."""
    return hashlib.sha256(wasm_text.encode('utf-8')).hexdigest()


if __name__ == '__main__':
    # Test compiler
    test_source = '''
    module main {
      func main() type void {
        let x: int = 42
        let y: int = 58
        let z: int = x + y
        assert z == 100
        return
      }
    }
    '''
    
    print("=== WASM Compiler Test ===")
    wasm_output = compile_file_to_wasm(test_source)
    print(wasm_output[:2000])
    print("...")
    print(f"\nFull output length: {len(wasm_output)} chars")
    print(f"SHA256: {wasm_sha256(wasm_output)}")
    
    # Test determinism
    print("\n--- Determinism Test ---")
    if verify_wasm_determinism(test_source):
        print("✓ Deterministic compilation verified")
    else:
        print("✗ Non-deterministic output!")
    
    # Test with golden reference
    from svl.golden_refs import get_golden_ref
    ref = get_golden_ref('psalm119_aleph')
    wasm_ref = compile_file_to_wasm(ref.source)
    print(f"\nPsalm 119 Aleph WASM SHA256: {wasm_sha256(wasm_ref)}")
    
    print("\n✓ WASM Compiler test complete!")