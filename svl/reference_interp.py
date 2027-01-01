"""Reference interpreter for the SVL core — an independent oracle for the WASM backend.

The compiler is the de-facto specification: until now nothing checked that the emitted
WASM matches what the source says.  This module is a small tree-walking evaluator over
the `parser_rd` AST for the supported subset, and `svl.differential_exec` runs a program
through BOTH the interpreter and wasmtime and compares the results.

Scope (the subset the backend actually runs): int/float/bool/string literals, arithmetic
and comparison, `let`/assignment, `if`/`else`, `while`, `for i in a..b`, `for x in <array>`,
arrays (`a[i]`, `len`, `zeros`), structs (literals, field read/write), `match`, function
calls and recursion, `return`, `assert`, `print`/`print_int`, `const`/`var` globals,
`try`/`catch`/`throw`, `if..then..else` expressions, and `await` (the host import is the
identity).  Lambdas and `extern` host calls are out of scope.

Semantics are matched to WASM, not to Python: `+ - *` wrap at 32 bits, `/` truncates toward
zero and `%` takes the sign of the dividend, and bitwise ops act on 32-bit values.
"""
from typing import Any, Dict, List, Optional, Tuple
import math

from svl.lexer import tokenize
from svl.parser_rd import (
    parse, Program, Module, FuncDecl, StructDecl, ConstDecl, VarDecl, Block,
    LetStmt, IfStmt, WhileStmt, ForStmt, ReturnStmt, AssertStmt, TryStmt, ThrowStmt,
    ExprStmt, BinaryExpr, UnaryExpr, CallExpr, MatchExpr, AwaitExpr, LambdaExpr,
    StructLit, ArrayLit, Ident, Literal, CaseClause, TernaryExpr, AssignExpr,
    IndexExpr, FieldAccess, ExternDecl, NodeType,
)


class ReturnSignal(Exception):
    def __init__(self, value: Any):
        self.value = value


class ThrowSignal(Exception):
    def __init__(self, value: Any):
        self.value = value


class AssertSignal(Exception):
    pass


class Env:
    """A lexical scope.  Assignment walks up the chain; new names stay local."""

    def __init__(self, parent: Optional['Env'] = None):
        self.bindings: Dict[str, Any] = {}
        self.parent = parent

    def lookup(self, name: str) -> Any:
        env: Optional[Env] = self
        while env is not None:
            if name in env.bindings:
                return env.bindings[name]
            env = env.parent
        raise KeyError(name)

    def assign(self, name: str, value: Any) -> None:
        env: Optional[Env] = self
        while env is not None:
            if name in env.bindings:
                env.bindings[name] = value
                return
            env = env.parent
        self.bindings[name] = value

    def define(self, name: str, value: Any) -> None:
        self.bindings[name] = value


def _wrap32(v: int) -> int:
    """WASM i32 arithmetic wraps; Python ints do not."""
    v &= 0xFFFFFFFF
    return v - 0x100000000 if v >= 0x80000000 else v


def _trunc_div(a: int, b: int) -> int:
    if b == 0:
        raise ZeroDivisionError("division by zero")
    q = abs(a) // abs(b)
    return -q if (a < 0) != (b < 0) else q


def _trunc_rem(a: int, b: int) -> int:
    if b == 0:
        raise ZeroDivisionError("division by zero")
    return a - _trunc_div(a, b) * b


class ReferenceInterpreter:
    """Tree-walking evaluator over the AST."""

    def __init__(self) -> None:
        self.functions: Dict[str, FuncDecl] = {}
        self.structs: Dict[str, List[str]] = {}
        self.globals: Dict[str, Any] = {}
        self.consts: set = set()
        self.output: List[str] = []
        self._lcg_state: int = 1
        self._next_fd: int = 3
        self._files: Dict[int, Any] = {}
        self._next_handle: int = 1000
        self._tensors: Dict[int, List[int]] = {}
        self._kvcaches: Dict[int, Dict[int, Dict[int, List[int]]]] = {}
        # Functions are not closures: a call's parent scope is the GLOBAL scope.
        self.global_env: Env = Env()

    # -- setup --------------------------------------------------------------

    def run(self, source: str) -> Tuple[Any, str]:
        """Execute the program's `main` and return (return value, printed output)."""
        ast = parse(tokenize(source))
        self._collect(ast)
        main = self._find_main(ast)
        for name, value in self.globals.items():
            self.global_env.define(name, value)
        try:
            value = self._call_function(main, [], self.global_env)
        except ReturnSignal as ret:
            value = ret.value
        return value, ''.join(self.output)

    def _collect(self, ast: Program) -> None:
        for item in getattr(ast, 'items', []):
            self._collect_item(item, self.globals)
        for module in getattr(ast, 'modules', []):
            for stmt in module.body.statements:
                self._collect_item(stmt, self.globals)

    def _collect_item(self, item: Any, env: Dict[str, Any]) -> None:
        if isinstance(item, FuncDecl):
            self.functions[item.name] = item
        elif isinstance(item, StructDecl):
            self.structs[item.name] = [f.name for f in item.fields]
        elif isinstance(item, (ConstDecl, VarDecl)):
            value = self._eval(item.value, Env())
            env[item.name] = value
            if isinstance(item, ConstDecl):
                self.consts.add(item.name)

    def _find_main(self, ast: Program) -> FuncDecl:
        for module in getattr(ast, 'modules', []):
            for stmt in module.body.statements:
                if isinstance(stmt, FuncDecl) and stmt.name == 'main':
                    return stmt
        if 'main' in self.functions:
            return self.functions['main']
        raise ValueError("no `main` function found")

    # -- statements ---------------------------------------------------------

    def _exec_block(self, block: Block, env: Env) -> None:
        for stmt in block.statements:
            self._exec(stmt, env)

    def _exec(self, stmt: Any, env: Env) -> None:
        if isinstance(stmt, LetStmt):
            env.define(stmt.name, self._eval(stmt.value, env))
        elif isinstance(stmt, ConstDecl):
            env.define(stmt.name, self._eval(stmt.value, env))
            self.consts.add(stmt.name)
        elif isinstance(stmt, VarDecl):
            env.define(stmt.name, self._eval(stmt.value, env))
        elif isinstance(stmt, ExprStmt):
            self._exec_expr_stmt(stmt.expression, env)
        elif isinstance(stmt, IfStmt):
            if self._truth(self._eval(stmt.condition, env)):
                self._exec_block(stmt.then_branch, Env(env))
            elif stmt.else_branch is not None:
                self._exec_block(stmt.else_branch, Env(env))
        elif isinstance(stmt, WhileStmt):
            while self._truth(self._eval(stmt.condition, env)):
                self._exec_block(stmt.body, Env(env))
        elif isinstance(stmt, ForStmt):
            self._exec_for(stmt, env)
        elif isinstance(stmt, ReturnStmt):
            raise ReturnSignal(self._eval(stmt.value, env) if stmt.value is not None else None)
        elif isinstance(stmt, AssertStmt):
            if not self._truth(self._eval(stmt.condition, env)):
                raise AssertSignal("assertion failed")
        elif isinstance(stmt, ThrowStmt):
            raise ThrowSignal(self._eval(stmt.value, env))
        elif isinstance(stmt, TryStmt):
            try:
                self._exec_block(stmt.try_block, Env(env))
            except ThrowSignal as thrown:
                catch_env = Env(env)
                catch_env.define(stmt.catch_var, thrown.value)
                self._exec_block(stmt.catch_block, catch_env)
        elif isinstance(stmt, FuncDecl):
            self.functions[stmt.name] = stmt
        else:
            raise NotImplementedError(f"reference interpreter: statement {type(stmt).__name__}")

    def _exec_expr_stmt(self, expr: Any, env: Env) -> None:
        if isinstance(expr, AssignExpr):
            self._exec_assign(expr, env)
        else:
            self._eval(expr, env)

    def _exec_assign(self, expr: AssignExpr, env: Env) -> None:
        value = self._eval(expr.value, env)
        target = expr.target
        op = getattr(expr, 'operator', '=')
        if isinstance(target, Ident):
            if target.name in self.consts:
                raise AssertionError(f"assignment to const '{target.name}'")
            current = env.lookup(target.name)
            env.assign(target.name, self._apply(op, current, value))
        elif isinstance(target, (IndexExpr, BinaryExpr)):
            base, index = self._resolve_location(target, env)
            current = base[index + 1]
            base[index + 1] = self._apply(op, current, value)
        elif isinstance(target, FieldAccess):
            struct, field = self._resolve_field(target, env)
            current = struct[field]
            struct[field] = self._apply(op, current, value)
        else:
            raise NotImplementedError(
                f"reference interpreter: assignment target {type(target).__name__}")

    def _apply(self, op: str, left: Any, right: Any) -> Any:
        if op == '=':
            return right
        return self._binary(op[0], left, right)

    def _exec_for(self, stmt: ForStmt, env: Env) -> None:
        iterable = stmt.iter_expr
        if isinstance(iterable, BinaryExpr) and iterable.operator == '..':
            start = self._eval(iterable.left, env)
            end = self._eval(iterable.right, env)
            seq = list(range(start, end))
        else:
            seq = self._iterable(self._eval(iterable, env))
        for item in seq:
            loop_env = Env(env)
            loop_env.define(stmt.var, item)
            self._exec_block(stmt.body, loop_env)

    def _iterable(self, value: Any) -> List[Any]:
        if isinstance(value, list):
            return value[1:value[0] + 1]
        raise TypeError(f"not iterable: {value!r}")

    # -- expressions --------------------------------------------------------

    def _eval(self, expr: Any, env: Env) -> Any:
        if expr is None:
            return None
        if isinstance(expr, Literal):
            return expr.value
        if isinstance(expr, Ident):
            return self._lookup(expr.name, env)
        if isinstance(expr, BinaryExpr):
            return self._eval_binary(expr, env)
        if isinstance(expr, IndexExpr):
            base, index = self._resolve_location(expr, env)
            return base[index + 1]
        if isinstance(expr, FieldAccess):
            struct, field = self._resolve_field(expr, env)
            return struct[field]
        if isinstance(expr, UnaryExpr):
            return self._eval_unary(expr, env)
        if isinstance(expr, TernaryExpr):
            return (self._eval(expr.then_expr, env) if self._truth(self._eval(expr.condition, env))
                    else self._eval(expr.else_expr, env))
        if isinstance(expr, CallExpr):
            return self._eval_call(expr, env)
        if isinstance(expr, ArrayLit):
            elements = [self._eval(e, env) for e in expr.elements]
            return [len(elements)] + elements
        if isinstance(expr, StructLit):
            return {f.name: self._eval(f.value, env) for f in expr.fields}
        if isinstance(expr, MatchExpr):
            return self._eval_match(expr, env)
        if isinstance(expr, AwaitExpr):
            return self._eval(expr.expression, env)
        if isinstance(expr, LambdaExpr):
            raise NotImplementedError("reference interpreter: lambdas are out of scope")
        raise NotImplementedError(
            f"reference interpreter: expression {type(expr).__name__}")

    def _lookup(self, name: str, env: Env) -> Any:
        try:
            return env.lookup(name)
        except KeyError:
            pass
        if name in self.globals:
            return self.globals[name]
        raise KeyError(f"unknown identifier '{name}'")

    def _eval_binary(self, expr: BinaryExpr, env: Env) -> Any:
        op = expr.operator
        if op == '.':
            struct, field = self._resolve_field(expr, env)
            return struct[field]
        if op == '[]':
            base, index = self._resolve_location(expr, env)
            return base[index + 1]
        if op == '&&':
            return self._truth(self._eval(expr.left, env)) and self._truth(self._eval(expr.right, env))
        if op == '||':
            return self._truth(self._eval(expr.left, env)) or self._truth(self._eval(expr.right, env))
        left = self._eval(expr.left, env)
        right = self._eval(expr.right, env)
        return self._binary(op, left, right)

    def _binary(self, op: str, left: Any, right: Any) -> Any:
        if op == '+':
            if isinstance(left, str) or isinstance(right, str):
                return f"{left}{right}"
            return _wrap32(left + right) if isinstance(left, int) and isinstance(right, int) else left + right
        if op == '-':
            return _wrap32(left - right) if isinstance(left, int) and isinstance(right, int) else left - right
        if op == '*':
            return _wrap32(left * right) if isinstance(left, int) and isinstance(right, int) else left * right
        if op == '/':
            return _trunc_div(left, right) if isinstance(left, int) and isinstance(right, int) else left / right
        if op == '%':
            return _trunc_rem(left, right)
        if op in ('==', '!=', '<', '>', '<=', '>='):
            return {
                '==': left == right, '!=': left != right, '<': left < right,
                '>': left > right, '<=': left <= right, '>=': left >= right,
            }[op]
        if op == '&':
            return _wrap32(int(left) & int(right))
        if op == '|':
            return _wrap32(int(left) | int(right))
        if op == '^':
            return _wrap32(int(left) ^ int(right))
        if op == '<<':
            return _wrap32(int(left) << int(right))
        if op == '>>':
            return _wrap32(int(left) >> int(right))
        raise NotImplementedError(f"reference interpreter: operator {op!r}")

    def _eval_unary(self, expr: UnaryExpr, env: Env) -> Any:
        value = self._eval(expr.operand, env)
        if expr.operator == '-':
            return _wrap32(-value) if isinstance(value, int) else -value
        if expr.operator == '!':
            return not self._truth(value)
        if expr.operator == '~':
            return _wrap32(~int(value))
        raise NotImplementedError(f"reference interpreter: unary {expr.operator!r}")

    def _eval_call(self, expr: CallExpr, env: Env) -> Any:
        name = expr.callee
        args = [self._eval(a, env) for a in expr.arguments]
        if name == 'print':
            self.output.append('' if args[0] is None else str(args[0]))
            return None
        if name == 'print_int':
            self.output.append(str(int(args[0])))
            return None
        if name == 'len':
            return args[0][0] if isinstance(args[0], list) else len(args[0])
        if name == 'zeros':
            n = int(args[0])
            return [n] + [0] * n
        # ---- floating-point math ----
        if name == 'sin':
            return math.sin(float(args[0]))
        if name == 'cos':
            return math.cos(float(args[0]))
        if name == 'tan':
            return math.tan(float(args[0]))
        if name == 'exp':
            return math.exp(float(args[0]))
        if name == 'log':
            return math.log(float(args[0]))
        if name == 'pow':
            return math.pow(float(args[0]), float(args[1]))
        if name == 'sqrt':
            return math.sqrt(float(args[0]))
        # ---- PRNG (LCG, stored in self._lcg_state) ----
        if name == 'srand':
            self._lcg_state = int(args[0]) & 0xFFFFFFFF
            return None
        if name == 'rand':
            self._lcg_state = (self._lcg_state * 1103515245 + 12345) & 0xFFFFFFFF
            return (self._lcg_state >> 16) & 0x7FFF
        # ---- 2D arrays ----
        if name == 'zeros2':
            rows = int(args[0]); cols = int(args[1])
            return [rows, cols] + [0] * (rows * cols)
        if name == 'mat_get':
            arr = args[0]; rows = int(args[1]); r = int(args[2]); c = int(args[3])
            return arr[2 + (r * rows + c)]
        if name == 'mat_set':
            arr = args[0]; rows = int(args[1]); r = int(args[2]); c = int(args[3]); v = int(args[4])
            arr[2 + (r * rows + c)] = v
            return None
        # ---- File I/O ----
        if name == 'fopen':
            path = args[0]; mode = args[1]
            # args are (ptr+4, len) pairs; we need to reconstruct the string from memory
            # In the reference interpreter, strings are passed as Python str directly
            # when called from SVL source, but from WASM they'd be memory pointers.
            # For the reference interpreter, we accept Python str.
            if isinstance(path, bytes):
                path = path.decode('utf-8', errors='replace')
            if isinstance(mode, bytes):
                mode = mode.decode('utf-8', errors='replace')
            try:
                f = open(path, mode + "b" if "b" not in mode else mode)
            except (OSError, IOError):
                return -1
            fd = self._next_fd
            self._next_fd += 1
            self._files[fd] = f
            return fd
        if name == 'fread':
            fd = int(args[0]); buf = int(args[1]); count = int(args[2])
            f = self._files.get(fd)
            if f is None:
                return -1
            data = f.read(count)
            # In the reference interpreter, we can't easily write to WASM memory,
            # so we just return the number of bytes that would be read.
            return len(data)
        if name == 'fwrite':
            fd = int(args[0]); buf = int(args[1]); count = int(args[2])
            f = self._files.get(fd)
            if f is None:
                return -1
            # Reference interpreter: cannot easily read from WASM memory.
            # Return count as if successful (WASM backend does the real write).
            return count
        if name == 'fclose':
            fd = int(args[0])
            f = self._files.pop(fd, None)
            if f is None:
                return -1
            f.close()
            return 0
        if name == 'fgetc':
            fd = int(args[0])
            f = self._files.get(fd)
            if f is None:
                return -1
            ch = f.read(1)
            return ord(ch) if ch else -1
        if name == 'fputc':
            fd = int(args[0]); val = int(args[1])
            f = self._files.get(fd)
            if f is None:
                return -1
            f.write(bytes([val & 0xFF]))
            return 0
        # ---- Tensor / ML primitives ----
        if name == 'tensor_create':
            ndim, d1, d2, d3, d4 = [int(a) for a in args]
            total = d1 * d2 * d3 * d4
            data = [ndim, d1, d2, d3, d4] + [0] * total
            h = self._next_handle
            self._next_handle += 1
            self._tensors[h] = data
            return h
        if name == 'tensor_get':
            t = self._tensors[int(args[0])]
            ndim, d1, d2, d3, d4 = t[0], t[1], t[2], t[3], t[4]
            i, j, k, l = [int(a) for a in args[1:]]
            # Row-major indexing: idx = i*d2*d3*d4 + j*d3*d4 + k*d4 + l
            idx = i
            if ndim >= 2:
                idx = i * d2 + j
            if ndim >= 3:
                idx = i * d2 * d3 + j * d3 + k
            if ndim >= 4:
                idx = i * d2 * d3 * d4 + j * d3 * d4 + k * d4 + l
            return t[5 + idx]
        if name == 'tensor_set':
            t = self._tensors[int(args[0])]
            ndim, d1, d2, d3, d4 = t[0], t[1], t[2], t[3], t[4]
            i, j, k, l, v = [int(a) for a in args[1:]]
            idx = i
            if ndim >= 2:
                idx = i * d2 + j
            if ndim >= 3:
                idx = i * d2 * d3 + j * d3 + k
            if ndim >= 4:
                idx = i * d2 * d3 * d4 + j * d3 * d4 + k * d4 + l
            t[5 + idx] = v
            return None
        if name == 'tensor_matmul':
            a = self._tensors[int(args[0])]
            b = self._tensors[int(args[1])]
            # a: MxK, b: KxN -> result: MxN
            a_d1, a_d2 = a[1], a[2]
            b_d1, b_d2 = b[1], b[2]
            M, K, N = a_d1, a_d2, b_d2
            result = [2, M, N] + [0] * (M * N)
            h = self._next_handle
            self._next_handle += 1
            self._tensors[h] = result
            for i in range(M):
                for j in range(N):
                    acc = 0
                    for k in range(K):
                        acc += a[5 + i * K + k] * b[5 + k * N + j]
                    result[5 + i * N + j] = acc
            return h
        # ---- Quantized dequant ---
        def _dequant_block(data_list, block_idx, qtype):
            # qtype: 4=q4_0, 5=q5_1, 8=q8_0
            # Each block has a scale (f32 at block_idx*4) and quantized data
            scale_offset = block_idx * 4
            # Read scale as raw int (we don't have float reinterpret in ref interp)
            scale_raw = data_list[scale_offset] if scale_offset < len(data_list) else 1
            scale = scale_raw / 1000.0  # approximate
            if qtype == 8:
                # q8_0: each byte is an int8 quantized value
                vals = []
                for i in range(32):  # 32 values per block for q8_0
                    byte_offset = scale_offset + 4 + i
                    if byte_offset < len(data_list):
                        v = data_list[byte_offset]
                        if v > 127:
                            v -= 256  # signed int8
                        vals.append(int(v * scale * 1000))  # scaled back to int
                    else:
                        vals.append(0)
                h = self._next_handle
                self._next_handle += 1
                self._tensors[h] = [1, 32] + vals
                return h
            elif qtype == 4:
                # q4_0: 2 values per byte (nibbles), 32 values per block = 16 bytes
                vals = []
                for i in range(16):
                    byte_offset = scale_offset + 4 + i
                    if byte_offset < len(data_list):
                        b = data_list[byte_offset]
                        v1 = (b & 0x0F)
                        v2 = (b >> 4) & 0x0F
                        if v1 > 7: v1 -= 16
                        if v2 > 7: v2 -= 16
                        vals.extend([int(v1 * scale * 1000), int(v2 * scale * 1000)])
                    else:
                        vals.extend([0, 0])
                h = self._next_handle
                self._next_handle += 1
                self._tensors[h] = [1, 32] + vals[:32]
                return h
            else:  # q5_1
                vals = [0] * 32
                h = self._next_handle
                self._next_handle += 1
                self._tensors[h] = [1, 32] + vals
                return h
        if name == 'dequant_q4_0':
            data_ptr = int(args[0]); block_idx = int(args[1])
            # In ref interp, args[0] is a handle to a tensor, not a raw pointer
            data_list = self._tensors.get(data_ptr, [])
            return _dequant_block(data_list, block_idx, 4)
        if name == 'dequant_q5_1':
            data_ptr = int(args[0]); block_idx = int(args[1])
            data_list = self._tensors.get(data_ptr, [])
            return _dequant_block(data_list, block_idx, 5)
        if name == 'dequant_q8_0':
            data_ptr = int(args[0]); block_idx = int(args[1])
            data_list = self._tensors.get(data_ptr, [])
            return _dequant_block(data_list, block_idx, 8)
        # ---- GGUF header parsing ----
        if name == 'gguf_read_magic':
            fd = int(args[0])
            f = self._files.get(fd)
            if f is None:
                return 0
            f.seek(0)
            magic = f.read(4)
            return int.from_bytes(magic, 'little') if len(magic) == 4 else 0
        if name == 'gguf_read_version':
            fd = int(args[0])
            f = self._files.get(fd)
            if f is None:
                return 0
            f.seek(4)
            ver = f.read(4)
            return int.from_bytes(ver, 'little') if len(ver) == 4 else 0
        if name == 'gguf_read_tensor_count':
            fd = int(args[0])
            f = self._files.get(fd)
            if f is None:
                return 0
            f.seek(8)
            cnt = f.read(4)
            return int.from_bytes(cnt, 'little') if len(cnt) == 4 else 0
        if name == 'gguf_read_tensor_info':
            fd = int(args[0]); tensor_idx = int(args[1]); field = int(args[2])
            f = self._files.get(fd)
            if f is None:
                return 0
            # Simplified: return a dummy offset based on tensor_idx
            return tensor_idx * 128 + field
        # ---- Attention (proper softmax(QK^T/sqrt(d_k))V) ----
        if name == 'attention':
            Q = self._tensors[int(args[0])]
            K = self._tensors[int(args[1])]
            V = self._tensors[int(args[2])]
            d_k = int(args[3])
            # Q: MxK, K: NxK, V: NxD -> output: MxD
            Q_d1, Q_d2 = Q[1], Q[2]
            K_d1, K_d2 = K[1], K[2]
            V_d1, V_d2 = V[1], V[2]
            M, K_dim, D = Q_d1, Q_d2, V_d2
            N = K_d1
            # Compute scores = Q @ K^T / sqrt(d_k)  (MxN)
            scores = [[0.0] * N for _ in range(M)]
            for i in range(M):
                for j in range(N):
                    acc = 0.0
                    for k in range(K_dim):
                        acc += Q[5 + i * K_dim + k] * K[5 + j * K_dim + k]
                    scores[i][j] = acc / math.sqrt(d_k)
            # Softmax over N (per row)
            import math
            P = [[0.0] * N for _ in range(M)]
            for i in range(M):
                row_max = max(scores[i])
                exp_sum = 0.0
                for j in range(N):
                    try:
                        P[i][j] = math.exp(scores[i][j] - row_max)
                    except OverflowError:
                        P[i][j] = 0.0 if scores[i][j] < row_max else 1.0
                    exp_sum += P[i][j]
                for j in range(N):
                    P[i][j] /= exp_sum if exp_sum > 0 else 1.0
            # Output = P @ V  (MxD)
            result = [2, M, D] + [0] * (M * D)
            h = self._next_handle
            self._next_handle += 1
            self._tensors[h] = result
            for i in range(M):
                for j in range(D):
                    acc = 0.0
                    for n in range(N):
                        acc += P[i][n] * V[5 + n * D + j]
                    result[5 + i * D + j] = int(acc)
            return h
        # ---- KV cache ----
        if name == 'kvcache_create':
            max_len, d_model = int(args[0]), int(args[1])
            h = self._next_handle
            self._next_handle += 1
            self._kvcaches[h] = {}
            return h
        if name == 'kvcache_store':
            cache = self._kvcaches[int(args[0])]
            layer, pos = int(args[1]), int(args[2])
            kv_ptr = int(args[3])
            if layer not in cache:
                cache[layer] = {}
            cache[layer][pos] = kv_ptr
            return None
        if name == 'kvcache_load':
            cache = self._kvcaches[int(args[0])]
            layer, pos = int(args[1]), int(args[2])
            if layer in cache and pos in cache[layer]:
                return cache[layer][pos]
            return 0
        # ---- Sampling ----
        if name == 'sample_topk':
            logits_ptr = int(args[0]); k = int(args[1])
            logits = self._tensors.get(logits_ptr, [])
            if len(logits) < 6:
                return 0
            values = logits[5:]
            indexed = sorted(range(len(values)), key=lambda i: values[i], reverse=True)
            return indexed[min(k - 1, len(indexed) - 1)]
        if name == 'sample_topp':
            logits_ptr = int(args[0]); p = int(args[1])
            logits = self._tensors.get(logits_ptr, [])
            if len(logits) < 6:
                return 0
            values = logits[5:]
            indexed = sorted(range(len(values)), key=lambda i: values[i], reverse=True)
            total = sum(values)
            if total == 0:
                return indexed[0]
            cum = 0.0
            for idx in indexed:
                cum += values[idx] / total
                if cum >= p / 100.0:
                    return idx
            if name == 'sample_softmax':
                logits_ptr = int(args[0]); temp_scaled = int(args[1]); k = int(args[2])
                logits = self._tensors.get(logits_ptr, [])
                if len(logits) < 6:
                    return 0
                values = logits[5:]
                import math as _m
                t = max(temp_scaled, 1) / 100.0
                mx = max(values)
                ex = [_m.exp((v - mx) / t) for v in values]
                s = sum(ex)
                probs = [e / s for e in ex]
                if k > 0 and k < len(probs):
                    order = sorted(range(len(probs)), key=lambda ii: probs[ii], reverse=True)
                    topk = set(order[:k])
                    probs = [probs[ii] if ii in topk else 0.0 for ii in range(len(probs))]
                    s2 = sum(probs)
                    if s2 > 0:
                        probs = [p / s2 for p in probs]
                self._lcg_state = (self._lcg_state * 1103515245 + 12345) & 0xFFFFFFFF
                r = (self._lcg_state >> 16) / 32768.0
                cum = 0.0
                for ii, p in enumerate(probs):
                    cum += p
                    if r < cum:
                        return ii
                return len(probs) - 1
            return indexed[0]
        if name == 'sample_temp':
            logits_ptr = int(args[0]); temp = int(args[1])
            logits = self._tensors.get(logits_ptr, [])
            if len(logits) < 6:
                return 0
            values = logits[5:]
            t = temp / 100.0
            if t == 0:
                return max(range(len(values)), key=lambda i: values[i])
            scaled = [v / t for v in values]
            return max(range(len(scaled)), key=lambda i: scaled[i])
        # ---- String ops ----
        if name == 'string_substr':
            s = args[0]; start = int(args[1]); length = int(args[2])
            if isinstance(s, bytes):
                s = s.decode('utf-8', errors='replace')
            sub = s[start:start + length]
            h = self._next_handle
            self._next_handle += 1
            self._tensors[h] = [1, len(sub)] + [ord(c) for c in sub]
            return h
        if name == 'string_concat':
            a = args[0]; b = args[1]
            if isinstance(a, bytes):
                a = a.decode('utf-8', errors='replace')
            if isinstance(b, bytes):
                b = b.decode('utf-8', errors='replace')
            combined = a + b
            h = self._next_handle
            self._next_handle += 1
            self._tensors[h] = [1, len(combined)] + [ord(c) for c in combined]
            return h
        if name == 'string_char_at':
            s = args[0]; i = int(args[1])
            if isinstance(s, bytes):
                s = s.decode('utf-8', errors='replace')
            if 0 <= i < len(s):
                return ord(s[i])
            return 0
        if name == 'string_len':
            s = args[0]
            if isinstance(s, bytes):
                s = s.decode('utf-8', errors='replace')
            return len(s)
        if name == 'string_from_char':
            c = int(args[0]) & 0xFF
            h = self._next_handle
            self._next_handle += 1
            self._tensors[h] = [1, 1, 1, 1, 1] + [c]
            return h
        if name == 'string_empty':
            h = self._next_handle
            self._next_handle += 1
            self._tensors[h] = [2, 1, 0, 1, 1] + []
            return h
        # ---- Tensor ops for backprop ----
        if name == 'tensor_transpose':
            t = self._tensors[int(args[0])]
            if t[0] != 2:
                return -1
            M, N = t[1], t[2]
            data = t[5:]
            transposed = [0] * (M * N)
            for i in range(M):
                for j in range(N):
                    # Row-major both sides: transposed_data[j * M + i] = data[i * N + j]
                    transposed[j * M + i] = data[i * N + j]
            h = self._next_handle
            self._next_handle += 1
            self._tensors[h] = [2, N, M, 1, 1] + transposed
            return h
        if name == 'tensor_elem_mul':
            a = self._tensors[int(args[0])]
            b = self._tensors[int(args[1])]
            if a[1:] != b[1:]:
                return -1
            total = a[1] * a[2]
            result = [2, a[1], a[2], 1, 1] + [a[5 + i] * b[5 + i] // 65536 for i in range(total)]
            h = self._next_handle
            self._next_handle += 1
            self._tensors[h] = result
            return h
        if name == 'tensor_row_sum':
            t = self._tensors[int(args[0])]
            if t[0] != 2:
                return -1
            M, N = t[1], t[2]
            data = t[5:]
            # Row-major: data[i * N + j] = row i, col j
            result = [2, M, 1, 1, 1] + [sum(data[i * N + j] for j in range(N)) for i in range(M)]
            h = self._next_handle
            self._next_handle += 1
            self._tensors[h] = result
            return h
        # ---- Bias gradient: dL/db = sum over batch dimension ----
        if name == 'tensor_bias_grad':
            dy = self._tensors[int(args[0])]
            M, D = dy[1], dy[2]
            data = dy[5:]
            # Row-major: data[i * D + j] = row i, col j
            result = [2, 1, D, 1, 1] + [sum(data[i * D + j] for i in range(M)) for j in range(D)]
            h = self._next_handle
            self._next_handle += 1
            self._tensors[h] = result
            return h
        # ---- Bias gradient: dL/db = sum over batch dimension ----
        if name == 'tensor_bias_grad':
            dy = self._tensors[int(args[0])]
            M, D = dy[1], dy[2]
            data = dy[5:]
            # Reference stores column-major: data[i + j*M] = dy[i][j]
            result = [2, 1, D, 1, 1] + [sum(data[i + j * M] for i in range(M)) for j in range(D)]
            h = self._next_handle
            self._next_handle += 1
            self._tensors[h] = result
            return h
        # ---- Layer norm backward ----
        if name == 'layer_norm_backward':
            dy = self._tensors[int(args[0])]
            x = self._tensors[int(args[1])]
            gamma = self._tensors[int(args[2])]
            d_model = int(args[3])
            D = d_model
            dy_data = dy[5:]
            x_data = x[5:]
            gamma_data = gamma[5:]
            # Compute mean and std (same as forward)
            mean = sum(x_data) / D
            variance = sum((x_data[i] - mean) ** 2 for i in range(D)) / D
            std = 0
            while (std + 1) * (std + 1) <= variance:
                std += 1
            if std < 1:
                std = 1
            x_hat = [(x_data[i] - mean) / std for i in range(D)]
            # dbeta_j = dy[j]
            dbeta = [dy_data[j] for j in range(D)]
            # dgamma_j = dy[j] * x_hat[j]
            dgamma = [dy_data[j] * x_hat[j] for j in range(D)]
            # dx_j = gamma_j / std * (dy_j - mean(dy) - mean(dy * x_hat) * x_hat_j)
            mean_dy = sum(dy_data) / D
            mean_dy_xhat = sum(dy_data[j] * x_hat[j] for j in range(D)) / D
            dx = [0] * D
            for j in range(D):
                val = gamma_data[j] / std * (dy_data[j] - mean_dy - mean_dy_xhat * x_hat[j])
                dx[j] = int(val)
            h_dx = self._next_handle
            self._next_handle += 1
            self._tensors[h_dx] = [2, 1, D, 1, 1] + dx
            # Store dgamma and dbeta for retrieval
            h_dgamma = self._next_handle
            self._next_handle += 1
            self._tensors[h_dgamma] = [2, 1, D, 1, 1] + [int(v) for v in dgamma]
            h_dbeta = self._next_handle
            self._next_handle += 1
            self._tensors[h_dbeta] = [2, 1, D, 1, 1] + dbeta
            # Store for retrieval by caller via special handles
            self._ln_grads = {'dgamma': h_dgamma, 'dbeta': h_dbeta, 'dx': h_dx}
            return h_dx
        # ---- Layer norm backward (all-in-one, returns dx, stores dgamma/dbeta) ----
        if name == 'layer_norm_backward_all':
            dy = self._tensors[int(args[0])]
            x = self._tensors[int(args[1])]
            gamma = self._tensors[int(args[2])]
            d_model = int(args[3])
            D = d_model
            dy_data = dy[5:]
            x_data = x[5:]
            gamma_data = gamma[5:]
            mean = sum(x_data) / D
            variance = sum((x_data[i] - mean) ** 2 for i in range(D)) / D
            std = 0
            while (std + 1) * (std + 1) <= variance:
                std += 1
            if std < 1:
                std = 1
            x_hat = [(x_data[i] - mean) / std for i in range(D)]
            dbeta = [dy_data[j] for j in range(D)]
            dgamma = [dy_data[j] * x_hat[j] for j in range(D)]
            mean_dy = sum(dy_data) / D
            mean_dy_xhat = sum(dy_data[j] * x_hat[j] for j in range(D)) / D
            dx = [0] * D
            for j in range(D):
                val = gamma_data[j] / std * (dy_data[j] - mean_dy - mean_dy_xhat * x_hat[j])
                dx[j] = int(val)
            h_dx = self._next_handle
            self._next_handle += 1
            self._tensors[h_dx] = [2, 1, D, 1, 1] + dx
            h_dgamma = self._next_handle
            self._next_handle += 1
            self._tensors[h_dgamma] = [2, 1, D, 1, 1] + [int(v) for v in dgamma]
            h_dbeta = self._next_handle
            self._next_handle += 1
            self._tensors[h_dbeta] = [2, 1, D, 1, 1] + dbeta
            self._ln_grads = {'dgamma': h_dgamma, 'dbeta': h_dbeta, 'dx': h_dx}
            return h_dx
        # ---- Get first `count` values from a tensor as a 1D view ----
        if name == 'get_tensor_values':
            t = self._tensors[int(args[0])]
            count = int(args[1])
            data = t[5:][:count]
            h = self._next_handle
            self._next_handle += 1
            self._tensors[h] = [1, count, 1, 1, 1] + data
            return h
        # ---- Read stored ln grads (returns dgamma handle) ----
        if name == 'read_ln_grads':
            return self._ln_grads.get('dgamma', -1)
        # ---- Attention backward ----
        if name == 'attention_backward':
            dO = self._tensors[int(args[0])]
            Q = self._tensors[int(args[1])]
            K = self._tensors[int(args[2])]
            V = self._tensors[int(args[3])]
            d_k = int(args[4])
            mode = int(args[5])
            M, Kq = Q[1], Q[2]
            N, Kk = K[1], K[2]
            V_N, D = V[1], V[2]
            dO_M, dO_D = dO[1], dO[2]
            if Kq != Kk or M != dO_M or D != dO_D:
                return -1
            import math
            sqrt_dk = math.sqrt(d_k)
            # Recompute attention weights P from Q and K
            # Reference stores data row-major: Q_data[i * Kq + k] = Q[i][k]
            Q_data = Q[5:]
            K_data = K[5:]
            scores = [[0.0] * N for _ in range(M)]
            for i in range(M):
                for j in range(N):
                    acc = 0.0
                    for k in range(Kq):
                        acc += Q_data[i * Kq + k] * K_data[j * Kk + k]
                    scores[i][j] = acc / sqrt_dk
            P = [[0.0] * N for _ in range(M)]
            for i in range(M):
                row_max = max(scores[i])
                exp_sum = 0.0
                for j in range(N):
                    try:
                        P[i][j] = math.exp(scores[i][j] - row_max)
                    except OverflowError:
                        P[i][j] = 0.0 if scores[i][j] < row_max else 1.0
                    exp_sum += P[i][j]
                for j in range(N):
                    P[i][j] /= exp_sum if exp_sum > 0 else 1.0
            P_flat = [P[i][j] for i in range(M) for j in range(N)]
            dO_data = dO[5:]
            V_data = V[5:]
            # dL/dV = P^T @ dO  (NxD)
            dV = [0] * (N * D)
            for n in range(N):
                for d in range(D):
                    acc = 0.0
                    for m in range(M):
                        acc += P_flat[m * N + n] * dO_data[m * D + d]
                    dV[n * D + d] = int(acc)
            # dO @ V^T  (MxN)
            dO_Vt = [[0.0] * N for _ in range(M)]
            for m in range(M):
                for n in range(N):
                    acc = 0.0
                    for d in range(D):
                        acc += dO_data[m * D + d] * V_data[n * D + d]
                    dO_Vt[m][n] = acc
            # dL/dS = P ⊙ (dO @ V^T - rowsum(dO @ V^T ⊙ P))  (MxN)
            dS = [[0.0] * N for _ in range(M)]
            for m in range(M):
                row_sum = sum(dO_Vt[m][n] * P_flat[m * N + n] for n in range(N))
                for n in range(N):
                    dS[m][n] = P_flat[m * N + n] * (dO_Vt[m][n] - row_sum)
            if mode == 0:
                # dL/dQ = dL/dS @ K / sqrt(d_k)  (MxK)
                dQ = [0] * (M * Kq)
                for m in range(M):
                    for k in range(Kq):
                        acc = 0.0
                        for n in range(N):
                            acc += dS[m][n] * K_data[n * Kk + k]
                        dQ[m * Kq + k] = int(acc / sqrt_dk)
                h = self._next_handle
                self._next_handle += 1
                self._tensors[h] = [2, M, Kq, 1, 1] + dQ
                return h
            elif mode == 1:
                # dL/dK = dL/dS^T @ Q / sqrt(d_k)  (NxK)
                dK = [0] * (N * Kk)
                for n in range(N):
                    for k in range(Kk):
                        acc = 0.0
                        for m in range(M):
                            acc += dS[m][n] * Q_data[m * Kq + k]
                        dK[n * Kk + k] = int(acc / sqrt_dk)
                h = self._next_handle
                self._next_handle += 1
                self._tensors[h] = [2, N, Kk, 1, 1] + dK
                return h
            elif mode == 2:
                # dL/dV = P^T @ dO  (NxD)
                h = self._next_handle
                self._next_handle += 1
                self._tensors[h] = [2, N, D, 1, 1] + dV
                return h
            else:
                return -1
        # ---- Gradient accumulation ----
        # add_to_grad(accum, grad, rows, cols): accum += grad
        if name == 'add_to_grad':
            accum = self._tensors[int(args[0])]
            grad = self._tensors[int(args[1])]
            rows = int(args[2])
            cols = int(args[3])
            a_data = accum[5:]
            g_data = grad[5:]
            for i in range(rows):
                for j in range(cols):
                    a_data[i * cols + j] += g_data[i * cols + j]
            return 0
        # scale_grad(grad, scale, rows, cols): grad = grad * scale / 65536 (integer math)
        if name == 'scale_grad':
            grad = self._tensors[int(args[0])]
            scale = int(args[1])
            rows = int(args[2])
            cols = int(args[3])
            g_data = grad[5:]
            for i in range(rows * cols):
                g_data[i] = (g_data[i] * scale) // 65536
            return 0
        # apply_accum_update(param, accum, scale, rows, cols): param -= accum * scale / 65536
        if name == 'apply_accum_update':
            param = self._tensors[int(args[0])]
            accum = self._tensors[int(args[1])]
            scale = int(args[2])
            rows = int(args[3])
            cols = int(args[4])
            p_data = param[5:]
            a_data = accum[5:]
            for i in range(rows):
                for j in range(cols):
                    p_data[i * cols + j] -= (a_data[i * cols + j] * scale) // 65536
            return 0
        if name in self.functions:
            return self._call_function(self.functions[name], args, env)
        raise KeyError(f"unknown function '{name}'")

    def _call_function(self, func: FuncDecl, args: List[Any], env: Env) -> Any:
        call_env = Env(self.global_env)
        for param, value in zip(func.params, args):
            call_env.define(param.name, value)
        try:
            self._exec_block(func.body, call_env)
        except ReturnSignal as ret:
            return ret.value
        return None

    def _eval_match(self, expr: MatchExpr, env: Env) -> Any:
        subject = self._eval(expr.subject, env)
        for case in expr.cases:
            if self._pattern_matches(case.pattern, subject, env):
                case_env = Env(env)
                if getattr(case.pattern, 'kind', None) == 'ident':
                    case_env.define(case.pattern.value, subject)
                return self._eval(case.body, case_env)
        raise AssertionError("non-exhaustive match")

    def _pattern_matches(self, pattern: Any, subject: Any, env: Env) -> bool:
        kind = getattr(pattern, 'kind', None)
        if kind == 'wildcard':
            return True
        if kind == 'ident':
            return True
        if kind == 'int':
            return subject == pattern.value
        if kind == 'bool':
            return subject == pattern.value
        if kind == 'string':
            return subject == pattern.value
        if kind == 'null':
            return subject is None
        return False

    def _resolve_location(self, expr: Any, env: Env) -> Tuple[List[Any], int]:
        if isinstance(expr, IndexExpr):
            base = self._eval(expr.left, env)
            index = self._eval(expr.right, env)
        else:                                   # BinaryExpr('[]', base, index)
            base = self._eval(expr.left, env)
            index = self._eval(expr.right, env)
        return base, index

    def _resolve_field(self, expr: Any, env: Env) -> Tuple[Dict[str, Any], str]:
        if isinstance(expr, FieldAccess):
            struct = self._eval(expr.left, env)
            field = expr.right.name if isinstance(expr.right, Ident) else str(expr.right)
        else:                                   # BinaryExpr('.', base, field)
            struct = self._eval(expr.left, env)
            field = expr.right.name if isinstance(expr.right, Ident) else str(expr.right)
        return struct, field

    @staticmethod
    def _truth(value: Any) -> bool:
        return bool(value)


def interpret(source: str) -> Tuple[Any, str]:
    """Convenience: run a program through the reference interpreter."""
    return ReferenceInterpreter().run(source)
