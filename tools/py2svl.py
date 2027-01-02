#!/usr/bin/env python3
"""py2svl -- convert a restricted subset of Python into SVL.

The converter is intentionally small and fail-closed: it supports integer scalar
and one-dimensional list programs with functions, recursion, if/else, while,
for-over-range, list literals/indexing/assignment, len/abs/min/max and print().
Everything else (floats, string values, classes, imports, break/continue,
exceptions, comprehensions, unpacking) is a hard error with the source line.

Usage:
    python3 tools/py2svl.py program.py [-o program.svl]

Run the differential suite with:
    python3 tools/py2svl_test.py
"""

from __future__ import annotations

import argparse
import ast
import sys
from dataclasses import dataclass
from typing import Dict, List, NoReturn, Optional, Sequence, Tuple


class ConversionError(Exception):
    def __init__(self, message: str, lineno: Optional[int] = None):
        self.lineno = lineno
        self.message = message
        super().__init__(self.format())

    def format(self) -> str:
        where = f"line {self.lineno}: " if self.lineno else ""
        return f"{where}{self.message}"


def _line(node: ast.AST) -> Optional[int]:
    return getattr(node, "lineno", None)


def _fail(node: ast.AST, message: str) -> NoReturn:
    raise ConversionError(message, _line(node))


def py_str_to_svl(value: str) -> str:
    """Encode a Python str literal as an SVL string literal."""
    out = ['"']
    for ch in value:
        if ch == "\\":
            out.append("\\\\")
        elif ch == '"':
            out.append('\\"')
        elif ch == "\n":
            out.append("\\n")
        elif ch == "\r":
            out.append("\\r")
        elif ch == "\t":
            out.append("\\t")
        else:
            out.append(ch)
    out.append('"')
    return "".join(out)


def _is_int_const(node: ast.AST) -> bool:
    return isinstance(node, ast.Constant) and isinstance(node.value, int) and not isinstance(node.value, bool)


@dataclass
class FuncInfo:
    name: str
    params: List[str]
    ret: str  # "int" or "void"
    body: List[ast.stmt]
    env: Dict[str, str]  # name -> "int" or "[int]"
    ret_bool: bool = False
    bool_only: Optional[set] = None
    list_values: Optional[Dict[str, List[int]]] = None


_CONST_BINOPS = (ast.Add, ast.Sub, ast.Mult, ast.FloorDiv, ast.Mod, ast.Pow)
_CONST_CMPOPS = (ast.Lt, ast.LtE, ast.Gt, ast.GtE, ast.Eq, ast.NotEq)


class Converter:
    def __init__(self, source: str, label: str = "<program>"):
        self.source = source
        self.label = label
        self.tree: ast.Module
        self.funcs: Dict[str, FuncInfo] = {}
        self.current_env: Dict[str, str] = {}
        self._for_id = 0
        self.consts: Dict[str, int] = {}
        # name -> upper bound: after the last loop/assignment known to leave the
        # name <= bound (used to fold provably-dead `while name > bound2`).
        self.leq: Dict[str, int] = {}
        self.bool_only: set = set()
        self._loop_depth: int = 0
        self.current_ret: str = "int"
        self.current_bool_lists: set = set()
        self.current_list_state: Dict[str, str] = {}
        self.current_elem_kinds: Dict[str, Dict[int, str]] = {}
        self.current_list_values: Dict[str, List[int]] = {}


    def convert(self) -> str:
        try:
            tree = ast.parse(self.source)
        except SyntaxError as exc:
            raise ConversionError(f"Python syntax error: {exc.msg}", exc.lineno) from exc
        self.tree = tree

        funcs: List[ast.FunctionDef] = []
        main_body: Optional[List[ast.stmt]] = None
        other_top: List[ast.stmt] = []

        for stmt in tree.body:
            if isinstance(stmt, ast.FunctionDef):
                funcs.append(stmt)
            elif self._is_main_guard(stmt):
                main_body = stmt.body
            elif isinstance(stmt, ast.Expr) and isinstance(stmt.value, ast.Constant) and stmt.value.value is None:
                continue  # a bare None statement
            else:
                other_top.append(stmt)

        if main_body is None:
            main_body = other_top
        elif other_top:
            main_body = other_top + main_body

        for node in funcs:
            if node.name == "main":
                raise ConversionError(
                    "a top-level function named main is not supported; rename it",
                    node.lineno,
                )
            params, ret, _ = self._signature(node)
            # Register signatures first so mutual recursion resolves during collection.
            self.funcs[node.name] = FuncInfo(node.name, params, ret, node.body, {})
        for node in funcs:
            self.funcs[node.name] = self._prepare_func(node)

        if not main_body:
            raise ConversionError("empty program")

        lines = ["module py2svl {"]
        lines.extend(self._helper_lines())
        for fn in self.funcs.values():
            lines.extend(self._emit_func(fn))
        lines.extend(self._emit_main(main_body))
        lines.append("}")
        return "\n".join(lines) + "\n"


    @staticmethod
    def _is_main_guard(node: ast.stmt) -> bool:
        if not isinstance(node, ast.If):
            return False
        test = node.test
        if not isinstance(test, ast.Compare):
            return False
        if not isinstance(test.left, ast.Name) or test.left.id != "__name__":
            return False
        if len(test.ops) != 1 or not isinstance(test.ops[0], ast.Eq):
            return False
        if len(test.comparators) != 1:
            return False
        right = test.comparators[0]
        return isinstance(right, ast.Constant) and right.value == "__main__"


    def _int_annotation(self, node: ast.AST) -> bool:
        return isinstance(node, ast.Name) and node.id == "int"


    def _annotation_kind(self, node: ast.AST) -> str:
        if isinstance(node, ast.Name) and node.id == "int":
            return "int"
        if isinstance(node, ast.Name) and node.id == "list":
            return "[int]"
        _fail(node, "parameters and returns may only be annotated int or list")


    def _signature(self, node: ast.FunctionDef) -> Tuple[List[str], str, Dict[str, str]]:
        args = node.args
        if args.vararg is not None or args.kwarg is not None:
            _fail(node, "varargs and keyword arguments are not supported")
        if args.posonlyargs or args.kwonlyargs:
            _fail(node, "positional-only and keyword-only arguments are not supported")
        if args.defaults or args.kw_defaults:
            _fail(node, "default arguments are not supported")
        if node.decorator_list:
            _fail(node, "decorators are not supported")

        params: List[str] = []
        param_kinds: Dict[str, str] = {}
        for arg in args.args:
            if arg.annotation is not None:
                kind = self._annotation_kind(arg.annotation)
            else:
                kind = "int"
            if arg.arg in params:
                _fail(node, f"duplicate parameter {arg.arg!r}")
            params.append(arg.arg)
            param_kinds[arg.arg] = kind

        if node.returns is not None and not self._int_annotation(node.returns):
            _fail(node, "only int return values are supported")

        for sub in ast.walk(node):
            if sub is node:
                continue
            if isinstance(sub, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda, ast.ClassDef)):
                _fail(sub, "nested functions, lambdas and classes are not supported")

        returns = [n for n in ast.walk(node) if isinstance(n, ast.Return)]
        ret: str = "void"
        if returns:
            kinds = set()
            for r in returns:
                kinds.add("void" if r.value is None else "int")
            if kinds == {"void"}:
                ret = "void"
            elif kinds == {"int"}:
                ret = "int"
            else:
                _fail(node, "a function cannot mix bare and value returns")
        else:
            ret = "void"
        return params, ret, param_kinds


    def _prepare_func(self, node: ast.FunctionDef) -> FuncInfo:
        params, ret, param_kinds = self._signature(node)
        env: Dict[str, str] = {}
        for arg in params:
            env[arg] = param_kinds[arg]
        self._collect_env(node.body, env, node)
        full = FuncInfo(node.name, params, ret, node.body, env)
        full.bool_only = self._compute_bool_only(node.body, self.funcs)
        full.list_values = self._compute_list_values(node.body)
        for stmt in node.body:
            if isinstance(stmt, ast.Return) and stmt.value is not None:
                full.ret_bool = self._is_bool_node(stmt.value, full.bool_only, self.funcs)
                break
        self.funcs[node.name] = full
        return full


    def _prepare_main(self, body: List[ast.stmt]) -> FuncInfo:
        env: Dict[str, str] = {}
        self._collect_env(body, env, None, allow_returns=False)
        bool_only = self._compute_bool_only(body, self.funcs)
        self.bool_only = bool_only
        return FuncInfo("main", [], "void", body, env, bool_only=bool_only,
                        list_values=self._compute_list_values(body))


    def _collect_env(
        self,
        stmts: List[ast.stmt],
        env: Dict[str, str],
        where: Optional[ast.AST],
        allow_returns: bool = True,
    ) -> None:
        """Collect every assignment target and validate types/kinds in one pass."""
        if where is None:
            where = ast.Module(body=stmts, type_ignores=[])

        # Phase 1: record every Name assignment and list base.
        values: Dict[str, ast.AST] = {}
        assigns: List[Tuple[str, ast.AST, ast.AST]] = []
        loop_targets: set = set()
        list_bases: set = set()
        live: Dict[str, str] = dict(env)
        resolving: set = set()
        self._resolving = resolving

        def record(stmts: List[ast.stmt]) -> None:
            for stmt in stmts:
                if isinstance(stmt, ast.Assign):
                    if len(stmt.targets) != 1:
                        _fail(stmt, "tuple/multiple assignment targets are not supported")
                    target = stmt.targets[0]
                    if isinstance(target, ast.Name):
                        values[target.id] = stmt.value
                        assigns.append((target.id, stmt.value, stmt))
                        resolving.add(target.id)
                        try:
                            live[target.id] = self._resolve(stmt.value, live, values, loop_targets)
                        finally:
                            resolving.discard(target.id)
                    elif isinstance(target, ast.Subscript):
                        if not isinstance(target.value, ast.Name):
                            _fail(target, "list subscripts must target a list variable")
                        list_bases.add(target.value.id)
                        self._resolve(target.slice, live, values, loop_targets)
                    else:
                        _fail(target, "unsupported assignment target")
                elif isinstance(stmt, ast.AnnAssign):
                    if stmt.value is None:
                        continue
                    if isinstance(stmt.target, ast.Name):
                        values[stmt.target.id] = stmt.value
                        assigns.append((stmt.target.id, stmt.value, stmt))
                        resolving.add(stmt.target.id)
                        try:
                            live[stmt.target.id] = self._resolve(stmt.value, live, values, loop_targets)
                        finally:
                            resolving.discard(stmt.target.id)
                    elif isinstance(stmt.target, ast.Subscript):
                        if not isinstance(stmt.target.value, ast.Name):
                            _fail(stmt.target, "list subscripts must target a list variable")
                        list_bases.add(stmt.target.value.id)
                        self._resolve(stmt.target.slice, env, values, loop_targets)
                    else:
                        _fail(stmt.target, "unsupported assignment target")
                elif isinstance(stmt, ast.AugAssign):
                    if not isinstance(stmt.target, ast.Name):
                        _fail(stmt, "augmented assignment to a list element is not supported")
                    if stmt.target.id in values:
                        _fail(stmt, f"variable {stmt.target.id!r} is assigned both an int and a list")
                    loop_targets.add(stmt.target.id)
                elif isinstance(stmt, ast.For):
                    if not isinstance(stmt.target, ast.Name) or not isinstance(stmt.target.ctx, ast.Store):
                        _fail(stmt, "for-loop targets must be simple names")
                    if not (isinstance(stmt.iter, ast.Call) and isinstance(stmt.iter.func, ast.Name)
                            and stmt.iter.func.id == "range"):
                        _fail(stmt, "only for x in range(...) is supported")
                    self._check_range(stmt.iter, live, values, loop_targets)
                    loop_targets.add(stmt.target.id)
                    record(stmt.body)
                    record(stmt.orelse)
                elif isinstance(stmt, ast.If):
                    record(stmt.body)
                    record(stmt.orelse)
                elif isinstance(stmt, ast.While):
                    record(stmt.body)
                    record(stmt.orelse)
                elif isinstance(stmt, ast.Return):
                    if stmt.value is not None:
                        if not allow_returns:
                            _fail(stmt, "return values are not allowed in the main block")
                        self._resolve(stmt.value, live, values, loop_targets)
                elif isinstance(stmt, ast.Expr):
                    if not (isinstance(stmt.value, ast.Call) and isinstance(stmt.value.func, ast.Name)
                            and stmt.value.func.id == "print"):
                        _fail(stmt, "only print(...) expression statements are supported")
                    self._resolve_print_args(stmt.value.args, live, values, loop_targets)
                elif isinstance(stmt, ast.Pass):
                    continue
                elif isinstance(stmt, (ast.Break, ast.Continue)):
                    _fail(stmt, "break/continue are not supported")
                elif isinstance(stmt, ast.FunctionDef):
                    _fail(stmt, "nested functions are not supported")
                else:
                    _fail(stmt, f"{type(stmt).__name__} statements are not supported")

        record(stmts)

        # Phase 2: resolve kinds and check conflicts.
        live: Dict[str, str] = dict(env)
        resolving: set = set()
        self._resolving = resolving
        try:
            for name, value, node in assigns:
                resolving.add(name)
                kind = self._kind_of(value, live, values, loop_targets)
                resolving.discard(name)
                if name in live and live[name] != kind:
                    _fail(node, f"variable {name!r} is assigned both an int and a list")
                live[name] = kind
        finally:
            self._resolving = set()

        for name in loop_targets:
            live.setdefault(name, "int")
        for name in list_bases:
            if live.get(name) != "[int]":
                _fail(where, f"{name!r} is subscripted but is not a list")
        env.clear()
        env.update(live)

        # Phase 3: undefined names.
        defined = set(env) | set(self.funcs) | {
            "print", "len", "abs", "min", "max", "range", "int", "list"
        }
        for sub in ast.walk(where if where is not None else ast.Module(body=stmts, type_ignores=[])):
            if isinstance(sub, ast.Name) and isinstance(sub.ctx, ast.Load):
                if sub.id not in defined:
                    _fail(sub, f"undefined name {sub.id!r} (globals are not supported)")


    def _resolve_print_args(
        self,
        args: Sequence[ast.AST],
        env: Dict[str, str],
        values: Dict[str, ast.AST],
        loop_targets: set,
    ) -> None:
        for arg in args:
            if isinstance(arg, ast.Constant) and isinstance(arg.value, str):
                continue
            if self._kind_of(arg, env, values, loop_targets) != "int":
                _fail(arg, "print() only accepts integers and strings")


    def _check_range(
        self,
        call: ast.Call,
        env: Dict[str, str],
        values: Dict[str, ast.AST],
        loop_targets: set,
    ) -> None:
        if not isinstance(call.func, ast.Name) or call.func.id != "range":
            _fail(call, "range() expected")
        if call.keywords:
            _fail(call, "keyword arguments to range() are not supported")
        if len(call.args) not in (1, 2, 3):
            _fail(call, "range() takes 1 to 3 arguments")
        if len(call.args) == 3:
            step = call.args[2]
            if _is_int_const(step) and step.value == 0:
                _fail(call, "range() step must not be zero")
        for arg in call.args:
            self._resolve(arg, env, values, loop_targets)


    def _kind_of(
        self,
        node: ast.AST,
        env: Dict[str, str],
        values: Dict[str, ast.AST],
        loop_targets: set,
    ) -> str:
        if isinstance(node, ast.Constant):
            if isinstance(node.value, bool) or _is_int_const(node):
                return "int"
            _fail(node, "string/None values are not supported (only print() arguments can be strings)")
        if isinstance(node, ast.Name):
            if node.id in env:
                return env[node.id]
            if node.id in values:
                if node.id in getattr(self, "_resolving", set()) and node.id not in env:
                    _fail(node, f"circular assignment involving {node.id!r}")
                return self._kind_of(values[node.id], env, values, loop_targets)
            if node.id in loop_targets:
                return "int"
            _fail(node, f"undefined name {node.id!r}")
        if isinstance(node, ast.List):
            return "[int]"
        if isinstance(node, ast.Tuple):
            _fail(node, "tuple literals are not supported")
        if isinstance(node, ast.Subscript):
            if not isinstance(node.value, ast.Name):
                _fail(node, "subscripts must target a list variable")
            base_kind = self._kind_of(node.value, env, values, loop_targets)
            if base_kind != "[int]":
                _fail(node, f"{node.value.id!r} is not a list")
            return "int"
        if isinstance(node, ast.UnaryOp):
            return "int"
        if isinstance(node, ast.BinOp):
            if isinstance(node.op, ast.Mult) and isinstance(node.left, ast.List):
                return "[int]"
            return "int"
        if isinstance(node, ast.Compare):
            return "int"
        if isinstance(node, ast.BoolOp):
            if all(self._is_boolish(v, env, values, loop_targets) for v in node.values):
                return "int"
            _fail(node, "and/or require boolean operands")
        if isinstance(node, ast.IfExp):
            _fail(node, "conditional expressions are not supported")
        if isinstance(node, ast.Call):
            fn = node.func
            if not isinstance(fn, ast.Name):
                _fail(node, "only simple function calls are supported")
            if fn.id == "len":
                if len(node.args) != 1 or node.keywords:
                    _fail(node, "len() takes exactly one argument")
                if self._kind_of(node.args[0], env, values, loop_targets) != "[int]":
                    _fail(node, "len() only works on lists")
                return "int"
            if fn.id == "abs":
                if len(node.args) != 1 or node.keywords:
                    _fail(node, "abs() takes exactly one argument")
                self._kind_of(node.args[0], env, values, loop_targets)
                return "int"
            if fn.id in ("min", "max"):
                if len(node.args) != 2 or node.keywords:
                    _fail(node, f"{fn.id}() takes exactly two arguments")
                self._kind_of(node.args[0], env, values, loop_targets)
                self._kind_of(node.args[1], env, values, loop_targets)
                return "int"
            if fn.id == "range":
                _fail(node, "range() is only valid in a for statement")
            if fn.id in self.funcs:
                if len(node.args) != len(self.funcs[fn.id].params) or node.keywords:
                    _fail(node, f"{fn.id}() expects {len(self.funcs[fn.id].params)} arguments")
                for arg in node.args:
                    self._kind_of(arg, env, values, loop_targets)
                return self.funcs[fn.id].ret
            _fail(node, f"unknown function or builtin {fn.id!r}")
        _fail(node, f"unsupported expression {type(node).__name__}")


    def _resolve(self, node: ast.AST, env: Dict[str, str], values: Dict[str, ast.AST], loop_targets: set) -> str:
        kind = self._kind_of(node, env, values, loop_targets)
        if kind == "int":
            self._check_int_expr(node, env, values, loop_targets)
        return kind


    def _check_int_expr(self, node: ast.AST, env: Dict[str, str], values: Dict[str, ast.AST], loop_targets: set) -> None:
        """Recursively check that an int expression is numeric and well-formed."""
        if isinstance(node, ast.Constant):
            if not (isinstance(node.value, bool) or _is_int_const(node)):
                _fail(node, "string values are not supported here")
        elif isinstance(node, ast.Name):
            return
        elif isinstance(node, ast.List):
            _fail(node, "expected an integer expression")
        elif isinstance(node, ast.Subscript):
            if not isinstance(node.value, ast.Name) or node.value.id not in env:
                _fail(node, "subscripts must target a list variable")
            if env[node.value.id] != "[int]":
                _fail(node, f"{node.value.id!r} is not a list")
            self._check_int_expr(node.slice, env, values, loop_targets)
        elif isinstance(node, ast.UnaryOp):
            self._check_int_expr(node.operand, env, values, loop_targets)
        elif isinstance(node, ast.BinOp):
            self._check_int_expr(node.left, env, values, loop_targets)
            self._check_int_expr(node.right, env, values, loop_targets)
            if isinstance(node.op, ast.Div):
                _fail(node, "true division / produces floats and is not supported; use // for integers")
        elif isinstance(node, ast.Compare):
            for left, right in zip([node.left] + node.comparators, node.comparators + [node.comparators[-1] if node.comparators else None]):
                if right is not None:
                    self._check_int_expr(left, env, values, loop_targets)
        elif isinstance(node, ast.BoolOp):
            if not all(self._is_boolish(v, env, values, loop_targets) for v in node.values):
                _fail(node, "and/or require boolean operands")
            for value in node.values:
                self._check_int_expr(value, env, values, loop_targets)
        elif isinstance(node, ast.Call):
            fn = node.func
            if isinstance(fn, ast.Name) and fn.id in ("len", "abs", "min", "max") and len(node.args) >= 1:
                for arg in node.args:
                    self._check_int_expr(arg, env, values, loop_targets)
            elif isinstance(fn, ast.Name) and fn.id in self.funcs:
                for arg in node.args:
                    self._check_int_expr(arg, env, values, loop_targets)
            else:
                _fail(node, "unsupported function call in an integer expression")
        else:
            _fail(node, f"unsupported expression {type(node).__name__}")


    def _helper_lines(self) -> List[str]:
        return [
            "  // Integer helpers: Python floor division/modulo and small builtins.",
            "  func p2s_pdiv(a: int, b: int) type int {",
            "    let q: int = a / b",
            "    let r: int = a % b",
            "    if r != 0 then {",
            "      if (a < 0) != (b < 0) then { q = q - 1 } else { }",
            "    } else { }",
            "    return q",
            "  }",
            "",
            "  func p2s_pmod(a: int, b: int) type int {",
            "    let q: int = p2s_pdiv(a, b)",
            "    return a - q * b",
            "  }",
            "",
            "  func p2s_abs(x: int) type int {",
            "    if x < 0 then { return 0 - x } else { return x }",
            "  }",
            "",
            "  func p2s_min2(a: int, b: int) type int {",
            "    if a < b then { return a } else { return b }",
            "  }",
            "",
            "  func p2s_max2(a: int, b: int) type int {",
            "    if a > b then { return a } else { return b }",
            "  }",
            "",
            "  func p2s_pow(base: int, exp: int) type int {",
            "    let result: int = 1",
            "    let i: int = 0",
            "    while i < exp {",
            "      result = result * base",
            "      i = i + 1",
            "    }",
            "    return result",
            "  }",
            "",
            "  // Negative-index aware list access (Python xs[-1] == xs[len(xs)-1]).",
            "  func p2s_lget(xs: [int], i: int) type int {",
            "    let idx: int = i",
            "    if idx < 0 then { idx = idx + len(xs) }",
            "    return xs[idx]",
            "  }",
            "",
            "  func p2s_lset(xs: [int], i: int, v: int) type void {",
            "    let idx: int = i",
            "    if idx < 0 then { idx = idx + len(xs) }",
            "    xs[idx] = v",
            "  }",
            "",
        ]


    def _is_bool_node(self, node: ast.AST, bool_only: set, funcs: Dict[str, FuncInfo]) -> bool:
        if isinstance(node, ast.Constant):
            return isinstance(node.value, bool)
        if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.Not):
            return True
        if isinstance(node, ast.BoolOp):
            return all(self._is_bool_node(v, bool_only, funcs) for v in node.values)
        if isinstance(node, ast.Compare):
            return True
        if isinstance(node, ast.Name):
            return node.id in bool_only
        if isinstance(node, ast.Call):
            fn = node.func
            if isinstance(fn, ast.Name) and fn.id in funcs and funcs[fn.id].ret_bool:
                return True
            return False
        if isinstance(node, ast.IfExp):
            return (self._is_bool_node(node.body, bool_only, funcs)
                    and self._is_bool_node(node.orelse, bool_only, funcs))
        return False

    def _compute_bool_only(self, stmts: List[ast.stmt], funcs: Dict[str, FuncInfo]) -> set:
        """Names whose every assignment is a boolean expression (True/False values)."""
        values: Dict[str, List[ast.AST]] = {}

        def walk(stmts: List[ast.stmt]) -> None:
            for stmt in stmts:
                if isinstance(stmt, ast.Assign) and len(stmt.targets) == 1 and isinstance(stmt.targets[0], ast.Name):
                    values.setdefault(stmt.targets[0].id, []).append(stmt.value)
                elif isinstance(stmt, ast.AnnAssign) and isinstance(stmt.target, ast.Name) and stmt.value is not None:
                    values.setdefault(stmt.target.id, []).append(stmt.value)
                elif isinstance(stmt, (ast.If, ast.For, ast.While)):
                    walk(stmt.body)
                    walk(stmt.orelse)
        walk(stmts)

        bool_only: set = set()
        changed = True
        guard = 0
        while changed and guard < 200:
            changed = False
            guard += 1
            for name, vals in values.items():
                ok = all(self._is_bool_node(v, bool_only, funcs) for v in vals)
                if ok:
                    if name not in bool_only:
                        bool_only.add(name)
                        changed = True
                else:
                    bool_only.discard(name)
        return bool_only

    def _emit_func(self, fn: FuncInfo) -> List[str]:
        self.current_env = fn.env
        self.bool_only = fn.bool_only or set()
        self.current_list_values = fn.list_values or {}
        lines = [f"  func {fn.name}({', '.join(fn.params)}) type {fn.ret} {{"]
        for name, kind in fn.env.items():
            if name in fn.params:
                continue
            if kind == "int":
                lines.append(f"    let {name}: int = 0")
            else:
                lines.append(f"    let {name}: [int] = zeros(0)")
        lines.extend(self._emit_stmts(fn.body, 4))
        lines.append("  }")
        lines.append("")
        return lines


    def _emit_main(self, body: List[ast.stmt]) -> List[str]:
        fn = self._prepare_main(body)
        self.current_env = fn.env
        self.bool_only = fn.bool_only or set()
        self.current_list_values = fn.list_values or {}
        lines = ["  func main() type void {"]
        for name, kind in fn.env.items():
            if kind == "int":
                lines.append(f"    let {name}: int = 0")
            else:
                lines.append(f"    let {name}: [int] = zeros(0)")
        lines.extend(self._emit_stmts(body, 4))
        lines.append("  }")
        lines.append("")
        return lines


    def _emit_stmts(self, stmts: List[ast.stmt], indent: int,
                    bool_state: Optional[Dict[str, str]] = None,
                    elem_kinds: Optional[Dict[str, Dict[int, str]]] = None) -> List[str]:
        if bool_state is None:
            bool_state = {}
        if elem_kinds is None:
            elem_kinds = {}
        lines: List[str] = []
        for stmt in stmts:
            self.current_bool_lists = {n for n, k in bool_state.items() if k == "bool"}
            self.current_list_state = bool_state
            self.current_elem_kinds = {n: dict(e) for n, e in elem_kinds.items()}
            if isinstance(stmt, ast.If) and self._fold_const(stmt.test) is not None:
                # Constant condition: only the taken arm is emitted.  Keep its
                # constants, but _list_state_after_stmt also records the dead
                # arm's assignments, so restore the taken arm's constants after
                # the list-state update.
                lines.extend(self._emit_stmt(stmt, indent))
                taken_consts = dict(self.consts)
                bool_state, elem_kinds = self._list_state_after_stmt(stmt, bool_state, elem_kinds)
                # _list_state_after_stmt records the dead arm's assignments into
                # self.consts in place; restore the taken arm's snapshot.
                self.consts = taken_consts
                continue
            # A counted loop whose variable starts at a known constant and whose
            # straight-line body decrements it by a constant can be unrolled, so
            # the exit value stays known for the code that follows.
            if isinstance(stmt, ast.While) and not stmt.orelse:
                folded = self._fold_counted_while(stmt)
                if folded is not None:
                    var, iters, exit_v, d = folded
                    if iters == 0:
                        lines.append(f"{'  ' * indent}// loop folded: condition false on entry")
                    else:
                        current = self.consts[var]
                        for _ in range(iters):
                            self.consts[var] = current
                            lines.extend(self._emit_loop_body(stmt.body, indent))
                            current -= d
                        self.consts[var] = exit_v
                        bool_state, elem_kinds = self._list_state_after_stmt(stmt, bool_state, elem_kinds)
                    continue
                # Not unrollable (e.g. nested loops in the body): if the loop
                # still drives var down to a constant bound, record that exit
                # bound so a later provably-dead `while var > bound2` folds.
                db = self._counted_decrement_bound(stmt)
                if db is not None:
                    var, bound = db
                    lines.extend(self._emit_stmt(stmt, indent))
                    bool_state, elem_kinds = self._list_state_after_stmt(stmt, bool_state, elem_kinds)
                    self.leq[var] = min(self.leq.get(var, bound), bound)
                    continue
            lines.extend(self._emit_stmt(stmt, indent))
            bool_state, elem_kinds = self._list_state_after_stmt(stmt, bool_state, elem_kinds)
            if self._may_rebind(stmt):
                if isinstance(stmt, (ast.If, ast.For, ast.While)):
                    # Only names bound inside the construct can differ after it;
                    # constants for unrelated names survive the branch.
                    rebound = self._bound_names(list(stmt.body)
                                               + list(getattr(stmt, "orelse", None) or []))
                    self.consts = {k: v for k, v in self.consts.items() if k not in rebound}
                elif self._is_subscript_only_assign(stmt):
                    # Element mutation cannot change scalar constants, so they
                    # survive (the list's own value tracking handles the list).
                    pass
                else:
                    self.consts = {}
        return lines

    def _body_has_scopes(self, stmts: List[ast.stmt]) -> bool:
        """True if the body creates a scope or uses syntax py2svl does not model."""
        bad = (ast.NamedExpr, ast.Lambda, ast.ListComp, ast.SetComp,
               ast.DictComp, ast.GeneratorExp, ast.ClassDef, ast.FunctionDef,
               ast.AsyncFunctionDef, ast.Yield, ast.YieldFrom, ast.Await,
               ast.With, ast.AsyncWith, ast.Try, ast.Import, ast.ImportFrom,
               ast.Global, ast.Nonlocal, ast.Match, ast.AsyncFor, ast.AsyncWith)

        def walk(node: ast.AST) -> bool:
            if isinstance(node, bad):
                return True
            for child in ast.iter_child_nodes(node):
                if walk(child):
                    return True
            return False

        return any(walk(stmt) for stmt in stmts)

    def _collect_target_names(self, target: ast.AST, names: set) -> None:
        if isinstance(target, ast.Name):
            names.add(target.id)
        elif isinstance(target, (ast.Tuple, ast.List, ast.Set)):
            for elt in target.elts:
                if isinstance(elt, ast.Starred):
                    _collect_target_names(elt.value, names)
                else:
                    _collect_target_names(elt, names)
        elif isinstance(target, ast.Starred):
            _collect_target_names(target.value, names)

    def _bound_names(self, stmts: List[ast.stmt]) -> set:
        """Names bound anywhere in these statements (directly or nested)."""
        names: set = set()

        def walk(stmts: List[ast.stmt]) -> None:
            for stmt in stmts:
                if isinstance(stmt, ast.Assign):
                    for target in stmt.targets:
                        self._collect_target_names(target, names)
                elif isinstance(stmt, ast.AnnAssign):
                    if isinstance(stmt.target, ast.Name):
                        names.add(stmt.target.id)
                elif isinstance(stmt, ast.AugAssign) and isinstance(stmt.target, ast.Name):
                    names.add(stmt.target.id)
                elif isinstance(stmt, ast.For):
                    self._collect_target_names(stmt.target, names)
                    walk(stmt.body)
                    walk(stmt.orelse)
                elif isinstance(stmt, ast.While):
                    walk(stmt.body)
                    walk(stmt.orelse)
                elif isinstance(stmt, ast.If):
                    walk(stmt.body)
                    walk(stmt.orelse)
                elif isinstance(stmt, ast.FunctionDef):
                    names.add(stmt.name)
        walk(stmts)
        return names

    @staticmethod
    def _is_subscript_only_assign(stmt: ast.stmt) -> bool:
        """True when the statement only mutates list elements, not scalars."""
        if isinstance(stmt, ast.Assign):
            return bool(stmt.targets) and all(isinstance(t, ast.Subscript) for t in stmt.targets)
        if isinstance(stmt, (ast.AnnAssign, ast.AugAssign)):
            return isinstance(stmt.target, ast.Subscript)
        return False

    def _may_rebind(self, stmt: ast.stmt) -> bool:
        """Could this statement have changed a value tracked in self.consts?

        Pure expression statements (print/len/...) leave the tracked names
        alone, so constants survive them. Everything else that is not a plain
        name assignment is treated as a potential rebinding.
        """
        if self._is_name_assign(stmt):
            return False
        if isinstance(stmt, ast.Expr):
            return False
        return True

    @staticmethod
    def _is_name_assign(stmt: ast.stmt) -> bool:
        if isinstance(stmt, ast.Assign):
            return len(stmt.targets) == 1 and isinstance(stmt.targets[0], ast.Name)
        if isinstance(stmt, ast.AnnAssign):
            return isinstance(stmt.target, ast.Name) and stmt.value is not None
        return False



    def _emit_loop_body(self, body: List[ast.stmt], indent: int) -> List[str]:
        saved = self._loop_depth
        self._loop_depth += 1
        try:
            return self._emit_stmts(body, indent, self.current_list_state)
        finally:
            self._loop_depth = saved

    def _fold_counted_while(self, stmt: ast.While):
        """Detect `while var > bound:` with a straight-line body that does
        `var = var - d` (d a positive constant) and `var` known at entry.

        Returns (var, iterations, exit_value, d) or None.  Unrolling such a
        loop keeps the loop variable's final value known, which matters when a
        later loop/branch is guarded by it.
        """
        if stmt.orelse:
            return None
        if self._loop_depth > 0:
            # Inside another loop the variable's value can differ per iteration,
            # so a compile-time unroll would bake in stale constants.
            return None
        cond = stmt.test
        if not (isinstance(cond, ast.Compare) and len(cond.ops) == 1
                and isinstance(cond.ops[0], ast.Gt)
                and isinstance(cond.left, ast.Name)
                and isinstance(cond.comparators[0], ast.Constant)
                and isinstance(cond.comparators[0].value, int)
                and not isinstance(cond.comparators[0].value, bool)):
            return None
        var = cond.left.id
        bound = cond.comparators[0].value
        if var not in self.consts:
            return None
        k0 = self.consts[var]
        body = stmt.body
        if not body:
            return None
        k_assign = None
        for s in body:
            if isinstance(s, ast.Assign):
                if len(s.targets) != 1 or not isinstance(s.targets[0], ast.Name):
                    return None
                if s.targets[0].id == var:
                    if k_assign is not None:
                        return None
                    k_assign = s
            elif isinstance(s, ast.AugAssign):
                if isinstance(s.target, ast.Name) and s.target.id == var:
                    return None
            elif isinstance(s, ast.Expr):
                c = s.value
                if (isinstance(c, ast.Call) and isinstance(c.func, ast.Name)
                        and c.func.id != "print"):
                    return None
            elif isinstance(s, ast.Pass):
                pass
            else:
                return None
        if k_assign is None:
            return None
        rhs = k_assign.value
        if not (isinstance(rhs, ast.BinOp) and isinstance(rhs.op, ast.Sub)
                and isinstance(rhs.left, ast.Name) and rhs.left.id == var):
            return None
        d = self._fold_const(rhs.right)
        if d is None or d <= 0:
            return None
        if k0 <= bound:
            return (var, 0, k0, d)
        iters = (k0 - bound + d - 1) // d
        if iters > 200:
            return None
        return (var, iters, k0 - iters * d, d)

    def _counted_decrement_bound(self, stmt: ast.While):
        """If `while var > bound` has a body that never increases var and drives
        it down to the bound (var = var - c, c>0, possibly via nested
        counted-decrement loops on var), return bound.  Recording leq[var]=bound
        lets a later `while var > bound2` (bound2 >= bound) be folded as dead
        even when the loop body has nested loops that block unrolling."""
        if stmt.orelse:
            return None
        cond = stmt.test
        if not (isinstance(cond, ast.Compare) and len(cond.ops) == 1
                and isinstance(cond.ops[0], ast.Gt)
                and isinstance(cond.left, ast.Name)
                and isinstance(cond.comparators[0], ast.Constant)
                and isinstance(cond.comparators[0].value, int)
                and not isinstance(cond.comparators[0].value, bool)):
            return None
        var = cond.left.id
        bound = cond.comparators[0].value
        if not self._body_no_increase(stmt.body, var):
            return None
        return (var, bound)

    def _body_no_increase(self, body: List[ast.stmt], var: str) -> bool:
        return all(self._stmt_no_increase(s, var) for s in body)

    def _stmt_no_increase(self, s: ast.stmt, var: str) -> bool:
        if isinstance(s, ast.Assign):
            if len(s.targets) != 1:
                return False
            t = s.targets[0]
            if isinstance(t, ast.Name) and t.id == var:
                rhs = s.value
                if (isinstance(rhs, ast.BinOp) and isinstance(rhs.op, ast.Sub)
                        and isinstance(rhs.left, ast.Name) and rhs.left.id == var):
                    c = self._fold_const(rhs.right)
                    return c is not None and c > 0
                return False  # var reassigned to something else: could increase
            return self._expr_no_increase(s.value, var)
        if isinstance(s, ast.AugAssign):
            if isinstance(s.target, ast.Name) and s.target.id == var:
                if isinstance(s.op, ast.Sub):
                    c = self._fold_const(s.value)
                    return c is not None and c > 0
                return False
            return self._expr_no_increase(s.value, var)
        if isinstance(s, ast.While):
            if s.orelse:
                return False
            cond = s.test
            if (isinstance(cond, ast.Compare) and len(cond.ops) == 1
                    and isinstance(cond.ops[0], ast.Gt)
                    and isinstance(cond.left, ast.Name) and cond.left.id == var
                    and isinstance(cond.comparators[0], ast.Constant)
                    and isinstance(cond.comparators[0].value, int)):
                # nested counted-decrement loop on var: recurse
                return self._body_no_increase(s.body, var)
            return False  # unrelated nested loop might touch var
        if isinstance(s, ast.If):
            return (self._body_no_increase(s.body, var)
                    and self._body_no_increase(s.orelse, var))
        if isinstance(s, ast.Expr):
            return self._expr_no_increase(s.value, var)
        if isinstance(s, ast.Pass):
            return True
        return False  # break/continue/etc.: don't claim

    def _expr_no_increase(self, node: ast.AST, var: str) -> bool:
        if isinstance(node, ast.Name):
            return True  # reading var does not increase it
        if isinstance(node, (ast.Constant, ast.List, ast.Tuple, ast.Set, ast.Dict,
                             ast.ListComp, ast.GeneratorExp, ast.Lambda, ast.IfExp)):
            return True
        if isinstance(node, ast.BinOp):
            return (self._expr_no_increase(node.left, var)
                    and self._expr_no_increase(node.right, var))
        if isinstance(node, ast.UnaryOp):
            return self._expr_no_increase(node.operand, var)
        if isinstance(node, ast.BoolOp):
            return all(self._expr_no_increase(v, var) for v in node.values)
        if isinstance(node, ast.Compare):
            return all(self._expr_no_increase(c, var) for c in [node.left] + node.comparators)
        if isinstance(node, ast.Subscript):
            return (self._expr_no_increase(node.value, var)
                    and self._expr_no_increase(node.slice, var))
        if isinstance(node, ast.Call):
            return False  # call could have side effects touching globals
        return False

    def _invalidate_leq(self, name: str) -> None:
        self.leq.pop(name, None)

    def _emit_stmt(self, stmt: ast.stmt, indent: int) -> List[str]:
        pad = "  " * indent
        if isinstance(stmt, ast.Assign):
            if len(stmt.targets) != 1:
                _fail(stmt, "tuple/multiple assignment targets are not supported")
            return self._emit_assign(stmt.targets[0], stmt.value, indent)
        if isinstance(stmt, ast.AnnAssign):
            if stmt.value is None:
                return []
            return self._emit_assign(stmt.target, stmt.value, indent)
        if isinstance(stmt, ast.AugAssign):
            if not isinstance(stmt.target, ast.Name):
                _fail(stmt, "augmented assignment to a list element is not supported")
            op = stmt.op
            if isinstance(op, ast.Add):
                expr = f"{stmt.target.id} + {self._expr(stmt.value)}"
            elif isinstance(op, ast.Sub):
                expr = f"{stmt.target.id} - {self._expr(stmt.value)}"
            elif isinstance(op, ast.Mult):
                expr = f"{stmt.target.id} * {self._expr(stmt.value)}"
            elif isinstance(op, ast.FloorDiv):
                expr = f"p2s_pdiv({stmt.target.id}, {self._expr(stmt.value)})"
            elif isinstance(op, ast.Mod):
                expr = f"p2s_pmod({stmt.target.id}, {self._expr(stmt.value)})"
            else:
                _fail(stmt, f"augmented assignment operator {type(op).__name__} is not supported")
            return [f"{pad}{stmt.target.id} = {expr}"]
        if isinstance(stmt, ast.If):
            const = self._fold_const(stmt.test)
            if const is not None and const == 0:
                # Dead branch: Python never runs it, so do not emit it (emitting
                # it would let the SVL compiler reject unreachable code).
                if stmt.orelse:
                    # The else arm always runs; keep the constants it establishes
                    # so later code can still fold on them.
                    return self._emit_stmts(stmt.orelse, indent, self.current_list_state)
                return [f"{pad}// dead branch (condition is 0)"]
            if const is not None:
                # Taken branch only: keep the constants it establishes (the
                # parent skips the rebinding prune for constant-folded ifs).
                return self._emit_stmts(stmt.body, indent, self.current_list_state)
            lines = [f"{pad}if {self._bool_expr(stmt.test)} then {{"]
            before = self.current_list_state
            saved_consts = self.consts
            lines.extend(self._emit_stmts(stmt.body, indent + 1, before))
            if stmt.orelse:
                # The else branch must see the constants from before the if,
                # never the ones the then branch happened to establish.
                self.consts = saved_consts
                lines.append(f"{pad}}} else {{")
                lines.extend(self._emit_stmts(stmt.orelse, indent + 1, before))
                lines.append(f"{pad}}}")
            else:
                lines.append(f"{pad}}}")
            self.consts = saved_consts
            return lines
        if isinstance(stmt, ast.While):
            if stmt.orelse:
                _fail(stmt, "while/for else clauses are not supported")
            td = stmt.test
            if (isinstance(td, ast.Compare) and len(td.ops) == 1
                    and isinstance(td.ops[0], ast.Gt)
                    and isinstance(td.left, ast.Name)
                    and isinstance(td.comparators[0], ast.Constant)
                    and isinstance(td.comparators[0].value, int)
                    and not isinstance(td.comparators[0].value, bool)):
                # Exit bound recorded by a preceding counted-decrement loop:
                # if var <= bound and the guard is var > bound2 with bound <=
                # bound2, the guard is false and the loop never runs.
                b = self.leq.get(td.left.id)
                if b is not None and b <= td.comparators[0].value:
                    return [f"{pad}// loop folded: condition false on entry"]
            if self._fold_const(stmt.test) == 0:
                # Dead loop: Python never enters it, so do not emit it (emitting
                # it would let the SVL compiler reject unreachable code).
                return [f"{pad}// loop folded: condition false on entry"]
            lines = [f"{pad}while {self._bool_expr(stmt.test)} {{"]
            lines.extend(self._emit_loop_body(stmt.body, indent + 1))
            lines.append(f"{pad}}}")
            return lines
        if isinstance(stmt, ast.For):
            return self._emit_for(stmt, indent)
        if isinstance(stmt, ast.Return):
            if stmt.value is None:
                return [f"{pad}return"]
            value = self._int_expr(stmt.value) if self.current_ret == "int" else self._expr(stmt.value)
            return [f"{pad}return {value}"]
        if isinstance(stmt, ast.Pass):
            return [f"{pad}// pass"]
        if isinstance(stmt, ast.Expr):
            call = stmt.value
            if not (isinstance(call, ast.Call) and isinstance(call.func, ast.Name) and call.func.id == "print"):
                _fail(stmt, "only print(...) expression statements are supported")
            return self._emit_print(call, indent)
        if isinstance(stmt, (ast.Break, ast.Continue)):
            _fail(stmt, "break/continue are not supported")
        _fail(stmt, f"{type(stmt).__name__} statements are not supported")


    def _emit_assign(self, target: ast.AST, value: ast.AST, indent: int) -> List[str]:
        pad = "  " * indent
        value_s = self._expr(value)
        if self._is_boolish(value, self.current_env, {}, set()):
            if not (isinstance(value, ast.Name) and value.id in self.bool_only):
                value_s = f"(0 + {value_s})"
        if isinstance(target, ast.Name):
            return [f"{pad}{target.id} = {value_s}"]
        if isinstance(target, ast.Subscript):
            base = target.value
            if not isinstance(base, ast.Name):
                _fail(target, "list subscripts must target a list variable")
            idx_node = target.slice
            k = self._index_const(idx_node)
            helper_needed = isinstance(idx_node, ast.Name) or (k is not None and k < 0)
            if self._is_bool_list(base.id):
                # Bool list: direct indexing (original behavior; bool negative
                # indexing is unsupported upstream and the int helper would
                # return int and break bool typing / clobber bool tracking).
                return [f"{pad}{base.id}[{self._int_expr(idx_node)}] = {value_s}"]
            is_int_list = self.current_env.get(base.id) == "[int]"
            if is_int_list and helper_needed:
                return [f"p2s_lset({base.id}, {self._int_expr(idx_node)}, {value_s})"]
            if k is not None and k >= 0:
                return [f"{pad}{base.id}[{k}] = {value_s}"]
            return [f"{pad}{base.id}[{self._int_expr(idx_node)}] = {value_s}"]
        _fail(target, "unsupported assignment target")


    def _emit_for(self, stmt: ast.For, indent: int) -> List[str]:
        pad = "  " * indent
        call = stmt.iter
        assert isinstance(call, ast.Call) and isinstance(call.func, ast.Name) and call.func.id == "range"
        if len(call.args) == 1:
            start, stop, step = "0", self._expr(call.args[0]), "1"
        elif len(call.args) == 2:
            start, stop, step = self._expr(call.args[0]), self._expr(call.args[1]), "1"
        else:
            start, stop, step = (self._expr(a) for a in call.args)
        self._for_id += 1
        uid = self._for_id
        start_v, stop_v, step_v, i_v = f"p2s{uid}_start", f"p2s{uid}_stop", f"p2s{uid}_step", f"p2s{uid}_i"
        target = stmt.target.id
        # An empty range never runs: emit nothing (the target keeps its value,
        # exactly as in Python) instead of emitting a loop whose body may contain
        # operations the SVL compiler rejects as statically impossible.
        range_args = list(call.args)
        if len(range_args) == 1:
            rv = [0, self._fold_const(range_args[0]), 1]
        elif len(range_args) == 2:
            rv = [self._fold_const(range_args[0]), self._fold_const(range_args[1]), 1]
        else:
            rv = [self._fold_const(a) for a in range_args]
        if all(v is not None for v in rv) and len(range(*rv)) == 0:
            return [f"{pad}// empty range (no iterations)"]
        # Constant-range loop whose body never rebinds the target: run the loop
        # on the target itself and restore the final value afterwards.  This
        # avoids a private-counter copy that the SVL verifier mishandles when
        # the target is later used in floor division/modulo.
        if (all(v is not None for v in rv)
                and target not in self._bound_names(list(stmt.body) + list(stmt.orelse))
                and not self._body_has_scopes(stmt.body)):
            r0, r1, r2 = rv
            r = list(range(r0, r1, r2))
            if r:
                lines = [f"{pad}{target} = {r0}"]
                if r2 > 0:
                    lines.append(f"{pad}while {target} < {r1} {{")
                else:
                    lines.append(f"{pad}while {target} > {r1} {{")
                # The target takes a new value every iteration, so never fold
                # on its value inside the body (a stale constant would prune
                # live branches).
                self.consts.pop(target, None)
                lines.extend(self._emit_loop_body(stmt.body, indent + 1))
                lines.append(f"{pad}{target} = {target} + {r2}")
                lines.append(f"{pad}}}")
                lines.append(f"{pad}{target} = {r[-1]}")
                self.consts[target] = r[-1]
                return lines
        # The loop counter is private; the user-visible target is assigned the
        # counter value at the top of every iteration so that (a) body writes to
        # the target persist and (b) the target holds the last value after the
        # loop, as in Python.  Renaming the target would hide those writes.
        body = stmt.body
        lines = [
            f"{pad}let {start_v}: int = {start}",
            f"{pad}let {stop_v}: int = {stop}",
            f"{pad}let {step_v}: int = {step}",
            f"{pad}let {i_v}: int = {start_v}",
            f"{pad}while (({step_v} > 0) * ({i_v} < {stop_v}) + ({step_v} < 0) * ({i_v} > {stop_v})) != 0 {{",
            f"{pad}  {target} = {i_v}",
        ]
        lines.extend(self._emit_loop_body(body, indent + 1))
        lines.append(f"{pad}  {i_v} = {i_v} + {step_v}")
        lines.append(f"{pad}}}")
        return lines

    @staticmethod


    def _rewrite_name(stmt: ast.stmt, old: str, new: str) -> ast.stmt:
        class Sub(ast.NodeTransformer):
            def visit_Name(self, node: ast.Name) -> ast.Name:
                if node.id == old:
                    node.id = new
                return node

        return Sub().visit(stmt)


    def _emit_print(self, call: ast.Call, indent: int) -> List[str]:
        pad = "  " * indent
        kwargs = {kw.arg: kw.value for kw in call.keywords}
        if any(k not in ("sep", "end") for k in kwargs):
            _fail(call, "print() only supports sep and end string arguments")
        sep = self._string_literal(kwargs["sep"], "sep") if "sep" in kwargs else " "
        end = self._string_literal(kwargs["end"], "end") if "end" in kwargs else "\n"

        args = call.args
        lines: List[str] = []
        if not args:
            lines.append(f"{pad}print({py_str_to_svl(end)})")
            return lines
        for i, arg in enumerate(args):
            if i > 0:
                lines.append(f"{pad}print({py_str_to_svl(sep)})")
            lines.extend(self._emit_print_arg(arg, indent))
        lines.append(f"{pad}print({py_str_to_svl(end)})")
        return lines


    def _kind_of_env(self, node: ast.AST) -> str:
        return self._kind_of(node, self.current_env, {}, set())


    def _emit_print_arg(self, arg: ast.AST, indent: int) -> List[str]:
        pad = "  " * indent
        if isinstance(arg, ast.Constant) and isinstance(arg.value, str):
            return [f"{pad}print({py_str_to_svl(arg.value)})"]
        if isinstance(arg, ast.Constant) and isinstance(arg.value, bool):
            word = "True" if arg.value else "False"
            return [f"{pad}print({py_str_to_svl(word)})"]
        if self._is_boolish(arg, self.current_env, {}, set()):
            expr = self._bool_expr(arg)
            return [
                f"{pad}if ({expr}) then {{",
                f"{pad}  print(\"True\")",
                f"{pad}}} else {{",
                f"{pad}  print(\"False\")",
                f"{pad}}}",
            ]
        if self._kind_of_env(arg) == "[int]":
            _fail(arg, "print() of a list is not supported")
        return [f"{pad}print_int({self._expr(arg)})"]


    def _string_literal(self, node: ast.AST, what: str) -> str:
        if not (isinstance(node, ast.Constant) and isinstance(node.value, str)):
            _fail(node, f"print() {what} must be a string literal")
        return node.value

    # ------------------------------------------------------------------ expressions


    def _expr(self, node: ast.AST) -> str:
        if isinstance(node, ast.Constant):
            if isinstance(node.value, bool):
                return "1" if node.value else "0"
            if _is_int_const(node):
                value = node.value
                return str(value) if value >= 0 else f"(0 - {abs(value)})"
            _fail(node, "string/None values are not supported (only print() arguments can be strings)")
        if isinstance(node, ast.Name):
            if node.id in self.funcs:
                _fail(node, f"function {node.id!r} used as a value")
            # bool-only names are stored as int 0/1; contexts that need a
            # boolean value call _bool_expr, which re-coerces them.
            return node.id
        if isinstance(node, ast.List):
            return self._list_literal(node)
        if isinstance(node, ast.UnaryOp):
            if isinstance(node.op, ast.USub):
                return f"(0 - {self._int_expr(node.operand)})"
            if isinstance(node.op, ast.UAdd):
                return self._int_expr(node.operand)
            if isinstance(node.op, ast.Not):
                return f"({self._bool_expr(node.operand)} == 0)"
            _fail(node, f"unary operator {type(node.op).__name__} is not supported")
        if isinstance(node, ast.BinOp):
            return self._binop(node)
        if isinstance(node, ast.BoolOp):
            joiner = "&&" if isinstance(node.op, ast.And) else "||"
            if not all(self._is_boolish(v, self.current_env, {}, set()) for v in node.values):
                _fail(node, "and/or require boolean operands")
            return "(" + joiner.join(self._bool_expr(v) for v in node.values) + ")"
        if isinstance(node, ast.Compare):
            return self._compare(node)
        if isinstance(node, ast.IfExp):
            _fail(node, "conditional expressions are not supported")
        if isinstance(node, ast.Call):
            return self._call(node)
        if isinstance(node, ast.Subscript):
            base = node.value
            if not isinstance(base, ast.Name) or base.id not in self.current_env:
                _fail(node, "subscripts must target a list variable")
            if self.current_env[base.id] != "[int]":
                _fail(node, f"{base.id!r} is not a list")
            idx_node = node.slice
            k = self._index_const(idx_node)
            helper_needed = isinstance(idx_node, ast.Name) or (k is not None and k < 0)
            if self._is_bool_list(base.id):
                # Bool list: direct indexing (original behavior).  Bool negative
                # indexing is unsupported upstream (verifier rejects constant
                # negative); the int helper would return int and break bool typing.
                return f"{base.id}[{self._int_expr(idx_node)}]"
            if self.current_env[base.id] != "[int]":
                _fail(node, f"{base.id!r} is not a list")
            if k is not None and k >= 0:
                return f"{base.id}[{k}]"
            if helper_needed:
                # Negative or runtime int index: normalize via helper (Python
                # negative indexing; avoids an out-of-bounds trap on -1).
                return f"p2s_lget({base.id}, {self._int_expr(idx_node)})"
            return f"{base.id}[{self._int_expr(idx_node)}]"
        if isinstance(node, ast.Attribute):
            _fail(node, "attribute access is not supported")
        if isinstance(node, ast.NamedExpr):
            _fail(node, "walrus expressions are not supported")
        if isinstance(node, ast.Starred):
            _fail(node, "starred expressions are not supported")
        _fail(node, f"unsupported expression {type(node).__name__}")


    def _binop(self, node: ast.BinOp) -> str:
        left = self._int_expr(node.left)
        right = self._int_expr(node.right)
        if isinstance(node.op, ast.Add):
            return f"({left} + {right})"
        if isinstance(node.op, ast.Sub):
            return f"({left} - {right})"
        if isinstance(node.op, ast.Mult):
            if isinstance(node.left, ast.List):
                count = self._int_count(node.right)
                if count is not None:
                    return self._list_repeat(node.left, count)
                _fail(node, "list repetition requires a constant count")
            return f"({left} * {right})"
        if isinstance(node.op, ast.FloorDiv):
            return f"p2s_pdiv({left}, {right})"
        if isinstance(node.op, ast.Mod):
            return f"p2s_pmod({left}, {right})"
        if isinstance(node.op, ast.Pow):
            return f"p2s_pow({left}, {right})"
        if isinstance(node.op, ast.Div):
            _fail(node, "true division / produces floats and is not supported; use // for integers")
        _fail(node, f"binary operator {type(node.op).__name__} is not supported")


    def _compare(self, node: ast.Compare) -> str:
        symbols = {
            ast.Lt: "<", ast.LtE: "<=", ast.Gt: ">", ast.GtE: ">=",
            ast.Eq: "==", ast.NotEq: "!=",
        }
        values = [self._expr(node.left)] + [self._expr(c) for c in node.comparators]
        parts = []
        for op, left, right in zip(node.ops, values, values[1:]):
            if not isinstance(op, tuple(symbols)):
                _fail(node, "identity/ membership comparisons are not supported")
            parts.append(f"({left} {symbols[type(op)]} {right})")
        if len(parts) == 1:
            return parts[0]
        # Chained comparisons are conjunctions of adjacent comparisons.
        return " && ".join(parts)


    def _is_boolish(self, node: ast.AST, env: Dict[str, str], values: Dict[str, ast.AST],
                    loop_targets: set) -> bool:
        if isinstance(node, ast.Constant):
            return isinstance(node.value, bool)
        if isinstance(node, ast.Name):
            return node.id in self.bool_only
        if isinstance(node, ast.Subscript) and isinstance(node.value, ast.Name):
            base = node.value.id
            if base in self.current_elem_kinds:
                k = self._const_index(node.slice)
                if k is not None:
                    return self.current_elem_kinds[base].get(k, "int") == "bool"
            return base in self.current_bool_lists
        if isinstance(node, ast.Call):
            fn = node.func
            if isinstance(fn, ast.Name) and fn.id in self.funcs:
                return self.funcs[fn.id].ret_bool
            return False
        if isinstance(node, ast.Compare):
            return True
        if isinstance(node, ast.BoolOp):
            return all(self._is_boolish(v, env, values, loop_targets) for v in node.values)
        if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.Not):
            return self._is_boolish(node.operand, env, values, loop_targets)
        return False


    def _list_literal(self, node: ast.List) -> str:
        if any(isinstance(elt, ast.Starred) for elt in node.elts):
            _fail(node, "starred list elements are not supported")
        return "[" + ", ".join(self._int_expr(elt) for elt in node.elts) + "]"


    def _list_repeat(self, node: ast.List, count: int) -> str:
        if count < 0:
            _fail(node, "negative list repetition is not supported")
        if count == 0:
            return "zeros(0)"
        if len(node.elts) * count > 100000:
            _fail(node, "list repetition too large")
        repeated = node.elts * count
        return "[" + ", ".join(self._int_expr(elt) for elt in repeated) + "]"


    def _call(self, node: ast.Call) -> str:
        fn = node.func
        if not isinstance(fn, ast.Name):
            _fail(node, "only simple function calls are supported")
        if fn.id == "print":
            _fail(node, "print() is only valid as a statement")
        if fn.id == "len":
            if len(node.args) != 1 or node.keywords:
                _fail(node, "len() takes exactly one argument")
            if self._kind_of_env(node.args[0]) != "[int]":
                _fail(node, "len() only works on lists")
            return f"len({self._expr(node.args[0])})"
        if fn.id == "abs":
            if len(node.args) != 1 or node.keywords:
                _fail(node, "abs() takes exactly one argument")
            return f"p2s_abs({self._int_expr(node.args[0])})"
        if fn.id in ("min", "max"):
            if len(node.args) != 2 or node.keywords:
                _fail(node, f"{fn.id}() takes exactly two arguments")
            return f"p2s_{fn.id}2({self._int_expr(node.args[0])}, {self._int_expr(node.args[1])})"
        if fn.id == "range":
            _fail(node, "range() is only valid in a for statement")
        if fn.id in self.funcs:
            expected = len(self.funcs[fn.id].params)
            if len(node.args) != expected or node.keywords:
                _fail(node, f"{fn.id}() expects {expected} arguments")
            callee = self.funcs[fn.id]
            parts = []
            for index, arg in enumerate(node.args):
                part = self._expr(arg)
                param_kind = callee.env.get(callee.params[index])
                if param_kind == "int" and self._is_boolish(arg, self.current_env, {}, set()):
                    part = f"(0 + {part})"
                parts.append(part)
            return f"{fn.id}({', '.join(parts)})"
        _fail(node, f"unknown function or builtin {fn.id!r}")


    def _int_count(self, node: ast.AST) -> Optional[int]:
        if isinstance(node, ast.Constant) and isinstance(node.value, bool):
            return int(node.value)
        if isinstance(node, ast.Constant) and type(node.value) is int:
            return node.value
        if isinstance(node, ast.Name) and node.id in self.consts:
            return self.consts[node.id]
        return None


    def _repetition_elts(self, node: ast.AST) -> Optional[list]:
        """Element list of a list literal, including a constant-count repetition."""
        if isinstance(node, ast.List):
            return node.elts
        if (isinstance(node, ast.BinOp) and isinstance(node.op, ast.Mult)
                and isinstance(node.left, ast.List)):
            n = self._int_count(node.right)
            if n is None:
                return None
            if n <= 0:
                return []
            return node.left.elts * n
        return None


    def _rhs_list_kind(self, node: ast.AST, state: Dict[str, str]) -> Optional[str]:
        """Kind of a RHS that produces a list: bool/int/mixed, or None if not a list."""
        elts = self._repetition_elts(node)
        if elts is not None:
            old = self.current_bool_lists
            self.current_bool_lists = {n for n, k in state.items() if k == "bool"}
            try:
                flags = [self._is_boolish(elt, {}, {}, set()) for elt in elts]
            finally:
                self.current_bool_lists = old
            if all(flags):
                return "bool"
            if not any(flags):
                return "int"
            return "mixed"
        if isinstance(node, ast.Name):
            return state.get(node.id)
        if isinstance(node, ast.Call):
            fn = node.func
            if isinstance(fn, ast.Name) and fn.id in self.funcs and self.funcs[fn.id].ret == "[int]":
                return "mixed"
        return None


    def _rhs_boolish(self, node: ast.AST, state: Dict[str, str],
                     elem_kinds: Optional[Dict[str, Dict[int, str]]] = None) -> bool:
        old_bool, old_e = self.current_bool_lists, self.current_elem_kinds
        self.current_bool_lists = {n for n, k in state.items() if k == "bool"}
        self.current_elem_kinds = dict(elem_kinds or {})
        try:
            return self._is_boolish(node, {}, {}, set())
        finally:
            self.current_bool_lists, self.current_elem_kinds = old_bool, old_e


    def _merge_list_states(self, a: Dict[str, str], b: Dict[str, str]) -> Dict[str, str]:
        out: Dict[str, str] = {}
        for name in set(a) | set(b):
            ka, kb = a.get(name), b.get(name)
            if ka is None or kb is None:
                # A list on one path and a non-list (or unbound) on the other.
                if ka is not None or kb is not None:
                    out[name] = "mixed"
            elif ka == kb:
                out[name] = ka
            else:
                out[name] = "mixed"
        return out


    def _merge_elem_kinds(self, a: Dict[str, Dict[int, str]],
                         b: Dict[str, Dict[int, str]]) -> Dict[str, Dict[int, str]]:
        """Intersect per-element kinds: keep an element only when both paths agree."""
        out: Dict[str, Dict[int, str]] = {}
        for name in set(a) & set(b):
            ea, eb = a[name], b[name]
            out[name] = {i: k for i, k in ea.items() if eb.get(i) == k}
        return out


    def _literal_elem_kinds(self, node: ast.AST, state: Dict[str, str]) -> Dict[int, str]:
        """Per-element bool/int kinds of a list literal (or repetition) ({} when not one)."""
        elts = self._repetition_elts(node)
        if elts is None:
            return {}
        old_bool, old_e = self.current_bool_lists, self.current_elem_kinds
        self.current_bool_lists = {n for n, k in state.items() if k == "bool"}
        self.current_elem_kinds = {}
        try:
            return {i: ("bool" if self._is_boolish(elt, {}, {}, set()) else "int")
                    for i, elt in enumerate(elts)}
        finally:
            self.current_bool_lists, self.current_elem_kinds = old_bool, old_e

    @staticmethod


    def _const_index(node: ast.AST) -> Optional[int]:
        if isinstance(node, ast.Constant) and isinstance(node.value, int) \
                and not isinstance(node.value, bool):
            return node.value
        return None

    def _index_const(self, idx_node: ast.AST) -> Optional[int]:
        """Resolve a subscript index to a constant int (handles unary minus and
        constant arithmetic, e.g. -1 or len(xs)-1 when known)."""
        k = self._const_index(idx_node)
        if k is None:
            k = self._fold_const(idx_node)
        return k

    def _is_bool_list(self, name: str) -> bool:
        """True when `name` is a bool list (bool lists are [int] 0/1 in SVL but
        tracked as bool here; they keep direct indexing so bool typing holds)."""
        if name in self.current_bool_lists:
            return True
        emap = self.current_elem_kinds.get(name)
        if emap and emap and all(k == "bool" for k in emap.values()):
            return True
        return False


    def _list_state_after_body(self, stmts: List[ast.stmt],
                              state: Dict[str, str],
                              elem_kinds: Optional[Dict[str, Dict[int, str]]] = None
                              ) -> Tuple[Dict[str, str], Dict[str, Dict[int, str]]]:
        out = dict(state)
        out_e = {} if elem_kinds is None else {n: dict(e) for n, e in elem_kinds.items()}
        for stmt in stmts:
            out, out_e = self._list_state_after_stmt(stmt, out, out_e)
        return out, out_e


    def _list_state_after_stmt(self, stmt: ast.stmt,
                              state: Dict[str, str],
                              elem_kinds: Optional[Dict[str, Dict[int, str]]] = None
                              ) -> Tuple[Dict[str, str], Dict[str, Dict[int, str]]]:
        self._record_const(stmt)
        # A rebound name no longer has a valid exit bound (drop leq entry).
        if isinstance(stmt, ast.Assign) and len(stmt.targets) == 1 and isinstance(stmt.targets[0], ast.Name):
            self._invalidate_leq(stmt.targets[0].id)
        elif isinstance(stmt, ast.AnnAssign) and isinstance(stmt.target, ast.Name) and stmt.value is not None:
            self._invalidate_leq(stmt.target.id)
        elif isinstance(stmt, ast.AugAssign) and isinstance(stmt.target, ast.Name):
            self._invalidate_leq(stmt.target.id)
        out = dict(state)
        out_e = {} if elem_kinds is None else dict(elem_kinds)
        if isinstance(stmt, ast.Assign):
            if len(stmt.targets) != 1:
                return out, out_e
            target = stmt.targets[0]
            if isinstance(target, ast.Name):
                kind = self._rhs_list_kind(stmt.value, out)
                if kind is None:
                    out.pop(target.id, None)
                    out_e.pop(target.id, None)
                else:
                    out[target.id] = kind
                    if isinstance(stmt.value, ast.Name) and stmt.value.id in out_e:
                        # b = a aliases the same list object, so element kinds are shared.
                        out_e[target.id] = out_e[stmt.value.id]
                    else:
                        out_e[target.id] = self._literal_elem_kinds(stmt.value, out)
            elif isinstance(target, ast.Subscript) and isinstance(target.value, ast.Name):
                base = target.value.id
                old = out.get(base)
                k = self._const_index(target.slice)
                if k is None:
                    if old == "bool":
                        out[base] = "mixed"
                        out_e.pop(base, None)
                    return out, out_e
                if old is None:
                    out[base] = "mixed"
                    out_e[base] = {k: "bool" if self._rhs_boolish(stmt.value, out, out_e) else "int"}
                    return out, out_e
                # Mutate the shared map in place: b and c may alias the same list object,
                # so a write through one name must be visible through the other.
                emap = out_e.get(base)
                if emap is None:
                    emap = {}
                    out_e[base] = emap
                if self._rhs_boolish(stmt.value, out, out_e):
                    emap[k] = "bool"
                else:
                    emap[k] = "int"
                    if old == "bool":
                        out[base] = "mixed"
                out_e[base] = emap
        elif isinstance(stmt, ast.AnnAssign) and stmt.value is not None:
            target = stmt.target
            if isinstance(target, ast.Name):
                kind = self._rhs_list_kind(stmt.value, out)
                if kind is None:
                    out.pop(target.id, None)
                    out_e.pop(target.id, None)
                else:
                    out[target.id] = kind
                    if isinstance(stmt.value, ast.Name) and stmt.value.id in out_e:
                        out_e[target.id] = out_e[stmt.value.id]
                    else:
                        out_e[target.id] = self._literal_elem_kinds(stmt.value, out)
            elif isinstance(target, ast.Subscript) and isinstance(target.value, ast.Name):
                base = target.value.id
                old = out.get(base)
                k = self._const_index(target.slice)
                if k is None:
                    if old == "bool":
                        out[base] = "mixed"
                        out_e.pop(base, None)
                    return out, out_e
                if old is None:
                    out[base] = "mixed"
                    out_e[base] = {k: "bool" if self._rhs_boolish(stmt.value, out, out_e) else "int"}
                    return out, out_e
                # Mutate the shared map in place: b and c may alias the same list object,
                # so a write through one name must be visible through the other.
                emap = out_e.get(base)
                if emap is None:
                    emap = {}
                    out_e[base] = emap
                if self._rhs_boolish(stmt.value, out, out_e):
                    emap[k] = "bool"
                else:
                    emap[k] = "int"
                    if old == "bool":
                        out[base] = "mixed"
                out_e[base] = emap
        elif isinstance(stmt, ast.AugAssign) and isinstance(stmt.target, ast.Name):
            # Augmented assignment makes the target an int (or unsupported),
            # so it can no longer be a bool list.
            out.pop(stmt.target.id, None)
            out_e.pop(stmt.target.id, None)
        elif isinstance(stmt, ast.If):
            then_state, then_e = self._list_state_after_body(stmt.body, out, out_e)
            else_state, else_e = (self._list_state_after_body(stmt.orelse, out, out_e)
                                 if stmt.orelse else
                                 (dict(out), {n: dict(e) for n, e in out_e.items()}))
            out = self._merge_list_states(then_state, else_state)
            out_e = self._merge_elem_kinds(then_e, else_e)
        elif isinstance(stmt, ast.While):
            body_state, body_e = self._list_state_after_body(stmt.body, out, out_e)
            out = self._merge_list_states(out, body_state)
            out_e = self._merge_elem_kinds(out_e, body_e)
        elif isinstance(stmt, ast.For):
            loop_state = dict(out)
            loop_state.pop(stmt.target.id, None)
            body_state, body_e = self._list_state_after_body(stmt.body, loop_state, out_e)
            out = self._merge_list_states(out, body_state)
            out_e = self._merge_elem_kinds(out_e, body_e)
        elif isinstance(stmt, ast.Expr) and isinstance(stmt.value, ast.Call):
            call = stmt.value
            fn = call.func
            if isinstance(fn, ast.Name) and fn.id in self.funcs:
                # A user function may mutate list arguments in place.
                for arg in call.args:
                    if isinstance(arg, ast.Name) and arg.id in out:
                        out[arg.id] = "mixed"
                        out_e.pop(arg.id, None)
        return out, out_e


    def _bool_expr(self, node: ast.AST) -> str:
        """Expression with boolean type (coerces int/bool-only names to 0/1)."""
        if isinstance(node, ast.List):
            _fail(node, "list truthiness in a boolean context is not supported")
        if isinstance(node, ast.Name):
            if self.current_env.get(node.id) == "[int]":
                _fail(node, f"{node.id!r} is a list; list truthiness is not supported")
            return f"({node.id} != 0)"
        if isinstance(node, ast.BoolOp):
            joiner = "&&" if isinstance(node.op, ast.And) else "||"
            return "(" + joiner.join(self._bool_expr(v) for v in node.values) + ")"
        if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.Not):
            return f"({self._bool_expr(node.operand)} == 0)"
        if isinstance(node, ast.Compare):
            return self._compare(node)
        # Any other expression is int-valued in this subset; truthiness is
        # nonzero, so coerce it the same way Python would.
        return f"({self._expr(node)} != 0)"


    def _int_expr(self, node: ast.AST) -> str:
        """Expression typed int; bool-valued subexpressions are coerced to 0/1."""
        expr = self._expr(node)
        if self._is_boolish(node, self.current_env, {}, set()):
            # `0 + bool` is int in SVL, while `bool != 0` is still bool.
            return f"(0 + {expr})"
        return expr


    def _const_scalar(self, node: ast.AST) -> Optional[int]:
        if isinstance(node, ast.Constant) and type(node.value) is int:
            return node.value
        if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.USub, ast.UAdd)):
            v = self._const_scalar(node.operand)
            if v is None:
                return None
            return -v if isinstance(node.op, ast.USub) else v
        if isinstance(node, ast.BinOp) and isinstance(node.op, _CONST_BINOPS):
            l = self._const_scalar(node.left)
            r = self._const_scalar(node.right)
            if l is None or r is None:
                return None
            try:
                if isinstance(node.op, ast.Add):
                    return l + r
                if isinstance(node.op, ast.Sub):
                    return l - r
                if isinstance(node.op, ast.Mult):
                    return l * r
                if isinstance(node.op, ast.FloorDiv):
                    return l // r
                if isinstance(node.op, ast.Mod):
                    return l % r
                if isinstance(node.op, ast.Pow):
                    if r < 0 or abs(r) > 64:
                        return None
                    return l ** r
            except ZeroDivisionError:
                return None
        return None

    def _const_list_elems(self, node: ast.AST) -> Optional[List[int]]:
        if not isinstance(node, ast.List):
            return None
        elems: List[int] = []
        for elt in node.elts:
            v = self._const_scalar(elt)
            if v is None:
                return None
            elems.append(v)
        return elems

    def _subscript_base(self, target: ast.AST) -> Optional[str]:
        if not isinstance(target, ast.Subscript):
            return None
        node = target
        while isinstance(node, ast.Subscript):
            if not isinstance(node.value, ast.Name):
                return None
            node = node.value
        return node.id if isinstance(node, ast.Name) else None

    def _compute_list_values(self, stmts: List[ast.stmt]) -> Dict[str, List[int]]:
        """Values of list variables that are never mutated anywhere in the body.

        Such a list is a stable constant array, so constant-index reads can be
        folded.  Any subscript assignment, method call, aliasing assignment, or
        call passing the name invalidates it (conservative but sound).
        """
        vals: Dict[str, List[int]] = {}
        mutated: set = set()

        def note_mutation(name: str) -> None:
            mutated.add(name)

        def walk(stmts: List[ast.stmt]) -> None:
            for stmt in stmts:
                if isinstance(stmt, ast.Assign):
                    for t in stmt.targets:
                        base = self._subscript_base(t)
                        if base is not None:
                            note_mutation(base)
                    if len(stmt.targets) == 1 and isinstance(stmt.targets[0], ast.Name):
                        tgt = stmt.targets[0].id
                        if isinstance(stmt.value, ast.Name) and stmt.value.id in vals:
                            # Aliasing: the source could be mutated through this
                            # name, so treat it as mutable.
                            note_mutation(stmt.value.id)
                            vals.pop(tgt, None)
                        else:
                            elems = self._const_list_elems(stmt.value)
                            if elems is not None:
                                vals[tgt] = elems
                            else:
                                vals.pop(tgt, None)
                elif isinstance(stmt, ast.AugAssign):
                    base = self._subscript_base(stmt.target)
                    if base is not None:
                        note_mutation(base)
                    if isinstance(stmt.target, ast.Name):
                        vals.pop(stmt.target.id, None)
                elif isinstance(stmt, ast.Expr) and isinstance(stmt.value, ast.Call):
                    call = stmt.value
                    callee = call.func
                    if isinstance(callee, ast.Attribute) and isinstance(callee.value, ast.Name):
                        note_mutation(callee.value.id)
                    for arg in list(call.args) + [kw.value for kw in call.keywords]:
                        if isinstance(arg, ast.Name) and arg.id in vals:
                            note_mutation(arg.id)
                elif isinstance(stmt, ast.If):
                    walk(stmt.body); walk(stmt.orelse)
                elif isinstance(stmt, ast.For):
                    walk(stmt.body); walk(stmt.orelse)
                elif isinstance(stmt, ast.While):
                    walk(stmt.body); walk(stmt.orelse)
                elif isinstance(stmt, ast.Try):
                    walk(stmt.body)
                    for h in stmt.handlers:
                        walk(h.body)
                    walk(stmt.orelse); walk(stmt.finalbody)
                elif isinstance(stmt, ast.With):
                    walk(stmt.body)
                elif isinstance(stmt, ast.FunctionDef):
                    walk(stmt.body)
        walk(stmts)
        return {k: v for k, v in vals.items() if k not in mutated}

    def _fold_const(self, node: ast.AST) -> Optional[int]:
        """Fold a constant expression, resolving names through self.consts.

        self.consts is only populated by straight-line name assignments and is
        dropped at every branch/loop/call, so folding here is sound: a name in
        the table cannot have been rebound on any path reaching this point.
        Returns None when the value is not a known int (or would divide by zero).
        """
        if isinstance(node, ast.Constant) and isinstance(node.value, bool):
            return int(node.value)
        if isinstance(node, ast.Constant) and type(node.value) is int:
            return node.value
        if isinstance(node, ast.Name) and node.id in self.consts:
            return self.consts[node.id]
        if (isinstance(node, ast.Subscript) and isinstance(node.value, ast.Name)
                and isinstance(node.slice, ast.Constant)
                and type(node.slice.value) is int
                and node.value.id in self.current_list_values):
            elems = self.current_list_values[node.value.id]
            idx = node.slice.value
            if idx < 0:
                idx += len(elems)
            if 0 <= idx < len(elems):
                return elems[idx]
        if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.USub, ast.UAdd)):
            v = self._fold_const(node.operand)
            if v is None:
                return None
            return -v if isinstance(node.op, ast.USub) else v
        if isinstance(node, ast.BinOp) and isinstance(node.op, _CONST_BINOPS):
            l = self._fold_const(node.left)
            r = self._fold_const(node.right)
            if l is None or r is None:
                return None
            try:
                if isinstance(node.op, ast.Add):
                    return l + r
                if isinstance(node.op, ast.Sub):
                    return l - r
                if isinstance(node.op, ast.Mult):
                    return l * r
                if isinstance(node.op, ast.FloorDiv):
                    return l // r
                if isinstance(node.op, ast.Mod):
                    return l % r
                if isinstance(node.op, ast.Pow):
                    if r < 0 or abs(r) > 64:
                        return None
                    return l ** r
            except ZeroDivisionError:
                return None
        if isinstance(node, ast.BoolOp) and isinstance(node.op, (ast.And, ast.Or)):
            vals = [self._fold_const(v) for v in node.values]
            if any(v is None for v in vals):
                return None
            if isinstance(node.op, ast.And):
                return 1 if all(vals) else 0
            return 1 if any(vals) else 0
        if isinstance(node, ast.Compare) and len(node.ops) == 1:
            l = self._fold_const(node.left)
            r = self._fold_const(node.comparators[0])
            if l is None or r is None:
                return None
            op = node.ops[0]
            if isinstance(op, ast.Lt):
                return int(l < r)
            if isinstance(op, ast.LtE):
                return int(l <= r)
            if isinstance(op, ast.Gt):
                return int(l > r)
            if isinstance(op, ast.GtE):
                return int(l >= r)
            if isinstance(op, ast.Eq):
                return int(l == r)
            if isinstance(op, ast.NotEq):
                return int(l != r)
        return None



    def _record_const(self, stmt: ast.stmt) -> None:
        """Track integer constants so `[T] * n` expands when n is known."""
        if isinstance(stmt, ast.Assign):
            if len(stmt.targets) != 1:
                return
            target, value = stmt.targets[0], stmt.value
        elif isinstance(stmt, ast.AnnAssign) and stmt.value is not None:
            target, value = stmt.target, stmt.value
        else:
            return
        if not isinstance(target, ast.Name):
            return
        if isinstance(value, ast.Call):
            fn = value.func
            if not (isinstance(fn, ast.Name) and fn.id in ("len", "abs", "min", "max", "int", "list")):
                # Arbitrary code may rebind any global the call can reach.
                self.consts = {}
                return
            # A pure builtin cannot rebind a tracked constant; the target's own
            # value simply isn't a known int constant, so drop just that entry.
            folded = None
        else:
            folded = self._fold_const(value)
        if folded is not None:
            self.consts[target.id] = folded
        else:
            self.consts.pop(target.id, None)



def convert_source(source: str, label: str = "<program>") -> str:
    return Converter(source, label).convert()


def convert_file(path: str) -> str:
    with open(path, encoding="utf-8") as handle:
        return convert_source(handle.read(), label=path)


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Convert a subset of Python to SVL")
    parser.add_argument("program", help="Python source file to convert")
    parser.add_argument("-o", "--output", help="write SVL to this file instead of stdout")
    args = parser.parse_args(argv)
    try:
        svl = convert_file(args.program)
    except ConversionError as exc:
        print(f"py2svl: {exc}", file=sys.stderr)
        return 1
    if args.output:
        with open(args.output, "w", encoding="utf-8") as handle:
            handle.write(svl)
        print(f"wrote {args.output}")
    else:
        sys.stdout.write(svl)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())