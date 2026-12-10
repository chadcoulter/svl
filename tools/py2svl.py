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
from typing import Dict, List, Optional, Tuple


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


def _fail(node: ast.AST, message: str) -> "None":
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


class Converter:
    def __init__(self, source: str, label: str = "<program>"):
        self.source = source
        self.label = label
        self.tree: ast.Module
        self.funcs: Dict[str, FuncInfo] = {}
        self.current_env: Dict[str, str] = {}
        self._for_id = 0

    # ------------------------------------------------------------------ entry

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

    # ------------------------------------------------------------------ setup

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
        self.funcs[node.name] = full
        return full

    def _prepare_main(self, body: List[ast.stmt]) -> FuncInfo:
        env: Dict[str, str] = {}
        self._collect_env(body, env, None, allow_returns=False)
        return FuncInfo("main", [], "void", body, env)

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

        def record(stmts: List[ast.stmt]) -> None:
            for stmt in stmts:
                if isinstance(stmt, ast.Assign):
                    if len(stmt.targets) != 1:
                        _fail(stmt, "tuple/multiple assignment targets are not supported")
                    target = stmt.targets[0]
                    if isinstance(target, ast.Name):
                        if target.id in values and values[target.id] is not stmt.value:
                            # re-checked below for conflicts
                            pass
                        values[target.id] = stmt.value
                        assigns.append((target.id, stmt.value, stmt))
                    elif isinstance(target, ast.Subscript):
                        if not isinstance(target.value, ast.Name):
                            _fail(target, "list subscripts must target a list variable")
                        list_bases.add(target.value.id)
                        self._resolve(target.slice, env, values, loop_targets)
                    else:
                        _fail(target, "unsupported assignment target")
                elif isinstance(stmt, ast.AnnAssign):
                    if stmt.value is None:
                        continue
                    if isinstance(stmt.target, ast.Name):
                        values[stmt.target.id] = stmt.value
                        assigns.append((stmt.target.id, stmt.value, stmt))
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
                    self._check_range(stmt.iter, env, values, loop_targets)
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
                        self._resolve(stmt.value, env, values, loop_targets)
                elif isinstance(stmt, ast.Expr):
                    if not (isinstance(stmt.value, ast.Call) and isinstance(stmt.value.func, ast.Name)
                            and stmt.value.func.id == "print"):
                        _fail(stmt, "only print(...) expression statements are supported")
                    self._resolve_print_args(stmt.value.args, env, values, loop_targets)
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
        kinds: Dict[str, str] = dict(env)
        resolving: set = set()
        self._resolving = resolving
        try:
            for name, value, node in assigns:
                if name in resolving and name not in env:
                    _fail(node, f"circular assignment involving {name!r}")
                resolving.add(name)
                kind = self._kind_of(value, env, values, loop_targets)
                resolving.discard(name)
                if name in kinds and kinds[name] != kind:
                    _fail(node, f"variable {name!r} is assigned both an int and a list")
                kinds[name] = kind
        finally:
            self._resolving = set()

        for name in loop_targets:
            kinds.setdefault(name, "int")
        for name in list_bases:
            if kinds.get(name) != "[int]":
                _fail(where, f"{name!r} is subscripted but is not a list")
        env.clear()
        env.update(kinds)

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
        args: List[ast.AST],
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

    # ------------------------------------------------------------------ emission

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
        ]

    def _emit_func(self, fn: FuncInfo) -> List[str]:
        self.current_env = fn.env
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

    def _emit_stmts(self, stmts: List[ast.stmt], indent: int) -> List[str]:
        lines: List[str] = []
        for stmt in stmts:
            lines.extend(self._emit_stmt(stmt, indent))
        return lines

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
            lines = [f"{pad}if {self._expr(stmt.test)} then {{"]
            lines.extend(self._emit_stmts(stmt.body, indent + 1))
            if stmt.orelse:
                lines.append(f"{pad}}} else {{")
                lines.extend(self._emit_stmts(stmt.orelse, indent + 1))
                lines.append(f"{pad}}}")
            else:
                lines.append(f"{pad}}}")
            return lines
        if isinstance(stmt, ast.While):
            if stmt.orelse:
                _fail(stmt, "while/for else clauses are not supported")
            lines = [f"{pad}while {self._expr(stmt.test)} {{"]
            lines.extend(self._emit_stmts(stmt.body, indent + 1))
            lines.append(f"{pad}}}")
            return lines
        if isinstance(stmt, ast.For):
            return self._emit_for(stmt, indent)
        if isinstance(stmt, ast.Return):
            if stmt.value is None:
                return [f"{pad}return"]
            return [f"{pad}return {self._expr(stmt.value)}"]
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
            value_s = f"({value_s}) != 0"
        if isinstance(target, ast.Name):
            return [f"{pad}{target.id} = {value_s}"]
        if isinstance(target, ast.Subscript):
            if not isinstance(target.value, ast.Name):
                _fail(target, "list subscripts must target a list variable")
            index = self._expr(target.slice)
            return [f"{pad}{target.value.id}[{index}] = {value_s}"]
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
        body = [self._rewrite_name(s, target, i_v) for s in stmt.body]
        lines = [
            f"{pad}let {start_v}: int = {start}",
            f"{pad}let {stop_v}: int = {stop}",
            f"{pad}let {step_v}: int = {step}",
            f"{pad}let {i_v}: int = {start_v}",
            f"{pad}while (({step_v} > 0) * ({i_v} < {stop_v}) + ({step_v} < 0) * ({i_v} > {stop_v})) != 0 {{",
        ]
        lines.extend(self._emit_stmts(body, indent + 1))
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
            expr = self._expr(arg)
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
            return node.id
        if isinstance(node, ast.List):
            return self._list_literal(node)
        if isinstance(node, ast.UnaryOp):
            if isinstance(node.op, ast.USub):
                return f"(0 - {self._expr(node.operand)})"
            if isinstance(node.op, ast.UAdd):
                return self._expr(node.operand)
            if isinstance(node.op, ast.Not):
                return f"({self._expr(node.operand)} == 0)"
            _fail(node, f"unary operator {type(node.op).__name__} is not supported")
        if isinstance(node, ast.BinOp):
            return self._binop(node)
        if isinstance(node, ast.BoolOp):
            joiner = "&&" if isinstance(node.op, ast.And) else "||"
            if not all(self._is_boolish(v, self.current_env, {}, set()) for v in node.values):
                _fail(node, "and/or require boolean operands")
            return "(" + joiner.join(self._expr(v) for v in node.values) + ")"
        if isinstance(node, ast.Compare):
            return self._compare(node)
        if isinstance(node, ast.IfExp):
            _fail(node, "conditional expressions are not supported")
        if isinstance(node, ast.Call):
            return self._call(node)
        if isinstance(node, ast.Subscript):
            if not isinstance(node.value, ast.Name) or node.value.id not in self.current_env:
                _fail(node, "subscripts must target a list variable")
            if self.current_env[node.value.id] != "[int]":
                _fail(node, f"{node.value.id!r} is not a list")
            return f"{node.value.id}[{self._expr(node.slice)}]"
        if isinstance(node, ast.Attribute):
            _fail(node, "attribute access is not supported")
        if isinstance(node, ast.NamedExpr):
            _fail(node, "walrus expressions are not supported")
        if isinstance(node, ast.Starred):
            _fail(node, "starred expressions are not supported")
        _fail(node, f"unsupported expression {type(node).__name__}")

    def _binop(self, node: ast.BinOp) -> str:
        left = self._expr(node.left)
        right = self._expr(node.right)
        if isinstance(node.op, ast.Add):
            return f"({left} + {right})"
        if isinstance(node.op, ast.Sub):
            return f"({left} - {right})"
        if isinstance(node.op, ast.Mult):
            if isinstance(node.left, ast.List):
                count = node.right
                if _is_int_const(count):
                    return self._list_repeat(node.left, count.value)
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
        return "[" + ", ".join(self._expr(elt) for elt in node.elts) + "]"

    def _list_repeat(self, node: ast.List, count: int) -> str:
        if count < 0:
            _fail(node, "negative list repetition is not supported")
        if count == 0:
            return "zeros(0)"
        if len(node.elts) * count > 100000:
            _fail(node, "list repetition too large")
        repeated = node.elts * count
        return "[" + ", ".join(self._expr(elt) for elt in repeated) + "]"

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
            return f"p2s_abs({self._expr(node.args[0])})"
        if fn.id in ("min", "max"):
            if len(node.args) != 2 or node.keywords:
                _fail(node, f"{fn.id}() takes exactly two arguments")
            return f"p2s_{fn.id}2({self._expr(node.args[0])}, {self._expr(node.args[1])})"
        if fn.id == "range":
            _fail(node, "range() is only valid in a for statement")
        if fn.id in self.funcs:
            expected = len(self.funcs[fn.id].params)
            if len(node.args) != expected or node.keywords:
                _fail(node, f"{fn.id}() expects {expected} arguments")
            return f"{fn.id}({', '.join(self._expr(a) for a in node.args)})"
        _fail(node, f"unknown function or builtin {fn.id!r}")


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